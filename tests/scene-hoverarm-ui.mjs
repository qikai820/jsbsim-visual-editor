import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { uiBrowser } from './support/ui-browser.mjs';

const setup = `
  localStorage.setItem('jsbsim-language', 'zh-CN');
  const callbacks = new Map(), events = new Map(), samples = [], requests = [];
  let next = 0;
  window.robotTest = {events, samples, requests, emit(event, payload) {
    for (const listener of events.get(event)?.values() ?? []) listener({event, payload});
  }};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener() {}};
  window.__TAURI_INTERNALS__ = {
    metadata: {currentWindow:{label:'main'},currentWebview:{label:'main'}},
    transformCallback(handler) { callbacks.set(++next, handler); return next; },
    unregisterCallback(id) { callbacks.delete(id); },
    async invoke(command, args) {
      if (command === 'plugin:event|listen') {
        if (!events.has(args.event)) events.set(args.event, new Map());
        const id = ++next;
        events.get(args.event).set(id, callbacks.get(args.handler));
        return id;
      }
      if (command === 'plugin:event|unlisten') return events.get(args.event)?.delete(args.eventId);
      if (command === 'sim_monitor_subscribe') requests.push(args);
      if (command === 'sim_monitor_snapshot') return samples.splice(0);
      return null;
    },
  };
`;

const source = `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {_roots} from '@react-three/fiber';
import FlightScene from './src/components/flight-scene/FlightScene';
import {sceneMonitorPlan} from './src/sim/sceneSignals';
import {useSignalMonitor} from './src/sim/useSignalMonitor';
import {HOVER_ARM_SIGNALS} from './src/sim/sceneHoverArm';
import './src/App.css';

robotTest.keys = HOVER_ARM_SIGNALS;
robotTest.object = name => _roots.get(document.querySelector('canvas'))?.store.getState().scene.getObjectByName(name);
robotTest.inView = name => {
  const state = _roots.get(document.querySelector('canvas'))?.store.getState();
  const point = robotTest.object(name).getWorldPosition(state.camera.position.clone()).project(state.camera);
  return Math.abs(point.x) < 1 && Math.abs(point.y) < 1 && Math.abs(point.z) < 1;
};
let time = 0, sequence = 0;
robotTest.frame = (generation, state, model = 'HoverArm') => ({
  instance_id:'01', model, state, tree_generation:generation, timestamp:time += .02,
  capture_monotonic_us:time * 1e6, latitude_deg:0, longitude_deg:0,
  altitude_m:.55, roll_deg:0, pitch_deg:0, yaw_deg:0,
  properties:{'/position/terrain-elevation-asl-ft':0}, scene_property_age_ms:{'/position/terrain-elevation-asl-ft':0},
});
robotTest.phase = (values, state = 'paused') => {
  const subscription = robotTest.requests.filter(r => r.keys.includes('robot/payload/mass-kg')).at(-1);
  // Match the firmware's rotating four-value VMON packets.
  for (let offset = 0; offset < HOVER_ARM_SIGNALS.length; offset += 4) {
    const core = robotTest.frame(1, state);
    robotTest.emit('scene-frames', [core]);
    const batch = HOVER_ARM_SIGNALS.slice(offset, offset + 4);
    robotTest.samples.push({...core, kind:'signal_samples',
      monitor:{version:1, revision:subscription.revision, sequence:++sequence,
        samples:Object.fromEntries(batch.map((key, i) => [key, [values[offset+i], core.timestamp, false]]))}});
  }
};
function Harness() {
  const [target, setTarget] = useState(null);
  const plan = sceneMonitorPlan(target);
  const keys = useSignalMonitor(target?.instance ?? '01', plan.keys, plan.reserved);
  return <div style={{display:'flex',height:'100vh'}}>
    <FlightScene onClose={()=>{}} onMonitorTargetChange={setTarget} monitorKeys={keys} />
  </div>;
}
createRoot(document.getElementById('root')).render(<Harness />);
`;

