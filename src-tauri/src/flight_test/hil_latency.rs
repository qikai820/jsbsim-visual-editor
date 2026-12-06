//! Collects firmware-measured delays from gyro injection to applied actuator response.
use super::*;
use serde_json::Value;

pub(super) const REQUIREMENT: &str = "test/requirements/hil-closed-loop";
pub(super) const PREFLIGHT_DISARM: &str = "COM_DISARM_PRFLT";
pub(super) const BENCH_POWER: [f64; 4] = [0., 0., 0., 0.25];
const PROBE_READY_TIMEOUT: Duration = Duration::from_secs(60);
pub(super) const METRICS: &[&str] = &[
    "test/hil/attempts", "test/hil/samples", "test/hil/timeouts", "test/hil/send-errors",
    "test/hil/missing-samples", "test/hil/state", "test/hil/peak-delta", "test/hil/last-ms",
    "test/hil/min-ms", "test/hil/median-ms", "test/hil/max-ms",
    "test/hil/throttle-confirmed",
];

pub(super) fn is_control(path: &str) -> bool {
    ["test/rc/", "test/channel/", "test/input/", "test/command/"]
        .iter().any(|prefix| path.starts_with(prefix))
}

pub(super) fn validate_script(mode: f64, end: f64, properties: &BTreeMap<String, f64>, events: &[xml::ScriptEvent]) -> Result<(), String> {
    let writes = events.iter().flat_map(|event| &event.sets);
    if !matches!(mode, 1. | 2.) || !properties.contains_key("test/runtime/complete")
        || writes.clone().any(|set| set.path == REQUIREMENT)
    {
        return Err("闭环延迟脚本的采集模式或流程无效".into());
    }
    if mode == 1. {
        if properties.keys().any(|path| is_control(path)) || writes.clone().any(|set| is_control(&set.path)) {
            return Err("只读闭环延迟采集脚本只能读取反馈和执行流程条件".into());
        }
        return Ok(());
    }
    let valid_initial_control = |path: &str, value: f64| match path {
        "test/rc/enabled" => value == 1.,
        "test/rc/roll-norm" | "test/rc/pitch-norm" | "test/rc/yaw-norm" | "test/rc/throttle-norm" => value == 0.,
        _ if path.starts_with("test/command/") && path.ends_with("/kind") => matches!(value, 1. | 2. | 3.),
        _ if path.starts_with("test/command/") && path.ends_with("/argument") => matches!(value, 0. | 1.),
        _ if path.starts_with("test/command/") => value == 0.,
        _ => false,
    };
    let valid_write = |set: &xml::Set| {
        let xml::Expr::Value(value) = set.value else { return false; };
        set.action == "step" && set.kind == "value" && match set.path.as_str() {
            "test/rc/throttle-norm" => matches!(value, 0. | 0.25),
            path if path.starts_with("test/command/") && path.ends_with("/request") => matches!(value, 0. | 1.),
            _ => false,
        }
    };
    if end > 180. || properties.get("test/rc/throttle-norm") != Some(&0.) || properties.get("test/rc/enabled") != Some(&1.)
        || properties.iter().any(|(path, value)| is_control(path) && !valid_initial_control(path, *value))
        || properties.iter().any(|(path, value)| path.starts_with("test/command/") && path.ends_with("/kind")
            && *value == 3. && properties.get(&path.replace("/kind", "/argument")) != Some(&1.))
        || writes.filter(|set| is_control(&set.path)).any(|set| !valid_write(set))
    {
        return Err("闭环台架脚本只允许手动模式、解锁、上锁和 0% / 25% 油门，最长 180 秒".into());
    }
    Ok(())
}

#[derive(Clone, Copy)]
pub(super) struct Timing {
    transport: &'static str,
    attempts: u64,
    samples: u64,
    timeouts: u64,
    send_errors: u64,
    state: u64,
    peak: Option<f64>,
    latency_ms: Option<f64>,
}

impl Timing {
    pub(super) fn from_frame(frame: &Value) -> Option<Self> {
        let timing = &frame["hil_closed_loop_timing"];
        Some(Self {
            transport: match timing["transport"].as_str()? {
                "udp" => "UDP",
                "usb" => "USB/串口",
                _ => return None,
            },
            attempts: timing["closed_loop_attempts"].as_u64()?,
            samples: timing["closed_loop_samples"].as_u64()?,
            timeouts: timing["closed_loop_timeouts"].as_u64()?,
            send_errors: timing["closed_loop_send_errors"].as_u64()?,
            state: timing["closed_loop_state"].as_u64()?,
            peak: timing["closed_loop_peak_delta"].as_f64(),
            latency_ms: timing["closed_loop_ms"].as_f64().filter(|ms| {
                timing["closed_loop_valid"].as_u64() == Some(1) && (0. ..=200.).contains(ms)
            }),
        })
    }

