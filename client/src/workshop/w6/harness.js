// Coordinates in the workshop frame, in mm. Ports are proposed envelopes,
// not connector pin positions. Wire sizes drive the preview geometry only.
import { Curve, Vector3 } from 'three';
import wires from '../parts/aircraft-wires.parts.json';
import { joints, modules } from './rig';

const spec = (awg) => {
  const p = wires.parts.find((w) => w.id === 'Daburn-2616-' + awg);
  return { pack: wires.id, id: p.id, awg, diameter: p.parameters.outer_mm };
};
const main = spec(12),
  drive = spec(16),
  signal = spec(24);
export const circuits = {
  power: { label: '动力电源', colors: ['#ec2429', '#141e2e'], types: [main, drive] },
  bus: { label: 'RS-485 通信', colors: ['#0877ed', '#04dae2'], types: [signal] },
  stop: { label: '急停信号', colors: ['#ffc014', '#a270ed'], types: [signal] },
};
export const cableKinds = Object.keys(circuits);
// Cubic uniform spline with repeated end points. Smoothing happens within
// the hull of the control polygon, including the tight turn by the wheel.
class CablePath extends Curve {
  constructor(points) {
    super();
    const v = points.map((p) => new Vector3(...p));
    this.p = [v[0], v[0], ...v, v.at(-1), v.at(-1)];
    this.arcLengthDivisions = Math.max(120, points.length * 12);
  }
  getPoint(t, out = new Vector3()) {
    const p = this.p,
      n = p.length - 3,
      i = Math.min(n - 1, Math.floor(t * n)),
      u = t * n - i;
    const u2 = u * u,
      u3 = u2 * u;
    return out
      .copy(p[i])
      .multiplyScalar((1 - u) ** 3 / 6)
      .addScaledVector(p[i + 1], (4 - 6 * u2 + 3 * u3) / 6)
      .addScaledVector(p[i + 2], (1 + 3 * u + 3 * u2 - 3 * u3) / 6)
      .addScaledVector(p[i + 3], u3 / 6);
  }
}
export const curveFor = (points) => new CablePath(points);
const length = (points) => curveFor(points).getLength();
const round = (x) => Math.round(x * 100) / 100;
const node = (name) => modules.find((p) => p.name === name).id;
const electronics = node('Electrics'),
  lid = node('Top');

// A service loop follows the leading face of the front linkage. Keep its
// centreline length constant as the knee changes angle. The distal points
// are fixed in the rotating front rod frame, including its lower port.
function wheelPath(poses, { s, leg, drive: wheelMotor }, bulge) {
  const H = poses.get(1).position[2];
  const [, ky, kz] = poses.get(leg[0].rod).position;
  const [, wy, wz] = poses.get(wheelMotor).position;
  const ty = (ky - wy) / 195,
    tz = (kz - wz) / 195;
  const a = (ky - 65) / 110,
    b = (kz - H) / 110;
  const joint = (x, y, z) => [s * x, y, z];
  const arm = (x, t, n) => joint(x, 65 + a * t - b * n, H + b * t + a * n);
  const rod = (x, t, n) => joint(x, wy + ty * t + tz * n, wz + tz * t - ty * n);
  const theta = (poses.get(wheelMotor).rotation[0] * Math.PI) / 180;
  const port = (x) =>
    joint(x, wy + 18 * (s * Math.cos(theta) + Math.sin(theta)), wz + 18 * (s * Math.sin(theta) - Math.cos(theta)));
  return [
    joint(95, 0, H - 15),
    joint(112, 0, H - 15),
    joint(137, 1, H - 18),
    joint(146, 13, H - 25 - bulge * 0.55),
    joint(146, 41, H - 30 - bulge),
    arm(146, 39, -14),
    arm(148, 70, -5),
    arm(154, 86, 2),
    joint(155, ky + 12, kz + 26),
    joint(154, ky + 29, kz + 5),
    joint(154, ky + 25, kz - 13),
    rod(154, 170, 20),
    rod(154, 142, 12),
    rod(154, 104, 18),
    rod(154, 82, 24),
    // Turn around the leading edge to the inboard face, clear of the tire.
    rod(154, 69, 47),
    rod(144, 60, 58),
    rod(133, 51, 54),
    rod(133, 40, 36),
    rod(133, 22, 28),
    ...(s === 1 ? [rod(131, 17, 27)] : [rod(133, 2, 26), rod(133, -14, 25), rod(131, -23, 17)]),
    port(127),
    port(149),
    port(152),
  ];
}

const targets = new Map();
function wheelCable(poses, side) {
  const path = (v) => wheelPath(poses, side, v);
  if (!targets.has(side.s)) {
    // Budget = longest route in the preview envelope + a small geometric margin.
    const max = Math.max(
      ...Array.from({ length: 71 }, (_, i) => {
        const nominal = new Map(modules.map((p) => [p.id, p.place(200 + i)]));
        return length(wheelPath(nominal, side, 0));
      }),
    );
    targets.set(side.s, Math.ceil(max) + 5);
  }
  const target = targets.get(side.s);
  let lo = 0,
    hi = 86;
  for (let i = 0; i < 16; i++) {
    const m = (lo + hi) / 2;
    if (length(path(m)) < target) lo = m;
    else hi = m;
  }
  return path((lo + hi) / 2);
}

