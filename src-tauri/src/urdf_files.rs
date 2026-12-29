//! Restrict in-place writes to files the user opened in the native picker.
use crate::DialogLanguage;
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::Manager;

const MAX_BYTES: usize = 4 * 1024 * 1024;

#[derive(Default)]
pub struct Documents {
    open: Mutex<HashMap<String, PathBuf>>,
    model: Mutex<Option<PathBuf>>,
    pub dirty: AtomicBool,
}

impl Documents {
    pub fn allow_model(&self, directory: &str) -> Result<(), String> {
        *self.model.lock().map_err(|e| e.to_string())? = Some(PathBuf::from(directory));
        Ok(())
    }

    // A persisted renderer path alone never grants filesystem access.
    fn companion(&self, directory: &str, file: &str) -> Result<Option<PathBuf>, String> {
        let model = self.model.lock().map_err(|e| e.to_string())?;
        let Some(root) = model.as_ref() else { return Ok(None) };
        if root.as_os_str() != directory || Path::new(file).file_name() != Some(file.as_ref()) {
            return Ok(None);
        }
        let path = root.join(file);
        if !path.exists() || root.canonicalize().as_ref().ok() != Some(root) {
            return Ok(None);
        }
        check_path(&path)?;
        Ok(Some(path))
    }
}

#[derive(Serialize)]
pub struct Document {
    id: String,
    path: PathBuf,
    name: String,
    xml: String,
}

fn check_path(path: &Path) -> Result<(), String> {
    if !path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("urdf"))
    {
        return Err("请选择 .urdf 文件".into());
    }
    match fs::symlink_metadata(path) {
        Ok(m) if !m.is_file() => Err("请选择普通 URDF 文件".into()),
        Ok(m) if m.len() > MAX_BYTES as u64 => Err("URDF 文件超过 4 MiB".into()),
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

fn store(path: &Path, xml: &str, original: Option<&str>) -> Result<(), String> {
    check_path(path)?;
    if xml.len() > MAX_BYTES {
        return Err("URDF 文件超过 4 MiB".into());
    }
    crate::xml_diagnostics::validate(xml, "URDF")?;
    let mut reader = quick_xml::Reader::from_str(xml);
    loop {
        use quick_xml::events::Event;
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(e) if e.name().as_ref() == b"robot" => break,
            Event::Decl(_) | Event::Comment(_) | Event::PI(_) | Event::Text(_) => (),
            _ => return Err("URDF 根元素应为 robot".into()),
        }
    }
    let write = || -> Result<(), std::io::Error> {
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
        tmp.write_all(xml.as_bytes())?;
        if let Ok(meta) = path.metadata() {
            if meta.permissions().readonly() {
                return Err(std::io::Error::other("文件只读，请另存为"));
            }
            tmp.as_file().set_permissions(meta.permissions())?;
        }
        tmp.as_file().sync_all()?;
        if let Some(previous) = original {
            if fs::read_to_string(path)? != previous {
                return Err(std::io::Error::other(
                    "文件已被其他程序修改，请另存为或重新打开",
                ));
            }
        }
        tmp.persist(path)?;
        Ok(())
    };
    write().map_err(|e| format!("{} · {e}", path.display()))
}

fn remember(app: &tauri::AppHandle, path: PathBuf, xml: String) -> Result<Document, String> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    let id = format!("{:032x}", u128::from_le_bytes(bytes));
    let name = path.file_name().unwrap().to_string_lossy().into_owned();
    app.state::<Documents>()
        .open
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id.clone(), path.clone());
    Ok(Document {
        id,
        name,
        path,
        xml,
    })
}

#[tauri::command]
pub async fn urdf_open(
    window: tauri::WebviewWindow,
    language: DialogLanguage,
    directory: Option<String>,
    companion: Option<String>,
) -> Result<Option<Document>, String> {
    let title = language.text("打开 URDF 模型", "Open URDF model");
    let app = window.app_handle().clone();
    let sibling = match (directory, companion) {
        (Some(dir), Some(file)) => app.state::<Documents>().companion(&dir, &file)?,
        _ => None,
    };
    let path = match sibling {
        Some(path) => path,
        None => {
            let Some(path) = crate::px4_files::choose(window, false, title, "", &["*.urdf", "*.URDF"], language).await?
            else { return Ok(None) };
            path
        }
    };
    crate::run_blocking(move || {
        check_path(&path)?;
        let xml = fs::read_to_string(&path).map_err(|e| e.to_string())?;
        remember(&app, path, xml).map(Some)
    })
    .await
}

