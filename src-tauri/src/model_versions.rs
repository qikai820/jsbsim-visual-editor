//! Immutable snapshots of the source files used by a simulator model.
use crate::{editor_model_cache as checked, ftp_sync as ftp, model_read::ReadControl, remote_model, transport};
use ftp::model_parameter_sets;
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

type Files = BTreeMap<String, Option<String>>;
const LIMIT: usize = 64 * 1024 * 1024;
const MAX_FILES: usize = 2200;
// Keep the complete archive filename within the USB file service's 32-byte limit.
const MAX_VERSION_NUMBER: u32 = 9_999_999;
pub(crate) static MODEL_WRITE: Mutex<()> = Mutex::new(());
static LAST_CAPTURE: Mutex<Option<CaptureCache>> = Mutex::new(None);

struct CaptureCache {
    target: String,
    model: String,
    contents: checked::Contents,
    checked_paths: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct Snapshot {
    version: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    number: Option<u32>,
    model: String,
    note: String,
    files: Files,
    digest: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Revision {
    pub id: String,
    pub number: Option<u32>,
    pub created_at_ms: u64,
}

impl Revision {
    pub(crate) fn parse(id: &str) -> Option<Self> {
        let (prefix, suffix) = id.split_once('-')?;
        let (middle, nonce) = suffix.split_once('-')?;
        if !hex_field(nonce, 8) {
            return None;
        }
        let (number, timestamp) = if let Some(number) = prefix.strip_prefix('v') {
            if number.starts_with('0') || !number.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            let number: u32 = number.parse().ok()?;
            if !(1..=MAX_VERSION_NUMBER).contains(&number) {
                return None;
            }
            (Some(number), middle)
        } else {
            // Existing archives and automatic backups have a timestamp and
            // the original content digest prefix in their names.
            if !hex_field(middle, 8) {
                return None;
            }
            (None, prefix)
        };
        if !hex_field(timestamp, 11) {
            return None;
        }
        Some(Self {
            id: id.into(),
            number,
            created_at_ms: u64::from_str_radix(timestamp, 16).ok()?,
        })
    }

    fn label(&self) -> String {
        self.number
            .map_or_else(|| self.id.clone(), |number| format!("v{number}"))
    }
}

#[derive(Serialize)]
pub struct Preview {
    note: String,
    count: usize,
    changes: Vec<Change>,
    token: String,
}

#[derive(Serialize)]
pub struct RestoreResult {
    pub count: usize,
    pub revision: Option<Revision>,
}

#[derive(Serialize)]
struct Change {
    path: String,
    current: Option<String>,
    target: Option<String>,
}

fn component(s: &str) -> bool {
    !s.is_empty()
        && s != "."
        && !s.contains("..")
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

fn directory(model: &str) -> Result<String, String> {
    if !component(model) {
        return Err("模型目录名无效".into());
    }
    Ok(format!("versions/{model}"))
}

fn main_path(model: &str) -> String {
    format!("aircraft/{model}/{model}.xml")
}

pub(crate) fn config_paths(model: &str) -> [String; 3] {
    ["json", "pwm.xml", "serial.xml"].map(|ext| format!("config/models/{model}.{ext}"))
}

pub(crate) fn validate_path(model: &str, path: &str) -> Result<(), String> {
    let xml = path.to_ascii_lowercase().ends_with(".xml")
        && (path.starts_with(&format!("aircraft/{model}/"))
            || path.starts_with("systems/")
            || path.starts_with("engine/"));
    if path.len() > 206
        || !path.split('/').all(component)
        || !(xml || config_paths(model).iter().any(|p| p == path) || path == ftp::editor_layout_path(model)
            || path == model_parameter_sets::path(model))
    {
        return Err(format!("不支持的模型版本路径 {path}"));
    }
    Ok(())
}

fn digest(value: &impl Serialize) -> Result<String, String> {
    let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn hex_field(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn models() -> Result<Vec<String>, String> {
    if !ftp::sd_directory("")?
        .iter()
        .any(|name| name.eq_ignore_ascii_case("versions"))
    {
        return Ok(Vec::new());
    }
    let mut names: Vec<_> = ftp::sd_children("versions")?
        .into_iter()
        .filter(|(name, dir)| *dir && component(name))
        .map(|(name, _)| name)
        .collect();
    names.sort_unstable();
    Ok(names)
}

pub fn list(model: &str) -> Result<Vec<Revision>, String> {
    let mut revisions: Vec<_> = ftp::sd_directory(&directory(model)?)?
        .into_iter()
        .filter_map(|name| Revision::parse(name.strip_suffix(".gz")?))
        .collect();
    revisions.sort_unstable_by(|a, b| (b.created_at_ms, &b.id).cmp(&(a.created_at_ms, &a.id)));
    Ok(revisions)
}

fn latest_numbered(revisions: &[Revision]) -> Option<&Revision> {
    revisions
        .iter()
        .filter(|item| item.number.is_some())
        .max_by_key(|item| item.number)
}

pub fn catalog() -> Result<BTreeMap<String, Revision>, String> {
    let mut catalog = BTreeMap::new();
    for model in models()? {
        if let Some(revision) = latest_numbered(&list(&model)?) {
            catalog.insert(model, revision.clone());
        }
    }
    Ok(catalog)
}

// Confirm absence with the parent listing. A read failure on a listed file
// must block a save, since this snapshot might be needed to recover it.
fn read_file(path: &str) -> Result<Option<String>, String> {
    if path.ends_with("/editor.layout.json") {
        return ftp::read_editor_layout(path);
    }
    if model_parameter_sets::model_from_path(path).is_some() {
        return model_parameter_sets::read(path);
    }
    let (parent, name) = path.rsplit_once('/').ok_or("模型文件路径无效")?;
    match ftp::read_sd_bytes(path, LIMIT) {
        Ok(bytes) => {
            return String::from_utf8(bytes)
                .map(Some)
                .map_err(|e| format!("{path}: {e}"))
        }
        Err(error)
            if ftp::sd_directory(parent)?
                .iter()
                .any(|item| item.eq_ignore_ascii_case(name)) =>
        {
            return Err(format!("{path}: {error}"))
        }
        Err(_) => {}
    }
    let result = if path.ends_with(".json") {
        ftp::download_config(path)
    } else {
        ftp::download_path(path)
    };
    match result {
        Ok(text) => Ok(Some(text)),
        Err(error) => {
            if ftp::library_entry_exists(path)? {
                Err(format!("{path}: {error}"))
            } else {
                Ok(None)
            }
        }
    }
}

fn check_files(model: &str, files: &Files) -> Result<(), String> {
    if !files.contains_key(&main_path(model)) || files.len() > MAX_FILES {
        return Err("模型版本缺少主文件或文件数超限".into());
    }
    for path in files.keys() {
        validate_path(model, path)?;
    }
    Ok(())
}

fn listed_sd_path(path: &str) -> Result<bool, String> {
    let mut parent = String::new();
    for part in path.split('/') {
        if !ftp::sd_directory(&parent)?.iter().any(|name| name == part) {
            return Ok(false);
        }
        if !parent.is_empty() {
            parent.push('/');
        }
        parent.push_str(part);
    }
    Ok(true)
}

fn collect_sources(
    main: String,
    source: Option<String>,
    paths: BTreeSet<String>,
    mut read: impl FnMut(&str) -> Result<Option<String>, String>,
    mut listed: impl FnMut(&str) -> Result<bool, String>,
) -> Result<Files, String> {
    let mut by_name = BTreeMap::<String, Vec<String>>::from([(
        main.to_ascii_lowercase(),
        vec![main.clone()],
    )]);
    let mut size = source.as_ref().map_or(0, String::len);
    // Prefer the canonical entry point when a case-insensitive volume lists
    // its actual name with a different spelling.
    let mut files = Files::from([(main.clone(), source)]);
    for path in paths.into_iter().filter(|path| path != &main) {
        let text = read(&path)?;
        let names = by_name.entry(path.to_ascii_lowercase()).or_default();
        let mut alias = None;
        for (index, existing) in names.iter().enumerate() {
            // Coincidentally identical files on a case-sensitive volume are
            // still independent when both spellings appear in its directory.
            if text.is_none() || files[existing] != text {
                continue;
            }
            let existing_listed = listed(existing)?;
            let path_listed = listed(&path)?;
            if !existing_listed || !path_listed {
                alias = Some((index, !existing_listed && path_listed && existing != &main));
                break;
            }
        }
        if let Some((index, use_listed_name)) = alias {
            if use_listed_name {
                files.remove(&names[index]);
                names[index] = path.clone();
                files.insert(path, text);
            }
            continue;
        }
        size += text.as_ref().map_or(0, String::len);
        if size > LIMIT {
            return Err("模型快照超过 64 MiB".into());
        }
        names.push(path.clone());
        files.insert(path, text);
    }
    Ok(files)
}

fn aircraft_xml(model: &str) -> Result<Vec<String>, String> {
    if !ftp::sd_directory("aircraft")?
        .iter()
        .any(|name| name.eq_ignore_ascii_case(model))
    {
        return Ok(Vec::new());
    }
    let mut files = Vec::new();
    let mut pending = vec![format!("aircraft/{model}")];
    while let Some(parent) = pending.pop() {
        for (name, directory) in ftp::sd_children(&parent)? {
            if name.starts_with('.') || !(directory || name.to_ascii_lowercase().ends_with(".xml"))
            {
                continue;
            }
            let path = format!("{parent}/{name}");
            if !component(&name) || path.len() > 206 {
                return Err(format!("模型文件路径无效 {path}"));
            }
            if directory {
                pending.push(path);
            } else {
                files.push(path);
            }
            if pending.len() + files.len() > MAX_FILES {
                return Err("模型目录过大".into());
            }
        }
    }
    Ok(files)
}

fn source_paths(model: &str, extras: &[String]) -> Result<(BTreeSet<String>, BTreeSet<String>), String> {
    directory(model)?;
    let mut paths: BTreeSet<_> = extras.iter().cloned().chain(config_paths(model)).collect();
    paths.insert(ftp::editor_layout_path(model));
    paths.insert(model_parameter_sets::path(model));
    let listed: BTreeSet<_> = aircraft_xml(model)?.into_iter().collect();
    paths.extend(listed.iter().cloned());
    if paths.len() > MAX_FILES {
        return Err("模型文件数超限".into());
    }
    Ok((paths, listed))
}

fn sources(model: &str, extras: Vec<String>, resolve: bool) -> Result<Files, String> {
    let (mut paths, listed) = source_paths(model, &extras)?;
    let main = main_path(model);
    let source = read_file(&main)?;
    let mut resolved_sources = BTreeMap::new();
    if let Some(source) = source.as_ref().filter(|_| resolve) {
        let (_, refs) = remote_model::load(model, |path| {
            if path == main {
                Ok(source.clone())
            } else if paths.contains(path) {
                let text = read_file(path)?.ok_or_else(|| format!("文件不存在：{path}"))?;
                resolved_sources.insert(path.to_owned(), text.clone());
                Ok(text)
            } else {
                ftp::download_path(path)
            }
        })?;
        for reference in refs {
            validate_path(model, &reference.path)?;
            // The loader resolves reference names. Snapshot the exact SD bytes,
            // including line endings, with the same failed-read checks as the main file.
            paths.insert(reference.path);
        }
    }
    for path in &paths {
        validate_path(model, path)?;
    }
    let files = collect_sources(main, source, paths,
        |path| match resolved_sources.remove(path) {
            Some(text) => Ok(Some(text)),
            None => read_file(path),
        },
        |path| if listed.contains(path) { Ok(true) } else { listed_sd_path(path) },
    )?;
    check_files(model, &files)?;
    Ok(files)
}

fn batch_stamps(target: checked::Target, model: &str, paths: &[String], control: &ReadControl)
    -> Result<Option<checked::Stamps>, String>
{
    let mut stamps = checked::Stamps::new();
    for paths in paths.chunks(checked::MAX_PATHS) {
        let Some(batch) = target.check(model, paths, control)? else { return Ok(None) };
        stamps.extend(batch.stamps);
    }
    Ok(Some(stamps))
}

fn present_files(files: &Files) -> checked::Contents {
    files.iter().filter_map(|(path, text)| text.as_ref().map(|text| (path.clone(), text.clone()))).collect()
}

fn checked_sources(model: &str, extras: &[String], resolve: bool, cache_dir: &Path,
                   verified: &checked::Contents) -> Result<Option<(Files, CaptureCache)>, String> {
    // The network reader and the backup both normalize ROMFS line endings.
    // USB backups continue to archive the raw ROMFS bytes.
    let Ok(target @ checked::Target::Network(_)) = checked::Target::current() else { return Ok(None) };
    let (mut paths, listed) = source_paths(model, extras)?;
    let main = main_path(model);
    for path in &paths { validate_path(model, path)?; }
    let key = target.cache_key();
    let old = LAST_CAPTURE.lock().map_err(|e| e.to_string())?.take()
        .filter(|cache| cache.target == key && cache.model == model);
    let (editor_paths, editor_files) = checked::cached_sources(cache_dir, target, model).unwrap_or_default();
    let queried: Vec<_> = paths.iter().cloned().chain([main.clone()]).chain(editor_paths)
        .chain(old.iter().flat_map(|cache| cache.checked_paths.iter().cloned()))
        .collect::<BTreeSet<_>>().into_iter().collect();
    let control = ReadControl::default();
    let Some(stamps) = batch_stamps(target, model, &queried, &control)? else { return Ok(None) };
    for (path, text) in verified {
        if !stamps.get(path).and_then(Option::as_deref).is_some_and(|stamp| checked::matches_stamp(text, stamp)) {
            return Err(format!("{path} 在回读后已变化，请重新核对后提交版本"));
        }
    }
    let archive = if old.is_none() {
        list(model)?.first().and_then(|revision| read_snapshot(model, revision).ok())
            .map(|snapshot| present_files(&snapshot.files))
    } else { None };
    let mut reusable = vec![verified, &editor_files];
    reusable.extend(old.iter().map(|cache| &cache.contents));
    reusable.extend(archive.iter());

    let mut reader = checked::Reader::new(target, model, &control, stamps, reusable);
    let source = reader.file(&main)?;
    if resolve && source.is_some() {
        let load = remote_model::load_with_reader(model, &mut reader);
        if let Some(error) = reader.failure.take() { return Err(error); }
        for reference in load?.1 {
            validate_path(model, &reference.path)?;
            paths.insert(reference.path);
        }
    }
    let files = collect_sources(main, source, paths, |path| reader.file(path),
        |path| if listed.contains(path) { Ok(true) } else { listed_sd_path(path) })?;
    check_files(model, &files)?;

    // Recheck source selection, including previously absent higher-priority
    // files, and the directory inventory before publishing a snapshot.
    let checked_paths: Vec<_> = reader.observed.keys().cloned().collect();
    if BTreeSet::from_iter(aircraft_xml(model)?) != listed ||
        batch_stamps(target, model, &checked_paths, &control)?.as_ref() != Some(&reader.observed)
    {
        return Err("采集版本期间仿真机模型已变化，请重新核对后保存".into());
    }
    let cache = CaptureCache { target: key, model: model.to_owned(), contents: present_files(&files), checked_paths };
    Ok(Some((files, cache)))
}

fn read_snapshot(model: &str, revision: &Revision) -> Result<Snapshot, String> {
    let path = format!("{}/{}.gz", directory(model)?, revision.id);
    let bytes = ftp::read_sd_bytes(&path, LIMIT + 1024 * 1024)?;
    decode(model, revision, &bytes)
}

fn decode(model: &str, revision: &Revision, bytes: &[u8]) -> Result<Snapshot, String> {
    let mut raw = Vec::new();
    GzDecoder::new(bytes)
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut raw)
        .map_err(|e| format!("版本解压失败：{e}"))?;
    if raw.len() > LIMIT {
        return Err("模型快照超过 64 MiB".into());
    }
    let snapshot: Snapshot =
        serde_json::from_slice(&raw).map_err(|e| format!("版本格式无效：{e}"))?;
    check_files(model, &snapshot.files)?;
    let sum = digest(&snapshot.files)?;
    if snapshot.version != 1
        || snapshot.model != model
        || snapshot.number != revision.number
        || snapshot.digest != sum
        || (revision.number.is_none() && revision.id.split('-').nth(1) != Some(&sum[..8]))
    {
        return Err("模型版本校验失败".into());
    }
    Ok(snapshot)
}

fn commit_note(note: &str, default: &str) -> Result<String, String> {
    let note = note.trim();
    if note.chars().count() > 160 {
        return Err("提交说明最多 160 字".into());
    }
    Ok(if note.is_empty() { default } else { note }.into())
}

fn store(model: &str, note: String, files: Files, phase: Phase) -> Result<Revision, String> {
    check_files(model, &files)?;
    let sum = digest(&files)?;
    let revisions = list(model)?;
    let latest = latest_numbered(&revisions);
    let duplicate = match phase {
        Phase::Before => revisions.first(),
        Phase::Saved => latest,
        Phase::Manual => None,
    };
    if let Some(previous) = duplicate {
        if read_snapshot(model, previous).is_ok_and(|snapshot| {
            snapshot.digest == sum && (phase == Phase::Before || snapshot.note == note)
        }) {
            return Ok(previous.clone());
        }
    }
    let number = if phase == Phase::Before {
        None
    } else {
        Some(latest.and_then(|item| item.number).unwrap_or(0) + 1)
    };
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64;
    let stamp = revisions
        .first()
        .map_or(now_ms, |item| now_ms.max(item.created_at_ms + 1));
    let nonce = getrandom::u32().map_err(|e| e.to_string())?;
    let id = match number {
        Some(number) => format!("v{number}-{stamp:011x}-{nonce:08x}"),
        None => format!("{stamp:011x}-{}-{nonce:08x}", &sum[..8]),
    };
    let revision = Revision::parse(&id).ok_or("无法分配模型版本号")?;
    let snapshot = Snapshot {
        version: 1,
        number,
        model: model.into(),
        note,
        files,
        digest: sum,
    };
    let data = serde_json::to_vec(&snapshot).map_err(|e| e.to_string())?;
    if data.len() > LIMIT {
        return Err("模型快照超过 64 MiB".into());
    }
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(&data).map_err(|e| e.to_string())?;
    let compressed = encoder.finish().map_err(|e| e.to_string())?;
    ftp::write_sd_archive(&format!("{}/{id}.gz", directory(model)?), &compressed)?;
    Ok(revision)
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Manual,
    Before,
    Saved,
}

pub fn capture(
    model: &str,
    paths: Vec<String>,
    note: String,
    phase: Phase,
) -> Result<Revision, String> {
    capture_impl(model, paths, note, phase, None)
}

pub(crate) fn capture_checked(model: &str, paths: Vec<String>, note: String, phase: Phase,
                              cache_dir: &Path, verified: checked::Contents) -> Result<Revision, String> {
    capture_impl(model, paths, note, phase, Some((cache_dir, verified)))
}

fn capture_impl(model: &str, paths: Vec<String>, note: String, phase: Phase,
                cached: Option<(&Path, checked::Contents)>) -> Result<Revision, String> {
    let note = commit_note(
        &note,
        match phase {
            Phase::Manual => "手动提交当前模型",
            Phase::Before => "保存前备份",
            Phase::Saved => "更新模型源文件",
        },
    )?;
    let _lock = MODEL_WRITE.lock().map_err(|e| e.to_string())?;
    // Before a write use the reviewed path set even if the previous main XML
    // is damaged or an interrupted earlier save left a reference missing.
    if let Some((cache_dir, verified)) = cached.filter(|_| phase != Phase::Manual) {
        if let Some((files, cache)) = checked_sources(model, &paths, phase != Phase::Before, cache_dir, &verified)? {
            let revision = store(model, note, files, phase)?;
            *LAST_CAPTURE.lock().map_err(|e| e.to_string())? = Some(cache);
            return Ok(revision);
        }
    }
    let files = sources(model, paths, phase != Phase::Before)?;
    store(model, note, files, phase)
}

/// The configuration dialog can save a model's JSON independently of the
/// graph editor. Keep its existing confirmation and archive the same model.
pub fn save_config(
    path: &str,
    content: &str,
    in_batch: bool,
    note: &str,
) -> Result<Option<Revision>, String> {
    let _lock = MODEL_WRITE.lock().map_err(|e| e.to_string())?;
    let model = path
        .strip_prefix("config/models/")
        .and_then(|s| s.strip_suffix(".json"));
    let Some(model) = model.filter(|_| !in_batch) else {
        ftp::upload_config(path, content)?;
        return Ok(None);
    };
    directory(model)?;
    let note = commit_note(note, "更新模型仿真配置")?;
    serde_json::from_str::<serde_json::Value>(content).map_err(|e| e.to_string())?;
    let mut files = sources(model, Vec::new(), true)?;
    if files.get(path).and_then(Option::as_deref) == Some(content) {
        return store(model, note, files, Phase::Saved).map(Some);
    }
    store(model, "配置保存前备份".into(), files.clone(), Phase::Before)?;
    if read_file(path)? != files[path] {
        return Err("模型配置在保存前发生变化，请重新读取".into());
    }
    ftp::upload_config(path, content)?;
    files.insert(path.into(), Some(content.into()));
    store(model, note, files, Phase::Saved)
        .map(Some)
        .map_err(|e| format!("模型配置已写入，无法提交版本：{e}"))
}

pub fn save_editor_layout(
    model: &str,
    paths: Vec<String>,
    content: &str,
    expected: Option<&str>,
    note: &str,
) -> Result<Revision, String> {
    let path = ftp::editor_layout_path(model);
    ftp::validate_editor_layout(&path, content)?;
    let note = commit_note(note, "更新画布布局")?;
    let _lock = MODEL_WRITE.lock().map_err(|e| e.to_string())?;
    let mut files = sources(model, paths, true)?;
    let previous = files[&path].as_deref();
    if previous != Some(content) {
        if previous != expected {
            return Err("仿真机画布布局在对比后已变化，请重新对比".into());
        }
        store(model, "布局保存前备份".into(), files.clone(), Phase::Before)?;
        if ftp::read_editor_layout(&path)?.as_deref() != previous {
            return Err("仿真机画布布局在保存前已变化，请重新对比".into());
        }
        // The transport verifies the final pathname byte for byte. Reuse the
        // model bytes collected for the backup when only the layout changed.
        ftp::upload_config(&path, content)?;
        files.insert(path, Some(content.into()));
    }
    store(model, note, files, Phase::Saved)
        .map_err(|error| format!("画布布局已回读，版本提交失败。再次保存可重试：{error}"))
}

#[derive(Serialize)]
pub struct ParameterSets {
    document: model_parameter_sets::Document,
    token: String,
    revision: Option<Revision>,
}

fn parameter_sets_token(model: &str, content: Option<&str>) -> Result<String, String> {
    digest(&(model, ftp::transport_source(), transport::network_host(), content))
}

pub fn read_parameter_sets(model: &str) -> Result<ParameterSets, String> {
    directory(model)?;
    let _lock = MODEL_WRITE.lock().map_err(|e| e.to_string())?;
    let content = model_parameter_sets::read(&model_parameter_sets::path(model))?;
    let document = match content.as_deref() {
        Some(content) => model_parameter_sets::Document::decode(model, content)?,
        None => model_parameter_sets::Document::empty(model),
    };
    let token = parameter_sets_token(model, content.as_deref())?;
    Ok(ParameterSets { document, token, revision: None })
}

pub fn save_parameter_sets(
    model: &str,
    mut document: model_parameter_sets::Document,
    expected: &str,
    note: &str,
) -> Result<ParameterSets, String> {
    directory(model)?;
    let note = commit_note(note, "更新模型 PX4 参数集")?;
    let path = model_parameter_sets::path(model);
    let _lock = MODEL_WRITE.lock().map_err(|e| e.to_string())?;
    let current = model_parameter_sets::read(&path)?;
    let changed = || "仿真机或模型参数集已变化，请重新加载".to_owned();
    if parameter_sets_token(model, current.as_deref())? != expected {
        return Err(changed());
    }
    let previous = match current.as_deref() {
        Some(content) => model_parameter_sets::Document::decode(model, content)?,
        None => model_parameter_sets::Document::empty(model),
    };
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_millis() as u64;
    document.record_profile_changes(&previous, now_ms);
    let content = document.encode(model)?;
    let mut files = sources(model, Vec::new(), true)?;
    if files[&main_path(model)].is_none() {
        return Err("仿真机模型已不存在，请重新加载模型库".into());
    }
    if files[&path] != current {
        return Err(changed());
    }
    if current.as_deref() != Some(content.as_str()) {
        store(model, "参数集保存前备份".into(), files.clone(), Phase::Before)?;
        let fresh = model_parameter_sets::read(&path)?;
        if parameter_sets_token(model, fresh.as_deref())? != expected {
            return Err(changed());
        }
        ftp::upload_config(&path, &content)?;
        files.insert(path, Some(content.clone()));
    }
    let revision = store(model, note, files, Phase::Saved)
        .map_err(|error| format!("参数集已回读，版本提交失败。可通过模型版本历史补提交：{error}"))?;
    let token = parameter_sets_token(model, Some(&content))?;
    Ok(ParameterSets { document, token, revision: Some(revision) })
}

fn current_files(snapshot: &Snapshot) -> Result<Files, String> {
    snapshot
        .files
        .keys()
        .map(|path| Ok((path.clone(), read_file(path)?)))
        .collect()
}

fn compare(snapshot: &Snapshot, current: &Files) -> Result<Preview, String> {
    let changes = snapshot
        .files
        .iter()
        .filter(|(path, target)| &current[*path] != *target)
        .map(|(path, target)| Change {
            path: path.clone(),
            current: current[path].clone(),
            target: target.clone(),
        })
        .collect();
    Ok(Preview {
        note: snapshot.note.clone(),
        count: snapshot.files.len(),
        changes,
        token: digest(&(&snapshot.digest, current))?,
    })
}

fn check_restore_names(
    files: &Files,
    changes: &[Change],
    mut listed: impl FnMut(&str) -> Result<bool, String>,
) -> Result<(), String> {
    let mut by_name = BTreeMap::<String, Vec<&str>>::new();
    for path in files.keys() {
        by_name.entry(path.to_ascii_lowercase()).or_default().push(path);
    }
    let changed_names: BTreeSet<_> = changes.iter().map(|change| change.path.to_ascii_lowercase()).collect();
    for (name, paths) in by_name {
        if paths.len() < 2 || !changed_names.contains(&name) {
            continue;
        }
        for path in &paths {
            if !listed(path)? {
                return Err(format!("版本包含仅大小写不同的路径 {}，当前存储无法确认这些路径对应独立文件", paths.join("、")));
            }
        }
    }
    Ok(())
}

pub fn note(model: &str, id: &str) -> Result<String, String> {
    let revision = Revision::parse(id).ok_or("模型版本号无效")?;
    Ok(read_snapshot(model, &revision)?.note)
}

pub fn preview(model: &str, id: &str) -> Result<Preview, String> {
    let revision = Revision::parse(id).ok_or("模型版本号无效")?;
    let snapshot = read_snapshot(model, &revision)?;
    compare(&snapshot, &current_files(&snapshot)?)
}

pub fn restore(model: &str, id: &str, token: &str) -> Result<RestoreResult, String> {
    let _lock = MODEL_WRITE.lock().map_err(|e| e.to_string())?;
    let target = Revision::parse(id).ok_or("模型版本号无效")?;
    let snapshot = read_snapshot(model, &target)?;
    let current = current_files(&snapshot)?;
    let preview = compare(&snapshot, &current)?;
    if preview.token != token {
        return Err("仿真机文件在对比后发生变化，请重新对比".into());
    }
    if preview.changes.is_empty() {
        return Ok(RestoreResult {
            count: 0,
            revision: None,
        });
    }
    check_restore_names(&snapshot.files, &preview.changes, listed_sd_path)?;
    for change in &preview.changes {
        if let Some(json) = change
            .target
            .as_ref()
            .filter(|_| change.path.ends_with(".json"))
        {
            if change.path == ftp::editor_layout_path(model) {
                ftp::validate_editor_layout(&change.path, json)?;
            } else if change.path == model_parameter_sets::path(model) {
                model_parameter_sets::Document::decode(model, json)?;
            } else {
                serde_json::from_str::<serde_json::Value>(json)
                    .map_err(|e| format!("{} 的版本配置无效：{e}", change.path))?;
            }
        }
    }
    let target_label = target.label();
    let backup = store(
        model,
        format!("恢复 {target_label} 前备份"),
        current,
        Phase::Before,
    )?;
    let backup_label = backup.label();
    let mut changes = preview.changes;
    // Publish the layout after its model and dependencies.
    let main = main_path(model);
    let layout = ftp::editor_layout_path(model);
    changes.sort_by_key(|change| match change.path.as_str() {
        path if path == layout => 2,
        path if path == main => 1,
        _ => 0,
    });
    for (done, change) in changes.iter().enumerate() {
        let apply = || -> Result<(), String> {
            if read_file(&change.path)? != change.current {
                return Err("文件在恢复期间发生变化".into());
            }
            match &change.target {
                None => ftp::remove_versioned_file(&change.path)?,
                Some(value) if change.path.ends_with(".json") => {
                    ftp::upload_config(&change.path, value)?
                }
                Some(value) => ftp::upload_file(&change.path, value)?,
            }
            if read_file(&change.path)? != change.target {
                return Err("回读结果与版本不一致".into());
            }
            Ok(())
        };
        apply().map_err(|e| {
            format!(
                "{}：{e}。已确认 {done} 个文件，恢复前版本 {backup_label}，请重新对比。",
                change.path
            )
        })?;
    }
    let revision = store(
        model,
        format!("恢复到 {target_label}"),
        snapshot.files,
        Phase::Saved,
    )
    .map_err(|e| format!("文件已恢复并回读，无法提交版本：{e}。恢复前版本 {backup_label}。"))?;
    Ok(RestoreResult {
        count: changes.len(),
        revision: Some(revision),
    })
}

#[cfg(test)]
mod case_tests {
    use super::*;

    const MAIN: &str = "aircraft/MorphQuad/MorphQuad.xml";
    const LOWER: &str = "aircraft/MorphQuad/morphquad.xml";
    const LAYOUT: &str = "aircraft/MorphQuad/editor.layout.json";

    fn collect(lower_content: &str, main_listed: bool) -> Files {
        collect_sources(
            MAIN.into(),
            Some("main content".into()),
            [LOWER.into(), LAYOUT.into()].into_iter().collect(),
            |path| Ok(Some(if path == LOWER { lower_content } else { "layout" }.into())),
            |path| Ok(main_listed || path != MAIN),
        ).unwrap()
    }

    #[test]
    fn fat_alias_is_archived_once_under_model_entry_point() {
        let files = collect("main content", false);
        assert_eq!(files[MAIN].as_deref(), Some("main content"));
        assert!(!files.contains_key(LOWER));
        assert_eq!(files[LAYOUT].as_deref(), Some("layout"));
        check_files("MorphQuad", &files).unwrap();
    }

    #[test]
    fn distinct_case_variants_remain_independent() {
        for lower in ["legacy content", "main content"] {
            let files = collect(lower, true);
            assert_eq!(files[MAIN].as_deref(), Some("main content"));
            assert_eq!(files[LOWER].as_deref(), Some(lower));
            check_files("MorphQuad", &files).unwrap();
        }
    }

    #[test]
    fn layout_restore_needs_no_case_disambiguation_for_unchanged_xml() {
        let files = collect("legacy content", true);
        let change = |path: &str| Change { path: path.into(), current: None, target: files[path].clone() };
        check_restore_names(&files, &[change(LAYOUT)], |_| panic!("unchanged XML must not be probed")).unwrap();
        check_restore_names(&files, &[change(MAIN)], |_| Ok(true)).unwrap();
        assert!(check_restore_names(&files, &[change(MAIN)], |path| Ok(path != LOWER)).is_err());
    }
}
