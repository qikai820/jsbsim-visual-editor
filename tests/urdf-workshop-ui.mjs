// JVE_WORKSHOP_FIXTURES=<dir> cargo test --bin jsbsim-visual-editor workshop::tests
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readFile,writeFile} from 'node:fs/promises';
import {uiBrowser} from './support/ui-browser.mjs';
const out=process.argv[2];
const setup=`
localStorage.setItem('jsbsim-language','zh-CN');
localStorage.setItem('jsbsim-display-scale','1');
localStorage.setItem('jsbsim-hud-visible','false');
localStorage.setItem('jsbsim-editor-instance','04');
localStorage.setItem('jsbsim-multi-model-slots-v1', JSON.stringify({'01':'F210','04':'WorkshopW6_04'}));
window.alerts=[];
window.alert=msg=>alerts.push(msg);
window.confirm=()=>true;
window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
window.__TAURI_INTERNALS__={
  metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
  transformCallback(){return 1},unregisterCallback(){},
  async invoke(k,a){
    switch(k){
      case 'plugin:event|listen':return 1;
      case 'sim_list_instances':return [];
      case 'sim_list_models':return {models:[]};
      case 'get_sim_status':case 'sim_status':return {connected:false,state:'stopped'};
      case 'telemetry_record_status':return {recording:false};
      case 'generate_xml':return {xml:fixture.data.sourceXml};
      case 'jve_collect':{
        const r={...fixture.workshopFiles,...a.files};
        r['aircraft/'+a.model+'/assembly.json']=r['assembly.json'];
        delete r['assembly.json'];return r;
      }
      case 'jve_save':window.nativeXml=a.mjcf;window.files=a.entries;return a.filename+'.jve';
      case 'load_project':case 'pick_project':return {format:'jve-project',entries:structuredClone(files),_projectPath:'test.jve'};
      case 'urdf_sitl_start':window.launch=structuredClone(a.request);return {cancelled:true};
      case 'ftp_upload_file':case 'sim_start':case 'sim_instance_control':alerts.push(k);throw Error(k);
    }
    return null;
  }
};`;
const source=`
import './src/main';
import {setProject} from './src/project/state';
import {useFlowStore} from './src/store/flowStore';
import {compactModelBaseline,remoteBaselineKey} from './src/utils/modelChanges';
import {modelStorage} from './src/utils/modelStorage';
import {useUrdfSession,restoreStructure} from './src/urdf/session';
import {resolveStructure} from './src/urdf/resolve';
import {useSignalMonitorStore} from './src/store/signalMonitorStore';
import {readBinding} from './src/urdf/binding';
window.flow=useFlowStore;window.structure=useUrdfSession;window.monitor=useSignalMonitorStore;
window.install=async f=>{
  setProject();
  window.fixture=f;
  window.files=undefined;
  const data=f.data;
  modelStorage.setItem('jsbsim-remote-model',data.model);
  modelStorage.setItem('jsbsim-raw-xml',data.sourceXml);
  modelStorage.setItem('jsbsim-reference-files',JSON.stringify(data.referenceFiles));
  const embedded=await resolveStructure(data.model,data,f);
  useFlowStore.getState().loadProject(data);
  const baseline=compactModelBaseline(useFlowStore.getState());
  baseline.localWorkshop=true;
  modelStorage.setItem(remoteBaselineKey(data.model),JSON.stringify(baseline));
  window.dispatchEvent(new Event('jsbsim-remote-baseline-changed'));
  restoreStructure(embedded);
};
window.conflict=()=>{try{readBinding({file:'w6.urdf'},fixture.environment);return false}catch{return true}}
window.reset=()=>{restoreStructure();flow.getState().clearAll()};
window.change=(selector,value)=>{
  const x=document.querySelector(selector);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(x),'value').set.call(x,value);
  x.dispatchEvent(new Event(x.tagName==='SELECT'?'change':'input',{bubbles:true}));
};
`;
const ui=await uiBrowser(source,{port:5316,width:1600,height:960,setup,graphics:['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']});
const {until,ev,send,click,errors}=ui;
const find=s=>'document.querySelector('+JSON.stringify(s)+')';
const hit=async s=>{
 const point='(()=>{const e='+find(s)+';if(!e)return null;const r=e.getBoundingClientRect();const t=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {hit:e.contains(t),x:r.x,y:r.y,w:r.width,h:r.height,count:document.querySelectorAll(".ue-integrated").length,target:t?.outerHTML.slice(0,230)}})()';
 try {await until(point+'?.hit');await click(find(s));}
 catch(e){console.log('Target',s,await ev(point));throw e;}
};
const settle=()=>new Promise(r=>setTimeout(r,680));
const shot=async name=>{await settle();const {data}=await send('Page.captureScreenshot',{format:'png'});await writeFile(out+'/'+name+'.png',Buffer.from(data,'base64'));};
async function wire(from,to){
  const center=s=>ev('(()=>{const r='+find(s)+'.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
  const a=await center(from),b=await center(to);
  await send('Input.dispatchMouseEvent',{type:'mousePressed',...a,button:'left',clickCount:1});
  for(let i=1;i<=10;i++)await send('Input.dispatchMouseEvent',{type:'mouseMoved',buttons:1,button:'left',x:a.x+(b.x-a.x)*i/10,y:a.y+(b.y-a.y)*i/10});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',...b,button:'left',clickCount:1});
  await settle();
}
try{
 await until(find('.aircraft-canvas'));await settle();
 for(const [name,alias] of [[existsSync(out+'/WorkshopW6_04.json')?'WorkshopW6_04':'WorkshopW6_06','WorkshopW6_04'],['WorkshopQuad_03','WorkshopQuad_03'],['WorkshopW6_07','WorkshopW6_07']]){
  const f=JSON.parse((await readFile(out+'/'+name+'.json','utf8')).replaceAll(name,alias));
  console.log('Mounting',name);
  await ev('window.loadingFixture=install('+JSON.stringify(f)+')');
  await until(find('.ue-solver'));await settle();
  assert.equal(await ev('structure.getState().draft.dirty'),false);
  if(name==='WorkshopQuad_03'){
    assert.ok(await ev(find('.ue-solver')+'.innerText.includes("JSBSim + MuJoCo")'));
    await shot('combined');
    await hit('.ue-solver');await until(find('.ue-world'));
    await ev('change(".ue-world [name=mass_kg]","0.13");document.querySelector(".ue-world").requestSubmit()');
    await until('structure.getState().configDirty');
    assert.equal(await ev('JSON.parse(structure.getState().config).dynamics.payload.mass_kg'),.13);
    continue;
  }
  await hit('[data-action=save-project]');
  await until('window.files||alerts.length');
  assert.ok(await ev('!!window.files'),JSON.stringify(await ev('alerts')));
  await until('!structure.getState().saving');
  const size=await ev('window.encoded=JSON.stringify(files);encoded.length');
  console.log('Reading archive',name,size);
  let body='';
  for(let i=0;i<size;i+=120000)body+=await ev('encoded.slice('+i+','+(i+120000)+')');
  const entries=JSON.parse(body);
  for(const [path,xml] of Object.entries(f.workshopFiles)){
    if(path!=='assembly.json')assert.equal(entries['models/'+alias+'/jsbsim/'+path],xml,path+' changed on open');
  }
  await writeFile(out+'/'+alias+'.entries.json',JSON.stringify(entries));
  const nativeXml = await ev('nativeXml');
  assert.match(nativeXml, /<mujoco model="WorkshopW6_/);
  assert.equal((nativeXml.match(/<connect /g) || []).length, alias === 'WorkshopW6_07' ? 2 : 0);
  await writeFile(out+'/'+alias+'.xml',nativeXml);
  await ev('window.files=undefined');
  if(name==='WorkshopW6_07'){
    assert.equal(await ev('document.querySelectorAll(".ue-node").length'),21);
    await shot('articulated');
    await hit('[data-action=sitl]');
    await until('window.launch||document.querySelector(".ue-status [role=alert]")');
    const request=await ev('window.launch');assert.ok(request,await ev('document.querySelector(".ue-status").innerText'));
    assert.equal(request.project.main.name,'W6PX4.xml');
    await writeFile(out+'/full-slot.request.json',JSON.stringify(request));
    await hit('[data-action=back]');
    await until(find('.ue-solver'));
    continue;
  }
  assert.equal(await ev('conflict()'),true);
  assert.equal(await ev('document.querySelectorAll(".ue-node").length'),3);
  assert.equal(await ev('document.querySelector("[data-action=sitl]")'),null);
  assert.equal(await ev('structure.getState().layout.length'),19);
  await hit('[data-action=mujoco-status]');await until(find('[data-action=state-outputs]'));
  assert.ok(await ev(find('[data-action=mujoco-aircraft]')+'!=null'));
  await hit('.ue-node[data-id=L_Wheel]');await shot('WorkshopW6_04');
  await hit('[data-action=follow]');
  await until('structure.getState().liveInstance');
  await ev(`window.feed=(name)=>{const i=structure.getState().liveInstance,seen=performance.now();
    const samples={};for(let j=0;j<2;j++)samples[i+':robot/joint['+j+']/position']={t:5,captureT:5,value:1,seen};
    monitor.setState({instance:i,samples,running:{[i]:{t:5,seen,state:'running',generation:name+':1'}}})};
    feed('wrong')`);
  await until("document.querySelector('.ue-live')?.textContent.includes('等待')");
  await ev("feed('WorkshopW6_04')");
  await until("document.querySelector('.ue-live')?.textContent.includes('关节反馈')");
  await hit('[data-action=follow]');
  await hit('[data-assembly=L_Wheel]');
  await ev("window.workshop=()=>document.querySelector('iframe[title=组装车间]')?.contentDocument");
  await until("workshop()?.body?.dataset.project==='w6' && workshop().getElementById('component')?.textContent.includes('轮辋')");
  await hit('[data-workshop-command=review]');
  await until("workshop().getElementById('mapping')?.open");
  await ev("workshop().getElementById('mapParts').click()");
  await until("workshop().querySelector('[data-binding=R_Wheel] [role=button]')");
  await ev("workshop().querySelector('[data-binding=R_Wheel] [role=button]').click()");
  await until(find('[data-assembly=R_Wheel]'));
  await settle();
  console.log('PASS matching live monitor and part → workshop → opposite wheel');
  await hit('[data-action=fold]');await until("document.querySelectorAll('.ue-node').length===19");
  await hit('[data-action=fold]');await settle();
  await hit('.ue-solver');await until(find('.ue-binding[open]'));
  await ev('change(".ue-binding label:last-of-type select","3")');
  await hit('.ue-binding summary');await settle();
  await hit('[data-action=fit-all]');await settle();
  await hit('.ue-node[data-id=R_Wheel]');await until(find('[data-assembly=R_Wheel]'));
  await ev('change(".ue-inspector [data-field=质量]","1.19")');
  await hit('[data-action=save-project]');await until('window.files||alerts.length');
  const info=await ev('Object.keys(window.files||{})');
  assert.ok(info.length>0,JSON.stringify(await ev('alerts')));
  const base='models/'+alias+'/jsbsim/';
  const json=JSON.parse(await ev('files['+JSON.stringify(base+'config/models/'+alias+'.json')+']'));
  assert.equal(json.dynamics.substeps,3);
  assert.equal(await ev('files['+JSON.stringify(base+'aircraft/'+alias+'/'+alias+'.xml')+']'),f.data.sourceXml);
  assert.ok((await ev('files['+JSON.stringify(base+'aircraft/'+alias+'/w6.urdf')+']')).includes('value="1.19"'));
  await until('!structure.getState().saving');await ev('reset()');await until('!'+find('.ue-integrated'));
  await ev('structure.getState().commands.open()');await until(find('.ue-solver'));
  assert.equal(await ev('structure.getState().saved.json.substeps'),'3');
  assert.equal(await ev('structure.getState().draft.dirty'),false);
  await hit('[data-action=signals]');await until("document.querySelectorAll('.ue-script').length===2");
  await shot('script-targets');
  await hit('[data-action=gain]');await settle();
  const gain='.ue-io:not(.ue-drive) ',drive='.ue-drive ';
  await wire(gain+'[data-handleid=value]',drive+'[data-handleid=target]');
  const channels='flow.getState().nodes.find(n=>n.data.componentType==="flight_control").data.params.channels';
  assert.match(await ev(channels),/joint\[0\]\/target/);
  await wire(drive+'[data-handleid=rate]',gain+'[data-handleid=input-0]');
  assert.match(await ev(channels),/joint\[0\]\/rate/);
  await shot('signals');
  await writeFile(out+'/wired.json',JSON.stringify(await ev('(({nodes,edges,aircraft,subFiles})=>({nodes,edges,aircraft,subFiles}))(flow.getState())')));
  await hit('.ue-drive button');
  assert.equal(await ev('monitor.getState().project.scopes.at(-1).channels.length'),3);
  await ev('monitor.setState({openScope:null})');
  console.log('PASS JSON W6 + XML identity, direct mounting, 19 links, round-trip, gain, wheel feedback, scope');
 }
 for(const name of ['F210','MorphQuad','XCD20']){
   const path=out+'/'+name+'.plain.json';
   if(!existsSync(path))continue;
   const data=JSON.parse(await readFile(path,'utf8'));
   await ev('reset()');
   await ev('flow.getState().loadProject('+JSON.stringify(data)+')');
   await until(find('.aircraft-canvas'));
   assert.equal(await ev('!!structure.getState().joined || !!document.querySelector(".ue-integrated")'),false);
   assert.equal(await ev('flow.getState().aircraft.name'),name);
   console.log('PASS JSBSim only',name,data.nodes.length);
 }
 assert.deepEqual(errors,[]);
 assert.deepEqual(await ev('alerts'),[]);
 console.log('PASS combined + full W6 generated slot');
} catch(e){
 console.log(await ev('alerts'),JSON.stringify(errors).slice(0,550));
 await shot('failure');throw e;
} finally {await ui.close()}
