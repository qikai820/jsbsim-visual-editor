import { memo } from 'react';
import { type NodeProps } from '@xyflow/react';
import { SIGNAL_ENDPOINT_SIZE } from '../../utils/diagramPortGeometry';
import { DiagramPort } from './OperatorBlock';
import { useDiagramNodeInternals } from './useDiagramNodeInternals';

interface SignalEndData {
  signalRole: 'source' | 'sink';
  signalName: string;
  [key: string]: any;
}

function shortName(s: string): string {
  if (!s) return '—';
  return s.split('/').pop() || s;
}

function SignalEndNode({ id, data, selected }: NodeProps) {
  const d = data as SignalEndData;
  const isSource = d.signalRole === 'source';
  const color = isSource ? '#16796d' : '#62519c';
  useDiagramNodeInternals(id, JSON.stringify([d.signalName, isSource]));

  return (
    <div
      className={`sig-end ${isSource ? 'sig-end-source' : 'sig-end-sink'} ${selected ? 'selected' : ''}`}
      style={{ ...SIGNAL_ENDPOINT_SIZE, '--block-color': color } as React.CSSProperties}
      title={isSource && d.initialValue !== undefined ? undefined : d.signalName}
    >
      {!isSource && (
        <DiagramPort id="in" />
      )}
      <span className="sig-end-label">{shortName(d.signalName)}</span>
      {isSource && d.initialValue !== undefined && <span className="sig-end-tooltip" role="tooltip">
        <strong>{d.signalName}</strong>
        <span>初始值 <b>{d.initialValue}</b></span>
      </span>}
      {isSource && (
        <DiagramPort id="out" output />
      )}
    </div>
  );
}

export default memo(SignalEndNode);
