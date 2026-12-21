import { uiText } from '../i18n';
import { useState, useEffect, useRef } from 'react';
import {
  getAircraftLibrary, getAircraftType, loadAircraft, openUserModel, deleteUserModelFiles, simListTests, ftpDownloadScript, ftpListEngineCatalog,
  modelVersionCatalog, MODEL_COMMIT_EVENT, type ModelRevision,
} from '../utils/tauriApi';
import { fleetSlotIds, normalizeFleetSlots, normalizeFleetInitialOverrides, normalizeFleetNetworkOverrides, readFleetModelGroups, saveFleetModelGroups, type FleetInitialOverrides, type FleetNetworkOverrides, type FleetModelGroup } from '../utils/fleetModelGroups';

interface AircraftEntry {
  id: string;
  name: string;
  directory: string;
  mainFile: string;
  filePath: string;
  version: string;
  release: string;
  description: string;
  author: string;
  type: string | null;
  size: number;
  subFileCount: number;
  subFiles: string[];
  sourceId?: string; // Old catalog entries are links until first opened.
  snapshotKey?: string;
  remote?: boolean;
}

const TYPE_INFO: Record<string, { icon: string; label: string; color: string }> = {
  fixed_wing: { icon: '🛩️', get label() { return uiText("固定翼", "Fixed wing"); }, color: '#3b82f6' },
  multirotor: { icon: '🚁', get label() { return uiText("多旋翼", "Multirotor"); }, color: '#10b981' },
  helicopter: { icon: '🚁', get label() { return uiText("直升机", "Helicopter"); }, color: '#f59e0b' },
  rocket: { icon: '🚀', get label() { return uiText("火箭", "Rocket."); }, color: '#ef4444' },
  unknown: { icon: '❔', get label() { return uiText("未识别", "Unclassified"); }, color: '#64748b' },
};

function modelTypeInfo(type: AircraftEntry['type']) {
  if (type === null) return { ...TYPE_INFO.unknown, label: uiText("待识别", "Pending classification") };
  return TYPE_INFO[type] || TYPE_INFO.unknown;
}

interface Props {
  onClose: () => void;
  onLoad: (data: any, signal: AbortSignal) => void | Promise<void>;
  onSelectForSimulation?: (aircraftId: string) => void;
  onSelectScriptForSimulation?: (scriptPath: string) => void;
  onOpenModelVersions?: (model: string) => void;
  currentFleetSlots?: Record<string, string>;
  currentFleetInitialOverrides?: FleetInitialOverrides;
  currentFleetNetworkOverrides?: FleetNetworkOverrides;
  onLoadFleetGroup?: (group: FleetModelGroup) => boolean | void;
  initialTab?: 'models' | 'fleet';
}

interface ScriptEntry { name: string; file: string; path: string; aircraft?: string; initialize?: string; start?: string; end?: string; dt?: string; events?: number; error?: string; sourcePath?: string }

function waitForModelLoad<T>(request: Promise<T>, stage: string, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanup = () => { window.clearTimeout(timer); signal.removeEventListener('abort', abort); };
    const abort = () => { cleanup(); reject(new DOMException('已取消加载', 'AbortError')); };
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error(uiText("{0}超过 90 秒，请检查仿真机连接后重试", "{0} in more than 90 seconds. Check the simulator connection and try again.", stage)));
    }, 90_000);
    signal.addEventListener('abort', abort, { once: true });
    request.then(
      value => { cleanup(); resolve(value); },
      error => { cleanup(); reject(error); },
    );
    if (signal.aborted) abort();
  });
}

