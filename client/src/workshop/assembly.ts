import { projectModel } from './project';
import { type Frame, validateFrame, layout, identity, plus, rotate, quat, zero } from './construction';
import {
  type Boom,
  defaultFrame,
  checkBoom,
  analyzeBoom,
  rootRadius,
  clampCenters,
  defaultBoom,
} from './structure';
import { type LandingGear, defaultGear, gearPoints, checkGear } from './landingGear';
import { jobMass } from './machining/mass';
import rotors from './parts/rotors.parts.json';

import type { W6Assembly } from './w6/model';
import type { VoliroAssembly } from './voliro/model';

export type WorkshopAssembly = Assembly | VoliroAssembly | W6Assembly;
export interface Assembly {
  frame?: Frame;
  booms?: Boom[];
  gear?: LandingGear;
  offsets?: Offset[];
  prop: number;
  upperMm: number;
  joints: number[]; // degrees, degrees, degrees, total opening mm
  standalone: boolean;
}
export const initialAssembly: Assembly = {
  prop: 0,
  upperMm: 150,
  joints: [-12, 43, -69, 54],
  standalone: false,
};
export const limits = [
  [-160, 160],
  [-90, 90],
  [-140, 140],
  [0, 60],
];
export const motorCenters = [
  [-1, 1],
  [-1, -1],
  [1, 1],
  [1, -1],
]; // right, aft
export const offsetMm = 650 / Math.sqrt(8);
export const forearmMm = 143;
export const jawCenterMm = 39 + 30 + 44; // wrist to gripper, carriage and pad
export const wristAngle = (standalone: boolean) => (standalone ? 1.27 : (26 * Math.PI) / 180);
export const payloadSizeM: Offset = [0.038, 0.038, 0.028];
export const payloadKg = 0.1;
// Indices 0..2 are persisted in existing projects. Only include combinations
// with a complete 22.2 V curve and known dimensions for the installed 6S pack.
export const propellers = ['B07', 'B08', 'B09', 'B10', 'B05', 'B06'].map((id) => {
  const bench = rotors.bench.find((row) => row.id === id)!;
  const spec = rotors.parts.find((p) => p.id === bench.prop)!.parameters;
  const motor = rotors.parts.find((p) => p.id === bench.motor)!;
  const noLoadA = motor.parameters.no_load_current_10V_A!;
  return { bench, motor, noLoadA, diameter: spec.diameter_in!, pitch: spec.pitch_in! };
});
export const rotorSense = [1, -1, -1, 1] as const;
export function checkAssembly(a: Assembly) {
  if (a.frame !== undefined) validateFrame(a.frame);
  if (a.gear !== undefined) checkGear(a.gear);
  if (a.booms !== undefined) {
    if (!Array.isArray(a.booms) || a.booms.length !== 4) throw Error('需要四根机臂管');
    for (const boom of a.booms) checkBoom(boom);
  }
  if (
    a.offsets !== undefined &&
    (!Array.isArray(a.offsets) ||
      a.offsets.length !== mountLabels.length ||
      !a.offsets.every(
        (o) =>
          Array.isArray(o) &&
          o.length === 3 &&
          o.every((v) =>
            a.frame ? Number.isFinite(v) && Math.abs(v) <= 10000 : Number.isInteger(v) && Math.abs(v) <= 127,
          ),
      ))
  )
    throw Error(a.frame ? '安装偏移超出 ±10000 mm' : '安装偏移必须是 ±127 mm 以内的整数');
  if (
    !Number.isInteger(a.prop) ||
    !propellers[a.prop] ||
    typeof a.standalone !== 'boolean' ||
    !Number.isFinite(a.upperMm) ||
    a.upperMm < 100 ||
    a.upperMm > 200 ||
    !Array.isArray(a.joints) ||
    a.joints.length !== 4 ||
    !limits.every(([lo, hi], i) => Number.isFinite(a.joints[i]) && a.joints[i] >= lo && a.joints[i] <= hi)
  )
    throw Error('装配参数超出范围');
}

