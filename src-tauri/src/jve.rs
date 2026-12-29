//! Project I/O is local. Only explicit runtime commands can publish to a simulator.
use crate::{dialog_language::DialogLanguage, px4_files::choose, run_blocking};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, File},
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::Manager;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

mod mjcf;
pub mod runtime;

type Result<T> = std::result::Result<T, String>;
const MAX: u64 = 512 * 1024 * 1024;
const COUNT: usize = 12000;
const INDEX: &str = "project.jveproj";
const MANIFEST: &str = "manifest.json";
const MAX_INDEX: u64 = 8 * 1024 * 1024;

#[derive(Default)]
pub struct Projects {
    pub requested: Mutex<Option<PathBuf>>,
    revisions: Mutex<HashMap<PathBuf, String>>,
    pub sources: Mutex<HashSet<PathBuf>>,
}
#[derive(Deserialize, Serialize, Debug, PartialEq)]
#[serde(untagged)]
pub enum Entry {
    Text(String),
    Binary { base64: String },
}
pub type Files = BTreeMap<String, Entry>;
impl Entry {
    fn bytes(&self) -> Result<std::borrow::Cow<'_, [u8]>> {
        Ok(match self {
            Entry::Text(s) => s.as_bytes().into(),
            Entry::Binary { base64 } => STANDARD.decode(base64).map_err(err)?.into(),
        })
    }
    fn binary(data: &[u8]) -> Self {
        Self::Binary {
            base64: STANDARD.encode(data),
        }
    }
}
#[derive(Serialize, Deserialize)]
struct Record {
    size: u64,
    sha256: String,
    binary: bool,
}
#[derive(Serialize, Deserialize)]
struct Manifest {
    version: u8,
    files: BTreeMap<String, Record>,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn check_name(path: &str) -> Result<()> {
    if path.len() > 1024
        || path.split('/').any(|part| {
            let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
            part.is_empty()
                || part.len() > 255
                || part.ends_with(['.', ' '])
                || part.contains(['\\', ':', '*', '?', '"', '<', '>', '|'])
                || part.chars().any(char::is_control)
                || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                || (stem.len() == 4
                    && (stem.starts_with("COM") || stem.starts_with("LPT"))
                    && stem.as_bytes()[3].is_ascii_digit())
        })
    {
        return Err(format!("工程路径无效：{path}"));
    }
    Ok(())
}
fn verify_index(files: &Files) -> Result<()> {
    let Some(Entry::Text(text)) = files.get(INDEX) else {
        return Err("缺少 project.jveproj".into());
    };
    let index: Value = serde_json::from_str(text).map_err(err)?;
    if index["format"] != "jve-project" || index["version"] != 1 || !index["models"].is_array() {
        return Err("不支持的 JVE 工程版本".into());
    }
    Ok(())
}
fn budget(size: u64, total: &mut u64) -> Result<()> {
    if size > MAX - *total {
        return Err("工程解包后超过 512 MiB".into());
    }
    *total += size;
    Ok(())
}
fn write_zip<W: Write + Seek>(output: W, files: &Files) -> Result<()> {
    verify_index(files)?;
    if files.len() >= COUNT || files.contains_key(MANIFEST) {
        return Err("工程清单冲突或文件过多".into());
    }
    let mut writer = ZipWriter::new(output);
    let mut manifest = Manifest {
        version: 1,
        files: BTreeMap::new(),
    };
    let mut total = 0;
    let mut seen = HashSet::from([MANIFEST.to_owned()]);
    for (name, entry) in files {
        check_name(name)?;
        if !seen.insert(name.to_lowercase()) {
            return Err(format!("工程文件存在大小写冲突：{name}"));
        }
        let bytes = entry.bytes()?;
        budget(bytes.len() as u64, &mut total)?;
        let binary = matches!(entry, Entry::Binary { .. });
        manifest.files.insert(
            name.clone(),
            Record {
                size: bytes.len() as u64,
                sha256: digest(&bytes),
                binary,
            },
        );
        let method = if binary {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        writer
            .start_file(
                name,
                SimpleFileOptions::default().compression_method(method),
            )
            .map_err(err)?;
        writer.write_all(&bytes).map_err(err)?;
    }
    let data = serde_json::to_vec_pretty(&manifest).map_err(err)?;
    if data.len() as u64 > MAX_INDEX {
        return Err("工程文件清单过大".into());
    }
    writer
        .start_file(MANIFEST, SimpleFileOptions::default())
        .map_err(err)?;
    writer.write_all(&data).map_err(err)?;
    writer.finish().map_err(err)?;
    Ok(())
}
fn bounded(reader: impl Read, limit: u64) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    reader.take(limit + 1).read_to_end(&mut data).map_err(err)?;
    if data.len() as u64 > limit {
        return Err("工程文件超出声明大小".into());
    }
    Ok(data)
}
fn checked_files(
    manifest: &[u8],
    count: Option<usize>,
    mut read: impl FnMut(&str, u64) -> Result<Vec<u8>>,
) -> Result<Files> {
    let manifest: Manifest = serde_json::from_slice(manifest).map_err(err)?;
    if manifest.version != 1
        || manifest.files.len() >= COUNT
        || count.is_some_and(|n| n != manifest.files.len() + 1)
    {
        return Err("工程文件清单不匹配".into());
    }
    let mut files = Files::new();
    let mut seen = HashSet::from([MANIFEST.to_owned()]);
    let mut total = 0;
    for (name, info) in manifest.files {
        check_name(&name)?;
        if !seen.insert(name.to_lowercase()) {
            return Err(format!("工程文件名重复：{name}"));
        }
        budget(info.size, &mut total)?;
        let data = read(&name, info.size).map_err(|e| format!("{name}: {e}"))?;
        if data.len() as u64 != info.size || digest(&data) != info.sha256 {
            return Err(format!("工程文件校验失败：{name}"));
        }
        files.insert(
            name,
            if info.binary {
                Entry::binary(&data)
            } else {
                Entry::Text(String::from_utf8(data).map_err(err)?)
            },
        );
    }
    verify_index(&files)?;
    Ok(files)
}
fn read_zip(reader: impl Read + Seek) -> Result<Files> {
    let mut zip = ZipArchive::new(reader).map_err(err)?;
    if zip.len() > COUNT {
        return Err("工程文件过多".into());
    }
    let manifest = bounded(zip.by_name(MANIFEST).map_err(err)?, MAX_INDEX)?;
    checked_files(&manifest, Some(zip.len()), |name, size| {
        let item = zip.by_name(name).map_err(err)?;
        if !item.is_file() || item.is_symlink() || item.size() != size {
            return Err("无效文件或长度".into());
        }
        bounded(item, size)
    })
}
fn regular(path: &Path) -> Result<File> {
    if !path.symlink_metadata().map_err(err)?.is_file() {
        return Err("只允许普通工程文件".into());
    }
    File::open(path).map_err(err)
}
fn read_folder(root: &Path) -> Result<Files> {
    let manifest = bounded(regular(&root.join(MANIFEST))?, MAX_INDEX)?;
    checked_files(&manifest, None, |name, size| {
        let mut file = root.to_owned();
        for part in name.split('/') {
            file.push(part);
            if file.is_symlink() {
                return Err("工程目录禁止符号链接".into());
            }
        }
        bounded(regular(&file)?, size)
    })
}
fn revision(path: &Path) -> Result<String> {
    let mut file = regular(path)?;
    if file.metadata().map_err(err)?.len() > mjcf::MAX_FILE {
        return Err("工程包太大".into());
    }
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash).map_err(err)?;
    Ok(format!("{:x}", hash.finalize()))
}

