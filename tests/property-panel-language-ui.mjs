import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const ui = await uiBrowser(`
import React from 'react';
import { createRoot } from 'react-dom/client';
import PropertyPanel from './src/components/PropertyPanel';
import FileManager from './src/components/FileManager';
import ComponentPropertyPanel from './src/components/expression/ComponentPropertyPanel';
import { BlockPropertyPanel } from './src/components/expression/BlockPropertyPanel';
import LutTablePreview from './src/components/expression/LutTablePreview';
import { componentDefs } from './src/utils/componentDefs';
import { useFlowStore } from './src/store/flowStore';
import { setLanguage } from './src/i18n';
import './src/App.css';

const table = {kind:'table',tableType:'1D',var1:'aero/alpha-rad',var2:'',var3:'',
  breakpoints1:[0, 1],breakpoints2:[],breakpoints3:[],data:[[0],[0.8]]};
const functions = [{type:'function', name:'fcs/example', expression:{kind:'value', value:1}}];
const fixtures = {
  aero_coefficients: {coefficients: JSON.stringify([
    {name:'aero/LIFT__CL', axis:'LIFT', description:'Lift model', expression:table},
    {name:'aero/DRAG__CD', axis:'DRAG', description:'Drag model', expression:{kind:'value', value:0.02}},
  ])},
  input: {type:'HIL_ACTUATOR_CONTROLS', transport:'AUTO', properties:'fcs/a,fcs/b,fcs/c,fcs/d',
    latency_probe_axis:'roll', latency_probe_positive_channel:'0', latency_probe_negative_channel:'1'},
  output: {type:'HIL_SENSOR', transport:'AUTO', imu_rotation:'24'},
  serial_hil: {imu_rotation:'24', latency_probe_axis:'yaw', latency_probe_positive_channel:'0', latency_probe_negative_channel:'1'},
  pwm_capture: {channels:[{name:'Channel A',device:'/dev/pwmcap0',property:'fcs/command'}]},
  flight_control: {file:'Control', channels:JSON.stringify([{name:'Control Loop',items:functions}])},
  system: {file:'Logic', channels:JSON.stringify([{name:'Logic Loop',items:functions}])},
  engine: {file:'Engine', _source_file:'Engine.xml', maxhp:40, _tables:JSON.stringify([{name:'Thrust',data:[[0,0],[1,2]]}])},
};
const nodes = componentDefs.map(def => ({
  id:def.type, position:{x:0,y:0}, data:{componentType:def.type,label:def.label,params:{
    ...Object.fromEntries(Object.entries(def.params).map(([key,field]) => [key,field.default])),
    ...fixtures[def.type],
  }},
}));
const subFiles = [
  {id:'engine-file',fileName:'Engine',fileType:'engine',data:{engineType:'piston'}},
  {id:'thruster-file',fileName:'Thruster',fileType:'thruster',data:{thrusterType:'propeller'}},
  {id:'system-file',fileName:'Example',fileType:'system',data:{properties:[{name:'fcs/signal',value:1}]}},
];
useFlowStore.setState({nodes, subFiles, selectedNodeId:'aero_coefficients'});
window.flow = useFlowStore;
window.setLanguage = setLanguage;
window.componentTypes = nodes.map(node=>node.id);
function Harness() {
  const [showTable, setShowTable] = React.useState(false);
  window.showTable = setShowTable;
  return <>
    <main style={{position:'relative',height:'100vh',width:338}}>
      <div className="right-workspace-dock"><div className="right-dock-panels"><div className="right-sidebar">
        <PropertyPanel/><FileManager/>
      </div></div></div>
    </main>
    <div className="expr-props" style={{position:'absolute',top:0,left:348}}>
      <ComponentPropertyPanel data={{itemType:'pure_gain',name:'fcs/gain',inputs:['fcs/input'],
        meta:{label:'增益 pure_gain',icon:'G',color:'#10b981'},compProps:{gain:{value:'1.2'}}}}
        onChange={()=>{}} onDelete={()=>{}} />
      <BlockPropertyPanel expr={{kind:'value',value:0.1}} onChange={()=>{}} isRoot/>
    </div>
    {showTable && <LutTablePreview title="aero/LIFT__CL" expression={table} onChange={()=>{}} onClose={()=>setShowTable(false)}/>}
  </>;
}
createRoot(document.getElementById('root')).render(<Harness />);
`, { port: 5272, width: 1200, height: 980, setup: "localStorage.setItem('jsbsim-language', 'en-US');" });

