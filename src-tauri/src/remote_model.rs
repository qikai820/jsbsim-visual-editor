//! Fetch every XML referenced by a remote aircraft before building its graph.
//! A runnable JSBSim model can otherwise appear as a handful of system nodes.

use quick_xml::{
    events::{BytesStart, Event},
    Reader, XmlVersion,
};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};

pub struct RemoteXml {
    pub path: String,
    pub xml: String,
}

#[derive(Clone, Copy)]
enum ReferenceKind {
    Propulsion,
    Battery,
    System,
    Other,
}

struct Reference {
    name: String,
    kind: ReferenceKind,
    optional: bool,
}

fn push_reference(element: &BytesStart<'_>, output: &mut Vec<Reference>) -> Result<(), String> {
    let kind = match element.local_name().as_ref() {
        b"engine" | b"thruster" => ReferenceKind::Propulsion,
        b"battery" => ReferenceKind::Battery,
        b"system" => ReferenceKind::System,
        _ => ReferenceKind::Other,
    };
    for attr in element.attributes() {
        let attr = attr.map_err(|error| error.to_string())?;
        if attr.key.as_ref() != b"file" {
            continue;
        }
        let value = attr
            .normalized_value(XmlVersion::Implicit1_0)
            .map_err(|error| error.to_string())?;
        let file = value.trim();
        // JSBSim also uses file= for non-XML output paths.
        if !file.is_empty() && (!file.contains('.') || file.to_ascii_lowercase().ends_with(".xml"))
        {
            output.push(Reference {
                name: file.to_string(),
                kind,
                optional: false,
            });
        }
    }
    Ok(())
}