fn recent_file(app: &tauri::AppHandle) -> Result<PathBuf> {
    let dir = app.path().app_data_dir().map_err(err)?;
    Ok(dir.join("recent-jve-files.json"))
}
fn recents(app: &tauri::AppHandle) -> Vec<PathBuf> {
    recent_file(app)
        .ok()
        .and_then(|name| fs::read(name).ok())
        .and_then(|s| serde_json::from_slice(&s).ok())
        .unwrap_or_default()
}
fn remember(app: &tauri::AppHandle, path: &Path) -> Result<()> {
    let target = recent_file(app)?;
    let parent = target.parent().ok_or("无效的应用目录")?;
    fs::create_dir_all(parent).map_err(err)?;
    let mut list = recents(app);
    list.retain(|p| p != path);
    list.insert(0, path.to_owned());
    list.truncate(16);
    let mut t = tempfile::NamedTempFile::new_in(parent).map_err(err)?;
    serde_json::to_writer(t.as_file_mut(), &list).map_err(err)?;
    t.persist(target).map_err(err)?;
    Ok(())
}
pub fn startup_path() -> Option<PathBuf> {
    std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .find(|p| p.extension() == Some("jve".as_ref()) && p.is_file())
}
#[tauri::command]
pub async fn jve_requested(
    app: tauri::AppHandle,
    recent: Option<PathBuf>,
) -> Result<Option<Value>> {
    let path = if let Some(path) = recent {
        if !recents(&app).contains(&path) {
            return Err("请通过“打开工程”重新选择文件".into());
        }
        path
    } else if let Some(path) = app
        .state::<Projects>()
        .requested
        .lock()
        .map_err(err)?
        .take()
    {
        path
    } else {
        return Ok(None);
    };
    run_blocking(move || open(&app, path).map(Some)).await
}

