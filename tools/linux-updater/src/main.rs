//! Linux portable launcher. Only "run" can activate a staged desktop, before
//! starting the normal session. "stage" never stops an application or device.
mod bundle;
mod feed;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    env,
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    process::{Command, ExitStatus},
    thread,
    time::{Duration, Instant},
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const ENTRY: &str = "jsbsim-visual-editor";
const STATE: &str = "state.json";

#[derive(Serialize, Deserialize, Clone, PartialEq)]
struct Build {
    build: u64,
    version: String,
}
impl Build {
    fn dir(&self) -> PathBuf {
        Path::new("versions").join(self.build.to_string())
    }
}

#[derive(Serialize, Deserialize)]
struct State {
    current: Build,
    previous: Option<Build>,
    pending: Option<Build>,
    tree: Option<String>,
    failed: Option<Build>,
    seen: Option<(u64, String)>,
}
impl State {
    fn load() -> Result<Self> {
        Ok(serde_json::from_slice(&fs::read(STATE)?)?)
    }
    fn save(&self) -> Result<()> {
        atomic(STATE, &serde_json::to_vec_pretty(self)?)
    }
}
fn atomic(path: &str, data: &[u8]) -> Result<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(".")?;
    tmp.write_all(data)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    File::open(".")?.sync_all()?;
    Ok(())
}
fn lock(name: &str) -> Result<File> {
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(name)?;
    file.try_lock().map_err(|_| "上位机或更新器已在运行")?;
    Ok(file)
}
fn hash(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
fn hash_file(path: &Path) -> Result<String> {
    let mut sha = Sha256::new();
    io::copy(&mut File::open(path)?, &mut sha)?;
    Ok(format!("{:x}", sha.finalize()))
}
fn emit(value: Value) {
    // A closed progress pipe (the user quit) must not interrupt a transaction.
    let _ = writeln!(io::stdout().lock(), "{value}");
}

fn update(build: Option<u64>) -> Result<()> {
    let _guard = lock(".update.lock")?;
    let mut s = State::load()?;
    let cfg = feed::Config::load()?;
    let r = cfg.check(&mut s)?;
    let summary = r.summary(&s);
    let Some(build) = build else {
        emit(summary);
        return Ok(());
    };
    if build != r.target.build || summary["available"] != true {
        return Err("版本已变化或不可用，请重新检查更新".into());
    }
    let prepare = |obj: &feed::Object, delta: bool| -> Result<_> {
        let fs = rustix::fs::statvfs(".")?;
        if fs.f_bavail.saturating_mul(fs.f_frsize) < obj.size + r.unpacked + (16 << 20) {
            return Err("可用空间不足，请释放磁盘空间后重试".into());
        }
        let bundle = cfg.fetch(obj)?;
        let tmp = tempfile::Builder::new()
            .prefix(".staging-")
            .tempdir_in("versions")?;
        let old = s.current.dir();
        let data = bundle::rebuild(&bundle, delta.then_some(old.as_path()), tmp.path(), &r.tree)?;
        Ok((tmp, data, bundle))
    };
    let (tmp, data, bundle) = if let Some(obj) = r.patch(&s) {
        match prepare(obj, true) {
            Ok(res) => res,
            Err(e)
                if e.downcast_ref::<io::Error>().is_some_and(|error| {
                    matches!(
                        error.kind(),
                        io::ErrorKind::ConnectionAborted | io::ErrorKind::StorageFull
                    )
                }) =>
            {
                return Err(e)
            }
            Err(e) => {
                eprintln!("增量更新失败，尝试已签名的完整包: {e}");
                emit(json!({"phase":"fallback","size":r.full.size}));
                prepare(&r.full, false)?
            }
        }
    } else {
        prepare(&r.full, false)?
    };
    let target = r.target.dir();
    if target.exists() {
        // A power loss may leave a fully renamed directory without a pending record.
        bundle::verify(&target, &data, &r.tree)?;
    } else {
        fs::rename(tmp.path(), &target)?;
        File::open("versions")?.sync_all()?;
    }
    atomic("pending-tree.json", &data)?;
    s.pending = Some(r.target);
    s.tree = Some(r.tree);
    s.save()?;
    let _ = fs::remove_file(bundle);
    emit(json!({"phase":"staged","pending":s.pending}));
    Ok(())
}

fn desktop(build: &Build) -> Result<Command> {
    let root = env::current_dir()?;
    let dir = root.join(build.dir());
    let mut cmd = Command::new(dir.join(ENTRY));
    cmd.env("JVE_MANAGED_ROOT", &root)
        .env("JVE_MANAGED_BUILD", build.build.to_string())
        .env_remove("JVE_UPDATE_PROBE")
        .env_remove("JVE_UPDATE_READY")
        .env("JSBSIM_REALTIME_ROOT", dir.join("jsbsim_realtime"))
        .env("W6_BUILD", dir.join("jsbsim_realtime/build/w6"))
        .env("PX4_SITL_BUILD", dir.join("px4"))
        .env(
            "WEBKIT_DMABUF_RENDERER_DISABLE_GBM",
            env::var("WEBKIT_DMABUF_RENDERER_DISABLE_GBM").unwrap_or_else(|_| "1".into()),
        );
    Ok(cmd)
}

fn probe(build: &Build, timeout: Duration) -> Result<()> {
    // Only the isolated preflight can be terminated on timeout. It registers
    // no simulator / hardware commands and uses a disposable WebKit profile.
    let home = tempfile::tempdir_in(env::current_dir()?)?;
    let mut cmd = desktop(build)?;
    for k in [
        "HOME",
        "XDG_DATA_HOME",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
        "XDG_STATE_HOME",
    ] {
        cmd.env(k, home.path());
    }
    let ready = home.path().join("ready");
    let mut child = cmd
        .env("JVE_UPDATE_PROBE", "1")
        .env("JVE_UPDATE_READY", &ready)
        .spawn()?;
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            if status.success() && ready.is_file() {
                return Ok(());
            }
            return Err(format!("新版启动自检失败 ({status})").into());
        }
        if start.elapsed() > timeout {
            let _ = child.kill();
            child.wait()?;
            return Err("新版启动自检超时".into());
        }
        thread::sleep(Duration::from_millis(100));
    }
}

