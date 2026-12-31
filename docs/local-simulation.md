# 电脑端模型仿真

入口在 **本地配置 → 电脑端模型仿真**。

## 内置仿真

点击 **启用内置仿真**，退出并重新打开一次上位机。即使没有任务机，也可以使用安装包里的 JSBSim Realtime、模型库和 PX4 软件飞控。
无需选择工程/构建目录、填写 IP 或端口，也无需安装 Python。
Linux Beta 首次启动使用独立的本机仿真配置 `local-simulator-beta.json`，默认启用内置仿真，保留原有开发版和硬件连接配置。上位机以 `F210_lan.xml` 启动 F210，默认场景为「陆上场地 · 蒲城完整双叶片（SLAM 地标）」，出生点为巡检起降坪。不会自动解锁或起飞。切换机型时，先停止当前仿真，再从模型库选择机型，在实例 01 启动。
退出上位机时收尾模型日志并停止本次软件飞控及模型服务。

内置资源包含原生 JSBSim 运行程序、PX4、模型库、Python 标准运行环境及所需共享库。
Python 负责已有的 FTP、兼容 NSH 和服务监督；动力学与飞控计算仍由 C/C++ 进程执行。
当前发行目标为 x86-64 Linux。资源安装到当前用户的应用数据目录，无需管理员权限。
升级使用新的版本资源目录；模型编辑和日志保留在独立的工作目录。
首次会复制模型库，后续只补充缺失文件。上位机会将本机用户模型和传感器资源复制到工作目录，跳过已有的同名机型。后续修改可以通过原来的模型同步功能更新工作副本。

当前会话的连接目标固定，启用/停用或切换运行方式均在重新打开上位机后生效，页面会提示。
已有自定义配置自动按原方式读取，不会因升级切换到内置预设。
启用内置预设也保留原来的自定义目录、地址和端口，切回“自定义”即可继续编辑使用。
已有编辑器画布保持。全新空画布在服务就绪后自动打开 F210 模型。

| 内置连接 | 地址 |
| --- | --- |
| 模型控制 UDP | 127.0.0.1:15802 |
| 上位机遥测 UDP | 127.0.0.1:5801，已占用时自动选择空闲端口 |
| 模型文件 FTP / 兼容 NSH | 127.0.0.1:2121 / 2323 |
| PX4 HIL 接收 / 模型执行器接收 | 127.0.0.1:14561 / 14560 |
| PX4 工具箱数据 | 127.0.0.1:14553 |
| MID-360 命令 UDP | 127.0.0.2:56100 |
| 摄像头 MJPEG | 127.0.0.1:8088，默认端口占用时尝试 18088 |

F210 使用机架 4001 和 PX4 实例 0。F450 示例保留 `3010_jsbsim_quadrotor_x`。上位机读取模型目录 `px4.params.json` 的默认配置，根据 `SYS_AUTOSTART` 选择内置机架，应用支持的分配、输出和多旋翼控制参数。每个模型的飞控工作目录独立。没有匹配机架时只运行模型，服务日志会给出提示。
软件飞控页可查看自动启动的进程、日志和停止状态。
端口占用、组件缺失或进程退出会显示具体错误，不会改连外部仿真机，也不会结束其他应用的进程。
“服务已就绪”表示模型和文件服务可用。选中内置软件飞控时还会检查 PX4 进程。飞控的数据回传、解锁条件和飞行稳定性需要单独确认。

## 在实例 01 选择飞控

使用原有的 **仿真 → 实例 01 HIL 端口**。选好模型后按下表设置，点击 **保存实例 01 覆盖**，再启动或重新运行。暂停后继续会沿用当前接口。

| 目标 | USB 飞控端口 | 使用独立 HIL 端口 | 连接方式 |
| --- | --- | --- | --- |
| 内置软件飞控 | 留空 | 不勾选 | 内置 PX4 通过 simulator_mavlink 接收模型时钟和传感器。F210 使用机架 4001 |
| USB 飞控 | 选择电脑上的 ttyACM 编号 | 关闭 | 执行器、传感器和 GPS 共用指定串口。确认飞控已配置 HIL，串口可读写且没有被其他程序占用 |
| UDP 飞控 | 留空 | 勾选 | 执行器输入填写电脑的监听 IPv4 和端口，HIL_SENSOR 和 HIL_GPS 分别填写飞控接收 IPv4 和端口 |

例如本机 UDP 回环可以监听 `127.0.0.1:17460`，向 `127.0.0.1:17461` 发送传感器、向 `127.0.0.1:17462` 发送 GPS。飞控向 17460 回传执行器。两个输出也可指向同一个飞控端口。输入可用 `0.0.0.0` 监听，输出必须填具体的目标地址。

启动 USB 或 UDP 时，上位机会停止本次会话自动启动的 PX4。指定串口不可用时报告错误，不会自动换用其他飞控。重新选择内置软件飞控会按模型启动新进程。软件飞控随模型重载重置锁步时钟。原生仿真通道不持续发送常规心跳，判断其连接时可检查执行器回传频率和工具箱端口 14553 的 PX4 心跳。

内置、自定义和任务机各自保存接口选择，实例覆盖不改模型 XML。自定义引擎在两项都不选时沿用本地配置里的 HIL 目标，不代为启动 PX4。自定义引擎使用实例覆盖需要 `--capabilities` 包含 `hil_interfaces=1` 并使用配套的 PC 服务。

## 用 F210 查看本地 MID-360

