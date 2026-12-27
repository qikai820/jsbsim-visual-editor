import { memo, useContext, useMemo, type CSSProperties } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { AircraftNodeData, ComponentDef } from '../../types';
import { AIRCRAFT_PROPERTY_INPUT, getComponentDef } from '../../utils/componentDefs';
import { aircraftCardWidth, aircraftOutlineSize, aircraftPresentation, AIRCRAFT_PIN_REACH } from '../../utils/componentPresentation';
import { useDiagramNodeInternals } from '../expression/useDiagramNodeInternals';
import { useLanguage } from '../../i18n';
import AviationIcon from '../AviationIcon';
import AircraftOutline from './AircraftOutline';
import OriginalAircraftNode from './OriginalAircraftNode';
import { CanvasDensityContext, RepeatedAircraftTypesContext } from './canvasDensity';
import './aircraftCards.css';
import { MechanismContext } from '../../urdf/canvasBridge';

function AircraftNode(props: NodeProps) {
  const { id } = props;
  const data = props.data as unknown as AircraftNodeData;
  const density = useContext(CanvasDensityContext);
  const def = getComponentDef(data.componentType);
  const mount = useContext(MechanismContext)?.anchor === id;
  // Changing interface type can replace ports even when the card size stays identical.
  useDiagramNodeInternals(id, [density, data.componentType, data.params?.type,mount].join('|'));
  if (!def) return null;
  return <>
    {density === 'original' ? <OriginalAircraftNode {...props} /> :
      <AircraftCard data={data} def={def} compact={density === 'compact'} selected={props.selected} isConnectable={props.isConnectable} />}
    {mount && <Handle type="source" position={Position.Bottom} id="urdf-model"
      isConnectable={false} style={{opacity:0,pointerEvents:'none'}}/>}
  </>;
}

function AircraftPorts({ ports, type, isConnectable, sample, directionLabel }: {
  ports: ComponentDef['inputs']; type: 'target' | 'source'; isConnectable: boolean; sample: boolean; directionLabel: string;
}) {
  if (!ports.length) return null;
  const position = type === 'target' ? Position.Left : Position.Right;
  return <div className={`aircraft-ports aircraft-ports-${position}`} data-multiple={ports.length > 1 || undefined}>
    {ports.map(port => <div className="aircraft-pin" key={port.id}>
      {sample
        ? <i className="aircraft-pin-handle" aria-hidden="true" />
        : <Handle type={type} position={position} id={port.id} isConnectable={isConnectable && port.id !== AIRCRAFT_PROPERTY_INPUT.id}
            className="aircraft-pin-handle" title={port.label} aria-label={`${directionLabel} · ${port.label}`} />}
      <span className="aircraft-pin-label" title={port.label}>{port.label}</span>
    </div>)}
  </div>;
}

export function AircraftCard({ data, def, compact = false, selected = false, isConnectable = true, sample = false }: {
  data: AircraftNodeData; def: ComponentDef; compact?: boolean; selected?: boolean; isConnectable?: boolean; sample?: boolean;
}) {
  const { isZh } = useLanguage();
  const { title, subtitle, tag, metrics, compactMetric, color, hil, inputs, outputs } = useMemo(() => aircraftPresentation(data, def, isZh), [data, def, isZh]);
  const repeated = useContext(RepeatedAircraftTypesContext).has(def.type);
  const { width, height } = aircraftOutlineSize(def.type, inputs.length, outputs.length, !!hil);
  const drillable = ['system', 'flight_control', 'aero_coefficients'].includes(def.type);
  const compactValue = compact && compactMetric ? [compactMetric.value, compactMetric.unit].filter(Boolean).join(' ') : '';
  const inputLabel = isZh ? '输入' : 'Input';
  const outputLabel = isZh ? '输出' : 'Output';
  const openLabel = isZh ? '双击进入模块画布' : 'Double-click to open the module';
  const tip = [title, subtitle, ...metrics.map(m => [m.label, m.value, m.unit].filter(Boolean).join(' ')),
    ...inputs.map(p => `${inputLabel} · ${p.label}`), ...outputs.map(p => `${outputLabel} · ${p.label}`),
    drillable ? openLabel : ''].filter(Boolean).join('\n');

  return <div className={`aircraft-node aircraft-card ${compact ? 'aircraft-card-compact' : 'aircraft-card-outline'} ${selected ? 'selected' : ''}
    ${drillable ? 'aircraft-node-module' : ''} ${data.params?.disabled ? 'module-commented' : ''}`}
    style={{ '--component-color': color, '--standard-card-width': (compact ? aircraftCardWidth(inputs.length) : width) + 'px',
      '--outline-height': height + 'px', '--pin-reach': AIRCRAFT_PIN_REACH + 'px' } as CSSProperties}
    data-component={def.type} data-hil={hil ? true : undefined} title={tip}>
    {!compact && <AircraftOutline type={def.type} />}
    {data.params?.disabled && <span className="module-commented-badge">{isZh ? '已注释' : 'Commented Out'}</span>}
    <AircraftPorts ports={inputs} type="target" isConnectable={isConnectable} sample={sample} directionLabel={inputLabel} />
    <div className="aircraft-card-heading">
      <span className="aircraft-card-icon"><AviationIcon type={def.type} piston={data.params?.engine_type === 'piston'} size={compact ? 18 : 24} /></span>
      <div className="aircraft-card-name">
        <span className="node-label">{title}</span>
        {compact && (compactValue ? <span className="aircraft-card-subtitle aircraft-card-summary">
          {subtitle !== def.type && <span className="aircraft-card-instance" title={subtitle}>{subtitle}</span>}
          <span className="aircraft-card-reading" title={`${compactMetric.label} ${compactValue}`}>{compactValue}</span>
        </span> : <span className="aircraft-card-subtitle" title={subtitle}>{subtitle}</span>)}
      </div>
      {!compact && tag && <span className="aircraft-outline-tag" data-repeated={repeated || undefined} title={subtitle}>{tag}</span>}
        {compact && drillable && <span className="aircraft-drill" aria-label={openLabel}>⤢</span>}
    </div>
    <div className="aircraft-card-details">
      {hil && <div className="node-hil-transport" data-transport={hil.transport}>{hil.label}</div>}
      {!compact && metrics.length > 0 && <div className="aircraft-card-metrics">
        {(hil ? metrics : metrics.slice(0, 1)).map(metric => <div key={metric.label} className="aircraft-card-metric" title={[metric.label, metric.value, metric.unit].filter(Boolean).join(' ')}>
          <span>{metric.label}</span><strong>{metric.value}{metric.unit && <small>{metric.unit}</small>}</strong>
        </div>)}
      </div>}
    </div>
    <AircraftPorts ports={outputs} type="source" isConnectable={isConnectable} sample={sample} directionLabel={outputLabel} />
  </div>;
}
export default memo(AircraftNode);
