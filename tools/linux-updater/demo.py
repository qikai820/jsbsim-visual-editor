#!/usr/bin/env python3
"""Run an isolated portable demo (client/ and feed/ alongside this script)."""
import fcntl
import json
import os
from pathlib import Path
import subprocess
import threading

from server import serve


def main():
    root = Path(__file__).resolve().parent
    client = root / "client"
    profile = root / "profile"
    profile.mkdir(mode=0o700, exist_ok=True)
    with (profile / "demo.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with serve(root / "feed", 0) as server:
            cfg = json.loads((client / "config.json").read_text())
            if not cfg["api"].startswith("http://127.0.0.1:"):
                raise ValueError("demo needs a separate loopback installation")
            cfg["api"] = f"http://127.0.0.1:{server.server_port}"
            tmp = client / "config.tmp"
            tmp.write_text(json.dumps(cfg))
            tmp.replace(client / "config.json")
            threading.Thread(target=server.serve_forever, daemon=True).start()
            env = os.environ.copy()
            for key in ("XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME"):
                env[key] = str(profile / key)
            env["SIM_UDP_HOST"] = "127.0.0.1"
            try:
                return subprocess.call([client / "run-jve.sh", "--workshop=f450", "--sitl-only"], env=env)
            finally:
                server.shutdown()


if __name__ == "__main__":
    raise SystemExit(main())
