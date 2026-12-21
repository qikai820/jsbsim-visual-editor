//! Managed SD/eMMC/NVMe files over the board's existing Telnet NSH service.
//! Binary data uses hexdump/printf rather than a text cat round trip. Writes
//! are staged, read back, and renamed only after size and CRC verification.
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use crate::romfs_network::NshSession;
use crate::usb_file::{crc32_fold, managed_volume, UsbFileEntry};

static NEXT_TEMP: AtomicU64 = AtomicU64::new(1);
const READ_CHUNK: usize = 16 * 1024;
// The board's 80-byte readline buffer needs room for newline and NUL.
const MAX_COMMAND_BYTES: usize = 78;

struct FileSession<'a, 'b> {
    nsh: &'a mut NshSession<'b>,
    volumes: Vec<crate::storage_usage::StorageUsage>,
}

impl FileSession<'_, '_> {
    fn command(&mut self, command: &str) -> Result<String, String> {
        self.nsh.command(command)
    }

    fn resolve(&self, path: &str, allow_root: bool) -> Result<String, String> {
        absolute(path, allow_root)?; // Preserve the managed-path validation.
        let (key, tail) = path.split_once('/').unwrap_or((path, ""));
        let root = self.volumes.iter().find(|volume| volume.volume == key)
            .ok_or("Unknown file volume")?.mount_path;
        Ok(if tail.is_empty() { root.into() } else { format!("{root}/{tail}") })
    }
}

fn with_session<T>(operation: impl FnOnce(&mut FileSession<'_, '_>) -> Result<T, String>) -> Result<T, String> {
    crate::romfs_network::with_session(|nsh| {
        let volumes = crate::storage_usage::parse(&nsh.command(crate::storage_usage::COMMAND)?)?;
        operation(&mut FileSession { nsh, volumes })
    })
}

fn absolute(path: &str, allow_root: bool) -> Result<String, String> {
    if allow_root && matches!(path, "sd" | "data") {
        return Ok(if path == "sd" { "/mnt/sdcard" } else { "/data" }.into());
    }
    let volume = managed_volume(path)?;
    let tail = path.split_once('/').unwrap().1;
    Ok(format!("{}/{tail}", if volume == "sd" { "/mnt/sdcard" } else { "/data" }))
}

// All caller-controlled paths are validated before quoting. NSH expands
// variables inside double quotes, so quote expansion characters explicitly.
fn quote(path: &str) -> String {
    format!("\"{}\"", path.replace('\\', "\\\\").replace('"', "\\\"")
        .replace('$', "\\$").replace('`', "\\`"))
}

fn checked(session: &mut FileSession<'_, '_>, command: &str) -> Result<String, String> {
    if command.len() > MAX_COMMAND_BYTES { return Err("网络文件命令超过板端行长度限制".into()); }
    let output = session.command(command)?;
    if output.lines().any(|line| line.starts_with("nsh: ") || line.contains(": command not found")) {
        return Err(output.trim().to_string());
    }
    Ok(output)
}

fn set_path(session: &mut FileSession<'_, '_>, variable: char, path: &str) -> Result<String, String> {
    checked(session, &format!("set {variable} ''"))?;
    let mut chunk = String::new();
    for ch in path.chars() {
        if chunk.len() + ch.len_utf8() > 24 {
            let escaped = quote(&chunk);
            checked(session, &format!("set {variable} \"${{{variable}}}{}\"", &escaped[1..escaped.len()-1]))?;
            chunk.clear();
        }
        chunk.push(ch);
    }
    if !chunk.is_empty() {
        let escaped = quote(&chunk);
        checked(session, &format!("set {variable} \"${{{variable}}}{}\"", &escaped[1..escaped.len()-1]))?;
    }
    Ok(format!("\"${variable}\""))
}

fn set_file_path(session: &mut FileSession<'_, '_>, variable: char, path: &str, allow_root: bool) -> Result<String, String> {
    let target = session.resolve(path, allow_root)?;
    set_path(session, variable, &target)
}

