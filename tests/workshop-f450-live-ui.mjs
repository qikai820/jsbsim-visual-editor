import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {uiBrowser} from './support/ui-browser.mjs';

// Exercise the editor, workshop iframe and WebGL together. Only desktop IPC
// is replaced, so gaps, a late stop and a wrong instance are deterministic.
const setup = `
if (window === top) {
  history.replaceState(null, '', '?workspace=workshop&assembly=f450');
  window.isTauri=true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener() {}};
  window.launches=[];
  window.stops=[];
  window.panel=()=>document.querySelector('[data-mode=px4-live]');
  window.launch=()=>document.querySelector('iframe[title=组装车间]')?.contentDocument?.querySelector('[data-testid=f450-start]');
  window.__TAURI_INTERNALS__={
    metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
    transformCallback(){return 1},unregisterCallback(){},
    async invoke(cmd,args){
      if(cmd==='plugin:event|listen') return 1;
      if(cmd==='get_sim_status'||cmd==='sim_status') return {connected:false,external:true,state:'stopped'};
      if(cmd==='sim_list_instances') return [];
      if(cmd==='sim_list_models') return {models:[]};
      if(cmd==='telemetry_record_status') return {recording:false,written:0,dropped:0};
      if(cmd==='f450_start'){
        launches.push(JSON.parse(args.assemblyJson));
        const frame=Array(27).fill(0);
        frame[0]=.002;
        window.sample={frame,case:'front500',instance:launches.length===1?25:26,events:{},px4Time:0};
        window.snap={id:'run'+launches.length,state:'starting',seq:0,instance:25,frames:[]};
        return {...snap};
      }
      if(cmd==='f450_status'){
        if(snap.state==='starting') Object.assign(snap,{seq:1,state:'live',ageMs:700});
        return {...snap,frames:args.since===0?[sample]:[]};
      }
      if(cmd==='f450_stop'){
        stops.push(args.id);
        snap.state='saving';
      }
      return null;
    }
  };
}
`;
const ui=await uiBrowser("import './src/main';",{
  setup,port:5274,width:1380,height:860,graphics:['--enable-unsafe-swiftshader'],
});
const {ev,until,click}=ui;
try {
  await until('launch()');
  await ev("window.postMessage({type:'workshop.f450.start',preset:'front500',ramp:.6},location.origin)");
  await ev('new Promise(resolve=>setTimeout(()=>resolve(true),100))');
  assert.equal(await ev('launches.length'),0);
  await ev('launch().click();launch().click()');
  await until("panel()?.innerText.includes('遥测超时')");
  assert.deepEqual(await ev('launches'),[{
    model:JSON.parse(await readFile('client/src/workshop/f450/model.json','utf8')),
    case:'front500',lift_seconds:.6,
  }]);
  assert.equal(await ev("panel().dataset.time"),'0.002');
  assert.equal(await ev("panel().querySelectorAll('[data-detected=true]').length"),0);
  await click("panel().querySelector('.f-stop')");
  await until('!panel() && launch()');
  assert.equal(await ev('stops[0]'),'run1');
  await ev('launch().click()');
  await until("panel()?.innerText.includes('机型、实例或遥测字段不匹配')");
  assert.equal(await ev("stops.at(-1)"),'run2');
  assert.equal(await ev("panel().dataset.time || ''"),'');
  assert.deepEqual(ui.errors,[]);
  console.log('F450 workshop launch, duplicate suppression, frozen telemetry, stop race and session validation passed.');
} finally {
  await ui.close();
}
