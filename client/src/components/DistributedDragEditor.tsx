import { useState } from 'react';
import { useLanguage } from '../i18n';
import { dragAxes, dragParameters, type DragTable } from '../sim/distributedDrag';
import FloatInput from './FloatInput';

function stationLabel(name: string, zh: boolean) {
  if (!zh) return name.replace(/_/g, ' ');
  const labels: Record<string, string> = {
    fuselage: '机身', gps_and_electronics: 'GPS 与电子设备',
    tail_motor_upper: 'M5 · 上尾电机', tail_motor_lower: 'M6 · 下尾电机',
    motor_right_upper: 'M1 · 右上电机', motor_right_lower: 'M2 · 右下电机',
    motor_left_upper: 'M3 · 左上电机', motor_left_lower: 'M4 · 左下电机',
  };
  return labels[name] || name.replace(/^cross_left_/, '左横臂 · ').replace(/^cross_right_/, '右横臂 · ')
    .replace(/^tail_tube_/, '尾管 · ').replace(/^leg_(\d+)_/, '起落架 $1 · ');
}

export default function DistributedDragEditor({table, onChange}: {
  table: DragTable; onChange: (next: DragTable) => void;
}) {
  const {isZh} = useLanguage();
  const [name, setName] = useState('');
  const [invalid, setInvalid] = useState(false);
  const fields = dragParameters(table);
  const station = table.children?.find(item => item.attrs.name === name) ?? table.children?.[0];
  if (!fields.length || !station) return null;
  const {x,y,z,tilted} = station.attrs;
  const input = (path: string, label: string) => {
    const key = table.attrs.prefix + path;
    const value = fields.find(field => field.key === key)?.value;
    return <div className="field-row inspector-inline-field" key={key}>
      <label htmlFor={key}>{label}</label>
      <FloatInput id={key} value={value} formatValue={String} onValueChange={next => {
        if (next < 0 || next > 1e12) { setInvalid(true); return; }
        setInvalid(false);
        onChange({...table, properties: table.properties.map(field => field.value === key
          ? {...field, attrs: {...field.attrs, value: String(next)}} : field)});
      }}/>
    </div>;
  };
  return <details open className="distributed-drag" data-testid="distributed-drag"
    style={{borderBottom:'1px solid var(--border, #ccd6df)', padding:'8px 0', fontSize:12}}>
    <summary style={{cursor:'pointer',fontWeight:600,marginBottom:8}}>
      {isZh ? '分布式阻力' : 'Distributed drag'} · {table.children.length} {isZh ? '处' : 'stations'}
    </summary>
    {input('scale', isZh ? '整体倍率' : 'Scale')}
    <div className="field-row inspector-inline-field">
      <label htmlFor="drag-station">{isZh ? '部件' : 'Station'}</label>
      <select id="drag-station" value={station.attrs.name}
        onChange={event => { setName(event.target.value); setInvalid(false); }}>
        {table.children.map(({attrs}) => <option key={attrs.name} value={attrs.name}>{stationLabel(attrs.name,isZh)}</option>)}
      </select>
    </div>
    <div className="inspector-note" style={{marginBottom:8}}>
      {isZh ? '机体坐标' : 'Body FRD'} ({x}, {y}, {z}) m {tilted === '1' && (isZh ? '· 随舵机倾转' : '· tilting')}
    </div>
    {dragAxes.map(axis => input(station.attrs.name+'/cda-'+axis+'-m2', 'CdA '+axis.toUpperCase()+' (m²)'))}
    {invalid && <span role="alert" style={{color:'#b45309'}}>{isZh ? '数值范围为 0 至 10¹²' : 'Range 0 to 10¹²'}</span>}
    <div className="inspector-note">{isZh ? '开启实时调参后，按 Enter 或移开焦点应用。保存到仿真机后，重启仍生效。'
      : 'With Live Tuning enabled, press Enter or leave the field to apply. Save to the simulator to keep changes.'}</div>
  </details>;
}
