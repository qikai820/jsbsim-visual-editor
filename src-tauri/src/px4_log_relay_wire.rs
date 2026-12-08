use serde::Serialize;
use std::{
    collections::BTreeMap,
    io::{ErrorKind, Read},
    time::{Duration, Instant},
};

pub(super) fn start_commands(request: &str) -> Result<(String, &'static str), String> {
    // The board's NSH has an 80-byte line buffer. Its 72-character request
    // fits in a short assignment and expands after the launch line is read.
    if request.len() != 72 || !request.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("任务机日志缓存启动参数无效".into());
    }
    Ok((format!("set L {request}"), "jsbsim router log $L"))
}

#[derive(Clone, Copy, Default, Serialize)]
pub struct Progress {
    pub(super) staged: u32,
    pub(super) saved: u32,
    pub(super) copying: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbLogList {
    pub system: u8,
    pub component: u8,
    pub hardware_uid: String,
    pub logs: Vec<LogEntry>,
}

#[derive(Serialize)]
pub struct LogEntry {
    id: u16,
    time: u32,
    size: u32,
}

fn read_exact(
    reader: &mut impl Read,
    mut remaining: &mut [u8],
    check: &impl Fn() -> Result<(), String>,
) -> Result<(), String> {
    let mut last = Instant::now();
    while !remaining.is_empty() {
        check()?;
        match reader.read(remaining) {
            Ok(0) => return Err("任务机日志连接提前关闭".into()),
            Ok(n) => {
                remaining = &mut remaining[n..];
                last = Instant::now();
            }
            Err(error)
                if matches!(
                    error.kind(),
                    ErrorKind::TimedOut | ErrorKind::WouldBlock | ErrorKind::Interrupted
                ) =>
            {
                if last.elapsed() >= Duration::from_secs(20) {
                    return Err("等待任务机日志数据超时".into());
                }
            }
            Err(error) => return Err(format!("读取任务机日志失败：{error}")),
        }
    }
    Ok(())
}

fn record(
    reader: &mut impl Read,
    check: &impl Fn() -> Result<(), String>,
) -> Result<(u8, u32), String> {
    let mut header = [0; 5];
    read_exact(reader, &mut header, check)?;
    let value = u32::from_le_bytes(header[1..].try_into().unwrap());
    if header[0] == b'E' && (1..=256).contains(&value) {
        let mut error = vec![0; value as usize];
        read_exact(reader, &mut error, check)?;
        return Err(format!(
            "任务机日志操作失败：{}",
            String::from_utf8_lossy(&error)
        ));
    }
    Ok((header[0], value))
}

pub(super) fn read_usb_list(
    reader: &mut impl Read,
    check: impl Fn() -> Result<(), String>,
) -> Result<UsbLogList, String> {
    let mut kind = [0];
    read_exact(reader, &mut kind, &check)?;
    if kind[0] != b'I' {
        record(&mut kind.as_slice().chain(reader), &check)?;
        return Err("USB 日志列表缺少飞控标识".into());
    }
    let mut identity = [0; 10];
    read_exact(reader, &mut identity, &check)?;
    let [system, component, ..] = identity;
    let uid = u64::from_le_bytes(identity[2..].try_into().unwrap());
    if system == 0 || component != 1 || uid == 0 {
        return Err("USB 日志列表飞控标识无效".into());
    }
    let mut logs = BTreeMap::new();
    loop {
        match record(reader, &check)? {
            (b'L', id) if id < u16::MAX.into() && logs.len() < 10000 => {
                let (b'T', time) = record(reader, &check)? else {
                    break;
                };
                let (b'Z', size) = record(reader, &check)? else {
                    break;
                };
                let id = id as u16;
                if logs.insert(id, LogEntry { id, time, size }).is_some() {
                    break;
                }
            }
            (b'D', count) if count as usize == logs.len() => {
                check()?;
                return Ok(UsbLogList {
                    system,
                    component,
                    hardware_uid: format!("{uid:x}"),
                    logs: logs.into_values().rev().collect(),
                });
            }
            _ => break,
        }
    }
    Err("USB 日志列表格式或数量不匹配".into())
}

pub(super) fn receive(
    reader: &mut impl Read,
    expected: u32,
    check: impl Fn() -> Result<(), String>,
    write: impl Fn(u32, &[u8]) -> Result<(), String>,
    report: impl Fn(Progress),
) -> Result<(), String> {
    let mut progress = Progress::default();
    let streaming = loop {
        match record(reader, &check)? {
            (b'P', value) if (progress.staged..=expected).contains(&value) => {
                progress.staged = value;
                report(progress);
            }
            (b'D', value) if value == expected && progress.staged == expected => break false,
            (b'S', value) if value == expected && progress.staged == 0 => break true,
            _ => return Err("任务机日志响应格式或文件大小不匹配".into()),
        }
    };
    progress.copying = true;
    report(progress);
    let mut buffer = vec![0; 65536];
    while progress.saved < expected {
        let count = ((expected - progress.saved) as usize).min(buffer.len());
        read_exact(reader, &mut buffer[..count], &check)?;
        write(progress.saved, &buffer[..count])?;
        progress.saved += count as u32;
        report(progress);
    }
    if streaming && record(reader, &check)? != (b'D', expected) {
        return Err("USB 日志完整性确认失败".into());
    }
    check()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn cache_start_preserves_the_full_request_within_the_board_line_buffer() {
        let request = "0123456789abcdef".repeat(4) + "01234567";
        let (assignment, launch) = start_commands(&request).unwrap();
        for command in [assignment.as_str(), launch] {
            assert!(command.len() + 2 <= 80, "line must include LF and NUL");
        }
        let value = assignment.strip_prefix("set L ").unwrap();
        assert_eq!(
            launch.replace("$L", value),
            format!("jsbsim router log {request}")
        );
        assert!(start_commands(&request[..71]).is_err());
        assert!(start_commands(&format!("x{}", &request[1..])).is_err());
    }

    fn record(bytes: &mut Vec<u8>, kind: u8, value: u32) {
        bytes.push(kind);
        bytes.extend(value.to_le_bytes());
    }

    #[test]
    fn usb_stream_requires_confirmation_after_the_last_byte() {
        let mut stream = Vec::new();
        record(&mut stream, b'S', 4);
        stream.extend(b"ulog");
        assert!(receive(&mut stream.as_slice(), 4, || Ok(()), |_, _| Ok(()), |_| {}).is_err());
        record(&mut stream, b'D', 4);
        receive(
            &mut stream.as_slice(),
            4,
            || Ok(()),
            |offset, data| {
                assert_eq!((offset, data), (0, b"ulog".as_slice()));
                Ok(())
            },
            |_| {},
        )
        .unwrap();
    }

    #[test]
    fn usb_list_carries_the_usb_flight_controller_identity() {
        let mut stream = vec![b'I', 7, 1];
        stream.extend(0xabcd_u64.to_le_bytes());
        for (kind, value) in [(b'L', 6), (b'T', 1720000000), (b'Z', 24000), (b'D', 1)] {
            record(&mut stream, kind, value);
        }
        let list = read_usb_list(&mut stream.as_slice(), || Ok(())).unwrap();
        assert_eq!(
            (list.system, list.component, list.hardware_uid.as_str()),
            (7, 1, "abcd")
        );
        assert_eq!(list.logs.len(), 1);
        assert_eq!((list.logs[0].id, list.logs[0].size), (6, 24000));
        assert!(read_usb_list(&mut &stream[..stream.len() - 1], || Ok(())).is_err());
    }

    #[test]
    fn stages_then_copies_exact_binary_bytes() {
        let content: Vec<u8> = (0..70001).map(|i| (i % 251) as u8).collect();
        let expected = content.len() as u32;
        let mut stream = Vec::new();
        record(&mut stream, b'P', 500);
        record(&mut stream, b'P', expected);
        record(&mut stream, b'D', expected);
        stream.extend(&content);
        let output = RefCell::new(Vec::new());
        let progress = RefCell::new(Vec::new());
        receive(
            &mut stream.as_slice(),
            expected,
            || Ok(()),
            |offset, bytes| {
                let mut output = output.borrow_mut();
                assert_eq!(offset as usize, output.len());
                output.extend_from_slice(bytes);
                Ok(())
            },
            |value| progress.borrow_mut().push(value),
        )
        .unwrap();
        assert_eq!(output.into_inner(), content);
        let progress = progress.into_inner();
        assert_eq!(progress[1].staged, expected);
        assert!(!progress[1].copying);
        assert!(progress[2].copying);
        assert_eq!(progress.last().unwrap().saved, expected);
    }

    #[test]
    fn rejects_early_copy_wrong_length_and_truncated_body() {
        for (staged, announced, actual) in [(12, 16, 16), (16, 17, 16), (16, 16, 15)] {
            let mut stream = Vec::new();
            record(&mut stream, b'P', staged);
            record(&mut stream, b'D', announced);
            stream.extend(vec![0; actual]);
            assert!(receive(
                &mut stream.as_slice(),
                16,
                || Ok(()),
                |_, _| panic!("incomplete file reached the writer"),
                |_| {},
            )
            .is_err());
        }
    }
}
