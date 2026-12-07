import type { Edge } from '@xyflow/react';
import type { SignalRoute } from './signalLayout';

export interface SignalLayoutQuality {
  blocked: number;
  overlaps: number;
  crossings: number;
  bends: number;
  length: number;
}

type Segment = { net: number; lane: number; start: number; end: number };

// Count a shared trunk once when checking its intersections with other nets.
function mergeTrunks(segments: Segment[]) {
  segments.sort((a, b) => a.lane - b.lane || a.net - b.net || a.start - b.start);
  const result: Segment[] = [];
  for (const segment of segments) {
    const last = result[result.length - 1];
    if (last && last.lane === segment.lane && last.net === segment.net && last.end >= segment.start) {
      last.end = Math.max(last.end, segment.end);
    } else result.push(segment);
  }
  return result;
}

export function measureSignalLayout(edges: Edge[]): SignalLayoutQuality {
  const quality = { blocked: 0, overlaps: 0, crossings: 0, bends: 0, length: 0 };
  const nets = new Map<string, number>();
  const horizontal: Segment[] = [];
  const vertical: Segment[] = [];
  for (const edge of edges) {
    if (edge.hidden) continue;
    const points = (edge.data?.elkRoute as SignalRoute | undefined)?.points;
    if (!points || points.length < 2) {
      quality.blocked++;
      continue;
    }
    if (edge.data?.routingBlocked) quality.blocked++;
    const key = JSON.stringify([edge.source, edge.sourceHandle ?? '']);
    const net = nets.get(key) ?? nets.size;
    nets.set(key, net);
    let previous: 'x' | 'y' | undefined;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
      if (Math.max(dx, dy) < .05) continue;
      const axis = dx > dy ? 'x' : 'y';
      if (previous && previous !== axis) quality.bends++;
      previous = axis;
      quality.length += dx + dy;
      const lane = axis === 'x' ? a.y : a.x;
      const segments = axis === 'x' ? horizontal : vertical;
      segments.push({
        net, lane: Math.round(lane * 100),
        start: Math.round(Math.min(a[axis], b[axis]) * 100),
        end: Math.round(Math.max(a[axis], b[axis]) * 100),
      });
    }
  }
  const rows = mergeTrunks(horizontal), columns = mergeTrunks(vertical);
  for (const tracks of [rows, columns]) {
    for (let i = 0; i < tracks.length; i++) {
      const a = tracks[i];
      for (let j = i + 1; j < tracks.length && tracks[j].lane === a.lane; j++) {
        const b = tracks[j];
        if (a.net !== b.net && Math.min(a.end, b.end) > Math.max(a.start, b.start)) quality.overlaps++;
      }
    }
  }
  const intersections = new Set<string>();
  rows.sort((a, b) => a.start - b.start);
  let firstColumn = 0;
  for (const row of rows) {
    while (firstColumn < columns.length && columns[firstColumn].lane < row.start) firstColumn++;
    for (let i = firstColumn; i < columns.length && columns[i].lane <= row.end; i++) {
      const col = columns[i];
      if (row.lane < col.start || row.lane > col.end || row.net === col.net) continue;
      intersections.add([Math.min(row.net, col.net), Math.max(row.net, col.net), col.lane, row.lane].join('/'));
    }
  }
  quality.crossings = intersections.size;
  return quality;
}

/** Only accept alternatives that match or improve every baseline metric.
 * Among eligible layouts prefer fewer crossings, then turns, then wire length. */
export function preferSignalLayout(candidate: SignalLayoutQuality, best: SignalLayoutQuality, baseline: SignalLayoutQuality) {
  const priorities = ['blocked', 'overlaps', 'crossings', 'bends', 'length'] as const;
  if (priorities.some(key => candidate[key] > baseline[key] + .01)) return false;
  for (const key of priorities) {
    if (Math.abs(candidate[key] - best[key]) > .01) return candidate[key] < best[key];
  }
  return false;
}
