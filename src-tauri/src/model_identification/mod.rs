mod fit;
mod ground_effect;
mod inertia;
mod ulog;

use crate::dialog_language::DialogLanguage;
use crate::px4_files::{choose, choose_paths, MAX_LOG};
use ground_effect::{FlightEvidence, GroundEffectMethod, GroundEffectReport, GroundEffectSettings};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::File,
    io::{BufReader, Read, Seek},
    process::{Command, Stdio},
};
use tauri::Url;

const DESIGN_MASS_KG: f64 = 6.8;

#[derive(Serialize)]
pub struct Identification {
    schema_version: u8,
    model: &'static str,
    airframe: u16,
    log_id: String,
    source: String,
    mass_kg: f64,
    mass_from_user: bool,
    motor_command: fit::Range,
    bus_voltage_v: fit::Range,
    validation: fit::Metrics,
    vertical_model: Option<fit::VerticalModel>,
}

fn log_id_is_valid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, byte)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

fn flight_review_urls(address: &str) -> Result<(String, Url, Url), String> {
    let mut source =
        Url::parse(address.trim()).map_err(|_| "请输入完整的 Flight Review 日志地址")?;
    if !matches!(source.scheme(), "http" | "https")
        || source.host_str().is_none()
        || !source.username().is_empty()
        || source.password().is_some()
    {
        return Err("请使用 HTTP 或 HTTPS 的 Flight Review 日志链接".into());
    }
    if !matches!(
        source.path().trim_end_matches('/').rsplit('/').next(),
        Some("plot_app" | "download" | "3d")
    ) {
        return Err("请输入 Flight Review 的日志页面或下载地址".into());
    }
    let mut ids = source.query_pairs().filter(|(key, _)| key == "log");
    let id = ids
        .next()
        .map(|(_, id)| id.into_owned())
        .filter(|id| log_id_is_valid(id) && ids.next().is_none())
        .ok_or("Flight Review 地址须包含一个有效的 log 日志 ID")?;
    source.set_fragment(None);
    source.set_query(None);
    source
        .path_segments_mut()
        .map_err(|_| "Flight Review 地址无效")?
        .pop_if_empty()
        .pop()
        .push("plot_app");
    source.query_pairs_mut().append_pair("log", &id);
    let mut download = source.clone();
    download
        .path_segments_mut()
        .map_err(|_| "Flight Review 下载路径无效")?
        .pop()
        .push("download");
    Ok((id, source, download))
}

fn download_log(url: &Url) -> Result<(File, u64), String> {
    let mut file = tempfile::tempfile().map_err(|e| format!("无法创建日志临时文件：{e}"))?;
    let output_file = file.try_clone().map_err(|e| e.to_string())?;
    let output = Command::new("curl")
        .args([
            "--disable",
            "--silent",
            "--show-error",
            "--fail",
            "--location",
            "--max-redirs",
            "4",
            "--proto",
            "=http,https",
            "--proto-redir",
            "=http,https",
            "--connect-timeout",
            "8",
            "--max-time",
            "90",
            "--max-filesize",
        ])
        .arg(MAX_LOG.to_string())
        .arg(url.as_str())
        .stdout(Stdio::from(output_file))
        .output()
        .map_err(|e| format!("无法运行 curl 下载 Flight Review 日志：{e}"))?;
    if !output.status.success() {
        let details = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Flight Review 日志下载失败：{}", details.trim()));
    }
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    file.rewind().map_err(|e| e.to_string())?;
    Ok((file, size))
}

fn identify(address: &str, flight_mass_kg: Option<f64>) -> Result<Identification, String> {
    let (log_id, source, download) = flight_review_urls(address)?;
    let mass_kg = flight_mass_kg.unwrap_or(DESIGN_MASS_KG);
    if !mass_kg.is_finite() || mass_kg <= 0. {
        return Err("请填写大于 0 的实飞起飞质量".into());
    }
    let (file, size) = download_log(&download)?;
    let flight = ulog::read(BufReader::new(file), size, ulog::ReadMode::Thrust)?;
    let result = fit::identify(&flight, mass_kg)?;
    Ok(Identification {
        schema_version: 1,
        model: "MorphQuad2",
        airframe: 19002,
        log_id,
        source: source.into(),
        mass_kg,
        mass_from_user: flight_mass_kg.is_some(),
        motor_command: result.motor_command,
        bus_voltage_v: result.bus_voltage_v,
        validation: result.validation,
        vertical_model: result.vertical_model,
    })
}

