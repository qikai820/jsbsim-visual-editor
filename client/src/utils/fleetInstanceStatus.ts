import { uiText } from '../i18n';
import type { SimInstanceSummary } from './tauriApi';
import { FLEET_INSTANCE_IDS } from './fleetModelGroups';

export const INSTANCE_FRESH_MS = 2000;
const INSTANCE_DISCONNECTED_MS = 10000;

// A stopped simulator keeps publishing the last loaded model and its pose.
// While running or paused, the actual aircraft can differ from the next preset.
export function fleetInstanceModel(binding: string | undefined, report?: { model?: string; state?: string } | null): string {
  if (report?.state === 'running' || report?.state === 'paused') return report.model || binding || '';
  return binding || report?.model || '';
}

export type InstanceModel = { id: string; model: string };

export function startupSimulatorInstance(items: SimInstanceSummary[], desktop: InstanceModel): InstanceModel | null {
  const fresh = items.filter(item => FLEET_INSTANCE_IDS.includes(item.instance_id) &&
    item.model && (item.age_ms ?? Infinity) < INSTANCE_FRESH_MS);
  const live = fresh.filter(item => item.state === 'running' || item.state === 'paused');
  const target = live.find(item => item.instance_id === desktop.id) ??
    live.find(item => item.model === desktop.model) ?? live[0] ??
    fresh.find(item => item.instance_id === desktop.id && item.state === 'stopped');
  return target?.model ? { id: target.instance_id, model: target.model } : null;
}

export function sameInstanceModel(first: InstanceModel, second: InstanceModel | null): boolean {
  return first.id === second?.id && first.model === second.model;
}

export function fleetInstanceStatus(item: SimInstanceSummary | null, connected: boolean) {
  const age = item?.age_ms ?? Infinity;
  if (!item) return { name: uiText('待接入', 'Awaiting Connection'), dot: 'offline', fresh: false };
  if (!connected || age >= INSTANCE_DISCONNECTED_MS) return { name: uiText('未连接', 'Disconnected'), dot: 'offline', fresh: false };
  if (age >= INSTANCE_FRESH_MS) return { name: uiText('遥测延迟', 'Telemetry Delayed'), dot: 'delayed', fresh: false };
  if (item.state === 'fault') return { name: uiText('故障', 'Fault'), dot: 'fault', fresh: true };
  if (item.state === 'paused') return { name: uiText('已暂停', 'Paused'), dot: 'paused', fresh: true };
  if (item.state === 'stopped') return { name: uiText('已停止', 'Stopped'), dot: 'offline', fresh: true };
  if (item.state === 'running') return { name: uiText('运行中', 'Running'), dot: 'running', fresh: true };
  return { name: item.state || uiText('待更新', 'Awaiting update'), dot: 'offline', fresh: true };
}
