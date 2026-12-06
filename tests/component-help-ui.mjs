import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const ui = await uiBrowser(`
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import Canvas from './src/components/Canvas';
import Palette from './src/components/Palette';
import Module from './src/components/expression/ModuleExpressionCanvas';
import ExpressionEditor from './src/components/expression/ExpressionEditor';
import { setLanguage } from './src/i18n';
import { useFlowStore } from './src/store/flowStore';
import { helpTopicText, helpTopics } from './src/components/help/helpTopics';
import { helpCalculation } from './src/components/help/helpCalculations';
import './src/App.css';

const flow = useFlowStore.getState();
flow.addNode('wing', { x: 0, y: 0 });
flow.addNode('output', { x: 320, y: 20 });
flow.updateNodeParams(useFlowStore.getState().nodes.find(node => node.data.componentType === 'output').id, { type: 'HIL_GPS' });
const channels = [{ name:'Demo', items:[
  { type:'pure_gain', name:'fcs/demo-scaled', componentProps:{ input:{value:'fcs/demo-input'}, gain:{value:'2'} } },
  { type:'function', name:'fcs/demo-function', expression:{ kind:'product', children:[
    { kind:'property', name:'fcs/demo-scaled' }, { kind:'value', value:3 },
  ] } },
] }];
const standalone = { kind:'sum', children:[{kind:'value', value:1}, {kind:'value', value:2}] };
window.setLanguage = setLanguage;
window.currentNodes = () => JSON.stringify(useFlowStore.getState().nodes.map(({ id, position, data }) => ({ id, position, data })));
window.helpCount = helpTopics.length;
window.missingHelp = helpTopics.filter(topic => ![true,false].every(isZh => {
  const text = helpTopicText(topic, isZh);
  const calculation = helpCalculation(topic);
  const details = calculation?.details;
  const localized = value => typeof value === 'string' ? value.trim() : value?.[isZh ? 0 : 1]?.trim();
  return text?.overview && text?.example && calculation?.source && calculation.formula &&
    details?.steps.includes('=') && localized(details.expected) &&
    details.variables.length > 0 && details.variables.every(({symbol, field, unit, range}) =>
      symbol.trim() && localized(field) && localized(unit) && localized(range));
}));
function Harness() {
  const [mode, setMode] = useState('main');
  window.showWorkspace = setMode;
  return <div className="app">
    {mode === 'main' && <div className="main-content">
      <Palette onDragStart={() => {}} onToggle={() => {}} width={220} onResizeStart={() => {}} collapsed={false} />
      <ReactFlowProvider><Canvas dragType={null} onDragStart={() => {}} /></ReactFlowProvider>
    </div>}
    {mode === 'signal' && <Module embedded mode="signal" channels={channels}
      onChannelsChange={() => {}} title="Demo" modelId="component-help-test" onBack={() => setMode('main')} />}
    {mode === 'expression' && <ExpressionEditor expression={standalone} onChange={() => {}} onBack={() => setMode('main')} />}
  </div>;
}
createRoot(document.getElementById('root')).render(<Harness />);
`, { port: 5298, setup: "localStorage.setItem('jsbsim-language', 'zh-CN');" });

const dialog = 'document.querySelector(".component-help[open]")';
const article = `${dialog}?.querySelector("article")`;

async function openHelp(target, title, buttonLabel = '帮助') {
  await ui.until(`(${target})?.getBoundingClientRect().width > 0`);
  const point = await ui.ev(`(() => {
    const el = ${target};
    const rect = el.getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    return { x, y, hit: el.contains(document.elementFromPoint(x, y)) };
  })()`);
  assert.ok(point.hit, 'Right-click target is visible');
  const { x, y } = point;
  await ui.send('Input.dispatchMouseEvent', { type:'mousePressed', x, y, button:'right', buttons:2, clickCount:1 });
  await ui.send('Input.dispatchMouseEvent', { type:'mouseReleased', x, y, button:'right', buttons:0, clickCount:1 });
  const helpButton = `[...document.querySelectorAll('[role=menuitem]')].find(button => button.textContent === ${JSON.stringify(buttonLabel)})`;
  await ui.until(helpButton);
  await ui.click(helpButton);
  await ui.until(`${article}?.querySelector("h2").textContent === ${JSON.stringify(title)}`);
  assert.ok(await ui.ev(`${article}.querySelector(".component-help-example")?.textContent.length > 10`));
}

async function escapeHelp() {
  await ui.send('Input.dispatchKeyEvent', { type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27 });
  await ui.send('Input.dispatchKeyEvent', { type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27 });
  await ui.until('!document.querySelector(".component-help")');
}

