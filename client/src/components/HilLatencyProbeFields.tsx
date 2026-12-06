import { useId } from 'react';
import { useLanguage } from '../i18n';
import { hilLatencyProbeError, hilProbeAxes } from '../utils/hilLatencyProbe';

interface Props {
  aircraftName: string;
  params: Record<string, unknown>;
  channels: string[];
  onChange: (patch: Record<string, string | undefined>) => void;
}

export default function HilLatencyProbeFields({ aircraftName, params, channels, onChange }: Props) {
  const id = useId();
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const axis = String(params.latency_probe_axis ?? '');
  const defaultNegativeChannel = /^f450(?:[_-]|$)/i.test(aircraftName) ? '2' : '1';
  const enabled = axis !== '';
  const sufficientMappings = channels.length >= 4;
  const error = hilLatencyProbeError(params, channels, isZh);
  const options = [
    { key: 'latency_probe_positive_channel', label: tr('正响应通道', 'Positive Response Channel') },
    { key: 'latency_probe_negative_channel', label: tr('负响应通道', 'Negative Response Channel') },
  ] as const;

  return (
    <div className="field-row hil-latency-probe">
      <label className="hil-latency-probe-toggle">
        <input
          type="checkbox"
          role="switch"
          checked={enabled}
          disabled={!enabled && !sufficientMappings}
          aria-describedby={enabled || !sufficientMappings ? `${id}-help` : undefined}
          onChange={event => {
            const active = event.target.checked;
            onChange({
              latency_probe_axis: active ? 'roll' : undefined,
              latency_probe_positive_channel: active ? '0' : undefined,
              latency_probe_negative_channel: active ? defaultNegativeChannel : undefined,
            });
          }}
        />
        {tr('台架闭环延迟探测', 'Bench Closed-Loop Latency Probe')}
      </label>
      {(enabled || !sufficientMappings) && <small id={`${id}-help`}>
        {sufficientMappings ? tr('仅用于主实例 01。测试前断开真实执行器供电，保存并重启模型后生效。',
          'For primary instance 01 only. Disconnect power to physical actuators before testing. Save and restart the model to apply.')
          : tr('开启前请配置至少四路执行器映射。', 'Map at least four actuator channels before enabling.')}
      </small>}
      {enabled && sufficientMappings && (
        <div className="hil-latency-probe-fields">
          <div className="field-row">
            <label htmlFor={`${id}-axis`}>{tr('探测轴', 'Probe Axis')}</label>
            <select id={`${id}-axis`} value={hilProbeAxes.some(([value]) => value === axis) ? axis : ''}
              onChange={event => onChange({ latency_probe_axis: event.target.value })}>
              <option value="" disabled>{tr('请选择', 'Select…')}</option>
              {hilProbeAxes.map(([value, zh, en]) => <option key={value} value={value}>{tr(zh, en)}</option>)}
            </select>
          </div>
          {options.map(({ key, label }, index) => {
            const raw = String(params[key] ?? '').trim();
            const value = raw !== '' && channels[Number(raw)] !== undefined ? String(Number(raw)) : '';
            const other = String(params[options[1 - index].key] ?? '').trim();
            return (
              <div className="field-row" key={key}>
                <label htmlFor={`${id}-${key}`}>{label}</label>
                <select id={`${id}-${key}`} value={value} onChange={event => onChange({ [key]: event.target.value })}>
                  <option value="" disabled>{tr('请选择', 'Select…')}</option>
                  {channels.map((property, channel) => (
                    <option key={channel} value={channel} disabled={other !== '' && Number(other) === channel}>
                      {channel} · {property}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
          <small>{tr('探测器使用正响应通道减去负响应通道的差值。',
            'The probe subtracts the negative response channel from the positive response channel.')}</small>
        </div>
      )}
      {error && sufficientMappings && <small role="alert">{error}</small>}
    </div>
  );
}
