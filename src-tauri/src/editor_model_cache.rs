//! Checked copies of the inputs used by the editor's existing model loader.
use crate::{ftp_sync as ftp, model_read::ReadControl, model_versions, remote_model, romfs_network, transport, usb_file};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};

pub(crate) type Stamps = BTreeMap<String, Option<String>>;
pub(crate) type Contents = BTreeMap<String, String>;
pub(crate) const MAX_PATHS: usize = 512;
const MAX_CACHE: u64 = 96 * 1024 * 1024;
const USB_COMMAND_LIMIT: usize = 512;
// Increment when parsing identical model XML would produce a different editor graph.
const GRAPH_REVISION: u32 = 1;

#[derive(Clone, Copy)]
pub(crate) enum Target {
    Network(Ipv4Addr),
    Usb(usb_file::UsbDeviceAddress),
}

impl Target {
    pub(crate) fn current() -> Result<Self, String> {
        if ftp::use_usb() {
            match usb_file::ping_device() {
                Ok((device, _)) => return Ok(Self::Usb(device)),
                Err(error) if transport::mode() == transport::TransportMode::Usb => return Err(error),
                Err(_) => {}
            }
        }
        transport::network_host().map(Self::Network).ok_or("未发现仿真机".into())
    }

    pub(crate) fn cache_key(self) -> String {
        match self {
            Self::Network(host) => format!("network-{host}"),
            Self::Usb(device) => format!("usb-{:x}", Sha256::digest(format!("{device:?}"))),
        }
    }

    fn cache_path(self, cache_dir: &Path, model: &str) -> PathBuf {
        cache_dir.join("checked-models-v1").join(self.cache_key()).join(format!("{model}.json"))
    }

    pub(crate) fn check(self, model: &str, paths: &[String], control: &ReadControl) -> Result<Option<Batch>, String> {
        if paths.is_empty() || paths.len() > MAX_PATHS { return Err("模型校验路径数量超限".into()); }
        control.check()?;
        match self {
            Self::Network(host) => romfs_network::model_check(host, model, paths, control)?
                .map(|output| Batch::parse(&output, paths)).transpose(),
            Self::Usb(device) => {
                let prefix = format!("jsbsim --model-check {model} ");
                let mut batch = Batch { head: None, stamps: Stamps::new() };
                let mut start = 0;
                while start < paths.len() {
                    control.check()?;
                    let mut command = prefix.clone();
                    let mut end = start;
                    for path in &paths[start..] {
                        let comma = usize::from(end != start);
                        if command.len() + comma + path.len() > USB_COMMAND_LIMIT { break; }
                        if comma != 0 { command.push(','); }
                        command.push_str(path);
                        end += 1;
                    }
                    if end == start { return Err("USB 模型校验路径过长".into()); }
                    let output = usb_file::nsh_execute_at(&command, device)?;
                    if !output.lines().any(|line| line.starts_with("MODEL_CHECK 1 ")) { return Ok(None); }
                    let reply = Batch::parse(&output, &paths[start..end])?;
                    batch.head = reply.head;
                    batch.stamps.extend(reply.stamps);
                    start = end;
                }
                Ok(Some(batch))
            }
        }
    }

    fn read(self, path: &str, stamp: &str, control: &ReadControl) -> Result<String, String> {
        let content = match (self, stamp.starts_with('R')) {
            (Self::Network(host), true) => romfs_network::read_text_at(host, path, control)?,
            (Self::Network(_), false) => String::from_utf8(ftp::read_ftp_bytes(path, control)?).map_err(|e| e.to_string())?,
            (Self::Usb(device), romfs) => {
                let root = if romfs { "romfs/jsbsim" } else { "jsbsim" };
                let value = usb_file::read_model_text_at(&format!("{root}/{path}"), device, control)?;
                if romfs { value.replace('\r', "") } else { value }
            }
        };
        if !matches_stamp(&content, stamp) {
            return Err(format!("校验后模型文件已变化，请重新切换：{path}"));
        }
        Ok(content)
    }
}

pub(crate) struct Batch {
    head: Option<String>,
    pub(crate) stamps: Stamps,
}

impl Batch {
    fn parse(output: &str, paths: &[String]) -> Result<Self, String> {
        let mut lines = output.lines().map(str::trim);
        let head = lines.find_map(|line| line.strip_prefix("MODEL_CHECK 1 "))
            .ok_or("仿真机未返回可识别的模型校验结果")?;
        let head = match head {
            "-" | "!" => None,
            id => {
                model_versions::Revision::parse(id).filter(|revision| revision.number.is_some())
                    .ok_or("仿真机返回的模型版本无效")?;
                Some(id.to_owned())
            }
        };
        let mut stamps = Stamps::new();
        for path in paths {
            let stamp = match lines.next() {
                Some("-") => None,
                Some(stamp) if stamp.len() == 65 && matches!(stamp.as_bytes()[0], b'S' | b'R') &&
                    stamp.as_bytes()[1..].iter().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) =>
                    Some(stamp.to_owned()),
                _ => return Err(format!("仿真机无法核对模型文件：{path}")),
            };
            stamps.insert(path.clone(), stamp);
        }
        if lines.next() != Some("MODEL_CHECK_END") { return Err("模型校验结果不完整".into()); }
        Ok(Self { head, stamps })
    }
}

