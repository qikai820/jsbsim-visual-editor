import { useEffect, useState } from 'react';
import { uiText } from '../i18n';
import { isTauri, readInstanceSupply, writeInstanceSupply } from '../utils/tauriApi';

type PowerState = {
  id: string;
  saved: string;
  draft: string;
  status: 'reading' | 'ready' | 'saving' | 'failed';
  error?: string;
  message?: string;
};

export function useFleetInstancePower(instanceId: string, enabled: boolean) {
  const [state, setState] = useState<PowerState>();
  const [revision, setRevision] = useState(0);
  const current = state?.id === instanceId ? state : undefined;
  useEffect(() => {
    if (!enabled || !isTauri) return;
    const reading: PowerState = { id: instanceId, saved: '', draft: '', status: 'reading' };
    let active = true;
    setState(reading);
    void readInstanceSupply(Number(instanceId)).then(voltage => {
      if (!active) return;
      const value = voltage === null ? '' : String(voltage);
      setState({ ...reading, saved: value, draft: value, status: 'ready' });
    }).catch(error => {
      if (active) setState({ ...reading, status: 'failed', error: String(error) });
    });
    return () => { active = false; };
  }, [enabled, instanceId, revision]);

  const edited = !!current && current.draft !== current.saved;
  const saving = current?.status === 'saving';
  const draft = current?.draft ?? '';
  const voltage = draft.trim() === '' ? null : Number(draft);
  const valid = voltage === null || (Number.isFinite(voltage) && voltage > 0);
  async function save() {
    if (!current || current.status !== 'ready' || !edited || !valid) return;
    setState({ ...current, status: 'saving', error: undefined, message: undefined });
    try {
      await writeInstanceSupply(Number(instanceId), voltage);
      const value = voltage === null ? '' : String(voltage);
      setState(previous => previous?.id === instanceId && previous.status === 'saving'
        ? { ...previous, status: 'ready', saved: value, draft: value,
            message: uiText('已保存到仿真机，下次启动生效。', 'Saved on the simulator. Applies on the next start.') }
        : previous);
    } catch (error) {
      setState(previous => previous?.id === instanceId && previous.status === 'saving'
        ? { ...previous, status: 'ready', error: String(error) } : previous);
    }
  }

  return {
    instanceId, edited, saving, save, draft, valid,
    ready: current?.status === 'ready',
    loading: enabled && isTauri && (!current || current.status === 'reading'),
    error: current?.error,
    message: current?.message,
    reload: () => setRevision(value => value + 1),
    change: (value: string) => setState(previous => previous?.id === instanceId && previous.status === 'ready'
      ? { ...previous, draft: value, message: undefined, error: undefined } : previous),
    summary: edited ? uiText('有未保存修改', 'Unsaved changes') : current?.saved ? `${current.saved} V`
      : current?.status === 'ready' ? uiText('继承模型电压', 'Uses model voltage') : '—',
  };
}

export function FleetInstancePowerFields({ power }: { power: ReturnType<typeof useFleetInstancePower> }) {
  return <div className="multi-sim-expand-body">
    <div className="multi-sim-panel-tools">
      <small>{`config/instance-${power.instanceId}.json`}</small>
      <button type="button" disabled={!isTauri || power.loading || power.saving || power.edited} onClick={power.reload}>
        {uiText('重新读取', 'Read again')}
      </button>
    </div>
    <div className="multi-sim-initial-fields"><label>
      {uiText('固定供电电压', 'Fixed supply voltage')}
      <span><input type="number" step="any" min="0" value={power.draft} disabled={!power.ready}
        placeholder={uiText('继承模型', 'Use model setting')} aria-invalid={!power.valid}
        onChange={event => power.change(event.target.value)} /><em>V</em></span>
    </label></div>
    <p className="multi-sim-hil-note">{uiText('模型开启无限续航时使用此电压。留空时继承模型设置。',
      'This voltage applies when the model has unlimited endurance enabled. Leave it blank to use the model setting.')}</p>
    {power.loading && <p role="status">{uiText('正在读取实例供电…', 'Reading instance supply…')}</p>}
    {!power.valid && <p className="multi-sim-error" role="alert">{uiText('电压须为大于 0 的有限数值。', 'Enter a finite voltage greater than zero.')}</p>}
    {power.error && <p className="multi-sim-error" role="alert">{power.error}</p>}
    {power.message && <p className="multi-sim-hil-success" role="status">{power.message}</p>}
  </div>;
}
