import { Group, Mesh, MeshStandardMaterial } from 'three';
import { createVoliroTModel, VOLIRO_T_GEOMETRY as g } from '../../sim/sceneVoliroT';
import { createPropellerBlade, createPropellerHub } from '../../sim/scenePropeller';
import { rotors, voliroName, type ModuleId } from './model';

export function voliroRig() {
  const { frame, gear, battery, pods: [left, right], tail } = createVoliroTModel(undefined, true);
  const root = new Group();
  root.name = voliroName;
  root.userData = { units: 'm', axes: '+X right, +Y up, -Z forward', geometryVersion: g.version };
  root.add(frame, left, right);
  const groups: Partial<Record<ModuleId, Group>> = { frame, gear, battery, left, right, tail };
  const bladeMaterial = new MeshStandardMaterial({ color: '#323c46', metalness: 0.12, roughness: 0.67 });
  const hubMaterial = new MeshStandardMaterial({ color: '#9da8b1', metalness: 0.6, roughness: 0.4 });
  for (const { id, index, parent, blades, handedness, inverted, radius, pitch } of rotors) {
    const prop = new Group();
    prop.name = id;
    prop.userData = { rotorIndex: index, handedness, radius, pitch };
    for (let blade = 0; blade < blades; blade++) {
      const mesh = new Mesh(createPropellerBlade(radius, pitch, handedness), bladeMaterial);
      if (inverted) mesh.rotation.x = Math.PI;
      mesh.rotation.y = blade * Math.PI * 2 / blades;
      prop.add(mesh);
    }
    prop.add(new Mesh(blades === 2 ? createPropellerHub(.0095, .0048, .003)
      : createPropellerHub(.006, .004, .0015), hubMaterial));
    groups[parent]!.add(prop);
    groups[id] = prop;
  }
  for (const [id, group] of Object.entries(groups)) group.userData.moduleId = id;
  const batteryY = battery.position.y;
  function arrange(exploded: boolean, degrees: number, phase = 0) {
    const offset = exploded ? 1 : 0;
    gear.position.y = -.16 * offset;
    battery.position.y = batteryY - .11 * offset;
    battery.position.z = g.battery.length / 2 - g.frontBodyX + .2 * offset;
    tail.position.z = .1 * offset;
    for (const pod of [left, right]) {
      pod.position.set((pod === left ? -1 : 1) * (g.halfSpan + .115 * offset), 0, -g.frontBodyX);
      pod.rotation.x = -degrees * Math.PI / 180;
    }
    for (const { id, index, handedness, hubFRDm } of rotors) {
      const prop = groups[id]!;
      prop.position.set(0, -hubFRDm[2] + (index % 2 ? -1 : 1) * .14 * offset, index >= 4 ? -g.tailBodyX : 0);
      prop.rotation.y = (index === 5 ? -1 : 1) * handedness * phase + [0.48, -1.03, 0.48, -1.03, 0, Math.PI / 3][index];
    }
  }
  arrange(false, 0);
  return { root, groups, arrange };
}

// Always export the assembled neutral pose, even when inspecting an exploded view.
export async function voliroVisual(items?: import('../construction').Piece[]) {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const { root } = voliroRig();
  if (items?.length) {
    const { addVisualMembers } = await import('../rig');
    addVisualMembers(root, items, .001);
  }
  const data = await new GLTFExporter().parseAsync(root, { binary: true }) as ArrayBuffer;
  return { ['aircraft/' + voliroName + '/visual/' + voliroName + '.glb']: new Uint8Array(data) };
}
