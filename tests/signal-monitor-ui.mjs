// Real React Flow observation UI with deterministic sampled frames. No board I/O.
import assert from 'node:assert/strict';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
const base = process.argv[2] || 'http://127.0.0.1:5186';
const html = new URL('../client/.signal-monitor-test.html', import.meta.url), module = new URL('../client/.signal-monitor-test.tsx', import.meta.url);
await writeFile(html, '<html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/.signal-monitor-test.tsx"></script></body></html>');
await writeFile(module, `
import React from 'react'; import {createRoot} from 'react-dom/client';
import ModuleExpressionCanvas from './src/components/expression/ModuleExpressionCanvas';
import {buildSignalGraph} from './src/utils/signalGraph';
import ScopeWindow from './src/components/monitor/ScopeWindow';
import ExpressionEditor from './src/components/expression/ExpressionEditor';
import Canvas from './src/components/Canvas';
import {ReactFlowProvider} from '@xyflow/react';
import {useFlowStore} from './src/store/flowStore';
import {useSignalMonitorStore as store,monitorRecord} from './src/store/signalMonitorStore';
import {setLanguage} from './src/i18n';
import './src/App.css'; import './src/components/monitor/monitor.css';
const channels=[{name:'Monitor test',items:[
 {type:'pure_gain',name:'test/gain',componentProps:{input:{value:'test/input'},gain:{value:'2'}},output:'test/gain'},
 {type:'fcs_function',name:'test/result',output:'test/result',expression:{kind:'sum',children:[{kind:'property',name:'test/gain'},{kind:'sin',child:{kind:'property',name:'test/input'}}]}}
]}];
const originalGraph=buildSignalGraph(channels); const farLayout=Object.fromEntries(originalGraph.nodes.map(node=>[node.id,{x:node.position.x+4500,y:node.position.y-3200}]));
// All wires are now visible during routing, so explicitly observe the result
// signal used by the telemetry assertions rather than choosing the first path.
window.__wireId=originalGraph.edges.find(edge=>edge.data?.signal==='test/result').id;
window.__store=store; window.__record=monitorRecord; window.__changes=0; window.__channels=JSON.stringify(channels);
window.__setLanguage=setLanguage;
function Harness(){const [view,setView]=React.useState('module');const [baseline,setBaseline]=React.useState(channels);window.__setBaseline=setBaseline;window.__initialChannels=channels;window.__view=setView;window.__flow=useFlowStore;
return <>{view==='module'?<ModuleExpressionCanvas mode="signal" embedded modelId="monitor-test" title="通用信号监视" channels={channels} baselineChannels={baseline} initialLayout={farLayout} onBack={()=>{}} onChannelsChange={()=>window.__changes++}/>:view==='expr'?<ExpressionEditor expression={channels[0].items[1].expression} baselineExpression={baseline?.[0].items[1].expression || null} monitorOwner="test/formula" onBack={()=>{}} onChange={()=>window.__changes++}/>:<ReactFlowProvider><div style={{height:'100vh',display:'flex'}}><Canvas dragType={null} onDragStart={()=>{}}/></div></ReactFlowProvider>}<ScopeWindow/></>;}
createRoot(document.getElementById('root')).render(<Harness/>);
window.__feed=(t, generation=1, instance='01')=>{const p=store.getState().project;const keys=[...new Set([...Object.values(p.labels).flatMap(x=>x.bindings),...p.scopes.flatMap(x=>x.channels)].map(x=>x.key))];store.setState({revisions:{'01':123,'02':456}});store.getState().ingest({instance_id:instance,model:'test',tree_generation:generation,timestamp:t,state:'running',monitor:{version:1,revision:instance==='01'?123:456,samples:Object.fromEntries(keys.map((key,i)=>[key,[Math.sin(t*2+i),t,false]]))}});};
`);
const profile = await mkdtemp(path.join(tmpdir(), 'signal-monitor-ui-'));
const chrome = spawn('/usr/bin/google-chrome-stable', ['--headless=new','--no-sandbox','--disable-gpu','--no-first-run','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'], {stdio:['ignore','ignore','pipe']});
let ws;
try {
  const endpoint = await new Promise((resolve,reject)=>{let stderr='';const timeout=setTimeout(()=>reject(new Error('Chrome timeout')),15000);chrome.stderr.on('data',data=>{stderr+=data;const m=stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);if(m){clearTimeout(timeout);resolve(m[1]);}});});
  const page = (await fetch(`http://${new URL(endpoint).host}/json/list`).then(r=>r.json())).find(p=>p.type==='page');
  ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(resolve=>ws.addEventListener('open',resolve,{once:true}));
  let id=0; const pending=new Map();
  ws.addEventListener('message',event=>{const m=JSON.parse(event.data),p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(new Error(JSON.stringify(m.error))):p.resolve(m.result);}});
  const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject});ws.send(JSON.stringify({id:n,method,params}));});
  const evaluate=async expression=>{const result=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  const until=async expression=>{for(let i=0;i<150;i++){if(await evaluate(expression))return;await new Promise(r=>setTimeout(r,100));}throw new Error(`Timeout: ${expression}; ${await evaluate('JSON.stringify(window.__store?.getState().project)')}; ${await evaluate('document.body.innerText')}`);};
  const drag=async(selector,dx,dy,button='left')=>{const point=await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`),buttons=button==='middle'?4:1;
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
    await send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button,buttons,clickCount:1});
    for(let step=1;step<=5;step++){
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x+dx*step/5,y:point.y+dy*step/5,button,buttons});
      await evaluate('new Promise(resolve=>requestAnimationFrame(resolve))');
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-testid=scope-node]')).visibility`),'visible','scope stays painted during pointer movement');
    }
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x+dx,y:point.y+dy,button,buttons:0,clickCount:1});
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(resolve,100))))');
  };
  await send('Emulation.setDeviceMetricsOverride',{width:1500,height:1000,deviceScaleFactor:1,mobile:false});
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', {source: "localStorage.setItem('jsbsim-language', 'zh-CN');"});
  await send('Page.navigate',{url:`${base}/.signal-monitor-test.html`});
  const checkPalette = async ({ zh, en, payload, item, zhLabel, enLabel }) => {
    const snapshot = (heading, scope) => evaluate(`(() => {
      const palette = document.querySelector('.expr-palette');
      return [...palette.querySelectorAll('.expr-palette-item')].map(button => {
        const dataTransfer = new DataTransfer();
        button.dispatchEvent(new DragEvent('dragstart', {bubbles:true, dataTransfer}));
        return {
          heading: palette.querySelector('.expr-palette-title').textContent,
          scope: palette.querySelector('.monitor-palette-button').textContent,
          type: dataTransfer.getData(${JSON.stringify(payload)}),
          label: button.querySelector('.expr-palette-name')?.textContent ?? button.textContent.trim(),
          title: button.title,
          ariaLabel: button.getAttribute('aria-label'),
        };
      });
    })()`).then(entries => {
      assert.ok(entries.length > 20);
      assert.ok(entries.every(entry => entry.heading === heading && entry.scope === scope && entry.type));
      return entries;
    });
    await until(`document.querySelector('.expr-palette-title')?.textContent === ${JSON.stringify(zh)}`);
    const chinese = await snapshot(zh, '示波器');
    assert.equal(chinese.find(entry => entry.type === item).label, zhLabel);
    for (const {label, title, ariaLabel} of chinese) {
      assert.match(label, /\p{Script=Han}/u);
      assert.doesNotMatch([label, title, ariaLabel].join(' '), /[a-z]/i);
      if (ariaLabel) assert.equal(ariaLabel, label);
    }
    await evaluate('window.__setLanguage("en-US")');
    await until(`document.querySelector('.expr-palette-title')?.textContent === ${JSON.stringify(en)}`);
    const english = await snapshot(en, 'Scope');
    assert.equal(english.find(entry => entry.type === item).label, enLabel);
    assert.deepEqual(english.map(entry => entry.type), chinese.map(entry => entry.type));
    for (const {label, title, ariaLabel} of english) {
      assert.doesNotMatch([label, title, ariaLabel].join(' '), /\p{Script=Han}|_/u);
      if (ariaLabel) assert.equal(ariaLabel, label);
    }
    await evaluate('window.__setLanguage("zh-CN")');
    await until(`document.querySelector('.expr-palette-title')?.textContent === ${JSON.stringify(zh)}`);
  };
  const checkSidebar = async (kind) => {
    const toggle = 'document.querySelector(".palette-frame-toggle")';
    const sidebar = `${toggle}.closest('.expr-palette')`;
    const content = `document.getElementById(${toggle}.getAttribute('aria-controls'))`;
    const width = selector => evaluate(`${selector}.offsetWidth`);
    const canvas = 'document.querySelector(".expr-canvas-wrapper")';
    const openWidth = await width(sidebar);
    const canvasWidth = await width(canvas);
    assert.equal(await evaluate(`${toggle}.getAttribute('aria-label')`), '折叠左侧栏');
    await evaluate(`${toggle}.focus(); ${toggle}.click()`);
    await until(`${toggle}.getAttribute('aria-expanded') === 'false'`);
    assert.equal(await width(sidebar), 30);
    assert.ok(Math.abs((await width(canvas)) - canvasWidth - (openWidth - 30)) <= 1, 'the canvas takes the freed width');
    assert.equal(await evaluate(`${content}.hidden && document.activeElement === ${toggle}`), true);
    assert.equal(await evaluate(`localStorage.getItem('jsbsim-${kind}-palette-collapsed')`), 'true');
    await evaluate('window.__setLanguage("en-US")');
    await until(`${toggle}.getAttribute('aria-label') === 'Expand Left Sidebar'`);
    await evaluate(`${toggle}.click(); window.__setLanguage('zh-CN')`);
    await until(`${toggle}.getAttribute('aria-expanded') === 'true'`);
    assert.equal(await width(sidebar), openWidth);
    assert.equal(await width(canvas), canvasWidth);
    assert.equal(await evaluate(`${content}.hidden`), false);
  };
  await checkPalette({ zh:'组件', en:'Components', payload:'application/signal-component', item:'pure_gain', zhLabel:'增益', enLabel:'Gain' });
  const groups = () => evaluate(`[...document.querySelectorAll('.palette-frame-body details')].map(details => ({
    name:details.querySelector('summary').textContent,
    open:details.open,
    size:details.querySelectorAll('button').length,
  }))`);
  const chineseGroups = await groups();
  assert.deepEqual(chineseGroups.map(group => group.name), ['控制与增益','函数与逻辑','基础运算','滤波器','执行与运动','传感器与导航']);
  assert.deepEqual(chineseGroups.map(group => group.size), [6, 3, 7, 4, 4, 6]);
  assert.ok(chineseGroups.every(group => group.open));
  const firstGroup = 'document.querySelector(".signal-palette details")';
  await evaluate(`${firstGroup}.querySelector('summary').click()`);
  await until(`!${firstGroup}.open`);
  await evaluate('window.__setLanguage("en-US")');
  await until(`${firstGroup}.querySelector('summary').textContent === 'Control & Gain'`);
  assert.deepEqual((await groups()).map(group => group.name), ['Control & Gain','Functions & Logic','Arithmetic','Filters','Actuation & Motion','Sensors & Navigation']);
  assert.equal((await groups())[0].open, false, 'switching language retains collapsed groups');
  await evaluate('window.__setLanguage("zh-CN")');
  await until(`${firstGroup}.querySelector('summary').textContent === '控制与增益'`);
  await checkSidebar('signal');
  assert.equal((await groups())[0].open, false, 'closing the sidebar retains collapsed groups');
  await evaluate(`${firstGroup}.querySelector('summary').click()`);
  await until(`${firstGroup}.open`);
  await until('document.querySelectorAll(".react-flow__edge").length >= 3');
  assert.equal(await evaluate(`document.querySelectorAll('.diagram-block.pending-sync').length`),0,'confirmed blocks start clean');
  await evaluate(`document.querySelector('.react-flow__node[data-id="c-0-0"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
  await until(`Boolean(document.querySelector('.comp-prop-panel [data-parameter="gain"] input'))`);
  const setGain=async value=>{
    await evaluate(`(()=>{const input=document.querySelector('.comp-prop-panel [data-parameter="gain"] input');input.focus();input.select();})()`);
    await send('Input.insertText',{text:String(value)});
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  };
  await setGain(3);
  await until(`document.querySelector('.react-flow__node[data-id="c-0-0"] .diagram-block').classList.contains('pending-sync')`);
  assert.equal(await evaluate(`document.querySelectorAll('.diagram-block.pending-sync').length`),1,'editing the gain marks only that block');
  await setGain(2);
  await until(`document.querySelectorAll('.diagram-block.pending-sync').length===0`);
  await evaluate('window.__changes=0');

  await evaluate(`window.__setBaseline(structuredClone(window.__initialChannels).map(ch=>({...ch,items:ch.items.map((item,index)=>index===0?{...item,componentProps:{...item.componentProps,gain:{value:'3'}}}:item)})))`);
  await until(`document.querySelectorAll('.diagram-block.pending-sync').length===1`);
  assert.equal(await evaluate(`document.querySelector('.react-flow__node[data-id="c-0-0"] .diagram-block').classList.contains('pending-sync')`),true,'only the modified gain is red');
  await evaluate(`window.__setBaseline(window.__initialChannels)`);
  await until(`document.querySelectorAll('.diagram-block.pending-sync').length===0`);
  await evaluate(`window.__setBaseline(null)`);
  await until(`document.querySelectorAll('.diagram-block.pending-sync').length===2`);
  await evaluate(`window.__setBaseline(window.__initialChannels)`);
  await until(`document.querySelectorAll('.diagram-block.pending-sync').length===0`);

  await evaluate(`window.__view('expr')`);
  await until('document.querySelectorAll(".react-flow__node-functionBlock").length>=3');
  assert.equal(await evaluate(`document.querySelectorAll('.diagram-block.pending-sync').length`),0,'confirmed expression blocks start clean');
  await evaluate(`window.__setBaseline(structuredClone(window.__initialChannels).map(ch=>({...ch,items:ch.items.map((item,index)=>index===1?{...item,expression:{...item.expression,children:[{kind:'property',name:'test/other'},item.expression.children[1]]}}:item)})))`);
  await until(`document.querySelectorAll('.diagram-block.pending-sync').length===1`);
  await evaluate(`window.__setBaseline(window.__initialChannels)`);
  await until(`document.querySelectorAll('.diagram-block.pending-sync').length===0`);
  await evaluate(`window.__view('module')`);
  await until('document.querySelectorAll(".react-flow__edge").length >= 3');
  await evaluate(`window.__wireEvent=(type,offset=0)=>{
    const paths=[...document.querySelectorAll('.react-flow__edge path.bp-add-hit, .react-flow__edge-interaction')]
      .filter(p=>!p.closest('.react-flow__edge').classList.contains('react-flow__edge-monitorBranch'));
    const path=paths.find(p=>p.closest('.react-flow__edge').dataset.id===window.__wireId)||paths[0];
    window.__wireId=path.closest('.react-flow__edge').dataset.id;
    const length=path.getTotalLength(), matrix=path.getScreenCTM();
    const at=d=>{const p=path.getPointAtLength(d);return new DOMPoint(p.x,p.y).matrixTransform(matrix)};
    // Offset from a straight run. At a short elbow the nearest point to an
    // offset click can legitimately be on the neighbouring segment.
    const radius=Math.min(length/6,12/Math.hypot(matrix.a,matrix.b));
    const middle=[.5,.25,.75,.125,.875].map(f=>length*f).find(d=>{
      const a=at(d-radius),b=at(d+radius);
      return Math.hypot(b.x-a.x,b.y-a.y)>=radius*2*Math.hypot(matrix.a,matrix.b)-.02;
    })??length/2;
    const screen=at(middle),a=at(middle-radius),b=at(middle+radius);
    const dx=b.x-a.x,dy=b.y-a.y,n=Math.hypot(dx,dy)||1;
    window.__wirePoint={x:screen.x,y:screen.y};
    path.dispatchEvent(new MouseEvent(type,{bubbles:true,clientX:Math.round(screen.x-dy/n*offset),clientY:Math.round(screen.y+dx/n*offset)}));
  }`);
  await evaluate(`window.__tapDistance=()=>{const edge=[...document.querySelectorAll('.react-flow__edge')].find(e=>e.dataset.id===window.__wireId),path=edge?.querySelector('path.react-flow__edge-path, path.bp-add-hit'),tap=document.querySelector('[data-testid=monitor-tap]');if(!path||!tap)return Infinity;const r=tap.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,m=path.getScreenCTM(),length=path.getTotalLength(),steps=Math.max(1,Math.min(20000,Math.ceil(length*Math.hypot(m.a,m.b)*2)));let best=Infinity;for(let i=0;i<=steps;i++){const p=path.getPointAtLength(length*i/steps),s=new DOMPoint(p.x,p.y).matrixTransform(m);best=Math.min(best,Math.hypot(x-s.x,y-s.y));}return best;}`);
  await evaluate(`window.__wireEvent('dblclick')`);
  await until('document.querySelectorAll("[data-testid=signal-value-label]").length===1');
  await evaluate(`document.querySelector('.monitor-palette-button').click()`);
  await until('document.querySelectorAll("[data-testid=scope-node]").length===1');
  const scopeVisible = `(() => {const node=document.querySelector('[data-testid=scope-node]'), canvas=document.querySelector('.react-flow');if(!node||!canvas)return false;const n=node.getBoundingClientRect(),c=canvas.getBoundingClientRect(),style=getComputedStyle(node);return style.visibility==='visible'&&style.display!=='none'&&n.width>=100&&n.height>=40&&n.left>=c.left&&n.top>=c.top&&n.right<=c.right&&n.bottom<=c.bottom;})()`;
  await until(scopeVisible);
  assert.equal(await evaluate(scopeVisible), true, 'new scope must be visible in a diagram far from the origin');
  const originalScopePosition=await evaluate('window.__store.getState().project.scopes[0].position');
  await drag('.monitor-scope-title',24,12);
  assert.equal(await evaluate(scopeVisible),true,'scope stays visible after a small drag');
  assert.notDeepEqual(await evaluate('window.__store.getState().project.scopes[0].position'),originalScopePosition,'scope drag updates its saved position');
  assert.equal(await evaluate('window.__changes'),0,'dragging an observer does not rewrite model channels');
  await drag('.react-flow__pane',20,12,'middle');
  assert.equal(await evaluate(scopeVisible),true,'scope stays visible after panning');
  await evaluate(`(()=>{const canvas=document.querySelector('.expr-canvas-wrapper'),r=canvas.getBoundingClientRect(),dataTransfer=new DataTransfer();dataTransfer.setData('application/signal-component','scope');canvas.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer,clientX:r.right-2,clientY:r.bottom-2}));})()`);
  await until('document.querySelectorAll("[data-testid=scope-node]").length===2');
  assert.equal(await evaluate(`(()=>{const [a,b]=[...document.querySelectorAll('[data-testid=scope-node]')].map(n=>n.getBoundingClientRect()), c=document.querySelector('.react-flow').getBoundingClientRect();return b.left>=c.left&&b.top>=c.top&&b.right<=c.right&&b.bottom<=c.bottom&&(a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top);})()`),true,'successive scopes must be visible without overlapping');
  await evaluate(`[...document.querySelectorAll('[title="删除示波器"]')].at(-1).click()`);
  await until('document.querySelectorAll("[data-testid=scope-node]").length===1');
  await evaluate(`document.querySelector('.monitor-scope button[aria-label="接入信号"]').click()`);
  await until('Boolean(window.__store.getState().armedScope)');
  await evaluate(`window.__wireEvent('click',5)`);
  await until('window.__store.getState().project.scopes[0].channels.length===1');
  await until('Boolean(document.querySelector("[data-testid=monitor-tap]"))');
  assert.equal(await evaluate(`(()=>{const r=document.querySelector('[data-testid=monitor-tap]').getBoundingClientRect();return Math.hypot(r.x+r.width/2-window.__wirePoint.x,r.y+r.height/2-window.__wirePoint.y)<1;})()`),true,'a click near the wire projects the tap onto its centerline');
  await evaluate(`(()=>{const edge=[...document.querySelectorAll('.react-flow__edge')].find(e=>e.dataset.id===window.__wireId),path=edge.querySelector('path.react-flow__edge-path'),length=path.getTotalLength(),mid=length*.25,p=path.getPointAtLength(mid),a=path.getPointAtLength(Math.max(0,mid-2)),b=path.getPointAtLength(Math.min(length,mid+2)),dx=b.x-a.x,dy=b.y-a.y,n=Math.hypot(dx,dy)||1,scope=window.__store.getState().project.scopes[0];window.__legacyTarget=new DOMPoint(p.x,p.y).matrixTransform(path.getScreenCTM());window.__store.getState().patchScope(scope.id,{channels:scope.channels.map(c=>({...c,tap:{x:p.x-dy/n*8,y:p.y+dx/n*8}}))});})()`);
  const legacyTap=await evaluate('JSON.stringify(window.__store.getState().project.scopes[0].channels[0].tap)');
  await until(`(()=>{const r=document.querySelector('[data-testid=monitor-tap]').getBoundingClientRect();return Math.hypot(r.x+r.width/2-window.__legacyTarget.x,r.y+r.height/2-window.__legacyTarget.y)<1;})()`);
  assert.equal(await evaluate('JSON.stringify(window.__store.getState().project.scopes[0].channels[0].tap)'),legacyTap,'aligning a saved tap does not rewrite the project');
  // A viewport transition may temporarily leave SVG screen matrices and React Flow state out of sync.
  await evaluate(`new Promise(resolve=>{const edge=[...document.querySelectorAll('.react-flow__edge')].find(e=>e.dataset.id===window.__wireId),path=edge.querySelector('path.react-flow__edge-path'),original=path.getScreenCTM.bind(path),scope=window.__store.getState().project.scopes[0];path.getScreenCTM=()=>{const m=original();return new DOMMatrix([m.a,m.b,m.c,m.d,m.e+180,m.f+130]);};window.__store.getState().patchScope(scope.id,{channels:scope.channels.map(c=>({...c,tap:{...c.tap,x:c.tap.x+.1}}))});requestAnimationFrame(()=>requestAnimationFrame(()=>{path.getScreenCTM=original;resolve();}));})`);
  assert.ok(await evaluate('window.__tapDistance()')<1,'tap remains on the wire when viewport and SVG screen transforms are out of sync');
  await evaluate(`(()=>{const scope=window.__store.getState().project.scopes[0],tap=JSON.parse(${JSON.stringify(legacyTap)});window.__store.getState().patchScope(scope.id,{channels:scope.channels.map(c=>({...c,tap}))});})()`);
  await until('window.__tapDistance()<1');
  await evaluate(`window.__store.getState().ingest({instance_id:'01',model:'test',state:'running',timestamp:0,tree_generation:1,tree_total:794,properties:{'/01/jsbsim/test[0]/result[0]':0}})`);
  await until('document.querySelector("[data-testid=signal-number]").textContent==="0"');
  assert.equal(await evaluate(`document.querySelector('.monitor-scope-value strong').textContent`),'0','scope displays real legacy telemetry even without the new monitor protocol');
  assert.equal(await evaluate(`document.querySelector('[data-testid=signal-value-label]').textContent`),'0','normal source status does not obscure the number');
  await evaluate(`window.__store.getState().ingest({instance_id:'01',model:'test',state:'running',timestamp:.05,tree_generation:1,tree_total:794,properties:{'/01/jsbsim/test[0]/result[0]':.375}})`);
  await until('document.querySelector("[data-testid=signal-number]").textContent==="0.375"');
  assert.equal(await evaluate(`document.querySelector('.monitor-scope-value strong').textContent`),'0.375','changing telemetry updates both wire and scope values');
  assert.equal(await evaluate(`document.querySelector('[data-testid=signal-number]').dataset.sampleTime`),'0.05','display retains the real sample timestamp');
  const valuesScreenshot=await send('Page.captureScreenshot',{format:'png'});await writeFile('/tmp/jsbsim-signal-monitor-values.png',Buffer.from(valuesScreenshot.data,'base64'));
  await evaluate(`for(let i=0;i<=100;i++)window.__feed(i*.05)`);
  await until('document.querySelector("[data-testid=signal-value-label]").textContent.includes("-0.5440211")');
  assert.equal(await evaluate('window.__changes'),0,'observation does not rewrite model channels');
  await evaluate(`window.__store.getState().patchScope(window.__store.getState().project.scopes[0].id,{position:{x:-10000,y:-10000}})`);
  await until(`!${scopeVisible}`);
  await until('Boolean(document.querySelector("[data-testid=monitor-tap]"))');
  const tap=await evaluate(`(()=>{const r=document.querySelector('[data-testid=monitor-tap]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...tap});
  await send('Input.dispatchMouseEvent',{type:'mousePressed',...tap,button:'left',buttons:1,clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',...tap,button:'left',buttons:0,clickCount:1});
  await until('Boolean(document.querySelector("[data-testid=scope-window]"))');
  assert.ok(await evaluate(`parseFloat(getComputedStyle(document.querySelector('.monitor-scope')).width) <= 150`),'closed scope uses a compact footprint');
  await evaluate(`document.querySelector('.monitor-window-tools input[type=checkbox]').click()`);
  const originalPath=await evaluate(`document.querySelector('[data-testid=scope-waveform]').getAttribute('d')`);
  assert.equal(await evaluate(`document.querySelector('[aria-label="CH1 显示单位"]').disabled`),true,'unknown source units require an explicit choice');
  await evaluate(`(()=>{const input=document.querySelector('[aria-label="CH1 原单位"]');input.value='ft';input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await until(`document.querySelector('[aria-label="CH1 显示单位"]').disabled === false`);
  await evaluate(`(()=>{const input=document.querySelector('[aria-label="CH1 显示单位"]');input.value='m';input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const expectedConverted=`${Number((Math.sin(10)*.3048).toPrecision(7))} m`;
  await until(`document.querySelector('[data-testid=scope-channel-value-1]').textContent === ${JSON.stringify(expectedConverted)}`);
  assert.equal(await evaluate(`document.querySelector('.monitor-scope-value strong').textContent`),expectedConverted,'scope block uses the selected display unit');
  assert.notEqual(await evaluate(`document.querySelector('[data-testid=scope-waveform]').getAttribute('d')`),originalPath,'waveform values use the selected unit');
  assert.equal(await evaluate(`document.querySelector('[data-testid=signal-number]').textContent`),'-0.5440211','wire retains the original value');
  assert.equal(await evaluate(`window.__store.getState().samples['01:'+window.__store.getState().project.scopes[0].channels[0].key].value`),Math.sin(10),'conversion never changes sampled data');
  await evaluate(`(()=>{const svg=document.querySelector('.monitor-chart'),r=svg.getBoundingClientRect();svg.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:r.left+(75+800*2/30)/900*r.width,clientY:r.top+r.height/2}));})()`);
  const cursorConverted=`${Number((Math.sin(4)*.3048).toPrecision(7))} m`;
  await until(`document.querySelector('[data-testid=scope-channel-value-1]').textContent === ${JSON.stringify(cursorConverted)}`);
  await evaluate(`document.querySelector('.monitor-chart').dispatchEvent(new MouseEvent('mouseout',{bubbles:true,relatedTarget:document.body}))`);
  const timeWindow = `document.querySelector('[aria-label="示波器时间窗口（秒）"]')`;
  await until(`${timeWindow}.value === '30'`);
  assert.equal(await evaluate(`document.querySelector('.monitor-chart').dataset.startTime`),'0','initial time window begins at simulation time zero');
  assert.equal(await evaluate(`document.querySelector('.monitor-chart').dataset.endTime`),'30');
  const setWindow = async seconds => {
    await evaluate(`(()=>{const input=${timeWindow};input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(String(seconds))});input.dispatchEvent(new Event('input',{bubbles:true}));input.blur();})()`);
  };
  await setWindow(12.5);
  await until(`${timeWindow}.value === '12.5'`);
  assert.equal(await evaluate('window.__store.getState().project.scopes[0].windowSeconds'),12.5,'custom time window is retained in the scope configuration');
  await setWindow(0);
  await until(`Boolean(document.querySelector('[role=alert]'))`);
  assert.equal(await evaluate('window.__store.getState().project.scopes[0].windowSeconds'),12.5,'invalid time windows cannot replace the last valid setting');
  await setWindow(30);
  await until(`${timeWindow}.value === '30'`);
  assert.equal(await evaluate(scopeVisible),true,'clicking a wire tap recovers an offscreen scope');
  assert.equal(await evaluate('window.__store.getState().project.scopes[0].channels.length'),1,'recovering a scope retains its channels');
  assert.ok((await evaluate(`document.querySelector('[data-testid=scope-waveform]').getAttribute('d')`)).length>100);
  const screenshot=await send('Page.captureScreenshot',{format:'png'});await writeFile('/tmp/jsbsim-signal-monitor-waveform.png',Buffer.from(screenshot.data,'base64'));
  await setWindow(45);
  await until(`${timeWindow}.value === '45'`);
  await evaluate(`document.querySelector('[aria-label="关闭示波器"]').click()`);
  await until('!document.querySelector("[data-testid=scope-window]")');
  const visibleScreenshot=await send('Page.captureScreenshot',{format:'png'});await writeFile('/tmp/jsbsim-signal-monitor-scope-visible.png',Buffer.from(visibleScreenshot.data,'base64'));
  await evaluate(`for(let i=101;i<=2800;i++)window.__feed(i*.05)`);
  assert.equal(await evaluate(`window.__record('01',window.__store.getState().project.scopes[0].channels[0].key).firstTime`),0,'recording continues from simulation start while the window is closed');
  await evaluate(`document.querySelector('[data-testid=monitor-tap]').focus()`);
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await until('Boolean(document.querySelector("[data-testid=scope-window]"))');
  assert.equal(await evaluate(`${timeWindow}.value`),'45','custom time window survives closing and reopening');
  await setWindow(30);
  await until(`document.querySelector('.monitor-chart').dataset.startTime === '110'`);
  await evaluate(`[...document.querySelectorAll('.monitor-window button')].find(b=>b.textContent==='回到起点').click()`);
  await until(`document.querySelector('.monitor-chart').dataset.startTime === '0'`);
  assert.ok((await evaluate(`document.querySelector('[data-testid=scope-waveform]').getAttribute('d')`)).includes('M75.00,'),'old samples remain visible after passing the former 120-second limit');
  const historyScreenshot=await send('Page.captureScreenshot',{format:'png'});await writeFile('/tmp/jsbsim-signal-monitor-history.png',Buffer.from(historyScreenshot.data,'base64'));
  await evaluate(`[...document.querySelectorAll('.monitor-window button')].find(b=>b.textContent==='冻结显示').click()`);
  await evaluate(`window.__feed(0,2)`);
  await until(`document.querySelector('.monitor-chart').dataset.startTime === '0' && document.querySelector('.monitor-chart').dataset.endTime === '30'`);
  await until(`![...document.querySelectorAll('.monitor-window button')].some(b=>b.textContent==='恢复实时')`);
  assert.equal(await evaluate(`window.__record('01',window.__store.getState().project.scopes[0].channels[0].key).length`),1,'restarting starts a fresh recording and releases the old frozen view');
  await evaluate(`document.querySelector('[aria-label="关闭示波器"]').click()`);
  await until('!document.querySelector("[data-testid=scope-window]")');
  await evaluate(`document.querySelector('.monitor-scope button[aria-label="查看波形"]').click()`);
  await until('Boolean(document.querySelector("[data-testid=scope-window]"))');
  await evaluate(`document.querySelector('[aria-label="关闭示波器"]').click();window.__wireEvent('dblclick')`);
  await until('document.querySelectorAll("[data-testid=signal-value-label]").length===0');
  assert.equal(await evaluate('window.__store.getState().project.scopes[0].channels.length'),1,'hiding wire value retains scope channel');
  const saved=await evaluate('JSON.stringify(window.__store.getState().project)');
  await evaluate(`window.__store.getState().load(${saved})`);
  assert.equal(await evaluate('window.__store.getState().project.scopes.length'),1,'project round trip retains scope');
  assert.equal(await evaluate('window.__store.getState().project.scopes[0].channels[0].displayUnit'),'m','scope unit choices persist with the project');
  assert.equal(await evaluate('window.__changes'),0);
  const boundScopePosition=await evaluate('window.__store.getState().project.scopes[0].position');
  const sourceNode=await evaluate(`(()=>{const edge=[...document.querySelectorAll('.react-flow__edge')].find(e=>e.dataset.id===window.__wireId);return edge.getAttribute('aria-label').match(/^Edge from (.+) to /)[1];})()`);
  const beforePath=await evaluate(`document.querySelector('[data-id="'+window.__wireId+'"] path.react-flow__edge-path').getAttribute('d')`);
  await drag(`.react-flow__node[data-id="${sourceNode}"]`,18,-32);
  await until(`document.querySelector('[data-id="'+window.__wireId+'"] path.react-flow__edge-path').getAttribute('d') !== ${JSON.stringify(beforePath)}`);
  await until('window.__tapDistance()<1');
  assert.equal(await evaluate('JSON.stringify(window.__store.getState().project.scopes[0].channels[0].tap)'),legacyTap,'moving the model keeps the saved monitoring anchor intact');
  assert.equal(await evaluate(scopeVisible),true,'scope stays visible while moving a model component');
  assert.deepEqual(await evaluate('window.__store.getState().project.scopes[0].position'),boundScopePosition,'model movement does not move the scope');
  await evaluate(`window.__view('expr')`);
  await checkPalette({ zh:'运算块', en:'Expression Blocks', payload:'application/expression-block', item:'sin', zhLabel:'正弦', enLabel:'Sine' });
  const expressionGroups = await groups();
  assert.deepEqual(expressionGroups.map(group => group.name), ['输入与查表','算术运算','三角函数','数学函数','比较与逻辑']);
  assert.deepEqual(expressionGroups.map(group => group.size), [4, 10, 9, 8, 11]);
  assert.ok(expressionGroups.every(group => group.open));
  assert.equal(await evaluate(`Boolean(document.querySelector('.expression-palette .palette-frame-header .monitor-palette-button'))`), true);
  const trigGroup = 'document.querySelectorAll(".expression-palette details")[2]';
  await evaluate(`${trigGroup}.querySelector('summary').click()`);
  await until(`!${trigGroup}.open`);
  await checkSidebar('expression');
  assert.equal(await evaluate(`${trigGroup}.open`), false, 'closing the expression sidebar retains collapsed groups');
  await evaluate(`${trigGroup}.querySelector('summary').click()`);
  await until('document.querySelectorAll(".react-flow__node-functionBlock").length>=3');
  await evaluate(`window.__wireEvent('dblclick')`);
  await until('document.querySelectorAll("[data-testid=signal-value-label]").length===1');
  await evaluate(`document.querySelector('.monitor-palette-button').click()`);
  await until('document.querySelectorAll("[data-testid=scope-node]").length===1');
  await until(scopeVisible);
  assert.equal(await evaluate(scopeVisible),true,'formula scope is visible');
  await drag('.monitor-scope-title',24,12);
  assert.equal(await evaluate(scopeVisible),true,'formula scope remains visible after dragging');
  await evaluate(`window.__wireEvent('click',5)`);
  await until('window.__tapDistance()<1');
  assert.match(await evaluate('window.__store.getState().project.scopes.at(-1).channels[0].key'),/^_monitor\/value\/n[0-9a-f]{16}$/);
  await evaluate(`window.__view('module')`);
  await until(scopeVisible);
  await drag('.monitor-scope-title',24,12);
  assert.equal(await evaluate(scopeVisible),true,'restored scope stays visible after reopening and dragging');
  await evaluate(`window.__flow.getState().loadProject({nodes:[{id:'wing',type:'aircraftComponent',position:{x:100,y:100},data:{componentType:'wing',label:'机翼',params:{}}},{id:'body',type:'aircraftComponent',position:{x:450,y:100},data:{componentType:'fuselage',label:'机身',params:{}}}],edges:[{id:'main-edge',source:'wing',sourceHandle:'metrics',target:'body',targetHandle:'metrics',type:'smoothstep'}],aircraft:{name:'test'}});window.__view('main')`);
  await until('Boolean(document.querySelector(".react-flow__edge path.bp-add-hit"))');
  await evaluate(`window.__wireEvent('dblclick')`);
  await until('document.querySelectorAll("[data-testid=signal-value-label]").length===1');
  await evaluate(`(()=>{const canvas=document.querySelector('.canvas-wrapper .react-flow'),r=canvas.getBoundingClientRect(),dataTransfer=new DataTransfer();dataTransfer.setData('application/x-jsbsim-component','scope');canvas.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer,clientX:r.right-2,clientY:r.bottom-2}));})()`);
  await until('document.querySelectorAll("[data-testid=scope-node]").length===1');
  await until(scopeVisible);
  assert.equal(await evaluate(scopeVisible),true,'a scope dropped at the main canvas edge must fit in view');
  await drag('.monitor-scope-title',-24,-12);
  assert.equal(await evaluate(scopeVisible),true,'main scope remains visible after dragging');
  assert.equal(await evaluate('window.__flow.getState().nodes.length'),2,'scope drop does not create model components');
  await evaluate(`window.__wireEvent('click',5)`);
  await until('window.__tapDistance()<1');
  assert.equal(await evaluate('window.__store.getState().project.scopes[0].channels.length'),3);
  console.log('PASS: collapsible sidebars, bilingual groups and drag payloads, time window, recording and history, scope placement and dragging, module/formula/main values, and project restore');
} finally {ws?.close();chrome.kill('SIGTERM');await rm(html,{force:true});await rm(module,{force:true});await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
