import {designKeys} from '../workshop/construction';
import {gearKeys} from '../workshop/landingGear';
import {structureKeys} from '../workshop/structure';
import { offsetKeys, geometryKeys, jointKeys, isWorkshop, isWorkshopW6, isW6PX4, isWorkshopArm, isWorkshopQuad } from '../workshop/assembly';
import { canonicalMonitorProperty } from './monitorIdentity';
import { rotorCount, rotorRpmKey } from './sceneRotors';
import { gimbalKey, isMorphQuad, MORPHQUAD_ARMS } from './sceneMorphQuad';
import { isRadialVectorQuad, RADIAL_VECTOR_ARMS } from './sceneRadialVectorQuad';
import { SCENE_WIND_KEYS } from './sceneWind';
import { isXcd20 } from './sceneXcd20';
import { PLATFORM_SIGNAL_KEYS } from './sceneMovingPlatform';
import { ARM_ANGLES, ARM_GEOMETRY, ARM_MARKER, HOVER_ARM_SIGNALS, isHoverArm } from './sceneHoverArm';

export const W6_PX4_JOINTS = Array.from({ length: 10 }, (_, joint) => `robot/joint[${joint}]/position`);
// A slot keeps its name when switching between fixed and articulated W6.
const W6_KEYS = ['workshop/w6-leg-mm', ...W6_PX4_JOINTS.slice(0,2)];
const WORKSHOP_KEYS = [...geometryKeys,...designKeys, ...offsetKeys, ...jointKeys, 'robot/base/north-m','robot/base/east-m','robot/base/down-m'];
const WORKSHOP_PAYLOAD = ['robot/payload/north-m', 'robot/payload/east-m', 'robot/payload/down-m', 'robot/table-height-m'];
const STAND = 'robot/skid-stand-height-m';
const COLLISION_KEYS = ['scene/loaded', 'scene/revision', 'scene/contact-count'];
export const GROUND_FORCE_KEY = 'forces/fbz-gear-lbs';
const GROUND_HEIGHT_KEYS = ['position/h-agl-ft', 'position/terrain-elevation-asl-ft'];
const RADIAL_VECTOR_GIMBALS = RADIAL_VECTOR_ARMS.flatMap((_, i) => [gimbalKey(i, 'outer'), gimbalKey(i, 'inner')]);

export interface SceneMonitorTarget { mountsLoaded?:boolean;  instance: string; model: string; extraKeys?: string[]; armEnabled?: boolean; platformEnabled?: boolean }
const sceneListeners = new Set<(frame: any) => void>();
export function listenSceneMonitor(listener: (frame: any) => void): () => void {
  sceneListeners.add(listener); return () => { sceneListeners.delete(listener); };
}
export function publishSceneMonitor(frame: any): void { for (const listener of sceneListeners) listener(frame); }
// JSBSim's measured geodetic position (metres) and body Euler attitude (radians).
export const SCENE_POSE_KEYS = ['position/lat-geod-deg', 'position/long-gc-deg', 'position/h-sl-meters',
  'attitude/phi-rad', 'attitude/theta-rad', 'attitude/psi-rad'] as const;
