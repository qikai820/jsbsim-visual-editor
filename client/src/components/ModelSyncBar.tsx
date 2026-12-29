import { uiText } from '../i18n';
import { useRef, useState } from 'react';

interface ModelSyncBarProps {
  paths: string[];
  initialUpload: boolean;
  packageModel: boolean;
  busy: boolean;
  canDiscard: boolean;
  onSave: () => void;
  onDiscard: () => string | null;
}

function SyncIcon({ kind }: { kind: 'pending' | 'save' | 'undo' | 'file' }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'pending' && <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z" /><path d="M14 3v6h6M12 12v3m0 3h.01" /></>}
    {kind === 'save' && <><path d="M12 16V3m-4 4 4-4 4 4M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5" /></>}
    {kind === 'undo' && <><path d="M4 9h10a6 6 0 0 1 0 12" /><path d="m9 4-5 5 5 5" /></>}
    {kind === 'file' && <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z" /><path d="M14 3v6h6M8 13h8m-8 4h5" /></>}
  </svg>;
}

export default function ModelSyncBar({ paths, initialUpload, packageModel, busy, canDiscard, onSave, onDiscard }: ModelSyncBarProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const continueButton = useRef<HTMLButtonElement>(null);
  const [discardError, setDiscardError] = useState('');
  const heading = packageModel
    ? uiText("工程模型有未保存的修改", "Unsaved project model changes")
    : initialUpload ? uiText("本地模型尚未保存到仿真机", "Local model not saved to simulator")
      : uiText("有本地修改，需要保存到仿真机", "There are local changes that need to be saved to the simulator");
  const saveLabel = packageModel ? uiText("保存工程", "Save project") : uiText("对比并保存到仿真机", "Review and Save to Simulator");
  const discardDescription = packageModel
    ? uiText("将恢复到工程上次保存的模型，放弃之后的本地修改。", "Restore the saved project model and discard subsequent changes.")
    : initialUpload ? uiText("将恢复到导入时的模型，放弃之后的本地修改。", "Resumes the model that you want to import, discards the local changes that follow.")
      : uiText("将恢复到上次从仿真机加载或成功保存时的版本，放弃当前本地修改。", "Reverts the current local changes to the version that was last loaded or saved successfully from the simulator.");
  return <>
    <div className="model-sync-bar" role="status" aria-label={uiText("模型待保存状态", "Model to Save Status")}>
      <span className="model-sync-mark"><SyncIcon kind="pending" /></span>
      <div className="model-sync-summary">
        <div className="model-sync-heading">
          <strong>{heading}</strong>
          <span className="model-sync-count">{paths.length}{uiText(" 个文件待核对", " Documents to be verified")}</span>
        </div>
        <small title={paths.join('、')}><SyncIcon kind="file" /><span>{paths.join('、')}</span></small>
      </div>
      <div className="model-sync-actions">
        <button type="button" className="model-sync-discard" disabled={busy || !canDiscard}
          title={canDiscard ? uiText("恢复到上次加载或成功保存时的版本", "Restore to last loaded or successfully saved version") : uiText("没有可取消的本地更改", "No local changes to cancel")} onClick={() => { setDiscardError(''); dialog.current?.showModal(); continueButton.current?.focus(); }}>
          <SyncIcon kind="undo" />{uiText("取消本地更改", "Cancel Local Changes")}</button>
        <button type="button" className="model-sync-save" disabled={busy} onClick={onSave} aria-busy={busy}>
          <SyncIcon kind="save" />{busy ? uiText("正在核对…", "Checking...") : saveLabel}
        </button>
      </div>
    </div>
    <dialog ref={dialog} className="model-discard-dialog" aria-labelledby="model-discard-title" aria-describedby="model-discard-description"
      onKeyDown={event => event.stopPropagation()}>
      <header>
        <span className="model-discard-mark"><SyncIcon kind="undo" /></span>
        <div><h2 id="model-discard-title">{uiText("取消本地更改？", "Cancel Local Changes?")}</h2><p>{uiText("恢复模型的上次版本", "Restore last version of the model")}</p></div>
        <button type="button" className="model-discard-close" aria-label={uiText("关闭取消本地更改弹窗", "Close cancel local change bullet windows")} onClick={() => dialog.current?.close()}>×</button>
      </header>
      <div className="model-discard-body">
        <p id="model-discard-description">{discardDescription}</p>
        <div className="model-discard-files"><strong>{uiText("涉及 ", "Involving ")}{paths.length}{uiText(" 个文件", " A file")}</strong><ul>{paths.map(path => <li key={path}><SyncIcon kind="file" /><span>{path}</span></li>)}</ul></div>
        <p className="model-discard-note">{uiText("画布布局会保留，仿真机上的文件不会更改。", "The layout will be kept and the files on the simulation will not be changed.")}</p>
        {discardError && <p className="model-discard-error" role="alert">{discardError}</p>}
      </div>
      <footer>
        <button ref={continueButton} type="button" onClick={() => dialog.current?.close()}>{uiText("继续编辑", "Continue editing")}</button>
        <button type="button" className="danger" onClick={() => { const error = onDiscard(); if (error) setDiscardError(error); else dialog.current?.close(); }}>{uiText("确认取消本地更改", "Confirm local changes cancelled")}</button>
      </footer>
    </dialog>
  </>;
}
