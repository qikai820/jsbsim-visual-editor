import type { SignalBinding } from '../../sim/monitorIdentity';
import { convertSignalValue as convertScopeValue, signalUnitLabel as scopeUnitLabel } from '../../sim/signalUnits';
import { sampleText, useSignalMonitorStore } from '../../store/signalMonitorStore';

export { convertScopeValue, scopeUnitLabel };
export { SIGNAL_UNIT_GROUPS as SCOPE_UNIT_GROUPS, inferredSignalUnit as inferredScopeUnit,
  signalUnits as scopeUnits } from '../../sim/signalUnits';

export function formatScopeValue(value: number, binding: SignalBinding): string {
  const converted = convertScopeValue(value, binding), unit = scopeUnitLabel(binding);
  return `${Number(converted.toPrecision(7))}${unit ? ` ${unit}` : ''}`;
}

export function scopeSampleText(binding: SignalBinding, instance: string, state = useSignalMonitorStore.getState()) {
  const raw = sampleText(binding, instance, state);
  const sample = state.samples[`${instance}:${binding.key}`];
  if (raw.text === '—' || !sample || sample.value === null) return raw;
  return { ...raw, text: formatScopeValue(sample.value * (binding.sign ?? 1), binding) };
}
