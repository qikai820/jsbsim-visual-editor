import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const setup = `
  localStorage.setItem('jsbsim-language', 'zh-CN');
  localStorage.setItem('jsbsim-display-scale', '1');
  localStorage.setItem('jsbsim-hud-visible', 'false');
  localStorage.setItem('jsbsim-log-position', '{"x":-311.3,"y":-266.9}');
  const callbacks = new Map(), listeners = new Map();
  let nextId = 0;
  window.nshAvailable = false;
  window.nshReads = 0;
  window.nshNetworkSnapshot = null;
  window.emitJsbsim = (count, line) => {
    for (let index = 0; index < count; index++) {
      for (const [id, listener] of listeners) if (listener.event === 'jsbsim-log') {
        listener.callback({ id, event: listener.event, payload: { stream: 'stdout', line } });
      }
    }
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback(callback) { callbacks.set(++nextId, callback); return nextId; },
    unregisterCallback(id) { callbacks.delete(id); },
    async invoke(command, args = {}) {
      if (command === 'plugin:event|listen') {
        listeners.set(++nextId, { event: args.event, callback: callbacks.get(args.handler) });
        window.consoleListening = [...listeners.values()].some(listener => listener.event === 'jsbsim-log');
        return nextId;
      }
      if (command === 'plugin:event|unlisten') { listeners.delete(args.eventId); return; }
      if (command === 'sim_status') return { external: true, connected: true, running: false, state: 'stopped', healthAgeMs: 20, mcap: { recording: false } };
      if (command === 'get_sim_status') return { connected: false, latest: null };
      if (command === 'sim_list_instances') return { instances: [] };
      if (command === 'telemetry_record_status') return { recording: false, written: 0, dropped: 0 };
      if (command === 'sim_console_read') {
        window.nshReads++;
        if (window.nshNetworkSnapshot !== null) {
          return { transport: 'network', host: '192.168.101.82', snapshot: window.nshNetworkSnapshot };
        }
        if (!window.nshAvailable) throw 'USB device 1209:93a1 not found';
        if (args.cursor) return { transport: 'usb', next: args.cursor, data: [], lost: false };
        const data = Array.from(new TextEncoder().encode('simulator debug output\\n'));
        return { transport: 'usb', next: data.length, data, lost: false };
      }
      if (command === 'sim_sync_time') return { synchronized: false };
      if (command === 'plugin:window|inner_size') return { width: innerWidth, height: innerHeight };
      if (command === 'plugin:window|scale_factor') return 1;
      if (command === 'plugin:window|is_maximized') return false;
      return null;
    },
  };
`;

const ui = await uiBrowser("import './src/main'", { setup, port: 5427, width: 1360, height: 760 });
const { ev, click, send, until } = ui;
const trigger = "document.querySelector('.sim-jsbsim-messages')";
const badge = "document.querySelector('.jsbsim-unread-badge')";
const mcap = "document.querySelector('.sim-mcap-status')";
const popover = "document.querySelector('#jsbsim-console-popover')";
const log = `${popover}?.querySelector('.jsbsim-console-lines')`;
const close = `${popover}.querySelector('[aria-label="关闭 JSBSim 信息"]')`;
const nshSwitch = `${popover}.querySelector('[role="switch"]')`;
const nshStatus = `${popover}.querySelector('.jsbsim-console-nsh-error')`;
const clear = `${popover}.querySelector('.jsbsim-console-clear')`;
const assertCount = count => until(count ? `${badge}?.textContent === '${count}'` : `!${badge}`);

