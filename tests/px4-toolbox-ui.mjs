import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {uiBrowser} from './support/ui-browser.mjs';
const f=JSON.parse(await readFile('tests/fixtures/px4-mavlink.json','utf8'));
const setup=`localStorage.setItem('jsbsim-language','zh-CN');window.calls=[];window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(command,args)=>window.native(command,args)};window.change=(element,value)=>{Object.getOwnPropertyDescriptor(element instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(element,value);element.dispatchEvent(new Event(element instanceof HTMLSelectElement?'change':'input',{bubbles:true}));};`;
const source=`import React from 'react';import{createRoot}from'react-dom/client';import Toolbox from './src/components/Px4Toolbox';import OriginalNsh from './src/components/NshConsoleDialog';import ParameterEditor from './src/components/Px4ParameterEditor';import{useFlowStore}from'./src/store/flowStore';import{useSignalMonitorStore}from'./src/store/signalMonitorStore';import{Parser,encode,view,crc32}from'./src/px4/protocol';import{Px4Connection}from'./src/px4/connection';import{Terminal}from'@xterm/xterm';import './src/App.css';
const openConnection=Px4Connection.prototype.open;Px4Connection.prototype.open=async function(...args){window.latestPx4Connection=this;return openConnection.apply(this,args);};
import{executeMcpRequest}from'./src/flight-test/mcp';window.callMcp=executeMcpRequest;
const original=Terminal.prototype.open;Terminal.prototype.open=function(...args){window.term=this;return original.apply(this,args);};
const fixtures=${JSON.stringify(f)};const parser=new Parser();let seq=0,channel,session=0,line='';window.toolClosed=0;window.saved=[];window.shellInput='';
useFlowStore.setState({nodes:[{id:'relay',type:'aircraftComponent',position:{x:0,y:0},data:{componentType:'mavlink_forwarder',params:{id:'qgc',name:'QGC MAVLink',qgc_port:14550,enabled:true,bidirectional:true}}},{id:'toolbox-relay',type:'aircraftComponent',position:{x:0,y:0},data:{componentType:'mavlink_forwarder',params:{id:'px4-toolbox',name:'PX4 工具箱转发',qgc_port:14553,enabled:true,bidirectional:true}}}]});
window.unloadModel=()=>{useFlowStore.setState({nodes:[]});useSignalMonitorStore.setState({instance:2});};
window.router={simulator:'127.0.0.1',state:'running',config:{device:'/dev/ttyACM0',baud:921600,host:'192.168.3.109',qgc_port:14550,toolbox_port:14553},active_config:{device:'/dev/ttyACM0',baud:921600,host:'192.168.3.109',qgc_port:14550,toolbox_port:14553},routes:[{name:'qgc',rx_bytes:1000,tx_bytes:20,errors:0,last_error:0},{name:'px4-toolbox',rx_bytes:1000,tx_bytes:30,errors:0,last_error:0}]};
const metadata={version:1,parameters:[{name:'TEST_INT',category:'Standard',group:'Custom Firmware',shortDesc:'Custom mode',longDesc:'Firmware original description',type:'Int32',default:0,min:-20000,max:20000,rebootRequired:true,values:[{value:-12345,description:'Original'},{value:-12346,description:'Updated'}]},{name:'MC_ROLLRATE_P',category:'Standard',group:'Multicopter Rate Control',shortDesc:'Roll rate P gain',longDesc:'Original firmware description',type:'Float',default:.15,min:.01,max:.3}]};
const text=new TextEncoder();const metaBytes=text.encode(JSON.stringify(metadata));const generalBytes=text.encode(JSON.stringify({version:1,metadataTypes:[{type:1,uri:'https://metadata.test/params.json',fileCrc:crc32(metaBytes)}]}));
const event=bytes=>channel.onmessage({kind:'data',sessionId:session,direction:'rx',timeMs:Date.now(),elapsedUs:1,peer:'127.0.0.1:40000',datagram:true,bytes:Array.from(bytes)});
const frame=(id,p)=>event(encode(id,p,seq++,7,1));
window.px4Print=(value,severity=6,id=0,chunk=0)=>{const p=new Uint8Array(54);p[0]=severity;p.set(new TextEncoder().encode(value).subarray(0,50),1);view(p).setUint16(51,id,true);p[53]=chunk;frame(253,p);};
Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedPrints=text;}}});

window.paramWrites=[];const paramValues=new Map();
window.flight={hitl:0,runningHil:false,gps:201,armed:false,rebooting:false,bootTime:60000};window.rebootCommands=[];
window.flightHeartbeat=()=>{if(!window.flight.rebooting){const p=new Uint8Array([0,0,0,0,2,12,(window.flight.runningHil?32:0)|(window.flight.armed?128:0),3,3]);frame(0,p);const attitude=new Uint8Array(28);view(attitude).setUint32(0,window.flight.bootTime,true);frame(30,attitude);window.flight.bootTime+=700;}};
setInterval(()=>{if(channel)window.flightHeartbeat();},700);
const parameterReply=name=>{if(name==='SYS_HITL'||name==='GPS_1_CONFIG'){const r=new Uint8Array(25);view(r).setInt32(0,name==='SYS_HITL'?window.flight.hitl:window.flight.gps,true);view(r).setUint16(4,4,true);view(r).setUint16(6,name==='SYS_HITL'?2:3,true);r.set(text.encode(name),8);r[24]=6;return r;}return paramValues.get(name)||new Parser().push(Uint8Array.from(name==='TEST_INT'?fixtures.int32:fixtures.float))[0].payload;};
const shell=data=>{const b=text.encode(data);for(let i=0;i<b.length;i+=70){const p=new Uint8Array(81);p[6]=10;p[7]=1;p[8]=Math.min(70,b.length-i);p.set(b.subarray(i,i+70),9);frame(126,p);}};
window.shellOutput=shell;
window.control={commands:[],ekf2:true,sticky:false,ports:new Map([[14550,14550]])};
window.ethernet={ip:'192.168.3.10',runtimeIp:'192.168.3.10',protocol:'fallback',files:new Map()};
const controlReply=command=>{
 const state=window.control;state.commands.push(command);
 const ethernet=window.ethernet, pending='/fs/microsd/net.cfg';
 if(command==='netman show -i eth0')return ['DEVICE=eth0','BOOTPROTO='+ethernet.protocol,'NETMASK=255.255.255.0','IPADDR='+ethernet.ip,'ROUTER=192.168.3.1','DNS=192.168.3.1'].join('\\r\\n');
 if(command==='ifconfig eth0')return 'eth0  Link encap:Ethernet HWaddr 02:00:00:00:00:01 at RUNNING\\r\\n  inet addr:'+ethernet.runtimeIp+' DRaddr:192.168.3.1 Mask:255.255.255.0';
 if(command==='test ! -e '+pending)return ethernet.files.has(pending)?'pending net.cfg':'';
 const redirect=command.match(/^echo (\\S+) (>>?) (\\S+)$/);
 if(redirect){const [,entry,operator,path]=redirect;ethernet.files.set(path,(operator==='>>'?ethernet.files.get(path):'')+entry+'\\n');return '';}
 const [operation,path,dest]=command.split(' ');
 if(operation==='cat')return ethernet.files.get(path)||'';
 if(operation==='rm'){ethernet.files.delete(path);return '';}
 if(operation==='mv'){ethernet.files.set(dest,ethernet.files.get(path));ethernet.files.delete(path);return '';}
 if(command==='netman update -i eth0'){
   const settings=ethernet.files.get(pending);
   ethernet.protocol='static';ethernet.ip=settings.match(/IPADDR=([\\d.]+)/)[1];ethernet.files.delete(pending);
   if(!ethernet.keepOldRuntimeIp)ethernet.runtimeIp=ethernet.ip;
   window.flight.rebooting=true;
   setTimeout(()=>{window.flight.rebooting=false;window.flight.bootTime=10;window.flightHeartbeat();},150);
   if(ethernet.dropUpdateReply){
     setTimeout(()=>channel.onmessage({kind:'status',sessionId:session,connected:false}),0);
     return null;
   }
   return 'Network settings updated, rebooting';
 }
 if(command==='mavlink status')return [...state.ports].map(([local,remote],index)=>'instance #'+index+':\\r\\n\\ttransport protocol: UDP ('+local+', remote port: '+remote+')').join('\\r\\n');
 if(command.startsWith('mavlink start ')){const parts=command.split(' ');state.ports.set(Number(parts[parts.indexOf('-u')+1]),Number(parts[parts.indexOf('-o')+1]));return '';}
 if(command==='ekf2 status')return state.ekf2?'ekf2:0 EKF dt: 0.0040s, attitude: 1, local position: 0, global position: 0':'';
 if(command==='ekf2 stop'){if(!state.sticky)state.ekf2=false;return 'INFO  [ekf2] stopping ekf2 instance 0';}
 if(command==='ekf2 start'){state.ekf2=true;return '';}
 return 'Result: '+command;
};
const file=Uint8Array.from([85,76,111,103,1,18,53,1,...Array.from({length:172},(_,i)=>i%256)]);window.logBytes=Array.from(file);
const summary={path:'/tmp/px4-fixture.ulg',name:'px4-fixture.ulg',size:file.length,version:1,duration:1,topics:[{name:'vehicle_status',multiId:0,samples:3,frequency:2}],parameters:{TEST_INT:-12345},info:{ver_sw:'test firmware'},dropoutCount:0,dropoutMs:0,truncated:false};
window.native=async(command,args)=>{window.calls.push({command,args});
if(command==='px4_router_read')return structuredClone(window.router);
if(command==='px4_router_apply'){if(window.rejectRouter)throw Error('板端转发配置已变化，请刷新后重新编辑');window.router.config={...args.config};window.router.active_config={...args.config};return structuredClone(window.router);}
if(command==='px4_router_control'){window.router.state=args.action==='start'?'running':'stopped';return structuredClone(window.router);}
if(command==='simulator_network_target_get')return '127.0.0.1';
if(command==='tool_simulator_nsh_target')return{host:'127.0.0.1',port:23};
if(command==='nsh_execute')return 'legacy result: '+args.command+'\\n';
if(command==='tool_transport_open'&&args.owner==='nsh'){window.rawChannel=args.onEvent;window.rawEmit=bytes=>args.onEvent.onmessage({kind:'data',sessionId:100,direction:'rx',timeMs:Date.now(),elapsedUs:1,peer:'127.0.0.1:23',datagram:false,bytes:Array.from(bytes)});window.rawEmit(text.encode('nsh> '));return{sessionId:100,path:'simulator NSH'};}
if(command==='tool_transport_write'&&args.owner==='nsh'){const value=new TextDecoder().decode(Uint8Array.from(args.bytes));window.rawInput=(window.rawInput||'')+value;window.rawEmit(text.encode(value==='\\r\\n'?'\\n\\rsimulator result\\n\\rnsh> ':value));return args.bytes.length;}
if(command==='tool_transport_open'){channel=args.onEvent;session++;window.flightHeartbeat();return{sessionId:session,path:'simulator UDP'};}
if(command==='tool_transport_close'){window.toolClosed++;return;}
if(command==='tool_transport_pin_peer')return;
if(command==='px4_metadata_fetch')return Array.from(args.uri.endsWith('params.json')?metaBytes:generalBytes);
if(command==='px4_metadata_decode')return new TextDecoder().decode(Uint8Array.from(args.bytes));
if(command==='px4_parameters_save'){window.exported=args.text;return '/tmp/px4.params';}
if(command==='px4_log_begin'||command==='px4_log_begin_managed'){window.job=(window.job||0)+1;window.saved=Array(file.length).fill(0);return window.job;}
if(command==='px4_log_write'){args.bytes.forEach((b,i)=>window.saved[args.offset+i]=b);return;}
if(command==='px4_log_finish'){
 if(window.holdLogFinish)await new Promise(resolve=>{window.releaseLogFinish=resolve;});
 if(window.failLogFinish)throw Error('模拟日志保存失败');
 return summary;
}
if(command==='px4_log_inspect'||command==='px4_log_pick')return summary;
if(command==='px4_log_cancel'){window.cancelled=args.id;return;}
if(command==='px4_log_usb_list')return {system:9,component:1,hardwareUid:'abcd',logs:[{id:6,time:1700000001,size:file.length}]};
if(command==='px4_log_backups')return window.backups || [];
if(command==='px4_log_copy_backup'){
 window.relayProgress={staged:0,saved:0,copying:true};
 if(window.holdBackupCopy)await new Promise(resolve=>{window.releaseBackupCopy=resolve;});
 window.saved=Array.from(file);return;
}
if(command==='px4_log_relay'){
 window.relayProgress=args.request.usb?{staged:0,saved:0,copying:true}:{staged:file.length/2,saved:0,copying:false};
 if(args.request.usb&&window.holdUsbRelay)await new Promise(resolve=>{window.releaseUsbRelay=resolve;});
 await new Promise(resolve=>setTimeout(resolve,500));
 if(!args.request.usb&&window.holdStagedLog){
   window.relayProgress={staged:file.length,saved:0,copying:false};
   await new Promise(resolve=>{window.releaseStagedLog=resolve;});
 }
 window.relayProgress={staged:args.request.usb?0:file.length,saved:file.length/2,copying:true};
 await new Promise(resolve=>setTimeout(resolve,500));window.saved=Array.from(file);return;
}
if(command==='px4_log_relay_progress')return window.relayProgress;
if(command==='tool_transport_write'){for(const m of parser.push(Uint8Array.from(args.bytes))){const p=m.payload,d=view(p);
 if(m.id===21){event(Uint8Array.from(fixtures.int32));event(Uint8Array.from(fixtures.float));}
 if(m.id===23){const name=new TextDecoder().decode(p.subarray(6,22)).split('\\0')[0];window.paramWrites.push({name,value:p[22]===6?d.getInt32(0,true):d.getFloat32(0,true),bytes:Array.from(p)});const r=parameterReply(name).slice();if(!window.rejectParamWrites){r.set(p.subarray(0,4),0);if(name==='SYS_HITL')window.flight.hitl=d.getInt32(0,true);if(name==='GPS_1_CONFIG')window.flight.gps=d.getInt32(0,true);}paramValues.set(name,r);frame(22,r);}
 if(m.id===20){const name=new TextDecoder().decode(p.subarray(4,20)).split('\\0')[0];frame(22,parameterReply(name));}
 if(m.id===76){const requested=d.getFloat32(0,true);if(requested===397||requested===395){const r=new Uint8Array(108);view(r).setUint32(4,crc32(generalBytes),true);r.set(text.encode('https://metadata.test/general.json'),8);frame(397,r);}if(requested===148){const r=new Uint8Array(78);view(r).setBigUint64(0,16n,true);view(r).setBigUint64(8,1234n,true);view(r).setUint32(16,0x010f0300,true);frame(148,r);}}
 if(m.id===76&&d.getUint16(28,true)===246){window.rebootCommands.push(Array.from(p));const ack=new Uint8Array(10);view(ack).setUint16(0,246,true);ack[2]=window.rejectReboot?1:0;ack[8]=254;ack[9]=190;frame(77,ack);if(!window.rejectReboot){window.flight.rebooting=true;setTimeout(()=>{window.flight.rebooting=false;window.flight.bootTime=10;window.flight.runningHil=window.flight.hitl>0;if(window.flight.runningHil)window.flight.gps=0;window.flightHeartbeat();},window.rebootDelay??120);}}
 if(m.id===117){const r=new Uint8Array(14),v=view(r);v.setUint32(0,1700000000,true);v.setUint32(4,file.length,true);v.setUint16(8,42,true);v.setUint16(10,1,true);v.setUint16(12,42,true);frame(118,r);}
 if(m.id===119&&!window.holdLogs){const offset=d.getUint32(0,true),count=d.getUint32(4,true);for(let at=offset;at<Math.min(offset+count,file.length);at+=90){const b=file.subarray(at,Math.min(at+90,offset+count,file.length)),r=new Uint8Array(97);view(r).setUint32(0,at,true);view(r).setUint16(4,42,true);r[6]=b.length;r.set(b,7);frame(120,r);}}
 if(m.id===126&&p[7]!==0&&p[8]){const data=new TextDecoder().decode(p.subarray(9,9+p[8]));window.shellInput+=data;for(const c of data){if(c==='\\n'&&!line){shell('NSH ready\\r\\nnsh> ');}else if(c==='\\r'){const saved=line.match(/if param save; then echo (PX4S\\w+)0;/);const inspected=line.match(/^if (.+); then echo (MCP[0-9a-f]+)0;/);const reply=inspected?controlReply(inspected[1]):undefined;const output=inspected?reply+'\\r\\n'+inspected[2]+'0':saved?saved[1]+(window.failParamSave?'1':'0'):'Result: '+line;if(reply!==null)shell('\\r\\n'+output+'\\r\\nnsh> ');line='';}else if(c==='\\x03'){line='';shell('^C\\r\\nnsh> ');}else if(c==='\\x15'){line='';shell('\\r\\x1b[Knsh> ');}else{line+=c;shell(c);}}}
}return args.bytes.length;}
return null;};
window.unmount=()=>root.unmount();window.mountToolbox=()=>{root=createRoot(document.getElementById('root'));root.render(<Toolbox onClose={()=>root.unmount()}/>);};window.mountOriginal=mode=>{root.unmount();localStorage.setItem('jsbsim-simulator-transport',mode);root=createRoot(document.getElementById('root'));root.render(<OriginalNsh onClose={()=>root.unmount()}/>);};window.mountReadOnlyEditor=()=>{root=createRoot(document.getElementById('root'));root.render(<ParameterEditor parameter={{name:'TEST_INT',value:0,type:6,index:0}} meta={{...metadata.parameters[0],readOnly:true,values:[],bitmask:[]}} matched={true} connected={true} bidirectional={true} bytewise={true} busy={false} onWrite={()=>window.readOnlyWrite=true}/>);};let root=createRoot(document.getElementById('root'));root.render(<Toolbox onClose={()=>root.unmount()}/>);`;
const ui=await uiBrowser(source,{setup});
const {ev,until,send}=ui;
const click=async expression=>{
 await ev(`(${expression}).scrollIntoView({block:'nearest',inline:'nearest'})`);
 await ui.click(expression);
};
try{
 await until('document.querySelector(".px4-status.connected")');
 await until('document.querySelector(".px4-metadata-status").textContent.includes("飞控匹配")');
 assert.equal(await ev(`Array.from(document.querySelectorAll('.px4-toolbox button')).some(b=>/^(连接|断开|连接设置|连接终端)$/.test(b.textContent))`),false,'no separate connection controls');
 assert.equal(await ev(`window.calls.find(c=>c.command==='tool_transport_open').args.network.localPort`),14553);
 assert.equal(await ev(`window.calls.find(c=>c.command==='tool_transport_open').args.serial`),null);
 await ev(`window.px4Print('Ready before opening print page');window.px4Print('Preflight sensor warning',4);window.px4Print('Motor failure',3);`);
 await click(`document.getElementById('px4-tab-messages')`);
 await until(`document.querySelectorAll('.px4-message-row').length===3`);
 assert.equal(await ev(`document.querySelector('.px4-message-text').textContent`),'Ready before opening print page','other tabs continue receiving');
 assert.equal(await ev(`window.calls.some(c=>c.command==='tool_transport_write'&&new Uint8Array(c.args.bytes)[7]===126)`),false,'opening prints never opens NSH');
 await ev(`window.change(document.querySelector('[aria-label="PX4 打印级别"]'),'4')`);
 await until(`document.querySelectorAll('.px4-message-row').length===2`);
 await ev(`window.change(document.querySelector('[aria-label="搜索 PX4 打印"]'),'motor')`);
 await until(`document.querySelectorAll('.px4-message-row').length===1`);
 await click(`Array.from(document.querySelectorAll('.px4-message-actions button')).find(b=>b.textContent==='复制显示内容')`);
 await until(`window.copiedPrints?.includes('Motor failure')`);
 assert.equal(await ev(`window.copiedPrints.includes('Ready before')`),false,'copy follows visible filter');
 await ev(`window.change(document.querySelector('[aria-label="PX4 打印级别"]'),'all');window.change(document.querySelector('[aria-label="搜索 PX4 打印"]'),'')`);
 await click(`Array.from(document.querySelectorAll('.px4-message-actions button')).find(b=>b.textContent==='暂停显示')`);
 await ev(`window.px4Print('Received while paused')`);
 await until(`document.querySelector('.px4-message-footer').textContent.includes('已接收 4 条')`);
 assert.equal(await ev(`document.querySelectorAll('.px4-message-row').length`),3);
 await click(`Array.from(document.querySelectorAll('.px4-message-actions button')).find(b=>b.textContent==='继续显示')`);
 await until(`document.querySelectorAll('.px4-message-row').length===4`);
 await ev(`window.px4Print('X'.repeat(50),4,71,0);window.px4Print(' long message tail',4,71,1);`);
 await until(`document.querySelectorAll('.px4-message-row').length===5`);
 assert.ok(await ev(`document.querySelector('.px4-message-row:last-child').textContent.includes('X'.repeat(50)+' long message tail')`));
 for(const width of[1050,768,390]){await send('Emulation.setDeviceMetricsOverride',{width,height:780,deviceScaleFactor:1,mobile:false});await new Promise(r=>setTimeout(r,100));assert.ok(await ev(`document.querySelector('.px4-messages').scrollWidth<=document.querySelector('.px4-messages').clientWidth+1`),'print page fits '+width);}
 await send('Emulation.setDeviceMetricsOverride',{width:1360,height:900,deviceScaleFactor:1,mobile:false});
 await ev(`for(let i=0;i<80;i++)window.px4Print('Telemetry message '+i);`);
 await until(`document.querySelectorAll('.px4-message-row').length===85`);
 assert.ok(await ev(`(()=>{const el=document.querySelector('.px4-message-output');return el.scrollHeight-el.scrollTop-el.clientHeight<5;})()`),'auto-scroll follows latest');
 await ev(`document.querySelector('.px4-message-output').scrollTop=0`);
 await until(`!document.querySelector('.px4-message-filter input[type=checkbox]').checked`);
 await ev(`window.px4Print('Do not move viewport')`);
 await until(`document.querySelectorAll('.px4-message-row').length===86`);
 assert.equal(await ev(`document.querySelector('.px4-message-output').scrollTop`),0);
 await click(`document.querySelector('.px4-message-filter input[type=checkbox]')`);
 if(process.env.PX4_UI_SCREENSHOTS){const r=await send('Page.captureScreenshot',{format:'png'});await writeFile(process.env.PX4_UI_SCREENSHOTS+'-prints.png',Buffer.from(r.data,'base64'));}
 await click(`Array.from(document.querySelectorAll('.px4-message-actions button')).find(b=>b.textContent==='清空打印')`);
 await until(`document.querySelectorAll('.px4-message-row').length===0`);
 await ev(`window.px4Print('After clear')`);await until(`document.querySelectorAll('.px4-message-row').length===1`);
 await click(`document.getElementById('px4-tab-testing')`);
 await until(`!document.getElementById('px4-panel-testing').hidden&&document.querySelector('[data-block=b3]')`);
 assert.equal(await ev(`Array.from(document.querySelectorAll('.ft-toolbar button')).find(b=>b.textContent==='执行飞控测试').disabled`),true,'tests require confirmed HIL');
 assert.ok(await ev(`document.querySelector('.ft-parallel-lanes').children.length===2`),'parallel editor is integrated in the shared toolbox');
 assert.equal(await ev(`window.calls.filter(c=>c.command==='tool_transport_open').length`),1,'test editor reuses the existing connection');
 await click(`document.getElementById('px4-tab-parameters')`);
 await click(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='读取全部')`);
 await until('document.querySelectorAll(".px4-param-table tbody tr").length===2');
 assert.ok(await ev('document.querySelector(".px4-param-table").textContent.includes("-12345")'));
 await click(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='导出当前组')`);
 await until('window.exported');assert.match(await ev('window.exported'),/TEST_INT\t-12345\t6/);
 await ev(`window.change(document.querySelector('[aria-label="搜索 PX4 参数"]'),'MC_ROLL')`);
 await until('document.querySelectorAll(".px4-param-table tbody tr").length===1');
 await click(`document.querySelector('.px4-param-pick')`);
 assert.ok(await ev('document.querySelector(".px4-details").textContent.includes("0.01")'));
 await ev(`window.change(document.querySelector('[aria-label="参数新值"]'),'0.7')`);
 assert.equal(await ev(`document.querySelector('.px4-parameter-editor button[type="submit"]').disabled`),true,'matched firmware range prevents invalid writes');
 await ev(`window.change(document.querySelector('[aria-label="参数新值"]'),'0.3')`);
 assert.equal(await ev(`document.querySelector('.px4-parameter-editor button[type="submit"]').disabled`),false,'FLOAT32 rounded maximum remains valid');
 await ev(`window.change(document.querySelector('[aria-label="参数新值"]'),'0.2')`);
 await click(`document.querySelector('.px4-parameter-editor button[type="submit"]')`);
 await until(`document.querySelector('[role="status"]').textContent.includes('MC_ROLLRATE_P 已写入并回读确认')`);
 assert.equal(await ev('window.paramWrites[0].value'),Math.fround(.2));
 assert.equal(await ev(`document.querySelector('.px4-current-value strong').textContent`),'0.2');
 await click(`Array.from(document.querySelectorAll('.px4-parameter-editor button')).find(b=>b.textContent==='使用默认值')`);
 assert.equal(await ev(`document.querySelector('[aria-label="参数新值"]').value`),'0.15');
 assert.equal(await ev('window.paramWrites.length'),1,'using a default only stages the value');
 await ev(`window.change(document.querySelector('[aria-label="搜索 PX4 参数"]'),'TEST_INT')`);
 await click(`document.querySelector('.px4-param-pick')`);
 await ev(`window.change(document.querySelector('[aria-label="参数枚举值"]'),'-12346')`);
 await click(`document.querySelector('.px4-parameter-editor button[type="submit"]')`);
 await until(`document.querySelector('[role="status"]').textContent.includes('TEST_INT 已写入并回读确认')`);
 assert.ok(await ev(`document.querySelector('[role="status"]').textContent.includes('需重启飞控')`));
 assert.equal(await ev('window.paramWrites[1].value'),-12346,'integer write uses byte-wise signed representation');
 await ev(`window.change(document.querySelector('[aria-label="参数新值"]'),'-12346.5')`);
 assert.ok(await ev(`document.querySelector('.px4-parameter-editor').textContent.includes('必须为整数')`));
 assert.equal(await ev(`document.querySelector('.px4-parameter-editor button[type="submit"]').disabled`),true);
 await ev(`window.rejectParamWrites=true;window.change(document.querySelector('[aria-label="参数新值"]'),'-12347')`);
 await click(`document.querySelector('.px4-parameter-editor button[type="submit"]')`);
 await until(`document.querySelector('.px4-notice.error').textContent.includes('飞控返回 -12346')`);
 assert.equal(await ev(`document.querySelector('.px4-current-value strong').textContent`),'-12346','rejected value never replaces actual current value');
 await ev(`window.rejectParamWrites=false;window.change(document.querySelector('[aria-label="搜索 PX4 参数"]'),'MC_ROLL')`);
 await click(`document.querySelector('.px4-param-pick')`);
 await click(`document.querySelector('[aria-label="关闭错误提示"]')`);
 await ev(`window.change(document.querySelector('[aria-label="搜索 PX4 参数"]'),'')`);
 await click(`document.querySelector('.px4-new-group')`);
 await ev(`window.change(document.querySelector('[aria-label="新分组名称"]'),'Bench tuning')`);
 await click(`document.querySelector('.px4-groups form button')`);
 await until(`document.querySelector('[aria-label="参数分组方式"]').value==='custom'`);
 await ev(`document.querySelector('.px4-assign button').scrollIntoView({block:'nearest'})`);
 await click(`document.querySelector('.px4-assign button')`);
 await until('document.querySelectorAll(".px4-param-table tbody tr").length===1');
 await ev(`document.querySelector('.px4-details').scrollTop=0`);
 if(process.env.PX4_UI_SCREENSHOTS){await ev(`window.change(document.querySelector('[aria-label="参数新值"]'),'0.25')`);const r=await send('Page.captureScreenshot',{format:'png'});await writeFile(process.env.PX4_UI_SCREENSHOTS+'-parameters.png',Buffer.from(r.data,'base64'));}
 await click(`document.getElementById('px4-tab-logs')`);
 await click(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='刷新板载列表')`);
 await until('document.querySelectorAll(".px4-log-table tbody tr").length===1');
 assert.equal(await ev("document.querySelector('.px4-log-locations').textContent"),'飞控机');
 await click(`document.querySelector('.px4-log-pick')`);
 const downloadCard = `document.querySelector('.px4-download')`;
 await ev('window.holdLogFinish=true');
 await click(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='下载此日志')`);
 await until('window.releaseLogFinish');
 assert.deepEqual(await ev('window.saved'),await ev('window.logBytes'),'complete chunk coverage before finishing');
 await until(`${downloadCard}?.textContent.includes('正在保存日志')`);
 assert.doesNotMatch(await ev(`${downloadCard}.textContent`), /下载完成|预计剩余|\/s/);
 await ev('window.holdLogFinish=false;window.releaseLogFinish()');
 await until(`${downloadCard}?.textContent.includes('下载完成')`);
 const completedDownload = await ev(`${downloadCard}.textContent`);
 assert.doesNotMatch(completedDownload, /取消下载|预计剩余|\/s/);
 await ev('window.flightHeartbeat()');
 assert.equal(await ev(`${downloadCard}.textContent`), completedDownload, 'heartbeats leave the completed card unchanged');
 await until('document.querySelector(".px4-log-detail-tabs")');
 assert.deepEqual(await ev("Array.from(document.querySelectorAll('.px4-log-locations span'), label=>label.textContent)"),['飞控机','本地电脑']);
 await click(`Array.from(document.querySelectorAll('.px4-log-detail-tabs button')).find(b=>b.textContent==='参数快照')`);
 assert.ok(await ev('document.querySelector("#px4-panel-logs .px4-details").textContent.includes("TEST_INT")'));
 await ev('window.holdLogs=true');
 await click(`document.querySelector('[aria-label="选择日志 42"]')`);
 await click(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('下载所选（1）'))`);
 await until('window.job===2');
 await click(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='取消下载')`);
 await until('window.cancelled===2');
 await until(`!${downloadCard} && document.querySelector('.px4-notice[role="status"]')?.textContent.includes('操作已取消')`);
 await ev(`window.router.log_cache=true;window.router.source='udp';window.router.log_usb=true`);
 await until(`document.querySelector('[aria-label="PX4 日志下载路径"]')?.value==='relay'`);
 await until(`document.querySelector('#px4-panel-logs .px4-filter').textContent.includes('通过网口下载')`);
 assert.equal(await ev(`document.querySelector('.px4-toolbox-head .px4-log-link').textContent`),'网口下载');
 await ev('window.holdStagedLog=true');
 await click(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='下载所选（1）')`);
 await until(`document.querySelector('.px4-download').textContent.includes('接收到任务机')`);
 assert.equal(await ev(`document.querySelector('.px4-log-link').textContent`),'网口下载');
 assert.match(await ev("document.querySelector('.px4-log-locations').textContent"),/仿真机暂存/);
 await until(`window.releaseStagedLog && ${downloadCard}.textContent.includes('任务机已接收')`);
 assert.doesNotMatch(await ev(`${downloadCard}.textContent`), /下载完成|预计剩余|\/s/);
 await ev('window.holdStagedLog=false;window.releaseStagedLog()');
 await until(`document.querySelector('.px4-download').textContent.includes('下载到电脑')`);
 await until(`window.calls.filter(c=>c.command==='px4_log_finish').length===2`);
 assert.deepEqual(await ev(`window.calls.find(c=>c.command==='px4_log_relay').args.request`),{
   simulator:'127.0.0.1',sessionId:1,system:7,component:1,hardwareUid:'4d2',logId:42,time:1700000000,size:180,
 });
 assert.deepEqual(await ev('window.saved'),await ev('window.logBytes'));
 await until(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='刷新板载列表').disabled===false`);
 assert.deepEqual(await ev(`window.callMcp({name:'upper_list_logs',arguments:{}})`),{
   sessionId:1,target:{system:7,component:1},hardwareUid:'4d2',logs:[{id:42,time:1700000000,size:180}],
 });
 assert.equal(await ev(`window.calls.some(c=>c.command==='px4_log_usb_list')`),false);
 // Fall back to USB if the advertised UDP route has no live heartbeat.
 await ev(`window.flight.rebooting=true;window.latestPx4Connection.lastHeartbeat=0;window.unloadModel()`);
 await until(`document.querySelector('#px4-panel-logs .px4-filter').textContent.includes('通过 USB 下载')`);
 assert.equal(await ev(`document.querySelector('.px4-log-link').textContent`),'USB 下载');
 assert.equal(await ev(`!!document.querySelector('.px4-status.connected')`),false);
 const networkLogRequests = await ev(`window.calls.filter(c=>c.command==='tool_transport_write'&&[117,119].includes(c.args.bytes[7])).length`);
 await click(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='刷新板载列表')`);
 await until(`document.querySelector('[aria-label="选择日志 6"]')`);
 assert.equal(await ev(`!!document.querySelector('[aria-label="选择日志 42"]')`),false);
 await click(`document.querySelector('[aria-label="选择日志 6"]')`);
 await click(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='下载所选（1）')`);
 await until(`document.querySelector('.px4-download').textContent.includes('下载到电脑')`);
 assert.doesNotMatch(await ev("document.querySelector('.px4-log-locations').textContent"),/仿真机暂存/);
 await until(`window.calls.filter(c=>c.command==='px4_log_finish').length===3`);
 assert.deepEqual(await ev(`window.calls.find(c=>c.command==='px4_log_relay'&&c.args.request.usb).args.request`),{
   simulator:'127.0.0.1',sessionId:null,system:9,component:1,hardwareUid:'abcd',usb:true,logId:6,time:1700000001,size:180,
 });
 await until(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='刷新板载列表').disabled===false`);
 assert.deepEqual(await ev(`window.callMcp({name:'upper_list_logs',arguments:{}})`),{
   sessionId:null,target:{system:9,component:1},hardwareUid:'abcd',logs:[{id:6,time:1700000001,size:180}],
 });
 const usbJob = await ev(`window.holdUsbRelay=true;window.callMcp({name:'upper_download_log',arguments:{id:6,expectedSize:180,expectedTime:1700000001}})`);
 assert.equal(usbJob.hardwareUid,'abcd');
 assert.equal(usbJob.sessionId,null);
 await ev(`window.flight.rebooting=false;window.flightHeartbeat()`);
 await until(`window.releaseUsbRelay && document.querySelector('.px4-status.connected') && !document.querySelector('[aria-label="选择日志 6"]')`);
 assert.equal(await ev(`document.querySelector('.px4-log-link').textContent`),'USB 下载','the active download keeps its USB label after Ethernet recovers');
 await ev('window.releaseUsbRelay()');
 await until(`window.calls.filter(c=>c.command==='px4_log_finish').length===4`);
 assert.equal(await ev(`window.calls.filter(c=>c.command==='tool_transport_write'&&[117,119].includes(c.args.bytes[7])).length`),networkLogRequests);
 await until(`document.querySelector('#px4-panel-logs .px4-filter').textContent.includes('通过网口下载') && !document.querySelector('[aria-label="选择日志 6"]')`);
 assert.equal(await ev(`document.querySelector('.px4-log-link').textContent`),'网口下载');
 assert.match(await ev(`${downloadCard}.textContent`), /日志 #6.*下载完成/);

 const backupName='00000000000004d2-42-1700000000-180-0b40eb42ff.ulg';
 const archivedName='000000000000abcd-77-1700000001-180-9a51d138b5.ulg';
 await ev(`window.backups=[{id:77,time:1700000001,size:180,name:${JSON.stringify(archivedName)},hardwareUid:'abcd'},
   {id:42,time:1700000000,size:180,name:${JSON.stringify(backupName)},hardwareUid:'4d2'}]`);
 await click(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='刷新板载列表')`);
 await until(`document.querySelector('.px4-log-locations')?.textContent.includes('仿真机')`);
 await ev(`window.change(document.querySelector('[aria-label="PX4 日志下载路径"]'),'direct')`);
 await click(`document.querySelector('[aria-label="选择日志 42"]')`);
 assert.equal(await ev(`document.querySelector('.px4-log-link').textContent`),'从仿真机下载');
 const controllerLogRequests = `window.calls.filter(c=>c.command==='px4_log_relay'||c.command==='px4_log_usb_list'||(c.command==='tool_transport_write'&&[117,119].includes(c.args.bytes[7]))).length`;
 const requestsBeforeCopy = await ev(controllerLogRequests);
 await click(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='下载所选（1）')`);
 await until(`window.calls.filter(c=>c.command==='px4_log_finish').length===5`);
 assert.deepEqual(await ev(`window.calls.find(c=>c.command==='px4_log_copy_backup').args`),{id:6,simulator:'127.0.0.1',name:backupName});
 assert.equal(await ev(controllerLogRequests),requestsBeforeCopy,'an onboard item with a matching simulator backup skips the flight controller');

 await until(`!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='刷新板载列表').disabled`);
 const archiveJob=await ev(`window.callMcp({name:'upper_download_log',arguments:{id:42,expectedSize:180,expectedTime:1700000000}})`);
 assert.equal(archiveJob.sessionId,null);
 assert.deepEqual(archiveJob.log,{id:42,size:180,time:1700000000});
 await until(`window.calls.filter(c=>c.command==='px4_log_finish').length===6`);
 assert.equal(await ev(controllerLogRequests),requestsBeforeCopy,'MCP skips even the flight controller log list when the backup matches');

 await ev(`window.router.source='none';window.router.log_usb=false;window.flight.rebooting=true;window.latestPx4Connection.lastHeartbeat=0`);
 await until(`!document.querySelector('.px4-status.connected')`);
 await click(`Array.from(document.querySelectorAll('#px4-panel-logs .px4-groups button')).find(b=>b.textContent.startsWith('仿真机日志'))`);
 await until(`document.querySelectorAll('.px4-log-pick').length===2`);
 await click(`Array.from(document.querySelectorAll('.px4-log-pick')).find(b=>b.textContent.includes('#77'))`);
 await ev('window.holdBackupCopy=true');
 await click(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='下载此日志')`);
 await until(`window.releaseBackupCopy && document.querySelector('.px4-download').textContent.includes('从仿真机下载到电脑')`);
 await ev('window.releaseBackupCopy()');
 await until(`window.calls.filter(c=>c.command==='px4_log_finish').length===7`);
 assert.equal(await ev(`window.calls.filter(c=>c.command==='px4_log_copy_backup').at(-1).args.name`),archivedName);
 assert.equal(await ev(controllerLogRequests),requestsBeforeCopy,'simulator backups are downloadable with neither flight controller route online');
 assert.deepEqual(await ev('window.saved'),await ev('window.logBytes'));
 await until(`${downloadCard}?.textContent.includes('下载完成')`);
 await click(`Array.from(document.querySelectorAll('.px4-log-pick')).find(b=>b.textContent.includes('#77'))`);
 await ev('window.holdBackupCopy=false;window.failLogFinish=true');
 await click(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='下载此日志')`);
 await until(`document.querySelector('.px4-notice.error')?.textContent.includes('模拟日志保存失败') && !${downloadCard}`);
 await ev('window.failLogFinish=false');
 await ev(`window.flight.rebooting=false;window.flightHeartbeat()`);
 await ev(`delete window.router.source;window.router.log_usb=false`);
 await click(`document.getElementById('px4-tab-nsh')`);
 await until('window.term && window.shellInput.includes("\\n")');
 const terminalText=`Array.from({length:window.term.buffer.active.length},(_,i)=>window.term.buffer.active.getLine(i)?.translateToString(true)||'').join('\\n')`;
 await until(`(${terminalText}).includes('nsh> ')`);
 await ev(`document.querySelector('#px4-panel-nsh .xterm-helper-textarea').focus()`);
 await send('Input.insertText',{text:'ver all'});await until(`(${terminalText}).includes('nsh> ver all')`);
 await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
 await until(`(${terminalText}).includes('Result: ver all')`);
 const opens=await ev('window.calls.filter(c=>c.command==="tool_transport_open").length');
 await ev('window.unloadModel()');await new Promise(r=>setTimeout(r,150));
 assert.equal(await ev('window.calls.filter(c=>c.command==="tool_transport_open").length'),opens,'model unload and instance changes preserve the service session');
 assert.equal(await ev('window.toolClosed'),0);
 assert.ok(await ev(`(${terminalText}).includes('Result: ver all')`));
 await click(`Array.from(document.querySelectorAll('#px4-panel-nsh button')).find(b=>b.textContent==='Ctrl+C')`);
 await until('window.shellInput.includes("\\x03")');
 await ev(`new Promise(resolve=>window.term.write('',resolve))`);
 const listing=['nsh> ls','/:','  bin/','  dev/','  etc/','  fs/','  obj/','  proc/','  var/','nsh> '];
 const terminalLines=`Array.from({length:window.term.buffer.active.cursorY+1},(_,i)=>window.term.buffer.active.getLine(i).translateToString(true))`;
 for(const eol of ['\n','\r\n']){
  await ev(`new Promise(resolve=>{window.term.reset();window.shellOutput(${JSON.stringify(listing.join(eol))});window.term.write('',resolve);})`);
  assert.deepEqual(await ev(terminalLines),listing,`directory listing keeps its indentation with ${JSON.stringify(eol)}`);
  assert.equal(await ev('window.term.buffer.active.cursorX'),5,'prompt returns to the first column');
 }
 await ev(`new Promise(resolve=>{window.term.reset();window.shellOutput('nsh> test\\r');window.shellOutput('\\nold\\r\\x1b[Knew\\r');window.shellOutput('\\nnsh> ');window.term.write('',resolve);})`);
 assert.deepEqual(await ev(terminalLines),['nsh> test','new','nsh> '],'split CRLF has no extra lines and carriage return/ANSI erase still work');
 await ev(`new Promise(resolve=>{window.term.reset();window.shellOutput(${JSON.stringify(listing.join('\n'))});window.term.write('',resolve);})`);
 if(process.env.PX4_UI_SCREENSHOTS){const r=await send('Page.captureScreenshot',{format:'png'});await writeFile(process.env.PX4_UI_SCREENSHOTS+'-nsh.png',Buffer.from(r.data,'base64'));}
 for(const width of[1050,768,390]){await send('Emulation.setDeviceMetricsOverride',{width,height:780,deviceScaleFactor:1,mobile:false});await new Promise(r=>setTimeout(r,100));assert.ok(await ev('document.querySelector(".px4-toolbox").getBoundingClientRect().right<=innerWidth+1'));}
 await send('Emulation.setDeviceMetricsOverride',{width:1360,height:900,deviceScaleFactor:1,mobile:false});

 const controlButton = label => `Array.from(document.querySelectorAll('#px4-panel-control button')).find(b=>b.textContent.trim()===${JSON.stringify(label)})`;
 const controlResult = `document.querySelector('.px4-control-result').textContent`;
 const confirmControl = () => click(controlButton('确认执行'));
 await click(`document.getElementById('px4-tab-control')`);
 await until(`document.querySelector('#px4-panel-control pre').textContent.includes('mavlink start -u 14560')`);
 await ev(`window.change(document.querySelector('#px4-panel-control input'), '14600')`);
 await until(`document.querySelector('#px4-panel-control pre').textContent.includes('-u 14600 -t 192.168.3.82 -o 14600')`);
 await ev(`window.change(document.querySelector('#px4-panel-control input'), '14560')`);
 await click(controlButton('添加端口'));
 assert.match(await ev(`document.querySelector('.px4-control-confirm pre').textContent`), /mavlink start -u 14560 -t 192\.168\.3\.82 -o 14560 -r 100000/);
 assert.deepEqual(await ev('window.control.commands'), [], 'opening and previewing actions send no NSH commands');
 await confirmControl();
 await until(`(${controlResult}).includes('UDP 14560 已监听')`);
 assert.deepEqual(await ev('window.control.commands'), ['mavlink status', 'mavlink start -u 14560 -t 192.168.3.82 -o 14560 -r 100000', 'mavlink status']);
 await click(controlButton('添加端口')); await confirmControl();
 await until(`(${controlResult}).includes('保留原有实例')`);
 assert.equal(await ev(`window.control.commands.filter(c=>c.startsWith('mavlink start')).length`),1,'an existing listener is not started again');
 await ev(`window.change(document.querySelectorAll('#px4-panel-control input')[2], '14562')`);
 await click(controlButton('添加端口')); await confirmControl();
 await until(`(${controlResult}).includes('当前回传端口为 14560')`);
 assert.equal(await ev(`window.control.commands.filter(c=>c.startsWith('mavlink start')).length`),1,'a conflicting listener is left alone');
 await click(`document.querySelectorAll('.px4-control-choice')[1]`);
 await click(controlButton('重启 EKF2'));
 await ev('window.flight.armed=true;window.flightHeartbeat()');
 await until(`(${controlButton('确认执行')}).disabled`);
 assert.equal(await ev('window.control.commands.length'),5,'arming while confirming sends no estimator command');
 await click(`document.querySelector('.px4-control-confirm button')`);
 await ev('window.flight.armed=false;window.flightHeartbeat()');
 await until(`!(${controlButton('重启 EKF2')}).disabled`);
 await click(controlButton('重启 EKF2')); await confirmControl();
 await until(`(${controlResult}).includes('EKF2 已重新运行')`);
 assert.deepEqual(await ev('window.control.commands.slice(-5)'),['ekf2 status','ekf2 stop','ekf2 status','ekf2 start','ekf2 status']);
 await ev('window.control.sticky=true');
 await click(controlButton('重启 EKF2')); await confirmControl();
 await until(`(${controlResult}).includes('未确认 EKF2 已退出')`);
 assert.equal(await ev(`window.control.commands.filter(c=>c==='ekf2 start').length`),1,'EKF2 start waits for an actual stopped status');
 await click(controlButton('＋ 添加自定义动作'));
 await ev(`document.querySelector('.px4-control-form input').focus()`);
 await send('Input.insertText',{text:'我的状态检查'});
 await ev(`document.querySelector('.px4-control-form textarea').focus()`);
 await send('Input.insertText',{text:'mavlink status\nekf2 status'});
 await click(controlButton('保存动作'));
 assert.equal(await ev(`JSON.parse(localStorage.getItem('px4-flight-control-actions-v1'))[0].name`),'我的状态检查');
 await click(controlButton('执行动作')); await confirmControl();
 await until(`(${controlResult}).includes('2 条 NSH 命令已完成')`);
 assert.deepEqual(await ev('window.control.commands.slice(-2)'),['mavlink status','ekf2 status']);
 assert.equal(await ev(`window.calls.filter(c=>c.command==='tool_transport_open').length`),opens,'flight control reuses the existing PX4 transport');
 const commandsBeforePreview = await ev('window.control.commands.length');
 await click(`Array.from(document.querySelectorAll('.px4-control-choice')).find(b=>b.textContent.includes('更新飞控 IP 地址'))`);
 const ipButton = controlButton('更新飞控 IP 地址');
 const ipInput = `document.querySelector('#px4-panel-control input')`;
 const editIp = value => ev(`window.change(${ipInput}, ${JSON.stringify(value)})`);
 const updates = `window.control.commands.filter(c=>c==='netman update -i eth0').length`;
 const ipPreview = `document.querySelector('#px4-panel-control .px4-control-form pre')`;
 const confirmPreview = `document.querySelector('.px4-control-confirm pre').textContent`;
 await until(`(${ipInput})?.value === '192.168.3.10'`);
 assert.match(await ev(`(${ipPreview}).textContent`),/IPADDR=192\.168\.3\.10 >> /);
 await editIp('127.0.0.1');
 assert.ok(await ev(`(${ipButton}).disabled`), 'loopback addresses cannot be applied to eth0');
 assert.equal(await ev(`Boolean(${ipPreview})`),false,'invalid addresses have no command preview');
 await editIp('192.168.3.11');
 await until(`(${ipPreview})?.textContent.includes('IPADDR=192.168.3.11')`);
 await editIp('192.168.3.12');
 await until(`(${ipPreview})?.textContent.includes('IPADDR=192.168.3.12')`);
 assert.equal(await ev(`(${ipPreview}).previousElementSibling.textContent`),'将执行的 NSH 命令');
 const preview = await ev(`(${ipPreview}).textContent`);
 assert.match(preview,/netman show -i eth0\nifconfig eth0\necho BOOTPROTO=static/);
 assert.match(preview,/netman update -i eth0\nnetman show -i eth0\nifconfig eth0$/);
 await click(ipButton);
 assert.match(await ev(`document.querySelector('.px4-control-confirm').textContent`), /192\.168\.3\.12.*重启/);
 assert.equal(await ev(confirmPreview),preview,'the confirmation lists the same commands as the preview');
 assert.equal(await ev('window.control.commands.length'),commandsBeforePreview,'preview sends no commands');
 await ev(`window.ethernet.files.set('/fs/microsd/net.cfg', 'existing')`);
 await confirmControl();
 await until(`(${controlResult}).includes('已有待应用的 net.cfg')`);
 assert.deepEqual(await ev(`[...window.ethernet.files.entries()]`),[['/fs/microsd/net.cfg','existing']]);
 assert.equal(await ev(updates),0);
 await ev(`window.ethernet.files.clear();window.ethernet.dropUpdateReply=true`);
 await click(ipButton);
 const confirmedIpCommands = (await ev(confirmPreview)).split('\n');
 const firstIpCommand = await ev('window.control.commands.length');
 await confirmControl();
 await until(`(${controlResult}).includes('已保存并启用静态 IP 192.168.3.12')`);
 assert.deepEqual(await ev(`window.control.commands.slice(${firstIpCommand})`),confirmedIpCommands,'execution uses the confirmed commands and temporary path');
 assert.equal(await ev(updates),1,'the update command is sent once');
 assert.equal(await ev(`window.ethernet.files.size`),0,'the pending configuration is consumed');
 assert.equal(await ev(`window.calls.filter(c=>c.command==='tool_transport_open').length`),opens+1,'the toolbox reconnects on its existing forwarding route');
 await click(ipButton); await confirmControl();
 await until(`(${controlResult}).includes('已使用静态 IP 192.168.3.12')`);
 assert.equal(await ev(updates),1,'an unchanged static address does not restart the controller');
 await editIp('192.168.3.13');
 await ev('window.ethernet.dropUpdateReply=false;window.ethernet.keepOldRuntimeIp=true;window.flight.bootTime=10000;window.flightHeartbeat()');
 await click(ipButton); await confirmControl();
 await until(`(${controlResult}).includes('运行地址尚未确认')`);
 assert.equal(await ev(`document.querySelector('.px4-control-result [data-state]').dataset.state`),'unconfirmed');
 assert.equal(await ev(updates),2,'a mismatched readback does not resend the update');
 if(process.env.PX4_UI_SCREENSHOTS){const r=await send('Page.captureScreenshot',{format:'png'});await writeFile(process.env.PX4_UI_SCREENSHOTS+'-flight-control.png',Buffer.from(r.data,'base64'));}

 await click(`document.getElementById('px4-tab-forwarding')`);
 await until(`document.querySelector('.px4-router-settings').textContent.includes('当前固件仅支持 USB')`);
 await ev(`window.router.source='udp'`);
 await click(`Array.from(document.querySelectorAll('.px4-router-settings button')).find(b=>b.textContent==='刷新状态')`);
 await until(`document.querySelector('.px4-router-settings').textContent.includes('飞控来源：主实例 UDP HIL')`);
 await until(`document.querySelector('[aria-label="转发 USB 设备"]').value==="/dev/ttyACM0"`);
 const beforeSettings=await ev('window.calls.filter(c=>c.command==="tool_transport_open").length');
 if(await ev(`!!document.querySelector('[aria-label="关闭状态提示"]')`))await click(`document.querySelector('[aria-label="关闭状态提示"]')`);
 if(process.env.PX4_UI_SCREENSHOTS){const r=await send('Page.captureScreenshot',{format:'png'});await writeFile(process.env.PX4_UI_SCREENSHOTS+'-forwarding.png',Buffer.from(r.data,'base64'));}
 await ev(`window.change(document.querySelector('[aria-label="工具箱转发端口"]'),'14550')`);
 assert.ok(await ev(`document.querySelector('.px4-router-settings').textContent.includes('必须使用不同')`));
 assert.ok(await ev(`Array.from(document.querySelectorAll('.px4-router-settings button')).find(b=>b.textContent==='保存并应用').disabled`));
 await ev(`window.change(document.querySelector('[aria-label="工具箱转发端口"]'),'14554')`);
 await click(`Array.from(document.querySelectorAll('.px4-router-settings button')).find(b=>b.textContent==='保存并应用')`);
 await until('window.calls.some(c=>c.command==="tool_transport_open"&&c.args.network.localPort===14554)');
 await until(`document.querySelector('.px4-router-settings').textContent.includes('配置已保存')`);
 assert.equal(await ev('window.router.config.qgc_port'),14550);
 await ev(`window.rejectRouter=true;window.change(document.querySelector('[aria-label="转发目标电脑 IP"]'),'192.168.3.110')`);
 await click(`Array.from(document.querySelectorAll('.px4-router-settings button')).find(b=>b.textContent==='保存并应用')`);
 await until(`document.querySelector('.px4-router-settings').textContent.includes('板端转发配置已变化')`);
 assert.equal(await ev('window.router.config.host'),'192.168.3.109','failed save does not fabricate a local configuration');
 await click(`Array.from(document.querySelectorAll('.px4-router-settings button')).find(b=>b.textContent==='放弃修改')`);
 await click(`Array.from(document.querySelectorAll('.px4-router-settings button')).find(b=>b.textContent==='停止服务')`);
 await until('window.router.state==="stopped"');
 await until(`document.querySelector('.px4-connection-toggle').title.includes('仿真机 MAVLink 转发已关闭')`);
 await click(`Array.from(document.querySelectorAll('.px4-router-settings button')).find(b=>b.textContent==='启动服务')`);
 await until('window.router.state==="running"');
 await until(`document.querySelector('.px4-toolbox-head .px4-status.connected')&&!document.querySelector('.px4-connection-toggle').title.includes('仿真机 MAVLink 转发已关闭')`);
 for(const width of[768,390]){await send('Emulation.setDeviceMetricsOverride',{width,height:780,deviceScaleFactor:1,mobile:false});await new Promise(r=>setTimeout(r,100));assert.ok(await ev('document.querySelector(".px4-router-settings").scrollWidth<=document.querySelector(".px4-router-settings").clientWidth+1'));}
 await send('Emulation.setDeviceMetricsOverride',{width:1360,height:900,deviceScaleFactor:1,mobile:false});
 const modeButton=`document.querySelector('.px4-toolbox-head .px4-simulation-actions button')`;
 const enter=`Array.from(document.querySelectorAll('.px4-simulation-actions button')).find(b=>b.textContent==='进入仿真')`;
 const exit=`Array.from(document.querySelectorAll('.px4-simulation-actions button')).find(b=>b.textContent==='退出仿真')`;
 const rebootButton=`document.querySelector('.px4-toolbox-head .px4-simulation-actions [aria-label="重启飞控"]')`;
 const connectionToggle=`document.querySelector('.px4-connection-toggle')`;
 const connectionDetails=`document.getElementById('px4-title-connection-details')`;
 assert.equal(await ev(`document.querySelectorAll('.px4-toolbox-head .px4-simulation-actions button').length`),2,'one mode action and one independent reboot action in the title bar');
 assert.equal(await ev(`Boolean(document.querySelector('.px4-connectbar'))`),false);
 assert.equal(await ev(`(${modeButton}).textContent`),'进入仿真','normal heartbeat selects entry');
 // Preserve a legacy connection across a UI update: it receives heartbeats without storing the new mode field.
 const beforeLegacy=await ev('window.calls.filter(c=>c.command==="tool_transport_open"&&c.args.owner==="px4").length');
 await ev(`window.legacyConnection=window.latestPx4Connection;const legacyPacket=window.legacyConnection.transport.onPacket;window.legacyConnection.transport.onPacket=(...args)=>{legacyPacket(...args);delete window.legacyConnection.heartbeatMode;};window.flightHeartbeat();`);
 await until(`(${modeButton}).textContent==='等待飞控状态'&&(${modeButton}).disabled`);
 assert.ok(await ev(`document.getElementById('px4-simulation-hint').textContent.includes('正在读取')`));
 await until(`window.calls.filter(c=>c.command==='tool_transport_open'&&c.args.owner==='px4').length>${beforeLegacy}`);
 await until(`(${modeButton}).textContent==='进入仿真'&&!(${modeButton}).disabled`);
 assert.equal(await ev('window.latestPx4Connection===window.legacyConnection'),false,'incompatible live connections are rebuilt automatically');
 await ev('window.flight.armed=true;window.flightHeartbeat()');
 await until(`(${enter}).disabled&&!(${rebootButton}).disabled`);
 assert.ok(await ev(`(${enter}).title.includes('已解锁')`));
 await ev('window.flight.armed=false;window.flightHeartbeat()');
 await until(`!(${enter}).disabled`);
 await click(enter);
 await until(`(${modeButton}).textContent==='正在切换…'&&(${modeButton}).disabled`);
 await until(`document.querySelector('.px4-notice[role="status"]')?.textContent.includes('已进入仿真模式')`);
 assert.equal(await ev(`(${modeButton}).textContent`),'退出仿真','HIL heartbeat selects exit after reboot verification');
 assert.equal(await ev('window.rebootCommands.length'),1);
 assert.equal(await ev('window.flight.gps'),0);
 assert.equal(await ev(`JSON.parse(localStorage.getItem('px4-hitl-gps-backup-v1:4d2')).gps1Config`),201);
 assert.equal(await ev(`document.querySelector('.px4-toolbox-head .px4-simulation-mode').textContent`),'HIL');
 await ev(`document.querySelector('.px4-toolbox').style.setProperty('--pt-width','1200px')`);
 assert.ok(await ev(`(() => {
   const bar = document.querySelector('.px4-toolbox-head');
   const center = selector => { const rect = bar.querySelector(selector).getBoundingClientRect(); return rect.top + rect.height / 2; };
   return ['.px4-title-status', '.px4-simulation-actions', '.px4-window-actions'].every(selector =>
     Math.abs(center(selector) - center('.px4-title-identity')) < 1) && bar.scrollWidth <= bar.clientWidth + 1;
 })()`),'wide toolbox uses a single title bar row');
 await click(connectionToggle);
 assert.equal(await ev(`${connectionDetails}.hidden`),false);
 assert.match(await ev(`${connectionDetails}.textContent`),/常驻服务.*SYS 7 \/ COMP 1.*PX4 1\.15\.3/);
 assert.match(await ev(`${connectionDetails}.textContent`),/切换模式后自动重启飞控/);
 await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});
 await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});
 assert.ok(await ev(`${connectionDetails}.hidden && document.activeElement === ${connectionToggle}`),'Escape closes the details and returns focus');
 await ev('window.unmount()');await until('window.toolClosed>0');await ev('window.mountToolbox()');
 await until(`document.querySelector('.px4-simulation-mode')?.textContent==='HIL'`);
 await click(exit);
 await until(`document.querySelector('.px4-notice[role="status"]')?.textContent.includes('已退出仿真模式')`);
 assert.equal(await ev(`(${modeButton}).textContent`),'进入仿真','normal mode restores entry action');
 assert.equal(await ev('window.flight.gps'),201,'GPS backup survives toolbox close/reopen');
 assert.equal(await ev(`localStorage.getItem('px4-hitl-gps-backup-v1:4d2')`),null);
 assert.equal(await ev('window.rebootCommands.length'),2);
 await ev('window.failParamSave=true');await click(enter);
 await until(`document.querySelector('.px4-notice.error')?.textContent.includes('保存失败')`);
 assert.equal(await ev('window.rebootCommands.length'),2,'failed persistence never sends reboot');
 assert.ok(await ev(`!!localStorage.getItem('px4-hitl-gps-backup-v1:4d2')`));
 await ev('window.failParamSave=false');await click(enter);
 await until(`document.querySelector('.px4-notice[role="status"]')?.textContent.includes('已进入仿真模式')`);
 await click(exit);await until(`document.querySelector('.px4-notice[role="status"]')?.textContent.includes('已退出仿真模式')`);
 assert.equal(await ev('window.flight.gps'),201);
 const writesBeforeReboot=await ev('window.paramWrites.length'),rebootsBefore=await ev('window.rebootCommands.length');
 await ev('window.rebootDelay=2800');
 await click(rebootButton);
 await until(`(${rebootButton}).textContent==='正在重启…'&&(${rebootButton}).disabled&&(${modeButton}).disabled`);
 await until(`document.querySelector('.px4-notice[role="status"]')?.textContent.includes('飞控已重启并重新连接')`);
 assert.equal(await ev('window.paramWrites.length'),writesBeforeReboot,'standalone reboot does not write parameters');
 assert.equal(await ev('window.rebootCommands.length'),rebootsBefore+1);
 assert.equal(await ev(`(${modeButton}).textContent`),'进入仿真','standalone reboot retains normal mode');
 await ev('window.rebootDelay=120');
 await ev('window.rejectReboot=true;window.flight.armed=true;window.flightHeartbeat()');
 await until(`(${modeButton}).disabled&&!(${rebootButton}).disabled`);
 await click(rebootButton);
 await until(`document.querySelector('.px4-notice.error')?.textContent.includes('拒绝重启')`);
 assert.equal(await ev('window.rebootCommands.length'),rebootsBefore+2,'the armed reboot request is sent once');
 assert.equal(await ev(`(${rebootButton}).disabled`),false,'rejected reboot releases the operation lock');
 assert.equal(await ev('window.paramWrites.length'),writesBeforeReboot);
 await ev('window.rejectReboot=false;window.flight.armed=false;window.flightHeartbeat()');
 await until(`!(${modeButton}).disabled`);
 for (const width of [1000,390]) {
  await send('Emulation.setDeviceMetricsOverride',{width,height:780,deviceScaleFactor:1,mobile:false});
  assert.ok(await ev(`(() => {
    const bar = document.querySelector('.px4-toolbox-head');
    const identity = bar.querySelector('.px4-title-identity').getBoundingClientRect();
    const connection = bar.querySelector('.px4-title-connection').getBoundingClientRect();
    return connection.top >= identity.bottom && bar.scrollWidth <= bar.clientWidth + 1;
  })()`),'the connection row stays inside the title bar at '+width);
  assert.equal(await ev(`Boolean(${modeButton}.getClientRects().length)`),width===1000,'compact title bar uses the details popup for actions');
  await click(connectionToggle);
  assert.ok(await ev(`!${connectionDetails}.hidden && ${modeButton}.getClientRects().length > 0`),'details and flight controller controls are accessible');
  await click(`document.querySelector('.px4-title-identity h2')`);
  assert.equal(await ev(`${connectionDetails}.hidden`),true,'clicking elsewhere dismisses the details');
 }
 await send('Emulation.setDeviceMetricsOverride',{width:1360,height:900,deviceScaleFactor:1,mobile:false});
 if(process.env.PX4_UI_SCREENSHOTS){const r=await send('Page.captureScreenshot',{format:'png'});await writeFile(process.env.PX4_UI_SCREENSHOTS+'-simulation.png',Buffer.from(r.data,'base64'));}
 assert.deepEqual(ui.errors,[],'no unhandled browser errors');
 await ev('window.unmount()');await until('window.toolClosed>0');
 await ev('window.mountOriginal("usb")');
 await until('document.querySelector(".nsh-prompt input")');
 await ev(`window.change(document.querySelector('.nsh-prompt input'),'ver all');document.querySelector('.nsh-prompt input').focus()`);
 await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
 await until('window.calls.some(c=>c.command==="nsh_execute"&&c.args.command==="ver all")');
 await until('document.querySelector(".nsh-terminal pre").textContent.includes("legacy result")');
 await ev('window.mountOriginal("network")');
 await until('window.rawChannel && document.querySelector(".nsh-console .xterm-helper-textarea")');
 await until(`(${terminalText}).includes('nsh> ')`);
 assert.ok(await ev('window.calls.some(c=>c.command==="tool_transport_open"&&c.args.owner==="nsh"&&c.args.network.mode==="tcpClient")'));
 assert.equal(await ev('window.rawInput || ""'),'','opening the console sends no blank command');
 assert.deepEqual(await ev(terminalLines),['nsh> ']);
 await ev('document.querySelector(".nsh-console .xterm-helper-textarea").focus()');
 await send('Input.insertText',{text:'uname -a'});
 await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
 await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
 await until('window.rawInput === "uname -a\\r\\n"');
 await until('('+terminalText+').includes("simulator result")');
 assert.deepEqual(await ev(terminalLines),['nsh> uname -a','simulator result','nsh> ']);
 await ev('window.unmount()');
 await ev('window.mountReadOnlyEditor()');
 await until(`document.querySelector('[aria-label="参数新值"]')`);
 assert.equal(await ev(`document.querySelector('[aria-label="参数新值"]').disabled`),true,'firmware read-only parameter cannot be edited');
 assert.equal(await ev(`document.querySelector('.px4-parameter-editor button[type="submit"]').disabled`),true);
 await ev('window.unmount()');
 await ev('window.mountToolbox()');
 await until('document.querySelector(".px4-panel-resize-handle")');
 assert.ok(await ev(`document.querySelector('.px4-control-actions').textContent.includes('我的状态检查')`),'custom action survives a new toolbox instance');
 const bounds=()=>ev(`document.querySelector('.px4-toolbox').getBoundingClientRect().toJSON()`);
 const drag=async(selector,dx,dy)=>{
  const {x,y}=await ev(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
  await ev('new Promise(requestAnimationFrame)');
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+dx,y:y+dy,button:'left',buttons:1});
  await ev('new Promise(requestAnimationFrame)');
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:x+dx,y:y+dy,button:'left',clickCount:1});
 };
 const initial=await bounds();
 assert.equal(initial.width,680,'toolbox starts at half of the 1360px main viewport');
 assert.equal(initial.height,864,'default height still fits the viewport with the original margins');
 await drag('.px4-toolbox-head h2',100,0);
 const moved=await bounds();
 assert.equal(moved.x,initial.x+100);
 assert.equal(moved.width,initial.width);
 await drag('.px4-panel-resize-handle',65,-100);
 const resized=await bounds();
 assert.equal(resized.x,moved.x);
 assert.equal(resized.width,moved.width+65);
 assert.equal(resized.height,moved.height-100);
 await drag('.px4-toolbox-head h2',-150,60);
 const movedAgain=await bounds();
 assert.equal(movedAgain.x,resized.x-150);
 assert.equal(movedAgain.y,resized.y+60);
 assert.deepEqual(ui.errors,[]);
 await ev('window.unmount()');
 console.log('PASS: automatic forwarding, parameters/logs/NSH, verified MAVLink and EKF2 actions with armed refusal and saved custom actions, offline simulator backup and backup-first downloads, Ethernet log priority and USB fallback for the UI and MCP, passive PX4 prints with filters/pause/copy/clear/chunks/auto-scroll, heartbeat-driven mode action plus independent reboot, progress and mutual exclusion, standalone reboot/rejection without parameter writes, legacy recovery, HITL switching, GPS restoration, armed refusal, responsive layouts and teardown.');
}finally{await ui.close();}
