import { invoke } from '@tauri-apps/api/core';
import { requestPx4VoiceParameter } from '../px4/voiceParameters';
import { BUILTIN_SCENES, readScenePreferences } from '../sim/sceneLibrary';
import { simInstanceSnapshot } from '../utils/tauriApi';
import { checkHilScope, type HilScope } from './hilScope';
import { requestToolboxConnection } from './toolboxConnection';
import { requestSceneSync } from './mcpSceneLibrary';
import { startMcpFlightTest, useFlightTestStore } from './session';
import { compileTest } from './xml';
import type { TestBlock, TestDocument } from './model';

export const phaseTwoTools = new Set([
  'upper_param_get', 'upper_param_snapshot', 'upper_param_set', 'upper_param_apply', 'upper_hil_start', 'upper_hil_reboot',
  'upper_scene_list', 'upper_scene_sync', 'upper_signal_read', 'upper_signal_sample',
]);

type Args = Record<string, unknown>;
type Change = { name: string; expected: number; value: number };
type LinkCache = { values: Record<string, number>; valueAgesMs: Record<string, number>; sessionId: number;
  fresh: boolean; hil: boolean; armed: boolean; hardwareUid: string | null };

function scope(args: Args): HilScope {
  if (typeof args.instanceId !== 'string' || typeof args.simulator !== 'string' ||
      typeof args.hardwareUid !== 'string' || typeof args.sessionId !== 'number') throw Error('缺少 HIL 目标');
  return { instanceId: args.instanceId, simulator: args.simulator, hardwareUid: args.hardwareUid, sessionId: args.sessionId };
}

async function guardHil(expected: HilScope) {
  const deadline = performance.now() + 1800;
  for (;;) {
    const { context } = useFlightTestStore.getState();
    if (!context?.bidirectional) throw Error('PX4 工具箱尚未建立双向会话');
    checkHilScope(expected, context.instance, context.link);
    if (!context.disabled) break;
    if (performance.now() >= deadline) throw Error('UPPER_BUSY: PX4 工具箱正在执行另一项操作');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const live = await invoke<LinkCache>('upper_connection_snapshot');
  if (!live.fresh || !live.hil || live.armed || live.values['test/fc/landed'] !== 1 ||
      live.hardwareUid !== expected.hardwareUid || live.sessionId !== expected.sessionId) {
    throw Error('HIL_NOT_READY: 需要当前会话回读落地、上锁和硬件身份');
  }
}

const parameterName = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Z0-9_]{1,16}$/.test(value);
const isChange = (value: unknown): value is Change => {
  if (!value || typeof value !== 'object') return false;
  const change = value as Change;
  return parameterName(change.name) && Number.isFinite(change.expected) && Number.isFinite(change.value);
};

function numeric(value: unknown, fallback: number, min: number, max: number) {
  const result = value === undefined ? fallback : value;
  if (typeof result !== 'number' || !Number.isFinite(result) || result < min || result > max) throw Error('输入数值超出范围');
  return result;
}

function hoverScript(aircraft: string, altitude: number, hover: number) {
  const step = (id: string, type: TestBlock['type'], p: TestBlock['p']): TestBlock => ({ id: `b${id}`, type, p });
  const wait = (id: string, field: string, value: number, timeout: number) =>
    step(id, 'wait_state', { field, op: 'eq', value, timeout });
  const document: TestDocument = {
    version: 1, name: `${aircraft} HIL takeoff hover land`, aircraft, initialize: 'current-instance',
    duration: 180, rateHz: 50, throttle: 0, clock: 'realtime', onFinish: 'land', onAbort: 'land',
    requirements: { 'ground-hover-cycle': 1 },
    blocks: [
      wait('ground', 'landed', 1, 6), wait('locked', 'armed', 0, 6),
      step('posctl', 'mode', { mode: 'POSCTL', timeout: 12 }),
      step('arm', 'arm', { timeout: 8 }), step('spool', 'wait', { duration: 2 }),
      step('takeoff', 'takeoff', { altitude, timeout: 30 }),
      wait('airborne', 'landed', 0, 8), wait('hold', 'mode', 4, 20),
      step('center', 'throttle', { value: 50 }),
      step('hover', 'observe', { field: 'relative-alt-m', min: altitude - 0.55, max: altitude + 0.55, duration: hover, reference: 'absolute' }),
      step('land', 'land', { timeout: 35 }), wait('landing', 'landed', 1, 8),
      step('disarm', 'disarm', { timeout: 8 }), wait('secured', 'armed', 0, 8),
    ],
  };
  return compileTest(document);
}

