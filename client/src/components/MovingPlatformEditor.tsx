import { useId } from 'react';
import type { AircraftNode } from '../types';
import { movingPlatformDefinition, movingPlatformParameters as parameters } from '../utils/movingPlatformConfig';
import { aircraftComponentName } from '../utils/componentPresentation';
import { useLanguage } from '../i18n';
import FloatInput from './FloatInput';
import PropertyPanelHeader from './PropertyPanelHeader';

const groupNames: Record<string, string> = {
  场景: 'Scenario', 自定义运动: 'Custom Motion', 双杆: 'Dual Guide Rails', 甲板: 'Deck', 传感器: 'Sensors',
};

const fieldNames: Record<(typeof parameters)[number]['id'], string> = {
  ShipCollision: 'Hull Mesh and Deck Landing', CollisionRadius: 'Aircraft Collision Radius',
  Enabled: 'Enabled', ContactMode: 'Contact Mode', Scenario: 'Scenario',
  SpeedN: 'North Velocity', SpeedE: 'East Velocity', Roll: 'Roll Amplitude', Pitch: 'Pitch Amplitude',
  Heave: 'Heave Amplitude', YawRate: 'Yaw Rate', JamL: 'Jam Left Rail', JamR: 'Jam Right Rail',
  Ramp: 'Speed Ramp Time', RollPeriod: 'Roll Period', PitchPeriod: 'Pitch Period',
  HeavePeriod: 'Heave Period', RollPhase: 'Roll Phase', PitchPhase: 'Pitch Phase',
  HeavePhase: 'Heave Phase', AccelN: 'North Acceleration', AccelE: 'East Acceleration',
  OffsetN: 'North Offset', OffsetE: 'East Offset', OffsetD: 'Down Offset', Length: 'Rail Length',
  Spacing: 'Rail Spacing', Sleeve: 'Sleeve Length', Clearance: 'Radial Clearance',
  LateralK: 'Lateral Stiffness', LateralC: 'Lateral Damping', AxialK: 'Stop / Jam Stiffness',
  AxialC: 'Axial Damping', RailMu: 'Rail Friction Coefficient', CgZ: 'Sleeve Height Above CG',
  Invalid: 'Rail Sensor Failure Mask (0–3)', DeckLength: 'Deck Length', DeckWidth: 'Deck Width',
  DeckZ: 'Downward Deck Offset', FootX: 'Gear Longitudinal Half Spacing',
  FootY: 'Gear Lateral Half Spacing', FootZ: 'Contact Point Distance Below CG',
  DeckK: 'Contact Point Stiffness', DeckC: 'Contact Point Damping', StaticMu: 'Static Friction Limit',
  DynamicMu: 'Dynamic Friction Coefficient', Slip: 'Friction Regularization Speed',
  Delay: 'Rail Sensor Delay', Noise: 'Uniform Stroke Noise Amplitude',
  InitialAgl: 'Initial CG Height Above Ground', FixedPitch: 'Fixed Pitch', FixedRoll: 'Fixed Roll',
};

export default function MovingPlatformEditor({node,onChange,onRemove}:{node:Pick<AircraftNode,'data'>;onChange:(p:Record<string,any>)=>void;onRemove:()=>void}) {
  const nameId = useId();
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const title = aircraftComponentName(movingPlatformDefinition, isZh);
  const p=node.data.params;
  const choices:Record<string,string[]>={
    'moving-platform/enabled': isZh ? ['关闭','启用'] : ['Disabled','Enabled'],
    'moving-platform/ship-collision': isZh ? ['关闭（仅原接触模型）','船体碰撞与甲板降落']
      : ['Off (Original Contact Model)','Hull Collision and Deck Landing'],
    'moving-platform/contact-mode': isZh ? ['移动甲板','双杆导向','甲板与双杆']
      : ['Moving Deck','Dual Guide Rails','Deck and Rails'],
    'scenario/mode': isZh ? ['静止','3 m/s 行进','3 m/s 轻晃','5 m/s 强晃','左杆卡滞','右杆卡滞','自定义']
      : ['Stationary','3 m/s Forward','3 m/s Light Motion','5 m/s Heavy Motion','Left Rail Jam','Right Rail Jam','Custom'],
  };
  return <div className="property-panel property-inspector" data-testid="moving-platform-editor">
    <PropertyPanelHeader title={title} icon={movingPlatformDefinition.icon}
      color={movingPlatformDefinition.color} onRemove={onRemove} />
    <div className="field-row inspector-inline-field">
      <label htmlFor={nameId}>{tr('名称','Name')}</label>
      <input id={nameId} type="text" value={p.name || title} onChange={e=>onChange({name:e.target.value})}/>
    </div>
    <p className="inspector-note">{tr('修改后保存并重新加载模型。','Save and reload the model to apply changes.')}</p>
    {[...new Set(parameters.map(x=>x.group))].map(group=><details className="inspector-disclosure" key={group} open={group==='场景'}>
      <summary>{tr(group,groupNames[group])}</summary>
      {parameters.filter(x=>x.group===group).map(def=>{
        const labelZh = def.id === 'FixedPitch' ? '固定俯仰角' : def.id === 'FixedRoll' ? '固定横滚角' : def.label;
        const label = tr(labelZh, fieldNames[def.id]);
        return <div className="field-row inspector-inline-field" key={def.path}>
        <label htmlFor={`${nameId}-${def.path}`} title={def.path}>{label}</label>
        {choices[def.path] ? <select id={`${nameId}-${def.path}`} aria-label={label} value={Number(p[def.path] ?? def.default)} onChange={e=>onChange({[def.path]:Number(e.target.value)})}>{choices[def.path].map((label,index)=><option key={index} value={index}>{label}</option>)}</select>
          : <div className="inspector-quantity">
            <FloatInput id={`${nameId}-${def.path}`} aria-label={label} value={Number(p[def.path] ?? def.default)} onValueChange={value=>onChange({[def.path]:value})}/>
            {def.unit && <span className="unit-label" title={def.unit}>{def.unit}</span>}
          </div>}
        </div>;
      })}
    </details>)}
    <p className="inspector-note">{tr('开启船体网格后，船舷、驾驶舱和甲板随平台运动参与碰撞。需要支持 moving_platform_mesh 的仿真固件。',
      'The hull mesh enables collision with moving sides, cockpit and deck. Simulator firmware must support moving_platform_mesh.')}</p>
    <p className="inspector-note">{tr('坐标为北东地和前右下，几何单位为米。机体包络用于船舷和驾驶舱避穿透，甲板支撑与摩擦使用原起落架参数；关闭网格时使用原四点甲板接触。双杆离杆后不自动回收接合。杆间距、间隙和接触系数需按实物标定。',
      'Coordinates are north/east/down and forward/right/down, in meters. The aircraft envelope prevents penetration of the hull sides and cockpit. Deck support and friction use the original gear parameters. With the mesh off, the original four-point deck contact applies. Rails do not re-engage after separation. Calibrate spacing, clearance and contact coefficients against the hardware.')}</p>
  </div>;
}
