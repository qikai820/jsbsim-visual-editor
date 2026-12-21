// Chromium UI test with mocked desktop status; no board writes.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
const baseUrl = process.argv[2] || 'http://127.0.0.1:5179';
const profile = await mkdtemp(path.join(tmpdir(), 'jsbsim-import-ui-'));
const chrome = spawn('/usr/bin/google-chrome-stable', [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
let ws;
try {
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome startup timed out')), 15000);
    let output = '';
    chrome.stderr.on('data', data => {
      output += data;
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    chrome.once('exit', code => { clearTimeout(timer); reject(new Error(`Chrome exited ${code}`)); });
  });
  let page;
  for (let i = 0; i < 100 && !page; i++) {
    const targets = await fetch(`http://${new URL(endpoint).host}/json/list`).then(response => response.json());
    page = targets.find(target => target.type === 'page');
    if (!page) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(page, 'Chrome page target is available');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(resolve => ws.addEventListener('open', resolve, { once: true }));
  let sequence = 0;
  const pending = new Map();
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (pending.has(message.id)) {
      const { resolve, reject, timer } = pending.get(message.id);
      clearTimeout(timer); pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error))); else resolve(message.result);
    }
  });
  function send(method, params = {}) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  async function until(expression) {
    for (let i = 0; i < 100; i++) {
      const result = await evaluate(`Boolean(${expression})`);
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`UI timeout: ${expression}\nAlerts: ${JSON.stringify(await evaluate('window.__alerts'))}\nCalls: ${JSON.stringify(await evaluate('window.__calls.map(call => call.command)'))}\n${await evaluate('document.body.innerText')}`);
  }
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('jsbsim-language', 'zh-CN');
    window.__calls = []; window.__alerts = [];
    window.__status = {external:true, connected:true, running:true, state:'running',
      healthAgeMs:20, cpuCores:[36,12], fdmRunMs:0.4,
      fdmWindow:{averageMs:0.8,maxMs:6.5,samples:25,coreMs:0.123,ioMs:0.456,captureMs:0.012,periodMs:2},simulationDt:0.0025};
    window.__TAURI_INTERNALS__ = {
      metadata: {currentWindow:{label:'main'},currentWebview:{label:'main'}},
      transformCallback: () => 1,
      invoke: async (command,args) => {
        window.__calls.push({command,args});
        if (command === 'sim_status') {
          const seconds = performance.now() / 1000;
          window.__status.network = [{name:'eth0', rxBytes:Math.floor(32768 * seconds), txBytes:Math.floor(98304 * seconds)}];
          return window.__status;
        }
        return {};
      }
    };
  ` });
  await send('Page.navigate', {url:baseUrl});
  await until('document.querySelector(".sim-metric-fdm b")?.textContent === "800 µs"');
  const sweep = () => evaluate('Number.parseFloat(document.querySelector(".sim-metric-fdm [stroke-dasharray]").getAttribute("stroke-dasharray"))');
  assert.equal(await sweep(), .4, 'the stopwatch uses the reported mean / target period, not the integration step');
  assert.match(await evaluate('document.querySelector(".sim-runtime-metrics").title'), /FDM 800 µs/);
  await evaluate('document.querySelector(".sim-metric-fdm").click()');
  await until('document.querySelector(".history-plot")');
  assert.match(await evaluate('document.querySelector(".history-readings").innerText'), /6500 µs/);
  assert.equal(await evaluate('document.querySelector(".history-plot > text").textContent'), 'µs');
  assert.match(await evaluate('document.querySelector(".history-plot").getAttribute("aria-valuetext")'), /6500 µs/);
  assert.equal(await evaluate('document.querySelectorAll(".history-line").length'),2);
  const historyTicks = () => evaluate(`Array.from(document.querySelectorAll('.history-plot > g > text:first-of-type'), node => Number(node.textContent))`);
  const initialTicks = await historyTicks();
  assert.ok(initialTicks[0] > 0 && initialTicks[0] < 800 && initialTicks.at(-1) > 6500, 'the detail range fits both FDM traces in microseconds');
  async function assertTimeoutLine(chart, ticks, bottom, height, thresholdUs) {
    const line = await evaluate(`(() => {
      const line = document.querySelector('${chart} .fdm-timeout-line');
      return { y1: Number(line.getAttribute('y1')), y2: Number(line.getAttribute('y2')),
        label: document.querySelector('${chart} .fdm-timeout-label').textContent.trim() };
    })()`);
    assert.equal(line.label, `超时阈值 ${thresholdUs} µs`);
    assert.equal(line.y1, line.y2, 'the timeout line is horizontal');
    const expectedY = bottom - (thresholdUs - ticks[0]) * height / (ticks.at(-1) - ticks[0]);
    assert.ok(Math.abs(line.y1 - expectedY) < .2, 'the red line is positioned on the FDM axis at the reported period');
  }
  await assertTimeoutLine('.history-plot', initialTicks, 128, 103, 2000);
  await send('Emulation.setDeviceMetricsOverride',{width:1400,height:900,deviceScaleFactor:1,mobile:false});
  const screenshot = await send('Page.captureScreenshot',{format:'png'});
  await writeFile('/tmp/jsbsim-fdm-window.png',Buffer.from(screenshot.data,'base64'));

  await evaluate('document.querySelector(".history-overview").click()');
  await until('document.querySelector(".sim-performance-chart .fdm-peak")?.getAttribute("points")');
  assert.equal(await evaluate('document.querySelector(".sim-performance-chart > text:nth-of-type(2)").textContent'), 'FDM µs');
  const stats = await evaluate('Array.from(document.querySelectorAll(".sim-performance-stats b"), node => node.textContent)');
  assert.deepEqual(stats.slice(0, 7), ['800 µs', '6500 µs', '800 µs', '123 µs', '456 µs', '12 µs', '2000 µs']);
  const overviewTicks = axis => evaluate(`Array.from(document.querySelectorAll('.sim-performance-chart:first-of-type > g > text:nth-of-type(${axis})'), node => Number(node.textContent))`);
  const [cpuMin] = await overviewTicks(1);
  const [fdmMin] = await overviewTicks(2);
  assert.ok(cpuMin > 0 && cpuMin < 12 && fdmMin > 0 && fdmMin < 800, 'CPU and FDM fit independently in the overview');
  await evaluate('document.querySelector("button.fdm-peak").click()');
  const meanTicks = await overviewTicks(2);
  assert.ok(meanTicks[0] > 0 && meanTicks[0] < 800 && meanTicks.at(-1) > 2000 && meanTicks.at(-1) < 6500,
    'hiding the peak fits the FDM axis around the mean and timeout threshold');
  await assertTimeoutLine('.sim-performance-chart', meanTicks, 122, 96, 2000);
  await evaluate('window.__status.fdmWindow.periodMs=4');
  await until('document.querySelector(".sim-performance-chart .fdm-timeout-label")?.textContent.includes("4000 µs")');
  await assertTimeoutLine('.sim-performance-chart', await overviewTicks(2), 122, 96, 4000);
  await until('document.querySelector(".sim-network-line.network-eth0-tx")?.getAttribute("d")');
  const networkTicks = () => evaluate(`Array.from(document.querySelectorAll('.sim-network-chart > g > text'), node => Number(node.textContent))`);
  const bothRates = await networkTicks();
  assert.ok(bothRates[0] > 20 && bothRates[0] < 32 && bothRates.at(-1) > 96, 'the network axis fits both rates');
  await evaluate('document.querySelector("button.network-eth0-tx").click()');
  const receiveRate = await networkTicks();
  assert.ok(receiveRate[0] > 30 && receiveRate.at(-1) < 34, 'hiding TX fits the axis around RX');
  await evaluate('document.querySelector(".sim-performance-close").click()');
  await until('document.querySelector(".history-plot")');

  await evaluate('delete window.__status.fdmWindow; window.__status.fdmRunMs=1.25');
  await until('document.querySelector(".sim-metric-fdm b")?.textContent === "1250 µs"');
  assert.equal(await sweep(), .5, 'older reports use the simulation step in seconds');
  await until('document.querySelector(".history-readings")?.textContent.includes("周期采样")');
  assert.equal(await evaluate('document.querySelectorAll(".history-line").length'),1);
  assert.equal(await evaluate('document.querySelectorAll(".fdm-timeout-line").length'), 0, 'the integration step does not substitute for an unreported timeout');
  await evaluate('window.__status.fdmRunMs=3.5');
  await until('document.querySelector(".sim-metric-fdm b")?.textContent === "3500 µs"');
  assert.equal(await sweep(), 1, 'only the icon saturates when the period is exceeded');
  await evaluate('window.__status.state="stopped"; window.__status.fdmRunMs=0; window.__status.fdmWindow={averageMs:0,maxMs:0,samples:0}');
  await until('document.querySelector(".sim-metric-fdm b")?.textContent === "0 µs"');
  assert.equal(await sweep(), 0);
  async function selectMetric(label) {
    await evaluate(`[...document.querySelectorAll('.history-tabs button')].find(b => b.textContent === ${JSON.stringify(label)}).click()`);
  }
  const readings = 'document.querySelector(".history-readings").textContent';
  await selectMetric('内存');
  await until(`${readings}.includes("— %")`);
  await evaluate('window.__status.memory={total:100,used:37,free:63,percent:37}');
  await until(`${readings}.includes("37.0 %")`);
  assert.ok((await historyTicks())[0] > 36, 'the memory axis follows a constant level');
  await selectMetric('日志');
  await evaluate('window.__status.mcap={recordedBytes:4096,recording:false}');
  await until(`${readings}.includes("4.0 KiB")`);
  await evaluate('window.__status.healthAgeMs=5000');
  await until(`${readings}.includes("— KiB")`);
  await evaluate('window.__status.healthAgeMs=20; window.__status.mcap.recordedBytes=0');
  await until(`${readings}.includes("0.0 KiB")`);
  assert.ok(await evaluate('document.querySelector(".history-line").getAttribute("d").split("M").length >= 3'));
  console.log('PASS: FDM microsecond readings, axes and statistics, old-firmware fallback, stopped state, memory history, MCAP stale gap and zero after recovery. Desktop status mocked.');
} finally {
  ws?.close();
  const stopped = new Promise(resolve => chrome.once('exit', resolve));
  chrome.kill('SIGTERM');
  await stopped;
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
