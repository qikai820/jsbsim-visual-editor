use quick_xml::events::{BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer, XmlVersion};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::fs;
use std::net::UdpSocket;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::collections::{HashSet, VecDeque};
use std::io::{ErrorKind, Read, Seek, SeekFrom, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const MAX_RATE_HZ: u16 = 200;
const DEFAULT_RATE_HZ: u16 = 50;
const HISTORY_SECONDS: f64 = 300.0;
const HISTORY_MAX_BYTES: usize = 32 * 1024 * 1024;
const REPLAY_BATCH_BYTES: usize = 8192;
const LIVE_LAYOUT: &str = "layout-v2.xml";

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    running: bool,
    ready: bool,
    sent: u64,
    received: u64,
    dropped: u64,
    error: Option<String>,
    log_path: Option<String>,
    last_packet_age_ms: Option<u64>,
    rate_hz: u16,
}
#[derive(Default)]
struct Sampler {
    last_sent: Option<Instant>,
    pending: Map<String, Value>,
}
impl Sampler {
    fn next(&mut self, value: Value, now: Instant, rate_hz: u16) -> Option<Value> {
        if rate_hz == 0 { return Some(value); }
        let time = value["time"].clone();
        if let Some(values) = value["values"].as_object() {
            self.pending.extend(values.clone());
        }
        let interval = Duration::from_secs_f64(1.0 / f64::from(rate_hz));
        if self.last_sent.is_some_and(|last| now.duration_since(last) < interval) {
            return None;
        }
        self.last_sent = Some(now);
        Some(json!({"time": time, "values": std::mem::take(&mut self.pending)}))
    }
}
#[derive(Default)]
struct History {
    samples: VecDeque<(f64, Vec<u8>)>,
    bytes: usize,
    sampler: Sampler,
}
impl History {
    fn push(&mut self, time: f64, bytes: Vec<u8>) {
        self.bytes += bytes.len();
        self.samples.push_back((time, bytes));
        while self.bytes > HISTORY_MAX_BYTES || self.samples.front()
            .is_some_and(|(oldest, _)| time - oldest > HISTORY_SECONDS) {
            if let Some((_, old)) = self.samples.pop_front() { self.bytes -= old.len(); }
        }
    }
}
struct Session {
    child: Child,
    socket: UdpSocket,
    started: Instant,
    status_path: PathBuf,
    log_path: PathBuf,
    sent: u64,
    dropped: u64,
    error: Option<String>,
    last_packet: Option<Instant>,
}
pub struct Bridge {
    session: Mutex<Option<Session>>,
    history: Mutex<History>,
    started: Instant,
    rate_hz: Mutex<u16>,
    queue_dropped: AtomicU64,
}
impl Default for Bridge {
    fn default() -> Self {
        Self { session: Mutex::new(None), history: Mutex::new(History::default()),
            started: Instant::now(), rate_hz: Mutex::new(DEFAULT_RATE_HZ),
            queue_dropped: AtomicU64::new(0) }
    }
}
pub fn global() -> &'static Bridge {
    static BRIDGE: OnceLock<Bridge> = OnceLock::new();
    BRIDGE.get_or_init(Bridge::default)
}

// The recorder runs first on the telemetry receiver. A full or slow plotting
// queue can lose plot samples, but it can never stall that receiver or its
// independent JSONL writer.
pub fn submit(raw: &[u8]) {
    static QUEUE: OnceLock<Option<mpsc::SyncSender<Vec<u8>>>> = OnceLock::new();
    let sender = QUEUE.get_or_init(|| {
        let (sender, receiver) = mpsc::sync_channel::<Vec<u8>>(4096);
        std::thread::Builder::new().name("plotjuggler-forward".into())
            .spawn(move || {
                for raw in receiver {
                    if let Ok(payload) = serde_json::from_slice::<Value>(&raw) {
                        global().forward(&payload);
                    }
                }
            })
            .ok().map(|_| sender)
    });
    if let Some(sender) = sender {
        if sender.try_send(raw.to_vec()).is_err() {
            global().queue_dropped.fetch_add(1, Ordering::Relaxed);
        }
    } else {
        global().queue_dropped.fetch_add(1, Ordering::Relaxed);
    }
}

