import { Vector3, type Matrix4, type Object3D, type BufferGeometry } from 'three';
import { validateSceneDocument, type SceneDocument } from './sceneDocument';
import { visitSceneGeometry } from './sceneGeometry';
/** Bake exactly the editable object transforms. Shadows are deliberately absent. */
export function exportSceneCollision(document: SceneDocument, models: Map<string, Object3D>): string {
  const doc = validateSceneDocument(document), geo = doc.georeference;
  if (!geo) throw new Error('请先设置并保存场景经纬度和基准海拔');
  const rows: string[] = [];
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  const ab = new Vector3(), ac = new Vector3();
  const format = (p: Vector3) => `${p.x.toPrecision(12)} ${p.y.toPrecision(12)} ${p.z.toPrecision(12)}`;
  const valid = (p: Vector3) => Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) <= 1e6;
  const emit = (geometry: BufferGeometry, matrix: Matrix4) => {
    const position = geometry.getAttribute('position'), index = geometry.index;
    const count = index ? index.count : position.count;
    if (count % 3) throw new Error('模型三角形索引无效');
    for (let i = 0; i < count; i += 3) {
      a.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(matrix);
      b.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1).applyMatrix4(matrix);
      c.fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2).applyMatrix4(matrix);
      if (!valid(a) || !valid(b) || !valid(c)) throw new Error('碰撞网格坐标超出 ±1000 km');
      if (ab.subVectors(b, a).cross(ac.subVectors(c, a)).length() < 1e-10) continue;
      rows.push(`${format(a)} ${format(b)} ${format(c)}`);
      if (rows.length > 1000000) throw new Error('碰撞网格超过 100 万个三角形，请先简化模型');
    }
  };
  visitSceneGeometry(doc, models, 'collision', emit);
  if (!rows.length) throw new Error('没有可导出的碰撞三角形');
  const payload = `${geo.latitude} ${geo.longitude} ${geo.altitude} ${doc.collisionRadius ?? .5} ${rows.length}\n${rows.join('\n')}\n`;
  let hash = 2166136261; for (const byte of new TextEncoder().encode(payload)) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
  return `JSBSCENE1 ${hash} ${payload}`;
}
