// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod native_extensions;
mod jve;
mod scene_collision;
mod scene_library;

mod disabled_xml;
mod xml_parser;
mod xml_diagnostics;
mod load_diagnostics;
mod xml_generator;
mod expression_xml;
mod sim_client;
mod scene_telemetry;
mod scene_files;
mod signal_monitor;
mod runtime_tuning;
mod flight_controller_status;
mod telemetry_recorder;
mod plotjuggler;
mod log_picker;
mod file_index;
mod aircraft_library;
mod aircraft_type;
mod dataflow;
mod jsbsim_process;
mod ftp_sync;
mod usb_file;
mod sim_files;
mod network_files;
mod storage_usage;
mod transport;
mod network_discovery;
mod romfs_network;
mod sim_network;
mod nsh_tcp;
mod px4_router;
mod model_import;
mod urdf_files;
mod urdf_sitl;
mod remote_model;
mod user_model;
mod model_versions;
mod editor_model_cache;
mod model_read;
mod model_launch;
mod model_identification;
mod firmware_picker;
mod firmware_update;
mod px4_firmware;
mod usb_file_picker;
#[cfg(target_os = "linux")]
mod file_dialog;
mod dialog_language;
use dialog_language::DialogLanguage;
mod usb_file_editor;
mod serial_assistant;
mod tool_transport;
mod flight_test;
mod mcp;
mod mcp_phase_one;
mod mcp_phase_two;
mod mcp_logs;
mod px4_files;
mod px4_log_relay;
mod px4_log_relay_wire;
mod px4_sitl;
mod f450_live;
mod w6_live;
mod local_sim;
mod builtin_sim;
mod desktop_update;
mod workshop;
mod sim_backend;
mod voice;
mod px4_metadata;

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Emitter, Manager};

#[tauri::command]
async fn scene_import_directory(window: tauri::WebviewWindow, language: Option<DialogLanguage>) -> Result<Option<Vec<scene_files::SceneSourceFile>>, String> {
    scene_files::pick_directory(window, language.unwrap_or_default()).await
}

// ── Shared application state ────────────────────────────────────────────────

struct AppState {
    sim_client: Mutex<sim_client::SimClient>,
    file_index: Mutex<Option<file_index::FileIndex>>,
    jsbsim: Mutex<jsbsim_process::JsbsimManager>,
}

// The XML index is a rebuildable cache. A previous parser panic can poison
// this mutex without corrupting the cached files; allow later loads to retry.
fn lock_file_index(state: &AppState) -> std::sync::MutexGuard<'_, Option<file_index::FileIndex>> {
    state.file_index.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// ── Request / Response types ────────────────────────────────────────────────

#[derive(Deserialize)]
struct ParseXmlRequest {
    xml: String,
    #[serde(default)]
    files: Option<Vec<ReferenceFile>>,
}

#[derive(Deserialize)]
struct ReferenceFile {
    name: String,
    xml: String,
    #[serde(default)]
    category: Option<String>,
}

#[derive(Deserialize)]
struct GenerateSubFileRequest {
    #[serde(rename = "type")]
    file_type: String,
    name: String,
    params: serde_json::Value,
}

#[derive(Deserialize)]
struct ParseSubFileRequest {
    xml: String,
    #[serde(rename = "fileType")]
    file_type: String,
}

#[derive(Deserialize)]
struct SaveProjectRequest {
    filename: Option<String>,
    #[serde(flatten)]
    data: serde_json::Value,
}

#[derive(Deserialize)]
struct LoadProjectRequest {
    filename: Option<String>,
}

#[derive(Deserialize)]
struct LoadAircraftRequest {
    #[serde(rename = "aircraftId")]
    aircraft_id: String,
}

#[derive(Deserialize)]
struct ControlMessage {
    #[serde(rename = "override")]
    override_flag: bool,
    channels: Vec<f32>,
}

fn external_sim_mode() -> bool {
    if local_sim::active() { return true; }
    /* This application is packaged primarily as the NuttX upper computer.
     * A release/AppImage does not pass through run-tauri.sh, so requiring
     * SIM_EXTERNAL=1 made its HUD consume remote telemetry while the toolbar
     * queried the stopped local JSBSim manager.  Default to the remote board;
     * local-only development remains available with SIM_EXTERNAL=0. */
    !matches!(
        std::env::var("SIM_EXTERNAL").ok().as_deref(),
        Some("0") | Some("false") | Some("no") | Some("FALSE") | Some("NO")
    )
}

/* USB and FTP calls are blocking.  Execute them on the runtime's blocking
 * pool so a device timeout cannot stop the desktop window from repainting. */
async fn run_blocking<T, F>(operation: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|error| format!("background I/O task failed: {error}"))?
}

// ── Tauri Commands ──────────────────────────────────────────────────────────

#[tauri::command]
async fn select_model_import(window: tauri::WebviewWindow, directory: bool, initial_directory: Option<String>, language: Option<DialogLanguage>) -> Result<Option<model_import::ModelImport>, String> {
    #[cfg(target_os = "linux")]
    {
        let app = window.app_handle().clone();
        let model = model_import::pick_model(window, directory, initial_directory, language.unwrap_or_default()).await?;
        if let Some(selected) = &model {
            app.state::<urdf_files::Documents>().allow_model(&selected.directory)?;
            app.state::<jve::Projects>().sources.lock().map_err(|e| e.to_string())?.insert(selected.directory.clone().into());
        }
        Ok(model)
    }
    #[cfg(not(target_os = "linux"))]
    { let _ = (window, directory, initial_directory); Err("此平台暂不支持原生目录扫描，请使用文件多选导入。".into()) }
}

#[tauri::command]
fn generate_xml(data: serde_json::Value) -> Result<serde_json::Value, String> {
    match xml_generator::generate_xml(&data) {
        Ok(xml) => Ok(serde_json::json!({ "xml": xml })),
        Err(e) => Err(e),
    }
}

#[tauri::command]
fn parse_xml(
    app: tauri::AppHandle,
    xml: String,
    files: Option<Vec<ReferenceFile>>,
    source_name: Option<String>,
) -> Result<serde_json::Value, String> {
    let source_name = source_name.as_deref().unwrap_or("model.xml");
    xml_diagnostics::validate(&xml, source_name)?;
    if let Some(files) = &files {
        for file in files { xml_diagnostics::validate(&file.xml, &file.name)?; }
    }
    let state = app.state::<AppState>();
    let mut index_guard = lock_file_index(&state);
    let file_index = index_guard.get_or_insert_with(|| file_index::build_file_index());

    let package_files: Vec<serde_json::Value> = files.as_ref().map(|items| items.iter().map(|file| {
        let lower = file.name.to_ascii_lowercase();
        let selected_category = file.category.as_deref().filter(|category| {
            matches!(*category, "initialization" | "model-config" | "system" | "engine" | "companion")
        });
        let category = if let Some(category) = selected_category {
            category
        } else if lower.ends_with("reset.xml") || lower.ends_with("initfile.xml")
            || file.xml.contains("<initialize") {
            "initialization"
        } else if lower.ends_with("-set.xml") {
            "model-config"
        } else if lower.contains("/systems/") || lower.starts_with("systems/") {
            "system"
        } else if lower.contains("/engine/") || lower.starts_with("engine/") {
            "engine"
        } else {
            "companion"
        };
        serde_json::json!({ "path": file.name, "category": category, "xml": file.xml })
    }).collect()).unwrap_or_default();

    let mut file_map = std::collections::HashMap::new();
    if let Some(user_files) = files {
        for f in user_files {
            file_map.insert(f.name.clone(), f.xml.clone());
            let base = f.name.split('/').last().unwrap_or(&f.name);
            file_map.insert(base.to_string(), f.xml.clone());
            let no_ext = base.trim_end_matches(".xml");
            file_map.insert(no_ext.to_string(), f.xml);
        }
    }
    for (key, content) in file_index.iter() {
        if !file_map.contains_key(key) {
            file_map.insert(key.clone(), content.clone());
        }
    }

    drop(index_guard);

    match xml_parser::parse_xml(&xml, &file_map) {
        Ok(mut result) => {
            result["packageFiles"] = serde_json::Value::Array(package_files);
            Ok(result)
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
fn get_jsbsim_files(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let state = app.state::<AppState>();
    let mut index_guard = lock_file_index(&state);
    let file_index = index_guard.get_or_insert_with(|| file_index::build_file_index());

    let mut seen = std::collections::HashSet::new();
    let mut files: Vec<serde_json::Value> = Vec::new();
    for (key, content) in file_index.iter() {
        if key.contains('/') && seen.insert(key.clone()) {
            files.push(serde_json::json!({
                "path": key,
                "size": content.len()
            }));
        }
    }
    files.sort_by(|a, b| a["path"].as_str().unwrap().cmp(b["path"].as_str().unwrap()));
    Ok(serde_json::json!({ "files": files, "total": files.len() }))
}

#[tauri::command]
fn generate_subfile(req: GenerateSubFileRequest) -> Result<serde_json::Value, String> {
    match xml_generator::generate_subfile_xml(&req.file_type, &req.name, &req.params) {
        Ok(xml) => Ok(serde_json::json!({ "xml": xml })),
        Err(e) => Err(e),
    }
}

#[tauri::command]
fn parse_subfile(req: ParseSubFileRequest) -> Result<serde_json::Value, String> {
    match expression_xml::parse_subfile_xml(&req.xml, &req.file_type) {
        Ok(result) => Ok(result),
        Err(e) => Err(e),
    }
}

// The renderer can write outside app_data only to the exact v4 document
// returned by the native picker, provided the file has not changed since.
#[derive(Default)]
struct OpenProjects(Mutex<std::collections::HashMap<std::path::PathBuf, [u8; 32]>>);

#[tauri::command]
fn save_project(
    app: tauri::AppHandle,
    filename: Option<String>,
    opened: Option<std::path::PathBuf>,
    data: serde_json::Value,
) -> Result<serde_json::Value, String> {
    use sha2::{Digest, Sha256};
    let projects_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&projects_dir).map_err(|e| e.to_string())?;
    let registry = app.state::<OpenProjects>();
    let mut active = registry.0.lock().map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec_pretty(&data).map_err(|e| e.to_string())?;
    if bytes.len() > 128 * 1024 * 1024 {return Err("Project exceeds 128 MiB".into())}
    let file_path = if let Some(path) = &opened {
        let revision = active.get(path).ok_or("Reopen this project before saving")?;
        let current = read_project_bytes(path)?;
        if Sha256::digest(current).as_slice() != revision {
            return Err("工程已被外部修改，请重新打开 · Project changed on disk".into());
        }
        path.clone()
    } else {
        project_path(&projects_dir, filename)?
    };
    let mut pending = tempfile::NamedTempFile::new_in(file_path.parent().ok_or("Missing project folder")?).map_err(|e| e.to_string())?;
    std::io::Write::write_all(pending.as_file_mut(), &bytes).map_err(|e| e.to_string())?;
    if let Ok(meta) = std::fs::metadata(&file_path) {
        if meta.permissions().readonly() {return Err("Project is read-only".into())}
        pending.as_file().set_permissions(meta.permissions()).map_err(|e| e.to_string())?;
    }
    pending.as_file().sync_all().map_err(|e| e.to_string())?;
    pending.persist(&file_path).map_err(|e| e.to_string())?;
    if opened.is_some() {active.insert(file_path.clone(), Sha256::digest(&bytes).into());}
    Ok(serde_json::json!({
        "success": true,
        "path": file_path.to_string_lossy()
    }))
}

#[tauri::command]
fn get_project_path(app: tauri::AppHandle, filename: String) -> Result<serde_json::Value, String> {
    let projects_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let path = project_path(&projects_dir, Some(filename))?;
    Ok(serde_json::json!({ "path": path, "exists": path.exists() }))
}

fn project_path(dir: &std::path::Path, filename: Option<String>) -> Result<std::path::PathBuf, String> {
    let file = filename.unwrap_or_else(|| "project.json".into());
    if !file.ends_with(".json") || std::path::Path::new(&file).file_name() != Some(file.as_ref()) {
        return Err("Invalid project filename".into());
    }
    Ok(dir.join(file))
}

#[tauri::command]
async fn pick_project(window: tauri::WebviewWindow, language: DialogLanguage) -> Result<Option<serde_json::Value>,String> {
    let app = window.app_handle().clone();
    let title = language.text("打开工程", "Open project");
    let Some(path) = px4_files::choose(window, false, title, "", &["*.jve", "*.jveproj", "*.project.json"], language).await?
    else {return Ok(None)};
    if matches!(path.extension().and_then(|s|s.to_str()), Some("jve"|"jveproj")) {
        return run_blocking(move || jve::open(&app,path).map(Some)).await
    }
    if !path.to_string_lossy().ends_with(".project.json") {return Err("Expected *.project.json".into())}
    run_blocking(move || read_project(&app,path).map(Some)).await
}

#[tauri::command]
fn load_project(
    app: tauri::AppHandle,
    filename: Option<String>,
) -> Result<serde_json::Value, String> {
    let projects_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    read_project(&app,project_path(&projects_dir, filename)?)
}

fn read_project_bytes(file_path: &std::path::Path) -> Result<Vec<u8>, String> {
    let meta = std::fs::symlink_metadata(file_path).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > 128 * 1024 * 1024 {
        return Err("Expected a project file under 128 MiB".into());
    }
    std::fs::read(file_path).map_err(|e| e.to_string())
}

fn read_project(app:&tauri::AppHandle,file_path: std::path::PathBuf) -> Result<serde_json::Value, String> {
    use sha2::{Digest, Sha256};
    let data = read_project_bytes(&file_path)?;
    let mut json: serde_json::Value = serde_json::from_slice(&data).map_err(|e| e.to_string())?;
    if json["format"]=="jsbsim-model-project" && json["version"]==4 {
        app.state::<OpenProjects>().0.lock().map_err(|e| e.to_string())?
            .insert(file_path.clone(),Sha256::digest(&data).into());
    }
    if let Some(object) = json.as_object_mut() {
        object.insert("_projectPath".into(), serde_json::json!(file_path.to_string_lossy()));
    }
    Ok(json)
}

#[tauri::command]
fn list_projects(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let projects_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    if !projects_dir.exists() {
        return Ok(serde_json::json!([]));
    }
    let files: Vec<String> = std::fs::read_dir(&projects_dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter(|e| {
            e.path()
                .extension()
                .map(|ext| ext == "json")
                .unwrap_or(false)
        })
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    Ok(serde_json::json!(files))
}

#[tauri::command]
fn generate_aircraft(data: serde_json::Value) -> Result<serde_json::Value, String> {
    match aircraft_library::generate_aircraft_xml(&data) {
        Ok(xml) => Ok(serde_json::json!({ "xml": xml })),
        Err(e) => Err(e),
    }
}

#[tauri::command]
async fn get_aircraft_library() -> Result<serde_json::Value, String> {
    run_blocking(|| {
      if external_sim_mode() {
        let library = ftp_sync::list_models()?.into_iter().map(|name| {
            serde_json::json!({
                "id": name,
                "name": name,
                "directory": name,
                "mainFile": format!("{}.xml", name),
                "filePath": format!("aircraft/{0}/{0}.xml", name),
                "version": "NuttX",
                "release": "remote",
                "description": "NuttX 内置 ROMFS 或 SD 卡中的模型",
                "author": "",
                "type": null,
                "size": 0,
                "subFileCount": 0,
                "subFiles": [],
                "remote": true
            })
        }).collect::<Vec<_>>();
        return Ok(serde_json::json!({ "library": library, "source": ftp_sync::transport_source() }));
      }
      match aircraft_library::get_aircraft_library() {
        Ok(library) => Ok(serde_json::json!({ "library": library })),
        Err(e) => Err(e),
      }
    }).await
}

#[tauri::command]
async fn get_aircraft_type(
    aircraft_id: String,
    request_id: String,
) -> Result<Option<&'static str>, String> {
    let path = remote_model::main_path(&aircraft_id)?;
    let request = model_read::ModelRead::begin(Some(request_id))?;
    run_blocking(move || {
        let read = |path: &str| ftp_sync::download_path_with_control(path, &request.control);
        let xml = read(&path)?;
        let kind = aircraft_type::classify(&aircraft_id, &path, &xml, read);
        request.control.check()?;
        Ok(kind)
    }).await
}

#[tauri::command]
async fn load_aircraft(
    app: tauri::AppHandle,
    aircraft_id: String,
    request_id: Option<String>,
) -> Result<serde_json::Value, String> {
    if external_sim_mode() {
        let request = model_read::ModelRead::begin(request_id)?;
        return run_blocking(move || {
            let (xml, refs) = remote_model::load(&aircraft_id, |path| {
                ftp_sync::download_path_with_control(path, &request.control)
            })?;
            request.control.check()?;
            let mut result = parse_xml(app, xml.clone(), Some(refs.iter().map(|file| ReferenceFile {
                name: file.path.clone(), xml: file.xml.clone(), category: None,
            }).collect()), Some(format!("aircraft/{0}/{0}.xml", aircraft_id)))?;
            request.control.check()?;
            remote_model::attach_sources(&mut result, &aircraft_id, &xml, &refs);
            match ftp_sync::read_editor_layout(&ftp_sync::editor_layout_path(&aircraft_id)) {
                Ok(content) => result["editorLayout"] = serde_json::json!(content),
                Err(error) => result["editorLayoutError"] = serde_json::json!(error),
            }
            request.control.check()?;
            Ok(result)
        }).await;
    }
    let state = app.state::<AppState>();
    let mut index_guard = lock_file_index(&state);
    let file_index = index_guard.get_or_insert_with(|| file_index::build_file_index());

    match aircraft_library::load_aircraft(&aircraft_id, file_index) {
        Ok(result) => Ok(result),
        Err(e) => Err(e),
    }
}

#[tauri::command]
async fn open_checked_editor_model(app: tauri::AppHandle, model: String, request_id: String) -> Result<serde_json::Value, String> {
    if !external_sim_mode() { return Ok(serde_json::json!({ "status": "unsupported" })); }
    let cache_dir = app.path().app_cache_dir().map_err(|error| error.to_string())?;
    let request = model_read::ModelRead::begin(Some(request_id))?;
    run_blocking(move || {
        let _write = request.control.lock(&model_versions::MODEL_WRITE, model_read::CHANNEL_WAIT, "模型写入")?;
        editor_model_cache::open(cache_dir, &model, &request.control, |xml, refs| {
            let mut data = parse_xml(app, xml.clone(), Some(refs.iter().map(|file| ReferenceFile {
                name: file.path.clone(), xml: file.xml.clone(), category: None,
            }).collect()), Some(remote_model::main_path(&model)?))?;
            remote_model::attach_sources(&mut data, &model, &xml, &refs);
            Ok(data)
        })
    }).await
}

#[tauri::command]
fn cancel_aircraft_load(request_id: String) -> Result<(), String> {
    model_read::requests().cancel(&request_id)
}

#[tauri::command]
fn send_control(app: tauri::AppHandle, msg: ControlMessage) -> Result<(), String> {
    let state = app.state::<AppState>();
    let client = state.sim_client.lock().map_err(|e| e.to_string())?;
    let _ = client.send_control(msg.override_flag, &msg.channels);
    Ok(())
}

#[tauri::command]
fn get_sim_status(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let state = app.state::<AppState>();
    let client = state.sim_client.lock().map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "connected": client.is_connected(),
        "latest": client.latest(),
        "packets": client.packet_count()
    }))
}

