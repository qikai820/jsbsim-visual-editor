import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {uiBrowser} from './support/ui-browser.mjs';

const dir=process.argv[2];
if (dir) await mkdir(dir,{recursive:true});
const source=`
import React from 'react';
import {createRoot} from 'react-dom/client';
import App from './src/App';
import {useFlowStore} from './src/store/flowStore';
window.model=useFlowStore;
window.setAircraft=(name,file,backend)=>{
  const nodes=['wing','inertia','flight_control','fuselage'].map((componentType,i)=>({
    id:'jsb-'+i,type:'aircraftComponent',position:{x:i%3*295,y:i<3?0:170},
    data:{componentType,label:componentType,params:{}}
  }));
  useFlowStore.setState({aircraft:{...useFlowStore.getState().aircraft,name,urdf:{file,backend}},nodes,edges:[]});
};
window.openFile=(name,xml)=>{
  const input=document.querySelector('.canvas-node-density input[type=file]');
  const dt=new DataTransfer();
  dt.items.add(new File([xml],name));
  input.files=dt.files;
  input.dispatchEvent(new Event('change',{bubbles:true}));
};
window.setField=(selector,value)=>{
  const e=document.querySelector(selector);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,value);
  e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));
};
HTMLAnchorElement.prototype.click=function(){window.saved=fetch(this.href).then(r=>r.text());};
createRoot(document.getElementById('root')).render(<React.StrictMode><App/></React.StrictMode>);`;
const ui=await uiBrowser(source,{port:5297,width:1460,height:930,setup:"localStorage.setItem('jsbsim-language','zh-CN');",
  graphics:['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']});
const {ev,until,click,send,errors}=ui;
const el=s=>'document.querySelector('+JSON.stringify(s)+')';
const hit=s=>click(el(s));
const shot=async name=>{
  if(!dir)return;
  const result=await send('Page.captureScreenshot',{format:'png'});
  await writeFile(dir+'/'+name+'.png',Buffer.from(result.data,'base64'));
};
const settle=()=>ev('new Promise(r=>setTimeout(()=>r(true),400))');
async function wire(from,to) {
  const center=s=>ev(`(()=>{const r=${el(s)}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  const a=await center(from),b=await center(to);
  await send('Input.dispatchMouseEvent',{type:'mousePressed',...a,button:'left',clickCount:1});
  for(let i=1;i<=12;i++) await send('Input.dispatchMouseEvent',{type:'mouseMoved',buttons:1,button:'left',
    x:a.x+(b.x-a.x)*i/12,y:a.y+(b.y-a.y)*i/12});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',...b,button:'left',clickCount:1});
  await settle();
}
try {
  await until(el('.aircraft-canvas'));
  for (const [name,file,backend,count,part] of [
    ['W6PX4','w6.urdf','bullet',21,'L_Wheel'],
    ['F450_PX4','arm.urdf','combined',4,'front']
  ]) {
    const xml=await readFile('examples/urdf/'+file,'utf8');
    await ev(`window.setAircraft('${name}','${file}','${backend}')`);
    await until(el('[data-action=expand-urdf]'));
    await ev(`window.openFile('wrong.urdf',${JSON.stringify(xml)})`);
    await until(el('.canvas-node-density [role=alert]'));
    await ev(`window.openFile('${file}',${JSON.stringify(xml)})`);
    await until(el('.ue-integrated .ue-viewport canvas'));
    await until(el('[data-testid="rf__edge-urdf:binding"] path'));
    await settle();
    await shot(name+'-shared');
    assert.equal(await ev("document.querySelectorAll('.react-flow').length"),1);
    assert.equal(await ev("document.querySelectorAll('.aircraft-canvas .ue-node').length"),count);
    assert.equal(await ev("document.querySelectorAll('.aircraft-canvas .react-flow__node-aircraftComponent').length"),4);
    const view=el('.aircraft-canvas .react-flow__viewport')+'.style.transform';
    const full=await ev(view);
    await hit('[data-action=fit-urdf]');
    await until(view+'!=='+JSON.stringify(full));
    await settle();
    await shot(name+'-focus');
    await hit('[data-action=fit-jsbsim]');
    await settle();
    await hit('.react-flow__node[data-id=jsb-1]');
    await until(el('.right-sidebar'));
    await hit('[data-action=fit-all]');
    await settle();
    await hit('.ue-node[data-id='+part+']');
    await until("!document.querySelector('.right-sidebar')");
    await until(el('.ue-inspector select')+`.value==='${part}'`);
    await settle();
    const mass='input[data-field="质量"]';
    await ev(`setField('${mass}','0.6123')`);
    await until(el('.ue-dirty'));
    await hit('[data-action=join]');
    await until(el('dialog.urdf-editor[open]'));
    await hit('[data-action=join]');
    await until(el('.ue-integrated'));
    assert.equal(await ev(el(mass)+'.value'),'0.6123');
    await hit('.ue-top [data-action=undo]');
    assert.notEqual(await ev(el(mass)+'.value'),'0.6123');
    await hit('.ue-top [data-action=redo]');
    await hit('.ue-top [data-action=save]');
    assert.match(await ev('window.saved'),/0\.6123/);
    assert.equal(await ev('model.getState().nodes.length'),4);
    assert.equal(await ev('model.getState().edges.length'),0);
    assert.equal(await ev('model.getState().aircraft.urdf.file'),file);
    if (backend==='combined') {
      const top='.ue-node[data-id=front] .react-flow__handle-top';
      await wire('[data-id=jsb-0] .react-flow__handle.source',top);
      assert.equal(await ev('model.getState().edges.length'),0);
      assert.equal(await ev(el('[data-action=parent]')+'.value'),'palm');
      await wire('.ue-node[data-id=mount] .react-flow__handle-bottom',top);
      await until(el('[data-action=parent]')+".value==='mount'");
      await hit('.ue-top [data-action=save]');
      const xml=await ev('window.saved');
      assert.match(xml,/<parent link="mount"\s*\/>\s*<child link="front"/);
      assert.equal(await ev('model.getState().edges.length'),0);
    }
    await hit('.ue-top [data-action=close]');
    await until("!document.querySelector('.urdf-editor')");
    assert.equal(await ev("document.querySelectorAll('.aircraft-canvas .ue-node').length"),0);
  }
  assert.equal(errors.length,0);
  console.log('PASS W6 + F450_PX4 shared canvas, binding, selection, history, export and graph isolation');
} catch(e) {
  console.error(await ev("document.body.innerText.slice(-450)"),JSON.stringify(errors).slice(0,600));
  await shot('shared-failure');
  throw e;
} finally {await ui.close();}
