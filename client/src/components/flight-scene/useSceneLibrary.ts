import { Channel, invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { uiText } from '../../i18n';
import { newSceneDocument, validateSceneDocument, type SceneDocument } from '../../sim/sceneDocument';
import {
  AIRFIELD_BUNDLE, AIRFIELD_REVISION, BUILTIN_SCENES, DEFAULT_SCENE, SCENE_LIBRARY_ASSETS, geographicSpawn, newSceneEntry,
  readScenePreferences, sceneBundleKey, sceneDocumentStore, upgradeWarehouseEquipment, writeScenePreferences,
  type SceneBoard, type SceneEntry, type SceneKey, type SceneManifest, type SceneView,
} from '../../sim/sceneLibrary';
import { isTauri } from '../../utils/tauriApi';
import type { SceneEditor } from './useSceneEditor';

type Progress = { stage: string; transferred: number; total: number };
type StartResult = { running: boolean; manifest: SceneManifest; report?: SceneBoard['report'] };
type Options = { active: boolean; live: boolean; externalLoad: boolean; model: string; instanceId: string; legacyRevision?: number | null;
  onLoaded: (document: SceneDocument, view: SceneView, entry: SceneEntry) => void };

const defaultView = (entry: SceneEntry): SceneView => ({ mode: entry.roof ? 'free' : 'follow', roofHidden: !!entry.roof, spawn: 0 });
const originSpawn = { name: '场景原点', east: 0, south: 0, height: 0, yaw: 0 };
const entrySpawns = (entry: SceneEntry, document: SceneDocument) => document.spawns ?? entry.spawns ?? [];
function sceneView(entry: SceneEntry, document: SceneDocument, model: string, prefs: ReturnType<typeof readScenePreferences>, identity?: SceneKey) {
  const { spawn: legacySpawn, ...view } = prefs.views[entry.id] ?? defaultView(entry);
  const remembered = identity && prefs.modelSpawns?.[model]?.[entry.id]?.[identity.bundle];
  const index = remembered ?? document.defaultSpawn ?? legacySpawn;
  return { ...view, spawn: entrySpawns(entry, document)[index] ? index : document.defaultSpawn ?? 0 };
}
const asFile = (document: SceneDocument) => new File([JSON.stringify(document)], 'library.scene.json', { type: 'application/json' });
const read = (id: string) => sceneDocumentStore<SceneDocument | undefined>('readonly', store => store.get(id));
const write = (id: string, document: SceneDocument) => sceneDocumentStore('readwrite', store => store.put(document, id));

function encodedVisual(visual: Uint8Array) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([new Uint8Array(visual)]));
  });
}

