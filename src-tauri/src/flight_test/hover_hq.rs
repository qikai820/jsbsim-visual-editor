//! Small-amplitude ALTCTL inputs and same-host timing for a bound HIL vehicle.
use super::*;
use std::io::{Read, Write};
use std::process::{Command as Process, Stdio};
use std::sync::mpsc::{self, Receiver};

pub(super) const REQUIREMENT: &str = "test/requirements/hover-handling-qualities";
const NEUTRAL: [f64; 4] = [0., 0., 0., 0.5];
const AXES: [&str; 3] = ["roll", "pitch", "yaw"];
const CHIRP_SECONDS: f64 = 32.;
const STEP_SECONDS: f64 = 1.35;
const TILT_STICK_AMPLITUDE: f64 = 0.08;
const START_HZ: f64 = 0.45;
const YAW_START_HZ: f64 = 0.25;
const END_HZ: f64 = 8.;

pub(super) fn validate_script(
    mode: f64,
    end: f64,
    properties: &BTreeMap<String, f64>,
    events: &[xml::ScriptEvent],
) -> Result<(), String> {
    match mode {
        1. if end == 180.
            && properties.len() == 1
            && events.iter().all(|event| event.sets.is_empty()) =>
        {
            Ok(())
        }
        2. if end >= 180.
            && properties.get("test/runtime/complete") == Some(&0.)
            && properties.get("test/rc/enabled") == Some(&1.) =>
        {
            Ok(())
        }
        _ => Err("悬停品质评估需要单项模板或标准的起飞准备流程".into()),
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AssessmentStatus {
    instance: u8,
    axis: Option<String>,
    stage: String,
    progress: f64,
    samples: usize,
    results: BTreeMap<String, serde_json::Value>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stage {
    Settle,
    Sweep,
    Baseline,
    Step,
    Brake,
    Analyze,
    Complete,
}

impl Stage {
    fn label(self) -> &'static str {
        match self {
            Self::Settle => "settle",
            Self::Sweep => "sweep",
            Self::Baseline => "baseline",
            Self::Step => "step",
            Self::Brake => "brake",
            Self::Analyze => "analyze",
            Self::Complete => "complete",
        }
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Capture {
    axis: &'static str,
    sweep: Option<f64>,
    step: Option<f64>,
    commands: Vec<[f64; 2]>,
    samples: Vec<[f64; 3]>,
}

#[derive(Clone, Copy)]
struct Feedback {
    at: Instant,
    angles: [f64; 3],
    rates: [f64; 3],
    position: [f64; 3],
    velocity: [f64; 3],
}

impl Feedback {
    fn new(t: &Telemetry, now: Instant) -> Result<Self, String> {
        let values = t.values(now);
        if !t.armed || t.mode != 2 || values.get("test/fc/landed") != Some(&0.) {
            return Err("悬停品质评估需要已解锁、离地且处于 PX4 ALTCTL 定高模式".into());
        }
        let field = |key: &str| {
            values
                .get(&format!("test/fc/{key}"))
                .copied()
                .ok_or_else(|| format!("悬停品质评估缺少 PX4 反馈 {key}"))
        };
        let q = attitude::quaternion(&values)?;
        let at = t.samples["test/fc/q1"].1;
        if now.saturating_duration_since(at) > Duration::from_millis(230) {
            return Err("姿态采样已超时".into());
        }
        let [w, x, y, z] = q;
        let roll = (2. * (w * x + y * z)).atan2(1. - 2. * (x * x + y * y));
        let pitch = (2. * (w * y - z * x)).clamp(-1., 1.).asin();
        let pitch_rate = field("pitch-rate-rad-s")?;
        let yaw_rate = field("yaw-rate-rad-s")?;
        Ok(Self {
            at,
            angles: [roll, pitch, attitude::heading(q)],
            rates: [
                field("roll-rate-rad-s")?,
                pitch_rate,
                (pitch_rate * roll.sin() + yaw_rate * roll.cos()) / pitch.cos().max(0.1),
            ],
            position: [
                field("local-x-m")?,
                field("local-y-m")?,
                field("local-z-m")?,
            ],
            velocity: [
                field("local-vx-mps")?,
                field("local-vy-mps")?,
                field("local-vz-mps")?,
            ],
        })
    }

    fn steady(&self) -> bool {
        self.velocity[0].hypot(self.velocity[1]) < 0.5
            && self.velocity[2].abs() < 0.35
            && self.angles[0].hypot(self.angles[1]).to_degrees() < 5.
            && self.rates.iter().all(|rate| rate.abs().to_degrees() < 12.)
    }

    fn peak_rate(&self) -> f64 {
        self.rates
            .iter()
            .map(|rate| rate.abs().to_degrees())
            .fold(0., f64::max)
    }

    fn check_envelope(&self, origin: [f64; 3], high_rate_sustained: bool) -> Result<(), String> {
        let drift = (self.position[0] - origin[0]).hypot(self.position[1] - origin[1]);
        let height = (self.position[2] - origin[2]).abs();
        let speed = self.velocity[0].hypot(self.velocity[1]);
        let tilt = self.angles[0].hypot(self.angles[1]).to_degrees();
        let rate = self.peak_rate();
        if drift >= 12.
            || height >= 2.
            || speed >= 3.
            || tilt >= 16.
            || rate >= 150.
            || high_rate_sustained
        {
            return Err(format!("超出悬停边界，已停止激励：位移 {drift:.1} m，高差 {height:.1} m，水平速度 {speed:.1} m/s，倾角 {tilt:.1}°，角速度 {rate:.1}°/s"));
        }
        Ok(())
    }

    fn target_trim(&self, origin: [f64; 3]) -> [f64; 2] {
        let north = -0.022 * (self.position[0] - origin[0]) - 0.11 * self.velocity[0];
        let east = -0.022 * (self.position[1] - origin[1]) - 0.11 * self.velocity[1];
        let (sin, cos) = self.angles[2].sin_cos();
        // Body-right acceleration uses positive roll. Forward acceleration
        // uses nose-down pitch, which is positive on the PX4 input stick.
        [
            (-north * sin + east * cos).clamp(-0.10, 0.10),
            (north * cos + east * sin).clamp(-0.10, 0.10),
        ]
    }
}

type Analysis = Result<serde_json::Value, String>;

pub(super) struct Assessment {
    stage: Stage,
    stage_start: f64,
    steady_since: Option<f64>,
    axis: usize,
    capture: Capture,
    completed_samples: usize,
    origin: Option<[f64; 3]>,
    time_origin: Instant,
    last_sample: Option<Instant>,
    trim: [f64; 2],
    trim_time: Instant,
    high_rate_since: Option<Instant>,
    pending: Option<(&'static str, Receiver<Analysis>)>,
    results: BTreeMap<String, serde_json::Value>,
}

impl Assessment {
    pub(super) fn new(time_origin: Instant) -> Self {
        Self {
            stage: Stage::Settle,
            stage_start: 0.,
            steady_since: None,
            axis: 0,
            capture: Capture {
                axis: AXES[0],
                ..Capture::default()
            },
            completed_samples: 0,
            origin: None,
            time_origin,
            last_sample: None,
            trim: [0.; 2],
            trim_time: time_origin,
            high_rate_since: None,
            pending: None,
            results: BTreeMap::new(),
        }
    }

    pub(super) fn preflight(
        options: &Options,
        t: &Telemetry,
        scene: &SimulatorState,
        cancel: &AtomicBool,
        has_preparation: bool,
    ) -> Result<(), String> {
        if scene.hil_probe_enabled {
            return Err("当前模型启用了台架闭环延迟探测。关闭探测并重载模型后再测".into());
        }
        if options.instance != 1 {
            return Err("请选择 HIL 主实例 01 进行悬停品质评估".into());
        }
        if has_preparation
            && (t.armed || t.values(Instant::now()).get("test/fc/landed") != Some(&1.))
        {
            return Err("执行起飞准备前需要确认着陆上锁".into());
        }
        if !has_preparation && (!t.armed || !matches!(t.mode, 2..=4)) {
            return Err(
                "请在主旋翼 HIL 实例 01 稳定悬停（ALTCTL、POSCTL 或 Hold）后启动评估".into(),
            );
        }
        python(None, cancel)?;
        Ok(())
    }

    pub(super) fn prepare_hover(
        options: &Options,
        expected: &Telemetry,
        origin: &SimulatorState,
        cancel: &AtomicBool,
        sequence: &mut u8,
    ) -> Result<(), String> {
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut transition = None;
        loop {
            let t = telemetry(options)?;
            let now = Instant::now();
            if cancel.load(Ordering::Acquire)
                || !t.fresh(now)
                || !t.hil
                || !same_target(&t, expected)
                || !t.armed
                || !receiver::configured(&t, 1)
                || !matches!(t.mode, 2..=4)
            {
                return Err("等待悬停反馈期间 HIL、模式或连接变化".into());
            }
            let scene = simulator(options.instance)?;
            if scene.epoch != origin.epoch || scene.model != origin.model || scene.hil_probe_enabled
            {
                return Err("仿真实例已变化或启用了台架探测".into());
            }
            if t.values(now).get("test/fc/landed") == Some(&0.) {
                let altctl = match &mut transition {
                    Some(pending) => confirmed(pending, &t)?,
                    None if t.mode == 2 => true,
                    None => {
                        transition = Some(send_command(
                            options,
                            Command {
                                owner: "hover-assessment".into(),
                                kind: 3,
                                argument: 2.,
                            },
                            &t,
                            sequence,
                            false,
                        )?);
                        false
                    }
                };
                if altctl && Feedback::new(&t, now).is_ok() {
                    return Ok(());
                }
            }
            if now >= deadline {
                return Err("未确认已离地、ALTCTL 或悬停遥测".into());
            }
            write_neutral(options, None, NEUTRAL, sequence)?;
            thread::sleep(Duration::from_millis(20));
        }
    }

    fn stage(&mut self, next: Stage, time: f64) {
        self.stage = next;
        self.stage_start = time;
        self.steady_since = None;
    }

    pub(super) fn harvest(&mut self) -> Result<(), String> {
        if let Some((axis, output)) = &self.pending {
            match output.try_recv() {
                Ok(result) => {
                    let result =
                        result.unwrap_or_else(|error| serde_json::json!({ "reason": error }));
                    self.results.insert((*axis).into(), result);
                    self.pending = None;
                }
                Err(mpsc::TryRecvError::Empty) => {}
                Err(mpsc::TryRecvError::Disconnected) => {
                    return Err("pyAircraftIden 工作进程提前退出".into())
                }
            }
        }
        Ok(())
    }

    pub(super) fn update(
        &mut self,
        time: f64,
        now: Instant,
        t: Option<&Telemetry>,
        cancel: &Arc<AtomicBool>,
    ) -> Result<[f64; 4], String> {
        let feedback = t.map(|t| Feedback::new(t, now)).transpose()?;
        if let Some(sample) = feedback {
            let origin = *self.origin.get_or_insert(sample.position);
            let high_rate_sustained = if sample.peak_rate() >= 90. {
                let onset = *self.high_rate_since.get_or_insert(sample.at);
                sample.at.saturating_duration_since(onset) >= Duration::from_millis(65)
            } else {
                self.high_rate_since = None;
                false
            };
            sample.check_envelope(origin, high_rate_sustained)?;
            let dt = now.saturating_duration_since(self.trim_time).as_secs_f64();
            self.trim_time = now;
            for (axis, target) in sample.target_trim(origin).into_iter().enumerate() {
                if axis != self.axis || !matches!(self.stage, Stage::Step | Stage::Brake) {
                    self.trim[axis] += (target - self.trim[axis]) * (1. - (-dt / 0.9).exp());
                }
            }
            if self.axis < AXES.len()
                && self.stage != Stage::Brake
                && self.last_sample.is_none_or(|last| sample.at > last)
                && sample.at >= self.time_origin
            {
                self.capture.samples.push([
                    sample.at.duration_since(self.time_origin).as_secs_f64(),
                    sample.angles[self.axis],
                    sample.rates[self.axis],
                ]);
                self.last_sample = Some(sample.at);
            }
        }
        self.harvest()?;
        let elapsed = time - self.stage_start;
        let steady = feedback.is_none_or(|sample| sample.steady());
        match self.stage {
            Stage::Settle | Stage::Baseline => {
                if steady {
                    let start = *self.steady_since.get_or_insert(time);
                    if time - start >= 1.5 {
                        let next = if self.stage == Stage::Settle {
                            Stage::Sweep
                        } else {
                            Stage::Step
                        };
                        self.stage(next, time);
                    }
                } else {
                    self.steady_since = None;
                }
                if elapsed > 15. {
                    return Err("未能稳定悬停，已停止评估".into());
                }
            }
            Stage::Sweep if elapsed >= CHIRP_SECONDS => self.stage(Stage::Baseline, time),
            Stage::Step if elapsed >= STEP_SECONDS => {
                self.stage(Stage::Brake, time);
                if t.is_some() {
                    let capture = std::mem::take(&mut self.capture);
                    self.completed_samples = capture.samples.len();
                    let (tx, rx) = mpsc::channel();
                    let cancel = Arc::clone(cancel);
                    thread::spawn(move || {
                        let _ = tx.send(python(Some(&capture), &cancel));
                    });
                    self.pending = Some((AXES[self.axis], rx));
                }
            }
            Stage::Brake if elapsed >= 3. * STEP_SECONDS && self.pending.is_none() => {
                self.axis += 1;
                self.completed_samples = 0;
                if let Some(axis) = AXES.get(self.axis) {
                    self.capture = Capture {
                        axis,
                        ..Capture::default()
                    };
                    self.stage(Stage::Settle, time);
                } else {
                    self.stage(Stage::Analyze, time);
                }
            }
            Stage::Analyze if self.pending.is_none() => self.stage(Stage::Complete, time),
            _ => {}
        }
        let mut command = NEUTRAL;
        command[..2].copy_from_slice(&self.trim);
        if self.axis < AXES.len() {
            let elapsed = time - self.stage_start;
            let amplitude = if self.axis == 2 {
                if self.stage == Stage::Sweep {
                    0.22 + 0.08 * ((elapsed - 9.) / 4.).clamp(0., 1.)
                } else {
                    0.22
                }
            } else {
                TILT_STICK_AMPLITUDE
            };
            let value = match self.stage {
                Stage::Sweep => chirp(
                    elapsed,
                    if self.axis == 2 {
                        YAW_START_HZ
                    } else {
                        START_HZ
                    },
                ),
                Stage::Step => 1.,
                Stage::Brake if elapsed < 2. * STEP_SECONDS => -1.,
                Stage::Brake if elapsed < 3. * STEP_SECONDS => 1.,
                _ => 0.,
            };
            command[self.axis] += amplitude * value * if self.axis == 1 { -1. } else { 1. };
        }
        Ok(command)
    }

    pub(super) fn sent(&mut self, at: Instant, command: [f64; 4]) {
        if self.axis >= AXES.len() || self.stage == Stage::Brake {
            return;
        }
        let time = at.duration_since(self.time_origin).as_secs_f64();
        match self.stage {
            Stage::Sweep => {
                self.capture.sweep.get_or_insert(time);
            }
            Stage::Step => {
                self.capture.step.get_or_insert(time);
            }
            _ => {}
        }
        let input = command[self.axis] * if self.axis == 1 { -1. } else { 1. };
        self.capture.commands.push([time, input]);
    }

    pub(super) fn status(&self, instance: u8, time: f64) -> AssessmentStatus {
        let progress = match self.stage {
            Stage::Settle => 0.,
            Stage::Sweep => (time - self.stage_start) / CHIRP_SECONDS * 0.8,
            Stage::Baseline => 0.8,
            Stage::Step => 0.87,
            Stage::Brake => 0.93,
            Stage::Analyze | Stage::Complete => 0.,
        };
        AssessmentStatus {
            instance,
            axis: AXES.get(self.axis).map(|axis| (*axis).into()),
            stage: self.stage.label().into(),
            progress: ((self.axis as f64 + progress) / 3.).clamp(0., 1.),
            samples: self.completed_samples + self.capture.samples.len(),
            results: self.results.clone(),
        }
    }

    pub(super) fn preparing(instance: u8) -> AssessmentStatus {
        AssessmentStatus {
            instance,
            stage: "preparation".into(),
            ..AssessmentStatus::default()
        }
    }

    pub(super) fn finished(&self) -> bool {
        self.stage == Stage::Complete
    }
}

fn chirp(t: f64, start_hz: f64) -> f64 {
    let k = (END_HZ / start_hz).ln() / CHIRP_SECONDS;
    let phase = std::f64::consts::TAU * start_hz * (k * t).exp_m1() / k;
    let taper = (t.min(CHIRP_SECONDS - t) / 1.5).clamp(0., 1.);
    let frequency = start_hz * (k * t).exp();
    phase.sin() * (1. - (std::f64::consts::PI * taper).cos()) * 0.5 * (3. / frequency).min(1.)
}

fn python(capture: Option<&Capture>, cancel: &AtomicBool) -> Analysis {
    let local = if cfg!(windows) {
        ".toolchains/hover-hq/Scripts/python.exe"
    } else {
        ".toolchains/hover-hq/bin/python"
    };
    let interpreter = std::env::var_os("JSBSIM_HOVER_PYTHON")
        .or_else(|| {
            std::env::current_dir()
                .ok()?
                .ancestors()
                .take(2)
                .map(|directory| directory.join(local))
                .find(|path| path.is_file())
                .map(PathBuf::into_os_string)
        })
        .unwrap_or_else(|| if cfg!(windows) { "python" } else { "python3" }.into());
    let mut command = Process::new(interpreter);
    command
        .args(["-c", include_str!("hover_hq.py")])
        .env("MPLBACKEND", "Agg")
        .env("OPENBLAS_NUM_THREADS", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if capture.is_none() {
        command.arg("--check");
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("无法启动评估 Python，检查 JSBSIM_HOVER_PYTHON：{e}"))?;
    let mut out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    let out = thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = out.read_to_end(&mut bytes);
        bytes
    });
    let err = thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = err.read_to_end(&mut bytes);
        bytes
    });
    let mut stdin = child.stdin.take().unwrap();
    let input_error = capture.and_then(|capture| serde_json::to_writer(&mut stdin, capture).err());
    let _ = stdin.flush();
    drop(stdin);
    let deadline = Instant::now() + Duration::from_secs(12);
    let status = loop {
        if let Ok(Some(status)) = child.try_wait() {
            break status;
        }
        if cancel.load(Ordering::Acquire) || Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err("pyAircraftIden 分析超时或已取消".into());
        }
        thread::sleep(Duration::from_millis(15));
    };
    let stderr = err.join().unwrap_or_default();
    let stdout = out.join().unwrap_or_default();
    if !status.success() || input_error.is_some() {
        let detail = String::from_utf8_lossy(&stderr);
        return Err(format!(
            "pyAircraftIden 未能运行：{}",
            detail.lines().last().unwrap_or("请检查 Python 依赖")
        ));
    }
    serde_json::from_slice(&stdout).map_err(|e| format!("pyAircraftIden 结果解析失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn template_drives_three_single_axis_maneuvers() {
        let source = include_str!("../../../examples/flight-tests/hover-handling-qualities.xml");
        assert!(xml::parse(source)
            .unwrap()
            .properties
            .contains_key(REQUIREMENT));
        let now = Instant::now();
        let cancel = Arc::new(AtomicBool::new(false));
        let mut assessment = Assessment::new(now);
        let mut step_time = 0.;
        for (axis, expected) in [TILT_STICK_AMPLITUDE, -TILT_STICK_AMPLITUDE, 0.22]
            .into_iter()
            .enumerate()
        {
            for time in [0., 2., 34., 36.] {
                assert_eq!(
                    assessment
                        .update(step_time + time, now, None, &cancel)
                        .unwrap(),
                    NEUTRAL
                );
            }
            let rc = assessment
                .update(step_time + 38., now, None, &cancel)
                .unwrap();
            let mut target = NEUTRAL;
            target[axis] = expected;
            assert_eq!(rc, target);
            assessment
                .update(step_time + 40., now, None, &cancel)
                .unwrap();
            assessment
                .update(step_time + 45., now, None, &cancel)
                .unwrap();
            step_time += 46.;
        }
        assessment.update(step_time, now, None, &cancel).unwrap();
        assert!(assessment.finished());
        assert!(assessment.results.is_empty());
    }
}
