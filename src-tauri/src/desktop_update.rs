//! The managed Linux launcher owns activation. This IPC surface can only
//! inspect the signed feed and prepare an update for the next normal launch.
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{BufRead, BufReader},
    path::PathBuf,
    process::{Command, Stdio},
};
use tauri::Emitter;

fn installation() -> Option<(PathBuf, u64)> {
    if !cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        return None;
    }
    let root = PathBuf::from(env::var_os("JVE_MANAGED_ROOT")?);
    let build = env::var("JVE_MANAGED_BUILD").ok()?.parse::<u64>().ok()?;
    if !root.is_absolute()
        || env::current_exe().ok()?
            != root
                .join("versions")
                .join(build.to_string())
                .join("jsbsim-visual-editor")
        || !root.join("jve-updater").is_file()
    {
        return None;
    }
    Some((root, build))
}

fn acknowledge(root: &std::path::Path) -> Result<(), String> {
    let marker = PathBuf::from(env::var_os("JVE_UPDATE_READY").ok_or("缺少启动确认")?);
    if marker.file_name() != Some("ready".as_ref())
        || marker.parent().and_then(|p| p.parent()) != Some(root)
    {
        return Err("启动确认路径无效".into());
    }
    fs::write(marker, b"ready").map_err(|e| e.to_string())
}

#[tauri::command]
pub fn desktop_update_info(window: tauri::WebviewWindow) -> Result<Value, String> {
    use tauri::Manager;
    if window.label() != "main" {
        return Ok(Value::Null);
    }
    let Some((root, build)) = installation() else {
        return Ok(Value::Null);
    };
    let state: Value =
        serde_json::from_slice(&fs::read(root.join("state.json")).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    if env::var_os("JVE_UPDATE_PROBE").is_some() {
        let assets = root
            .join("versions")
            .join(build.to_string())
            .join("builtin-simulation");
        let ok = if assets.exists() {
            let status = crate::builtin_sim::status(&assets);
            if let Some(e) = status.error {
                eprintln!("内置仿真自检失败 {e}");
            }
            status.available
                && Command::new(assets.join("bin/jsbsim_realtime"))
                    .arg("--capabilities")
                    .env("LD_LIBRARY_PATH", assets.join("lib"))
                    .output()
                    .is_ok_and(|o| {
                        o.status.success()
                            && serde_json::from_slice::<Value>(&o.stdout).is_ok_and(|v| {
                                v["engine"] == "jsbsim_realtime" && v["desktop"] == 1
                            })
                    })
        } else {
            true
        };
        // GTK does not consistently preserve the requested exit code.
        if ok {
            acknowledge(&root)?;
        }
        window.app_handle().exit(if ok { 0 } else { 1 });
        return Ok(Value::Null);
    }
    let mut current = &state["current"];
    let mut failed = &state["failed"];
    if current["build"] != build {
        // During a trial the launcher's durable record still names the previous version.
        if failed["build"] != build {
            return Err("启动版本与安装记录不一致".into());
        }
        acknowledge(&root)?;
        current = failed;
        failed = &Value::Null;
    }
    Ok(json!({"current":current,"failed":failed,"pending":state["pending"]}))
}

#[tauri::command]
pub async fn desktop_update(
    window: tauri::WebviewWindow,
    build: Option<u64>,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("仅主窗口可检查更新".into());
    }
    let (root, _) = installation().ok_or("请从 Linux 便携版启动器打开上位机")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new(root.join("jve-updater"));
        if let Some(build) = build {
            cmd.arg("stage").arg(build.to_string());
        } else {
            cmd.arg("check");
        }
        let mut child = cmd
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut last = None;
        for line in BufReader::new(child.stdout.take().unwrap())
            .lines()
            .map_while(Result::ok)
        {
            if let Ok(event) = serde_json::from_str::<Value>(&line) {
                if event.get("phase").is_some() {
                    let _ = window.emit("desktop-update-progress", &event);
                }
                last = Some(event);
            }
        }
        let res = child.wait_with_output().map_err(|e| e.to_string())?;
        if !res.status.success() {
            return Err(String::from_utf8_lossy(&res.stderr).trim().to_owned());
        }
        last.ok_or("更新器未返回结果".into())
    })
    .await
    .map_err(|e| e.to_string())?
}
