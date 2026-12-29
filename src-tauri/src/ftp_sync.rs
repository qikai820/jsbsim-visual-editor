//! Minimal FTP synchronization for the external NuttX JSBSim instance.
//!
//! NuttX already provides `ftpd_start -4`; using the host `curl` binary keeps
//! the Tauri bundle small and avoids adding a second asynchronous runtime.

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::IpAddr;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::model_read::{ReadControl, CHANNEL_WAIT};
use crate::transport::{self, TransportMode};
use crate::usb_file;

#[path = "model_parameter_sets.rs"]
pub(crate) mod model_parameter_sets;

// NuttX ftpd and its small TCP pool are easily exhausted by several curl
// processes connecting at once.  Serialize every FTP transaction in this
// module and leave a short interval for the server to reclaim the socket.
pub(crate) static FTP_LOCK: Mutex<()> = Mutex::new(());

struct UsbProbe {
    usable: bool,
    checked: Option<Instant>,
    file_unhealthy_until: Option<Instant>,
}

static USB_PROBE: OnceLock<Mutex<UsbProbe>> = OnceLock::new();

fn auto_usb_available() -> bool {
    let probe = USB_PROBE.get_or_init(|| {
        Mutex::new(UsbProbe {
            usable: false,
            checked: None,
            file_unhealthy_until: None,
        })
    });
    let Ok(mut probe) = probe.lock() else {
        return false;
    };
    if probe
        .file_unhealthy_until
        .is_some_and(|until| Instant::now() < until)
    {
        return false;
    }
    if probe
        .checked
        .is_some_and(|checked| checked.elapsed() < Duration::from_secs(2))
    {
        return probe.usable;
    }

    /* Do not make an Auto-mode UI action wait for a file PING while EP2 is
     * serving telemetry.  USB will be retried from the cached probe shortly;
     * network remains the immediate fallback. */
    probe.usable = usb_file::available_quick();
    probe.checked = Some(Instant::now());
    probe.usable
}

fn usb_file_transport_error(error: &str) -> bool {
    error.contains("timed out")
        || error.contains("USB bulk read failed")
        || error.contains("USB bulk write failed")
        || error.contains("cannot claim USB interface")
        || error.contains("USB device ")
        || error.contains("cannot initialize libusb")
}

fn mark_auto_usb_file_unhealthy() {
    if transport::mode() != TransportMode::Auto {
        return;
    }
    let probe = USB_PROBE.get_or_init(|| {
        Mutex::new(UsbProbe {
            usable: false,
            checked: None,
            file_unhealthy_until: None,
        })
    });
    if let Ok(mut probe) = probe.lock() {
        probe.usable = false;
        probe.checked = Some(Instant::now());
        probe.file_unhealthy_until = Some(Instant::now() + Duration::from_secs(120));
    }
}

/* In automatic mode, prefer USB only when the complete protocol responds.
 * The explicit modes are shared with simulation telemetry and control. */
pub(crate) fn use_usb() -> bool {
    match transport::mode() {
        TransportMode::Usb => true,
        TransportMode::Network => false,
        TransportMode::Auto => auto_usb_available(),
    }
}

pub fn transport_source() -> &'static str {
    if use_usb() {
        "usb-bulk"
    } else {
        "nuttx-ftp"
    }
}

#[derive(Serialize)]
pub struct LogFileInfo {
    pub name: String,
    pub size: Option<u64>,
    pub modified: Option<String>,
}

#[derive(Serialize)]
pub struct LogListing {
    pub files: Vec<LogFileInfo>,
    pub root: String,
}

fn endpoint() -> Result<String, String> {
    if crate::sim_backend::active() {
        return Ok(format!("ftp://127.0.0.1:{}", crate::sim_backend::FTP_PORT));
    }
    // The running Tauri dev process can retain an old launcher environment
    // after a Rust hot reload. A board verified by discovery or USB readback
    // must take precedence over that stale FTP URL.
    if let Some(address) = transport::network_host_override() {
        return Ok(format!("ftp://{address}"));
    }
    if let Ok(url) = std::env::var("NUTTX_FTP_URL") {
        return Ok(url.trim_end_matches('/').to_string());
    }
    let address =
        transport::network_host().ok_or("未发现网口仿真机；请检查网线和仿真机网络服务")?;
    Ok(format!("ftp://{address}"))
}

fn credentials() -> String {
    let user = std::env::var("NUTTX_FTP_USER").unwrap_or_else(|_| "root".into());
    let password = std::env::var("NUTTX_FTP_PASSWORD").unwrap_or_else(|_| "abc123".into());
    format!("{}:{}", user, password)
}

fn safe_component(value: &str) -> Result<&str, String> {
    if value.is_empty() || value.contains('/') || value.contains('\\') || value.contains("..") {
        return Err("invalid remote model name".into());
    }
    Ok(value)
}

fn is_day_directory(value: &str) -> bool {
    let bytes = value.as_bytes();
    let full_date = bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit());

    /* FAT 8.3 directory entries truncate "YYYY-MM-DD" to "YYYY-MM-".
     * Treat that prefix as a date directory too, otherwise completed MCAP
     * files nested under it are invisible to the log centre. */
    let fat_date_prefix = bytes.len() == 8
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit());

    full_date || fat_date_prefix
}

fn safe_log_path(value: &str) -> Result<&str, String> {
    if value.is_empty() || value.contains("..") || value.contains('\\') || value.starts_with('/') {
        return Err("invalid remote log path".into());
    }
    let parts: Vec<&str> = value.split('/').collect();
    let valid = match parts.as_slice() {
        [file] => safe_component(file).is_ok(),
        [day, file] => is_day_directory(day) && safe_component(file).is_ok(),
        _ => false,
    };
    if !valid {
        return Err("invalid remote log path".into());
    }
    Ok(value)
}

pub fn log_info_command(file: &str) -> Result<String, String> {
    safe_log_path(file)?;
    if !file.ends_with(".mcap")
        || file.len() > 100
        || !file
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.' | b'/'))
    {
        return Err("invalid MCAP log path".into());
    }
    Ok(format!("jsbsim --mcap-info {file}"))
}

fn curl_output(args: &[&str]) -> Result<Vec<u8>, String> {
    curl_output_with_control(args, &ReadControl::default())
}

fn curl_output_with_control(args: &[&str], control: &ReadControl) -> Result<Vec<u8>, String> {
    let _guard = control.lock(&FTP_LOCK, CHANNEL_WAIT, "FTP")?;
    curl_output_while_locked(args, control)
}

fn curl_output_while_locked(args: &[&str], control: &ReadControl) -> Result<Vec<u8>, String> {
    control.check()?;
    let output = Command::new("curl")
        .args([
            "--fail",
            "--silent",
            "--show-error",
            "--noproxy",
            "*",
            "--disable-epsv",
            "--connect-timeout",
            "2",
            "--max-time",
            "5",
        ])
        .args(args)
        .output()
        .map_err(|e| format!("cannot start curl: {e}"))?;
    control.check()?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    std::thread::sleep(Duration::from_millis(80));
    Ok(output.stdout)
}

fn commit_uploaded_file(
    auth: &str,
    temporary: &str,
    target: &str,
    backup: &str,
) -> Result<(), String> {
    commit_uploaded_file_at(&endpoint()?, auth, temporary, target, backup)
}

fn commit_uploaded_file_at(
    endpoint: &str,
    auth: &str,
    temporary: &str,
    target: &str,
    backup: &str,
) -> Result<(), String> {
    // NuttX ftpd closes the control connection after a failed DELE/RNFR, even
    // when curl was told to ignore the quote failure.  Use a unique backup
    // name so every command in the normal replacement path can succeed.
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let unique_backup = format!("{backup}.{stamp}");
    let output = Command::new("curl")
        .args([
            "--fail",
            "--silent",
            "--show-error",
            "--noproxy",
            "*",
            "--disable-epsv",
            "--connect-timeout",
            "3",
            "--max-time",
            "12",
            "--user",
            auth,
            "-Q",
            &format!("RNFR {target}"),
            "-Q",
            &format!("RNTO {unique_backup}"),
            "-Q",
            &format!("RNFR {temporary}"),
            "-Q",
            &format!("RNTO {target}"),
            &format!("{endpoint}/"),
        ])
        .output()
        .map_err(|e| format!("cannot start curl: {e}"))?;
    std::thread::sleep(Duration::from_millis(300));
    if output.status.success() {
        return Ok(());
    }

    // A brand-new file has no target to back up.  The failed RNFR makes the
    // NuttX server close that session, so reconnect only after it has released
    // the socket and commit the already complete temporary file directly.
    std::thread::sleep(Duration::from_millis(500));
    let retry = Command::new("curl")
        .args([
            "--fail",
            "--silent",
            "--show-error",
            "--noproxy",
            "*",
            "--disable-epsv",
            "--connect-timeout",
            "3",
            "--max-time",
            "10",
            "--user",
            auth,
            "-Q",
            &format!("RNFR {temporary}"),
            "-Q",
            &format!("RNTO {target}"),
            &format!("{endpoint}/"),
        ])
        .output()
        .map_err(|e| format!("cannot start curl: {e}"))?;
    std::thread::sleep(Duration::from_millis(300));
    if retry.status.success() {
        Ok(())
    } else {
        let first = String::from_utf8_lossy(&output.stderr);
        let second = String::from_utf8_lossy(&retry.stderr);
        Err(format!("{}; retry: {}", first.trim(), second.trim()))
    }
}

fn verify_uploaded_file(auth: &str, path: &str, expected: &[u8]) -> Result<(), String> {
    verify_uploaded_file_at(&endpoint()?, auth, path, expected, |_| {})
}

