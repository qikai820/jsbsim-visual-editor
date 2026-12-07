// Run from the editor checkout with Node and Cargo on PATH.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const work = await mkdtemp(join(tmpdir(), 'jsbsim-editor-layout-'));
try {
  const adapter = fileURLToPath(new URL('./support/model-sync-backend.rs', import.meta.url));
  const manifest = join(work, 'Cargo.toml');
  await writeFile(manifest, `[package]
name="editor-layout-fixture"
version="0.0.0"
edition="2021"
[[bin]]
name="editor-layout-fixture"
path=${JSON.stringify(adapter)}
[dependencies]
serde_json="1"
serde={version="1",features=["derive"]}
quick-xml={version="0.41",features=["serialize","overlapped-lists","escape-html"]}
`);
  const compiled = spawnSync('cargo', ['build', '--offline', '--quiet', '--manifest-path', manifest, '--target-dir', join(work, 'target')], { encoding: 'utf8' });
  assert.equal(compiled.status, 0, compiled.stderr || String(compiled.error));

  const model = 'MorphQuad';
  const modelDir = `aircraft/${model}`;
  const systemPath = `${modelDir}/GimbalVectoring.xml`;
  const mainPath = `${modelDir}/${model}.xml`;
  const library = resolve('../jsbsim_realtime/ROMFS/jsbsim');
  const documents = {};
  for (const directory of [modelDir, 'aircraft/MorphQuadNet', 'systems', 'engine']) {
    for (const entry of await readdir(join(library, directory), { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.xml')) {
        const path = `${directory}/${entry.name}`;
        documents[path] = await readFile(join(library, path), 'utf8');
      }
    }
  }
  const readGraph = (source, aircraft = model) => {
    const request = join(work, 'request.json');
    const response = join(work, 'response.json');
    writeFileSync(request, JSON.stringify({ command: 'load_model', args: { model: aircraft, documents: source } }));
    const input = openSync(request, 'r');
    const output = openSync(response, 'w');
    try {
      const result = spawnSync(join(work, 'target/debug/editor-layout-fixture'), {
        stdio: [input, output, 'pipe'], encoding: 'utf8', timeout: 10000,
      });
      assert.equal(result.status, 0, result.stderr || String(result.error));
    } finally {
      closeSync(input);
      closeSync(output);
    }
    const graph = JSON.parse(readFileSync(response, 'utf8'));
    assert.equal(graph.error, undefined);
    return graph;
  };
  const output = join(work, 'layout.cjs');
  await build({ entryPoints: ['client/src/utils/editorLayout.ts'], bundle: true, platform: 'node', outfile: output, logLevel: 'silent' });
  const { serializeEditorLayout, parseEditorLayout, applyEditorLayout } = createRequire(import.meta.url)(output);
  const project = readGraph(documents);
  const findSystem = graph => graph.nodes.find(node => node.data.params.referencePath === systemPath);
  const system = findSystem(project);
  assert.ok(system?.data.params.channels);

  const propertyModule = join(work, 'aircraftPropertyEdges.cjs');
  await build({ entryPoints: ['client/src/utils/aircraftPropertyEdges.ts'], bundle: true, platform: 'node', outfile: propertyModule, logLevel: 'silent' });
  const { aircraftPropertyEdges } = createRequire(import.meta.url)(propertyModule);
  const input = project.nodes.find(node => node.data.params.type === 'HIL_ACTUATOR_CONTROLS');
  const board = project.nodes.find(node => node.data.params.referencePath === `${modelDir}/BoardActuators.xml`);
  const renamed = [system, board, input].map((node, index) => ({
    ...node, id: String(index), data: { ...node.data, label: 'Renamed', params: { ...node.data.params, name: 'Renamed' } },
  }));
  const links = aircraftPropertyEdges(renamed);
  assert.deepEqual(links.map(edge => [edge.source, edge.target, edge.data.propertyPaths.length]), [['1', '0', 8], ['2', '1', 12]]);
  assert.ok(links[0].data.propertyPaths.includes('fcs/gimbal-inner-rad[3]'));
  assert.ok(links[1].data.propertyPaths.includes('fcs/hil-control[0]'));
  const remapped = { ...renamed[2], data: { ...renamed[2].data, params: { ...renamed[2].data.params, properties: 'fcs/other' } } };
  assert.deepEqual(aircraftPropertyEdges([renamed[0], renamed[1], remapped]), links.slice(0, 1));
  const disabled = { ...renamed[1], data: { ...renamed[1].data, params: { ...renamed[1].data.params, disabled: true } } };
  assert.deepEqual(aircraftPropertyEdges([renamed[0], disabled, renamed[2]]), []);

  const net = readGraph(documents, 'MorphQuadNet');
  const netLinks = aircraftPropertyEdges(net.nodes, net.edges);
  const moduleId = filename => net.nodes.find(node => node.data.params.referencePath === `aircraft/MorphQuadNet/${filename}.xml`).id;
  const udpInput = net.nodes.find(node => node.data.params.type === 'HIL_ACTUATOR_CONTROLS');
  for (const [source, target, count] of [
    [udpInput.id, moduleId('BoardActuators'), 12],
    [moduleId('BoardActuators'), moduleId('GimbalVectoring'), 8],
  ]) {
    assert.equal(netLinks.find(edge => edge.source === source && edge.target === target)?.data.propertyPaths.length, count);
  }
  for (const [source, targetType, targetHandle, signal] of [
    ['SensorImuPX4', 'HIL_SENSOR', 'imu', 'sensor/imu/accelX_mps2'],
    ['SensorImuPX4', 'HIL_SENSOR', 'mag', 'sensor/imu/magX_nT'],
    ['SensorBaroPX4', 'HIL_SENSOR', 'barometer', 'sensor/baro/presStatic_Pa'],
    ['SensorGps', 'HIL_GPS', 'gps', 'sensor/gps/lat_rad'],
  ]) {
    const target = net.nodes.find(node => node.data.componentType === 'output' && node.data.params.type === targetType);
    const link = netLinks.find(edge => edge.source === moduleId(source) && edge.target === target.id && edge.targetHandle === targetHandle);
    assert.ok(link?.data.propertyPaths.includes(signal), `${source} → ${targetType}.${targetHandle} carries ${signal}`);
    assert.deepEqual(aircraftPropertyEdges(net.nodes, [...net.edges, link]), netLinks.filter(edge => edge.id !== link.id));
  }

  const moduleLayout = {
    'c-0-0': { x: 360.12, y: 510.99 },
    __bendpoints: { 'e-1': [{ x: 22.12, y: 44.99 }] },
    __sizes: { 'c-0-0': { width: 210.25, height: 90.48 } },
    __routes: { 'e-1': 86.13 },
    __elkRoutes: { 'e-2': { points: [{ x: 32.12, y: 33.98 }], junctions: [{ x: 40.23, y: 70.02 }] } },
  };
  system.position = { x: 9000.123456, y: -234.987654 };
  system.data.params.layout = JSON.stringify({
    'c-0-0': { x: 360.123456, y: 510.987654 },
    __bendpoints: { 'e-1': [{ x: 22.123456, y: 44.987654 }] },
    __sizes: { 'c-0-0': { width: 210.25129, height: 90.47812 } },
    __routes: { 'e-1': 86.127456 },
    __elkRoutes: { 'e-2': { points: [{ x: 32.119, y: 33.982 }], junctions: [{ x: 40.234, y: 70.016 }] } },
  });
  const edge = project.edges.find(edge => edge.sourceHandle === 'thrust');
  assert.ok(edge);
  edge.data = { bendpoints: [{ x: 530.123456, y: 225.987654 }] };
  const raw = serializeEditorLayout(project, model);
  const layout = parseEditorLayout(raw, model);
  assert.ok(!raw.trim().includes('\n'), 'Transport JSON is compact');
  system.position.x = 9000.124;
  assert.equal(serializeEditorLayout(project, model), raw, 'Movements below the stored precision do not trigger a write');
  assert.deepEqual(parseEditorLayout(JSON.stringify(layout, null, 2), model), layout, 'Existing pretty JSON remains compatible');
  assert.throws(() => parseEditorLayout(raw, 'AnotherModel'), /机型/);
  assert.throws(() => parseEditorLayout(JSON.stringify({ ...layout, nodes: [...layout.nodes, layout.nodes[0]] }), model), /节点/);
  assert.ok(!raw.includes('<fdm_config'), 'The sidecar carries no XML');

  const rebuilt = readGraph({ ...documents, [mainPath]: documents[mainPath].replace(/\s*<system\b/, '\n  <system name="Added"/>\n  <system') });
  assert.notEqual(findSystem(rebuilt).id, system.id);
  const restored = applyEditorLayout(rebuilt, layout);
  const restoredSystem = findSystem(restored);
  assert.deepEqual(restoredSystem.position, { x: 9000.12, y: -234.99 });
  assert.deepEqual(JSON.parse(restoredSystem.data.params.layout), moduleLayout);
  assert.deepEqual(restored.edges.find(candidate => candidate.sourceHandle === 'thrust').data.bendpoints, [{ x: 530.12, y: 225.99 }]);
  assert.equal(restored.nodes.find(node => node.data.params.name === 'Added').data.params.layout, undefined);
  assert.equal(rebuilt.xmlFiles.find(file => file.path === systemPath).currentXml, documents[systemPath]);

  const changedSystem = documents[systemPath].replace('</system>', '<channel name="Added Channel"><pure_gain name="test/gain"><input>fcs/input</input><gain>1</gain></pure_gain></channel></system>');
  const incompatible = readGraph({ ...documents, [systemPath]: changedSystem });
  const reflow = findSystem(applyEditorLayout(incompatible, layout));
  assert.deepEqual(reflow.position, restoredSystem.position);
  assert.equal(reflow.data.params.layout, undefined, 'Changed internal graph cannot reuse sequential block IDs');
  const compactBytes = Buffer.byteLength(raw);
  const prettyBytes = Buffer.byteLength(JSON.stringify(layout, null, 2) + '\n');
  console.log(`PASS: MorphQuad layout round-trip and two-decimal precision, ${prettyBytes} → ${compactBytes} bytes with compact JSON`);
  console.log('PASS: MorphQuad and MorphQuadNet property-based HIL links, renamed cards, mapping edits and a disabled module');
} finally {
  await rm(work, { recursive: true, force: true });
}
