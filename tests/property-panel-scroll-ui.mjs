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
`, { port: 5264 });

try {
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

  const input = `document.querySelector('.property-channel-item:last-child input[placeholder="名称"]')`;
  await ui.ev(`(${input}).scrollIntoView({block:'center'})`);
  await ui.ev(`(() => { const el = ${input}; el.focus(); el.select(); })()`);
  await ui.send('Input.insertText', { text: 'fcs/updated-last' });
  await ui.until(`JSON.parse(window.flow.getState().nodes[0].data.params.channels)[0].items[159].name === 'fcs/updated-last'`);
  assert.deepEqual(ui.errors, []);
  console.log('PASS: long property list uses one scroll container and the bottom row remains editable');
} finally {
  await ui.close();
}
