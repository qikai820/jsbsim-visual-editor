#!/usr/bin/env python3
"""MCP stdio adapter for a running JSBSim desktop. Python 3.10+, stdlib only.

No MAVLink/USB/UDP access. The desktop remains the only device owner.
"""
import argparse
import concurrent.futures
import json
import ipaddress
import os
from pathlib import Path
import socket
import shutil
import subprocess
import stat
import sys
import threading
import time
import phase_one
import phase_two

VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
MAX_MESSAGE = 8 * 1024 * 1024
BUILTIN = {"type": "string", "enum": ["morphquad_complete", "xcd20_normal_takeoff", "xcd20_rail_takeoff"]}
ASSEMBLY = {"type": "object", "description": "upper_workshop_get 返回的 assembly，或模型包 assembly.json 中的 assembly 对象"}
REVISION = {"type": "string", "minLength": 1, "maxLength": 100, "description": "upper_workshop_get 返回的当前装配版本"}


def tool(name, description, properties=None, required=(), read_only=True):
    return {"name": name, "description": description,
            "inputSchema": {"type": "object", "properties": properties or {},
                            "required": list(required), "additionalProperties": False},
            "annotations": {"readOnlyHint": read_only, "destructiveHint": not read_only,
                            "idempotentHint": read_only, "openWorldHint": False}}


