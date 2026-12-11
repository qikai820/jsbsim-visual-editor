import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';
const ui = await uiBrowser(`
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './src/App';
import { useLanguage } from './src/i18n';
function Harness() { useLanguage(); return <App />; }
createRoot(document.getElementById('root')).render(<Harness />);
`, {port: 5275,width: 1600,height: 1000,setup:`localStorage.setItem('jsbsim-language','en-US');
  localStorage.setItem('jsbsim-remote-model','F450');`});
const findings = {};
const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
const render = () => ui.ev('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
const scan = async (selector,label=selector) => {
  findings[label] = await ui.ev(`(() => {
    const root = ${query(selector)};
    if (!root) return ['<missing surface>'];
    const walker = document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    const items=[];
    while (walker.nextNode()) {
      const text=walker.currentNode.textContent.trim();
      if (/\\p{Script=Han}/u.test(text)) items.push(text);
    }
    for (const el of [root,...root.querySelectorAll('[title],[aria-label],[placeholder],[alt]')]) {
      for(const attr of ['title','aria-label','placeholder','alt']) {
        const text=el.getAttribute(attr);
        if (text && /\\p{Script=Han}/u.test(text)) items.push(attr+': '+text);
      }
    }
    return [...new Set(items)];
  })()`);
};
const click = selector => ui.ev(`${query(selector)}?.click()`);
const menu = async id => {
  await ui.until(query(`[data-menu-trigger="${id}"]`));
  await click(`[data-menu-trigger="${id}"]`);
  await ui.until(query(`#toolbar-menu-${id}`));
};
const open = async (id,name,selector) => {
  await menu(id);
  const clicked = await ui.ev(`(() => {
    const root=document.getElementById(${JSON.stringify('toolbar-menu-'+id)});
    const item=[...root.querySelectorAll('button')].find(button=>button.textContent.trim()===${JSON.stringify(name)} || button.getAttribute('aria-label')===${JSON.stringify(name)});
    if(!item || item.disabled) return [...root.querySelectorAll('button')].map(button=>button.textContent.trim()).join(' | ');
    item.click();
    return '';
  })()`);
  assert.equal(clicked,'',`Open ${name}`);
  await ui.until(query(selector));
  await render();
};
const selectLanguage = language => ui.ev(`(() => {
  const select = document.querySelector('.local-settings-dialog select');
  select.value = ${JSON.stringify(language)};
  select.dispatchEvent(new Event('change', { bubbles: true }));
})()`);
const close = async (surface,button='header button:last-of-type') => {
  await click(`${surface} ${button}`);
  await render();
};
async function checkDialog(id,name,surface,button) {
  try { await open(id,name,surface); await scan(surface,name); await close(surface,button); }
  catch (error) { findings[name] = [String(error).slice(0,340)]; }
}
try {
  await ui.until(query('.editor-toolbar'));
  await scan('#root','Editor initial state');
  for (const id of ['workspace','instance','file','edit','view','tools']) {
    await menu(id);
    await scan(`#toolbar-menu-${id}`,`Menu: ${id}`);
    await click(`[data-menu-trigger="${id}"]`);
  }
  await open('workspace','Local Settings','.local-settings-dialog');
  await scan('.local-settings-dialog','Local Settings');
  await selectLanguage('zh-CN');
  await ui.until('document.querySelector(".local-settings-dialog").textContent.includes("本地配置") && document.documentElement.lang === "zh-CN"');
  await selectLanguage('en-US');
  await ui.until('document.querySelector(".local-settings-dialog").textContent.includes("Local Settings") && document.documentElement.lang === "en-US"');
  // Changing the persisted preference in a sibling window must refresh this window.
  await ui.ev(`(() => {
    const sibling = document.createElement('iframe');
    sibling.hidden = true;
    document.body.append(sibling);
    sibling.contentWindow.localStorage.setItem('jsbsim-language', 'zh-CN');
    sibling.remove();
  })()`);
  await ui.until('document.documentElement.lang === "zh-CN" && document.querySelector(".editor-toolbar").textContent.includes("文件")');
  await selectLanguage('en-US');
  await ui.until('document.documentElement.lang === "en-US"');
  await scan('.local-settings-dialog', 'Local Settings after switching');
  await close('.local-settings-dialog');
  await open('workspace','Simulation','.sim-config-overlay');
  for (const [scope, count] of [['System Parameters', 4], ['Instance Parameters', 8]]) {
    await ui.ev(`[...document.querySelectorAll('.sim-config-scope-tabs button')]
      .find(button => button.textContent.trim() === ${JSON.stringify(scope)}).click()`);
    const configTabs = await ui.ev("[...document.querySelectorAll('.sim-config-layout nav button')].map(button => button.textContent.trim())");
    assert.equal(configTabs.length, count);
    for (const [index, name] of configTabs.entries()) {
      await ui.ev(`document.querySelectorAll('.sim-config-layout nav button')[${index}].click()`);
      await render();
      await scan('.sim-config-overlay', `Simulation configuration: ${name}`);
    }
  }
  await close('.sim-config-overlay');
  await checkDialog('workspace','Models','.library-modal','.wizard-close');
  await checkDialog('file','New Wizard','.wizard-modal','.wizard-close');
  await checkDialog('file','Pull Model from Simulator','.model-pull-dialog');
  await checkDialog('tools','User Guide','.j23-guide-dialog');
  await checkDialog('tools','Simulator Files','.usb-fm','button[aria-label*="Close"]');
  await checkDialog('tools','NuttX NSH Console','.nsh-console-overlay');
  await checkDialog('tools','Serial & Network Assistant','.serial-assistant-overlay','button[aria-label^="Close"]');
  await checkDialog('tools','Telemetry Recording','.telemetry-record-panel','.telemetry-record-heading button');
  await checkDialog('tools','AI Voice Control','.voice-assistant','button[aria-label^="Close"]');
  try {
    await open('tools','PX4 Toolbox','.px4-toolbox-overlay');
    for (const tab of ['parameters','logs','messages','nsh','testing','identification','sitl','firmware','forwarding']) {
      await click(`#px4-tab-${tab}`);
      await render();
      await scan('.px4-toolbox-overlay',`PX4 Toolbox: ${tab}`);
    }
    await click('#px4-tab-testing');
    await click('.ft-rail button:nth-child(2)');
    await click('[data-block="b3"] .ft-pick');
    await scan('.flight-test', 'Flight test library and block inspector');
    await close('.px4-toolbox-overlay','button[aria-label="Close PX4 Toolbox"]');
  } catch (error) { findings['PX4 Toolbox'] = [String(error).slice(0,340)]; }
  await checkDialog('workspace','Log Center','.log-center');
  await open('workspace','Multi-Aircraft','.multi-sim-page');
  await scan('#root','Multi-Aircraft workspace');
  await click('.fleet-list-card[aria-label^="Instance 02,"]');
  await ui.until(query('.fleet-list-action.remove:not(:disabled)'));
  const confirmation = await ui.ev(`(() => {
    const confirm = window.confirm;
    let message = '';
    window.confirm = value => { message = value; return false; };
    try { document.querySelector('.fleet-list-action.remove').click(); }
    finally { window.confirm = confirm; }
    return message;
  })()`);
  assert.match(confirmation, /^Delete slot 02\?/);
  assert.doesNotMatch(confirmation, /\p{Script=Han}/u, 'English slot confirmation');
  assert.ok(await ui.ev('Boolean(' + query('.fleet-list-card[aria-label^="Instance 02,"]') + ')'), 'Cancel keeps the slot');
  await click('.multi-sim-view-tabs button:nth-child(2)');
  await click('.multi-sim-initial summary');
  await click('.multi-sim-hil summary');
  await scan('.multi-sim-detail', 'Fleet instance and HIL settings');
  await open('workspace','Flight Scene','.scene-toolbar');
  await click('.scene-more summary');
  await scan('#root','Flight Scene workspace');
} catch(error) {
  findings.unexpected = [String(error).slice(0,520)];
} finally {
  await ui.close();
}

const failures = Object.entries(findings).filter(([, messages]) => messages.length);
assert.deepEqual(failures, [], 'English UI must use English for app labels, titles and prompts');
console.log(`English UI verified across ${Object.keys(findings).length} surfaces.`);
