import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';
import { selectProject } from './support/workshop-project.mjs';

// Enter on a non-quad project. The document, catalog, and inspector must survive every change.
const ui = await uiBrowser("location.replace('/workshop.html?assembly=voliro_t')", {
  port: 5284, width: 1450, height: 914, graphics: ['--enable-unsafe-swiftshader'],
});
const { ev, until, click } = ui;
try {
  await until("document.getElementById('vt-massKg')");
  await ev(`
    window.$=id=>document.getElementById(id);
    window.shell=['project','library-sidebar','library','lib','middle','viewport','inspector','bt','mapping'].map($);
    window.setInput=(id,v)=>{const el=$(id);el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};
  `);
  assert.deepEqual(await ev("[...$('project').options].map(o=>o.value)"), ['quad','arm','voliro_t','w6','f450']);
  assert.ok(await ev("!$('leftbottom') && !$('back')"));
  await ev("setInput('vt-massKg',5.25); $('play').click()");
  for (const [id, query] of [['w6','后髋'],['f450','前指'],['arm','夹爪'],['quad','桨叶'],['voliro_t','M5']]) {
    await selectProject(ui,id);
    await until("$('viewport').querySelector('canvas')?.width>300 && $('bt').children.length>3");
    assert.ok(await ev("shell.every(el=>$(el.id)===el) && $('viewport').querySelectorAll('canvas').length===1"),id);
    assert.ok(await ev("!document.body.innerText.includes('返回原装配') && $('openCat').offsetWidth>0"), id);
    await click("$('lt').children[1]");
    await ev(`setInput('q','${query}')`);
    assert.ok(await ev(`$('lib').innerText.includes('${query}')`),id);
    await click("$('bt').children[2]");
    assert.ok(await ev("document.querySelector('.bottom').innerText.trim().split('\\n').length>4"),id);
    await click("$('bt').children[0]");
    await click("$('lt').children[0]");
    await ev("setInput('library-query','Livox Mid-360')");
    await until("$('library-results').querySelector('.choose')");
    await click("$('library-results').querySelector('.choose')");
    await until("$('catdlg').open && $('info').innerText.includes('Mid-360')");
    assert.ok(await ev("$('info').querySelector('.bigbtn') && $('library-results').querySelector('[data-sensor-add]')"));
    await click("$('closeCat')");
    await click("$('review')");
    await until("$('mapping').open && $('syncRows').children.length>1");
    await click("$('mapClose')");
    if (id === 'arm') await ev("setInput('s1',62)");
    if (id === 'quad') await ev("setInput('s1',37)");
    if (id === 'w6') await ev("setInput('height',257)");
  }
  assert.equal(await ev("$('vt-massKg').value"),'5.25');
  for (const [id, field, expected] of [['arm','s1','62'],['w6','height','257'],['quad','s1','37']]) {
    await selectProject(ui,id);
    assert.equal(await ev(`$('${field}').value`),expected);
  }
  assert.deepEqual(ui.errors,[]);
  console.log('All five projects share a persistent workshop, searchable tree, catalog and inspector. Drafts are isolated.');
} finally { await ui.close(); }
