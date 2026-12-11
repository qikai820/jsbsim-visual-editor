import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const setup = `localStorage.setItem('jsbsim-app-theme', 'dark');
  localStorage.setItem('jsbsim-language', 'en-US');
  localStorage.setItem('jsbsim-remote-model', 'F450');`;
const query = selector => `document.querySelector(${JSON.stringify(selector)})`;

async function checkSurface(ui, selector, label = selector) {
  await ui.until(query(selector));
  await ui.ev('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const bright = await ui.ev(`(() => {
    const root = ${query(selector)};
    const brightColor = (value, border = false) => {
      const match = value.match(/^rgba?\\((\\d+), (\\d+), (\\d+)(?:, ([.\\d]+))?\\)$/);
      if (!match) return false;
      const [red, green, blue] = match.slice(1, 4).map(Number);
      const alpha = match[4] === undefined ? 1 : Number(match[4]);
      return alpha >= 0.65 && (border ? Math.min(red, green, blue) >= 190
        : red * .2126 + green * .7152 + blue * .0722 >= 170);
    };
    const findings = new Set();
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (el instanceof SVGElement || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 24 || rect.height < 14) continue;
      const style = getComputedStyle(el);
      const colors = [style.backgroundColor, ...(style.backgroundImage.match(/rgba?\\([^)]*\\)/g) ?? [])];
      const borders = ['Top', 'Right', 'Bottom', 'Left'].filter(side => parseFloat(style['border' + side + 'Width']) > 0)
        .map(side => style['border' + side + 'Color']);
      for (const color of [...colors.filter(color => brightColor(color)), ...borders.filter(color => brightColor(color, true))]) {
        findings.add(el.localName + (el.classList[0] ? '.' + el.classList[0] : '') + ' ' + color);
      }
    }
    return [...findings];
  })()`);
  assert.deepEqual(bright, [], label);
}

const ui = await uiBrowser("import './src/main';", { port: 5282, width: 1600, height: 1000, setup });
const click = selector => ui.ev(`${query(selector)}.click()`);

async function open(menu, label, selector) {
  await click(`[data-menu-trigger="${menu}"]`);
  const command = `[...document.querySelectorAll('#toolbar-menu-${menu} button')].find(button => button.textContent.trim() === ${JSON.stringify(label)})`;
  await ui.until(command);
  assert.equal(await ui.ev(`(${command}).disabled`), false, label);
  await ui.ev(`(${command}).click()`);
  await checkSurface(ui, selector, label);
}

try {
  await ui.until(query('.editor-toolbar'));
  await checkSurface(ui, '#root', 'Model editor and HUD');
  const dialogs = [
    ['workspace', 'Models', '.library-modal', '.library-modal .wizard-close'],
    ['workspace', 'Log Center', '.log-center', '.log-center-close'],
    ['file', 'New Wizard', '.wizard-modal', '.wizard-modal .wizard-close'],
    ['file', 'Pull Model from Simulator', '.model-pull-dialog', '.model-pull-dialog header button'],
    ['tools', 'User Guide', '.j23-guide-dialog', '.j23-guide-dialog header button'],
    ['tools', 'Simulator Files', '.usb-fm', '.usb-fm button[aria-label*="Close"]'],
    ['tools', 'Serial & Network Assistant', '.serial-assistant', '.serial-assistant button[aria-label^="Close"]'],
  ];
  for (const [menu, label, selector, close] of dialogs) {
    await open(menu, label, selector);
    await click(close);
  }
  await open('tools', 'AI Voice Control', '.voice-assistant');
  await click('.voice-assistant nav button:nth-child(2)');
  await checkSurface(ui, '.voice-assistant', 'Voice settings');
  await click('.voice-assistant button[aria-label^="Close"]');

  await open('workspace', 'Simulation', '.sim-config-dialog');
  for (const [scope, count] of [['System Parameters', 4], ['Instance Parameters', 8]]) {
    await ui.ev(`[...document.querySelectorAll('.sim-config-scope-tabs button')]
      .find(button => button.textContent.trim() === ${JSON.stringify(scope)}).click()`);
    const configTabs = await ui.ev("[...document.querySelectorAll('.sim-config-layout nav button')].map(button => button.textContent.trim())");
    assert.equal(configTabs.length, count);
    for (const [index, name] of configTabs.entries()) {
      await ui.ev(`document.querySelectorAll('.sim-config-layout nav button')[${index}].click()`);
      await checkSurface(ui, '.sim-config-dialog', name);
    }
  }
  await click('.sim-config-dialog header button:last-of-type');

  await open('tools', 'PX4 Toolbox', '.px4-toolbox');
  for (const tab of ['parameters', 'logs', 'messages', 'nsh', 'testing', 'identification', 'sitl', 'firmware', 'forwarding']) {
    await click(`#px4-tab-${tab}`);
    await checkSurface(ui, '.px4-toolbox', `PX4 ${tab}`);
  }
  await click('.px4-toolbox button[aria-label="Close PX4 Toolbox"]');
  await open('workspace', 'Multi-Aircraft', '.multi-sim-page');
  await click('.fleet-list-edit-trigger');
  await checkSurface(ui, '.fleet-list-dialog');
  await click('.fleet-list-dialog-head button');
  await click('.multi-sim-view-tabs button:nth-child(2)');
  await click('.multi-sim-initial summary');
  await click('.multi-sim-hil summary');
  await checkSurface(ui, '.multi-sim-detail');
  await open('workspace', 'Flight Scene', '.flight-scene');
  await click('.scene-values-config');
  await checkSurface(ui, '.scene-instrument-settings');
} finally {
  await ui.close();
}