fn ensure_mounted(session: &mut FileSession<'_, '_>, path: &str) -> Result<(), String> {
    let root = session.resolve(path.split('/').next().unwrap_or(""), true)?;
    if !session.volumes.iter().any(|volume| volume.mount_path == root && volume.total_bytes.is_some()) {
        return Err(if path.starts_with("data") {
            "数据分区未挂载，无法访问文件".into()
        } else {
            format!("SD 卡未挂载，无法访问文件 ({root})")
        });
    }
    Ok(())
}

pub fn storage() -> Result<Vec<crate::storage_usage::StorageUsage>, String> {
    crate::romfs_network::with_session(|session| read_storage(|cmd| session.command(cmd)))
}

fn read_storage(mut query: impl FnMut(&str) -> Result<String, String>) -> Result<Vec<crate::storage_usage::StorageUsage>, String> {
    let mut volumes = crate::storage_usage::parse(&query(crate::storage_usage::COMMAND)?)?;
    if let Some(data) = volumes.iter_mut().find(|v| v.volume == "data" && v.total_bytes.is_none()) {
        // The block device identifies the expected root even when ext4 has not mounted.
        if query("ls /dev").is_ok_and(|devices| devices.lines().any(|line| line.trim() == "nvme0n1")) {
            data.mount_path = "/mnt/home";
        }
    }
    Ok(volumes)
}

fn take_field<'a>(rest: &mut &'a str) -> &'a str {
    *rest = rest.trim_start();
    let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
    let field = &rest[..end];
    *rest = &rest[end..];
    field
}

fn modified_epoch(date: &str, time: &str) -> Option<u64> {
    let parts = date.split('-').chain(time.split(':')).map(str::parse::<i64>).collect::<Result<Vec<_>, _>>().ok()?;
    let [year, month, day, hour, minute] = parts[..] else { return None; };
    if !(1970..=9999).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) ||
        !(0..24).contains(&hour) || !(0..60).contains(&minute) { return None; }
    let y = year - i64::from(month <= 2);
    let era = y / 400;
    let yoe = y - era * 400;
    let m = month + if month > 2 { -3 } else { 9 };
    let days = era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + (153 * m + 2) / 5 + day - 1 - 719468;
    u64::try_from(days * 86400 + hour * 3600 + minute * 60).ok()
}

fn parse_listing(output: &str) -> Result<Vec<UsbFileEntry>, String> {
    let mut entries = Vec::new();
    for line in output.lines() {
        let mut rest = line.trim_start();
        if rest.is_empty() || rest.ends_with(':') { continue; }
        let mode = take_field(&mut rest);
        if mode.len() != 10 || !matches!(mode.as_bytes()[0], b'd' | b'-') {
            return Err(format!("无法识别目录项目: {line}"));
        }
        let size = take_field(&mut rest).parse::<u64>().map_err(|_| format!("无效文件大小: {line}"))?;
        rest = rest.trim_start();
        let mut modified = None;
        let possible_date = rest.split_whitespace().next().unwrap_or("");
        if possible_date.len() == 10 && possible_date.as_bytes()[4] == b'-' && possible_date.as_bytes()[7] == b'-' {
            let date = take_field(&mut rest);
            let time = take_field(&mut rest);
            modified = modified_epoch(date, time);
        }
        let name = rest.trim_start().trim_end_matches('/');
        if name.is_empty() || matches!(name, "." | "..") { continue; }
        entries.push(UsbFileEntry { name: name.into(), directory: mode.starts_with('d'), size, modified });
    }
    Ok(entries)
}

fn list_in(session: &mut FileSession<'_, '_>, path: &str) -> Result<Vec<UsbFileEntry>, String> {
    let target = set_file_path(session, 'A', path, true)?;
    let output = checked(session, &format!("ls -l {target}"))?;
    let entries = parse_listing(&output)?;
    // Validate board-returned names as well as UI paths before recursion.
    for entry in &entries { managed_volume(&format!("{path}/{}", entry.name))?; }
    Ok(entries)
}

