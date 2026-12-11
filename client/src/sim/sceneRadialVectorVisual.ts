import { BoxGeometry, BufferGeometry, Color, CylinderGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RADIAL_VECTOR_ARMS, RADIAL_VECTOR_GEOMETRY as dimensions } from './sceneRadialVectorQuad';

type Position = [number, number, number];
const carbon = '#263039', metal = '#aab6c1', housing = '#384654';
const rollMark = '#36b6f3', tiltMark = '#f7ae39';
const radial: Position = [0, 0, -Math.PI / 2];
const transverse: Position = [Math.PI / 2, 0, 0];

/** Bake one coloured mesh per rigid assembly. All four joints share the same
 * yoke and motor geometry, with local origins at the intersecting pivot axes. */
export function createRadialVectorModel(accent: string) {
  const material = new MeshStandardMaterial({ vertexColors: true, metalness: .27, roughness: .46 });
  const frame = new Group(), yoke = new Group(), motor = new Group();

  function part(parent: Group, geometry: BufferGeometry, at: Position, color: string, rotation?: Position) {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(...at);
    if (rotation) mesh.rotation.set(...rotation);
    mesh.userData.color = color;
    parent.add(mesh);
    return mesh;
  }
  function block(parent: Group, at: Position, size: Position, color: string) {
    return part(parent, new BoxGeometry(...size), at, color);
  }
  function shaft(parent: Group, at: Position, radius: number, length: number, color: string, rotation?: Position, sides = 10) {
    return part(parent, new CylinderGeometry(radius, radius, length, sides), at, color, rotation);
  }
  function servo(parent: Group, at: Position, rotation: Position) {
    const body = new Group();
    body.position.set(...at);
    body.rotation.set(...rotation);
    parent.add(body);
    block(body, [0, 0, 0], [.041, .025, .0205], '#1769a4');
    block(body, [0, .011, 0], [.053, .004, .021], carbon);
    block(body, [0, -.012, 0], [.041, .004, .021], carbon);
    for (const y of [-.007, -.002, .003, .008]) block(body, [0, y, 0], [.0415, .0015, .0215], metal);
  }

  part(frame, new CylinderGeometry(.076, .074, .051, 8), [0, .002, 0], carbon, [0, Math.PI / 8, 0]).scale.z = 1.18;
  part(frame, new CylinderGeometry(.073, .076, .008, 8), [0, .030, 0], housing, [0, Math.PI / 8, 0]).scale.z = 1.18;
  block(frame, [0, .032, -.060], [.022, .009, .009], accent);
  for (const x of [-.065, .065]) {
    shaft(frame, [x, dimensions.skidHeight + .006, 0], .006, .17, carbon, transverse, 8);
    for (const z of [-.055, .055]) shaft(frame, [x * .80, -.102, z], .005, .19, carbon, [0, 0, Math.sign(x) * .14], 8);
  }
  for (const arm of RADIAL_VECTOR_ARMS) {
    const fixed = new Group();
    fixed.position.set(arm.x, dimensions.jointHeight, arm.z);
    fixed.rotation.y = arm.azimuth;
    frame.add(fixed);
    shaft(fixed, [-.172, 0, 0], .012, .181, carbon, radial, 12);
    servo(fixed, [-.065, -.003, 0], radial);
    block(fixed, [-.046, 0, 0], [.025, .034, .034], housing);
    shaft(fixed, [-.034, 0, 0], .010, .007, metal, radial);
    block(fixed, [-.036, .016, 0], [.010, .003, .009], metal);
    shaft(fixed, [-.025, 0, 0], .006, .015, metal, radial);
  }

  block(yoke, [-.018, 0, 0], [.011, .028, .066], housing);
  block(yoke, [-.021, .016, 0], [.010, .006, .013], rollMark);
  for (const z of [-.028, .028]) {
    block(yoke, [-.006, 0, z], [.035, .026, .009], housing);
    shaft(yoke, [0, 0, z], .010, .011, metal, transverse);
  }
  servo(yoke, [0, -.011, .040], transverse);
  shaft(yoke, [0, 0, .035], .0055, .009, metal, transverse);

  shaft(motor, [0, 0, 0], .0045, .061, metal, transverse);
  // Keep the inner pivot shaft at the joint and extend the seat along the propeller axis.
  const seatExtension = dimensions.hubOffset - .035;
  block(motor, [0, .006 + seatExtension / 2, 0], [.027, .011 + seatExtension, .030], housing);
  const raisedMotor = new Group();
  raisedMotor.position.y = seatExtension;
  motor.add(raisedMotor);
  block(raisedMotor, [.015, .006, 0], [.007, .014, .012], tiltMark);
  shaft(raisedMotor, [0, .014, 0], .025, .007, carbon, undefined, 12);
  shaft(raisedMotor, [0, .021, 0], .028, .008, '#141c23', undefined, 16);
  for (let i = 0; i < 8; i++) {
    const vent = new Group();
    vent.rotation.y = i * Math.PI / 4;
    raisedMotor.add(vent);
    block(vent, [.020, .027, 0], [.011, .004, .007], '#b95f38');
    block(vent, [.018, .030, 0], [.018, .0025, .005], carbon);
  }
  shaft(raisedMotor, [0, .031, 0], .012, .005, carbon);

  function bake(assembly: Group) {
    assembly.updateMatrixWorld(true);
    const pieces: BufferGeometry[] = [];
    assembly.traverse(object => {
      if (!(object instanceof Mesh)) return;
      const geometry = object.geometry.toNonIndexed();
      object.geometry.dispose();
      geometry.applyMatrix4(object.matrixWorld);
      const color = new Color(object.userData.color).toArray();
      const colors = new Float32Array(geometry.attributes.position.count * 3);
      for (let i = 0; i < colors.length; i += 3) colors.set(color, i);
      geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
      pieces.push(geometry);
    });
    const geometry = mergeGeometries(pieces);
    pieces.forEach(piece => piece.dispose());
    return geometry;
  }

  const fixed = bake(frame), outer = bake(yoke), inner = bake(motor);
  return { fixed, outer, inner, material, dispose() {
    fixed.dispose(); outer.dispose(); inner.dispose(); material.dispose();
  } };
}
