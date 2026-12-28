import type { Offset } from './assembly';

export const headTypes = ['内六角圆柱头', '十字盘头', '十字沉头', '外六角头'] as const;
export type Head = (typeof headTypes)[number];
export const densities = { 碳钢: 7850, 不锈钢: 7930, 钛合金: 4430, 铝合金: 2700, 尼龙: 1150 };

export interface FastenerSpec {
  head: Head;
  diameter_mm: number;
  pitch_mm: number;
  length_mm: number;
  thread_mm: number;
  head_size_mm: number;
  head_height_mm: number;
  material: keyof typeof densities;
  density_kg_m3: number;
  alias?: string;
}

// Store all dimensions on the instance. Library entries may be deleted or imported for one session.
export type Fastener = { kind: 'fastener'; params: FastenerSpec; partId?: string };
export const fastenerKind = (p: FastenerSpec) => p.head === '外六角头' ? 'bolt' : 'screw';
export const fastenerType = (p: FastenerSpec) => fastenerKind(p) === 'bolt' ? '螺栓' : '螺钉';
export const fastenerSize = (p: FastenerSpec) => 'M' + p.diameter_mm + '×' + p.length_mm;
export const headTop = (p: FastenerSpec) => p.head === '十字沉头' ? 0 : p.head_height_mm;
export const shaftLength = (p: FastenerSpec) =>
  p.head === '十字沉头' ? +(p.length_mm - p.head_height_mm).toFixed(6) : p.length_mm;

export function validateFastener(p: FastenerSpec) {
  if (!p || !headTypes.includes(p.head) || typeof p.material !== 'string' ||
      !Object.prototype.hasOwnProperty.call(densities, p.material))
    throw Error('请选择头型和材料');
  if (p.alias !== undefined && (typeof p.alias !== 'string' || p.alias.length > 36))
    throw Error('名称最多 36 个字符');
  const check = (n: number, min: number, max: number, name: string, unit = 'mm') => {
    if (!Number.isFinite(n) || n < min || n > max)
      throw Error(name + '范围 ' + min + '–' + max + ' ' + unit);
  };
  check(p.diameter_mm, 0.5, 64, '公称直径');
  check(p.pitch_mm, 0.05, p.diameter_mm / 2, '螺距');
  check(p.length_mm, 1, 1000, '公称长度');
  check(p.head_height_mm, 0.1, 100, '头高');
  check(p.head_size_mm, 0.5, 150, p.head === '外六角头' ? '对边宽' : '头径');
  if (p.head_size_mm <= p.diameter_mm) throw Error('头部尺寸须大于公称直径');
  if (shaftLength(p) <= 0) throw Error('沉头螺钉的总长须大于头高');
  check(p.thread_mm, p.pitch_mm, shaftLength(p), '螺纹长度');
  check(p.density_kg_m3, 100, 25000, '密度', 'kg/m³');
}

export function isFastenerPart(part: { kind: string; visual?: { template: string }; parameters: FastenerSpec }) {
  if (part.visual?.template !== 'fastener') return false;
  try {
    validateFastener(part.parameters);
    return part.kind === fastenerKind(part.parameters);
  } catch {
    return false;
  }
}

// Axisymmetric estimate in mm, g. Z=0 is the mounting face, with the tip at -L.
// Use equivalent cylinders for head, plain shank and pitch-diameter thread.
export function fastenerMass(p: FastenerSpec) {
  const d = p.diameter_mm, h = p.head_height_mm, w = p.head_size_mm;
  const headArea = p.head === '外六角头' ? Math.sqrt(3) * w * w / 2
    : p.head === '十字沉头' ? Math.PI * (w * w + w * d + d * d) / 12
    : Math.PI * w * w / 4 * (p.head === '十字盘头' ? 0.76 : 0.88);
  const plain = shaftLength(p) - p.thread_mm;
  const sections = [
    [headArea, h, headTop(p) - h / 2],
    [Math.PI * d ** 2 / 4, plain, headTop(p) - h - plain / 2],
    [Math.PI * (d - 0.65 * p.pitch_mm) ** 2 / 4, p.thread_mm, -p.length_mm + p.thread_mm / 2],
  ].map(([area, height, z]) => ({ g: area * height * p.density_kg_m3 / 1e6, r2: area / Math.PI, height, z }));
  const grams = sections.reduce((sum, s) => sum + s.g, 0);
  const z = sections.reduce((sum, s) => sum + s.g * s.z, 0) / grams;
  const axial = sections.reduce((sum, s) => sum + s.g * s.r2 / 2, 0);
  const transverse = sections.reduce((sum, s) =>
    sum + s.g * ((3 * s.r2 + s.height ** 2) / 12 + (s.z - z) ** 2), 0);
  return { grams, z, axial, transverse };
}

export function fastenerMoments(m: ReturnType<typeof fastenerMass>, axis: Offset): Offset {
  // Project from workshop axes onto forward, right, down and convert g·mm² to kg·m².
  return [axis[1], axis[0], axis[2]].map(
    v => (m.transverse + (m.axial - m.transverse) * v ** 2) / 1e9,
  ) as Offset;
}
