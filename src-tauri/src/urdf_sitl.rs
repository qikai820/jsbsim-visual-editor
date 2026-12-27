//! One private, short lived PX4 SITL process tree per URDF snapshot.
use crate::f450_live;
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{ChildStdin, Command, Stdio},
    sync::{Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{ipc::Channel, Manager};

pub(crate) struct Session {
    id: String,
    input: Option<ChildStdin>,
    cancelled: bool,
}
static SESSION: Mutex<Option<Session>> = Mutex::new(None);

pub(crate) fn workshop_guard() -> Result<MutexGuard<'static, Option<Session>>, String> {
    let guard = SESSION.lock().map_err(|_| "SITL unavailable")?;
    if guard.is_some() {
        return Err("URDF 闭环试验正在运行或收尾".into());
    }
    Ok(guard)
}

fn cancel(id: Option<&str>) {
    if let Ok(mut lock) = SESSION.lock() {
        if let Some(run) = lock
            .as_mut()
            .filter(|s| id.is_none() || id == Some(s.id.as_str()))
        {
            run.cancelled = true;
            run.input.take(); // EOF: Python reaps only the process groups it owns.
        }
    }
}

#[tauri::command]
pub fn urdf_sitl_stop(id: String) {
    cancel(Some(&id));
}

pub fn shutdown() {
    cancel(None);
}

fn execute(folder: &Path, request: Value, channel: Channel<Value>) -> Result<Value, String> {
    let rt = env::var_os("JSBSIM_REALTIME_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../jsbsim_realtime"))
        .canonicalize()
        .map_err(|e| format!("JSBSIM_REALTIME_ROOT · {e}"))?;
    let python = f450_live::python()?;
    let instance = f450_live::free_instance()?;
    let payload = serde_json::to_vec(&request).map_err(|e| e.to_string())?;
    if payload.len() > 8 * 1024 * 1024 {
        return Err("URDF too large".into());
    }
    fs::create_dir_all(folder.parent().unwrap()).map_err(|e| e.to_string())?;
    fs::create_dir(folder).map_err(|e| e.to_string())?;
    fs::write(folder.join("request.json"), payload).map_err(|e| e.to_string())?;
    let log = folder.join("runner.log");
    let stderr = fs::File::create(&log).map_err(|e| e.to_string())?;
    let mut child = {
        let mut lock = SESSION.lock().map_err(|_| "SITL unavailable")?;
        let run = lock.as_mut().filter(|s| !s.cancelled).ok_or("Cancelled")?;
        let mut child = Command::new(python)
            .arg("-B")
            .arg("-u")
            .arg(rt.join("simulation/urdf_sitl.py"))
            .arg(folder)
            .arg(instance.to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(stderr)
            .spawn()
            .map_err(|e| e.to_string())?;
        run.input = child.stdin.take();
        child
    };
    let mut summary = None;
    let _ = channel.send(json!({"folder":folder, "instance":instance}));
    for line in BufReader::new(child.stdout.take().unwrap()).lines() {
        let Ok(line) = line else {
            cancel(None);
            break;
        };
        let Some(data) = line.strip_prefix("@SITL ") else {
            continue;
        };
        let Ok(message) = serde_json::from_str::<Value>(data) else {
            continue;
        };
        if let Some(value) = message.get("summary") {
            summary = Some(value.clone());
        } else if channel.send(message).is_err() {
            cancel(None);
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    if status.success() {
        return summary.ok_or_else(|| "缺少闭环验收结果".to_string());
    }
    let errors = fs::read_to_string(log).unwrap_or_default();
    Err(format!(
        "{} · {}",
        errors.lines().last().unwrap_or("SITL failed"),
        folder.display()
    ))
}

#[tauri::command]
pub async fn urdf_sitl_start(
    app: tauri::AppHandle,
    id: String,
    request: Value,
    on_frame: Channel<Value>,
) -> Result<Value, String> {
    let base = env::var_os("JSBSIM_URDF_RUNS")
        .map(PathBuf::from)
        .unwrap_or(
            app.path()
                .app_data_dir()
                .map_err(|e| e.to_string())?
                .join("urdf-sitl"),
        );
    let folder = base.join(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
            .to_string(),
    );
    {
        let mut guard = workshop_guard()?;
        if f450_live::active() {
            return Err("已有车间试飞正在运行或收尾".into());
        }
        *guard = Some(Session {
            id,
            input: None,
            cancelled: false,
        });
    }
    crate::run_blocking(move || {
        let result = execute(&folder, request, on_frame);
        let current = SESSION.lock().map_err(|_| "SITL unavailable")?.take();
        if current.is_some_and(|s| s.cancelled) {
            return Ok(json!({"cancelled":true}));
        }
        result
    })
    .await
}
