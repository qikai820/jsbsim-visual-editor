import { selectProject } from './support/workshop-project.mjs';
import {strict as assert} from 'node:assert';
import {writeFile,readFile} from 'node:fs/promises';
import {uiBrowser} from './support/ui-browser.mjs';

const output=process.argv[2];
const ui=await uiBrowser("location.replace('/workshop.html')",
  {port:5267,width:1280,height:800,graphics:['--enable-unsafe-swiftshader']});
const {ev,send,until,click}=ui;
const button=name=>`[...document.querySelectorAll('.f450-studio button')].find(b=>b.innerText.includes('${name}'))`;
async function snap(name) {
  if(!output) return;
  await ev('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
  const data=await send('Page.captureScreenshot',{format:'png'});
  await writeFile(output+'/'+name+'.png',Buffer.from(data.data,'base64'));
}
const timeInput="document.querySelector('input[aria-label=回放时间]')";
async function jump(t) {
  await ev(`(()=>{const e=${timeInput};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${t});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until(`document.querySelector('.f-transport output')?.innerText.startsWith('${t.toFixed(2)}')`);
}
try {
  await until("document.querySelector('#mode button')");
  await click("document.querySelector('#mode button')");
  await until("document.getElementById('project') && document.body.classList.contains('work')");
  await selectProject(ui, 'f450');
  await until("document.querySelector('.f450-assembly canvas')");
  await until("document.querySelector('.f450-assembly canvas')?.width>400");
  await snap('assembly');
  await ev("URL.createObjectURL = b=>{window.saved=b;return 'blob:test'}; HTMLAnchorElement.prototype.click=()=>{}");
  await click("document.querySelector('.f450-properties button')");
  const spec=await ev("saved.text().then(JSON.parse)");
  assert.deepEqual(spec.model,JSON.parse(await readFile('client/src/workshop/f450/model.json','utf8')));
  assert.equal(spec.case,'front500'); assert.equal(spec.lift_seconds,.6);
  if(output) await writeFile(output+'/F450_PX4.assembly.json',JSON.stringify(spec,null,2));
  await click("document.querySelector('#play')");
  await until(timeInput);
  for(const [t,name,expected] of [[11.8,'takeoff','起飞'],[32.98,'pinch','双指接触'],[36,'carry','带载离台'],
      [39.64,'release','自由下落'],[40.2,'rest','台面支承'],[63.04,'landed','上锁']]) {
    await jump(t);
    assert.ok((await ev("document.querySelector('.f-status').innerText")).includes(expected),name);
    await snap(name);
  }
  for (const key of ['center100','center250','center500']) {
    await ev(`(()=>{const e=document.querySelector('.f-bar select'); e.value='${key}'; e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await until(timeInput);
    await jump(36);
    assert.match(await ev("document.querySelector('.f-status').innerText"),/带载离台/);
  }
  await click(button('查看装配'));
  await until("document.querySelector('[data-source=assembly]')");
  if(process.argv[3]) {
    const {root}=await send('DOM.getDocument');
    const {nodeId}=await send('DOM.querySelector',{nodeId:root.nodeId,selector:'#f450-log'});
    await send('DOM.setFileInputFiles',{nodeId,files:[process.argv[3]]});
    await until(timeInput);
    await jump(36);
    assert.match(await ev("document.querySelector('.f-bar select').selectedOptions[0].text"), /本地.*250 g.*0.8 s/);
    assert.match(await ev("document.querySelector('.f-status').innerText"), /带载离台/);
    await snap('imported');
  }
  assert.deepEqual(ui.errors,[]);
  console.log('F450_PX4 workshop export, takeoff, pinch, carry, drop, table support and landing verified.');
} finally { await ui.close(); }