    pub(super) fn from_scene(scene: &SimulatorState) -> Result<Self, String> {
        let timing = scene.hil_timing.ok_or("未收到实时 HIL 闭环计时数据，请检查仿真机遥测和固件版本")?;
        if !scene.hil_probe_enabled {
            return Err("当前模型的台架闭环延迟探测已关闭".into());
        }
        Ok(timing)
    }

    fn preview(time: f64) -> Self {
        let samples = (time / 5.) as u64;
        Self { transport: "预演", attempts: samples, samples, timeouts: 0, send_errors: 0, state: 6,
            peak: Some(0.006), latency_ms: Some(14. + (samples % 5) as f64 * 2.) }
    }

    fn waiting_reason(&self, armed: bool) -> Option<&'static str> {
        if !armed { return Some("PX4 仍处于上锁状态，等待 HIL 台架解锁"); }
        match self.state {
            1 => Some("等待确认 HIL 链路"),
            2 | 3 => Some("等待仿真机应用有效的执行器输出"),
            4 => Some("执行器数据已过期，等待新输出"),
            5 => Some("等待探测通道的差动输出稳定"),
            6..=8 => None,
            _ => Some("等待闭环探测状态就绪"),
        }
    }
}

pub(super) fn bench_preflight(options: &Options, target: &Telemetry, scene: &SimulatorState) -> Result<(), String> {
    if options.instance != 1 { return Err("HIL 闭环台架测试使用主实例 01".into()); }
    if target.armed || target.values(Instant::now()).get("test/fc/landed") != Some(&1.) {
        return Err("闭环台架测试需要 PX4 已上锁并确认落地".into());
    }
    Timing::from_scene(scene)?;
    if scene.altitude_m.is_none() { return Err("缺少仿真模型的高度遥测".into()); }
    Ok(())
}

pub(super) fn bench_timing(scene: &SimulatorState, origin: &SimulatorState) -> Result<Timing, String> {
    let timing = Timing::from_scene(scene)?;
    if Some(timing.transport) != origin.hil_timing.map(|sample| sample.transport) {
        return Err("HIL 通道已切换，结束闭环台架测试".into());
    }
    if let (Some(altitude), Some(ground)) = (scene.altitude_m, origin.altitude_m) {
        if altitude - ground < 0.5 { return Ok(timing); }
        return Err("仿真模型已离开台架地面，结束闭环探测".into());
    }
    Err("仿真模型高度遥测不可用".into())
}

pub(super) struct DisarmTimeout {
    pub(super) original: f32,
    pub(super) temporary: f32,
}

impl DisarmTimeout {
    pub(super) fn for_duration(original: f32, script_end: f64) -> Option<Self> {
        let temporary = (script_end + 10.).ceil() as f32;
        (original > 0. && original < temporary).then_some(Self { original, temporary })
    }
}

pub(super) fn set_disarm_timeout(options: &Options, expected: &Telemetry, sequence: &mut u8, value: f32) -> Result<(), String> {
    let check_target = || -> Result<Telemetry, String> {
        let current = telemetry(options)?;
        if !current.fresh(Instant::now()) || !current.hil || !same_target(&current, expected) {
            return Err("设置自动上锁超时时，PX4 HIL 链路或飞控身份发生变化".into());
        }
        Ok(current)
    };
    let sent = Instant::now();
    let mut next_write = sent;
    while sent.elapsed() < Duration::from_secs(2) {
        let current = check_target()?;
        if current.params.get(PREFLIGHT_DISARM).is_some_and(|(read, _, at)| *at >= sent && *read as f32 == value) {
            return Ok(());
        }
        if Instant::now() >= next_write {
            write(options, mavlink::set_float_parameter((options.system, options.component), PREFLIGHT_DISARM, value, *sequence))?;
            *sequence = sequence.wrapping_add(1);
            next_write = Instant::now() + Duration::from_millis(500);
        }
        thread::sleep(Duration::from_millis(20));
    }
    Err(format!("未确认 {PREFLIGHT_DISARM}={value} s 的参数回读"))
}