const editors = await uiBrowser(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { setAppTheme } from './src/utils/appTheme';
  import XmlSourceBrowser from './src/components/XmlSourceBrowser';
  import LutTablePreview from './src/components/expression/LutTablePreview';
  import MathLiveEditor from './src/components/expression/MathLiveEditor';
  import UsbTextEditor from './src/components/UsbTextEditor';
  import ScriptEditorDialog from './src/components/ScriptEditorDialog';
  import './src/App.css';
  import './src/components/UsbFileManager.css';
  import './src/appTheme.css';
  const noop = () => {};
  const table = { kind: 'table', tableType: '2D', var1: 'alpha', var2: 'beta', breakpoints1: [0, 1], breakpoints2: [0, 1], data: [[0, 1], [2, 3]] };
  const source = '<system name="Model">\\n  <property>fcs/demo</property>\\n</system>';
  const path = 'systems/Model.xml';
  const views = {
    xml: <XmlSourceBrowser documents={[{path, content: source}]} remoteContents={{[path]: source.replace('demo', 'new')}} onClose={noop} />,
    table: <LutTablePreview title="Table" expression={table} onChange={noop} onClose={noop} />,
    math: <MathLiveEditor expression={{kind: 'value', value: 2}} onApply={noop} />,
    script: <ScriptEditorDialog value={{name: 'Script', aircraft: 'Demo', initialize: '', start: '0', end: '10', dt: '.01', events: []}} variables={[]} onChange={noop} onSave={async () => {}} onClose={noop} />,
    editor: <UsbTextEditor path={path} content={source} onChange={noop} />,
  };
  const root = createRoot(document.getElementById('root'));
  window.renderView = name => {
    sessionStorage.setItem('theme-fixture-view', name);
    root.render(views[name]);
  };
  window.renderView(sessionStorage.getItem('theme-fixture-view') || 'xml');
  window.setTheme = setAppTheme;
`, { port: 5283, width: 1500, height: 1000, setup });

try {
  await editors.until('window.renderView');
  for (const [view, selector] of Object.entries({ xml: '.xml-source-browser', table: '.lut-workspace-dialog',
    math: '.mathlive-editor', script: '.script-editor-modal', editor: '.cm-editor' })) {
    await editors.ev(`window.renderView(${JSON.stringify(view)})`);
    await checkSurface(editors, selector, view);
    if (view === 'math') {
      await editors.ev(`${query('.mathlive-keyboard-trigger')}.click()`);
      await checkSurface(editors, '.mathlive-keyboard-popup:not([hidden])', 'Formula keyboard');
      await editors.ev(`${query('.mathlive-keyboard-popup-header button')}.click()`);
    }
  }
  // The open editor must retain its file when the theme changes.
  await editors.ev("window.setTheme('default')");
  await editors.until("getComputedStyle(document.querySelector('.cm-gutters')).backgroundColor === 'rgb(245, 245, 245)'");
  assert.match(await editors.ev(`${query('.cm-content')}.textContent`), /fcs\/demo/);
} finally {
  await editors.close();
}
console.log('PASS: dark backgrounds and borders across workspaces, dialogs, and editors');
