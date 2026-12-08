// Desktop property panel with the real Rust projection and source-preserving save.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { uiBrowser } from './support/ui-browser.mjs';

const work = await mkdtemp('/tmp/propeller-aero-ui-');
let ui, server;
const model = 'aero_demo';
const modelPath = `aircraft/${model}/${model}.xml`;
const propulsionPath = `aircraft/${model}/Propulsion.xml`;
const propellerPath = 'engine/Prop.xml';
const engine = (name, y, z, aero = '') => `<engine name="${name}" file="Motor"><thruster file="Prop">
  <location unit="M"><x>0</x><y>${y}</y><z>${z}</z></location>
  <orient unit="DEG"><roll>0</roll><pitch>90</pitch><yaw>0</yaw></orient>${aero}</thruster></engine>`;
const sharedPropeller = `<propeller name="Bench propeller">
  <ixx unit="SLUG*FT2">0.001</ixx><diameter unit="IN">12</diameter>
  <disk-drag-coefficient>0.014</disk-drag-coefficient>
  <ground-effect><table name="THRUST_FACTOR" type="internal"><tableData>0.5 1.03
3 1</tableData></table></ground-effect>
  <table name="C_THRUST" type="internal"><tableData>0 0.1
1 0.02</tableData></table>
  <table name="C_POWER" type="internal"><tableData>0 0.06
1 0.01</tableData></table>
</propeller>`;
const originals = {
  [modelPath]: `<fdm_config name="${model}" version="2.0">
  <metrics/><mass_balance><emptywt unit="LBS">5</emptywt><ixx>1</ixx><iyy>1</iyy><izz>1</izz></mass_balance><ground_reactions/>
  <propulsion file="Propulsion">
    ${engine('Front upper', 0, 0.2)}
    <!-- inline pair -->
    <coaxial-pair first="0" second="1" strength="0.3" vendor="keep"/>
  </propulsion>
  <aerodynamics/>
</fdm_config>`,
  [propulsionPath]: `<propulsion>
  <!-- preserve the separate propulsion file -->
  ${engine('Front lower', 0, 0.05, '<disk-drag-coefficient>0.021</disk-drag-coefficient>')}
  ${engine('Rear upper', 0.5, 0.24)}
  ${engine('Rear lower', 0.5, 0.08)}
</propulsion>`,
  'engine/Motor.xml': '<electric_engine name="Bench motor"><power unit="WATTS">60</power></electric_engine>',
  [propellerPath]: sharedPropeller,
};

