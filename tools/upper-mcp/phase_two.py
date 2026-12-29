"""Schemas for HIL workbench, parameters, scene and recording tools."""
from phase_one import INSTANCE, SIMULATOR, SESSION, bounds, record

PARAM = {"type": "string", "pattern": "^[A-Z0-9_]{1,16}$"}
VALUE = {"type": "number"}
SCOPE = {"simulator": SIMULATOR, "instanceId": INSTANCE}
LINK = {**SCOPE, "sessionId": SESSION, "hardwareUid": {"type": "string", "pattern": "^[0-9a-f]{1,16}$"}}
SIGNAL = {"type": "string", "minLength": 1, "maxLength": 160}
RUN = {"id": SESSION}


def array(item, maximum):
    return {"type": "array", "items": item, "minItems": 1, "maxItems": maximum}


def tools(tool):
    change = record({"name": PARAM, "expected": VALUE, "value": VALUE}, ("name", "expected", "value"))
    return [
        tool("upper_param_get", "按当前飞控会话读取指定参数并返回飞控原始类型。", {**LINK, "name": PARAM}, (*LINK, "name")),
        tool("upper_param_snapshot", "按当前飞控会话读取一组参数快照，可用于变更前后对比。", {**LINK, "names": array(PARAM, 24)}, (*LINK, "names")),
        tool("upper_param_set", "在落地上锁 HIL 会话内比较旧值后写入一次并回读。实体和工具箱来源走专用切换接口，允许显式恢复自动或混合来源。", {**LINK, **change["properties"]}, (*LINK, *change["required"]), False),
        tool("upper_param_apply", "批量应用或恢复参数值。逐项核对旧值及回读，中途失败返回已完成项。", {**LINK, "changes": array(change, 12)}, (*LINK, "changes"), False),
        tool("upper_hil_start", "在指定落地上锁 HIL 会话启动有界起飞、悬停和降落测试。默认高度 2 米、悬停 8 秒。", {**LINK, "altitudeM": bounds(1.5, 5), "hoverSec": bounds(3, 30), "dryRun": {"type": "boolean"}}, (*LINK, "dryRun"), False),
        tool("upper_hil_reboot", "按当前 HIL 会话重启已停模、落地上锁的飞控，并核对硬件身份和启动时间。", LINK, LINK, False),
        tool("upper_hil_status", "按运行 ID 查询测试阶段、结果和控制绑定。", RUN, RUN),
        tool("upper_hil_stop", "按运行 ID 停止本次测试，执行测试引擎的降落退出策略。", RUN, RUN, False),
        tool("upper_scene_list", "列出上位机场景库、场景 ID 和出生点。"),
        tool("upper_scene_status", "读取指定实例实际生效的碰撞地图版本和传感器状态。", {"instanceId": INSTANCE}, ("instanceId",)),
        tool("upper_scene_sync", "校验上传指定场景并选择下一次启动使用。辅助实例需重启并回读场景。", {**LINK, "sceneId": {"type": "string", "pattern": "^[a-z0-9_-]{1,96}$"}, "spawnIndex": {"type": "integer", "minimum": 0, "maximum": 31}}, (*LINK, "sceneId"), False),
        tool("upper_signal_read", "读取已收到的指定实例 JSBSim 或 PX4 数值和数据年龄。", {**SCOPE, "signals": array(SIGNAL, 24)}, (*SCOPE, "signals")),
        tool("upper_signal_sample", "在上位机内以有界频率采样现有缓存并返回有效样本统计。", {**SCOPE, "signals": array(SIGNAL, 24), "durationSec": bounds(1, 30), "rateHz": bounds(1, 10)}, (*SCOPE, "signals", "durationSec", "rateHz")),
        tool("upper_sim_console", "读取当前仿真机的运行控制台尾部。", {**SCOPE, "lines": {"type": "integer", "minimum": 1, "maximum": 150}}, SCOPE),
        tool("upper_record_start", "启动指定仿真机和实例的原始 JSBSim 遥测记录。", SCOPE, SCOPE, False),
        tool("upper_record_status", "查询当前记录路径、写入数和丢弃数。"),
        tool("upper_record_stop", "按记录路径完成记录，排空队列并落盘。", {"path": {"type": "string", "maxLength": 4096}}, ("path",), False),
    ]