#[tauri::command]
pub async fn identify_flight_model(
    address: String,
    flight_mass_kg: Option<f64>,
) -> Result<Identification, String> {
    crate::run_blocking(move || identify(&address, flight_mass_kg)).await
}

#[derive(Serialize)]
pub struct InertiaIdentification {
    source: String,
    thrust_coefficient_n_per_krpm2: Option<f64>,
    #[serde(flatten)]
    estimate: inertia::Estimate,
}

fn estimate_inertia(
    file: File,
    size: u64,
    source: String,
    thrust_coefficient: Option<f64>,
    time_range: inertia::TimeRange,
) -> Result<InertiaIdentification, String> {
    let mode = if thrust_coefficient.is_some() {
        ulog::ReadMode::CalibratedRpm
    } else {
        ulog::ReadMode::ControlEffectiveness
    };
    let flight = ulog::read(BufReader::new(file), size, mode)?;
    Ok(InertiaIdentification {
        source,
        thrust_coefficient_n_per_krpm2: thrust_coefficient,
        estimate: inertia::identify(&flight, thrust_coefficient, time_range)?,
    })
}

#[tauri::command]
pub async fn identify_flight_inertia(
    window: tauri::WebviewWindow,
    address: Option<String>,
    thrust_coefficient: Option<f64>,
    start_seconds: Option<f64>,
    end_seconds: Option<f64>,
    language: Option<DialogLanguage>,
) -> Result<Option<InertiaIdentification>, String> {
    if thrust_coefficient.is_some_and(|coefficient| !coefficient.is_finite() || coefficient <= 0.) {
        return Err("转速–推力系数须大于 0".into());
    }
    let time_range = inertia::TimeRange::new(start_seconds, end_seconds)?;
    if let Some(address) = address {
        return crate::run_blocking(move || {
            let (_, source, download) = flight_review_urls(&address)?;
            let (file, size) = download_log(&download)?;
            estimate_inertia(file, size, source.into(), thrust_coefficient, time_range).map(Some)
        })
        .await;
    }
    let language = language.unwrap_or_default();
    let Some(path) = choose(
        window,
        false,
        language.text(
            "选择用于惯量估计的 ULog",
            "Select a ULog for inertia estimation",
        ),
        "",
        &["*.ulg", "*.ULG"],
        language,
    )
    .await?
    else {
        return Ok(None);
    };
    crate::run_blocking(move || {
        let name = path
            .file_name()
            .ok_or("ULog 文件名无效")?
            .to_string_lossy()
            .into_owned();
        let file = File::open(&path).map_err(|error| format!("打开 ULog 失败：{error}"))?;
        let size = file.metadata().map_err(|error| error.to_string())?.len();
        estimate_inertia(file, size, name, thrust_coefficient, time_range).map(Some)
    })
    .await
}

struct DigestingLog {
    file: File,
    digest: Sha256,
}

impl Read for DigestingLog {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let count = self.file.read(buffer)?;
        self.digest.update(&buffer[..count]);
        Ok(count)
    }
}

fn analyze_ground_effect_log(
    file: File,
    size: u64,
    source: &str,
    settings: GroundEffectSettings,
    seen_contents: &mut HashSet<[u8; 32]>,
) -> Result<FlightEvidence, String> {
    let mode = match settings.method {
        GroundEffectMethod::Commands => ulog::ReadMode::GroundEffectCommands,
        GroundEffectMethod::Rpm => ulog::ReadMode::GroundEffectRpm,
    };
    let mut reader = BufReader::new(DigestingLog {
        file,
        digest: Sha256::new(),
    });
    let flight = ulog::read(&mut reader, size, mode)?;
    if !seen_contents.insert(reader.into_inner().digest.finalize().into()) {
        return Err("与本批次已读取的日志内容重复".into());
    }
    ground_effect::analyze(source, &flight, settings)
}