#[derive(Serialize, Deserialize)]
struct Cache {
    #[serde(default)]
    graph_revision: u32,
    observed: Stamps,
    contents: Contents,
    graph_paths: BTreeSet<String>,
    data: Value,
    head: Option<String>,
}

pub(crate) fn matches_stamp(content: &str, stamp: &str) -> bool {
    stamp.get(1..) == Some(format!("{:x}", Sha256::digest(content.as_bytes())).as_str())
}

pub(crate) fn cached_sources(cache_dir: &Path, target: Target, model: &str) -> Option<(Vec<String>, Contents)> {
    let cache = read_cache(&target.cache_path(cache_dir, model))?;
    Some((cache.observed.into_keys().collect(), cache.contents))
}

fn read_cache(path: &Path) -> Option<Cache> {
    if std::fs::metadata(path).ok()?.len() > MAX_CACHE { return None; }
    let cache: Cache = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    if cache.observed.len() > MAX_PATHS || !cache.data["nodes"].is_array() || !cache.data["edges"].is_array() {
        return None;
    }
    for (name, stamp) in &cache.observed {
        if let Some(stamp) = stamp {
            let content = cache.contents.get(name)?;
            if !matches_stamp(content, stamp) {
                return None;
            }
        }
    }
    Some(cache)
}

fn write_cache(path: &Path, cache: &Cache) {
    let Some(parent) = path.parent() else { return };
    let Ok(bytes) = serde_json::to_vec(cache) else { return };
    if bytes.len() as u64 > MAX_CACHE || fs::create_dir_all(parent).is_err() { return; }
    let Ok(nonce) = getrandom::u64() else { return };
    let temporary = parent.join(format!(".{nonce:016x}.tmp"));
    if fs::write(&temporary, bytes).and_then(|_| fs::rename(&temporary, path)).is_err() {
        let _ = fs::remove_file(&temporary);
    }
}

pub(crate) struct Reader<'a> {
    target: Target,
    model: &'a str,
    control: &'a ReadControl,
    reusable: Vec<&'a Contents>,
    stamps: Stamps,
    pub(crate) observed: Stamps,
    contents: Contents,
    downloaded: Vec<String>,
    pub(crate) failure: Option<String>,
}

impl<'a> Reader<'a> {
    pub(crate) fn new(target: Target, model: &'a str, control: &'a ReadControl, stamps: Stamps,
                      reusable: Vec<&'a Contents>) -> Self {
        Self { target, model, control, stamps, reusable, observed: Stamps::new(), contents: Contents::new(),
            downloaded: Vec::new(), failure: None }
    }

    pub(crate) fn file(&mut self, path: &str) -> Result<Option<String>, String> {
        let stamp = self.stamps.get(path).ok_or_else(|| format!("缺少 {path} 的校验结果"))?;
        let Some(stamp) = stamp else {
            self.observed.insert(path.to_owned(), None);
            return Ok(None);
        };
        if let Some(content) = self.contents.get(path) { return Ok(Some(content.clone())); }
        let previous_file = self.reusable.iter().filter_map(|files| files.get(path))
            .find(|text| matches_stamp(text, stamp));
        let content = if let Some(content) = previous_file {
            content.clone()
        } else {
            let content = self.target.read(path, stamp, self.control)?;
            self.downloaded.push(path.to_owned());
            content
        };
        self.observed.insert(path.to_owned(), Some(stamp.clone()));
        self.contents.insert(path.to_owned(), content.clone());
        Ok(Some(content))
    }
}

impl remote_model::SourceReader for Reader<'_> {
    fn prepare(&mut self, paths: &[String]) -> Result<(), String> {
        let missing: Vec<_> = paths.iter().filter(|p| !self.stamps.contains_key(*p)).cloned().collect();
        for paths in missing.chunks(MAX_PATHS) {
            let reply = self.target.check(self.model, paths, self.control)?.ok_or("模型校验能力已失效")?;
            self.stamps.extend(reply.stamps);
        }
        Ok(())
    }

    fn download(&mut self, path: &str) -> Result<String, String> {
        match self.file(path) {
            Ok(Some(content)) => Ok(content),
            Ok(None) => Err(format!("文件不存在：{path}")),
            Err(error) => {
                self.failure = Some(error.clone());
                Err(error)
            }
        }
    }
}

