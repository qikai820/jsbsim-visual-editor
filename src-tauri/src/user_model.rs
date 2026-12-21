//! User models live in the application data directory. Only their small catalog
//! entries belong in the webview. A local open never consults the simulator.
use crate::{
    editor_model_cache as checked, ftp_sync as ftp, model_import,
    model_read::{ModelRead, ReadControl},
    model_versions, remote_model, romfs_network, usb_file,
};
use quick_xml::{events::Event, Reader};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::{BufWriter, Write},
    path::{Path, PathBuf},
};
use tauri::Manager;

const LIMIT: usize = 64 * 1024 * 1024;
type Files = BTreeMap<String, String>;
#[derive(Serialize, Deserialize)]
struct Snapshot {
    model: String,
    original_model: String,
    files: Files,
}

fn io_error(e: std::io::Error) -> String {
    e.to_string()
}

fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("user-models-v1"))
}

fn directory(root: &Path, key: &str) -> Result<PathBuf, String> {
    if key.len() != 21
        || !key.starts_with("user-")
        || !key[5..].bytes().all(|b| b.is_ascii_alphanumeric())
    {
        return Err("无效的用户模型编号".into());
    }
    Ok(root.join(key))
}

pub fn asset_paths(app: &tauri::AppHandle, source: &str) -> Result<Vec<(String, PathBuf)>, String> {
    if let Some(key) = source.strip_prefix("user-model://") {
        model_import::scan_assets(&directory(&root(app)?, key)?.join("assets"), true)
    } else {
        model_import::scan_model_assets(Path::new(source))
    }
}

fn valid_component(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.ends_with('.')
        && !name.contains("..")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
}

#[derive(Clone, Copy)]
enum Source<'a> {
    Local(&'a Path),
    Sd,
    Rom,
}

impl Source<'_> {
    fn children(self, path: &str) -> Result<Vec<(String, bool)>, String> {
        match self {
            Self::Local(base) => fs::read_dir(base.join(path))
                .map_err(io_error)?
                .filter_map(|entry| {
                    let entry = match entry {
                        Ok(entry) => entry,
                        Err(e) => return Some(Err(io_error(e))),
                    };
                    let kind = match entry.file_type() {
                        Ok(kind) => kind,
                        Err(e) => return Some(Err(io_error(e))),
                    };
                    (!kind.is_symlink()).then(|| {
                        Ok((
                            entry.file_name().to_string_lossy().into_owned(),
                            kind.is_dir(),
                        ))
                    })
                })
                .collect(),
            Self::Sd => ftp::sd_children(path),
            Self::Rom => {
                let usb = || {
                    usb_file::list(&format!("romfs/jsbsim/{path}"))
                        .map(|items| items.into_iter().map(|e| (e.name, e.directory)).collect())
                };
                if ftp::use_usb() {
                    usb()
                } else {
                    romfs_network::children(path).or_else(|_| usb())
                }
            }
        }
    }

    fn bytes(self, path: &str, limit: usize, control: &ReadControl) -> Result<Vec<u8>, String> {
        control.check()?;
        let bytes = match self {
            Self::Local(base) => {
                let file = base.join(path);
                if fs::metadata(&file).map_err(io_error)?.len() > limit as u64 {
                    return Err("模型文件过大".into());
                }
                fs::read(file).map_err(io_error)?
            }
            Self::Sd => ftp::read_sd_bytes(path, limit)?,
            Self::Rom if ftp::use_usb() => {
                usb_file::read_limited(&format!("romfs/jsbsim/{path}"), limit)?
            }
            Self::Rom if path.to_ascii_lowercase().ends_with(".xml") => {
                romfs_network::read_text_with_control(path, control)
                    .map(String::into_bytes)
                    .or_else(|_| usb_file::read_limited(&format!("romfs/jsbsim/{path}"), limit))?
            }
            Self::Rom => crate::network_files::romfs_asset(path, limit, control)
                .or_else(|_| usb_file::read_limited(&format!("romfs/jsbsim/{path}"), limit))?,
        };
        if bytes.len() > limit {
            return Err("用户模型超过 64 MiB".into());
        }
        Ok(bytes)
    }

    fn collect(
        self,
        parent: &str,
        entries: &mut BTreeMap<String, Self>,
        control: &ReadControl,
    ) -> Result<(), String> {
        control.check()?;
        for (name, dir) in self.children(parent)? {
            if name.starts_with('.') || name.ends_with(".bak") || name.ends_with(".upload") {
                continue;
            }
            let path = format!("{parent}/{name}");
            if !valid_component(&name) || path.len() > 206 || entries.len() >= 2200 {
                return Err(format!("模型文件数超限或路径无效：{path}"));
            }
            if dir {
                self.collect(&path, entries, control)?;
            } else {
                entries.insert(path, self);
            }
        }
        Ok(())
    }
}

