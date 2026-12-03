//! Immutable snapshots of the source files used by a simulator model.
use crate::{ftp_sync as ftp, remote_model};
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Write};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

type Files = BTreeMap<String, Option<String>>;
const LIMIT: usize = 64 * 1024 * 1024;
const MAX_FILES: usize = 2200;
// Keep the complete archive filename within the USB file service's 32-byte limit.
const MAX_VERSION_NUMBER: u32 = 9_999_999;
pub(crate) static MODEL_WRITE: Mutex<()> = Mutex::new(());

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
    fn parse(id: &str) -> Option<Self> {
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

fn config_paths(model: &str) -> [String; 3] {
    ["json", "pwm.xml", "serial.xml"].map(|ext| format!("config/models/{model}.{ext}"))
}

fn validate_path(model: &str, path: &str) -> Result<(), String> {
    let xml = path.to_ascii_lowercase().ends_with(".xml")
        && (path.starts_with(&format!("aircraft/{model}/"))
            || path.starts_with("systems/")
            || path.starts_with("engine/"));
    if path.len() > 206
        || !path.split('/').all(component)
        || !(xml || config_paths(model).iter().any(|p| p == path))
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
    let mut names = BTreeSet::new();
    for path in files.keys() {
        validate_path(model, path)?;
        if !names.insert(path.to_ascii_lowercase()) {
            return Err(format!("模型文件路径重复 {path}"));
        }
    }
    Ok(())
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

fn sources(model: &str, extras: Vec<String>, resolve: bool) -> Result<Files, String> {
    directory(model)?;
    let mut paths: BTreeSet<_> = extras.into_iter().chain(config_paths(model)).collect();
    paths.extend(aircraft_xml(model)?);
    if paths.len() > MAX_FILES {
        return Err("模型文件数超限".into());
    }
    let main = main_path(model);
    let source = read_file(&main)?;
    let mut files = Files::from([(main.clone(), source.clone())]);
    if let Some(source) = source.filter(|_| resolve) {
        let (_, refs) = remote_model::load(model, |path| {
            if path == main {
                Ok(source.clone())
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
    paths.retain(|path| !files.contains_key(path));
    let mut size = files.values().flatten().map(String::len).sum::<usize>();
    for path in paths {
        validate_path(model, &path)?;
        let text = read_file(&path)?;
        size += text.as_ref().map_or(0, String::len);
        if size > LIMIT {
            return Err("模型快照超过 64 MiB".into());
        }
        files.insert(path, text);
    }
    check_files(model, &files)?;
    Ok(files)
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
    for change in &preview.changes {
        if let Some(json) = change
            .target
            .as_ref()
            .filter(|_| change.path.ends_with(".json"))
        {
            serde_json::from_str::<serde_json::Value>(json)
                .map_err(|e| format!("{} 的版本配置无效：{e}", change.path))?;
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
    // Update dependencies first, then publish the aircraft entry point.
    changes.sort_by_key(|change| change.path == main_path(model));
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
