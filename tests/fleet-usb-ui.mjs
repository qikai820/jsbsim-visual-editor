import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const setup = `
  localStorage.setItem('jsbsim-language','zh-CN');
  localStorage.setItem('jsbsim-multi-model-slots-v1',JSON.stringify({'01':'Auto','02':'Serial','03':'Net'}));
  localStorage.setItem('jsbsim-multi-network-overrides-v1',JSON.stringify({
    '01':{input:{ip:'0.0.0.0',port:'14560'},usbPort:0},'02':{usbPort:7}
  }));
  window.confirm=()=>true;
  window.commands=[];
  let id=0;
  const callbacks=new Map();
  window.report=state=>callbacks.get(window.instancesHandler)({payload:[
    {instance_id:'02',state,model:'f450_usb',age_ms:10}
  ]});
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
  window.__TAURI_INTERNALS__={
    metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
    transformCallback(callback){callbacks.set(++id,callback);return id},unregisterCallback(){},
    async invoke(command,args={}){
      if(command==='plugin:event|listen'){
        if(args.event==='sim-instances')window.instancesHandler=args.handler;
        return ++id;
      }
      if(command==='get_sim_status')return {connected:true,latest:{state:'stopped',model:'Auto'}};
      if(command==='sim_status')return {connected:true,external:true,state:'stopped',model:'Auto',healthAgeMs:5};
      if(command==='sim_list_models')return {models:['Auto','Serial','Net'].map(name=>({name}))};
      if(command==='sim_list_tests')return {tests:[]};
      if(command==='sim_instance_snapshot')return {instance_id:args.instanceId,state:'stopped',age_ms:1};
      if(command==='ftp_download_sim_config')return {content:'{}'};
      if(command==='ftp_download_model'){
        const attrs=' transport="'+({Auto:'AUTO',Serial:'SERIAL',Net:'UDP'})[args.model]+'" device="/dev/ttyACM0" port="14560"';
        return {model:args.model,xml:'<fdm_config><input type="HIL_ACTUATOR_CONTROLS" name="0.0.0.0"'+attrs+'/>'+
          '<output type="HIL_SENSOR" host="192.0.2.1"'+attrs+'/><output type="HIL_GPS"'+attrs+'/></fdm_config>'};
      }
      if(command==='sim_instance_control'){window.commands.push(args);return {sent:true}}
      if(command==='telemetry_record_status')return {recording:false,written:0,dropped:0};
      if(command==='plugin:window|inner_size')return {width:innerWidth,height:innerHeight};
      if(command==='plugin:window|scale_factor')return 1;
      return null;
    }
  };
`;
const ui=await uiBrowser(`
  import './src/main';
  import {instanceNetwork,normalizeFleetNetworkOverrides} from './src/utils/fleetModelGroups';
  window.single=id=>instanceNetwork(normalizeFleetNetworkOverrides(JSON.parse(localStorage.getItem('jsbsim-multi-network-overrides-v1')))[id]);
`,{port:5397,setup});
const {ev,until}=ui;
const q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
const usb=q('.multi-sim-usb select');
const select=async id=>{
  await ev(q('.fleet-list-card[aria-label^="实例 '+id+'"]')+'.click()');
  await until(q('.fleet-list-card.selected')+'.ariaLabel.startsWith("实例 '+id+'")');
  await until('!'+q('.multi-sim-hil [role=status]'));
};
const edit=async value=>{
  await ev(`(()=>{const select=${usb};select.value='${value}';select.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await until(q('.multi-sim-instance-actions button')+'.disabled');
  await ev(q('.multi-sim-hil-foot button:not(:disabled)') + '.click()');
  await until('!'+q('.multi-sim-instance-actions button')+'.disabled');
};
try {
  await until(q('.workspace-menu-trigger'));
  await ev(q('.workspace-menu-trigger')+'.click()');
  await ev('[...document.querySelectorAll("#toolbar-menu-workspace button")].find(b=>b.textContent.trim()==="多机仿真").click()');
  await until(q('.multi-sim-page'));
  await ev(q('.multi-sim-view-tabs button:nth-child(2)')+'.click()');
  await until(q('.multi-sim-hil summary'));
  await ev(q('.multi-sim-hil summary')+'.click()');
  await select('01');
  await until(usb+'?.value==="0"');
  assert.deepEqual(await ev('window.single("01")'),{input:{ip:'0.0.0.0',port:'14560'},sensor:null,gps:null});
  assert.equal(await ev('window.single("02")'),undefined);
  await select('02');
  await until(usb+'?.value==="7"');
  for(const [state,name] of [['running','f450_usb'],['paused','f450_usb'],['stopped','Serial']]){
    await ev("window.report('"+state+"')");
    await until(q('.multi-sim-detail-head h2')+'.textContent==="'+name+'"');
    assert.equal(await ev(q('#multi-sim-model')+'.value'),'Serial');
  }
  assert.equal(await ev(usb+'.querySelector("option[value=\\\"0\\\"]").disabled'),true);
  await edit(3);
  await ev(q('.multi-sim-instance-actions button')+'.click()');
  await until('window.commands.length===1');
  assert.deepEqual(await ev('window.commands[0]'),{instanceId:'02',action:'start',model:'Serial',network:{usbPort:3}});
  await ev(q('button[title="控制全部仿真实例"]')+'.click()');
  await until('window.commands.length===4');
  assert.deepEqual(await ev('window.commands.slice(1).map(c=>[c.instanceId,c.network?.usbPort??null])'),
    [['01',0],['02',3],['03',null]]);
  await select('03');
  await until(q('.multi-sim-hil-row'));
  assert.equal(await ev('!!'+usb),false);
  await select('02');
  await until(usb+'?.value==="3"');
  await edit('');
  await ev(q('.multi-sim-instance-actions button')+'.click()');
  await until('window.commands.length===5');
  assert.equal(await ev('window.commands[4].network'),undefined);
  console.log('PASS: fleet-only USB selection, ACM0, busy port, SERIAL, AUTO, UDP and reset.');
} finally {await ui.close()}
