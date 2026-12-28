import {
  type Job,
  type TubeJob,
  type Plate,
  type Machining,
  invalid,
  validValue,
  validSpec,
  extract,
  base,
} from './profile';
import type { Boom } from '../structure';

export type Plates = { upper?: Plate; lower?: Plate; linked: boolean };

export function tubeJob(spec: Boom, machining?: Machining): TubeJob {
  return {
    stock: machining?.stock ?? spec.length,
    rho: machining?.rho,
    features: machining?.features ?? [],
    mat: spec.tube === 'CFRP-UD' ? 2 : 3,
    dia: spec.diameter,
    t: spec.wall,
    l: spec.length,
  };
}

export function validateJob(p: Job, kind: 'center' | 'plate' | 'tube') {
  const pipe = kind === 'tube';
  if (
    !p ||
    !validSpec(extract(p)) ||
    p.mat >= 2 !== pipe ||
    'dia' in p !== pipe ||
    !Array.isArray(p.features) ||
    p.features.length > 12
  )
    throw Error('无效的材料规格或加工特征');
  if ('dia' in p) {
    if (!validValue('l', p.l)) throw Error('成品长度无效');
  } else {
    if (
      ![0, 1, 2].includes(p.outline) ||
      ![p.r, p.inset].every((x) => Number.isFinite(x) && x >= 0 && x <= 300) ||
      !Array.isArray(p.poly) ||
      p.poly.length > 60 ||
      p.poly.some(
        (a) =>
          !Array.isArray(a) || a.length !== 2 || !a.every((x) => Number.isFinite(x) && Math.abs(x) <= 300),
      )
    )
      throw Error('无效的板材外形');
    if (kind === 'center' && p.features[0]?.kind !== 'mount') throw Error('中心板缺少安装孔组');
  }
  const ids = new Set();
  for (const [i, f] of p.features.entries()) {
    if (
      !f ||
      typeof f.name !== 'string' ||
      !/^[一-龥0-9 ]{1,40}$/.test(f.name) ||
      !(pipe ? ['radial', 'long'] : ['mount', 'array', 'hole', 'slot', 'belt']).includes(f.kind) ||
      (f.kind === 'mount' && (kind !== 'center' || i !== 0)) ||
      ![f.x, f.y, f.d].every(Number.isFinite) ||
      Math.abs(f.x) > 3000 ||
      Math.abs(f.y) > (pipe ? 180 : 300) ||
      f.d < 0.5 ||
      f.d > 150 ||
      (['slot', 'belt', 'long'].includes(f.kind)
        ? !Number.isFinite(f.l) || f.l! <= f.d || f.l! > 1000
        : f.l !== undefined) ||
      (f.both !== undefined && (f.kind !== 'radial' || typeof f.both !== 'boolean')) ||
      (f.vert !== undefined && (f.kind !== 'slot' || typeof f.vert !== 'boolean')) ||
      (f.id !== undefined && (!Number.isSafeInteger(f.id) || f.id < 1 || ids.has(f.id)))
    )
      throw Error('加工特征参数无效');
    ids.add(f.id);
  }
  const err = invalid(p);
  if (err) throw Error(err);
}
export function validatePlates(plates: Plates) {
  if (!plates || typeof plates.linked !== 'boolean') throw Error('中心板关联无效');
  if (plates.upper !== undefined) validateJob(plates.upper, 'center');
  if (plates.lower !== undefined) validateJob(plates.lower, 'center');
  if (plates.linked) {
    const [u, l] = base().parts,
      a = (plates.upper ?? u).features[0],
      b = (plates.lower ?? l).features[0];
    if (a.x !== b.x || a.y !== b.y || a.d !== b.d) throw Error('关联安装孔不匹配');
  }
}