1. 启用内置仿真并重启上位机。安装包自带 F210、PX4 机架 4001 的参数和 MID-360 扫描表 `mid360.csv`，无需先导入用户模型。
2. 新工作区自动载入蒲城地图。已有工作区保留原来的 F210 启动选择。若要切换，先停止当前仿真，选择 F210，在飞行视景中选内置蒲城场景和「巡检起降坪」，点击「设为仿真机启动场景」再启动。
3. 按模型默认初始条件启动，检查本机服务日志中的 `MID-360 ready` 和场景版本。旧 F210 的三个起落架接地点若都位于机体 Z = −0.5 ft，本地场景初始化时会在内存中校正为 +0.5 ft。机型文件和原传感器地址保持不变。
4. 使用随包的传感器查看器，将雷达设为 `127.0.0.2`，接收网口设为 `127.0.0.1`。只保留一个点云接收端。安装 Debian 包后，可用 Python 3.10 或更新版本打开查看器。

```sh
python3 "/usr/lib/JSBSim Visual Editor/builtin-simulation/sensor_viewer/viewer.py" --lidar 127.0.0.2 --local-ip 127.0.0.1
```

源码版在上位机工程目录运行同一条命令时，将脚本路径替换为 `../jsbsim_realtime/Tools/sensor_viewer/viewer.py`。摄像头地址以服务日志为准。

## 自定义运行

在“运行方式”选择 **自定义 · 目录与连接参数**，继续使用已有 JSBSim 工程和 PC 构建。
需要先编译 `jsbsim_realtime/boards/pc/x86_64/pc.sh build`，填写工程和构建目录及 HIL 目标，保存后重新打开上位机。
自定义运行服务等待用户从仿真菜单选择模型/脚本，不自动启动 PX4。
可在软件飞控页选择自己的 PX4 构建目录与参数，或连接外部飞控。
关闭电脑端模型仿真后，下次启动使用原有的开发板连接。

原有“允许写入仿真机模型”选项同样控制本机模型库写入；当前仅支持实例 01。
本机服务启用时暂停开发板发现与开发板 USB 管理通道。实例指定的 USB 飞控由本机引擎直接访问。

## 开发和发行打包

开发环境先生成一次资源，普通用户的安装包已包含这些内容：

```sh
npm run prepare:simulation
```

资源生成器优先使用启用 MuJoCo 的 `jsbsim_realtime/build/pc-mujoco`，否则使用 `jsbsim_realtime/build/x86_64`。打包前增量构建原生程序，检查桌面模式、场景库、MID-360、网络摄像头及 MCAP 能力。PX4 默认来自工作区 `build/px4_sitl_default`，缺少该构建时可沿用上次打包的 PX4。显式指定的路径无效时直接报错。
构建发行包前会自动执行该步骤。普通用户启动时不编译，也不联网下载。
支持 `scripts/package_builtin_simulation.py --project ... --px4-build ...` 供发行构建使用其他源码/构建。
生成资源位于 `src-tauri/resources/builtin-simulation`，由 Tauri 资源映射随包分发。
二进制构建目录及 Python 打包环境属于发行构建机，运行时不依赖它们的绝对路径。
生成器只修改资源副本，不修改原工程或用户模型库；复制的许可证放在资源的 `licenses` 目录。

常用验证命令如下。

```sh
cargo test --manifest-path src-tauri/Cargo.toml --test local_sim --test local_sim_target --offline
cargo test --manifest-path src-tauri/Cargo.toml --test local_sim real_payload_runs_after_relocation_without_system_python_packages --offline -- --ignored
node --experimental-websocket tests/local-simulation-ui.mjs
node --experimental-websocket tests/local-hil-ui.mjs
npx tsc --noEmit
npm run build
```

在 Linux 主机上，可以单独运行回环集成测试。它使用临时工作目录和空的用户模型库，要求本机服务、PX4 和雷达端口空闲。可将 `JSBSIM_TEST_SCENE` 设为包含 manifest.json、碰撞网格和 GLB 的场景包目录，追加指定场景测试。设置 `JSBSIM_TEST_OUTPUT` 为新的空目录可保存 100 ms 点云样本。

增加环境变量 `JSBSIM_TEST_INTERFACES=1` 后，还会验证 UDP 双向数据、USB 虚拟串口、串口不存在时的报错和切回软件飞控。该测试需要 cc、Python 3 和 pymavlink，并使用 UDP 14553 读取 PX4 状态。测试子进程将 ttyACM31 映射到测试专用 PTY，不访问真实飞控。可将 `JSBSIM_TEST_PAYLOAD` 指向安装包解出的 `builtin-simulation` 目录以测试实际交付资源。

从上位机工程根目录运行以下命令。第一步从场景库导出传感器文件和出生点，第二步用空用户库验证默认蒲城场景和重新同步。若已修改蒲城场景，先核对场景版本、坐标和测试断言，再将导出的 `pucheng-two-blades-slam.zip` 放入 `packaging/`，运行 `npm run prepare:simulation`。打包过程校验场景源文件及传感器文件的摘要。

```sh
out=$(mktemp -d)
node --experimental-websocket tests/scene-library-ui.mjs "$out"
JSBSIM_TEST_SCENE="$out/pucheng-two-blades-slam" JSBSIM_TEST_SECONDS=30 \
cargo test --offline --manifest-path src-tauri/Cargo.toml --test local_sim packaged_f210_local_session -- --ignored --nocapture --test-threads=1
```
