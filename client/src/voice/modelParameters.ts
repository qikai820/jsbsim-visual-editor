import type { AircraftNode, ComponentType } from '../types';
import { resolveNodeOwnedPath, useFlowStore } from '../store/flowStore';
import { getComponentDef } from '../utils/componentDefs';
import { convertUnit, getUnitOptions } from '../utils/unitConverter';
import type { VoiceBinding } from './model';

interface FieldRule {
  aliases: string[];
  positive?: boolean;
  min?: number;
  max?: number;
  integer?: boolean;
  unit?: string;
  axes?: boolean;
  shared?: boolean;
  legacyKey?: string;
}

const parameterGroups: Partial<Record<ComponentType, { aliases: string[]; fields: Record<string, FieldRule> }>> = {
  fuselage: { aliases: ['机身'], fields: {
    emptywt: { aliases: ['空机质量', '空机重量', '空机重', '空重'], positive: true },
    cg: { aliases: ['重心', '重心位置'], axes: true },
  } },
  wing: { aliases: ['机翼', '主翼'], fields: {
    wingarea: { aliases: ['翼面积', '面积'], positive: true },
    wingspan: { aliases: ['翼展'], positive: true },
    chord: { aliases: ['弦长'], positive: true },
    wing_incidence: { aliases: ['安装角'] },
    location: { aliases: ['气动参考点', '气动参考点位置', 'aerorp'], axes: true },
  } },
  htail: { aliases: ['平尾', '水平尾翼', '尾翼', 'h-tail'], fields: {
    htailarea: { aliases: ['面积'], positive: true, legacyKey: 'area' },
    htailarm: { aliases: ['力臂'], min: 0, legacyKey: 'arm' },
  } },
  vtail: { aliases: ['垂尾', '垂直尾翼', '尾翼', 'v-tail'], fields: {
    vtailarea: { aliases: ['面积'], positive: true, legacyKey: 'area' },
    vtailarm: { aliases: ['力臂'], min: 0, legacyKey: 'arm' },
  } },
  inertia: { aliases: ['惯量', '转动惯量'], fields: {
    ixx: { aliases: ['滚转惯量', '滚转'], positive: true },
    iyy: { aliases: ['俯仰惯量', '俯仰'], positive: true },
    izz: { aliases: ['偏航惯量', '偏航'], positive: true },
    ixy: { aliases: ['XY惯性积', 'XY交叉惯量'] },
    ixz: { aliases: ['XZ惯性积', 'XZ交叉惯量'] },
    iyz: { aliases: ['YZ惯性积', 'YZ交叉惯量'] },
  } },
  point_mass: { aliases: ['集中质量', '配重', '载荷'], fields: {
    weight: { aliases: ['重量', '质量'], min: 0 },
    location: { aliases: ['位置', '坐标'], axes: true },
  } },
  fuel_tank: { aliases: ['油箱', '燃油箱'], fields: {
    capacity: { aliases: ['容量'], min: 0 },
    contents: { aliases: ['油量', '燃油量'], min: 0 },
    location: { aliases: ['位置', '坐标'], axes: true },
  } },
  landing_gear: { aliases: ['起落架', '地面接触点'], fields: {
    static_friction: { aliases: ['静摩擦系数'], min: 0 },
    dynamic_friction: { aliases: ['动摩擦系数'], min: 0 },
    rolling_friction: { aliases: ['滚动摩擦系数'], min: 0 },
    spring_coeff: { aliases: ['弹簧系数'], min: 0 },
    damping_coeff: { aliases: ['阻尼系数'], min: 0 },
    max_steer: { aliases: ['最大转向角'], min: 0 },
    location: { aliases: ['位置', '坐标'], axes: true },
  } },
  engine: { aliases: ['发动机', '电机', '马达'], fields: {
    velocityconstant: { aliases: ['转速常数', 'KV值', 'KV'], unit: 'RPM/V', positive: true, shared: true },
    coilresistance: { aliases: ['线圈电阻', '电阻'], unit: 'OHMS', positive: true, shared: true },
    noloadcurrent: { aliases: ['空载电流'], unit: 'AMPERES', min: 0, shared: true },
    maxvolts: { aliases: ['最大电压', '电压'], unit: 'VOLTS', positive: true, shared: true },
    power: { aliases: ['功率'], unit: 'WATTS', positive: true, shared: true },
  } },
  propeller: { aliases: ['螺旋桨', '桨叶', '桨'], fields: {
    diameter: { aliases: ['直径', '桨径'], unit: 'IN', positive: true, shared: true },
    numblades: { aliases: ['叶片数', '桨叶数'], positive: true, integer: true, shared: true },
    gearratio: { aliases: ['减速比', '传动比'], positive: true, shared: true },
    ct_factor: { aliases: ['推力系数倍率', '推力系数因子'], positive: true, shared: true },
    cp_factor: { aliases: ['功率系数倍率', '功率系数因子'], positive: true, shared: true },
    p_factor: { aliases: ['P因子'], min: 0 },
  } },
  environment: { aliases: ['环境', '风场', '大气'], fields: {
    wind_north_fps: { aliases: ['北向风', '北向风速'] },
    wind_east_fps: { aliases: ['东向风', '东向风速'] },
    wind_down_fps: { aliases: ['地向风', '地向风速', '下向风', '下向风速', '向下风速'] },
    pressure_sl_psf: { aliases: ['海平面压力', '海平面气压'], positive: true },
    temperature_bias_r: { aliases: ['温度偏差', '温差'] },
    relative_humidity_pct: { aliases: ['相对湿度', '湿度'], min: 0, max: 100 },
    turbulence_windspeed_20ft_fps: { aliases: ['湍流参考风速', '二十英尺风速'], min: 0 },
  } },
};
const unitAliases = new Map(Object.entries({
  kg: 'KG', 千克: 'KG', 公斤: 'KG', lbs: 'LBS', lb: 'LBS', 磅: 'LBS',
  m: 'M', 米: 'M', cm: 'CM', 厘米: 'CM', mm: 'MM', 毫米: 'MM', ft: 'FT', 英尺: 'FT', in: 'IN', 英寸: 'IN',
  m2: 'M2', 'm^2': 'M2', 平方米: 'M2', cm2: 'CM2', 平方厘米: 'CM2', ft2: 'FT2', 'ft^2': 'FT2', 平方英尺: 'FT2',
  '°': 'DEG', deg: 'DEG', 度: 'DEG', rad: 'RAD', 弧度: 'RAD',
  'kg*m2': 'KG*M2', 'kg·m2': 'KG*M2', 'kg*m^2': 'KG*M2', 千克平方米: 'KG*M2', 公斤平方米: 'KG*M2',
  'slug*ft2': 'SLUG*FT2', 'slug·ft2': 'SLUG*FT2',
  'm/s': 'M/SEC', 'm/sec': 'M/SEC', '米/秒': 'M/SEC', 米每秒: 'M/SEC',
  'ft/s': 'FT/SEC', 'ft/sec': 'FT/SEC', '英尺/秒': 'FT/SEC', 英尺每秒: 'FT/SEC',
  'km/h': 'KM/H', 公里每小时: 'KM/H', 千米每小时: 'KM/H', kts: 'KTS', 节: 'KTS',
  'n/(m·s)': 'N/M/SEC', 牛顿每米每秒: 'N/M/SEC', 牛顿每米: 'N/M',
  'lbs/(ft·s)': 'LBS/FT/SEC',
  pascal: 'PA', 帕: 'PA', 帕斯卡: 'PA', 'lb/ft2': 'PSF', 大气压: 'ATM',
  开尔文: 'K', 兰氏度: 'R', '°r': 'R', '°k': 'K',
  欧: 'OHMS', 欧姆: 'OHMS', ohm: 'OHMS', 'ω': 'OHMS',
  伏: 'VOLTS', 伏特: 'VOLTS', v: 'VOLTS', volt: 'VOLTS',
  安: 'AMPERES', 安培: 'AMPERES', a: 'AMPERES', amps: 'AMPERES',
  瓦: 'WATTS', 瓦特: 'WATTS', w: 'WATTS', watt: 'WATTS',
  kv: 'RPM/V', 转每伏: 'RPM/V', 转每分钟每伏: 'RPM/V',
}));
const spokenUnits = [...unitAliases.keys()].sort((left, right) => right.length - left.length);

