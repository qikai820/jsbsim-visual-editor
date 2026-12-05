import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../client/src/utils/signalLayoutQuality.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const { measureSignalLayout, preferSignalLayout } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
);
const wire = (sourceHandle, points) => ({
  source: 'module', sourceHandle,
  data: { elkRoute: { points: points.map(([x, y]) => ({ x, y })), junctions: [] } },
});
const trunk = wire('a', [[0, 0], [4, 0], [10, 0]]);
const branch = wire('a', [[0, 0], [8, 0], [8, 4]]);
const crossing = wire('b', [[6, -5], [6, 5]]);
const score = measureSignalLayout([trunk, branch, crossing]);
assert.deepEqual(score, { blocked: 0, overlaps: 0, crossings: 1, bends: 1, length: 32 });
assert.equal(measureSignalLayout([trunk, branch]).crossings, 0);
assert.equal(measureSignalLayout([trunk, branch, wire('c', [[2, 0], [7, 0]])]).overlaps, 1);
assert.equal(measureSignalLayout([trunk, { ...crossing, hidden: true }]).length, 10);
assert.equal(measureSignalLayout([{ data: {} }, { ...branch, data: { ...branch.data, routingBlocked: true } }]).blocked, 2);
assert.ok(preferSignalLayout({ ...score, bends: 0 }, score, score));
assert.ok(preferSignalLayout({ ...score, length: 30 }, score, score));
assert.ok(!preferSignalLayout({ ...score, crossings: 0, bends: 2 }, score, score));
assert.ok(!preferSignalLayout({ ...score, length: 10, blocked: 1 }, score, score));
assert.ok(!preferSignalLayout(score, score, score));
console.log('PASS: layout quality counts physical intersections, logical wire lengths, and protects all baseline metrics.');
