import DistributedDragEditor from './DistributedDragEditor';
import MovingPlatformEditor from './MovingPlatformEditor';
import WindProfileEditor from './WindProfileEditor';
import { profileFromEnvironment, windProfileEdits } from '../sim/windProfile';
import { environmentFromProject, environmentEdits } from '../sim/runtimeParameters';
import { withoutAutomaticRuntimeTuning } from '../sim/runtimeTuningOrigin';
import { useRuntimeTuningStore, refreshRuntimeSnapshot, runtimeTuningNotice, submitRuntimeEdits } from '../store/runtimeTuningStore';
import { displayNumber } from '../utils/displayNumber';
import { Fragment, memo, useEffect, useId, useState, type CSSProperties } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useFlowStore } from '../store/flowStore';
import { getComponentDef, isMid360ImuProperty } from '../utils/componentDefs';
import { aircraftComponentName, aircraftPropertyName, systemComponentTitle } from '../utils/componentPresentation';
import { useLanguage } from '../i18n';
import { getUnitOptions, convertUnit } from '../utils/unitConverter';
import type { ParamDef, ExprNode } from '../types';
import SubFileEditor from './SubFileEditor';
import FloatInput from './FloatInput';
import PropertyPanelHeader from './PropertyPanelHeader';
import AeroEditor from './AeroEditor';
import TableChart from './expression/TableChart';
import ExpressionEditor from './expression/ExpressionEditor';
import ModuleExpressionCanvas, { type ModuleExpression } from './expression/ModuleExpressionCanvas';
import SignalPathInput from './SignalPathInput';
import HilImuRotationField from './HilImuRotationField';
import PwmCaptureChannels from './PwmCaptureChannels';
import HilLatencyProbeFields from './HilLatencyProbeFields';
import { CoaxialPairPanel, PropellerAerodynamicsPanel } from './PropellerAerodynamicsPanel';
import PropulsionBatteryPanel from './PropulsionBatteryPanel';
import { SERIAL_DEVICE_LABELS } from '../utils/serialDevices';
import { hilActuatorMappings } from '../utils/hilLatencyProbe';
import { supportsPropellerAero } from '../utils/propellerAero';
import { EARTH_FIELD_PROPERTIES, earthFieldSetting } from '../utils/sensorPrecision';

const isSignalField = (key: string) =>
  key === 'property' || key === 'properties' || key === 'input' || key === 'output' ||
  key.endsWith('_properties') ||
  (key.startsWith('hil_') && !['hil_fields_updated', 'hil_sensor_id', 'hil_gps_id'].includes(key));
import { ftpListSystems, ftpListEngineCatalog, ftpListDsdl, ftpDownloadDsdl, isTauri } from '../utils/tauriApi';

const UAVCAN_SENSOR_MAPPINGS: Record<string, { labels: string[]; englishLabels: string[]; properties: string[] }> = {
  IMU: {
    labels: ['UAVCAN 加速度 X', 'UAVCAN 加速度 Y', 'UAVCAN 加速度 Z'],
    englishLabels: ['UAVCAN Acceleration X', 'UAVCAN Acceleration Y', 'UAVCAN Acceleration Z'],
    properties: ['sensor/imu/accelX_mps2', 'sensor/imu/accelY_mps2', 'sensor/imu/accelZ_mps2'],
  },
  MAG: {
    labels: ['UAVCAN 磁场 X', 'UAVCAN 磁场 Y', 'UAVCAN 磁场 Z'],
    englishLabels: ['UAVCAN Magnetic Field X', 'UAVCAN Magnetic Field Y', 'UAVCAN Magnetic Field Z'],
    properties: ['sensor/imu/magX_nT', 'sensor/imu/magY_nT', 'sensor/imu/magZ_nT'],
  },
  BAROMETER: {
    labels: ['UAVCAN 绝对气压'],
    englishLabels: ['UAVCAN Absolute Pressure'],
    properties: ['sensor/baro/pressure_hpa'],
  },
  GPS: {
    labels: ['UAVCAN GPS 纬度', 'UAVCAN GPS 经度', 'UAVCAN GPS 高度', 'UAVCAN GPS 北向速度', 'UAVCAN GPS 东向速度', 'UAVCAN GPS 地向速度'],
    englishLabels: ['UAVCAN GPS Latitude', 'UAVCAN GPS Longitude', 'UAVCAN GPS Altitude', 'UAVCAN GPS North Velocity', 'UAVCAN GPS East Velocity', 'UAVCAN GPS Down Velocity'],
    properties: ['sensor/gps/lat_rad', 'sensor/gps/long_rad', 'sensor/gps/alt_m', 'sensor/gps/vNorth_mps', 'sensor/gps/vEast_mps', 'sensor/gps/vDown_mps'],
  },
  AIRSPEED: {
    labels: ['UAVCAN 空速'],
    englishLabels: ['UAVCAN Airspeed'],
    properties: ['velocities/vc-kts'],
  },
};

const UAVCAN_DSDL_TYPES: Record<string, string> = {
  IMU: 'uavcan.si.sample.acceleration.Vector3.1.0',
  MAG: 'uavcan.si.sample.magnetic_flux_density.Vector3.1.0',
  BAROMETER: 'uavcan.si.sample.pressure.Scalar.1.0',
  GPS: 'reg.udral.physics.kinematics.geodetic.PointStateVarTs.0.1',
  AIRSPEED: 'uavcan.si.sample.velocity.Scalar.1.0',
};

const HIL_ACTUATOR_CONTROL_COUNT = 16;
const HIL_ACTUATOR_DEFAULT_PROPERTIES = Array.from(
  { length: HIL_ACTUATOR_CONTROL_COUNT },
  (_, index) => `fcs/throttle-cmd-norm[${index}]`,
);

function parseDsdlFields(source: unknown): string[] {
  if (typeof source !== 'string' || !source.trim()) return [];
  const fields: string[] = [];
  for (const line of source.split(/\r?\n/)) {
    const text = line.replace(/#.*$/, '').trim();
    if (!text || text.startsWith('@') || text.startsWith('---') || text.startsWith('=') || text.includes('=') || text.startsWith('[')) continue;
    const match = text.match(/(?:[A-Za-z_][\w.<>]*(?:\[[^\]]*\])?|void\d+)\s+([A-Za-z_]\w*)$/);
    if (match && !fields.includes(match[1])) fields.push(match[1]);
  }
  return fields;
}

// Normalize param value: could be a plain number or { value, unit }
function getNumVal(p: any): number {
  if (typeof p === 'number') return p;
  if (p && typeof p === 'object' && 'value' in p) return Number(p.value) || 0;
  return 0;
}

function getUnitStr(p: any, fallback: string): string {
  if (p && typeof p === 'object' && 'unit' in p && p.unit) return p.unit;
  return fallback;
}

function PropertyUnit({ unit, label, onChange }: {
  unit: string;
  label: string;
  onChange: (unit: string) => void;
}) {
  const { isZh } = useLanguage();
  if (!unit) return null;
  const options = getUnitOptions(unit);
  const displayUnit = !isZh && unit === '帧/秒' ? 'fps' : !isZh && unit === '点/秒' ? 'pts/s' : unit;
  return options.length > 1 ? (
    <select className="unit-select" value={unit} aria-label={isZh ? `${label}单位` : `${label} Unit`}
      title={isZh ? '切换单位' : 'Change Unit'} onChange={event => onChange(event.target.value)}>
      {options.map(option => <option key={option.value} value={option.value}
        title={isZh ? option.label : undefined}>{option.value}</option>)}
    </select>
  ) : <span className="unit-label" title={displayUnit}>{displayUnit}</span>;
}

function EnvironmentEarthFields() {
  const { isZh } = useLanguage();
  const labelId = useId();
  const nodes = useFlowStore(state => state.nodes);
  const fields = [
    { key: 'gravity', label: isZh ? '重力模型' : 'Gravity Model', standard: 'WGS84/J2', high: 'EGM2008' },
    { key: 'magnetic', label: isZh ? '地磁模型' : 'Geomagnetic Model', standard: 'WMM2025', high: 'WMMHR2025' },
  ] as const;
  const controls = fields.flatMap(field => {
    const property = EARTH_FIELD_PROPERTIES[field.key];
    const setting = earthFieldSetting(nodes, property);
    if (!setting) return [];
    const id = `${labelId}-${field.key}`;
    return <div className="field-row" data-parameter={`${field.key}-field-model`} key={field.key}>
      <label htmlFor={id}>{field.label}</label>
      <select id={id} value={setting.enabled ? '1' : '0'} disabled={!!setting.node.data.params.disabled}
        onChange={event => {
          const { nodes, updateNodeParams } = useFlowStore.getState();
          const current = earthFieldSetting(nodes, property);
          const enabled = event.target.value === '1';
          if (!current || current.node.data.params.disabled || current.enabled === enabled) return;
          const definitions = current.definitions.map(entry => entry.name === property
            ? { ...entry, attrs: { ...entry.attrs, value: enabled ? '1' : '0' } } : entry);
          updateNodeParams(current.node.id, { propertyDefinitions: JSON.stringify(definitions) });
        }}>
        <option value="0">{field.standard} · {isZh ? '标准' : 'Standard'}</option>
        <option value="1">{field.high} · {isZh ? '高精度' : 'High Precision'}</option>
      </select>
    </div>;
  });
  if (!controls.length) return null;
  return <details className="inspector-disclosure" open
    title={isZh ? '保存到仿真机并重新加载模型后生效。' : 'Save to the simulator and reload the model to apply changes.'}>
    <summary>{isZh ? '重力与地磁' : 'Gravity and Geomagnetism'}</summary>
    {controls}
  </details>;
}

