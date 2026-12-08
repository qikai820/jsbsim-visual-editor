import { uiText } from '../i18n';
import { modelStorage } from '../utils/modelStorage';
import { canonicalMonitorProperty } from './monitorIdentity';
import { sceneCustomPath } from './sceneInstruments';
import { convertSignalValue, signalUnits } from './signalUnits';
import type { Telemetry } from './useSimSocket';

export const HUD_LAYOUT_KEY = 'jsbsim-hud-layout-v1';
export const HUD_SIM_TIME_PROPERTY = 'simulation/sim-time-sec';
export const HUD_MIN_WIDTH = 240;
export const HUD_MAX_WIDTH = 680;
export const HUD_MIN_HEIGHT = 150;
export const HUD_MAX_HEIGHT = 480;
export const HUD_MIN_FONT = 10;
export const HUD_MAX_FONT = 36;
export const HUD_SOURCES = {
  roll: ['横滚', 'Roll', '°', 1],
  pitch: ['俯仰', 'Pitch', '°', 1],
  heading: ['航向', 'Heading', '°', 0],
  airspeed: ['空速', 'Airspeed', 'kt', 1],
  altitude: ['海拔', 'Altitude', 'ft', 0],
  groundSpeed: ['地速', 'Ground speed', 'kt', 1],
  verticalSpeed: ['垂速', 'Vertical speed', 'ft/min', 0],
  time: ['仿真时间', 'Simulation time', 's', 1],
  custom: ['自定义属性', 'Custom property', '', 2],
} as const;
export type HudSource = keyof typeof HUD_SOURCES;
export type HudPosition = { x: number; y: number };
export type HudReading = HudPosition & {
  id: string;
  source: HudSource;
  label: string;
  path: string;
  unit: string;
  sourceUnit?: string;
  displayUnit?: string;
  precision: number;
  fontSize: number;
  color?: string;
};
export type HudLayout = { version: 1; width: number; height: number; readings: HudReading[] };

export function hudSourceName(source: HudSource): string {
  const [zh, en] = HUD_SOURCES[source];
  return uiText(zh, en);
}

export function hudReadingName(reading: HudReading): string {
  return reading.label.trim() || (reading.source === 'custom' && reading.path.trim()) || hudSourceName(reading.source);
}

export function newHudReading(id: string, source: HudSource, x: number, y: number, fontSize = 14): HudReading {
  return { id, source, x, y, fontSize, label: '', path: '', unit: '', precision: HUD_SOURCES[source][3] };
}

export function defaultHudLayout(): HudLayout {
  return { version: 1, width: 310, height: 214, readings: [
    newHudReading('roll', 'roll', 25, 9, 15),
    newHudReading('pitch', 'pitch', 50, 9, 15),
    newHudReading('heading', 'heading', 75, 9, 15),
    newHudReading('airspeed', 'airspeed', 13, 93),
    newHudReading('altitude', 'altitude', 36.5, 93),
    newHudReading('groundSpeed', 'groundSpeed', 60, 93),
    newHudReading('verticalSpeed', 'verticalSpeed', 86, 93),
  ] };
}

const numeric = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
export const clampHudValue = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const bounded = (value: unknown, min: number, max: number, fallback: number) =>
  numeric(value) ? clampHudValue(value, min, max) : fallback;

export function decodeHudLayout(input: unknown): HudLayout {
  const defaults = defaultHudLayout();
  if (!input || typeof input !== 'object') return defaults;
  const data = input as Partial<HudLayout>;
  if (data.version !== 1 || !Array.isArray(data.readings)) return defaults;
  const seen = new Set<string>();
  const readings = data.readings.flatMap(raw => {
    if (!raw || typeof raw.id !== 'string' || !raw.id || seen.has(raw.id)
      || !Object.hasOwnProperty.call(HUD_SOURCES, raw.source)) return [];
    seen.add(raw.id);
    return [{
      id: raw.id, source: raw.source,
      label: typeof raw.label === 'string' ? raw.label.slice(0, 80) : '',
      path: typeof raw.path === 'string' ? raw.path.slice(0, 200) : '',
      unit: typeof raw.unit === 'string' ? raw.unit.slice(0, 16) : '',
      sourceUnit: typeof raw.sourceUnit === 'string' ? raw.sourceUnit.slice(0, 16) : undefined,
      displayUnit: typeof raw.displayUnit === 'string' ? raw.displayUnit.slice(0, 16) : undefined,
      x: bounded(raw.x, 0, 100, 50), y: bounded(raw.y, 0, 100, 50),
      precision: Math.round(bounded(raw.precision, 0, 6, HUD_SOURCES[raw.source][3])),
      fontSize: bounded(raw.fontSize, HUD_MIN_FONT, HUD_MAX_FONT, 14),
      color: typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color.toLowerCase() : undefined,
    }];
  });
  return { version: 1, width: bounded(data.width, HUD_MIN_WIDTH, HUD_MAX_WIDTH, defaults.width),
    height: bounded(data.height, HUD_MIN_HEIGHT, HUD_MAX_HEIGHT, defaults.height), readings };
}

export function loadHudLayout(): HudLayout {
  try { return decodeHudLayout(JSON.parse(modelStorage.getItem(HUD_LAYOUT_KEY) || 'null')); }
  catch { return defaultHudLayout(); }
}

