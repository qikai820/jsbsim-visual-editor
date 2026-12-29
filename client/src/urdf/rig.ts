import { addVisualMembers } from '../workshop/rig';
import type { Additions } from './session';
import * as T from 'three';
import { createRobot } from '../workshop/w6/visual';
import { createF450 } from '../workshop/f450/rig';
import { visualKind, reference, fixedW6 } from './examples';
import type { Sample } from './MuJoCoPanel';
import { forward, numbers, transform, type Changes, type Pose, type Robot } from './model';

// FLU (URDF) → right, up, aft (workshop). CAD vertices are millimetres.
const basis = new T.Matrix4().set(0,-1,0,0, 0,0,1,0, -1,0,0,0, 0,0,0,1);
const inverse = basis.clone().invert();
function place(object: T.Object3D, matrix: T.Matrix4, scale: number) {
  const local = basis.clone().multiply(matrix).multiply(inverse);
  object.position.setFromMatrixPosition(local).multiplyScalar(scale);
  object.quaternion.setFromRotationMatrix(local);


}

export type Frame = {
  selected: string;
  edits: Changes;
  pose: Pose;
  leg: number;
  collision: boolean;
  transparent: boolean;
  showCom: boolean;
  showAxis?:boolean;
  sample: Sample|null;
  offset: number[];
};

