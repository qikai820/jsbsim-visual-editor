import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const source = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import Px4Toolbox from './src/components/Px4Toolbox';
import {encode, Parser, view} from './src/px4/protocol';
import {Terminal} from '@xterm/xterm';
const originalOpen = Terminal.prototype.open;
Terminal.prototype.open = function (...args) { window.terminal = this; return originalOpen.apply(this, args); };
const config = {device:'/dev/ttyACM0', baud:921600, host:'192.168.3.109', qgc_port:14550, toolbox_port:14553};
const devices = new Map([[14681,'01'],[14682,'02']]);
const live = new Map(), encoder = new TextEncoder();
window.opens=[]; window.writes=[]; window.unscopedLogs=[];
let nextSession=0, sequence=0;
const packet = (link, id, payload) => link.channel.onmessage({kind:'data',sessionId:link.session,
  direction:'rx',timeMs:Date.now(),elapsedUs:1,peer:'127.0.0.1:'+link.peer,datagram:true,
  bytes:Array.from(encode(id,payload,sequence++,7,1))});
const heartbeat = link => packet(link,0,Uint8Array.of(0,0,0,0,2,12,32,3,3));
setInterval(()=>{ for(const link of live.values()) if(link.instance) heartbeat(link); },200);
window.native = async (command,args) => {
  if(command==='px4_router_read') return {simulator:'127.0.0.1', state:'running', source:'usb', fleet_ports:true,
    log_usb:true, log_cache:true, config, active_config:config, routes:[]};
  if(command==='tool_transport_open') {
    const port=args.network.localPort, session=++nextSession;
    const link={channel:args.onEvent, session, instance:devices.get(port), peer:40100+session};
    live.set(session,link);
    window.opens.push(port);
    if(link.instance) heartbeat(link);
    return {sessionId:session,path:'simulator UDP'};
  }
  if(command==='tool_transport_close') { live.delete(args.sessionId); return; }
  if(command==='tool_transport_pin_peer') return;
  if(command.startsWith('px4_log_usb') || command==='px4_log_relay') { window.unscopedLogs.push(command); throw Error('Unscoped log request'); }
  if(command!=='tool_transport_write') return undefined;
  const link=live.get(args.sessionId);
  if(!link?.instance) throw Error('Request without a matching flight controller');
  const frame=new Parser().push(Uint8Array.from(args.bytes))[0];
  if(!frame) throw Error('Invalid outbound frame');
  window.writes.push({instance:link.instance,id:frame.id});
  if(frame.id===21) {
    const value=new Uint8Array(25), fields=view(value);
    fields.setInt32(0,Number(link.instance),true); fields.setUint16(4,1,true);
    value.set(encoder.encode('PARAM_'+link.instance),8); value[24]=6;
    packet(link,22,value);
  }
  if(frame.id===117) {
    const entry=new Uint8Array(14), fields=view(entry);
    fields.setUint32(4,4096,true); fields.setUint16(8,Number(link.instance)*11,true);
    fields.setUint16(10,1,true); fields.setUint16(12,Number(link.instance)*11,true);
    packet(link,118,entry);
  }
  if(frame.id===126 && frame.payload[7]) {
    const response=new Uint8Array(81), text=encoder.encode('FC '+link.instance+'\\r\\nnsh> ');
    response[6]=10; response[7]=1; response[8]=text.length; response.set(text,9);
    packet(link,126,response);
  }
  return args.bytes.length;
};
createRoot(document.getElementById('root')).render(<Px4Toolbox onClose={()=>{}} defaultInstance="01" instanceIds={['01','02','03']}/>);
`;
const setup = `
localStorage.setItem('jsbsim-language','zh-CN');
window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(command,args)=>window.native(command,args)};
`;
const ui = await uiBrowser(source, { setup, port: 5236 });
const { ev, click, until } = ui;
const instanceSelect = `document.querySelector('select[aria-label="PX4 工具箱实例"]')`;
const byId = id => `document.getElementById('${id}')`;
const action = (id, name) => `Array.from(${byId(id)}?.querySelectorAll('button') ?? []).find(button=>button.textContent==='${name}')`;
const readParams = action('px4-panel-parameters', '读取全部');
const readLogs = action('px4-panel-logs', '刷新板载列表');
const terminalText = `Array.from({length:window.terminal?.buffer.active.length??0},(_,i)=>window.terminal.buffer.active.getLine(i)?.translateToString(true)).join(' ')`;
const choose = (id) => ev(`${instanceSelect}.value='${id}'; ${instanceSelect}.dispatchEvent(new Event('change',{bubbles:true}));`);
try {
  await until(`${readParams} && !${readParams}.disabled`);
  assert.equal(await ev(`${instanceSelect}.value`), '01');
  await click(readParams);
  await until(`${byId('px4-panel-parameters')}.textContent.includes('PARAM_01') && !${instanceSelect}.disabled`);
  await click(byId('px4-tab-logs'));
  await click(readLogs);
  await until(`${byId('px4-panel-logs')}.querySelector('tbody')?.textContent.includes('11') && !${instanceSelect}.disabled`);
  await click(byId('px4-tab-nsh'));
  await until(`(${terminalText}).includes('FC 01')`);

  await choose('02');
  await until(`(${terminalText}).includes('FC 02')`);
  assert.doesNotMatch(await ev(terminalText), /FC 01/);
  await click(byId('px4-tab-parameters'));
  assert.ok(!(await ev(`${byId('px4-panel-parameters')}.textContent.includes('PARAM_01')`)));
  await click(readParams);
  await until(`${byId('px4-panel-parameters')}.textContent.includes('PARAM_02') && !${instanceSelect}.disabled`);
  await click(byId('px4-tab-logs'));
  assert.equal(await ev(`${byId('px4-panel-logs')}.querySelector('tbody')?.textContent.trim() || ''`), '');
  await click(readLogs);
  await until(`${byId('px4-panel-logs')}.querySelector('tbody')?.textContent.includes('22') && !${instanceSelect}.disabled`);
  assert.deepEqual(await ev('window.opens'), [14681,14682]);
  assert.deepEqual(await ev('window.unscopedLogs'), []);
  for (const command of [21,117,126]) {
    const owners = await ev(`Array.from(new Set(window.writes.filter(item=>item.id===${command}).map(item=>item.instance)))`);
    assert.deepEqual(owners, ['01','02']);
  }

  await choose('03');
  await until('window.opens.includes(14683)');
  assert.equal(await ev(`${readLogs}.disabled`), true);
  assert.equal(await ev(`${byId('px4-panel-logs')}.querySelector('tbody')?.textContent.trim() || ''`), '');
  assert.deepEqual(ui.errors, []);
  console.log('PASS: parameter, onboard log and NSH requests follow the selected instance even with identical MAVLink IDs');
} finally {
  await ui.close();
}
