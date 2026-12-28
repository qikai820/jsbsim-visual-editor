import { selectProject } from './support/workshop-project.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { uiBrowser } from './support/ui-browser.mjs';

const ui = await uiBrowser(`
document.body.style.margin='0';
const frame = document.createElement('iframe');
frame.style='display:block;width:100%;height:100vh;border:0';
frame.src='./workshop.html?toolbar=host';
document.body.append(frame);
window.w=frame.contentWindow;
window.$=id=>w.document.getElementById(id);
window.one=s=>w.document.querySelector(s);
window.click=s=>one(s).click();
window.set=(s,v,type='input')=>{const e=one(s);e.value=v;e.dispatchEvent(new w.Event(type,{bubbles:true}))};
window.project=()=>JSON.parse(localStorage.getItem('workshop.assembly.v1'));
window.row=id=>one('[data-binding="'+id+'"]');
window.findPart=(category,query)=>{
 $('openCat').click();
 set('#cquery','');set('#category',category);set('#vendor','');set('#cquery',query);
};
window.addEventListener('message',e=>{
 if(e.data?.type==='workshop.requestSlots') w.postMessage({type:'workshop.slots',slots:{'01':'F450_PX4','02':'MorphQuad','03':'','04':''}},location.origin);
});
`, {port:5279,width:1400,height:900,
  graphics:['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']});
const { ev, until, send } = ui;
async function shot(name) {
  if (process.argv[2]) await writeFile(process.argv[2]+'/'+name+'.png',
    Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
}
try {
  await until("window.w && $('inspectBinding') && $('slotTarget').value==='03' && project()");
  await ev("$('inspectBinding').click()");
  await until("$('mapping').open && row('mount-3')?.classList.contains('chosen')");
  assert.equal(await ev("$('partList').children.length"),77);
  assert.ok(await ev("row('mount-3').innerText.includes('WorkshopMotor_03.xml')"));
  await ev("set('#slotTarget','04','change');set('#partSearch','engine[2]')");
  assert.equal(await ev("$('partList').children.length"),3);
  assert.ok(await ev("row('mount-16').innerText.includes('WorkshopProp_04.xml')"));
  await shot('rotor-map');
  await ev("row('mount-16').click()");
  await until("!$('mapping').open && one('#lib .piece.active')?.innerText.includes('桨叶 M3')");
  await ev("findPart('无刷动力电机','MN3508-380')");
  await until("$('drivePair')?.options.length===2");
  await shot('drive-pair');
  await ev("set('#drivePair',5,'change');$('installDrive').click()");
  await until("project().prop===5 && $('part').innerText.includes('MN3508')");
  assert.ok(await ev("$('details').innerText.includes('380 rpm/V') && $('details').innerText.includes('103 g')"));
  await ev("findPart('飞控','P6C')");
  await until("$('catalogMass')?.value==='34.6'");
  await shot('catalog-mass');
  await ev("$('installMass').click()");
  await until("project().frame.items.at(-1).kind==='catalog' && $('member-grams')");
  assert.equal(await ev("project().frame.items.at(-1).ref.part"),'P6C');
  await ev("set('#member-grams',42,'change');$('inspectBinding').click()");
  await until("row('member-39')?.innerText.includes('42 g')");
  await ev("set('#partSearch','P6C')");
  assert.equal(await ev("$('partList').children.length"),1);
  await ev("row('member-39').click();$('member-copy').click()");
  await until("project().frame.items.at(-1).id===40");
  await ev("$('member-delete').click();$('review').click();$('mapParts').click()");
  assert.equal(await ev("$('partList').children.length"),78);
  await ev("$('mapClose').click()");
  await selectProject(ui, 'arm');
  await ev("$('inspectBinding').click()");
  await until("$('mapping').open && row('mount-9')");
  assert.equal(await ev("$('partList').children.length"),5);
  assert.ok(await ev("!$('partList').textContent.includes('engine[')"));
  await ev("$('mapClose').click()");
  await selectProject(ui, 'voliro_t');
  await until("$('vt-part-map') && !$('vt-generate').disabled");
  await ev("$('vt-M5').querySelector('button').click();$('vt-part-map').click()");
  await until("row('M5')?.innerText.includes('engine[0]')");
  assert.equal(await ev("$('partList').children.length"),12);
  assert.ok(await ev("row('M6').innerText.includes('engine[1]')"));
  assert.ok(await ev("row('M3').innerText.includes('thrust-lbf[2]')"));
  await ev("row('M3').click()");
  assert.ok(await ev("$('vt-M3').classList.contains('active')"));
  assert.deepEqual(ui.errors,[]);
  console.log('Part mappings, slot paths, powertrain selection, catalog mass, arm and Voliro navigation passed.');
} catch (error) {
  console.error(ui.errors,await ev("w.document.body?.innerText.slice(-700)"));
  await shot('mapping-error');
  throw error;
} finally {
  await ui.close();
}
