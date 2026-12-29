//! Publish a generated model to an editor-owned library or the active managed PC library.
//! Never reload a running instance, write to a board, or replace a hand-edited file.
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    fs, io,
    path::Path,
    sync::Mutex,
};
use tauri::Manager;

type Files = BTreeMap<String, String>;
static WRITER: Mutex<()> = Mutex::new(());

fn expected(model: &str) -> Result<Vec<String>, String> {
    let (base, suffix) = match model.split_once('_') {
        Some((name, id))
            if id.len() == 2
                && id.bytes().all(|b| b.is_ascii_digit())
                && ("01"..="32").contains(&id) =>
        {
            (name, &model[name.len()..])
        }
        Some(_) => return Err("无效的装配实例编号".into()),
        None => (model, ""),
    };
    if base == "WorkshopVoliroT" {
        let mut files: Vec<String> = [
            "SensorBaroPX4",
            "SensorGps",
            "SensorImuPX4",
            "TailPropulsion",
            "VoliroTActuators",
            "VoliroTBodyDrag",
            "VoliroTCoaxial",
            "VoliroTCommandMap",
            "VoliroTDiskAerodynamics",
            "VoliroTFrontPropeller",
            "VoliroTFrontSpin",
            "VoliroTMagWmm",
            "VoliroTRotorSpeeds",
            "VoliroTTailPropulsion",
            "initGrnd",
            "px4_default_airspeed_sensor",
            "px4_default_mag_sensor",
        ]
        .iter()
        .map(|name| format!("aircraft/{model}/{name}.xml"))
        .collect();
        files.extend([
            format!("engine/{model}Motor.xml"),
            format!("engine/{model}Prop.xml"),
            format!("scripts/{model}.xml"),
            format!("config/models/{model}.json"),
            format!("aircraft/{model}/{model}.xml"),
        ]);
        return Ok(files);
    }
    if !matches!(base, "WorkshopQuad" | "WorkshopArm" | "WorkshopW6") {
        return Err("未知车间机型".into());
    }
    let dir = format!("aircraft/{model}");
    let urdf = if base == "WorkshopW6" { "w6.urdf" } else { "arm.urdf" };
    let mut files = vec![
        format!("{dir}/{urdf}"),
        format!("{dir}/initGrnd.xml"),
        format!("scripts/{model}.xml"),
        format!("config/models/{model}.json"),
    ];
    if base == "WorkshopQuad" {
        files.extend([
            format!("engine/WorkshopMotor{suffix}.xml"),
            format!("engine/WorkshopProp{suffix}.xml"),
        ]);
    }
    files.push(format!("{dir}/{model}.xml"));
    Ok(files)
}

