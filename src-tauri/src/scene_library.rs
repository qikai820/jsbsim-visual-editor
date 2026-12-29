use crate::{ftp_sync, load_diagnostics, scene_collision, sim_client::SimClient};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::net::IpAddr;
use std::sync::Mutex;

pub(crate) static SCENE_SYNC: Mutex<()> = Mutex::new(());
const SELECTIONS: &str = "scenes/selected";
const LEGACY_SELECTION: &[u8] = b"JSBSCENEREF1\n";

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct SceneKey {
    pub id: String,
    pub bundle: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Manifest {
    #[serde(flatten)]
    key: SceneKey,
    version: u32,
    revision: u32,
    collision_sha256: String,
    camera_sha256: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Spawn {
    latitude: f64,
    longitude: f64,
    elevation: f64,
    yaw: f64,
}

pub(crate) fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 32 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub(crate) fn valid_bundle(bundle: &str) -> bool {
    bundle.len() == 24 && bundle.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl SceneKey {
    fn directory(&self) -> Result<String, String> {
        if !valid_id(&self.id) || !valid_bundle(&self.bundle) {
            return Err("场景 ID 或版本无效".into());
        }
        Ok(format!("scenes/{}/{}", self.id, self.bundle))
    }
}

fn read_optional(path: &str, limit: usize) -> Result<Option<Vec<u8>>, String> {
    match ftp_sync::read_sd_bytes(path, limit) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(_) if !ftp_sync::library_entry_exists(path)? => Ok(None),
        Err(error) => Err(error),
    }
}

pub(crate) fn installed(key: &SceneKey) -> Result<Option<Manifest>, String> {
    let path = format!("{}/manifest.json", key.directory()?);
    let Some(bytes) = read_optional(&path, 4096)? else { return Ok(None); };
    let manifest: Manifest = serde_json::from_slice(&bytes).map_err(|e| format!("场景清单无效：{e}"))?;
    if &manifest.key != key || manifest.version != 1 {
        return Err("所选场景与板端清单不一致".into());
    }
    Ok(Some(manifest))
}

pub(crate) fn install(
    client: &SimClient, key: SceneKey, collision: String, encoded_camera: String,
    progress: impl Fn(ftp_sync::AssetUploadProgress),
) -> Result<Manifest, String> {
    let _sync = SCENE_SYNC.lock().map_err(|e| e.to_string())?;
    if !client.scene_library_status().0 { return Err("仿真机未报告多场景支持".into()); }
    if let Some(manifest) = installed(&key)? { return Ok(manifest); }
    let directory = key.directory()?;
    let revision = scene_collision::validate(&collision)?;
    if encoded_camera.len() > 128 * 1024 * 1024 { return Err("视觉场景超过 96 MiB".into()); }
    let camera = STANDARD.decode(encoded_camera).map_err(|_| "视觉场景编码无效")?;
    scene_collision::validate_visual(&camera, revision)?;
    let manifest = Manifest {
        key, version: 1, revision,
        collision_sha256: format!("{:x}", Sha256::digest(collision.as_bytes())),
        camera_sha256: format!("{:x}", Sha256::digest(&camera)),
    };
    let camera_name = format!("{revision:08x}.glb");
    let files = [(camera_name.as_str(), camera.as_slice()), ("scene.collision", collision.as_bytes())];
    let total = files.iter().map(|(_, data)| data.len() as u64).sum();
    let stopped = |peer: IpAddr| client.scene_upload_stopped(peer);
    let mut offset = 0;
    for (name, data) in files {
        ftp_sync::upload_scene_library_file(&directory, name, data, &stopped, |mut update| {
            update.transferred += offset;
            update.total = total;
            progress(update);
        })?;
        offset += data.len() as u64;
    }
    let bytes = serde_json::to_vec(&manifest).map_err(|e| e.to_string())?;
    // The manifest is the commit marker. A disconnected upload is invisible
    // to the launcher until both files have passed read-back verification.
    ftp_sync::upload_scene_library_file(&directory, "manifest.json", &bytes, &stopped, |_| {})?;
    Ok(manifest)
}

fn saved_spawn(manifest: &Manifest, previous: &[u8]) -> Option<Spawn> {
    let fields: Vec<_> = std::str::from_utf8(previous).ok()?.split_whitespace().collect();
    let ["JSBSCENEREF1", id, bundle, revision, latitude, longitude, elevation, yaw] =
        fields.as_slice() else { return None };
    if *id != manifest.key.id || *bundle != manifest.key.bundle ||
        revision.parse::<u32>().ok()? != manifest.revision {
        return None;
    }
    Some(Spawn {
        latitude: latitude.parse().ok()?,
        longitude: longitude.parse().ok()?,
        elevation: elevation.parse().ok()?,
        yaw: yaw.parse().ok()?,
    })
}

fn selection_ref(manifest: &Manifest, spawn: Option<Spawn>, fallback_spawn: Option<Spawn>, previous: Option<&[u8]>) -> Result<String, String> {
    let SceneKey { id, bundle } = &manifest.key;
    let mut reference = format!("JSBSCENEREF1 {id} {bundle} {}", manifest.revision);
    // Custom catalog entries can have no spawn picker. Selecting the same
    // installed package again must keep the coordinates already on the board.
    let Spawn { latitude, longitude, elevation, yaw } = spawn
        .or_else(|| saved_spawn(manifest, previous?))
        .or(fallback_spawn)
        .ok_or("场景缺少出生点，请在场景编辑器中设置后重试")?;
    if !latitude.is_finite() || latitude.abs() > 90. || !longitude.is_finite()
        || longitude.abs() > 180. || !(-1000. ..=100000.).contains(&elevation)
        || !yaw.is_finite() || yaw.abs() > 360. {
        return Err("场景出生点无效".into());
    }
    reference.push_str(&format!(" {latitude:.10} {longitude:.10} {elevation:.5} {yaw:.5}"));
    reference.push('\n');
    Ok(reference)
}

fn current_model_state(client: &SimClient, model: &str) -> Result<bool, String> {
    let (supported, report) = client.scene_library_status();
    if !supported { return Err("仿真机未报告多场景支持".into()); }
    match client.lifecycle_state().as_deref() {
        Some("stopped") => Ok(false),
        Some("running" | "paused") => {
            if report.as_ref().and_then(|r| r["model"].as_str()) != Some(model) {
                return Err("场景切换需要选中正在运行的主实例机型".into());
            }
            if !client.flight_controller_status().is_some_and(|fc| {
                fc["heartbeat_alive"] == true && fc["armed"] == false
            }) {
                return Err("等待飞控上锁及新鲜心跳后再切换仿真场景".into());
            }
            Ok(true)
        }
        _ => Err("仿真机正在切换状态，等待运行或停止确认后再试".into()),
    }
}

fn verify_running_scene(report: &Value, manifest: &Manifest) -> Result<(), String> {
    let scene = &report["scene"];
    if scene["id"] != manifest.key.id || scene["bundle"] != manifest.key.bundle || scene["revision"] != manifest.revision {
        return Err("仿真机回报的场景与所选版本不一致".into());
    }
    for (field, label) in [("camera", "摄像头"), ("lidar", "MID-360")] {
        if !matches!(scene[field].as_str(), Some("ready" | "disabled")) {
            return Err(format!("仿真机{label}未就绪，请查看启动日志"));
        }
    }
    Ok(())
}

pub(crate) fn select(client: &SimClient, model: &str, key: &SceneKey, spawn: Option<Spawn>,
                     fallback_spawn: Option<Spawn>, reload_primary: bool) -> Result<Value, String> {
    if model.is_empty() || model.len() >= 64 || !model.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')) {
        return Err("请选择有效的主实例机型".into());
    }
    let _sync = SCENE_SYNC.lock().map_err(|e| e.to_string())?;
    if !client.scene_library_status().0 { return Err("仿真机未报告多场景支持".into()); }
    let manifest = installed(key)?.ok_or("所选场景尚未安装到仿真机")?;
    let name = format!("{model}.ref");
    let path = format!("{SELECTIONS}/{name}");
    let previous = match read_optional(&path, 255)? {
        Some(bytes) => Some(bytes),
        None => read_optional(&format!("{path}.bak"), 255)?,
    };
    let reference = selection_ref(&manifest, spawn, fallback_spawn, previous.as_deref())?;
    let was_running = reload_primary && current_model_state(client, model)?;
    let write = |bytes| ftp_sync::upload_scene_library_file(SELECTIONS, &name, bytes,
        &|peer| client.scene_upload_stopped(peer), |_| {});
    let restore = |error: String| match write(previous.as_deref().unwrap_or(LEGACY_SELECTION)) {
        Ok(()) => Err(format!("{error}。已恢复上一次启动的场景选择")),
        Err(restore) => Err(format!("{error}。恢复上次启动选项失败：{restore}")),
    };
    if previous.as_deref() != Some(reference.as_bytes()) {
        if let Err(error) = write(reference.as_bytes()) { return restore(error); }
    } else if was_running {
        let (_, report) = client.scene_library_status();
        if let Some(report) = report.filter(|report| verify_running_scene(report, &manifest).is_ok()) {
            return Ok(serde_json::json!({"running": true, "manifest": manifest, "report": report}));
        }
    }
    if !was_running { return Ok(serde_json::json!({"running": false, "manifest": manifest})); }

    let activate = || -> Result<Value, String> {
        current_model_state(client, model)?.then_some(()).ok_or("仿真已停止，场景将在下一次启动生效")?;
        let request = client.send_restart().map_err(|e| e.to_string())?;
        client.request_lifecycle_state("running");
        let outcome = client.wait_for_running_model(model, request, load_diagnostics::MODEL_LOAD_TIMEOUT);
        client.clear_lifecycle_request("running");
        if !outcome? { return Err("仿真机未在时限内确认场景加载".into()); }
        let (_, report) = client.scene_library_status();
        let report = report.filter(|r| r["request_id"] == request).ok_or("仿真机未返回本次切换结果")?;
        verify_running_scene(&report, &manifest)?;
        Ok(serde_json::json!({"running": true, "manifest": manifest, "report": report}))
    };
    activate().or_else(restore)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_package_keeps_saved_spawn_without_an_explicit_replacement() {
        let manifest = Manifest {
            key: SceneKey { id: "test".into(), bundle: "ab".repeat(12) },
            version: 1, revision: 7, collision_sha256: String::new(), camera_sha256: String::new(),
        };
        let spawn = Spawn { latitude: 34.0718902, longitude: 108.99726267, elevation: 582.59399, yaw: 0. };
        let original = selection_ref(&manifest, Some(spawn), None, None).unwrap();
        let previous = Some(original.as_bytes());
        assert_eq!(selection_ref(&manifest, None, None, previous).unwrap(), original);

        let replacement = Spawn { latitude: 34.073, longitude: 108.997, elevation: 583., yaw: 90. };
        let updated = selection_ref(&manifest, Some(replacement), None, previous).unwrap();
        assert!(updated.ends_with(" 34.0730000000 108.9970000000 583.00000 90.00000\n"));
        let next = Manifest { revision: 8, ..manifest };
        assert!(selection_ref(&next, None, None, previous).is_err());
        let origin = Spawn { latitude: 34.0718902, longitude: 108.99726267, elevation: 582.57, yaw: 0. };
        let switched = selection_ref(&next, None, Some(origin), previous).unwrap();
        assert!(switched.ends_with(" 34.0718902000 108.9972626700 582.57000 0.00000\n"));
    }
}