fn references(xml: &str, depth: usize) -> Result<Vec<Reference>, String> {
    if depth > 64 {
        return Err("已注释模块嵌套层数过多".into());
    }
    let mut reader = Reader::from_str(xml);
    let mut buffer = Vec::new();
    let mut output = Vec::new();
    loop {
        match reader.read_event_into(&mut buffer) {
            Ok(Event::Start(element) | Event::Empty(element)) => {
                push_reference(&element, &mut output)?;
            }
            Ok(Event::Comment(comment)) => {
                if let Some(payload) = crate::disabled_xml::decode_disabled_comment(
                    &String::from_utf8_lossy(&comment),
                )? {
                    let mut disabled = references(&payload, depth + 1)?;
                    for reference in &mut disabled {
                        reference.optional = true;
                    }
                    output.extend(disabled);
                }
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(error.to_string()),
            _ => {}
        }
        buffer.clear();
    }
    Ok(output)
}

/// A single NuttX HIL instance must share its actuator input socket with
/// sensor output.  When the XML sends sensors to a different destination port,
/// the desktop starts instance 01 with an explicit FC endpoint so the board's
/// existing instance profile keeps the output source on the input port.
pub fn separate_hil_sensor_endpoint(xml: &str) -> Result<Option<(String, u16)>, String> {
    let mut reader = Reader::from_str(xml);
    let mut buffer = Vec::new();
    let mut input_port = None;
    let mut sensor_endpoint = None;
    loop {
        match reader.read_event_into(&mut buffer) {
            Ok(Event::Start(element) | Event::Empty(element)) => {
                let is_input = element.name().as_ref() == b"input";
                let is_output = element.name().as_ref() == b"output";
                if !is_input && !is_output {
                    buffer.clear();
                    continue;
                }
                let mut kind = String::new();
                let mut host = String::new();
                let mut port = None;
                for attr in element.attributes() {
                    let attr = attr.map_err(|error| error.to_string())?;
                    let value = attr
                        .normalized_value(XmlVersion::Implicit1_0)
                        .map_err(|error| error.to_string())?;
                    match attr.key.as_ref() {
                        b"type" => kind = value.into_owned(),
                        b"host" => host = value.into_owned(),
                        b"port" => port = value.parse::<u16>().ok().filter(|port| *port != 0),
                        _ => {}
                    }
                }
                if is_input && kind == "HIL_ACTUATOR_CONTROLS" {
                    input_port = port;
                }
                if is_output && kind == "HIL_SENSOR" && !host.is_empty() {
                    sensor_endpoint = port.map(|port| (host, port));
                }
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(error.to_string()),
            _ => {}
        }
        buffer.clear();
    }
    Ok(sensor_endpoint.filter(|(_, port)| Some(*port) != input_port && input_port.is_some()))
}

fn candidates(model: &str, parent: &str, reference: &Reference) -> Result<Vec<String>, String> {
    let raw = reference.name.trim().replace('\\', "/");
    let parts: Vec<&str> = raw.split('/').collect();
    if parts.iter().any(|part| {
        part.is_empty()
            || *part == "."
            || *part == ".."
            || !part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
    }) {
        return Err(format!("无效的模型引用路径：{}", reference.name));
    }
    let name = if raw.to_ascii_lowercase().ends_with(".xml") {
        raw
    } else {
        format!("{raw}.xml")
    };
    let mut paths = Vec::new();
    let mut add = |path: String| {
        if !paths.contains(&path) {
            paths.push(path);
        }
    };
    if name.starts_with("aircraft/") || name.starts_with("systems/") || name.starts_with("engine/")
    {
        add(name);
    } else {
        // Match FGPropulsion before trying the legacy reference locations.
        if matches!(reference.kind, ReferenceKind::Battery) {
            add(format!("aircraft/{model}/{name}"));
        }
        if matches!(reference.kind, ReferenceKind::Propulsion | ReferenceKind::Battery) {
            for directory in ["Engines", "engines", "Engine", "engine"] {
                add(format!("aircraft/{model}/{directory}/{name}"));
            }
            add(format!("engine/{name}"));
        }
        let parent_dir = parent.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("");
        if matches!(reference.kind, ReferenceKind::System) {
            // FGFCS checks the aircraft root before the private system folder.
            add(format!("aircraft/{model}/{name}"));
            for directory in ["Systems", "systems"] {
                add(format!("aircraft/{model}/{directory}/{name}"));
            }
            add(format!("systems/{name}"));
        }
        if !parent_dir.is_empty() {
            add(format!("{parent_dir}/{name}"));
        }
        add(format!("aircraft/{model}/{name}"));
        add(format!("systems/{name}"));
        add(format!("engine/{name}"));
    }
    Ok(paths)
}

pub fn main_path(model: &str) -> Result<String, String> {
    if model.is_empty()
        || model == "."
        || model == ".."
        || !model
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
    {
        return Err("无效的模型目录名".into());
    }
    Ok(format!("aircraft/{model}/{model}.xml"))
}

pub(crate) fn section_candidates(model: &str, parent: &str, name: &str) -> Result<Vec<String>, String> {
    let reference = Reference { name: name.into(), kind: ReferenceKind::Other, optional: false };
    candidates(model, parent, &reference)
}

pub fn load<F>(model: &str, mut download: F) -> Result<(String, Vec<RemoteXml>), String>
where
    F: FnMut(&str) -> Result<String, String>,
{
    load_with_reader(model, &mut download)
}

pub(crate) trait SourceReader {
    fn prepare(&mut self, _paths: &[String]) -> Result<(), String> { Ok(()) }
    fn download(&mut self, path: &str) -> Result<String, String>;
}

impl<F: FnMut(&str) -> Result<String, String>> SourceReader for F {
    fn download(&mut self, path: &str) -> Result<String, String> { self(path) }
}

pub(crate) fn load_with_reader(model: &str, reader: &mut impl SourceReader) -> Result<(String, Vec<RemoteXml>), String> {
    let main_path = main_path(model)?;
    let main = reader.download(&main_path).map_err(|error| format!("无法读取 {main_path}: {error}"))?;
    let mut queue = VecDeque::from([(main_path.clone(), main.clone(), false)]);
    let mut seen = HashMap::from([(main_path, false)]);
    let mut resolved = HashMap::<Vec<String>, String>::new();
    let mut files: Vec<RemoteXml> = Vec::new();
    while let Some((parent, xml, parent_optional)) = queue.pop_front() {
        crate::xml_diagnostics::validate(&xml, &parent)?;
        'dependency: for reference in
            references(&xml, 0).map_err(|error| format!("{parent} XML 解析失败: {error}"))?
        {
            let optional = reference.optional || parent_optional;
            let paths = candidates(model, &parent, &reference)?;
            let already_read = |path: &str| {
                seen.get(path)
                    .is_some_and(|previous_optional| !*previous_optional || optional)
            };
            if resolved.get(&paths).is_some_and(|path| already_read(path)) {
                continue;
            }
            reader.prepare(&paths)?;
            let mut failures = Vec::new();
            let mut found = None;
            for path in &paths {
                if already_read(path) {
                    resolved.insert(paths.clone(), path.clone());
                    continue 'dependency;
                }
                match reader.download(path) {
                    Ok(content) => {
                        found = Some((path.clone(), content));
                        break;
                    }
                    Err(error) => failures.push(format!("{path}: {error}")),
                }
            }
            let Some((path, content)) = found else {
                if optional {
                    continue;
                }
                return Err(format!(
                    "模型 {model} 加载不完整：{parent} 引用 {}，但未能读取。{}",
                    reference.name,
                    failures.join("；")
                ));
            };
            if files.len() >= 128 {
                return Err(format!("模型 {model} 引用的 XML 文件超过 128 个"));
            }
            resolved.insert(paths, path.clone());
            seen.insert(path.clone(), optional);
            queue.push_back((path.clone(), content.clone(), optional));
            if !files.iter().any(|file| file.path == path) {
                files.push(RemoteXml { path, xml: content });
            }
        }
    }
    Ok((main, files))
}

fn reference_category(path: &str) -> &'static str {
    let mut parts = path.split('/');
    let folder = match parts.next() {
        Some("aircraft") => parts.nth(1),
        first => first,
    };
    if folder.is_some_and(|dir| {
        dir.eq_ignore_ascii_case("engine") || dir.eq_ignore_ascii_case("engines")
    }) {
        "engine"
    } else {
        "system"
    }
}

pub fn attach_sources(result: &mut Value, model: &str, main: &str, refs: &[RemoteXml]) {
    result["model"] = json!(model);
    result["sourceXml"] = json!(main);
    result["referenceFiles"] = json!(refs
        .iter()
        .map(|file| json!({ "name": file.path, "xml": file.xml }))
        .collect::<Vec<_>>());
    let main_path = format!("aircraft/{model}/{model}.xml");
    let mut xml_files = vec![json!({
        "id": format!("main:{main_path}"), "path": main_path, "category": "main",
        "originalXml": main, "currentXml": main, "dirty": false,
    })];
    for file in refs {
        let category = reference_category(&file.path);
        xml_files.push(json!({
            "id": format!("{category}:{}", file.path), "path": file.path,
            "category": category, "originalXml": file.xml, "currentXml": file.xml, "dirty": false,
        }));
    }
    result["xmlFiles"] = json!(xml_files);

    // The parser knows the basename in file="..."; the remote fetch knows
    // its actual directory. Keep edits pointed at the fetched source file.
    if let Some(nodes) = result["nodes"].as_array_mut() {
        for node in nodes {
            let Some(params) = node["data"]["params"].as_object_mut() else {
                continue;
            };
            let Some(source) = params.get("_source_file").and_then(Value::as_str) else {
                continue;
            };
            let source = source.trim_end_matches(".xml");
            let Some(file) = refs.iter().find(|file| {
                file.path
                    .rsplit('/')
                    .next()
                    .is_some_and(|name| name.trim_end_matches(".xml") == source)
            }) else {
                continue;
            };
            let category = reference_category(&file.path);
            params.insert("referencePath".into(), json!(file.path));
            params.insert("source".into(), json!({
                "fileId": format!("{category}:{}", file.path), "path": file.path, "category": category,
            }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_hil_sensor_port_that_needs_instance_socket_sharing() {
        let xml = r#"<fdm_config><input type="HIL_ACTUATOR_CONTROLS" port="14560"/>
            <output type="HIL_SENSOR" host="192.168.3.10" port="14561"/></fdm_config>"#;
        assert_eq!(
            separate_hil_sensor_endpoint(xml).unwrap(),
            Some(("192.168.3.10".into(), 14561))
        );
        assert_eq!(
            separate_hil_sensor_endpoint(&xml.replace("14561", "14560")).unwrap(),
            None
        );
    }

    #[test]
    fn loads_f450_sections_and_nested_engine_files() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../sdcard/jsbsim");
        let (main, refs) = load("F450", |path| {
            std::fs::read_to_string(root.join(path)).map_err(|error| error.to_string())
        })
        .unwrap();
        assert!(main.contains("<metrics file=\"Metrics.xml\""));
        for expected in [
            "Metrics.xml",
            "Mass.xml",
            "Gear.xml",
            "Propulsion.xml",
            "Aero.xml",
            "Effectors.xml",
            "FlightControl.xml",
        ] {
            assert!(
                refs.iter().any(|file| file.path.ends_with(expected)),
                "missing {expected}"
            );
        }
        assert!(refs.iter().any(|file| file.path == "engine/DJI_E305.xml"));
        assert!(refs.iter().any(|file| file.path == "engine/DJI_9450.xml"));
    }

    #[test]
    fn loads_ch47b_dependencies_from_their_aircraft_local_directories() {
        let main = "aircraft/ch47b/ch47b.xml";
        let drive = "aircraft/ch47b/Engines/ch47b_rotor_drive.xml";
        let forward = "aircraft/ch47b/Engines/ch47b_forward_rotor.xml";
        let aft = "aircraft/ch47b/Engines/ch47b_aft_rotor.xml";
        let mixing = "aircraft/ch47b/Systems/tandem_controls.xml";
        let available = HashMap::from([
            (
                main,
                r#"<fdm_config><propulsion>
                <engine file="ch47b_rotor_drive"><thruster file="ch47b_forward_rotor"/></engine>
                <engine file="ch47b_rotor_drive"><thruster file="ch47b_aft_rotor"/></engine>
            </propulsion><system file="tandem_controls"/></fdm_config>"#,
            ),
            (drive, "<electric_engine/>"),
            (forward, "<rotor/>"),
            (aft, "<rotor/>"),
            (mixing, "<system/>"),
            ("engine/ch47b_rotor_drive.xml", "<piston_engine/>"),
            ("systems/tandem_controls.xml", "<system name=\"shared\"/>"),
        ]);
        let mut downloaded = Vec::new();
        let (xml, refs) = load("ch47b", |path| {
            downloaded.push(path.to_owned());
            available
                .get(path)
                .map(|xml| (*xml).to_owned())
                .ok_or_else(|| "not found".into())
        })
        .unwrap();

        assert_eq!(
            downloaded,
            [main, drive, forward, aft, "aircraft/ch47b/tandem_controls.xml", mixing]
        );
        assert_eq!(refs.len(), 4);
        let mut result = json!({ "nodes": [] });
        attach_sources(&mut result, "ch47b", &xml, &refs);
        for (file, (path, category)) in result["xmlFiles"].as_array().unwrap().iter().zip([
            (main, "main"),
            (drive, "engine"),
            (forward, "engine"),
            (aft, "engine"),
            (mixing, "system"),
        ]) {
            assert_eq!(file["path"].as_str(), Some(path));
            assert_eq!(file["category"].as_str(), Some(category));
        }
    }

    #[test]
    fn resolves_same_basename_again_for_a_different_reference_kind() {
        let (_, refs) = load("Plane", |path| match path {
            "aircraft/Plane/Plane.xml" => Ok(
                r#"<fdm_config><system file="shared"/>
                <propulsion><engine file="shared"/></propulsion></fdm_config>"#.into(),
            ),
            "aircraft/Plane/shared.xml" => Ok("<system/>".into()),
            "aircraft/Plane/engines/shared.xml" => Ok("<electric_engine/>".into()),
            _ => Err("not found".into()),
        })
        .unwrap();
        assert_eq!(
            refs.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(),
            ["aircraft/Plane/shared.xml", "aircraft/Plane/engines/shared.xml"]
        );
    }

    #[test]
    fn reports_missing_reference_instead_of_partial_graph() {
        let error = load("F450", |path| match path {
            "aircraft/F450/F450.xml" => {
                Ok("<fdm_config><metrics file=\"Metrics.xml\"/></fdm_config>".into())
            }
            _ => Err("not found".into()),
        })
        .err()
        .unwrap();
        assert!(error.contains("Metrics.xml"));
    }

    #[test]
    fn attached_sources_keep_actual_aircraft_file_paths() {
        let mut graph =
            json!({ "nodes": [{ "data": { "params": { "_source_file": "Effectors.xml" } } }] });
        let refs = [RemoteXml {
            path: "aircraft/F450/Effectors.xml".into(),
            xml: "<system/>".into(),
        }];
        attach_sources(&mut graph, "F450", "<fdm_config/>", &refs);
        assert_eq!(
            graph["nodes"][0]["data"]["params"]["referencePath"],
            "aircraft/F450/Effectors.xml"
        );
        assert!(graph["xmlFiles"]
            .as_array()
            .unwrap()
            .iter()
            .any(|file| file["path"] == "aircraft/F450/Effectors.xml"));
    }
}