export function harness(poses) {
  if (!poses.has(electronics)) return [];
  const list = [],
    H = poses.get(1).position[2];
  function add(id, label, ends, kinds, points, clips = [], plugs = [true, true]) {
    if (!ends.every((n) => poses.has(n))) return;
    const pairs = kinds.map((kind) => ({
      kind,
      wire: kind === 'power' ? (id === 'battery' ? main : drive) : signal,
    }));
    list.push({ id, label, ends, pairs, points, clips, plugs, lengthMm: round(length(points)) });
  }
  const body = (x, y, z) => [x, y, H + z];
  add(
    'battery',
    '电池 → 配电',
    [electronics],
    ['power'],
    [
      body(-18, -90, -22),
      body(-18, -105, -22),
      body(-17, -115, -14),
      body(-14, -116, 4),
      body(-10, -108, 19),
      body(-10, -93, 23),
      body(-10, -80, 23),
    ],
    [3],
  );
  add(
    'estop',
    '急停 → 主控',
    [lid, electronics],
    ['stop'],
    [
      body(0, -102, 54.5),
      body(0, -102, 45),
      body(8, -107, 35),
      body(25, -105, 31),
      body(30, -95, 30),
      body(30, -80, 30),
    ],
  );
  for (const side of joints) {
    const { s, leg, drive: wheel } = side,
      [front, rear] = leg.map((p) => p.m);
    const key = s < 0 ? 'L' : 'R',
      text = s < 0 ? '左' : '右';
    const loc = (x, y, z) => body(s * x, y, z);
    const lower = (j) => j * 65 + s * 18,
      upper = (j) => j * 65 - s * 18;
    const feed = (id, name, ends, kinds, points, clips) => add(key + id, text + name, ends, kinds, points, clips);
    // Independent hip supplies. Place power and data at the two rear openings.
    for (const { j, m } of leg) {
      const y = lower(j);
      feed(
        j === 1 ? '_front' : '_rear',
        j === 1 ? '前髋电源' : '后髋电源',
        [electronics, m],
        ['power'],
        [
          loc(50, j * 57, 15),
          loc(59, j * 57, 15),
          loc(64, j * 59, 4),
          loc(65, y, -12),
          loc(73, y, -18),
          loc(87, y, -18),
        ],
      );
    }
    // One bus per side. An uninstalled hip breaks its downstream data path.
    feed(
      '_bus1',
      '主控 → 后髋',
      [electronics, rear],
      ['bus'],
      [loc(50, -53, 36), loc(60, -53, 36), loc(68, upper(-1), 28), loc(75, upper(-1), 18), loc(87, upper(-1), 18)],
    );
    feed(
      '_bus2',
      '后髋 → 前髋',
      [rear, front],
      ['bus'],
      [
        loc(87, lower(-1), -13),
        loc(77, lower(-1), -13),
        loc(74, -43, 6),
        loc(74, -19, 28),
        loc(74, 4, 36),
        loc(74, 39, 33),
        loc(75, upper(1), 18),
        loc(87, upper(1), 18),
      ],
      [4],
    );
    feed(
      '_feed',
      '轮端电源引出',
      [electronics, wheel],
      ['power'],
      [loc(50, 9, 14), loc(59, 9, 14), loc(66, 6, 1), loc(71, 2, -12), loc(79, 0, -16.6), loc(95, 0, -16.6)],
    );
    feed(
      '_bus3',
      '前髋 → 轮端引出',
      [front, rear, wheel],
      ['bus'],
      [
        loc(87, lower(1), -13),
        loc(77, lower(1), -13),
        loc(72, 40, -24),
        loc(70, 18, -23),
        loc(77, 4, -13.1),
        loc(95, 0, -13.1),
      ],
    );
    if (poses.has(wheel)) {
      add(
        key + '_flex',
        text + '轮端随动线束',
        [electronics, leg[0].arm, leg[0].rod, wheel],
        poses.has(rear) ? ['power', 'bus'] : ['power'],
        wheelCable(poses, side),
        [2, 6, 12, 14],
      );
    }
  }
  return list;
}
export function harnessSnapshot(routes) {
  return {
    units: 'mm',
    axes: 'X right, Y forward, Z up',
    curve: 'uniform cubic B-spline, repeat each end twice',
    description: '供空间布置预览，长度为线束中心线估算。线径与接头仅示意。质量已包含在配电预算。',
    circuits,
    routes: routes.map(({ points, ...rest }) => ({ ...rest, points: points.map((p) => p.map(round)) })),
  };
}
