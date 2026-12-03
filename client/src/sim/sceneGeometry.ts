import { CylinderGeometry, Euler, IcosahedronGeometry, Matrix4, Mesh, Object3D, PlaneGeometry, type BufferGeometry, type Material } from 'three';
import { sceneObjectVisible, type SceneDocument } from './sceneDocument';
import { createHangarGeometry } from './sceneHangar';
import { F35_MODEL_KEY } from './sceneF35';
import { createTreeGeometry, TREE_FORMS } from '../components/flight-scene/airfieldTrees';

export type Surface = 'grass' | 'pad' | 'runway' | 'apron' | 'concrete' | 'hangar' | 'foliage' | 'plain' | 'model';
export function visitSceneGeometry(doc: SceneDocument, models: Map<string, Object3D>, kind: 'collision' | 'visual',
  emit: (geometry: BufferGeometry, matrix: Matrix4, surface: Surface, material?: Material | Material[]) => void) {
  if (doc.showBase) {
    const ground = new PlaneGeometry(4000, 4000);
    emit(ground, new Matrix4().makeRotationX(-Math.PI / 2), 'grass'); ground.dispose();
    const pad = new PlaneGeometry(8, 8), pose = new Object3D();
    pose.position.set(-10, .028, 5); pose.rotation.x = -Math.PI / 2; pose.updateMatrix();
    emit(pad, pose.matrix, 'pad'); pad.dispose();
  }
  for (const object of doc.objects) {
    if (!sceneObjectVisible(object, doc.showBase) || (kind === 'collision' && object.collision === false)) continue;
    const parent = new Object3D(); parent.position.fromArray(object.position);
    parent.rotation.copy(new Euler(...object.rotation.map(n => n * Math.PI / 180) as [number, number, number]));
    parent.scale.fromArray(object.scale); parent.updateMatrix();
    const primitive = (geometry: BufferGeometry, surface: Surface, position: number[], scale = [1, 1, 1], rotation = [0, 0, 0]) => {
      const pose = new Object3D(); pose.position.fromArray(position); pose.scale.fromArray(scale); pose.rotation.set(rotation[0], rotation[1], rotation[2]); pose.updateMatrix();
      emit(geometry, new Matrix4().multiplyMatrices(parent.matrix, pose.matrix), surface); geometry.dispose();
    };
    if (object.builtin === 'runway') primitive(new PlaneGeometry(18, 320), 'runway', [0, 0, 0], [1, 1, 1], [-Math.PI / 2, 0, 0]);
    else if (object.builtin === 'apron') primitive(new PlaneGeometry(40, 44), 'apron', [0, 0, 0], [1, 1, 1], [-Math.PI / 2, 0, 0]);
    else if (object.builtin === 'hangar') {
      primitive(new PlaneGeometry(30, 22), 'concrete', [0, .018, 18], [1, 1, 1], [-Math.PI / 2, 0, 0]);
      primitive(createHangarGeometry(), 'hangar', [0, 0, 0]);
    } else if (object.builtin === 'tree') {
      // Keep the lightweight trunk and crown collision proxy for foliage.
      const i = object.seed!;
      if (kind === 'visual') {
        primitive(createTreeGeometry(i % TREE_FORMS.length), 'foliage', [0, 0, 0], [1, 1, 1], [0, i * 2.4, 0]);
        continue;
      }
      primitive(new CylinderGeometry(.65, 1, 1, 5), 'plain', [0, 1.5, 0], [.24, 3, .24], [0, i * 2.4, 0]);
      for (let lobe = 0; lobe < 3; lobe++) primitive(new IcosahedronGeometry(1, 0), 'plain', [(lobe - 1) * .65, lobe === 1 ? 5.2 : 4.1, Math.sin(i + lobe) * .5], [1.9, lobe === 1 ? 2.4 : 1.8, 1.8], [0, i * 2.4, 0]);
    } else if (object.builtin === 'windsock') {
      // Optional static pole collision only; fluttering cloth is decorative.
      primitive(new CylinderGeometry(.032, .055, 3.4, 10), 'plain', [0, 1.75, 0]);
      primitive(new CylinderGeometry(.24, .28, .14, 12), 'plain', [0, .07, 0]);
    } else {
      const model = models.get(object.builtin === 'f35' ? F35_MODEL_KEY : object.assetId!); if (!model) throw new Error(`模型尚未加载：${object.name}`);
      model.updateMatrixWorld(true);
      model.traverseVisible(node => {
        // Animated/skinned geometry cannot be represented by a static sidecar.
        if ((node as any).isSkinnedMesh || (node as any).isInstancedMesh || ((node as Mesh).morphTargetInfluences?.some(n => n !== 0))) throw new Error('碰撞导出暂不支持蒙皮或实例化模型，请转换为静态网格');
        if ((node as Mesh).isMesh) emit((node as Mesh).geometry, new Matrix4().multiplyMatrices(parent.matrix, node.matrixWorld), 'model', (node as Mesh).material);
      });
    }
  }
}
