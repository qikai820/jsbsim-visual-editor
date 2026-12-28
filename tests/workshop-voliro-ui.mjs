import { selectProject } from './support/workshop-project.mjs';
import { uiBrowser } from './support/ui-browser.mjs';
import { unzipSync, strFromU8 } from 'fflate';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

const output = mkdtempSync(join(resolve(process.argv[2] || tmpdir()), 'voliro-'));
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
const ui = await uiBrowser(`
  import './src/main';
  import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
  import { Box3, Vector3 } from 'three';
  window.readVisual = async base64 => {
    const data = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const {scene} = await new GLTFLoader().parseAsync(data.buffer, '');
    scene.updateMatrixWorld(true);
    const hubs = Array.from({length:6}, (_, i) => scene.getObjectByName('M'+(i+1))
      .getWorldPosition(new Vector3()).toArray().map(v=>Math.round(v*1000)));
    return {hubs, bottom:Math.round(new Box3().setFromObject(scene,true).min.y*1000)};
  };
`, {
  setup, port: 5274, width: 1540, height: 944,
  graphics: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
});
const { ev, send, until, click } = ui;
const shot = async name => writeFileSync(join(output, name + '.png'),
  Buffer.from((await send('Page.captureScreenshot', {format: 'png'})).data, 'base64'));
try {
  await until("cmd('review')?.title==='已同步 WorkshopQuad'");
  const classic = await ev("localStorage.getItem('workshop.assembly.v1')");
  assert.ok(classic);
  await selectProject(ui, 'voliro_t');
  await until("cmd('review')?.title==='已同步 WorkshopVoliroT' && $('vt-generate') && !$('vt-generate').disabled");
  await shot('assembly');
  assert.equal(await ev("ws().querySelectorAll('.vt-row input:checked').length"), 12);
  await ev("$('vt-right').querySelector('input').click()");
  assert.ok(await ev("$('saveModel').disabled && $('vt-generate').disabled && !$('vt-M1').querySelector('input').checked"));
  await ev("$('vt-all').click(); input('vt-ixx', 1.6)");
  assert.ok(await ev("$('saveModel').disabled && $('vt-status').textContent.includes('惯量')"));
  await ev("input('vt-ixx',0.28); input('vt-massKg',5.12)");
  await until("saved.files['aircraft/WorkshopVoliroT/WorkshopVoliroT.xml']?.includes('>5.12</emptywt>')");
  await ev("input('vt-massKg',4.7)");
  await until("saved.files['aircraft/WorkshopVoliroT/WorkshopVoliroT.xml']?.includes('>4.7</emptywt>')");
  await click("cmd('dual')");
  await until("cmd('dual').ariaPressed==='true'");
  await ev("input('vt-angle',20); $('vt-M1').querySelector('button').click()");
  await shot('exploded');
  await click("cmd('solo')");
  await until("ws().body.classList.contains('preview-only')");
  await click("cmd('play')");
  await until("cmd('play').textContent.includes('停止') && Number($('vt-angle').value)!==20");
  await click("cmd('reset')");
  await until("saved.files['aircraft/WorkshopVoliroT/WorkshopVoliroT.xml']?.includes('>4.7</emptywt>') && $('vt-angle').value==='0'");
  await send('Page.setDownloadBehavior', {behavior:'allow', downloadPath:output});
  await ev("$('vt-generate').click()");
  await until("$('mapping').open && cmd('reset').disabled");
  await shot('parameters');
  await ev("$('saveModel').click()");
  const zip = join(output, 'WorkshopVoliroT.zip');
  for(let i=0;i<150 && !existsSync(zip);i++) await new Promise(r=>setTimeout(r,100));
  assert.ok(existsSync(zip),await ev("$('syncReport').textContent"));
  const content = unzipSync(readFileSync(zip));
  const native = await ev('saved.files');
  assert.equal(Object.keys(native).length, 23);
  for (const [path, data] of Object.entries(native)) assert.equal(strFromU8(content[path]), data, path);
  const glb = content['aircraft/WorkshopVoliroT/visual/WorkshopVoliroT.glb'];
  assert.equal(strFromU8(glb.slice(0,4)), 'glTF');
  const json = JSON.parse(strFromU8(glb.slice(20,20+new DataView(glb.buffer,glb.byteOffset).getUint32(12,true))));
  assert.ok(['M1','M2','M3','M4','M5','M6','voliro-t-battery','voliro-left-coaxial-pod','voliro-right-coaxial-pod']
    .every(name => json.nodes.some(node => node.name === name)));
  const visual = await ev("readVisual('" + Buffer.from(glb).toString('base64') + "')");
  assert.deepEqual(visual, {hubs:[[450,55,-70],[450,-55,-70],[-450,55,-70],[-450,-55,-70],[0,31,710],[0,-31,710]],bottom:-190});
  console.log('GLB reloaded (mm):',visual);
  await ev("$('mapClose').click()");
  await until("!cmd('reset').disabled");
  await selectProject(ui, 'quad');
  await until("cmd('review')?.title==='已同步 WorkshopQuad' && $('project').value==='quad'");
  assert.equal(await ev("localStorage.getItem('workshop.assembly.v1')"), classic);
  assert.deepEqual(ui.errors, []);
  console.log('Assembly, incomplete assembly protection, inertia, sync, preview, ZIP, GLB and original project passed.');
} catch (e) {
  await shot('error');
  console.error(await ev('ws()?.body?.innerText.slice(0,1000)'),ui.errors);
  throw e;
} finally {
  await ui.close();
}