fn series_path(path: &str) -> String {
    let path = path.trim_start_matches('/');
    match path {
        "altitude_m" | "latitude_deg" | "longitude_deg" | "airspeed_mps" | "groundspeed_mps"
        | "vertical_speed_mps" | "roll_deg" | "pitch_deg" | "yaw_deg" => {
            return format!("flight/{path}");
        }
        "actuator_rate_hz" | "autopilot" | "base_mode" | "board_id" | "custom_mode"
        | "heartbeat_age_ms" | "heartbeat_count" | "network_local_port" | "usb_product_id"
        | "usb_vendor_id" | "vehicle_type" => return format!("hil/flight_controller/{path}"),
        "capture_monotonic_us" | "command" | "display_rate_hz" | "request_id" | "task_generation"
        | "task_offset" | "task_top_protocol" | "task_total" | "tree_generation" | "tree_offset"
        | "tree_total" | "wall_time_s" | "xml_diagnostics" => return format!("diagnostics/{path}"),
        "task_top/fdm_avg_ms" => return "fdm/average_ms".into(),
        _ => {}
    }

    let Some((root, tail)) = path.split_once('/') else {
        return format!("model/{path}");
    };
    match root {
        "fdm" | "monitor" => path.into(),
        "simulation" => format!("fdm/simulation/{tail}"),
        "task_top" => {
            if let Some(metric) = tail.strip_prefix("fdm_") {
                format!("fdm/{metric}")
            } else if tail.starts_with("simulation_") {
                format!("fdm/simulation/{tail}")
            } else {
                format!("system/{tail}")
            }
        }
        "lpwork_profile" => format!("system/{path}"),
        _ => {
            if let Some(link) = tail.strip_prefix("jsbsim/hil/")
                .filter(|_| !root.is_empty() && root.bytes().all(|byte| byte.is_ascii_digit()))
            {
                format!("hil/{root}/{link}")
            } else {
                format!("model/{path}")
            }
        }
    }
}

// Only actual values in this packet become samples. Never forward the UI's
// cached/merged tree, which would fabricate repeated samples for sparse slices.
fn flatten(path: &str, value: &Value, output: &mut Map<String, Value>) {
    match value {
        Value::Number(_) => { output.insert(series_path(path), value.clone()); }
        Value::Object(fields) => {
            for (key, value) in fields {
                let key = key.trim_start_matches('/');
                let next = if path.is_empty() { key.to_owned() } else { format!("{path}/{key}") };
                flatten(&next, value, output);
            }
        }
        Value::Array(values) => {
            for (index, value) in values.iter().enumerate() {
                // Top task order changes each second. PID is the series identity.
                let key = if path == "task_top/tasks" {
                    let Some(pid) = value.get("pid").and_then(Value::as_u64) else { continue; };
                    format!("pid_{pid}")
                } else { index.to_string() };
                flatten(&format!("{path}/{key}"), value, output);
            }
        }
        _ => {}
    }
}
fn packet(payload: &Value, time: f64) -> Option<Value> {
    let mut values = Map::new();
    for (key, value) in payload.as_object()? {
        let path = match key.as_str() {
            "properties" => "",
            "timestamp" => "simulation/time_s",
            other => other,
        };
        flatten(path, value, &mut values);
    }
    if values.is_empty() { None } else { Some(json!({"time": time, "values": values})) }
}

