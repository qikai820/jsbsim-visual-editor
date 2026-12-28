import pack from './parts/sensors.parts.json';
import type { Offset } from './assembly';
import { Quaternion, Vector3 } from 'three';
export const sensorPack = pack;
export type Device = 'camera' | 'lidar' | 'gps';
export type Sensor = { kind: 'sensor'; device: Device; params: Record<string, number> };
export const sensorDef = (device: Device) => pack.parts.find((x) => x.kind === device)!;
export const sensorFields: Record<string, [string, string, number, number, number]> = {
  mass_g: ['质量', 'g', 0.1, 50000, 0.1],
  width_mm: ['宽度', 'mm', 1, 1000, 0.1],
  depth_mm: ['深度', 'mm', 1, 1000, 0.1],
  height_mm: ['高度', 'mm', 1, 1000, 0.1],
  diameter_mm: ['直径', 'mm', 1, 1000, 0.1],
  rate_hz: ['更新率', 'Hz', 0.1, 1000, 0.1],
  hfov_deg: ['水平视场', '°', 1, 360, 0.1],
  vfov_deg: ['垂直视场', '°', 1, 175, 0.1],
  min_elevation_deg: ['下界角', '°', -89, 89, 0.1],
  max_elevation_deg: ['上界角', '°', -89, 89, 0.1],
  near_m: ['盲区', 'm', 0, 500, 0.01],
  range_m: ['量程', 'm', 0.01, 5000, 0.01],
  points_s: ['点频', '点/s', 1, 100000000, 1],
  width_px: ['图像宽', 'px', 1, 32768, 1],
  height_px: ['图像高', 'px', 1, 32768, 1],
  cep_m: ['水平 CEP', 'm', 0, 1000, 0.01],
  baud: ['波特率', 'Bd', 1, 10000000, 1],
};
export function makeSensor(device: Device): Sensor {
  const d = sensorDef(device);
  const params: Record<string, number> = { mass_g: d.mass_g };
  for (const [k, value] of Object.entries(d.parameters)) if (typeof value === 'number') params[k] = value;
  return { kind: 'sensor', device, params };
}
export function validateSensor(s: Sensor) {
  if (!sensorDef(s.device) || !s.params || Array.isArray(s.params)) throw Error('传感器型号无效');
  const fields = Object.keys(makeSensor(s.device).params);
  if (Object.keys(s.params).length !== fields.length) throw Error('传感器参数不完整');
  for (const k of fields) {
    const [label, unit, min, high, step] = sensorFields[k],
      max = k === 'hfov_deg' && s.device === 'camera' ? 175 : high,
      v = s.params[k];
    if (!Number.isFinite(v) || v < min || v > max || Math.abs(Math.round(v / step) - v / step) > 1e-6)
      throw Error(label + '范围 ' + min + '–' + max + ' ' + unit + '，步长 ' + step);
  }
  if (s.device === 'lidar') {
    if (s.params.min_elevation_deg >= s.params.max_elevation_deg) throw Error('下界角必须小于上界角');
    if (s.params.near_m >= s.params.range_m) throw Error('盲区必须小于量程');
  }
}
export function sensorSize({ params: p }: Sensor): Offset {
  return [p.width_mm ?? p.diameter_mm, p.depth_mm ?? p.diameter_mm, p.height_mm];
}
// Project each principal moment onto the aircraft forward, right, down axes.
export function sensorMoments(s: Sensor, q: Quaternion): Offset {
  const [w, d, h] = sensorSize(s),
    m = s.params.mass_g / 1e9;
  const diagonal =
    s.device === 'gps'
      ? [((3 * w * w) / 4 + h * h) / 12, ((3 * w * w) / 4 + h * h) / 12, (w * w) / 8]
      : [(d * d + h * h) / 12, (w * w + h * h) / 12, (w * w + d * d) / 12];
  const inv = q.clone().invert();
  return [
    [0, 1, 0],
    [1, 0, 0],
    [0, 0, -1],
  ].map((a) => {
    const u = new Vector3(...a).applyQuaternion(inv).toArray();
    return m * diagonal.reduce((v, x, i) => v + x * u[i] ** 2, 0);
  }) as Offset;
}
export function initialSensorPosition(device: Device, n: number): Offset {
  const [x, y, z] = device === 'camera' ? [0, 108, 0] : device === 'lidar' ? [0, 0, 118] : [-68, 0, 62];
  return [x + (n % 2 ? 1 : -1) * Math.ceil(n / 2) * (device === 'camera' ? 32 : 75), y, z];
}
