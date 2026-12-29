"""Smoke-test the actual release desktop and stdio adapter in a network namespace.

Run under bwrap --unshare-net --dev /dev and xvfb-run. No host USB or LAN.
"""
import argparse
import json
import os
from pathlib import Path
import select
import signal
import socket
import subprocess
import sys
import time

parser = argparse.ArgumentParser()
parser.add_argument("--binary", type=Path, required=True)
parser.add_argument("--work", type=Path, required=True)
args = parser.parse_args()
assert [name for _, name in socket.if_nameindex()] == ["lo"], "Must run in an isolated network namespace"
assert not list(Path("/dev").glob("ttyACM*")), "Must run without host USB devices"
work = args.work
env = dict(os.environ, XDG_DATA_HOME=str(work / "data"), XDG_CONFIG_HOME=str(work / "config"),
           XDG_CACHE_HOME=str(work / "cache"), SIM_TRANSPORT_MODE="network", SIM_UDP_HOST="127.0.0.1",
           SIM_EXTERNAL="0", WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS="1", APPIMAGE_EXTRACT_AND_RUN="1")
endpoint = work / "data/com.jsbsim.visual-editor/mcp-endpoint.json"
root = Path(__file__).resolve().parents[1]
desktop_pid = None
adapter = None
results = []
try:
    adapter = subprocess.Popen([sys.executable, str(root / "tools/upper-mcp/server.py"),
                                "--endpoint", str(endpoint), "--app-binary", str(args.binary.resolve())],
                               env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, text=True, bufsize=1)
    serial = 0

    def rpc(method, params=None, notify=False):
        global serial
        serial += 1
        request = {"jsonrpc": "2.0", "method": method, "params": params or {}}
        if not notify:
            request["id"] = serial
        adapter.stdin.write(json.dumps(request) + "\n")
        adapter.stdin.flush()
        if notify:
            return
        assert select.select([adapter.stdout], [], [], 45)[0], "MCP response timeout: " + method
        response = json.loads(adapter.stdout.readline())
        assert response["id"] == serial and "result" in response, response
        return response["result"]

    def call(name, arguments=None, error=False):
        reply = rpc("tools/call", {"name": name, "arguments": arguments or {}})
        assert reply["isError"] == error, (name, reply)
        text = reply["content"][0]["text"]
        return text if error else json.loads(text)

    rpc("initialize", {"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "native-smoke", "version": "1"}})
    rpc("notifications/initialized", notify=True)
    tools = rpc("tools/list")["tools"]
    assert len(tools) == 60
    assert not call("upper_app_status")["running"]
    started = call("upper_app_launch")
    desktop_pid = started["processId"]
    assert started["frontendReady"]
    assert call("upper_app_launch")["processId"] == desktop_pid
    assert endpoint.stat().st_mode & 0o777 == 0o600
    config = json.loads(endpoint.read_text())
    assert config["host"] == "127.0.0.1"
    capabilities = call("upper_get_capabilities")
    assert len(capabilities["phaseTwoTools"]) == 17 and capabilities["phaseTwo"] == 1
    assert len(capabilities["phaseOneTools"]) == 20 and capabilities["phaseOne"] == 1
    assert {item["name"] for item in tools}.issuperset(capabilities["phaseOneTools"])
    results.append("actual stdio catalog and idempotent cold desktop launch")
    assert call("upper_select_instance", {"instanceId":"03"})["instanceId"] == "03"
    assert call("upper_get_instance_config", {"instanceId":"03"})["model"] is None
    assert not call("upper_instance_status", {"instanceId":"03"})["fresh"]
    assert "SIMULATOR_CHANGED" in call("upper_connect_px4",
        {"instanceId":"03","simulator":"192.0.2.1"}, error=True)
    results.append("instance selection and missing simulator guard without a controller")
    status = call("upper_get_status")
    assert status["connection"]["connected"] is False
    assert status["test"]["id"] == 0
    results.append("actual native cache read with no flight controller connection")
    scripts = call("upper_list_scripts")
    assert scripts["scripts"][0]["id"] == "morphquad_complete"
    valid = call("upper_validate_script", {"script": "morphquad_complete"})
    assert valid["events"] > 0
    results.append(f'current complete script parsed: {valid["events"]} events')
    source = call("upper_get_script", {"script": "morphquad_complete"})["source"]
    assert len(source.encode()) > 2 * 1024 * 1024
    assert call("upper_validate_script", {"source": source})["events"] == valid["events"]
    results.append("3 MiB source request round trip (framing bound compatible with complete script)")
    # No UI toolbox context exists. This verifies backend -> real frontend ->
    # same session entry point -> reply, without opening any FC transport.
    time.sleep(3)
    rejected = call("upper_start_test", {"source": "<runscript name='smoke'><run start='0' end='1' dt='0.02'/></runscript>", "dryRun": True}, error=True)
    assert any(message in rejected for message in ("请先打开 PX4 工具箱选择测试实例",
        "Please open the PX4 toolbox first to select the test instance")), rejected
    results.append("real UI bridge delivered start request and rejected absent toolbox context")
    assert call("upper_get_status")["test"]["id"] == 0
    with socket.create_connection(("127.0.0.1", config["port"]), timeout=3) as sock:
        sock.sendall(json.dumps({"token": "00" * 32, "name": "upper_get_status", "arguments": {}}).encode() + b"\n")
        with sock.makefile("rb") as stream:
            reply = json.loads(stream.readline())
        assert reply["ok"] is False
    results.append("native endpoint rejects wrong token")
    (work / "result.json").write_text(json.dumps({"passed": True, "checks": results, "hostHardwareAccessible": False}, indent=2))
    print(json.dumps({"passed": True, "checks": results}, ensure_ascii=False))
finally:
    if adapter:
        adapter.stdin.close()
        adapter.wait(timeout=5)
        assert adapter.stderr.read() == ""
    if desktop_pid is not None:
        try:
            os.killpg(desktop_pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
