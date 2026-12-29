import { invoke } from '@tauri-apps/api/core';
import { openTestToolbox, sessionIsActive, useFlightTestStore } from './session';
import { requestToolboxConnection, toolboxConnectionAvailable } from './toolboxConnection';
import { simInstanceSnapshot, simListInstances, simListModels, type SimInstanceSummary } from '../utils/tauriApi';
import {
  FLEET_INSTANCE_IDS, fleetNetwork, normalizeFleetInitialOverrides, usbConflict,
  type FleetInitialOverrides, type FleetNetworkOverrides,
} from '../utils/fleetModelGroups';
import { INSTANCE_FRESH_MS } from '../utils/fleetInstanceStatus';
import type { EditorInstanceAction, EditorSimInstance } from '../sim/useEditorInstanceControl';

type Simulator = { simulator: string | null; connected: boolean; external: boolean; selection: string };
type Controller = {
  status_stale?: boolean; bound?: boolean; heartbeat_alive?: boolean; base_mode?: number;
  armed?: boolean; device_path?: string;
};
type Connection = {
  fresh: boolean; connected: boolean; forwarded: boolean; sessionId: number; hil: boolean;
  armed: boolean; peer: string | null; values: Record<string, number>; hardwareUid: string | null;
  target: { system: number; component: number } | null;
};
type Args = Record<string, unknown>;
type Config = {
  instanceId: string; model: string | null; initial: FleetInitialOverrides[string] | null;
  network: FleetNetworkOverrides[string] | null;
};
type Host = {
  workspace?: string; selected?: string; slots: Record<string, string>;
  initial: FleetInitialOverrides; network: FleetNetworkOverrides;
  select?: (id: string) => void;
  assign?: (id: string, model: string) => void;
  updateInitial: (update: (current: FleetInitialOverrides) => FleetInitialOverrides) => void;
  updateNetwork: (update: (current: FleetNetworkOverrides) => FleetNetworkOverrides) => void;
  run: (instance: EditorSimInstance, action: EditorInstanceAction) => Promise<boolean>;
  busy: boolean; dirty: boolean;
};

const simulatorStatus = () => invoke<Simulator>('upper_simulator_status');
const connectionStatus = () => invoke<Connection>('upper_connection_snapshot');
function summarize(snapshot: SimInstanceSummary | null) {
  if (!snapshot) return null;
  const { properties: _properties, ...summary } = snapshot;
  return summary;
}

const sleep = () => new Promise<void>(resolve => setTimeout(resolve, 100));
const validInstance = (id: unknown): id is string =>
  typeof id === 'string' && FLEET_INSTANCE_IDS.includes(id);

function toolboxStatus() {
  const state = useFlightTestStore.getState();
  const context = state.context;
  return {
    instanceId: context ? String(context.instance).padStart(2, '0') : null,
    attached: state.toolboxTransportEnabled,
    busy: !!(context?.disabled || state.rcSourceSwitching || sessionIsActive(state)),
    sessionId: context?.link?.transport.sessionId ?? null,
    simulator: context?.link?.expectedHost ?? null,
  };
}

async function waitFor<T>(deadline: number, check: () => Promise<T | undefined>, message: string) {
  do {
    const result = await check();
    if (result !== undefined) return result;
    if (performance.now() >= deadline) break;
    await sleep();
  } while (true);
  throw Error(message);
}

function config(host: Host, id: string): Config {
  return { instanceId: id, model: host.slots[id] || null, initial: host.initial[id] ?? null, network: host.network[id] ?? null };
}