#[derive(Default)]
pub(super) struct BenchCapture {
    throttle_requested: Option<Instant>,
    started: Option<f64>,
    samples: Option<RunSamples>,
    last_echo_query: Option<Instant>,
}

impl BenchCapture {
    pub(super) fn tick(&mut self, engine: &mut Engine, timing: Option<Timing>, time: f64, now: Instant,
                        target: Option<&Telemetry>, options: &Options, sequence: &mut u8, snapshot: &Arc<Mutex<Snapshot>>) -> Result<(), String> {
        let timing = timing.unwrap_or_else(|| Timing::preview(self.started.map_or(0., |start| time - start)));
        engine.set("test/hil/state", timing.state as f64);
        engine.set("test/hil/throttle-confirmed", 0.);
        if engine.rc()? != BENCH_POWER { return Ok(()); }

        let since = *self.throttle_requested.get_or_insert(now);
        if self.started.is_none() {
            if let Some(target) = target {
                if !receiver::manual_ready(target, Some(BENCH_POWER), since, now) {
                    if self.last_echo_query.is_none_or(|last| now.duration_since(last) >= Duration::from_millis(200)) {
                        receiver::query(options, sequence, false)?;
                        self.last_echo_query = Some(now);
                    }
                    return Ok(());
                }
            }
            self.started = Some(time);
            self.samples = Some(RunSamples::new(timing));
            record(snapshot, time, "info", format!("25% 油门已确认，开始采集闭环延迟 · {}", timing.transport));
        }
        engine.set("test/hil/throttle-confirmed", 1.);
        let samples = self.samples.as_mut().expect("采集窗口已开始");
        if let Some(ms) = samples.update(timing)? {
            record(snapshot, time, "info", format!("闭环样本 {} · {ms:.3} ms", samples.sorted_ms.len()));
        }
        for (key, value) in samples.values() { engine.set(&key, value); }
        Ok(())
    }

    pub(super) fn verify_output(engine: &Engine, rc: [f64; 4]) -> Result<(), String> {
        if rc == [0.; 4] { return Ok(()); }
        if rc != BENCH_POWER { return Err("台架油门或姿态杆量超出模板范围".into()); }
        if engine.value("test/fc/armed") != Some(1.) || engine.value("test/fc/mode") != Some(1.) {
            return Err("台架保持期间 PX4 已上锁或退出手动模式".into());
        }
        Ok(())
    }

    pub(super) fn sample_summary(&self) -> Option<String> {
        self.samples.as_ref().map(|samples| samples.failure_reason(true))
    }
}

struct RunSamples {
    start: Timing,
    previous: Timing,
    pending_at_start: bool,
    timeouts: u64,
    missing_samples: u64,
    last_ms: Option<f64>,
    sorted_ms: Vec<f64>,
}

impl RunSamples {
    fn new(start: Timing) -> Self {
        Self { start, previous: start, pending_at_start: start.state == 7, timeouts: 0,
            missing_samples: 0, last_ms: None, sorted_ms: Vec::new() }
    }

    fn update(&mut self, timing: Timing) -> Result<Option<f64>, String> {
        if self.previous.transport != timing.transport || timing.attempts < self.previous.attempts
            || timing.send_errors < self.previous.send_errors
        {
            return Err("HIL 通道已切换或探测计数已重置".into());
        }
        let mut samples = timing.samples.checked_sub(self.previous.samples).ok_or("闭环样本计数已重置")?;
        let mut timeouts = timing.timeouts.checked_sub(self.previous.timeouts).ok_or("闭环超时计数已重置")?;
        // An already injected pulse belongs to the run that preceded this window.
        if self.pending_at_start {
            if samples > 0 && (timing.attempts == self.start.attempts || timeouts == 0) {
                samples -= 1;
                self.pending_at_start = false;
            } else if timeouts > 0 {
                timeouts -= 1;
                self.pending_at_start = false;
            }
        }
        self.previous = timing;
        self.timeouts += timeouts;
        let captured = timing.latency_ms.filter(|_| samples > 0);
        if let Some(ms) = captured {
            self.sorted_ms.insert(self.sorted_ms.partition_point(|v| *v < ms), ms);
            self.last_ms = Some(ms);
        }
        self.missing_samples += samples - u64::from(captured.is_some());
        Ok(captured)
    }