fn migrate_layout(xml: &[u8]) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let mut reader = Reader::from_reader(xml);
    let mut derived_names = HashSet::new();
    loop {
        match reader.read_event()? {
            Event::Start(element) | Event::Empty(element)
                if matches!(element.name().as_ref(), b"snippet" | b"script") =>
            {
                if let Some(name) = element.try_get_attribute("name")? {
                    derived_names.insert(name.decoded_and_normalized_value(
                        XmlVersion::Implicit1_0, reader.decoder(),
                    )?.into_owned());
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }

    let migrate_name = |name: &str| {
        if name.is_empty() || derived_names.contains(name) { name.to_owned() } else { series_path(name) }
    };
    let rewrite_curve = |element: BytesStart<'_>, decoder| -> Result<BytesStart<'static>, quick_xml::Error> {
        let has_axes = element.try_get_attribute("curve_x")?.is_some();
        let mut rewritten = BytesStart::new("curve");
        for attr in element.attributes() {
            let attr = attr?;
            match attr.key.as_ref() {
                b"curve_x" | b"curve_y" | b"name" if attr.key.as_ref() != b"name" || !has_axes => {
                    let name = attr.decoded_and_normalized_value(XmlVersion::Implicit1_0, decoder)?;
                    let key = std::str::from_utf8(attr.key.as_ref()).expect("ASCII curve attribute");
                    rewritten.push_attribute((key, migrate_name(&name).as_str()));
                }
                _ => rewritten.push_attribute(attr),
            }
        }
        Ok(rewritten)
    };

    let mut reader = Reader::from_reader(xml);
    let mut writer = Writer::new(Vec::with_capacity(xml.len()));
    let mut additional_sources = false;
    loop {
        let event = reader.read_event()?;
        match event {
            Event::Start(element) if element.name().as_ref() == b"curve" => {
                writer.write_event(Event::Start(rewrite_curve(element, reader.decoder())?))?;
            }
            Event::Empty(element) if element.name().as_ref() == b"curve" => {
                writer.write_event(Event::Empty(rewrite_curve(element, reader.decoder())?))?;
            }
            Event::Start(element) if element.name().as_ref() == b"linked_source"
                || (additional_sources && element.name().as_ref().starts_with(b"v")) =>
            {
                let end = element.to_end();
                let content = reader.read_text(end.name())?;
                let text = content.xml10_content()?;
                let name = quick_xml::escape::unescape(text.trim())?;
                writer.write_event(Event::Start(element.borrow()))?;
                writer.write_event(Event::Text(BytesText::new(&migrate_name(&name))))?;
                writer.write_event(Event::End(end))?;
            }
            Event::Eof => break,
            other => {
                match &other {
                    Event::Start(element) if element.name().as_ref() == b"additional_sources" => additional_sources = true,
                    Event::End(element) if element.name().as_ref() == b"additional_sources" => additional_sources = false,
                    _ => {}
                }
                writer.write_event(other)?;
            }
        }
    }
    Ok(writer.into_inner())
}

fn live_layout_path(directory: &Path) -> Result<PathBuf, String> {
    let path = directory.join(LIVE_LAYOUT);
    if path.is_file() { return Ok(path); }
    let previous = match fs::read(directory.join("layout.xml")) {
        Ok(previous) => previous,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(path),
        Err(error) => return Err(format!("无法读取旧实时曲线布局：{error}")),
    };
    let migrated = migrate_layout(&previous).map_err(|error| format!("无法迁移实时曲线布局：{error}"))?;
    let mut temporary = tempfile::NamedTempFile::new_in(directory).map_err(|error| error.to_string())?;
    temporary.write_all(&migrated).map_err(|error| error.to_string())?;
    if let Err(error) = temporary.persist_noclobber(&path) {
        if error.error.kind() != ErrorKind::AlreadyExists { return Err(error.to_string()); }
    }
    Ok(path)
}

fn executable() -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Some(path) = std::env::var_os("JSBSIM_PLOTJUGGLER_BIN") { candidates.push(PathBuf::from(path)); }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() { candidates.push(parent.join("plotjuggler/bin/plotjuggler")); }
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.toolchains/plotjuggler-build/bin/plotjuggler"));
    for path in candidates {
        if path.is_file() { return path.canonicalize().map_err(|e| e.to_string()); }
    }
    Err("未找到集成版 PlotJuggler，请先运行 integrations/plotjuggler/build.sh。".into())
}

pub fn open_log(file: &Path, directory: &Path) -> Result<String, String> {
    let file = file.canonicalize().map_err(|e| format!("无法读取日志: {e}"))?;
    if !file.is_file() || !file.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("mcap")) {
        return Err("请选择 MCAP 日志文件".into());
    }
    let mut magic = [0u8; 8];
    let mut footer = [0u8; 8];
    fs::File::open(&file).and_then(|mut input| {
        input.read_exact(&mut magic)?;
        input.seek(SeekFrom::End(-8))?;
        input.read_exact(&mut footer)
    }).map_err(|e| format!("无法读取 MCAP 文件头或文件尾: {e}"))?;
    let expected_magic = [0x89, b'M', b'C', b'A', b'P', b'0', 0x0d, 0x0a];
    if magic != expected_magic || footer != expected_magic {
        return Err("MCAP 文件头或文件尾无效，日志可能未写完或已经损坏".into());
    }
    let executable = executable()?;
    let plugins = executable.parent().ok_or("PlotJuggler 路径无效")?;
    if !plugins.join("libJSBSimMcap.so").is_file() {
        return Err("缺少 PlotJuggler 日志插件，请重新运行 integrations/plotjuggler/build.sh。".into());
    }
    let checker = plugins.join("JSBSimMcapCheck");
    if !checker.is_file() {
        return Err("缺少 MCAP 校验程序，请重新运行 integrations/plotjuggler/build.sh。".into());
    }
    let checked = Command::new(&checker).arg(&file).output()
        .map_err(|error| format!("无法校验 MCAP 日志：{error}"))?;
    if !checked.status.success() {
        let detail = String::from_utf8_lossy(&checked.stderr);
        return Err(format!("MCAP 日志数据损坏或没有可读取的消息：{}", detail.trim()));
    }
    fs::create_dir_all(directory.join("config")).map_err(|e| e.to_string())?;
    static NEXT_LOG: AtomicU64 = AtomicU64::new(0);
    let sequence = NEXT_LOG.fetch_add(1, Ordering::Relaxed);
    let log_path = directory.join(format!("log-view-{}-{sequence}.log", std::process::id()));
    let log = fs::File::create(&log_path).map_err(|e| e.to_string())?;
    Command::new(&executable)
        .args(["--nosplash", "--datafile"]).arg(&file)
        .args(["--window_title", "JSBSim · MCAP 日志", "--plugin_folders"])
        .arg(plugins)
        .args(["--enabled_plugins", "libJSBSimMcap;libPublisherCSV;libToolboxFFT;libToolboxLuaEditor;libToolboxQuaternion;libPublisherVideoViewer"])
        .env("XDG_CONFIG_HOME", directory.join("config"))
        .stdin(Stdio::null()).stdout(log.try_clone().map_err(|e| e.to_string())?).stderr(log)
        .spawn().map_err(|e| format!("无法启动 PlotJuggler 日志窗口: {e}"))?;
    Ok(file.to_string_lossy().into_owned())
}
impl Bridge {
    pub fn start(&self, directory: &Path) -> Result<Status, String> {
        let rate_hz = *self.rate_hz.lock().unwrap();
        let mut guard = self.session.lock().unwrap();
        if let Some(session) = guard.as_mut() {
            if session.child.try_wait().map_err(|e| e.to_string())?.is_none() {
                fs::write(session.status_path.with_extension("focus"), b"focus").map_err(|e| e.to_string())?;
                return Ok(session.status(rate_hz));
            }
        }
        let executable = executable()?;
        let plugins = executable.parent().ok_or("PlotJuggler 路径无效")?;
        for plugin in ["libJSBSimLive.so", "libPublisherCSV.so", "libToolboxFFT.so",
                       "libToolboxLuaEditor.so", "libToolboxQuaternion.so"] {
            if !plugins.join(plugin).is_file() {
                return Err(format!("缺少 PlotJuggler 插件 {plugin}，请重新构建集成版 PlotJuggler。"));
            }
        }
        fs::create_dir_all(directory).map_err(|e| e.to_string())?;
        let layout_path = live_layout_path(directory)?;
        let status_path = directory.join(format!("status-{}.json", std::process::id()));
        if status_path.exists() { fs::remove_file(&status_path).map_err(|e| e.to_string())?; }
        let log_path = directory.join("plotjuggler.log");
        let log = fs::File::create(&log_path).map_err(|e| e.to_string())?;
        // Let the OS select a free local destination instead of using the board's port.
        let reservation = UdpSocket::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
        let destination = reservation.local_addr().map_err(|e| e.to_string())?;
        let socket = UdpSocket::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
        socket.set_nonblocking(true).map_err(|e| e.to_string())?;
        let port = destination.port();
        drop(reservation);
        socket.connect(destination).map_err(|e| e.to_string())?;
        let child = Command::new(&executable)
            // A failed OpenGL context leaves the plots blank even while telemetry is arriving.
            .args(["--nosplash", "--disable_opengl", "--start_streamer", "--buffer_size", "300",
                   "--window_title", "JSBSim · PlotJuggler", "--plugin_folders"])
            .arg(plugins)
            .args(["--enabled_plugins", "libJSBSimLive;libPublisherCSV;libToolboxFFT;libToolboxLuaEditor;libToolboxQuaternion;libPublisherVideoViewer"])
            .env("JSBSIM_PLOTJUGGLER_PORT", port.to_string())
            .env("JSBSIM_PLOTJUGGLER_STATUS", &status_path)
            .env("JSBSIM_PLOTJUGGLER_LAYOUT", &layout_path)
            .env("XDG_CONFIG_HOME", directory.join("config"))
            .stdin(Stdio::null()).stdout(log.try_clone().map_err(|e| e.to_string())?).stderr(log)
            .spawn().map_err(|e| format!("无法启动 PlotJuggler: {e}"))?;
        *guard = Some(Session { child, socket, started: Instant::now(), status_path, log_path,
            sent: 0, dropped: 0, error: None, last_packet: None });
        // Wait until the plugin has bound its socket. The plotting worker may
        // queue live packets meanwhile; the recorder never waits for us.
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let status = guard.as_mut().unwrap().status(rate_hz);
            if status.ready { break; }
            if !status.running || Instant::now() >= deadline {
                let session = guard.as_mut().unwrap();
                let _ = session.child.kill();
                let _ = session.child.wait();
                return Err(status.error.unwrap_or_else(|| "PlotJuggler 数据插件未就绪".into()));
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        // Reopen with the same recent time axis and samples, including FDM
        // metrics received before the window was opened or while it was closed.
        guard.as_mut().unwrap().replay(&self.history.lock().unwrap());
        Ok(guard.as_mut().unwrap().status(rate_hz))
    }
    pub fn status(&self) -> Status {
        let rate_hz = *self.rate_hz.lock().unwrap();
        let queued = self.queue_dropped.load(Ordering::Relaxed);
        self.session.lock().unwrap().as_mut().map(|session| {
            let mut status = session.status(rate_hz);
            status.dropped += queued;
            status
        }).unwrap_or(Status { rate_hz, dropped: queued, ..Status::default() })
    }
    pub fn set_rate(&self, rate_hz: u16) -> Result<Status, String> {
        if rate_hz > MAX_RATE_HZ { return Err(format!("发送频率须为 0～{MAX_RATE_HZ} Hz，0 表示逐包发送")); }
        let mut current = self.rate_hz.lock().unwrap();
        if *current != rate_hz {
            *current = rate_hz;
            let _session = self.session.lock().unwrap();
            self.history.lock().unwrap().sampler = Sampler::default();
        }
        drop(current);
        Ok(self.status())
    }
    pub fn forward(&self, payload: &Value) {
        let rate_hz = *self.rate_hz.lock().unwrap();
        let mut guard = self.session.lock().unwrap();
        let now = Instant::now();
        let time = self.started.elapsed().as_secs_f64();
        let Some(value) = packet(payload, time) else { return; };
        let mut history = self.history.lock().unwrap();
        let Some(value) = history.sampler.next(value, now, rate_hz) else { return; };
        let bytes = serde_json::to_vec(&value).unwrap_or_default();
        if bytes.is_empty() { return; }
        history.push(time, bytes.clone());
        drop(history);
        if let Some(session) = guard.as_mut() {
            if matches!(session.child.try_wait(), Ok(None)) { session.send(&bytes, 1); }
        }
    }
}
impl Session {
    fn send(&mut self, bytes: &[u8], samples: u64) {
        match self.socket.send(bytes) {
            Ok(_) => { self.sent += samples; self.last_packet = Some(Instant::now()); self.error = None; }
            Err(e) => { self.dropped += samples; self.error = Some(format!("遥测转发失败: {e}")); }
        }
    }