#[tauri::command]
pub async fn urdf_save(
    window: tauri::WebviewWindow,
    id: Option<String>,
    name: String,
    xml: String,
    original: String,
    language: DialogLanguage,
) -> Result<Option<Document>, String> {
    let app = window.app_handle().clone();
    let Some(key) = id else {
        let title = language.text("另存 URDF 模型", "Save URDF as");
        let base = Path::new(&name)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("robot.urdf");
        let Some(mut path) =
            crate::px4_files::choose(window, true, title, base, &["*.urdf", "*.URDF"], language)
                .await?
        else {
            return Ok(None);
        };
        if path.extension().is_none() {
            path.set_extension("urdf");
            if path.exists() {
                return Err("同名文件已存在，请指定完整 .urdf 文件名".into());
            }
        }
        return crate::run_blocking(move || {
            store(&path, &xml, None)?;
            remember(&app, path, xml).map(Some)
        })
        .await;
    };
    crate::run_blocking(move || {
        let state = app.state::<Documents>();
        let files = state.open.lock().map_err(|e| e.to_string())?;
        let path = files.get(&key).ok_or("请重新打开 URDF 文件")?;
        store(path, &xml, Some(&original))?;
        Ok(Some(Document {
            id: key,
            name: path.file_name().unwrap().to_string_lossy().into_owned(),
            path: path.clone(),
            xml,
        }))
    })
    .await
}

#[tauri::command]
pub fn urdf_release(state: tauri::State<'_, Documents>, id: String) {
    if let Ok(mut files) = state.open.lock() {
        files.remove(&id);
    }
}

#[tauri::command]
pub fn urdf_dirty(state: tauri::State<'_, Documents>, dirty: bool) {
    state.dirty.store(dirty, Ordering::Relaxed);
}

