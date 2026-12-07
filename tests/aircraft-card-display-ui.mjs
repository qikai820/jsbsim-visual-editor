// Real side-pin geometry, pointer connections, density changes and legacy gear wiring.
import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const source = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {ReactFlowProvider} from '@xyflow/react';
import Canvas from './src/components/Canvas';
import {useFlowStore} from './src/store/flowStore';
import './src/App.css';
import './src/components/monitor/monitor.css';

const node = (id,componentType,x,y,params) => ({
  id, type:'aircraftComponent', position:{x,y}, data:{label:id,componentType,params}
});
const nodes = [
  node('gear','landing_gear',40,50,{}), node('body','fuselage',360,50,{emptywt:{value:0,unit:'LBS'},cg:{x:41,y:0,z:36.5,unit:'IN'}}),
  node('hil','output',360,300,{type:'HIL_GPS',transport:'UDP'}), node('wing','wing',40,220,{})
];
const edges = [{id:'ground-force',source:'gear',sourceHandle:'gear',target:'body',targetHandle:'structure',type:'bendable'}];
useFlowStore.setState({nodes,edges});
window.model=useFlowStore;
createRoot(document.getElementById('root')).render(<ReactFlowProvider>
  <div style={{display:'flex',height:'100vh'}}><Canvas dragType={null} onDragStart={()=>{}} /></div>
</ReactFlowProvider>);`;
const ui = await uiBrowser(source, { port: 5253, setup: `localStorage.setItem('jsbsim-language', 'zh-CN');` });
const modelShape = () => ui.ev('window.model.getState().nodes.map(n=>[n.position,n.data])');
const selectMode = async mode => ui.ev(`[...document.querySelectorAll('.canvas-node-density button')].find(b=>b.textContent===${JSON.stringify(mode)}).click()`);

async function checkSidePins(mode) {
  const result = await ui.ev(`(() => {
    const body = document.querySelector('[data-id="body"] .aircraft-card');
    const box = body.getBoundingClientRect(), zoom = box.width / body.offsetWidth;
    const pins = [...body.querySelectorAll('.target')].map(pin => {
      const r = pin.getBoundingClientRect();
      return {name:pin.title, clearance:(box.left-r.right)/zoom, y:(r.top+r.height/2-box.top)/zoom};
    });
    const gear = document.querySelector('[data-id="gear"] .aircraft-card');
    const output = gear.querySelector('.source').getBoundingClientRect();
    const heading = body.querySelector('.aircraft-card-heading').getBoundingClientRect();
    const details = body.querySelector('.aircraft-card-details').getBoundingClientRect();
    return {pins, height:body.offsetHeight, outputClearance:(output.left-gear.getBoundingClientRect().right)/zoom,
      besideMetrics:heading.left > box.left && heading.top > box.top && heading.bottom <= details.top && details.bottom < box.bottom,
      pinRailSpansContent:pins[0].y < (heading.top-box.top)/zoom && pins.at(-1).y > (details.bottom-box.top)/zoom};
  })()`);
  assert.deepEqual(result.pins.map(p => p.name), ['几何','质量','气动','地面力']);
  assert.ok(result.pins.every(p => p.clearance >= 5) && result.outputClearance >= 5, 'Pin tips extend past the card');
  const levels = result.pins.map(p => p.y);
  const pitch = levels[1] - levels[0];
  assert.ok(levels[0] <= 16 && result.height - levels.at(-1) <= 16, 'Pins start and end close to the corners');
  assert.ok(pitch >= 12 && levels.every((y,i) => Math.abs(y-levels[0]-i*pitch) < 1), 'Distinct, evenly spaced pins');
  if (mode === '标准') assert.ok(result.besideMetrics && result.pinRailSpansContent, 'Pin rail spans the left side of the heading and metric');
}

async function dragConnection() {
  const center = selector => ui.ev(`(() => {
    const h=document.querySelector(${JSON.stringify(selector)}), r=h.getBoundingClientRect();
    const x=r.x+r.width/2, y=r.y+r.height/2;
    return {x,y,hit:h.contains(document.elementFromPoint(x,y))};
  })()`);
  const start = await center('[data-id="wing"] .source'), end = await center('[data-id="body"] .target[data-handleid="metrics"]');
  assert.ok(start.hit, 'The wing output can start a connection');
  await ui.send('Input.dispatchMouseEvent', {type:'mousePressed', x:start.x, y:start.y, button:'left', buttons:1, clickCount:1});
  for (const t of [0.3, 0.7, 1]) {
    await ui.send('Input.dispatchMouseEvent', {type:'mouseMoved', x:start.x+(end.x-start.x)*t, y:start.y+(end.y-start.y)*t, buttons:1});
  }
  await ui.send('Input.dispatchMouseEvent', {type:'mouseReleased', x:end.x, y:end.y, button:'left', buttons:0, clickCount:1});
  await ui.until('window.model.getState().edges.some(e=>e.source==="wing" && e.target==="body" && e.sourceHandle==="metrics" && e.targetHandle==="metrics")');
  await ui.until('document.querySelectorAll(".react-flow__edge-path").length===2');
}

try {
  await ui.until('document.querySelector(".react-flow__edge-path")');
  const before = await modelShape();
  for (const mode of ['紧凑','原样','标准']) {
    await selectMode(mode);
    await ui.until(`(() => {
      const path=document.querySelector('.react-flow__edge-path');
      const handle=document.querySelector('[data-id="body"] .target[data-handleid="structure"]');
      if(!path || !handle) return false;
      const end=path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM());
      const r=handle.getBoundingClientRect();
      return Math.hypot(end.x-r.left,end.y-r.top-r.height/2)<1.5;
    })()`);
    assert.deepEqual(await modelShape(), before);
    if (mode !== '原样') await checkSidePins(mode);
  }
  assert.equal(await ui.ev('document.querySelector("[data-id=body] .aircraft-card-metrics").textContent'), '空重0lb');
  await ui.click('document.querySelector("[data-id=body] .aircraft-card-heading")');
  await ui.until('document.querySelector(".aircraft-selection-details")?.textContent.includes("41 / 0 / 36.5 in")');
  assert.match(await ui.ev('document.querySelector(".aircraft-selection-details").textContent'), /1 条直接连接.*输入 几何、质量、气动、地面力/);
  await ui.click('document.querySelector(".aircraft-canvas-selection button")');
  await ui.until('!document.querySelector(".aircraft-canvas-selection") && !document.querySelector("[data-id=body].selected")');
  assert.equal(await ui.ev('window.model.getState().edges[0].sourceHandle'),'gear');
  await dragConnection();
  const idleColors = await ui.ev(`[...document.querySelectorAll('.react-flow__edge-path')].map(el=>getComputedStyle(el).stroke)`);
  assert.ok(idleColors.includes('rgb(89, 110, 56)') && idleColors.includes('rgb(36, 94, 149)'),
    'Ground and airframe connections have different colors before selection');
  await ui.click('document.querySelector("[data-id=wing] .aircraft-card-heading")');
  await ui.until('document.querySelector(".aircraft-selection-details")?.textContent.includes("1 条直接连接")');
  const edgeStyles = await ui.ev(`[...document.querySelectorAll('.react-flow__edge-path')].map(el=>[el.getAttribute('id'),getComputedStyle(el).stroke,getComputedStyle(el).opacity])`);
  assert.ok(edgeStyles.some(([id, , opacity]) => id === 'ground-force' && Number(opacity) < .6));
  assert.ok(edgeStyles.some(([, stroke, opacity]) => stroke === 'rgb(36, 94, 149)' && Number(opacity) === 1));
  const bends = await ui.ev(`[...document.querySelectorAll('.react-flow__edge-path')].map(path=>{
    const length=path.getTotalLength();
    for(let i=1;i<length-5;i++){const a=path.getPointAtLength(i),b=path.getPointAtLength(i+5);
      if(Math.abs(a.x-b.x)<.02 && Math.abs(a.y-b.y)>4.9)return a.x;}
    return null;
  })`);
  assert.ok(bends.every(x=>x!==null) && Math.abs(bends[0]-bends[1])>5,'Wires approaching the fuselage use distinct vertical lanes');
  assert.ok(await ui.ev('window.model.getState().edges.every(e=>!e.data?.aircraftLane && !e.data?.aircraftRoute)'));
  await ui.click('document.querySelector(".aircraft-canvas-selection button")');
  for (const level of [.75, 1]) {
    const preset = `[...document.querySelectorAll('.aircraft-zoom-presets button')].find(b=>b.textContent==='${level * 100}%')`;
    await ui.click(preset);
    await ui.until(`Math.abs(new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport')).transform).a-${level})<.001 && ${preset}.getAttribute('aria-pressed')==='true'`);
    assert.equal(await ui.ev('document.querySelector(".aircraft-flow-pane").hasAttribute("data-reduced")'), level === .75);
  }
  await ui.ev('window.model.getState().updateNodeParams("hil",{type:"VIZTRA_UDP_JSON"});');
  await ui.until('document.querySelector(\'[data-id="hil"] .target[data-handleid="viztra"]\')');
  assert.equal(await ui.ev('document.querySelectorAll(\'[data-id="hil"] .target[data-handleid="gps"]\').length'),0);
  await selectMode('部件总览');
  await ui.until('document.querySelector(".component-gallery[open]")');
  const shapes = new Set();
  const colors = new Set();
  for (const [index, count] of [5, 3, 3, 8, 5, 34, 42, 5].entries()) {
    await ui.ev(`(()=>{const select=document.querySelector('dialog select'); select.selectedIndex=${index}; select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await ui.until(`document.querySelectorAll('dialog summary, dialog .gallery-operator').length===${count}`);
    if (index >= 5) continue;
    const outlines = await ui.ev(`[...document.querySelectorAll('dialog .aircraft-card')].map(c=>[getComputedStyle(c).getPropertyValue('--component-color').trim(),c.querySelector('.aircraft-outline-body').getAttribute('d')])`);
    assert.equal(outlines.length, count);
    assert.equal(new Set(outlines.map(([color]) => color)).size, 1);
    for (const [color, shape] of outlines) { colors.add(color); shapes.add(shape); }
  }
  assert.equal(colors.size, 5);
  assert.ok(shapes.size >= 15, 'Silhouettes distinguish components within the five families');
  await ui.click('document.querySelector("dialog header button")');
  await ui.ev(`(()=>{const pane=document.querySelector('.aircraft-flow-pane .react-flow'),rect=pane.getBoundingClientRect();
    const dataTransfer=new DataTransfer(); dataTransfer.setData('application/x-jsbsim-component','scope');
    pane.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer,clientX:rect.left+100,clientY:rect.bottom-100}));})()`);
  await ui.until(`(()=>{const scope=document.querySelector('.monitor-scope-outline'), el=scope?.querySelector('.monitor-scope-heading');
    if(!el || !scope.querySelector('.aircraft-outline-body'))return false;
    const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})()`);
  await ui.click('document.querySelector(".monitor-scope-outline .monitor-scope-heading")');
  await ui.until('document.querySelector(".aircraft-selection-details")?.textContent.includes("信号通道 0")');
  await ui.click('document.querySelector(".aircraft-canvas-selection button")');
  await ui.until('!document.querySelector(".monitor-scope-outline.selected")');
  await selectMode('紧凑');
  await ui.send('Page.reload');
  await ui.until('document.querySelectorAll(".aircraft-card-compact").length===4');
  assert.deepEqual(ui.errors, []);
  console.log('PASS: 24 outlined components, five families, gallery and variants, zoom presets, selected wires and units, side-pin geometry, pointer wiring, density persistence and legacy gear wiring');
} finally {
  await ui.close();
}
