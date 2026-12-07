import { SIGNAL_NODE_CLEARANCE, type SignalObstacle, type SignalPoint } from './signalClearance';

const MAX_STEP = 8;
const MAX_REACH = 18;
const EPSILON = 0.05;

function shortStep(points: SignalPoint[], index: number) {
  const before = points[index - 1];
  const a = points[index];
  const b = points[index + 1];
  const after = points[index + 2];
  if (!before || !a || !b || !after) return;

  const along = Math.abs(a.x - b.x) < EPSILON ? 'x' : 'y';
  const across = along === 'x' ? 'y' : 'x';
  const height = Math.abs(b[across] - a[across]);
  if (height < EPSILON || height > MAX_STEP + EPSILON || Math.abs(b[along] - a[along]) >= EPSILON ||
    Math.abs(a[across] - before[across]) >= EPSILON || Math.abs(b[across] - after[across]) >= EPSILON) return;

  const lead = a[along] - before[along];
  const trail = after[along] - b[along];
  if (lead * trail <= 0) return;
  const trimBefore = Math.min(MAX_REACH, Math.abs(lead) / 2);
  const trimAfter = Math.min(MAX_REACH, Math.abs(trail) / 2);
  if (Math.min(trimBefore, trimAfter) < height) return;

  const direction = Math.sign(lead);
  return {
    start: { ...a, [along]: a[along] - direction * trimBefore },
    end: { ...b, [along]: b[along] + direction * trimAfter },
    control1: a,
    control2: b,
  };
}

/** The curve stays inside the transition rectangle. Keep the orthogonal
 * corners where a curve could cut into a keepout or detach from a branch. */
export function findSmoothSignalSteps(points: SignalPoint[], junctions: SignalPoint[], obstacles: SignalObstacle[]) {
  const steps: number[] = [];
  for (let index = 1; index < points.length - 2; index++) {
    const step = shortStep(points, index);
    if (!step) continue;
    const { start, end } = step;
    const left = Math.min(start.x, end.x), right = Math.max(start.x, end.x);
    const top = Math.min(start.y, end.y), bottom = Math.max(start.y, end.y);
    // A nearby split can give two copies of the same trunk different trim
    // lengths. Leave both copies on the same centerline in that case.
    if (junctions.some(p => p.x >= left - MAX_REACH && p.x <= right + MAX_REACH &&
      p.y >= top - MAX_REACH && p.y <= bottom + MAX_REACH)) continue;
    if (obstacles.some(node => left < node.x + node.width + SIGNAL_NODE_CLEARANCE &&
      right > node.x - SIGNAL_NODE_CLEARANCE && top < node.y + node.height + SIGNAL_NODE_CLEARANCE &&
      bottom > node.y - SIGNAL_NODE_CLEARANCE)) continue;
    steps.push(index);
  }
  return steps;
}

export function smoothSignalPath(points: SignalPoint[], steps: number[]) {
  const smooth = new Set(steps);
  const point = (p: SignalPoint) => `${Math.round(p.x * 100) / 100} ${Math.round(p.y * 100) / 100}`;
  let path = `M ${point(points[0])}`;
  for (let i = 1; i < points.length; i++) {
    const step = smooth.has(i) ? shortStep(points, i) : undefined;
    if (step) {
      path += ` L ${point(step.start)} C ${point(step.control1)} ${point(step.control2)} ${point(step.end)}`;
      i++;
    } else {
      path += ` L ${point(points[i])}`;
    }
  }
  return path;
}