export function useSceneLibrary(editor: SceneEditor, options: Options) {
  const [prefs, setPrefs] = useState(readScenePreferences);
  const [entry, setEntry] = useState<SceneEntry>();
  const [board, setBoard] = useState<SceneBoard>();
  const [key, setKey] = useState<{ document: SceneDocument; value: SceneKey }>();
  const [installed, setInstalled] = useState<Record<string, string>>({});
  const [queued, setQueued] = useState<{ model: string; key: SceneKey; spawn: number; instanceId: string; generation?: number }>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const current = useRef({ editor, options, prefs, entry, board });
  current.current = { editor, options, prefs, entry, board };
  const locked = useRef(false);
  const followBoard = useRef(true);
  const initialLoad = useRef(false);
  const boardAttempt = useRef('');
  const saved = useRef(new WeakSet<SceneDocument>());
  const catalog = [...BUILTIN_SCENES, ...prefs.entries];
  const spawns = entry ? entrySpawns(entry, editor.document) : [];
  const remembers = entry ? sceneView(entry, editor.document, options.model, prefs,
    key?.document === editor.document && key.value.id === entry.id ? key.value : undefined) : defaultView(DEFAULT_SCENE);

  function changePrefs(update: (value: typeof prefs) => typeof prefs) {
    const next = update(current.current.prefs);
    writeScenePreferences(next);
    current.current.prefs = next;
    setPrefs(next);
  }

  async function act<T>(operation: () => Promise<T>, propagate = false) {
    if (locked.current || current.current.editor.busy) {
      if (propagate) throw Error('场景库正在处理另一项操作');
      return;
    }
    locked.current = true;
    setBusy(true); setMessage(''); setError('');
    try { return await operation(); }
    catch (reason) { setMessage(''); setError(String(reason)); if (propagate) throw reason; }
    finally { locked.current = false; setBusy(false); }
  }

  async function saveCurrent() {
    const { entry, editor } = current.current;
    if (!entry || saved.current.has(editor.document)) return;
    const document = editor.document.spawns === undefined && entry.spawns?.length
      ? { ...editor.document, spawns: entry.spawns } : editor.document;
    await write(entry.id, document);
    if (!entry.file && document.spawns !== entry.spawns) {
      changePrefs(value => ({ ...value, entries: value.entries.map(item =>
        item.id === entry.id ? { ...item, spawns: document.spawns } : item) }));
    }
    saved.current.add(editor.document);
  }

  async function open(target: SceneEntry) {
    const { editor, options, prefs } = current.current;
    const bundled = async () => {
      if (!target.file) throw Error(uiText('找不到本机场景文件', 'Local scene file is missing'));
      const result = await fetch(SCENE_LIBRARY_ASSETS + target.file);
      if (!result.ok) throw Error(uiText('读取场景失败（{0}）', 'Unable to load scene ({0})', result.status));
      return new File([await result.blob()], target.file, { type: 'application/json' });
    };
    await editor.loadScene(target.name, async () => {
      const cached = await read(target.id).catch(error => {
        if (!target.file) throw error;
        return undefined;
      });
      if (!cached && !target.spawns?.length) return bundled();
      const bundledDocument = async () => validateSceneDocument(JSON.parse(await (await bundled()).text()));
      const document = cached && target.id === 'warehouse'
        ? await upgradeWarehouseEquipment(cached, bundledDocument)
        : cached ?? await bundledDocument();
      return asFile(document.spawns === undefined && target.spawns?.length
        ? { ...document, spawns: target.spawns } : document);
    }, document => {
      setEntry(target);
      options.onLoaded(document, prefs.views[target.id] ?? defaultView(target), target);
    }, { signal: new AbortController().signal });
  }

  function preview(target: SceneEntry) {
    followBoard.current = false;
    if (target.id === entry?.id) return;
    void act(async () => { await saveCurrent(); await open(target); });
  }

  // Reopen the fixed default unless a live board identifies a known scene.
  useEffect(() => {
    if (!options.active || options.externalLoad || initialLoad.current || editor.busy) return;
    // Starting after this effect is committed also lets the editor finish
    // its development StrictMode cleanup before it takes ownership of assets.
    let disposed = false;
    queueMicrotask(() => {
      if (disposed || initialLoad.current || locked.current || current.current.editor.busy) return;
      initialLoad.current = true;
      const target = catalog.find(item => item.id === prefs.defaultId) ?? DEFAULT_SCENE;
      void act(() => open(target));
    });
    return () => { disposed = true; };
  }, [options.active, options.externalLoad, editor.busy]);

  useEffect(() => {
    setBoard(undefined);
    if (!options.live || !isTauri) return;
    let stopped = false, pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const value = await invoke<SceneBoard>('scene_library_status', { instanceId: Number(options.instanceId) });
        if (!stopped) setBoard(value);
      } catch { if (!stopped) setBoard(undefined); }
      finally { pending = false; }
    };
    void refresh();
    const timer = window.setInterval(refresh, 900);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [options.live, options.instanceId]);

  const report = board?.report;
  const physicalScene = report?.scene;
  const running = board?.state === 'running' || board?.state === 'paused';
  const auxiliary = options.instanceId !== '01';
  const activeId = physicalScene?.id || ((physicalScene?.revision ?? options.legacyRevision) === AIRFIELD_REVISION ? 'airfield' : '');
  useEffect(() => {
    if (!options.active || !options.live || !followBoard.current || !activeId || activeId === entry?.id || busy || editor.busy) return;
    if (board?.supported && (!running || report?.load_state !== 'ready')) return;
    const target = catalog.find(item => item.id === activeId);
    const attempt = `${options.instanceId}/${activeId}/${report?.request_id ?? 0}`;
    if (target && boardAttempt.current !== attempt) {
      boardAttempt.current = attempt;
      void act(async () => { await saveCurrent(); await open(target); });
    }
  }, [activeId, board?.supported, running, report?.load_state, entry?.id, options.active, options.live, options.instanceId, busy, editor.busy]);

  useEffect(() => {
    if (!entry || !options.active) return;
    const document = editor.document;
    let ignored = false;
    void sceneBundleKey(entry.id, document).then(value => {
      if (!ignored) setKey({ document, value });
    }).catch(() => { if (!ignored) setKey(undefined); });
    return () => { ignored = true; };
  }, [entry?.id, editor.document, options.active]);

  const identity = key?.document === editor.document && key.value.id === entry?.id ? key.value : undefined;
  const unavailable = physicalScene?.camera === 'failed' || physicalScene?.lidar === 'failed';
  const currentRunning = running && report?.load_state === 'ready' && report.model === options.model;
  const matches = !!identity && (physicalScene?.bundle
    ? currentRunning && physicalScene.id === identity.id && physicalScene.bundle === identity.bundle
    : identity.id === 'airfield' && identity.bundle === AIRFIELD_BUNDLE
      && (physicalScene?.revision ?? options.legacyRevision) === AIRFIELD_REVISION);
  const pendingActivation = !!identity && queued?.key.bundle === identity.bundle && queued.key.id === identity.id
    && queued.model === options.model && queued.spawn === remembers.spawn && queued.instanceId === options.instanceId
    && (auxiliary ? !currentRunning || !matches || queued.generation === report?.request_id : board?.state === 'stopped');
  const canSync = !!identity && !!entry && !!options.model && !!board?.supported && options.live
    && (auxiliary || board.state === 'stopped' || (currentRunning && board.canReload)) && !!editor.document.georeference;

  function synchronize(activate: boolean) {
    if (!entry || !identity || !board?.supported || !options.live || (activate && !canSync)) return;
    void act(() => syncBundle(entry, identity, editor, options, remembers, activate));
  }

  async function syncBundle(target: SceneEntry, identity: SceneKey, editor: SceneEditor, options: Options,
    remembers: SceneView, activate: boolean, guard?: () => Promise<void>) {
      const { model } = options;
      await guard?.();
      // The deployed bundle and the saved preview must reopen with the same datum.
      await saveCurrent();
      const manifest = await invoke<SceneManifest | null>('scene_library_lookup', { key: identity });
      if (!manifest) {
        const exported = await editor.getSensorScene(setMessage);
        const visual = await encodedVisual(exported.visual);
        const onProgress = new Channel<Progress>();
        onProgress.onmessage = progress => {
          const size = (value: number) => (value / (1024 * 1024)).toFixed(1);
          const action = progress.stage.startsWith('verify') ? uiText('校验场景包', 'Verifying scene package') : uiText('上传场景包', 'Uploading scene package');
          setMessage(`${action} ${size(progress.transferred)} / ${size(progress.total)} MB`);
        };
        await invoke<SceneManifest>('scene_library_install', { key: identity, collision: exported.collision, visual, onProgress });
      }
      setInstalled(items => ({ ...items, [target.id]: identity.bundle }));
      if (!activate) { setMessage(uiText('仿真机已安装此场景', 'Scene installed on simulator')); return; }
      setMessage(uiText('等待仿真机加载场景', 'Waiting for simulator to load scene'));
      const point = entrySpawns(target, editor.document)[remembers.spawn];
      const origin = editor.document.georeference!;
      const spawn = point ? geographicSpawn(point, origin) : undefined;
      const fallbackSpawn = geographicSpawn(originSpawn, origin);
      await guard?.();
      const result = await invoke<StartResult>('scene_library_select', { model, key: identity, spawn, fallbackSpawn, instanceId: Number(options.instanceId) });
      followBoard.current = true;
      setQueued({ model, key: identity, spawn: remembers.spawn, instanceId: options.instanceId, generation: report?.request_id });
      rememberSpawn(model, identity, remembers.spawn);
      setMessage(result.running ? uiText('场景已同步', 'Scene synchronized') : uiText('场景已选定，下次启动生效', 'Scene selected for the next start'));
      if (result.report) setBoard(value => value && ({ ...value, state: 'running', report: result.report }));
      if (result.running && target.roof && remembers.mode === 'free') {
        options.onLoaded(editor.document, { ...remembers, mode: 'follow' }, target);
        remember({ mode: 'follow' });
      }
      return { ...result, requiresRestart: !result.running };
  }

  async function syncFromMcp(id: string, spawn: number | undefined, instanceId: string, guard: () => Promise<void>) {
    const target = catalog.find(item => item.id === id);
    if (!target) throw Error('未找到指定场景 ID');
    return act(async () => {
      await guard();
      await saveCurrent();
      followBoard.current = false;
      if (current.current.entry?.id !== target.id) await open(target);
      const deadline = performance.now() + 3000;
      while ((current.current.entry?.id !== target.id || current.current.options.instanceId !== instanceId ||
          !current.current.options.model) && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      const selected = current.current;
      if (selected.entry?.id !== target.id || selected.options.instanceId !== instanceId || !selected.options.model ||
          !selected.editor.document.georeference) throw Error('场景或目标机型未就绪');
      const board = await invoke<SceneBoard>('scene_library_status', { instanceId: Number(instanceId) });
      if (!board.connected || !board.supported) throw Error('仿真机没有可用的场景同步服务');
      const identity = await sceneBundleKey(target.id, selected.editor.document);
      const points = entrySpawns(target, selected.editor.document);
      if (spawn !== undefined && !(points[spawn] || spawn === 0 && !points.length)) throw Error('无效的场景出生点编号');
      const view = sceneView(target, selected.editor.document, selected.options.model, selected.prefs, identity);
      return syncBundle(target, identity, selected.editor, selected.options, { ...view, spawn: spawn ?? view.spawn }, true, async () => {
        if (current.current.options.instanceId !== instanceId || current.current.options.model !== selected.options.model ||
            current.current.editor.document !== selected.editor.document) throw Error('场景工作区或模型在同步期间改变');
        await guard();
      });
    }, true);
  }

  async function register(document: SceneDocument, source?: SceneEntry) {
    const target = newSceneEntry(document, source);
    await write(target.id, document);
    changePrefs(value => ({ ...value, entries: [...value.entries, target] }));
    return target;
  }

  // A project owns its scene. Do not overwrite a scene-library entry or
  // follow the board when restoring an offline project.
  function adoptProject() {
    initialLoad.current = true;
    followBoard.current = false;
    setEntry(undefined);
  }

  function adopted(document: SceneDocument) {
    initialLoad.current = true;
    followBoard.current = false;
    // The existing file and MCP loaders have already committed the validated
    // document. Keep it visible even if local library storage is unavailable.
    const target = newSceneEntry(document);
    setEntry(target);
    void write(target.id, document).then(() => {
      changePrefs(value => ({ ...value, entries: [...value.entries, target] }));
    }).catch(reason => setError(String(reason)));
    return target;
  }

  const importFile = (file: File) => void act(async () => {
    await saveCurrent();
    await editor.loadScene(file.name, async () => file, document => {
      const target = adopted(document);
      options.onLoaded(document, defaultView(target), target);
    }, { signal: new AbortController().signal });
  });

  const create = (copy: boolean) => void act(async () => {
    await saveCurrent();
    const document = copy ? { ...editor.document, name: uiText('{0} 副本', 'Copy of {0}', entry?.name ?? editor.document.name) } : newSceneDocument();
    followBoard.current = false;
    await open(await register(document, copy ? entry : undefined));
  });

  const remove = (target: SceneEntry) => void act(async () => {
    if (target.file) return;
    if (target.id === entry?.id) await open(DEFAULT_SCENE);
    await sceneDocumentStore('readwrite', store => store.delete(target.id));
    changePrefs(value => ({ ...value, defaultId: value.defaultId === target.id ? DEFAULT_SCENE.id : value.defaultId,
      entries: value.entries.filter(item => item.id !== target.id), views: value.views }));
  });
  const rename = (target: SceneEntry, name: string) => void act(async () => {
    if (!target.file && name.trim()) {
      const renamed = { ...target, name: name.trim().slice(0, 100) };
      changePrefs(value => ({ ...value, entries: value.entries.map(item => item.id === target.id ? renamed : item) }));
      if (entry?.id === target.id) setEntry(renamed);
    }
  });

  function rememberSpawn(model: string, identity: SceneKey, index: number) {
    changePrefs(value => {
      const modelSpawns = value.modelSpawns ?? {};
      const scenes = modelSpawns[model] ?? {};
      return { ...value, modelSpawns: { ...modelSpawns, [model]: {
        ...scenes, [identity.id]: { ...scenes[identity.id], [identity.bundle]: index },
      } } };
    });
  }

  const remember = (view: Partial<SceneView>) => {
    if (!entry) return;
    try {
      changePrefs(value => ({ ...value, views: { ...value.views, [entry.id]: { ...remembers, ...view } } }));
      if (view.spawn !== undefined && identity && options.model) rememberSpawn(options.model, identity, view.spawn);
    }
    catch (reason) { setError(String(reason)); }
  };

  return { entry, spawns, catalog, defaultId: prefs.defaultId, remember, view: remembers, preview, adoptProject, adopted, importFile, saveCurrent,
    busy, error, message, board, canSync, canInstall: !!board?.supported && !!identity && !!editor.document.georeference,
    matches: matches && !unavailable, unavailable, pendingActivation, canHotSwitch: !auxiliary,
    installed: !!identity && installed[identity.id] === identity.bundle,
    synchronize, syncFromMcp, create, remove, rename,
    save: () => void act(async () => { await saveCurrent(); setMessage(uiText('布局已保存到场景库', 'Layout saved to scene library')); }),
    setDefault: (target: SceneEntry) => void act(async () => changePrefs(value => ({ ...value, defaultId: target.id, defaultChosen: true }))),
  };
}
