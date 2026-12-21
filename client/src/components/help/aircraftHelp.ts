import { entry } from './helpText';

export const aircraftHelp: Readonly<Record<string, ReturnType<typeof entry>>> = {
  moving_platform: entry(
    '定义可移动的起降平台及其接触区域。平台的位置和运动由配置的场景或仿真属性提供，飞机接触平台时会产生反力。',
    'Defines a movable landing platform and its contact area. The configured scene or simulation properties supply platform position and motion. Contact with the aircraft produces a reaction force.',
    '先把平台设在场景中可见的位置，从静止平台开始。让仿真飞机落到平台上，检查起落架反力，再给平台增加移动速度。',
    'Start with a stationary platform at a visible position in the scene. Land the simulated aircraft on it and check the landing gear reaction before introducing platform motion.'),
  fuselage: entry(
    '定义飞机的基础空重和空机重心。重心位置使用飞机结构坐标，集中质量和油箱则随各自的位置与重量参与总质量属性计算。',
    'Defines the aircraft empty weight and empty center of gravity in structural coordinates. Point masses and tanks contribute their own weight and position to the total mass properties.',
    '将空重设为 3000 lb，空机重心设为 (150, 0, 20) in。在集中质量部件中添加乘员，运行后查看总重量和重心变化。',
    'Set the empty weight to 3000 lb and the empty CG to (150, 0, 20) in. Add an occupant as a point mass, then observe how total weight and CG change.',
    'emptywt = 3000 lb\ncg = (150, 0, 20) in'),
  wing: entry(
    '提供主翼的参考面积、翼展、平均弦长与气动参考点。气动函数可通过 JSBSim 属性引用这些几何量来计算力和力矩。',
    'Provides the reference wing area, span, mean chord, and aerodynamic reference point. Aerodynamic functions can read these values from JSBSim properties to calculate forces and moments.',
    '将翼面积设为 174 ft²、翼展 36 ft、平均弦长 4.9 ft。在气动函数中读取 metrics/Sw-sqft，确认值为 174，再用于升力计算。',
    'Set the area to 174 ft², span to 36 ft, and chord to 4.9 ft. Read metrics/Sw-sqft in an aerodynamic function, confirm it equals 174, and use it in a lift calculation.',
    'wingarea = 174 ft²\nwingspan = 36 ft\nchord = 4.9 ft'),
  htail: entry(
    '提供水平尾翼面积与力臂，常用于俯仰力矩和尾翼容积系数计算。位置和力臂的基准应与机体几何一致。',
    'Provides horizontal tail area and moment arm for pitch moment or tail volume calculations. Use the same reference geometry as the airframe.',
    '配置面积 21.9 ft²、力臂 15.7 ft，在气动函数里读取 metrics/Sh-sqft，作为平尾面积参与计算。',
    'Set the area to 21.9 ft² and arm to 15.7 ft, then read metrics/Sh-sqft as the tail area in an aerodynamic function.'),
  vtail: entry(
    '提供垂直尾翼面积与力臂，供方向稳定性和侧向气动项引用。配置时使用与主翼一致的单位体系。',
    'Provides vertical tail area and moment arm for directional stability and lateral aerodynamic terms. Use consistent units with the main wing.',
    '将垂尾面积设为 16.5 ft²，在方向稳定性相关函数中读取 metrics/Sv-sqft，确认面积值。',
    'Set the vertical tail area to 16.5 ft² and read metrics/Sv-sqft in a directional stability function to verify the area.'),
  engine: entry(
    '在飞机模型中安装一个发动机实例：引用发动机定义、关联推力器，并指定安装位置、方向和供油箱编号。发动机与推力器共同决定推进输出。',
    'Installs an engine instance by referencing its definition, associating a thruster, and specifying mount position, orientation, and feed tanks. The engine and thruster together determine propulsion output.',
    '选择模型已有的活塞发动机和匹配的螺旋桨文件，供油设为 0。增加油门时观察发动机转速与推力。',
    'Select an existing piston engine and matching propeller from the model. Set the feed tank to 0 and observe RPM and thrust as throttle increases.'),
  propeller: entry(
    '将发动机输出转换为推进力和力矩。部件关联螺旋桨定义文件，安装处可配置旋向与 P 因子。',
    'Converts engine power into propulsive force and moment. The component references a propeller definition and configures rotation sense and P-factor at the installation.',
    '为双发模型的两个推力器引用相同的螺旋桨定义，分别设旋向为 1 和 −1。用低油门比较两侧的推力和扭矩方向。',
    'Reference the same propeller definition for two engines and set opposite rotation senses, 1 and −1. Compare thrust and torque directions at low throttle.'),
  battery: entry(
    '为飞机的全部无刷电机供电。使用各电机的母线电流估算剩余电量和负载下的端电压。',
    'Supplies the aircraft’s brushless motors. Their bus currents determine remaining charge and terminal voltage under load.',
    '将动力电池拖入画布，选择预设或自定义电池。保存模型后，查看推进系统的电池电压和剩余电量。',
    'Drag a propulsion battery onto the canvas and select a preset or custom pack. Save the model and inspect the propulsion battery voltage and remaining charge.'),
  landing_gear: entry(
    '定义轮式接触点或机体接触点。地面反力取决于接触位置、弹簧与阻尼、各类摩擦和轮组设定。',
    'Defines a wheel or structural contact point. Ground reactions depend on contact position, spring and damping settings, friction, and wheel-group configuration.',
    '将前轮设置为 BOGEY，配置最大转向角 25°。在地面低速滑行时给出转向指令，观察模型是否随之转向。',
    'Set the nose wheel to BOGEY with a 25° maximum steer angle. Apply steering during a low-speed taxi and observe the response.'),
  fuel_tank: entry(
    '定义油箱的初始燃油、容量和结构位置。发动机通过供油编号选用油箱，燃油消耗也会改变重量与重心。',
    'Defines tank capacity, initial contents, and structural position. Engines select tanks by feed index. Fuel burn also changes weight and CG.',
    '将 0 号油箱容量设为 100 lb、初始油量 60 lb，将发动机供油设为 0。启动后观察 propulsion/tank[0]/contents-lbs。',
    'Set tank 0 to 100 lb capacity and 60 lb initial contents, and feed the engine from tank 0. Observe propulsion/tank[0]/contents-lbs after starting.'),
  point_mass: entry(
    '在指定结构位置增加乘员、设备或载荷的等效集中重量。其重量和相对重心的位置影响总重、重心及惯量。',
    'Adds the equivalent concentrated weight of an occupant, equipment, or payload at a structural position. It contributes to total weight, CG, and inertia.',
    '添加一个 180 lb 的乘员，放在结构坐标 (36, 0, 24) in。比较添加前后的总重量和纵向重心。',
    'Add a 180 lb occupant at structural coordinates (36, 0, 24) in. Compare total weight and longitudinal CG before and after adding it.'),
  inertia: entry(
    '提供空机惯量张量。Ixx、Iyy、Izz 分别对应滚转、俯仰、偏航轴，交叉项应按来源数据的坐标和符号约定填写。',
    'Provides the empty-aircraft inertia tensor. Ixx, Iyy, and Izz correspond to roll, pitch, and yaw. Enter cross terms using the source data’s coordinate and sign conventions.',
    '对称模型的横向交叉项可按质量报告设为零。录入报告中的 Ixx、Iyy、Izz 后，通过滚转和俯仰仿真比较角速率响应。',
    'Use the mass report to set the appropriate cross terms to zero for a symmetric model. Enter Ixx, Iyy, and Izz, then compare angular-rate responses in roll and pitch.'),
  aero_coefficients: entry(
    '管理各气动力与力矩轴上的 JSBSim 函数。双击部件可进入轴画布，在函数中组合属性、常数、运算块和插值表。',
    'Manages JSBSim functions assigned to aerodynamic force and moment axes. Double-click to open the axis canvas and build functions from properties, constants, operators, and lookup tables.',
    '在 LIFT 轴建立函数，使用迎角查询升力系数 CL，再乘以 aero/qbar-psf 和 metrics/Sw-sqft，得到升力贡献（lb）。',
    'Create a function on the LIFT axis. Look up CL by angle of attack, then multiply by aero/qbar-psf and metrics/Sw-sqft to produce a lift contribution in pounds.',
    'L = CL(α) × q̄ × S'),
  environment: entry(
    '配置大气模型、海平面压力、温度修正、风或湍流。风分量按北、东、地向（向下）表达。',
    'Configures the atmospheric model, sea-level pressure, temperature bias, wind, and turbulence. Wind components use north, east, and down directions.',
    '关闭湍流，将北向风分量设为 +10 ft/s，东向和地向设为 0。运行后检查 atmosphere/wind-north-fps。',
    'Turn turbulence off and set the north wind component to +10 ft/s, with east and down at 0. Check atmosphere/wind-north-fps after starting.'),
  system: entry(
    '承载传感器、自动驾驶或其他系统逻辑，可引用外部系统 XML。双击进入模块画布，通道内的组件可通过属性名交换数据。',
    'Contains sensor, autopilot, or other system logic and can reference an external system XML file. Double-click to open the module canvas, where channel blocks communicate through named properties.',
    '在系统里建立常数块，将输出命名为 demo/test-reference，值设为 0.5。在另一个块中将同名属性作为输入。',
    'Create a Constant block in the system and set its output to demo/test-reference and its value to 0.5. Use that same property as the input to another block.'),
  flight_control: entry(
    '通过多个通道将指令与反馈转换为舵面或执行器信号。双击进入模块画布，编辑增益、控制器、滤波器、执行器和它们的属性连线。',
    'Converts commands and feedback into surface or actuator signals across channels. Double-click to edit gains, controllers, filters, actuators, and their property connections.',
    '在俯仰通道接入一个增益块，输入 fcs/elevator-cmd-norm、增益 0.5、输出 fcs/demo-elevator。输入 0.4 时预期输出 0.2。',
    'Insert a Gain block in a pitch channel. Set the input to fcs/elevator-cmd-norm, gain to 0.5, and output to fcs/demo-elevator. An input of 0.4 gives 0.2.',
    'fcs/elevator-cmd-norm → Gain (0.5) → fcs/demo-elevator'),
  scope: entry(
    '在编辑器中查看实时信号。示波器可以接收一个或多个信号通道，双击打开波形窗口。',
    'Displays live signals in the editor. A Scope can monitor one or more signal channels. Double-click it to open the waveform window.',
    '连接增益块的输入和输出到同一个示波器，启动仿真并改变输入。增益为 2 时，输出曲线的幅值应为输入的两倍。',
    'Connect a Gain block’s input and output to the same Scope. Run the simulation and vary the input. With a gain of 2, the output amplitude should be twice the input amplitude.'),
  input: entry(
    '配置从外部向仿真导入数据的接口。连接方式由类型决定，收到的数据供 JSBSim 模型属性或仿真指令使用。',
    'Configures an interface for data entering the simulation. The selected type determines the connection and how received data is used.',
    '在支持 SOCKET 输入的桌面仿真中将端口设为 1139。连接对应端口后，按接口的指令格式读取一个已有属性验证通信。',
    'In a desktop simulation that supports SOCKET input, set the port to 1139. Connect to it and query an existing property using the socket command format.'),
  'input/HIL_ACTUATOR_CONTROLS': entry(
    '接收 PX4 的 MAVLink HIL_ACTUATOR_CONTROLS，将执行器通道映射到仿真模型的控制属性。所选 UDP 或串口传输应与 PX4 端设置相符。',
    'Receives MAVLink HIL_ACTUATOR_CONTROLS from PX4 and maps actuator channels to control properties in the model. Match the selected UDP or serial transport to the PX4 setup.',
    '把第一个通道映射到 fcs/throttle-cmd-norm[0]，在 HIL 仿真中改变该通道指令并观察对应属性。',
    'Map the first channel to fcs/throttle-cmd-norm[0]. Vary that channel’s command in HIL simulation and observe the property.'),
  output: entry(
    '从 JSBSim 属性读取数据并按所选协议输出。可选择数据组或自定义属性，并为支持的类型配置输出频率。',
    'Reads JSBSim properties and exports them using the selected format or protocol. Choose data groups or custom properties and set the output rate for supported types.',
    '在支持 SOCKET 输出的桌面仿真中，选择 SOCKET 并加入 position/h-sl-ft。运行仿真时，在接收端观察随时间变化的高度。',
    'In a desktop simulation that supports SOCKET output, select SOCKET and add position/h-sl-ft. Run the simulation and observe altitude over time at the receiver.'),
  'output/HIL_SENSOR': entry(
    '将模拟加速度、角速度、磁场和气压等数据打包为 MAVLink HIL_SENSOR。输入与属性映射需对应传感器轴向和单位。',
    'Packages simulated acceleration, angular rate, magnetic field, and pressure as MAVLink HIL_SENSOR. Match the inputs and property mappings to the sensor axes and units.',
    '将加速度 X 映射到 sensor/imu/accelX_mps2，连接 HIL 接收端并启动仿真。在接收端检查 HIL_SENSOR 的 xacc 是否随模型运动变化。',
    'Map acceleration X to sensor/imu/accelX_mps2. Start the simulation with a HIL receiver connected and check that HIL_SENSOR.xacc follows model motion.'),
  'output/HIL_GPS': entry(
    '将 GPS 位置与速度属性打包为 MAVLink HIL_GPS。纬度、经度、高度与速度映射应使用部件各字段约定的单位。',
    'Packages position and velocity properties as MAVLink HIL_GPS. Use the units specified by each field for latitude, longitude, altitude, and velocity.',
    '将 GPS 纬度和经度映射到 sensor/gps/lat_rad 和 sensor/gps/long_rad。在 HIL 接收端核对解码坐标与模型初始位置。',
    'Map latitude and longitude to sensor/gps/lat_rad and sensor/gps/long_rad. Compare the decoded location with the model’s initial position.'),
  'output/VIZTRA_UDP_JSON': entry(
    '以 UDP JSON 发送目标相对位置。北、东、下三个字段从 JSBSim 属性读取，距离单位为米。',
    'Sends target-relative position over UDP as JSON. North, east, and down values come from JSBSim properties in meters.',
    '设置接收端地址和端口，将北、东、下属性设为 10、0、0，检查收到的 JSON 是否表示目标位于正北 10 m。',
    'Configure a receiver address and port. Set the north, east, and down properties to 10, 0, and 0 and verify that the JSON represents a target 10 m north.'),
  'output/VIZTRA_UDP_QGC': entry(
    '按 Viztra QGC 兼容的 64 字节 UDP 帧发送目标相对位置。数据源为以米表示的北、东、下分量。',
    'Sends target-relative position as a Viztra QGC-compatible 64-byte UDP frame. Its source properties supply north, east, and down offsets in meters.',
    '配置可解码 QGC 帧的接收端，设置相对东向为 +5 m，其余分量为 0。检查负载长度和解码值。',
    'Configure a receiver that decodes QGC frames. Set the east offset to +5 m with the other components at 0 and verify the payload length and decoded values.'),
  serial_hil: entry(
    '在同一串口中发送 MAVLink HIL_SENSOR 和 HIL_GPS，并接收 HIL_ACTUATOR_CONTROLS。分别配置发送频率和各消息的 JSBSim 属性映射。',
    'Sends MAVLink HIL_SENSOR and HIL_GPS and receives HIL_ACTUATOR_CONTROLS over one serial connection. Configure send rates and property mappings for each message.',
    '在 HIL 仿真环境中选择实际串口设备，令两端波特率一致。先检查 PX4 收到模拟传感器，再检查执行器通道是否写入映射属性。',
    'Choose the serial device used by the HIL setup and match baud rates. Check that PX4 receives simulated sensors and that actuator channels update their mapped properties.'),
  pwm_capture: entry(
    '从仿真机的 PWM 捕获输入读取脉宽。每个通道分别设置脉宽标定、目标属性与失去信号时的回退值。',
    'Reads pulse widths from the simulator’s PWM capture inputs. Configure each channel’s pulse calibration, target property, and fallback value on signal loss.',
    '在仿真台架添加一个捕获通道，映射到 demo/pwm-in。改变输入脉宽并检查属性，再断开信号验证配置的回退值。',
    'Add a capture channel on the simulation bench and map it to demo/pwm-in. Vary the pulse width, observe the property, then remove the signal to check the configured fallback.'),
  serial_sensor: entry(
    '将模拟传感器属性编码为串口帧。自定义协议可配置帧头、字段、字节序和校验，也可选用内置的 Viztra HYM1 预设。',
    'Encodes simulated sensor properties as serial frames. A custom format can specify framing, fields, byte order, and checksum. A Viztra HYM1 preset is also available.',
    '选择 CUSTOM，设置帧头 AA 55，添加一个属性字段并让接收端使用相同的字节序。改变属性值，检查接收帧中的字段。',
    'Select CUSTOM, set the header to AA 55, and add a property field. Match byte order on the receiver and verify that changing the property changes the decoded field.'),
  uavcan: entry(
    '通过 UAVCAN v1（Cyphal）发布模拟传感器数据。DSDL 类型决定报文结构，属性映射提供每个字段的数据。',
    'Publishes simulated sensor data over UAVCAN v1 (Cyphal). The DSDL type defines the message layout and property mappings supply its field values.',
    '为加速度传感器选择 Vector3 DSDL 类型，映射三轴加速度，再用相同 Subject-ID 的订阅端核对单位和数值。',
    'Select a Vector3 DSDL type for an accelerometer, map its three axes, and verify the units and values with a subscriber using the same Subject-ID.'),
  network_camera: entry(
    '以飞机上的安装位置与姿态渲染已同步的场景，向网络客户端提供视频。分辨率、视场角和帧率决定观测范围和画面更新。',
    'Renders a synced scene from an aircraft-mounted viewpoint and streams video to a network client. Resolution, field of view, and frame rate define the view and updates.',
    '同步含地面标志物的场景，选择 MJPEG，设置分辨率 640×480、帧率 10 fps。连接视频端口并转动仿真飞机，检查标志物的相对运动。',
    'Sync a scene with a ground marker. Select MJPEG at 640×480 and 10 fps. Connect to the video port and turn the simulated aircraft to check the marker’s motion.'),
  mid360: entry(
    '从已同步的视景网格生成 Livox MID-360 点云。IMU 按设定的采样率读取模型系统的六轴输出。模型缺少完整的六轴输出时，使用雷达安装点处的理想动力学数据。',
    'Generates Livox MID-360 point clouds from the synced scene mesh. The IMU reads the model system’s six-axis outputs at the configured rate. Models with incomplete six-axis outputs use ideal dynamics data at the LiDAR mount.',
    '在场景中摆放距离雷达约 10 m 的平面，将量程设为 40 m。用 Livox 接收端查看点云中该平面的距离。',
    'Place a flat surface about 10 m from the sensor and set its range to 40 m. Check the plane’s distance in the point cloud with a Livox receiver.'),
};
