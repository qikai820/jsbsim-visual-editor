import { create } from 'zustand';
import { runtimeApply, runtimeSnapshot, type RuntimeEdit, type RuntimeSnapshot } from '../sim/runtimeTuningApi';
import { useSignalMonitorStore } from './signalMonitorStore';
import { useFlowStore } from './flowStore';
import { projectModelNames } from '../sim/runtimeParameters';
interface State { enabled: boolean; busy: boolean; message: string; messageEn: string; error: boolean; snapshot: RuntimeSnapshot | null; applied: number }
export const runtimeTuningNotice = (message: string, messageEn = message) => ({ message, messageEn });
export const useRuntimeTuningStore = create<State>(() => ({ enabled: true, busy: false, ...runtimeTuningNotice(''), error: false, snapshot: null, applied: 0 }));
let chain = Promise.resolve();
export async function refreshRuntimeSnapshot() {
  const id = Number(useSignalMonitorStore.getState().instance);
  const snapshot = await runtimeSnapshot(id);
  if (id === Number(useSignalMonitorStore.getState().instance)) useRuntimeTuningStore.setState(state => ({ snapshot,
    ...(snapshot && state.snapshot?.tuning.session !== snapshot.tuning.session ? {
      applied: 0, error: false, ...runtimeTuningNotice('运行会话已就绪', 'Runtime session is ready'),
    } : {}),
  }));
  return snapshot;
}
export function submitRuntimeEdits(edits: RuntimeEdit[], modelNames = projectModelNames(useFlowStore.getState()), targetInstance?: number) {
  const state = useRuntimeTuningStore.getState(), instance = targetInstance ?? Number(useSignalMonitorStore.getState().instance), snapshot = state.snapshot;
  if (!edits.length || !state.enabled) return;
  const reportError = (zh: string, en: string) => useRuntimeTuningStore.setState({ ...runtimeTuningNotice(zh, en), error: true });
  if (instance !== Number(useSignalMonitorStore.getState().instance)) {
    reportError('请先在编辑器中选择相同实例，再实时调参', 'Select the same instance in the editor before using live tuning');
    return;
  }
  if (!snapshot || snapshot.age_ms > 3000 || !['running', 'paused'].includes(snapshot.state)) {
    reportError('修改已保留，运行端就绪后可实时应用', 'Edits are retained. Live tuning needs an active runtime session.');
    return;
  }
  if (!modelNames.includes(snapshot.model)) {
    reportError(`当前运行 ${snapshot.model}，与编辑模型不匹配，未实时应用`,
      `The running model ${snapshot.model} does not match the edited model. Edits were not applied to the runtime.`);
    return;
  }
  if (edits.some(edit => edit.key.startsWith('_tuning/wind/')) && (snapshot.tuning.wind || 0) < 1) {
    reportError('当前运行端尚不支持波形风场，请更新仿真机固件。修改已保留。',
      'Update simulator firmware to apply wind profiles. Edits are retained.');
    return;
  }
  if (edits.some(edit => edit.key.startsWith('_tuning/inertia/')) && !snapshot.tuning.inertia) {
    reportError('当前运行端尚不支持惯量实时更新，请更新仿真机固件。修改已保留。',
      'Update simulator firmware for live inertia changes. Edits are retained.');
    return;
  }
  if (edits.some(edit => /^_tuning\/(?:mass|pointmass|metrics|engine|thruster|tank|gear|table)\//.test(edit.key) || edit.key.includes('/table/')) && (snapshot.tuning.parameters || 0) < 2) {
    reportError('当前运行端尚不支持扩展模型参数，请更新仿真机固件。修改已保留。',
      'Update simulator firmware to apply extended model parameters. Edits are retained.');
    return;
  }
  chain = chain.catch(() => {}).then(async () => {
    if (!useRuntimeTuningStore.getState().enabled || Number(useSignalMonitorStore.getState().instance) !== instance) return;
    useRuntimeTuningStore.setState({ busy: true, ...runtimeTuningNotice('正在应用并回读…', 'Applying and verifying…'), error: false });
    try {
      // Keep limit pairs in the same atomic transaction. Do not split a group.
      const wind = edits.filter(edit => edit.key.startsWith('_tuning/wind/'));
      const other = edits.filter(edit => !edit.key.startsWith('_tuning/wind/'));
      if (wind.length && wind.length !== 14) {
        reportError('风场参数必须完整提交 14 项', 'Submit all 14 wind parameters as one group');
        return;
      }
      if (other.length > 12) {
        reportError('一次修改超过 12 个参数，请分组提交', 'Submit no more than 12 parameters per group');
        return;
      }
      let actual = snapshot;
      if (wind.length) actual = await runtimeApply(instance, actual, wind);
      if (other.length) actual = await runtimeApply(instance, actual, other);
      const instanceId = instance.toString().padStart(2, '0');
      const time = actual.timestamp.toFixed(3);
      useRuntimeTuningStore.setState(state => ({ snapshot: actual, applied: state.applied + edits.length,
        ...runtimeTuningNotice(`${instanceId} 已应用 ${edits.length} 项 · t=${time} s。保存模型可在下次启动时保留。`,
          `Instance ${instanceId} applied ${edits.length} edits · t=${time} s. Save the model to retain them on restart.`), error: false }));
    } catch (error) { useRuntimeTuningStore.setState({ ...runtimeTuningNotice(String(error)), error: true }); }
    finally { useRuntimeTuningStore.setState({ busy: false }); }
  });
}
