// Two real JS contexts with isolated Tauri window/event IPC, never device I/O.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {uiBrowser} from './support/ui-browser.mjs';
const setup=`
const label=location.search.includes('mock-toolbox')?'px4-toolbox':'main';
window.label=label;const callbacks=new Map(),listeners=new Map();let next=0;
window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
window.__emit=(event,payload)=>{for(const item of listeners.get(event)||[])callbacks.get(item.handler)?.({event,id:item.id,payload});};
window.__TAURI_INTERNALS__={metadata:{currentWindow:{label},currentWebview:{label}},transformCallback(fn){const id=++next;callbacks.set(id,fn);return id;},unregisterCallback(id){callbacks.delete(id);},invoke(command,args){
 if(command==='plugin:event|listen'){const id=++next;listeners.set(args.event,[...(listeners.get(args.event)||[]),{id,handler:args.handler}]);return Promise.resolve(id);}
 if(command==='plugin:event|unlisten'){listeners.set(args.event,(listeners.get(args.event)||[]).filter(item=>item.id!==args.eventId));return Promise.resolve();}
 if(command==='plugin:event|emit_to'){const master=window.parent!==window?window.parent:window;const target=args.target.label==='main'?master:master.document.querySelector('iframe')?.contentWindow;queueMicrotask(()=>target?.__emit(args.event,structuredClone(args.payload)));return Promise.resolve();}
 return (window.parent!==window?window.parent:window).native(command,args,window.label);
}};
if(label==='main'){
 localStorage.clear();localStorage.setItem('jsbsim-language','zh-CN');
 const boundsVersion=location.search.includes('legacy-bounds')?'v1':'v2';
 if(!location.search.includes('fresh-bounds'))localStorage.setItem('px4-toolbox-native-bounds-'+boundsVersion,JSON.stringify({x:2100,y:100,width:1000,height:750,maximized:false}));
}
`;
const permissions={main:JSON.parse(await readFile('src-tauri/capabilities/default.json','utf8')).permissions,'px4-toolbox':JSON.parse(await readFile('src-tauri/capabilities/px4-toolbox.json','utf8')).permissions};
const source=`import React,{useState}from'react';import{createRoot}from'react-dom/client';
import Host,{NativePx4Toolbox}from'./src/components/Px4ToolboxWindow';import WindowControls from './src/components/WindowControls';
import VoiceAssistant from './src/components/VoiceAssistant';
import{openTestToolbox,hideTestToolbox,useFlightTestStore,startFlightTest,stopFlightTest}from'./src/flight-test/session';
import{executeMcpRequest}from'./src/flight-test/mcp';import{useSignalMonitorStore}from'./src/store/signalMonitorStore';import{encode,Parser,stringAt,view}from'./src/px4/protocol';
import{requestPx4VoiceParameter}from'./src/px4/voiceParameters';
window.label=location.search.includes('mock-toolbox')?'px4-toolbox':'main';window.__TAURI_INTERNALS__.metadata={currentWindow:{label:window.label},currentWebview:{label:window.label}};
window.store=useFlightTestStore;window.openToolbox=()=>openTestToolbox();window.openTesting=()=>openTestToolbox(true);window.startFromMain=()=>startFlightTest(true);window.stopFromMain=()=>stopFlightTest();window.mcp=executeMcpRequest;
if(window.label==='main'){
 window.calls=[];window.opens=0;window.sceneCalls=0;window.nshCommands=[];let nshLine='';const parser=new Parser();window.geometry={x:2100,y:100,width:1000,height:750};let channel,seq=0;
 window.px4Request=requestPx4VoiceParameter;window.parameterValue=Math.fround(.15);window.parameterPackets=[];window.voiceId=0;window.armed=false;
 window.snapshot={id:0,status:'idle',dryRun:true,name:'',elapsed:0,realElapsed:0,activeBlocks:[],values:{},rc:[0,0,0,.5],logs:[],exitResult:''};
 window.rcSourceState={mode:3,selected:null,actual:null,ready:false,supported:true,switching:false,idleSending:false,feedbackAgeMs:null,reason:'当前为自动／混合输入'};
 const rx=(id,p)=>channel?.onmessage({kind:'data',sessionId:99,direction:'rx',peer:'127.0.0.1:40000',datagram:true,bytes:Array.from(encode(id,p,seq++,7,1))});
 const heartbeat=()=>rx(0,new Uint8Array([0,0,0,0,2,12,32|(window.armed?128:0),3,3]));
 window.heartbeat=heartbeat;setInterval(heartbeat,500);
 const replyParameter=name=>{const p=new Uint8Array(25);view(p).setFloat32(0,window.parameterValue,true);view(p).setUint16(4,1,true);p.set(new TextEncoder().encode(name),8);p[24]=9;rx(22,p);};
 window.px4Print=value=>{const p=new Uint8Array(54);p[0]=6;p.set(new TextEncoder().encode(value),1);channel.onmessage({kind:'data',sessionId:99,direction:'rx',peer:'127.0.0.1:40000',datagram:true,bytes:Array.from(encode(253,p,seq++,7,1))});};
 const monitor=x=>({name:'screen'+x,position:{x,y:0},size:{width:1920,height:1080},scaleFactor:1,workArea:{position:{x,y:0},size:{width:1920,height:1040}}});
 window.nshReply=text=>{const bytes=new TextEncoder().encode(text);for(let i=0;i<bytes.length;i+=70){const p=new Uint8Array(81);p[6]=10;p[8]=Math.min(70,bytes.length-i);p.set(bytes.subarray(i,i+70),9);channel.onmessage({kind:'data',sessionId:99,direction:'rx',peer:'127.0.0.1:40000',datagram:true,bytes:Array.from(encode(126,p,seq++,7,1))});}};
 window.native=async(command,args,label)=>{
  window.calls.push({command,args,label});
  const restricted={'plugin:window|minimize':'core:window:allow-minimize','plugin:window|toggle_maximize':'core:window:allow-toggle-maximize','plugin:window|close':'core:window:allow-close','plugin:window|set_title':'core:window:allow-set-title','plugin:window|start_dragging':'core:window:allow-start-dragging','plugin:window|start_resize_dragging':'core:window:allow-start-resize-dragging'};
  if(restricted[command]&&!${JSON.stringify(permissions)}[label].includes(restricted[command]))throw Error('window permission denied');
  if(command==='plugin:window|get_all_windows')return window.opens?['main','px4-toolbox']:['main'];
  if(command==='plugin:window|available_monitors')return[monitor(0),monitor(1920)];
  if(command==='plugin:window|current_monitor')return monitor(0);
  if(command==='plugin:webview|create_webview_window'){window.opens++;window.options=args.options;const frame=document.createElement('iframe');frame.id='toolbox-frame';frame.style.cssText='position:fixed;left:320px;top:20px;width:1020px;height:880px;border:1px solid #999';const url=new URL(args.options.url,location.href);url.pathname=location.pathname;url.searchParams.set('mock-toolbox','1');frame.src=url.href;document.body.append(frame);return;}
  if(command==='plugin:window|hide'){document.querySelector('iframe').hidden=true;return;}
  if(command==='plugin:window|show'){document.querySelector('iframe').hidden=false;return;}
  if(command==='present_px4_toolbox'){
   if(label!=='main'||!document.querySelector('iframe'))throw Error('invalid toolbox activation');
   document.querySelector('iframe').hidden=false;window.toolboxMinimized=false;window.activeWindow='px4-toolbox';return;
  }
  if(command==='plugin:window|minimize'&&label==='px4-toolbox'){window.toolboxMinimized=true;window.activeWindow='main';return;}
  if(command==='plugin:window|is_maximized')return !!window.maximized;
  if(command==='plugin:window|toggle_maximize'){window.maximized=!window.maximized;return;}
  if(command==='plugin:window|is_minimized')return label==='px4-toolbox'&&!!window.toolboxMinimized;
  if(command==='plugin:window|outer_position')return{x:window.geometry.x,y:window.geometry.y};
  if(command==='plugin:window|inner_size')return label==='main'?{width:2100,height:1350}:{width:window.geometry.width,height:window.geometry.height};
  if(command==='plugin:window|scale_factor')return label==='main'?1.5:1;
  if(command.startsWith('plugin:window|'))return;
  if(command==='voice_config_get')return{config:{enabled:true,speakReplies:false},capabilities:{recorders:['pw-record']}};
  if(command==='voice_record_start')return{id:++window.voiceId,maxSeconds:30};
  if(command==='voice_transcribe')return window.transcript;
  if(command==='px4_router_read')return{simulator:'127.0.0.1',state:'running',config:{device:'/dev/ttyACM0',baud:921600,host:'127.0.0.1',qgc_port:14550,toolbox_port:14553},active_config:{device:'/dev/ttyACM0',baud:921600,host:'127.0.0.1',qgc_port:14550,toolbox_port:14553},routes:[]};
  if(command==='simulator_network_target_get')return'127.0.0.1';
  if(command==='tool_transport_open'){channel=args.onEvent;heartbeat();return{sessionId:99,path:'mock PX4'};}
  if(command==='tool_transport_write'){
   for(const frame of parser.push(Uint8Array.from(args.bytes))){
    if(frame.id===20||frame.id===23){
     const name=stringAt(frame.payload,frame.id===20?4:6,16);
     if(name!=='MC_ROLLRATE_P')continue;
     window.parameterPackets.push({id:frame.id,label,system:frame.payload[frame.id===20?2:4],component:frame.payload[frame.id===20?3:5]});
     if(frame.id===23){
      if(!window.ignoreParameterWrite)window.parameterValue=view(frame.payload).getFloat32(0,true);
      if(window.dropSetAck)continue;
     }
     queueMicrotask(()=>replyParameter(name));continue;
    }
    if(frame.id!==126)continue;
    const text=new TextDecoder().decode(frame.payload.subarray(9,9+frame.payload[8]));
    if(text==='\\n'){queueMicrotask(()=>window.nshReply('\\r\\nnsh> '));continue;}
    if(text==='\\x03'){window.nshReply('\\r\\nnsh> ');continue;}
    nshLine+=text;if(!nshLine.endsWith('\\r'))continue;
    const line=nshLine;nshLine='';const token=/then echo (MCP[0-9a-f]+)0/.exec(line)?.[1];if(token){window.nshCommands.push(line);queueMicrotask(()=>window.nshReply(line+'\\nSYS_HITL: 1\\r\\n'+token+'0\\r\\nnsh> '));}
   }return;
  }
  if(command==='tool_transport_pin_peer')return new Promise(resolve=>{window.finishPeerPin=()=>{window.peerReady=true;resolve();};});
  if(command==='flight_test_rc_source_status'){
   if(!window.peerReady||args.options.sessionId!==99||args.options.system!==7||args.options.component!==1)throw Error('仿真机转发会话、来源或固定回传目标已失效');
   return window.rcSourceState;
  }
  if(command==='flight_test_rc_source_select'){
   if(window.holdRcSelection)await new Promise(resolve=>{window.finishRcSelection=resolve;});
   window.rcSourceState={mode:args.source,selected:args.source,actual:args.source,ready:true,supported:true,switching:false,idleSending:args.source===1,feedbackAgeMs:20,reason:'主输入选择与反馈已确认'};
   return window.rcSourceState;
  }
  if(command==='flight_test_status')return structuredClone(window.snapshot);
  if(command==='flight_test_start'){window.snapshot={...window.snapshot,id:window.snapshot.id+1,status:'running',name:'独立窗口测试',elapsed:10,runElapsed:3,dryRun:args.options.dryRun,progress:args.progressRoots?.length?{total:args.progressRoots.length,completedAt:[1],activeNodes:[],scriptStartedAt:0,scriptFinishedAt:null}:null};return structuredClone(window.snapshot);}
  if(command==='flight_test_stop'){if(window.rejectStop)throw Error('退出确认失败');window.snapshot={...window.snapshot,status:'stopped',exitResult:'退出已确认'};return structuredClone(window.snapshot);}
  if(command==='flight_test_validate')return{events:10,properties:20};
  return null;
 };
 const voiceHost={binding:()=>({instance:String(useSignalMonitorStore.getState().instance),busy:false,selectedModel:''}),selectModel:async()=>{},syncModel:async()=>false,openToolbox:()=>openTestToolbox(),showScene:()=>{},showLogs:()=>{}};
 function Main(){const s=useFlightTestStore(),[count,setCount]=useState(0),[voice,setVoice]=useState(false);React.useEffect(()=>{const open=()=>setVoice(true);window.addEventListener('jsbsim-voice-open',open);return()=>window.removeEventListener('jsbsim-voice-open',open);},[]);return <div><button style={{position:'fixed',left:10,top:10}} onClick={()=>setCount(v=>v+1)}>主界面操作 {count}</button><div style={{position:'fixed',left:160,top:10}}><WindowControls/></div><Host visited={s.toolboxVisited} visible={s.toolboxVisible} onShowScene={()=>{window.sceneCalls++;hideTestToolbox();}}/><VoiceAssistant open={voice} onClose={()=>setVoice(false)} host={voiceHost}/></div>}
 createRoot(document.getElementById('root')).render(<Main/>);
}else createRoot(document.getElementById('root')).render(<NativePx4Toolbox/>);`;
const ui=await uiBrowser(source,{setup,port:5201,width:1380,height:1000});
const{ev,until,click,send}=ui;
const child=expression=>ev(`document.querySelector('iframe').contentWindow.eval(${JSON.stringify(expression)})`);
const childClick=async selector=>{
 await until(`document.querySelector('iframe')?.contentDocument.querySelector(${JSON.stringify(selector)})?.disabled===false`);
 return child(`document.querySelector(${JSON.stringify(selector)}).click()`);
};
const count=command=>ev(`window.calls.filter(c=>c.command===${JSON.stringify(command)}).length`);
try{
 await until('window.openTesting');await ev('window.openTesting()');
 await until(`document.querySelector('iframe')?.contentWindow.store?.getState().context?.link?.alive&&window.store.getState().context?.link?.alive`);
 assert.equal(await count('flight_test_rc_source_status'),0,'owner waits for native peer pin before source queries');
 await ev('window.finishPeerPin()');
 await until(`window.store.getState().rcSource?.mode===3`);
 assert.equal(await child(`document.body.innerText.includes('仿真机转发会话、来源或固定回传目标已失效')`),false);
 assert.equal(await ev('window.store.getState().rcSourceStatusError'),'');
 await ev("localStorage.setItem('jsbsim-language', 'en-US')");
 await until(`document.querySelector('iframe').contentDocument.documentElement.lang === 'en-US'
   && document.querySelector('iframe').contentDocument.querySelector('#px4-tab-testing')?.textContent.includes('Simulation Tests')`);
 await until(`window.calls.some(call=>call.command==='plugin:window|set_title' && call.label==='px4-toolbox' && call.args.value==='PX4 Toolbox')`);
 assert.equal(await count('tool_transport_open'),1,'language changes keep the existing PX4 link');
 await ev("localStorage.setItem('jsbsim-language', 'zh-CN')");
 await until(`document.querySelector('iframe').contentDocument.documentElement.lang === 'zh-CN'
   && document.querySelector('iframe').contentDocument.querySelector('#px4-tab-testing')?.textContent.includes('测试')`);
 const nsh=await ev(`window.mcp({name:'upper_nsh_command',arguments:{command:'param show SYS_HITL'}})`);
 assert.match(nsh.output,/SYS_HITL: 1/);assert.deepEqual(nsh.target,{system:7,component:1});assert.equal(nsh.sessionId,99);
 assert.equal(await ev('window.nshCommands.length'),1);assert.equal(await count('tool_transport_open'),1,'NSH reuses owner connection');
 const busyNsh=await ev(`(async()=>{window.store.setState({starting:true});try{return await window.mcp({name:'upper_nsh_command',arguments:{command:'status'}}).then(()=>'',e=>String(e));}finally{window.store.setState({starting:false});}})()`);
 assert.match(busyNsh,/操作进行中/);
 const beforeExpired=await ev('window.nshCommands.length');await child(`window.__emit('px4-toolbox-bridge',{kind:'nsh-command',id:'expired-nsh',deadline:Date.now()-1,request:{command:'status'}})`);assert.equal(await ev('window.nshCommands.length'),beforeExpired,'expired NSH never executes');

 const voiceButton=label=>`Array.from(document.querySelectorAll('.voice-assistant button')).find(b=>b.textContent===${JSON.stringify(label)})`;
 const pressVoice=label=>ev(`${voiceButton(label)}.click()`);
 const speak=async text=>{
  await ev(`window.transcript=${JSON.stringify(text)}`);
  await until(`!${voiceButton('🎙 开始录音')}?.disabled && ${voiceButton('🎙 开始录音')}`);
  await pressVoice('🎙 开始录音');
  await until(voiceButton('■ 停止并识别'));
  await pressVoice('■ 停止并识别');
 };
 const preview='document.querySelector(\'[aria-label="PX4 参数写入预览"]\')';
 const reply='document.querySelector(".voice-reply")?.textContent';
 const voiceError='document.querySelector(".voice-assistant [role=alert]")?.textContent';
 const ids=()=>ev('window.parameterPackets.map(packet=>packet.id)');
 const writes=()=>ev('window.parameterPackets.filter(packet=>packet.id===23).length');
 await childClick('[aria-label="PX4 参数语音操作"]');
 await until('document.querySelector(".voice-assistant")');
 await speak('查詢工具項選中的參數');
 await until(`${voiceError}?.includes('选中一个参数')`);
 assert.deepEqual(await ids(),[]);
 await speak('查詢 P X 四 參數 M C 下劃線 R O L L R A T E 下劃線 P。');
 await until(`${reply}?.includes('MC_ROLLRATE_P = 0.15')`);
 assert.deepEqual(await ids(),[20]);
 await childClick('#px4-tab-parameters');
 await childClick('.px4-param-pick');
 await speak('查詢工具項選中的參數');
 await until(`${reply}?.includes('MC_ROLLRATE_P = 0.15')`);
 assert.deepEqual(await ids(),[20,20]);
 await speak('把 PX4 参数 MC_ROLLRATE_P 改成零点一八');
 await until(`${preview}?.textContent.includes('0.15 → 0.18')`);
 assert.match(await ev(`${preview}.textContent`),/SYS 7 \/ COMP 1/);
 assert.equal(await writes(),0,'preview only reads');
 await speak('取消写入');
 await until(`${reply}?.includes('已放弃')`);
 assert.equal(await writes(),0);
 await speak('把 PX4 参数 MC_ROLLRATE_P 改成零点二');
 await until(preview);
 await ev('window.parameterValue=Math.fround(.17)');
 await pressVoice('确认写入飞控');
 await until(`${voiceError}?.includes('当前值或类型已变化')`);
 assert.equal(await writes(),0,'write is refused after another parameter change');
 await speak('设置 PX4 参数 MC_ROLLRATE_P 为零点二');
 await until(preview);
 await ev('window.armed=true;window.heartbeat()');
 await until('document.querySelector("iframe").contentWindow.store.getState().context.link.armed===true');
 await speak('确认写入');
 await until(`${voiceError}?.includes('飞控已上锁')`);
 assert.equal(await writes(),0,'write is refused after arming');
 await ev('window.armed=false;window.heartbeat();window.parameterPackets.length=0;window.dropSetAck=true');
 // The local recognizer returned this text for “把工具箱选中的参数改成零点二”.
 await speak('把工具向选中的参数改成0.2。');
 await until(`${preview}?.textContent.includes('0.17 → 0.2')`);
 await speak('確認寫入。');
 await until('document.querySelector(".voice-results")?.textContent.includes("已写入并回读确认：0.2")');
 assert.deepEqual(await ids(),[20,20,23,20],'one write and an independent read even when SET ACK is absent');
 assert.ok(await ev('window.parameterPackets.every(packet=>packet.label==="px4-toolbox" && packet.system===7 && packet.component===1)'));
 assert.equal(await count('tool_transport_open'),1,'voice reuses the owner connection');
 assert.equal(await count('voice_interpret'),0,'PX4 commands use only the local parser');
 const denied=await ev(`(async()=>{
  const p=await window.px4Request({kind:'prepare',instance:'01',name:'MC_ROLLRATE_P',value:.22});
  window.ignoreParameterWrite=true;window.dropSetAck=false;
  const request={kind:'commit',instance:'01',previewId:p.previewId};
  const error=await window.px4Request(request).then(()=>'',e=>String(e));
  const replay=await window.px4Request(request).then(()=>'',e=>String(e));
  return{error,replay};
 })()`);
 assert.match(denied.error,/飞控返回/);assert.match(denied.replay,/预览已失效/);
 assert.equal(await writes(),2,'failed readback forbids replay or automatic writes');
 await ev(`document.querySelector('[aria-label="关闭语音助手"]').click()`);

 assert.equal(await ev('document.querySelector(".px4-toolbox-overlay")'),null,'main has no modal overlay');
 assert.equal(await count('tool_transport_open'),1);
 assert.equal(await ev(`window.calls.find(c=>c.command==='tool_transport_open').label`),'px4-toolbox');
 assert.equal(await ev('window.options.decorations'),false);assert.equal(await ev('window.options.resizable'),true);
 assert.equal(await ev('window.options.url'),'index.html?window=px4-toolbox&boundsVersion=2');
 assert.deepEqual(await ev('[window.options.width,window.options.height]'),[1000,750],'saved window size restored');
 await child(`document.querySelector('.px4-toolbox-head h2').dispatchEvent(new PointerEvent('pointerdown',{button:0,bubbles:true}))`);
 await child(`document.querySelector('.px4-resize-SouthEast').dispatchEvent(new PointerEvent('pointerdown',{button:0,bubbles:true}))`);
 assert(await ev(`window.calls.some(c=>c.command==='plugin:window|start_dragging'&&c.args.label==='px4-toolbox')`));
 assert(await ev(`window.calls.some(c=>c.command==='plugin:window|start_resize_dragging'&&c.args.label==='px4-toolbox'&&c.args.value==='SouthEast')`));
 await childClick('#px4-tab-parameters');
 await ev(`window.activeWindow='main';window.openToolbox()`);
 await until(`window.activeWindow==='px4-toolbox'`);
 assert.equal(await ev('window.opens'),1,'opening an already visible window brings it to the front');
 assert.equal(await child(`document.querySelector('#px4-tab-parameters').getAttribute('aria-selected')`),'true','opening from the menu keeps the active tab');
 assert(await ev(`window.calls.some(c=>c.command==='plugin:window|set_position'&&JSON.stringify(c.args).includes('2100'))`),'saved second-monitor position restored');
 await click(`document.querySelector('#root button')`);assert.match(await ev('document.querySelector("#root button").textContent'),/1/,'main remains interactive');
 await childClick('[data-window-action="minimize"]');
 assert.equal(await count('plugin:window|minimize'),1);
 assert.equal(await ev('window.toolboxMinimized'),true);
 await ev('window.openToolbox()');
 await until(`!window.toolboxMinimized&&window.activeWindow==='px4-toolbox'`);
 assert.equal(await ev('window.opens'),1,'opening from the menu restores the minimized window');
 await childClick('[data-window-action="maximize"]');await until('window.maximized===true');
 assert.equal(await child(`document.querySelector('[data-window-action="maximize"]').getAttribute('aria-label')`),'还原窗口');
 await childClick('[data-window-action="maximize"]');await until('window.maximized===false');
 assert.equal(await count('plugin:window|toggle_maximize'),2);
 assert(await ev(`window.calls.filter(c=>['plugin:window|minimize','plugin:window|toggle_maximize'].includes(c.command)).every(c=>c.label==='px4-toolbox')`),'title buttons target the toolbox window');
 await childClick('#px4-tab-testing');
 const area=await child(`(()=>{const work=document.querySelector('.ft-workspace').getBoundingClientRect(),canvas=document.querySelector('.ft-canvas').getBoundingClientRect();return canvas.width/work.width;})()`);
 assert(area>.9,'default canvas uses over 90% of editor width');
 await childClick('[data-block=b3] .ft-pick');assert.equal(await child(`document.querySelector('.ft-details').hidden`),false);
 await child(`Array.from(document.querySelectorAll('.ft-canvas-toolbar button')).find(b=>b.textContent==='专注画布').click()`);
 assert.equal(await child(`getComputedStyle(document.querySelector('.px4-tabs')).display`),'none');
 await child(`Array.from(document.querySelectorAll('.ft-canvas-toolbar button')).find(b=>b.textContent==='退出专注').click()`);
 await child(`Array.from(document.querySelectorAll('.ft-toolbar button')).find(b=>b.textContent==='离线预演').click()`);
 await until('window.store.getState().snapshot?.status==="running"');
 assert.equal(await count('flight_test_start'),1);
 await until('window.store.getState().runProgress?.runId===window.store.getState().snapshot?.id');
 assert.equal(await ev('window.store.getState().snapshot.progress.completedAt.length'),1);
 assert.equal(await child(`document.querySelector('.ft-progress [role=progressbar]').getAttribute('aria-valuenow')`),'33');
 assert.match(await child(`document.querySelector('.ft-progress').textContent`),/00:03/);
 await childClick('[data-window-action="close"]');await until('!window.store.getState().toolboxVisible');
 assert.equal(await count('flight_test_stop'),0);assert.equal(await count('tool_transport_close'),0);
 assert.equal(await ev('document.querySelector("iframe").hidden'),true);
 await ev(`window.px4Print('Printed while toolbox was hidden')`);
 await ev('window.stopFromMain()');await until('window.store.getState().snapshot?.status==="stopped"');
 assert.equal(await count('flight_test_stop'),1,'scene stop executes once in the owner window');
 const selectRc=source=>`window.mcp({name:'upper_select_rc_source',arguments:{source:${JSON.stringify(source)}}})`;
 await ev('window.armed=true;window.heartbeat()');
 await until('document.querySelector("iframe").contentWindow.store.getState().context?.link?.armed===true');
 assert.match(await ev(`${selectRc('toolbox')}.then(()=>'',e=>String(e))`),/上锁/);
 assert.equal(await count('flight_test_rc_source_select'),0);
 await ev('window.armed=false;window.heartbeat()');
 await until('document.querySelector("iframe").contentWindow.store.getState().context?.link?.armed===false');
 await ev(`window.holdRcSelection=true; window.pendingRcSelection=${selectRc('toolbox')}; void 0`);
 await until('window.finishRcSelection&&window.store.getState().rcSourceSwitching');
 assert.match(await ev(`${selectRc('physical')}.then(()=>'',e=>String(e))`),/切换进行中/);
 await ev('window.holdRcSelection=false;window.finishRcSelection()');
 const toolboxRc=await ev('window.pendingRcSelection');
 assert.deepEqual([toolboxRc.selected,toolboxRc.actual,toolboxRc.ready,toolboxRc.idleSending],[1,1,true,true]);
 assert.equal((await ev(selectRc('toolbox'))).selected,1,'requesting the same source does not toggle');
 const physicalRc=await ev(selectRc('physical'));
 assert.deepEqual([physicalRc.selected,physicalRc.actual,physicalRc.ready,physicalRc.idleSending],[0,0,true,false]);
 assert.equal(await ev('window.store.getState().rcSource.selected'),0,'the main window mirrors the confirmed selection');
 assert.equal(await ev('document.querySelector("iframe").hidden'),true,'MCP switch also works with the toolbox hidden');
 await child(`window.__emit('px4-toolbox-bridge',{kind:'command',id:'expired-rc-source',deadline:Date.now()-1,action:'select-rc-source',source:1})`);
 assert.deepEqual(await ev(`window.calls.filter(c=>c.command==='flight_test_rc_source_select').map(c=>[c.label,c.args.options.sessionId,c.args.options.instance,c.args.source])`),
   [['px4-toolbox',99,1,1],['px4-toolbox',99,1,1],['px4-toolbox',99,1,0]],'every accepted call uses the existing owner and the button command once');
 await ev('window.openTesting()');await until('!document.querySelector("iframe").hidden');assert.equal(await ev('window.opens'),1,'reopen reuses native window');
 await childClick('#px4-tab-messages');
 await until(`document.querySelector('iframe').contentDocument.querySelector('.px4-message-output').textContent.includes('Printed while toolbox was hidden')`);
 assert.equal(await count('tool_transport_open'),1,'hidden-window prints use the existing link');
 await childClick('#px4-tab-testing');
 await ev('window.startFromMain()');await until('window.store.getState().snapshot?.status==="running"');assert.equal(await count('flight_test_start'),2);
 await child(`window.__emit('tauri://close-requested',null)`);await until('document.querySelector("iframe").hidden');
 assert.equal(await count('plugin:window|destroy'),0,'OS close hides instead of destroying');
 await ev('window.stopFromMain()');
 await ev(`window.mcp({name:'upper_start_test',arguments:{source:'<script/>',dryRun:true}})`);assert.equal(await count('flight_test_start'),3);
 assert.equal(await ev('window.store.getState().runOrigin'),'mcp');
 await until(`document.querySelector('iframe').contentDocument.querySelector('.ft-statusbar [role=status]')?.textContent.includes('执行中')`);
 assert.doesNotMatch(await child(`document.querySelector('.ft-statusbar [role=status]').textContent`), /MCP/);
 await ev('window.stopFromMain()');
 const starts=await count('flight_test_start');
 await child(`window.__emit('px4-toolbox-bridge',{kind:'command',id:'expired',deadline:Date.now()-1,action:'start',dryRun:true})`);
 assert.equal(await count('flight_test_start'),starts,'expired control never executes later');
 await ev('window.openTesting()');await until('!document.querySelector("iframe").hidden');
 for(const width of[1040,736,390,320]){
  await ev(`document.querySelector('iframe').style.width='${width}px'`);await new Promise(r=>setTimeout(r,100));
  assert(await child(`document.querySelector('.flight-test').scrollWidth<=document.querySelector('.flight-test').clientWidth+1`),'editor fits '+width);
  assert(await child(`(()=>{const b=document.querySelector('.ft-stop'),r=b.getBoundingClientRect();return r.right<=innerWidth&&r.bottom<=innerHeight&&b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`),'stop reachable '+width);
 }
 await ev(`window.geometry={x:2300,y:150,width:800,height:700}`);await child(`window.__emit('tauri://move',{x:2300,y:150});window.__emit('tauri://resize',{width:800,height:700})`);
 await until(`JSON.parse(localStorage.getItem('px4-toolbox-native-bounds-v2')).width===800`);
 assert.equal(await ev(`JSON.parse(localStorage.getItem('px4-toolbox-native-bounds-v2')).x`),2300);
 await click(`document.querySelector('#root [data-window-action="minimize"]')`);
 await click(`document.querySelector('#root [data-window-action="maximize"]')`);await until('window.maximized===true');
 await click(`document.querySelector('#root [data-window-action="maximize"]')`);await until('window.maximized===false');
 await click(`document.querySelector('#root [data-window-action="close"]')`);
 assert.equal(await ev(`window.calls.filter(c=>c.command==='plugin:window|close'&&c.label==='main').length`),1,'main close targets the main window');
 await ev(`document.querySelector('iframe').style.width='1020px'`);await new Promise(r=>setTimeout(r,100));
 await writeFile('/tmp/px4-toolbox-native-window-ui.png',Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
 assert.equal(await count('tool_transport_open'),1);assert.equal(await count('tool_transport_close'),0);assert.deepEqual(ui.errors,[]);
 await send('Page.navigate',{url:await ev(`location.origin+location.pathname+'?fresh-bounds'`)});
 await until('location.search.includes("fresh-bounds") && window.openTesting');
 await ev('window.openTesting()');
 await until('window.options');
 assert.deepEqual(await ev('[window.options.width,window.options.height]'),[700,936],'default width is half the logical main window width and height still uses the monitor work area');
 await send('Page.navigate',{url:await ev(`location.origin+location.pathname+'?legacy-bounds'`)});
 await until('location.search.includes("legacy-bounds") && window.openTesting');
 await ev('window.openTesting()');
 await until(`window.calls.some(c=>c.command==='plugin:window|set_position')`);
 assert.deepEqual(await ev('[window.options.width,window.options.height]'),[700,750],'legacy window uses the half-width default with its saved height');
 assert(await ev(`window.calls.some(c=>c.command==='plugin:window|set_position'&&JSON.stringify(c.args).includes('2100'))`),'legacy position restored');
 console.log('PASS native-window UI: independent windows, single link, voice query, preview and spoken confirmation, stale/armed rejection, single write with readback, test/NSH routing and responsive editor.');
}catch(error){console.error(await ev(`({calls:window.calls?.map(c=>c.command),href:document.querySelector('iframe')?.contentWindow.location.href,frame:document.querySelector('iframe')?.contentDocument?.body?.innerText,childLabel:document.querySelector('iframe')?.contentWindow.label,error:document.querySelector('iframe')?.contentWindow.store?.getState().statusError})`));throw error;}finally{await ui.close();}
