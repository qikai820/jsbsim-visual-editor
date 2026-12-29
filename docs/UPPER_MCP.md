# 上位机 MCP

第一版通过 stdio MCP 接入正在运行的 JSBSim Visual Editor。外部适配器只连上位机的本机 TCP 接口，不打开 USB、UDP 14553 或视景 UDP 5801，不启动第二套飞控测试引擎。

```mermaid
flowchart LR
  UI[上位机界面] --> S[共享会话与测试引擎]
  AI[MCP 客户端] --> P[Python stdio 适配器]
  P --> B[本机认证接口]
  B -->|读取缓存| S
  B -->|启动与停止：经过界面操作流程| UI
  S --> L[现有飞控与仿真链路]
```

## 使用

1. 启动 JSBSim Visual Editor。本机端点文件位置见下文。
2. 用下文的连接工具建立双向 HIL 会话。工具箱隐藏后连接继续保留。装配中心的工具可离线运行。
3. 在支持本地 stdio MCP 的客户端中添加以下配置。

```json
{
  "mcpServers": {
    "jsbsim-upper": {
      "command": "python3",
      "args": ["/home/qikai820/src/jsbsim-visual-editor/tools/upper-mcp/server.py"]
    }
  }
}
```

客户端采用其他配置格式时，填同样的可执行命令与参数。适配器无需安装第三方 Python 包。Python 最低版本为 3.10。使用 `--endpoint /absolute/path/mcp-endpoint.json` 或 `JSBSIM_MCP_ENDPOINT` 可指定其他应用数据目录。Linux 默认路径是 `~/.local/share/com.jsbsim.visual-editor/mcp-endpoint.json`，遵循 `XDG_DATA_HOME`。

Codex 使用 TOML 配置，对应片段如下。`tool_timeout_sec` 设为 180，以容纳停止测试时等待降落的过程。

```toml
[mcp_servers.jsbsim-upper]
command = "python3"
args = ["/home/qikai820/src/jsbsim-visual-editor/tools/upper-mcp/server.py"]
startup_timeout_sec = 10
tool_timeout_sec = 180
```

也可用 `codex mcp add jsbsim-upper -- python3 /home/qikai820/src/jsbsim-visual-editor/tools/upper-mcp/server.py` 注册，再在该项补上超时配置。配置位置与加载规则见 [OpenAI 官方 MCP 文档](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)。配置不会把新工具自动注入已经运行的本次工具调用清单；客户端重新加载后以实际出现的 `upper_*` 工具为准。

## 无鼠标连接与实例管理

第一阶段增加以下 20 个工具。使用新版上位机与同一工作树中的 stdio 适配器。工具目录更新后，重新加载 MCP 客户端会话即可发现新增工具。

如需从上位机未运行的状态启动，在适配器参数中加入 `--app-binary /absolute/path/jsbsim-visual-editor`，也可以配置环境变量 `JSBSIM_UPPER_APP_BINARY`。适配器默认查找 PATH 中的已安装程序。工具调用本身不接受程序路径或命令。上位机沿用适配器进程所在的桌面会话。`upper_app_launch` 在已有上位机就绪时直接返回该进程。

| 工具 | 输入和效果 |
|---|---|
| `upper_app_status` | 查询上位机是否运行、前端是否就绪、工作区、实例和工具箱。 |
| `upper_app_launch` | 启动本机已配置的程序，返回就绪结果。 |
| `upper_get_capabilities` | 列出适配器和当前上位机支持的能力。 |
| `upper_discover_simulators` | 查询上位机已发现的局域网仿真机。 |
| `upper_connect_simulator` | 选定 `simulator` IPv4，等待该仿真机的遥测。 |
| `upper_disconnect_simulator` | 按 `simulator` 断开上位机仿真连接。先断开 PX4 工具箱。 |
| `upper_list_instances` | 获取编组、每个实例的遥测与飞控状态。 |
| `upper_select_instance` | 用 `instanceId` 在工作区选中编组实例。 |
| `upper_get_instance_config` | 按 `instanceId` 查询模型、位姿与 HIL 连接配置。 |
| `upper_set_instance_config` | 用 `simulator`、`instanceId` 和至少一项 `model`、`initial`、`network` 更新已停止实例。 |
| `upper_list_controllers` | 获取仿真机 USB 设备和按实例划分的飞控状态。 |
| `upper_bind_controller` | 用 `simulator`、`instanceId`、`kind` 为已停止实例配置 USB 或 UDP HIL 绑定。USB 另传设备列表中的 `port`。 |
| `upper_connect_px4` | 用 `simulator`、`instanceId` 建立工具箱会话。可用 `startRouter: true` 启动已有配置的转发服务。 |
| `upper_disconnect_px4` | 用 `simulator`、`instanceId`、`sessionId` 断开指定工具箱会话。 |
| `upper_instance_start` | 用 `simulator`、`instanceId`、`sessionId` 启动实例。 |
| `upper_instance_stop` | 按相同参数停止实例。 |
| `upper_instance_restart` | 按相同参数重载实例并确认 FDM 代次变化。 |
| `upper_instance_status` | 按 `instanceId` 查询实例遥测、数据年龄、PX4 会话及就绪状态。 |
| `upper_wait_ready` | 用 `simulator`、`instanceId`、`condition` 等待仿真机、PX4、落地上锁 HIL 或实例运行状态。 |
| `upper_diagnose` | 按 `instanceId` 检查实例链路，返回条件结果和对应工具。 |

