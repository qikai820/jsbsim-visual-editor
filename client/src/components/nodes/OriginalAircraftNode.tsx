import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { uiText, useLanguage } from '../../i18n';
import { AircraftNodeData } from '../../types';
import { AIRCRAFT_PROPERTY_INPUT, getComponentDef } from '../../utils/componentDefs';
import { aircraftInputs, hilInterface, systemComponentTitle } from '../../utils/componentPresentation';
import AviationIcon from '../AviationIcon';
import { getPwmCaptureChannels } from '../../utils/pwmCaptureConfig';

// Extract display value from param (handles both plain number and {value, unit} format)
function displayVal(p: any): string {
  if (p === null || p === undefined) return '0';
  if (typeof p === 'number') return String(p);
  if (typeof p === 'object' && 'value' in p) return String(p.value);
  return String(p);
}

function displayUnit(p: any, fallback?: string): string | undefined {
  if (p && typeof p === 'object' && 'unit' in p && p.unit) return p.unit;
  return fallback;
}

function OriginalAircraftNode({ data, selected, isConnectable }: NodeProps) {
  const { isZh } = useLanguage();
  const nodeData = data as unknown as AircraftNodeData;
  const def = getComponentDef(nodeData.componentType);
  if (!def) return null;

  const isSystem = nodeData.componentType === 'system';
  const isModule = isSystem || nodeData.componentType === 'flight_control';
  const hasContent = isModule && nodeData.params?.channels && nodeData.params.channels !== '[]';
  const nodeInputs = aircraftInputs(def, nodeData.params.type);
  const hil = hilInterface(nodeData);
  const hilInput = hil?.input, hilOutput = hil?.output;
  const hilIo = !!hil;
  const transport = hil?.transport || 'UDP';
  const transportLabel = hil?.label || uiText("网口 UDP", "Ethernet UDP");
  const hilTitle = hil?.title;
  const systemTitle = isSystem ? systemComponentTitle(nodeData, def, isZh) : undefined;
  const paramEntries = hilInput || hilOutput
    ? ['name',
        ...(hilOutput && nodeData.params?.transport !== 'SERIAL' ? ['host'] : []),
        ...(nodeData.params?.transport === 'AUTO' ? ['device', 'port']
          : [nodeData.params?.transport === 'SERIAL' ? 'device' : 'port'])]
        .map(key => [key, def.params[key]] as const)
    : Object.entries(def.params).filter(([key]) => !isSystem || key !== 'name').slice(0, 4);
  let pwmChannels = [] as ReturnType<typeof getPwmCaptureChannels>;
  if (nodeData.componentType === 'pwm_capture') {
    try { pwmChannels = getPwmCaptureChannels(nodeData.params); } catch { /* invalid data is shown in the editor */ }
  }

  return (
    <div
      className={`aircraft-node ${selected ? 'selected' : ''} ${isModule ? 'aircraft-node-module' : ''} ${nodeData.params?.disabled ? 'module-commented' : ''}`}
      style={{ borderColor: def.color }}
      title={isModule ? uiText("双击进入模块信号流画布", "Double-click into modular stream canvas") : undefined}
    >
      {/* Input handles */}
      {nodeInputs.map((input, i) => (
        <Handle
          isConnectable={isConnectable && input.id !== AIRCRAFT_PROPERTY_INPUT.id}
          key={`in-${input.id}`}
          type="target"
          position={Position.Left}
          id={input.id}
          style={{ top: `${((i + 1) / (nodeInputs.length + 1)) * 100}%`, background: def.color }}
          title={input.label}
        />
      ))}

      {/* Header */}
      {nodeData.params?.disabled && <span className="module-commented-badge">{uiText("已注释", "Commented")}</span>}
      <div className="node-header" style={{ background: def.color }}>
        <span className="node-icon"><AviationIcon original type={nodeData.componentType} size={14} /></span>
        <span className="node-label" title={systemTitle ?? (hilIo ? String(nodeData.params?.name || '') : undefined)}>{hilIo ? hilTitle : nodeData.componentType === 'input' || nodeData.componentType === 'output'
          ? `${nodeData.componentType === 'input' ? 'Input' : 'Output'}: ${String(nodeData.params?.name || '')}`
          : systemTitle ?? nodeData.label}</span>
        {isModule && (
          <span className={`node-drill-badge ${hasContent ? '' : 'node-drill-badge-empty'}`} title={uiText("双击进入", "Double-click in.")}>
            ⤢
          </span>
        )}
      </div>

      {/* Body - parameter summary */}
      <div className="node-body">
        {hilIo && <div className="node-hil-transport" data-transport={transport}>{transportLabel}</div>}
        {nodeData.componentType === 'pwm_capture' ? <>
          <div className="node-param"><span className="param-label">{uiText("捕获通道:", "Capture channel:")}</span><span className="param-value">{pwmChannels.length}/10</span></div>
          <div className="node-param"><span className="param-label">{uiText("设备:", "Equipment:")}</span><span className="param-value">{pwmChannels.map(channel => channel.device.replace('/dev/', '')).join(', ')}</span></div>
        </> : paramEntries.map(([key, paramDef]) => {
          const raw = nodeData.params[key];
          const val = key === 'transport'
            ? transportLabel
            : key === 'host' && !String(raw || '').trim() ? '板端默认'
            : displayVal(raw ?? paramDef.default);
          const unit = displayUnit(raw, paramDef.unit);
          // Skip non-displayable params (long strings, JSON arrays)
          if (val.length > 20 || val.startsWith('[')) return null;
          return (
            <div key={key} className="node-param">
              <span className="param-label">{hilIo && key === 'device' && transport === 'AUTO' ? uiText("USB 设备", "USB Devices")
                : hilIo && key === 'baud' && transport === 'AUTO' ? uiText("USB 波特率", "USB Porter Rate")
                : hilIo && key === 'host' ? uiText("UDP 目标 IP", "UDP Objective IP")
                : hilIo && key === 'port' ? uiText("UDP 端口", "UDP Port")
                : key === 'name' && hilInput && transport !== 'SERIAL' ? uiText("监听 IP", "Listening IP") : paramDef.label}:</span>
              <span className="param-value" title={val}>
                {val}{unit ? ` ${unit}` : ''}
              </span>
            </div>
          );
        })}
      </div>

      {/* Output handles */}
      {def.outputs.map((output, i) => (
        <Handle
          isConnectable={isConnectable}
          key={`out-${output.id}`}
          type="source"
          position={Position.Right}
          id={output.id}
          style={{ top: `${((i + 1) / (def.outputs.length + 1)) * 100}%`, background: def.color }}
          title={output.label}
        />
      ))}
    </div>
  );
}

export default memo(OriginalAircraftNode);
