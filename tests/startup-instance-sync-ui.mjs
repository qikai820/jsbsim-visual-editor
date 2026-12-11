import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const setup = `
  const project = model => {
    const path = 'aircraft/' + model + '/' + model + '.xml';
    const xml = '<fdm_config name="' + model + '"/>';
    return {
      aircraft: { name: model, version: '2.0', release: 'PRODUCTION' },
      nodes: [{ id: model + '-gear', type: 'aircraftComponent', position: { x: 40, y: 40 },
        data: { componentType: 'landing_gear', label: model, params: {} } }],
      edges: [], subFiles: [], sourceXml: xml, referenceFiles: [], preserveLayout: true,
      xmlFiles: [{ id: 'main:' + path, path, category: 'main', originalXml: xml, currentXml: xml, dirty: false }],
    };
  };
  const savedBoard = JSON.parse(sessionStorage.getItem('board') || 'null');
  window.board = savedBoard || { instance_id: '05', model: 'BoardModel', state: 'paused', age_ms: 3200 };
  window.online = !!savedBoard;
  window.commands = [];
  window.reads = [];
  window.confirm = () => true;
  const seedInstance = sessionStorage.getItem('seedInstance');
  if (!sessionStorage.getItem('seeded') || seedInstance) {
    const id = seedInstance || '02';
    const binding = id === '01' ? 'OldBinding' : 'DesktopModel';
    const canvas = project('DesktopModel');
    localStorage.setItem('jsbsim-language', 'zh-CN');
    localStorage.setItem('jsbsim-hud-visible', 'false');
    localStorage.setItem('jsbsim-cache-version', '2');
    localStorage.setItem('jsbsim-editor-instance', id);
    localStorage.setItem('jsbsim-multi-model-slots-v1', JSON.stringify({ [id]: binding }));
    localStorage.setItem('jsbsim-project', JSON.stringify(canvas));
    localStorage.setItem('jsbsim-remote-model', binding);
    localStorage.setItem('jsbsim-raw-xml', canvas.sourceXml);
    localStorage.setItem('jsbsim-remote-baseline:DesktopModel', JSON.stringify(canvas));
    sessionStorage.setItem('seeded', '1');
    sessionStorage.removeItem('seedInstance');
  }

  const callbacks = new Map();
  const events = new Map();
  let nextId = 0;
  window.setOnline = value => {
    window.online = value;
    for (const id of events.get('sim-status') || []) callbacks.get(id)?.({ payload: { connected: value } });
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback(callback) { callbacks.set(++nextId, callback); return nextId; },
    unregisterCallback(id) { callbacks.delete(id); },
    async invoke(command, args = {}) {
      if (command === 'plugin:event|listen') {
        if (!events.has(args.event)) events.set(args.event, []);
        events.get(args.event).push(args.handler);
        return ++nextId;
      }
      if (command === 'get_sim_status') return { connected: window.online };
      if (command === 'sim_status') {
        const primary = window.board.instance_id === '01' ? window.board : null;
        return { external: true, connected: window.online, state: primary?.state || 'stopped',
          model: primary?.model, running: primary?.state === 'running', healthAgeMs: 20 };
      }
      if (command === 'sim_list_instances') return window.online ? [{ ...window.board }] : [];
      if (command === 'sim_instance_snapshot') return window.board.instance_id === args.instanceId ? { ...window.board } : null;
      if (command === 'sim_list_models') return { models: [] };
      if (command === 'sim_list_tests') return { tests: [] };
      if (command === 'telemetry_record_status') return { recording: false, written: 0, dropped: 0 };
      if (command === 'ftp_download_sim_config') return { content: '{}' };
      if (command === 'ftp_download_xml') return { content: args.path.endsWith('.pwm.xml') ? '<pwm_inputs/>' : '<serial_outputs/>' };
      if (command === 'load_aircraft') {
        window.reads.push(args.aircraftId);
        if (window.rejectModelRead) throw new Error('FTP unavailable');
        return project(args.aircraftId);
      }
      if (command === 'sim_start') {
        window.commands.push({ command, args });
        await new Promise(resolve => { window.confirmRunning = resolve; });
        window.board = { instance_id: '01', state: 'running', age_ms: 20, model: args.model };
        return { running: true, model: args.model };
      }
      if (command === 'sim_instance_control') {
        window.commands.push({ command, args });
        return { sent: true };
      }
      return null;
    },
  };
`;

