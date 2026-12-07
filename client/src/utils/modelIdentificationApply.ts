import { uiText } from '../i18n';
import { parseXmlDocument } from './xmlDelta';
import { patchNumericTableText, scanXmlSpans, type XmlSpan } from './sourcePreservingXml';
import type { PreparedXml } from './modelXmlSync';

export type IdentificationRange = { min: number; max: number };
export type Identification = {
  schema_version: number;
  model: string;
  airframe: number;
  mass_kg: number;
  mass_from_user: boolean;
  motor_command: IdentificationRange;
  bus_voltage_v: IdentificationRange;
  validation: {
    fit_windows: number;
    holdout_windows: number;
    baseline_rmse_m_s2: number;
    corrected_rmse_m_s2: number;
  };
  vertical_model: {
    scale: number;
    voltage_ref_v: number;
    voltage_exponent: number;
    nominal_pair_curve_cmd: number[];
    nominal_pair_curve_n: number[];
    nominal_curve_type: number;
    nominal_pair_tmax_n: number;
    corrected_pair_curve_near_hover: Array<{
      command: number;
      nominal_thrust_n: number;
      corrected_thrust_n_at_reference_v: number;
    }>;
  } | null;
};

type DutyChange = { command: number; voltage: number; before: number; after: number };
export type IdentificationChangePreview = {
  model: string;
  path: string;
  altitudeM: number;
  voltageBefore: number | null;
  voltageAfter: number;
  inputs: Array<{ motor: number; before: string; after: string }>;
  thrust: Array<DutyChange & { beforeN: number; afterN: number }>;
  dutyChanges: DutyChange[];
  changed: boolean;
};

const BUS = 'fcs/morphquad/bus-voltage-v';
const CHANNEL = 'Flight-identified coaxial motor mapping';
const raw = (arm: number) => `fcs/hil-control[${arm}]`;
const calibrated = (arm: number) => `fcs/morphquad/calibrated-duty[${arm}]`;
const direct = (element: Element, tag: string) => Array.from(element.children).filter(child => child.tagName === tag);
const label = (element?: Element) => element?.textContent?.trim() || '';
const ascending = (values: number[]) => values.every((value, i) => Number.isFinite(value) && (!i || value > values[i - 1]));
const rounded = (value: number) => Number(value.toFixed(9));
const sorted = (values: number[]) => [...new Set(values.map(rounded))].sort((a, b) => a - b);
const rangeValid = (range: IdentificationRange, low: number, high: number) =>
  range && range.min >= low && range.max <= high && range.min < range.max;

function only(elements: Element[], message: string): Element {
  if (elements.length !== 1) throw Error(message);
  return elements[0];
}

function interpolate(axis: number[], values: number[], point: number): number {
  const upper = axis.findIndex(value => value >= point);
  if (upper <= 0) return values[upper === 0 ? 0 : values.length - 1];
  const fraction = (point - axis[upper - 1]) / (axis[upper] - axis[upper - 1]);
  return values[upper - 1] + fraction * (values[upper] - values[upper - 1]);
}

function reference(files: PreparedXml[], parent: string, file: string, library: string): PreparedXml {
  const name = file.replace(/\.xml$/i, '') + '.xml';
  const directory = parent.slice(0, parent.lastIndexOf('/') + 1);
  const candidates = [directory + name, library + name, name];
  const match = candidates.map(path => files.find(document => document.path === path)).find(Boolean);
  if (!match) throw Error(uiText("模型缺少 {0}，请在主窗口加载完整模型。", "The model is missing {0}, please load the complete model in the main window.", name));
  return match;
}

