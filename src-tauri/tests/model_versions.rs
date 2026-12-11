#![allow(dead_code)]

#[path = "../src/disabled_xml.rs"]
mod disabled_xml;
#[path = "../src/editor_model_cache.rs"]
mod editor_model_cache;
#[path = "../src/ftp_sync.rs"]
mod ftp_sync;
#[path = "../src/model_read.rs"]
mod model_read;
#[path = "../src/model_versions.rs"]
mod model_versions;
#[path = "../src/network_discovery.rs"]
mod network_discovery;
#[path = "../src/remote_model.rs"]
mod remote_model;
#[path = "../src/romfs_network.rs"]
mod romfs_network;
#[path = "../src/sim_backend.rs"]
mod sim_backend;
#[path = "../src/transport.rs"]
mod transport;
#[path = "../src/usb_file.rs"]
mod usb_file;
#[path = "../src/xml_diagnostics.rs"]
mod xml_diagnostics;

use std::fs;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Child, Command, Stdio};

struct Fixture(Child);
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn version_history_roundtrip_on_isolated_simulator() {
    let temp = tempfile::tempdir().unwrap();
    let library = temp.path().join("jsbsim");
    let main = "aircraft/Plane/Plane.xml";
    let shared = "systems/gain.xml";
    let config = "config/models/Plane.json";
    let put = |path: &str, value: &str| {
        let path = library.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, value).unwrap();
    };
    put(
        main,
        "<fdm_config name=\"Plane\"><system file=\"gain\"/></fdm_config>\r\n",
    );
    put("aircraft/Plane/init/reset00.xml", "<initialize/>");
    put(shared, "<system name=\"first\"/>\r\n");
    put("aircraft/Other/Other.xml", "<fdm_config/>");
    fs::create_dir_all(library.join("config/models")).unwrap();
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let services = [
        "../../jsbsim_realtime/boards/pc/x86_64/services",
        "resources/builtin-simulation/project/boards/pc/x86_64/services",
    ]
    .map(|s| manifest.join(s))
    .into_iter()
    .find(|p| p.join("protocols.py").exists())
    .expect("prepare the bundled PC simulation");
    let server = r#"
import sys,threading
sys.path.insert(0,sys.argv[1])
from files import Files
from protocols import FTP,FTPHandler,NSHHandler,Server
from pathlib import Path
class FaultableFiles(Files):
    def resolve(self,name,cwd='/',write=False):
        if write and name.endswith('gain.xml.upload') and (self.output/'fail-write').exists():
            raise OSError('simulated transfer failure')
        return super().resolve(name,cwd,write)
files=FaultableFiles(sys.argv[2],sys.argv[3])
ftp_command=FTP.command
def traced_command(self,line):
    verb,_,path=line.partition(' ')
    if verb == 'RETR':
        with (self.files.output/'ftp-reads').open('a') as trace:
            trace.write(self.files.normalize(path,self.cwd)+'\n')
    return ftp_command(self,line)
FTP.command=traced_command
servers=[Server(('127.0.0.1',0),handler) for handler in (FTPHandler,NSHHandler)]
for server in servers:
    server.files,server.user,server.password=files,'test','test'
    threading.Thread(target=server.serve_forever,daemon=True).start()
