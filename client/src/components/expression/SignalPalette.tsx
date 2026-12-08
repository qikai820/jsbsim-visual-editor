import type { DragEvent } from 'react';
import { uiText, useLanguage } from '../../i18n';
import { COMPONENT_META, signalComponentName } from '../../utils/signalGraph';
import AviationIcon from '../AviationIcon';
import OperatorSymbol from './OperatorSymbol';
import PaletteFrame from './PaletteFrame';
import { useComponentHelpMenu } from '../help/useComponentHelpMenu';

const groups = [
  { name: '控制与增益', englishName: 'Control & Gain',
    types: ['pure_gain', 'pid', 'scheduled_gain', 'integrator', 'bias', 'deadband'] },
  { name: '函数与逻辑', englishName: 'Functions & Logic',
    types: ['function', 'fcs_function', 'switch'] },
  { name: '基础运算', englishName: 'Arithmetic',
    types: ['constant', 'summer', 'difference', 'product', 'quotient', 'pow', 'atan2'] },
  { name: '滤波器', englishName: 'Filters',
    types: ['lag_filter', 'lead_lag_filter', 'second_order_filter', 'washout_filter'] },
  { name: '执行与运动', englishName: 'Actuation & Motion',
    types: ['actuator', 'aerosurface_scale', 'kinematic', 'angle'] },
  { name: '传感器与导航', englishName: 'Sensors & Navigation',
    types: ['sensor', 'gyro', 'accelerometer', 'magnetometer', 'waypoint_distance', 'waypoint_heading'] },
];

export default function SignalPalette({ onAdd, functionOnly, scopeOnly }: {
  onAdd: (type: string) => void;
  functionOnly?: boolean;
  scopeOnly?: boolean;
}) {
  const { isZh } = useLanguage();
  const { openHelpMenu, componentHelp } = useComponentHelpMenu();
  const startDrag = (event: DragEvent<HTMLButtonElement>, type: string) => {
    event.dataTransfer.setData('application/signal-component', type);
    event.dataTransfer.effectAllowed = 'copy';
  };
  const renderButton = (type: string) => {
    const label = signalComponentName(type, isZh);
    return <button
      key={type}
      type="button"
      className="expr-palette-item"
      style={{ borderLeftColor: COMPONENT_META[type]?.color }}
      aria-label={label}
      title={uiText('添加{0}', 'Add {0}', label)}
      onClick={() => onAdd(type)}
      onContextMenu={event => openHelpMenu(event, { family: 'signal', type })}
      draggable
      onDragStart={event => startDrag(event, type)}
    >
      <OperatorSymbol kind={type} />
      <span className="expr-palette-name">{label}</span>
    </button>;
  };

  return <PaletteFrame title={uiText('组件', 'Components')} storageKey="jsbsim-signal-palette-collapsed"
    className={`signal-palette${functionOnly ? ' signal-palette--functions' : ''}`}
    action={<button type="button" className="expr-palette-item monitor-palette-button" draggable
      onContextMenu={event => openHelpMenu(event, { family: 'aircraft', type: 'scope' })}
      onDragStart={event => startDrag(event, 'scope')} onClick={() => onAdd('scope')}>
      <AviationIcon type="scope" size={15} />{uiText('示波器', 'Scope')}
    </button>}>
    {!scopeOnly && (functionOnly ? renderButton('function') : groups.map(({ name, englishName, types }) => (
      <details key={name} open>
        <summary>{isZh ? name : englishName}</summary>
        <div className="palette-frame-items">{types.map(renderButton)}</div>
      </details>
    )))}
    {componentHelp}
  </PaletteFrame>;
}
