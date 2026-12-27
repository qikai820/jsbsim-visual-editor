import type { Piece } from '../construction';
import { additions, memberReport } from '../additions';
import model from './model.json';
export { model };
export const partsKey = 'workshop.f450.parts.v1';
export const trialKey = 'workshop.f450.v1';
export type Preset = keyof typeof model.cases;
export type Trial = { preset: Preset; ramp: number };
export const presets = Object.keys(model.cases) as Preset[];

export function assembly(preset: Preset, ramp: number, items?: Piece[]) {
  if (!presets.includes(preset) || !model.ramps.includes(ramp)) throw Error('无效的 F450_PX4 装配参数');
  const native = { model, case: preset, lift_seconds: ramp };
  if (!items?.length) return native;
  const rows = additions(items);
  return {
    ...native,
    additions: items,
    members: memberReport(rows),
    addedMassKg: rows.reduce((sum, p) => sum + p.kg, 0),
    notes: '自装零件随工程导出。原生 PX4 SITL 和既有回放只使用标准机架与挂载方案。',
  };
}

export function mount(preset: Preset) {
  return [model.cases[preset].mountX, ...model.mount.slice(1)];
}
