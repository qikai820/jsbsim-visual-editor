import pack from './parts/structure.parts.json';

export const tubes = ['CFRP-UD', 'AL6061-T6'] as const;
export const clamps = ['CLAMP-AL', 'CLAMP-PA6'] as const;
export type Tube = (typeof tubes)[number];
export type Clamp = (typeof clamps)[number];
export interface Boom {
  tube: Tube;
  length: number;
  diameter: number;
  wall: number;
  root: Clamp;
  tip: Clamp;
  load: number;
}
export const material = (id: Tube | Clamp) => pack.parts.find((p) => p.id === id)!;
export const defaultBoom = (): Boom => ({
  tube: 'CFRP-UD',
  length: 290,
  diameter: 22,
  wall: 1,
  root: 'CLAMP-AL',
  tip: 'CLAMP-AL',
  load: 20,
});
export const defaultFrame = () => Array.from({ length: 4 }, defaultBoom);
export const rootRadius = 35; // from centre of airframe to start of tube, mm
export const clampCenters = (length: number) => [44, 76, length - 40, length - 21];
export const limits = {
  length: [180, 690, 1],
  diameter: [10, 40, 0.5],
  wall: [0.1, 5, 0.1],
  load: [0, 1000, 0.1],
} as const;
export const gearLimits = { ...limits, length: [100, 600, 1], diameter: [6, 36, 0.5] } as const;
export const memberLimits = { ...limits, length: [25, 3000, 1], diameter: [6, 100, 0.5] } as const;
export function checkBoom(b: Boom, range: typeof limits | typeof gearLimits | typeof memberLimits = limits) {
  if (!b || !tubes.includes(b.tube) || !clamps.includes(b.root) || !clamps.includes(b.tip))
    throw Error('未知管材或管夹');
  for (const key of Object.keys(range) as (keyof typeof limits)[]) {
    const [min, max, step] = range[key],
      value = b[key];
    if (
      !Number.isFinite(value) ||
      value < min ||
      value > max ||
      Math.abs(value / step - Math.round(value / step)) > 1e-7
    )
      throw Error('尺寸或载荷超出范围，请核对输入步长');
  }
  if (2 * b.wall >= b.diameter) throw Error('壁厚必须小于外径的一半');
}
export function clampShape(diameter: number) {
  const { width_mm, bolt_mm } = material('CLAMP-AL').parameters;
  return {
    width: diameter + 14,
    height: diameter + 6,
    depth: width_mm!,
    bore: diameter,
    hole: bolt_mm!,
    pitch: diameter + 7,
  };
}
export function clampMass(diameter: number, id: Clamp) {
  const { width, height, depth, bore, hole } = clampShape(diameter);
  const volume =
    (width * height - (Math.PI * bore ** 2) / 4) * depth - ((2 * Math.PI * hole ** 2) / 4) * height;
  return (volume * material(id).parameters.density_kg_m3) / 1e6;
}
// Geometry in mm, E in N/mm², mass in g. Ideal outer root clamp
// restrains rotation. The test force is perpendicular at the free end.
export function analyzeBoom(b: Boom, single = false) {
  checkBoom(b, single ? memberLimits : limits);
  const { length, diameter: D, wall, load } = b;
  const mat = material(b.tube).parameters;
  const d = D - 2 * wall,
    area = (Math.PI * (D ** 2 - d ** 2)) / 4;
  const I = (Math.PI * (D ** 4 - d ** 4)) / 64,
    Z = (2 * I) / D;
  const EI = mat.bending_GPa! * 1000 * I;
  const span = single ? length - 20 : length - clampCenters(length)[1] - clampShape(D).depth / 2;
  const tubeG = (area * length * mat.density_kg_m3) / 1e6;
  const count = single ? 1 : 2;
  const rootG = count * clampMass(D, b.root),
    tipG = count * clampMass(D, b.tip);
  const stiffness = (3 * EI) / span ** 3,
    stress = (load * span) / Z;
  const reference = mat.reference_MPa!;
  return {
    innerMm: d,
    areaMm2: area,
    secondMomentMm4: I,
    sectionModulusMm3: Z,
    tubeG,
    rootG,
    tipG,
    totalG: tubeG + rootG + tipG,
    spanMm: span,
    flexuralRigidityNm2: EI / 1e6,
    stiffnessNPerMm: stiffness,
    deflectionMm: load / stiffness,
    stressMPa: stress,
    referenceMPa: reference,
    referenceMomentNm: (reference * Z) / 1000,
    utilization: stress / reference,
    deflectionRatio: load / stiffness / span,
  };
}
export const structureKeys = Array.from({ length: 4 }, (_, i) => 'workshop/boom-' + i);
// 9 bits length, 6 diameter, 6 wall and 3 material flags. Exact on
// float32 monitors. Load is a sizing case, not a force applied in simulation.
export function encodeBoom(b: Boom) {
  checkBoom(b);
  return (
    (b.length - 180) |
    ((b.diameter * 2 - 20) << 9) |
    (Math.round(b.wall * 10) << 15) |
    (tubes.indexOf(b.tube) << 21) |
    (clamps.indexOf(b.root) << 22) |
    (clamps.indexOf(b.tip) << 23)
  );
}
export function decodeBoom(code: number): Boom | undefined {
  if (!Number.isInteger(code) || code < 0 || code >= 2 ** 24) return;
  const b = {
    ...defaultBoom(),
    length: 180 + (code & 511),
    diameter: 10 + ((code >>> 9) & 63) / 2,
    wall: ((code >>> 15) & 63) / 10,
    tube: tubes[(code >>> 21) & 1],
    root: clamps[(code >>> 22) & 1],
    tip: clamps[(code >>> 23) & 1],
  };
  try {
    checkBoom(b);
    return b;
  } catch {
    return;
  }
}
