use crate::{emit, hash, hash_file, Build, Result, State};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use url::Url;

#[derive(Deserialize)]
pub struct Config {
    api: String,
    channel: String,
    #[serde(default, rename = "ipv4Only")]
    ipv4_only: bool,
}
#[derive(Deserialize)]
struct Envelope {
    payload: String,
    signature: String,
}
#[derive(Deserialize)]
pub struct Object {
    sha256: String,
    pub size: u64,
}
#[derive(Deserialize)]
pub struct Release {
    schema: u32,
    platform: String,
    channel: String,
    #[serde(flatten)]
    pub target: Build,
    expires: u64,
    notes: String,
    pub tree: String,
    #[serde(default)]
    pub unpacked: u64,
    pub full: Object,
    delta: HashMap<String, Object>,
}

impl Release {
    pub fn patch(&self, state: &State) -> Option<&Object> {
        self.delta
            .get(&state.current.build.to_string())
            .filter(|obj| obj.size < self.full.size)
    }
    pub fn summary(&self, state: &State) -> Value {
        let patch = self.patch(state);
        json!({
            "current":state.current, "target":self.target, "notes":self.notes,
            "available":self.target.build > state.current.build && state.failed.as_ref() != Some(&self.target)
                && state.pending.is_none(),
            "pending":state.pending, "failed":state.failed, "delta":patch.is_some(),
            "size":patch.unwrap_or(&self.full).size, "fullSize":self.full.size
        })
    }
}

fn valid_hash(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit())
}

// A graphical desktop can use a local proxy without exporting curl variables.
// Only use the desktop's configured loopback listener, never a guessed port.
fn desktop_https_proxy() -> Option<String> {
    if ["https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"]
        .iter()
        .any(|name| std::env::var_os(name).is_some())
    {
        return None;
    }
    let setting = |schema: &str, key: &str| {
        let result = Command::new("/usr/bin/gsettings")
            .args(["get", schema, key])
            .output()
            .ok()?;
        result.status.success().then(|| {
            String::from_utf8_lossy(&result.stdout)
                .trim()
                .trim_matches('\'')
                .to_string()
        })
    };
    if setting("org.gnome.system.proxy", "mode")? != "manual" {
        return None;
    }
    let schema = "org.gnome.system.proxy.https";
    let host = setting(schema, "host")?;
    let port = setting(schema, "port")?.parse::<u16>().ok()?;
    (matches!(host.as_str(), "127.0.0.1" | "localhost") && port != 0)
        .then(|| format!("http://127.0.0.1:{port}"))
}

impl Config {
    pub fn load() -> Result<Self> {
        let cfg: Self = serde_json::from_slice(&fs::read("config.json")?)?;
        let url = Url::parse(&cfg.api)?;
        let local = url.scheme() == "http" && url.host_str() == Some("127.0.0.1");
        if !(local || url.scheme() == "https")
            || url.origin().ascii_serialization() != cfg.api
            || !matches!(cfg.channel.as_str(), "stable" | "beta")
        {
            return Err("升级服务地址或渠道无效".into());
        }
        Ok(cfg)
    }

    // Never pass a bearer token or a temporary R2 URL on the process command line.
    fn get(&self, endpoint: &str, dest: &Path, limit: u64, download: bool) -> Result<()> {
        let direct = !endpoint.starts_with('/');
        let url = if direct {
            let parsed = Url::parse(endpoint)?;
            if parsed.scheme() != "https"
                || !parsed
                    .host_str()
                    .is_some_and(|h| h.ends_with(".r2.cloudflarestorage.com"))
            {
                return Err("R2 临时地址无效".into());
            }
            endpoint.to_owned()
        } else {
            format!("{}/v1/{}{}", self.api, self.channel, endpoint)
        };
        if url.contains(['"', '\\']) || url.chars().any(char::is_control) {
            return Err("升级 URL 无效".into());
        }
        let mut cfg = format!("url = \"{url}\"\n");
        if !direct && Path::new("access.token").exists() {
            let value = fs::read_to_string("access.token")?;
            let token = value.trim();
            if !token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._~-".contains(&b))
            {
                return Err("升级令牌格式错误".into());
            }
            cfg.push_str(&format!("header = \"Authorization: Bearer {token}\"\n"));
        }
        let mut curl = Command::new("/usr/bin/curl");
        curl.args([
            "-q",
            "--silent",
            "--fail",
            "--globoff",
            "--connect-timeout",
            "5",
            "--max-time",
            if download { "900" } else { "12" },
            "--max-filesize",
            &limit.to_string(),
            "--output",
        ])
        .arg(dest)
        .args(["--config", "-"])
        .stdin(Stdio::piped());
        if self.ipv4_only {
            curl.arg("--ipv4");
        }
        if !direct && self.api.starts_with("http://127.0.0.1") {
            curl.args(["--noproxy", "*"]);
        } else if let Some(proxy) = desktop_https_proxy() {
            curl.arg("--proxy").arg(proxy);
        }
        if download {
            curl.args(["--continue-at", "-"]);
        }
        for attempt in 0..4 {
            let mut child = curl.spawn()?;
            child.stdin.take().unwrap().write_all(cfg.as_bytes())?;
            if download {
                while child.try_wait()?.is_none() {
                    thread::sleep(Duration::from_millis(200));
                    if let Ok(meta) = dest.metadata() {
                        emit(json!({"phase":"download","done":meta.len(),"total":limit}));
                    }
                }
            }
            let status = child.wait()?;
            if status.success() || (download && dest.metadata().is_ok_and(|m| m.len() == limit)) {
                // Download callers verify the size and SHA-256 before using this file.
                if dest.metadata()?.len() > limit {
                    return Err("下载超出限制".into());
                }
                return Ok(());
            }
            // Retry transient transport errors. Curl recalculates the Range from the
            // partial file on each attempt. HTTP, certificate and storage errors stop.
            let retryable = matches!(status.code(), Some(5 | 6 | 7 | 16 | 18 | 35 | 52 | 55 | 56 | 92))
                || (!download && status.code() == Some(28));
            if attempt < 3 && retryable {
                thread::sleep(Duration::from_millis(400 << attempt));
                continue;
            }
            let kind = if status.code() == Some(33) {
                std::io::ErrorKind::Unsupported
            } else {
                std::io::ErrorKind::ConnectionAborted
            };
            return Err(std::io::Error::new(kind, format!("更新请求失败，请检查网络及授权 (curl {status})")).into());
        }
        unreachable!("final request attempt returns success or an error")
    }