try {
  const afterRender = () => ui.ev('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const select = async type => {
    await ui.ev(`flow.getState().setSelectedNode(${JSON.stringify(type)})`);
    await afterRender();
    await ui.ev('document.querySelector(".right-sidebar").scrollTop = 0');
  };
  const noChinese = async (selector, label) => {
    const content = await ui.ev(`(() => {
      const surface = document.querySelector(${JSON.stringify(selector)});
      return [surface.textContent, ...[...surface.querySelectorAll('[aria-label],[title],[placeholder]')]
        .flatMap(el => ['aria-label','title','placeholder'].map(name => el.getAttribute(name)))].join(' ');
    })()`);
    assert.doesNotMatch(content, /\p{Script=Han}/u, label);
  };
  await ui.until("document.querySelector('.ae-group-label')?.textContent === 'Lift'");
  assert.equal(await ui.ev('document.querySelector(".ae-header").textContent'), '2 coefficients');
  assert.equal(await ui.ev('document.querySelectorAll(".property-panel > .ae-open-expr-btn").length'), 1);
  await ui.click("document.querySelector('.ae-item')");
  await ui.until("document.querySelector('select[aria-label=\"Force or Moment Axis\"]')?.value === 'LIFT'");
  assert.ok(await ui.ev('Boolean(document.querySelector(".lut-chart-axis-title"))'));
  await noChinese('.property-panel', 'expanded aerodynamic coefficient and chart');
  await ui.click("document.querySelector('.ae-editor-panel .signal-path-trigger')");
  await ui.until('document.querySelector(".signal-path-menu")');
  await noChinese('.signal-path-menu', 'signal selector');
  await ui.ev('document.querySelector(".ae-editor-panel .signal-path-trigger").click()');

  for (const type of await ui.ev('componentTypes')) {
    await select(type);
    if (['system', 'flight_control'].includes(type)) await ui.ev('document.querySelector(".prop-merged-title + div > div").click()');
    if (type === 'engine') await ui.ev('[...document.querySelectorAll(".prop-merged-title")].at(-1).click()');
    if (type === 'moving_platform') await ui.ev('document.querySelectorAll(".inspector-disclosure").forEach(details => { details.open = true; })');
    await noChinese('.property-panel', type);
  }
  await select('mid360');
  await ui.ev(`flow.setState(state => ({nodes: state.nodes.map(node => node.id === 'mid360'
    ? {...node, data: {...node.data, params: {ip: '127.0.0.2', point_rate: 30000}}} : node), xmlFiles: [{
        path: 'aircraft/Test/Systems/Imu.xml',
        currentXml: '<system><channel><sensor><output>fixture/imu/gyro-y</output></sensor></channel></system>',
      }]}))`);
  await afterRender();
  const imuInputs = await ui.ev('[...document.querySelectorAll(\'.property-panel input[id*="-param-imu_"]\')].map(input => Number(input.value))');
  assert.deepEqual(imuInputs, [200]);
  await ui.ev(`(() => {
    const input = document.querySelector('input[id$="-param-imu_rate_hz"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '500');
    input.dispatchEvent(new Event('input', {bubbles: true}));
  })()`);
  await ui.click('document.querySelector(".property-panel .inspector-disclosure summary")');
  assert.deepEqual(await ui.ev('[...document.querySelectorAll(".property-panel .inspector-disclosure input")].map(input => input.value)'), [
    'sensor/imu/gyroX_rps', 'sensor/imu/gyroY_rps', 'sensor/imu/gyroZ_rps',
    'sensor/imu/accelX_mps2', 'sensor/imu/accelY_mps2', 'sensor/imu/accelZ_mps2',
  ]);
  await ui.click(`document.querySelector('input[aria-label="Gyro Y"]').closest('.signal-path-input').querySelector('.signal-path-trigger')`);
  const fixtureFolder = `[...document.querySelectorAll('.signal-path-menu summary')].find(summary => summary.textContent === 'fixture')`;
  const imuFolder = `${fixtureFolder}.parentElement.querySelector(':scope > details > summary')`;
  await ui.until(fixtureFolder);
  await ui.click(fixtureFolder);
  await ui.until(imuFolder);
  await ui.click(imuFolder);
  const fixtureSignal = `[...document.querySelectorAll('.signal-path-menu button')].find(button => button.textContent.includes('fixture/imu/gyro-y'))`;
  await ui.until(fixtureSignal);
  await ui.click(fixtureSignal);
  await ui.ev(`(() => {
    const input = document.querySelector('input[aria-label="Accelerometer X"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'fixture/imu/accel-x[2]');
    input.dispatchEvent(new Event('input', {bubbles: true}));
  })()`);
  assert.deepEqual(await ui.ev('flow.getState().nodes.find(node => node.id === "mid360").data.params'), {
    ip: '127.0.0.2', point_rate: 30000, imu_rate_hz: 500,
    imu_gyro_y_property: 'fixture/imu/gyro-y', imu_accel_x_property: 'fixture/imu/accel-x[2]',
  });
  await noChinese('.file-manager', 'file manager');
  await noChinese('.expr-props', 'component and expression properties');

  for (const id of ['engine-file', 'thruster-file', 'system-file']) {
    await ui.ev(`flow.getState().setEditingSubFile(${JSON.stringify(id)})`);
    await afterRender();
    await noChinese('.subfile-editor', id);
  }
  await ui.ev('flow.getState().setEditingSubFile(null)');

  await ui.ev('showTable(true)');
  await ui.until('document.querySelector(".lut-workspace-dialog")');
  await noChinese('.lut-workspace-dialog', 'editable lookup table');
  await ui.ev('showTable(false)');

  await select('aero_coefficients');
  await ui.ev('setLanguage("zh-CN")');
  await ui.until("document.querySelector('.ae-group-label')?.textContent === '升力'");
  assert.equal(await ui.ev('document.querySelector(".ae-header").textContent'), '2 个系数');
  assert.equal(await ui.ev('document.querySelector(".comp-prop-panel [data-parameter=gain] label").textContent'), '增益');
  assert.equal(await ui.ev('JSON.parse(flow.getState().nodes.find(node=>node.id==="aero_coefficients").data.params.coefficients)[0].axis'), 'LIFT');
  assert.deepEqual(ui.errors, []);
  console.log('PASS: 24 English property panels, coefficient details and chart, signal picker, files, lookup table, and live Chinese language switch');
} finally {
  await ui.close();
}
