import { useState } from 'react';
import { uiText } from '../../i18n';
import type { SpawnPoint } from '../../sim/sceneDocument';
import SceneNumberField from './SceneNumberField';
import type { SceneEditor } from './useSceneEditor';

export default function SceneSpawnSettings({ editor }: { editor: SceneEditor }) {
  const [selected, setSelected] = useState(0);
  const { spawns = [], defaultSpawn } = editor.document;
  const index = Math.min(selected, spawns.length - 1);
  const point = spawns[index];

  function update(patch: Partial<SpawnPoint>) {
    editor.updateDocument({ spawns: spawns.map((item, i) => i === index ? { ...item, ...patch } : item) });
  }

  function add() {
    editor.updateDocument({ spawns: [...spawns, {
      name: uiText('出生点 {0}', 'Spawn point {0}', spawns.length + 1), east: 0, south: 0, height: 0, yaw: 0,
    }], defaultSpawn: defaultSpawn ?? 0 });
    setSelected(spawns.length);
  }

  function remove() {
    const rest = spawns.filter((_, i) => i !== index);
    const previous = defaultSpawn ?? 0;
    editor.updateDocument({ spawns: rest, defaultSpawn: rest.length ? (index === previous ? 0 : previous - Number(index < previous)) : undefined });
    setSelected(Math.max(0, index - 1));
  }

  return <details className="scene-editor-section">
    <summary>{uiText('出生点', 'Spawn points')}</summary>
    <div className="scene-editor-actions">
      {point && <select aria-label={uiText('选择出生点', 'Select spawn point')} value={index} onChange={event => setSelected(Number(event.target.value))}>
        {spawns.map((item, i) => <option value={i} key={i}>{item.name}{i === (defaultSpawn ?? 0) ? uiText('（默认）', ' (default)') : ''}</option>)}
      </select>}
      <button type="button" className="scene-action" disabled={editor.busy || spawns.length >= 32} onClick={add}>{uiText('添加', 'Add')}</button>
      {point && <>
        <button type="button" className="scene-action" disabled={editor.busy || index === (defaultSpawn ?? 0)}
          onClick={() => editor.updateDocument({ defaultSpawn: index })}>{uiText('设为默认', 'Set default')}</button>
        <button type="button" className="scene-action" disabled={editor.busy} onClick={remove}>{uiText('删除', 'Remove')}</button>
      </>}
    </div>
    {point && <fieldset disabled={editor.busy} key={index}>
      <label className="scene-editor-name">{uiText('名称', 'Name')}<input maxLength={100} defaultValue={point.name}
        onBlur={event => { const name = event.target.value.trim(); if (name) update({ name }); event.target.value = name || point.name; }} /></label>
      {([
        ['east', uiText('东向（米）', 'East (m)'), 1e5],
        ['south', uiText('南向（米）', 'South (m)'), 1e5],
        ['height', uiText('地面高度偏移（米）', 'Ground height offset (m)'), 1e5],
        ['yaw', uiText('航向（度）', 'Heading (deg)'), 360],
      ] as const).map(([key, label, limit]) => <label className="scene-editor-name" key={key}>
        {label}<SceneNumberField label={label} min={-limit} max={limit} value={point[key]} onChange={value => update({ [key]: value })} />
      </label>)}
    </fieldset>}
  </details>;
}
