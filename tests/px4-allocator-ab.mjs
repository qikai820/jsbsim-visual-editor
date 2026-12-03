import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const directory = await mkdtemp('/tmp/px4-allocator-ab-');
const clock = globalThis.performance;
let elapsed = 0;
const mock = {
  '@tauri-apps/api/core': 'export const invoke = (...args) => globalThis.abTest.invoke(...args);',
  '../px4/connection': `
    export function aborted(...signals) { if (signals.some(signal => signal?.aborted)) throw Error('aborted'); }
    export async function delay(ms, signal) { aborted(signal); globalThis.abTest.advance(ms); }
  `,
  '../px4/services': `
    export const readParameter = (...args) => globalThis.abTest.readParameter(...args);
    export const writeParameter = (...args) => globalThis.abTest.writeParameter(...args);
    export const readLogs = (...args) => globalThis.abTest.readLogs(...args);
    export const downloadLog = (...args) => globalThis.abTest.download(...args);
  `,
  '../px4/simulation': `
    export const readFlightControllerUid = async link => link.uid;
    export const rebootFlightController = options => globalThis.abTest.reboot(options);
  `,
  '../utils/tauriApi': `
    export const simGetStatus = async () => globalThis.abTest.simStatus();
    export const simInstanceSnapshot = async () => ({model:'MorphQuad', state:'running', age_ms: 0});
    export const simInstanceControl = options => globalThis.abTest.stopSimulator(options);
    export const simStart = options => globalThis.abTest.startSimulator(options);
  `,
};

