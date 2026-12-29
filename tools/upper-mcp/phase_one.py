"""Input schemas for the connection and instance tools."""

INSTANCE = {"type": "string", "pattern": "^(0[1-9]|[12][0-9]|3[0-2])$"}
SIMULATOR = {"type": "string", "format": "ipv4"}
SESSION = {"type": "integer", "minimum": 1}
TIMEOUT = {"type": "integer", "minimum": 100, "maximum": 30000}
MODEL = {"type": "string", "minLength": 1, "maxLength": 128, "pattern": r"^[\w.-]+$"}


def nullable(spec):
    return {"anyOf": [spec, {"type": "null"}]}


def record(properties, required=()):
    return {"type": "object", "properties": properties, "required": list(required),
            "additionalProperties": False}


def bounds(lo, hi):
    return {"type": "number", "minimum": lo, "maximum": hi}


INITIAL = {
    "latitudeDeg": bounds(-90, 90), "longitudeDeg": bounds(-180, 180),
    "altitudeM": bounds(-1000, 100000), "rollDeg": bounds(-360, 360),
    "pitchDeg": bounds(-360, 360), "yawDeg": bounds(-360, 360),
}
ENDPOINT = record({"ip": SIMULATOR, "port": {"type": "integer", "minimum": 1, "maximum": 65535}}, ("ip", "port"))
NETWORK = {key: nullable(ENDPOINT) for key in ("input", "sensor", "gps")}


def tools(tool):
    target = {"instanceId": INSTANCE}
    simulator = {"simulator": SIMULATOR}
    scope = {**simulator, **target}
    control = {**scope, "sessionId": SESSION}
    return [
        tool("upper_app_status", "查询本地上位机及 MCP 前端是否就绪。"),
        tool("upper_app_launch", "使用本机配置的程序启动上位机，等待 MCP 就绪。", read_only=False),
        tool("upper_get_capabilities", "查看适配器目录、运行中上位机支持的接口版本及运行环境。"),
        tool("upper_discover_simulators", "列出上位机发现的局域网仿真机和当前目标。"),
        tool("upper_connect_simulator", "选择指定 IPv4 仿真机，等待该地址的遥测。", {**simulator, "timeoutMs": TIMEOUT}, simulator, False),
        tool("upper_disconnect_simulator", "断开上位机仿真链路，保留仿真机运行状态。须先断开工具箱。", simulator, simulator, False),
        tool("upper_list_instances", "查询编组配置及每个实例的仿真和飞控状态。"),
        tool("upper_select_instance", "选择上位机工作区实例。飞控连接由 upper_connect_px4 管理。", target, target, False),
        tool("upper_get_instance_config", "读取实例模型、初始位姿及 HIL 绑定配置。", target, target),
        tool("upper_set_instance_config", "更新已停止实例的配置。initial=null 恢复默认位姿，network=null 清除端口覆盖。", {
            **scope, "model": MODEL, "initial": nullable(record(INITIAL, INITIAL)),
            "network": nullable(record(NETWORK)),
        }, scope, False),
        tool("upper_list_controllers", "列出仿真机 USB 设备及各实例上报的飞控状态。"),
        tool("upper_bind_controller", "为已停止实例设置 HIL 绑定。USB 的 port 来自设备列表。network 使用当前 UDP 配置。", {
            **scope, "kind": {"type": "string", "enum": ["usb", "network", "default"]},
            "port": {"type": "string", "pattern": r"^/dev/ttyACM(?:[0-9]|[12][0-9]|3[01])$"},
        }, (*scope, "kind"), False),
        tool("upper_connect_px4", "通过原工具箱连接指定实例，等待双向飞控心跳。startRouter=true 允许启动当前仿真机已配置的转发服务。",
             {**scope, "timeoutMs": TIMEOUT, "startRouter": {"type": "boolean"}}, scope, False),
        tool("upper_disconnect_px4", "关闭指定工具箱会话，保留 HIL 和实例运行状态。", control, control, False),
        tool("upper_instance_start", "启动已配置实例，按新鲜的落地上锁 HIL 会话校验目标。", control, control, False),
        tool("upper_instance_stop", "停止指定实例，按新鲜的落地上锁 HIL 会话校验目标。", control, control, False),
        tool("upper_instance_restart", "重新加载指定实例并核对新的 FDM 代次，要求新鲜的落地上锁 HIL 会话。", control, control, False),
        tool("upper_instance_status", "读取实例仿真及飞控状态，并标注数据是否新鲜。", target, target),
        tool("upper_wait_ready", "等待指定实例达到明确条件。", {**scope, "condition": {"type": "string", "enum": [
            "simulator", "px4", "hil_ground", "running", "stopped",
        ]}, "timeoutMs": TIMEOUT}, (*scope, "condition")),
        tool("upper_diagnose", "检查实例连接、遥测、HIL 就绪条件并返回结构化原因。", target),
    ]


def validate_value(spec, value, key):
    import ipaddress
    import math
    import re

    if "anyOf" in spec:
        if value is not None:
            validate_value(spec["anyOf"][0], value, key)
        return
    kind = spec["type"]
    valid = {
        "string": isinstance(value, str), "boolean": type(value) is bool,
        "integer": type(value) is int, "number": type(value) in (int, float) and math.isfinite(value),
        "object": isinstance(value, dict), "array": isinstance(value, list),
    }[kind]
    if not valid or ("enum" in spec and value not in spec["enum"]):
        raise ValueError("Invalid argument: " + key)
    if kind == "object" and "properties" in spec:
        if set(value) - set(spec["properties"]) or set(spec["required"]) - set(value):
            raise ValueError("Invalid fields: " + key)
        for child, item in value.items():
            validate_value(spec["properties"][child], item, key + "." + child)
    if kind == "array":
        if not spec.get("minItems", 0) <= len(value) <= spec["maxItems"]:
            raise ValueError("Invalid number of entries: " + key)
        for item in value:
            validate_value(spec["items"], item, key)
    if kind == "string":
        if not spec.get("minLength", 0) <= len(value) <= spec.get("maxLength", math.inf):
            raise ValueError("Argument length out of range: " + key)
        if "pattern" in spec and re.fullmatch(spec["pattern"], value) is None:
            raise ValueError("Invalid format: " + key)
        if spec.get("format") == "ipv4":
            ipaddress.IPv4Address(value)
    if ("minimum" in spec and value < spec["minimum"]) or ("maximum" in spec and value > spec["maximum"]):
        raise ValueError("Argument out of range: " + key)