    fn values(&self) -> BTreeMap<String, f64> {
        let count = self.sorted_ms.len();
        let median = (count > 0).then(|| (self.sorted_ms[(count - 1) / 2] + self.sorted_ms[count / 2]) / 2.);
        [
            ("attempts", Some((self.previous.attempts - self.start.attempts) as f64)),
            ("samples", Some(count as f64)),
            ("timeouts", Some(self.timeouts as f64)),
            ("send-errors", Some((self.previous.send_errors - self.start.send_errors) as f64)),
            ("missing-samples", Some(self.missing_samples as f64)),
            ("state", Some(self.previous.state as f64)),
            ("peak-delta", self.previous.peak.filter(|_| self.previous.attempts > self.start.attempts)),
            ("last-ms", self.last_ms),
            ("min-ms", self.sorted_ms.first().copied()),
            ("median-ms", median),
            ("max-ms", self.sorted_ms.last().copied()),
        ].into_iter().filter_map(|(key, value)| value.map(|v| (format!("test/hil/{key}"), v))).collect()
    }

    fn failure_reason(&self, armed: bool) -> String {
        let attempts = self.previous.attempts - self.start.attempts;
        let send_errors = self.previous.send_errors - self.start.send_errors;
        let mut reason = format!("取得 {} 个有效闭环延迟样本，发出 {attempts} 次探测，{} 次响应超时", self.sorted_ms.len(), self.timeouts);
        if send_errors > 0 { reason.push_str(&format!("，{send_errors} 次探测发送失败")); }
        if let Some(waiting) = self.previous.waiting_reason(armed) { reason.push_str(&format!("。{waiting}")); }
        reason
    }
}

fn initial_target(options: &Options) -> Result<Option<(Telemetry, SimulatorState, Timing)>, String> {
    if options.dry_run { return Ok(None); }
    if options.instance != 1 { return Err("HIL 闭环延迟遥测使用主实例 01".into()); }
    let target = telemetry(options)?;
    if !target.fresh(Instant::now()) || !target.hil {
        return Err("需要有效的 PX4 HIL 心跳".into());
    }
    let scene = simulator(options.instance)?;
    let timing = Timing::from_scene(&scene)?;
    Ok(Some((target, scene, timing)))
}