print(*(s.server_address[1] for s in servers),flush=True)
threading.Event().wait()
"#;
    let mut fixture = Fixture(
        Command::new("python3")
            .args(["-B", "-c", server])
            .arg(services)
            .arg(&library)
            .arg(temp.path().join("logs"))
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut ports = String::new();
    BufReader::new(fixture.0.stdout.take().unwrap())
        .read_line(&mut ports)
        .unwrap();
    let ports: Vec<_> = ports.split_whitespace().collect();
    std::env::set_var("NUTTX_FTP_URL", format!("ftp://127.0.0.1:{}", ports[0]));
    std::env::set_var("SIM_UDP_HOST", "127.0.0.1");
    std::env::set_var("NSH_TELNET_PORT", ports[1]);
    std::env::set_var("NUTTX_FTP_USER", "test");
    std::env::set_var("NUTTX_FTP_PASSWORD", "test");
    transport::set_mode("network").unwrap();

    use model_versions::{capture, list, preview, restore, Phase};
    let model = "Plane";
    let token = |id: &str| serde_json::to_value(preview(model, id).unwrap()).unwrap();
    assert!(list(model).unwrap().is_empty());

    // Existing timestamp-and-hash archives remain readable with their notes.
    use flate2::{write::GzEncoder, Compression};
    use sha2::{Digest, Sha256};
    use std::io::Write;
    let legacy_files = serde_json::json!({main: fs::read_to_string(library.join(main)).unwrap()});
    let digest = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&legacy_files).unwrap())
    );
    let legacy_id = format!("00000000001-{}-00000000", &digest[..8]);
    let legacy = serde_json::json!({"version":1,"model":model,"note":"原有说明","files":legacy_files,"digest":digest});
    let mut compressed = GzEncoder::new(Vec::new(), Compression::fast());
    compressed
        .write_all(&serde_json::to_vec(&legacy).unwrap())
        .unwrap();
    fs::create_dir_all(library.join("versions/Plane")).unwrap();
    fs::write(
        library.join(format!("versions/Plane/{legacy_id}.gz")),
        compressed.finish().unwrap(),
    )
    .unwrap();
    assert_eq!(list(model).unwrap()[0].number, None);
    assert_eq!(model_versions::note(model, &legacy_id).unwrap(), "原有说明");
    assert!(model_versions::catalog().unwrap().is_empty());

    let before = capture(model, vec![shared.into()], "".into(), Phase::Before).unwrap();
    assert_eq!(before.number, None);
    let first = capture(model, vec![], "标定前".into(), Phase::Manual).unwrap();
    assert_eq!(first.number, Some(1));
    assert_eq!(model_versions::models().unwrap(), vec![model]);
    assert_eq!(token(&first.id)["changes"].as_array().unwrap().len(), 0);
    assert_eq!(
        capture(model, vec![shared.into()], "保存前".into(), Phase::Before).unwrap(),
        first
    );
    put(shared, "<system name=\"second\"/>\n");
    put(config, "{\"version\":1}");
    let message = "更新悬停推力";
    let second = capture(model, vec![], message.into(), Phase::Saved).unwrap();
    assert_eq!(second.number, Some(2));
    assert_eq!(model_versions::note(model, &second.id).unwrap(), message);
    assert_eq!(
        capture(model, vec![], message.into(), Phase::Saved).unwrap(),
        second
    );
    assert_eq!(model_versions::catalog().unwrap()[model], second);
    let old = token(&first.id);
    assert_eq!(old["note"], "标定前");
    assert_eq!(
        old["count"], 8,
        "the version includes initialization XML, the layout, and the parameter-set sidecar"
    );
    assert_eq!(old["changes"].as_array().unwrap().len(), 2);
    put(shared, "<system name=\"concurrent\"/>");
    assert!(restore(model, &first.id, old["token"].as_str().unwrap()).is_err());
    assert!(library.join(config).exists());
    let fresh = token(&first.id);
    let fault = temp.path().join("logs/fail-write");
    fs::write(&fault, b"").unwrap();
    let failure = restore(model, &first.id, fresh["token"].as_str().unwrap())
        .err()
        .unwrap();
    assert!(failure.contains("恢复前版本"), "{failure}");
    assert!(!library.join(config).exists());
    assert_eq!(
        fs::read(library.join(shared)).unwrap(),
        b"<system name=\"concurrent\"/>"
    );
    let backup = list(model).unwrap()[0].clone();
    assert_eq!(backup.number, None);
    assert_eq!(model_versions::catalog().unwrap()[model], second);
    fs::remove_file(fault).unwrap();
    // A new preview can undo the partial restore using the saved backup.
    let reverted = restore(
        model,
        &backup.id,
        token(&backup.id)["token"].as_str().unwrap(),
    )
    .unwrap();
    assert_eq!(reverted.count, 1);
    assert_eq!(reverted.revision.unwrap().number, Some(3));
    assert!(library.join(config).exists());
    let restored = restore(
        model,
        &first.id,
        token(&first.id)["token"].as_str().unwrap(),
    )
    .unwrap();
    assert_eq!(restored.count, 2);
    let restored = restored.revision.unwrap();
    assert_eq!(restored.number, Some(4));
    assert_eq!(
        model_versions::note(model, &restored.id).unwrap(),
        "恢复到 v1"
    );
    assert_eq!(model_versions::catalog().unwrap()[model], restored);
    assert_eq!(
        fs::read(library.join(shared)).unwrap(),
        b"<system name=\"first\"/>\r\n"
    );
    assert!(!library.join(config).exists());
    assert!(list(model).unwrap().contains(&backup));
    assert_eq!(
        restore(
            model,
            &second.id,
            token(&second.id)["token"].as_str().unwrap()
        )
        .unwrap()
        .count,
        2
    );
    assert_eq!(fs::read(library.join(config)).unwrap(), b"{\"version\":1}");
    let configured = model_versions::save_config(config, "{\"version\":2}", false, "调整运行配置")
        .unwrap()
        .unwrap();
    assert_eq!(configured.number, Some(6));
    assert_eq!(
        model_versions::note(model, &configured.id).unwrap(),
        "调整运行配置"
    );
    assert_eq!(fs::read(library.join(config)).unwrap(), b"{\"version\":2}");
    assert!(list(model).unwrap().len() >= 4);
    assert!(list("Other").unwrap().is_empty());
    assert_eq!(
        fs::read(library.join("aircraft/Other/Other.xml")).unwrap(),
        b"<fdm_config/>"
    );
    assert!(capture(
        model,
        vec!["aircraft/Other/Other.xml".into()],
        "".into(),
        Phase::Before
    )
    .is_err());
    assert!(list("../escape").is_err());
    let layout = ftp_sync::editor_layout_path(model);
    let content = r#"{"version":1,"model":"Plane","nodes":[],"edges":[]}"#;
    assert_eq!(ftp_sync::read_editor_layout(&layout).unwrap(), None);
    let layout_version = model_versions::save_editor_layout(model, vec![], content, None, "保存画布").unwrap();
    assert_eq!(ftp_sync::read_editor_layout(&layout).unwrap().as_deref(), Some(content));
    let changed = r#"{"version":1,"model":"Plane","nodes":[{"key":"node","position":{"x":1,"y":2}}],"edges":[]}"#;
    assert!(model_versions::save_editor_layout(model, vec![], changed, None, "过期的修改").is_err());
    assert_eq!(ftp_sync::read_editor_layout(&layout).unwrap().as_deref(), Some(content));
    assert_eq!(model_versions::save_editor_layout(model, vec![], content, None, "保存画布").unwrap(), layout_version);
    let older = token(&configured.id);
    assert_eq!(older["changes"].as_array().unwrap().len(), 1);
    assert_eq!(older["changes"][0]["path"], layout);
    restore(model, &configured.id, older["token"].as_str().unwrap()).unwrap();
    assert!(!library.join(&layout).exists());
    let desired = token(&layout_version.id);
    restore(model, &layout_version.id, desired["token"].as_str().unwrap()).unwrap();
    assert_eq!(fs::read_to_string(library.join(layout)).unwrap(), content);

    use model_versions::{read_parameter_sets, save_parameter_sets};
    let read_sets = |model| serde_json::to_value(read_parameter_sets(model).unwrap()).unwrap();
    let empty = read_sets(model);
    assert_eq!(empty["document"]["profiles"], serde_json::json!([]));
    let mut sets = serde_json::json!({
        "version": 1, "model": model, "defaultId": "hil", "profiles": [
            {"id": "hil", "name": "基础 HIL", "source": "file", "parameters": [{"name": "MPC_XY_VEL_MAX", "type": 9, "value": 8.0}]},
            {"id": "test", "name": "跟踪测试", "source": "controller", "parameters": [{"name": "MPC_XY_VEL_MAX", "type": 9, "value": 4.0}]}
        ]
    });
    let save_sets = |document: &serde_json::Value, state: &serde_json::Value| {
        save_parameter_sets(model, serde_json::from_value(document.clone()).unwrap(),
            state["token"].as_str().unwrap(), "维护 PX4 参数集")
    };
    let first_sets = serde_json::to_value(save_sets(&sets, &empty).unwrap()).unwrap();
    let original_times: Vec<_> = first_sets["document"]["profiles"].as_array().unwrap().iter()
        .map(|profile| profile["updatedAtMs"].as_u64().unwrap()).collect();
    assert!(original_times.iter().all(|time| *time > 0));
    for (profile, time) in sets["profiles"].as_array_mut().unwrap().iter_mut().zip(&original_times) {
        profile["updatedAtMs"] = (*time).into();
    }
    assert_eq!(read_sets(model)["document"], sets);
    assert_eq!(read_sets("Other")["document"]["profiles"], serde_json::json!([]));
    sets["defaultId"] = "test".into();
    sets["profiles"][1]["parameters"][0]["value"] = 5.0.into();
    assert!(save_sets(&sets, &empty).is_err(), "stale writers cannot overwrite the model");
    let second_sets = serde_json::to_value(save_sets(&sets, &first_sets).unwrap()).unwrap();
    let updated_at = second_sets["document"]["profiles"][1]["updatedAtMs"].as_u64().unwrap();
    assert!(updated_at > original_times[1]);
    sets["profiles"][1]["updatedAtMs"] = updated_at.into();
    assert_eq!(read_sets(model)["document"], sets);
    assert_eq!(second_sets["revision"]["number"].as_u64(), first_sets["revision"]["number"].as_u64().map(|n| n + 1));
    let saved_id = first_sets["revision"]["id"].as_str().unwrap();
    let diff = token(saved_id);
    assert_eq!(diff["changes"][0]["path"], "aircraft/Plane/px4.params.json");
    restore(model, saved_id, diff["token"].as_str().unwrap()).unwrap();
    assert_eq!(read_sets(model)["document"], first_sets["document"]);
    sets["profiles"][1]["id"] = "hil".into();
    assert!(save_sets(&sets, &read_sets(model)).is_err(), "duplicate candidate IDs are rejected");

    let archive = library.join(format!("versions/{model}/{}.gz", first.id));
    let bytes = fs::read(&archive).unwrap();
    fs::write(archive, &bytes[..bytes.len() / 2]).unwrap();
    assert!(preview(model, &first.id).is_err());

    // The new snapshot must still include files introduced outside the
    // editor, while a verified write need not be transferred again.
    let history_reads = temp.path().join("logs/ftp-reads");
    let source_reads = || {
        fs::read_to_string(&history_reads).unwrap_or_default().lines()
            .filter_map(|path| path.strip_prefix("/jsbsim/"))
            .filter(|path| !path.starts_with("versions/"))
            .map(str::to_owned).collect::<Vec<_>>()
    };
    let added = "aircraft/Plane/init/added.xml";
    put(added, "<initialize name=\"External\"/>");
    put(shared, "<system name=\"external change\"/>\n");
    fs::write(&history_reads, "").unwrap();
    let backup = model_versions::capture_checked(model, vec![shared.into()], String::new(),
        Phase::Before, temp.path(), Default::default()).unwrap();
    assert_eq!(source_reads(), vec![added, shared]);

    let saved = "<system name=\"saved via editor\"/>\n";
    ftp_sync::upload_file(shared, saved).unwrap();
    fs::write(&history_reads, "").unwrap();
    let current = model_versions::capture_checked(model, vec![shared.into()], "只保存一个参数".into(),
        Phase::Saved, temp.path(), [(shared.into(), saved.into())].into()).unwrap();
    assert!(current.number.is_some());
    assert!(source_reads().is_empty());
    assert_eq!(token(&current.id)["count"], token(&backup.id)["count"]);
    put(shared, "<system name=\"external overwrite\"/>\n");
    assert!(model_versions::capture_checked(model, vec![shared.into()], "已过期的回读".into(),
        Phase::Saved, temp.path(), [(shared.into(), saved.into())].into()).is_err());
    assert_eq!(list(model).unwrap()[0], current);
    let difference = token(&backup.id);
    assert_eq!(difference["changes"].as_array().unwrap().len(), 1);
    assert_eq!(difference["changes"][0]["path"], shared);
    restore(model, &backup.id, difference["token"].as_str().unwrap()).unwrap();
    assert_eq!(fs::read_to_string(library.join(shared)).unwrap(), "<system name=\"external change\"/>\n");
}

