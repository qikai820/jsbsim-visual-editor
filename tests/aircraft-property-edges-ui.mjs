import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const sensorSlots = Array.from({ length: 13 }, (_, index) => `test/slot[${index}]`);
const nodes = [
  ['packet', 'input', { type: 'HIL_ACTUATOR_CONTROLS', properties: 'fcs/command[0],fcs/unused[0]' }],
  ['mapping', 'flight_control', { channels: JSON.stringify([{ items: [{ type: 'pure_gain', name: 'fcs/angle[0]',
    componentProps: { input: { value: 'fcs/command[0]' } } }] }]) }],
  ['geometry', 'aero_coefficients', { coefficients: JSON.stringify([0, 6, 9].map(index => ({ name: sensorSlots[index],
    expression: { kind: 'property', name: 'fcs/angle[0]' } }))) }],
  ['sensor', 'output', { type: 'HIL_SENSOR', properties: sensorSlots.join(',') }],
  ['position', 'output', { type: 'HIL_GPS', properties: sensorSlots.slice(0, 6).join(',') }],
].map(([id, componentType, params], index) => ({
  id, type: 'aircraftComponent', position: { x: 40 + 275 * Math.min(index, 3), y: index === 4 ? 300 : 100 },
  data: { label: id, componentType, params },
}));

const source = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import App from './src/App';
import {useFlowStore} from './src/store/flowStore';
useFlowStore.setState({nodes:${JSON.stringify(nodes)},edges:[]});
window.model=useFlowStore;
createRoot(document.getElementById('root')).render(<App />);`;

const ui = await uiBrowser(source, { port: 5267, setup: `localStorage.setItem('jsbsim-language', 'zh-CN');` });
const clickAt = async ({ x, y }) => {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await ui.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
};
try {
  await ui.until(`document.querySelector('.aircraft-flow-pane .react-flow__pane')`);
  assert.equal(await ui.ev(`document.querySelector('.right-sidebar') === null`), true);
  const endpoints = [
    ['property:packet:mapping', 'mapping', 'property-in'],
    ['property:mapping:geometry', 'geometry', 'property-in'],
    ['property:geometry:sensor:imu', 'sensor', 'imu'],
    ['property:geometry:sensor:mag', 'sensor', 'mag'],
    ['property:geometry:sensor:barometer', 'sensor', 'barometer'],
    ['property:geometry:position', 'position', 'gps'],
  ];
  for (const [mode, selector] of [['紧凑', '.aircraft-card-compact'], ['标准', '.aircraft-card-outline'], ['原样', '.aircraft-node:not(.aircraft-card)']]) {
    const button = `[...document.querySelectorAll('.canvas-node-density button')].find(b=>b.textContent===${JSON.stringify(mode)})`;
    await ui.until(button);
    await ui.ev(`${button}.click()`);
    await ui.until(`document.querySelectorAll(${JSON.stringify(selector)}).length === ${nodes.length}`);
    await ui.until(`${JSON.stringify(endpoints)}.every(([id, node, port]) => {
      const path = document.getElementById(id);
      const handle = document.querySelector('[data-id="' + node + '"] .target[data-handleid="' + port + '"]');
      if (!path || !handle) return false;
      const end = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM());
      const rect = handle.getBoundingClientRect();
      return Math.hypot(end.x - rect.left, end.y - rect.top - rect.height / 2) < 1.5;
    })`);
    assert.deepEqual(await ui.ev(`['sensor', 'position'].map(id => Array.from(document.querySelectorAll(
      '[data-id="' + id + '"] .target'), handle => handle.dataset.handleid))`), [['imu', 'mag', 'barometer'], ['gps']]);
    assert.equal(await ui.ev(`document.querySelectorAll('.react-flow__edge-path').length`), endpoints.length);
  }

  const mapping = `document.querySelector('[data-id="mapping"] .node-label')`;
  await ui.click(mapping);
  const mappingSelected = `window.model.getState().selectedNodeId === 'mapping' &&
    [...document.querySelectorAll('.right-sidebar .property-panel input')].some(input => input.value === 'mapping')`;
  await ui.until(mappingSelected);
  const wirePoint = await ui.ev(`(() => {
    const path = document.getElementById('property:packet:mapping');
    const point = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
    return { x: point.x, y: point.y, onWire: document.elementFromPoint(point.x, point.y)?.matches('.bp-add-hit') };
  })()`);
  assert.ok(wirePoint.onWire, 'The property wire is clickable');
  await clickAt(wirePoint);
  assert.ok(await ui.ev(mappingSelected), 'Clicking the property wire leaves the current inspector open');
  const panePoint = await ui.ev(`(() => {
    const pane = document.querySelector('.aircraft-flow-pane .react-flow__pane');
    const rect = pane.getBoundingClientRect();
    const x = rect.left + rect.width * .35, y = rect.top + rect.height * .85;
    return document.elementFromPoint(x, y) === pane ? { x, y } : null;
  })()`);
  assert.ok(panePoint, 'The background is clickable');
  await clickAt(panePoint);
  await ui.until(`window.model.getState().selectedNodeId === null &&
    !document.querySelector('.right-sidebar')`);
  await ui.click(mapping);
  await ui.until(mappingSelected);

  await ui.ev(`window.model.getState().updateNodeParams('packet',{properties:'fcs/unused[0]'})`);
  await ui.until(`!document.getElementById('property:packet:mapping') && document.getElementById('property:mapping:geometry')`);
  assert.deepEqual(await ui.ev('window.model.getState().edges'), [], 'Property wires are derived display data');

  await ui.ev(`window.model.getState().addSubFile('system', 'test-system')`);
  await ui.until(`document.querySelector('.file-manager .fm-file-item')`);
  await ui.ev(`document.querySelector('.file-manager .fm-file-item').click()`);
  await ui.until(`window.model.getState().selectedNodeId === null && document.querySelector('.right-sidebar .subfile-editor')`);
  await ui.click(`document.querySelector('.sfe-back-btn')`);
  await ui.until(`!document.querySelector('.right-sidebar')`);
  assert.deepEqual(ui.errors, []);
  console.log('PASS: HIL wires stay aligned in all card densities and the inspector follows component selection');
} finally {
  await ui.close();
}
