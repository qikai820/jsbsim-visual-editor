//! Own the PC runtime and its file services for the lifetime of the desktop.
use serde::{Deserialize, Serialize};
use std::{collections::VecDeque, fs, io::{BufRead, BufReader, Read}, net::{Ipv4Addr, TcpListener, UdpSocket}, path::{Path, PathBuf}, process::{Child, Command, Stdio}, sync::{Arc, Mutex, OnceLock}, time::{Duration, Instant}};
use tauri::Manager;

pub use crate::sim_backend::{CONTROL_PORT, FTP_PORT, NSH_PORT};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub enabled: bool,
    #[serde(default)]
    pub bundled: bool,
    pub project_directory: String,
    pub build_directory: String,
    pub hil_host: String,
    pub hil_port: u16,
}
impl Default for Config {
    fn default() -> Self {
        let project = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../jsbsim_realtime");
        let project = project.canonicalize().unwrap_or(project);
        Self { enabled: false, bundled: true, project_directory: project.to_string_lossy().into(), build_directory: project.join("build/x86_64").to_string_lossy().into(), hil_host: "127.0.0.1".into(), hil_port: 14561 }
    }
}

impl Config {
    fn validate(&self) -> Result<(), String> {
        if !self.enabled { return Ok(()); }
        if !cfg!(all(target_os = "linux", target_arch = "x86_64")) { return Err("电脑端模型目前支持 x86-64 Linux".into()); }
        if self.bundled { return Ok(()); }
        if self.hil_host.parse::<Ipv4Addr>().is_err() || self.hil_port == 0 { return Err("HIL 目标需要有效 IPv4 和非零端口".into()); }
        if self.hil_host == "127.0.0.1" && [14560, 5801, 5803, CONTROL_PORT].contains(&self.hil_port) { return Err("同机 HIL 接收端口与模型/上位机端口冲突，建议使用 14561".into()); }
        for (root, relative) in [(&self.project_directory, "boards/pc/x86_64/services/supervisor.py"), (&self.project_directory, "data/aviation/aircraft"), (&self.build_directory, "bin/jsbsim_realtime")] {
            if !Path::new(root).is_absolute() || !Path::new(root).join(relative).exists() { return Err(format!("找不到 {root}/{relative}；请先编译 boards/pc/x86_64/pc.sh build，并填写绝对路径")); }
        }
        #[cfg(unix)] {
            use std::os::unix::fs::PermissionsExt;
            let binary = Path::new(&self.build_directory).join("bin/jsbsim_realtime");
            if fs::metadata(binary).map_err(|e| e.to_string())?.permissions().mode() & 0o111 == 0 { return Err("本机仿真程序没有执行权限".into()); }
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    config: Config, active_config: Option<Config>, active: bool, restart_required: bool, running: bool, ready: bool,
    pid: Option<u32>, exit_code: Option<i32>, error: Option<String>, logs: Vec<String>,
    default_model: Option<String>, default_script: Option<String>,
    builtin: Option<crate::builtin_sim::Status>, px4_running: Option<bool>,
}
#[derive(Default)]
struct Process { child: Option<Child>, exit_code: Option<i32>, error: Option<String>, files_ready: bool, native_ready: bool, hil_interfaces: bool, logs: VecDeque<String> }
static ACTIVE: OnceLock<Config> = OnceLock::new();
static REQUESTED: OnceLock<Config> = OnceLock::new();
static BUNDLED: OnceLock<crate::builtin_sim::Prepared> = OnceLock::new();
static TELEMETRY_PORT: OnceLock<u16> = OnceLock::new();
static USER_MODELS: OnceLock<PathBuf> = OnceLock::new();
static PROCESS: OnceLock<Arc<Mutex<Process>>> = OnceLock::new();
static CONFIG_LOCK: Mutex<()> = Mutex::new(());
fn process() -> &'static Arc<Mutex<Process>> { PROCESS.get_or_init(|| Arc::new(Mutex::new(Process::default()))) }
pub fn active() -> bool { crate::sim_backend::active() }
/// Read-only identity for joint tests; never exposes package paths or credentials.
pub fn mcp_status() -> serde_json::Value {
    match snapshot(REQUESTED.get().cloned().unwrap_or_default()) {
        Ok(s) => {
            let px4 = crate::px4_sitl::global().status();
            let matched = px4.as_ref().ok().is_some_and(|px4| s.active_config.as_ref()
                .is_some_and(|config| px4.matches_local_hil(&config.hil_host, config.hil_port)));
            serde_json::json!({"active":s.active,"bundled":BUNDLED.get().is_some(),"ready":s.ready,
                "serviceRunning":s.running,"px4Running":px4.as_ref().ok().map(|p|p.running),
                "localPx4Matched":matched,"error":s.error})
        },
        Err(error) => serde_json::json!({"active":active(),"bundled":false,"ready":false,"error":error}),
    }
}


fn read_config(path: &Path) -> Result<Config, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("电脑端仿真配置读取失败：{e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound =>
            Ok(Config { enabled: path.ends_with("local-simulator-beta.json"), ..Config::default() }),
        Err(e) => Err(e.to_string()),
    }
}
fn config_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    // Keep the beta's first local session separate from a configured hardware session.
    let file = if std::env::var_os("JVE_BETA_PRESET").is_some() {
        "local-simulator-beta.json"
    } else {
        "local-simulator.json"
    };
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join(file))
}
fn write_config(path: &Path, config: &Config) -> Result<(), String> {
    let _guard = CONFIG_LOCK.lock().map_err(|e| e.to_string())?;
    config.validate()?;
    fs::create_dir_all(path.parent().ok_or("无效配置路径")?).map_err(|e| e.to_string())?;
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, serde_json::to_vec_pretty(config).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::rename(temporary, path).map_err(|e| e.to_string())
}

