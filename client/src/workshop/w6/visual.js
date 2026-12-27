import * as T from 'three';
import { projectModel } from '../project';
import data from './cad.json';
import { harness, cableKinds } from './harness';
import { gunzipSync } from 'fflate';
import { quat, threeQ } from '../construction';
import { modules, assemble } from './rig';
import { wireView } from './wire-view';
const world = ([x, y, z]) => new T.Vector3(x, z, -y);

// One common rig for workshop selection, telemetry and the exported GLB.
// Mesh coordinates are millimetres. The published root is in metres.
export function createRobot() {
  const scene = new T.Group();
  scene.name = projectModel('w6');
  const materials = data.materials.map((m) => {
    const [r, g, b] = m.baseColorFactor;
    return new T.MeshStandardMaterial({
      color: new T.Color().setRGB(r, g, b),
      emissive: m.name === 'green' ? 0x05aca2 : 0,
      metalness: m.metallicFactor ?? 1,
      roughness: m.roughnessFactor ?? 1,
      envMapIntensity: 0.89,
      side: T.DoubleSide,
    });
  });
  const wires = wireView(scene);
  const ghost = materials.map((m) => {
    const g = m.clone();
    g.color.lerp(new T.Color(0x8ca4bb), 0.42);
    g.transparent = true;
    g.opacity = 0.115;
    g.depthWrite = false;
    g.side = T.FrontSide;
    g.emissive.set(0);
    g.metalness = 0.09;
    return g;
  });
  const marked = materials.map((m) => {
    const h = m.clone();
    h.emissive.setHex(0x0559bd);
    return h;
  });
  const bytes = gunzipSync(Uint8Array.from(atob(data.blob), (v) => v.charCodeAt(0)));
  const cad = new Map();
  let offset = bytes.byteOffset;
  for (const [name, material, n, length] of data.records) {
    const positions = Float32Array.from(new Int16Array(bytes.buffer, offset, 3 * n), (v) => v / 64);
    offset += 6 * n;
    const normals = Float32Array.from(new Int8Array(bytes.buffer, offset, 3 * n), (v) => v / 127);
    offset += 3 * n + (n % 2);
    const indices = new Uint16Array(bytes.buffer, offset, length);
    offset += length * 2;
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new T.BufferAttribute(normals, 3));
    geo.setIndex(new T.BufferAttribute(indices, 1));
    const mesh = new T.Mesh(geo, materials[material]);
    mesh.name = name;
    mesh.userData.index = material;
    cad.set(name, mesh);
  }
  const groups = new Map(),
    initial = assemble().poses;
  for (const mod of modules) {
    const group = new T.Group(),
      p = initial.get(mod.id);
    group.name = mod.name;
    group.userData.moduleId = mod.id;
    for (const name of mod.meshes) {
      const mesh = cad.get(name);
      // Move CAD (forward/up/right) to the local workshop attachment frame.
      const origin = world(p.position);
      mesh.geometry.rotateY(Math.PI / 2).translate(-origin.x, -origin.y, -origin.z);
      mesh.userData.id = mod.id;
      group.add(mesh);
    }
    groups.set(mod.id, group);
    scene.add(group);
  }

  function place(assembly, routes, kinds = cableKinds, selected = null, xray = false, split = false) {
    wires.update(routes, kinds, selected, xray);
    for (const m of modules) {
      const g = groups.get(m.id),
        pose = assembly.poses.get(m.id);
      g.visible = !!pose;
      if (!pose) continue;
      g.position.copy(world(pose.position));
      g.quaternion.copy(threeQ(quat(pose.rotation)));
      if (split) g.position.add(world(m.offset));
      const palette = m.id === selected ? marked : xray ? ghost : materials;
      for (const mesh of g.children) mesh.material = palette[mesh.userData.index];
    }
  }
  let renderedLeg;
  function setLeg(legMm) {
    const assembly = assemble(legMm);
    place(assembly, harness(assembly.poses));
    scene.scale.setScalar(0.001);
    scene.position.y = -(legMm + 120) / 1000;
    renderedLeg = legMm;
  }
  // URDF +Y (left) maps to scene -X. Only the rim turns, the socket stays fixed.
  const wheels = ['L_Wheel', 'R_Wheel'].map((name) => scene.getObjectByName(name));
  function setWheels(angles) {
    wheels.forEach((wheel, i) => {
      if (angles[i] != null) wheel.rotation.x = -angles[i];
    });
  }
  const linkages = ['L_', 'R_'].map((prefix) => {
    const part = (name) => scene.getObjectByName(prefix + name);
    return {
      frontArm: part('FrontArm'), rearArm: part('RearArm'), frontRod: part('FrontRod'),
      rearRod: part('RearRod'), motor: part('WheelMotor'), wheel: part('Wheel'),
    };
  });
  // The ten Bullet revolute joints are ordered front hip, front knee,
  // rear hip, rear knee and wheel on the left, followed by the right.
  function setArticulatedPose(joints, legMm) {
    const wireLength = Math.round(legMm);
    if (renderedLeg !== wireLength) setLeg(wireLength);
    const hipY = wireLength + 120;
    linkages.forEach((parts, side) => {
      const [front, frontKnee, rear, rearKnee, wheel] = joints.slice(side * 5, side * 5 + 5);
      parts.frontArm.rotation.x = -front;
      parts.rearArm.rotation.x = -rear;
      const placeRod = (rod, hip, knee, rest, mountZ) => {
        rod.rotation.x = -(hip + knee);
        rod.position.y = hipY - 110 * Math.sin(rest + hip);
        rod.position.z = mountZ - 110 * Math.cos(rest + hip);
      };
      placeRod(parts.frontRod, front, frontKnee, .980367276, -65);
      placeRod(parts.rearRod, rear, rearKnee, 2.161225378, 65);
      const angle = 2.274936972 + front + frontKnee;
      const y = parts.frontRod.position.y - 195 * Math.sin(angle);
      const z = parts.frontRod.position.z - 195 * Math.cos(angle);
      for (const part of [parts.motor, parts.wheel]) {
        part.position.y = y;
        part.position.z = z;
        part.rotation.x = -(front + frontKnee);
      }
      parts.wheel.rotation.x -= wheel;
    });
  }
  function dispose() {
    scene.traverse((o) => {
      if (o.isMesh) o.geometry.dispose();
    });
    for (const material of [...materials, ...marked, ...ghost]) material.dispose();
    wires.dispose();
  }
  return { root: scene, groups, cad, wires, place, setLeg, setWheels, setArticulatedPose, dispose };
}

export async function w6Visual(legMm, items) {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const robot = createRobot();
  try {
    robot.setLeg(legMm);
    if(items?.length) {
      const {addVisualMembers}=await import('../rig');
      addVisualMembers(robot.root, items, 1,legMm+120);
    }
    const buffer = await new GLTFExporter().parseAsync(robot.root, { binary: true });
    const name = projectModel('w6');
    return { ['aircraft/' + name + '/visual/' + name + '.glb']: new Uint8Array(buffer) };
  } finally {
    robot.dispose();
  }
}