export function decodeHudPosition(input: unknown): HudPosition {
  const position = input as Partial<HudPosition> | null;
  return { x: numeric(position?.x) ? position.x : 0, y: numeric(position?.y) ? position.y : 0 };
}

export function loadHudPosition(): HudPosition {
  try { return decodeHudPosition(JSON.parse(modelStorage.getItem('jsbsim-hud-position') || '{}')); }
  catch { return { x: 0, y: 0 }; }
}

export const hudPropertyPath = (path: string) => sceneCustomPath('/' + path.trim().replace(/^\/+/, ''));
export const hudMonitorKeys = (layout: HudLayout) => [...new Set(layout.readings
  .filter(reading => reading.source === 'custom').map(reading => hudPropertyPath(reading.path)).filter(Boolean))];

export function readHudTelemetry(telemetry: Telemetry | null, instance: string) {
  const fields = telemetry as Record<string, unknown> | null;
  const properties: Record<string, number> = Object.create(null);
  for (const [path, value] of Object.entries(fields ?? {})) {
    const absolute = '/' + path.replace(/^\/+/, '');
    const owner = /^\/(\d+)\/jsbsim(?:\[0\])?\//.exec(absolute)?.[1];
    if (numeric(value) && (owner === undefined || Number(owner) === Number(instance))) properties[canonicalMonitorProperty(absolute)] = value;
  }

  const read = (...keys: string[]) => keys.map(key => properties[key]).find(numeric) ?? null;
  const compact = (key: string, index: number): number | null => {
    const values = fields?.[key];
    return Array.isArray(values) && numeric(values[index]) ? values[index] : null;
  };
  const scaled = (value: number | null, factor: number) => value === null ? null : value * factor;
  const deg = 180 / Math.PI;
  const feetPerMetre = 1 / .3048;
  const knotsPerMetrePerSecond = 3600 / 1852;
  const feetPerMinutePerMetrePerSecond = feetPerMetre * 60;
  const north = compact('vel', 0), east = compact('vel', 1);
  const heading = read('yaw_deg', 'heading_deg', 'yaw', 'attitude/psi-deg', 'attitude/heading-deg')
    ?? scaled(read('attitude/psi-rad') ?? compact('att', 2), deg);
  return {
    properties,
    values: {
      roll: read('roll_deg', 'roll', 'attitude/phi-deg') ?? scaled(read('attitude/phi-rad') ?? compact('att', 0), deg),
      pitch: read('pitch_deg', 'pitch', 'attitude/theta-deg') ?? scaled(read('attitude/theta-rad') ?? compact('att', 1), deg),
      heading: heading === null ? null : ((heading % 360) + 360) % 360,
      altitude: read('position/h-sl-ft') ?? scaled(read('altitude_m', 'position/h-sl-meters') ?? compact('pos', 2), feetPerMetre),
      airspeed: read('velocities/vtrue-kts', 'velocities/vc-kts')
        ?? scaled(read('airspeed_mps', 'vc'), knotsPerMetrePerSecond),
      groundSpeed: read('velocities/vg-kts', 'velocities/groundspeed-kts')
        ?? scaled(read('groundspeed_mps') ?? (north === null || east === null ? null : Math.hypot(north, east)), knotsPerMetrePerSecond),
      verticalSpeed: read('vertical_speed_fpm') ?? scaled(read('vertical_speed_mps'), feetPerMinutePerMetrePerSecond)
        ?? scaled(read('velocities/v-down-fps'), -60)
        ?? scaled(read('velocities/v-down-mps') ?? compact('vel', 2), -feetPerMinutePerMetrePerSecond),
      time: read('t', 'timestamp', HUD_SIM_TIME_PROPERTY),
    },
  };
}

export function hudReadingUnits(reading: HudReading) {
  const custom = reading.source === 'custom';
  const originalLabel = HUD_SOURCES[reading.source][2];
  const binding = { key: custom ? reading.path : '', label: reading.label,
    unit: custom ? undefined : originalLabel, sourceUnit: custom ? reading.sourceUnit : undefined,
    displayUnit: reading.displayUnit };
  const units = signalUnits(binding);
  const targetLabel = units.group?.units.find(unit => unit.id === units.target)?.label ?? '';
  const unit = custom && reading.unit && !reading.sourceUnit && !reading.displayUnit ? reading.unit
    : units.target === 'norm' ? ''
    : !custom && units.target === units.source ? originalLabel : targetLabel;
  return { ...units, binding, unit };
}

export function formatHudReading(reading: HudReading, value: number | null) {
  if (!numeric(value)) return { text: '—', unit: '' };
  const units = hudReadingUnits(reading);
  const converted = convertSignalValue(value, units.binding);
  if (!numeric(converted)) return { text: '—', unit: '' };
  const precision = reading.precision;
  const headingInDegrees = reading.source === 'heading' && units.target === 'deg';
  const rounded = headingInDegrees && Number(converted.toFixed(precision)) >= 360 ? 0 : converted;
  let text = Math.abs(rounded) >= 1e8 ? rounded.toExponential(precision) : rounded.toFixed(precision);
  if (headingInDegrees) text = text.padStart(precision ? precision + 4 : 3, '0');
  else if (converted > 0 && ['roll', 'pitch', 'verticalSpeed'].includes(reading.source)) text = '+' + text;
  return { text: text.replace(/^-/, '−'), unit: units.unit };
}
