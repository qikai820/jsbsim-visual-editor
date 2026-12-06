import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
      export { findSmoothSignalSteps, smoothSignalPath } from './client/src/utils/signalStepTransition';
      export { signalRouteIsClear, signalObstacles } from './client/src/utils/signalClearance';
      export { createSignalSegmentDrag, canEditSignalRoute } from './client/src/utils/signalSegmentDrag';
      export { alignSignalPorts } from './client/src/utils/alignSignalPorts';
      export { computeSignalRoutes } from './client/src/utils/signalRoutingEngine';
      export { findSignalJunctions, mergeSignalBranches } from './client/src/utils/mergeSignalBranches';
    `,
  },
  bundle: true, platform: 'node', format: 'esm', write: false,
  plugins: [{
    name: 'node-libavoid',
    setup(bundler) {
      bundler.onResolve({ filter: /libavoid-js\/dist\/index\.js$/ }, () => ({
        path: new URL('../node_modules/libavoid-js/dist/index-node.mjs', import.meta.url).href,
        external: true,
      }));
    },
  }],
});
const { findSmoothSignalSteps, smoothSignalPath, signalRouteIsClear, signalObstacles, alignSignalPorts, computeSignalRoutes,
  findSignalJunctions, mergeSignalBranches, createSignalSegmentDrag, canEditSignalRoute } =
  await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

// C172X pitch canvas: alpha-rad rises 6.25 units between two horizontal runs.
const step = [{ x: 156, y: 558.75 }, { x: 170, y: 558.75 }, { x: 170, y: 552.5 }, { x: 236, y: 552.5 }];
const steps = findSmoothSignalSteps(step, [], []);
assert.deepEqual(steps, [1]);
assert.equal(smoothSignalPath(step, steps), 'M 156 558.75 L 163 558.75 C 170 558.75 170 552.5 188 552.5 L 236 552.5');

const turned = step.map(({ x, y }) => ({ x: y, y: -x }));
assert.deepEqual(findSmoothSignalSteps(turned, [], []), [1], 'Also smooth a short offset between vertical runs');
const tall = step.map((point, index) => index < 2 ? point : { ...point, y: point.y - 10 });
assert.deepEqual(findSmoothSignalSteps(tall, [], []), [], 'Larger routing turns stay orthogonal');
const reversal = [...step.slice(0, 3), { x: 145, y: 552.5 }];
assert.deepEqual(findSmoothSignalSteps(reversal, [], []), [], 'A reversal is not a short step');

const obstacle = { id: 'nearby', x: 145, y: 531, width: 5, height: 14 };
assert.deepEqual(findSmoothSignalSteps(step, [], [obstacle]), [1]);
// Bring the keepout into the curve's rectangle while leaving the wire clear.
obstacle.width = 12;
assert.ok(signalRouteIsClear(step, { source: 'a', target: 'b' }, [obstacle]));
assert.deepEqual(findSmoothSignalSteps(step, [], [obstacle]), [], 'A curve cannot cut through a node keepout');

const junction = { x: 194, y: 552.5 };
const branch = [...step.slice(0, 3), junction, { x: 194, y: 480 }];
assert.deepEqual(findSmoothSignalSteps(step, [junction], []), [], 'Preserve the main trunk near a branch');
assert.deepEqual(findSmoothSignalSteps(branch, [junction], []), [], 'The branch uses the same trunk geometry');

const terminal = (id, position, side, handleId, width, height, portY) => {
  const outgoing = side === 'source';
  return {
    id, position, measured: { width, height }, data: {},
    internals: { positionAbsolute: position, handleBounds: { [side]: [{
      id: handleId, position: outgoing ? 'right' : 'left', x: outgoing ? width - 6 : -6, y: portY - 6, width: 12, height: 12,
    }] } },
  };
};
const source = terminal('alpha', { x: 24, y: 540.75 }, 'source', 'out', 126, 36, 18);
const target = terminal('pitch', { x: 242, y: 500 }, 'target', 'in-2', 144, 90, 52.5);
const other = terminal('other', { x: 242, y: 670 }, 'target', 'in-0', 144, 90, 32);
const geometry = new Map([source, target, other].map(node => [node.id, node]));
const getInternalNode = id => geometry.get(id);
const edge = { id: 'alpha-pitch', source: 'alpha', sourceHandle: 'out', target: 'pitch', targetHandle: 'in-2', type: 'signal' };
const otherEdge = { ...edge, id: 'alpha-other', target: 'other', targetHandle: 'in-0' };
const move = (id, x, y, dragging = true) => ({ type: 'position', id, position: { x, y }, dragging });
const drop = move('alpha', 25.5, 537, false);
const aligned = move('alpha', 25.5, 534.5, false);

assert.deepEqual(alignSignalPorts([drop], [edge, otherEdge], getInternalNode, 1), [aligned], 'Drag ends at the input port height between grid rows');
assert.deepEqual(alignSignalPorts([move('pitch', 242, 503)], [edge], getInternalNode, 1), [move('pitch', 242, 506.25)], 'Dragging the receiving block aligns its connected input');
const group = [move('alpha', 25.5, 537), move('other', 242, 666.25)];
assert.deepEqual(alignSignalPorts(group, [edge, otherEdge], getInternalNode, 1),
  [move('alpha', 25.5, 534.5), move('other', 242, 663.75)], 'Apply the same offset to the whole dragged group');
assert.deepEqual(alignSignalPorts([drop], [edge], getInternalNode, 4), [drop], 'Do not jump more than eight screen pixels');
assert.deepEqual(alignSignalPorts([drop], [{ ...edge, data: { bendpoints: [{ x: 175, y: 560 }] } }], getInternalNode, 1),
  [drop], 'Manual routing does not attract module positions');

const wasm = fileURLToPath(new URL('../node_modules/libavoid-js/dist/libavoid.wasm', import.meta.url));
const nodes = [{ ...source, position: aligned.position }, target, other];
const fanout = await computeSignalRoutes(nodes, [edge, otherEdge], getInternalNode, wasm);
const [straight] = fanout;
assert.deepEqual(straight.data.elkRoute.points, [{ x: 157.5, y: 552.5 }, { x: 236, y: 552.5 }],
  'The router produces one horizontal segment even when the signal branches');
assert.equal(fanout.flatMap(e => e.data.elkRoute.junctions).length, 1, 'Draw one marker for the shared split');
const upper = terminal('upper', { x: 242, y: 415 }, 'target', 'in-0', 144, 90, 32);
geometry.set(upper.id, upper);
const pinnedBranches = [edge, {
  ...otherEdge, data: { bendpoints: [{ x: 185, y: 552.5 }, { x: 185, y: 702 }] },
}, {
  ...otherEdge, id: 'alpha-upper', target: 'upper', data: { bendpoints: [{ x: 188, y: 552.5 }, { x: 188, y: 447 }] },
}];
const pinned = await computeSignalRoutes([...nodes, upper], pinnedBranches, getInternalNode, wasm);
const markers = pinned.flatMap(e => e.data.elkRoute.junctions);
assert.equal(markers.length, 2, 'Two real splits with manual bends each retain their dot');
assert.ok(markers[0].radius + markers[1].radius < Math.abs(markers[0].x - markers[1].x),
  'The two close markers stay visually separate');
const blocker = { id: 'blocker', position: { x: 187, y: 535 }, measured: { width: 20, height: 32 }, data: {} };
const [detour] = await computeSignalRoutes([...nodes, blocker], [edge], getInternalNode, wasm);
assert.ok(detour.data.elkRoute.points.length > 2 && !detour.data.routingBlocked, 'An obstacle still requires a detour');

const line = (...coords) => coords.map(([x, y]) => ({ x, y }));
const closePaths = [
  line([0, 0], [40, 0], [40, -30], [90, -30]),
  line([0, 0], [46, 0], [46, 35], [95, 35]),
  line([0, 0], [190, 0]),
];
const branchNodes = [
  ['alpha', -70, -18], ['close-target-0', 96, -48], ['close-target-1', 101, 17], ['close-target-2', 196, -18],
].map(([id, x, y]) => ({ id, position: { x, y }, measured: { width: 64, height: 36 } }));
const closeBranches = closePaths.map((points, i) => ({
  ...edge, id: 'close-' + i, target: 'close-target-' + i, data: { elkRoute: { points, junctions: [] } },
}));
assert.equal(findSignalJunctions(closePaths).length, 2, 'Identify the two neighboring splits');
const locked = structuredClone(closeBranches);
for (const [i, branchEdge] of locked.slice(0, 2).entries()) branchEdge.data.bendpoints = closePaths[i].slice(1, 3);
const paths = edges => edges.map(e => e.data.elkRoute.points);
mergeSignalBranches(locked, branchNodes);
assert.deepEqual(paths(locked), closePaths, 'A hand-placed branch retains its checkpoints');
mergeSignalBranches(closeBranches, branchNodes);
const joined = paths(closeBranches);
assert.equal(findSignalJunctions(joined).length, 1, 'Neighboring splits on the trunk share one junction');
assert.deepEqual(joined.map(points => [points[0], points.at(-1)]), closePaths.map(points => [points[0], points.at(-1)]));
assert.deepEqual(findSignalJunctions([line([0, 0], [20, 0], [40, 0]), line([20, -30], [20, 30])]), [],
  'A crossing with no shared wire has no connection dot');

// Move a section of the shared alpha-rad trunk. A shorter branch joins the
// segment partway through, and must stay attached throughout the edit.
const realTrunk = pinned[1].data.elkRoute.points;
const fork = terminal('fork', { x: 330, y: 600 }, 'target', 'in-0', 80, 40, 20);
geometry.set(fork.id, fork);
const downstream = {
  ...otherEdge, id: 'alpha-fork', target: fork.id,
  data: { elkRoute: { points: line([157.5, 552.5], [185, 552.5], [185, 620], [324, 620]), junctions: [] } },
};
const dragEdges = [...pinned, downstream];
const drag = createSignalSegmentDrag(pinned[1], realTrunk, 1, dragEdges, []);
assert.equal(drag.axis, 'x');
const moved = drag.move(10);
assert.deepEqual(moved.get(otherEdge.id).points, line([157.5, 552.5], [195, 552.5], [195, 702], [236, 702]));
assert.deepEqual(moved.get(downstream.id).points, line([157.5, 552.5], [195, 552.5], [195, 620], [324, 620]));
assert.equal(drag.move(80), undefined, 'Pulling past the target cannot fold the line back');
const savedDrag = [pinned[1], downstream].map(edge => ({
  ...edge, data: { bendpoints: moved.get(edge.id).points.slice(1, -1) },
}));
const restoredDrag = await computeSignalRoutes([...nodes, upper, fork], savedDrag, getInternalNode, wasm);
assert.deepEqual(paths(restoredDrag), savedDrag.map(edge => moved.get(edge.id).points),
  'Reloading saved waypoints preserves the moved trunk and split');

const movingWire = { id: 'drag', type: 'signal', source: 'a', target: 'b' };
const movingPath = line([0, 0], [40, 0], [40, 120], [180, 120]);
const routedWire = (id, source, points) => ({
  id, source, target: id, type: 'signal', sourceHandle: 'out', data: { elkRoute: { points, junctions: [] } },
});
const foreign = [
  routedWire('foreign-a', 'u', line([65, 20], [160, 20])),
  routedWire('foreign-b', 'u', line([65, 80], [160, 80])),
];
const acrossForeign = createSignalSegmentDrag(movingWire, movingPath, 1, foreign, []);
assert.ok(acrossForeign.move(15));
assert.equal(acrossForeign.move(40), undefined, 'The edited wire cannot cross two branches of another signal');
assert.ok(createSignalSegmentDrag(movingWire, movingPath, 1, [foreign[0]], []).move(40),
  'A single normal crossing remains available');
assert.equal(createSignalSegmentDrag(movingWire, movingPath, 1, [], [
  { id: 'blocker', x: 80, y: 35, width: 20, height: 40 },
]).move(50), undefined, 'A dragged route cannot pass through a module');
assert.equal(canEditSignalRoute(movingWire, movingPath,
  line([0, 0], [80, 0], [80, 80], [30, 80], [30, 0], [180, 0]), [], []), false,
  'Dragging a bend cannot create a loop or retrace itself');

// Main aircraft view. Three distinct associations enter a fuselage port.
const body = terminal('body', { x: 280, y: 220 }, 'target', 'structure', 218, 106, 88);
const mainSources = [
  terminal('gearTop', { x: 530, y: 135 }, 'source', 'ground', 192, 82, 22),
  terminal('gearBottom', { x: 260, y: 386 }, 'source', 'ground', 192, 82, 22),
  terminal('gearFar', { x: 800, y: 386 }, 'source', 'ground', 192, 82, 22),
];
const unrelated = { id: 'unrelated', position: { x: 505, y: 228 }, measured: { width: 192, height: 76 }, data: {} };
const mainNodes = [body, ...mainSources, unrelated];
const mainGeometry = new Map(mainNodes.map(node => [node.id, node]));
const associations = mainSources.map(node => ({
  id: 'edge-' + node.id, source: node.id, sourceHandle: 'ground', target: body.id, targetHandle: 'structure',
}));
const oldPositions = structuredClone(mainNodes.map(node => node.position));
const routedAssociations = await computeSignalRoutes(mainNodes, associations, id => mainGeometry.get(id), wasm, true);
assert.deepEqual(mainNodes.map(node => node.position), oldPositions);
const mainObstacles = signalObstacles(mainNodes);
const pathsToBody = paths(routedAssociations);
for (const [i, route] of pathsToBody.entries()) {
  assert.ok(!routedAssociations[i].data.routingBlocked && signalRouteIsClear(route, associations[i], mainObstacles, 0),
    'Automatic aircraft wires avoid every card');
  assert.deepEqual(route.at(-1), { x: 274, y: 308 });
}
const sharedTails = pathsToBody.map(points => points.at(-2).x);
assert.ok(new Set(sharedTails).size > 1, 'Separate the approaches until the terminal lead');
assert.ok(Math.max(...sharedTails) - Math.min(...sharedTails) <= 12, 'Shared tails are confined to the port');
assert.ok(routedAssociations.every(edge => !edge.data.elkRoute.junctions.length),
  'Aircraft associations keep separate meaning at the shared port');

console.log('PASS: straight routing, short offsets, node clearance, and shared trunk dragging, crossing checks, saved waypoints, and main-canvas approaches.');
