import { selectProject } from './support/workshop-project.mjs';
import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

// Keep the actual App, MCP event handler and workshop iframe. Stub native IPC.
const setup = `
if (window === top) {
  localStorage.setItem('jsbsim-language', 'zh-CN');
  window.isTauri = true;
  window.requests = new Map();
  window.responses = new Map();
  window.writes = [];
  const callbacks = new Map();
  let next = 0;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback(fn) { callbacks.set(++next, fn); return next; },
    unregisterCallback(id) { callbacks.delete(id); },
    async invoke(command, args) {
      if (command === 'plugin:event|listen') {
        if (args.event === 'upper-mcp-request') window.emit = callbacks.get(args.handler);
        return ++next;
      }
      if (command === 'mcp_claim_request') {
        const request = requests.get(args.id);
        if (!requests.delete(args.id)) throw Error('expired');
        return request;
      }
      if (command === 'mcp_complete_request') responses.set(args.id, args);
      if (command === 'get_sim_status' || command === 'sim_status') return { connected: false, external: true, state: 'stopped' };
      if (command === 'sim_list_instances') return [];
      if (command === 'sim_list_models') return { models: [] };
      if (command === 'telemetry_record_status') return { recording: false, written: 0, dropped: 0 };
      if (command === 'publish_workshop_model') {
        writes.push(args);
        if (window.failWrite) throw Error('检测到手工修改');
        return '已同步 ' + args.model;
      }
      return null;
    },
  };
  window.ws = id => document.querySelector('iframe[title=组装车间]')?.contentDocument?.getElementById(id);
}
`;
const ui = await uiBrowser(`import './src/main';`, {
  setup, port: 5277, width: 1540, height: 944,
  graphics: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
});
const { ev, until } = ui;
let serial = 0;
async function request(action, args = {}, error) {
  const id = ++serial;
  const request = { name: 'upper_workshop_' + action, arguments: args };
  await ev(`requests.set(${id}, ${JSON.stringify(request)}); emit({ payload: { id: ${id} } })`);
  await until(`responses.has(${id})`);
  const reply = await ev(`responses.get(${id})`);
  if (error) assert.match(reply.error, error);
  else assert.equal(reply.error, null);
  return reply.result;
}

try {
  await until('window.emit');
  await request('get', {}, /先打开装配中心/);
  assert.equal(await ev('writes.length'), 0);
  const opened = await request('open');
  assert.equal(opened.model, 'WorkshopQuad');
  await until("writes.at(-1)?.model === 'WorkshopQuad'");
  const catalog = await request('list_parts', { query: 'Livox Mid-360', kind: 'lidar', limit: 1 });
  assert.ok(catalog.total >= 1);
  assert.match(catalog.parts[0].model, /mid-360/i);
  assert.equal((await request('list_parts', { offset: catalog.total, query: 'Livox Mid-360', kind: 'lidar' })).parts.length, 0);

  const baseline = await request('get');
  assert.equal(baseline.mounts.length, baseline.assembly.frame.poses.length);
  const assembly = structuredClone(baseline.assembly);
  assembly.upperMm = 175;
  assembly.frame.poses[0].position = [12, 3, 0];
  const preview = await request('compile', { assembly, includeFiles: true });
  assert.deepEqual(JSON.parse(preview.files['assembly.json']).assembly.offsets[0], [12, 3, 0]);
  assert.equal((await request('get')).revision, baseline.revision);
  await ev('window.failWrite = true');
  const applied = await request('apply', { revision: baseline.revision, assembly });
  assert.notEqual(applied.revision, baseline.revision);
  assert.equal(applied.assembly.upperMm, 175);
  await request('apply', { revision: baseline.revision, assembly }, /版本已变化/);
  await request('publish', { revision: applied.revision }, /手工修改/);
  assert.equal((await request('get')).sync.status, 'error');
  await ev('window.failWrite = false');
  assert.equal((await request('publish', { revision: applied.revision })).message, '已同步 WorkshopQuad');
  assert.equal((await request('get')).sync.status, 'ok');
  assert.equal(await ev("JSON.parse(writes.at(-1).files['assembly.json']).assembly.upperMm"), 175);
  assert.equal(await ev("JSON.parse(localStorage.getItem('workshop.assembly.v1')).upperMm"), 175);

  const invalid = structuredClone(assembly);
  invalid.frame.items[0].parent = invalid.frame.items[0].id;
  await request('apply', { revision: applied.revision, assembly: invalid }, /循环/);
  assert.equal((await request('get')).revision, applied.revision);
  await selectProject(ui, 'voliro_t');
  await until("ws('vt-massKg') && writes.at(-1)?.model === 'WorkshopVoliroT'");
  const voliro = await request('get');
  assert.equal(voliro.model, 'WorkshopVoliroT');
  assert.deepEqual(await request('list_parts',{query:'Livox Mid-360',kind:'lidar',limit:1}),catalog);
  assert.equal((await request('list_parts',{query:'WorkshopW6'})).parts[0].model,'W6 双轮足机器人');
  await request('apply', { revision: voliro.revision, assembly }, /对应项目/);
  assert.ok((await request('list_parts', { kind: 'module' })).parts.some(part => part.id === 'M5'));
  await ev("ws('vt-right').querySelector('input').click()");
  const incomplete = await request('get');
  assert.equal(incomplete.sync.status, 'error');
  await request('compile', {}, /待安装/);
  voliro.assembly.parameters.massKg = 5.12;
  const tube = structuredClone(assembly.frame.items.find(p => p.kind === 'tube' && !p.parent));
  delete tube.slot;
  voliro.assembly.additions = [tube];
  const repaired = await request('apply', { revision: incomplete.revision, assembly: voliro.assembly });
  await request('publish', { revision: repaired.revision });
  assert.equal(await ev("ws('vt-massKg').value"), '5.12');
  assert.equal(await ev("JSON.parse(writes.at(-1).files['assembly.json']).assembly.parameters.massKg"), 5.12);
  assert.deepEqual(repaired.assembly.additions, [tube]);
  assert.equal((await request('list_parts', {kind:'tube'})).parts[0].id, 'member-'+tube.id);
  assert.equal(await ev("JSON.parse(writes.at(-1).files['assembly.json']).members.length"), 1);
  await selectProject(ui, 'quad');
  await until("ws('project').value==='quad' && writes.at(-1)?.model === 'WorkshopQuad'");
  const restored = await request('get');
  assert.equal(restored.assembly.upperMm, 175);
  assert.notEqual(restored.revision, applied.revision);
  assert.deepEqual(ui.errors, []);
  console.log('PASS workshop MCP UI: open, catalog, preview, apply, stale/invalid guards, publish retry, Voliro-T');
} finally {
  await ui.close();
}