#[tauri::command]
fn sim_runtime_snapshot(instance_id: u8) -> Option<serde_json::Value> { runtime_tuning::snapshot(instance_id) }

#[tauri::command]
async fn sim_runtime_apply(app: tauri::AppHandle, instance_id: u8, session: String, model: String, edits: Vec<runtime_tuning::Edit>) -> Result<serde_json::Value, String> {
    let client = app.state::<AppState>().sim_client.lock().map_err(|e| e.to_string())?.clone();
    run_blocking(move || runtime_tuning::apply(instance_id, &session, &model, &edits,
        |bytes| client.send_monitor_packet(bytes).map_err(|e| e.to_string()))).await
}

#[tauri::command]
fn sim_monitor_snapshot(app: tauri::AppHandle, instance_id: String) -> Result<Vec<serde_json::Value>, String> {
    let id = instance_id.parse::<u8>().map_err(|_| "无效实例编号")?;
    if !(1..=32).contains(&id) { return Err("无效实例编号".into()); }
    if !external_sim_mode() {
        let state = app.state::<AppState>();
        let manager = state.jsbsim.lock().map_err(|e| e.to_string())?;
        let status = if !manager.is_running() { "stopped" } else if manager.is_paused() { "paused" } else { "running" };
        return Ok(vec![serde_json::json!({"kind":"monitor_status", "instance_id":"01", "state":status})]);
    }
    Ok(app.state::<AppState>().sim_client.lock().map_err(|e| e.to_string())?.monitor_snapshot(id))
}

#[tauri::command]
async fn sim_monitor_subscribe(app: tauri::AppHandle, instance_id: u8, revision: u32, keys: Vec<String>) -> Result<(), String> {
    let packets = signal_monitor::packets(instance_id, revision, &keys)?;
    let client = app.state::<AppState>().sim_client.lock().map_err(|e| e.to_string())?.clone();
    run_blocking(move || {
        for packet in packets { client.send_monitor_packet(&packet).map_err(|e| e.to_string())?; }
        Ok(())
    }).await
}

#[tauri::command]
fn sim_list_instances(app: tauri::AppHandle) -> Result<Vec<serde_json::Value>, String> {
    if !external_sim_mode() { return Ok(Vec::new()); }
    let state = app.state::<AppState>();
    let client = state.sim_client.lock().map_err(|e| e.to_string())?;
    Ok(if client.is_connected() { client.instance_summaries() } else { Vec::new() })
}

#[tauri::command]
fn sim_instance_snapshot(app: tauri::AppHandle, instance_id: String) -> Result<Option<serde_json::Value>, String> {
    let id = instance_id.parse::<u8>().map_err(|_| "无效实例编号".to_string())?;
    if !(1..=sim_client::MAX_SIM_INSTANCES).contains(&id) { return Err("实例编号必须为 01～32".into()); }
    let state = app.state::<AppState>();
    let client = state.sim_client.lock().map_err(|e| e.to_string())?;
    Ok(client.instance_snapshot(id))
}