export function sceneSignalKeys(model: string): string[] {
  const ground = [...COLLISION_KEYS, ...GROUND_HEIGHT_KEYS];
  const rpm = Array.from({ length: rotorCount(model) }, (_, i) => rotorRpmKey(model, i));
  if (isW6PX4(model)) return [...W6_PX4_JOINTS, 'w6/active', 'w6/sequence', ...SCENE_POSE_KEYS, ...ground];
  if (isWorkshopW6(model)) return [...W6_KEYS, 'robot/joint-count', ...W6_PX4_JOINTS.slice(2), ...SCENE_POSE_KEYS, ...ground];
  if (isWorkshop(model)) {
    // The main telemetry packet already supplies aircraft pose. Use all
    // remaining monitor slots for the measured payload and support surface.
    return isWorkshopArm(model)
      ? [...WORKSHOP_KEYS, ...SCENE_POSE_KEYS, ...GROUND_HEIGHT_KEYS]
      : [...WORKSHOP_KEYS, ...rpm, ...WORKSHOP_PAYLOAD, STAND, ...structureKeys,...gearKeys];
  }
  if (isHoverArm(model)) return [...HOVER_ARM_SIGNALS, ...ARM_ANGLES, ...SCENE_POSE_KEYS, ...ground, ...ARM_GEOMETRY, ...SCENE_WIND_KEYS];
  if (isMorphQuad(model)) return [...SCENE_POSE_KEYS, ...SCENE_WIND_KEYS, ...ground,
    ...MORPHQUAD_ARMS.flatMap((_, i) => [gimbalKey(i, 'outer'), gimbalKey(i, 'inner')]), ...rpm,
    ...Array.from({ length: 8 }, (_, i) => `propulsion/engine[${i}]/propeller-sense`)];
  if (isRadialVectorQuad(model)) return [...SCENE_POSE_KEYS, ...RADIAL_VECTOR_GIMBALS, ...rpm,
    ...SCENE_WIND_KEYS, ...ground, ...RADIAL_VECTOR_ARMS.map((_, i) => `propulsion/engine[${i}]/propeller-sense`)];
  return /voliro/i.test(model) ? ['fcs/voliro_t/pitch-rad',
    // Keep six RPMs and six ESCs in the 32-signal budget. The model sums
    // M1..M5 minus M6 after computing all six rotor loads.
    ...SCENE_POSE_KEYS, ...SCENE_WIND_KEYS, ...ground, ...rpm, 'fcs/voliro_t/total-thrust-lbf',
    ...Array.from({ length: 6 }, (_, i) => `fcs/esc-out[${i}]`),
    'fcs/voliro_t/rpm-model/version', 'fcs/voliro_t/rpm-model/tail-calibrated'] : [...SCENE_POSE_KEYS, ...SCENE_WIND_KEYS, ...ground, ...rpm,
      ...Array.from({ length: rotorCount(model) }, (_, i) => `propulsion/engine[${i}]/propeller-sense`)];
}

/** Keep pose/ground intact, then reserve room for explicitly configured values. */
export function sceneMonitorKeys(model: string, extraKeys: string[] = []): string[] {
  const base = sceneSignalKeys(model);
  // Reserve the extra slot ahead of static metadata, not a live thrust or RPM channel.
  const metadata = base.filter(key => key.includes('/rpm-model/') || key.endsWith('/propeller-sense'));
  const signals = base.filter(key => !metadata.includes(key));
  signals.splice(signals.indexOf(GROUND_HEIGHT_KEYS[1]) + 1, 0, GROUND_FORCE_KEY);
  const keys = extraKeys.length
    ? [...SCENE_POSE_KEYS, ...GROUND_HEIGHT_KEYS, ...extraKeys, GROUND_FORCE_KEY, ...signals, ...metadata]
    : [...signals, ...metadata];
  const seen = new Set<string>();
  return keys.filter(key => { const canonical = canonicalMonitorProperty(key); if (seen.has(canonical)) return false; seen.add(canonical); return true; });
}

