import type { AircraftNodeData, ComponentDef } from '../../types';
import { aircraftPresentation } from '../../utils/componentPresentation';
import { useLanguage } from '../../i18n';

export default function AircraftCardDetails({ data, def, connections }: {
  data: AircraftNodeData; def: ComponentDef; connections?: number;
}) {
  const { isZh } = useLanguage();
  const { title, subtitle, metrics, inputs, outputs } = aircraftPresentation(data, def, isZh);
  const separator = isZh ? '、' : ', ';
  return <div className="aircraft-selection-details">
    <strong>{title}</strong>
    {connections !== undefined && <span className="aircraft-detail-instance">{subtitle}</span>}
    {metrics.map(m => <span key={m.label}>{m.label} <b>{[m.value, m.unit].filter(Boolean).join(' ')}</b></span>)}
    <span>{connections === undefined ? (isZh ? '默认参数' : 'Default Parameters') :
      isZh ? `${connections} 条直接连接` : `${connections} direct ${connections === 1 ? 'connection' : 'connections'}`}</span>
    {inputs.length > 0 && <span>{isZh ? '输入' : 'Inputs'} {inputs.map(p => p.label).join(separator)}</span>}
    {outputs.length > 0 && <span>{isZh ? '输出' : 'Outputs'} {outputs.map(p => p.label).join(separator)}</span>}
  </div>;
}
