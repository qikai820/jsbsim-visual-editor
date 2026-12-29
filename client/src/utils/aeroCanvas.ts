import type { AeroCoefficient } from '../types';
import { migrateOldCoefficient } from './expressionConverter';
import { extractOutputSignal, type ChannelItem } from './signalGraph';
import { expressionTables } from './tableData';

export type StoredAeroCoefficient = Partial<AeroCoefficient> & { disabled?: boolean };
type AeroChannelItem = ChannelItem & { description?: string };
export type AeroChannel = { name: string; items: AeroChannelItem[] };

const axes = {
  LIFT: ['升力', '↑', '#2761b4', '#eaf2ff'],
  DRAG: ['阻力', '←', '#a64833', '#fff0e9'],
  SIDE: ['侧力', '↔', '#946018', '#fff2dd'],
  X: ['X 向力', 'X', '#a64833', '#fff0e9'],
  Y: ['Y 向力', 'Y', '#946018', '#fff2dd'],
  Z: ['Z 向力', 'Z', '#2761b4', '#eaf2ff'],
  AXIAL: ['轴向力', 'A', '#a64833', '#fff0e9'],
  NORMAL: ['法向力', 'N', '#2761b4', '#eaf2ff'],
  ROLL: ['滚转', '↻', '#6b4dac', '#f1edff'],
  PITCH: ['俯仰', '↻', '#14795f', '#e4f5ef'],
  YAW: ['偏航', '↻', '#9c4575', '#fbedf5'],
} as const;

const axisOrder = Object.keys(axes);
const momentAxes = new Set(['ROLL', 'PITCH', 'YAW']);
const englishAxisNames: Record<keyof typeof axes, string> = {
  LIFT: 'Lift', DRAG: 'Drag', SIDE: 'Side Force',
  X: 'X Force', Y: 'Y Force', Z: 'Z Force', AXIAL: 'Axial Force', NORMAL: 'Normal Force',
  ROLL: 'Roll Moment', PITCH: 'Pitch Moment', YAW: 'Yaw Moment',
};
export const aeroAxisKey = (axis?: string) => typeof axis === 'string' ? axis.trim().toUpperCase() : 'LIFT';
export interface AeroGroup {
  axis: string;
  label: string;
  symbol: string;
  color: string;
  tint: string;
  kind: 'force' | 'moment' | 'shared';
  count: number;
}

export function aeroAxisInfo(axis: string, isZh = true): Omit<AeroGroup, 'count'> {
  const key = axis as keyof typeof axes;
  const known = axisOrder.includes(axis);
  const [labelZh, symbol, color, tint] = known ? axes[key] : [axis || '公共函数', 'ƒ', '#516a8d', '#edf1fa'];
  const label = isZh ? labelZh : known ? englishAxisNames[key] : axis || 'Shared Functions';
  return { axis, label, symbol, color, tint, kind: axis === '' ? 'shared' : momentAxes.has(axis) ? 'moment' : 'force' };
}

export function groupAeroChannels(channels: AeroChannel[], isZh = true): AeroGroup[] {
  const priority = (axis: string) => axis === '' ? axisOrder.length + 1
    : axisOrder.includes(axis) ? axisOrder.indexOf(axis) : axisOrder.length;
  return channels.filter(channel => channel.items.length).map(channel => ({
    ...aeroAxisInfo(channel.name, isZh), count: channel.items.length,
  })).sort((a, b) => priority(a.axis) - priority(b.axis));
}

const voliroBodyDragPrefix = 'aero/voliro_t/body-drag/';
const voliroParts = [
  { id: 'fuselage', zh: '机身', en: 'Fuselage', station: /^(fuselage|gps_and_electronics)$/ },
  { id: 'cross-tube', zh: '横杆', en: 'Cross Tube', station: /^cross_(left|right)_\d+$/ },
  { id: 'tail-tube', zh: '尾管', en: 'Tail Tube', station: /^tail_tube_\d+$/ },
  { id: 'motors', zh: '电机', en: 'Motors', station: /^(motor_(left|right)_(upper|lower)|tail_motor(_(upper|lower))?)$/ },
  { id: 'gear', zh: '起落架', en: 'Landing Gear', station: /^leg_\d+_\d+$/ },
];
const voliroTopLevel = { id: 'common', zh: '本级', en: 'Top Level' };

export interface VoliroSharedFunctionGroup {
  id: string;
  label: string;
  count: number;
  sections: { station: string; functions: SharedFunctionEntry[] }[];
}

export type SharedFunctionEntry = { name: string; label: string; index: number };