export default memo(function PropertyPanel() {
  const fieldId = useId();
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const { nodeId, nodeData, aircraftName, hasBattery, nodes, edges, onConnect, updateNodeParams, removeNode, setSelectedNode, setFocusedNodeId, editingSubFileId } = useFlowStore(useShallow(state => {
    const node = state.nodes.find(candidate => candidate.id === state.selectedNodeId);
    const type = node?.data.componentType;
    return {
      nodeId: node?.id,
      nodeData: node?.data,
      aircraftName: state.aircraft.name,
      hasBattery: !!state.aircraft.battery,
      nodes: type === 'pwm_capture' || type === 'serial_sensor' ? state.nodes : undefined,
      edges: type === 'serial_sensor' ? state.edges : undefined,
      onConnect: state.onConnect,
      updateNodeParams: state.updateNodeParams,
      removeNode: state.removeNode,
      setSelectedNode: state.setSelectedNode,
      setFocusedNodeId: state.setFocusedNodeId,
      editingSubFileId: state.editingSubFileId,
    };
  }));
  const node = nodeId && nodeData ? { id: nodeId, data: nodeData } : undefined;
  const windTuning = useRuntimeTuningStore(useShallow(({ busy, message, messageEn, error }) =>
    node?.data.componentType === 'environment' ? { busy, message: isZh ? message : messageEn, error } : undefined));
  const [sysEditingExpr, setSysEditingExpr] = useState<{ chIdx: number; itemIdx: number } | null>(null);
  const [editingCompProp, setEditingCompProp] = useState<{ chIdx: number; itemIdx: number; field: string } | null>(null);
  const [canvasView, setCanvasView] = useState<
    | { title: string; mode?: 'expr'; expressions: ModuleExpression[]; onChange: (id: string, expr: ExprNode) => void }
    | { title: string; mode: 'signal'; channels: any[]; topLevelProps: string[]; onChannelsChange: (channels: any[]) => void }
    | null
  >(null);
  const [systemFiles, setSystemFiles] = useState<string[]>([]);
  const [engineFiles, setEngineFiles] = useState<string[]>([]);
  const [propellerFiles, setPropellerFiles] = useState<string[]>([]);
  const [dsdlFiles, setDsdlFiles] = useState<string[]>([]);
  const [dsdlLoading, setDsdlLoading] = useState(false);
  const [dsdlError, setDsdlError] = useState('');
  const selectedType = node?.data.componentType;

  useEffect(() => {
    if (selectedType !== 'system' && selectedType !== 'flight_control') {
      setSystemFiles([]);
      return;
    }
    ftpListSystems()
      .then(files => setSystemFiles(files
        .filter(file => file.toLowerCase().endsWith('.xml'))
        .map(file => file.replace(/\.xml$/i, ''))
        .sort()))
      .catch(() => setSystemFiles([]));
  }, [selectedType]);
  useEffect(() => {
    if (selectedType !== 'uavcan' || !isTauri) {
      setDsdlFiles([]);
      setDsdlError('');
      setDsdlLoading(false);
      return;
    }
    setDsdlLoading(true);
    setDsdlError('');
    ftpListDsdl()
      .then(setDsdlFiles)
      .catch(error => {
        setDsdlFiles([]);
        setDsdlError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => setDsdlLoading(false));
  }, [selectedType]);
  useEffect(() => {
    if (selectedType !== 'engine' && selectedType !== 'propeller') {
      setEngineFiles([]);
      setPropellerFiles([]);
      return;
    }
    ftpListEngineCatalog().then(({ engines, propellers }) => {
      const clean = (files: string[]) => files.filter(file => file.toLowerCase().endsWith('.xml'))
        .map(file => file.replace(/\.xml$/i, '')).sort();
      setEngineFiles(clean(engines));
      setPropellerFiles(clean(propellers));
    }).catch(() => { setEngineFiles([]); setPropellerFiles([]); });
  }, [selectedType]);

  if (editingSubFileId) return <SubFileEditor />;

  // Module-level Simulink-style block canvas (full screen overlay)
  if (canvasView) {
    return (
      <div className="property-panel">
        <h3>{tr('属性', 'Properties')}</h3>
        {'expressions' in canvasView ? (
          <ModuleExpressionCanvas
            expressions={canvasView.expressions}
            onChange={canvasView.onChange}
            onBack={() => setCanvasView(null)}
            title={canvasView.title}
          />
        ) : (
          <ModuleExpressionCanvas
            mode="signal"
            channels={canvasView.channels}
            topLevelProps={canvasView.topLevelProps}
            onChannelsChange={canvasView.onChannelsChange}
            onBack={() => setCanvasView(null)}
            title={canvasView.title}
          />
        )}
      </div>
    );
  }

  if (node?.data.params?.disabled) return <div className="property-panel property-inspector">
    <PropertyPanelHeader title={tr('模块属性', 'Module Properties')} />
    <span className="module-status-badge">{tr('已注释 · 不参与计算', 'Commented Out')}</span>
    <p className="module-disabled-summary">{node.data.label}</p>
    <p className="module-disabled-summary">{String(node.data.params.name || node.data.params.file || '')}</p>
    <p className="module-disabled-summary">{tr('位置、参数与连线已保留。保存并重新加载模型后生效。', 'Position, parameters and connections are retained. Save and reload the model to apply changes.')}</p>
    <button className="module-enable-button" onClick={() => updateNodeParams(node.id, { disabled: false })}>{tr('取消注释（启用）', 'Uncomment')}</button>
    <button className="module-enable-button" onClick={() => useFlowStore.getState().setFocusedNodeId(node.id)}>{tr('查看模块内部', 'Open Module')}</button>
  </div>;

  // System expression editor overlay
  if (sysEditingExpr && (node?.data.componentType === 'system' || node?.data.componentType === 'flight_control')) {
    try {
      const channels = JSON.parse(node.data.params.channels || '[]');
      const ch = channels[sysEditingExpr.chIdx];
      const item = ch?.items?.[sysEditingExpr.itemIdx];
      if (item?.expression) {
        return (
          <div className="property-panel">
            <h3>{tr('属性', 'Properties')}</h3>
            <div style={{ padding: '4px 0', fontSize: 11, color: 'var(--text-muted)' }}>
              {item.type}: {item.name}
            </div>
            <ExpressionEditor
              expression={item.expression}
              monitorOwner={item.name}
              onChange={(expr) => {
                const updated = channels.map((c: any, ci: number) => {
                  if (ci !== sysEditingExpr.chIdx) return c;
                  const items = c.items.map((it: any, ii: number) =>
                    ii === sysEditingExpr.itemIdx ? { ...it, expression: expr } : it
                  );
                  return { ...c, items };
                });
                updateNodeParams(node.id, { channels: JSON.stringify(updated) });
              }}
              onBack={() => setSysEditingExpr(null)}
            />
          </div>
        );
      }
    } catch { /* ignore */ }
  }

  // Component prop expression editor overlay (sensor input, lag, noise, gain, etc.)
  if (editingCompProp && (node?.data.componentType === 'system' || node?.data.componentType === 'flight_control')) {
    try {
      const channels = JSON.parse(node.data.params.channels || '[]');
      const ch = channels[editingCompProp.chIdx];
      const item = ch?.items?.[editingCompProp.itemIdx];
      const fieldData = item?.componentProps?.[editingCompProp.field];
      if (fieldData) {
        // Convert componentProp value to ExprNode
        const val = fieldData.value ?? '';
        const isProperty = typeof val === 'string' && val.includes('/') && !val.startsWith('0');
        const exprNode: any = isProperty
          ? { kind: 'property', name: val }
          : { kind: 'value', value: parseFloat(val) || 0 };
        const attrEntries = Object.entries(fieldData.attrs || {});
        return (
          <div className="property-panel">
            <h3>{tr('属性', 'Properties')}</h3>
            <div style={{ padding: '4px 0', fontSize: 11, color: 'var(--text-muted)' }}>
              {item.type}: {item.name} → {editingCompProp.field}
              {attrEntries.length > 0 && (
                <span style={{ marginLeft: 8, color: '#d97706' }}>
                  [{attrEntries.map(([k, v]) => `${k}=${v}`).join(', ')}]
                </span>
              )}
            </div>
            <ExpressionEditor
              expression={exprNode}
              onChange={(expr) => {
                // Convert ExprNode back to componentProp value
                let newVal: string;
                if (expr.kind === 'property') {
                  newVal = expr.name || '';
                } else if (expr.kind === 'value') {
                  newVal = String(expr.value);
                } else {
                  newVal = exprToString(expr);
                }
                const newProps = { ...item.componentProps };
                newProps[editingCompProp.field] = { ...newProps[editingCompProp.field], value: newVal };
                const updated = channels.map((c: any, ci: number) => {
                  if (ci !== editingCompProp.chIdx) return c;
                  const items = c.items.map((it: any, ii: number) =>
                    ii === editingCompProp.itemIdx ? { ...it, componentProps: newProps } : it
                  );
                  return { ...c, items };
                });
                updateNodeParams(node.id, { channels: JSON.stringify(updated) });
                setEditingCompProp(null);
              }}
              onBack={() => setEditingCompProp(null)}
            />
          </div>
        );
      }
    } catch { /* ignore */ }
  }

  if (!node) return null;

  if (node.data.componentType === 'moving_platform') return <MovingPlatformEditor node={node} onChange={params => updateNodeParams(node.id, params)} onRemove={() => { removeNode(node.id); setSelectedNode(null); }} />;

  const def = getComponentDef(node.data.componentType);
  if (!def) return null;
  const componentTitle = aircraftComponentName(def, isZh);
  if (def.type === 'battery') return <div className="property-panel property-inspector">
    <PropertyPanelHeader title={tr('共享动力电池', 'Shared Propulsion Battery')} icon={def.icon} color={def.color}
      onRemove={() => removeNode(node.id)} />
    <PropulsionBatteryPanel standalone />
  </div>;
  const labelFor = (key: string) => aircraftPropertyName(def, key, isZh);
  const hilMappings = hilActuatorMappings(node.data);
  const hilProbeAfter = node.data.componentType === 'serial_hil' ? 'name' : 'type';
  const identityFields = <>
    <PropertyPanelHeader title={componentTitle} icon={def.icon} color={def.color}
      onRemove={() => { removeNode(node.id); setSelectedNode(null); }} />
    {def.type !== 'system' && <>
      <div className="field-row inspector-inline-field">
        <label htmlFor={`${fieldId}-label`}>{tr('名称', 'Name')}</label>
        <input id={`${fieldId}-label`} type="text"
          value={node.data.label === def.label ? componentTitle : node.data.label} onChange={event => {
          const label = event.target.value;
          useFlowStore.setState(state => ({
            nodes: state.nodes.map(candidate => candidate.id === node.id
              ? { ...candidate, data: { ...candidate.data, label } }
              : candidate),
          }));
        }} />
      </div>
      <div className="prop-divider" />
    </>}
  </>;

  if (node.data.componentType === 'aero_coefficients') {
    return (
      <div className="property-panel property-inspector">
        {identityFields}
        <button className="ae-open-expr-btn" onClick={() => setFocusedNodeId(node.id)}>
          {tr('打开气动系数数据流', 'Open Aerodynamic Coefficient Diagram')}
        </button>
        {node.data.params.distributed_drag && <DistributedDragEditor key={node.id}
          table={node.data.params.distributed_drag}
          onChange={distributed_drag => updateNodeParams(node.id, {distributed_drag})} />}
        <AeroEditor />
      </div>
    );
  }

  const handleChange = (key: string, value: any) => {
    if (key === 'transport' && (value === 'SERIAL' || value === 'AUTO') &&
        ['input', 'output'].includes(node.data.componentType)) {
      updateNodeParams(node.id, {
        transport: value,
        device: value === 'AUTO' && (!node.data.params.device || node.data.params.device === '/dev/ttyS1')
          ? '/dev/ttyACM0' : node.data.params.device || '/dev/ttyS1',
        baud: node.data.params.baud || '921600',
      });
      return;
    }
    if (node.data.componentType === 'serial_sensor' && key === 'protocol') {
      updateNodeParams(node.id, {
        protocol: value,
        ...(value === 'VIZTRA_HYM1' ? { device: '/dev/ttyS1', baud: '115200' } : {}),
      });
      return;
    }
    if (node.data.componentType === 'input' && key === 'type') {
      const params: Record<string, any> = { type: value };
      if (value === 'HIL_ACTUATOR_CONTROLS' && !String(node.data.params.properties || '').trim()) {
        params.properties = HIL_ACTUATOR_DEFAULT_PROPERTIES.join(',');
      }
      updateNodeParams(node.id, params);
      return;
    }
    if (node.data.componentType === 'output' && key === 'type' && (value === 'VIZTRA_UDP_JSON' || value === 'VIZTRA_UDP_QGC')) {
      const qgc = value === 'VIZTRA_UDP_QGC';
      updateNodeParams(node.id, {
        type: value,
        name: node.data.params?.name === 'localhost' ? (qgc ? 'Viztra QGC 64B' : 'Viztra UDP JSON') : node.data.params?.name,
        transport: 'UDP',
        host: qgc ? '192.168.3.109' : '192.168.3.100',
        port: qgc ? 1480 : 9870,
        rate: qgc ? 3 : 20,
        viztra_north: 'px4/viztra/relative-n-m',
        viztra_east: 'px4/viztra/relative-e-m',
        viztra_down: 'px4/viztra/relative-d-m',
      });
      return;
    }
    if (node.data.componentType === 'uavcan' && key === 'sensor_type') {
      const mapping = UAVCAN_SENSOR_MAPPINGS[value];
      updateNodeParams(node.id, {
        sensor_type: value,
        ...(mapping ? { properties: mapping.properties.join(','), dsdl_type: UAVCAN_DSDL_TYPES[value] } : {}),
      });
      return;
    }
    updateNodeParams(node.id, { [key]: value });
  };

  // Handle unit change for number fields: convert the value
  const handleUnitChange = (key: string, newUnit: string, oldUnit: string) => {
    const raw = node.data.params[key] ?? 0;
    const oldVal = getNumVal(raw);
    const newVal = convertUnit(oldVal, oldUnit, newUnit);
    // Store as { value, unit } format
    handleChange(key, { value: newVal, unit: newUnit });
  };

  // Handle value change for number fields
  const handleNumChange = (key: string, newVal: number, currentUnit: string) => {
    const raw = node.data.params[key];
    if (raw && typeof raw === 'object' && 'unit' in raw) {
      // Already in { value, unit } format — keep it
      handleChange(key, { value: newVal, unit: raw.unit });
    } else {
      // Plain number — just update the number
      handleChange(key, newVal);
    }
  };

  // Handle unit change for location/vector3 fields
  const handleLocUnitChange = (key: string, newUnit: string, oldUnit: string) => {
    const loc = node.data.params[key] || { x: 0, y: 0, z: 0 };
    const oldX = typeof loc.x === 'number' ? loc.x : 0;
    const oldY = typeof loc.y === 'number' ? loc.y : 0;
    const oldZ = typeof loc.z === 'number' ? loc.z : 0;
    handleChange(key, {
      x: convertUnit(oldX, oldUnit, newUnit),
      y: convertUnit(oldY, oldUnit, newUnit),
      z: convertUnit(oldZ, oldUnit, newUnit),
      unit: newUnit,
    });
  };

  const renderField = (key: string, paramDef: ParamDef) => {
    const raw = node.data.params[key] ?? paramDef.default;
    const id = `${fieldId}-param-${key}`;
    const label = labelFor(key);

    switch (paramDef.type) {
      case 'number':
      case 'integer': {
        const numVal = getNumVal(raw);
        const currentUnit = getUnitStr(raw, paramDef.unit || '');
        const isInteger = paramDef.type === 'integer';
        return (
          <div key={key} className="field-row inspector-inline-field">
            <label htmlFor={id}>{label}</label>
            <div className="inspector-quantity">
              {isInteger ? (
                <input
                  id={id}
                  type="number"
                  value={String(Math.round(numVal))}
                  step={1}
                  min={0}
                  onChange={e => handleNumChange(key, parseInt(e.target.value, 10) || 0, currentUnit)}
                />
              ) : (
                <FloatInput
                  key={`${node.id}:${key}:${currentUnit}`}
                  id={id}
                  aria-label={label}
                  value={numVal}
                  onValueChange={value => handleNumChange(key, value, currentUnit)}
                />
              )}
              <PropertyUnit unit={currentUnit} label={label}
                onChange={unit => handleUnitChange(key, unit, currentUnit)} />
            </div>
          </div>
        );
      }
      case 'string': {
        const mid360Property = def.type === 'mid360' && isMid360ImuProperty(key);
        const signal = isSignalField(key) || mid360Property;
        return (
          <div key={key} className={signal ? 'field-row' : 'field-row inspector-inline-field'}>
            <label htmlFor={signal ? undefined : id}>{label}</label>
            {signal
              ? <SignalPathInput value={String(raw ?? '')} inputLabel={label}
                  browseTree={mid360Property}
                  placeholder={mid360Property ? String(paramDef.default) : undefined}
                  onChange={value => handleChange(key, value)}
                  multiple={key === 'properties' || key.endsWith('_properties')} />
              : <input id={id} type="text" value={raw}
                  placeholder={def.type === 'system' && key === 'name' ? systemComponentTitle(node.data, def, isZh) : undefined}
                  onChange={e => handleChange(key, e.target.value)} />}
          </div>
        );
      }
      case 'select': {
        const selectLabels: Record<string, string> = {
          piston: tr('活塞', 'Piston'),
          turbine: tr('涡轮', 'Turbine'),
          turboprop: tr('涡桨', 'Turboprop'),
          rocket: tr('火箭', 'Rocket'),
          electric: tr('电动', 'Electric'),
          brushless_dc: tr('无刷直流', 'Brushless DC'),
          VIZTRA_UDP_JSON: tr('Viztra 目标相对位置（UDP JSON）', 'Viztra Relative Target Position (UDP JSON)'),
          VIZTRA_UDP_QGC: tr('Viztra QGC 64 字节目标帧', 'Viztra QGC 64-Byte Target Frame'),
          ON: tr('开启', 'On'),
          OFF: tr('关闭', 'Off'),
          NONE: tr('无', 'None'),
        };
        const transportLabels: Record<string, string> = {
          AUTO: tr('自动（USB / 网口）', 'Automatic (USB / Ethernet)'),
          SERIAL: tr('串口', 'Serial'),
          UDP: tr('网口（UDP）', 'Ethernet (UDP)'),
        };
        const turbulenceLabels = [
          tr('关闭', 'Off'), tr('标准', 'Standard'), 'Culp', 'MIL', 'Tustin',
        ];
        const optionLabel = (option: string) => {
          if (key === 'device') return (isZh && SERIAL_DEVICE_LABELS[option]) || option;
          if (key === 'transport') return transportLabels[option] || option;
          if (key === 'turbulence_type') return turbulenceLabels[Number(option)] || option;
          return selectLabels[option] || option;
        };
        return (
          <div key={key} className={key === 'type' || key === 'device' ? 'field-row' : 'field-row inspector-inline-field'}>
            <label htmlFor={id}>{label}</label>
            <select id={id} value={raw} onChange={e => handleChange(key, e.target.value)}>
              {paramDef.options?.map(opt => (
                <option key={opt} value={opt}>{optionLabel(opt)}</option>
              ))}
            </select>
            {key === 'device' &&
              <small>{String(raw || '').includes('ttyACM')
                ? tr('USB HIL 输入与输出使用同一设备和波特率。自动模式会选择可用的 USB 或 UDP 链路。',
                  'USB HIL input and output share the device and baud rate. Automatic mode selects an available USB or UDP link.')
                : <>{tr('S1 是 UART2，未接 J23。J23 提供 S2/S4/S5/S6/S7。S2 与板载 RS485 共线，使用板载收发器还需控制 /dev/rs485_dir。',
                  'J23 provides S2/S4/S5/S6/S7. S1 is UART2 and is not routed to J23. S2 shares the onboard RS485 lines. The onboard transceiver requires /dev/rs485_dir.')}
                  {['input', 'output'].includes(node.data.componentType) && tr('HIL 输入与输出共用串口时，请选择相同设备和波特率。',
                    ' Use the same device and baud rate if HIL input and output share a port.')}</>}</small>}
          </div>
        );
      }
      case 'location':
      case 'vector3': {
        const loc = raw || { x: 0, y: 0, z: 0 };
        const labels = paramDef.type === 'location' ? ['Y', 'X', 'Z']
          : (isZh ? ['滚转', '俯仰', '偏航'] : ['Roll', 'Pitch', 'Yaw']);
        const axisKeys = paramDef.type === 'location' ? ['y', 'x', 'z'] : ['x', 'y', 'z'];
        const currentUnit = loc.unit || paramDef.unit || '';
        return (
          <div key={key} className="field-row inspector-vector" role="group" aria-labelledby={id}>
            <div className="inspector-vector-heading">
              <span className="inspector-vector-title" id={id}>{label}</span>
              <PropertyUnit unit={currentUnit} label={label}
                onChange={unit => handleLocUnitChange(key, unit, currentUnit)} />
            </div>
            <div className="inspector-axes">
              {labels.map((l, i) => {
                const axis = axisKeys[i];
                const axisVal = typeof loc[axis] === 'number' ? loc[axis] : 0;
                return (
                  <label key={axis}>
                    <span>{l}</span>
                    <FloatInput
                      key={`${node.id}:${key}:${axis}:${currentUnit}`}
                      aria-label={`${label} ${l}`}
                      value={axisVal}
                      onValueChange={value => {
                        const newLoc = { ...loc, [axis]: value };
                        handleChange(key, newLoc);
                      }}
                    />
                  </label>
                );
              })}
            </div>
          </div>
        );
      }
      default:
        return null;
    }
  };

  return (
    <div className="property-panel property-inspector">
      {identityFields}
      {node.data.componentType === 'engine' && (node.data.params.engine_type === 'brushless_dc' || hasBattery) &&
        <PropulsionBatteryPanel />}
      {node.data.componentType === 'environment' && <EnvironmentEarthFields />}
      {node.data.componentType === 'environment' && <WindProfileEditor
        value={profileFromEnvironment(environmentFromProject({ nodes: [node] }) || {})}
        onChange={profile => {
          withoutAutomaticRuntimeTuning(() => updateNodeParams(node.id, { wind_profile: profile }));
          useRuntimeTuningStore.setState({
            ...runtimeTuningNotice('风场修改已保留，点击“应用风场”生效', 'Wind edits retained. Select Apply wind to activate.'),
            error: false,
          });
        }}
        onApply={profile => { void refreshRuntimeSnapshot().then(() => {
          const edits = windProfileEdits(profile);
          if (!profile.active) edits.push(...environmentEdits(environmentFromProject({ nodes: [node] }) || {}).filter(edit => edit.key.startsWith('atmosphere/wind-')));
          submitRuntimeEdits(edits);
        }).catch(error => useRuntimeTuningStore.setState({ ...runtimeTuningNotice(String(error)), error: true })); }}
        busy={windTuning?.busy} message={windTuning?.message} error={windTuning?.error} />}
      {Object.entries(def.params)
        .filter(([key]) => {
          if (def.type === 'mid360' && isMid360ImuProperty(key)) return false;
          if (key === 'imu_rotation') {
            return node.data.componentType === 'serial_hil' ||
              (node.data.componentType === 'output' && node.data.params.type === 'HIL_SENSOR');
          }
          if (node.data.componentType === 'environment' && node.data.params.wind_profile?.active && ['wind_north_fps', 'wind_east_fps', 'wind_down_fps'].includes(key)) return false;
          const selectedType = node.data.params?.type;
          const hilInput = node.data.componentType === 'input' && selectedType === 'HIL_ACTUATOR_CONTROLS';
          const hilOutput = node.data.componentType === 'output' && (selectedType === 'HIL_SENSOR' || selectedType === 'HIL_GPS');
          const viztraOutput = node.data.componentType === 'output' && (selectedType === 'VIZTRA_UDP_JSON' || selectedType === 'VIZTRA_UDP_QGC');
          if (node.data.componentType === 'input' || node.data.componentType === 'output') {
            if (['transport', 'device', 'baud', 'host'].includes(key) && !hilInput && !hilOutput && !(viztraOutput && key === 'host')) return false;
            const serial = node.data.params?.transport === 'SERIAL';
            if (serial && !viztraOutput && ['port', 'host'].includes(key)) return false;
            if (!serial && node.data.params?.transport !== 'AUTO' && ['device', 'baud'].includes(key)) return false;
          }
          if (node.data.componentType === 'output') {
            if (selectedType === 'VIZTRA_UDP_JSON' || selectedType === 'VIZTRA_UDP_QGC') {
              return ['name', 'type', 'host', 'port', 'rate',
                'viztra_north', 'viztra_east', 'viztra_down'].includes(key);
            }
            if (selectedType === 'HIL_SENSOR' || selectedType === 'HIL_GPS') {
              const common = new Set(['name', 'type', 'transport', 'port', 'host', 'device', 'baud', 'rate']);
              const allowed = selectedType === 'HIL_SENSOR'
                ? (key.startsWith('hil_imu_') || key.startsWith('hil_pressure_') ||
                   key === 'hil_temperature' || key === 'hil_fields_updated' || key === 'hil_sensor_id')
                : key.startsWith('hil_gps_');
              if (!common.has(key) && !allowed) return false;
            }
            if (selectedType === 'HIL_SENSOR' && key.startsWith('hil_gps_')) return false;
            if (selectedType === 'HIL_GPS' && key.startsWith('hil_imu_')) return false;
            if (selectedType !== 'HIL_SENSOR' && selectedType !== 'HIL_GPS' && key.startsWith('hil_')) return false;
            if (key.startsWith('viztra_')) return false;
          }
          if (node.data.componentType === 'serial_sensor' &&
              node.data.params?.protocol === 'VIZTRA_HYM1' &&
              !['name', 'protocol', 'device', 'baud', 'logic_name'].includes(key)) return false;
          // For engine/propeller: skip location/orient if no actual value
          if (node.data.componentType === 'engine' || node.data.componentType === 'propeller') {
            if ((key === 'location' || key === 'orient') && !node.data.params[key]) return false;
            if (key === 'feed' && !node.data.params[key]) return false;
          }
          return true;
        })
        .map(([key, paramDef]) => {
          if (def.type === 'mid360' && key === 'imu_rate_hz') {
            return <Fragment key={key}>
              {renderField(key, paramDef)}
              <details className="inspector-disclosure">
                <summary>{tr('IMU 变量', 'IMU Variables')}</summary>
                <small>{tr('选择或填写六轴变量。角速度用 rad/s，加速度用 m/s²。留空使用默认路径。',
                  'Select or enter the six-axis variables. Use rad/s for angular velocity and m/s² for acceleration. A blank field uses its default path.')}</small>
                {Object.entries(def.params).filter(([name]) => isMid360ImuProperty(name))
                  .map(([name, field]) => renderField(name, field))}
              </details>
            </Fragment>;
          }
          if (key === 'imu_rotation') {
            return <HilImuRotationField key={node.id} value={String(node.data.params[key] ?? '')}
              onChange={value => updateNodeParams(node.id, { [key]: value })} />;
          }
          if (hilMappings && key === hilProbeAfter) {
            return <Fragment key={key}>
              {renderField(key, paramDef)}
              <HilLatencyProbeFields aircraftName={aircraftName} params={node.data.params}
                channels={hilMappings} onChange={patch => updateNodeParams(node.id, patch)} />
            </Fragment>;
          }
          if (node.data.componentType === 'pwm_capture' && key === 'channels') {
            return <PwmCaptureChannels key={key} nodeId={node.id} params={node.data.params}
              nodes={nodes ?? []} onChange={channels => updateNodeParams(node.id, { channels })} />;
          }
          if (node.data.componentType === 'serial_sensor' && key === 'logic_name') {
            const systems = (nodes ?? []).filter(candidate => candidate.data.componentType === 'system');
            const sourceId = edges?.find(edge => edge.target === node.id &&
              systems.some(system => system.id === edge.source))?.source || '';
            return <div className="field-row" key={key}>
              <label>{labelFor(key)}</label>
              <select value={sourceId} onChange={event => {
                const systemId = event.target.value;
                if (systemId) {
                  onConnect({ source: systemId, sourceHandle: 'system', target: node.id, targetHandle: 'sensor' });
                } else {
                  useFlowStore.setState(state => ({
                    edges: state.edges.filter(edge => edge.target !== node.id),
                    nodes: state.nodes.map(candidate => candidate.id === node.id
                      ? { ...candidate, data: { ...candidate.data, params: { ...candidate.data.params, logic_name: '' } } }
                      : candidate),
                  }));
                }
              }}>
                <option value="">{tr('请选择系统逻辑', 'Select system logic')}</option>
                {systems.map(system => {
                  const identity = String(system.data.params?.file || system.data.params?.name || system.data.label || '').replace(/\.xml$/i, '');
                  return <option key={system.id} value={system.id}>{identity}</option>;
                })}
              </select>
              <small>{tr('选择后会自动连接系统节点。VIZTRA_HYM1 请选择 H7_Viztra。串口传感器需连接系统节点才能同步到仿真机。',
                'Selecting a system connects its node. Select H7_Viztra for VIZTRA_HYM1. Serial sensors need a system connection to sync to the simulator.')}</small>
            </div>;
          }
          if (node.data.componentType === 'serial_sensor' && key === 'fields_xml') {
            return <div className="field-row" key={key}>
              <label>{labelFor(key)}</label>
              <textarea rows={8} spellCheck={false}
                value={String(node.data.params[key] ?? paramDef.default)}
                onChange={event => updateNodeParams(node.id, { [key]: event.target.value })} />
              <small>{tr('先连接系统节点，再从系统逻辑画布生成输出属性。留空时，每条通道的最终输出生成一个 F32 字段。也可用 XML 指定字段类型和顺序。',
                'Connect a system node and generate output properties from its diagram. If blank, each channel output generates an F32 field. Use XML to specify field types and order.')}</small>
            </div>;
          }
          if ((node.data.componentType === 'input' && key === 'properties' &&
               node.data.params.type === 'HIL_ACTUATOR_CONTROLS') ||
              (node.data.componentType === 'serial_hil' && key === 'actuator_properties')) {
            const configured = String(node.data.params[key] || '')
              .split(',')
              .map(value => value.trim());
            const values = Array.from(
              { length: HIL_ACTUATOR_CONTROL_COUNT },
              (_, index) => configured[index] || HIL_ACTUATOR_DEFAULT_PROPERTIES[index],
            );
            const updateOutput = (index: number, value: string) => {
              const next = [...values];
              next[index] = value;
              updateNodeParams(node.id, { [key]: next.join(',') });
            };
            return (
              <details className="inspector-disclosure hil-actuator-properties" key={key}>
                <summary>{labelFor(key)}{tr('（16 路）', ' (16 Channels)')}</summary>
                {values.map((value, index) => (
                  <div className="field-row" key={`${key}-${index}`}>
                    <label>controls[{index}]</label>
                    <SignalPathInput
                      value={value}
                      inputLabel={`controls[${index}]`}
                      placeholder={tr(`JSBSim 输出属性 ${index + 1}`, `JSBSim Output Property ${index + 1}`)}
                      onChange={value => updateOutput(index, value)}
                    />
                  </div>
                ))}
                <small className="inspector-note">
                  {tr('将 MAVLink HIL_ACTUATOR_CONTROLS 的 16 路信号按顺序映射到 JSBSim 属性。',
                    'Maps the 16 MAVLink HIL_ACTUATOR_CONTROLS signals to JSBSim properties in order.')}
                </small>
              </details>
            );
          }
          if (node.data.componentType === 'uavcan' && key === 'properties') {
            const sensorType = String(node.data.params.sensor_type || 'CUSTOM');
            const preset = UAVCAN_SENSOR_MAPPINGS[sensorType];
            const dsdlFields = parseDsdlFields(node.data.params.dsdl_source);
            const values = String(node.data.params.properties || '')
              .split(',').map(value => value.trim()).filter(Boolean);
            const mappingLabels = dsdlFields.length > 0 ? dsdlFields.map(field => `DSDL · ${field}`)
              : (isZh ? preset?.labels : preset?.englishLabels) || [];
            const count = mappingLabels.length || Math.max(values.length, 1);
            const updateMapping = (index: number, value: string) => {
              const next = Array.from({ length: count }, (_, i) => values[i] || preset?.properties[i] || '');
              next[index] = value;
              updateNodeParams(node.id, { properties: next.join(',') });
            };
            return (
              <div className="field-row" key={key}>
                <label>{labelFor(key)}</label>
                {Array.from({ length: count }, (_, index) => (
                  <div className="field-row" key={`${key}-${index}`}>
                    <label>{mappingLabels[index] || tr(`DSDL 字段 ${index + 1}`, `DSDL Field ${index + 1}`)}</label>
                    <SignalPathInput
                      value={values[index] || preset?.properties[index] || ''}
                      placeholder={tr('JSBSim 传感器输出变量', 'JSBSim Sensor Output')}
                      onChange={value => updateMapping(index, value)} />
                  </div>
                ))}
                <small className="dsdl-loaded-state">{dsdlFields.length > 0
                  ? tr(`已根据 DSDL 解析 ${dsdlFields.length} 个字段`, `Parsed ${dsdlFields.length} fields from DSDL`)
                  : tr('按预设字段顺序映射 JSBSim 传感器输出变量', 'Maps JSBSim sensor outputs in preset field order')}</small>
              </div>
            );
          }
          if (node.data.componentType === 'uavcan' && key === 'dsdl_path') {
            const currentPath = String(node.data.params[key] || '');
            return (
              <div className="field-row" key={key}>
                <label>{labelFor(key)}</label>
                <select value={currentPath} disabled={!isTauri || dsdlLoading} onChange={async e => {
                  const path = e.target.value;
                  if (!path) return updateNodeParams(node.id, { dsdl_path: '', dsdl_source: '' });
                  const parts = path.replace(/\.(dsdl|uavcan)$/i, '').split('/');
                  const namespaceIndex = parts.findIndex(part => part === 'uavcan' || part === 'reg' || part === 'com');
                  const typeParts = parts.slice(namespaceIndex >= 0 ? namespaceIndex : 0);
                  typeParts[typeParts.length - 1] = typeParts[typeParts.length - 1].replace(/^\d+\./, '');
                  try {
                    const content = await ftpDownloadDsdl(path);
                    updateNodeParams(node.id, { dsdl_path: path, dsdl_type: typeParts.join('.'), dsdl_source: content });
                  } catch {
                    updateNodeParams(node.id, { dsdl_path: path, dsdl_type: typeParts.join('.') });
                  }
                }}>
                  <option value="">{dsdlLoading ? tr('正在读取 NuttX DSDL…', 'Reading NuttX DSDL…')
                    : tr('从 NuttX SD 卡选择 DSDL', 'Select DSDL from the NuttX SD Card')}</option>
                  {currentPath && !dsdlFiles.includes(currentPath) && <option value={currentPath}>{currentPath}{tr('（当前值）', ' (Current)')}</option>}
                  {dsdlFiles.map(file => <option key={file} value={file}>{file}</option>)}
                </select>
                <label className="dsdl-load-button">
                  {tr('从本机补充加载 DSDL', 'Load DSDL from This Computer')}
                  <input type="file" accept=".dsdl" hidden onChange={async e => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    updateNodeParams(node.id, { dsdl_path: file.name, dsdl_source: await file.text() });
                    e.target.value = '';
                  }} />
                </label>
                {node.data.params.dsdl_source && <small className="dsdl-loaded-state">{tr('已从 DSDL 加载', 'Loaded from DSDL')} · {node.data.params.dsdl_path} · {String(node.data.params.dsdl_source).length} {tr('字节', 'bytes')}</small>}
                {!isTauri && <small className="dsdl-loaded-state">{tr('读取仿真机 SD 卡需使用桌面版。', 'Use the desktop app to read the simulator SD card.')}</small>}
                {isTauri && !dsdlLoading && dsdlError && <small className="dsdl-loaded-state">{tr('NuttX DSDL 读取失败', 'Could not read NuttX DSDL')} · {dsdlError}</small>}
                {isTauri && !dsdlLoading && !dsdlError && dsdlFiles.length === 0 && <small className="dsdl-loaded-state">
                  {tr('NuttX 的 /mnt/sdcard/dsdl/px4 中未发现 DSDL', 'No DSDL found at /mnt/sdcard/dsdl/px4 on NuttX')}</small>}
              </div>
            );
          }
          if ((node.data.componentType === 'system' || node.data.componentType === 'flight_control') && key === 'file') {
            const ownedPath = String(node.data.params.referencePath || node.data.params._source_file || node.data.params.file || '').replace(/\\/g, '/');
            const currentFile = ownedPath.replace(/^systems\//i, '').replace(/\.xml$/i, '');
            return (
              <div className="field-row" key={key}>
                <label>{labelFor(key)}</label>
                <select value={currentFile}
                  onChange={e => {
                    const file = e.target.value.replace(/\.xml$/i, '');
                    const path = file ? `systems/${file}.xml` : '';
                    updateNodeParams(node.id, { file, _source_file: file, referencePath: path, source: path ? { fileId: `system:${path}`, path, category: 'system' } : undefined });
                  }}>
                  <option value="">{tr('手动输入或选择系统文件', 'Enter or select a system file')}</option>
                  {currentFile && !systemFiles.includes(currentFile) && <option value={currentFile}>{currentFile}{tr('（已识别）', ' (Detected)')}</option>}
                  {systemFiles.map(file => <option key={file} value={file}>{file}</option>)}
                </select>
                {ownedPath && <small className="dsdl-loaded-state">{tr('已识别系统文件', 'Detected System File')} · {ownedPath}</small>}
              </div>
            );
          }
          if (node.data.componentType === 'engine' && key === 'file') {
            const currentFile = String(node.data.params[key] || '').trim();
            return (
              <div className="field-row" key={key}>
                <label>{labelFor(key)}</label>
                <select value={node.data.params[key] || ''} onChange={e => updateNodeParams(node.id, { [key]: e.target.value })}>
                  <option value="">{tr('手动输入或选择发动机文件', 'Enter or select an engine file')}</option>
                  {currentFile && !engineFiles.includes(currentFile) && <option value={currentFile}>{currentFile}{tr('（当前值）', ' (Current)')}</option>}
                  {engineFiles.map(file => <option key={file} value={file}>{file}</option>)}
                </select>
              </div>
            );
          }
          if (node.data.componentType === 'propeller' && key === 'file') {
            const currentFile = String(node.data.params[key] || '').trim();
            return (
              <div className="field-row" key={key}>
                <label>{labelFor(key)}</label>
                <select value={node.data.params[key] || ''} onChange={e => updateNodeParams(node.id, { [key]: e.target.value })}>
                  <option value="">{tr('手动输入或选择螺旋桨文件', 'Enter or select a propeller file')}</option>
                  {currentFile && !propellerFiles.includes(currentFile) && <option value={currentFile}>{currentFile}{tr('（当前值）', ' (Current)')}</option>}
                  {propellerFiles.map(file => <option key={file} value={file}>{file}</option>)}
                </select>
              </div>
            );
          }
          return renderField(key, paramDef);
        })}

      {/* Show editable content for system / flight_control nodes */}
      {(node.data.componentType === 'system' || node.data.componentType === 'flight_control') && node.data.params.channels && (() => {
        try {
          const channels = JSON.parse(node.data.params.channels);
          if (!Array.isArray(channels) || channels.length === 0) return null;

          const updateChannels = (updated: any[]) => {
            updateNodeParams(node.id, { channels: JSON.stringify(updated) });
          };

          const updateItem = (chIdx: number, itemIdx: number, patch: any) => {
            const updated = channels.map((ch: any, ci: number) => {
              if (ci !== chIdx) return ch;
              const items = ch.items.map((item: any, ii: number) =>
                ii === itemIdx ? { ...item, ...patch } : item
              );
              return { ...ch, items };
            });
            updateChannels(updated);
          };

          const deleteItem = (chIdx: number, itemIdx: number) => {
            const updated = channels.map((ch: any, ci: number) => {
              if (ci !== chIdx) return ch;
              return { ...ch, items: ch.items.filter((_: any, ii: number) => ii !== itemIdx) };
            });
            updateChannels(updated);
          };

          const addItem = (chIdx: number) => {
            const updated = channels.map((ch: any, ci: number) => {
              if (ci !== chIdx) return ch;
              return { ...ch, items: [...ch.items, { type: 'function', name: 'new_function', expression: { kind: 'value', value: 0 } }] };
            });
            updateChannels(updated);
          };

          const editExpr = (chIdx: number, itemIdx: number) => {
            // Store editing state for expression editor
            setSysEditingExpr({ chIdx, itemIdx });
          };

          return (
            <>
              <div className="prop-divider" />
              <div className="prop-merged-section">
                <div className="prop-merged-title prop-merged-title-with-action">
                  <span>{tr('控制通道', 'Control Channels')} ({channels.length})</span>
                  <button
                    type="button"
                    className="ae-open-expr-btn"
                    onClick={() => setFocusedNodeId(node.id)}
                    title={tr('查看或编辑该模块内部的信号流图', 'View or edit the signal flow inside this module')}
                  >{tr('进入模块画布', 'Open Module')}</button>
                </div>
                {channels.map((ch: any, i: number) => (
                  <SystemChannelEditor
                    key={i}
                    channel={ch}
                    channelIndex={i}
                    onUpdateItem={updateItem}
                    onDeleteItem={deleteItem}
                    onEditExpr={editExpr}
                    onAddItem={addItem}
                    onEditCompProp={(chIdx, itemIdx, field) => setEditingCompProp({ chIdx, itemIdx, field })}
                  />
                ))}
              </div>
            </>
          );
        } catch { return null; }
      })()}

      {supportsPropellerAero(node) && <PropellerAerodynamicsPanel key={`aero-${node.id}`}
        value={node.data.params.propeller_aero}
        defaults={node.data.params.file === node.data.params._source_file ? node.data.params._propeller_aero_defaults : undefined}
        onChange={propeller_aero => updateNodeParams(node.id, { propeller_aero }, { draftOnly: true })} />}
      {(node.data.componentType === 'engine' || supportsPropellerAero(node)) &&
        <CoaxialPairPanel key={`coaxial-${node.id}`} nodeId={node.id} />}

      {/* Editable merged file params for engine/propeller nodes */}
      {(node.data.componentType === 'engine' || node.data.componentType === 'propeller') && node.data.params._source_file && (() => {
        const skip = new Set(['file', 'feed', 'location', 'orient', '_source_file', '_root_tag', 'disk-drag-coefficient',
          'name', 'ixx_unit', 'diameter_unit', '_tables']);
        const p = node.data.params;
        const merged = Object.entries(p).filter(([k]) => !k.startsWith('_') && !skip.has(k) && typeof p[k] === 'number');
        const rawTables = p._tables;
        let tables: any[] = [];
        try {
          tables = typeof rawTables === 'string' ? JSON.parse(rawTables) : (rawTables || []);
        } catch { tables = []; }
        if (merged.length === 0 && tables.length === 0 && !p.functions?.length) return null;
        const icon = node.data.componentType === 'engine' ? '⚙️' : '🔄';
        return (
          <>
            <div className="prop-divider" />
            <div className="prop-merged-section">
              <div className="prop-merged-title prop-merged-title-with-action">
              <span>{icon} {tr('引用文件属性', 'Referenced File Properties')} ({p._source_file})</span>
              {(() => {
                const tblExprs: ModuleExpression[] = [
                  ...(Array.isArray(p.functions) ? p.functions.map((f:any,fi:number)=>({id:`f${fi}`,name:f.name,expression:f.expression})) : []),
                  ...(Array.isArray(p.tables) ? p.tables.filter((t:any)=>!t.function_owner).map((t: any) => ({ id: `t${p.tables.indexOf(t)}`, name: t.name, expression: t.expression })) : []),
                ];
                if (tblExprs.length === 0) return null;
                return (
                  <button
                    type="button"
                    className="ae-open-expr-btn"
                    onClick={() => setCanvasView({
                      title: tr('推进系函数与数据表', 'Propulsion Functions and Tables'),
                      expressions: tblExprs,
                      onChange: (id, expr) => {
                        const idx = Number(id.slice(1));
                        const field=id.startsWith('f')?'functions':'tables';
                        const cur = Array.isArray(p[field]) ? p[field].map((t: any) => ({ ...t })) : [];
                        if (cur[idx]) { cur[idx] = { ...cur[idx], expression: expr }; updateNodeParams(node!.id, { [field]: cur }); }
                      },
                    })}
                  >{tr('模块画布', 'Open Diagram')}</button>
                );
              })()}
            </div>
              {merged.map(([k, v]) => (
                <div key={k} className="field-row inspector-inline-field">
                  <label htmlFor={`${fieldId}-merged-${k}`}>{k}</label>
                  <FloatInput
                    id={`${fieldId}-merged-${k}`}
                    key={`${node.id}:${k}`}
                    aria-label={k}
                    value={v as number}
                    onValueChange={value => updateNodeParams(node.id, { [k]: value })}
                  />
                </div>
              ))}
            </div>
            {/* Table data display and edit */}
            {tables.length > 0 && tables.map((tbl: any, ti: number) => (
              <TableDataEditor
                key={ti}
                table={tbl}
                onUpdate={(updated) => {
                  const newTables = [...tables];
                  newTables[ti] = updated;
                  updateNodeParams(node.id, { _tables: JSON.stringify(newTables) });
                }}
              />
            ))}
          </>
        );
      })()}

      {/* Universal table data display for ANY node type */}
      {!(node.data.componentType === 'engine' || node.data.componentType === 'propeller') && (() => {
        const rawTables = node.data.params._tables;
        let tables: any[] = [];
        try {
          tables = typeof rawTables === 'string' ? JSON.parse(rawTables) : (rawTables || []);
        } catch { tables = []; }
        if (tables.length === 0) return null;
        return (
          <>
            <div className="prop-divider" />
            {tables.map((tbl: any, ti: number) => (
              <TableDataEditor
                key={ti}
                table={tbl}
                onUpdate={(updated) => {
                  const newTables = [...tables];
                  newTables[ti] = updated;
                  updateNodeParams(node.id, { _tables: JSON.stringify(newTables) });
                }}
              />
            ))}
          </>
        );
      })()}
    </div>
  );
});

// ── Table Data Editor Component ────────────────────────────────────────────

function TableDataEditor({ table, onUpdate }: { table: any; onUpdate: (t: any) => void }) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const [expanded, setExpanded] = useState(false);
  const data: number[][] = table.data || [];
  if (data.length === 0) return null;

  // Determine if 1D (2 columns) or 2D
  const cols = data[0]?.length || 0;
  const is1D = cols === 2;

  // Build ExprNode for chart preview
  const chartExpr = is1D ? {
    kind: 'table' as const,
    tableType: '1D',
    var1: table.name || 'x',
    breakpoints1: data.map(r => r[0]),
    data: data.map(r => [r[1]]),
  } : null;

  const handleCellEdit = (row: number, col: number, val: number) => {
    const newData = data.map((r, ri) => ri === row ? [...r] : [...r]);
    newData[row][col] = val;
    onUpdate({ ...table, data: newData });
  };

  const handleAddRow = () => {
    const lastRow = data[data.length - 1] || [0, 0];
    const newRow = lastRow.map((v, i) => i === 0 ? v + 0.05 : v);
    onUpdate({ ...table, data: [...data, newRow] });
  };

  const handleDeleteRow = (idx: number) => {
    const newData = data.filter((_, i) => i !== idx);
    onUpdate({ ...table, data: newData });
  };

  return (
    <div className="prop-merged-section" style={{ marginTop: 8 }}>
      <div className="prop-merged-title" style={{ cursor: 'pointer' }} onClick={() => setExpanded(!expanded)}>
        {table.name} ({data.length} {tr('行', 'rows')} × {cols} {tr('列', 'columns')}) {expanded ? '▼' : '▶'}
      </div>
      {/* Chart preview */}
      {chartExpr && !expanded && (
        <div style={{ padding: '4px 0' }}>
          <TableChart expr={chartExpr as any} width={260} height={140} />
        </div>
      )}
      {expanded && (
        <>
          {/* Chart */}
          {chartExpr && (
            <div style={{ padding: '4px 0', borderBottom: '1px solid var(--border)', marginBottom: 6 }}>
              <TableChart expr={chartExpr as any} width={260} height={150} />
            </div>
          )}
          {/* Editable data table */}
          <div className="table-data-grid" style={{ maxHeight: 200, overflowY: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
              <thead>
                <tr>
                  {is1D ? (
                    <>
                      <th style={thStyle}>{table.name || 'x'}</th>
                      <th style={thStyle}>f(x)</th>
                    </>
                  ) : (
                    data[0]?.map((_, ci) => (
                      <th key={ci} style={thStyle}>col {ci}</th>
                    ))
                  )}
                  <th style={{ ...thStyle, width: 24 }}></th>
                </tr>
              </thead>
              <tbody>
                {data.map((row, ri) => (
                  <tr key={ri}>
                    {row.map((val, ci) => (
                      <td key={ci} style={{ padding: 1, border: '1px solid var(--border)' }}>
                        <FloatInput
                          value={val}
                          onValueChange={value => handleCellEdit(ri, ci, value)}
                          style={cellInputStyle}
                        />
                      </td>
                    ))}
                    <td style={{ padding: 0, textAlign: 'center' }}>
                      <button
                        onClick={() => handleDeleteRow(ri)}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ef4444', fontSize: 10, padding: 2 }}
                        title={tr('删除行', 'Delete Row')}
                      >✕</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            onClick={handleAddRow}
            style={{ marginTop: 4, padding: '2px 8px', fontSize: 11, cursor: 'pointer',
              background: 'var(--bg-secondary)', border: '1px solid var(--border)', borderRadius: 3, width: '100%' }}
          >{tr('+ 添加行', '+ Add Row')}</button>
        </>
      )}
    </div>
  );
}

const thStyle: React.CSSProperties = {
  padding: '2px 4px', border: '1px solid var(--border)', background: 'var(--bg-secondary)',
  fontWeight: 500, fontSize: 10, textAlign: 'center',
};

const cellInputStyle: React.CSSProperties = {
  width: '100%', border: 'none', background: 'transparent', textAlign: 'right',
  padding: '2px 4px', fontSize: 11, outline: 'none',
};

// ── System Channel Editor Component ────────────────────────────────────────

const TYPE_ICONS: Record<string, string> = {
  function: 'ƒ', kinematic: '⚙', switch: '🔀', pid: '📐',
  filter: '🔧', gain: '📈', integrator: '∫', summer: 'Σ',
  sensor: '📡', actuator: '🎯', channel: '📂',
};

function getExprSummary(expr: any): string {
  if (!expr || !expr.kind) return '';
  try {
    switch (expr.kind) {
      case 'value': return `= ${displayNumber(expr.value)}`;
      case 'property': return `= ${expr.name?.split('/').pop() || expr.name}`;
      case 'function_ref': return `→ ${expr.name?.split('/').pop() || expr.name}`;
      case 'table': return `📊 ${expr.tableType}(${expr.var1?.split('/').pop()})`;
      case 'product': return `×(${expr.children?.length || 0})`;
      case 'sum': return `+(${expr.children?.length || 0})`;
      case 'difference': return 'a−b';
      case 'quotient': return 'a÷b';
      case 'pow': return 'a^b';
      case 'sin': case 'cos': case 'tan':
      case 'asin': case 'acos': case 'atan':
      case 'sqrt': case 'abs': case 'exp':
        return `${expr.kind}()`;
      case 'ifthen': return 'if…';
      case 'switch': return `sw(${expr.cases?.length || 0})`;
      default: return '?';
    }
  } catch { return '?'; }
}

function SystemChannelEditor({
  channel, channelIndex, onUpdateItem, onDeleteItem, onEditExpr, onAddItem, onEditCompProp,
}: {
  channel: any; channelIndex: number;
  onUpdateItem: (chIdx: number, itemIdx: number, patch: any) => void;
  onDeleteItem: (chIdx: number, itemIdx: number) => void;
  onEditExpr: (chIdx: number, itemIdx: number) => void;
  onAddItem: (chIdx: number) => void;
  onEditCompProp: (chIdx: number, itemIdx: number, field: string) => void;
}) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const [expanded, setExpanded] = useState(false);
  const items = channel.items || [];
  const longChannel = items.length > 24;

  const typeColor = (type: string) => {
    const colors: Record<string, string> = {
      function: '#3b82f6', kinematic: '#8b5cf6', switch: '#f59e0b',
      pid: '#10b981', filter: '#6366f1', sensor: '#ec4899',
    };
    return colors[type] || '#64748b';
  };

  return (
    <div style={{ marginBottom: 4 }}>
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 6px', cursor: 'pointer',
          background: 'var(--bg-secondary)', borderRadius: 4, fontSize: 12 }}
        onClick={() => setExpanded(!expanded)}
      >
        <span style={{ fontSize: 10 }}>{expanded ? '▼' : '▶'}</span>
        <span>📂</span>
        <span style={{ fontWeight: 500 }}>{channel.name || `${tr('通道', 'Channel')} ${channelIndex + 1}`}</span>
        <span style={{ color: 'var(--text-muted)', fontSize: 10 }}>({items.length})</span>
      </div>
      {expanded && (
        <div className={longChannel ? 'property-channel-long' : undefined} style={{ paddingLeft: 12, marginTop: 2 }}>
          {items.map((item: any, j: number) => {
            const summary = getExprSummary(item.expression);
            // Extract properties from expression tree for inline editing
            const props = extractProperties(item.expression);
            // Reserve space for skipped rows until the browser measures them.
            const fieldRows = longChannel ? Object.entries(item.componentProps || {}).reduce((count, [field, value]) =>
              count + (field === 'properties' && Array.isArray(value) ? value.length : 1), 0) : 0;
            const style = longChannel ? {
              marginBottom: 2,
              '--property-item-height': `${24 + 18 * (props.length + fieldRows)}px`,
            } as CSSProperties : { marginBottom: 2 };
            return (
              <div key={j} className="property-channel-item" style={style}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '3px 0',
                  borderBottom: '1px solid var(--border-light, #eee)', fontSize: 11 }}>
                  <span style={{ color: typeColor(item.type), fontWeight: 600, minWidth: 16, textAlign: 'center' }}>
                    {TYPE_ICONS[item.type] || '•'}
                  </span>
                  <span style={{ color: 'var(--text-muted)', fontSize: 10, minWidth: 50 }}>{item.type}</span>
                  <SignalPathInput
                    value={item.name || ''}
                    onChange={name => onUpdateItem(channelIndex, j, { name })}
                    style={{ flex: 1, border: 'none', background: 'transparent', fontSize: 11,
                      outline: 'none', padding: '1px 2px', color: 'var(--text-primary)', minWidth: 0 }}
                    placeholder={tr('名称', 'Name')}
                  />
                  {summary && (
                    <span style={{ color: '#6366f1', fontSize: 10, maxWidth: 80, overflow: 'hidden',
                      textOverflow: 'ellipsis', whiteSpace: 'nowrap', flexShrink: 0 }} title={summary}>
                      {summary}
                    </span>
                  )}
                  <button
                    onClick={() => onEditExpr(channelIndex, j)}
                    style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 3,
                      cursor: 'pointer', fontSize: 10, padding: '1px 4px', color: '#3b82f6', flexShrink: 0 }}
                    title={tr('编辑表达式', 'Edit Expression')}
                  >📐</button>
                  <button
                    onClick={() => onDeleteItem(channelIndex, j)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ef4444',
                      fontSize: 10, padding: '1px 3px', flexShrink: 0 }}
                    title={tr('删除', 'Delete')}
                  >✕</button>
                </div>
                {/* Inline property editor */}
                {props.length > 0 && (
                  <div style={{ paddingLeft: 20, paddingBottom: 2 }}>
                    {props.map((prop, pi) => (
                      <div key={pi} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, padding: '1px 0' }}>
                        <span style={{ color: '#059669', minWidth: 55 }}>📌 {prop.role}</span>
                        <SignalPathInput
                          value={prop.value}
                          onChange={value => {
                            const newExpr = updatePropertyInExpr(item.expression, prop.role, value);
                            if (newExpr) onUpdateItem(channelIndex, j, { expression: newExpr });
                          }}
                          style={{ flex: 1, border: '1px solid var(--border-light, #e5e7eb)', borderRadius: 2,
                            background: 'var(--bg-primary, #fff)', fontSize: 10, padding: '1px 4px',
                            outline: 'none', color: 'var(--text-primary)', fontFamily: 'monospace' }}
                        />
                      </div>
                    ))}
                  </div>
                )}
                {/* Component-specific properties (sensor, actuator, etc.) */}
                {item.componentProps && Object.keys(item.componentProps).length > 0 && (
                  <div style={{ paddingLeft: 20, paddingBottom: 2 }}>
                    {Object.entries(item.componentProps).map(([field, fieldData]: [string, any]) => {
                      if (field === 'properties' && Array.isArray(fieldData)) {
                        return fieldData.map((p: string, pi: number) => (
                          <div key={`prop-${pi}`} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, padding: '1px 0' }}>
                            <span style={{ color: '#059669', minWidth: 55 }}>📌 property</span>
                            <input type="text" value={p} readOnly
                              style={{ flex: 1, border: '1px solid var(--border-light, #e5e7eb)', borderRadius: 2,
                                background: 'var(--bg-secondary)', fontSize: 10, padding: '1px 4px',
                                outline: 'none', color: 'var(--text-primary)', fontFamily: 'monospace' }} />
                          </div>
                        ));
                      }
                      const val = fieldData?.value ?? '';
                      const attrs = fieldData?.attrs || {};
                      const attrStr = Object.keys(attrs).length > 0
                        ? ` [${Object.entries(attrs).map(([k, v]) => `${k}=${v}`).join(', ')}]`
                        : '';
                      return (
                        <div key={field} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, padding: '1px 0' }}>
                          <span style={{ color: '#d97706', minWidth: 55, fontWeight: 500 }}>{field}</span>
                          {isSignalField(field) ? <SignalPathInput
                            value={String(val)}
                            multiple={field === 'properties'}
                            onChange={value => {
                              const newProps = { ...item.componentProps };
                              newProps[field] = { ...newProps[field], value };
                              onUpdateItem(channelIndex, j, { componentProps: newProps });
                            }}
                            title={attrStr || undefined}
                            style={{ flex: 1, border: '1px solid var(--border-light, #e5e7eb)', borderRadius: 2,
                              background: 'var(--bg-primary, #fff)', fontSize: 10, padding: '1px 4px',
                              outline: 'none', color: 'var(--text-primary)', fontFamily: 'monospace' }}
                          /> : <input type="text" value={val} onChange={e => {
                            const newProps = { ...item.componentProps };
                            newProps[field] = { ...newProps[field], value: e.target.value };
                            onUpdateItem(channelIndex, j, { componentProps: newProps });
                          }} title={attrStr || undefined} />}
                          {attrStr && (
                            <span style={{ color: 'var(--text-muted)', fontSize: 9, flexShrink: 0 }}>{attrStr}</span>
                          )}
                          <button
                            onClick={() => onEditCompProp(channelIndex, j, field)}
                            style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 3,
                              cursor: 'pointer', fontSize: 9, padding: '0 3px', color: '#3b82f6', flexShrink: 0 }}
                            title={tr('用表达式编辑器打开', 'Open in Expression Editor')}
                          >📐</button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          {items.length === 0 && (
            <div style={{ color: 'var(--text-muted)', fontSize: 10, padding: '4px 0' }}>{tr('空通道', 'Empty Channel')}</div>
          )}
          <button
            onClick={() => onAddItem(channelIndex)}
            style={{ marginTop: 4, padding: '2px 8px', fontSize: 10, cursor: 'pointer',
              background: 'var(--bg-secondary)', border: '1px solid var(--border)', borderRadius: 3, width: '100%' }}
          >{tr('+ 添加组件', '+ Add Component')}</button>
        </div>
      )}
    </div>
  );
}

