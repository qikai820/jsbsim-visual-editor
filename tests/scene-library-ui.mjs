import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { uiBrowser } from './support/ui-browser.mjs';

const output = process.argv[2];
const source = `import React from 'react';
import {createRoot} from 'react-dom/client';
import {_roots} from '@react-three/fiber';
import {Box3, Raycaster, Vector3} from 'three';
import FlightScene from './src/components/flight-scene/FlightScene';
import {loadSceneAsset} from './src/components/flight-scene/sceneAssetLoader';
import {exportSensorScene, zipSensorScene} from './src/sim/sceneVisual';
import {sceneBundleKey} from './src/sim/sceneLibrary';
import {F35_MODEL_KEY} from './src/sim/sceneF35';
import './src/App.css';
const sceneState = () => [..._roots.values()][0]?.store.getState();
window.sceneObject = name => sceneState()?.scene.getObjectByName('scene-object-'+name);
window.warehouseRackSupports = () => {
  const racks = [];
  const cargo = [];
  const equipment = window.sceneObject('warehouse-equipment');
  equipment.updateWorldMatrix(true, true);
  equipment.traverse(node => {
    if (/^WarehouseRack_x3(?:[.]?[0-9]+)?$/.test(node.name)) racks.push(node);
    if (/^racks_2x3_payload[1-4](?:[.]?[0-9]+)?$/.test(node.name)) cargo.push(node);
  });
  return racks.map(rack => {
    const origin = rack.getWorldPosition(new Vector3());
    const payload = cargo.find(load => load.getWorldPosition(new Vector3()).distanceTo(origin) < .2);
    const frameSize = new Box3().setFromObject(rack).getSize(new Vector3());
    const payloadSize = payload && new Box3().setFromObject(payload).getSize(new Vector3());
    if (!payloadSize || frameSize.x < frameSize.z * 2 || payloadSize.x < payloadSize.z * 2) return false;
    return [1.55, 3.03, 4.51, 5.99].every(height => {
      const above = rack.localToWorld(new Vector3(-3, height + .15, .65));
      return new Raycaster(above, new Vector3(0, -1, 0), 0, .24).intersectObject(rack, true).length > 0;
    });
  });
};
window.frameWarehouseAisle = () => {
  const {camera, controls} = sceneState();
  camera.position.set(28, 3.35, 34);
  controls.target.set(6, 3.4, 33);
  controls.update();
};
window.exportPackage = async (id, save) => {
  const doc = await (await fetch('/scenery/scene-library/'+id+'.scene.json')).json();
  const models = new Map();
  for (const asset of doc.assets) models.set(asset.id, await loadSceneAsset(asset));
  if (doc.objects.some(o=>o.builtin==='f35')) {
    const blob=await (await fetch('/aircraft/f35a/f35a.glb')).blob();
    const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(blob);});
    models.set(F35_MODEL_KEY,await loadSceneAsset({id:F35_MODEL_KEY,entry:'f35a.glb',files:[{path:'f35a.glb',data}]}));
  }
  const scene=await exportSensorScene(doc,models);
  if (save) {
    const a=document.createElement('a');a.download=id+'-sensor.zip';a.href=URL.createObjectURL(new Blob([zipSensorScene(scene)],{type:'application/zip'}));
    document.body.appendChild(a);a.click();a.remove();
  }
  return {key:await sceneBundleKey(id,doc), revision:scene.revision, triangles:Number(scene.collision.split(' ',7)[6].split('\\n')[0]), cameraBytes:scene.visual.length};
};
createRoot(document.getElementById('root')).render(<React.StrictMode><div style={{display:'flex',height:'100vh'}}><FlightScene slots={{'01':'MorphQuad','03':'F450_PX4'}} onClose={()=>{}} /></div></React.StrictMode>);`;