    fn replay(&mut self, history: &History) {
        let mut batch = b"{\"batch\":[".to_vec();
        let mut count = 0;
        for (_, sample) in &history.samples {
            if count > 0 && batch.len() + sample.len() + 2 > REPLAY_BATCH_BYTES {
                batch.extend_from_slice(b"]}");
                self.send(&batch, count);
                std::thread::sleep(Duration::from_millis(1));
                batch = b"{\"batch\":[".to_vec();
                count = 0;
            }
            if count > 0 { batch.push(b','); }
            batch.extend_from_slice(sample);
            count += 1;
        }
        if count > 0 {
            batch.extend_from_slice(b"]}");
            self.send(&batch, count);
        }
    }

    fn status(&mut self, rate_hz: u16) -> Status {
        let running = match self.child.try_wait() {
            Ok(None) => true,
            Ok(Some(exit)) => {
                if !exit.success() { self.error = Some(format!("PlotJuggler 已退出 ({exit})，详情见运行日志。")); }
                false
            }
            Err(e) => { self.error = Some(e.to_string()); false }
        };
        let report = fs::read(&self.status_path).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
        let ready = running && report.as_ref().and_then(|v| v["ready"].as_bool()).unwrap_or(false);
        let error = if running && !ready && self.started.elapsed().as_secs() > 15 {
            Some("PlotJuggler 数据插件未就绪，请检查运行日志。".into())
        } else { self.error.clone() };
        Status { running, ready, sent: self.sent,
            received: report.as_ref().and_then(|v| v["received"].as_u64()).unwrap_or(0),
            dropped: self.dropped, last_packet_age_ms: self.last_packet.map(|time| time.elapsed().as_millis() as u64),
            error, log_path: Some(self.log_path.to_string_lossy().into_owned()), rate_hz }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sparse_packets_keep_sampling_and_task_identity() {
        let a = packet(&json!({"timestamp": 9.0, "properties": {"/attitude/phi-deg": 3.0}}), 12.0).unwrap();
        let b = packet(&json!({"timestamp": 0.0, "properties": {"/position/h-sl-ft": 8.0}}), 13.0).unwrap();
        assert_eq!(a["values"]["model/attitude/phi-deg"], 3.0);
        assert!(b["values"].get("model/attitude/phi-deg").is_none());
        assert_eq!(b["time"], 13.0);
        assert_eq!(b["values"]["fdm/simulation/time_s"], 0.0);
        let tasks = packet(&json!({"task_top":{"tasks":[{"pid":42,"load":70},{"pid":8,"load":20}]}}), 1.0).unwrap();
        let reordered = packet(&json!({"task_top":{"tasks":[{"pid":8,"load":30},{"pid":42,"load":10}]}}), 2.0).unwrap();
        assert_eq!(tasks["values"]["system/tasks/pid_42/load"], 70);
        assert_eq!(reordered["values"]["system/tasks/pid_42/load"], 10);
        let fdm = packet(&json!({"kind":"task_top","task_top":{
            "fdm_run_ms":1.25,"fdm_avg_ms":1.10,"fdm_max_ms":2.0,"fdm_samples":10
        }}), 3.0).unwrap();
        assert_eq!(fdm["values"]["fdm/run_ms"], 1.25);
        assert_eq!(fdm["values"]["fdm/average_ms"], 1.10);
        assert_eq!(fdm["values"]["fdm/max_ms"], 2.0);
        assert_eq!(fdm["values"]["fdm/samples"], 10);
        assert_eq!(fdm["values"].as_object().unwrap().len(), 4);
        let hil = packet(&json!({"kind":"hil_timing","/01/jsbsim/hil/usb":{
            "rtt_ms":2.3,"rx_jitter_ms":0.2,"rx_outage":0,"closed_loop_ms":null
        }, "/02/jsbsim/hil/udp":{"rtt_ms":4.1}}), 4.0).unwrap();
        assert_eq!(hil["values"]["hil/01/usb/rtt_ms"], 2.3);
        assert_eq!(hil["values"]["hil/01/usb/rx_jitter_ms"], 0.2);
        assert_eq!(hil["values"]["hil/01/usb/rx_outage"], 0);
        assert!(hil["values"].get("hil/01/usb/closed_loop_ms").is_none());
        assert_eq!(hil["values"]["hil/02/udp/rtt_ms"], 4.1);
        let fields = packet(&json!({"altitude_m":502.5,"heartbeat_age_ms":51,
            "tree_offset":100,"monitor":{"sequence":7},
            "properties":{"/01/jsbsim/fcs/aileron-cmd-norm":0.5}}), 4.5).unwrap();
        assert_eq!(fields["values"], json!({"flight/altitude_m":502.5,
            "hil/flight_controller/heartbeat_age_ms":51,"diagnostics/tree_offset":100,
            "monitor/sequence":7,"model/01/jsbsim/fcs/aileron-cmd-norm":0.5}));
        assert!(packet(&json!({"kind":"heartbeat","state":"running"}), 1.0).is_none());
    }

    #[test]
    fn migrates_legacy_layout_references_only_once() {
        let directory = tempfile::tempdir().unwrap();
        let legacy = directory.path().join("layout.xml");
        let xml = r##"<root><plot mode="TimeSeries"><curve name="altitude_m" color="#333"/>
            <curve name="derived"><transform name="scale"/></curve></plot>
            <plot mode="XYPlot"><curve name="trajectory" curve_x="pitch_deg" curve_y="01/jsbsim/hil/usb/rtt_ms"/></plot>
            <customMathEquations><snippet name="derived"><linked_source>task_top/fdm_run_ms</linked_source>
            <additional_sources><v1>sensor/a&amp;b</v1><v2>altitude_m</v2></additional_sources>
            <function>return value</function></snippet></customMathEquations></root>"##;
        fs::write(&legacy, xml).unwrap();
        let path = live_layout_path(directory.path()).unwrap();
        let saved = fs::read_to_string(&path).unwrap();
        for expected in ["name=\"flight/altitude_m\"", "name=\"derived\"", "name=\"trajectory\"",
            "curve_x=\"flight/pitch_deg\"", "curve_y=\"hil/01/usb/rtt_ms\"", "color=\"#333\"",
            "<linked_source>fdm/run_ms</linked_source>", "<v1>model/sensor/a&amp;b</v1>",
            "<v2>flight/altitude_m</v2>", "<function>return value</function>"] {
            assert!(saved.contains(expected), "missing {expected} in {saved}");
        }
        assert_eq!(fs::read_to_string(&legacy).unwrap(), xml);
        assert_eq!(live_layout_path(directory.path()).unwrap(), path);
        assert_eq!(fs::read_to_string(&path).unwrap(), saved);
    }

    #[test]
    fn keeps_recent_fdm_history_without_a_plot_window() {
        let bridge = Bridge::default();
        bridge.set_rate(0).unwrap();
        bridge.forward(&json!({"kind":"task_top","task_top":{"fdm_run_ms":1.25}}));
        bridge.forward(&json!({"kind":"task_top","task_top":{"fdm_run_ms":1.50}}));
        let history = bridge.history.lock().unwrap();
        assert_eq!(history.samples.len(), 2);
        let first: Value = serde_json::from_slice(&history.samples[0].1).unwrap();
        let second: Value = serde_json::from_slice(&history.samples[1].1).unwrap();
        assert_eq!(first["values"]["fdm/run_ms"], 1.25);
        assert_eq!(second["values"]["fdm/run_ms"], 1.50);
        assert!(first["time"].as_f64().unwrap() <= second["time"].as_f64().unwrap());
    }

    #[test]
    fn rate_limit_merges_sparse_values_without_repeating_old_ones() {
        assert_eq!(Bridge::default().status().rate_hz, DEFAULT_RATE_HZ);
        let mut sampler = Sampler::default();
        let start = Instant::now();
        let a = packet(&json!({"properties":{"/a":1}}), 0.0).unwrap();
        let b = packet(&json!({"properties":{"/b":2}}), 0.04).unwrap();
        let c = packet(&json!({"properties":{"/a":3}}), 0.08).unwrap();
        let d = packet(&json!({"properties":{"/c":4}}), 0.10).unwrap();
        assert_eq!(sampler.next(a, start, 10).unwrap()["values"]["model/a"], 1);
        assert!(sampler.next(b, start + Duration::from_millis(40), 10).is_none());
        assert!(sampler.next(c, start + Duration::from_millis(80), 10).is_none());
        let output = sampler.next(d, start + Duration::from_millis(100), 10).unwrap();
        assert_eq!(output["values"], json!({"model/a":3,"model/b":2,"model/c":4}));
        assert_eq!(output["time"], 0.10);
        let e = packet(&json!({"properties":{"/b":5}}), 0.20).unwrap();
        let output = sampler.next(e, start + Duration::from_millis(200), 10).unwrap();
        assert_eq!(output["values"], json!({"model/b":5}));
        assert!(Bridge::default().set_rate(201).is_err());
    }

    #[test]
    #[ignore = "Launches the locally built native PlotJuggler and its real plugin"]
    fn native_process_receives_live_packets() {
        let bridge = Bridge::default();
        bridge.set_rate(0).unwrap();
        let directory = std::env::temp_dir().join(format!("jsbsim-pj-test-{}", std::process::id()));
        let recorder = crate::telemetry_recorder::Recorder::default();
        let recording = recorder.start(&directory.join("recordings")).unwrap();
        bridge.start(&directory).unwrap();
        let result = std::panic::catch_unwind(|| {
            let startup_log = fs::read_to_string(directory.join("plotjuggler.log")).unwrap();
            for plugin in ["libJSBSimLive.so is a DataStreamer", "libPublisherCSV.so is a StatePublisher",
                           "libToolboxFFT.so is a Toolbox", "libToolboxLuaEditor.so is a Toolbox",
                           "libToolboxQuaternion.so is a Toolbox"] {
                assert!(startup_log.contains(plugin), "Missing loaded plugin {plugin} in startup log");
            }
            for line in startup_log.lines().filter(|line| line.contains("libDataLoadCSV.so is a DataLoader")) {
                assert!(line.contains("skipping"), "File import plugin was loaded");
            }
            let deadline = Instant::now() + std::time::Duration::from_secs(20);
            while !bridge.status().ready {
                assert!(Instant::now() < deadline, "Plugin not ready; log: {}", directory.join("plotjuggler.log").display());
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            let pid = bridge.session.lock().unwrap().as_ref().unwrap().child.id();
            bridge.start(&directory).unwrap();
            assert_eq!(pid, bridge.session.lock().unwrap().as_ref().unwrap().child.id());
            for i in 0..100 {
                let payload = json!({"timestamp": i as f64 * 0.01,
                    "properties": {"/validation/sine": (i as f64 * 0.1).sin()},
                    "/01/jsbsim/hil/udp": {"rx_seen":0,"rx_outage":1,"rtt_ms":null}});
                recorder.record("127.0.0.1:5801", &payload);
                bridge.forward(&payload);
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            let deadline = Instant::now() + std::time::Duration::from_secs(5);
            loop {
                let status = bridge.status();
                if status.received == 100 {
                    assert_eq!(status.sent, 100);
                    assert_eq!(status.dropped, 0);
                    let report: Value = serde_json::from_slice(&fs::read(directory.join(format!("status-{}.json", std::process::id()))).unwrap()).unwrap();
                    assert_eq!(report["samples"], 400);
                    assert_eq!(report["series"], 4);
                    assert!(report["buffer_seconds"].as_i64().unwrap_or(0) >= 299);
                    break;
                }
                assert!(Instant::now() < deadline, "Only received {} packets", status.received);
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            assert_eq!(bridge.set_rate(10).unwrap().rate_hz, 10);
            for i in 0..20 {
                let payload = json!({"timestamp": 2.0 + i as f64 * 0.01,
                    "properties": {"/validation/sine": i as f64}});
                recorder.record("127.0.0.1:5801", &payload);
                bridge.forward(&payload);
            }
            assert_eq!(bridge.status().sent, 101);
            std::thread::sleep(Duration::from_millis(110));
            let payload = json!({"timestamp": 2.2, "properties": {"/validation/sine": 20.0}});
            recorder.record("127.0.0.1:5801", &payload);
            bridge.forward(&payload);
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                let status = bridge.status();
                if status.received == 102 {
                    assert_eq!(status.sent, 102);
                    assert_eq!(status.dropped, 0);
                    println!("Native PlotJuggler: received=102, sent=102, dropped=0; 10 Hz limiter and process reuse verified");
                    break;
                }
                assert!(Instant::now() < deadline, "Only received {} limited packets", status.received);
                std::thread::sleep(Duration::from_millis(100));
            }
            // The process can exit while FDM samples and raw recording carry
            // on. A new window must receive the earlier curves plus that gap.
            {
                let mut session = bridge.session.lock().unwrap();
                let session = session.as_mut().unwrap();
                session.child.kill().unwrap();
                session.child.wait().unwrap();
            }
            bridge.set_rate(0).unwrap();
            let fdm = json!({"kind":"task_top","task_top":{"fdm_run_ms":1.5}});
            recorder.record("127.0.0.1:5801", &fdm);
            bridge.forward(&fdm);
            assert_eq!(bridge.history.lock().unwrap().samples.len(), 103);
            bridge.start(&directory).unwrap();
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                let status = bridge.status();
                if status.received == 103 {
                    assert_eq!(status.sent, 103);
                    assert_eq!(status.dropped, 0);
                    let report: Value = serde_json::from_slice(&fs::read(directory.join(format!("status-{}.json", std::process::id()))).unwrap()).unwrap();
                    assert!(report["series"].as_u64().unwrap_or(0) >= 4);
                    assert!(report["buffer_seconds"].as_i64().unwrap_or(0) >= 299);
                    break;
                }
                assert!(Instant::now() < deadline, "Reopened PlotJuggler received {} of 103 history samples", status.received);
                std::thread::sleep(Duration::from_millis(100));
            }
            let layout_path = directory.join(LIVE_LAYOUT);
            let deadline = Instant::now() + Duration::from_secs(8);
            let layout = loop {
                if let Ok(layout) = fs::read_to_string(&layout_path) {
                    break layout;
                }
                assert!(Instant::now() < deadline, "PlotJuggler did not autosave its layout");
                std::thread::sleep(Duration::from_millis(100));
            };
            assert!(layout.contains("<tabbed_widget"));
            assert!(layout.contains("tab_name=\"tab1\""));
            assert!(!layout.contains("previouslyLoaded_Streamer"));
            assert!(!layout.contains("previouslyLoaded_Datafiles"));

            let mut renamed = layout.replacen("tab_name=\"tab1\"", "tab_name=\"Saved tab\"", 1)
                .replace("</root>", "<!-- restart-sentinel --></root>");
            assert!(renamed.contains("restart-sentinel"));
            let plot_start = renamed.find("<plot ").unwrap();
            let plot_end = plot_start + renamed[plot_start..].find('>').unwrap();
            renamed.insert_str(plot_end + 1,
                "<curve name=\"altitude_m\" color=\"#1f77b4\"/>");
            {
                let mut session = bridge.session.lock().unwrap();
                let session = session.as_mut().unwrap();
                session.child.kill().unwrap();
                session.child.wait().unwrap();
            }
            fs::remove_file(&layout_path).unwrap();
            fs::write(directory.join("layout.xml"), renamed).unwrap();
            bridge.start(&directory).unwrap();
            let deadline = Instant::now() + Duration::from_secs(8);
            loop {
                let saved = fs::read_to_string(&layout_path).unwrap();
                if saved.contains("Saved tab") && saved.contains("flight/altitude_m")
                    && !saved.contains("restart-sentinel") {
                    // The timer wrote the restored native tab back to disk.
                    break;
                }
                assert!(Instant::now() < deadline, "PlotJuggler did not restore the saved tab");
                std::thread::sleep(Duration::from_millis(100));
            }
            let log = fs::read_to_string(directory.join("plotjuggler.log")).unwrap();
            assert!(!log.contains("QOpenGLWidget: Failed to create context"), "{log}");
            assert!(!log.contains("qt.qpa.backingstore: composeAndFlush:"), "{log}");
        });
        if let Some(session) = bridge.session.lock().unwrap().as_mut() {
            let _ = session.child.kill();
            let _ = session.child.wait();
        }
        let saved = recorder.stop();
        assert_eq!(saved.written, 122);
        assert_eq!(saved.dropped, 0);
        let lines: Vec<Value> = fs::read_to_string(recording.path.unwrap()).unwrap().lines()
            .map(|line| serde_json::from_str(line).unwrap()).collect();
        assert_eq!(lines.len(), 124);
        assert!(lines.iter().any(|line| line["payload"]["task_top"]["fdm_run_ms"] == 1.5));
        if let Err(error) = result { std::panic::resume_unwind(error); }
        let _ = fs::remove_dir_all(directory);
    }
}
