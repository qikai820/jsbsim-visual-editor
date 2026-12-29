import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isTauri } from '../utils/tauriApi';
import { MenuIcon, type MenuAction } from './ToolbarMenu';
import './DesktopUpdate.css';

type Version = { version: string; build: number };
type Installed = { current: Version; pending?: Version; failed?: Version };
type Check = Installed & {
  available: boolean; target: Version; notes: string; delta: boolean; size: number; fullSize: number;
};
type Progress = { phase: 'download' | 'merge' | 'fallback' | 'verify' | 'staged'; done?: number; total?: number };
const autoKey = 'jve.update.auto';
const laterKey = 'jve.update.later';
const mb = (n: number) => Math.max(0.01, n / 1e6).toFixed(2) + ' MB';
const label = (v: Version) => 'v' + v.version + ' · ' + v.build;

export function useDesktopUpdate(zh: boolean) {
  const tr = (cn: string, en: string) => zh ? cn : en;
  const [install, setInstall] = useState<Installed>();
  const [check, setCheck] = useState<Check>();
  const [visible, show] = useState(false);
  const [auto, setAuto] = useState(() => localStorage.getItem(autoKey) !== 'off');
  const [phase, setPhase] = useState<Progress>();
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const busy = useRef(false);
  const downloading = !!phase && phase.phase !== 'staged';

  useEffect(() => {
    if (!isTauri) return;
    // This also acknowledges a successfully mounted trial window to the launcher.
    let active = true;
    void invoke<Installed | null>('desktop_update_info').then(info => {
      if (!active || !info?.current) return;
      setInstall(info);
      if (info.failed && localStorage.getItem('jve.update.rollback') !== String(info.failed.build)) {
        show(true);
        localStorage.setItem('jve.update.rollback', String(info.failed.build));
      }
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  async function refresh(manual: boolean) {
    if (manual) show(true);
    if (busy.current || !install || install.pending) return;
    busy.current = true;
    setChecking(true);
    setError('');
    try {
      const result = await invoke<Check>('desktop_update', { build: null });
      setCheck(result);
      if (result.available && !manual) {
        const [build, until] = (localStorage.getItem(laterKey) || '').split('/');
        if (Number(build) !== result.target.build || !(Date.now() < Number(until))) show(true);
      }
    } catch (e) {
      if (manual) setError(String(e));
    } finally {
      busy.current = false;
      setChecking(false);
    }
  }

  useEffect(() => {
    if (!install || install.pending || !auto) return;
    const first = window.setTimeout(() => void refresh(false), 4000);
    const repeat = window.setInterval(() => void refresh(false), 6 * 3600_000);
    return () => { window.clearTimeout(first); window.clearInterval(repeat); };
  }, [install, auto]);

  async function stage() {
    if (busy.current || !check?.available) return;
    busy.current = true;
    setError('');
    setPhase({ phase: 'download' });
    let stop: (() => void) | undefined;
    try {
      stop = await listen<Progress>('desktop-update-progress', e => setPhase(e.payload));
      const result = await invoke<{pending: Version}>('desktop_update', { build: check.target.build });
      setInstall(prev => prev && { ...prev, pending: result.pending });
      setPhase(undefined);
      show(true);
    } catch (e) {
      setPhase(undefined);
      setError(String(e));
      show(true);
    } finally {
      stop?.();
      busy.current = false;
    }
  }

  const menu: MenuAction[] = install ? [{
    icon: 'download', label: tr('检查更新', 'Check for updates'), run: () => void refresh(true),
    detail: install.pending ? tr('待重启', 'Ready') : check?.available ? 'v' + check.target.version : undefined,
  }] : [];
  if (!install || !visible) return { menu, version: install?.current.version, panel: null };

  const available = check?.available && !install.pending;
  const dismiss = () => {
    if (available && !downloading) localStorage.setItem(laterKey, check.target.build + '/' + (Date.now() + 86400_000));
    show(false);
  };
  const title = install.pending ? tr('更新已就绪', 'Update ready')
    : checking ? tr('正在检查更新', 'Checking for updates')
    : error ? tr('更新未完成', 'Update incomplete')
    : available ? tr('发现新版本 ', 'Update available · ') + label(check.target)
    : install.failed ? tr('已自动回滚', 'Rolled back')
    : tr('已是最新版本', 'Up to date');
  const steps = {
    download: tr('正在下载并校验', 'Downloading and verifying'),
    fallback: tr('增量不可用，正在获取完整包', 'Fetching full package'),
    merge: tr('正在还原文件', 'Rebuilding files'),
    verify: tr('正在校验新版本', 'Checking new files'),
    staged: tr('已就绪', 'Ready'),
  };
  const panel = createPortal(<aside className="jve-update" aria-label={tr('软件更新', 'Software update')}>
    <header><MenuIcon name={install.pending ? 'circleCheck' : 'download'} />
      <strong role="status">{title}</strong>
      <button onClick={dismiss} aria-label={tr('收起', 'Dismiss')}>×</button>
    </header>
    <small>{tr('当前版本 ', 'Installed ')}{label(install.current)}</small>
    {install.failed && !install.pending && <p>{tr('上次升级启动失败，已恢复可用版本。', 'The last update failed to start. The previous version was restored.')}</p>}
    {install.pending ? <p>{label(install.pending)} {tr('将在下次启动时启用。请先保存工程，正常结束仿真并退出上位机。', 'will start next time. Save your work and end simulations before quitting normally.')}</p>
      : available && !error && <>
        <p>{check.notes}</p>
        <div className="jve-update-size">{check.delta ? tr('增量下载 ', 'Patch ') : tr('完整下载 ', 'Download ')}<b>{mb(check.size)}</b>
          {check.delta && <small>{tr('完整包 ', 'Full ')}{mb(check.fullSize)}</small>}
        </div>
        {!downloading && <small>{tr('下载后下次启动时启用。增量失败会改用完整包。', 'Applies on next launch. A failed patch falls back to the full download.')}</small>}
      </>}
    {error && <p role="alert">{error}</p>}
    {phase && <div role="status">{steps[phase.phase]}<progress value={phase.done} max={phase.total || 1}/></div>}
    <footer>
      <label><input type="checkbox" checked={auto} onChange={e => {
        setAuto(e.target.checked); localStorage.setItem(autoKey, e.target.checked ? 'on' : 'off');
      }}/>{tr('自动检查', 'Auto-check')}</label>
      <button onClick={dismiss}>{downloading ? tr('后台下载', 'Hide') : available ? tr('稍后提醒', 'Later') : tr('关闭', 'Close')}</button>
      {!checking && !downloading && !install.pending && (error
        ? <button className="primary" onClick={() => void refresh(true)}>{tr('重新检查', 'Retry')}</button>
        : available && <button className="primary" onClick={() => void stage()}>{tr('下载更新', 'Download')}</button>)}
    </footer>
  </aside>, document.body);
  return { menu, version: install.current.version, panel };
}