fn missing_entry_metadata(error: &str) -> bool {
    error.lines().any(|line| matches!(line, "nsh: ls: stat failed: 2" | "nsh: ls: stat failed: 22"))
}

fn can_retry_listing(error: &str) -> bool {
    missing_entry_metadata(error) || error.starts_with("ROMFS text is not UTF-8:")
}

fn parse_names(output: &[u8], root: &str, path: &str) -> Result<(Vec<(String, bool)>, usize), String> {
    let mut lines = output.split(|&byte| byte == b'\n');
    let header = format!("{root}:");
    if lines.next() != Some(header.as_bytes()) {
        return Err(format!("无法列出目录 {root}: {}", String::from_utf8_lossy(output).trim()));
    }
    let mut entries = Vec::new();
    let mut skipped = 0;
    for line in lines.filter(|line| !line.is_empty()) {
        let Some(name) = line.strip_prefix(b" ") else {
            return Err(format!("无法列出目录 {root}: {}", String::from_utf8_lossy(line)));
        };
        let directory = name.ends_with(b"/");
        let name = name.strip_suffix(b"/").unwrap_or(name);
        if matches!(name, b"." | b"..") { continue; }
        if let Ok(name) = std::str::from_utf8(name) {
            if !name.contains('/') && managed_volume(&format!("{path}/{name}")).is_ok() {
                entries.push((name.into(), directory));
                continue;
            }
        }
        skipped += 1;
    }
    Ok((entries, skipped))
}

fn list_names(session: &mut FileSession<'_, '_>, path: &str) -> Result<(Vec<(String, bool)>, usize), String> {
    let root = session.resolve(path, true)?;
    let target = set_path(session, 'A', &root)?;
    let output = session.nsh.command_bytes(&format!("ls {target}"))?;
    parse_names(&output, &root, path)
}

fn plain_listing(session: &mut FileSession<'_, '_>, path: &str) -> Result<(Vec<UsbFileEntry>, usize), String> {
    // NSH stops a detailed listing at the first entry it cannot stat.
    let (names, mut skipped) = list_names(session, path)?;
    let mut files = Vec::new();
    for (name, directory) in names {
        if directory {
            files.push(UsbFileEntry { name, directory, size: 0, modified: None });
        } else {
            match stat_file(session, &format!("{path}/{name}"), &name) {
                Ok(entry) => files.push(entry),
                Err(error) if missing_entry_metadata(&error) => skipped += 1,
                Err(error) => return Err(error),
            }
        }
    }
    Ok((files, skipped))
}

fn browse_in(session: &mut FileSession<'_, '_>, path: &str) -> Result<(Vec<UsbFileEntry>, usize), String> {
    match list_in(session, path) {
        Ok(entries) => Ok((entries, 0)),
        Err(error) if can_retry_listing(&error) => plain_listing(session, path),
        Err(error) => Err(error),
    }
}

pub fn list(path: &str) -> Result<(Vec<UsbFileEntry>, usize), String> {
    absolute(path, true)?;
    with_session(|session| { ensure_mounted(session, path)?; browse_in(session, path) })
}

fn stat_file(session: &mut FileSession<'_, '_>, path: &str, name: &str) -> Result<UsbFileEntry, String> {
    let absolute = session.resolve(path, false)?;
    let target = set_path(session, 'A', &absolute)?;
    let output = checked(session, &format!("ls -l {target}"))?;
    let mut entries = parse_listing(&output)?;
    if entries.len() == 1 && !entries[0].directory && entries[0].name == absolute {
        let mut entry = entries.remove(0);
        entry.name = name.into();
        return Ok(entry);
    }
    Err(format!("无法读取文件信息: {path}"))
}

