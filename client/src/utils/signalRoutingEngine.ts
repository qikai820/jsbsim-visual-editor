import type { Edge, InternalNode, Node } from '@xyflow/react';
import { SIGNAL_NODE_CLEARANCE, signalObstacles, signalRouteIsClear } from './signalClearance';
import { separateAircraftPortLeads } from './aircraftPortLeads';
import { separateSignalTracks } from './separateSignalTracks';
import { findSignalJunctions, mergeSignalBranches } from './mergeSignalBranches';
import { findSmoothSignalSteps } from './signalStepTransition';
import type { SignalRoute } from './signalLayout';
import { AvoidLib } from '../../../node_modules/libavoid-js/dist/index.js';

let library: Promise<any> | undefined;
function loadRouter(wasmUrl: string) {
  return library ??= (async () => {
    await AvoidLib.load(wasmUrl);
    return AvoidLib.getInstance();
  })().catch(error => { library = undefined; throw error; });
}

type Point = { x: number; y: number };

/** Keep each marker on the last wire through the split, above the shared stroke. */
function addJunctions(edges: Edge[]) {
  const groups = new Map<string, SignalRoute[]>();
  for (const e of edges) {
    const route = e.data?.elkRoute as SignalRoute | undefined;
    if (!route) continue;
    const key = JSON.stringify([e.source, e.sourceHandle ?? '']);
    groups.set(key, [...(groups.get(key) || []), route]);
  }
  const onRoute = new Map<SignalRoute, Point[]>();
  const markers: { point: Point; route: SignalRoute }[] = [];
  for (const routes of groups.values()) {
    if (routes.length < 2) continue;
    for (const { point, routes: through } of findSignalJunctions(routes.map(route => route.points))) {
      for (const index of through) {
        const route = routes[index];
        const points = onRoute.get(route);
        if (points) points.push(point);
        else onRoute.set(route, [point]);
      }
      markers.push({ point, route: routes[through[through.length - 1]] });
    }
  }
  for (const marker of markers) {
    let radius = 2.3;
    for (const other of markers) {
      if (other === marker) continue;
      const spacing = Math.hypot(marker.point.x - other.point.x, marker.point.y - other.point.y);
      radius = Math.min(radius, Math.max(.8, spacing * .4));
    }
    marker.route.junctions.push({ ...marker.point, radius });
  }
  return onRoute;
}

/** Route without moving any node. libavoid separates parallel paths globally;
 * shared output pins remain non-exclusive so a signal can branch naturally. */
