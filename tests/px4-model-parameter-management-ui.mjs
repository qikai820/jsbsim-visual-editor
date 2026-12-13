import assert from 'node:assert/strict';
import { uiBrowser } from './support/ui-browser.mjs';

const setup = `
  localStorage.setItem('jsbsim-language', 'zh-CN');
  localStorage.setItem('jsbsim-remote-upload-enabled', 'true');
  localStorage.setItem('jsbsim-multi-model-slots-v1', JSON.stringify({ '01': 'F450' }));
  window.__TAURI_INTERNALS__ = { transformCallback: () => 1, invoke: (command, args) => window.native(command, args) };
`;
const source = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import Toolbox from './src/components/Px4Toolbox';
  import { Parser, crc32, encode, view } from './src/px4/protocol';
  import './src/App.css';

  const parser = new Parser(), text = new TextEncoder();
  const nameOf = bytes => new TextDecoder().decode(bytes).split(String.fromCharCode(0))[0];
  const metadataUri = 'https://metadata.test/params.json';
  const metadataBytes = text.encode(JSON.stringify({ version: 1, parameters: [
    { name: 'TEST_I', min: 0.08, rebootRequired: true },
    { name: 'TEST_OLD', max: 2 },
  ] }));
  const generalBytes = text.encode(JSON.stringify({ metadataTypes: [{ type: 1, uri: metadataUri, fileCrc: crc32(metadataBytes) }] }));
  let channel, sequence = 0, session = 0;
  window.armed = false;
  window.running = 'MorphQuad';
  window.writes = [];
  window.saved = [];
  window.live = { TEST_P: Math.fround(0.3), TEST_I: Math.fround(0.125), TEST_OLD: 2, TEST_MATCH: 1 };
  const entry = (name, value, type = 9) => ({ name, type, value });
  const candidates = [
    { id: 'hil', name: '基础 HIL', source: 'file', parameters: [entry('TEST_P', 0.15), entry('TEST_I', 0.07), entry('TEST_ABSENT', 6), entry('TEST_MATCH', 1), entry('TEST_OLD', 3, 6)] },
    { id: 'tune', name: '姿态测试', source: 'controller', updatedAtMs: Date.UTC(2026, 11, 4, 8), parameters: [entry('TEST_P', 0.2), entry('TEST_I', 0.05), entry('TEST_OLD', 2)] },
  ];
  const documents = {
    MorphQuad: { version: 1, model: 'MorphQuad', defaultId: 'hil', profiles: candidates },
    F450: { version: 1, model: 'F450', defaultId: null, profiles: [] },
  };
  const revisions = { MorphQuad: 1, F450: 0 };
  window.fillLayoutProfile = () => {
    const profile = documents.F450.profiles[0];
    for (let index = 0; index < 60; index++) {
      const name = 'PX4_LAYOUT_' + String(index).padStart(2, '0');
      window.live[name] = index;
      profile.parameters.push(entry(name, index));
    }
    revisions.F450++;
  };
  const token = model => model + ':' + revisions[model];
  const state = model => ({ document: structuredClone(documents[model]), token: token(model), revision: null });
  const frame = (id, payload) => channel.onmessage({
    kind: 'data', sessionId: session, direction: 'rx', timeMs: Date.now(), elapsedUs: 1,
    peer: '127.0.0.1:40000', datagram: true, bytes: Array.from(encode(id, payload, sequence++, 7, 1)),
  });
  const heartbeat = () => frame(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 32 + (window.armed ? 128 : 0), 3, 3));
  function sendParameter(name) {
    if (!(name in window.live)) return;
    const payload = new Uint8Array(25), data = view(payload);
    const names = Object.keys(window.live);
    const type = name === 'TEST_OLD' ? 6 : 9;
    if (type === 6) data.setInt32(0, window.live[name], true); else data.setFloat32(0, window.live[name], true);
    data.setUint16(4, names.length, true);
    data.setUint16(6, names.indexOf(name), true);
    payload.set(text.encode(name), 8);
    payload[24] = type;
    frame(22, payload);
  }
  setInterval(() => { if (channel) heartbeat(); }, 400);
  window.native = async (command, args) => {
    if (command === 'px4_router_read') return { simulator: '127.0.0.1', state: 'running',
      config: { toolbox_port: 14553 }, active_config: { toolbox_port: 14553 }, routes: [] };
    if (command === 'simulator_network_target_get') return '127.0.0.1';
    if (command === 'px4_metadata_fetch') return Array.from(args.uri === metadataUri ? metadataBytes : generalBytes);
    if (command === 'px4_metadata_decode') return new TextDecoder().decode(Uint8Array.from(args.bytes));
    if (command === 'get_aircraft_library') return { library: [{ id: 'F450', remote: true }, { id: 'MorphQuad', remote: true }] };
    if (command === 'sim_instance_snapshot') return { model: window.running, state: window.running ? 'running' : 'stopped', age_ms: 0 };
    if (command === 'model_parameter_sets_read') return state(args.model);
    if (command === 'model_parameter_sets_save') {
      if (token(args.model) !== args.expected) throw Error('Stale write');
      documents[args.model] = structuredClone(args.document);
      revisions[args.model]++;
      window.saved.push(structuredClone(args));
      return { ...state(args.model), revision: { number: revisions[args.model] } };
    }
    if (command === 'tool_transport_open') {
      channel = args.onEvent;
      session++;
      heartbeat();
      return { sessionId: session, path: 'simulator UDP' };
    }
    if (command === 'tool_transport_write') {
      for (const message of parser.push(Uint8Array.from(args.bytes))) {
        const payload = message.payload;
        if (message.id === 76 && view(payload).getFloat32(0, true) === 397) {
          const info = new Uint8Array(108);
          view(info).setUint32(4, crc32(generalBytes), true);
          info.set(text.encode('https://metadata.test/general.json'), 8);
          frame(397, info);
        }
        if (message.id === 21) Object.keys(window.live).forEach(sendParameter);
        if (message.id === 20) sendParameter(nameOf(payload.subarray(4, 20)));
        if (message.id === 23) {
          const name = nameOf(payload.subarray(6, 22));
          window.writes.push(name);
          if (name !== window.rejectWrite) {
            window.live[name] = payload[22] === 6 ? view(payload).getInt32(0, true) : view(payload).getFloat32(0, true);
          }
          sendParameter(name);
        }
      }
      return args.bytes.length;
    }
    return null;
  };
  createRoot(document.getElementById('root')).render(<div className="px4-toolbox-native-root"><Toolbox nativeWindow onClose={() => {}} /></div>);
