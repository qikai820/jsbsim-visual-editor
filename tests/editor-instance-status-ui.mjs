import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const setup = `
  localStorage.setItem('jsbsim-language', 'zh-CN');
  localStorage.setItem('jsbsim-display-scale', '1');
  localStorage.setItem('jsbsim-hud-visible', 'false');
  localStorage.setItem('jsbsim-multi-model-slots-v1', JSON.stringify({
    '01': 'Primary', '02': 'F450', '03': 'F450_PX4', '09': 'VoliroT',
  }));
  localStorage.setItem('jsbsim-last-simulation-target', JSON.stringify({ script: 'old.xml', model: 'OldModel' }));
  localStorage.setItem('jsbsim-multi-initial-overrides-v1', JSON.stringify({
    '02': { latitudeDeg: 34, longitudeDeg: 109, altitudeM: 100, rollDeg: 0, pitchDeg: 0, yawDeg: 12 },
  }));
  localStorage.setItem('jsbsim-multi-network-overrides-v1', JSON.stringify({
    '02': { input: { ip: '192.0.2.5', port: '14600' }, sensor: null, gps: null, usbPort: 7 },
  }));
  const primary = window.__primary = { instance_id: '01', state: 'running', model: 'Primary' };
  window.__snapshots = {
    '02': { instance_id: '02', state: 'stopped', model: 'F450', age_ms: 20, tree_generation: 1 },
    '09': { instance_id: '09', state: 'fault', model: 'VoliroT', error: 'load_exception', age_ms: 20,
      capture_monotonic_us: 100 },
  };
  window.__controls = [];
  window.__idleUsbConfigs = [];
  window.__instanceFdmPolls = 0;
  window.__boardConnected = true;
  window.confirm = () => true;
  const callbacks = new Map(), events = new Map();
  let nextId = 0;
  window.__emit = (event, payload) => {
    for (const [id, handler] of events.get(event) || []) callbacks.get(handler)?.({ event, id, payload });
  };
  window.__events = events;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback(callback) { callbacks.set(++nextId, callback); return nextId; },
    unregisterCallback(id) { callbacks.delete(id); },
    async invoke(command, args = {}) {
      if (command === 'plugin:event|listen') {
        if (!events.has(args.event)) events.set(args.event, new Map());
        events.get(args.event).set(++nextId, args.handler);
        return nextId;
      }
      if (command === 'plugin:event|unlisten') { events.get(args.event)?.delete(args.eventId); return; }
      if (command === 'get_sim_status') return { connected: window.__boardConnected, latest: primary };
      if (command === 'px4_router_sync_idle_usb') { window.__idleUsbConfigs.push(args.ports); return null; }
      if (command === 'sim_status') {
        const instance = window.__snapshots[args.instanceId];
        if (args.instanceId === '02') window.__instanceFdmPolls++;
        const instanceFdm = instance && { ageMs: instance.age_ms, state: instance.state, model: instance.model,
          treeGeneration: instance.tree_generation, timestamp: instance.timestamp,
          fdmRunMs: instance.fdm_run_ms, fdmWindow: instance.fdmWindow };
        return { external: true, connected: window.__boardConnected,
          running: primary.state === 'running' || primary.state === 'paused', paused: primary.state === 'paused',
          state: primary.state, model: primary.model, healthAgeMs: 20, fdmRunMs: primary.state === 'running' ? 1.25 : 0,
          instanceFdm };
      }
      if (command === 'sim_instance_snapshot') {
        if (args.instanceId === '02' && window.__deferSnapshot) {
          await new Promise(resolve => { window.__completeSnapshot = resolve; });
        }
        const snapshot = window.__snapshots[args.instanceId];
        return snapshot ? { ...snapshot } : null;
      }
      if (command === 'load_aircraft') {
        const name = args.aircraftId;
        return { aircraft: { name }, nodes: [], edges: [], subFiles: [], xmlFiles: [],
          sourceXml: '<fdm_config name="' + name + '"/>', referenceFiles: [] };
      }
      if (command === 'ftp_download_sim_config') return { content: '{}' };
      if (command === 'ftp_download_model' && args.model === window.__serialHilModel) {
        const serial = ' transport="SERIAL" device="/dev/ttyACM0" baud="921600" port="14560"';
        return { model: args.model, xml: '<fdm_config><input name="PX4" type="HIL_ACTUATOR_CONTROLS"' + serial + '/>' +
          '<output name="PX4" type="HIL_SENSOR"' + serial + '/><output name="PX4" type="HIL_GPS"' + serial + '/></fdm_config>', source: 'test' };
      }
      if (command === 'ftp_download_model') return { model: args.model, xml:
        '<fdm_config name="' + args.model + '">' +
        '<input name="0.0.0.0" type="HIL_ACTUATOR_CONTROLS" port="14560"/>' +
        '<output name="PX4" type="HIL_SENSOR" host="192.0.2.10" port="14560"/>' +
        '<output name="PX4" type="HIL_GPS" host="192.0.2.10" port="14560"/>' +
        '</fdm_config>', source: 'test' };
      if (command === 'ftp_download_script') return {
        xml: '<runscript name="Old"><use aircraft="OldModel"/></runscript>',
      };
      if (command === 'ftp_download_xml') return {
        content: args.path.endsWith('.pwm.xml') ? '<pwm_inputs/>' : '<serial_outputs/>',
      };
      if (command === 'sim_list_models') return { models: [] };
      if (command === 'sim_list_tests') return { tests: [] };
      if (command === 'telemetry_record_status') return { recording: false, written: 0, dropped: 0 };
      if (command === 'sim_instance_control') {
        window.__controls.push({ command, args });
        if (window.__rejectModelPorts && args.network?.modelPorts) {
          throw '当前仿真机固件缺少实例原始端口支持。请升级固件后按模型原配置启动。';
        }
        return { sent: true, instance_id: args.instanceId };
      }
      if (/^sim_(start|stop|pause|resume|restart)$/.test(command)) {
        window.__controls.push({ command, args });
        return { running: true, model: args.model };
      }
      if (command === 'plugin:window|is_maximized') return false;
      if (command === 'plugin:window|inner_size') return { width: innerWidth, height: innerHeight };
      if (command === 'plugin:window|scale_factor') return 1;
      return null;
    },
  };
`;