/// Only a numeric subset of each model's PX4 profile is copied into SITL.
#[derive(Debug, PartialEq, Clone)]
struct Autopilot {
    model: String,
    airframe: u32,
    parameters: String,
}

fn model_profile(bundle: &crate::builtin_sim::Prepared, model: &str) -> Result<Option<Autopilot>, String> {
    if model.is_empty() || model.len() > 63 || model.starts_with('.') || model.contains("..")
        || !model.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b)) {
        return Err("无效的本地模型名称".into());
    }
    if model == "F450_PX4" {
        return Ok(Some(Autopilot { model: model.into(), airframe: 3010, parameters: String::new() }));
    }
    let file = bundle.work.join("runtime/jsbsim/aircraft").join(model).join("px4.params.json");
    let bytes = match fs::read(file) {
        Ok(bytes) => bytes,
        // On first launch the supervisor may still be copying the model library.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && model == bundle.model =>
            fs::read(bundle.project.join("data/aviation/aircraft").join(model).join("px4.params.json"))
                .map_err(|e| format!("内置 PX4 默认参数缺失 {e}"))?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    let doc: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| format!("PX4 参数文件错误 {e}"))?;
    let Some(default) = doc["defaultId"].as_str() else { return Ok(None) };
    let Some(values) = doc["profiles"].as_array().and_then(|list| list.iter()
        .find(|p| p["id"] == default)).and_then(|p| p["parameters"].as_array()) else { return Ok(None) };
    let Some(id) = values.iter().find(|p| p["name"] == "SYS_AUTOSTART")
        .and_then(|p| p["value"].as_f64()).filter(|id| id.fract() == 0. && (1.0..=999999.0).contains(id))
        else { return Ok(None) };
    let prefix = format!("{}_", id as u32);
    let frames = bundle.px4.join("etc/init.d-posix/airframes");
    if !fs::read_dir(frames).map_err(|e| e.to_string())?.flatten().any(|entry| {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        name.starts_with(&prefix) && !name.contains('.') && entry.path().is_file()
    }) { return Ok(None) }
    let mut parameters = String::new();
    for item in values {
        let (Some(name), Some(value)) = (item["name"].as_str(), item["value"].as_f64()) else { continue };
        if !["CA_", "PWM_MAIN_FUNC", "MC_", "MPC_"].iter().any(|p| name.starts_with(p))
            || name.len() > 16 || !name.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
            || !value.is_finite() { continue; }
        parameters.push_str(&format!("param set {name} {value}\n"));
    }
    Ok(Some(Autopilot { model: model.into(), airframe: id as u32, parameters }))
}

static AUTOPILOT: Mutex<Option<(Autopilot, u32)>> = Mutex::new(None);
static START: Mutex<()> = Mutex::new(());

pub(crate) fn launch_guard() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    START.try_lock().map_err(|_| "已有本机模型正在启动，请等待完成".to_string())
}

