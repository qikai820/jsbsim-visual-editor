import { uiText } from '../../i18n';
import { memo } from 'react';
import { type NodeProps } from '@xyflow/react';
import { SIGNAL_ENDPOINT_HEIGHT, SIGNAL_ENDPOINT_MAX_WIDTH, SIGNAL_ENDPOINT_MIN_WIDTH, signalEndpointLabel } from '../../utils/diagramPortGeometry';
import { DiagramPort } from './OperatorBlock';
import { useDiagramNodeInternals } from './useDiagramNodeInternals';

interface SignalEndData {
  signalRole: 'source' | 'sink';
  signalName: string;
  [key: string]: any;
}

function SignalEndNode({ id, data, selected }: NodeProps) {
  const d = data as SignalEndData;
  const isSource = d.signalRole === 'source';
  const color = isSource ? '#16796d' : '#62519c';
  useDiagramNodeInternals(id, JSON.stringify([d.signalName, isSource]));

  return (
    <div
      className={`sig-end ${isSource ? 'sig-end-source' : 'sig-end-sink'} ${selected ? 'selected' : ''}`}
      style={{ minWidth: SIGNAL_ENDPOINT_MIN_WIDTH, maxWidth: SIGNAL_ENDPOINT_MAX_WIDTH,
        height: SIGNAL_ENDPOINT_HEIGHT, '--block-color': color } as React.CSSProperties}
      title={isSource && d.initialValue !== undefined ? undefined : d.signalName}
    >
      {!isSource && (
        <DiagramPort id="in" />
      )}
      <span className="sig-end-label" dir="rtl"><bdi dir="ltr">{signalEndpointLabel(d.signalName)}</bdi></span>
      {isSource && d.initialValue !== undefined && <span className="sig-end-tooltip" role="tooltip">
        <strong>{d.signalName}</strong>
        <span>{uiText("初始值 ", "Initial value ")}<b>{d.initialValue}</b></span>
      </span>}
      {isSource && (
        <DiagramPort id="out" output />
      )}
    </div>
  );
}

export default memo(SignalEndNode);
