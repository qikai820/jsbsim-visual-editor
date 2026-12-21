import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { uiBrowser } from './support/ui-browser.mjs';

const work = await mkdtemp('/tmp/propulsion-battery-ui-');
const model = 'battery_demo';
const mainPath = `aircraft/${model}/${model}.xml`;
const propulsionPath = `aircraft/${model}/Propulsion.xml`;
const presetPath = 'engine/batteries/GEA22004S20X6.xml';
const engine = name => `<engine name="${name}" file="Motor"><thruster file="Propeller">
  <location unit="M"><x>0</x><y>0</y><z>0</z></location>
  <orient unit="DEG"><roll>0</roll><pitch>90</pitch><yaw>0</yaw></orient></thruster></engine>`;
let ui, server;

try {
  const originals = {
    [mainPath]: `<fdm_config name="${model}" version="2.0">
  <metrics/><mass_balance><emptywt unit="LBS">5</emptywt><ixx>1</ixx><iyy>1</iyy><izz>1</izz></mass_balance><ground_reactions/>
  <propulsion file="Propulsion"/>
  <aerodynamics/>
</fdm_config>`,
    [propulsionPath]: `<propulsion>
  <!-- separate propulsion file -->
  ${engine('Front')}
  ${engine('Rear')}
</propulsion>`,
    'engine/Motor.xml': `<brushless_dc_motor name="Test motor">
  <velocityconstant>960</velocityconstant><coilresistance>0.117</coilresistance>
  <noloadcurrent>0.45</noloadcurrent><maxvolts>14.63</maxvolts>
</brushless_dc_motor>`,
    'engine/Propeller.xml': `<propeller name="Test propeller">
  <ixx unit="SLUG*FT2">0.001</ixx><diameter unit="IN">12</diameter>
  <table name="C_THRUST" type="internal"><tableData>0 0.10\n1 0.02</tableData></table>
  <table name="C_POWER" type="internal"><tableData>0 0.06\n1 0.01</tableData></table>
</propeller>`,
  };
  const manifest = `${work}/Cargo.toml`;
  await writeFile(manifest, `[package]
name="battery-editor-backend"
version="0.0.0"
edition="2021"
[[bin]]
name="battery-editor-backend"
path=${JSON.stringify(resolve('tests/support/model-sync-backend.rs'))}
[dependencies]
serde_json="1"
serde={version="1",features=["derive"]}
quick-xml={version="0.41",features=["serialize","overlapped-lists","escape-html"]}
`);
  const build = spawnSync('cargo', ['build', '--offline', '--quiet', '--manifest-path', manifest], { encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr);
  const backend = (command, args) => {
    const response = spawnSync(`${work}/target/debug/battery-editor-backend`, {
      input: JSON.stringify({ command, args }), encoding: 'utf8',
    });
    assert.equal(response.status, 0, response.stderr);
    const result = JSON.parse(response.stdout);
    assert.ok(!result.error, result.error);
    return result;
  };
  const load = documents => backend('load_model', { model, documents });
  const initial = load(originals);
  const engines = initial.nodes.filter(node => node.data.componentType === 'engine');
  assert.equal(engines.length, 2);

  server = createServer(async (request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Headers', 'content-type');
    if (request.method === 'OPTIONS') return response.end();
    let body = '';
    for await (const chunk of request) body += chunk;
    try {
      const { command, args } = JSON.parse(body);
      response.end(JSON.stringify(backend(command, args)));
    } catch (error) {
      response.end(JSON.stringify({ error: error.message }));
    }
  });
  await new Promise((result, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', result);
  });
  ui = await uiBrowser(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { ReactFlowProvider } from '@xyflow/react';
    import Canvas from './src/components/Canvas';
    import Palette from './src/components/Palette';
    import PropertyPanel from './src/components/PropertyPanel';
    import { useFlowStore } from './src/store/flowStore';
    import { prepareModelXml } from './src/utils/modelXmlSync';
    import './src/App.css';
    const call = async (command, args) => {
      const response = await fetch('http://127.0.0.1:${server.address().port}', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({command,args})
      }).then(result => result.json());
      if (response.error) throw Error(response.error);
      return response;
    };
    window.loadModel = data => {
      useFlowStore.getState().loadProject(data);
      useFlowStore.getState().setSelectedNode(data.nodes.find(node => node.data.componentType === 'engine').id);
    };
    window.focusEngine = id => useFlowStore.getState().setSelectedNode(id);
    window.batteryNodes = () => useFlowStore.getState().nodes.filter(node => node.data.componentType === 'battery');
    window.prepare = () => {
      const state = useFlowStore.getState();
      return prepareModelXml(state, state.xmlEditBaseline, '${model}', {
        generateXml: data => call('generate_xml', {data}).then(r => r.xml),
        generateSubfile: (type,name,params) => call('generate_subfile',{req:{type,name,params}}).then(r=>r.xml),
      });
    };
    window.loadModel(${JSON.stringify(initial)});
    window.focusEngine(null);
    createRoot(document.getElementById('root')).render(<div className="main-content" style={{display:'flex',height:'100vh'}}>
      <Palette onDragStart={() => {}} onToggle={() => {}} width={240} onResizeStart={() => {}} collapsed={false} />
      <ReactFlowProvider><Canvas dragType={null} onDragStart={() => {}} /></ReactFlowProvider>
      <div className="right-sidebar" style={{width:360,height:'100vh'}}><PropertyPanel/></div>
    </div>);
  `, { port: 5203, setup: "localStorage.setItem('jsbsim-language','zh-CN')" });

  const select = "document.querySelector('.propulsion-battery select')";
  const field = key => `document.querySelector('.propulsion-battery [id$="-${key}"]')`;
  const choose = value => ui.ev(`(() => {
    const select = ${select};
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  const input = async (key, value) => {
    await ui.ev(`${field(key)}.focus()`);
    await ui.send('Input.insertText', { text: value });
    await ui.ev(`${field(key)}.blur()`);
  };
  const prepared = async () => {
    const files = await ui.ev('window.prepare()');
    return { files, documents: Object.fromEntries(files.map(file => [file.path, file.content])) };
  };
  await ui.until("document.querySelector('.palette-battery')");
  const search = "document.querySelector('.palette-search input')";
  await ui.ev(`${search}.focus()`);
  await ui.send('Input.insertText', { text: '电池' });
  await ui.until("document.querySelectorAll('.palette-item').length === 1");
  await ui.click("document.querySelector('.palette-battery')");
  await ui.until("document.querySelector('.battery-library-dialog[open]')");
  await ui.until(select);
  const readHeaderLayout = () => ui.ev(`(() => {
    const header = document.querySelector('.battery-library-dialog header');
    const title = header.querySelector('h3');
    const button = header.querySelector('button');
    const text = document.createRange();
    text.selectNodeContents(title);
    const titleBox = title.getBoundingClientRect();
    const buttonBox = button.getBoundingClientRect();
    return {
      lines: text.getClientRects().length,
      buttonWidth: buttonBox.width,
      separated: titleBox.right < buttonBox.left,
      aligned: Math.abs((titleBox.top + titleBox.bottom) - (buttonBox.top + buttonBox.bottom)) < 4,
    };
  })()`);
  for (const width of [1360, 340]) {
    await ui.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    const header = await readHeaderLayout();
    assert.equal(header.lines, 1, `dialog title fits on one line at ${width}px`);
    assert.ok(header.separated && header.aligned && header.buttonWidth < 96, JSON.stringify(header));
  }
  await ui.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 900, deviceScaleFactor: 1, mobile: false });
  assert.equal(await ui.ev(`document.activeElement === ${select}`), true, 'the dropdown receives initial focus');
  assert.deepEqual(await ui.ev(`Array.from(${select}.options, option => option.value)`),
    ['off', 'SPMX22003S30', 'GEA22004S20X6', 'TAA14006S15X6', 'GEA506S60X9GT', 'TAA100006S30X', 'custom']);
  await ui.click("document.querySelector('.battery-library-dialog header button')");
  await ui.until("!document.querySelector('.battery-library-dialog')");

  const dragBattery = (offset = 240) => ui.ev(`(() => {
    const item = document.querySelector('.palette-battery');
    const flow = document.querySelector('.react-flow');
    const bounds = flow.getBoundingClientRect();
    const dataTransfer = new DataTransfer();
    item.dispatchEvent(new DragEvent('dragstart', {bubbles: true, dataTransfer}));
    const event = {bubbles: true, cancelable: true, dataTransfer, clientX: bounds.left + ${offset}, clientY: bounds.top + 200};
    flow.dispatchEvent(new DragEvent('dragover', event));
    flow.dispatchEvent(new DragEvent('drop', event));
    item.dispatchEvent(new DragEvent('dragend', {bubbles: true, dataTransfer}));
    return item.draggable && dataTransfer.getData('application/x-jsbsim-component');
  })()`);
  assert.equal(await dragBattery(), 'battery');
  await ui.until("document.querySelector('.react-flow__node [data-component=battery]')");
  await ui.until(select);
  assert.equal(await ui.ev(`${select}.value`), 'off');
  const [battery] = await ui.ev('window.batteryNodes()');
  assert.equal((await prepared()).files.some(file => file.dirty), false, 'the canvas card alone does not change XML');
  await dragBattery(330);
  assert.deepEqual((await ui.ev('window.batteryNodes()')).map(node => node.position), [battery.position],
    'a second drop selects the same card without moving or duplicating it');
  await choose('GEA22004S20X6');
  await input('charge', '85');
  await input('resistance', '20');
  await input('discharge', '12');
  assert.match(await ui.ev("document.querySelector('.propulsion-battery').innerText"), /26\.4 A/);
  assert.equal(await ui.ev(`${field('unlimited')}.checked`), false);
  await ui.click(field('unlimited'));
  assert.doesNotMatch(await ui.ev("document.querySelector('.propulsion-battery').innerText"), /26\.4 A/);
  await ui.ev(`window.focusEngine(${JSON.stringify(engines[1].id)})`);
  assert.equal(await ui.ev(`${field('charge')}.value`), '85');
  const stock = await prepared();
  assert.deepEqual(stock.files.filter(file => file.dirty).map(file => file.path), [mainPath]);
  assert.equal(stock.documents[propulsionPath], originals[propulsionPath]);
  assert.match(stock.documents[mainPath], /<battery name="GEA22004S20X6">/);
  assert.match(stock.documents[mainPath], /<initial-soc>0.85<\/initial-soc>/);
  assert.match(stock.documents[mainPath], /<internal-resistance-ohm>0.02<\/internal-resistance-ohm>/);
  assert.match(stock.documents[mainPath], /<discharge-c-rate>12<\/discharge-c-rate>/);
  assert.ok(stock.documents[mainPath].includes('<unlimited-endurance>true</unlimited-endurance>'));
  assert.ok(!stock.documents[mainPath].includes('_editor_inline'));
  await ui.ev(`window.loadModel(${JSON.stringify(load(stock.documents))})`);
  assert.equal((await ui.ev('window.batteryNodes()')).length, 1, 'XML reload restores the canvas card');
  assert.equal(await ui.ev(`${select}.value`), 'GEA22004S20X6');
  assert.equal(await ui.ev(`${field('resistance')}.value`), '20');
  assert.equal(await ui.ev(`${field('discharge')}.value`), '12');
  assert.equal(await ui.ev(`${field('unlimited')}.checked`), true);

  await choose('custom');
  assert.equal(await ui.ev(`${field('unlimited')}.checked`), true);
  await ui.click(field('unlimited'));
  await input('name', 'Bench & flight');
  await input('capacity', '3250');
  await input('empty', '12');
  await input('full', '10');
  await ui.until("document.querySelector('.propulsion-battery [role=alert]')");
  assert.match(await ui.ev('window.prepare().catch(error => error.message)'), /满电/);
  await input('full', '16.8');
  await input('charge', '0');
  await input('resistance', '0');
  await input('discharge', '0');
  const custom = await prepared();
  assert.match(custom.documents[mainPath], /name="Bench &amp; flight"/);
  const customGraph = load(custom.documents);
  assert.deepEqual(customGraph.aircraft.battery, {
    name: 'Bench & flight', inline: true, capacityAh: 3.25, emptyVoltageV: 12, fullVoltageV: 16.8,
    initialSoc: 0, internalResistanceOhm: 0, dischargeCRate: 0, unlimitedEndurance: false,
  });
  await ui.ev(`window.loadModel(${JSON.stringify(customGraph)})`);
  assert.equal(await ui.ev(`${select}.value`), 'custom');
  assert.equal(await ui.ev(`${field('capacity')}.value`), '3250');
  await ui.ev(`window.focusEngine(${JSON.stringify(battery.id)})`);
  await ui.click("document.querySelector('.right-sidebar .inspector-heading .delete-btn')");
  await ui.until('window.batteryNodes().length === 0');
  assert.equal(load((await prepared()).documents).aircraft.battery, undefined);

  const referenced = { ...originals,
    [propulsionPath]: originals[propulsionPath].replace('</propulsion>',
      '  <battery file="batteries/GEA22004S20X6" vendor="keep"/>\n</propulsion>'),
    [presetPath]: `<battery name="GEA22004S20X6"><capacity-ah>2.2</capacity-ah>
  <empty-voltage-v>13.2</empty-voltage-v><full-voltage-v>16.8</full-voltage-v>
  <internal-resistance-ohm>0.012</internal-resistance-ohm><discharge-c-rate>20</discharge-c-rate></battery>`,
  };
  await ui.ev(`window.loadModel(${JSON.stringify(load(referenced))})`);
  assert.equal(await ui.ev(`${select}.value`), 'GEA22004S20X6');
  await input('charge', '70');
  await ui.click(field('unlimited'));
  const changed = await prepared();
  assert.deepEqual(changed.files.filter(file => file.dirty).map(file => file.path), [propulsionPath]);
  assert.match(changed.documents[propulsionPath], /file="batteries\/GEA22004S20X6" vendor="keep"/);
  assert.equal(changed.documents[presetPath], referenced[presetPath]);
  assert.equal(load(changed.documents).aircraft.battery.initialSoc, 0.7);
  assert.equal(load(changed.documents).aircraft.battery.unlimitedEndurance, true);

  const scoped = { ...originals,
    [mainPath]: originals[mainPath].replace('<propulsion file="Propulsion"/>', `<propulsion file="Propulsion">
    <battery file="batteries/GEA22004S20X6">
      <unlimited-endurance>true</unlimited-endurance>
      <unlimited-endurance-voltage-v instances="01 02">23.6</unlimited-endurance-voltage-v>
    </battery>
  </propulsion>`),
    [presetPath]: referenced[presetPath],
  };
  await ui.ev(`window.loadModel(${JSON.stringify(load(scoped))})`);
  assert.equal(await ui.ev(`${field('fixed-voltage')}.value`), '23.6');
  assert.equal(await ui.ev(`${field('fixed-instances')}.value`), '01 02');
  await input('fixed-voltage', '24.1');
  const scopedEdit = await prepared();
  assert.deepEqual(scopedEdit.files.filter(file => file.dirty).map(file => file.path), [mainPath]);
  assert.match(scopedEdit.documents[mainPath], /<unlimited-endurance-voltage-v instances="01 02">24\.1<\/unlimited-endurance-voltage-v>/);
  assert.equal(scopedEdit.documents[propulsionPath], originals[propulsionPath]);
  const reloadedScope = load(scopedEdit.documents).aircraft.battery;
  assert.equal(reloadedScope.unlimitedEnduranceVoltageV, 24.1);
  assert.equal(reloadedScope.unlimitedEnduranceInstances, '01 02');

  if (process.argv[2]) {
    for (const [name, { documents }] of Object.entries({ stock, custom, changed })) {
      const root = `${work}/${name}`;
      for (const [path, xml] of Object.entries(documents)) {
        const target = `${root}/${path}`;
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, xml);
      }
      const check = spawnSync(resolve(process.argv[2]), ['--root', root, '--aircraft', model], { encoding: 'utf8' });
      assert.equal(check.status, 0, check.stdout + check.stderr);
    }
  }
  assert.equal(ui.errors.length, 0, JSON.stringify(ui.errors));
  console.log('PASS battery library drag and singleton canvas card, preset/custom round-trip, and referenced XML preservation');
} finally {
  await ui?.close();
  if (server) await new Promise(result => server.close(result));
  await rm(work, { recursive: true, force: true });
}