#[tauri::command]
fn sim_instance_fields(app: tauri::AppHandle, paths: Vec<String>) -> Result<Vec<serde_json::Value>, String> {
    if paths.len() > 12 || paths.iter().any(|path| !path.starts_with("/jsbsim/")
        || path.len() > 256 || path.chars().any(|ch| ch.is_control() || ch.is_whitespace())) {
        return Err("无效实例属性路径".into());
    }
    let state = app.state::<AppState>();
    let client = state.sim_client.lock().map_err(|e| e.to_string())?;
    Ok(client.instance_field_values(&paths))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct InstanceHilGuard {
    simulator: std::net::Ipv4Addr,
    session_id: u64,
    hardware_uid: String,
}

#[derive(Deserialize)]
struct JveInstanceGuard {
    simulator: std::net::Ipv4Addr,
    model: String,
}

#[tauri::command]
async fn sim_instance_control(app: tauri::AppHandle, instance_id: String, action: String,
                        model: Option<String>, host: Option<String>, port: Option<u16>,
                        initial: Option<sim_client::InstanceInitial>,
                        network: Option<sim_client::InstanceNetwork>, expected_hil: Option<InstanceHilGuard>,
                        expected_jve: Option<JveInstanceGuard>) -> Result<serde_json::Value, String> {
    run_blocking(move || sim_instance_control_blocking(app, instance_id, action, model, host, port, initial, network, expected_hil, expected_jve)).await
}

// Finish the old stream before starting a new lockstep clock on the same
// UDP port. Otherwise the replacement PX4 may consume the previous epoch.
fn stop_before_local_reload(client: &sim_client::SimClient) -> Result<(), String> {
    let frame = client.latest_sim_status();
    match frame.as_ref().and_then(|f|f["state"].as_str()) {
        Some("stopped" | "failed") => return Ok(()),
        Some("running" | "paused") => (),
        _ if !client.simulation_is_advancing() => return Ok(()),
        _ => (),
    }
    client.request_lifecycle_state("stopped");
    let sent = client.send_lifecycle_command(2, "stopped", std::time::Duration::from_secs(3));
    client.clear_lifecycle_request("stopped");
    sent.map_err(|e|e.to_string())?;
    if !client.wait_for_lifecycle_state("stopped", std::time::Duration::from_millis(250)) {
        return Err("本机模型未确认停止，未切换飞控接口".into());
    }
    Ok(())
}

fn sim_instance_control_blocking(app: tauri::AppHandle, instance_id: String, action: String,
                                 model: Option<String>, host: Option<String>, port: Option<u16>,
                                 initial: Option<sim_client::InstanceInitial>,
                                 network: Option<sim_client::InstanceNetwork>, expected_hil: Option<InstanceHilGuard>,
                        expected_jve: Option<JveInstanceGuard>) -> Result<serde_json::Value, String> {
    if !external_sim_mode() { return Err("多机控制需要连接网口半实物仿真机".into()); }
    let id = instance_id.parse::<u8>().map_err(|_| "无效实例编号".to_string())?;
    let command = match action.as_str() {
        "start" => 1, "stop" => 2, "pause" => 3, "resume" => 4,
        _ => return Err("无效实例动作".into()),
    };
    // The PC runtime rejects every instance command except 01. Report that
    // before probing board-only HIL features or waiting for a telemetry timeout.
    if local_sim::active() && id != 1 {
        return Err(format!("电脑端仿真仅支持运行实例 01。实例 {id:02} 可用于绑定和编辑，请选用实例 01 运行模型。"));
    }
    let local = local_sim::active();
    let _launch = if local && command == 1 { Some(local_sim::launch_guard()?) } else { None };
    let state = app.state::<AppState>();
    let client = state.sim_client.lock().map_err(|error| error.to_string())?.clone();
    if let Some(expected) = &expected_jve {
        if expected_hil.is_some() || !expected.model.starts_with("JVE_")
            || transport::network_host() != Some(expected.simulator) || !client.is_connected()
            || (command == 1 && model.as_ref() != Some(&expected.model))
        {
            return Err("JVE 目标已变更，请重新选择".into());
        }
        let snapshot = client.instance_snapshot(id).unwrap_or_default();
        let fc = client.instance_flight_controller_statuses();
        let controller = fc.get(&format!("{id:02}"));
        if command == 1 {
            if !matches!(snapshot["state"].as_str(), None | Some("stopped" | "failed" | "fault"))
                || controller.is_some_and(|c| c["armed"] == true || c["heartbeat_alive"] == true ||
                    c["usb_connected"] == true || c["network_connected"] == true)
            {
                return Err("实例已占用或连接了飞控，请选择空闲实例".into());
            }
        } else if snapshot["model"] != expected.model || !snapshot["age_ms"].as_u64().is_some_and(|age| age < 3000) {
            return Err("实例已切换模型或遥测过期".into());
        }
    }
    let network = if local {
        if expected_hil.is_some() || host.is_some() || port.is_some() {
            return Err("请通过本地实例的 HIL 输入与输出配置飞控".into());
        }
        if command == 1 {
            // Validate before changing any running software controller.
            sim_client::instance_command_packet(id, command, model.as_deref(), None, None, initial.as_ref(), network.as_ref())
                .map_err(|e|e.to_string())?;
        }
        let route = network.filter(|n| !n.model_ports);
        if command == 1 {
            local_sim::validate_hil(route.as_ref())?;
            stop_before_local_reload(&client)?;
            local_sim::prepare_hil(model.as_deref().ok_or("未选择模型")?, route.as_ref())?;
        }
        route
    } else { network };
    if !local && command == 1 && network.as_ref().is_some_and(|value| value.usb_port.is_some()) {
        let capabilities = nsh_execute_inner("jsbsim --hil-capabilities")?;
        if !capabilities.split_whitespace().any(|field| field == "fleet_usb_port=1") {
            return Err("当前仿真机固件不支持多机 USB 端口分配，请升级固件。".into());
        }
    }
    if !local && command == 1 && network.as_ref().is_some_and(|value| value.model_ports) {
        let capabilities = nsh_execute_inner("jsbsim --hil-capabilities")?;
        if !capabilities.split_whitespace().any(|field| field == "fleet_model_ports=1") {
            return Err("当前仿真机固件缺少实例原始端口支持。请升级固件后按模型原配置启动。".into());
        }
    }
    let send = |pinned_host| client.send_instance_command(id, command, model.as_deref(),
        host.as_deref(), port, initial.as_ref(), network.as_ref(), pinned_host).map_err(|error| error.to_string());
    if let Some(expected) = expected_hil {
        let controllers = client.instance_flight_controller_statuses();
        let controller = controllers.get(&format!("{id:02}")).ok_or("未收到该实例飞控状态")?;
        if transport::known_network_host() != Some(expected.simulator) || !client.is_connected() ||
            controller["status_stale"] != false || controller["heartbeat_alive"] != true ||
            controller["bound"] != true || controller["armed"] != false ||
            !controller["base_mode"].as_u64().is_some_and(|mode| mode & 32 != 0)
        {
            return Err("HIL_TARGET_CHANGED: 仿真机目标或实例飞控状态已变化".into());
        }
        let uid = u64::from_str_radix(&expected.hardware_uid, 16).ok().filter(|uid| *uid != 0)
            .ok_or("飞控硬件 UID 未确认")?;
        flight_test::with_ground_hil(expected.session_id, expected.simulator, uid, || {
            send(Some(expected.simulator))
        })?;
    } else {
        send(expected_jve.map(|g|g.simulator))?;
    }
    Ok(serde_json::json!({"instance_id": format!("{id:02}"), "action": action, "sent": true}))
}

#[tauri::command]
fn sim_sync_time(app: tauri::AppHandle, threshold_secs: u64) -> Result<serde_json::Value, String> {
    let state = app.state::<AppState>();
    let client = state.sim_client.lock().map_err(|e| e.to_string())?;
    let difference = client.sync_clock_if_needed(threshold_secs)
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "checked": difference.is_some(),
        "synchronized": difference.map(|value| value != 0).unwrap_or(false),
        "differenceSeconds": difference
    }))
}

/// Parse JSBSim XML into a Simulink-style signal graph.
/// Returns all computation blocks, signal connections, and external I/O.
#[tauri::command]
fn parse_dataflow(
    app: tauri::AppHandle,
    xml: String,
    files: Option<Vec<ReferenceFile>>,
) -> Result<serde_json::Value, String> {
    let state = app.state::<AppState>();
    let mut index_guard = lock_file_index(&state);
    let file_index = index_guard.get_or_insert_with(|| file_index::build_file_index());

    let mut file_map = std::collections::HashMap::new();
    if let Some(user_files) = files {
        for f in user_files {
            file_map.insert(f.name.clone(), f.xml.clone());
            let base = f.name.split('/').last().unwrap_or(&f.name);
            file_map.insert(base.to_string(), f.xml.clone());
            let no_ext = base.trim_end_matches(".xml");
            file_map.insert(no_ext.to_string(), f.xml);
        }
    }
    for (key, content) in file_index.iter() {
        if !file_map.contains_key(key) {
            file_map.insert(key.clone(), content.clone());
        }
    }

    drop(index_guard);

    dataflow::parse_dataflow_json(&xml, &file_map)
}

// ── JSBSim Process Control Commands ─────────────────────────────────────────

#[derive(Deserialize)]
struct SimStartRequest {
    script: Option<String>,
    model: Option<String>,
}

#[tauri::command]
async fn sim_start(
    app: tauri::AppHandle,
    script: Option<String>,
    model: Option<String>,
    network: Option<sim_client::InstanceNetwork>,
) -> Result<serde_json::Value, String> {
    run_blocking(move || sim_start_blocking(app, script, model, network)).await
}

fn sim_start_blocking(
    app: tauri::AppHandle,
    script: Option<String>,
    model: Option<String>,
    network: Option<sim_client::InstanceNetwork>,
) -> Result<serde_json::Value, String> {
    if network.is_some() && !local_sim::active() { return Err("本地飞控配置不能发送给外部仿真机".into()); }
    let _launch = if local_sim::active() { Some(local_sim::launch_guard()?) } else { None };
    if external_sim_mode() {
        let state = app.state::<AppState>();
        /* Model load with persistent startup diagnostics can exceed 30 seconds.
         * Do not hold this shared mutex
         * while the background command waits for board confirmation. */
        let client = state.sim_client.lock().map_err(|e| e.to_string())?.clone();
        // Check both inline and file-backed native contact components.
        if let Some(directory) = model.as_deref().map(|name|name.trim_end_matches(".xml")).filter(|name| !name.is_empty() && name.len()<64 &&
            name.bytes().all(|b| b.is_ascii_alphanumeric() || b==b'_' || b==b'-')) {
            let path=format!("aircraft/{directory}/{directory}.xml");
            if let Ok(xml)=ftp_sync::download_path(&path) {
                if native_extensions::requires_moving_platform(directory,&xml,ftp_sync::download_path)? {
                    let capabilities=nsh_execute_inner("jsbsim --hil-capabilities")?;
                    if !capabilities.split_whitespace().any(|token|token=="moving_platform_version=1") {
                        return Err("该模型需要移动平台 C++ 模块 v1，请先升级任务机固件。".into());
                    }
                    if !capabilities.split_whitespace().any(|token|token=="moving_platform_mesh=1") {
                        return Err("船体网格碰撞与甲板降落需要 moving_platform_mesh=1 固件，请先升级任务机固件。".into());
                    }
                }
            }
        }
        // MCAP chooses its directory and filename as soon as the bridge loads
        // a model. Synchronize the board clock first so a stale boot clock
        // cannot create logs under an old date such as 2022-03-01.
        client.sync_clock_now().map_err(|e| e.to_string())?;
        let script = model_launch::resolve(script.as_deref(), model.as_deref(), ftp_sync::download_path)?;
        let prepare = |name: &str| -> Result<(),String> {
            if local_sim::active() {
                local_sim::validate_hil(network.as_ref())?;
                stop_before_local_reload(&client)?;
                local_sim::prepare_hil(name, network.as_ref())?;
            }
            Ok(())
        };
        let request_id = if let Some(route) = network.as_ref() {
            let name = model.as_deref().ok_or("未选择模型")?;
            let request = load_diagnostics::request_id();
            let packet = sim_client::desktop_load_packet(name, script.as_deref(), route, request)?;
            prepare(name)?;
            client.send_correlated_load(&packet, request).map_err(|e|e.to_string())?
        } else if let Some(script_name) = script.as_deref() {
            let model_name = model.as_deref()
                .ok_or("The selected script has no associated aircraft model")?;
            prepare(model_name)?;
            client.send_load_script(script_name, model_name).map_err(|e| e.to_string())?
        } else if let Some(model_name) = model.as_deref() {
            prepare(model_name)?;
            let directory = model_name.rsplit('/').next().unwrap_or(model_name).trim_end_matches(".xml");
            let endpoint = if !local_sim::active() && !directory.is_empty() && directory.len() < 64 &&
                directory.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-') {
                let path = format!("aircraft/{directory}/{directory}.xml");
                match ftp_sync::download_path(&path) {
                    Ok(xml) => remote_model::separate_hil_sensor_endpoint(&xml)?,
                    Err(_) => None, // Preserve loading for ROMFS models unavailable to the file service.
                }
            } else { None };
            if let Some((host, port)) = endpoint {
                client.send_primary_hil_model(directory, &host, port).map_err(|e| e.to_string())?
            } else {
                client.send_load(model_name).map_err(|e| e.to_string())?
            }
        } else {
            client.send_command(1).map_err(|e| e.to_string())?;
            0
        };
        client.request_lifecycle_state("running");
        let expected_model = model.as_deref()
            .or_else(|| script.as_deref())
            .ok_or("The selected launch has no model")?;
        let result = client.wait_for_running_model(expected_model, request_id, load_diagnostics::MODEL_LOAD_TIMEOUT);
        if !matches!(result, Ok(true)) {
            client.clear_lifecycle_request("running");
            if let Err(error) = result { return Err(error); }
            return Err(format!(
                "NuttX did not confirm model '{}' running within {} seconds",
                expected_model, load_diagnostics::MODEL_LOAD_TIMEOUT.as_secs()
            ));
        }
        return Ok(serde_json::json!({"running": true, "external": true,
                                     "script": script, "model": model}));
    }
    let state = app.state::<AppState>();
    let manager = state.jsbsim.lock().map_err(|e| e.to_string())?;

    match (script, model) {
        (Some(s), _) => {
            manager.start_script(&s, app.clone())?;
            Ok(serde_json::json!({ "running": true, "script": s }))
        }
        (None, Some(m)) => {
            manager.start_model(&m, app.clone())?;
            Ok(serde_json::json!({ "running": true, "model": m }))
        }
        (None, None) => Err("Either 'script' or 'model' must be provided".to_string()),
    }
}

#[tauri::command]
fn sim_pause(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    if external_sim_mode() {
        let state = app.state::<AppState>();
        let client = state.sim_client.lock().map_err(|e| e.to_string())?.clone();
        client.request_lifecycle_state("paused");
        client.send_lifecycle_command(3, "paused", std::time::Duration::from_secs(3)).map_err(|e| e.to_string())?;
        if !client.wait_for_lifecycle_state("paused", std::time::Duration::from_secs(3)) {
            // A script may finish between opening the menu and sending PAUSE.
            // In that case the bridge correctly reports stopped, not paused.
            if client.latest_sim_status().and_then(|frame|
                frame.get("state").and_then(|value| value.as_str()).map(|state| state == "stopped")
            ).unwrap_or(false) {
                client.clear_lifecycle_request("paused");
                return Ok(serde_json::json!({"running": false, "paused": false, "stopped": true}));
            }
            // Older bridge builds do not send the immediate control_ack.
            // A stopped simulation clock is independent confirmation that
            // PAUSE took effect, so retain compatibility with those builds.
            if !client.simulation_is_advancing() {
                client.clear_lifecycle_request("paused");
                return Ok(serde_json::json!({"running": true, "paused": true}));
            }
            client.clear_lifecycle_request("paused");
            return Err("仿真机未确认暂停，请检查 UDP 控制与回传连接".to_string());
        }
        return Ok(serde_json::json!({"running": true, "paused": true}));
    }
    let state = app.state::<AppState>();
    let manager = state.jsbsim.lock().map_err(|e| e.to_string())?;
    manager.pause()?;
    Ok(serde_json::json!({ "running": true, "paused": true }))
}

