//! Run the native simulator and forward its scene packets to the desktop view.
use serde_json::{json, Value};
use std::{
    env,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

fn run() -> Result<Value, String> {
    static RUN: Mutex<()> = Mutex::new(());
    let _guard = RUN.try_lock().map_err(|_| "W6 仿真正在运行")?;
    let root = env::var_os("JSBSIM_REALTIME_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../jsbsim_realtime"))
        .canonicalize()
        .map_err(|error| format!("找不到仿真机工程。{error}"))?;
    if !root.join("build/w6/sim/bin/jsbsim_realtime").is_file()
        || !root.join("build/w6/px4/bin/px4").is_file()
    {
        return Err("请先编译 simulation/w6/compile.sh".into());
    }
    let generation = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_nanos()
        .to_string();
    let mut child = Command::new("python3")
        .args([
            "-B", "simulation/w6/stream.py", "drive",
            "--transport", "udp", "--instance", "38", "--scene-packets",
        ])
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|error| format!("启动 W6 仿真失败。{error}"))?;
    let mut result = Value::Null;
    let mut frames = 0u32;
    for line in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
        let Ok(mut message) = serde_json::from_str::<Value>(&line) else { continue };
        if let Some(scene) = message["scene"].as_object_mut() {
            if scene.get("model").and_then(Value::as_str) != Some("W6PX4")
                || scene.get("instance_id").and_then(Value::as_str) != Some("01")
            {
                continue;
            }
            scene.insert("tree_generation".into(), json!(&generation));
            crate::scene_telemetry::ingest(&message["scene"]);
            frames += 1;
        } else if message.get("result").is_some() || message.get("error").is_some() {
            result = message;
        }
    }
    let status = child.wait().map_err(|error| error.to_string())?;
    let completed = status.success() && frames > 0 && result["result"]["link"]["transport"] == "udp";
    crate::scene_telemetry::ingest(&json!({
        "instance_id":"01", "model":"W6PX4", "tree_generation":generation,
        "state": if completed { "stopped" } else { "fault" },
    }));
    if !completed {
        return Err(format!("{} {}", result["error"].as_str().unwrap_or("W6 仿真未完成"),
            result["output"].as_str().unwrap_or("")));
    }
    result["sceneFrames"] = json!(frames);
    Ok(result)
}

#[tauri::command]
pub async fn w6_run() -> Result<Value, String> {
    if !env::args().any(|arg| arg == "--scene=w6") {
        return Err("请从 W6 视景入口启动上位机".into());
    }
    tauri::async_runtime::spawn_blocking(run).await.map_err(|error| error.to_string())?
}