export function sceneMonitorPlan(target: SceneMonitorTarget | null, testKeys: string[] = []) {
  if (!target) return { keys: testKeys, reserved: [] };
  const { model, extraKeys = [], platformEnabled } = target;
  if (isWorkshopW6(model)) {
    const reserved = [...(isW6PX4(model) ? W6_PX4_JOINTS : W6_KEYS), ...testKeys];
    return { keys: [...reserved, ...sceneMonitorKeys(model, extraKeys)], reserved };
  }
  if (isWorkshop(model)) {
    // The 14 mounts and two dimensions are cached per model generation.
    // Reserve the table, posts and payload before optional instrument probes.
    const quad = isWorkshopQuad(model);
    const refresh = target.mountsLoaded && quad;
    const cached = (k: string) => refresh && (offsetKeys.includes(k) || geometryKeys.includes(k));
    // VMON sends four values per packet. Read the box before the arm so a
    // completed joint sample already has the corresponding box coordinates.
    const available = refresh
      ? [...WORKSHOP_PAYLOAD, ...WORKSHOP_KEYS.filter(k => !cached(k))]
      : [...WORKSHOP_KEYS];
    if (quad) available.push(STAND);
    if (refresh) available.push(...structureKeys, ...gearKeys,
      ...Array.from({ length: 4 }, (_, i) => rotorRpmKey(model, i)));
    const reserved = [...new Set([...available, ...testKeys])].slice(0,32);
    return {keys:[...reserved,...sceneMonitorKeys(model,extraKeys).filter(k=>!cached(k))], reserved};
  }
  if (/^F450_PX4$/i.test(model)) {
    // Reserve the discovery bit even for a plain F450. Core telemetry carries
    // pose, leaving 27 of 32 monitor slots for the rig, table, box and rotors.
    const rig = target.armEnabled ? [...HOVER_ARM_SIGNALS, ...ARM_ANGLES, ...ARM_GEOMETRY,
      ...Array.from({length: 4}, (_, i) => rotorRpmKey(model, i))] : [ARM_MARKER];
    const reserved = [...new Set([...rig, ...testKeys])].slice(0, 32);
    return { keys: [...reserved, ...sceneMonitorKeys(model, extraKeys)], reserved };
  }
  if (target.armEnabled ?? isHoverArm(model)) {
    const reserved = [...HOVER_ARM_SIGNALS, ...ARM_ANGLES, ...testKeys];
    return { keys: [...reserved, ...sceneMonitorKeys(model, extraKeys), ...ARM_GEOMETRY], reserved };
  }
  if (isRadialVectorQuad(model)) {
    const reserved = [...RADIAL_VECTOR_GIMBALS, ...testKeys];
    return { keys: [...reserved, ...sceneMonitorKeys(model, extraKeys)], reserved };
  }
  if (!isXcd20(model) || !platformEnabled) {
    // Reserve discovery before the XCD20 platform is confirmed.
    const probe = PLATFORM_SIGNAL_KEYS[0];
    const reserved = isXcd20(model) && platformEnabled === undefined && extraKeys.includes(probe) ? [...testKeys, probe] : [];
    return { keys: [...testKeys, ...sceneMonitorKeys(model, extraKeys)], reserved };
  }

  const rpm = Array.from({ length: rotorCount(model) }, (_, i) => rotorRpmKey(model, i));
  const reserved = [...PLATFORM_SIGNAL_KEYS, ...rpm, ...testKeys];
  // Core telemetry already carries the aircraft pose. With the platform active,
  // spend the remaining fast slots on properties absent from that core frame.
  return { keys: [...reserved, ...GROUND_HEIGHT_KEYS, ...extraKeys, ...SCENE_WIND_KEYS, ...COLLISION_KEYS], reserved };
}

// One VMON subscription per instance. User signals fill the slots after any
// reserved keys, retaining their original spelling for aliases.
export function mergeSceneMonitorKeys(userKeys: string[], sceneKeys: string[], reserved: string[] = []): string[] {
  const users = [...new Set(userKeys)].sort();
  const userAliases = new Map(users.map(key => [canonicalMonitorProperty(key), key]));
  const required = new Set(reserved.map(key => userAliases.get(canonicalMonitorProperty(key)) ?? key));
  const available = reserved.length ? users.filter(key => !required.has(key)).slice(0, Math.max(0, 32 - required.size)) : users;
  const keys = [...required, ...available];
  const canonical = new Map(keys.map(key => [canonicalMonitorProperty(key), key]));
  const priority: string[] = [];
  for (const key of sceneKeys) {
    const normalized = canonicalMonitorProperty(key);
    let actual = canonical.get(normalized);
    if (!actual && keys.length < 32) { actual = key; keys.push(key); canonical.set(normalized, key); }
    if (actual && !priority.includes(actual)) priority.push(actual);
  }
  return [...priority, ...keys.filter(key => !priority.includes(key))];
}