#[tauri::command]
pub async fn identify_flight_ground_effect(
    window: tauri::WebviewWindow,
    addresses: Vec<String>,
    settings: GroundEffectSettings,
    language: Option<DialogLanguage>,
) -> Result<Option<GroundEffectReport>, String> {
    let settings = settings.validate()?;
    let language = language.unwrap_or_default();
    let addresses: Vec<_> = addresses
        .into_iter()
        .filter(|url| !url.trim().is_empty())
        .collect();
    if !addresses.is_empty() {
        return crate::run_blocking(move || {
            let mut seen = HashSet::new();
            let mut seen_contents = HashSet::new();
            let mut flights = Vec::new();
            for address in addresses {
                let (log_id, source, download) = match flight_review_urls(&address) {
                    Ok(urls) => urls,
                    Err(error) => {
                        flights.push(FlightEvidence::failed(address, error));
                        continue;
                    }
                };
                if !seen.insert(log_id.to_ascii_lowercase()) {
                    continue;
                }
                let result = download_log(&download).and_then(|(file, size)| {
                    analyze_ground_effect_log(
                        file,
                        size,
                        source.as_str(),
                        settings,
                        &mut seen_contents,
                    )
                });
                flights.push(
                    result.unwrap_or_else(|error| FlightEvidence::failed(source.into(), error)),
                );
            }
            Ok(Some(ground_effect::summarize(settings, flights)))
        })
        .await;
    }
    let paths = choose_paths(
        window,
        false,
        language.text(
            "选择地效辨识的实飞 ULog",
            "Select flight ULogs for ground-effect identification",
        ),
        "",
        &["*.ulg", "*.ULG"],
        language,
        true,
    )
    .await?;
    if paths.is_empty() {
        return Ok(None);
    }
    crate::run_blocking(move || {
        let mut seen = HashSet::new();
        let mut seen_contents = HashSet::new();
        let mut flights = Vec::new();
        for path in paths {
            if !seen.insert(path.canonicalize().unwrap_or_else(|_| path.clone())) {
                continue;
            }
            let source = path
                .file_name()
                .unwrap_or(path.as_os_str())
                .to_string_lossy()
                .into_owned();
            let result = (|| {
                let file = File::open(&path).map_err(|error| error.to_string())?;
                let size = file.metadata().map_err(|error| error.to_string())?.len();
                analyze_ground_effect_log(file, size, &source, settings, &mut seen_contents)
            })();
            flights.push(result.unwrap_or_else(|error| FlightEvidence::failed(source, error)));
        }
        Ok(Some(ground_effect::summarize(settings, flights)))
    })
    .await
}