fn stat_in(session: &mut FileSession<'_, '_>, path: &str) -> Result<UsbFileEntry, String> {
    absolute(path, true)?;
    if matches!(path, "sd" | "data") {
        return Ok(UsbFileEntry { name: path.into(), directory: true, size: 0, modified: None });
    }
    let (parent, name) = path.rsplit_once('/').ok_or("invalid file path")?;
    let not_found = || format!("文件不存在: {path} (errno 2)");
    match list_in(session, parent) {
        Ok(entries) => entries.into_iter().find(|entry| entry.name == name).ok_or_else(not_found),
        Err(error) if can_retry_listing(&error) => {
            let (names, _) = list_names(session, parent)?;
            let (name, directory) = names.into_iter().find(|(candidate, _)| candidate == name).ok_or_else(not_found)?;
            if directory {
                Ok(UsbFileEntry { name, directory, size: 0, modified: None })
            } else {
                stat_file(session, path, &name)
            }
        }
        Err(error) => Err(error),
    }
}

pub fn stat(path: &str) -> Result<UsbFileEntry, String> {
    absolute(path, true)?;
    with_session(|session| { ensure_mounted(session, path)?; stat_in(session, path) })
}

fn parse_hex(output: &str, expected: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::with_capacity(expected);
    for line in output.lines() {
        let Some((offset, values)) = line.split_once(':') else { continue; };
        if offset.len() < 4 || !offset.bytes().all(|byte| byte.is_ascii_hexdigit()) { continue; }
        // NSH renders at most 16 hex bytes, followed by an ASCII column.
        // Split the fixed-width hex column so ASCII such as "ab" is never
        // mistaken for an additional byte on a short final row.
        let column = values.get(..values.len().min(49)).unwrap_or(values);
        for value in column.split_whitespace().take(16) {
            if value.len() != 2 { return Err("无效网络文件十六进制数据".into()); }
            bytes.push(u8::from_str_radix(value, 16).map_err(|_| "无效网络文件十六进制数据")?);
        }
    }
    if bytes.len() != expected { return Err(format!("网络文件读取长度不符: {} / {expected}", bytes.len())); }
    Ok(bytes)
}

// The read-only ROMFS is outside the managed, writable file volumes.
/// Read binary model resources without converting them through NSH text.
pub(crate) fn romfs_asset(path: &str, limit: usize, control: &crate::model_read::ReadControl) -> Result<Vec<u8>, String> {
    crate::romfs_network::safe_path(path)?;
    with_session(|session| {
        let target = set_path(session, 'A', &format!("/romfs/jsbsim/{path}"))?;
        let listing = parse_listing(&checked(session, &format!("ls -l {target}"))?)?;
        let [info] = listing.as_slice() else { return Err(format!("无法读取模型资源 {path}")); };
        if info.directory || info.size > limit as u64 { return Err(format!("模型资源过大或不是文件 {path}")); }
        let mut bytes = Vec::new();
        while bytes.len() < info.size as usize {
            control.check()?;
            let count = (info.size as usize - bytes.len()).min(READ_CHUNK);
            let output = checked(session, &format!("hexdump {target} skip={} count={count}", bytes.len()))?;
            bytes.extend(parse_hex(&output, count)?);
        }
        Ok(bytes)
    })
}

fn read_into(session: &mut FileSession<'_, '_>, path: &str, writer: &mut impl Write, limit: u64) -> Result<(u64, u32), String> {
    let info = stat_in(session, path)?;
    if info.directory { return Err("请选择普通文件".into()); }
    if info.size > limit { return Err(format!("文件大小超过读取限制 ({limit} bytes)")); }
    let mut offset = 0u64;
    let mut checksum = u32::MAX;
    let target = set_file_path(session, 'A', path, false)?;
    while offset < info.size {
        let count = (info.size - offset).min(READ_CHUNK as u64) as usize;
        let output = checked(session, &format!("hexdump {target} skip={offset} count={count}"))?;
        let bytes = parse_hex(&output, count)?;
        writer.write_all(&bytes).map_err(|error| error.to_string())?;
        checksum = crc32_fold(checksum, &bytes);
        offset += bytes.len() as u64;
    }
    if stat_in(session, path)?.size != info.size { return Err("设备上的文件在读取期间发生变化".into()); }
    Ok((offset, !checksum))
}

