import { create } from 'zustand';
import { detachStructure } from '../urdf/session';
import { synchronizeTablePatch } from '../sim/runtimeTables';
import { trackRuntimeDraftParameters } from '../sim/runtimeTuningOrigin';
import { withoutLegacyForwarders, removeLegacyForwarderXml } from '../utils/legacyForwarder';
import { restoreHilTransport } from '../utils/restoreHilTransport';
import { useSignalMonitorStore } from './signalMonitorStore';
import {
  applyNodeChanges, applyEdgeChanges, addEdge,
  type Node, type Edge, type OnNodesChange, type OnEdgesChange, type Connection,
} from '@xyflow/react';
import { AircraftNodeData, AircraftProjectInfo, ComponentType, ProjectXmlFile, SubFile, SubFileType } from '../types';
import { getComponentDef } from '../utils/componentDefs';
import { aircraftOutlineSize, aircraftInputs, hilInterface, AIRCRAFT_PIN_REACH } from '../utils/componentPresentation';
import type { ModelProject } from '../utils/modelChanges';
import { defaultPwmCaptureChannel, getPwmCaptureChannels, PWM_CAPTURE_DEVICES } from '../utils/pwmCaptureConfig';
import { applyEditorLayout, type EditorLayout } from '../utils/editorLayout';
import { systemOutputProperties } from '../utils/serialSensorXml';

interface FlowState {
  nodes: Node<AircraftNodeData>[];
  edges: Edge[];
  aircraft: AircraftProjectInfo;
  selectedNodeId: string | null;
  subFiles: SubFile[];
  xmlFiles: ProjectXmlFile[];
  xmlEditBaseline: ModelProject | null;
  editingSubFileId: string | null;
  focusedNodeId: string | null;

  onNodesChange: OnNodesChange;
  onEdgesChange: OnEdgesChange;
  onConnect: (connection: Connection) => void;
  updateEdgeData: (id: string, patch: Record<string, any>) => void;
  addNode: (type: ComponentType, position: { x: number; y: number }) => void;
  removeNode: (id: string) => void;
  updateNodeParams: (id: string, params: Record<string, any>, options?: { draftOnly?: boolean }) => void;
  updateNodesParams: (edits: ReadonlyMap<string, Record<string, any>>, options?: { draftOnly?: boolean }) => void;
  setSelectedNode: (id: string | null) => void;
  setFocusedNodeId: (id: string | null) => void;
  setAircraft: (aircraft: AircraftProjectInfo) => void;
  loadProject: (data: { nodes: Node<AircraftNodeData>[]; edges: Edge[]; aircraft: any; subFiles?: SubFile[]; xmlFiles?: ProjectXmlFile[]; xmlEditBaseline?: ModelProject; preserveLayout?: boolean; editorLayout?: EditorLayout }) => void;
  restoreModelContent: (data: ModelProject) => void;
  clearAll: () => void;
  restoreLayout: () => void;

  addSubFile: (fileType: SubFileType, fileName: string) => void;
  removeSubFile: (id: string) => void;
  updateSubFile: (id: string, data: Partial<SubFile>) => void;
  setEditingSubFile: (id: string | null) => void;
}

let nodeCounter = 0;
let subFileCounter = 0;

export function resolveNodeOwnedPath(node: Node<AircraftNodeData> | undefined): string {
  if (!node) return '';
  const type = node.data.componentType;
  if (!['system', 'flight_control', 'engine', 'propeller'].includes(type)) return '';
  const params = node.data.params || {};
  let raw = String(params.referencePath || params._source_file || params.file || '').trim();
  // A parsed inline module already belongs to the main XML. Legacy name-based
  // recovery must not turn opening it into a new external file reference.
  if (!raw && params.source?.category === 'main' && params.source?.path) return '';
  // v2 cached projects expanded referenced files but discarded their `file`
  // attribute. Recover the well-known F450 module ownership from the module
  // identity so editing an old cached sensor cannot fall back to F450.xml.
  if (!raw && (type === 'system' || type === 'flight_control')) {
    const identity = `${node.data.label || ''} ${params.name || ''}`.toLowerCase();
    if (identity.includes('sensor') && identity.includes('imu')) raw = 'SensorImu.xml';
    else if (identity.includes('sensor') && (identity.includes('baro') || identity.includes('barometer'))) raw = 'SensorBaro.xml';
    else if (identity.includes('sensor') && identity.includes('gps')) raw = 'SensorGps.xml';
    else if (identity.includes('effectors')) raw = 'Effectors.xml';
    else if (type === 'flight_control' && (identity.includes('fcs') || identity.includes('flight'))) raw = 'FlightControl.xml';
  }
  if (!raw) return '';
  const withExt = raw.toLowerCase().endsWith('.xml') ? raw : `${raw}.xml`;
  return withExt.includes('/') ? withExt
    : type === 'system' || type === 'flight_control' ? `systems/${withExt}` : `engine/${withExt}`;
}

