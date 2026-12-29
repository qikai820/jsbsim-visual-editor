//! Run a verified, saved project. Never accept MJB bytes from an archive or
//! expose the project path to the simulator. Compile the outer MJCF afresh.
use super::*;
use std::{
    net::Ipv4Addr,
    process::{Command, Stdio},
};

struct Prepared {
    model: String,
    files: Files,
    compiled: bool,
    trial_xml: String,
}

fn valid_component(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.contains("..")
        && name
            .bytes()
            .all(|x| x.is_ascii_alphanumeric() || b"_-.".contains(&x))
}

fn prepare(bundle: &Path, path: &Path, active: &str, expected: &str) -> Result<Prepared> {
    if !valid_component(active) || revision(path)? != expected {
        return Err("工程已变化，请重新打开".into());
    }
    let mut file = regular(path)?;
    if legacy(&mut file)? {
        return Err("请先另存为新版 MJCF 工程".into());
    }
    let (entries, native) = mjcf::read_native(file)?;
    if mjcf::index(&entries)?.0 != active || revision(path)? != expected {
        return Err("当前机型与磁盘文件不一致，请保存后重试".into());
    }
    let prefix = format!("models/{active}/jsbsim/");
    let mut files = BTreeMap::new();
    let mut total = 0;
    for (key, value) in &entries {
        let Some(rel) = key.strip_prefix(&prefix) else {
            continue;
        };
        if !rel.ends_with(".xml")
            && !rel.ends_with(".urdf")
            && rel != format!("config/models/{active}.json")
        {
            continue;
        }
        let Entry::Text(text) = value else {
            return Err(format!("运行文件需要文本 {rel}"));
        };
        total += text.len();
        if total > 32 * 1024 * 1024 || !rel.split('/').all(valid_component) {
            return Err(format!("运行资源路径或大小无效 {rel}"));
        }
        files.insert(rel, text);
    }
    // A content-specific directory avoids overwriting the user's source model.
    let alias = format!(
        "JVE_{}_{}",
        active
            .replace('.', "_")
            .chars()
            .take(32)
            .collect::<String>(),
        &expected[..12]
    );
    let manifest: Value =
        serde_json::from_slice(&fs::read(bundle.join("manifest.json")).map_err(err)?)
            .map_err(err)?;
    let python = manifest["python"].as_str().ok_or("缺少内置 Python")?;
    let mut child = Command::new(bundle.join(python))
        .args(["-I", "-S", "-B", "-c", include_str!("compile.py")])
        .arg(bundle.join("lib/libmujoco.so.4.2.0"))
        .env("LD_LIBRARY_PATH", bundle.join("lib"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(err)?;
    let sent = serde_json::to_writer(
        child.stdin.take().unwrap(),
        &json!({"files":files,"native":native,"name":active,"alias":alias}),
    );
    let output = child.wait_with_output().map_err(err)?;
    if !output.status.success() {
        return Err(format!(
            "MJCF 编译器退出 {} {}",
            output.status,
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    sent.map_err(err)?;
    #[derive(Deserialize)]
    struct Output {
        files: Files,
        trial: String,
    }
    let Output { files, trial } = serde_json::from_slice(&output.stdout).map_err(err)?;
    let folder = format!("aircraft/{alias}/");
    let binary = format!("{folder}model.mjb");
    for (rel, data) in &files {
        if !rel.split('/').all(valid_component)
            || !(rel == &format!("config/models/{alias}.json")
                || rel == &format!("scripts/{alias}.xml")
                || (rel.starts_with(&folder)
                    && (rel.ends_with(".xml") || rel.ends_with(".urdf") || rel == &binary))
                || (rel.ends_with(".xml")
                    && ["systems", "engine"]
                        .iter()
                        .any(|dir| rel.starts_with(&format!("{dir}/{alias}_")))))
            || matches!(data, Entry::Binary { .. }) != (rel == &binary)
        {
            return Err(format!("非法部署资源 {rel}"));
        }
    }
    if !files.contains_key(&format!("{folder}{alias}.xml")) {
        return Err("缺少模型入口".into());
    }
    Ok(Prepared {
        model: alias,
        trial_xml: trial,
        compiled: files.contains_key(&binary),
        files,
    })
}

impl Prepared {
    fn write(&self, dir: &Path) -> Result<()> {
        for (rel, data) in &self.files {
            let file = dir.join(rel);
            fs::create_dir_all(file.parent().unwrap()).map_err(err)?;
            File::create_new(file)
                .map_err(err)?
                .write_all(&data.bytes()?)
                .map_err(err)?;
        }
        Ok(())
    }

    fn trial(&self, bundle: &Path) -> Result<Value> {
        let temp = tempfile::tempdir().map_err(err)?;
        self.write(&temp.path().join("runtime"))?;
        let main = temp
            .path()
            .join(format!("runtime/aircraft/{0}/{0}.xml", self.model));
        fs::write(main, &self.trial_xml).map_err(err)?;
        let output = Command::new(bundle.join("bin/jsbsim_realtime"))
            .env("LD_LIBRARY_PATH", bundle.join("lib"))
            .current_dir(temp.path())
            .args([
                "--root",
                "runtime",
                "--model",
                &self.model,
                "--steps",
                "500",
                "--no-network",
                "--no-realtime",
                "--output",
                "logs",
            ])
            .output()
            .map_err(err)?;
        let stdout = String::from_utf8_lossy(&output.stdout);
        let mut report = stdout
            .lines()
            .rev()
            .find_map(|line| line.strip_prefix("RESULT "))
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .unwrap_or_default();
        if !output.status.success()
            || report["steps"] != 500
            || report["error"] != ""
            || report["model"] != self.model
            || (self.compiled && report["compiled_mjcf"] != true)
        {
            let log = format!("{stdout}\n{}", String::from_utf8_lossy(&output.stderr));
            return Err(format!(
                "PC 预运行失败\n{}",
                log.chars()
                    .skip(log.chars().count().saturating_sub(1250))
                    .collect::<String>()
            ));
        }
        if let Some(obj) = report.as_object_mut() {
            obj.remove("log"); // the trial directory is private and short-lived
        }
        Ok(report)
    }

    fn publish(&self, host: Ipv4Addr) -> Result<()> {
        let _lock = crate::model_versions::MODEL_WRITE.lock().map_err(err)?;
        let main = format!("aircraft/{0}/{0}.xml", self.model);
        // The loader discovers the model only after every dependency verified.
        for rel in self
            .files
            .keys()
            .filter(|k| **k != main)
            .chain(std::iter::once(&main))
        {
            if crate::transport::network_host() != Some(host) {
                return Err("目标仿真机已变更".into());
            }
            crate::ftp_sync::publish_jve_file(host, rel, &self.files[rel].bytes()?)
                .map_err(|e| format!("发布失败 {rel} {e}"))?;
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn jve_run(
    app: tauri::AppHandle,
    path: PathBuf,
    active: String,
    host: Option<Ipv4Addr>,
) -> Result<Value> {
    run_blocking(move || {
        let bundle = crate::builtin_sim::locate(&app.path().resource_dir().map_err(err)?);
        let tag = app
            .state::<Projects>()
            .revisions
            .lock()
            .map_err(err)?
            .get(&path)
            .cloned()
            .ok_or("请先保存或打开 .jve 工程")?;
        let package = prepare(&bundle, &path, &active, &tag)?;
        let report = package.trial(&bundle)?;
        if let Some(ip) = host {
            let client = app
                .state::<crate::AppState>()
                .sim_client
                .lock()
                .map_err(err)?
                .clone();
            if !client.is_connected() {
                return Err("仿真机未连接".into());
            }
            for frame in client.instance_summaries() {
                if frame["model"] == package.model
                    && matches!(
                        frame["state"].as_str(),
                        Some("running" | "paused" | "starting")
                    )
                {
                    return Err("该工程已在运行，请先停止对应实例".into());
                }
            }
            package.publish(ip)?;
        }
        Ok(json!({"model":package.model,"compiled":package.compiled,"host":host,"report":report}))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires a saved JVE fixture and packaged desktop simulator"]
    fn saved_project() {
        let dir = PathBuf::from(std::env::var_os("JVE_CASE").unwrap());
        let path = dir.join("model.jve");
        let bundle = crate::builtin_sim::locate(Path::new(""));
        let active = std::env::var("JVE_ACTIVE").unwrap();
        let p = prepare(&bundle, &path, &active, &revision(&path).unwrap()).unwrap();
        let result = p.trial(&bundle).unwrap();
        println!("{result}");
        p.write(&dir.join("runtime")).unwrap();
        fs::write(dir.join("pc.json"), result.to_string()).unwrap();
        if let Ok(host) = std::env::var("JVE_TEST_PUBLISH") {
            let host = host.parse().unwrap();
            assert_eq!(crate::transport::network_host(), Some(host));
            p.publish(host).unwrap();
        }
    }
}
