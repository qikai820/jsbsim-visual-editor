import { useEffect, useId, useRef } from 'react';
import { useLanguage } from '../i18n';
import { useFlowStore } from '../store/flowStore';
import type { PropulsionBattery } from '../types';
import { batteryPresets, batteryValidationError, findBatteryPreset, presetBatteryValues } from '../utils/propulsionBattery';
import FloatInput from './FloatInput';

export default function PropulsionBatteryPanel({ standalone = false }: { standalone?: boolean }) {
  const id = useId();
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const battery = useFlowStore(state => state.aircraft.battery);
  const preset = findBatteryPreset(battery);
  const defaults = preset ? presetBatteryValues(preset) : undefined;
  const choice = preset?.sku ?? (battery?.file ? 'reference' : battery ? 'custom' : 'off');
  const custom = choice === 'custom';
  const error = batteryValidationError(battery);

  const setBattery = (value: PropulsionBattery | undefined) => {
    const { aircraft, setAircraft } = useFlowStore.getState();
    setAircraft({ ...aircraft, battery: value });
  };
  const patchBattery = (patch: Partial<PropulsionBattery>) => {
    const current = useFlowStore.getState().aircraft.battery;
    if (current) setBattery({ ...current, ...patch });
  };
  const chooseBattery = (value: string) => {
    const current = useFlowStore.getState().aircraft.battery;
    if (value === 'off') {
      setBattery(undefined);
      return;
    }
    const selected = batteryPresets.find(entry => entry.sku === value);
    const settings = {
      inline: current ? current.inline : true,
      initialSoc: current?.initialSoc,
      unlimitedEndurance: current?.unlimitedEndurance,
      unlimitedEnduranceVoltageV: current?.unlimitedEnduranceVoltageV,
      unlimitedEnduranceInstances: current?.unlimitedEnduranceInstances,
    };
    if (selected) {
      setBattery({ ...settings, name: selected.sku, ...presetBatteryValues(selected) });
    } else if (value === 'custom') {
      setBattery({
        ...settings,
        capacityAh: current?.capacityAh ?? defaults?.capacityAh,
        emptyVoltageV: current?.emptyVoltageV ?? defaults?.emptyVoltageV,
        fullVoltageV: current?.fullVoltageV ?? defaults?.fullVoltageV,
        internalResistanceOhm: current?.internalResistanceOhm ?? defaults?.internalResistanceOhm,
        dischargeCRate: current?.dischargeCRate ?? (current?.file ? defaults?.dischargeCRate : undefined),
      });
    }
  };

  const numberField = (key: string, label: string, value: number | undefined,
    onChange: (value: number | undefined) => void, placeholder?: string, title?: string) => (
    <div className="field-row inspector-inline-field" key={key}>
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <FloatInput id={`${id}-${key}`} value={value} placeholder={placeholder} title={title}
        onValueChange={onChange} onClear={() => onChange(undefined)} />
    </div>
  );

  const resistanceDefault = battery?.file ? defaults ? String(defaults.internalResistanceOhm * 1000)
    : tr('电池文件默认值', 'Battery file default') : undefined;
  const fileRate = battery?.file ? defaults?.dischargeCRate : undefined;
  const rate = battery?.dischargeCRate ?? fileRate;
  const capacity = battery?.capacityAh ?? defaults?.capacityAh;
  const limit = rate === undefined || capacity === undefined ? undefined : rate * capacity;
  const setResistance = (value: number | undefined) => {
    const fallback = battery?.file ? undefined : defaults?.internalResistanceOhm;
    patchBattery({ internalResistanceOhm: value === undefined ? fallback : value / 1000 });
  };

  const fields = <>
    <div className="field-row">
      <label htmlFor={`${id}-model`}>{tr('电池型号', 'Battery model')}</label>
      <select id={`${id}-model`} value={choice} onChange={event => chooseBattery(event.target.value)}>
        <option value="off">{tr('不使用电池仿真', 'Battery simulation off')}</option>
        {batteryPresets.map(entry => <option key={entry.sku} value={entry.sku}>
          {entry.title} · {entry.cells}S · {entry.capacityMah} mAh
        </option>)}
        {choice === 'reference' && <option value="reference">{battery?.file}</option>}
        <option value="custom">{tr('自定义电池', 'Custom battery')}</option>
      </select>
    </div>
    {battery && <div key={choice}>
      <div className="field-row inspector-inline-field">
        <label htmlFor={`${id}-unlimited`}>{tr('无限续航', 'Unlimited endurance')}</label>
        <input id={`${id}-unlimited`} type="checkbox" checked={battery.unlimitedEndurance ?? false}
          onChange={event => patchBattery({ unlimitedEndurance: event.target.checked })} />
      </div>
      {(battery.unlimitedEndurance || battery.unlimitedEnduranceVoltageV !== undefined) &&
        numberField('fixed-voltage', tr('固定供电电压（V）', 'Fixed supply voltage (V)'), battery.unlimitedEnduranceVoltageV,
          unlimitedEnduranceVoltageV => patchBattery(unlimitedEnduranceVoltageV === undefined
            ? { unlimitedEnduranceVoltageV, unlimitedEnduranceInstances: undefined }
            : { unlimitedEnduranceVoltageV }), '16.2',
          tr('无限续航开启时生效。留空使用默认 16.2 V。', 'Applies when unlimited endurance is enabled. Leave blank for the 16.2 V default.'))}
      {battery.unlimitedEnduranceVoltageV !== undefined &&
        <div className="field-row inspector-inline-field">
          <label htmlFor={`${id}-fixed-instances`}>{tr('固定电压适用实例', 'Instances using fixed voltage')}</label>
          <input id={`${id}-fixed-instances`} type="text"
            value={battery.unlimitedEnduranceInstances ?? ''}
            placeholder={tr('所有实例', 'All instances')}
            title={tr('多个编号用空格分隔，例如 01 02。其余实例使用默认 16.2 V。',
              'Separate IDs with spaces, for example 01 02. Other instances use the 16.2 V default.')}
            onChange={event => patchBattery({ unlimitedEnduranceInstances: event.target.value || undefined })} />
        </div>}
      {custom && <>
        <div className="field-row inspector-inline-field">
          <label htmlFor={`${id}-name`}>{tr('名称（可选）', 'Name (optional)')}</label>
          <input id={`${id}-name`} type="text" value={battery.name ?? ''}
            onChange={event => patchBattery({ name: event.target.value || undefined })} />
        </div>
        {numberField('capacity', tr('容量（mAh）', 'Capacity (mAh)'), battery.capacityAh === undefined ? undefined : battery.capacityAh * 1000,
          value => patchBattery({ capacityAh: value === undefined ? undefined : value / 1000 }))}
        {numberField('empty', tr('空电电压（V）', 'Empty voltage (V)'), battery.emptyVoltageV,
          emptyVoltageV => patchBattery({ emptyVoltageV }))}
        {numberField('full', tr('满电电压（V）', 'Full voltage (V)'), battery.fullVoltageV,
          fullVoltageV => patchBattery({ fullVoltageV }))}
      </>}
      {numberField('charge', tr('初始电量（%）', 'Initial charge (%)'), battery.initialSoc === undefined ? undefined : battery.initialSoc * 100,
        value => patchBattery({ initialSoc: value === undefined ? undefined : value / 100 }), '100')}
      {numberField('resistance', tr('整包内阻（mΩ）', 'Pack resistance (mΩ)'), battery.internalResistanceOhm === undefined ? undefined : battery.internalResistanceOhm * 1000,
        setResistance, resistanceDefault, tr('可输入实测整包内阻。', 'Enter measured pack resistance if available.'))}
      {numberField('discharge', tr('放电倍率（C）', 'Discharge C-rate'), battery.dischargeCRate,
        dischargeCRate => patchBattery({ dischargeCRate }), fileRate !== undefined ? String(fileRate) :
          battery.file ? tr('电池文件默认值', 'Battery file default') : tr('不限流', 'No current limit'),
        tr('容量（Ah）× 放电倍率 = 仿真限流值（A）。填 0 关闭限流。',
          'Capacity (Ah) × C-rate sets the simulated current limit (A). Enter 0 to disable the limit.'))}
      {battery.unlimitedEndurance &&
        <p className="inspector-note">{tr('测试时电量保持初始值，电流随负载变化。内阻压降和放电限流均已关闭。',
          'Charge stays at its initial value and current follows the load. Voltage sag and discharge current limiting are disabled.')}</p>}
      {!battery.unlimitedEndurance && limit !== undefined && limit > 0 && Number.isFinite(limit) &&
        <p className="inspector-note">{tr('放电限流', 'Current limit')} {Number(limit.toPrecision(6))} A</p>}
      {error && <p className="inspector-note" role="alert">{error}</p>}
    </div>}
    <p className="inspector-note">{tr('这架飞机的无刷电机共用。保存并重新启动模型后生效。',
      'Shared by this aircraft’s brushless motors. Save and restart the model to apply.')}</p>
  </>;
  return standalone ? <div className="propulsion-battery">{fields}</div>
    : <details className="inspector-disclosure propulsion-battery" open>
      <summary>{tr('共享动力电池', 'Shared propulsion battery')}</summary>
      {fields}
    </details>;
}

export function PropulsionBatteryDialog({ onClose }: { onClose: () => void }) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const { isZh } = useLanguage();
  useEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector('select')?.focus();
  }, []);

  return <dialog ref={dialog} className="battery-library-dialog property-panel property-inspector"
    aria-labelledby={title} onClose={onClose}>
    <header className="inspector-heading">
      <h3 className="inspector-title" id={title}>{isZh ? '共享动力电池' : 'Shared Propulsion Battery'}</h3>
      <button type="button" className="battery-dialog-close" onClick={() => dialog.current?.close()}>
        {isZh ? '关闭' : 'Close'}
      </button>
    </header>
    <PropulsionBatteryPanel standalone />
  </dialog>;
}
