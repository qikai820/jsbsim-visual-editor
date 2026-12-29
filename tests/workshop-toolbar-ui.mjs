import { selectProject } from './support/workshop-project.mjs';
import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

// Run the real editor shell and both WebGL views with only the native IPC stubbed.
const setup = `
if (window === top) {
  history.replaceState(null, '', '?workspace=workshop');
  localStorage.setItem('jsbsim-language','zh-CN');
  localStorage.setItem('jsbsim-display-scale','1');
  window.isTauri = true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener() {}};
  window.__TAURI_INTERNALS__ = {
    metadata: {currentWindow:{label:'main'}, currentWebview:{label:'main'}},
    transformCallback() {return 1}, unregisterCallback() {},
    async invoke(command, args) {
      if (command==='plugin:event|listen') return 1;
      if (command==='get_sim_status'||command==='sim_status') return {connected:false,external:true,state:'stopped'};
      if (command==='sim_list_instances') return [];
      if (command==='sim_list_models') return {models:[]};
      if (command==='telemetry_record_status') return {recording:false,written:0,dropped:0};
      if (command==='publish_workshop_model') return '已同步 '+args.model;
      if (command==='urdf_sitl_start') {
        window.sitlRequest=args.request;
        return {cancelled:true};
      }
      if (command==='plugin:window|start_dragging') window.dragged=true;
      return null;
    }
  };
  window.cmd = id => document.querySelector('[data-workshop-command="'+id+'"]');
  window.ws = () => document.querySelector('iframe[title=组装车间]').contentDocument;
}
`;
const ui = await uiBrowser(`
  import './src/main';
  import { setLanguage } from './src/i18n';
  window.setLanguage = setLanguage;
`, {
  setup, port: 5265, width: 1609, height: 908,
  graphics: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
});
const { ev, click, until, send } = ui;
const press = id => click("cmd('" + id + "')");
const selected = id => until("cmd('" + id + "')?.getAttribute('aria-pressed')==='true' && ws().body.className==='" + id + "'");
const resize = async width => {
  await send('Emulation.setDeviceMetricsOverride', {width, height: 908, deviceScaleFactor: 1, mobile: false});
  await until('ws().defaultView.innerWidth===' + width);
  await ev("Promise.all(document.querySelector('.toolbar-workshop').getAnimations({subtree:true}).map(a=>a.finished.catch(()=>{}))).then(()=>true)");
};
try {
  await until("cmd('review')?.title==='已同步 WorkshopQuad'");
  await selected('work');
  assert.equal(await ev("ws().querySelector('header').offsetHeight"), 0);
  assert.equal(await ev("ws().querySelector('main').offsetTop"), 0);
  assert.equal(await ev("document.body.innerText.includes('打开飞行视景')"), false);
  const layout = `(() => {
    const bar=document.querySelector('.toolbar-workshop').getBoundingClientRect();
    return Array.from(document.querySelectorAll('.toolbar-workshop button,.workshop-project'))
      .map(el=>[el.innerText||el.ariaLabel,el.getBoundingClientRect()]).filter(([,r])=>r.width>0)
      .sort((a,b)=>a[1].left-b[1].left)
      .filter(([,r],i,a)=>r.top<bar.top-1||r.bottom>bar.bottom+1||r.right>bar.right+1||
        (i>0&&r.left<a[i-1][1].right-1)).map(([name])=>name)
  })()`;
  const failures = [];
  for (const language of ['en-US', 'zh-CN']) {
    await ev("setLanguage('" + language + "')");
    for (const width of [1801,1609,1551,1440,1400,1331,1201,1100,1091,1024,991,971,940,800,791,720,600,581,500,441,420,360,320]) {
      await resize(width);
      const issues = await ev(layout);
      if (issues.length) failures.push({ language, width, issues });
    }
  }
  assert.deepEqual(failures, []);
  await resize(940);
  await press('library-drawer');
  await until("ws().querySelector('#library-sidebar').classList.contains('drawer-open')");
  await press('library-drawer');
  await until("cmd('library-drawer').getAttribute('aria-expanded')==='false'");
  await resize(1609);
  for (const [action,dialog,close] of [['review','mapping','mapClose'],['openCat','catdlg','closeCat']]) {
    await press(action);
    await until("ws().getElementById('"+dialog+"').open && cmd('reset').disabled");
    await ev("ws().getElementById('"+close+"').click()");
    await until("!cmd('reset').disabled");
  }
  await press('dual');
  await selected('dual');
  await press('solo');
  await selected('solo');
  assert.equal(await ev("ws().querySelector('main').offsetTop"), 0);
  await press('work');
  await selected('work');
  await press('play');
  await selected('dual');
  await until("cmd('play').innerText==='暂停演示' && Number(ws().querySelector('#scrub').value)>0");
  await press('play');
  await until("cmd('play').innerText==='继续演示'");
  await ev("ws().querySelector('#go').click()");
  await until("cmd('play').innerText==='暂停演示'");
  await press('reset');
  await until("cmd('play').innerText==='抓取演示'");
  await press('work');
  await selected('work');
  await selectProject(ui, 'arm');
  await until("document.querySelector('.workshop-project select').selectedOptions[0].textContent==='机械臂试验台' && cmd('review').title==='已同步 WorkshopArm'");
  await press('play');
  await until("cmd('play').innerText==='停止演示'");
  await press('play');
  await until("cmd('play').innerText==='动作演示'");
  await ev('window.initialFrame=ws()');
  const workspace = async name => {
    await click("document.querySelector('.workspace-menu-trigger')");
    await until("document.querySelector('#toolbar-menu-workspace')");
    assert.ok(await ev("document.querySelector('#toolbar-menu-workspace').innerText.includes('飞行视景')"));
    await click("[...document.querySelectorAll('#toolbar-menu-workspace button')].find(b=>b.textContent.trim()==='"+name+"')");
  };
  await workspace('模型编辑');
  await until("!cmd('work') && document.querySelector('.editor-instance-trigger')");
  await workspace('组装车间');
  await selected('work');
  assert.ok(await ev("ws()===initialFrame && cmd('review').title==='已同步 WorkshopArm' && !window.dragged"));
  for (const project of ['w6','f450']) {
    await selectProject(ui,project);
    await until("cmd('urdf')&&!cmd('urdf').disabled");
    for (const language of ['en-US','zh-CN']) {
      await ev("setLanguage('"+language+"')");
      for (const width of [1651,1450,1400,1320,1201,1100,1024,971,940,830,720,621,500,360,320]) {
        await resize(width);
        const issues=await ev(layout);
        if (issues.length) failures.push({project,language,width,issues});
      }
    }
    await resize(1400);
    if(project==='f450') await ev(`localStorage.setItem('workshop.f450.parts.v1',JSON.stringify([{
      kind:'catalog',id:1,position:[0,20,50],rotation:[0,0,0],grams:25,
      ref:{pack:'test',part:'unit',version:'1',category:'weight',model:'test',vendor:'test'}
    }]))`);
    await ev("window.sitlRequest=null");
    await press('urdf');
    await until("document.querySelector('.urdf-editor[open] [data-action=sitl]')?.disabled===false");
    await click("document.querySelector('[data-action=sitl]')");
    await until("window.sitlRequest && document.querySelector('.urdf-flight [data-action=back]')");
    const request=await ev('window.sitlRequest');
    assert.equal(request.binding.backend,project==='w6'?'mujoco':'combined');
    if(project==='f450') {
      const mass=await ev("new DOMParser().parseFromString(window.sitlRequest.xml,'application/xml').querySelector('link[name=mount] mass').getAttribute('value')");
      assert.ok(Math.abs(Number(mass)-.075)<1e-8);
    }
    await click("document.querySelector('.urdf-flight [data-action=back]')");
    await until("document.querySelector('.urdf-editor[open]')");
    await click("document.querySelector('.ue-top [data-action=close]')");
    await until("cmd('urdf')&&!document.querySelector('.urdf-editor')");
  }
  assert.deepEqual(failures,[]);
  assert.deepEqual(ui.errors, []);
  console.log('Single-row workshop layout, toolbar commands, dialogs, sync and workspace switching passed');
} finally {
  await ui.close();
}