// Extract editable properties from an expression tree
function extractProperties(expr: any): { role: string; value: string }[] {
  if (!expr || !expr.kind) return [];
  const props: { role: string; value: string }[] = [];
  function walk(node: any, depth: number = 0) {
    if (!node) return;
    if (node.kind === 'property' && node.name) {
      props.push({ role: 'property', value: node.name });
    }
    if (node.kind === 'value' && depth > 0) {
      props.push({ role: 'value', value: String(node.value) });
    }
    if (node.children) {
      for (const child of node.children) walk(child, depth + 1);
    }
    if (node.operand) walk(node.operand, depth + 1);
  }
  walk(expr);
  return props;
}

// Convert an expression tree back to a string representation
function exprToString(expr: any): string {
  if (!expr || !expr.kind) return '0';
  switch (expr.kind) {
    case 'value': return String(expr.value);
    case 'property': return expr.name || '';
    case 'product': {
      const parts = (expr.children || []).map(exprToString);
      return parts.join(' * ');
    }
    case 'sum': {
      const parts = (expr.children || []).map(exprToString);
      return parts.join(' + ');
    }
    case 'difference': {
      const parts = (expr.children || []).map(exprToString);
      return parts.join(' - ');
    }
    case 'quotient': {
      const parts = (expr.children || []).map(exprToString);
      return parts.join(' / ');
    }
    case 'pow': {
      const parts = (expr.children || []).map(exprToString);
      return `pow(${parts.join(', ')})`;
    }
    case 'sin': case 'cos': case 'tan':
    case 'asin': case 'acos': case 'atan':
    case 'sqrt': case 'abs': case 'exp':
      return `${expr.kind}(${exprToString(expr.children?.[0])})`;
    case 'ifthen':
      return `if(${exprToString(expr.children?.[0])}, ${exprToString(expr.children?.[1])}, ${exprToString(expr.children?.[2])})`;
    default: return '?';
  }
}

// Update a property or value in an expression tree
function updatePropertyInExpr(expr: any, role: string, newVal: string): any {
  if (!expr || !expr.kind) return expr;
  let found = false;
  function walk(node: any, depth: number = 0): any {
    if (!node || found) return node;
    if (node.kind === 'property' && depth > 0 && role === 'property') {
      found = true;
      return { ...node, name: newVal };
    }
    if (node.kind === 'value' && depth > 0 && role === 'value') {
      found = true;
      return { ...node, value: parseFloat(newVal) || 0 };
    }
    if (node.children) {
      return { ...node, children: node.children.map((c: any) => walk(c, depth + 1)) };
    }
    if (node.operand) {
      return { ...node, operand: walk(node.operand, depth + 1) };
    }
    return node;
  }
  return walk(expr);
}