try {
  await until(`window.consoleListening && ${mcap} && ${trigger}`);
  assert.ok(await ev(`${mcap}.nextElementSibling === ${trigger}`), 'The messages button follows MCAP');
  await assertCount(0);
  await ev(`window.emitJsbsim(3, 'Repeated message')`);
  await assertCount(3);
  assert.equal(await ev(`${trigger}.textContent`), '3');

  await click(trigger);
  await until(`${log}?.children.length === 3`);
  await assertCount(0);
  assert.equal(await ev(`${popover}.id`), await ev(`${trigger}.getAttribute('aria-controls')`));
  assert.equal(await ev(`${log}.querySelector('.jsbsim-console-raw code').textContent`), '[JSBSim/stdout] Repeated message');
  assert.match(await ev(`${log}.querySelector('time').textContent`), /^\d{2}:\d{2}:\d{2}$/);
  assert.ok(await ev(`${popover}.getBoundingClientRect().top >= ${trigger}.getBoundingClientRect().bottom`));
  assert.ok(await ev(`Math.abs(${popover}.getBoundingClientRect().right - ${trigger}.getBoundingClientRect().right) < 2`));

  await ev(`window.emitJsbsim(25, 'New live message')`);
  await until(`${log}?.children.length === 28`);
  await assertCount(0);
  await ev(`(${log}).scrollTop = 0`);
  await send('Runtime.evaluate', { expression: 'new Promise(requestAnimationFrame)', awaitPromise: true });
  await ev(`window.emitJsbsim(2, 'Received while reading history')`);
  await assertCount(2);
  assert.equal(await ev(`(${log}).scrollTop`), 0, 'Incoming messages do not move a scrolled log');
  await ev(`(${log}).scrollTop = (${log}).scrollHeight`);
  await assertCount(0);

  await click(nshSwitch);
  await until(`window.nshReads >= 3`);
  assert.equal(await ev(`${nshSwitch}.checked`), true, 'USB read failures keep the switch on');
  assert.equal(await ev("localStorage.getItem('jsbsim-log-show-nsh')"), 'true');
  await until(`${nshStatus}?.textContent.includes('USB device 1209:93a1 not found')`);
  await ev('window.nshAvailable = true');
  await until(`${log}?.textContent.includes('[NSH/USB] simulator debug output')`);
  await until(`!${nshStatus}`);
  await assertCount(0);
  await click(nshSwitch);
  assert.equal(await ev("localStorage.getItem('jsbsim-log-show-nsh')"), 'false');
  const readsAfterDisable = await ev('window.nshReads');
  await ev('new Promise(resolve => setTimeout(resolve, 350))');
  assert.equal(await ev('window.nshReads'), readsAfterDisable, 'Turning the switch off stops polling');

  const setNetworkSnapshot = snapshot => ev(`window.nshNetworkSnapshot = ${JSON.stringify(snapshot)}`);
  const countNshLine = (line) => ev(`Array.from(${log}.querySelectorAll('code')).filter(entry => entry.textContent === ${JSON.stringify('[NSH/TCP] ' + line)}).length`);
  await setNetworkSnapshot('boot header\nrepeat\nlast old line\n');
  await click(nshSwitch);
  await until(`${log}?.textContent.includes('[NSH/TCP] last old line')`);
  await setNetworkSnapshot('peat\nlast old line\nrepeat\nrepeat\nnew line after wrap\n');
  await until(`${log}?.textContent.includes('[NSH/TCP] new line after wrap')`);
  assert.equal(await countNshLine('repeat'), 3, 'Repeated new log lines are retained');
  assert.equal(await countNshLine('last old line'), 1, 'A retained line from a wrapped snapshot is not replayed');
  const readsAfterWrap = await ev('window.nshReads');
  await until(`window.nshReads > ${readsAfterWrap}`);
  assert.equal(await countNshLine('new line after wrap'), 1, 'An unchanged snapshot does not add logs');
  await setNetworkSnapshot('board log after reset\n');
  await until(`${log}?.textContent.includes('[NSH/TCP] board log after reset')`);
  assert.ok(await ev(`${log}.textContent.includes('[NSH/TCP] 日志缓冲区已覆盖或重置')`));
  await click(nshSwitch);
  const readsAfterNetworkDisable = await ev('window.nshReads');
  await ev('new Promise(resolve => setTimeout(resolve, 1100))');
  assert.equal(await ev('window.nshReads'), readsAfterNetworkDisable, 'Turning the switch off stops network polling');

  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until(`!${popover}`);
  assert.ok(await ev(`document.activeElement === ${trigger}`));
  await ev(`window.emitJsbsim(2, 'Received after closing')`);
  await assertCount(2);
  await click(trigger);
  await until(`${log}?.textContent.includes('Repeated message') && ${log}.textContent.includes('Received after closing')`);
  await assertCount(0);
  await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 430, deviceScaleFactor: 1, mobile: false });
  await until(`innerWidth === 420 && ${popover}?.getBoundingClientRect().right <= innerWidth && ${popover}.getBoundingClientRect().left >= 0`);
  await click(close);
  await until(`!${popover}`);

  await ev(`window.emitJsbsim(505, 'Buffer test')`);
  await assertCount(500);
  await click(trigger);
  await until(`${log}?.children.length === 500`);
  await assertCount(0);
  await click(clear);
  await until(`${log}?.textContent === '暂无信息' && ${clear}.disabled`);
  await click(mcap);
  await until(`!${popover} && document.querySelector('#sim-mcap-popover')`);
  assert.equal(ui.errors.length, 0);
  console.log('PASS JSBSim messages: NSH USB recovery and network updates, unread count, scroll history, clear, keyboard and narrow window');
} finally {
  await ui.close();
}
