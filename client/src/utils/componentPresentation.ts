import type { AircraftNodeData, ComponentDef, ComponentType } from '../types';
import { getPwmCaptureChannels } from './pwmCaptureConfig';
import { AIRCRAFT_PROPERTY_INPUT } from './componentDefs';

// Distance from the card border to the outer end of a side pin, in canvas pixels.
export const AIRCRAFT_PIN_REACH = 16;

export function aircraftCardWidth(inputCount: number) {
  // Give labelled inputs a narrow margin without squeezing the parameter values.
  return inputCount ? 242 : 218;
}

export const componentSections = [
  { name: '机体与气动', englishName: 'Airframe & Aero', color: '#245e95', symbol: 'wing', categories: ['结构', '机翼', '气动'] },
  { name: '质量与地面', englishName: 'Mass & Ground', color: '#596e38', symbol: 'inertia', categories: ['起落架', '质量'] },
  { name: '动力与燃油', englishName: 'Propulsion & Fuel', color: '#a55220', symbol: 'engine', categories: ['动力'] },
  { name: '系统与接口', englishName: 'Systems & Interfaces', color: '#754b91', symbol: 'flight_control', categories: ['系统', '协议'] },
  { name: '环境与观测', englishName: 'Environment & Monitoring', color: '#11756e', symbol: 'environment', categories: ['环境', '实验环境', '传感器', '观察'] },
] satisfies { name: string; englishName: string; color: string; symbol: ComponentType; categories: string[] }[];

export function componentSection(def: ComponentDef) {
  return componentSections.find(group => group.categories.includes(def.category));
}

export function aircraftOutlineSize(type: ComponentType, inputs: number, outputs: number, hil: boolean) {
  let width = 192;
  let height = 76;
  if (type === 'fuselage') { width = 218; height = 106; }
  if (type === 'engine' || type === 'flight_control') width = 204;
  if (type === 'landing_gear') height = 82;
  if (type === 'serial_hil') width = 268;
  if (hil) { width = inputs > 1 ? 268 : 214; height = 110; }
  // Keep distinct targets when an interface exposes multiple sensor inputs.
  return { width, height: Math.max(height, 30 + (Math.max(inputs, outputs) - 1) * 19) };
}

const summaryFields: Record<ComponentType, string[]> = {
  wing: ['wingspan', 'wingarea'], fuselage: ['emptywt', 'cg'],
  htail: ['htailarea', 'htailarm'], vtail: ['vtailarea', 'vtailarm'],
  landing_gear: ['type', 'max_steer'], inertia: ['ixx', 'iyy'], point_mass: ['weight', 'name'],
  engine: ['engine_type', 'feed'], propeller: ['sense', 'p_factor'], fuel_tank: ['contents', 'capacity'], battery: [],
  aero_coefficients: ['coefficients'], system: ['channels', 'file'], flight_control: ['channels', 'properties'],
  input: ['type', 'port'], output: ['type', 'port'], serial_hil: ['device', 'baud'], serial_sensor: ['device', 'baud'],
  pwm_capture: ['channels'], uavcan: ['sensor_type', 'interface'], scope: [],
  environment: ['atmosphere_model', 'wind_north_fps'], moving_platform: ['moving-platform/enabled', 'moving-platform/collision-radius-m'],
  network_camera: ['resolution', 'fps'], mid360: ['point_rate', 'range_m'],
};
const fieldLabels: Record<string, string> = {
  cg: '重心 X / Y / Z', htailarm: '力臂', vtailarm: '力臂', max_steer: '转向上限', ixx: 'Ixx', iyy: 'Iyy',
  channels: '通道数量', coefficients: '系数数量', properties: '属性数量', file: '引用文件', maxhp: '最大功率',
  maxrpm: '最高转速', contents: '初始油量', point_rate: '点频', p_factor: 'P 因子', sense: '旋向系数',
  atmosphere_model: '大气模型', 'moving-platform/collision-radius-m': '碰撞半径', diameter: '直径',
};
const units: Record<string, string> = { FT2: 'ft²', FT: 'ft', IN: 'in', LBS: 'lb', DEG: '°', 'FT/SEC': 'ft/s', 'SLUG*FT2': 'slug·ft²', '帧/秒': 'fps' };
const labels: Partial<Record<ComponentType, string>> = {
  moving_platform: '移动起降平台', mid360: 'MID-360 激光雷达', network_camera: '网络摄像头',
  htail: '水平尾翼', vtail: '垂直尾翼', inertia: '转动惯量', flight_control: '飞行控制',
  system: '系统模块', pwm_capture: 'PWM 捕获', uavcan: 'UAVCAN 传感器', serial_hil: 'PX4 串口 HIL',
};

