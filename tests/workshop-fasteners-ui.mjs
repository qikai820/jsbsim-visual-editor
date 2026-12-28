import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { uiBrowser } from './support/ui-browser.mjs';

const ui = await uiBrowser(`
document.body.style.margin='0';
const frame=document.createElement('iframe');
frame.style='display:block;width:100%;height:100vh;border:0';
frame.src='./workshop.html?toolbar=host';
document.body.append(frame);
window.w=frame.contentWindow;
window.$=id=>w.document.getElementById(id);
window.one=s=>w.document.querySelector(s);
window.click=s=>one(s).click();
window.input=(s,v)=>{const e=one(s);e.value=v;e.dispatchEvent(new w.Event('input',{bubbles:true}))};
window.param=(name,v)=>input('#fastener-form [name='+name+']', v);
window.project=()=>JSON.parse(localStorage.getItem('workshop.assembly.v1'));
window.items=()=>project().frame.items.filter(p=>p.kind==='fastener');
window.custom=()=>JSON.parse(localStorage.getItem('workshop.fasteners.v1')||'[]');
`, {
  port: 5267, width: 1440, height: 900,
  graphics: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
});
const { ev, until, send } = ui;
async function screenshot(name) {
  if (!process.env.WORKSHOP_SCREENSHOT) return;
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(process.env.WORKSHOP_SCREENSHOT + '.' + name + '.png', Buffer.from(data, 'base64'));
}
const ready = () => until('window.w && w.document.body?.classList.contains("work") && one("[data-kind=screw]") && project()');
try {
  await ready();
  await ev(`click('[data-kind=screw]');$('library-use').value='M3';
    $('library-use').dispatchEvent(new w.Event('change'))`);
  assert.ok(await ev(`one('#library-results .entry') && [...$('library-results').children].every(r=>r.textContent.startsWith('M3×'))`));
  await ev(`click('[data-kind=screw]'); click('#library-heading .open-stock')`);
  assert.equal(await ev(`$('fastener-spec').textContent`), 'M3×10 · 内六角圆柱头螺钉');
  await ev(`param('head','十字沉头');param('length_mm',1); click('#fastener-save')`);
  assert.ok(await ev(`$('fastener-dialog').open && $('fastener-error').textContent.includes('总长') && !custom().length`));
  await ev(`param('length_mm',13);param('diameter_mm',4);param('material','不锈钢');param('alias','机臂 <测试>')`);
  assert.deepEqual(await ev(`['head_size_mm','pitch_mm','thread_mm','density_kg_m3'].map(k=>Number(one('[name='+k+']').value))`),
    [7.5, 0.7, 10.8, 7930]);
  await until(`one('#fastener-preview canvas')?.width>100`);
  await screenshot('create');
  await ev(`click('#fastener-save')`);
  assert.ok(await ev(`!$('fastener-dialog').open && custom().length===1 && !items().length &&
    one('#library-results .on').textContent.includes('机臂 <测试>')`));
  await ev(`input('#library-query','内六角 M3 x 10');click('[data-add-part=ISO4762-M3x10]')`);
  await until(`items().length===1 && items()[0].params.length_mm===10`);
  await ev(`input('#library-query','m4*13 不锈钢');click('#library-results .choose')`);
  assert.ok(await ev(`$('catdlg').open && $('category').value==='螺钉' && one('#product-preview canvas') && $('fastener-delete')!==null`));
  await ev(`click('#fastener-actions .outline');click('#fastener-cancel')`);
  await until(`one('#product-preview canvas')?.width>100`);
  await screenshot('detail');
  await ev(`click('#fastener-actions .primary');click('#member-copy');click('#member-clamp');param('length_mm',17);click('#fastener-apply')`);
  await until('items().length===3 && items()[2].params.length_mm===17');
  assert.deepEqual(await ev(`items().map(x=>x.params.length_mm)`), [10,13,17]);
  assert.equal(await ev(`custom()[0].params.length_mm`),13);
  await ev(`click('#member-delete');click('[data-kind=bolt]');click('#library-heading .open-stock');
    param('alias','电机座');param('length_mm',32);click('[name=full]');param('thread_mm',19);
    param('pitch_mm',0);click('#fastener-apply')`);
  assert.ok(await ev(`$('fastener-dialog').open && $('fastener-error').textContent.includes('螺距') && custom().length===1`));
  await ev(`param('pitch_mm',1);click('#fastener-apply');click('#lt button:nth-child(2)')`);
  await until(`items().at(-1).params.thread_mm===19 && $('lib').textContent.includes('电机座')`);
  await screenshot('assembled');
  await ev(`w.location.reload()`);
  await until(`!one('[data-kind=screw]') || !$('fastener-form').onsubmit`);
  await ready();
  assert.equal(await ev('items().length'), 3);
  await ev(`click('#openCat');input('#category','螺栓');input('#propulsion-use','M6');input('#cquery','电机座 M6×32')`);
  assert.equal(await ev(`$('items').children.length`), 1);
  await ev(`(async()=>{
    const clickLink=w.HTMLAnchorElement.prototype.click;
    w.HTMLAnchorElement.prototype.click=function(){window.download=fetch(this.href).then(res=>res.json())};
    click('#exportPack'); w.HTMLAnchorElement.prototype.click=clickLink;
    window.exported=await window.download;
  })()`);
  assert.equal(await ev('exported.parts.length'), 2);
  await ev(`click('#fastener-delete');click('#fastener-delete');click('#closeCat');input('#library-query','电机座')`);
  assert.ok(await ev(`custom().length===1 && !one('#library-results .entry') && items().at(-1).params.alias==='电机座'`));
  await ev(`input('#library-query','M3×10 内六角');click('[data-add-part=ISO4762-M3x10]');
    $('member-parent').value=project().frame.items.find(x=>x.kind==='clamp').id;
    $('member-parent').dispatchEvent(new w.Event('change'));click('[data-snap="1"]')`);
  await until('items().at(-1).parent && items().at(-1).position[0]>0');
  await ev(`click('#lt button:nth-child(2)');click('#clearMembers');click('#clearMembers')`);
  await until('items().length===4 && !items().at(-1).parent');
  await ev(`click('#openCat');input('#vendor','我的规格');click('#fastener-delete');click('#fastener-delete');
    const data=new w.DataTransfer();
    data.items.add(new w.File([JSON.stringify(exported)], 'fasteners.parts.json'));
    $('pickfile').files=data.files;
    $('pickfile').dispatchEvent(new w.Event('change'))`);
  await until(`$('cmsg').textContent.includes('导入成功')`);
  assert.equal(await ev(`$('items').children.length`), 2);
  await ev(`click('#fastener-actions .primary')`);
  await until(`items().at(-1).params.alias==='电机座'`);
  assert.deepEqual(ui.errors, []);
  console.log('Workshop fasteners verified: creation, validation, previews, search, copies, reload, deletion and attachment');
} catch (e) {
  console.error(ui.errors, await ev("w.document.body?.innerText.slice(-850)"));
  await screenshot('error');
  throw e;
} finally {
  await ui.close();
}
