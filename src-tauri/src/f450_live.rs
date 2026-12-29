//! An isolated F450 workshop owns one short-lived PX4 SITL mission. It never
//! attaches to the editor's ordinary HIL instance or changes model bindings.
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    env, fs,
    io::{BufRead, BufReader, Write},
    net::UdpSocket,
    path::{Path, PathBuf},
    process::{ChildStdin, Command, Stdio},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

struct Run {
    id: String,
    folder: PathBuf,
    instance: u16,
    input: Option<ChildStdin>,
    state: &'static str,
    error: Option<String>,
    seq: u64,
    latest: Option<Instant>,
    frames: VecDeque<Value>,
}

impl Run {
    fn active(&self) -> bool {
        matches!(self.state, "starting" | "live" | "saving" | "stopping")
    }

    fn snapshot(&self, since: u64) -> Value {
        let count = (self.seq.saturating_sub(since) as usize).min(self.frames.len());
        let frames: Vec<_> = self.frames.iter().skip(self.frames.len() - count).collect();
        json!({"id":self.id,"state":self.state,"seq":self.seq,"frames":frames,
            "ageMs":self.latest.map(|t| t.elapsed().as_millis() as u64),
            "instance":self.instance, "error":self.error,"folder":self.folder})
    }

    fn stop(&mut self) {
        if self.active() && self.state != "saving" {
            self.state = "stopping";
            // EOF is also detected if the desktop unexpectedly exits.
            self.input.take();
        }
    }
}

fn current() -> &'static Mutex<Option<Run>> {
    static RUN: OnceLock<Mutex<Option<Run>>> = OnceLock::new();
    RUN.get_or_init(Mutex::default)
}

fn with_run<T>(id: &str, action: impl FnOnce(&mut Run) -> T) -> Result<T, String> {
    let mut guard = current().lock().map_err(|_| "试飞管理器不可用")?;
    let run = guard
        .as_mut()
        .filter(|run| run.id == id)
        .ok_or("试飞已切换，请返回车间")?;
    Ok(action(run))
}

