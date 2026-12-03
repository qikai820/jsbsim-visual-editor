import { BackSide, DoubleSide, Mesh, MeshBasicMaterial, Scene, SphereGeometry, type BufferGeometry, type Material, type Matrix4, type Object3D } from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { MeshoptSimplifier } from 'meshoptimizer';
import { cameraGeometry } from './sceneCameraLod';
import { exportSceneCollision } from './sceneCollision';
import { visitSceneGeometry, type Surface } from './sceneGeometry';
import { createSceneSurfaceTextures, loadSceneSurfaceTextures } from '../components/flight-scene/sceneSurfaceTextures';
import type { SceneDocument } from './sceneDocument';

export async function exportSensorScene(document: SceneDocument, models: Map<string, Object3D>) {
  const collision = exportSceneCollision(document, models);
  const revision = Number(collision.split(' ', 3)[1]);
  const name = revision.toString(16).padStart(8, '0');
  const scene = new Scene();
  scene.name = 'JSBScene_' + name;
  const lod = new Scene();
  lod.name = scene.name + '_lod';
  const generated = new Set<BufferGeometry>();
  let chunkId = 0;
  const maps = createSceneSurfaceTextures();
  const materials = new Map<Surface, Material>();
  let stopLoading: (() => void) | undefined;
  const sky = new Mesh(new SphereGeometry(1, 24, 12), new MeshBasicMaterial({ map: maps.sky, side: BackSide }));
  sky.name = 'JSBSimCameraSky';
  try {
    if (MeshoptSimplifier.supported) await MeshoptSimplifier.ready;
    await new Promise<void>(resolve => { stopLoading = loadSceneSurfaceTextures(maps, resolve); });
    visitSceneGeometry(document, models, 'visual', (geometry, matrix, surface, imported) => {
      let material = imported ?? materials.get(surface);
      if (!material) {
        material = new MeshBasicMaterial({ side: DoubleSide, map: surface === 'plain' || surface === 'model' ? null : maps[surface],
          color: surface === 'plain' ? 0x999999 : 0xffffff, alphaTest: surface === 'foliage' ? .28 : 0,
          vertexColors: surface === 'foliage' });
        materials.set(surface, material);
      }
      const chunks = Array.isArray(material) ? undefined : cameraGeometry(geometry, matrix);
      if (!chunks) {
        addMesh(scene, geometry, material, matrix);
        return;
      }
      for (const chunk of chunks) {
        const id = chunkId++;
        generated.add(chunk.geometry);
        addMesh(scene, chunk.geometry, material, matrix, 'JSBSimCameraChunk_' + id);
        chunk.details.forEach((detail, level) => {
          generated.add(detail.geometry);
          addMesh(lod, detail.geometry, material, matrix, `JSBSimCameraChunk_${id}_${level + 1}_${detail.errorMicrometres}`);
        });
      }
    });
    scene.add(sky);
    const glb = await new GLTFExporter().parseAsync(lod.children.length ? [scene, lod] : scene,
      { binary: true, maxTextureSize: 1024 }) as ArrayBuffer;
    return { collision, revision, visualName: name + '.glb', visual: new Uint8Array(glb) };
  } finally {
    stopLoading?.();
    for (const map of Object.values(maps)) map.dispose();
    for (const material of materials.values()) material.dispose();
    for (const geometry of generated) geometry.dispose();
    sky.geometry.dispose(); sky.material.dispose();
  }
}

function addMesh(scene: Scene, geometry: BufferGeometry, material: Material | Material[],
  matrix: Matrix4, name = '') {
  const mesh = new Mesh(geometry, material);
  mesh.name = name;
  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(matrix);
  scene.add(mesh);
}
