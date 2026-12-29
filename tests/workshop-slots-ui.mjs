import { selectProject } from './support/workshop-project.mjs';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { uiBrowser } from './support/ui-browser.mjs';

const setup = `
if (window === top) {
  history.replaceState(null, '', '?workspace=workshop');
  localStorage.setItem('jsbsim-language','zh-CN');
  localStorage.setItem('jsbsim-display-scale','1');
  localStorage.setItem('jsbsim-hud-visible','false');
  localStorage.setItem('jsbsim-editor-instance','02');
  localStorage.setItem('jsbsim-multi-model-slots-v1', JSON.stringify({'01':'F450_PX4','02':'MorphQuad','03':'','05':''}));
  window.isTauri = true;
  window.slots = () => JSON.parse(localStorage.getItem('jsbsim-multi-model-slots-v1'));
  window.confirmations = [];
  window.confirm = message => { confirmations.push(message); return !!window.allow; };
  window.reads = []; window.writes = []; window.bundles = {}; window.unexpected = [];
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener() {}};
  window.__TAURI_INTERNALS__ = {
    metadata: {currentWindow:{label:'main'}, currentWebview:{label:'main'}},
    transformCallback() {return 1}, unregisterCallback() {},
    async invoke(command, args) {
      if (command==='plugin:event|listen') return 1;
      if (command==='get_sim_status'||command==='sim_status') return {connected:false,external:true,state:'stopped'};
      if (command==='sim_list_instances') return [];
      if (command==='sim_list_models') return {models:[]};
      if (command==='telemetry_record_status') return {recording:false,written:0,dropped:0};
      if (command==='publish_workshop_model') return '已同步 '+args.model;
      if (command==='local_sim_get') return {active: !!window.managed,ready: !!window.managed};
      if (['open_checked_editor_model','load_aircraft','sim_start','sim_instance_control','ftp_upload_file','ftp_upload_sim_config'].includes(command)) unexpected.push(command);
      if (command==='open_workshop_slot') {
        const {model,files} = args;
        if (files) {
          writes.push(model);
          if(window.fail) throw Error('保留已有或手工修改的文件');
          bundles[model]=files;
        } else reads.push(model);
        const path='aircraft/'+model+'/'+model+'.xml';
        const xml=bundles[model][path];
        if(!xml?.includes('fdm_config name="'+model+'"')) throw Error('wrong model');
        const data={model,aircraft:{name:model,version:'2.0',release:'ALPHA'},nodes:[{
          id:model+'-gear',type:'aircraftComponent',position:{x:0,y:40},
          data:{componentType:'landing_gear',label:model,params:{}}
        }],edges:[],subFiles:[],sourceXml:xml,referenceFiles:[],
        xmlFiles:[{id:'main:'+path,path,category:'main',originalXml:xml,currentXml:xml,dirty:false}]};
        return {status:window.managed?'loaded':'workshop',data,fingerprint:model,revision:null,serial:null,pwm:null,environment:null};
      }
      return null;
    }
  };
  window.cmd = id => document.querySelector('[data-workshop-command="'+id+'"]');
  window.ws = () => document.querySelector('iframe[title=组装车间]')?.contentDocument;
  window.$ = id => ws()?.getElementById(id);
  window.pick = id => { $('slotTarget').value=id; $('slotTarget').dispatchEvent(new Event('change')); };
}
`;
const ui = await uiBrowser("import './src/main'; import { useFlowStore } from './src/store/flowStore'; window.flow = useFlowStore;", {
  setup, port: 5278, width: 1400, height: 900,
  graphics: ['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader'],
});
const { ev, click, until, send } = ui;
const shot = async name => {
  if (process.argv[2]) writeFileSync(process.argv[2]+'/'+name+'.png',
    Buffer.from((await send('Page.captureScreenshot', {format:'png'})).data, 'base64'));
};
const editor = async (id, model) => {
  await until("document.querySelector('.editor-instance-model')?.textContent==='"+model+"' && localStorage.getItem('jsbsim-editor-instance')==='"+id+"' && slots()['"+id+"']==='"+model+"' && !$('mapping').open");
  await until("document.querySelector('.aircraft-flow-pane [data-id=\""+model+"-gear\"]')");
};
const workshop = async () => {
  await click("document.querySelector('.workspace-menu-trigger')");
  await until("document.querySelector('#toolbar-menu-workspace')");
  await click("[...document.querySelectorAll('#toolbar-menu-workspace button')].find(b=>b.textContent.trim()==='组装车间')");
  await until("cmd('review') && !cmd('review').disabled");
};
try {
  await until("cmd('review')?.title==='已同步 WorkshopQuad' && $('slotTarget').value==='03'");
  await click("cmd('review')");
  await until("$('mapping').open && !$('bindModel').disabled");
  assert.deepEqual(await ev("[...$('slotTarget').options].map(o=>o.value)"), ['01','02','03','05']);
  assert.ok(await ev("$('slotHint').textContent.includes('仅能运行实例 01')"));
  await ev("pick('01')");
  assert.ok(await ev("!$('slotHint').textContent.includes('仅能运行实例 01')"));
  await ev("pick('03')");
  assert.equal(await ev("$('slotSolver').value"),"combined");
  await ev("$('slotSolver').value='jsbsim'; $('slotSolver').dispatchEvent(new Event('change'))");
  assert.ok(await ev("$('solverHint').innerText.includes('裸机')"));
  await shot('parameters');
  await ev("pick('02'); $('bindModel').click()");
  await until("$('slotResult').textContent.includes('已取消')");
  assert.ok(await ev("confirmations[0].includes('MorphQuad') && !writes.length && slots()['02']==='MorphQuad'"));
  await ev("window.fail=true; pick('03'); $('bindModel').click()");
  await until("$('slotResult').textContent.includes('手工修改')");
  assert.ok(await ev("slots()['03']==='' && localStorage.getItem('jsbsim-editor-instance')==='02'"));
  await ev("window.fail=false; $('bindModel').click()");
  await editor('03','WorkshopQuad_03');
  assert.ok(await ev("document.querySelector('.editor-instance-trigger').innerText.includes('本地装配')"));
  assert.deepEqual(await ev("slots()"), {'01':'F450_PX4','02':'MorphQuad','03':'WorkshopQuad_03','05':''});
  assert.ok(await ev("bundles.WorkshopQuad_03['engine/WorkshopProp_03.xml'] && !bundles.WorkshopQuad_03['engine/WorkshopProp.xml']"));
  await click("document.querySelector('.editor-instance-trigger')");
  await until("document.querySelector('.editor-instance-selected')");
  assert.ok(await ev("document.querySelector('.editor-instance-dropdown').innerText.includes('读取仿真机模型列表')"));
  await shot('bound');
  await click("document.querySelector('.editor-instance-selected')");
  await until("reads.length===1 && !document.querySelector('.editor-instance-selected')");
  await ev("window.origNodes=flow.getState().nodes; flow.setState({nodes:origNodes.map(n=>({...n,position:{x:123,y:345}}))})");
  await workshop();
  await click("cmd('review')");
  await until("$('mapping').open && $('slotTarget').value==='05'");
  await ev("$('bindModel').click()");
  await until("$('slotResult').textContent.includes('已取消')");
  assert.ok(await ev("confirmations.at(-1).includes('editor.layout.json') && writes.length===2 && slots()['05']===''"));
  await ev("$('mapClose').click(); flow.setState({nodes:origNodes})");
  await selectProject(ui, 'voliro_t');
  await until("cmd('review')?.title==='已同步 WorkshopVoliroT' && $('slotTarget')?.value==='05'");
  await ev("$('vt-right').querySelector('input').click()");
  await click("cmd('review')");
  await until("$('mapping').open && $('bindModel').disabled");
  await ev("$('mapClose').click(); $('vt-all').click(); $('vt-generate').click()");
  await until("$('mapping').open && !$('bindModel').disabled");
  assert.equal(await ev("$('slotSolver').value"),"jsbsim");
  await ev("$('slotSolver').value='combined'; $('slotSolver').dispatchEvent(new Event('change'))");
  await ev("$('bindModel').click()");
  await editor('05','WorkshopVoliroT_05');
  assert.equal(await ev("JSON.parse(bundles.WorkshopVoliroT_05['config/models/WorkshopVoliroT_05.json']).dynamics.backend"),'combined');
  assert.ok(await ev("bundles.WorkshopVoliroT_05['aircraft/WorkshopVoliroT_05/TailPropulsion.xml'].includes('WorkshopVoliroT_05Motor')"));
  await ev('window.managed=true');
  await workshop();
  await until("$('slotTarget').value==='' && $('bindModel').disabled");
  await selectProject(ui, 'quad');
  await until("cmd('review')?.title==='已同步 WorkshopQuad' && $('slotTarget')?.options.length===5");
  await selectProject(ui, 'arm');
  await until("cmd('review')?.title==='已同步 WorkshopArm'");
  await click("cmd('review')");
  await until("$('mapping').open");
  await ev("window.allow=true; pick('05'); $('bindModel').click()");
  await editor('05','WorkshopArm_05');
  assert.deepEqual(await ev('slots()'), {'01':'F450_PX4','02':'MorphQuad','03':'WorkshopQuad_03','05':'WorkshopArm_05'});
  await workshop();
  await selectProject(ui, 'w6');
  await until("cmd('review')?.title==='已同步 WorkshopW6' && $('w6-generate')");
  await ev("$('w6-generate').click(); pick('05'); $('bindModel').click()");
  await editor('05','WorkshopW6_05');
  assert.ok(await ev("bundles.WorkshopW6_05['aircraft/WorkshopW6_05/w6.urdf'].includes('R_Wheel_drive')"));
  assert.equal(await ev("JSON.parse(bundles.WorkshopW6_05['assembly.json']).harness.routes.length"), 16);
  assert.equal(await ev("slots()['03']"), 'WorkshopQuad_03');
  assert.deepEqual(await ev("unexpected"), []);
  assert.deepEqual(ui.errors, []);
  console.log('Workshop bindings passed: empty/occupied slots, failure, invalid assembly, local reopen and managed copies');
} catch (error) {
  console.log(await ev("({hint:$('slotHint')?.innerText,result:$('slotResult')?.innerText,confirmations,writes,reads,unexpected,slots:slots()})"));
  throw error;
} finally { await ui.close(); }
