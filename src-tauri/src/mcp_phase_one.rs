use serde_json::{json, Value};
use std::net::Ipv4Addr;
use std::time::{Duration, Instant};
use tauri::Manager;

use crate::mcp::{arguments, ui_request};
use crate::transport::{self, SimulatorSelection};

pub const TOOLS: &[&str] = &[
    "upper_app_status",
    "upper_app_launch",
    "upper_get_capabilities",
    "upper_discover_simulators",
    "upper_connect_simulator",
    "upper_disconnect_simulator",
    "upper_list_instances",
    "upper_select_instance",
    "upper_get_instance_config",
    "upper_set_instance_config",
    "upper_list_controllers",
    "upper_bind_controller",
    "upper_connect_px4",
    "upper_disconnect_px4",
    "upper_instance_start",
    "upper_instance_stop",
    "upper_instance_restart",
    "upper_instance_status",
    "upper_wait_ready",
    "upper_diagnose",
];

pub static MUTATION: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) fn simulator(args: &Value) -> Result<Ipv4Addr, String> {
    let host: Ipv4Addr = args["simulator"]
        .as_str()
        .ok_or("需要仿真机 IPv4")?
        .parse()
        .map_err(|_| "仿真机 IPv4 无效")?;
    if host.is_unspecified() || host.is_multicast() || host.is_broadcast() {
        return Err("需要单播仿真机地址".into());
    }
    Ok(host)
}

fn timeout(args: &Value) -> Result<Duration, String> {
    let ms = match args.get("timeoutMs") {
        None => 10_000,
        Some(ms) => ms
            .as_u64()
            .filter(|ms| (100..=30_000).contains(ms))
            .ok_or("timeoutMs 须在 100～30000 范围内")?,
    };
    Ok(Duration::from_millis(ms))
}

pub(crate) fn instance(args: &Value) -> Result<&str, String> {
    args["instanceId"]
        .as_str()
        .filter(|id| {
            id.len() == 2
                && id
                    .parse::<u8>()
                    .is_ok_and(|n| (1..=32).contains(&n) && *id == format!("{n:02}"))
        })
        .ok_or_else(|| "实例编号必须为 01～32".into())
}

fn busy() -> bool {
    crate::flight_test::running() || crate::px4_firmware::busy() || crate::mcp_logs::active()
}

pub fn simulator_status(app: &tauri::AppHandle) -> Result<Value, String> {
    let connected = crate::sim_status(app.clone(), None)?["connected"] == true;
    Ok(json!({
        "simulator": transport::known_network_host(),
        "connected": connected,
        "selection": match transport::simulator_selection() {
            SimulatorSelection::Automatic => "automatic",
            SimulatorSelection::Network(_) => "network",
            SimulatorSelection::Disconnected => "disconnected",
        },
        "external": crate::external_sim_mode() && !crate::local_sim::active(),
    }))
}