// Chinese ASR can return traditional characters even with language=zh.
const traditionalCharacters = new Map(
  ('請请 幫帮 當当 選选 個个 這这 節节 點点 參参 數数 確确 認认 執执 變变 詢询 讀读 訴诉 顯显 編编 輯辑 ' +
   '設设 調调 為为 減减 轉转 機机 質质 風风 東东 體体 氣气 壓压 濕湿 溫温 係系 線线 電电 載载 馬马 槳桨 葉叶 ' +
   '滾滚 慣惯 積积 飛飞 兩两 負负 號号 徑径 軸轴 過过 後后 並并 彈弹 棄弃 蘭兰 對对 標标 寫写 將将 劃划 項项 費费 廢废').split(' ')
    .map(pair => [pair[0], pair[1]]),
);
export const normalizeVoiceChinese = (text: string) => text.normalize('NFKC').toLowerCase()
  .replace(/[\u3400-\u9fff]/g, char => traditionalCharacters.get(char) ?? char);
const normalize = (text: string) => normalizeVoiceChinese(text).replace(/\s/g, '');
const cleanCommand = (text: string) => normalize(text).replace(/^[,、]+|[。.!?,;、]+$/g, '');
const parameterTarget = (text: string) => text.replace(/^(?:当前(?:编辑器中的|模型|工程)|(?:仿真|飞机|本机)模型)的?/, '')
  .replace(/(?:的)?(?:当前值|数值|是多少|多少)$/, '').replace(/[,、:]+$/, '');
