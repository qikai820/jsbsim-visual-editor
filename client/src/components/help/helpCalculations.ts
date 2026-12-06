import type { HelpTopic } from './helpTopics';
import type { CalculationDetails } from './calculationDetails';
import { aircraftCalculationDetails } from './aircraftCalculationDetails';
import { expressionCalculationDetails } from './expressionCalculationDetails';
import { signalCalculationDetails } from './signalCalculationDetails';

interface Calculation {
  source: string;
  formula?: string;
  zh?: string;
  en?: string;
}

const math = 'jsbsim_realtime/src/math/';
const model = 'jsbsim_realtime/src/models/';
const fcs = model + 'flight_control/';
const io = 'jsbsim_realtime/src/input_output/';
const nuttx = 'jsbsim_realtime/platforms/nuttx/src/jsbsim/';

const expressionFormulas: Readonly<Record<string, string>> = {
  value: 'y = constant', property: 'y = property[path]', function_ref: 'y = property[function_name]',
  product: 'y = x₁ × x₂ × … × xₙ', sum: 'y = x₁ + x₂ + … + xₙ', difference: 'y = x₁ − x₂',
  quotient: 'y = x₁ / x₂', pow: 'y = base ^ exponent', abs: 'y = |x|',
  sin: 'y = sin(x)', cos: 'y = cos(x)', tan: 'y = tan(x)',
  asin: 'y = asin(x)', acos: 'y = acos(x)', atan: 'y = atan(x)', atan2: 'angle = atan2(Y, X)',
  sqrt: 'y = √x', exp: 'y = eˣ',
  gt: 'y = (a > b) ? 1 : 0', lt: 'y = (a < b) ? 1 : 0',
  ge: 'y = (a ≥ b) ? 1 : 0', le: 'y = (a ≤ b) ? 1 : 0',
  eq: 'y = (a = b) ? 1 : 0', nq: 'y = (a ≠ b) ? 1 : 0',
  ifthen: 'y = condition ? true_value : false_value', switch: 'y = values[floor(index + 0.5)]',
  min: 'y = min(x₁, …, xₙ)', max: 'y = max(x₁, …, xₙ)', avg: 'y = (x₁ + … + xₙ) / n',
  mod: 'y = trunc(a) % trunc(b)', and: 'y = x₁ AND … AND xₙ', or: 'y = x₁ OR … OR xₙ', not: 'y = 1 − x  (x ∈ {0, 1})',
  fraction: 'y = x − trunc(x)', integer: 'y = trunc(x)',
  toradians: 'rad = deg × π / 180', todegrees: 'deg = rad × 180 / π',
  random: 'y = mean + stddev × N(0, 1)', urandom: 'y = (upper + lower)/2 + (upper − lower)/2 × u',
  pi: 'y = π ≈ 3.141592653589793', roundmultiple: 'y = round(x / step) × step',
};

const lookup: Calculation = {
  source: math + 'FGTable.cpp · FGTable::GetValue',
  formula: 't = (x − x₀) / (x₁ − x₀)\ny = y₀ + t × (y₁ − y₀)',
  zh: '一维表在相邻断点间线性插值。二维表沿行、列各插值一次，三维表再沿第三轴插值。输入越界时使用各轴边界值。',
  en: 'A 1D table interpolates linearly between adjacent breakpoints. A 2D table interpolates along rows and columns, and a 3D table interpolates between the resulting slices. An out-of-range coordinate uses the boundary value.',
};

const lag: Calculation = {
  source: fcs + 'FGFilter.cpp · CalculateDynamicFilters, Run',
  formula: 'd = 2 + Δt × c1\na = Δt × c1 / d\nb = (2 − Δt × c1) / d\ny[n] = a × (x[n] + x[n−1]) + b × y[n−1]',
  zh: 'Δt 是当前通道的执行步长（秒）。c1 是一阶滤波器极点系数，正值时连续模型时间常数为 1/c1。状态更新后才应用输出限幅。',
  en: 'Δt is the channel timestep in seconds. A positive c1 gives a continuous-model time constant of 1/c1. The filter updates its history before clipping the output.',
};

