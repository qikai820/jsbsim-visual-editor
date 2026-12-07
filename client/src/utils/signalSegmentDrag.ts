import type { Edge } from '@xyflow/react';
import { findSignalJunctions } from './mergeSignalBranches';
import { SIGNAL_NODE_CLEARANCE, signalRouteIsClear, type SignalObstacle, type SignalPoint } from './signalClearance';
import type { SignalRoute } from './signalLayout';

const EPSILON = .05;
type Axis = 'x' | 'y';
type Interval = [number, number];

const near = (a: number, b: number) => Math.abs(a - b) < EPSILON;
const same = (a: SignalPoint, b: SignalPoint) => near(a.x, b.x) && near(a.y, b.y);
const sameSignal = (a: Edge, b: Edge) => a.source === b.source && (a.sourceHandle ?? '') === (b.sourceHandle ?? '');

function segments(points: SignalPoint[]) {
  return points.slice(1).map((b, index) => {
    const a = points[index];
    const along: Axis = Math.abs(a.x - b.x) >= Math.abs(a.y - b.y) ? 'x' : 'y';
    const across: Axis = along === 'x' ? 'y' : 'x';
    const start = Math.min(a[along], b[along]), end = Math.max(a[along], b[along]);
    return { a, b, along, across, lane: a[across], start, end, index };
  }).filter(s => s.end - s.start >= EPSILON);
}
type Segment = ReturnType<typeof segments>[number];

function intersection(a: Segment, b: Segment): Interval | undefined {
  if (a.along !== b.along) {
    if (b.lane < a.start - EPSILON || b.lane > a.end + EPSILON ||
        a.lane < b.start - EPSILON || a.lane > b.end + EPSILON) return;
    return [b.lane, b.lane];
  }
  if (!near(a.lane, b.lane)) return;
  const lo = Math.max(a.start, b.start), hi = Math.min(a.end, b.end);
  if (lo <= hi + EPSILON) return [lo, Math.max(lo, hi)];
}

function compact(points: SignalPoint[]) {
  const result: SignalPoint[] = [];
  for (const p of points) {
    const a = result[result.length - 2], b = result[result.length - 1];
    if (b && same(b, p)) continue;
    if (a && b && (near(a.x, b.x) && near(b.x, p.x) && (b.y - a.y) * (p.y - b.y) > 0 ||
        near(a.y, b.y) && near(b.y, p.y) && (b.x - a.x) * (p.x - b.x) > 0)) result.pop();
    result.push(p);
  }
  return result;
}

function selfContacts(line: Segment[]) {
  let count = 0;
  for (let i = 0; i < line.length; i++) for (let j = i + 1; j < line.length; j++) {
    const span = intersection(line[i], line[j]);
    if (span && (j > i + 1 || span[1] - span[0] > EPSILON)) count++;
  }
  return count;
}

// Measure disconnected contacts and collinear overlap along one wire. Two
// branches of a net should touch along their shared prefix only. For other
// signals a single crossing is valid, but repeated crossings form a weave.
function contacts(line: Segment[], other: Segment[]) {
  const intervals: Interval[] = [];
  let distance = 0;
  for (const segment of line) {
    const forward = segment.a[segment.along] < segment.b[segment.along];
    for (const second of other) {
      const span = intersection(segment, second);
      if (!span) continue;
      const [lo, hi] = span;
      intervals.push(forward
        ? [distance + lo - segment.start, distance + hi - segment.start]
        : [distance + segment.end - hi, distance + segment.end - lo]);
    }
    distance += segment.end - segment.start;
  }
  intervals.sort((a, b) => a[0] - b[0]);
  let count = 0, overlap = 0, end = -Infinity;
  for (const [lo, hi] of intervals) {
    if (lo > end + EPSILON) count++;
    overlap += Math.max(0, hi - Math.max(lo, end));
    end = Math.max(hi, end);
  }
  return { count, overlap };
}

function moveSegment(points: SignalPoint[], segment: Segment, delta: number, lead: number) {
  const { a, b, index, along, across } = segment;
  const first = index === 0, last = index === points.length - 2;
  const direction = Math.sign(b[along] - a[along]);
  const before = points[index - 1], after = points[index + 2];
  // An adjacent run can shrink to zero. Reversing it would drag the bend
  // past its neighbor and fold the polyline back across the same corridor.
  const reverses = (from: number, to: number) =>
    Math.abs(from) >= EPSILON && Math.abs(to) >= EPSILON && Math.sign(from) !== Math.sign(to);
  if (before && reverses(a[across] - before[across], a[across] + delta - before[across]) ||
      after && reverses(after[across] - b[across], after[across] - b[across] - delta)) return;
  const p = first ? { ...a, [along]: a[along] + direction * lead } : a;
  const q = last ? { ...b, [along]: b[along] - direction * lead } : b;
  return compact([
    ...points.slice(0, index), ...(first ? [a, p] : []),
    { ...p, [across]: p[across] + delta }, { ...q, [across]: q[across] + delta },
    ...(last ? [q, b] : []), ...points.slice(index + 2),
  ]);
}

