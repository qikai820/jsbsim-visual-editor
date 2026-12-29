// Real WebGL rendering and Tauri event contract with isolated IPC; no board I/O.
// Run with Node 20 --experimental-websocket against a running Vite server.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
const base = process.argv[2] || 'http://127.0.0.1:5185';
const name = `.flight-scene-test-${process.pid}`;
const html = new URL(`../client/${name}.html`, import.meta.url);
const module = new URL(`../client/${name}.tsx`, import.meta.url);
const rootsModule = new URL(`../client/${name}-roots.ts`, import.meta.url);
const profile = await mkdtemp(path.join(tmpdir(), 'flight-scene-chrome-'));
await writeFile(html, `<html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`);
await writeFile(rootsModule, `export {_roots as roots} from '@react-three/fiber';`);
await writeFile(module, `import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{_roots}from'@react-three/fiber';import FlightScene from './src/components/flight-scene/FlightScene';import{useSignalMonitor}from'./src/sim/useSignalMonitor';import{sceneSignalKeys}from'./src/sim/sceneSignals';import './src/App.css';window.__sceneRoots=_roots;function Harness(){const[target,setTarget]=useState(null);useSignalMonitor(target?.instance||'01',target?sceneSignalKeys(target.model):[]);return <div style={{display:'flex',height:'100vh'}}><FlightScene onClose={()=>{window.__closed=true}} slots={{'01':'voliro_t','02':'F450'}} onMonitorTargetChange={setTarget}/></div>}createRoot(document.getElementById('root')).render(<Harness/>);`);
const chrome = spawn('/usr/bin/google-chrome-stable', ['--headless=new', '--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let ws;
try {
  const endpoint = await new Promise((resolve, reject) => {
    let out = ''; const timer = setTimeout(() => reject(Error('Chrome timeout')), 15000);
    chrome.stderr.on('data', chunk => { out += chunk; const found = out.match(/DevTools listening on (ws:\/\/[^\s]+)/); if (found) { clearTimeout(timer); resolve(found[1]); } });
  });
  const page = (await fetch(`http://${new URL(endpoint).host}/json/list`).then(r => r.json())).find(p => p.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(resolve => ws.addEventListener('open', resolve, { once: true }));
  let sequence = 0; const pending = new Map(), exceptions = [], shaderErrors = [];
  ws.addEventListener('message', event => { const m = JSON.parse(event.data), p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result); } if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params.exceptionDetails.text + ' ' + (m.params.exceptionDetails.exception?.description || '')); });
  ws.addEventListener('message', event => { const m = JSON.parse(event.data); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') { const message = m.params.args.map(arg => arg.value || arg.description || '').join(' '); if (/WebGLProgram|Shader Error|VALIDATE_STATUS/.test(message)) shaderErrors.push(message); } });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
  const until = async expression => { for (let i = 0; i < 150; i++) { if (await evaluate('Boolean(' + expression + ')')) return; await new Promise(r => setTimeout(r, 100)); } throw Error(`Timeout ${expression}\n${await evaluate('document.body.innerText')}\n${exceptions.join('\n')}`); };
  const clickText = text => evaluate(`(()=>{const button=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});if(!button)throw Error('No button '+${JSON.stringify(text)});button.click()})()`);
  const toggleScenePause = async () => {
    await evaluate(`document.querySelector('.scene-more > summary').click()`);
    const button = `document.querySelector('.scene-more[open] .scene-more-pause-action:enabled')`;
    await until(button);
    await evaluate(`${button}.click()`);
  };
  const doubleClickWorkspace = async () => {
    const { x, y } = await evaluate(`(() => {
      const rect = document.querySelector('.workspace-menu-trigger').getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    for (const clickCount of [1, 2]) {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount });
    }
  };
  const screenshot = async file => { const r = await send('Page.captureScreenshot', { format: 'png' }); await writeFile(file, Buffer.from(r.data, 'base64')); };
  const connectRoots = () => evaluate(`import('/${name}-roots.ts').then(module=>{window.__sceneRoots=module.roots;return true})`);
  const assetStates = `(()=>{const root=window.__sceneRoots?.get(document.querySelector('canvas'));if(!root)return [];const maps=new Map();root.store.getState().scene.traverse(o=>{const map=o.material?.map||o.material?.uniforms?.map?.value;if(map?.userData.polyHaven)maps.set(map.uuid,map.userData.polyHaven)});return [...maps.values()]})()`;
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  // Every photograph must come from the app bundle, even with its publisher's
  // API and CDN unavailable at runtime.
  await send('Network.setBlockedURLs', { urls: ['https://*.polyhaven.com/*', 'https://*.polyhaven.org/*'] });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('jsbsim-language','zh-CN');
    const mockFlightController = new URLSearchParams(location.search).has('mockFlightController');
    if (mockFlightController) localStorage.setItem('jsbsim-display-scale','1');
    if(location.pathname.includes('.flight-scene-test-') || mockFlightController) {
      const interval=window.setInterval.bind(window);window.__holdInspector=false;
      window.setInterval=(callback,delay,...args)=>interval(()=>{if(delay!==200||!window.__holdInspector)callback(...args)},delay);
      const callbacks=new Map(),events=new Map();let id=0;window.__calls=[];window.__events=events;window.__sampleQueue=[];
      window.__emit=(event,payload)=>{for(const [eventId,callback]of events.get(event)||[])callback({event,id:eventId,payload})};
      window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
      window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},transformCallback(callback){const next=++id;callbacks.set(next,callback);return next},unregisterCallback(next){callbacks.delete(next)},invoke:async(command,args)=>{
        if(command==='plugin:event|listen'){const eventId=++id;if(!events.has(args.event))events.set(args.event,new Map());events.get(args.event).set(eventId,callbacks.get(args.handler));return eventId}
        if(command==='plugin:event|unlisten'){events.get(args.event)?.delete(args.eventId);return}
        if(command==='sim_monitor_snapshot')return window.__sampleQueue.splice(0);
        if(mockFlightController){
          if(command==='sim_status')return {external:true,connected:true,running:false,state:'stopped',flightController:window.__controller??null};
          if(command==='telemetry_record_status')return {recording:false,written:0,dropped:0};
          if(command==='plugin:window|is_maximized')return false;
          if(command==='plugin:window|inner_size')return {width:innerWidth,height:innerHeight};
          if(command==='plugin:window|scale_factor')return 1;
          return null;
        }
        window.__calls.push({command,args});return{sent:true};
      }};
    }
  ` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${base}/${name}.html` });
  await until(`document.querySelector('.scene-empty') && window.__events.get('scene-frames')?.size===1`);
  await until(`(${assetStates}).length===6 && (${assetStates}).every(asset=>asset.state==='ready')`);
  assert.equal(await evaluate(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().gl.capabilities.isWebGL2`), true, 'scenery shader checks must exercise GLSL ES 3.00 as used on desktop');
  assert.deepEqual(await evaluate(`(${assetStates}).map(asset=>asset.asset).sort()`), ['asphalt_02','concrete_floor_01','concrete_floor_01','concrete_floor_01','grass_ground','kloppenheim_03_puresky'], 'all photographic surfaces including the apron are loaded from the bundle');
  await until(`(()=>{const scene=window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene;
    const loaded=new Set();scene.traverse(o=>{for(const map of [o.material?.map,o.material?.uniforms?.turfMap?.value]){
      if(map?.userData.airfield?.state==='ready')loaded.add(map.userData.airfield.asset)
    }});return ['foliage','hangar','turf'].every(key=>loaded.has(key))})()`);
  assert.equal(await evaluate(`document.querySelector('[data-testid=flight-scene]').dataset.mode`), 'live');
  // Telemetry/FPS refreshes must leave native layer controls untouched. Even
  // assigning the same checked value invalidates their paint in desktop WebKit.
  await evaluate(`window.__layerInputs=[...document.querySelectorAll('.scene-layer-list input')];window.__layerWrites=0;
    for(const input of window.__layerInputs){const checked=Object.getOwnPropertyDescriptor(input,'checked');
      Object.defineProperty(input,'checked',{configurable:true,get(){return checked.get.call(this)},set(value){window.__layerWrites++;checked.set.call(this,value)}})};true`);
  await new Promise(r => setTimeout(r, 700));
  assert.equal(await evaluate('window.__layerWrites'), 0, 'inspector refresh must not rewrite unchanged layer controls');
  assert.ok(await evaluate(`window.__layerInputs.every((input,i)=>input===document.querySelectorAll('.scene-layer-list input')[i])`), 'layer controls keep their DOM identity');
  await until(`window.__calls.some(c=>c.command==='sim_monitor_subscribe'&&c.args.instanceId===1&&c.args.keys.includes('fcs/voliro_t/pitch-rad')&&c.args.keys.includes('fcs/voliro_t/rpm[5]')&&c.args.keys.length<=32)`);
  await evaluate(`(async()=>{const{demoPackets}=await import('/src/sim/flightSceneState.ts');window.__packets=demoPackets(12);Object.assign(window.__packets[0],{roll_deg:-12,pitch_deg:-10});window.__emit('scene-frames',window.__packets)})()`);
  await until(`document.querySelectorAll('[data-aircraft]').length===8 && !document.querySelector('.scene-empty')`);
  await until(`document.querySelector('.scene-status').textContent.includes('8 / 8 在线')`);
  assert.equal(await evaluate(`document.querySelector('.scene-inspector header strong').textContent`), '01 · voliro_t');
  await evaluate(`document.querySelector('button[aria-label="姿态趋势"]').click()`);
  await until(`document.querySelector('.scene-trend svg > path')?.getAttribute('d')`);
  const attitudeTicks = await evaluate(`Array.from(document.querySelectorAll('.scene-trend svg > g > text'), node => parseFloat(node.textContent))`);
  assert.ok(attitudeTicks[0] < -12 && attitudeTicks.at(-1) > -10 && attitudeTicks.at(-1) < 0, 'an entirely negative trend fits the observed attitudes');
  await evaluate(`document.querySelector('.scene-trend-close').click()`);
  // The desktop publishes ordinary telemetry before its detailed scene batch.
  // Allow React's inspector refresh to run between them to expose blanking.
  for (const time of [12.2, 12.4]) {
    await evaluate(`(async()=>{const{demoPackets}=await import('/src/sim/flightSceneState.ts');const frame=demoPackets(${time})[0];delete frame.properties;delete frame.scene_property_age_ms;delete frame.groundspeed_mps;window.__emit('telemetry',frame)})()`);
    await new Promise(r => setTimeout(r, 300));
    assert.notEqual(await evaluate(`document.querySelector('.scene-tilt b').textContent`), '—', 'interleaved ordinary event cannot blank tilt');
    assert.ok(await evaluate(`[...document.querySelectorAll('.scene-motor b')].every(el=>el.textContent!=='—')`), 'motor values remain present between the two event channels');
    assert.ok(await evaluate(`!document.querySelector('.scene-metrics>div:first-child strong').textContent.includes('—')`), 'AGL remains present');
    assert.ok(await evaluate(`!document.querySelector('.scene-metrics>div:nth-child(2) strong').textContent.includes('—')`), 'groundspeed remains present');
    await evaluate(`(async()=>{const{demoPackets}=await import('/src/sim/flightSceneState.ts');window.__emit('scene-frames',demoPackets(${time + .04}))})()`);
  }
  await evaluate(`(async()=>{const{demoPackets}=await import('/src/sim/flightSceneState.ts');window.__packets=demoPackets(13);window.__nativeAt=performance.now();window.__emit('scene-frames',window.__packets)})()`);
  await until(`window.__sceneRoots.get(document.querySelector('canvas'))?.store.getState().scene.getObjectByName('scene-tilt-01-0')`);
  // Servo geometry must update from actual samples even while the 200 ms
  // inspector timer is held. Repeating prevents the 1 Hz FPS render masking lag.
  await evaluate('window.__holdInspector=true');
  let sampleSequence=0;
  for (const angle of [.45, -.55, .9]) {
    sampleSequence++;
    await evaluate(`(()=>{const revision=window.__calls.filter(c=>c.command==='sim_monitor_subscribe'&&c.args.instanceId===1&&c.args.keys.length).at(-1).args.revision;window.__sampleQueue.push({instance_id:'01',model:'voliro_t',tree_generation:'demo',state:'running',timestamp:${13 + sampleSequence * .01},monitor:{version:1,revision,sequence:${sampleSequence},samples:{'fcs/voliro_t/pitch-rad':[${angle},${13 + sampleSequence * .01},false]}}})})()`);
    // The inspector stays held throughout; wait for a rendered frame rather
    // than a 250 ms wall-clock budget on the software WebGL renderer.
    await until(`Math.abs(window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-tilt-01-0').rotation.x+${angle})<.0001`);
  }
  await evaluate('window.__holdInspector=false');
  await until(`document.querySelector('.scene-mechanism-status').textContent.includes('高速采样')`);
  // Actual RPM is sampled independently of the inspector render timer.
  await until(`window.__sceneRoots.get(document.querySelector('canvas'))?.store.getState().scene.getObjectByName('scene-rotor-01-0')`);
  await evaluate(`window.__rotorSequence=4;window.__pushRotor=(samples,t)=>{const revision=window.__calls.filter(c=>c.command==='sim_monitor_subscribe'&&c.args.instanceId===1&&c.args.keys.length).at(-1).args.revision;window.__sampleQueue.push({instance_id:'01',model:'voliro_t',tree_generation:'demo',state:'running',timestamp:t,monitor:{version:1,revision,sequence:window.__rotorSequence++,samples:Object.fromEntries(Object.entries(samples).map(([i,rpm])=>[Number.isInteger(Number(i))?'fcs/voliro_t/rpm['+i+']':i,[rpm,t,false]]))}})};window.__pushRotor({0:2400,4:1200,5:400,'fcs/voliro_t/rpm-model/version':1,'fcs/voliro_t/rpm-model/tail-calibrated':0},13.04)`);
  await until(`document.querySelector('.scene-rpm-row[data-rotor="0"]').textContent.includes('2400')`);
  assert.ok(await evaluate(`document.querySelector('.scene-rpm-row[data-rotor="4"]').textContent.includes('未标定')`),'uncalibrated tail model state is identified');
  await until(`(()=>{const d=window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-rotor-01-0').userData;return d.rpm===2400 && Math.abs(d.visualAngularVelocity)<Math.abs(d.angularVelocity)})()`);
  assert.equal(await evaluate(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-rotor-01-0').parent.parent.position.x`),.45,'M1 is the right upper rotor');
  assert.equal(await evaluate(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-rotor-01-1').parent.position.y`),-.055,'M2 is the right lower rotor');
  assert.ok(await evaluate(`(()=>{const s=window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene;return s.getObjectByName('scene-rotor-01-0').userData.angularVelocity>0 && s.getObjectByName('scene-rotor-01-1').userData.angularVelocity<0 && s.getObjectByName('scene-rotor-01-4').userData.angularVelocity<0 && s.getObjectByName('scene-rotor-01-5').userData.angularVelocity>0})()`),'coaxial pair and opposed tail rotors follow the sampled directions');
  await evaluate(`window.__holdInspector=true;window.__pushRotor({0:0},13.05)`);
  await until(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-rotor-01-0').userData.angularVelocity===0`);
  const stoppedAngle=await evaluate(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-rotor-01-0').rotation.y`);
  await new Promise(r=>setTimeout(r,100));
  assert.equal(await evaluate(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-rotor-01-0').rotation.y`),stoppedAngle,'zero measured RPM stops geometry even with nonzero ESC and the inspector timer held');
  await evaluate('window.__holdInspector=false');
  // The preceding GPU checks can outlast pose freshness on slow software GL.
  // Supply a new F450 pose before testing its live-only pause control.
  await evaluate(`window.__emit('scene-frames',[{...window.__packets[1],timestamp:13.06,capture_monotonic_us:13.06e6}])`);
  await evaluate(`document.querySelector('[data-aircraft="02"]').click()`);
  await until(`document.querySelector('.scene-inspector header strong').textContent==='02 · F450'`);
  await toggleScenePause();
  await until(`window.__calls.some(c=>c.command==='sim_instance_control')`);
  assert.deepEqual(await evaluate(`window.__calls.find(c=>c.command==='sim_instance_control').args`), { instanceId: '02', action: 'pause' });
  await evaluate(`document.querySelector('[data-aircraft="01"]').click()`);
  await until(`document.querySelector('.scene-inspector header strong').textContent==='01 · voliro_t'`);
  // Re-sending cached frames must not hide disconnection.
  await evaluate(`window.__cached=setInterval(()=>window.__emit('scene-frames',window.__packets.map(p=>({...p,age_ms:5000}))),100)`);
  await until(`document.querySelector('.scene-stale')`);
  await until(`document.querySelector('.scene-tilt .scene-value-stale')`);
  assert.notEqual(await evaluate(`document.querySelector('.scene-tilt b').textContent`), '—', 'expired sampling is marked, not repeatedly blanked');
  await evaluate('clearInterval(window.__cached)');
  // Reproduce the live symptom: the native pose is stale while monitor packets
  // still arrive. Only six new measured pose channels may restore the aircraft.
  const beforePose = await evaluate(`(()=>{const o=window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-aircraft-01');return {p:o.position.toArray(),q:o.quaternion.toArray()}})()`);
  await evaluate(`window.__holdInspector=true;window.__poseKeys=['position/lat-geod-deg','position/long-gc-deg','position/h-sl-meters','attitude/phi-rad','attitude/theta-rad','attitude/psi-rad'];window.__poseValues=[34.0722,108.998,610,Math.PI/6,-Math.PI/9,Math.PI/2];window.__pushPose=(start,end,sequence,t)=>{const revision=window.__calls.filter(c=>c.command==='sim_monitor_subscribe'&&c.args.instanceId===1&&c.args.keys.length).at(-1).args.revision;window.__sampleQueue.push({instance_id:'01',model:'voliro_t',tree_generation:'demo',state:'running',timestamp:t,monitor:{version:1,revision,sequence,samples:Object.fromEntries(window.__poseKeys.slice(start,end).map((key,i)=>[key,[window.__poseValues[start+i],t,false]]))}})};window.__pushPose(0,4,6,14)`);
  await new Promise(r=>setTimeout(r,80));
  assert.deepEqual(await evaluate(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-aircraft-01').position.toArray()`),beforePose.p,'an incomplete pose cycle cannot move the aircraft');
  await evaluate(`window.__pushPose(4,6,7,14.02)`);
  await until(`(()=>{const o=window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-aircraft-01');return o.position.distanceTo({x:${beforePose.p[0]},y:${beforePose.p[1]},z:${beforePose.p[2]}})>10 && o.quaternion.toArray().some((v,i)=>Math.abs(v-${JSON.stringify(beforePose.q)}[i])>.01)})()`);
  await evaluate('window.__holdInspector=false');
  await until(`document.querySelector('.scene-pose-status').textContent.includes('位姿高速采样') && !document.querySelector('.scene-stale')`);
  assert.ok(await evaluate(`document.querySelector('.scene-attitude dl').textContent.includes('30.0°')`),'measured radians reach the attitude inspector as degrees');
  assert.ok(await evaluate(`document.querySelector('.scene-position').textContent.includes('34.0722000°')`),'measured geodetic latitude reaches the position inspector');
  await evaluate(`window.__servoSequence=8;window.__servoOnly=setInterval(()=>{const revision=window.__calls.filter(c=>c.command==='sim_monitor_subscribe'&&c.args.instanceId===1&&c.args.keys.length).at(-1).args.revision;window.__sampleQueue.push({instance_id:'01',model:'voliro_t',tree_generation:'demo',state:'running',timestamp:15,monitor:{version:1,revision,sequence:window.__servoSequence++,samples:{'fcs/voliro_t/pitch-rad':[.5,15,false]}}})},100)`);
  await until(`document.querySelector('.scene-stale')`);
  assert.ok(await evaluate(`document.querySelector('.scene-mechanism-status').textContent.includes('机构高速采样')`),'fresh servo traffic does not conceal loss of measured body pose');
  await evaluate('clearInterval(window.__servoOnly)');
  // Reboot with the same tree generation: low counters first trigger a new
  // VMON nonce, and only its acknowledgement may restart measured pose time.
  await new Promise(r=>setTimeout(r,2100));
  const oldRevision=await evaluate(`window.__calls.filter(c=>c.command==='sim_monitor_subscribe'&&c.args.instanceId===1&&c.args.keys.length).at(-1).args.revision`);
  await evaluate(`window.__pushPose(0,4,1,.1)`);
  await until(`window.__calls.filter(c=>c.command==='sim_monitor_subscribe'&&c.args.instanceId===1&&c.args.keys.length).at(-1).args.revision!==${oldRevision}`);
  assert.ok(await evaluate(`!!document.querySelector('.scene-stale')`),'renewing the subscription alone cannot freshen pose');
  await evaluate(`window.__poseValues=[34.073,109.002,620,Math.PI/3,0,Math.PI];window.__pushPose(0,4,2,.2)`);
  await new Promise(r=>setTimeout(r,60));
  await evaluate(`window.__pushPose(4,6,3,.22)`);
  await until(`!document.querySelector('.scene-stale') && document.querySelector('.scene-attitude dl').textContent.includes('60.0°')`);
  assert.ok(await evaluate(`document.querySelector('.scene-position').textContent.includes('34.0730000°')`),'same-generation reboot recovers measured position');
  await evaluate(`window.__oldNative=setInterval(()=>window.__emit('scene-frames',window.__packets.map(p=>({...p,age_ms:performance.now()-window.__nativeAt}))),50)`);
  await new Promise(r=>setTimeout(r,400));
  assert.ok(await evaluate(`!document.querySelector('.scene-stale') && document.querySelector('.scene-attitude dl').textContent.includes('60.0°')`),'old native cache cannot undo recovered post-reboot measurements');
  await evaluate(`clearInterval(window.__oldNative)`);
  await clickText('演示场景');
  await until(`document.querySelector('[data-testid=flight-scene]').dataset.mode==='demo' && document.querySelectorAll('[data-aircraft]').length===8`);
  assert.equal(await evaluate(`window.__events.get('scene-frames').size`), 0, 'native subscription is released in demo mode');
  for (let i = 0; i < 5; i++) {
    const initial = i < 3;
    await evaluate(`window.__layerInputs[${i}].click()`);
    await until(`window.__layerInputs[${i}].checked===${!initial}`);
    await evaluate(`window.__layerInputs[${i}].click()`);
    await until(`window.__layerInputs[${i}].checked===${initial}`);
  }
  await evaluate(`document.querySelector('button[aria-label="场景图层"]').click()`);
  await until(`window.__layerInputs[0].getClientRects().length>0`);
  await evaluate(`window.__layerInputs[0].focus();window.__layerWrites=0`);
  await new Promise(r => setTimeout(r, 1200));
  assert.equal(await evaluate('window.__layerWrites'), 0, 'running fleet telemetry and FPS updates leave the layer controls untouched');
  assert.ok(await evaluate('document.activeElement===window.__layerInputs[0]'), 'layer keyboard focus survives telemetry updates');
  await evaluate(`document.querySelector('button[aria-label="收起侧栏"]').click()`);
  for (const label of ['自由', '地面', '机载', '第一视角', '编队', '跟随']) {
    await evaluate(`document.querySelector('.scene-camera-select summary').click()`);
    await evaluate(`Array.from(document.querySelectorAll('.scene-camera-select[open] .scene-camera-tabs button')).find(button => button.textContent === ${JSON.stringify(label)}).click()`);
    await until(`document.querySelector('.scene-camera-tabs button.active').textContent===${JSON.stringify(label)}`);
    if (label === '第一视角') {
      const viewMatches = id => `(() => {
        const {camera, controls, scene} = window.__sceneRoots.get(document.querySelector('canvas')).store.getState();
        const aircraft = scene.getObjectByName('scene-aircraft-${id}');
        const other = scene.getObjectByName('scene-aircraft-${id === '01' ? '02' : '01'}');
        const eye = aircraft.localToWorld(camera.position.clone().set(0, .15, -.25));
        return !controls.enabled && !aircraft.visible && other.visible
          && camera.position.distanceTo(eye) < 1e-5 && Math.abs(camera.quaternion.dot(aircraft.quaternion)) > 1 - 1e-8;
      })()`;
      await until(viewMatches('01'));
      assert.match(await evaluate(`document.querySelector('.scene-viewport-caption').textContent`), /第一视角 01/);
      assert.ok(await evaluate(`Array.from(document.querySelectorAll('.scene-aircraft-label')).every(label=>!label.textContent.startsWith('01 · '))`));
      await evaluate(`document.querySelector('[data-aircraft="02"]').click()`);
      await until(viewMatches('02'));
      await evaluate(`document.querySelector('[data-aircraft="01"]').click()`);
      await until(viewMatches('01'));
    }
  }
  await until(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-aircraft-01').visible`);
  const callsBefore = await evaluate(`window.__calls.filter(c=>c.command==='sim_instance_control').length`);
  await toggleScenePause();
  await new Promise(r => setTimeout(r, 2300));
  assert.equal(await evaluate(`!!document.querySelector('.scene-stale')`), false, 'paused demo remains connected');
  // Exercise a wide field view: scenery should stay inexpensive with all eight
  // aircraft present, and toggling layers must reuse its GPU resources.
  await evaluate(`document.querySelector('.scene-camera-tabs button').click()`);
  await new Promise(r => setTimeout(r, 100));
  await evaluate(`(()=>{const s=window.__sceneRoots.get(document.querySelector('canvas')).store.getState();s.camera.position.set(120,52,110);s.controls.target.set(10,-9,-95);s.controls.update()})()`);
  await new Promise(r => setTimeout(r, 400));
  const rendering = await evaluate(`(()=>{const s=window.__sceneRoots.get(document.querySelector('canvas')).store.getState();return {calls:s.gl.info.render.calls,triangles:s.gl.info.render.triangles,textures:s.gl.info.memory.textures,geometries:s.gl.info.memory.geometries,shadows:s.gl.shadowMap.enabled}})()`);
  // Four instanced tree meshes plus one shadow batch replace the three old
  // tree batches. The hangar shell also combines the former wall and door.
  const treeTriangleDelta = 32 * (896 - 80);
  assert.ok(rendering.calls <= 241, `eight-aircraft draw budget: ${JSON.stringify(rendering)}`);
  // F-35 contributes 190514 triangles; the detailed MorphQuad adds ~20k.
  assert.ok(rendering.triangles < 226000 + treeTriangleDelta, `eight-aircraft plus detailed F-35/MorphQuad triangle budget: ${JSON.stringify(rendering)}`);
  assert.ok(rendering.textures >= 36 && rendering.textures <= 37, 'ten environment maps, 25 F-35 maps, one neutral PBR light probe and at most one carbon map');
  assert.equal(rendering.shadows, false, 'scenery never enables a shadow-map render pass');
  const surfaceIds = await evaluate(`(()=>{const s=window.__sceneRoots.get(document.querySelector('canvas')).store.getState(),ids=new Set();s.scene.traverse(o=>{if(o.material?.map)ids.add(o.material.map.uuid);if(o.material?.uniforms?.map?.value)ids.add(o.material.uniforms.map.value.uuid)});return [...ids].sort()})()`);
  await screenshot('/tmp/jsbsim-flight-scene-scenery.png');
  await screenshot('/tmp/jsbsim-flight-scene-polyhaven.png');
  const viewportClip = await evaluate(`(()=>{const r=document.querySelector('.scene-viewport').getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()`);
  const gridOn = (await send('Page.captureScreenshot', { format: 'png', clip: viewportClip })).data;
  await evaluate(`document.querySelector('.scene-layer-list input').click()`);
  await new Promise(r => setTimeout(r, 300));
  assert.deepEqual(await evaluate(`(()=>{const s=window.__sceneRoots.get(document.querySelector('canvas')).store.getState(),ids=new Set();s.scene.traverse(o=>{if(o.material?.map)ids.add(o.material.map.uuid);if(o.material?.uniforms?.map?.value)ids.add(o.material.uniforms.map.value.uuid)});return [...ids].sort()})()`), surfaceIds, 'layer changes and inspector refresh reuse the same surface maps');
  assert.ok(await evaluate(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().gl.info.memory.textures<=37`), 'layers reuse the bundled environment, F-35 maps and light probe');
  await new Promise(r => setTimeout(r, 250));
  const gridOff = (await send('Page.captureScreenshot', { format: 'png', clip: viewportClip })).data;
  assert.ok(gridOn !== gridOff, 'grid switch changes the rendered viewport pixels');
  assert.equal(await evaluate(`document.querySelector('.scene-layer-list input').checked`), false);
  await evaluate(`document.querySelector('.scene-layer-list input').click()`);
  await toggleScenePause();
  await new Promise(r => setTimeout(r, 300));
  const runningRendering = await evaluate(`(()=>{const s=window.__sceneRoots.get(document.querySelector('canvas')).store.getState();return {calls:s.gl.info.render.calls,triangles:s.gl.info.render.triangles}})()`);
  // Photo shell/pods and lofted MSC blades add detail; keep the draw-call cap.
  // Nine F-35 materials, transparent canopy passes, its shadow and the apron.
  assert.ok(runningRendering.calls <= 256 && runningRendering.triangles < 228000 + treeTriangleDelta, `running eight-aircraft plus detailed F-35/MorphQuad budget: ${JSON.stringify(runningRendering)}`);
  await evaluate(`document.querySelector('.scene-camera-tabs button:nth-child(2)').click()`);
  assert.equal(await evaluate(`window.__calls.filter(c=>c.command==='sim_instance_control').length`), callsBefore, 'demo pause/resume never sends flight-control commands');
  await screenshot('/tmp/jsbsim-flight-scene-1600.png');
  await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false });
  await screenshot('/tmp/jsbsim-flight-scene-1024.png');
  assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth'), true);
  await evaluate('window.__layerWrites=0');
  await new Promise(r => setTimeout(r, 700));
  assert.equal(await evaluate('window.__layerWrites'), 0, 'narrow layout retains the layer controls during telemetry updates');
  await clickText('退出演示');
  await until(`document.querySelector('.scene-empty') && window.__events.get('scene-frames')?.size===1`);
  // The approved Voliro fallback uses the actual ESC output and the bench
  // curve, with no fabricated tail RPM value.
  await evaluate(`(async()=>{const{demoPackets}=await import('/src/sim/flightSceneState.ts');window.__bench=demoPackets(20)[0];for(const k of Object.keys(window.__bench.properties))if(k.includes('/rpm['))delete window.__bench.properties[k];for(let i=0;i<6;i++)window.__bench.properties['/fcs/esc-out['+i+']']=i===4?.5:i===5?0:.33;window.__emit('scene-frames',[window.__bench])})()`);
  await until(`document.querySelector('.scene-rpm-row[data-rotor="0"]').dataset.source==='bench' && document.querySelector('.scene-rpm-row[data-rotor="0"]').textContent.includes('2465')`);
  assert.equal(await evaluate(`document.querySelector('.scene-rpm-row[data-rotor="4"]').dataset.source`),'visual');
  assert.ok(await evaluate(`document.querySelector('.scene-rpm-row[data-rotor="4"]>div').textContent==='随输出'`),'tail indication does not display an invented RPM');
  await until(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-rotor-01-4').userData.angularVelocity<0`);
  await until(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-ground-shade-01').visible`);
  await evaluate(`(()=>{const input=document.querySelector('input[aria-label="参考地面海拔"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'650');input.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await until(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-ground-shade-01').visible`); // Fixed georeference keeps the field/shade baseline stable.
  await evaluate(`(()=>{const input=document.querySelector('input[aria-label="参考地面海拔"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'');input.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await until(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-ground-shade-01').visible`);
  // Keep this sample fresh after the preceding UI operations, and wait for a
  // rendered phase change rather than assuming a frame arrives within 90 ms.
  const rotatingAngle=await evaluate(`(()=>{window.__bench={...window.__bench,timestamp:20.01,capture_monotonic_us:20.01e6};window.__emit('scene-frames',[window.__bench]);return window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-rotor-01-0').rotation.y})()`);
  await until(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-rotor-01-0').rotation.y!==${rotatingAngle}`);
  assert.notEqual(await evaluate(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-rotor-01-0').rotation.y`),rotatingAngle,'bench RPM animates the actual blade mesh');
  await evaluate(`document.querySelector('.scene-rpm').scrollIntoView({block:'center'})`);
  await screenshot('/tmp/jsbsim-flight-scene-rpm.png');
  await evaluate(`window.__bench={...window.__bench,timestamp:20.04,capture_monotonic_us:20.04e6,state:'paused'};window.__emit('scene-frames',[window.__bench])`);
  await until(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-rotor-01-0').userData.angularVelocity===0`);

  // MorphQuad uses four independent two-axis gimbals and eight three-blade rotors.
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await evaluate(`(async()=>{const{demoPackets}=await import('/src/sim/flightSceneState.ts');window.__morph={...demoPackets(30)[7],instance_id:'01',roll_deg:0,pitch_deg:0,yaw_deg:0};window.__emit('scene-frames',[window.__morph])})()`);
  await until(`document.querySelector('.scene-inspector header strong').textContent==='01 · MorphQuad' && document.querySelectorAll('.scene-gimbal-row').length===4 && document.querySelectorAll('.scene-rpm-row').length===8`);
  await until(`window.__calls.some(c=>c.command==='sim_monitor_subscribe'&&c.args.instanceId===1&&c.args.keys.length===32&&c.args.keys.includes('fcs/gimbal-inner-rad[3]')&&c.args.keys.includes('propulsion/engine[7]/propeller-rpm'))`);
  const morphGeometry = await evaluate(`(()=>{const s=window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene;return Array.from({length:4},(_,i)=>{const p=s.getObjectByName('scene-gimbal-outer-01-'+i).parent;return [p.position.x,p.position.y,p.position.z]})})()`);
  assert.deepEqual(morphGeometry, [[.203,0,-.190],[-.203,0,-.190],[-.203,0,.190],[.203,0,.190]]);
  await until(`(()=>{const s=window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene;return Array.from({length:4},(_,i)=>s.getObjectByName('scene-rotor-01-'+(i*2))?.userData.angularVelocity*s.getObjectByName('scene-rotor-01-'+(i*2+1))?.userData.angularVelocity<0).every(Boolean)})()`);
  assert.equal(await evaluate(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-rotor-01-7').children[0].count`),3,'MorphQuad uses three blades per propeller');
  await evaluate(`window.__holdInspector=true;window.__morphSequence=1;window.__pushGimbal=(a,b)=>{const revision=window.__calls.filter(c=>c.command==='sim_monitor_subscribe'&&c.args.instanceId===1&&c.args.keys.length).at(-1).args.revision;window.__sampleQueue.push({instance_id:'01',model:'MorphQuad',tree_generation:'demo',state:'running',timestamp:30.1+window.__morphSequence*.01,monitor:{version:1,revision,sequence:window.__morphSequence++,samples:{'fcs/gimbal-outer-rad[0]':[a,30.1,false],'fcs/gimbal-inner-rad[0]':[b,30.1,false]}}})}`);
  for (const [a,b] of [[0,0],[.5,.35],[Math.PI,0],[-.8,-.4]]) {
    await evaluate(`window.__pushGimbal(${a},${b})`);
    await until(`(()=>{const s=window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene;return Math.abs(s.getObjectByName('scene-gimbal-outer-01-0').rotation.x+${a})<1e-6&&Math.abs(s.getObjectByName('scene-gimbal-inner-01-0').rotation.z+${b})<1e-6})()`);
    const direction = await evaluate(`(()=>{const s=window.__sceneRoots.get(document.querySelector('canvas')).store.getState(),outer=s.scene.getObjectByName('scene-gimbal-outer-01-0'),inner=s.scene.getObjectByName('scene-gimbal-inner-01-0');return s.camera.position.clone().set(0,1,0).applyQuaternion(inner.quaternion).applyQuaternion(outer.quaternion).toArray()})()`);
    const expected = [Math.sin(b), Math.cos(a)*Math.cos(b), -Math.sin(a)*Math.cos(b)];
    assert.ok(direction.every((value,i)=>Math.abs(value-expected[i])<1e-6),'gimbal hierarchy matches XML thrust direction, including inversion');
  }
  await evaluate('window.__holdInspector=false');
  await until(`document.querySelector('.scene-gimbal-row b').textContent.includes('-45.8')`);
  await evaluate(`window.__morph={...window.__morph,timestamp:30.3,capture_monotonic_us:30.3e6,state:'paused'};window.__emit('scene-frames',[window.__morph])`);
  await until(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-rotor-01-7').userData.angularVelocity===0`);
  await clickText('以所选飞机重设场景原点');
  await new Promise(r=>setTimeout(r,150));
  await evaluate(`(()=>{const s=window.__sceneRoots.get(document.querySelector('canvas')).store.getState(),p=s.scene.getObjectByName('scene-aircraft-01').position;s.camera.position.copy(p).add(s.camera.position.clone().set(.85,.65,1));s.controls.target.copy(p);s.controls.update();document.querySelector('.scene-inspector').scrollTop=280})()`);
  await new Promise(r=>setTimeout(r,250));
  await screenshot('/tmp/jsbsim-flight-scene-morphquad.png');
  const frozenGimbal = await evaluate(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-gimbal-outer-01-0').rotation.x`);
  await until(`document.querySelector('.scene-gimbal-row b.scene-value-stale')`);
  assert.equal(await evaluate(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-gimbal-outer-01-0').rotation.x`),frozenGimbal,'expired gimbal stays at the last measured angle');

  // Exercise the production App entry and lazy workspace navigation as well.
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${base}/?workspace=scene` });
  await connectRoots();
  await until(`document.querySelector('[data-testid=flight-scene]')`);
  assert.ok(await evaluate(`!!(document.querySelector('.sim-runtime-metrics') && document.querySelector('.sim-flight-controller') && document.querySelector('.sim-mcap-status'))`), 'scene retains board performance, flight controller and MCAP status');
  assert.equal(await evaluate(`Boolean(document.querySelector('.scene-toolbar :is(.scene-state,.scene-pause-toggle)'))`), false);
  await evaluate(`window.__sceneStart = document.querySelector('.sim-primary-action'); true`);
  assert.equal(await evaluate(`window.__sceneStart?.textContent.trim()`), '▶ 开始');
  const toolbarFits = `(() => {
    const toolbar = document.querySelector('.editor-toolbar');
    const bounds = toolbar.getBoundingClientRect();
    const zoom = Number(document.documentElement.style.getPropertyValue('--display-zoom')) || 1;
    const close = (actual, expected) => Math.abs(actual - expected) < 0.1;
    const expectedHeight = Math.max(32, Math.min(8 + bounds.width * 0.02, 48 * Math.min(1, zoom)));
    const workspaceButton = toolbar.querySelector('.workspace-menu-trigger');
    const workspaceBounds = workspaceButton.getBoundingClientRect();
    const headerBounds = toolbar.closest('.toolbar-shell').getBoundingClientRect();
    const workspaceFits = close(workspaceBounds.top, bounds.top) && close(workspaceBounds.left, bounds.left) &&
      close(workspaceBounds.height, 44.8 * zoom) &&
      close(bounds.bottom, headerBounds.bottom) && close(document.querySelector('.main-content').getBoundingClientRect().top, bounds.bottom);
    const selector = '.toolbar-center>.file-menu-anchor>.file-menu-trigger,.scene-breadcrumb,.scene-aircraft-select,.scene-toolbar-right>button,.scene-more>summary,.command-menus .file-menu-trigger,.sim-menu-wrap>:is(button,.sim-runtime-metrics),.sim-split-trigger>button,.toolbar-right>button,.native-window-controls>button';
    const controls = [...toolbar.querySelectorAll(selector)].map(element => ({ element, rect: element.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width && rect.height)
      .sort((a, b) => a.rect.left - b.rect.left);
    const hasMetricIcon = [...toolbar.querySelectorAll('.sim-metric-item svg, .metric-compact')]
      .some(icon => icon.getBoundingClientRect().width > 0);
    return hasMetricIcon && workspaceFits && close(bounds.height, expectedHeight) && controls.every(({ element, rect }, index) => {
      const fits = rect.left >= bounds.left && rect.right <= bounds.right &&
        Math.abs((rect.top + rect.bottom) / 2 - (bounds.top + bounds.bottom) / 2) <= 2 &&
        rect.left >= (index ? controls[index - 1].rect.right : workspaceBounds.right) - 0.5;
      const control = element.matches('.scene-breadcrumb') ? element.querySelector('button') : element;
      if (!fits || !control.matches('button,select,summary,.sim-runtime-metrics')) return fits;

      const controlBounds = control.getBoundingClientRect();
      const style = getComputedStyle(control);
      // Editor menu items share one rounded container. The other controls
      // (including the performance strip) have 16px outer corners at every zoom.
      const grouped = control.matches('.editor-toolbar:not(.toolbar-scene) .command-menu-triggers .file-menu-trigger');
      const leftRadius = grouped || control.matches('.sim-dropdown-toggle') ? 0 : 16;
      const rightRadius = grouped || control.matches('.sim-primary-action') ? 0 : 16;
      return close(controlBounds.height, bounds.height) && close(controlBounds.top, bounds.top) &&
        close(parseFloat(style.borderTopLeftRadius) * zoom, leftRadius) && close(parseFloat(style.borderBottomLeftRadius) * zoom, leftRadius) &&
        close(parseFloat(style.borderTopRightRadius) * zoom, rightRadius) && close(parseFloat(style.borderBottomRightRadius) * zoom, rightRadius);
    });
  })()`;
  const checkToolbarWidths = async () => {
    for (const [width, height, zoom] of [[2493, 1400, 1.55], [1600, 700, 0.8], [1600, 1000, 1.1], [1400, 900, 1], [1200, 1000, 0.85], [980, 1000, 0.75], [760, 1000, 0.75], [390, 1000, 0.75], [360, 1000, 0.75]]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await until(`innerWidth === ${width} && innerHeight === ${height} && (Number(document.documentElement.style.getPropertyValue('--display-zoom')) || 1) === ${zoom} && ${toolbarFits}`);
    }
  };
  await checkToolbarWidths();
  await evaluate(`window.__sceneStart.click()`);
  await until(`document.querySelector('.sim-dropdown-toggle').getAttribute('aria-expanded') === 'true'`);
  assert.ok(await evaluate(`(() => {
    const menu = document.querySelector('.sim-dropdown');
    const bounds = menu.getBoundingClientRect();
    return menu.textContent.includes('脚本选择') && menu.textContent.includes('模型') &&
      bounds.left >= 0 && bounds.right <= innerWidth;
  })()`), 'start without a target opens the full simulation menu inside the narrow scene window');
  await evaluate(`document.querySelector('.sim-dropdown-toggle').click()`);
  await evaluate(`document.querySelector('.scene-more > summary').click()`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.scene-more[open] .scene-more-compact-action')].filter(button => button.getBoundingClientRect().width > 0).map(button => button.textContent)`), ['编辑场景', '专注']);
  await evaluate(`document.querySelector('.scene-more > summary').click()`);
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await evaluate(`document.querySelector('.sim-flight-controller').click()`);
  assert.ok(await evaluate(`!!document.querySelector('[aria-label="飞控详细状态"]')`), 'flight controller details open in scene mode');
  await evaluate(`document.querySelector('.status-curve-link').click()`);
  await until(`document.querySelector('.history-head > b')?.textContent === '板端网口收发速率'`);
  await evaluate(`document.querySelector('.history-close').click()`);
  await evaluate(`document.querySelector('[aria-label="关闭飞控信息"]').click()`);
  await clickText('演示场景');
  await until(`document.querySelectorAll('[data-aircraft]').length===8`);
  await new Promise(r => setTimeout(r, 1500));
  await screenshot('/tmp/jsbsim-flight-scene-app.png');
  await doubleClickWorkspace();
  await until(`!document.querySelector('[data-testid=flight-scene]')`);
  assert.equal(await evaluate(`document.querySelector('.sim-primary-action') === window.__sceneStart`), true, 'editor and scene use the same simulation control');
  await checkToolbarWidths();
  await evaluate(`document.querySelector('[data-menu-trigger=compact]').click()`);
  await until(`document.querySelector('#toolbar-menu-file .command-categories')`);
  await evaluate(`document.querySelector('[data-menu-trigger=compact]').click()`);
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await doubleClickWorkspace();
  await until(`document.querySelector('[data-testid=flight-scene]')`);
  assert.ok(await evaluate(`!!(document.querySelector('.sim-flight-controller') && document.querySelector('.sim-runtime-metrics') && document.querySelector('.sim-mcap-status'))`), 'board status remains available after returning to scene');
  await until(`(${assetStates}).length===6 && (${assetStates}).every(asset=>asset.state==='ready')`);
  // A missing bundle file must leave a usable fallback, and a fresh viewport
  // must recover after the file becomes available again.
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Network.setBlockedURLs', { urls: [`${base}/scenery/polyhaven/*.jpg`] });
  await send('Page.navigate', { url: `${base}/?workspace=scene` });
  await connectRoots();
  await until(`(${assetStates}).length===6 && (${assetStates}).every(asset=>asset.state==='fallback')`);
  await until(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().scene.getObjectByName('scene-f35-airframe')`);
  await evaluate(`(()=>{const s=window.__sceneRoots.get(document.querySelector('canvas')).store.getState();s.camera.position.set(-17,12,16);s.controls.target.set(-35,1.8,-8);s.controls.update()})()`);
  await until(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().gl.info.memory.textures>=33`);
  assert.ok(await evaluate(`window.__sceneRoots.get(document.querySelector('canvas')).store.getState().gl.info.memory.textures<=37`), 'missing ground photographs preserve the procedural field and loaded F-35 materials');
  await send('Network.setBlockedURLs', { urls: ['https://*.polyhaven.com/*', 'https://*.polyhaven.org/*'] });
  await send('Page.navigate', { url: `${base}/?workspace=scene` });
  await connectRoots();
  await until(`(${assetStates}).length===6 && (${assetStates}).every(asset=>asset.state==='ready')`);
  // Use the real toolbar's status poll and the production scene footer with simulated PX4 telemetry.
  await send('Page.navigate', { url: `${base}/?workspace=scene&mockFlightController` });
  const px4Status = `document.querySelector('.scene-status .scene-px4-status')`;
  const px4Mode = `${px4Status}?.querySelector('b')?.textContent`;
  const armingState = `${px4Status}?.querySelector('.scene-px4-arming')?.dataset.state`;
  await until(`${px4Mode}==='—' && ${armingState}==='unknown'`);
  assert.equal(await evaluate(`document.querySelectorAll('.native-window-controls > button').length`), 3);
  assert.ok(await evaluate(toolbarFits), 'native window buttons share the scene toolbar height and corner radius');
  await evaluate(`window.__controller={autopilot:12,heartbeat_alive:true,heartbeat_count:1,heartbeat_age_ms:100,armed:false,custom_mode:3<<16,base_mode:1,usb_connected:true};true`);
  await until(`${px4Mode}==='位置' && ${armingState}==='disarmed'`);
  await evaluate(`Object.assign(window.__controller,{custom_mode:(5<<24)|(4<<16),armed:true});true`);
  await until(`${px4Mode}==='返航' && ${armingState}==='armed'`);
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: false });
  await until(`(() => {const bounds=${px4Status}.getBoundingClientRect();return bounds.width>0&&bounds.right<=innerWidth&&bounds.bottom<=innerHeight})()`);
  await until(`innerWidth === 360 && ${toolbarFits}`);
  await evaluate(`window.__controller.status_stale=true`);
  await until(`${px4Mode}==='—' && ${armingState}==='unknown'`);
  await evaluate(`window.__controller.status_stale=false`);
  await until(`${px4Mode}==='返航' && ${armingState}==='armed'`);
  await evaluate(`window.__controller.heartbeat_alive=false`);
  await until(`${px4Mode}==='—' && ${armingState}==='unknown'`);
  await evaluate(`document.querySelector('.workspace-menu-trigger').click()`);
  await clickText('模型编辑');
  await until(`!document.querySelector('.toolbar-scene') && ${toolbarFits}`);
  assert.equal(exceptions.length, 0, exceptions.join('\n'));
  assert.equal(shaderErrors.length, 0, shaderErrors.join('\n'));
  console.log('Flight scene scenery render budget:', { paused: rendering, running: runningRendering });
  console.log('Flight scene WebGL UI: offline Poly Haven images, missing-image fallback and recovery, scenery draw/triangle budget, shared texture reuse, reference-ground shade, no shadow-map pass or shader errors; per-rotor RPM, geometry motion, measured zero, mapped coaxial directions, bench/tail indication, pause; same-generation reboot and new subscription acknowledgement, stale-cache rejection, measured pose recovery and motion, incomplete-cycle rejection, servo-only expiry, actual-property subscription, frame-driven servo, last-sample age, interleaved events, per-aircraft pause, stale freeze, demo, cameras, layers and App navigation passed.');
} finally {
  ws?.close(); chrome.kill();
  await Promise.all([rm(html, { force: true }), rm(module, { force: true }), rm(rootsModule, { force: true })]);
  await new Promise(r => chrome.once('exit', r));
  await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
}