const signal: Readonly<Record<string, Calculation>> = {
  function: { source: math + 'FGFunction.cpp · FGFunction::GetValue', formula: 'y = f(property₁, property₂, …)',
    zh: '结果由函数中的运算树决定。属性节点按路径读取当前值，常数节点直接返回设定值。', en: 'The expression tree determines the result. Property nodes read the current value by path, and constants return their configured values.' },
  fcs_function: { source: fcs + 'FGFCSFunction.cpp · Run', formula: 'y = f(properties)\ny = x × f(properties)   [<input>]',
    zh: 'XML 配置了 <input> 时，源码会把表达式结果再乘以该输入，再应用 clipto。', en: 'When XML supplies <input>, the runtime multiplies the expression result by that input before applying clipto.' },
  aero_table: lookup,
  summer: { source: fcs + 'FGSummer.cpp · Run', formula: 'y = clipto(bias + Σ(sᵢ × xᵢ))',
    zh: '输入路径有前置负号时 sᵢ = −1，否则 sᵢ = 1。clipto 为可选限幅。', en: 'A leading minus sign on an input path sets sᵢ to −1. Otherwise it is 1. Clipping is optional.' },
  pure_gain: { source: fcs + 'FGGain.cpp · Run', formula: 'y = clipto(gain × x)',
    zh: 'gain 可由数值或属性提供。配置 clipto 时，增益计算完成后执行输出限幅。', en: 'Gain can be supplied by a number or property. When clipto is configured, the result is clipped after multiplication.' },
  scheduled_gain: { source: fcs + 'FGGain.cpp · Run', formula: 'y = clipto(gain × table(schedule) × x)',
    zh: 'gain 是额外倍率。table 用工况属性查询调度倍率，两个倍率共同作用于输入。', en: 'Gain is an additional multiplier. The lookup table provides a scheduling factor, and both multiply the input.' },
  pid: { source: fcs + 'FGPID.cpp · FGPID, Run',
    formula: 'D[n] = (e[n] − e[n−1]) / Δt   [or pvdot]\nI[n] = I[n−1] + ki × Δt × A[n]\nA[n] (rect) = e[n]\nA[n] (trap) = (e[n] + e[n−1]) / 2\nA[n] (ab2) = 1.5 × e[n] − 0.5 × e[n−1]\nA[n] (ab3) = (23e[n] − 16e[n−1] + 5e[n−2]) / 12\ny (parallel) = clipto(kp × e[n] + I[n] + kd × D[n])\ny (standard) = clipto(kp × (e[n] + I[n] + kd × D[n]))',
    zh: 'Δt 是通道执行步长。ki 的 type 可选 rect、trap、ab2 或 ab3，未指定时为 ab2。设置 pvdot 后直接用该属性作微分值。|trigger| ≥ 10⁻⁶ 时暂停积分，trigger < 0 时清零积分状态。',
    en: 'Δt is the channel timestep. The ki type may be rect, trap, ab2, or ab3, with ab2 used by default. The pvdot property supplies the derivative when present. |trigger| ≥ 10⁻⁶ freezes integration, and a negative trigger resets the accumulator.' },
  integrator: { source: model + 'FGFCS.cpp · integrator / FGPID::Run',
    formula: 'I[n] = I[n−1] + c1 × Δt × (x[n] + x[n−1]) / 2',
    zh: '源码要求 c1，并将它转换为 PID 的 ki。上式对应默认梯形积分。Δt 是通道执行步长，初始输入历史为零。',
    en: 'The runtime requires c1 and converts it to the PID ki. The formula shows the default trapezoidal rule. Δt is the channel timestep, with zero initial input history.' },
  bias: { source: model + 'FGFCS.cpp · channel component dispatch / FGSummer::Run', formula: 'y = x + bias',
    zh: '当前仿真内核通过 summer 的 bias 参数实现这项运算。独立 <bias> 不是内核识别的通道标签，可使用一个输入的 summer 实现此计算。',
    en: 'The current runtime implements this operation as the bias parameter of summer. To perform it in a channel, configure a summer with one input and a bias.' },
  constant: { source: 'jsbsim-visual-editor/src-tauri/src/xml_generator.rs · channel item serialization', formula: 'y = constant',
    zh: '保存 XML 时编辑器将常数编译为含固定 <value> 的 fcs_function。', en: 'The editor saves a Constant as an fcs_function containing a fixed <value>.' },
  switch: { source: fcs + 'FGSwitch.cpp · Run', formula: 'y = test[first_true].value\ny = default.value   [no matching test]',
    zh: '条件按 XML 顺序检查，先匹配的 test 获胜。value 可用常数或属性，输出仍可配置延迟和限幅。', en: 'Tests are evaluated in XML order. Each value may be a constant or property. Delay and clipping can be configured on the output.' },
  deadband: { source: fcs + 'FGDeadBand.cpp · Run', formula: 'h = width / 2\ny = clipto(gain × sign(x) × max(|x| − h, 0))',
    zh: 'width 是死区的全宽。增益乘在越出死区的超出量上。', en: 'Width is the full deadband width. Gain multiplies the amount outside the deadband.' },
  actuator: { source: fcs + 'FGActuator.cpp · Run, RateLimit',
    formula: 'Δx = x − limit_memory\nrate_out = limit_memory + clamp(Δx, −rate_down × Δt, rate_up × Δt)',
    zh: '公式对应同时设置升、降速率限制时的速率限制阶段。正常链路按滞后、速率限制、死区、迟滞、偏置、延迟、输出限幅执行。未设置某一侧速率时，该方向不做速率限制。',
    en: 'This formula applies to the slew-limit stage with both rates configured. The normal chain applies lag, slew limiting, deadband, hysteresis, bias, delay, and output clipping in that order. An unset rate leaves that direction unrestricted.' },
  aerosurface_scale: { source: fcs + 'FGGain.cpp · Run',
    formula: 'zero_centered:\n  x > 0: y = gain × x/domain_max × range_max\n  x < 0: y = gain × x/domain_min × range_min\n  x = 0: y = 0\notherwise:\n  y = gain × (range_min + (x − domain_min) × (range_max − range_min) / (domain_max − domain_min))',
    zh: 'zero_centered 默认开启，正负两侧分别映射。关闭后使用整段线性关系。输入超出 domain 时会沿公式外推；可用 clipto 限制最终输出。',
    en: 'The default zero_centered mode maps each side separately. Turning it off uses a single linear map. Inputs outside the domain are extrapolated. Use clipto to bound the final output.' },
  kinematic: { source: fcs + 'FGKinemat.cpp · Run', formula: 'rate[i] = (position[i] − position[i−1]) / time[i]\nΔposition = rate[i] × Δt_segment',
    zh: 'time 是当前两档之间的行程时间。剩余步长可继续经过下一档。时间为 0 时直接到达目标；默认将输入乘以最后一档的位置后再夹紧。',
    en: 'Time is the travel time between the two detents. A timestep can continue into another interval. Zero time moves directly to the target. By default the input is scaled by the last position before clamping.' },
  angle: { source: fcs + 'FGAngles.cpp · Run',
    formula: 'δ = target − source\nθ = acos(clamp(cos(δ), −1, 1))\ny_rad = sin(δ) ≥ 0 ? θ : −θ',
    zh: '先将 source 和 target 转换为弧度。若输出配置为度，则乘以 180/π。',
    en: 'Source and target are first converted to radians. If the output is configured in degrees, the result is multiplied by 180/π.' },
  lag_filter: lag,
  lead_lag_filter: { source: lag.source, formula: 'd = 2c3 + Δt × c4\na = (2c1 + Δt × c2)/d\nb = (Δt × c2 − 2c1)/d\nc = (2c3 − Δt × c4)/d\ny[n] = a × x[n] + b × x[n−1] + c × y[n−1]',
    zh: '连续传递函数的分子为 c1·s+c2，分母为 c3·s+c4。源码按通道步长进行双线性离散化。', en: 'The continuous numerator is c1·s+c2 and the denominator is c3·s+c4. The runtime applies the bilinear transform at the channel timestep.' },
  second_order_filter: { source: lag.source, formula: 'h = Δt\nd = 4c4 + 2c5h + c6h²\na = (4c1 + 2c2h + c3h²)/d\nb = (2c3h² − 8c1)/d\nc = (4c1 − 2c2h + c3h²)/d\np = (2c6h² − 8c4)/d\nq = (4c4 − 2c5h + c6h²)/d\ny[n] = a·x[n] + b·x[n−1] + c·x[n−2] − p·y[n−1] − q·y[n−2]',
    zh: '连续传递函数的分子为 c1·s²+c2·s+c3，分母为 c4·s²+c5·s+c6。应配置非零离散分母 d。', en: 'The continuous numerator is c1·s²+c2·s+c3 and the denominator is c4·s²+c5·s+c6. Configure coefficients that keep the discrete denominator d nonzero.' },
  washout_filter: { source: lag.source, formula: 'd = 2 + Δt × c1\na = 2/d\nb = (2 − Δt × c1)/d\ny[n] = a × (x[n] − x[n−1]) + b × y[n−1]',
    zh: '对应一阶高通 s/(s+c1)。对恒定输入，差分项归零。', en: 'This corresponds to the first-order high-pass s/(s+c1). The input difference is zero once the input is constant.' },
  sensor: { source: fcs + 'FGSensor.cpp · ProcessSensorSignal', formula: 'drift[n] = drift[n−1] + drift_rate × Δt\ny = (x_filtered + noise + drift) × gain + bias   [configured stages]',
    zh: '未配置增益时跳过乘法。源码按顺序应用滞后、噪声、漂移、增益、偏置、延迟、量化和限幅。百分比噪声按当前值缩放。',
    en: 'The gain multiplication is skipped when gain is unset. The code applies lag, noise, drift, gain, bias, delay, quantization, and clipping in order. Percent noise scales with the current value.' },
  gyro: { source: fcs + 'FGGyro.cpp · Run', formula: 'x = (R_mount × ω_body)[axis]',
    zh: '从机体角速度选取安装坐标系中的测量轴，再应用传感器误差链。', en: 'Rotate the body angular rate into the mounting frame, select the measured axis, then apply the sensor error chain.' },
  accelerometer: { source: fcs + 'FGAccelerometer.cpp · Run', formula: 'x = (R_mount × (a_body + ω̇ × r + ω × (ω × r)))[axis]',
    zh: 'r 是相对当前重心的安装位置，ω 是源码使用的惯性角速度。旋转和取轴之后应用传感器误差链。', en: 'r is the mount position relative to the current CG, and ω is the inertial angular rate used by the code. The sensor error chain is applied after rotation and axis selection.' },
  magnetometer: { source: fcs + 'FGMagnetometer.cpp · Run', formula: 'x = (R_mount × R_local_to_body × B_local)[axis]',
    zh: '局部磁场先转到机体系，再按安装姿态旋转并选轴。', en: 'The local magnetic field is converted to body coordinates, rotated by the mount orientation, and projected onto the requested axis.' },
  waypoint_distance: { source: math + 'FGLocation.cpp · GetDistanceTo / FGWaypoint::Run', formula: 'distance = Geodesic.Inverse(source_lat, source_lon, target_lat, target_lon).distance',
    zh: '采用模型椭球上的测地线距离，按配置输出 ft 或 m。', en: 'The runtime uses a geodesic on the model ellipsoid and returns it in feet or meters.' },
  waypoint_heading: { source: math + 'FGLocation.cpp · GetHeadingTo / FGWaypoint::Run', formula: 'heading = Geodesic.Inverse(source_lat, source_lon, target_lat, target_lon).initial_azimuth',
    zh: '取椭球测地线的起始方位角，按配置输出 rad 或 deg。', en: 'The initial azimuth of the ellipsoidal geodesic is returned in radians or degrees.' },
  source: { source: 'jsbsim-visual-editor/client/src/utils/signalGraph.ts · extractInputSignals', formula: 'x = property[input_path]' },
  sink: { source: fcs + 'FGFCSComponent.cpp · SetOutput', formula: 'property[output_path] = y' },
};

