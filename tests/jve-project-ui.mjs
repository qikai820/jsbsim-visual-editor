// Real Rust XML parser + JS editor + native MJCF project writer and reader. No simulator.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { uiBrowser } from './support/ui-browser.mjs';

const dir = process.argv[2] ?? (await mkdtemp('/tmp/jve-project-'));
function native(name) {
  execFileSync(
    'cargo',
    [
      'test',
      '--manifest-path',
      'src-tauri/Cargo.toml',
      '--offline',
      '--bin',
      'jsbsim-visual-editor',
      'jve::tests::' + name,
      '--',
      '--ignored',
    ],
    { env: { ...process.env, JVE_TEST_SOURCES: dir } },
  );
}
native('local_f450_and_morphquad');
const setup = `
window.alerts=[];window.alert=m=>alerts.push(m);
window.confirmations=[];window.confirm=()=>confirmations.shift()??true;window.writes=[];window.generated=0;
localStorage.setItem('jsbsim-language','zh-CN');
window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
window.__TAURI_INTERNALS__={
  metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
  transformCallback(){return 1},unregisterCallback(){},
  async invoke(command,args={}){
    if(/upload|sim_start|model_parameter_sets_save|publish_workshop|save_user_model|sim_instance_control/.test(command))writes.push(command);
    switch(command){
      case 'plugin:event|listen':return 1;
      case 'sim_list_instances':return [];
      case 'local_sim_get':return {active:false,config:{},logs:[]};
      case 'simulator_network_target_get':return '192.0.2.8';
      case 'jve_run':
        window.jveArgs=args;
        return {host:args.host,model:'JVE_'+args.active+'_eecb1452d3d6',compiled:!!window.simTest,report:{steps:500,dt:.002}};
      case 'sim_instance_snapshot':return window.simTest?.frame ?? null;
      case 'sim_instance_control':
        simTest.calls.push(args);
        simTest.frame={instance_id:args.instanceId,model:args.expectedJve.model,age_ms:1,timestamp:1,
          state:({start:'running',pause:'paused',resume:'running',stop:'stopped'})[args.action]};
        return {sent:true};
      case 'sim_list_models':return {models:[]};
      case 'get_sim_status':case 'sim_status':return {connected:!!window.simTest,state:'stopped'};
      case 'telemetry_record_status':return {recording:false};
      case 'generate_xml':
        window.generated++;
        return {xml:window.mainSource()};
      case 'jve_collect':return {...(args.offline?{}:window.sources[args.model]),...args.files};
      case 'jve_save':window.nativeXml=args.mjcf;window.package=structuredClone(args.entries);return '/test/multi.jve';
      case 'pick_project':return {format:'jve-project',entries:structuredClone(window.incoming),_projectPath:'/other/multi.jve'};
      default:return null;
    }
  }
};`;
const entry = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import App from './src/App';
import {useFlowStore} from './src/store/flowStore';
import {useUrdfSession} from './src/urdf/session';
import {useJve,setProject} from './src/project/state';
import {pack,readPackage} from './src/project/archive';
import {newSceneDocument} from './src/sim/sceneDocument';
window.checkModes=async()=>{
  const project={...state(),scene:{...newSceneDocument(),name:'local test'},
    extras:{'test.csv':{base64:btoa('step,altitude')}}};
  const imported='<mujoco model="fixture"><!-- foreign --><custom><text name="vendor" data="original"/></custom><worldbody/></mujoco>';
  const {nativeModel,checkNative}=await import('./src/project/mjcf');
  const attached={...project,models:project.models.map((m,i)=>i?m:{...m,mjcf:checkNative(imported)})};
  const roundtrip=await readPackage(pack(attached),'/test/attached.jve');
  if (nativeModel(roundtrip.models[0])!==imported) throw Error('MJCF source changed');
  for(const xml of ['<fdm_config/>','<mujoco><include file="part.xml"/></mujoco>',
      '<mujoco><custom><text name="jve.project" data="other"/></custom></mujoco>']) {
    let blocked=false;
    try {checkNative(xml)} catch {blocked=true}
    if(!blocked)throw Error('Unexpected MJCF input: '+xml);
  }
  const archive=pack(project,'archive');
  const recovered=await readPackage(archive,'/test/archive.jve');
  const light=await readPackage(pack(recovered,'light'),'/test/light.jve');
  const corrupt={...archive};
  const param=Object.keys(corrupt).find(k=>k.includes('/profiles/'));
  corrupt[param]+='bad data';
  let rejected=false;
  try {await readPackage(corrupt,'/test/bad.jve')} catch(error) {
    rejected=String(error).includes('参数文件与索引不一致')
  }
  return [recovered.scene?.name,atob(recovered.extras['test.csv'].base64),
    !light.scene,Object.keys(light.extras).length,light.models.filter(m=>m.visual).length,
    light.models.map(m=>m.parameters.profiles.length),rejected]
};
import {modelStorage} from './src/utils/modelStorage';
import {compactModelBaseline, remoteBaselineKey} from './src/utils/modelChanges';
import {loadSceneAsset,disposeSceneAsset} from './src/components/flight-scene/sceneAssetLoader';
window.install=(data,files)=>{
  window.sources??={};sources[data.model]=files;
  modelStorage.setItem('jsbsim-remote-model',data.model);
  modelStorage.setItem('jsbsim-raw-xml',data.sourceXml);
  modelStorage.setItem('jsbsim-reference-files',JSON.stringify(data.referenceFiles));
  useFlowStore.getState().loadProject(data);
};
window.state=()=>useJve.getState().project;
window.bindCurrent=id=>setProject({...state(),instances:{[id]:{model:state().active}}});
window.reset=()=>{setProject(undefined);useFlowStore.getState().clearAll();localStorage.clear();window.sources=null;window.package=null;window.alerts=[]};
window.openFile=()=>useUrdfSession.getState().commands.open();
window.mainSource=()=>useFlowStore.getState().xmlFiles.find(f=>f.category==='main').originalXml;
window.seedOtherRevision=()=>{
  const graph=JSON.parse(incoming['models/MorphQuad/editor/canvas.json']).project;
  const previous=compactModelBaseline(graph);
  previous.aircraft.version='0.1';
  previous.nodes=previous.nodes.filter(n=>n.data.componentType!=='propeller');
  modelStorage.setItem(remoteBaselineKey('MorphQuad'),JSON.stringify(previous));
  window.originalBaseline=modelStorage.getItem(remoteBaselineKey('MorphQuad'));
  window.generated=0;
};
window.hasSameRemoteCache=()=>originalBaseline===modelStorage.getItem(remoteBaselineKey('MorphQuad'));
window.editSource=()=>useFlowStore.setState(s=>({xmlFiles:s.xmlFiles.map(f=>f.category==='main'
  ? {...f,currentXml:f.currentXml.replace('release="ALPHA"','release="BETA"'),dirty:true}:f)}));
