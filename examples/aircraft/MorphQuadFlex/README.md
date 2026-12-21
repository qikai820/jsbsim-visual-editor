# MorphQuadFlex

本地独立模型，基于 6.8 kg、α 和 β 行程 ±160° 的 MorphQuad 工程。保留原来的八台电机、舵机延迟、限速、标定表和 5 Ah 电池。主入口为 [MorphQuadFlex.xml](aircraft/MorphQuadFlex/MorphQuadFlex.xml)。工程使用本机 jsbsim_realtime 的电机、电池和尾流扩展。

## 动力学

[BoardActuators.xml](aircraft/MorphQuadFlex/BoardActuators.xml) 给出 α 驱动端 s 和 β 角。新增的 [CFrameDynamics.xml](aircraft/MorphQuadFlex/CFrameDynamics.xml) 每步独立求解四个 C 框。[GimbalVectoring.xml](aircraft/MorphQuadFlex/GimbalVectoring.xml) 用变形后的实际外框角代替 s。每组两桨的桨心按实际 α、β 一起旋转，两桨中点随 C 框弯曲平移。推进器的 moving-hub 元素让 JSBSim 用每帧更新的桨心计算共轴干扰、跨框尾流、桨盘来流和地效。模型通过 external_reactions 把运动质量的附加力矩传给机身。

FRD 机体系中，令 a 为外框实际转角，u 为 β 轴中点沿板法向的位移，e = (cos a, 0, sin a) 沿 β 轴向前，w = (−sin a, 0, cos a) 为向下法向。两个支点沿法向的小变形约为 u ± b(a−s)。前排重端朝后，后排重端朝前。M1、M2、M3、M4 对应右前、左前、左后、右后。

    h = ± b (m_servo − m_opposite)
    m u'' + h a'' + c u' + k u = m G·w − T cos β
    h u'' + J a'' + cθ (a' − s') + kθ (a − s) = h G·w

h 在前排取负，在后排取正。G 取上一物理步的负比力，即重力减去平动加速度。T 为该组上下两台电机的实际推力之和。两式使用隐式中点法，步长来自 simulation/dt。上一物理步的带符号轴向载荷用于估计受拉和受压的刚度变化，变化限幅 ±10%。阻尼比保持常数。无 Roll 开关、定时触发和正弦激振。

每个模块的等效质量一阶矩改变量为 m u w + h (e − e₀)。其与 G 的叉积给出质心移动项。机身还承受相对运动的惯性反作用，包括转动、切向、向心和横向变形加速度。平移动力学仍使用整机质心，避免重复计入内力。总质量和名义机体惯量已包含这些零件，保持不变。

## 参数

所有参数位于 fcs/cframe/ 下。数值应在启动前设置，尤其不要在有挠度的状态瞬时切换刚柔。计算要求 m J 大于 h²。

| 属性 | 初值 | 依据 |
|---|---:|---|
| servo-kg / opposite-kg | 0.080 / 0 | 80 g 作为净差上界。对端若有 20 g 对应净差 60 g，填 0.020 |
| half-span-m | 0.209 | 按图估算两支点相距 418 mm |
| moving-kg / j-kgm2 | 0.65 / 0.010 | 单框等效质量和绕 α 的惯量，待辨识 |
| bend-npm / twist-nmprad | 2450 / 107 | 5 mm 碳板曲梁估算的较软一端 |
| bend-zeta / twist-zeta | 0.06 / 0.06 | 两个坐标各自的阻尼比假设 |
| bend-prestress / twist-prestress | 0.00203 / 0.00105 | 每牛顿轴向拉力引起的相对刚度增量，曲梁估算 |
| flex / reaction / inertia | 1 / 1 / 1 | 依次控制柔性、全部附加力矩、附加力矩中的惯性部分 |

只改变偏心时保持 m、J 固定，表示相同总质量在两端重新分配。安装配重会同时改变总质量和惯量，不能直接套用这个对照。将 flex 和 reaction 都设为 0 时仅保留刚性云台几何。只将 flex 设为 0 仍然会计算刚性随动部件的反作用。

