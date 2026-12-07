import type { Edge, Node } from '@xyflow/react';
import type { AircraftNodeData } from '../types';
import { AIRCRAFT_PROPERTY_INPUT, AIRCRAFT_PROPERTY_OUTPUT } from './componentDefs';
import { hilActuatorMappings } from './hilLatencyProbe';
import { getPwmCaptureChannels } from './pwmCaptureConfig';
import { normalizeSignalPath } from './signalIndex';
import { collectPropertyNodes, extractInputSignals, type ChannelItem } from './signalGraph';

interface PropertyInput {
  handle: string;
  paths: Set<string>;
}

interface PropertyAccess {
  inputs: PropertyInput[];
  writes: Set<string>;
  outputHandle?: string;
}

const moduleOutputs = { system: 'system', flight_control: 'fcs', aero_coefficients: 'aero' } as const;

function readArray<T extends object>(value: unknown): T[] {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed.filter(item => item && typeof item === 'object') : [];
  } catch {
    return [];
  }
}

interface SwitchField {
  value?: string;
  attrs?: { value?: string };
  repeated?: SwitchField[];
  children?: SwitchField[];
}

function switchInputs(field?: SwitchField): string[] {
  if (!field) return [];
  const operands = String(field.value ?? '').split('\n').flatMap(line => {
    const match = line.trim().match(/^(\S+)\s+(?:[lg][et]|eq|ne|[<>]=?|[=!]=)\s+(\S+)$/i);
    return match ? match.slice(1) : [];
  });
  return [field.attrs?.value || '', ...operands, ...readArray<SwitchField>(field.children).flatMap(switchInputs),
    ...readArray<SwitchField>(field.repeated).flatMap(switchInputs)];
}

