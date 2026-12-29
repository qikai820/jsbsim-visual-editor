import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const source = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {_roots} from '@react-three/fiber';
import {Euler, Quaternion, Vector3} from 'three';
import FlightScene from './src/components/flight-scene/FlightScene';
import './src/App.css';

window.matchesView = (id, [back, right, up, yaw, pitch, roll], visible) => {
  const state = _roots.get(document.querySelector('canvas'))?.store.getState();
  const body = state?.scene.getObjectByName('scene-aircraft-' + id);
  if (!body || !state?.controls) return false;
  const {camera, controls} = state;
  const offset = body.localToWorld(new Vector3(right, up, back));
  const radians = Math.PI / 180;
  const relative = new Quaternion().setFromEuler(new Euler(pitch * radians, -yaw * radians, -roll * radians, 'YXZ'));
  const attitude = body.quaternion.clone().multiply(relative);
  return body.visible === visible && !controls.enabled && camera.position.distanceTo(offset) < 1e-6
    && Math.abs(camera.quaternion.dot(attitude)) > 1 - 1e-8;
};
createRoot(document.getElementById('root')).render(<div style={{display:'flex',height:'100vh'}}>
  <FlightScene onClose={() => {}} />
</div>);
`;

const ui = await uiBrowser(source, { port: 5239, width: 1360, height: 900,
  graphics: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  setup: "localStorage.setItem('jsbsim-language', 'zh-CN')" });
const { ev, until, click, send } = ui;
const button = (text, within = 'button') =>
  `Array.from(document.querySelectorAll(${JSON.stringify(within)})).find(button => button.textContent.trim() === ${JSON.stringify(text)})`;
const summary = "document.querySelector('.scene-camera-select summary')";
const field = label => `document.querySelector('.scene-third-person-settings input[aria-label="${label}"]')`;
const selectCamera = async text => {
  await click(summary);
  await click(button(text, '.scene-camera-select[open] button'));
};
const demo = async () => {
  await until("document.querySelector('.scene-library summary span')?.textContent === '综合试验场'");
  await click("document.querySelector('.scene-more > summary')");
  await click(button('演示场景', '.scene-more[open] button'));
  await until("document.querySelectorAll('.scene-aircraft-select option').length === 8");
};

try {
  await demo();
  const defaults = [5, 0, 2, 0, -21.8, 0];
  const custom = [3.25, -1.5, 1.75, 37, -22, 13];
  const labels = ['后移', '右移', '上移', '偏航', '俯仰', '横滚'];
  await selectCamera('第三视角');
  await until(`matchesView('01', ${JSON.stringify(defaults)}, true)`);
  assert.match(await ev("document.querySelector('.scene-viewport-caption').textContent"), /第三视角 01/);
  await selectCamera('设置第三视角');
  await until(field('后移'));
  for (const [index, label] of labels.entries()) {
    await ev(`(() => {
      const input = ${field(label)};
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(String(custom[index]))});
      input.dispatchEvent(new Event('input', {bubbles: true}));
    })()`);
  }
  await until(`matchesView('01', ${JSON.stringify(custom)}, true)`);
  await click(`document.querySelector('[aria-label="收起侧栏"]')`);
  await ev(`(() => {
    const select = document.querySelector('.scene-aircraft-select');
    select.value = '02';
    select.dispatchEvent(new Event('change', {bubbles: true}));
  })()`);
  await until(`matchesView('02', ${JSON.stringify(custom)}, true)`);
  await selectCamera('第一视角');
  await until("matchesView('02', [-.25, 0, .15, 0, 0, 0], false)");

  const timeOrigin = await ev('performance.timeOrigin');
  await send('Page.reload');
  await until(`performance.timeOrigin !== ${timeOrigin} && document.querySelector('.scene-camera-select')`);
  await demo();
  await selectCamera('设置第三视角');
  await until(`matchesView('01', ${JSON.stringify(custom)}, true)`);
  assert.deepEqual(await ev(`[${labels.map(label => `${field(label)}.valueAsNumber`).join(',')}]`), custom);
  await click(button('恢复默认', '.scene-third-person-settings button'));
  await until(`matchesView('01', ${JSON.stringify(defaults)}, true)`);
  assert.deepEqual(ui.errors, []);
  console.log('Scene third person: default and custom body-relative camera, live preview, instance selection, first person, persistence and reset passed.');
} finally {
  await ui.close();
}
