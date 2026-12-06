//! Shared upgrade flow: existing i.MX93 USB protocol or Orange Pi FTP + NSH.
use std::net::Ipv4Addr;
use std::sync::Mutex;
use std::time::Duration;
use serde_json::{json, Value};
use crate::{usb_file, ftp_sync, romfs_network, transport};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Target { Usb(usb_file::UsbDeviceAddress), Nvme(Ipv4Addr) }
struct Pending { target: Target, size: u64, crc: u32 }
#[derive(Clone, Copy, PartialEq, Eq)]
struct RunningSlot { active: char, generation: u32 }
#[derive(Clone, Copy)]
struct PendingReboot { token: u32, target: Target, slot: Option<RunningSlot> }
struct FirmwareState {
    upload: Option<Pending>,
    reboot: Option<PendingReboot>,
    next_token: u32,
}
// Pins the device throughout staging, installation and any requested reboot.
static STATE: Mutex<FirmwareState> = Mutex::new(FirmwareState {
    upload: None, reboot: None, next_token: 0,
});
const REMOTE: &str = "fireware/nuttx.bin";

fn target() -> Result<Target, String> {
    if ftp_sync::use_usb() { usb_file::ping_device().map(|(device, _)| Target::Usb(device)) }
    else { Ok(Target::Nvme(transport::network_host().ok_or("未发现网口仿真机")?)) }
}

fn read_running_slot(session: &mut romfs_network::NshSession<'_>) -> Result<RunningSlot, String> {
    parse_running_slot(&session.command("update --info")?)
}

fn parse_running_slot(text: &str) -> Result<RunningSlot, String> {
    if text.contains("UPDATE_ERROR") { return Err(text.to_owned()); }
    if !text.lines().any(|line| line.trim() == "FW_UPDATE target=rk3588-opi5plus protocol=2 OPI5PLUS_FW_V1") {
        return Err("该仿真机尚未安装 RK3588 SSD 升级服务，请先安装支持在线升级的固件".into());
    }
    let fields = text.lines().find_map(|line| line.trim().strip_prefix("FW_SLOTS ")).ok_or("缺少 A/B 槽位信息")?;
    let active = fields.split_whitespace().find_map(|f| f.strip_prefix("active="))
        .filter(|slot| matches!(*slot, "A" | "B")).and_then(|slot| slot.chars().next()).ok_or("无效活动槽位")?;
    let generation = fields.split_whitespace().find_map(|f| f.strip_prefix("generation="))
        .and_then(|value| u32::from_str_radix(value, 16).ok()).ok_or("无效的启动槽版本")?;
    Ok(RunningSlot { active, generation })
}

fn info_for(t: Target) -> Result<(Value, Option<RunningSlot>), String> {
    match t {
        Target::Usb(_) => Ok((json!({"target":"imx93", "storage":"eMMC", "source":"usb-bulk", "path":"/data/fireware/nuttx.bin", "boot":"SIM_FW · slot A"}), None)),
        Target::Nvme(host) => {
            let slot = romfs_network::with_host_session(host, read_running_slot)?;
            let active = slot.active;
            let standby = if active == 'A' { 'B' } else { 'A' };
            Ok((json!({"target":"rk3588", "storage":"SSD", "source":"nuttx-ftp", "path":"/tmp/fireware/nuttx.bin", "boot":format!("SSD · {active} → {standby}"),"activeSlot":active,"standbySlot":standby}), Some(slot)))
        },
    }
}
pub fn info() -> Result<Value, String> {
    let t = target()?;
    let (mut info, slot) = info_for(t)?;
    let state = STATE.lock().map_err(|e| e.to_string())?;
    if let Some(reboot) = state.reboot.filter(|r| r.target == t && r.slot == slot) {
        info["rebootToken"] = json!(reboot.token);
    }
    Ok(info)
}
type Reporter<'a> = &'a dyn Fn(&str, u64, u64);
fn emit(report: Reporter<'_>, stage: &str, completed: u64, total: u64) {
    report(stage, completed, total);
}
fn matches_result(text: &str, tag: &str, size: u64, crc: u32) -> bool {
    let expected = format!("{tag} size={size} crc32={crc:08x}");
    !text.contains("UPDATE_ERROR") && text.lines().any(|line| line.trim() == expected)
}