#[tauri::command]
fn sim_resume(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    if external_sim_mode() {
        let state = app.state::<AppState>();
        let client = state.sim_client.lock().map_err(|e| e.to_string())?.clone();
        client.request_lifecycle_state("running");
        client.send_lifecycle_command(4, "running", std::time::Duration::from_secs(3)).map_err(|e| e.to_string())?;
        if !client.wait_for_lifecycle_state("running", std::time::Duration::from_secs(3)) {
            client.clear_lifecycle_request("running");
            return Err("仿真机未确认继续，请检查 UDP 控制与回传连接".to_string());
        }
        return Ok(serde_json::json!({"running": true, "paused": false}));
    }
    let state = app.state::<AppState>();
    let manager = state.jsbsim.lock().map_err(|e| e.to_string())?;
    manager.resume()?;
    Ok(serde_json::json!({ "running": true, "paused": false }))
}

#[tauri::command]
async fn sim_restart(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
  run_blocking(move || {
    if external_sim_mode() {
        let state = app.state::<AppState>();
        let client = state.sim_client.lock().map_err(|e| e.to_string())?.clone();
        let _launch = if local_sim::active() { Some(local_sim::launch_guard()?) } else { None };
        if local_sim::active() {
            stop_before_local_reload(&client)?;
            local_sim::restart_owned_controller()?;
        }
        let request = client.send_restart().map_err(|e| e.to_string())?;
        client.request_lifecycle_state("running");
        let result = client.wait_for_running_model("", request, load_diagnostics::MODEL_LOAD_TIMEOUT);
        if !matches!(result, Ok(true)) {
            client.clear_lifecycle_request("running");
            return Err(result.err().unwrap_or_else(|| format!("仿真机未在 {} 秒内确认重新加载成功", load_diagnostics::MODEL_LOAD_TIMEOUT.as_secs())));
        }
        return Ok(serde_json::json!({"running": true, "restarting": true, "external": true}));
    }
    let state = app.state::<AppState>();
    let manager = state.jsbsim.lock().map_err(|e| e.to_string())?;
    manager.restart(app.clone())?;
    Ok(serde_json::json!({ "running": true }))
  }).await
}

#[tauri::command]
fn sim_stop(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    if external_sim_mode() {
        let state = app.state::<AppState>();
        let client = state.sim_client.lock().map_err(|e| e.to_string())?.clone();
        client.request_lifecycle_state("stopped");
        client.send_lifecycle_command(2, "stopped", std::time::Duration::from_secs(3)).map_err(|e| e.to_string())?;
        if !client.wait_for_lifecycle_state("stopped", std::time::Duration::from_secs(3))
            && client.simulation_is_advancing()
        {
            client.clear_lifecycle_request("stopped");
            return Err("仿真机未确认停止，请检查 UDP 控制与回传连接".to_string());
        }
        client.clear_lifecycle_request("stopped");
        return Ok(serde_json::json!({"running": false, "external": true}));
    }
    let state = app.state::<AppState>();
    let manager = state.jsbsim.lock().map_err(|e| e.to_string())?;
    manager.stop()?;
    Ok(serde_json::json!({ "running": false }))
}

fn nsh_execute_tcp(command: &str) -> Result<String, String> {
    let host = transport::network_host()
        .ok_or("未发现网口仿真机；请检查网线和仿真机网络服务")?;
    nsh_execute_tcp_at(host, command)
}

fn nsh_execute_tcp_at(host: std::net::Ipv4Addr, command: &str) -> Result<String, String> {
    nsh_tcp::execute_at(host, command)
}

fn nsh_execute_inner(command: &str) -> Result<String, String> {
    if command.trim().is_empty() || command.len() > 512 || command.contains(['\r', '\n']) {
        return Err("NSH command must be one non-empty line of at most 512 bytes".to_owned());
    }

    match transport::mode() {
        transport::TransportMode::Usb => usb_file::nsh_execute(command),
        transport::TransportMode::Network => nsh_execute_tcp(command),
        transport::TransportMode::Auto => usb_file::nsh_execute(command)
            .or_else(|usb_error| nsh_execute_tcp(command).map_err(|network_error| {
                format!("USB NSH unavailable ({usb_error}); network NSH unavailable ({network_error})")
            })),
    }
}

#[tauri::command]
async fn nsh_execute(command: String) -> Result<String, String> {
    run_blocking(move || nsh_execute_inner(&command)).await
}

#[derive(Serialize)]
#[serde(tag = "transport", rename_all = "lowercase")]
enum SimConsoleRead {
    Usb {
        #[serde(flatten)]
        chunk: usb_file::ConsoleChunk,
    },
    Network {
        host: std::net::Ipv4Addr,
        snapshot: String,
    },
}

fn read_network_console() -> Result<SimConsoleRead, String> {
    let host = transport::network_host()
        .ok_or("未发现网口仿真机 (network simulator not found)")?;
    Ok(SimConsoleRead::Network { host, snapshot: romfs_network::read_system_log(host)? })
}

#[tauri::command]
async fn sim_console_read(cursor: u64) -> Result<SimConsoleRead, String> {
    run_blocking(move || {
        let read_usb = || usb_file::console_read(cursor).map(|chunk| SimConsoleRead::Usb { chunk });
        match transport::mode() {
            transport::TransportMode::Usb => read_usb(),
            transport::TransportMode::Network => read_network_console(),
            transport::TransportMode::Auto => read_usb().or_else(|usb_error| {
                if usb_error.contains("transport is busy") || usb_error.contains("通道忙") {
                    return Err(usb_error);
                }
                read_network_console()
                    .map_err(|network_error| format!("USB: {usb_error}; TCP: {network_error}"))
            }),
        }
    }).await
}

#[tauri::command]
async fn sim_network_read() -> Result<Vec<sim_network::Interface>, String> {
    // Reading both ports must not switch a working connection to eth0;
    // that port may belong to a separate device network.
    run_blocking(sim_network::read).await
}

#[tauri::command]
async fn sim_network_set(app: tauri::AppHandle, name: String, address: String, netmask: String, gateway: String) -> Result<sim_network::AppliedInterface, String> {
    let actual = run_blocking(move || sim_network::set(&name, &address, &netmask, &gateway)).await?;
    if let Some(host) = actual.control_host {
        transport::set_network_host_override(host);
        let state = app.state::<AppState>();
        state.sim_client.lock().map_err(|e| e.to_string())?.set_control_host(host);
    }
    Ok(actual)
}

#[tauri::command]
fn sim_status(app: tauri::AppHandle, instance_id: Option<String>) -> Result<serde_json::Value, String> {
    if external_sim_mode() {
        let state = app.state::<AppState>();
        let client = state.sim_client.lock().map_err(|e| e.to_string())?;
        let connected = client.is_connected();
        let task_alive = client.jsbsim_task_alive();
        /* task_top and other auxiliary UDP packets do not contain a
         * lifecycle state.  Use the last full visual telemetry frame so a
         * STOP acknowledgement cannot be overwritten by a later task_top
         * packet and make the Start/Stop control flicker. */
        let latest = client.latest_sim_status();
        /* Pending lifecycle requests take precedence over old packets. Once
         * a matching heartbeat acknowledges the request, the heartbeat state
         * becomes authoritative for natural completion and pause/stop. */
        let lifecycle_state = client.lifecycle_state();
        /* START/LOAD is acknowledged before XML and RunIC finish.  Expose
         * the board's explicit loading heartbeat even while the local
         * running request is pending. */
        let board_loading = connected && latest.as_ref()
            .and_then(|frame| frame.get("state"))
            .and_then(|state| state.as_str()) == Some("loading");
        let remote_state = if board_loading {
            "loading".to_owned()
        } else if task_alive == Some(false) {
            "crashed".to_owned()
        } else if lifecycle_state.as_deref() == Some("stopped") {
            /* The periodic communication-task heartbeat is authoritative.
             * A recently advancing timestamp remains true briefly after a
             * script ends and must not keep the Stop button selected. */
            "stopped".to_owned()
        } else if lifecycle_state.as_deref() == Some("paused") {
            "paused".to_owned()
        } else if client.simulation_is_advancing() {
            /* Timestamp progression proves the FDM is executing.  Prefer it
             * to any lifecycle label that could have been queued before a
             * model reload or a dropped control acknowledgement. */
            "running".to_owned()
        } else {
            // A naturally completed script publishes `stopped` and then no
            // longer advances its simulation clock. Do not let an old
            // optimistic `running` request mask that terminal state.
            lifecycle_state
                .unwrap_or_else(|| if connected {
                    "waiting".to_owned()
                } else {
                    "disconnected".to_owned()
                })
        };
        let model = latest.as_ref()
            .and_then(|value| value.get("model"))
            .and_then(|value| value.as_str());
        let cpu = client.jsbsim_cpu_load();
        let cpu_cores = client.cpu_core_loads();
        let health_age_ms = client.health_packet_age_ms();
        let memory = client.memory_usage();
        // The PC service keeps publishing its last cycle while paused or
        // stopped. Keep host metrics live without showing a stale FDM cycle.
        let show_fdm = !local_sim::active() || (connected && remote_state == "running"
            && health_age_ms.is_some_and(|age| age <= 1500));
        let fdm_run_ms = show_fdm.then(|| client.fdm_run_ms()).flatten();
        let simulation_dt = client.simulation_dt();
        let flight_controllers = client.instance_flight_controller_statuses();
        let flight_controller_id = instance_id.as_deref().unwrap_or("01").parse::<u8>().ok();
        let flight_controller = flight_controller_id.and_then(|id| flight_controllers.get(&format!("{id:02}")).cloned());
        let mut status = serde_json::json!({
            "external": true,
            "local": local_sim::active(),
            /* Lifecycle and transport health are independent.  A brief UDP
             * timeout must not turn a running model's Stop button back into
             * Start; the connection chip reports `connected` separately. */
            "running": remote_state == "running" || remote_state == "paused",
            "paused": remote_state == "paused",
            "stopped": remote_state == "stopped",
            "state": remote_state,
            "connected": connected,
            "taskAlive": task_alive,
            "model": model,
            "packets": client.packet_count(),
            "cpu": cpu,
            "cpuCores": cpu_cores,
            "healthAgeMs": health_age_ms,
            "memory": memory,
            "temperatures": client.temperatures(),
            "network": client.network_counters(),
            "mcap": client.mcap_status(),
            "fdmRunMs": fdm_run_ms,
            "fdmWindow": show_fdm.then(|| client.fdm_window_stats()).flatten(),
            "simulationDt": simulation_dt,
            "flightController": flight_controller,
            "flightControllers": flight_controllers,
        });
        if let Some(id) = instance_id.and_then(|id| id.parse::<u8>().ok()) {
            status["instanceFdm"] = serde_json::json!(client.instance_fdm_status(id));
        }
        return Ok(status);
    }
    let state = app.state::<AppState>();
    let manager = state.jsbsim.lock().map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "running": manager.is_running(),
        "paused": manager.is_paused(),
        "script": manager.current_script(),
        "model": manager.current_model(),
    }))
}

#[tauri::command]
async fn sim_list_tests() -> Result<serde_json::Value, String> {
    run_blocking(|| {
      if external_sim_mode() {
        let tests = ftp_sync::list_scripts()?.into_iter().map(|file| {
            let name = file.trim_end_matches(".xml");
            serde_json::json!({
                "name": name,
                "file": file,
                "path": format!("scripts/{}", file),
                "remote": true
            })
        }).collect::<Vec<_>>();
        return Ok(serde_json::json!({ "tests": tests, "source": ftp_sync::transport_source() }));
      }
      let tests = jsbsim_process::JsbsimManager::list_tests()?;
      Ok(serde_json::json!({ "tests": tests }))
    }).await
}