export default function AircraftLibrary({ onClose, onLoad, onSelectForSimulation, onSelectScriptForSimulation,
  onOpenModelVersions, currentFleetSlots, currentFleetInitialOverrides, currentFleetNetworkOverrides, onLoadFleetGroup, initialTab = 'models' }: Props) {
  const [tab, setTab] = useState<'models' | 'scripts' | 'engines' | 'propellers' | 'fleet'>(initialTab);
  const [library, setLibrary] = useState<AircraftEntry[]>([]);
  const [revisions, setRevisions] = useState<Map<string, ModelRevision> | null>(null);
  const [revisionReadFailed, setRevisionReadFailed] = useState(false);
  const [scripts, setScripts] = useState<ScriptEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [catalogReady, setCatalogReady] = useState(false);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [selected, setSelected] = useState<AircraftEntry | null>(null);
  const [loadingAircraft, setLoadingAircraft] = useState(false);
  const [loadStage, setLoadStage] = useState('');
  const [loadError, setLoadError] = useState('');
  const [modelLoadError, setModelLoadError] = useState('');
  const loadController = useRef<AbortController | null>(null);
  // Copy/rename already returned a parsed project. Consume it once within this
  // dialog only, so opening the library again always reads the latest save.
  const justCopied = useRef<Awaited<ReturnType<typeof openUserModel>> | null>(null);
  const typeController = useRef<AbortController | null>(null);
  const [selectedScript, setSelectedScript] = useState<ScriptEntry | null>(null);
  const [fleetGroups, setFleetGroups] = useState(readFleetModelGroups);
  const [selectedFleetGroup, setSelectedFleetGroup] = useState<FleetModelGroup | null>(null);
  const [userModels, setUserModels] = useState<AircraftEntry[]>(() => JSON.parse(localStorage.getItem('jsbsim-user-models') || '[]'));
  const [userScripts, setUserScripts] = useState<ScriptEntry[]>(() => JSON.parse(localStorage.getItem('jsbsim-user-scripts') || '[]'));
  const [group, setGroup] = useState<'nuttx' | 'user'>('nuttx');
  const [engineFiles, setEngineFiles] = useState<string[]>([]);
  const [propellerFiles, setPropellerFiles] = useState<string[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogLoaded, setCatalogLoaded] = useState(false);

  useEffect(() => () => { loadController.current?.abort(); }, []);
  const closeLibrary = () => {
    loadController.current?.abort();
    typeController.current?.abort();
    onClose();
  };

  useEffect(() => {
    let active = true;
    let versionRequest = 0;
    const readVersions = async () => {
      const request = ++versionRequest;
      try {
        const catalog = await modelVersionCatalog();
        if (!active || request !== versionRequest) return;
        setRevisions(new Map(Object.entries(catalog)));
        setRevisionReadFailed(false);
      } catch {
        if (!active || request !== versionRequest) return;
        setRevisions(null);
        setRevisionReadFailed(true);
      }
    };
    window.addEventListener(MODEL_COMMIT_EVENT, readVersions);
    /* The lists use the board's same USB vendor interface. Load them in
     * sequence so opening this dialog never creates competing file requests
     * that could delay the real-time EP2 telemetry reader. */
    (async () => {
      try {
        const data = await getAircraftLibrary();
        if (!active) return;
        setLibrary(data); setLoadError(''); setLoading(false);
      } catch (err: any) {
        if (!active) return;
        console.error(err);
        const message = err?.message || String(err) || uiText("无法读取 NuttX 模型库", "Unable to read NuttX model library");
        setLoadError(message.includes('USB file response timed out')
          ? uiText("{0}。可在“本地配置 → 仿真机通讯”切换到“网络”，然后重新打开模型库。", "{0}. You can switch to \"Network\" for Local Configure Simulator Communications, and then reopen the model library.", message)
          : message);
        setLoading(false);
        return;
      }
      try {
        const tests = await simListTests();
        if (active) setScripts(tests);
      } catch (error) {
        console.warn('NuttX 脚本库暂不可用：', error);
      }
      if (active) await readVersions();
      if (active) setCatalogReady(true);
    })();
    return () => {
      active = false;
      window.removeEventListener(MODEL_COMMIT_EVENT, readVersions);
    };
  }, []);

  useEffect(() => {
    if (!catalogReady || tab !== 'models' || group !== 'nuttx' || loadingAircraft) return;
    const model = library.find(entry => entry.remote && entry.type === null);
    if (!model) return;
    const controller = new AbortController();
    typeController.current = controller;
    // Keep at most one metadata read in flight on the same channel as model loads.
    void getAircraftType(model.id, controller.signal)
      .catch(() => null)
      .then(type => {
        if (controller.signal.aborted) return;
        setLibrary(entries => entries.map(entry =>
          entry.id === model.id ? { ...entry, type: type ?? 'unknown' } : entry));
      });
    return () => {
      controller.abort();
      typeController.current = null;
    };
  }, [catalogReady, tab, group, library, loadingAircraft]);

  useEffect(() => {
    if ((tab !== 'engines' && tab !== 'propellers') || catalogLoaded || catalogLoading) return;
    setCatalogLoading(true);
    ftpListEngineCatalog()
      .then(catalog => {
        setEngineFiles(catalog.engines);
        setPropellerFiles(catalog.propellers);
        setCatalogLoaded(true);
      })
      .catch(err => console.warn('发动机/螺旋桨库暂不可用：', err))
      .finally(() => setCatalogLoading(false));
  }, [tab, catalogLoaded, catalogLoading]);

  const inspectScript = async (entry: ScriptEntry) => {
    setSelectedScript(entry);
    if (entry.aircraft || entry.error) return;
    try {
      const result = await ftpDownloadScript(entry.file || entry.name);
      const documentXml = new DOMParser().parseFromString(result.xml, 'application/xml');
      if (documentXml.querySelector('parsererror')) throw new Error(uiText("XML 解析失败", "XML Parsing Failed"));
      const use = documentXml.querySelector('use'); const run = documentXml.querySelector('run');
      const detail = { ...entry, aircraft: use?.getAttribute('aircraft') || '未声明', initialize: use?.getAttribute('initialize') || '默认', start: run?.getAttribute('start') || '0', end: run?.getAttribute('end') || '未设置', dt: run?.getAttribute('dt') || '未设置', events: documentXml.querySelectorAll('event').length };
      setScripts(current => current.map(item => item.path === entry.path ? detail : item));
      setSelectedScript(current => current?.path === entry.path ? detail : current);
    } catch (error: any) {
      const detail = { ...entry, error: error?.message || String(error) };
      setScripts(current => current.map(item => item.path === entry.path ? detail : item));
      setSelectedScript(current => current?.path === entry.path ? detail : current);
    }
  };

  const versionNumber = (model?: string) => {
    const number = model ? revisions?.get(model)?.number : null;
    return number ? `v${number}` : '';
  };
  const versionStatus = revisionReadFailed ? '读取版本失败' : revisions ? '暂无版本号' : '正在读取版本…';

  const filtered = library.filter(a => {
    if (typeFilter !== 'all' && (a.type ?? 'unknown') !== typeFilter) return false;
    if (search && !a.name.toLowerCase().includes(search.toLowerCase()) && !a.id.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });
  const visibleModels = group === 'user' ? userModels.filter(entry => !search ||
    (entry.name + ' ' + entry.id).toLowerCase().includes(search.toLowerCase())) : filtered;
  const visibleFleetGroups = fleetGroups.filter(item => !search ||
    `${item.name} ${Object.values(item.slots).join(' ')}`.toLowerCase().includes(search.toLowerCase()));
  const visibleScripts = group === 'user' ? userScripts : scripts;
  const visibleComponents = tab === 'engines' ? engineFiles : propellerFiles;
  const activeModel = (group === 'user' ? userModels : library).find(item => item.id === selected?.id);
  const activeScript = selectedScript && (group === 'user' ? userScripts : scripts).some(item => item.path === selectedScript.path) ? selectedScript : null;
  const activeModelId = activeModel?.id;
  const activeModelVersion = versionNumber(activeModelId || undefined);
  const activeScriptModelVersion = versionNumber(activeScript?.aircraft);
  const activeFleetGroup = fleetGroups.find(item => item.id === selectedFleetGroup?.id) || null;
  const selectResource = (nextTab: typeof tab, nextGroup: typeof group) => {
    if (loadController.current) return;
    setModelLoadError('');
    setTab(nextTab);
    setGroup(nextGroup);
    setSelected(null);
    setSelectedScript(null);
    setSelectedFleetGroup(null);
    setSearch('');
  };
  const persistFleetGroups = (next: FleetModelGroup[]) => {
    saveFleetModelGroups(next);
    setFleetGroups(next);
  };
  const createFleetGroup = () => {
    const slots = normalizeFleetSlots(currentFleetSlots);
    if (!fleetSlotIds(slots).some(id => slots[id])) {
      alert(uiText("请先在多机仿真页面为至少一个实例选择模型", "Select a model for at least one instance first on a multiple machine simulation page"));
      return;
    }
    const input = window.prompt(uiText("模型组名称", "Model Group Name"), uiText("模型组 {0}", "Model Group {0}", fleetGroups.length + 1));
    if (input === null) return;
    const name = input.trim();
    if (!name) { alert(uiText("模型组名称不能为空", "Model group name cannot be empty")); return; }
    if (fleetGroups.some(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      alert(uiText("模型组名称已存在", "Model group name already exists")); return;
    }
    const created = { id: `fleet-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name, slots,
      initialOverrides: normalizeFleetInitialOverrides(currentFleetInitialOverrides),
      networkOverrides: normalizeFleetNetworkOverrides(currentFleetNetworkOverrides) };
    persistFleetGroups([...fleetGroups, created]);
    setSelectedFleetGroup(created);
  };
  const renameFleetGroup = (entry: FleetModelGroup) => {
    const input = window.prompt(uiText("重命名模型组", "Rename Model Group"), entry.name);
    if (input === null) return;
    const name = input.trim();
    if (!name) { alert(uiText("模型组名称不能为空", "Model group name cannot be empty")); return; }
    if (fleetGroups.some(item => item.id !== entry.id && item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      alert(uiText("模型组名称已存在", "Model group name already exists")); return;
    }
    persistFleetGroups(fleetGroups.map(item => item.id === entry.id ? { ...item, name } : item));
  };
  const updateFleetGroup = (entry: FleetModelGroup) => {
    const slots = normalizeFleetSlots(currentFleetSlots);
    if (!fleetSlotIds(slots).some(id => slots[id])) {
      alert(uiText("当前编组没有已绑定模型的实例", "There are no instances of binding models in the current grouping"));
      return;
    }
    const updated = { ...entry, slots,
      initialOverrides: normalizeFleetInitialOverrides(currentFleetInitialOverrides),
      networkOverrides: normalizeFleetNetworkOverrides(currentFleetNetworkOverrides) };
    persistFleetGroups(fleetGroups.map(item => item.id === entry.id ? updated : item));
    setSelectedFleetGroup(updated);
  };
  const deleteFleetGroup = (entry: FleetModelGroup) => {
    if (!window.confirm(uiText("从本机模型库删除「{0}」？", "Delete \"{0}\" from the machine model library?", entry.name))) return;
    persistFleetGroups(fleetGroups.filter(item => item.id !== entry.id));
    setSelectedFleetGroup(null);
  };
  const saveUserModels = (next: AircraftEntry[]) => {
    localStorage.setItem('jsbsim-user-models', JSON.stringify(next));
    setUserModels(next);
  };
  const saveUserScripts = (next: ScriptEntry[]) => {
    localStorage.setItem('jsbsim-user-scripts', JSON.stringify(next));
    setUserScripts(next);
  };
  const userDirectory = (name: string, previous?: AircraftEntry) => {
    if (/[\\/]/.test(name) || name.includes('..') || name === '.') {
      throw new Error(uiText("用户模型名称不能包含路径", "A user model name cannot contain a path."));
    }
    // Keep international display names in fdm_config. JSBSim launch IDs must be ASCII.
    const id = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/.test(name) && !name.includes('..') && !/\.$|\.xml$/i.test(name)
      ? name : 'user_' + Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, '0')).join('');
    const taken = (entry: AircraftEntry) => [entry.name, entry.id].some(value =>
      [name.toLowerCase(), id.toLowerCase()].includes(value.toLowerCase()));
    if (library.some(taken) || userModels.some(entry => entry.id !== previous?.id && taken(entry)) ||
        previous?.sourceId?.toLowerCase() === id.toLowerCase()) {
      throw new Error(uiText("名称与已有模型冲突，请使用其他名称", "This model name is already in use."));
    }
    return id;
  };
  const deleteUserModel = async (aircraft: AircraftEntry) => {
    if (!window.confirm(uiText("删除本机用户模型「{0}」及其副本文件？仿真机上的文件将保留。", "Delete local model “{0}” and its files? Simulator files will be kept.", aircraft.name))) return;
    try {
      if (aircraft.snapshotKey) await deleteUserModelFiles(aircraft.snapshotKey);
      saveUserModels(userModels.filter(item => item.id !== aircraft.id));
      setSelected(null);
    } catch (error) { setModelLoadError(String(error)); }
  };
  const renameUserScript = (script: ScriptEntry) => {
    const input = window.prompt(uiText("重命名用户脚本", "Rename user script"), (script.name || script.file).replace(/\.xml$/i, ''));
    if (input === null) return;
    const name = input.trim().replace(/\.xml$/i, '').trim();
    if (!name) { alert(uiText("用户脚本名称不能为空", "User script name cannot be empty")); return; }
    const filename = `${name}.xml`;
    if (userScripts.some(item => item.path !== script.path && item.name.toLocaleLowerCase() === filename.toLocaleLowerCase())) {
      alert(uiText("用户脚本名称已存在", "User script name already exists")); return;
    }
    const renamed = { ...script, name: filename };
    saveUserScripts(userScripts.map(item => item.path === script.path ? renamed : item));
    setSelectedScript(renamed);
  };
  const deleteUserScript = (script: ScriptEntry) => {
    const name = (script.name || script.file).replace(/\.xml$/i, '');
    if (!window.confirm(uiText("从用户脚本库删除「{0}」？\n\n仅删除本机库中的条目，不会删除 NuttX 上的原始脚本。", "Remove \"{0}\" from the user script library? Delete only entries in this hangar and not the original script on NuttX.", name))) return;
    saveUserScripts(userScripts.filter(item => item.path !== script.path));
    setSelectedScript(null);
  };
  const copyScript = (script: ScriptEntry) => {
    const name = window.prompt(uiText("请输入用户脚本名称", "Please enter a user script name"), uiText("{0} 副本", "{0} Copy", (script.name || script.file).replace(/\.xml$/i, '')));
    if (!name?.trim()) return;
    const copy = { ...script, name: `${name.trim()}.xml`, path: `user-script-${Date.now()}`, sourcePath: script.sourcePath || script.path };
    saveUserScripts([...userScripts, copy]);
    setGroup('user'); setSelectedScript(copy);
  };

  const handleLoad = async (aircraft: AircraftEntry, action: 'load' | 'copy' | 'rename' = 'load') => {
    if (loadController.current) return;
    typeController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    setModelLoadError('');
    setLoadingAircraft(true);
    try {
      const copy = action === 'copy';
      const local = copy || group === 'user';
      const create = local && !aircraft.snapshotKey;
      let model = aircraft.id;
      let name = aircraft.name;
      if (action !== 'load') {
        const input = window.prompt(copy ? uiText("请输入用户模型名称", "Enter a user model name") : uiText("重命名用户模型", "Rename user model"),
          copy ? aircraft.id + '_copy' : name);
        if (input === null) return;
        name = input.trim();
        if (!name) throw new Error(uiText("用户模型名称不能为空", "User model name cannot be empty"));
        if (!copy && name === aircraft.name) return;
      }
      if (create || action === 'rename') model = userDirectory(name, copy ? undefined : aircraft);
      const stage = create ? uiText("复制模型和关联文件", "Copying model and dependencies") : uiText("读取模型文件", "Reading model files");
      setLoadStage(stage);
      const recent = justCopied.current;
      const reuse = local && action === 'load' && aircraft.snapshotKey && recent?.userModel?.key === aircraft.snapshotKey
        && recent.model === model && recent.aircraft.name === name;
      justCopied.current = null;
      const data = reuse ? recent : await waitForModelLoad(local
        ? openUserModel(model, name, create ? (copy ? aircraft.id : aircraft.sourceId) : undefined, aircraft.snapshotKey, controller.signal)
        : loadAircraft(model, controller.signal), stage, controller.signal);
      if (controller.signal.aborted) return;
      if (local && (!data?.userModel?.key || data.model !== model || data.aircraft?.name !== name)) {
        throw new Error(uiText("用户模型副本无效", "Invalid user model copy"));
      }
      if (create || action === 'rename') {
        const subFiles = [
          ...data.referenceFiles.map((file: any) => file.name.replace(`aircraft/${model}/`, '')),
          ...data.userModel.assets.map((file: any) => file.name),
          ...(data.editorLayout ? ['editor.layout.json'] : []),
          ...(data.userModel.parameters ? ['px4.params.json'] : []),
          ...(data.userModel.config ? [`config/models/${model}.json`] : []),
          ...(data.userModel.serial ? [`config/models/${model}.serial.xml`] : []),
          ...(data.userModel.pwm ? [`config/models/${model}.pwm.xml`] : []),
        ];
        const entry: AircraftEntry = {
          id: model, name, directory: model, mainFile: model + '.xml', filePath: `aircraft/${model}/${model}.xml`,
          version: data.aircraft.version, release: data.aircraft.release, author: aircraft.author,
          type: aircraft.type || data.aircraft.type || 'unknown', size: new TextEncoder().encode(data.sourceXml).length,
          description: uiText("独立用户模型 · 保存在本机", "Independent user model saved locally"),
          subFiles, subFileCount: subFiles.length, snapshotKey: data.userModel.key,
        };
        try {
          saveUserModels(copy ? [...userModels, entry] : userModels.map(item => item.id === aircraft.id ? entry : item));
        } catch (err) {
          if (create) await deleteUserModelFiles(entry.snapshotKey!);
          throw err;
        }
        setSearch(''); setGroup('user'); setSelected(entry);
        if (action !== 'load') {
          justCopied.current = data;
          return;
        }
      }
      setLoadStage(uiText("读取附加配置并导入画布", "Read additional configuration and import canvass"));
      await waitForModelLoad(Promise.resolve().then(() => {
        if (!controller.signal.aborted) return onLoad(data, controller.signal);
      }), '读取附加配置并导入画布', controller.signal);
      if (controller.signal.aborted) return;
      // Loading a model into the editor also makes it the launch target.
      // Keeping these as separate actions left simStart() without a model
      // parameter even though the canvas already showed that aircraft.
      onSelectForSimulation?.(model);
      onClose();
    } catch (err: any) {
      const cancelled = controller.signal.aborted;
      controller.abort();
      if (!cancelled) {
        const msg = typeof err === 'string' ? err : (err?.message || err?.toString() || '未知错误');
        setModelLoadError(action === 'load' ? uiText("加载 {0} 失败：{1}", "Failed to load {0}: {1}", aircraft.name, msg) : msg);
      }
    } finally {
      if (loadController.current === controller) {
        loadController.current = null;
        setLoadingAircraft(false);
        setLoadStage('');
      }
    }
  };

  const typeCounts = {
    all: library.length,
    fixed_wing: library.filter(a => a.type === 'fixed_wing').length,
    multirotor: library.filter(a => a.type === 'multirotor').length,
    helicopter: library.filter(a => a.type === 'helicopter').length,
    rocket: library.filter(a => a.type === 'rocket').length,
    unknown: library.filter(a => a.type === 'unknown' || a.type === null).length,
  };

  return (
    <div className="wizard-overlay" onPointerDown={event => { if (event.target === event.currentTarget) closeLibrary(); }}>
      <div className="library-modal" onClick={e => e.stopPropagation()}>
        <div className="library-header">
          <h2>{uiText("📚 模型与脚本库", "Models and Scripts")}</h2>
          <span className="library-count">{library.length}{uiText(" 个模型 · ", " A model... ")}{fleetGroups.length}{uiText(" 个多机模型组 · ", " A multi-machine model group. ")}{scripts.length}{uiText(" 个脚本 · ", " A script. ")}{engineFiles.length}{uiText(" 个发动机 · ", " It's an engine. ")}{propellerFiles.length}{uiText(" 个螺旋桨", " A propeller.")}</span>
          <button className="wizard-close" onClick={closeLibrary}>✕</button>
        </div>

        {modelLoadError && <div className="library-load-error" role="alert">{modelLoadError}</div>}

        <div className="library-resource-tabs"><button className={tab === 'models' && group === 'nuttx' ? 'active' : ''} onClick={() => selectResource('models', 'nuttx')}>{uiText("🛩️ NuttX 模型库 ", "NuttX Model Library ")}<b>{library.length}</b></button><button className={tab === 'fleet' ? 'active' : ''} onClick={() => selectResource('fleet', 'user')}>{uiText("🛩️ 多机模型组 ", "Multi-Aircraft Model Groups ")}<b>{fleetGroups.length}</b></button><button className={tab === 'scripts' && group === 'nuttx' ? 'active' : ''} onClick={() => selectResource('scripts', 'nuttx')}>{uiText("📋 NuttX 脚本库 ", "NuttX Script Library ")}<b>{scripts.length}</b></button><button className={tab === 'engines' ? 'active' : ''} onClick={() => selectResource('engines', 'nuttx')}>{uiText("⚙️ 发动机/电机库 ", "Engine and Motor Library ")}<b>{engineFiles.length}</b></button><button className={tab === 'propellers' ? 'active' : ''} onClick={() => selectResource('propellers', 'nuttx')}>{uiText("🌀 螺旋桨库 ", "Propeller Library ")}<b>{propellerFiles.length}</b></button><button className={tab === 'models' && group === 'user' ? 'active' : ''} onClick={() => selectResource('models', 'user')}>{uiText("👤 用户模型 ", "User Models ")}<b>{userModels.length}</b></button><button className={tab === 'scripts' && group === 'user' ? 'active' : ''} onClick={() => selectResource('scripts', 'user')}>{uiText("👤 用户脚本 ", "User Scripts ")}<b>{userScripts.length}</b></button></div>
        <div className="library-toolbar">
          <input
            type="text"
            className="library-search"
            placeholder={tab === 'fleet' ? uiText("🔍 搜索模型组名称...", "Search model groups…") : tab === 'models' ? uiText("🔍 搜索模型名称...", "Search models…") : tab === 'scripts' ? uiText("🔍 搜索脚本名称...", "Search scripts…") : uiText("🔍 搜索文件名称...", "Search files…")}
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          {tab === 'models' && group === 'nuttx' && <div className="library-filters">
            {Object.entries(typeCounts).map(([type, count]) => (
              <button
                key={type}
                className={`library-filter-btn ${typeFilter === type ? 'active' : ''}`}
                onClick={() => setTypeFilter(type)}
              >
                {type === 'all' ? '📋' : TYPE_INFO[type]?.icon} {type === 'all' ? uiText("全部", "All") : TYPE_INFO[type]?.label} ({count})
              </button>
            ))}
          </div>}
          {tab === 'fleet' && <button className="library-fleet-create" onClick={createFleetGroup}>{uiText("＋ 保存当前编组为模型组", "+ Save the current grouping as a model group")}</button>}
        </div>

        <div className="library-body">
          <div className="library-list">
            {tab === 'fleet' ? (
              visibleFleetGroups.length ?
                visibleFleetGroups.map(item =>
                  <div key={item.id} className={`library-item ${activeFleetGroup?.id === item.id ? 'selected' : ''}`} onClick={() => setSelectedFleetGroup(item)}>
                    <span className="library-item-icon">🛩️</span><div className="library-item-info"><div className="library-item-name">{item.name}</div><div className="library-item-meta"><span>{fleetSlotIds(item.slots).filter(id => item.slots[id]).length}{uiText(" 架模型", " Frame Model")}</span><span>{uiText("· 本机保存", "• Preservation of the aircraft")}</span></div></div>
                  </div>) : <div className="library-loading">{search ? uiText("没有找到匹配的模型组", "No matching model group found") : uiText("暂无模型组，请先在多机仿真页配置槽位，再保存为模型组", "No model group for now, please save as model group in multi-mode page configuration slots")}</div>
            ) : loading && group !== 'user' ? (
              <div className="library-loading">{uiText("加载中...", "Loading...")}</div>
            ) : tab === 'models' && visibleModels.length === 0 ? (
              <div className="library-loading">
                {loadError && group !== 'user' ? uiText("NuttX 模型库加载失败：{0}", "NuttX model library load failed: {0}", loadError) : uiText("没有找到匹配的飞机", "No match for the plane.")}
              </div>
            ) : tab === 'models' ? (
              visibleModels.map(a => {
                const typeInfo = modelTypeInfo(a.type);
                const modelVersion = versionNumber(a.id);
                return (
                  <div
                    key={a.id}
                    className={`library-item ${selected?.id === a.id ? 'selected' : ''}`}
                    onClick={() => { if (!loadingAircraft) { setModelLoadError(''); setSelected(a); } }}
                  >
                    <span className="library-item-icon">{typeInfo.icon}</span>
                    <div className="library-item-info">
                      <div className="library-model-title">
                        <div className="library-item-name">{a.name}</div>
                        {modelVersion && <span className="library-version-badge" title={uiText("最新提交版本", "Latest submission version")}>{modelVersion}</span>}
                      </div>
                      <div className="library-item-meta">
                        <span style={{ color: typeInfo.color }}>{typeInfo.label}</span>
                        {a.author && <span>· {a.author}</span>}
                        {a.subFileCount > 0 && <span>· {a.subFileCount}{uiText(" 个子文件", " A file.")}</span>}
                      </div>
                    </div>
                    <span className="library-item-size">{group === 'user' ? uiText("用户", "User") : `${(a.size / 1024).toFixed(0)}K`}</span>
                  </div>
                );
              })
            ) : tab === 'scripts' ? visibleScripts
              .filter(script => !search || `${script.name} ${script.file} ${script.aircraft || ''}`.toLowerCase().includes(search.toLowerCase()))
              .map(script => {
                const modelVersion = versionNumber(script.aircraft);
                return <div key={script.path} className={`library-item ${selectedScript?.path === script.path ? 'selected' : ''}`}
                  onClick={() => void inspectScript(script)}>
                  <span className="library-item-icon">📋</span>
                  <div className="library-item-info">
                    <div className="library-item-name">{(script.name || script.file).replace(/\.xml$/i, '')}</div>
                    <div className="library-item-meta">
                      <span>{group === 'user' ? uiText("用户脚本", "User Script") : uiText("测试脚本", "Test script")}</span>
                      {script.aircraft && <span>{uiText("· 模型 ", "• Models ")}{script.aircraft}</span>}
                      {modelVersion && <span className="library-version-badge" title={uiText("关联模型最新提交版本", "Latest submission version of the association model")}>{modelVersion}</span>}
                    </div>
                  </div>
                  <span className="library-item-size">XML</span>
                </div>;
              }) : catalogLoading ? <div className="library-loading">{uiText("发动机/螺旋桨库加载中...", "Loading engines and propellers…")}</div> : visibleComponents.filter(file => !search || file.toLowerCase().includes(search.toLowerCase())).map(file => <div key={file} className="library-item"><span className="library-item-icon">{tab === 'engines' ? '⚙️' : '🌀'}</span><div className="library-item-info"><div className="library-item-name">{file.replace(/\.xml$/i, '')}</div><div className="library-item-meta"><span>{tab === 'engines' ? uiText("发动机 / 电机", "Engine / Motor") : uiText("螺旋桨", "Propeller")}</span><span>· ROMFS → SD</span></div></div><span className="library-item-size">XML</span></div>)}
          </div>

          {tab === 'fleet' && activeFleetGroup && <div className="library-detail">
            <div className="library-detail-header"><span className="library-detail-icon">🛩️</span><div><h3>{activeFleetGroup.name}</h3><span className="library-detail-id">{uiText("多机模型组 · 本机保存", "Multi-machine model group.")}</span></div></div>
            <p className="library-detail-desc">{uiText("载入后将替换当前槽位的模型绑定、初始状态和网络覆盖；请在多机仿真页面启动实例。组参数不修改单模型配置。", "Loads the model binding, initial state and network cover that replaces the current slot; start an instance on a multi-mode page. Group parameters do not change the single model configuration.")}</p>
            <div className="library-fleet-slots">{fleetSlotIds(activeFleetGroup.slots).map(id => <div key={id}><strong>{id}</strong><span>{activeFleetGroup.slots[id] || uiText("未配置", "Unconfigured")}{activeFleetGroup.initialOverrides[id] ? uiText(" · 初始状态覆盖", " • Initial state coverage") : ''}{activeFleetGroup.networkOverrides[id]?.usbPort != null ? ` · USB ttyACM${activeFleetGroup.networkOverrides[id].usbPort}` : activeFleetGroup.networkOverrides[id] ? uiText(" · 网口覆盖", " · UDP override") : ''}</span></div>)}</div>
            <button className="library-load-btn" onClick={() => { if (onLoadFleetGroup?.(activeFleetGroup) !== false) onClose(); }} disabled={!onLoadFleetGroup}>{uiText("📥 加载此模型组", "Load this model group")}</button>
            <div className="library-user-actions"><button onClick={() => updateFleetGroup(activeFleetGroup)}>{uiText("↻ 用当前编组更新", "Update with Current Group")}</button><button onClick={() => renameFleetGroup(activeFleetGroup)}>{uiText("✎ 重命名", "Rename")}</button><button className="library-delete-btn" onClick={() => deleteFleetGroup(activeFleetGroup)}>{uiText("删除", "Delete")}</button></div>
          </div>}
          {tab === 'models' && activeModel && (
            <div className="library-detail">
              <div className="library-detail-header">
                <span className="library-detail-icon">{modelTypeInfo(activeModel.type).icon}</span>
                <div>
                  <h3>{activeModel.name}</h3>
                  <span className="library-detail-id">{activeModel.id}</span>
                </div>
              </div>
              {activeModel.sourceId && <p>{uiText("旧版条目将在首次加载时读取原模型并创建独立副本。", "The first load will copy this legacy entry from its source.")}</p>}
              {activeModel.description && <p className="library-detail-desc">{activeModel.description}</p>}
              <div className="library-detail-grid">
                <div><span>{uiText("类型", "Type")}</span><strong>{modelTypeInfo(activeModel.type).label}</strong></div>
                {(group === 'nuttx' && activeModel.remote) || activeModelVersion
                  ? <div><span>{uiText("最新提交版本", "Latest submission version")}</span><strong>{activeModelVersion || versionStatus}</strong></div>
                  : <div><span>{uiText("XML 版本", "XML Version")}</span><strong>{activeModel.version || '—'}</strong></div>}
                <div><span>{uiText("阶段", "Phase")}</span><strong>{activeModel.release || '-'}</strong></div>
                <div><span>{uiText("作者", "Author")}</span><strong>{activeModel.author || '-'}</strong></div>
                <div><span>{uiText("主文件", "Main File")}</span><strong>{activeModel.mainFile}</strong></div>
                <div><span>{uiText("文件大小", "File Size")}</span><strong>{(activeModel.size / 1024).toFixed(1)} KB</strong></div>
              </div>
              {activeModel.subFiles.length > 0 && (
                <div className="library-detail-files">
                  <strong>{uiText("子文件 (", "Subfile (%1) ")}{activeModel.subFileCount}):</strong>
                  <div className="library-file-list">
                    {activeModel.subFiles.map(f => <span key={f} className="library-file-tag">{f}</span>)}
                  </div>
                </div>
              )}
              <button
                className="library-load-btn"
                onClick={() => handleLoad(activeModel)}
                disabled={loadingAircraft}
              >
                {loadingAircraft ? `⏳ ${loadStage}...` : uiText("📥 加载此模型", "Load this model")}
              </button>
              {loadingAircraft && <button className="library-select-sim-btn" onClick={() => loadController.current?.abort()}>{uiText("取消加载", "Unload")}</button>}
              {activeModelId && onOpenModelVersions && ((group === 'nuttx' && activeModel.remote) || activeModelVersion) &&
                <button className="library-select-sim-btn" disabled={loadingAircraft} onClick={() => onOpenModelVersions(activeModelId)}>{uiText("模型版本历史", "Model version history")}</button>}
              {group === 'nuttx' && <button className="library-select-sim-btn" disabled={loadingAircraft} onClick={() => handleLoad(activeModel, 'copy')}>{uiText("📄 复制到用户模型并重命名", "Copy to user model and rename")}</button>}
              {group === 'user' && <div className="library-user-actions"><button disabled={loadingAircraft} onClick={() => handleLoad(activeModel, 'rename')}>{uiText("✎ 重命名", "Rename")}</button><button className="library-delete-btn" disabled={loadingAircraft} onClick={() => deleteUserModel(activeModel)}>{uiText("删除", "Delete")}</button></div>}
              {onSelectForSimulation && (
                <button
                  className="library-select-sim-btn"
                  onClick={() => {
                    if (group === 'user') return void handleLoad(activeModel);
                    onSelectForSimulation(activeModel.id); onClose();
                  }}
                  disabled={loadingAircraft}
                  title={group === 'user' ? uiText("加载副本，首次运行前需保存到仿真机", "Load the copy and save it before first launch") : uiText("选择后回到工具栏，点击“开始”运行该 NuttX 模型", "Select and then go back to the toolbar and click Start to run the NuttX model")}
                >{uiText("▶ 选择为待运行模型", "Select as Run Target")}</button>
              )}
            </div>
          )}
          {tab === 'scripts' && activeScript && <div className="library-detail">
            <div className="library-detail-header">
              <span className="library-detail-icon">📋</span>
              <div>
                <h3>{(activeScript.name || activeScript.file).replace(/\.xml$/i, '')}</h3>
                <span className="library-detail-id">{activeScript.path}</span>
              </div>
            </div>
            {activeScript.error ? <p className="library-detail-desc">{uiText("读取失败：", "Can not open message ")}{activeScript.error}</p> : <>
              <div className="library-detail-grid">
                <div><span>{uiText("关联模型", "Association Model")}</span><strong>{activeScript.aircraft || uiText("读取中…", "Reading…")}</strong></div>
                {activeScript.aircraft && activeScript.aircraft !== '未声明' && <div>
                  <span>{uiText("关联模型最新提交版本", "Latest submission version of the association model")}</span><strong>{activeScriptModelVersion || versionStatus}</strong>
                </div>}
                <div><span>{uiText("初始化", "Initialize")}</span><strong>{activeScript.initialize || uiText("默认", "Default")}</strong></div>
                <div><span>{uiText("开始时间", "Start Time")}</span><strong>{activeScript.start || '—'}</strong></div>
                <div><span>{uiText("结束时间", "End Time")}</span><strong>{activeScript.end || '—'}</strong></div>
                <div><span>{uiText("仿真间隔", "Simulate interval")}</span><strong>{activeScript.dt || '—'}</strong></div>
                <div><span>{uiText("事件数量", "Number of events")}</span><strong>{activeScript.events ?? '—'}</strong></div>
              </div>
              {group === 'nuttx' && <button className="library-select-sim-btn" onClick={() => copyScript(activeScript)}>{uiText("📄 复制到用户脚本并重命名", "Copy to user script and rename")}</button>}
              <button className="library-load-btn" disabled={!activeScript.aircraft || activeScript.aircraft === '未声明'}
                onClick={() => { onSelectScriptForSimulation?.(activeScript.sourcePath || activeScript.path); onClose(); }}>{uiText("✎ 打开脚本编辑器", "Open Script Editor")}</button>
            </>}
            {group === 'user' && <div className="library-user-actions">
              <button onClick={() => renameUserScript(activeScript)}>{uiText("✎ 重命名", "Rename")}</button>
              <button className="library-delete-btn" onClick={() => deleteUserScript(activeScript)}>{uiText("删除", "Delete")}</button>
            </div>}
          </div>}
        </div>
      </div>
    </div>
  );
}
