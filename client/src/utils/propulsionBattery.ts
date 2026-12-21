import { uiText } from '../i18n';
import type { PropulsionBattery } from '../types';

// Manufacturer specs and the simulation defaults from the runtime battery catalog.
export const batteryPresets = [
  { sku: 'SPMX22003S30', title: 'Spektrum Smart LiPo', cells: 3, capacityMah: 2200, dischargeCRate: 30 },
  { sku: 'GEA22004S20X6', title: 'Gens ace Soaring', cells: 4, capacityMah: 2200, dischargeCRate: 20 },
  { sku: 'TAA14006S15X6', title: 'Tattu R-Line 5.0', cells: 6, capacityMah: 1400, dischargeCRate: 150 },
  { sku: 'GEA506S60X9GT', title: 'Gens ace G-Tech', cells: 6, capacityMah: 5000, dischargeCRate: 60 },
  // Genspow specifies 60 A continuous and ≤6 mΩ for this 10 Ah pack.
  { sku: 'TAA100006S30X', title: 'Tattu UAV Classic', cells: 6, capacityMah: 10000, dischargeCRate: 6, resistanceOhm: 0.006 },
];

type BatteryPreset = typeof batteryPresets[number];

export function presetBatteryValues(preset: BatteryPreset) {
  return {
    capacityAh: preset.capacityMah / 1000,
    emptyVoltageV: 33 * preset.cells / 10,
    fullVoltageV: 42 * preset.cells / 10,
    internalResistanceOhm: preset.resistanceOhm ?? 3 * preset.cells / 1000,
    dischargeCRate: preset.dischargeCRate,
  };
}

export function findBatteryPreset(battery?: PropulsionBattery): BatteryPreset | undefined {
  if (!battery) return undefined;
  const file = battery.file?.replace(/\.xml$/i, '');
  return batteryPresets.find(preset => {
    if (file) return file === `batteries/${preset.sku}`;
    const values = presetBatteryValues(preset);
    return battery.name === preset.sku && battery.capacityAh === values.capacityAh &&
      battery.emptyVoltageV === values.emptyVoltageV && battery.fullVoltageV === values.fullVoltageV;
  });
}

export function batteryValidationError(battery?: PropulsionBattery): string | undefined {
  if (!battery) return undefined;
  if (battery.initialSoc !== undefined && (!Number.isFinite(battery.initialSoc) || battery.initialSoc < 0 || battery.initialSoc > 1))
    return uiText('初始电量须为 0～100%。', 'Initial charge must be between 0 and 100%.');
  const rate = battery.dischargeCRate;
  if (rate !== undefined && (rate < 0 || !Number.isFinite(rate * (battery.capacityAh ?? 1))))
    return uiText('放电倍率须大于等于 0，且限流值须为有限数。', 'Discharge C-rate must be nonnegative and produce a finite current limit.');
  const fixedVoltage = battery.unlimitedEnduranceVoltageV;
  if (fixedVoltage !== undefined && (!Number.isFinite(fixedVoltage) || fixedVoltage <= 0))
    return uiText('固定供电电压须大于 0。', 'Fixed supply voltage must be positive.');
  const instances = battery.unlimitedEnduranceInstances;
  if (instances !== undefined && !instances.trim().split(/\s+/).every(
    id => /^\d+$/.test(id) && Number(id) >= 1 && Number(id) <= 32,
  ))
    return uiText('请填写 01～32 的实例编号，多个编号用空格分隔。', 'Enter instance IDs from 01 to 32, separated by spaces.');

  const valid = (value: number | undefined, minimum: number, inclusive: boolean) =>
    value === undefined ? !!battery.file : Number.isFinite(value) && (inclusive ? value >= minimum : value > minimum);
  if (!valid(battery.internalResistanceOhm, 0, true))
    return uiText('请填写大于等于 0 的整包内阻。', 'Enter a nonnegative pack resistance.');
  if (!valid(battery.capacityAh, 0, false))
    return uiText('请填写大于 0 的电池容量。', 'Enter a positive battery capacity.');
  if (!valid(battery.emptyVoltageV, 0, false) || !valid(battery.fullVoltageV, 0, false))
    return uiText('请填写大于 0 的满电和空电开路电压。', 'Enter positive full and empty open-circuit voltages.');
  if (battery.emptyVoltageV !== undefined && battery.fullVoltageV !== undefined && battery.fullVoltageV < battery.emptyVoltageV)
    return uiText('满电开路电压须大于等于空电开路电压。', 'Full open-circuit voltage must be at least the empty voltage.');
}