const setup = `window.sceneCalls=[];
window.sceneInstalls=[];
localStorage.setItem('jsbsim-language','zh-CN');
localStorage.setItem('jsbsim-scene-library-v1',JSON.stringify({
  defaultId:'airfield', views:{},
  entries:Array.from({length:24},(_,index)=>({id:'custom-'+String(index).padStart(24,'0'),name:'本机场景 '+index})),
}));
window.boardScene={connected:true,supported:true,state:'stopped',canReload:true};
window.auxScene={connected:true,supported:true,state:'running',canReload:false};
const lookup = key => key.id === 'airfield' ? {...key,revision:3868584921}
  : window.sceneInstalls.find(installed => installed.id === key.id && installed.bundle === key.bundle) || null;
let callback=0;
window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},transformCallback:()=>++callback,
unregisterCallback(){},invoke:async(command,args)=>{
  if(command==='scene_library_status') return args.instanceId===3 ? window.auxScene : window.boardScene;
  if(command==='scene_library_lookup') return lookup(args.key);
  if(command==='scene_library_install') {
    const [format,revision]=args.collision.split(' ',2);
    if(format!=='JSBSCENE1' || atob(args.visual.slice(0,8)).slice(0,4)!=='glTF') throw Error('Invalid sensor files');
    const manifest={...args.key,revision:Number(revision)};
    window.sceneInstalls.push(manifest);
    return manifest;
  }
  if(command==='scene_library_select') {
    window.sceneCalls.push(args);
    const manifest=lookup(args.key);
    if (!manifest) throw Error('Missing scene bundle');
    if(args.instanceId===3 || window.boardScene.state==='stopped') return {running:false,manifest};
    const report={model:args.model,request_id:window.sceneCalls.length,load_state:'ready',scene:{...manifest,camera:'ready',lidar:'ready'}};
    window.boardScene={...window.boardScene,report};
    return {running:true,manifest,report};
  }
  if(command.startsWith('plugin:event|')) return 1;
  return null;
}};`;

