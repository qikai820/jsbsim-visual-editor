import * as T from 'three';
// Local workshop forward = -Z, local up = +Y. These guides are editor-only.
// They are siblings of the parts so picking, collisions and telemetry ignore them.
export function sensorGuide(parent) {
  const guide = new T.Group();
  guide.name = 'sensor-guide';
  parent.add(guide);
  const edges = new T.LineSegments(
    new T.BufferGeometry(),
    new T.LineBasicMaterial({ transparent: true, opacity: 0.88, depthWrite: false }),
  );
  const fill = new T.Mesh(
    new T.BufferGeometry(),
    new T.MeshBasicMaterial({ transparent: true, opacity: 0.085, side: T.DoubleSide, depthWrite: false }),
  );
  guide.add(fill, edges);
  let last = '';
  return (part, node) => {
    guide.visible = !!part && !!node;
    if (!guide.visible) return;
    guide.position.copy(node.position);
    guide.quaternion.copy(node.quaternion);
    const { params: p, device } = part;
    const key = device + JSON.stringify(p);
    if (last === key) return;
    last = key;
    const l = [],
      f = [],
      origin = [0, 0, 0],
      rad = Math.PI / 180;
    const line = (a, b) => l.push(...a, ...b);
    const tri = (a, b, c) => f.push(...a, ...b, ...c);
    const color = device === 'camera' ? 0x1378ef : device === 'gps' ? 0x00977b : 0x00869c;
    edges.material.color.setHex(color);
    fill.material.color.setHex(color);
    if (device === 'camera') {
      const w = Math.tan((rad * p.hfov_deg) / 2),
        h = Math.tan((rad * p.vfov_deg) / 2),
        z = 275 / Math.max(w, h, 1);
      const eye = [0, 0, -p.depth_mm / 2];
      const rect = [
        [-w * z, -h * z, eye[2] - z],
        [w * z, -h * z, eye[2] - z],
        [w * z, h * z, eye[2] - z],
        [-w * z, h * z, eye[2] - z],
      ];
      rect.forEach((a, i) => {
        const b = rect[(i + 1) % 4];
        line(eye, a);
        line(a, b);
        tri(eye, a, b);
      });
      line(eye, [0, 0, eye[2] - z]);
    } else if (device === 'lidar') {
      const r = 225,
        eye = [0, p.height_mm * 0.21, 0];
      for (const el of [p.min_elevation_deg, p.max_elevation_deg]) {
        const at = (i) => {
          const a = (i / 96 - 0.5) * p.hfov_deg * rad;
          return [
            Math.sin(a) * r * Math.cos(el * rad),
            eye[1] + r * Math.sin(el * rad),
            -Math.cos(a) * r * Math.cos(el * rad),
          ];
        };
        for (let i = 0; i < 96; i++) {
          line(at(i), at(i + 1));
          tri(eye, at(i), at(i + 1));
          if (i % 12 === 0) line(eye, at(i));
        }
        line(eye, at(96));
      }
    } else {
      const tip = [0, p.height_mm / 2 + 108, 0];
      line(origin, tip);
      for (const s of [-1, 1]) {
        line(tip, [s * 11, tip[1] - 20, 0]);
        line(tip, [0, tip[1] - 20, s * 11]);
      }
      for (const r of [23, 39, 55])
        for (let i = 0; i < 48; i++) {
          const point = (j) => [
            r * Math.sin((j * Math.PI) / 24),
            p.height_mm / 2 + r * 1.35,
            r * Math.cos((j * Math.PI) / 24),
          ];
          line(point(i), point(i + 1));
        }
    }
    for (const [obj, arr] of [
      [edges, l],
      [fill, f],
    ]) {
      obj.geometry.dispose();
      obj.geometry = new T.BufferGeometry();
      obj.geometry.setAttribute('position', new T.Float32BufferAttribute(arr, 3));
      obj.visible = arr.length > 0;
    }
  };
}
