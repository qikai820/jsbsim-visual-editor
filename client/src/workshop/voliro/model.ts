import { projectModel } from '../project';
import { additions, combineMass, memberFrame, memberReport } from '../additions';
import { memberBindings } from '../modelParts';
import type { Piece } from '../construction';
import geometry from '../../sim/voliroTGeometry.json';
import templates from './templates.json';

import { slotModel } from '../slots';
import type { PartBinding } from '../modelParts';

export const voliroName = projectModel('voliro_t');
export const voliroKey = 'workshop.voliro_t.v1';
export const modules = [
  ['frame', 'T 形机架与航电', 'Ø25 mm 横管及尾管'],
  ['gear', '三点起落架', '重心至地面 190 mm'],
  ['battery', '机腹电池', 'Tattu 6S · 10000 mAh'],
  ['right', '右侧共轴动力舱', 'M6208 × 2 · 共用倾转轴'],
  ['M1', 'M1 右上桨', 'MSC 21 × 6.3'],
  ['M2', 'M2 右下桨', 'MSC 21 × 6.3'],
  ['left', '左侧共轴动力舱', 'M6208 × 2 · 共用倾转轴'],
  ['M3', 'M3 左上桨', 'MSC 21 × 6.3'],
  ['M4', 'M4 左下桨', 'MSC 21 × 6.3'],
  ['tail', '上下尾电机组', 'MAD BSC2412 × 2 · 1900 KV'],
  ['M5', 'M5 上尾桨', 'Gemfan 6045 · 向上推力'],
  ['M6', 'M6 下尾桨', 'Gemfan 6045 · 向下推力'],
] as const;
export type ModuleId = (typeof modules)[number][0];
export const fields = {
  massKg: ['基础质量', 'kg', 1, 15, 0.01, 4.7],
  ixx: ['滚转惯量', 'kg·m²', 0.001, 5, 0.01, 0.28],
  iyy: ['俯仰惯量', 'kg·m²', 0.001, 5, 0.01, 0.16],
  izz: ['偏航惯量', 'kg·m²', 0.001, 5, 0.01, 0.38],
  spring: ['单脚刚度', 'N/m', 100, 20000, 100, 4200],
  damping: ['单脚阻尼', 'N·s/m', 1, 1000, 10, 220],
  maxRpm: ['前桨转速上限', 'rpm', 500, 5000, 100, 5000],
  servoRate: ['倾转速率上限', 'rad/s', 0.1, 10, 0.1, 3],
} as const;
export type Field = keyof typeof fields;
export interface VoliroAssembly {
  kind: 'voliro_t';
  installed: ModuleId[];
  additions?: Piece[];
  parameters: Record<Field, number>;
}
export function defaultVoliro(): VoliroAssembly {
  return {
    kind: 'voliro_t',
    installed: modules.map(([id]) => id),
    parameters: Object.fromEntries(Object.entries(fields).map(([key, spec]) => [key, spec[5]])) as VoliroAssembly['parameters'],
  };
}

export function checkVoliro(a: VoliroAssembly, draft = false) {
  if (a.kind !== 'voliro_t' || !Array.isArray(a.installed) || !a.parameters) throw Error('无效的 Voliro-T 装配');
  const missing = modules.filter(([id]) => !a.installed.includes(id));
  if (!draft && missing.length) throw Error('待安装 · ' + missing.map(([, label]) => label).join('、'));
  if (a.additions !== undefined) memberFrame(a.additions);
  if (!a.installed.includes('frame') || a.installed.length + missing.length !== modules.length) throw Error('有重复或未知部件');
  if (rotors.some(r => a.installed.includes(r.id) && !a.installed.includes(r.parent)))
    throw Error('已装桨叶缺少动力舱或尾电机');
  for (const [key, [name, unit, min, max]] of Object.entries(fields)) {
    const value = a.parameters[key as Field];
    if (!Number.isFinite(value) || value < min || value > max) throw Error(name + '范围为 ' + min + '–' + max + ' ' + unit);
  }
  const { ixx, iyy, izz } = a.parameters;
  if (2 * Math.max(ixx, iyy, izz) >= ixx + iyy + izz) throw Error('任一主惯量须小于另外两项之和');
}

// Front rotor order is the FCS channel order. The opposed M5 and M6 drives are native engines 0 and 1.
export const rotors = (['M1', 'M2', 'M3', 'M4', 'M5', 'M6'] as const).map((id, index) => {
  const tail = index >= 4;
  return {
    id, index,
    parent: tail ? 'tail' : index < 2 ? 'right' : 'left',
    handedness: [1, -1, -1, 1, -1, -1][index],
    inverted: index === 5,
    blades: tail ? 3 : 2,
    radius: tail ? geometry.tailPropellerRadius : geometry.frontPropellerRadius,
    pitch: tail ? geometry.tailPropellerPitch : geometry.frontPropellerPitch,
    hubFRDm: tail ? [geometry.tailBodyX, 0, (index === 4 ? -1 : 1) * geometry.tailHubOffset] : [
      geometry.frontBodyX, geometry.halfSpan * (index < 2 ? 1 : -1), geometry.coaxialSpacing * (index % 2 ? 0.5 : -0.5),
    ],
  } as const;
});