#[tauri::command]
async fn sim_list_models() -> Result<serde_json::Value, String> {
    run_blocking(|| {
      if external_sim_mode() {
        let models = ftp_sync::list_models()?.into_iter().map(|name| {
            serde_json::json!({
                "name": name,
                "file": format!("{}.xml", name),
                "path": name,
                "remote": true
            })
        }).collect::<Vec<_>>();
        return Ok(serde_json::json!({ "models": models, "source": ftp_sync::transport_source() }));
      }
      let models = jsbsim_process::JsbsimManager::list_models()?;
      Ok(serde_json::json!({ "models": models }))
    }).await
}

#[tauri::command]
async fn ftp_download_model(model: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let xml = ftp_sync::download_model(&model)?;
        Ok(serde_json::json!({ "model": model, "xml": xml, "source": ftp_sync::transport_source() }))
    }).await
}

#[tauri::command]
async fn ftp_download_xml(path: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let content = ftp_sync::download_path(&path)?;
        Ok(serde_json::json!({ "path": path, "content": content, "source": ftp_sync::transport_source() }))
    }).await
}

#[tauri::command]
async fn ftp_get_simulator_version() -> Result<serde_json::Value, String> {
    run_blocking(|| {
        let (content, source) = ftp_sync::download_simulator_version()?;
        let version: serde_json::Value = serde_json::from_str(&content)
            .map_err(|e| format!("invalid simulator VERSION.json: {e}"))?;
        Ok(serde_json::json!({ "version": version, "source": source }))
    }).await
}

#[tauri::command]
async fn ftp_list_systems() -> Result<serde_json::Value, String> {
    run_blocking(|| {
        let files = ftp_sync::list_systems()?;
        Ok(serde_json::json!({ "files": files, "source": ftp_sync::transport_source() }))
    }).await
}

#[tauri::command]
async fn ftp_list_xml_parent(parent: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let files = ftp_sync::list_xml_parent(&parent)?;
        Ok(serde_json::json!({ "exists": files.is_some(), "files": files.unwrap_or_default(), "source": ftp_sync::transport_source() }))
    }).await
}

#[tauri::command]
async fn ftp_list_engines() -> Result<serde_json::Value, String> {
    run_blocking(|| {
        let (engines, propellers) = ftp_sync::list_engine_catalog()?;
        Ok(serde_json::json!({ "engines": engines, "propellers": propellers, "source": ftp_sync::transport_source() }))
    }).await
}

#[tauri::command]
async fn ftp_list_dsdl() -> Result<serde_json::Value, String> {
    run_blocking(|| Ok(serde_json::json!({ "files": ftp_sync::list_dsdl_files()?, "root": "/mnt/sdcard/dsdl/px4", "source": ftp_sync::transport_source() }))).await
}

#[tauri::command]
async fn ftp_list_logs() -> Result<serde_json::Value, String> {
    run_blocking(|| {
        let listing = ftp_sync::list_logs()?;
        Ok(serde_json::json!({ "files": listing.files, "root": listing.root, "source": ftp_sync::transport_source() }))
    }).await
}

#[tauri::command]
async fn ftp_log_info(file: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let command = ftp_sync::log_info_command(&file)?;
        // MCAP inspection can spend several seconds seeking on the SD card.
        // Prefer Ethernet even when live simulation uses USB, so previewing a
        // log never has to monopolize the USB telemetry interface.
        let network_result = nsh_execute_tcp(&command);
        let output = match network_result {
            Ok(output) if output.contains("MCAP_INFO:") || output.contains("MCAP_INFO_ERROR:") ||
                          output.contains("Unknown option: --mcap-info") => output,
            Ok(output) if transport::mode() == transport::TransportMode::Network => output,
            Err(error) if transport::mode() == transport::TransportMode::Network => return Err(error),
            other => usb_file::nsh_execute(&command).map_err(|usb_error| {
                let network_error = other.err().unwrap_or_else(|| "任务机网口未返回 MCAP 信息".into());
                format!("网口读取失败：{network_error}；USB 备用读取失败：{usb_error}")
            })?,
        };
        if let Some(error) = output.lines().find_map(|line| line.find("MCAP_INFO_ERROR:").map(|position| &line[position + "MCAP_INFO_ERROR:".len()..])) {
            return Err(error.trim().to_string());
        }
        if output.contains("Unknown option: --mcap-info") {
            return Err("任务机固件尚不支持读取 MCAP 信息；下载和 PlotJuggler 查看仍可使用".into());
        }
        let json = output.lines().find_map(|line| line.find("MCAP_INFO:").map(|position| &line[position + "MCAP_INFO:".len()..]))
            .ok_or_else(|| format!("任务机没有返回 MCAP 信息：{}", output.trim()))?;
        serde_json::from_str(json).map_err(|error| format!("无法解析任务机 MCAP 信息：{error}"))
    }).await
}

#[tauri::command]
async fn ftp_download_log(app: tauri::AppHandle, file: String, directory: Option<String>, expected_size: Option<u64>, for_viewing: Option<bool>) -> Result<serde_json::Value, String> {
    run_blocking(move || {
    let partial = ftp_sync::log_download_partial_path(&file, directory.as_deref())?;
    let monitoring = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
    let monitor_flag = monitoring.clone();
    let monitor_app = app.clone();
    let monitor_file = file.clone();
    let monitor = std::thread::spawn(move || {
        let mut last_bytes = None;
        while monitor_flag.load(std::sync::atomic::Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(250));
            if let Ok(metadata) = std::fs::metadata(&partial) {
                let bytes = metadata.len();
                if last_bytes != Some(bytes) {
                    let _ = monitor_app.emit("ftp-log-download-progress", serde_json::json!({
                        "file": monitor_file, "bytes": bytes
                    }));
                    last_bytes = Some(bytes);
                }
            }
        }
    });
    let downloaded = ftp_sync::download_log(&file, directory.as_deref(), expected_size, for_viewing.unwrap_or(true));
    monitoring.store(false, std::sync::atomic::Ordering::Relaxed);
    let _ = monitor.join();
    let path = downloaded?;
    let metadata = std::fs::metadata(&path).map_err(|e| format!("cannot inspect downloaded log: {e}"))?;
    Ok(serde_json::json!({ "file": file, "path": path, "size": metadata.len(), "hasMcapMarkers": ftp_sync::complete_mcap_file(std::path::Path::new(&path)) }))
    }).await
}

#[tauri::command]
async fn plotjuggler_open_log(app: tauri::AppHandle, path: String) -> Result<String, String> {
    let directory = app.path().app_data_dir().map_err(|e| e.to_string())?.join("plotjuggler");
    run_blocking(move || plotjuggler::open_log(std::path::Path::new(&path), &directory)).await
}

#[tauri::command]
async fn plotjuggler_pick_log(window: tauri::WebviewWindow, language: Option<DialogLanguage>) -> Result<Option<log_picker::LogSelection>, String> {
    #[cfg(target_os = "linux")]
    { log_picker::pick_log(window, language.unwrap_or_default()).await }
    #[cfg(not(target_os = "linux"))]
    { let _ = window; Err("当前仅支持 Linux 桌面版".into()) }
}

#[tauri::command]
async fn plotjuggler_list_downloaded_logs(directory: Option<String>) -> Result<Vec<log_picker::LogSelection>, String> {
    run_blocking(move || log_picker::list_downloaded_logs(directory.as_deref())).await
}

#[tauri::command]
async fn ftp_delete_log(file: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        ftp_sync::delete_log(&file)?;
        Ok(serde_json::json!({ "file": file, "deleted": true }))
    }).await
}

#[tauri::command]
async fn ftp_download_dsdl(file: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let content = ftp_sync::download_dsdl(&file)?;
        Ok(serde_json::json!({ "file": file, "content": content, "source": ftp_sync::transport_source() }))
    }).await
}

#[tauri::command]
async fn model_versions_models() -> Result<Vec<String>, String> {
    run_blocking(model_versions::models).await
}

#[tauri::command]
async fn model_versions_list(model: String) -> Result<Vec<model_versions::Revision>, String> {
    run_blocking(move || model_versions::list(&model)).await
}

#[tauri::command]
async fn model_versions_catalog() -> Result<std::collections::BTreeMap<String, model_versions::Revision>, String> {
    run_blocking(|| if external_sim_mode() { model_versions::catalog() } else { Ok(Default::default()) }).await
}

#[tauri::command]
async fn model_versions_capture(app: tauri::AppHandle, model: String, paths: Vec<String>, note: String,
                                phase: model_versions::Phase, verified: Option<editor_model_cache::Contents>)
    -> Result<model_versions::Revision, String>
{
    let cache_dir = app.path().app_cache_dir().ok();
    run_blocking(move || match cache_dir {
        Some(cache_dir) => model_versions::capture_checked(&model, paths, note, phase, &cache_dir, verified.unwrap_or_default()),
        None => model_versions::capture(&model, paths, note, phase),
    }).await
}

#[tauri::command]
async fn model_versions_note(model: String, id: String) -> Result<String, String> {
    run_blocking(move || model_versions::note(&model, &id)).await
}

#[tauri::command]
async fn model_versions_preview(model: String, id: String) -> Result<model_versions::Preview, String> {
    run_blocking(move || model_versions::preview(&model, &id)).await
}

#[tauri::command]
async fn model_versions_restore(model: String, id: String, token: String) -> Result<model_versions::RestoreResult, String> {
    run_blocking(move || model_versions::restore(&model, &id, &token)).await
}

#[tauri::command]
async fn ftp_upload_file(path: String, content: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let _lock = model_versions::MODEL_WRITE.lock().map_err(|e| e.to_string())?;
        ftp_sync::upload_file(&path, &content)?;
        Ok(serde_json::json!({ "path": path, "uploaded": true, "source": ftp_sync::transport_source() }))
    }).await
}

#[tauri::command]
async fn scene_upload_collision(model: String, content: String, visual: Option<String>,
    on_progress: tauri::ipc::Channel<ftp_sync::AssetUploadProgress>, app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let client = app.state::<AppState>().sim_client.lock().map_err(|error| error.to_string())?.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let revision = scene_collision::validate(&content)?;
        let _sync = scene_library::SCENE_SYNC.lock().map_err(|_| "场景传输锁不可用".to_string())?;
        let stopped = |peer| client.scene_upload_stopped(peer);
        if let Some(encoded) = visual {
            use base64::{engine::general_purpose::STANDARD, Engine};
            if encoded.len() > 128 * 1024 * 1024 { return Err("视觉场景超过 96 MiB".into()); }
            let data = STANDARD.decode(encoded.as_bytes()).map_err(|_| "视觉场景编码无效".to_string())?;
            scene_collision::validate_visual(&data, revision)?;
            ftp_sync::upload_model_asset_with_progress(&model, &format!("{revision:08x}.glb"), &data, Some(&stopped), |progress| {
                let _ = on_progress.send(progress);
            })?;
        }
        ftp_sync::upload_model_asset_with_progress(&model, "scene.collision", content.as_bytes(), Some(&stopped), |progress| {
            let _ = on_progress.send(progress);
        })?;
        Ok(serde_json::json!({ "revision": revision, "path": format!("jsbsim/aircraft/{model}/scene.collision"), "readback_verified": true, "active": false }))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn scene_library_status(instance_id: Option<u8>, app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let instance_id = instance_id.unwrap_or(1);
    if !(1..=sim_client::MAX_SIM_INSTANCES).contains(&instance_id) {
        return Err("实例编号必须为 01～32".into());
    }
    let state = app.state::<AppState>();
    let client = state.sim_client.lock().map_err(|e| e.to_string())?.clone();
    let connected = external_sim_mode() && !local_sim::active() && client.is_connected();
    let (supported, report) = client.scene_library_status();
    if instance_id != 1 {
        let frame = client.instance_snapshot(instance_id)
            .filter(|frame| frame["age_ms"].as_u64().is_some_and(|age| age < 2000));
        let instance_state = frame.as_ref().and_then(|frame| frame["state"].as_str());
        let report = frame.as_ref().filter(|frame| frame["scene"].is_object()).map(|frame| {
            serde_json::json!({"model": frame["model"], "request_id": frame["tree_generation"],
                "load_state": "ready", "scene": frame["scene"]})
        });
        return Ok(serde_json::json!({"connected": connected, "supported": connected && supported,
            "state": instance_state, "report": report, "canReload": false}));
    }
    let flight_controller_ready = client.flight_controller_status().is_some_and(|fc|
        fc["heartbeat_alive"] == true && fc["armed"] == false);
    Ok(serde_json::json!({"connected": connected, "supported": connected && supported,
        "state": client.lifecycle_state(), "report": report, "canReload": flight_controller_ready}))
}

#[tauri::command]
async fn scene_library_lookup(key: scene_library::SceneKey, app: tauri::AppHandle)
    -> Result<Option<scene_library::Manifest>, String>
{
    let client = app.state::<AppState>().sim_client.lock().map_err(|e| e.to_string())?.clone();
    run_blocking(move || {
        if !client.scene_library_status().0 { return Err("仿真机未报告多场景支持".into()); }
        scene_library::installed(&key)
    }).await
}

#[tauri::command]
async fn scene_library_install(key: scene_library::SceneKey, collision: String, visual: String,
    on_progress: tauri::ipc::Channel<ftp_sync::AssetUploadProgress>, app: tauri::AppHandle)
    -> Result<scene_library::Manifest, String>
{
    let client = app.state::<AppState>().sim_client.lock().map_err(|e| e.to_string())?.clone();
    run_blocking(move || scene_library::install(&client, key, collision, visual, |progress| {
        let _ = on_progress.send(progress);
    })).await
}

#[tauri::command]
async fn scene_library_select(model: String, key: scene_library::SceneKey, spawn: Option<scene_library::Spawn>,
    fallback_spawn: Option<scene_library::Spawn>, instance_id: Option<u8>, app: tauri::AppHandle) -> Result<serde_json::Value, String>
{
    let instance_id = instance_id.unwrap_or(1);
    if !(1..=sim_client::MAX_SIM_INSTANCES).contains(&instance_id) {
        return Err("实例编号必须为 01～32".into());
    }
    let client = app.state::<AppState>().sim_client.lock().map_err(|e| e.to_string())?.clone();
    run_blocking(move || scene_library::select(&client, &model, &key, spawn, fallback_spawn, instance_id == 1)).await
}

#[tauri::command]
async fn ftp_upload_model_assets(app: tauri::AppHandle, source_directory: String, model: String, expected_files: Vec<String>) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let paths = user_model::asset_paths(&app, &source_directory)?;
        let actual_files = paths.iter().map(|(name, _)| name.clone()).collect::<Vec<_>>();
        if actual_files != expected_files { return Err("模型资源列表在导入后发生变化，请重新导入模型".into()); }
        let assets = paths.into_iter().map(|(name, path)| {
            std::fs::read(&path).map(|bytes| (name, bytes))
                .map_err(|e| format!("无法读取模型资源 {}: {e}", path.display()))
        }).collect::<Result<Vec<_>, _>>()?;
        let mut uploaded = Vec::new();
        for (name, bytes) in assets {
            ftp_sync::upload_model_asset(&model, &name, &bytes)?;
            uploaded.push(format!("/mnt/sdcard/jsbsim/aircraft/{model}/{name}"));
        }
        Ok(serde_json::json!({ "files": uploaded, "source": ftp_sync::transport_source() }))
    }).await
}

