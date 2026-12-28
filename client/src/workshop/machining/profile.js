export const names = ['上中心板', '下中心板', '新增板材', '新增圆管', '圆管毛坯'],
  matNames = ['碳纤维板', '玻璃纤维板', '碳纤维管', '铝合金管'],
  density = [1.6, 1.85, 1.6, 2.7];
export const rhoOf = (p) => p.rho ?? density[p.mat];
export const base = () => ({
  link: true,
  parts: [
    {
      w: 184,
      h: 198,
      t: 2,
      mat: 0,
      outline: 0,
      inset: 20,
      r: 8,
      poly: [],
      features: [
        { name: '安装孔', kind: 'mount', x: 78, y: 82, d: 4.2 },
        { name: '飞控孔', kind: 'array', x: 15.25, y: 15.25, d: 3.2 },
        { name: '走线孔', kind: 'hole', x: 0, y: 0, d: 16 },
        { name: '绑带槽', kind: 'belt', x: 45, y: 48, d: 7, l: 46 },
      ],
    },
    {
      w: 184,
      h: 198,
      t: 2.5,
      mat: 1,
      outline: 1,
      inset: 12,
      r: 12,
      poly: [],
      features: [
        { name: '安装孔', kind: 'mount', x: 78, y: 82, d: 4.2 },
        { name: '中心孔', kind: 'hole', x: 0, y: 0, d: 36 },
        { name: '绑带槽', kind: 'belt', x: 53, y: 56, d: 9, l: 60 },
      ],
    },
    { w: 160, h: 110, t: 2, mat: 0, outline: 1, inset: 16, r: 3, poly: [], features: [] },
    { l: 290, stock: 290, dia: 22, t: 1, mat: 2, features: [] },
    { l: 300, stock: 300, dia: 16, t: 1, mat: 2, features: [] },
  ],
});
const pi = Math.PI,
  rad = pi / 180,
  hypot = Math.hypot;
function smooth(points, r) {
  if (!r) return points;
  const result = [];
  points.forEach(([x, y], i) => {
    const a = points[(i - 1 + points.length) % points.length],
      b = points[(i + 1) % points.length];
    const trim = (pt) => {
      let u = pt[0] - x,
        v = pt[1] - y,
        f = Math.min(0.495, r / (hypot(u, v) || 1));
      return [x + u * f, y + v * f];
    };
    const [ax, ay] = trim(a),
      [bx, by] = trim(b);
    for (let j = 0; j <= 7; j++) {
      const t = j / 7,
        k = 1 - t;
      result.push([k * k * ax + 2 * k * t * x + t * t * bx, k * k * ay + 2 * k * t * y + t * t * by]);
    }
  });
  return result;
}
function profile(p) {
  const a = p.w / 2,
    b = p.h / 2;
  if (p.outline === 2 && p.poly.length >= 3) return p.poly;
  if (p.outline === 1)
    return smooth(
      [
        [-a, b],
        [a, b],
        [a, -b],
        [-a, -b],
      ],
      p.r * 1.15,
    );
  const x = Math.min(p.inset, a * 0.65),
    y = Math.min(p.inset, b * 0.65);
  const corner = [
    [a * 0.32, b - y],
    [a * 0.67, b],
    [a, b],
    [a, b * 0.68],
    [a - x, b * 0.32],
  ];
  return smooth(
    [
      ...corner,
      ...corner
        .slice()
        .reverse()
        .map(([u, v]) => [u, -v]),
      ...corner.map(([u, v]) => [-u, -v]),
      ...corner
        .slice()
        .reverse()
        .map(([u, v]) => [-u, v]),
    ],
    p.r * 1.36,
  );
}
function capsule(x, y, d, l = d, v = false) {
  const a = Math.max(0, (l - d) / 2),
    r = d / 2,
    out = [];
  for (const z of [1, -1])
    for (let j = 0; j <= 24; j++) {
      const t = (j / 24 - 0.5) * pi + (z < 0 ? pi : 0),
        u = z * a + r * Math.cos(t),
        w = r * Math.sin(t);
      if (a || j < 24) out.push(v ? [x - w, y + u] : [x + u, y + w]);
    }
  return out;
}
function cuts(p) {
  const q = [];
  p.features.forEach((f, i) => {
    const add = (x, y, vertical = false) => {
      const half = ((f.l ?? f.d) - f.d) / 2,
        dx = vertical ? 0 : half,
        dy = vertical ? half : 0;
      q.push({
        x,
        y,
        start: [x - dx, y - dy],
        end: [x + dx, y + dy],
        pts: capsule(x, y, f.d, f.l, vertical),
        i,
        f,
      });
    };
    if (['mount', 'array'].includes(f.kind)) {
      for (const a of [1, -1]) for (const b of [1, -1]) add(f.x * a, f.y * b);
    } else if (f.kind === 'belt') {
      add(f.x, 0, true);
      add(-f.x, 0, true);
      add(0, f.y);
      add(0, -f.y);
    } else add(f.x, f.y, !!f.vert);
  });
  return q;
}
function area(P) {
  return Math.abs(
    P.reduce((s, [x, y], i) => {
      let [u, v] = P[(i + 1) % P.length];
      return s + x * v - y * u;
    }, 0) / 2,
  );
}
function inside(P, [x, y]) {
  let inside = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [ax, ay] = P[i],
      [bx, by] = P[j];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}
