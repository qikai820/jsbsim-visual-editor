"""End-to-end signed HTTP updates with tiny process fixtures. No real device access."""
import base64
import json
import os
import fcntl
from pathlib import Path
import shutil
import subprocess as sp
import tempfile
import threading
import unittest
from unittest.mock import patch
import zipfile

import release
import server

TOOL = Path(__file__).resolve().parent
CLI = TOOL / "release.py"


class Updates(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sp.run(["cargo", "build", "--release", "--locked", "--manifest-path", TOOL / "Cargo.toml"], check=True)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.key = self.home / "offline.pem"
        self.root = self.home / "client"
        self.repo = self.home / "repo"
        self.feed = self.repo / "stable.json"
        self.old, self.new = self.home / "old", self.home / "new"
        self.old.mkdir()
        main = self.old / release.ENTRY
        main.write_text('#!/bin/sh\necho old >> "$JVE_MANAGED_ROOT/started"\n')
        main.chmod(0o755)
        (self.old / "removed").write_text("first release")
        (self.old / "runtime").write_bytes(os.urandom(1100000))
        (self.old / "alias").symlink_to("runtime")
        shutil.copytree(self.old, self.new, symlinks=True)
        (self.new / "removed").unlink()
        (self.new / "alias").unlink()
        (self.new / "alias").symlink_to("other")
        with (self.new / "runtime").open("r+b") as file:
            file.write(b"second version")
        (self.new / "other").write_bytes((self.new / "runtime").read_bytes())
        self.candidate('touch "$JVE_UPDATE_READY"; exit 0', 'echo new >> "$JVE_MANAGED_ROOT/started"; touch "$JVE_UPDATE_READY"; sleep 0.2')
        sp.run(["python3", CLI, "keygen", self.key], check=True)
        self.origin = server.serve(self.repo, 0, token=b"a"*32)
        self.addCleanup(self.origin.server_close)
        self.addCleanup(self.origin.shutdown)
        threading.Thread(target=self.origin.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        sp.run(["python3", CLI, "install", "--api", f"http://127.0.0.1:{self.origin.server_port}",
                "--key", self.key, "--source", self.old, "--output", self.root,
                "--version", "1.0.0", "--build", "1"], check=True)
        (self.root / "access.token").write_text("a"*32)
        (self.root / "project.jve").write_text("user data")

    def candidate(self, probe, real):
        (self.new / release.ENTRY).write_text(
            '#!/bin/sh\nif test -n "$JVE_UPDATE_PROBE"; then ' + probe + '; fi\n' + real + '\n')

    def publish(self, number=2):
        return json.loads(sp.check_output(["python3", CLI, "publish", "--key", self.key, "--source", self.new,
            "--output", self.repo, "--version", "1.0." + str(number), "--build", str(number),
            "--base", f"1={self.old}"]))

    def call(self, *args, ok=True):
        result = sp.run([self.root / "jve-updater", *args], capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode == 0, ok, result)
        self.assertEqual((self.root / "project.jve").read_text(), "user data")
        return result.stdout if ok else result.stderr

    def state(self):
        return json.loads(self.call("status"))

    def test_delta_resume_commit(self):
        meta = self.publish()
        name = meta["delta"]["1"]["sha256"]
        source = self.repo / "objects" / name
        with zipfile.ZipFile(source) as archive:
            self.assertEqual(len(json.loads(archive.read("patches.json"))), 1)
        (self.root / "downloads").mkdir()
        (self.root / "downloads" / name).write_bytes(source.read_bytes()[:100])
        self.assertTrue(json.loads(self.call("check"))["delta"])
        log = self.call("stage", "2")
        self.assertIn('"resumed":100', log)
        self.assertNotIn("fallback", log)
        self.assertEqual(release.inventory(self.root / "versions/2"), release.inventory(self.new))
        self.assertEqual(self.state()["current"]["build"], 1)
        self.call("run")
        self.assertEqual(self.state()["previous"]["build"], 1)
        self.assertEqual(self.state()["current"]["build"], 2)
        self.assertFalse(json.loads(self.call("check"))["available"])
        self.assertEqual((self.root / "started").read_text(), "new\n")

    def test_retry_interrupted_download_preserves_partial_patch(self):
        meta = self.publish()
        digest = meta["delta"]["1"]["sha256"]
        serve_download = server.Updates.local_download
        ranges = []

        def interrupt_first_download(handler, file):
            self.assertEqual(file.name, digest)
            ranges.append(handler.headers.get("Range"))
            if len(ranges) > 1:
                return serve_download(handler, file)
            handler.send_response(200)
            handler.send_header("Content-Length", str(file.stat().st_size))
            handler.end_headers()
            with file.open("rb") as content:
                handler.wfile.write(content.read(100))
            handler.close_connection = True

        with patch.object(server.Updates, "local_download", interrupt_first_download):
            log = self.call("stage", "2")
        self.assertEqual(ranges, [None, "bytes=100-"])
        self.assertNotIn("fallback", log)
        self.assertEqual(release.inventory(self.root / "versions/2"), release.inventory(self.new))

    def test_probe_failure(self):
        self.candidate("exit 9", "exit 10")
        self.publish()
        self.call("stage", "2")
        self.call("run")
        self.call("run")
        self.assertEqual(self.state()["failed"]["build"], 2)
        self.assertFalse(json.loads(self.call("check"))["available"])
        self.assertEqual((self.root / "started").read_text(), "old\nold\n")

    def test_crash_before_ready(self):
        self.candidate('touch "$JVE_UPDATE_READY"; exit 0', "exit 11")
        self.publish()
        self.call("stage", "2")
        self.call("run")
        self.assertEqual(self.state()["current"]["build"], 1)
        self.assertEqual((self.root / "started").read_text(), "old\n")

    def test_crash_after_ui_mount(self):
        self.candidate('touch "$JVE_UPDATE_READY"; exit 0', 'touch "$JVE_UPDATE_READY"; exit 5')
        self.publish()
        self.call("stage", "2")
        self.call("run")
        self.assertEqual(self.state()["current"]["build"], 1)
        self.assertEqual((self.root / "started").read_text(), "old\n")

    def test_modified_pending(self):
        self.publish()
        self.call("stage", "2")
        (self.root / "versions/2/runtime").write_text("damaged")
        self.call("run")
        self.assertEqual((self.root / "started").read_text(), "old\n")

    def test_bad_patch_falls_back(self):
        meta = self.publish()
        (self.repo / "objects" / meta["delta"]["1"]["sha256"]).write_bytes(b"corrupt")
        self.assertIn("fallback", self.call("stage", "2"))
        self.assertEqual(release.inventory(self.root / "versions/2"), release.inventory(self.new))

    def test_modified_base(self):
        self.publish()
        (self.root / "versions/1/runtime").write_text("user edit")
        self.assertIn("fallback", self.call("stage", "2"))
        self.assertEqual((self.root / "versions/1/runtime").read_text(), "user edit")

    def test_bad_signature_and_token(self):
        self.publish()
        env = json.loads(self.feed.read_bytes())
        env["signature"] = base64.b64encode(b"x"*64).decode()
        self.feed.write_bytes(release.encoded(env))
        self.assertIn("签名", self.call("stage", "2", ok=False))
        self.assertIsNone(self.state()["pending"])
        (self.root / "access.token").unlink()
        self.assertIn("curl", self.call("check", ok=False))
        self.call("run")

    def test_changed_build_and_replay(self):
        self.publish()
        original = self.feed.read_bytes()
        self.call("check")
        self.publish(3)
        self.assertIn("重新检查", self.call("stage", "2", ok=False))
        self.feed.write_bytes(original)
        self.assertIn("历史版本", self.call("check", ok=False))

    def test_interrupted_trial_recovers(self):
        self.candidate('kill -KILL "$PPID"; exit 1', 'exit 20')
        self.publish()
        self.call("stage", "2")
        self.call("run", ok=False)
        self.assertIsNone(self.state()["pending"])
        self.call("run")
        self.assertEqual((self.root / "started").read_text(), "old\n")

    def test_offline_start_during_check(self):
        with (self.root / ".update.lock").open("a") as f:
            fcntl.flock(f.fileno(), fcntl.LOCK_EX)
            self.call("run")
            self.call("stage", "2", ok=False)
        self.assertEqual((self.root / "started").read_text(), "old\n")

    def test_feed_policy(self):
        self.publish()
        envelope = json.loads(self.feed.read_bytes())
        original = json.loads(base64.b64decode(envelope["payload"]))
        key = release.serialization.load_pem_private_key(self.key.read_bytes(), password=None)
        for changes in (dict(expires=1), dict(platform="other"), dict(channel="dev"),
                        dict(unpacked=5<<30)):
            data = release.encoded({**original, **changes})
            self.feed.write_bytes(release.encoded(dict(payload=base64.b64encode(data).decode(),
                signature=base64.b64encode(key.sign(data)).decode())))
            self.call("check", ok=False)
        self.assertIsNone(self.state()["pending"])

    def test_r2_ticket(self):
        from urllib.request import Request, urlopen
        from urllib.error import HTTPError
        meta = self.publish()
        digest = meta["full"]["sha256"]
        class MockR2:
            def generate_presigned_url(self, operation, Params, ExpiresIn):
                self.request = (operation, Params, ExpiresIn)
                return "https://example.r2.cloudflarestorage.com/test"
        client = MockR2()
        self.origin.r2 = client, "private"
        def request(route):
            return urlopen(Request(f"http://127.0.0.1:{self.origin.server_port}/v1/stable/{route}",
                           headers={"Authorization":"Bearer " + "a"*32}), timeout=3)
        with request("tickets/" + digest) as response:
            self.assertEqual(json.load(response)["url"], "https://example.r2.cloudflarestorage.com/test")
        self.assertEqual(client.request, ("get_object", {"Bucket":"private", "Key":"jve/"+digest}, 900))
        for route in ("objects/" + digest, "tickets/" + "0"*64):
            with self.assertRaises(HTTPError) as error:
                request(route)
            self.assertEqual(error.exception.code, 404)
            error.exception.close()

    def test_unsafe_link(self):
        (self.new / "outside").symlink_to(self.key)
        with self.assertRaisesRegex(ValueError, "outside"):
            release.inventory(self.new)


if __name__ == "__main__":
    unittest.main(verbosity=2)
