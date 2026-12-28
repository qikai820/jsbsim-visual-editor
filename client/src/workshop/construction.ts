import { type Sensor, validateSensor, sensorDef, sensorMoments, sensorSize } from './sensors';
import { type Fastener, fastenerMass, fastenerMoments, fastenerSize, fastenerType, headTop, validateFastener } from './fasteners';
import { Euler, Quaternion, Vector3 } from 'three';
import {
  analyzeBoom,
  checkBoom,
  clampMass,
  clampShape,
  clampCenters,
  clamps,
  memberLimits,
  rootRadius,
  defaultFrame,
  type Boom,
  type Clamp,
} from './structure';
import { gearLayout, defaultGear } from './landingGear';
import { validateJob, validatePlates, tubeJob, type Plates } from './machining/jobs';
import { jobMass } from './machining/mass';
import type { Plate, Machining } from './machining/profile';
import type { Offset } from './assembly';

export type Transform = { position: Offset; rotation: Offset };
// A catalog reference can be mounted even if no device-specific simulator
// exists. Its origin is the mass centre; the marker has no collision volume.
export type CatalogMass = {
  kind: 'catalog';
  ref: { pack: string; part: string; version: string; category: string; model: string; vendor: string };
  grams: number;
};
export type Piece = Transform & { id: number; parent?: number; slot?: number; pivot?: number } & (
    | CatalogMass
    | Sensor
    | Fastener
    | { kind: 'plate'; plate: Plate }
    | { kind: 'tube'; spec: Boom; machining?: Machining }
    | { kind: 'clamp'; material: Clamp; diameter: number }
  );
// Older bench drafts contain a hidden copy of the quad frame. Only new bench frames own parts.
export type Frame = { bench?: true; items: Piece[]; poses: Transform[]; plates?: Plates };
export const zero = (): Offset => [0, 0, 0];
export const identity = (): Transform => ({ position: zero(), rotation: zero() });
export const mountsExtra = [
  '桨叶 M1',
  '桨叶 M2',
  '桨叶 M3',
  '桨叶 M4',
  '下层中心板',
  '上层中心板',
  '前航电模块',
  '后航电模块',
  '左电池轨',
  '右电池轨',
  '电源插头',
  '定位天线',
  '电源线束',
  ...Array.from({ length: 8 }, (_, i) => (i < 4 ? '下' : '上') + '板连接座 ' + ((i % 4) + 1)),
  ...Array.from({ length: 4 }, (_, i) => '电机安装板 M' + (i + 1)),
];
export const baseCount = 14 + mountsExtra.length;
export const radians = Math.PI / 180;
export const quat = ([x, y, z]: Offset) =>
  new Quaternion().setFromEuler(new Euler(x * radians, y * radians, z * radians, 'ZYX'));