#[tauri::command]
async fn check_model_assets(app: tauri::AppHandle, source_directory: String, expected_files: Vec<String>) -> Result<(), String> {
    run_blocking(move || {
        let paths = user_model::asset_paths(&app, &source_directory)?;
        if paths.iter().map(|(name, _)| name.clone()).collect::<Vec<_>>() != expected_files {
            return Err("模型资源列表在导入后发生变化，请重新导入模型".into());
        }
        for (_, path) in paths {
            std::fs::read(&path).map_err(|e| format!("无法读取模型资源 {}: {e}", path.display()))?;
        }
        Ok(())
    }).await
}

#[tauri::command]
async fn ftp_download_script(file: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let xml = ftp_sync::download_script(&file)?;
        Ok(serde_json::json!({ "file": file, "xml": xml, "source": ftp_sync::transport_source() }))
    }).await
}

#[tauri::command]
async fn ftp_upload_model(model: String, xml: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let _lock = model_versions::MODEL_WRITE.lock().map_err(|e| e.to_string())?;
        ftp_sync::upload_model(&model, &xml)?;
        Ok(serde_json::json!({ "model": model, "uploaded": true }))
    }).await
}

#[tauri::command]
async fn ftp_download_sim_config(path: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let content = ftp_sync::download_config(&path)?;
        Ok(serde_json::json!({"path": path, "content": content}))
    }).await
}

#[tauri::command]
async fn ftp_upload_sim_config(path: String, content: String, model_batch: Option<bool>, note: Option<String>) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let revision = model_versions::save_config(&path, &content, model_batch.unwrap_or(false), note.as_deref().unwrap_or(""))?;
        Ok(serde_json::json!({"path": path, "saved": true, "revision": revision}))
    }).await
}

#[tauri::command]
async fn read_instance_supply(instance: u8) -> Result<Option<f64>, String> {
    run_blocking(move || {
        let _lock = model_versions::MODEL_WRITE.lock().map_err(|e| e.to_string())?;
        ftp_sync::read_instance_supply(instance)
    }).await
}

#[tauri::command]
async fn write_instance_supply(instance: u8, voltage: Option<f64>) -> Result<(), String> {
    run_blocking(move || {
        let _lock = model_versions::MODEL_WRITE.lock().map_err(|e| e.to_string())?;
        ftp_sync::write_instance_supply(instance, voltage)
    }).await
}

#[tauri::command]
async fn model_editor_layout_read(model: String) -> Result<Option<String>, String> {
    run_blocking(move || ftp_sync::read_editor_layout(&ftp_sync::editor_layout_path(&model))).await
}

#[tauri::command]
async fn model_editor_layout_save(model: String, paths: Vec<String>, content: String, expected: Option<String>, note: String) -> Result<model_versions::Revision, String> {
    run_blocking(move || model_versions::save_editor_layout(&model, paths, &content, expected.as_deref(), &note)).await
}

#[tauri::command]
async fn model_parameter_sets_read(model: String) -> Result<model_versions::ParameterSets, String> {
    run_blocking(move || model_versions::read_parameter_sets(&model)).await
}

#[tauri::command]
async fn model_parameter_sets_save(model: String, document: ftp_sync::model_parameter_sets::Document, expected: String, note: String) -> Result<model_versions::ParameterSets, String> {
    run_blocking(move || model_versions::save_parameter_sets(&model, document, &expected, &note)).await
}

#[tauri::command]
async fn usb_file_status() -> Result<usb_file::UsbStatus, String> {
    run_blocking(|| Ok(usb_file::status())).await
}

#[tauri::command]
async fn usb_file_ping() -> Result<serde_json::Value, String> {
    run_blocking(|| Ok(serde_json::json!({ "identity": sim_files::ping()?, "source": sim_files::source() }))).await
}

#[tauri::command]
async fn usb_file_storage() -> Result<Vec<storage_usage::StorageUsage>, String> {
    run_blocking(|| sim_files::storage()).await
}

#[tauri::command]
async fn usb_file_list(path: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let (files, skipped) = sim_files::browse(&path)?;
        Ok(serde_json::json!({ "path": path, "files": files, "skipped": skipped, "source": sim_files::source() }))
    }).await
}

#[tauri::command]
async fn usb_file_list_with_modified(path: String) -> Result<serde_json::Value, String> {
    run_blocking(move || Ok(serde_json::json!({ "path": path, "files": sim_files::list_with_modified(&path)?, "source": sim_files::source() }))).await
}

#[tauri::command]
async fn usb_file_read(path: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let bytes = sim_files::read_all(&path)?;
        Ok(serde_json::json!({ "path": path, "bytes": bytes, "source": sim_files::source() }))
    }).await
}

#[tauri::command]
async fn usb_file_write(path: String, bytes: Vec<u8>) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        sim_files::write_all(&path, &bytes)?;
        Ok(serde_json::json!({ "path": path, "size": bytes.len(), "saved": true, "source": sim_files::source() }))
    }).await
}

#[tauri::command]
async fn usb_file_delete(path: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        sim_files::delete(&path)?;
        Ok(serde_json::json!({ "path": path, "deleted": true, "source": sim_files::source() }))
    }).await
}

#[tauri::command]
async fn usb_file_delete_directory(path: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        sim_files::delete_directory_tree(&path)?;
        Ok(serde_json::json!({ "path": path, "deleted": true, "source": sim_files::source() }))
    }).await
}

#[tauri::command]
async fn usb_file_mkdir(path: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        sim_files::mkdir(&path)?;
        Ok(serde_json::json!({ "path": path, "created": true, "source": sim_files::source() }))
    }).await
}

#[tauri::command]
async fn usb_file_transfer(source: String, destination: String, move_source: bool) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        sim_files::transfer(&source, &destination, move_source)?;
        Ok(serde_json::json!({ "source": source, "destination": destination, "moved": move_source }))
    }).await
}

static USB_DOWNLOAD_LOCK: Mutex<()> = Mutex::new(());

fn download_usb_file(path: &str, directory: &str) -> Result<(std::path::PathBuf, u64, u32), String> {
    let _download_guard = USB_DOWNLOAD_LOCK.lock().map_err(|_| "下载锁已损坏")?;
    let name = path.rsplit('/').next().ok_or("文件名无效")?;
    if name.is_empty() || name == "." || name == ".." || name.contains('\\') {
        return Err("文件名无效".into());
    }

    let home = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE"))
        .map_err(|_| "无法确定当前用户主目录")?;
    let requested = directory.strip_prefix("~/")
        .map(|tail| std::path::PathBuf::from(&home).join(tail))
        .unwrap_or_else(|| std::path::PathBuf::from(&directory));
    if !requested.is_absolute() || !requested.starts_with(&home) {
        return Err("下载目录必须位于当前用户主目录内".into());
    }
    if requested.components().any(|part| matches!(part, std::path::Component::ParentDir)) {
        return Err("下载目录不能包含上级路径".into());
    }
    std::fs::create_dir_all(&requested).map_err(|e| format!("创建下载目录失败: {e}"))?;
    let requested = requested.canonicalize().map_err(|e| e.to_string())?;
    let home = std::path::Path::new(&home).canonicalize().map_err(|e| e.to_string())?;
    if !requested.starts_with(home) {
        return Err("下载目录必须位于当前用户主目录内".into());
    }

    let original = std::path::Path::new(name);
    let stem = original.file_stem().and_then(|value| value.to_str()).unwrap_or(name);
    let extension = original.extension().and_then(|value| value.to_str());
    let mut target = requested.join(name);
    for number in 1..=1000 {
        if !target.exists() { break; }
        let candidate = match extension {
            Some(ext) => format!("{stem} ({number}).{ext}"),
            None => format!("{stem} ({number})"),
        };
        target = requested.join(candidate);
    }
    if target.exists() { return Err("下载目录中已有过多同名文件".into()); }

    let partial = requested.join(format!(".{}.usbpart", target.file_name().unwrap().to_string_lossy()));
    let (size, checksum) = match sim_files::download_to_fingerprint(path, &partial) {
        Ok(result) => result,
        Err(error) => {
            let _ = std::fs::remove_file(&partial);
            return Err(error);
        }
    };
    if let Err(error) = std::fs::rename(&partial, &target) {
        let _ = std::fs::remove_file(&partial);
        return Err(format!("保存下载文件失败: {error}"));
    }
    Ok((target, size, checksum))
}

#[tauri::command]
async fn usb_file_download(path: String, directory: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let (target, size, _) = download_usb_file(&path, &directory)?;
        Ok(serde_json::json!({ "path": path, "localPath": target.to_string_lossy(), "size": size }))
    }).await
}

#[tauri::command]
async fn usb_file_open_editor(window: tauri::WebviewWindow, path: String, directory: String, language: Option<DialogLanguage>)
    -> Result<Option<usb_file_editor::EditorSessionInfo>, String> {
    usb_file_editor::open(window, path, directory, language.unwrap_or_default()).await
}

#[tauri::command]
async fn usb_file_open_builtin(path: String) -> Result<usb_file_editor::BuiltInDocument, String> {
    run_blocking(move || usb_file_editor::open_builtin(&path)).await
}

#[tauri::command]
async fn usb_file_save_builtin(path: String, content: String, expected_size: u64, expected_checksum: u32)
    -> Result<usb_file_editor::BuiltInSaveResult, String> {
    run_blocking(move || usb_file_editor::save_builtin(&path, content, expected_size, expected_checksum)).await
}

#[tauri::command]
async fn usb_file_edit_sessions() -> Result<Vec<usb_file_editor::EditorSessionInfo>, String> {
    run_blocking(usb_file_editor::sessions).await
}

#[tauri::command]
async fn usb_file_save_editor(id: String) -> Result<usb_file_editor::EditorSaveResult, String> {
    run_blocking(move || usb_file_editor::save(&id)).await
}

#[tauri::command]
async fn usb_file_finish_editor(id: String) -> Result<(), String> {
    usb_file_editor::finish(&id)
}

#[tauri::command]
async fn usb_file_upload_local(
    window: tauri::WebviewWindow,
    directory: String,
    previous_path: Option<String>,
    language: Option<DialogLanguage>,
) -> Result<Option<usb_file_picker::UsbUploadSelection>, String> {
    usb_file_picker::pick_and_upload(window, directory, previous_path, language.unwrap_or_default()).await
}