/** A view of the existing shared axis. Indices still refer to that axis's original order. */
export function groupVoliroSharedFunctions(channels: AeroChannel[], isZh: boolean): VoliroSharedFunctionGroup[] {
  const items = channels.find(channel => channel.name === '')?.items ?? [];
  if (!items.some(item => item.name.startsWith(voliroBodyDragPrefix))) return [];

  const groups = [voliroTopLevel, ...voliroParts].map(({ id, zh, en }) => ({
    id, label: isZh ? zh : en, count: 0, sections: [] as VoliroSharedFunctionGroup['sections'],
  }));
  items.forEach(({ name }, index) => {
    const relative = name.startsWith(voliroBodyDragPrefix) ? name.slice(voliroBodyDragPrefix.length) : '';
    const separator = relative.indexOf('/');
    const station = separator < 0 ? '' : relative.slice(0, separator);
    const partIndex = voliroParts.findIndex(part => part.station.test(station));
    const group = groups[partIndex + 1];
    const sectionId = partIndex < 0 ? '' : station;
    let section = group.sections.find(item => item.station === sectionId);
    if (!section) {
      section = { station: sectionId, functions: [] };
      group.sections.push(section);
    }
    section.functions.push({ name, label: sectionId ? relative.slice(separator + 1) : relative || name, index });
    group.count++;
  });
  return groups.filter((group, index) => index === 0 || group.count > 0);
}

// The complete editor retains document channel ordering for saved node positions.
export function aeroCoefficientsToChannels(coefficients: StoredAeroCoefficient[]): AeroChannel[] {
  const channels = new Map<string, AeroChannelItem[]>();
  for (const coefficient of coefficients) {
    if (!coefficient || typeof coefficient !== 'object') continue;
    const axis = aeroAxisKey(coefficient.axis);
    const items = channels.get(axis) || [];
    const expression = migrateOldCoefficient(coefficient);
    items.push({
      type: expressionTables(expression).length ? 'aero_table' : 'function',
      name: coefficient.name || `coefficient-${items.length + 1}`,
      expression,
      disabled: !!coefficient.disabled,
      ...(coefficient.description ? { description: coefficient.description } : {}),
    });
    channels.set(axis, items);
  }
  return channels.size ? [...channels].map(([name, items]) => ({ name, items })) : [{ name: 'LIFT', items: [] }];
}

export function channelsToAeroCoefficients(channels: AeroChannel[], previous: StoredAeroCoefficient[]): StoredAeroCoefficient[] {
  const originals = new Map<string, StoredAeroCoefficient[]>();
  const key = (axis: string, name: string) => JSON.stringify([axis, name]);
  for (const coefficient of previous) {
    if (!coefficient || typeof coefficient !== 'object') continue;
    const id = key(aeroAxisKey(coefficient.axis), coefficient.name || '');
    const existing = originals.get(id) || [];
    existing.push(coefficient);
    originals.set(id, existing);
  }
  return channels.flatMap(channel => (channel.items || []).flatMap(item => {
    if (!item.name) return [];
    const axis = aeroAxisKey(channel.name);
    const old = originals.get(key(axis, item.name))?.shift();
    const coefficient = { ...old, name: item.name, axis, description: item.description ?? old?.description ?? '',
      expression: item.expression || (old ? migrateOldCoefficient(old) : { kind: 'value', value: 0 } as const) };
    if (item.disabled) coefficient.disabled = true;
    else delete coefficient.disabled;
    return [coefficient];
  }));
}

export function aeroAxisChannels(channels: AeroChannel[], axis: string): AeroChannel[] {
  return [channels.find(channel => channel.name === axis) ?? { name: axis, items: [] }];
}

export function findAeroFunctionSource(channels: AeroChannel[], signal: string) {
  const matches = channels.flatMap(channel => channel.items.flatMap((item, index) =>
    extractOutputSignal(item) === signal ? [{ axis: channel.name, index }] : []));
  return matches.length === 1 ? matches[0] : undefined;
}

export function editSharedAeroFunction(shared: AeroChannel, index: number, item?: AeroChannelItem): AeroChannel {
  const items = [...shared.items];
  items.splice(index, 1, ...(item ? [item] : []));
  return { ...shared, items };
}

/** Replace just this axis, including when the last function is deleted. */
export function replaceAeroAxisCoefficients(previous: StoredAeroCoefficient[], axis: string, items: AeroChannelItem[]) {
  const edits = channelsToAeroCoefficients([{ name: axis, items }], previous);
  const last = previous.reduce((index, coefficient, i) =>
    coefficient && aeroAxisKey(coefficient.axis) === axis ? i : index, -1);
  if (last === -1) return [...previous, ...edits];

  let next = 0;
  return previous.flatMap((coefficient, index) => {
    if (!coefficient || aeroAxisKey(coefficient.axis) !== axis) return [coefficient];
    if (index === last) return edits.slice(next);
    const edit = edits[next++];
    return edit ? [edit] : [];
  });
}

type CanvasPositions = Record<string, { x: number; y: number }>;
type AeroLayouts = CanvasPositions & { __aeroAxes?: Record<string, CanvasPositions> };

export function aeroAxisLayout(layout: CanvasPositions | undefined, axis: string): CanvasPositions | undefined {
  const saved = (layout as AeroLayouts | undefined)?.__aeroAxes?.[axis];
  return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : undefined;
}

export function mergeAeroLayout(raw: string | undefined, layout: CanvasPositions, axis?: string): CanvasPositions {
  let saved: AeroLayouts = {};
  try {
    const value = JSON.parse(raw || '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) saved = value;
  } catch { /* A malformed saved layout has no positions to reuse. */ }
  if (axis !== undefined) return Object.assign({}, saved, { __aeroAxes: { ...saved.__aeroAxes, [axis]: layout } });
  return saved.__aeroAxes ? Object.assign({}, layout, { __aeroAxes: saved.__aeroAxes }) : layout;
}