TOOLS = [
    tool("upper_list_logs", "通过 PX4 工具箱现有连接读取机载日志列表；需要新鲜且上锁的连接。"),
    tool("upper_download_log", "异步下载选定机载日志到应用数据目录 px4-logs；id/expectedSize/expectedTime 必须来自当前列表。复用唯一飞控连接，不弹保存框、不覆盖文件。通过 upper_get_status.logDownload 查看进度；失败不自动重启下载。", {"id":{"type":"integer","minimum":0,"maximum":65534},"expectedSize":{"type":"integer","minimum":16,"maximum":536870912},"expectedTime":{"type":"integer","minimum":0,"maximum":4294967295}}, ("id","expectedSize","expectedTime"), False),
    tool("upper_cancel_log_download", "取消指定 jobId 的日志下载，清理未完成文件；不影响飞控解锁状态或仿真。", {"jobId":{"type":"integer","minimum":1}}, ("jobId",), False),
    tool("upper_get_status", "读取上位机已有飞控/视景缓存、数据年龄、共享测试状态和 MCP 调用记录；不向飞控追加遥测请求。"),
    tool("upper_f210_hil_control", "使用上位机当前 F210 03 编组配置启停仿真模型，或请求落地上锁的 HIL 飞控切入 Hold。",
         {"action": {"type": "string", "enum": ["start", "stop", "hold"]},
          "sessionId": {"type": "integer", "minimum": 1}}, ("action", "sessionId"), False),
    tool("upper_load_scene", "从上位机本地绝对路径读取 .scene.json，校验并加载内嵌模型，打开飞行视景并替换当前布局。可按 ID 或名称定位物体。返回已加载场景和物体数量。仅操作上位机视景。",
         {"path": {"type": "string", "minLength": 1, "maxLength": 4096},
          "focusObject": {"type": "string", "minLength": 1, "maxLength": 200}}, ("path",), False),
    tool("upper_workshop_open", "打开桌面装配中心并返回当前装配。首次打开沿用车间的本地模型自动同步。", read_only=False),
    tool("upper_workshop_get", "读取已打开装配中心的模型、装配快照、版本、安装点或模块和同步状态。"),
    tool("upper_workshop_list_parts", "分页读取当前装配中心的实时部件库、Voliro-T 模块或 W6 组件与导线。支持厂家、型号、规格组合搜索。默认每页 20 条。",
         {"query": {"type": "string", "maxLength": 200}, "kind": {"type": "string", "maxLength": 80},
          "offset": {"type": "integer", "minimum": 0, "maximum": 2147483647},
          "limit": {"type": "integer", "minimum": 1, "maximum": 50}}),
    tool("upper_workshop_compile", "校验并预编译当前或指定装配，返回模型、装配计算报告及生成文件路径。includeFiles=true 时返回仿真文本文件内容。此调用只预览。",
         {"assembly": ASSEMBLY, "includeFiles": {"type": "boolean"}}),
    tool("upper_workshop_apply", "按 revision 条件替换当前车间装配，校验后刷新界面并触发本地模型自动同步。返回新版本及同步状态。装配类型需与当前车间项目一致。",
         {"assembly": ASSEMBLY, "revision": REVISION}, ("assembly", "revision"), False),
    tool("upper_workshop_publish", "等待或重试指定装配版本的本地模型同步，成功时返回本地模型库路径和结果。沿用车间对手工修改文件的保护。",
         {"revision": REVISION}, ("revision",), False),
    tool("upper_select_rc_source", "通过当前 PX4 工具箱切换遥控器来源并等待飞控确认。physical 选择实体遥控器，toolbox 启用工具箱模拟和零油门待机。需要双向 HIL 连接、飞控上锁且测试空闲。返回选择及反馈状态；超时不自动重试。",
         {"source": {"type": "string", "enum": ["physical", "toolbox"]}}, ("source",), False),
    tool("upper_list_scripts", "列出当前上位机构建内置的测试脚本。"),
    tool("upper_get_script", "读取内置脚本 XML。", {"script": BUILTIN}, ("script",)),
    tool("upper_validate_script", "解析脚本，不向飞控发送指令。source 或 script 二选一。",
         {"source": {"type": "string"}, "script": BUILTIN}),
    tool("upper_start_test", "通过上位机共享测试引擎启动；source 或 script 二选一。显式 dryRun=true 为干跑，false 才控制 HIL。需要已在工具箱连接；50 Hz、实时时钟，按已校验模板的完成和中止策略退出；双杆中止保持保护。不覆盖正在编辑的脚本，不自动修改参数。",
         {"source": {"type": "string"}, "script": BUILTIN, "dryRun": {"type": "boolean"}}, ("dryRun",), False),
    tool("upper_stop_test", "停止指定 id 的当前测试，等待原退出策略完成；UI 仍可查看状态。",
         {"id": {"type": "integer", "minimum": 1}}, ("id",), False),
    tool("upper_get_report", "读取已退出测试的结果。默认省略轨迹和源 XML；使用 offset/limit 分页读取轨迹，每页最多 1000 点。",
         {"offset": {"type": "integer", "minimum": 0}, "limit": {"type": "integer", "minimum": 0, "maximum": 1000}}),
    tool("upper_save_report", "返回已退出测试的归档文件绝对路径，必要时重试报告保存。归档位于上位机应用数据目录 test-reports。", read_only=False),
    tool("upper_firmware_status", "读取升级进度和仿真机上的 USB 飞控目标；不打开电脑串口。"),
    tool("upper_firmware_library", "列出当前仿真机持久固件库，含固件 ID、支持硬件、保存和使用时间。compiledAt 是 PX4 版本模块编译时间，packageBuiltAt 是固件包生成时间（Unix 秒）。"),
    tool("upper_firmware_select", "从当前仿真机固件库按 ID 选择并重新校验原始 .px4，返回 selectionId；不刷写。simulator 和 firmwareId 必须来自最新固件库列表。",
         {"simulator":{"type":"string","minLength":7,"maxLength":15},"firmwareId":{"type":"string","minLength":64,"maxLength":64}},("simulator","firmwareId"),False),
    tool("upper_firmware_prepare", "从仿真机（默认）或本地校验并暂存 .px4 固件包，返回 selectionId 和板型；不刷写。",
         {"path": {"type": "string", "minLength": 1, "maxLength": 4096}, "source":{"type":"string","enum":["simulator","local"]}}, ("path",), False),
    tool("upper_firmware_start", "先将原始固件和本次使用记录保存并回读校验到目标仿真机固件库，再通过独占 USB 执行一次升级；归档失败不刷写。需当前 selectionId、simulator 和 port；停止模型、上锁飞控。擦除写入后 CRC 校验。控制操作不要自动重试。",
         {"selectionId": {"type": "integer", "minimum": 1}, "simulator":{"type":"string","minLength":7,"maxLength":15}, "port": {"type": "string", "minLength": 1, "maxLength": 256}}, ("selectionId", "simulator", "port"), False),
    tool("upper_firmware_cancel", "取消当前升级的归档或 Bootloader 等待；已完成的固件归档会保留，擦除开始后不能取消。", {"id":{"type":"integer","minimum":1}}, ("id",), False),
    tool("upper_sim_start", "通过上位机现有任务机控制通道启动主实例模型一次；不另建 UDP/飞控连接。需要飞控连接新鲜且上锁、测试空闲。script 或显式地面坐标二选一；超时不重发。",
         {"model":{"type":"string"},"script":{"type":"string"},"latitudeDeg":{"type":"number"},"longitudeDeg":{"type":"number"},"terrainAltitudeM":{"type":"number"},"rollDeg":{"type":"number"},"pitchDeg":{"type":"number"},"yawDeg":{"type":"number"}},("model",),False),
    tool("upper_sim_stop", "通过上位机现有通道停止主实例一次；需要飞控上锁、测试空闲。UI 终止始终有效。",read_only=False),
    tool("upper_nsh_command", "通过工具箱现有 NSH 会话执行一条非交互命令，返回输出及成功标记。需要新鲜双向连接且飞控未解锁，与测试/参数操作互斥；超时不自动重试。",
         {"command": {"type": "string", "minLength": 1, "maxLength": 256}, "timeoutMs": {"type": "integer", "minimum": 1000, "maximum": 30000}}, ("command",), False),
]
TOOLS.extend(phase_one.tools(tool))
TOOLS.extend(phase_two.tools(tool))
CATALOG = {item["name"]: item for item in TOOLS}


