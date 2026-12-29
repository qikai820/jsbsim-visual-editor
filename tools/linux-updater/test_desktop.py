#!/usr/bin/env python3
"""Exercise two actual packaged WebViews and a signed broken release inside a new Xvfb."""
import argparse
import ctypes
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

import server

HERE = Path(__file__).resolve().parent


def wait_for(proc, predicate, seconds=40):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if proc.poll() is not None:
            raise RuntimeError(f"desktop exited with {proc.returncode}")
        if predicate():
            return
        time.sleep(0.2)
    raise RuntimeError("desktop did not reach the expected state")


def exercise(args, work):
    from PIL import ImageGrab
    x11 = ctypes.CDLL("libX11.so.6")
    xtest = ctypes.CDLL("libXtst.so.6")
    x11.XOpenDisplay.restype = ctypes.c_void_p
    display = ctypes.c_void_p(x11.XOpenDisplay(None))
    if not display:
        raise RuntimeError("missing Xvfb display")

    def click(x, y):
        xtest.XTestFakeMotionEvent(display, 0, x, y, 0)
        xtest.XTestFakeButtonEvent(display, 1, 1, 0)
        xtest.XTestFakeButtonEvent(display, 1, 0, 0)
        x11.XFlush(display)

    client = work / "client"
    feed = work / "feed"
    key = work / "signing.pem"

    def release(*argv):
        subprocess.run([sys.executable, HERE / "release.py", *argv], check=True)

    def state():
        return json.loads((client / "state.json").read_bytes())

    def screenshot(name):
        ImageGrab.grab().save(args.evidence / (name + ".png"))
        print(name, state(), flush=True)

    def session(stage=None, fail=False):
        # This existing workshop mode selects listen_port=0. There is no
        # hardware discovery, real controller link, saved session or MCP.
        proc = subprocess.Popen([client / "run-jve.sh", "--workshop=f450", "--sitl-only"],
                                start_new_session=True)
        try:
            if stage:
                wait_for(proc, lambda: (state().get("seen") or [None])[0] == stage)
                time.sleep(1)
                screenshot(f"notice-{stage}")
                click(1320, 840)
                wait_for(proc, lambda: (state().get("pending") or {}).get("build") == stage)
                time.sleep(0.7)
                assert state()["current"]["build"] == stage-1
                screenshot(f"ready-{stage}")
            else:
                wait_for(proc, lambda: state()["current"]["build"] == 202 and
                         (not fail or (state().get("failed") or {}).get("build") == 203), 60)
                time.sleep(6)
                if not fail:
                    click(198, 18)
                    time.sleep(0.5)
                    click(248, 250)
                    time.sleep(1)
                screenshot("rollback" if fail else "accepted")
                assert state()["current"]["build"] == 202
                assert state()["previous"]["build"] == 201 and not state()["pending"]
            click(1379, 18)
            assert proc.wait(timeout=10) == 0
        finally:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGTERM)
                proc.wait(timeout=8)

    release("keygen", key)
    with server.serve(feed, 0) as origin:
        threading.Thread(target=origin.serve_forever, daemon=True).start()
        try:
            release("install", "--key", key, "--source", args.old, "--output", client,
                    "--version", "1.0.0", "--build", "201", "--api", f"http://127.0.0.1:{origin.server_port}")
            release("publish", "--key", key, "--source", args.new, "--output", feed,
                    "--version", "1.0.1", "--build", "202", "--base", f"201={args.old}",
                    "--notes", "验证增量升级与启动自检。")
            session(stage=202)
            session()
            invalid = work / "incompatible"
            shutil.copytree(args.new, invalid, symlinks=True)
            manifest = invalid / "builtin-simulation/manifest.json"
            data = json.loads(manifest.read_bytes())
            data["features"]["mid360"] = False
            manifest.write_text(json.dumps(data))
            release("publish", "--key", key, "--source", invalid, "--output", feed,
                    "--version", "1.0.2", "--build", "203", "--base", f"202={args.new}",
                    "--notes", "仅用于验证自动回滚。")
            session(stage=203)
            session(fail=True)
            assert state()["failed"]["build"] == 203
            assert not json.loads(subprocess.check_output([client / "jve-updater", "check"]))["available"]
        finally:
            origin.shutdown()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("old", type=Path)
    parser.add_argument("new", type=Path)
    parser.add_argument("evidence", type=Path)
    args = parser.parse_args()
    # The only entry point that sends pointer events is the subprocess on a
    # private virtual display, with separate HOME and D-Bus session.
    if os.environ.get("JVE_XVFB_TEST_DIR") and os.environ.get("DISPLAY") != os.environ.get("JVE_PARENT_DISPLAY"):
        exercise(args, Path(os.environ["JVE_XVFB_TEST_DIR"]))
        return
    args.evidence.mkdir(parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory(prefix="jve-desktop-") as tmp:
        env = {**os.environ, "JVE_PARENT_DISPLAY": os.getenv("DISPLAY", ""),
               "JVE_XVFB_TEST_DIR": tmp, "HOME": tmp, "LANG": "zh_CN.UTF-8", "LC_ALL":"zh_CN.UTF-8",
               "LANGUAGE":"zh_CN", "LIBGL_ALWAYS_SOFTWARE":"1", "SIM_UDP_HOST":"127.0.0.1",
               "GSETTINGS_BACKEND":"memory", "NO_AT_BRIDGE":"1"}
        for k in ("XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"):
            env[k] = str(Path(tmp) / k)
        subprocess.run(["xvfb-run", "-a", "-s", "-screen 0 1440x900x24", "dbus-run-session",
                        "--", sys.executable, __file__, *sys.argv[1:]], env=env, check=True)


if __name__ == "__main__":
    main()