function cross(a, b, c, d) {
  const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}
function distance(p, a, b) {
  const u = b[0] - a[0],
    v = b[1] - a[1],
    dx = p[0] - a[0],
    dy = p[1] - a[1];
  const t = Math.min(1, Math.max(0, (dx * u + dy * v) / (u * u + v * v || 1)));
  return hypot(dx - t * u, dy - t * v);
}
// Use the capsule centerlines to detect narrow overlaps and tangencies
// independently of the sampling resolution of the preview and DXF polylines.
function clearance(a, b, c, d) {
  if (cross(a, b, c, d)) return 0;
  return Math.min(distance(a, c, d), distance(b, c, d), distance(c, a, b), distance(d, a, b));
}
function badPoly(P) {
  const n = P.length;
  if (n < 3 || area(P) < 10) return true;
  return P.some((a, i) => {
    const b = P[(i + 1) % n];
    if (hypot(a[0] - b[0], a[1] - b[1]) < 0.5) return true;
    return P.some((c, j) => {
      if (i === j || j === (i + 1) % n || i === (j + 1) % n) return false;
      return clearance(a, b, c, P[(j + 1) % n]) < 1e-7;
    });
  });
}
const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
function invalid(p) {
  if (p.features.some((f) => f.l && f.l <= f.d)) return '槽长需大于槽宽';
  if (p.dia) {
    if (2 * p.t >= p.dia) return '壁厚需小于外径的一半';
    if (p.l > p.stock) return '成品长度超过原管长度';
    const all = [];
    for (const f of p.features) {
      if (f.d >= p.dia - 2 * p.t) return f.name + '宽度需小于管内径';
      const a = (f.l || f.d) / 2;
      if (f.x <= a || f.x + a >= p.l) return f.name + '超出管端';
      for (const angle of f.both ? [f.y, f.y + 180] : [f.y]) {
        const conflict = all.find(
          (k) =>
            Math.abs(k.x - f.x) <= a + k.a &&
            Math.abs(wrap(k.angle - angle)) * rad <=
              Math.asin(k.d / (p.dia - 2 * p.t)) + Math.asin(f.d / (p.dia - 2 * p.t)),
        );
        if (conflict) return f.name + '与' + conflict.name + '的管壁开口范围重叠';
        all.push({ x: f.x, a, d: f.d, angle, name: f.name });
      }
    }
  } else {
    if (p.outline === 2 && badPoly(p.poly)) return '轮廓自交、顶点重复或面积过小';
    if (p.outline === 0 && p.inset > Math.min(p.w, p.h) * 0.325) return '收腰深度超过板幅范围';
    if (p.outline !== 2 && p.r > Math.min(p.w, p.h) * 0.4) return '圆角大小超过板幅范围';
    const outer = profile(p),
      cc = cuts(p);
    if (outer.some(([x, y]) => Math.abs(x) > p.w / 2 + 0.001 || Math.abs(y) > p.h / 2 + 0.001))
      return '外形超出板坯';
    for (let i = 0; i < cc.length; i++) {
      const a = cc[i];
      if (
        !inside(outer, [a.x, a.y]) ||
        outer.some((p, k) => clearance(a.start, a.end, p, outer[(k + 1) % outer.length]) <= a.f.d / 2 + 1e-7)
      )
        return a.f.name + '越过外形';
      const other = cc
        .slice(0, i)
        .find((b) => clearance(a.start, a.end, b.start, b.end) <= (a.f.d + b.f.d) / 2 + 1e-7);
      if (other) return a.f.name + '与' + other.f.name + '重叠';
    }
  }
  return '';
}
const boardSizes = [
  [100, 100],
  [100, 150],
  [150, 150],
  [160, 110],
  [184, 198],
  [200, 200],
  [200, 250],
  [200, 300],
  [250, 300],
  [300, 300],
  [300, 400],
  [400, 500],
];
const boardGauges = [0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8];
const roundSizes = [
  [8, 1],
  [10, 1],
  [12, 1],
  [14, 1],
  [16, 1],
  [18, 1],
  [20, 1],
  [22, 1],
  [25, 1],
  [25, 1.5],
  [28, 1.5],
  [30, 1.5],
  [32, 2],
  [35, 2],
  [40, 2],
  [50, 2],
];
const lengths = [300, 320, 500, 600, 800, 1000, 1500, 2000];
const measure = {
  w: ['板宽 X', 40, 600, 0.1],
  h: ['板长 Y', 40, 600, 0.1],
  t: ['板厚', 0.5, 12, 0.1],
  rho: ['密度 (g/cm³)', 0.1, 25, 0.01],
  dia: ['外径 D', 6, 100, 0.5],
  wall: ['壁厚 t', 0.1, 5, 0.1],
  stock: ['原管长', 25, 3000, 1],
  l: ['成品长', 25, 3000, 1],
};
const extract = (p) => ({
  mat: p.mat,
  t: p.t,
  rho: rhoOf(p),
  ...(p.mat < 2 ? { w: p.w, h: p.h } : { dia: p.dia, stock: p.stock }),
});
const keys = (pipe) => (pipe ? ['dia', 'wall', 'stock', 'l', 'rho'] : ['w', 'h', 't', 'rho']);
const safe = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const matCode = ['CFRP', 'GFRP', 'CFRP', '6061-T6'];
const fmt = (p) => (p.mat < 2 ? `${p.w} × ${p.h} × ${p.t}` : `Ø${p.dia} × ${p.t} × ${p.stock}`);
const validValue = (k, v) => {
  const [, min, max, step] = measure[k];
  return Number.isFinite(v) && v >= min && v <= max && Math.abs(v / step - Math.round(v / step)) < 1e-6;
};
function validSpec(v) {
  return (
    !!v &&
    [0, 1, 2, 3].includes(v.mat) &&
    keys(v.mat > 1).every((k) => k === 'l' || validValue(k, v[k === 'wall' ? 't' : k]))
  );
}

export {
  profile,
  capsule,
  cuts,
  area,
  inside,
  badPoly,
  wrap,
  invalid,
  boardSizes,
  boardGauges,
  roundSizes,
  lengths,
  measure,
  extract,
  keys,
  safe,
  matCode,
  fmt,
  validValue,
  validSpec,
};