fn stop_builtin() {
    let mut owned = AUTOPILOT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, pid)) = owned.take() {
        let manager = crate::px4_sitl::global();
        if manager.status().ok().and_then(|s| s.owned_pid()) == Some(pid) {
            let _ = manager.stop();
        }
    }
}

pub(crate) fn prepare_model(name: &str) -> Result<(), String> {
    prepare_hil(name, None)
}

pub(crate) fn validate_hil(network: Option<&crate::sim_client::InstanceNetwork>) -> Result<Option<String>, String> {
    let route = network.map(|n| n.local_route()).transpose()?;
    if route.is_some() && !process().lock().map_err(|e| e.to_string())?.hil_interfaces {
        return Err("本机引擎未就绪或缺少实例接口支持，请更新 jsbsim_realtime".into());
    }
    Ok(route)
}

pub(crate) fn restart_owned_controller() -> Result<(), String> {
    let model = AUTOPILOT.lock().map_err(|e|e.to_string())?.as_ref().map(|(profile,_)| profile.model.clone());
    if let Some(name) = model { prepare_model(&name)?; }
    Ok(())
}

pub(crate) fn prepare_hil(name: &str, network: Option<&crate::sim_client::InstanceNetwork>) -> Result<(), String> {
    let route = validate_hil(network)?;
    let model = name.rsplit('/').next().unwrap_or(name).trim_end_matches(".xml");
    let Some(bundle) = BUNDLED.get() else {
        if let Some(link) = route {
            process().lock().map_err(|e|e.to_string())?.logs.push_back(format!("[PC] {model} {link}"));
        }
        return Ok(());
    };
    let profile = if route.is_some() { None } else { model_profile(bundle, model)? };
    let manager = crate::px4_sitl::global();
    let mut owned = AUTOPILOT.lock().map_err(|e| e.to_string())?;
    let status = manager.status()?;
    if let Some((_, pid)) = owned.as_ref() {
        if status.owned_pid() == Some(*pid) {
            // A reload resets JSBSim time even for the same model. PX4's
            // lockstep scheduler and IMU must start from that same epoch.
            manager.stop()?;
        } else if status.running {
            return Err("软件飞控已由其他会话管理，未切换内置机架".into());
        }
        *owned = None;
    } else if status.running {
        return Err("已有软件飞控运行，未切换内置机架".into());
    }
    let message = if let Some(link) = route {
        format!("[PC] {model} {link}，内置 PX4 已停用")
    } else if let Some(profile) = profile {
        let data = bundle.work.join("px4-sitl").join(model);
        let state = crate::px4_sitl::start_builtin(&bundle.px4, &data, &bundle.libraries,
            profile.airframe, &profile.parameters)?;
        let pid = state.owned_pid().ok_or("内置软件飞控启动失败")?;
        let message = format!("[PC] {model} PX4 SITL SYS_AUTOSTART={}", profile.airframe);
        *owned = Some((profile, pid));
        message
    } else {
        format!("[PC] {model} 没有匹配的内置 PX4 机架，仅运行模型。")
    };
    drop(owned);
    let mut p = process().lock().map_err(|e| e.to_string())?;
    p.logs.push_back(message);
    Ok(())
}