function normalizeNodeOwnership(node: Node<AircraftNodeData>, xmlFiles: ReadonlyMap<string, ProjectXmlFile>): Node<AircraftNodeData> {
  const type = node.data.componentType;
  const path = resolveNodeOwnedPath(node);
  if (!path) return node;
  const params = node.data.params || {};
  const category = type === 'system' || type === 'flight_control' ? 'system' : 'engine';
  const fileName = path.split('/').pop()?.replace(/\.xml$/i, '') || '';
  let label = node.data.label;
  if (type === 'system') {
    const file = xmlFiles.get(path);
    const xml = file?.currentXml || file?.originalXml;
    if (xml) {
      const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
      if (root.localName === 'system') label = root.getAttribute('name')?.trim() || label;
    }
  }
  return {
    ...node,
    data: {
      ...node.data,
      label,
      params: {
        ...params,
        file: params.file || fileName,
        _source_file: params._source_file || fileName,
        referencePath: path,
        source: { fileId: `${category}:${path}`, path, category },
      },
    },
  };
}

// Convert aircraft's physical coordinates into a compact display layout while
// retaining their relative arrangement.  A minimum grid spacing prevents the
// scaled coordinates from making cards overlap.
function compactDisplayNodes(nodes: Node<AircraftNodeData>[]): Node<AircraftNodeData>[] {
  if (nodes.length < 2) return nodes;
  const toInches = (value: unknown, unit: string) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return null;
    switch (unit.toUpperCase()) {
      case 'M': case 'MTR': return number * 39.3701;
      case 'CM': return number * 0.393701;
      case 'FT': return number * 12;
      default: return number;
    }
  };
  const located: { node: Node<AircraftNodeData>; physicalX: number; physicalY: number }[] = [];
  const unlocated: Node<AircraftNodeData>[] = [];
  for (const node of nodes) {
    const location = node.data.params?.location || node.data.params?.cg;
    const unit = String(location?.unit || 'IN');
    const physicalX = toInches(location?.x, unit);
    const physicalY = toInches(location?.y, unit);
    if (physicalX !== null && physicalY !== null) located.push({ node, physicalX, physicalY });
    else unlocated.push(node);
  }

  const physicalXs = located.map(item => item.physicalX);
  const physicalYs = located.map(item => item.physicalY);
  const minPhysicalX = Math.min(...physicalXs), maxPhysicalX = Math.max(...physicalXs);
  const minPhysicalY = Math.min(...physicalYs), maxPhysicalY = Math.max(...physicalYs);
  const spanForward = Math.max(1, maxPhysicalX - minPhysicalX);
  const spanLateral = Math.max(1, maxPhysicalY - minPhysicalY);
  // One scale is applied to both axes: large aircraft shrink, small aircraft
  // grow only enough to remain legible, and X/Y proportions stay truthful.
  const scale = Math.min(820 / spanLateral, 560 / spanForward);
  const sorted = located.length ? located.map(item => ({
    node: item.node,
    x: 80 + (item.physicalY - minPhysicalY) * scale,
    // A propeller/thruster is mounted at the same physical point as its
    // engine.  Draw its card just ahead of the engine so the shared x/y
    // remains apparent without stacking both cards on top of each other.
    y: 60 + (maxPhysicalX - item.physicalX) * scale
      - (item.node.data.componentType === 'propeller' ? 145 : 0),
  })).sort((a, b) => a.y - b.y || a.x - b.x) : nodes.map(node => ({ node, ...node.position }));
  // Keep the uniformly scaled X/Y placement.  Only cards whose rectangles
  // actually overlap are nudged to the nearest free point around their
  // physical location; this avoids converting the aircraft into a row/grid.
  const gap = 14;
  // Side pins and the heading/metrics share the same vertical space.
  function cardBounds(node: Node<AircraftNodeData>) {
    const def = getComponentDef(node.data.componentType);
    const inputs = def ? aircraftInputs(def, node.data.params.type).length : 0;
    const outputs = def?.outputs.length || 0;
    const hil = !!hilInterface(node.data);
    const { width, height } = aircraftOutlineSize(node.data.componentType, inputs, outputs, hil);
    // All three display modes share positions. The original card has a 28px
    // heading, up to four 16px field rows and an optional transport badge.
    const originalRows = Math.min(4, Object.keys(def?.params || {}).length);
    const originalHeight = 41 + originalRows * 16 + (hil ? 20 : 0);
    return {
      left: inputs ? -AIRCRAFT_PIN_REACH : 0,
      right: width + (outputs ? AIRCRAFT_PIN_REACH : 0),
      height: Math.max(height, originalHeight),
    };
  }
  const placed: { left: number; right: number; top: number; bottom: number }[] = [];
  const positions = new Map<string, { x: number; y: number }>();
  for (const current of sorted) {
    const bounds = cardBounds(current.node);
    const overlaps = (x: number, y: number) => placed.some(other =>
      x + bounds.left < other.right + gap && x + bounds.right + gap > other.left &&
      y < other.bottom + gap && y + bounds.height + gap > other.top);
    const baseX = current.x, baseY = current.y;
    let x = baseX, y = baseY;
    for (let step = 1; overlaps(x, y); step++) {
      if (step > 48) {
        y = Math.max(...placed.map(other => other.bottom)) + gap;
        break;
      }
      const ring = Math.ceil(step / 8);
      const angle = (step % 8) * Math.PI / 4;
      x = Math.max(20, baseX + Math.cos(angle) * ring * 58);
      y = Math.max(20, baseY + Math.sin(angle) * ring * 45);
    }
    placed.push({ left: x + bounds.left, right: x + bounds.right, top: y, bottom: y + bounds.height });
    positions.set(current.node.id, { x, y });
  }
  if (located.length && unlocated.length) {
    const right = Math.max(...placed.map(item => item.right)) + gap;
    const cards = unlocated.map(node => ({ node, ...cardBounds(node) }));
    const columnStep = Math.max(...cards.filter((_, i) => i % 2 === 0).map(card => card.right - card.left)) + gap;
    let y = 60;
    for (let i = 0; i < cards.length; i += 2) {
      const row = cards.slice(i, i + 2);
      row.forEach((card, col) => positions.set(card.node.id, { x: right + col * columnStep - card.left, y }));
      y += Math.max(...row.map(card => card.height)) + gap;
    }
  }
  return nodes.map(n => ({
    ...n,
    position: positions.get(n.id)!,
  }));
}