const selectionTerms = ['当前模块', '当前选中模块', '当前选中的模块', '选中模块', '选中的模块', '这个模块', '该模块', '当前组件', '这个组件', '该组件', '当前节点', '这个节点'];
const normalizedUnit = (unit: string) => unitAliases.get(normalize(unit)) || normalize(unit).toUpperCase();

type Project = ReturnType<typeof useFlowStore.getState>;
const axes = ['x', 'y', 'z'] as const;
type Axis = typeof axes[number];
type Parameter = {
  node: AircraftNode;
  key: string;
  axis?: Axis;
  label: string;
  aliases: string[];
  value: number;
  unit: string;
  rule: FieldRule;
  ownerPath?: string;
  integer: boolean;
};
type ParameterModule = { node: AircraftNode; name: string; aliases: string[]; parameters: Parameter[] };

function currentParameters(node: AircraftNode, key: string, rule: FieldRule): Parameter[] {
  const field = getComponentDef(node.data.componentType)?.params[key];
  const params = node.data.params;
  const ownerPath = rule.shared ? resolveNodeOwnedPath(node) : undefined;
  if (rule.shared && !ownerPath) return [];
  const storedKey = params[key] == null && rule.legacyKey ? rule.legacyKey : key;
  const raw = params[storedKey];
  const record = raw && typeof raw === 'object' ? raw : undefined;
  const defaultUnit = field?.unit || rule.unit || '';
  const storedUnit = record?.unit || params[`${storedKey}_unit`] || defaultUnit;
  if (typeof storedUnit !== 'string') return [];
  const unit = normalizedUnit(storedUnit);
  if (defaultUnit && !getUnitOptions(defaultUnit).some(option => option.value === unit)) return [];
  const label = field?.label ?? rule.aliases[0];
  const aliases = [key, label, ...rule.aliases];
  const integer = rule.integer === true || field?.type === 'integer';
  return (rule.axes ? axes : [undefined]).flatMap(axis => {
    const rawValue = axis ? record?.[axis] : record ? record.value : raw;
    if (!['number', 'string'].includes(typeof rawValue) || String(rawValue).trim() === '') return [];
    const value = Number(rawValue);
    if (!Number.isFinite(value)) return [];
    return [{
      node, key: storedKey, axis, label: axis ? `${label} ${axis.toUpperCase()}` : label, value, unit, rule, ownerPath, integer,
      aliases: axis ? aliases.flatMap(name => [name + axis, `${name}${axis}轴`, `${name}${axis}坐标`, `${name}的${axis}坐标`]) : aliases,
    }];
  });
}

function editorModules(project: Project): ParameterModule[] {
  return project.nodes.flatMap(node => {
    const group = parameterGroups[node.data.componentType];
    if (!group || node.data.params.disabled) return [];
    const name = node.data.label || group.aliases[0];
    const aliases = [name, node.data.params.name, node.id, node.data.componentType, ...group.aliases]
      .filter((alias): alias is string => typeof alias === 'string' && !!alias.trim()).map(normalize);
    return [{ node, name, aliases, parameters: Object.entries(group.fields).flatMap(([key, rule]) => currentParameters(node, key, rule)) }];
  });
}