fn command(config: &Config) -> Result<Command, String> {
    // Use the existing standard-library service directly: no low-port helper,
    // shell interpretation, second editor window, or build on application startup.
    let bundle = if config.bundled { Some(BUNDLED.get().ok_or("内置仿真组件尚未准备")?) } else { None };
    let mut command = Command::new(bundle.map(|b| b.python.as_os_str()).unwrap_or(std::ffi::OsStr::new("python3")));
    if let Some(b) = bundle {
        command.arg("-S").env("PYTHONHOME", &b.python_home).env("PYTHONNOUSERSITE", "1")
            .env("PYTHONDONTWRITEBYTECODE", "1").env_remove("PYTHONPATH")
            .env("LD_LIBRARY_PATH", &b.libraries);
    } else if std::env::var_os("APPIMAGE").is_some() || std::env::var_os("APPDIR").is_some() {
        // AppRun points Python at AppDir/usr, which has no system stdlib.
        // The external supervisor uses the host interpreter and its own modules.
        command.env_remove("PYTHONHOME").env_remove("PYTHONPATH");
    }
    command.env("JSBSIM_PC_DESKTOP", if config.bundled { "bundled" } else { "custom" })
        .env("PYTHONDONTWRITEBYTECODE", "1");
    if let Some(models) = USER_MODELS.get() {
        command.env("JSBSIM_PC_USER_MODELS", models);
    }
    let binary = bundle.map(|b| b.native.clone()).unwrap_or_else(|| Path::new(&config.build_directory).join("bin/jsbsim_realtime"));
    command.arg("-u").arg(Path::new(&config.project_directory).join("boards/pc/x86_64/services/supervisor.py"))
        .arg("--managed").arg("--binary").arg(binary)
        .arg("--source").arg(Path::new(&config.project_directory).join("data/aviation"))
        .arg("--build").arg(&config.build_directory).arg("--")
        .args(["--bind", "127.0.0.1", "--hil-host", &config.hil_host, "--hil-port", &config.hil_port.to_string()])
        .env("JSBSIM_PC_SERVICE_BIND", "127.0.0.1").env("JSBSIM_PC_FTP_PORT", FTP_PORT.to_string())
        .env("JSBSIM_PC_NSH_PORT", NSH_PORT.to_string()).env("JSBSIM_PC_CONTROL_PORT", CONTROL_PORT.to_string())
        .env("JSBSIM_PC_TELEMETRY_PORT", TELEMETRY_PORT.get().unwrap_or(&5801).to_string()).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(b) = bundle { command.args(["--script", &b.script, "--model", &b.model]); }
    #[cfg(unix)] { use std::os::unix::process::CommandExt; command.process_group(0); }
    Ok(command)
}
fn read_output(reader: impl Read + Send + 'static, stream: &'static str) {
    let shared = Arc::clone(process());
    std::thread::spawn(move || {
        for line in BufReader::new(reader).lines() {
            let Ok(line) = line else { break };
            let mut p = shared.lock().unwrap_or_else(|e| e.into_inner());
            if stream == "stdout" {
                p.files_ready |= line.starts_with("[PC files] FTP ");
                if line.starts_with("[PC] ready: upper-computer UDP ") {
                    p.native_ready = true;
                    p.hil_interfaces = line.split_whitespace().any(|field| field == "hil_interfaces=1");
                }
            }
            p.logs.push_back(format!("[{stream}] {}", line.chars().take(4096).collect::<String>()));
            while p.logs.len() > 200 { p.logs.pop_front(); }
        }
    });
}
fn start(config: &Config) -> Result<(), String> {
    config.validate()?;
    // Fail clearly before starting anything. Actual binds still handle races.
    let _udp = UdpSocket::bind((Ipv4Addr::LOCALHOST, CONTROL_PORT)).map_err(|e| format!("本机仿真 UDP {CONTROL_PORT} 不可用：{e}"))?;
    let _ftp = TcpListener::bind((Ipv4Addr::LOCALHOST, FTP_PORT)).map_err(|e| format!("本机模型服务 TCP {FTP_PORT} 不可用：{e}"))?;
    let _nsh = TcpListener::bind((Ipv4Addr::LOCALHOST, NSH_PORT)).map_err(|e| format!("本机文件服务 TCP {NSH_PORT} 不可用：{e}"))?;
    drop((_udp, _ftp, _nsh));
    spawn(config)
}
fn spawn(config: &Config) -> Result<(), String> {
    let mut child = command(config)?.spawn().map_err(|e| format!("无法启动电脑端仿真：{e}"))?;
    if let Some(reader) = child.stdout.take() { read_output(reader, "stdout"); }
    if let Some(reader) = child.stderr.take() { read_output(reader, "stderr"); }
    process().lock().map_err(|e| e.to_string())?.child = Some(child);
    Ok(())
}
pub fn initialize(app: &tauri::AppHandle) -> Option<UdpSocket> {
    let mut receiver = None;
    let config = config_path(app).and_then(|p| read_config(&p));
    match config {
        Ok(config) => {
            crate::sim_backend::initialize(config.enabled);
            let _ = REQUESTED.set(config.clone());
            let mut effective = config.clone();
            let launch = (|| {
                if config.enabled && config.bundled {
                    let resource = app.path().resource_dir().map_err(|e|e.to_string())?;
                    let data = app.path().app_data_dir().map_err(|e|e.to_string())?;
                    let prepared = crate::builtin_sim::prepare(&crate::builtin_sim::locate(&resource), &data)?;
                    effective.project_directory = prepared.project.to_string_lossy().into();
                    effective.build_directory = prepared.work.to_string_lossy().into();
                    effective.hil_host = "127.0.0.1".into(); effective.hil_port = 14561;
                    BUNDLED.set(prepared).map_err(|_|"内置仿真已经初始化".to_string())?;
                }
                let _ = ACTIVE.set(effective.clone());
                if config.enabled {
                    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
                    let _ = USER_MODELS.set(data.join("user-models-v1"));
                    // Reserve the return address before starting any child. A separate
                    // board session may already be using the default desktop port.
                    let socket = UdpSocket::bind((Ipv4Addr::LOCALHOST, 5801))
                        .or_else(|_| UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))).map_err(|e| e.to_string())?;
                    let _ = TELEMETRY_PORT.set(socket.local_addr().map_err(|e| e.to_string())?.port());
                    receiver = Some(socket);
                    start(&effective)?;
                    if let Some(b) = BUNDLED.get() {
                        if let Err(error) = prepare_model(&b.model) {
                            shutdown(); return Err(format!("内置软件飞控启动失败：{error}"));
                        }
                    }
                }
                Ok::<_,String>(())
            })();
            if let Err(error)=launch { process().lock().unwrap_or_else(|e|e.into_inner()).error=Some(error); }
        }
        Err(error) => { process().lock().unwrap_or_else(|e| e.into_inner()).error = Some(error); }
    }
    receiver
}
fn snapshot(config: Config) -> Result<Snapshot, String> {
    let mut p = process().lock().map_err(|e| e.to_string())?;
    if let Some(child) = &mut p.child {
        if let Some(exit) = child.try_wait().map_err(|e| e.to_string())? {
            #[cfg(unix)] unsafe { libc::kill(-(child.id() as i32), libc::SIGTERM); }
            p.exit_code = exit.code(); p.child = None;
            if BUNDLED.get().is_some() { stop_builtin(); }
            p.error = Some(format!("电脑端仿真服务已退出（{exit}），请查看运行日志"));
        }
    }
    let px4_running = if let Some((_, pid)) = AUTOPILOT.lock().map_err(|e| e.to_string())?.as_ref() {
        Some(crate::px4_sitl::global().status()?.owned_pid() == Some(*pid))
    } else { None };
    let error = p.error.clone().or_else(|| (p.child.is_some() && px4_running == Some(false))
        .then(|| "内置软件飞控已停止，请查看软件飞控运行日志".into()));
    Ok(Snapshot { default_model: BUNDLED.get().map(|b| b.model.clone()),
        default_script: BUNDLED.get().map(|b| b.script.clone()), active_config: ACTIVE.get().filter(|c| c.enabled).cloned(), restart_required: REQUESTED.get().is_some_and(|c| c != &config), config, active: active(), running: p.child.is_some(), ready: p.child.is_some() && p.files_ready && p.native_ready && px4_running != Some(false),
        pid: p.child.as_ref().map(Child::id), exit_code: p.exit_code, error, logs: p.logs.iter().cloned().collect(), builtin: None, px4_running })
}
pub fn shutdown() {
    if BUNDLED.get().is_some() { stop_builtin(); }
    let Some(mut child) = process().lock().unwrap_or_else(|e| e.into_inner()).child.take() else { return };
    #[cfg(unix)] unsafe { libc::kill(-(child.id() as i32), libc::SIGTERM); }
    #[cfg(not(unix))] { let _ = child.kill(); }
    let deadline = Instant::now() + Duration::from_secs(35);
    while Instant::now() < deadline {
        if child.try_wait().ok().flatten().is_some() { return; }
        std::thread::sleep(Duration::from_millis(50));
    }
    #[cfg(unix)] unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL); }
    let _ = child.kill(); let _ = child.wait();
}

