import { Vector3, type Quaternion } from 'three';
import type { Offset } from '../assembly';
import { type Job, type Plate, type TubeJob, profile, cuts, rhoOf } from './profile';

// Integrals of 1, position and its symmetric outer product, in local mm.
// Local X right, Y forward (A to B), Z up. A cut contributes negative volume.
function blank() {
  return { v: 0, x: 0, y: 0, z: 0, xx: 0, xy: 0, xz: 0, yy: 0, yz: 0, zz: 0 };
}
function board(p: Plate) {
  const m = blank(),
    polygon = profile(p);
  for (const [i, [x, y]] of polygon.entries()) {
    const [a, b] = polygon[(i + 1) % polygon.length];
    const v = ((x * b - y * a) * p.t) / 2;
    m.v += v;
    m.x += (v * (x + a)) / 3;
    m.y += (v * (y + b)) / 3;
    m.xx += (v * (x * x + x * a + a * a)) / 6;
    m.yy += (v * (y * y + y * b + b * b)) / 6;
    m.xy += (v * (2 * x * y + 2 * a * b + x * b + a * y)) / 12;
  }
  if (m.v < 0) for (const k of Object.keys(m) as (keyof typeof m)[]) m[k] *= -1;
  for (const { x, y, f } of cuts(p)) {
    const r = f.d / 2,
      s = (f.l ?? f.d) - f.d,
      c = Math.PI * r * r,
      v = (s * f.d + c) * p.t;
    // A rectangle with two semicircular ends.
    const along = (f.d * s ** 3) / 12 + (c * (r * r + s * s)) / 4 + (4 * s * r ** 3) / 3;
    const across = (s * f.d ** 3) / 12 + (c * r * r) / 4;
    const vertical = f.kind === 'belt' ? y === 0 : f.vert;
    m.v -= v;
    m.x -= v * x;
    m.y -= v * y;
    m.xx -= v * x * x + p.t * (vertical ? across : along);
    m.yy -= v * y * y + p.t * (vertical ? along : across);
    m.xy -= v * x * y;
  }
  m.zz = (m.v * p.t ** 2) / 12;
  return m;
}

function pipe(p: TubeJob) {
  const m = blank(),
    R = p.dia / 2,
    r = R - p.t;
  m.v = Math.PI * (R * R - r * r) * p.l;
  m.xx = m.zz = (m.v * (R * R + r * r)) / 4;
  m.yy = (m.v * p.l * p.l) / 12;
  for (const f of p.features) {
    if (f.d >= 2 * r) continue; // unfinished edits are not eligible for application
    const a = f.d / 2,
      y = f.x - p.l / 2,
      theta = (f.y * Math.PI) / 180;
    const sin = Math.sin(theta),
      cos = Math.cos(theta);
    // Integrate axial chords across the tool, with u=a sin(t) to smooth the ends.
    const dt = Math.PI / 64;
    for (let i = 0; i < 64; i++) {
      const t = (i + 0.5) * dt - Math.PI / 2,
        u = a * Math.sin(t),
        half = a * Math.cos(t);
      const len = (f.l ?? f.d) - f.d + 2 * half;
      const lo = Math.sqrt(r * r - u * u),
        hi = Math.sqrt(R * R - u * u);
      const v = len * (hi - lo) * half * dt * (f.both ? 2 : 1);
      const radial = f.both ? 0 : (lo + hi) / 2,
        rr = (lo * lo + hi * lo + hi * hi) / 3;
      m.v -= v;
      m.x -= v * radial * sin;
      m.y -= v * y;
      m.z -= v * radial * cos;
      m.xx -= v * (rr * sin * sin + u * u * cos * cos);
      m.yy -= v * (y * y + (len * len) / 12);
      m.zz -= v * (rr * cos * cos + u * u * sin * sin);
      m.xy -= v * y * radial * sin;
      m.xz -= v * (rr - u * u) * sin * cos;
      m.yz -= v * y * radial * cos;
    }
  }
  return m;
}

const integrals = (p: Job) => ('dia' in p ? pipe(p) : board(p));
export function weight(p: Job) {
  const rho = rhoOf(p) / 1000;
  const raw = 'dia' in p ? Math.PI * (p.dia - p.t) * p.t * p.stock : p.w * p.h * p.t;
  return [raw * rho, integrals(p).v * rho];
}
export function jobMass(p: Job, q: Quaternion) {
  const m = integrals(p),
    rho = rhoOf(p) / 1e6,
    kg = m.v * rho;
  const center = new Vector3(m.x, m.y, m.z).divideScalar(m.v);
  const delta = center.clone().applyQuaternion(q).toArray() as Offset;
  const inverse = q.clone().invert();
  // Project the centered second moments on JSBSim's forward, right, down axes.
  const trace = m.xx + m.yy + m.zz - m.v * center.lengthSq();
  const intrinsic = [new Vector3(0, 1, 0), new Vector3(1, 0, 0), new Vector3(0, 0, -1)].map((axis) => {
    const { x, y, z } = axis.applyQuaternion(inverse);
    const parallel =
      m.xx * x * x +
      m.yy * y * y +
      m.zz * z * z +
      2 * (m.xy * x * y + m.xz * x * z + m.yz * y * z) -
      m.v * center.dot(axis) ** 2;
    return ((trace - parallel) * rho) / 1e6;
  }) as Offset;
  return { kg, delta, intrinsic };
}