#[tauri::command]
pub async fn save_flight_model_identification(
    window: tauri::WebviewWindow,
    text: String,
    language: Option<DialogLanguage>,
) -> Result<Option<String>, String> {
    let language = language.unwrap_or_default();
    if text.len() > 64 * 1024 {
        return Err("模型辨识参数文件过大".into());
    }
    let Some(path) = choose(
        window,
        true,
        language.text("导出模型辨识参数", "Export model identification parameters"),
        "MorphQuad2-identification.json",
        &["*.json"],
        language,
    )
    .await?
    else {
        return Ok(None);
    };
    crate::run_blocking(move || {
        std::fs::write(&path, text).map_err(|e| e.to_string())?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(log: &mut Vec<u8>, kind: u8, payload: &[u8]) {
        log.extend((payload.len() as u16).to_le_bytes());
        log.push(kind);
        log.extend(payload);
    }

    fn topic(log: &mut Vec<u8>, id: u16, name: &str, format: &str) {
        record(log, b'F', format!("{name}:{format}").as_bytes());
        let mut subscription = vec![0];
        subscription.extend(id.to_le_bytes());
        subscription.extend(name.as_bytes());
        record(log, b'A', &subscription);
    }

    fn sample(log: &mut Vec<u8>, id: u16, time: u64, data: &[u8]) {
        let mut payload = Vec::new();
        payload.extend(id.to_le_bytes());
        payload.extend(time.to_le_bytes());
        payload.extend(data);
        record(log, b'D', &payload);
    }

    fn floats<const N: usize>(values: [f32; N]) -> Vec<u8> {
        values.into_iter().flat_map(f32::to_le_bytes).collect()
    }

    fn fixture(axis: usize, inertia: f64, with_rpm: bool) -> Vec<u8> {
        let mut log = b"ULog\x01\x12\x35\x01".to_vec();
        log.extend(1_000_000_u64.to_le_bytes());
        for (name, val) in [
            ("int32_t SYS_AUTOSTART", 19002_i32.to_le_bytes()),
            ("int32_t SYS_HITL", 0_i32.to_le_bytes()),
            ("float CA_MQ_L", 0.25_f32.to_le_bytes()),
            ("float CA_MQ_B", 0.275_f32.to_le_bytes()),
            ("float CA_MQ_ARANGE", 90_f32.to_le_bytes()),
            ("float CA_MQ_BRANGE", 90_f32.to_le_bytes()),
            ("float CA_MQ_MMAX", 1_f32.to_le_bytes()),
        ] {
            let mut payload = vec![name.len() as u8];
            payload.extend(name.as_bytes());
            payload.extend(val);
            record(&mut log, b'P', &payload);
        }
        topic(
            &mut log,
            1,
            "vehicle_status",
            "uint64_t timestamp;uint8_t arming_state;",
        );
        topic(
            &mut log,
            2,
            "vehicle_land_detected",
            "uint64_t timestamp;bool landed;bool ground_contact;",
        );
        topic(
            &mut log,
            3,
            "vehicle_angular_velocity",
            "uint64_t timestamp;uint64_t timestamp_sample;float[3] xyz;",
        );
        topic(
            &mut log,
            4,
            "vehicle_torque_setpoint",
            "uint64_t timestamp;float[3] xyz;",
        );
        topic(
            &mut log,
            5,
            "actuator_motors",
            "uint64_t timestamp;float[4] control;",
        );
        topic(
            &mut log,
            6,
            "actuator_servos",
            "uint64_t timestamp;float[8] control;",
        );
        if with_rpm {
            record(&mut log, b'F', b"esc_report:uint64_t timestamp;int32_t esc_rpm;uint8_t actuator_function;uint8_t[3] _padding0;");
            topic(
                &mut log,
                7,
                "esc_status",
                "uint64_t timestamp;esc_report[8] esc;uint8_t esc_online_flags;",
            );
        }

        let mut rate = 0.;
        let mut previous_acceleration = 0.;
        for i in 0..=1000 {
            let time = 1_000_000 + i * 20_000;
            if i % 25 == 0 {
                sample(&mut log, 1, time, &[2]);
                sample(&mut log, 2, time, &[0, 0]);
            }
            let rpm_delta = (600. * (i as f64 * 0.18).sin()).round() as i32;
            let fast = 4600 + rpm_delta;
            let slow = 4600 - rpm_delta;
            let speeds = if axis == 0 {
                [slow, fast, fast, slow]
            } else {
                [fast, fast, slow, slow]
            };
            let arm = if axis == 0 { 0.275 } else { 0.25 };
            // The fixture uses k = 0.75 N/krpm² and 12 N·m per unit torque command.
            let torque = 2.
                * arm
                * 0.75
                * ((f64::from(fast) / 1_000.).powi(2) - (f64::from(slow) / 1_000.).powi(2));
            let acceleration = torque / inertia + 0.03;
            if i > 0 {
                rate += (acceleration + previous_acceleration) * 0.010;
            }
            previous_acceleration = acceleration;
            let mut cmd = [0.; 3];
            cmd[axis] = (torque / 12.) as f32;
            sample(&mut log, 4, time, &floats(cmd));
            sample(&mut log, 5, time, &floats([0.5; 4]));
            sample(&mut log, 6, time, &floats([0.; 8]));
            if with_rpm {
                let mut escs = Vec::new();
                for motor in [2, 0, 3, 1] {
                    escs.extend(time.to_le_bytes());
                    escs.extend(speeds[motor].to_le_bytes());
                    escs.extend([101 + motor as u8, 0, 0, 0]);
                }
                escs.extend([0; 64]);
                escs.push(0b1111);
                sample(&mut log, 7, time + 600, &escs);
            }
            let mut body_rate = [0.; 3];
            body_rate[axis] = rate as f32;
            let mut data = time.to_le_bytes().to_vec();
            data.extend(floats(body_rate));
            sample(&mut log, 3, time + 1500, &data);
        }
        log
    }

    #[test]
    fn calibrated_rpm_recovers_known_roll_and_pitch_inertia() {
        for (axis, expected) in [0.182, 0.260].into_iter().enumerate() {
            let log = fixture(axis, expected, true);
            let flight = ulog::read(
                log.as_slice(),
                log.len() as u64,
                ulog::ReadMode::CalibratedRpm,
            )
            .unwrap();
            let result = serde_json::to_value(
                inertia::identify(&flight, Some(0.75), inertia::TimeRange::default()).unwrap(),
            )
            .unwrap();
            let estimates = result["axes"].as_array().unwrap();
            assert_eq!(estimates.len(), 2);
            let value = estimates[axis]["value"]
                .as_f64()
                .unwrap_or_else(|| panic!("{result}"));
            assert!((value - expected).abs() < 0.000_1, "{result}");
            assert!(estimates[1 - axis]["value"].is_null());
        }
    }

    #[test]
    fn command_only_log_estimates_effectiveness_and_requires_rpm_for_inertia() {
        let log = fixture(0, 0.182, false);
        let flight = ulog::read(
            log.as_slice(),
            log.len() as u64,
            ulog::ReadMode::ControlEffectiveness,
        )
        .unwrap();
        let range = inertia::TimeRange::new(Some(3.), Some(14.)).unwrap();
        let result =
            serde_json::to_value(inertia::identify(&flight, None, range).unwrap()).unwrap();
        let estimates = result["axes"].as_array().unwrap();
        assert_eq!(estimates.len(), 3);
        assert!((estimates[0]["value"].as_f64().unwrap() - 12. / 0.182).abs() < 0.001);
        assert!(estimates[1]["value"].is_null() && estimates[2]["value"].is_null());
        let short = inertia::TimeRange::new(Some(3.), Some(4.)).unwrap();
        let short_result =
            serde_json::to_value(inertia::identify(&flight, None, short).unwrap()).unwrap();
        assert_eq!(short_result["axes"][0]["status"], "too_few_windows");
        assert!(ulog::read(
            log.as_slice(),
            log.len() as u64,
            ulog::ReadMode::CalibratedRpm
        )
        .is_err());
    }

    #[test]
    fn calibrated_rpm_rejects_simulator_telemetry() {
        let mut log = fixture(0, 0.182, true);
        let key = b"char[8] ver_hw";
        let mut info = vec![key.len() as u8];
        info.extend(key);
        info.extend(b"PX4_SITL");
        record(&mut log, b'I', &info);
        let flight = ulog::read(
            log.as_slice(),
            log.len() as u64,
            ulog::ReadMode::CalibratedRpm,
        )
        .unwrap();
        assert!(inertia::identify(&flight, Some(0.75), inertia::TimeRange::default()).is_err());
    }

    #[test]
    fn converts_flight_review_page_to_raw_download() {
        let id = "25e9babf-e9c0-4138-9661-60ba91712a4c";
        let (log, source, download) = flight_review_urls(&format!(
            "http://localhost:5006/review/plot_app?plots=pid_analysis&log={id}#view"
        ))
        .unwrap();
        assert_eq!(log, id);
        assert_eq!(
            source.as_str(),
            format!("http://localhost:5006/review/plot_app?log={id}")
        );
        assert_eq!(
            download.as_str(),
            format!("http://localhost:5006/review/download?log={id}")
        );
        assert!(flight_review_urls(&format!("file:///download?log={id}")).is_err());
        assert!(flight_review_urls(&format!(
            "https://review.example/download?log={id}&log={id}"
        ))
        .is_err());
    }
}
