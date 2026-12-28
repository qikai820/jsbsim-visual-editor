import * as T from 'three';
import { curveFor, circuits } from './harness';

// Build separate insulated conductors in a parallel-transport frame. The
// bundle is attached to the stationary motor socket, never to the rim.
const world = (v) => new T.Vector3(v.x, v.z, -v.y);
const yAxis = new T.Vector3(0, 1, 0);
export function wireView(scene) {
  const root = new T.Group(),
    materials = new Map();
  root.name = 'W6 wiring';
  scene.add(root);
  let stamp = '';
  const mat = (color, highlight = false) => {
    const key = color + '-' + highlight;
    if (!materials.has(key))
      materials.set(
        key,
        new T.MeshStandardMaterial({
          color,
          roughness: 0.46,
          metalness: 0.05,
          emissive: highlight ? color : 0,
          emissiveIntensity: 0.34,
        }),
      );
    return materials.get(key);
  };
  const dark = '#202e3e',
    trim = '#8999a7',
    gold = '#ffad18';
  function update(routes, kinds, active, xray) {
    const next = JSON.stringify([kinds, active, xray, routes.map((r) => [r.id, r.points[0][2], r.pairs.length])]);
    if (stamp === next) return;
    stamp = next;
    for (const item of root.children) item.geometry.dispose();
    root.clear();
    for (const route of routes) {
      const pairs = route.pairs.filter((p) => kinds.includes(p.kind));
      if (!pairs.length) continue;
      const flex = route.id.endsWith('flex'),
        selected = route.id === active;
      const path = curveFor(route.points);
      const n = Math.max(42, Math.ceil(route.lengthMm / 2.1));
      const { normals, binormals } = path.computeFrenetFrames(n, false);
      const points = path.getSpacedPoints(n);
      function add(geometry, material) {
        const mesh = new T.Mesh(geometry, material);
        mesh.userData.route = route.id;
        mesh.name = route.id;
        root.add(mesh);
        return mesh;
      }
      const scale = xray ? 1.24 : 1;
      for (const { kind, wire } of pairs) {
        for (let i = 0; i < 2; i++) {
          const radius = wire.diameter / 2,
            sign = i === 0 ? 1 : -1;
          const strand = points.map((p, j) => {
            const phase = kind === 'bus' ? (((j / n) * route.lengthMm) / 30) * 2 * Math.PI : 0;
            const a = (radius + 0.13) * sign;
            const offset = flex ? (kind === 'power' ? -1.48 : 2.03) : 0;
            return world(
              p
                .clone()
                .addScaledVector(normals[j], a * Math.cos(phase) * scale)
                .addScaledVector(binormals[j], (offset + a * Math.sin(phase)) * scale),
            );
          });
          const spline = new T.CatmullRomCurve3(strand);
          const color = circuits[kind].colors[i];
          add(
            new T.TubeGeometry(spline, n, radius * scale * (selected ? 1.18 : 1), 9, false),
            mat(color, selected),
          );
        }
      }
      function sleeve(t, r, h, color, advance = 0) {
        const tangent = world(path.getTangent(t));
        const mesh = add(new T.CylinderGeometry(r, r, h, 16), mat(color));
        mesh.position.copy(world(path.getPoint(t))).addScaledVector(tangent, advance);
        mesh.quaternion.setFromUnitVectors(yAxis, tangent);
      }
      const radius = flex ? 5.2 : pairs[0].wire.diameter + 1;
      for (const index of route.clips) {
        const t = (index + 1) / (route.points.length + 1);
        sleeve(t, radius, 5.5, dark);
        sleeve(t, radius + 0.15, 1.2, trim, 1.2);
      }
      for (const end of [0, 1]) {
        if (!route.plugs[end]) continue;
        const sign = end ? -1 : 1;
        const startGland = flex && !end;
        const gland = !flex && end && /feed|bus3/.test(route.id);
        if (gland) continue;
        const power = pairs.some((p) => p.kind === 'power');
        sleeve(end, radius + 1.25, 5, startGland ? dark : power ? gold : '#286aa0', 2.5 * sign);
        sleeve(end, radius + 0.2, 4, dark, 6.7 * sign);
        if (startGland) {
          sleeve(0, 8.6, 2.2, trim, 0.8);
          sleeve(0, 7.7, 3.5, dark, 3.1);
          sleeve(0, 5.55, 5, dark, 10);
          sleeve(0, 5.65, 1, trim, 11);
        }
      }
    }
  }
  return { update, meshes: () => root.children, dispose: () => materials.forEach((m) => m.dispose()) };
}
