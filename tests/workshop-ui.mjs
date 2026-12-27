import { selectProject } from './support/workshop-project.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { checkPartsLibrary } from './support/workshop-library.mjs';
import { uiBrowser } from './support/ui-browser.mjs';

const setup = `
window.saved=[];
window.isTauri=true;
window.__TAURI_INTERNALS__={invoke:async (cmd,req)=>{
  if(cmd!=='publish_workshop_model')throw new Error(cmd);
  window.saved.push(req); return '同步完成';
}};
`;
const source = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import WorkshopHost from './src/workshop/WorkshopHost';
import {Canvas} from '@react-three/fiber';
import {WorkshopAirframe} from './src/workshop/WorkshopAirframe';
import {FlightSceneFeed} from './src/sim/flightSceneState';
import {encodeOffset,offsetKeys,jointKeys} from './src/workshop/assembly';
import {encodeBoom,structureKeys} from './src/workshop/structure';
import {designId,designKeys} from './src/workshop/construction';
window.showMeasured=()=>{
 const feed=new FlightSceneFeed();
 const assembly=JSON.parse(saved.findLast(s=>s.model==='WorkshopQuad').files['assembly.json']).assembly;
 const properties={'workshop/upper-mm':assembly.upperMm,'workshop/prop-in':17,
   'robot/base/north-m':0,'robot/base/east-m':0,'robot/base/down-m':-1.32};
 designId(assembly.frame).forEach((v,i)=>properties[designKeys[i]]=v);
 assembly.booms.forEach((b,i)=>properties[structureKeys[i]]=encodeBoom(b));
 assembly.offsets.forEach((v,i)=>properties[offsetKeys[i]]=encodeOffset(v));
 const packet={model:'WorkshopQuad',instance_id:'01',tree_generation:1,timestamp:1,pos:[0,0,1.32],att:[0,0,0],state:'paused',properties};
 window.feedback=(angle)=>{
   [0.2,0.4,angle,.008,.017].forEach((v,i)=>properties[jointKeys[i]]=v);
   packet.scene_property_age_ms=Object.fromEntries(Object.keys(properties).map(k=>[k,0]));
   feed.ingest({...packet,timestamp:packet.timestamp+=0.1});
 };
 feedback(-.6);
 const host=document.createElement('div');host.style='position:fixed;inset:0;background:white';document.body.append(host);
 createRoot(host).render(<Canvas onCreated={({scene})=>window.part=name=>scene.getObjectByName('workshop-'+name)}>
   <WorkshopAirframe feed={feed} id="01" model="WorkshopQuad"/>
 </Canvas>);
};
document.body.style='margin:0';
document.querySelector('#root').style='position:relative;display:flex;height:100vh';
const root=createRoot(document.querySelector('#root'));
window.setWorkshop=active=>root.render(<>
  <WorkshopHost active={active}/>
  {!active && <div id="other" style={{flex:1}}/>}
</>);
setWorkshop(true);
`;
const ui = await uiBrowser(source, {
  port: 5251,
  setup,
  width: 1440,
  height: 900,
  graphics: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
});
try {
  const { ev, until, send } = ui;
  await until('saved.length>0');
  await ev(`window.w=document.querySelector('iframe').contentWindow;
 window.$=id=>w.document.getElementById(id);
 window.view=i=>$('mode').children[i].click();
 window.set=(id,v,type='change')=>{$(id).value=v;$(id).dispatchEvent(new w.Event(type))};
 view(0);setWorkshop(false);`);
  // The hidden iframe must keep tracking viewport changes without taking
  // space or input from the foreground workspace (WebKitGTK page zoom).
  await until("document.elementFromPoint(100,100)?.id==='other'");
  const resize = (width, height, deviceScaleFactor) =>
    send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });
  await resize(1609, 877, 1.55);
  await until('w.innerWidth===1609 && w.innerHeight===877');
  await ev('setWorkshop(true)');
  await until("document.elementFromPoint(100,100)?.contentWindow===w && w.document.body.className==='work'");
  await checkPartsLibrary(ui, resize);
  for (const [width, height, scale] of [[1609, 877, 1.55], [1150, 720, 1], [1440, 900, 1]]) {
    await resize(width, height, scale);
    await until(`w.innerWidth===${width} && w.innerHeight===${height}`);
    assert.ok(await ev(`(() => {
      const right=w.document.querySelector('main > aside:last-of-type').getBoundingClientRect();
      const foot=$('foot').getBoundingClientRect();
      return right.width>0 && Math.abs(right.right-w.innerWidth)<1 && Math.abs(foot.bottom-w.innerHeight)<1 &&
        [...$('tools').children].every(b=>parseFloat(w.getComputedStyle(b).fontSize)>0 || b.querySelector('svg')?.clientWidth>0);
    })()`), 'Workshop controls must fit at width ' + width);
  }
  await ev(`$('propChoice').selectedIndex=2;$('propChoice').dispatchEvent(new w.Event('change'));set('s1',52,'input');view(1);set('lenSelect',143);`);
  await until(
    "saved.at(-1).files['engine/WorkshopProp.xml']?.includes('>17</diameter>') && saved.at(-1).files['aircraft/WorkshopQuad/arm.urdf'].includes('-0.143')",
  );
  assert.deepEqual(
    await ev(
      "[w.document.querySelector('#propSelect').selectedIndex,$('num1').innerText,JSON.parse(saved.at(-1).files['assembly.json']).assembly.upperMm]",
    ),
    [2, '52°', 143],
  );
  await ev("view(0);$('tools').querySelector('[data-move]').click()");
  if (process.env.WORKSHOP_SCREENSHOT) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.WORKSHOP_SCREENSHOT + '.move.png', Buffer.from(data, 'base64'));
  }
  for (let i = 0; i < 3; i++) {
    const { x, y, dx, dy } = await ev(`(()=>{
     const g=$('mountAxes').querySelector('[data-axis="${i}"]');
     const l=g.querySelector('line'), c=g.querySelector('circle').getBoundingClientRect();
     const f=document.querySelector('iframe').getBoundingClientRect();
     return {x:f.x+c.x+c.width/2,y:f.y+c.y+c.height/2,
       dx:(+l.getAttribute('x2')-l.getAttribute('x1'))*.11,
       dy:(+l.getAttribute('y2')-l.getAttribute('y1'))*.11};
   })()`);
    const mouse = (type, x, y, buttons) =>
      send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
    await mouse('mousePressed', x, y, 1);
    await mouse('mouseMoved', x + dx, y + dy, 1);
    await mouse('mouseReleased', x + dx, y + dy, 0);
  }
  await until("JSON.parse(saved.at(-1).files['assembly.json']).assembly.offsets[3].every(v=>v>0)");
  const moved = await ev("JSON.parse(saved.at(-1).files['assembly.json']).assembly.offsets[3]");
  console.log('M4 drag (mm)', moved);
  await ev(
    "$('mountPanel').querySelector('select').value='12';$('mountPanel').querySelector('select').dispatchEvent(new w.Event('change'));const xField=$('mountPanel').querySelector('input');xField.value=9;xField.dispatchEvent(new w.Event('change'));$('mountPanel').querySelectorAll('button')[1].click();view(1)",
  );
  await until("saved.at(-1).files['aircraft/WorkshopQuad/arm.urdf'].includes('0 -0.009 -0.143')");
  await ev("set('scrub',6100,'input');view(2)");
  assert.equal(await ev("$('payload').innerText"), '已夹持');
  await ev("view(0);view(1);set('scrub',11000,'input')");
  assert.equal(await ev("$('payload').innerText"), '已放置');
  if (process.env.WORKSHOP_SCREENSHOT) {
    await ev("set('scrub',6000,'input')");
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.WORKSHOP_SCREENSHOT, Buffer.from(data, 'base64'));
  }
  await ev(
    "view(0);$('structureTool').click();set('boom-index',3);set('boom-tube','AL6061-T6');set('boom-tip','CLAMP-PA6');set('boom-length',360,'input');set('boom-wall',1.5,'input');set('boom-diameter',25,'input')",
  );
  await until("JSON.parse(saved.at(-1).files['assembly.json']).assembly.booms[3].diameter===25");
  const metadata = await ev("JSON.parse(saved.at(-1).files['assembly.json'])");
  assert.equal(metadata.assembly.frame.items.find((t) => t.slot === 3).spec.diameter, 25);
  assert.equal(metadata.assembly.booms[0].length, 290);
  assert.ok(metadata.members[15].grams > metadata.members[0].grams);
  await ev("set('boom-wall',0,'input')");
  assert.ok(await ev("$('boom-all').disabled"));
  await ev("set('boom-wall',1.5,'input');$('boom-all').click()");
  await until(
    "JSON.parse(saved.at(-1).files['assembly.json']).assembly.booms.every(b=>b.tip==='CLAMP-PA6'&&b.length===360)",
  );
  if (process.env.WORKSHOP_SCREENSHOT) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.WORKSHOP_SCREENSHOT + '.structure.png', Buffer.from(data, 'base64'));
  }
  await ev(
    "$('openCat').click();set('category','关节电机','input');set('vendor','CubeMars','input');set('cquery','AK80-9','input')",
  );
  assert.equal(await ev("$('items').querySelectorAll('button').length"), 1);
  assert.ok(
    await ev("$('info').textContent.includes('额定转矩 (N·m)') && $('info').textContent.includes('CAN FD')"),
  );
  assert.ok(await ev("$('product-preview').querySelector('canvas').width > 1"));
  await until("$('info').querySelector('.catalog-photo img')?.naturalWidth > 0");
  assert.ok(await ev("$('info').querySelector('.catalog-photo img').alt.includes('AK80-9')"));
  if (process.env.WORKSHOP_SCREENSHOT) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.WORKSHOP_SCREENSHOT + '.joint.png', Buffer.from(data, 'base64'));
  }
  await ev(
    "set('cquery','','input');set('category','舵机','input');set('vendor','Futaba','input');set('cquery','BLS471SV','input')",
  );
  assert.equal(await ev("$('items').querySelectorAll('button').length"), 1);
  assert.ok(
    await ev("$('info').textContent.includes('7.4 V：13.8') && !!$('product-preview').querySelector('canvas')"),
  );
  if (process.env.WORKSHOP_SCREENSHOT) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.WORKSHOP_SCREENSHOT + '.servo.png', Buffer.from(data, 'base64'));
  }
  await ev("$('closeCat').click();$('openCat').click();set('category','螺旋桨','input')");
  assert.ok(await ev("!$('catalog-pages').hidden && !$('catalog-next').disabled"));
  const firstPropeller = await ev("$('items').querySelector('button').textContent");
  await ev("$('catalog-next').click()");
  assert.notEqual(await ev("$('items').querySelector('button').textContent"), firstPropeller);
  await ev("$('catalog-prev').click()");
  assert.equal(await ev("$('items').querySelector('button').textContent"), firstPropeller);
  await ev("set('propulsion-use','固定翼','input');set('vendor','Xoar','input');set('cquery','pjn 12×6','input')");
  assert.equal(await ev("$('items').querySelectorAll('button').length"), 1);
  await until("$('info').querySelector('.catalog-photo img')?.naturalWidth > 0");
  assert.ok(await ev("$('info').querySelector('.catalog-photo img').alt.includes('Xoar PJN') && !!$('product-preview').querySelector('canvas')"));
  assert.ok(await ev("$('info').textContent.includes('PJN 12x6') && $('info').textContent.includes('榉木')"));
  if (process.env.WORKSHOP_SCREENSHOT) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.WORKSHOP_SCREENSHOT + '.aircraft-prop.png', Buffer.from(data, 'base64'));
  }
  await ev("set('cquery','','input');set('category','无刷动力电机','input');set('propulsion-use','固定翼','input');set('vendor','T-Motor','input');set('cquery','AT3520 KV720','input')");
  assert.equal(await ev("$('items').querySelectorAll('button').length"), 1);
  assert.ok(await ev("$('info').textContent.includes('720') && $('info').textContent.includes('固定翼')"));
  if (process.env.WORKSHOP_SCREENSHOT) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.WORKSHOP_SCREENSHOT + '.aircraft-motor.png', Buffer.from(data, 'base64'));
  }
  await ev("set('cquery','','input');set('vendor','Scorpion','input');$('items').querySelectorAll('button')[3].click()");
  await until("$('info').querySelector('.catalog-photo img')?.naturalWidth > 0");
  assert.ok(await ev(`$('info').querySelector('h2').textContent==='S-2503-1960KV'
    && $('info').querySelector('.photo-credit').textContent.includes('系列共用')
    && $('info').querySelector('.photo-credit a').href.endsWith('#page=5')
    && $('product-preview').querySelector('canvas').width>1
    && $('items').querySelector('.part-photo').src!==$('info').querySelector('.catalog-photo img').src`));
  if (process.env.WORKSHOP_SCREENSHOT) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.WORKSHOP_SCREENSHOT + '.scorpion.png', Buffer.from(data, 'base64'));
  }
  await ev("$('info').querySelector('.catalog-photo').click()");
  await until("$('photo-dialog').open && $('photo-dialog').querySelector('img').naturalWidth > 0");
  assert.ok(await ev("$('photo-dialog').querySelector('img').src === $('info').querySelector('.catalog-photo img').src"));
  await ev("$('photo-dialog').querySelector('button').click()");
  assert.ok(await ev("!$('photo-dialog').open && $('catdlg').open"));
  await ev(`(async () => {
    const input = $('local-photo');
    const blob = await (await fetch($('info').querySelector('.catalog-photo img').src)).blob();
    const selection = new w.DataTransfer();
    selection.items.add(new w.File([blob], 'test.webp', {type: 'image/webp'}));
    input.files = selection.files;
    input.dispatchEvent(new w.Event('change'));
  })()`);
  await until("$('unset-photo') && $('info').querySelector('.catalog-photo img').src.startsWith('blob:')");
  await ev("$('items').querySelectorAll('button')[2].click()");
  assert.ok(await ev("!$('unset-photo') && $('info').textContent.includes('系列共用')"));
  await ev("$('items').querySelectorAll('button')[3].click();$('unset-photo').click()");
  await until("!$('unset-photo') && $('info').textContent.includes('系列共用')");
  await ev("$('closeCat').click();$('openCat').click();set('category','轮毂电机','input');set('vendor','本末科技','input')");
  assert.equal(await ev("$('items').querySelectorAll('button').length"), 14);
  await ev("set('cquery','M1505B_111','input')");
  await until("$('info').querySelector('.catalog-photo img')?.naturalWidth > 0");
  assert.ok(await ev(`(() => {
    const info = $('info');
    const rows = [...info.querySelectorAll('.spec > span')];
    const field = (name) => rows.find((row) => row.textContent === name)?.nextElementSibling?.textContent;
    return info.querySelector('h2').textContent === 'M1505B_111'
      && info.querySelector('.catalog-photo').textContent.includes('厂家渲染图')
      && info.querySelector('[aria-label="M1505B_111 三维外形"]').width > 1
      && field('随附轮胎') === '含轮胎'
      && field('额定转矩 (N·m)') === '3'
      && field('堵转转矩 (N·m)') === '9.5';
  })()`));
  if (process.env.WORKSHOP_SCREENSHOT) {
    await ev(`set('cquery','','input');
      [...$('items').querySelectorAll('button')].find((row) => row.textContent.includes('M1505B_111')).click();`);
    await until("$('info').querySelector('.catalog-photo img')?.naturalWidth > 0");
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.WORKSHOP_SCREENSHOT + '.ddt-wheel.png', Buffer.from(data, 'base64'));
  }
  await ev("set('cquery','M0603B_224','input')");
  await until("$('info').querySelector('.catalog-photo img')?.naturalWidth > 0");
  assert.ok(await ev(`$('info').querySelector('.catalog-photo').textContent.includes('实物图')
    && $('info').querySelector('.photo-credit a').hostname === 'www.dfrobot.com'
    && $('product-preview').querySelector('canvas').width > 1`));
  if (process.env.WORKSHOP_SCREENSHOT) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.WORKSHOP_SCREENSHOT + '.ddt-photo.png', Buffer.from(data, 'base64'));
  }
  await ev("$('closeCat').click();$('openCat').click();set('packname','workshop.structure','input')");
  assert.equal(await ev("$('items').querySelectorAll('button').length"), 4);
  await ev(
    "$('closeCat').click();view(1);$('openBuild').click();window.project=()=>JSON.parse(saved.at(-1).files['assembly.json']).assembly",
  );
  await until('project().frame.items.length===39');
  await ev(
    "set('member-length',385,'input');set('member-p0',240);set('member-r0',30);set('member-r2',-25);$('member-rotate').click()",
  );
  await until('project().frame.items.at(-1).rotation[2]===-25');
  assert.equal(await ev("w.document.querySelectorAll('#mountAxes [data-axis]').length"), 3);
  const ring = await ev(`(()=>{
   const g=$('mountAxes').querySelector('[data-axis="2"]'),point=g.querySelectorAll('circle')[2].getBoundingClientRect();
   const f=document.querySelector('iframe').getBoundingClientRect();
   return {x:f.x+point.x+point.width/2,y:f.y+point.y+point.height/2}
  })()`);
  for (const [type, dy] of [
    ['mousePressed', 0],
    ['mouseMoved', 28],
    ['mouseReleased', 28],
  ]) {
    await send('Input.dispatchMouseEvent', {
      type,
      x: ring.x,
      y: ring.y + dy,
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: 1,
    });
  }
  await until('project().frame.items.at(-1).rotation[2]!==-25');
  await ev("set('member-pivot',-1);set('member-r0',-48);set('member-r2',-50)");
  await until('project().frame.items.at(-1).pivot===-1');
  await ev(
    "set('member-pivot',0);set('member-p0',255);set('member-p1',-25);set('member-p2',-180);set('member-r0',-30);set('member-r2',-55);$('lt').children[1].click()",
  );
  await until('project().frame.items.at(-1).position[0]===255');
  if (process.env.WORKSHOP_SCREENSHOT) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.WORKSHOP_SCREENSHOT + '.build.png', Buffer.from(data, 'base64'));
  }
  await ev("$('member-clamp').click()");
  await until('project().frame.items.at(-1).parent===39');
  await ev(
    "w.document.querySelectorAll('[data-snap]')[2].click();$('member-copy').click();$('member-delete').click()",
  );
  await until('project().frame.items.length===40&&project().frame.items.at(-1).position[1]===182.5');
  await ev(
    "$('mountPanel').querySelector('select').value='18';$('mountPanel').querySelector('select').dispatchEvent(new w.Event('change'));set('member-r1',12);$('mountPanel').querySelectorAll('button')[1].click()",
  );
  await until('project().frame.poses[18].rotation[1]===12');
  await ev("$('clearMembers').click();$('clearMembers').click()");
  await until('project().frame.items.length===0');
  await ev("$('recoverPiece').click()");
  await until('project().frame.items.length===40');
  await ev(
    `$('lt').children[0].click();window.addSensor=k=>{
       libTab('browse');
       tile(k==='gps'?'gnss':k);
       rows.querySelector('[data-sensor-add="'+k+'"]').click();
     };addSensor('lidar')`,
  );
  await until("project().frame.items.at(-1).device==='lidar'");
  await ev("set('sensor-range_m',.05,'input')");
  assert.ok(await ev("$('pose-error').textContent.includes('盲区')"));
  await ev("set('sensor-range_m',60,'input');$('mountPanel').querySelectorAll('button')[1].click()");
  await until('project().frame.items.at(-1).params.range_m===60');
  if (process.env.WORKSHOP_SCREENSHOT) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.WORKSHOP_SCREENSHOT + '.lidar.png', Buffer.from(data, 'base64'));
  }
  await ev("addSensor('gps');$('mountPanel').querySelectorAll('button')[1].click()");
  await until("project().frame.items.at(-1).device==='gps'");
  if (process.env.WORKSHOP_SCREENSHOT) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.WORKSHOP_SCREENSHOT + '.gps.png', Buffer.from(data, 'base64'));
  }
  await ev(
    "set('member-parent',39);w.document.querySelectorAll('[data-snap]')[2].click();$('lt').children[1].click()",
  );
  await until('project().frame.items.at(-1).parent===39');
  await ev("$('clearMembers').click();$('clearMembers').click()");
  await until('project().frame.items.length===2&&!project().frame.items.at(-1).parent');
  await ev(
    "$('recoverPiece').click();$('lt').children[0].click();$('openCat').click();set('packname','workshop.sensors','input')",
  );
  assert.equal(await ev("$('items').querySelectorAll('button').length"), 3);
  await ev(
    "$('items').querySelectorAll('button')[1].click();$('info').querySelector('button.primary').click();$('sensor-down').click();set('member-p1',165);set('member-p2',-63);set('sensor-hfov_deg',80,'input')",
  );
  await until('project().frame.items.length===43&&project().frame.items.at(-1).params.hfov_deg===80');
  assert.equal(await ev('project().frame.items.at(-1).rotation[0]'), -90);
  assert.equal(await ev('project().frame.items.at(-2).parent'), 39);
  assert.equal(await ev("JSON.parse(saved.at(-1).files['assembly.json']).sensors.length"), 3);
  await ev(
    "$('mountPanel').querySelectorAll('button')[1].click();$('sensor-guide').click();$('sensor-guide').click()",
  );
  if (process.env.WORKSHOP_SCREENSHOT) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.WORKSHOP_SCREENSHOT + '.camera.png', Buffer.from(data, 'base64'));
  }
  await selectProject(ui, 'arm');
  await until("saved.at(-1).model==='WorkshopArm'");
  assert.equal(
    await ev("JSON.parse(saved.at(-1).files['config/models/WorkshopArm.json']).dynamics.fixed_base"),
    true,
  );
  await ev("document.querySelector('iframe').contentWindow.location.reload()");
  await until("saved.filter(s=>s.model==='WorkshopArm').length>=2");
  assert.deepEqual(await ev("JSON.parse(saved.at(-1).files['assembly.json']).assembly.offsets[3]"), moved);
  assert.equal(await ev('project().frame.items.length'), 0);
  await ev("libTab('favorites')");
  assert.ok(await ev("$('library-results').textContent.includes('AK80-9')"));
  await ev("libTab('recent')");
  assert.ok(await ev("$('library-results').querySelector('.entry') && $('library-results').querySelector('[data-sensor-add]')"));
  await selectProject(ui, 'quad');
  await until("saved.at(-1).model==='WorkshopQuad'");
  assert.equal(await ev('project().frame.items.length'),43);
  await ev('showMeasured()');
  await until("window.part && Math.abs(part('mount-12')?.rotation.z+.6)<1e-7");
  assert.deepEqual(
    await ev(
      "[part('mount-12').position.x,part('mount-12').position.y,part('finger-0').position.x,part('finger-1').position.x]",
    ),
    [9, -143, -17, 26],
  );
  assert.ok(await ev("Math.abs(part('mount-18').rotation.z+12*Math.PI/180)<1e-5"));
  for (const item of await ev("project().frame.items.filter(p=>p.kind==='sensor')")) {
    assert.ok(await ev(`!!part('${item.device}-${item.id}')`));
    if (item.device === 'camera')
      assert.ok(await ev(`Math.abs(part('piece-${item.id}').rotation.x+Math.PI/2)<1e-6`));
  }
  assert.equal(await ev("part('member-39').geometry.parameters.options.depth"), 385);
  assert.equal(await ev("part('tube-3').geometry.parameters.options.depth"), 360);
  assert.ok(Math.abs((await ev("part('mount-3').position.x")) - 395 / Math.SQRT2 - moved[0]) < 0.001);
  await ev('feedback(-.85)');
  await until("Math.abs(part('mount-12').rotation.z+.85)<1e-7");
  assert.deepEqual(ui.errors, []);
  console.log('Workshop autosync, shared geometry, timeline and fixed arm passed');
} catch (err) {
  console.error(JSON.stringify(ui.errors).slice(0, 600));
  throw err;
} finally {
  await ui.close();
}
