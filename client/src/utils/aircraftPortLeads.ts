import type { Edge, Node } from '@xyflow/react';
import { signalObstacles, signalRouteIsClear } from './signalClearance';
import type { SignalRoute } from './signalLayout';

const epsilon = .05;
const laneSpacing = 6;
const commonLead = 8;
const joinSpacing = 4;

/** Fan distinct associations into the same input without a long shared tail.
 * Keep a short common lead at the real port and preserve the router's tracks
 * outside the terminal area. */
export function separateAircraftPortLeads(edges: Edge[], nodes: Node[], clearance: number) {
  const obstacles = signalObstacles(nodes);
  const inputs = new Map<string, { edge: Edge; route: SignalRoute }[]>();
  for (const edge of edges) {
    const route = edge.data?.elkRoute as SignalRoute | undefined;
    if (!route) continue;
    const key = JSON.stringify([edge.target, edge.targetHandle ?? '']);
    if (!inputs.has(key)) inputs.set(key, []);
    inputs.get(key)!.push({ edge, route });
  }
  for (const paths of inputs.values()) {
    if (paths.length < 2) continue;
    const turns = paths.flatMap(({ edge, route }) => {
      const { points } = route;
      const end = points[points.length - 1], turn = points[points.length - 2], before = points[points.length - 3];
      if ((edge.data?.bendpoints as unknown[] | undefined)?.length || !before || Math.abs(turn.y - end.y) >= epsilon ||
          Math.abs(before.x - turn.x) >= epsilon || end.x - turn.x < epsilon) return [];
      return [{ edge, route, end, turn, before, direction: Math.sign(before.y - turn.y) }];
    });
    if (!turns.length) continue;
    const lastJoinX = Math.max(turns[0].end.x - commonLead, ...turns.map(({ turn }) => turn.x));
    for (const direction of [-1, 1]) {
      const lanes = turns.filter(turn => turn.direction === direction).sort((a, b) => a.turn.x - b.turn.x);
      for (const [index, { edge, route, end, turn, before }] of lanes.entries()) {
        // Stagger the merge points in the same order as the incoming tracks.
        // A farther lane then joins before the shorter neighboring lane.
        const joinX = lastJoinX - (lanes.length - 1 - index) * joinSpacing;
        if (turn.x >= joinX - epsilon) continue;
        const distance = Math.min((index + 1) * laneSpacing, Math.abs(before.y - turn.y) - 1);
        if (distance < 2) continue;
        const y = end.y + direction * distance;
        const next = [...route.points.slice(0, -2), { x: turn.x, y }, { x: joinX, y }, { x: joinX, y: end.y }, end];
        if (signalRouteIsClear(next, edge, obstacles, clearance)) route.points = next;
      }
    }
  }
}