const englishNames: Record<ComponentType, string> = {
  wing: 'Wing', fuselage: 'Fuselage', htail: 'Horizontal Tail', vtail: 'Vertical Tail',
  landing_gear: 'Landing Gear', inertia: 'Inertia', point_mass: 'Point Mass', engine: 'Engine',
  propeller: 'Propeller', fuel_tank: 'Fuel Tank', battery: 'Propulsion Battery', aero_coefficients: 'Aerodynamic Coefficients',
  system: 'System', flight_control: 'Flight Control', input: 'Input', output: 'Output',
  serial_hil: 'PX4 Serial HIL', serial_sensor: 'Serial Sensor', pwm_capture: 'PWM Capture',
  uavcan: 'UAVCAN Sensor', scope: 'Scope', environment: 'Environment',
  moving_platform: 'Moving Landing Platform', network_camera: 'Network Camera', mid360: 'MID-360 LiDAR',
};
const englishFields: Record<string, string> = {
  wingspan: 'Wingspan', wingarea: 'Wing Area', emptywt: 'Empty Weight', cg: 'CG X / Y / Z',
  htailarea: 'Tail Area', vtailarea: 'Tail Area', htailarm: 'Moment Arm', vtailarm: 'Moment Arm',
  type: 'Type', max_steer: 'Steering Limit', ixx: 'Ixx', iyy: 'Iyy', weight: 'Weight', name: 'Name',
  engine_type: 'Engine Type', feed: 'Fuel Feed', sense: 'Rotation Direction', p_factor: 'P-Factor',
  contents: 'Initial Fuel', capacity: 'Capacity', coefficients: 'Coefficients', channels: 'Channels',
  file: 'Referenced File', properties: 'Properties', port: 'Port', device: 'Device', baud: 'Baud Rate',
  sensor_type: 'Sensor Type', interface: 'Interface', atmosphere_model: 'Atmosphere Model',
  wind_north_fps: 'North Wind', 'moving-platform/enabled': 'Moving Platform',
  'moving-platform/collision-radius-m': 'Collision Radius', resolution: 'Resolution', fps: 'Frame Rate',
  point_rate: 'Point Rate', range_m: 'Range', maxhp: 'Max Power', maxrpm: 'Max RPM', diameter: 'Diameter',
};
const englishPorts: Record<string, string> = {
  信号: 'Signal', 几何: 'Geometry', 几何参数: 'Geometry', 质量: 'Mass', 气动: 'Aerodynamics', 地面力: 'Ground Forces',
  推进: 'Propulsion', 推力输出: 'Thrust Output', 动力输入: 'Power Input', 推力: 'Thrust', 燃油供给: 'Fuel Feed',
  惯量: 'Inertia', 气动力: 'Aerodynamic Forces', '高度/位置': 'Altitude / Position', '大气/风场': 'Atmosphere / Wind',
  系统: 'System', 飞控: 'Flight Control', 输入数据: 'Input Data', 'IMU/磁罗盘/气压': 'IMU / Magnetometer / Barometer',
  'PX4 执行器 0..15': 'PX4 Actuators 0–15', 'JSBSim 属性': 'JSBSim Property', 传感器数据: 'Sensor Data',
  磁罗盘: 'Magnetometer', 气压传感器: 'Barometer', 'Viztra 系统': 'Viztra System', 接触力与力矩: 'Contact Force and Moment',
};

export function aircraftComponentName(def: ComponentDef, isZh: boolean) {
  return isZh ? (labels[def.type] || def.label.replace(/ [A-Za-z].*$/, '')) : englishNames[def.type];
}

const propertyLabelsZh: Record<string, string> = {
  orient: '安装角度',
  atmosphere_model: '大气模型',
  turbulence_type: '湍流模型',
  node_id: '节点编号',
  subject_id: '主题编号',
};

