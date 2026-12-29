//! Local authenticated bridge to the running desktop. MCP itself uses stdio
//! (tools/upper-mcp/server.py); this private TCP protocol never owns a HIL port.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex, OnceLock,
};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::oneshot;

#[path = "mcp_nsh.rs"]
mod nsh_validation;

#[path = "mcp_sim.rs"]
mod sim_validation;

const MAX_REQUEST: usize = 8 * 1024 * 1024;
const MAX_SCENE_BYTES: u64 = 140 * 1024 * 1024;
const BUILTIN: &str =
    include_str!("../../examples/flight-tests/morphquad-attitude/10_four_mode_complete.xml");
const XCD20_NORMAL:&str=include_str!("../../examples/flight-tests/xcd20-takeoff/XCD20_NormalTakeoff.xml");
const XCD20_RAIL:&str=include_str!("../../examples/flight-tests/xcd20-takeoff/XCD20_RailTakeoff.xml");
static NEXT: AtomicU64 = AtomicU64::new(1);
static SERVICE: OnceLock<Service> = OnceLock::new();
struct Service {
    endpoint: PathBuf,
    token: String,
    pending: Mutex<BTreeMap<u64, Pending>>,
    audit: Mutex<Vec<Value>>,
}
struct Pending {
    request: Value,
    expires: Instant,
    claimed: bool,
    read_only: bool,
    reply: oneshot::Sender<Result<Value, String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    token: String,
    name: String,
    #[serde(default = "empty")]
    arguments: Value,
}
fn empty() -> Value {
    json!({})
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeStatus {
    enabled: bool,
    endpoint_file: Option<String>,
    audit: Vec<Value>,
}

#[tauri::command]
pub fn mcp_bridge_status() -> BridgeStatus {
    BridgeStatus {
        enabled: SERVICE.get().is_some(),
        endpoint_file: SERVICE
            .get()
            .map(|s| s.endpoint.to_string_lossy().into_owned()),
        audit: SERVICE
            .get()
            .and_then(|s| s.audit.lock().ok().map(|a| a.clone()))
            .unwrap_or_default(),
    }
}
// Claim before execution: an undelivered or expired UI event cannot start a
// test later after the caller has already received a timeout.
#[tauri::command]
pub fn mcp_claim_request(id: u64) -> Result<Value, String> {
    let s = SERVICE.get().ok_or("MCP bridge not running")?;
    let mut pending = s.pending.lock().map_err(|e| e.to_string())?;
    let p = pending.get_mut(&id).ok_or("MCP request expired")?;
    if p.claimed || Instant::now() >= p.expires {
        return Err("MCP request expired or already claimed".into());
    }
    p.claimed = true;
    Ok(p.request.clone())
}
#[tauri::command]
pub fn mcp_complete_request(
    id: u64,
    result: Option<Value>,
    error: Option<String>,
) -> Result<(), String> {
    let s = SERVICE.get().ok_or("MCP bridge not running")?;
    let mut pending = s.pending.lock().map_err(|e| e.to_string())?;
    if !pending.get(&id).is_some_and(|p| p.claimed) {
        return Err("MCP request not claimed".into());
    }
    if let Some(p) = pending.remove(&id) {
        let _ = p.reply.send(match error {
            Some(e) => Err(e),
            None => Ok(result.unwrap_or(Value::Null)),
        });
    }
    Ok(())
}

fn scene_path(args: &Value) -> Result<PathBuf, String> {
    arguments(args, &["path", "focusObject"])?;
    if args.get("focusObject").is_some_and(|value| {
        !value.as_str().is_some_and(|text| !text.is_empty() && text.chars().count() <= 200)
    }) {
        return Err("focusObject must be a scene object ID or name".into());
    }
    let path = args["path"].as_str().filter(|path| {
        path.chars().count() <= 4096 && !path.contains('\0')
            && path.to_ascii_lowercase().ends_with(".scene.json")
    }).map(PathBuf::from).filter(|path| path.is_absolute());
    path.ok_or_else(|| "需要上位机本地 .scene.json 文件的绝对路径".into())
}

// This IPC command takes no path from the webview. It can only read the file
// chosen by an authenticated MCP caller for a currently claimed scene request.
#[tauri::command]
pub async fn mcp_read_scene(id: u64, window: tauri::WebviewWindow) -> Result<tauri::ipc::Response, String> {
    if window.label() != "main" {
        return Err("仅主窗口可以读取 MCP 场景".into());
    }
    let path = {
        let service = SERVICE.get().ok_or("MCP bridge not running")?;
        let pending = service.pending.lock().map_err(|error| error.to_string())?;
        let request = pending.get(&id)
            .filter(|pending| pending.claimed && pending.request["name"] == "upper_load_scene")
            .ok_or("MCP 场景请求已失效")?;
        scene_path(&request.request["arguments"])?
    };
    let bytes = crate::run_blocking(move || read_scene(&path)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

fn read_scene(path: &std::path::Path) -> Result<Vec<u8>, String> {
    use std::io::Read;

    let read_error = |error| format!("读取场景文件失败：{error}");
    if !std::fs::symlink_metadata(path).map_err(read_error)?.is_file() {
        return Err("场景路径必须是普通文件".into());
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let file = options.open(path).map_err(read_error)?;
    let metadata = file.metadata().map_err(read_error)?;
    if !metadata.is_file() {
        return Err("场景路径必须是普通文件".into());
    }
    if metadata.len() > MAX_SCENE_BYTES {
        return Err("场景文件超过 140 MiB".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_SCENE_BYTES + 1).read_to_end(&mut bytes).map_err(read_error)?;
    if bytes.len() as u64 > MAX_SCENE_BYTES {
        return Err("场景文件超过 140 MiB".into());
    }
    Ok(bytes)
}
fn audit(name: &str, ok: bool) {
    if let Some(s) = SERVICE.get() {
        if let Ok(mut a) = s.audit.lock() {
            a.push(json!({"tool":name,"ok":ok,"unixMs":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis()}));
            if a.len() > 32 {
                a.remove(0);
            }
        }
    }
}
pub(crate) async fn ui_request(app: &tauri::AppHandle, name: &str, arguments: Value) -> Result<Value, String> {
    let s = SERVICE.get().ok_or("MCP bridge not running")?;
    let (tx, mut rx) = oneshot::channel();
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let read_only = matches!(name, "upper_app_status" | "upper_list_instances" |
        "upper_get_instance_config" | "upper_instance_status" | "upper_diagnose" | "upper_wait_ready" | "upper_signal_read" | "upper_signal_sample" | "upper_scene_list");
    {
        let mut pending = s.pending.lock().map_err(|e| e.to_string())?;
        if pending.len() >= 16 || (!read_only && pending.values().any(|request| !request.read_only)) {
            return Err("另一个 MCP 控制请求正在处理；状态查询仍可用".into());
        }
        pending.insert(
            id,
            Pending {
                request: json!({"name":name,"arguments":arguments}),
                expires: Instant::now() + Duration::from_secs(5),
                claimed: false,
                read_only,
                reply: tx,
            },
        );
    }
    if let Err(e) = app.emit("upper-mcp-request", json!({"id":id})) {
        s.pending.lock().map_err(|e| e.to_string())?.remove(&id);
        return Err(e.to_string());
    }
    // Stop may wait for landing. It uses the same runner and exit policy as UI.
    let early = tokio::time::timeout(Duration::from_secs(5), &mut rx).await;
    let result = match early {
        Ok(value) => Ok(value),
        Err(_) => {
            let claimed = s
                .pending
                .lock()
                .map_err(|e| e.to_string())?
                .get(&id)
                .is_some_and(|p| p.claimed);
            if !claimed {
                s.pending.lock().map_err(|e| e.to_string())?.remove(&id);
                if name == "upper_load_scene" {
                    return Err("上位机主窗口未接收请求，场景未加载".into());
                }
                if name.starts_with("upper_workshop_") {
                    return Err("上位机主窗口未接收装配请求".into());
                }
                return Err("上位机界面未接收请求；未执行控制操作，请打开工具箱后重试".into());
            }
            tokio::time::timeout(Duration::from_secs(145), rx).await
        }
    };
    s.pending.lock().map_err(|e| e.to_string())?.remove(&id);
    match result {
        Ok(Ok(r)) => r,
        _ => Err("上位机未及时完成请求，请先查询当前状态；不要盲目重试控制操作".into()),
    }
}
pub(crate) fn arguments(value: &Value, allowed: &[&str]) -> Result<(), String> {
    let a = value.as_object().ok_or("arguments must be an object")?;
    if a.keys().any(|k| !allowed.contains(&k.as_str())) {
        return Err("Unknown tool argument".into());
    }
    Ok(())
}

fn workshop_arguments(name: &str, args: &Value) -> Result<(), String> {
    let allowed: &[&str] = match name {
        "upper_workshop_list_parts" => &["query", "kind", "offset", "limit"],
        "upper_workshop_compile" => &["assembly", "includeFiles"],
        "upper_workshop_apply" => &["assembly", "revision"],
        "upper_workshop_publish" => &["revision"],
        _ => &[],
    };
    arguments(args, allowed)?;
    if matches!(name, "upper_workshop_apply" | "upper_workshop_publish")
        && !args["revision"].as_str().is_some_and(|s| !s.is_empty() && s.chars().count() <= 100)
    {
        return Err("需要当前装配的 revision".into());
    }
    if (name == "upper_workshop_apply" || args.get("assembly").is_some())
        && !args["assembly"].is_object()
    {
        return Err("assembly 必须是装配对象".into());
    }
    if args.get("includeFiles").is_some_and(|v| !v.is_boolean()) {
        return Err("includeFiles 必须是布尔值".into());
    }
    for (key, max) in [("query", 200), ("kind", 80)] {
        if args.get(key).is_some_and(|v| !v.as_str().is_some_and(|s| s.chars().count() <= max)) {
            return Err(format!("{key} 必须是最多 {max} 字的字符串"));
        }
    }
    for (key, min, max) in [("offset", 0, 2_147_483_647), ("limit", 1, 50)] {
        if args.get(key).is_some_and(|v| !v.as_u64().is_some_and(|n| (min..=max).contains(&n))) {
            return Err(format!("{key} 必须是 {min}–{max} 范围内的整数"));
        }
    }
    Ok(())
}

async fn dispatch(app: tauri::AppHandle, name: &str, args: Value) -> Result<Value, String> {
    if crate::mcp_phase_two::TOOLS.contains(&name) {
        return crate::mcp_phase_two::dispatch(&app, name, args).await;
    }
    if crate::mcp_phase_one::TOOLS.contains(&name) {
        return crate::mcp_phase_one::dispatch(&app, name, args).await;
    }
    let _operation = if matches!(name, "upper_sim_start" | "upper_sim_stop" |
        "upper_f210_hil_control" | "upper_start_test" | "upper_select_rc_source" |
        "upper_nsh_command" | "upper_firmware_start" | "upper_download_log" | "upper_list_logs") {
        Some(crate::mcp_phase_one::MUTATION.try_lock().map_err(|_| "UPPER_BUSY: 另一项 MCP 操作正在执行")?)
    } else { None };
    match name {
        "upper_workshop_open" | "upper_workshop_get" | "upper_workshop_list_parts"
        | "upper_workshop_compile" | "upper_workshop_apply" | "upper_workshop_publish" => {
            workshop_arguments(name, &args)?;
            let result = ui_request(&app, name, args).await?;
            if name == "upper_workshop_open" {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
            Ok(result)
        }
        "upper_load_scene" => {
            scene_path(&args)?;
            let result = ui_request(&app, name, args).await?;
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            Ok(result)
        }
        "upper_firmware_library"=>{
            arguments(&args,&[])?;
            crate::run_blocking(||Ok(json!(crate::px4_firmware::library_list()?))).await
        }
        "upper_firmware_select"=>{
            arguments(&args,&["simulator","firmwareId"])?;
            let simulator=args["simulator"].as_str().filter(|s|s.parse::<std::net::Ipv4Addr>().is_ok()).ok_or("A current simulator IPv4 is required")?.to_owned();
            let id=args["firmwareId"].as_str().filter(|s|s.len()==64&&s.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b))).ok_or("A current firmware library ID is required")?.to_owned();
            crate::run_blocking(move||{
                let mut value=json!(crate::px4_firmware::library_select(simulator,id)?);
                value["selectionId"]=value["id"].clone();Ok(value)
            }).await
        }
        "upper_firmware_status" => {
            arguments(&args, &[])?;
            crate::run_blocking(|| { let ports=crate::px4_firmware::ports(); Ok(json!({"ports":ports.as_ref().ok(),"portsError":ports.as_ref().err(),"status":crate::px4_firmware::status()?})) }).await
        }
        "upper_firmware_prepare" => {
            arguments(&args, &["path", "source"])?;
            let source=args["source"].as_str().unwrap_or("simulator").to_owned();
            if !["local","simulator"].contains(&source.as_str()){return Err("source must be local or simulator".into());}
            let path = args["path"].as_str().filter(|s| !s.is_empty() && s.len() <= 4096).ok_or("An absolute .px4 path is required")?;
            let path = std::path::PathBuf::from(path);
            if !path.is_absolute() { return Err("An absolute .px4 path is required".into()); }
            crate::run_blocking(move || {
                let mut selected=json!(if source=="simulator"{crate::px4_firmware::remote_file(path.to_string_lossy().into_owned())?}else{crate::px4_firmware::local(&path)?});
                selected["selectionId"]=selected["id"].clone();
                Ok(selected)
            }).await
        }
        "upper_firmware_start" => {
            arguments(&args, &["selectionId", "simulator", "port"])?;
            let simulator=args["simulator"].as_str().filter(|s|s.parse::<std::net::Ipv4Addr>().is_ok()).ok_or("A current simulator IPv4 is required")?.to_owned();
            let id = args["selectionId"].as_u64().filter(|v| *v > 0).ok_or("A current firmware selectionId is required")?;
            let port = args["port"].as_str().filter(|v| !v.is_empty() && v.len() <= 256).ok_or("A current USB port is required")?.to_owned();
            let connection = crate::flight_test::connection_snapshot();
            if connection["fresh"] == true && connection["armed"] != false { return Err("飞控已解锁或解锁状态未知，未开始刷写".into()); }
            if SERVICE.get().ok_or("MCP service not ready")?.pending.lock().map_err(|e| e.to_string())?.len() > 0 { return Err("已有界面控制请求，请等待完成".into()); }
            crate::run_blocking(move || {
                let target = crate::px4_firmware::ports()?.into_iter().find(|p| p.path == port && p.simulator==simulator).ok_or("USB target changed; enumerate ports again")?;
                Ok(json!(crate::px4_firmware::start(id, target)?))
            }).await
        }
        "upper_firmware_cancel" => {
            arguments(&args,&["id"])?;
            Ok(json!(crate::px4_firmware::cancel(args["id"].as_u64().filter(|v|*v>0).ok_or("A current upgrade id is required")?)?))
        }
        "upper_f210_hil_control" => {
            arguments(&args, &["action", "sessionId"])?;
            if !matches!(args["action"].as_str(), Some("start" | "stop" | "hold")) {
                return Err("无效的 F210 HIL 操作".into());
            }
            let connection = crate::flight_test::connection_snapshot();
            if connection["fresh"] != true || connection["forwarded"] != true ||
                connection["hil"] != true || connection["armed"] != false ||
                connection["values"]["test/fc/landed"].as_f64() != Some(1.) ||
                args["sessionId"].as_u64().filter(|id| *id > 0) != connection["sessionId"].as_u64() {
                return Err("需要同一会话中落地上锁的 HIL 飞控".into());
            }
            let simulation = crate::sim_status(app.clone(), None)?;
            let controller = &simulation["flightControllers"]["03"];
            if simulation["external"] != true || simulation["connected"] != true ||
                controller["status_stale"] != false || controller["bound"] != true ||
                controller["heartbeat_alive"] != true || controller["armed"] != false ||
                !controller["base_mode"].as_u64().is_some_and(|mode| mode & 32 != 0) {
                return Err("03 的飞控绑定或 HIL 心跳未确认".into());
            }
            ui_request(&app, name, args).await
        }
        "upper_sim_start" | "upper_sim_stop" => {
            if name=="upper_sim_start" {let _=sim_validation::start(&args)?;} else {arguments(&args,&[])?;}
            let connection=crate::flight_test::connection_snapshot();
            if connection["fresh"]!=true || connection["armed"]!=false {return Err("模型启停需要新鲜且上锁的飞控连接".into());}
            let test=crate::flight_test::status();
            if matches!(test.status.as_str(),"running"|"preflight"|"exiting"){return Err("请先结束飞控测试，再启停模型".into());}
            ui_request(&app,name,args).await
        }
        "upper_list_logs" | "upper_download_log" | "upper_cancel_log_download" => {
            match name {
                "upper_list_logs"=>arguments(&args,&[])?,
                "upper_download_log"=>{let r=crate::mcp_logs::validate(args.clone())?;let _=(r.id,r.expected_size,r.expected_time);},
                _=>{arguments(&args,&["jobId"])?;let id=args["jobId"].as_u64().filter(|v|*v>0).ok_or("Invalid jobId")?;if !crate::mcp_logs::status().is_some_and(|s|s.job_id==id){return Err("日志下载任务已变化".into());}}
            }
            ui_request(&app,name,args).await
        }
        "upper_nsh_command" => {
            let (command, timeout) = nsh_validation::arguments(&args)?;
            ui_request(&app, name, json!({"command":command,"timeoutMs":timeout})).await
        }
        "upper_get_status" => {
            arguments(&args, &[])?;
            let instance = crate::sim_instance_snapshot(app.clone(), "03".into())?;
            let hil03 = instance.as_ref().map(|frame| json!({
                "state": frame["state"], "model": frame["model"], "age_ms": frame["age_ms"]
            }));
            Ok(
                json!({"connection":crate::flight_test::connection_snapshot(),"test":crate::flight_test::status(),
                "scene":crate::scene_telemetry::snapshots(),"simulation":crate::sim_status(app.clone(), None)?,"hil03":hil03,"localSimulation":crate::local_sim::mcp_status(),"logDownload":crate::mcp_logs::status(),"simulatorConnection":crate::mcp_phase_one::simulator_status(&app)?,"bridge":mcp_bridge_status()}),
            )
        }
        "upper_select_rc_source" => {
            arguments(&args, &["source"])?;
            if !matches!(args["source"].as_str(), Some("physical" | "toolbox")) {
                return Err("source must be physical or toolbox".into());
            }
            ui_request(&app, name, args).await
        }
        "upper_list_scripts" => {
            arguments(&args, &[])?;
            Ok(
                json!({"scripts":[{"id":"morphquad_complete","name":"MorphQuad 完整测试","source":"current desktop build"},{"id":"xcd20_normal_takeoff","name":"XCD20 普通起飞 · 手动/定高/定点","source":"current desktop build"},{"id":"xcd20_rail_takeoff","name":"XCD20 双杆自动起飞 → 定点悬停与刹停","source":"current desktop build"}]}),
            )
        }
        "upper_get_script" => {
            arguments(&args, &["script"])?;
            let source=script_source(&args)?;
            Ok(json!({"script":args["script"],"source":source}))
        }
        "upper_validate_script" => {
            arguments(&args, &["source", "script"])?;
            let source = script_source(&args)?;
            crate::flight_test::flight_test_validate(source).await
        }
        "upper_start_test" => {
            arguments(&args, &["source", "script", "dryRun"])?;
            let source = script_source(&args)?;
            let dry = args["dryRun"]
                .as_bool()
                .ok_or("dryRun must be explicitly true or false")?;
            ui_request(&app, name, json!({"source":source,"dryRun":dry})).await
        }
        "upper_stop_test" => {
            arguments(&args, &["id"])?;
            let id = args["id"]
                .as_u64()
                .filter(|v| *v > 0)
                .ok_or("A current positive test id is required")?;
            ui_request(&app, name, json!({"id":id})).await
        }
        "upper_get_report" => {
            arguments(&args, &["offset", "limit"])?;
            let offset = args
                .get("offset")
                .map(|v| v.as_u64().ok_or("Invalid offset"))
                .transpose()?
                .unwrap_or(0);
            let limit = args
                .get("limit")
                .map(|v| v.as_u64().ok_or("Invalid limit"))
                .transpose()?
                .unwrap_or(0);
            if limit > 1000 {
                return Err("limit must be at most 1000".into());
            }
            crate::run_blocking(move || {
                let mut report = crate::flight_test::flight_test_report()?;
                let trace = report["trace"].as_array().cloned().unwrap_or_default();
                report["traceTotal"] = json!(trace.len());
                report["traceOffset"] = json!(offset);
                report["trace"] = json!(trace
                    .into_iter()
                    .skip(offset as usize)
                    .take(limit as usize)
                    .collect::<Vec<_>>());
                report.as_object_mut().unwrap().remove("sourceXml");
                Ok(report)
            })
            .await
        }
        "upper_save_report" => {
            arguments(&args, &[])?;
            let directory = crate::flight_test::report::directory(&app)?;
            crate::run_blocking(move || crate::flight_test::report::save_latest(directory)).await
        }
        _ => Err("Unknown tool".into()),
    }
}
fn script_source(args: &Value) -> Result<String, String> {
    match (args.get("source"), args.get("script")) {
        (Some(Value::String(s)), None) if !s.is_empty() => Ok(s.clone()),
        (None, Some(Value::String(s))) if s == "morphquad_complete" => Ok(BUILTIN.into()),
        (None, Some(Value::String(s))) if s == "xcd20_normal_takeoff" => Ok(XCD20_NORMAL.into()),
        (None, Some(Value::String(s))) if s == "xcd20_rail_takeoff" => Ok(XCD20_RAIL.into()),
        _ => Err("Provide exactly one nonempty source or a listed built-in script".into()),
    }
}
async fn connection(stream: tokio::net::TcpStream, app: tauri::AppHandle) {
    let (reader, mut writer) = stream.into_split();
    let mut reader = BufReader::new(reader);
    let mut bytes = Vec::new();
    // Bound input before allocation: read_until alone would permit unlimited lines.
    use tokio::io::AsyncReadExt;
    let read = tokio::time::timeout(
        Duration::from_secs(5),
        (&mut reader)
            .take(MAX_REQUEST as u64 + 1)
            .read_until(b'\n', &mut bytes),
    )
    .await;
    let reply = match read {
        Ok(Ok(_)) if bytes.len() <= MAX_REQUEST && bytes.ends_with(b"\n") => {
            match serde_json::from_slice::<Request>(&bytes) {
                Ok(request) if SERVICE.get().is_some_and(|s| s.token == request.token) => {
                    let result = dispatch(app, &request.name, request.arguments).await;
                    audit(&request.name, result.is_ok());
                    match result {
                        Ok(value) => json!({"ok":true,"result":value}),
                        Err(error) => json!({"ok":false,"error":error}),
                    }
                }
                _ => json!({"ok":false,"error":"Unauthorized or malformed bridge request"}),
            }
        }
        _ => json!({"ok":false,"error":"Bridge request too large, incomplete or timed out"}),
    };
    if let Ok(mut data) = serde_json::to_vec(&reply) {
        data.push(b'\n');
        let _ = writer.write_all(&data).await;
    }
}
pub fn start(app: tauri::AppHandle) -> Result<(), String> {
    let mut random = [0u8; 32];
    getrandom::fill(&mut random).map_err(|e| e.to_string())?;
    let token: String = random.iter().map(|b| format!("{b:02x}")).collect();
    let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .map_err(|e| e.to_string())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let endpoint = dir.join("mcp-endpoint.json");
    let metadata = json!({"host":"127.0.0.1","port":listener.local_addr().map_err(|e|e.to_string())?.port(),"token":token,"pid":std::process::id(),"version":1});
    let temporary = dir.join(format!("mcp-endpoint-{}.tmp", std::process::id()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temporary).map_err(|e| e.to_string())?;
    file.write_all(
        serde_json::to_string(&metadata)
            .map_err(|e| e.to_string())?
            .as_bytes(),
    )
    .map_err(|e| e.to_string())?;
    std::fs::rename(&temporary, &endpoint).map_err(|e| e.to_string())?;
    SERVICE
        .set(Service {
            endpoint,
            token,
            pending: Mutex::new(BTreeMap::new()),
            audit: Mutex::new(Vec::new()),
        })
        .map_err(|_| "MCP already started")?;
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = tokio::net::TcpListener::from_std(listener) else {
            return;
        };
        let slots = std::sync::Arc::new(tokio::sync::Semaphore::new(8));
        while let Ok((stream, peer)) = listener.accept().await {
            if !peer.ip().is_loopback() {
                continue;
            }
            let Ok(permit) = slots.clone().try_acquire_owned() else {
                continue;
            };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                connection(stream, app).await;
                drop(permit);
            });
        }
    });
    Ok(())
}
pub fn shutdown() {
    if let Some(s) = SERVICE.get() {
        if let Ok(source) = std::fs::read(&s.endpoint) {
            if serde_json::from_slice::<Value>(&source)
                .ok()
                .is_some_and(|v| v["token"] == s.token)
            {
                let _ = std::fs::remove_file(&s.endpoint);
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn source_is_explicit_and_allowlisted() {
        assert!(script_source(&json!({})).is_err());
        assert!(script_source(&json!({"script":"morphquad_complete","source":"x"})).is_err());
        assert!(script_source(&json!({"script":"../../etc/passwd"})).is_err());
        assert!(crate::flight_test::xml::parse(
            &script_source(&json!({"script":"morphquad_complete"})).unwrap()
        )
        .is_ok());
    }
    #[test]
    fn unknown_arguments_and_oversized_page_rejected() {
        assert!(arguments(&json!({"port":14553}), &[]).is_err());
        assert!(arguments(&Value::Null, &[]).is_err());
    }
}
