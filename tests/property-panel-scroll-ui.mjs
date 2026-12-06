import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const ui = await uiBrowser(`
import React from 'react';
import { createRoot } from 'react-dom/client';
import PropertyPanel from './src/components/PropertyPanel';
import FileManager from './src/components/FileManager';
import { useFlowStore } from './src/store/flowStore';
import './src/App.css';
const items = Array.from({length: 160}, (_, index) => ({
  type: 'function', name: 'fcs/offset-' + index, expression: { kind: 'value', value: index },
}));
useFlowStore.setState({ selectedNodeId: 'node-1', nodes: [{ id: 'node-1', position: { x: 0, y: 0 }, data: {
  label: 'System', componentType: 'system', params: { name: 'Controls', channels: JSON.stringify([{ name: 'Large channel', items }]) },
}}] });
window.flow = useFlowStore;
createRoot(document.getElementById('root')).render(<main style={{ position: 'relative', height: 360 }}>
  <div className="right-workspace-dock"><div className="right-dock-panels"><div className="right-sidebar">
    <PropertyPanel /><FileManager />
  </div></div></div>
</main>);
`, { port: 5264, setup: "localStorage.setItem('jsbsim-language', 'en-US');" });

try {
  const nameField = '[...document.querySelectorAll(".property-panel label")].filter(label => label.textContent === "Name")';
  await ui.until(`${nameField}.length > 0`);
  assert.equal(await ui.ev(`${nameField}.length`), 1);
  assert.equal(await ui.ev(`${nameField}[0].control.value`), 'Controls');
  await ui.ev(`(() => { const name = ${nameField}[0].control; name.focus(); name.select(); })()`);
  await ui.send('Input.insertText', { text: 'Updated Controls' });
  await ui.until('flow.getState().nodes[0].data.params.name === "Updated Controls"');

  const moduleButton = 'document.querySelector(".prop-merged-title .ae-open-expr-btn")';
  const moduleHeading = `(() => {
    const button = ${moduleButton};
    const title = button.previousElementSibling;
    const text = document.createRange();
    text.selectNodeContents(title);
    const headingRect = button.parentElement.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    return { lines: new Set([...text.getClientRects()].map(rect => rect.top)).size,
      fits: buttonRect.right <= headingRect.right + 1,
      wrapped: buttonRect.top >= title.getBoundingClientRect().bottom };
  })()`;
  assert.deepEqual(await ui.ev(moduleHeading), { lines: 1, fits: true, wrapped: false });
  await ui.ev('document.querySelector(".right-workspace-dock").style.width = "190px"');
  assert.deepEqual(await ui.ev(moduleHeading), { lines: 1, fits: true, wrapped: true });
  await ui.ev('document.querySelector(".right-workspace-dock").style.removeProperty("width")');
  await ui.click(moduleButton);
  await ui.until('flow.getState().focusedNodeId === "node-1"');

  const header = `[...document.querySelectorAll('.property-panel span')].find(el => el.textContent === 'Large channel')`;
  await ui.until(header);
  await ui.ev(`(${header}).scrollIntoView({block:'center'})`);
  await ui.click(header);
  await ui.until(`document.querySelectorAll('.property-channel-item').length === 160`);
  const metrics = await ui.ev(`(() => {
    const outer = document.querySelector('.right-sidebar');
    const panel = document.querySelector('.property-panel');
    outer.scrollTop = 0;
    const rect = outer.getBoundingClientRect();
    return { x: rect.left + 80, y: rect.top + rect.height - 35,
      outer: getComputedStyle(outer).overflowY, inner: getComputedStyle(panel).overflowY,
      pointer: getComputedStyle(outer).pointerEvents, height: outer.scrollHeight - outer.clientHeight };
  })()`);
  assert.equal(metrics.outer, 'auto');
  assert.equal(metrics.inner, 'visible');
  assert.equal(metrics.pointer, 'auto');
  assert.ok(metrics.height > 2000);
  await ui.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: metrics.x, y: metrics.y, deltaY: 460, deltaX: 0 });
  await ui.until(`document.querySelector('.right-sidebar').scrollTop > 0`);
  assert.equal(await ui.ev(`document.querySelector('.property-panel').scrollTop`), 0);
  const headingOffset = await ui.ev(`document.querySelector('.inspector-heading').getBoundingClientRect().top
    - document.querySelector('.right-sidebar').getBoundingClientRect().top`);
  assert.ok(Math.abs(headingOffset) <= 1, 'component title remains visible while scrolling');

  const input = `[...document.querySelectorAll('.property-channel-item')].at(-1).querySelector('input')`;
  await ui.ev(`(${input}).scrollIntoView({block:'center'})`);
  await ui.ev(`(() => { const el = ${input}; el.focus(); el.select(); })()`);
  await ui.send('Input.insertText', { text: 'fcs/updated-last' });
  await ui.until(`JSON.parse(window.flow.getState().nodes[0].data.params.channels)[0].items[159].name === 'fcs/updated-last'`);
  assert.deepEqual(ui.errors, []);
  console.log('PASS: one editable system name, responsive module action, and long property list scrolling');
} finally {
  await ui.close();
}
