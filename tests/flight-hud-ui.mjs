// Actual editor entry point with isolated Tauri telemetry and VMON fixtures.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { uiBrowser } from './support/ui-browser.mjs';

const setup = `
  localStorage.setItem('jsbsim-language', 'zh-CN');
  localStorage.setItem('jsbsim-display-scale', '1');
  Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
  localStorage.setItem('jsbsim-available-variables', JSON.stringify(['jsbsim[0]/fcs[0]/flight-rating[0]', 'simulation/sim-time-sec']));
  const latest = { instance_id: '01', model: 'MorphQuad', tree_generation: 4, state: 'running',
    timestamp: 18, latitude_deg: 34, longitude_deg: 109, altitude_m: 138.0744,
    roll_deg: -12, pitch_deg: 6, yaw_deg: 86, airspeed_mps: 12.6556, groundspeed_mps: 11.215,
    vertical_speed_fpm: 236, properties: { '/jsbsim[0]/fcs[0]/flight-rating[0]': 3.5 } };
  const callbacks = new Map(), listeners = new Map(), subscriptions = new Map();
  let nextId = 0, sequence = 0;
  window.__hudSubscriptions = subscriptions;
  window.__hudEmit = (patch) => {
    for (const [id, listener] of listeners) if (listener.event === 'telemetry') {
      listener.callback({ event: 'telemetry', id, payload: { ...latest, ...patch } });
    }
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback(callback) { callbacks.set(++nextId, callback); return nextId; },
    unregisterCallback(id) { callbacks.delete(id); },
    invoke: async (command, args = {}) => {
      if (command === 'plugin:event|listen') {
        listeners.set(++nextId, { event: args.event, callback: callbacks.get(args.handler) });
        return nextId;
      }
      if (command === 'plugin:event|unlisten') { listeners.delete(args.eventId); return; }
      if (command === 'get_sim_status') return { connected: true, latest };
      if (command === 'sim_status') return { external: true, connected: true, running: true, state: 'running' };
      if (command === 'telemetry_record_status') return { recording: false, written: 0, dropped: 0 };
      if (command === 'plugin:window|inner_size') return { width: innerWidth, height: innerHeight };
      if (command === 'plugin:window|scale_factor') return 1;
      if (command === 'plugin:window|is_maximized') return false;
      if (command === 'sim_monitor_subscribe') { subscriptions.set(args.instanceId, args); return; }
      if (command === 'sim_monitor_snapshot') {
        const sub = subscriptions.get(Number(args.instanceId));
        if (!sub?.keys.includes('fcs/flight-rating')) return [];
        return [{ ...latest, timestamp: 18 + ++sequence / 100, monitor: { version: 1, revision: sub.revision, sequence,
          samples: { 'fcs/flight-rating': [7.25, 18 + sequence / 100, false, 'p'] } } }];
      }
      return null;
    },
  };
`;
const entry = `
  import './src/main';
  import { _roots } from '@react-three/fiber';
  window.__hudScene = () => _roots.get(document.querySelector('.flight-hud canvas'))?.store.getState().scene;
`;
const ui = await uiBrowser(entry, { port: 5374, width: 1280, height: 700, setup });
const { ev, until, send, click } = ui;
const hud = "document.querySelector('.flight-hud')";
const button = (name, root = 'document') =>
  `[...${root}.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(name)})`;
const labelledField = (name, kind) =>
  `[...document.querySelectorAll('.flight-hud-editor label')].find(label=>label.firstChild.textContent===${JSON.stringify(name)}).querySelector(${JSON.stringify(kind)})`;