重点观察 fcs/cframe/bend-m[i]、twist-rad[i]、actual-alpha-rad[i]、axial-n[i]、first-kgm[i] 及合成的 l-nm、m-nm、n-nm，其中 i 为 0 至 3。控制端的 fcs/gimbal-outer-rad[i] 仍是 α 舵盘角。默认无预载等效固有频率约 9.66 和 17.02 Hz，闭环频率可以不同。

用 `python3 generate_cframe.py` 重建 XML。若直接在 XML 改了参数，重建时会用脚本的默认值覆盖。此模型尚未辨识舵机力矩饱和、齿隙、β 输出轴自身柔性、各连接件刚度和随动质量引起的完整时变惯量，也未解完整的机身与框架双向多体惯性耦合。刚性情况对舵盘角做二阶差分，易放大限速拐点。大振幅时不宜用该结果估计结构强度。

## 离线复算

本机默认使用相邻目录的 PX4-Autopilot 和 jsbsim_realtime、已有的 PX4 生成头文件及 C++17。其他布局可传 --px4、--px-build、--js。build.py 复用 PX4 主机测试的参数及注册桩，直接编译控制器和分配器。测试程序在工作目录建立模型副本并移除输入、输出、相机及雷达，不连接飞控。运行需要 Python 3 和 NumPy。bank63.dat 为实飞的滚转参考角、角速度和角加速度，单位 rad、rad/s、rad/s²，仅重新提取时需要 pyulog。

```bash
cd /home/qikai820/src/jsbsim-visual-editor/examples/aircraft/MorphQuadFlex
work="$(mktemp -d)"
python3 test/build.py "$work"
python3 test/run.py "$work" --only original flex_80 sweep90_original sweep90 v175_original v175_flex --seeds 8
JSBSIM_DEBUG=0 "$work/static-frame" "$work/sim-0-0-1-12.5"
```

省略 --only 可跑全部 45 个配置，默认共 325 次，自动生成 summary.csv 并保留每种配置第一条轨迹。--keep 保留所有逐帧 CSV，需约 2.5 GB 空间。可用 `python3 test/reference.py /path/to/log.ulg` 根据同一份 #63 日志重建 bank63.dat。仿真以原生控制器和真值状态闭环，不能等同于完整固件与估计器的 HIL。

在当前模型上，若套用历史 HIL 的部分参数，水平阶段也可能出现振荡。尚未完成板端验证，保留此版本用于离线辨识。

## 侧飞制动与定点回归

在上面编译的工作目录里执行以下命令。第一条运行横移测试。第二条可选，还会读取一段 114 秒的 N/E 指令。每次运行会重写工作目录中的 `side_hold.csv`。

```bash
python3 test/side_hold.py "$work" --seeds 4 --keep
python3 test/side_hold.py "$work" --seeds 4 --keep --track /path/to/input157.dat
```

本测试在主机进程内开启 `CA_MQ_SIDE_EN`，悬停推力 0.5，电机与舵机预测时间常数分别为 100 和 35 ms，关闭水平输出陷波。每个种子都使用动态电池和固定 20.5 V 各跑一遍。2–12 秒平滑滚转至目标角，之后不切回普通模式。

- 横移测试选 83° 和 ±90°，估计安装偏差分别为 0°、4°。20 秒目标东移 6 m，30 秒回原点，评估 55–75 秒。
- 指令文件用空格分隔，每行依次为相对秒、北东位置、北东速度、北东加速度，使用 SI 单位，100000 代表该字段未设置。首行时间应不大于零。仿真第 14 秒开始逐条保持指令，末尾 48.32 秒须为固定位置。测试 82.73° 和 ±90°，安装偏差 4°，评估 79.68–128 秒。
- 回归筛查要求跑满全程，保持段水平误差峰值小于 0.5 m，估计滚转和俯仰误差峰值各小于 2°。沿用 `run.py` 的横滚波动筛查，若 0.5 秒窗内滤波后机体横滚角速度标准差连续 0.25 秒超过 15°/s，记一次触发。程序分别记录保持段和到达目标角后的整个过程。保持不通过或到角后有触发，均以非零状态退出。以上阈值只用于离线比较。