const ui = await uiBrowser("import './src/main';", { port: 5398, setup });
const { ev, until, click } = ui;
const status = "document.querySelector('.sim-runtime-metrics')";
const statusTrigger = `${status}.querySelector('.sim-metric-trigger')`;
const primaryControls = "document.querySelector('.sim-split-trigger[aria-label]')";
const run = `${primaryControls}.querySelector('.sim-primary-action')`;
const dropdown = `${primaryControls}.querySelector('.sim-dropdown-toggle')`;
const details = "document.querySelector('#board-status-popover')";
const fdm = "document.querySelector('.sim-metric-fdm b')";
const menuButton = text => `[...document.querySelectorAll('.sim-dropdown button')]
  .find(button => button.textContent.includes(${JSON.stringify(text)}))`;
const toolbarShape = `[...document.querySelector('.sim-menu-wrap').children].map(el => el.classList[0])`;

async function selectSlot(id) {
  await click("document.querySelector('[data-menu-trigger=instance]')");
  await click(`[...document.querySelectorAll('.editor-instance-dropdown [role=menuitem]')]
    .find(button => button.querySelector('strong')?.textContent === '${id}')`);
}

async function expectStatus(id, state) {
  await until(`${status}?.title.startsWith('实例 ${id} · ${state}，')`);
}

async function expectCommands(count) {
  await until(`window.__controls.length === ${count}`);
  return ev('window.__controls.at(-1)');
}

async function startWithInstanceSettings(id) {
  if (!await ev("!!document.querySelector('.sim-dropdown')")) await click(dropdown);
  const item = menuButton(`按实例 ${id} 配置启动`);
  await until(item);
  await click(item);
}

async function report02(state, generation = 2) {
  await ev(`Object.assign(window.__snapshots['02'], { state: '${state}', tree_generation: ${generation} })`);
}

async function openScene() {
  await ev("document.querySelector('.workspace-menu-trigger').click()");
  const item = "[...document.querySelectorAll('#toolbar-menu-workspace button')].find(button => button.textContent.trim() === '飞行视景')";
  await until(item);
  await click(item);
  await until("document.querySelector('.scene-aircraft-select') && window.__events.get('scene-frames')?.size");
}