#[tauri::command]
async fn usb_file_upload_folder(
    window: tauri::WebviewWindow,
    directory: String,
    previous_path: Option<String>,
    language: Option<DialogLanguage>,
) -> Result<Option<usb_file_picker::UsbFolderUploadSelection>, String> {
    usb_file_picker::pick_and_upload_folder(window, directory, previous_path, language.unwrap_or_default()).await
}

const FIRMWARE_MIN_SIZE: usize = 64 * 1024;
const FIRMWARE_MAX_SIZE: usize = 64 * 1024 * 1024;

#[tauri::command]
async fn select_firmware_file(window: tauri::WebviewWindow, previous_path: Option<String>, language: Option<DialogLanguage>) -> Result<Option<firmware_picker::FirmwareSelection>, String> {
    #[cfg(target_os = "linux")]
    { firmware_picker::pick_firmware(window, previous_path, language.unwrap_or_default()).await }
    #[cfg(not(target_os = "linux"))]
    { let _ = (window, previous_path); Err("此平台暂不支持原生固件选择框".into()) }
}

#[tauri::command]
async fn firmware_stage_file(app: tauri::AppHandle, path: String) -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let selected = firmware_picker::inspect_firmware(std::path::Path::new(&path))?;
        if selected.size < FIRMWARE_MIN_SIZE as u64 || selected.size > FIRMWARE_MAX_SIZE as u64 {
            return Err("firmware size must be between 64 KiB and 64 MiB".into());
        }
        let bytes = std::fs::read(&selected.path).map_err(|e| format!("无法读取固件文件: {e}"))?;
        stage_firmware_bytes(&app, selected.name, bytes)
    }).await
}

#[tauri::command]
async fn firmware_stage(
    app: tauri::AppHandle,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<serde_json::Value, String> {
    run_blocking(move || stage_firmware_bytes(&app, file_name, bytes)).await
}

fn stage_firmware_bytes(app: &tauri::AppHandle, file_name: String, bytes: Vec<u8>) -> Result<serde_json::Value, String> {
    firmware_update::stage(&|stage, completed, total| {
        let _ = app.emit("firmware-progress", serde_json::json!({"stage":stage,"completed":completed,"total":total}));
    }, file_name, bytes)
}

#[tauri::command]
async fn firmware_info() -> Result<serde_json::Value, String> {
    run_blocking(firmware_update::info).await
}

#[tauri::command]
async fn firmware_rollback() -> Result<serde_json::Value,String> {
    run_blocking(firmware_update::rollback).await
}

#[tauri::command]
async fn firmware_reboot(token: u32) -> Result<(), String> {
    run_blocking(move || firmware_update::reboot(token)).await
}

#[tauri::command]
async fn firmware_apply(app: tauri::AppHandle, expected_size: u64, expected_crc32: u32) -> Result<serde_json::Value, String> {
    run_blocking(move || firmware_update::apply(&|stage, completed, total| {
        let _ = app.emit("firmware-progress", serde_json::json!({"stage":stage,"completed":completed,"total":total}));
    }, expected_size, expected_crc32)).await
}

#[tauri::command]
fn simulator_transport_get() -> String {
    transport::mode().as_str().to_string()
}

#[tauri::command]
fn upper_simulator_status(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    mcp_phase_one::simulator_status(&app)
}

#[tauri::command]
fn upper_connection_snapshot() -> serde_json::Value {
    flight_test::connection_snapshot()
}

#[tauri::command]
fn simulator_network_target_get() -> Option<String> {
    transport::network_host().map(|host| host.to_string())
}

#[tauri::command]
async fn px4_router_read() -> Result<px4_router::Snapshot,String> { run_blocking(px4_router::read).await }
#[tauri::command]
async fn px4_router_sync_idle_usb(ports: Vec<u8>) -> Result<(), String> {
    run_blocking(move || px4_router::sync_idle_usb(ports)).await
}
#[tauri::command]
async fn px4_router_apply(config:px4_router::Config, expected:px4_router::Config, simulator:String) -> Result<px4_router::Snapshot,String> {
    run_blocking(move || px4_router::apply(config,expected,&simulator)).await
}
#[tauri::command]
async fn px4_router_control(action:String,simulator:String) -> Result<px4_router::Snapshot,String> {
    run_blocking(move || px4_router::control(&action,&simulator)).await
}

#[tauri::command]
fn simulator_transport_set(mode: String) -> Result<String, String> {
    transport::set_mode(&mode)?;
    Ok(transport::mode().as_str().to_string())
}

#[tauri::command]
async fn telemetry_record_start(app: tauri::AppHandle, directory: Option<String>) -> Result<telemetry_recorder::Status, String> {
    let directory = match directory.filter(|path| !path.trim().is_empty()) {
        Some(path) => std::path::PathBuf::from(path),
        None => app.path().document_dir().map_err(|e| e.to_string())?.join("JSBSim").join("Telemetry"),
    };
    run_blocking(move || telemetry_recorder::global().start(&directory)).await
}
#[tauri::command]
async fn telemetry_record_stop() -> Result<telemetry_recorder::Status, String> {
    run_blocking(|| Ok(telemetry_recorder::global().stop())).await
}
#[tauri::command]
fn telemetry_record_status() -> telemetry_recorder::Status { telemetry_recorder::global().status() }

#[tauri::command]
async fn plotjuggler_start(app: tauri::AppHandle) -> Result<plotjuggler::Status, String> {
    let directory = app.path().app_data_dir().map_err(|e| e.to_string())?.join("plotjuggler");
    run_blocking(move || plotjuggler::global().start(&directory)).await
}
#[tauri::command]
fn plotjuggler_status() -> plotjuggler::Status { plotjuggler::global().status() }
#[tauri::command]
fn plotjuggler_set_rate(rate_hz: u16) -> Result<plotjuggler::Status, String> {
    plotjuggler::global().set_rate(rate_hz)
}

#[tauri::command]
async fn serial_assistant_list_ports() -> Result<Vec<serial_assistant::PortInfo>, String> {
    run_blocking(serial_assistant::list_ports).await
}

#[tauri::command]
async fn serial_assistant_open(config: serial_assistant::PortConfig, on_event: tauri::ipc::Channel<serial_assistant::SerialEvent>)
    -> Result<serial_assistant::SessionInfo, String> {
    run_blocking(move || serial_assistant::global().open(config, on_event)).await
}

#[tauri::command]
async fn serial_assistant_close(session_id: u64) -> Result<(), String> {
    run_blocking(move || serial_assistant::global().close(session_id)).await
}

#[tauri::command]
async fn serial_assistant_network_open(config: serial_assistant::NetworkConfig, on_event: tauri::ipc::Channel<serial_assistant::SerialEvent>)
    -> Result<serial_assistant::SessionInfo, String> {
    run_blocking(move || serial_assistant::global().open_network(config, on_event)).await
}

#[tauri::command]
async fn serial_assistant_write(session_id: u64, bytes: Vec<u8>) -> Result<usize, String> {
    run_blocking(move || serial_assistant::global().write(session_id, bytes)).await
}

#[tauri::command]
async fn serial_assistant_record_start(session_id: u64, path: String) -> Result<(), String> {
    run_blocking(move || serial_assistant::global().start_record(session_id, path)).await
}

#[tauri::command]
async fn serial_assistant_record_stop(session_id: u64) -> Result<(), String> {
    run_blocking(move || serial_assistant::global().stop_record(session_id)).await
}

#[tauri::command]
async fn serial_assistant_set_dtr(session_id: u64, value: bool) -> Result<(), String> {
    run_blocking(move || serial_assistant::global().set_dtr(session_id, value)).await
}

#[tauri::command]
async fn serial_assistant_set_rts(session_id: u64, value: bool) -> Result<(), String> {
    run_blocking(move || serial_assistant::global().set_rts(session_id, value)).await
}

#[tauri::command]
async fn serial_assistant_pick_capture(window: tauri::WebviewWindow, save: bool, language: Option<DialogLanguage>) -> Result<Option<String>, String> {
    #[cfg(target_os = "linux")]
    { serial_assistant::pick_path(window, save, language.unwrap_or_default()).await }
    #[cfg(not(target_os = "linux"))]
    { let _ = (window, save); Err("此平台暂不支持记录文件选择".into()) }
}

#[tauri::command]
async fn serial_assistant_replay(path: String, on_event: tauri::ipc::Channel<serial_assistant::SerialEvent>) -> Result<usize, String> {
    run_blocking(move || serial_assistant::replay(path, on_event)).await
}

#[tauri::command]
async fn serial_assistant_export(window: tauri::WebviewWindow, kind: String, bytes: Vec<u8>, language: Option<DialogLanguage>) -> Result<Option<String>, String> {
    #[cfg(target_os = "linux")]
    { serial_assistant::export(window, kind, bytes, language.unwrap_or_default()).await }
    #[cfg(not(target_os = "linux"))]
    { let _ = (window, kind, bytes); Err("此平台暂不支持原生导出文件选择".into()) }
}

#[tauri::command]
fn present_px4_toolbox(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("The PX4 toolbox must be activated from the main window".into());
    }
    let toolbox = window
        .get_webview_window("px4-toolbox")
        .ok_or("PX4 toolbox window is unavailable")?;

    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::GtkWindowExt;

        // GTK presents a minimized window in one operation. Tao can skip a
        // separate focus request while the window manager is still restoring it.
        toolbox.gtk_window().map_err(|error| error.to_string())?.present();
    }
    #[cfg(not(target_os = "linux"))]
    {
        toolbox.show().map_err(|error| error.to_string())?;
        toolbox.unminimize().map_err(|error| error.to_string())?;
        toolbox.set_focus().map_err(|error| error.to_string())?;
    }
    Ok(())
}

// ── Main ────────────────────────────────────────────────────────────────────

