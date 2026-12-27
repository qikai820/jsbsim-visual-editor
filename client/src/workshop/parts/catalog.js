const categories = {
  aircraft: '整机开发平台',
  battery: '电池',
  bolt: '螺栓',
  camera: '相机',
  connector: '管夹与连接件',
  cylinder: '电缸',
  dc_motor: '直流电机',
  esc: '电调',
  fc: '飞控',
  frame: '机架',
  gnss: 'GNSS',
  gps: 'GNSS',
  gripper: '夹爪',
  guide: '滑杆与滑轨',
  hub_motor: '轮毂电机',
  joint: '关节电机',
  lidar: '激光雷达',
  link: '连杆与型材',
  manipulator: '完整机械臂',
  motor: '无刷动力电机',
  pdb: '配电与电源模块',
  power_unit: '旋翼动力套装',
  prop: '螺旋桨',
  servo: '舵机',
  screw: '螺钉',
  plate: '板材',
  tube: '圆管',
  wire: '线材',
};

export function catalogCategory(part) {
  return Object.hasOwn(categories, part.kind) ? categories[part.kind] : part.category;
}

export function propulsionUses(part) {
  if (part.kind !== 'motor' && part.kind !== 'prop') return [];
  return typeof part.parameters.airframe_use === 'string' ? part.parameters.airframe_use.split(' / ') : [];
}

// The sidebar and detail dialog use the same metric fastener filter.
export function filterByDiameter(id, parts) {
  const select = document.getElementById(id);
  const diameter = p => (typeof p.parameters.diameter_mm === 'number' ? 'M' + p.parameters.diameter_mm : '');
  const sizes = [...new Set(parts.map(diameter).filter(Boolean))].sort(
    (a, b) => Number(a.slice(1)) - Number(b.slice(1)),
  );
  fillOptions(id, '全部直径', sizes);
  select.setAttribute('aria-label', '公称直径');
  select.hidden = !sizes.length;
  return select.value ? parts.filter(p => diameter(p) === select.value) : parts;
}

export function normalizePartQuery(text) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('×', 'x')
    .replace(/(m\d+(?:\.\d+)?)\s*[x*]\s*(?=\d)/g, '$1x')
    .replace(/(\d)\s+awg\b/g, '$1awg')
    .trim();
}

export function catalogKeywords(part) {
  const category = catalogCategory(part);
  return normalizePartQuery(
    [
      part.id,
      part.kind,
      part.model,
      part.vendor,
      category,
      part.category,
      part.kind === 'aircraft' ? '整机平台' : '',
      part.visual.template === 'project' ? '装配工程' : '',
      part.mass_g == null ? '' : part.mass_g + ' g',
      ...Object.values(part.parameters),
    ].join(' '),
  );
}

const selectionFields = {
  joint: [
    'rated_Nm',
    'peak_Nm',
    'rated_rpm',
    'no_load_rpm',
    'voltage_V',
    'rated_current_A',
    'peak_current_A',
    'ratio',
    'dimensions_mm',
    'protocol',
    'encoder',
  ],
  servo: ['voltage_V', 'servo_torque_kgf_cm', 'speed_s_60deg', 'protocol', 'dimensions_mm'],
};

export function catalogParameterRows(part) {
  const fields = selectionFields[part.kind];
  if (!fields || part.vendor === 'Workshop') return Object.entries(part.parameters);
  const specified = new Set(Object.keys(part.parameters));
  // Equivalent manufacturer fields are kept under their original test conditions.
  const substitutes = {
    no_load_rpm: 'max_rad_s',
    peak_current_A: 'max_current_A',
    servo_torque_kgf_cm: 'stall_kgf_cm',
  };
  const primary = fields.map(key =>
    substitutes[key] && specified.has(substitutes[key]) && !specified.has(key) ? substitutes[key] : key,
  );
  return [...new Set([...primary, ...specified])].map(key => [key, part.parameters[key] ?? '资料未收录']);
}