// A prior editor load can supply XML and configuration only after the
// simulator confirms the current contents. Never use an offline fallback.
fn verified_sources(
    source: &str,
    cache: Option<&Path>,
    control: &ReadControl,
) -> Option<BTreeMap<String, Option<String>>> {
    let cache = cache?;
    let target @ checked::Target::Network(_) = checked::Target::current().ok()? else {
        return None;
    };
    let (mut paths, contents) = checked::cached_sources(cache, target, source)?;
    paths.extend(model_versions::config_paths(source));
    paths.sort();
    paths.dedup();
    paths.retain(|path| romfs_network::safe_path(path).is_ok());
    let batch = target.check(source, &paths, control).ok()??;
    Some(matching_sources(batch.stamps, contents))
}

fn matching_sources(
    stamps: checked::Stamps,
    mut contents: checked::Contents,
) -> BTreeMap<String, Option<String>> {
    let mut verified = BTreeMap::new();
    for (path, stamp) in stamps {
        match stamp {
            None => {
                verified.insert(path, None);
            }
            Some(hash) => {
                if let Some(text) = contents
                    .remove(&path)
                    .filter(|s| checked::matches_stamp(s, &hash))
                {
                    verified.insert(path, Some(text));
                }
            }
        }
    }
    verified
}

fn capture(
    source: &str,
    cache: Option<&Path>,
    local: Option<&Path>,
    assets: &Path,
    control: &ReadControl,
) -> Result<Snapshot, String> {
    let main = remote_model::main_path(source)?;
    let parent = format!("aircraft/{source}");
    let mut entries = BTreeMap::new();
    if let Some(root) = local {
        Source::Local(root).collect(&parent, &mut entries, control)?;
    } else {
        // SD overrides the read-only library, including individual subfiles.
        let sd = ftp::sd_directory("aircraft");
        let rom = Source::Rom.children("aircraft");
        if rom
            .as_ref()
            .is_ok_and(|items| items.iter().any(|(name, dir)| *dir && name == source))
        {
            Source::Rom.collect(&parent, &mut entries, control)?;
        }
        if sd
            .as_ref()
            .is_ok_and(|names| names.iter().any(|name| name.eq_ignore_ascii_case(source)))
        {
            Source::Sd.collect(&parent, &mut entries, control)?;
        }
        if entries.is_empty() {
            return Err(format!(
                "无法读取模型目录 {parent}：{:?} {:?}",
                sd.err(),
                rom.err()
            ));
        }
    }
    let mut cached = if local.is_none() && !ftp::use_usb() {
        verified_sources(source, cache, control).unwrap_or_default()
    } else {
        BTreeMap::new()
    };
    let mut files = Files::new();
    let mut remaining = LIMIT;
    fs::create_dir_all(assets).map_err(io_error)?;
    let store = |path: String, bytes: Vec<u8>, files: &mut Files| -> Result<(), String> {
        let name = &path[parent.len() + 1..];
        if name.to_ascii_lowercase().ends_with(".xml")
            || matches!(name, "editor.layout.json" | "px4.params.json")
        {
            files.insert(path, String::from_utf8(bytes).map_err(|e| e.to_string())?);
        } else {
            let output = assets.join(name);
            fs::create_dir_all(output.parent().unwrap()).map_err(io_error)?;
            fs::write(output, bytes).map_err(io_error)?;
        }
        Ok(())
    };
    let mut pending = Vec::new();
    for (path, origin) in entries {
        control.check()?;
        let bytes = if let Some(Some(text)) = cached.remove(&path) {
            text.into_bytes()
        } else if matches!(origin, Source::Sd) && !ftp::use_usb() {
            pending.push(path);
            continue;
        } else {
            origin
                .bytes(&path, remaining, control)
                .map_err(|e| format!("{path}: {e}"))?
        };
        remaining = remaining
            .checked_sub(bytes.len())
            .ok_or("用户模型超过 64 MiB")?;
        store(path, bytes, &mut files)?;
    }
    // Small batches bound cancellation latency and keep NuttX's TCP pool free.
    for batch in pending.chunks(12) {
        control.check()?;
        let paths = batch.iter().map(String::as_str).collect::<Vec<_>>();
        if let Ok(contents) = ftp::read_sd_batch(&paths, remaining, control) {
            for (path, bytes) in batch.iter().zip(contents) {
                remaining -= bytes.len();
                store(path.clone(), bytes, &mut files)?;
            }
        } else {
            // Legacy FTP servers and individual files over the per-batch
            // allowance still use the original bounded single-file reader.
            for path in batch {
                let bytes = Source::Sd
                    .bytes(path, remaining, control)
                    .map_err(|e| format!("{path}: {e}"))?;
                remaining -= bytes.len();
                store(path.clone(), bytes, &mut files)?;
            }
        }
    }
    if local.is_some() && !files.contains_key(&main) {
        let key = files
            .iter()
            .find(|(_, xml)| xml.contains("<fdm_config"))
            .map(|(p, _)| p.clone())
            .ok_or("没有找到主模型 XML")?;
        let xml = files.remove(&key).unwrap();
        files.insert(main, xml);
    }
    let (_, refs) = remote_model::load(source, |path| {
        control.check()?;
        if let Some(text) = files.get(path) {
            return Ok(text.clone());
        }
        if !path.starts_with("systems/") && !path.starts_with("engine/") {
            return Err("模型目录中没有该文件".into());
        }
        if let Some(root) = local {
            fs::read_to_string(root.join(path)).map_err(io_error)
        } else if let Some(content) = cached.get(path) {
            content.clone().ok_or_else(|| "模型库中没有该文件".into())
        } else {
            ftp::download_path_with_control(path, control)
        }
    })?;
    for file in refs {
        files.insert(file.path, file.xml);
    }
    for path in model_versions::config_paths(source) {
        control.check()?;
        let text = if let Some(root) = local {
            let file = root.join(&path);
            if !file.try_exists().map_err(io_error)? {
                continue;
            }
            fs::read_to_string(file).map_err(io_error)?
        } else if let Some(content) = cached.remove(&path) {
            let Some(text) = content else { continue };
            text
        } else {
            let result = if path.ends_with(".json") {
                ftp::download_config(&path)
            } else {
                ftp::download_path_with_control(&path, control)
            };
            match result {
                Ok(text) => text,
                Err(_) if !ftp::library_entry_exists(&path)? => continue,
                Err(error) => return Err(format!("{path}: {error}")),
            }
        };
        files.insert(path, text);
    }
    Ok(Snapshot {
        model: source.to_owned(),
        original_model: source.to_owned(),
        files,
    })
}

