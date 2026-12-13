import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const app = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './src/App';
import { useFlowStore } from './src/store/flowStore';

const target = location.hostname === 'localhost';
localStorage.setItem('jsbsim-multi-model-slots-v1', JSON.stringify(target ? {'01':'target','02':'target'} : {'01':'source'}));
const mainPath = 'aircraft/' + (target ? 'target/target' : 'source/source') + '.xml';
const component = (id, componentType, x, y, params = {}) => ({ id, type: 'aircraftComponent',
  position: {x,y}, data: {componentType, label:id, params} });
const logic = [{name:'control', items:[
  {type:'constant', name:'fcs/source', componentProps:{constant:{value:'47',attrs:{}}}},
  ...target ? [] : [{type:'pure_gain', name:'fcs/result', componentProps:{input:{value:'fcs/source',attrs:{}}, gain:{value:'3',attrs:{}}}}],
]}];
const layout = target ? {'c-0-0':{x:100,y:100},'sink-fcs/source':{x:330,y:100}} : {
  'c-0-0':{x:100,y:100}, 'c-0-1':{x:385,y:170}, 'sink-fcs/result':{x:810,y:265},
  __bendpoints:{'e-c-0-0-c-0-1-0':[{x:250,y:140},{x:310,y:140}]},
};
useFlowStore.setState({aircraft:{name:target?'Target':'Source',version:'2.0',release:'PRODUCTION'},
  xmlFiles:[{id:'main:'+mainPath, category:'main', path:mainPath, originalXml:'',currentXml:'',dirty:false}],
  nodes:[...target ? [] : [
    component('gear','landing_gear',50,90,{name:'original-gear', source:{category:'main',path:mainPath}}),
    component('body','fuselage',350,180,{name:'original-body'}),
    component('outside','wing',720,400),
  ], component('logic','system',720,35,{name:'Control',channels:JSON.stringify(logic),layout:JSON.stringify(layout)})],
  edges:target ? [] : [
    {id:'internal', source:'gear', sourceHandle:'gear', target:'body',targetHandle:'structure',type:'smoothstep',data:{bendpoints:[{x:300,y:150}]}},
    {id:'external', source:'outside', sourceHandle:'metrics',target:'body',targetHandle:'metrics',type:'smoothstep'},
  ],
});
window.store = useFlowStore;
createRoot(document.getElementById('root')).render(<App/>);
`;

const port = 5264;
const ui = await uiBrowser(app, { port, width: 1430, setup: `localStorage.setItem('jsbsim-language','zh-CN');` });
const sourceHost = 'http://127.0.0.1:' + port;
const targetHost = 'http://localhost:' + port;
const delta = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const shortcut = async (key, shift = false) => {
  const event = { key, code: `Key${key.toUpperCase()}`, modifiers: shift ? 10 : 2,
    windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
  await ui.send('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
  await ui.send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
};
async function boxSelect(ids, paneSelector) {
  const box = await ui.ev(`(() => {
    const nodes = ${JSON.stringify(ids)}.map(id => document.querySelector('[data-id="'+id+'"]').getBoundingClientRect());
    const pane = document.querySelector(${JSON.stringify(paneSelector)}).getBoundingClientRect();
    return { x0:Math.max(pane.left+1, Math.min(...nodes.map(n=>n.left))-12), y0:Math.max(pane.top+1, Math.min(...nodes.map(n=>n.top))-12),
      x1:Math.min(pane.right-1, Math.max(...nodes.map(n=>n.right))+12), y1:Math.min(pane.bottom-1, Math.max(...nodes.map(n=>n.bottom))+12) };
  })()`);
  await ui.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x1, y: box.y1, button: 'left', buttons: 1, clickCount: 1 });
  await ui.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x0, y: box.y0, buttons: 1 });
  await ui.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x0, y: box.y0, button: 'left', buttons: 0, clickCount: 1 });
  await ui.until(`${JSON.stringify(ids)}.every(id => document.querySelector('[data-id="'+id+'"].selected'))`);
}
const openModule = async () => {
  await ui.ev(`store.getState().setFocusedNodeId('logic')`);
  await ui.until(`document.querySelector('.expr-canvas-wrapper [data-id="c-0-0"]')?.getBoundingClientRect().width > 50 && !document.body.innerText.includes('加载画布…')`);
};
const navigate = async host => {
  const path = await ui.ev('location.pathname');
  await ui.send('Page.navigate', { url: host + path });
  await ui.until(`window.store && location.origin === ${JSON.stringify(host)} && document.querySelector('.aircraft-flow-pane [data-id="logic"]')`);
};
const clipboardWith = async needle => {
  for (let attempt = 0; attempt < 60; attempt++) {
    const text = await ui.ev('navigator.clipboard.readText()');
    if (text.includes(needle)) return text;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`Clipboard did not receive ${needle}`);
};
const contextAction = async (selector, label, background = false) => {
  const point = await ui.ev(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    const rect = element.getBoundingClientRect();
    const candidates = [[.5, .5], [.25, .25], [.75, .25], [.25, .75], [.75, .75]];
    return candidates.map(([rx, ry]) => ({ x: rect.left + rx * rect.width, y: rect.top + ry * rect.height }))
      .find(({ x, y }) => {
        const hit = document.elementFromPoint(x, y);
        return ${background} ? hit === element : element.contains(hit);
      });
  })()`);
  assert.ok(point, `Right-click target is visible: ${selector}`);
  await ui.send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'right', buttons: 2, clickCount: 1 });
  await ui.send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'right', buttons: 0, clickCount: 1 });
  const action = `[...document.querySelectorAll('.node-context-menu [role="menuitem"]')].find(item => item.textContent === ${JSON.stringify(label)})`;
  await ui.until(action);
  await ui.click(action);
};