`;

const ui = await uiBrowser(source, { setup, port: 5193 });
const { ev, until, send } = ui;
const button = label => `Array.from(document.querySelectorAll('.px4-toolbox button')).find(element => element.textContent === ${JSON.stringify(label)})`;
const click = label => ui.click(button(label));
const enabled = label => until(`(${button(label)}) && !(${button(label)}).disabled`);
const select = (label, value) => ev(`{
  const element = document.querySelector('select[aria-label="' + ${JSON.stringify(label)} + '"]');
  element.value = ${JSON.stringify(value)};
  element.dispatchEvent(new Event('change', { bubbles: true }));
}`);
const selection = label => `document.querySelector('select[aria-label="' + ${JSON.stringify(label)} + '"]')?.value`;
const selected = label => ev(selection(label));
const compareTable = 'document.querySelector(".px4-model-params-comparison table")';
const compareCheckbox = name => `${compareTable}.querySelector('input[aria-label="选择 ${name}"]')`;
const forceCheckbox = 'document.querySelector(".px4-model-params-force-write input")';
const visibleParameters = () => ev(`Array.from(${compareTable}.querySelectorAll('tbody code'), code => code.textContent)`);
const checkedParameters = () => ev(`Array.from(${compareTable}.querySelectorAll('input:checked'), input => input.closest('tr').querySelector('code').textContent)`);
const reviewParameters = () => ev('Array.from(document.querySelectorAll("dialog[open] .px4-model-params-review code"), code => code.textContent)');

try {
  await until('document.querySelector(".px4-status.connected")');
  await until('document.querySelector(".px4-metadata-status")?.textContent.includes("飞控匹配")');
  await click('参数管理');
  await enabled('模型参数核对');
  assert.equal(await selected('当前管理模型'), 'MorphQuad');
  assert.equal(await selected('候选参数集'), 'hil');
  const optionText = await ev('Array.from(document.querySelectorAll(".px4-model-params-profile option"), option => option.textContent.trim())');
  assert.match(optionText[0], /基础 HIL（默认） · 5 项 · 时间未知/);
  assert.match(optionText[1], /姿态测试 · 3 项 · 2026/);
  assert.match(await ev('document.querySelector(".px4-model-params-profile-meta").textContent'), /最后修改 时间未知/);
  assert.equal(await ev(`(${button('模型参数导入')}).title`), '请先核对模型参数');
  assert.equal(await ev(`(${button('模型参数更新')}).title`), '请先核对模型参数');
  await click('模型参数核对');
  await until(compareTable);
  assert.match(await ev(`${compareTable}.textContent`), /TEST_ABSENT.*飞控缺少/);
  await click('模型参数导入');
  assert.deepEqual(await reviewParameters(), ['TEST_P']);
  assert.equal(await ev(`(${button('确认写入飞控')}).disabled`), true);
  await click('选中显示项');
  await enabled('确认写入飞控');
  await click('取消');
  await click('模型参数更新');
  assert.deepEqual(await reviewParameters(), ['TEST_I', 'TEST_OLD', 'TEST_P']);
  assert.equal(await ev(`(${button('确认保存并留版')}).disabled`), true);
  await click('选中显示项');
  await enabled('确认保存并留版');
  await click('取消');
  assert.deepEqual(await checkedParameters(), []);
  assert.deepEqual(await ev('window.writes'), []);
  assert.deepEqual(await ev('window.saved'), []);
  await click('一致 1');
  assert.equal(await ev(`(${button('一致 1')}).getAttribute('aria-pressed')`), 'true');
  assert.deepEqual(await visibleParameters(), ['TEST_MATCH']);
  assert.equal(await ev(`${compareCheckbox('TEST_MATCH')}.disabled`), true);
  await click('全选不同参数');
  assert.deepEqual(await checkedParameters(), []);
  await click('不同 3');
  assert.deepEqual(await visibleParameters(), ['TEST_I', 'TEST_OLD', 'TEST_P']);
  assert.deepEqual(await checkedParameters(), ['TEST_I', 'TEST_OLD', 'TEST_P']);
  await ui.click(compareCheckbox('TEST_I'));
  await ui.click(compareCheckbox('TEST_OLD'));
  assert.deepEqual(await checkedParameters(), ['TEST_P']);
  await click('飞控缺少 1');
  assert.deepEqual(await visibleParameters(), ['TEST_ABSENT']);
  assert.equal(await ev(`${compareCheckbox('TEST_ABSENT')}.disabled`), true);
  await click('类型不符 0');
  assert.match(await ev(`${compareTable}.textContent`), /此分类没有参数/);
  await click('全部 5');
  assert.deepEqual(await checkedParameters(), ['TEST_P']);
  await click('清空选择');
  assert.deepEqual(await checkedParameters(), []);

  await select('候选参数集', 'tune');
  await until(`!${compareTable}`);
  assert.match(await ev('document.querySelector(".px4-model-params-profile-meta").textContent'), /最后修改 2026/);
  assert.equal(await ev(`(${button('模型参数导入')}).disabled`), true);
  await click('模型参数核对');
  await until(compareTable);
  await ui.click(compareCheckbox('TEST_P'));
  await click('类型不符 1');
  assert.deepEqual(await visibleParameters(), ['TEST_OLD']);
  assert.equal(await ev(`${compareCheckbox('TEST_OLD')}.disabled`), true);
  await click('模型参数更新');
  assert.match(await ev('document.querySelector("dialog[open]").textContent'), /MorphQuad · 姿态测试/);
  assert.deepEqual(await reviewParameters(), ['TEST_P']);
  await click('确认保存并留版');
  await until('window.saved.length === 1');
  await enabled('设为默认');
  assert.deepEqual(await ev('window.saved[0].document.profiles.map(profile => profile.parameters[0].value)'), [0.15, Math.fround(0.3)]);
  assert.equal(await ev('window.saved[0].document.profiles[1].parameters[1].value'), 0.05);
  assert.deepEqual(await ev('window.writes'), []);
  await click('设为默认');
  await until('window.saved.length === 2');
  assert.equal(await ev('window.saved[1].document.defaultId'), 'tune');

  await select('当前管理模型', 'F450');
  await enabled('添加参数集');
  await click('添加参数集');
  await until('document.querySelector("dialog[open] input[type=text]")');
  await ev(`{
    const input = document.querySelector('dialog[open] input[type=text]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '悬停基线');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const fileInput = document.querySelector('dialog[open] input[type=file]');
    const transfer = new DataTransfer();
    transfer.items.add(new File(['# QGC\\n1\\t1\\tTEST_P\\t0.1\\t9\\n'], 'f450.params'));
    fileInput.files = transfer.files;
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  }`);
  await enabled('保存参数集');
  await click('保存参数集');
  await until('window.saved.length === 3');
  await enabled('模型参数核对');
  assert.equal(await ev('window.saved[2].document.model'), 'F450');
  assert.equal(await ev('window.saved[2].document.profiles[0].name'), '悬停基线');
  await click('模型参数核对');
  await until(compareTable);
  await ui.click(compareCheckbox('TEST_P'));
  assert.equal(await ev(`(${button('模型参数导入')}).disabled`), true, 'different running model');
  assert.equal(await ev(`(${button('模型参数更新')}).disabled`), true, 'different running model');

  await select('当前管理模型', 'MorphQuad');
  await enabled('模型参数核对');
  assert.equal(await selected('候选参数集'), 'tune');
  await select('候选参数集', 'hil');
  await click('模型参数核对');
  await until(compareTable);
  await ui.click(compareCheckbox('TEST_P'));
  await click('模型参数导入');
  assert.deepEqual(await reviewParameters(), ['TEST_P']);
  await ev('window.live.TEST_P = Math.fround(0.31)');
  await click('确认写入飞控');
  await until('document.querySelector(".px4-model-params [role=alert]")?.textContent.includes("在预览后已变化")');
  assert.deepEqual(await ev('window.writes'), []);
  await enabled('模型参数核对');
  await click('模型参数核对');
  await until(compareTable);
  await ui.click(compareCheckbox('TEST_P'));
  await click('一致 1');
  await click('模型参数核对');
  await until(compareTable);
  assert.equal(await ev(`(${button('全部 5')}).getAttribute('aria-pressed')`), 'true');
  assert.deepEqual(await checkedParameters(), []);
  await click('模型参数导入');
  assert.deepEqual(await reviewParameters(), ['TEST_P']);
  assert.equal(await ev(`(${button('确认写入飞控')}).disabled`), true);
  await click('选中显示项');
  await enabled('确认写入飞控');
  await ev('window.armed = true');
  await until(`(${button('确认写入飞控')}).disabled`);
  assert.deepEqual(await ev('window.writes'), []);
  await ev('window.armed = false');
  await enabled('确认写入飞控');
  await click('确认写入飞控');
  await until('document.querySelector(".px4-model-params-results")?.textContent.includes("已回读确认")');
  assert.deepEqual(await ev('window.writes'), ['TEST_P']);
  assert.equal(await ev('window.live.TEST_P'), Math.fround(0.15));
  assert.equal(await ev('window.live.TEST_I'), 0.125);

  await enabled('模型参数核对');
  await click('模型参数核对');
  await until(compareTable);
  assert.equal(await ev(`${forceCheckbox}.checked`), false);
  assert.match(await ev(`${compareCheckbox('TEST_I')}.closest('tr').textContent`), /不可写入/);
  await click('全选不同参数');
  assert.deepEqual(await checkedParameters(), ['TEST_I', 'TEST_OLD']);
  assert.equal(await ev(`(${button('模型参数导入')}).disabled`), true, 'out-of-range values require opt-in');
  assert.match(await ev(`(${button('模型参数导入')}).title`), /强制写入/);
  await ui.click(forceCheckbox);
  await click('模型参数核对');
  await until(compareTable);
  assert.equal(await ev(`${forceCheckbox}.checked`), false, 'a new comparison clears the override');
  await click('全选不同参数');
  await ui.click(forceCheckbox);
  assert.match(await ev(`${compareCheckbox('TEST_I')}.closest('tr').textContent`), /可强制写入/);
  assert.equal(await ev(`${compareCheckbox('TEST_ABSENT')}.disabled`), true);
  await click('模型参数导入');
  const preview = 'document.querySelector("dialog[open]").textContent';
  assert.match(await ev(preview), /尝试强制写入 2 项/);
  assert.match(await ev(preview), /TEST_I\s*· 强制写入 · 需重启/);
  assert.match(await ev(preview), /TEST_OLD\s*· 强制写入/);
  await ev('window.armed = true');
  await until(`(${button('确认写入飞控')}).disabled`);
  assert.deepEqual(await ev('window.writes'), ['TEST_P']);
  await ev('window.armed = false; window.rejectWrite = "TEST_OLD"');
  await enabled('确认写入飞控');
  await click('确认写入飞控');
  const results = 'document.querySelector(".px4-model-params-results")';
  await until(`${results}?.textContent.includes("写入结果待确认")`);
  assert.match(await ev(`${results}.textContent`), /TEST_I 已回读 · 需重启后生效/);
  assert.match(await ev(`${results}.textContent`), /TEST_OLD 写入结果待确认.*飞控返回 2/);
  const expectedWrites = ['TEST_P', 'TEST_I', 'TEST_OLD'];
  assert.deepEqual(await ev('window.writes'), expectedWrites);
  assert.equal(await ev('window.live.TEST_I'), Math.fround(0.07));
  assert.equal(await ev('window.live.TEST_OLD'), 2);

  await enabled('添加参数集');
  await click('添加参数集');
  await until('document.querySelector("dialog[open] select")');
  await ev(`{
    const source = document.querySelector('dialog[open] select');
    source.value = 'controller';
    source.dispatchEvent(new Event('change', { bubbles: true }));
    const input = document.querySelector('dialog[open] input[type=text]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '飞控实测');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }`);
  await enabled('读取当前飞控参数');
  await click('读取当前飞控参数');
  await until('document.querySelectorAll("dialog[open] .px4-model-params-review label").length === 4');
  assert.equal(await ev(`(${button('保存参数集')}).disabled`), true, 'live capture requires explicit selection');
  await ev(`{
    const input = document.querySelector('dialog[open] input[type=search]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'TEST_I');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }`);
  await until('document.querySelectorAll("dialog[open] .px4-model-params-review label").length === 1');
  await click('选中显示项');
  await until('document.querySelector("dialog[open]").textContent.includes("已选 1 项")');
  await click('全选');
  await until('document.querySelector("dialog[open]").textContent.includes("已选 4 项")');
  assert.equal(await ev(`(${button('全选')}).disabled`), true);
  await click('保存参数集');
  await until('window.saved.length === 4');
  assert.equal(await ev('window.saved[3].document.defaultId'), 'tune');
  assert.deepEqual(await ev('window.saved[3].document.profiles[2].parameters.map(parameter => parameter.name).sort()'), ['TEST_I', 'TEST_MATCH', 'TEST_OLD', 'TEST_P']);
  assert.deepEqual(await ev('window.writes'), expectedWrites);

  await enabled('模型参数核对');
  await click('模型参数核对');
  await until(compareTable);
  await ev('window.running = "aircraft/F450/F450.xml"');
  await until(`${selection('当前管理模型')} === "F450"`);
  await until(`${selection('候选参数集')} === window.saved[2].document.defaultId`);
  assert.equal(await ev(`Boolean(${compareTable})`), false, 'following a model clears the previous comparison');

  await select('当前管理模型', 'MorphQuad');
  await enabled('模型参数核对');
  assert.equal(await selected('当前管理模型'), 'MorphQuad', 'the dropdown permits manual inspection');
  await click('飞控参数');
  await click('参数管理');
  await until(`${selection('当前管理模型')} === "F450"`);
  await enabled('添加参数集');
  await click('添加参数集');
  await until('document.querySelector("dialog[open]")?.textContent.includes("F450")');
  await ev('window.running = "MorphQuad"');
  await until('document.querySelector(".px4-model-params-target").textContent.includes("运行模型 MorphQuad")');
  assert.equal(await selected('当前管理模型'), 'F450', 'an open dialog keeps its original model');
  await click('取消');
  await until(`${selection('当前管理模型')} === "MorphQuad"`);
  await until(`${selection('候选参数集')} === "tune"`);

  await ev('window.running = ""');
  await until(`${selection('当前管理模型')} === "F450"`);
  assert.deepEqual(await ev('window.writes'), expectedWrites);

  await ev('window.fillLayoutProfile()');
  await click('重新加载');
  await until('document.querySelector(".px4-model-params-profile option")?.textContent.includes("61 项")');
  await enabled('模型参数核对');
  await click('模型参数核对');
  await until(`${compareTable}?.tBodies[0].rows.length === 61`);
  await ev('document.fonts.ready.then(() => true)');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  const connectedDetails = 'document.querySelector(".px4-toolbox-head .px4-connection-details")';
  const connectionToggle = 'document.querySelector(".px4-toolbox-head .px4-connection-toggle")';
  const tableTop = await ev(`${compareTable}.getBoundingClientRect().top`);
  assert.equal(await ev(`${connectedDetails}.hidden`), true);
  await ui.click(connectionToggle);
  assert.equal(await ev(`${connectedDetails}.hidden`), false);
  assert.equal(await ev(`${compareTable}.getBoundingClientRect().top`), tableTop, 'connection details do not shift the comparison table');
  await ui.click(connectionToggle);
  assert.equal(await ev(`${connectedDetails}.hidden`), true);
  const visibleRowCount = () => ev(`(() => {
    const table = ${compareTable};
    const top = table.tHead.rows[0].cells[0].getBoundingClientRect().bottom;
    const bottom = table.parentElement.getBoundingClientRect().bottom;
    return Array.from(table.tBodies[0].rows).filter(row => {
      const bounds = row.getBoundingClientRect();
      return bounds.top >= top - 1 && bounds.bottom <= bottom + 1;
    }).length;
  })()`);
  assert.ok(await visibleRowCount() >= 16, 'the comparison fills the desktop window');
  const viewport = `${compareTable}.parentElement`;
  await ev(`${viewport}.scrollTop = 320`);
  assert.equal(await ev(`${viewport}.scrollTop`), 320);
  assert.ok(await ev(`Math.abs(${compareTable}.tHead.rows[0].cells[0].getBoundingClientRect().top - ${viewport}.getBoundingClientRect().top) <= 1`),
    'the header stays at the top while the rows scroll');
  await ev(`${viewport}.scrollTop = 0`);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 600, deviceScaleFactor: 1, mobile: false });
  await until('document.querySelector(".px4-model-params").clientWidth < 400');
  assert.ok(await visibleRowCount() >= 5, 'a narrow window still shows multiple rows');
  assert.ok(await ev(`(() => {
    const page = document.querySelector('.px4-model-params');
    return page.scrollWidth <= page.clientWidth + 1 && page.scrollHeight <= page.clientHeight + 1;
  })()`), 'the table scrolls without scrolling the whole page in the narrow layout');
  assert.deepEqual(ui.errors, []);
  console.log('PASS: PX4 toolbox candidates, comparison filters and selection, review without preselection, scoped read/update/write, force write and readback refusal, stale and armed refusal, and compact scrolling layout');
} finally {
  await ui.close();
}