def default_endpoint():
    if sys.platform == "win32":
        base = Path(os.environ.get("APPDATA", str(Path.home() / "AppData/Roaming")))
    elif sys.platform == "darwin":
        base = Path.home() / "Library/Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME", str(Path.home() / ".local/share")))
    return base / "com.jsbsim.visual-editor/mcp-endpoint.json"


def validate(name, arguments):
    if name not in CATALOG:
        raise ValueError("Unknown tool")
    if not isinstance(arguments, dict):
        raise ValueError("arguments must be an object")
    schema = CATALOG[name]["inputSchema"]
    if set(arguments) - set(schema["properties"]):
        raise ValueError("Unknown tool argument")
    if set(schema["required"]) - set(arguments):
        raise ValueError("Missing required argument")
    for key, value in arguments.items():
        phase_one.validate_value(schema["properties"][key], value, key)
    if name in ("upper_validate_script", "upper_start_test"):
        if ("source" in arguments) == ("script" in arguments) or arguments.get("source") == "":
            raise ValueError("Provide exactly one nonempty source or script")
    if name == "upper_load_scene":
        path = arguments["path"]
        if "\0" in path or not Path(path).is_absolute() or not path.lower().endswith(".scene.json"):
            raise ValueError("Provide an absolute .scene.json path on the desktop")
    if name == "upper_firmware_prepare":
        if not arguments["path"] or len(arguments["path"]) > 4096 or not Path(arguments["path"]).is_absolute() or not arguments["path"].lower().endswith(".px4"):
            raise ValueError("Provide an absolute .px4 path")
    if name == "upper_firmware_select":
        ipaddress.IPv4Address(arguments["simulator"])
        identity=arguments["firmwareId"]
        if len(identity)!=64 or any(c not in '0123456789abcdef' for c in identity):
            raise ValueError("Provide a current firmware library ID")
    if name == "upper_firmware_start":
        ipaddress.IPv4Address(arguments["simulator"])
        if not arguments["port"] or len(arguments["port"]) > 256:
            raise ValueError("Provide a current USB port")
    if name == "upper_nsh_command":
        command = arguments["command"]
        if not command.strip() or len(command) > 256 or any(ord(c) < 32 or ord(c) == 127 for c in command):
            raise ValueError("Provide one noninteractive command of at most 256 characters")


