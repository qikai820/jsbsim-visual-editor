//! Read the board's read-only JSBSim ROMFS through its NSH Telnet service.
//! NuttX FTP exposes the SD card but cannot change into /romfs on this board.

use crate::model_read::{ReadControl, CHANNEL_WAIT};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const PROMPT: &[u8] = b"nsh> ";
const MODEL_CHECK_READY: &[u8] = b"MODEL_CHECK_READY 1";
const SCENE_HASH_READY: &[u8] = b"SCENE_HASH_READY 1";
const CLEAR_EOL: &[u8] = b"\x1b[K";
// The task machine can store 79 command bytes plus the terminator.
const MAX_NSH_COMMAND: usize = 79;
const MAX_RESPONSE: usize = 2 * 1024 * 1024;
pub(crate) static NSH_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn safe_path(path: &str) -> Result<(), String> {
    if path.len() > 240
        || path.starts_with('/')
        || path.contains('\\')
        || path.split('/').any(|part| {
            part.is_empty()
                || part == "."
                || part == ".."
                || !part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
        })
    {
        return Err("invalid ROMFS path".into());
    }
    Ok(())
}

fn read_until_progress(
    stream: &mut TcpStream,
    marker: &[u8],
    deadline: Instant,
    control: &ReadControl,
    mut progress: impl FnMut(&[u8]),
) -> Result<Vec<u8>, String> {
    let mut output = Vec::new();
    let mut buffer = [0u8; 4096];
    loop {
        control.check()?;
        // readline can append a clear-to-end sequence to the prompt in the
        // same TCP packet. Waiting for an exact suffix then times out even
        // though the shell is already ready for the next command.
        let mut end = output.len();
        while output[..end].ends_with(CLEAR_EOL) {
            end -= CLEAR_EOL.len();
        }
        let body = &output[..end];
        let found = if marker == MODEL_CHECK_READY || marker == SCENE_HASH_READY {
            body.ends_with(PROMPT) || body.trim_ascii_end().ends_with(marker)
        } else {
            body.ends_with(marker)
        };
        if found {
            output.truncate(end);
            return Ok(output);
        }
        if Instant::now() >= deadline {
            return Err("NSH response timed out".into());
        }
        match stream.read(&mut buffer) {
            Ok(0) => return Err("NSH connection closed before prompt".into()),
            Ok(length) => {
                progress(&buffer[..length]);
                output.extend_from_slice(&buffer[..length]);
                if output.len() > MAX_RESPONSE {
                    return Err("NSH response exceeds 2 MiB".into());
                }
            }
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) => {}
            Err(error) => return Err(format!("cannot read NSH response: {error}")),
        }
    }
}

fn close_session(stream: &mut TcpStream) -> Result<(), String> {
    stream
        .write_all(b"exit\n")
        .map_err(|error| format!("cannot exit NSH: {error}"))?;
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut buffer = [0u8; 1024];
    loop {
        if Instant::now() >= deadline {
            return Err("NSH exit timed out".into());
        }
        match stream.read(&mut buffer) {
            Ok(0) => return Ok(()),
            Ok(_) => {}
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) => {}
            Err(error) => return Err(format!("cannot finish NSH session: {error}")),
        }
    }
}

fn strip_command_echo<'a>(mut body: &'a [u8], command: &str) -> &'a [u8] {
    while let Some(rest) = body.strip_prefix(CLEAR_EOL) {
        body = rest;
    }
    if command.is_empty() {
        return body;
    }

    // With readline editing enabled, the board echoes a byte and clears the
    // tail after every character. Some builds append a line break when the
    // command is submitted, while others start the result on the same line.
    let mut after_echo = body;
    for byte in command.as_bytes() {
        let Some(rest) = after_echo
            .strip_prefix(std::slice::from_ref(byte))
            .and_then(|rest| rest.strip_prefix(CLEAR_EOL))
        else {
            return body;
        };
        after_echo = rest;
    }
    after_echo
        .strip_prefix(b"\n\r")
        .or_else(|| after_echo.strip_prefix(b"\r\n"))
        .or_else(|| after_echo.strip_prefix(b"\n"))
        .unwrap_or(after_echo)
}