// Change the root identity and explicit paths, leaving other text (including
// property names containing the original model ID) and ordinary comments intact.
fn rewrite_xml(
    xml: &str,
    old: &str,
    model: &str,
    name: Option<&str>,
    depth: usize,
) -> Result<String, String> {
    if depth > 64 {
        return Err("已注释模块嵌套层数过多".into());
    }
    let mut reader = Reader::from_str(xml);
    let mut output = String::new();
    let mut copied = 0;
    let mut root = true;
    let prefix = format!("aircraft/{old}/");
    loop {
        let start = reader.buffer_position() as usize;
        let event = reader.read_event().map_err(|e| e.to_string())?;
        let empty = matches!(event, Event::Empty(_));
        match event {
            Event::Start(tag) | Event::Empty(tag) => {
                let rename = name.filter(|_| root);
                root = false;
                if rename.is_some()
                    && !matches!(tag.name().as_ref(), b"fdm_config" | b"fdm_configuration")
                {
                    return Err("主文件缺少 fdm_config".into());
                }
                let mut updated = tag.to_owned();
                updated.clear_attributes();
                let mut changed = false;
                if let Some(name) = rename {
                    updated.push_attribute(("name", name));
                    changed = true;
                }
                for attr in tag.attributes() {
                    let attr = attr.map_err(|e| e.to_string())?;
                    let key = attr.key.as_ref();
                    if key == b"name" && rename.is_some() {
                        continue;
                    }
                    if matches!(key, b"file" | b"aircraft") {
                        let value = attr
                            .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            .map_err(|e| e.to_string())?;
                        if key == b"aircraft" && value == old {
                            updated.push_attribute(("aircraft", model));
                            changed = true;
                            continue;
                        }
                        if key == b"file" {
                            let normalized = value.replace('\\', "/");
                            if let Some(tail) = normalized
                                .strip_prefix(&prefix)
                                .or_else(|| normalized.strip_prefix("engine/"))
                                .or_else(|| normalized.strip_prefix("systems/"))
                            {
                                updated.push_attribute(("file", tail));
                                changed = true;
                                continue;
                            }
                        }
                    }
                    updated.push_attribute(attr);
                }
                if !changed {
                    continue;
                }
                output.push_str(&xml[copied..start]);
                output.push('<');
                output.push_str(std::str::from_utf8(&updated).map_err(|e| e.to_string())?);
                output.push_str(if empty { "/>" } else { ">" });
            }
            Event::Comment(comment) => {
                let Some(payload) = crate::disabled_xml::decode_disabled_comment(
                    &String::from_utf8_lossy(&comment),
                )?
                else {
                    continue;
                };
                let new = rewrite_xml(&payload, old, model, None, depth + 1)?;
                if payload == new {
                    continue;
                }
                output.push_str(&xml[copied..start]);
                output.push_str(&crate::disabled_xml::comment_out_xml(&new));
            }
            Event::Eof => break,
            _ => continue,
        }
        copied = reader.buffer_position() as usize;
    }
    output.push_str(&xml[copied..]);
    Ok(output)
}