async function signals(args: Args, sample: boolean) {
  const instanceId = args.instanceId as string;
  const requested = args.signals;
  if (!Array.isArray(requested) || requested.length < 1 || requested.length > 24 ||
      new Set(requested).size !== requested.length || !requested.every(name => typeof name === 'string' && /^(sim\.|px4\.)[^\s]{1,155}$/.test(name))) {
    throw Error('需要 1～24 个唯一信号名，使用 sim. 或 px4. 前缀');
  }
  const names: string[] = requested;
  const needsPx4 = names.some(name => name.startsWith('px4.'));
  async function read() {
    const [host, frame, px4] = await Promise.all([
      invoke<{ simulator: string; connected: boolean }>('upper_simulator_status'),
      simInstanceSnapshot(instanceId),
      needsPx4 ? invoke<LinkCache>('upper_connection_snapshot') : undefined,
    ]);
    if (!host.connected || host.simulator !== args.simulator) throw Error('SIMULATOR_CHANGED: 仿真机目标已变化');
    const link = useFlightTestStore.getState().context;
    const bound = px4?.fresh && link?.instance === Number(instanceId) && link.link?.expectedHost === host.simulator &&
      link.link?.transport.sessionId === px4.sessionId;
    const src = frame as (typeof frame & Record<string, unknown>);
    return Object.fromEntries(names.map(name => {
      const key = name.slice(4);
      const isPx4 = name.startsWith('px4.');
      const value = isPx4 ? (bound ? px4.values[key] : undefined) :
        (frame && (frame.age_ms ?? Infinity) < 2000 ? src[key] ?? frame.properties?.[key] : undefined);
      const ageMs = isPx4 ? px4?.valueAgesMs?.[key] ?? null : frame?.age_ms ?? null;
      return [name, { value: typeof value === 'number' && Number.isFinite(value) ? value : null, ageMs }];
    }));
  }
  if (!sample) return { instanceId, signals: await read() };
  const seconds = numeric(args.durationSec, 0, 1, 30);
  const rate = numeric(args.rateHz, 0, 1, 10);
  const result = new Map(names.map(name => [name, { samples: 0, missing: 0, mean: 0, m2: 0, min: Infinity, max: -Infinity }]));
  const started = performance.now();
  let polls = 0;
  while (performance.now() - started < seconds * 1000) {
    const values = await read();
    polls++;
    for (const [name, reading] of Object.entries(values)) {
      const stat = result.get(name)!;
      if (reading.value === null) { stat.missing++; continue; }
      const value = reading.value;
      const delta = value - stat.mean;
      stat.mean += delta / ++stat.samples;
      stat.m2 += delta * (value - stat.mean);
      stat.min = Math.min(stat.min, value);
      stat.max = Math.max(stat.max, value);
    }
    const delay = started + polls * 1000 / rate - performance.now();
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
  }
  return { instanceId, requestedRateHz: rate, polls, durationSec: (performance.now() - started) / 1000,
    statistics: Object.fromEntries(Array.from(result, ([name, s]) => [name, {
      samples: s.samples, missing: s.missing, mean: s.samples ? s.mean : null,
      min: s.samples ? s.min : null, max: s.samples ? s.max : null,
      std: s.samples ? Math.sqrt(Math.max(0, s.m2 / s.samples)) : null,
    }])) };
}

