import { useRef, useState } from 'react';
import type { JsbsimLogSink } from '../components/JsbsimConsole';
import { uiText } from '../i18n';
import { INSTANCE_FRESH_MS } from '../utils/fleetInstanceStatus';
import { simInstanceControl, simInstanceSnapshot, type SimInstanceSummary, type JveGuard } from '../utils/tauriApi';
import type { FleetInitialPose, FleetNetworkOverrides } from '../utils/fleetModelGroups';

type InstanceSnapshot = SimInstanceSummary & { tree_generation?: number; capture_monotonic_us?: number };
export type EditorInstanceAction = 'start' | 'stop' | 'pause' | 'resume' | 'restart';
export type EditorSimInstance = {
  id: string;
  model?: string;
  snapshot?: InstanceSnapshot | null;
  initial?: FleetInitialPose;
  network?: FleetNetworkOverrides[string] | { usbPort: number };
  modelDefaults?: boolean;
  expectedJve?: JveGuard;
  expectedHil?: { simulator: string; sessionId: number; hardwareUid: string };
};

const expectedStates = {
  start: 'running', restart: 'running', resume: 'running', stop: 'stopped', pause: 'paused',
};
const modelPortsUnsupported = '当前仿真机固件缺少实例原始端口支持。请升级固件后按模型原配置启动。';

export function useEditorInstanceControl(onLog?: JsbsimLogSink) {
  const locked = useRef(new Set<string>());
  const [commands, setCommands] = useState<Record<string, { action?: EditorInstanceAction; error?: string; modelDefaults?: boolean }>>({});

  async function run(instance: EditorSimInstance, action: EditorInstanceAction, prepare?: () => Promise<void>) {
    const { id, model, initial, network, snapshot } = instance;
    const start = action === 'start' || action === 'restart';
    if (locked.current.has(id) || (start && !model)) return false;
    locked.current.add(id);
    setCommands(previous => ({ ...previous, [id]: { action, modelDefaults: previous[id]?.modelDefaults } }));
    let error = '';
    let started = false;
    try {
      if (prepare) await prepare();
      const baseline: InstanceSnapshot | null | undefined = snapshot ??
        (action === 'restart' ? await simInstanceSnapshot(id) : undefined);
      const previousFault = baseline?.state === 'fault' ? baseline.error || '' : undefined;
      const previousCapture = baseline?.capture_monotonic_us;
      const previousGeneration = action === 'restart' && baseline?.model === model
        ? baseline?.tree_generation : undefined;
      const result = await simInstanceControl({
        instanceId: id,
        expectedHil: instance.expectedHil,
        expectedJve: instance.expectedJve,
        action: start ? 'start' : action,
        ...(start ? instance.modelDefaults ? { model, network: { modelPorts: true } } : { model, initial, network } : {}),
      });
      if (!result?.sent) throw new Error(uiText('命令发送失败', 'Command could not be sent'));
      const deadline = performance.now() + (start ? 35000 : 3500);
      while (performance.now() < deadline) {
        const report: InstanceSnapshot | null = await simInstanceSnapshot(id);
        if (report?.instance_id === id && (report.age_ms ?? Infinity) < INSTANCE_FRESH_MS) {
          const matchesModel = !start || report.model === model;
          const newCapture = report.capture_monotonic_us != null && report.capture_monotonic_us !== previousCapture;
          if (matchesModel && report.state === 'fault' && (newCapture || (report.error || '') !== previousFault)) {
            if (report.error === 'hil_listen_port_in_use') {
              throw Error(uiText('模型的 HIL 监听端口已被占用，请在实例 HIL 端口里配置独立端口。', 'The model HIL listen port is in use. Configure a separate instance HIL port.'));
            }
            throw new Error(report.error || uiText('仿真实例故障', 'Simulation instance fault'));
          }
          const reusedFdm = previousGeneration != null && (report.tree_generation == null || report.tree_generation === previousGeneration);
          if (report.state === expectedStates[action] && matchesModel && !reusedFdm) {
            started = start;
            return true;
          }
        }
        await new Promise(resolve => window.setTimeout(resolve, 350));
      }
      throw new Error(uiText('等待实例 {0} 确认运行状态超时', 'Timed out waiting for instance {0} to confirm its state', id));
    } catch (reason) {
      error = reason instanceof Error ? reason.message : String(reason);
      const missingModelPorts = error === modelPortsUnsupported;
      onLog?.({
        tone: 'warning',
        title: missingModelPorts
          ? uiText('固件缺少实例原始端口支持', 'Firmware lacks model port support')
          : uiText('实例操作失败', 'Instance command failed'),
        context: uiText('实例 {0}', 'Instance {0}', id),
        detail: missingModelPorts
          ? uiText('请升级固件后按模型原配置启动。', 'Update the firmware and start with the model’s original port configuration.')
          : error,
      });
      return false;
    } finally {
      locked.current.delete(id);
      setCommands(previous => ({ ...previous, [id]: { error, modelDefaults: started ? !!instance.modelDefaults : previous[id]?.modelDefaults } }));
    }
  }

  return { commands, run };
}
