use crate::px4_log_relay_wire::{read_usb_list, receive, start_commands, Progress, UsbLogList};
use serde::{Deserialize, Serialize};
use std::{
    cmp::Reverse,
    io::{Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    sync::Mutex,
    time::{Duration, Instant},
};

const PORT: u16 = 14625;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    name: String,
    hardware_uid: String,
    id: u16,
    time: u32,
    size: u32,
}

fn backup_name(name: &str) -> Option<Backup> {
    let stem = name.strip_suffix(".ulg")?;
    if !stem.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return None;
    }
    let mut fields = stem.split('-');
    let uid = fields.next()?;
    let id = fields.next()?.parse().ok()?;
    let time = fields.next()?.parse().ok()?;
    let size = fields.next()?.parse().ok()?;
    let token = fields.next()?;
    if uid.len() != 16 || token.len() != 10 || fields.next().is_some()
        || !uid.bytes().chain(token.bytes()).all(|b| b.is_ascii_hexdigit())
        || id == u16::MAX || !(16..=crate::px4_files::MAX_LOG).contains(&u64::from(size))
    {
        return None;
    }
    let uid = u64::from_str_radix(uid, 16).ok()?;
    if uid == 0 { return None; }
    Some(Backup { name: name.into(), hardware_uid: format!("{uid:x}"), id, time, size })
}

fn parse_backup_listing(listing: &str) -> Vec<Backup> {
    let mut backups: Vec<_> = listing.lines().filter_map(|line| {
        let mut fields = line.split_ascii_whitespace();
        if !fields.next()?.starts_with('-') { return None; }
        let size = fields.nth(3)?.parse::<u32>().ok()?;
        let backup = backup_name(fields.nth(3)?)?;
        (backup.size == size && fields.next().is_none()).then_some(backup)
    }).collect();
    // One published copy per exact log identity. The suffix is only a transfer token.
    backups.sort_unstable_by(|a, b| (Reverse(a.time), Reverse(a.id), &a.hardware_uid, a.size, &a.name)
        .cmp(&(Reverse(b.time), Reverse(b.id), &b.hardware_uid, b.size, &b.name)));
    backups.dedup_by(|a, b| (a.id, a.time, a.size, &a.hardware_uid) == (b.id, b.time, b.size, &b.hardware_uid));
    backups
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    simulator: Ipv4Addr,
    session_id: Option<u64>,
    #[serde(default)]
    usb: bool,
    system: u8,
    component: u8,
    hardware_uid: String,
    log_id: u16,
    time: u32,
    size: u32,
}

static ACTIVE: Mutex<Option<(u64, Progress)>> = Mutex::new(None);

struct Lease;
impl Lease {
    fn claim(id: u64) -> Result<Self, String> {
        let mut active = ACTIVE.lock().map_err(|e| e.to_string())?;
        if active.is_some() {
            return Err("已有任务机日志下载正在进行".into());
        }
        *active = Some((id, Progress::default()));
        Ok(Self)
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE.lock() {
            *active = None;
        }
    }
}

fn update(id: u64, progress: Progress) {
    if let Ok(mut active) = ACTIVE.lock() {
        if let Some((_, current)) = active.as_mut().filter(|(job, _)| *job == id) {
            *current = progress;
        }
    }
    crate::mcp_logs::progress(id, u64::from(progress.staged.max(progress.saved)));
}

fn relay(id: u64, request: Request) -> Result<(), String> {
    if crate::transport::network_host() != Some(request.simulator) {
        return Err("任务机网络目标已变化".into());
    }
    let uid = u64::from_str_radix(&request.hardware_uid, 16)
        .ok()
        .filter(|uid| *uid != 0)
        .ok_or("飞控 UID 无效")?;
    if request.log_id == u16::MAX || crate::px4_files::pending_size(id)? != u64::from(request.size)
    {
        return Err("任务机日志选择已变化".into());
    }
    let generation = || match (request.usb, request.session_id) {
        (true, None) => Ok(None),
        (false, Some(session)) => crate::flight_test::log_relay_generation(
            session,
            request.simulator,
            (request.system, request.component),
            uid,
        )
        .map(Some),
        _ => Err("任务机日志连接标识无效".into()),
    };
    let initial = generation()?;
    let check = || {
        crate::px4_files::pending_size(id)?;
        check_host(request.simulator)?;
        if generation()? != initial {
            return Err("下载期间飞控重启或链路状态发生变化".into());
        }
        Ok(())
    };
    let _lease = Lease::claim(id)?;
    let token = token()?;
    let fields = format!(
        "{token}{:02x}{:02x}{:04x}{:08x}{:08x}{uid:016x}",
        request.system, request.component, request.log_id, request.time, request.size
    );
    let (assignment, launch) = start_commands(&fields)?;
    let launch = if request.usb {
        "jsbsim router logusb $L"
    } else {
        launch
    };
    let mut stream = open(request.simulator, &token, &assignment, launch, &check)?;
    receive(
        &mut stream,
        request.size,
        check,
        |offset, data| crate::px4_files::write_chunk(id, u64::from(offset), data),
        |progress| update(id, progress),
    )
}

