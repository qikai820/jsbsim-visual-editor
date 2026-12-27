import {designKeys,recall,type Frame} from '../workshop/construction';
import {decodeGear,gearKeys,type LandingGear} from '../workshop/landingGear';
import {type Boom,structureKeys,decodeBoom} from '../workshop/structure';
import { payloadKg, payloadSizeM, decodeOffset, offsetKeys, type Offset, geometryKeys, jointKeys } from '../workshop/assembly';
import { Euler, Quaternion, Vector3 } from 'three';

export type Triple = [number, number, number];
const AXES = ['north-m', 'east-m', 'down-m'];
const JOINTS = [0, 1, 2].map(i => `robot/joint[${i}]/position`);
const BASE = AXES.map(axis => `robot/base/${axis}`);
const PAYLOAD = AXES.map(axis => `robot/payload/${axis}`);
export const ARM_ANGLES = ['roll', 'pitch', 'yaw'].map(axis => 'robot/payload/' + axis + '-rad');
const MOUNT = ['x', 'y', 'z'].map(axis => 'robot/arm/mount-' + axis + '-m');
const SIZE = ['x', 'y', 'z'].map(axis => 'robot/payload/size-' + axis + '-m');
const TABLE = 'robot/table-height-m';
export const ARM_MARKER = 'robot/arm/vertical-gripper';
const TABLE_N = 'robot/table-north-m', TABLE_E = 'robot/table-east-m';
export const ARM_GEOMETRY = [ARM_MARKER, TABLE, ...MOUNT, ...SIZE, TABLE_N, TABLE_E];
export type ArmGeometry = { tableNorth?: number; tableEast?: number; frame?:Frame; layoutMissing?:boolean; gear?:LandingGear; booms?:Boom[]; offsets?:Offset[]; upperMm?:number; propIn?:number; enabled?: boolean; mount?: Triple; size?: Triple; table?: number; stand?: number };

// Geometry stays fixed for a model generation, even as tree samples rotate.
export function readArmGeometry(read: (key: string) => number | undefined, workshop=false): ArmGeometry {
  const result: ArmGeometry = {};
  const enabled = read(ARM_MARKER), table = read(TABLE);
  if (enabled !== undefined) result.enabled = enabled === 1;
  if (table !== undefined && table >= 0) result.table = table;
  const north = read(TABLE_N), east = read(TABLE_E);
  if (Number.isFinite(north)) result.tableNorth = north;
  if (Number.isFinite(east)) result.tableEast = east;
  const mount = MOUNT.map(read), size = SIZE.map(read);
  if (mount.every(Number.isFinite)) result.mount = mount as Triple;
  if (size.every(v => v !== undefined && v > 0)) result.size = size as Triple;
  if (workshop) {
    const stand = read('robot/skid-stand-height-m');
    if (stand !== undefined && stand >= 0) result.stand = stand;
    result.enabled = true;
    result.size ??= payloadSizeM;
    const id=designKeys.map(k=>read(k)??NaN);
    if(id.every(Number.isInteger)){result.frame=recall(id);result.layoutMissing=!result.frame}
    const gear=decodeGear(gearKeys.map(key=>read(key)??NaN));
    if(gear)result.gear=gear;
    const booms=structureKeys.map(key=>decodeBoom(read(key)??NaN));
    if(booms.every(b=>b!==undefined))result.booms=booms as Boom[];
    const codes=offsetKeys.map(read);
    if(codes.every(c=>c!==undefined && Number.isInteger(c) && c>=0 && c<0x1000000)) result.offsets=codes.map(c=>decodeOffset(c!));
    if(result.frame)result.offsets=result.frame.poses.slice(0,14).map(p=>p.position);
    const upper=read(geometryKeys[0]), prop=read(geometryKeys[1]);
    if(upper!==undefined && upper>=100 && upper<=200)result.upperMm=upper;
    if(prop!==undefined && [13,14,15,16,17].includes(prop))result.propIn=prop;
  }
  return result;
}

const MASS = 'robot/payload/mass-kg';

export const HOVER_ARM_SIGNALS = [...JOINTS, ...BASE, ...PAYLOAD, MASS];
export const isHoverArm = (model: string) => model.toLowerCase() === 'hoverarm';

export type HoverArmReading = {
  time: number; sampleAt: number; joints: Triple; fingers?:number[]; base: Triple; payload: Triple | null; rotation?: Quaternion; mass: number;
};

export function readHoverArm(read: (key: string) => { value: number; time?: number; age: number } | undefined, now: number, workshop=false): HoverArmReading | null {
  const mass = workshop ? {value:0,age:0} : read(MASS);
  if (!mass || mass.age >= 2000 || mass.value < 0) return null;
  const keys = mass.value > 0 ? [...JOINTS, ...BASE, ...PAYLOAD] : [...JOINTS, ...BASE];
  if (workshop) keys.push(...jointKeys.slice(3));
  const readings = keys.map(read);
  if (!readings.every(sample => sample && sample.time !== undefined && sample.age < 2000)) return null;
  const times = readings.map(sample => sample!.time!);
  const time = Math.min(...times);
  // The monitor rotates through short batches. Keep one coherent joint/body/box sample.
  if (Math.max(...times) - time > .2) return null;
  const values = readings.map(sample => sample!.value);
  // A missing workpiece sample must not freeze joint feedback.
  const box = workshop ? PAYLOAD.map(read) : [];
  const hasBox = workshop && (read(MASS)?.value ?? payloadKg) > 0 &&
    (read(TABLE)?.value ?? 0) > 0 &&
    box.every(s => s && s.age < 2000 && s.time !== undefined && Math.abs(s.time - time) <= .2);
  const angles = ARM_ANGLES.map(read);
  const rotation = angles.every(a => a && a.time !== undefined && Math.abs(a.time - time) <= .2 && a.age < 2000)
    ? new Quaternion().setFromEuler(new Euler(angles[1]!.value, -angles[2]!.value, -angles[0]!.value, 'YXZ')) : undefined;
  return { time, rotation, mass: hasBox ? (read(MASS)?.value ?? payloadKg) : mass.value, sampleAt: now - Math.max(...readings.map(sample => sample!.age)),
    fingers: workshop ? values.slice(-2) : undefined, joints: values.slice(0, 3) as Triple, base: values.slice(3, 6) as Triple,
    payload: hasBox ? box.map(s=>s!.value) as Triple : mass.value > 0 ? values.slice(6, 9) as Triple : null };
}

export function hoverArmScenePosition([north, east, down]: Triple): Vector3 {
  return new Vector3(east, -down, -north);
}

export function sampleHoverArm(frames: HoverArmReading[], time: number) {
  if (!frames.length) return null;
  const index = frames.findIndex(frame => frame.time >= time);
  const b = frames[index < 0 ? frames.length - 1 : index];
  const a = index > 0 ? frames[index - 1] : b;
  const fraction = a === b ? 1 : (time - a.time) / (b.time - a.time);
  return {
    fingers: b.fingers?.map((value,i)=> (a.fingers?.[i] ?? value)*(1-fraction)+value*fraction),
    joints: b.joints.map((value, i) => a.joints[i] + (value - a.joints[i]) * fraction) as Triple,
    base: hoverArmScenePosition(a.base).lerp(hoverArmScenePosition(b.base), fraction),
    rotation: a.rotation && b.rotation ? a.rotation.clone().slerp(b.rotation, fraction) : b.rotation ?? a.rotation,
    origin: new Vector3(),
    payload: b.payload ? hoverArmScenePosition(a.payload ?? b.payload).lerp(hoverArmScenePosition(b.payload), fraction) : null,
  };
}