fn response_bytes(raw: &[u8], command: &str) -> Result<Vec<u8>, String> {
    let body = raw.strip_suffix(PROMPT).ok_or("NSH prompt missing")?;
    let body = body.strip_suffix(b"\r").unwrap_or(body);
    let body = strip_command_echo(body, command);
    Ok(body.iter().copied().filter(|byte| *byte != b'\r').collect())
}

fn parse_response(raw: &[u8], command: &str) -> Result<String, String> {
    String::from_utf8(response_bytes(raw, command)?)
        .map_err(|error| format!("ROMFS text is not UTF-8: {error}"))
}

fn run(command: &str) -> Result<String, String> {
    let host =
        crate::transport::network_host().ok_or("未发现网口仿真机；请检查网线和仿真机网络服务")?;
    run_on_host(host, command)
}

pub(crate) struct NshSession<'a> {
    stream: &'a mut TcpStream,
    control: &'a ReadControl,
    reboot_sent: bool,
}

impl NshSession<'_> {
    pub(crate) fn command(&mut self, command: &str) -> Result<String, String> {
        self.command_progress(command, Duration::from_secs(30), |_| {})
    }

    pub(crate) fn command_progress(
        &mut self,
        command: &str,
        timeout: Duration,
        progress: impl FnMut(&[u8]),
    ) -> Result<String, String> {
        parse_response(&self.exchange(command, timeout, progress)?, command)
    }

    pub(crate) fn command_bytes(&mut self, command: &str) -> Result<Vec<u8>, String> {
        response_bytes(
            &self.exchange(command, Duration::from_secs(30), |_| {})?,
            command,
        )
    }

    pub(crate) fn reboot(&mut self) -> Result<(), String> {
        self.control.check()?;
        self.stream.write_all(b"reboot\n")
            .map_err(|error| format!("无法发送重启指令: {error}"))?;
        // A successful reset does not return to NSH. After sending, a lost
        // reply is inconclusive and must not trigger a second reboot.
        if let Ok(raw) = read_until_progress(
            self.stream, PROMPT, Instant::now() + Duration::from_secs(5), self.control, |_| {},
        ) {
            let output = parse_response(&raw, "reboot").unwrap_or_default();
            return Err(format!("仿真机未重启，NSH 已返回提示符。{}", output.trim()));
        }
        self.reboot_sent = true;
        Ok(())
    }

    fn exchange(
        &mut self,
        command: &str,
        timeout: Duration,
        progress: impl FnMut(&[u8]),
    ) -> Result<Vec<u8>, String> {
        if command.contains(['\n', '\r', '\0']) || command.len() >= 2048 {
            return Err("invalid or oversized NSH command".into());
        }
        self.control.check()?;
        self.stream
            .write_all(command.as_bytes())
            .and_then(|_| self.stream.write_all(b"\n"))
            .map_err(|error| format!("cannot send NSH command: {error}"))?;
        read_until_progress(
            self.stream,
            PROMPT,
            Instant::now() + timeout,
            self.control,
            progress,
        )
        .map_err(|error| {
            format!(
                "NSH {}: {error}",
                command.split_whitespace().next().unwrap_or("command")
            )
        })
    }
}