try {
  for (const origin of [sourceHost, targetHost]) {
    await ui.send('Browser.grantPermissions', { origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  }
  await ui.until(`document.querySelector('[data-id="gear"]')?.getBoundingClientRect().width > 100`);
  await boxSelect(['gear', 'body'], '.aircraft-flow-pane');
  await shortcut('c');
  const source = JSON.parse(await clipboardWith('original-gear'));
  assert.deepEqual(source.nodes.map(node => node.id), ['gear', 'body']);
  assert.deepEqual(source.edges.map(edge => edge.id), ['internal']);
  await ui.ev(`navigator.clipboard.writeText('')`);
  await contextAction('.react-flow__nodesselection-rect', '复制');
  assert.deepEqual(JSON.parse(await clipboardWith('original-gear')), source);

  await navigate(targetHost);
  await ui.click(`document.querySelector('[data-menu-trigger="instance"]')`);
  await ui.click(`[...document.querySelectorAll('.editor-instance-dropdown [role="menuitem"]')].find(item => item.querySelector('strong')?.textContent === '02')`);
  await ui.until(`document.querySelector('[data-menu-trigger="instance"]').ariaLabel.includes('02')`);
  await contextAction('.aircraft-flow-pane .react-flow__pane', '粘贴', true);
  await ui.until('store.getState().nodes.length === 3');
  const pasted = await ui.ev(`({nodes:store.getState().nodes.filter(n=>n.selected),edges:store.getState().edges})`);
  const [gear, body] = pasted.nodes;
  assert.notEqual(gear.id, 'gear');
  assert.deepEqual(delta(body.position, gear.position), { x: 300, y: 90 });
  assert.equal(gear.data.params.name, 'original-gear');
  assert.equal(gear.data.params.source.path, 'aircraft/target/target.xml');
  assert.equal(pasted.edges.length, 1);
  assert.deepEqual([pasted.edges[0].source, pasted.edges[0].sourceHandle, pasted.edges[0].target, pasted.edges[0].targetHandle],
    [gear.id, 'gear', body.id, 'structure']);
  assert.deepEqual(delta(pasted.edges[0].data.bendpoints[0], gear.position), { x: 250, y: 60 });
  await shortcut('z');
  await ui.until('store.getState().nodes.length === 1 && store.getState().edges.length === 0');
  await shortcut('y');
  await ui.until('store.getState().nodes.length === 3 && store.getState().edges.length === 1');
  await shortcut('v');
  await ui.until('store.getState().nodes.length === 5 && store.getState().edges.length === 2');
  assert.equal(await ui.ev('new Set(store.getState().nodes.map(n=>n.id)).size'), 5);

  await navigate(sourceHost);
  await openModule();
  await boxSelect(['c-0-0', 'c-0-1'], '.expr-canvas-wrapper');
  await shortcut('c');
  await clipboardWith('fcs/result');
  await navigate(targetHost);
  await openModule();
  await ui.click(`document.querySelector('[data-menu-trigger="edit"]')`);
  await ui.click(`[...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.includes('粘贴'))`);
  await ui.until(`JSON.parse(store.getState().nodes.find(n=>n.id==='logic').data.params.channels)[0].items.length===3`);
  const params = await ui.ev(`store.getState().nodes.find(n=>n.id==='logic').data.params`);
  const [channel] = JSON.parse(params.channels);
  assert.deepEqual(channel.items.map(item => item.name), ['fcs/source', 'fcs/source-copy', 'fcs/result']);
  assert.equal(channel.items[2].componentProps.input.value, 'fcs/source-copy');
  const after = JSON.parse(params.layout);
  assert.deepEqual(delta(after['c-0-2'], after['c-0-1']), { x: 285, y: 70 });
  assert.deepEqual(delta(after.__bendpoints['e-c-0-1-c-0-2-0'][0], after['c-0-1']), { x: 150, y: 40 });
  await ui.ev('store.getState().setFocusedNodeId(null)');
  await ui.until(`document.querySelector('.aircraft-flow-pane')`);
  await openModule();
  const reopened = await ui.ev(`['c-0-1','c-0-2'].map(id=>{
    const transform = new DOMMatrixReadOnly(document.querySelector('[data-id="'+id+'"]').style.transform);
    return {x:transform.m41,y:transform.m42};
  })`);
  assert.deepEqual(delta(reopened[1], reopened[0]), { x: 285, y: 70 });
  await ui.ev(`(async()=>{
    const input = document.createElement('input');
    input.id = 'clipboard-test-input';
    document.body.append(input);
    input.focus();
    await navigator.clipboard.writeText('plain text');
  })()`);
  await shortcut('v');
  await ui.until(`document.querySelector('#clipboard-test-input').value === 'plain text'`);
  assert.equal(await ui.ev(`store.getState().nodes.find(n=>n.id==='logic').data.params.channels`), params.channels);

  await navigate(sourceHost);
  await boxSelect(['gear', 'body'], '.aircraft-flow-pane');
  await contextAction('[data-id="outside"]', '复制');
  const single = JSON.parse(await clipboardWith('outside'));
  assert.deepEqual(single.nodes.map(node => node.id), ['outside']);
  await shortcut('v');
  await ui.until(`store.getState().nodes.filter(node => node.data.componentType === 'wing').length === 2`);
  assert.equal(ui.errors.length, 0, JSON.stringify(ui.errors));
  console.log('PASS: context menus and shortcuts, single and box selection, real clipboard across independent page origins, internal links/waypoints, paste undo/redo, repeated paste, signal remap and saved module layout on reopening.');
} finally {
  await ui.close();
}
