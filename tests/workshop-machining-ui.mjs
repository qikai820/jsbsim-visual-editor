import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';
import { uiBrowser } from './support/ui-browser.mjs';
const ui = await uiBrowser(
  `
  import {createRoot} from 'react-dom/client'
  import WorkshopHost from './src/workshop/WorkshopHost'
  document.body.style='margin:0'
  document.querySelector('#root').style='display:flex;height:100vh'
  createRoot(document.querySelector('#root')).render(<WorkshopHost active toolbarHost={null}/>)
`,
  {
    setup: `window.saved=[];window.isTauri=true;window.__TAURI_INTERNALS__={invoke:async (cmd,req)=>{window.saved.push(req);return 'ok'}};`,
    port: 5269,
    width: 1420,
    height: 860,
    graphics: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
  },
);
const { ev, until, send } = ui;
async function shot(name) {
  if (!process.env.WORKSHOP_SHOTS) return;
  await ev('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
  const { data } = await send('Page.captureScreenshot');
  await writeFile(process.env.WORKSHOP_SHOTS + '/' + name + '.png', Buffer.from(data, 'base64'));
}
try {
  await until('saved.length');
  await ev(`window.w=document.querySelector('iframe').contentWindow;
 window.$=s=>w.document.querySelector(s);
 window.m=s=>$('#machining').firstElementChild.shadowRoot.querySelector(s);
 window.c=s=>{const e=m(s);if(!e||e.disabled)throw Error(s+' unavailable');e.click()};
 window.go=key=>c('[data-go="'+key+'"]');
 window.lib=key=>c('[data-lib="'+key+'"]');
 window.set=(s,v)=>{const e=m(s);e.value=v;for(const type of ['input','change'])e.dispatchEvent(new w.Event(type,{bubbles:true}))};
 window.frame=()=>JSON.parse(localStorage.getItem('workshop.assembly.v1')).frame;
 window.sent=()=>JSON.parse(saved.at(-1).files['assembly.json']);
 window.check=()=>{if($('#machining').open)throw Error(m('#machining-summary').textContent)};
 window.before=JSON.stringify(frame());`);
  await ev(`$('[data-kind=plate]').click();$('[data-add-part=PLATE-UPPER]').click()`);
  await until("m('#sl-current')?.textContent.includes('上中心板')");
  await shot('stock');
  await ev("lib('pair0')");
  assert.equal(await ev("m('[data-lib=apply]').disabled"), true);
  await ev(
    "lib('blank');lib('mat1');set('[data-spec=w]',123.4);set('#sl-label','我的板');lib('save');lib('apply');go('hole');go('place');go('undo');go('redo')",
  );
  await shot('board');
  await ev("go('feature-1');go('draw')");
  const [cx, cy] = await ev(
    `(()=>{const r=m('#wm-model').getBoundingClientRect(),f=document.querySelector('iframe').getBoundingClientRect();return [f.left+r.left+r.width/2,f.top+r.top+r.height/2]})()`,
  );
  for (const [dx, dy] of [
    [-122, -98],
    [97, -98],
    [121, -45],
    [122, 90],
    [-122, 90],
  ]) {
    for (const type of ['mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', { type, x: cx + dx, y: cy + dy, button: 'left', clickCount: 1 });
  }
  await ev("go('finish')");
  assert.equal(await ev("m('[data-go=outline2]').getAttribute('aria-pressed')"), 'true');
  await shot('custom');
  const dxf = await ev(`window.dxf=null;
    w.HTMLAnchorElement.prototype.click=function(){window.dxf=fetch(this.href).then(r=>r.text())};
    c('#export-job');window.dxf`);
  assert.ok(dxf.includes('OUTLINE') && dxf.includes('CIRCLE') && dxf.includes('EOF'));
  await ev("c('#cancel-job')");
  assert.equal(await ev('JSON.stringify(frame())===before'), true);
  await ev(
    "$('#openMachining').click();lib('load0');lib('blank');lib('apply');go('hole');go('place');c('#commit-job');check()",
  );
  assert.deepEqual(
    await ev('(()=>{const p=frame().items.at(-1).plate;return [p.w,p.mat,p.features.length]})()'),
    [123.4, 1, 1],
  );
  await until("sent().assembly.frame.items.at(-1).kind==='plate'");
  await ev(
    "$('#editMachining').click();go('slot');set('[data-key=fy]',18);go('place');c('#commit-job');check()",
  );
  assert.equal(await ev('frame().items.at(-1).plate.features.length'), 2);
  await ev("$('#undoMachining').click();$('#editMachining').click();go('stock0');set('[data-key=px]',150)");
  await shot('center');
  await ev("c('#commit-job');check()");
  assert.deepEqual(
    await ev('[frame().plates.upper.features[0].x,frame().plates.lower.features[0].x]'),
    [75, 75],
  );
  await shot('assembly');
  await ev("$('#undoMachining').click()");
  assert.equal(await ev('!!frame().plates'), false);
  await ev(
    `$('#openMachining').click();lib('mat2');set('[data-spec=stock]',800);set('[data-spec=l]',280);lib('apply');go('hole');set('[data-key=fy]',30);m('[data-key=both]').click();go('place');go('slot');set('[data-key=fx]',160);go('place');go('top')`,
  );
  await shot('tube');
  const file = await ev(`
   window.files=[];
   w.HTMLAnchorElement.prototype.click=function(){
     files.push(fetch(this.href).then(r=>r.arrayBuffer()).then(ab=>Array.from(new Uint8Array(ab))));
   };
   c('#export-job');files[0]`);
  const entries = unzipSync(new Uint8Array(file));
  assert.match(strFromU8(entries['holes.csv']), /22,1,800,280,径向孔 1,84,30,4.2,,2/);
  assert.match(strFromU8(entries['outer-surface.dxf']), /ZERO_DEG/);

  await ev("c('#commit-job');check()");
  await until('sent().assembly.frame.items.some(t=>t.machining)');
  assert.deepEqual(
    await ev(
      '(()=>{const t=frame().items.find(t=>t.machining);return [t.spec.length,t.machining.stock,t.machining.features[0].both,t.machining.features.length]})()',
    ),
    [280, 800, true, 2],
  );
  await ev('window.n=saved.length;w.location.reload()');
  await until('saved.length>n');
  await ev(
    `$('[data-kind=tube]').click();$('#library-heading .open-stock').click();lib('mat3');lib('pair9');lib('value5');lib('apply');c('#commit-job');check()`,
  );
  assert.deepEqual(
    await ev(
      '(()=>{const p=frame().items.at(-1);return [p.spec.tube,p.spec.diameter,p.spec.wall,p.spec.length]})()',
    ),
    ['AL6061-T6', 25, 1.5, 1000],
  );
  assert.equal(await ev('frame().items.find(t=>t.machining?.features.length).machining.features.length'), 2);
  await ev("$('#editMachining').click();go('lib');lib('remove0');lib('confirm');c('#cancel-job')");
  assert.equal(await ev("JSON.parse(localStorage.getItem('workshop.stock.v1')).length"), 0);
  assert.equal(await ev('frame().items.find(t=>t.kind==="plate").plate.w'), 123.4);
  await send('Emulation.setDeviceMetricsOverride', {
    width: 903,
    height: 557,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await until('w.innerWidth===903');
  await ev("$('#openMachining').click()");
  await shot('compact');
  assert.ok(await ev("m('#wk-machine').scrollWidth<=$('#machining').clientWidth+1"));
  await ev("lib('apply')");
  await shot('compact-job');
  assert.ok(await ev("m('#commit-job').getBoundingClientRect().bottom<=w.innerHeight"));
  await ev("c('#cancel-job')");
  assert.deepEqual(ui.errors, []);
  console.log(
    'Stock selection, local presets, apply/cancel, undo, linked plates, tube cutting and host reload passed',
  );
} catch (e) {
  await shot('error');
  console.log(ui.errors.map((x) => x.exception?.description).slice(-3));
  throw e;
} finally {
  await ui.close();
}
