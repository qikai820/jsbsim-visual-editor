import { getLanguage, uiText } from '../../i18n';
import { exportSceneCollision } from '../../sim/sceneCollision';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import { Box3, Vector3, type Object3D } from 'three';
import { MAX_SCENE_BYTES, MAX_VISUAL_GROUND_OFFSET_M, newSceneDocument, newSceneWindsock, packSceneFiles, packSceneSources, sceneObjectVisible, validateSceneDocument, type SceneAsset, type SceneDocument, type SceneObject, type SceneSourceFile } from '../../sim/sceneDocument';
import { disposeSceneAsset, loadSceneAsset } from './sceneAssetLoader';
import { waitForSceneTask } from './sceneTask';
import { useBundledF35 } from './useBundledF35';
import { F35_MODEL_KEY } from '../../sim/sceneF35';
import { downloadSceneAsset } from '../../sim/sceneOnline';
import { exportSensorScene, zipSensorScene } from '../../sim/sceneVisual';

export type TransformMode = 'translate' | 'rotate' | 'scale';
export const IEA_22MW_BLADE_NAME = 'IEA 22 MW 风机叶片（137.8 米）';
type Content = { document: SceneDocument; models: Map<string, Object3D>; automaticGeoreference?: SceneDocument['georeference'];
  placement?: { id: string; copied?: boolean; error?: string } };