// The preview uses an isolated working tree and its own private frame channel.
// It never changes the active project, HIL endpoints, or the live scene feed.
#[tauri::command]
pub async fn urdf_simulate(
    xml: String,
    binding: HashMap<String, String>,
    on_frame: tauri::ipc::Channel<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    use serde_json::{json, Value};
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};
    if xml.len() > MAX_BYTES
        || binding.keys().any(|k| {
            !matches!(
                k.as_str(),
                "file" | "backend" | "xyz" | "substeps" | "fixed_base"
            )
        })
    {
        return Err("Invalid URDF preview request".into());
    }
    crate::run_blocking(move || {
        static RUN: Mutex<()> = Mutex::new(());
        let _guard = RUN.try_lock().map_err(|_| "Bullet 仿真正在运行")?;
        let root = std::env::var_os("JSBSIM_REALTIME_ROOT")
            .map(PathBuf::from)
            .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../jsbsim_realtime"))
            .canonicalize()
            .map_err(|e| format!("JSBSIM_REALTIME_ROOT · {e}"))?;
        let script = root.join("simulation/urdf_preview.py");
        if !script.is_file() || !root.join("build/pc-bullet/bin/jsbsim_realtime").is_file() {
            return Err(
                "需要 jsbsim_realtime 的 simulation/urdf_preview.py 和 build/pc-bullet 可执行文件"
                    .into(),
            );
        }
        let work = tempfile::tempdir().map_err(|e| e.to_string())?;
        let mut child = Command::new("python3")
            .arg("-B")
            .arg(script)
            .current_dir(work.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        if let Err(e) = serde_json::to_writer(
            child.stdin.take().unwrap(),
            &json!({"xml":xml,"binding":binding}),
        ) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e.to_string());
        }
        let mut result = Err("Bullet preview failed".to_string());
        for line in BufReader::new(child.stdout.take().unwrap())
            .lines()
            .map_while(Result::ok)
        {
            let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(err) = msg["error"].as_str() {
                result = Err(err.to_string());
            } else if msg["done"].is_object() {
                result = Ok(msg["done"].clone());
            } else if msg["t"].is_number() {
                let _ = on_frame.send(msg);
            }
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        if result.is_ok() && !status.success() {
            return Err(status.to_string());
        }
        result
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    // Feed the UI regression with real parser output, including referenced
    // systems and engines. No running Tauri window required.
    #[test]
    #[ignore = "requires sibling realtime checkout and JSBSIM_PROJECT_FIXTURES"]
    fn project_fixtures() {
        let out = PathBuf::from(std::env::var_os("JSBSIM_PROJECT_FIXTURES").unwrap());
        fs::create_dir_all(&out).unwrap();
        let rt = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../jsbsim_realtime");
        for (model, path, robot) in [("W6PX4","simulation/w6/model","w6.urdf"),
                                    ("F450_PX4","data/aviation","arm.urdf")] {
            let root = rt.join(path);
            let aircraft = root.join("aircraft").join(model);
            let mut files = HashMap::new();
            let mut references = Vec::new();
            for dir in [root.join("systems"), root.join("engine"), aircraft.clone()] {
                if !dir.exists() { continue; }
                for entry in fs::read_dir(&dir).unwrap().flatten() {
                    let file = entry.path();
                    if file.extension() != Some("xml".as_ref()) { continue; }
                    let name = entry.file_name().to_string_lossy().into_owned();
                    let Ok(xml) = fs::read_to_string(&file) else {continue};
                    if dir == aircraft && name != format!("{model}.xml") {
                        references.push(serde_json::json!({"name":name,"xml":xml}));
                    }
                    files.insert(name.clone(), xml.clone());
                    files.insert(name.trim_end_matches(".xml").into(), xml.clone());
                    files.insert(file.strip_prefix(&root).unwrap().to_string_lossy().into_owned(), xml);
                }
            }
            let main = files[&format!("{model}.xml")].clone();
            let parsed = crate::xml_parser::parse_xml(&main, &files).unwrap();
            let mut joined = parsed.clone();
            if model == "F450_PX4" {
                joined["aircraft"]["urdf"] = serde_json::json!({"file":robot,"backend":"combined","substeps":"2","xyz":"0 0 0.10"});
            } else {
                let wing = joined["nodes"].as_array_mut().unwrap().iter_mut()
                    .find(|node| node["data"]["componentType"] == "wing").unwrap();
                wing["data"]["params"]["wingspan"]["value"] = serde_json::json!(0.4617);
            }
            let fixture = serde_json::json!({
                "parsed":parsed, "references":references, "joined":joined,
                "before":crate::xml_generator::generate_xml(&parsed).unwrap(),
                "after":crate::xml_generator::generate_xml(&joined).unwrap(),
                "urdf":{"name":robot,"xml":fs::read_to_string(aircraft.join(robot)).unwrap()}
            });
            fs::write(out.join(format!("{model}.json")), serde_json::to_vec(&fixture).unwrap()).unwrap();
        }
    }
    #[test]
    #[ignore = "optional JSBSim-only model fixture directories"]
    fn aircraft_only_fixtures() {
        let Some(dirs) = std::env::var_os("JVE_AIRFRAMES") else { return };
        let out = PathBuf::from(std::env::var_os("JVE_WORKSHOP_FIXTURES").unwrap());
        for dir in std::env::split_paths(&dirs) {
            let model = dir.file_name().unwrap().to_str().unwrap();
            let mut files = HashMap::new();
            for base in [&dir, &dir.join("Systems"), &dir.join("Engines")] {
                let Ok(entries) = fs::read_dir(base) else {continue};
                for file in entries.flatten() {
                    let path = file.path();
                    if path.extension().is_some_and(|ext|ext=="xml") {
                        let xml = fs::read_to_string(&path).unwrap();
                        for name in [path.file_name().unwrap(), path.file_stem().unwrap()] {
                            files.insert(name.to_str().unwrap().to_string(),xml.clone());
                        }
                    }
                }
            }
            let parsed = crate::xml_parser::parse_xml(&files[model], &files).unwrap();
            assert!(parsed["aircraft"]["urdf"].is_null());
            assert!(parsed["nodes"].as_array().unwrap().len()>=4);
            fs::write(out.join(format!("{model}.plain.json")),serde_json::to_vec(&parsed).unwrap()).unwrap();
        }
    }

    #[test]
    fn only_open_companions_of_the_imported_model() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let dir = root.to_str().unwrap();
        let model = root.join("w6.urdf");
        fs::write(&model, "<robot/>").unwrap();
        let docs = Documents::default();
        assert!(docs.companion(dir, "w6.urdf").unwrap().is_none());
        docs.allow_model(dir).unwrap();
        assert_eq!(docs.companion(dir, "w6.urdf").unwrap(), Some(model.clone()));
        assert!(docs.companion(dir, "../w6.urdf").unwrap().is_none());
        assert!(docs.companion("/", "w6.urdf").unwrap().is_none());
        assert!(docs.companion(dir, model.to_str().unwrap()).unwrap().is_none());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(model, root.join("link.urdf")).unwrap();
            assert!(docs.companion(dir, "link.urdf").is_err());
        }
    }
    #[test]
    fn aircraft_tag_roundtrip() {
        let xml = r#"<fdm_config name="F450_PX4" version="2.0"><urdf file="arm.urdf" backend="combined" substeps="2" xyz="0 0 0.1"/></fdm_config>"#;
        let project = crate::xml_parser::parse_xml(xml, &HashMap::new()).unwrap();
        let generated = crate::xml_generator::generate_xml(&project).unwrap();
        assert!(generated
            .contains(r#"<urdf file="arm.urdf" backend="combined" substeps="2" xyz="0 0 0.1""#));
        let again = crate::xml_parser::parse_xml(&generated, &HashMap::new()).unwrap();
        assert_eq!(project["aircraft"]["urdf"], again["aircraft"]["urdf"]);
    }
    #[test]
    fn guarded_roundtrip() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("model.urdf");
        for source in [
            include_str!("../../examples/urdf/w6.urdf"),
            include_str!("../../examples/urdf/arm.urdf"),
        ] {
            store(&file, source, None).unwrap();
            let changed = source.replace("effort=\"", "effort=\"1");
            store(&file, &changed, Some(source)).unwrap();
            assert!(store(&file, source, Some(source)).is_err());
            assert!(store(&file, "<robot>", None).is_err());
            assert!(store(&file, "<fdm_config/>", None).is_err());
            assert_eq!(fs::read_to_string(&file).unwrap(), changed);
        }
    }
}