function applyNodeParameterPatch(
  nodes: FlowState['nodes'], edges: Edge[], id: string, params: Record<string, any>, draftOnly: boolean,
): FlowState['nodes'] {
  const node = nodes.find(item => item.id === id);
  if (!node) return nodes;
  if (node.data.componentType === 'environment' && node.data.params.wind_profile?.active && !('wind_profile' in params) &&
      ['wind_north_fps', 'wind_east_fps', 'wind_down_fps'].some(key => key in params))
    params = { ...params, wind_profile: { ...node.data.params.wind_profile, active: 0 } };
  params = synchronizeTablePatch(node.data.params, params);
  const changedKeys = Object.keys(params).filter(key =>
    JSON.stringify(node.data.params?.[key]) !== JSON.stringify(params[key]));
  if (!changedKeys.length) return nodes;
  const physical = ['engine', 'propeller'].includes(node.data.componentType);
  const ownedPath = physical ? resolveNodeOwnedPath(node) : '';
  const localFields = new Set(['name','location','orient','sense','p_factor','feed','file','thruster_file','_source_file','source','referencePath','disabled','propeller_aero']);
  const shared = Object.fromEntries(changedKeys.filter(key => !localFields.has(key) && (!key.startsWith('_') || key==='_tables')).map(key=>[key,params[key]]));
  const linked = new Set(edges.filter(edge => edge.source===id || edge.target===id)
    .map(edge=>edge.source===id ? edge.target : edge.source));
  return nodes.map(n => {
    let patch: Record<string,any> = n.id===id ? params : {};
    // One referenced XML file defines every instance that uses it. Keep all
    // instance cards consistent with the file that Save will actually write.
    if (n.id!==id && ownedPath && n.data.componentType===node.data.componentType && resolveNodeOwnedPath(n)===ownedPath) patch={...shared};
    // JSBSim uses the thruster location. The engine card displays its linked
    // thruster's location as a convenience; update the real owner as well.
    if (physical && linked.has(n.id) && ['engine','propeller'].includes(n.data.componentType) && changedKeys.includes('location')) patch={...patch,location:params.location};
    const keys = Object.keys(patch);
    if (!keys.length) return n;
    const nextParams = { ...n.data.params, ...patch };
    trackRuntimeDraftParameters(n.data.params, nextParams, keys, draftOnly);
    return { ...n, data: { ...n.data, params: nextParams } };
  });
}