impl Snapshot {
    fn retarget(&mut self, model: &str, name: &str) -> Result<(), String> {
        if model.eq_ignore_ascii_case(&self.original_model) {
            return Err("副本目录不能与原模型相同".into());
        }
        if !valid_component(model)
            || model.len() > 48
            || !model.as_bytes()[0].is_ascii_alphanumeric()
            || model.to_ascii_lowercase().ends_with(".xml")
            || name.trim().is_empty()
            || name.chars().any(char::is_control)
        {
            return Err("用户模型名称或目录无效".into());
        }
        let old = &self.model;
        let old_main = remote_model::main_path(old)?;
        let main = remote_model::main_path(model)?;
        let mut paths = Vec::new();
        for path in self.files.keys() {
            let next = if path == &old_main {
                main.clone()
            } else if let Some(tail) = path.strip_prefix("engine/") {
                format!("aircraft/{model}/Engines/{tail}")
            } else if let Some(tail) = path.strip_prefix("systems/") {
                format!("aircraft/{model}/Systems/{tail}")
            } else if let Some(tail) = path.strip_prefix(&format!("aircraft/{old}/")) {
                format!("aircraft/{model}/{tail}")
            } else if let Some(tail) = path.strip_prefix(&format!("config/models/{old}.")) {
                format!("config/models/{model}.{tail}")
            } else {
                return Err(format!("无法独立复制外部路径：{path}"));
            };
            paths.push((path.clone(), next));
        }
        let mut files = Files::new();
        for (path, next) in &paths {
            let mut text = self.files.remove(path).unwrap();
            if next.ends_with(".json") {
                let mut value: Value =
                    serde_json::from_str(&text).map_err(|e| format!("{path}: {e}"))?;
                if value.get("model").is_some() {
                    value["model"] = json!(model);
                }
                if next.ends_with("/editor.layout.json") {
                    for group in ["nodes", "edges"] {
                        for item in value[group].as_array_mut().ok_or("画布布局无效")? {
                            if let Some(key) = item["key"].as_str() {
                                let mut key = key.to_owned();
                                for (from, to) in &paths {
                                    key = key.replace(from, to);
                                }
                                item["key"] = json!(key);
                            }
                        }
                    }
                }
                text = value.to_string();
            } else {
                text = rewrite_xml(&text, old, model, (next == &main).then_some(name), 0)?;
            }
            if files.insert(next.clone(), text).is_some() {
                return Err(format!("用户模型文件重名：{next}"));
            }
        }
        self.files = files;
        self.model = model.into();
        Ok(())
    }