export const angles = (q: Quaternion): Offset => {
  const e = new Euler().setFromQuaternion(q, 'ZYX');
  return [e.x / radians, e.y / radians, e.z / radians];
};
export const threeQ = (q: Quaternion) => new Quaternion(q.x, q.z, -q.y, q.w);
export function robotRPY(r: Offset, base = 0, frd = false): Offset {
  const q = quat(r),
    s = frd ? -1 : 1;
  const a = new Quaternion(q.y, -s * q.x, s * q.z, q.w).multiply(
    new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), base),
  );
  return angles(a).map((x) => x * radians) as Offset;
}
export const plus = (a: Offset, b: Offset) => a.map((v, i) => v + b[i]) as Offset;
export const rotate = (v: Offset, q: Quaternion) => new Vector3(...v).applyQuaternion(q).toArray() as Offset;
export function combine(parent: Transform, child: Transform): Transform {
  const q = quat(parent.rotation);
  return {
    position: plus(parent.position, rotate(child.position, q)),
    rotation: angles(q.multiply(quat(child.rotation))),
  };
}
export function label(p: Piece) {
  if (p.kind === 'catalog') return '附加质量 #' + p.id;
  if (p.kind === 'fastener') return fastenerType(p.params) + ' #' + p.id + ' · ' + fastenerSize(p.params);
  if (p.kind === 'plate') return '板材 #' + p.id;
  if (p.kind === 'sensor') return sensorDef(p.device).category + ' #' + p.id;
  return (
    (p.kind === 'tube' ? '圆管' : '管夹') + ' #' + p.id + (p.slot === undefined ? '' : ' · M' + (p.slot + 1))
  );
}
export function nominalTube(i: number, b: Boom, origin = zero()): Transform {
  const a = [135, 45, -135, -45][i],
    rotation: Offset = [0, 0, a];
  return { position: plus(origin, rotate([0, rootRadius + b.length / 2, 0], quat(rotation))), rotation };
}
// Only the migration path knows the previous installation pattern. Editing and
// simulation use the same unrestricted member list, including the drive tubes.
export function fromLegacy(gear = defaultGear(), booms = defaultFrame(), offsets?: Offset[]): Frame {
  const items: Piece[] = [];
  const add = (spec: Boom, t: Transform, slot?: number) => {
    const tube: Piece = { kind: 'tube', id: items.length + 1, spec: { ...spec }, ...t, slot };
    items.push(tube);
    return (y: number, material: Clamp) =>
      items.push({
        kind: 'clamp',
        id: items.length + 1,
        parent: tube.id,
        diameter: spec.diameter,
        material,
        position: [0, y, 0],
        rotation: zero(),
      });
  };
  booms.forEach((b, i) => {
    const attach = add(b, nominalTube(i, b, offsets?.[i]), i);
    clampCenters(b.length).forEach((d, j) => attach(d - b.length / 2, j < 2 ? b.root : b.tip));
  });
  for (const { tube, center, axis, hardware, stations } of gearLayout(gear)) {
    if (!tube.installed) continue;
    const { installed, ...spec } = tube;
    const attach = add(spec, {
      position: center,
      rotation: angles(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), new Vector3(...axis))),
    });
    hardware.forEach((h, i) => {
      if (h.grams) attach(stations[i], h.material);
    });
  }
  return { items, poses: Array.from({ length: baseCount }, identity) };
}
// The editable position is the chosen pivot. Shape, mass and collision use
// the midpoint. Changing the pivot leaves the geometry in world space.
export const pivotDelta = (p: Piece): Offset =>
  p.kind === 'tube' ? rotate([0, ((p.pivot ?? 0) * p.spec.length) / 2, 0], quat(p.rotation)) : zero();
