import {
  type Frame,
  type Piece,
  baseCount,
  identity,
  worldPoses,
  plus,
  rotate,
  quat,
  resizeClamps,
  validateFrame,
} from '../construction';
import { defaultBoom, clampCenters } from '../structure';
import type { Job, TubeJob } from './profile';

type Tube = Extract<Piece, { kind: 'tube' }>;
type Edit = { index: number; job: Job; target?: number };

function machineTube(frame: Frame, p: Tube, job: TubeJob, existing: boolean) {
  const delta = job.l - p.spec.length;
  if (existing && (delta || job.dia !== p.spec.diameter)) {
    // Leave A fixed regardless of the transform gizmo's current pivot.
    const before = worldPoses(frame).get(p.id)!;
    p.position = plus(p.position, rotate([0, (delta * (1 + (p.pivot ?? 0))) / 2, 0], quat(p.rotation)));
    for (const child of frame.items.filter((t) => t.parent === p.id)) {
      // End clamps in the drive template keep their inset from B. Other
      // attachments keep their station from A, including manually moved clamps.
      const station = child.position[1] + p.spec.length / 2;
      const tip =
        p.slot !== undefined &&
        child.kind === 'clamp' &&
        clampCenters(p.spec.length)
          .slice(2)
          .some((x) => Math.abs(x - station) < 0.001);
      const next = station + (tip ? delta : 0);
      if (child.kind === 'clamp' && delta < 0 && (next < 0 || next > job.l))
        throw Error('截切后管夹 #' + child.id + ' 超出管端，请先调整连接位置');
      child.position[1] = next - job.l / 2;
    }
    if (p.slot !== undefined) {
      const pose = frame.poses[p.slot];
      pose.position = plus(
        pose.position,
        rotate([0, delta, (job.dia - p.spec.diameter) / 2], quat(before.rotation)),
      );
      if (pose.position.some((x) => Math.abs(x) > 10000)) throw Error('动力组坐标超出范围');
    }
  }
  Object.assign(p.spec, {
    tube: job.mat === 2 ? 'CFRP-UD' : 'AL6061-T6',
    diameter: job.dia,
    wall: job.t,
    length: job.l,
  });
  p.machining = { stock: job.stock, rho: job.rho, features: job.features };
  resizeClamps(frame, p);
}

// Stage the complete batch on a copy. Invalid edits never reach the live rig,
// its local project cache, or the simulation publisher.
export function applyJobs(source: Frame, edits: Edit[], linked: boolean, serial: number) {
  const frame = structuredClone(source);
  const indices = new Map<number, number>();
  serial = Math.max(serial, ...frame.items.map((p) => p.id));
  for (const edit of edits) {
    const { index, target } = edit,
      job = structuredClone(edit.job);
    let id = Math.max(0, ...job.features.map((f) => f.id ?? 0));
    for (const feature of job.features) feature.id ??= ++id;
    if (!('dia' in job) && index < 2) {
      const plates = (frame.plates ??= { linked });
      plates[index === 0 ? 'upper' : 'lower'] = job;
      indices.set(index, 19 - index);
      continue;
    }
    let piece = target === undefined ? undefined : frame.items.find((t) => t.id === target);
    if (!piece) {
      if (target !== undefined) throw Error('加工对象已移除');
      const common = { ...identity(), id: ++serial };
      piece =
        'dia' in job
          ? { ...common, kind: 'tube', spec: defaultBoom(), position: [140, 0, -100] }
          : { ...common, kind: 'plate', plate: job, position: [0, 0, 110] };
      frame.items.push(piece);
    }
    if (piece.kind === 'plate' && !('dia' in job)) piece.plate = job;
    else if (piece.kind === 'tube' && 'dia' in job) machineTube(frame, piece, job, target !== undefined);
    else throw Error('加工对象类型不匹配');
    indices.set(index, baseCount + frame.items.indexOf(piece));
  }
  if (frame.plates) frame.plates.linked = linked;
  validateFrame(frame);
  return { frame, indices, serial };
}
