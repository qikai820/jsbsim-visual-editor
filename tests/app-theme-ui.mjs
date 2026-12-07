import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const ui = await uiBrowser("import './src/main';", {
  port: 5279,
  width: 1500,
  height: 1000,
  setup: "if (!localStorage.getItem('jsbsim-language')) localStorage.setItem('jsbsim-language', 'zh-CN');",
});

const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
const select = query('#app-theme');
const toolbar = query('.editor-toolbar');
const toolbarColor = query('.local-settings-color input');
const toolbarTransparency = query('.local-settings-opacity input');
const themeLabels = () => ui.ev(`['default', 'dark', 'soft-light', 'outdoor'].map(theme =>
  Array.from(${select}.options).find(option => option.value === theme)?.textContent)`);
const appearance = () => ui.ev(`(() => {
  const style = (selector, property) => getComputedStyle(document.querySelector(selector))[property];
  return {
    toolbar: style('.editor-toolbar', 'backgroundColor'),
    canvas: style('.canvas-wrapper', 'backgroundColor'),
    settings: style('.local-settings-dialog', 'backgroundColor'),
    input: style('#app-theme', 'color'),
    grid: style('.canvas-wrapper .react-flow__background-pattern', 'fill'),
    minimap: style('.canvas-wrapper .react-flow__minimap', 'backgroundColor'),
    minimapMask: style('.canvas-wrapper .react-flow__minimap-mask', 'fill'),
    attribution: style('.canvas-wrapper .react-flow__attribution', 'backgroundColor'),
    attributionText: style('.canvas-wrapper .react-flow__attribution a', 'color'),
  };
})()`);

async function openSettings() {
  await ui.until(query('[data-menu-trigger="workspace"]'));
  await ui.click(query('[data-menu-trigger="workspace"]'));
  const button = "[...document.querySelectorAll('#toolbar-menu-workspace button')].find(button => ['本地配置', 'Local Settings'].includes(button.textContent.trim()))";
  await ui.until(button);
  await ui.click(button);
  await ui.until(select);
}