window.cachedGraph=()=>JSON.parse(modelStorage.getItem('jsbsim-project')||'{}');
window.restoreCache=()=>useFlowStore.getState().loadProject({...cachedGraph(),preserveLayout:true});
window.model=()=>useFlowStore.getState().aircraft.name;
window.checkVisual=async()=>{for(const m of state().models){
  const scene=await loadSceneAsset(m.visual.asset);
  for(const a of m.visual.animations)if(!scene.getObjectByName(a.node))throw Error(a.node);
  disposeSceneAsset(scene)
}return true};
window.change=(input,value)=>{
 Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,value);
 input.dispatchEvent(new Event('change',{bubbles:true}))
};
window.hit=(text)=>[...document.querySelectorAll('button')].find(e=>e.innerText.trim()===text)?.click();
createRoot(document.getElementById('root')).render(<App/>);`;
const ui = await uiBrowser(entry, { port: 5382, width: 1420, height: 880, setup });
const { ev, until, send, errors } = ui;
const show = async () => {
  await ev("document.querySelector('[data-menu-trigger=file]').click()");
  await until("document.querySelector('[role=menu]')");
  await ev("hit('工程管理器')");
  await until("document.querySelector('.jve-manager')||alerts.length");
  assert.deepEqual(await ev('alerts'), []);
};
const pause = () => ev('new Promise(r=>setTimeout(()=>r(true),175))');
const data = async (file) => await readFile(dir + '/' + file, 'utf-8');
try {
  await until("document.querySelector('.aircraft-canvas')");
  for (const name of ['F450_PX4', 'MorphQuad']) {
    await ev('install(' + (await data(name + '.canvas.json')) + ',' + (await data(name + '.sources.json')) + ')');
    await pause();
    await show();
    await ev(`(()=>{
      const files=new DataTransfer();
      for(let i of [1,2])files.items.add(new File(['# snapshot\\r\\n3\\t1\\tTEST_JVE\\t'+i+'\\t6\\r\\n'],'Test '+i+'.params'));
      const input=document.querySelector('.jve-manager input[accept*=".params"]');
      input.files=files.files;input.dispatchEvent(new Event('change',{bubbles:true}))
    })()`);
    await until('state().models.at(-1).parameters.profiles.length===2');
    if (name === 'F450_PX4') await ev("document.querySelector('.jve-manager header button').click()");
    await pause();
  }
  await ev("change(document.querySelectorAll('.jve-manager main .jve-row:last-of-type select')[1],'MorphQuad')");
  await pause();
  await ev(
    "change(document.querySelectorAll('.jve-manager main .jve-row:last-of-type select')[2],state().models[1].parameters.profiles[1].id)",
  );
  await pause();
  await writeFile(
    dir + '/manager.png',
    Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
  );
  console.log('saving package');
  await ev("document.querySelector('.jve-manager footer .primary').click()");
  await until('window.package||alerts.length');
  assert.ok(await ev('!!window.package'), JSON.stringify(await ev('alerts')));
  const len = await ev('window.serialized=JSON.stringify(window.package);serialized.length');
  console.log('package bytes', len);
  let text = '';
  for (let i = 0; i < len; i += 200000) text += await ev('serialized.slice(' + i + ',' + (i + 200000) + ')');
  const entries = JSON.parse(text);
  await writeFile(dir + '/browser.json', JSON.stringify(entries));
  const nativeXml = await ev('nativeXml');
  assert.match(nativeXml, /<mujoco model="MorphQuad">/);
  assert.match(nativeXml, /mass="4.56"/);
  assert.match(nativeXml, /name="jve_thruster_0" pos="0.225 -0.225 0.04"/);
  await writeFile(dir + '/browser.xml', nativeXml);
  assert.equal(Object.keys(entries).filter((p) => p.endsWith('.params')).length, 8);
  assert.equal(Object.keys(entries).filter((p) => p.endsWith('.glb')).length, 2);
  assert.ok(entries['models/F450_PX4/assembly/assembly.json']);
  assert.ok(entries['models/F450_PX4/jsbsim/aircraft/F450_PX4/arm.urdf']);
  assert.equal(JSON.parse(entries['models/MorphQuad/visual/animations.json']).length, 16);
  assert.equal(JSON.parse(entries['project.jveproj']).models.length, 2);
  native('package_browser_fixture');
  await ev("document.querySelector('.jve-manager header button').click();reset()");
  const incoming = await data('reopened.json');
  await ev("window.buffer=''");
  for (let i = 0; i < incoming.length; i += 200000)
    await ev('buffer+=' + JSON.stringify(incoming.slice(i, i + 200000)) + ';true');
  await ev('window.incoming=JSON.parse(buffer);seedOtherRevision();void openFile()');
  await until('state()?.models.length===2 || alerts.length');
  assert.deepEqual(await ev('alerts'), []);
  const checkClean = async () => {
    await pause();
    await pause();
    assert.equal(await ev('document.querySelector(".model-sync-bar,.model-sync-error")?.innerText ?? ""'), '');
    assert.equal(await ev('hasSameRemoteCache()'), true);
  };
  await checkClean();
  assert.equal(await ev('window.generated'), 0, 'opening the package must not compute an XML delta against a cached simulator revision');
  assert.equal(await ev('document.querySelector(".editor-instance-model").textContent'), 'MorphQuad');
  assert.equal(await ev('document.querySelector(".editor-instance-trigger").dataset.projectInstance'), '01');
  await ev('document.querySelector(".sim-primary-action").click()');
  await until('document.querySelector(".jve-run-message")?.innerText.includes("500")');
  assert.equal(await ev('window.jveArgs.active'), 'MorphQuad');
  assert.equal(await ev('window.jveArgs.host'), null);
  assert.equal(await ev('!!document.querySelector(".jve-manager")'), false);
  assert.equal(await ev('state().instances["01"].profile===state().models[1].parameters.profiles[1].id'), true);
  assert.equal(
    await ev('Object.values(state().models[0].controller.originals)[0].text.startsWith("# snapshot\\r\\n")'),
    true,
  );
  assert.equal(await ev('checkVisual()'), true);
  assert.deepEqual(await ev('checkModes()'), ['local test', 'step,altitude', true, 0, 2, [2, 2], true]);
  await ev('editSource()');
  await until('document.querySelector(".model-sync-bar .model-sync-save")');
  assert.equal(await ev('document.querySelector(".model-sync-save").innerText'), '保存工程');
  await ev('document.querySelector(".model-sync-save").click()');
  await until('window.package||alerts.length');
  await checkClean();
  assert.ok(await ev('mainSource().includes(\'release="BETA"\')'));
  await until('cachedGraph().xmlFiles?.some(f=>f.category==="main" && f.originalXml.includes(\'release="BETA"\'))');
  await ev('alerts.length=0;restoreCache()');
  await checkClean();
  await show();
  await ev("hit('PC 试跑 500 步')");
  await until("document.querySelector('.jve-runtime [role=status]')?.textContent.includes('500')");
  assert.equal(await ev('jveArgs.host'), null);
  assert.equal(await ev('jveArgs.active'), 'MorphQuad');
  assert.equal(await ev('jveArgs.path'), await ev('state().path'));
  await ev("document.querySelector('.jve-manager aside button').click()");
  await pause();
  await ev("hit('打开模型编辑')");
  await until('model()==="F450_PX4"');
  await checkClean();
  assert.deepEqual(await ev('writes'), []);
  assert.equal(await ev('document.querySelector(".editor-instance-model").textContent'), 'F450_PX4');
  const w6 = process.env.JVE_W6_ENTRIES;
  if (w6) {
    const robot = await readFile(w6, 'utf-8');
    await ev("reset();window.buffer=''");
    for (let i = 0; i < robot.length; i += 200000)
      await ev('buffer+=' + JSON.stringify(robot.slice(i, i + 200000)) + ';true');
    await ev('window.incoming=JSON.parse(buffer);void openFile()');
    await until('model()==="WorkshopW6_07" && state()?.active==="WorkshopW6_07"');
    await pause();
  }
  await until("document.querySelector('.sim-primary-action')?.textContent.includes('运行工程')");
  // Explicit bindings take priority over a workshop name suffix. Switching the
  // run target must not replace fleet slots or the project's saved bindings.
  if (w6) assert.equal(await ev('document.querySelector(".editor-instance-trigger").dataset.projectInstance'), '07');
  const slots = await ev("localStorage.getItem('jsbsim-multi-model-slots-v1')");
  await ev("bindCurrent('04')");
  await until("document.querySelector('.editor-instance-trigger').dataset.projectInstance==='04'");
  await ev("window.simTest={calls:[],frame:{instance_id:'04',model:'other',state:'running',age_ms:1}};localStorage.setItem('jsbsim-remote-upload-enabled','true')");
  await ev("window.jveArgs=null;document.querySelector('.sim-primary-action').click()");
  await until("document.querySelector('.jve-run-message')?.innerText.includes('已占用')");
  assert.equal(await ev('window.jveArgs'), null);
  await ev("simTest.frame=null;confirmations.push(false);document.querySelector('.sim-primary-action').click()");
  await until("!confirmations.length && !document.querySelector('.sim-primary-action').disabled");
  assert.equal(await ev('window.jveArgs'), null);
  assert.deepEqual(await ev('simTest.calls'), []);
  await ev("document.querySelector('.editor-instance-trigger').click()");
  await until("document.querySelector('.editor-instance-dropdown select')");
  await ev("change(document.querySelector('.editor-instance-dropdown select'),'07');document.querySelector('.editor-instance-trigger').click()");
  await until("document.querySelector('.editor-instance-trigger').dataset.projectInstance==='07'");
  const bindings = await ev('JSON.stringify(state().instances)');
  await ev("const button=document.querySelector('.sim-primary-action');button.click();button.click()");
  await until("document.querySelector('.sim-primary-action')?.innerText.includes('停止')");
  assert.equal(await ev("!!document.querySelector('.jve-manager')"), false);
  assert.equal(await ev('simTest.calls.length'), 1);
  assert.equal(await ev('simTest.calls[0].instanceId'), '07');
  assert.equal(await ev('JSON.stringify(state().instances)'), bindings);
  assert.equal(await ev("localStorage.getItem('jsbsim-multi-model-slots-v1')"), slots);
  await show();
  await until("document.querySelector('.jve-runtime')?.textContent.includes('running')");
  if (w6) {
    assert.equal(await ev("document.querySelector('.jve-runtime select').value"),'07');
    await writeFile(dir + '/w6-manager.png',
      Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  }
  const press = async label => {
    const selector = "[...document.querySelectorAll('.jve-runtime button')].find(b=>b.innerText.trim()===" + JSON.stringify(label) + "&&!b.matches(':disabled'))";
    await until(selector);
    await ev(selector + '.click()');
  };
  await press('暂停');
  await until("document.querySelector('.jve-runtime')?.textContent.includes('paused')");
  await press('继续');
  await until("document.querySelector('.jve-runtime')?.textContent.includes('running')");
  await ev("document.querySelector('.jve-manager header button').click()");
  await until("document.querySelector('.sim-primary-action')?.innerText.includes('停止')");
  await ev("document.querySelector('.sim-primary-action').click()");
  await until("simTest.calls.length===4");
  assert.deepEqual(await ev('simTest.calls.map(c=>c.action)'), ['start','pause','resume','stop']);
  assert.equal(await ev("simTest.calls.every(c=>c.instanceId==='07' && c.expectedJve.simulator==='192.0.2.8' && c.expectedJve.model==='JVE_'+state().active+'_eecb1452d3d6')"), true);
  assert.deepEqual(await ev('simTest.calls[0].network'), {modelPorts:true});
  assert.deepEqual(errors, []);
  console.log(
    'PASS two models, MJCF project, visuals, profiles, assembly, instance binding, offline switch, light and archive',
    dir,
  );
} catch (error) {
  console.error(await ev('[alerts,document.querySelector(".jve-manager [role=alert]")?.textContent]'));
  throw error;
} finally {
  await ui.close();
}
