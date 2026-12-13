#![cfg(unix)]
#![allow(dead_code)]

#[allow(dead_code)] #[path = "../src/sim_backend.rs"] mod sim_backend;
#[path = "../src/model_read.rs"] mod model_read;
#[path = "../src/ftp_sync.rs"] mod ftp_sync;
#[path = "../src/romfs_network.rs"] mod romfs_network;
#[path = "../src/transport.rs"] mod transport;
#[path = "../src/network_discovery.rs"] mod network_discovery;
#[path = "../src/usb_file.rs"] mod usb_file;

// An isolated curl/storage fixture verifies the complete replacement protocol.
// No physical simulator is contacted or modified.
#[test]
fn collision_assets_report_progress_and_verify_before_and_after_commit() {
    use sha2::{Digest, Sha256};
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::os::unix::fs::PermissionsExt;
    use std::time::{Duration, Instant};

    let directory = std::env::temp_dir().join(format!("scene-upload-test-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    let keys = ["PATH", "NUTTX_FTP_URL", "ASSET_TEST_DIR", "ASSET_TEST_FAILURE", "NSH_TELNET_PORT"];
    struct Cleanup { path: std::path::PathBuf, vars: Vec<(&'static str, Option<std::ffi::OsString>)> }
    impl Drop for Cleanup {
        fn drop(&mut self) {
            for (key, value) in &self.vars {
                if let Some(value) = value { std::env::set_var(key, value); }
                else { std::env::remove_var(key); }
            }
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
    let _cleanup = Cleanup { path: directory.clone(), vars: keys.iter().map(|&key| (key, std::env::var_os(key))).collect() };
    let curl = directory.join("curl");
    std::fs::write(&curl, r#"#!/usr/bin/env python3
import os, pathlib, shutil, sys, urllib.parse
args = sys.argv[1:]
url = urllib.parse.urlsplit(args[-1])
if url.netloc != '127.0.0.1':
    # Other tests in this binary use real curl with a loopback port.
    curl = shutil.which('curl', path=os.environ['PATH'].split(os.pathsep, 1)[1])
    os.execv(curl, [curl, *args])
root = pathlib.Path(os.environ['ASSET_TEST_DIR'])
failure = os.environ.get('ASSET_TEST_FAILURE', '')
def local(path):
    path = root / path.lstrip('/')
    path.parent.mkdir(parents=True, exist_ok=True)
    return path
if '--list-only' in args:
    for path in local(url.path).iterdir():
        print(path.name)
elif '--upload-file' in args:
    content = sys.stdin.buffer.read()
    path = local(url.path)
    path.write_bytes(content)
    if failure == 'upload':
        path.write_bytes(content[:10])
        print('fixture: upload interrupted', file=sys.stderr)
        sys.exit(28)
elif '-Q' in args:
    source = None
    for i, arg in enumerate(args):
        if arg != '-Q': continue
        command, path = args[i+1].split(' ', 1)
        if command == 'RNFR':
            source = local(path)
            if not source.exists(): sys.exit(21)
        elif command == 'RNTO':
            destination = local(path)
            if destination.exists(): sys.exit(21)
            source.rename(destination)
        elif command == 'DELE': local(path).unlink()
else:
    assert failure != 'no_readback', 'unexpected FTP readback'
    path = local(url.path)
    assert '--speed-time' in args and '--max-time' in args
    assert int(args[args.index('--max-time')+1]) >= 16
    content = path.read_bytes()
    if (failure == 'temporary' and path.name.endswith('.upload')) or (failure == 'remote' and path.name == 'scene.collision'):
        content = b'corrupted readback'
    sys.stdout.buffer.write(content)
"#).unwrap();
    std::fs::set_permissions(&curl, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::env::set_var("PATH", format!("{}:{}", directory.display(), std::env::var("PATH").unwrap()));
    std::env::set_var("NUTTX_FTP_URL", "ftp://127.0.0.1");
    std::env::set_var("ASSET_TEST_DIR", &directory);
    std::env::remove_var("ASSET_TEST_FAILURE");
    transport::set_mode("network").unwrap();

    let target = directory.join("jsbsim/aircraft/voliro_t/scene.collision");
    std::fs::create_dir_all(target.parent().unwrap()).unwrap();
    std::fs::write(&target, b"previous map").unwrap();
    let content = vec![b'x'; 64 * 1024];
    let started = Instant::now();
    let mut events = Vec::new();
    ftp_sync::upload_model_asset_with_progress("voliro_t", "scene.collision", &content, None, |event| events.push(event)).unwrap();
    assert!(started.elapsed() < Duration::from_secs(4), "large assets still use small-XML pacing: {:?}", started.elapsed());
    assert_eq!(std::fs::read(&target).unwrap(), content);
    let stages = events.iter().map(|e| e.stage).fold(Vec::new(), |mut stages, stage| {
        if stages.last() != Some(&stage) { stages.push(stage); } stages
    });
    assert_eq!(stages, ["waiting", "upload", "verify_temporary", "commit", "verify"]);
    assert!(events.iter().all(|e| e.total == content.len() as u64 && e.transferred <= e.total));
    assert!(events.iter().any(|e| e.stage == "upload" && e.transferred > 0 && e.transferred < e.total));
    assert_eq!(events.last().unwrap().transferred, content.len() as u64);

    for failure in ["upload", "temporary", "remote"] {
        std::fs::write(&target, b"previous map").unwrap();
        std::env::set_var("ASSET_TEST_FAILURE", failure);
        let mut events = Vec::new();
        let error = ftp_sync::upload_model_asset_with_progress("voliro_t", "scene.collision", &content, None, |event| events.push(event)).unwrap_err();
        if failure == "remote" {
            assert!(error.contains("differs on SD card"));
            assert!(!events.iter().any(|e| e.stage == "verify" && e.transferred == e.total));
        } else {
            assert_eq!(std::fs::read(&target).unwrap(), b"previous map", "failed temporary upload/readback replaced the old map");
            assert!(!events.iter().any(|e| e.stage == "commit"));
        }
    }

    // The mock hashes the same files that the FTP fixture uploads and renames.
    for failure in ["legacy", "none", "temporary", "remote"] {
        std::fs::write(&target, b"previous map").unwrap();
        std::env::set_var("ASSET_TEST_FAILURE", if failure == "legacy" { "" } else { "no_readback" });
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        std::env::set_var("NSH_TELNET_PORT", listener.local_addr().unwrap().port().to_string());
        let directory = target.parent().unwrap().to_owned();
        let board = std::thread::spawn(move || {
            let files = if matches!(failure, "legacy" | "temporary") {
                vec!["scene.collision.upload"]
            } else {
                vec!["scene.collision.upload", "scene.collision"]
            };
            for file in files {
                let (socket, _) = listener.accept().unwrap();
                socket.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut reader = BufReader::new(socket);
                let expect_line = |reader: &mut BufReader<_>, expected: &str| {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    assert_eq!(line.trim_end(), expected);
                };
                reader.get_mut().write_all(b"nsh> \x1b[K").unwrap();
                expect_line(&mut reader, "jsbsim --hil-capabilities");
                if failure == "legacy" {
                    reader.get_mut().write_all(b"HIL_CAPABILITIES build=old\n\rnsh> ").unwrap();
                } else {
                    reader.get_mut().write_all(b"HIL_CAPABILITIES scene_hash=1\n\rnsh> ").unwrap();
                    expect_line(&mut reader, "jsbsim --scene-hash");
                    reader.get_mut().write_all(b"SCENE_HASH_READY 1\n\r").unwrap();
                    expect_line(&mut reader, "voliro_t");
                    expect_line(&mut reader, file);
                    let bytes = std::fs::read(directory.join(file)).unwrap();
                    let corrupt = (failure == "temporary" && file.ends_with(".upload"))
                        || (failure == "remote" && file == "scene.collision");
                    let hash = Sha256::digest(if corrupt { b"corrupted".as_slice() } else { &bytes });
                    write!(reader.get_mut(), "SCENE_HASH 1 S{hash:x}\n\rnsh> ").unwrap();
                }
                expect_line(&mut reader, "exit");
            }
        });
        let mut stages = Vec::new();
        let outcome = ftp_sync::upload_model_asset_with_progress(
            "voliro_t", "scene.collision", &content, Some(&|_| true), |event| {
                if stages.last() != Some(&event.stage) { stages.push(event.stage); }
            },
        );
        if matches!(failure, "temporary" | "remote") {
            assert!(outcome.unwrap_err().contains("SHA-256 不匹配"));
        } else {
            outcome.unwrap();
        }
        board.join().unwrap();
        assert!(stages.contains(&"upload_stopped"));
        assert_eq!(stages.contains(&"verify_temporary"), failure == "legacy");
        assert_eq!(stages.contains(&"verify"), failure == "legacy");
        assert_eq!(stages.contains(&"commit"), failure != "temporary");
        assert_eq!(stages.contains(&"verify_hash"), matches!(failure, "none" | "remote"));
        if failure == "temporary" {
            assert_eq!(std::fs::read(&target).unwrap(), b"previous map");
        } else {
            assert_eq!(std::fs::read(&target).unwrap(), content);
        }
    }

    std::env::remove_var("ASSET_TEST_FAILURE");
    let selection = directory.join("jsbsim/scenes/selected/MorphQuad.ref");
    let backup = selection.with_file_name("MorphQuad.ref.bak");
    let references = [b"JSBSCENEREF1\n".as_slice(),
        b"JSBSCENEREF1 warehouse 0123456789abcdef01234567 123\n",
        b"JSBSCENEREF1 airfield 0123456789abcdef01234567 456\n"];
    for (index, reference) in references.iter().enumerate() {
        ftp_sync::upload_scene_library_file("scenes/selected", "MorphQuad.ref", reference, &|_| true, |_| {}).unwrap();
        assert_eq!(std::fs::read(&selection).unwrap(), *reference);
        if index > 0 {
            assert_eq!(std::fs::read(&backup).unwrap(), references[index - 1]);
        }
    }
}