pub(crate) fn python() -> Result<PathBuf, String> {
    let mut paths = vec![PathBuf::from("python3")];
    if let Some(home) = env::var_os("HOME") {
        let pyenv = PathBuf::from(home).join(".pyenv/versions");
        if let Ok(versions) = fs::read_dir(pyenv) {
            for v in versions.flatten() {
                let dir = v.path();
                let Some(ver) = dir.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                if !ver.starts_with("3.") || !ver.chars().all(|c| c.is_ascii_digit() || c == '.') {
                    continue;
                }
                let minor = ver.split('.').nth(1).unwrap_or_default();
                if dir
                    .join(format!("lib/python3.{minor}/site-packages/pymavlink"))
                    .is_dir()
                {
                    paths.push(dir.join("bin/python3"));
                }
            }
        }
    }
    if let Some(custom) = env::var_os("JSBSIM_F450_PYTHON") {
        paths = vec![custom.into()];
    }
    paths
        .into_iter()
        .find(|path| {
            Command::new(path)
                .args([
                    "-B",
                    "-c",
                    "import pymavlink.dialects.v20.common, pyulog, numpy",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        })
        .ok_or_else(|| {
            "找不到含 pymavlink、pyulog、numpy 的 Python 3，请设置 JSBSIM_F450_PYTHON".into()
        })
}

fn available_lock(path: &Path) -> bool {
    if !path.exists() {
        return true;
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::{
            fs::{MetadataExt, OpenOptionsExt},
            io::AsRawFd,
        };
        // The W6 PX4 build can leave an empty lock file after a clean exit.
        // Match PX4's whole-file POSIX lock check without unlinking any files.
        let Ok(file) = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)
        else {
            return false;
        };
        let Ok(meta) = file.metadata() else {
            return false;
        };
        // SAFETY: flock is a C integer-only struct. F_GETLK writes to this
        // live buffer synchronously and does not acquire or release a lock.
        unsafe {
            if !meta.is_file() || meta.uid() != libc::geteuid() || meta.nlink() != 1 {
                return false;
            }
            let mut lock: libc::flock = std::mem::zeroed();
            lock.l_type = libc::F_WRLCK as _;
            lock.l_whence = libc::SEEK_SET as _;
            libc::fcntl(file.as_raw_fd(), libc::F_GETLK, &mut lock) == 0
                && lock.l_type == libc::F_UNLCK as i16
        }
    }
    #[cfg(not(target_os = "linux"))]
    false
}

pub(crate) fn free_instance() -> Result<u16, String> {
    (10u16..=29)
        .rev()
        .find(|i| {
            let base = 26900 + 4 * i;
            available_lock(Path::new(&format!("/tmp/px4_lock-{i}")))
                && (base..base + 4).all(|port| UdpSocket::bind(("0.0.0.0", port)).is_ok())
        })
        .ok_or_else(|| "没有可用的隔离 PX4 SITL 实例和回环端口".into())
}

pub(crate) fn active() -> bool {
    current()
        .lock()
        .map_or(true, |guard| guard.as_ref().is_some_and(Run::active))
}

fn launch(base: PathBuf, assembly: String) -> Result<Value, String> {
    if !cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        return Err("F450 闭环仿真需要 Linux x86-64 桌面".into());
    }
    if assembly.len() > 16384 {
        return Err("装配数据过大".into());
    }
    let spec: Value = serde_json::from_str(&assembly).map_err(|_| "装配数据无效")?;
    let model: Value =
        serde_json::from_str(include_str!("../../client/src/workshop/f450/model.json")).unwrap();
    let case = spec["case"].as_str().ok_or("缺少挂载方案")?;
    // JS encodes e.g. 0.0 as 0. Python checks the full geometry numerically.
    if model["cases"].get(case).is_none()
        || !matches!(spec["lift_seconds"].as_f64(), Some(0.6 | 0.8))
    {
        return Err("F450_PX4 试飞参数无效".into());
    }
    let rt = env::var_os("JSBSIM_REALTIME_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../jsbsim_realtime"))
        .canonicalize()
        .map_err(|_| "找不到 jsbsim_realtime，请设置 JSBSIM_REALTIME_ROOT")?;
    let script = rt.join("boards/pc/x86_64/tests/f450_px4_grasp.py");
    let binary = env::var_os("JSBSIM_F450_BINARY")
        .map(PathBuf::from)
        .unwrap_or_else(|| rt.join("build/pc-mujoco/bin/jsbsim_realtime"));
    if !script.is_file() || !binary.is_file() {
        return Err("缺少 F450 脚本或 PC MuJoCo 程序，请先构建 build/pc-mujoco".into());
    }
    if !Command::new(&binary)
        .arg("--help")
        .output()
        .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains("--scene-fd"))
    {
        return Err("PC MuJoCo 程序缺少 --scene-fd 实时输出，请重新编译".into());
    }
    let python = python()?;
    let _exclusive = crate::urdf_sitl::workshop_guard()?;
    let mut guard = current().lock().map_err(|_| "试飞管理器不可用")?;
    if guard.as_ref().is_some_and(Run::active) {
        return Err("已有车间试飞正在运行或收尾".into());
    }
    let instance = free_instance()?;
    let id = format!(
        "{}-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis(),
        std::process::id()
    );
    let folder = base.join(&id);
    let output = folder.join("run");
    if output.join("px4-f450/jsbsim").as_os_str().len() > 140 {
        return Err("试飞目录过长，请设置较短的 JSBSIM_F450_RUNS 目录".into());
    }
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    fs::create_dir(&folder).map_err(|e| e.to_string())?;
    let config = folder.join("F450_PX4.assembly.json");
    fs::write(&config, assembly).map_err(|e| e.to_string())?;
    let stderr = fs::File::create(folder.join("error.log")).map_err(|e| e.to_string())?;
    let mut notes = fs::File::create(folder.join("flight.log")).map_err(|e| e.to_string())?;
    let mut child = Command::new(python)
        .arg("-B")
        .arg(script)
        .args(["--desktop", "--instance"])
        .arg(instance.to_string())
        .arg("--assembly")
        .arg(config)
        .arg("--binary")
        .arg(binary)
        .arg(&output)
        .current_dir(&rt)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(stderr)
        .spawn()
        .map_err(|e| format!("无法启动试飞 {e}"))?;
    let stdout = child.stdout.take().unwrap();
    let run = Run {
        id: id.clone(),
        folder: folder.clone(),
        instance,
        input: child.stdin.take(),
        state: "starting",
        error: None,
        seq: 0,
        latest: None,
        frames: VecDeque::new(),
    };
    let response = run.snapshot(0);
    *guard = Some(run);
    drop(guard);
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let Some(text) = line.strip_prefix("@F450 ") else {
                let _ = writeln!(notes, "{line}");
                continue;
            };
            let Ok(packet) = serde_json::from_str::<Value>(text) else {
                continue;
            };
            if !packet["frame"]
                .as_array()
                .is_some_and(|v| v.len() == 27 && v.iter().all(Value::is_number))
            {
                continue;
            }
            let _ = with_run(&id, |r| {
                if r.state == "stopping" {
                    return;
                }
                r.state = if packet["final"] == true {
                    "saving"
                } else {
                    "live"
                };
                r.latest = Some(Instant::now());
                r.seq += 1;
                if r.frames.len() >= 100 {
                    r.frames.pop_front();
                }
                r.frames.push_back(packet);
            });
        }
        let success = child.wait().is_ok_and(|s| s.success());
        let _ = with_run(&id, |r| {
            r.input.take();
            if r.state == "stopping" {
                r.state = "stopped";
            } else if success && r.seq > 0 && output.join("F450_PX4.replay.json").is_file() {
                r.state = "done";
            } else {
                r.state = "failed";
                let errors = fs::read_to_string(folder.join("error.log")).unwrap_or_default();
                r.error = Some(
                    errors
                        .lines()
                        .rev()
                        .find(|s| !s.trim().is_empty())
                        .unwrap_or("试飞未完成或未收到有效遥测")
                        .chars()
                        .take(400)
                        .collect(),
                );
            }
        });
    });
    Ok(response)
}