async fn select_simulator(
    app: &tauri::AppHandle,
    name: &str,
    args: &Value,
) -> Result<Value, String> {
    let connect = name == "upper_connect_simulator";
    arguments(
        args,
        if connect {
            &["simulator", "timeoutMs"]
        } else {
            &["simulator"]
        },
    )?;
    let host = simulator(args)?;
    let duration = timeout(args)?;
    let current = simulator_status(app)?;
    let same_host = current["simulator"] == json!(host);
    if !crate::external_sim_mode() || crate::local_sim::active() {
        return Err("当前运行环境不支持选择外部仿真机".into());
    }
    if !connect && !same_host {
        return Err("SIMULATOR_CHANGED: 当前目标地址已变化".into());
    }
    let next = if connect {
        SimulatorSelection::Network(host)
    } else {
        SimulatorSelection::Disconnected
    };
    if transport::simulator_selection() != next {
        let link = crate::flight_test::connection_snapshot();
        if busy() || link["connected"] == true || (link["fresh"] == true && link["armed"] != false)
        {
            return Err("PX4_BUSY: 请先结束任务并用 upper_disconnect_px4 断开工具箱".into());
        }
        let state = app.state::<crate::AppState>();
        state
            .sim_client
            .lock()
            .map_err(|e| e.to_string())?
            .select_simulator(next)?;
    }
    if !connect {
        return simulator_status(app);
    }
    let expires = Instant::now() + duration;
    loop {
        let status = simulator_status(app)?;
        if status["simulator"] == json!(host) && status["connected"] == true {
            return Ok(status);
        }
        if Instant::now() >= expires {
            return Err("SIMULATOR_TIMEOUT: 已选择地址，未收到该地址的遥测，请查询状态".into());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

pub async fn dispatch(app: &tauri::AppHandle, name: &str, args: Value) -> Result<Value, String> {
    match name {
        "upper_get_capabilities" => {
            arguments(&args, &[])?;
            return Ok(
                json!({"phaseOne":1,"phaseOneTools":TOOLS,"phaseTwo":1,"phaseTwoTools":crate::mcp_phase_two::TOOLS,"appVersion":app.package_info().version.to_string(),
                "simulator":simulator_status(app)?}),
            );
        }
        "upper_discover_simulators" => {
            arguments(&args, &[])?;
            let current = simulator_status(app)?;
            let candidates =
                crate::run_blocking(move || Ok(crate::network_discovery::verified_neighbors()))
                    .await?;
            let mut candidates = candidates;
            if current["connected"] == true {
                if let Some(host) = current["simulator"]
                    .as_str()
                    .and_then(|host| host.parse().ok())
                {
                    if !candidates.contains(&host) {
                        candidates.insert(0, host);
                    }
                }
            }
            return Ok(json!({"current":current,"simulators":candidates}));
        }
        "upper_list_controllers" => {
            arguments(&args, &[])?;
            let current = simulator_status(app)?;
            let controllers = crate::sim_status(app.clone(), None)?["flightControllers"].clone();
            let ports = if current["connected"] == true {
                Some(crate::run_blocking(|| Ok(crate::px4_firmware::ports())).await?)
            } else {
                None
            };
            return Ok(json!({"current":current, "controllers":controllers,
                "usb":ports.as_ref().and_then(|result|result.as_ref().ok()),
                "usbError":ports.as_ref().and_then(|result|result.as_ref().err())}));
        }
        _ => {}
    }
    let fields: &[&str] = match name {
        "upper_app_status" | "upper_list_instances" => &[],
        "upper_select_instance"
        | "upper_get_instance_config"
        | "upper_instance_status"
        | "upper_diagnose" => &["instanceId"],
        "upper_connect_simulator" => &["simulator", "timeoutMs"],
        "upper_disconnect_simulator" => &["simulator"],
        "upper_set_instance_config" => &["simulator", "instanceId", "model", "initial", "network"],
        "upper_bind_controller" => &["simulator", "instanceId", "kind", "port"],
        "upper_connect_px4" => &["simulator", "instanceId", "timeoutMs", "startRouter"],
        "upper_wait_ready" => &["simulator", "instanceId", "condition", "timeoutMs"],
        "upper_disconnect_px4"
        | "upper_instance_start"
        | "upper_instance_stop"
        | "upper_instance_restart" => &["simulator", "instanceId", "sessionId"],
        _ => return Err("无效的上位机操作".into()),
    };
    arguments(&args, fields)?;
    if fields.contains(&"instanceId")
        && (name != "upper_diagnose" || args.get("instanceId").is_some())
    {
        instance(&args)?;
    }
    if fields.contains(&"simulator") {
        simulator(&args)?;
    }
    if fields.contains(&"timeoutMs") {
        timeout(&args)?;
    }
    if fields.contains(&"sessionId") && !args["sessionId"].as_u64().is_some_and(|id| id > 0) {
        return Err("需要当前 PX4 sessionId".into());
    }
    let read_only = matches!(
        name,
        "upper_app_status"
            | "upper_list_instances"
            | "upper_get_instance_config"
            | "upper_instance_status"
            | "upper_diagnose"
            | "upper_wait_ready"
    );
    let _operation = if read_only {
        None
    } else {
        Some(
            MUTATION
                .try_lock()
                .map_err(|_| "UPPER_BUSY: 另一项 MCP 操作正在执行")?,
        )
    };
    if !read_only && name != "upper_select_instance" && busy() {
        return Err("UPPER_BUSY: 测试、下载或固件升级进行中".into());
    }
    if matches!(
        name,
        "upper_connect_simulator" | "upper_disconnect_simulator"
    ) {
        // The owner can have a pending attach even before the first heartbeat.
        let owner = ui_request(app, "upper_app_status", json!({})).await?;
        let same = owner["simulator"]["simulator"] == args["simulator"]
            && owner["simulator"]["connected"] == true
            && name == "upper_connect_simulator";
        if same && owner["toolbox"]["attached"] == true {
            return simulator_status(app);
        }
        if owner["toolbox"]["busy"] == true || owner["toolbox"]["attached"] == true {
            return Err("PX4_BUSY: 目标切换前须断开工具箱".into());
        }
        return select_simulator(app, name, &args).await;
    }
    let mut result = ui_request(app, name, args).await?;
    if name == "upper_app_status" {
        result["processId"] = json!(std::process::id());
    }
    Ok(result)
}