export function createUrdfRig(robot:Robot, additions?:Additions) {
  const kind = visualKind(robot);
  const w6 = kind === 'w6' ? createRobot() : null;
  const arm = kind === 'arm' ? createF450('urdf') : null;
  const solids = new T.Group();
  const assembly = new T.Group();
  assembly.add(solids);

  const extras = new T.Group();
  if (additions) {
    addVisualMembers(extras, additions.items, .001);
    assembly.add(extras);
  }
  const active = new T.MeshStandardMaterial({color:0x1873e1,emissive:0x063493,roughness:.4,side:T.DoubleSide});
  const ghost = new T.MeshStandardMaterial({color:0x95afc7,transparent:true,opacity:.16,depthWrite:false});
  const material = new T.MeshStandardMaterial({color:0x819cb9,roughness:.55});
  const center = new T.Mesh(new T.SphereGeometry(.011,24,16),
    new T.MeshBasicMaterial({color:0xf24120,depthTest:false,transparent:true}));
  center.renderOrder = 100;
  assembly.add(center);
  const axis=new T.ArrowHelper(new T.Vector3(1,0,0),new T.Vector3(),.16,0xe04f12,.037,.019);
  for(const line of [axis.line,axis.cone]){
    line.renderOrder=110;
    for(const material of [line.material].flat()){
      material.depthTest=false;material.transparent=true;
    }
  }
  assembly.add(axis);
  const fixed=fixedW6(robot);
  const cad = new Map<T.Mesh,{name:string; original:T.Material | T.Material[]}>();
  const groups = new Map<string,T.Group>();
  const offsets = new Map<string,T.Matrix4>();
  if (w6) {
    assembly.add(w6.root);
    w6.setLeg(240);
    const rest = forward(reference.w6,{}, {});
    for (const group of w6.groups.values()) {
      groups.set(group.name,group);
      // W6 CAD has zero-pose rotations baked into its vertices.
      // The fixed-length assembly places each link at its midpoint.
      const shift=fixed?(group.name.endsWith('Arm')?-.055:group.name.endsWith('Rod')?-.0975:0):0;
      offsets.set(group.name,new T.Matrix4().makeTranslation(shift,0,0)
        .multiply(rest.get(group.name)!.clone().setPosition(0,0,0).invert()));
    }
  }
  if (arm) {
    assembly.add(arm.root);
    arm.pose(true);
    for (const [name,group] of Object.entries(arm.links)) {
      // Apply root-relative FK even when the parent is a newly inserted link.
      if (group!==arm.links.mount) arm.links.mount.add(group);
      groups.set(name,group);
    }
  }
  for (const [name,group] of groups) {
    group.userData.urdf = name;
    group.traverse(child => {
      if (child instanceof T.Mesh) cad.set(child,{name,original:child.material});
    });
  }

  const collision = new Map<string,T.Group>();
  for (const link of robot.links.values()) {
    const group = new T.Group();
    collision.set(link.name,group);
    group.userData.urdf = link.name;
    solids.add(group);
    for (const shape of link.shapes) {
      const geometry = shape.type === 'box' ? new T.BoxGeometry()
        : shape.type === 'cylinder' ? new T.CylinderGeometry(1,1,1,36)
        : shape.type === 'sphere' ? new T.SphereGeometry(1,24,16) : null;
      if (!geometry) continue;
      const mesh = new T.Mesh(geometry,material);
      mesh.userData.shape = shape;
      group.add(mesh);
    }
    if (!group.children.length) group.add(new T.Mesh(new T.SphereGeometry(.009),material));
  }
  let currentLeg = 240;
  function update(frame: Frame) {
    const {selected,edits,pose,leg,transparent} = frame;
    const [roll,pitch,yaw] = frame.sample?.rpy ?? [0,0,0];
    // Follow the base translation, rotate FRD about the same origin as MuJoCo.
    assembly.rotation.set(pitch,-yaw,-roll,'YXZ');
    // Keep the centre of the assembly framed if a free base tumbles.
    const pivot = new T.Vector3(0,arm ? -.13 : w6 ? -.157 : 0,0);
    assembly.position.copy(pivot).sub(pivot.applyQuaternion(assembly.quaternion));
    const [x,y,z] = frame.offset;
    solids.position.set(y,-z,-x);
    if (arm) arm.links.mount.position.copy(solids.position).multiplyScalar(1000);

    if (additions) {
      const [a,b,c]=additions.origin;
      extras.position.set(y-b,c-z,a-x);
      extras.visible=!frame.collision;
    }
    const loop = robot.loops.find(l => l.id === selected);
    const marked = new Set(loop ? [loop.a,loop.b] : [selected]);
    const frames = forward(robot,edits,pose);
    const joint=robot.incoming.get(selected);
    axis.visible=!!frame.showAxis&&!!joint&&joint.index>=0;
    if(axis.visible){
      const transform=basis.clone().multiply(frames.get(selected)!);
      const vector=joint?.axis?numbers(joint.axis,edits):[1,0,0];
      axis.position.setFromMatrixPosition(transform).add(solids.position);
      axis.setDirection(new T.Vector3().fromArray(vector).transformDirection(transform));
    }
    center.visible = frame.showCom;
    if (center.visible) {
      const sum = new T.Vector3();
      let total = 0;
      for (const link of robot.links.values()) {
        if (!link.inertia.length) continue;
        const mass = numbers(link.inertia[0],edits)[0];
        const com = new T.Vector3().fromArray(numbers(link.inertia[4],edits))
          .applyMatrix4(frames.get(link.name)!);
        sum.addScaledVector(com,mass);
        total += mass;
      }
      if (total > 0) center.position.copy(sum).divideScalar(total).applyMatrix4(basis).add(solids.position);
      else center.visible = false;
    }
    const collisionOnly = frame.collision || kind === 'generic';
    if (w6) {
      w6.root.visible = !collisionOnly;
      if (leg !== currentLeg) {
        w6.setLeg(leg);
        currentLeg = leg;
      }
      w6.root.position.y = -(leg+120)/1000;
      const wires=w6.root.getObjectByName('W6 wiring');
      if(wires) wires.visible=fixed||reference.w6.joints.every(j=>robot.incoming.get(j.child)?.parent===j.parent);
      for (const [name,group] of groups) {
        group.visible=frames.has(name);
        if(!group.visible) continue;
        place(group,frames.get(name)!.clone().multiply(offsets.get(name)!),1000);
        group.position.y += leg + 120;
      }
    }
    if (arm) {
      arm.root.visible = !collisionOnly;
      for (const [name,group] of groups) {
        if(group===arm.links.mount) continue;
        group.visible=frames.has(name);
        if(group.visible) place(group,frames.get(name)!,1000);
      }
      const end = arm.links.palm.position;
      arm.piston.visible=arm.links.palm.visible;
      arm.piston.position.copy(end).multiplyScalar(.5);
      arm.piston.scale.y = end.length();
      if (end.length()) arm.piston.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),end.clone().normalize());
    }
    for (const [mesh,item] of cad) {
      mesh.material = marked.has(item.name) ? active : transparent ? ghost : item.original;
    }
    for (const [name,group] of collision) {
      group.visible=collisionOnly || !groups.has(name);
      place(group,frames.get(name)!,1);
      for (const mesh of group.children as T.Mesh[]) {
        mesh.material = marked.has(name) ? active : transparent ? ghost : material;
        const shape = mesh.userData.shape as import('./model').Shape | undefined;
        if (!shape) continue;
        place(mesh,transform(shape.origin,edits),1);
        const [x,y,z] = shape.dimensions.flatMap(f => numbers(f,edits));
        if (shape.type === 'box') mesh.scale.set(y,z,x);
        else if (shape.type === 'cylinder') {
          // The cylinder is aligned with local +Z in URDF and +Y in the scene.
          mesh.scale.set(x,y,x);
        } else mesh.scale.setScalar(x);
      }
    }
  }
  function dispose() {
    for (const [mesh,item] of cad) mesh.material = item.original;
    arm?.dispose();
    w6?.dispose();
    solids.traverse(o => {if (o instanceof T.Mesh) o.geometry.dispose();});
    axis.dispose();
    center.geometry.dispose();
    center.material.dispose();
    for (const m of [active,ghost,material]) m.dispose();

    extras.traverse(o=>{
      if (!(o instanceof T.Mesh)) return;
      o.geometry.dispose();
      for (const m of [o.material].flat()) m.dispose();
    });
  }
  return {assembly, center, arm, w6, groups, cad, kind, solids, update, dispose};
}
