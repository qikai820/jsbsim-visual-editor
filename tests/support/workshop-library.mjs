import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';

const packs = new URL('../../client/src/workshop/parts/', import.meta.url);
const readPack = async (name) => JSON.parse(await readFile(new URL(name, packs), 'utf8'));

export async function checkPartsLibrary({ ev, until }, resize) {
  const files = (await readdir(packs)).filter(
    (name) => name.endsWith('.parts.json') && name !== 'example.parts.json',
  );
  const parts = (await Promise.all(files.map(readPack))).flatMap((pack) => pack.parts);
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL('fastenerPack.ts', packs))],
    bundle: true, format: 'esm', write: false,
  });
  const { fastenerPack } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
  parts.push(...fastenerPack.parts);
  parts.push(...['WorkshopQuad','WorkshopArm','WorkshopVoliroT','WorkshopW6','F450_PX4'].map(id=>({id,kind:'aircraft'})));
  const ids = parts.map((p) => p.id).sort();
  await ev(`window.tiles=$('library-categories');
    window.tile=kind=>tiles.querySelector('[data-kind="'+kind+'"]').click();
    window.rows=$('library-results');
    window.libTab=key=>$('library-tabs').querySelector('[data-tab="'+key+'"]').click();
    window.entries=()=>[...rows.querySelectorAll('.entry')].map(e=>e.dataset.part);`);
  await until("[...tiles.querySelectorAll('img')].every(img=>img.naturalWidth>0)");
  const kinds = new Set(parts.map((p) => (p.kind === 'gps' ? 'gnss' : p.kind)));
  assert.equal(await ev('tiles.children.length'), kinds.size + 1);
  const [visibleHeight, contentHeight] = await ev('[tiles.clientHeight, tiles.scrollHeight]');
  assert.ok(visibleHeight > 0 && contentHeight <= visibleHeight + 1, `Category grid (${contentHeight}px) fits in ${visibleHeight}px`);
  await ev("tile('all')");
  assert.equal(await ev('entries().length'), 48);
  // Check the actual IDs on every page, independent of the counts displayed by the UI.
  await ev(`window.allPages=() => {
    const ids = entries();
    while (!$('library-next').disabled && ids.length < ${ids.length}) {
      $('library-next').click();
      ids.push(...entries());
      if (!entries().length) break;
    }
    return ids.sort();
  }`);
  const all = await ev('allPages()');
  assert.deepEqual(all, ids);
  assert.ok(await ev("$('library-next').disabled"));
  await ev(`$('library-prev').click();set('library-page',2);
    rows.scrollTop=100;$('lt').children[1].click()`);
  assert.ok(await ev("$('lib').clientHeight>0 && rows.clientHeight===0"));
  await ev("$('lt').children[0].click()");
  assert.ok(await ev("rows.scrollTop===100 && $('library-page').value==='2'"));
  await ev(`$('library-heading').firstElementChild.click();$('library-toggle').click()`);
  assert.ok(await ev('tiles.clientWidth>0 && rows.clientWidth>0'));
  const categories = await ev(`[...tiles.children].slice(1).map(button=>{
    button.click();
    return [button.dataset.kind, allPages()];
  })`);
  for (const [kind, actual] of categories) {
    const expected = parts.filter((p) => (p.kind === 'gps' ? 'gnss' : p.kind) === kind);
    assert.deepEqual(actual, expected.map((p) => p.id).sort(), kind);
  }
  assert.deepEqual(categories.flatMap(([, items]) => items).sort(), ids);
  await ev("tile('motor')");
  await ev("set('library-brand','T-Motor');set('library-use','固定翼')");
  const motors = parts.filter(
    (p) => p.kind === 'motor' && p.vendor === 'T-Motor' && p.parameters.airframe_use?.includes('固定翼'),
  );
  assert.deepEqual(await ev('entries().sort()'), motors.map((p) => p.id).sort());
  await ev(`$('library-density').click()`);
  assert.equal(await ev("rows.querySelector('.pic').clientWidth"), 0);
  await ev(`$('library-density').click();tile('prop');set('library-page',99999)`);
  assert.ok(await ev("$('library-next').disabled && Number($('library-page').value)>1"));
  const last = await ev(`rows.lastElementChild.dataset.part`);
  await ev("rows.lastElementChild.querySelector('.choose').click()");
  assert.ok(
    await ev(`$('catdlg').open && $('category').value==='螺旋桨' && $('catalog-next').disabled
    && $('items').lastElementChild.classList.contains('active')`),
  );
  assert.equal(await ev("$('info').querySelector('h2').textContent"), parts.find((p) => p.id === last).model);
  await ev(`$('closeCat').click();libTab('recent')`);
  assert.deepEqual(await ev('entries()'), [last]);
  await ev(`libTab('favorites')`);
  assert.deepEqual(await ev('entries()'), []);
  await ev(`set('library-query','PJN 12×6','input')`);
  assert.ok(await ev("rows.textContent.includes('PJN 12x6')"));
  await ev(`set('library-query','AK80-9','input');rows.querySelector('.fav').click();libTab('favorites')`);
  assert.equal(await ev('entries().length'), 1);
  assert.ok(await ev("rows.textContent.includes('AK80-9') && !!rows.querySelector('.fav.mark')"));
  await ev(`tile('tube')`);
  assert.ok(await ev(`!!rows.querySelector('[data-add-part="AL6061-T6"]')`));
  await ev(`tile('connector')`);
  assert.ok(await ev(`!!rows.querySelector('[data-add-part="CLAMP-PA6"]')`));
  await ev(`tile('wire')`);
  assert.equal(await ev("$('library-heading').querySelector('strong').textContent"), '线材');
  await ev(`set('library-query', '镀镍 22 AWG', 'input')`);
  assert.deepEqual(await ev('entries()'), ['Thermax-M22759-23-22']);
  await ev(`rows.querySelector('.choose').click()`);
  assert.equal(await ev("$('category').value"), '线材');
  assert.equal(await ev("$('info').querySelector('h2').textContent"), 'M22759/23-22');
  assert.match(await ev("$('info').textContent"), /镀镍高强度铜合金.*PTFE.*\+260.*5\.39/s);
  assert.ok(await ev("$('info').querySelector('a[href$=\"M22759.pdf#page=9\"]') !== null"));
  await ev(`set('packname','workshop.aircraft-wires');set('cquery','硅胶线 14AWG','input')`);
  assert.equal(await ev("$('items').children.length"), 1);
  assert.equal(await ev("$('info').querySelector('h2').textContent"), '2616/14');
  await ev(`$('closeCat').click()`);
  const example = await readPack('example.parts.json');
  example.parts[0].kind = 'test-fixture';
  example.parts[0].category = '自定义夹具';
  await ev(`$('openCat').click();
    (()=>{ const data = new w.DataTransfer();
      data.items.add(new w.File([${JSON.stringify(JSON.stringify(example))}], 'fixture.parts.json'));
      $('pickfile').files=data.files;
      $('pickfile').dispatchEvent(new w.Event('change'));
    })()`);
  await until("$('cmsg').textContent.includes('导入成功')");
  await ev(`$('closeCat').click();tile('test-fixture')`);
  assert.deepEqual(await ev('entries()'), ['link-180']);
  await ev(`w.document.body.dispatchEvent(new w.KeyboardEvent('keydown', {key:'/', bubbles:true}))`);
  assert.ok(await ev("w.document.activeElement === $('library-query')"));
  await ev(`$('library-query').dispatchEvent(new w.KeyboardEvent('keydown', {key:'Escape', bubbles:true}))`);
  assert.ok(await ev("tiles.clientWidth>0 && !rows.clientWidth && !$('library-query').value"));
  await resize(1100, 720, 1);
  await until('w.innerWidth===1100');
  await ev("$('library-toggle').click()");
  assert.ok(
    await ev(`tiles.clientWidth>0 && rows.clientWidth>0 && $('middle').getBoundingClientRect().left>0
    && Math.abs($('middle').nextElementSibling.getBoundingClientRect().right-w.innerWidth)<1`),
  );
  await ev("$('library-toggle').click()");
  await resize(940, 720, 1);
  await until("w.innerWidth===940 && $('library-drawer').clientWidth>0");
  await ev("$('library-drawer').click();tile('motor')");
  assert.ok(
    await ev("rows.clientWidth>0 && $('library-paging').scrollWidth<=$('library-paging').clientWidth+1"),
  );
  await ev("$('library-drawer').click();libTab('browse')");
  await resize(1440, 900, 1);
  await until('w.innerWidth===1440 && tiles.clientHeight>0');
  console.log(
    'Workshop library verified',
    all.length,
    'parts across',
    Math.ceil(ids.length / 48),
    'pages, filters, details, favorites and import',
  );
}