pub fn read_limited(path: &str, limit: usize) -> Result<Vec<u8>, String> {
    absolute(path, false)?;
    with_session(|session| {
        ensure_mounted(session, path)?;
        let mut bytes = Vec::new();
        read_into(session, path, &mut bytes, limit as u64)?;
        Ok(bytes)
    })
}

pub fn download_to_fingerprint(path: &str, target: &Path) -> Result<(u64, u32), String> {
    absolute(path, false)?;
    with_session(|session| {
        ensure_mounted(session, path)?;
        let mut file = std::fs::File::create(target).map_err(|error| error.to_string())?;
        let result = read_into(session, path, &mut file, u64::MAX)?;
        file.sync_all().map_err(|error| error.to_string())?;
        Ok(result)
    })
}

pub fn fingerprint(path: &str) -> Result<(u64, u32), String> {
    absolute(path, false)?;
    with_session(|session| { ensure_mounted(session, path)?; read_into(session, path, &mut std::io::sink(), u64::MAX) })
}

fn temporary(session: &mut FileSession<'_, '_>, parent: &str) -> Result<String, String> {
    let entries = list_in(session, parent)?;
    for _ in 0..16 {
        let id = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        let name = format!(".netpart{:x}{id:x}", std::process::id());
        let path = format!("{parent}/{name}");
        absolute(&path, false)?;
        if !entries.iter().any(|entry| entry.name == name) { return Ok(path); }
    }
    Err("无法分配网络传输临时文件".into())
}

fn printf_arguments(bytes: &[u8], budget: usize) -> (String, usize) {
    let mut used = 0;
    let mut arguments = Vec::new();
    while used < bytes.len() && arguments.len() < 4 {
        let tail = &bytes[used..];
        // NSH scans redirection before removing quotes. Encode shell syntax
        // even inside a quoted printf argument (notably XML '<' and '>').
        let printable = tail.iter().take(24).take_while(|&&byte| (32..=126).contains(&byte) &&
            !matches!(byte, b'\'' | b'\\' | b'"' | b'<' | b'>' | b'$' | b'`' | b'#' | b';' | b'|' | b'&')).count();
        let (argument, count) = if printable > 0 {
            (format!("'{}'", std::str::from_utf8(&tail[..printable]).unwrap()), printable)
        } else {
            // NuttX printf emits a little-endian 1, 2, or 4 byte value for
            // each \x argument; it does not implement POSIX printf escapes.
            let count = if tail.len() >= 4 { 4 } else if tail.len() >= 2 { 2 } else { 1 };
            let hex = tail[..count].iter().rev().map(|byte| format!("{byte:02x}")).collect::<String>();
            (format!("'\\x{hex}'"), count)
        };
        if arguments.iter().map(String::len).sum::<usize>() + arguments.len() + argument.len() > budget { break; }
        arguments.push(argument);
        used += count;
    }
    (arguments.join(" "), used)
}

