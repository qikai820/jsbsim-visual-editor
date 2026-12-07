// Edit the HIL_SENSOR output and verify that saving patches only the aircraft XML.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { uiBrowser } from './support/ui-browser.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const model = process.env.IMU_ROTATION_MODEL || 'voliro_t';
assert.ok(['voliro_t', 'MorphQuad'].includes(model));
const modelRoot = process.env.IMU_ROTATION_MODEL_ROOT || path.resolve(root, '../jsbsim_realtime/data/aviation');
const work = await mkdtemp(path.join(tmpdir(), 'imu-rotation-ui-'));
let ui;
try {
  const manifest = path.join(work, 'Cargo.toml');
  await writeFile(manifest, [
    '[package]', 'name="imu-rotation-backend"', 'version="0.0.0"', 'edition="2021"',
    '[[bin]]', 'name="imu-rotation-backend"', 'path='+JSON.stringify(path.join(root, 'tests/support/model-sync-backend.rs')),
    '[dependencies]', 'serde_json="1"', 'serde={version="1",features=["derive"]}',
    'quick-xml={version="0.41",features=["serialize","overlapped-lists","escape-html"]}', '',
  ].join('\n'));
  const built = spawnSync('cargo', ['build', '--offline', '--quiet', '--manifest-path', manifest], { encoding: 'utf8', timeout: 45000 });
  assert.ifError(built.error);
  assert.equal(built.status, 0, built.stderr);

  function backend(command, args) {
    const result = spawnSync(path.join(work, 'target/debug/imu-rotation-backend'),
      { input: JSON.stringify({ command, args }), encoding: 'utf8', timeout: 10000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const value = JSON.parse(result.stdout);
    assert.ok(!value.error, value.error);
    return value;
  }

  const main = 'aircraft/'+model+'/'+model+'.xml';
  const sensor = 'aircraft/'+model+'/SensorImuPX4.xml';
  const modelXml = await readFile(path.join(modelRoot, main), 'utf8');
  const outputs = [...modelXml.matchAll(/<output\b[^>]*type="HIL_(?:SENSOR|GPS)"[^>]*>[\s\S]*?<\/output>/g)]
    .map(match => match[0]).join('\n');
  const rawMain = '<fdm_config name="' + model + '"><system file="SensorImuPX4"/>' + outputs + '</fdm_config>';
  const rawSensor = await readFile(path.join(modelRoot, sensor), 'utf8');
  assert.ok(!rawSensor.includes('sensor/imu/rotation'));
  const graph = backend('load_model', { model, documents: { [main]: rawMain, [sensor]: rawSensor } });
  const hil = graph.nodes.find(node => node.data.params.type === 'HIL_SENSOR');
  const gps = graph.nodes.find(node => node.data.params.type === 'HIL_GPS');
  assert.equal(hil.data.params.imu_rotation, model === 'voliro_t' ? '6' : '0');
  const source = [
    "import React from 'react'; import {createRoot} from 'react-dom/client'; import './src/App.css';",
    "import PropertyPanel from './src/components/PropertyPanel';",
    "import {useFlowStore} from './src/store/flowStore'; import {prepareModelXml} from './src/utils/modelXmlSync';",
    "const graph = " + JSON.stringify(graph) + ";",
    "useFlowStore.setState({...graph, selectedNodeId: " + JSON.stringify(hil.id) + "});",
    "window.__select = id => useFlowStore.getState().setSelectedNode(id);",
    "window.__project = () => ({...graph, nodes:useFlowStore.getState().nodes});",
    "window.__prepare = (before, after) => prepareModelXml(window.__project(),graph,graph.aircraft.name,{generateXml:async p=>p===graph?before:after});",
    "createRoot(document.getElementById('root')).render(<div className='right-sidebar' style={{width:430,height:'100vh'}}><PropertyPanel/></div>);",
  ].join('\n');

  // Verify both browser edits and the backend's serializable graph.
  ui = await uiBrowser(source, { port: 5196, width: 850, height: 850,
    setup: "localStorage.setItem('jsbsim-language', 'zh-CN');" });
  const field = "document.querySelector('.hil-imu-rotation')";
  const summary = field + ".querySelector('summary')";
  await ui.until(field);
  await ui.click(summary);
  await ui.until(field + ".querySelector('details').open");
  await ui.send('Input.insertText', { text: 'Pitch 90' });
  await ui.until(field + ".querySelector('.hil-imu-rotation-list').textContent.includes('24 · 俯仰 90°')");
  const pitch90 = "Array.from("+field+".querySelectorAll('button')).find(b=>b.textContent==='24 · 俯仰 90°')";
  await ui.ev(pitch90 + ".scrollIntoView({block:'nearest'})");
  await ui.click(pitch90);
  await ui.until(summary + ".textContent.includes('24 · 俯仰 90°')");
  const edited = await ui.ev('window.__project()');
  const before = backend('generate_xml', { data: graph }).xml;
  const after = backend('generate_xml', { data: edited }).xml;
  const changed = await ui.ev('window.__prepare('+JSON.stringify(before)+','+JSON.stringify(after)+')');
  assert.deepEqual(changed.filter(file => file.dirty).map(file => file.path), [main]);
  const savedMain = changed.find(file => file.path === main).content;
  const reopened = backend('load_model', { model, documents: { [main]: savedMain, [sensor]: rawSensor } });
  const mapped = reopened.nodes.find(node => node.data.params.type === 'HIL_SENSOR').data.params;
  assert.equal(mapped.imu_rotation, '24');
  assert.equal(mapped.hil_imu_accel_x, 'sensor/imu/accelX_body_mps2');
  assert.equal(mapped.hil_temperature, hil.data.params.hil_temperature);
  await ui.ev('window.__select('+JSON.stringify(gps.id)+')');
  await ui.until('!'+field);
  console.log('PASS: HIL_SENSOR IMU rotation search, save and reload; HIL_GPS unchanged');
} finally {
  await ui?.close();
  await rm(work, { recursive: true, force: true });
}