常用流程是先发现并连接仿真机，再选实例、检查配置及飞控绑定、建立 PX4 会话。空闲 USB 绑定生效后可在 FDM 停止时建立工具箱会话。网络 HIL 绑定使用实例已配置的 `input`、`sensor` 和 `gps` 地址及端口，各项可为 `null`。初始位姿使用 `latitudeDeg`、`longitudeDeg`、`altitudeM`、`rollDeg`、`pitchDeg`、`yawDeg` 六项，`initial: null` 清除覆盖。配置结果的 `appliedOnNextStart` 指编组配置已保存到上位机，板端绑定及实际模型状态以回读为准。

控制前可调用 `upper_wait_ready`，例如：

```json
{"simulator":"192.168.101.82","instanceId":"03","condition":"hil_ground","timeoutMs":15000}
```

用此结果中的 `connection.sessionId` 发出一次操作。仿真启动、重启、USB 重新枚举等情况可能更换工具箱会话。每次生命周期变化后重新查询 `hil_ground`，使用最新的会话 ID。发送前会上锁校验现有双向会话、飞控硬件 UID、板端实例飞控状态和落地状态。超时后查询状态。启停、配置与绑定依赖板端对对应实例的有效状态回报。未上报实例状态的固件、未建立可确认的 HIL 会话或缺少 FDM 代次的重启会明确返回阻塞原因。

断开仿真机只断开桌面通信。选择新仿真机后只接收其遥测，已有实例配置依然要按目标重新核对。

## HIL 测试和数据采集

第二阶段提供以下 17 个工具。先用 `upper_wait_ready` 等待 `hil_ground`，从同一份结果取出 `simulator`、`instanceId`、`connection.sessionId` 和 `connection.hardwareUid`。参数写入、场景选择和 HIL 启动绑定这四项，并校验飞控仍落地上锁。仿真重启后重新读取当前会话。

| 工具 | 行为 |
|---|---|
| `upper_param_get`、`upper_param_snapshot` | 读取指定参数或最多 24 项参数的快照，返回当前值和 PX4 类型。 |
| `upper_param_set`、`upper_param_apply` | 用 `name`、`expected`、`value` 逐项核对后写入和回读。批量传 `changes`，最多 12 项，失败返回已生效项。用快照中的旧值和当前回读值构建恢复请求。实体和工具箱模式仍用 `upper_select_rc_source`。 |
| `upper_scene_list`、`upper_scene_status` | 查询上位机场景库和指定实例板端实际加载的场景版本。 |
| `upper_scene_sync` | 按 `sceneId` 安装或复用并选择场景包，可传 `spawnIndex`。返回 `requiresRestart` 时需重启辅助实例，再核对 ID、包版本、碰撞版本及相机和雷达状态。选择记录按机型保存。 |
| `upper_hil_reboot` | 停模、落地且上锁时，通过现有 PX4 会话重启飞控，等待同一硬件重新连接并核对启动时间。 |
| `upper_hil_start`、`upper_hil_status`、`upper_hil_stop` | 运行起飞、定高悬停、降落和上锁测试。启动需显式给 `dryRun`，测试高度默认 2 m、悬停 8 s。引擎按现有降落策略处理结束和终止，按本次 `id` 查询或停止。 |
| `upper_signal_read`、`upper_signal_sample` | 读取或有界采样已接收的 JSBSim 和 PX4 缓存。按实例取值，缺失或过期值返回空。 |
| `upper_sim_console` | 读取当前仿真机运行控制台的有界尾部。 |
| `upper_record_start`、`upper_record_status`、`upper_record_stop` | 按仿真机及实例写入上位机 `mcp-telemetry` 目录中的 JSONL。按返回的 `path` 停止，等待写入队列排空并返回丢弃计数。PX4 ULog 仍通过机载日志接口获取。 |

