use crate::px4_files::{value, UlogReader};
use std::{collections::HashMap, io::Read};

const MAX_SAMPLES: usize = 2_000_000;
const THRUST_PARAMETERS: [&str; 6] = [
    "SYS_AUTOSTART",
    "SYS_HITL",
    "CA_MQ_TCURVE",
    "CA_MQ_TMAX",
    "CA_MQ_ARANGE",
    "CA_MQ_BRANGE",
];
const INERTIA_PARAMETERS: [&str; 7] = [
    "SYS_AUTOSTART",
    "SYS_HITL",
    "CA_MQ_L",
    "CA_MQ_B",
    "CA_MQ_ARANGE",
    "CA_MQ_BRANGE",
    "CA_MQ_MMAX",
];

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ReadMode {
    Thrust,
    ControlEffectiveness,
    CalibratedRpm,
    GroundEffectCommands,
    GroundEffectRpm,
}

impl ReadMode {
    fn ground_effect(self) -> bool {
        matches!(self, Self::GroundEffectCommands | Self::GroundEffectRpm)
    }

    fn rpm(self) -> bool {
        matches!(self, Self::CalibratedRpm | Self::GroundEffectRpm)
    }
}

pub(super) struct LocalMotion {
    pub(super) xyz: [f64; 3],
    pub(super) velocity: [f64; 3],
    pub(super) z_valid: bool,
    pub(super) velocity_valid: bool,
    pub(super) reset: [u8; 2],
    pub(super) range_height: Option<f64>,
}

pub(super) struct Sample<T> {
    pub(super) time_us: u64,
    pub(super) value: T,
}

pub(super) fn held<T>(samples: &[Sample<T>], time: u64, max_age: u64) -> Option<&T> {
    let at = samples.partition_point(|sample| sample.time_us <= time);
    let sample = samples.get(at.checked_sub(1)?)?;
    (time - sample.time_us <= max_age).then_some(&sample.value)
}

pub(super) fn rpm_at(samples: &[Sample<f64>], time: u64) -> Option<f64> {
    let next = samples.partition_point(|sample| sample.time_us <= time);
    let before = samples.get(next.checked_sub(1)?)?;
    let after = samples.get(next)?;
    let interval = after.time_us - before.time_us;
    if interval > 100_000 || before.value <= 0. || after.value <= 0. {
        return None;
    }
    let fraction = (time - before.time_us) as f64 / interval as f64;
    Some(before.value + fraction * (after.value - before.value))
}