fn copy_backup_bytes(
    reader: &mut dyn Read,
    size: u32,
    check: impl Fn() -> Result<(), String>,
    mut write: impl FnMut(u32, &[u8]) -> Result<(), String>,
) -> Result<(), String> {
    let mut buffer = vec![0; 65536];
    let mut saved = 0;
    while saved < size {
        check()?;
        let count = ((size - saved) as usize).min(buffer.len());
        reader.read_exact(&mut buffer[..count]).map_err(|_| "仿真机 PX4 日志接收不完整")?;
        write(saved, &buffer[..count])?;
        saved += count as u32;
    }
    if reader.read(&mut buffer[..1]).map_err(|e| e.to_string())? != 0 {
        return Err("仿真机 PX4 日志文件大小已变化".into());
    }
    check()
}

#[tauri::command]
pub async fn px4_log_backups(simulator: Ipv4Addr) -> Result<Vec<Backup>, String> {
    crate::run_blocking(move || {
        check_host(simulator)?;
        let listing = crate::ftp_sync::px4_backup_listing(simulator)?;
        check_host(simulator)?;
        Ok(parse_backup_listing(&listing))
    }).await
}

#[tauri::command]
pub async fn px4_log_copy_backup(id: u64, simulator: Ipv4Addr, name: String) -> Result<(), String> {
    crate::run_blocking(move || {
        let backup = backup_name(&name).ok_or("仿真机 PX4 日志文件名无效")?;
        let check = || {
            check_host(simulator)?;
            if crate::px4_files::pending_size(id)? != u64::from(backup.size) {
                return Err("仿真机 PX4 日志选择已变化".into());
            }
            Ok(())
        };
        check()?;
        let _lease = Lease::claim(id)?;
        update(id, Progress { copying: true, ..Progress::default() });
        crate::ftp_sync::read_px4_backup(simulator, &name, backup.size, |reader| {
            copy_backup_bytes(reader, backup.size, check, |offset, bytes| {
                crate::px4_files::write_chunk(id, u64::from(offset), bytes)?;
                update(id, Progress { copying: true, staged: 0, saved: offset + bytes.len() as u32 });
                Ok(())
            })
        })
    }).await
}

fn check_host(simulator: Ipv4Addr) -> Result<(), String> {
    if crate::transport::network_host() == Some(simulator) {
        Ok(())
    } else {
        Err("任务机网络目标已变化".into())
    }
}