// Local mounting axes are X right, Y forward, Z up, measured in mm.
// Keep this order stable across stored documents, the rig and live properties.
export type Offset = [number, number, number];
export const mountLabels = [
  'M1 左后动力组',
  'M2 左前动力组',
  'M3 右后动力组',
  'M4 右前动力组',
  '电调 1',
  '电调 2',
  '电调 3',
  '电调 4',
  '电池',
  '机械臂安装座',
  'J1 回转',
  'J2 肩关节',
  'J3 肘关节',
  '夹爪',
];
export const zeroOffsets = (): Offset[] => mountLabels.map(() => [0, 0, 0]);
// A 24-bit integer is exact even over float32 monitor transports. One
// channel per mount leaves room for joint and motor feedback in 32 slots.
export const offsetKeys = mountLabels.map((_, i) => 'workshop/mount-' + i);
export const encodeOffset = ([x, y, z]: Offset) => (x + 127) * 65536 + (y + 127) * 256 + z + 127;
export const decodeOffset = (code: number): Offset => [
  (code >> 16) - 127,
  ((code >> 8) & 255) - 127,
  (code & 255) - 127,
];

// The mount offsets translate the matching tube and drive as one unit.
export function onBoom(i: number, offsets: Offset[], distance: number, height = 0): Offset {
  const [r, a] = motorCenters[i],
    [x, y, z] = offsets[i];
  return [(r * distance) / Math.SQRT2 + x, (-a * distance) / Math.SQRT2 + y, z + height];
}
export function motorPositions(offsets: Offset[], booms = defaultFrame()) {
  return booms.map((b, i) => onBoom(i, offsets, rootRadius + b.length, b.diameter / 2 + 2));
}
export function escPosition(i: number, offsets: Offset[], boom: Boom): Offset {
  const p = onBoom(i, offsets, rootRadius + (boom.length * 156) / 290, boom.diameter / 2 + 4);
  return p.map((v, k) => v + offsets[i + 4][k]) as Offset;
}
export function propTransforms(offsets: Offset[], booms = defaultFrame(), frame?: Frame) {
  return motorPositions(offsets, booms).map((p, i) => {
    const motor = quat((frame?.poses[i] ?? identity()).rotation),
      prop = frame?.poses[14 + i] ?? identity();
    const position = plus(p, rotate(plus([0, 0, 32], prop.position), motor));
    const axis = rotate([0, 0, 1], motor.multiply(quat(prop.rotation)));
    return {
      position,
      axis,
      pitch: (Math.asin(Math.min(1, Math.max(-1, axis[2]))) * 180) / Math.PI,
      yaw: (Math.atan2(axis[0], axis[1]) * 180) / Math.PI,
    };
  });
}
export function gapMm(prop: number, offsets = zeroOffsets(), booms = defaultFrame(), frame?: Frame) {
  const positions = propTransforms(offsets, booms, frame).map((p) => p.position);
  return (
    Math.min(
      ...positions.flatMap(([x, y], i) => positions.slice(i + 1).map(([u, v]) => Math.hypot(x - u, y - v))),
    ) -
    propellers[prop].diameter * 25.4
  );
}
export function targets(a: Assembly) {
  return [...a.joints.slice(0, 3).map((d) => (d * Math.PI) / 180), a.joints[3] / 2000, a.joints[3] / 2000];
}
export const jointKeys = Array.from({ length: 5 }, (_, i) => 'robot/joint[' + i + ']/position');
export const geometryKeys = ['workshop/upper-mm', 'workshop/prop-in'];
const sourceModel = (name: string) => /^JVE_(.+)_[a-f0-9]{12}$/i.exec(name)?.[1] ?? name;
export const isW6PX4 = (model: string) => /^W6PX4$/i.test(sourceModel(model));
export const isWorkshopW6 = (model: string) => isW6PX4(model) || /^WorkshopW6(?:_\d{2})?$/i.test(sourceModel(model));
export const isWorkshopQuad = (model: string) => /^WorkshopQuad(?:_\d{2})?$/i.test(sourceModel(model));
export const isWorkshopArm = (model: string) => /^WorkshopArm(?:_\d{2})?$/i.test(sourceModel(model));
export const isWorkshop = (model: string) => isWorkshopQuad(model) || isWorkshopArm(model);
export const modelName = (a: WorkshopAssembly) =>
  projectModel('kind' in a ? a.kind : a.standalone ? 'arm' : 'quad');

// Mass and coordinates in the workshop frame, kg and mm. The chassis
// includes avionics but excludes the tubes, landing gear and attached MuJoCo links.
// Remove the mass already included in the original 783 g baseline.
const coreMass =
  0.783 -
  (4 * analyzeBoom(defaultBoom()).totalG) / 1000 -
  gearPoints(defaultGear()).reduce((s, p) => s + p.kg, 0);
