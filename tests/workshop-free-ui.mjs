import { strict as assert } from 'node:assert';
import { writeFile, readFile, mkdtemp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { unzipSync, strFromU8 } from 'fflate';
import { Matrix4, Vector3 } from 'three';
import { selectProject } from './support/workshop-project.mjs';
import { uiBrowser } from './support/ui-browser.mjs';

const out = await mkdtemp(join(process.argv[2] || tmpdir(), 'free-'));
console.log('Export directory:', out);
const ui = await uiBrowser("location.replace('/workshop.html?assembly=voliro_t')", {
  port: 5293,
  width: 1540,
  height: 960,
  graphics: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
});
const { ev, send, click, until } = ui;
const names = {
  f450: 'F450_PX4',
  quad: 'WorkshopQuad',
  voliro_t: 'WorkshopVoliroT',
  w6: 'WorkshopW6',
  arm: 'WorkshopArm',
};
const keys = {
  voliro_t: 'workshop.voliro_t.v1',
  w6: 'workshop.w6.v1',
  arm: 'workshop.arm.v1',
  quad: 'workshop.assembly.v1',
  f450: 'workshop.f450.parts.v1',
};
async function shot(id) {
  await ev('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
  await writeFile(join(out, id + '.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
}
async function exported(id) {
  const name = names[id],
    f450 = id === 'f450';
  const file = join(out, name + (f450 ? '.assembly.json' : '.zip'));
  await ev("$('review').click();$('" + (f450 ? 'exportMapping' : 'saveModel') + "').click()");
  for (let n = 0; n < 250 && !existsSync(file); n++) await new Promise(r => setTimeout(r, 60));
  assert.ok(existsSync(file), await ev("$('syncReport').textContent"));
  await ev("$('mapClose').click()");
  if (f450) return JSON.parse(await readFile(file, 'utf8'));
  const archive = unzipSync(await readFile(file));
  const snapshot = JSON.parse(strFromU8(archive['assembly.json']));
  if (id === 'voliro_t' || id === 'w6') {
    const bytes = archive['aircraft/' + name + '/visual/' + name + '.glb'];
    const len = Buffer.from(bytes).readUInt32LE(12);
    const doc = JSON.parse(strFromU8(bytes.slice(20, 20 + len)));
    // Check physical size and position after all parent transforms, including W6's hip height.
    const transforms = new Map();
    function visit(index, parent) {
      const node = doc.nodes[index];
      const transform = node.matrix ? parent.clone().multiply(new Matrix4().fromArray(node.matrix)) : parent;
      if (node.name) transforms.set(node.name, transform);
      for (const child of node.children ?? []) visit(child, transform);
    }
    for (const index of doc.scenes[doc.scene].nodes) visit(index, new Matrix4());
    for (const { id, pose } of snapshot.members) {
      const world = transforms.get('workshop-piece-' + id);
      assert.ok(world);
      const [x, y, z] = pose.position;
      const expected = new Vector3(x, z, -y).multiplyScalar(0.001);
      assert.ok(new Vector3().setFromMatrixPosition(world).distanceTo(expected) < 1e-7);
      assert.ok(Math.abs(new Vector3().setFromMatrixScale(world).x - 0.001) < 1e-8);
    }
    assert.ok(doc.nodes.some(n => n.name?.startsWith('workshop-lidar-')));
    assert.ok(doc.nodes.some(n => n.name === 'workshop-product-AK80-9' && n.children.length > 3));
  }
  return snapshot;
}
try {
  await until("document.querySelector('#vt-massKg')");
  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: out });
  await ev(`window.$=id=>document.getElementById(id);
 window.field=(id,v,type='change')=>{const e=$(id);e.value=v;e.dispatchEvent(new Event(type,{bubbles:true}))};
 window.items=()=>{const data=JSON.parse(localStorage.getItem((${JSON.stringify(keys)})[document.body.dataset.project]));return data?.frame?.items ?? data?.additions ?? data ?? []};
 window.tab=n=>$('lt').children[n].click();
 window.lookup=name=>{tab(0);field('library-query',name,'input')};
 window.machine=s=>$('machining').firstElementChild.shadowRoot.querySelector(s);`);
  const expected = new Map();
  let referenceMasses;
  await ev("lookup('装配工程')");
  const projectNames = await ev("[...$('library-results').querySelectorAll('.entry')].map(row=>row.dataset.part)");
  assert.deepEqual(projectNames.sort(), Object.values(names).sort());
  await click("$('library-results').querySelector('[data-part=WorkshopW6] .fav')");
  await shot('models');
  await click("$('library-results').querySelector('[data-part=F450_PX4] .choose')");
  await until("$('info').querySelector('[data-project=f450]')");
  assert.equal(await ev("!!$('installMass')"), false);
  await click("$('info').querySelector('[data-project=f450]')");
  await until("document.body.dataset.project==='f450' && $('addTube')");
  await ev("tab(0);$('library-tabs').querySelector('[data-tab=favorites]').click()");
  assert.equal(await ev("$('library-results').querySelector('.entry').dataset.part"), 'WorkshopW6');
  await ev("$('library-tabs').querySelector('[data-tab=recent]').click()");
  assert.equal(await ev("$('library-results').querySelector('.entry').dataset.part"), 'F450_PX4');
  await ev('tab(1)');
  for (const [id, name] of Object.entries(names)) {
    console.log('Starting', id);
    await selectProject(ui, id);
    await until("$('addTube') && $('viewport').querySelector('canvas')?.width>300");
    const base = id === 'quad' ? 38 : 0;
    assert.equal(await ev('items().length'), base);
    await click("$('addTube')");
    await until("$('member-length') && !$('mountPanel').hidden");
    await ev("field('member-p0',83);field('member-p1',15);field('member-p2',90);field('member-r2',20)");
    assert.deepEqual(await ev('items().at(-1).position'), [83, 15, 90]);
    const handle = await ev(`(()=>{
     const g=$('mountAxes').querySelector('[data-axis="0"]'),l=g.querySelector('line'),b=g.querySelector('circle').getBoundingClientRect();
     return [b.x+b.width/2,b.y+b.height/2,(l.x2.baseVal.value-l.x1.baseVal.value)*.2,(l.y2.baseVal.value-l.y1.baseVal.value)*.2];
    })()`);
    const [x, y, dx, dy] = handle;
    for (const [type, buttons] of [
      ['mousePressed', 1],
      ['mouseMoved', 1],
      ['mouseReleased', 0],
    ])
      await send('Input.dispatchMouseEvent', {
        type,
        button: 'left',
        buttons,
        clickCount: 1,
        x: x + (type === 'mousePressed' ? 0 : dx),
        y: y + (type === 'mousePressed' ? 0 : dy),
      });
    const changed = await ev('items().at(-1).position[0]');
    assert.ok(changed > 84 && changed < 170, id + ' dragged to ' + changed);
    await click("$('member-rotate')");
    assert.equal(await ev("$('mountAxes').querySelectorAll('g[data-axis]').length"), 3);
    await click("$('member-clamp')");
    assert.equal(await ev('items().at(-1).parent'), base + 1);
    await click("$('member-copy')");
    await click("$('member-delete')");
    assert.equal(await ev('items().length'), base + 2);
    await click("$('recoverPiece')");
    assert.equal(await ev('items().length'), base + 3);
    await ev(
      "$('member-delete').click();field('member-picker', $('member-picker').options[" +
        base +
        "].value);$('member-delete').click()",
    );
    assert.equal(await ev('items().at(-1).parent ?? null'), null);
    assert.deepEqual(await ev('items().at(-1).position'), [changed, 15, 90]);
    await ev("$('recoverPiece').click()");
    assert.equal(await ev('items().at(-1).parent'), base + 1);
    await ev("lookup('Livox Mid-360')");
    await until("$('library-results').querySelector('[data-sensor-add=lidar]')");
    await click("$('library-results').querySelector('[data-sensor-add=lidar]')");
    await until("$('sensor-guide')");
    await ev("field('member-parent'," + (base + 1) + ');document.querySelector(\'[data-snap="1"]\').click()');
    assert.equal(await ev('items().at(-1).parent'), base + 1);
    await ev("tab(1);$('member-move').click(); $('mountPanel').querySelectorAll('button')[1].click()");
    await shot(id);
    assert.ok(await ev("$('lib').scrollWidth <= $('lib').clientWidth + 1"), id + ' tree width');
    assert.ok(
      await ev("(()=>{const s=getComputedStyle($('sensor-guide'));return s.color!==s.backgroundColor})()"),
      id + ' sensor guide contrast',
    );
    await ev("lookup('ISO4762-M3x10')");
    await until("$('library-results').querySelector('[data-add-part]')");
    await click("$('library-results').querySelector('[data-add-part]')");
    assert.equal(await ev('items().at(-1).kind'), 'fastener');
    await ev("lookup('P6C');$('library-results').querySelector('.choose').click()");
    await until(
      "(()=>{const b=$('installMass'),r=b?.getBoundingClientRect();return $('catdlg').open && r && b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()",
    );
    await click("$('installMass')");
    assert.equal(await ev('items().at(-1).kind'), 'catalog');
    // The quad starts on its fitted centre plate. Use identical stock across projects.
    await ev(`$('openMachining').click();
      {const target=machine('#sl-target');target.value='2';target.dispatchEvent(new Event('change',{bubbles:true}))}
      for(const [dimension,value] of [['w',160],['h',110],['t',2]]) {
        const input=machine('[data-spec='+dimension+']');
        input.value=value;
        for(const type of ['input','change'])input.dispatchEvent(new Event(type,{bubbles:true}));
      }
      machine('[data-lib=apply]').click();machine('#commit-job').click()`);
    assert.ok(await ev("!$('machining').open && items().at(-1).kind==='plate'"), id + ' stock');
    await ev("tab(1);field('q','Mid-360','input')");
    assert.ok(await ev("$('lib').innerText.includes('Mid-360')"), id + ' searchable');
    await ev("field('q','','input');$('bt').children[2].click()");
    assert.ok(await ev("/34\\.60? g/.test(document.querySelector('.bottom').innerText)"), id + ' Pixhawk mass');
    if (id !== 'f450') {
      await ev("$('inspectBinding').click()");
      await until("$('partList').querySelector('[data-binding=\"member-" + (base + 7) + '"]\')');
      await ev("$('partList').querySelector('[data-binding=\"member-" + (base + 7) + '"]\').click()');
      await until("!$('mapping').open && $('editMachining')");
    }
    await ev("lookup('AK80-9')");
    await click("$('library-results').querySelector('[data-add-part=AK80-9]')");
    assert.equal(await ev('items().at(-1).ref.part'), 'AK80-9');
    assert.equal(await ev('items().at(-1).grams'), 490);
    const snapshot = await exported(id);
    const saved = await ev('items()');
    assert.equal(saved.length, base + 7);
    expected.set(id, saved);
    assert.deepEqual(snapshot.assembly?.frame?.items ?? snapshot.assembly?.additions ?? snapshot.additions, saved);
    assert.equal(snapshot.members.length, saved.length);
    const masses = snapshot.members.slice(base).map(row => row.grams);
    referenceMasses ??= masses;
    assert.deepEqual(masses, referenceMasses, id + ' part masses');
    if (id === 'f450') assert.ok(Math.abs(snapshot.addedMassKg * 1000 - masses.reduce((m, g) => m + g, 0)) < 1e-6);
    if (id === 'voliro_t' || id === 'w6') {
      const row = id === 'voliro_t' ? 'vt-gear' : 'row-2';
      await ev("$('" + row + "').querySelector('input').click()");
      assert.ok(await ev("$('saveModel').disabled"));
    }
    assert.deepEqual(ui.errors, []);
    console.log('Passed', name);
  }
  for (const [id, saved] of expected) {
    console.log('Restoring', id);
    await selectProject(ui, id);
    await until("$('addTube') && $('viewport').querySelector('canvas')?.width>300");
    assert.deepEqual(await ev('items()'), saved);
    if (id === 'voliro_t' || id === 'w6') {
      assert.ok(await ev("$('saveModel').disabled"), id + ' incomplete draft');
      await ev("$('vt-all').click()");
      assert.ok(await ev("!$('saveModel').disabled"));
    }
    await ev("tab(1);field('q','Mid-360','input');$('lib').querySelector('.piece:not([hidden])').click()");
    assert.ok(await ev("!!$('sensor-guide')"), id);
    await ev("$('reset').click()");
    assert.equal(await ev('items().length'), id === 'quad' ? 38 : 0);
  }
  assert.deepEqual(ui.errors, []);
  console.log('All projects passed free assembly, transform drag, hierarchy, undo, library, export and recovery.');
} catch (error) {
  await shot('failure').catch(() => {});
  console.log(JSON.stringify(ui.errors).slice(-1500));
  throw error;
} finally {
  await ui.close();
}