function readDrive(files: PreparedXml[], main: PreparedXml, root: Element, board: Element) {
  const propulsion = only(direct(root, 'propulsion'), '当前模型缺少唯一的动力系统。');
  const propulsionFile = propulsion.getAttribute('file');
  const source = propulsionFile ? reference(files, main.path, propulsionFile, 'systems/') : main;
  const engines = direct(propulsionFile ? parseXmlDocument(source.content).documentElement : propulsion, 'engine');
  const motorName = engines[0]?.getAttribute('file')?.replace(/\.xml$/i, '');
  const propName = direct(engines[0] || root, 'thruster')[0]?.getAttribute('file')?.replace(/\.xml$/i, '');
  if (engines.length !== 8 || motorName?.split('/').pop() !== 'MorphQuad2_400KV' ||
      propName?.split('/').pop() !== 'EFLUXER_PRO_15x5' || engines.some(engine =>
        engine.getAttribute('file')?.replace(/\.xml$/i, '') !== motorName ||
        direct(engine, 'thruster').length !== 1 ||
        direct(engine, 'thruster')[0].getAttribute('file')?.replace(/\.xml$/i, '') !== propName)) {
    throw Error(uiText("此辨识结果适用于使用 400 KV 电机与 15×5 桨的 MorphQuad2 四组共轴动力模型。", "This recognition applies to the four-axis power model of MorphQuad2 using 400 KV generators with 15x5 oars."));
  }
  const motor = parseXmlDocument(reference(files, source.path, motorName!, 'engine/').content).documentElement;
  const prop = parseXmlDocument(reference(files, source.path, propName!, 'engine/').content).documentElement;
  const readNumber = (parent: Element, name: string, units: string[], fallback?: number) => {
    const matches = direct(parent, name);
    if (!matches.length && fallback !== undefined) return fallback;
    const field = only(matches, `动力模型缺少唯一的 ${name}。`);
    const text = label(field), number = Number(text);
    if (!text || !Number.isFinite(number) || number < 0 || !units.includes(field.getAttribute('unit') || '')) {
      throw Error(uiText("动力模型的 {0} 数值或单位不受支持。", "The {0} values or units of the power model are not supported.", name));
    }
    return number;
  };
  if (motor.tagName !== 'brushless_dc_motor' || prop.tagName !== 'propeller' ||
      readNumber(prop, 'minpitch', ['','DEG'], 0) !== readNumber(prop, 'maxpitch', ['','DEG'], 0) ||
      direct(prop, 'table').some(table => /_MACH$/.test(table.getAttribute('name') || ''))) {
    throw Error(uiText("当前电机或螺旋桨结构不支持静推力换算。", "The current electrical or propeller structure does not support the conversion of static thrust."));
  }
  const diameter = readNumber(prop, 'diameter', ['IN']) * 0.0254;
  const voltage = readNumber(motor, 'maxvolts', ['', 'VOLTS']);
  const kv = readNumber(motor, 'velocityconstant', ['']);
  const resistance = readNumber(motor, 'coilresistance', ['', 'OHMS']);
  const noLoad = readNumber(motor, 'noloadcurrent', ['', 'AMPERES']);
  const coefficient = (name: string, factor: string) => {
    const table = only(direct(prop, 'table').filter(item => item.getAttribute('name') === name),
      `缺少螺旋桨 ${name} 查表。`);
    const rows = numericRows(only(direct(table, 'tableData'), `缺少 ${name} 表数据。`));
    if (!rows.every(row => row.length === 2) || !ascending(rows.map(row => row[0])) ||
        rows[0][0] > 0 || rows[rows.length - 1][0] < 0) throw Error(uiText("{0} 缺少固定桨在零前进比的系数。", "{0} Lack of coefficients for fixed oars to zero forward ratio.", name));
    return interpolate(rows.map(row => row[0]), rows.map(row => row[1]), 0) * readNumber(prop, factor, [''], 1);
  };
  const terrain = Array.from(board.querySelectorAll('switch'))
    .find(item => item.getAttribute('name') === 'fcs/morphquad/default-terrain');
  const terrainFeet = direct(terrain || board, 'test')[0]?.getAttribute('value');
  const altitudeM = terrainFeet === undefined || terrainFeet === null ? 0 : Number(terrainFeet) * 0.3048;
  const rho = 1.225 * (1 - 0.0065 * altitudeM / 288.15) ** 4.25588;
  // JSBSim's fixed-pitch equations at J=0, solved at the BLDC torque balance.
  const thrustFactor = 2 * coefficient('C_THRUST', 'ct_factor') * rho * diameter ** 4;
  const powerTerm = resistance * coefficient('C_POWER', 'cp_factor') * rho * diameter ** 5 * kv / 60;
  const backEmf = 60 / kv;
  const idle = resistance * noLoad;
  if (!(voltage > 0 && backEmf > 0 && thrustFactor > 0 && powerTerm > 0 && Number.isFinite(powerTerm + backEmf))) {
    throw Error(uiText("当前动力模型参数无法换算为有效静推力。", "Current power model parameters cannot be converted to effective static thrust."));
  }
  return {
    altitudeM,
    duty(thrustN: number) {
      const rps = Math.sqrt(thrustN / thrustFactor);
      return (idle + backEmf * rps + powerTerm * rps ** 2) / voltage;
    },
    thrust(duty: number) {
      const volts = Math.max(0, duty * voltage - idle);
      const rps = 2 * volts / (backEmf + Math.sqrt(backEmf ** 2 + 4 * powerTerm * volts));
      return thrustFactor * rps ** 2;
    },
  };
}

