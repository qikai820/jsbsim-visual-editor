import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { uiBrowser } from './support/ui-browser.mjs';

const captureDir = process.argv[2];
const source = `import React from 'react';
import {createRoot} from 'react-dom/client';
import {Canvas, useFrame, useThree} from '@react-three/fiber';
import {OrbitControls} from '@react-three/drei';
import {Vector3} from 'three';
import {SceneAirframe} from './src/components/flight-scene/SceneAirframes';
import {FlightSceneFeed, demoPackets} from './src/sim/flightSceneState';
import {gimbalKey} from './src/sim/sceneMorphQuad';
import {sceneMonitorPlan, mergeSceneMonitorKeys} from './src/sim/sceneSignals';

const feed = new FlightSceneFeed();
const packet = {...demoPackets(10)[6], state:'paused'};
let time = packet.timestamp;
let sequence = 0;
feed.ingest({...packet, properties:{}, scene_property_age_ms:{}});
window.setAngles = (angles, caption) => {
  time += .04;
  const samples = Object.fromEntries(angles.flatMap(([a,b], i) => [
    [gimbalKey(i,'outer'), [a,time,false]], [gimbalKey(i,'inner'), [b,time,false]],
  ]));
  feed.ingestMonitor({instance_id:packet.instance_id, model:packet.model, tree_generation:packet.tree_generation,
    timestamp:time, state:'paused', monitor:{version:1, revision:1, sequence:++sequence, samples}});
  document.querySelector('#caption').textContent = caption ?? '';
  return window.renderFrame;
};
window.pose = () => feed.aircraft.get('07').latest;
window.read = () => {
  window.view.scene.updateMatrixWorld(true);
  return Array.from({length:4}, (_, i) => {
    const roll = window.view.scene.getObjectByName('scene-radial-a-07-'+i);
    const tilt = window.view.scene.getObjectByName('scene-radial-b-07-'+i);
    const rotor = window.view.scene.getObjectByName('scene-rotor-07-'+i);
    return {joint: roll.getWorldPosition(new Vector3()).toArray(),
      normal: new Vector3(0,1,0).transformDirection(tilt.matrixWorld).toArray(),
      hub: rotor.getWorldPosition(new Vector3()).toArray(), blades: rotor.children[0].count,
      a: roll.rotation.x, b: -tilt.rotation.z};
  });
};
window.subscription = () => {
  const plan = sceneMonitorPlan({instance:'07', model:packet.model});
  const users = Array.from({length:32}, (_,i) => '/sample/'+i);
  return {keys:mergeSceneMonitorKeys(users,plan.keys,plan.reserved), reserved:plan.reserved};
};
window.renderFrame = 0;
function Probe() { window.view = useThree(); useFrame(() => window.renderFrame++); return null; }
createRoot(document.getElementById('root')).render(<main style={{height:'100vh',display:'flex',flexDirection:'column',background:'#edf1f5',color:'#14283b',fontFamily:'sans-serif'}}>
  <style>{'html,body,#root{height:100%;margin:0;overflow:hidden}*{box-sizing:border-box}'}</style>
  <header style={{padding:'18px 28px 6px'}}><strong style={{fontSize:24}}>RadialVectorQuad · 双轴舵机</strong>
    <p id="caption" style={{fontSize:16,margin:'8px 0 0',height:22}}/></header>
  <div style={{flex:1,minHeight:0}}><Canvas dpr={1} camera={{position:[.83,.64,.97],near:.015,far:12,fov:42}} gl={{antialias:true}}>
    <color attach="background" args={['#edf1f5']}/><hemisphereLight args={['#fff9ed','#7e8a99',2.2]}/>
    <directionalLight position={[1,2,1]} intensity={3.0}/><directionalLight position={[-1,1,-1]} intensity={1.5}/>
    <SceneAirframe model="RadialVectorQuad" color="#167fb4" feed={feed} id="07" showThrust={false} showAxes={false}/>
    <OrbitControls makeDefault target={[0,-.026,0]} minDistance={.12} maxDistance={4}/><Probe/>
  </Canvas></div><footer style={{padding:'8px 28px 17px',fontSize:14,color:'#455d74'}}>蓝色随 A 轴转动　·　橙色随 B 轴翻转　·　演示舵角</footer>
</main>);`;