function routeSnapshot(edge: Edge, points: SignalPoint[], edges: Edge[]) {
  const paths = [{ edge, points, line: segments(points) }];
  for (const other of edges) {
    if (other.hidden || other.id === edge.id || other.type !== 'signal') continue;
    const route = other.data?.elkRoute as SignalRoute | undefined;
    if (route?.points?.length) paths.push({ edge: other, points: route.points, line: segments(route.points) });
  }
  return paths;
}

function routeGuard(paths: ReturnType<typeof routeSnapshot>, moving: number[]) {
  const foreign = new Map<string, Segment[]>();
  for (const path of paths) {
    if (sameSignal(paths[0].edge, path.edge)) continue;
    const key = JSON.stringify([path.edge.source, path.edge.sourceHandle ?? '']);
    if (!foreign.has(key)) foreign.set(key, []);
    foreign.get(key)!.push(...path.line);
  }
  const movingIndices = new Set(moving);
  const self = moving.map(index => ({ index, count: selfContacts(paths[index].line) }));
  const comparisons = moving.flatMap(index => {
    const branchComparisons = paths.flatMap((other, i) => {
      if (index === i || !sameSignal(paths[index].edge, other.edge) || (movingIndices.has(i) && i < index)) return [];
      return [{ index, other: i, maxContacts: Math.max(1, contacts(paths[index].line, other.line).count), maxOverlap: Infinity }];
    });
    return [...branchComparisons, ...[...foreign.values()].map(other => {
      const before = contacts(paths[index].line, other);
      return { index, other, maxContacts: Math.max(1, before.count), maxOverlap: before.overlap };
    })];
  });
  return (lines: Segment[][]) => {
    if (self.some(({ index, count }) => selfContacts(lines[index]) > count)) return false;
    return comparisons.every(({ index, other, maxContacts, maxOverlap }) => {
      const after = contacts(lines[index], typeof other === 'number' ? lines[other] : other);
      return after.count <= maxContacts && after.overlap <= maxOverlap + EPSILON;
    });
  };
}

export function canEditSignalRoute(edge: Edge, points: SignalPoint[], next: SignalPoint[],
  edges: Edge[], obstacles: SignalObstacle[]) {
  if (!signalRouteIsClear(next, edge, obstacles)) return false;
  const paths = routeSnapshot(edge, points, edges);
  return routeGuard(paths, [0])([segments(next), ...paths.slice(1).map(path => path.line)]);
}

/** Prepare a drag once. Each pointer move proposes geometry against the same
 * snapshot, so held pointer positions never accumulate new bends. */
export function createSignalSegmentDrag(edge: Edge, points: SignalPoint[], segmentIndex: number,
  edges: Edge[], obstacles: SignalObstacle[]) {
  const paths = routeSnapshot(edge, points, edges);
  const selected = paths[0].line.find(s => s.index === segmentIndex);
  if (!selected) return;
  const moving = paths.flatMap((path, index) => {
    if (!sameSignal(edge, path.edge)) return [];
    const segment = index === 0 ? selected : path.line.find(s => {
      if (s.along !== selected.along || Math.sign(s.b[s.along] - s.a[s.along]) !==
          Math.sign(selected.b[selected.along] - selected.a[selected.along])) return false;
      const span = intersection(s, selected);
      return span && span[1] - span[0] >= EPSILON;
    });
    return segment ? [{ path, segment, index }] : [];
  });
  const lead = Math.min(SIGNAL_NODE_CLEARANCE + 4, ...moving.map(({ segment }) => (segment.end - segment.start) / 3));
  const isValid = routeGuard(paths, moving.map(item => item.index));
  const group = paths.filter(path => sameSignal(edge, path.edge));

  return {
    axis: selected.across,
    move(delta: number) {
      const result = new Map<string, SignalRoute>();
      const lines = paths.map(path => path.line);
      for (const { path, segment, index } of moving) {
        const next = moveSegment(path.points, segment, delta, lead);
        if (!next || !signalRouteIsClear(next, path.edge, obstacles)) return;
        lines[index] = segments(next);
        result.set(path.edge.id, { points: next, junctions: [] });
      }
      if (!isValid(lines)) return;
      for (const path of group) if (!result.has(path.edge.id)) {
        result.set(path.edge.id, { points: path.points, junctions: [] });
      }
      const ids = [...result.keys()];
      for (const { point, routes } of findSignalJunctions([...result.values()].map(route => route.points))) {
        result.get(ids[routes[routes.length - 1]])!.junctions.push(point);
      }
      return result;
    },
  };
}
