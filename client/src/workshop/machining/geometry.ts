import { Shape, Path, Vector2, ExtrudeGeometry, BufferGeometry, Float32BufferAttribute } from 'three';
import { cuts, profile, type Plate, type TubeJob, type Point, type Feature } from './profile';

export function boardGeometry(p: Plate) {
  const loop = (poly: Point[]) => poly.map(([x, y]) => new Vector2(x, y));
  const shape = new Shape(loop(profile(p)));
  for (const cut of cuts(p)) shape.holes.push(new Path(loop(cut.pts)));
  const mesh = new ExtrudeGeometry(shape, { depth: p.t, bevelEnabled: false });
  const uv = mesh.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 180, uv.getY(i) / 180);
  return mesh.translate(0, 0, -p.t / 2).rotateX(-Math.PI / 2);
}

const turn = 2 * Math.PI;
type Opening = { f: Feature; theta: number; start: number; end: number };
type Vertex = [number, number, number]; // axis station, angle, radius

// Slice the actual inner and outer cylinders at every change in the cut
// boundary. Adjacent strips use the same ring vertices even where a new
// opening starts, ends or crosses the 0° seam.
export function tubeGeometry(p: TubeJob) {
  const outer = p.dia / 2,
    inner = outer - p.t;
  const samples = new Set([0, p.l]);
  const windows: Opening[] = [];
  for (const f of p.features) {
    const half = (f.l ?? f.d) / 2,
      start = f.x - half,
      end = f.x + half;
    samples.add(start);
    samples.add(end);
    for (let i = 1; i <= 12; i++) {
      const dx = (f.d / 2) * (1 - Math.cos((i * Math.PI) / 24));
      samples.add(start + dx);
      samples.add(end - dx);
    }
    for (const angle of f.both ? [f.y, f.y + 180] : [f.y])
      windows.push({ f, theta: (((angle + 360) % 360) * Math.PI) / 180, start, end });
  }
  windows.sort((a, b) => a.theta - b.theta);
  function width(w: Opening, x: number, r: number) {
    const a = w.f.d / 2,
      offset = Math.max(0, a - Math.min(x - w.start, w.end - x));
    return Math.asin(Math.sqrt(Math.max(0, a * a - offset * offset)) / r);
  }
  const positions: number[] = [],
    uv: number[] = [];
  function triangle(a: Vertex, b: Vertex, c: Vertex, flip = false) {
    for (const [x, angle, r] of flip ? [a, c, b] : [a, b, c]) {
      positions.push(r * Math.sin(angle), r * Math.cos(angle), p.l / 2 - x);
      uv.push((angle * outer) / 180, x / 180);
    }
  }
  function strip(a: Vertex[], b: Vertex[], flip: boolean) {
    // Merge two monotone arcs. Each shared edge occurs in exactly two faces.
    let i = 0,
      j = 0;
    while (i < a.length - 1 || j < b.length - 1) {
      if (j === b.length - 1 || (i < a.length - 1 && a[i + 1][1] <= b[j + 1][1]))
        triangle(a[i], a[i + 1], b[j], flip), i++;
      else triangle(a[i], b[j + 1], b[j], flip), j++;
    }
  }
  const stations = [...samples].sort((a, b) => a - b).filter((x, i, arr) => i === 0 || x - arr[i - 1] > 1e-8);
  const grid = Array.from({ length: 96 }, (_, i) => (turn * i) / 96);
  function arc(x: number, r: number, left?: Opening, right?: Opening): Vertex[] {
    const lo = left ? left.theta + width(left, x, r) : 0;
    const hi =
      right && left ? right.theta + (right.theta <= left.theta ? turn : 0) - width(right, x, r) : turn;
    const angles = grid
      .concat(
        windows.filter((w) => Math.abs(x - w.start) < 1e-8 || Math.abs(x - w.end) < 1e-8).map((w) => w.theta),
      )
      .map((t) => (t < lo ? t + turn : t))
      .filter((t) => t > lo + 1e-9 && t < hi - 1e-9)
      .sort((a, b) => a - b);
    return [lo, ...new Set(angles), hi].map((t) => [x, t, r]);
  }
  strip(arc(0, outer), arc(0, inner), true);
  strip(arc(p.l, outer), arc(p.l, inner), false);
  for (let i = 1; i < stations.length; i++) {
    const a = stations[i - 1],
      b = stations[i],
      mid = (a + b) / 2;
    const active = windows.filter((w) => mid > w.start && mid < w.end);
    for (let j = 0; j < Math.max(1, active.length); j++) {
      const left = active[j],
        right = active[(j + 1) % active.length];
      strip(arc(a, outer, left, right), arc(b, outer, left, right), false);
      strip(arc(a, inner, left, right), arc(b, inner, left, right), true);
      if (!left) continue;
      for (const side of [-1, 1]) {
        const edge = (x: number, r: number): Vertex => [x, left.theta + side * width(left, x, r), r];
        const ao = edge(a, outer),
          bo = edge(b, outer),
          ai = edge(a, inner),
          bi = edge(b, inner);
        triangle(ao, bo, ai, side < 0);
        triangle(bo, bi, ai, side < 0);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geometry.computeVertexNormals();
  return geometry;
}
