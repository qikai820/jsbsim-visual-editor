// End-to-end XML sync regression. Real Rust XML parser/generator, isolated
// in-memory simulator IPC; no hardware is contacted. Node 20: --experimental-websocket.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
const root = fileURLToPath(new URL('..', import.meta.url));
const work = await mkdtemp(path.join(tmpdir(), 'model-xml-sync-'));
const bridgeSource = fileURLToPath(new URL('support/model-sync-backend.rs', import.meta.url));
await writeFile(path.join(work, 'Cargo.toml'), `[package]\nname="model-sync-backend"\nversion="0.0.0"\nedition="2021"\n[[bin]]\nname="model-sync-backend"\npath=${JSON.stringify(bridgeSource)}\n[dependencies]\nserde_json="1"\nserde={version="1",features=["derive"]}\nquick-xml={version="0.41",features=["serialize","overlapped-lists","escape-html"]}\n`);
// Use the same cached crate versions as the editor when building offline.
await writeFile(path.join(work, 'Cargo.lock'), await readFile(path.join(root, 'src-tauri/Cargo.lock')));
const build = spawnSync('cargo', ['build', '--offline', '--quiet', '--manifest-path', path.join(work, 'Cargo.toml')], { cwd: root, encoding: 'utf8' });
assert.equal(build.status, 0, build.stderr);
const backend = (command, args) => {
  const result = spawnSync(path.join(work, 'target/debug/model-sync-backend'), { input: JSON.stringify({ command, args }), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const value = JSON.parse(result.stdout);
  if (value.error) throw new Error(value.error);
  return value;
};
const internalTable=backend('parse_xml',{xml:'<fdm_config name="internal"><propulsion><engine file="motor"><thruster file="prop"><location><x>0</x><y>0</y><z>0</z></location></thruster></engine></propulsion></fdm_config>',files:[{name:'motor',xml:'<electric_engine name="m"><power>10</power></electric_engine>'},{name:'prop',xml:'<propeller name="p"><table name="C_THRUST" type="internal"><tableData>12 30\n0 .0691 .1091\n1 -.0443 .0536</tableData></table></propeller>'}]}).nodes.find(node=>node.data.componentType==='propeller').data.params.tables[0].expression;
assert.equal(internalTable.tableType,'2D');assert.deepEqual(internalTable.breakpoints2,[12,30]);assert.deepEqual(internalTable.data,[[.0691,.1091],[-.0443,.0536]]);
const inertiaProject=backend('parse_xml',{xml:'<fdm_config name="live"><mass_balance><emptywt>10</emptywt><ixx unit="KG*M2">2.71188</ixx><iyy>3</iyy><izz>4</izz><location name="CG"><x>0</x><y>0</y><z>0</z></location></mass_balance></fdm_config>',files:[]});
const inertiaParams=inertiaProject.nodes.find(node=>node.data.componentType==='inertia').data.params;
for(const [field,value] of Object.entries({ixx:8.13564,iyy:8,izz:10,ixy:.1,ixz:.2,iyz:.3})) inertiaParams[field]={value,unit:field==='ixx'?'KG*M2':'SLUG*FT2'};
const savedInertia=backend('generate_xml',{data:inertiaProject}).xml;
const reloadedInertia=backend('parse_xml',{xml:savedInertia,files:[]}).nodes.find(node=>node.data.componentType==='inertia').data.params;
for(const [field,expected] of Object.entries(inertiaParams)) assert.deepEqual(reloadedInertia[field],expected,'saved inertia tensor and units survive XML reload: '+field);
const nestedProject=backend('parse_xml',{xml:`<fdm_config name="live"><flight_control name="Live"><channel name="Live"><actuator name="test/act"><input>test/input</input><deadband_width>0.1</deadband_width><rate_limit sense="incr">1</rate_limit><rate_limit sense="decr">2</rate_limit></actuator><kinematic name="test/kin"><input>test/input</input><traverse><setting><position>0</position><time>0</time></setting><setting><position>1</position><time>1</time></setting></traverse></kinematic></channel></flight_control></fdm_config>`,files:[]});
const nestedNode=nestedProject.nodes.find(node=>node.data.componentType==='flight_control');const nestedChannels=JSON.parse(nestedNode.data.params.channels);
const actuatorProps=nestedChannels[0].items[0].componentProps;actuatorProps.rate_limit.value='3';actuatorProps.rate_limit.repeated[0].value='4';
const setting=nestedChannels[0].items[1].componentProps.traverse.children[1];setting.children.find(child=>child.name==='time').value='2';nestedNode.data.params.channels=JSON.stringify(nestedChannels);
const nestedSaved=backend('generate_xml',{data:nestedProject}).xml;
assert.match(nestedSaved,/<rate_limit sense="incr">3<\/rate_limit>/);assert.match(nestedSaved,/<rate_limit sense="decr">4<\/rate_limit>/);assert.match(nestedSaved,/<time>2<\/time>/);
const nestedReload=backend('parse_xml',{xml:nestedSaved,files:[]});const reloadedNested=JSON.parse(nestedReload.nodes.find(node=>node.data.componentType==='flight_control').data.params.channels);
assert.equal(reloadedNested[0].items[0].componentProps.rate_limit.repeated[0].value,'4');assert.equal(reloadedNested[0].items[1].componentProps.traverse.children[1].children.find(child=>child.name==='time').value,'2');
const liveXml=backend('generate_subfile',{req:{type:'system',name:'Live',params:{channels:JSON.stringify([{name:'Live',items:[{type:'fcs_function',name:'test/limited',cliptoMin:'-1.5',cliptoMax:'test/upper-limit',expression:{kind:'value',value:9.25}},{type:'constant',name:'test/constant',componentProps:{constant:{value:'4.5'}}}]}])}}});
assert.ok(liveXml.xml.includes('<min>-1.5</min>'));assert.ok(liveXml.xml.includes('<max>test/upper-limit</max>'));
assert.ok(liveXml.xml.includes('<value>9.25</value>'));assert.ok(liveXml.xml.includes('<value>4.5</value>'));
const importedClip = backend('parse_xml', {xml:'<fdm_config name="live"><system name="Pitch"><channel name="Pitch"><pure_gain name="vt_pitch_input_limit"><input>fcs/voliro_t/pitch-cmd-norm</input><gain>1</gain><clipto><min>-1</min><max>1</max></clipto><output>fcs/voliro_t/pitch-cmd-limited-norm</output></pure_gain></channel></system></fdm_config>',files:[]});
const clipParams = importedClip.nodes.find(node=>node.data.componentType==='system').data.params;
const clipChannels = JSON.parse(clipParams.channels);
clipChannels[0].items[0].componentProps.clipto_max.value='0.5';
const savedClip = backend('generate_subfile',{req:{type:'system',name:'Pitch',params:{...clipParams,channels:JSON.stringify(clipChannels)}}}).xml;
assert.ok(savedClip.includes('<min>-1</min>') && savedClip.includes('<max>0.5</max>'),'imported string clip values persist in generated XML');
const reopenedClip = backend('parse_xml',{xml:'<fdm_config name="live">'+savedClip.replace(/<\?xml[^>]*\?>/,'')+'</fdm_config>',files:[]});
assert.equal(JSON.parse(reopenedClip.nodes.find(node=>node.data.componentType==='system').data.params.channels)[0].items[0].componentProps.clipto_max.value,'0.5','saved upper clip survives a fresh XML import');
clipChannels[0].items[0].componentProps.clipto_max.value='fcs/upper-limit';
assert.ok(backend('generate_subfile',{req:{type:'system',name:'Pitch',params:{...clipParams,channels:JSON.stringify(clipChannels)}}}).xml.includes('<max>fcs/upper-limit</max>'),'property-driven bounds remain property references when saved');
const references = [
  { name: 'aircraft/test/Mass.xml', xml: `<?xml version="1.0"?>\n<mass_balance>\n  <!-- keep mass comment -->\n  <ixx unit="SLUG*FT2">1</ixx><iyy unit="SLUG*FT2">2</iyy><izz unit="SLUG*FT2">3</izz>\n  <emptywt unit="LBS">10</emptywt>\n  <location name="CG" unit="IN"><x>1</x><y>2</y><z>3</z></location>\n  <pointmass name="battery"><weight unit="LBS">2</weight><location unit="IN"><x>1</x><y>0</y><z>0</z></location></pointmass>\n  <vendor_mass keep="yes">untouched</vendor_mass>\n</mass_balance>` },
  { name: 'systems/Sensor.xml', xml: `<?xml version="1.0"?>\n<system name="Sensor">\n  <!-- keep sensor comment -->\n  <channel name="sensor"><pure_gain name="sensor/gain"><input>velocities/u-fps</input><gain>1</gain><output>sensor/result</output></pure_gain></channel>\n  <vendor_sensor keep="yes"/>\n</system>` },
  { name: 'engine/Motor.xml', xml: `<?xml version="1.0"?>\n<electric_engine name="Motor"><power unit="WATTS">100</power><vendor_engine keep="yes"/></electric_engine>` },
];
const main = `<?xml version="1.0"?>\n<fdm_config name="test" version="2.0" release="PRODUCTION">\n  <!-- keep main bytes -->\n  <metrics><wingarea unit="FT2">10</wingarea><wingspan unit="FT">4</wingspan><chord unit="FT">2</chord><location name="AERORP" unit="IN"><x>0</x><y>0</y><z>0</z></location></metrics>\n  <mass_balance file="Mass"/>\n  <ground_reactions><contact type="BOGEY" name="left"><location unit="IN"><x>1</x><y>2</y><z>3</z></location><static_friction>0.8</static_friction><spring_coeff unit="LBS/FT">100</spring_coeff><vendor_contact keep="yes"/></contact></ground_reactions>\n  <propulsion><engine file="Motor"><location unit="IN" x="1" y="2" z="3"/><orient unit="DEG" roll="1" pitch="2" yaw="3"/><thruster file="direct"><location unit="IN"><x>0</x><y>0</y><z>0</z></location><sense>1</sense></thruster></engine><tank type="FUEL" number="0"><location unit="IN"><x>0</x><y>0</y><z>0</z></location><capacity unit="LBS">5</capacity><contents unit="LBS">3</contents></tank></propulsion>\n  <system file="Sensor"/>\n  <flight_control name="FCS"><channel name="control"><pure_gain name="fcs/gain"><input>fcs/input</input><gain>2</gain><output>fcs/result</output></pure_gain></channel></flight_control>\n  <aerodynamics><axis name="LIFT"><function name="aero/test"><description>keep me</description><value>1</value></function></axis></aerodynamics>\n  <output name="telemetry" type="SOCKET" port="5000" rate="20"><property>velocities/u-fps</property><vendor_output keep="yes"/></output>\n  <vendor_main keep="yes"/>\n</fdm_config>\n`;
references.push({ name: 'engine/direct.xml', xml: '<direct name="Direct"/>' });
const h7Source = await readFile(new URL('../../jsbsim_realtime/data/aviation/aircraft/H7/H7_Viztra.xml', import.meta.url), 'utf8');
const h7Graph = backend('parse_xml', {xml:'<fdm_config name="H7"><system file="H7_Viztra"/></fdm_config>',files:[{name:'H7_Viztra.xml',xml:h7Source}]});
const graph = backend('parse_xml', { xml: main, files: references });
graph.xmlFiles = [{ id: 'main:aircraft/test/test.xml', path: 'aircraft/test/test.xml', category: 'main', originalXml: main, currentXml: main, dirty: false },
  ...references.map(file => ({ id: `source:${file.name}`, path: file.name, category: file.name.startsWith('engine/') ? 'engine' : 'system', originalXml: file.xml, currentXml: file.xml, dirty: false }))];
for (const node of graph.nodes) {
  const p = node.data.params;
  if (p._source_file) {
    const file = references.find(file => file.name.split('/').pop().replace(/\.xml$/, '') === p._source_file.replace(/\.xml$/, ''));
    if (file) { p.referencePath = file.name; p.source = { path: file.name }; }
  } else if (p.source) p.source.path = 'aircraft/test/test.xml';
}
const server = createServer(async (request, response) => {
  response.setHeader('Access-Control-Allow-Origin', '*');
  response.setHeader('Access-Control-Allow-Headers', 'content-type');
  if (request.method === 'OPTIONS') { response.end(); return; }
  let source = ''; for await (const chunk of request) source += chunk;
  try { const { command, args } = JSON.parse(source); response.end(JSON.stringify(backend(command, args))); }
  catch (error) { response.statusCode = 500; response.end(JSON.stringify({ error: error.message })); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const backendUrl = `http://127.0.0.1:${server.address().port}`;
const vite = spawn('node_modules/.bin/vite', ['--host', '127.0.0.1', '--port', '5191', '--strictPort'], { cwd: root, stdio: 'ignore' });
const chrome = spawn('/usr/bin/google-chrome-stable', ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${work}/chrome`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let socket;
try {
  const endpoint = await new Promise((resolve, reject) => {
    let stderr = ''; const timer = setTimeout(() => reject(new Error('Chrome startup timed out')), 15000);
    chrome.stderr.on('data', data => { stderr += data; const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
  });
  for (let i = 0; i < 100; i++) { try { if ((await fetch('http://127.0.0.1:5191')).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  const page = (await fetch(`http://${new URL(endpoint).host}/json/list`).then(r => r.json())).find(page => page.type === 'page');
  socket = new WebSocket(page.webSocketDebuggerUrl); await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
  const pending = new Map(); let sequence = 0;
  socket.addEventListener('message', event => { const message = JSON.parse(event.data); const entry = pending.get(message.id); if (!entry) return; clearTimeout(entry.timer); pending.delete(message.id); message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result); });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; const timer = setTimeout(() => reject(new Error(`CDP timeout ${method}`)), 20000); pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => { const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails)); return result.result.value; };
  const until = async expression => { for (let i = 0; i < 120; i++) { if (await evaluate(`Boolean(${expression})`)) return; await new Promise(resolve => setTimeout(resolve, 50)); } throw new Error(`UI timeout ${expression}: ${await evaluate('document.body.innerText')}`); };
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const graph = ${JSON.stringify(graph)};
    window.__graph = graph;
    window.__files = Object.fromEntries(graph.xmlFiles.map(file => [file.path, file.originalXml]));
    window.__versions = []; window.__restores = 0; window.__writes = []; window.__alerts = []; window.__failRead = ''; window.__failWrite = ''; window.__badReadback = ''; window.__holdWrite = false;
    const revisionMeta = ({ id, number, createdAtMs }) => ({ id, number, createdAtMs });
    const addRevision = (note, phase) => {
      const createdAtMs = Date.now();
      const number = phase === 'before' ? null : (window.__versions.find(v=>v.number)?.number ?? 0) + 1;
      const nonce = window.__versions.length.toString(16).padStart(8,'0');
      const stamp = createdAtMs.toString(16);
      const id = number === null ? stamp+'-12345678-'+nonce : 'v'+number+'-'+stamp+'-'+nonce;
      const revision = {id,number,createdAtMs,note,phase,files:{...window.__files}};
      window.__versions.unshift(revision);
      return revisionMeta(revision);
    };
    window.confirm = () => true; window.alert = message => window.__alerts.push(message);
    if (!localStorage.getItem('jsbsim-quota-reload-fixture')) {
      localStorage.setItem('jsbsim-language', 'zh-CN'); localStorage.setItem('jsbsim-cache-version', '2');
      localStorage.setItem('jsbsim-project', JSON.stringify(graph)); localStorage.setItem('jsbsim-remote-model', 'test');
      localStorage.setItem('jsbsim-remote-baseline:test', JSON.stringify(graph));
      localStorage.setItem('jsbsim-remote-upload-enabled', 'true');
    }
    window.__TAURI_INTERNALS__ = { metadata: { currentWindow:{label:'main'}, currentWebview:{label:'main'} }, transformCallback:()=>1,
      invoke: async (command, args) => {
        if (command === 'jve_requested') return null;
        if (command === 'jve_collect') return args.files;
        if (command === 'jve_save') return '/test/remote-export.jve';
        if (command === 'model_editor_layout_read') return window.__files['aircraft/'+args.model+'/editor.layout.json'] ?? null;
        if (command === 'model_editor_layout_save') {
          const path = 'aircraft/'+args.model+'/editor.layout.json';
          if ((window.__files[path] ?? null) !== args.expected) throw Error('layout changed');
          window.__writes.push({path,content:args.content});
          window.__files[path] = args.content;
          return addRevision(args.note, 'saved');
        }
        if (command === 'model_versions_capture') {
          if (window.__failArchive || (window.__failSavedArchive && args.phase === 'saved')) throw new Error('SD archive unavailable');
          return addRevision(args.note, args.phase);
        }
        if (command === 'model_versions_models') return ['test'];
        if (command === 'model_versions_list') return window.__versions.map(revisionMeta);
        if (command === 'model_versions_note') return window.__versions.find(v=>v.id===args.id).note;
        if (command === 'model_versions_preview') {
          const v=window.__versions.find(v=>v.id===args.id);
          const changes=Object.entries(v.files).filter(([path,value])=>window.__files[path]!==value)
            .map(([path,target])=>({path,target,current:window.__files[path]??null}));
          return {note:v.note,count:Object.keys(v.files).length,changes,token:JSON.stringify(window.__files)};
        }
        if (command === 'model_versions_restore') {
          if(args.token!==JSON.stringify(window.__files)) throw new Error('files changed');
          const target = window.__versions.find(v=>v.id===args.id);
          window.__restores++;
          window.__files={...target.files};
          return {count:1,revision:addRevision('恢复到 v'+target.number,'restore')};
        }
        if (command === 'load_aircraft') {
          const documents=Object.fromEntries(Object.entries(window.__files).filter(([path])=>path!==window.__failRead));
          const result=await fetch(${JSON.stringify(backendUrl)}, {method:'POST',body:JSON.stringify({command:'load_model',args:{model:args.aircraftId,documents}})}).then(r=>r.json());
          if(result.error) throw new Error(result.error); return result;
        }
        if (['generate_xml','generate_subfile','parse_xml'].includes(command)) {
          const result = await fetch(${JSON.stringify(backendUrl)}, { method:'POST', body:JSON.stringify({command,args}) }).then(r=>r.json());
          if (result.error) throw new Error(result.error); return result;
        }
        if (command === 'ftp_download_xml') {
          if (window.__failRead === args.path) throw new Error('USB timeout');
          if (!(args.path in window.__files)) throw new Error('ENOENT');
          return { path:args.path, content:window.__badReadback === args.path && window.__writes.length ? '<wrong/>' : window.__files[args.path] };
        }
        if (command === 'ftp_list_xml_parent') {
          const files=Object.keys(window.__files).filter(path=>path.startsWith(args.parent+'/')).map(path=>path.slice(args.parent.length+1));
          return { exists: true, files };
        }
        if (command === 'ftp_download_sim_config') {
          if (!(args.path in window.__files)) throw new Error('ENOENT');
          return {path:args.path,content:window.__files[args.path]};
        }
        if (command === 'ftp_upload_sim_config') {window.__writes.push({path:args.path,content:args.content});window.__files[args.path]=args.content;return {saved:true};}
        if (command === 'ftp_upload_file') {
          if (window.__failWrite === args.path) throw new Error('Write failed');
          if (window.__holdWrite) await new Promise(resolve => {window.__releaseWrite=resolve;});
          window.__writes.push({path:args.path,content:args.content});window.__files[args.path]=args.content;return {uploaded:true};
        }
        if (command === 'sim_status') return {external:true,connected:true,running:false,state:'stopped'};
        if (command === 'sim_list_tests') return {tests:[]};
        if (command === 'sim_list_models') {
          if(window.__failList) throw new Error('Model list unavailable');
          return {models:Object.keys(window.__files).flatMap(path=>{const m=path.match(/^aircraft\\/([^/]+)\\/([^/]+)\\.xml$/);return m&&m[1]===m[2]?[{name:m[1]}]:[]})};
        }
        if (command === 'sim_list_instances') return {instances:[]};
        return {};
      }
    };
  ` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://127.0.0.1:5191/' });
  await until(`document.querySelector('.toolbar')`);
  await evaluate(`(async()=>{window.store=(await import('/src/store/flowStore.ts')).useFlowStore;window.sync=(await import('/src/utils/modelXmlSync.ts'));window.changes=(await import('/src/utils/modelChanges.ts'));window.api=(await import('/src/utils/tauriApi.ts'));})()`);
  await until(`window.store.getState().nodes.length > 0`);
  await until(`document.querySelector('.react-flow__node[data-id]')`);
  await new Promise(resolve => setTimeout(resolve, 650));
  const selectionWork = await evaluate(`(async()=>{
    const stringify = JSON.stringify, setItem = Storage.prototype.setItem;
    const work = { fullSnapshots: 0, projectWrites: 0 };
    JSON.stringify = function(value, ...args) {
      if (value?.nodes && value?.edges && value?.aircraft) work.fullSnapshots++;
      return stringify.call(this, value, ...args);
    };
    Storage.prototype.setItem = function(key, value) {
      if (key === 'jsbsim-project') work.projectWrites++;
      return setItem.call(this, key, value);
    };
    try {
      const state = window.store.getState();
      let selected;
      for (let i = 0; i < 20; i++) {
        const id = state.nodes[i % state.nodes.length].id;
        const changes = selected ? [{ type: 'select', id: selected, selected: false }] : [];
        state.onNodesChange([...changes, { type: 'select', id, selected: true }]);
        state.setSelectedNode(id);
        selected = id;
      }
      state.onNodesChange([{ type: 'select', id: selected, selected: false }]);
      state.setSelectedNode(null);
      await new Promise(resolve => setTimeout(resolve, 650));
      return work;
    } finally {
      JSON.stringify = stringify;
      Storage.prototype.setItem = setItem;
    }
  })()`);
  assert.deepEqual(selectionWork, { fullSnapshots: 0, projectWrites: 0 }, 'Viewing properties does not serialize or save the project');
  await evaluate(`(()=>{const state=window.store.getState();state.setSelectedNode(state.nodes.find(node=>node.data.componentType==='output').id);})()`);
  await until(`document.querySelector('.property-panel .signal-path-trigger')`);
  await evaluate(`localStorage.setItem('jsbsim-available-variables', JSON.stringify(['test/just-discovered-signal']));
    document.querySelector('.property-panel .signal-path-trigger').click();`);
  await until(`document.querySelector('.signal-path-menu')?.textContent.includes('test/just-discovered-signal')`);
  await evaluate(`document.querySelector('.property-panel .signal-path-trigger').click()`);
  await until(`!document.querySelector('.signal-path-menu')`);
  const dockLayout = () => evaluate(`Object.fromEntries(
    Object.entries({ content: '.main-content', sidebar: '.right-sidebar', hud: '.jsbsim-hud-window' })
      .map(([name, selector]) => [name, document.querySelector(selector)?.getBoundingClientRect().toJSON() ?? null])
  )`);
  const atWorkspaceTop = (panel, layout) => {
    assert.ok(Math.abs(layout[panel].top - layout.content.top) < 1, `${panel} aligns with the workspace top`);
    assert.ok(Math.abs(layout.content.right - layout[panel].right - 8) < 1, `${panel} aligns with the workspace right edge`);
  };
  const toggleDisplay = async label => {
    await evaluate(`document.querySelector('[data-menu-trigger=view]').click()`);
    const item = `[...document.querySelectorAll('.toolbar [role^="menuitem"]')].find(button=>button.textContent.includes(${JSON.stringify(label)}))`;
    await until(item);
    await evaluate(`${item}.click()`);
  };
  let layout = await dockLayout();
  atWorkspaceTop('hud', layout);
  assert.ok(layout.sidebar.top >= layout.hud.bottom);
  await toggleDisplay('JSBSim 信息');
  await until(`document.querySelector('#jsbsim-console-popover')`);
  assert.equal((await dockLayout()).sidebar.top, layout.sidebar.top, 'The console popover does not move the property sidebar');
  await evaluate(`document.querySelector('[aria-label="关闭 JSBSim 信息"]').click()`);
  await until(`!document.querySelector('#jsbsim-console-popover')`);
  await evaluate(`document.querySelector('[aria-label="隐藏 HUD"]').click()`);
  await until(`!document.querySelector('.jsbsim-hud-window')`);
  atWorkspaceTop('sidebar', await dockLayout());
  await send('Emulation.setDeviceMetricsOverride', { width: 600, height: 720, deviceScaleFactor: 1, mobile: false });
  await until(`innerWidth === 600`);
  atWorkspaceTop('sidebar', await dockLayout());
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await toggleDisplay('HUD');
  await evaluate(`window.store.getState().setSelectedNode(null)`);
  // Opening/closing a module and reserializing equal model data must never
  // flash a pending notice. A completed empty preparation is authoritative.
  await evaluate(`(()=>{window.__sawNoopNotice=false;window.__noopObserver=new MutationObserver(()=>{if(document.querySelector('.model-sync-bar'))window.__sawNoopNotice=true;});window.__noopObserver.observe(document.body,{childList:true,subtree:true});const s=window.store.getState(),n=s.nodes.find(n=>n.data.componentType==='system');s.setFocusedNodeId(n.id);})()`);
  await until(`document.querySelector('.expr-apply-btn')`);
  await evaluate(`document.querySelector('.expr-apply-btn').click()`);
  await until(`!document.querySelector('.expr-apply-btn')`);
  await evaluate(`(()=>{const s=window.store.getState(),n=s.nodes.find(n=>n.data.componentType==='system'),o=s.nodes.find(n=>n.data.componentType==='output');s.updateNodeParams(n.id,{channels:JSON.stringify(JSON.parse(n.data.params.channels),null,2)});s.updateNodeParams(o.id,{port:'5000.000'});})()`);
  await new Promise(resolve=>setTimeout(resolve,700));
  assert.equal(await evaluate(`Boolean(document.querySelector('.model-sync-bar'))`),false,'format-only candidates produce no pending notice: '+await evaluate(`document.querySelector('.model-sync-bar')?.textContent+' / '+document.querySelector('.model-sync-error')?.textContent`));
  assert.equal(await evaluate(`window.__sawNoopNotice`),false,'no transient notice while semantic preparation runs');
  const noOpPrepared=await evaluate(`(async()=>{const prepared=await window.sync.prepareModelXml(window.store.getState(),window.__graph,'test',window.api);return prepared.filter(d=>d.dirty);})()`);
  assert.deepEqual(noOpPrepared,[],'module round-trip has no real XML delta');
  await evaluate(`(()=>{window.__noopObserver.disconnect();const s=window.store.getState();for(const type of ['system','output']){const n=s.nodes.find(n=>n.data.componentType===type),old=window.__graph.nodes.find(n=>n.data.componentType===type);s.updateNodeParams(n.id,old.data.params);}})()`);
  const savedTables=await evaluate(String.raw`(async()=>{
    const {patchExistingSubfileXml}=await import('/src/utils/sourcePreservingXml.ts');
    const {applyXmlDelta}=await import('/src/utils/xmlDelta.ts');
    const source='<propeller name="p">\n<!-- vendor note --><diameter unit="IN">24.000</diameter>\n<table name="C_THRUST" type="internal"><tableData>0 1.000<!-- row 20 -->\n1 2.000</tableData><vendor keep="yes"/></table>\n</propeller>';
    const expression={kind:'table',tableType:'1D',var1:'',var2:'',var3:'',breakpoints1:[0,1],breakpoints2:[],breakpoints3:[],data:[[9],[2]]};
    const saved=patchExistingSubfileXml(source,'thruster',{tables:[{name:'C_THRUST',expression}]});
    const engine='<turbine_engine name="engine"><function name="MilThrust"><description>keep</description><product><value>2.000</value><!-- literal note --><table><independentVar>x</independentVar><tableData>0 1\n1 2</tableData></table></product></function></turbine_engine>';
    const fn={kind:'product',children:[{kind:'value',value:3},{...expression,var1:'x'}]};
    return {source,saved,systemSaved:applyXmlDelta(source,source,source.replace('0 1.000','0 9')),engineSaved:patchExistingSubfileXml(engine,'engine',{functions:[{name:'MilThrust',expression:fn}]})};
  })()`);
  assert.equal(savedTables.saved,savedTables.source.replace('0 1.000','0 9'),'table save changes one token and retains comments, vendor fields and precision');
  assert.equal(savedTables.systemSaved,savedTables.saved,'system and propulsion saves retain table comments with the same numeric patch');
  assert.match(savedTables.engineSaved,/<value>3<\/value><!-- literal note -->/);
  assert.match(savedTables.engineSaved,/<description>keep<\/description>/);
  assert.match(savedTables.engineSaved,/0 9/);
  const deltaCases = await evaluate(`(async()=>{
    const {applyXmlDelta}=await import('/src/utils/xmlDelta.ts');
    const order=applyXmlDelta('<function><!--keep--><difference><property>a</property><value>2</value></difference></function>',
      '<function><difference><property>a</property><value>2</value></difference></function>',
      '<function><difference><product><value>3</value><property>a</property></product><value>2</value></difference></function>');
    const reordered=applyXmlDelta('<channel><pure_gain name="a"><gain>1</gain><vendor/></pure_gain><!--keep--><pure_gain name="b"><gain>2</gain></pure_gain></channel>',
      '<channel><pure_gain name="a"><gain>1</gain></pure_gain><pure_gain name="b"><gain>2</gain></pure_gain></channel>',
      '<channel><pure_gain name="b"><gain>3</gain></pure_gain><pure_gain name="a"><gain>1</gain></pure_gain></channel>');
    const h7=${JSON.stringify(h7Graph)},source=${JSON.stringify(h7Source)};
    const system=h7.nodes.find(n=>n.data.componentType==='system');
    const before=await window.api.generateSubfile('system','H7_Viztra',system.data.params);
    const changed=structuredClone(system.data.params),channels=JSON.parse(changed.channels);
    channels[0].items.push({type:'constant',name:'fcs/sync-test',componentProps:{constant:{value:'2.5'}}});changed.channels=JSON.stringify(channels);
    const after=await window.api.generateSubfile('system','H7_Viztra',changed);
    const patched=applyXmlDelta(source,before,after);
    const unchanged=applyXmlDelta(source,before,before);
    return {order,reordered,patched,unchanged};
  })()`);
  const parseOrder = deltaCases.order.indexOf('<product>') < deltaCases.order.indexOf('<value>2</value>');
  assert.ok(parseOrder, 'Replacing the first operand must preserve expression operand order');
  assert.ok(deltaCases.reordered.indexOf('name="b"') < deltaCases.reordered.indexOf('name="a"'));
  assert.match(deltaCases.reordered, /<gain>3<\/gain>/); assert.match(deltaCases.reordered, /<vendor\/>/);
  assert.equal(deltaCases.unchanged,h7Source);
  const withoutConstant=deltaCases.patched.replace(/\n[ \t]*<fcs_function name="fcs\/sync-test">[\s\S]*?<\/fcs_function>/,'');
  assert.equal(withoutConstant,h7Source,'A real H7 edit preserves every unrelated source byte');
  const sidecars = await evaluate(`(async()=>{
    const {getComponentDef}=await import('/src/utils/componentDefs.ts');
    const {defaultPwmCaptureChannel}=await import('/src/utils/pwmCaptureConfig.ts');
    const base=structuredClone(window.__graph),sensor={id:'sensor',data:{componentType:'serial_sensor',params:Object.fromEntries(Object.entries(getComponentDef('serial_sensor').params).map(([key,def])=>[key,def.default]))}};
    const pwm={id:'pwm',data:{componentType:'pwm_capture',params:{channels:[defaultPwmCaptureChannel('/dev/capture0',0)]}}};
    base.nodes.push(sensor,pwm);base.edges.push({id:'serial-link',source:base.nodes.find(n=>n.data.componentType==='system').id,target:sensor.id});
    const changed=structuredClone(base);changed.aircraft.name='Display Name';changed.nodes.find(n=>n.id==='sensor').data.params.rate=50;changed.nodes.find(n=>n.id==='pwm').data.params.channels[0].failsafe=-0.5;
    const prepared=await window.sync.prepareModelXml(changed,base,'test',window.api);
    const removed=structuredClone(base);removed.nodes=removed.nodes.filter(n=>!['serial_sensor','pwm_capture'].includes(n.data.componentType));removed.edges=removed.edges.filter(e=>e.id!=='serial-link');
    const cleared=await window.sync.prepareModelXml(removed,base,'test',window.api);
    return {prepared:prepared.filter(d=>d.category==='hardware'),cleared:cleared.filter(d=>d.category==='hardware')};
  })()`);
  assert.deepEqual(sidecars.prepared.map(d=>d.path).sort(),['config/models/test.pwm.xml','config/models/test.serial.xml']);
  assert.ok(sidecars.prepared.every(d=>d.dirty));
  assert.match(sidecars.prepared.find(d=>d.path.endsWith('.serial.xml')).content,/rate="50"/);
  assert.match(sidecars.prepared.find(d=>d.path.endsWith('.pwm.xml')).content,/failsafe="-0.5"/);
  assert.ok(sidecars.cleared.every(d=>d.dirty));
  assert.match(sidecars.cleared.find(d=>d.path.endsWith('.serial.xml')).content,/<serial_outputs version="1"\/>/);
  assert.match(sidecars.cleared.find(d=>d.path.endsWith('.pwm.xml')).content,/<pwm_inputs version="1"\/>/);
  const utility = await evaluate(`(async()=>{
    const base=structuredClone(window.__graph); const next=structuredClone(base);
    const types={};for(const n of next.nodes) types[n.data.componentType]=n.data.params;
    types.inertia.ixx={value:7,unit:'SLUG*FT2'};
    types.fuselage.emptywt={value:14,unit:'LBS'};
    types.point_mass.weight={value:4,unit:'LBS'};
    types.wing.wingarea={value:13,unit:'FT2'};
    types.landing_gear.static_friction='0.6';
    types.fuel_tank.contents={value:4,unit:'LBS'};
    types.engine.power={value:150,unit:'WATTS'};types.engine.location.x=8;types.engine.orient.roll=9;
    types.output.port='5100';types.output.properties='velocities/v-fps';
    const channels=JSON.parse(types.system.channels); channels[0].items[0].componentProps.gain.value='3';types.system.channels=JSON.stringify(channels);
    const fc=JSON.parse(types.flight_control.channels);fc[0].items[0].componentProps.gain.value='4';types.flight_control.channels=JSON.stringify(fc);
    const aero=JSON.parse(types.aero_coefficients.coefficients);aero[0].expression.value=5;types.aero_coefficients.coefficients=JSON.stringify(aero);
    window.__edited=next;
    const documents=await window.sync.prepareModelXml(next,base,'test',window.api);
    return {documents,types,paths:window.changes.changedModelPaths(next,base,'test')};
  })()`);
  const docs = Object.fromEntries(utility.documents.map(file => [file.path, file.content]));
  assert.match(docs['aircraft/test/Mass.xml'], /<ixx unit="SLUG\*FT2">7<\/ixx>/);
  assert.match(docs['aircraft/test/Mass.xml'], /<emptywt unit="LBS">14<\/emptywt>/);
  assert.match(docs['aircraft/test/Mass.xml'], /vendor_mass keep="yes"/);
  assert.match(docs['aircraft/test/test.xml'], /mass_balance file="Mass"/);
  assert.match(docs['aircraft/test/test.xml'], /<wingarea unit="FT2">13<\/wingarea>/);
  assert.match(docs['aircraft/test/test.xml'], /<static_friction>0.6<\/static_friction>/);
  assert.match(docs['aircraft/test/test.xml'], /<contents unit="LBS">4<\/contents>/);
  assert.match(docs['aircraft/test/test.xml'], /<gain>4<\/gain>/);
  assert.match(docs['aircraft/test/test.xml'], /<value>5<\/value>/);
  assert.match(docs['aircraft/test/test.xml'], /location unit="IN" x="8" y="2" z="3"/);
  assert.match(docs['aircraft/test/test.xml'], /orient unit="DEG" roll="9" pitch="2" yaw="3"/);
  assert.match(docs['aircraft/test/test.xml'], /port="5100"/);
  assert.match(docs['aircraft/test/test.xml'], /<property>velocities\/v-fps<\/property>/);
  assert.match(docs['aircraft/test/test.xml'], /vendor_output keep="yes"/);
  assert.match(docs['systems/Sensor.xml'], /<gain>3<\/gain>/);
  assert.match(docs['engine/Motor.xml'], /<power unit="WATTS">150<\/power>/);
  assert.equal(docs['engine/direct.xml'], '<direct name="Direct"/>');
  assert.ok(utility.paths.includes('systems/Sensor.xml'));
  // No module-specific dirty flag is needed, including direct setState.
  await evaluate(`window.store.setState({nodes:window.__edited.nodes,edges:window.__edited.edges})`);
  await until(`document.querySelector('.model-sync-bar')`);
  await new Promise(resolve => setTimeout(resolve, 3800));
  assert.match(await evaluate(`document.querySelector('.model-sync-bar').textContent`), /需要保存到仿真机/);
  atWorkspaceTop('hud', await dockLayout());
  await evaluate(`document.querySelector('[data-menu-trigger=file]').click()`);
  await evaluate(`[...document.querySelectorAll('[role="menuitem"]')].find(button=>button.textContent.trim().startsWith('保存工程')).click()`);
  await until(`window.__alerts.some(message=>message.includes('工程已写入 /test/remote-export.jve'))`);
  assert.ok(await evaluate(`Boolean(document.querySelector('.model-sync-bar'))`),'Saving a local project does not mark the simulator as saved');
  // Discard has its own confirmation and never uploads or reloads the model.
  assert.ok(await evaluate(`(()=>{const button=document.querySelector('.model-sync-save'),r=button.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===button})()`),'The floating HUD must not cover the save action');
  await send('Page.captureScreenshot', { format:'png' }).then(async result => { await writeFile('/tmp/jsbsim-model-sync-bar.png', Buffer.from(result.data,'base64')); });
  await evaluate(`document.querySelector('.model-sync-discard').click()`);
  await until(`document.querySelector('.model-discard-dialog').open`);
  assert.equal(await evaluate(`document.activeElement.textContent`), '继续编辑');
  assert.match(await evaluate(`document.querySelector('.model-discard-dialog').innerText`), /Mass.xml/);
  await send('Page.captureScreenshot', { format:'png' }).then(async result => { await writeFile('/tmp/jsbsim-model-discard-dialog.png', Buffer.from(result.data,'base64')); });
  await evaluate(`document.querySelector('.model-discard-dialog footer button').click()`);
  assert.equal(await evaluate(`String(window.store.getState().nodes.find(n=>n.data.componentType==='output').data.params.port)`),'5100');
  assert.ok(await evaluate(`Boolean(document.querySelector('.model-sync-bar'))`));
  const layoutBeforeDiscard = await evaluate(`window.store.getState().nodes.map(n=>[n.id,n.position])`);
  await evaluate(`document.querySelector('.model-sync-discard').click();document.querySelector('.model-discard-dialog .danger').click()`);
  await until(`!document.querySelector('.model-sync-bar')`);
  assert.equal(await evaluate(`window.__writes.length`), 0);
  assert.equal(await evaluate(`String(window.store.getState().nodes.find(n=>n.data.componentType==='output').data.params.port)`),'5000');
  assert.deepEqual(await evaluate(`window.store.getState().nodes.map(n=>[n.id,n.position])`),layoutBeforeDiscard);
  assert.ok(await evaluate(`window.store.getState().xmlFiles.every(f=>f.currentXml===f.originalXml&&!f.dirty)`));
  assert.equal(await evaluate(`String(JSON.parse(localStorage.getItem('jsbsim-project')).nodes.find(n=>n.data.componentType==='output').data.params.port)`),'5000');
  await new Promise(resolve=>setTimeout(resolve,300));
  await evaluate(`window.store.setState({nodes:window.__edited.nodes,edges:window.__edited.edges})`);
  await until(`document.querySelector('.model-sync-bar')`);
  await evaluate(`document.querySelector('.model-sync-bar .model-sync-save').click()`);
  await until(`document.querySelector('.model-sync-review-footer')`);
  const reviewText = await evaluate(`document.querySelector('.xml-source-browser').innerText`);
  assert.match(reviewText, /Mass.xml/); assert.match(reviewText, /Sensor.xml/); assert.match(reviewText, /Motor.xml/);
  assert.equal(await evaluate(`window.__writes.length`), 0);
  await evaluate(`document.querySelector('.model-sync-review-footer button').click()`);
  await until(`!document.querySelector('.model-sync-review-footer')`);
  assert.ok(await evaluate(`Boolean(document.querySelector('.model-sync-bar'))`));
  assert.equal(await evaluate('window.__versions.length'), 0, 'Cancelled review creates no version');
  await evaluate(`window.__failArchive=true;document.querySelector('.model-sync-bar .model-sync-save').click()`);
  await until(`document.querySelector('.model-sync-review-footer')`);
  await evaluate(`document.querySelector('.model-sync-review-footer .primary').click()`);
  await until(`document.querySelector('.model-sync-error')?.textContent.includes('SD archive unavailable')`);
  assert.equal(await evaluate('window.__writes.length'), 0);
  await evaluate('window.__failArchive=false');
  // Read failures leave every remote file untouched.
  await evaluate(`window.__failRead='systems/Sensor.xml';document.querySelector('.model-sync-bar .model-sync-save').click()`);
  await until(`document.querySelector('.model-sync-error')?.textContent.includes('USB timeout')`);
  assert.equal(await evaluate(`window.__writes.length`), 0);
  await evaluate(`window.__failRead='';document.querySelector('.model-sync-bar .model-sync-save').click()`);
  await until(`document.querySelector('.model-sync-review-footer')`);
  await send('Page.captureScreenshot', { format:'png' }).then(async result => { await writeFile('/tmp/jsbsim-model-sync-review.png', Buffer.from(result.data,'base64')); });
  await evaluate(`document.querySelector('.model-sync-review-footer .primary').click()`);
  await until(`!document.querySelector('.model-sync-bar') && !document.querySelector('.model-sync-review-footer')`);
  const written = await evaluate(`window.__writes.filter(file=>file.path.endsWith('.xml'))`);
  assert.equal(written.length, 4);
  assert.deepEqual(await evaluate(`window.__writes.filter(f=>!f.path.endsWith('.xml')).map(f=>f.path)`), ['aircraft/test/editor.layout.json']);
  for (const file of written) assert.equal(file.content, docs[file.path], `preview and upload agree for ${file.path}`);
  assert.equal(await evaluate('window.__versions.find(v=>v.phase==="saved").number'), 1);
  assert.equal(await evaluate('window.__versions.find(v=>v.phase==="before").number'), null);
  // Undo across a successful save edits the model while retaining the latest
  // verified source snapshots; it must not restore stale source-only history.
  await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true}))`);
  await until(`document.querySelector('.model-sync-bar')`);
  assert.equal(await evaluate(`String(window.store.getState().nodes.find(n=>n.data.componentType==='output').data.params.port)`),'5000');
  await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'y',ctrlKey:true,bubbles:true}))`);
  await until(`!document.querySelector('.model-sync-bar')`);
  // Layout and selection have no XML changes; reverting parameters clears pending state.
  await evaluate(`(()=>{const s=window.store.getState();s.onNodesChange([{type:'position',id:s.nodes[0].id,position:{x:999,y:999}}]);s.updateNodeParams(s.nodes[0].id,{layout:{canvas:{x:3,y:4}}});s.setSelectedNode(s.nodes[0].id)})()`);
  assert.equal(await evaluate(`Boolean(document.querySelector('.model-sync-bar'))`), false);
  await evaluate(`(()=>{const s=window.store.getState();const n=s.nodes.find(n=>n.data.componentType==='output');s.updateNodeParams(n.id,{port:'5200'})})()`);
  await until(`document.querySelector('.model-sync-bar')`);
  await evaluate(`(()=>{const s=window.store.getState();const n=s.nodes.find(n=>n.data.componentType==='output');s.updateNodeParams(n.id,{port:'5100'})})()`);
  await until(`!document.querySelector('.model-sync-bar')`);
  // Check actual undo/redo against the saved baseline.
  await new Promise(resolve=>setTimeout(resolve,300));
  await evaluate(`(()=>{const s=window.store.getState();const n=s.nodes.find(n=>n.data.componentType==='output');s.updateNodeParams(n.id,{port:'5200'})})()`);
  await until(`document.querySelector('.model-sync-bar')`);
  await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true}))`);
  await until(`!document.querySelector('.model-sync-bar')`);
  await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'y',ctrlKey:true,bubbles:true}))`);
  await until(`document.querySelector('.model-sync-bar')`);
  // Detect a remote change after review before writing anything.
  const writesBeforeRace=await evaluate('window.__writes.length');
  await evaluate(`document.querySelector('.model-sync-bar .model-sync-save').click()`);
  await until(`document.querySelector('.model-sync-review-footer')`);
  await evaluate(`window.__files['aircraft/test/test.xml']+='\\n<!-- changed elsewhere -->';document.querySelector('.model-sync-review-footer .primary').click()`);
  await until(`document.querySelector('.model-sync-error')?.textContent.includes('在对比后已变化')`);
  assert.equal(await evaluate('window.__writes.length'),writesBeforeRace);
  // Edits made while an upload is waiting must remain pending after success.
  await evaluate(`window.__holdWrite=true;document.querySelector('.model-sync-bar .model-sync-save').click()`);
  await until(`document.querySelector('.model-sync-review-footer')`);
  await evaluate(`document.querySelector('.model-sync-review-footer .primary').click()`);
  await until('window.__releaseWrite');
  await evaluate(`(()=>{const s=window.store.getState(),n=s.nodes.find(n=>n.data.componentType==='output');s.updateNodeParams(n.id,{port:'5400'});window.__holdWrite=false;window.__releaseWrite();window.__releaseWrite=null})()`);
  await until(`!document.querySelector('.model-sync-review-footer') && document.querySelector('.model-sync-bar .model-sync-save') && !document.querySelector('.model-sync-bar .model-sync-save').disabled`);
  assert.ok(await evaluate(`Boolean(document.querySelector('.model-sync-bar'))`));
  const pendingBaseline=await evaluate(`JSON.parse(localStorage.getItem('jsbsim-remote-baseline:test')).nodes.find(n=>n.data.componentType==='output').data.params.port`);
  assert.equal(String(pendingBaseline),'5200');
  assert.equal(await evaluate(`String(window.store.getState().nodes.find(n=>n.data.componentType==='output').data.params.port)`),'5400');
  // A failure after upload must not advance the saved baseline.
  await evaluate(`(()=>{const s=window.store.getState();const n=s.nodes.find(n=>n.data.componentType==='output');s.updateNodeParams(n.id,{port:'5300'});window.__badReadback='aircraft/test/test.xml'})()`);
  await until(`document.querySelector('.model-sync-bar')`);
  await evaluate(`document.querySelector('.model-sync-bar .model-sync-save').click()`);
  // The test's bad readback flag applies only after a new write below.
  await until(`document.querySelector('.model-sync-review-footer')`);
  await evaluate(`document.querySelector('.model-sync-review-footer .primary').click()`);
  await until(`document.querySelector('.model-sync-error')?.textContent.includes('回读不一致')`);
  assert.ok(await evaluate(`Boolean(document.querySelector('.model-sync-bar'))`));
  assert.equal(await evaluate(`String(JSON.parse(localStorage.getItem('jsbsim-remote-baseline:test')).nodes.find(n=>n.data.componentType==='output').data.params.port)`),'5200');
  // Environment edits use the same explicit save and readback flow, preserving other JSON groups.
  await evaluate(`(()=>{const s=window.store.getState(),n=s.nodes.find(n=>n.data.componentType==='output');window.__badReadback='';s.updateNodeParams(n.id,{port:'5200'});window.__files['config/models/test.json']=JSON.stringify({version:1,runtime:{dt:.004},diagnostics:{usbDebugPrint:true},environment:{windNorthFps:2,customField:17}},null,2);s.addNode('environment',{x:30,y:30});const env=window.store.getState().nodes.find(n=>n.data.componentType==='environment');window.store.getState().updateNodeParams(env.id,{wind_north_fps:20,wind_east_fps:3});})()`);
  await until(`document.querySelector('.model-sync-bar')`);
  await evaluate(`document.querySelector('.model-sync-bar .model-sync-save').click()`);
  await until(`document.querySelector('.model-sync-review-footer')`);
  assert.ok(await evaluate(`document.querySelector('.xml-source-browser').textContent.includes('test.json')`),'environment JSON is reviewable before save');
  const enterNote = (selector, value) => evaluate(`(()=>{
    const input = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  const environmentCommit = '更新侧风参数';
  await enterNote('.model-sync-review-footer input', environmentCommit);
  await evaluate(`window.__failSavedArchive=true;document.querySelector('.model-sync-review-footer .primary').click()`);
  await until(`document.querySelector('.model-sync-error')?.textContent.includes('版本提交失败')`);
  const writesBeforeArchiveRetry = await evaluate('window.__writes.length');
  await evaluate(`window.__failSavedArchive=false;document.querySelector('.model-sync-bar .model-sync-save').click()`);
  await until(`!document.querySelector('.model-sync-bar')`);
  assert.equal(await evaluate('window.__writes.length'), writesBeforeArchiveRetry);
  assert.equal(await evaluate('window.__versions[0].note'), environmentCommit);
  const config=await evaluate(`JSON.parse(window.__files['config/models/test.json'])`);
  assert.equal(config.environment.windNorthFps,20);assert.equal(config.environment.windEastFps,3);
  assert.equal(config.environment.customField,17);assert.equal(config.runtime.dt,.004);assert.equal(config.diagnostics.usbDebugPrint,true);
  // Restore a compact baseline after successful saves: original verified XML,
  // deleted nodes, connections and environment all return; new nodes go away.
  const savedSources=await evaluate(`window.store.getState().xmlFiles.map(f=>[f.path,f.originalXml])`);
  const savedNodeIds=await evaluate(`window.store.getState().nodes.map(n=>n.id)`);
  const savedEdges=await evaluate(`window.store.getState().edges.map(e=>[e.id,e.source,e.target,e.sourceHandle,e.targetHandle])`);
  const savedBaseline=await evaluate(`localStorage.getItem('jsbsim-remote-baseline:test')`);
  const writesBeforeDiscard=await evaluate(`window.__writes.length`);
  await evaluate(`(()=>{const s=window.store.getState(),env=s.nodes.find(n=>n.data.componentType==='environment'),output=s.nodes.find(n=>n.data.componentType==='output');s.updateNodeParams(env.id,{wind_north_fps:99});s.removeNode(output.id);s.addNode('point_mass',{x:400,y:300});const live=window.store.getState();window.store.setState({edges:[],xmlFiles:live.xmlFiles.map(f=>f.category==='main'?{...f,currentXml:f.originalXml.replace('port="5200"','port="5999"'),dirty:true}:f)})})()`);
  await until(`document.querySelector('.model-sync-bar')`);
  await evaluate(`document.querySelector('.model-sync-discard').click();document.querySelector('.model-discard-dialog .danger').click()`);
  await until(`!document.querySelector('.model-sync-bar')`);
  assert.deepEqual(await evaluate(`window.store.getState().nodes.map(n=>n.id)`),savedNodeIds);
  assert.deepEqual(await evaluate(`window.store.getState().edges.map(e=>[e.id,e.source,e.target,e.sourceHandle,e.targetHandle])`),savedEdges);
  assert.deepEqual(await evaluate(`window.store.getState().xmlFiles.map(f=>[f.path,f.currentXml])`),savedSources);
  assert.equal(await evaluate(`window.store.getState().nodes.find(n=>n.data.componentType==='environment').data.params.wind_north_fps`),20);
  assert.equal(await evaluate(`localStorage.getItem('jsbsim-remote-baseline:test')`),savedBaseline);
  assert.equal(await evaluate(`window.__writes.length`),writesBeforeDiscard);
  // An imported model can discard edits without claiming an initial upload.
  await evaluate(`(()=>{const s=window.store.getState();localStorage.removeItem('jsbsim-remote-baseline:test');window.dispatchEvent(new Event('jsbsim-remote-baseline-changed'));s.updateNodeParams(s.nodes.find(n=>n.data.componentType==='output').id,{port:'5600'})})()`);
  await until(`document.querySelector('.model-sync-discard')&&!document.querySelector('.model-sync-discard').disabled`);
  await evaluate(`document.querySelector('.model-sync-discard').click();document.querySelector('.model-discard-dialog .danger').click()`);
  await until(`document.querySelector('.model-sync-discard').disabled`);
  assert.equal(await evaluate(`String(window.store.getState().nodes.find(n=>n.data.componentType==='output').data.params.port)`),'5200');
  assert.match(await evaluate(`document.querySelector('.model-sync-bar').innerText`), /尚未保存到仿真机/);
  assert.equal(await evaluate(`window.__writes.length`),writesBeforeDiscard);
  // Long paths and both actions stay inside the notice at narrower widths.
  await send('Emulation.setDeviceMetricsOverride', { width: 700, height: 900, deviceScaleFactor: 1, mobile: false });
  assert.ok(await evaluate(`(()=>{const bar=document.querySelector('.model-sync-bar').getBoundingClientRect();return [...document.querySelectorAll('.model-sync-actions button')].every(b=>{const r=b.getBoundingClientRect();return r.left>=bar.left&&r.right<=bar.right&&r.bottom<=bar.bottom})})()`));
  await send('Page.captureScreenshot', { format:'png' }).then(async result => { await writeFile('/tmp/jsbsim-model-sync-narrow.png', Buffer.from(result.data,'base64')); });
  // Pull is read-only even with uploads disabled. The browser compares the
  // prepared local graph against a staged remote graph before replacing it.
  await send('Emulation.setDeviceMetricsOverride', {width:1500,height:1000,deviceScaleFactor:1,mobile:false});
  const fileAction = async label => {
    await evaluate(`document.querySelector('[data-menu-trigger=file]').click()`);
    await until(`document.querySelector('[role="menuitem"]')`);
    await evaluate(`[...document.querySelectorAll('[role="menuitem"]')].find(b=>b.textContent.includes(${JSON.stringify(label)})).click()`);
  };
  assert.ok(await evaluate("window.__versions.some(v=>v.phase==='before') && window.__versions.some(v=>v.phase==='saved')"));
  await fileAction('模型版本历史');
  const versions = 'dialog[aria-label="模型版本历史"]';
  await until(`document.querySelector('${versions} select')?.options.length>0 && !document.querySelector('${versions} select').disabled`);
  await until(`document.querySelector('${versions} .model-version-description')?.textContent.includes(${JSON.stringify(environmentCommit)})`);
  const manualNote = '风场标定基线';
  await enterNote(`${versions} input`, manualNote);
  await evaluate(`[...document.querySelectorAll('${versions} footer button')].find(b=>b.textContent==='提交当前版本').click()`);
  await until(`window.__versions[0].phase==='manual' && document.querySelector('${versions} [role=status]')?.textContent.includes('已提交模型版本 v')`);
  assert.equal(await evaluate('window.__versions[0].note'), manualNote);
  const rawPath='aircraft/test/test.xml';
  const initialSource=await evaluate(`window.__files[${JSON.stringify(rawPath)}]`);
  await evaluate(`window.__files[${JSON.stringify(rawPath)}]+='<!-- compare version -->';document.querySelector('${versions} footer .primary').click()`);
  await until(`document.querySelector('.model-version-diff .xml-git-pane-head')?.textContent.includes('历史版本')`);
  assert.match(await evaluate(`document.querySelector('.model-version-diff .xml-source-header').textContent`), /v\d+.*风场标定基线/);
  assert.equal(await evaluate('window.__restores'),0,'Comparing history is read-only');
  await evaluate(`document.querySelector('.model-version-diff footer button').click()`);
  await until(`document.querySelector('${versions} select')`);
  assert.equal(await evaluate('window.__restores'),0,'Going back cancels restore');
  await evaluate(`document.querySelector('${versions} footer .primary').click()`);
  await until(`document.querySelector('.model-version-diff footer .primary')`);
  await evaluate(`document.querySelector('.model-version-diff footer .primary').click()`);
  await until(`document.querySelector('${versions} [role=status]')?.textContent.includes('已恢复并回读')`);
  assert.equal(await evaluate('window.__restores'),1);
  assert.match(await evaluate('window.__versions[0].note'), /^恢复到 v\d+$/);
  assert.equal(await evaluate(`window.__files[${JSON.stringify(rawPath)}]`),initialSource);
  await evaluate(`document.querySelector('${versions} header button').click()`);
  await until(`!document.querySelector('${versions}')`);
  const openPull = async () => {
    await fileAction('从仿真机拉取模型');
    await until(`document.querySelector('.model-pull-dialog[open]')`);
    await until(`!document.querySelector('.model-pull-dialog footer .primary').disabled`);
  };
  const pullReview = async () => {
    await openPull();
    await evaluate(`document.querySelector('.model-pull-dialog footer .primary').click()`);
    await until(`document.querySelector('.model-pull-review-footer')`);
  };
  await evaluate(`(()=>{
    localStorage.setItem('jsbsim-remote-upload-enabled','false');
    const s=window.store.getState();s.updateNodeParams(s.nodes.find(n=>n.data.componentType==='output').id,{port:'5900'});
    const xml='<system name="Local only"/>';
    window.store.setState({xmlFiles:[...s.xmlFiles,{id:'local-only',path:'systems/LocalOnly.xml',category:'system',originalXml:xml,currentXml:xml,dirty:false}]});
    window.__files['aircraft/test/test.xml']=window.__files['aircraft/test/test.xml'].replace(/port="[0-9]+"/,'port="5800"').replace('</fdm_config>','<system file="RemoteOnly"/></fdm_config>');
    window.__files['systems/RemoteOnly.xml']='<system name="Remote only"><channel name="Remote"><fcs_function name="remote/value"><function><value>17</value></function></fcs_function></channel></system>';
    window.__files['engine/direct.xml']+='<!-- pulled comment -->';
    window.__files['config/models/test.json']=JSON.stringify({version:1,runtime:{dt:.008},environment:{windNorthFps:35}},null,2);
    window.capturePullState=()=>{const s=window.store.getState();return JSON.stringify({aircraft:s.aircraft,nodes:s.nodes.map(n=>[n.id,n.data]),edges:s.edges,xmlFiles:s.xmlFiles})};
    window.__failList=true;
  })()`);
  const beforePull=await evaluate('window.capturePullState()');
  const baselineBeforePull=await evaluate(`localStorage.getItem('jsbsim-remote-baseline:test')`);
  const writesBeforePull=await evaluate('window.__writes.length');
  // A list failure offers retry and cannot replace the current model.
  await fileAction('从仿真机拉取模型');
  await until(`document.querySelector('.model-pull-error')?.textContent.includes('Model list unavailable')`);
  assert.equal(await evaluate('window.capturePullState()'),beforePull);
  await evaluate(`window.__failList=false;[...document.querySelectorAll('.model-pull-dialog footer button')].find(b=>b.textContent.includes('刷新')).click()`);
  await until(`!document.querySelector('.model-pull-dialog footer .primary').disabled`);
  assert.equal(await evaluate(`document.querySelector('.model-pull-dialog select').value`),'test');
  await send('Page.captureScreenshot', {format:'png'}).then(async result=>writeFile('/tmp/jsbsim-model-pull-select.png',Buffer.from(result.data,'base64')));
  await evaluate(`document.querySelector('.model-pull-dialog footer .primary').click()`);
  await until(`document.querySelector('.model-pull-review-footer')`);
  assert.equal(await evaluate('window.capturePullState()'),beforePull,'Downloading must not load the graph');
  assert.match(await evaluate(`document.querySelector('.xml-git-pane-head').innerText`),/上位机当前版本[\s\S]*仿真机拉取版本/);
  assert.match(await evaluate(`document.querySelector('.xml-git-scroll').textContent`),/5900/,'Graph-only local edits are in the comparison');
  assert.match(await evaluate(`document.querySelector('.xml-git-scroll').textContent`),/5800/);
  assert.match(await evaluate(`document.querySelector('.xml-source-file-list').textContent`),/RemoteOnly.xml[\s\S]*上位机将新增/);
  assert.match(await evaluate(`document.querySelector('.xml-source-file-list').textContent`),/LocalOnly.xml[\s\S]*上位机将移除/);
  await send('Page.captureScreenshot',{format:'png'}).then(async result=>writeFile('/tmp/jsbsim-model-pull-review.png',Buffer.from(result.data,'base64')));
  // Local-only files are shown as removals, without a spurious XML parse error.
  await evaluate(`[...document.querySelectorAll('.xml-source-file-list button')].find(b=>b.textContent.includes('LocalOnly.xml')).click()`);
  assert.match(await evaluate(`document.querySelector('.xml-source-remote-pending').textContent`),/从当前工程移除/);
  assert.equal(await evaluate(`Boolean(document.querySelector('.xml-source-remote-error'))`),false);
  await evaluate(`[...document.querySelectorAll('.xml-source-file-list button')].find(b=>b.textContent.includes('direct.xml')).click()`);
  assert.match(await evaluate(`document.querySelector('.xml-git-scroll').textContent`),/pulled comment/,'Comment-only changes default to a text comparison');
  await evaluate(`document.querySelector('.model-pull-review-footer button').click()`);
  await until(`!document.querySelector('.model-pull-review-footer')`);
  assert.equal(await evaluate('window.capturePullState()'),beforePull);
  assert.equal(await evaluate(`localStorage.getItem('jsbsim-remote-baseline:test')`),baselineBeforePull);
  assert.equal(await evaluate('window.__writes.length'),writesBeforePull);
  // A required referenced file that cannot be fetched blocks replacement.
  await evaluate(`window.__failRead='systems/RemoteOnly.xml'`);
  await openPull();
  await evaluate(`document.querySelector('.model-pull-dialog footer .primary').click()`);
  await until(`document.querySelector('.model-pull-error')?.textContent.includes('加载不完整')`);
  assert.equal(await evaluate('window.capturePullState()'),beforePull);
  await evaluate(`window.__failRead='';document.querySelector('.model-pull-dialog footer button').click()`);
  // Local edits after the review cannot be silently overwritten.
  await pullReview();
  await evaluate(`(()=>{const s=window.store.getState();s.updateNodeParams(s.nodes.find(n=>n.data.componentType==='output').id,{port:'5950'});document.querySelector('.model-pull-review-footer .primary').click()})()`);
  await until(`document.querySelector('.model-sync-error')?.textContent.includes('模型已变化')`);
  assert.equal(await evaluate(`String(window.store.getState().nodes.find(n=>n.data.componentType==='output').data.params.port)`),'5950');
  assert.equal(await evaluate(`localStorage.getItem('jsbsim-remote-baseline:test')`),baselineBeforePull);
  // A cache write failure restores the previous graph and baseline.
  await pullReview();
  const beforeStorageFailure=await evaluate('window.capturePullState()');
  await evaluate(`window.__originalSetItem=Storage.prototype.setItem;window.__failStorage=true;Storage.prototype.setItem=function(key,value){if(key==='jsbsim-project'&&window.__failStorage){window.__failStorage=false;throw new Error('Cache write failed')}return window.__originalSetItem.call(this,key,value)};document.querySelector('.model-pull-review-footer .primary').click()`);
  await until(`document.querySelector('.model-sync-error')?.textContent.includes('Cache write failed')`);
  await evaluate(`Storage.prototype.setItem=window.__originalSetItem`);
  assert.equal(await evaluate('window.capturePullState()'),beforeStorageFailure);
  assert.equal(await evaluate(`localStorage.getItem('jsbsim-remote-baseline:test')`),baselineBeforePull);
  // Confirmed pull updates the editor, sources and cache, without remote writes.
  await pullReview();
  await evaluate(`document.querySelector('.model-pull-review-footer .primary').click()`);
  await until(`!document.querySelector('.model-pull-review-footer')&&!document.querySelector('.model-sync-error')&&!document.querySelector('.model-sync-bar')`);
  assert.equal(await evaluate(`String(window.store.getState().nodes.find(n=>n.data.componentType==='output').data.params.port)`),'5800');
  assert.equal(await evaluate(`window.store.getState().nodes.find(n=>n.data.componentType==='environment').data.params.wind_north_fps`),35);
  assert.equal(await evaluate(`window.store.getState().xmlFiles.some(f=>f.path==='systems/LocalOnly.xml')`),false);
  assert.ok(await evaluate(`window.store.getState().xmlFiles.some(f=>f.path==='systems/RemoteOnly.xml')`));
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('jsbsim-project')).xmlFiles.find(f=>f.category==='main').currentXml`),await evaluate(`window.__files['aircraft/test/test.xml']`));
  assert.equal(await evaluate(`String(JSON.parse(localStorage.getItem('jsbsim-remote-baseline:test')).nodes.find(n=>n.data.componentType==='output').data.params.port)`),'5800');
  assert.equal(await evaluate('window.__writes.length'),writesBeforePull);
  // Pull also works with an empty editor and a different selected remote model.
  await evaluate(`window.__files['aircraft/other/other.xml']='<fdm_config name="Other aircraft"><metrics><wingarea unit="FT2">11</wingarea></metrics></fdm_config>'`);
  await fileAction('关闭模型');
  await until(`window.store.getState().nodes.length===0`);
  await openPull();
  await evaluate(`(()=>{const select=document.querySelector('.model-pull-dialog select');select.value='other';select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await evaluate(`document.querySelector('.model-pull-dialog footer .primary').click()`);
  await until(`document.querySelector('.model-pull-review-footer')`);
  assert.equal(await evaluate(`window.store.getState().nodes.length`),0);
  assert.match(await evaluate(`document.querySelector('.xml-source-file-list').textContent`),/上位机将新增/);
  await evaluate(`document.querySelector('.model-pull-review-footer .primary').click()`);
  await until(`localStorage.getItem('jsbsim-remote-model')==='other'&&window.store.getState().nodes.length>0`);
  assert.equal(await evaluate('window.__writes.length'),writesBeforePull);
  if (process.env.JSBSIM_QUOTA_LIBRARY) {
    const library=process.env.JSBSIM_QUOTA_LIBRARY,model='XCD20_FlightIdentified';
    const {readdir}=await import('node:fs/promises');const docs={};
    for(const filename of await readdir(path.join(library,'aircraft',model))){
      if(filename.endsWith('.xml'))docs['aircraft/'+model+'/'+filename]=await readFile(path.join(library,'aircraft',model,filename),'utf8');
    }
    for(const filename of ['XCD20_V5315_KV300.xml','XCD20_CINE1510_3B_FlightIdentified.xml'])docs['engine/'+filename]=await readFile(path.join(library,'engine',filename),'utf8');
    docs['config/models/'+model+'.json']=await readFile(path.join(library,'config/models',model+'.json'),'utf8');
    const large=backend('load_model',{model,documents:docs});
    await evaluate(`Object.assign(window.__files,${JSON.stringify(docs)});window.__largeProject=${JSON.stringify(large)};window.cache=(await import('/src/utils/modelStorage.ts')).modelStorage`);
    await evaluate(`(()=>{
      window.__quotaSetItem=Storage.prototype.setItem;window.__quotaLimit=5*1024*1024;
      Storage.prototype.setItem=function(key,value){const data=new Map(Object.keys(this).map(k=>[k,this.getItem(k)]));data.set(String(key),String(value));const bytes=[...data].reduce((n,[k,v])=>n+2*(k.length+v.length),0);if(bytes>window.__quotaLimit)throw new DOMException('The quota has been exceeded.','QuotaExceededError');return window.__quotaSetItem.call(this,key,value)};
      localStorage.setItem('jsbsim-script-editor:quota.xml','preserve saved script');localStorage.setItem('jsbsim-global-variables','{"keep":42}');
      localStorage.setItem('jsbsim-remote-baseline:quota-history',JSON.stringify({aircraft:{name:'history'},nodes:[],edges:[],vendor:'历史原始 XML '+('x'.repeat(100000))}));
      window.__historyBefore=window.cache.getItem('jsbsim-remote-baseline:quota-history');
      const bytes=Object.keys(localStorage).reduce((n,k)=>n+2*(k.length+localStorage.getItem(k).length),0);
      localStorage.setItem('px4-parameter-metadata:quota-fill','m'.repeat(Math.floor((window.__quotaLimit-bytes-8192)/2)));
      try{localStorage.setItem('jsbsim-project',JSON.stringify(window.__largeProject));window.__plainWriteFailed=false}catch(e){window.__plainWriteFailed=e.name==='QuotaExceededError'}
    })()`);
    assert.equal(await evaluate('window.__plainWriteFailed'),true,'actual large model reproduces the original plain-storage failure');
    await openPull();await evaluate(`(()=>{const e=document.querySelector('.model-pull-dialog select');e.value='XCD20_FlightIdentified';e.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('.model-pull-dialog footer .primary').click()})()`);
    await until(`document.querySelector('.model-pull-review-footer')`);
    await evaluate(`document.querySelector('.model-pull-review-footer .primary').click()`);
    await until(`!document.querySelector('.model-pull-review-footer')&&!document.querySelector('.model-sync-error')&&localStorage.getItem('jsbsim-remote-model')==='XCD20_FlightIdentified'`);
    assert.equal(await evaluate(`window.store.getState().xmlFiles.find(f=>f.path.endsWith('/GuideRailsXML.xml')).originalXml`),docs['aircraft/'+model+'/GuideRailsXML.xml']);
    assert.equal(await evaluate(`window.store.getState().xmlFiles.find(f=>f.path.endsWith('/SceneParameters.xml')).currentXml`),docs['aircraft/'+model+'/SceneParameters.xml']);
    assert.equal(await evaluate(`localStorage.getItem('jsbsim-project').startsWith('!jsbsim:gzip:1:')`),true);
    assert.equal(await evaluate(`JSON.parse(window.cache.getItem('jsbsim-project')).xmlFiles.find(f=>f.path.endsWith('/GuideRailsXML.xml')).originalXml`),docs['aircraft/'+model+'/GuideRailsXML.xml']);
    assert.equal(await evaluate(`window.cache.getItem('jsbsim-remote-baseline:quota-history')===window.__historyBefore`),true);
    assert.equal(await evaluate(`localStorage.getItem('jsbsim-script-editor:quota.xml')`),'preserve saved script');
    assert.equal(await evaluate(`localStorage.getItem('jsbsim-global-variables')`),'{'+'"keep":42'+'}');
    assert.equal(await evaluate('window.__writes.length'),writesBeforePull);
    await send('Page.captureScreenshot',{format:'png'}).then(async r=>writeFile('/tmp/jsbsim-model-pull-quota.png',Buffer.from(r.data,'base64')));
    await evaluate(`localStorage.setItem('jsbsim-quota-reload-fixture','true');Storage.prototype.setItem=window.__quotaSetItem`);
    await send('Page.reload');await until(`document.querySelector('.toolbar')`);
    await evaluate(`window.store=(await import('/src/store/flowStore.ts')).useFlowStore;window.cache=(await import('/src/utils/modelStorage.ts')).modelStorage`);
    await until(`window.store.getState().xmlFiles.some(f=>f.path.endsWith('/GuideRailsXML.xml'))`);
    assert.equal(await evaluate(`window.store.getState().xmlFiles.find(f=>f.path.endsWith('/GuideRailsXML.xml')).currentXml`),docs['aircraft/'+model+'/GuideRailsXML.xml']);
    assert.equal(await evaluate(`window.store.getState().aircraft.name`),model);
    console.log('PASS: actual identified rail model pulls under a reproduced 5 MiB quota, keeps historical baselines/scripts/preferences, preserves complete XML and restores after reload.');
  }
  console.log('PASS: XML sync and pull: staged full-model comparison, current graph edits, additions/removals/comments/environment, cancellation, list retry, missing references, concurrent edits, cache rollback, confirmed read-only replacement and empty-editor model selection');
} finally {
  socket?.close(); chrome.kill('SIGTERM'); vite.kill('SIGTERM'); server.close();
  await rm(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