const readLayout = () => ev("JSON.parse(localStorage.getItem('jsbsim-hud-layout-v1'))");
const dataReading = id => `document.querySelector('[data-hud-reading="${id}"]')`;
const defaultSources = ['roll', 'pitch', 'heading', 'airspeed', 'altitude', 'groundSpeed', 'verticalSpeed'];
async function field(expression, text, kind) {
  await ev(`(() => {
    const input = ${expression};
    const prototype = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    input.focus();
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(input, ${JSON.stringify(text)});
    input.dispatchEvent(new Event(${JSON.stringify(kind)}, { bubbles: true }));
    input.blur();
  })()`);
}
async function at(expression) {
  return ev(`(() => { const box = (${expression}).getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
}
async function drag(expression, dx, dy) {
  const start = await at(expression);
  assert.ok(await ev(`(${expression}).contains(document.elementFromPoint(${start.x}, ${start.y}))`), 'Drag handle is visible');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...start });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', buttons: 1, clickCount: 1 });
  for (let step = 1; step <= 5; step++) await send('Input.dispatchMouseEvent', {
    type: 'mouseMoved', x: start.x + dx * step / 5, y: start.y + dy * step / 5, buttons: 1,
  });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: start.x + dx, y: start.y + dy, button: 'left', clickCount: 1 });
}
try {
  await until(`${hud}?.querySelector('[data-hud-reading="roll"] strong')?.textContent === '−12.0'`);
  await until("window.__hudScene()?.getObjectByName('morphquad-detailed-airframe')");
  assert.deepEqual((await readLayout()).readings.map(reading => reading.source), defaultSources);
  const scene = await ev(`(() => {
    const world = window.__hudScene();
    const grid = world.getObjectByName('hud-attitude-grid');
    const body = world.getObjectByName('hud-airframe-pose');
    return { fixed: grid.parent === world && grid.quaternion.w === 1 && body.quaternion.w < 1,
      border: getComputedStyle(document.querySelector('.jsbsim-hud-window')).borderTopWidth,
      titles: ${hud}.querySelectorAll('h1,h2,h3').length };
  })()`);
  assert.deepEqual(scene, { fixed: true, border: '0px', titles: 0 });
  assert.equal(await ev(`${dataReading('heading')}.querySelector('strong').textContent`), '086');
  assert.ok(await ev(`${dataReading('roll')}.getBoundingClientRect().bottom < ${hud}.querySelector('canvas').getBoundingClientRect().top`));
  assert.ok(await ev(`${dataReading('airspeed')}.getBoundingClientRect().top > ${hud}.querySelector('canvas').getBoundingClientRect().bottom`));

  const rollButton = `${dataReading('roll')}.querySelector('button')`;
  const tooltip = `${rollButton}.querySelector('.flight-hud-variable-name')`;
  assert.equal(await ev(`getComputedStyle(${tooltip}).display`), 'none');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...(await at(rollButton)) });
  await until(`getComputedStyle(${tooltip}).display === 'block'`);
  assert.equal(await ev(`${tooltip}.textContent`), '横滚');
  assert.ok(await ev(`${tooltip}.getBoundingClientRect().top >= document.querySelector('.main-content').getBoundingClientRect().top`));

  await click('document.querySelector(\'[data-menu-trigger="view"]\')');
  await click(button('编辑 HUD', "document.querySelector('#toolbar-menu-view')"));
  await until('document.querySelector(".flight-hud-editor")');
  await field(labelledField('编辑变量', 'select'), 'altitude', 'change');
  await field(labelledField('显示单位', 'select'), 'm', 'change');
  await until(`${dataReading('altitude')}.querySelector('strong').textContent === '138' && ${dataReading('altitude')}.querySelector('small').textContent === 'm'`);
  await click(button('添加变量'));
  await click(button('添加到 HUD'));
  await until("document.querySelector('.flight-hud-add-error')");
  assert.equal((await readLayout()).readings.length, 7, 'an empty path must not create a blank reading');
  await click(`document.querySelector('.flight-hud-add-form [aria-label="选择信号"]')`);
  await click("[...document.querySelectorAll('.signal-path-results button')].find(el => el.querySelector('code')?.textContent === 'jsbsim[0]/fcs[0]/flight-rating[0]')");
  await click(button('添加到 HUD'));
  await until('(JSON.parse(localStorage.getItem("jsbsim-hud-layout-v1")).readings.length === 8)');
  const id = (await readLayout()).readings.at(-1).id;
  assert.equal((await readLayout()).readings.at(-1).path, 'fcs/flight-rating');
  await field(labelledField('悬停显示名', 'input'), '样例属性', 'input');
  await field(labelledField('单位', 'input'), 'V', 'input');
  await until(`window.__hudSubscriptions.get(1)?.keys.includes('fcs/flight-rating') && ${dataReading(id)}?.querySelector('strong')?.textContent === '7.25'`);
  assert.equal(await ev(`${dataReading(id)}.querySelector('small').textContent`), 'V');
  assert.equal(await ev(`${dataReading(id)}.querySelector('.flight-hud-variable-name').textContent`), '样例属性');
  await field(labelledField('原始单位', 'select'), 'V', 'change');
  await field(labelledField('显示单位', 'select'), 'mV', 'change');
  await until(`${dataReading(id)}.querySelector('strong').textContent === '7250.00' && ${dataReading(id)}.querySelector('small').textContent === 'mV'`);
  await field(labelledField('字体大小', 'input'), '18', 'input');
  await field("document.querySelector('#flight-hud-font-color')", '#1769b4', 'input');
  await until(`getComputedStyle(${dataReading(id)}.querySelector('strong')).fontSize === '18px'
    && getComputedStyle(${dataReading(id)}.querySelector('strong')).color === 'rgb(23, 105, 180)'`);
  assert.equal(await ev(`getComputedStyle(${dataReading(id)}.querySelector('small')).color`), 'rgb(23, 105, 180)');
  assert.notEqual(await ev(`getComputedStyle(${dataReading('altitude')}.querySelector('strong')).color`), 'rgb(23, 105, 180)');

  const initial = (await readLayout()).readings.at(-1);
  await drag(`${dataReading(id)}.querySelector('.flight-hud-value')`, 32, -22);
  await until(`JSON.parse(localStorage.getItem('jsbsim-hud-layout-v1')).readings.at(-1).x > ${initial.x}`);
  const moved = (await readLayout()).readings.at(-1);
  assert.ok(moved.x > initial.x && moved.y < initial.y);
  await drag(`${dataReading(id)}.querySelector('.flight-hud-resize-reading')`, 18, 14);
  await until(`JSON.parse(localStorage.getItem('jsbsim-hud-layout-v1')).readings.at(-1).fontSize > ${moved.fontSize}`);
  const resized = (await readLayout()).readings.at(-1);
  assert.ok(resized.fontSize > moved.fontSize);
  await drag('document.querySelector(".flight-hud-move-window")', -70, 38);
  await until("JSON.parse(localStorage.getItem('jsbsim-hud-position')).x < 0");
  const position = await ev("JSON.parse(localStorage.getItem('jsbsim-hud-position'))");
  assert.ok(position.x < 0 && position.y > 0);
  await drag('document.querySelector(".flight-hud-resize-window")', -48, 30);
  await until("JSON.parse(localStorage.getItem('jsbsim-hud-layout-v1')).width > 310");
  const layout = await readLayout();
  assert.ok(layout.width > 310 && layout.height > 214);
  await click(button('完成', "document.querySelector('.flight-hud-editor')"));

  const timeOrigin = await ev('performance.timeOrigin');
  await send('Page.reload');
  await until(`performance.timeOrigin !== ${timeOrigin} && ${dataReading(id)}?.querySelector('strong')?.textContent === '7250.00'`);
  assert.deepEqual(await readLayout(), layout);
  assert.deepEqual(await ev("JSON.parse(localStorage.getItem('jsbsim-hud-position'))"), position);
  assert.equal(await ev('!!document.querySelector(".flight-hud-editor")'), false);
  assert.equal(await ev(`getComputedStyle(${dataReading(id)}.querySelector('strong')).color`), 'rgb(23, 105, 180)');
  assert.equal(await ev(`getComputedStyle(${dataReading(id)}.querySelector('strong')).fontSize`), resized.fontSize + 'px');
  if (process.argv[2]) {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.argv[2], Buffer.from(shot.data, 'base64'));
  }
  await ev(`${dataReading(id)}.querySelector('.flight-hud-value').dispatchEvent(new MouseEvent('dblclick', {bubbles: true}))`);
  await click(button('跟随主题'));
  await until(`getComputedStyle(${dataReading(id)}.querySelector('strong')).color === getComputedStyle(${hud}).color`);
  assert.equal((await readLayout()).readings.find(reading => reading.id === id).color, undefined);
  await click(button('移除此变量'));
  await until(`!${dataReading(id)} && !window.__hudSubscriptions.get(1)?.keys.includes('fcs/flight-rating')`);
  assert.equal((await readLayout()).readings.length, 7);

  await field(labelledField('编辑变量', 'select'), 'groundSpeed', 'change');
  await click(button('移除此变量'));
  await until(`!${dataReading('groundSpeed')}`);
  await click(button('添加仿真时间'));
  await until("(JSON.parse(localStorage.getItem('jsbsim-hud-layout-v1')).readings.length === 7)");
  const added = (await readLayout()).readings.at(-1).id;
  await until(`${dataReading(added)}?.querySelector('strong')?.textContent === '18.0'`);
  assert.equal((await readLayout()).readings.at(-1).source, 'time');
  assert.equal(await ev(`${dataReading(added)}.querySelector('small').textContent`), 's');
  await click(button('添加仿真时间'));
  assert.equal((await readLayout()).readings.length, 7, 'simulation time quick action should select the existing reading');
  await ev("window.__hudEmit({timestamp: 24, state: 'paused'})");
  await until(`${dataReading(added)}?.querySelector('strong')?.textContent === '24.0'`);
  await field(labelledField('显示单位', 'select'), 'min', 'change');
  await until(`${dataReading(added)}?.querySelector('strong')?.textContent === '0.4'`);
  const editedTimeOrigin = await ev('performance.timeOrigin');
  await send('Page.reload');
  await until(`performance.timeOrigin !== ${editedTimeOrigin} && ${dataReading(added)}?.querySelector('small')?.textContent === 'min'`);
  assert.equal(await ev(`!${dataReading('groundSpeed')}`), true, 'deleted defaults stay deleted after reload');
  assert.equal(await ev(`${dataReading('altitude')}.querySelector('small').textContent`), 'm');

  await ev(`${dataReading(added)}.querySelector('.flight-hud-value').dispatchEvent(new MouseEvent('dblclick', {bubbles: true}))`);
  await click(button('恢复默认布局'));
  await until(`${dataReading('groundSpeed')} && !${dataReading(added)} && ${dataReading('altitude')}.querySelector('small').textContent === 'ft'`);
  assert.deepEqual((await readLayout()).readings.map(reading => reading.source), defaultSources);
  assert.deepEqual(ui.errors, []);
  console.log('Flight HUD: grid, hover names, unit conversion, custom/default readings, font size and color, dragging, persistence, and subscription cleanup passed.');
} finally { await ui.close(); }
