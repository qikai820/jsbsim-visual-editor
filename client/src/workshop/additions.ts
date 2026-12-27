import { baseCount, identity, layout, validateFrame, type Frame, type Piece } from './construction';
import type { Offset } from './assembly';

// Only the editable graph is stored with a preset. Mount offsets belong to
// the native model and cannot be repurposed as quad drive slots.
export function memberFrame(items: Piece[] = []): Frame {
  const frame = { items, poses: Array.from({ length: baseCount }, identity) };
  validateFrame(frame);
  if (items.some(p => p.slot !== undefined)) throw Error('自装零件不能占用四旋翼动力组编号');
  return frame;
}

export function additions(items?: Piece[]) {
  return layout(memberFrame(items));
}

export function memberReport(rows: ReturnType<typeof layout>) {
  return rows.map(({ item, pose, grams, massCenter }) => ({
    id: item.id,
    pose,
    grams,
    massCenterMm: massCenter,
  }));
}

// Each piece is rigidly mounted. Integrate about the combined CG using
// forward/left/up in metres and the same diagonal approximation as the quad.
export function combineMass(
  mass: number,
  inertia: number[],
  rows: ReturnType<typeof layout>,
  center: Offset = [0, 0, 0],
) {
  const bodies = [
    { mass, inertia, center },
    ...rows.map(({ kg, massCenter: [x, y, z], intrinsic }) => ({
      mass: kg,
      inertia: intrinsic,
      center: [y / 1000, -x / 1000, z / 1000],
    })),
  ];
  const total = bodies.reduce((sum, b) => sum + b.mass, 0);
  const cg = center.map((_, i) => bodies.reduce((s, b) => s + b.center[i] * b.mass, 0) / total) as Offset;
  const diagonal = center.map((_, i) =>
    bodies.reduce((sum, b) => {
      const arm2 = b.center.reduce((d, x, j) => (j === i ? d : d + (x - cg[j]) ** 2), 0);
      return sum + (b.inertia?.[i] ?? 0) + b.mass * arm2;
    }, 0),
  ) as Offset;
  return { mass: total, cg, diagonal };
}
