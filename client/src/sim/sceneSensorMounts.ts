import { Vector3, type Quaternion } from 'three';
import { bodyToSceneBasis, sceneAttitude } from './flightSceneState';

export type SceneSensorMount = { position: Vector3; orientation: Quaternion };
export type SceneSensorMounts = {
  camera?: SceneSensorMount & { horizontalFov: number };
  mid360?: SceneSensorMount;
};

export function readSceneSensorMounts(source: string): SceneSensorMounts {
  const root = new DOMParser().parseFromString(source, 'application/xml').documentElement;
  if (root.tagName !== 'fdm_config') return {};
  function element(name: string) {
    return [...root.children].find(child => child.tagName === name && child.getAttribute('version') === '1');
  }
  function value(sensor: Element, name: string, fallback: number, min: number, max: number): number {
    const raw = sensor.getAttribute(name);
    if (raw === null || raw === '') return fallback;
    const number = Number(raw);
    return raw.trim() && Number.isFinite(number) && number >= min && number <= max ? number : NaN;
  }
  function mount(sensor: Element | undefined): SceneSensorMount | undefined {
    if (!sensor) return undefined;
    const [x, y, z] = ['x_m', 'y_m', 'z_m'].map(name => value(sensor, name, 0, -100, 100));
    const [roll, pitch, yaw] = ['roll_deg', 'pitch_deg', 'yaw_deg'].map(name => value(sensor, name, 0, -180, 180));
    if (![x, y, z, roll, pitch, yaw].every(Number.isFinite)) return undefined;
    return { position: new Vector3(x, y, z).applyQuaternion(bodyToSceneBasis()), orientation: sceneAttitude({ roll, pitch, yaw }) };
  }
  const cameraElement = element('network_camera');
  const camera = mount(cameraElement);
  const horizontalFov = cameraElement ? value(cameraElement, 'fov_deg', 78, 10, 160) : NaN;
  return {
    camera: camera && Number.isFinite(horizontalFov) ? { ...camera, horizontalFov } : undefined,
    mid360: mount(element('mid360')),
  };
}

export function cameraVerticalFov(horizontalFov: number, aspect: number): number {
  return Math.atan(Math.tan(horizontalFov * Math.PI / 360) / aspect) * 360 / Math.PI;
}