type SceneTask = { loaded: Map<string, Object3D>; signal: AbortSignal; report: (message: string) => void };
const VISUAL_GROUND_OFFSET_KEY = 'jsbsim-scene-visual-ground-offset-m-v1';
function savedVisualGroundOffset(): number {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(VISUAL_GROUND_OFFSET_KEY) ?? '0');
    if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_VISUAL_GROUND_OFFSET_M) return value;
  } catch { /* Unavailable or invalid preferences use the default display height. */ }
  return 0;
}
export function useSceneEditor() {
  const [content, setContent] = useState<Content>(() => ({ document: { ...newSceneDocument(), visualGroundOffsetM: savedVisualGroundOffset() }, models: new Map() }));
  const f35 = useBundledF35(content.document.objects.some(object => object.builtin === 'f35'));
  const models = useMemo(() => {
    const result = new Map(content.models);
    if (f35.model) result.set(F35_MODEL_KEY, f35.model);
    return result;
  }, [content.models, f35.model]);
  const sensorSceneCache = useRef<{
    document: SceneDocument;
    models: Map<string, Object3D>;
    scene: Awaited<ReturnType<typeof exportSensorScene>>;
  } | null>(null);
  useEffect(() => {
    const cache = sensorSceneCache.current;
    if (cache && (cache.document !== content.document || cache.models !== models)) sensorSceneCache.current = null;
  }, [content.document, models]);
  const [collisionSnapshot, setCollisionSnapshot] = useState<{ document: SceneDocument; revision: number } | null>(null);
  const [enabled, setEnabled] = useState(false), [selectedId, setSelectedId] = useState<string | null>(null);
  const [transformMode, setTransformMode] = useState<TransformMode>('translate');
  const [focusRevision, setFocusRevision] = useState(0), [busy, setBusy] = useState(false);
  const [busyMessage, setBusyMessage] = useState(''), [canCancel, setCanCancel] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState('');
  useEffect(() => {
    const placement = content.placement;
    if (!placement) return;
    if (placement.error) { setError(placement.error); return; }
    setSelectedId(placement.id); setFocusRevision(v => v + 1); setError('');
    setNotice(placement.copied ? uiText("已复制风袋并错开放置，可独立调整位置。", "Duplicated windbags are not correctly open and can be repositioned independently.") : uiText("已添加风袋并自动错开放置，可继续添加或调整位置。", "A windbag has been added and is automatically wrongly opened to continue adding or repositioning."));
  }, [content.placement]);
  const alive = useRef(true), lock = useRef(false), owned = useRef(content.models);
  const latestContent = useRef(content); latestContent.current = content;
  const active = useRef<AbortController | null>(null);
  const visualGroundOffset = content.document.visualGroundOffsetM ?? 0;
  useEffect(() => {
    try { localStorage.setItem(VISUAL_GROUND_OFFSET_KEY, String(visualGroundOffset)); }
    catch { /* Keep editing usable when local preferences cannot be written. */ }
  }, [visualGroundOffset]);
  useEffect(() => {
    for (const [id, model] of owned.current) if (content.models.get(id) !== model) disposeSceneAsset(model);
    owned.current = content.models;
  }, [content.models]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; active.current?.abort(); for (const model of owned.current.values()) disposeSceneAsset(model); }; }, []);

  const updateDocument = (patch: Partial<SceneDocument>) => setContent(current => ({ ...current, document: { ...current.document, ...patch } }));
  // A loaded scene or a manual edit owns its datum. Only automatically filled
  // values follow model changes, unless the user explicitly chooses a reset.
  const applyModelOrigin = useCallback((georeference: SceneDocument['georeference'], force = false) => setContent(current => {
    if (!force && current.document.georeference && current.document.georeference !== current.automaticGeoreference) return current;
    if (current.document.georeference === georeference) return current;
    return { ...current, document: { ...current.document, georeference }, automaticGeoreference: georeference };
  }), []);
  const updateObject = (id: string, patch: Partial<SceneObject>) => setContent(current => ({ ...current,
    document: { ...current.document, objects: current.document.objects.map(object => object.id === id ? { ...object, ...patch } : object) },
  }));
  const removeObject = (id: string) => {
    setContent(current => {
      const objects = current.document.objects.filter(object => object.id !== id);
      const assets = current.document.assets.filter(asset => objects.some(object => object.assetId === asset.id));
      return { ...current, document: { ...current.document, objects, assets }, models: new Map([...current.models].filter(([key]) => assets.some(asset => asset.id === key))) };
    }); setSelectedId(null);
  };
  const appendWindsock = (sourceId?: string) => {
    if (content.document.objects.length >= 1000) { setError(uiText("场景最多支持 1000 个物体", "The scenario supports a maximum of 1,000 objects")); return; }
    const id = crypto.randomUUID();
    // Use the latest queued document for numbering and placement, including
    // several clicks batched into one render.
    setContent(current => {
      try {
        if (current.document.objects.length >= 1000) throw new Error(uiText("场景最多支持 1000 个物体", "The scenario supports a maximum of 1,000 objects"));
        const source = current.document.objects.find(object => object.id === sourceId && object.builtin === 'windsock');
        const object = newSceneWindsock(current.document.objects, id, source);
        return { ...current, document: { ...current.document, objects: [...current.document.objects, object] }, placement: { id, copied: !!source } };
      } catch (error) { return { ...current, placement: { id, error: error instanceof Error ? error.message : String(error) } }; }
    });
  };
  const addWindsock = () => appendWindsock();
  const copyWindsock = (id: string) => appendWindsock(id);

  const run = async (message: string, operation: (task: SceneTask) => Promise<void>, cancellable = true, requestSignal?: AbortSignal) => {
    if (lock.current) {
      if (requestSignal) throw Error(uiText('正在处理另一项场景操作。', 'Another scene operation is in progress.'));
      return;
    }
    requestSignal?.throwIfAborted();
    const controller = new AbortController(); active.current = controller;
    const cancelRequest = () => controller.abort();
    requestSignal?.addEventListener('abort', cancelRequest, { once: true });
    lock.current = true; setBusy(true); setBusyMessage(message); setCanCancel(cancellable); setError(''); setNotice('');
    const loaded = new Map<string, Object3D>();
    const report = (message: string) => { if (alive.current && !controller.signal.aborted) setBusyMessage(message); };
    try { await operation({ loaded, signal: controller.signal, report }); }
    catch (e) {
      for (const model of loaded.values()) disposeSceneAsset(model);
      if (alive.current) setError(e instanceof Error ? e.message : String(e));
      if (requestSignal) throw e;
    }
    finally {
      requestSignal?.removeEventListener('abort', cancelRequest);
      active.current = null; lock.current = false;
      if (alive.current) { setBusy(false); setCanCancel(false); }
    }
  };
  const loadAssets = async (assets: SceneAsset[], { loaded, signal, report }: SceneTask) => {
    for (const [index, asset] of assets.entries()) {
      report(`正在读取模型与贴图（${index + 1}/${assets.length}）：${asset.entry}`);
      loaded.set(asset.id, await loadSceneAsset(asset, signal));
    }
  };
  const importAssets = (prepare: (signal: AbortSignal) => Promise<SceneAsset[]>, message: string,
    objectProperties?: Pick<SceneObject, 'name' | 'collision'>) => run(message, async task => {
    const { loaded, signal } = task;
    const assets = await prepare(signal);
    if (!assets.length) return;
    // Sequential loading bounds peak memory and allows cleanup on any failure.
    await loadAssets(assets, task);
    if (!alive.current || signal.aborted) { for (const model of loaded.values()) disposeSceneAsset(model); return; }
    const objects: SceneObject[] = assets.map(asset => ({ id: crypto.randomUUID(), assetId: asset.id,
      name: asset.entry.split('/').pop()!.replace(/\.(glb|gltf)$/i, ''), visible: true,
      position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], ...objectProperties }));
    // Validate the resulting size before committing any live state.
    const document = latestContent.current.document;
    validateSceneDocument({ ...document, assets: [...document.assets, ...assets], objects: [...document.objects, ...objects] });
    setContent(current => ({ ...current, document: { ...current.document, assets: [...current.document.assets, ...assets], objects: [...current.document.objects, ...objects] },
      models: new Map([...current.models, ...loaded]) }));
    setSelectedId(objects[0].id); setFocusRevision(v => v + 1); setNotice(uiText("已导入 {0} 个物体", "Imported {0} objects", objects.length));
  });
  const importFiles = (files: File[]) => importAssets(signal => waitForSceneTask(packSceneFiles(files), signal, '读取导入文件'), '正在读取导入文件…');
  const addWindTurbineBlade = () => importAssets(signal => waitForSceneTask((async () => {
    const entry = 'iea22mw-137m8.glb';
    const response = await fetch(`${import.meta.env.BASE_URL}scenery/wind-turbine/${entry}`, { signal });
    if (!response.ok) throw new Error(uiText("风机叶片模型读取失败（{0}）", "The wind blade model failed to read ({0})", response.status));
    return packSceneFiles([new File([await response.blob()], entry, { type: 'model/gltf-binary' })]);
  })(), signal, '读取物体库中的风机叶片'), '正在读取物体库中的风机叶片…', { name: IEA_22MW_BLADE_NAME, collision: false });
  const importOnline = (url: string, replaceScenery = true) => run('正在连接在线模型…', async task => {
    const asset = await downloadSceneAsset(url, task);
    await loadAssets([asset], task);
    if (!alive.current || task.signal.aborted) { for (const model of task.loaded.values()) disposeSceneAsset(model); return; }
    const bounds = new Box3().setFromObject(task.loaded.get(asset.id)!);
    if (bounds.isEmpty()) throw new Error(uiText("在线模型没有可显示的网格", "There is no grid to display in the online model"));
    const center = bounds.getCenter(new Vector3());
    const object: SceneObject = { id: crypto.randomUUID(), assetId: asset.id, name: '在线地景', visible: true,
      position: [-center.x, -bounds.min.y, -center.z], rotation: [0, 0, 0], scale: [1, 1, 1] };
    const current = latestContent.current;
    const objects = replaceScenery ? current.document.objects.filter(object => object.builtin === 'windsock') : current.document.objects;
    const assets = replaceScenery ? [] : current.document.assets;
    const document = validateSceneDocument({ ...current.document, showBase: replaceScenery ? false : current.document.showBase,
      objects: [...objects, object], assets: [...assets, asset] });
    setContent(current => ({ ...current, document, models: replaceScenery ? task.loaded : new Map([...current.models, ...task.loaded]) }));
    setSelectedId(object.id); setFocusRevision(v => v + 1);
    setNotice(replaceScenery ? uiText("在线地景已加载，飞机和风袋保留。请核对位置、比例与地面高度；仿真碰撞需重新同步地图。", "The online landscape is loaded and the aircraft and windbags are kept. Check location, ratio and altitude on the ground; simulation collisions need to be synchronized with the map.")
      : uiText("在线模型已添加，可编辑位置并保存场景。", "The online model has been added to edit the location and save the scene."));
  });
  const importDirectory = () => importAssets(async signal => {
    // The native chooser may remain open while the user selects a directory.
    const files = await waitForSceneTask(invoke<SceneSourceFile[] | null>('scene_import_directory', { language: getLanguage() }), signal, '读取目录', undefined, 0);
    return files ? packSceneSources(files) : [];
  }, '请选择场景资源目录，正在等待读取…');
  const loadScene = (name: string, read: () => Promise<File>, onLoaded: (document: SceneDocument, focused: SceneObject | undefined) => void,
    options?: { signal: AbortSignal; focusObject?: string }) => run(`正在读取场景文件：${name}`, async task => {
    const { loaded, signal } = task;
    const file = await waitForSceneTask(read(), signal, `读取 ${name}`);
    if (file.size > MAX_SCENE_BYTES) throw new Error(uiText("场景文件超过 140 MB", "The scene file is more than 140 MB"));
    const document = validateSceneDocument(JSON.parse(await waitForSceneTask(file.text(), signal, `读取 ${file.name}`)));
    const visible = document.objects.filter(object => sceneObjectVisible(object, document.showBase));
    const target = options?.focusObject;
    const focused = target
      ? visible.find(object => object.id === target) ?? visible.find(object => object.name === target)
      : options ? visible.find(object => object.assetId) ?? visible[0] : document.objects[0];
    if (target && !focused) throw Error(uiText('找不到可见物体 {0}。', 'No visible object matches {0}.', target));
    await loadAssets(document.assets, task);
    signal.throwIfAborted();
    // Files with an explicit offset own that value, including zero. Older
    // scenes keep the current local display preference instead of resetting it.
    setContent(current => ({ document: { ...document, visualGroundOffsetM: document.visualGroundOffsetM ?? current.document.visualGroundOffsetM ?? 0 }, models: loaded }));
    setSelectedId(focused?.id ?? null); setFocusRevision(v => v + 1); setNotice(uiText("场景已加载", "The scene is loaded."));
    onLoaded(document, focused);
  }, true, options?.signal);
  const save = (groundAltitude: number | null) => {
    try {
      const document = validateSceneDocument({ ...content.document, groundAltitude });
      const text = JSON.stringify(document);
      if (new Blob([text]).size > MAX_SCENE_BYTES) throw new Error(uiText("场景文件超过 140 MB", "The scene file is more than 140 MB"));
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const link = window.document.createElement('a'); link.href = url;
      link.download = `${document.name.replace(/[\\/:*?"<>|]/g, '_') || '场景'}.scene.json`;
      window.document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setError(''); setNotice(uiText("已导出场景文件，包含模型、贴图和布局", "Exported scene file containing models, posters and layouts"));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const exportCollision = () => {
    try {
      const text = exportSceneCollision(content.document, models);
      setCollisionSnapshot({ document: content.document, revision: Number(text.split(" ")[1]) });
      const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
      const link = document.createElement('a'); link.href = url; link.download = 'scene.collision'; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setError(''); setNotice(uiText("碰撞文件已导出；尚未同步或生效。放入正在使用的模型目录，重新加载模型并核对运行端 scene/loaded 与启动日志。", "Collision file is exported; it has not been synchronized or validated. Put in the active model directory, reload the model and check the run-end scene/loaded log with the startup log."));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const getSensorScene = async (report: SceneTask['report']) => {
    const document = content.document;
    const cache = sensorSceneCache.current;
    if (cache?.document === document && cache.models === models) return cache.scene;
    const labels = {
      collision: uiText('正在生成 MID-360 碰撞地图…', 'Building MID-360 collision map…'),
      cameraGeometry: uiText('正在整理摄像头场景网格…', 'Preparing camera scene meshes…'),
      cameraGlb: uiText('正在编码摄像头 GLB…', 'Encoding camera GLB…'),
    };
    const scene = await exportSensorScene(document, models, stage => report(labels[stage]));
    if (alive.current && latestContent.current.document === document) sensorSceneCache.current = { document, models, scene };
    return scene;
  };
  const exportSensors = () => run('正在生成摄像头和 MID-360 场景…', async ({ report }) => {
    const scene = await getSensorScene(report);
    report(uiText('正在打包传感器场景 ZIP…', 'Packaging sensor scene ZIP…'));
    const zip = zipSensorScene(scene);
    const url = URL.createObjectURL(new Blob([new Uint8Array(zip)], { type: 'application/zip' }));
    const link = document.createElement('a'); link.href = url; link.download = 'sensor-scene.zip';
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setCollisionSnapshot({ document: content.document, revision: scene.revision });
    setNotice(uiText("已导出摄像头 GLB 和 MID-360 碰撞地图。解压到同一模型目录即可加载。", "GLB and MID-360 collision maps have been exported. You can load them by depressing to the same model directory."));
  }, false);
  const uploadSensorScene = (model: string) => run(`正在为 ${model} 生成传感器场景包…`, async ({ report }) => {
    if (!model) throw new Error(uiText("请先选择仿真模型", "Please select a simulation model first."));
    const scene = await getSensorScene(report);
    report(uiText('正在准备传输场景文件…', 'Preparing scene files for transfer…'));
    const visual = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(new Blob([new Uint8Array(scene.visual)]));
    });
    const onProgress = new Channel<{ stage: string; transferred: number; total: number }>();
    const stages: Record<string, string> = {
      waiting: uiText('等待文件传输通道', 'Waiting for file transfer channel'),
      upload: uiText('正在上传传感器场景', 'Uploading sensor scene'),
      upload_stopped: uiText('正在上传传感器场景（停仿提速）', 'Uploading sensor scene at the idle transfer rate'),
      verify_temporary_hash: uiText('正在板端校验临时文件 SHA-256', 'Checking temporary file SHA-256 on the simulator'),
      verify_temporary: uiText('正在读回校验临时文件', 'Verifying the temporary file'),
      commit: uiText('正在提交传感器场景', 'Committing sensor scene'),
      verify_hash: uiText('正在板端校验正式文件 SHA-256', 'Checking committed file SHA-256 on the simulator'),
      verify: uiText('正在读回校验传感器场景', 'Verifying sensor scene'),
    };
    onProgress.onmessage = progress => report(`${stages[progress.stage] ?? '正在同步传感器场景'}：${(progress.transferred / 1024 / 1024).toFixed(2)} / ${(progress.total / 1024 / 1024).toFixed(2)} MB`);
    report(`正在上传并校验摄像头和 MID-360 场景（${((scene.visual.length + new Blob([scene.collision]).size) / 1024 / 1024).toFixed(2)} MB）…`);
    const result = await invoke<{ revision: number; path: string }>('scene_upload_collision', { model, content: scene.collision, visual, onProgress });
    if (alive.current) {
      setCollisionSnapshot({ document: content.document, revision: result.revision });
      setNotice(uiText("{0} 的传感器场景包已上传并校验，版本 {1}。重新加载模型后，请核对运行端版本。", "Sensor scene for {0} uploaded and verified. After reloading the model, check for version {1} on the simulator.", model, result.revision));
    }
  }, false);
  // Display-only height edits leave the exported collision map and its runtime
  // acknowledgement valid. Other document edits retain the existing check.
  const collisionMatches = collisionSnapshot && Object.keys({ ...collisionSnapshot.document, ...content.document }).every(key =>
    key === 'visualGroundOffsetM' || collisionSnapshot.document[key as keyof SceneDocument] === content.document[key as keyof SceneDocument]);
  return { ...content, models, collisionVersion: collisionMatches ? collisionSnapshot.revision : null, exportCollision, exportSensors, uploadSensorScene, enabled, setEnabled, selectedId, setSelectedId, transformMode, setTransformMode,
    focusRevision, focus: () => setFocusRevision(v => v + 1), busy, busyMessage, canCancel, cancel: () => active.current?.abort(), error: error || f35.error || '', notice,
    updateDocument, applyModelOrigin, updateObject, removeObject, addWindsock, copyWindsock, addWindTurbineBlade, importFiles, importOnline, importDirectory, loadScene, save, getSensorScene };
}
export type SceneEditor = ReturnType<typeof useSceneEditor>;
