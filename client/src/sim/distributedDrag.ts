import type { RuntimeEdit } from './runtimeTuningApi';

type Property = { value: string; attrs: {value: string} };
export interface DragTable {
  attrs: { version: string; prefix: string; signature: string; tilt: string };
  children: {name: string; attrs: { name: string; x: string; y: string; z: string; tilted: string }}[];
  properties: Property[];
}

export const dragAxes = ['x', 'y', 'z'] as const;
export function dragParameters(table?: DragTable): RuntimeEdit[] {
  if (table?.attrs?.version !== '1' || !Array.isArray(table.children) || !Array.isArray(table.properties)) return [];
  const prefix = table.attrs.prefix;
  if (!/^aero\/[a-z0-9_/-]+\/$/i.test(prefix)) return [];
  const fields = new Map(table.properties.map(p => [p.value, p.attrs?.value]));
  // Whitelist only the scale and the three per-station drag areas. Geometry
  // and the estimated flag must never become writable runtime parameters.
  const keys = [prefix + 'scale'];
  for (const item of table.children) {
    if (item.name !== 'station' || !/^[a-z0-9_-]+$/i.test(item.attrs?.name)) return [];
    for (const axis of dragAxes) keys.push(prefix + item.attrs.name + '/cda-' + axis + '-m2');
  }
  if (new Set(keys).size !== keys.length || !keys.every(key => fields.get(key)?.trim())) return [];
  const edits = keys.map(key => ({key, value: Number(fields.get(key))}));
  return edits.every(e => Number.isFinite(e.value) && e.value >= 0) ? edits : [];
}