function record(value: unknown): value is Args {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const keys = ['input', 'sensor', 'gps'] as const;
function parseNetwork(value: unknown) {
  if (!record(value) || Object.keys(value).some(key => !keys.includes(key as typeof keys[number]))) {
    throw Error('network 仅接受 input、sensor 和 gps 端口配置');
  }
  const endpoint = (key: typeof keys[number]) => {
    const item = value[key];
    if (item == null && (item === null || !(key in value))) return null;
    if (!record(item) || Object.keys(item).length !== 2 || typeof item.ip !== 'string' ||
        !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(item.ip) ||
        item.ip.split('.').some(part => +part > 255) ||
        typeof item.port !== 'number' || !Number.isInteger(item.port) || item.port < 1 || item.port > 65535) {
      throw Error(`无效的 ${key} IPv4 或端口`);
    }
    return { ip: item.ip, port: String(item.port) };
  };
  return { input: endpoint('input'), sensor: endpoint('sensor'), gps: endpoint('gps') };
}

export function phaseOneHandler(getHost: () => Host) {
  const getConfig = (id: string) => config(getHost(), id);
  const assertIdle = () => {
    if (toolboxStatus().busy || getHost().busy) throw Error('UPPER_BUSY: 上位机正在执行另一项操作');
  };
  const assertTarget = (status: Simulator, address: unknown) => {
    if (!status.connected || status.simulator !== address) throw Error('SIMULATOR_CHANGED: 仿真机未连接或地址已变化');
  };
  const assess = async (id: string) => {
    const [simulator, snapshot, simulation, cached] = await Promise.all([
      simulatorStatus(), simInstanceSnapshot(id),
      invoke<{ flightControllers?: Record<string, Controller> }>('sim_status', { instanceId: id }),
      connectionStatus(),
    ]);
    const toolbox = toolboxStatus();
    const controller = simulation.flightControllers?.[id] ?? null;
    const fresh = simulator.connected && snapshot?.instance_id === id && (snapshot.age_ms ?? Infinity) < INSTANCE_FRESH_MS;
    const connection = toolbox.instanceId === id && toolbox.simulator === simulator.simulator &&
      toolbox.sessionId === cached.sessionId ? cached : null;
    const px4Ready = simulator.connected && !!(connection?.fresh && connection.forwarded);
    const controllerReady = controller?.status_stale === false && controller.bound === true && controller.heartbeat_alive === true;
    const hilGround = px4Ready && controllerReady && controller.armed === false && !!((controller.base_mode ?? 0) & 32) &&
      connection?.hil === true && !!connection.hardwareUid && connection.armed === false && connection.values['test/fc/landed'] === 1;
    return { simulator, toolbox, snapshot: summarize(snapshot), fresh, controller, connection, px4Ready, hilGround, config: getConfig(id) };
  };

  return async (name: string, args: Args) => {
    if (name === 'upper_app_status') {
      return { running: true, frontendReady: true, workspace: getHost().workspace, selectedInstance: getHost().selected,
        toolbox: toolboxStatus(), simulator: await simulatorStatus() };
    }
    if (name === 'upper_list_instances') {
      const [simulator, snapshots, simulation] = await Promise.all([
        simulatorStatus(), simListInstances(), invoke<{ flightControllers?: Record<string, Controller> }>('sim_status'),
      ]);
      const host = getHost();
      const instances = FLEET_INSTANCE_IDS.filter(id => id in host.slots || snapshots.some(frame => frame.instance_id === id)
        || !!simulation.flightControllers?.[id]).map(id => {
        const snapshot = snapshots.find(frame => frame.instance_id === id) ?? null;
        return { ...config(host, id), snapshot: summarize(snapshot), fresh: simulator.connected && (snapshot?.age_ms ?? Infinity) < INSTANCE_FRESH_MS,
          controller: simulation.flightControllers?.[id] ?? null };
      });
      return { simulator, selectedInstance: host.selected, toolbox: toolboxStatus(), instances };
    }
    const id = args.instanceId ?? (name === 'upper_diagnose' ? getHost().selected ?? '01' : undefined);
    if (!validInstance(id)) throw Error('实例编号必须为 01～32');
    if (name === 'upper_get_instance_config') return getConfig(id);
    if (name === 'upper_instance_status') return assess(id);
    if (name === 'upper_diagnose') {
      const status = await assess(id);
      const checks = [
        { code: 'SELECTED_SIMULATOR', ok: status.simulator.connected, tool: 'upper_connect_simulator' },
        { code: 'INSTANCE_TELEMETRY', ok: status.fresh, tool: 'upper_list_instances' },
        { code: 'PX4_DUPLEX', ok: status.px4Ready, tool: 'upper_connect_px4' },
        { code: 'HIL_GROUND_DISARMED', ok: status.hilGround, tool: 'upper_instance_status' },
      ];
      return { ...status, checks };
    }
    if (name === 'upper_wait_ready') {
      const condition = args.condition;
      if (typeof condition !== 'string' || !['simulator', 'px4', 'hil_ground', 'running', 'stopped'].includes(condition)) {
        throw Error('无效的等待条件');
      }
      return waitFor(performance.now() + Number(args.timeoutMs ?? 10_000), async () => {
        const status = await assess(id);
        if (status.simulator.simulator !== args.simulator) throw Error('SIMULATOR_CHANGED: 仿真机地址已变化');
        const ready = condition === 'simulator' ? status.simulator.connected :
          condition === 'px4' ? status.px4Ready : condition === 'hil_ground' ? status.hilGround :
          status.fresh && status.snapshot?.state === condition;
        if (ready) return { condition, ...status };
      }, 'WAIT_TIMEOUT: 条件尚未满足，请查询实例状态');
    }

    assertIdle();
    if (name === 'upper_select_instance') {
      const host = getHost();
      if (!(id in host.slots) || !host.select) throw Error('实例未配置在当前上位机编组');
      if (host.dirty && host.selected !== id) throw Error('UNSAVED_CONFIG: 当前工作区有未保存修改');
      host.select(id);
      return waitFor(performance.now() + 2000, async () => getHost().selected === id
        ? { instanceId: id, workspace: getHost().workspace } : undefined, '上位机未确认选中实例');
    }

    const target = await simulatorStatus();
    if (name !== 'upper_disconnect_px4') assertTarget(target, args.simulator);
    if (name === 'upper_connect_px4' || name === 'upper_disconnect_px4') {
      if ('startRouter' in args && typeof args.startRouter !== 'boolean') throw Error('startRouter 必须为布尔值');
      const connect = name === 'upper_connect_px4';
      if (connect && !toolboxConnectionAvailable()) {
        openTestToolbox(false, false);
        await waitFor(performance.now() + 8000, async () => toolboxConnectionAvailable() || undefined,
          'PX4_TOOLBOX_UNAVAILABLE: 工具箱未就绪');
      }
      const result = await requestToolboxConnection({
        action: connect ? 'connect-px4' : 'disconnect-px4', simulator: String(args.simulator), instanceId: id,
        sessionId: args.sessionId as number | undefined, timeoutMs: args.timeoutMs as number | undefined,
        startRouter: args.startRouter === true,
      });
      const connection = connect
        ? await waitFor(performance.now() + 2500, async () => {
          const latest = await connectionStatus();
          if (latest.fresh && latest.forwarded && latest.sessionId === result.sessionId) return latest;
        }, 'PX4_CONNECTION_UNVERIFIED: 未确认双向会话')
        : await connectionStatus();
      return { ...result, connection };
    }

    const status = await assess(id);
    assertIdle();
    assertTarget(status.simulator, args.simulator);
    const before = status.config;
    if (!status.fresh || !status.snapshot) throw Error('INSTANCE_TELEMETRY_STALE: 实例状态未知或过期');
    if (name === 'upper_set_instance_config' || name === 'upper_bind_controller') {
      if (status.snapshot.state !== 'stopped') throw Error('INSTANCE_RUNNING: 修改配置前需确认实例已停止');
      if (getHost().dirty) throw Error('UNSAVED_CONFIG: 当前工作区有未保存修改');
      if (status.controller?.armed === true) throw Error('PX4_ARMED: 禁止修改实例配置');
      let model = before.model ?? status.snapshot.model ?? null;
      let initial = before.initial;
      let network = before.network;
      if (name === 'upper_set_instance_config') {
        if (!['model', 'initial', 'network'].some(key => key in args)) throw Error('需要至少一项配置');
        if ('model' in args && args.model !== model) {
          const listed = await simListModels();
          if (typeof args.model !== 'string' || !listed.some((item: { name: string }) => item.name === args.model)) {
            throw Error('MODEL_UNKNOWN: 仿真机上未找到指定模型');
          }
          model = args.model;
          initial = null;
          network = null;
        }
        if ('initial' in args) {
          if (args.initial !== null && (!record(args.initial) || Object.keys(args.initial).length !== 6)) {
            throw Error('需要完整的初始位置及姿态');
          }
          initial = args.initial === null ? null : normalizeFleetInitialOverrides({ [id]: args.initial })[id];
          if (initial === undefined) throw Error('无效的初始位置及姿态');
        }
        if ('network' in args) {
          const usbPort = network?.usbPort;
          network = args.network === null ? null : parseNetwork(args.network);
          if (usbPort !== undefined) network = { input: null, sensor: null, gps: null, ...network, usbPort };
        }
      } else {
        const kind = args.kind;
        const { usbPort: _usbPort, ...previous } = network ?? { input: null, sensor: null, gps: null };
        if (kind === 'usb') {
          const path = args.port;
          const index = typeof path === 'string' ? /^\/dev\/ttyACM([0-9]|[12][0-9]|3[01])$/.exec(path)?.[1] : undefined;
          if (index === undefined) throw Error('提供设备列表中的 /dev/ttyACM 端口');
          const ports = await invoke<Array<{ simulator: string; path: string }>>('px4_firmware_ports');
          if (!ports.some(port => port.simulator === args.simulator && port.path === path)) throw Error('USB_TARGET_CHANGED: USB 设备未找到');
          const conflict = usbConflict(getHost().network, id, Number(index));
          if (conflict) throw Error(conflict);
          const live = await invoke<{ state?: string; flightControllers?: Record<string, Controller> }>('sim_status');
          for (const [otherId, controller] of Object.entries(live.flightControllers ?? {})) {
            if (otherId === id || controller.device_path !== path) continue;
            const other = await simInstanceSnapshot(otherId);
            const stopped = otherId === '01' ? live.state === 'stopped' :
              other?.state === 'stopped' && (other.age_ms ?? Infinity) < INSTANCE_FRESH_MS;
            if (!stopped || controller.status_stale !== false || controller.armed !== false) {
              throw Error(`USB_IN_USE: ${path} 仍由实例 ${otherId} 使用`);
            }
          }
          network = { ...previous, usbPort: Number(index) };
        } else if (kind === 'network' || kind === 'default') {
          if ('port' in args) throw Error('port 仅用于 USB 绑定');
          if (kind === 'network' && !previous.input && !previous.sensor && !previous.gps) {
            throw Error('NETWORK_CONFIG_MISSING: 请先设置 UDP HIL 端口');
          }
          network = kind === 'default' ? null : previous;
        } else throw Error('无效的飞控绑定类型');
      }

      const latest = await assess(id);
      assertIdle();
      assertTarget(latest.simulator, args.simulator);
      if (!latest.fresh || latest.snapshot?.state !== 'stopped' || latest.controller?.armed === true ||
          getHost().dirty || JSON.stringify(latest.config) !== JSON.stringify(before)) {
        throw Error('INSTANCE_CHANGED: 实例状态或配置已变化');
      }
      const host = getHost();
      if (!model || !host.assign) throw Error('当前实例没有可配置的模型');
      if (model !== before.model) host.assign(id, model);
      host.updateInitial(current => {
        const next = { ...current };
        if (initial) next[id] = initial;
        else delete next[id];
        return next;
      });
      host.updateNetwork(current => {
        const next = { ...current };
        if (network) next[id] = network;
        else delete next[id];
        return next;
      });
      const expected = { instanceId: id, model, initial, network };
      return waitFor(performance.now() + 2000, async () => {
        const committed = getConfig(id);
        if (JSON.stringify(committed) === JSON.stringify(expected)) return { ...committed, appliedOnNextStart: true };
      }, '上位机未确认配置变更');
    }

    const action = name === 'upper_instance_start' ? 'start' : name === 'upper_instance_stop' ? 'stop' :
      name === 'upper_instance_restart' ? 'restart' : null;
    if (!action) throw Error('未知实例操作');
    if (!status.hilGround || !status.connection?.hardwareUid || status.connection.sessionId !== args.sessionId) {
      throw Error('HIL_NOT_READY: 需要该实例同一会话的新鲜双向、落地和上锁状态');
    }
    const model = before.model ?? status.snapshot.model;
    if (!model || (status.snapshot.state !== 'stopped' && status.snapshot.model !== model)) {
      throw Error('INSTANCE_MODEL_CHANGED: 当前模型与编组不一致');
    }
    const state = status.snapshot.state;
    if ((action === 'start' && state === 'running') || (action === 'stop' && state === 'stopped')) {
      return { instanceId: id, changed: false, snapshot: status.snapshot };
    }
    if (action === 'start' ? state !== 'stopped' : state !== 'running' && state !== 'paused') {
      throw Error('INSTANCE_STATE_INVALID: 当前状态不支持此操作');
    }
    if (action === 'restart' && status.snapshot.tree_generation == null) {
      throw Error('RESTART_UNVERIFIABLE: 固件未上报 FDM 代次');
    }
    const completed = await getHost().run({
      id, model, snapshot: status.snapshot, initial: before.initial ?? undefined,
      network: fleetNetwork(before.network ?? undefined),
      expectedHil: {
        simulator: String(args.simulator), sessionId: status.connection.sessionId,
        hardwareUid: status.connection.hardwareUid,
      },
    }, action);
    if (!completed) throw Error('CONTROL_UNCONFIRMED: 未确认操作结果，请查询状态及上位机日志');
    const verified = await assess(id);
    return { instanceId: id, changed: true, snapshot: verified.snapshot,
      sessionId: verified.connection?.sessionId ?? null, hilGround: verified.hilGround };
  };
}