fn main() {
    // Exercise the embedded WebView/React bundle without starting any real
    // transport, controller, simulator, MCP endpoint or saved user session.
    #[cfg(target_os = "linux")]
    if std::env::var_os("JVE_UPDATE_PROBE").is_some() {
        let mut context = tauri::generate_context!();
        for window in &mut context.config_mut().app.windows { window.visible = false; }
        tauri::Builder::default()
            .invoke_handler(tauri::generate_handler![desktop_update::desktop_update_info])
            .run(context)
            .expect("update preflight");
        return;
    }
    if std::env::args().any(|argument| argument == "--usb-self-test") {
        match usb_file::ping().and_then(|identity| {
            let entries = usb_file::list("romfs/jsbsim/aircraft")?;
            if !entries.iter().any(|entry| entry.directory && entry.name == "c172x") {
                return Err("ROMFS aircraft listing does not contain c172x".into());
            }
            let simulation_state = usb_file::simulation_self_test()?;
            Ok((identity, entries.len(), simulation_state))
        }) {
            Ok((identity, entry_count, simulation_state)) => {
                println!("USB bulk self-test PASS: {identity}; jsbsim entries={entry_count}; simulation={simulation_state}");
                return;
            }
            Err(error) => {
                eprintln!("USB bulk self-test FAIL: {error}");
                std::process::exit(1);
            }
        }
    }

    #[cfg(target_os = "linux")]
    use gtk::{gio, prelude::*};

    // A separate launcher lets an F450 exercise coexist with a board session.
    let sitl_only = std::env::args().any(|arg| arg == "--workshop=f450")
        && std::env::args().any(|arg| arg == "--sitl-only");
    let w6_scene = std::env::args().any(|arg| arg == "--scene=w6");
    let isolated = sitl_only || w6_scene;
    #[cfg(target_os = "linux")]
    let desktop_activation = {
        // Register before Tauri creates a window or opens the telemetry socket.
        let application = gio::Application::new(
            Some(if w6_scene {
                "com.jsbsim.visual_editor.W6Launcher"
            } else if sitl_only {
                "com.jsbsim.visual_editor.F450Launcher"
            } else {
                "com.jsbsim.visual_editor.Launcher"
            }),
            gio::ApplicationFlags::HANDLES_OPEN,
        );
        match application.register(gio::Cancellable::NONE) {
            Ok(()) if application.is_remote() => {
                if let Some(path) = jve::startup_path() {
                    application.open(&[gio::File::for_path(path)], "");
                } else {
                    application.activate();
                }
                return;
            }
            Ok(()) => Some(application),
            Err(error) => {
                eprintln!("Desktop activation unavailable: {error}");
                None
            }
        }
    };

    let mut context = tauri::generate_context!();
    let workshop = std::env::args().find_map(|arg| match arg.as_str() {
        "--workshop" => Some("index.html?workspace=workshop"),
        "--workshop=w6" => Some("index.html?workspace=workshop&assembly=w6"),
        "--scene=w6" => Some("index.html?workspace=scene&simulation=w6"),
        "--scene" => Some("index.html?workspace=scene"),
        "--workshop=f450" => Some("index.html?workspace=workshop&assembly=f450"),
        "--workshop=voliro_t" | "--workshop=volir-t" => Some("index.html?workspace=workshop&assembly=voliro_t"),
        _ => None,
    });
    if let Some(url) = workshop {
        if let Some(main) = context.config_mut().app.windows.iter_mut().find(|w| w.label == "main") {
            main.url = tauri::WebviewUrl::App(url.into());
            if w6_scene {
                main.title = "W6 PX4 · JSBSim Visual Editor".into();
            }
        }
    }
    let builder = tauri::Builder::default();
    #[cfg(target_os = "linux")]
    let builder = builder.plugin(file_dialog::plugin());
    builder
        .manage(urdf_files::Documents::default())
        .manage(OpenProjects::default())
        .manage(jve::Projects::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(move |app| {
            if let Ok(mut requested) = app.state::<jve::Projects>().requested.lock() {
                *requested = jve::startup_path();
            }
            let receiver = if isolated { None } else { local_sim::initialize(app.handle()) };
            let cbf_relay_config = if isolated || local_sim::active() { None } else {
                app.path().app_config_dir().ok().map(|directory| directory.join("cbf-pose-relay.json"))
            };
            let sim_client = if let Some(socket) = receiver {
                sim_client::SimClient::with_receiver(socket.local_addr()?.port(), None, Some(socket))
            } else {
                sim_client::SimClient::new(if isolated || local_sim::active() { 0 } else { 5801 }, cbf_relay_config.as_deref())
            };
            if !isolated {
                if let Err(error) = mcp::start(app.handle().clone()) {
                    eprintln!("MCP bridge unavailable: {error}");
                }
            }
            let app_handle = app.handle().clone();

            // Spawn telemetry broadcast task
            std::thread::spawn(move || {
                let rt = tokio::runtime::Runtime::new().unwrap();
                rt.block_on(async move {
                    let mut interval = tokio::time::interval(
                        std::time::Duration::from_millis(33),
                    );
                    let mut last_status: Option<bool> = None;
                    let mut instance_ticks: u8 = 0;
                    loop {
                        interval.tick().await;
                        let client = {
                            let state = app_handle.state::<AppState>();
                            let guard = state.sim_client.lock().unwrap();
                            guard.clone()
                        };
                        if client.is_connected() {
                            if let Some(data) = client.latest() {
                                let _ = app_handle.emit("telemetry", data);
                            }
                        }
                        let _ = app_handle.emit("scene-frames", scene_telemetry::snapshots());
                        instance_ticks = (instance_ticks + 1) % 8;
                        if instance_ticks == 0 {
                            let _ = app_handle.emit("sim-instances", client.instance_summaries());
                        }
                        let connected = client.is_connected();
                        if last_status != Some(connected) {
                            last_status = Some(connected);
                            let _ = app_handle.emit(
                                "sim-status",
                                serde_json::json!({ "connected": connected }),
                            );
                        }
                    }
                });
            });

            app.manage(AppState {
                sim_client: Mutex::new(sim_client),
                file_index: Mutex::new(None),
                jsbsim: Mutex::new(jsbsim_process::JsbsimManager::new()),
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            desktop_update::desktop_update_info,
            desktop_update::desktop_update,
            workshop::publish_workshop_model,
            workshop::open_workshop_slot,
            f450_live::f450_start,
            f450_live::f450_status,
            f450_live::f450_stop,
            f450_live::f450_recording,
            w6_live::w6_run,
            urdf_files::urdf_open,
            urdf_files::urdf_save,
            urdf_files::urdf_release,
            urdf_files::urdf_dirty,
            urdf_files::urdf_simulate,
            urdf_sitl::urdf_sitl_start,
            urdf_sitl::urdf_sitl_stop,
            present_px4_toolbox,
            voice::voice_config_get,
            voice::voice_config_save,
            voice::voice_probe,
            voice::voice_record_start,
            voice::voice_record_cancel,
            voice::voice_transcribe,
            voice::voice_interpret,
            voice::voice_cancel,
            voice::voice_synthesize,
            local_sim::local_sim_get,
            local_sim::local_sim_save,
            mcp::mcp_bridge_status,
            mcp::mcp_claim_request,
            mcp::mcp_complete_request,
            mcp::mcp_read_scene,
            select_model_import,
            generate_xml,
            parse_xml,
            get_jsbsim_files,
            generate_subfile,
            parse_subfile,
            jve::jve_requested,
            jve::jve_save,
            jve::jve_collect,
            jve::runtime::jve_run,
            save_project,
            pick_project,
            get_project_path,
            load_project,
            list_projects,
            generate_aircraft,
            get_aircraft_library,
            user_model::open_user_model,
            user_model::missing_user_model_files,
            user_model::delete_user_model,
            user_model::save_user_model,
            get_aircraft_type,
            load_aircraft,
            open_checked_editor_model,
            cancel_aircraft_load,
            send_control,
            get_sim_status,
            sim_list_instances,
            sim_instance_snapshot,
            sim_runtime_snapshot,
            sim_runtime_apply,
            sim_monitor_subscribe,
            sim_monitor_snapshot,
            sim_instance_fields,
            sim_instance_control,
            sim_sync_time,
            parse_dataflow,
            telemetry_record_start,
            telemetry_record_stop,
            telemetry_record_status,
            plotjuggler_start,
            plotjuggler_status,
            plotjuggler_set_rate,
            plotjuggler_open_log,
            plotjuggler_pick_log,
            plotjuggler_list_downloaded_logs,
            sim_start,
            sim_stop,
            nsh_execute,
            sim_console_read,
            sim_network_read,
            sim_network_set,
            sim_status,
            sim_pause,
            sim_resume,
            sim_restart,
            sim_list_tests,
            sim_list_models,
            ftp_download_model,
            ftp_download_xml,
            ftp_get_simulator_version,
            ftp_list_systems,
            ftp_list_xml_parent,
            ftp_list_engines,
            ftp_list_dsdl,
            ftp_list_logs,
            ftp_log_info,
            ftp_download_log,
            ftp_delete_log,
            ftp_download_dsdl,
            model_versions_models,
            model_versions_list,
            model_versions_catalog,
            model_versions_capture,
            model_versions_note,
            model_versions_preview,
            model_versions_restore,
            model_parameter_sets_read,
            model_parameter_sets_save,
            ftp_upload_file,
            scene_upload_collision,
            scene_library_status,
            scene_library_lookup,
            scene_library_install,
            scene_library_select,
            ftp_upload_model_assets,
            check_model_assets,
            ftp_download_script,
            ftp_upload_model,
            ftp_download_sim_config,
            ftp_upload_sim_config,
            read_instance_supply,
            write_instance_supply,
            model_editor_layout_read,
            model_editor_layout_save,
            usb_file_status,
            usb_file_ping,
            usb_file_storage,
            usb_file_list,
            usb_file_list_with_modified,
            usb_file_read,
            usb_file_write,
            usb_file_delete,
            usb_file_delete_directory,
            usb_file_mkdir,
            usb_file_transfer,
            usb_file_download,
            usb_file_open_editor,
            usb_file_open_builtin,
            usb_file_save_builtin,
            usb_file_edit_sessions,
            usb_file_save_editor,
            usb_file_finish_editor,
            usb_file_upload_local,
            usb_file_upload_folder,
            scene_import_directory,
            select_firmware_file,
            firmware_stage_file,
            firmware_stage,
            firmware_apply,
            firmware_info,
            firmware_rollback,
            firmware_reboot,
            px4_firmware::px4_firmware_ports,
            px4_firmware::px4_firmware_status,
            px4_firmware::px4_firmware_reserve_for_test,
            px4_firmware::px4_firmware_pick,
            px4_firmware::px4_firmware_remote,
            px4_firmware::px4_firmware_start,
            px4_firmware::px4_firmware_cancel,
            px4_firmware::px4_firmware_library,
            px4_firmware::px4_firmware_select,
            simulator_transport_get,
            simulator_network_target_get,
            upper_simulator_status,
            upper_connection_snapshot,
            px4_router_read,
            px4_router_sync_idle_usb,
            px4_router_apply,
            px4_router_control,
            simulator_transport_set,
            tool_transport::tool_transport_open,
            tool_transport::tool_transport_write,
            tool_transport::tool_transport_close,
            tool_transport::tool_transport_pin_peer,
            tool_transport::tool_simulator_nsh_target,
            flight_test::flight_test_validate,
            flight_test::flight_test_f210_ground_hold,
            flight_test::flight_test_start,
            flight_test::flight_test_status,
            flight_test::flight_test_rc_source_status,
            flight_test::flight_test_rc_source_select,
            flight_test::flight_test_stop,
            flight_test::flight_test_report,
            flight_test::report::flight_test_report_list,
            flight_test::report::flight_test_report_retry,
            flight_test::report::flight_test_report_open,
            px4_files::px4_log_begin,
            px4_files::px4_log_begin_managed,
            px4_files::px4_log_transfer_error,
            px4_files::px4_log_transfer_received,
            px4_files::px4_log_write,
            px4_log_relay::px4_log_relay,
            px4_log_relay::px4_log_backups,
            px4_log_relay::px4_log_copy_backup,
            px4_log_relay::px4_log_usb_list,
            px4_log_relay::px4_log_relay_progress,
            px4_files::px4_log_finish,
            px4_files::px4_log_cancel,
            px4_sitl::px4_sitl_inspect,
            px4_sitl::px4_sitl_pick,
            px4_sitl::px4_sitl_preview,
            px4_sitl::px4_sitl_start,
            px4_sitl::px4_sitl_status,
            px4_sitl::px4_sitl_stop,
            px4_files::px4_log_pick,
            px4_files::px4_log_inspect,
            model_identification::identify_flight_model,
            model_identification::identify_flight_inertia,
            model_identification::identify_flight_ground_effect,
            model_identification::save_flight_model_identification,
            px4_files::px4_parameters_save,
            px4_files::px4_metadata_decode,
            px4_files::px4_metadata_fetch,
            px4_files::px4_metadata_pick,
            serial_assistant_list_ports,
            serial_assistant_open,
            serial_assistant_network_open,
            serial_assistant_close,
            serial_assistant_write,
            serial_assistant_record_start,
            serial_assistant_record_stop,
            serial_assistant_set_dtr,
            serial_assistant_set_rts,
            serial_assistant_pick_capture,
            serial_assistant_replay,
            serial_assistant_export,
        ])
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                px4_firmware::release_test_reservation(window.label());
            }
            // A hidden toolbox must not keep the process and HIL session alive
            // after the user closes the main application window.
            if window.label() == "main"
                && matches!(event, tauri::WindowEvent::CloseRequested { .. })
            {
                if window.state::<urdf_files::Documents>().dirty.load(std::sync::atomic::Ordering::Relaxed) {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event { api.prevent_close(); }
                    let _ = window.emit("urdf-close-request", ());
                    return;
                }
                if px4_firmware::busy() {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event { api.prevent_close(); }
                    if let Some(toolbox) = window.app_handle().get_webview_window("px4-toolbox") { let _ = toolbox.show(); let _ = toolbox.set_focus(); }
                    return;
                }
                window.app_handle().exit(0);
            }
        })
        .build(context)
        .expect("error while building tauri application")
        .run(move |app, event| {
            #[cfg(target_os = "linux")]
            if matches!(event, tauri::RunEvent::Ready) {
                if let (Some(activation), Some(window)) =
                    (&desktop_activation, app.get_webview_window("main"))
                {
                    if let Ok(gtk_window) = window.gtk_window() {
                        let present = gtk_window.clone();
                        activation.connect_activate(move |_| present.present());
                        activation.connect_open(move |_, files, _| {
                            gtk_window.present();
                            let Some(path) = files.first().and_then(|f| f.path()) else { return };
                            if path.extension() != Some("jve".as_ref()) { return; }
                            if let Ok(mut request) = window.state::<jve::Projects>().requested.lock() {
                                *request=Some(path);
                            }
                            let _ = window.emit("jve-open-requested", ());
                        });
                    }
                }
            }
            if let tauri::RunEvent::ExitRequested { api, .. } = &event {
                if px4_firmware::busy() {
                    api.prevent_exit();
                    if let Some(toolbox) = app.get_webview_window("px4-toolbox") { let _ = toolbox.show(); let _ = toolbox.set_focus(); }
                }
            }
            if matches!(event, tauri::RunEvent::Exit) {
                f450_live::shutdown();
                urdf_sitl::shutdown();
                mcp::shutdown();
                let _ = flight_test::stop(None);
                flight_test::wait_for_shutdown();
                flight_test::report::wait_for_writes();
                voice::shutdown();
                let _ = px4_sitl::global().stop();
                local_sim::shutdown();
                telemetry_recorder::global().stop();
                serial_assistant::global().shutdown();
            }
        });
}