    pub fn check(&self, state: &mut State) -> Result<Release> {
        let work = tempfile::tempdir_in(".")?;
        let envelope = work.path().join("feed");
        self.get("/linux-x86_64.json", &envelope, 128 * 1024, false)?;
        let env: Envelope = serde_json::from_slice(&fs::read(envelope)?)?;
        let data = STANDARD.decode(env.payload)?;
        let payload = work.path().join("payload");
        let sig = work.path().join("sig");
        fs::write(&payload, &data)?;
        fs::write(&sig, STANDARD.decode(env.signature)?)?;
        if !Command::new("/usr/bin/openssl")
            .args([
                "pkeyutl",
                "-verify",
                "-pubin",
                "-inkey",
                "release.pub",
                "-rawin",
                "-sigfile",
            ])
            .arg(sig)
            .arg("-in")
            .arg(payload)
            .stdout(Stdio::null())
            .status()?
            .success()
        {
            return Err("更新签名验证失败，已拒绝安装".into());
        }
        let r: Release = serde_json::from_slice(&data)?;
        if r.schema != 1
            || r.platform != "linux-x86_64"
            || r.channel != self.channel
            || r.expires <= SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs()
            || !valid_hash(&r.tree)
            || r.unpacked > 4 << 30
            || r.target.build < state.current.build
            || r.target.build > (1 << 53) - 1
            || r.target.version.is_empty()
            || r.delta
                .values()
                .chain([&r.full])
                .any(|o| !valid_hash(&o.sha256) || o.size == 0 || o.size > 2 << 30)
        {
            return Err("更新清单已过期、目标错误或版本过旧".into());
        }
        let digest = hash(&data);
        if let Some((n, seen)) = &state.seen {
            if r.target.build < *n || (r.target.build == *n && *seen != digest) {
                return Err("已拒绝历史版本或重复构建号".into());
            }
        }
        state.seen = Some((r.target.build, digest));
        state.save()?;
        Ok(r)
    }

    pub fn fetch(&self, obj: &Object) -> Result<PathBuf> {
        fs::create_dir_all("downloads")?;
        let path = Path::new("downloads").join(&obj.sha256);
        let temp = tempfile::tempdir_in(".")?;
        let ticket = temp.path().join("ticket");
        for attempt in 0..2 {
            let done = path.metadata().map(|m| m.len()).unwrap_or(0);
            if done == obj.size && hash_file(&path)? == obj.sha256 {
                return Ok(path);
            }
            if done >= obj.size {
                fs::remove_file(&path)?;
            }
            emit(json!({"phase":"download","size":obj.size,"resumed":done.min(obj.size)}));
            self.get(&format!("/tickets/{}", obj.sha256), &ticket, 16384, false)?;
            #[derive(Deserialize)]
            struct Ticket {
                url: Option<String>,
            }
            let t: Ticket = serde_json::from_slice(&fs::read(&ticket)?)?;
            let url = t.url.unwrap_or_else(|| format!("/objects/{}", obj.sha256));
            if let Err(e) = self.get(&url, &path, obj.size, true) {
                // Only discard a partial file when the origin ignored Range.
                // A transient outage must preserve the resume offset.
                if attempt == 0
                    && done > 0
                    && e.downcast_ref::<std::io::Error>()
                        .is_some_and(|e| e.kind() == std::io::ErrorKind::Unsupported)
                {
                    if path.exists() {
                        fs::remove_file(&path)?;
                    }
                    continue;
                }
                return Err(e);
            }
            if path.metadata()?.len() == obj.size && hash_file(&path)? == obj.sha256 {
                return Ok(path);
            }
            fs::remove_file(&path)?;
        }
        Err("下载文件校验失败".into())
    }
}