const propertyLabelsEn: Record<string, string> = {
  cg: 'Center of Gravity', chord: 'Chord', wing_incidence: 'Incidence', orient: 'Orientation',
  location: 'Position', thruster_file: 'Thruster File', static_friction: 'Static Friction',
  dynamic_friction: 'Dynamic Friction', rolling_friction: 'Rolling Friction',
  spring_coeff: 'Spring Rate', damping_coeff: 'Damping', brake_group: 'Brake Group',
  retractable: 'Retractable', ixx: 'Ixx (Roll)', iyy: 'Iyy (Pitch)', izz: 'Izz (Yaw)',
  ixy: 'Ixy', ixz: 'Ixz', iyz: 'Iyz', pressure_sl_psf: 'Sea-Level Pressure',
  temperature_bias_r: 'Temperature Bias', relative_humidity_pct: 'Relative Humidity',
  wind_east_fps: 'East Wind', wind_down_fps: 'Downward Wind',
  turbulence_type: 'Turbulence Model', turbulence_windspeed_20ft_fps: 'Wind at 20 ft',
  turbulence_severity: 'Turbulence Severity', transport: 'Connection',
  host: 'Destination IP', rate: 'Rate (Hz)', device: 'Serial Device', protocol: 'Protocol',
  data_bits: 'Data Bits', stop_bits: 'Stop Bits', parity: 'Parity', flow_control: 'Flow Control',
  mavlink_version: 'MAVLink Version', system_id: 'Simulation System ID',
  component_id: 'Simulation Component ID', sensor_rate: 'HIL_SENSOR Rate (Hz)',
  gps_rate: 'HIL_GPS Rate (Hz)', sensor_properties: 'HIL_SENSOR Mapping',
  gps_properties: 'HIL_GPS Mapping', actuator_properties: 'HIL_ACTUATOR_CONTROLS Mapping',
  prefix: 'Frame Header (Hex)', suffix: 'Frame Trailer (Hex)', byte_order: 'Byte Order',
  checksum: 'Checksum', checksum_start: 'Checksum Start Byte', fields_xml: 'Serial Fields XML',
  logic_name: 'Sensor Logic', node_id: 'Node ID', subject_id: 'Subject ID',
  dsdl_path: 'DSDL Path', dsdl_type: 'DSDL Type', simulation: 'Simulation Data',
  atmosphere: 'Atmospheric Data', massprops: 'Mass Properties', rates: 'Angular Rates',
  aerosurfaces: 'Aerodynamic Surfaces', fcs: 'Flight Control', ground_reactions: 'Ground Reactions',
  viztra_north: 'Relative Target North (m)', viztra_east: 'Relative Target East (m)',
  viztra_down: 'Relative Target Down (m)', hil_fields_updated: 'HIL Fields Updated',
  hil_imu_accel_x: 'HIL IMU Acceleration X', hil_imu_accel_y: 'HIL IMU Acceleration Y',
  hil_imu_accel_z: 'HIL IMU Acceleration Z', hil_imu_gyro_x: 'HIL IMU Angular Rate X',
  hil_imu_gyro_y: 'HIL IMU Angular Rate Y', hil_imu_gyro_z: 'HIL IMU Angular Rate Z',
  hil_imu_mag_x: 'HIL Magnetometer X (gauss)', hil_imu_mag_y: 'HIL Magnetometer Y (gauss)',
  hil_imu_mag_z: 'HIL Magnetometer Z (gauss)', hil_pressure_abs: 'HIL Absolute Pressure (Pa)',
  hil_pressure_diff: 'HIL Dynamic Pressure (psf)', hil_pressure_alt: 'HIL Pressure Altitude (m)',
  hil_temperature: 'HIL Temperature (°C)', hil_sensor_id: 'HIL Sensor ID', hil_gps_id: 'HIL GPS ID',
  hil_gps_lat: 'HIL GPS Latitude', hil_gps_lon: 'HIL GPS Longitude', hil_gps_alt: 'HIL GPS Altitude',
  hil_gps_vn: 'HIL GPS North Velocity', hil_gps_ve: 'HIL GPS East Velocity',
  hil_gps_vd: 'HIL GPS Down Velocity', ip: 'Local IPv4', serial: 'Virtual LiDAR Serial Number',
  cpu: 'CPU Core (blank for auto)',
  imu_rate_hz: 'IMU Sample Rate',
  imu_gyro_x_property: 'Gyro X', imu_gyro_y_property: 'Gyro Y', imu_gyro_z_property: 'Gyro Z',
  imu_accel_x_property: 'Accelerometer X', imu_accel_y_property: 'Accelerometer Y', imu_accel_z_property: 'Accelerometer Z',
  codec: 'Codec', quality: 'JPEG Quality', fov_deg: 'Horizontal Field of View',
  x_m: 'Position (Forward)', y_m: 'Position (Right)', z_m: 'Position (Down)',
  roll_deg: 'Mount Roll', pitch_deg: 'Mount Pitch', yaw_deg: 'Mount Yaw',
};

