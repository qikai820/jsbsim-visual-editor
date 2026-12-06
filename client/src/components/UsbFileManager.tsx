import { lazy, Suspense, useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { uiText, useLanguage } from '../i18n';
import {
  getSimulatorTransportMode, isTauri, usbFileDelete, usbFileDeleteDirectory, usbFileDirectory, usbFileDownload, usbFileList, usbFileListWithModified, usbFileMkdir,
  listenUsbFolderUploadProgress, usbFileEditSessions, usbFileFinishEditor, usbFileOpenBuiltIn,
  usbFileOpenEditor, usbFilePing, usbFileSaveBuiltIn, usbFileSaveEditor, usbFileTransfer,
  usbFileUploadFolder, usbFileUploadLocal, usbFileWrite, usbFileStorage,
  type UsbBuiltInDocument, type UsbEditorSession, type UsbFileEntry, type UsbStorageUsage,
} from '../utils/tauriApi';
import './UsbFileManager.css';

const UsbTextEditor = lazy(() => import('./UsbTextEditor'));

type Volume = 'sd' | 'data';
type Location = { volume: Volume | null; segments: string[] };
const rootLocation: Location = { volume: null, segments: [] };
const DOWNLOAD_DIRECTORY_KEY = 'jsbsim-usb-download-directory';
const UPLOAD_PATH_KEY = 'jsbsim-usb-upload-path';
const UPLOAD_FOLDER_PATH_KEY = 'jsbsim-usb-upload-folder-path';
type FolderConflictPolicy = 'overwrite' | 'skip';

function formatSize(size: number): string {
  if (size >= 1024 ** 3) return `${(size / 1024 ** 3).toFixed(1)} GiB`;
  if (size >= 1024 ** 2) return `${(size / 1024 ** 2).toFixed(1)} MiB`;
  if (size >= 1024) return `${(size / 1024).toFixed(1)} KiB`;
  return `${size} B`;
}

function formatModified(seconds: number | null | undefined, isZh: boolean): string {
  if (!seconds) return '—';
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(isZh ? 'zh-CN' : 'en-US', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validName(name: string): boolean {
  return !!name && name !== '.' && name !== '..' && !/[\\/\0:*?"<>|\x01-\x1f]/.test(name) &&
    new TextEncoder().encode(name).length <= 64;
}

function browserFolderFiles(files: FileList, directory: string) {
  const selected = Array.from(files);
  const first = selected[0]?.webkitRelativePath.split('/') || [];
  if (first.length < 2 || !validName(first[0])) throw new Error(uiText("文件夹选择结果无效", "Synchronising folder"));
  const rootName = first[0];
  const rootPath = `${directory}/${rootName}`;
  const paths = new Set<string>();
  const folders = new Set<string>();
  const entries = selected.map(file => {
    const parts = file.webkitRelativePath.split('/');
    if (parts.length < 2 || parts[0] !== rootName || parts.some(part => !validName(part))) {
      throw new Error(uiText("文件夹内含无效路径: {0}", "Folder contains invalid path: {0}", file.webkitRelativePath || file.name));
    }
    const relative = parts.slice(1).join('/');
    if (new TextEncoder().encode(`${rootPath}/${relative}`).length > 220 || paths.has(relative)) {
      throw new Error(uiText("路径过长或重复: {0}", "Too long or repeat: {0}", relative));
    }
    if (file.size > 16 * 1024 * 1024) throw new Error(uiText("文件超过 16 MiB: {0}", "More than 16 MiB: {0}", relative));
    paths.add(relative);
    for (let index = 2; index < parts.length; index++) folders.add(parts.slice(1, index).join('/'));
    return { file, relative };
  });
  return { rootName, rootPath, entries,
    folders: Array.from(folders).sort((left, right) => left.split('/').length - right.split('/').length || left.localeCompare(right)) };
}

type Clipboard = { source: string; move: boolean };
type ContextMenu = { x: number; y: number; entry: UsbFileEntry | null };
type BuiltInEditorState = UsbBuiltInDocument & { original: string };
type WindowRect = { left: number; top: number; width: number; height: number };
type WindowGesture = WindowRect & { pointerId: number; x: number; y: number; mode: 'drag' | 'resize' };
const WINDOW_MARGIN = 8;
const MIN_WINDOW_WIDTH = 520;
const MIN_WINDOW_HEIGHT = 320;

export default function UsbFileManager({ onClose }: { onClose: () => void }) {
  const { isZh } = useLanguage();
  const [{ volume, segments }, setLocation] = useState<Location>(rootLocation);
  const [transportMode, setTransportMode] = useState(getSimulatorTransportMode);
  const [entries, setEntries] = useState<UsbFileEntry[]>([]);
  const [selected, setSelected] = useState<string>('');
  const [folderName, setFolderName] = useState('');
  const [renameName, setRenameName] = useState<string | null>(null);
  const [renameSource, setRenameSource] = useState('');
  const [clipboard, setClipboard] = useState<Clipboard | null>(null);
  const [pasteName, setPasteName] = useState('');
  const [contextMenu, setContextMenu] = useState<ContextMenu | null>(null);
  const [editorSessions, setEditorSessions] = useState<UsbEditorSession[]>([]);
  const [folderConflict, setFolderConflict] = useState<string | null>(null);
  const [builtInEditor, setBuiltInEditor] = useState<BuiltInEditorState | null>(null);
  const [builtInStatus, setBuiltInStatus] = useState('');
  const [savingBuiltIn, setSavingBuiltIn] = useState(false);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [storage, setStorage] = useState<UsbStorageUsage[]>([]);
  const [storageRevision, setStorageRevision] = useState(-1);
  const storageLoading = storageRevision !== revision;
  const [storageError, setStorageError] = useState('');
  const [windowRect, setWindowRect] = useState<WindowRect | null>(null);
  const windowRef = useRef<HTMLDivElement>(null);
  const windowGesture = useRef<WindowGesture | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderUploadInput = useRef<HTMLInputElement>(null);
  const resolveFolderConflict = useRef<((policy: FolderConflictPolicy | null) => void) | null>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const refreshNotice = useRef('');
  const editorRevision = useRef(0);
  const directory = [volume, ...segments].join('/');
  const activeDirectory = !storageLoading && volume ? directory : null;
  const canBrowse = !!activeDirectory && !loading;
  const beginWindowGesture = (event: ReactPointerEvent<HTMLElement>, mode: WindowGesture['mode']) => {
    if (event.button !== 0 || (mode === 'drag' && (event.target as HTMLElement).closest('button, input, select, textarea'))) return;
    const rect = windowRef.current?.getBoundingClientRect();
    if (!rect) return;
    event.preventDefault();
    event.stopPropagation();
    windowGesture.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      left: rect.left, top: rect.top, width: rect.width, height: rect.height, mode };
    setWindowRect({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const updateWindowGesture = (event: ReactPointerEvent<HTMLElement>) => {
    const start = windowGesture.current;
    if (!start || start.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const maxWidth = Math.max(1, window.innerWidth - WINDOW_MARGIN * 2);
    const maxHeight = Math.max(1, window.innerHeight - WINDOW_MARGIN * 2);
    if (start.mode === 'drag') {
      const width = Math.min(start.width, maxWidth);
      const height = Math.min(start.height, maxHeight);
      setWindowRect({ width, height,
        left: Math.max(WINDOW_MARGIN, Math.min(start.left + event.clientX - start.x, window.innerWidth - width - WINDOW_MARGIN)),
        top: Math.max(WINDOW_MARGIN, Math.min(start.top + event.clientY - start.y, window.innerHeight - height - WINDOW_MARGIN)) });
    } else {
      const maxAllowedWidth = Math.max(1, window.innerWidth - start.left - WINDOW_MARGIN);
      const maxAllowedHeight = Math.max(1, window.innerHeight - start.top - WINDOW_MARGIN);
      setWindowRect({ left: start.left, top: start.top,
        width: Math.max(Math.min(MIN_WINDOW_WIDTH, maxAllowedWidth), Math.min(start.width + event.clientX - start.x, maxAllowedWidth)),
        height: Math.max(Math.min(MIN_WINDOW_HEIGHT, maxAllowedHeight), Math.min(start.height + event.clientY - start.y, maxAllowedHeight)) });
    }
  };
  const endWindowGesture = (event: ReactPointerEvent<HTMLElement>) => {
    if (windowGesture.current?.pointerId !== event.pointerId) return;
    windowGesture.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  useEffect(() => {
    const keepWindowVisible = () => setWindowRect(current => {
      if (!current) return current;
      const width = Math.min(current.width, Math.max(1, window.innerWidth - WINDOW_MARGIN * 2));
      const height = Math.min(current.height, Math.max(1, window.innerHeight - WINDOW_MARGIN * 2));
      return { width, height,
        left: Math.max(WINDOW_MARGIN, Math.min(current.left, window.innerWidth - width - WINDOW_MARGIN)),
        top: Math.max(WINDOW_MARGIN, Math.min(current.top, window.innerHeight - height - WINDOW_MARGIN)) };
    });
    window.addEventListener('resize', keepWindowVisible);
    return () => window.removeEventListener('resize', keepWindowVisible);
  }, []);
  useEffect(() => { setRenameName(null); setContextMenu(null); }, [directory]);
  useEffect(() => {
    if (!contextMenu) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setContextMenu(null); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [contextMenu]);
  const selectedEntry = entries.find(entry => entry.name === selected);
  const nativePicker = isTauri && /Linux/i.test(navigator.userAgent);
  useEffect(() => { folderUploadInput.current?.setAttribute('webkitdirectory', ''); }, []);

  useEffect(() => {
    if (!isTauri) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let first = true;
    const poll = async () => {
      const revision = editorRevision.current;
      try {
        const sessions = await usbFileEditSessions();
        if (!cancelled && revision === editorRevision.current) setEditorSessions(sessions);
      } catch (error) {
        if (!cancelled && first) setStatus(`${isZh ? '读取编辑会话失败' : 'Could not restore editor sessions'}: ${errorText(error)}`);
      } finally {
        first = false;
        if (!cancelled) timer = setTimeout(() => { void poll(); }, 2000);
      }
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [isZh]);

  const refresh = useCallback((notice = '') => {
    refreshNotice.current = notice;
    setRevision(value => value + 1);
  }, []);
  useEffect(() => {
    const changed = () => {
      setTransportMode(getSimulatorTransportMode());
      setLocation(rootLocation);
      setClipboard(null);
      refresh();
    };
    window.addEventListener('jsbsim-local-settings-changed', changed);
    return () => window.removeEventListener('jsbsim-local-settings-changed', changed);
  }, [refresh]);
  useEffect(() => {
    let cancelled = false;
    setStorageError('');
    void usbFileStorage().then(result => {
      if (!cancelled) {
        setStorage(result);
        const mounted = result.filter(item => item.totalBytes != null);
        setLocation(current => {
          if (mounted.some(item => item.volume === current.volume)) return current;
          const preferred = mounted.find(item => item.mountPath === '/mnt/home') ?? mounted[0];
          return { volume: preferred?.volume ?? null, segments: [] };
        });
      }
    }).catch(error => {
      if (!cancelled) { setStorage([]); setStorageError(errorText(error)); setLocation(rootLocation); }
    }).finally(() => { if (!cancelled) setStorageRevision(revision); });
    return () => { cancelled = true; };
  }, [revision]);
  useEffect(() => {
    setSelected('');
    setEntries([]);
    if (!activeDirectory) { setLoading(false); return; }
    let cancelled = false;
    const notice = refreshNotice.current;
    refreshNotice.current = '';
    setLoading(true);
    setStatus(isZh ? '正在读取目录…' : 'Loading directory…');
    void usbFileDirectory(activeDirectory).then(({ files, skipped, source }) => {
      if (cancelled) return;
      setEntries(files.sort((left, right) => Number(right.directory) - Number(left.directory) || left.name.localeCompare(right.name)));
      const warning = skipped ? (isZh ? `有 ${skipped} 个目录项无法读取` : `Could not read ${skipped} ${skipped === 1 ? 'entry' : 'entries'}`) : '';
      setStatus([notice, warning].filter(Boolean).join(' · ') || (files.length ? '' : (isZh ? '目录为空' : 'Directory is empty')));
      setLoading(false);
      if (files.length && source !== 'nuttx-network') {
        void usbFileListWithModified(activeDirectory).then(updated => {
          if (cancelled) return;
          const modified = new Map(updated.map(entry => [entry.name, entry.modified]));
          setEntries(current => current.map(entry => ({ ...entry, modified: modified.get(entry.name) ?? entry.modified })));
        }).catch(() => { /* Modification times are optional; keep the visible listing. */ });
      }
    }).catch(error => {
      if (cancelled) return;
      setEntries([]);
      setStatus(`${isZh ? '读取失败' : 'Could not list files'}: ${errorText(error)}`);
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [activeDirectory, isZh, revision]);

  const chooseVolume = (next: Volume) => {
    if (busy) return;
    setLocation({ volume: next, segments: [] });
  };
  const openDirectory = (name: string) => {
    if (busy) return;
    setLocation({ volume, segments: [...segments, name] });
  };
  const createFolder = async () => {
    const name = folderName.trim();
    if (!validName(name)) {
      setStatus(isZh ? '目录名需为 1–64 字节，且不能包含斜杠' : 'Folder name must be 1–64 bytes without slashes');
      return;
    }
    setBusy(true);
    try {
      await usbFileMkdir(`${directory}/${name}`);
      setFolderName('');
      refresh(isZh ? `已创建 ${name}` : `Created ${name}`);
    } catch (error) { setStatus(`${isZh ? '创建失败' : 'Could not create folder'}: ${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const upload = async () => {
    if (!nativePicker) { fileInput.current?.click(); return; }
    setBusy(true);
    setStatus(isZh ? '请选择要上传的文件…' : 'Choose a file to upload…');
    try {
      const previous = localStorage.getItem(UPLOAD_PATH_KEY) || undefined;
      const result = await usbFileUploadLocal(directory, previous);
      if (result) {
        localStorage.setItem(UPLOAD_PATH_KEY, result.localPath);
        refresh(`${isZh ? '已上传' : 'Uploaded'} ${result.remotePath} (${formatSize(result.size)})`);
      } else setStatus('');
    } catch (error) { setStatus(`${isZh ? '上传失败' : 'Upload failed'}: ${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const uploadBrowserFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    try {
      for (const file of Array.from(files)) {
        if (file.size > 16 * 1024 * 1024) {
          throw new Error(isZh ? '此平台通过文件选择框上传限 16 MiB' : 'Browser upload is limited to 16 MiB on this platform');
        }
        setStatus(`${isZh ? '正在上传' : 'Uploading'} ${file.name}…`);
        await usbFileWrite(`${directory}/${file.name}`, new Uint8Array(await file.arrayBuffer()));
      }
      refresh(isZh ? `已上传 ${files.length} 个文件` : `Uploaded ${files.length} file(s)`);
    } catch (error) { setStatus(`${isZh ? '上传失败' : 'Upload failed'}: ${errorText(error)}`); }
    finally { setBusy(false); if (fileInput.current) fileInput.current.value = ''; }
  };
  const uploadFolder = async () => {
    if (!nativePicker) { folderUploadInput.current?.click(); return; }
    setBusy(true);
    setStatus(isZh ? '请选择要上传的文件夹…' : 'Choose a folder to upload…');
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listenUsbFolderUploadProgress(progress => setStatus(
        `${isZh ? '正在上传' : 'Uploading'} ${progress.path} (${progress.completedFiles + 1}/${progress.totalFiles})`));
      const previous = localStorage.getItem(UPLOAD_FOLDER_PATH_KEY) || undefined;
      const result = await usbFileUploadFolder(directory, previous);
      if (result) {
        localStorage.setItem(UPLOAD_FOLDER_PATH_KEY, result.localPath);
        refresh(`${isZh ? '文件夹已上传' : 'Folder uploaded'} ${result.remotePath} · ${result.files - result.skipped}/${result.files} ${isZh ? '个文件' : 'files'}${result.skipped ? ` · ${isZh ? '跳过' : 'skipped'} ${result.skipped}` : ''}${result.overwritten ? ` · ${isZh ? '覆盖' : 'overwritten'} ${result.overwritten}` : ''}`);
      } else setStatus('');
    } catch (error) { setStatus(`${isZh ? '上传文件夹失败' : 'Folder upload failed'}: ${errorText(error)}`); }
    finally { unlisten?.(); setBusy(false); }
  };
  const chooseFolderConflict = (policy: FolderConflictPolicy | null) => {
    resolveFolderConflict.current?.(policy);
    resolveFolderConflict.current = null;
    setFolderConflict(null);
  };
  const askFolderConflict = (path: string): Promise<FolderConflictPolicy | null> => {
    setFolderConflict(path);
    return new Promise(resolve => { resolveFolderConflict.current = resolve; });
  };
  const uploadBrowserFolder = async (files: FileList | null) => {
    if (!files) return;
    if (!files.length) {
      setStatus(isZh ? '当前平台的文件夹选择框无法上传空文件夹' : 'This folder picker cannot upload an empty folder');
      return;
    }
    setBusy(true);
    let staging: string | null = null;
    let wroteToExisting = false;
    const created: string[] = [];
    try {
      const { rootName, rootPath, entries, folders } = browserFolderFiles(files, directory);
      const identity = (await usbFilePing()).identity;
      if (identity !== 'nuttx-network-files/1' && identity !== 'lmx93-usb-file/4' && identity !== 'lmx93-usb-file/5' && identity !== 'lmx93-usb-file/6') {
        throw new Error(isZh ? '文件夹上传需要 lmx93-usb-file/4 或更新板端固件' : 'Folder upload requires lmx93-usb-file/4 or newer board firmware');
      }
      const longName = [rootName, ...entries.flatMap(({ relative }) => relative.split('/'))]
        .some(name => new TextEncoder().encode(name).length > 32);
      if (longName && identity !== 'nuttx-network-files/1' && identity !== 'lmx93-usb-file/5' && identity !== 'lmx93-usb-file/6') {
        throw new Error(isZh ? '文件夹包含超过 32 字节的名称，需要升级至 lmx93-usb-file/5 板端固件' : 'Folder has names over 32 bytes; install lmx93-usb-file/5 board firmware');
      }
      const siblings = await usbFileList(directory);
      const root = siblings.find(entry => entry.name === rootName);
      if (root && !root.directory) throw new Error(isZh ? '目标位置已有同名文件，无法合并文件夹' : 'A file with the same name already exists');
      const policy = root ? await askFolderConflict(rootPath) : 'overwrite';
      if (!policy) { setStatus(''); return; }

      const existingDirectories = new Set<string>(root ? [rootPath] : []);
      const cachedLists = new Map<string, UsbFileEntry[]>();
      const findExisting = async (path: string): Promise<UsbFileEntry | undefined> => {
        const parent = path.slice(0, path.lastIndexOf('/'));
        if (!existingDirectories.has(parent)) return undefined;
        let listing = cachedLists.get(parent);
        if (!listing) { listing = await usbFileList(parent); cachedLists.set(parent, listing); }
        return listing.find(entry => entry.name === path.slice(path.lastIndexOf('/') + 1));
      };
      const skippedFolders = new Set<string>();
      const skippedFiles = new Set<string>();
      const existingFiles = new Set<string>();
      const underSkippedFolder = (relative: string) => Array.from(skippedFolders).some(folder => relative.startsWith(`${folder}/`));
      for (const relative of folders) {
        if (underSkippedFolder(relative)) continue;
        const path = `${rootPath}/${relative}`;
        const found = await findExisting(path);
        if (found?.directory) existingDirectories.add(path);
        else if (found) {
          if (policy === 'overwrite') throw new Error(`${relative}: ${isZh ? '同名项目类型不同，不能直接覆盖' : 'Cannot overwrite a file with a folder'}`);
          skippedFolders.add(relative);
        }
      }
      for (const { relative } of entries) {
        if (underSkippedFolder(relative)) { skippedFiles.add(relative); continue; }
        const found = await findExisting(`${rootPath}/${relative}`);
        if (found?.directory) {
          if (policy === 'overwrite') throw new Error(`${relative}: ${isZh ? '同名项目类型不同，不能直接覆盖' : 'Cannot overwrite a folder with a file'}`);
          skippedFiles.add(relative);
        } else if (found) {
          if (policy === 'skip') skippedFiles.add(relative);
          else existingFiles.add(relative);
        }
      }

      if (!root) {
        const used = new Set(siblings.map(entry => entry.name));
        const seed = Math.floor(Math.random() * 0xffffffff);
        for (let attempt = 0; attempt < 16; attempt++) {
          const name = `.usbup${((seed + attempt) >>> 0).toString(16).padStart(8, '0')}`;
          if (!used.has(name)) { staging = `${directory}/${name}`; break; }
        }
        if (!staging) throw new Error(isZh ? '无法分配临时上传目录' : 'Could not reserve a temporary upload folder');
        for (const { relative } of entries) {
          if (new TextEncoder().encode(`${staging}/${relative}`).length > 220) {
            throw new Error(`${relative}: ${isZh ? '临时上传路径超过设备限制' : 'Temporary upload path exceeds device limit'}`);
          }
        }
        await usbFileMkdir(staging);
        created.push(staging);
      }
      const base = staging || rootPath;
      for (const relative of folders) {
        if (skippedFolders.has(relative) || underSkippedFolder(relative)) continue;
        if (!existingDirectories.has(`${rootPath}/${relative}`)) {
          const path = `${base}/${relative}`;
          await usbFileMkdir(path);
          if (staging) created.push(path);
        }
      }
      let completed = 0;
      for (const { file, relative } of entries) {
        if (skippedFiles.has(relative)) { completed++; continue; }
        const path = `${base}/${relative}`;
        setStatus(`${isZh ? '正在上传' : 'Uploading'} ${relative} (${completed + 1}/${entries.length})`);
        if (staging) created.push(path);
        else wroteToExisting = true;
        await usbFileWrite(path, new Uint8Array(await file.arrayBuffer()));
        completed++;
      }
      if (staging) await usbFileTransfer(staging, rootPath, true);
      const uploaded = entries.length - skippedFiles.size;
      refresh(`${isZh ? '文件夹已上传' : 'Folder uploaded'} ${rootPath} · ${uploaded}/${entries.length} ${isZh ? '个文件' : 'files'}${skippedFiles.size ? ` · ${isZh ? '跳过' : 'skipped'} ${skippedFiles.size}` : ''}${existingFiles.size ? ` · ${isZh ? '覆盖' : 'overwritten'} ${existingFiles.size}` : ''}`);
    } catch (error) {
      let cleanupFailed = false;
      if (staging && created.length) {
        for (const path of created.reverse()) { try { await usbFileDelete(path); } catch { cleanupFailed = true; } }
      }
      setStatus(`${isZh ? '上传文件夹失败' : 'Folder upload failed'}: ${errorText(error)}${wroteToExisting ? (isZh ? '；可能已有部分文件上传' : '; some files may have uploaded') : ''}${cleanupFailed ? `；${isZh ? '临时目录可能需要手动清理' : 'temporary folder may need cleanup'}: ${staging}` : ''}`);
    } finally { setBusy(false); if (folderUploadInput.current) folderUploadInput.current.value = ''; }
  };
  const download = async (entry = selectedEntry) => {
    if (!entry || entry.directory) return;
    setBusy(true);
    setStatus(isZh ? `正在下载 ${entry.name}…` : `Downloading ${entry.name}…`);
    try {
      const target = localStorage.getItem(DOWNLOAD_DIRECTORY_KEY) || '~/Downloads/JSBSim-Files';
      const result = await usbFileDownload(`${directory}/${entry.name}`, target);
      setStatus(`${isZh ? '已保存到' : 'Saved to'} ${result.localPath}`);
    } catch (error) { setStatus(`${isZh ? '下载失败' : 'Download failed'}: ${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const openEditor = async (entry = selectedEntry) => {
    if (!entry || entry.directory) return;
    setBusy(true);
    setStatus(isZh ? `正在准备 ${entry.name}…` : `Preparing ${entry.name}…`);
    try {
      const target = localStorage.getItem(DOWNLOAD_DIRECTORY_KEY) || '~/Downloads/JSBSim-Files';
      const session = await usbFileOpenEditor(`${directory}/${entry.name}`, target);
      if (session) {
        editorRevision.current += 1;
        setEditorSessions(previous => [...previous.filter(item => item.id !== session.id), session]);
        setStatus(isZh
          ? `已使用 ${session.application} 打开本地副本`
          : `Opened a local copy with ${session.application}`);
      } else setStatus('');
    } catch (error) { setStatus(`${isZh ? '打开失败' : 'Could not open'}: ${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const openBuiltIn = async (entry = selectedEntry) => {
    if (!entry || entry.directory) return;
    setBusy(true);
    setStatus(isZh ? `正在打开 ${entry.name}…` : `Opening ${entry.name}…`);
    try {
      const document = await usbFileOpenBuiltIn(`${directory}/${entry.name}`);
      setBuiltInEditor({ ...document, original: document.content });
      setBuiltInStatus('');
      setStatus('');
    } catch (error) { setStatus(`${isZh ? '内置编辑器无法打开文件' : 'Could not open in built-in editor'}: ${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const closeBuiltIn = () => {
    if (savingBuiltIn) return;
    if (builtInEditor?.content !== builtInEditor?.original &&
        !window.confirm(isZh ? '有未保存的修改，确定放弃吗？' : 'Discard unsaved changes?')) return;
    setBuiltInEditor(null);
    setBuiltInStatus('');
  };
  const saveBuiltIn = async () => {
    const document = builtInEditor;
    if (!document || document.content === document.original || savingBuiltIn) return;
    const savedContent = document.content;
    setSavingBuiltIn(true);
    setBuiltInStatus(isZh ? '正在保存到仿真机…' : 'Saving to simulator…');
    try {
      const result = await usbFileSaveBuiltIn(document, savedContent);
      setBuiltInEditor(current => current?.path === document.path
        ? { ...current, original: savedContent, size: result.size, checksum: result.checksum }
        : current);
      setBuiltInStatus(result.changed
        ? (isZh ? '已保存到仿真机' : 'Saved to simulator')
        : (isZh ? '内容未变化' : 'No changes'));
      if (result.changed) refresh();
    } catch (error) {
      setBuiltInStatus(`${isZh ? '保存失败' : 'Save failed'}: ${errorText(error)}`);
    } finally { setSavingBuiltIn(false); }
  };
  useEffect(() => {
    if (!builtInEditor) return;
    const handleSave = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void saveBuiltIn();
      }
    };
    window.addEventListener('keydown', handleSave);
    return () => window.removeEventListener('keydown', handleSave);
  }, [builtInEditor, savingBuiltIn, isZh]);
  const saveEditor = async (session: UsbEditorSession) => {
    setBusy(true);
    setStatus(isZh ? `正在保存 ${session.remotePath}…` : `Saving ${session.remotePath}…`);
    try {
      const result = await usbFileSaveEditor(session.id);
      editorRevision.current += 1;
      setEditorSessions(previous => previous.map(item => item.id === session.id ? { ...item, modified: false, localError: null } : item));
      if (result.changed) refresh(isZh ? `已保存回 ${session.remotePath}` : `Saved back to ${session.remotePath}`);
      else setStatus(isZh ? '本地副本尚未修改' : 'Local copy has not changed');
    } catch (error) { setStatus(`${isZh ? '保存失败' : 'Save failed'}: ${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const finishEditor = async (session: UsbEditorSession) => {
    setBusy(true);
    try {
      await usbFileFinishEditor(session.id);
      editorRevision.current += 1;
      setEditorSessions(previous => previous.filter(item => item.id !== session.id));
      setStatus(isZh ? '编辑记录已移除；本地副本仍保留' : 'Editor session removed; local copy remains');
    } catch (error) { setStatus(`${isZh ? '结束编辑失败' : 'Could not finish editing'}: ${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const remove = async (entry = selectedEntry) => {
    if (!entry) return;
    const question = entry.directory
      ? (isZh ? `永久删除文件夹“${entry.name}”及其中所有文件和子文件夹？` : `Permanently delete folder “${entry.name}” and everything inside it?`)
      : (isZh ? `永久删除文件“${entry.name}”？` : `Permanently delete “${entry.name}”?`);
    if (!window.confirm(question)) return;
    setBusy(true);
    setStatus(isZh ? `正在删除 ${entry.name}…` : `Deleting ${entry.name}…`);
    try {
      const path = `${directory}/${entry.name}`;
      if (entry.directory) await usbFileDeleteDirectory(path);
      else await usbFileDelete(path);
      setSelected('');
      refresh(isZh ? '已删除' : 'Deleted');
    } catch (error) { refresh(`${isZh ? '删除失败' : 'Delete failed'}: ${errorText(error)}`); }
    finally { setBusy(false); }
  };

  const rename = async () => {
    if (!renameSource || renameName === null) return;
    const name = renameName.trim();
    if (!validName(name)) {
      setStatus(isZh ? '名称需为 1–64 字节，且不能包含斜杠' : 'Name must be 1–64 bytes without slashes');
      return;
    }
    if (name === renameSource.split('/').pop()) { setRenameName(null); return; }
    setBusy(true);
    try {
      await usbFileTransfer(renameSource, `${renameSource.slice(0, renameSource.lastIndexOf('/'))}/${name}`, true);
      setRenameName(null);
      setRenameSource('');
      refresh(isZh ? `已重命名为 ${name}` : `Renamed to ${name}`);
    } catch (error) { setStatus(`${isZh ? '重命名失败' : 'Rename failed'}: ${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const beginRename = (entry: UsbFileEntry) => {
    setRenameName(entry.name);
    setRenameSource(`${directory}/${entry.name}`);
  };
  const markTransfer = (move: boolean, entry = selectedEntry) => {
    if (!entry) return;
    setClipboard({ source: `${directory}/${entry.name}`, move });
    setPasteName(entry.name);
    setRenameName(null);
    setStatus(move
      ? (isZh ? '已选择移动；进入目标目录后点“粘贴”' : 'Move selected; open the destination and paste')
      : (isZh ? '已选择拷贝；进入目标目录后点“粘贴”' : 'Copy selected; open the destination and paste'));
  };
  const paste = async (targetDirectory = directory) => {
    if (!clipboard) return;
    const name = pasteName.trim();
    if (!validName(name)) {
      setStatus(isZh ? '目标名称需为 1–64 字节，且不能包含斜杠' : 'Target name must be 1–64 bytes without slashes');
      return;
    }
    const destination = `${targetDirectory}/${name}`;
    if (targetDirectory === directory && entries.some(entry => entry.name === name)) {
      setStatus(isZh ? '目标位置已有同名文件或目录' : 'A file or folder with that name already exists');
      return;
    }
    setBusy(true);
    setStatus(clipboard.move ? (isZh ? '正在移动…' : 'Moving…') : (isZh ? '正在拷贝…' : 'Copying…'));
    try {
      await usbFileTransfer(clipboard.source, destination, clipboard.move);
      const notice = clipboard.move ? (isZh ? '移动完成' : 'Move complete') : (isZh ? '拷贝完成' : 'Copy complete');
      setClipboard(null);
      setPasteName('');
      refresh(notice);
    } catch (error) { setStatus(`${isZh ? '操作失败' : 'Operation failed'}: ${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const showContextMenu = (event: MouseEvent, entry: UsbFileEntry | null) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy || !canBrowse) return;
    if (entry) setSelected(entry.name);
    setContextMenu({
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 208)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - 260)),
      entry,
    });
  };

  const closeManager = () => {
    if (busy || savingBuiltIn) return;
    if (builtInEditor && builtInEditor.content !== builtInEditor.original &&
        !window.confirm(isZh ? '有未保存的修改，确定关闭文件管理器吗？' : 'Close the file manager and discard unsaved changes?')) return;
    onClose();
  };

  const directoryStatus = storageLoading ? (isZh ? '正在识别存储设备…' : 'Checking storage…')
    : !volume ? storageError || (isZh ? '没有已挂载的数据盘或 SD 卡' : 'No data volume or SD card is mounted')
    : loading ? (isZh ? '读取中…' : 'Loading…') : status;

  return createPortal(<div className="usb-fm-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) closeManager(); }}>
    <div className="usb-fm" ref={windowRef} style={windowRect ? { position: 'fixed', ...windowRect } : undefined} role="dialog" aria-label={isZh ? '仿真机文件管理' : 'Simulator Files'}>
    <header className="usb-fm-header" onPointerDown={event => beginWindowGesture(event, 'drag')} onPointerMove={updateWindowGesture} onPointerUp={endWindowGesture} onPointerCancel={endWindowGesture}>
      <div><strong>🗂 {isZh ? '仿真机文件管理' : 'Simulator Files'}</strong><small>{isZh ? `通过${transportMode === 'network' ? '网口' : transportMode === 'usb' ? ' USB ' : '自动连接'}管理仿真机文件 · 拖动标题栏移动，右下角缩放` : `Manage simulator files via ${transportMode === 'network' ? 'network' : transportMode === 'usb' ? 'USB' : 'Auto'} · Drag title to move, corner to resize`}</small></div>
      <button onClick={closeManager} disabled={busy || savingBuiltIn} aria-label={isZh ? '关闭' : 'Close'}>×</button>
    </header>
    <div className="usb-fm-volumes" aria-label={isZh ? '存储容量' : 'Storage capacity'} aria-busy={storageLoading}>
      {(['sd', 'data'] as const).map(key => {
        const usage = storage.find(item => item.volume === key);
        const known = usage?.totalBytes != null && usage.totalBytes > 0 && usage.usedBytes != null && usage.availableBytes != null;
        const ssd = usage?.mountPath === '/mnt/home';
        const mountPath = key === 'sd' || ssd || known ? usage?.mountPath : undefined;
        const label = key === 'sd' ? 'SD' : ssd ? 'SSD (NVMe)'
          : known && usage.mountPath === '/data' ? 'eMMC (data)' : (isZh ? '数据盘' : 'Data volume');
        const percent = known ? Math.min(100, Math.max(0, usage.usedBytes! / usage.totalBytes! * 100)) : null;
        const unavailable = storageLoading ? (isZh ? '正在读取容量…' : 'Loading capacity…')
          : storageError ? (isZh ? '容量读取失败，点击刷新重试' : 'Capacity unavailable; refresh to retry')
          : ssd ? (isZh ? '已检测到 SSD，数据分区未挂载' : 'SSD detected, data partition not mounted')
          : (isZh ? '未挂载或存储不可用' : 'Not mounted or unavailable');
        return <button key={key} className={volume === key ? 'active' : ''} onClick={() => chooseVolume(key)}
          disabled={busy || storageLoading || (!known && !storageError)}
          aria-pressed={volume === key} title={storageError || mountPath}>
          <span className="usb-fm-volume-title"><strong>{label}</strong>
            {percent !== null && <small>{percent.toFixed(1)}% {isZh ? '已用' : 'used'}</small>}</span>
          <span className="usb-fm-volume-capacity">{known
            ? `${isZh ? '已用' : 'Used'} ${formatSize(usage.usedBytes!)} / ${isZh ? '总容量' : 'Total'} ${formatSize(usage.totalBytes!)}`
            : unavailable}</span>
          <span className="usb-fm-volume-meter" aria-hidden="true"><i style={{ width: `${percent ?? 0}%` }} /></span>
          <small className="usb-fm-volume-free">{known
            ? `${isZh ? '可用' : 'Free'} ${formatSize(usage.availableBytes!)}${storageLoading ? (isZh ? ' · 刷新中…' : ' · Refreshing…') : ''}`
            : mountPath}</small>
        </button>;
      })}
    </div>
    <nav className="usb-fm-breadcrumb" aria-label={isZh ? '当前路径' : 'Current path'}>
      {volume && <button onClick={() => setLocation({ volume, segments: [] })} disabled={busy}>{volume}</button>}
      {segments.map((part, index) => <span key={`${index}-${part}`}>
        <b>/</b><button onClick={() => setLocation({ volume, segments: segments.slice(0, index + 1) })} disabled={busy}>{part}</button>
      </span>)}
    </nav>
    <div className="usb-fm-toolbar">
      <button onClick={() => refresh()} disabled={busy || loading}>↻ {isZh ? '刷新' : 'Refresh'}</button>
      <button onClick={() => void upload()} disabled={busy || !canBrowse}>↑ {isZh ? '上传文件' : 'Upload'}</button>
      <button onClick={() => void uploadFolder()} disabled={busy || !canBrowse}>↑ {isZh ? '上传文件夹' : 'Upload folder'}</button>
      <button onClick={() => void openBuiltIn()} disabled={busy || !selectedEntry || selectedEntry.directory}>✎ {isZh ? '内置编辑' : 'Edit here'}</button>
      <button onClick={() => void openEditor()} disabled={busy || !selectedEntry || selectedEntry.directory}>↗ {isZh ? '电脑打开' : 'Open on computer'}</button>
      <button onClick={() => void download()} disabled={busy || !selectedEntry || selectedEntry.directory}>↓ {isZh ? '下载' : 'Download'}</button>
      <button onClick={() => selectedEntry && beginRename(selectedEntry)} disabled={busy || !selectedEntry}>✎ {isZh ? '重命名' : 'Rename'}</button>
      <button onClick={() => markTransfer(false)} disabled={busy || !selectedEntry}>⧉ {isZh ? '拷贝' : 'Copy'}</button>
      <button onClick={() => markTransfer(true)} disabled={busy || !selectedEntry}>✂ {isZh ? '移动' : 'Move'}</button>
      <button onClick={() => void remove()} disabled={busy || !selectedEntry}>🗑 {isZh ? '删除' : 'Delete'}</button>
      <input ref={fileInput} type="file" multiple hidden onChange={event => void uploadBrowserFiles(event.target.files)} />
      <input ref={folderUploadInput} type="file" multiple hidden onChange={event => void uploadBrowserFolder(event.target.files)} />
    </div>
    {renameName !== null && <div className="usb-fm-action">
      <label>{isZh ? '新名称' : 'New name'} <input value={renameName} autoFocus onChange={event => setRenameName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void rename(); if (event.key === 'Escape') setRenameName(null); }} disabled={busy} /></label>
      <button onClick={() => void rename()} disabled={busy || !validName(renameName.trim())}>{isZh ? '确定' : 'Rename'}</button>
      <button onClick={() => setRenameName(null)} disabled={busy}>{isZh ? '取消' : 'Cancel'}</button>
    </div>}
    {clipboard && <div className="usb-fm-action">
      <span>{clipboard.move ? (isZh ? '移动' : 'Move') : (isZh ? '拷贝' : 'Copy')}: {clipboard.source} → {directory}/</span>
      <label>{isZh ? '目标名称' : 'Target name'} <input value={pasteName} onChange={event => setPasteName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void paste(); }} disabled={busy} /></label>
      <button onClick={() => void paste()} disabled={busy || !canBrowse || !validName(pasteName.trim())}>{isZh ? '粘贴' : 'Paste'}</button>
      <button onClick={() => setClipboard(null)} disabled={busy}>{isZh ? '取消' : 'Cancel'}</button>
    </div>}
    {editorSessions.length > 0 && <div className="usb-fm-edit-sessions" aria-label={isZh ? '电脑编辑记录' : 'Computer editor sessions'}>
      {editorSessions.map(session => <div className="usb-fm-edit-session" key={session.id}>
        <div><strong>{session.remotePath}</strong><small>{session.application} · {session.localPath}</small>
          {session.localError && <small role="alert">{session.localError}</small>}</div>
        {session.modified
          ? <button onClick={() => void saveEditor(session)} disabled={busy}>{isZh ? '保存回仿真机' : 'Save to simulator'}</button>
          : !session.localError && <small>{isZh ? '未修改' : 'Unchanged'}</small>}
        <button onClick={() => void finishEditor(session)} disabled={busy} title={isZh ? '只移除记录，本地副本保留' : 'Remove session; keep local copy'}>{isZh ? '移除记录' : 'Remove session'}</button>
      </div>)}
    </div>}
    <div className="usb-fm-list" role="listbox" aria-label={isZh ? '文件列表' : 'Files'} onContextMenu={event => showContextMenu(event, null)}>
      <div className="usb-fm-columns" aria-hidden="true"><span /><span>{isZh ? '名称' : 'Name'}</span><span>{isZh ? '大小' : 'Size'}</span><span>{isZh ? '修改时间' : 'Modified'}</span><span /></div>
      {segments.length > 0 && <button className="usb-fm-row" onClick={() => setLocation({ volume, segments: segments.slice(0, -1) })} disabled={busy}><span>↰</span><strong>..</strong><small /><time /><span /></button>}
      {entries.map(entry => <button key={entry.name} className={`usb-fm-row ${selected === entry.name ? 'selected' : ''}`}
        onClick={() => setSelected(entry.name)} onDoubleClick={() => entry.directory ? openDirectory(entry.name) : void openBuiltIn(entry)} onContextMenu={event => showContextMenu(event, entry)} disabled={busy} role="option" aria-selected={selected === entry.name}>
        <span>{entry.directory ? '📁' : '📄'}</span><strong>{entry.name}</strong><small>{entry.directory ? '' : formatSize(entry.size)}</small>
        <time>{formatModified(entry.modified, isZh)}</time>
        {entry.directory && <span className="usb-fm-open" onClick={event => { event.stopPropagation(); openDirectory(entry.name); }}>›</span>}
      </button>)}
      {!loading && entries.length === 0 && <div className="usb-fm-empty">{directoryStatus || (isZh ? '目录为空' : 'Directory is empty')}</div>}
    </div>
    <footer className="usb-fm-footer">
      <label>{isZh ? '新建目录' : 'New folder'} <input ref={folderInput} value={folderName} onChange={event => setFolderName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void createFolder(); }} placeholder={isZh ? '目录名' : 'Folder name'} disabled={busy || !canBrowse} /></label>
      <button onClick={() => void createFolder()} disabled={busy || !canBrowse || !folderName.trim()}>{isZh ? '创建' : 'Create'}</button>
      <span aria-live="polite">{directoryStatus}</span>
    </footer>
    {contextMenu && <div className="usb-fm-context-overlay" onMouseDown={() => setContextMenu(null)} onContextMenu={event => { event.preventDefault(); setContextMenu(null); }}>
      <div className="usb-fm-context" role="menu" style={{ left: contextMenu.x, top: contextMenu.y }} onMouseDown={event => event.stopPropagation()}>
        {contextMenu.entry ? <>
          {contextMenu.entry.directory
            ? <button role="menuitem" onClick={() => { openDirectory(contextMenu.entry!.name); setContextMenu(null); }}>{isZh ? '打开文件夹' : 'Open folder'}</button>
            : <>
              <button role="menuitem" onClick={() => { void openBuiltIn(contextMenu.entry!); setContextMenu(null); }}>{isZh ? '使用内置编辑器打开' : 'Open in built-in editor'}</button>
              <button role="menuitem" onClick={() => { void openEditor(contextMenu.entry!); setContextMenu(null); }}>{isZh ? '使用电脑编辑器打开…' : 'Open with computer editor…'}</button>
              <button role="menuitem" onClick={() => { void download(contextMenu.entry!); setContextMenu(null); }}>{isZh ? '下载' : 'Download'}</button>
            </>}
          <button role="menuitem" onClick={() => { beginRename(contextMenu.entry!); setContextMenu(null); }}>{isZh ? '重命名' : 'Rename'}</button>
          <button role="menuitem" onClick={() => { markTransfer(false, contextMenu.entry!); setContextMenu(null); }}>{isZh ? '拷贝' : 'Copy'}</button>
          <button role="menuitem" onClick={() => { markTransfer(true, contextMenu.entry!); setContextMenu(null); }}>{isZh ? '移动' : 'Move'}</button>
          {contextMenu.entry.directory && clipboard && <button role="menuitem" onClick={() => { void paste(`${directory}/${contextMenu.entry!.name}`); setContextMenu(null); }}>{isZh ? '粘贴到此文件夹' : 'Paste into folder'}</button>}
          <div className="usb-fm-context-separator" />
          <button role="menuitem" onClick={() => { void remove(contextMenu.entry!); setContextMenu(null); }}>{isZh ? '删除' : 'Delete'}</button>
        </> : <>
          <button role="menuitem" onClick={() => { void paste(); setContextMenu(null); }} disabled={!clipboard || loading}>{isZh ? '粘贴到此目录' : 'Paste here'}</button>
          <button role="menuitem" onClick={() => { void uploadFolder(); setContextMenu(null); }}>{isZh ? '上传文件夹…' : 'Upload folder…'}</button>
          <button role="menuitem" onClick={() => { folderInput.current?.focus(); setContextMenu(null); }}>{isZh ? '新建目录' : 'New folder'}</button>
          <div className="usb-fm-context-separator" />
          <button role="menuitem" onClick={() => { refresh(); setContextMenu(null); }}>{isZh ? '刷新' : 'Refresh'}</button>
        </>}
      </div>
    </div>}
    {builtInEditor && <div className="usb-fm-builtin" role="dialog" aria-label={isZh ? '内置文件编辑器' : 'Built-in file editor'}>
      <header className="usb-fm-builtin-header" onPointerDown={event => beginWindowGesture(event, 'drag')} onPointerMove={updateWindowGesture} onPointerUp={endWindowGesture} onPointerCancel={endWindowGesture}>
        <div><strong>{builtInEditor.path}</strong><small>{isZh ? '内置文本编辑器 · CodeMirror' : 'Built-in text editor · CodeMirror'}</small></div>
        <button onClick={closeBuiltIn} disabled={savingBuiltIn} aria-label={isZh ? '关闭编辑器' : 'Close editor'}>×</button>
      </header>
      <Suspense fallback={<div className="usb-fm-code-editor">{isZh ? '正在加载编辑器…' : 'Loading editor…'}</div>}>
        <UsbTextEditor path={builtInEditor.path} content={builtInEditor.original}
          onChange={content => {
            setBuiltInEditor(current => current ? { ...current, content } : current);
            setBuiltInStatus('');
          }} />
      </Suspense>
      <footer className="usb-fm-builtin-footer">
        <span>{builtInEditor.content === builtInEditor.original ? (isZh ? '未修改' : 'Unchanged') : (isZh ? '有未保存的修改' : 'Unsaved changes')}</span>
        <span role="status">{builtInStatus}</span>
        {builtInEditor.content !== builtInEditor.original && <button onClick={() => void saveBuiltIn()} disabled={savingBuiltIn}>
          {isZh ? '保存回仿真机' : 'Save to simulator'}
        </button>}
        <button onClick={closeBuiltIn} disabled={savingBuiltIn}>{isZh ? '关闭' : 'Close'}</button>
      </footer>
    </div>}
    {folderConflict && <div className="usb-fm-conflict-overlay" role="dialog" aria-label={isZh ? '处理同名文件' : 'Resolve duplicate files'}>
      <div className="usb-fm-conflict-dialog">
        <strong>{isZh ? '目标已有同名文件夹' : 'A folder with this name already exists'}</strong>
        <p>{folderConflict}</p>
        <p>{isZh ? '文件夹会合并。遇到同名文件时，请选择如何处理；其他文件继续上传。' : 'Folders will merge. Choose how to handle files with the same name; other files will still upload.'}</p>
        <div>
          <button onClick={() => chooseFolderConflict('overwrite')}>{isZh ? '覆盖全部同名文件' : 'Overwrite all duplicates'}</button>
          <button onClick={() => chooseFolderConflict('skip')}>{isZh ? '跳过全部同名文件' : 'Skip all duplicates'}</button>
          <button onClick={() => chooseFolderConflict(null)}>{isZh ? '取消上传' : 'Cancel upload'}</button>
        </div>
      </div>
    </div>}
    <div className="usb-fm-resize-handle" role="separator" aria-label={isZh ? '拖动调整文件管理窗口大小' : 'Drag to resize file manager'}
      onPointerDown={event => beginWindowGesture(event, 'resize')} onPointerMove={updateWindowGesture}
      onPointerUp={endWindowGesture} onPointerCancel={endWindowGesture} />
    </div>
  </div>, document.body);
}
