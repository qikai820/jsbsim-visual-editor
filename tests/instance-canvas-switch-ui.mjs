import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const setup = `
  localStorage.setItem('jsbsim-language', 'zh-CN');
  localStorage.setItem('jsbsim-hud-visible', 'false');
  localStorage.setItem('jsbsim-multi-model-slots-v1', JSON.stringify({
    '01': 'Primary', '02': 'F450', '03': 'XCD20_FlightIdentified', '04': '',
  }));
  window.__modelReads = [];
  window.__modelChecks = [];
  window.__alerts = [];
  window.alert = message => window.__alerts.push(message);
  window.confirm = () => true;

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback() { return 1; },
    unregisterCallback() {},
    async invoke(command, args = {}) {
      if (command === 'plugin:event|listen') return 1;
      if (command === 'get_sim_status' || command === 'sim_status') {
        return { external: true, connected: true, state: 'stopped' };
      }
      if (command === 'sim_list_models') return { models: [] };
      if (command === 'sim_list_instances') return [];
      if (command === 'telemetry_record_status') return { recording: false, written: 0, dropped: 0 };
      if (command === 'ftp_download_sim_config') return { content: '{}' };
      if (command === 'ftp_download_xml') return {
        content: args.path.endsWith('.pwm.xml') ? '<pwm_inputs/>' : '<serial_outputs/>',
      };
      if (command === 'open_checked_editor_model') {
        window.__modelChecks.push(args.model);
        if (window.__nshTimeout) throw 'NSH response timed out';
        return null;
      }
      if (command !== 'load_aircraft') return null;

      const name = args.aircraftId;
      window.__modelReads.push(name);
      if (window.__holdModel === name) {
        await new Promise((resolve, reject) => { window.__modelRead = { resolve, reject }; });
      }
      const path = 'aircraft/' + name + '/' + name + '.xml';
      const xml = '<fdm_config name="' + name + '"/>';
      return {
        aircraft: { name, version: '2.0', release: 'PRODUCTION' },
        nodes: [{
          id: name + '-gear', type: 'aircraftComponent',
          position: { x: name === 'XCD20_FlightIdentified' ? 18000 : 0, y: 40 },
          data: { componentType: 'landing_gear', label: name, params: {} },
        }],
        preserveLayout: true, edges: [], subFiles: [],
        xmlFiles: [{ id: 'main:' + path, path, category: 'main', originalXml: xml, currentXml: xml, dirty: false }],
        sourceXml: xml, referenceFiles: [],
      };
    },
  };
`;

const ui = await uiBrowser(`
  import './src/main';
  import { useFlowStore } from './src/store/flowStore';
  window.__flow = useFlowStore;
`, { port: 5399, setup });
const { ev, until, click } = ui;
const instanceButton = "document.querySelector('[data-menu-trigger=instance]')";
const node = model => `document.querySelector('.aircraft-flow-pane [data-id="${model}-gear"]')`;
const selected = id => `${instanceButton}?.ariaLabel.endsWith('实例 ${id}')`;
const option = id => `[...document.querySelectorAll('.editor-instance-dropdown [role=menuitem]')]
  .find(button => button.querySelector('strong')?.textContent === '${id}')`;
const fleetEditor = "[...document.querySelectorAll('.multi-sim-header-actions button')].find(button => button.textContent === '模型编辑')";
const model03 = 'XCD20_FlightIdentified';
const sceneSelect = "document.querySelector('.scene-aircraft-select')";

async function visitScene(id, target = id) {
  await ev("document.querySelector('.workspace-menu-trigger').click()");
  const scene = "[...document.querySelectorAll('#toolbar-menu-workspace button')].find(button => button.textContent.trim() === '飞行视景')";
  await until(scene);
  await click(scene);
  await until(`${sceneSelect}?.value === '${id}'`);
  if (target !== id) {
    await ev(`${sceneSelect}.value = '${target}'; ${sceneSelect}.dispatchEvent(new Event('change', { bubbles: true }))`);
    await until(`${sceneSelect}.value === '${target}'`);
  }
  await click("document.querySelector('.scene-breadcrumb button')");
  await until(`${instanceButton} || window.__alerts.length`);
  assert.deepEqual(await ev('window.__alerts'), [], 'Leaving Flight Scene must not block on a modal');
}