fn legacy(file: &mut File) -> Result<bool> {
    let mut magic = [0; 4];
    file.read_exact(&mut magic).map_err(err)?;
    file.rewind().map_err(err)?;
    Ok(magic == *b"PK\x03\x04")
}

fn read_project(mut file: File) -> Result<Files> {
    if legacy(&mut file)? {
        read_zip(file)
    } else {
        mjcf::read(file)
    }
}

pub fn open(app: &tauri::AppHandle, path: PathBuf) -> Result<Value> {
    let files = if path.file_name() == Some(INDEX.as_ref()) {
        read_folder(path.parent().ok_or("工程目录无效")?)?
    } else {
        let tag = revision(&path)?;
        let files = read_project(regular(&path)?)?;
        if revision(&path)? != tag {
            return Err("打开期间工程发生变化".into());
        }
        app.state::<Projects>()
            .revisions
            .lock()
            .map_err(err)?
            .insert(path.clone(), tag);
        files
    };
    let _ = remember(app, &path);
    Ok(json!({"format":"jve-project","_projectPath":path,"entries":files}))
}
fn save_file(
    path: &Path,
    files: &Files,
    expected: Option<&str>,
    unpack: bool,
    native: Option<&str>,
) -> Result<PathBuf> {
    let parent = path.parent().ok_or("工程路径无效")?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(err)?;
    if let Some(native) = native {
        mjcf::write(temp.as_file_mut(), files, native)?;
    } else {
        write_zip(temp.as_file_mut(), files)?;
    }
    temp.as_file_mut().sync_all().map_err(err)?;
    let verified = read_project(temp.reopen().map_err(err)?)?;
    if &verified != files {
        return Err("重新读取的工程内容与保存前不一致".into());
    }
    if unpack {
        let folder = path.with_extension("");
        if folder.exists() {
            return Err(format!(
                "解包目录已存在，请选择新名称：{}",
                folder.display()
            ));
        }
        let stage = tempfile::tempdir_in(parent).map_err(err)?;
        for (name, entry) in verified {
            let target = stage.path().join(name);
            fs::create_dir_all(target.parent().unwrap()).map_err(err)?;
            fs::write(target, entry.bytes()?).map_err(err)?;
        }
        let mut archive = ZipArchive::new(temp.reopen().map_err(err)?).map_err(err)?;
        fs::write(
            stage.path().join(MANIFEST),
            bounded(archive.by_name(MANIFEST).map_err(err)?, MAX_INDEX)?,
        )
        .map_err(err)?;
        fs::rename(stage.path(), &folder).map_err(err)?;
        return Ok(folder.join(INDEX));
    }
    if let Some(tag) = expected {
        if revision(path)? != tag {
            return Err("工程已被外部修改，请另存为或重新打开".into());
        }
        let permissions = fs::metadata(path).map_err(err)?.permissions();
        if permissions.readonly() {
            return Err("工程只读".into());
        }
        temp.as_file().set_permissions(permissions).map_err(err)?;
        temp.persist(path).map_err(err)?;
    } else {
        temp.persist_noclobber(path).map_err(err)?;
    }
    Ok(path.to_owned())
}
#[tauri::command]
pub async fn jve_save(
    window: tauri::WebviewWindow,
    language: DialogLanguage,
    filename: String,
    opened: Option<String>,
    entries: Files,
    unpack: bool,
    mjcf: Option<String>,
) -> Result<Option<String>> {
    let app = window.app_handle().clone();
    let ext = if unpack { "jveproj" } else { "jve" };
    check_name(&filename)?;
    if filename.contains('/') {
        return Err("工程名无效".into());
    }
    let overwrite = opened.is_some();
    let path = if let Some(path) = opened {
        PathBuf::from(path)
    } else {
        let title = if unpack {
            language.text("解包至新目录", "Unpack into new folder")
        } else {
            language.text("保存 JVE 工程", "Save JVE project")
        };
        let Some(path) = choose(
            window,
            true,
            title,
            &format!("{filename}.{ext}"),
            &[&format!("*.{ext}")],
            language,
        )
        .await?
        else {
            return Ok(None);
        };
        path
    };
    if path.extension() != Some(ext.as_ref()) {
        return Err(format!("请使用 .{ext} 扩展名"));
    }
    run_blocking(move || {
        let state = app.state::<Projects>();
        let mut opened = state.revisions.lock().map_err(err)?;
        let expected = if overwrite {
            Some(opened.get(&path).ok_or("请先打开此工程")?.clone())
        } else if path.exists() && !unpack {
            Some(revision(&path)?)
        } else {
            None
        };
        // Keep an old ZIP in its original format on Ctrl+S. Save As always
        // uses MJCF, even if the chosen destination used to be a ZIP.
        let native = if unpack || (overwrite && legacy(&mut regular(&path)?)?) {
            None
        } else {
            Some(mjcf.as_deref().ok_or("缺少 MJCF 主模型")?)
        };
        let saved = save_file(&path, &entries, expected.as_deref(), unpack, native)?;
        if !unpack {
            opened.insert(path.clone(), revision(&path)?);
        }
        let _ = remember(&app, &saved);
        Ok(Some(saved.to_string_lossy().into_owned()))
    })
    .await
}