const ui = await uiBrowser(source, { port: 5197, width: 800, height: 710, setup,
  graphics: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const entry = name => `[...document.querySelectorAll('.scene-library-entry')].find(element=>element.textContent.includes(${JSON.stringify(name)}))`;
const rendered = 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))';
try {
  await ui.until(`window.sceneObject?.('blade-flat')?.visible && window.sceneObject('blade-steep')?.visible`);
  assert.match(await ui.ev(`${entry('蒲城完整双叶片')}.textContent`), /内置 · 默认/);
  await ui.ev(`document.querySelector('.scene-library').open=true`);
  await ui.click(entry('工业仓库'));
  await ui.until(`window.sceneObject('warehouse-equipment')?.visible && !window.sceneObject('warehouse-roof')?.visible`);
  assert.deepEqual(await ui.ev('window.warehouseRackSupports()'), Array(24).fill(true));
  assert.ok(await ui.ev(`(() => {
    const list = document.querySelector('.scene-library-list');
    list.scrollTop = list.scrollHeight;
    return list.scrollTop > 0 && document.querySelector('.scene-library-menu').scrollTop === 0;
  })()`), 'the long catalog scrolls within the menu');
  await ui.click(`document.querySelector('.scene-library-options > summary')`);
  await ui.until(`document.querySelector('.scene-library-options[open]')`);
  await ui.click(`document.querySelector('.scene-library-settings input')`);
  await ui.until(`window.sceneObject('warehouse-roof')?.visible`);
  await ui.click(`document.querySelector('.scene-library-settings input')`);
  await ui.until(`!window.sceneObject('warehouse-roof')?.visible`);
  await ui.ev(`(() => {
    const spawn = document.querySelector('.scene-library-settings select');
    const rect = spawn.getBoundingClientRect();
    if (!spawn.contains(document.elementFromPoint(rect.x + 4, rect.y + 4))) throw Error('Spawn point is obscured');
    spawn.value = '1';
    spawn.dispatchEvent(new Event('change', { bubbles:true }));
  })()`);
  await ui.until(`!document.querySelector('.scene-library-apply')?.disabled`);
  await ui.click(`document.querySelector('.scene-library-apply')`);
  await ui.until(`window.sceneCalls.length===1 && document.querySelector('.scene-library summary').title==='待启动'`);
  const applied = await ui.ev('window.sceneCalls[0]');
  assert.equal(applied.key.id, 'warehouse');
  assert.equal(applied.model, 'MorphQuad');
  assert.equal(applied.instanceId, 1);
  assert.equal(applied.spawn.yaw, 270);
  assert(Math.abs(applied.spawn.latitude - 34.0718902) < .001);
  assert.equal(applied.spawn.elevation, 582.57);
  if (output) {
    await mkdir(output, { recursive: true });
    await ui.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: output });
    await ui.ev(`document.querySelector('.scene-library').open=false`);
    const result = await ui.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(output, 'warehouse-screen.png'), Buffer.from(result.data, 'base64'));
    await ui.ev(`document.querySelector('.scene-library-settings input').click()`);
    await ui.until(`window.sceneObject('warehouse-roof')?.visible`);
    await ui.ev(rendered);
    await ui.ev(`window.frameWarehouseAisle(); ${rendered}`);
    const aisle = await ui.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(output, 'warehouse-aisle.png'), Buffer.from(aisle.data, 'base64'));
    await ui.ev(`document.querySelector('.scene-library-settings input').click()`);
  }
  const warehouse = await ui.ev(`window.exportPackage('warehouse',${Boolean(output)})`);
  assert.equal(warehouse.key.bundle, applied.key.bundle);
  assert.deepEqual(await ui.ev('window.sceneInstalls'), [{ ...warehouse.key, revision: warehouse.revision }]);
  assert.notEqual(warehouse.revision, 3892814854);
  assert(warehouse.triangles >= 100_000 && warehouse.triangles < 200_000, JSON.stringify(warehouse));
  assert(warehouse.cameraBytes < 50_000_000, JSON.stringify(warehouse));
  await ui.ev(`window.boardScene={...window.boardScene,state:'running',canReload:false,report:{model:'MorphQuad',request_id:0,load_state:'ready'}}`);
  await ui.until(`document.querySelector('.scene-library-apply').textContent==='同步切换' && document.querySelector('.scene-library-apply').disabled`);
  await ui.ev(`window.boardScene={...window.boardScene,canReload:true}`);
  await ui.until(`!document.querySelector('.scene-library-apply')?.disabled`);
  await ui.ev(`document.querySelector('.scene-library-apply').click()`);
  await ui.until(`window.sceneCalls.length===2 && document.querySelector('.scene-library summary').title==='已同步'`);
  await ui.ev(`document.querySelector('.scene-library').open=true; document.querySelector('.scene-library-list').scrollTop=0`);
  await ui.click(entry('综合试验场'));
  await ui.until(`window.sceneObject('modern-villa')?.visible && !window.sceneObject('warehouse-equipment')`);
  await ui.until(`!document.querySelector('.scene-library-apply')?.disabled`);
  await ui.ev(`document.querySelector('.scene-library-apply').click()`);
  await ui.until(`window.sceneCalls.length===3 && document.querySelector('.scene-library summary').title==='已同步'`);
  assert.equal(await ui.ev('window.sceneInstalls.length'), 1);
  if (output) {
    await ui.ev(`document.querySelector('.scene-library').open=false`);
    const result = await ui.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(output, 'airfield-screen.png'), Buffer.from(result.data, 'base64'));
  }
  const airfield = await ui.ev(`window.exportPackage('airfield',${Boolean(output)})`);
  assert.equal(airfield.revision, 3868584921);
  assert.equal(airfield.key.bundle, '78aaee1a152c06a85c9f918e');
  await ui.ev(`{
    const select=document.querySelector('.scene-aircraft-select');
    select.value='03';
    select.dispatchEvent(new Event('change',{bubbles:true}));
    document.querySelector('.scene-library').open=true;
  }`);
  await ui.until(`document.querySelector('.scene-library-apply')?.textContent==='设为仿真机启动场景' && !document.querySelector('.scene-library-apply')?.disabled`);
  await ui.ev(`document.querySelector('.scene-library-apply').click()`);
  await ui.until(`window.sceneCalls.length===4 && document.querySelector('.scene-library summary').title==='待启动'`);
  const queued = await ui.ev('window.sceneCalls[3]');
  assert.equal(queued.model, 'F450_PX4');
  assert.equal(queued.instanceId, 3);
  assert.equal(queued.spawn, undefined);
  const airfieldDocument = await ui.ev("fetch('/scenery/scene-library/airfield.scene.json').then(result => result.json()).then(scene => scene.georeference)");
  assert.equal(queued.fallbackSpawn.latitude, airfieldDocument.latitude);
  assert(Math.abs(queued.fallbackSpawn.longitude - airfieldDocument.longitude) < 1e-10);
  assert.equal(queued.fallbackSpawn.elevation, airfieldDocument.altitude);
  await ui.ev(`window.auxScene={...window.auxScene,report:{model:'F450_PX4',request_id:2,load_state:'ready',scene:${JSON.stringify({ ...airfield.key, revision: airfield.revision, camera: 'ready', lidar: 'ready' })}}}`);
  await ui.until(`document.querySelector('.scene-library summary').title==='已同步'`);
  await ui.ev(`document.querySelector('.scene-library').open=true; document.querySelector('.scene-library-list').scrollTop=0`);
  const blades = entry('陆上场地 · 蒲城完整双叶片（SLAM 地标）');
  assert.equal(await ui.ev(`${blades}.querySelector('small').textContent`), '内置 · 默认');
  await ui.click(blades);
  await ui.until(`['blade-flat', 'blade-steep', 'inspection-apron', ...Array.from({length:7}, (_, i) => 'slam-house-'+(i+1))]
    .every(id => window.sceneObject(id)?.visible)`);
  const pucheng = await ui.ev(`window.exportPackage('pucheng-two-blades-slam',${Boolean(output)})`);
  assert.equal(pucheng.key.bundle, 'bb2854ba95cee1a7130a85bf');
  assert.equal(pucheng.revision, 570454143);
  await ui.until(`!document.querySelector('.scene-library-apply')?.disabled`);
  await ui.ev(`document.querySelector('.scene-library-apply').click()`);
  await ui.until(`window.sceneCalls.length===5`);
  const selected = await ui.ev('window.sceneCalls[4]');
  assert.deepEqual(selected.key, pucheng.key);
  assert.equal(selected.spawn.latitude, 34.0718902);
  assert(Math.abs(selected.spawn.longitude - 108.99726267) < 1e-10);
  assert.equal(selected.spawn.elevation, 582.569992853234);
  assert.equal(selected.spawn.yaw, 0);
  if (output) {
    for (const id of ['airfield', 'warehouse', 'pucheng-two-blades-slam']) {
      const path = join(output, `${id}-sensor.zip`);
      let size = 0;
      for (let attempt = 0; !size && attempt < 100; attempt++) {
        size = await stat(path).then(info => info.size, () => 0);
        if (!size) await new Promise(resolve => setTimeout(resolve, 200));
      }
      assert(size > 0, `Missing downloaded scene package: ${path}`);
    }
    // Exercise the same exported geometry and selected spawn in the F210 loopback test.
    const sceneDir = join(output, pucheng.key.id);
    await mkdir(sceneDir, { recursive: true });
    const files = unzipSync(await readFile(sceneDir + '-sensor.zip'));
    const camera = pucheng.revision.toString(16).padStart(8, '0') + '.glb';
    const digest = name => createHash('sha256').update(files[name]).digest('hex');
    for (const name of ['scene.collision', camera]) await writeFile(join(sceneDir, name), files[name]);
    await writeFile(join(sceneDir, 'manifest.json'), JSON.stringify({
      ...pucheng.key, version: 1, revision: pucheng.revision,
      collisionSha256: digest('scene.collision'), cameraSha256: digest(camera),
    }));
    await writeFile(join(sceneDir, 'spawn.json'), JSON.stringify(selected.spawn));
    // The desktop bundle can be built offline without a headless browser.
    const source = await readFile('client/public/scenery/scene-library/' + pucheng.key.id + '.scene.json');
    const archive = { ...files, 'source.sha256': Buffer.from(createHash('sha256').update(source).digest('hex')) };
    for (const name of ['manifest.json', 'spawn.json']) archive[name] = await readFile(join(sceneDir, name));
    await writeFile(sceneDir + '.zip', zipSync(archive, { level: 6 }));
  }
  assert.deepEqual(ui.errors, []);
  console.log(JSON.stringify({ airfield, warehouse, pucheng }));
} finally { await ui.close(); }
