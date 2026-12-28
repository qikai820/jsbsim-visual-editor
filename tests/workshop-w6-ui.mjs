import { selectProject } from './support/workshop-project.mjs';
import { uiBrowser } from './support/ui-browser.mjs';
import { unzipSync, strFromU8 } from 'fflate';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

const output = mkdtempSync(join(resolve(process.argv[2] || tmpdir()), 'w6-'));
const setup = `
if (window === top) {
  history.replaceState(null, '', '?workspace=workshop');
  localStorage.setItem('jsbsim-language','zh-CN');
  localStorage.setItem('jsbsim-display-scale','1');
  window.isTauri = true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener() {}};
  window.__TAURI_INTERNALS__ = {
    metadata: {currentWindow:{label:'main'}, currentWebview:{label:'main'}},
    transformCallback() {return 1}, unregisterCallback() {},
    async invoke(command, args) {
      if (command==='plugin:event|listen') return 1;
      if (command==='get_sim_status'||command==='sim_status') return {connected:false,external:true,state:'stopped'};
      if (command==='sim_list_instances') return [];
      if (command==='sim_list_models') return {models:[]};
      if (command==='telemetry_record_status') return {recording:false,written:0,dropped:0};
      if (command==='publish_workshop_model') {
        window.saved=args;
        return '已同步 '+args.model;
      }
      return null;
    }
  };
  window.cmd = id => document.querySelector('[data-workshop-command="'+id+'"]');
  window.ws = () => document.querySelector('iframe[title=组装车间]')?.contentDocument;
  window.$ = id => ws()?.getElementById(id);
  window.input = (id, value) => {
    $(id).value=value;
    $(id).dispatchEvent(new Event('input'));
  };
}
`;
console.log('Export directory:', output);
const ui = await uiBrowser("import './src/main';", {
  setup,
  port: 5289,
  width: 1540,
  height: 944,
  graphics: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
});
const { ev, send, until, click } = ui;
const shot = async (name) =>
  writeFileSync(
    join(output, name + '.png'),
    Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
  );
const ready = "cmd('review')?.title==='已同步 WorkshopW6' && $('w6-generate') && !$('w6-generate').disabled";
try {
  await until("cmd('review')?.title==='已同步 WorkshopQuad'");
  const classic = await ev("localStorage.getItem('workshop.assembly.v1')");
  assert.ok(classic);
  await shot('entry');
  await ev("$('library-categories').querySelector('[data-kind=aircraft]').click()");
  assert.ok(await ev("$('library-results').querySelector('[data-project=w6]')"));
  await shot('preset');
  await ev("input('library-query','W6 轮足')");
  await until("$('library-results').querySelector('[data-part=WorkshopW6] [data-project=w6]') && $('library-results').querySelectorAll('.entry').length===1");
  await ev("$('library-results').querySelector('[data-project=w6]').click()");
  await until(ready);
  await shot('assembly');
  assert.equal(await ev("$('vt-count').textContent"), '19 / 19');
  assert.equal(await ev("$('wire-count').textContent"), '显示 16 / 16 段');
  await ev("$('xray').click()");
  await until("$('routes').children.length===16 && !$('wire-panel').hidden");
  await shot('wiring');
  await ev("$('xray').click()");
  await click("cmd('solo')");
  await until("ws().body.classList.contains('preview-only')");
  await shot('preview');
  await click("cmd('work')");
  await until("!ws().body.classList.contains('preview-only')");
  await ev("$('row-11').querySelector('input').click()");
  assert.ok(await ev("$('saveModel').disabled && $('w6-generate').disabled"));
  await ev("$('vt-all').click(); input('height', 255)");
  await until("JSON.parse(saved.files['assembly.json']).assembly.legMm===255");
  await click("cmd('play')");
  await until("$('vt-count').textContent==='1 / 19' && !$('steps').hidden");
  for (const count of [3, 7, 15, 17, 19]) {
    await ev("$('next').click()");
    assert.equal(await ev("$('vt-count').textContent"), count + ' / 19');
  }
  await ev("$('next').click()");
  await until(ready);
  await click("cmd('review')");
  await until("$('mapping').open && cmd('reset').disabled");
  await ev("$('mapParts').click()");
  assert.equal(await ev("$('partList').children.length"), 35);
  await ev("input('partSearch','L_flex'); $('partList').querySelector('[data-binding=wire-L_flex]').click()");
  await until("!$('mapping').open && $('routes').querySelector('.active')?.dataset.route==='L_flex'");
  await shot('locate');
  await ev("$('home').click()");
  await until("JSON.parse(saved.files['assembly.json']).assembly.legMm===240");
  await ev("$('legend').querySelector('[data-kind=power]').click()");
  assert.ok(await ev("$('routes').children.length < 16"));
  await click("cmd('dual')");
  await until("cmd('dual').ariaPressed==='true'");
  await shot('exploded');
  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: output });
  await ev("$('w6-generate').click()");
  await until("$('mapping').open && cmd('reset').disabled");
  await shot('parameters');
  await ev("$('saveModel').click()");
  const zip = join(output, 'WorkshopW6.zip');
  for (let i = 0; i < 200 && !existsSync(zip); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(existsSync(zip), await ev("$('syncReport').textContent"));
  const content = unzipSync(readFileSync(zip));
  const native = await ev('saved.files');
  assert.equal(Object.keys(native).length, 6);
  for (const [path, data] of Object.entries(native)) assert.equal(strFromU8(content[path]), data, path);
  const snapshot = JSON.parse(native['assembly.json']);
  assert.equal(snapshot.assembly.legMm, 240);
  assert.equal(snapshot.harness.routes.length, 16);
  const glb = content['aircraft/WorkshopW6/visual/WorkshopW6.glb'];
  assert.equal(strFromU8(glb.slice(0, 4)), 'glTF');
  const json = JSON.parse(
    strFromU8(glb.slice(20, 20 + new DataView(glb.buffer, glb.byteOffset).getUint32(12, true))),
  );
  const nodeNames = new Set(json.nodes.map((n) => n.name));
  for (const part of [...snapshot.groups, ...snapshot.harness.routes])
    assert.ok(nodeNames.has(part.name ?? part.id), part.id);
  assert.ok(nodeNames.has('W6 wiring'));
  await ev("$('mapClose').click()");
  await until("!cmd('reset').disabled");
  await ev("input('height', 255)");
  await until("JSON.parse(saved.files['assembly.json']).assembly.legMm===255");
  await selectProject(ui, 'quad');
  await until("cmd('review')?.title==='已同步 WorkshopQuad' && $('project')");
  assert.equal(await ev("localStorage.getItem('workshop.assembly.v1')"), classic);
  await selectProject(ui, 'voliro_t');
  await until("cmd('review')?.title==='已同步 WorkshopVoliroT' && $('project')");
  await selectProject(ui, 'w6');
  await until(ready);
  assert.equal(await ev("$('height').value"), '255');
  assert.deepEqual(ui.errors, []);
  console.log('W6 preset, step assembly, wire lookup, sync, full ZIP, GLB and project switching passed.');
} catch (e) {
  await shot('error');
  console.error(await ev('ws()?.body?.innerText.slice(0,1000)'), ui.errors);
  throw e;
} finally {
  await ui.close();
}