const ui = await uiBrowser(source, { port: 5239, setup });
try {
  const { ev, send, until } = ui;
  await until("robotTest.events.get('scene-frames')?.size === 1");
  await ev("robotTest.emit('scene-frames', [robotTest.frame(1, 'paused')])");
  await until("robotTest.requests.some(r => robotTest.keys.every(k => r.keys.includes(k)))");
  assert.equal(await ev("robotTest.object('scene-hoverarm-payload-01').visible"), false, 'wait for measured coordinates');
  const palm = "robotTest.object('scene-hoverarm-palm-01')";
  const finger = "robotTest.object('scene-hoverarm-front-01')";
  const box = "robotTest.object('scene-hoverarm-payload-01')";
  await ev('robotTest.phase([0,0,0, 0,0,-.55, 0,0,-.025, .1])');
  await until(`${box}.visible && Math.abs(${box}.position.y - .025) < .001`);
  await ev('robotTest.phase([.24,.03,.03, 0,0,-.55, 0,0,-.025, .1])');
  await until(`Math.abs(${palm}.position.y + .39) < .001 && Math.abs(${finger}.position.z + .02) < .001`);
  await ev('robotTest.phase([.04,.03,.03, .16,0,-.55, .16,0,-.22, .1])');
  await until(`Math.abs(${box}.position.z + .16) < .001 && Math.abs(${box}.position.y - .22) < .001`);
  assert.ok(await ev("robotTest.inView('scene-hoverarm-payload-01') && robotTest.inView('scene-hoverarm-palm-01')"));
  if (process.argv[2]) {
    const screenshot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.argv[2], Buffer.from(screenshot.data, 'base64'));
  }
  await ev('robotTest.phase([0,0,0, .16,0,-.55, .16,0,-.025, .1])');
  await until(`Math.abs(${box}.position.y - .025) < .001 && Math.abs(${palm}.position.y + .15) < .001`);
  // An independently simulated payload stays on the ground when the aircraft moves away.
  await ev('robotTest.phase([0,0,0, .45,0,-.55, .16,0,-.025, .1])');
  await until("Math.abs(robotTest.object('scene-aircraft-01').position.z + .45) < .001");
  assert.ok(await ev(`Math.abs(${box}.position.z + .16) < .001`));
  await ev("robotTest.emit('scene-frames', [robotTest.frame(2, 'paused')])");
  await until(`${box} && !${box}.visible`);
  await ev("robotTest.emit('scene-frames', [robotTest.frame(3, 'paused', 'F450')])");
  await until(`!${box} && !${palm}`);
  // Feed real MCAP poses into the normal, instance-scoped scene (no replay component).
  const recording = JSON.parse(gunzipSync(await readFile(
    new URL('../client/src/workshop/f450/recordings/front500.json.gz',import.meta.url))));
  const table = "robotTest.object('scene-hoverarm-table-01')";
  const aircraft = "robotTest.object('scene-aircraft-01')";
  for (const t of [1,32.98,36,39.64,40.2,61]) {
    const f = recording.frames[Math.round(50*t)];
    const properties = Object.fromEntries(recording.fields.map((key,i)=>[key,f[i]]));
    Object.assign(properties,{
      'robot/arm/vertical-gripper':1,'robot/payload/mass-kg':.5,'robot/table-height-m':2.805,
      'robot/table-north-m':1.15,'robot/table-east-m':0,
      'robot/arm/mount-x-m':.04,'robot/arm/mount-y-m':0,'robot/arm/mount-z-m':.1,
      'robot/payload/size-x-m':.034,'robot/payload/size-y-m':.12,'robot/payload/size-z-m':.09
    });
    const packet = {instance_id:'01',model:'F450_PX4',tree_generation:4,state:'paused',
      timestamp:f[0],capture_monotonic_us:f[0]*1e6,latitude_deg:0,longitude_deg:0,altitude_m:-f[3],
      att:f.slice(4,7),properties,scene_property_age_ms:Object.fromEntries(Object.keys(properties).map(k=>[k,0]))};
    await ev(`robotTest.emit('scene-frames', [${JSON.stringify(packet)}])`);
    await until(`robotTest.object('workshop-f450-01') && ${table}?.visible && Math.abs(${aircraft}.userData.displayTime-${f[0]})<.0001`);
    // Compare relative transforms, independent of the editor's chosen geodetic origin.
    assert.ok(await ev(`Math.abs(${box}.position.y-${table}.position.y+${f[12]})<.0001 &&
      Math.abs(${box}.position.z-${table}.position.z+${f[10]}-1.15)<.0001 &&
      Math.abs(${aircraft}.position.z-${table}.position.z+${f[1]}-1.15)<.0001 &&
      Math.abs(${palm}.position.y+150+${f[7]}*1000)<.01 &&
      Math.abs(${finger}.position.z+50-${f[8]}*1000)<.01 &&
      Math.abs(robotTest.object('scene-hoverarm-01').position.z+40)<.001`), 'F450 geometry at '+t);
  }
  await until("robotTest.requests.some(r => ['robot/table-north-m','robot/table-east-m','robot/arm/vertical-gripper','robot/joint[2]/position','propulsion/engine[3]/propeller-rpm'].every(k=>r.keys.includes(k)))");
  await ui.click("document.querySelector('.scene-more summary')");
  await ui.click("[...document.querySelectorAll('.scene-more button')].find(b=>b.innerText.includes('PX4'))");
  await until("document.querySelector('.f450-studio output')");
  await ui.click("document.querySelector('.f450-studio button')");
  await until("!document.querySelector('.f450-studio')");
  // A loaded airfield has its own datum. Zero is a valid live terrain elevation.
  await send('Page.reload');
  await until("document.querySelector('input[aria-label=参考地面海拔]')?.value === '582.57'");
  await ev("robotTest.emit('scene-frames', [robotTest.frame(1, 'paused', 'WorkshopQuad')])");
  await until("document.querySelector('input[aria-label=参考地面海拔]')?.value === ''");
  assert.equal(await ev("document.querySelector('[data-source=agl] .scene-value-number')?.textContent"), (.55).toFixed(1));
  await until("Math.abs(robotTest.object('scene-aircraft-01')?.position.y - .55) < .001");
  assert.deepEqual(ui.errors, []);
  console.log('HoverArm: WebGL subscribes, grasps, carries, places and clears the box across instance reloads.');
} finally {
  await ui.close();
}
