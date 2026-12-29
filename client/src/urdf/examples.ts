import w6 from '../../../examples/urdf/w6.urdf?raw';
import arm from '../../../examples/urdf/arm.urdf?raw';
import { knee } from '../workshop/w6/rig';
import { parseUrdf, type Pose, type Robot } from './model';

export const examples = {
  w6: {name: 'w6.urdf', xml: w6},
  arm: {name: 'arm.urdf', xml: arm},
};
export const reference = {w6: parseUrdf(w6), arm: parseUrdf(arm)};
export type Rig = 'w6' | 'arm' | 'generic';

// Workshop meshes belong to individual links. Keep matching meshes even if
// the user deletes a branch, moves its parent or adds a primitive to the rig.
export function fixedW6(robot:Robot) {
  return /^WorkshopW6(?:_\d\d)?$/.test(robot.name) && robot.root==='Body' &&
    ['L_Wheel','R_Wheel'].every(id=>robot.incoming.get(id)?.parent===robot.root);
}

export function visualKind(robot:Robot):Rig {
  if(fixedW6(robot))return 'w6';
  for (const kind of ['w6','arm'] as const) {
    if (robot.root===reference[kind].root && robot.name===reference[kind].name) return kind;
  }
  return identify(robot);
}

export function identify(robot: Robot): Rig {
  for (const kind of ['w6','arm'] as const) {
    const ref = reference[kind];
    if (robot.root === ref.root && robot.links.size === ref.links.size &&
        ref.joints.every(joint => {
          const match = robot.incoming.get(joint.child);
          return match?.type === joint.type && match.parent === joint.parent;
        })) return kind;
  }
  return 'generic';
}

// The CAD solver uses degrees about the workshop's right axis. URDF uses
// radians about the left axis. Knee displacement is relative to the upper arm.
export function legPose(mm: number): Pose {
  const pose: Pose = {};
  for (const [tag, sign] of [['Front',1],['Rear',-1]] as const) {
    const rest = knee(240, sign);
    const next = knee(mm, sign);
    const hip = (rest.arm - next.arm) * Math.PI / 180;
    const below = (rest.rod - next.rod) * Math.PI / 180 - hip;
    for (const side of ['L_', 'R_']) {
      pose[side + tag + 'Arm'] = hip;
      pose[side + tag + 'Rod'] = below;
    }
  }
  return pose;
}
