import { installToolboxConnection } from '../flight-test/toolboxConnection';
import { getLanguage, uiText, useLanguage } from '../i18n';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type PointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Px4Connection } from '../px4/connection';
import { metadataLabel, parseMetadata, type MetadataCatalog } from '../px4/metadata';
import { downloadLog, downloadSimulatorLogBackup, downloadUsbLog, loadVehicleMetadata, readLogs, readParameters, readSimulatorLogBackups, readUsbLogs, writeParameter, type LogDownloadPhase, type LogEntry, type Parameter, type SimulatorLogBackup, type UlogSummary, type UsbLogList } from '../px4/services';
import { Px4Shell, type TerminalChannel } from '../px4/shell';
import { isMicoAirApplication, rebootFirmwareTarget, type FirmwareUsbTarget } from '../px4/firmwareBootloader';
import { executeFlightControl, type ControlProgress, type FlightControlAction } from '../px4/flightControl';
import { updateFlightControllerIp } from '../px4/flightControllerIp';
import { Px4Messages as Px4MessageBuffer } from '../px4/messages';
import { rebootFlightController, switchSimulationMode } from '../px4/simulation';
import { simulatorPx4AttachError, simulatorPx4Sources } from '../px4/simulatorSource';
import { useSignalMonitorStore } from '../store/signalMonitorStore';
import { FLEET_INSTANCE_IDS } from '../utils/fleetModelGroups';
import NshTerminal from './NshTerminal';
import Px4RouterSettings from './Px4RouterSettings';
import Px4ParameterEditor from './Px4ParameterEditor';
import Px4ModelParameterManagement from './Px4ModelParameterManagement';
import Px4FlightTest from './Px4FlightTest';
import Px4FlightControl from './Px4FlightControl';
import Px4ModelIdentification from './Px4ModelIdentification';
import Px4Messages from './Px4Messages';
import Px4Sitl from './Px4Sitl';
import Px4Firmware from './Px4Firmware';
import { sessionIsActive, useFlightTestStore } from '../flight-test/session';
import { startAllocatorAb } from '../flight-test/allocatorAb';
import { registerLogOwner, validateLogRequest } from '../flight-test/mcpLogs';
import { registerNshOwner, validateNshRequest } from '../flight-test/mcpNsh';
import { usePx4Router } from '../px4/router';
import { createPx4VoiceParameterHandler, registerPx4VoiceParameterOwner } from '../px4/voiceParameters';
import './Px4Toolbox.css';

type ToolboxBounds = { left: number; top: number; width: number; height: number };
type ToolboxGesture = {
  mode: 'move' | 'resize';
  pointerId: number;
  x: number;
  y: number;
  scale: number;
  bounds: ToolboxBounds;
};

type LibraryItem = { path: string; name: string; size: number; source: 'downloaded' | 'local'; stamp?: string };
type LogDownloadPath = 'simulator' | 'ethernet' | 'usb' | 'forwarded' | 'waiting';
type LogDownloadProgress = {
  id: number; received: number; total: number; index: number; count: number;
  phase: LogDownloadPhase; startedAt: number; cachedOnSimulator: boolean; completed: boolean;
};
const logStamp = (log: LogEntry, key: string) => [key, log.id, log.time, log.size].join(':');
const matchedBackup = (backups: SimulatorLogBackup[], log: LogEntry, uid?: string) =>
  backups.find(item => item.hardwareUid === uid && item.id === log.id && item.time === log.time && item.size === log.size);
const EMPTY_CHANNEL: TerminalChannel = { write: async () => { throw Error(uiText("请先连接飞控", "Connect a flight controller first.")); }, subscribe: () => () => {} };
function stored<T>(key: string, fallback: T): T { try { const value = JSON.parse(localStorage.getItem(key) || 'null'); return value ?? fallback; } catch { return fallback; } }
function save(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* A full preferences store does not stop device operations. */ } }
const bytes = (n: number) => n < 1024 ? n + ' B' : n < 1048576 ? (n/1024).toFixed(1)+' KiB' : (n/1048576).toFixed(1)+' MiB';
const logTime = (n: number) => n ? new Date(n*1000).toLocaleString(uiText('zh-CN', 'en-US'), { hour12: false }) : uiText("时间未知", "Unknown Time");
const valueText = (p: Parameter) => p.type === 9 ? String(Number(p.value.toPrecision(7))) : String(p.value);
const typeText: Record<number,string> = { 1:'UINT8',2:'INT8',3:'UINT16',4:'INT16',5:'UINT32',6:'INT32',9:'FLOAT' };
function flightControlTarget(link: Px4Connection | null, source: string): string {
  if (!link?.alive || !link.target.system || link.transport.sessionId === null) return '';
  return JSON.stringify([source, link.transport.sessionId, link.target.system, link.target.component,
    link.uid, link.bootGeneration, link.heartbeatGeneration]);
}

