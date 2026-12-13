import { BackSide, BufferGeometry, DoubleSide, Mesh, MeshBasicMaterial, Scene, SphereGeometry, type Material, type Matrix4, type Object3D } from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { strToU8, zipSync } from 'fflate';
import { MeshoptSimplifier } from 'meshoptimizer';
import { cameraGeometry } from './sceneCameraLod';
import { exportSceneCollision } from './sceneCollision';
import { visitSceneGeometry, type Surface } from './sceneGeometry';
import { createSceneSurfaceTextures, loadSceneSurfaceTextures } from '../components/flight-scene/sceneSurfaceTextures';
import type { SceneDocument } from './sceneDocument';

export type SensorSceneStage = 'collision' | 'cameraGeometry' | 'cameraGlb';

export function zipSensorScene(scene: Awaited<ReturnType<typeof exportSensorScene>>): Uint8Array {
  return zipSync({ 'scene.collision': strToU8(scene.collision), [scene.visualName]: scene.visual }, { level: 0 });
}

export async function exportSensorScene(document: SceneDocument, models: Map<string, Object3D>, report?: (stage: SensorSceneStage) => void) {
  report?.('collision');
  await new Promise(resolve => setTimeout(resolve, 0));
  const collision = exportSceneCollision(document, models);
  const revision = Number(collision.split(' ', 3)[1]);
  const name = revision.toString(16).padStart(8, '0');
  const scene = new Scene();
  scene.name = 'JSBScene_' + name;
  const lod = new Scene();
  lod.name = scene.name + '_lod';
  const generated = new Set<BufferGeometry>();
  const geometryCache = new Map<BufferGeometry, BufferGeometry>();
  const cameraMaterials = new Map<Material, MeshBasicMaterial>();
  let chunkId = 0;
  const maps = createSceneSurfaceTextures();
  const materials = new Map<Surface, Material>();
  let stopLoading: (() => void) | undefined;
  const sky = new Mesh(cameraAttributes(new SphereGeometry(1, 24, 12)), new MeshBasicMaterial({ map: maps.sky, side: BackSide }));
  sky.name = 'JSBSimCameraSky';
  try {
    if (MeshoptSimplifier.supported) await MeshoptSimplifier.ready;
    await new Promise<void>(resolve => { stopLoading = loadSceneSurfaceTextures(maps, resolve); });
    report?.('cameraGeometry');
    await new Promise(resolve => setTimeout(resolve, 0));
    visitSceneGeometry(document, models, 'visual', (source, matrix, surface, imported) => {
      let material = imported
        ? Array.isArray(imported) ? imported.map(cameraMaterial) : cameraMaterial(imported)
        : materials.get(surface);
      if (!material) {
        material = new MeshBasicMaterial({ side: DoubleSide, map: surface === 'plain' || surface === 'model' ? null : maps[surface],
          color: surface === 'plain' ? 0x999999 : 0xffffff, alphaTest: surface === 'foliage' ? .28 : 0 });
        materials.set(surface, material);
      }
      let geometry = geometryCache.get(source);
      if (!geometry) {
        geometry = cameraAttributes(source);
        geometryCache.set(source, geometry);
        generated.add(geometry);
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
    report?.('cameraGlb');
    await new Promise(resolve => setTimeout(resolve, 0));
    const glb = await new GLTFExporter().parseAsync(lod.children.length ? [scene, lod] : scene,
      { binary: true, maxTextureSize: 1024 }) as ArrayBuffer;
    return { collision, revision, visualName: name + '.glb', visual: new Uint8Array(glb) };
  } finally {
    stopLoading?.();
    for (const map of Object.values(maps)) map.dispose();
    for (const material of materials.values()) material.dispose();
    for (const material of cameraMaterials.values()) material.dispose();
    for (const geometry of generated) geometry.dispose();
    sky.geometry.dispose(); sky.material.dispose();
  }

  function cameraMaterial(source: Material) {
    let material = cameraMaterials.get(source);
    if (!material) {
      // The firmware samples the base color and its alpha mask only.
      const { color, map } = source as MeshBasicMaterial;
      material = new MeshBasicMaterial({
        color: color ?? 0xffffff, map: map ?? null, opacity: source.opacity, transparent: source.transparent,
        side: source.side, alphaTest: source.alphaTest, name: source.name,
      });
      cameraMaterials.set(source, material);
    }
    return material;
  }
}

function cameraAttributes(source: BufferGeometry) {
  const geometry = new BufferGeometry();
  for (const name of ['position', 'uv', 'uv1', 'uv2', 'uv3']) {
    const attribute = source.getAttribute(name);
    if (attribute) geometry.setAttribute(name, attribute);
  }
  geometry.setIndex(source.index);
  geometry.groups = source.groups;
  geometry.drawRange = source.drawRange;
  return geometry;
}

function addMesh(scene: Scene, geometry: BufferGeometry, material: Material | Material[],
  matrix: Matrix4, name = '') {
  const mesh = new Mesh(geometry, material);
  mesh.name = name;
  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(matrix);
  scene.add(mesh);
}
