import type { Edge, InternalNode, Node } from '@xyflow/react';
import { findSignalJunctions } from './mergeSignalBranches';
import { SIGNAL_NODE_CLEARANCE, signalObstacles, signalRouteIsClear, type SignalPoint } from './signalClearance';
import type { SignalRoute } from './signalLayout';

const PADDING = 24;
const BLOCK_GAP = 38;
const TRACK_GAP = 16;
const PORT_LEAD = SIGNAL_NODE_CLEARANCE + 8;
const LABEL_GAP = 12;
type GetNode = (id: string) => InternalNode | undefined;

function portOffset(getNode: GetNode, edge: Edge, side: 'source' | 'target'): SignalPoint | undefined {
  const id = side === 'source' ? edge.sourceHandle : edge.targetHandle;
  const handle = getNode(edge[side])?.internals.handleBounds?.[side]?.find(item => id == null || item.id === id);
  if (!handle) return;
  return { x: handle.x + (side === 'source' ? handle.width : 0), y: handle.y + handle.height / 2 };
}

function edgePort(getNode: GetNode, positions: Map<string, SignalPoint>, edge: Edge, side: 'source' | 'target') {
  const offset = portOffset(getNode, edge, side);
  const position = positions.get(edge[side]);
  return offset && position && { x: position.x + offset.x, y: position.y + offset.y };
}

function edgeGroups(edges: Edge[], side: 'source' | 'target') {
  const groups = new Map<string, Edge[]>();
  for (const edge of edges) {
    const id = edge[side];
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(edge);
  }
  return groups;
}

export function savedAeroRoutesAreClear(nodes: Node[], edges: Edge[], getNode: GetNode) {
  const obstacles = signalObstacles(nodes.map(node => ({ ...node, measured: getNode(node.id)?.measured ?? node.measured })));
  const positions = new Map(nodes.map(node => [node.id, node.position]));
  const matches = (a?: SignalPoint, b?: SignalPoint) => a && b && Math.hypot(a.x - b.x, a.y - b.y) < .05;
  return edges.every(edge => {
    if (edge.hidden) return true;
    const points = (edge.data?.elkRoute as SignalRoute | undefined)?.points;
    return points && matches(points[0], edgePort(getNode, positions, edge, 'source')) &&
      matches(points[points.length - 1], edgePort(getNode, positions, edge, 'target')) &&
      signalRouteIsClear(points, edge, obstacles);
  });
}

interface SharedInput {
  id: string;
  edges: Edge[];
  y: number;
  rows: number[];
  top: number;
  bottom: number;
}

// With all destinations to the right, only the branches of the farther track
// can cross the nearer track. Prefer an ordering with fewer such crossings.
function orderSharedTracks(tracks: SharedInput[]) {
  const crossings = (far: SharedInput, near: SharedInput) =>
    far.rows.filter(y => y > near.top && y < near.bottom).length;
  tracks.sort((a, b) => (b.bottom - b.top) - (a.bottom - a.top));
  for (let pass = 1; pass < tracks.length; pass++) {
    let changed = false;
    for (let i = 1; i < tracks.length; i++) {
      const a = tracks[i - 1], b = tracks[i];
      if (crossings(a, b) <= crossings(b, a)) continue;
      tracks[i - 1] = b;
      tracks[i] = a;
      changed = true;
    }
    if (!changed) break;
  }
}

/** Standard classified aero view: coefficient column, aligned terminals and
 * one left-hand trunk per shared input. Use measured ports and node bounds. */