fn upload_in(session: &mut FileSession<'_, '_>, path: &str, reader: &mut impl Read) -> Result<u64, String> {
    let (parent, name) = path.rsplit_once('/').ok_or("invalid file path")?;
    if list_in(session, parent)?.iter().any(|entry| entry.name == name && entry.directory) {
        return Err("目标已有同名目录".into());
    }
    let staging = temporary(session, parent)?;
    let parent_arg = set_file_path(session, 'A', parent, true)?;
    checked(session, &format!("cd {parent_arg}"))?;
    let quoted = quote(staging.rsplit('/').next().unwrap());
    let result = (|| {
        checked(session, &format!("printf '' > {quoted}"))?;
        let mut checksum = u32::MAX;
        let mut size = 0u64;
        let mut buffer = [0u8; 576];
        loop {
            let count = reader.read(&mut buffer).map_err(|error| error.to_string())?;
            if count == 0 { break; }
            checksum = crc32_fold(checksum, &buffer[..count]);
            size += count as u64;
            let mut offset = 0;
            while offset < count {
                let (arguments, used) = printf_arguments(&buffer[offset..count], MAX_COMMAND_BYTES - "printf  >> ".len() - quoted.len());
                if used == 0 { return Err("网络文件命令无法容纳数据".into()); }
                checked(session, &format!("printf {arguments} >> {quoted}"))?;
                offset += used;
            }
        }
        let actual = read_into(session, &staging, &mut std::io::sink(), size)?;
        if actual != (size, !checksum) { return Err("网络上传读回校验失败，未替换目标文件".into()); }
        let destination = set_file_path(session, 'B', path, false)?;
        // Some board filesystems refuse rename over an existing name. Keep
        // the old file until the verified staging file has been committed.
        let existing = list_in(session, parent)?.into_iter().find(|entry| entry.name == name);
        if existing.as_ref().is_some_and(|entry| entry.directory) {
            return Err("目标已有同名目录".into());
        }
        let backup = if existing.is_some() {
            let backup = temporary(session, parent)?;
            let backup_name = quote(backup.rsplit('/').next().unwrap());
            checked(session, &format!("mv {destination} {backup_name}"))?;
            Some(backup_name)
        } else { None };
        if let Err(error) = checked(session, &format!("mv {quoted} {destination}")) {
            if let Some(backup) = &backup {
                if let Err(restore) = checked(session, &format!("mv {backup} {destination}")) {
                    return Err(format!("{error}; 恢复失败: {restore}; 原文件保留在 {parent}/{backup}"));
                }
            }
            return Err(error);
        }
        if let Some(backup) = backup { checked(session, &format!("rm {backup}"))?; }
        Ok(size)
    })();
    if result.is_err() { let _ = checked(session, &format!("rm {quoted}")); }
    result
}

pub fn write_all(path: &str, bytes: &[u8]) -> Result<(), String> {
    absolute(path, false)?;
    with_session(|session| {
        ensure_mounted(session, path)?;
        upload_in(session, path, &mut std::io::Cursor::new(bytes)).map(|_| ())
    })
}

/// Toolbox service settings use the same verified staging/rename path as file
/// management, pinned to the simulator that supplied the preflight snapshot.
pub(crate) fn write_router_config_at(host: std::net::Ipv4Addr, expected: &[u8], bytes: &[u8]) -> Result<(), String> {
    crate::romfs_network::with_host_session(host, |nsh| {
        let volumes = crate::storage_usage::parse(&nsh.command(crate::storage_usage::COMMAND)?)?;
        let mut session = FileSession { nsh, volumes };
        let path = "data/mavlink-router.conf";
        ensure_mounted(&mut session, path)?;
        let mut before = Vec::new();
        read_into(&mut session, path, &mut before, 4096)?;
        if before != expected { return Err("板端转发配置已变化，请刷新后重新编辑".into()); }
        upload_in(&mut session, path, &mut std::io::Cursor::new(bytes))?;
        let mut after = Vec::new();
        read_into(&mut session, path, &mut after, 4096)?;
        if after != bytes { return Err("转发配置最终回读不一致".into()); }
        Ok(())
    })
}

pub fn upload_from(path: &str, source: &Path) -> Result<u64, String> {
    absolute(path, false)?;
    let mut file = std::fs::File::open(source).map_err(|error| error.to_string())?;
    with_session(|session| { ensure_mounted(session, path)?; upload_in(session, path, &mut file) })
}