export default function Px4Toolbox({ onClose, visible = true, onShowScene, onOpenVoice, nativeWindow = false, windowControls, onWindowDrag, onWindowMaximize, defaultInstance, autoAttach = true, instanceIds = ['01'] }: { onClose: () => void; visible?: boolean; onShowScene?: () => void; onOpenVoice?: () => void; nativeWindow?: boolean; windowControls?:ReactNode; onWindowDrag?:(event:PointerEvent<HTMLElement>)=>void; onWindowMaximize?:()=>void; defaultInstance?: string; autoAttach?: boolean; instanceIds?: string[] }) {
  const panelRef = useRef<HTMLElement>(null);
  const connectionRef = useRef<HTMLDivElement>(null);
  const connectionTrigger = useRef<HTMLButtonElement>(null);
  const gesture = useRef<ToolboxGesture | null>(null);
  const [bounds, setBounds] = useState<ToolboxBounds | null>(null);

  const beginGesture = (event: PointerEvent<HTMLElement>, mode: ToolboxGesture['mode']) => {
    if (event.button !== 0 || gesture.current) return;
    if (mode === 'move' && (event.target as Element).closest('button,input,select,textarea,a')) return;
    const panel = panelRef.current;
    const viewport = panel?.parentElement;
    if (!panel || !viewport?.clientWidth) return;

    const rect = panel.getBoundingClientRect();
    const area = viewport.getBoundingClientRect();
    const scale = area.width / viewport.clientWidth;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = {
      mode, scale, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      bounds: { left: (rect.left - area.left) / scale, top: (rect.top - area.top) / scale,
        width: rect.width / scale, height: rect.height / scale },
    };
  };

  const updateGesture = (event: PointerEvent<HTMLElement>) => {
    const start = gesture.current;
    const viewport = panelRef.current?.parentElement;
    if (!start || start.pointerId !== event.pointerId || !viewport) return;
    const dx = (event.clientX - start.x) / start.scale;
    const dy = (event.clientY - start.y) / start.scale;
    const { left, top, width, height } = start.bounds;
    setBounds(start.mode === 'move'
      ? { left: left + dx, top: top + dy, width, height }
      : { left, top, width: Math.min(width + dx, viewport.clientWidth - left),
        height: Math.min(height + dy, viewport.clientHeight - top) });
  };

  const endGesture = (event: PointerEvent<HTMLElement>) => {
    if (gesture.current?.pointerId === event.pointerId) gesture.current = null;
  };

  const [selectedInstance, setSelectedInstance] = useState(() => {
    const current = defaultInstance ?? useSignalMonitorStore.getState().instance;
    return FLEET_INSTANCE_IDS.includes(current) ? current : '01';
  });
  const [transportEnabled, setTransportEnabled] = useState(autoAttach);
  const connectionChanging = useRef(false);
  const attachedInstance = useRef<string>();
  useLayoutEffect(() => {
    useFlightTestStore.setState({ toolboxTransportEnabled: transportEnabled });
    return () => useFlightTestStore.setState({ toolboxTransportEnabled: false });
  }, [transportEnabled]);
  const sourceSwitching = useFlightTestStore(s=>s.rcSourceSwitching);
  const testRunning = useFlightTestStore(sessionIsActive), runInstance = useFlightTestStore(s => s.runInstance);
  const testingRequest = useFlightTestStore(s => s.toolboxTestingRequest);
  const instance = (testRunning||sourceSwitching) && runInstance !== null ? String(runInstance).padStart(2, '0') : selectedInstance;
  const router = usePx4Router();
  useLanguage();
  const routeConfig = router.snapshot?.state==='running' ? router.snapshot.active_config : router.snapshot?.config;
  const [source] = simulatorPx4Sources([], routeConfig, router.snapshot?.state !== 'stopped', instance, router.snapshot?.fleet_ports);
  const instanceChoices = [...new Set([...instanceIds, instance])].sort();
  const routerReady=!!router.snapshot||!!router.error;
  const nextSourceIdentity = JSON.stringify([transportEnabled, routerReady, router.snapshot?.simulator, instance,
    source.key, source.id, source.port, source.enabled, source.bidirectional, source.fingerprint]);
  const sourceLease = useRef(nextSourceIdentity);
  // Selecting another aircraft only changes the view during a run. Rebuilding
  // this transport would close the native runner's pinned session.
  if (!testRunning&&!sourceSwitching) sourceLease.current = nextSourceIdentity;
  const sourceIdentity = sourceLease.current;
  const [sourceProblem, setSourceProblem] = useState<() => string>();
  const [tab, setTab] = useState<'parameters'|'logs'|'messages'|'nsh'|'control'|'forwarding'|'testing'|'identification'|'sitl'|'firmware'>('parameters');
  const [parameterView, setParameterView] = useState<'live' | 'management'>('live');
  const managingParameters = tab === 'parameters' && parameterView === 'management';
  const [firmwareOpened, setFirmwareOpened] = useState(false), [firmwareBusy, setFirmwareBusy] = useState(false);
  const firmwareBusyRef = useRef(false);
  const firmwareBusyChanged = useCallback((value:boolean) => { firmwareBusyRef.current=value; setFirmwareBusy(value); }, []);
  const [sitlOpened, setSitlOpened] = useState(false);
  const [px4Messages] = useState(() => new Px4MessageBuffer());
  const [testFocus, setTestFocus] = useState(false), [connectionOpen, setConnectionOpen] = useState(false);
  useEffect(() => { if (!visible) setConnectionOpen(false); }, [visible]);
  useEffect(() => {
    if (!connectionOpen || !visible) return;
    const closeOutside = (event: globalThis.PointerEvent) => {
      if (!connectionRef.current?.contains(event.target as Node)) setConnectionOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside, true);
    return () => document.removeEventListener('pointerdown', closeOutside, true);
  }, [connectionOpen, visible]);
  useEffect(() => { if (testingRequest) setTab('testing'); }, [testingRequest]);
  const [error, setError] = useState(''), [message, setMessage] = useState('');
  const [, refresh] = useState(0);
  const mounted = useRef(true), linkRef = useRef<Px4Connection | null>(null), shellRef = useRef<Px4Shell | null>(null);
  const retiringConnection = useRef(Promise.resolve());
  const metadataAbort = useRef<AbortController>(), operation = useRef<AbortController>();
  const beforeTestRun = useCallback(async () => {
    if (firmwareBusyRef.current) throw Error(uiText("PX4 固件升级进行中", "PX4 Solidware Upgrading under way"));
    if (operation.current && !operation.current.signal.aborted) throw Error(uiText("其他飞控操作进行中", "Other flying operations are in progress"));
    metadataAbort.current?.abort(); await shellRef.current?.close();
  }, []);
  const beforeFirmwareOperation = useCallback(async () => {
    const current=useFlightTestStore.getState();
    if(sessionIsActive(current)||current.rcSourceSwitching||(operation.current&&!operation.current.signal.aborted))throw Error(uiText("其他飞控操作进行中，请等待完成", "Other flight operations in progress, please wait for completion."));
    firmwareBusyChanged(true); metadataAbort.current?.abort(); await shellRef.current?.close();
  }, [firmwareBusyChanged]);
  const rebootOperation = useRef(false);
  const softwareFirmwareReboot = async (target: FirmwareUsbTarget) => {
    const connection = linkRef.current, terminal = shellRef.current;
    if (!source.bidirectional || !connection || !terminal) throw Error(uiText("请先连接双向 PX4 工具箱", "Please connect to the PX4 toolbox in both directions first."));
    const abort = new AbortController();
    operation.current = abort;
    rebootOperation.current = true;
    try {
      return await rebootFirmwareTarget(target, connection, terminal, abort.signal);
    } finally {
      rebootOperation.current = false;
      if (operation.current === abort) operation.current = undefined;
    }
  };
  const [controllerProgress, setControllerProgress] = useState('');
  const [operationBusy, setBusy] = useState(''), [metadataBusy, setMetadataBusy] = useState(false), [metadataError, setMetadataError] = useState('');
  const busy=firmwareBusy?'firmware':testRunning?'flight-test':sourceSwitching?'rc-source':operationBusy;
  const [catalog, setCatalog] = useState<MetadataCatalog>(), bundled = useRef<MetadataCatalog>();
  const [parameters, setParameters] = useState<Parameter[]>([]), [expected, setExpected] = useState<number | null>(null), [parameterComplete, setParameterComplete] = useState(false);
  const [mode, setMode] = useState<'metadata'|'prefix'|'custom'>('metadata'), [group, setGroup] = useState('all'), [search, setSearch] = useState(''), [filter, setFilter] = useState('all'), [page, setPage] = useState(0), [selectedParam, setSelectedParam] = useState('');
  const [favorites, setFavorites] = useState<string[]>(() => { const saved = stored<unknown>('px4-parameter-favorites', []); return Array.isArray(saved) ? saved.filter(x => typeof x === 'string') : []; });
  const [custom, setCustom] = useState<Record<string,string[]>>(() => {
    const saved = stored<Record<string,unknown>>('px4-parameter-groups', {}); return saved && typeof saved === 'object' && !Array.isArray(saved) ? Object.fromEntries(Object.entries(saved).filter(([k,v]) => k !== '__proto__' && Array.isArray(v)).map(([k,v]) => [k, (v as unknown[]).filter((s): s is string => typeof s === 'string')])) : {};
  });
  const [newGroup, setNewGroup] = useState(''), [addingGroup, setAddingGroup] = useState(false), [assignGroup, setAssignGroup] = useState('');
  const [logs, setLogs] = useState<LogEntry[]>([]), [logExpected, setLogExpected] = useState<number | null>(null), [logSource, setLogSource] = useState('onboard'), [logSearch, setLogSearch] = useState(''), [selectedLogs, setSelectedLogs] = useState<number[]>([]), [selectedLog, setSelectedLog] = useState('');
  const [simulatorBackups, setSimulatorBackups] = useState<{ simulator: string; entries: SimulatorLogBackup[] }>();
  const [library, setLibrary] = useState<LibraryItem[]>(() => { const value = stored<unknown>('px4-log-library-v1', []); return Array.isArray(value) ? value.filter(l => l && typeof l.path === 'string' && typeof l.name === 'string' && typeof l.size === 'number' && ['downloaded','local'].includes(l.source)).slice(0,64) : []; });
  const [summary, setSummary] = useState<UlogSummary>(), [detailTab, setDetailTab] = useState('overview'), [summaryBusy, setSummaryBusy] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<LogDownloadProgress>();
  const [activeLogPath, setActiveLogPath] = useState<LogDownloadPath>('waiting');
  const [preferLogRelay, setPreferLogRelay] = useState(true);
  const mcpDownload=useRef<{id:number;abort:AbortController;done:Promise<void>}>();
  const summaryGeneration = useRef(0);
  const link = linkRef.current, shell = shellRef.current, alive = link?.alive || false;
  const snapshot = router.snapshot;
  // Legacy USB and staging gateways follow the board-wide router source.
  // Scoped sessions must list and download onboard logs through their own link.
  const ethernetLogReady = !source.scoped && source.enabled && snapshot?.state === 'running' && snapshot.source === 'udp'
    && snapshot.simulator === link?.expectedHost && alive && source.bidirectional;
  const usbLogHost = !source.scoped && source.enabled && !ethernetLogReady && snapshot?.state === 'running' && snapshot.log_usb ? snapshot.simulator : undefined;
  const logPath: LogDownloadPath = usbLogHost ? 'usb' : ethernetLogReady ? 'ethernet'
    : alive && source.bidirectional && (source.scoped || snapshot?.source !== 'none')
      ? (!source.scoped && snapshot?.source === 'usb' && snapshot.simulator === link?.expectedHost ? 'usb' : 'forwarded')
      : 'waiting';
  const backupHost = !source.scoped && instance === '01' && snapshot?.log_cache ? snapshot.simulator : undefined;
  const logRelayHost = !source.scoped && source.enabled && snapshot?.state === 'running' && snapshot.log_cache
    && snapshot.simulator === link?.expectedHost ? snapshot.simulator : undefined;
  const logDownloadHost = preferLogRelay ? logRelayHost : undefined;
  const [usbLogTarget, setUsbLogTarget] = useState<{ simulator: string; target: Omit<UsbLogList, 'logs'> }>();
  const logRoute = { usbHost: usbLogHost, usbTarget: usbLogTarget, relayHost: logDownloadHost, backupHost, bidirectional: source.bidirectional, path: logPath };
  const currentLogRoute = useRef(logRoute);
  currentLogRoute.current = logRoute;
  const independentLogOperation = useRef<AbortController>();
  const backups = simulatorBackups?.simulator === backupHost ? simulatorBackups?.entries ?? [] : [];
  const backupsByStamp = useMemo(() => new Map(simulatorBackups?.simulator === backupHost
    ? simulatorBackups?.entries.map(log => [logStamp(log, log.hardwareUid), log]) : []), [simulatorBackups, backupHost]);
  const onboardUid = usbLogHost ? usbLogTarget?.target.hardwareUid : link?.uid;
  const backupFor = (log: LogEntry) => backupHost && backupHost === (usbLogHost ?? link?.expectedHost)
    ? backupsByStamp.get(logStamp(log, onboardUid ?? '')) : undefined;
  const nextOnboardLog = selectedLogs.length ? logs.find(log => selectedLogs.includes(log.id))
    : logs.find(log => selectedLog === 'remote:' + log.id);
  const shownLogPath = operationBusy === 'download' ? activeLogPath
    : tab === 'logs' && (logSource === 'simulator' && backupHost || logSource === 'onboard' && nextOnboardLog && backupFor(nextOnboardLog))
      ? 'simulator' : logPath;
  const relayNeedsIdentity = !usbLogHost && !!logDownloadHost && (link?.armed !== false || !link?.uid || link.uid === '0');
  const logListReady = usbLogHost ? usbLogTarget?.simulator === usbLogHost : alive && source.bidirectional;
  useEffect(() => {
    setLogs([]); setLogExpected(null); setSelectedLogs([]); setSelectedLog(''); setUsbLogTarget(undefined);
  }, [usbLogHost]);
  useEffect(() => {
    if (!backupHost && logSource === 'simulator') setLogSource('onboard');
  }, [backupHost, logSource]);
  const simulationStateKnown = alive && typeof link?.hilEnabled === 'boolean' && typeof link?.armed === 'boolean';
  const controllerRestarting = busy === 'simulation' || busy === 'reboot';
  const rebootUnavailable = controllerRestarting ? controllerProgress || uiText("正在重启飞控…", "Restarting flight controller…")
    : !source.enabled ? uiText("转发服务未启动，请在“转发设置”中启动服务", "Start the router in Forwarding Settings.")
    : !alive ? uiText("等待飞控心跳，请检查飞控连接与转发服务", "Waiting for a flight controller heartbeat. Check the connection and router.")
    : !source.bidirectional ? uiText("当前转发链路为单向，无法发送飞控指令", "The one-way router link cannot send commands to PX4.")
    : busy ? uiText("其他飞控操作进行中，请等待完成或取消后操作", "Complete or cancel the current flight controller operation first.")
    : '';
  const controllerUnavailable = rebootUnavailable || (typeof link?.armed !== 'boolean' ? uiText("正在读取飞控解锁状态…", "Reading arming state…")
    : link?.armed ? uiText("飞控已解锁，请先上锁后操作", "Disarm the flight controller before continuing.")
    : '');
  const simulationUnavailable = controllerUnavailable || (!simulationStateKnown ? uiText("正在读取飞控模式和解锁状态…", "Reading the flight mode and arming state…") : '');
  const simulationButtonLabel = busy === 'simulation' ? uiText("正在切换…", "Switching…") : !simulationStateKnown ? uiText("等待飞控状态", "Waiting for flight controller status") : link?.hilEnabled ? uiText("退出仿真", "Exit Simulation") : uiText("进入仿真", "Enter Simulation");
  useEffect(() => {
    mounted.current = true; const abort = new AbortController();
    void fetch('/px4/PX4ParameterFactMetaData.json', { signal: abort.signal }).then(r => { if (!r.ok) throw Error(uiText("内置参数库读取失败", "Inline parameter library reading failed")); return r.text(); }).then(text => {
      const fallback = parseMetadata(text, { kind:'bundled', label:'QGC / PX4ParameterFactMetaData.json', matched:false }); bundled.current = fallback;
      if (mounted.current) setCatalog(current => current || fallback);
    }).catch(e => { if (!abort.signal.aborted && mounted.current) setMetadataError(String(e)); });
    return () => { mounted.current = false; abort.abort(); operation.current?.abort(); metadataAbort.current?.abort();  };
  }, []);
  useEffect(() => { save('px4-parameter-favorites', favorites); }, [favorites]);
  useEffect(() => { save('px4-parameter-groups', custom); }, [custom]);
  useEffect(() => { save('px4-log-library-v1', library); }, [library]);
  useEffect(() => { setPage(0); }, [group, mode, filter, search]);

  const loadMetadata = async (connection: Px4Connection) => {
    metadataAbort.current?.abort(); const abort = new AbortController(); metadataAbort.current = abort; setMetadataBusy(true); setMetadataError('');
    try { const metadata = await loadVehicleMetadata(connection, abort.signal); if (mounted.current && linkRef.current === connection && !abort.signal.aborted) setCatalog(metadata); }
    catch (e) { if (mounted.current && !abort.signal.aborted && linkRef.current === connection) setMetadataError(uiText("飞控元数据未取得，使用参考库：{0}", "Flight control metadata not obtained, using reference library: {0}", String(e))); }
    finally { if (mounted.current && metadataAbort.current === abort) setMetadataBusy(false); }
  };
  useLayoutEffect(() => {
    let disposed = false, opening = false, owned: Px4Connection | null = null, terminal: Px4Shell | null = null, unsubscribeMessages: (() => void) | undefined;
    const previousConnection = retiringConnection.current;
    setSourceProblem(undefined);
    px4Messages.clear();
    if (operation.current !== independentLogOperation.current) operation.current?.abort();
    metadataAbort.current?.abort(); setParameters([]); setSelectedParam(''); setExpected(null); setParameterComplete(false); setCatalog(bundled.current);
    if (!currentLogRoute.current.usbHost) { setLogs([]); setLogExpected(null); setSelectedLogs([]); setSelectedLog(''); setSummary(undefined); ++summaryGeneration.current; setSummaryBusy(false); }
    const attach = async () => {
      if (disposed || opening || !routerReady || !transportEnabled) return;
      // Fast Refresh can preserve a connection created before heartbeat state was added.
      // Recreate incompatible instances instead of leaving the mode action disabled forever.
      const compatible = owned instanceof Px4Connection && (!owned.lastHeartbeat || typeof owned.heartbeatMode === 'number');
      if (owned?.connected && compatible && (!owned.lastHeartbeat || Date.now()-owned.lastHeartbeat<5000)) return;
      if (!source.bidirectional) { setSourceProblem(() => () => uiText('当前仿真机固件不支持按实例转发', 'The simulator firmware does not support instance-specific forwarding.')); return; }
      if (!source.enabled) { setSourceProblem(() => () => uiText("仿真机 MAVLink 转发已关闭", "Simulator MAVLink forwarding is off.")); return; }
      if (!Number.isInteger(source.port) || source.port<1 || source.port>65535) { setSourceProblem(() => () => uiText("MAVLink 转发端口无效", "Invalid MAVLink forwarding port.")); return; }
      opening = true;
      try {
        await previousConnection;
        if (disposed) return;
        unsubscribeMessages?.(); px4Messages.resetAssembly();
        await terminal?.close(false).catch(() => {});
        await owned?.close();
        if (owned) {
          if (!rebootOperation.current && operation.current !== independentLogOperation.current) operation.current?.abort();
          metadataAbort.current?.abort(); setParameters([]); setSelectedParam(''); setExpected(null); setParameterComplete(false); setCatalog(bundled.current);
          if (!currentLogRoute.current.usbHost) { setLogs([]); setLogExpected(null); setSelectedLogs([]); }
        }
        const host = router.snapshot?.simulator ?? await invoke<string|null>('simulator_network_target_get').catch(()=>null);
        if (disposed) return;
        const connection = new Px4Connection({system:0,component:0},host||undefined), nextShell = new Px4Shell(connection); let initialized = false;
        attachedInstance.current = instance;
        owned = connection; terminal = nextShell; linkRef.current = connection; shellRef.current = nextShell;
        unsubscribeMessages = connection.subscribe(frame => px4Messages.receive(frame));
        connection.onChange = () => {
          if (disposed || !mounted.current) return; refresh(v=>v+1);
          if (connection.lastHeartbeat && !initialized) {
            initialized = true;
            if (source.bidirectional&&!firmwareBusyRef.current) { void connection.requestMessage(148).catch(e=>{if(!disposed)setError(String(e));}); void loadMetadata(connection); }
          }
        };
        connection.onError = nextShell.onError = e=>{if(!disposed&&mounted.current&&!rebootOperation.current)setError(e);};
        nextShell.onChange = ()=>{if(!disposed&&mounted.current)refresh(v=>v+1);};
        await connection.open({network:{mode:'udp',host:'',port:source.port,localHost:'0.0.0.0',localPort:source.port}});
        if (disposed) {await connection.close();return;}
        setSourceProblem(undefined); refresh(v=>v+1);
      } catch(e) { if(!disposed&&mounted.current)setSourceProblem(() => () => simulatorPx4AttachError(source.port, e)); }
      finally { opening=false; }
    };
    let attaching: Promise<void> | undefined;
    const poll = () => { if (!attaching) attaching = attach().finally(() => { attaching = undefined; }); };
    poll(); const timer = setInterval(poll, 2500);
    return () => {
      disposed = true;
      clearInterval(timer);
      unsubscribeMessages?.();
      px4Messages.resetAssembly();
      if (operation.current !== independentLogOperation.current) operation.current?.abort();
      metadataAbort.current?.abort();
      if (linkRef.current === owned) { linkRef.current = null; shellRef.current = null; attachedInstance.current = undefined; }
      const pending = attaching;
      retiringConnection.current = previousConnection.then(async () => {
        await pending;
        await terminal?.close(true, false).catch(() => {});
        await owned?.close().catch(() => {});
      });
    };
  }, [sourceIdentity, Px4Connection, Px4Shell, px4Messages]);
  const changeToolboxConnection = async (request: import('../flight-test/toolboxConnection').ToolboxConnectionCommand) => {
    const state = useFlightTestStore.getState();
    const current = linkRef.current;
    const sameInstance = attachedInstance.current === request.instanceId;
    const sameHost = current?.expectedHost === request.simulator;
    if (connectionChanging.current || router.busy || firmwareBusyRef.current || sessionIsActive(state) ||
        state.rcSourceSwitching || (operation.current && !operation.current.signal.aborted)) {
      throw Error('PX4_BUSY: 工具箱正执行另一项操作');
    }
    if (request.action === 'reboot-px4') {
      if (!sameInstance || !sameHost || !current?.alive || !current.hilEnabled || current.armed !== false ||
          current.transport.sessionId !== request.sessionId || !request.hardwareUid || current.uid !== request.hardwareUid) {
        throw Error('PX4_SESSION_CHANGED: 重启前无法确认原飞控');
      }
      rebootOperation.current = true;
      try {
        return await runExclusive('reboot', async signal => {
          await rebootFlightController({
            getLink: () => linkRef.current, signal, allowArmed: false, requireBootReset: true,
            progress: setControllerProgress,
          });
          return { instanceId: request.instanceId, simulator: request.simulator,
            sessionId: linkRef.current?.transport.sessionId ?? null, connected: !!linkRef.current?.alive };
        });
      } finally {
        rebootOperation.current = false;
        setControllerProgress('');
      }
    }
    const connect = request.action === 'connect-px4';
    if (!connect && (!sameInstance || !sameHost || current?.transport.sessionId !== request.sessionId)) {
      throw Error('PX4_SESSION_CHANGED: 工具箱目标已变化');
    }
    if (current?.lastHeartbeat && current.armed !== false && (!connect || !sameInstance || !sameHost)) {
      throw Error('PX4_ARMED: 当前飞控未确认上锁');
    }
    connectionChanging.current = true;
    try {
      if (connect) {
        const route = await invoke<import('../px4/router').RouterSnapshot>('px4_router_read');
        if (route.simulator !== request.simulator) throw Error('SIMULATOR_CHANGED: 转发服务目标已变化');
        if (route.state === 'stopped') {
          if (!request.startRouter) throw Error('ROUTER_STOPPED: 可使用 startRouter=true 启动已配置的转发服务');
          await router.control('start', request.simulator);
        }
        setSelectedInstance(request.instanceId);
        setTransportEnabled(true);
      } else {
        setTransportEnabled(false);
      }
      const deadline = performance.now() + (request.timeoutMs ?? 10_000);
      do {
        await new Promise(resolve => setTimeout(resolve, 100));
        const link = linkRef.current;
        const sessionId = link?.transport.sessionId;
        if (connect && link?.alive && sessionId && attachedInstance.current === request.instanceId &&
            link.expectedHost === request.simulator) {
          return { instanceId: request.instanceId, simulator: request.simulator, sessionId, connected: true };
        }
        if (!connect && !link) {
          await retiringConnection.current;
          return { instanceId: request.instanceId, simulator: request.simulator, sessionId: null, connected: false };
        }
      } while (mounted.current && performance.now() < deadline);
      throw Error('PX4_TIMEOUT: 工具箱连接状态未确认，请查询实例状态和转发配置');
    } finally {
      connectionChanging.current = false;
    }
  };
  const linkOperation = useRef(changeToolboxConnection);
  linkOperation.current = changeToolboxConnection;
  useLayoutEffect(() => installToolboxConnection(request => linkOperation.current(request)), []);
  useEffect(()=>{
    if(visible&&tab==='nsh'&&alive&&source.bidirectional&&shell&&!shell.active&&!busy)void shell.open().catch(e=>{if(mounted.current)setError(String(e));});
  },[visible,tab,alive,shell,source.bidirectional,busy]);
  const runExclusive = useCallback(async <T,>(kind: string, task: (signal: AbortSignal) => Promise<T>, independentLogs = false) => {
    const state = useFlightTestStore.getState();
    if (firmwareBusyRef.current || sessionIsActive(state) || state.rcSourceSwitching || (operation.current && !operation.current.signal.aborted))
      throw Error(uiText("其他飞控操作进行中，请等待完成", "Other flight operations in progress, please wait for completion."));
    const abort = new AbortController(); operation.current = abort; setBusy(kind); setError(''); setMessage('');
    if (kind === 'download') setDownloadProgress(undefined);
    if (independentLogs) independentLogOperation.current = abort;
    try { return await task(abort.signal); } catch (e) {
      if (mounted.current) { if (abort.signal.aborted) setMessage(uiText("操作已取消", "Operation cancelled")); else setError(String(e)); }
      throw e;
    }
    finally {
      if (independentLogOperation.current === abort) independentLogOperation.current = undefined;
      if (operation.current === abort) {
        operation.current = undefined;
        if (mounted.current) {
          setBusy('');
          if (kind === 'download') setDownloadProgress(progress => progress?.completed ? progress : undefined);
        }
      }
    }
  }, []);
  const run = async (kind: string, task: (signal: AbortSignal) => Promise<void>, independentLogs = false) => {
    await runExclusive(kind, task, independentLogs).catch(() => {});
  };
  const runFlightControl = (target: string, action: FlightControlAction, progress: ControlProgress) => {
    const connection = linkRef.current, terminal = shellRef.current;
    const targetError = () => Error(uiText('请确认目标飞控未变化、心跳有效且飞控已上锁。', 'Check the target, heartbeat, and disarmed state before running the command.'));
    if (!connection || !terminal) return Promise.reject(targetError());
    const assertTarget = () => {
      if (!target || linkRef.current !== connection || shellRef.current !== terminal
        || !source.enabled || !source.bidirectional || flightControlTarget(connection, sourceLease.current) !== target
        || Date.now() - connection.lastHeartbeat > 2500 || connection.armed !== false) {
        throw targetError();
      }
    };
    return runExclusive('flight-control', async signal => {
      assertTarget();
      metadataAbort.current?.abort();
      if (action.kind === 'ipv4') {
        rebootOperation.current = true;
        try {
          return await updateFlightControllerIp(action.address, action.stagingId, {
            link: connection, shell: terminal, signal, assertTarget, commandProgress: progress,
            getLink: () => linkRef.current, getShell: () => shellRef.current,
            progress: value => { if (mounted.current && !signal.aborted) setControllerProgress(value); },
          });
        } finally {
          rebootOperation.current = false;
          if (mounted.current) setControllerProgress('');
        }
      }
      return executeFlightControl(action, async command => {
        assertTarget();
        const result = await terminal.runCommand(command, 10000, signal, assertTarget);
        assertTarget();
        return result;
      }, progress, signal);
    });
  };
  const currentVoiceContext = { instance, sourceIdentity, source: source.name, bidirectional: source.bidirectional, catalog,
    selectedParameter: parameters.some(parameter => parameter.name === selectedParam) ? selectedParam : '' };
  const voiceContext = useRef(currentVoiceContext);
  voiceContext.current = currentVoiceContext;
  useEffect(() => registerPx4VoiceParameterOwner(createPx4VoiceParameterHandler(() => {
    const state = useFlightTestStore.getState();
    return { ...voiceContext.current, link: linkRef.current,
      blocked: firmwareBusyRef.current || sessionIsActive(state) || state.rcSourceSwitching };
  }, runExclusive, (connection, parameter) => {
    if (!mounted.current || linkRef.current !== connection) return;
    setParameters(values => values.some(item => item.name === parameter.name)
      ? values.map(item => item.name === parameter.name ? parameter : item)
      : [...values, parameter]);
  })), [runExclusive]);
  useEffect(()=>registerNshOwner(async request=>{
    if(firmwareBusyRef.current)throw Error(uiText("PX4 固件升级进行中，未发送 NSH 命令", "PX4 Solidware Upgrading, not sending NSH commands"));
    const valid=validateNshRequest(request),current=useFlightTestStore.getState();
    if(sessionIsActive(current)||current.rcSourceSwitching)throw Error(uiText("仿真测试或遥控器来源切换中，未发送 NSH 命令", "Simulation test or remote control source switching, NSH command not sent"));
    if(operation.current&&!operation.current.signal.aborted)throw Error(uiText("其他飞控操作进行中，未发送 NSH 命令", "Other flight operations are ongoing, NSH command not sent"));
    const connection=linkRef.current,terminal=shellRef.current;
    if(!connection?.alive||!terminal||!source.bidirectional)throw Error(uiText("请先连接双向 PX4 工具箱并等待新鲜心跳", "Please connect to the PX4 toolbox and wait for a fresh heartbeat"));
    if(connection.armed!==false)throw Error(uiText("MCP NSH 需要确认飞控未解锁，未发送命令", "MCP NSH needs to confirm flight unlocked, no command sent"));
    const bootloaderReboot = valid.command === 'reboot -b';
    const abort=new AbortController();operation.current=abort;metadataAbort.current?.abort();setBusy('mcp-nsh');setError('');setMessage('');
    const identity = {target:{...connection.target},sessionId:connection.transport.sessionId!};
    try {
      if (bootloaderReboot && instance === '01') {
        const started = performance.now();
        const ports = await invoke<FirmwareUsbTarget[]>('px4_firmware_ports');
        const target = ports.find(port => port.simulator === connection.expectedHost && isMicoAirApplication(port));
        if (target) {
          rebootOperation.current = true;
          const bootloader = await rebootFirmwareTarget(target, connection, terminal, abort.signal, valid.timeoutMs);
          return {...identity, command:valid.command, output:`已识别 PX4 Bootloader：${bootloader.label}`,
            succeeded:true, truncated:false, durationMs:Math.round(performance.now()-started), bootloader};
        }
      }
      setTab('nsh');
      const result=await terminal.runCommand(valid.command,valid.timeoutMs,abort.signal);
      if(linkRef.current!==connection||!connection.alive)throw Error(uiText("NSH 执行期间飞控连接已变化，结果不作为当前连接确认", "The flight connection was changed during NSH execution and the result is not confirmed as current connection"));
      return {...result,...identity};
    } catch(e){if(mounted.current)setError(String(e));throw e;}
    finally{if(operation.current===abort){rebootOperation.current=false;operation.current=undefined;if(mounted.current)setBusy('');}}
  }),[sourceIdentity,source.bidirectional]);
  const switchSimulation = (enabled: boolean) => {
    if (!source.bidirectional || !linkRef.current?.alive || (operation.current && !operation.current.signal.aborted)) return;
    rebootOperation.current = true;
    void run('simulation', async signal => {
      try {
        const result = await switchSimulationMode({ enabled, getLink: () => linkRef.current, getShell: () => shellRef.current, signal, storage: localStorage,
          progress: value => { if (mounted.current && !signal.aborted) setControllerProgress(value); },
          parameter: confirmed => { if (mounted.current && !signal.aborted) setParameters(values => values.map(p => p.name === confirmed.name ? confirmed : p)); },
        });
        if (mounted.current && !signal.aborted) setMessage(result);
      } finally { rebootOperation.current = false; if (mounted.current) setControllerProgress(''); }
    });
  };
  const restartFlightController = () => {
    if (rebootUnavailable || !linkRef.current?.alive || (operation.current && !operation.current.signal.aborted)) return;
    rebootOperation.current = true;
    void run('reboot', async signal => {
      try {
        const result = await rebootFlightController({ getLink: () => linkRef.current, signal, allowArmed: true,
          progress: value => { if (mounted.current && !signal.aborted) setControllerProgress(value); },
        });
        if (mounted.current && !signal.aborted) setMessage(result);
      } finally { rebootOperation.current = false; if (mounted.current) setControllerProgress(''); }
    });
  };
  const readAll = () => { const current = linkRef.current; if (!current?.alive) return; setParameterComplete(false); setParameters([]); setExpected(null);
    void run('parameters', async signal => { await readParameters(current, (p,n) => { if (mounted.current && !signal.aborted && linkRef.current===current) { setParameters(p); setExpected(n); } }, signal); if (mounted.current && !signal.aborted && linkRef.current===current) { setParameterComplete(true); setMessage(uiText("参数读取完成", "Parameter Read Complete")); } }); };
  const refreshUsbLogs = async (simulator: string, signal: AbortSignal) => {
    const { logs: entries, ...target } = await readUsbLogs(simulator);
    if (signal.aborted || !mounted.current || currentLogRoute.current.usbHost !== simulator)
      throw Error(uiText('USB 日志连接已变化，请刷新板载列表', 'The USB log connection changed. Refresh the onboard list.'));
    setUsbLogTarget({ simulator, target }); setLogs(entries); setLogExpected(entries.length);
    return { entries, target };
  };
  const refreshSimulatorBackups = useCallback(async (simulator: string, signal?: AbortSignal) => {
    const entries = await readSimulatorLogBackups(simulator);
    if (!mounted.current || signal?.aborted || currentLogRoute.current.backupHost !== simulator) return [];
    setSimulatorBackups({ simulator, entries });
    return entries;
  }, []);
  const refreshBackupList = () => {
    if (backupHost) void run('logs', async signal => { await refreshSimulatorBackups(backupHost, signal); }, true);
  };
  useEffect(() => {
    if (!visible || tab !== 'logs' || logSource !== 'simulator' || !backupHost) return;
    const abort = new AbortController();
    void refreshSimulatorBackups(backupHost, abort.signal).catch(error => {
      if (mounted.current && !abort.signal.aborted) setError(String(error));
    });
    return () => abort.abort();
  }, [visible, tab, logSource, backupHost, refreshSimulatorBackups]);
  const refreshLogs = () => {
    const current = linkRef.current;
    if (!usbLogHost && !current?.alive) return;
    setLogs([]); setLogExpected(null); setSelectedLogs([]); setUsbLogTarget(undefined);
    void run('logs', async signal => {
      const backupList = backupHost && refreshSimulatorBackups(backupHost, signal).catch(() => []);
      if (usbLogHost) await refreshUsbLogs(usbLogHost, signal);
      else if (current) {
        await readLogs(current, (l,n) => {
          if (mounted.current && !signal.aborted && linkRef.current === current && !currentLogRoute.current.usbHost) { setLogs(l); setLogExpected(n); }
        }, signal);
        if (!mounted.current || signal.aborted || linkRef.current !== current || currentLogRoute.current.usbHost) return;
      }
      await backupList;
      if (signal.aborted) return;
      setMessage(uiText("日志列表读取完成", "Log List Read Finished"));
    }, !!usbLogHost);
  };
  const importMetadata = async () => {
    try { const result = await invoke<{ name:string; text:string } | null>('px4_metadata_pick', { language: getLanguage() }); if (!result || !mounted.current) return;
      const metadata = parseMetadata(result.text, { kind:'import', label:result.name, matched:false }); metadataAbort.current?.abort(); setMetadataBusy(false); setMetadataError(''); setCatalog(metadata);
    } catch (e) { setError(String(e)); }
  };
  const rows = useMemo(() => parameters.map(p => { const meta = catalog?.get(p.name); return { ...p, meta, changed: meta?.default !== undefined && p.value !== (p.type === 9 ? Math.fround(meta.default) : meta.default) }; }), [parameters, catalog]);
  const groups = useMemo(() => {
    if (mode === 'custom') return Object.entries(custom).map(([name,names]) => ({ key:name, name, category:'自定义分组', count:rows.filter(r => names.includes(r.name)).length }));
    const groups = new Map<string,{key:string;name:string;category:string;count:number}>();
    for (const p of rows) { const name = mode === 'prefix' ? p.name.split('_')[0] : p.meta?.group || p.name.split('_')[0]; const category = mode === 'prefix' ? '参数前缀' : p.meta?.category || '未匹配元数据'; const key = category+'::'+name;
      const g = groups.get(key) || { key,name,category,count:0 }; g.count++; groups.set(key,g); }
    return [...groups.values()].sort((a,b) => (a.category==='Standard'?0:1)-(b.category==='Standard'?0:1) || a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  }, [rows, mode, custom]);
  const filtered = useMemo(() => rows.filter(p => {
    const query = search.trim().toLowerCase();
    if (query) { if (!(p.name+' '+(p.meta?.shortDesc||'')+' '+(p.meta?.longDesc||'')).toLowerCase().includes(query)) return false; }
    else if (group === 'favorites') { if (!favorites.includes(p.name)) return false; }
    else if (group !== 'all') {
      if (mode === 'custom') { if (!custom[group]?.includes(p.name)) return false; }
      else { const name = mode === 'prefix'?p.name.split('_')[0]:p.meta?.group||p.name.split('_')[0], category = mode === 'prefix'?'参数前缀':p.meta?.category||'未匹配元数据'; if (category+'::'+name !== group) return false; }
    }
    return filter === 'changed' ? p.changed : filter === 'favorite' ? favorites.includes(p.name) : true;
  }), [rows, search, group, mode, favorites, custom, filter]);
  const selected = rows.find(p => p.name === selectedParam) || filtered[0];
  const writeSelectedParameter = (value: number) => {
    const current = linkRef.current, parameter = selected;
    if (!current?.alive || !source.bidirectional || !parameter || (catalog?.source.matched && parameter.meta?.readOnly)) return;
    void run('parameter-write', async signal => {
      const actual = await writeParameter(current, parameter, value, signal, confirmed => {
        if (mounted.current && linkRef.current === current && !signal.aborted) setParameters(values => values.map(p => p.name === confirmed.name ? confirmed : p));
      });
      if (mounted.current && linkRef.current === current && !signal.aborted) setMessage(uiText("{0} 已写入并回读确认：{1}{2}", "{0} written and read back: {1} {2}", actual.name, valueText(actual), parameter.meta?.rebootRequired ? uiText("；需重启飞控后生效", ";effective once rebooted") : ''));
    });
  };
  const groupTitle = search.trim() ? uiText("全局搜索结果", "Global search results") : group==='all'?uiText("全部参数", "All Parameters"):group==='favorites'?uiText("收藏参数", "Favorite Parameters"):groups.find(g => g.key===group)?.name||uiText("参数分组", "Parameter Groups");
  const exportParameters = async () => {
    if (!filtered.length) return;
    try { const current = linkRef.current; const text = `# PX4 parameters\n# ${parameterComplete?'Complete read':'Partial read'}; source SYS ${current?.target.system ?? 0} / COMP ${current?.target.component ?? 0}\n# MAV ID\tCOMPONENT ID\tPARAM NAME\tVALUE\tTYPE\n`+filtered.map(p => `${current?.target.system??0}\t${current?.target.component??0}\t${p.name}\t${p.value}\t${p.type}`).join('\n')+'\n';
      const path = await invoke<string|null>('px4_parameters_save', { text, language: getLanguage() }); if (path) setMessage(uiText("已导出：", "Exported:")+path);
    } catch (e) { setError(String(e)); }
  };
  const addGroup = () => { const name = newGroup.trim(); if (!name || name === '__proto__') return; if (Object.prototype.hasOwnProperty.call(custom,name)) { setError(uiText("分组名称已存在", "Group name already exists")); return; }
    setCustom(c => ({ ...c,[name]:[] })); setMode('custom'); setGroup(name); setAssignGroup(name); setAddingGroup(false); setNewGroup(''); };
  const deviceKey = link?.uid && link.uid !== '0' ? link.uid : `${instance}:${source.id}:${source.port}:${link?.target.system??0}:${link?.target.component??0}`;
  const localFor = (log:LogEntry) => library.find(l => l.stamp===logStamp(log, usbLogHost ? usbLogTarget?.target.hardwareUid ?? '' : deviceKey));
  const addLibrary = (s:UlogSummary, source:'downloaded'|'local', log?:LogEntry, key = deviceKey) => {
    const item: LibraryItem = { path:s.path,name:s.name,size:s.size,source,stamp:log?logStamp(log, key):undefined };
    setLibrary(items => [item,...items.filter(i => i.path!==s.path)].slice(0,64)); setSummary(s); setSelectedLog('local:'+s.path); setDetailTab('overview');
  };
  const runAllocatorAb = (height: number) => {
    if (operation.current || firmwareBusyRef.current) throw Error(uiText("其他飞控操作正在进行", "Other flying operations are under way."));
    metadataAbort.current?.abort();
    return startAllocatorAb(height, {
      getLink: () => linkRef.current,
      getShell: () => shellRef.current,
      relayHost: logDownloadHost,
      logSaved: (saved, log) => addLibrary(saved, 'downloaded', log),
    });
  };
  const inspectLocal = async (item:LibraryItem) => {
    const generation = ++summaryGeneration.current; setSelectedLog('local:'+item.path); setSummary(undefined); setSummaryBusy(true);
    try { const s = await invoke<UlogSummary>('px4_log_inspect', { path:item.path }); if (mounted.current && generation === summaryGeneration.current) setSummary(s); }
    catch (e) { if (mounted.current && generation === summaryGeneration.current) setError(String(e)); }
    finally { if (mounted.current && generation === summaryGeneration.current) setSummaryBusy(false); }
  };
  const openLog = async () => { try { const s = await invoke<UlogSummary|null>('px4_log_pick', { language: getLanguage() }); if (s && mounted.current) { summaryGeneration.current++; addLibrary(s,'local'); setLogSource('local'); } } catch (e) { setError(String(e)); } };
  const trackDownload = (log: LogEntry, index: number, count: number, initialPhase: LogDownloadPhase, signal: AbortSignal) => {
    let phase = initialPhase;
    let received = 0;
    let startedAt = performance.now();
    const update = (n: number, next: LogDownloadPhase, cachedOnSimulator = false) => {
      if (!mounted.current || signal.aborted || operation.current?.signal !== signal) return;
      if ((phase === 'copying' && next === 'staging') || (next === phase && n < received)) return;
      if (next !== phase) startedAt = performance.now();
      phase = next;
      received = n;
      setDownloadProgress({ id: log.id, total: log.size, received, index, count, phase, startedAt, cachedOnSimulator, completed: false });
    };
    update(0, phase, phase === 'copying');
    return update;
  };
  const completeDownload = (result: UlogSummary, log: LogEntry, signal: AbortSignal, hardwareUid?: string) => {
    if (!mounted.current || operation.current?.signal !== signal) return;
    summaryGeneration.current++;
    addLibrary(result, 'downloaded', log, hardwareUid);
    setDownloadProgress(progress => progress && { ...progress, received: progress.total, completed: true });
    setMessage(uiText('日志已保存：', 'Log saved:') + result.path);
  };
  const canDownloadOnboard = (log: LogEntry) => !!backupFor(log) || (logListReady && !relayNeedsIdentity);
  const downloadBackup = (backup: SimulatorLogBackup) => {
    if (!backupHost) return;
    void run('download', async signal => {
      setActiveLogPath('simulator');
      const result = await downloadSimulatorLogBackup(backupHost, backup, signal, trackDownload(backup, 1, 1, 'copying', signal));
      if (result) completeDownload(result, backup, signal, backup.hardwareUid);
    }, true);
  };
  const download = (ids:number[]) => {
    const current = linkRef.current;
    const usb = usbLogHost && usbLogTarget?.simulator === usbLogHost ? usbLogTarget : undefined;
    const queue = logs.filter(l => ids.includes(l.id));
    if (!queue.length || !queue.every(canDownloadOnboard)) return;
    const cacheHost = backupHost === (usb?.simulator ?? current?.expectedHost) ? backupHost : undefined;
    void run('download', async signal => {
      setActiveLogPath(backupFor(queue[0]) ? 'simulator' : logPath);
      const available = cacheHost ? await refreshSimulatorBackups(cacheHost, signal).catch(() => []) : [];
      let staged = false;
      for (let i = 0; i < queue.length && !signal.aborted; i++) {
        const log = queue[i];
        const backup = matchedBackup(available, log, onboardUid);
        setActiveLogPath(backup ? 'simulator' : logPath);
        const phase = backup ? 'copying' : usb || logDownloadHost ? 'staging' : 'direct';
        const progress = trackDownload(log, i + 1, queue.length, phase, signal);
        let result: UlogSummary | null = null;
        if (backup && cacheHost) {
          const abort = operation.current;
          if (abort?.signal === signal) independentLogOperation.current = abort;
          try {
            result = await downloadSimulatorLogBackup(cacheHost, backup, signal, progress);
          } finally {
            if (!usb && independentLogOperation.current === abort) independentLogOperation.current = undefined;
          }
        } else {
          if (usb) result = await downloadUsbLog(usb.simulator, usb.target, log, signal, progress);
          else if (current?.alive && linkRef.current === current) {
            if (logDownloadHost) { metadataAbort.current?.abort(); await shellRef.current?.close(); }
            result = await downloadLog(current, log, signal, progress, undefined, logDownloadHost);
          } else throw Error(uiText('仿真机没有该日志的副本，飞控日志链路不可用', 'No simulator copy is available and the flight controller log link is offline'));
          staged ||= !!result && !!(usb || logDownloadHost);
        }
        if (result && mounted.current && operation.current?.signal === signal) {
          completeDownload(result, log, signal, backup?.hardwareUid ?? usb?.target.hardwareUid);
          setSelectedLogs(ids => ids.filter(id => id !== log.id));
        }
      }
      if (staged && cacheHost && !signal.aborted) void refreshSimulatorBackups(cacheHost, signal).catch(() => {});
    }, !!usb || queue.every(log => !!backupFor(log)));
  };
  useEffect(()=>registerLogOwner(async request=>{
    const valid=validateLogRequest(request);
    if(valid.action==='cancel'){
      const active=mcpDownload.current;if(!active||active.id!==valid.jobId)throw Error(uiText("当前工具箱没有该下载任务", "No current download task in the current toolbox"));
      active.abort.abort();await active.done;return {jobId:valid.jobId,cancelRequested:true};
    }
    // The owner can access the independent USB reader even while the main
    // webview has no live forwarded heartbeat in its mirrored test context.
    const deadline = performance.now() + 5000;
    while (mounted.current && !currentLogRoute.current.usbHost && !linkRef.current?.alive && performance.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 50));
    if (!mounted.current) throw Error(uiText('PX4 工具箱已关闭', 'The PX4 toolbox was closed'));
    const { usbHost: usbLogHost, usbTarget, relayHost: logDownloadHost, backupHost, bidirectional, path } = currentLogRoute.current;
    const state=useFlightTestStore.getState(),connection=linkRef.current;
    if(firmwareBusyRef.current||sessionIsActive(state)||state.rcSourceSwitching||(operation.current&&!operation.current.signal.aborted))throw Error(uiText("其他飞控操作正在进行，未读取日志", "Other flight control operations are ongoing, no logs read"));
    const forwarded = connection?.alive && bidirectional && connection.armed === false ? connection : null;
    if(!usbLogHost && !forwarded)throw Error(uiText("读取日志需要新鲜、上锁的双向飞控连接", "Reading logs requires a live, disarmed, bidirectional flight controller link"));
    const abort=new AbortController();operation.current=abort;metadataAbort.current?.abort();setBusy(valid.action==='list'?'mcp-logs':'download');setTab('logs');setLogSource('onboard');setError('');
    if (valid.action === 'download') { setActiveLogPath(path); setDownloadProgress(undefined); setMessage(''); }
    if (usbLogHost) independentLogOperation.current = abort;
    const release=()=>{
      if (independentLogOperation.current === abort) independentLogOperation.current = undefined;
      if (operation.current === abort) {
        operation.current = undefined;
        if (mounted.current) {
          setBusy('');
          if (valid.action === 'download') setDownloadProgress(progress => progress?.completed ? progress : undefined);
        }
      }
    };
    try{
      type Identity = { sessionId: number | null; target: { system: number; component: number }; hardwareUid: string };
      let entries: LogEntry[], identity: Identity;
      const selected = valid.action === 'download' ? { id: valid.id, time: valid.expectedTime, size: valid.expectedSize } : undefined;
      const cacheHost = backupHost === (usbLogHost ?? forwarded?.expectedHost) ? backupHost : undefined;
      const knownUsb = usbLogHost && usbTarget?.simulator === usbLogHost ? usbTarget.target : undefined;
      const identified = usbLogHost ? knownUsb : forwarded && { ...forwarded.target, hardwareUid: forwarded.uid };
      const available = cacheHost && selected ? await refreshSimulatorBackups(cacheHost, abort.signal).catch(() => []) : [];
      if (abort.signal.aborted) throw Error(uiText('日志下载已取消', 'Log download canceled'));
      let backup = selected && matchedBackup(available, selected, identified?.hardwareUid);
      if (backup && identified && selected) {
        entries = [selected];
        identity = { sessionId: null, target: { system: identified.system, component: identified.component }, hardwareUid: identified.hardwareUid };
      } else if (usbLogHost) {
        const usb = await refreshUsbLogs(usbLogHost, abort.signal);
        entries = usb.entries;
        identity = { sessionId: null, target: { system: usb.target.system, component: usb.target.component }, hardwareUid: usb.target.hardwareUid };
      } else if (forwarded) {
        await shellRef.current?.close();
        entries=await readLogs(forwarded,(items,total)=>{if(mounted.current&&!currentLogRoute.current.usbHost){setLogs(items);setLogExpected(total);}},abort.signal);
        if(linkRef.current!==forwarded||!forwarded.alive||forwarded.armed!==false||currentLogRoute.current.usbHost)throw Error(uiText("日志连接或解锁状态已变化，请重新读取列表", "The log connection or arming state changed. Read the log list again."));
        identity={sessionId:forwarded.transport.sessionId,target:{...forwarded.target},hardwareUid:forwarded.uid};
      } else throw Error(uiText('飞控日志连接不可用', 'The PX4 log connection is unavailable'));
      if(valid.action==='list'){release();return {...identity,logs:entries};}
      if(!identity.hardwareUid)throw Error(uiText("尚未识别飞控 UID，未开始日志下载", "The flight controller UID is unavailable"));
      const log=entries.find(l=>l.id===valid.id);
      if(!log||log.size!==valid.expectedSize||log.time!==valid.expectedTime)throw Error(uiText("机载日志列表已变化，请重新读取列表后选择", "The list of onboard logs has changed. Please reread the list and choose"));
      backup ??= matchedBackup(available, log, identity.hardwareUid);
      if (backup) {
        identity = { ...identity, sessionId: null };
        setActiveLogPath('simulator');
        independentLogOperation.current = abort;
      }
      const progress = trackDownload(log, 1, 1, backup ? 'copying' : usbLogHost || logDownloadHost ? 'staging' : 'direct', abort.signal);
      let readyResolve!:(v:unknown)=>void,readyReject!:(e:unknown)=>void;
      const ready=new Promise<unknown>((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
      const active={id:0,abort,done:Promise.resolve()};mcpDownload.current=active;
      const stopOnArm=backup || usbLogHost ? undefined : forwarded?.subscribe(()=>{if(forwarded.armed!==false)abort.abort();});
      active.done=(async()=>{
        try{
          const managed = {onBegin:(id:number)=>{active.id=id;readyResolve({...identity,jobId:id,status:'downloading',log});}};
          const target = { ...identity.target, hardwareUid: identity.hardwareUid };
          const result = backup && cacheHost ? await downloadSimulatorLogBackup(cacheHost, backup, abort.signal, progress, { ...managed, target })
            : usbLogHost ? await downloadUsbLog(usbLogHost, target, log, abort.signal, progress, managed)
            : forwarded && await downloadLog(forwarded,log,abort.signal,progress,managed,logDownloadHost);
          if (result) completeDownload(result, log, abort.signal, identity.hardwareUid);
          if (result && !backup && cacheHost && (usbLogHost || logDownloadHost) && !abort.signal.aborted)
            void refreshSimulatorBackups(cacheHost, abort.signal).catch(() => {});
        }catch(e){readyReject(e);if(mounted.current){if(abort.signal.aborted)setMessage(uiText("日志下载已取消", "Log download canceled"));else setError(String(e));}}
        finally{stopOnArm?.();if(mcpDownload.current===active)mcpDownload.current=undefined;release();}
      })();
      return await ready;
    }catch(e){release();throw e;}
  }),[sourceIdentity,deviceKey,refreshSimulatorBackups]);
  const downloadPhaseComplete = !!downloadProgress && downloadProgress.received >= downloadProgress.total;
  const downloadRate = downloadProgress && !downloadPhaseComplete && operationBusy === 'download'
    ? downloadProgress.received / Math.max(.001, (performance.now() - downloadProgress.startedAt) / 1000) : 0;
  const downloadEta = downloadProgress && downloadRate > 0
    ? Math.ceil((downloadProgress.total - downloadProgress.received) / downloadRate) : null;
  const localLogLocation = uiText('本地电脑', 'This computer');
  const onboardLogLocation = uiText('飞控机', 'Flight controller');
  const simulatorLogLocation = uiText('仿真机', 'Simulator');
  const logPathLabel = {
    simulator: uiText('从仿真机下载', 'Download from simulator'),
    ethernet: uiText('网口下载', 'Ethernet download'),
    usb: uiText('USB 下载', 'USB download'),
    forwarded: uiText('转发下载', 'Forwarded download'),
    waiting: uiText('等待日志链路', 'Waiting for log connection'),
  }[shownLogPath];
  const showSimulationActions = tab !== 'sitl' && tab !== 'firmware';
  const connectionProblem = sourceProblem?.();
  const connectionState = busy === 'simulation' ? uiText('切换模式中', 'Switching mode')
    : busy === 'reboot' ? uiText('重启中', 'Restarting')
    : alive ? uiText('PX4 在线', 'PX4 online')
    : link?.connected && link.lastHeartbeat > 0 ? uiText('心跳超时', 'Heartbeat timeout')
    : uiText('等待 PX4', 'Waiting for PX4');
  const simulationMode = !simulationStateKnown ? uiText('模式待确认', 'Mode pending')
    : link?.hilEnabled ? 'HIL' : uiText('正常模式', 'Normal mode');
  const sourceLabel = source.scoped ? source.name : uiText('常驻服务', 'Resident service');
  const targetLabel = link?.target.system ? `SYS ${link.target.system} / COMP ${link.target.component}` : '';
  const versionLabel = link?.version ? `PX4 ${link.version}` : '';
  const connectionSummary = [sourceLabel, targetLabel, versionLabel].filter(Boolean).join(' · ');
  const simulationHint = simulationUnavailable || uiText('切换模式后自动重启飞控', 'The flight controller restarts after switching mode.');
  let downloadStage = '';
  if (downloadProgress?.completed) downloadStage = uiText('下载完成', 'Download complete');
  else if (downloadProgress?.phase === 'staging') {
    if (downloadPhaseComplete) downloadStage = uiText('任务机已接收，等待复制到电脑', 'Received by the simulator, waiting to copy to this computer');
    else if (downloadProgress.received > 0) downloadStage = uiText('接收到任务机', 'Caching on the simulator');
    else downloadStage = uiText('正在建立下载连接', 'Opening the download connection');
  } else if (downloadPhaseComplete) downloadStage = uiText('正在保存日志…', 'Saving log…');
  else if (shownLogPath === 'simulator') downloadStage = uiText('从仿真机下载到电脑', 'Copying from simulator to this computer');
  else downloadStage = uiText('下载到电脑', 'Downloading to this computer');
  const visibleRemote = logs.filter(l => (`${l.id} ${logTime(l.time)}`).includes(logSearch.trim()));
  const visibleBackups = backups.filter(l => `${l.id} ${logTime(l.time)} ${l.name}`.includes(logSearch.trim().toLowerCase()));
  const visibleLocal = library.filter(l => l.source===logSource && l.name.toLowerCase().includes(logSearch.toLowerCase()));
  const selectedRemote = selectedLog.startsWith('remote:') ? logs.find(l => l.id===Number(selectedLog.slice(7))) : undefined;
  const selectedBackup = backups.find(log => selectedLog === 'backup:' + log.name);
  const selectedLogEntry = selectedBackup ?? selectedRemote;
  const selectedLogOnSimulator = selectedLogEntry && (selectedBackup || backupFor(selectedLogEntry));
  const logSources = [
    ['onboard', uiText('板载日志', 'Onboard Logs'), logs.length],
    ['simulator', uiText('仿真机日志', 'Simulator Logs'), backups.length],
    ['downloaded', uiText('已下载', 'Downloaded'), library.filter(l => l.source === 'downloaded').length],
    ['local', uiText('本地导入', 'Local Imports'), library.filter(l => l.source === 'local').length],
  ] as const;
  const panelStyle = bounds ? {
    '--pt-left': `${bounds.left}px`, '--pt-top': `${bounds.top}px`,
    '--pt-width': `${bounds.width}px`, '--pt-height': `${bounds.height}px`,
  } as CSSProperties : undefined;
  return <div className={'px4-toolbox-overlay'+(nativeWindow?' px4-native-window':' px4-floating-window')} hidden={!visible} role="dialog" aria-modal="false"
    aria-label={uiText('PX4 工具箱', 'PX4 Toolbox')} onKeyDown={event => {
      event.stopPropagation();
      if (event.key !== 'Escape' || event.defaultPrevented || !connectionOpen) return;
      event.preventDefault();
      setConnectionOpen(false);
      connectionTrigger.current?.focus();
    }}>
    <section ref={panelRef} style={panelStyle} className={'px4-toolbox'+(tab==='testing'?' px4-testing':'')+(tab==='testing'&&testFocus?' px4-test-focus':'')} onPointerMove={updateGesture} onLostPointerCapture={endGesture}>
      <header className="px4-toolbox-head" onPointerDown={nativeWindow ? onWindowDrag : event => beginGesture(event, 'move')}
        onDoubleClick={event => { if (!(event.target as HTMLElement).closest('button,input,select')) onWindowMaximize?.(); }}>
        <div className="px4-title-identity">
          <h2>{uiText('PX4 工具箱', 'PX4 Toolbox')}</h2>
          <select aria-label={uiText('PX4 工具箱实例', 'PX4 Toolbox instance')} value={instance} disabled={!!busy || router.busy}
            onChange={event => {
              if (busy || connectionChanging.current || operation.current && !operation.current.signal.aborted) return;
              setError(''); setMessage(''); setSelectedInstance(event.target.value); setTransportEnabled(true);
            }}>
            {instanceChoices.map(id => <option key={id} value={id}>{uiText('实例 {0}', 'Instance {0}', id)}</option>)}
          </select>
        </div>
        {!transportEnabled && <button type="button" onClick={() => setTransportEnabled(true)}>{uiText('连接 PX4', 'Connect PX4')}</button>}
        <div className="px4-title-connection" ref={connectionRef}>
          <div className="px4-title-status">
            <span className={`px4-status ${alive && !controllerRestarting ? 'connected' : ''}`} aria-live="polite"
              title={controllerProgress || connectionProblem || connectionState}>{connectionState}</span>
            <span className="px4-simulation-mode" title={uiText('飞控仿真模式', 'Flight controller mode')}>{simulationMode}</span>
            <span className="px4-log-link" aria-live="polite"
              title={uiText('PX4 日志下载链路 · {0}', 'PX4 log download link · {0}', logPathLabel)}>{logPathLabel}</span>
            <button ref={connectionTrigger} type="button" className="px4-connection-toggle" aria-expanded={connectionOpen}
              aria-controls="px4-title-connection-details" title={connectionProblem || connectionSummary}
              aria-label={uiText('连接与仿真', 'Connection & Simulation')} onClick={() => setConnectionOpen(open => !open)}>
              <span className="px4-connection-summary">{connectionSummary}</span>
              <span className="px4-connection-short">{uiText('连接详情', 'Link details')}</span>
              <span className="px4-connection-caret" aria-hidden="true" />
            </button>
          </div>
          <div className="px4-title-connection-options" data-open={connectionOpen}
            onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
            <section id="px4-title-connection-details" className="px4-connection-details" hidden={!connectionOpen}
              aria-label={uiText('连接详情', 'Connection details')}>
              <h3>{uiText('连接详情', 'Connection details')}</h3>
              <dl>
                <dt>{uiText('转发来源', 'Forwarding source')}</dt><dd>{sourceLabel}</dd>
                <dt>{uiText('目标', 'Target')}</dt><dd>{targetLabel || '—'}</dd>
                <dt>{uiText('飞控版本', 'Firmware version')}</dt><dd>{versionLabel || '—'}</dd>
                <dt>{uiText('日志下载', 'Log download')}</dt><dd>{logPathLabel}</dd>
              </dl>
              {connectionProblem && <small className="px4-muted" aria-live="polite">{connectionProblem}</small>}
              {showSimulationActions && <small id="px4-simulation-hint" aria-live="polite">{simulationHint}</small>}
            </section>
            {showSimulationActions && <div className="px4-simulation-actions" role="group" aria-label={uiText('飞控操作', 'Flight controller controls')}>
              <button type="button" className="px4-primary" disabled={!!simulationUnavailable} aria-describedby="px4-simulation-hint"
                aria-busy={busy === 'simulation'} title={simulationHint} onClick={() => {
                  const current = linkRef.current;
                  if (typeof current?.hilEnabled === 'boolean') switchSimulation(!current.hilEnabled);
                }}><span>{simulationButtonLabel}</span></button>
              <button type="button" aria-label={uiText('重启飞控', 'Restart Flight Controller')} disabled={!!rebootUnavailable}
                aria-describedby={rebootUnavailable ? 'px4-simulation-hint' : undefined} aria-busy={busy === 'reboot'}
                title={rebootUnavailable || uiText('重启当前连接的飞控', 'Restart the connected flight controller')} onClick={restartFlightController}>
                <span>{busy === 'reboot' ? uiText('正在重启…', 'Restarting…') : uiText('重启飞控', 'Restart Flight Controller')}</span>
              </button>
            </div>}
          </div>
        </div>
        <div className="px4-window-actions">
          {onOpenVoice && <button type="button" aria-label={uiText('PX4 参数语音操作', 'PX4 Parameter Voice Control')} onClick={onOpenVoice}>{uiText('语音', 'Voice')}</button>}
          <div className="px4-title-controls">{windowControls || <button type="button" aria-label={uiText('关闭 PX4 工具箱', 'Close PX4 Toolbox')}
            title={uiText('隐藏工具箱，测试继续运行', 'Hide the toolbox while the test continues')} onClick={onClose}>×</button>}</div>
        </div>
      </header>
      {tab!=='sitl'&&tab!=='firmware'&&tab!=='identification'&&!source.bidirectional&&<div className="px4-notice">{uiText('当前仿真机固件不支持连接实例 {0} 的飞控。', 'The simulator firmware cannot connect to the controller bound to instance {0}.', instance)}</div>}
      <nav className="px4-tabs" role="tablist" aria-label={uiText("PX4 功能", "PX4 Tools")}>{(['parameters','logs','messages','nsh','control','testing','identification','sitl','firmware','forwarding'] as const).map(t=><button disabled={!!busy&&t==='forwarding'} key={t} type="button" role="tab" id={'px4-tab-'+t} aria-controls={'px4-panel-'+t} aria-selected={tab===t} onClick={()=>{setConnectionOpen(false);setTab(t);if(t==='sitl')setSitlOpened(true);if(t==='firmware')setFirmwareOpened(true);}}>{({parameters:uiText('参数','Parameters'),logs:uiText('日志','Logs'),messages:uiText('PX4 打印','PX4 Messages'),nsh:uiText('NSH 控制台','NSH Console'),control:uiText('飞控控制','Flight Control'),testing:uiText('仿真测试','Simulation Tests'),identification:uiText('模型辨识','Model Identification'),sitl:uiText('软件飞控','SITL'),firmware:uiText('固件升级',"Firmware Update"),forwarding:uiText('转发设置','Forwarding')})[t]}</button>)}</nav>
      {tab!=='identification' && error && <div className="px4-notice error" role="alert">{error}<button aria-label={uiText("关闭错误提示", "Close Error Hint")} onClick={()=>setError('')}>×</button></div>}
      {tab!=='identification' && message && <div className="px4-notice" role="status">{message}<button aria-label={uiText("关闭状态提示", "Close Status Hint")} onClick={()=>setMessage('')}>×</button></div>}
      <section role="tabpanel" id="px4-panel-parameters" aria-labelledby="px4-tab-parameters" hidden={tab!=='parameters'} className={managingParameters ? 'px4-panel px4-managing-parameters' : 'px4-panel'}>
        <div className="px4-parameter-views" role="group" aria-label={uiText('参数页面', 'Parameter views')}>
          <button type="button" aria-pressed={parameterView === 'live'} onClick={() => setParameterView('live')}>{uiText('飞控参数', 'PX4 parameters')}</button>
          <button type="button" aria-pressed={parameterView === 'management'} onClick={() => setParameterView('management')}>{uiText('参数管理', 'Parameter management')}</button>
        </div>
        <div className="px4-parameter-layout" hidden={parameterView !== 'live'}>
          <aside className="px4-groups"><h3>{uiText("参数分组", "Parameter Groups")}</h3><select aria-label={uiText("参数分组方式", "Parameter Grouping Method")} value={mode} onChange={e=>{setMode(e.target.value as typeof mode);setGroup('all');}}><option value="metadata">{uiText("QGC 元数据分组", "QGC Metadata Group")}</option><option value="prefix">{uiText("按参数前缀", "Press Parameter Prefix")}</option><option value="custom">{uiText("自定义分组", "Custom Group")}</option></select>
            <button aria-pressed={group==='all'} onClick={()=>setGroup('all')}><span>{uiText("全部参数", "All Parameters")}</span><small>{parameters.length}</small></button><button aria-pressed={group==='favorites'} onClick={()=>setGroup('favorites')}><span>{uiText("☆ 收藏参数", "Collection Parameters")}</span><small>{rows.filter(p=>favorites.includes(p.name)).length}</small></button>
            <div className="px4-group-list">{groups.map((g,i)=><div key={g.key}>{(i===0||groups[i-1].category!==g.category)&&<div className="px4-category">{g.category}</div>}<button aria-pressed={group===g.key} onClick={()=>setGroup(g.key)}><span>{g.name}</span><small>{g.count}</small></button></div>)}</div>
            <button className="px4-new-group" onClick={()=>setAddingGroup(v=>!v)}>{uiText("＋ 新建自定义分组", "+ New Custom Group")}</button>{addingGroup&&<form onSubmit={e=>{e.preventDefault();addGroup();}}><input aria-label={uiText("新分组名称", "New Group Name")} value={newGroup} maxLength={40} placeholder={uiText("分组名称", "Group Name")} onChange={e=>setNewGroup(e.target.value)}/><button type="submit">{uiText("创建", "Create")}</button></form>}
          </aside>
          <div className="px4-list-pane"><div className="px4-list-actions"><h3>{groupTitle}</h3><div><button disabled={!filtered.length} onClick={()=>void exportParameters()}>{uiText("导出当前组", "Export Current Group")}</button><button className="px4-primary" disabled={!alive||!source.bidirectional||!!busy} onClick={readAll}>{uiText("读取全部", "Read All")}</button>{busy==='parameters'&&<button onClick={()=>operation.current?.abort()}>{uiText("取消", "Cancel")}</button>}</div></div>
            <div className="px4-filter"><input aria-label={uiText("搜索 PX4 参数", "Search for PX4 arguments")} placeholder={uiText("搜索全部参数：名称或说明", "Search for all parameters: name or description")} value={search} onChange={e=>setSearch(e.target.value)}/><select aria-label={uiText("参数筛选", "Parameter Filter")} value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">{uiText("全部参数", "All Parameters")}</option><option value="changed">{uiText("偏离参考默认", "Deviation from Reference Default")}</option><option value="favorite">{uiText("仅收藏", "Only Collections")}</option></select></div>
            <div className="px4-table-scroll"><table className="px4-param-table"><thead><tr><th>☆</th><th>{uiText("参数 / 说明", "Parameter / Description")}</th><th>{uiText("当前值", "Current value [p]")}</th><th>{uiText("参考默认", "Reference Default")}</th></tr></thead><tbody>{filtered.slice(page*60,(page+1)*60).map(p=><tr key={p.name} className={selected?.name===p.name?'selected':''}><td><button aria-label={(favorites.includes(p.name)?uiText("取消收藏 ", "Cancel Collection "):uiText("收藏 ", "Collection "))+p.name} aria-pressed={favorites.includes(p.name)} onClick={()=>setFavorites(f=>f.includes(p.name)?f.filter(n=>n!==p.name):[...f,p.name])}>{favorites.includes(p.name)?'★':'☆'}</button></td><td><button className="px4-param-pick" onClick={()=>setSelectedParam(p.name)}><code>{p.name}</code><small>{p.meta?.shortDesc||uiText("暂无元数据说明", "No metadata description")}</small></button></td><td className="px4-number">{p.changed&&<span className="px4-change-dot"/>}{valueText(p)}</td><td className="px4-number px4-muted">{p.meta?.default??'—'}</td></tr>)}</tbody></table>
              {!filtered.length&&<div className="px4-empty">{parameters.length?uiText("没有匹配的参数", "No arguments matched"):uiText("仿真机数据就绪后，点击“读取全部”获取 PX4 参数", "Once the simulator data is ready, click Read All to get PX4 arguments")}</div>}
            </div><div className="px4-list-footer"><span>{parameters.length}/{expected??'?'}{uiText(" 项 · ", " Item. ")}{busy==='parameters'?uiText("读取中", "Reading"):parameterComplete?uiText("读取完成", "Read finished"):parameters.length?uiText("部分数据", "Selected data"):uiText("尚未读取", "Not read yet")}</span><div><button disabled={page===0} onClick={()=>setPage(p=>p-1)}>{uiText("上一页", "Previous Page")}</button><span>{Math.min(page+1,Math.max(1,Math.ceil(filtered.length/60)))} / {Math.max(1,Math.ceil(filtered.length/60))}</span><button disabled={(page+1)*60>=filtered.length} onClick={()=>setPage(p=>p+1)}>{uiText("下一页", "Next Page")}</button></div></div>
          </div>
          <aside className="px4-details"><div className="px4-detail-heading"><h3>{uiText("参数详情", "Parameter Details")}</h3><span>{selected?.meta?.readOnly&&catalog?.source.matched?uiText("只读", "Read-only"):uiText("可修改", "Modifyable")}</span></div>{selected?<><code className="px4-detail-name">{selected.name}</code><p>{selected.meta?.shortDesc||uiText("暂无元数据说明", "No metadata description")}</p><div className="px4-current-value"><div><small>{uiText("当前读取值", "Current Read Value")}</small><strong>{valueText(selected)}</strong></div><span>{typeText[selected.type]||selected.type}</span></div>
            <Px4ParameterEditor key={deviceKey+':'+selected.name} parameter={selected} meta={selected.meta} matched={!!catalog?.source.matched} connected={alive} bidirectional={source.bidirectional} busy={!!busy} bytewise={link?.bytewise??true} onWrite={writeSelectedParameter}/>
            {selected.meta?.longDesc&&<details><summary>{uiText("详细说明 · 原文", "Detailed description — original")}</summary><p>{selected.meta.longDesc}</p></details>}
            <dl><dt>{uiText("参考默认", "Reference Default")}</dt><dd>{selected.meta?.default??'—'}</dd><dt>{uiText("单位", "Unit")}</dt><dd>{selected.meta?.units||'—'}</dd><dt>{uiText("范围", "Scope")}</dt><dd>{selected.meta?.min??uiText("未指定", "Unspecified")} ～ {selected.meta?.max??uiText("未指定", "Unspecified")}</dd><dt>{uiText("类别", "Category")}</dt><dd>{selected.meta?.category||uiText("未匹配", "No match")}</dd><dt>{uiText("分组", "Group")}</dt><dd>{selected.meta?.group||selected.name.split('_')[0]}</dd>{selected.meta?.rebootRequired&&<><dt>{uiText("生效要求", "Entry into force requirements")}</dt><dd>{uiText("需重启", "Reboot required")}</dd></>}</dl>
            {!!selected.meta?.values.length&&<details><summary>{uiText("枚举含义", "Quantum meaning")}</summary>{selected.meta.values.map(v=><div className="px4-value-label" key={v.value}><code>{v.value}</code><span>{v.description}</span></div>)}</details>}
            {!!selected.meta?.bitmask.length&&<details open><summary>{uiText("位掩码含义", "Bitmask Meaning")}</summary>{selected.meta.bitmask.map(v=><div className="px4-value-label" key={v.index}><code>Bit {v.index} {((selected.value>>>v.index)&1)?'✓':''}</code><span>{v.description}</span></div>)}</details>}
            <div className="px4-detail-source"><small>{uiText("分组与注释来源", "Grouping & Comment Sources")}</small><b>{selected.meta&&catalog?metadataLabel(catalog.source):uiText("元数据未匹配", "Metadata not matched")}</b><span>{selected.meta&&catalog?catalog.source.label:uiText("仅按参数前缀分组", "Grouped by parameter prefix")}</span><span>{catalog?.source.matched&&selected.meta?(catalog.source.crc?uiText("飞控发布 · CRC32 校验通过", "Published by PX4 · CRC32 Verified"):uiText("飞控发布 · 未提供 CRC32", "Published by PX4 · CRC32 Unavailable")):uiText("固件匹配未验证", "Firmware Match Unverified")}</span></div>
            <label>{uiText("加入自定义分组", "Add Custom Group ")}<div className="px4-assign"><select aria-label={uiText("加入自定义分组", "Add Custom Group")} value={assignGroup||Object.keys(custom)[0]||''} onChange={e=>setAssignGroup(e.target.value)}>{!Object.keys(custom).length&&<option value="">{uiText("请先新建分组", "Please create a new group first")}</option>}{Object.keys(custom).map(g=><option key={g}>{g}</option>)}</select><button disabled={!Object.keys(custom).length} onClick={()=>{const g=assignGroup||Object.keys(custom)[0];if(g)setCustom(c=>({...c,[g]:[...new Set([...(c[g]||[]),selected.name])]}));}}>{uiText("加入", "Add")}</button></div></label>
            <small className="px4-muted">{uiText("已加入：", "Accession: ")}{Object.entries(custom).filter(([,names])=>names.includes(selected.name)).map(([g])=>g).join('、')||uiText("无", "None")}</small>
          </>:<div className="px4-empty">{uiText("选择参数查看说明", "Select Parameters to View Notes")}</div>}</aside>
        </div>
        <div className="px4-metadata-status" hidden={parameterView !== 'live'}><span>{metadataBusy?uiText("正在读取飞控元数据…", "Reading PX4 parameter metadata…"):catalog?metadataLabel(catalog.source)+' · '+catalog.count+uiText(" 项 · ", " Item. ")+(catalog.source.matched?uiText("飞控匹配", "Vehicle Match"):uiText("仅供参考，固件匹配未验证", "Reference only. Firmware match unverified.")):uiText("暂无元数据", "No metadata available for now")}{metadataError&&<span className="px4-metadata-error">{metadataError}</span>}</span><div><button disabled={!alive||!source.bidirectional||metadataBusy} onClick={()=>linkRef.current&&void loadMetadata(linkRef.current)}>{uiText("刷新飞控元数据", "Refresh PX4 Metadata")}</button><button onClick={()=>void importMetadata()}>{uiText("导入元数据", "Import Metadata")}</button></div></div>
        <Px4ModelParameterManagement key={sourceIdentity + ':' + instance}
          active={visible && managingParameters} instance={instance}
          connection={link} getConnection={() => linkRef.current} bidirectional={source.bidirectional}
          busy={!!busy} catalog={catalog} runExclusive={runExclusive}
          observeParameter={confirmed => setParameters(values => values.map(parameter => parameter.name === confirmed.name ? confirmed : parameter))} />
      </section>
      <section role="tabpanel" id="px4-panel-logs" aria-labelledby="px4-tab-logs" hidden={tab!=='logs'} className="px4-panel">
        <div className="px4-log-layout"><aside className="px4-groups"><h3>{uiText("日志来源", "Log Source")}</h3>{logSources.map(([key,label,n])=><button key={key} aria-pressed={logSource===key} onClick={()=>{setLogSource(key);setSelectedLog('');setSummary(undefined);summaryGeneration.current++;setSummaryBusy(false);}}><span>{label}</span><small>{n}</small></button>)}</aside>
          <div className="px4-list-pane"><div className="px4-list-actions"><h3>{logSources.find(([key]) => key === logSource)?.[1]}</h3><div><button onClick={()=>void openLog()}>{uiText("打开本地 .ulg", "Open local.ulg")}</button>{logSource === 'simulator'
            ? <button disabled={!backupHost || !!busy} onClick={refreshBackupList}>{uiText('刷新仿真机列表', 'Refresh Simulator Logs')}</button>
            : <button disabled={(!usbLogHost && (!alive || !source.bidirectional)) || !!busy} onClick={refreshLogs}>{uiText("刷新板载列表", "Refresh Board List")}</button>}</div></div>
            <div className="px4-filter"><input aria-label={uiText("搜索 PX4 日志", "Search for PX4 Log")} placeholder={uiText("搜索日志编号、时间或文件名", "Search log number, time or filename")} value={logSearch} onChange={e=>setLogSearch(e.target.value)}/>
              {logSource==='onboard'&&shownLogPath==='ethernet'&&<span className="px4-muted">{uiText('通过网口下载', 'Download via Ethernet')}</span>}
              {logSource==='onboard'&&shownLogPath==='usb'&&<span className="px4-muted">{uiText('通过 USB 下载', 'Download via USB')}</span>}
              {logSource==='onboard'&&!usbLogHost&&logRelayHost&&<select aria-label={uiText("PX4 日志下载路径", "PX4 Log Download Path")} disabled={!!busy} value={preferLogRelay ? 'relay' : 'direct'} onChange={e=>setPreferLogRelay(e.target.value==='relay')}>
                <option value="relay">{uiText("经任务机下载", "Download by Task Machine")}</option><option value="direct">{uiText("直接下载", "Direct Download")}</option>
              </select>}
              {logSource==='onboard'&&<button className="px4-primary" disabled={!!busy||!selectedLogs.length||logs.some(log => selectedLogs.includes(log.id) && !canDownloadOnboard(log))} onClick={()=>download(selectedLogs)}>{uiText("下载所选（", "Download Selected ")}{selectedLogs.length}）</button>}
              {(busy==='logs'||busy==='mcp-logs'||(busy==='download'&&!downloadProgress))&&<button onClick={()=>operation.current?.abort()}>{uiText("取消", "Cancel")}</button>}
            </div>
            <div className="px4-table-scroll"><table className="px4-log-table"><thead><tr>{logSource==='onboard'&&<th><input type="checkbox" aria-label={uiText('选择全部板载日志', 'Select All Onboard Logs')} checked={!!visibleRemote.length&&visibleRemote.every(l=>selectedLogs.includes(l.id))} onChange={e=>setSelectedLogs(e.target.checked?visibleRemote.map(l=>l.id):[])}/></th>}<th>{uiText("日志 / 飞控报告时间", "Log / Flight Report Time")}</th><th>{uiText("大小", "Size")}</th><th>{uiText("存储位置", "Storage location")}</th></tr></thead><tbody>
              {logSource === 'onboard' ? visibleRemote.map(log => {
                const local = localFor(log);
                const backup = backupFor(log);
                const staging = busy === 'download' && downloadProgress?.id === log.id && downloadProgress.cachedOnSimulator;
                return <tr key={log.id} className={selectedLog === 'remote:' + log.id ? 'selected' : ''}>
                  <td><input type="checkbox" aria-label={uiText("选择日志 ", "Select Log ") + log.id} checked={selectedLogs.includes(log.id)} onChange={e => {
                    const checked = e.target.checked;
                    setSelectedLogs(ids => checked ? [...ids, log.id] : ids.filter(id => id !== log.id));
                  }}/></td>
                  <td><button className="px4-log-pick" onClick={() => {
                    if (local) { void inspectLocal(local); return; }
                    summaryGeneration.current++;
                    setSummaryBusy(false); setSummary(undefined); setSelectedLog('remote:' + log.id);
                  }}><code>{uiText("日志 #", "Log # ")}{log.id}</code><small>{logTime(log.time)}</small></button></td>
                  <td>{bytes(log.size)}</td>
                  <td><div className="px4-log-locations"><span>{onboardLogLocation}</span>
                    {backup ? <span>{simulatorLogLocation}</span> : staging && <span>{uiText('仿真机暂存', 'Simulator cache')}</span>}
                    {local && <span>{localLogLocation}</span>}
                  </div></td>
                </tr>;
              }) : logSource === 'simulator' ? visibleBackups.map(log => {
                const local = library.some(item => item.stamp === logStamp(log, log.hardwareUid));
                return <tr key={log.name} className={selectedLog === 'backup:' + log.name ? 'selected' : ''}>
                  <td><button className="px4-log-pick" onClick={() => {
                    summaryGeneration.current++; setSummaryBusy(false); setSummary(undefined); setSelectedLog('backup:' + log.name);
                  }}><code>{uiText('日志 #', 'Log # ')}{log.id}</code><small>{logTime(log.time)} · {log.hardwareUid}</small></button></td>
                  <td>{bytes(log.size)}</td>
                  <td><div className="px4-log-locations"><span>{simulatorLogLocation}</span>{local && <span>{localLogLocation}</span>}</div></td>
                </tr>;
              }) : visibleLocal.map(log => <tr key={log.path} className={selectedLog === 'local:' + log.path ? 'selected' : ''}>
                <td><button className="px4-log-pick" onClick={() => void inspectLocal(log)}><code>{log.name}</code><small>{log.path}</small></button></td>
                <td>{bytes(log.size)}</td>
                <td><div className="px4-log-locations"><span>{localLogLocation}</span></div></td>
              </tr>)}
            </tbody></table>{(logSource==='onboard'?!visibleRemote.length:logSource==='simulator'?!visibleBackups.length:!visibleLocal.length)&&<div className="px4-empty">{logSource==='onboard'?uiText("仿真机数据就绪后刷新板载日志列表", "List of simulator data refreshed while refreshing board logs"):logSource==='simulator'?uiText('暂无匹配的仿真机日志', 'No matching simulator logs'):uiText("暂无本地日志", "No local log at this time")}</div>}</div>
            <div className="px4-list-footer"><span>{logSource==='onboard'?uiText("{0}/{1} 个板载日志", "{0} / {1} board logs", logs.length, logExpected??'?'):uiText('{0} 个文件', '{0} files', logSource==='simulator'?visibleBackups.length:visibleLocal.length)}</span><span>ULog · .ulg</span></div>
            {downloadProgress && <div className="px4-download">
              <div>
                <span>{uiText('日志 #', 'Log # ')}{downloadProgress.id}{uiText(' · 队列 ', ' • Queue ')}{downloadProgress.index}/{downloadProgress.count} · {downloadStage}</span>
                {operationBusy === 'download' && !downloadProgress.completed && <button onClick={() => operation.current?.abort()}>{uiText('取消下载', 'Cancel Download')}</button>}
              </div>
              <progress max={downloadProgress.total} value={downloadProgress.received} />
              <small>{bytes(downloadProgress.received)} / {bytes(downloadProgress.total)}
                {downloadEta !== null && <> · {bytes(downloadRate)}/s{uiText(' · 预计剩余 {0} 秒', ' • Projected remaining {0} seconds', downloadEta)}</>}
              </small>
            </div>}
          </div>
          <aside className="px4-details"><h3>{uiText("日志详情", "Log Details")}</h3>{summaryBusy?<p>{uiText("正在读取 ULog…", "Reading ULog...")}</p>:summary?<><code className="px4-detail-name">{summary.name}</code><div className="px4-log-detail-tabs">{[['overview','概览'],['topics','主题'],['parameters','参数快照']].map(([k,label])=><button key={k} aria-pressed={detailTab===k} onClick={()=>setDetailTab(k)}>{label}</button>)}</div>
            {detailTab==='overview'&&<><dl><dt>{uiText("时长", "Length")}</dt><dd>{summary.duration===null?uiText("未知", "Unknown"):summary.duration.toFixed(1)+' s'}</dd><dt>{uiText("大小", "Size")}</dt><dd>{bytes(summary.size)}</dd><dt>{uiText("主题数", "Number of topics")}</dt><dd>{summary.topics.length}</dd><dt>{uiText("丢失记录", "Lost records")}</dt><dd>{summary.dropoutCount}{uiText(" 次 / ", " Subsistence/ ")}{summary.dropoutMs} ms</dd></dl>{Object.entries(summary.info).filter(([k])=>/ver_|sys_|hardware|software/.test(k)).map(([k,v])=><p className="px4-log-info" key={k}><small>{k}</small><code>{v}</code></p>)}{summary.truncated&&<p className="px4-error-text">{uiText("文件尾部不完整；概览仅包含已解析部分。", "The end of the document is incomplete; the overview contains only the section that has been analysed.")}</p>}<small className="px4-muted">{summary.path}</small></>}
            {detailTab==='topics'&&summary.topics.map(t=><div className="px4-value-label" key={t.name+':'+t.multiId}><code>{t.name}{t.multiId?' ['+t.multiId+']':''}</code><span>{t.samples}{uiText(" 条", " records ")}{t.frequency!==null?' · '+t.frequency.toFixed(1)+' Hz':''}</span></div>)}
            {detailTab==='parameters'&&Object.entries(summary.parameters).map(([k,v])=><div className="px4-value-label" key={k}><code>{k}</code><span>{String(v)}</span></div>)}
          </>:selectedLogEntry ? <><code className="px4-detail-name">{uiText('日志 #', 'Log # ')}{selectedLogEntry.id}</code>
            <dl><dt>{uiText('记录时间', 'Recording time')}</dt><dd>{logTime(selectedLogEntry.time)}</dd><dt>{uiText('文件大小', 'File size')}</dt><dd>{bytes(selectedLogEntry.size)}</dd>
              <dt>{uiText('下载来源', 'Download source')}</dt><dd>{selectedLogOnSimulator ? simulatorLogLocation : onboardLogLocation}</dd></dl>
            <button className="px4-primary" disabled={!!busy || (selectedBackup ? !backupHost : !canDownloadOnboard(selectedLogEntry))}
              onClick={() => selectedBackup ? downloadBackup(selectedBackup) : download([selectedLogEntry.id])}>{uiText('下载此日志', 'Download this log')}</button>
          </> : <div className="px4-empty">{uiText("选择日志查看详情", "Select Log to View Details")}</div>}</aside>
        </div>
      </section>
      <section role="tabpanel" id="px4-panel-messages" aria-labelledby="px4-tab-messages" hidden={tab!=='messages'} className="px4-panel"><Px4Messages messages={px4Messages} online={alive} visible={visible&&tab==='messages'}/></section>
      <section role="tabpanel" id="px4-panel-control" aria-labelledby="px4-tab-control" hidden={tab!=='control'} className="px4-panel">
        <Px4FlightControl active={visible&&tab==='control'} online={alive&&source.bidirectional} armed={link?.armed}
          hilEnabled={link?.hilEnabled} target={flightControlTarget(link, sourceIdentity)}
          targetLabel={[targetLabel, link?.uid && link.uid !== '0' ? `UID ${link.uid}` : ''].filter(Boolean).join(' · ')}
          unavailable={controllerProgress || controllerUnavailable || (link && Date.now() - link.lastHeartbeat > 2500
            ? uiText('等待新的飞控心跳。', 'Waiting for a fresh PX4 heartbeat.') : '')} execute={runFlightControl}/>
      </section>
      <section role="tabpanel" id="px4-panel-nsh" aria-labelledby="px4-tab-nsh" hidden={tab!=='nsh'} className="px4-panel px4-nsh-panel"><div className="px4-nsh-heading"><div><b>{uiText("NuttX NSH 控制台", "NuttX NSH Console")}</b><small>{uiText("仿真机转发 · PX4 ", "Simulator forwarding PX4 ")}{link?.target.system?'SYS '+link.target.system+' / COMP '+link.target.component:uiText("等待识别", "Waiting for recognition")} · MAVLink Shell</small></div>{busy==='mcp-nsh'&&<button onClick={()=>operation.current?.abort()}>{uiText("取消命令", "Cancel command")}</button>}<small>{busy==='mcp-nsh'?uiText("命令执行中，终端输入暂不可用", "Command in progress. Terminal input is temporarily unavailable."):controllerRestarting?uiText("飞控操作进行中，终端输入暂不可用", "Flight operations are ongoing, terminal input is not available for now."):shell?.active&&alive?uiText("交互会话已就绪", "Interactive session is ready"):uiText("等待仿真机终端数据", "Waiting for simulation terminal data")}</small></div><NshTerminal channel={shell||EMPTY_CHANNEL} connected={!!shell?.active&&alive&&!busy} historyKey={`px4-nsh-history-${source.scoped ? instance + '-' : ''}${link?.target.system??0}-${link?.target.component??0}`}/></section>
      <section role="tabpanel" id="px4-panel-testing" aria-labelledby="px4-tab-testing" hidden={tab!=='testing'} className="px4-panel ft-panel"><Px4FlightTest link={link||null} instance={Number(instance)} bidirectional={source.bidirectional} disabled={!!operationBusy||firmwareBusy} beforeRun={beforeTestRun} onAllocatorAb={runAllocatorAb} onShowScene={onShowScene} onFocusChange={setTestFocus}/></section>
      <section role="tabpanel" id="px4-panel-identification" aria-labelledby="px4-tab-identification" hidden={tab!=='identification'} className="px4-panel"><Px4ModelIdentification nativeWindow={nativeWindow}/></section>
      <section role="tabpanel" id="px4-panel-forwarding" aria-labelledby="px4-tab-forwarding" hidden={tab!=='forwarding'} className="px4-panel"><Px4RouterSettings router={router} disabled={!!busy}/></section>
      <section role="tabpanel" id="px4-panel-sitl" aria-labelledby="px4-tab-sitl" hidden={tab!=='sitl'} className="px4-panel">{sitlOpened&&<Px4Sitl disabled={!!busy}/>}</section>
      <section role="tabpanel" id="px4-panel-firmware" aria-labelledby="px4-tab-firmware" hidden={tab!=='firmware'} className="px4-panel">{firmwareOpened&&<Px4Firmware disabled={!!busy&&busy!=='firmware'} beforeOperation={beforeFirmwareOperation} onBusyChange={firmwareBusyChanged} onSoftwareReboot={instance==='01'&&source.bidirectional&&alive?softwareFirmwareReboot:undefined}/>}</section>
      <footer className="px4-toolbox-footer" hidden={tab==='identification'||tab==='control'||managingParameters}>{tab==='firmware'&&<span>{uiText("仿真机 USB 飞控升级", "Simulator USB flight controller upgrade")}</span>}<span>{tab==='firmware'?uiText("本地 / 仿真机固件 · USB Bootloader", "Local / Simulator Solid. USB Bootloader"):tab==='sitl'?uiText("本机 PX4 · 独立运行目录", "This machine PX4. Independent Run Directory"):tab==='parameters'?uiText("参数值来自飞控；分组与注释来自元数据", "Parameter values from flight control; grouping and comment from metadata"):tab==='logs'?uiText("完整接收并验证后保存 .ulg 文件", "Fully receive and validate.ulg files and save them"):tab==='messages'?uiText("飞控实时打印 · MAVLink STATUSTEXT", "Flying Real Time Printing. MAVLink STATUSTEXT"):tab==='forwarding'?uiText("仿真机独立服务 · 开机自动启动", "Autostart."):tab==='testing'?uiText("后台执行 · JSBSim XML · 仿真机转发", "Backstage execution of JSBSim XML Simulator forward"):uiText("持续交互会话 · 终端输出由飞控返回", "Continue interactive session. Terminal output returned from flight")}</span></footer>
      {!nativeWindow && <div className="px4-panel-resize-handle" aria-hidden="true" onPointerDown={event => beginGesture(event, 'resize')} />}
    </section>
  </div>;
}