export function balance(
  prop: number,
  offsets: Offset[],
  booms = defaultFrame(),
  gear = defaultGear(),
  frame?: Frame,
) {
  const { diameter, motor } = propellers[prop];
  const propMass = 0.036 * (diameter / 15) ** 3;
  const points: { kg: number; pos: Offset; intrinsic?: Offset; mount?: number }[] = [
    { kg: coreMass, pos: [0, 0, 0] },
    { mount: 8, kg: 1.517, pos: [offsets[8][0], offsets[8][1], 58 + offsets[8][2]] },
  ];
  const disks = propTransforms(offsets, booms, frame);
  if (frame) {
    // Divide the existing chassis budget between its editable subassemblies.
    // These are estimated weights, without increasing the baseline mass.
    const weights = [30, 30, 9, 9, 4, 4, 3, 12, 5, ...Array(8).fill(2), ...Array(4).fill(3)];
    weights.forEach((g, i) => {
      const kg = g / 1000;
      points[0].kg -= kg;
      const ref = bodyAnchor(i + 18, offsets, booms, frame);
      const part = i === 0 ? frame.plates?.lower : i === 1 ? frame.plates?.upper : undefined;
      const pose = frame.poses[i + 18],
        pos = plus(ref, pose.position);
      if (part) {
        const net = jobMass(part, quat(pose.rotation));
        points.push({ mount: i + 18, kg: net.kg, pos: plus(pos, net.delta), intrinsic: net.intrinsic });
      } else points.push({ mount: i + 18, kg, pos });
    });
    for (const { kg, massCenter, intrinsic } of layout(frame))
      points.push({ kg, pos: massCenter, intrinsic });
  }
  motorPositions(offsets, booms).forEach(([x, y, z], i) => {
    points.push(
      { mount: i, kg: motor.mass_g! / 1000, pos: [x, y, z] },
      { mount: 14 + i, kg: propMass, pos: disks[i].position },
      { mount: 4 + i, kg: 0.0058, pos: escPosition(i, offsets, booms[i]) },
    );
    if (frame) return;
    const b = booms[i],
      spec = analyzeBoom(b);
    const kg = spec.tubeG / 1000;
    // Hollow cylinder at 45° in plan. Moments about the tube's midpoint.
    const r2 = (b.diameter ** 2 + spec.innerMm ** 2) / 4;
    const axial = (kg * r2) / 2e6,
      transverse = (kg * (3 * r2 + b.length ** 2)) / 12e6;
    const horizontal = (axial + transverse) / 2;
    points.push({
      kg,
      pos: onBoom(i, offsets, rootRadius + b.length / 2),
      intrinsic: [horizontal, horizontal, transverse],
    });
    clampCenters(b.length).forEach((distance, k) =>
      points.push({
        kg: (k < 2 ? spec.rootG : spec.tipG) / 2000,
        pos: onBoom(i, offsets, rootRadius + distance),
      }),
    );
  });
  if (!frame) points.push(...gearPoints(gear));
  const mass = points.reduce((s, p) => s + p.kg, 0);
  const cg = [0, 1, 2].map((i) => points.reduce((s, p) => s + p.pos[i] * p.kg, 0) / mass) as Offset;
  return { mass, cg, propMass, points };
}

export function bodyAnchor(i: number, offsets: Offset[], booms: Boom[], frame?: Frame): Offset {
  const centers: Offset[] = [
    [0, 0, -23],
    [0, 0, 24],
    [0, 93, 0],
    [0, -93, 0],
    [-68, 0, 39],
    [68, 0, 39],
    [-31, -100, 26],
    [55, 80, 83],
    [0, -85, 43],
  ];
  if (i < 27) return centers[i - 18];
  if (i < 35) {
    const slot = i - 27;
    const mount = (slot < 4 ? frame?.plates?.lower : frame?.plates?.upper)?.features[0];
    const x = mount?.x ?? 78,
      y = mount?.y ?? 82;
    return [slot % 4 < 2 ? -x : x, slot % 2 === 0 ? y : -y, slot < 4 ? -23 : 24];
  }
  return plus(motorPositions(offsets, booms)[i - 35], [0, 0, -9]);
}