fn response(cache: Cache, model: &str, status: &str, changed: Vec<String>, downloaded: Vec<String>) -> Value {
    let [environment, pwm, serial] = model_versions::config_paths(model).map(|path| cache.contents.get(&path).cloned());
    let fingerprint = format!("{:x}", Sha256::digest(
        serde_json::to_vec(&(cache.graph_revision, &cache.observed)).expect("serializable model stamps"),
    ));
    serde_json::json!({
        "status": status, "revision": cache.head.as_deref().and_then(model_versions::Revision::parse),
        "data": cache.data, "serial": serial, "pwm": pwm, "environment": environment,
        "fingerprint": fingerprint, "changed": changed, "downloaded": downloaded
    })
}

pub(crate) fn open(cache_dir: PathBuf, model: &str, request: &ReadControl,
                   parse: impl FnOnce(String, Vec<remote_model::RemoteXml>) -> Result<Value, String>) -> Result<Value, String> {
    let main = remote_model::main_path(model)?;
    if model.len() > 64 || model.starts_with('.') || model.contains("..") {
        return Err("无效的模型目录名".into());
    }
    let target = Target::current()?;
    let disk = target.cache_path(&cache_dir, model);
    let previous = read_cache(&disk);
    let layout_path = ftp::editor_layout_path(model);
    let sidecars: Vec<_> = model_versions::config_paths(model).into_iter().chain([
        layout_path.clone(), ftp::model_parameter_sets::path(model),
    ]).collect();
    let paths: Vec<_> = previous.as_ref().map_or_else(
        || std::iter::once(main.clone()).chain(sidecars.iter().cloned()).collect(),
        |cache| cache.observed.keys().cloned().collect(),
    );
    let mut batch = match target.check(model, &paths, request) {
        Ok(Some(batch)) => batch,
        Ok(None) => return Ok(serde_json::json!({ "status": "unsupported" })),
        Err(error) => {
            request.check()?;
            let mut cache = previous.ok_or(error)?;
            if cache.graph_revision != GRAPH_REVISION {
                let (xml, refs) = remote_model::load(model, |path| {
                    cache.contents.get(path).cloned().ok_or_else(|| format!("缓存中缺少模型文件：{path}"))
                })?;
                let mut data = parse(xml, refs)?;
                data["editorLayout"] = serde_json::json!(cache.contents.get(&layout_path));
                cache.data = data;
                cache.graph_revision = GRAPH_REVISION;
                write_cache(&disk, &cache);
            }
            return Ok(response(cache, model, "offline", Vec::new(), Vec::new()));
        }
    };
    if let Some(previous) = previous.as_ref().filter(|cache|
        cache.graph_revision == GRAPH_REVISION && cache.observed == batch.stamps
    ) {
        let cache = Cache {
            graph_revision: GRAPH_REVISION,
            observed: previous.observed.clone(), contents: previous.contents.clone(),
            graph_paths: previous.graph_paths.clone(), data: previous.data.clone(), head: batch.head.take(),
        };
        if cache.head != previous.head {
            write_cache(&disk, &cache);
        }
        return Ok(response(cache, model, "cached", Vec::new(), Vec::new()));
    }

    let reuse_graph = previous.as_ref().is_some_and(|cache|
        cache.graph_revision == GRAPH_REVISION && cache.graph_paths.iter().all(
            |name| cache.observed.get(name) == batch.stamps.get(name)));
    let reusable = previous.iter().map(|cache| &cache.contents).collect();
    let mut reader = Reader::new(target, model, request, batch.stamps, reusable);
    let (mut data, graph_paths) = if reuse_graph {
        let cache = previous.as_ref().unwrap();
        for path in &cache.graph_paths { reader.file(path)?; }
        (cache.data.clone(), cache.graph_paths.clone())
    } else {
        let result = remote_model::load_with_reader(model, &mut reader);
        if let Some(error) = reader.failure.take() { return Err(error); }
        let (xml, references) = result?;
        let paths = reader.observed.keys().cloned().collect();
        (parse(xml, references)?, paths)
    };
    for path in &sidecars { reader.file(path)?; }
    data["editorLayout"] = serde_json::json!(reader.contents.get(&layout_path));
    let paths: Vec<_> = reader.observed.keys().cloned().collect();
    let last = target.check(model, &paths, request)?.ok_or("模型校验能力已失效")?;
    if last.stamps != reader.observed {
        return Err("读取期间仿真机模型已改变，请重新切换".into());
    }
    let changed = previous.as_ref().map_or_else(Vec::new, |cache| {
        let existing: BTreeSet<_> = cache.observed.keys().chain(reader.observed.keys()).collect();
        existing.into_iter().filter(|path| cache.observed.get(*path) != reader.observed.get(*path)).cloned().collect()
    });
    let cache = Cache { graph_revision: GRAPH_REVISION, observed: reader.observed, contents: reader.contents,
        graph_paths, data, head: last.head };
    write_cache(&disk, &cache);
    Ok(response(cache, model, if previous.is_some() { "updated" } else { "loaded" }, changed, reader.downloaded))
}
