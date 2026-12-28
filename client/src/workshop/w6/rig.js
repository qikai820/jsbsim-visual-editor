// All positions use the workshop's right/forward/up axes in mm.
import { baseCount, identity, layout, validateFrame, worldPoses, quat, rotate, radians } from '../construction';
import catalog from '../parts/robotics.parts.json';
export const motor = catalog.parts.find((p) => p.id === 'GO-M8010-6' && p.kind === 'joint');
export const R = 120,
  track = 390,
  hip = 65,
  upper = 110,
  lower = 195;
const home = 240;
export function knee(d, sign) {
  const h = sign * hip,
    l = Math.hypot(d, h);
  const a = (l * l + upper * upper - lower * lower) / (2 * l),
    b = Math.sqrt(upper * upper - a * a);
  const y = h + (-h * a + sign * d * b) / l,
    drop = (d * a + sign * h * b) / l;
  return { y, drop, arm: Math.atan2(-drop, y - h) / radians, rod: Math.atan2(drop - d, -y) / radians };
}
const mount = (x, y, z, rx = 0) => ({ position: [x, y, z], rotation: [rx, 0, 0] });
export const modules = [];
function add(name, label, category, grams, meshes, parent, place, offset, note) {
  const id = modules.length + 1;
  const ref =
    grams === null
      ? {
          pack: catalog.id,
          part: motor.id,
          version: motor.version,
          category: motor.category,
          model: motor.model,
          vendor: motor.vendor,
        }
      : { pack: 'W6.CAD', part: name, version: '1', category, model: label, vendor: 'W6' };
  modules.push({ id, name, label, ref, grams: grams ?? motor.mass_g, meshes, parent, place, offset, note });
  return id;
}
// BOM budgets are split between the visual subassemblies. They are not measured inertias.
const frame = add(
  'Body',
  '机身与髋座',
  '机架',
  2053,
  [
    'Body_Belly',
    'Body_End',
    'Body_Guard',
    'Body_Window',
    'Body_Trim',
    'Body_Optics',
    'Body_Glass',
    'Body_Optics001',
    'Body_Glass001',
    'Body_End001',
    'Body_Guard001',
    'Body_Window001',
    'Body_Trim001',
    'Body_Louvre',
    'L_Cheek',
    'R_Cheek',
  ],
  undefined,
  (d) => mount(0, 0, d + R),
  [0, 0, 0],
  '左右髋座板厚 5 mm，前后两髋轴间距 130 mm。前面板留有双目窗口。',
);
add(
  'Electrics',
  '电池与主控',
  '电控',
  2100,
  ['Body_Battery', 'Body_Control'],
  frame,
  (d) => mount(0, 0, d + R),
  [0, 0, 126],
  '电池和控制器用空间占位件表示，导线单独显示，线束估重已包含在配电预算内。',
);
add(
  'Top',
  '顶盖与急停',
  '机架',
  390,
  [
    'Body_Top',
    'Body_Rail',
    'Body_Rail001',
    'Body_Fasteners',
    'Body_Fasteners001',
    'Body_Hatch',
    'Body_Vents',
    'Body_HatchStripe',
    'Body_SwitchBase',
    'Body_Switch',
  ],
  frame,
  (d) => mount(0, 0, d + R + 56),
  [0, 0, 188],
  '顶板厚 3 mm，带检修盖、急停按钮与两根加强条。',
);
export const joints = [];
for (const [prefix, s] of [
  ['L_', -1],
  ['R_', 1],
]) {
  const names = (...list) => list.map((t) => prefix + t);
  const leg = [];
  for (const [tag, j, text] of [
    ['Front', 1, '前'],
    ['Rear', -1, '后'],
  ]) {
    const k0 = knee(home, j);
    const m = add(
      prefix + tag + 'Hip',
      text + '髋电机',
      '',
      null,
      names(tag + 'Hip'),
      frame,
      (d) => mount(s * 108.15, j * hip, R + d),
      [s * 65, 0, 0],
      '安装于髋座外侧，输出法兰连接' + text + '主动臂。',
    );
    const arm = add(
      prefix + tag + 'Arm',
      text + '主动臂',
      '连杆',
      125.5,
      names(tag + 'Arm', tag + 'Cap'),
      m,
      (d) => mount(s * 133.3, j * hip, R + d, knee(d, j).arm - k0.arm),
      [s * 145, 0, 0],
      '两孔中心距 110 mm，板厚 8 mm。',
    );
    const rod = add(
      prefix + tag + 'Rod',
      j === 1 ? '前从动臂与轮座' : '后从动臂',
      '连杆',
      j === 1 ? 298 + 229 / 3 + 24 + 13 : 112 + 229 / 6 + 48,
      names(
        tag + 'Rod',
        tag + 'Bearing',
        tag + 'Washer',
        tag + 'Pin',
        ...(j === 1 ? ['AxlePin', 'AxleSpacer', 'Standoff'] : ['AxleBearing']),
      ),
      arm,
      (d) => {
        const k = knee(d, j);
        return mount(s * (j === 1 ? 144 : 122.6), k.y, R + d - k.drop, k.rod - k0.rod);
      },
      [s * (j === 1 ? 253 : 203), 0, 0],
      j === 1 ? '中心距 195 mm，轮端通过 8 个隔柱连接驱动电机。' : '中心距 195 mm，通过踝轴承与前从动臂共用轮轴。',
    );
    leg.push({ m, arm, rod, j, k0 });
  }
  const drive = add(
    prefix + 'WheelMotor',
    '轮端电机',
    '',
    null,
    names('WheelMotor'),
    leg[0].rod,
    (d) => mount(s * 173.15, 0, R, knee(d, 1).rod - leg[0].k0.rod),
    [s * 324, 0, 0],
    '外壳固定在前从动臂，轮辐板装在输出法兰。轮端承载尚未验证。',
  );
  const wheel = add(
    prefix + 'Wheel',
    '轮辋与轮胎',
    '车轮',
    1187.5,
    names('Spokes', 'HubCap', 'Rim', 'Bead', 'Tire', 'Treads', 'Sidewall'),
    drive,
    () => mount((s * track) / 2, 0, R),
    [s * 430, 0, 0],
    '标称外径 240 mm，胎宽 70 mm，轮距 390 mm。',
  );
  joints.push({ s, leg, drive, wheel });
}
export const all = modules.map((p) => p.id);
export function assemble(d = home, installed = all) {
  if (!Number.isFinite(d) || d < 200 || d > 270) throw Error('腿长超出预览范围');
  const items = modules
    .filter((p) => installed.includes(p.id))
    .map(({ id, place, parent, ref, grams }) => {
      const pose = place(d);
      if (parent) {
        const base = modules[parent - 1].place(d);
        pose.position = rotate(
          pose.position.map((v, i) => v - base.position[i]),
          quat(base.rotation).invert(),
        );
        pose.rotation[0] -= base.rotation[0];
      }
      return { kind: 'catalog', id, parent, ref, grams, ...pose };
    });
  const frame = { items, poses: Array.from({ length: baseCount }, identity) };
  validateFrame(frame);
  const parts = layout(frame),
    poses = worldPoses(frame);
  return { frame, parts, poses, kg: parts.reduce((sum, p) => sum + p.kg, 0) };
}
export function installation(installed, id, on) {
  const next = new Set(installed);
  if (on) {
    for (let p = id; p; p = modules[p - 1].parent) next.add(p);
  } else if (id !== frame) {
    next.delete(id);
    for (const m of modules) if (m.parent && !next.has(m.parent)) next.delete(m.id);
  }
  return all.filter((k) => next.has(k));
}