try {
  await build({
    stdin: { contents: `export { startAllocatorAb } from './client/src/flight-test/allocatorAb';
      export { useFlightTestStore, startFlightTest, stopFlightTest } from './client/src/flight-test/session';`, resolveDir: process.cwd() },
    bundle: true, platform: 'node', format: 'cjs', outfile: directory + '/ab.cjs', logLevel: 'silent',
    plugins: [{ name: 'bench', setup(build) {
      build.onResolve({ filter: /.*/ }, args => Object.hasOwn(mock, args.path) ? { path: args.path, namespace: 'bench' } : null);
      build.onLoad({ filter: /.*/, namespace: 'bench' }, args => ({ contents: mock[args.path] }));
    } }],
  });
  const { startAllocatorAb, startFlightTest, stopFlightTest, useFlightTestStore } = createRequire(import.meta.url)(directory + '/ab.cjs');
  const host = '192.0.2.20', uid = 'abcd';
  Object.defineProperty(globalThis, 'performance', { value: { now: () => elapsed }, configurable: true });

  function fixture(failure) {
    const events = [], logs = [{ id: 7, time: 100, size: 1000 }];
    const params = { SYS_HITL: failure === 'physical outputs' ? 3 : 1, COM_RC_IN_MODE: 0, SDLOG_MODE: 0, CA_MQ_SIDE_EN: 0 };
    let scene = 'running', flush = 0, boot = 0, id = 0, state, statusPolls = 0, reserved = false;
    let link = connection();
    let disarmAt;
    elapsed = 0;

    function connection() {
      const listeners = new Set();
      let sampleTime = 1;
      return {
        expectedHost: host, uid, armed: false, alive: true, hilEnabled: true,
        get lastHeartbeat() { return Date.now(); },
        target: { system: 1, component: 1 }, transport: { sessionId: boot + 1 },
        ready: Promise.resolve(), signal: new AbortController().signal,
        subscribe(callback) { listeners.add(callback); return () => listeners.delete(callback); },
        async requestMessage(id) {
          if (scene !== 'running' && id !== 245) return;
          const payload = new Uint8Array(48), view = new DataView(payload.buffer);
          if (id === 245) payload[1] = 1;
          if (id === 31 || id === 32) view.setUint32(0, failure === 'stale pose' && boot ? 1 : sampleTime++, true);
          if (id === 31) view.setFloat32(4, 1, true);
          for (const callback of listeners) callback({ id, payload });
        },
      };
    }

    const context = () => ({ link, instance: 1, disabled: false, bidirectional: true, beforeRun: async () => {} });
    useFlightTestStore.setState({ context: context(), allocatorAb: null, snapshot: null, starting: false, stopping: false,
      rcSourceSwitching: false, error: '' });

    const actions = {
      advance(ms) {
        elapsed += ms;
        if (disarmAt !== undefined && elapsed >= disarmAt) {
          disarmAt = undefined;
          link.armed = false;
          events.push('ground-after-reconnect');
        }
      },
      async invoke(command, args) {
        if (command === 'px4_firmware_reserve_for_test') {
          if (args.reserved && failure === 'firmware busy') throw Error('upgrade busy');
          reserved = args.reserved;
          events.push(reserved ? 'reserve' : 'release');
        } else if (command === 'simulator_network_target_get') {
          return host;
        } else if (command === 'flight_test_start') {
          assert.equal(reserved, true);
          assert.equal(scene, 'running');
          assert.equal(args.options.onFinish, 'land');
          assert.equal(args.options.rcEmulation, true);
          assert.match(args.source, /<property value="4">test\/command\/broll90_takeoff_\d+\/kind<\/property>/);
          assert.doesNotMatch(args.source, /bprepare_manual_takeoff/);
          statusPolls = 0;
          state = { id: ++id, status: 'running', dryRun: false, elapsed: 0, realElapsed: 0, exitResult: '', logs: [],
            activeBlocks: [], rc: [], values: {}, binding: { hardwareUid: uid, instance: 1 }, archive: { state: 'saving', id: `report-${id}` } };
          events.push(`fly-${params.CA_MQ_SIDE_EN}`);
          return state;
        } else if (command === 'flight_test_status') {
          if (failure === 'cancel in flight' && state.status === 'running') {
            await stopFlightTest();
            return state;
          }
          if (state.status === 'running' && ++statusPolls === 2) {
            events.push(`land-${id}`);
            logs.push({ id: id + 7, time: 100 + id, size: 1000 });
            if (id === 1 && ['landing reconnected', 'landing wrong board', 'landing stays armed', 'failed takeoff', 'land not accepted'].includes(failure)) {
              state = { ...state, status: 'failed', exitResult: '退出未确认',
                outcome: { policy: 'land', exitState: 'unconfirmed', executionStatus: failure === 'failed takeoff' ? 'failed' : 'passed',
                  reason: failure === 'failed takeoff' ? '起飞失败' : '' },
                logs: failure === 'land not accepted' ? [] : [
                  { level: 'info', message: '已进入降落模式，继续保持输入链路，等待着陆与上锁确认' },
                ] };
            } else {
              state = { ...state, status: 'passed', outcome: { policy: 'land', exitState: 'confirmed' } };
            }
          } else if (['passed', 'failed'].includes(state.status) && state.archive.state === 'saving') {
            events.push(`report-${id}`);
            state = { ...state, archive: { ...state.archive, state: failure === 'report' ? 'failed' : 'ready' } };
            if (id === 1 && ['landing reconnected', 'landing wrong board', 'landing stays armed', 'failed takeoff'].includes(failure)) {
              link = connection();
              link.armed = true;
              if (failure === 'landing wrong board') link.uid = 'dcba';
              if (['landing reconnected', 'failed takeoff'].includes(failure)) disarmAt = elapsed + 55000;
              useFlightTestStore.setState({ context: context() });
            }
          }
          return state;
        } else if (command === 'flight_test_stop') {
          assert.equal(args.id, id);
          events.push(`stop-${id}`);
          state = { ...state, status: 'stopped' };
          return state;
        } else throw Error(`unexpected IPC ${command}`);
      },
      simStatus() {
        if (scene === 'stopped' && flush > 0 && --flush === 0) events.push(`mcap-${id}`);
        return { connected: true, external: true, healthAgeMs: 0, state: scene, model: 'MorphQuad',
          mcap: { recording: scene === 'running', stopping: flush > 0, writing: flush > 0, writeFailed: false } };
      },
      async stopSimulator({ action }) { assert.equal(action, 'stop'); scene = 'stopped'; flush = 2; },
      async startSimulator({ model }) { assert.equal(model, 'MorphQuad'); scene = 'running'; events.push('restart-model'); },
      async readParameter(link, name) { return { name, value: params[name] }; },
      async writeParameter(link, param, value, signal, update, beforeSend) {
        beforeSend();
        events.push(`side-${value}`);
        params[param.name] = value;
      },
      async readLogs() { return logs; },
      async download(link, log, signal, update, managed) {
        assert.equal(scene, 'stopped');
        assert.equal(flush, 0);
        assert.equal(link.armed, false);
        assert.equal(typeof managed.onBegin, 'function');
        update(log.size);
        if (failure === 'download') throw Error('download failed');
        events.push(`ulog-${id}`);
        if (failure === 'armed after download') link.armed = true;
        return { size: log.size, path: `/logs/${log.id}.ulg`, truncated: failure === 'truncated log',
          parameters: { CA_MQ_SIDE_EN: params.CA_MQ_SIDE_EN } };
      },
      async reboot({ requireBootReset }) {
        assert.equal(reserved, true);
        assert.equal(requireBootReset, true);
        assert.equal(scene, 'stopped');
        await assert.rejects(startFlightTest(true), /已有仿真测试/);
        events.push(`reboot-${id}`);
        if (failure === 'reboot timeout') throw Error('reboot timed out');
        if (failure === 'cancel while rebooting') await stopFlightTest();
        boot++;
        link = connection();
        useFlightTestStore.setState({ context: context() });
      },
    };
    globalThis.abTest = actions;
    const owner = {
      getLink: () => link,
      getShell: () => ({ saveParameters: async () => events.push('save-parameters'), close: async () => {} }),
      logSaved: () => {},
    };
    return { events, params, run: () => startAllocatorAb(10, owner) };
  }

  const success = fixture();
  await success.run();
  assert.deepEqual(success.events, ['reserve', 'fly-0', 'land-1', 'report-1', 'mcap-1', 'ulog-1', 'reboot-1',
    'restart-model', 'side-1', 'fly-1', 'land-2', 'report-2', 'mcap-2', 'ulog-2', 'side-0', 'save-parameters', 'reboot-2', 'release']);
  assert.equal(success.params.CA_MQ_SIDE_EN, 0);
  assert.deepEqual(useFlightTestStore.getState().allocatorAb.rounds.map(round => [round.side, round.logId]), [[0, 8], [1, 9]]);

  const reconnected = fixture('landing reconnected');
  await reconnected.run();
  assert.deepEqual(reconnected.events.slice(2, 7), ['land-1', 'report-1', 'ground-after-reconnect', 'mcap-1', 'ulog-1']);
  assert.equal(reconnected.events.filter(event => event.startsWith('reboot-')).length, 2);
  assert.equal(useFlightTestStore.getState().allocatorAb.rounds[0].lockConfirmedAfterWait, true);

  for (const [condition, expected] of [
    ['firmware busy', /upgrade busy/], ['physical outputs', /SYS_HITL=1/], ['report', /报告未保存/],
    ['download', /download failed/], ['truncated log', /不完整/], ['armed after download', /上锁确认/],
    ['reboot timeout', /reboot timed out/], ['stale pose', /姿态或本地位置遥测恢复超时/],
    ['landing stays armed', /着陆上锁确认超时/], ['landing wrong board', /飞控身份已变化/],
    ['land not accepted', /退出未确认/],
  ]) {
    const f = fixture(condition);
    await assert.rejects(f.run(), expected);
    assert.equal(f.events.includes('fly-1'), false, condition);
    assert.equal(f.events.filter(event => event.startsWith('reboot-')).length, ['reboot timeout','stale pose'].includes(condition) ? 1 : 0, condition);
    assert.equal(useFlightTestStore.getState().allocatorAb.active, false, condition);
  }

  const failedButLanded = fixture('failed takeoff');
  await assert.rejects(failedButLanded.run(), /起飞失败。已确认同一飞控着陆上锁/);
  assert.deepEqual(failedButLanded.events, ['reserve', 'fly-0', 'land-1', 'report-1', 'ground-after-reconnect', 'release']);

  const cancelled = fixture('cancel while rebooting');
  await cancelled.run();
  assert.deepEqual(cancelled.events.slice(-2), ['reboot-1', 'release']);
  const stopped = fixture('cancel in flight');
  await stopped.run();
  assert.deepEqual(stopped.events, ['reserve','fly-0','stop-1','release']);
  console.log('Allocator A/B archive, reboot and telemetry gates passed');
} finally {
  delete globalThis.abTest;
  Object.defineProperty(globalThis, 'performance', { value: clock, configurable: true });
  await rm(directory, { recursive: true, force: true });
}
