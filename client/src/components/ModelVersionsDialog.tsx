import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../i18n';
import {
  captureModelVersion, isRemoteUploadEnabled, listVersionedModels, listModelVersions,
  readModelVersionNote, previewModelVersion, restoreModelVersion, MODEL_COMMIT_NOTE_LIMIT,
  type ModelRevision, type ModelVersionPreview,
} from '../utils/tauriApi';
import XmlSourceBrowser from './XmlSourceBrowser';
import './ModelPullDialog.css';

function versionLabel(revision: ModelRevision, isZh: boolean) {
  const time = new Date(revision.createdAtMs).toLocaleString(isZh ? 'zh-CN' : 'en-US');
  if (revision.number !== null) return `v${revision.number} · ${time}`;
  return `${isZh ? '快照' : 'Snapshot'} · ${time} · ${revision.id.split('-')[1]}`;
}

interface Props { model: string; paths: string[]; onClose: () => void; onPull: (model: string) => void }

export default function ModelVersionsDialog(props: Props) {
  const [model, setModel] = useState(props.model);
  const [names, setNames] = useState<string[]>(props.model ? [props.model] : []);
  const [listError, setListError] = useState('');
  const loadModels = async () => {
    const archived = await listVersionedModels();
    const names = [...new Set([props.model, ...archived].filter(Boolean))].sort();
    setListError(''); setNames(names);
    setModel(current => names.includes(current) ? current : names[0] || '');
  };
  useEffect(() => { void loadModels().catch(e => setListError(String(e))); }, []);
  return <History key={model} {...props} model={model} paths={model === props.model ? props.paths : []}
    names={names} select={setModel} listError={listError} reloadModels={loadModels} />;
}

interface HistoryProps extends Props {
  names: string[]; select: (model: string) => void; listError: string; reloadModels: () => Promise<void>;
}