// Resolve dependencies with the existing JSBSim search order, but supply only
// local project data to the resolver. Never fall back to the connected board.
fn collect(
    root: Option<&Path>,
    dir: Option<&Path>,
    model: &str,
    mut files: Files,
) -> Result<Files> {
    let main = crate::remote_model::main_path(model)?;
    let mut total = 0;
    let prefix = format!("aircraft/{model}/");
    if let Some(dir) = dir {
        let mut pending = vec![dir.to_owned()];
        while let Some(parent) = pending.pop() {
            for item in fs::read_dir(&parent).map_err(err)? {
                let item = item.map_err(err)?;
                if item.file_name().to_string_lossy().starts_with('.') {
                    continue;
                }
                if item.file_type().map_err(err)?.is_dir() {
                    pending.push(item.path());
                    continue;
                }
                if !item.file_type().map_err(err)?.is_file() {
                    continue;
                }
                let path = item.path();
                let name = path
                    .strip_prefix(dir)
                    .map_err(err)?
                    .to_string_lossy()
                    .replace('\\', "/");
                let ext = path
                    .extension()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_ascii_lowercase();
                let dest = format!("{prefix}{name}");
                if files.contains_key(&dest) {
                    continue;
                }
                let text = match ext.as_str() {
                    "urdf" | "params" | "param" => true,
                    "json"
                        if matches!(
                            name.as_str(),
                            "assembly.json"
                                | "px4.params.json"
                                | "visual.json"
                                | "animations.json"
                                | "visual/visual.json"
                                | "visual/animations.json"
                        ) =>
                    {
                        true
                    }
                    "glb" | "gltf" | "bin" | "obj" | "mtl" | "jpg" | "jpeg" | "png" | "bmp"
                    | "tga" | "webp" | "gif" | "dds" | "ac" | "stl" | "dae" | "3ds" | "csv"
                    | "dat" | "svg" | "ktx2" | "collision" => false,
                    "xml"
                        if name.to_lowercase().starts_with("init") || name.starts_with("reset") =>
                    {
                        true
                    }
                    _ => continue,
                };
                check_name(&dest)?;
                if files.len() >= COUNT {
                    return Err("模型资源数量超限".into());
                }
                let data = bounded(regular(&path)?, MAX - total)?;
                budget(data.len() as u64, &mut total)?;
                files.insert(
                    dest,
                    if text {
                        Entry::Text(String::from_utf8(data).map_err(err)?)
                    } else {
                        Entry::binary(&data)
                    },
                );
            }
        }
    }
    let read_local = |path: &str| -> Result<String> {
        check_name(path)?;
        let (base, rel) = if let Some(rel) = path.strip_prefix(&prefix) {
            (dir.ok_or("模型包内缺少引用")?, rel)
        } else {
            if !["engine/", "systems/", "config/models/", "scripts/"]
                .iter()
                .any(|p| path.starts_with(p))
            {
                return Err("越界引用".into());
            }
            (root.ok_or("模型包内缺少引用")?, path)
        };
        let mut full = base.to_owned();
        for p in rel.split('/') {
            full.push(p);
            if full.is_symlink() {
                return Err("不允许符号链接".into());
            }
        }
        String::from_utf8(bounded(regular(&full)?, 16 * 1024 * 1024)?).map_err(err)
    };
    if !files.contains_key(&main) {
        return Err(format!("缺少主模型 {main}"));
    }
    let (_, refs) = crate::remote_model::load(model, |path| match files.get(path) {
        Some(Entry::Text(s)) => Ok(s.clone()),
        _ => read_local(path),
    })?;
    for file in refs {
        files.insert(file.path, Entry::Text(file.xml));
    }
    for name in [
        format!("scripts/{model}.xml"),
        format!("config/models/{model}.json"),
        format!("config/models/{model}.serial.xml"),
        format!("config/models/{model}.pwm.xml"),
    ] {
        if let Ok(value) = read_local(&name) {
            files.entry(name).or_insert(Entry::Text(value));
        }
    }
    Ok(files)
}
#[tauri::command]
pub async fn jve_collect(
    app: tauri::AppHandle,
    model: String,
    source: Option<String>,
    files: Files,
    offline: bool,
) -> Result<Files> {
    run_blocking(move || collect_source(app, model, source, files, offline)).await
}

