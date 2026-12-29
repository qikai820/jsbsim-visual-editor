mod altitude;
mod attitude;
mod heading;
mod hil_latency;
mod hover_hq;
mod manual;
pub mod receiver;
pub mod channels;
pub mod engine;
mod xcd20;
#[cfg(test)]
mod xcd20_test;
pub mod mavlink;
pub mod xml;
pub(crate) mod report;

use crate::serial_assistant::SerialEvent;
use engine::{Command, Engine};
use mavlink::{Parser, Telemetry};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Condvar, Mutex, OnceLock,
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

static RUNNING: AtomicBool = AtomicBool::new(false);
static LIVE_RUNNING: AtomicBool = AtomicBool::new(false);
static RUN_COMPLETE: (Mutex<()>, Condvar) = (Mutex::new(()), Condvar::new());
pub fn running() -> bool {
    RUNNING.load(Ordering::Acquire)
}
pub fn live_running() -> bool { LIVE_RUNNING.load(Ordering::Acquire) }

pub(crate) fn wait_for_shutdown() {
    let (gate, done) = &RUN_COMPLETE;
    drop(done.wait_while(gate.lock().expect("test completion"), |_| running()).expect("test completion"));
}
#[derive(Default)]
struct Link {
    session: u64,
    bound_at: Option<Instant>,
    expected_host: Option<std::net::IpAddr>,
    peer: Option<SocketAddr>,
    forwarded: bool,
    connected: bool,
    parser: Parser,
    telemetry: Telemetry,
}
impl Link {
    fn stale_session(&self, now: Instant) -> Option<u64> {
        let last = self.telemetry.heartbeat.or(self.bound_at)?;
        (self.session != 0 && self.forwarded
            && (!self.connected || now.saturating_duration_since(last) >= Duration::from_secs(5)))
            .then_some(self.session)
    }
}
fn link() -> &'static Mutex<Link> {
    static VALUE: OnceLock<Mutex<Link>> = OnceLock::new();
    VALUE.get_or_init(|| Mutex::new(Link::default()))
}
pub fn bind_session(session: u64, host: Option<std::net::IpAddr>, forwarded: bool) {
    receiver::clear_idle();
    if let Ok(mut s) = link().lock() {
        *s = Link {
            session,
            bound_at: Some(Instant::now()),
            expected_host: host,
            forwarded,
            connected: true,
            ..Link::default()
        };
    }
}
/// Called with the source-operation gate held. A new UI may reclaim an
/// abandoned receive session, but never a fresh connection or an active run.
pub fn stale_session() -> Option<u64> {
    if running() || receiver::busy() { return None; }
    link().lock().ok()?.stale_session(Instant::now())
}
pub fn pin(session: u64, address: SocketAddr) {
    if let Ok(mut s) = link().lock() {
        if s.session == session {
            s.peer = Some(address);
        }
    }
}
pub fn guard_pin(session: u64, address: SocketAddr) -> Result<(), String> {
    if running() || receiver::busy() || receiver::idle_active() {
        let s = link().lock().map_err(|e| e.to_string())?;
        if s.session != session || s.peer != Some(address) {
            return Err("测试、遥控器切换或模拟待机期间不能改变转发目标".into());
        }
    }
    Ok(())
}
pub fn observe(event: &SerialEvent) {
    let Ok(mut s) = link().lock() else {
        return;
    };
    match event {
        SerialEvent::Status {
            session_id,
            connected,
            ..
        } if *session_id == s.session => s.connected = *connected,
        SerialEvent::Data {
            session_id,
            direction,
            bytes,
            meta,
            ..
        } if *session_id == s.session && direction == "rx" => {
            let incoming = meta
                .peer
                .as_deref()
                .and_then(|p| p.parse::<SocketAddr>().ok());
            if let Some(peer) = s.peer {
                if incoming != Some(peer) {
                    return;
                }
            } else if incoming.map(|p| p.ip()) != s.expected_host || s.expected_host.is_none() {
                return;
            }
            let frames = s.parser.push(bytes, meta.datagram);
            for frame in frames {
                s.telemetry.ingest(&frame, Instant::now());
            }
        }
        _ => {}
    }
}
pub fn guard_write(bytes: &[u8]) -> Result<(), String> {
    if crate::px4_firmware::busy() {
        let frames = Parser::default().push(bytes, true);
        if frames.len() == 1 && frames[0].id == 0 { return Ok(()); }
        return Err("PX4 固件升级进行中，其他飞控指令暂不可用".into());
    }
    if !running() && !receiver::busy() {
        return Ok(());
    }
    let frames = Parser::default().push(bytes, true);
    if frames.len() == 1
        && (frames[0].id == 0
            || frames[0].id == 20
            || (frames[0].id == 76
                && u16::from_le_bytes(frames[0].payload[28..30].try_into().unwrap()) == 512))
    {
        Ok(())
    } else {
        Err("仿真测试或遥控器来源切换进行中，此通道的参数写入、终端和其他控制指令暂不可用".into())
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Options {
    pub dry_run: bool,
    #[serde(default = "receiver_default")]
    pub rc_emulation: bool,
    pub session_id: Option<u64>,
    pub system: u8,
    pub component: u8,
    pub instance: u8,
    pub rate_hz: u16,
    pub clock: String,
    pub on_finish: String,
    pub on_abort: String,
}
fn receiver_default() -> bool { false }
impl Options {
    fn validate(&self) -> Result<(), String> {
        if !(1..=32).contains(&self.instance)
            || !(20..=100).contains(&self.rate_hz)
            || !matches!(self.clock.as_str(), "realtime" | "simulation")
            || ![self.on_finish.as_str(), self.on_abort.as_str()]
                .iter()
                .all(|v| matches!(*v, "hold" | "land" | "release"))
        {
            return Err("测试实例、频率、时钟或退出策略无效".into());
        }
        if !self.dry_run && (self.session_id.is_none() || self.system == 0 || self.component != 1) {
            return Err("请先识别仿真机转发的 PX4 目标".into());
        }
        Ok(())
    }
}

/// One ground-only mode request over the toolbox's already bound HIL link.
#[tauri::command]
pub async fn flight_test_f210_ground_hold(options: Options) -> Result<(), String> {
    crate::run_blocking(move || {
        let _gate = receiver::gate()?;
        if options.dry_run || options.instance != 3 || running() || receiver::busy() {
            return Err("切入 Hold 需要空闲的 F210 HIL 03 工具箱连接".into());
        }
        options.validate()?;
        let check = |t: &Telemetry| {
            let now = Instant::now();
            if !t.fresh(now) || !t.hil || t.armed || t.signed ||
                t.values(now).get("test/fc/landed") != Some(&1.) {
                return Err("飞控须处于新鲜、落地上锁的 HIL 状态".to_owned());
            }
            Ok(())
        };
        let before = telemetry(&options)?;
        check(&before)?;
        if before.values(Instant::now()).get("test/fc/mode") == Some(&4.) {
            return Ok(());
        }
        let mut sequence = 0;
        let mut request = send_command(&options, Command {
            owner: "f210-hil-hold".into(), kind: 3, argument: 4.,
        }, &before, &mut sequence, false)?;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            let after = telemetry(&options)?;
            check(&after)?;
            if !same_target(&after, &before) {
                return Err("飞控连接身份变化，请重新核对模式".into());
            }
            if confirmed(&mut request, &after)? {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(50));
        }
        Err("Hold 模式未收到确认，请查询当前心跳".into())
    }).await
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Log {
    pub time: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_elapsed: Option<f64>,
    pub level: String,
    pub message: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Binding {
    session_id: u64,
    system: u8,
    component: u8,
    instance: u8,
    peer: String,
    hardware_uid: Option<String>,
    model: String,
    scene_epoch: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    firmware_version: Option<u32>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowProgress {
    pub total: usize,
    pub completed_at: Vec<f64>,
    pub active_nodes: Vec<String>,
    pub script_started_at: Option<f64>,
    pub script_finished_at: Option<f64>,
}

impl FlowProgress {
    fn update_completed(&mut self, engine: &Engine, paths: &[String], elapsed: f64) {
        for path in paths.iter().skip(self.completed_at.len()) {
            if engine.value(path) != Some(1.) {
                break;
            }
            self.completed_at.push(elapsed);
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Snapshot {
    pub id: u64,
    pub status: String,
    pub name: String,
    pub dry_run: bool,
    pub started_at_unix_ms: u64,
    pub binding: Option<Binding>,
    pub elapsed: f64,
    pub real_elapsed: f64,
    pub run_elapsed: f64,
    pub progress: Option<FlowProgress>,
    pub rc: [f64; 4],
    pub active_blocks: Vec<String>,
    pub values: BTreeMap<String, f64>,
    pub logs: Vec<Log>,
    pub exit_result: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    hover_assessment: Option<hover_hq::AssessmentStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    archive: Option<report::ArchiveStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    outcome: Option<report::Outcome>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    report_stages: Vec<report::Stage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    aircraft_label: Option<String>,
    #[serde(skip)]
    run_started: Option<Instant>,
}
impl Default for Snapshot {
    fn default() -> Self {
        Self {
            id: 0,
            status: "idle".into(),
            name: String::new(),
            dry_run: true,
            started_at_unix_ms: 0,
            binding: None,
            elapsed: 0.,
            real_elapsed: 0.,
            run_elapsed: 0.,
            progress: None,
            rc: [0., 0., 0., 0.5],
            active_blocks: Vec::new(),
            values: BTreeMap::new(),
            logs: Vec::new(),
            exit_result: String::new(),
            hover_assessment: None,
            archive: None,
            outcome: None,
            report_stages: Vec::new(),
            aircraft_label: None,
            run_started: None,
        }
    }
}
impl Snapshot {
    fn run_elapsed_now(&self) -> f64 {
        self.run_started.map_or(self.run_elapsed, |at| at.elapsed().as_secs_f64())
    }

    fn for_display(&self) -> Self {
        let mut snapshot = self.clone();
        snapshot.run_elapsed = self.run_elapsed_now();
        snapshot
    }

    fn finish(&mut self, status: &str, exit_result: impl Into<String>) {
        self.run_elapsed = self.run_elapsed_now();
        self.run_started = None;
        self.status = status.into();
        self.exit_result = exit_result.into();
        self.active_blocks.clear();
        if let Some(progress) = self.progress.as_mut() {
            progress.active_nodes.clear();
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Trace {
    time: f64,
    rc: [f64; 4],
    values: BTreeMap<String, f64>,
}
struct Controller {
    next: u64,
    worker: Option<JoinHandle<()>>,
    cancel: Arc<AtomicBool>,
    snapshot: Arc<Mutex<Snapshot>>,
    source: Arc<str>,
    options: Option<Options>,
    trace: Arc<Mutex<Vec<Trace>>>,
    trace_interval_seconds: f64,
}
fn trace_interval_seconds(end: f64) -> f64 {
    (end / 39999.).max(0.1)
}
fn controller() -> &'static Mutex<Controller> {
    static VALUE: OnceLock<Mutex<Controller>> = OnceLock::new();
    VALUE.get_or_init(|| {
        Mutex::new(Controller {
            next: 1,
            worker: None,
            cancel: Arc::new(AtomicBool::new(false)),
            snapshot: Arc::new(Mutex::new(Snapshot::default())),
            source: Arc::from(""),
            options: None,
            trace: Arc::new(Mutex::new(Vec::new())),
            trace_interval_seconds: 0.1,
        })
    })
}
fn record(snapshot: &Arc<Mutex<Snapshot>>, time: f64, level: &str, message: impl Into<String>) {
    if let Ok(mut s) = snapshot.lock() {
        let run_elapsed = Some(s.run_elapsed_now());
        s.logs.push(Log {
            time,
            run_elapsed,
            level: level.into(),
            message: message.into(),
        });
        if s.logs.len() > 2000 {
            s.logs.remove(0);
        }
    }
}
pub fn status() -> Snapshot {
    controller()
        .lock()
        .ok()
        .and_then(|c| c.snapshot.lock().ok().map(|s| s.for_display()))
        .unwrap_or_default()
}
/// Cache-only observation for MCP. Never opens a transport or requests telemetry.
pub fn connection_snapshot() -> serde_json::Value {
    let Ok(s) = link().lock() else { return serde_json::json!({"connected":false}); };
    let now = Instant::now();
    let t = &s.telemetry;
    serde_json::json!({
        "connected":s.connected, "forwarded":s.forwarded, "sessionId":s.session,
        "peer":s.peer.map(|p|p.to_string()), "target":t.target,
        "heartbeatAgeMs":t.heartbeat.map(|at|now.duration_since(at).as_millis()),
        "fresh":s.connected && t.fresh(now), "hil":t.hil, "armed":t.armed,
        "hardwareUid":t.uid.map(|uid|format!("{uid:x}")), "values":t.values(now),
        "valueAgesMs":t.samples.iter().map(|(key,(_,at))|(key,now.saturating_duration_since(*at).as_millis())).collect::<BTreeMap<_,_>>(),
        "parameters":t.params.iter().map(|(name,(value,kind,at))|(name,serde_json::json!({
            "value":value,"type":kind,"ageMs":now.duration_since(*at).as_millis()
        }))).collect::<BTreeMap<_,_>>()
    })
}
pub(crate) fn with_ground_hil<T>(
    session_id: u64, host: std::net::Ipv4Addr, uid: u64, operation: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let _gate = receiver::gate()?;
    if running() || receiver::busy() || crate::px4_firmware::busy() || crate::mcp_logs::active() {
        return Err("HIL_BUSY: 当前飞控操作尚未结束".into());
    }
    let link = link().lock().map_err(|e| e.to_string())?;
    let now = Instant::now();
    let expected = Some(std::net::IpAddr::V4(host));
    if !link.connected || !link.forwarded || link.session != session_id ||
        link.expected_host != expected || link.peer.map(|peer| peer.ip()) != expected ||
        link.telemetry.uid != Some(uid) || !link.telemetry.fresh(now) || !link.telemetry.hil || link.telemetry.armed ||
        link.telemetry.values(now).get("test/fc/landed") != Some(&1.)
    {
        return Err("HIL_SESSION_CHANGED: 飞控会话或落地上锁状态已变化".into());
    }
    operation()
}

pub(crate) fn log_relay_generation(session: u64, host: std::net::Ipv4Addr, target: (u8, u8), uid: u64) -> Result<u64, String> {
    let link = link().lock().map_err(|e| e.to_string())?;
    let telemetry = &link.telemetry;
    if !link.connected || !link.forwarded || link.session != session
        || link.peer.map(|peer| peer.ip()) != Some(host.into())
        || telemetry.target != Some(target) || telemetry.uid != Some(uid)
        || !telemetry.heartbeat.is_some_and(|at| at.elapsed() < Duration::from_secs(5))
        || telemetry.signed || telemetry.armed
    {
        return Err("任务机日志下载需要同一飞控的有效连接和上锁心跳".into());
    }
    Ok(telemetry.generation)
}
pub fn stop(id: Option<u64>) -> Result<Snapshot, String> {
    let handle = {
        let mut c = controller().lock().map_err(|e| e.to_string())?;
        if id.is_some_and(|id| c.snapshot.lock().map(|s| s.id != id).unwrap_or(true)) {
            return Err("测试运行标识已变化".into());
        }
        c.cancel.store(true, Ordering::Release);
        c.worker.take()
    };
    if let Some(handle) = handle {
        handle.join().map_err(|_| "测试线程异常退出")?;
    }
    Ok(status())
}
pub fn start(source: String, options: Options) -> Result<Snapshot, String> {
    start_with_progress(source, options, None)
}

pub fn start_with_progress(source: String, options: Options, roots: Option<Vec<String>>) -> Result<Snapshot, String> {
    start_run(source, options, roots, None)
}

pub(crate) fn start_run(
    source: String,
    mut options: Options,
    roots: Option<Vec<String>>,
    archive: Option<(Result<PathBuf, String>, report::Metadata)>,
) -> Result<Snapshot, String> {
    options.validate()?;
    let script = xml::parse(&source)?;
    let is_hover_assessment = script.properties.contains_key(hover_hq::REQUIREMENT);
    if is_hover_assessment {
        options.rate_hz = 75;
        options.clock = "realtime".into();
        if options.on_finish == "release" { options.on_finish = "hold".into(); }
        if options.on_abort == "release" { options.on_abort = "hold".into(); }
        options.rc_emulation = false;
    }
    if let Some(mode) = script.properties.get(hil_latency::REQUIREMENT) {
        options.clock = "realtime".into();
        let policy = if *mode == 2. { "disarm" } else { "release" };
        options.on_finish = policy.into();
        options.on_abort = policy.into();
        options.rc_emulation = false;
    }
    // Progress is display metadata. Unknown or duplicated nodes must not
    // prevent a script that previously ran without progress from executing.
    let progress_paths = roots
        .filter(|ids| ids.len() <= 400 && script.properties.contains_key("test/runtime/complete"))
        .and_then(|ids| {
            let mut seen = std::collections::BTreeSet::new();
            ids.iter().map(|id| {
                let path = format!("test/flow/{id}/done");
                (seen.insert(id) && script.properties.contains_key(&path)
                    && script.properties.contains_key(&format!("test/flow/{id}/started")))
                    .then_some(path)
            }).collect::<Option<Vec<_>>>()
        });
    options.rc_emulation |= channels::VECTOR_TARGETS.iter().any(|target|
        script.properties.contains_key(&format!("test/channel/{target}/enabled")));
    if receiver::busy() { return Err("遥控器来源切换中，请等待确认后执行测试".into()); }
    let _source_gate = receiver::gate()?;
    if crate::px4_firmware::busy() { return Err("PX4 固件升级进行中，请等待完成后再执行测试".into()); }
    let mut c = controller().lock().map_err(|e| e.to_string())?;
    if running() {
        return Err("已有仿真测试正在运行".into());
    }
    if let Some(old) = c.worker.take() {
        let _ = old.join();
    }
    let id = c.next;
    c.next += 1;
    let started_at = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let (directory, metadata) = match archive {
        Some((directory, metadata)) => (Some(directory), metadata),
        None => (None, report::Metadata::default()),
    };
    let archive_status = directory.as_ref().map(|_| report::ArchiveStatus::new(id, started_at));
    let report_stages = progress_paths.as_ref().map_or_else(Vec::new, |paths| {
        paths.iter().enumerate().map(|(index, _)| report::Stage {
            label: metadata.stage_labels.get(index).filter(|label| !label.trim().is_empty())
                .map(|label| label.chars().take(180).collect())
                .unwrap_or_else(|| format!("步骤 {}", index + 1)),
            state: report::StageState::NotRun,
            completed_at: None,
        }).collect()
    });
    let snapshot = Arc::new(Mutex::new(Snapshot {
        id,
        name: script.name.clone(),
        dry_run: options.dry_run,
        status: "preflight".into(),
        hover_assessment: is_hover_assessment.then(|| hover_hq::Assessment::preparing(options.instance)),
        run_started: Some(Instant::now()),
        progress: progress_paths.as_ref().map(|paths| FlowProgress {
            total: paths.len(),
            completed_at: Vec::with_capacity(paths.len()),
            active_nodes: Vec::new(),
            script_started_at: None,
            script_finished_at: None,
        }),
        started_at_unix_ms: started_at.as_millis() as u64,
        archive: archive_status.clone(),
        report_stages,
        aircraft_label: metadata.aircraft_label.map(|label| label.chars().take(180).collect()),
        ..Snapshot::default()
    }));
    let cancel = Arc::new(AtomicBool::new(false));
    let trace = Arc::new(Mutex::new(Vec::new()));
    c.cancel = cancel.clone();
    c.snapshot = snapshot.clone();
    c.source = Arc::from(source);
    c.options = Some(options.clone());
    c.trace = trace.clone();
    c.trace_interval_seconds = trace_interval_seconds(script.end);
    let capture = directory.zip(archive_status).map(|(directory, status)| {
        (directory, status.id, report::Capture {
            snapshot: snapshot.clone(),
            source: c.source.clone(),
            options: options.clone(),
            trace: trace.clone(),
            interval: c.trace_interval_seconds,
        })
    });
    LIVE_RUNNING.store(!options.dry_run, Ordering::Release);
    RUNNING.store(true, Ordering::Release);
    c.worker = Some(thread::spawn(move || {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            run(script, options, cancel, &snapshot, &trace, progress_paths.as_deref().unwrap_or(&[]))
        }));
        if result.is_err() {
            record(
                &snapshot,
                0.,
                "error",
                "测试线程异常；已停止发送，飞控退出状态未确认",
            );
            if let Ok(mut s) = snapshot.lock() {
                let previous = s.outcome.take();
                s.outcome = Some(report::Outcome {
                    execution_status: previous.as_ref().map_or_else(|| "failed".into(), |v| v.execution_status.clone()),
                    reason: "测试线程异常".into(),
                    exit_state: report::ExitState::Unconfirmed,
                    policy: previous.and_then(|v| v.policy),
                });
                s.finish("failed", "退出未确认");
            }
        }
        if let Some((directory, id, capture)) = capture {
            report::enqueue(directory, id, capture);
        }
        let (gate, done) = &RUN_COMPLETE;
        let _guard = gate.lock().expect("test completion");
        LIVE_RUNNING.store(false, Ordering::Release);
        RUNNING.store(false, Ordering::Release);
        done.notify_all();
    }));
    let result = c.snapshot.lock().map_err(|e| e.to_string())?.for_display();
    Ok(result)
}
fn telemetry(options: &Options) -> Result<Telemetry, String> {
    let s = link().lock().map_err(|e| e.to_string())?;
    if !s.connected
        || Some(s.session) != options.session_id
        || !s.forwarded
        || s.peer.is_none()
        || s.expected_host.is_none()
        || s.peer.map(|p| p.ip()) != s.expected_host
    {
        return Err("仿真机转发会话、来源或固定回传目标已失效".into());
    }
    if s.telemetry.target != Some((options.system, options.component)) {
        return Err("飞控目标与已绑定会话不符".into());
    }
    Ok(s.telemetry.clone())
}
thread_local! {static WRITER:std::cell::RefCell<Option<(u64,crate::serial_assistant::DatagramWriter)>>=const{std::cell::RefCell::new(None)};}
fn write(options: &Options, bytes: Vec<u8>) -> Result<(), String> {
    let id = options.session_id.ok_or("会话未建立")?;
    WRITER.with(|slot| {
        let mut writer = slot.borrow_mut();
        if writer.as_ref().map(|v| v.0) != Some(id) {
            *writer = Some((id, crate::tool_transport::px4_datagram_writer(id)?));
        }
        let result = writer.as_ref().unwrap().1.write(&bytes).map(|_| ());
        if result.is_err() { *writer = None; }
        result
    })
}
const HIL_LINK_METRICS: [(&str, &str); 3] = [
    ("rtt_ms", "test/hil/rtt-ms"),
    ("rx_gap_ms", "test/hil/rx-gap-ms"),
    ("rx_jitter_ms", "test/hil/rx-jitter-ms"),
];

struct SimulatorState {
    time: f64,
    model: String,
    epoch: u64,
    altitude_m: Option<f64>,
    hil_probe_enabled: bool,
    hil_timing: Option<hil_latency::Timing>,
    hil_link_metrics: [Option<f64>; HIL_LINK_METRICS.len()],
}
impl SimulatorState {
    fn from_frame(frame: &serde_json::Value) -> Result<Self, String> {
        if frame["age_ms"].as_u64().unwrap_or(u64::MAX) > 1500
            || frame["state"].as_str() != Some("running")
        {
            return Err("所选仿真实例未运行、已暂停或遥测超时".into());
        }
        let time = frame["timestamp"]
            .as_f64()
            .or_else(|| frame["t"].as_f64())
            .filter(|v| v.is_finite())
            .ok_or("仿真时钟不可用")?;
        Ok(Self {
            time,
            model: frame["model"].as_str().unwrap_or("").into(),
            epoch: frame["scene_epoch"].as_u64().unwrap_or(0),
            altitude_m: frame["altitude_m"].as_f64().filter(|altitude| altitude.is_finite()),
            hil_probe_enabled: frame["hil_closed_loop_probe_enabled"].as_bool() == Some(true),
            hil_timing: hil_latency::Timing::from_frame(frame),
            hil_link_metrics: HIL_LINK_METRICS.map(|(key, _)| {
                frame["hil_closed_loop_timing"][key].as_f64().filter(|value| *value >= 0.)
            }),
        })
    }

    fn warn_hil_probe(&self, snapshot: &Arc<Mutex<Snapshot>>, time: f64, warned: &mut bool) {
        if self.hil_probe_enabled && !*warned {
            record(snapshot, time, "warning", "模型仍启用了台架闭环延迟探测。普通测试可在模型属性关闭此选项，保存并重启模型。");
            *warned = true;
        }
    }
}
fn simulator(instance: u8) -> Result<SimulatorState, String> {
    let frames = crate::scene_telemetry::snapshots();
    let frame = frames
        .iter()
        .find(|f| {
            f["instance_id"]
                .as_str()
                .and_then(|v| v.parse::<u8>().ok())
                .or_else(|| f["instance_id"].as_u64().map(|v| v as u8))
                == Some(instance)
        })
        .ok_or("等待所选仿真实例的运行遥测")?;
    SimulatorState::from_frame(frame)
}
// Reuse fresh feedback already streamed by PX4/QGC. Only fill missing streams;
// reconfiguring every stream on each run competes with HIL on the shared link.
fn missing_feedback_streams(target: &Telemetry, now: Instant) -> Vec<(f32, f32)> {
    [(31., 20_000., "q1", 120), (32., 50_000., "local-vx-mps", 200),
     (33., 100_000., "relative-alt-m", 300), (245., 500_000., "landed", 1000)]
        .into_iter().filter_map(|(id, interval, key, age_ms)| {
            let fresh = target.samples.get(&format!("test/fc/{key}"))
                .is_some_and(|(_, at)| now.saturating_duration_since(*at) < Duration::from_millis(age_ms));
            (!fresh).then_some((id, interval))
        }).collect()
}
struct TelemetryStreams<'a> { options: &'a Options, ids: Vec<f32>, sequence: u8, generation: u64, uid: Option<u64> }
impl<'a> TelemetryStreams<'a> {
    fn start(options: &'a Options, sequence: &mut u8, hover_assessment: bool) -> Result<Self, String> {
        let target = telemetry(options)?;
        let mut plan = missing_feedback_streams(&target, Instant::now());
        if hover_assessment && target.attitude_interval_s.is_none_or(|period| period > 1. / 42.)
            && !plan.iter().any(|(id, _)| *id == 31.) {
            plan.insert(0, (31., 20_000.));
        }
        let mut lease = Self { options, ids: Vec::new(), sequence: *sequence, generation: target.generation, uid: target.uid };
        for (id, interval) in plan {
            let sent = Instant::now();
            write(options, mavlink::command((options.system, options.component), 511,
                [id, interval, 0., 0., 0., 0., 0.], *sequence))?;
            lease.ids.push(id); *sequence = sequence.wrapping_add(1); lease.sequence = *sequence;
            loop {
                let current = telemetry(options)?;
                if !current.fresh(Instant::now()) || !current.hil || current.generation != lease.generation
                    || lease.uid.is_some_and(|uid| current.uid != Some(uid)) {
                    return Err("配置缺失反馈流期间飞控状态变化".into());
                }
                if let Some(ack) = current.acks.get(&511).filter(|ack| ack.at >= sent) {
                    if ack.result != 0 { return Err(format!("飞控拒绝反馈消息 {id} 的发送周期，结果 {}", ack.result)); }
                    break;
                }
                if sent.elapsed() > Duration::from_millis(1500) { return Err(format!("反馈消息 {id} 发送周期配置未确认")); }
                thread::sleep(Duration::from_millis(5));
            }
        }
        Ok(lease)
    }
}
impl Drop for TelemetryStreams<'_> {
    fn drop(&mut self) {
        if self.ids.is_empty() { return; }
        let Ok(target) = telemetry(self.options) else { return; };
        // Leave feedback running while airborne/armed. Deleting streams during
        // an exit-mode transition must not interrupt that vehicle's feedback.
        if target.armed || !target.fresh(Instant::now()) || !target.hil || target.generation != self.generation
            || self.uid.is_some_and(|uid| target.uid != Some(uid)) { return; }
        for id in &self.ids {
            let _ = write(self.options, mavlink::command((self.options.system, self.options.component), 511,
                [*id, 0., 0., 0., 0., 0., 0.], self.sequence));
            self.sequence = self.sequence.wrapping_add(1);
        }
    }
}

const VOLIRO_ATTITUDE: &str = "test/requirements/voliro-t-attitude";

fn validate_attitude_model(engine: &Engine, model: &str) -> Result<(), String> {
    if let Some(profile) = engine.value(VOLIRO_ATTITUDE) {
        if profile != 1. || !model.eq_ignore_ascii_case("voliro_t") {
            return Err("Voliro-T 姿态激励模板需要运行 voliro_t 仿真实例".into());
        }
        if engine.needs_vector_rates() || engine.needs_vector_switch() || engine.required_aux().into_iter().any(|needed| needed) {
            return Err("Voliro-T 手动/定高姿态激励使用普通主杆输入".into());
        }
    } else if (engine.needs_attitude() || engine.needs_vector_rates())
        && !["MorphQuad", "MorphQuadFlex"].iter().any(|name| model.eq_ignore_ascii_case(name))
        && !(engine.needs_vector_rates() && model.eq_ignore_ascii_case("RadialVectorQuad"))
    {
        return Err("姿态扫描支持 MorphQuad 和 MorphQuadFlex；RadialVectorQuad 使用矢量速率，Voliro-T 使用专用模板".into());
    }
    Ok(())
}

fn validate_voliro_start(engine: &Engine, telemetry: &Telemetry) -> Result<(), String> {
    if engine.value(VOLIRO_ATTITUDE) != Some(1.) {
        return Ok(());
    }
    let values = telemetry.values(Instant::now());
    let landed = values.get("test/fc/landed").copied();
    match (landed, telemetry.armed, engine.needs_manual_takeoff()) {
        (Some(0.), true, _) | (Some(1.), false, true) => Ok(()),
        (_, _, false) => Err("请先让 Voliro-T 仿真机起飞并稳定悬停，再开始姿态激励".into()),
        _ => Err("Voliro-T 需要确认地面已上锁或空中已解锁，再开始测试".into()),
    }
}

fn preflight(
    options: &Options,
    cancel: &AtomicBool,
    sequence: &mut u8,
    engine: &Engine,
    extra_parameters: &[&str],
) -> Result<(Telemetry, SimulatorState), String> {
    let vector_rates = engine.needs_vector_rates();
    let angles = engine.needs_attitude() || vector_rates;
    let manual_takeoff = engine.needs_manual_takeoff();
    let first = telemetry(options)?;
    if !first.fresh(Instant::now()) || !first.hil {
        return Err("飞控未确认 HIL 仿真模式或心跳已超时".into());
    }
    let scene = simulator(options.instance)?;
    validate_attitude_model(engine, &scene.model)?;
    let radial_vector_rates = vector_rates && scene.model.eq_ignore_ascii_case("RadialVectorQuad");
    // Legacy angle tests retain optional calibration reads. Heading templates
    // require fresh stick/rate/tilt calibration before any flight actions.
    let mut requested = preflight_parameter_names(angles);
    requested.extend_from_slice(extra_parameters);
    let mut required_parameters = if engine.needs_heading() { requested.clone() } else if engine.needs_recovery() { vec!["MPC_MAN_TILT_MAX","MPC_TILTMAX_AIR"] } else { vec![] };
    required_parameters.extend_from_slice(extra_parameters);
    if radial_vector_rates {
        requested.push("CA_AIRFRAME");
        required_parameters.push("CA_AIRFRAME");
    }
    let parameter_since = Instant::now();
    let bench = extra_parameters.contains(&hil_latency::PREFLIGHT_DISARM);
    for _ in 0..3 {
        if cancel.load(Ordering::Acquire) {
            return Err("操作已取消".into());
        }
        let sent = Instant::now();
        // The hardware parameter responder has a bounded pending queue. Space
        // read-only requests and retry only responses missing from this run;
        // sending the entire set in one burst can repeatedly lose one channel.
        let pending = pending_preflight_parameters(&requested, &telemetry(options)?, parameter_since);
        for name in pending {
            if cancel.load(Ordering::Acquire) { return Err("操作已取消".into()); }
            write(
                options,
                mavlink::request_param_named((options.system, options.component), name, *sequence),
            )?;
            *sequence = sequence.wrapping_add(1);
            thread::sleep(Duration::from_millis(35));
        }
        if bench {
            write(options, mavlink::command((options.system, options.component), 512, [245., 0., 0., 0., 0., 0., 0.], *sequence))?;
            *sequence = sequence.wrapping_add(1);
        }
        if angles || manual_takeoff {
            write(
                options,
                mavlink::command(
                    (options.system, options.component),
                    512,
                    [31., 0., 0., 0., 0., 0., 0.],
                    *sequence,
                ),
            )?;
            *sequence = sequence.wrapping_add(1);
            write(
                options,
                mavlink::command(
                    (options.system, options.component),
                    512,
                    [32., 0., 0., 0., 0., 0., 0.],
                    *sequence,
                ),
            )?;
            *sequence = sequence.wrapping_add(1);
        }
        let mut last_pose = sent;
        while sent.elapsed() < Duration::from_millis(700) {
            if cancel.load(Ordering::Acquire) {
                return Err("操作已取消".into());
            }
            if (angles || manual_takeoff) && last_pose.elapsed() >= Duration::from_millis(100) {
                for id in [31., 32., 33., 245.] {
                    write(
                        options,
                        mavlink::command(
                            (options.system, options.component),
                            512,
                            [id, 0., 0., 0., 0., 0., 0.],
                            *sequence,
                        ),
                    )?;
                    *sequence = sequence.wrapping_add(1);
                }
                last_pose = Instant::now();
            }
            let t = telemetry(options)?;
            if !t.fresh(Instant::now()) || !t.hil || t.generation != first.generation {
                return Err("飞控状态在预检查期间发生变化".into());
            }
            if angles && preflight_feedback(&t, Instant::now()).is_err() {
                thread::sleep(Duration::from_millis(10));
                continue;
            }
            if manual_takeoff && manual_takeoff_feedback(&t, Instant::now()).is_err() {
                thread::sleep(Duration::from_millis(10));
                continue;
            }
            if bench && !t.values(Instant::now()).contains_key("test/fc/landed") {
                thread::sleep(Duration::from_millis(10));
                continue;
            }
            if required_parameters.iter().any(|name| !t.params.get(*name).is_some_and(|p| p.2 >= parameter_since)) {
                thread::sleep(Duration::from_millis(10));
                continue;
            }
            if radial_vector_rates && t.params.get("CA_AIRFRAME").map(|p| p.0) != Some(18.) {
                return Err("RadialVectorQuad 姿态试验需要 PX4 分配器 CA_AIRFRAME=18".into());
            }
            let current = simulator(options.instance)?;
            if current.model != scene.model || current.epoch != scene.epoch {
                return Err("预检查期间仿真实例发生变化".into());
            }
            return Ok((t, current));
        }
    }
    let t = telemetry(options)?;
    if angles {
        preflight_feedback(&t, Instant::now())?;
    }
    if manual_takeoff {
        manual_takeoff_feedback(&t, Instant::now())?;
    }
    let missing:Vec<_> = required_parameters.iter().filter(|name| !t.params.get(**name).is_some_and(|p|p.2 >= parameter_since)).copied().collect();
    if !missing.is_empty() { return Err(format!("航向/回位测试参数未完成本次回读：{}",missing.join(", "))); }
    if bench && !t.values(Instant::now()).contains_key("test/fc/landed") {
        return Err("闭环台架测试未收到 PX4 落地状态，未发送控制指令".into());
    }
    Err("预检查期间飞控状态尚未就绪，未发送控制指令".into())
}
fn manual_takeoff_feedback(t: &Telemetry, now: Instant) -> Result<(), String> {
    let values = t.values(now);
    let missing: Vec<_> = ["landed", "relative-alt-m", "climb-rate-mps"]
        .into_iter()
        .filter(|key| !values.contains_key(&format!("test/fc/{key}")))
        .collect();
    if missing.is_empty() {
        if values.get("test/fc/landed") == Some(&1.) && values["test/fc/relative-alt-m"].abs() > 1. {
            return Err("地面相对高度不接近 0 m；模型与飞控高度参考未对齐，请在当前地面模型运行时重建飞控参考，未发送控制指令".into());
        }
        Ok(())
    } else {
        Err(format!(
            "手动油门起飞缺少最新反馈：{}，未发送控制指令",
            missing.join("、")
        ))
    }
}
fn pending_preflight_parameters<'a>(names: &[&'a str], t: &Telemetry, since: Instant) -> Vec<&'a str> {
    let mut pending = Vec::new();
    for &name in names {
        if !t.params.get(name).is_some_and(|p| p.2 >= since) && !pending.contains(&name) {
            pending.push(name);
        }
    }
    pending
}

#[cfg(test)]
#[test]
fn parameter_read_plan_requires_current_run_and_retries_only_missing() {
    let now = Instant::now();
    let mut t = Telemetry::default();
    t.params.insert("SYS_HITL".into(), (1., 6, now));
    t.params.insert("HIL_ACT_FUNC4".into(), (104., 6, now-Duration::from_millis(1)));
    let names = ["SYS_HITL", "HIL_ACT_FUNC4", "HIL_ACT_FUNC8", "HIL_ACT_FUNC4"];
    assert_eq!(pending_preflight_parameters(&names, &t, now), vec!["HIL_ACT_FUNC4", "HIL_ACT_FUNC8"]);
    t.params.insert("HIL_ACT_FUNC4".into(), (104., 6, now));
    assert_eq!(pending_preflight_parameters(&names, &t, now), vec!["HIL_ACT_FUNC8"]);
    t.params.insert("HIL_ACT_FUNC8".into(), (108., 6, now));
    assert!(pending_preflight_parameters(&names, &t, now).is_empty());
}

pub fn preflight_parameter_names(angles: bool) -> Vec<&'static str> {
    let mut names = Vec::new();
    if angles {
        names.extend(["MPC_MAN_TILT_MAX", "MPC_TILTMAX_AIR", "VEC_ATT_MAX", "VEC_REF_EN", "MPC_MAN_Y_MAX", "MAN_DEADZONE", "VEC_HEAD_RATE"]);
    }
    names
}
pub fn preflight_feedback(t: &Telemetry, now: Instant) -> Result<(), String> {
    let values = t.values(now);
    let mut missing = Vec::new();
    if attitude::quaternion(&values).is_err() {
        missing.push("ATTITUDE_QUATERNION（姿态四元数）");
    }
    if ["test/fc/local-x-m", "test/fc/local-y-m", "test/fc/local-vx-mps", "test/fc/local-vy-mps"]
        .iter()
        .any(|key| !values.contains_key(*key))
    {
        missing.push("LOCAL_POSITION_NED（本地位置）");
    }
    if missing.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "飞控遥测未就绪：{}缺失或过期；未发送控制指令",
            missing.join("、")
        ))
    }
}
fn update_attitude_mapping(engine: &mut Engine, t: &Telemetry) {
    let get = |name: &str| t.params.get(name).map(|p| p.0).filter(|v| v.is_finite());
    if let Some(limit) = get("MPC_MAN_TILT_MAX").filter(|v| *v > 0. && *v <= 180.) {
        engine.set("test/profile/manual-tilt-deg", limit);
    }
    let aux = if get("VEC_REF_EN") == Some(0.) {
        get("MPC_MAN_TILT_MAX")
    } else {
        get("VEC_ATT_MAX")
    };
    if let Some(limit) = aux.filter(|v| *v > 0. && *v <= 180.) {
        engine.set("test/profile/aux-angle-deg", limit);
    }
    for (name,path,min,max) in [("MPC_TILTMAX_AIR","altitude-tilt-deg",1.,89.),
        ("MPC_MAN_Y_MAX","yaw-max-rate-deg-s",1.,400.),("MAN_DEADZONE","stick-deadzone",0.,0.49),
        ("VEC_HEAD_RATE","vector-heading-rate-deg-s",1.,400.)] {
        if let Some(value) = get(name).filter(|v| (min..=max).contains(v)) { engine.set(&format!("test/profile/{path}"),value); }
    }
}
fn validate_script_parameters(engine: &Engine, t: &Telemetry) -> Result<(),String> {
    if engine.needs_vector_rates() && !receiver::configured(t, 0) {
        return Err("矢量速率模板需要 RC 来源（COM_RC_IN_MODE=0）".into());
    }
    let voliro_attitude = engine.value(VOLIRO_ATTITUDE) == Some(1.);
    if voliro_attitude && !t.params.get("CA_AIRFRAME").is_some_and(|p| p.0 == 17. && p.2.elapsed() < Duration::from_secs(5)) {
        return Err("Voliro-T 姿态激励需要回读确认 PX4 分配器 CA_AIRFRAME=17".into());
    }
    if let Some(expected) = engine.value("test/requirements/morphquad-servo-range-deg") {
        let read = |name:&str| t.params.get(name).filter(|p| p.0.is_finite() && p.2.elapsed() < Duration::from_secs(5))
            .map(|p| p.0).ok_or_else(|| format!("缺少本次参数回读 {name}"));
        for name in ["CA_MQ_ARANGE", "CA_MQ_BRANGE"] {
            let value = read(name)?;
            if !(1. ..=120.).contains(&expected) || (value - expected).abs() > 0.05 {
                return Err(format!("{name}={value}° 与此模板的仿真舵机行程 ±{expected}° 不匹配，未开始测试"));
            }
        }
        let rate=read("VEC_ATT_RATE")?;
        let deadzone=read("MAN_DEADZONE")?;
        if !(0. ..0.35).contains(&deadzone) || rate*(0.35-deadzone)/(1.-deadzone) <= 0.03_f64.to_degrees() {
            return Err("VEC_ATT_RATE 与 MAN_DEADZONE 的组合无法让 ±35% 杆量达到模板的角速度判据".into());
        }
        if read("VEC_ATT_MAX")? <= 3. {
            return Err("VEC_ATT_MAX 需大于模板的 ±3° 转动目标".into());
        }
    }
    if engine.needs_heading() {
        for name in ["MPC_MAN_TILT_MAX","MPC_TILTMAX_AIR","MPC_MAN_Y_MAX","MAN_DEADZONE","VEC_HEAD_RATE"] {
            if !t.params.get(name).is_some_and(|p| p.2.elapsed() < Duration::from_secs(5)) {
                return Err(format!("航向/回位测试缺少本次参数回读 {name}，未开始测试"));
            }
        }
    }
    if engine.needs_heading() || voliro_attitude {
        for (key,param) in [("manual-tilt-deg","MPC_MAN_TILT_MAX"),("altitude-tilt-deg","MPC_TILTMAX_AIR"),("vector-tilt-deg","VEC_ATT_MAX")] {
            if let Some(required) = engine.value(&format!("test/requirements/{key}")) {
                let actual = t.params.get(param).filter(|p| p.2.elapsed() < Duration::from_secs(5)).map(|p|p.0)
                    .ok_or_else(||format!("缺少本次参数回读 {param}"))?;
                if !required.is_finite() || required <= 0. || actual < required { return Err(format!("模板需要 {key}={required}°，当前 {param}={actual}°，未开始测试")); }
                if key == "vector-tilt-deg" && t.params.get("VEC_REF_EN").map(|p|p.0) != Some(1.) { return Err("矢量±120°模板需要 VEC_REF_EN=1".into()); }
            }
        }
    }
    if engine.needs_recovery() || engine.needs_heading() {
        for (name,min,max) in [("MPC_MAN_TILT_MAX",1.,89.),("MPC_TILTMAX_AIR",1.,89.)] {
            let value=t.params.get(name).filter(|p|p.2.elapsed()<Duration::from_secs(5)).map(|p|p.0).ok_or_else(||format!("回位缺少本次参数回读 {name}"))?;
            if !value.is_finite() || !(min..=max).contains(&value) {return Err(format!("回位参数 {name}={value} 无效"));}
        }
    }
    if engine.needs_heading() {
        for (name,min,max) in [("MPC_MAN_Y_MAX",1.,400.),("MAN_DEADZONE",0.,0.49),("VEC_HEAD_RATE",1.,400.)] {
            let value=t.params.get(name).map(|p|p.0).ok_or_else(||format!("缺少 {name}"))?;
            if !value.is_finite() || !(min..=max).contains(&value) {return Err(format!("航向参数 {name}={value} 无效"));}
        }
    }
    Ok(())
}
fn channel_profile(options: &Options, cancel: &AtomicBool, sequence: &mut u8, expected: &Telemetry, vector: bool, required_aux: [bool; 6], vector_rates: bool) -> Result<channels::RcProfile, String> {
    let since = Instant::now();
    let mut names = if options.rc_emulation { channels::receiver_parameter_names() } else { channels::parameter_names(vector) };
    if vector_rates {
        names.extend(["RC_MAP_VEC_ROLL", "RC_MAP_VEC_PITCH"].map(str::to_owned));
        names.extend(channels::VECTOR_RESERVED.map(str::to_owned));
    }
    if options.rc_emulation {
        write(options, mavlink::command((options.system, options.component), 512, [65., 0., 0., 0., 0., 0., 0.], *sequence))?;
        *sequence = sequence.wrapping_add(1);
    }
    let mut error = String::new();
    for _ in 0..3 {
        for name in &names {
            if cancel.load(Ordering::Acquire) { return Err("操作已取消".into()); }
            write(options, mavlink::request_param_named((options.system, options.component), name, *sequence))?;
            *sequence = sequence.wrapping_add(1);
            // Parameter reads share the simulator transport; bound the burst.
            thread::sleep(Duration::from_millis(4));
        }
        let until = Instant::now() + Duration::from_millis(700);
        while Instant::now() < until {
            if cancel.load(Ordering::Acquire) { return Err("操作已取消".into()); }
            let t = telemetry(options)?;
            if !t.fresh(Instant::now()) || !t.hil || !same_target(&t, expected) {
                return Err("读取通道映射期间身份或 HIL 链路失效".into());
            }
            let result = if options.rc_emulation { channels::RcProfile::receiver_with_vector_rates(&t, since, vector, required_aux, vector_rates) }
                else { channels::RcProfile::from_telemetry(&t, since, vector) };
            match result {
                Ok(profile) => return Ok(profile),
                Err(e) => error = e,
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
    Err(error)
}
struct Pending {
    command: Command,
    wire_id: u16,
    sent: Instant,
    accepted: bool,
    exit: bool,
    cancelled_at: Option<Instant>,
}
fn send_command(
    options: &Options,
    c: Command,
    t: &Telemetry,
    sequence: &mut u8,
    exit: bool,
) -> Result<Pending, String> {
    let (id, args) = match c.kind {
        1 => (400, [1., 0., 0., 0., 0., 0., 0.]),
        2 => {
            if t.values(Instant::now()).get("test/fc/landed") != Some(&1.) {
                return Err("上锁需要飞控最新落地状态确认".into());
            }
            (400, [0., 0., 0., 0., 0., 0., 0.])
        }
        3 => {
            if c.argument.fract() != 0. {
                return Err("模式代码须为整数".into());
            }
            (176, mavlink::mode_args(c.argument as u8)?)
        }
        4 => {
            if !(0.5..=1000.).contains(&c.argument) {
                return Err("起飞高度无效".into());
            }
            let values = t.values(Instant::now());
            let msl = values
                .get("test/fc/altitude-msl-m")
                .ok_or("起飞需要最新海拔高度")?;
            let relative = values
                .get("test/fc/relative-alt-m")
                .ok_or("起飞需要最新相对高度")?;
            (
                22,
                [
                    0.,
                    0.,
                    0.,
                    f32::NAN,
                    f32::NAN,
                    f32::NAN,
                    (msl + c.argument - relative) as f32,
                ],
            )
        }
        5 => (21, [0., 0., 0., f32::NAN, f32::NAN, f32::NAN, 0.]),
        _ => return Err("飞控指令类型无效".into()),
    };
    let sent = Instant::now();
    write(
        options,
        mavlink::command((options.system, options.component), id, args, *sequence),
    )?;
    *sequence = sequence.wrapping_add(1);
    Ok(Pending {
        command: c,
        wire_id: id,
        sent,
        accepted: false,
        exit,
        cancelled_at: None,
    })
}
fn confirmed(p: &mut Pending, t: &Telemetry) -> Result<bool, String> {
    if let Some(ack) = t.acks.get(&p.wire_id) {
        if ack.at >= p.sent && ack.command == p.wire_id {
            match ack.result {
                0 => p.accepted = true,
                5 => {}
                other => return Err(format!("飞控拒绝指令 {}，结果 {other}", p.wire_id)),
            }
        }
    }
    if !p.accepted {
        return Ok(false);
    }
    let now = Instant::now();
    let values = t.values(now);
    let fresh = |key: &str| {
        t.samples
            .get(key)
            .filter(|(_, at)| {
                *at >= p.sent && now.saturating_duration_since(*at) < Duration::from_millis(1500)
            })
            .map(|(value, _)| *value)
    };
    Ok(match p.command.kind {
        1 => fresh("test/fc/armed") == Some(1.),
        2 => fresh("test/fc/armed") == Some(0.),
        3 => fresh("test/fc/mode") == Some(p.command.argument),
        4 => {
            fresh("test/fc/relative-alt-m").is_some_and(|v| v >= p.command.argument - 0.5)
                && values.get("test/fc/landed") == Some(&0.)
        }
        5 => {
            if p.exit {
                fresh("test/fc/mode") == Some(8.)
            } else {
                fresh("test/fc/landed") == Some(1.)
            }
        }
        _ => false,
    })
}
fn same_target(current: &Telemetry, expected: &Telemetry) -> bool {
    current.generation == expected.generation
        && expected.uid.is_none_or(|uid| current.uid == Some(uid))
}
fn write_neutral(options: &Options, profile: Option<&channels::RcProfile>, values: [f64; 4], sequence: &mut u8) -> Result<(), String> {
    let bytes = if options.rc_emulation {
        let pwm = profile.ok_or("缺少遥控器输入映射，停止发送")?.receiver_values(values, [0.; 6], &[None; 18])?;
        mavlink::rc_channels((options.system, options.component), pwm, *sequence)
    } else { mavlink::manual(options.system, values, *sequence) };
    write(options, bytes)?;
    *sequence = sequence.wrapping_add(1);
    Ok(())
}
pub fn receiver_feedback_ready(t: &Telemetry, pwm: &[u16; 18], since: Instant, now: Instant) -> bool {
    t.rc_channels.as_ref().is_some_and(|(raw, at)| *at >= since && now.saturating_duration_since(*at) < Duration::from_millis(400) && raw == pwm)
        && t.rc_health.is_some_and(|(healthy, at)| healthy && at >= since && now.saturating_duration_since(at) < Duration::from_millis(1500))
}
fn prepare_receiver(options: &Options, cancel: &AtomicBool, snapshot: &Arc<Mutex<Snapshot>>, sequence: &mut u8,
    expected: &Telemetry, profile: &channels::RcProfile, neutral: [f64; 4], scene: &SimulatorState,
) -> Result<(), String> {
    record(snapshot, 0., "info", "准备模拟遥控器：持续中位/低油门输入，等待 RC 回传匹配及飞控遥控输入健康确认；脚本尚未开始");
    let pwm = profile.receiver_values(neutral, [0.; 6], &[None; 18])?;
    let started = Instant::now(); let mut stable = None;
    let mut last_input = started - Duration::from_secs(1); let mut last_heartbeat = last_input;
    while started.elapsed() < Duration::from_secs(6) {
        if cancel.load(Ordering::Acquire) { return Err("遥控器准备已取消，未执行脚本动作".into()); }
        let now = Instant::now(); let t = telemetry(options)?;
        if !t.fresh(now) || !t.hil || !same_target(&t, expected) || t.armed != expected.armed { return Err("遥控器准备期间身份、HIL、心跳或解锁状态变化，未执行脚本动作".into()); }
        let current = simulator(options.instance)?;
        if current.model != scene.model || current.epoch != scene.epoch { return Err("遥控器准备期间仿真实例发生变化".into()); }
        if now.duration_since(last_input) >= Duration::from_secs_f64(1. / options.rate_hz as f64) {
            write_neutral(options, Some(profile), neutral, sequence)?;last_input = now;
        }
        if now.duration_since(last_heartbeat) >= Duration::from_secs(1) {
            write(options,mavlink::encode(0,&[0,0,0,0,6,8,0,4,3],*sequence))?;
            *sequence=sequence.wrapping_add(1);last_heartbeat=now;
        }
        let ready = receiver_feedback_ready(&t, &pwm, started, now);
        if ready { stable.get_or_insert(now); } else { stable = None; }
        let held = stable.map(|at| now.duration_since(at).as_secs_f64()).unwrap_or(0.);
        if let Ok(mut s) = snapshot.lock() {
            s.values = t.values(now);
            s.rc = neutral;
            s.values.insert("test/receiver/ready".into(), (held >= 1.) as u8 as f64);
            s.values.insert("test/receiver/held-s".into(), held);
        }
        if held >= 1. { record(snapshot,0.,"info","模拟遥控器已就绪：RC 回传匹配，飞控遥控输入健康连续确认 1 秒；开始执行脚本");return Ok(()); }
        thread::sleep(Duration::from_millis(10));
    }
    Err("模拟遥控器未就绪：RC 回传不匹配、反馈过期或飞控尚未接受遥控输入；未执行脚本动作，也未请求解锁".into())
}
fn finish_landing(
    options: &Options, snapshot: &Arc<Mutex<Snapshot>>, sequence: &mut u8,
    time: f64, neutral: [f64; 4], expected: &Telemetry, landed_after: Instant, profile: Option<&channels::RcProfile>,
) -> Result<String, String> {
    record(snapshot,time,"info","已进入降落模式，继续保持输入链路，等待着陆与上锁确认");
    let started=Instant::now(); let mut last_input=started-Duration::from_secs(1);
    let mut last_heartbeat=last_input; let mut disarm:Option<Pending>=None;
    while started.elapsed()<Duration::from_secs(120) {
        let now=Instant::now();let t=telemetry(options)?;
        if !t.fresh(now) || !t.hil || !same_target(&t,expected) {return Err("降落确认期间飞控身份、心跳或 HIL 状态变化，未确认上锁".into());}
        let landed=t.samples.get("test/fc/landed").is_some_and(|(value,at)| *value==1. && *at>=landed_after && now.saturating_duration_since(*at)<Duration::from_millis(1500));
        if landed {
            if !t.armed {return Ok("已确认着陆并上锁，停止输入流".into());}
            if let Some(p)=disarm.as_mut() {
                if confirmed(p,&t)? {return Ok("已确认着陆并上锁，停止输入流".into());}
            } else {
                disarm=Some(send_command(options,Command{owner:"exit-disarm".into(),kind:2,argument:0.},&t,sequence,true)?);
            }
        }
        if now.duration_since(last_input)>=Duration::from_millis(20) {
            let mut rc=neutral;rc[3]=if landed {0.} else {0.5};
            write_neutral(options,profile,rc,sequence)?;last_input=now;
        }
        if now.duration_since(last_heartbeat)>=Duration::from_secs(1) {
            write(options,mavlink::encode(0,&[0,0,0,0,6,8,0,4,3],*sequence))?;*sequence=sequence.wrapping_add(1);last_heartbeat=now;
        }
        if let Ok(mut state)=snapshot.lock(){state.values=t.values(now);}
        thread::sleep(Duration::from_millis(10));
    }
    Err("等待着陆/上锁超过 120 秒；未发送强制上锁指令".into())
}

fn exit_policy(
    options: &Options,
    policy: &str,
    snapshot: &Arc<Mutex<Snapshot>>,
    sequence: &mut u8,
    time: f64,
    neutral: [f64; 4],
    expected: &Telemetry,
    uncertain_command: bool,
    profile: Option<&channels::RcProfile>,
) -> Result<String, String> {
    if options.dry_run {
        return Ok(format!("预演退出：{policy}"));
    }
    let t = telemetry(options).map_err(|_| "链路已失效，停止发送；退出状态未确认")?;
    if !options.rc_emulation && !receiver::configured(&t,1) {
        return Err("主输入选择已改变，停止发送；退出状态未确认".into());
    }
    if !t.fresh(Instant::now()) || !t.hil || !same_target(&t, expected) {
        return Err("心跳或 HIL 状态失效，停止发送；退出状态未确认".into());
    }
    write_neutral(options, profile, neutral, sequence)?;
    if policy == "release" {
        return Ok("已停止遥控输入流；后续行为由飞控输入失联配置决定".into());
    }
    // A fresh disarmed heartbeat needs no additional flight-mode command.
    if !t.armed && !uncertain_command {
        return Ok("飞控已上锁；停止输入流".into());
    }
    // PX4 filters stick derivatives over 0.1 s. Centering and requesting an
    // automatic mode in the same tick can cancel LAND as "pilot takeover".
    // Let that movement settle first, keeping the original protections active.
    let disarm = policy == "disarm";
    let neutral = [0., 0., 0., if disarm { 0. } else { 0.5 }];
    let centered_until = Instant::now() + Duration::from_millis(800);
    let ground_deadline = centered_until + Duration::from_secs(12);
    write(options, mavlink::encode(0, &[0,0,0,0,6,8,0,4,3], *sequence))?;
    *sequence = sequence.wrapping_add(1);
    loop {
        let now = Instant::now();
        let t = telemetry(options)?;
        if !t.fresh(now) || !t.hil || !same_target(&t, expected) || (disarm && !options.rc_emulation && !receiver::configured(&t, 1)) {
            return Err("退出回中期间身份、链路或输入源失效；退出状态未确认".into());
        }
        if !t.armed && !uncertain_command { return Ok("飞控已上锁；停止输入流".into()); }
        if now >= centered_until && (!disarm || t.values(now).get("test/fc/landed") == Some(&1.)) { break; }
        if now >= ground_deadline { return Err("已回零油门，未收到落地确认；退出状态未确认".into()); }
        write_neutral(options, profile, neutral, sequence)?;
        thread::sleep(Duration::from_millis(20));
    }
    let t = telemetry(options)?;
    let c = Command {
        owner: "exit".into(),
        kind: match policy { "land" => 5, "disarm" => 2, _ => 3 },
        argument: 4.,
    };
    let mut pending =
        send_command(options, c, &t, sequence, true).map_err(|e| format!("退出请求未确认：{e}"))?;
    let until = Instant::now() + Duration::from_secs(3);
    let mut last_neutral = Instant::now();
    while Instant::now() < until {
        if let Ok(t) = telemetry(options) {
            if !t.fresh(Instant::now()) || !t.hil || !same_target(&t, expected) || (disarm && !options.rc_emulation && !receiver::configured(&t, 1)) {
                break;
            }
            match confirmed(&mut pending, &t) {
                Ok(true) => {
                    if policy=="land" {return finish_landing(options,snapshot,sequence,time,neutral,expected,pending.sent,profile);}
                    if disarm { return Ok("飞控已上锁；停止输入流".into()); }
                    return Ok(format!("已确认退出模式：{policy}"));
                }
                Err(e) => return Err(format!("退出请求被拒绝：{e}")),
                _ => {}
            }
        }
        if last_neutral.elapsed() >= Duration::from_millis(50) {
            write_neutral(options, profile, neutral, sequence)?;
            last_neutral = Instant::now();
        }
        thread::sleep(Duration::from_millis(15));
    }
    record(
        snapshot,
        time,
        "error",
        "退出指令已发送，但未同时取得 ACK 与状态确认",
    );
    Err("退出结果未确认；已停止输入流".into())
}
fn run(
    script: xml::Script,
    options: Options,
    cancel: Arc<AtomicBool>,
    snapshot: &Arc<Mutex<Snapshot>>,
    trace: &Arc<Mutex<Vec<Trace>>>,
    progress_paths: &[String],
) {
    let hil_mode = script.properties.get(hil_latency::REQUIREMENT).copied();
    if hil_mode == Some(1.) {
        return hil_latency::run(script, &options, &cancel, snapshot, trace, progress_paths);
    }
    let powered_bench = hil_mode == Some(2.);
    let is_hover_assessment = script.properties.contains_key(hover_hq::REQUIREMENT);
    let hover_preparation = script.properties.get(hover_hq::REQUIREMENT) == Some(&2.);
    let mut sequence = 0u8;
    let mut engine = Engine::new(script);
    if is_hover_assessment && !hover_preparation {
        engine.set("test/rc/enabled", 1.);
        engine.set("test/rc/throttle-norm", 0.5);
    }
    let vector_rates = engine.needs_vector_rates();
    let mut extra_parameters = xcd20::parameters(&engine);
    if powered_bench { extra_parameters.push(hil_latency::PREFLIGHT_DISARM); }
    if vector_rates { extra_parameters.push("COM_RC_IN_MODE"); }
    if engine.value(VOLIRO_ATTITUDE).is_some() {
        extra_parameters.extend(["CA_AIRFRAME", "MPC_MAN_TILT_MAX", "MPC_TILTMAX_AIR"]);
    }
    if engine.value("test/requirements/morphquad-servo-range-deg").is_some() {
        extra_parameters.extend(["CA_MQ_ARANGE", "CA_MQ_BRANGE", "VEC_ATT_RATE", "MAN_DEADZONE", "VEC_ATT_MAX"]);
    }
    if !options.dry_run && !options.rc_emulation {
        if let Err(error)=engine.manual_control_compatible() {
            record(snapshot,0.,"error",&error);
            if let Ok(mut s) = snapshot.lock() {
                s.outcome = Some(report::Outcome::before_script("failed", error));
                s.finish("failed", "脚本不兼容，未发送控制指令");
            }
            return;
        }
    }
    let trace_interval = trace_interval_seconds(engine.script.end);
    engine.set("test/profile/manual-tilt-deg", 45.);
    engine.set("test/profile/aux-angle-deg", 120.);
    if options.dry_run {
        for (key,value) in [("altitude-tilt-deg",35.),("yaw-max-rate-deg-s",60.),("stick-deadzone",0.1),("vector-heading-rate-deg-s",20.)] {
            engine.set(&format!("test/profile/{key}"),value);
        }
    }
    engine.set("test/profile/rc-emulation", options.rc_emulation as u8 as f64);
    let mut first = Telemetry::default();
    let mut scene_origin = None;
    let mut rc_profile = None;
    let mut hil_probe_warned = false;
    if !options.dry_run {
        match preflight(
            &options,
            &cancel,
            &mut sequence,
            &engine,
            &extra_parameters,
        ).and_then(|(t, scene)| {
            if is_hover_assessment { hover_hq::Assessment::preflight(&options, &t, &scene, &cancel, hover_preparation)?; }
            if powered_bench { hil_latency::bench_preflight(&options, &t, &scene)?; }
            else { scene.warn_hil_probe(snapshot, 0., &mut hil_probe_warned); }
            validate_script_parameters(&engine,&t)?;
            validate_voliro_start(&engine, &t)?;
            if !options.rc_emulation { receiver::require_manual(&options,&t,&mut sequence,&cancel)?; }
            if options.rc_emulation {
                rc_profile = Some(channel_profile(&options, &cancel, &mut sequence, &t, engine.needs_vector_switch(), engine.required_aux(), vector_rates)?);
                let current = simulator(options.instance)?;
                if current.model != scene.model || current.epoch != scene.epoch {
                    return Err("读取通道配置期间仿真实例发生变化".into());
                }
            }
            xcd20::preflight(&engine,&t,options.instance)?;
            Ok((t, scene))
        }) {
            Ok((t, scene)) => {
                let peer = link()
                    .lock()
                    .ok()
                    .and_then(|s| s.peer)
                    .map(|p| p.to_string())
                    .unwrap_or_default();
                if let Ok(mut s) = snapshot.lock() {
                    s.binding = Some(Binding {
                        session_id: options.session_id.unwrap_or_default(),
                        system: options.system,
                        component: options.component,
                        instance: options.instance,
                        peer,
                        hardware_uid: t.uid.map(|uid| format!("{uid:016x}")),
                        model: scene.model.clone(),
                        scene_epoch: scene.epoch,
                        firmware_version: t.flight_sw_version,
                    });
                }
                first = t;
                if engine.needs_manual_takeoff()
                    && first.values(Instant::now()).get("test/fc/landed") == Some(&0.)
                {
                    engine.set("test/rc/throttle-norm", 0.5);
                }
                if engine.needs_attitude() {
                    update_attitude_mapping(&mut engine, &first);
                }
                scene_origin = Some(scene);
            }
            Err(e) => {
                record(snapshot, 0., "error", &e);
                if let Ok(mut s) = snapshot.lock() {
                    let status = if cancel.load(Ordering::Acquire) {
                        "stopped"
                    } else {
                        "failed"
                    };
                    s.outcome = Some(report::Outcome::before_script(status, e));
                    s.finish(status, "预检查未通过，未发送控制指令");
                }
                return;
            }
        }
    }
    if !options.dry_run {
        let neutral = [0.,0.,0.,if first.values(Instant::now()).get("test/fc/landed") == Some(&1.) && !first.armed {0.} else {engine.value("test/rc/throttle-norm").unwrap_or(0.5)}];
        let prepared=if options.rc_emulation { prepare_receiver(&options,&cancel,snapshot,&mut sequence,&first,rc_profile.as_ref().expect("receiver profile validated"),neutral,scene_origin.as_ref().expect("scene validated")) }
            else { receiver::prepare_manual(&options,&cancel,snapshot,&mut sequence,&first,neutral) };
        if let Err(error) = prepared {
            record(snapshot,0.,"error",&error);
            if let Ok(mut s) = snapshot.lock() {
                s.status = "exiting".into();
            }
            let exit_policy_name = if powered_bench { "release" } else { &options.on_abort };
            let exit = exit_policy(&options,exit_policy_name,snapshot,&mut sequence,0.,neutral,&first,false,rc_profile.as_ref());
            let outcome = if cancel.load(Ordering::Acquire) { "stopped" } else { "failed" };
            record(snapshot, 0., if exit.is_ok() { "info" } else { "error" }, exit.as_ref().unwrap_or_else(|e| e));
            if let Ok(mut s) = snapshot.lock() {
                s.outcome = Some(report::Outcome::after_script(outcome, error, exit_policy_name, false, exit.is_ok()));
                s.finish(outcome, exit.unwrap_or_else(|e| e));
                s.values.insert("test/receiver/ready".into(),0.);
            }
            return;
        }
        engine.set("test/receiver/ready",1.);
    }
    record(
        snapshot,
        0.,
        "info",
        if options.dry_run {
            "离线预演：使用示例飞控状态，不发送设备指令"
        } else {
            if options.rc_emulation { "目标、HIL 及仿真实例已确认，使用校准后的完整 RC 帧模拟遥控器" }
            else { "目标、HIL 及仿真实例已确认，开始测试" }
        },
    );
    let started = Instant::now();
    let mut hover = (is_hover_assessment && !hover_preparation).then(|| (hover_hq::Assessment::new(started), 0.));
    if let Ok(mut s) = snapshot.lock() {
        let elapsed = s.run_elapsed_now();
        if let Some(progress) = s.progress.as_mut() {
            progress.script_started_at = Some(elapsed);
        }
    }
    let mut last_send = Instant::now() - Duration::from_secs(1);
    let mut last_heartbeat = last_send;
    let mut last_identity_request = last_send;
    let mut pending: Option<Pending> = None;
    let mut processed = BTreeSet::new();
    let mut simulated = BTreeMap::<String, (Command, Instant)>::new();
    let mut fake = BTreeMap::from([
        ("test/fc/armed".into(), 1.),
        ("test/fc/hil".into(), 1.),
        ("test/fc/mode".into(), 3.),
        ("test/fc/relative-alt-m".into(), 5.),
        ("test/fc/altitude-msl-m".into(), 100.),
        ("test/fc/roll-abs-deg".into(), 2.),
        ("test/fc/pitch-abs-deg".into(), 1.),
        ("test/fc/landed".into(), 0.),
        ("test/fc/groundspeed-mps".into(), 0.),
        ("test/fc/climb-rate-mps".into(), 0.),
        ("test/fc/q1".into(), 1.),
        ("test/fc/q2".into(), 0.),
        ("test/fc/q3".into(), 0.),
        ("test/fc/q4".into(), 0.),
        ("test/fc/roll-rate-rad-s".into(), 0.),
        ("test/fc/pitch-rate-rad-s".into(), 0.),
        ("test/fc/yaw-rate-rad-s".into(), 0.),
        ("test/fc/local-x-m".into(), 0.),
        ("test/fc/local-y-m".into(), 0.),
        ("test/fc/local-z-m".into(), -5.),
        ("test/fc/local-vx-mps".into(), 0.),
        ("test/fc/local-vy-mps".into(), 0.),
    ]);
    let preview_voliro_takeoff =
        options.dry_run && engine.value(VOLIRO_ATTITUDE) == Some(1.) && engine.needs_manual_takeoff();
    if options.dry_run && engine.needs_manual_takeoff() && !preview_voliro_takeoff {
        engine.set("test/rc/throttle-norm", 0.5);
    }
    let preview_ground_hover = options.dry_run &&
        engine.value("test/requirements/ground-hover-cycle") == Some(1.);
    if powered_bench || preview_voliro_takeoff || preview_ground_hover {
        fake.insert("test/fc/armed".into(), 0.);
        fake.insert("test/fc/landed".into(), 1.);
        fake.insert("test/fc/relative-alt-m".into(), 0.);
    }
    if preview_voliro_takeoff {
        fake.insert("test/fc/local-z-m".into(), 0.);
    }
    let mut bench = powered_bench.then(hil_latency::BenchCapture::default);
    let mut restore_disarm_timeout = None;
    let mut outcome = "passed";
    let mut reason = String::new();
    let mut last_sim_time = scene_origin.as_ref().map(|s| s.time);
    let mut last_progress = Instant::now();
    let mut last_trace = -1.;
    let structured = engine.properties.contains_key("test/runtime/complete");
    let result = (|| -> Result<(), String> {
        // Stream subscriptions avoid a 50 Hz REQUEST_MESSAGE / ACK exchange
        // competing with the HIL sensor/actuator traffic on the shared link.
        let _streams = if options.dry_run { None } else { Some(TelemetryStreams::start(&options, &mut sequence, is_hover_assessment)?) };
        if let Some(origin) = scene_origin.as_ref().filter(|_| hover.is_some()) {
            hover_hq::Assessment::prepare_hover(&options, &first, origin, &cancel, &mut sequence)?;
        }
        if powered_bench && !options.dry_run {
            let original = first.params.get(hil_latency::PREFLIGHT_DISARM).ok_or("未读取 PX4 解锁后自动上锁超时")?.0 as f32;
            if let Some(timeout) = hil_latency::DisarmTimeout::for_duration(original, engine.script.end) {
                // The set may reach PX4 even if its readback is lost. Always try to restore.
                restore_disarm_timeout = Some(timeout.original);
                hil_latency::set_disarm_timeout(&options, &first, &mut sequence, timeout.temporary)?;
                record(snapshot, 0., "info", format!("台架期间 {} 临时延长到 {} s，原值 {} s", hil_latency::PREFLIGHT_DISARM, timeout.temporary, timeout.original));
            }
        }
        loop {
            if cancel.load(Ordering::Acquire) {
                outcome = "stopped";
                reason = "用户终止测试".into();
                break;
            }
            let now = Instant::now();
            let mut time = started.elapsed().as_secs_f64() * if options.dry_run { 4. } else { 1. };
            let mut bench_timing = None;
            let mut hil_link_metrics = [None; HIL_LINK_METRICS.len()];
            let t = if options.dry_run {
                None
            } else {
                let t = telemetry(&options)?;
                if !t.fresh(now)
                    || !t.hil
                    || t.generation != first.generation
                    || first.uid.is_some_and(|uid| Some(uid) != t.uid)
                {
                    return Err("飞控失联、重启、身份或 HIL 状态发生变化".into());
                }
                if first.uid.is_none() {
                    first.uid = t.uid;
                }
                if vector_rates && !receiver::configured(&t,0) { return Err("COM_RC_IN_MODE 不再选择 RC 来源，停止测试".into()); }
                if !options.rc_emulation && !receiver::configured(&t,1) { return Err("COM_RC_IN_MODE 不再选择 MAVLink 主输入，停止测试".into()); }
                let scene = simulator(options.instance)?;
                let origin = scene_origin.as_ref().unwrap();
                if is_hover_assessment && scene.hil_probe_enabled {
                    return Err("检测到台架闭环延迟探测，已停止悬停品质激励".into());
                }
                if scene.model != origin.model
                    || scene.epoch != origin.epoch
                    || scene.time + 1e-6 < last_sim_time.unwrap_or(scene.time)
                {
                    return Err("仿真实例或时钟已重置".into());
                }
                if scene.time > last_sim_time.unwrap_or(scene.time) + 1e-6 {
                    last_progress = now;
                }
                if now.duration_since(last_progress) > Duration::from_secs(2) {
                    return Err("仿真时间停止推进".into());
                }
                last_sim_time = Some(scene.time);
                if options.clock == "simulation" {
                    time = scene.time - origin.time;
                }
                if powered_bench {
                    bench_timing = Some(hil_latency::bench_timing(&scene, origin)?);
                } else {
                    scene.warn_hil_probe(snapshot, time, &mut hil_probe_warned);
                    hil_link_metrics = scene.hil_link_metrics;
                }
                Some(t)
            };
            if started.elapsed().as_secs_f64() > xml::MAX_TEST_SECONDS {
                return Err("测试真实运行时长超过上限".into());
            }
            if engine.needs_attitude() {
                if let Some(t) = &t {
                    update_attitude_mapping(&mut engine, t);
                }
            }
            engine
                .properties
                .retain(|key, _| !key.starts_with("test/fc/"));
            for (key, value) in t
                .as_ref()
                .map(|v| v.values(now))
                .unwrap_or_else(|| fake.clone())
            {
                engine.set(&key, value);
            }
            engine.properties.retain(|key,_|!key.starts_with("test/sim/"));
            if !options.dry_run {for (key,value) in xcd20::values(&engine,options.instance)?{engine.set(&key,value);}}
            xcd20::derived(&mut engine);
            engine.set("test/runtime/ready", 1.);
            if let Some(p) = pending.as_mut() {
                if engine.value(&format!("{}/request", p.command.owner)) != Some(1.)
                    && p.cancelled_at.is_none()
                {
                    p.cancelled_at = Some(now);
                }
                if confirmed(p, t.as_ref().unwrap())? {
                    let owner = p.command.owner.clone();
                    engine.set(&format!("{owner}/status"), 1.);
                    pending = None;
                } else if p
                    .cancelled_at
                    .is_some_and(|at| now.duration_since(at) > Duration::from_secs(3))
                {
                    return Err("已取消分支的飞控指令结果未确认，终止后续状态指令".into());
                }
            }
            if options.dry_run {
                let complete: Vec<_> = simulated
                    .iter()
                    .filter(|(_, (_, at))| now.duration_since(*at) >= Duration::from_millis(100))
                    .map(|(key, _)| key.clone())
                    .collect();
                for key in complete {
                    let (c, _) = simulated.remove(&key).unwrap();
                    match c.kind {
                        1 => {
                            fake.insert("test/fc/armed".into(), 1.);
                        }
                        2 => {
                            fake.insert("test/fc/armed".into(), 0.);
                        }
                        3 => {
                            fake.insert("test/fc/mode".into(), c.argument);
                        }
                        4 => {
                            fake.insert("test/fc/relative-alt-m".into(), c.argument);
                            fake.insert("test/fc/landed".into(), 0.);
                            if preview_ground_hover { fake.insert("test/fc/mode".into(), 4.); }
                        }
                        5 => {
                            fake.insert("test/fc/landed".into(), 1.);
                        }
                        _ => {}
                    }
                    if powered_bench {
                        for field in ["test/fc/mode", "test/fc/armed"] {
                            engine.set(field, fake[field]);
                        }
                    }
                    engine.set(&format!("{key}/status"), 1.);
                }
            }
            if let Some(bench) = &mut bench {
                bench.tick(&mut engine, bench_timing, time, now, t.as_ref(), &options, &mut sequence, snapshot)?;
            }
            engine.tick(time)?;
            if preview_voliro_takeoff && engine.value("test/altitude/takeoff") == Some(1.) {
                // Preview advances to the requested hover height using example feedback.
                if let Some(height) = engine.value("test/altitude/target-m") {
                    fake.insert("test/fc/landed".into(), 0.);
                    fake.insert("test/fc/relative-alt-m".into(), height);
                    fake.insert("test/fc/altitude-msl-m".into(), 100. + height);
                    fake.insert("test/fc/local-z-m".into(), -height);
                }
            }
            if cancel.load(Ordering::Acquire) {
                outcome = "stopped";
                reason = "用户终止测试".into();
                break;
            }
            for message in &engine.messages {
                record(snapshot, time, "info", message);
            }
            if engine.failed() {
                let mut detail = format!(
                    "脚本失败：{}",
                    engine
                        .messages
                        .last()
                        .cloned()
                        .unwrap_or_else(|| "条件或指令未满足".into())
                );
                if let Some(summary) = bench.as_ref().and_then(|bench| bench.sample_summary()) {
                    detail.push_str(&format!("。{summary}"));
                }
                return Err(detail);
            }
            if hover_preparation && hover.is_none() && engine.done() && pending.is_none() && simulated.is_empty() {
                if let Some(origin) = scene_origin.as_ref() {
                    hover_hq::Assessment::prepare_hover(&options, &first, origin, &cancel, &mut sequence)?;
                }
                let started_at = Instant::now();
                let time_offset = started_at.duration_since(started).as_secs_f64() * if options.dry_run { 4. } else { 1. };
                hover = Some((hover_hq::Assessment::new(started_at), time_offset));
                continue;
            }
            let inputs = engine.inputs()?;
            let rc = match hover.as_mut() {
                Some((assessment, start_time)) => assessment.update(time - *start_time, now, t.as_ref(), &cancel)?,
                None => engine.rc()?,
            };
            if powered_bench { hil_latency::BenchCapture::verify_output(&engine, rc)?; }
            // Offline auto mapping uses simulated RC8; live runs always use
            // RC_MAP_VECTOR_SW read from the bound controller.
            let (aux, channel_values, manual_buttons) = if options.rc_emulation || options.dry_run {
                let (vector, rate_channels) = rc_profile.as_ref()
                    .map(|p|(p.vector_channel,p.vector_rate_channels)).unwrap_or((8,[13,14,9]));
                let (aux,channels)=engine.mapped_channel_outputs(vector, rate_channels)?;
                (aux,channels,0)
            } else { let (aux,buttons)=engine.manual_outputs()?;(aux,[None;18],buttons) };
            let pwm = if !options.dry_run && options.rc_emulation {
                Some(rc_profile.as_ref().ok_or("缺少 RC 通道校准")?.receiver_values(rc, aux, &channel_values)?)
            } else { None };
            let commands = engine.commands()?;
            if !inputs.is_empty() && (pending.is_some() || !simulated.is_empty()) {
                return Err("飞控状态指令与打杆动作重叠".into());
            }
            if commands
                .iter()
                .filter(|c| !processed.contains(&c.owner))
                .count()
                > 1
            {
                return Err("并行分支同时改变飞控状态，请将飞控指令串行排列".into());
            }
            for c in commands {
                if processed.contains(&c.owner) {
                    continue;
                }
                if !simulated.is_empty() {
                    return Err("并行飞控状态指令冲突".into());
                }
                if let Some(old) = &pending {
                    if engine.value(&format!("{}/request", old.command.owner)) == Some(1.) {
                        return Err("并行飞控状态指令冲突".into());
                    }
                    continue;
                }
                if !inputs.is_empty() {
                    return Err("飞控状态指令与打杆动作重叠".into());
                }
                processed.insert(c.owner.clone());
                if powered_bench {
                    let armed = engine.value("test/fc/armed");
                    if c.kind == 1 && (engine.value("test/fc/landed") != Some(1.) || engine.value("test/fc/mode") != Some(1.) || rc != [0.; 4] || armed != Some(0.)) {
                        return Err("闭环台架解锁需要手动模式、落地、已上锁与零油门".into());
                    }
                    if c.kind == 2 && armed == Some(0.) {
                        engine.set(&format!("{}/status", c.owner), 1.);
                        continue;
                    }
                }
                if options.dry_run {
                    simulated.insert(c.owner.clone(), (c, now));
                } else {
                    pending = Some(send_command(
                        &options,
                        c,
                        t.as_ref().unwrap(),
                        &mut sequence,
                        false,
                    )?);
                }
            }
            let mut values: BTreeMap<_, _> = engine
                .properties
                .iter()
                .filter(|(k, _)| {
                    k.starts_with("test/fc/")
                        || k.starts_with("test/output/")
                        || k.starts_with("test/receiver/")
                        || k.starts_with("test/altitude/")
                        || (k.starts_with("test/manual/") && !k.ends_with("/status"))
                        || (k.starts_with("test/attitude/") && !k.ends_with("/status"))
                        || (k.starts_with("test/heading/") && !k.ends_with("/status"))
                        || k.starts_with("test/reference/")
                        || k.starts_with("test/hil/")
                })
                .map(|(k, v)| (k.clone(), *v))
                .collect();
            values.extend(HIL_LINK_METRICS.into_iter().zip(hil_link_metrics).filter_map(|((_, path), value)| {
                value.map(|value| (path.to_owned(), value))
            }));
            if let Ok(mut s) = snapshot.lock() {
                s.status = "running".into();
                s.elapsed = time;
                s.real_elapsed = started.elapsed().as_secs_f64();
                s.rc = rc;
                if let Some((assessment, start_time)) = &hover {
                    s.hover_assessment = Some(assessment.status(options.instance, time - *start_time));
                }
                let elapsed = s.run_elapsed_now();
                s.active_blocks = if let Some(progress) = s.progress.as_mut() {
                    progress.update_completed(&engine, progress_paths, elapsed);
                    progress.active_nodes = engine.active_flow_nodes().map(str::to_owned).collect();
                    engine::block_ids(progress.active_nodes.iter().map(String::as_str))
                } else {
                    engine.active_blocks()
                };
                s.values = values.clone();
                if let Some(binding) = s.binding.as_mut() {
                    if binding.hardware_uid.is_none() {
                        binding.hardware_uid = first.uid.map(|uid| format!("{uid:016x}"));
                    }
                    if binding.firmware_version.is_none() {
                        binding.firmware_version = t.as_ref().and_then(|telemetry| telemetry.flight_sw_version);
                    }
                }
            }
            if time - last_trace >= trace_interval {
                if let Ok(mut points) = trace.lock() {
                    if points.len() < 40000 {
                        points.push(Trace { time, rc, values });
                    }
                }
                last_trace = time;
            }
            if !hover_preparation && engine.done() && pending.is_none() && simulated.is_empty() {
                break;
            }
            if hover.as_ref().is_some_and(|(assessment, _)| assessment.finished()) { break; }
            if time > engine.script.end {
                if is_hover_assessment { return Err("悬停飞行品质评估超过时限".into()); }
                if pending.is_some() || !simulated.is_empty() {
                    return Err("脚本结束时仍有飞控指令未取得 ACK 与状态双确认".into());
                }
                if structured {
                    return Err("脚本运行到 end，流程尚未完成".into());
                }
                break;
            }
            if !options.dry_run {
                if now.duration_since(last_heartbeat) >= Duration::from_secs(1) {
                    write(
                        &options,
                        mavlink::encode(0, &[0, 0, 0, 0, 6, 8, 0, 4, 3], sequence),
                    )?;
                    sequence = sequence.wrapping_add(1);
                    last_heartbeat = now;
                }
                if now.duration_since(last_identity_request) >= Duration::from_secs(5) {
                    write(&options, mavlink::command((options.system, options.component), 512,
                        [148., 0., 0., 0., 0., 0., 0.], sequence))?;
                    sequence = sequence.wrapping_add(1); last_identity_request = now;
                    if !options.rc_emulation || vector_rates { receiver::query(&options,&mut sequence,true)?; }
                }
                if engine.value("test/rc/enabled") == Some(1.)
                    && now.duration_since(last_send)
                        >= Duration::from_secs_f64(1. / options.rate_hz as f64)
                {
                    if !options.rc_emulation {
                        let sent = Instant::now();
                        write(&options, mavlink::manual_with_buttons(options.system, rc, aux, manual_buttons, sequence))?;
                        if let Some((assessment, _)) = &mut hover { assessment.sent(sent, rc); }
                        sequence = sequence.wrapping_add(1);
                    }
                    if let Some(pwm) = pwm {
                        write(&options, mavlink::rc_channels((options.system, options.component), pwm, sequence))?;
                        sequence = sequence.wrapping_add(1);
                    }
                    last_send = now;
                }
            }
            thread::sleep(Duration::from_millis(5));
        }
        Ok(())
    })();
    if let Err(e) = result {
        outcome = "failed";
        reason = e;
    }
    if !reason.is_empty() {
        record(
            snapshot,
            engine.time,
            if outcome == "failed" { "error" } else { "info" },
            &reason,
        );
    }
    let execution_status = outcome;
    if let Ok(mut s) = snapshot.lock() {
        s.status = "exiting".into();
        s.elapsed = engine.time;
        let elapsed = s.run_elapsed_now();
        if let Some(progress) = s.progress.as_mut() {
            progress.update_completed(&engine, progress_paths, elapsed);
            progress.script_finished_at = Some(elapsed);
            progress.active_nodes.clear();
        }
        let completed = s.progress.as_ref().map(|progress| progress.completed_at.clone()).unwrap_or_default();
        for (index, (stage, path)) in s.report_stages.iter_mut().zip(progress_paths).enumerate() {
            let base = path.strip_suffix("/done").unwrap_or(path);
            stage.state = if engine.value(path) == Some(1.) {
                report::StageState::Completed
            } else if engine.value(&format!("{base}/started")) == Some(1.) {
                report::StageState::Incomplete
            } else {
                report::StageState::NotRun
            };
            stage.completed_at = completed.get(index).copied();
        }
        s.values.retain(|k, _| !k.starts_with("test/output/"));
        s.active_blocks.clear();
        s.rc = [
            0.,
            0.,
            0.,
            if powered_bench { 0. } else { engine.value("test/rc/throttle-norm").unwrap_or(0.5) },
        ];
    }
    let neutral = [
        0.,
        0.,
        0.,
        if powered_bench { 0. }
        else if engine.needs_manual_takeoff() && engine.value("test/fc/landed") == Some(0.) {
            0.5
        } else {
            engine.value("test/rc/throttle-norm").unwrap_or(0.5)
        },
    ];
    // A stopped script cannot retract a command already accepted by the FC.
    // Drain its result before choosing the exit mode, and never treat an older
    // disarmed heartbeat as proof that a pending arm had no effect.
    let mut uncertain_command = false;
    if !options.dry_run {
        if let Some(p) = pending.as_mut() {
            let until = Instant::now() + Duration::from_secs(3);
            let mut resolved = false;
            while Instant::now() < until {
                let Ok(t) = telemetry(&options) else {
                    break;
                };
                if !t.fresh(Instant::now()) || !t.hil || !same_target(&t, &first) {
                    break;
                }
                match confirmed(p, &t) {
                    Ok(true) => {
                        resolved = true;
                        break;
                    }
                    Err(e) => {
                        record(snapshot, engine.time, "error", e);
                        resolved = true;
                        break;
                    }
                    _ => {}
                }
                if write_neutral(&options, rc_profile.as_ref(), neutral, &mut sequence).is_err() {
                    break;
                }
                thread::sleep(Duration::from_millis(50));
            }
            if !resolved {
                uncertain_command = true;
                outcome = "failed";
                record(
                    snapshot,
                    engine.time,
                    "error",
                    "退出时在途飞控指令结果未确认",
                );
            }
        }
    }
    let policy = if outcome == "passed" {
        &options.on_finish
    } else {
        &options.on_abort
    };
    let observed_policy = if powered_bench { "disarm" } else { policy };
    let mut exit = exit_policy(
        &options,
        observed_policy,
        snapshot,
        &mut sequence,
        engine.time,
        neutral,
        &first,
        uncertain_command,
        rc_profile.as_ref(),
    );
    let confirmed_exit = exit.is_ok() && !uncertain_command;
    if let Some(original) = restore_disarm_timeout {
        match hil_latency::set_disarm_timeout(&options, &first, &mut sequence, original) {
            Ok(()) => record(snapshot, engine.time, "info", format!("已恢复 {}={} s", hil_latency::PREFLIGHT_DISARM, original)),
            Err(error) => {
                let previous = exit.unwrap_or_else(|message| message);
                exit = Err(format!("{previous}。{error}，原值恢复未确认"));
            }
        }
    }
    if exit.is_err() {
        outcome = "failed";
    }
    record(snapshot, engine.time, if exit.is_ok() { "info" } else { "error" }, exit.as_ref().unwrap_or_else(|e| e));
    if let Ok(mut s) = snapshot.lock() {
        if let Some((assessment, start_time)) = &mut hover {
            let _ = assessment.harvest();
            s.hover_assessment = Some(assessment.status(options.instance, engine.time - *start_time));
        }
        s.outcome = Some(report::Outcome::after_script(execution_status, reason, observed_policy, options.dry_run, confirmed_exit));
        s.finish(outcome, exit.unwrap_or_else(|e| e));
        s.real_elapsed = started.elapsed().as_secs_f64();
    }
}

#[tauri::command]
pub async fn flight_test_validate(source: String) -> Result<serde_json::Value, String> {
    crate::run_blocking(move||{let script=xml::parse(&source)?;Ok(serde_json::json!({"name":script.name,"events":script.events.len(),"properties":script.properties.len(),"end":script.end}))}).await
}
#[tauri::command]
pub async fn flight_test_start(
    app: tauri::AppHandle,
    source: String,
    options: Options,
    progress_roots: Option<Vec<String>>,
    report_metadata: Option<report::Metadata>,
) -> Result<Snapshot, String> {
    let directory = report::directory(&app);
    crate::run_blocking(move || {
        start_run(source, options, progress_roots, Some((directory, report_metadata.unwrap_or_default())))
    }).await
}
#[tauri::command]
pub fn flight_test_status() -> Snapshot {
    status()
}
#[tauri::command]
pub async fn flight_test_rc_source_status(options: Options) -> Result<receiver::SourceStatus, String> {
    crate::run_blocking(move || receiver::status(options)).await
}
#[tauri::command]
pub async fn flight_test_rc_source_select(options: Options, source: u8) -> Result<receiver::SourceStatus, String> {
    crate::run_blocking(move || receiver::select(options, source)).await
}
#[tauri::command]
pub async fn flight_test_stop(id: Option<u64>) -> Result<Snapshot, String> {
    crate::run_blocking(move || stop(id)).await
}
#[tauri::command]
pub fn flight_test_report() -> Result<serde_json::Value, String> {
    let (snapshot, source, options, trace, trace_interval) = {
        let c = controller().lock().map_err(|e| e.to_string())?;
        if running() {
            return Err("请在测试退出完成后保存记录".into());
        }
        (c.snapshot.clone(), c.source.clone(), c.options.clone(), c.trace.clone(), c.trace_interval_seconds)
    };
    let mut snapshot = snapshot.lock().map_err(|e| e.to_string())?.clone();
    let trace = trace.lock().map_err(|e| e.to_string())?;
    let archive_id = snapshot.archive.take().map(|archive| archive.id);
    serde_json::to_value(report::Record::new(&source, options.as_ref(), &snapshot, &trace, trace_interval, archive_id.as_deref()))
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod link_recovery_tests {
    use super::*;
    #[test]
    fn abandoned_forwarding_is_recoverable_after_heartbeat_timeout() {
        let now = Instant::now();
        let mut s = Link { session: 9, bound_at: Some(now), connected: true, forwarded: true, ..Default::default() };
        assert_eq!(s.stale_session(now), None, "do not reclaim a connection still waiting for its first heartbeat");
        assert_eq!(s.stale_session(now + Duration::from_secs(5)), Some(9));
        s.telemetry.heartbeat = Some(now + Duration::from_secs(4));
        assert_eq!(s.stale_session(now + Duration::from_secs(5)), None, "fresh heartbeat owns its session");
        assert_eq!(s.stale_session(now + Duration::from_secs(9)), Some(9));
        s.connected = false;
        assert_eq!(s.stale_session(now + Duration::from_secs(5)), Some(9));
        s.forwarded = false;
        assert_eq!(s.stale_session(now + Duration::from_secs(9)), None, "do not reclaim another transport type");
    }
}

#[cfg(test)]
mod takeoff_reference_tests {
    use super::*;
    #[test]
    fn grounded_takeoff_rejects_stale_home_height_before_arming() {
        let mut t = Telemetry::default(); let now = Instant::now();
        let mut hb = vec![0; 9]; hb[5] = 12; hb[6] = 32;
        t.ingest(&mavlink::Frame { id: 0, system: 1, component: 1, payload: hb, signed: false }, now);
        let mut p = vec![0; 28]; p[16..20].copy_from_slice(&(-174_000_i32).to_le_bytes());
        t.ingest(&mavlink::Frame { id: 33, system: 1, component: 1, payload: p.clone(), signed: false }, now);
        t.ingest(&mavlink::Frame { id: 245, system: 1, component: 1, payload: vec![0, 1], signed: false }, now);
        assert!(manual_takeoff_feedback(&t, now).unwrap_err().contains("高度参考未对齐"));
        p[16..20].copy_from_slice(&0_i32.to_le_bytes());
        t.ingest(&mavlink::Frame { id: 33, system: 1, component: 1, payload: p, signed: false }, now);
        manual_takeoff_feedback(&t, now).unwrap();
    }
}

#[cfg(test)]
mod feedback_plan_tests {
    use super::*;
    #[test]
    fn active_hil_probe_is_advisory_and_logged_once() {
        let snapshot = Arc::new(Mutex::new(Snapshot::default()));
        let mut frame = serde_json::json!({"model":"MorphQuad", "state":"running", "age_ms":0, "timestamp":5});
        let mut warned = false;
        let scene = SimulatorState::from_frame(&frame).unwrap();
        scene.warn_hil_probe(&snapshot, 0., &mut warned);
        assert!(!warned);
        frame["hil_closed_loop_probe_enabled"] = serde_json::json!(true);
        let scene = SimulatorState::from_frame(&frame).unwrap();
        scene.warn_hil_probe(&snapshot, 1., &mut warned);
        scene.warn_hil_probe(&snapshot, 2., &mut warned);
        assert!(warned);
        let snapshot = snapshot.lock().unwrap();
        assert_eq!(snapshot.logs.len(), 1);
        assert_eq!(snapshot.logs[0].level, "warning");
        assert_eq!(snapshot.logs[0].time, 1.);
    }

    #[test]
    fn reuse_default_streams_and_fill_only_stale_feedback() {
        let now = Instant::now(); let mut target = Telemetry::default();
        assert_eq!(missing_feedback_streams(&target, now).len(), 4);
        for key in ["q1", "local-vx-mps", "relative-alt-m", "landed"] {
            target.samples.insert(format!("test/fc/{key}"), (0., now));
        }
        assert!(missing_feedback_streams(&target, now).is_empty());
        target.samples.insert("test/fc/q1".into(), (1., now-Duration::from_millis(150)));
        assert_eq!(missing_feedback_streams(&target, now), vec![(31., 20_000.)]);
    }
}

#[cfg(test)]
mod four_mode_parameter_tests {
    use super::*;
    #[test]
    fn current_parameters_are_required_before_full_template_actions() {
        let e=Engine::new(xml::parse(include_str!("../../../examples/flight-tests/morphquad-attitude/10_four_mode_complete.xml")).unwrap());
        let now=Instant::now();let mut t=Telemetry::default();
        for (name,value) in [("MPC_MAN_TILT_MAX",60.),("MPC_TILTMAX_AIR",20.),("COM_RC_IN_MODE",0.),("CA_MQ_ARANGE",35.),("CA_MQ_BRANGE",35.),("VEC_ATT_RATE",20.),("VEC_ATT_MAX",20.),("MPC_MAN_Y_MAX",120.),("MAN_DEADZONE",0.1),("VEC_HEAD_RATE",20.)] {t.params.insert(name.into(),(value,0,now));}
        validate_script_parameters(&e,&t).unwrap();
        t.params.get_mut("MPC_TILTMAX_AIR").unwrap().0=19.;assert!(validate_script_parameters(&e,&t).unwrap_err().contains("20"));
        t.params.get_mut("MPC_TILTMAX_AIR").unwrap().0=20.;
        t.params.get_mut("CA_MQ_ARANGE").unwrap().0=160.;assert!(validate_script_parameters(&e,&t).unwrap_err().contains("CA_MQ_ARANGE"));
        t.params.get_mut("CA_MQ_ARANGE").unwrap().0=35.;t.params.get_mut("COM_RC_IN_MODE").unwrap().0=1.;
        assert!(validate_script_parameters(&e,&t).unwrap_err().contains("COM_RC_IN_MODE"));
        t.params.get_mut("COM_RC_IN_MODE").unwrap().0=0.;t.params.get_mut("MAN_DEADZONE").unwrap().2=now-Duration::from_secs(6);assert!(validate_script_parameters(&e,&t).unwrap_err().contains("MAN_DEADZONE"));
        t.params.get_mut("MAN_DEADZONE").unwrap().2=now;t.params.get_mut("MPC_MAN_Y_MAX").unwrap().0=0.;assert!(validate_script_parameters(&e,&t).unwrap_err().contains("MPC_MAN_Y_MAX"));
    }

    #[test]
    fn morphquad_flex_uses_the_morphquad_vector_rate_template() {
        let engine = Engine::new(xml::parse(include_str!(
            "../../../examples/flight-tests/morphquad-attitude/15_roll_level_90.xml"
        )).unwrap());
        assert!(engine.needs_vector_rates());
        validate_attitude_model(&engine, "MorphQuad").unwrap();
        validate_attitude_model(&engine, "MorphQuadFlex").unwrap();
        assert!(validate_attitude_model(&engine, "UnknownFlex").is_err());
    }

    #[test]
    fn voliro_ground_start_requires_a_manual_takeoff_and_a_disarmed_aircraft() {
        let mut engine = Engine::new(xml::parse(include_str!("../../../examples/flight-tests/voliro-t/VoliroT_ManualAltitudeAttitude.xml")).unwrap());
        let now = Instant::now();
        let mut telemetry = Telemetry::default();
        validate_voliro_start(&engine, &telemetry).unwrap_err();
        telemetry.samples.insert("test/fc/landed".into(), (1., now));
        validate_voliro_start(&engine, &telemetry).unwrap();
        telemetry.armed = true;
        validate_voliro_start(&engine, &telemetry).unwrap_err();
        telemetry.samples.insert("test/fc/landed".into(), (0., now));
        validate_voliro_start(&engine, &telemetry).unwrap();

        engine.properties.retain(|path, _| !path.ends_with("/height-climb-max-mps"));
        validate_voliro_start(&engine, &telemetry).unwrap();
        telemetry.armed = false;
        telemetry.samples.insert("test/fc/landed".into(), (1., now));
        assert!(validate_voliro_start(&engine, &telemetry).unwrap_err().contains("起飞并稳定悬停"));
    }

    #[test]
    fn voliro_attitude_requires_the_matching_model_and_current_tilt_limits() {
        let engine = Engine::new(xml::parse(include_str!("../../../examples/flight-tests/voliro-t/VoliroT_ManualAltitudeAttitude.xml")).unwrap());
        assert!(engine.needs_attitude());
        assert!(validate_attitude_model(&engine, "MorphQuad").is_err());
        validate_attitude_model(&engine, "voliro_t").unwrap();
        let now = Instant::now();
        let mut telemetry = Telemetry::default();
        for (name, value) in [("CA_AIRFRAME", 17.), ("MPC_MAN_TILT_MAX", 30.), ("MPC_TILTMAX_AIR", 89.)] {
            telemetry.params.insert(name.into(), (value, 0, now));
        }
        validate_script_parameters(&engine, &telemetry).unwrap();
        telemetry.params.get_mut("MPC_MAN_TILT_MAX").unwrap().0 = 20.;
        assert!(validate_script_parameters(&engine, &telemetry).unwrap_err().contains("MPC_MAN_TILT_MAX"));
        telemetry.params.get_mut("MPC_MAN_TILT_MAX").unwrap().0 = 30.;
        telemetry.params.get_mut("MPC_TILTMAX_AIR").unwrap().0 = 20.;
        assert!(validate_script_parameters(&engine, &telemetry).unwrap_err().contains("MPC_TILTMAX_AIR"));
        telemetry.params.get_mut("MPC_TILTMAX_AIR").unwrap().0 = 89.;
        telemetry.params.get_mut("CA_AIRFRAME").unwrap().2 = now - Duration::from_secs(6);
        assert!(validate_script_parameters(&engine, &telemetry).unwrap_err().contains("CA_AIRFRAME"));
    }
}
