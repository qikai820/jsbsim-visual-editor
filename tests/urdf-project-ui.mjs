// Use the Rust project_fixtures test to create input/*.json. Intercept only
// native IPC here so the actual saved document and launch request can be replayed.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {uiBrowser} from './support/ui-browser.mjs';

const out=process.argv[2];
if (!out) throw Error('Expected fixture directory');
const setup=`
localStorage.setItem('jsbsim-language','zh-CN');
window.alerts=[];
window.alert=msg=>alerts.push(msg);
window.confirm=()=>true;
window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
window.__TAURI_INTERNALS__={
  metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
  transformCallback(){return 1},unregisterCallback(){},
  async invoke(command,args={}){
    switch(command){
      case 'plugin:event|listen':return 1;
      case 'sim_list_instances':return [];
      case 'sim_list_models':return {models:[]};
      case 'get_sim_status':case 'sim_status':return {connected:false,state:'stopped'};
      case 'telemetry_record_status':return {recording:false};
      case 'urdf_open':return window.fixture.urdf;
      case 'generate_xml':{
        const modified=args.data.aircraft.name==='W6PX4'
          ? args.data.nodes.some(n=>n.data.params.wingspan?.value===0.4617)
          : !!args.data.aircraft.urdf;
        return {xml:modified?fixture.after:fixture.before};
      }
      case 'get_project_path':return {path:args.filename,exists:false};
      case 'jve_collect':return structuredClone(args.files);
      case 'jve_save':{
        window.entries=structuredClone(args.entries);
        const model=JSON.parse(entries['project.jveproj']).active;
        window.saved=JSON.parse(entries['models/'+model+'/editor/canvas.json']);
        return args.filename+'.jve';
      }
      case 'load_project':case 'pick_project':{
        const copy=structuredClone(window.entries);
        copy['models/'+saved.model+'/editor/canvas.json']=JSON.stringify(saved);
        return {format:'jve-project',entries:copy,_projectPath:'test.jve'};
      }
      case 'urdf_sitl_start':
        window.launch=structuredClone(args.request);
        return {cancelled:true};
      default:return null;
    }
  }
};`;
const entry=`
import React from 'react';
import {createRoot} from 'react-dom/client';
import App from './src/App';
import {modelStorage} from './src/utils/modelStorage';
import {useFlowStore} from './src/store/flowStore';
import {useUrdfSession,restoreStructure} from './src/urdf/session';
window.flow=useFlowStore;
window.structure=useUrdfSession;
window.resetProject=()=>{
  restoreStructure();
  flow.getState().clearAll();
  flow.getState().setAircraft({name:'New Aircraft',version:'2.0',release:'PRODUCTION'});
  for(const k of ['jsbsim-reference-files','jsbsim-project','jsbsim-raw-xml','jsbsim-remote-model']) modelStorage.removeItem(k);
};
window.install=fixture=>{
  window.fixture=fixture;
  const project=structuredClone(fixture.parsed);
  modelStorage.setItem('jsbsim-reference-files',JSON.stringify(fixture.references));
  flow.getState().loadProject(project);
  if(project.aircraft.name==='F450_PX4'){
    flow.getState().setAircraft(fixture.joined.aircraft);
  } else {
    const wing=fixture.joined.nodes.find(n=>n.data.componentType==='wing');
    flow.getState().updateNodeParams(wing.id,{wingspan:wing.data.params.wingspan});
  }
};
window.change=(selector,value)=>{
  const input=document.querySelector(selector);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,value);
  input.dispatchEvent(new Event(input.tagName==='SELECT'?'change':'input',{bubbles:true}));
};
createRoot(document.getElementById('root')).render(<React.StrictMode><App/></React.StrictMode>);`;

const ui=await uiBrowser(entry,{port:5286,width:1690,height:1030,setup,
  graphics:['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']});