export function aircraftPropertyName(def: ComponentDef, key: string, isZh: boolean) {
  if (isZh) return propertyLabelsZh[key] || def.params[key]?.label || key;
  if (def.type === 'wing' && key === 'location') return 'Aerodynamic Reference Point';
  return propertyLabelsEn[key] || englishFields[key] ||
    key.replace(/_/g, ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase());
}

export function systemComponentTitle(data: AircraftNodeData, def: ComponentDef, isZh: boolean) {
  const { name, file } = data.params;
  const reference = String(file ?? '').trim();
  const label = name == null || reference ? data.label?.trim() : '';
  return String(name ?? '').trim() || (label !== def.label && label !== englishNames.system ? label : '')
    || reference || aircraftComponentName(def, isZh);
}

export function aircraftInputs(def: ComponentDef, type: unknown) {
  if (def.type !== 'output') return def.inputs;
  if (type === 'HIL_GPS') return def.inputs.filter(port => port.id === 'gps');
  if (type === 'HIL_SENSOR') return def.inputs.filter(port => port.id !== 'gps');
  if (type === 'VIZTRA_UDP_JSON' || type === 'VIZTRA_UDP_QGC') return [{ id: 'viztra', label: 'Viztra 系统' }];
  return type === 'NONE' ? [] : [AIRCRAFT_PROPERTY_INPUT];
}

export function hilInterface(data: AircraftNodeData, isZh = true) {
  const { componentType, params: p } = data;
  const input = componentType === 'input' && p.type === 'HIL_ACTUATOR_CONTROLS';
  const output = componentType === 'output' && ['HIL_SENSOR', 'HIL_GPS'].includes(p.type);
  if (!input && !output) return null;
  const transport = String(p.transport || 'UDP').toUpperCase();
  const label = transport === 'AUTO' ? (isZh ? 'USB / 网口自动' : 'USB / Auto Ethernet')
    : transport !== 'SERIAL' ? (isZh ? '网口 UDP' : 'Ethernet UDP')
    : String(p.device || '').includes('ttyACM') ? (isZh ? 'USB 串口' : 'USB Serial') : (isZh ? '串口' : 'Serial');
  const title = input ? (isZh ? 'PX4 执行器输入' : 'PX4 Actuator Input')
    : p.type === 'HIL_GPS' ? (isZh ? 'PX4 GPS 输出' : 'PX4 GPS Output') : (isZh ? 'PX4 传感器输出' : 'PX4 Sensor Output');
  return { input, output, transport, label, title };
}

type Metric = { label: string; value: string; unit?: string };

function listCount(raw: unknown, allowCsv: boolean) {
  if (Array.isArray(raw)) return String(raw.length);
  if (!raw) return '0';
  const text = String(raw).trim();
  if (allowCsv && !text.startsWith('[')) return String(text.split(/[,\n]/).filter(item => item.trim()).length);
  try {
    const items = JSON.parse(text);
    return Array.isArray(items) ? String(items.length) : '—';
  } catch { return '—'; }
}

function fieldMetric(def: ComponentDef, params: AircraftNodeData['params'], key: string, isZh: boolean): Metric {
  const field = def.params[key];
  const raw = params[key] ?? field?.default;
  const scalar = raw && typeof raw === 'object' ? raw.value : raw;
  const unit = raw?.unit || params[key + '_unit'] || field?.unit || ({ maxhp: 'hp', maxrpm: 'rpm' } as Record<string, string>)[key];
  let value = scalar == null || scalar === '' ? '—' : String(scalar);
  if (raw && typeof raw === 'object' && 'x' in raw) value = [raw.x, raw.y, raw.z].map(n => n ?? '—').join(' / ');
  if (['channels', 'coefficients', 'properties'].includes(key)) value = listCount(raw, key === 'properties');
  if (key === 'moving-platform/enabled') value = Number(scalar) ? (isZh ? '启用' : 'Enabled') : (isZh ? '停用' : 'Disabled');
  if (key === 'engine_type' && scalar === 'piston') value = isZh ? '活塞' : 'Piston';
  const label = isZh ? (fieldLabels[key] || field?.label || key) : (englishFields[key] || key);
  return { label, value, unit: !isZh && unit === '点/秒' ? 'pts/s' : units[unit] || unit };
}