信号名使用 `sim.altitude_m`、`sim./position/h-agl-ft`、`px4.test/fc/relative-alt-m` 这类带来源的字段。采样工具按每秒 1～10 次读缓存，最多 30 秒，统计的是缓存读取结果。源数据更新比采样慢时，同一源样本可能被读到多次。需要逐帧数据时使用 JSONL 或飞控日志。

建议先获取板载日志列表基线，随后启动记录和 HIL 测试。落地上锁后完成记录、保存测试报告，重新列出机载日志并按日志 ID、大小和时间核对本次新增 ULog。下载完成以 `upper_get_status.logDownload` 的状态和实际文件为准。

## 兼容工具


| 工具 | 行为 |
|---|---|
| `upper_nsh_command` | 通过现有工具箱 NSH 执行一条非交互命令，返回输出及成功标记；未解锁、新鲜双向连接，与测试和参数操作互斥 |
| `upper_get_status` | 读取现有飞控/视景缓存、数据年龄、测试进度与最近调用；不追加飞控遥测请求 |
| `upper_load_scene` | 从本机 `.scene.json` 加载布局和内嵌模型，打开飞行视景并定位物体 |
| `upper_select_rc_source` | 使用工具箱按钮的切换流程，指定 `physical` 或 `toolbox`，返回飞控确认结果 |
| `upper_list_scripts` | 列出当前上位机构建内置的脚本 |
| `upper_get_script` | 读取指定内置脚本 XML |
| `upper_validate_script` | 解析 XML，不控制飞控 |
| `upper_start_test` | 使用当前工具箱实例与连接启动共享测试；显式指定 `dryRun` |
| `upper_stop_test` | 按测试 `id` 停止，等待现有退出策略完成 |
| `upper_get_report` | 读取已退出测试的结果，轨迹分页，每页最多 1000 点 |
| `upper_save_report` | 将完整记录保存到应用数据目录 `test-reports`，返回绝对路径 |

例如先调用 `upper_get_status` 核对缓存年龄、模型、实例、HIL 与上锁状态，然后用 `upper_validate_script({"script":"morphquad_complete"})` 校验当前构建内置的 MorphQuad 完整脚本。`upper_start_test({"script":"morphquad_complete","dryRun":true})` 只干跑；只有明确指定 `false` 才会进入现有 HIL 控制流程。也可以传 `source` XML，`source` 与 `script` 二选一。

MCP 启动默认采用 50 Hz、实时时钟及完整 RC 遥控器模拟，完成和中止均降落。主杆、油门、AUX 和开关统一走 `RC_CHANNELS_OVERRIDE → rc_update → SOURCE_RC`，不要求 HIL 专用固件接口。它不覆盖用户编辑的脚本，也不自动修改飞控参数；已有引擎的来源绑定、硬件 UID、HIL 与实例检查继续生效。所有脚本均不限制 `COM_RC_IN_MODE` 的取值。没有新增自定义固件检测。

## 装配中心

在桌面打开「组装车间」，也可以先调用 `upper_workshop_open({})`。工具操作当前车间项目，支持 WorkshopQuad、WorkshopArm、Voliro-T 和 W6。切换到飞行视景或模型编辑后，已打开的车间仍可接受请求。在顶部工程列表切换工程后，请重新调用 `upper_workshop_get` 读取当前版本。F450_PX4 使用单独的 SITL 试验流程。

| 工具 | 参数及结果 |
|---|---|
| `upper_workshop_open` | 打开车间并返回当前装配。首次进入沿用界面的本地自动同步。 |
| `upper_workshop_get` | 返回 `model`、`assembly`、`revision`、`sync`。经典项目另附安装点与可用桨叶，Voliro-T 另附模块，W6 另附组件和导线列表。 |
| `upper_workshop_list_parts` | 可传 `query`、`kind`、`offset`、`limit`。默认每页 20 条，最多 50 条。各工程共用装配模型库，包含会话中已导入的部件包。可用 `query: "装配工程"` 搜索五个整机。Voliro-T 和 W6 另附当前装配的组件与自装零件。 |
| `upper_workshop_compile` | 省略 `assembly` 时使用当前装配。返回校验后的报告及相对文件路径。传 `includeFiles: true` 可获取模型包的文本文件，包括 `assembly.json`。 |
| `upper_workshop_apply` | 提供当前 `revision` 和完整的 `assembly`。校验成功后更新车间并触发自动同步。返回新版本以及 `sync.status`。 |
| `upper_workshop_publish` | 提供当前 `revision`。完成当前版本的本地模型写入后返回模型、版本和带路径的同步消息。 |