function chooseModule(candidates: ParameterModule[], selected: string | null): ParameterModule {
  const match = candidates.find(module => module.node.id === selected);
  if (match) return match;
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) throw Error(`找到多个匹配模块（${candidates.map(module => module.name).join('、')}），请在画布上选中目标后重试`);
  throw Error('没有找到支持该参数的模块，请选中目标模块并查询可用参数');
}

function findParameter(modules: ParameterModule[], target: string, selected: string | null): Parameter {
  const name = parameterTarget(target).replace(/^当前(?!选中|模块|组件|节点)的?/, '').replace(/(?:这个)?参数$/, '').replace(/座标/g, '坐标');
  const candidates = modules.flatMap(module => module.parameters.flatMap(parameter => {
    const fields = parameter.aliases.map(normalize);
    const qualifiers = [...module.aliases, ...(module.node.id === selected ? selectionTerms : [])];
    const qualified = qualifiers.some(qualifier => fields.some(field => name === qualifier + field || name === `${qualifier}的${field}`));
    return qualified || fields.includes(name) ? [{ module, parameter, qualified }] : [];
  }));
  const matched = candidates.some(candidate => candidate.qualified) ? candidates.filter(candidate => candidate.qualified) : candidates;
  const module = chooseModule([...new Set(matched.map(candidate => candidate.module))], selected);
  const fields = matched.filter(candidate => candidate.module === module);
  if (fields.length !== 1) throw Error('找到多个匹配参数，请说出完整参数名');
  return fields[0].parameter;
}

const chineseDigits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const chineseScales: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const digitString = (text: string) => [...text].map(char => String(chineseDigits[char])).join('');

function chineseInteger(text: string): number {
  if (/^[零〇一二两三四五六七八九]+$/.test(text)) return Number(digitString(text));
  const parts = text.split('万');
  if (parts.length === 2) return chineseInteger(parts[0]) * 10000 + (parts[1] ? chineseInteger(parts[1].replace(/^[零〇]/, '')) : 0);
  let result = 0, previousScale = 10000;
  const pieces = text.match(/[零〇]?[一二两三四五六七八九]?[十百千]|[零〇]?[一二两三四五六七八九]/g) || [];
  if (pieces.join('') !== text) return NaN;
  for (const [index, piece] of pieces.entries()) {
    const char = piece.slice(-1), scale = chineseScales[char] || 1;
    const prefix = piece.slice(0, -1);
    const digit = prefix.replace(/^[零〇]/, '');
    if (scale >= previousScale || (!digit && scale > 1 && !(scale === 10 && index === 0 && !prefix))) return NaN;
    if (scale === 1 && index !== pieces.length - 1) return NaN;
    if (scale === 1 && previousScale > 10 && index > 0 && !prefix) return NaN;
    result += (scale === 1 ? chineseDigits[char] : digit ? chineseDigits[digit] : 1) * scale;
    previousScale = scale;
  }
  return pieces.length ? result : NaN;
}

function spokenValue(text: string) {
  const input = text.replace(/^每秒(.+?)(米|英尺)$/, '$1$2/秒');
  // Match a known unit first: 千 belongs to the unit in “两千克”.
  const spokenUnit = spokenUnits.find(unit => input.endsWith(unit)) || '';
  const numericText = spokenUnit ? input.slice(0, -spokenUnit.length) : input;
  const match = numericText.match(/^(百分之)?([+正负−-]?)(\d+(?:[.点][\d零〇一二两三四五六七八九]+)?|[零〇一二两三四五六七八九十百千万]+(?:[.点][\d零〇一二两三四五六七八九]+)?)(.*)$/);
  if (!match) throw Error('请说出明确的数值和单位，例如“三点二千克”或“增加百分之十”');
  const [, percent, sign, amount, tail] = match;
  const suffix = tail + spokenUnit;
  const [whole, fraction] = amount.split(/[.点]/);
  const integer = /^\d+$/.test(whole) ? Number(whole) : chineseInteger(whole);
  const decimal = fraction ? Number(`0.${[...fraction].map(char => chineseDigits[char] ?? char).join('')}`) : 0;
  const value = ['-', '−', '负'].includes(sign) ? -(integer + decimal) : integer + decimal;
  if (!Number.isFinite(value)) throw Error('数值无法识别，请使用完整的数值');
  if (percent && suffix) throw Error('百分比后请勿再加单位');
  return { value, percent: !!percent || suffix === '%', unit: suffix === '个百分点' ? '%' : normalizedUnit(suffix) };
}