export function centerPose(p: Piece): Transform {
  const delta = pivotDelta(p);
  return { position: p.position.map((v, i) => v - delta[i]) as Offset, rotation: p.rotation };
}
export function setPivot(p: Piece, pivot: number) {
  const center = centerPose(p).position;
  p.pivot = pivot;
  p.position = plus(center, pivotDelta(p));
}
export function worldPoses(frame: Frame) {
  const index = new Map(frame.items.map((p) => [p.id, p]));
  const result = new Map<number, Transform>();
  const visiting = new Set<number>();
  function visit(p: Piece): Transform {
    const old = result.get(p.id);
    if (old) return old;
    if (visiting.has(p.id)) throw Error('不能循环连接零件');
    visiting.add(p.id);
    const parent = p.parent === undefined ? undefined : index.get(p.parent);
    if (p.parent !== undefined && !parent) throw Error('未找到连接的零件');
    const local = centerPose(p);
    const pose = parent ? combine(visit(parent), local) : local;
    result.set(p.id, pose);
    visiting.delete(p.id);
    return pose;
  }
  frame.items.forEach(visit);
  return result;
}
export function validateFrame(frame: Frame) {
  if (
    !frame ||
    !Array.isArray(frame.items) ||
    !Array.isArray(frame.poses) ||
    frame.poses.length !== baseCount ||
    frame.items.length > 512 ||
    frame.items.filter((p) => p.kind === 'tube').length > 256
  )
    throw Error('装配最多支持 512 个自装零件，其中圆管最多 256 根');
  if (frame.plates !== undefined) validatePlates(frame.plates);
  const ids = new Set<number>(),
    slots = new Set<number>();
  for (const t of [...frame.items, ...frame.poses]) {
    for (const v of [t.position, t.rotation])
      if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => Number.isFinite(x) && Math.abs(x) <= 100000))
        throw Error('位置或角度无效');
  }
  for (const p of frame.items) {
    if (!Number.isSafeInteger(p.id) || p.id < 1 || ids.has(p.id)) throw Error('零件编号无效');
    ids.add(p.id);
    if (p.pivot !== undefined && ![0, 1, -1].includes(p.pivot)) throw Error('旋转支点无效');
    if (p.slot !== undefined) {
      if (p.kind !== 'tube' || !Number.isInteger(p.slot) || p.slot < 0 || p.slot >= 4 || slots.has(p.slot))
        throw Error('动力组编号无效');
      slots.add(p.slot);
    }
    if (p.kind === 'catalog') {
      if (!(Number.isFinite(p.grams) && p.grams > 0 && p.grams <= 1e6) ||
        !p.ref || ![p.ref.pack, p.ref.part, p.ref.version, p.ref.category, p.ref.model, p.ref.vendor]
          .every(v => typeof v === 'string' && v.length <= 256) || !p.ref.part || !p.ref.model)
        throw Error('请检查模型库编号和附加质量（0–1000000 g）');
    }
    else if (p.kind === 'sensor') validateSensor(p);
    else if (p.kind === 'fastener') {
      if (p.partId !== undefined && (typeof p.partId !== 'string' || p.partId.length > 256))
        throw Error('紧固件型号无效');
      validateFastener(p.params);
    }
    else if (p.kind === 'plate') validateJob(p.plate, 'plate');
    else if (p.kind === 'tube') {
      checkBoom(p.spec, memberLimits);
      if (p.machining !== undefined) {
        if (!p.machining || !Array.isArray(p.machining.features) || !Number.isFinite(p.machining.stock))
          throw Error('圆管加工数据无效');
        validateJob(tubeJob(p.spec, p.machining), 'tube');
      }
    } else if (
      p.kind !== 'clamp' ||
      !clamps.includes(p.material) ||
      !(p.diameter >= 6 && p.diameter <= 100 && Number.isInteger(p.diameter * 2))
    )
      throw Error('管夹孔径应为 6–100 mm，步长 0.5 mm');
  }
  worldPoses(frame);
}
export function layout(frame: Frame) {
  const world = worldPoses(frame);
  return frame.items.map((item) => {
    const pose = world.get(item.id)!,
      center = pose.position,
      q = quat(pose.rotation);
    if (item.kind === 'fastener') {
      const axis = rotate([0, 0, 1], q);
      const m = fastenerMass(item.params);
      return {
        item, pose, center, axis, grams: m.grams, kg: m.grams / 1000,
        massCenter: plus(center, rotate([0, 0, m.z], q)),
        intrinsic: fastenerMoments(m, axis),
        ends: [center, plus(center, rotate([0, 0, -item.params.length_mm], q))],
        tube: undefined, specs: undefined,
      };
    }
    const axis = rotate([0, 1, 0], q);
    const tube = item.kind === 'tube' ? item.spec : undefined;
    const specs = tube ? analyzeBoom(tube, true) : undefined;
    const job =
      item.kind === 'plate'
        ? item.plate
        : item.kind === 'tube' && item.machining
          ? tubeJob(item.spec, item.machining)
          : undefined;
    const result = job && jobMass(job, q);
    const massCenter = result ? plus(center, result.delta) : center;
    const grams = result
      ? result.kg * 1000
      : item.kind === 'catalog' ? item.grams
      : item.kind === 'sensor'
        ? item.params.mass_g
        : item.kind === 'clamp'
          ? clampMass(item.diameter, item.material)
          : specs!.tubeG;
    const ends = [-1, 1].map((sign) => plus(center, rotate([0, (sign * (tube?.length ?? 0)) / 2, 0], q)));
    const kg = grams / 1000;
    let intrinsic: Offset | undefined = item.kind === 'sensor' ? sensorMoments(item, q) : undefined;
    if (result) intrinsic = result.intrinsic;
    else if (tube && specs) {
      const r2 = (tube.diameter ** 2 + specs.innerMm ** 2) / 4,
        axial = (kg * r2) / 2e6,
        transverse = (kg * (3 * r2 + tube.length ** 2)) / 12e6;
      intrinsic = [axis[1], axis[0], axis[2]].map((v) => transverse + (axial - transverse) * v * v) as Offset;
    }
    return { item, pose, tube, center, massCenter, axis, ends, grams, kg, intrinsic, specs };
  });
}
export function detach(f: Frame, p: Piece) {
  const pose = worldPoses(f).get(p.id)!;
  delete p.parent;
  delete p.pivot;
  Object.assign(p, pose);
}
export function removePiece(f: Frame, p: Piece) {
  const world = worldPoses(f);
  for (const child of f.items)
    if (child.parent === p.id) {
      delete child.parent;
      delete child.pivot;
      Object.assign(child, world.get(child.id));
    }
  f.items.splice(f.items.indexOf(p), 1);
}
export function attach(f: Frame, p: Piece, to: Piece, station: number) {
  const length = (t: Piece) => (t.kind === 'tube' ? t.spec.length : 0);
  const old = { ...p };
  p.parent = to.id;
  p.pivot = p.kind === 'tube' ? -station : 0;
  p.position = [0, station * (length(to) / 2 - (p.kind === 'clamp' && to.kind === 'tube' ? 10 : 0)), 0];
  p.rotation = zero();
  if (p.kind === 'sensor' || p.kind === 'fastener') {
    const top =
      to.kind === 'tube'
        ? to.spec.diameter / 2
        : to.kind === 'clamp'
          ? to.diameter / 2 + 3
          : to.kind === 'plate'
            ? to.plate.t / 2
            : to.kind === 'fastener' ? headTop(to.params) : to.kind === 'catalog' ? 0 : sensorSize(to)[2] / 2;
    p.position[2] = top + (p.kind === 'sensor' ? sensorSize(p)[2] / 2 : 0);
    if (p.kind === 'fastener' && to.kind === 'clamp') {
      p.position[0] = station * clampShape(to.diameter).pitch / 2;
      p.position[2] += 1; // top strap
    }
  }
  if (p.kind === 'clamp' && to.kind === 'tube') p.diameter = to.spec.diameter;
  try {
    worldPoses(f);
  } catch (e) {
    Object.assign(p, old);
    p.parent = old.parent;
    p.pivot = old.pivot;
    throw e;
  }
}
export function resizeClamps(f: Frame, p: Piece) {
  if (p.kind === 'tube')
    for (const child of f.items)
      if (child.parent === p.id && child.kind === 'clamp') child.diameter = p.spec.diameter;
}
export const designKeys = ['workshop/layout-a', 'workshop/layout-b'];
// A pair of exact float-safe values identifies the immutable saved layout.
// Match the running model, never the latest unsaved changes in a different tab.
export function designId(f: Frame) {
  const s = JSON.stringify(f);
  let a = 12345,
    b = 89123;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 16777619);
    b = Math.imul(b + s.charCodeAt(i), 65599);
  }
  return [a & 0xffffff, b & 0xffffff];
}
const cache = new Map<string, Frame>();
const prefix = 'workshop.layout.';
export function remember(f: Frame) {
  const key = designId(f).join('-'),
    s = JSON.stringify(f);
  cache.set(key, JSON.parse(s));
  if (cache.size > 16) cache.delete(cache.keys().next().value!);
  if (typeof localStorage === 'undefined') return;
  const history: string[] = JSON.parse(localStorage.getItem(prefix + 'index') ?? '[]').filter(
    (k: string) => k !== key,
  );
  localStorage.setItem(prefix + key, s);
  history.unshift(key);
  for (const k of history.splice(16)) localStorage.removeItem(prefix + k);
  localStorage.setItem(prefix + 'index', JSON.stringify(history));
}
export function recall(id: number[]) {
  const key = id.join('-');
  if (cache.has(key)) return cache.get(key);
  try {
    const f: Frame = JSON.parse(localStorage.getItem(prefix + key) ?? 'null');
    validateFrame(f);
    if (designId(f).join('-') === key) {
      cache.set(key, f);
      return f;
    }
  } catch {}
}
