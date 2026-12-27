import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {uiBrowser} from './support/ui-browser.mjs';

const dir = process.argv[2];
if (dir) await mkdir(dir,{recursive:true});
const ui = await uiBrowser("import './src/main';", {
  port:5292, width:1400,height:900, graphics:['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader'],
  setup:"localStorage.setItem('jsbsim-language','zh-CN');",
});
const {until,ev,click,errors,send} = ui;
const find = s=>'document.querySelector('+JSON.stringify(s)+')';
const hit = s=>click(find(s));
const action = name=>hit('.ue-top [data-action='+name+']');
const select = name=>hit('.ue-node[data-id="'+name+'"]');
const current = name=>until(find('.ue-inspector select')+'.value==='+JSON.stringify(name));
const field = label=>'.ue-field input[data-field="'+label+'"]';
const set = (s,v)=>ev('window.setField('+JSON.stringify(s)+','+JSON.stringify(v)+')');
const shot = async name=>{
  if (!dir) return;
  await ev('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
  const result=await send('Page.captureScreenshot',{format:'png'});
  await writeFile(dir+'/'+name+'.png',Buffer.from(result.data,'base64'));
};
const save = async name=>{
  await action('save');
  const xml=await ev('window.exported');
  assert.equal(await ev('window.filename'),name);
  if(dir)await writeFile(dir+'/'+name,xml);
  return xml;
};
const source = name=>readFile('examples/urdf/'+name+'.urdf','utf8');
async function add(name,type) {
  await hit('[data-action=add]');
  await set('[data-action=name]',name);
  await set('[data-action=joint-type]',type);
  await hit('[data-action=apply]');
  await current(name);
}
async function remove() {
  await hit('[data-action=remove]');
  await hit('[data-action=apply]');
}
async function editedCopy(name) {
  await action('save');
  const xml=await ev('window.exported');
  if(dir) await writeFile(dir+'/'+name+'.urdf',xml);
  return xml;
}
try {
  await until(find('[data-menu-trigger=file]'));
  await hit('[data-menu-trigger=file]');
  const item = "Array.from(document.querySelectorAll('.command-action')).find(e=>e.textContent.includes('URDF'))";
  await until(item);
  await click(item);
  await until(find('.ue-viewport canvas'));
  await ev(`window.setField=(selector,value)=>{
    const e=document.querySelector(selector);
    e.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,value);
    e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));
  };
  HTMLAnchorElement.prototype.click=function(){window.filename=this.download;window.exported=fetch(this.href).then(r=>r.text());};
  window.reopen=async promise=>{
    const e=document.querySelector('.ue-top input[type=file]'), dt=new DataTransfer();
    dt.items.add(new File([await promise],window.filename));
    e.files=dt.files;
    e.dispatchEvent(new Event('change',{bubbles:true}));
  };`);
  await until("document.querySelectorAll('.ue-node').length===21");
  await current('L_FrontArm');
  await until("document.querySelector('.ue-node').getBoundingClientRect().height>30");
  await shot('W6');
  // Pick the near-side tire in the workshop CAD, not its diagram node.
  const tire=await ev("(()=>{const r=document.querySelector('.ue-viewport canvas').getBoundingClientRect();return {x:r.x+.72*r.width,y:r.y+.66*r.height}})()");
  for(const type of ['mousePressed','mouseReleased'])
    await send('Input.dispatchMouseEvent',{type,...tire,button:'left',clickCount:1});
  await current('L_Wheel');
  assert.equal(await ev(find('.ue-node[data-current=true]')+'.dataset.id'),'L_Wheel');
  assert.match(await ev(find('.ue-structure .ue-bar')+'.textContent'),/11\.819/);
  assert.equal(await ev(find('.ue-status [role=alert]')),null);
  await set('.ue-preview input',220);
  await until(find('.ue-preview output')+".textContent==='220 mm'");
  assert.match(await ev(find('.ue-preview div')+'.textContent'),/0\.000 mm/);
  await select('loop-0');
  await current('loop-0');
  await set(field('XYZ'),'.191 0 0');
  assert.ok(await ev(find('[data-action=save]')+'.disabled'));
  await action('undo');
  await select('L_Wheel');
  await current('L_Wheel');
  const mass=await ev(find(field('质量'))+'.value');
  await set(field('质量'),'-1');
  assert.ok(await ev(find('[data-action=save]')+'.disabled'));
  await set(field('质量'),'0.600');
  await action('undo');
  assert.equal(await ev(find(field('质量'))+'.value'),mass);
  await action('redo');
  await set(field('半径'),'0.121');
  await shot('W6-collision');
  const xml=await save('w6.urdf');
  const w6=await source('w6');
  const original=w6.match(/<link name="L_Wheel">[\s\S]*?<\/link>/)[0];
  assert.equal(xml,w6.replace(original,original.replace('value="'+mass+'"','value="0.600"').replace(/radius="[^"]+"/,'radius="0.121"')));
  await ev('window.reopen(window.exported)');
  await current('L_FrontArm');
  await select('L_Wheel');
  await current('L_Wheel');
  assert.equal(await ev(find(field('质量'))+'.value'),'0.600');
  await set('.ue-top select','arm');
  await current('palm');
  await until("document.querySelectorAll('.ue-node').length===4");
  await set('.ue-preview input[data-joint=extend]',110);
  await until(find('.ue-readout')+".textContent.includes('-260')");
  await set(field('上限'),'0.08');
  await until(find('.ue-readout')+".textContent.includes('-230')");
  await set(field('转轴 / 方向'),'0 0 0');
  assert.ok(await ev(find('[data-action=save]')+'.disabled'));
  await set(field('转轴 / 方向'),'1 0 0');
  await until(find('.ue-readout')+".textContent.includes('80  0  -150')");
  await set(field('转轴 / 方向'),'0 0 -1');
  await set('.ue-preview input[data-joint=front_grip]',16);
  await current('front');
  await set('.ue-preview input[data-joint=rear_grip]',16);
  await current('rear');
  await select('palm');
  await current('palm');
  await shot('F450_PX4');
  await action('close');
  await until(find('.ue-confirm'));
  await hit('.ue-confirm button');
  const arm=await save('arm.urdf');
  assert.equal(arm,(await source('arm')).replace('upper=".24"','upper="0.08"'));
  await set('.ue-top select','w6');
  await current('L_FrontArm');
  await ev('window.reopen(window.exported)');
  await current('palm');
  assert.equal(await ev(find(field('上限'))+'.value'),'0.08');
  await hit('.ue-structure .ue-bar button:nth-child(2)');
  assert.equal(await ev(find('.ue-source')+'.textContent'),arm);
  await set(field('质心'),'0.001 0 0');
  await set(field('RPY'),'0 0 0.1');
  await hit('.ue-render .ue-bar button');
  await action('save');
  const extra=await ev('window.exported');
  assert.ok(extra.includes('<inertial><origin xyz="0.001 0 0"/><mass value="0.2"'));
  assert.ok(extra.includes('<origin xyz="0 0 -.15" rpy="0 0 0.1"/>'));
  await ev("window.reopen(window.exported)");
  await until(find('.ue-source')+'===null');
  assert.equal(await ev(find(field('质心'))+'.value'),'0.001 0 0');
  await ev('window.reopen("<robot/>")');
  await until(find('.ue-status [role=alert]'));
  await current('palm');
  await add('tip','prismatic');
  await set(field('质量'),'0.075');
  await until("document.querySelector('.ue-node[data-id=tip]')?.getBoundingClientRect().height>36");
  const port = (id,side)=>ev("(()=>{const r=document.querySelector('.ue-node[data-id="+id+"] .react-flow__handle-"+side+"').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
  const from=await port('rear','bottom'), to=await port('tip','top');
  await send('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',clickCount:1});
  for(let n=1;n<=8;n++)await send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,
    x:from.x+(to.x-from.x)*n/8,y:from.y+(to.y-from.y)*n/8});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',...to,button:'left',clickCount:1});
  await until(find('[data-action=parent]')+".value==='rear'");
  await set('[data-action=parent]','front');
  await until(find('[data-action=parent]')+".value==='front'");
  assert.equal(await ev(find(field('质量'))+'.value'),'0.075');
  await set('.ue-inspector select','front');
  assert.ok(await ev("![...document.querySelector('[data-action=parent]').options].some(o=>o.value==='tip')"));
  await remove();
  await until("document.querySelectorAll('.ue-node').length===3");
  await action('undo');
  await until("document.querySelectorAll('.ue-node').length===5");
  await set('.ue-inspector select','tip');
  await current('tip');
  await shot('arm-topology');
  const attached=await editedCopy('arm-topology');
  assert.ok(attached.includes('<parent link="front"/><child link="tip"/>'));
  await ev('window.reopen(window.exported)');
  await current('mount');
  await set('.ue-inspector select','tip');
  assert.equal(await ev(find('[data-action=parent]')+'.value'),'front');
  await hit('.ue-binding summary');
  assert.ok((await ev(find('.ue-binding code')+'.textContent')).includes('backend="combined"'));
  await hit('[data-action=bind]');
  await until(find('.ue-status')+".textContent.includes('保存工程将内嵌 URDF')");
  const merged = await ev(`(async()=>{
    const {useFlowStore}=await import('/src/store/flowStore.ts');
    const {prepareModelXml}=await import('/src/utils/modelXmlSync.ts');
    const aircraft=useFlowStore.getState().aircraft;
    const originalXml='<fdm_config name="Fixture"><!-- retain --><metrics file="Metrics.xml"/></fdm_config>';
    const baseline={aircraft:{name:'Fixture'},nodes:[],edges:[],xmlFiles:[
      {category:'main',path:'aircraft/Fixture/Fixture.xml',originalXml,currentXml:originalXml}]};
    const after={...baseline,aircraft:{...baseline.aircraft,urdf:aircraft.urdf}};
    const result=await prepareModelXml(after,baseline,'Fixture',{generateXml:async p=>
      '<fdm_config name="Fixture">'+(p.aircraft.urdf?'<urdf file="'+p.aircraft.urdf.file+'" backend="'+p.aircraft.urdf.backend+'"/>':'')+
      '<metrics/></fdm_config>'});
    return result[0].content;
  })()`);
  assert.match(merged,/<!-- retain -->/);
  assert.match(merged,/<urdf file="arm.urdf" backend="combined"/);
  assert.match(merged,/<metrics file="Metrics.xml"/);
  await hit('.ue-binding summary');
  await set('.ue-top select','w6');
  await current('L_FrontArm');
  await set('.ue-inspector select','Body');
  await add('sensor','fixed');
  await set('[data-action=parent]','Top');
  await until(find('[data-action=parent]')+".value==='Top'");
  await action('undo');
  assert.equal(await ev(find('[data-action=parent]')+'.value'),'Body');
  await action('redo');
  const w6Tree=await editedCopy('w6-topology');
  assert.ok(w6Tree.includes('<parent link="Top"/><child link="sensor"/>'));
  await remove();
  await current('Top');
  await set('.ue-inspector select','loop-0');
  await remove();
  await until("document.querySelectorAll('.ue-node').length===20");
  await set('.ue-inspector select','L_FrontRod');
  await hit('[data-action=loop]');
  await set('.ue-mutate select','L_RearRod');
  await hit('[data-action=apply]');
  await until("document.querySelectorAll('.ue-node').length===21");
  assert.ok(!(await ev(find('[data-action=save]')+'.disabled')));
  await action('save');
  const generic = '<?xml version="1.0"?>\n<robot name="Fixture"><!-- retained -->'+
    '<link name="head"/><joint name="slide" type="prismatic"><parent link="base"/><child link="head"/>'+
    '<limit lower="0" upper=".12" effort="4" velocity="1"/></joint>'+
    '<link name="base"/><extension untouched="true"/></robot>';
  await ev('window.reopen('+JSON.stringify(generic)+')');
  await current('base');
  await send('Emulation.setDeviceMetricsOverride',{width:1024,height:720,deviceScaleFactor:1,mobile:false});
  await until("document.querySelector('.ue-render').getBoundingClientRect().width<400");
  await set('.ue-inspector select','head');
  await current('head');
  await set('.ue-properties select','passive');
  await set(field('XYZ'),'0 0 0.025');
  await set(field('RPY'),'0 0 0.5');
  await action('save');
  assert.equal(await ev('window.exported'),generic.replace('type="prismatic">',
    'type="prismatic" drive="passive"><origin xyz="0 0 0.025" rpy="0 0 0.5"/>'));
  assert.ok(await ev("[...document.querySelectorAll('.ue-bar,.ue-top')].every(e=>e.scrollWidth<=e.clientWidth+1)"));
  await set(field('XYZ'),'0 0 0.5');
  await action('close');
  await hit('[data-action=discard]');
  await until("!document.querySelector('.urdf-editor')");
  assert.equal(errors.length,0);
  console.log('PASS URDF W6 + F450_PX4 edit, topology, loops, XML binding, preview, undo, validation, export and reopen');
} catch(e) {
  console.error(await ev("document.querySelector('.urdf-editor')?.innerText.slice(-460)||document.body.innerText.slice(0,180)"));
  console.error(JSON.stringify(errors).slice(0,600));
  await shot('failure');
  throw e;
} finally {await ui.close();}
