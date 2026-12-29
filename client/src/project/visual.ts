import { Group, Mesh, MeshStandardMaterial } from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { packSceneSources, type SceneAsset } from '../sim/sceneDocument';
import { isF210 } from '../sim/sceneRotors';
import { isXcd20 } from '../sim/sceneXcd20';
import { isMorphQuad, MORPHQUAD_GEOMETRY as g, MORPHQUAD_ARMS } from '../sim/sceneMorphQuad';
import { createPropellerBlade } from '../sim/scenePropeller';
import { asBase64, type Animation, type Files, type Visual } from './state';
import { disposeSceneAsset } from '../components/flight-scene/sceneAssetLoader';

export function makeVisual(
  asset: SceneAsset,
  animations: Animation[] = [],
  renderer: Visual['renderer'] = 'asset',
): Visual {
  return { asset, renderer, scale: 1, animations };
}
function binary(entry: string, bytes: Uint8Array) {
  return {
    id: crypto.randomUUID(),
    entry,
    files: [{ path: entry, data: 'data:model/gltf-binary;base64,' + asBase64(bytes) }],
  };
}
async function builtin(path: string) {
  const response = await fetch(import.meta.env.BASE_URL + 'aircraft/' + path);
  if (!response.ok) throw Error('视景文件缺失 ' + path);
  return binary(path.split('/').pop()!, new Uint8Array(await response.arrayBuffer()));
}
export async function modelVisual(name: string, files: Files, draft?: string): Promise<Visual | undefined> {
  const prefix = 'aircraft/' + name + '/';
  const assets = Object.entries(files).filter(
    ([path, data]) =>
      path.startsWith(prefix) &&
      typeof data !== 'string' &&
      /\.(glb|gltf|bin|png|jpg|jpeg|webp|ktx2)$/i.test(path),
  );
  if (assets.some(([p]) => /\.gl(tf|b)$/i.test(p))) {
    const sources = assets.map(([path, data]) => ({
      path: path.slice(prefix.length),
      data: 'data:application/octet-stream;base64,' + (data as { base64: string }).base64,
    }));
    const candidates = packSceneSources(sources);
    const selected =
      candidates.find((a) => a.entry.split('/').pop()?.split('.')[0] === name) ??
      candidates.find((a) => a.entry.startsWith('visual/')) ??
      candidates[0];
    return makeVisual(selected);
  }
  if (isF210(name))
    return makeVisual(
      await builtin('f210/f210-x500.glb'),
      Array.from({ length: 4 }, (_, index) => ({
        node: 'x500-rotor-' + index,
        index,
        channel: 'rotor',
        axis: 'y',
        sign: 1,
      })),
    );
  if (isXcd20(name)) return makeVisual(await builtin('xcd20/XCD20.glb'), [], 'native');
  if (/^f35a?$/i.test(name)) return makeVisual(await builtin('f35a/f35a.glb'));
  const data = draft ? JSON.parse(draft) : undefined;
  if (data?.kind === 'w6' || /^W6PX4$/i.test(name)) {
    const { w6Visual } = await import('../workshop/w6/visual');
    return makeVisual(
      binary(name + '.glb', Object.values(await w6Visual(data?.legMm ?? 240, data?.additions))[0]),
      [],
      'native',
    );
  }
  if (/voliro/i.test(name)) {
    const { voliroVisual } = await import('../workshop/voliro/rig');
    return makeVisual(binary(name + '.glb', Object.values(await voliroVisual(data?.additions))[0]), [], 'native');
  }
  const root = new Group(),
    animations: Animation[] = [];
  let renderer: Visual['renderer'] = 'native';
  if (isMorphQuad(name)) {
    renderer = 'asset';
    const { createMorphQuadModel } = await import('../sim/sceneMorphQuadVisual');
    const rig = createMorphQuadModel();
    root.add(rig.frame);
    MORPHQUAD_ARMS.forEach((arm, index) => {
      const outer = new Group(),
        inner = new Group();
      outer.position.set(arm.x, g.gimbalY, arm.z);
      root.add(outer);
      outer.add(rig.rings[index], inner);
      inner.add(rig.pods[index]);
      outer.name = 'outer-' + index;
      inner.name = 'inner-' + index;
      animations.push(
        { node: outer.name, index, channel: 'outer', axis: 'x', sign: -1 },
        { node: inner.name, index, channel: 'inner', axis: 'z', sign: -1 },
      );
      arm.senses.forEach((sense, i) => {
        const rotor = new Group();
        rotor.name = 'rotor-' + (index * 2 + i);
        rotor.position.y = i ? -g.propellerY : g.propellerY;
        inner.add(rotor);
        animations.push({ node: rotor.name, index: index * 2 + i, channel: 'rotor', axis: 'y', sign: 1 });
        for (let j = 0; j < 3; j++) {
          const blade = new Mesh(
            createPropellerBlade(g.rotorRadius, g.propellerPitch, sense),
            new MeshStandardMaterial({ color: j ? '#42464b' : '#ef840b' }),
          );
          blade.rotation.y = ((2 * j + i) * Math.PI) / 3;
          rotor.add(blade);
        }
      });
    });
  } else if (name === 'F450_PX4') {
    const { createF450 } = await import('../workshop/f450/rig');
    const rig = createF450('project');
    const { mount } = await import('../workshop/f450/assembly');
    if (data?.trial?.preset) rig.pose(true, mount(data.trial.preset));
    root.add(rig.root);
    root.scale.setScalar(0.001);
    if (data?.parts?.length) (await import('../workshop/rig')).addVisualMembers(root, data.parts, 1);
  } else if (data && /^Workshop(Quad|Arm)/.test(name)) {
    const { createWorkshopRig } = await import('../workshop/rig');
    const { zeroOffsets, propellers } = await import('../workshop/assembly');
    root.scale.setScalar(0.001);
    const rig = createWorkshopRig(root);
    rig.mount(data.standalone);
    rig.place(data.offsets ?? zeroOffsets(), data.upperMm, data.standalone, data.booms, data.gear, data.frame);
    rig.resizeProps(propellers[data.prop].diameter);
    rig.rings.forEach((r) => (r.visible = false));
    const [yaw, pitch, bend, gap] = data.joints;
    rig.articulate(
      (yaw * Math.PI) / 180,
      (pitch * Math.PI) / 180,
      (bend * Math.PI) / 180,
      gap / 2,
      gap / 2,
      data.standalone,
    );
  } else return;
  try {
    const bytes = (await new GLTFExporter().parseAsync(root, { binary: true })) as ArrayBuffer;
    return makeVisual(binary(name + '.glb', new Uint8Array(bytes)), animations, renderer);
  } finally {
    disposeSceneAsset(root);
  }
}