const batteryNodeId = 'propulsion-battery';

function makeBatteryNode(position: { x: number; y: number }): Node<AircraftNodeData> {
  return { id: batteryNodeId, type: 'aircraftComponent', position,
    data: { componentType: 'battery', label: getComponentDef('battery')!.label, params: {} } };
}

function withBatteryNode(nodes: Node<AircraftNodeData>[], aircraft: AircraftProjectInfo): Node<AircraftNodeData>[] {
  if (!aircraft.battery || nodes.some(node => node.data.componentType === 'battery')) return nodes;
  const x = Math.max(0, ...nodes.map(node => node.position.x + (node.measured?.width ?? 218))) + 32;
  const y = nodes.find(node => node.data.componentType === 'engine')?.position.y ?? 60;
  return [...nodes, makeBatteryNode({ x, y })];
}

function removeNodeModelSettings(aircraft: AircraftProjectInfo, removed: ReadonlySet<string>): AircraftProjectInfo {
  if (removed.has(batteryNodeId) && aircraft.battery) aircraft = { ...aircraft, battery: undefined };
  const pairs = aircraft.coaxialPairs;
  if (!pairs?.length || !removed.size) return aircraft;
  const remaining = pairs.filter(pair => !removed.has(pair.firstEngineId) && !removed.has(pair.secondEngineId));
  return remaining.length === pairs.length ? aircraft : { ...aircraft, coaxialPairs: remaining.length ? remaining : undefined };
}