可用 `upper_workshop_list_parts({"query":"Livox Mid-360","kind":"lidar"})` 查部件。编辑时，从 `upper_workshop_get` 复制 `assembly`，或取导出快照内的同名对象。经典项目的 `frame.items` 使用稳定的零件编号，`parent` 引用上游零件。`frame.poses` 顺序与 `mounts` 一致，安装点位置以 `frame.poses` 为准，前 14 项位置会同步到兼容字段 `offsets`。`prop` 是 `propellers` 的零基索引。`joints` 前三项为角度，末项为夹爪开度（mm）。Voliro-T 使用 `installed` 和 `parameters`，编译要求模块齐全。

Voliro-T 和 W6 的 `assembly.additions` 保存自装零件，格式与四旋翼 `frame.items` 相同，不使用动力组 `slot`。编号及 `parent` 只在自装零件内引用。机械臂新草稿用 `frame.bench: true` 标识底座上的自装零件。修改工程参数时保留这些字段，传入空数组会清空自装零件。

W6 的 `assembly.kind` 为 `w6`，`legMm` 是 200 到 270 之间的整数。编译时 `installed` 需包含 1 到 19 的全部组件编号，每项恰好一次。可用 `upper_workshop_list_parts({"kind":"wire"})` 查看线束，编译报告的 `harness.routes` 保存各段的端点、规格、长度及走线控制点。三维 GLB 随车间的「导出模型包」提供。

先用 `upper_workshop_compile` 检查候选数据，再把候选和读取到的版本交给 `upper_workshop_apply`。版本冲突时重新读取装配，重新合并变更。写操作遇到拖动或打开的车间对话框会返回错误，结束当前编辑后即可重新提交。同步状态为 `pending` 时可调用 `upper_workshop_publish` 等待落盘。发布使用应用数据目录或当前受管 PC 模型库，沿用对手工编辑文件的保护。运行中的实例需按原流程重载才能使用新模型。

## 共享操作规则

`upper_load_scene({"path":"/absolute/path/SLAM-villa.scene.json","focusObject":"SLAM 别墅"})` 使用上位机本地文件。文件上限为 140 MiB，通过场景和模型校验后替换当前布局。可省略 `focusObject`，此时优先定位首个可见的导入模型。加载成功返回 `name`、`objectCount`、`assetCount` 和 `focusedObject`。此工具只加载上位机视景。相机和雷达仍使用各自已同步的传感器场景包。

- 查看视景、查询状态、编辑本地模型不占有控制权。查询返回缓存年龄，断线缓存不会被当成实时状态。
- UI 与 MCP 共用一个测试引擎，已有测试时拒绝第二次启动。启动经过同一个 `beforeRun` 流程，关闭 NSH 并停止元数据加载；其他飞控操作忙碌时拒绝启动。
- 工具箱与视景可以查看并终止同一个测试。MCP 断开后，测试与上位机的主杆发送线程继续运行。
- 修改参数、重启、终端控制与测试控制需要互斥。不能让两套控制源同时修改同一架飞行器；界面原有写入限制继续生效。MCP NSH 复用现有交互终端，不打开原始 MAVLink 或独立设备连接。点击「取消命令」可中止当前执行。
- 停止必须给当前测试 `id`；过期 id 不会停止后来的测试。未在 5 秒内被界面领取的启动请求会失效，不会在界面恢复后突然执行。已领取但超时的控制请求不自动重试，先查询当前状态。
- 退出 MCP 适配器只断开客户端。正常退出上位机仍走现有测试退出策略；上位机崩溃或强杀时，原飞控失联保护仍负责处理。

## 连接与认证

上位机启动时分配 `127.0.0.1` 的随机 TCP 端口，生成 256 bit 随机令牌，并将端点元数据原子写入权限 `0600` 的文件。适配器只接受本机端点，逐次读取文件，因此上位机重启后无需重启适配器，不会重放控制指令。令牌不进入 MCP 工具结果或界面展示。

此 TCP 协议是适配器与上位机之间的私有桥接，不是 HTTP MCP 服务。对客户端暴露的是标准 stdio MCP，按行读写 JSON-RPC，仅向 stdout 输出协议消息。协议协商支持 `2025-11-25`、`2025-06-18`、`2025-03-26` 与 `2024-11-05`；未实现 MCP Apps、HTTP/SSE 或公网访问。