fn nvme_image(bytes: &[u8]) -> bool {
    bytes.len() >= 64 && bytes[16..24].try_into().ok().map(u64::from_le_bytes)==Some(bytes.len() as u64) &&
        bytes.get(0x38..0x3c)==Some(b"ARM\x64") &&
        bytes.windows(b"OPI5PLUS_FW_V1".len()).any(|part|part==b"OPI5PLUS_FW_V1")
}

pub fn stage(report: Reporter<'_>, name: String, bytes: Vec<u8>) -> Result<Value, String> {
    let mut state = STATE.lock().map_err(|e| e.to_string())?;
    state.upload = None;
    if !name.to_ascii_lowercase().ends_with(".bin") || !(65536..=64*1024*1024).contains(&bytes.len()) {
        return Err("请选择 64 KiB–64 MiB 的 .bin 固件文件".into());
    }
    let t = target()?;
    let (info, _) = info_for(t)?;
    let size = bytes.len() as u64;
    let crc = usb_file::crc32(&bytes);
    emit(report, "upload", 0, size);
    match t {
        Target::Usb(_) => {
            if bytes.windows(b"OPI5PLUS_FW_V1".len()).any(|p| p==b"OPI5PLUS_FW_V1") { return Err("RK3588 固件不能写入 i.MX93".into()); }
            usb_file::write_all_with_progress(REMOTE, &bytes, |done,total| emit(report,"upload",done,total))?;
            let remote = usb_file::stat(REMOTE)?;
            if remote.directory || remote.size != size { return Err("上传固件大小不匹配".into()); }
        },
        Target::Nvme(host) => {
            if !nvme_image(&bytes) {
                return Err("请选择支持 SSD 升级的 RK3588 Orange Pi 5 Plus 固件".into());
            }
            ftp_sync::upload_firmware(host, &bytes, |done| emit(report,"upload",done,size))?;
            let text = romfs_network::with_host_session(host, |s|
                s.command(&format!("update --check {size} {crc:08x}")))?;
            if !matches_result(&text,"UPDATE_STAGED",size,crc) { return Err(format!("上传固件校验失败: {text}")); }
        },
    }
    state.upload = Some(Pending { target:t, size, crc });
    emit(report,"upload",size,size);
    Ok(json!({"fileName":name,"size":size,"crc32":crc,"staged":true,"path":info["path"],"source":info["source"],"target":info["target"]}))
}

pub fn apply(report: Reporter<'_>, size: u64, crc: u32) -> Result<Value,String> {
    let mut state = STATE.lock().map_err(|e| e.to_string())?;
    let p = state.upload.take().ok_or("请先完整上传固件并校验")?;
    if p.size != size || p.crc != crc { return Err("固件与已校验的上传记录不一致，请重新上传".into()); }
    if state.reboot.is_some_and(|reboot| reboot.target == p.target) {
        state.reboot = None;
    }
    emit(report,"write",0,size);
    let (verification,source,path,slot) = match p.target {
        Target::Usb(device) => {
            let v = usb_file::apply_firmware_with_progress(device, REMOTE, |p| emit(report,
                match p.phase { usb_file::FirmwareUpdatePhase::Write => "write", usb_file::FirmwareUpdatePhase::Verify => "verify" },p.completed,p.total))?;
            if v.trim() != format!("size={size} crc32={crc:08x}") { return Err(format!("eMMC 回读校验失败: {v}")); }
            (v,"usb-bulk","/data/fireware/nuttx.bin",None)
        },
        Target::Nvme(host) => {
            let mut lines = String::new();
            let (text, slot) = romfs_network::with_host_session(host, |s| {
                let slot = read_running_slot(s)?;
                let text = s.command_progress(&format!("update --apply {size} {crc:08x}"), Duration::from_secs(180), |chunk| {
                    lines.push_str(&String::from_utf8_lossy(chunk));
                    while let Some(end) = lines.find('\n') {
                        let line = lines[..end].trim().to_string(); lines.drain(..=end);
                        let f:Vec<_> = line.split_whitespace().collect();
                        if f.len()==4 && f[0]=="UPDATE_PROGRESS" && matches!(f[1],"write"|"verify") {
                            if let (Ok(done),Ok(total)) = (f[2].parse::<u64>(),f[3].parse::<u64>()) {
                                if total==size && done<=total { emit(report,f[1],done,total); }
                            }
                        }
                    }
                })?;
                Ok((text, slot))
            })?;
            if !matches_result(&text,"UPDATE_SUCCESS",size,crc) { return Err(format!("SSD 安装或回读校验失败: {text}")); }
            (format!("size={size} crc32={crc:08x}"),"nuttx-ftp","/tmp/fireware/nuttx.bin",Some(slot))
        }
    };
    state.next_token = state.next_token.wrapping_add(1).max(1);
    let token = state.next_token;
    state.reboot = Some(PendingReboot { token, target: p.target, slot });
    Ok(json!({"installed":true,"verification":verification,"rebootRequired":true,"source":source,"path":path,"rebootToken":token}))
}

