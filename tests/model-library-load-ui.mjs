// Node 20: node --experimental-websocket tests/model-library-load-ui.mjs [Vite URL]
// Chromium UI test with mocked desktop status; no board writes.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
const baseUrl = process.argv[2] || 'http://127.0.0.1:5197';
const profile = await mkdtemp(path.join(tmpdir(), 'jsbsim-library-ui-'));
const chrome = spawn('/usr/bin/google-chrome-stable', [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
let ws;
try {
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome startup timed out')), 15000);
    let output = '';
    chrome.stderr.on('data', data => {
      output += data;
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    chrome.once('exit', code => { clearTimeout(timer); reject(new Error(`Chrome exited ${code}`)); });
  });
  let page;
  for (let i = 0; i < 100 && !page; i++) {
    const targets = await fetch(`http://${new URL(endpoint).host}/json/list`).then(response => response.json());
    page = targets.find(target => target.type === 'page');
    if (!page) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(page, 'Chrome page target is available');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(resolve => ws.addEventListener('open', resolve, { once: true }));
  let sequence = 0;
  const pending = new Map();
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (pending.has(message.id)) {
      const { resolve, reject, timer } = pending.get(message.id);
      clearTimeout(timer); pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error))); else resolve(message.result);
    }
  });
  function send(method, params = {}) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  async function until(expression) {
    for (let i = 0; i < 100; i++) {
      const result = await evaluate(`Boolean(${expression})`);
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`UI timeout: ${expression}\nAlerts: ${JSON.stringify(await evaluate('window.__alerts'))}\nCalls: ${JSON.stringify(await evaluate('window.__calls.map(call => call.command)'))}\n${await evaluate('document.body.innerText')}`);
  }


  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', {source: `
    localStorage.clear();
    localStorage.setItem('jsbsim-language','zh-CN');
    localStorage.setItem('jsbsim-simulator-transport','network');
    window.__calls=[]; window.__alerts=[]; window.__failure=true; window.__releases={}; window.__catalogNumber=4;
    const revision=()=>({id:'v'+window.__catalogNumber+'-1a23b507f1a-63928abc',number:window.__catalogNumber,createdAtMs:Date.now()});
    window.alert=message=>window.__alerts.push(message);
    const setTimeoutOriginal=window.setTimeout.bind(window);
    window.setTimeout=(callback,delay,...args)=>setTimeoutOriginal(callback,
      delay===90000 && window.__fastTimeout ? 200 : delay,...args);
    window.__TAURI_INTERNALS__={
      metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},transformCallback:()=>1,
      invoke:async(command,args)=>{
        window.__calls.push({command,args});
        if(command==='sim_status')return {external:true,connected:true,state:'stopped'};
        if(command==='sim_list_models')return {models:[]};
        if(command==='sim_list_tests')return {tests:[{name:'hover',file:'hover.xml',path:'scripts/hover.xml'}]};
        if(command==='ftp_download_script')return {xml:'<runscript><use aircraft="voliro_t"/></runscript>'};
        if(command==='sim_list_instances')return {instances:[]};
        if(command==='get_aircraft_library')return {library:['voliro_t','F450','F450_PX4','DHC6','incomplete'].map(
          id=>({id,name:id,type:null,size:0,subFiles:[],remote:true})
        )};
        if(command==='get_aircraft_type'){
          if(args.aircraftId==='voliro_t' && !window.__releasedTypes)await new Promise(resolve=>{
            window.__releaseTypes=()=>{window.__releasedTypes=true;resolve()};
          });
          if(args.aircraftId==='incomplete')throw 'missing model XML';
          return args.aircraftId==='DHC6'?'fixed_wing':'multirotor';
        }
        if(command==='model_versions_models')return ['voliro_t'];
        if(command==='model_versions_catalog')return {voliro_t:revision()};
        if(command==='model_versions_list')return args.model==='voliro_t'?[revision()]:[];
        if(command==='model_versions_note')return '更新悬停前馈';
        if(command==='open_user_model'){
          if(window.__copyFailure)throw 'copy failed';
          const {model,name,key}=args;
          const sourceXml='<fdm_config name="'+name+'"/>';
          const referenceFiles=[{name:'aircraft/'+model+'/Engines/motor.xml',xml:'<electric_engine/>'},
            {name:'aircraft/'+model+'/reset.xml',xml:'<initialize/>'}];
          const xmlFiles=[{name:'aircraft/'+model+'/'+model+'.xml',xml:sourceXml},...referenceFiles].map(
            (item,i)=>({id:item.name,path:item.name,category:i?'engine':'main',originalXml:item.xml,currentXml:item.xml,dirty:false}));
          return {model,aircraft:{name},nodes:[],edges:[],sourceXml,referenceFiles,xmlFiles,
            userModel:{key:key||'user-abcdefghijklmnop',config:'{"version":1,"initial":{"altitudeM":567}}',
              serial:'<serial_outputs/>',pwm:'<pwm_inputs/>',assets:[{name:'visual/demo.glb',size:32}],
              parameters:JSON.stringify({version:1,model,profiles:[]})}};
        }
        if(command==='model_editor_layout_read')return null;
        if(window.__newTarget){
          const dest = window.__newTarget;
          if(command==='missing_user_model_files')return window.__legacyChecks?[]:args.paths.filter(path=>!(path in dest));
          if(command==='ftp_upload_file'||command==='ftp_upload_sim_config'){
            dest[args.path]=args.content; return {uploaded:true,saved:true};
          }
          if(command==='ftp_upload_model_assets'){
            const files=args.expectedFiles.map(f=>'aircraft/'+args.model+'/'+f);
            files.forEach(f=>dest[f]='binary');
            return {files:files.map(f=>'/mnt/sdcard/jsbsim/'+f)};
          }
          if(command==='ftp_download_xml'||command==='ftp_download_sim_config'){
            if(!(args.path in dest))throw 'missing';
            return {content:dest[args.path]};
          }
          if(command==='ftp_list_xml_parent')return {exists:true,files:Object.keys(dest).filter(f=>f.startsWith(args.parent+'/')).map(f=>f.slice(args.parent.length+1))};
        }
        if(command==='load_aircraft'){
          if(window.__holdModel)await new Promise(resolve=>{
            window.__release=resolve; window.__releases[args.requestId]=resolve;
          });
          return {model:'voliro_t',aircraft:{name:'voliro_t'},nodes:[],edges:[],subFiles:[],xmlFiles:[],sourceXml:'<fdm_config name="voliro_t"/>',referenceFiles:[]};
        }
        if(command==='cancel_aircraft_load'){
          window.__releases[args.requestId]?.(); delete window.__releases[args.requestId];
          return;
        }
        if(command==='ftp_download_xml')return {content:args.path.endsWith('.pwm.xml')?'<pwm_inputs/>':'<serial_outputs/>'};
        if(command==='ftp_list_xml_parent')return {exists:true,files:['voliro_t.json']};
        if(command==='ftp_download_sim_config'){
          if(window.__holdConfig)await new Promise(resolve=>window.__release=resolve);
          if(window.__failure)throw 'curl: (7) Failed to connect to 192.168.101.82 port 21';
          return {content:'{"version":1,"environment":{"windNorthFps":12}}'};
        }
        return {};
      }
    };
  `});
  await send('Page.navigate',{url:baseUrl});
  await until('document.querySelector(".workspace-menu-trigger")');
  async function openLibrary() {
    await evaluate('document.querySelector(".workspace-menu-trigger").click()');
    await evaluate('Array.from(document.querySelectorAll("[role=menuitem]")).find(b=>/模型库|Models/.test(b.textContent)).click()');
    await until('document.querySelector(".library-item")');
    await evaluate('document.querySelector(".library-item").click()');
    await until('document.querySelector(".library-load-btn")');
  }
  const target = ()=>evaluate('localStorage.getItem("jsbsim-remote-model")');
  const start = ()=>evaluate('document.querySelector(".library-load-btn").click()');
  await openLibrary();
  assert.match(await evaluate('document.querySelector(".library-detail-grid").textContent'), /类型待识别/);
  await until('typeof window.__releaseTypes === "function"');
  await evaluate('window.__releaseTypes()');
  await until('document.querySelector(".library-detail-grid")?.textContent.includes("类型多旋翼")');
  await until('[...document.querySelectorAll(".library-item-meta")].some(meta=>meta.textContent.includes("未识别"))');
  const filter = name => evaluate(`[...document.querySelectorAll(".library-filter-btn")].find(b=>b.textContent.includes(${JSON.stringify(name)})).click()`);
  const names = () => evaluate('[...document.querySelectorAll(".library-item-name")].map(item=>item.textContent)');
  await filter('多旋翼 (3)');
  assert.deepEqual(await names(), ['voliro_t','F450','F450_PX4']);
  await filter('固定翼 (1)');
  assert.deepEqual(await names(), ['DHC6']);
  await filter('未识别 (1)');
  assert.deepEqual(await names(), ['incomplete']);
  await filter('全部 (5)');
  await until('document.querySelector(".library-item .library-version-badge")?.textContent==="v4"');
  assert.match(await evaluate('document.querySelector(".library-detail-grid").textContent'), /最新提交版本v4/);
  await evaluate('[...document.querySelectorAll(".library-detail button")].find(b=>b.textContent==="模型版本历史").click()');
  await until('document.querySelector("dialog[open] .model-version-description")?.textContent.includes("更新悬停前馈")');
  assert.match(await evaluate('document.querySelector("dialog[open]").textContent'), /v4/);
  await evaluate('document.querySelector("dialog[open] header button").click()');
  await until('!document.querySelector("dialog[open]")');
  await evaluate('window.__catalogNumber=5;window.dispatchEvent(new Event("jsbsim-model-versions-changed"));');
  await until('document.querySelector(".library-item .library-version-badge")?.textContent==="v5"');
  await evaluate('[...document.querySelectorAll(".library-resource-tabs button")].find(b=>b.textContent.includes("NuttX 脚本库")).click()');
  await until('document.querySelector(".library-item-name")?.textContent==="hover"');
  await evaluate('document.querySelector(".library-item").click()');
  await until('document.querySelector(".library-detail-grid")?.textContent.includes("关联模型最新提交版本v5")');
  await evaluate('[...document.querySelectorAll(".library-resource-tabs button")].find(b=>b.textContent.includes("NuttX 模型库")).click()');
  await evaluate('document.querySelector(".library-item").click()');
  const initialTarget=await target();
  await start();
  await until('document.querySelector(".library-load-error")');
  assert.match(await evaluate('document.querySelector(".library-load-error").textContent'),/voliro_t.*port 21/);
  assert.equal(await evaluate('document.querySelector(".library-load-btn").disabled'),false);
  assert.deepEqual(await evaluate('window.__alerts'),[],'loading errors must not block the UI with alert');
  assert.equal(await target(),initialTarget,'failed configuration must preserve the previous model');

  await evaluate('window.__failure=false;window.__holdConfig=true;window.__release=null');
  await start();
  await until('typeof window.__release === "function"');
  await evaluate('Array.from(document.querySelectorAll(".library-select-sim-btn")).find(b=>b.textContent==="取消加载").click()');
  await until('!document.querySelector(".library-load-btn").disabled');
  await evaluate('window.__release();window.__holdConfig=false');
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(await target(),initialTarget,'cancelled sidecar completion must not replace the model');

  await evaluate('window.__holdModel=true;window.__release=null');
  await start();
  await until('typeof window.__release === "function"');
  const configReads=await evaluate('window.__calls.filter(c=>c.command==="ftp_download_sim_config").length');
  await evaluate('document.querySelector(".library-modal .wizard-close").click()');
  await until('!document.querySelector(".library-modal")');
  await evaluate('window.__release();window.__holdModel=false');
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(await target(),initialTarget,'closing the library must cancel pending import');
  assert.equal(await evaluate('window.__calls.filter(c=>c.command==="ftp_download_sim_config").length'),configReads);

  await openLibrary();
  await evaluate('window.__holdModel=true;window.__release=null');
  await start();
  await until('typeof window.__release === "function"');
  const cancelledRequest = await evaluate('window.__calls.filter(c=>c.command==="load_aircraft").at(-1).args.requestId');
  await evaluate('Array.from(document.querySelectorAll(".library-select-sim-btn")).find(b=>b.textContent==="取消加载").click()');
  await until(`window.__calls.some(c=>c.command==="cancel_aircraft_load" && c.args.requestId===${JSON.stringify(cancelledRequest)})`);
  await until('!document.querySelector(".library-load-btn").disabled');
  assert.equal(await target(),initialTarget,'cancelled backend read must preserve the previous model');

  // Retry while the previous request settles; each attempt must use its own ID.
  await evaluate('window.__fastTimeout=true;window.__release=null');
  await start();
  await until('document.querySelector(".library-load-error")?.textContent.includes("90 秒")');
  const timedOutRequest = await evaluate('window.__calls.filter(c=>c.command==="load_aircraft").at(-1).args.requestId');
  assert.notEqual(timedOutRequest,cancelledRequest);
  await until(`window.__calls.some(c=>c.command==="cancel_aircraft_load" && c.args.requestId===${JSON.stringify(timedOutRequest)})`);
  await evaluate('window.__holdModel=false;window.__fastTimeout=false');

  await evaluate('window.__holdConfig=true;window.__fastTimeout=true;window.__release=null');
  await start();
  await until('document.querySelector(".library-load-error")?.textContent.includes("90 秒")');
  assert.equal(await evaluate('document.querySelector(".library-load-btn").disabled'),false);
  await evaluate('window.__release();window.__holdConfig=false;window.__fastTimeout=false');
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(await target(),initialTarget,'timed-out completion must not replace the model');

  await start();
  await until('!document.querySelector(".library-modal")');
  assert.equal(await target(),'voliro_t');
  assert.deepEqual(await evaluate('window.__alerts'),[]);
  // Copy, rename and reload must use private inputs and their own target.
  const detailButton = text => evaluate(`[...document.querySelectorAll(".library-detail button")].find(b=>b.textContent.includes(${JSON.stringify(text)})).click()`);
  const catalog = () => evaluate('JSON.parse(localStorage.getItem("jsbsim-user-models")||"[]")');
  await openLibrary();
  await evaluate('window.prompt=()=>"VOLIRO_T"');
  await detailButton('复制到用户模型');
  await until('document.querySelector(".library-load-error")?.textContent.includes("冲突")');
  assert.deepEqual(await catalog(),[]);
  await evaluate('window.__copyFailure=true;window.prompt=()=>"MyQuad"');
  await detailButton('复制到用户模型');
  await until('document.querySelector(".library-load-error")?.textContent.includes("copy failed")');
  assert.deepEqual(await catalog(),[]);
  await evaluate('window.__copyFailure=false');
  await detailButton('复制到用户模型');
  await until('document.querySelector(".library-detail h3")?.textContent==="MyQuad"');
  assert.equal(await target(),'voliro_t','copy itself does not change the active model');
  assert.equal((await catalog())[0].sourceId,undefined);
  assert.equal((await catalog())[0].filePath,'aircraft/MyQuad/MyQuad.xml');
  assert.equal(await evaluate('window.__calls.filter(c=>c.command==="open_user_model").at(-1).args.source'),'voliro_t');
  assert.equal(await evaluate('!!document.querySelector(".library-version-badge")'),false);
  await evaluate('window.prompt=()=>"QuadB";window.__calls=[]');
  await detailButton('重命名');
  await until('document.querySelector(".library-detail h3")?.textContent==="QuadB"');
  await detailButton('选择为待运行模型');
  await until('!document.querySelector(".library-modal")');
  assert.equal(await target(),'QuadB');
  assert.equal(await evaluate('localStorage.getItem("jsbsim-raw-xml")'),'<fdm_config name="QuadB"/>');
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("jsbsim-project")).aircraft.name'),'QuadB');
  assert.equal(await evaluate('localStorage.getItem("jsbsim-remote-baseline:QuadB")'),null);
  assert.equal(await evaluate('window.__calls.filter(c=>c.command==="open_user_model").length'),1,'reuse parsed project after rename');
  assert.equal(await evaluate('window.__calls.filter(c=>c.command==="open_user_model").every(c=>c.args.key&&!c.args.source)'),true);
  assert.equal(await evaluate('window.__calls.some(c=>["load_aircraft","ftp_download_xml","ftp_download_sim_config"].includes(c.command))'),false);
  await until('document.querySelector(".model-sync-save")');
  await evaluate('localStorage.setItem("jsbsim-remote-upload-enabled","true");window.__newTarget={};window.__calls=[];document.querySelector(".model-sync-save").click()');
  await until('document.querySelector(".model-sync-review-footer")');
  const paths=await evaluate('window.__calls.find(c=>c.command==="missing_user_model_files").args.paths.filter(p=>!p.endsWith("/editor.layout.json"))');
  assert.equal(await evaluate('window.__calls.some(c=>["ftp_download_xml","ftp_download_sim_config","ftp_list_xml_parent"].includes(c.command))'),false);
  // A destination created after the preview must still block this save.
  await evaluate(`window.__newTarget["aircraft/QuadB/reset.xml"]="<initialize name='other'/>";document.querySelector(".model-sync-review-footer .primary").click()`);
  await until('document.querySelector(".model-sync-error")?.textContent.includes("reset.xml")');
  assert.equal(await evaluate('window.__calls.some(c=>c.command.startsWith("ftp_upload"))'),false);
  // Unsupported batch checks must fall back to reading every candidate.
  await evaluate('window.__legacyChecks=true;window.__newTarget={};window.__calls=[];document.querySelector(".model-sync-save").click()');
  await until('document.querySelector(".model-sync-review-footer")');
  const individual=await evaluate('window.__calls.filter(c=>["ftp_download_xml","ftp_download_sim_config"].includes(c.command)).map(c=>c.args.path)');
  assert.deepEqual(individual.sort(),paths.sort());
  await evaluate('document.querySelector(".model-sync-review-footer button:not(.primary)").click()');
  await until('!document.querySelector(".model-sync-review-footer")');
  await evaluate('window.__legacyChecks=false;window.__newTarget={};window.__calls=[];document.querySelector(".model-sync-save").click()');
  await until('document.querySelector(".model-sync-review-footer")');
  assert.deepEqual(paths.sort(),['aircraft/QuadB/QuadB.xml','aircraft/QuadB/Engines/motor.xml','aircraft/QuadB/reset.xml','config/models/QuadB.json','config/models/QuadB.pwm.xml','config/models/QuadB.serial.xml','aircraft/QuadB/px4.params.json'].sort());
  assert.ok(await evaluate('document.body.innerText.includes("visual/demo.glb")'));
  assert.equal(await evaluate('window.__calls.some(c=>c.command.startsWith("ftp_upload"))'),false);
  await evaluate('document.querySelector(".model-sync-review-footer .primary").click()');
  await until('!document.querySelector(".model-sync-bar")');
  assert.equal(await evaluate('window.__calls.filter(c=>c.command==="missing_user_model_files").length'),2);
  const written=await evaluate('window.__newTarget');
  assert.deepEqual(Object.keys(written).sort(),[...paths,'aircraft/QuadB/editor.layout.json','aircraft/QuadB/visual/demo.glb'].sort());
  assert.equal(JSON.parse(written['config/models/QuadB.json']).initial.altitudeM,567);
  assert.equal(await evaluate('window.__calls.find(c=>c.command==="save_user_model").args.model'),'QuadB');
  // Old links are upgraded exactly once, with non-ASCII display name intact.
  await evaluate(`localStorage.setItem('jsbsim-user-models', JSON.stringify([{id:'user-123',sourceId:'voliro_t',remote:true,name:'测试 副本',size:0,subFiles:[]}]))`);
  const legacy = async (failFirst = false) => {
    await openLibrary();
    await evaluate('[...document.querySelectorAll(".library-resource-tabs button")].find(b=>b.textContent.includes("用户模型")).click()');
    await until('document.querySelector(".library-item-name")?.textContent==="测试 副本"');
    await evaluate('document.querySelector(".library-item").click()');
    await until('document.querySelector(".library-load-btn")');
    if (failFirst) {
      await evaluate('window.__copyFailure=true');
      await start();
      await until('document.querySelector(".library-load-error")?.textContent.includes("copy failed")');
      assert.equal((await catalog())[0].sourceId,'voliro_t');
      assert.equal(await target(),'QuadB');
      await evaluate('window.__copyFailure=false');
    }
    await start();
    await until('!document.querySelector(".library-modal")');
  };
  await legacy(true);
  const upgraded=(await catalog())[0];
  assert.equal(upgraded.sourceId,undefined);
  assert.ok(upgraded.snapshotKey);
  assert.match(upgraded.id,/^user_[a-f0-9]+$/);
  assert.equal(await target(),upgraded.id);
  assert.equal(await evaluate('document.querySelector(".editor-instance-model").textContent'),'测试 副本');
  await evaluate('window.__calls=[]');
  await legacy();
  assert.equal(await target(),upgraded.id);
  assert.equal(await evaluate('window.__calls.find(c=>c.command==="open_user_model").args.source'),undefined);
  console.log('PASS: private save and readback, legacy copy migration and Unicode names.');
  console.log('PASS: independent copy, name collisions, rename, local load, launch target and private sync preview.');
  console.log('PASS: pending and resolved model types, category filters, model versions, and model load recovery. Desktop IPC mocked.');
} finally {
  ws?.close();
  const stopped = new Promise(resolve => chrome.once('exit', resolve));
  chrome.kill('SIGTERM');
  await stopped;
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
