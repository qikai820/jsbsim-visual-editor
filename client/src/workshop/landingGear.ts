import { type Boom, analyzeBoom, checkBoom, clamps, tubes, gearLimits } from './structure';
import type { Offset } from './assembly';

export type GearTube = Boom & { installed: boolean };
export interface LandingGear {
  tubes: GearTube[];
  shifts: Offset[];
}
export const gearNames = ['左后支腿', '左前支腿', '右后支腿', '右前支腿', '左滑橇', '右滑橇'];
export const gearKeys = Array.from({ length: 8 }, (_, i) => 'workshop/gear-' + i);
export const gearSide = (i: number) => (i < 4 ? Math.floor(i / 2) : i - 4);
export const defaultTube = (i: number): GearTube => ({
  installed: true,
  tube: 'CFRP-UD',
  length: i < 4 ? 165 : 320,
  diameter: i < 4 ? 14 : 16,
  wall: 1,
  root: 'CLAMP-AL',
  tip: 'CLAMP-PA6',
  load: 20,
});
export const defaultGear = (): LandingGear => ({
  tubes: gearNames.map((_, i) => defaultTube(i)),
  shifts: [
    [0, 0, 0],
    [0, 0, 0],
  ],
});

// Each leg runs from the plate to a shoe above its rail. Equal legs keep
// the rail level. Unequal legs define the inclination through the two shoes.
const drop = (b: GearTube) => Math.sqrt(b.length ** 2 - 72 ** 2 - 16 ** 2);
export function checkGear(g: LandingGear) {
  if (
    !g ||
    !Array.isArray(g.tubes) ||
    g.tubes.length !== 6 ||
    !Array.isArray(g.shifts) ||
    g.shifts.length !== 2
  )
    throw Error('起落架装配数据无效');
  for (const offset of g.shifts)
    if (
      !Array.isArray(offset) ||
      offset.length !== 3 ||
      !offset.every((x) => Number.isInteger(x) && Math.abs(x) <= 127)
    )
      throw Error('起落架偏移超出范围');
  for (const t of g.tubes) {
    checkBoom(t, gearLimits);
    if (typeof t.installed !== 'boolean') throw Error('起落架安装状态无效');
  }
  for (const side of [0, 1]) {
    const rail = g.tubes[4 + side],
      rear = g.tubes[2 * side],
      front = g.tubes[2 * side + 1];
    if (!rail.installed) continue;
    if (!rear.installed && !front.installed) throw Error('请先拆下同侧滑橇，或先装一根支腿');
    const min = Math.ceil(
      Math.hypot(162, rear.installed && front.installed ? drop(rear) - drop(front) : 0) + 24,
    );
    if (rail.length < min) throw Error((side ? '右' : '左') + '滑橇至少需要 ' + min + ' mm');
  }
}
export function gearLayout(g: LandingGear) {
  checkGear(g);
  return g.tubes.map((tube, i) => {
    const side = gearSide(i),
      s = side ? 1 : -1,
      sign = i % 2 ? 1 : -1;
    const [x, y, z] = g.shifts[side],
      a = g.tubes[side * 2],
      b = g.tubes[side * 2 + 1],
      rail = g.tubes[4 + side];
    const rear = drop(a.installed ? a : b),
      front = drop(b.installed ? b : a);
    const pitch = Math.hypot(162, rear - front);
    const axis: Offset =
      i < 4
        ? [(s * 72) / tube.length, (sign * 16) / tube.length, -drop(tube) / tube.length]
        : [0, 162 / pitch, (rear - front) / pitch];
    const center: Offset =
      i < 4
        ? [x + s * 104, y + 73 * sign, z - 27 - drop(tube) / 2]
        : [x + s * 140, y, z - 27 - (rear + front) / 2 - rail.diameter / 2 - 3];
    const at = (dist: number) => center.map((c, j) => c + axis[j] * dist) as Offset;
    const ends = [at(-tube.length / 2), at(tube.length / 2)];
    const stations = i < 4 ? [-tube.length / 2 + 10, tube.length / 2 - 10] : [-pitch / 2, pitch / 2];
    const specs = analyzeBoom(tube, true);
    const hardware = stations.map((d, k) => ({
      pos: at(d),
      material: k ? tube.tip : tube.root,
      grams: i >= 4 && !g.tubes[2 * side + k].installed ? 0 : k ? specs.tipG : specs.rootG,
    }));
    const grams = tube.installed ? specs.tubeG + hardware[0].grams + hardware[1].grams : 0;
    return { tube, side, center, axis, ends, hardware, stations, specs, grams };
  });
}
export function gearPoints(g: LandingGear) {
  const points: { kg: number; pos: Offset; intrinsic?: Offset }[] = [];
  for (const { tube, axis, center, specs, hardware } of gearLayout(g)) {
    if (!tube.installed) continue;
    const kg = specs.tubeG / 1000,
      r2 = (tube.diameter ** 2 + specs.innerMm ** 2) / 4;
    const axial = (kg * r2) / 2e6,
      transverse = (kg * (3 * r2 + tube.length ** 2)) / 12e6;
    // Model moments are about forward, right and down axes respectively.
    const intrinsic = [axis[1], axis[0], axis[2]].map(
      (v) => transverse + (axial - transverse) * v * v,
    ) as Offset;
    points.push({ kg, pos: center, intrinsic });
    for (const c of hardware) if (c.grams) points.push({ kg: c.grams / 1000, pos: c.pos });
  }
  return points;
}
// Separate 24-bit float-safe codes for each tube and each side translation.
// A zero code denotes a removed tube. The project retains its last dimensions.
export function encodeGear(g: LandingGear) {
  checkGear(g);
  return [
    ...g.tubes.map((t) =>
      !t.installed
        ? 0
        : (t.length - 100) |
          ((2 * t.diameter - 12) << 9) |
          (Math.round(10 * t.wall) << 15) |
          (tubes.indexOf(t.tube) << 21) |
          (clamps.indexOf(t.root) << 22) |
          (clamps.indexOf(t.tip) << 23),
    ),
    ...g.shifts.map(([x, y, z]) => (x + 127) * 65536 + (y + 127) * 256 + z + 127),
  ];
}
export function decodeGear(codes: number[]): LandingGear | undefined {
  if (codes.length !== 8 || !codes.every((c) => Number.isInteger(c) && c >= 0 && c < 2 ** 24)) return;
  const g = defaultGear();
  codes.slice(0, 6).forEach((c, i) => {
    if (!c) {
      g.tubes[i].installed = false;
      return;
    }
    Object.assign(g.tubes[i], {
      length: (c & 511) + 100,
      diameter: 6 + ((c >>> 9) & 63) / 2,
      wall: ((c >>> 15) & 63) / 10,
      tube: tubes[(c >>> 21) & 1],
      root: clamps[(c >>> 22) & 1],
      tip: clamps[(c >>> 23) & 1],
    });
  });
  g.shifts = codes.slice(6).map((c) => [(c >> 16) - 127, ((c >> 8) & 255) - 127, (c & 255) - 127]);
  try {
    checkGear(g);
    return g;
  } catch {
    return;
  }
}