fn remove_in(session: &mut FileSession<'_, '_>, path: &str, recursive: bool) -> Result<(), String> {
    absolute(path, false)?;
    let info = stat_in(session, path)?;
    if info.directory && recursive {
        // Read the complete tree before deleting any entries.
        let mut pending = vec![path.to_string()];
        let mut directories = Vec::new();
        let mut files = Vec::new();
        while let Some(parent) = pending.pop() {
            for entry in list_in(session, &parent)? {
                let child = format!("{parent}/{}", entry.name);
                if entry.directory { pending.push(child); } else { files.push(child); }
            }
            directories.push(parent);
        }
        for file in files {
            let target = set_file_path(session, 'A', &file, false)?;
            checked(session, &format!("rm {target}"))?;
        }
        for directory in directories.into_iter().rev() {
            let target = set_file_path(session, 'A', &directory, false)?;
            checked(session, &format!("rmdir {target}"))?;
        }
    } else {
        let target = set_file_path(session, 'A', path, false)?;
        checked(session, &format!("{} {target}", if info.directory { "rmdir" } else { "rm" }))?;
    }
    Ok(())
}

pub fn delete(path: &str) -> Result<(), String> {
    absolute(path, false)?;
    with_session(|session| { ensure_mounted(session, path)?; remove_in(session, path, false) })
}

pub fn delete_directory_tree(path: &str) -> Result<(), String> {
    absolute(path, false)?;
    with_session(|session| { ensure_mounted(session, path)?; remove_in(session, path, true) })
}

pub fn mkdir(path: &str) -> Result<(), String> {
    absolute(path, false)?;
    with_session(|session| {
        ensure_mounted(session, path)?;
        let target = set_file_path(session, 'A', path, false)?;
        checked(session, &format!("mkdir {target}")).map(|_| ())
    })
}

fn copy_in(session: &mut FileSession<'_, '_>, source: &str, destination: &str) -> Result<(), String> {
    if stat_in(session, source)?.directory {
        let target = set_file_path(session, 'A', destination, false)?;
        checked(session, &format!("mkdir {target}"))?;
        for entry in list_in(session, source)? {
            copy_in(session, &format!("{source}/{}", entry.name), &format!("{destination}/{}", entry.name))?;
        }
    } else {
        let before = read_into(session, source, &mut std::io::sink(), u64::MAX)?;
        let from = set_file_path(session, 'A', source, false)?;
        let to = set_file_path(session, 'B', destination, false)?;
        checked(session, &format!("cp {from} {to}"))?;
        if read_into(session, destination, &mut std::io::sink(), u64::MAX)? != before ||
            read_into(session, source, &mut std::io::sink(), u64::MAX)? != before {
            return Err("拷贝读回校验失败，原文件已保留".into());
        }
    }
    Ok(())
}