export function aircraftPresentation(data: AircraftNodeData, def: ComponentDef, isZh: boolean) {
  const { componentType: type, params: p } = data;
  const hil = hilInterface(data, isZh);
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const metric = (key: string) => fieldMetric(def, p, key, isZh);
  let title = hil?.title || (type === 'system' ? systemComponentTitle(data, def, isZh) : aircraftComponentName(def, isZh));
  let fields = summaryFields[type];
  let metrics: Metric[];
  if (type === 'output' && (p.type === 'VIZTRA_UDP_JSON' || p.type === 'VIZTRA_UDP_QGC')) {
    title = p.type === 'VIZTRA_UDP_JSON' ? tr('Viztra JSON 输出', 'Viztra JSON Output') : tr('Viztra QGC 输出', 'Viztra QGC Output');
  }
  if (type === 'engine' && p.engine_type === 'piston') {
    title = tr('活塞发动机', 'Piston Engine');
    fields = [p.maxhp != null ? 'maxhp' : 'engine_type', p.maxrpm != null ? 'maxrpm' : 'feed'];
  }
  if (hil) {
    const device = metric('device');
    const port = { ...metric('port'), label: tr('UDP 端口', 'UDP Port') };
    const address = hil.input ? { label: tr('监听 IP', 'Listen IP'), value: String(p.name || def.params.name.default) }
      : { label: tr('UDP 目标 IP', 'UDP Destination IP'), value: String(p.host || tr('板端默认', 'Board Default')) };
    metrics = hil.transport === 'SERIAL' ? [device, metric('baud')]
      : hil.transport === 'AUTO' ? [{ ...device, label: tr('USB 设备', 'USB Device') }, port] : [address, port];
  } else if (type === 'scope') {
    metrics = [{ label: tr('信号通道', 'Signal Channels'), value: '0' }, { label: tr('采样状态', 'Sampling'), value: tr('待接线', 'Disconnected') }];
  } else if (type === 'pwm_capture') {
    try {
      const channels = getPwmCaptureChannels(p);
      metrics = [{ label: tr('捕获通道', 'Capture Channels'), value: channels.length + ' / 10' },
        { label: tr('设备', 'Devices'), value: channels.map(c => c.device.replace('/dev/', '')).join(', ') || '—' }];
    } catch { metrics = [{ label: tr('捕获通道', 'Capture Channels'), value: tr('配置无效', 'Invalid Configuration') }]; }
  } else {
    metrics = fields.map(metric);
  }
  const instance = String(p.name || data.label || '').trim();
  const subtitle = type !== 'system' && instance && instance !== def.label && instance !== title ? instance : type;
  const compactMetric = metrics[0];
  if (type === 'propeller' && p.diameter != null && p.diameter !== '') {
    metrics = [metric('diameter'), ...metrics];
  } else if (type === 'landing_gear' || type === 'moving_platform') {
    metrics = [metrics[1], metrics[0]];
  }
  let tag = '';
  if (type === 'propeller' && Number(p.numblades) > 0) {
    tag = isZh && Number(p.numblades) === 2 ? '双叶' : tr(`${p.numblades} 叶`, `${p.numblades} blades`);
  } else if (['engine', 'landing_gear', 'point_mass', 'fuel_tank', 'serial_sensor', 'uavcan'].includes(type)) {
    if (subtitle !== type && (p.name || !def.label.endsWith(' ' + subtitle))) tag = subtitle;
  }
  const color = componentSection(def)?.color || def.color;
  const localizePort = (port: ComponentDef['inputs'][number]) =>
    isZh ? port : { ...port, label: englishPorts[port.label] || port.label };
  return { title, subtitle, tag, metrics, compactMetric, color, hil,
    inputs: aircraftInputs(def, p.type).map(localizePort), outputs: def.outputs.map(localizePort) };
}