try {
  const manifest = `${work}/Cargo.toml`;
  await writeFile(manifest, `[package]
name="propeller-aero-backend"
version="0.0.0"
edition="2021"
[[bin]]
name="propeller-aero-backend"
path=${JSON.stringify(resolve('tests/support/model-sync-backend.rs'))}
[dependencies]
serde_json="1"
serde={version="1",features=["derive"]}
quick-xml={version="0.41",features=["serialize","overlapped-lists","escape-html"]}
`);
  const build = spawnSync('cargo', ['build', '--offline', '--quiet', '--manifest-path', manifest], { encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr);
  const backend = (command, args) => {
    const result = spawnSync(`${work}/target/debug/propeller-aero-backend`,
      { input: JSON.stringify({ command, args }), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const response = JSON.parse(result.stdout);
    assert.ok(!response.error, response.error);
    return response;
  };
  const initial = backend('load_model', { model, documents: originals });
  assert.equal(initial.aircraft.coaxialPairs[0].inline, true);
  assert.equal(initial.nodes.find(node => node.data.params._runtime_index === 1).data.params.tables.length, 2);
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
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  ui = await uiBrowser(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import PropertyPanel from './src/components/PropertyPanel';
    import { setLanguage } from './src/i18n';
    import { useFlowStore } from './src/store/flowStore';
    import { prepareModelXml } from './src/utils/modelXmlSync';
    import './src/App.css';
    import './src/appTheme.css';
    const call = async (command, args) => {
      const response = await fetch('http://127.0.0.1:${server.address().port}', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({command,args})
      }).then(result => result.json());
      if (response.error) throw Error(response.error);
      return response;
    };
    window.flow = useFlowStore;
    window.setLanguage = setLanguage;
    window.prepare = () => {
      const state = window.flow.getState();
      return prepareModelXml(state, state.xmlEditBaseline, '${model}', {
        generateXml: data => call('generate_xml', {data}).then(r => r.xml),
        generateSubfile: (type,name,params) => call('generate_subfile',{req:{type,name,params}}).then(r=>r.xml),
      });
    };
    window.flow.getState().loadProject(${JSON.stringify(initial)});
    createRoot(document.getElementById('root')).render(<div className="right-sidebar" style={{width:360,height:'100vh'}}><PropertyPanel/></div>);
  `, { port: 5198, setup: "localStorage.setItem('jsbsim-language','zh-CN')" });
  await ui.until('window.flow');

  const choose = id => ui.ev(`window.flow.getState().setSelectedNode(${JSON.stringify(id)})`);
  const click = selector => ui.ev(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const pointerClick = async selector => {
    const target = `document.querySelector(${JSON.stringify(selector)})`;
    await ui.ev(`${target}.scrollIntoView({block:'center'})`);
    await ui.click(target);
  };
  const button = text => ui.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}).click()`);
  const input = async (selector, value) => {
    await ui.ev(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await ui.send('Input.insertText', { text: value });
    await ui.ev(`document.querySelector(${JSON.stringify(selector)}).blur()`);
  };
  const assertActionLayout = async (selector, width, singleLine = false) => {
    const result = await ui.ev(`(() => {
      document.querySelector('.right-sidebar').style.width = '${width}px';
      const panel = document.querySelector(${JSON.stringify(selector)});
      const rows = [...panel.querySelectorAll('.propeller-aero-heading, .propeller-factor-row')];
      const problems = rows.flatMap(row => {
        const elements = [row.firstElementChild, ...row.querySelectorAll('button')];
        const [label, ...buttons] = elements.map(element => element.getBoundingClientRect());
        const bounds = row.getBoundingClientRect();
        const lineHeight = parseFloat(getComputedStyle(elements[0]).lineHeight);
        const overlaps = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
        const spills = rect => rect.width < 1 || rect.left < bounds.left - 1 || rect.right > bounds.right + 1;
        if ([label, ...buttons].some(spills) || buttons.some((box, i) => overlaps(box, i ? buttons[i - 1] : label)) ||
            (${singleLine} && label.height > lineHeight + 1)) return [row.textContent.trim()];
        return [];
      });
      return { rows: rows.length, problems };
    })()`);
    assert.ok(result.rows > 1, `Expected the action rows in ${selector}`);
    assert.deepEqual(result.problems, [], `${selector} at ${width}px`);
  };
  const engineId = name => initial.nodes.find(node => node.data.componentType === 'engine' && node.data.params.name === name).id;
  const lower = initial.nodes.find(node => node.data.params._runtime_index === 1);
  await choose(lower.id);
  await ui.until("document.querySelector('.propeller-aero')");
  await click('.propeller-aero summary');
  await input('.propeller-aero input', '0.031');
  await button('按安装位置覆盖');
  await assertActionLayout('.propeller-aero', 360, true);
  await pointerClick('[aria-label="添加轴扭矩修正"]');
  await pointerClick('[aria-label="移除轴扭矩修正"]');
  await ui.until(`document.querySelector('[aria-label="添加轴扭矩修正"]')`);
  await pointerClick('[aria-label="打开推力修正"]');
  await ui.until("document.querySelector('[data-lut-cell=\"0-0\"]')");
  await input('[data-lut-cell="1-0"]', '1.4');
  await ui.until("document.querySelector('.lut-apply-button').disabled");
  await input('[data-lut-cell="1-0"]', '1');
  await input('[data-lut-cell="0-0"]', '1.08');
  await button('应用到模型');
  await ui.until("!document.querySelector('.lut-preview-dialog')");
  await click('.coaxial-aero summary');
  await input('.coaxial-aero input', '0.65');

  await choose(engineId('Rear upper'));
  await ui.until("document.querySelector('.coaxial-aero select')");
  await click('.coaxial-aero summary');
  await ui.ev(`(() => {
    const select = document.querySelector('.coaxial-aero select');
    select.value = ${JSON.stringify(engineId('Rear lower'))};
    select.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await button('添加实测表');
  await ui.ev(`window.setLanguage('en-US'); document.documentElement.dataset.theme = 'dark'`);
  await ui.until(`document.querySelector('.coaxial-aero summary').textContent === 'Coaxial Pair'`);
  await assertActionLayout('.coaxial-aero', 210);
  await ui.ev(`window.setLanguage('zh-CN'); delete document.documentElement.dataset.theme;
    document.querySelector('.right-sidebar').style.width = '360px'`);
  await ui.until(`document.querySelector('[aria-label="打开第二桨推力修正"]')`);
  await click('[aria-label="打开第二桨推力修正"]');
  await ui.until("document.querySelector('[data-lut-cell=\"1-1\"]')");
  await input('[data-lut-cell="1-1"]', '0.87');
  await button('应用到模型');
  const written = await ui.ev('window.prepare()');
  const documents = Object.fromEntries(written.map(file => [file.path, file.content]));
  assert.deepEqual(written.filter(file => file.dirty).map(file => file.path).sort(), [propulsionPath, modelPath].sort());
  assert.equal(documents[propellerPath], sharedPropeller);
  assert.match(documents[modelPath], /strength="0.65" vendor="keep"/);
  assert.match(documents[propulsionPath], /<coaxial-pair first="2" second="3">/);
  assert.match(documents[propulsionPath], /<!-- preserve the separate propulsion file -->/);
  assert.ok(Object.values(documents).every(xml => !xml.includes('_editor_inline')));
  const reloaded = backend('load_model', { model, documents });
  const reloadedLower = reloaded.nodes.find(node => node.data.params._runtime_index === 1).data.params;
  assert.equal(reloadedLower.propeller_aero.diskDragCoefficient, 0.031);
  assert.equal(reloadedLower.propeller_aero.groundEffect.tables[0].expression.data[0][0], 1.08);
  assert.equal(reloaded.aircraft.coaxialPairs[1].tables[1].expression.data[1][1], 0.87);
  assert.equal(reloaded.nodes.filter(node => node.data.params.propeller_aero?.diskDragCoefficient === 0.031).length, 1);
  if (process.argv[2]) {
    const runtimeRoot = `${work}/simulator`;
    for (const [path, xml] of Object.entries(documents)) {
      const target = `${runtimeRoot}/${path}`;
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, xml);
    }
    const check = spawnSync(resolve(process.argv[2]), ['--root', runtimeRoot, '--aircraft', model], { encoding: 'utf8' });
    assert.equal(check.status, 0, check.stdout + check.stderr);
  }
  assert.equal(ui.errors.length, 0, JSON.stringify(ui.errors));
  console.log('PASS property panel, 1D/2D factor tables, inline and referenced propulsion XML, shared file isolation and reload');
} finally {
  await ui?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  await rm(work, { recursive: true, force: true });
}
