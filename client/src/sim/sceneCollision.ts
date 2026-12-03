import { Vector3, type Matrix4, type Object3D, type BufferGeometry } from 'three';
import { validateSceneDocument, type SceneDocument } from './sceneDocument';
import { visitSceneGeometry } from './sceneGeometry';
/** Bake exactly the editable object transforms. Shadows are deliberately absent. */
export function exportSceneCollision(document: SceneDocument, models: Map<string, Object3D>): string {
  const doc = validateSceneDocument(document), geo = doc.georeference;
  if (!geo) throw new Error('请先设置并保存场景经纬度和基准海拔');
  const rows: string[] = [];
  const emit = (geometry: BufferGeometry, matrix: Matrix4) => {
    const position = geometry.getAttribute('position'), index = geometry.index;
    const count = index ? index.count : position.count;
    if (count % 3) throw new Error('模型三角形索引无效');
    for (let i = 0; i < count; i += 3) {
      const points = [0, 1, 2].map(j => new Vector3().fromBufferAttribute(position, index ? index.getX(i + j) : i + j).applyMatrix4(matrix));
      if (points.some(p => !p.toArray().every(n => Number.isFinite(n) && Math.abs(n) <= 1e6))) throw new Error('碰撞网格坐标超出 ±1000 km');
      if (points[1].clone().sub(points[0]).cross(points[2].clone().sub(points[0])).length() < 1e-10) continue;
      rows.push(points.flatMap(p => p.toArray()).map(n => n.toPrecision(12)).join(' '));
      if (rows.length > 1000000) throw new Error('碰撞网格超过 100 万个三角形，请先简化模型');
    }
  };
  visitSceneGeometry(doc, models, 'collision', emit);
  if (!rows.length) throw new Error('没有可导出的碰撞三角形');
  const payload = `${geo.latitude} ${geo.longitude} ${geo.altitude} ${doc.collisionRadius ?? .5} ${rows.length}\n${rows.join('\n')}\n`;
  let hash = 2166136261; for (const byte of new TextEncoder().encode(payload)) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
  return `JSBSCENE1 ${hash} ${payload}`;
}