fn collect_source(
    app: tauri::AppHandle,
    model: String,
    source: Option<String>,
    mut files: Files,
    offline: bool,
) -> Result<Files> {
    crate::remote_model::main_path(&model)?;
    if offline {
        return collect(None, None, &model, files);
    }
    let mut root = None;
    let mut dir = None;
    if let Some(source) = source.filter(|s| !s.is_empty()) {
        if source.starts_with("user-model://") {
            let mut total = 0;
            for (name, path) in crate::user_model::asset_paths(&app, &source)? {
                let data = bounded(regular(&path)?, MAX - total)?;
                budget(data.len() as u64, &mut total)?;
                let tag = format!("aircraft/{model}/{name}");
                if !files.contains_key(&tag) {
                    let text = name.ends_with(".urdf")
                        || name.ends_with(".json")
                        || name.ends_with(".params")
                        || name.ends_with(".param");
                    files.insert(
                        tag,
                        if text {
                            Entry::Text(String::from_utf8(data).map_err(err)?)
                        } else {
                            Entry::binary(&data)
                        },
                    );
                }
            }
        } else {
            let path = PathBuf::from(source);
            if !app
                .state::<Projects>()
                .sources
                .lock()
                .map_err(err)?
                .contains(&path)
                || path.canonicalize().map_err(err)? != path
            {
                return Err("请重新选择原模型目录以收集工程资源".into());
            }
            if let Some(parent) = path.parent().filter(|p| p.ends_with("aircraft")) {
                root = parent.parent().map(Path::to_owned);
            }
            dir = Some(path);
        }
    } else {
        let workshop = app
            .path()
            .app_data_dir()
            .map_err(err)?
            .join("workshop/models");
        for local in [
            crate::local_sim::workshop_library(),
            Some(workshop),
            Some(crate::file_index::jsbsim_root()),
        ]
        .into_iter()
        .flatten()
        {
            let path = local.join("aircraft").join(&model);
            let main = path.join(format!("{model}.xml"));
            if path.is_symlink() || local.join("aircraft").is_symlink() || main.is_symlink() {
                continue;
            }
            if let Ok(value) = fs::read_to_string(main) {
                // A coincident name is insufficient to identify an aircraft.
                if matches!(files.get(&format!("aircraft/{model}/{model}.xml")),Some(Entry::Text(xml)) if value.trim()==xml.trim())
                {
                    dir = Some(path);
                    root = Some(local);
                    break;
                }
            }
        }
    }
    collect(root.as_deref(), dir.as_deref(), &model, files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    fn test_files() -> Files {
        Files::from([
            (
                INDEX.into(),
                Entry::Text(r#"{"format":"jve-project","version":1,"models":["Test"]}"#.into()),
            ),
            (
                "models/Test/assembly/assembly.json".into(),
                Entry::Text("{\n  \"name\":\"装配\"\n}".into()),
            ),
            (
                "models/Test/flight-controller/originals/flight.params".into(),
                Entry::Text("# QGC\r\n3\t1\tSYS_AUTOSTART\t4001\t6\r\n".into()),
            ),
            (
                "models/Test/visual/assets/机体.glb".into(),
                Entry::binary(&[0, 1, 128, 255]),
            ),
        ])
    }

    #[test]
    fn round_trip_folder_and_conflict() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("联合仿真.jve");
        let files = test_files();
        save_file(&path, &files, None, false, None).unwrap();
        assert_eq!(read_zip(regular(&path).unwrap()).unwrap(), files);
        let tag = revision(&path).unwrap();
        fs::write(&path, b"other editor").unwrap();
        assert!(save_file(&path, &files, Some(&tag), false, None).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"other editor");
        let index = save_file(&root.path().join("portable.jveproj"), &files, None, true, None).unwrap();
        let dir = index.parent().unwrap();
        assert_eq!(read_folder(dir).unwrap(), files);
        fs::write(dir.join("models/Test/visual/assets/机体.glb"), [0; 4]).unwrap();
        assert!(read_folder(dir).is_err());
        assert!(save_file(&root.path().join("portable.jveproj"), &files, None, true, None).is_err());
    }
    #[test]
    fn mjcf_project_round_trip() {
        let mut files = test_files();
        files.insert(INDEX.into(), Entry::Text(
            r#"{"format":"jve-project","version":1,"active":"Test","models":["Test"]}"#.into()
        ));
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("轮腿.jve");
        let xml = r#"<mujoco model="Test"><!-- keep --><custom><text name="other" data="42"/></custom><worldbody/></mujoco>"#;
        save_file(&path, &files, None, false, Some(xml)).unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        assert!(raw.starts_with("<mujoco ") && raw.ends_with("</mujoco>"));
        assert_eq!(read_project(regular(&path).unwrap()).unwrap(), files);
        let external = raw.replace("<!-- keep -->", "<!-- edited -->");
        let revised = mjcf::read(external.as_bytes()).unwrap();
        assert_eq!(revised["models/Test/mjcf/model.xml"], Entry::Text(xml.replace("keep", "edited")));
        let tag = revision(&path).unwrap();
        fs::write(&path, &external).unwrap();
        assert!(save_file(&path, &files, Some(&tag), false, Some(xml)).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), external);
        for bad in [
            raw.replace(r#""version":1"#, r#""version":9"#),
            raw.replace(r#"name="jve.archive" data=""#, r#"name="jve.archive" data="AAAA"#),
            raw.replace("</mujoco>", r#"<custom><text name="jve.archive" data="QQ=="/></custom></mujoco>"#),
            raw.replace(r#""active":"Test""#, r#""active":"Fake""#),
            raw.replace("<mujoco ", "<!DOCTYPE mujoco><mujoco "),
        ] {
            assert!(mjcf::read(bad.as_bytes()).is_err());
        }
        assert!(mjcf::write(Vec::new(), &files, &raw).is_err());
        assert!(mjcf::write(Vec::new(), &files, "<fdm_config/>").is_err());
    }
    #[test]
    fn rejects_path_conflicts_tampering_and_overflow() {
        for path in [
            "../file",
            "/file",
            "a/../file",
            "x//y",
            "C:/data",
            "x\\file",
            "nul.txt",
            "aux",
            "a/./x",
        ] {
            assert!(check_name(path).is_err(), "{path}");
        }
        let mut files = test_files();
        files.insert("PROJECT.JVEPROJ".into(), Entry::Text("duplicate".into()));
        assert!(write_zip(Cursor::new(Vec::new()), &files).is_err());
        let mut buf = Cursor::new(Vec::new());
        write_zip(&mut buf, &test_files()).unwrap();
        let mut bytes = buf.into_inner();
        let pos = bytes
            .windows(4)
            .position(|w| w == [0, 1, 128, 255])
            .unwrap();
        bytes[pos] = 5;
        assert!(read_zip(Cursor::new(bytes)).is_err());
        assert!(budget(MAX, &mut 1).is_err());
        let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
        archive
            .start_file(MANIFEST, SimpleFileOptions::default())
            .unwrap();
        archive
            .write_all(
                br#"{"version":1,"files":{"../escape":{"binary":false,"sha256":"","size":0}}}"#,
            )
            .unwrap();
        archive
            .start_file("../escape", SimpleFileOptions::default())
            .unwrap();
        let bytes = archive.finish().unwrap();
        assert!(read_zip(bytes).is_err());
    }
    #[test]
    fn collects_nested_references_without_original_directory() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let aircraft = root.join("aircraft/Test");
        for (path, data) in [
            (
                "aircraft/Test/Propulsion.xml",
                "<propulsion><engine file='E'><thruster file='P'/></engine></propulsion>",
            ),
            ("engine/E.xml", "<electric_engine/>"),
            ("engine/P.xml", "<propeller/>"),
            ("systems/Imu.xml", "<system/>"),
            ("aircraft/Test/initGrnd.xml", "<initialize/>"),
            ("aircraft/Test/arm.urdf", "<robot/>"),
            ("aircraft/Test/visual/body.glb", "abcd"),
            ("aircraft/Test/assembly.json", "{}"),
            ("config/models/Test.json", "{}"),
            ("scripts/Test.xml", "<runscript/>"),
            ("aircraft/Test/capture.ulg", "log"),
            ("aircraft/Test/test.params", "3 1 SYS_AUTOSTART 4001 6"),
        ] {
            let file = root.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, data).unwrap();
        }
        let src = Files::from([(
            "aircraft/Test/Test.xml".into(),
            Entry::Text(
                "<fdm_config><propulsion file='Propulsion'/><system file='Imu'/></fdm_config>"
                    .into(),
            ),
        )]);
        let mut files = collect(Some(root), Some(&aircraft), "Test", src).unwrap();
        assert_eq!(files.len(), 12, "{:?}", files.keys());
        assert!(!files.keys().any(|p| p.ends_with(".ulg")));
        drop(dir);
        files = collect(None, None, "Test", files).unwrap();
        files.remove("engine/E.xml");
        assert!(collect(None, None, "Test", files).is_err());
    }
    #[test]
    #[ignore = "optional real local models, no device access"]
    fn local_f450_and_morphquad() {
        let root =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../jsbsim_realtime/data/aviation");
        for model in ["F450_PX4", "MorphQuad"] {
            let path = crate::remote_model::main_path(model).unwrap();
            let src = Files::from([(
                path.clone(),
                Entry::Text(fs::read_to_string(root.join(&path)).unwrap()),
            )]);
            let data = collect(
                Some(&root),
                Some(&root.join("aircraft").join(model)),
                model,
                src,
            )
            .unwrap();
            assert!(data.keys().any(|p| p.starts_with("engine/")));
            println!("{}: {} files", model, data.len());
            if let Some(out) = std::env::var_os("JVE_TEST_SOURCES") {
                let (main, refs) = crate::remote_model::load(model, |path| match data.get(path) {
                    Some(Entry::Text(s)) => Ok(s.clone()),
                    _ => Err("missing".into()),
                })
                .unwrap();
                let mut lookup = HashMap::new();
                for item in &refs {
                    let key = item.path.split('/').next_back().unwrap();
                    lookup.insert(key.to_string(), item.xml.clone());
                    lookup.insert(key.trim_end_matches(".xml").into(), item.xml.clone());
                }
                let mut parsed = crate::xml_parser::parse_xml(&main, &lookup).unwrap();
                crate::remote_model::attach_sources(&mut parsed, model, &main, &refs);
                fs::write(
                    Path::new(&out).join(format!("{model}.canvas.json")),
                    serde_json::to_vec(&parsed).unwrap(),
                )
                .unwrap();
                fs::write(
                    Path::new(&out).join(format!("{model}.sources.json")),
                    serde_json::to_vec(&data).unwrap(),
                )
                .unwrap();
            }
            collect(None, None, model, data).unwrap();
        }
    }
    #[test]
    #[ignore = "UI integration fixtures produced by tests/urdf-workshop-ui.mjs"]
    fn workshop_canvas_roundtrip() {
        let out = PathBuf::from(std::env::var_os("JVE_WORKSHOP_FIXTURES").unwrap());
        let wired: serde_json::Value =
            serde_json::from_slice(&fs::read(out.join("wired.json")).unwrap()).unwrap();
        let xml = crate::xml_generator::generate_xml(&wired).unwrap();
        assert!(xml.contains("<input>robot/joint[0]/rate</input>"));
        assert!(xml.contains("<output>robot/joint[0]/target</output>"));
        assert!(!xml.contains("<urdf "));
        let parsed = crate::xml_parser::parse_xml(&xml, &Default::default()).unwrap();
        assert!(parsed["nodes"].to_string().contains("robot/joint[0]/target"));
        for model in ["WorkshopW6_04", "WorkshopW6_07"] {
            let files: Files = serde_json::from_slice(
                &fs::read(out.join(format!("{model}.entries.json"))).unwrap(),
            ).unwrap();
            let path = out.join(format!("{model}.jve"));
            let revision = path.exists().then(|| revision(&path).unwrap());
            let native = fs::read_to_string(out.join(format!("{model}.xml"))).unwrap();
            save_file(&path, &files, revision.as_deref(), false, Some(&native)).unwrap();
            let reopened = read_project(regular(&path).unwrap()).unwrap();
            assert_eq!(files, reopened);
            let prefix = format!("models/{model}/jsbsim/");
            let run: Files = reopened.into_iter().filter_map(|(name, value)| {
                name.strip_prefix(&prefix).map(|path| (path.to_string(), value))
            }).collect();
            assert!(run.contains_key(&format!("aircraft/{model}/w6.urdf")));
            assert!(run.contains_key(&format!("scripts/{model}.xml")));
            collect(None,None,model,run).unwrap();
        }
    }

    #[test]
    #[ignore = "UI integration fixture produced by tests/jve-project-ui.mjs"]
    fn package_browser_fixture() {
        let out = PathBuf::from(std::env::var_os("JVE_TEST_SOURCES").unwrap());
        let files: Files =
            serde_json::from_slice(&fs::read(out.join("browser.json")).unwrap()).unwrap();
        let path = out.join("multi.jve");
        let native = fs::read_to_string(out.join("browser.xml")).unwrap();
        save_file(
            &path,
            &files,
            if path.exists() {
                Some(revision(&path).unwrap())
            } else {
                None
            }
            .as_deref(),
            false,
            Some(&native),
        )
        .unwrap();
        let reopened = read_project(regular(&path).unwrap()).unwrap();
        assert_eq!(files, reopened);
        for model in ["F450_PX4", "MorphQuad"] {
            let prefix = format!("models/{model}/jsbsim/");
            let run: Files = read_project(regular(&path).unwrap())
                .unwrap()
                .into_iter()
                .filter_map(|(name, value)| {
                    name.strip_prefix(&prefix)
                        .map(|path| (path.to_string(), value))
                })
                .collect();
            collect(None, None, model, run).unwrap();
        }
        fs::write(
            out.join("reopened.json"),
            serde_json::to_vec(&reopened).unwrap(),
        )
        .unwrap();
    }
}