export function parseVoiceParameterNumber(text: string) {
  const amount = spokenValue(normalize(text));
  if (amount.percent || amount.unit) throw Error('请直接说出参数的新数值，例如“零点一二”');
  return amount.value;
}

const format = (value: number, unit: string) => `${Number(value.toPrecision(10))}${unit ? ` ${unit}` : ''}`;
const requestPrefix = /^(?:请你帮我|麻烦你帮我|请帮我|麻烦你|帮我|请你|麻烦|请)/;
const absoluteVerbs = '增加到|增大到|减少到|降低到|调高到|调低到|设置为|设置成|调整到|调整为|调整成|修改为|修改成|设定为|设定成|设成|设为|改到|改成|改为|调到|调成|调为|等于|=';
const addVerbs = ['增加', '增大', '提高', '调高', '加上'];
const subtractVerbs = ['减少', '降低', '减小', '调低', '减去'];
const editVerbs = [absoluteVerbs, ...addVerbs, ...subtractVerbs].join('|');
const editPattern = new RegExp(`^(?:把|将)?(.+?)(${editVerbs})[:：]?(.+)$`);
const pausesAroundVerb = new RegExp(`[,、]+(?=(?:${editVerbs}))|(${editVerbs})[,、]+`, 'g');
const prefixedEditPattern = /^(?:设置|设定|调整|修改|更改)(.+?)(为|成|到)[:：]?(.+)$/;
const listPattern = /^(?:(?:查询|查看|列出|显示)?(.+?)(?:的)?有(?:哪些|什么)(?:(?:可用|可修改|可编辑)的?)?参数|(?:查询|查看|列出|显示)(.*?)(?:的)?(?:(?:可用|可修改|可编辑)的?)?参数)$/;
const knownFieldNames = Object.values(parameterGroups).flatMap(group => Object.entries(group.fields)
  .flatMap(([key, rule]) => [key, ...rule.aliases])).map(normalize);
export const isModelVoiceFieldName = (name: string) => knownFieldNames.includes(normalize(name));
const confirmationCommands = ['确认修改', '确认更改', '执行修改', '确认写入', '确认'];
const cancellationCommands = ['取消', '取消修改', '取消写入', '放弃', '放弃修改', '放弃写入'];
const constantWindFields = ['wind_north_fps', 'wind_east_fps', 'wind_down_fps'];
const emptyWeightHomophone = /空气质量|孔中/;

export type VoiceParameterEdit = {
  type: 'edit_model_parameter';
  binding: VoiceBinding;
  aircraft: Project['aircraft'];
  source: Project['xmlEditBaseline'];
  selectedNodeId: string | null;
  expiresAtMs: number;
  changes: string[];
  notes: string[];
  patches: Map<string, Record<string, unknown>>;
  targets: { parameter: Parameter; nodes: AircraftNode[] }[];
};

export function isParameterConfirmation(text: string) {
  return confirmationCommands.includes(cleanCommand(text));
}

export function isParameterCancellation(text: string) {
  return cancellationCommands.includes(cleanCommand(text));
}

export function isParameterFollowUpPrefix(text: string) {
  const input = cleanCommand(text);
  return [...confirmationCommands, ...cancellationCommands].some(command => command.startsWith(input));
}

function parameterOwners(project: Project, parameter: Parameter) {
  const { node, ownerPath } = parameter;
  return ownerPath ? project.nodes.filter(candidate =>
    candidate.data.componentType === node.data.componentType && resolveNodeOwnedPath(candidate) === ownerPath)
    : project.nodes.filter(candidate => candidate.id === node.id);
}

