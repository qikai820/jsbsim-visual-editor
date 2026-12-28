import * as T from 'three';
import { headTop, shaftLength } from '../fasteners';

// The local origin is the mounting face. Positive Three.js Y is workshop Z.
// Keep thread relief bounded for long, fine-pitch user parts and large assemblies.
export function fastenerMesh(parent, p, { steel, dark, black, white }) {
  const body = new T.Group();
  parent.add(body);
  const finish = p.material === '尼龙' ? white : p.material === '钛合金' ? dark : steel;
  const add = (geometry, y, material = finish) => {
    const node = new T.Mesh(geometry, material);
    node.position.y = y;
    body.add(node);
    return node;
  };
  const lathe = points => add(new T.LatheGeometry(points.map(([x, y]) => new T.Vector2(x, y)), 24), 0);
  const r = p.diameter_mm / 2, w = p.head_size_mm, h = p.head_height_mm;
  const bottom = -p.length_mm, top = headTop(p), root = r - p.pitch_mm * 0.5;
  const profile = [[0, bottom], [root, bottom]];
  const teeth = Math.min(72, Math.round(p.thread_mm / p.pitch_mm));
  const step = p.thread_mm / teeth;
  // Sweep a trapezoidal crest up by one pitch per turn, trimming the
  // run-in and run-out to the specified threaded section.
  for (let i = -1; i < teeth; ++i) {
    const y = bottom + i * step;
    profile.push([root, y + step * 0.08], [r, y + step * 0.41], [r, y + step * 0.59], [root, y + step * 0.92]);
  }
  const end = profile.length;
  profile.push([root, bottom + p.thread_mm]);
  if (shaftLength(p) > p.thread_mm) profile.push([r, bottom + p.thread_mm], [r, top - h]);
  const segments = 20;
  const shaft = new T.LatheGeometry(profile.map(([x, y]) => new T.Vector2(x, y)), segments);
  const vertices = shaft.attributes.position;
  for (let i = 0; i <= segments; i++) {
    const angle = i * 2 * Math.PI / segments;
    for (let j = 2; j < end; j++) {
      const y = profile[j][1] + step * i / segments;
      const height = Math.min(bottom + p.thread_mm, Math.max(bottom, y));
      const radius = height === y ? profile[j][0] : root;
      vertices.setXYZ(i * profile.length + j, radius * Math.sin(angle), height, radius * Math.cos(angle));
    }
  }
  shaft.computeVertexNormals();
  add(shaft, 0);
  if (p.head === '外六角头') {
    add(new T.CylinderGeometry(w / Math.sqrt(3), w / Math.sqrt(3), h, 6), h / 2);
  } else {
    const edge = w / 2;
    const contour = p.head === '十字沉头'
      ? [[r, -h], [edge, -0.06 * h], [edge, 0]]
      : p.head === '十字盘头'
        ? [[edge, 0], [edge, h * 0.45], [edge * 0.92, h * 0.78], [edge * 0.72, h]]
        : [[edge, 0], [edge, h * 0.94], [edge * 0.94, h]];
    lathe([[0, top - h], ...contour, [0, top]]);
    const mark = h * 0.012;
    if (p.head === '内六角圆柱头') {
      add(new T.CylinderGeometry(w * 0.26, w * 0.26, mark, 6), top, black);
    } else {
      add(new T.BoxGeometry(w * 0.56, mark, w * 0.115), top, black);
      add(new T.BoxGeometry(w * 0.115, mark, w * 0.56), top, black);
    }
  }
  return body;
}