参考：[MCP stdio 规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)、[工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。

## 遥控器来源切换

- `upper_select_rc_source({"source":"toolbox"})` 选择工具箱模拟遥控器。飞控回读 `COM_RC_IN_MODE=1` 并确认主杆反馈后，工具箱持续发送零油门待机输入。
- `upper_select_rc_source({"source":"physical"})` 选择实体遥控器。工具箱停止模拟待机发送，等待飞控回读 `COM_RC_IN_MODE=0` 并确认实体遥控输入健康。

调用前在 PX4 工具箱建立双向 HIL 连接，选择正在运行的仿真实例，并确认飞控已上锁、测试和其他飞控操作已结束。工具箱窗口隐藏后也可以调用。成功返回 `selected`、`actual`、`ready` 和 `idleSending` 等字段。`selected` 和 `actual` 中，`0` 代表实体遥控器，`1` 代表工具箱模拟。切换超时后通过 `upper_get_status` 检查 `COM_RC_IN_MODE` 回读，并在工具箱查看输入就绪状态。

## NSH 命令

`upper_nsh_command({"command":"param show SYS_HITL","timeoutMs":10000})` 经主窗口路由到拥有连接的工具箱，复用同一个 Px4Shell、会话和 SYS/COMP。每次最多一条非交互命令、256 字符，超时 1～30 秒，输出最多 65536 字符并报告截断。返回 `succeeded` 来自命令后的唯一成功/失败标记，不伪造精确退出码。命令和回显也显示在工具箱 NSH 页。

测试、来源切换、参数/重启操作或另一条 NSH 命令进行中时拒绝执行；飞控已解锁、心跳过期、连接改变或终端没有回到空闲 `nsh>` 时也拒绝。超时不重放、不自动中断远端程序；显式 UI 取消只中断本次工具持有的命令。此前未被窗口领取的请求仍在 5 秒后失效。使用状态改变命令前应确认实际目标及任务授权。

新增工具需要运行包含此改动的上位机后端，并重新加载 stdio MCP 工具目录。已有对话若尚未发现新工具，可使用同一个 `tools/upper-mcp/server.py` 适配器与当前认证端点；它仍不拥有设备连接。

## 机载日志下载

`upper_list_logs({})` 沿用 PX4 工具箱日志页的连接优先级。优先使用在线的飞控 UDP 转发，再使用可用的仿真机 USB 链路。返回 `logs` 列表以及 SYS/COMP、连接会话和硬件 UID。通过仿真机 USB 读取时，`sessionId` 为 `null`。读取需要新鲜的上锁心跳，且与测试、NSH、参数、刷写等操作互斥。

从列表取出原始的 `id`、`size`、`time` 后调用：

```json
{"id":3,"expectedSize":24273822,"expectedTime":1795438296}
```

将以上对象传给 `upper_download_log`。下载前重新核对列表，返回 `jobId` 后在后台继续；不等待完整文件，也不弹保存对话框。`upper_get_status` 的 `logDownload` 返回状态、已接收字节 `received`、已落盘字节 `savedBytes`、总字节、平均 `bytesPerSecond`、预计 `remainingSeconds` 和最终文件路径。

`upper_cancel_log_download({"jobId":1})` 取消相应任务；界面“取消下载”同样有效。取消和失败清理未完成文件，任务不会自动重启。上位机退出或连接失效不保留可恢复下载。下载期间若飞控解锁、重启、UID 或连接会话改变，传输会停止。最终再次验证机载日志身份、完整字节覆盖及 ULog 文件结构，只有成功完成后才发布 `.ulg` 文件并加入工具箱日志库。

完成文件保存在应用数据目录 `px4-logs/<独立任务目录>/px4_log_<编号>.ulg`，目录由上位机生成，不接受远程传入目标路径。单个日志上限为 512 MiB。接收器处理乱序、重复和丢包，在数据空闲时逐段补传；不会同时发出多个互相覆盖的 PX4 `LOG_REQUEST_DATA` 范围。文件写入以不超过 64 KiB 的分块执行。

### 仿真机 USB 固件升级

固件升级的 USB 连接现在由仿真机拥有。`upper_firmware_status` 返回带 `simulator` 地址的目标；`upper_firmware_prepare` 支持 `source=simulator`（默认）和 `local`；`upper_firmware_start` 必须带当前 `selectionId`、`simulator`、`port`；`upper_firmware_cancel` 带升级任务 `id`，仅取消等待 Bootloader。完整步骤见 [PX4 工具箱](px4-toolbox.md#px4-固件升级)。安装新仿真机固件、重启上位机并重新连接 MCP 后生效。控制请求不得自动重试。