function nextParameterValue(parameter: Parameter, verb: string, text: string) {
  const amount = spokenValue(text);
  const { value, unit, label, rule, integer } = parameter;
  const add = addVerbs.includes(verb), subtract = subtractVerbs.includes(verb);
  const relativePercent = amount.percent && (add || subtract);
  const requestedUnit = amount.percent ? '%' : amount.unit;
  if ((add || subtract) && amount.value < 0) throw Error('请使用非负的增减量');
  if (amount.percent && !relativePercent && unit !== '%') throw Error('百分比用于增加或减少，请说明变化方向');
  if (unit && !requestedUnit) throw Error(`请明确${label}的单位，例如 ${unit}`);
  if (!relativePercent && requestedUnit && (!unit || !getUnitOptions(unit).some(option => option.value === requestedUnit)))
    throw Error(`${label}不能使用单位 ${requestedUnit}`);
  const converted = relativePercent ? Math.abs(value) * (amount.value / 100) : convertUnit(amount.value, requestedUnit, unit);
  const next = add ? value + converted : subtract ? value - converted : converted;
  if (!Number.isFinite(next) || (rule.positive && next <= 0)) throw Error(`${label}必须是有效的${rule.positive ? '正数' : '数值'}`);
  if (integer && !Number.isSafeInteger(next)) throw Error(`${label}必须是整数`);
  if (rule.min !== undefined && next < rule.min) throw Error(`${label}不能小于 ${format(rule.min, unit)}`);
  if (rule.max !== undefined && next > rule.max) throw Error(`${label}不能大于 ${format(rule.max, unit)}`);
  return { next, conversion: !relativePercent && requestedUnit !== unit ? `输入 ${format(amount.value, requestedUnit)}，按 ${unit} 存储。` : '' };
}

function addParameterPatch(patches: VoiceParameterEdit['patches'], parameter: Parameter, value: number) {
  const { node, key, axis, ownerPath } = parameter;
  const patch = patches.get(node.id) || {};
  const raw = node.data.params[key];
  const storedUnit = node.data.params[`${key}_unit`];
  patch[key] = axis ? { ...(patch[key] ?? raw), [axis]: value }
    : raw && typeof raw === 'object' ? { ...raw, value }
    : storedUnit && !ownerPath ? { value, unit: storedUnit } : value;
  patches.set(node.id, patch);
}