const ui = await uiBrowser(source, {port: 5231, width: 960, height: 630});
const {ev, until, send} = ui;
const sample = (angles, caption = '') => ev(`window.setAngles(${JSON.stringify(angles)}, ${JSON.stringify(caption)})`);
const near = (a,b) => Math.abs(a-b) < 1e-7;

async function snapshot(name) {
  const capture = await send('Page.captureScreenshot', {format:'png'});
  await writeFile(join(captureDir, name), Buffer.from(capture.data, 'base64'));
}

try {
  await until("window.renderFrame > 4 && window.view.scene.getObjectByName('scene-radial-b-07-3')");
  assert.equal((await ev('window.pose()')).gimbals[0].outer, null, 'missing angles do not fabricate samples');
  const {keys, reserved} = await ev('window.subscription()');
  assert.equal(keys.length,32);
  assert.equal(reserved.length,8);
  assert.ok(reserved.every(key => keys.includes(key)), 'all servo channels are reserved under monitor load');

  const angles = [[Math.PI,0],[0,.68],[-.72,-.38],[.47,-.61]];
  const frame = await sample(angles);
  await until(`window.renderFrame > ${frame + 1} && Math.abs(window.read()[0].a-Math.PI)<1e-7`);
  const readings = await ev('window.read()');
  const diagonal = .320 * Math.SQRT1_2;
  const centers = [[diagonal,-diagonal],[-diagonal,-diagonal],[-diagonal,diagonal],[diagonal,diagonal]];
  for (let i=0; i<4; i++) {
    const item = readings[i];
    const [a,b] = angles[i];
    const [x,z] = centers[i];
    const r = [x/.320, 0, z/.320], t = [-r[2], 0, r[0]];
    const expectedNormal = [r[0]*Math.sin(b)+t[0]*Math.sin(a)*Math.cos(b), Math.cos(a)*Math.cos(b),
      r[2]*Math.sin(b)+t[2]*Math.sin(a)*Math.cos(b)];
    assert.equal(item.blades,2);
    assert.ok(near(item.a,a) && near(item.b,b), 'each pivot follows its own simulated angle');
    assert.ok(item.joint.every((value,j) => near(value,[x,.040,z][j])));
    assert.ok(item.normal.every((value,j) => near(value,expectedNormal[j])), 'thrust normal matches RadialGimbals.xml');
    assert.ok(item.hub.every((value,j) => near(value,item.joint[j]+.045*expectedNormal[j])), '45 mm offset rotates with both axes');
  }

  if (captureDir) {
    await mkdir(captureDir, {recursive:true});
    const reset = await sample([[0,0],[0,0],[0,0],[0,0]], '四组独立双轴机构');
    await until(`window.renderFrame > ${reset + 1}`);
    await snapshot('airframe.png');
    await ev(`view.camera.position.set(.49,.24,-.47);view.controls.target.set(${diagonal},.041,${-diagonal});view.controls.update()`);
    // A full A revolution followed by a B-only tilt sweep, with the motor held still.
    for (let i=0; i<=32; i++) {
      const phase = i < 17 ? (i/16)*2*Math.PI : 0;
      const a = phase > Math.PI ? phase - 2*Math.PI : phase;
      const b = i < 17 ? 0 : 1.18*Math.sin((i-17)/15*Math.PI*2);
      const caption = i < 17 ? 'A 轴绕机臂转动  ·  B 轴保持 0°' : 'B 轴前后翻转  ·  A 轴保持 0°';
      const previous = await sample([[a,b],[0,0],[0,0],[0,0]],caption);
      await until(`window.renderFrame > ${previous + 1}`);
      await snapshot('motion-'+String(i).padStart(2,'0')+'.png');
    }
  }
  assert.equal(ui.errors.length,0,JSON.stringify(ui.errors));
  console.log('RadialVectorQuad WebGL: four dual-axis mounts, XML thrust directions and hub offset, reserved telemetry and separate A/B motion passed.');
} finally { await ui.close(); }
