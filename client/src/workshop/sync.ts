import { armKey, quadKey } from './project';
import { checkW6, w6Key } from './w6/model';
import { checkVoliro, voliroKey } from './voliro/model';
import { remember } from './construction';
import { zipSync, strToU8 } from 'fflate';
import { compileAssembly } from './compile';
import { modelName, type WorkshopAssembly } from './assembly';
import { slotBinding } from './slotBinding';
import { targetOrigin, workshopOrigin, type SyncStatus } from './toolbar';

// Do not write a new model on every animation frame. Only settled edits and
// explicit operator targets are part of a saved assembly.
export function modelSync(
  onStatus: (status: SyncStatus, message: string) => void,
  extraFiles?: () => Promise<Record<string, Uint8Array>>,
) {
  const report = document.getElementById('syncReport')!;
  const dot = document.getElementById('syncDot')!;
  const download = document.getElementById('saveModel') as HTMLButtonElement;
  let revision = performance.timeOrigin,
    previous = '',
    observed = '',
    timer = 0;
  let files: Record<string, string> = {},
    name = '';
  const refreshBinding = slotBinding(() => ({ name, assembly: previous, revision }));
  let sentRevision = 0;
  let reported: { status: SyncStatus; message: string } = { status: 'pending', message: '' };
  let waiter: { resolve: (message: string) => void; reject: (error: Error) => void } | undefined;
  function status(text: string, state: SyncStatus) {
    reported = { status: state, message: text };
    report.textContent = text;
    dot.style.background = { ok: '#17a579', pending: '#d68718', error: '#d03838' }[state];
    dot.parentElement!.title = text;
    onStatus(state, text);
    if (state !== 'pending' && waiter) {
      if (state === 'ok') waiter.resolve(text);
      else waiter.reject(Error(text));
      waiter = undefined;
    }
  }
  download.onclick = async () => {
    if (!previous) return;
    const current = revision;
    download.disabled = true;
    try {
      const entries = Object.fromEntries(Object.entries(files).map(([path, body]) => [path, strToU8(body)]));
      if (extraFiles) Object.assign(entries, await extraFiles());
      if (revision !== current) return;
      const bytes = zipSync(entries);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: 'application/zip' }));
      a.download = name + '.zip';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (error) {
      if (revision === current) status('导出失败 · ' + error, 'error');
    } finally {
      if (revision === current) download.disabled = false;
    }
  };
  window.addEventListener('message', (event) => {
    const result = event.data;
    if (event.source !== parent || !workshopOrigin(event.origin) || result?.type !== 'workshop.saved' || result.revision !== revision) return;
    if (result.error) status('写入失败 · ' + result.error, 'error');
    else status(result.status, 'ok');
  });
  function flush() {
    clearTimeout(timer);
    if (!previous || sentRevision === revision) return;
    sentRevision = revision;
    const project = JSON.parse(previous);
    if (project.frame) {
      try {
        remember(project.frame);
      } catch (error) {
        console.warn('装配视景缓存不可用', error);
      }
    }
    if (window.parent !== window)
      parent.postMessage(
        { type: 'workshop.save', revision, assembly: project },
        targetOrigin,
      );
    else status('已生成 ' + name + '，可导出独立模型包。', 'ok');
  }
  window.addEventListener('pagehide', flush);
  return {
    switchProject() {
      flush();
      waiter?.reject(Error('工程已切换，请重新读取装配'));
      waiter = undefined;
      revision++;
      previous = observed = name = '';
      files = {};
      download.disabled = true;
      refreshBinding();
    },
    state: () => ({ ...reported, revision }),
    async publish(assembly: WorkshopAssembly) {
      if (!previous || previous !== JSON.stringify(assembly)) throw Error(reported.message || '当前装配尚未生成模型');
      if (waiter) throw Error('正在等待模型同步');
      if (reported.status !== 'pending') {
        sentRevision = 0;
        status('正在同步 ' + name + '…', 'pending');
      }
      return new Promise<string>((resolve, reject) => {
        waiter = { resolve, reject };
        flush();
      });
    },
    update(a: WorkshopAssembly, dragging: boolean) {
      if (dragging) return;
      const next = JSON.stringify(a);
      if (observed === next) return;
      observed = next;
      waiter?.reject(Error('等待同步时装配已变化，请重新读取当前状态'));
      waiter = undefined;
      revision++;
      clearTimeout(timer);
      try {
        // A partially disassembled project is an editable draft, never a publishable model.
        if ('kind' in a) {
          if (a.kind === 'w6') checkW6(a,true);
          else checkVoliro(a,true);
          localStorage.setItem(a.kind === 'w6' ? w6Key : voliroKey,next);
        }
        files = compileAssembly(a);
        name = modelName(a);
        previous = next;
        download.disabled = false;
        status('正在同步 ' + name + '…', 'pending');
        if (!('kind' in a)) localStorage.setItem(a.standalone ? armKey : quadKey, next);
        timer = window.setTimeout(flush, 220);
      } catch (error) {
        previous = '';
        download.disabled = true;
        status(String(error), 'error');
      }
      refreshBinding();
    },
  };
}