def call_upper(endpoint, name, arguments):
    validate(name, arguments)
    # Reread each time: restarting the desktop rotates token/port. No persistent
    # HIL connection or client-side command replay on reconnect.
    info = endpoint.stat()
    if os.name == "posix" and (info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o077):
        raise ValueError("Endpoint file must belong to this user and have mode 0600")
    if info.st_size > 4096:
        raise ValueError("Invalid endpoint file")
    config = json.loads(endpoint.read_text(encoding="utf-8"))
    if config.get("host") != "127.0.0.1" or type(config.get("port")) is not int or not 0 < config["port"] < 65536:
        raise ValueError("Invalid local endpoint")
    if not isinstance(config.get("token"), str) or len(config["token"]) != 64:
        raise ValueError("Invalid endpoint credentials")
    request = json.dumps({"token": config["token"], "name": name, "arguments": arguments},
                         ensure_ascii=False, allow_nan=False).encode("utf-8") + b"\n"
    if len(request) > MAX_MESSAGE:
        raise ValueError("Request is too large")
    with socket.create_connection(("127.0.0.1", config["port"]), timeout=3) as sock:
        sock.settimeout(155)
        sock.sendall(request)
        with sock.makefile("rb") as stream:
            reply = stream.readline(32 * 1024 * 1024 + 1)
    if len(reply) > 32 * 1024 * 1024 or not reply.endswith(b"\n"):
        raise ValueError("Incomplete or oversized desktop reply; query status before retrying control")
    result = json.loads(reply)
    if not result.get("ok"):
        raise ValueError(result.get("error", "Desktop request failed"))
    return result["result"]


class Desktop:
    def __init__(self, endpoint, app_binary):
        self.endpoint = endpoint
        self.app_binary = app_binary
        self.lock = threading.Lock()
        self.process = None

    def status(self):
        try:
            return call_upper(self.endpoint, "upper_app_status", {})
        except (FileNotFoundError, ConnectionRefusedError):
            return {"running": False, "frontendReady": False}
        except ValueError as error:
            try:
                call_upper(self.endpoint, "upper_get_status", {})
            except (OSError, ValueError):
                raise error
            return {"running": True, "frontendReady": False, "reason": str(error)}

    def capabilities(self):
        try:
            return {"running": True, **call_upper(self.endpoint, "upper_get_capabilities", {})}
        except (FileNotFoundError, ConnectionRefusedError):
            return {"running": False, "phaseOne": None}

    def launch(self):
        with self.lock:
            current = self.status()
            if current["running"]:
                return current
            binary = self.app_binary or shutil.which("jsbsim-visual-editor")
            if not binary:
                raise ValueError("请在 MCP 客户端为适配器配置 --app-binary <上位机绝对路径>")
            executable = Path(binary)
            if not executable.is_absolute() or not executable.is_file():
                raise ValueError("上位机启动路径必须指向本机已安装的可执行文件")
            self.endpoint.parent.mkdir(parents=True, exist_ok=True)
            log_path = self.endpoint.parent / "upper-launch.log"
            if self.process is None or self.process.poll() is not None:
                # Keep app output off the MCP stdio stream. Do not accept paths or
                # shell fragments as arguments from a tool call.
                with log_path.open("ab") as log:
                    self.process = subprocess.Popen([str(executable)], cwd=executable.parent,
                                                    stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                                    start_new_session=(os.name == "posix"))
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                if self.process.poll() is not None:
                    raise ValueError(f"上位机已退出，启动日志在 {log_path}")
                status = self.status()
                if status["running"] and status["frontendReady"]:
                    return status
                time.sleep(.25)
            raise ValueError(f"未确认上位机就绪，请查询 upper_app_status。启动日志在 {log_path}")