pub(crate) fn with_session<T>(
    operation: impl FnOnce(&mut NshSession<'_>) -> Result<T, String>,
) -> Result<T, String> {
    let host =
        crate::transport::network_host().ok_or("未发现网口仿真机；请检查网线和仿真机网络服务")?;
    with_host_session(host, operation)
}

fn run_on_host(host: Ipv4Addr, command: &str) -> Result<String, String> {
    with_host_session(host, |session| session.command(command))
}

pub(crate) fn with_host_session<T>(
    host: Ipv4Addr,
    operation: impl FnOnce(&mut NshSession<'_>) -> Result<T, String>,
) -> Result<T, String> {
    with_host_session_control(host, &ReadControl::default(), operation)
}

fn with_host_session_control<T>(
    host: Ipv4Addr,
    control: &ReadControl,
    operation: impl FnOnce(&mut NshSession<'_>) -> Result<T, String>,
) -> Result<T, String> {
    let _guard = control.lock(&NSH_LOCK, CHANNEL_WAIT, "NSH")?;
    open_host_session(host, control, operation)
}

pub(crate) fn read_system_log(host: Ipv4Addr) -> Result<String, String> {
    // Console polling yields to command and file transfers and never queues
    // an extra read behind them when the viewer is disabled.
    let _guard = NSH_LOCK.try_lock().map_err(|error| match error {
        std::sync::TryLockError::WouldBlock => "NSH transport is busy",
        std::sync::TryLockError::Poisoned(_) => "NSH lock poisoned",
    })?;
    open_host_session(host, &ReadControl::default(), |session| {
        const COMMAND: &str = "dmesg";
        let raw = session.exchange(COMMAND, Duration::from_secs(3), |_| {})?;
        let bytes = response_bytes(&raw, COMMAND)?;
        // A wrapped RAM log may start halfway through a UTF-8 character.
        let output = String::from_utf8_lossy(bytes.strip_prefix(b"dmesg\n").unwrap_or(&bytes));
        if output.trim_start().starts_with("nsh: dmesg:") {
            return Err(output.trim().to_owned());
        }
        Ok(output.into_owned())
    })
}

fn open_host_session<T>(
    host: Ipv4Addr,
    control: &ReadControl,
    operation: impl FnOnce(&mut NshSession<'_>) -> Result<T, String>,
) -> Result<T, String> {
    control.check()?;
    let port = if crate::sim_backend::active() {
        crate::sim_backend::NSH_PORT
    } else {
        std::env::var("NSH_TELNET_PORT")
            .ok()
            .and_then(|value| value.parse::<u16>().ok())
            .unwrap_or(23)
    };
    let address = SocketAddr::from((host, port));
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2))
        .map_err(|error| format!("cannot connect to board ROMFS via NSH: {error}"))?;
    stream
        .set_read_timeout(Some(Duration::from_millis(250)))
        .map_err(|error| error.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(3)))
        .map_err(|error| error.to_string())?;
    stream
        .set_nodelay(true)
        .map_err(|error| error.to_string())?;
    let mut session = NshSession { stream: &mut stream, control, reboot_sent: false };
    let result = (|| {
        read_until_progress(
            session.stream,
            PROMPT,
            Instant::now() + Duration::from_secs(3),
            control,
            |_| {},
        )
        .map_err(|error| format!("NSH handshake: {error}"))?;
        operation(&mut session)
    })();
    if session.reboot_sent {
        return result;
    }
    // Abruptly closing a Telnet session can stop this board's telnetd task.
    // Always send exit and wait for EOF, even when the command has failed.
    let cleanup = close_session(&mut stream);
    match (result, cleanup) {
        (Ok(value), Ok(())) => Ok(value),
        (Err(error), Ok(())) => Err(error),
        (Ok(_), Err(error)) => Err(error),
        (Err(error), Err(cleanup)) => Err(format!("{error}; {cleanup}")),
    }
}

/// Probe a candidate directly: resolving the target here would recurse into
/// discovery. FTP is rooted at the SD card, which may have no user library.
pub fn verify_library(host: Ipv4Addr) -> bool {
    let Ok(output) = run_on_host(host, "ls /romfs/jsbsim") else {
        return false;
    };
    let entries: Vec<_> = output.lines().map(str::trim).collect();
    entries.contains(&"/romfs/jsbsim:")
        && entries.contains(&"aircraft/")
        && entries.contains(&"engine/")
}

pub fn list(path: &str) -> Result<Vec<String>, String> {
    Ok(children(path)?.into_iter().filter(|(_, dir)| path != "aircraft" || *dir)
        .map(|(name, _)| name).collect())
}

pub(crate) fn children(path: &str) -> Result<Vec<(String, bool)>, String> {
    if !path.is_empty() {
        safe_path(path)?;
    }
    let directory = if path.is_empty() {
        "/romfs/jsbsim".to_string()
    } else {
        format!("/romfs/jsbsim/{path}")
    };
    let output = run(&format!("ls {directory}"))?;
    let header = format!("{directory}:\n");
    let body = output
        .strip_prefix(&header)
        .ok_or_else(|| format!("cannot list board ROMFS {directory}: {}", output.trim()))?;
    let mut entries: Vec<_> = body
        .lines()
        .map(str::trim)
        .map(|line| (line.trim_end_matches('/').to_string(), line.ends_with('/')))
        .filter(|(name, _)| safe_path(name).is_ok())
        .collect();
    entries.sort();
    entries.dedup();
    Ok(entries)
}

pub fn read_text(path: &str) -> Result<String, String> {
    read_text_with_control(path, &ReadControl::default())
}

pub(crate) fn model_check(host: Ipv4Addr, model: &str, paths: &[String],
                          control: &ReadControl) -> Result<Option<String>, String> {
    with_host_session_control(host, control, |session| {
        session.stream.write_all(b"jsbsim --model-check\n").map_err(|e| e.to_string())?;
        // NuttX Telnet may add CR around an application's newline.
        let ready = read_until_progress(session.stream, MODEL_CHECK_READY,
            Instant::now() + Duration::from_secs(2), control, |_| {})?;
        if ready.ends_with(PROMPT) { return Ok(None); }
        let mut request = String::with_capacity(model.len() + paths.iter().map(|p| p.len() + 1).sum::<usize>() + 3);
        request.push_str(model);
        request.push('\n');
        for path in paths { request.push_str(path); request.push('\n'); }
        request.push_str(".\n");
        session.stream.write_all(request.as_bytes()).map_err(|e| e.to_string())?;
        let bytes = read_until_progress(session.stream, PROMPT, Instant::now() + Duration::from_secs(3), control, |_| {})?;
        let text = parse_response(&bytes, "")?;
        Ok(Some(text))
    })
}

/// A legacy board or unavailable NSH capability probe can use FTP readback.
/// Once support is advertised, a failed hash is a verification error.
pub(crate) fn scene_hash(
    host: Ipv4Addr,
    model: &str,
    name: &str,
    expected_bytes: usize,
    require_support: bool,
) -> Result<Option<String>, String> {
    let component = |part: &str| safe_path(part).is_ok() && part.len() <= 64
        && !part.starts_with('.') && !part.contains('/') && !part.contains("..");
    let scene_path = model.strip_prefix("scenes/").and_then(|path| path.split_once('/'))
        .is_some_and(|(id, bundle)| !id.is_empty() && id.len() <= 32
            && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            && bundle.len() == 24 && bundle.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
    if !component(name) || !(component(model) || scene_path) {
        return if require_support { Err("场景校验文件名无效".into()) } else { Ok(None) };
    }
    let mut supported = require_support;
    let result = with_host_session(host, |session| {
        let capabilities = session.command_progress(
            "jsbsim --hil-capabilities",
            Duration::from_secs(3),
            |_| {},
        )?;
        if !supports_scene_hash(&capabilities) {
            if require_support {
                return Err("仿真机的场景校验能力在上传期间发生变化".into());
            }
            return Ok(None);
        }
        supported = true;
        session
            .stream
            .write_all(b"jsbsim --scene-hash\n")
            .map_err(|error| error.to_string())?;
        let ready = read_until_progress(
            session.stream,
            SCENE_HASH_READY,
            Instant::now() + Duration::from_secs(3),
            session.control,
            |_| {},
        )?;
        if ready.ends_with(PROMPT) {
            return Err("仿真机未启动场景 SHA-256 校验".into());
        }
        session
            .stream
            .write_all(format!("{model}\n{name}\n").as_bytes())
            .map_err(|error| error.to_string())?;
        let budget = Duration::from_secs(15 + expected_bytes.div_ceil(512 * 1024) as u64);
        let reply = read_until_progress(
            session.stream,
            PROMPT,
            Instant::now() + budget,
            session.control,
            |_| {},
        )?;
        parse_scene_hash(&parse_response(&reply, "")?).map(Some)
    });
    match result {
        Err(_) if !supported => Ok(None),
        result => result,
    }
}

fn supports_scene_hash(output: &str) -> bool {
    output.lines().any(|line| {
        line.trim_ascii().strip_prefix("HIL_CAPABILITIES ").is_some_and(|options| {
            options.split_ascii_whitespace().any(|option| option == "scene_hash=1")
        })
    })
}

fn parse_scene_hash(output: &str) -> Result<String, String> {
    let mut matches = output
        .lines()
        .filter_map(|line| line.trim_ascii().strip_prefix("SCENE_HASH 1 "));
    let hash = matches
        .next()
        .and_then(|stamp| stamp.strip_prefix('S'))
        .filter(|hash| {
            hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        });
    match hash {
        Some(hash) if matches.next().is_none() => Ok(hash.to_owned()),
        _ => Err("仿真机未返回落盘场景文件的有效 SHA-256".into()),
    }
}

fn romfs_read_commands(path: &str) -> Result<Vec<String>, String> {
    safe_path(path)?;
    let command = format!("cat /romfs/jsbsim/{path}");
    if command.len() <= MAX_NSH_COMMAND {
        return Ok(vec![command]);
    }

    let (directory, file) = path.rsplit_once('/').unwrap_or(("", path));
    let read = format!("cat {file}");
    let cd = format!("cd /romfs/jsbsim/{directory}");
    let mut commands = if cd.len() <= MAX_NSH_COMMAND {
        vec![cd]
    } else {
        let mut steps = vec!["cd /romfs/jsbsim".into()];
        steps.extend(directory.split('/').map(|part| format!("cd {part}")));
        steps
    };
    commands.push(read);
    if commands.iter().any(|command| command.len() > MAX_NSH_COMMAND) {
        return Err(format!("ROMFS path component exceeds the NSH command limit: {path}"));
    }
    Ok(commands)
}

pub fn read_text_with_control(path: &str, control: &ReadControl) -> Result<String, String> {
    let host =
        crate::transport::network_host().ok_or("未发现网口仿真机；请检查网线和仿真机网络服务")?;
    read_text_at(host, path, control)
}

pub(crate) fn read_text_at(host: Ipv4Addr, path: &str, control: &ReadControl) -> Result<String, String> {
    let commands = romfs_read_commands(path)?;
    control.check()?;
    let output = with_host_session_control(host, control, |session| {
        let (read, directories) = commands.split_last().expect("ROMFS read command");
        for directory in directories {
            let reply = session.command(directory)?;
            if !reply.trim().is_empty() {
                return Err(format!("cannot read board ROMFS {path}: {}", reply.trim()));
            }
        }
        session.command(read)
    })?;
    if output.is_empty() || output.starts_with("cat: ") || output.starts_with("nsh: ") {
        return Err(format!("cannot read board ROMFS {path}: {}", output.trim()));
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_explicit_scene_hash_capability() {
        assert!(supports_scene_hash("HIL_CAPABILITIES scene_hash=1 build=foo\n"));
        for output in [
            "HIL_CAPABILITIES build=old_firmware",
            "HIL_CAPABILITIES scene_hash=10",
            "not a capability line scene_hash=1",
        ] {
            assert!(!supports_scene_hash(output), "{output}");
        }
    }

    #[test]
    fn accepts_only_one_hash_for_the_persisted_scene_file() {
        let hash = "0123456789abcdef".repeat(4);
        let stamp = format!("SCENE_HASH 1 S{hash}");
        let raw = format!("\r\n{stamp}\n\rnsh> ");
        assert_eq!(parse_scene_hash(&parse_response(raw.as_bytes(), "").unwrap()).unwrap(), hash);
        for output in [
            "SCENE_HASH 1 -".to_string(),
            "SCENE_HASH 1 !".to_string(),
            format!("SCENE_HASH 1 R{hash}"),
            format!("SCENE_HASH 1 S{}", "0".repeat(63)),
            format!("SCENE_HASH 1 S{}", "G".repeat(64)),
            format!("{stamp}\n{stamp}"),
        ] {
            assert!(parse_scene_hash(&output).is_err(), "{output}");
        }
    }

    #[test]
    fn splits_xcd20_propeller_read_to_fit_the_nsh_command_line() {
        let folder = "aircraft/XCD20_FlightIdentified/Engines";
        let file = "XCD20_CINE1510_3B_FlightIdentified.xml";
        let path = format!("{folder}/{file}");
        assert_eq!(
            romfs_read_commands(&path).unwrap(),
            [format!("cd /romfs/jsbsim/{folder}"), format!("cat {file}")]
        );
        assert_eq!(
            romfs_read_commands("engine/XCD20_V5315_KV300.xml").unwrap(),
            ["cat /romfs/jsbsim/engine/XCD20_V5315_KV300.xml"]
        );
    }

    #[test]
    fn splits_long_romfs_directory_paths_and_rejects_unreadable_components() {
        let first = "x".repeat(37);
        let second = "y".repeat(37);
        let path = format!("{first}/{second}/test.xml");
        assert_eq!(
            romfs_read_commands(&path).unwrap(),
            [
                "cd /romfs/jsbsim".to_string(),
                format!("cd {first}"),
                format!("cd {second}"),
                "cat test.xml".to_string()
            ]
        );
        assert!(romfs_read_commands(&format!("{}.xml", "x".repeat(76))).is_err());
    }

    #[test]
    fn strips_nsh_terminal_echo_without_losing_xml_newline() {
        assert_eq!(
            parse_response(b"\x1b[K\x1b[K<xml>\n\rnsh> ", "cat file").unwrap(),
            "<xml>\n"
        );
    }

    #[test]
    fn strips_interleaved_command_echo_with_or_without_a_submitted_line_break() {
        let command = "update --info";
        let mut echo = Vec::new();
        for byte in command.bytes() {
            echo.push(byte);
            echo.extend_from_slice(CLEAR_EOL);
        }
        for submitted in [b"".as_slice(), b"\n\r", b"\r\n", b"\n"] {
            let raw = [
                CLEAR_EOL,
                echo.as_slice(),
                submitted,
                b"FW_UPDATE target=rk3588-opi5plus protocol=2 OPI5PLUS_FW_V1\n\r",
                b"FW_SLOTS active=B standby=A generation=00000055\n\rnsh> ",
            ]
            .concat();
            assert_eq!(
                parse_response(&raw, command).unwrap(),
                "FW_UPDATE target=rk3588-opi5plus protocol=2 OPI5PLUS_FW_V1\n\
                 FW_SLOTS active=B standby=A generation=00000055\n"
            );
        }
    }

    #[test]
    fn leaves_nonmatching_prefix_and_payload_controls_intact() {
        assert_eq!(
            parse_response(b"\x1b[Kc\x1b[Kx\x1b[K test\n\rnsh> ", "cat file").unwrap(),
            "c\x1b[Kx\x1b[K test\n"
        );
        assert_eq!(
            parse_response(b"\x1b[K\n<xml>\n\rnsh> ", "cat file").unwrap(),
            "\n<xml>\n"
        );
    }

    #[test]
    fn rejects_shell_metacharacters_and_parent_paths() {
        for path in ["../x", "aircraft/a;reboot", "aircraft//a", "/romfs/jsbsim"] {
            assert!(safe_path(path).is_err());
        }
    }
}
