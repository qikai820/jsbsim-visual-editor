import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { XMLParser } from 'fast-xml-parser';

const root = fileURLToPath(new URL('..', import.meta.url));
const work = await mkdtemp(join(tmpdir(), 'jsbsim-aero-canvas-'));
const model = new URL('../../jsbsim_realtime/data/aviation/aircraft/c172x/c172x.xml', import.meta.url);
const voliroDrag = new URL('../../jsbsim_realtime/data/aviation/aircraft/voliro_t/VoliroTBodyDrag.xml', import.meta.url);
const asArray = value => Array.isArray(value) ? value : value === undefined ? [] : [value];

// Reconstruct the property and LUT references from the same model as the preview.
function references(value) {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([tag, contents]) => {
    if (tag === 'property') return asArray(contents).map(name => ({ kind: 'property', name }));
    if (tag === 'table') return asArray(contents).map(table => {
      const variables = asArray(table.independentVar).map(variable => variable['#text'] ?? variable);
      return { kind: 'table', tableType: `${variables.length}D`, var1: variables[0], var2: variables[1], var3: variables[2] };
    });
    return asArray(contents).flatMap(references);
  });
}

try {
  const bundle = join(work, 'aero.cjs');
  await build({
    stdin: {
      resolveDir: root,
      loader: 'tsx',
      contents: `
        import { renderToStaticMarkup } from 'react-dom/server';
        import { ReactFlowProvider } from '@xyflow/react';
        import SignalBlockNode from './client/src/components/expression/SignalBlockNode';
        export { buildSignalGraph, graphToChannels } from './client/src/utils/signalGraph';
        export { serializeEditorLayout, parseEditorLayout, applyEditorLayout } from './client/src/utils/editorLayout';
        export * from './client/src/utils/aeroCanvas';
        export * from './client/src/utils/aeroAxisLayout';
        export { buildInlineFunctionDiagram } from './client/src/utils/inlineFunctionDiagram';
        export { portCenterFraction, estimateSignalEndpointSize } from './client/src/utils/diagramPortGeometry';
        export { canvasLayoutNeedsRepair } from './client/src/utils/canvasLayoutIntegrity';
        export { measureSignalLayout } from './client/src/utils/signalLayoutQuality';
        export const renderNode = node => renderToStaticMarkup(
          <ReactFlowProvider><SignalBlockNode {...node} isConnectable selected /></ReactFlowProvider>);
      `,
    },
    bundle: true, platform: 'node', format: 'cjs', outfile: bundle, jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'server-render-language',
      setup(bundler) {
        bundler.onResolve({ filter: /^\.\.\/i18n$/ }, () => ({ path: 'language', namespace: 'test' }));
        bundler.onLoad({ filter: /^language$/, namespace: 'test' }, () => ({
          contents: 'export const useLanguage = () => ({ isZh: true }); export const uiText = zh => zh;',
        }));
      },
    }],
  });
  const {
    buildSignalGraph, graphToChannels, groupAeroChannels, groupVoliroSharedFunctions, aeroAxisChannels, aeroCoefficientsToChannels,
    channelsToAeroCoefficients, editSharedAeroFunction, findAeroFunctionSource, replaceAeroAxisCoefficients, aeroAxisLayout,
    mergeAeroLayout, serializeEditorLayout, parseEditorLayout, applyEditorLayout, renderNode,
    layoutAeroAxis, savedAeroRoutesAreClear, buildInlineFunctionDiagram, portCenterFraction, estimateSignalEndpointSize,
    canvasLayoutNeedsRepair, measureSignalLayout,
  } = createRequire(import.meta.url)(bundle);
  const parser = new XMLParser({ ignoreAttributes: false });
  const { fdm_config: { aerodynamics } } = parser.parse(await readFile(model, 'utf8'));
  const makeCoefficient = (fn, axis) => ({
    axis, name: fn['@_name'], description: fn.description || '',
    expression: { kind: 'product', children: references(fn) },
  });
  const coefficients = [
    ...aerodynamics.axis.flatMap(axis => asArray(axis.function).map(fn => makeCoefficient(fn, axis['@_name']))),
    ...asArray(aerodynamics.function).map(fn => makeCoefficient(fn, '')),
  ];
  const channels = aeroCoefficientsToChannels(coefficients);
  assert.deepEqual(groupAeroChannels(channels).map(group => [group.axis, group.count]), [
    ['LIFT', 6], ['DRAG', 5], ['SIDE', 5], ['ROLL', 5], ['PITCH', 6], ['YAW', 5], ['', 3],
  ]);
  assert.deepEqual(groupVoliroSharedFunctions(channels, true), []);

  const { aerodynamics: bodyDrag } = parser.parse(await readFile(voliroDrag, 'utf8'));
  const voliroChannels = aeroCoefficientsToChannels([
    ...bodyDrag.function.map(fn => makeCoefficient(fn, '')),
    ...bodyDrag.axis.flatMap(axis => asArray(axis.function).map(fn => makeCoefficient(fn, axis['@_name']))),
  ]);
  const originalChannels = structuredClone(voliroChannels);
  const voliroGroups = groupVoliroSharedFunctions(voliroChannels, true);
  assert.deepEqual(voliroGroups.map(group => [group.label, group.count]), [
    ['本级', 14], ['机身', 11], ['横杆', 48], ['尾管', 30], ['电机', 52], ['起落架', 54],
  ]);
  assert.ok(voliroGroups[0].sections[0].functions.some(fn => fn.label === 'mz-nm'));
  assert.deepEqual(voliroGroups[1].sections.map(section => section.station), ['fuselage', 'gps_and_electronics']);
  assert.ok(voliroGroups[4].sections.some(section => section.station === 'tail_motor_lower'));
  const commonFunctions = voliroGroups.flatMap(group => group.sections.flatMap(section => section.functions));
  assert.equal(new Set(commonFunctions.map(fn => fn.index)).size, 209);
  for (const fn of commonFunctions) assert.equal(voliroChannels[0].items[fn.index].name, fn.name);
  assert.deepEqual(voliroChannels, originalChannels);
  const lift = aeroAxisChannels(channels, 'LIFT');
  const graph = buildSignalGraph(lift, [], { layout: false, inlineTables: true });
  const functions = graph.nodes.filter(node => node.data.kind === 'component');
  assert.equal(functions.length, 6);
  assert.ok(functions.every(node => node.data.chName === 'LIFT'));
  assert.equal(graph.nodes.filter(node => node.data.signalRole === 'source').length, 11);
  assert.deepEqual(graphToChannels(graph.nodes, graph.edges, lift), lift);
  assert.deepEqual(channelsToAeroCoefficients(channels, coefficients), coefficients);

  const measuredNodes = nodes => new Map(nodes.map(node => {
    const { data } = node;
    const diagram = data.kind === 'component'
      ? buildInlineFunctionDiagram(data.expression, data.diagramInputIndices ?? data.inputs.map((_, i) => i), true)
      : undefined;
    const { width, height } = diagram ?? estimateSignalEndpointSize(data.signalName);
    const handle = (id, x, y) => ({ id, x, y: y - 6, width: 12, height: 12 });
    return [node.id, {
      measured: { width, height },
      internals: { handleBounds: {
        source: diagram || data.signalRole === 'source' ? [handle('out', width - 6, height / 2)] : [],
        target: diagram ? diagram.portIds.map((id, i) => handle(id, -6,
          1 + (height - 2) * portCenterFraction(i, diagram.portIds.length))) :
          data.signalRole === 'sink' ? [handle('in', -6, height / 2)] : [],
      } },
    }];
  }));
  const layoutFor = graph => {
    const geometry = measuredNodes(graph.nodes);
    const getNode = id => geometry.get(id);
    const placed = layoutAeroAxis(graph.nodes, graph.edges, getNode);
    assert.ok(placed, 'Use the classified layout with actual inline-function dimensions');
    assert.equal(canvasLayoutNeedsRepair(placed.nodes,
      Object.fromEntries(placed.nodes.map(node => [node.id, node.position])), getNode), false);
    assert.ok(savedAeroRoutesAreClear(placed.nodes, placed.edges, getNode));
    const quality = measureSignalLayout(placed.edges);
    assert.equal(quality.overlaps, 0, 'Only branches of the same signal can share a track');
    return { placed, getNode };
  };
  const { placed: classified, getNode: geometryForLift } = layoutFor(graph);
  assert.equal(new Set(classified.nodes.filter(node => node.data.kind === 'component').map(node => node.position.x)).size, 1);
  const placedNodes = new Map(classified.nodes.map(node => [node.id, node]));
  for (const edge of classified.edges) {
    const node = placedNodes.get(edge.source);
    const alone = node.data.signalRole === 'source' && graph.edges.filter(other => other.source === edge.source).length === 1;
    if (alone || placedNodes.get(edge.target).data.signalRole === 'sink') {
      const points = edge.data.elkRoute.points;
      assert.equal(points.length, 2);
      assert.equal(points[0].y, points[1].y, 'Local terminals connect horizontally');
    }
  }
  const qbar = classified.edges.filter(edge => edge.data.signal === 'aero/qbar-area');
  assert.ok(qbar.length > 2);
  const tracks = qbar.flatMap(edge => {
    const points = edge.data.elkRoute.points;
    return points.length > 2 ? [points[1].x] : [];
  });
  assert.equal(new Set(tracks).size, 1, 'All qbar branches share the same vertical track');
  assert.deepEqual(graphToChannels(classified.nodes, classified.edges, lift), lift);
  const displaced = classified.nodes.map((node, i) => i ? node : { ...node, position: { ...node.position, y: node.position.y + 20 } });
  assert.ok(!savedAeroRoutesAreClear(displaced, classified.edges, geometryForLift));

  const dependency = buildSignalGraph([{ name: 'PITCH', items: [
    { name: 'coeff/a', type: 'function', expression: { kind: 'property', name: 'test/u' } },
    { name: 'coeff/b', type: 'function', expression: { kind: 'property', name: 'coeff/a' } },
  ] }], [], { layout: false, inlineTables: true });
  const { placed: dependencyLayout } = layoutFor(dependency);
  const feed = dependencyLayout.edges.find(edge => edge.data.signal === 'coeff/a');
  assert.ok(feed.data.elkRoute.points.length > 4, 'A coefficient-to-coefficient connection wraps around the column');
  assert.ok(feed.data.elkRoute.points[1].x > feed.data.elkRoute.points[0].x);

  const liftNode = functions.find(node => node.data.name.endsWith('/CLwbh'));
  const inputEdges = graph.edges.filter(edge => edge.target === liftNode.id);
  assert.equal(inputEdges.length, 4);
  assert.deepEqual(inputEdges.map(edge => edge.data.signal).sort(), [
    'aero/alpha-rad', 'aero/function/ground-effect-factor-lift', 'aero/qbar-area', 'aero/stall-hyst-norm',
  ]);
  const sharedSource = findAeroFunctionSource(channels, 'aero/function/ground-effect-factor-lift');
  assert.equal(sharedSource.axis, '');
  const [sharedChannel] = aeroAxisChannels(channels, '');
  const sharedFunction = sharedChannel.items[sharedSource.index];
  assert.equal(sharedFunction.name, 'aero/function/ground-effect-factor-lift');
  const single = [{ ...sharedChannel, items: [sharedFunction] }];
  const sharedGraph = buildSignalGraph(single, [], { layout: false });
  assert.deepEqual(sharedGraph.nodes.filter(node => node.data.kind === 'component').map(node => node.data.name), [sharedFunction.name]);
  assert.deepEqual(graphToChannels(sharedGraph.nodes, sharedGraph.edges, single), single);
  const updatedFunction = { ...sharedFunction, expression: { kind: 'value', value: 4 } };
  const updatedShared = editSharedAeroFunction(sharedChannel, sharedSource.index, updatedFunction);
  assert.deepEqual(updatedShared.items, sharedChannel.items.map((item, index) => index === sharedSource.index ? updatedFunction : item));
  const updatedCoefficients = replaceAeroAxisCoefficients(coefficients, '', updatedShared.items);
  assert.deepEqual(updatedCoefficients.filter(item => item.name !== sharedFunction.name),
    coefficients.filter(item => item.name !== sharedFunction.name));
  assert.deepEqual(editSharedAeroFunction(sharedChannel, sharedSource.index).items,
    sharedChannel.items.filter((_, index) => index !== sharedSource.index));
  assert.deepEqual(editSharedAeroFunction(sharedChannel, sharedChannel.items.length, updatedFunction).items,
    [...sharedChannel.items, updatedFunction]);
  const html = renderNode(liftNode);
  assert.match(html, /inline-function-block/);
  assert.match(html, /inline-function-table/);
  assert.match(html, /inline-function-caption[^>]*>CLwbh<\/span>/);
  assert.equal([...html.matchAll(/class="inline-function-wire"/g)].length, 6);
  assert.doesNotMatch(html, /stall-hyst-norm|qbar-area/);
  assert.match(renderNode(functions.find(node => node.data.name.endsWith('/CLalpha'))), />3D<\/text>/);

  const editedLift = lift[0].items.map((item, i) => i === 0 ? { ...item, name: item.name + '-edited' } : item);
  const changed = replaceAeroAxisCoefficients(coefficients, 'LIFT', editedLift);
  assert.equal(changed[0].name, editedLift[0].name);
  assert.equal(changed[0].description, coefficients[0].description);
  assert.deepEqual(changed.filter(item => item.axis !== 'LIFT'), coefficients.filter(item => item.axis !== 'LIFT'));
  const withoutLift = replaceAeroAxisCoefficients(changed, 'LIFT', []);
  assert.deepEqual(withoutLift, coefficients.filter(item => item.axis !== 'LIFT'));
  assert.deepEqual(aeroAxisChannels(aeroCoefficientsToChannels(withoutLift), 'LIFT'), [{ name: 'LIFT', items: [] }]);
  assert.deepEqual(replaceAeroAxisCoefficients(withoutLift, 'LIFT', editedLift).slice(-6).map(item => item.axis),
    Array(6).fill('LIFT'));
  const changedShared = replaceAeroAxisCoefficients(coefficients, '', channels.find(channel => channel.name === '').items.slice(1));
  assert.deepEqual(changedShared.filter(item => item.axis !== ''), coefficients.filter(item => item.axis !== ''));
  assert.deepEqual(changedShared.filter(item => item.axis === ''), coefficients.filter(item => item.axis === '').slice(1));

  const fullLayout = { 'c-0-0': { x: 30, y: 40 } };
  const liftLayout = { 'c-0-0': { x: 123.456, y: 60 }, __sizes: { 'c-0-0': { width: 200, height: 84 } } };
  const sharedLayout = { 'c-0-0': { x: 99, y: 21 } };
  const withLift = mergeAeroLayout(JSON.stringify(fullLayout), liftLayout, 'LIFT');
  const withShared = mergeAeroLayout(JSON.stringify(withLift), sharedLayout, '');
  const saved = mergeAeroLayout(JSON.stringify(withShared), { 'c-0-0': { x: 31, y: 40 } });
  assert.deepEqual(saved['c-0-0'], { x: 31, y: 40 });
  assert.deepEqual(aeroAxisLayout(saved, 'LIFT'), liftLayout);
  assert.deepEqual(aeroAxisLayout(saved, ''), sharedLayout);
  const project = { aircraft: { name: 'c172x' }, nodes: [{
    id: 'aero', type: 'component', position: { x: 50, y: 70 },
    data: { componentType: 'aero_coefficients', params: { coefficients: JSON.stringify(coefficients), layout: JSON.stringify(saved) } },
  }], edges: [] };
  const payload = parseEditorLayout(serializeEditorLayout(project, 'c172x'), 'c172x');
  const fresh = structuredClone(project);
  delete fresh.nodes[0].data.params.layout;
  const restored = JSON.parse(applyEditorLayout(fresh, payload).nodes[0].data.params.layout);
  assert.deepEqual(restored['c-0-0'], { x: 31, y: 40 });
  assert.deepEqual(aeroAxisLayout(restored, 'LIFT'), {
    ...liftLayout, 'c-0-0': { x: 123.46, y: 60 },
  });
  assert.deepEqual(aeroAxisLayout(restored, ''), sharedLayout);
  console.log('PASS: Voliro shared functions, classified aero layout, shared trunks, internal dependencies, inline LUTs and saved layouts.');
} finally {
  await rm(work, { recursive: true, force: true });
}