export function prepareVoiceParameterCommand(text: string, binding: VoiceBinding, fromSpeech = false):
  { type: 'query_model_parameter'; reply: string } | VoiceParameterEdit | undefined {
  const input = cleanCommand(text.replace(/[\r\n]+/g, ';')).replace(requestPrefix, '');
  const clauses = input.replace(pausesAroundVerb, '$1')
    .split(/[,;、。!?]+|(?:然后(?:再)?|接着|并且|同时|另外|并(?=把|将)|再(?=把|将)|和(?=把|将))/)
    .map(clause => clause.replace(requestPrefix, '')).filter(Boolean);
  const edits = clauses.map(clause => clause.match(editPattern) ?? clause.match(prefixedEditPattern));
  const list = input.match(listPattern);
  const query = input.match(/^(?:查询|查看|读取|告诉我)(.+)$/)?.[1] ?? input.match(/^(.+?)(?:现在)?(?:是多少|有多少|多少)$/)?.[1];
  const parameterIntent = /参数|惯量|风速|向风|重心|增益|油量/.test(input) ||
    knownFieldNames.some(field => input.includes(field)) || (fromSpeech && emptyWeightHomophone.test(input));
  const editIntent = edits.some(edit => edit && (parameterIntent || /^(?:百分之|每秒|[+正负−-]?(?:\d|[零〇一二两三四五六七八九十]))/.test(edit[3])));
  if (!list && !(query && parameterIntent) && !editIntent) {
    if (parameterIntent && /(?:修改|编辑|调整|设置|调大|调小)/.test(input))
      throw Error('请说明具体模块、参数和数值，例如“把空机质量改成3.2千克”');
    return;
  }
  if (clauses.some(clause => /^(?:先)?(?:不要|别|不许|禁止|取消|放弃)/.test(clause)))
    throw Error('本条指令包含否定或取消，参数未修改');

  const project = useFlowStore.getState();
  const selected = project.selectedNodeId;
  const modules = editorModules(project);
  const notes = new Set<string>();
  const resolve = (target: string) => {
    const homophone = fromSpeech && target.match(emptyWeightHomophone)?.[0];
    if (homophone) {
      if (!/机身的?(?:空气质量|孔中)/.test(target) && !modules.some(module =>
        module.node.id === selected && module.node.data.componentType === 'fuselage')) {
        throw Error(`识别到“${homophone}”。如果要查询或修改空重，请先选中机身，或说“空重”。`);
      }
      target = target.replace(emptyWeightHomophone, '空机质量');
      notes.add(`结合机身模块，将识别出的“${homophone}”解析为空重。`);
    }
    return findParameter(modules, target, selected);
  };
  if (!editIntent && list) {
    const target = parameterTarget(list[1] ?? list[2] ?? '');
    const selectedModule = !target || ['当前', '选中', '当前选中', ...selectionTerms].includes(target);
    const options = selectedModule ? modules.filter(module => module.node.id === selected)
      : modules.filter(module => module.aliases.includes(target));
    if (selectedModule && !selected) throw Error('请先在画布上选中一个模块');
    const module = chooseModule(options, selected);
    if (!module.parameters.length) throw Error(`${module.name}没有可用的数值参数`);
    return { type: 'query_model_parameter', reply: `${module.name}：${module.parameters.map(field => `${field.label} ${format(field.value, field.unit)}`).join('，')}` };
  }
  const describe = (parameter: Parameter) => `${parameter.node.data.label || getComponentDef(parameter.node.data.componentType)?.label} · ${parameter.label}`;
  if (!editIntent && query) {
    const parameter = resolve(query);
    return { type: 'query_model_parameter', reply: `${describe(parameter)}：${format(parameter.value, parameter.unit)}` };
  }
  if (binding.busy) throw Error('上位机正在处理其他操作，请稍后重试');
  const patches: VoiceParameterEdit['patches'] = new Map();
  const targets: VoiceParameterEdit['targets'] = [];
  const seen = new Set<string>();
  const changes: string[] = [], unchanged: string[] = [];
  for (const edit of edits) {
    if (!edit) throw Error('请为每项修改说出完整的参数和数值，并将其他操作单独发出');
    const [, target, verb, amount] = edit;
    const parameter = resolve(target);
    const { node, key, axis, ownerPath, value, unit } = parameter;
    const id = JSON.stringify([node.data.componentType, ownerPath || node.id, key, axis]);
    if (seen.has(id)) throw Error(`${parameter.label}在这条指令里出现多次，请只给出一个改法`);
    seen.add(id);
    const { next, conversion } = nextParameterValue(parameter, verb, amount);
    const description = describe(parameter);
    if (next === value) {
      unchanged.push(`${description}当前已经是 ${format(value, unit)}`);
      continue;
    }
    const owners = parameterOwners(project, parameter);
    targets.push({ parameter, nodes: owners });
    addParameterPatch(patches, parameter, next);
    changes.push(`${description}：${format(value, unit)} → ${format(next, unit)}`);
    if (conversion) notes.add(`${parameter.label}：${conversion}`);
    if (ownerPath && owners.length > 1) notes.add(`${ownerPath} 由 ${owners.length} 个模块共用，确认后这些模块的草稿会一起更新。`);
    if (constantWindFields.includes(key) && node.data.componentType === 'environment' && node.data.params.wind_profile?.active)
      notes.add('修改恒定风速会关闭此草稿中的波形风场。');
  }
  if (!changes.length) return { type: 'query_model_parameter', reply: unchanged.join('。') };
  return { type: 'edit_model_parameter', binding, aircraft: project.aircraft, source: project.xmlEditBaseline,
    selectedNodeId: selected, expiresAtMs: Date.now() + 60_000, changes, notes: [...notes, ...unchanged], patches, targets };
}

export function commitVoiceParameterEdit(edit: VoiceParameterEdit, binding: VoiceBinding) {
  if (Date.now() > edit.expiresAtMs) throw Error('参数修改预览已过期，请重新解析');
  if (binding.busy) throw Error('上位机正在处理其他操作，请稍后重试');
  const project = useFlowStore.getState();
  if (binding.instance !== edit.binding.instance || binding.selectedModel !== edit.binding.selectedModel ||
      project.aircraft !== edit.aircraft || project.xmlEditBaseline !== edit.source || project.selectedNodeId !== edit.selectedNodeId ||
      edit.targets.some(({ parameter, nodes }) => {
        const current = parameterOwners(project, parameter);
        return current.length !== nodes.length || nodes.some(node =>
          !current.some(candidate => candidate.id === node.id && candidate.data === node.data));
      })) throw Error('模型、模块或参数已变化，请重新解析');
  project.updateNodesParams(edit.patches, { draftOnly: true });
  return '参数已修改到编辑器草稿。可使用“保存工程”保留变更。';
}