const ui = await uiBrowser("import './src/main';", { port: 5400, setup });
const { click, ev, until } = ui;
const dialog = "document.querySelector('.instance-sync-dialog[open]')";
const button = label => `[...${dialog}.querySelectorAll('button')].find(button => button.textContent.trim() === '${label}')`;
const instance = id => `document.querySelector('[data-menu-trigger=instance]')?.ariaLabel.endsWith('实例 ${id}')`;
const canvas = model => `document.querySelector('.aircraft-flow-pane [data-id=${model}-gear]')`;

try {
  await until(`${instance('02')} && ${canvas('DesktopModel')}`);
  await ev('window.setOnline(true)');
  await until("document.querySelector('.sim-target-status')?.classList.contains('online')");
  assert.equal(await ev(`Boolean(${dialog})`), false, 'Stale reports cannot trigger a switch');
  await ev('window.board.age_ms = 20');
  await until(`${dialog}?.textContent.includes('实例 05 · BoardModel')`);
  assert.ok(await ev(`${dialog}.textContent.includes('实例 02 · DesktopModel')`));
  assert.deepEqual(await ev('window.commands'), []);

  await click(button('稍后处理'));
  assert.ok(await ev("document.querySelector('.sim-primary-action').disabled"));
  await click("document.querySelector('.instance-sync-trigger')");
  await ev('window.rejectModelRead = true');
  await click(button('以仿真机为准'));
  await until(`${dialog}?.querySelector('[role=alert]')?.textContent.includes('FTP unavailable')`);
  assert.ok(await ev(`Boolean(${canvas('DesktopModel')})`));
  await ev('window.rejectModelRead = false');
  await click(button('以仿真机为准'));
  await until(`!${dialog} && ${instance('05')} && ${canvas('BoardModel')}`);
  assert.deepEqual(await ev('window.commands'), []);
  assert.equal(await ev("JSON.parse(localStorage.getItem('jsbsim-multi-model-slots-v1'))['05']"), 'BoardModel');
  await ev("sessionStorage.setItem('board', JSON.stringify(window.board))");
  await ui.send('Page.reload');
  await until(`${instance('05')} && ${canvas('BoardModel')} && document.querySelector('.sim-target-status')?.classList.contains('online')`);
  assert.equal(await ev(`Boolean(${dialog})`), false);
  assert.deepEqual(await ev('window.reads'), []);

  await ev(`sessionStorage.setItem('seedInstance','01');
    sessionStorage.setItem('board', JSON.stringify({instance_id:'01', model:'BoardModel', state:'running', age_ms:20}));`);
  await ui.send('Page.reload');
  await until(`${dialog}?.textContent.includes('实例 01 · DesktopModel')`);
  await click(button('以上位机为准并运行'));
  await until('window.confirmRunning');
  assert.deepEqual(await ev('window.commands'), [{ command: 'sim_start', args: { model: 'DesktopModel' } }]);
  assert.equal(await ev('window.board.model'), 'BoardModel');
  assert.ok(await ev("document.querySelector('.sim-primary-action').disabled"));
  await ev('window.confirmRunning()');
  await until("window.board.model === 'DesktopModel' && !document.querySelector('.sim-primary-action').disabled");
  assert.equal(await ev("JSON.parse(localStorage.getItem('jsbsim-multi-model-slots-v1'))['01']"), 'DesktopModel');
  assert.ok(await ev(`!${dialog} && ${instance('01')} && Boolean(${canvas('DesktopModel')})`));

  await ev(`sessionStorage.setItem('seedInstance','02');
    sessionStorage.setItem('board', JSON.stringify({instance_id:'02', model:'BoardModel', state:'running', age_ms:20}));`);
  await ui.send('Page.reload');
  await until(`${dialog}?.textContent.includes('实例 02 · BoardModel')`);
  await click(button('以上位机为准并运行'));
  await until('window.commands.length === 1');
  assert.deepEqual(await ev('window.commands'), [{ command: 'sim_instance_control', args: { instanceId: '02', action: 'start', model: 'DesktopModel' } }]);
  assert.ok(await ev("document.querySelector('.sim-primary-action').disabled"));
  await ev("window.board.model = 'DesktopModel'");
  await until(`!${dialog} && ${instance('02')} && !document.querySelector('.sim-primary-action').disabled`);
  assert.ok(await ev(`Boolean(${canvas('DesktopModel')})`));
  console.log('Startup instance sync adopts a fresh simulator instance or runs the restored desktop model after explicit choice.');
} finally {
  await ui.close();
}