class Server:
    def __init__(self, endpoint, app_binary=None):
        self.endpoint = endpoint
        self.desktop = Desktop(endpoint, app_binary)
        self.initialized = False
        self.ready = False

    def handle(self, request):
        if not isinstance(request, dict) or request.get("jsonrpc") != "2.0" or not isinstance(request.get("method"), str):
            return {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request"}}
        method, identity = request["method"], request.get("id")
        if "id" not in request:
            if method == "notifications/initialized" and self.initialized:
                self.ready = True
            return None
        if method == "ping":
            result = {}
        elif method == "initialize":
            params = request.get("params", {})
            version = params.get("protocolVersion") if isinstance(params, dict) else None
            result = {"protocolVersion": version if version in VERSIONS else VERSIONS[0],
                      "capabilities": {"tools": {"listChanged": False}},
                      "serverInfo": {"name": "jsbsim-upper-mcp", "version": "0.2.0"},
                      "instructions": "上位机是唯一飞控连接拥有者。先用 upper_get_status 核对状态和数据年龄；控制操作不要自动重试。UI 终止操作始终有效。"}
            self.initialized = True
        elif not self.ready:
            return {"jsonrpc": "2.0", "id": identity, "error": {"code": -32002, "message": "Initialize first"}}
        elif method == "tools/list":
            result = {"tools": TOOLS}
        elif method == "tools/call":
            try:
                params = request.get("params", {})
                if not isinstance(params, dict):
                    raise ValueError("Invalid params")
                name, arguments = params.get("name"), params.get("arguments", {})
                local = {
                    "upper_app_status": self.desktop.status, "upper_app_launch": self.desktop.launch,
                    "upper_get_capabilities": self.desktop.capabilities,
                }
                if name in local:
                    validate(name, arguments)
                    value = local[name]()
                    if name == "upper_get_capabilities":
                        value["adapterTools"] = list(CATALOG)
                else:
                    value = call_upper(self.endpoint, name, arguments)
                result = {"content": [{"type": "text", "text": json.dumps(value, ensure_ascii=False, allow_nan=False)}], "isError": False}
            except (OSError, ValueError, TypeError, KeyError, OverflowError) as error:
                message = "上位机未连接；可调用 upper_app_launch 或启动已安装的上位机。" if isinstance(error, (FileNotFoundError, ConnectionRefusedError)) else str(error)
                result = {"content": [{"type": "text", "text": message}], "isError": True}
        else:
            return {"jsonrpc": "2.0", "id": identity, "error": {"code": -32601, "message": "Method not found"}}
        return {"jsonrpc": "2.0", "id": identity, "result": result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--endpoint", type=Path, default=Path(os.environ.get("JSBSIM_MCP_ENDPOINT", str(default_endpoint()))))
    parser.add_argument("--app-binary", default=os.environ.get("JSBSIM_UPPER_APP_BINARY"))
    args = parser.parse_args()
    server, lock = Server(args.endpoint, args.app_binary), threading.Lock()

    def respond(request):
        response = server.handle(request)
        if response is not None:
            with lock:
                print(json.dumps(response, ensure_ascii=False, allow_nan=False), flush=True)

    # A long stop/landing request must not block status queries on this client.
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        while True:
            line = sys.stdin.buffer.readline(MAX_MESSAGE + 1)
            if not line:
                break
            if len(line) > MAX_MESSAGE:
                print("MCP input exceeded 8 MiB", file=sys.stderr)
                break
            try:
                request = json.loads(line)
            except (ValueError, UnicodeError):
                with lock:
                    print(json.dumps({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}}), flush=True)
                continue
            if isinstance(request, dict) and request.get("method") == "tools/call" and server.ready:
                pool.submit(respond, request)
            else:
                respond(request)


if __name__ == "__main__":
    main()