export async function runMcpPhaseTwo(name: string, args: Args, openScene?: (instance: string) => void) {
  if (name === 'upper_scene_list') {
    return { scenes: [...BUILTIN_SCENES, ...readScenePreferences().entries].map(({ id, name, spawns }) => ({ id, name, spawns })) };
  }
  if (name === 'upper_signal_read' || name === 'upper_signal_sample') return signals(args, name === 'upper_signal_sample');

  const expected = scope(args);
  await guardHil(expected);
  if (name === 'upper_scene_sync') {
    if (!openScene || typeof args.sceneId !== 'string' || (args.spawnIndex !== undefined &&
        (typeof args.spawnIndex !== 'number' || !Number.isInteger(args.spawnIndex) || args.spawnIndex < 0))) throw Error('场景或出生点无效');
    openScene(expected.instanceId);
    return requestSceneSync(args.sceneId, args.spawnIndex as number | undefined, expected.instanceId, () => guardHil(expected));
  }
  if (name === 'upper_hil_reboot') {
    return requestToolboxConnection({ ...expected, action: 'reboot-px4' });
  }
  if (name === 'upper_hil_start') {
    if (typeof args.dryRun !== 'boolean') throw Error('需要明确 dryRun');
    const frame = await simInstanceSnapshot(expected.instanceId);
    if (!frame?.model || frame.state !== 'running' || (frame.age_ms ?? Infinity) >= 2000) throw Error('HIL 模型未确认运行');
    if (!Number.isFinite(frame.roll_deg) || !Number.isFinite(frame.pitch_deg) || !Number.isFinite(frame.groundspeed_mps) ||
        Math.abs(frame.roll_deg!) > 15 || Math.abs(frame.pitch_deg!) > 15 || frame.groundspeed_mps! > 0.5) {
      throw Error('HIL_GROUND_UNSTABLE: 仿真机地面姿态或速度超出静止起飞条件');
    }
    const source = hoverScript(frame.model, numeric(args.altitudeM, 2, 1.5, 5), numeric(args.hoverSec, 8, 3, 30));
    return startMcpFlightTest(source, args.dryRun, expected);
  }
  const read = (name: string) => requestPx4VoiceParameter({ kind: 'read', name, instance: expected.instanceId, expectedHil: expected });
  if (name === 'upper_param_get') {
    if (!parameterName(args.name)) throw Error('无效的参数名');
    return read(args.name);
  }
  if (name === 'upper_param_snapshot') {
    const names = args.names;
    if (!Array.isArray(names) || names.length < 1 || names.length > 24 || new Set(names).size !== names.length ||
        !names.every(parameterName)) throw Error('需要 1～24 个唯一参数名');
    const values = [];
    for (const key of names) values.push(await read(key));
    return { ...expected, capturedAt: new Date().toISOString(), parameters: values };
  }
  const changes = name === 'upper_param_set' ? [args] : args.changes;
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > 12 || !changes.every(isChange) ||
      new Set(changes.map(item => item.name)).size !== changes.length || changes.some(item => item.name === 'COM_RC_IN_MODE' && ![2, 3].includes(item.value))) {
    throw Error('无效或重复的参数变更。实体或工具箱来源使用 upper_select_rc_source');
  }
  const completed = [];
  for (const change of changes) {
    try {
      await guardHil(expected);
      const prepared = await requestPx4VoiceParameter({ kind: 'prepare', name: change.name, value: change.value,
        instance: expected.instanceId, expectedHil: expected });
      if (prepared.value !== change.expected) throw Error('PARAM_CHANGED: 与预期旧值不一致');
      const actual = prepared.kind === 'preview' ? await requestPx4VoiceParameter({
        kind: 'commit', previewId: prepared.previewId, instance: expected.instanceId, expectedHil: expected,
      }) : prepared;
      completed.push({ name: change.name, before: prepared.value, actual: actual.value, changed: actual.kind === 'written' });
    } catch (error) {
      if (name === 'upper_param_set') throw error;
      return { complete: false, changes: completed, failed: change.name, error: String(error) };
    }
  }
  return { complete: true, changes: completed };
}
