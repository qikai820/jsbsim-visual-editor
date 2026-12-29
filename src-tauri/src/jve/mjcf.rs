//! The native model and the editor snapshot share one MJCF document.
//! Only two standard custom text fields belong to us. Never regenerate an
//! imported model through a reduced scene representation.
use super::*;
use quick_xml::{events::Event, Reader};
use std::io::Cursor;

const HEADER: &str = "jve.project";
const ARCHIVE: &str = "jve.archive";
const MAX_ZIP: u64 = MAX + 32 * 1024 * 1024;
const MAX_MODEL: u64 = 32 * 1024 * 1024;
pub(super) const MAX_FILE: u64 = MAX_ZIP.div_ceil(3) * 4 + MAX_MODEL + MAX_INDEX;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    version: u32,
    active: String,
    models: Vec<String>,
    native_sha256: String,
    archive_sha256: String,
}

pub(super) fn index(files: &Files) -> Result<(String, Vec<String>)> {
    let Some(Entry::Text(raw)) = files.get(INDEX) else {
        return Err("缺少工程索引".into());
    };
    #[derive(Deserialize)]
    struct Index {
        active: String,
        models: Vec<String>,
    }
    let Index { active, models } = serde_json::from_str(raw).map_err(err)?;
    if !models.contains(&active) || active.contains('/') {
        return Err("MJCF 当前机型无效".into());
    }
    check_name(&active)?;
    Ok((active, models))
}

#[derive(Default)]
struct Document {
    header: Option<Header>,
    archive: Option<Vec<u8>>,
    ranges: Vec<std::ops::Range<usize>>,
    closing: usize,
}

// Read both <text data="..."/> and the CDATA form emitted by MuJoCo.
// Borrow the large base64 attribute instead of allocating a second XML tree.
fn scan(xml: &str) -> Result<Document> {
    let mut doc = Document::default();
    let mut reader = Reader::from_str(xml);
    let mut depth = 0;
    let mut custom = false;
    loop {
        let start = reader.buffer_position() as usize;
        let event = reader.read_event().map_err(err)?;
        match &event {
            Event::Start(e) | Event::Empty(e) => {
                let empty = matches!(event, Event::Empty(_));
                let tag = e.name();
                if depth == 0 && (tag.as_ref() != b"mujoco" || empty || doc.closing != 0) {
                    return Err("工程需要 <mujoco> 根元素".into());
                }
                if depth == 1 {
                    custom = tag.as_ref() == b"custom" && !empty;
                }
                if depth == 2 && custom && tag.as_ref() == b"text" {
                    let mut name = None;
                    let mut attribute = None;
                    for attr in e.attributes() {
                        let attr = attr.map_err(err)?;
                        match attr.key.as_ref() {
                            b"name" => {
                                name = Some(
                                    attr.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                                        .map_err(err)?
                                        .into_owned(),
                                )
                            }
                            b"data" => attribute = Some(attr.value),
                            _ => {}
                        }
                    }
                    if let Some(field @ (HEADER | ARCHIVE)) = name.as_deref() {
                        let mut data = attribute
                            .as_deref()
                            .map(std::str::from_utf8)
                            .transpose()
                            .map_err(err)?;
                        if !empty {
                            let span = reader.read_to_end(tag).map_err(err)?;
                            let raw = xml[span.start as usize..span.end as usize].trim();
                            if !raw.is_empty() {
                                if data.is_some() {
                                    return Err("工程扩展内容重复".into());
                                }
                                data = Some(
                                    raw.strip_prefix("<![CDATA[")
                                        .and_then(|s| s.strip_suffix("]]>"))
                                        .ok_or("工程扩展需要 data 或 CDATA")?,
                                );
                            }
                        }
                        let data = data.ok_or("工程扩展缺少数据")?;
                        if field == HEADER {
                            if doc.header.is_some() || data.len() as u64 > MAX_INDEX {
                                return Err("重复或过大的 jve.project".into());
                            }
                            let header: Header = serde_json::from_str(data).map_err(err)?;
                            if header.version != 1 {
                                return Err("不支持的 MJCF 工程扩展版本".into());
                            }
                            doc.header = Some(header);
                        } else {
                            if doc.archive.is_some() || data.len() as u64 > MAX_ZIP.div_ceil(3) * 4
                            {
                                return Err("重复或过大的 jve.archive".into());
                            }
                            doc.archive = Some(STANDARD.decode(data).map_err(err)?);
                        }
                        doc.ranges.push(start..reader.buffer_position() as usize);
                        continue;
                    }
                }
                if !empty {
                    depth += 1;
                }
            }
            Event::End(_) => {
                depth -= 1;
                if depth == 0 {
                    doc.closing = start;
                }
            }
            Event::DocType(_) => return Err("MJCF 工程不允许 DTD".into()),
            Event::Eof => break,
            _ => {}
        }
    }
    if doc.closing == 0 || depth != 0 {
        return Err("MJCF 文档不完整".into());
    }
    Ok(doc)
}