fn token() -> Result<String, String> {
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|error| error.to_string())?;
    Ok(random.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn open(
    simulator: Ipv4Addr,
    token: &str,
    assignment: &str,
    launch: &str,
    check: &impl Fn() -> Result<(), String>,
) -> Result<TcpStream, String> {
    let response = crate::romfs_network::with_host_session(simulator, |session| {
        check()?;
        session.command_progress(assignment, Duration::from_secs(3), |_| {})?;
        check()?;
        session.command_progress(launch, Duration::from_secs(3), |_| {})
    })?;
    if !response
        .lines()
        .any(|line| line.trim() == "PX4_LOG_READY protocol=1")
    {
        let reason = response
            .lines()
            .find_map(|line| line.trim().strip_prefix("PX4_LOG_ERROR "));
        return Err(match reason {
            Some("storage_unavailable") => "任务机缓存盘未挂载",
            Some("usb_unavailable") => "USB 飞控连接已变化，请刷新日志列表",
            Some("router_unavailable_or_busy") => "任务机转发服务未运行，或已有任务机日志下载",
            Some("invalid_request") => "任务机拒绝了日志缓存启动参数",
            Some("task_start_failed") => "任务机无法创建日志缓存任务",
            _ => "任务机未能启动日志缓存服务，请检查任务机固件与转发状态",
        }
        .into());
    }
    let address = SocketAddr::from((simulator, PORT));
    let deadline = Instant::now() + Duration::from_secs(4);
    let mut stream = loop {
        check()?;
        match TcpStream::connect_timeout(&address, Duration::from_millis(300)) {
            Ok(stream) => break stream,
            Err(error) if Instant::now() >= deadline => {
                return Err(format!("无法连接任务机日志服务：{error}"))
            }
            Err(_) => std::thread::sleep(Duration::from_millis(100)),
        }
    };
    stream
        .set_read_timeout(Some(Duration::from_millis(250)))
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(3)))
        .map_err(|e| e.to_string())?;
    stream
        .write_all(token.as_bytes())
        .map_err(|e| e.to_string())?;
    Ok(stream)
}

#[tauri::command]
pub async fn px4_log_usb_list(simulator: Ipv4Addr) -> Result<UsbLogList, String> {
    crate::run_blocking(move || {
        let check = || check_host(simulator);
        check()?;
        let token = token()?;
        let mut stream = open(
            simulator,
            &token,
            &format!("set L {token}"),
            "jsbsim router loglist $L",
            &check,
        )?;
        read_usb_list(&mut stream, check)
    })
    .await
}

#[tauri::command]
pub async fn px4_log_relay(id: u64, request: Request) -> Result<(), String> {
    crate::run_blocking(move || relay(id, request)).await
}

#[tauri::command]
pub fn px4_log_relay_progress(id: u64) -> Option<Progress> {
    ACTIVE
        .lock()
        .ok()?
        .as_ref()
        .filter(|(job, _)| *job == id)
        .map(|(_, progress)| *progress)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_only_complete_matching_backup_files() {
        let rows = [
            "-rw------- 1 1001 512 180 Dec 7 11:14 00000000000004d2-42-1700000000-180-0b40eb42ff.ulg",
            "-rw------- 1 1001 512 180 Dec 7 11:16 00000000000004d2-42-1700000000-180-9a51d138b5.ulg",
            "-rw------- 1 1001 512 180 Dec 7 11:16 000000000000abcd-42-1700000000-180-9a51d138b5.ulg",
            "-rw------- 1 1001 512 170 Dec 7 11:14 00000000000004d2-42-1700000001-180-0b40eb42ff.ulg",
            "-rw------- 1 1001 512 180 Dec 7 11:14 00000000000004d2-42-1700000001-180-0b40eb42ff.ulg.part",
            "drwx------ 1 1001 512 180 Dec 7 11:14 00000000000004d2-42-1700000001-180-0b40eb42ff.ulg",
        ];
        let backups = parse_backup_listing(&rows.join("\n"));
        assert_eq!(backups.len(), 2);
        assert_eq!((&*backups[0].hardware_uid, backups[0].id, backups[0].time, backups[0].size), ("4d2", 42, 1700000000, 180));
        assert_eq!(backups[1].hardware_uid, "abcd");
        assert!(backup_name("../00000000000004d2-42-1700000000-180-0b40eb42ff.ulg").is_none());
    }

    #[test]
    fn copies_exact_length_and_honors_cancellation() {
        let bytes = vec![0x81; 70_001];
        let size = bytes.len() as u32;
        let mut saved = Vec::new();
        copy_backup_bytes(&mut bytes.as_slice(), size, || Ok(()), |offset, chunk| {
            assert_eq!(offset as usize, saved.len());
            saved.extend_from_slice(chunk);
            Ok(())
        }).unwrap();
        assert_eq!(saved, bytes);
        for expected in [size - 1, size + 1] {
            assert!(copy_backup_bytes(&mut bytes.as_slice(), expected, || Ok(()), |_, _| Ok(())).is_err());
        }
        assert!(copy_backup_bytes(&mut bytes.as_slice(), size, || Err("cancelled".into()), |_, _| panic!("cancelled transfer wrote data")).is_err());
    }
}
