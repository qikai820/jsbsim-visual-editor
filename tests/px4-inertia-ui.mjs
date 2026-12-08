import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const setup = `
localStorage.setItem('jsbsim-language', 'zh-CN');
window.calls = [];
window.__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  invoke: async (command, args) => {
    if (command === 'tool_transport_open') return { sessionId: 1, path: 'fixture' };
    if (command !== 'identify_flight_inertia') return null;
    window.calls.push(args);
    const calibrated = args.thrustCoefficient !== null;
    return {
      source: args.address ?? 'local-fixture.ulg',
      airframe: 19002, hil: !calibrated, thrust_coefficient_n_per_krpm2: args.thrustCoefficient,
      axes: (calibrated ? ['roll', 'pitch'] : ['roll', 'pitch', 'yaw']).map((axis, i) => ({
        axis, value: i ? null : calibrated ? 0.182 : 65.9,
        status: i ? 'low_excitation' : 'estimated', fit_windows: 31, holdout_windows: 10,
        holdout_rmse_rad_s2: i ? null : 0.15, holdout_r2: i ? null : 0.94,
      })),
    };
  },
};
window.change = (element, value) => {
  const select = element instanceof HTMLSelectElement;
  const proto = select ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, value);
  element.dispatchEvent(new Event(select ? 'change' : 'input', { bubbles: true }));
};
`;

const source = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import Toolbox from './src/components/Px4Toolbox';
import './src/App.css';
createRoot(document.getElementById('root')).render(<Toolbox onClose={() => {}} />);
`;
const ui = await uiBrowser(source, { setup, port: 5196 });
const { ev, until, click } = ui;
const form = '#px4-panel-identification form[aria-busy]:not([hidden] form)';
const result = '[aria-label="惯量估计结果"]';
const local = `Array.from(document.querySelectorAll('${form} button')).find(button=>button.textContent==='打开本地 ULog')`;
const change = (selector, value) => ev(`window.change(document.querySelector(${JSON.stringify(form + ' ' + selector)}), ${JSON.stringify(value)})`);

try {
  await until("document.getElementById('px4-tab-identification')");
  await click("document.getElementById('px4-tab-identification')");
  await until("document.querySelector('#px4-panel-identification').innerText.includes('MorphQuad2 模型辨识')");
  await click("Array.from(document.querySelectorAll('.px4-identification-methods button')).find(button=>button.textContent==='惯量估计')");
  assert.equal(await ev(`(${local}).disabled`), true);
  await change('input[type=number]', '0.75');
  assert.equal(await ev(`(${local}).disabled`), true, 'neutral tracking must be confirmed for the RPM estimate');
  await click(`document.querySelector('${form} input[type=checkbox]')`);
  await until(`!(${local}).disabled`);
  await click(local);
  await until(`document.querySelector('${result}')`);
  assert.match(await ev(`document.querySelector('${result}').innerText`), /0\.1820/);
  assert.deepEqual(await ev('window.calls.at(-1)'), {
    address: null, thrustCoefficient: 0.75, startSeconds: null, endSeconds: null, language: 'zh-CN',
  });

  await change('select', 'command');
  await until(`!document.querySelector('${result}')`);
  await click(`document.querySelector('${form} details summary')`);
  await change('.px4-identification-range input', '12.5');
  const review = 'https://review.example/plot_app?log=25e9babf-e9c0-4138-9661-60ba91712a4c';
  await change('input[type=url]', review);
  await click(`document.querySelector('${form} button[type=submit]')`);
  await until(`document.querySelector('${result}').innerText.includes('控制效能结果')`);
  assert.match(await ev(`document.querySelector('${result}').innerText`), /rad\/s².*单位指令/);
  assert.match(await ev(`document.querySelector('${result}').innerText`), /双向激励不足/);
  assert.deepEqual(await ev('window.calls.at(-1)'), {
    address: review, thrustCoefficient: null, startSeconds: 12.5, endSeconds: null, language: 'zh-CN',
  });
  assert.deepEqual(ui.errors, []);
  console.log('PASS: PX4 inertia and effectiveness results, calibration gate, local and Flight Review log entry, and time selection.');
} finally {
  await ui.close();
}