pub fn transfer(source: &str, destination: &str, move_source: bool) -> Result<(), String> {
    let source_volume = managed_volume(source)?;
    let destination_volume = managed_volume(destination)?;
    if source == destination || destination.starts_with(&format!("{source}/")) { return Err("目标不能是源目录本身或其子目录".into()); }
    with_session(|session| {
        ensure_mounted(session, source)?;
        ensure_mounted(session, destination)?;
        let (parent, name) = destination.rsplit_once('/').unwrap();
        if list_in(session, parent)?.iter().any(|entry| entry.name == name) { return Err("目标位置已有同名文件或目录".into()); }
        if move_source && source_volume == destination_volume {
            let from = set_file_path(session, 'A', source, false)?;
            let to = set_file_path(session, 'B', destination, false)?;
            checked(session, &format!("mv {from} {to}"))?;
            return Ok(());
        }
        let staging = temporary(session, parent)?;
        let result = (|| {
            copy_in(session, source, &staging)?;
            let from = set_file_path(session, 'A', &staging, false)?;
            let to = set_file_path(session, 'B', destination, false)?;
            checked(session, &format!("mv {from} {to}"))?;
            Ok::<(), String>(())
        })();
        if let Err(error) = result {
            if let Err(cleanup) = remove_in(session, &staging, true) {
                return Err(format!("{error}; 临时文件清理失败: {cleanup}"));
            }
            return Err(error);
        }
        if move_source { remove_in(session, source, true).map_err(|error| format!("目标已拷贝，原位置清理失败: {error}"))?; }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unmounted_nvme_is_identified_without_claiming_capacity() {
        let blocks = "Size Blocks Used Available Mounted on\n8192 1887302 4806 1882496 /mnt/sdcard\n";
        let volumes = read_storage(|cmd| match cmd {
            crate::storage_usage::COMMAND => Ok(blocks.into()),
            "ls /dev" => Ok("/dev:\n mmcsd0\n nvme0n1\n nvme0n1p1\n nvme0n1p2\n".into()),
            _ => panic!("unexpected query {cmd}"),
        }).unwrap();
        let ssd = volumes.iter().find(|v| v.volume == "data").unwrap();
        assert_eq!(ssd.mount_path, "/mnt/home");
        assert_eq!(ssd.total_bytes, None);
        let sd = volumes.iter().find(|v| v.volume == "sd").unwrap();
        assert_eq!(sd.total_bytes, Some(15_460_777_984));
    }

    #[test]
    fn parses_nuttx_names_dates_and_root_pseudo_entry() {
        let entries = parse_listing("/data:\n -rw-rw-rw- 13 2026-09-19 07:35 a file.txt\n drw-rw-rw- 0 /\n drw-rw-rw- 0 folder/\n").unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].name, "a file.txt");
        assert_eq!(entries[0].size, 13);
        assert_eq!(entries[0].modified, Some(1789803300));
        assert!(entries[1].directory);
        assert!(parse_listing("nsh: ls: stat failed: 2").is_err());
    }

    #[test]
    fn plain_listing_keeps_readable_names_after_an_invalid_fat_name() {
        let output = b"/mnt/sdcard:\n S0\x84/\n .\n ..\n README.txt\n  folder with spaces/\n../escape\n";
        assert!(parse_names(output, "/mnt/sdcard", "sd").is_err());
        let output = b"/mnt/sdcard:\n S0\x84/\n .\n ..\n README.txt\n  folder with spaces/\n ../escape\n";
        let (names, skipped) = parse_names(output, "/mnt/sdcard", "sd").unwrap();
        assert_eq!(names, vec![("README.txt".into(), false), (" folder with spaces".into(), true)]);
        assert_eq!(skipped, 2);
        assert!(parse_names(b"nsh: ls: stat failed: 2\n", "/mnt/sdcard", "sd").is_err());
    }

    #[test]
    fn binary_hex_does_not_parse_the_ascii_column() {
        assert_eq!(parse_hex("/data/a at 00000000:\n0000: 61 62                                            ab\n", 2).unwrap(), b"ab");
        assert!(parse_hex("0000: 61 62                                            ab\n", 3).is_err());
    }

    #[test]
    fn confines_paths_and_quotes_shell_expansions() {
        for path in ["sd", "data", "data/../etc/x", "/data/a", "data/a\nb"] { assert!(absolute(path, false).is_err(), "{path}"); }
        assert_eq!(absolute("data/a b's;$x`y`", false).unwrap(), "/data/a b's;$x`y`");
        assert_eq!(quote("/data/a b's;$x`y`"), "\"/data/a b's;\\$x\\`y\\`\"");
    }

    #[test]
    fn printf_uses_nuttx_little_endian_words_and_bounded_arguments() {
        assert_eq!(printf_arguments(&[0, 1, 2, 3, 4, 5, 6], 64), ("'\\x03020100' '\\x0504' '\\x06'".into(), 7));
        let (arguments, used) = printf_arguments(b"<xml>$value `text` %s</xml>\n", 40);
        assert!(!arguments.contains(['<', '>', '$', '`']));
        assert!(used > 0);
    }

    #[test]
    fn upload_commands_leave_space_for_newline_and_nul() {
        let staging = "\".netpart2c1\"";
        let mut remaining = b" if itest.l *0x09100000 != 0x6b7d3d7c; then\n".as_slice();
        while !remaining.is_empty() {
            let budget = MAX_COMMAND_BYTES - "printf  >> ".len() - staging.len();
            let (arguments, used) = printf_arguments(remaining, budget);
            assert!(used > 0);
            assert!(format!("printf {arguments} >> {staging}").len() <= 78);
            remaining = &remaining[used..];
        }
    }
}