function moduleAccess(params: AircraftNodeData['params'], outputHandle: string): PropertyAccess {
  const reads = new Set<string>();
  const writes = new Set<string>();
  const channels = readArray<{ items?: ChannelItem[]; disabled?: boolean }>(params.channels);
  const items = [
    ...readArray<ChannelItem>(params.topLevelItems),
    ...channels.filter(channel => !channel.disabled).flatMap(channel => readArray<ChannelItem>(channel.items)),
    ...readArray<ChannelItem>(params.coefficients).map(item => ({ ...item, type: 'function' })),
  ];
  for (const item of items) {
    if (item.disabled) continue;
    const inputs = extractInputSignals(item);
    const props = item.componentProps || {};
    if (item.type !== 'function' && item.type !== 'fcs_function') {
      inputs.push(...collectPropertyNodes(item.expression).map(property => property.name));
    }
    for (const key of ['gain', 'trigger', 'kp', 'ki', 'kd', 'delay', 'clipto_min', 'clipto_max', 'rate_limit', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6']) {
      const field = props[key];
      if (field?.value) inputs.push(field.value);
      if (Array.isArray(field?.repeated)) inputs.push(...field.repeated.map((value: { value: string }) => value.value));
    }
    if (Array.isArray(props.gains)) inputs.push(...props.gains);
    if (item.type === 'switch') inputs.push(...switchInputs(props.default), ...switchInputs(props.test));
    for (const input of inputs) {
      const path = normalizeSignalPath(input);
      if (path && !writes.has(path)) reads.add(path);
    }

    // FCS components publish to their name as well as any explicit <output>.
    // A standalone <function> uses its property name directly.
    const name = String(item.name || '');
    const outputName = item.type === 'function' ? name.replace(/\s/g, '-')
      : name.includes('/') || !name ? name : `fcs/${name.toLowerCase().replace(/\s/g, '-')}`;
    const output = props.output;
    const repeated = readArray<{ value?: string }>(output?.repeated);
    for (const value of [outputName, item.output, output?.value, ...repeated.map(entry => entry.value)]) {
      const path = normalizeSignalPath(value);
      if (path) writes.add(path);
    }
  }
  // A top-level <property> initializes a value without producing a signal.
  return { inputs: [{ handle: AIRCRAFT_PROPERTY_INPUT.id, paths: reads }], writes, outputHandle };
}

function propertyList(value: unknown): string[] {
  const entries = Array.isArray(value) ? value.map(entry => typeof entry === 'object' ? entry?.name : entry)
    : String(value ?? '').split(',');
  return entries.map(entry => typeof entry === 'string' ? entry.trim() : '').filter(Boolean);
}

function outputInputs(params: AircraftNodeData['params']): PropertyInput[] {
  const properties = propertyList(params.properties);
  const mapped = (key: string, index: number) => String(params[key] ?? '').trim() || properties[index];
  switch (params.type) {
    case 'NONE': return [];
    case 'HIL_SENSOR': {
      const keys = ['hil_imu_accel_x', 'hil_imu_accel_y', 'hil_imu_accel_z',
        'hil_imu_gyro_x', 'hil_imu_gyro_y', 'hil_imu_gyro_z', 'hil_imu_mag_x', 'hil_imu_mag_y', 'hil_imu_mag_z',
        'hil_pressure_abs', 'hil_pressure_diff', 'hil_pressure_alt'];
      const channels = keys.map(mapped);
      const slots = channels.every(Boolean) ? [...channels, mapped('hil_temperature', 12)] : properties;
      // Keep the MAVLink slot groups on their existing card inputs even when
      // a model uses its own property names or combines sensors in one system.
      return [
        input('imu', slots.slice(0, 6)),
        input('mag', slots.slice(6, 9)),
        input('barometer', slots.slice(9, 13)),
      ];
    }
    case 'HIL_GPS': {
      const keys = ['hil_gps_lat', 'hil_gps_lon', 'hil_gps_alt', 'hil_gps_vn', 'hil_gps_ve', 'hil_gps_vd'];
      const offset = properties.length >= 8 ? 2 : 0;
      const channels = keys.map((key, index) => mapped(key, index < 3 ? index : index + offset));
      const slots = offset ? [...channels.slice(0, 3), ...properties.slice(3, 5), ...channels.slice(3)] : channels;
      return [input('gps', channels.every(Boolean) ? slots : properties)];
    }
    case 'VIZTRA_UDP_JSON':
    case 'VIZTRA_UDP_QGC': return [input('viztra', ['viztra_north', 'viztra_east', 'viztra_down'].map(mapped))];
    default: return [input(AIRCRAFT_PROPERTY_INPUT.id, properties)];
  }
}

function fieldProperties(xml: unknown): string[] {
  if (typeof xml !== 'string' || !xml.trim() || typeof DOMParser === 'undefined') return [];
  const doc = new DOMParser().parseFromString(`<fields>${xml}</fields>`, 'application/xml');
  if (doc.querySelector('parsererror')) return [];
  return [...doc.documentElement.children].filter(element => element.tagName === 'field')
    .map(element => element.getAttribute('property') || '');
}

function paths(values: string[]) {
  return new Set(values.map(normalizeSignalPath).filter(Boolean));
}

function input(handle: string, values: string[]): PropertyInput {
  return { handle, paths: paths(values) };
}

function readMappings(data: AircraftNodeData): PropertyAccess | null {
  const { componentType, params } = data;
  const empty = { inputs: [], writes: new Set<string>() };
  switch (componentType) {
    case 'system':
    case 'flight_control':
    case 'aero_coefficients': return moduleAccess(params, moduleOutputs[componentType]);
    case 'input': {
      const mappings = hilActuatorMappings(data);
      return mappings ? { ...empty, writes: paths(mappings), outputHandle: 'input' } : null;
    }
    case 'serial_hil': return {
      inputs: [input('imu', propertyList(params.sensor_properties)), input('gps', propertyList(params.gps_properties))],
      writes: paths(hilActuatorMappings(data) || []), outputHandle: 'actuators',
    };
    case 'pwm_capture': {
      try {
        return { ...empty, writes: paths(getPwmCaptureChannels(params).map(channel => channel.property)), outputHandle: AIRCRAFT_PROPERTY_OUTPUT.id };
      } catch {
        return null;
      }
    }
    case 'output': return { ...empty, inputs: outputInputs(params) };
    case 'uavcan': return { ...empty, inputs: [input('sensor', propertyList(params.properties))] };
    case 'serial_sensor': return { ...empty, inputs: [input('sensor', fieldProperties(params.fields_xml))] };
    default: return null;
  }
}

const accessByData = new WeakMap<AircraftNodeData, PropertyAccess | null>();

function propertyAccess(data: AircraftNodeData): PropertyAccess | null {
  const cached = accessByData.get(data);
  if (cached !== undefined) return cached;

  const access = data.params.disabled ? null : readMappings(data);
  accessByData.set(data, access);
  return access;
}

/** Group matching properties by source module and destination port. */
export function aircraftPropertyEdges(nodes: Node<AircraftNodeData>[], existing: Edge[] = []): Edge[] {
  const access = nodes.filter(node => !node.hidden).flatMap(node => {
    const properties = propertyAccess(node.data);
    return properties ? [{ id: node.id, ...properties }] : [];
  });
  const writers = new Map<string, typeof access>();
  for (const source of access) {
    for (const path of source.writes) {
      const matches = writers.get(path);
      if (matches) matches.push(source);
      else writers.set(path, [source]);
    }
  }

  const edgeId = (source: string, target: string) => `property:${encodeURIComponent(source)}:${encodeURIComponent(target)}`;
  const portKey = (source: string, target: string, handle: string | null | undefined) => JSON.stringify([source, target, handle]);
  const connected = new Set(existing.map(edge => portKey(edge.source, edge.target, edge.targetHandle)));
  const edges: Edge[] = [];
  for (const target of access) {
    for (const { handle: targetHandle, paths } of target.inputs) {
      const incoming = new Map<string, { handle: string; paths: string[] }>();
      for (const path of paths) {
        for (const source of writers.get(path) || []) {
          if (source.id === target.id || !source.outputHandle) continue;
          const connection = incoming.get(source.id);
          if (connection) connection.paths.push(path);
          else incoming.set(source.id, { handle: source.outputHandle, paths: [path] });
        }
      }
      for (const [source, { handle, paths }] of incoming) {
        if (connected.has(portKey(source, target.id, targetHandle))) continue;
        const id = edgeId(source, target.id) + (target.inputs.length > 1 ? `:${targetHandle}` : '');
        edges.push({
          id, source, sourceHandle: handle, target: target.id, targetHandle,
          type: 'smoothstep', selectable: false, deletable: false, data: { propertyPaths: paths.sort() },
        });
      }
    }
  }
  return edges;
}