    fn project(&self, name: &str, key: &str, assets: &Path) -> Result<Value, String> {
        let model = &self.model;
        let (main, mut refs) = remote_model::load(model, |path| {
            self.files.get(path).cloned().ok_or("副本中缺少文件".into())
        })?;
        let mut map = HashMap::new();
        let prefix = format!("aircraft/{model}/");
        for file in &refs {
            let relative = file
                .path
                .strip_prefix(&prefix)
                .ok_or("模型引用了副本外的文件")?;
            for alias in [relative, relative.rsplit('/').next().unwrap()] {
                map.insert(alias.to_owned(), file.xml.clone());
                map.insert(alias.trim_end_matches(".xml").to_owned(), file.xml.clone());
            }
        }
        let mut data = crate::xml_parser::parse_xml(&main, &map)?;
        data["aircraft"]["name"] = json!(name);
        let main_path = remote_model::main_path(model)?;
        // Companions (reset, initialization, alternative configurations) must
        // be uploaded too, but must not overwrite the parser's resolved aliases.
        for (path, xml) in &self.files {
            if path.starts_with(&prefix)
                && path.to_ascii_lowercase().ends_with(".xml")
                && path != &main_path
                && !refs.iter().any(|f| &f.path == path)
            {
                refs.push(remote_model::RemoteXml {
                    path: path.clone(),
                    xml: xml.clone(),
                });
            }
        }
        remote_model::attach_sources(&mut data, model, &main, &refs);
        for node in data["nodes"].as_array_mut().ok_or("模型解析失败")? {
            let params = &mut node["data"]["params"];
            if params["source"]["category"] == "main" {
                params["source"]["path"] = json!(main_path);
                params["source"]["fileId"] = json!(format!("main:{main_path}"));
            }
        }
        let [config, pwm, serial] = model_versions::config_paths(model);
        let assets = model_import::scan_assets(assets, true)?
            .into_iter()
            .map(|(name, path)| {
                Ok(json!({"name":name,"size":path.metadata().map_err(io_error)?.len()}))
            })
            .collect::<Result<Vec<_>, String>>()?;
        data["editorLayout"] = json!(self.files.get(&ftp::editor_layout_path(model)));
        data["userModel"] = json!({"key":key,"assets":assets,
            "config":self.files.get(&config),"serial":self.files.get(&serial),"pwm":self.files.get(&pwm),
            "parameters":self.files.get(&ftp::model_parameter_sets::path(model))});
        Ok(data)
    }