async function select(id) {
  if (!(await ev(`Boolean(${option(id)})`))) await ev(`${instanceButton}.click()`);
  await until(`${option(id)}?.disabled === false`);
  await click(option(id));
}

async function expectCanvas(id, model) {
  await until(`${selected(id)} && ${node(model)}?.getBoundingClientRect().width > 0`);
  assert.deepEqual(await ev(`[...document.querySelectorAll('.aircraft-flow-pane .react-flow__node')].map(element => element.dataset.id)`),
    [model + '-gear']);
  await until(`(() => {
    const pane = document.querySelector('.aircraft-flow-pane').getBoundingClientRect();
    const box = ${node(model)}.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    return x > pane.left && x < pane.right && y > pane.top && y < pane.bottom;
  })()`);
}

try {
  await until(selected('01'));
  await ev('window.__nshTimeout = true');
  await visitScene('01');
  assert.deepEqual(await ev('window.__modelChecks'), []);
  await ev('window.__nshTimeout = false');
  await select('02');
  await expectCanvas('02', 'F450');

  await ev('window.__nshTimeout = true; window.__modelChecks = []');
  await ev(`window.__flow.getState().onNodesChange([
    { type: 'position', id: 'F450-gear', position: { x: 123, y: 45 }, dragging: false }
  ])`);
  await visitScene('02');
  await expectCanvas('02', 'F450');
  assert.deepEqual(await ev('window.__flow.getState().nodes[0].position'), { x: 123, y: 45 });
  assert.deepEqual(await ev('window.__modelChecks'), []);
  await visitScene('02', '01');
  await expectCanvas('02', 'F450');
  assert.deepEqual(await ev('window.__flow.getState().nodes[0].position'), { x: 123, y: 45 });
  assert.deepEqual(await ev('window.__modelChecks'), ['Primary']);
  await until("document.querySelector('.model-sync-error')?.textContent.includes('NSH response timed out')");
  await ev('window.__nshTimeout = false');
  await visitScene('02', '01');
  await expectCanvas('01', 'Primary');
  await until("!document.querySelector('.model-sync-error')");
  await select('02');
  await expectCanvas('02', 'F450');

  await ev(`window.__holdModel = '${model03}'`);
  await select('03');
  await until('window.__modelRead');
  await expectCanvas('02', 'F450');
  await ev("window.__modelRead.reject(new Error('FTP unavailable'))");
  await until("window.__alerts.at(-1)?.includes('FTP unavailable')");
  await expectCanvas('02', 'F450');

  await ev('window.__holdModel = null; window.__modelRead = null');
  await select('03');
  await expectCanvas('03', model03);
  await until("localStorage.getItem('jsbsim-editor-instance') === '03'");
  await ui.send('Page.reload');
  await until('window.__modelReads?.length === 0');
  await expectCanvas('03', model03);
  assert.deepEqual(await ev('window.__modelReads'), []);

  const sceneUrl = await ev("location.origin + location.pathname + '?workspace=scene'");
  await ui.send('Page.navigate', { url: sceneUrl });
  await until(`${sceneSelect}?.value === '03'`);
  await ev(`window.__nshTimeout = true;
    document.querySelector('.workspace-menu-trigger').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await expectCanvas('03', model03);
  assert.deepEqual(await ev('window.__modelChecks'), []);
  await ev('window.__nshTimeout = false');

  await ev("document.querySelector('.workspace-menu-trigger').click()");
  await click("[...document.querySelectorAll('#toolbar-menu-workspace button')].find(button => button.textContent.trim() === '多机仿真')");
  await until(fleetEditor);
  await ev("[...document.querySelectorAll('.fleet-list-card')].find(button => button.ariaLabel.startsWith('实例 01，')).click()");
  await ev("window.__holdModel = 'Primary'");
  await click(fleetEditor);
  await until('window.__modelRead');
  assert.ok(await ev(`Boolean(${fleetEditor})`), 'The fleet remains visible while the canvas loads');
  await ev('window.__modelRead.resolve()');
  await expectCanvas('01', 'Primary');

  await select('04');
  await until(`${selected('04')} && !document.querySelector('.aircraft-flow-pane .react-flow__node')`);
  console.log('Scene exit keeps local edits without rechecking the model. Instance switching, failed loads and reloads preserve the expected canvas.');
} finally {
  await ui.close();
}