const {ev,until,click,send,errors}=ui;
const el=s=>'document.querySelector('+JSON.stringify(s)+')';
const hit=s=>click(el(s));
const action=name=>hit('[data-action="'+name+'"]');
const settle=()=>ev('new Promise(r=>setTimeout(()=>r(true),400))');
async function screenshot(file) {
  await writeFile(out+'/'+file+'.png',Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
}
async function drag(selector,dx=4,dy=0) {
  const {x,y}=await ev(`(()=>{const r=${el(selector)}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
  for (let i=1;i<=6;i++) {
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+i*dx,y:y+i*dy,button:'left',buttons:1});
  }
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:x+6*dx,y:y+6*dy,button:'left',clickCount:1});
  await settle();
}
try {
  await until(el('.aircraft-canvas'));
  for(const model of ['W6PX4','F450_PX4']) {
    const arm=model==='F450_PX4';
    const fixture=JSON.parse(await readFile(out+'/input/'+model+'.json','utf8'));
    const part=arm?'palm':'L_FrontArm';
    const mass=arm?'0.210':'0.1265';
    await ev('window.saved=null;window.launch=null;install('+JSON.stringify(fixture)+')');
    await until(el('[data-action=expand-urdf]'));
    await action('expand-urdf');
    await until(el('.ue-integrated .ue-viewport canvas'));
    await settle();
    const layout='structure.getState().layout';
    const pos=layout+'.find(n=>n.id==="'+part+'").position';
    const initial=await ev(pos);
    const aircraftNode=await ev('flow.getState().nodes.find(n=>n.data.componentType==="fuselage").id');
    const aircraftPos='flow.getState().nodes.find(n=>n.id==="'+aircraftNode+'").position';
    const start=await ev(aircraftPos);
    await action('fit-jsbsim');await settle();
    await drag('.react-flow__node[data-id="'+aircraftNode+'"]');
    assert.notDeepEqual(await ev(aircraftPos),start);
    await action('fit-all');await settle();
    await hit('.ue-node[data-id="'+part+'"]');await settle();
    await action('fit-urdf');await settle();
    await drag('.ue-node[data-id="'+part+'"]',-5);
    assert.notDeepEqual(await ev(pos),initial);
    await until(el('.ue-inspector select')+'.value==="'+part+'"');
    await ev(`change('input[data-field="质量"]','${mass}')`);
    await until(el('.ue-dirty'));
    await action('save-project');
    await until('window.saved || alerts.length');
    assert.deepEqual(await ev('alerts'),[]);
    const project=await ev('window.saved');
    assert.equal(project.version,4);
    assert.ok(project.files.urdf.xml.includes(mass));
    assert.ok(project.files.main.xml.includes('<urdf'));
    if (!arm) assert.ok(project.files.main.xml.includes('0.4617'));
    assert.ok(project.files.references.some(f=>f.name==='initGrnd.xml'));
    assert.ok(!('id' in project.files.urdf));
    assert.equal(project.layout.urdf.length,arm?4:21);
    const savedPos=await ev(pos), savedJsb=await ev(aircraftPos);
    console.log(model,'moved',initial,savedPos,start,savedJsb);
    assert.ok(savedPos.x<initial.x && Math.abs(savedPos.y-initial.y)<16);
    await writeFile(out+'/'+model+'.project.json',JSON.stringify(project,null,2));
    await until('!structure.getState().saving');
    await ev('resetProject();fixture.urdf=null;');
    await until('!'+el('.urdf-editor'));
    // A malformed archive must be rejected before changing the canvas.
    await ev('saved.files.urdf.name="wrong.urdf";structure.getState().commands.open()');
    await until('alerts.length===1');
    assert.equal(await ev('flow.getState().nodes.length'),0);
    await ev('alerts.length=0;saved.files.urdf.name=saved.project.aircraft.urdf.file;structure.getState().commands.open()');
    await until(el('[data-action=sitl]')+' || alerts.length');
    assert.deepEqual(await ev('alerts'),[]);
    await settle();
    assert.deepEqual(await ev(pos),savedPos);
    assert.deepEqual(await ev(aircraftPos),savedJsb);
    if (!arm) assert.equal(await ev("flow.getState().nodes.find(n=>n.data.componentType==='wing').data.params.wingspan.value"),0.4617);
    assert.equal(await ev('structure.getState().draft.source.xml'),project.files.urdf.xml);
    await screenshot(model+'-reopened');
    await action('sitl');
    await until('window.launch || '+el('.ue-status [role=alert]'));
    const request=await ev('window.launch');
    assert.ok(request,await ev(el('.ue-status')+'?.innerText'));
    assert.deepEqual(request.project.main,project.files.main);
    assert.deepEqual(request.project.references,project.files.references);
    assert.equal(request.xml,project.files.urdf.xml);
    await writeFile(out+'/'+model+'.request.json',JSON.stringify(request));
    await until(el('[data-action=back]'));
    await action('back');
    await until(el('.ue-integrated .aircraft-canvas'));
    await ev('resetProject()');
    await settle();
    console.log('PASS',model,'save, reload, both layouts, unlinked original and matching SITL input');
  }
  assert.deepEqual(errors,[]);
} catch(e) {
  console.error(await ev('[alerts,document.body.innerText.slice(-410)]'),JSON.stringify(errors).slice(0,650));
  await screenshot('project-failure');
  throw e;
} finally {await ui.close();}
