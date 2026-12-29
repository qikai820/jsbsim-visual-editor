import assert from 'node:assert/strict';
import {uiBrowser} from './support/ui-browser.mjs';

const setup = `
  localStorage.setItem('jsbsim-language','zh-CN');
  localStorage.setItem('jsbsim-display-scale','1');
  localStorage.setItem('jsbsim-multi-model-slots-v1',JSON.stringify({'01':'F210'}));
  localStorage.setItem('jsbsim-multi-network-overrides-v1',JSON.stringify({'01':{usbPort:9}}));
  window.confirm=()=>true;
  window.calls=[];
  window.run=false;
  let id=0;
  const callbacks=new Map();
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
  window.__TAURI_INTERNALS__={
    metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
    transformCallback(callback){callbacks.set(++id,callback);return id},unregisterCallback(){},
    async invoke(command,args={}){
      if(command==='plugin:event|listen')return ++id;
      if(command==='local_sim_get')return {active:true,ready:true,activeConfig:{bundled:true},defaultModel:'F450_PX4',defaultScript:'F450_PX4_lan.xml'};
      const status={instance_id:'01',connected:true,local:true,external:true,running:window.run,state:window.run?'running':'stopped',model:'F210',age_ms:3,healthAgeMs:4};
      if(command==='get_sim_status')return {connected:true,latest:status};
      if(command==='sim_status'||command==='sim_instance_snapshot')return status;
      if(command==='sim_list_models')return {models:[{name:'F210'}]};
      if(command==='sim_list_tests')return {tests:[]};
      if(command==='ftp_download_sim_config')return {content:'{}'};
      if(command==='ftp_download_model')return {model:args.model,xml:'<fdm_config name="F210"><input type="HIL_ACTUATOR_CONTROLS" name="0.0.0.0" port="14560"/><output type="HIL_SENSOR" host="192.0.2.1" port="14560"/><output type="HIL_GPS" host="192.0.2.1" port="14560"/></fdm_config>'};
      if(command==='sim_start'||command==='sim_stop'){window.calls.push([command,args]);window.run=command==='sim_start';return {...args,running:window.run}}
      if(command==='sim_instance_control'||command==='px4_router_sync_idle_usb'||command==='sim_restart')window.calls.push([command,args]);
      if(command==='telemetry_record_status')return {recording:false,written:0,dropped:0};
      if(command==='plugin:window|inner_size')return {width:innerWidth,height:innerHeight};
      if(command==='plugin:window|scale_factor')return 1;
      return null;
    }
  };`;
const ui=await uiBrowser("import './src/main';",{port:5386,setup});
const {ev,until,click}=ui;
const q=s=>'document.querySelector('+JSON.stringify(s)+')';
const run=q('.sim-split-trigger .sim-primary-action'),menu=q('.sim-split-trigger .sim-dropdown-toggle');
const dialog=q('.sim-config-dialog'), select=q('.sim-config-dialog .multi-sim-usb select');
const toggle=q('.sim-config-dialog .multi-sim-override-toggle input');
const item=label=>`[...document.querySelectorAll('.sim-dropdown button')].find(b=>b.textContent.includes('${label}'))`;
async function openConfig(){
  if(!await ev('!!'+q('.sim-dropdown')))await click(menu);
  await until(item('实例 01 HIL 端口'));
  await click(item('实例 01 HIL 端口'));
  await until(select+'&&!'+select+'.disabled');
}
async function usb(port){
  await ev(`(()=>{const s=${select};s.value='${port}';s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
}
async function save(){
  const save=`[...${dialog}.querySelectorAll('button')].find(b=>b.textContent.trim()==='保存实例 01 覆盖')`;
  await until(`!${save}.disabled`);await click(save);
  await until(q('.sim-config-dialog .multi-sim-hil-success'));
  await click(q('.sim-config-dialog button[aria-label="关闭"]'));
  await until('!'+dialog);
}
async function restart(n){
  if(!await ev('!!'+q('.sim-dropdown')))await click(menu);
  await until(item('重新运行'));await click(item('重新运行'));
  await until('window.calls.length>='+n);
  return ev('window.calls.at(-1)');
}
try {
  await until(run+'&&!'+run+'.disabled');
  await openConfig();
  assert.equal(await ev(select+'.value'),'');
  assert.equal(await ev(toggle+'.checked'),false);
  await usb(0);
  await save();
  await click(run);
  await until('window.calls.length');
  assert.deepEqual(await ev('window.calls[0]'),['sim_start',{model:'F210',network:{usbPort:0}}]);
  await openConfig();await usb('');
  await until(toggle);await click(toggle);
  await save();
  assert.deepEqual(await restart(2),['sim_start',{model:'F210',network:{input:{ip:'0.0.0.0',port:'14560'},sensor:{ip:'192.0.2.1',port:'14560'},gps:{ip:'192.0.2.1',port:'14560'}}}]);
  await openConfig();await click(toggle);await save();
  assert.deepEqual(await restart(3),['sim_start',{model:'F210'}]);
  assert.deepEqual(await ev("JSON.parse(localStorage.getItem('jsbsim-multi-network-overrides-v1'))"),{'01':{usbPort:9}});
  assert.deepEqual(await ev("JSON.parse(localStorage.getItem('jsbsim-multi-network-overrides-v1-pc-bundled'))"),{});
  console.log('PASS F210 local instance 01 USB0, UDP, SITL, restart, board preferences isolated');
} catch(error) {
  console.log(await ev('[window.calls,document.body.innerText.slice(-580)]'));
  throw error;
} finally {await ui.close()}
