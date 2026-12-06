mod fit;
mod ulog;

use crate::dialog_language::DialogLanguage;
use crate::px4_files::{choose, MAX_LOG};
use serde::Serialize;
use std::{
    fs::File,
    io::{BufReader, Seek},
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
    let flight = ulog::read(BufReader::new(file), size)?;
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