export function layoutAeroAxis(nodes: Node[], edges: Edge[], getNode: GetNode) {
  const visible = nodes.filter(node => !node.hidden);
  const byId = new Map(visible.map(node => [node.id, node]));
  const links = edges.filter(edge => !edge.hidden && byId.has(edge.source) && byId.has(edge.target));
  const components = visible.filter(node => node.data.kind === 'component' && node.type === 'signalBlock');
  const sources = visible.filter(node => node.data.signalRole === 'source');
  const sinks = visible.filter(node => node.data.signalRole === 'sink');
  const size = new Map(visible.map(node => [node.id, getNode(node.id)?.measured]));
  if (visible.length !== components.length + sources.length + sinks.length ||
      visible.some(node => !size.get(node.id)?.width || !size.get(node.id)?.height) ||
      links.some(edge => !portOffset(getNode, edge, 'source') || !portOffset(getNode, edge, 'target'))) return;

  const outgoing = edgeGroups(links, 'source');
  const incoming = edgeGroups(links, 'target');
  // These constraints are inherent to signal endpoints. An expanded expression
  // or unfinished connection can use the general signal graph layout.
  if (sources.some(node => !outgoing.has(node.id)) || sinks.some(node => incoming.get(node.id)?.length !== 1)) return;

  const shared = sources.filter(node => outgoing.get(node.id)!.length > 1);
  const farLabelWidth = Math.max(0, ...shared.map(node => size.get(node.id)!.width!));
  const localLabelWidth = Math.max(0, ...sources.filter(node => outgoing.get(node.id)!.length === 1)
    .map(node => size.get(node.id)!.width!));
  const dependencies = links.filter(edge => byId.get(edge.source)?.data.kind === 'component' &&
    byId.get(edge.target)?.data.kind === 'component');
  const incomingDeps = edgeGroups(dependencies, 'target');
  const outgoingDeps = edgeGroups(dependencies, 'source');
  const maxDependencies = Math.max(0, ...Array.from(incomingDeps.values(), group => group.length));
  const nearLead = PORT_LEAD + maxDependencies * TRACK_GAP;
  const firstTrackX = PADDING + farLabelWidth + PORT_LEAD;
  const localRight = shared.length ? firstTrackX + (shared.length - 1) * TRACK_GAP + PORT_LEAD + localLabelWidth : PADDING + localLabelWidth;
  const columnX = localRight + nearLead;
  const columnRight = columnX + Math.max(0, ...components.map(node => size.get(node.id)!.width!));
  const sinkX = columnRight + 56;
  const rightTrackX = sinkX + Math.max(0, ...sinks.map(node => size.get(node.id)!.width!)) + PORT_LEAD;
  const positions = new Map<string, SignalPoint>();
  const targetLanes = new Map<string, number>();
  let y = PADDING;
  for (const node of components) {
    const wires = incomingDeps.get(node.id) ?? [];
    wires.sort((a, b) => portOffset(getNode, a, 'target')!.y - portOffset(getNode, b, 'target')!.y);
    wires.forEach((edge, index) => targetLanes.set(edge.id, index));
    y += wires.length * TRACK_GAP;
    positions.set(node.id, { x: columnX, y });
    y += size.get(node.id)!.height! + BLOCK_GAP;
  }
  const sourcePort = (edge: Edge) => edgePort(getNode, positions, edge, 'source')!;
  const targetPort = (edge: Edge) => edgePort(getNode, positions, edge, 'target')!;
  for (const node of sinks) {
    const edge = incoming.get(node.id)![0];
    const start = sourcePort(edge);
    if (!start) return;
    positions.set(node.id, { x: sinkX, y: start.y - portOffset(getNode, edge, 'target')!.y });
  }
  const sharedInputs: SharedInput[] = [];
  for (const { id } of sources) {
    const wires = outgoing.get(id)!;
    const destinations = wires.map(targetPort);
    if (destinations.some(point => !point)) return;
    const rows = destinations.map(point => point.y).sort((a, b) => a - b);
    const offset = portOffset(getNode, wires[0], 'source')!;
    if (wires.length === 1) {
      positions.set(id, { x: localRight - offset.x, y: rows[0] - offset.y });
    } else {
      sharedInputs.push({ id, edges: wires, y: rows[Math.floor(rows.length / 2)], rows, top: rows[0], bottom: rows[rows.length - 1] });
    }
  }
  sharedInputs.sort((a, b) => a.y - b.y);
  let labelBottom = 0;
  for (const input of sharedInputs) {
    const offset = portOffset(getNode, input.edges[0], 'source')!;
    const top = Math.max(input.y - offset.y, labelBottom + LABEL_GAP);
    labelBottom = top + size.get(input.id)!.height!;
    positions.set(input.id, { x: PADDING, y: top });
    input.top = Math.min(input.top, top + offset.y);
    input.bottom = Math.max(input.bottom, top + offset.y);
  }
  orderSharedTracks(sharedInputs);
  const sharedLanes = new Map(sharedInputs.map((item, index) => [item.id, firstTrackX + index * TRACK_GAP]));
  const rightLanes = new Map([...outgoingDeps.keys()].map((id, index) => [id, rightTrackX + index * TRACK_GAP]));
  const routes = new Map<string, SignalRoute>();
  for (const edge of links) {
    const start = sourcePort(edge), end = targetPort(edge);
    if (!start || !end) return;
    const lane = sharedLanes.get(edge.source);
    let points: SignalPoint[] = [start, end];
    if (lane !== undefined && Math.abs(start.y - end.y) >= .05) {
      points = [start, { x: lane, y: start.y }, { x: lane, y: end.y }, end];
    } else if (targetLanes.has(edge.id)) {
      const index = targetLanes.get(edge.id)!;
      const gapY = positions.get(edge.target)!.y - PORT_LEAD - index * TRACK_GAP;
      const leadX = end.x - PORT_LEAD - index * TRACK_GAP;
      const railX = rightLanes.get(edge.source)!;
      points = [start, { x: railX, y: start.y }, { x: railX, y: gapY },
        { x: leadX, y: gapY }, { x: leadX, y: end.y }, end];
    }
    routes.set(edge.id, { points, junctions: [] });
  }
  for (const wires of outgoing.values()) {
    if (wires.length < 2) continue;
    const paths = wires.map(edge => routes.get(edge.id)!);
    for (const { point, routes: through } of findSignalJunctions(paths.map(route => route.points))) {
      paths[through[through.length - 1]].junctions.push(point);
    }
  }

  const placed = nodes.map(node => positions.has(node.id) ? { ...node, position: positions.get(node.id)! } : node);
  const obstacles = signalObstacles(placed.map(node => ({ ...node, measured: size.get(node.id) ?? node.measured })));
  if (links.some(edge => !signalRouteIsClear(routes.get(edge.id)!.points, edge, obstacles))) return;
  return {
    nodes: placed,
    edges: edges.map(edge => {
      const route = routes.get(edge.id);
      if (!route) return edge;
      const { bendpoints, routeX, routeLocked, ...data } = edge.data ?? {};
      return { ...edge, type: 'signal', data: { ...data, srcOffset: 0, tgtOffset: 0, routingBlocked: false, elkRoute: route } };
    }),
  };
}