fn run(args: Vec<std::ffi::OsString>) -> Result<ExitStatus> {
    let _session = lock(".session.lock")?;
    // Never block offline startup on a previous check or download still finishing.
    let Ok(guard) = lock(".update.lock") else {
        return Ok(desktop(&State::load()?.current)?.args(args).status()?);
    };
    let mut s = State::load()?;
    if let Some(next) = s.pending.take() {
        // Write the recovery decision *before* executing any candidate code.
        // A power loss, process crash or failed probe leaves current untouched.
        s.failed = Some(next.clone());
        let expected = s.tree.take().ok_or("缺少更新清单")?;
        s.save()?;
        let trial = (|| -> Result<_> {
            bundle::verify(&next.dir(), &fs::read("pending-tree.json")?, &expected)?;
            probe(&next, Duration::from_secs(45))?;
            let signal = tempfile::tempdir_in(env::current_dir()?)?;
            let ready = signal.path().join("ready");
            let mut child = desktop(&next)?
                .env("JVE_UPDATE_READY", &ready)
                .args(&args)
                .spawn()?;
            // Never kill a real hardware session. No acknowledgement means no commit.
            loop {
                if ready.is_file() {
                    break;
                }
                if let Some(status) = child.try_wait()? {
                    return Err(format!("新版界面未就绪 ({status})").into());
                }
                thread::sleep(Duration::from_millis(100));
            }
            // Catch a crash during the first render after React mounted. A
            // normal close after acknowledgement is still a successful launch.
            let started = Instant::now();
            while started.elapsed() < Duration::from_secs(2) {
                if let Some(status) = child.try_wait()? {
                    if !status.success() {
                        return Err(format!("新版启动后异常退出 ({status})").into());
                    }
                    break;
                }
                thread::sleep(Duration::from_millis(100));
            }
            Ok(child)
        })();
        match trial {
            Ok(mut child) => {
                s.previous = Some(std::mem::replace(&mut s.current, next));
                s.failed = None;
                s.save()?;
                drop(guard);
                return Ok(child.wait()?);
            }
            Err(e) => eprintln!("已回滚到 {}: {e}", s.current.version),
        }
    }
    drop(guard);
    Ok(desktop(&s.current)?.args(args).status()?)
}

fn execute() -> Result<i32> {
    let mut args = env::args_os().skip(1);
    let action = args.next().ok_or("use run, status, check or stage BUILD")?;
    let root = env::current_exe()?
        .parent()
        .ok_or("缺少安装目录")?
        .to_owned();
    let cwd = env::current_dir()?;
    env::set_current_dir(root)?;
    match action.to_str() {
        Some("check") => update(None)?,
        Some("stage") => update(Some(
            args.next()
                .ok_or("missing build")?
                .to_str()
                .ok_or("invalid build")?
                .parse()?,
        ))?,
        Some("status") => emit(serde_json::to_value(State::load()?)?),
        Some("run") => {
            let args = args
                .map(|a| {
                    if Path::new(&a).is_relative()
                        && Path::new(&a).extension() == Some("jve".as_ref())
                    {
                        cwd.join(a).into_os_string()
                    } else {
                        a
                    }
                })
                .collect();
            return Ok(run(args)?.code().unwrap_or(1));
        }
        _ => return Err("use run, status, check or stage BUILD".into()),
    }
    Ok(0)
}
fn main() {
    match execute() {
        Ok(code) => std::process::exit(code),
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1)
        }
    }
}
