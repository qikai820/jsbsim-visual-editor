import { useRef, useState } from 'react';
import { uiText } from '../../i18n';
import { SCENE_LIBRARY_ASSETS } from '../../sim/sceneLibrary';
import type { useSceneLibrary } from './useSceneLibrary';
import './sceneLibrary.css';

export default function SceneLibraryMenu({ library, disabled }: {
  library: ReturnType<typeof useSceneLibrary>; disabled: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [manage, setManage] = useState(false);
  const { entry, board, busy } = library;
  const running = board?.state === 'running' || board?.state === 'paused';
  const label = busy ? uiText('处理中', 'Working') : library.error ? uiText('操作失败', 'Failed')
    : library.pendingActivation ? uiText('待启动', 'Next start')
    : library.unavailable ? uiText('传感器未就绪', 'Sensors unavailable')
    : library.matches ? uiText('已同步', 'Synced')
    : running && board?.supported ? uiText('待核对', 'Awaiting match') : uiText('本地预览', 'Preview');
  const locked = busy || disabled;
  return <details className="scene-library">
    <summary aria-label={uiText('选择场景', 'Choose scene')} title={label} data-synced={library.matches}>
      <span>{entry?.name ?? uiText('场景', 'Scene')}</span><i aria-hidden="true" />
    </summary>
    <div className="scene-library-menu">
      <header><strong>{uiText('场景库', 'Scene library')}</strong><span role="status">{label}</span></header>
      <div className="scene-library-actions">
        <button disabled={locked} onClick={() => input.current?.click()}>{uiText('导入场景', 'Import scene')}</button>
        <button aria-pressed={manage} onClick={() => setManage(value => !value)}>{uiText('管理场景', 'Manage scenes')}</button>
        {manage && <>
          <button disabled={locked} onClick={() => library.create(false)}>{uiText('新建', 'New')}</button>
          <button disabled={locked || !entry} onClick={() => library.create(true)}>{uiText('复制当前', 'Duplicate')}</button>
          <button disabled={locked || !entry} onClick={library.save}>{uiText('保存布局', 'Save layout')}</button>
        </>}
      </div>
      {entry && (entry.roof || !!library.spawns.length) && <details className="scene-library-options">
        <summary>{uiText('场景设置', 'Scene settings')}</summary>
        <div className="scene-library-settings">
          {entry.roof && <label><input type="checkbox" disabled={locked} checked={library.view.roofHidden}
            onChange={event => library.remember({ roofHidden: event.target.checked })} />{uiText('俯视剖面（隐藏屋顶）', 'Cutaway view (hide roof)')}</label>}
          {!!library.spawns.length && <label>{uiText('出生点', 'Spawn point')} <select disabled={locked} value={library.view.spawn}
            onChange={event => library.remember({ spawn: Number(event.target.value) })}>
            {library.spawns.map((point, index) => <option value={index} key={index}>{point.name}</option>)}
          </select></label>}
        </div>
      </details>}
      {board?.connected && <div className="scene-library-board">
        {board.supported ? <>
          <div className="scene-library-actions">
            <button disabled={locked || !library.canInstall || library.installed} onClick={() => library.synchronize(false)}>
              {library.installed ? uiText('已安装', 'Installed') : uiText('安装到仿真机', 'Install on simulator')}
            </button>
            <button className="scene-library-apply" disabled={locked || !library.canSync} onClick={() => library.synchronize(true)}>
              {running && library.canHotSwitch ? uiText('同步切换', 'Switch simulator scene') : uiText('设为仿真机启动场景', 'Select for next start')}
            </button>
          </div>
          {running && library.canHotSwitch && !board.canReload && <small>{uiText('飞控上锁后可重新加载仿真场景', 'Disarm the flight controller to reload the simulator scene')}</small>}
          {board.report?.scene && <small>{uiText('仿真机版本 {0}', 'Simulator revision {0}', board.report.scene.revision)}</small>}
        </> : <small>{uiText('同步切换需要支持多场景的仿真机固件', 'Scene switching requires simulator scene-library support')}</small>}
      </div>}
      {library.message && <p className="scene-library-message" role="status">{library.message}</p>}
      {library.error && <p className="scene-library-message" role="alert">{library.error}</p>}
      <div className="scene-library-list">
        {library.catalog.map(item => <div className="scene-library-row" key={item.id}>
          <button type="button" className="scene-library-entry" aria-pressed={entry?.id === item.id} disabled={locked}
            onClick={() => library.preview(item)}>
            {item.thumbnail && <img src={SCENE_LIBRARY_ASSETS + item.thumbnail} alt="" />}
            <span>
              <strong>{item.name}</strong>
              {(item.file || library.defaultId === item.id) && <small>
                {[item.file && uiText('内置', 'Built-in'), library.defaultId === item.id && uiText('默认', 'Default')].filter(Boolean).join(' · ')}
              </small>}
            </span>
          </button>
          {manage && <div className="scene-library-management">
            {!item.file && <input aria-label={uiText('重命名 {0}', 'Rename {0}', item.name)} key={item.name} defaultValue={item.name}
              maxLength={100} disabled={locked} onBlur={event => library.rename(item, event.target.value)}
              onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />}
            <button disabled={locked || library.defaultId === item.id} onClick={() => library.setDefault(item)}>{uiText('设为默认', 'Set default')}</button>
            {!item.file && <button disabled={locked} onClick={() => {
              if (window.confirm(uiText('删除本机场景「{0}」？', 'Delete local scene “{0}”?', item.name))) library.remove(item);
            }}>{uiText('删除', 'Delete')}</button>}
          </div>}
        </div>)}
      </div>
      <input ref={input} type="file" hidden accept=".scene.json,.json" aria-label={uiText('导入场景库文件', 'Import scene library file')}
        onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) library.importFile(file); }} />
    </div>
  </details>;
}