export const useFlowStore = create<FlowState>((set, get) => ({
  nodes: [],
  edges: [],
  aircraft: { name: 'New Aircraft', version: '2.0', release: 'PRODUCTION' },
  selectedNodeId: null,
  subFiles: [],
  xmlFiles: [],
  xmlEditBaseline: null,
  editingSubFileId: null,
  focusedNodeId: null,

  onNodesChange: (changes) => {
    const state = get();
    const removed = new Set(changes.flatMap(change => change.type === 'remove' ? [change.id] : []));
    set({ nodes: applyNodeChanges(changes, state.nodes) as Node<AircraftNodeData>[],
      aircraft: removeNodeModelSettings(state.aircraft, removed) });
  },

  onEdgesChange: (changes) => {
    set({ edges: applyEdgeChanges(changes, get().edges) });
  },

  onConnect: (connection) => {
    const state = get();
    const source = state.nodes.find(n => n.id === connection.source);
    const target = state.nodes.find(n => n.id === connection.target);
    const nextEdges = addEdge({ ...connection, type: 'smoothstep', animated: true }, state.edges);

    if (source?.data.componentType === 'system' && target?.data.componentType === 'serial_sensor') {
      const file = String(source.data.params?.file || '').replace(/\.xml$/i, '');
      const logicName = file || String(source.data.params?.name || '').trim() ||
        `SerialSensorLogic_${source.id.replace(/[^A-Za-z0-9_]/g, '_')}`;
      const edges = addEdge({ ...connection, type: 'smoothstep', animated: true },
        state.edges.filter(edge => edge.target !== target.id));
      set({ edges, nodes: state.nodes.map(node => {
        if (node.id === source.id && !file) return { ...node, data: { ...node.data,
          params: { ...node.data.params, name: logicName, channels: node.data.params.channels || '[]' } } };
        if (node.id === target.id) return { ...node, data: { ...node.data,
          params: { ...node.data.params, logic_name: logicName, fields_xml: '' } } };
        return node;
      }) });
      return;
    }

    // A sensor-to-UAVCAN connection selects a standard DSDL type and copies
    // the corresponding JSBSim property mapping into the protocol node.
    if (source && target?.data.componentType === 'uavcan') {
      const sourceName = `${source.data.label || ''} ${source.data.params?.file || ''}`.toLowerCase();
      const sensorType = sourceName.includes('gps') ? 'GPS' : sourceName.includes('baro') ? 'BAROMETER' : sourceName.includes('mag') ? 'MAG' : sourceName.includes('airspeed') ? 'AIRSPEED' : 'IMU';
      const presets: Record<string, { dsdl_type: string; properties: string }> = {
        IMU: { dsdl_type: 'uavcan.si.sample.acceleration.Vector3.1.0', properties: 'sensor/imu/accelX_mps2,sensor/imu/accelY_mps2,sensor/imu/accelZ_mps2' },
        MAG: { dsdl_type: 'uavcan.si.sample.magnetic_flux_density.Vector3.1.0', properties: 'sensor/imu/magX_nT,sensor/imu/magY_nT,sensor/imu/magZ_nT' },
        BAROMETER: { dsdl_type: 'uavcan.si.sample.pressure.Scalar.1.0', properties: 'sensor/baro/pressure_hpa' },
        GPS: { dsdl_type: 'reg.udral.physics.kinematics.geodetic.PointStateVarTs.0.1', properties: 'sensor/gps/lat_rad,sensor/gps/long_rad,sensor/gps/alt_m,sensor/gps/vNorth_mps,sensor/gps/vEast_mps,sensor/gps/vDown_mps' },
        AIRSPEED: { dsdl_type: 'uavcan.si.sample.velocity.Scalar.1.0', properties: 'velocities/vc-kts' },
      };
      const preset = presets[sensorType];
      const available = new Set(systemOutputProperties(source));
      const properties = preset.properties.split(',').map(property => {
        const body = property.replace(/(sensor\/imu\/(?:accel|mag)[XYZ])_/, '$1_body_');
        return !available.has(property) && available.has(body) ? body : property;
      }).join(',');
      set({ edges: nextEdges, nodes: state.nodes.map(n => n.id === target.id ? { ...n, data: { ...n.data, params: { ...n.data.params, sensor_type: sensorType, ...preset, properties } } } : n) });
      return;
    }

    // A sensor-to-HIL connection is also a configuration action.  Copy the
    // standard sensor-module property paths into the selected protocol.
    if (source && target?.data.componentType === 'output') {
      const sourceName = `${source.data.label || ''} ${source.data.params?.file || ''}`.toLowerCase();
      const targetType = target.data.params?.type;
      const patch: Record<string, string> = {};
      if (targetType === 'HIL_SENSOR' && sourceName.includes('imu')) {
        const available = new Set(systemOutputProperties(source));
        for (const [group, unit] of [['accel', 'mps2'], ['gyro', 'rps'], ['mag', 'nT']]) {
          for (const axis of 'XYZ') {
            const key = `hil_imu_${group}_${axis.toLowerCase()}`;
            const legacy = `sensor/imu/${group}${axis}_${unit}`;
            const body = `sensor/imu/${group}${axis}_body_${unit}`;
            if (available.has(legacy) && !target.data.params.imu_rotation) patch[key] = legacy;
            else if (available.has(body)) patch[key] = body;
            else if (!target.data.params[key] && group !== 'mag') patch[key] = legacy;
          }
        }
      } else if (targetType === 'HIL_GPS' && sourceName.includes('gps')) {
        Object.assign(patch, {
          hil_gps_lat: 'sensor/gps/lat_rad',
          hil_gps_lon: 'sensor/gps/long_rad',
          hil_gps_alt: 'sensor/gps/alt_m',
          hil_gps_vn: 'sensor/gps/vNorth_mps',
          hil_gps_ve: 'sensor/gps/vEast_mps',
          hil_gps_vd: 'sensor/gps/vDown_mps',
        });
      }
      if (Object.keys(patch).length > 0) {
        set({ edges: nextEdges, nodes: state.nodes.map(n => n.id === target.id
          ? { ...n, data: { ...n.data, params: { ...n.data.params, ...patch } } }
          : n) });
        return;
      }
    }
    set({ edges: nextEdges });
  },

  updateEdgeData: (id, patch) => {
    set({ edges: get().edges.map(e => (e.id === id ? { ...e, data: { ...e.data, ...patch } } : e)) });
  },

  addNode: (type, position) => {
    if (type === 'scope') { useSignalMonitorStore.getState().addScope('main', position); return; }
    if (type === 'battery') {
      const { nodes } = get();
      const existing = nodes.find(node => node.data.componentType === 'battery');
      set({ nodes: existing ? nodes : [...nodes, makeBatteryNode(position)],
        selectedNodeId: existing?.id ?? batteryNodeId, editingSubFileId: null });
      return;
    }
    const def = getComponentDef(type);
    if (!def) return;
    // JSBSim owns one global atmosphere/wind model per FGFDMExec instance.
    // Keep the main canvas equally unambiguous instead of allowing several
    // environment cards to appear to compete for the same runtime properties.
    if (type === 'environment') {
      const existing = get().nodes.find(node => node.data.componentType === 'environment');
      if (existing) {
        set({ selectedNodeId: existing.id });
        return;
      }
    }
    const id = `node-${++nodeCounter}`;
    const params: Record<string, any> = {};
    for (const [key, paramDef] of Object.entries(def.params)) {
      params[key] = paramDef.default;
    }
    if (type === 'pwm_capture') {
      const used = new Set(get().nodes.filter(node => node.data.componentType === 'pwm_capture')
        .flatMap(node => getPwmCaptureChannels(node.data.params).map(channel => channel.device)));
      const device = PWM_CAPTURE_DEVICES.find(candidate => !used.has(candidate));
      if (!device) return;
      params.channels = [defaultPwmCaptureChannel(device, Number(device.slice(-1)))];
    }
    const newNode: Node<AircraftNodeData> = {
      id,
      type: 'aircraftComponent',
      position,
      data: {
        label: def.label,
        componentType: type,
        params,
      },
    };
    set({ nodes: [...get().nodes, newNode] });
  },

  removeNode: (id) => {
    const state = get();
    set({
      nodes: state.nodes.filter(n => n.id !== id),
      edges: state.edges.filter(e => e.source !== id && e.target !== id),
      selectedNodeId: state.selectedNodeId === id ? null : state.selectedNodeId,
      focusedNodeId: state.focusedNodeId === id ? null : state.focusedNodeId,
      aircraft: removeNodeModelSettings(state.aircraft, new Set([id])),
    });
  },

  updateNodeParams: (id, params, options) => get().updateNodesParams(new Map([[id, params]]), options),

  updateNodesParams: (edits, options) => {
    const state = get();
    let nodes = state.nodes;
    for (const [id, params] of edits) {
      nodes = applyNodeParameterPatch(nodes, state.edges, id, params, options?.draftOnly === true);
    }
    if (nodes !== state.nodes) set({ nodes });
  },

  restoreLayout: () => {
    set({ nodes: compactDisplayNodes(get().nodes) });
  },

  setSelectedNode: (id) => set({ selectedNodeId: id }),

  setFocusedNodeId: (id) => set({ focusedNodeId: id }),

  setAircraft: (aircraft) => set(state => ({ aircraft, nodes: withBatteryNode(state.nodes, aircraft) })),

  loadProject: (data) => {
    detachStructure();
    data = restoreHilTransport(data);
    data = withoutLegacyForwarders(data);
    data = { ...data, xmlFiles:data.xmlFiles?.map(file=>({...file,currentXml:removeLegacyForwarderXml(file.currentXml||file.originalXml||'')})) };
    useSignalMonitorStore.getState().load((data as any).monitoring);
    const xmlFiles = new Map(data.xmlFiles?.map(file => [file.path, file]));
    const aircraft = data.aircraft || { name: 'Loaded Aircraft', version: '2.0', release: 'PRODUCTION' };
    const ownedNodes = withBatteryNode(data.nodes.map(node => normalizeNodeOwnership(node, xmlFiles)), aircraft);
    const graph = { nodes: data.preserveLayout ? ownedNodes : compactDisplayNodes(ownedNodes), edges: data.edges };
    const canvas = data.editorLayout ? applyEditorLayout({ ...data, ...graph }, data.editorLayout) : graph;
    set({
      xmlEditBaseline: data.xmlEditBaseline || { aircraft: data.aircraft, nodes: ownedNodes, edges: data.edges, subFiles: data.subFiles || [], xmlFiles: data.xmlFiles || [] },
      ...canvas,
      aircraft,
      subFiles: data.subFiles || [],
      xmlFiles: (data as any).xmlFiles || [],
      selectedNodeId: null,
      editingSubFileId: null,
      focusedNodeId: null,
    });
    const maxId = Math.max(0, ...data.nodes.map(n => parseInt(n.id.replace('node-', '')) || 0));
    nodeCounter = maxId;
  },

  restoreModelContent: (data) => {
    data = withoutLegacyForwarders(data);
    // Restoring removed nodes/files must also reserve their IDs for future
    // additions. Keep the editor baseline and live monitoring state intact.
    nodeCounter = Math.max(nodeCounter, ...data.nodes.map(node => Number(node.id.match(/^node-(\d+)$/)?.[1]) || 0));
    subFileCounter = Math.max(subFileCounter, ...(data.subFiles || []).map(file => Number(file.id.match(/^sf-(\d+)$/)?.[1]) || 0));
    set({ ...data, nodes: withBatteryNode(data.nodes, data.aircraft), subFiles: data.subFiles || [], xmlFiles: data.xmlFiles || [],
      selectedNodeId: null, editingSubFileId: null, focusedNodeId: null });
  },

  clearAll: () => {
    detachStructure();
    useSignalMonitorStore.getState().load();
    set(state => ({ nodes: [], edges: [], selectedNodeId: null, subFiles: [], xmlFiles: [], xmlEditBaseline: null,
      editingSubFileId: null, focusedNodeId: null, aircraft: { ...state.aircraft, battery: undefined } }));
  },

  addSubFile: (fileType, fileName) => {
    const id = `sf-${++subFileCounter}`;
    const defaultData: any = { name: fileName };
    if (fileType === 'engine') {
      defaultData.engineType = 'piston';
      defaultData.maxHP = 200;
      defaultData.displacement = 360;
      defaultData.maxRPM = 2700;
      defaultData.idleRPM = 600;
    } else if (fileType === 'thruster') {
      defaultData.thrusterType = 'propeller';
      defaultData.diameter = 6.25;
      defaultData.numBlades = 2;
    } else {
      defaultData.properties = [];
    }
    const newFile: SubFile = { id, fileName, fileType, data: defaultData };
    const category = fileType === 'system' ? 'system' : fileType === 'thruster' ? 'thruster' : 'engine';
    const path = `${category === 'system' ? 'systems' : 'engine'}/${fileName.replace(/\.xml$/i, '')}.xml`;
    const xmlFile: ProjectXmlFile = { id: `${category}:${path}`, path, category, originalXml: '', currentXml: '', dirty: true };
    set({ subFiles: [...get().subFiles, newFile], xmlFiles: [...get().xmlFiles, xmlFile] });
  },

  removeSubFile: (id) => {
    set({
      subFiles: get().subFiles.filter(f => f.id !== id),
      editingSubFileId: get().editingSubFileId === id ? null : get().editingSubFileId,
    });
  },

  updateSubFile: (id, data) => {
    const state = get();
    const subFiles = state.subFiles.map(f =>
      f.id === id ? { ...f, ...data, data: { ...f.data, ...(data.data || {}) } } : f
    );
    const changed = subFiles.find(f => f.id === id);
    const xmlFiles = changed ? state.xmlFiles.map(file => {
      const path = file.path.split('/').pop()?.replace(/\.xml$/i, '');
      return path === changed.fileName.replace(/\.xml$/i, '')
        ? { ...file, dirty: true }
        : file;
    }) : state.xmlFiles;
    set({ subFiles, xmlFiles });
  },

  setEditingSubFile: (id) => set({ editingSubFileId: id, selectedNodeId: null }),
}));