const mass: Calculation = { source: model + 'FGMassBalance.cpp · Run',
  formula: 'W = W_empty + ΣW_point + W_fuel + W_gas + W_children\nr_cg = (W_empty·r_empty + Σ(W_point·r_point) + M_tanks + M_gas) / W',
  zh: 'W 用 lb，结构位置用 in，M 是重量乘结构位置的矩。空重和空机重心作为基础项，集中质量进入加权和。',
  en: 'W is in lb, structural positions are in inches, and each M is a weight moment. Empty weight and empty CG supply the base terms. Point masses enter the weighted sum.' };

const viztra: Calculation = { source: io + 'FGViztraUdpOutput.cpp · Print', formula: '(north, east, down) = (property[n_path], property[e_path], property[d_path])',
  zh: '三个模型属性以米读出，输出类型决定使用 JSON 字段或固定长度 QGC 帧。',
  en: 'The three model properties are read in meters. The output type selects JSON fields or the fixed-length QGC frame.' };

const aircraft: Readonly<Record<string, Calculation>> = {
  fuselage: mass, point_mass: mass,
  inertia: { source: model + 'FGMassBalance.cpp · Run, GetPointmassInertia',
    formula: 'J_total = J_empty + J_shift(empty) + J_point + J_tanks + J_gas\nJ_shift = m × ((r · r)I − r rᵀ)',
    zh: '界面中的 Ixx/Iyy/Izz 填入基础惯量。平行轴项使用相对当前重心的机体坐标，m 用 slug，r 用 ft。',
    en: 'Ixx/Iyy/Izz populate the base inertia. The parallel-axis term uses the body-frame offset from the current CG, with mass in slugs and distance in feet.' },
  wing: { source: model + 'FGAircraft.cpp · Load, bind / FGAerodynamics::Run',
    formula: 'metrics/Sw-sqft = wingarea\nmetrics/bw-ft = wingspan\nmetrics/cbarw-ft = chord\naero/qbar-area = q̄ × wingarea',
    zh: '源代码按 XML 的单位转换后绑定这些属性。面积和弦长是气动函数的输入，具体比例由函数定义。',
    en: 'The geometry is converted from the XML units and bound to these properties. Aerodynamic functions decide how to use area and chord.' },
  htail: { source: model + 'FGAircraft.cpp · Load, bind', formula: 'metrics/Sh-sqft = htailarea\nmetrics/lh-ft = htailarm',
    zh: '面积以 ft²、力臂以 ft 对模型属性公开。气动函数可引用这些值。', en: 'Area is exposed in ft² and arm in feet for aerodynamic functions to use.' },
  vtail: { source: model + 'FGAircraft.cpp · Load, bind', formula: 'metrics/Sv-sqft = vtailarea\nmetrics/lv-ft = vtailarm',
    zh: '面积以 ft²、力臂以 ft 对模型属性公开。气动函数可引用这些值。', en: 'Area is exposed in ft² and arm in feet for aerodynamic functions to use.' },
  aero_coefficients: { source: model + 'FGAerodynamics.cpp · Run', formula: 'axis_value = Σ function_i()\nL = CL × q̄ × S   [example function]',
    zh: 'JSBSim 对每个轴的函数输出求和。若函数内部使用无量纲系数 CL，应在表达式里乘动压 q̄ 和参考面积 S，使升力项以力为单位。',
    en: 'JSBSim sums the evaluated functions for each axis. If a function uses a dimensionless CL, multiply by dynamic pressure q̄ and reference area S in the expression to produce a force.' },
  engine: { source: model + 'FGPropulsion.cpp / propulsion/FGEngine.cpp',
    formula: 'T_engine = T_thruster\nF_propulsion = Σ F_body[i]',
    zh: '发动机类型选择对应的动力模型。feed 索引确定供油箱，推力器文件指定如何将发动机模型的输出转换为推力。安装位置和方向决定该推力对机体的作用。',
    en: 'The engine type selects the power model. Feed indices select the fuel tanks, and the thruster file determines how engine output becomes thrust. Mount location and orientation determine how that thrust acts on the airframe.' },
  propeller: { source: model + 'propulsion/FGPropeller.cpp · Calculate', formula: 'n = RPM / 60\nT = CT × n² × D⁴ × ρ',
    zh: 'D 为桨直径，ρ 为空气密度，CT 由推力系数表及模型修正确定。sense 决定旋向，P 因子通过移动推力作用点影响力矩。上式为常规非负转速分支。',
    en: 'D is diameter, ρ is air density, and CT comes from the thrust table and model corrections. Sense sets rotation direction, and P-factor shifts the thrust application point. The formula is for the normal nonnegative RPM path.' },
  battery: { source: model + 'propulsion/FGBattery.cpp · ApplyVoltage, Discharge',
    formula: 'I_pack = Σ I_motor\nI_limit = capacity_Ah × C_rate\nV_bus ≤ V_open − I_pack × R_pack\nQ_remaining = max(0, Q_previous − I_pack × Δt / 3600)',
    zh: '求解同时满足欧姆压降和限流约束的最高端电压，按仿真步长累计耗电量。放电倍率为 0 时关闭限流。',
    en: 'Solves for the highest bus voltage allowed by ohmic sag and the current limit, then integrates discharge. A zero C-rate disables current limiting.' },
  fuel_tank: { source: model + 'propulsion/FGTank.cpp · Drain, Calculate',
    formula: 'W_remaining = max(W_unusable, W_previous − W_used)   [while W_previous ≥ W_unusable]\nW_used = −external_flow × Δt   [external_flow < 0]\nfill_pct = 100 × W_remaining / capacity',
    zh: 'contents 为初始燃油重量，capacity 为油箱容量。W_unusable 是不可用燃油重量。低于该余量时抽油不再减少内容量。余量与油箱位置参与总重心计算。',
    en: 'Contents is the initial fuel weight, capacity is the tank size, and W_unusable is the unusable fuel weight. Drain does not reduce contents once they reach that threshold. Fuel weight and location contribute to CG.' },
  landing_gear: { source: model + 'FGLGear.cpp · ComputeVerticalStrutForce', formula: 'F_strut = min(0, −spring_coeff × compression − damping_coeff × compression_speed)',
    zh: '公式对应无自定义支撑力、压缩行程的线性阻尼，之后还会应用力限制和地面法线投影。回弹另有阻尼系数，可选平方速度型阻尼。',
    en: 'This is the linear compression formula without a custom strut function, before force limiting and projection on the ground normal. Rebound has a separate coefficient, and damping may use the square of speed.' },
  environment: { source: model + 'FGAtmosphere.cpp · Calculate / atmosphere/FGWinds.cpp', formula: 'ρ = P / (R_air × T)   [normal atmosphere]\na = √(γ × R_air × T)',
    zh: '在默认大气路径中，P 为绝对压力、T 为绝对温度，a 为声速。风和湍流参数由风场模型使用，风的三个分量按北、东、下表示。',
    en: 'In the normal atmosphere path, P is absolute pressure, T is absolute temperature, and a is the speed of sound. The winds model consumes wind and turbulence settings using north, east, and down components.' },
  moving_platform: { source: model + 'FGMovingPlatform.cpp · run', formula: 't_motion = max(0, sim_time − start)\nF_body(lbf) = R_ned_to_body × F_ned(N) / 4.4482216152605\nM_body(lbf·ft) = R_ned_to_body × M_ned(N·m) / 1.3558179483314',
    zh: '运行时用运动时间和机体状态计算平台接触作用，再将力、力矩转入机体系并换算为 JSBSim 使用的单位。',
    en: 'The contact model uses elapsed motion time and aircraft state. Its force and moment are converted to body axes and JSBSim units.' },
  scope: { source: 'jsbsim-visual-editor/client/src/components/monitor/MonitorGraph.tsx · fromSource',
    formula: 'curve(t) = sampled_property(t)',
    zh: '示波器按属性路径或表达式监测键显示收到的样本。它只观察信号，无模型计算输出。',
    en: 'A Scope displays received samples identified by property path or expression monitor key. It observes the signal without emitting an output into the model.' },
  system: { source: model + 'FGFCS.cpp · Load / flight_control/FGFCSComponent.cpp · SetOutput',
    formula: 'property[output_path] = y',
    zh: '系统执行 XML 中定义的通道和组件。组件结果写入输出属性，下游按同一路径取值。各输出的计算式由通道组件或函数定义。',
    en: 'A system runs the channels and components defined in XML. Blocks write to output properties and downstream blocks read the same paths. Each output formula comes from its channel block or expression.' },
  flight_control: { source: model + 'FGFCS.cpp · Load / flight_control/FGFCSComponent.cpp',
    formula: 'Δt_channel = Δt_sim × channel_rate',
    zh: '通道执行步长用于 PID、滤波等组件的离散计算。通道中的组件按顺序执行，并把各自结果写回输出属性。',
    en: 'PID and filter blocks use the channel timestep for discrete calculations. Components run in channel order and write to their respective output properties.' },
  input: { source: io + 'FGInputSocket.cpp / FGHIL.cpp',
    formula: 'property[path] = value   [desktop SOCKET set]',
    zh: 'type 选择输入协议，port 指定网络端口。接收的数据按该协议解释为命令或属性，计算逻辑由接收后的模型组件负责。',
    en: 'Type selects the protocol and port selects its network endpoint. The protocol interprets the data as commands or properties for downstream model blocks.' },
  output: { source: model + 'FGOutput.cpp · Load / input_output/FGOutputType.cpp',
    formula: 'sample[i] = property[properties[i]]\nT_requested = 1/rate',
    zh: 'type 决定输出驱动，properties 选择要读取的模型属性，rate 是所请求的输出频率（Hz）。各属性仍按模型内部的计算方式更新。',
    en: 'Type chooses the output driver, properties select model data to read, and rate requests the output frequency in Hz. Values are calculated by the model that owns each property.' },
  'input/HIL_ACTUATOR_CONTROLS': { source: io + 'FGHIL.cpp · UDP HIL_ACTUATOR_CONTROLS decode',
    formula: 'u[i] = armed || i ≥ 4 ? controls[i] : 0   [UDP]\nJSBSim_property[i] = u[i]',
    zh: 'UDP 处理分支在未解锁时将前四路置零。映射顺序对应 MAVLink 的 0–15 通道。',
    en: 'The UDP receive path zeros the first four channels while disarmed. The property mapping follows MAVLink channel order, 0–15.' },
  'output/HIL_SENSOR': { source: io + 'FGHIL.cpp · FGHILOutput::Print',
    formula: 'accel_msg = R_imu × accel_body\ngyro_msg = R_imu × gyro_body\nmag_msg(G) = (R_imu × mag_body(nT)) × 10⁻⁵\nabs_pressure(hPa) = pressure(Pa) × 0.01\ndiff_pressure(hPa) = q̄(psf) × 0.04788025898',
    zh: 'imu_rotation 对加速度、角速度、磁场三组向量使用同一旋转。随后按 MAVLink 单位换算；气压高度和温度分别读取配置的属性。',
    en: 'imu_rotation is applied to the acceleration, angular-rate, and magnetic vectors. The result is encoded in MAVLink units. Pressure altitude and temperature come from their mapped properties.' },
  'output/HIL_GPS': { source: io + 'FGHIL.cpp · FGHILOutput::Print',
    formula: 'lat_msg = trunc(lat_rad × 180/π × 10⁷)\nlon_msg = trunc(lon_rad × 180/π × 10⁷)\nalt_msg = trunc(alt_m × 1000)\n(vn, ve, vd)_msg = trunc((vn, ve, vd)_mps × 100)\nvel_msg = trunc(hypot(vn, ve) × 100)',
    zh: '经纬度编码为度乘 10⁷，高度为毫米，速度为厘米每秒。',
    en: 'Latitude and longitude use degrees scaled by 10⁷. Altitude is in millimeters and velocity in centimeters per second.' },
  'output/VIZTRA_UDP_JSON': viztra,
  'output/VIZTRA_UDP_QGC': { source: viztra.source,
    formula: 'lat_target = lat_vehicle + north/R\nlon_target = lon_vehicle + east/(R × cos(lat_vehicle))\nalt_target = alt_vehicle − down\nlat_msg = round(lat_target × 180/π × 10⁶)\nlon_msg = round(lon_target × 180/π × 10⁶)\nalt_msg = round(alt_target × 10)',
    zh: '输入为相对北、东、下偏移（m）。源码以地球半径 R 在小范围内换算目标经纬度，再按 QGC 格式编码，海拔字段以 0.1 m 为单位。',
    en: 'Inputs are relative north, east, and down offsets in meters. The runtime uses Earth radius R to estimate target coordinates and encodes them as QGC fields, with altitude in tenths of a meter.' },
  serial_hil: { source: io + 'FGHILSerial.cpp / FGHIL.cpp',
    formula: 'u[i] = armed || i ≥ 4 ? controls[i] : 0   [serial receive]\nproperty[actuator_properties[i]] = u[i]',
    zh: '按映射的属性顺序生成传感器、GPS 报文，并将收到的执行器数组按配置映射到模型属性。sensor_rate 和 gps_rate 分别控制两类发送频率，baud 控制串口比特率。',
    en: 'The mapping order supplies the sensor and GPS messages, and received actuator values are written to their mapped properties. sensor_rate and gps_rate schedule the two message types. Baud sets the serial bit rate.' },
  pwm_capture: { source: nuttx + 'jsbsim_pwm_input.cpp',
    formula: 'f = clamp((pulse_us − min_us) / (max_us − min_us), 0, 1)\ny = output_min + f × (output_max − output_min)',
    zh: '收到有效脉宽且最近边沿未超 timeout_ms 时用上式。超时或无有效输入时，将目标属性设为 failsafe。',
    en: 'The formula applies while a valid pulse has arrived within timeout_ms. On timeout or invalid input the target property is set to failsafe.' },
  serial_sensor: { source: nuttx + 'jsbsim_serial_output.cpp · frame encoding',
    formula: 'z = x × scale + offset\nencoded = round(clamp(z, type_min, type_max))   [integer field]',
    zh: 'fields_xml 定义属性字段与编码，byte_order 控制多字节顺序，checksum 和 checksum_start 定义校验规则与起点。',
    en: 'fields_xml defines the mapped fields and their encoding. byte_order controls multi-byte fields, and checksum and checksum_start configure the check and its starting offset.' },
  uavcan: { source: 'jsbsim-visual-editor/src-tauri/src/xml_generator.rs · UAVCAN output / jsbsim_realtime/libs/libcanard/libcanard/canard.h',
    formula: 'value[i] = property[properties[i]]   [mapped DSDL fields]',
    zh: 'dsdl_type 决定字段布局，properties 的顺序对应编码字段，subject_id 决定订阅端用于接收的主题编号。',
    en: 'dsdl_type defines the field layout. The ordered properties supply the encoded fields, and subject_id identifies the topic subscribers receive.' },
  network_camera: { source: nuttx + 'jsbsim_network_camera.cpp', formula: 'f_px = width_px / (2 × tan(fov_rad/2))',
    zh: '水平视场角 fov_deg 先换成弧度，再和图像宽度决定像素焦距。range_m 限制最远视距，fps 设定目标帧率。',
    en: 'Horizontal fov_deg is first converted to radians. It and image width determine focal length in pixels. range_m limits render distance, and fps sets the target frame rate.' },
  mid360: { source: nuttx + 'jsbsim_mid360.cpp', formula: 't_ray[i] = i / point_rate',
    zh: '点频决定仿真时间上射线发出的间隔。range_m 限定射线有效量程；安装坐标和旋转角用于把扫描方向放入场景。',
    en: 'The point rate determines the spacing of rays in simulation time. range_m limits their effective range, and the mount pose places the scan in the scene.' },
};