function History({ model, paths, onClose, onPull, names, select, listError, reloadModels }: HistoryProps) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const dialog = useRef<HTMLDialogElement>(null);
  const [revisions, setRevisions] = useState<ModelRevision[]>([]);
  const [id, setId] = useState('');
  const [description, setDescription] = useState('');
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<ModelVersionPreview | null>(null);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [restored, setRestored] = useState(false);
  const enabled = isRemoteUploadEnabled();
  const selectedRevision = revisions.find(revision => revision.id === id);
  const refresh = async (selected = '') => {
    const archived = model ? await listModelVersions(model) : [];
    const defaultRevision = archived.find(revision => revision.number !== null) || archived[0];
    setRevisions(archived);
    setId(archived.some(revision => revision.id === selected) ? selected : defaultRevision?.id || '');
  };
  useEffect(() => {
    dialog.current?.showModal();
    void refresh().catch(e => setError(String(e))).finally(() => setBusy(false));
  }, []);
  useEffect(() => {
    let active = true;
    setDescription('');
    if (id) void readModelVersionNote(model, id).then(text => {
      if (active) setDescription(text || tr('无说明', 'No message'));
    }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [model, id, isZh]);
  const run = async (action: () => Promise<void>) => {
    setError(''); setMessage(''); setBusy(true);
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setPreview(null); }
    finally { setBusy(false); }
  };
  const capture = () => run(async () => {
    const revision = await captureModelVersion(model, paths, note.trim());
    setNote(''); setPreview(null);
    await refresh(revision.id);
    setMessage(tr(`已提交模型版本 v${revision.number}。`, `Committed model version v${revision.number}.`));
  });
  const restore = () => run(async () => {
    if (!preview) return;
    const { count, revision } = await restoreModelVersion(model, id, preview.token);
    setPreview(null); setRestored(true);
    await refresh(revision?.id ?? id);
    const commit = revision ? tr(`已提交 v${revision.number}。`, ` Committed v${revision.number}.`) : '';
    setMessage(tr(`已恢复并回读 ${count} 个文件。${commit}模型下次加载时生效。`,
      `Restored and verified ${count} files.${commit} The changes apply on the next model load.`));
  });
  const full = !!preview?.changes.length;
  const close = () => { if (!busy) { if (full) setPreview(null); else onClose(); } };
  return <dialog ref={dialog} className={full ? 'model-version-diff' : 'model-pull-dialog'}
    aria-label={tr('模型版本历史', 'Model version history')} onCancel={e => { e.preventDefault(); close(); }}
    onKeyDown={e => e.stopPropagation()}>
    {full && preview && selectedRevision ? <XmlSourceBrowser title={tr('恢复模型版本', 'Restore model version') + ' · ' + model}
      subtitle={`${versionLabel(selectedRevision, isZh)} · ${preview.note || tr('无说明', 'No message')}`}
      comparisonDirection="restore" onClose={close}
      documents={preview.changes.map(f => ({ path: f.path, content: f.target ?? '', dirty: true,
        category: f.target === null ? tr('移除文件', 'Remove file') : f.current === null ? tr('创建文件', 'Create file') : tr('替换文件', 'Replace file') }))}
      remoteContents={Object.fromEntries(preview.changes.map(f => [f.path, f.current]))}
      footer={<footer className="model-sync-review-footer">
        <div>{tr('恢复前会备份当前内容，恢复成功后会提交一个新版本。共享文件的改动会影响引用它们的模型。',
          'Current files are backed up before restoring. A successful restore creates a new version. Changes to shared files affect models that reference them.')}</div>
        <button disabled={busy} onClick={close}>{tr('返回', 'Back')}</button>
        <button className="primary" disabled={busy || !enabled} onClick={() => void restore()}>
          {busy ? tr('正在恢复…', 'Restoring…') : tr(`确认恢复 ${preview.changes.length} 个文件`, `Restore ${preview.changes.length} files`)}
        </button>
      </footer>} /> : <>
      <header><h2>{tr('模型版本历史', 'Model version history')}</h2><button disabled={busy} onClick={onClose} aria-label={tr('关闭', 'Close')}>×</button></header>
      <div className="model-pull-body">
        <p>{tr('快照保存在仿真机 SD 卡，包含模型 XML、引用的发动机和系统 XML，以及模型级配置。', 'Snapshots on the simulator SD card contain model XML, referenced engine and system XML, and model configuration.')}</p>
        <label>{tr('仿真机模型', 'Simulator model')}<select value={model} disabled={busy || !names.length} onChange={e => select(e.target.value)}>
          {!names.length && <option value="">{tr('打开模型后可创建首个版本', 'Open a model to create its first revision')}</option>}
          {names.map(name => <option key={name}>{name}</option>)}
        </select></label>
        <label>{tr('历史版本', 'Revision')}<select value={id} disabled={busy || !revisions.length} onChange={e => { setId(e.target.value); setPreview(null); setMessage(''); setError(''); }}>
          {!revisions.length && <option value="">{busy ? tr('正在读取…', 'Loading…') : tr('暂无版本', 'No versions yet')}</option>}
          {revisions.map(revision => <option key={revision.id} value={revision.id}>{versionLabel(revision, isZh)}</option>)}
        </select></label>
        {description && <div className="model-version-description">
          <span>{tr('提交说明', 'Commit message')}</span>
          <p>{description}</p>
        </div>}
        <label>{tr('新提交说明（选填）', 'New commit message (optional)')}<input value={note}
          maxLength={MODEL_COMMIT_NOTE_LIMIT} onChange={e => setNote(e.target.value)} disabled={busy}
          placeholder={tr('例如悬停推力标定后', 'For example, after hover thrust calibration')} /></label>
        {!enabled && <p>{tr('在本地配置中开启“允许写入仿真机模型”后可创建或恢复版本。', 'Enable simulator model writes in local settings to create or restore a version.')}</p>}
        {(busy || message) && <p role="status">{busy ? tr('正在读取或校验仿真机文件…', 'Reading or verifying simulator files…') : message}</p>}
        {(error || listError) && <p role="alert" className="model-pull-error">{error || listError}</p>}
      </div>
      <footer>
        {restored && <button onClick={() => onPull(model)} disabled={busy}>{tr('拉取到上位机', 'Pull to editor')}</button>}
        <button disabled={busy} onClick={() => void run(async () => { await reloadModels(); await refresh(id); })}>{tr('刷新', 'Refresh')}</button>
        <button disabled={busy || !enabled || !model} onClick={() => void capture()}>{tr('提交当前版本', 'Commit current model')}</button>
        <button className="primary" disabled={busy || !id} onClick={() => void run(async () => {
          const value = await previewModelVersion(model, id);
          setPreview(value);
          if (!value.changes.length) setMessage(tr(`版本内 ${value.count} 个路径与仿真机一致`, `All ${value.count} tracked paths match the simulator`));
        })}>{tr('与仿真机对比', 'Compare to simulator')}</button>
      </footer>
    </>}
  </dialog>;
}