fn verify_uploaded_file_at(
    endpoint: &str,
    auth: &str,
    path: &str,
    expected: &[u8],
    mut progress: impl FnMut(u64),
) -> Result<(), String> {
    let url = format!("{endpoint}{path}");
    // Collision maps can be tens of MiB. Keep a finite, size-aware budget
    // instead of applying the 15-second small-XML limit to every asset.
    let max_seconds = (15 + expected.len().div_ceil(100 * 1024)).to_string();
    let mut child = Command::new("curl")
        .args([
            "--fail",
            "--silent",
            "--show-error",
            "--noproxy",
            "*",
            "--disable-epsv",
            "--connect-timeout",
            "3",
            "--max-time",
            &max_seconds,
            "--speed-limit",
            "1024",
            "--speed-time",
            "15",
            "--user",
            auth,
            &url,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("cannot read back uploaded file: {error}"))?;
    let mut stdout = child.stdout.take().ok_or("curl stdout unavailable")?;
    let mut buffer = [0u8; 16 * 1024];
    let mut offset = 0usize;
    let mut notified = Instant::now();
    let mut read_error = None;
    progress(0);
    loop {
        match stdout.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                if expected.get(offset..offset + count) != Some(&buffer[..count]) {
                    read_error = Some(format!("uploaded file differs on SD card: {path} at byte {offset} (expected {} bytes)", expected.len()));
                    break;
                }
                offset += count;
                if notified.elapsed() >= Duration::from_millis(100) {
                    progress(offset as u64);
                    notified = Instant::now();
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => {
                read_error = Some(format!("cannot read back {path}: {error}"));
                break;
            }
        }
    }
    drop(stdout);
    if read_error.is_some() {
        let _ = child.kill();
    }
    let output = child
        .wait_with_output()
        .map_err(|error| format!("cannot finish readback: {error}"))?;
    if let Some(error) = read_error {
        return Err(error);
    }
    if !output.status.success() {
        return Err(format!(
            "cannot read back {path}: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    if offset != expected.len() {
        return Err(format!(
            "uploaded file differs on SD card: {path} (expected {} bytes, read {} bytes)",
            expected.len(),
            offset
        ));
    }
    progress(offset as u64);
    Ok(())
}

fn list_directory(path: &str) -> Result<Vec<String>, String> {
    let path = path.trim_matches('/');
    if use_usb() {
        let built_in = usb_file::list(&format!(
            "romfs/jsbsim{}{path}",
            if path.is_empty() { "" } else { "/" }
        ));
        if let Err(error) = &built_in {
            if transport::mode() == TransportMode::Auto && usb_file_transport_error(error) {
                mark_auto_usb_file_unhealthy();
                return list_network_directory(path)
                    .map_err(|ftp_error| format!("{error}; FTP fallback failed: {ftp_error}"));
            }
        }
        let user = usb_file::list(&format!(
            "jsbsim{}{path}",
            if path.is_empty() { "" } else { "/" }
        ));
        let mut entries = match (built_in, user) {
            (Ok(mut built_in), Ok(user)) => {
                built_in.extend(user);
                built_in
            }
            (Ok(built_in), Err(_)) => built_in,
            (Err(_), Ok(user)) => user,
            (Err(built_in_error), Err(error)) => {
                if transport::mode() == TransportMode::Auto {
                    if usb_file_transport_error(&built_in_error) || usb_file_transport_error(&error)
                    {
                        mark_auto_usb_file_unhealthy();
                    }
                    return list_network_directory(path)
                        .map_err(|ftp_error| format!("{error}; FTP fallback failed: {ftp_error}"));
                }
                return Err(error);
            }
        }
        .into_iter()
        .filter(|entry| path != "aircraft" || entry.directory)
        .map(|entry| entry.name)
        .filter(|name| safe_component(name).is_ok())
        .collect::<Vec<_>>();
        entries.sort();
        entries.dedup();
        return Ok(entries);
    }
    list_network_directory(path)
}

fn list_network_directory(path: &str) -> Result<Vec<String>, String> {
    // FTP is rooted at the SD card.  The board may expose its read-only
    // ROMFS through NSH, but some builds do not start telnetd.  When USB is
    // connected, its read-only file service can supply the missing ROMFS
    // entries without changing the selected network simulation transport.
    let built_in = crate::romfs_network::list(path).or_else(|nsh_error| {
        let usb_path = format!(
            "romfs/jsbsim{}{path}",
            if path.is_empty() { "" } else { "/" }
        );
        usb_file::list(&usb_path)
            .map(|entries| {
                entries
                    .into_iter()
                    .filter(|entry| path != "aircraft" || entry.directory)
                    .map(|entry| entry.name)
                    .filter(|name| safe_component(name).is_ok())
                    .collect()
            })
            .map_err(|usb_error| format!("NSH: {nsh_error}; USB ROMFS: {usb_error}"))
    });
    let user = list_ftp_directory(path);
    let mut entries = match (built_in, user) {
        (Ok(mut built_in), Ok(user)) => {
            built_in.extend(user);
            built_in
        }
        (Ok(built_in), Err(_)) => built_in,
        (Err(_), Ok(user)) => user,
        (Err(romfs_error), Err(ftp_error)) => {
            return Err(format!("ROMFS: {romfs_error}; FTP: {ftp_error}"));
        }
    };
    entries.sort();
    entries.dedup();
    Ok(entries)
}

fn list_ftp_directory(path: &str) -> Result<Vec<String>, String> {
    let path = path.trim_matches('/');
    let url = format!(
        "{}/jsbsim{}{path}/",
        endpoint()?,
        if path.is_empty() { "" } else { "/" }
    );
    let auth = credentials();
    let bytes = curl_output(&["--user", &auth, "--list-only", &url])?;
    let mut entries: Vec<String> = String::from_utf8_lossy(&bytes)
        .lines()
        .map(|line| line.trim().trim_end_matches('/'))
        .filter(|name| safe_component(name).is_ok())
        .filter(|name| path != "aircraft" || !name.to_ascii_lowercase().ends_with(".xml"))
        .map(str::to_string)
        .collect();
    entries.sort();
    entries.dedup();
    Ok(entries)
}

fn read_usb_library(path: &str, built_in_first: bool) -> Result<String, String> {
    read_usb_library_with_control(path, built_in_first, &ReadControl::default())
}

fn read_usb_library_with_control(
    path: &str,
    built_in_first: bool,
    control: &ReadControl,
) -> Result<String, String> {
    control.check()?;
    let built_in = format!("romfs/jsbsim/{path}");
    let user = format!("jsbsim/{path}");
    let (first, second) = if built_in_first {
        (&built_in, &user)
    } else {
        (&user, &built_in)
    };
    match usb_file::read_text_with_control(first, control) {
        Ok(content) => Ok(content),
        Err(first_error) => {
            control.check()?;
            if transport::mode() == TransportMode::Auto && usb_file_transport_error(&first_error) {
                mark_auto_usb_file_unhealthy();
                return read_ftp_library_with_control(path, control).map_err(|ftp_error| {
                    format!("{first_error}; FTP fallback failed: {ftp_error}")
                });
            }
            match usb_file::read_text_with_control(second, control) {
                Ok(content) => Ok(content),
                Err(error) if transport::mode() == TransportMode::Auto => {
                    if usb_file_transport_error(&first_error) || usb_file_transport_error(&error) {
                        mark_auto_usb_file_unhealthy();
                    }
                    read_ftp_library_with_control(path, control)
                        .map_err(|ftp_error| format!("{error}; FTP fallback failed: {ftp_error}"))
                }
                Err(error) => Err(error),
            }
        }
    }
}

fn read_ftp_library(path: &str) -> Result<String, String> {
    read_ftp_library_with_control(path, &ReadControl::default())
}

pub(crate) fn read_ftp_bytes(path: &str, control: &ReadControl) -> Result<Vec<u8>, String> {
    let url = format!("{}/jsbsim/{}", endpoint()?, path);
    let auth = credentials();
    curl_output_with_control(&["--user", &auth, &url], control)
}

fn read_ftp_library_with_control(path: &str, control: &ReadControl) -> Result<String, String> {
    control.check()?;
    safe_relative_path(path)?;
    match read_ftp_bytes(path, control) {
        Ok(bytes) => {
            String::from_utf8(bytes).map_err(|error| format!("remote text is not UTF-8: {error}"))
        }
        Err(ftp_error) => crate::romfs_network::read_text_with_control(path, control)
            .or_else(|nsh_error| {
                usb_file::read_text_with_control(&format!("romfs/jsbsim/{path}"), control)
                    .map_err(|usb_error| format!("NSH: {nsh_error}; USB ROMFS: {usb_error}"))
            })
            .map_err(|romfs_error| format!("FTP: {ftp_error}; ROMFS: {romfs_error}")),
    }
}

fn dsdl_root() -> String {
    std::env::var("NUTTX_DSDL_ROOT")
        .unwrap_or_else(|_| "/mnt/sdcard/dsdl/px4".into())
        .trim_start_matches("/mnt/sdcard/")
        .trim_matches('/')
        .to_string()
}

fn safe_relative_path(path: &str) -> Result<&str, String> {
    if path.is_empty() || path.contains("..") || path.contains('\\') || path.starts_with('/') {
        return Err("invalid remote DSDL path".into());
    }
    Ok(path)
}

fn list_ftp_relative(path: &str) -> Result<Vec<String>, String> {
    safe_relative_path(path)?;
    if use_usb() {
        let usb_entries = usb_file::list(path);
        if let Ok(entries) = usb_entries {
            return Ok(entries.into_iter().map(|entry| entry.name).collect());
        } else {
            return Err(usb_entries.unwrap_err());
        }
    }
    list_network_ftp_relative(path)
}

fn list_network_ftp_relative(path: &str) -> Result<Vec<String>, String> {
    if !path.is_empty() {
        safe_relative_path(path)?;
    }
    let url = format!(
        "{}/{}",
        endpoint()?,
        if path.is_empty() {
            String::new()
        } else {
            format!("{}/", path.trim_matches('/'))
        }
    );
    let auth = credentials();
    let bytes = curl_output(&["--user", &auth, "--list-only", &url])?;
    Ok(String::from_utf8_lossy(&bytes)
        .lines()
        .map(str::trim)
        .filter(|name| !name.is_empty() && safe_component(name.trim_end_matches('/')).is_ok())
        .map(|name| name.trim_end_matches('/').to_string())
        .collect())
}

pub(crate) fn px4_backup_listing(host: std::net::Ipv4Addr) -> Result<String, String> {
    let url = format!("ftp://{host}/px4-logs/");
    match curl_output(&["--user", &credentials(), &url]) {
        Ok(bytes) => Ok(String::from_utf8_lossy(&bytes).into_owned()),
        // Older firmware has no backup directory until its first log download.
        Err(error) if error.starts_with("curl: (9)") => Ok(String::new()),
        Err(error) => Err(error),
    }
}

pub(crate) fn read_px4_backup(
    host: std::net::Ipv4Addr,
    name: &str,
    size: u32,
    read: impl FnOnce(&mut dyn Read) -> Result<(), String>,
) -> Result<(), String> {
    if !name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.')) {
        return Err("仿真机 PX4 日志文件名无效".into());
    }
    let _guard = ReadControl::default().lock(&FTP_LOCK, CHANNEL_WAIT, "FTP")?;
    let url = format!("ftp://{host}/px4-logs/{name}");
    let mut child = Command::new("curl")
        .args([
            "--fail", "--silent", "--show-error", "--noproxy", "*", "--disable-epsv",
            "--connect-timeout", "3", "--speed-limit", "1024", "--speed-time", "8",
            "--max-filesize", &size.to_string(), "--user", &credentials(), &url,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("无法打开仿真机 PX4 日志：{error}"))?;
    let result = child.stdout.take().map_or_else(
        || Err("无法读取仿真机 PX4 日志".into()),
        |mut stream| read(&mut stream),
    );
    if result.is_err() {
        let _ = child.kill();
    }
    let output = child.wait_with_output().map_err(|error| error.to_string())?;
    std::thread::sleep(Duration::from_millis(80));
    if !output.status.success() && !output.stderr.is_empty() {
        return Err(format!("读取仿真机 PX4 日志失败：{}", String::from_utf8_lossy(&output.stderr).trim()));
    }
    result?;
    if !output.status.success() {
        return Err("仿真机 PX4 日志传输未正常结束".into());
    }
    Ok(())
}

fn log_ftp_host() -> Result<std::net::Ipv4Addr, String> {
    if crate::sim_backend::active() {
        return Ok(std::net::Ipv4Addr::LOCALHOST);
    }
    let url = endpoint()?;
    url.strip_prefix("ftp://")
        .and_then(|host| host.parse().ok())
        .ok_or_else(|| "无法通过控制台检查此 FTP 地址的日志服务".into())
}

fn check_log_storage(session: &mut crate::romfs_network::NshSession<'_>) -> Result<(), String> {
    // On Orange Pi the FTP directory can exist in the pseudo filesystem even
    // when mounting SIMDATA failed. An empty listing must not hide that failure.
    if session.command("uname -a")?.contains("orangepi-5-plus") {
        let mounts = session.command("mount")?;
        if !mounts
            .lines()
            .any(|line| line.trim() == "/mnt/home type ext4")
        {
            return Err("仿真机 SSD 数据分区未挂载（/mnt/home），暂时无法读取历史日志；请检查板端 ext4 挂载错误".into());
        }
    }
    Ok(())
}

fn network_log_directory() -> Result<(String, Vec<String>), String> {
    let entries = match list_network_ftp_relative("") {
        Ok(entries) => entries,
        Err(error)
            if error.contains("curl: (7)")
                || (error.contains("curl: (28)") && error.contains("Failed to connect")) =>
        {
            // Recover the existing service without rebooting the simulator or
            // attempting any disk repair. Pin NSH to the failed FTP endpoint.
            crate::romfs_network::with_host_session(log_ftp_host()?, |session| {
                check_log_storage(session)?;
                let output = session.command("ftpd_start -4")?;
                if output.contains("nsh:") || output.contains("failed") || output.contains("ERROR")
                {
                    return Err(format!("仿真机文件服务启动失败：{}", output.trim()));
                }
                Ok(())
            })
            .map_err(|reason| format!("无法连接仿真机文件服务：{reason}（{error}）"))?;
            list_network_ftp_relative("")?
        }
        Err(error) => return Err(error),
    };
    let root = select_network_log_root(&entries)?;
    if root == "jsbsim/LOG" {
        // FTP remains usable on boards without NSH. Only a confirmed storage
        // failure should replace an otherwise valid directory response.
        if let Ok(host) = log_ftp_host() {
            if let Err(error) = crate::romfs_network::with_host_session(host, check_log_storage) {
                if error.starts_with("仿真机 SSD 数据分区未挂载") {
                    return Err(error);
                }
            }
        }
    }
    let files = list_network_ftp_relative(root)?;
    Ok((root.into(), files))
}

fn select_network_log_root(entries: &[String]) -> Result<&'static str, String> {
    if entries.iter().any(|name| name == "LOG") {
        return Ok("LOG");
    }
    if entries.iter().any(|name| name == "jsbsim") {
        return Ok("jsbsim/LOG");
    }
    Err("仿真机文件服务中没有日志目录（LOG 或 jsbsim/LOG）；请检查日志存储是否已挂载".into())
}

fn network_log_url(file: &str) -> Result<String, String> {
    let (root, _) = network_log_directory()?;
    Ok(format!("{}/{root}/{file}", endpoint()?))
}

fn log_name_timestamp(name: &str) -> Option<String> {
    let name = name.rsplit('/').next()?;
    let stem = name.strip_suffix(".mcap")?;
    let seconds = stem.rsplit('_').next()?.parse::<u64>().ok()?;
    // The file name is generated from NuttX epoch seconds. Prefix it so the
    // UI can turn it into a local date without pulling a date crate into the
    // Tauri backend.
    Some(format!("epoch:{seconds}"))
}

fn log_info(name: String, root: &str) -> LogFileInfo {
    if use_usb() {
        let size = usb_file::stat(&format!("LOG/{name}"))
            .ok()
            .map(|entry| entry.size);
        return LogFileInfo {
            modified: log_name_timestamp(&name),
            name,
            size,
        };
    }
    let Ok(ftp_endpoint) = endpoint() else {
        return LogFileInfo {
            modified: log_name_timestamp(&name),
            name,
            size: None,
        };
    };
    let url = format!("{}/{root}/{}", ftp_endpoint, name);
    let auth = credentials();
    let output = Command::new("curl")
        .args([
            "--silent",
            "--show-error",
            "--noproxy",
            "*",
            "--disable-epsv",
            "--connect-timeout",
            "2",
            "--max-time",
            "4",
            "--user",
            &auth,
            "--head",
            &url,
        ])
        .output();
    let mut size = None;
    let mut modified = None;
    if let Ok(output) = output {
        if output.status.success() {
            for line in String::from_utf8_lossy(&output.stdout).lines() {
                let (key, value) = match line.split_once(':') {
                    Some(value) => value,
                    None => continue,
                };
                if key.eq_ignore_ascii_case("content-length") {
                    size = value.trim().parse().ok();
                }
                if key.eq_ignore_ascii_case("last-modified") {
                    modified = Some(value.trim().to_string());
                }
            }
        }
    }
    LogFileInfo {
        modified: modified.or_else(|| log_name_timestamp(&name)),
        name,
        size,
    }
}

pub fn list_logs() -> Result<LogListing, String> {
    let (root, entries) = if use_usb() {
        ("LOG".to_string(), list_ftp_relative("LOG")?)
    } else {
        network_log_directory()?
    };
    let mut files = Vec::new();
    for entry in entries {
        if entry.to_ascii_lowercase().ends_with(".mcap") {
            files.push(entry);
        } else if is_day_directory(&entry) {
            let day_files = list_ftp_relative(&format!("{root}/{entry}"))?;
            files.extend(
                day_files
                    .into_iter()
                    .filter(|name| name.to_ascii_lowercase().ends_with(".mcap"))
                    .map(|name| format!("{entry}/{name}")),
            );
        }
    }
    files.sort();
    files.reverse();
    Ok(LogListing {
        files: files
            .into_iter()
            .map(|name| log_info(name, &root))
            .collect(),
        root,
    })
}

pub fn log_download_directory(
    configured_directory: Option<&str>,
) -> Result<std::path::PathBuf, String> {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map_err(|_| "user home directory is not available")?;
    let requested = configured_directory.unwrap_or("~/Downloads/JSBSim-Logs");
    let requested = requested
        .strip_prefix("~/")
        .map(|tail| format!("{home}/{tail}"))
        .unwrap_or_else(|| requested.to_string());
    let directory = std::path::PathBuf::from(requested);
    if !directory.is_absolute() || !directory.starts_with(&home) {
        return Err("log download directory must be an absolute path inside the current user's home directory".into());
    }
    Ok(directory)
}

fn log_download_paths(
    file: &str,
    configured_directory: Option<&str>,
) -> Result<(std::path::PathBuf, std::path::PathBuf), String> {
    let file = safe_log_path(file)?;
    if !file.to_ascii_lowercase().ends_with(".mcap") {
        return Err("remote file is not MCAP".into());
    }
    let directory = log_download_directory(configured_directory)?;
    let local_name = file.rsplit('/').next().ok_or("invalid remote log path")?;
    let target = directory.join(local_name);
    let partial = directory.join(format!(".{local_name}.part"));
    Ok((target, partial))
}

pub fn log_download_partial_path(
    file: &str,
    configured_directory: Option<&str>,
) -> Result<std::path::PathBuf, String> {
    log_download_paths(file, configured_directory).map(|(_, partial)| partial)
}

pub fn complete_mcap_file(path: &std::path::Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    const MAGIC: [u8; 8] = [0x89, b'M', b'C', b'A', b'P', b'0', b'\r', b'\n'];
    if !std::fs::symlink_metadata(path)
        .is_ok_and(|metadata| metadata.file_type().is_file() && metadata.len() >= 16)
    {
        return false;
    }
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let mut first = [0u8; 8];
    let mut last = [0u8; 8];
    file.read_exact(&mut first).is_ok()
        && file.seek(SeekFrom::End(-8)).is_ok()
        && file.read_exact(&mut last).is_ok()
        && first == MAGIC
        && last == MAGIC
}

const MCAP_MAGIC: [u8; 8] = [0x89, b'M', b'C', b'A', b'P', b'0', b'\r', b'\n'];

fn check_remote_mcap_header(url: &str, auth: &str) -> Result<(), String> {
    let prefix = curl_output(&["--user", auth, "--range", "0-7", url])
        .map_err(|error| format!("读取仿真机日志文件头失败：{error}"))?;
    if prefix.as_slice() != MCAP_MAGIC {
        return Err(
            "仿真机上的日志文件头无效，无法用 PlotJuggler 打开（可能是存储或传输数据损坏）".into(),
        );
    }
    Ok(())
}

fn check_usb_mcap_header(file: &str) -> Result<(), String> {
    let prefix = usb_file::read_prefix(&format!("LOG/{file}"), MCAP_MAGIC.len())
        .map_err(|error| format!("通过 USB 读取仿真机日志文件头失败：{error}"))?;
    if prefix.as_slice() != MCAP_MAGIC {
        return Err(
            "仿真机上的日志文件头无效，无法用 PlotJuggler 打开（可能是存储数据损坏）".into(),
        );
    }
    Ok(())
}

pub fn download_log(
    file: &str,
    configured_directory: Option<&str>,
    expected_size: Option<u64>,
    for_viewing: bool,
) -> Result<String, String> {
    let file = safe_log_path(file)?;
    let (target, partial) = log_download_paths(file, configured_directory)?;
    let size_matches = |path: &std::path::Path| {
        std::fs::symlink_metadata(path).is_ok_and(|metadata| {
            metadata.file_type().is_file()
                && expected_size.is_none_or(|size| metadata.len() == size)
        })
    };
    let usable =
        |path: &std::path::Path| size_matches(path) && (!for_viewing || complete_mcap_file(path));
    // Finalized MCAP names are unique. Reopening a previously downloaded log
    // must not start another multi-minute transfer from the board.
    if usable(&target) {
        return Ok(target.to_string_lossy().into_owned());
    }
    std::fs::create_dir_all(target.parent().ok_or("download directory is invalid")?)
        .map_err(|e| format!("cannot create download directory: {e}"))?;
    let valid_partial = || usable(&partial);
    let ftp_transfer = || -> Result<(), String> {
        let url = network_log_url(file)?;
        let auth = credentials();
        match if for_viewing {
            check_remote_mcap_header(&url, &auth)
        } else {
            Ok(())
        } {
            Err(error) => Err(error),
            Ok(()) => {
                let mut result = Err("FTP 日志下载未开始".to_string());
                for attempt in 1..=2 {
                    let output = Command::new("curl")
                        .args([
                            "--fail",
                            "--silent",
                            "--show-error",
                            "--noproxy",
                            "*",
                            "--disable-epsv",
                            "--connect-timeout",
                            "3",
                            "--speed-limit",
                            "1024",
                            "--speed-time",
                            "30",
                            "--user",
                            &auth,
                            "--output",
                        ])
                        .arg(&partial)
                        .arg(&url)
                        .output()
                        .map_err(|e| format!("cannot start curl: {e}"))?;
                    result = if output.status.success() && valid_partial() {
                        Ok(())
                    } else if output.status.success() {
                        Err(format!(
                            "FTP 第 {attempt} 次下载不完整{}",
                            if for_viewing {
                                "或 MCAP 文件头/文件尾无效"
                            } else {
                                ""
                            }
                        ))
                    } else {
                        Err(format!(
                            "FTP 第 {attempt} 次下载失败：{}",
                            String::from_utf8_lossy(&output.stderr).trim()
                        ))
                    };
                    if result.is_ok() {
                        break;
                    }
                    if attempt == 1 {
                        std::thread::sleep(Duration::from_millis(300));
                    }
                }
                result
            }
        }
    };
    let using_usb = use_usb();
    let mut transfer = if using_usb {
        (if for_viewing {
            check_usb_mcap_header(file)
        } else {
            Ok(())
        })
        .and_then(|()| usb_file::download_to(&format!("LOG/{file}"), &partial).map(|_| ()))
    } else {
        ftp_transfer()
    };
    if transport::mode() == TransportMode::Auto
        && using_usb
        && (transfer.is_err() || !valid_partial())
    {
        let first_error = transfer
            .err()
            .unwrap_or_else(|| "USB 收到的日志不完整".into());
        transfer = ftp_transfer().map_err(|error| format!("USB 通道失败：{first_error}；{error}"));
    }
    if transport::mode() == TransportMode::Auto
        && !using_usb
        && (transfer.is_err() || !valid_partial())
    {
        let first_error = transfer
            .err()
            .unwrap_or_else(|| "FTP 收到的日志不完整".into());
        transfer = (if for_viewing {
            check_usb_mcap_header(file)
        } else {
            Ok(())
        })
        .and_then(|()| usb_file::download_to(&format!("LOG/{file}"), &partial).map(|_| ()))
        .map_err(|error| format!("{first_error}；USB 备用通道失败：{error}"));
    }
    if let Err(error) = transfer {
        let _ = std::fs::remove_file(&partial);
        return Err(error);
    }
    let size = std::fs::metadata(&partial)
        .map(|value| value.len())
        .unwrap_or(0);
    if !valid_partial() {
        let _ = std::fs::remove_file(&partial);
        return Err(format!(
            "日志下载不完整：已收到 {size} 字节，预期 {} 字节",
            expected_size.map_or("未知".into(), |value| value.to_string())
        ));
    }
    std::fs::rename(&partial, &target)
        .map_err(|e| format!("cannot finalize downloaded log: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

pub fn delete_log(file: &str) -> Result<(), String> {
    let file = safe_log_path(file)?;
    if !file.to_ascii_lowercase().ends_with(".mcap") {
        return Err("remote file is not MCAP".into());
    }
    if use_usb() {
        return usb_file::delete(&format!("LOG/{file}"));
    }
    /* curl sends --quote commands before navigating to the URL path.  The
     * old `DELE <file>` therefore ran in the FTP home directory rather than
     * LOG/, which NuttX reports as command-handler error -2 (ENOENT). */
    let url = format!("{}/", endpoint()?);
    let auth = credentials();
    let (root, _) = network_log_directory()?;
    let command = format!("DELE /{root}/{file}");
    let output = Command::new("curl")
        .args([
            "--fail",
            "--silent",
            "--show-error",
            "--noproxy",
            "*",
            "--disable-epsv",
            "--connect-timeout",
            "3",
            "--max-time",
            "8",
            "--user",
            &auth,
            "-Q",
            &command,
            &url,
        ])
        .output()
        .map_err(|e| format!("cannot start curl: {e}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "FTP log delete failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

pub fn list_dsdl_files() -> Result<Vec<String>, String> {
    let root = dsdl_root();
    let mut queue = VecDeque::from([(root.clone(), 0usize)]);
    let mut files = Vec::new();
    while let Some((dir, depth)) = queue.pop_front() {
        if depth > 14 || files.len() > 5000 {
            continue;
        }
        let entries = match list_ftp_relative(&dir) {
            Ok(entries) => entries,
            Err(error) if dir == root => {
                return Err(format!("cannot read /mnt/sdcard/{root}: {error}"));
            }
            Err(_) => continue,
        };
        for entry in entries {
            let path = format!("{}/{}", dir, entry);
            let lower = entry.to_ascii_lowercase();
            if lower.ends_with(".dsdl") || lower.ends_with(".uavcan") {
                files.push(
                    path.strip_prefix(&format!("{}/", root))
                        .unwrap_or(&path)
                        .to_string(),
                );
            } else if !entry.contains('.') {
                queue.push_back((path, depth + 1));
            }
        }
    }
    files.sort();
    files.dedup();
    Ok(files)
}

pub fn download_dsdl(file: &str) -> Result<String, String> {
    let file = safe_relative_path(file)?;
    let lower = file.to_ascii_lowercase();
    if !lower.ends_with(".dsdl") && !lower.ends_with(".uavcan") {
        return Err("remote file is not DSDL".into());
    }
    if use_usb() {
        return usb_file::read_text(&format!("{}/{}", dsdl_root(), file));
    }
    let url = format!("{}/{}/{}", endpoint()?, dsdl_root(), file);
    let auth = credentials();
    String::from_utf8(curl_output(&["--user", &auth, &url])?)
        .map_err(|e| format!("DSDL is not UTF-8: {e}"))
}

pub fn download_path(path: &str) -> Result<String, String> {
    download_path_with_control(path, &ReadControl::default())
}

pub fn download_path_with_control(path: &str, control: &ReadControl) -> Result<String, String> {
    control.check()?;
    let path = safe_relative_path(path)?.trim_matches('/');
    if path.is_empty() || !path.to_ascii_lowercase().ends_with(".xml") {
        return Err("invalid remote XML path".into());
    }
    if use_usb() {
        return read_usb_library_with_control(path, false, control);
    }
    read_ftp_library_with_control(path, control)
}

/// Version archives live only on the writable SD volume. A failed listing
/// counts as an empty history only when the parent confirms it is absent.
pub(crate) fn sd_directory(path: &str) -> Result<Vec<String>, String> {
    let entries = |dir: &str| list_ftp_relative(format!("jsbsim/{dir}").trim_end_matches('/'));
    match entries(path) {
        Ok(entries) => Ok(entries),
        Err(error) => {
            let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
            let siblings = if path.is_empty() {
                if use_usb() {
                    usb_file::list("sd")?.into_iter().map(|e| e.name).collect()
                } else {
                    list_network_ftp_relative("")?
                }
            } else {
                sd_directory(parent)?
            };
            let missing = if path.is_empty() { "jsbsim" } else { name };
            if siblings
                .iter()
                .any(|entry| entry.eq_ignore_ascii_case(missing))
            {
                Err(error)
            } else {
                Ok(Vec::new())
            }
        }
    }
}

/// Both NuttX ftpd and the bundled PC service use Unix LIST rows.
pub(crate) fn sd_children(path: &str) -> Result<Vec<(String, bool)>, String> {
    if use_usb() {
        return Ok(usb_file::list(&format!("jsbsim/{path}"))?
            .into_iter()
            .map(|entry| (entry.name, entry.directory))
            .collect());
    }
    let url = format!("{}/jsbsim/{path}/", endpoint()?);
    let bytes = curl_output(&["--user", &credentials(), &url])?;
    let listing = String::from_utf8(bytes).map_err(|e| e.to_string())?;
    let mut entries = Vec::new();
    for line in listing.lines() {
        let mut rest = line.trim();
        if rest.is_empty() {
            continue;
        }
        let kind = rest.as_bytes()[0];
        for _ in 0..8 {
            let (_, tail) = rest
                .split_once(char::is_whitespace)
                .ok_or_else(|| format!("无法识别目录条目 {line}"))?;
            rest = tail.trim_start();
        }
        if matches!(kind, b'd' | b'-') {
            entries.push((rest.trim_end_matches('/').into(), kind == b'd'));
        }
    }
    Ok(entries)
}

/// Used after an SD read and ROMFS fallback both failed. Ascend only if the
/// directory itself cannot be listed, so missing nested directories are
/// distinguished from unreadable files in an existing directory.
pub(crate) fn library_entry_exists(path: &str) -> Result<bool, String> {
    let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
    match list_directory(parent) {
        Ok(entries) => Ok(entries.iter().any(|entry| entry.eq_ignore_ascii_case(name))),
        Err(_) if !parent.is_empty() && !library_entry_exists(parent)? => Ok(false),
        Err(error) => Err(error),
    }
}

/// One curl process reuses its FTP control connection for consecutive RETRs.
/// Keep the transfers serial and the socket cooldown once per batch. A failed
/// transfer discards the entire batch, including any partially written output.
pub(crate) fn read_sd_batch(
    paths: &[&str],
    limit: usize,
    control: &ReadControl,
) -> Result<Vec<Vec<u8>>, String> {
    control.check()?;
    if paths.is_empty() || limit < paths.len() || use_usb() {
        return Err("无法批量读取模型文件".into());
    }
    let base = endpoint()?;
    let staging = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut args = vec![
        "--user".into(),
        credentials(),
        "--fail-early".into(),
        "--max-filesize".into(),
        (limit / paths.len()).to_string(),
        "--max-time".into(),
        "15".into(),
    ];
    for (index, path) in paths.iter().enumerate() {
        crate::romfs_network::safe_path(path)?;
        let file = staging.path().join(index.to_string());
        args.extend([
            "--output".into(),
            file.to_str().ok_or("无效的临时目录")?.into(),
            format!("{base}/jsbsim/{path}"),
        ]);
    }
    curl_output_with_control(
        &args.iter().map(String::as_str).collect::<Vec<_>>(),
        control,
    )?;
    let mut remaining = limit;
    (0..paths.len())
        .map(|index| {
            let file = staging.path().join(index.to_string());
            let size = file.metadata().map_err(|e| e.to_string())?.len();
            if size > remaining as u64 {
                return Err("用户模型超过大小限制".into());
            }
            remaining -= size as usize;
            std::fs::read(file).map_err(|e| e.to_string())
        })
        .collect()
}

pub(crate) fn read_sd_bytes(path: &str, limit: usize) -> Result<Vec<u8>, String> {
    if use_usb() {
        return usb_file::read_limited(&format!("jsbsim/{path}"), limit);
    }
    let url = format!("{}/jsbsim/{path}", endpoint()?);
    curl_output(&[
        "--user",
        &credentials(),
        "--max-filesize",
        &limit.to_string(),
        "--max-time",
        "120",
        &url,
    ])
}

pub(crate) fn write_sd_archive(path: &str, bytes: &[u8]) -> Result<(), String> {
    if use_usb() {
        return usb_file::write_all(&format!("jsbsim/{path}"), bytes);
    }
    let _guard = FTP_LOCK.lock().map_err(|e| e.to_string())?;
    let remote = format!("/jsbsim/{path}");
    let temporary = format!(
        "{}.up",
        remote.strip_suffix(".gz").ok_or("版本归档扩展名无效")?
    );
    let auth = credentials();
    upload_ftp_temporary_paced(
        &auth,
        &format!("{}{}", endpoint()?, temporary),
        bytes,
        1024,
        Duration::from_millis(5),
        |_, _| {},
    )?;
    verify_uploaded_file(&auth, &temporary, bytes)?;
    // Each revision has a fresh ID. Publish only a fully transferred archive.
    let output = Command::new("curl")
        .args([
            "--fail",
            "--silent",
            "--show-error",
            "--noproxy",
            "*",
            "--max-time",
            "12",
            "--user",
            &auth,
            "-Q",
            &format!("RNFR {temporary}"),
            "-Q",
            &format!("RNTO {remote}"),
            &format!("{}/", endpoint()?),
        ])
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().into());
    }
    verify_uploaded_file(&auth, &remote, bytes)
}

pub(crate) fn remove_versioned_file(path: &str) -> Result<(), String> {
    if use_usb() {
        return usb_file::delete(&format!("jsbsim/{path}"));
    }
    let url = format!("{}/", endpoint()?);
    curl_output(&[
        "--user",
        &credentials(),
        "-Q",
        &format!("DELE /jsbsim/{path}"),
        &url,
    ])
    .map(|_| ())
}

pub fn download_simulator_version() -> Result<(String, &'static str), String> {
    const VERSION_PATH: &str = "VERSION.json";
    if crate::sim_backend::active() {
        let bytes = read_ftp_bytes(VERSION_PATH, &ReadControl::default())?;
        let content = String::from_utf8(bytes).map_err(|error| format!("remote text is not UTF-8: {error}"))?;
        return Ok((content, "local-ftp"));
    }

    // This record describes the running firmware. The writable library can
    // contain a VERSION.json left over from an earlier image.
    let from_network = || {
        crate::romfs_network::read_text(VERSION_PATH).map(|content| (content, "nsh-romfs"))
    };
    if !use_usb() {
        return from_network();
    }
    match usb_file::read_text("romfs/jsbsim/VERSION.json") {
        Ok(content) => Ok((content, "usb-bulk")),
        Err(error) if transport::mode() == TransportMode::Auto => {
            if usb_file_transport_error(&error) {
                mark_auto_usb_file_unhealthy();
            }
            from_network()
                .map_err(|network_error| format!("USB ROMFS: {error}; NSH ROMFS: {network_error}"))
        }
        Err(error) => Err(error),
    }
}

// Stream model XML and ordinary config directly to the temporary pathname.
// The callers verify the temporary and committed files byte for byte.
fn upload_ftp_temporary(auth: &str, temp_url: &str, content: &[u8]) -> Result<(), String> {
    upload_ftp_temporary_paced(
        auth,
        temp_url,
        content,
        64 * 1024,
        Duration::ZERO,
        |_, _| {},
    )
}

fn upload_ftp_temporary_paced(
    auth: &str,
    temp_url: &str,
    content: &[u8],
    chunk_bytes: usize,
    chunk_delay: Duration,
    mut progress: impl FnMut(u64, u64),
) -> Result<(), String> {
    let pace = UploadPace { chunk_bytes, chunk_delay };
    upload_ftp_temporary_stream(auth, temp_url, content, pace, || pace, |done, total, _| {
        progress(done, total)
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct UploadPace {
    chunk_bytes: usize,
    chunk_delay: Duration,
}

const NORMAL_ASSET_PACE: UploadPace = UploadPace {
    chunk_bytes: 1024,
    chunk_delay: Duration::from_millis(5),
};
const STOPPED_SCENE_PACE: UploadPace = UploadPace {
    chunk_bytes: 16 * 1024,
    chunk_delay: Duration::from_millis(15),
};

fn upload_ftp_temporary_stream(
    auth: &str,
    temp_url: &str,
    content: &[u8],
    timeout_pace: UploadPace,
    mut pace: impl FnMut() -> UploadPace,
    mut progress: impl FnMut(u64, u64, UploadPace),
) -> Result<(), String> {
    // Budget for the slow path even when we begin in the stopped-simulation mode.
    let chunks = content.len().div_ceil(timeout_pace.chunk_bytes) as u64;
    let max_seconds = (chunks * timeout_pace.chunk_delay.as_millis() as u64 / 1000 + 30).to_string();
    let mut child = Command::new("curl")
        .args([
            "--fail",
            "--silent",
            "--show-error",
            "--noproxy",
            "*",
            "--disable-epsv",
            "--connect-timeout",
            "3",
            "--max-time",
            &max_seconds,
            "--user",
            auth,
            "--ftp-create-dirs",
            "--upload-file",
            "-",
            temp_url,
        ])
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("cannot start curl: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("curl stdin unavailable")?;
    let mut write_error = None;
    let mut notified = Instant::now();
    let mut transferred = 0usize;
    let total = content.len() as u64;
    let mut last_pace = pace();
    progress(0, total, last_pace);
    while transferred < content.len() {
        let current_pace = pace();
        let end = (transferred + current_pace.chunk_bytes).min(content.len());
        let chunk = &content[transferred..end];
        if let Err(error) = stdin.write_all(chunk) {
            write_error = Some(error);
            break;
        }
        transferred = end;
        if current_pace != last_pace || notified.elapsed() >= Duration::from_millis(100) || transferred == content.len() {
            progress(transferred as u64, total, current_pace);
            notified = Instant::now();
            last_pace = current_pace;
        }
        if transferred < content.len() && !current_pace.chunk_delay.is_zero() {
            std::thread::sleep(current_pace.chunk_delay);
        }
    }
    drop(stdin);
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if let Some(error) = write_error {
        return Err(format!(
            "FTP upload stream failed: {error}; {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(())
}

/// Atomically replace a file below the NuttX JSBSim root.  The caller passes
/// a relative path such as `systems/foo.xml`; traversal and absolute paths are
/// rejected before curl is invoked.
pub fn upload_file(path: &str, content: &str) -> Result<(), String> {
    let path = safe_relative_path(path)?.trim_matches('/');
    if path.is_empty() || !path.to_ascii_lowercase().ends_with(".xml") {
        return Err("invalid remote XML path".into());
    }
    if use_usb() {
        return usb_file::write_all(&format!("jsbsim/{path}"), content.as_bytes());
    }
    let _guard = FTP_LOCK
        .lock()
        .map_err(|e| format!("FTP lock poisoned: {e}"))?;
    let remote = format!("/jsbsim/{}", path);
    let temporary = format!("{}.upload", remote);
    let backup = format!("{}.bak", remote);
    let auth = credentials();
    let temp_url = format!("{}{}", endpoint()?, temporary);
    upload_ftp_temporary(&auth, &temp_url, content.as_bytes())?;

    verify_uploaded_file(&auth, &temporary, content.as_bytes())?;
    commit_uploaded_file(&auth, &temporary, &remote, &backup)
        .map_err(|e| format!("cannot commit {path}: {e}"))?;
    verify_uploaded_file(&auth, &remote, content.as_bytes())
}

#[derive(Clone, Serialize)]
pub struct AssetUploadProgress {
    pub stage: &'static str,
    pub transferred: u64,
    pub total: u64,
}

pub fn upload_model_asset(model: &str, name: &str, content: &[u8]) -> Result<(), String> {
    upload_model_asset_with_progress(model, name, content, None, |_| {})
}

pub fn upload_model_asset_with_progress(
    model: &str,
    name: &str,
    content: &[u8],
    scene_stopped: Option<&dyn Fn(IpAddr) -> bool>,
    progress: impl FnMut(AssetUploadProgress),
) -> Result<(), String> {
    let model = safe_component(model)?;
    if name.is_empty()
        || name.split('/').any(|part| {
            part.is_empty()
                || safe_component(part).is_err()
                || !part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
        })
        || name.to_ascii_lowercase().ends_with(".xml")
    {
        return Err(format!("invalid model asset path: {name}"));
    }
    upload_asset_at(&format!("aircraft/{model}"), name, content, scene_stopped,
        scene_stopped.map(|_| model), progress)
}

pub(crate) fn upload_scene_library_file(
    directory: &str, name: &str, content: &[u8], stopped: &dyn Fn(IpAddr) -> bool,
    progress: impl FnMut(AssetUploadProgress),
) -> Result<(), String> {
    if use_usb() {
        let mut parent = String::from("jsbsim");
        for component in directory.split('/') {
            let path = format!("{parent}/{component}");
            if !usb_file::list(&parent)?.iter().any(|entry| entry.name == component && entry.directory) {
                usb_file::mkdir(&path)?;
            }
            parent = path;
        }
    }
    let digest_directory = (directory != "scenes/selected").then_some(directory);
    upload_asset_at(directory, name, content, Some(stopped), digest_directory, progress)
}

fn upload_asset_at(
    directory: &str, name: &str, content: &[u8],
    scene_stopped: Option<&dyn Fn(IpAddr) -> bool>, digest_directory: Option<&str>,
    mut progress: impl FnMut(AssetUploadProgress),
) -> Result<(), String> {
    let path = format!("jsbsim/{directory}/{name}");
    let total = content.len() as u64;
    let mut report = |stage, transferred| {
        progress(AssetUploadProgress {
            stage,
            transferred,
            total,
        })
    };
    report("waiting", 0);
    if use_usb() {
        // write_all already commits and reads back every byte. A second
        // read_all duplicated the whole map transfer and its memory use.
        usb_file::write_all_with_progress(&path, content, |done, total| {
            if done == total {
                report("verify", 0);
            } else {
                report("upload", done);
            }
        })?;
        report("verify", total);
        return Ok(());
    }
    let control = ReadControl::default();
    let _guard = control.lock(&FTP_LOCK, CHANNEL_WAIT, "FTP")?;
    let remote = format!("/{path}");
    let temporary = format!("{remote}.upload");
    let backup = format!("{remote}.bak");
    let auth = credentials();
    let endpoint = endpoint()?;
    let ip = tauri::Url::parse(&endpoint).ok()
        .and_then(|url| url.host_str().and_then(|host| host.parse().ok()));
    let temp_url = format!("{endpoint}{temporary}");
    upload_ftp_temporary_stream(
        &auth,
        &temp_url,
        content,
        NORMAL_ASSET_PACE,
        || {
            if ip.is_some_and(|ip| scene_stopped.is_some_and(|stopped| stopped(ip))) {
                STOPPED_SCENE_PACE
            } else {
                NORMAL_ASSET_PACE
            }
        },
        |done, _, pace| report(if pace == STOPPED_SCENE_PACE { "upload_stopped" } else { "upload" }, done),
    )?;

    let mut verified_hash = None;
    if let (Some(digest_directory), Some(IpAddr::V4(host))) = (digest_directory, ip) {
        report("verify_temporary_hash", 0);
        let expected = format!("{:x}", Sha256::digest(content));
        if let Some(actual) = crate::romfs_network::scene_hash(
            host, digest_directory, &format!("{name}.upload"), content.len(), false,
        )? {
            verify_scene_digest(&temporary, &expected, &actual)?;
            verified_hash = Some((host, digest_directory, expected));
            report("verify_temporary_hash", total);
        }
    }
    if verified_hash.is_none() {
        report("verify_temporary", 0);
        verify_uploaded_file_at(&endpoint, &auth, &temporary, content, |done| {
            report("verify_temporary", done)
        })?;
    }
    report("commit", 0);
    if directory == "scenes/selected" {
        // Some boards reject renaming over an existing file. Keep the old
        // reference at the fixed backup path until the new one is published.
        // The launcher reads that backup if interrupted before the second move.
        let url = format!("{endpoint}/jsbsim/{directory}/");
        let listing = curl_output_while_locked(&["--user", &auth, "--list-only", &url], &control)?;
        let listing = String::from_utf8_lossy(&listing);
        let exists = |name| listing.lines().any(|line| line.trim() == name);
        let mut commands = vec!["--user".to_string(), auth.clone(), "--head".to_string()];
        if exists(name) {
            let backup_name = format!("{name}.bak");
            if exists(&backup_name) {
                commands.extend(["-Q".into(), format!("DELE {backup}")]);
            }
            commands.extend(["-Q".into(), format!("RNFR {remote}"), "-Q".into(), format!("RNTO {backup}")]);
        }
        commands.extend(["-Q".into(), format!("RNFR {temporary}"), "-Q".into(), format!("RNTO {remote}"), format!("{endpoint}/")]);
        curl_output_while_locked(&commands.iter().map(String::as_str).collect::<Vec<_>>(), &control)?;
    } else {
        commit_uploaded_file_at(&endpoint, &auth, &temporary, &remote, &backup)?;
    }
    if let Some((host, digest_directory, expected)) = verified_hash {
        report("verify_hash", 0);
        let actual = crate::romfs_network::scene_hash(host, digest_directory, name, content.len(), true)?
            .ok_or("仿真机未返回正式场景文件的 SHA-256")?;
        verify_scene_digest(&remote, &expected, &actual)?;
        report("verify_hash", total);
    } else {
        report("verify", 0);
        verify_uploaded_file_at(&endpoint, &auth, &remote, content, |done| report("verify", done))?;
    }
    Ok(())
}

fn verify_scene_digest(path: &str, expected: &str, actual: &str) -> Result<(), String> {
    if expected != actual {
        return Err(format!("仿真机场景文件 SHA-256 不匹配：{path}"));
    }
    Ok(())
}

const EDITOR_LAYOUT_LIMIT: usize = 2 * 1024 * 1024;

pub(crate) fn editor_layout_path(model: &str) -> String {
    format!("aircraft/{model}/editor.layout.json")
}

fn editor_layout_model(path: &str) -> Option<&str> {
    let model = path.strip_prefix("aircraft/")?.strip_suffix("/editor.layout.json")?;
    (!model.is_empty() && model != "." && model.len() <= 64 && !model.contains("..")
        && model.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_')))
        .then_some(model)
}

pub(crate) fn read_editor_layout(path: &str) -> Result<Option<String>, String> {
    let model = editor_layout_model(path).ok_or("编辑器布局路径无效")?;
    match read_sd_bytes(path, EDITOR_LAYOUT_LIMIT) {
        Ok(bytes) if bytes.len() <= EDITOR_LAYOUT_LIMIT => String::from_utf8(bytes).map(Some)
            .map_err(|error| format!("编辑器布局不是 UTF-8：{error}")),
        Ok(_) => Err("编辑器布局超过 2 MiB".into()),
        Err(error) => {
            let files = sd_directory(&format!("aircraft/{model}"))?;
            if files.iter().any(|file| file.eq_ignore_ascii_case("editor.layout.json")) {
                Err(format!("无法读取 {path}：{error}"))
            } else {
                Ok(None)
            }
        }
    }
}

pub(crate) fn validate_editor_layout(path: &str, content: &str) -> Result<(), String> {
    let model = editor_layout_model(path).ok_or("编辑器布局路径无效")?;
    if content.len() > EDITOR_LAYOUT_LIMIT { return Err("编辑器布局超过 2 MiB".into()); }
    let layout: serde_json::Value = serde_json::from_str(content)
        .map_err(|error| format!("编辑器布局 JSON 无效：{error}"))?;
    if layout["version"].as_u64() != Some(1) || layout["model"].as_str() != Some(model)
        || !layout["nodes"].is_array() || !layout["edges"].is_array() {
        return Err("编辑器布局版本、机型或结构无效".into());
    }
    Ok(())
}

fn instance_supply_path(instance: u8) -> Result<String, String> {
    if !(1..=32).contains(&instance) {
        return Err("invalid simulator instance".into());
    }
    Ok(format!("config/instance-{instance:02}.json"))
}

fn read_instance_config(path: &str) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    let bytes = match read_sd_bytes(path, 4095) {
        Ok(bytes) => bytes,
        Err(error) => {
            let file = path.rsplit('/').next().unwrap_or(path);
            if sd_directory("config")?.iter().any(|entry| entry == file) {
                return Err(error);
            }
            return Ok(serde_json::Map::new());
        }
    };
    serde_json::from_slice(&bytes).map_err(|error| error.to_string())
}

const INSTANCE_SUPPLY_KEY: &str = "unlimitedEnduranceVoltageV";

pub(crate) fn read_instance_supply(instance: u8) -> Result<Option<f64>, String> {
    let config = read_instance_config(&instance_supply_path(instance)?)?;
    match config.get(INSTANCE_SUPPLY_KEY) {
        None => Ok(None),
        Some(value) => valid_instance_supply(Some(value.as_f64().ok_or("invalid fixed supply voltage")?)),
    }
}

fn valid_instance_supply(voltage: Option<f64>) -> Result<Option<f64>, String> {
    if voltage.is_some_and(|value| !value.is_finite() || value <= 0.0) {
        return Err("fixed supply voltage must be positive and finite".into());
    }
    Ok(voltage)
}

pub(crate) fn write_instance_supply(instance: u8, voltage: Option<f64>) -> Result<(), String> {
    let path = instance_supply_path(instance)?;
    let mut config = read_instance_config(&path)?;
    if let Some(value) = valid_instance_supply(voltage)? {
        config.insert(INSTANCE_SUPPLY_KEY.into(), serde_json::json!(value));
    } else {
        config.remove(INSTANCE_SUPPLY_KEY);
    }
    let content = serde_json::to_string_pretty(&config).map_err(|error| error.to_string())?;
    if content.len() + 1 > 4095 {
        return Err("instance config exceeds 4095 bytes".into());
    }
    upload_config(&path, &format!("{content}\n"))
}

fn safe_config_path(path: &str) -> Result<&str, String> {
    let path = safe_relative_path(path)?.trim_matches('/');
    let instance_config = path.strip_prefix("config/instance-")
        .and_then(|name| name.strip_suffix(".json"))
        .and_then(|id| id.parse::<u8>().ok())
        .and_then(|id| instance_supply_path(id).ok())
        .is_some_and(|canonical| canonical == path);
    let valid = path == "config/global.json" || instance_config || editor_layout_model(path).is_some()
        || model_parameter_sets::model_from_path(path).is_some()
        || (path.starts_with("config/models/")
            && path.ends_with(".json")
            && safe_component(
                path.trim_start_matches("config/models/")
                    .trim_end_matches(".json"),
            )
            .is_ok());
    if valid {
        Ok(path)
    } else {
        Err("invalid simulation config path".into())
    }
}

pub fn download_config(path: &str) -> Result<String, String> {
    let path = safe_config_path(path)?;
    if editor_layout_model(path).is_some() {
        return read_editor_layout(path)?.ok_or_else(|| format!("布局文件不存在：{path}"));
    }
    if model_parameter_sets::model_from_path(path).is_some() {
        return model_parameter_sets::read(path)?.ok_or_else(|| format!("参数集文件不存在：{path}"));
    }
    if use_usb() {
        return read_usb_library(path, false);
    }
    // Runtime JSON ships in ROMFS alongside the model XML and sidecars.
    // A ROMFS-only board may have NSH but no FTP service or mounted SD card.
    // Use the same SD-first, ROMFS-fallback read path as the model itself.
    read_ftp_library(path)
}

pub fn upload_config(path: &str, content: &str) -> Result<(), String> {
    let path = safe_config_path(path)?;
    let is_layout = editor_layout_model(path).is_some();
    let parameter_model = model_parameter_sets::model_from_path(path);
    if is_layout {
        validate_editor_layout(path, content)?;
    } else if let Some(model) = parameter_model {
        model_parameter_sets::Document::decode(model, content)?;
    } else {
        serde_json::from_str::<serde_json::Value>(content)
            .map_err(|e| format!("invalid config JSON: {e}"))?;
    }
    if use_usb() {
        return usb_file::write_all(&format!("jsbsim/{path}"), content.as_bytes());
    }
    let _guard = FTP_LOCK
        .lock()
        .map_err(|e| format!("FTP lock poisoned: {e}"))?;
    let remote = format!("/jsbsim/{path}");
    let temporary = format!("{remote}.upload");
    let backup = format!("{remote}.bak");
    let auth = credentials();
    let temp_url = format!("{}{}", endpoint()?, temporary);
    if is_layout || parameter_model.is_some() {
        upload_ftp_temporary_paced(&auth, &temp_url, content.as_bytes(), 1024, Duration::from_millis(5), |_, _| {})?;
    } else {
        upload_ftp_temporary(&auth, &temp_url, content.as_bytes())?;
    }

    verify_uploaded_file(&auth, &temporary, content.as_bytes())?;
    commit_uploaded_file(&auth, &temporary, &remote, &backup)?;
    verify_uploaded_file(&auth, &remote, content.as_bytes())
}

pub fn list_models() -> Result<Vec<String>, String> {
    list_directory("aircraft")
}

/// A parent listing is the only safe way to distinguish a new XML path from
/// a failed read. NuttX can return ENOTDIR for a missing model directory.
pub fn list_xml_parent(parent: &str) -> Result<Option<Vec<String>>, String> {
    let parts: Vec<&str> = parent.split('/').collect();
    if parts.is_empty()
        || parts.len() > 6
        || parts.iter().any(|part| safe_component(part).is_err())
        || (parts.len() > 1 && parts[0] != "aircraft" && parts != ["config", "models"])
        || (parts.len() == 1 && !matches!(parts[0], "aircraft" | "systems" | "engine" | "scripts"))
    {
        return Err("unsupported XML parent directory".into());
    }
    for depth in 1..parts.len() {
        let ancestor = parts[..depth].join("/");
        let entries = match list_directory(&ancestor) {
            Ok(entries) => entries,
            Err(error) if parts == ["config", "models"] => {
                let root = list_directory("")?;
                if !root
                    .iter()
                    .any(|entry| entry.eq_ignore_ascii_case("config"))
                {
                    return Ok(None);
                }
                return Err(error);
            }
            Err(error) => return Err(error),
        };
        if !entries
            .iter()
            .any(|entry| entry.eq_ignore_ascii_case(parts[depth]))
        {
            return Ok(None);
        }
    }
    list_directory(parent).map(Some)
}

pub fn list_scripts() -> Result<Vec<String>, String> {
    // A board may have aircraft models without a scripts directory. Treat
    // that optional directory as empty, while preserving genuine FTP errors.
    if !list_directory("")?
        .iter()
        .any(|name| name.eq_ignore_ascii_case("scripts"))
    {
        return Ok(Vec::new());
    }
    Ok(list_directory("scripts")?
        .into_iter()
        .filter(|name| name.ends_with(".xml"))
        .collect())
}

pub fn list_systems() -> Result<Vec<String>, String> {
    Ok(list_directory("systems")?
        .into_iter()
        .filter(|name| name.to_ascii_lowercase().ends_with(".xml"))
        .collect())
}

pub fn list_engines() -> Result<Vec<String>, String> {
    Ok(list_directory("engine")?
        .into_iter()
        .filter(|name| name.to_ascii_lowercase().ends_with(".xml"))
        .collect())
}

pub fn list_engine_catalog() -> Result<(Vec<String>, Vec<String>), String> {
    let mut engines = Vec::new();
    let mut propellers = Vec::new();
    let user_engine_names = if use_usb() {
        Vec::new()
    } else {
        list_ftp_directory("engine").unwrap_or_default()
    };
    for name in list_engines()? {
        let xml = if use_usb() {
            read_usb_library(&format!("engine/{name}"), true)?.to_ascii_lowercase()
        } else if user_engine_names.contains(&name) {
            read_ftp_library(&format!("engine/{name}"))?.to_ascii_lowercase()
        } else {
            crate::romfs_network::read_text(&format!("engine/{name}"))?.to_ascii_lowercase()
        };
        if xml.contains("<propeller") {
            propellers.push(name);
        } else if xml.contains("<piston_engine")
            || xml.contains("<turbine_engine")
            || xml.contains("<turboprop_engine")
            || xml.contains("<rocket_engine")
            || xml.contains("<electric_engine")
        {
            engines.push(name);
        }
    }
    Ok((engines, propellers))
}

pub fn download_model(model: &str) -> Result<String, String> {
    let model = safe_component(model)?;
    if use_usb() {
        return read_usb_library(&format!("aircraft/{model}/{model}.xml"), true);
    }
    read_ftp_library(&format!("aircraft/{model}/{model}.xml"))
}

pub fn download_script(file: &str) -> Result<String, String> {
    let file = safe_component(file)?;
    if !file.to_ascii_lowercase().ends_with(".xml") {
        return Err("invalid remote script name".into());
    }

    if use_usb() {
        // Edits are written to SD. Prefer that copy when a built-in script
        // has the same name, including the read after an upload.
        return read_usb_library(&format!("scripts/{file}"), false);
    }

    read_ftp_library(&format!("scripts/{file}"))
}

pub fn upload_model(model: &str, xml: &str) -> Result<(), String> {
    let model = safe_component(model)?;
    if use_usb() {
        return usb_file::write_all(
            &format!("jsbsim/aircraft/{model}/{model}.xml"),
            xml.as_bytes(),
        );
    }
    let _guard = FTP_LOCK
        .lock()
        .map_err(|e| format!("FTP lock poisoned: {e}"))?;
    let remote_dir = format!("/jsbsim/aircraft/{}", model);
    let target = format!("{}/{}.xml", remote_dir, model);
    let backup = format!("{}.bak", target);
    let temporary = format!("{}.upload", target);
    let temp_url = format!("{}{}", endpoint()?, temporary);
    let auth = credentials();

    // Upload outside the live pathname first.  A failed transfer therefore
    // cannot truncate the model currently used by NuttX.
    upload_ftp_temporary(&auth, &temp_url, xml.as_bytes())?;

    verify_uploaded_file(&auth, &temporary, xml.as_bytes())?;
    commit_uploaded_file(&auth, &temporary, &target, &backup)
        .map_err(|e| format!("cannot commit remote model: {e}"))?;
    verify_uploaded_file(&auth, &target, xml.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::{complete_mcap_file, is_day_directory, log_info_command, select_network_log_root};

    #[test]
    fn log_paths_follow_the_ftp_storage_layout() {
        assert_eq!(
            select_network_log_root(&["jsbsim".into(), "LOG".into()]).unwrap(),
            "LOG"
        );
        assert_eq!(
            select_network_log_root(&["jsbsim".into()]).unwrap(),
            "jsbsim/LOG"
        );
        assert!(select_network_log_root(&[]).is_err());
    }

    #[test]
    fn log_info_only_accepts_shell_safe_log_paths() {
        assert_eq!(
            log_info_command("2026-09-27/jsbsim_quadrot_1790467200.mcap").unwrap(),
            "jsbsim --mcap-info 2026-09-27/jsbsim_quadrot_1790467200.mcap"
        );
        for path in [
            "../private.mcap",
            "2026-09-27/a;reboot.mcap",
            "x/../../y.mcap",
            "2026-09-27/a file.mcap",
            "2026-09-27/a.active",
        ] {
            assert!(log_info_command(path).is_err(), "accepted {path}");
        }
    }

    #[test]
    fn recognizes_complete_and_fat_truncated_log_dates() {
        assert!(is_day_directory("2026-09-18"));
        assert!(is_day_directory("2026-09-"));
        assert!(!is_day_directory("2026-9-18"));
        assert!(!is_day_directory("logs"));
    }

    #[test]
    fn never_reopens_an_incomplete_or_redirected_cached_log() {
        let path = std::env::temp_dir().join(format!("jsbsim-mcap-cache-{}", std::process::id()));
        let magic = [0x89, b'M', b'C', b'A', b'P', b'0', b'\r', b'\n'];
        std::fs::write(&path, magic).unwrap();
        assert!(!complete_mcap_file(&path));
        std::fs::write(&path, [magic, magic].concat()).unwrap();
        assert!(complete_mcap_file(&path));
        std::fs::remove_file(&path).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/dev/null", &path).unwrap();
            assert!(!complete_mcap_file(&path));
            std::fs::remove_file(&path).unwrap();
        }
    }
}

/// Firmware-only FTP account stages in RAM, independently of SIMDATA.
/// Pin the host chosen before upload; do not rediscover or fall back mid-update.
pub(crate) fn upload_firmware(
    host: std::net::Ipv4Addr,
    bytes: &[u8],
    progress: impl FnMut(u64),
) -> Result<(), String> {
    upload_firmware_at((host, 21).into(), "nuttx.bin", bytes, progress)
}

fn upload_firmware_at(
    address: std::net::SocketAddr,
    file_name: &str,
    bytes: &[u8],
    mut progress: impl FnMut(u64),
) -> Result<(), String> {
    use std::io::{BufRead, BufReader};
    use std::net::{Shutdown, SocketAddr, TcpStream};
    fn reply(control: &mut BufReader<TcpStream>) -> Result<(u16, String), String> {
        let mut result = String::new();
        let mut code = None;
        for _ in 0..32 {
            let mut line = String::new();
            let n = control.read_line(&mut line).map_err(|e| e.to_string())?;
            if n == 0 || n > 4096 {
                return Err("Invalid FTP reply".into());
            }
            if line.len() >= 4 && line.as_bytes()[..3].iter().all(u8::is_ascii_digit) {
                let value = line[..3].parse::<u16>().map_err(|e| e.to_string())?;
                if code.is_none() {
                    code = Some(value);
                }
                if code == Some(value) && line.as_bytes()[3] == b' ' {
                    result.push_str(&line);
                    return Ok((value, result));
                }
            }
            result.push_str(&line);
        }
        Err("FTP reply too long".into())
    }
    fn command(
        control: &mut BufReader<TcpStream>,
        command: &str,
        allowed: &[u16],
    ) -> Result<String, String> {
        control
            .get_mut()
            .write_all(format!("{command}\r\n").as_bytes())
            .map_err(|e| e.to_string())?;
        let (code, text) = reply(control)?;
        if !allowed.contains(&code) {
            return Err(format!("FTP rejected command ({code})"));
        }
        Ok(text)
    }
    let _guard = FTP_LOCK.lock().map_err(|e| e.to_string())?;
    let socket =
        TcpStream::connect_timeout(&address, Duration::from_secs(3)).map_err(|e| e.to_string())?;
    socket
        .set_read_timeout(Some(Duration::from_secs(30)))
        .map_err(|e| e.to_string())?;
    socket
        .set_write_timeout(Some(Duration::from_secs(10)))
        .map_err(|e| e.to_string())?;
    let mut control = BufReader::new(socket);
    if reply(&mut control)?.0 != 220 {
        return Err("FTP not ready".into());
    }
    let auth = format!(
        "{}:{}",
        std::env::var("NUTTX_FW_FTP_USER").unwrap_or_else(|_| "firmware".into()),
        std::env::var("NUTTX_FW_FTP_PASSWORD")
            .or_else(|_| std::env::var("NUTTX_FTP_PASSWORD"))
            .unwrap_or_else(|_| "abc123".into())
    );
    let (user, password) = auth.split_once(':').ok_or("Invalid FTP credentials")?;
    if [user, password].iter().any(|s| s.contains(['\r', '\n'])) {
        return Err("Invalid FTP credentials".into());
    }
    let response = command(&mut control, &format!("USER {user}"), &[230, 331])?;
    if response.starts_with("331") {
        command(&mut control, &format!("PASS {password}"), &[230])?;
    }
    command(&mut control, "TYPE I", &[200])?;
    // NuttX may reset the connection on MKD of an existing directory.
    // Probe it first so another upgrade can reuse a previous RAM staging area.
    let cwd = command(&mut control, "CWD fireware", &[250, 550])?;
    if cwd.starts_with("550") {
        command(&mut control, "MKD fireware", &[257, 250])?;
        command(&mut control, "CWD fireware", &[250])?;
    }
    let pasv = command(&mut control, "PASV", &[227])?;
    let tuple = pasv
        .split_once('(')
        .and_then(|(_, r)| r.split_once(')'))
        .map(|(v, _)| v)
        .ok_or("Invalid FTP passive reply")?;
    let values = tuple
        .split(',')
        .map(|s| s.trim().parse::<u8>())
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "Invalid FTP passive port")?;
    if values.len() != 6 {
        return Err("Invalid FTP passive reply".into());
    }
    let port = u16::from(values[4]) * 256 + u16::from(values[5]);
    if port == 0 {
        return Err("Invalid FTP passive port".into());
    }
    // Pin data connection to the verified board instead of trusting PASV's IP.
    let mut data =
        TcpStream::connect_timeout(&SocketAddr::new(address.ip(), port), Duration::from_secs(3))
            .map_err(|e| e.to_string())?;
    data.set_nodelay(true).map_err(|e| e.to_string())?;
    data.set_write_timeout(Some(Duration::from_secs(10)))
        .map_err(|e| e.to_string())?;
    command(&mut control, &format!("STOR {file_name}"), &[125, 150])?;
    let mut done = 0u64;
    let mut notified = 0u64;
    // Firmware stages in RAM, not the slower model filesystem. Match the
    // board's 16 KiB FTP buffer while retaining a 5 ms polling drain interval.
    // The old 1 KiB bursts capped uploads at 200 KiB/s regardless of link speed.
    for chunk in bytes.chunks(16 * 1024) {
        data.write_all(chunk).map_err(|e| e.to_string())?;
        done += chunk.len() as u64;
        if done - notified >= 65536 || done == bytes.len() as u64 {
            progress(done);
            notified = done;
        }
        if done < bytes.len() as u64 {
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    data.shutdown(Shutdown::Write).map_err(|e| e.to_string())?;
    drop(data);
    let (code, _) = reply(&mut control)?;
    if code != 226 && code != 250 {
        return Err(format!("FTP upload incomplete ({code})"));
    }
    command(&mut control, "QUIT", &[221])?;
    Ok(())
}

#[cfg(test)]
mod firmware_upload_tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read};
    use std::net::TcpListener;
    use std::time::Instant;

    #[test]
    fn scene_upload_changes_pace_without_skipping_bytes() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("ftp://{}/scene.collision.upload", listener.local_addr().unwrap());
        let board = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut control = BufReader::new(socket.try_clone().unwrap());
            let data_listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = data_listener.local_addr().unwrap().port();
            let mut bytes = Vec::new();
            socket.write_all(b"220 Fixture ready\r\n").unwrap();
            loop {
                let mut line = String::new();
                if control.read_line(&mut line).unwrap() == 0 { break; }
                let reply = match line.trim().split(' ').next().unwrap() {
                    "USER" => "331 Password required\r\n".into(),
                    "PASS" => "230 Logged in\r\n".into(),
                    "PWD" => "257 \"/\"\r\n".into(),
                    "TYPE" => "200 Binary\r\n".into(),
                    "PASV" => format!("227 Passive (127,0,0,1,{},{})\r\n", port / 256, port % 256),
                    "STOR" => {
                        assert_eq!(line.trim(), "STOR scene.collision.upload");
                        socket.write_all(b"150 Send data\r\n").unwrap();
                        let (mut data, _) = data_listener.accept().unwrap();
                        data.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                        data.read_to_end(&mut bytes).unwrap();
                        "226 Transfer finished\r\n".into()
                    }
                    "QUIT" => {
                        socket.write_all(b"221 Bye\r\n").unwrap();
                        break;
                    }
                    _ => panic!("unexpected FTP command: {line}"),
                };
                socket.write_all(reply.as_bytes()).unwrap();
            }
            bytes
        });
        let bytes: Vec<u8> = (0..131072 + 37).map(|i| (i % 251) as u8).collect();
        let mut calls = 0;
        let mut events = Vec::new();
        upload_ftp_temporary_stream(
            "fixture:password", &url, &bytes, NORMAL_ASSET_PACE,
            || {
                let current = calls;
                calls += 1;
                if (3..7).contains(&current) { NORMAL_ASSET_PACE } else { STOPPED_SCENE_PACE }
            },
            |done, _, pace| events.push((done, pace.chunk_bytes)),
        ).unwrap();
        assert_eq!(board.join().unwrap(), bytes);
        assert_eq!(events[0], (0, 16384));
        assert!(events.contains(&(33792, 1024)));
        assert!(events.contains(&(53248, 16384)));
        assert!(events.windows(2).all(|pair| pair[0].0 < pair[1].0));
        assert_eq!(events.last().unwrap().0, bytes.len() as u64);
    }

    #[test]
    fn firmware_upload_is_fast_complete_and_requires_server_success() {
        for completion in [226, 451] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let expected: Vec<u8> = (0..1024 * 1024 + 37).map(|i| (i % 251) as u8).collect();
            let expected_server = expected.clone();
            let board = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut control = BufReader::new(socket.try_clone().unwrap());
                socket.write_all(b"220 Fixture ready\r\n").unwrap();
                let data_listener = TcpListener::bind("127.0.0.1:0").unwrap();
                let port = data_listener.local_addr().unwrap().port();
                let mut bytes = Vec::new();
                let mut stor_count = 0;
                loop {
                    let mut line = String::new();
                    if control.read_line(&mut line).unwrap() == 0 {
                        break;
                    }
                    let response = if line.starts_with("USER ") {
                        "331 Password required\r\n".into()
                    } else if line.starts_with("PASS ") {
                        "230 Logged in\r\n".into()
                    } else {
                        match line.trim() {
                            "TYPE I" => "200 Binary\r\n".into(),
                            "CWD fireware" => "250 Already exists\r\n".into(),
                            // A different advertised IP must not redirect the upload.
                            "PASV" => format!(
                                "227 Passive (192,0,2,123,{},{})\r\n",
                                port / 256,
                                port % 256
                            ),
                            "STOR speed-check.tmp" => {
                                stor_count += 1;
                                socket.write_all(b"150 Send data\r\n").unwrap();
                                let (mut data, _) = data_listener.accept().unwrap();
                                data.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                                data.read_to_end(&mut bytes).unwrap();
                                format!("{completion} Transfer finished\r\n")
                            }
                            "QUIT" => {
                                socket.write_all(b"221 Bye\r\n").unwrap();
                                break;
                            }
                            other => panic!("unexpected FTP command: {other}"),
                        }
                    };
                    socket.write_all(response.as_bytes()).unwrap();
                }
                assert_eq!(stor_count, 1, "failed transfers must not be replayed");
                assert_eq!(
                    bytes, expected_server,
                    "server must receive every byte including the final partial chunk"
                );
            });
            let mut events = Vec::new();
            let started = Instant::now();
            let result = upload_firmware_at(address, "speed-check.tmp", &expected, |done| {
                events.push(done)
            });
            let elapsed = started.elapsed();
            board.join().unwrap();
            if completion == 226 {
                result.unwrap();
            } else {
                assert!(result.unwrap_err().contains("incomplete (451)"));
            }
            assert!(
                elapsed < Duration::from_secs(3),
                "1 MiB upload still has the old 200 KiB/s ceiling: {elapsed:?}"
            );
            assert_eq!(events.last().copied(), Some(expected.len() as u64));
            assert!(events.windows(2).all(|pair| pair[0] < pair[1]));
            assert!(events
                .iter()
                .any(|&done| done > 0 && done < expected.len() as u64));
        }
    }
}

// Pin all transfer, verification and rename operations to the chosen target.
// JVE publishes only the private model tree generated by jve::runtime.
pub(crate) fn publish_jve_file(
    host: std::net::Ipv4Addr, rel: &str, bytes: &[u8],
) -> Result<(), String> {
    let endpoint = if crate::sim_backend::active() && host.is_loopback() {
        format!("ftp://127.0.0.1:{}", crate::sim_backend::FTP_PORT)
    } else {
        format!("ftp://{host}")
    };
    let _guard = FTP_LOCK.lock().map_err(|e|e.to_string())?;
    let path = format!("/jsbsim/{}", safe_relative_path(rel)?);
    let temp = format!("{path}.upload");
    let auth = credentials();
    upload_ftp_temporary(&auth, &format!("{endpoint}{temp}"), bytes)?;
    verify_uploaded_file_at(&endpoint, &auth, &temp, bytes, |_| {})?;
    commit_uploaded_file_at(&endpoint, &auth, &temp, &path, &format!("{path}.bak"))?;
    verify_uploaded_file_at(&endpoint, &auth, &path, bytes, |_| {})
}
