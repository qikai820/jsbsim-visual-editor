import { useId, useRef, useState } from 'react';
import { useLanguage } from '../i18n';

const labels = [
  'No Rotation', 'Yaw 45°', 'Yaw 90°', 'Yaw 135°', 'Yaw 180°', 'Yaw 225°', 'Yaw 270°', 'Yaw 315°',
  'Roll 180°', 'Roll 180° + Yaw 45°', 'Roll 180° + Yaw 90°', 'Roll 180° + Yaw 135°',
  'Pitch 180°', 'Roll 180° + Yaw 225°', 'Roll 180° + Yaw 270°', 'Roll 180° + Yaw 315°',
  'Roll 90°', 'Roll 90° + Yaw 45°', 'Roll 90° + Yaw 90°', 'Roll 90° + Yaw 135°',
  'Roll 270°', 'Roll 270° + Yaw 45°', 'Roll 270° + Yaw 90°', 'Roll 270° + Yaw 135°',
  'Pitch 90°', 'Pitch 270°', 'Pitch 180° + Yaw 90°', 'Pitch 180° + Yaw 270°',
  'Roll 90° + Pitch 90°', 'Roll 180° + Pitch 90°', 'Roll 270° + Pitch 90°',
  'Roll 90° + Pitch 180°', 'Roll 270° + Pitch 180°', 'Roll 90° + Pitch 270°',
  'Roll 180° + Pitch 270°', 'Roll 270° + Pitch 270°', 'Roll 90° + Pitch 180° + Yaw 90°',
  'Roll 90° + Yaw 270°', 'Roll 90° + Pitch 68° + Yaw 293°', 'Pitch 315°', 'Roll 90° + Pitch 315°',
];
const choices = [{ id: '', label: 'Use Input Signal Directly' },
  ...labels.map((label, id) => ({ id: String(id), label: `${id} · ${label}` }))];
const rotationLabelZh = (label: string) => label.replace('Use Input Signal Directly', '直接使用输入信号')
  .replace('No Rotation', '无旋转').replace('Roll', '滚转').replace('Pitch', '俯仰').replace('Yaw', '偏航');
const rotationLabels = choices.map(choice => ({
  ...choice,
  zh: rotationLabelZh(choice.label),
}));
const searchKey = (text: string) => text.toLowerCase().replace(/[\s_°+]/g, '');

export default function HilImuRotationField({ value, onChange }: {
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const [query, setQuery] = useState('');
  const dropdown = useRef<HTMLDetailsElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const selected = rotationLabels.find(choice => choice.id === value);
  const filter = searchKey(query);
  const matches = rotationLabels.filter(choice => /^\d+$/.test(filter) ? choice.id.startsWith(filter)
    : searchKey(choice.label).includes(filter) || searchKey(choice.zh).includes(filter));

  function close() {
    if (!dropdown.current?.open) return;
    dropdown.current.open = false;
    dropdown.current.querySelector('summary')?.focus();
  }

  function choose(id: string) {
    onChange(id);
    close();
  }

  return <div className="field-row hil-imu-rotation">
    <label id={`${id}-label`}>{tr('IMU 旋转', 'IMU Rotation')}</label>
    <details ref={dropdown} onToggle={event => {
      if (event.currentTarget.open) {
        setQuery('');
        search.current?.focus();
      }
    }} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        event.currentTarget.open = false;
      }
    }} onKeyDown={event => {
      if (event.key === 'Escape' && event.currentTarget.open) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    }}>
      <summary aria-labelledby={`${id}-label ${id}-value`}>
        <span id={`${id}-value`}>{selected ? tr(selected.zh, selected.label) : tr(`无效编号 ${value}`, `Invalid Rotation ID ${value}`)}</span>
      </summary>
      <div className="hil-imu-rotation-options">
        <input type="text" ref={search} aria-label={tr('搜索旋转编号或方向', 'Search Rotation ID or Direction')}
          placeholder={tr('搜索编号或方向', 'Search by ID or direction')}
          value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            const exact = filter ? matches.find(choice => choice.id === filter) : undefined;
            const option = exact ?? (matches.length === 1 ? matches[0] : undefined);
            if (option) choose(option.id);
          }} />
        <div className="hil-imu-rotation-list">
          {matches.map(choice => <button key={choice.id} type="button" aria-pressed={choice === selected}
            onClick={() => choose(choice.id)}>{tr(choice.zh, choice.label)}</button>)}
          {!matches.length && <small>{tr('无匹配的旋转方向', 'No matching rotation')}</small>}
        </div>
      </div>
    </details>
    <small>{tr('编号与 PX4 的 SENS_BOARD_ROT 对应。旋转使用机体坐标系的 XYZ 输入，重新加载模型后生效。',
      'IDs match PX4 SENS_BOARD_ROT. Rotation uses body-frame XYZ inputs and takes effect after the model reloads.')}</small>
  </div>;
}
