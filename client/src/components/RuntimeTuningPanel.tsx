import { automaticRuntimeTuningSuppressed, projectForAutomaticRuntimeTuning } from '../sim/runtimeTuningOrigin';
import { useEffect } from 'react';
import { useLanguage } from '../i18n';
import { useFlowStore } from '../store/flowStore';
import { useSignalMonitorStore } from '../store/signalMonitorStore';
import { useRuntimeTuningStore, refreshRuntimeSnapshot, runtimeTuningNotice, submitRuntimeEdits } from '../store/runtimeTuningStore';
import { projectParameterChanges, projectParameterDiagnostics } from '../sim/runtimeParameters';
import { isTauri } from '../utils/tauriApi';
export default function RuntimeTuningPanel() {
  const enabled = useRuntimeTuningStore(state => state.enabled);
  const { isZh } = useLanguage();
  useEffect(() => {
    if (!isTauri) return;
    type Project = ReturnType<typeof useFlowStore.getState>;
    let alive = true;
    let session = '';
    let runningProject: Pick<Project, 'nodes' | 'edges'> | undefined;
    const poll = async () => { try {
      if (!alive) return;
      const snapshot = await refreshRuntimeSnapshot();
      if (snapshot && snapshot.tuning.session !== session) {
        session = snapshot.tuning.session;
        const project = useFlowStore.getState();
        runningProject = project.xmlEditBaseline || projectForAutomaticRuntimeTuning(project);
      }
    } catch {} };
    void poll(); const timer = setInterval(poll, 500);
    // Numeric controls commit on Enter / blur. Coalesce paired field commits.
    let pending: ReturnType<typeof setTimeout> | undefined;
    let batch: { before: Project; after: Project; instance: number } | undefined;
    const stop = useFlowStore.subscribe((next, previous) => {
      if (next.xmlEditBaseline !== previous.xmlEditBaseline || next.aircraft !== previous.aircraft) {
        clearTimeout(pending);
        batch = undefined;
        return;
      }
      if (automaticRuntimeTuningSuppressed()) return;
      if (next.nodes === previous.nodes) return;
      const before = projectForAutomaticRuntimeTuning(previous), after = projectForAutomaticRuntimeTuning(next);
      if (batch) batch.after = after;
      const edits = projectParameterChanges(before, after, runningProject || before);
      if (!edits.length) {
        const reasons = projectParameterDiagnostics(before, after, runningProject || before);
        if (reasons.length && useRuntimeTuningStore.getState().enabled) useRuntimeTuningStore.setState({
          ...runtimeTuningNotice(reasons.join('。'), projectParameterDiagnostics(before, after, runningProject || before, false).join('. ')),
          error: true,
        });
        return;
      }
      batch ||= { before, after, instance: Number(useSignalMonitorStore.getState().instance) };
      clearTimeout(pending);
      pending = setTimeout(() => {
        const edits = batch;
        batch = undefined;
        if (edits) submitRuntimeEdits(projectParameterChanges(edits.before, edits.after, runningProject || edits.before), undefined, edits.instance);
      }, 250);
    });
    return () => { alive = false; clearInterval(timer); clearTimeout(pending); stop(); };
  }, []);
  return <label className="runtime-tuning-panel" data-testid="runtime-tuning-panel">
    <input type="checkbox" checked={enabled} onChange={event => useRuntimeTuningStore.setState({ enabled: event.target.checked })} />
    {isZh ? '实时调参' : 'Live Tuning'}
  </label>;
}