pub fn reboot(token: u32) -> Result<(), String> {
    let mut state = STATE.lock().map_err(|e| e.to_string())?;
    let reboot = state.reboot.filter(|r| r.token == token).ok_or("重启选项已失效，请刷新设备状态")?;
    match reboot.target {
        Target::Usb(device) => usb_file::reboot(device)?,
        Target::Nvme(host) => romfs_network::with_host_session(host, |s| {
            if Some(read_running_slot(s)?) != reboot.slot {
                return Err("仿真机启动槽已变化，请刷新设备与版本".into());
            }
            s.reboot()
        })?,
    }
    state.reboot = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_wrong_board_header_and_truncated_image() {
        let mut b=vec![0;65536];
        b[16..24].copy_from_slice(&65536u64.to_le_bytes());
        b[0x38..0x3c].copy_from_slice(b"ARM\x64");
        b[65522..].copy_from_slice(b"OPI5PLUS_FW_V1");
        assert!(nvme_image(&b));
        assert!(!nvme_image(&b[..65535]));
        b[65522]=b'X';assert!(!nvme_image(&b));
        b[65522]=b'O';b[0x38]=0;assert!(!nvme_image(&b));
    }
    #[test]
    fn requires_exact_success_and_rejects_failure_even_after_success() {
        assert!(matches_result("UPDATE_SUCCESS size=123 crc32=1234abcd\n", "UPDATE_SUCCESS", 123, 0x1234abcd));
        for s in ["UPDATE_SUCCESS size=124 crc32=1234abcd", "UPDATE_SUCCESS size=123 crc32=1234abce", "UPDATE_SUCCESS size=123 crc32=1234abcd\nUPDATE_ERROR errno=5", "update: command not found"] {
            assert!(!matches_result(s,"UPDATE_SUCCESS",123,0x1234abcd));
        }
    }
}

/// Select the retained slot for the next boot, preserving the running slot.
pub fn rollback() -> Result<Value,String> {
    let mut state = STATE.lock().map_err(|e|e.to_string())?;
    state.upload = None;
    let t = target()?;
    let Target::Nvme(host) = t else { return Err("当前设备不支持 A/B 回退".into()); };
    let text = romfs_network::with_host_session(host, |s| {
        read_running_slot(s)?;
        s.command_progress("update --rollback",Duration::from_secs(180), |_| {})
    })?;
    if text.contains("UPDATE_ERROR") || !text.lines().any(|l|l.trim()=="UPDATE_ROLLBACK ready; reboot to activate") {
        return Err(format!("回退设置失败: {text}"));
    }
    if state.reboot.is_some_and(|reboot| reboot.target == t) { state.reboot = None; }
    Ok(json!({"rebootRequired":true,"rollbackReady":true}))
}