function numericRows(element: Element): number[][] {
  const rows = label(element).split(/\r?\n/).map(row => row.trim()).filter(Boolean)
    .map(row => row.split(/\s+/).map(Number));
  if (!rows.length || rows.some(row => row.some(value => !Number.isFinite(value)))) throw Error(uiText("模型查表包含无效数据。", "Model tables contain invalid data."));
  return rows;
}

function readDutyTable(channel: Element): { commands: number[]; volts: number[]; values: number[][]; cells: Element[] } {
  const functions = direct(channel, 'fcs_function');
  const cells = Array.from({ length: 4 }, (_, arm) => {
    const fn = only(functions.filter(item => item.getAttribute('name') === calibrated(arm)), '当前四组电机查表结构不匹配。');
    const table = only(Array.from(fn.querySelectorAll('table')), '当前电机查表必须为独立二维表。');
    const vars = direct(table, 'independentVar');
    if (label(vars.find(item => item.getAttribute('lookup') === 'row')) !== raw(arm) ||
        label(vars.find(item => item.getAttribute('lookup') === 'column')) !== BUS) {
      throw Error(uiText("当前电机查表的输入属性与模型辨识不兼容。", "The input properties of the current electrical checklist are not compatible with model identification."));
    }
    return only(direct(table, 'tableData'), '当前电机查表缺少数据。');
  });
  const [volts, ...rows] = numericRows(cells[0]);
  const commands = rows.map(row => row[0]), values = rows.map(row => row.slice(1));
  if (volts.length < 2 || volts.length > 24 || commands.length > 512 || !ascending(volts) ||
      commands[0] !== 0 || commands[commands.length - 1] !== 1 || !ascending(commands) ||
      values.some(row => row.length !== volts.length || row.some(value => value < 0 || value > 1)) ||
      cells.slice(1).some(cell => JSON.stringify(numericRows(cell)) !== JSON.stringify([volts, ...rows]))) {
    throw Error(uiText("当前四组共轴电机须采用一致的有效占空比查表。", "The current four groups of co-axis are required to use a consistent and effective space ratio sheet."));
  }
  return { commands, volts, values, cells };
}

