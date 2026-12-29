import { uiText } from '../../i18n';
import { DEFAULT_THIRD_PERSON_CAMERA, type ThirdPersonCamera } from '../../sim/flightSceneState';
import SceneNumberField from './SceneNumberField';

const fields = [
  { zh: '位置（米）', en: 'Position (m)', axes: [['back', '后移', 'Back'], ['right', '右移', 'Right'], ['up', '上移', 'Up']] },
  { zh: '方向（度）', en: 'Orientation (°)', axes: [['yaw', '偏航', 'Yaw'], ['pitch', '俯仰', 'Pitch'], ['roll', '横滚', 'Roll']] },
] as const;

export default function ThirdPersonSettings({ camera, onChange }: {
  camera: ThirdPersonCamera;
  onChange: (settings: Partial<ThirdPersonCamera>) => void;
}) {
  return <div className="scene-third-person-settings">
    <p className="scene-muted">{uiText('位置和方向均相对机体。负值沿相反方向。', 'Position and orientation are relative to the aircraft. Negative values reverse the direction.')}</p>
    {fields.map(({ zh, en, axes }) => <fieldset key={en} className="scene-transform-field">
      <legend>{uiText(zh, en)}</legend>
      <div>{axes.map(([key, zh, en]) => {
        const label = uiText(zh, en);
        return <label key={key}>
          <span>{label}</span>
          <SceneNumberField label={label} value={camera[key]} onChange={value => onChange({ [key]: value })} />
        </label>;
      })}</div>
    </fieldset>)}
    <button type="button" className="scene-action" onClick={() => onChange(DEFAULT_THIRD_PERSON_CAMERA)}>{uiText('恢复默认', 'Reset to defaults')}</button>
  </div>;
}