#[tauri::command]
pub async fn local_sim_get(app: tauri::AppHandle) -> Result<Snapshot, String> {
    super::run_blocking(move || {
        let mut state=snapshot(read_config(&config_path(&app)?)?)?;
        state.builtin=Some(crate::builtin_sim::status(&crate::builtin_sim::locate(&app.path().resource_dir().map_err(|e|e.to_string())?)));
        Ok(state)
    }).await
}
#[tauri::command]
pub async fn local_sim_save(app: tauri::AppHandle, config: Config) -> Result<Snapshot, String> {
    super::run_blocking(move || {
        let builtin=crate::builtin_sim::status(&crate::builtin_sim::locate(&app.path().resource_dir().map_err(|e|e.to_string())?));
        if config.enabled && config.bundled && !builtin.available { return Err(builtin.error.unwrap_or("内置仿真不可用".into())); }
        write_config(&config_path(&app)?, &config)?;
        let mut state=snapshot(config)?;state.builtin=Some(builtin);Ok(state)
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    // Run separately, because this exercises the real session-wide controller.
    #[test]
    #[ignore = "requires a packaged Linux runtime and free simulation ports"]
    fn packaged_f210_local_session() {
        let data = tempfile::tempdir_in("/tmp").unwrap();
        let payload = std::env::var_os("JSBSIM_TEST_PAYLOAD").map(PathBuf::from)
            .unwrap_or_else(||Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/builtin-simulation"));
        println!("F210 simulation payload {}",payload.display());
        let b = crate::builtin_sim::prepare(&payload, data.path()).unwrap();
        let cfg = Config { enabled: true, bundled: true,
            project_directory: b.project.display().to_string(),
            build_directory: b.work.display().to_string(), ..Config::default() };
        // A clean installation must be able to start F210 without a desktop snapshot.
        USER_MODELS.set(data.path().join("user-models-v1")).unwrap();
        assert!(BUNDLED.set(b.clone()).is_ok());
        crate::sim_backend::initialize(true);
        ACTIVE.set(cfg.clone()).unwrap();
        let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = rx.local_addr().unwrap().port();
        let mut cmd = command(&cfg).unwrap();
        cmd.env("JSBSIM_PC_TELEMETRY_PORT", port.to_string()).env("JSBSIM_DEBUG","0");
        let interfaces = std::env::var("JSBSIM_TEST_INTERFACES").as_deref() == Ok("1");
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests");
        let tty = data.path().join("test-tty");
        if interfaces {
            let shim = data.path().join("pty.so");
            assert!(Command::new("cc").args(["-fPIC", "-shared", "-o"]).arg(&shim)
                .arg(fixtures.join("local-hil-pty.c")).arg("-ldl").status().unwrap().success());
            cmd.env("LD_PRELOAD", shim).env("F210_TEST_PTY", &tty);
        }
        // Isolate telemetry from a desktop already listening on 5801.
        let target = (Ipv4Addr::LOCALHOST, CONTROL_PORT);
        for n in [CONTROL_PORT,14560,14561,18573] { UdpSocket::bind((Ipv4Addr::LOCALHOST,n)).unwrap(); }
        if interfaces {
            for n in [14553,17460,17461,17462] { UdpSocket::bind((Ipv4Addr::LOCALHOST,n)).unwrap(); }
        }
        for n in [FTP_PORT, NSH_PORT] { TcpListener::bind((Ipv4Addr::LOCALHOST,n)).unwrap(); }
        let mut child = cmd.spawn().unwrap();
        read_output(child.stdout.take().unwrap(), "stdout");
        read_output(child.stderr.take().unwrap(), "stderr");
        process().lock().unwrap().child = Some(child);
        struct Stop;
        impl Drop for Stop {
            fn drop(&mut self) {
                shutdown();
                std::thread::sleep(Duration::from_millis(100));
                for line in &process().lock().unwrap().logs { println!("{line}"); }
            }
        }
        let _stop = Stop;
        assert_eq!(b.model, "F210");
        let profile = model_profile(&b, &b.model).unwrap().unwrap();
        assert_eq!(profile.airframe, b.airframe);
        assert!(!profile.parameters.is_empty());
        assert_eq!(model_profile(&b, "F450_PX4").unwrap().unwrap().airframe, 3010);
        prepare_model(&b.model).unwrap();
        let deadline = Instant::now()+Duration::from_secs(12);
        loop {
            let s = snapshot(cfg.clone()).unwrap();
            if s.ready { break; }
            assert!(s.error.is_none() && Instant::now()<deadline, "{:?} {:?}", s.error, s.logs);
            std::thread::sleep(Duration::from_millis(50));
        }
        let library = workshop_library().unwrap();
        let source = library.join("aircraft/F210/F210.xml");
        let before = fs::read(&source).unwrap();
        assert!(library.join("aircraft/F210/mid360.csv").is_file());
        rx.send_to(b"VCMD\x02",target).unwrap();
        rx.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        let mut buf = [0; 2048];
        loop {
            let (n, from) = rx.recv_from(&mut buf).unwrap();
            if from.port()!=CONTROL_PORT { continue; }
            let msg:serde_json::Value = serde_json::from_slice(&buf[..n]).unwrap();
            if msg["kind"]=="control_ack" && msg["state"]=="stopped" { break; }
        }
        drop(rx);
        let probe = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/local-mid360.py");
        for scene in [false, true] {
            if scene && std::env::var_os("JSBSIM_TEST_SCENE").is_none() { continue; }
            prepare_model("F210").unwrap();
            let mut runner = Command::new(&b.python);
            if !scene { runner.env_remove("JSBSIM_TEST_SCENE"); }
            let result = runner.args(["-S","-B"]).arg(&probe)
                .arg(b.native.parent().unwrap().parent().unwrap().join("sensor_viewer"))
                .arg(port.to_string()).arg(CONTROL_PORT.to_string())
                .env("PYTHONHOME", &b.python_home).env_remove("PYTHONPATH").env("LD_LIBRARY_PATH", &b.libraries)
                .status().unwrap();
            assert!(result.success());
            let details = serde_json::to_value(crate::px4_sitl::global().status().unwrap()).unwrap();
            for line in details["logs"].as_array().unwrap() {
                let text = line["text"].as_str().unwrap_or("");
                if text.contains("ERROR") { println!("PX4 diagnostic {text}"); }
                assert!(!text.contains("timestamp error"), "{text}");
            }
        }
        let state = crate::px4_sitl::global().status().unwrap();
        let details = serde_json::to_value(&state).unwrap();
        println!("PX4 running={} airframe={}", state.running, details["config"]["airframe"]);
        if let Some(lines) = details["logs"].as_array() {
            for line in lines.iter().rev().take(8) { println!("PX4 {}", line["text"]); }
        }
        assert!(state.running);
        if interfaces {
            let routes = [
                ("UDP", Some(serde_json::json!({
                    "input":{"ip":"127.0.0.1","port":"17460"},
                    "sensor":{"ip":"127.0.0.1","port":"17461"},
                    "gps":{"ip":"127.0.0.1","port":"17462"}
                }))),
                ("USB", Some(serde_json::json!({"usbPort":31}))),
                ("missing", Some(serde_json::json!({"usbPort":30}))),
                ("SITL", None),
            ];
            for (index,(mode,config)) in routes.into_iter().enumerate() {
                let route = config.map(|v|serde_json::from_value(v).unwrap());
                let request = 8101 + index as u32;
                let packet = match &route {
                    Some(n) => crate::sim_client::desktop_load_packet("F210",None,n,request).unwrap(),
                    None => [b"VCMD\x05F210\0XD".as_slice(), &request.to_le_bytes()].concat(),
                };
                prepare_hil("F210", route.as_ref()).unwrap();
                let px4 = crate::px4_sitl::global().status().unwrap();
                assert_eq!(px4.running, mode=="SITL");
                if px4.running { assert_eq!(serde_json::to_value(px4).unwrap()["config"]["airframe"], 4001); }
                let result = Command::new("python3").arg("-B").arg(fixtures.join("local-hil.py"))
                    .arg(mode).arg(packet.iter().map(|b|format!("{b:02x}")).collect::<String>())
                    .arg(port.to_string()).arg(CONTROL_PORT.to_string()).arg(&tty)
                    .arg(b.native.parent().unwrap().parent().unwrap().join("sensor_viewer"))
                    .status().unwrap();
                assert!(result.success(), "{mode} failed");
            }
        }
        assert_eq!(before, fs::read(&source).unwrap());
    }

    #[test]
    fn configuration_defaults_and_disabled_paths() {
        let c = Config::default(); assert!(!c.enabled); assert_eq!(c.hil_port, 14561); assert!(c.validate().is_ok());
        let mut invalid = c; invalid.enabled = true; invalid.bundled = false; invalid.hil_host = "127.0.0.1;touch /tmp/invalid".into(); assert!(invalid.validate().is_err());
    }
    #[test]
    fn saves_atomically_and_rejects_invalid_enabled_settings() {
        let dir = std::env::temp_dir().join(format!("local-sim-settings-{}", std::process::id()));
        let path = dir.join("settings.json"); let config = Config::default();
        let beta = dir.join("local-simulator-beta.json");
        assert!(read_config(&beta).unwrap().enabled);
        write_config(&beta, &config).unwrap();
        assert!(!read_config(&beta).unwrap().enabled);
        assert_eq!(read_config(&path).unwrap(), config);
        write_config(&path, &config).unwrap(); assert_eq!(read_config(&path).unwrap(), config);
        let mut invalid = config.clone(); invalid.enabled = true; invalid.bundled = false; invalid.build_directory = "/missing/local-sim".into();
        assert!(write_config(&path, &invalid).is_err()); assert_eq!(read_config(&path).unwrap(), config);
        fs::write(&path, b"{").unwrap(); assert!(read_config(&path).is_err()); fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn launch_is_waiting_for_model_and_uses_unprivileged_loopback_services() {
        let mut config = Config::default(); config.bundled = false; let cmd = command(&config).unwrap();
        let args: Vec<_> = cmd.get_args().map(|s| s.to_string_lossy().into_owned()).collect();
        assert!(args.contains(&"--managed".into())); assert!(!args.contains(&"--model".into())); assert!(!args.contains(&"--script".into()));
        assert!(cmd.get_envs().any(|(k,v)| k == "JSBSIM_PC_FTP_PORT" && v == Some(std::ffi::OsStr::new("2121"))));
    }
    #[test]
    #[cfg(target_os = "linux")]
    fn owns_service_process_and_cleans_descendants_without_network() {
        let dir = std::env::temp_dir().join(format!("local-sim-process-{}", std::process::id()));
        let services = dir.join("boards/pc/x86_64/services"); fs::create_dir_all(&services).unwrap();
        fs::write(services.join("supervisor.py"), r#"import os, signal, subprocess, sys
child = subprocess.Popen(['sleep', '120'])
def stop(signum, frame):
    child.terminate()
signal.signal(signal.SIGTERM, stop)
print('[PC files] FTP ready', flush=True)
print('[PC] ready: upper-computer UDP ready', flush=True)
print('descendant=' + str(child.pid), flush=True)
child.wait()
"#).unwrap();
        let mut config = Config::default(); config.bundled = false; config.project_directory = dir.to_string_lossy().into();
        spawn(&config).unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        let descendant = loop {
            let state = snapshot(config.clone()).unwrap();
            if state.ready {
                if let Some(pid) = state.logs.iter().find_map(|l| l.strip_prefix("[stdout] descendant=").and_then(|s| s.parse::<i32>().ok())) { break pid; }
            }
            assert!(Instant::now() < deadline, "{:?}", state.logs); std::thread::sleep(Duration::from_millis(10));
        };
        shutdown(); assert!(!snapshot(config).unwrap().running);
        assert!(!Path::new(&format!("/proc/{descendant}")).exists());
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn legacy_configuration_stays_custom_and_builtin_keeps_custom_values() {
        let legacy = r#"{"enabled":true,"projectDirectory":"/custom/source","buildDirectory":"/custom/build","hilHost":"192.168.3.123","hilPort":15561}"#;
        let mut config:Config=serde_json::from_str(legacy).unwrap();
        assert!(!config.bundled,"legacy settings must retain custom behavior");
        let dirs=(config.project_directory.clone(),config.build_directory.clone(),config.hil_host.clone(),config.hil_port);
        config.bundled=true;
        assert!(config.validate().is_ok(),"bundled preset does not need the old custom directories");
        let encoded=serde_json::to_vec(&config).unwrap();
        let restored:Config=serde_json::from_slice(&encoded).unwrap();
        assert_eq!((restored.project_directory,restored.build_directory,restored.hil_host,restored.hil_port),dirs);
        config.bundled=false;assert!(config.validate().is_err(),"custom mode must validate its own paths");
        assert!(Config::default().bundled,"new configurations offer the built-in preset");
    }

}

/// Only publish into the supervisor's editable runtime copy, never the source tree.
pub(crate) fn workshop_library() -> Option<PathBuf> {
    let cfg = ACTIVE.get().filter(|c| c.enabled)?;
    let root = Path::new(&cfg.build_directory).join("runtime/jsbsim");
    (root.join(".pc-library.json").is_file() && !root.is_symlink()).then_some(root)
}
