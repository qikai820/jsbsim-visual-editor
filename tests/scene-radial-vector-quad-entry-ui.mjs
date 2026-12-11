import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { uiBrowser } from './support/ui-browser.mjs';

const mockDesktop = `
  localStorage.setItem('jsbsim-language', 'zh-CN');
  const handlers = new Map(), events = new Map();
  const samples = [], requests = [];
  let next = 0;
  window.sceneTest = {events, samples, requests, emit(event, payload) {
    for (const [id, handler] of events.get(event) ?? []) handler({event, id, payload});
  }};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener() {}};
  window.__TAURI_INTERNALS__ = {
    metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
    transformCallback(handler) { handlers.set(++next, handler); return next; },
    unregisterCallback(id) { handlers.delete(id); },
    async invoke(command, args) {
      if (command === 'plugin:event|listen') {
        if (!events.has(args.event)) events.set(args.event, new Map());
        const id = ++next;
        events.get(args.event).set(id, handlers.get(args.handler));
        return id;
      }
      if (command === 'plugin:event|unlisten') return events.get(args.event)?.delete(args.eventId);
      if (command === 'sim_monitor_subscribe') requests.push(args);
      if (command === 'sim_monitor_snapshot') return samples.splice(0);
      return null;
    },
  };`;

const source = `import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {_roots} from '@react-three/fiber';
import FlightScene from './src/components/flight-scene/FlightScene';
import {sceneMonitorPlan} from './src/sim/sceneSignals';
import {useSignalMonitor} from './src/sim/useSignalMonitor';
import {demoPackets} from './src/sim/flightSceneState';
import './src/App.css';

const {properties, scene_property_age_ms, ...pose} = demoPackets(10)[6];
window.airframe = () => _roots.get(document.querySelector('canvas'))?.store.getState()
  ?.scene.getObjectByName('scene-radial-vector-quad-07');
window.sceneTest.pose = {...pose, properties:{}, scene_property_age_ms:{}};
function Harness() {
  const [target,setTarget] = useState(null);
  const plan = sceneMonitorPlan(target);
  const monitorKeys = useSignalMonitor(target?.instance ?? '01', plan.keys, plan.reserved);
  return <div style={{display:'flex',height:'100vh'}}>
    <FlightScene onClose={()=>{}} onMonitorTargetChange={setTarget} monitorKeys={monitorKeys}/>
  </div>;
}
createRoot(document.getElementById('root')).render(<Harness/>);`;

const ui = await uiBrowser(source, {port:5232,width:1360,height:900,setup:mockDesktop});
try {
  const {ev, until, click, send} = ui;
  await until("sceneTest.events.get('scene-frames')?.size === 1 && document.querySelector('.scene-empty')");
  await ev("sceneTest.emit('scene-frames', [sceneTest.pose])");
  await until("Array.from(document.querySelector('.scene-aircraft-select').options).some(option => option.value === '07') && airframe()");
  await ev(`(() => {
    const selector = document.querySelector('.scene-aircraft-select');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(selector, '07');
    selector.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await click("document.querySelector('[aria-label=飞行遥测]')");
  await until("!document.querySelector('.scene-inspector').hidden && document.querySelector('.scene-inspector header strong').textContent.includes('07 · RadialVectorQuad')");
  assert.equal(await ev("document.querySelectorAll('.scene-gimbal-row').length"), 4);

  const expected = Array.from({length:4}, (_, i) => [`fcs/gimbal-outer-rad[${i}]`, `fcs/gimbal-inner-rad[${i}]`]).flat();
  await until(`sceneTest.requests.some(r => r.instanceId === 7 && ${JSON.stringify(expected)}.every(k => r.keys.includes(k)))`);
  const revision = await ev(`sceneTest.requests.filter(r => r.instanceId === 7 && r.keys.includes('fcs/gimbal-inner-rad[3]')).at(-1).revision`);
  await ev(`(() => {
    let sequence = 0;
    function sendSample() {
      const timestamp = 10 + ++sequence * .1;
      const pose = {...sceneTest.pose, timestamp, capture_monotonic_us:timestamp*1e6};
      sceneTest.emit('scene-frames', [pose]);
      const angles = [[90,30],[0,-24],[45,15],[-60,0]];
      const samples = Object.fromEntries(angles.flatMap(([a,b],i) => [
        ['fcs/gimbal-outer-rad['+i+']', [a*Math.PI/180,timestamp,false]],
        ['fcs/gimbal-inner-rad['+i+']', [b*Math.PI/180,timestamp,false]],
      ]));
      sceneTest.samples.push({...pose, kind:'signal_samples', monitor:{version:1, revision:${revision}, sequence,samples}});
    }
    sendSample();
    setInterval(sendSample, 100);
  })()`);
  await until(`Math.abs(airframe().getObjectByName('scene-radial-a-07-0').rotation.x - Math.PI / 2) < 1e-7
    && Math.abs(airframe().getObjectByName('scene-radial-b-07-0').rotation.z + Math.PI / 6) < 1e-7
    && Math.abs(airframe().getObjectByName('scene-radial-a-07-3').rotation.x + Math.PI / 3) < 1e-7`);
  const numbers = await ev("Array.from(document.querySelectorAll('.scene-gimbal-row[data-arm=\"0\"] b')).map(e=>e.textContent)");
  assert.deepEqual(numbers.map(Number.parseFloat), [90,30]);
  assert.match(await ev("document.querySelector('.scene-viewport-caption').textContent"), /跟随视角/);
  assert.equal(ui.errors.length, 0, JSON.stringify(ui.errors));
  if (process.argv[2]) {
    const screenshot = await send('Page.captureScreenshot', {format:'png'});
    await writeFile(process.argv[2], Buffer.from(screenshot.data, 'base64'));
  }
  console.log('Flight Scene: selected live RadialVectorQuad, subscribed eight servo properties, followed aircraft and rendered independent monitored angles.');
} finally {
  await ui.close();
}