try {
  await ui.until('document.querySelectorAll(".aircraft-node").length === 2');
  assert.deepEqual(await ui.ev('missingHelp'), []);
  const snapshot = await ui.ev('currentNodes()');
  const wing = 'document.querySelectorAll(".aircraft-node")[0]';
  await openHelp(wing, '机翼');
  assert.match(await ui.ev(`${article}.textContent`), /174.*FT2/s);
  assert.match(await ui.ev(`${article}.querySelector(".component-help-calculation").textContent`), /aero\/qbar-area.*FGAircraft\.cpp/s);
  assert.match(await ui.ev(`${article}.querySelector(".component-help-variables").textContent`), /wingarea.*ft².*大于 0/s);
  assert.match(await ui.ev(`${article}.querySelector(".component-help-worked dd").textContent`), /2610 lbf/);
  await ui.ev(`${article}.focus()`);
  await ui.send('Input.dispatchKeyEvent', { type:'keyDown', key:'Delete', code:'Delete', windowsVirtualKeyCode:46 });
  await ui.send('Input.dispatchKeyEvent', { type:'keyUp', key:'Delete', code:'Delete', windowsVirtualKeyCode:46 });
  assert.equal(await ui.ev('currentNodes()'), snapshot);
  await escapeHelp();

  await openHelp('document.querySelectorAll(".aircraft-node")[1]', '输出 · HIL_GPS');
  assert.match(await ui.ev(`${article}.textContent`), /hil_gps_lat/);
  assert.doesNotMatch(await ui.ev(`${article}.textContent`), /hil_imu_accel/);
  assert.match(await ui.ev(`${article}.querySelector(".component-help-calculation").textContent`), /alt_m × 1000.*FGHIL\.cpp/s);
  assert.match(await ui.ev(`${article}.querySelector(".component-help-variables").textContent`), /hil_gps_lat.*rad.*\[−π\/2, π\/2\]/s);
  assert.match(await ui.ev(`${article}.querySelector(".component-help-worked dd").textContent`), /57295779.*−114591559.*125250 mm.*500 cm\/s/s);
  await ui.click(`${dialog}.querySelector('input[type="search"]')`);
  await ui.send('Input.insertText', { text:'pure_gain' });
  const gainTopic = `${dialog}.querySelector(".component-help-topics button")`;
  await ui.until(`${gainTopic}?.querySelector("small").textContent === "pure_gain"`);
  await ui.click(gainTopic);
  await ui.until(`${article}?.querySelector("h2").textContent === "增益"`);
  assert.match(await ui.ev(`${article}.querySelector(".component-help-example:not(.component-help-worked) pre").textContent`), /<gain>2<\/gain>/);
  assert.match(await ui.ev(`${article}.querySelector(".component-help-calculation").textContent`), /gain × x.*FGGain\.cpp/s);
  assert.match(await ui.ev(`${article}.querySelector(".component-help-worked").textContent`), /2 × 0\.3 = 0\.6.*预期输出y = 0\.5/s);

  const searchBox = `${dialog}.querySelector('input[type="search"]')`;
  await ui.click(searchBox);
  await ui.ev(`${searchBox}.select()`);
  await ui.send('Input.insertText', { text:'pid' });
  await ui.until(`${gainTopic}?.querySelector("small").textContent === "pid"`);
  await ui.click(gainTopic);
  await ui.until(`${article}.querySelector(".component-help-type").textContent === "pid"`);
  assert.match(await ui.ev(`${article}.querySelector(".component-help-variables").textContent`), /ki.*Uy\/\(Ue·s\)/s);
  const integral = 0.2 + 0.5 * 0.1 * (1.5 * 0.6 - 0.5 * 0.4);
  const pidOutput = 2 * 0.6 + integral + 0.1 * (0.6 - 0.4) / 0.1;
  assert.equal(await ui.ev(`${article}.querySelector(".component-help-worked dd").textContent`), `y = ${pidOutput.toFixed(3)}`);
  await escapeHelp();

  const wingPalette = '[...document.querySelectorAll(".palette-item")].find(item => item.title.startsWith("机翼"))';
  await ui.ev(`${wingPalette}.scrollIntoView({block:"center"})`);
  await openHelp(wingPalette, '机翼');
  await escapeHelp();

  await ui.ev('showWorkspace("signal")');
  const gainBlock = 'document.querySelector(\'.react-flow__node[data-id="c-0-0"] .diagram-block\')';
  await ui.until('document.querySelector(".module-canvas-root") && !document.body.textContent.includes("整理中")');
  await openHelp(gainBlock, '增益');
  await escapeHelp();
  await openHelp('document.querySelector(\'[data-help-expression="product"]\')', '乘积 ×');
  assert.match(await ui.ev(`${article}.querySelector(".component-help-calculation").textContent`), /x₁ × x₂.*FGFunction\.cpp/s);
  await escapeHelp();
  await ui.ev('setLanguage("en-US"); showWorkspace("expression")');
  const sumBlock = 'document.querySelector(\'.diagram-block[title="Sum"]\')';
  await openHelp(sumBlock, 'Sum', 'Help');
  assert.match(await ui.ev(`${article}.textContent`), /Formula Variables and Component Fields.*Worked Example.*Expected Output/s);
  assert.equal(await ui.ev(`${article}.querySelector(".component-help-worked dd").textContent`), 'y = 0.5 m');
  await escapeHelp();
  assert.equal(await ui.ev('currentNodes()'), snapshot);
  assert.deepEqual(ui.errors, []);
  console.log(`PASS: ${await ui.ev('helpCount')} bilingual reference topics, formula variable tables and worked outputs, right-click navigation, search, Escape and edit isolation`);
} finally {
  await ui.close();
}