fn check_dir(root: &Path, dir: &Path) -> io::Result<()> {
    let mut current = root.to_path_buf();
    for name in dir.iter() {
        current.push(name);
        match current.symlink_metadata() {
            Ok(m) if m.is_dir() => {}
            Ok(_) => return Err(io::Error::other("车间路径不能是符号链接或普通文件")),
            Err(e) if e.kind() == io::ErrorKind::NotFound => fs::create_dir(&current)?,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

fn read_existing(file: &Path) -> io::Result<Option<String>> {
    match file.symlink_metadata() {
        Ok(m) if m.is_file() && m.len() < 1024 * 1024 => fs::read_to_string(file).map(Some),
        Ok(_) => Err(io::Error::other(format!(
            "拒绝替换特殊文件或超大文件 {}",
            file.display()
        ))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn validate(model: &str, files: &Files) -> Result<Vec<String>, String> {
    let mut order = expected(model)?;
    // Older snapshots used the original motor family in the private filename.
    for path in &mut order {
        if path.starts_with("engine/WorkshopMotor") && !files.contains_key(path) {
            *path = path.replace("WorkshopMotor", "WorkshopMN4014");
        }
    }
    if files.len() != order.len() + 1
        || order
            .iter()
            .any(|p| !matches!(files.get(p), Some(s) if !s.is_empty() && s.len() <= 512 * 1024))
        || !matches!(files.get("assembly.json"), Some(s) if !s.is_empty() && s.len() <= 768 * 1024)
    {
        return Err("模型包文件不完整或路径不匹配".into());
    }
    Ok(order)
}

fn publish(root: &Path, model: &str, mut files: Files) -> Result<(), String> {
    let _guard = WRITER.lock().map_err(|e| e.to_string())?;
    let mut order = validate(model, &files)?;
    let assembly = files.remove("assembly.json").ok_or("未提供装配数据")?;
    let snapshot = format!("aircraft/{model}/assembly.json");
    files.insert(snapshot.clone(), assembly);
    order.push(snapshot);
    let record = format!("aircraft/{model}/.workshop-manifest.json");
    let result = (|| -> io::Result<()> {
        fs::create_dir_all(root)?;
        for rel in &order {
            check_dir(root, Path::new(rel).parent().unwrap())?
        }
        let old = read_existing(&root.join(&record))?;
        let previous: Files = serde_json::from_str(old.as_deref().unwrap_or("{}"))?;
        let manifest = serde_json::to_string(&files)?;
        if manifest.len() >= 1024 * 1024 {
            return Err(io::Error::other("装配清单过大，无法安全回读"));
        }
        files.insert(record.clone(), manifest);
        order.push(record.clone());
        let mut changes = Vec::new();
        for rel in order {
            let path = root.join(&rel);
            let before = read_existing(&path)?;
            if before.as_ref() == Some(&files[&rel]) {
                continue;
            }
            if rel != record && before.is_some() && before.as_ref() != previous.get(&rel) {
                return Err(io::Error::other(format!(
                    "保留已有或手工修改的文件 {}",
                    path.display()
                )));
            }
            changes.push((path, rel, before));
        }
        if changes.is_empty() {
            return Ok(());
        }
        let staging = root.join(format!(
            ".workshop-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir(&staging)?;
        let commit = (|| -> io::Result<()> {
            for (i, (_, rel, _)) in changes.iter().enumerate() {
                fs::write(staging.join(i.to_string()), &files[rel])?;
            }
            for (i, (path, _, _)) in changes.iter().enumerate() {
                if let Err(error) = fs::rename(staging.join(i.to_string()), path) {
                    for (path, _, old) in changes[..i].iter().rev() {
                        if let Some(body) = old {
                            fs::write(path, body)?
                        } else {
                            fs::remove_file(path)?
                        }
                    }
                    return Err(error);
                }
            }
            Ok(())
        })();
        let _ = fs::remove_dir_all(staging);
        commit
    })();
    result.map_err(|e| e.to_string())
}

// Reopen a local slot without contacting the board. Only accept the exact
// paths owned by the publisher and check them against the on-disk snapshot.
fn read_slot(root: &Path, model: &str) -> Result<Option<Files>, String> {
    let _guard = WRITER.lock().map_err(|e| e.to_string())?;
    expected(model)?;
    let dir = root.join("aircraft").join(model);
    let checked = |path: &Path| -> Result<Option<String>, String> {
        if path
            .ancestors()
            .skip(1)
            .take_while(|p| p.starts_with(root))
            .any(Path::is_symlink)
        {
            return Err("车间目录不能是符号链接".into());
        }
        read_existing(path).map_err(|e| e.to_string())
    };
    let Some(record) = checked(&dir.join(".workshop-manifest.json"))? else {
        return Ok(None);
    };
    let mut files: Files = serde_json::from_str(&record).map_err(|e| e.to_string())?;
    let snapshot = format!("aircraft/{model}/assembly.json");
    let assembly = files.remove(&snapshot).ok_or("缺少装配数据")?;
    files.insert("assembly.json".into(), assembly);
    let paths = validate(model, &files)?;
    for path in paths.iter().chain([&snapshot]) {
        let body = checked(&root.join(path))?.ok_or_else(|| format!("缺少装配文件 {path}"))?;
        let key = if path == &snapshot { "assembly.json" } else { path };
        if files.get(key) != Some(&body) {
            return Err(format!("装配文件已在外部修改，请检查 {path}"));
        }
    }
    Ok(Some(files))
}

fn slot_graph(model: &str, files: &Files, managed: bool) -> Result<serde_json::Value, String> {
    validate(model, files)?;
    let (xml, refs) = crate::remote_model::load(model, |path| {
        files
            .get(path)
            .cloned()
            .ok_or_else(|| format!("模型包缺少 {path}"))
    })?;
    let mut lookup = HashMap::new();
    for file in &refs {
        let base = file.path.rsplit('/').next().unwrap_or(&file.path);
        for key in [file.path.as_str(), base, base.trim_end_matches(".xml")] {
            lookup.insert(key.to_string(), file.xml.clone());
        }
    }
    let mut data = crate::xml_parser::parse_xml(&xml, &lookup)?;
    if data["aircraft"]["name"] != model {
        return Err("模型名称与装配实例不一致".into());
    }
    crate::remote_model::attach_sources(&mut data, model, &xml, &refs);
    let config = &files[&format!("config/models/{model}.json")];
    serde_json::from_str::<serde_json::Value>(config).map_err(|e| e.to_string())?;
    let digest = Sha256::digest(serde_json::to_vec(files).map_err(|e| e.to_string())?);
    Ok(serde_json::json!({
        "status": if managed { "loaded" } else { "workshop" },
        "data": data, "workshopFiles": files, "environment": config, "pwm": null, "serial": null,
        "fingerprint": format!("workshop-{digest:x}"), "revision": null, "changed": [], "downloaded": []
    }))
}

#[tauri::command]
pub async fn open_workshop_slot(
    app: tauri::AppHandle,
    model: String,
    files: Option<Files>,
) -> Result<Option<serde_json::Value>, String> {
    if !model.contains('_') {
        return Err("缺少装配实例编号".into());
    }
    let local = crate::local_sim::workshop_library();
    let managed = local.is_some();
    let root = local.unwrap_or(
        app.path()
            .app_data_dir()
            .map_err(|e| e.to_string())?
            .join("workshop/models"),
    );
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(files) = files {
            // Validate the complete graph before replacing an existing slot.
            let graph = slot_graph(&model, &files, managed)?;
            let _guard = crate::model_versions::MODEL_WRITE
                .lock()
                .map_err(|e| e.to_string())?;
            publish(&root, &model, files)?;
            return Ok(Some(graph));
        }
        // The normal checked reader also handles layouts and runtime overrides
        // for managed PC models.
        if managed {
            return Ok(None);
        }
        let files = read_slot(&root, &model)?.ok_or("本地装配副本缺失，请在组装车间重新生成")?;
        slot_graph(&model, &files, false).map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn publish_workshop_model(
    app: tauri::AppHandle,
    model: String,
    files: Files,
) -> Result<String, String> {
    if model.contains('_') {
        return Err("自动保存仅适用于装配草稿".into());
    }
    let local = crate::local_sim::workshop_library();
    let path = local.clone().unwrap_or(
        app.path()
            .app_data_dir()
            .map_err(|e| e.to_string())?
            .join("workshop/models"),
    );
    tauri::async_runtime::spawn_blocking(move || {
        publish(&path, &model, files)?;
        let dest = if local.is_some() {
            "本机运行库，重载后生效"
        } else if model == "WorkshopVoliroT" {
            "本地模型库，需使用支持可逆尾桨的运行程序"
        } else {
            "本地模型库，需使用支持 MuJoCo 的运行程序"
        };
        Ok(format!("{model} 已同步至{dest} · {}", path.display()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "optional existing workshop model, read only"]
    fn existing_slot_fixture() {
        let root = std::env::var_os("JVE_WORKSHOP_LIBRARY").unwrap();
        let model = std::env::var("JVE_WORKSHOP_MODEL").unwrap();
        let out = std::env::var_os("JVE_WORKSHOP_FIXTURES").unwrap();
        let files = read_slot(Path::new(&root), &model).unwrap().unwrap();
        let graph = slot_graph(&model, &files, false).unwrap();
        fs::write(Path::new(&out).join(format!("{model}.json")), graph.to_string()).unwrap();
    }

    #[test]
    fn slot_packages_load_in_the_editor_and_reopen_locally() {
        let output = std::process::Command::new("node")
            .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap())
            .args(["tests/workshop-slot-models.mjs", "--json"])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let packages: BTreeMap<String, Files> = serde_json::from_slice(&output.stdout).unwrap();
        let root = tempfile::tempdir().unwrap();
        assert_eq!(packages.len(), 8);
        for (model, files) in &packages {
            let graph = slot_graph(model, files, false).unwrap();
            assert_eq!(graph["data"]["model"], *model);
            assert!(!graph["data"]["nodes"].as_array().unwrap().is_empty());
            assert_eq!(graph["status"], "workshop");
            assert_eq!(graph["workshopFiles"], serde_json::to_value(files).unwrap());
            if let Some(output) = std::env::var_os("JVE_WORKSHOP_FIXTURES") {
                let output = Path::new(&output);
                fs::create_dir_all(output).unwrap();
                fs::write(output.join(format!("{model}.json")), graph.to_string()).unwrap();
            }
            publish(root.path(), model, files.clone()).unwrap();
        }
        for (model, files) in &packages {
            let saved = read_slot(root.path(), model).unwrap().unwrap();
            assert_eq!(files, &saved);
            assert_eq!(slot_graph(model, &saved, true).unwrap()["status"], "loaded");
        }
        let old_root = tempfile::tempdir().unwrap();
        let name = "WorkshopQuad_03";
        let legacy = packages[name]
            .iter()
            .map(|(key, value)| {
                (
                    key.replace("WorkshopMotor", "WorkshopMN4014"),
                    value.replace("WorkshopMotor", "WorkshopMN4014"),
                )
            })
            .collect::<Files>();
        publish(old_root.path(), name, legacy.clone()).unwrap();
        let reopened = read_slot(old_root.path(), name).unwrap().unwrap();
        assert_eq!(reopened, legacy);
        assert!(slot_graph(name, &reopened, false).is_ok());
        publish(old_root.path(), name, packages[name].clone()).unwrap();
        assert_eq!(read_slot(old_root.path(), name).unwrap().unwrap(), packages[name]);
        fs::write(root.path().join("engine/WorkshopProp_03.xml"), "edited").unwrap();
        assert!(read_slot(root.path(), "WorkshopQuad_03").is_err());
        assert!(publish(
            root.path(),
            "WorkshopQuad_03",
            packages["WorkshopQuad_03"].clone()
        )
        .is_err());
        assert!(read_slot(root.path(), "WorkshopQuad_04").unwrap().is_some());
        for id in ["00", "33", "1", "-1", "01/..", "03_02"] {
            assert!(expected(&format!("WorkshopArm_{id}")).is_err());
        }
    }

    #[test]
    fn voliro_template_and_private_engines() {
        let root = tempfile::tempdir().unwrap();
        let model = "WorkshopVoliroT";
        let mut files: Files = serde_json::from_str(include_str!(
            "../../client/src/workshop/voliro/templates.json"
        ))
        .unwrap();
        files.insert(format!("config/models/{model}.json"), "{}".into());
        files.insert(format!("scripts/{model}.xml"), "<runscript/>".into());
        files.insert("assembly.json".into(), "{}".into());
        publish(root.path(), model, files.clone()).unwrap();
        let base = root.path().join("aircraft").join(model);
        assert!(base.join("assembly.json").is_file());
        assert!(!root.path().join("aircraft/voliro_t").exists());
        files.insert("assembly.json".into(), r#"{"updated":true}"#.into());
        publish(root.path(), model, files.clone()).unwrap();
        files.remove("engine/WorkshopVoliroTProp.xml");
        assert!(publish(root.path(), model, files).is_err());
    }

    #[test]
    fn managed_updates_and_conflicts() {
        let root = std::env::temp_dir().join(format!(
            "workshop-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let model = "WorkshopQuad";
        let mut files: Files = expected(model)
            .unwrap()
            .into_iter()
            .map(|name| (name, "old".into()))
            .collect();
        files.insert("assembly.json".into(), "{}".into());
        publish(&root, model, files.clone()).unwrap();
        files.insert("engine/WorkshopProp.xml".into(), "new".into());
        publish(&root, model, files.clone()).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("engine/WorkshopProp.xml")).unwrap(),
            "new"
        );
        fs::write(root.join("engine/WorkshopProp.xml"), "custom").unwrap();
        files.insert("aircraft/WorkshopQuad/arm.urdf".into(), "changed".into());
        assert!(publish(&root, model, files.clone()).is_err());
        assert_eq!(
            fs::read_to_string(root.join("aircraft/WorkshopQuad/arm.urdf")).unwrap(),
            "old"
        );
        files.insert("../escape".into(), "x".into());
        assert!(publish(&root, model, files).is_err());
        assert!(expected("../other").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
