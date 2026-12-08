import type { Node } from '@xyflow/react';
import type { AircraftNode } from '../types';

// The installed environment model reads these existing JSBSim properties.
export const EARTH_FIELD_PROPERTIES = {
  gravity: 'sensor/imu/accelerometer-high-precision',
  magnetic: 'sensor/imu/magnetometer-high-precision',
} as const;
type EarthFieldProperty = typeof EARTH_FIELD_PROPERTIES[keyof typeof EARTH_FIELD_PROPERTIES];

export interface SystemPropertyDefinition {
  name: string;
  attrs?: Record<string, string>;
}

export function systemPropertyDefinitions(value: unknown): SystemPropertyDefinition[] {
  if (typeof value !== 'string') return [];
  try {
    const definitions = JSON.parse(value);
    return Array.isArray(definitions) ? definitions.filter(entry => typeof entry?.name === 'string') : [];
  } catch {
    return [];
  }
}

export function sensorComponentKind(
  component: { itemType?: unknown; outputSignal?: unknown } | undefined,
): 'accelerometer' | 'magnetometer' | undefined {
  if (component?.itemType === 'accelerometer' || component?.itemType === 'magnetometer') {
    return component.itemType;
  }
  // MorphQuad runs its compass error model in generic sensor blocks after
  // rotating the shared field from the environment into body axes.
  if (component?.itemType === 'sensor' && typeof component.outputSignal === 'string' &&
      /^\/?sensor\/imu\/mag[XYZ]_body_nT$/.test(component.outputSignal)) {
    return 'magnetometer';
  }
}

export function accelerometerErrorModel(nodes: readonly Node[], component: Node['data'] | undefined) {
  if (component?.itemType !== 'accelerometer' || typeof component.outputSignal !== 'string') return;
  const rawOutput = component.outputSignal.replace(/^\//, '');
  const match = /^(sensor\/imu\/accel[XYZ])_true_fps2$/.exec(rawOutput);
  if (!match) return;

  // The IMU converts the ideal acceleration to m/s² before applying its errors.
  const siOutput = `${match[1]}_true_mps2`;
  const bodyOutput = `${match[1]}_body_mps2`;
  const produces = (node: Node, signal: string) => node.data.kind === 'component' &&
    typeof node.data.outputSignal === 'string' && node.data.outputSignal.replace(/^\//, '') === signal;
  const reads = (node: Node, signal: string) => Array.isArray(node.data.inputs) &&
    node.data.inputs.some(input => typeof input === 'string' && input.replace(/^\//, '') === signal);
  const converters = nodes.filter(node => produces(node, siOutput));
  if (converters.length !== 1 || !reads(converters[0], rawOutput)) return;
  const models = nodes.filter(node => produces(node, bodyOutput));
  if (models.length === 1 && models[0].data.itemType === 'sensor' && reads(models[0], siOutput)) return models[0];
}

export function earthFieldSetting(nodes: readonly AircraftNode[], property: EarthFieldProperty) {
  const matches = nodes.flatMap(node => {
    if (node.data.componentType !== 'system') return [];
    const definitions = systemPropertyDefinitions(node.data.params.propertyDefinitions);
    const definition = definitions.find(entry => entry.name === property && entry.attrs?.value !== undefined);
    return definition ? [{ node, definitions, enabled: Number(definition.attrs?.value) !== 0 }] : [];
  });
  return matches.length === 1 ? matches[0] : undefined;
}
