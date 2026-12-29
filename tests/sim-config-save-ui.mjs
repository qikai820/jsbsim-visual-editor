// Browser regression for config save/retry. Desktop IPC is mocked; no board writes.
// Run with Node >= 22, or Node 20 --experimental-websocket.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
const baseUrl = process.argv[2] || 'http://127.0.0.1:5174/';
const profile = await mkdtemp(path.join(tmpdir(), 'jsbsim-config-save-'));
const chrome = spawn('/usr/bin/google-chrome-stable', [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
let ws;
try {
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome startup timed out')), 15000);
    let output = '';
    chrome.stderr.on('data', data => {
      output += data;
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    chrome.once('exit', code => { clearTimeout(timer); reject(new Error(`Chrome exited ${code}`)); });
  });
  let page;
  for (let i = 0; i < 100 && !page; i++) {
    const targets = await fetch(`http://${new URL(endpoint).host}/json/list`).then(response => response.json());
    page = targets.find(target => target.type === 'page');
    if (!page) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(page);
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(resolve => ws.addEventListener('open', resolve, { once: true }));
  let sequence = 0;
  const pending = new Map();
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (!pending.has(message.id)) return;
    const { resolve, reject, timer } = pending.get(message.id);
    clearTimeout(timer); pending.delete(message.id);
    if (message.error) reject(new Error(JSON.stringify(message.error))); else resolve(message.result);
  });
  function send(method, params = {}) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  async function until(expression) {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(`Boolean(${expression})`)) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`UI timeout: ${expression}; body=${await evaluate('document.body.innerText')}`);
  }

  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('jsbsim-language', 'en-US');
    localStorage.setItem('jsbsim-multi-model-slots-v1', JSON.stringify({'01':'test'}));
    window.confirm = () => true;
    window.__stored = JSON.stringify({version:1,mcap:{enabled:true,rateHz:500,bufferMb:500}});
    window.__uploads = [];
    window.__global = JSON.stringify({version:1, safety:{preflightRebootTimeoutSec:10}, runtime:{displayRateHz:25}, extra:'preserved'});
    window.__networkSaves = [];
    window.__networkReads = 0;
    window.__networkInterfaces = [
      {name:'eth0',address:'192.168.144.82',netmask:'255.255.255.0',gateway:'0.0.0.0',linkState:'running',linkSpeedMbps:2500},
      {name:'eth1',address:'192.168.101.82',netmask:'255.255.255.0',gateway:'192.168.101.1',linkState:'running',linkSpeedMbps:100},
    ];
    window.__TAURI_INTERNALS__ = {
      metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
      transformCallback:()=>1,
      invoke:async (command,args)=>{
        if (command === 'sim_status') return {external:true,connected:true,running:false,state:'stopped'};
        if (command === 'ftp_download_sim_config') return {path:args.path,content:args.path==='config/global.json'?window.__global:window.__stored};
        if (command === 'ftp_download_model') return {model:args.model,xml:window.__modelXml || '<fdm_config><input type="HIL_ACTUATOR_CONTROLS" name="0.0.0.0" port="14560"/><output type="HIL_SENSOR" host="192.168.144.9" port="14561"/></fdm_config>'};
        if (command === 'ftp_upload_sim_config' && args.path === 'config/global.json') {
          window.__global=args.content;
          return {path:args.path,saved:true};
        }
        if (command === 'ftp_upload_sim_config') {
          window.__uploads.push(args);
          return new Promise((resolve,reject) => {
            window.__saveSuccess = () => {
              window.__stored=args.content;
              resolve({path:args.path,saved:true,revision:{id:'fixture',number:4,createdAtMs:Date.now()}});
            };
            window.__saveFailure = () => reject('USB transport busy: lock wait timed out');
          });
        }
        if (command === 'sim_network_read') {
          window.__networkReads++;
          return structuredClone(window.__networkInterfaces);
        }
        if (command === 'sim_network_set') {
          window.__networkSaves.push(args);
          return new Promise((resolve,reject) => {
            window.__networkSaveSuccess = transport => {
              window.__networkInterfaces = window.__networkInterfaces.map(item => item.name === args.name ? {...item,...args} : item);
              resolve({...window.__networkInterfaces.find(item => item.name === args.name),transport});
            };
            window.__networkSaveFailure = () => reject('Network readback temporarily unavailable');
          });
        }
        if (command === 'ftp_get_simulator_version') return {version:{product:'JSBSim Realtime',version:'test'}};
        if (command === 'sim_list_tests') return {tests:[]};
        if (command === 'sim_list_models') return {models:[]};
        return {};
      }
    };
  ` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1464, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: baseUrl });
  const workspace = `document.querySelector('.workspace-menu-trigger')`;
  await until(workspace);
  await evaluate(`${workspace}.click()`);
  const open = `[...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'Simulation')`;
  await until(open);
  await evaluate(`${open}.click()`);
  const scope = name => `[...document.querySelectorAll('.sim-config-scope-tabs button')].find(button => button.textContent === ${JSON.stringify(name)})`;
  const configPage = name => `[...document.querySelectorAll('.sim-config-layout nav button')].find(button => button.textContent === ${JSON.stringify(name)})`;
  const setValue = (selector, value) => evaluate(`(() => {
    const input = ${selector};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  const primary = `document.querySelector('.sim-config-dialog footer .primary')`;
  await until(`${scope('Instance Parameters')}?.getAttribute('aria-selected')==='true'`);
  const overrideToggle = `document.querySelector('.sim-config-override input[type=checkbox]')`;
  const yaw = `document.querySelector('.sim-config-override input[aria-label="Instance 01 Yaw"]')`;
  await until(`${overrideToggle} && !${overrideToggle}.disabled`);
  assert.equal(await evaluate(`${yaw}.disabled`), true);
  await evaluate(`${overrideToggle}.click()`);
  await setValue(yaw, '90');
  await evaluate(`${primary}.click()`);
  const localPose = `JSON.parse(localStorage.getItem('jsbsim-multi-initial-overrides-v1'))['01']`;
  await until(`${localPose}?.yawDeg===90`);
  assert.equal(await evaluate('window.__uploads.length'), 0, 'pose override only updates the fleet');
  const overrideShot = await send('Page.captureScreenshot', {format:'png'});
  await writeFile('/tmp/jsbsim-instance-parameters-ui.png', Buffer.from(overrideShot.data, 'base64'));
  await evaluate(`${configPage('HIL Input & Output')}.click()`);
  const listenPort = `document.querySelector('.sim-config-override input[aria-label$="Simulator listen port"]')`;
  await until(`${listenPort}?.value === '14560' && !${overrideToggle}.disabled`);
  await evaluate(`${overrideToggle}.click()`);
  await setValue(listenPort, '90000');
  await evaluate(`${primary}.click()`);
  await until(`document.querySelector('.sim-config-override [role=alert]')?.textContent.includes('1–65535')`);
  await setValue(listenPort, '14610');
  await evaluate(`${primary}.click()`);
  const localHil = `JSON.parse(localStorage.getItem('jsbsim-multi-network-overrides-v1'))['01']`;
  await until(`${localHil}?.input.port==='14610'`);
  assert.equal(await evaluate('window.__uploads.length'), 0, 'HIL override only updates the fleet');
  await evaluate(`${scope('System Parameters')}.click()`);
  assert.equal(await evaluate(`document.querySelector('.sim-config-instance-picker')`), null);
  await evaluate(`${configPage('Global Defaults')}.click()`);
  const globalRate = `[...document.querySelectorAll('.sim-config-field')].find(el => el.textContent.includes('Default telemetry display rate'))?.querySelector('input')`;
  await until(`${globalRate}?.value==='25'`);
  await setValue(globalRate, '35');
  await evaluate(`${primary}.click()`);
  await until(`document.querySelector('.sim-config-dialog footer').textContent.includes('Global defaults saved and verified')`);
  assert.deepEqual(await evaluate('JSON.parse(window.__global)'), { version:1, safety:{preflightRebootTimeoutSec:10},
    runtime:{displayRateHz:35}, extra:'preserved' });
  assert.equal(await evaluate('window.__uploads.length'), 0, 'global settings do not update the model');
  await evaluate(`${configPage('Simulator Ethernet')}.click()`);
  await until(`document.querySelector('.sim-config-dialog footer')?.textContent.includes('Current configuration')`);
  const networkRow = name => `document.querySelector('.sim-config-network [data-interface="${name}"]')`;
  const networkInput = (name, index) => `${networkRow(name)}.querySelectorAll('input')[${index}]`;
  const networkSpeed = name => `${networkRow(name)}.querySelector('.sim-config-network-speed').textContent`;
  const networkRead = `document.querySelector('.sim-config-network-head button')`;
  assert.equal(await evaluate('window.__networkReads'), 1);
  assert.equal(await evaluate(`${networkInput('eth0', 0)}.value`), '192.168.144.82');
  assert.equal(await evaluate(`${networkInput('eth1', 0)}.value`), '192.168.101.82');
  assert.equal(await evaluate(networkSpeed('eth0')), '2500 Mbps');
  assert.equal(await evaluate(networkSpeed('eth1')), '100 Mbps');
  function setNetworkInput(name, index, value) {
    return evaluate(`(() => {
      const field = ${networkInput(name, index)};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(value)});
      field.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
  }

  await setNetworkInput('eth0', 2, '192.168.144.1');
  await evaluate(`window.__networkInterfaces[1].linkState = 'disconnected'; window.__networkInterfaces[1].linkSpeedMbps = null; ${networkRead}.click()`);
  await until(`window.__networkReads === 2 && ${networkSpeed('eth1')} === 'Disconnected' && !${networkRead}.disabled`);
  assert.equal(await evaluate(`${networkInput('eth0', 2)}.value`), '192.168.144.1', 'refresh preserves a draft on the other port');
  await setNetworkInput('eth0', 2, '0.0.0.0');
  await evaluate(`window.__networkInterfaces[1].linkState = 'running'; ${networkRead}.click()`);
  await until(`${networkSpeed('eth1')} === 'Speed unavailable' && !${networkRead}.disabled`);
  const networkSave = `document.querySelector('.sim-config-dialog footer .primary')`;
  const networkGateway = networkInput('eth0', 2);
  assert.equal(await evaluate(`${networkSave}.textContent`), 'Save & Apply Interfaces');
  assert.equal(await evaluate(`${networkSave}.disabled`), true, 'unchanged network settings cannot enqueue a write');
  assert.equal(await evaluate(`document.querySelector('.sim-config-network').textContent.includes('Apply over USB')`), false);
  await setNetworkInput('eth0', 2, '192.168.144.1');
  await until(`!${networkSave}.disabled`);
  await evaluate(`${networkSave}.click()`);
  await until('window.__networkSaves.length === 1');
  assert.equal(await evaluate(`${networkSave}.disabled`), true);
  assert.equal(await evaluate(`${networkSave}.textContent`), 'Saving…');
  await evaluate(`${networkSave}.click()`);
  assert.equal(await evaluate('window.__networkSaves.length'), 1, 'no duplicate network write while busy');
  await evaluate('window.__networkSaveFailure()');
  await until(`!${networkSave}.disabled`);
  assert.equal(await evaluate(`${networkGateway}.value`), '192.168.144.1', 'failed save retains network edits');
  assert.match(await evaluate(`document.querySelector('.sim-config-dialog footer').textContent`), /Save failed; edits retained/);
  await evaluate(`${networkSave}.click()`);
  await until('window.__networkSaves.length === 2');
  await evaluate(`window.__networkSaveSuccess('network')`);
  await until(`${networkSave}.disabled && document.querySelector('.sim-config-dialog footer').textContent.includes('Saved over Ethernet')`);
  await setNetworkInput('eth0', 2, '0.0.0.0');
  await setNetworkInput('eth1', 2, '192.168.101.2');
  await evaluate(`${networkSave}.click()`);
  await until('window.__networkSaves.length === 3');
  await evaluate(`window.__networkSaveSuccess('usb')`);
  await until('window.__networkSaves.length === 4');
  await evaluate('window.__networkSaveFailure()');
  await until(`!${networkSave}.disabled && document.querySelector('.sim-config-dialog footer').textContent.includes('Saved over USB and verified eth0')`);
  assert.equal(await evaluate(`${networkInput('eth1', 2)}.value`), '192.168.101.2');
  await evaluate(`${networkSave}.click()`);
  await until('window.__networkSaves.length === 5');
  assert.deepEqual(await evaluate('window.__networkSaves.map(item => item.name)'), ['eth0', 'eth0', 'eth0', 'eth1', 'eth1']);
  await evaluate(`window.__networkSaveSuccess('usb')`);
  await until(`${networkSave}.disabled && document.querySelector('.sim-config-dialog footer').textContent.includes('Saved over USB and verified eth1')`);
  assert.equal(await evaluate('window.__uploads.length'), 0, 'network settings do not write a model configuration');
  assert.equal(await evaluate(`(() => {const box=${networkSave}.getBoundingClientRect();return box.width>0 && box.bottom<=innerHeight && box.right<=innerWidth;})()`), true, 'network save remains visible in the fixed footer');
  const networkShot = await send('Page.captureScreenshot', {format:'png'});
  await writeFile('/tmp/jsbsim-network-interfaces-ui.png', Buffer.from(networkShot.data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride', {width: 680, height: 800, deviceScaleFactor: 1, mobile:false});
  await until(`getComputedStyle(document.querySelector('.sim-config-network-columns')).display === 'none'`);
  assert.equal(await evaluate(`(() => {
    const pane = document.querySelector('.sim-config-layout main');
    const second = ${networkRow('eth1')}.getBoundingClientRect();
    return pane.scrollWidth <= pane.clientWidth && second.bottom <= pane.getBoundingClientRect().bottom;
  })()`), true, 'both port rows fit in the narrow settings pane');
  await send('Emulation.setDeviceMetricsOverride', {width: 1464, height: 800, deviceScaleFactor: 1, mobile:false});
  await evaluate(`${scope('Instance Parameters')}.click()`);
  await evaluate(`${configPage('Runtime & Time')}.click()`);
  const simRate = `[...document.querySelectorAll('.sim-config-field')].find(el => el.textContent.includes('Simulation rate'))?.querySelector('input')`;
  const timeStep = `[...document.querySelectorAll('.sim-config-field')].find(el => el.textContent.includes('Time step'))?.querySelector('input')`;
  await until(`${simRate}.value === '500'`);
  await evaluate(`(() => {
    const field = ${simRate};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '250');
    field.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  await until(`${timeStep}.value === '0.004'`);
  await evaluate(`(() => {
    const field = ${simRate};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '250.5');
    field.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  assert.equal(await evaluate(`${simRate}.value`), '250', 'fractional frequency is rejected');
  const displayRate = `[...document.querySelectorAll('.sim-config-field')].find(el => el.textContent.includes('Wire / scope display rate'))?.querySelector('input')`;
  await until(`${displayRate}.value === '35'`);
  for (const invalid of ['0', '101', '25.5']) {
    await evaluate(`(() => {const field=${displayRate};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(invalid)});field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await evaluate(`document.querySelector('.sim-config-dialog footer .primary').click()`);
    await until(`document.querySelector('.sim-config-dialog footer').textContent.includes('Display rate must be an integer from 1 to 100 Hz')`);
    assert.equal(await evaluate('window.__uploads.length'),0,'invalid display rate cannot reach the task machine');
  }
  await evaluate(`(() => {const field=${displayRate};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'50');field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  assert.equal(await evaluate(`${timeStep}.value`),'0.004','display frequency does not change the simulation timestep');
  const performanceTab = `[...document.querySelectorAll('.sim-config-layout nav button')].find(el => el.textContent === 'Performance & Safety')`;
  const usbDebug = `[...document.querySelectorAll('.sim-config-check')].find(el => el.textContent.includes('USB debug prints'))?.querySelector('input')`;
  await evaluate(`${performanceTab}.click()`);
  await until(usbDebug);
  assert.equal(await evaluate(`${usbDebug}.checked`), false, 'old configurations default to quiet USB diagnostics');
  await evaluate(`${usbDebug}.click()`);
  await evaluate(`[...document.querySelectorAll('.sim-config-layout nav button')].find(el => el.textContent === 'MCAP Logging').click()`);
  const rate = `[...document.querySelectorAll('.sim-config-field')].find(el => el.textContent.includes('State and critical field rate'))?.querySelector('input')`;
  await until(`${rate}.value === '500'`);
  const threshold = `[...document.querySelectorAll('.sim-config-field')].find(el => el.querySelector('span')?.textContent === 'Write threshold')?.querySelector('input')`;
  const capacity = `[...document.querySelectorAll('.sim-config-field')].find(el => el.querySelector('span')?.textContent === 'Log buffer capacity')?.querySelector('input')`;
  await until(`${threshold}.value === '6'`);
  assert.equal(await evaluate(`${capacity}.value`), '500', 'old configs retain the buffer capacity and receive the default threshold');
  for (const invalid of ['0', '500']) {
    await evaluate(`(() => {const field=${threshold};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(invalid)});field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await evaluate(`document.querySelector('.sim-config-dialog footer .primary').click()`);
    await until(`document.querySelector('.sim-config-dialog footer').textContent.includes('Write threshold must be at least')`);
    assert.equal(await evaluate('window.__uploads.length'),0,'invalid thresholds cannot be uploaded');
  }
  await evaluate(`(() => {const field=${threshold};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'400');field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await evaluate(`(() => {const field=${capacity};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'8');field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until(`${threshold}.value === '7.9375'`);
  await evaluate(`(() => {const field=${threshold};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'6.5');field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await evaluate(`(() => {
    const field = ${rate};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '400');
    field.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  const save = `document.querySelector('.sim-config-dialog footer .primary')`;
  const note = `document.querySelector('.sim-config-dialog footer .model-commit-note input')`;
  await evaluate(`(() => {
    const field = ${note};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'Adjust MCAP buffering');
    field.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  await until(`!${save}.disabled`);
  await evaluate(`${save}.click()`);
  await until(`window.__uploads.length === 1`);
  assert.equal(await evaluate(`${save}.textContent`), 'Saving…');
  assert.equal(await evaluate(`${save}.disabled`), true);
  assert.match(await evaluate(`document.querySelector('.sim-config-dialog footer').textContent`), /Writing.*verifying/);
  await evaluate(`${save}.click()`);
  assert.equal(await evaluate('window.__uploads.length'), 1, 'saving cannot enqueue a duplicate write');
  await evaluate('window.__saveFailure()');
  await until(`!${save}.disabled`);
  assert.match(await evaluate(`document.querySelector('.sim-config-dialog footer').textContent`), /Save failed; edits retained.*lock wait timed out/);
  assert.equal(await evaluate(`${rate}.value`), '400');
  assert.equal(await evaluate(`${threshold}.value`), '6.5', 'failed saves retain the threshold edit');
  assert.equal(await evaluate(`${note}.value`), 'Adjust MCAP buffering');
  await evaluate(`${save}.click()`);
  await until('window.__uploads.length === 2');
  await evaluate('window.__saveSuccess()');
  await until(`${save}.textContent === 'Save Model Configuration'`);
  assert.equal(await evaluate(`${save}.disabled`), true);
  assert.equal(await evaluate('JSON.parse(window.__stored).mcap.rateHz'), 400);
  assert.equal(await evaluate(`${localPose}.yawDeg`), 90, 'saving a model keeps the pose override');
  assert.equal(await evaluate(`${localHil}.input.port`), '14610', 'saving a model keeps the HIL override');
  assert.equal(await evaluate('JSON.parse(window.__stored).mcap.writeThresholdMb'), 6.5);
  assert.equal(await evaluate('JSON.parse(window.__stored).mcap.bufferMb'), 8);
  assert.equal(await evaluate('JSON.parse(window.__stored).runtime.dt'), 0.004);
  assert.equal(await evaluate('JSON.parse(window.__stored).runtime.displayRateHz'),50);
  assert.equal(await evaluate('JSON.parse(window.__stored).diagnostics.usbDebugPrint'), true);
  assert.equal(await evaluate('window.__uploads[1].note'), 'Adjust MCAP buffering');
  assert.match(await evaluate(`document.querySelector('.sim-config-dialog footer').textContent`), /Saved and verified.*Committed v4/);
  const shot = await send('Page.captureScreenshot', {format:'png'});
  await writeFile('/tmp/jsbsim-config-save-ui.png', Buffer.from(shot.data, 'base64'));
  await evaluate(`document.querySelector('.sim-config-dialog > header > button').click()`);
  await until(`!document.querySelector('.sim-config-dialog')`);
  await evaluate(`${workspace}.click()`);
  await evaluate(`${open}.click()`);
  await until(`document.querySelector('.sim-config-dialog')`);
  await evaluate(`[...document.querySelectorAll('.sim-config-layout nav button')].find(el => el.textContent === 'Runtime & Time').click()`);
  await until(`${displayRate}.value === '50'`);
  const displayShot = await send('Page.captureScreenshot', {format:'png'});
  await writeFile('/tmp/jsbsim-display-rate-config.png',Buffer.from(displayShot.data,'base64'));
  await evaluate(`[...document.querySelectorAll('.sim-config-layout nav button')].find(el => el.textContent === 'MCAP Logging').click()`);
  await until(`${rate}.value === '400'`);
  await until(`${threshold}.value === '6.5'`);
  await writeFile('/tmp/jsbsim-mcap-threshold-config.png', Buffer.from((await send('Page.captureScreenshot', {format:'png'})).data, 'base64'));
  await evaluate(`${performanceTab}.click()`);
  await until(`${usbDebug}.checked === true`);
  await evaluate(`${usbDebug}.click()`);
  await evaluate(`${save}.click()`);
  await until('window.__uploads.length === 3');
  await evaluate('window.__saveSuccess()');
  await until(`${save}.disabled && ${save}.textContent === 'Save Model Configuration'`);
  assert.equal(await evaluate('JSON.parse(window.__stored).diagnostics.usbDebugPrint'), false);
  const usbShot = await send('Page.captureScreenshot', {format:'png'});
  await writeFile('/tmp/jsbsim-usb-debug-config.png', Buffer.from(usbShot.data, 'base64'));
  assert.equal(await evaluate('JSON.parse(window.__stored).dynamics'), undefined, 'old configs stay unchanged');
  await evaluate(`${configPage('6-DOF Model')}.click()`);
  const solver = name => `document.querySelector('.sim-solver-choice input[value="${name}"]')`;
  const backend = `[...document.querySelectorAll('.sim-config-field')].find(el => el.querySelector('span')?.textContent === 'MuJoCo mode')?.querySelector('select')`;
  const robotField = name => `[...document.querySelectorAll('.sim-config-field')].find(el => el.querySelector('span')?.textContent === ${JSON.stringify(name)})?.querySelector('input')`;
  const file = robotField('URDF filename');
  const mass = robotField('Payload mass, 0 for unloaded');
  await until(`${solver('jsbsim')}?.checked`);
  await evaluate(`${solver('mujoco')}.click()`);
  await until(`${backend}?.value === 'combined'`);
  await evaluate(`${solver('jsbsim')}.click()`);
  await until(`${save}.disabled`);
  await evaluate(`${solver('mujoco')}.click()`);
  const changeBackend = value => evaluate(`(() => {
    const select = ${backend};
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await changeBackend('mujoco');
  await until(`${file}.value === ''`);
  await setValue(file, 'rover.urdf');
  await evaluate(`${solver('jsbsim')}.click()`);
  await evaluate(`${solver('mujoco')}.click()`);
  await until(`${file}.value === 'rover.urdf'`);
  await changeBackend('combined');
  const attach = `[...document.querySelectorAll('.sim-config-check')].find(el => el.textContent.includes('Attach manipulator'))?.querySelector('input')`;
  await until(`${attach} && !${attach}.checked && !${file}`);
  await evaluate(`${save}.click()`);
  await until('window.__uploads.length === 4');
  await evaluate('window.__saveSuccess()');
  await until(`${save}.disabled && ${save}.textContent === 'Save Model Configuration'`);
  const bare = await evaluate('JSON.parse(window.__stored).dynamics');
  assert.equal(bare.backend, 'combined');
  assert.deepEqual(bare.attachments, []);
  await evaluate(`${attach}.click()`);
  await until(`${file}.value === 'arm.urdf'`);
  await setValue(file, '../unsafe.urdf');
  await evaluate(`${save}.click()`);
  await until(`document.querySelector('.sim-config-dialog footer').textContent.includes('Enter a local URDF filename')`);
  assert.equal(await evaluate('window.__uploads.length'), 4);
  await setValue(file, 'vertical.urdf');
  await setValue(mass, '250');
  await evaluate(`${save}.click()`);
  await until('window.__uploads.length === 5');
  await evaluate('window.__saveSuccess()');
  await until(`${save}.disabled && ${save}.textContent === 'Save Model Configuration'`);
  const dynamics = await evaluate('JSON.parse(window.__stored).dynamics');
  assert.equal(dynamics.backend,'combined');
  assert.equal(dynamics.payload.mass_kg,.25);
  assert.deepEqual(dynamics.attachments,[{type:'manipulator', model:'vertical.urdf', position_m:[0,0,.1]}]);
  const reopenSolver = async () => {
    await evaluate(`document.querySelector('.sim-config-dialog > header > button').click()`);
    await until(`!document.querySelector('.sim-config-dialog')`);
    await evaluate(`${workspace}.click()`);
    await evaluate(`[...document.querySelectorAll('button')].find(el => el.textContent.trim() === '6-DOF Model').click()`);
    await until(`${configPage('6-DOF Model')}?.getAttribute('aria-current')==='page'`);
  };
  const robot = { version:1, runtime:{dt:.002}, custom:{keep:true},
    dynamics:{backend:'bullet',model:'w6.urdf',substeps:2},mcap:{enabled:true,rateHz:50} };
  await evaluate(`window.__stored = JSON.stringify(${JSON.stringify(robot)})`);
  await reopenSolver();
  await until(`${solver('mujoco')}?.checked && ${backend}.value==='mujoco' && ${file}.value==='w6.urdf'`);
  await writeFile('/tmp/jsbsim-sixdof-choice.png',Buffer.from((await send('Page.captureScreenshot', {format:'png'})).data, 'base64'));
  await changeBackend('combined');
  await changeBackend('mujoco');
  await until(`${save}.disabled && ${file}.value==='w6.urdf'`);
  await evaluate(`${solver('jsbsim')}.click()`);
  await until(`!!document.querySelector('.sim-solver-warning') && !(${backend})`);
  await evaluate(`${save}.click()`);
  await until('window.__uploads.length === 6');
  await evaluate('window.__saveSuccess()');
  await until(`${save}.disabled && ${save}.textContent === 'Save Model Configuration'`);
  assert.deepEqual(await evaluate('JSON.parse(window.__stored)'),{...robot,dynamics:{...robot.dynamics, backend:'jsbsim'}});
  await reopenSolver();
  await until(`${solver('jsbsim')}?.checked`);
  await evaluate(`${solver('mujoco')}.click()`);
  await until(`${backend}.value === 'mujoco' && ${file}.value === 'w6.urdf'`);
  await evaluate(`${save}.click()`);
  await until('window.__uploads.length === 7');
  await evaluate('window.__saveSuccess()');
  await until(`${save}.disabled && ${save}.textContent === 'Save Model Configuration'`);
  assert.deepEqual(await evaluate('JSON.parse(window.__stored)'),{...robot,dynamics:{...robot.dynamics,backend:'mujoco'}});
  await evaluate(`window.__stored='{"version":1}';window.__modelXml='<fdm_config><urdf backend="bullet" file="fixed.urdf"/></fdm_config>'`);
  await reopenSolver();
  await until(`document.querySelector('.sim-config-readonly')?.textContent.includes('fixed.urdf')`);
  assert.equal(await evaluate(`!!${solver('jsbsim')}`),false);
  assert.equal(await evaluate('window.__uploads.length'),7);
  console.log('PASS: 6-DOF shortcut, solver round-trip, standalone URDF, sparse config and XML ownership.');
  console.log('PASS: optional dynamics, URDF validation, arm mount and payload conversion.');
  console.log('PASS: MCAP threshold old-config default, bounds, capacity reduction, fractional value, save/retry/reopen; network Save & Apply, display rate and USB debug persistence. Desktop IPC mocked.');
} finally {
  ws?.close();
  const stopped = new Promise(resolve => chrome.once('exit', resolve));
  chrome.kill('SIGTERM');
  await stopped;
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
