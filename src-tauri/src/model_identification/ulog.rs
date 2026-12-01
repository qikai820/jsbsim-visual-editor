use crate::px4_files::{value, UlogReader};
use std::{collections::HashMap, io::Read};

const MAX_SAMPLES: usize = 2_000_000;
const PARAMETERS: [&str; 6] = [
    "SYS_AUTOSTART",
    "SYS_HITL",
    "CA_MQ_TCURVE",
    "CA_MQ_TMAX",
    "CA_MQ_ARANGE",
    "CA_MQ_BRANGE",
];

pub(super) struct Sample<T> {
    pub(super) time_us: u64,
    pub(super) value: T,
}

#[derive(Default)]
pub(super) struct Flight {
    pub(super) parameters: HashMap<String, f64>,
    pub(super) motors: Vec<Sample<[f64; 4]>>,
    pub(super) servos: Vec<Sample<[f64; 8]>>,
    pub(super) acceleration: Vec<Sample<f64>>,
    pub(super) battery: Vec<Sample<f64>>,
    pub(super) armed: Vec<Sample<bool>>,
    pub(super) on_ground: Vec<Sample<bool>>,
    pub(super) board_offset_changes: Vec<u64>,
}

#[derive(Clone, Copy)]
enum Topic {
    Motors,
    Servos,
    Acceleration,
    Battery,
    Armed,
    OnGround,
}

impl Topic {
    fn from_name(name: &str) -> Option<Self> {
        Some(match name {
            "actuator_motors" => Self::Motors,
            "actuator_servos" => Self::Servos,
            "vehicle_acceleration" => Self::Acceleration,
            "battery_status" => Self::Battery,
            "vehicle_status" => Self::Armed,
            "vehicle_land_detected" => Self::OnGround,
            _ => return None,
        })
    }
}

struct Layout {
    topic: Topic,
    time: usize,
    data: usize,
    flag: Option<usize>,
}

fn field(format: &str, name: &str, expected: &str, count: usize) -> Result<usize, String> {
    let mut offset = 0;
    for definition in format.split(';').filter(|part| !part.trim().is_empty()) {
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
        if label.trim() == name {
            return if kind == expected && size >= count {
                Ok(offset)
            } else {
                Err(format!("ULog 字段 {name} 的类型或数组长度不匹配"))
            };
        }
        let width = match kind {
            "int8_t" | "uint8_t" | "bool" | "char" => 1,
            "int16_t" | "uint16_t" => 2,
            "int32_t" | "uint32_t" | "float" => 4,
            "int64_t" | "uint64_t" | "double" => 8,
            _ => return Err(format!("无法定位 ULog 字段 {name}，未知类型 {kind}")),
        };
        offset += width * size;
    }
    Err(format!("ULog 缺少字段 {name}"))
}

impl Layout {
    fn new(topic: Topic, format: &str) -> Result<Self, String> {
        let time_name = match topic {
            Topic::Acceleration => "timestamp_sample",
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
        };
        Ok(Self {
            topic,
            time: field(format, time_name, "uint64_t", 1)?,
            data,
            flag,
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
            .map(|offset| at::<1>(bytes, offset).map(|byte| byte[0] != 0))
            .transpose()?
            .unwrap_or(false);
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
                    value: if flag { voltage } else { f64::NAN },
                });
            }
            Topic::Armed => flight.armed.push(Sample {
                time_us,
                value: at::<1>(bytes, data)?[0] == 2,
            }),
            Topic::OnGround => flight.on_ground.push(Sample {
                time_us,
                value: at::<1>(bytes, data)?[0] != 0 || flag,
            }),
        }
        Ok(time_us)
    }
}

pub(super) fn read(reader: impl Read, size: u64) -> Result<Flight, String> {
    let mut log = UlogReader::new(reader, size)?;
    let mut flight = Flight::default();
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
                        if Topic::from_name(name).is_some() {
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
                    if let Some(topic) = Topic::from_name(name) {
                        let format = formats
                            .get(name)
                            .ok_or_else(|| format!("缺少 {name} 的 ULog 定义"))?;
                        active.insert(
                            id,
                            Layout::new(topic, format).map_err(|e| format!("{name}：{e}"))?,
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
            b'P' if !bytes.is_empty() => {
                let Some(key) = bytes.get(1..1 + bytes[0] as usize) else {
                    continue;
                };
                let Ok(key_text) = std::str::from_utf8(key) else {
                    continue;
                };
                let name = key_text.split_whitespace().last().unwrap_or_default();
                if PARAMETERS.contains(&name) {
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
    sort(&mut flight.motors, "actuator_motors")?;
    sort(&mut flight.servos, "actuator_servos")?;
    sort(&mut flight.acceleration, "vehicle_acceleration")?;
    sort(&mut flight.battery, "battery_status")?;
    sort(&mut flight.armed, "vehicle_status")?;
    sort(&mut flight.on_ground, "vehicle_land_detected")?;
    Ok(flight)
}

fn sort<T>(samples: &mut [Sample<T>], name: &str) -> Result<(), String> {
    if samples.is_empty() {
        return Err(format!("ULog 缺少 {name} 实例 0 的数据"));
    }
    samples.sort_by_key(|sample| sample.time_us);
    Ok(())
}