const legacy = new Map([['lag', 'lag_filter'], ['filter', 'second_order_filter'], ['aerosurface', 'aerosurface_scale']]);
const signalOperators = new Set(['difference', 'product', 'quotient', 'pow', 'atan2']);

function pick<T>(entries: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(entries, key) ? entries[key] : undefined;
}

export function helpCalculation({ family, type, variant }: HelpTopic): (Calculation & { details: CalculationDetails }) | undefined {
  if (family === 'aircraft') {
    const key = variant ? `${type}/${variant}` : type;
    const calculation = pick(aircraft, key);
    const details = pick(aircraftCalculationDetails, key);
    return calculation && details ? { ...calculation, details } : undefined;
  }
  if (family === 'signal' && !signalOperators.has(type)) {
    const key = legacy.get(type) ?? type;
    const calculation = pick(signal, key);
    const details = pick(signalCalculationDetails, key);
    return calculation && details ? { ...calculation, details } : undefined;
  }
  const details = pick(expressionCalculationDetails, type);
  if (!details) return undefined;
  if (type === 'table') return { ...lookup, details };
  const formula = pick(expressionFormulas, type);
  if (!formula) return undefined;
  return {
    source: math + 'FGFunction.cpp · Load',
    formula,
    details,
    ...(family === 'signal' && {
      zh: '此公式由函数表达式执行。当前内核的通道组件分派不接受同名独立标签，应放入函数或飞控函数。',
      en: 'The expression evaluator implements this formula. To use it in a channel, place it inside a Function or Flight Control Function.',
    }),
  };
}
