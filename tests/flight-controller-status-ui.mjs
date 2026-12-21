// Transport selection and stale-state UI with mocked board reports.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { uiBrowser } from './support/ui-browser.mjs';

const source = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import SimMenu from './src/components/SimMenu';
import './src/App.css';
const root = createRoot(document.getElementById('root'));
window.showInstance = (instance, bindings) => root.render(
  <div className="toolbar" style={{justifyContent:'flex-end',padding:20}}><SimMenu statusOnly flightControllerInstance={instance} flightControllerBindings={bindings}/></div>
);
window.showInstance('01');`;
const setup = `
localStorage.setItem('jsbsim-language','zh-CN');
window.health={external:true,connected:true,running:true,state:'running',healthAgeMs:50,model:'MorphQuad',
  cpuCores:[15,100],memory:{used:521,free:479,total:1000,percent:52.1},
  fdmRunMs:0.359,temperatures:{cpuC:35.1,ssdC:30.9},
  mcap:{recording:true,recordedBytes:115867648,writtenBytes:0}};
window.usbInventoryCalls=[];
window.__TAURI_INTERNALS__={
  metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
  transformCallback:()=>1,
  invoke:async(command,args)=>{
    if(command==='sim_status')return window.health;
    if(command==='sim_list_instances')return window.instances||[];
    if(command==='nsh_execute'){
      window.usbInventoryCalls.push(args.command);
      return window.usbDirectory||'';
    }
    return {};
  }
};`;
const ui = await uiBrowser(source, { setup, port:5193, width:1100, height:760 });
const { ev, until, click, send } = ui;
const simulator = `document.querySelector('.sim-runtime-metrics')`;
const button = `document.querySelector('.sim-flight-controller')`;
const linkLabel = `${button}.getAttribute('aria-label')`;
const log = `document.querySelector('.sim-mcap-status')`;
const recordDot = `${log}.querySelector('circle:last-child')`;
const popup = `document.querySelector('#sim-flight-controller-popover')`;
const field = name => `Array.from(${popup}.querySelectorAll('dt')).find(e=>e.textContent===${JSON.stringify(name)}).nextElementSibling.textContent`;
const usb = {
  usb_connected:true, device_path:'/dev/ttyACM0', heartbeat_alive:true,
  heartbeat_count:100, heartbeat_age_ms:50, armed:false, autopilot:12,
  vehicle_type:2, base_mode:0, custom_mode:3 << 16,
  usb_info_available:true, usb_vendor_id:0x26ac, usb_product_id:0x0032,
  usb_product:'USB Test FC', status_stale:false,
};
const network = {
  ...usb, usb_connected:false, network_configured:true, network_connected:true,
  network_peer:'192.168.1.10:14560', network_local_port:14560,
  vendor_name:'Test Vendor', model_name:'Ethernet FC', board_id_available:true,
  board_id:0x0035, actuator_rate_available:true, actuator_rate_hz:249.8, armed:true,
};
async function report(status) {
  await ev(`window.health.flightController=${JSON.stringify(status)}`);
}
try {
  await until(`${simulator}?.title.includes('MorphQuad') && ${log}?.classList.contains('recording')`);
  assert.equal(await ev(`Boolean(document.querySelector('.sim-target-status, .sim-connection-dot'))`), false);
  for (const icon of [button, log]) {
    assert.equal(await ev(`${icon}.textContent.trim()`), '', 'status button displays only its icon');
    assert.equal(await ev(`${icon}.getAttribute('aria-label')`), await ev(`${icon}.title`));
  }
  assert.equal(await ev(`getComputedStyle(${recordDot}).animationDuration`), '3s');
  assert.equal(await ev(`getComputedStyle(${log}.querySelector('circle')).animationName`), 'none');
  const opacities = await ev(`(() => {
    const dot = ${recordDot}, pulse = dot.getAnimations()[0];
    pulse.pause();
    const samples = [0, 1500].map(time => {
      pulse.currentTime = time;
      return Number(getComputedStyle(dot).opacity);
    });
    pulse.play();
    return samples;
  })()`);
  assert.ok(opacities[0] > 0.9 && opacities[1] < 0.25, 'the recording center dims over half a cycle');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await until(`getComputedStyle(${recordDot}).animationName === 'none'`);
  await send('Emulation.setEmulatedMedia', { features: [] });
  const chartTitle = `document.querySelector('.history-head > b')`;
  const chartReadings = `document.querySelector('.history-readings')`;
  const detailChart = `document.querySelector('.status-curve-link')`;
  const closeChart = `document.querySelector('.history-close')`;
  const compact = `${simulator}.querySelector('.sim-metric-trigger')`;
  for (const [kind, title, reading] of [
    ['cpu', 'CPU 最高核心占用', '100.0 %'], ['ram', '内存占用', '52.1 %'], ['fdm', 'FDM 周期耗时', '359 µs'],
  ]) {
    const trigger = `${simulator}.querySelector('.sim-metric-${kind}')`;
    await click(trigger);
    await until(`${chartTitle}?.textContent === ${JSON.stringify(title)} && ${chartReadings}.textContent.includes(${JSON.stringify(reading)})`);
    assert.equal(await ev(`${trigger}.getAttribute('aria-expanded')`), 'true');
  }
  await click(compact);
  await until(`${chartTitle}?.textContent === 'FDM 周期耗时'`);
  await send('Emulation.setDeviceMetricsOverride', { width: 260, height: 400, deviceScaleFactor: 1, mobile: false });
  const region = `document.querySelector('#board-status-popover')`;
  await until(`${region}?.getBoundingClientRect().right <= innerWidth`);
  assert.ok(await ev(`${region}.scrollWidth === ${region}.clientWidth`), 'narrow chart fits without horizontal scrolling');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until(`!${region}`);
  assert.ok(await ev(`document.activeElement === ${compact}`));
  await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
  assert.equal(await ev(`${log}.title`), 'MCAP 日志 · 录制中');
  await click(log);
  const logDetails = `document.querySelector('#sim-mcap-popover')`;
  await until(logDetails);
  assert.equal(await ev(`Boolean(${chartTitle})`), false);
  assert.match(await ev(`${logDetails}.textContent`), /已录制数据110\.5 MiB/);
  await click(detailChart);
  await until(`${chartTitle}?.textContent === 'MCAP 已录制数据'`);
  assert.match(await ev(`${closeChart}.textContent`), /返回状态/);
  await click(closeChart);
  await until(logDetails);
  await click(`document.querySelector('[aria-label="关闭 MCAP 日志状态"]')`);
  await until(`!${region}`);
  assert.ok(await ev(`document.activeElement === ${log}`));
  await ev('window.health.mcap.stopping=true');
  await until(`${log}.title.includes('保存中') && getComputedStyle(${recordDot}).animationName === 'none'`);
  await ev('Object.assign(window.health.mcap, { stopping:false, writeFailed:true })');
  await until(`${log}.classList.contains('failed') && getComputedStyle(${recordDot}).animationName === 'none'`);
  await ev('Object.assign(window.health.mcap, { recording:false, writeFailed:false })');
  await until(`${log}.title.includes('未录制') && getComputedStyle(${recordDot}).animationName === 'none'`);

  await until(`${linkLabel}.includes('飞控 待更新')`);
  await report({ ...usb, usb_connected:false, heartbeat_alive:false });
  await until(`${linkLabel}.includes('USB 未连接')`);
  await click(button);
  await until(popup);
  assert.equal(await ev(`Boolean(${chartTitle})`), false);
  assert.equal(await ev(field('网口连接')), '未上报', 'older firmware does not invent network status');
  await click(detailChart);
  await until(`${chartTitle}?.textContent === '板端网口收发速率'`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until(popup);
  await report(usb);
  await until(`${button}.classList.contains('online')`);
  assert.equal(await ev(field('飞控型号')), 'USB Test FC');
  assert.equal(await ev(field('模式')), '位置');

  await report(network);
  await until(`${linkLabel}.includes('网口 已连接') && ${button}.classList.contains('online')`);
  assert.equal(await ev(field('当前链路')), '网口（UDP HIL）');
  assert.equal(await ev(field('飞控地址')), '192.168.1.10:14560');
  assert.equal(await ev(field('本地 HIL 端口')), '14560');
  assert.equal(await ev(field('飞控型号')), 'Test Vendor Ethernet FC');
  assert.equal(await ev(field('飞控固件')), 'PX4');
  assert.equal(await ev(field('USB 连接')), '未连接');
  assert.equal(await ev(field('心跳')), '在线');
  assert.equal(await ev(field('解锁状态')), '已解锁');
  assert.equal(await ev(field('HIL_ACTUATOR_CONTROLS')), '249.8 Hz');

  // A physical USB device must not override the model's selected UDP link
  // or supply its identity when it belongs to another flight controller.
  await report({ ...network, usb_connected:true, vendor_name:'', model_name:'' });
  await until(`(${field('飞控型号')}).includes('PX4 FMU v6X')`);
  assert.match(await ev(linkLabel), /网口 已连接/);
  assert.equal(await ev(field('USB 连接')), '已连接');

  await report({ ...network, network_connected:false, heartbeat_alive:false, actuator_rate_available:false });
  await until(`${linkLabel}.includes('网口 未连接') && ${button}.classList.contains('offline')`);
  assert.equal(await ev(field('飞控地址')), '--');
  assert.equal(await ev(field('心跳')), '离线');
  assert.equal(await ev(field('模式')), '--');
  assert.equal(await ev(field('解锁状态')), '未知');
  assert.equal(await ev(field('HIL_ACTUATOR_CONTROLS')), '--');

  await report({ ...network, heartbeat_alive:false, model_name:'', vendor_name:'' });
  await until(`${linkLabel}.includes('网口 已连接')`);
  assert.equal(await ev(field('心跳')), '离线', 'actuator-only stream proves the link, not a heartbeat');
  assert.equal(await ev(field('飞控型号')), '未识别', 'neither stale Board ID nor USB product identify the UDP FC');
  assert.equal(await ev(field('模式')), '--');

  await report({ ...network, status_stale:true, status_age_ms:6100 });
  await until(`${linkLabel}.includes('网口 待更新') && ${button}.classList.contains('stale')`);
  for (const name of ['网口连接', 'USB 连接', '心跳']) assert.equal(await ev(field(name)), '待更新');
  for (const name of ['飞控地址', '飞控型号', '模式', '本地 HIL 端口']) assert.equal(await ev(field(name)), '--');

  await report(network);
  await until(`${linkLabel}.includes('网口 已连接')`);
  await ev('window.health.connected=false');
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.match(await ev(linkLabel), /网口 已连接/, 'short desktop transport gaps retain the separately aged FC report');
  await ev('window.health.connected=true');
  const clip = await ev(`(()=>{const a=${button}.getBoundingClientRect(),b=${popup}.getBoundingClientRect();return{x:b.x-12,y:a.y-12,width:b.width+24,height:b.bottom-a.y+24,scale:1};})()`);
  const screenshot = await send('Page.captureScreenshot', { format:'png', clip });
  await writeFile('/tmp/jsbsim-flight-controller-network.png', Buffer.from(screenshot.data, 'base64'));

  await report({ ...usb, network_configured:false, network_connected:false });
  await until(`${linkLabel}.includes('USB 已连接')`);
  await report(null);
  await until(`${linkLabel}.includes('飞控 待更新')`);
  const selector = `${popup}.querySelector('select')`;
  await ev(`window.health.flightControllers=${JSON.stringify({'01':usb,'02':network})}; window.showInstance('02');`);
  await until(`${linkLabel}.includes('网口 已连接')`);
  await click(`${popup}.querySelector('button[aria-label="关闭飞控信息"]')`);
  await click(button);
  assert.equal(await ev(`${selector}.value`), '02');
  assert.equal(await ev(field('飞控型号')), 'Test Vendor Ethernet FC');
  await ev(`${selector}.value='01'; ${selector}.dispatchEvent(new Event('change',{bubbles:true}));`);
  await until(`(${field('USB 设备路径')})==='/dev/ttyACM0'`);
  assert.match(await ev(linkLabel), /网口 已连接/, 'viewing 01 leaves the status indicator on current instance 02');
  await click(`${popup}.querySelector('button[aria-label="关闭飞控信息"]')`);
  await click(button);
  assert.equal(await ev(`${selector}.value`), '02', 'reopening selects the current instance again');
  const listing = ports => JSON.stringify(`nsh> ls /dev\n/dev:\n console\n${ports.map(port=>` ${port}\n`).join('')}JSBSIM_USB_PORTS_END\nnsh> `);
  await ev(`window.health.flightControllers=${JSON.stringify({'01':usb})};
    window.instances=[{instance_id:'03',model:'Board Model',state:'stopped'}];
    window.usbDirectory=${listing(['ttyACM0','ttyACM1'])};
    window.showInstance('01',{'02':{model:'Configured Model',endpoint:'/dev/ttyACM1'}});`);
  await until(`${linkLabel}.includes('USB 已连接')`);
  await click(`${popup}.querySelector('button[aria-label="关闭飞控信息"]')`);
  await click(button);
  assert.equal(await ev(`${selector}.value`), '01');
  const option = id => `${selector}.querySelector('option[value="${id}"]')`;
  await until(`${option('03')}?.textContent.includes('Board Model')`);
  await until(`${option('02')}?.textContent.includes('待上报')`);
  assert.match(await ev(`${option('02')}.textContent`), /ttyACM1.*待上报/);
  assert.match(await ev(`${option('03')}.textContent`), /Board Model.*待上报/);
  await ev(`${selector}.value='02'; ${selector}.dispatchEvent(new Event('change',{bubbles:true}));`);
  await until(`${popup}.textContent.includes('等待仿真机上报飞控状态')`);
  assert.equal(await ev(field('配置端点')), '/dev/ttyACM1');
  assert.doesNotMatch(await ev(`${popup}.querySelector('dl').textContent`), /USB Test FC|ttyACM0/);
  await until('window.usbInventoryCalls.length > 0');
  assert.equal(await ev('window.usbInventoryCalls[0]'), 'if ls /dev; then echo JSBSIM_USB_PORTS_END; fi');
  await ev(`window.usbDirectory=${listing(['ttyACM0'])}`);
  await until(`${option('02')}?.textContent.includes('USB 未连接')`);
  assert.equal(await ev(field('USB 连接')), '未连接');
  assert.match(await ev(`${popup}.querySelector('p').textContent`), /未检测到该 USB 端口上的飞控/);
  assert.match(await ev(linkLabel), /USB 已连接/, 'unplugging 02 leaves the separately reported 01 link online');
  await ev(`window.usbDirectory=${JSON.stringify('/dev:\n ttyACM0\n')}`);
  await until(`${option('02')}?.textContent.includes('待上报')`);
  assert.equal(await ev(`${popup}.querySelector('dl').textContent.includes('USB 连接')`), false, 'an incomplete directory listing cannot prove removal');
  await ev(`window.usbDirectory=${listing(['ttyACM0'])}`);
  await until(`${option('02')}?.textContent.includes('USB 未连接')`);
  await ev(`window.usbDirectory=${listing(['ttyACM0','ttyACM1'])}`);
  await until(`${option('02')}?.textContent.includes('待上报')`);
  assert.deepEqual(ui.errors, []);
  console.log('PASS: simulator and log details, MCAP pulse and reduced motion, USB/UDP selection, FC details, identity isolation, actuator-only link, timeout/stale display, old firmware and desktop gaps. Mocked board telemetry.');
} finally {
  await ui.close();
}