export function planIdentificationChange(files: PreparedXml[], result: Identification) {
  const profile = result?.vertical_model;
  const validation = result?.validation;
  if (result?.schema_version !== 1 || result.airframe !== 19002 || !profile ||
      !validation || !(validation.baseline_rmse_m_s2 > 0) ||
      !(validation.corrected_rmse_m_s2 >= 0 && validation.corrected_rmse_m_s2 <= 0.98 * validation.baseline_rmse_m_s2) ||
      !rangeValid(result.motor_command, 0.2, 0.8) || !rangeValid(result.bus_voltage_v, 5, 100) ||
      !(profile.scale >= 0.2 && profile.scale <= 5) || profile.voltage_exponent !== 2 ||
      !(profile.voltage_ref_v >= 5 && profile.voltage_ref_v <= 100) ||
      ![0, 1].includes(profile.nominal_curve_type) || !(profile.nominal_pair_tmax_n > 0) ||
      profile.nominal_pair_curve_cmd.length !== 18 || profile.nominal_pair_curve_n.length !== 18 ||
      !ascending(profile.nominal_pair_curve_cmd) || !ascending(profile.nominal_pair_curve_n)) {
    throw Error(uiText("辨识结果缺少通过验证的推力修正参数。", "Identification results lack validated thrust correction parameters."));
  }
  const main = files.find(file => file.category === 'main');
  if (!main) throw Error(uiText("请先在主窗口加载完整的 MorphQuad2 模型。", "Please load the complete MorphQuad2 model first in the main window."));
  const root = parseXmlDocument(main.content).documentElement;
  const model = root.getAttribute('name') || '';
  if (!/^Morph[ _-]?Quad(?:[ _-]?(?:2|Net))?$/i.test(model)) throw Error(uiText("当前模型是 {0}，请选择对应的 MorphQuad2 模型。", "The current model is {0}, please select the corresponding MorphQuad2 model.", model || '未命名模型'));
  const boardRef = only(direct(root, 'system').filter(element => /(?:^|\/)BoardActuators(?:\.xml)?$/.test(element.getAttribute('file') || '')),
    '当前模型未引用唯一的 BoardActuators.xml。');
  const file = reference(files, main.path, boardRef.getAttribute('file')!, 'systems/');
  const board = parseXmlDocument(file.content).documentElement;
  const drive = readDrive(files, main, root, board);
  const channels = direct(board, 'channel');
  const previous = channels.find(channel => channel.getAttribute('name') === CHANNEL);
  if (channels.filter(channel => channel.getAttribute('name') === CHANNEL).length > 1) throw Error(uiText("模型存在重复的电机查表。", "The model has a duplicate electrical check-up."));
  const bus = direct(board, 'property').filter(property => label(property) === BUS);
  if (bus.length > 1) throw Error(uiText("模型存在重复的母线电压属性。", "Models have duplicated main-line voltage properties."));
  const rawVoltage = bus[0]?.getAttribute('value');
  const priorVoltage = rawVoltage == null ? null : Number(rawVoltage);
  if (priorVoltage !== null && !Number.isFinite(priorVoltage)) throw Error(uiText("模型的原母线电压配置无效。", "The original parent-line voltage configuration of the model is invalid."));
  const inputs = Array.from({ length: 8 }, (_, motor) => {
    const channel = only(channels.filter(item => item.getAttribute('name') === `motor-${motor}`), `当前模型缺少电机 ${motor} 的独立通道。`);
    const actuator = only(direct(channel, 'actuator'), `电机 ${motor} 的执行器结构不兼容。`);
    const input = only(direct(actuator, 'input'), `电机 ${motor} 缺少唯一输入。`);
    const arm = Math.floor(motor / 2), before = label(input), after = calibrated(arm);
    if (before !== (previous ? after : raw(arm)) ||
        label(direct(actuator, 'output')[0]) !== `fcs/throttle-pos-norm[${motor}]`) {
      throw Error(uiText("电机 {0} 的现有接线与共轴桨模型不匹配。", "The power {0} does not match the coaxial oar model.", motor));
    }
    if (previous && Array.from(board.children).indexOf(previous) >= Array.from(board.children).indexOf(channel)) {
      throw Error(uiText("现有电机查表的执行顺序无效。", "The order of execution of the existing electrical instrument is not valid."));
    }
    return { motor, before, after, input, channel };
  });
  const old = previous ? readDutyTable(previous) : null;
  const oldDuty = (command: number, voltage: number): number => old
    ? interpolate(old.volts, old.volts.map((_, index) => interpolate(old.commands, old.values.map(row => row[index]), command)), voltage)
    : command;
  const { min, max } = { min: rounded(result.motor_command.min), max: rounded(result.motor_command.max) };
  const volts = sorted([...(old?.volts || []), result.bus_voltage_v.min, profile.voltage_ref_v, result.bus_voltage_v.max]);
  if (volts.length < 2 || volts.length > 24) throw Error(uiText("新旧电压网格无法合并，请检查模型的电压查表。", "The old and new voltage grid cannot be merged. Please check the model's voltage table."));
  const target = (cmd: number, v: number) => {
    const nominal = profile.nominal_curve_type === 0 ? profile.nominal_pair_tmax_n * cmd ** 2
      : interpolate(profile.nominal_pair_curve_cmd, profile.nominal_pair_curve_n, cmd);
    const clampedVoltage = Math.min(result.bus_voltage_v.max, Math.max(result.bus_voltage_v.min, v));
    return drive.duty(nominal * profile.scale * (clampedVoltage / profile.voltage_ref_v) ** profile.voltage_exponent);
  };
  // Keep the active model at both ends, joining the fitted interval to its
  // previous duty map with monotone shoulders. Never extrapolate the fit.
  let lower = Math.max(0, min - 0.12), upper = Math.min(1, max + 0.12);
  while (lower > 0 && volts.some(v => oldDuty(lower, v) > target(min, v))) lower = Math.max(0, lower - 0.02);
  while (upper < 1 && volts.some(v => oldDuty(upper, v) < target(max, v))) upper = Math.min(1, upper + 0.02);
  lower = rounded(lower); upper = rounded(upper);
  const comparisonCommands = sorted([min, (min + max) / 2, max]);
  const commands = sorted([0, 1, ...Array.from({ length: 101 }, (_, i) => i / 100),
    ...(old?.commands || []), ...profile.nominal_pair_curve_cmd, lower, upper, ...comparisonCommands]);
  if (commands.length > 512 || lower >= min || upper <= max) throw Error(uiText("无法在拟合区间两侧建立有效的推力过渡。", "It is not possible to establish an effective push transition between the two sides of the proposed zone."));
  const next = (cmd: number, v: number) => {
    if (cmd <= lower || cmd >= upper) return oldDuty(cmd, v);
    if (cmd < min) return interpolate([lower, min], [oldDuty(lower, v), target(min, v)], cmd);
    if (cmd > max) return interpolate([max, upper], [target(max, v), oldDuty(upper, v)], cmd);
    return target(cmd, v);
  };
  const matrix = commands.map(cmd => volts.map(v => rounded(next(cmd, v))));
  if (matrix.some((row, i) => row.some((value, j) => !Number.isFinite(value) ||
      value < 0 || value > 1 || i > 0 && value < matrix[i - 1][j]))) {
    throw Error(uiText("该模型无法达到目标推力且保持电机指令单调，已保留原查表。", "The model was unable to reach the thrust of the target and kept the electrical command single, and the original checklist was retained."));
  }
  const dutyChanges = commands.flatMap((command, i) => volts.flatMap((voltage, j) => {
    const before = rounded(oldDuty(command, voltage)), after = matrix[i][j];
    return before === after ? [] : [{ command, voltage, before, after }];
  }));
  const thrust = comparisonCommands.map(command => {
    const voltage = profile.voltage_ref_v, before = oldDuty(command, voltage);
    const after = matrix[commands.indexOf(command)][volts.indexOf(rounded(voltage))];
    return { command, voltage, before, after, beforeN: drive.thrust(before), afterN: drive.thrust(after) };
  });
  const changed = !old || dutyChanges.length > 0 || priorVoltage !== profile.voltage_ref_v;
  const overview: IdentificationChangePreview = {
    model, path: file.path, altitudeM: drive.altitudeM, voltageBefore: priorVoltage,
    voltageAfter: profile.voltage_ref_v, inputs: inputs.map(({ motor, before, after }) => ({ motor, before, after })),
    thrust, dutyChanges, changed,
  };
  if (!changed) return { overview, content: file.content };
  const eol = file.content.includes('\r\n') ? '\r\n' : '\n';
  const rows = [volts, ...commands.map((command, i) => [command, ...matrix[i]])].map(row => row.join(' '));
  const tableText = eol + rows.join(eol) + eol + '          ';
  const sourceSpan = scanXmlSpans(file.content);
  const span = (element: Element): XmlSpan => {
    const chain: number[] = [];
    for (let item = element; item !== board; item = item.parentElement!) {
      chain.unshift(Array.from(item.parentElement!.children).indexOf(item));
    }
    return chain.reduce((parent, index) => parent.children[index], sourceSpan);
  };
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const replaceText = (element: Element, text: string) => {
    const at = span(element);
    edits.push({ start: at.openEnd, end: at.closeStart, text });
  };
  const property = `<property value="${profile.voltage_ref_v}">${BUS}</property>`;
  if (bus[0] && priorVoltage !== profile.voltage_ref_v) {
    const at = span(bus[0]);
    const markup = file.content.slice(at.start, at.end);
    const text = rawVoltage === null
      ? markup.replace(/^(<property)(?=[\s>])/, `$1 value="${profile.voltage_ref_v}"`)
      : markup.replace(/(\svalue\s*=\s*)(["'])(.*?)\2/, (_, prefix, quote) => `${prefix}${quote}${profile.voltage_ref_v}${quote}`);
    edits.push({ start: at.start, end: at.end, text });
  } else if (!bus[0]) {
    const at = sourceSpan.openEnd;
    edits.push({ start: at, end: at, text: eol + '  ' + property });
  }
  if (old) {
    for (const data of old.cells) {
      const at = span(data);
      replaceText(data, patchNumericTableText(file.content.slice(at.openEnd, at.closeStart), tableText, eol));
    }
  } else {
    for (const input of inputs) replaceText(input.input, input.after);
    const armTables = Array.from({ length: 4 }, (_, arm) => [
      `    <fcs_function name="${calibrated(arm)}">`,
      '      <function><table>',
      `        <independentVar lookup="row">${raw(arm)}</independentVar>`,
      `        <independentVar lookup="column">${BUS}</independentVar>`,
      `        <tableData>${tableText}</tableData>`,
      '      </table></function>',
      '    </fcs_function>',
    ].join(eol));
    const at = span(inputs.map(item => item.channel).sort((a, b) => span(a).start - span(b).start)[0]).start;
    edits.push({ start: at, end: at, text: [`<channel name="${CHANNEL}">`, ...armTables, '  </channel>', '  '].join(eol) });
  }
  let content = file.content;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    content = content.slice(0, edit.start) + edit.text + content.slice(edit.end);
  }
  parseXmlDocument(content);
  return { overview, content };
}