    fn write(&self, dir: &Path) -> Result<(), String> {
        let temp = tempfile::NamedTempFile::new_in(dir).map_err(io_error)?;
        {
            let mut writer = BufWriter::new(temp.as_file());
            serde_json::to_writer(&mut writer, self).map_err(|e| e.to_string())?;
            writer.flush().map_err(io_error)?;
        }
        temp.persist(dir.join("model.json"))
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    fn read(dir: &Path) -> Result<Self, String> {
        let file =
            fs::read(dir.join("model.json")).map_err(|e| format!("无法打开本机用户模型：{e}"))?;
        serde_json::from_slice(&file).map_err(|e| e.to_string())
    }
}

// On the first sync most destinations do not yet exist. Only an explicit
// "missing" stamp can replace a per-file read, including after user approval.
#[tauri::command]
pub async fn missing_user_model_files(
    model: String,
    paths: Vec<String>,
) -> Result<Vec<String>, String> {
    if !valid_component(&model) || model.len() > 48 || paths.len() > checked::MAX_PATHS {
        return Ok(Vec::new());
    }
    let prefix = format!("aircraft/{model}/");
    let configs = model_versions::config_paths(&model);
    let paths: Vec<_> = paths
        .into_iter()
        .filter(|path| {
            (path.starts_with(&prefix) || configs.contains(path))
                && model_versions::validate_path(&model, path).is_ok()
        })
        .collect();
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    crate::run_blocking(move || {
        let check = checked::Target::current()
            .and_then(|target| target.check(&model, &paths, &ReadControl::default()));
        let Ok(Some(batch)) = check else {
            return Ok(Vec::new());
        };
        Ok(batch
            .stamps
            .into_iter()
            .filter_map(|(path, stamp)| stamp.is_none().then_some(path))
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn open_user_model(
    app: tauri::AppHandle,
    source: Option<String>,
    key: Option<String>,
    model: String,
    name: String,
    request_id: String,
) -> Result<Value, String> {
    let root = root(&app)?;
    let cache = app.path().app_cache_dir().ok();
    let request = ModelRead::begin(Some(request_id))?;
    crate::run_blocking(move || {
        let control = &request.control;
        if let Some(key) = key {
            let dir = directory(&root, &key)?;
            let mut snapshot = Snapshot::read(&dir)?;
            let renamed = snapshot.model != model;
            snapshot.retarget(&model, &name)?;
            let data = snapshot.project(&name, &key, &dir.join("assets"))?;
            control.check()?;
            if renamed {
                snapshot.write(&dir)?;
            }
            return Ok(data);
        }
        let source = source.ok_or("未指定源模型")?;
        if !valid_component(&source) || model.eq_ignore_ascii_case(&source) {
            return Err("副本目录不能与原模型相同".into());
        }
        let _lock = control.lock(
            &model_versions::MODEL_WRITE,
            crate::model_read::CHANNEL_WAIT,
            "模型写入",
        )?;
        fs::create_dir_all(&root).map_err(io_error)?;
        let dir = tempfile::Builder::new()
            .prefix("user-")
            .rand_bytes(16)
            .tempdir_in(&root)
            .map_err(io_error)?;
        let key = dir.path().file_name().unwrap().to_string_lossy();
        let assets = dir.path().join("assets");
        let local = (!crate::external_sim_mode()).then(crate::file_index::jsbsim_root);
        let mut snapshot = capture(
            &source,
            cache.as_deref(),
            local.as_deref(),
            &assets,
            control,
        )?;
        snapshot.retarget(&model, &name)?;
        let data = snapshot.project(&name, &key, &assets)?;
        control.check()?;
        snapshot.write(dir.path())?;
        let _ = dir.keep();
        Ok(data)
    })
    .await
}

#[tauri::command]
pub async fn save_user_model(
    app: tauri::AppHandle,
    key: String,
    model: String,
    name: String,
    files: Files,
) -> Result<(), String> {
    let dir = directory(&root(&app)?, &key)?;
    crate::run_blocking(move || {
        let mut snapshot = Snapshot::read(&dir)?;
        if snapshot.model != model {
            return Err("用户模型已重命名，请重新加载".into());
        }
        for (path, content) in files {
            if !path.starts_with(&format!("aircraft/{model}/"))
                && !model_versions::config_paths(&model).contains(&path)
            {
                return Err(format!("文件不属于用户模型：{path}"));
            }
            snapshot.files.insert(path, content);
        }
        snapshot.retarget(&model, &name)?;
        snapshot.project(&name, &key, &dir.join("assets"))?;
        snapshot.write(&dir)
    })
    .await
}

#[tauri::command]
pub async fn delete_user_model(app: tauri::AppHandle, key: String) -> Result<(), String> {
    let dir = directory(&root(&app)?, &key)?;
    crate::run_blocking(move || {
        if dir.join("model.json").is_file() {
            fs::remove_dir_all(dir).map_err(io_error)?;
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(root: &Path, path: &str, content: &str) {
        let file = root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, content).unwrap();
    }
    #[test]
    fn only_reuse_live_matches_and_explicit_absences() {
        use sha2::{Digest, Sha256};
        let hash = format!("S{:x}", Sha256::digest(b"live"));
        let stamps = checked::Stamps::from([
            ("same".into(), Some(hash.clone())),
            ("changed".into(), Some(hash.clone())),
            ("new".into(), Some(hash)),
            ("removed".into(), None),
        ]);
        let cached = checked::Contents::from([
            ("same".into(), "live".into()),
            ("changed".into(), "stale".into()),
            ("removed".into(), "stale".into()),
            ("unchecked".into(), "live".into()),
        ]);
        assert_eq!(
            matching_sources(stamps, cached),
            BTreeMap::from([
                ("same".into(), Some("live".into())),
                ("removed".into(), None),
            ])
        );
    }

    #[test]
    fn offline_reopen_and_rename_preserve_dependencies() {
        let source = tempfile::tempdir().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let assets = dir.path().join("assets");
        let root = source.path();
        let xml = r#"<?xml version="1.0"?><!-- <fdm_config name="ignore"> --><fdm_config name='Old label' version="3.0"><system file = "systems/shared"/><propulsion file="aircraft/Old/Props.xml"/></fdm_config>"#;
        fixture(root, "aircraft/Old/Old.xml", xml);
        fixture(
            root,
            "aircraft/Old/Props.xml",
            r#"<propulsion><engine file="motor"><thruster file="prop"/></engine></propulsion>"#,
        );
        fixture(root, "aircraft/Old/reset.xml", "<initialize/>");
        fixture(root, "aircraft/Old/visual/part.glb", "\0geometry");
        fixture(
            root,
            "aircraft/Old/editor.layout.json",
            r#"{"version":1,"model":"Old","nodes":[{"key":"systems/shared.xml"}],"edges":[{"key":"aircraft/Old/Old.xml"}]}"#,
        );
        fixture(
            root,
            "aircraft/Old/px4.params.json",
            r#"{"version":1,"model":"Old","profiles":[]}"#,
        );
        fixture(root, "systems/shared.xml", "<system name='shared'/>");
        fixture(root, "engine/motor.xml", "<electric_engine/>");
        fixture(root, "engine/prop.xml", "<propeller/>");
        fixture(
            root,
            "config/models/Old.json",
            r#"{"initial":{"altitudeM":567}}"#,
        );
        fixture(root, "config/models/Old.serial.xml", "<serial_outputs/>");
        fixture(root, "config/models/Old.pwm.xml", "<pwm_inputs/>");
        let mut snapshot =
            capture("Old", None, Some(root), &assets, &ReadControl::default()).unwrap();
        assert!(snapshot.retarget("old", "old").is_err());
        snapshot.retarget("Copy", "Copy").unwrap();
        snapshot.write(dir.path()).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("aircraft/Old/Old.xml")).unwrap(),
            xml
        );
        drop(source);
        let mut snapshot = Snapshot::read(dir.path()).unwrap();
        snapshot.retarget("Renamed", "独立 & 新").unwrap();
        let data = snapshot.project("独立 & 新", "test", &assets).unwrap();
        assert_eq!(data["model"], "Renamed");
        assert_eq!(data["aircraft"]["name"], "独立 & 新");
        let main = data["sourceXml"].as_str().unwrap();
        assert!(main.contains("name=\"独立 &amp; 新\"") && main.contains("name=\"ignore\""));
        let paths: Vec<_> = data["xmlFiles"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f["path"].as_str().unwrap())
            .collect();
        for name in [
            "Engines/motor.xml",
            "Engines/prop.xml",
            "Systems/shared.xml",
            "reset.xml",
            "Props.xml",
            "Renamed.xml",
        ] {
            assert!(
                paths.contains(&format!("aircraft/Renamed/{name}").as_str()),
                "{paths:?}"
            );
        }
        for node in data["nodes"].as_array().unwrap() {
            assert!(
                paths.contains(&node["data"]["params"]["source"]["path"].as_str().unwrap()),
                "{node}"
            );
        }
        assert!(data["editorLayout"]
            .as_str()
            .unwrap()
            .contains("aircraft/Renamed/Systems/shared.xml"));
        assert!(data["editorLayout"]
            .as_str()
            .unwrap()
            .contains("aircraft/Renamed/Renamed.xml"));
        let copy = &data["userModel"];
        assert!(copy["config"].as_str().unwrap().contains("567"));
        assert!(copy["parameters"].as_str().unwrap().contains("Renamed"));
        assert_eq!(copy["serial"], "<serial_outputs/>");
        assert_eq!(copy["pwm"], "<pwm_inputs/>");
        assert_eq!(copy["assets"][0]["name"], "visual/part.glb");
        assert_eq!(
            fs::read(assets.join("visual/part.glb")).unwrap(),
            b"\0geometry"
        );
    }

    #[test]
    fn incomplete_copy_fails_and_paths_cannot_escape() {
        let dir = tempfile::tempdir().unwrap();
        fixture(
            dir.path(),
            "aircraft/Old/Old.xml",
            r#"<fdm_config><system file="missing"/></fdm_config>"#,
        );
        assert!(capture(
            "Old",
            None,
            Some(dir.path()),
            &dir.path().join("assets"),
            &ReadControl::default()
        )
        .is_err());
        assert!(directory(dir.path(), "user-../escape").is_err());
        let temp = tempfile::Builder::new()
            .prefix("user-")
            .rand_bytes(16)
            .tempdir_in(dir.path())
            .unwrap();
        assert_eq!(
            directory(
                dir.path(),
                temp.path().file_name().unwrap().to_str().unwrap()
            )
            .unwrap(),
            temp.path()
        );
    }

    #[test]
    fn copy_installed_models_when_available() {
        let Some(root) = std::env::var_os("JSBSIM_COPY_FIXTURE") else {
            return;
        };
        for id in ["MorphQuad", "voliro_t", "F450_PX4"] {
            let dir = tempfile::tempdir().unwrap();
            let mut snapshot = capture(
                id,
                None,
                Some(Path::new(&root)),
                dir.path(),
                &ReadControl::default(),
            )
            .unwrap();
            let new = format!("{id}_Copy");
            snapshot.retarget(&new, &new).unwrap();
            let data = snapshot.project(&new, "test", dir.path()).unwrap();
            let prefix = format!("aircraft/{new}/");
            for file in data["xmlFiles"].as_array().unwrap() {
                assert!(file["path"].as_str().unwrap().starts_with(&prefix));
            }
            for node in data["nodes"].as_array().unwrap() {
                let params = &node["data"]["params"];
                if let Some(path) = params["source"]["path"].as_str() {
                    assert!(path.starts_with(&prefix), "{id} {path}");
                }
            }
            println!(
                "{id}: {} XML, {} assets, {} nodes",
                data["xmlFiles"].as_array().unwrap().len(),
                data["userModel"]["assets"].as_array().unwrap().len(),
                data["nodes"].as_array().unwrap().len()
            );
        }
    }
}