pub(super) fn run(
    script: xml::Script, options: &Options, cancel: &AtomicBool, snapshot: &Arc<Mutex<Snapshot>>,
    trace: &Arc<Mutex<Vec<Trace>>>, progress_paths: &[String],
) {
    let target = match initial_target(options) {
        Ok(target) => target,
        Err(reason) => {
            record(snapshot, 0., "error", &reason);
            if let Ok(mut s) = snapshot.lock() {
                s.outcome = Some(report::Outcome::before_script("failed", reason));
                s.finish("failed", "闭环延迟采集未启动");
            }
            return;
        }
    };
    let mut samples = None;
    let mut engine = Engine::new(script);
    let trace_interval = trace_interval_seconds(engine.script.end);
    let mut last_trace = -trace_interval;
    let mut last_sim_time = target.as_ref().map_or(0., |(_, scene, _)| scene.time);
    let started = Instant::now();
    let mut capture_started = started;
    let mut reported_wait = false;
    if let Ok(mut s) = snapshot.lock() {
        if let Some((target, scene, _)) = &target {
            s.binding = Some(Binding {
                session_id: options.session_id.unwrap_or_default(), system: options.system,
                component: options.component, instance: options.instance,
                peer: link().lock().ok().and_then(|s| s.peer).map_or_else(String::new, |peer| peer.to_string()),
                hardware_uid: target.uid.map(|uid| format!("{uid:016x}")), model: scene.model.clone(),
                scene_epoch: scene.epoch, firmware_version: target.flight_sw_version,
            });
        }
    }
    let result = (|| -> Result<bool, String> {
        loop {
            if cancel.load(Ordering::Acquire) { return Ok(false); }
            let now = Instant::now();
            let real_elapsed = now.duration_since(started).as_secs_f64();
            let time = if samples.is_none() { 0. } else { now.duration_since(capture_started).as_secs_f64() };
            let time = if options.dry_run { time * 4. } else { time };
            let (timing, armed, feedback) = if let Some((first, origin, initial_timing)) = &target {
                let current = telemetry(options)?;
                if !current.fresh(now) || !current.hil || !same_target(&current, first) {
                    return Err("PX4 HIL 心跳或绑定目标发生变化".into());
                }
                let scene = simulator(options.instance)?;
                if scene.model != origin.model || scene.epoch != origin.epoch || scene.time + 1e-6 < last_sim_time {
                    return Err("仿真实例或时钟已重置".into());
                }
                last_sim_time = scene.time;
                let timing = Timing::from_scene(&scene)?;
                if timing.transport != initial_timing.transport {
                    return Err("采集期间 HIL 通道已切换".into());
                }
                (timing, current.armed, current.values(now))
            } else {
                (Timing::preview(time), true, BTreeMap::new())
            };
            if samples.is_none() {
                if let Some(reason) = timing.waiting_reason(armed) {
                    if !reported_wait {
                        record(snapshot, 0., "info", format!("采集尚未开始：{reason}"));
                        reported_wait = true;
                    }
                    if let Ok(mut s) = snapshot.lock() {
                        s.real_elapsed = real_elapsed;
                        s.values = feedback;
                        s.values.insert("test/hil/state".into(), timing.state as f64);
                    }
                    if now.duration_since(started) >= PROBE_READY_TIMEOUT {
                        return Err(format!("等待闭环探测就绪超时：{reason}"));
                    }
                    thread::sleep(Duration::from_millis(50));
                    continue;
                }
                capture_started = now;
                samples = Some(RunSamples::new(timing));
                engine.set("test/runtime/ready", 1.);
                if let Ok(mut s) = snapshot.lock() {
                    let elapsed = s.run_elapsed_now();
                    if let Some(progress) = &mut s.progress { progress.script_started_at = Some(elapsed); }
                }
                record(snapshot, 0., "info", format!("闭环延迟采集 · {} · 从本轮开始计数", timing.transport));
            }
            let samples = samples.as_mut().expect("采集窗口已开始");
            if let Some(ms) = samples.update(timing)? {
                record(snapshot, time, "info", format!("闭环样本 {} · {ms:.3} ms", samples.sorted_ms.len()));
            }
            let mut values = samples.values();
            values.extend(feedback);
            engine.properties.retain(|key, _| !key.starts_with("test/fc/") && !key.starts_with("test/hil/"));
            for (key, value) in &values { engine.set(key, *value); }
            engine.tick(time)?;
            for message in &engine.messages { record(snapshot, time, "info", message); }
            if let Ok(mut s) = snapshot.lock() {
                s.status = "running".into();
                s.elapsed = time;
                s.real_elapsed = real_elapsed;
                s.rc = [0.; 4];
                s.values = values.clone();
                let elapsed = s.run_elapsed_now();
                s.active_blocks = if let Some(progress) = &mut s.progress {
                    progress.update_completed(&engine, progress_paths, elapsed);
                    progress.active_nodes = engine.active_flow_nodes().map(str::to_owned).collect();
                    engine::block_ids(progress.active_nodes.iter().map(String::as_str))
                } else { engine.active_blocks() };
            }
            if time - last_trace >= trace_interval {
                if let Ok(mut trace) = trace.lock() {
                    if trace.len() < 40000 { trace.push(Trace { time, rc: [0.; 4], values }); }
                }
                last_trace = time;
            }
            if engine.failed() {
                return Err(samples.failure_reason(armed));
            }
            if engine.done() { return Ok(true); }
            if time >= engine.script.end { return Err("闭环延迟采集脚本已超时".into()); }
            thread::sleep(Duration::from_millis(25));
        }
    })();
    let (status, reason) = match result {
        Ok(true) => ("passed", String::new()),
        Ok(false) => ("stopped", "用户终止采集".into()),
        Err(reason) => ("failed", reason),
    };
    if !reason.is_empty() {
        record(snapshot, engine.time, if status == "failed" { "error" } else { "info" }, &reason);
    }
    if let Ok(mut s) = snapshot.lock() {
        let elapsed = s.run_elapsed_now();
        if let Some(progress) = &mut s.progress {
            if progress.script_started_at.is_some() { progress.script_finished_at = Some(elapsed); }
        }
        let completed = s.progress.as_ref().map(|progress| progress.completed_at.clone()).unwrap_or_default();
        for (index, (stage, path)) in s.report_stages.iter_mut().zip(progress_paths).enumerate() {
            stage.state = if engine.value(path) == Some(1.) {
                report::StageState::Completed
            } else if engine.value(&path.replace("/done", "/started")) == Some(1.) {
                report::StageState::Incomplete
            } else { report::StageState::NotRun };
            stage.completed_at = completed.get(index).copied();
        }
        s.outcome = Some(report::Outcome::before_script(status, reason));
        s.finish(status, if samples.is_some() { "闭环延迟采集结束" } else { "闭环延迟采集未开始" });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCRIPT: &str = include_str!("../../../examples/flight-tests/hil-latency/closed_loop.xml");

    #[test]
    fn readiness_reasons_distinguish_disarmed_and_unstable_actuators() {
        let mut timing = Timing::preview(0.);
        assert!(timing.waiting_reason(false).unwrap().contains("上锁"));
        timing.state = 3;
        assert!(timing.waiting_reason(true).unwrap().contains("有效的执行器输出"));
        timing.state = 5;
        assert!(timing.waiting_reason(true).unwrap().contains("稳定"));
        for state in 6..=8 {
            timing.state = state;
            assert!(timing.waiting_reason(true).is_none());
        }
    }

    #[test]
    fn window_excludes_old_samples_and_the_pulse_already_in_flight() {
        let mut sample = Timing::preview(25.);
        sample.state = 7;
        sample.attempts += 1;
        let mut run = RunSamples::new(sample);
        assert_eq!(run.update(sample).unwrap(), None);
        sample.samples += 1;
        assert_eq!(run.update(sample).unwrap(), None);
        sample.attempts += 1;
        sample.timeouts += 1;
        sample.latency_ms = None;
        assert_eq!(run.update(sample).unwrap(), None);
        for latency in [18., 14.] {
            sample.attempts += 1;
            sample.samples += 1;
            sample.latency_ms = Some(latency);
            assert_eq!(run.update(sample).unwrap(), Some(latency));
            assert_eq!(run.update(sample).unwrap(), None);
        }
        let values = run.values();
        assert_eq!(values["test/hil/attempts"], 3.);
        assert_eq!(values["test/hil/samples"], 2.);
        assert_eq!(values["test/hil/timeouts"], 1.);
        assert_eq!(values["test/hil/median-ms"], 16.);
        sample.transport = "UDP";
        assert!(run.update(sample).is_err());
    }

    #[test]
    fn closed_loop_bench_arms_in_manual_and_disarms_after_the_measurement() {
        assert!(xml::parse(&SCRIPT.replace("name=\"test/rc/throttle-norm\" value=\"0.25\"", "name=\"test/rc/throttle-norm\" value=\"0.5\"")).is_err());
        let source = SCRIPT.replace("<value>90</value>", "<value>5.2</value>").replace("test/hil/samples ge 3", "test/hil/samples ge 1");
        let options = Options { dry_run: true, rc_emulation: false, session_id: None, system: 0,
            component: 1, instance: 1, rate_hz: 50, clock: "realtime".into(), on_finish: "release".into(), on_abort: "release".into() };
        let snapshot = Arc::new(Mutex::new(Snapshot::default()));
        let trace = Arc::new(Mutex::new(Vec::new()));
        super::super::run(xml::parse(&source).unwrap(), options, Arc::new(AtomicBool::new(false)), &snapshot, &trace, &[]);
        let snapshot = snapshot.lock().unwrap();
        assert_eq!(snapshot.status, "passed", "{:?}", snapshot.logs.iter().map(|log| &log.message).collect::<Vec<_>>());
        assert_eq!(snapshot.values["test/hil/samples"], 1.);
        assert_eq!(snapshot.values["test/hil/median-ms"], 16.);
        assert_eq!(snapshot.outcome.as_ref().unwrap().exit_state, report::ExitState::Simulated);
        let trace = trace.lock().unwrap();
        let powered: Vec<_> = trace.iter().filter(|point| point.rc == BENCH_POWER).collect();
        assert!(powered.len() > 20);
        assert!(powered.iter().all(|point| point.values["test/fc/mode"] == 1. && point.values["test/fc/armed"] == 1.));
        assert!(powered.last().unwrap().time - powered.first().unwrap().time >= 5.);
        let end = trace.last().unwrap();
        assert_eq!(end.rc, [0.; 4]);
        assert_eq!(snapshot.values["test/fc/armed"], 0.);
    }

    #[test]
    fn bench_disarm_timeout_stays_enabled_and_only_extends_short_values() {
        let timeout = DisarmTimeout::for_duration(10., 140.).unwrap();
        assert_eq!((timeout.original, timeout.temporary), (10., 150.));
        assert!(DisarmTimeout::for_duration(0., 140.).is_none());
        assert!(DisarmTimeout::for_duration(180., 140.).is_none());
        let message = mavlink::set_float_parameter((1, 1), PREFLIGHT_DISARM, timeout.temporary, 0);
        let decoded = Parser::default().push(&message, true);
        assert_eq!(f32::from_le_bytes(decoded[0].payload[..4].try_into().unwrap()), 150.);
        assert_eq!(decoded[0].payload[22], 9);
    }
}