#[derive(Default)]
pub(super) struct Flight {
    pub(super) start_time_us: u64,
    pub(super) sitl: bool,
    pub(super) software_revision: String,
    pub(super) parameters: HashMap<String, f64>,
    pub(super) motors: Vec<Sample<[f64; 4]>>,
    pub(super) servos: Vec<Sample<[f64; 8]>>,
    pub(super) acceleration: Vec<Sample<f64>>,
    pub(super) battery: Vec<Sample<f64>>,
    pub(super) armed: Vec<Sample<bool>>,
    pub(super) on_ground: Vec<Sample<bool>>,
    pub(super) board_offset_changes: Vec<u64>,
    pub(super) rates: Vec<Sample<[f64; 3]>>,
    pub(super) torque_commands: Vec<Sample<[f64; 3]>>,
    pub(super) allocation_ok: Vec<Sample<bool>>,
    pub(super) rpm: [Vec<Sample<f64>>; 4],
    pub(super) landed: Vec<Sample<bool>>,
    pub(super) motion: Vec<Sample<LocalMotion>>,
    pub(super) attitude_cosine: Vec<Sample<f64>>,
    pub(super) actuation_available: Vec<Sample<bool>>,
    pub(super) battery_critical: Vec<Sample<bool>>,
    pub(super) failsafe: Vec<Sample<bool>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Topic {
    Motors,
    Servos,
    Acceleration,
    Battery,
    Armed,
    OnGround,
    Rates,
    TorqueCommand,
    Allocation,
    Esc,
    LocalMotion,
    Attitude,
    ActuatorArmed,
}

impl Topic {
    fn from_name(name: &str, mode: ReadMode) -> Option<Self> {
        Some(match name {
            "actuator_motors" if mode != ReadMode::ControlEffectiveness => Self::Motors,
            "actuator_servos" if mode != ReadMode::ControlEffectiveness => Self::Servos,
            "vehicle_acceleration" if mode == ReadMode::Thrust || mode.ground_effect() => {
                Self::Acceleration
            }
            "battery_status" if mode == ReadMode::Thrust || mode.ground_effect() => Self::Battery,
            "vehicle_status" => Self::Armed,
            "vehicle_land_detected" => Self::OnGround,
            "vehicle_angular_velocity" if mode != ReadMode::Thrust => Self::Rates,
            "vehicle_torque_setpoint" if mode == ReadMode::ControlEffectiveness => {
                Self::TorqueCommand
            }
            "control_allocator_status"
                if mode == ReadMode::CalibratedRpm || mode == ReadMode::ControlEffectiveness =>
            {
                Self::Allocation
            }
            "esc_status" if mode.rpm() => Self::Esc,
            "vehicle_local_position" if mode.ground_effect() => Self::LocalMotion,
            "vehicle_attitude" if mode.ground_effect() => Self::Attitude,
            "actuator_armed" if mode.ground_effect() => Self::ActuatorArmed,
            _ => return None,
        })
    }
}

struct Layout {
    topic: Topic,
    time: usize,
    data: usize,
    flag: Option<usize>,
    esc: Option<EscLayout>,
    motion: Option<MotionLayout>,
    safety_flags: Vec<usize>,
}

struct MotionLayout {
    xyz: [usize; 3],
    velocity: [usize; 3],
    valid: [usize; 3],
    reset: [usize; 2],
    range: Option<[usize; 3]>,
}

struct EscLayout {
    stride: usize,
    timestamp: usize,
    rpm: usize,
    function: usize,
}

fn fields(format: &str) -> impl Iterator<Item = Result<(&str, &str, usize), String>> {
    format
        .split(';')
        .filter(|part| !part.trim().is_empty())
        .map(|definition| {
            let (kind, label) = definition
                .trim()
                .split_once(' ')
                .ok_or("ULog 字段定义无效")?;
            let (kind, size) = match kind.split_once('[') {
                Some((kind, n)) => (
                    kind,
                    n.strip_suffix(']')
                        .and_then(|n| n.parse::<usize>().ok())
                        .filter(|n| (1..=65535).contains(n))
                        .ok_or("ULog 数组定义无效")?,
                ),
                None => (kind, 1),
            };
            Ok((kind, label.trim(), size))
        })
}

fn width(kind: &str) -> Result<usize, String> {
    Ok(match kind {
        "int8_t" | "uint8_t" | "bool" | "char" => 1,
        "int16_t" | "uint16_t" => 2,
        "int32_t" | "uint32_t" | "float" => 4,
        "int64_t" | "uint64_t" | "double" => 8,
        _ => return Err(format!("未知的 ULog 类型 {kind}")),
    })
}

fn field(format: &str, name: &str, expected: &str, count: usize) -> Result<usize, String> {
    offset_of(format, name, expected, count, 0)
}

fn offset_of(
    format: &str,
    name: &str,
    expected: &str,
    count: usize,
    esc_width: usize,
) -> Result<usize, String> {
    let mut offset = 0;
    for definition in fields(format) {
        let (kind, label, size) = definition?;
        if label.trim() == name {
            return if kind == expected && size >= count {
                Ok(offset)
            } else {
                Err(format!("ULog 字段 {name} 的类型或数组长度不匹配"))
            };
        }
        offset += if kind == "esc_report" && esc_width > 0 {
            esc_width
        } else {
            width(kind)?
        } * size;
    }
    Err(format!("ULog 缺少字段 {name}"))
}

impl Layout {
    fn new(
        topic: Topic,
        format: &str,
        report: Option<&str>,
        mode: ReadMode,
    ) -> Result<Self, String> {
        if topic == Topic::Esc {
            let report = report.ok_or("缺少 esc_report 的 ULog 定义")?;
            let stride = fields(report).try_fold(0, |sum, entry| {
                let (kind, _, count) = entry?;
                Ok::<_, String>(sum + width(kind)? * count)
            })?;
            return Ok(Self {
                topic,
                time: offset_of(format, "timestamp", "uint64_t", 1, stride)?,
                data: offset_of(format, "esc", "esc_report", 4, stride)?,
                flag: Some(offset_of(format, "esc_online_flags", "uint8_t", 1, stride)?),
                esc: Some(EscLayout {
                    stride,
                    timestamp: field(report, "timestamp", "uint64_t", 1)?,
                    rpm: field(report, "esc_rpm", "int32_t", 1)?,
                    function: field(report, "actuator_function", "uint8_t", 1)?,
                }),
                motion: None,
                safety_flags: Vec::new(),
            });
        }
        if topic == Topic::LocalMotion {
            let motion = MotionLayout {
                xyz: [
                    field(format, "x", "float", 1)?,
                    field(format, "y", "float", 1)?,
                    field(format, "z", "float", 1)?,
                ],
                velocity: [
                    field(format, "vx", "float", 1)?,
                    field(format, "vy", "float", 1)?,
                    field(format, "vz", "float", 1)?,
                ],
                valid: [
                    field(format, "z_valid", "bool", 1)?,
                    field(format, "v_xy_valid", "bool", 1)?,
                    field(format, "v_z_valid", "bool", 1)?,
                ],
                reset: [
                    field(format, "xy_reset_counter", "uint8_t", 1)?,
                    field(format, "z_reset_counter", "uint8_t", 1)?,
                ],
                range: field(format, "dist_bottom", "float", 1)
                    .ok()
                    .zip(field(format, "dist_bottom_valid", "bool", 1).ok())
                    .zip(field(format, "dist_bottom_sensor_bitfield", "uint8_t", 1).ok())
                    .map(|((height, valid), sensors)| [height, valid, sensors]),
            };
            return Ok(Self {
                topic,
                time: field(format, "timestamp", "uint64_t", 1)?,
                data: 0,
                flag: None,
                esc: None,
                motion: Some(motion),
                safety_flags: Vec::new(),
            });
        }
        let time_name = match topic {
            Topic::Acceleration | Topic::Rates => "timestamp_sample",
            _ => "timestamp",
        };
        let (data, flag) = match topic {
            Topic::Motors => (field(format, "control", "float", 4)?, None),
            Topic::Servos => (field(format, "control", "float", 8)?, None),
            Topic::Acceleration => (field(format, "xyz", "float", 3)? + 8, None),
            Topic::Battery => (
                field(format, "voltage_v", "float", 1)?,
                Some(field(format, "connected", "bool", 1)?),
            ),
            Topic::Armed => (field(format, "arming_state", "uint8_t", 1)?, None),
            Topic::OnGround => (
                field(format, "ground_contact", "bool", 1)?,
                Some(field(format, "landed", "bool", 1)?),
            ),
            Topic::Rates | Topic::TorqueCommand => (field(format, "xyz", "float", 3)?, None),
            Topic::Allocation => (field(format, "torque_setpoint_achieved", "bool", 1)?, None),
            Topic::Attitude => (field(format, "q", "float", 4)?, None),
            Topic::ActuatorArmed => (field(format, "armed", "bool", 1)?, None),
            Topic::Esc | Topic::LocalMotion => unreachable!(),
        };
        let safety_flags = match topic {
            Topic::Armed if mode.ground_effect() => vec![field(format, "failsafe", "bool", 1)?],
            Topic::Battery if mode.ground_effect() => vec![field(format, "warning", "uint8_t", 1)?],
            Topic::ActuatorArmed => {
                let flag = |current, legacy| {
                    field(format, current, "bool", 1).or_else(|_| field(format, legacy, "bool", 1))
                };
                vec![
                    field(format, "lockdown", "bool", 1)?,
                    flag("kill", "manual_lockdown")?,
                    flag("termination", "force_failsafe")?,
                    field(format, "in_esc_calibration_mode", "bool", 1)?,
                ]
            }
            _ => Vec::new(),
        };
        Ok(Self {
            topic,
            time: field(format, time_name, "uint64_t", 1)?,
            data,
            flag,
            esc: None,
            motion: None,
            safety_flags,
        })
    }