#[test]
fn only_changed_parameter_sets_receive_a_new_timestamp() {
    use ftp_sync::model_parameter_sets::Document;
    let original = serde_json::json!({
        "version":1, "model":"Plane", "defaultId":"legacy", "profiles":[
            {"id":"legacy","name":"Old","source":"file","parameters":[{"name":"TEST_P","value":1,"type":6}]},
            {"id":"tracked","name":"Tracked","source":"file","updatedAtMs":100,"parameters":[{"name":"TEST_P","value":1,"type":6}]}
        ]
    });
    let previous = Document::decode("Plane", &original.to_string()).unwrap();
    let mut incoming = original;
    incoming["defaultId"] = "tracked".into();
    incoming["profiles"][1]["updatedAtMs"] = 999.into();
    let mut document = Document::decode("Plane", &incoming.to_string()).unwrap();
    document.record_profile_changes(&previous, 200);
    let unchanged = serde_json::to_value(&document).unwrap();
    assert!(unchanged["profiles"][0].get("updatedAtMs").is_none());
    assert_eq!(unchanged["profiles"][1]["updatedAtMs"], 100);
    assert_eq!(unchanged["defaultId"], "tracked");
    incoming["profiles"][0]["parameters"][0]["value"] = 2.into();
    let mut document = Document::decode("Plane", &incoming.to_string()).unwrap();
    document.record_profile_changes(&previous, 200);
    let changed = serde_json::to_value(&document).unwrap();
    assert_eq!(changed["profiles"][0]["updatedAtMs"], 200);
    assert_eq!(changed["profiles"][1]["updatedAtMs"], 100);
}

#[test]
fn editor_layout_upload_validates_model_and_format_before_transfer() {
    let path = ftp_sync::editor_layout_path("Plane");
    let valid = r#"{"version":1,"model":"Plane","nodes":[],"edges":[]}"#;
    assert!(ftp_sync::validate_editor_layout(&path, valid).is_ok());
    assert!(ftp_sync::upload_config(&path, &valid.replace("Plane", "Other")).is_err());
    assert!(ftp_sync::validate_editor_layout("aircraft/Plane/../Other/editor.layout.json", valid).is_err());
    assert!(ftp_sync::validate_editor_layout(&path, &" ".repeat(2 * 1024 * 1024 + 1)).is_err());
}