async function chooseTheme(theme) {
  await ui.ev(`(() => {
    const select = ${select};
    select.value = ${JSON.stringify(theme)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await ui.until(`document.documentElement.dataset.theme === ${JSON.stringify(theme)}`);
}

async function reload() {
  const oldPage = await ui.ev('performance.timeOrigin');
  await ui.send('Page.reload');
  const ready = `performance.timeOrigin !== ${oldPage} && ${toolbar}`;
  try {
    await ui.until(ready);
  } catch (error) {
    if (!String(error).includes('Inspected target navigated or closed')) throw error;
    await ui.until(ready);
  }
}

async function changeInput(input, value) {
  await ui.ev(`(() => {
    const input = ${input};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

try {
  await ui.until(toolbar);
  assert.equal(await ui.ev("localStorage.getItem('jsbsim-app-theme')"), null);
  await ui.ev(`localStorage.setItem('jsbsim-toolbar-color', '#cadced');
    localStorage.setItem('jsbsim-toolbar-transparency', '37');`);
  await reload();
  await ui.until(`${toolbar} && getComputedStyle(${toolbar}).backgroundColor === 'rgba(202, 220, 237, 0.63)'`);
  await openSettings();
  assert.equal(await ui.ev(`${select}.value`), 'default');
  assert.equal(await ui.ev(`${select}.labels[0].textContent`), '界面主题');
  assert.deepEqual(await themeLabels(), ['默认', '深色', '室内柔光', '户外高对比']);
  const defaultAppearance = await appearance();
  assert.equal(defaultAppearance.canvas, 'rgb(245, 247, 250)');
  assert.equal(defaultAppearance.grid, 'rgb(203, 213, 223)');
  assert.equal(defaultAppearance.settings, 'rgb(255, 255, 255)');
  assert.equal(defaultAppearance.minimap, 'rgb(255, 255, 255)');
  assert.equal(defaultAppearance.minimapMask, 'rgba(240, 240, 240, 0.6)');
  assert.equal(defaultAppearance.attribution, 'rgba(255, 255, 255, 0.5)');

  await chooseTheme('dark');
  const darkAppearance = await appearance();
  for (const key of Object.keys(defaultAppearance)) assert.notEqual(darkAppearance[key], defaultAppearance[key], key);
  assert.equal(darkAppearance.minimapMask, 'rgba(8, 15, 23, 0.72)');
  assert.equal(darkAppearance.attribution, darkAppearance.minimap);
  assert.equal(await ui.ev("localStorage.getItem('jsbsim-app-theme')"), 'dark');
  assert.equal(await ui.ev(`${toolbarColor}.value`), '#1a2634');
  await ui.ev(`(() => {
    const frame = document.createElement('iframe');
    frame.id = 'theme-sibling';
    frame.hidden = true;
    frame.src = location.href;
    document.body.append(frame);
  })()`);
  const sibling = query('#theme-sibling') + '?.contentDocument?.documentElement?.dataset.theme';
  await ui.until(`${sibling} === 'dark'`);

  await chooseTheme('soft-light');
  await ui.until(`${sibling} === 'soft-light'`);
  const softAppearance = await appearance();
  assert.equal(softAppearance.toolbar, 'rgb(230, 231, 234)');
  assert.equal(softAppearance.canvas, 'rgb(240, 240, 237)');
  assert.equal(softAppearance.settings, 'rgb(248, 248, 245)');
  assert.equal(softAppearance.input, 'rgb(52, 52, 58)');
  assert.equal(softAppearance.grid, 'rgb(211, 210, 207)');
  assert.equal(softAppearance.minimap, softAppearance.settings);
  assert.notEqual(softAppearance.minimapMask, defaultAppearance.minimapMask);
  assert.equal(await ui.ev(`${toolbarColor}.value`), '#e6e7ea');
  assert.equal(await ui.ev(`${toolbarTransparency}.value`), '0');
  await changeInput(toolbarColor, '#ded9e8');
  await changeInput(toolbarTransparency, '20');
  await ui.until(`getComputedStyle(${toolbar}).backgroundColor === 'rgba(222, 217, 232, 0.8)'`);

  await chooseTheme('outdoor');
  await ui.until(`${sibling} === 'outdoor'`);
  const outdoorAppearance = await appearance();
  assert.deepEqual(
    [outdoorAppearance.toolbar, outdoorAppearance.canvas, outdoorAppearance.settings, outdoorAppearance.input],
    ['rgb(236, 239, 243)', 'rgb(245, 247, 250)', 'rgb(255, 255, 255)', 'rgb(23, 33, 43)'],
  );
  assert.equal(outdoorAppearance.grid, 'rgb(196, 205, 216)');
  assert.notEqual(outdoorAppearance.minimapMask, softAppearance.minimapMask);
  assert.equal(await ui.ev(`${toolbarColor}.value`), '#eceff3');
  assert.equal(await ui.ev(`${toolbarTransparency}.value`), '0');
  await changeInput(toolbarColor, '#f1f2f3');

  await chooseTheme('default');
  await ui.until(`${sibling} === 'default'`);
  assert.deepEqual(await appearance(), defaultAppearance);
  assert.equal(await ui.ev(`${toolbarColor}.value`), '#cadced');
  assert.equal(await ui.ev(`${toolbarTransparency}.value`), '37');
  await chooseTheme('dark');
  await reload();
  await openSettings();
  assert.equal(await ui.ev(`${select}.value`), 'dark');
  assert.deepEqual(await appearance(), darkAppearance);

  await chooseTheme('soft-light');
  await reload();
  await openSettings();
  assert.equal(await ui.ev(`${select}.value`), 'soft-light');
  assert.equal(await ui.ev(`${toolbarColor}.value`), '#ded9e8');
  assert.equal(await ui.ev(`${toolbarTransparency}.value`), '20');
  assert.deepEqual(await appearance(), { ...softAppearance, toolbar: 'rgba(222, 217, 232, 0.8)' });

  await chooseTheme('outdoor');
  await reload();
  await openSettings();
  assert.equal(await ui.ev(`${select}.value`), 'outdoor');
  assert.deepEqual(await appearance(), { ...outdoorAppearance, toolbar: 'rgb(241, 242, 243)' });

  await ui.ev("localStorage.setItem('jsbsim-app-theme', 'unknown'); localStorage.setItem('jsbsim-language', 'en-US');");
  await reload();
  await openSettings();
  assert.equal(await ui.ev(`${select}.value`), 'default');
  assert.equal(await ui.ev(`${select}.labels[0].textContent`), 'Interface Theme');
  assert.deepEqual(await themeLabels(), ['Default', 'Dark', 'Soft Light', 'Outdoor High Contrast']);
  assert.deepEqual(await appearance(), defaultAppearance);

  await chooseTheme('outdoor');
  await ui.click(query('.local-settings-dialog footer .primary'));
  await ui.click(query('[data-menu-trigger="workspace"]'));
  const flightScene = "[...document.querySelectorAll('#toolbar-menu-workspace button')].find(button => button.textContent.trim() === 'Flight Scene')";
  await ui.until(flightScene);
  await ui.click(flightScene);
  await ui.until(query('.flight-scene-immersive .scene-status'));
  assert.equal(await ui.ev(`getComputedStyle(${query('.scene-status')}).backgroundColor`), 'rgb(255, 255, 255)');
  assert.equal(await ui.ev(`getComputedStyle(${query('.scene-tool-rail')}).color`), 'rgb(23, 33, 43)');
  assert.equal(await ui.ev(`getComputedStyle(${query('.scene-aircraft-select')}).colorScheme`), 'light');
  assert.deepEqual(ui.errors, []);
  console.log('PASS: four themes, live switching, outdoor scene controls, sibling window sync, independent toolbar preferences and invalid-value fallback');
} finally {
  await ui.close();
}