export async function computeSignalRoutes(
  nodes: Node[], edges: Edge[], getInternalNode: (id: string) => InternalNode | undefined, wasmUrl: string, aircraft = false,
): Promise<Edge[]> {
  const a = await loadRouter(wasmUrl);
  const clearance = aircraft ? 6 : SIGNAL_NODE_CLEARANCE;
  const router = new a.Router(2); // Avoid::OrthogonalRouting bit flag
  const temporaries: any[] = [];
  const keep = <T,>(object: T): T => { temporaries.push(object); return object; };
  try {
    for (const [name, value] of Object.entries({ segmentPenalty: 30, crossingPenalty: 100,
      fixedSharedPathPenalty: 10000, shapeBufferDistance: clearance, idealNudgingDistance: aircraft ? 8 : 12 })) {
      router.setRoutingParameter(a.RoutingParameter[name], value);
    }
    router.setRoutingOption(a.RoutingOption.nudgeOrthogonalSegmentsConnectedToShapes, false);
    router.setRoutingOption(a.RoutingOption.nudgeOrthogonalTouchingColinearSegments, true);
    // Different pins on the same block must also get separate tracks.
    router.setRoutingOption(a.RoutingOption.nudgeSharedPathsWithCommonEndPoint, true);
    router.setRoutingOption(a.RoutingOption.penaliseOrthogonalSharedPathsAtConnEnds, true);
    const ends = new Map<string, any>();
    const anchors = new Map<string, Point>();
    const obstacles = signalObstacles(nodes);
    const endpointId = (e: Edge, side: 'source' | 'target') => JSON.stringify([e[side], side, e[`${side}Handle`] ?? '']);
    for (const n of nodes) {
      if (n.hidden) continue;
      const internal = getInternalNode(n.id);
      const width = internal?.measured.width ?? n.measured?.width ?? 64;
      const height = internal?.measured.height ?? n.measured?.height ?? 48;
      const ports = new Map<string, { x: number; y: number; side: 'source' | 'target' }>();
      for (const e of edges) for (const side of ['source', 'target'] as const) {
        if (e[side] !== n.id || e.hidden) continue;
        const handleId = e[`${side}Handle`];
        const handle = internal?.internals.handleBounds?.[side]?.find(h => handleId ? h.id === handleId : true);
        if (!handle) continue;
        ports.set(endpointId(e, side), { side,
          x: handle.x + (side === 'source' ? handle.width : 0), y: handle.y + handle.height / 2 });
      }
      const left = Math.min(0, ...[...ports.values()].map(p => p.x));
      const right = Math.max(width, ...[...ports.values()].map(p => p.x));
      const p = keep(new a.Point(n.position.x + left, n.position.y));
      const q = keep(new a.Point(n.position.x + right, n.position.y + height));
      const rect = keep(new a.Rectangle(p, q));
      const shape = new a.ShapeRef(router, rect);
      let pinId = 1;
      for (const [key, port] of ports) {
        const pin = new a.ShapeConnectionPin(shape, pinId,
          Math.max(0, Math.min(1, (port.x - left) / (right - left))), port.y / height,
          true, 0, port.side === 'source' ? 8 : 4);
        pin.setExclusive(false);
        ends.set(key, keep(new a.ConnEnd(shape, pinId++)));
        anchors.set(key, { x: n.position.x + port.x, y: n.position.y + port.y });
      }
    }
    const connections = new Map<string, any>();
    const fixed = new Map<string, Point[]>();
    for (const e of edges) {
      const source = endpointId(e, 'source'), target = endpointId(e, 'target');
      const src = ends.get(source), dst = ends.get(target);
      if (!src || !dst || e.hidden) continue;
      const conn = new a.ConnRef(router, src, dst); // owned by router
      const bps = e.data?.bendpoints as Point[] | undefined;
      if (bps?.length) {
        // A complete, clear manual polyline is already the intended route.
        // Keep its geometry during reload and let the other wires route around it.
        const points = [anchors.get(source)!, ...bps, anchors.get(target)!];
        if (signalRouteIsClear(points, e, obstacles, clearance)) fixed.set(e.id, points);
        const checkpoints = keep(new a.CheckpointVector());
        for (const p of bps) checkpoints.push_back(keep(new a.Checkpoint(keep(new a.Point(p.x, p.y)))));
        conn.setRoutingCheckpoints(checkpoints);
      }
      connections.set(e.id, conn);
    }
    router.processTransaction();
    const result = edges.map(e => {
      const conn = connections.get(e.id);
      if (!conn) return e;
      // displayRoute()/at() return references owned by the connector. Deleting
      // these borrowed objects corrupts libavoid's heap on the next route.
      const line = conn.displayRoute();
      const points: Point[] = [];
      for (let i = 0; i < line.size(); i++) {
        const p = line.at(i);
        points.push({ x: p.x, y: p.y });
      }
      const path = fixed.get(e.id) ?? points;
      if (path.length < 2) throw new Error(`No route for ${e.id}`);
      return { ...e, type: 'signal', data: { ...e.data, srcOffset: 0, tgtOffset: 0,
        elkRoute: { points: path, junctions: [] } satisfies SignalRoute } };
    });
    const routed = result.filter(edge => connections.has(edge.id));
    separateSignalTracks(routed, nodes, fixed, clearance);
    if (aircraft) separateAircraftPortLeads(routed, nodes, clearance);
    else mergeSignalBranches(routed, nodes, fixed);
    const junctions = aircraft ? undefined : addJunctions(routed);
    for (const edge of result) {
      const route = edge.data?.elkRoute as SignalRoute | undefined;
      const routingBlocked = !edge.hidden && (!route || !signalRouteIsClear(route.points, edge, obstacles, clearance));
      edge.data = { ...edge.data, routingBlocked };
      const bendpoints = edge.data.bendpoints as Point[] | undefined;
      if (junctions && route && connections.has(edge.id) && !routingBlocked && !bendpoints?.length) {
        const steps = findSmoothSignalSteps(route.points, junctions.get(route) ?? [], obstacles);
        if (steps.length) route.smoothSteps = steps;
      }
    }
    return result;
  } finally {
    router.delete();
    for (const object of temporaries.reverse()) object.delete();
  }
}