#[tauri::command]
pub async fn f450_start(app: tauri::AppHandle, assembly_json: String) -> Result<Value, String> {
    let base = env::var_os("JSBSIM_F450_RUNS")
        .map(PathBuf::from)
        .unwrap_or(
            app.path()
                .app_data_dir()
                .map_err(|e| e.to_string())?
                .join("f450-sitl"),
        );
    if !base.is_absolute() {
        return Err("试飞目录需要绝对路径".into());
    }
    crate::run_blocking(move || launch(base, assembly_json)).await
}

#[tauri::command]
pub fn f450_status(id: String, since: u64) -> Result<Value, String> {
    with_run(&id, |r| r.snapshot(since))
}

#[tauri::command]
pub fn f450_stop(id: String) -> Result<(), String> {
    with_run(&id, Run::stop)
}

#[tauri::command]
pub async fn f450_recording(id: String) -> Result<String, String> {
    let path = with_run(&id, |r| {
        (r.state == "done").then(|| r.folder.join("run/F450_PX4.replay.json"))
    })?
    .ok_or("本次试飞记录尚未生成")?;
    crate::run_blocking(move || fs::read_to_string(path).map_err(|e| e.to_string())).await
}

pub fn shutdown() {
    let end = Instant::now() + Duration::from_secs(10);
    while Instant::now() < end {
        let Ok(mut guard) = current().lock() else {
            return;
        };
        let Some(run) = guard.as_mut() else { return };
        if !run.active() || run.state == "saving" {
            return;
        }
        run.stop();
        drop(guard);
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_preset_and_unknown_session_cannot_control_processes() {
        assert!(launch(
            PathBuf::new(),
            r#"{"case":"other","lift_seconds":0.6}"#.into()
        )
        .is_err());
        assert!(f450_status("stale".into(), 0).is_err());
        assert!(f450_stop("stale".into()).is_err());
    }

    #[test]
    fn polling_only_returns_newest_unread_samples() {
        let mut r = Run {
            id: "test".into(),
            folder: PathBuf::new(),
            instance: 22,
            input: None,
            state: "live",
            error: None,
            seq: 102,
            latest: Some(Instant::now()),
            frames: [json!(101), json!(102)].into(),
        };
        assert_eq!(r.snapshot(0)["frames"], json!([101, 102]));
        assert_eq!(r.snapshot(101)["frames"], json!([102]));
        assert_eq!(r.snapshot(102)["frames"], json!([]));
        r.stop();
        assert_eq!(r.state, "stopping");
    }
}