async function configureHil(id, inherited, ports) {
  if (!await ev("!!document.querySelector('.sim-dropdown')")) await click(dropdown);
  const entry = menuButton(`实例 ${id} HIL 端口`);
  await until(entry);
  await click(entry);
  const dialog = `document.querySelector('.sim-config-dialog')`;
  await until(`${dialog}?.querySelector('.sim-config-override h3')?.textContent === 'HIL 输入与输出'`);
  const inputs = `${dialog}.querySelectorAll('.multi-sim-hil-row input[inputmode=numeric]')`;
  await until(`${inputs}.length === 3`);
  assert.equal(await ev(`${dialog}.querySelector('.sim-config-instance-picker select').value`), id);
  assert.deepEqual(await ev(`Array.from(${inputs}, field => field.value)`), [inherited, inherited, inherited]);
  await click(`${dialog}.querySelector('.multi-sim-override-toggle input')`);
  for (const [index, value] of ports.entries()) {
    await ev(`(() => {
      const field = ${inputs}[${index}];
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '${value}');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  }
  await click(`[...${dialog}.querySelectorAll('button')].find(button => button.textContent.trim() === '保存实例 ${id} 覆盖')`);
  await until(`${dialog}.querySelector('.multi-sim-hil-success')?.textContent.includes('${id}')`);
  const key = 'jsbsim-multi-network-overrides-v1';
  const stored = await ev(`JSON.parse(localStorage.getItem('${key}'))`);
  assert.deepEqual(stored[id], {
    input: { ip: '0.0.0.0', port: ports[0] },
    sensor: { ip: '192.0.2.10', port: ports[1] },
    gps: { ip: '192.0.2.10', port: ports[2] },
  });
  assert.deepEqual(stored['02'], { input: { ip: '192.0.2.5', port: '14600' }, sensor: null, gps: null, usbPort: 7 });
  await click(`${dialog}.querySelector('button[aria-label="关闭"]')`);
  await until(`!${dialog}`);
  return stored[id];
}

try {
  await until(`${primaryControls} && ${status}?.title.includes('Primary')`);
  await until('window.__idleUsbConfigs.length > 0');
  const idleUsb = await ev('window.__idleUsbConfigs[0]');
  assert.equal(idleUsb.length, 32);
  assert.equal(idleUsb[1], 8, 'saved instance 02 uses ttyACM7 even when the model is stopped');
  assert.equal(idleUsb.filter(Boolean).length, 1, 'no USB port is guessed for other instances');
  await until(`${fdm}?.textContent === '1250 µs'`);
  const shape = await ev(toolbarShape);
  await selectSlot('02');
  await expectStatus('02', '已停止');
  assert.deepEqual(await ev(toolbarShape), shape);
  assert.equal(await ev("Boolean(document.querySelector('.sim-target-status'))"), false);
  await click(statusTrigger);
  await until(`${details}?.querySelector('.history-plot')`);
  assert.match(await ev(`${status}.title`), /仿真机已连接，仿真目标 F450/);
  assert.doesNotMatch(await ev(`${details}.textContent`), /实例 02|仿真目标|仿真机|F450|Primary/);
  await click(statusTrigger);

  await ev("window.__snapshots['02'].age_ms = 3000");
  await expectStatus('02', '遥测延迟');
  assert.equal(await ev(`${run}.disabled`), false, 'an idle slot can start while board telemetry is online');
  await ev("window.__snapshots['02'].age_ms = 11000");
  await expectStatus('02', '未连接');
  await ev('window.__boardConnected = false');
  await until(`${run}.disabled && ${run}.title === '等待仿真机连接'`);
  await ev('window.__boardConnected = true');
  await until(`!${run}.disabled`);
  await startWithInstanceSettings('02');
  const start02 = await expectCommands(1);
  assert.deepEqual(start02, { command: 'sim_instance_control', args: {
    instanceId: '02', action: 'start', model: 'F450',
    initial: { latitudeDeg: 34, longitudeDeg: 109, altitudeM: 100, rollDeg: 0, pitchDeg: 0, yawDeg: 12 },
    network: { input: { ip: '192.0.2.5', port: '14600' }, sensor: null, gps: null },
  }});
  await expectStatus('02', '正在启动');
  assert.ok(await ev(`${run}.disabled`));
  // Returning to the same slot keeps its outstanding command and cannot start it again.
  await selectSlot('03');
  await expectStatus('03', '待接入');
  await selectSlot('02');
  await expectStatus('02', '正在启动');
  assert.ok(await ev(`${run}.disabled`));
  await ev("window.__snapshots['02'].age_ms = 20");
  await report02('running');
  await expectStatus('02', '运行中');
  await until(`${fdm}?.textContent === '--'`);
  await ev(`window.__primary.state = 'stopped';
    Object.assign(window.__snapshots['02'], { fdm_run_ms: 0.42, timestamp: 15.24 });`);
  await until(`${fdm}?.textContent === '420 µs'`);
  const stopwatch = "document.querySelector('.sim-metric-fdm')";
  assert.match(await ev(`${stopwatch}.title`), /参考刻度 2500 µs/);
  await ev(`window.__snapshots['02'].properties = { '/02/jsbsim/simulation/dt': 0.002 }`);
  await until(`${stopwatch}.title.includes('仿真步长 2000 µs')`);
  assert.equal(await ev(`parseFloat(${stopwatch}.querySelector('[stroke-dasharray]').getAttribute('stroke-dasharray'))`), .21);
  await click(stopwatch);
  await until("document.querySelector('.history-line')?.getAttribute('d')?.includes('M')");
  await until("document.querySelector('.history-readings')?.textContent.includes('420 µs')");
  assert.match(await ev("document.querySelector('.history-readings').textContent"), /周期采样/);
  await click(stopwatch);
  await ev("window.__primary.state = 'running'");
  await ev("window.__snapshots['02'].age_ms = 3000");
  await expectStatus('02', '遥测延迟');
  await until(`${fdm}?.textContent === '--'`);
  await ev("window.__snapshots['02'].age_ms = 20");
  await expectStatus('02', '运行中');
  await until(`${fdm}?.textContent === '420 µs'`);
  await click(dropdown);
  assert.equal(await ev("Boolean(document.querySelector('.sim-dropdown-header .sim-status-dot'))"), false);
  assert.ok(await ev(`${menuButton('脚本选择')}.disabled`));
  await click(menuButton('暂停'));
  assert.deepEqual(await expectCommands(2), { command: 'sim_instance_control', args: { instanceId: '02', action: 'pause' } });
  await report02('paused');
  await expectStatus('02', '已暂停');
  await until(`${fdm}?.textContent === '--'`);
  await ev("window.__snapshots['02'].age_ms = 3000");
  await expectStatus('02', '遥测延迟');
  assert.equal(await ev(`${run}.textContent.trim()`), '发送停止');
  assert.equal(await ev(`${run}.disabled`), false);
  await ev("window.__snapshots['02'].age_ms = 20");
  await expectStatus('02', '已暂停');
  await click(run);
  assert.deepEqual(await expectCommands(3), { command: 'sim_instance_control', args: { instanceId: '02', action: 'resume' } });
  await report02('running');
  await expectStatus('02', '运行中');
  await ev(`window.__snapshots['02'].fdmWindow = { sequence: 0, samples: 0, averageMs: 0, maxMs: 0 }`);
  await until(`${fdm}?.textContent === '--'`);
  await ev(`window.__snapshots['02'].fdmWindow = { sequence: 1, samples: 30, averageMs: 0.6, maxMs: 6.1 }`);
  await until(`${fdm}?.textContent === '600 µs'`);
  await click(stopwatch);
  await until("document.querySelectorAll('.history-line').length === 2");
  assert.match(await ev("document.querySelector('.history-readings').textContent"), /窗口峰值.*6100 µs/);
  await click("document.querySelector('.history-overview')");
  await until("document.querySelector('.sim-performance-chart .fdm-peak')?.getAttribute('points')");
  const polls = await ev(`window.__snapshots['02'].timestamp = 16; window.__instanceFdmPolls`);
  await until(`window.__instanceFdmPolls >= ${polls + 2}`);
  await ev(`window.__snapshots['02'].fdmWindow = { sequence: 2, samples: 10, averageMs: 0.9, maxMs: 1.1 }`);
  const chartStats = "Array.from(document.querySelectorAll('.sim-performance-stats b'), node => node.textContent)";
  await until(`${chartStats}[0] === '675 µs'`);
  assert.deepEqual(await ev(chartStats), ['675 µs', '6100 µs', '600 µs']);
  await click("document.querySelector('.sim-performance-close')");
  await click(stopwatch);
  await click(dropdown);
  await click(menuButton('重新运行'));
  assert.deepEqual(await expectCommands(4), start02);
  await expectStatus('02', '正在重新运行');
  await ev(`Object.assign(window.__snapshots['02'], { state: 'running', tree_generation: 3, timestamp: 0.12,
    fdmWindow: { sequence: 1, samples: 40, averageMs: 0.3, maxMs: 0.5 } });`);
  await expectStatus('02', '运行中');
  await until(`${fdm}?.textContent === '300 µs'`);
  await click(stopwatch);
  await click("document.querySelector('.history-overview')");
  await until(`${chartStats}[0] === '300 µs'`);
  assert.deepEqual(await ev(chartStats), ['300 µs', '500 µs', '300 µs']);
  await click("document.querySelector('.sim-performance-close')");
  await click(stopwatch);
  await click(run);
  assert.deepEqual(await expectCommands(5), { command: 'sim_instance_control', args: { instanceId: '02', action: 'stop' } });
  await report02('stopped', 3);
  await expectStatus('02', '已停止');
  await ev("window.__snapshots['02'].age_ms = 3000");
  await expectStatus('02', '遥测延迟');
  await ev("window.__snapshots['02'].age_ms = 11000");
  await expectStatus('02', '未连接');
  await selectSlot('03');
  await expectStatus('03', '待接入');

  await ev('window.__deferSnapshot = true');
  await selectSlot('02');
  await until('window.__completeSnapshot');
  await selectSlot('09');
  await expectStatus('09', '故障');
  await ev('window.__completeSnapshot()');
  await click(statusTrigger);
  await until(`${details}?.textContent.includes('load_exception')`);
  await click(statusTrigger);
  await ev("window.__snapshots['09'].age_ms = 11000");
  await expectStatus('09', '未连接');
  await startWithInstanceSettings('09');
  const start09 = { command: 'sim_instance_control', args: {
    instanceId: '09', action: 'start', model: 'VoliroT',
  }};
  assert.deepEqual(await expectCommands(6), start09);
  await expectStatus('09', '正在启动');
  await ev("Object.assign(window.__snapshots['09'], {age_ms: 20, capture_monotonic_us: 200})");
  await until("document.querySelector('.sim-dropdown .sim-error')?.textContent === 'load_exception'");
  await until(`!${run}.disabled`);
  await startWithInstanceSettings('09');
  assert.deepEqual(await expectCommands(7), start09);
  await ev("Object.assign(window.__snapshots['09'], {state: 'running', error: ''})");
  await expectStatus('09', '运行中');
  assert.equal(await ev('window.__primary.state'), 'running');

  await selectSlot('01');
  await until(`${primaryControls}?.textContent.includes('停止') && ${status}?.title.includes('仿真机已连接')`);
  await ev("window.__primary.state = 'stopped'");
  await until(`${run}.textContent.includes('开始')`);
  await click(run);
  assert.deepEqual(await expectCommands(8), { command: 'sim_start', args: { model: 'Primary' } });
  assert.equal(await ev("window.__snapshots['09'].state"), 'running');

  // Supply a stale pose that disagrees with the fresh lifecycle report.
  await ev("window.__deferSnapshot = false; Object.defineProperty(document, 'hidden', { value: true })");
  await selectSlot('02');
  await ev("Object.assign(window.__snapshots['02'], {age_ms: 20, state: 'running'})");
  await expectStatus('02', '运行中');
  await openScene();
  assert.equal(await ev("Boolean(document.querySelector('.scene-toolbar :is(.scene-state, .scene-pause-toggle)'))"), false);
  const sceneState = "document.querySelector('.scene-aircraft-list button.selected small')";
  const scenePause = "document.querySelector('.scene-more-pause-action')";
  const pauseFromMore = async () => {
    await click("document.querySelector('.scene-more > summary')");
    await click(scenePause);
  };
  const sceneSelect = "document.querySelector('.scene-aircraft-select')";
  const expectSceneState = label => until(`${sceneState}?.textContent.trim() === '${label}'`);
  assert.equal(await ev(`${sceneSelect}.value`), '02');
  await ev(`window.__emit('scene-frames', ['01','02','03','09'].map((instance_id,i) => ({
    instance_id, model:'f450_usb', age_ms:i===1?6500:10, state:['stopped','stopped','running','paused'][i], tree_generation:5,
    timestamp:0, latitude_deg:34, longitude_deg:109, altitude_m:100, roll_deg:0, pitch_deg:0, yaw_deg:0
  })))`);
  await until(`${sceneSelect}.querySelector('option[value="03"]').textContent === '03 · f450_usb'`);
  assert.deepEqual(await ev(`Array.from(${sceneSelect}.options, o => o.textContent)`),
    ['01 · Primary','02 · F450','03 · f450_usb','09 · f450_usb']);
  for (const selector of ['.scene-aircraft-list .selected b', '.scene-viewport-caption span', '.scene-inspector header strong']) {
    assert.equal(await ev(`document.querySelector('${selector}').textContent`), '02 · F450');
  }
  await ev(`window.__emit('scene-frames', [{instance_id:'02', model:'F450', state:'stopped', age_ms:5000,
    timestamp:1, latitude_deg:34, longitude_deg:109, altitude_m:100, roll_deg:0, pitch_deg:0, yaw_deg:0}])`);
  await until("document.querySelector('.scene-stale')?.textContent.includes('位姿遥测已过期')");
  await expectSceneState('运行中');
  assert.equal(await ev(`Boolean(${sceneState}.querySelector('i'))`), false);
  await expectStatus('02', '运行中');
  await pauseFromMore();
  assert.deepEqual(await expectCommands(9), { command: 'sim_instance_control', args: { instanceId: '02', action: 'pause' } });
  await report02('paused');
  await expectSceneState('已暂停');
  await expectStatus('02', '已暂停');
  await pauseFromMore();
  assert.deepEqual(await expectCommands(10), { command: 'sim_instance_control', args: { instanceId: '02', action: 'resume' } });
  await report02('running');
  await expectSceneState('运行中');

  await ev("window.__snapshots['02'].age_ms = 30 * 60 * 1000");
  await expectSceneState('未连接');
  await expectStatus('02', '未连接');
  assert.ok(await ev("document.querySelector('.scene-stale')?.textContent.includes('实例 02 · 未连接')"));
  assert.equal(await ev(`${primaryControls}.classList.contains('active')`), false);
  assert.equal(await ev(`${run}.textContent.trim()`), '发送停止');
  assert.equal(await ev(`${scenePause}.disabled`), true);
  await click(run);
  assert.deepEqual(await expectCommands(11), { command: 'sim_instance_control', args: { instanceId: '02', action: 'stop' } });
  await ev("Object.assign(window.__snapshots['02'], {age_ms: 20, state: 'stopped'})");
  await expectSceneState('已停止');
  assert.equal(await ev(`${run}.textContent.trim()`), '▶ 开始');

  await ev("Object.assign(window.__snapshots['09'], {state:'fault', error:'load_exception'})");
  await ev(`${sceneSelect}.value = '09'; ${sceneSelect}.dispatchEvent(new Event('change', { bubbles: true }))`);
  await expectSceneState('故障');
  await expectStatus('09', '故障');
  assert.equal(await ev(`${scenePause}.disabled`), true);
  await click("document.querySelector('.scene-breadcrumb button')");
  await expectStatus('09', '故障');
  await selectSlot('01');
  await expectStatus('01', '已停止');
  await openScene();
  assert.equal(await ev(`${sceneSelect}.value`), '01');
  await expectSceneState('已停止');
  await expectStatus('01', '已停止');
  assert.equal(await ev(`${scenePause}.disabled`), true);
  assert.equal(await ev('window.__controls.length'), 11);

  await click("document.querySelector('.scene-breadcrumb button')");
  await ev("window.__snapshots['09'].state = 'stopped'");
  await selectSlot('09');
  await expectStatus('09', '已停止');
  const network09 = await configureHil('09', '14568', ['14560', '14561', '14562']);
  await startWithInstanceSettings('09');
  assert.deepEqual(await expectCommands(12), { command: 'sim_instance_control', args: {
    instanceId: '09', action: 'start', model: 'VoliroT', network: network09,
  }});
  await ev("Object.assign(window.__snapshots['09'], { state: 'running', tree_generation: 2 })");
  await expectStatus('09', '运行中');

  await openScene();
  await ev(`${sceneSelect}.value = '01'; ${sceneSelect}.dispatchEvent(new Event('change', { bubbles: true }))`);
  await expectStatus('01', '已停止');
  const network01 = await configureHil('01', '14560', ['14610', '14611', '14612']);
  await startWithInstanceSettings('01');
  const primaryWithOverride = { command: 'sim_instance_control', args: {
    instanceId: '01', action: 'start', model: 'Primary', network: network01,
  }};
  assert.deepEqual(await expectCommands(13), primaryWithOverride);
  await ev("window.__primary.state = 'running'; window.__snapshots['01'] = { ...window.__primary, age_ms: 20, tree_generation: 3 }");
  await expectStatus('01', '运行中');
  await click(dropdown);
  await click(menuButton('重新运行'));
  assert.deepEqual(await expectCommands(14), primaryWithOverride);
  await expectStatus('01', '正在重新运行');
  await ev("window.__snapshots['01'].tree_generation = 4");
  await expectStatus('01', '运行中');

  await click("document.querySelector('.scene-breadcrumb button')");
  await selectSlot('03');
  await expectStatus('03', '待接入');
  const network03 = await configureHil('03', '14562', ['14562', '14563', '14564']);
  await ev("window.__serialHilModel = 'F450_PX4'");
  await click(dropdown);
  await click(menuButton('实例 03 HIL 端口'));
  const serialDialog = "document.querySelector('.sim-config-dialog')";
  await until(`${serialDialog}?.querySelector('.multi-sim-usb code')?.textContent === '/dev/ttyACM0'`);
  assert.equal(await ev(`${serialDialog}.querySelector('.multi-sim-error, .multi-sim-override-toggle, .multi-sim-usb select')`), null);
  assert.deepEqual(await ev("JSON.parse(localStorage.getItem('jsbsim-multi-network-overrides-v1'))['03']"), network03);
  await click(`${serialDialog}.querySelector('button[aria-label="关闭"]')`);
  await until(`!${serialDialog}`);
  await ev('window.__serialHilModel = null');
  await click(run);
  const base03 = { command: 'sim_instance_control', args: { instanceId: '03', action: 'start', model: 'F450_PX4', network: { modelPorts: true } } };
  assert.deepEqual(await expectCommands(15), base03);
  await ev("window.__snapshots['03'] = {instance_id:'03', state:'running', model:'F450_PX4', age_ms:20, tree_generation:1}");
  await expectStatus('03', '运行中');
  assert.equal(await ev('window.__primary.model'), 'Primary');
  assert.equal(await ev('window.__primary.state'), 'running');
  assert.equal(await ev(`JSON.parse(localStorage.getItem('jsbsim-multi-model-slots-v1'))['01']`), 'Primary');
  assert.deepEqual(await ev(`JSON.parse(localStorage.getItem('jsbsim-multi-network-overrides-v1'))['03']`), network03);
  if (!await ev("!!document.querySelector('.sim-dropdown')")) await click(dropdown);
  await click(menuButton('重新运行'));
  assert.deepEqual(await expectCommands(16), base03);
  await ev("window.__snapshots['03'].tree_generation = 2");
  await expectStatus('03', '运行中');

  await selectSlot('02');
  await expectStatus('02', '已停止');
  await openScene();
  await expectStatus('02', '已停止');
  await click(run);
  assert.deepEqual(await expectCommands(17), { command: 'sim_instance_control', args: { instanceId: '02', action: 'start', model: 'F450', network: { modelPorts: true } } });
  await report02('running');
  assert.equal(await ev(`${sceneSelect}.value`), '02');
  await expectStatus('02', '运行中');

  await report02('stopped');
  await expectStatus('02', '已停止');
  await ev('window.__rejectModelPorts = true');
  await click(run);
  await expectCommands(18);
  const messages = "document.querySelector('.sim-jsbsim-messages')";
  const warning = "document.querySelector('#jsbsim-console-popover .jsbsim-console-event.warning:last-child')";
  await until(`${messages}?.querySelector('.jsbsim-unread-badge')`);
  await click(messages);
  await until(`${warning}?.querySelector('strong').textContent === '固件缺少实例原始端口支持'`);
  assert.equal(await ev(`${warning}.querySelector('.jsbsim-console-context').textContent`), '实例 02');
  assert.match(await ev(`${warning}.textContent`), /请升级固件后按模型原配置启动/);
  console.log('Editor and scene keep the selected instance for starts and restarts with model defaults or saved overrides.');
} finally {
  await ui.close();
}
