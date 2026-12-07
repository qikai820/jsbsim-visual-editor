import type { AircraftNodeData } from '../types';

export const hilProbeAxes = [
  ['roll', '横滚', 'Roll'],
  ['pitch', '俯仰', 'Pitch'],
  ['yaw', '偏航', 'Yaw'],
] as const;

export function hilActuatorMappings({ componentType, params }: AircraftNodeData): string[] | null {
  const key = componentType === 'serial_hil' ? 'actuator_properties'
    : componentType === 'input' && params.type === 'HIL_ACTUATOR_CONTROLS' ? 'properties' : null;
  return key ? String(params[key] ?? '').split(',').map(value => value.trim()).filter(Boolean).slice(0, 16) : null;
}

export function hilLatencyProbeError(params: Record<string, unknown>, channels: string[], isZh = true): string {
  const axis = String(params.latency_probe_axis ?? '');
  if (!axis) return '';
  if (channels.length < 4) return isZh ? '至少配置四路 HIL 执行器映射后才能开启探测。' : 'Map at least four HIL actuator channels before enabling the probe.';
  if (!hilProbeAxes.some(([value]) => value === axis)) return isZh ? '请选择探测轴。' : 'Select a probe axis.';

  const positive = String(params.latency_probe_positive_channel ?? '').trim();
  const negative = String(params.latency_probe_negative_channel ?? '').trim();
  const validChannel = (value: string) =>
    value !== '' && Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) < channels.length;
  if (!validChannel(positive) || !validChannel(negative)) return isZh ? '请选择已有映射的执行器通道。' : 'Select mapped actuator channels.';
  if (Number(positive) === Number(negative)) return isZh ? '正、负响应通道须不同。' : 'Select different channels for positive and negative response.';
  return '';
}