    fn read(&self, bytes: &[u8], flight: &mut Flight) -> Result<u64, String> {
        fn at<const N: usize>(bytes: &[u8], offset: usize) -> Result<[u8; N], String> {
            bytes
                .get(offset..offset + N)
                .and_then(|slice| slice.try_into().ok())
                .ok_or_else(|| "ULog 数据记录短于字段定义".into())
        }
        fn floats<const N: usize>(bytes: &[u8], offset: usize) -> Result<[f64; N], String> {
            let mut values = [0.0; N];
            for (i, val) in values.iter_mut().enumerate() {
                *val = f32::from_le_bytes(at(bytes, offset + i * 4)?) as f64;
            }
            Ok(values)
        }
        let time_us = u64::from_le_bytes(at(bytes, self.time)?);
        if time_us == 0 {
            return Ok(0);
        }
        let flag = self
            .flag
            .map(|offset| at::<1>(bytes, offset).map(|byte| byte[0]))
            .transpose()?
            .unwrap_or_default();
        let data = self.data;
        match self.topic {
            Topic::Motors => flight.motors.push(Sample {
                time_us,
                value: floats(bytes, data)?,
            }),
            Topic::Servos => flight.servos.push(Sample {
                time_us,
                value: floats(bytes, data)?,
            }),
            Topic::Acceleration => flight.acceleration.push(Sample {
                time_us,
                value: floats::<1>(bytes, data)?[0],
            }),
            Topic::Battery => {
                let voltage = floats::<1>(bytes, data)?[0];
                flight.battery.push(Sample {
                    time_us,
                    value: if flag != 0 { voltage } else { f64::NAN },
                });
                if let Some(&offset) = self.safety_flags.first() {
                    flight.battery_critical.push(Sample {
                        time_us,
                        value: at::<1>(bytes, offset)?[0] >= 2,
                    });
                }
            }
            Topic::Armed => {
                flight.armed.push(Sample {
                    time_us,
                    value: at::<1>(bytes, data)?[0] == 2,
                });
                if let Some(&offset) = self.safety_flags.first() {
                    flight.failsafe.push(Sample {
                        time_us,
                        value: at::<1>(bytes, offset)?[0] != 0,
                    });
                }
            }
            Topic::OnGround => {
                flight.on_ground.push(Sample {
                    time_us,
                    value: at::<1>(bytes, data)?[0] != 0 || flag != 0,
                });
                flight.landed.push(Sample {
                    time_us,
                    value: flag != 0,
                });
            }
            Topic::Rates => flight.rates.push(Sample {
                time_us,
                value: floats(bytes, data)?,
            }),
            Topic::TorqueCommand => flight.torque_commands.push(Sample {
                time_us,
                value: floats(bytes, data)?,
            }),
            Topic::Allocation => flight.allocation_ok.push(Sample {
                time_us,
                value: at::<1>(bytes, data)?[0] != 0,
            }),
            Topic::Esc => {
                let esc = self.esc.as_ref().expect("ESC layout");
                for slot in 0..u8::BITS as usize {
                    if flag & (1 << slot) == 0 {
                        continue;
                    }
                    let base = data + slot * esc.stride;
                    let motor = at::<1>(bytes, base + esc.function)?[0];
                    if !(101..=104).contains(&motor) {
                        continue;
                    }
                    let sample_time = u64::from_le_bytes(at(bytes, base + esc.timestamp)?);
                    let rpm = i32::from_le_bytes(at(bytes, base + esc.rpm)?);
                    let samples = &mut flight.rpm[usize::from(motor - 101)];
                    if sample_time != 0
                        && samples
                            .last()
                            .is_none_or(|sample| sample.time_us != sample_time)
                    {
                        samples.push(Sample {
                            time_us: sample_time,
                            value: f64::from(rpm),
                        });
                    }
                }
            }
            Topic::LocalMotion => {
                let layout = self.motion.as_ref().expect("local position layout");
                let one = |offset| floats::<1>(bytes, offset).map(|data| data[0]);
                let triplet = |[x, y, z]: [usize; 3]| Ok::<_, String>([one(x)?, one(y)?, one(z)?]);
                let byte = |offset| at::<1>(bytes, offset).map(|value| value[0]);
                let range_height = match layout.range {
                    Some([height, validity, sensors])
                        if byte(validity)? != 0 && byte(sensors)? & 1 != 0 =>
                    {
                        let height = one(height)?;
                        (height.is_finite() && height > 0.).then_some(height)
                    }
                    _ => None,
                };
                flight.motion.push(Sample {
                    time_us,
                    value: LocalMotion {
                        xyz: triplet(layout.xyz)?,
                        velocity: triplet(layout.velocity)?,
                        z_valid: byte(layout.valid[0])? != 0,
                        velocity_valid: byte(layout.valid[1])? != 0 && byte(layout.valid[2])? != 0,
                        reset: [byte(layout.reset[0])?, byte(layout.reset[1])?],
                        range_height,
                    },
                });
            }
            Topic::Attitude => {
                let [w, x, y, z] = floats::<4>(bytes, data)?;
                let norm = w * w + x * x + y * y + z * z;
                if (0.95..=1.05).contains(&norm) {
                    flight.attitude_cosine.push(Sample {
                        time_us,
                        value: 1. - 2. * (x * x + y * y) / norm,
                    });
                }
            }
            Topic::ActuatorArmed => {
                let mut available = at::<1>(bytes, data)?[0] != 0;
                for &offset in &self.safety_flags {
                    available &= at::<1>(bytes, offset)?[0] == 0;
                }
                flight.actuation_available.push(Sample {
                    time_us,
                    value: available,
                });
            }
        }
        Ok(time_us)
    }
}

pub(super) fn read(reader: impl Read, size: u64, mode: ReadMode) -> Result<Flight, String> {
    let mut log = UlogReader::new(reader, size)?;
    let mut flight = Flight {
        start_time_us: log.start_time_us,
        ..Flight::default()
    };
    let mut formats = HashMap::new();
    let mut active = HashMap::new();
    let mut total_samples = 0;
    let mut latest_time = 0;
    while let Some((kind, bytes)) = log.next()? {
        match kind {
            b'B' if bytes.len() >= 16 => {
                // ULog v1 defines only the appended-data flag as compatible with this reader.
                if bytes[8] & !1 != 0 || bytes[9..16].iter().any(|&byte| byte != 0) {
                    return Err("ULog 使用了尚未支持的数据格式标志".into());
                }
            }
            b'F' => {
                if let Ok(text) = std::str::from_utf8(bytes) {
                    if let Some((name, format)) = text.split_once(':') {
                        if Topic::from_name(name, mode).is_some()
                            || (mode.rpm() && name == "esc_report")
                        {
                            formats.insert(name.to_owned(), format.to_owned());
                        }
                    }
                }
            }
            b'A' if bytes.len() >= 3 => {
                let id = u16::from_le_bytes([bytes[1], bytes[2]]);
                active.remove(&id);
                if bytes[0] == 0 {
                    let name = std::str::from_utf8(&bytes[3..]).unwrap_or_default();
                    if let Some(topic) = Topic::from_name(name, mode) {
                        let format = formats
                            .get(name)
                            .ok_or_else(|| format!("缺少 {name} 的 ULog 定义"))?;
                        active.insert(
                            id,
                            Layout::new(
                                topic,
                                format,
                                formats.get("esc_report").map(String::as_str),
                                mode,
                            )
                            .map_err(|e| format!("{name}：{e}"))?,
                        );
                    }
                }
            }
            b'R' if bytes.len() >= 2 => {
                active.remove(&u16::from_le_bytes([bytes[0], bytes[1]]));
            }
            b'D' if bytes.len() >= 2 => {
                let id = u16::from_le_bytes([bytes[0], bytes[1]]);
                if let Some(layout) = active.get(&id) {
                    total_samples += 1;
                    if total_samples > MAX_SAMPLES {
                        return Err("辨识数据量过大，请使用较短的实飞日志".into());
                    }
                    latest_time = latest_time.max(layout.read(&bytes[2..], &mut flight)?);
                }
            }
            b'I' if (mode.rpm() || mode.ground_effect()) && !bytes.is_empty() => {
                let value_start = 1 + usize::from(bytes[0]);
                if let (Some(key), Some(value)) =
                    (bytes.get(1..value_start), bytes.get(value_start..))
                {
                    if key.ends_with(b" ver_hw")
                        && String::from_utf8_lossy(value)
                            .to_ascii_uppercase()
                            .contains("SITL")
                    {
                        flight.sitl = true;
                    }
                    if mode.ground_effect() && key.ends_with(b" ver_sw") {
                        flight.software_revision = String::from_utf8_lossy(value)
                            .trim_end_matches('\0')
                            .to_ascii_lowercase();
                    }
                }
            }
            b'P' if !bytes.is_empty() => {
                let Some(key) = bytes.get(1..1 + bytes[0] as usize) else {
                    continue;
                };
                let Ok(key_text) = std::str::from_utf8(key) else {
                    continue;
                };
                let name = key_text.split_whitespace().last().unwrap_or_default();
                let parameters = match mode {
                    ReadMode::Thrust
                    | ReadMode::GroundEffectCommands
                    | ReadMode::GroundEffectRpm => &THRUST_PARAMETERS[..],
                    ReadMode::ControlEffectiveness => &INERTIA_PARAMETERS[..2],
                    ReadMode::CalibratedRpm => &INERTIA_PARAMETERS[..],
                };
                if parameters.contains(&name) {
                    let number = value(&bytes[1 + key.len()..], key_text)
                        .as_f64()
                        .ok_or_else(|| format!("无效的日志参数 {name}"))?;
                    if let Some(previous) = flight.parameters.insert(name.to_owned(), number) {
                        if previous != number {
                            return Err(format!("飞行期间 {name} 有变更，请使用构型固定的日志"));
                        }
                    }
                } else if latest_time != 0
                    && matches!(
                        name,
                        "SENS_BOARD_X_OFF" | "SENS_BOARD_Y_OFF" | "SENS_BOARD_Z_OFF"
                    )
                {
                    flight.board_offset_changes.push(latest_time);
                }
            }
            _ => {}
        }
    }
    if log.truncated {
        return Err("ULog 尾部不完整，请重新下载日志".into());
    }
    if mode.ground_effect()
        && (flight.sitl
            || flight.parameters.get("SYS_HITL") != Some(&0.)
            || flight.parameters.get("SYS_AUTOSTART") != Some(&19002.))
    {
        return Err("地效辨识仅使用 MorphQuad2（机架 19002）的实飞日志".into());
    }
    sort(&mut flight.armed, "vehicle_status")?;
    sort(&mut flight.on_ground, "vehicle_land_detected")?;
    match mode {
        ReadMode::Thrust | ReadMode::GroundEffectCommands | ReadMode::GroundEffectRpm => {
            sort(&mut flight.motors, "actuator_motors")?;
            sort(&mut flight.servos, "actuator_servos")?;
            sort(&mut flight.acceleration, "vehicle_acceleration")?;
            if mode != ReadMode::GroundEffectRpm {
                sort(&mut flight.battery, "battery_status")?;
            }
        }
        ReadMode::ControlEffectiveness => {
            sort(&mut flight.torque_commands, "vehicle_torque_setpoint")?
        }
        ReadMode::CalibratedRpm => {
            sort(&mut flight.motors, "actuator_motors")?;
            sort(&mut flight.servos, "actuator_servos")?;
        }
    }
    if mode.rpm() {
        for (motor, samples) in flight.rpm.iter_mut().enumerate() {
            if samples
                .iter()
                .filter(|sample| sample.value > 0.)
                .take(2)
                .count()
                < 2
            {
                return Err(format!("ULog 缺少 Motor {} 的有效 ESC 转速反馈", motor + 1));
            }
            samples.sort_by_key(|sample| sample.time_us);
        }
    }
    if mode.ground_effect() {
        sort(&mut flight.landed, "vehicle_land_detected")?;
        sort(&mut flight.motion, "vehicle_local_position")?;
        sort(&mut flight.attitude_cosine, "vehicle_attitude")?;
        sort(&mut flight.actuation_available, "actuator_armed")?;
        sort(&mut flight.failsafe, "vehicle_status.failsafe")?;
        flight.battery_critical.sort_by_key(|sample| sample.time_us);
    }
    if mode != ReadMode::Thrust {
        sort(&mut flight.rates, "vehicle_angular_velocity")?;
        flight.allocation_ok.sort_by_key(|sample| sample.time_us);
    }
    Ok(flight)
}

fn sort<T>(samples: &mut [Sample<T>], name: &str) -> Result<(), String> {
    if samples.is_empty() {
        return Err(format!("ULog 缺少 {name} 实例 0 的数据"));
    }
    samples.sort_by_key(|sample| sample.time_us);
    Ok(())
}