const dt = 0.0025;
const fcs = 'fcs/voliro_t/';
const json = (o: unknown) => JSON.stringify(o, null, 2) + '\n';
export function compileVoliro(a: VoliroAssembly, instance?: string): Record<string, string> {
  checkVoliro(a);
  const name = slotModel(voliroName, instance);
  const pieces = additions(a.additions);
  const {massKg, ixx, iyy, izz} = a.parameters;
  const body = combineMass(massKg, [ixx, iyy, izz], pieces);
  const rounded = (x: number) => +x.toFixed(10);
  const values = {...a.parameters, massKg:rounded(body.mass), ixx:rounded(body.diagonal[0]), iyy:rounded(body.diagonal[1]), izz:rounded(body.diagonal[2])};
  const files: Record<string, string> = {};
  for (const [path, body] of Object.entries(templates)) {
    // Templates use the same prefix for the aircraft and its private tail drive.
    files[path.split(voliroName).join(name)] = body.split(voliroName).join(name).replace(/\{\{(\w+)\}\}/g, (_, key: Field) => {
      if (!Object.prototype.hasOwnProperty.call(fields, key)) throw Error('未知模板参数 ' + key);
      return String(values[key]);
    });
  }
  const mainPath = 'aircraft/' + name + '/' + name + '.xml';
  if (pieces.length) {
    // The stock CG lies 40 mm aft of the Voliro structural datum.
    const [x,y,z] = body.cg;
    const datum = '<location name="CG" unit="M"><x>0.04</x><y>0</y><z>0</z></location>';
    if (!files[mainPath].includes(datum)) throw Error('机型模板缺少预期的重心基准');
    files[mainPath] = files[mainPath].replace(datum,
      '<location name="CG" unit="M"><x>'+rounded(.04-x)+'</x><y>'+rounded(-y)+'</y><z>'+rounded(z)+'</z></location>');
  }
  const keys = rotors.flatMap(({ index }) => ['rpm', 'thrust-lbf'].map(k => fcs + k + '[' + index + ']'));
  files['config/models/' + name + '.json'] = json({
    version: 1, runtime: { dt },
    initial: {
      positionConfigured: true, latitudeDeg: 33.8935374113, longitudeDeg: 108.9973385,
      altitudeM: 582.76282607, terrainAltitudeM: 582.57, trim: false,
    },
    environment: { windNorthFps: 0, windEastFps: 0, windDownFps: 0 },
    mcap: { enabled: true, rateHz: 50, selectedVariables: [...keys, fcs + 'pitch-rad', 'position/h-agl-ft'] },
  });
  // Alternate the two one-way drives and return to idle. Direct model loads remain at zero command.
  function event(time: number, front: number, upper: number, lower: number, tilt: number) {
    const commands = rotors.map(({ index }) =>
      '<set name="' + fcs + 'motor-cmd[' + index + ']" value="' + (index < 4 ? front : index === 4 ? upper : lower) + '"/>');
    commands.push('<set name="' + fcs + 'pitch-cmd-norm" value="' + tilt / 160 + '"/>');
    return '    <event name="Bench ' + time + '"><condition>simulation/sim-time-sec ge ' + time + '</condition>\n      ' +
      commands.join('\n      ') + '\n    </event>';
  }
  files['scripts/' + name + '.xml'] = [
    '<?xml version="1.0"?>', '<runscript name="Voliro-T workshop bench">',
    '  <use aircraft="' + name + '" initialize="initGrnd"/>',
    '  <run start="0" end="1.5" dt="' + dt + '">',
    event(0.1, 0.22, 0.22, 0, 8), event(0.55, 0.22, 0, 0.22, -8), event(1, 0, 0, 0, 0),
    '  </run>', '</runscript>', '',
  ].join('\n');
  files['assembly.json'] = json({
    version: 1, model: name, assembly: a, source: 'jsbsim_realtime/data/aviation/aircraft/voliro_t',
    bindings: modules.map(([id, label, spec]): PartBinding => {
      const base = 'aircraft/' + name + '/';
      const main = base + name + '.xml';
      const row = { id, label, specification: spec, file: main };
      if (id === 'frame') return { ...row, role: '机体', fields: ['mass_balance', 'ixx', 'iyy', 'izz'] };
      if (id === 'gear') return { ...row, role: '起落架', fields: ['ground_reactions', 'spring_coeff', 'damping_coeff'] };
      if (id === 'battery') return { ...row, role: '质量与惯量', specification: spec + ' · 已含在整机质量内', fields: ['emptywt'] };
      if (id === 'right' || id === 'left') {
        const first = id === 'right' ? 0 : 2;
        return { ...row, role: '共轴动力舱', file: base + 'VoliroTRotorSpeeds.xml',
          fields: [first, first + 1].map(i => fcs + 'rpm[' + i + ']') };
      }
      if (id === 'tail') return { ...row, role: '尾电机组', file: 'engine/' + name + 'Motor.xml',
        fields: ['velocityconstant', 'maxvolts', 'reversible'] };
      if (id === 'M5' || id === 'M6') return { ...row, role: '螺旋桨', channel: id === 'M5' ? 0 : 1, sense: -1, file: 'engine/' + name + 'Prop.xml',
        fields: ['diameter', 'C_THRUST', 'C_POWER', 'reversible'] };
      const i = rotors.find(r => r.id === id)!.index;
      return { ...row, role: '共轴桨', file: base + 'VoliroTCoaxial.xml', fields: [fcs + 'thrust-lbf[' + i + ']'] };
    }).concat(memberBindings(pieces, mainPath)),
    members: memberReport(pieces), massKg: body.mass, cgFluM: body.cg, inertiaKgM2: body.diagonal,
    components: modules.map(([id, label, specification]) => ({ id, label, specification })),
    geometry, rotors, tilt: { axis: 'scene X', sign: -1, maxDegrees: 160, shared: ['right', 'left'] },
    notes: 'Hub positions are visual at zero tilt. M5 and M6 are one-way drives with opposed shafts on engines 0 and 1. Mass includes battery. Inertias, coaxial interaction, ESC speeds and tail performance are estimates.',
  });
  return files;
}