pub(super) fn write(mut output: impl Write, files: &Files, native: &str) -> Result<()> {
    if native.len() as u64 > MAX_MODEL {
        return Err("MJCF 主模型超过 32 MiB".into());
    }
    crate::xml_diagnostics::validate(native, "MJCF")?;
    let doc = scan(native)?;
    if !doc.ranges.is_empty() {
        return Err("请使用不含 jve.project、jve.archive 的 MJCF 模型".into());
    }
    let (active, models) = index(files)?;
    let mut zip = Cursor::new(Vec::new());
    write_zip(&mut zip, files)?;
    let zip = zip.into_inner();
    if zip.len() as u64 > MAX_ZIP {
        return Err("工程资源超过容量限制".into());
    }
    let header = serde_json::to_string(&Header {
        version: 1,
        active,
        models,
        native_sha256: digest(native.as_bytes()),
        archive_sha256: digest(&zip),
    })
    .map_err(err)?
    .replace("]]>", "]]\\u003e");
    if header.len() as u64 > MAX_INDEX {
        return Err("工程索引过大".into());
    }
    let (before, after) = native.split_at(doc.closing);
    write!(output, "{before}<custom>\n    <text name=\"{HEADER}\"><![CDATA[{header}]]></text>\n    <text name=\"{ARCHIVE}\" data=\"").map_err(err)?;
    let mut encoder = base64::write::EncoderWriter::new(&mut output, &STANDARD);
    encoder.write_all(&zip).map_err(err)?;
    encoder.finish().map_err(err)?;
    drop(encoder);
    write!(output, "\"/>\n  </custom>{after}").map_err(err)
}

pub(super) fn read(file: impl Read) -> Result<Files> {
    Ok(read_native(file)?.0)
}

pub(super) fn read_native(file: impl Read) -> Result<(Files, String)> {
    let xml = String::from_utf8(bounded(file, MAX_FILE)?).map_err(err)?;
    let doc = scan(&xml)?;
    let head = doc
        .header
        .ok_or("不是 JVE 工程，请在工程管理器中添加标准 MJCF 模型")?;
    let bytes = doc.archive.ok_or("缺少 jve.archive")?;
    if bytes.len() as u64 > MAX_ZIP || digest(&bytes) != head.archive_sha256 {
        return Err("MJCF 工程资源校验失败".into());
    }
    let mut files = read_zip(Cursor::new(bytes))?;
    let (active, models) = index(&files)?;
    if active != head.active || models != head.models {
        return Err("MJCF 入口与工程目录不一致".into());
    }

    // Remove our own section, or just our two fields when a third-party
    // writer merged all custom sections. Keep comments and foreign fields.
    let [a, b] = &doc.ranges[..] else {
        return Err("工程扩展不完整".into());
    };
    let before = &xml[..a.start];
    let mid = &xml[a.end..b.start];
    let after = &xml[b.end..];
    let native = match (
        before.strip_suffix("<custom>\n    "),
        mid,
        after.strip_prefix("\n  </custom>"),
    ) {
        (Some(left), "\n    ", Some(right)) => [left, right].concat(),
        _ => [before, mid, after].concat(),
    };
    if native.len() as u64 > MAX_MODEL {
        return Err("MJCF 主模型超过 32 MiB".into());
    }
    crate::xml_diagnostics::validate(&native, "MJCF")?;
    // A native edit made outside JVE must survive the next editor save.
    if digest(native.as_bytes()) != head.native_sha256 {
        files.insert(
            format!("models/{active}/mjcf/model.xml"),
            Entry::Text(native.clone()),
        );
    }
    Ok((files, native))
}