export function catalogSummary(parts) {
  const products = parts.filter(x => x.vendor !== 'Workshop' && /^https:\/\//.test(x.source));
  const models = new Set(products.map(x => JSON.stringify([x.vendor, x.model])));
  const vendors = new Set(products.map(x => x.vendor));
  const templates = parts.length - products.length;
  if (templates && !products.length) return templates + ' 个模板';
  return models.size + ' 个型号 · ' + vendors.size + ' 家厂家' + (templates ? ' · ' + templates + ' 个模板' : '');
}

export const parameterLabels = {
  head: '头型',
  alias: '自定义名称',
  pitch_mm: '螺距 (mm)',
  thread_mm: '螺纹长度 (mm)',
  thread_type: '螺纹形式',
  head_size_mm: '头径或对边宽 (mm)',
  head_height_mm: '头高 (mm)',
  airframe_use: '适用机型',
  motor_class: '电机形式',
  prop_type: '桨类型',
  bore_thread: '安装螺纹',
  direction: '旋向（按厂家定义）',
  hub_mm: '桨毂外径 (mm)',
  hub_thickness_mm: '桨毂厚度 (mm)',
  blade_root_mm: '桨根宽度 (mm)',
  max_rpm: '厂家转速上限 (rpm)',
  max_power_W: '厂家最大功率 (W)',
  max_cells: 'LiPo 最大串数',
  shaft_thread: '电机轴螺纹',
  no_load_current_10V_A: '10 V 空载电流 (A)',
  series: '系列',
  power_source: '适用动力形式',
  blade_count: '叶片数',
  block_style: '滑块型式',
  bore_mm: '孔径 (mm)',
  chip: '芯片或传感器',
  connector: '接头',
  control: '控制方式',
  cpr_motor: '电机轴编码器 (计数/转)',
  discharge_C: '标称放电倍率 (C)',
  driver: '驱动器',
  encoder: '编码器',
  encoder_bits: '编码器分辨率 (bit)',
  feedback: '反馈',
  finger_count: '指爪数',
  firmware: '飞控固件',
  fov_deg: '视场角 (°)',
  horizontal_fov_deg: '水平视场角 (°)',
  hollow_shaft_mm: '中空轴孔径 (mm)',
  inner_mm: '内径 (mm)',
  ip_rating: '防护等级',
  material: '材质',
  max_current_A: '最大电流 (A)',
  max_force_N: '最大推力 (N)',
  max_rad_s: '最大角速度 (rad/s)',
  megapixels: '像素 (MP)',
  motor_model: '配套电机',
  no_load_rpm: '空载转速 (rpm)',
  opening_mm: '标称开口或行程 (mm)',
  payload_g: '标称负载 (g)',
  payload_kg: '标称负载 (kg)',
  peak_current_A: '峰值电流 (A)',
  processor: '处理器',
  profile: '截面',
  prop_class_in: '桨尺寸级别 (in)',
  protocol: '通信或输入',
  rail_width_mm: '导轨宽度 (mm)',
  range_m: '标称测距 (m)',
  rated_current_A: '额定电流 (A)',
  rated_power_W: '额定功率 (W)',
  rated_rpm: '额定转速 (rpm)',
  rated_voltage_V: '额定电压 (VDC)',
  rotor_count: '旋翼数',
  servo_torque_kgf_cm: '厂家标注转矩 (kgf·cm)',
  speed_basis: '转速测量条件',
  speed_no_load_mm_s: '空载速度 (mm/s)',
  speed_s_60deg: '转过 60° 的用时 (s)',
  spline: '输出花键',
  stall_current_A: '堵转电流 (A)',
  stall_kgf_cm: '堵转转矩 (kgf·cm)',
  stall_Nm: '堵转转矩 (N·m)',
  stator_mm: '定子尺寸 (mm)',
  status: '厂商状态',
  stroke_mm: '行程 (mm)',
  temperature_C: '工作温度 (°C)',
  tire_included: '随附轮胎',
  torque_constant_Nm_A: '转矩常数 (N·m/A)',
  update_Hz: '通信控制频率 (Hz)',
  wheel_in: '轮径规格 (in)',
  wheelbase_mm: '轴距 (mm)',
  width_over_tabs_mm: '含安装耳总宽 (mm)',
  wire_gauge: '线规 (AWG)',
  wire_conductor: '导体',
  wire_insulation: '绝缘材料',
  wire_stranding: '绞线结构',
  wire_voltage_V: '额定电压 (V)',
  wire_resistance_nom_mohm_m: '20 °C 直流电阻标称值 (mΩ/m)',
  wire_resistance_max_mohm_m: '20 °C 直流电阻最大值 (mΩ/m)',
  wire_mass_g_m: '标称线重 (g/m)',
  wire_use: '参考用途',
  spline_mm: '花键外径 (mm)',
};

export const catalogPageSize = 48;

export function fillOptions(id, label, values) {
  const control = document.getElementById(id);
  const previous = control.value;
  control.replaceChildren(new Option(label, ''), ...values.map(value => new Option(value, value)));
  control.value = values.includes(previous) ? previous : '';
}
