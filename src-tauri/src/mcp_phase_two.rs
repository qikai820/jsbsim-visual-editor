use serde_json::{json, Value};
use tauri::Manager;

pub const TOOLS: &[&str] = &[
    "upper_param_get",
    "upper_param_snapshot",
    "upper_param_set",
    "upper_param_apply",
    "upper_hil_start",
    "upper_hil_reboot",
    "upper_hil_status",
    "upper_hil_stop",
    "upper_scene_list",
    "upper_scene_status",
    "upper_scene_sync",
    "upper_signal_read",
    "upper_signal_sample",
    "upper_sim_console",
    "upper_record_start",
    "upper_record_status",
    "upper_record_stop",
];

pub async fn dispatch(app: &tauri::AppHandle, name: &str, args: Value) -> Result<Value, String> {
    use crate::mcp::arguments;
    let fields: &[&str] = match name {
        "upper_param_get" => &[
            "simulator",
            "instanceId",
            "sessionId",
            "hardwareUid",
            "name",
        ],
        "upper_param_snapshot" => &[
            "simulator",
            "instanceId",
            "sessionId",
            "hardwareUid",
            "names",
        ],
        "upper_param_set" => &[
            "simulator",
            "instanceId",
            "sessionId",
            "hardwareUid",
            "name",
            "expected",
            "value",
        ],
        "upper_param_apply" => &[
            "simulator",
            "instanceId",
            "sessionId",
            "hardwareUid",
            "changes",
        ],
        "upper_hil_start" => &[
            "simulator",
            "instanceId",
            "sessionId",
            "hardwareUid",
            "altitudeM",
            "hoverSec",
            "dryRun",
        ],
        "upper_hil_reboot" => &["simulator", "instanceId", "sessionId", "hardwareUid"],
        "upper_hil_status" | "upper_hil_stop" => &["id"],
        "upper_scene_list" | "upper_record_status" => &[],
        "upper_scene_status" => &["instanceId"],
        "upper_scene_sync" => &[
            "simulator",
            "instanceId",
            "sessionId",
            "hardwareUid",
            "sceneId",
            "spawnIndex",
        ],
        "upper_signal_read" => &["simulator", "instanceId", "signals"],
        "upper_signal_sample" => &[
            "simulator",
            "instanceId",
            "signals",
            "durationSec",
            "rateHz",
        ],
        "upper_sim_console" => &["simulator", "instanceId", "lines"],
        "upper_record_start" => &["simulator", "instanceId"],
        "upper_record_stop" => &["path"],
        _ => return Err("未知的第二阶段工具".into()),
    };
    arguments(&args, fields)?;
    let instance = if fields.contains(&"instanceId") {
        Some(
            crate::mcp_phase_one::instance(&args)?
                .parse::<u8>()
                .map_err(|e| e.to_string())?,
        )
    } else {
        None
    };
    let host = if fields.contains(&"simulator") {
        let host = crate::mcp_phase_one::simulator(&args)?;
        let sim = crate::mcp_phase_one::simulator_status(app)?;
        if sim["connected"] != true || sim["simulator"] != json!(host) {
            return Err("SIMULATOR_CHANGED: 仿真机未连接或地址已变化".into());
        }
        Some(host)
    } else {
        None
    };
    let _guard = if matches!(
        name,
        "upper_param_get"
            | "upper_param_snapshot"
            | "upper_param_set"
            | "upper_param_apply"
            | "upper_hil_start"
            | "upper_hil_reboot"
            | "upper_scene_sync"
            | "upper_record_start"
    ) {
        Some(
            crate::mcp_phase_one::MUTATION
                .try_lock()
                .map_err(|_| "UPPER_BUSY: 另一项 MCP 操作正在执行")?,
        )
    } else {
        None
    };
    if fields.contains(&"sessionId") {
        let snapshot = crate::flight_test::connection_snapshot();
        if args["sessionId"].as_u64().is_none_or(|id| id == 0)
            || args["hardwareUid"]
                .as_str()
                .is_none_or(|uid| uid.is_empty() || uid == "0")
            || snapshot["sessionId"] != args["sessionId"]
            || snapshot["hardwareUid"] != args["hardwareUid"]
            || snapshot["fresh"] != true
            || snapshot["hil"] != true
            || snapshot["forwarded"] != true
            || snapshot["armed"] != false
            || snapshot["values"]["test/fc/landed"].as_f64() != Some(1.)
        {
            return Err("HIL_NOT_READY: 需要当前落地上锁 HIL 会话和硬件 UID".into());
        }
        if crate::flight_test::running() || crate::px4_firmware::busy() || crate::mcp_logs::active()
        {
            return Err("UPPER_BUSY: 测试、刷写或日志下载进行中".into());
        }
    }
    match name {
        "upper_sim_console" => {
            let host = host.ok_or("需要当前仿真机地址")?;
            let lines = args
                .get("lines")
                .map(|value| {
                    value
                        .as_u64()
                        .filter(|n| (1..=150).contains(n))
                        .ok_or("lines 须在 1～150 范围内")
                })
                .transpose()?
                .unwrap_or(80);
            crate::run_blocking(move || {
                let console = crate::romfs_network::read_system_log(host)?;
                let mut tail = Vec::new();
                let mut remaining = 48 * 1024;
                for line in console.lines().rev().take(lines as usize) {
                    if line.len() > remaining {
                        break;
                    }
                    remaining -= line.len();
                    tail.push(line);
                }
                tail.reverse();
                Ok(json!({"simulator":host,"lines":tail}))
            })
            .await
        }
        "upper_record_start" => {
            let directory = app
                .path()
                .app_data_dir()
                .map_err(|e| e.to_string())?
                .join("mcp-telemetry");
            let scope = host.zip(instance);
            crate::run_blocking(move || {
                Ok(json!(
                    crate::telemetry_recorder::global().start_scoped(&directory, scope)?
                ))
            })
            .await
        }
        "upper_record_status" => Ok(json!(crate::telemetry_recorder::global().status())),
        "upper_record_stop" => {
            let path = args["path"].as_str().ok_or("需要当前记录路径")?.to_owned();
            let folder = app
                .path()
                .app_data_dir()
                .map_err(|e| e.to_string())?
                .join("mcp-telemetry");
            if std::path::Path::new(&path).parent() != Some(folder.as_path()) {
                return Err("请提供本 MCP 返回的记录路径".into());
            }
            crate::run_blocking(move || {
                Ok(json!(
                    crate::telemetry_recorder::global().stop_matching(Some(&path))?
                ))
            })
            .await
        }
        "upper_scene_status" => crate::scene_library_status(instance, app.clone()),
        "upper_hil_status" | "upper_hil_stop" => {
            let id = args["id"]
                .as_u64()
                .filter(|id| *id > 0)
                .ok_or("需要测试 ID")?;
            let status = crate::flight_test::status();
            if status.id != id {
                return Err("TEST_CHANGED: 测试 ID 已变化".into());
            }
            if name == "upper_hil_status" {
                return Ok(json!(status));
            }
            crate::mcp::ui_request(app, "upper_stop_test", args).await
        }
        "upper_hil_reboot" => {
            let instance_id = args["instanceId"].as_str().ok_or("需要实例")?.to_owned();
            let frame =
                crate::sim_instance_snapshot(app.clone(), instance_id)?.ok_or("实例状态未知")?;
            if frame["state"] != "stopped"
                || !frame["age_ms"].as_u64().is_some_and(|age| age < 2000)
            {
                return Err("重启飞控前需确认仿真实例已经停止".into());
            }
            crate::mcp::ui_request(app, name, args).await
        }
        _ => crate::mcp::ui_request(app, name, args).await,
    }
}
