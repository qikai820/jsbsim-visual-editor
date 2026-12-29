import {useJve, registerScene, asBase64} from '../../project/state';
import { installMcpSceneLibrary } from '../../flight-test/mcpSceneLibrary';
import { uiText, useLanguage } from '../../i18n';
import { Component, lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { ftpDownloadModel, isTauri, listenSceneFrames, listenTelemetry, simInstanceControl } from '../../utils/tauriApi';
import { chartTickLabels, fitChartRange } from '../../utils/chartRange';
import { captureGroundOrigin, FlightSceneFeed, demoPackets, localPosition, propertyAgeMs, SCENE_COLORS, STALE_MS, type CameraMode, type ScenePose } from '../../sim/flightSceneState';
import { listenSceneMonitor, mergeSceneMonitorKeys, sceneMonitorPlan, type SceneMonitorTarget } from '../../sim/sceneSignals';
import { canonicalMonitorProperty } from '../../sim/monitorIdentity';
import { loadSceneDisplay, SCENE_DISPLAY_KEY, sceneValueKeys, type SceneDisplay } from '../../sim/sceneInstruments';
import { CircularSceneHud, SceneIcon, SceneInstrumentSettings, SceneValueGrid } from './SceneInstruments';
import { useSignalMonitorStore } from '../../store/signalMonitorStore';
import { rotorCount, rotorLabel, rotorReading } from '../../sim/sceneRotors';
import { isMorphQuad, MORPHQUAD_ARMS } from '../../sim/sceneMorphQuad';
import { isRadialVectorQuad, RADIAL_VECTOR_ARMS } from '../../sim/sceneRadialVectorQuad';
import { windReading } from '../../sim/sceneWind';
import { PLATFORM_SIGNAL_KEYS } from '../../sim/sceneMovingPlatform';
import { isXcd20 } from '../../sim/sceneXcd20';
import { readSceneSensorMounts, type SceneSensorMounts } from '../../sim/sceneSensorMounts';
import { isWorkshop, isWorkshopW6 } from '../../workshop/assembly';
import FlightSceneCanvas, { type SceneLayers } from './FlightSceneCanvas';
import SceneEditorPanel from './SceneEditorPanel';
import SceneLibraryMenu from './SceneLibraryMenu';
import ThirdPersonSettings from './ThirdPersonSettings';
import { useSceneEditor } from './useSceneEditor';
import { useSceneLibrary } from './useSceneLibrary';
import { useSceneModelOrigin } from './useSceneModelOrigin';
import { preloadMovingPlatformAsset } from './useMovingPlatformAsset';
import { sessionIsActive, setTestDisplay, useFlightTestStore } from '../../flight-test/session';
import type { McpSceneLoad, McpSceneResult } from '../../flight-test/mcp';
import { SceneFlightTestPanel, SceneFlightTestStatus } from './SceneFlightTest';
import { HoverAssessmentStatus } from './HoverAssessmentStatus';
import type { SceneRuntimeStatus } from '../SimMenu';
import './flightScene.css';
import './flightSceneWorkspace.css';

const GraspScene = lazy(() => import('../../workshop/f450/GraspScene'));
const LiveGrasp = lazy(() => import('./LiveGrasp'));

const cameraModes: [CameraMode, string, string][] = [
  ['free', '自由', 'Free'],
  ['follow', '跟随', 'Follow'],
  ['ground', '地面', 'Ground'],
  ['cockpit', '机载', 'Cockpit'],
  ['first-person', '第一视角', 'First Person'],
  ['third-person', '第三视角', 'Third Person'],
  ['fleet', '编队', 'Fleet'],
];
const cameraLabel = (mode: CameraMode) => {
  const entry = cameraModes.find(([id]) => id === mode);
  return entry ? uiText(entry[1], entry[2]) : '';
};
const EMPTY_SLOTS: Record<string, string> = {};
const INITIAL_LAYERS: SceneLayers = { grid: true, trails: true, labels: true, thrust: false, axes: false };
const layersList: [keyof SceneLayers, string, string][] = [['grid', '地面网格', 'Ground Grid'], ['trails', '飞行航迹', 'Flight Trails'], ['labels', '飞机标签', 'Aircraft Labels'], ['thrust', '推力方向', 'Thrust Direction'], ['axes', '机体坐标轴', 'Body Axes']];

// Keep telemetry and FPS renders from rewriting native checkbox state. Desktop
// WebKit can repaint the controls even when checked is assigned the same value.
const SceneLayerControls = memo(function SceneLayerControls({ layers, onChange }: {
  layers: SceneLayers; onChange: (key: keyof SceneLayers, checked: boolean) => void;
}) {
  useLanguage();
  return <section className="scene-layer-list"><strong>{uiText("场景图层", "Scene layer")}</strong>{layersList.map(([key, zh, en]) => <label key={key}>
    <input type="checkbox" checked={layers[key]} onChange={event => onChange(key, event.target.checked)} />{uiText(zh, en)}
  </label>)}</section>;
});

const format = (n: number | null | undefined, digits = 1) => n == null || !Number.isFinite(n) ? '—' : n.toFixed(digits);
const color = (id: string) => SCENE_COLORS[(Number(id) - 1) % SCENE_COLORS.length];
const fresh = (p: ScenePose | undefined, now: number) => !!p && now - p.receivedAt < STALE_MS;

function useSensorMounts(model: string, generation: string | undefined, active: boolean) {
  const key = active && isTauri && /^[a-zA-Z0-9_-]+$/.test(model) ? `${model}:${generation ?? ''}` : '';
  const [state, setState] = useState<{ key: string; mounts: SceneSensorMounts }>();
  useEffect(() => {
    if (!key) return;
    let live = true;
    void ftpDownloadModel(model).then(({ xml }) => {
      if (live) setState({ key, mounts: readSceneSensorMounts(xml) });
    }).catch(() => {
      if (live) setState({ key, mounts: {} });
    });
    return () => { live = false; };
  }, [key, model]);
  return state?.key === key ? state.mounts : undefined;
}
function clock(t?: number) {
  if (t === undefined) return '—';
  return `${Math.floor(t / 60).toString().padStart(2, '0')}:${(t % 60).toFixed(2).padStart(5, '0')}`;
}

class SceneBoundary extends Component<{ children: ReactNode; resetKey: number }, { error: boolean }> {
  state = { error: false };
  static getDerivedStateFromError() { return { error: true }; }
  componentDidUpdate(previous: Readonly<{ children: ReactNode; resetKey: number }>) {
    if (previous.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: false });
  }
  render() { return this.state.error ? <div className="scene-webgl-error"><strong>{uiText("三维视窗暂不可用", "3D Windows are not available for now")}</strong><p>{uiText("请检查 WebGL 和显卡驱动。遥测与列表仍可查看。", "Check the WebGL and graphics drive. Telemetry and list is still available.")}</p></div> : this.props.children; }
}

function Trend({ history, selected }: { history: ScenePose[]; selected: string }) {
  const latest = history[history.length - 1];
  const end = Math.max(30, latest?.time ?? 30), start = end - 30;
  const samples = history.filter(p => p.time >= start);
  const range = fitChartRange(samples.flatMap(p => [p.roll, p.pitch]), { minSpan: 1, empty: { min: -10, max: 10 } });
  const y = (angle: number) => 87 - (angle - range.min) * 64 / (range.max - range.min);
  const line = (key: 'roll' | 'pitch') => samples.map((p, i) => `${i ? 'L' : 'M'}${50 + (p.time - start) / 30 * 850},${y(p[key])}`).join(' ');
  return <section className="scene-trend" aria-label={uiText("姿态趋势", "Posture trends")}>
    <header><strong>{uiText("飞行趋势", "Flight trends")}</strong><span className="scene-trend-tab">{uiText("姿态 · ", "Posture. ")}{selected}</span><small>{uiText("最近 30 s 仿真时间", "Recent 30 s Simulation Time")}</small>
      <span className="scene-legend"><i style={{ background: '#3b82f6' }} />{uiText("横滚 ", "Roll")}<i style={{ background: '#12b9b1' }} />{uiText("俯仰", "Pitch")}</span></header>
    <svg viewBox="0 0 940 115" role="img" aria-label={uiText("横滚与俯仰角时间曲线", "Scroll over and over again the curve of time")} preserveAspectRatio="none">
      {chartTickLabels(range, 2).map((label, i) => {
        const row = 87 - i * 32;
        return <g key={i}><line x1="50" x2="900" y1={row} y2={row} stroke="#e8edf3" /><text x="40" y={row + 4} textAnchor="end">{label}°</text></g>;
      })}
      {[0, 1, 2, 3].map(i => <text key={i} x={50 + i * 850 / 3} y="107" textAnchor="middle">{clock(Math.max(0, start + i * 10))}</text>)}
      <path d={line('roll')} stroke="#3b82f6" strokeWidth="1.6" fill="none" /><path d={line('pitch')} stroke="#12b9b1" strokeWidth="1.6" fill="none" />
      {!samples.length && <text x="475" y="58" textAnchor="middle">{uiText("等待姿态数据", "Waiting for Posture Data")}</text>}
    </svg>
  </section>;
}

function MiniMap({ feed, selected, onSelect }: { feed: FlightSceneFeed; selected: string; onSelect: (id: string) => void }) {
  const positions = feed.origin ? [...feed.aircraft].map(([id, entry]) => ({ id, p: localPosition(entry.latest, feed.origin!) })) : [];
  const extent = Math.max(30, ...positions.flatMap(({ p }) => [Math.abs(p.x), Math.abs(p.z)]));
  return <svg className="scene-minimap" viewBox="0 0 170 125" role="img" aria-label={uiText("编队局部位置图", "Group Local Location Chart")}>
    <rect x="1" y="1" width="168" height="123" rx="8" fill="#263d3b" fillOpacity=".88" stroke="#91a69f" />
    {[1, 2, 3].map(i => <g key={i} stroke="#49635d"><line x1={i * 42.5} x2={i * 42.5} y1="0" y2="125" /><line y1={i * 31.25} y2={i * 31.25} x1="0" x2="170" /></g>)}
    <text x="10" y="17" fill="#e7eef0">N ↑</text><text x="160" y="116" fill="#c4d1ce" textAnchor="end">±{extent.toFixed(0)} m</text>
    {positions.map(({ id, p }) => <g key={id} role="button" tabIndex={0} aria-label={uiText("定位飞机 {0}", "Positioning aircraft {0}", id)} onClick={() => onSelect(id)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') onSelect(id); }}>
      <circle cx={85 + p.x / extent * 67} cy={62.5 + p.z / extent * 44} r={selected === id ? 5 : 3.5} fill={color(id)} stroke="white" strokeWidth="1" />
    </g>)}
  </svg>;
}

function WindStatus({ pose, instance, demo, now }: { pose?: ScenePose; instance: string; demo: boolean; now: number }) {
  const wind = windReading(pose, now);
  const state = !wind.wind ? 'waiting' : !wind.fresh ? 'stale' : pose?.state === 'paused' ? 'paused'
    : pose?.state !== 'running' ? 'stopped' : 'live';
  return <div className={`scene-wind-status ${state}`} data-state={state} aria-label={uiText("环境风", "Ambient wind")}>
    <strong>{uiText("风袋 · 环境风 ", "Windsock · Ambient Wind ")}<span>{instance}</span></strong>
    <b>{format(wind.horizontal)} <small>m/s</small><span>{wind.fromDegrees === null ? wind.wind ? uiText("水平静风", "Calm") : uiText("来向 —", "Direction —") : uiText("来向 {0}°", "From {0}°", format(wind.fromDegrees, 0))}</span></b>
    <span>{!wind.wind ? uiText("等待环境风采样", "Waiting for environmental wind sample") : !wind.fresh ? uiText("风数据过期 · 保留最后外形", "The wind data is out of date. Keep the final shape.") : pose?.state === 'paused' ? uiText("已暂停 · 风袋冻结", "Paused · Windsock Frozen")
      : pose?.state !== 'running' ? uiText("已停止 · 风袋冻结", "Stopped · Windsock Frozen") : demo ? uiText("演示风场", "Show the wind field.") : uiText("JSBSim 总环境风", "JSBSim Total Ambient Wind")}</span>
    {wind.wind && <small>{uiText("垂直风 ", "Vertical Wind ")}{format(-wind.wind.down)}{uiText(" m/s（向上为正）", " M/s (Face Up positive)")}</small>}
    <small>{uiText("袋尾朝下风向 · 随所选实例切换", "The tail points downwind for the selected instance.")}</small>
  </div>;
}

type FlightSceneProps = {
  graspTrial?: import('../../workshop/f450/assembly').Trial | null;
  onClose: () => void; active?: boolean; slots?: Record<string, string>; liveInstance?: string;
  onSelectLiveInstance?: (id: string) => void;
  runtimeStatus?: SceneRuntimeStatus | null;
  onMonitorTargetChange?: (target: SceneMonitorTarget | null) => void;
  toolbarHost?: HTMLElement | null;
  px4StatusRef?: (element: HTMLDivElement | null) => void;
  monitorKeys?: string[];
  mcpSceneLoad?: McpSceneLoad | null;
};

export default function FlightScene(props: FlightSceneProps) {
  // A workshop trial has a private SITL session. Never route its controls or
  // poses into the connection for an existing aircraft with the same ID.
  if (props.graspTrial && props.active !== false) return createPortal(
    <Suspense fallback={<div>正在准备 PX4 试飞视景…</div>}>
      <LiveGrasp trial={props.graspTrial} onClose={props.onClose}/>
    </Suspense>, document.body);
  return <ConnectedScene {...props}/>;
}

function ConnectedScene({ onClose, active = true, slots = EMPTY_SLOTS, liveInstance, onSelectLiveInstance, runtimeStatus, onMonitorTargetChange, toolbarHost, px4StatusRef, monitorKeys, mcpSceneLoad }: FlightSceneProps) {
  const w6Live = new URLSearchParams(window.location.search).get('simulation') === 'w6';
  const [w6Run, setW6Run] = useState<'ready' | 'running' | 'finished' | 'error'>('ready');
  const w6Started = useRef(false);
  const [w6Error, setW6Error] = useState('');
  const startW6 = useCallback(async () => {
    setW6Error('');
    setW6Run('running');
    try {
      await invoke('w6_run');
      setW6Run('finished');
    } catch (error) {
      setW6Error(String(error));
      setW6Run('error');
    }
  }, []);
  useEffect(() => {
    if (!active || !w6Live || w6Started.current) return;
    w6Started.current = true;
    void startW6();
  }, [active, startW6, w6Live]);
  const [feed, setFeed] = useState(() => new FlightSceneFeed());
  const [demo, setDemo] = useState(false);
  const [demoPaused, setDemoPaused] = useState(false);
  const [localSelected, setLocalSelected] = useState('01');
  const [demoSelected, setDemoSelected] = useState('01');
  const selected = demo ? demoSelected : liveInstance ?? localSelected;
  const setSelected = demo ? setDemoSelected : onSelectLiveInstance ?? setLocalSelected;
  const [mode, setMode] = useState<CameraMode>('follow');
  const [layers, setLayers] = useState(INITIAL_LAYERS);
  const changeLayer = useCallback((key: keyof SceneLayers, checked: boolean) => {
    setLayers(current => ({ ...current, [key]: checked }));
  }, []);
  const [revision, setRevision] = useState(0);
  const bindings = demo ? EMPTY_SLOTS : slots;
  useLayoutEffect(() => {
    feed.setSlots(bindings);
    setRevision(v => v + 1);
  }, [feed, bindings]);
  const [cameraVersion, setCameraVersion] = useState(0);
  // undefined follows the scene while editing offline, null explicitly
  // follows telemetry. A numeric user override (including zero) always wins.
  const [groundOverride, setGroundAltitude] = useState<number | null>();
  const [fps, setFps] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(!document.hidden);
  const [display, setDisplay] = useState<SceneDisplay>(loadSceneDisplay);
  const [panel, setPanel] = useState<'aircraft' | 'layers' | 'settings' | 'camera' | 'telemetry' | 'instruments' | 'editor' | null>(null);
  const [focus, setFocus] = useState(false), [valueSelected, setValueSelected] = useState(0), [hudSettings, setHudSettings] = useState(false);
  const testDisplay = useFlightTestStore(state => state.display), testRunning = useFlightTestStore(sessionIsActive);
  const [storageError, setStorageError] = useState(false);
  const customKeys = useMemo(() => sceneValueKeys(display.values), [display.values]);
  const customSignature = customKeys.join('\n');
  useEffect(() => { try { localStorage.setItem(SCENE_DISPLAY_KEY, JSON.stringify(display)); setStorageError(false); } catch { setStorageError(true); } }, [display]);
  const togglePanel = (next: typeof panel) => { setFocus(false); setPanel(current => current === next ? null : next); };
  const editor = useSceneEditor();
  const preserveLibrary = useRef<() => Promise<void>>(() => Promise.resolve());
  const loadScene = useRef(editor.loadScene);
  loadScene.current = editor.loadScene;
  const [sceneReceipt, setSceneReceipt] = useState<{ request: McpSceneLoad; result: McpSceneResult } | null>(null);
  useEffect(() => {
    if (!mcpSceneLoad) return;
    if (!active) {
      mcpSceneLoad.reject(Error(uiText('已离开飞行视景，场景加载取消。', 'Scene loading canceled because the flight scene was closed.')));
      return;
    }
    // Defer until the effect is mounted, including the development StrictMode cycle.
    let disposed = false;
    queueMicrotask(() => {
      if (disposed || mcpSceneLoad.signal.aborted) return;
      const name = mcpSceneLoad.path.split(/[\\/]/).pop()!;
      void loadScene.current(name, async () => {
        await preserveLibrary.current();
        const bytes = await invoke<ArrayBuffer | number[]>('mcp_read_scene', { id: mcpSceneLoad.id });
        return new File([Array.isArray(bytes) ? Uint8Array.from(bytes) : bytes], name, { type: 'application/json' });
      }, (document, focused) => {
        library.adopted(document);
        setGroundAltitude(undefined);
        setFocus(false);
        setPanel('editor');
        editor.setEnabled(true);
        setSceneReceipt({ request: mcpSceneLoad, result: {
          name: document.name, objectCount: document.objects.length, assetCount: document.assets.length,
          focusedObject: focused?.name ?? null,
        } });
      }, mcpSceneLoad).catch(mcpSceneLoad.reject);
    });
    return () => { disposed = true; };
  }, [active, mcpSceneLoad, editor.setEnabled]);
  useEffect(() => {
    if (!sceneReceipt) return;
    if (sceneReceipt.request === mcpSceneLoad && !mcpSceneLoad.signal.aborted) {
      sceneReceipt.request.resolve(sceneReceipt.result);
    }
    setSceneReceipt(null);
  }, [mcpSceneLoad, sceneReceipt]);
  useEffect(() => { if (!editor.enabled) setPanel(current => current === 'editor' ? null : current); }, [editor.enabled]);
  const viewMode = editor.enabled ? 'free' : mode;
  const personView = viewMode === 'first-person' || viewMode === 'third-person';
  const viewCaption = editor.enabled ? uiText('场景编辑', 'Scene Edit')
    : personView ? cameraLabel(viewMode) : uiText('{0}视角', '{0} Perspective', cameraLabel(viewMode));
  const demoTime = useRef(0);
  useEffect(() => { void preloadMovingPlatformAsset().catch(() => {}); }, []);
  const groundPlane = useRef<{ feed: FlightSceneFeed; altitude: number | null }>({ feed, altitude: null });
  useEffect(() => {
    if (!active) return;
    const listener = () => setVisible(!document.hidden);
    listener();
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
  }, [active]);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setRevision(v => v + 1), 200);
    return () => clearInterval(timer);
  }, [active]);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const stops: (() => void)[] = [];
    if (demo) {
      const tick = () => {
        if (!demoPaused) demoTime.current += .04;
        for (const packet of demoPackets(demoTime.current)) feed.ingest({ ...packet, capture_monotonic_us: performance.now() * 1000, state: demoPaused ? 'paused' : 'running' });
      };
      tick(); const timer = window.setInterval(tick, 40);
      return () => clearInterval(timer);
    }
    const register = (promise: Promise<() => void>) => { void promise.then(stop => { if (alive) stops.push(stop); else stop(); }).catch(e => { if (alive) setError(String(e)); }); };
    stops.push(listenSceneMonitor(frame => { if (alive) feed.ingestMonitor(frame); }));
    register(listenSceneFrames(packets => { if (alive) for (const packet of packets) feed.ingest(packet); }));
    // Local JSBSim processes and older desktops still publish the ordinary event.
    register(listenTelemetry(packet => { if (alive) feed.ingest(packet, performance.now(), 'fallback'); }, false));
    return () => { alive = false; for (const stop of stops) stop(); };
  }, [active, demo, demoPaused, feed]);

  const now = performance.now();
  const entry = feed.aircraft.get(selected), pose = entry?.latest;
  const modelFor = (id: string) => feed.aircraft.get(id)?.latest.model || bindings[id] || '';
  const selectedModel = modelFor(selected);
  const sensorMounts = useSensorMounts(selectedModel, pose?.generation, active && !demo);
  const projectRevision = useJve(s => s.sceneRevision);
  const restoringScene = useRef(0);
  const restoredScene = useRef(0);
  const library = useSceneLibrary(editor, {
    active, live: active && !demo, externalLoad: !!mcpSceneLoad || !!useJve.getState().project?.scene, model: selectedModel, instanceId: selected,
    legacyRevision: pose?.sceneLoaded === 1 && (propertyAgeMs(pose.sceneStatusSampleAt) ?? Infinity) < 2000 ? pose.sceneRevision : null,
    onLoaded: (document, view) => {
      setGroundAltitude(undefined);
      groundPlane.current = { feed, altitude: document.groundAltitude };
      if (document.georeference) feed.origin = document.georeference;
      else if (pose) feed.recenter(selected);
      feed.clearTrails();
      setMode(view.mode);
      if (view.mode !== 'third-person') setPanel(current => current === 'camera' ? null : current);
      setCameraVersion(value => value + 1);
    },
  });
  const sceneSync = useRef(library.syncFromMcp);
  sceneSync.current = library.syncFromMcp;
  useEffect(() => {
    if (!active || demo) return;
    return installMcpSceneLibrary(async (...args) => sceneSync.current(...args));
  }, [active, demo]);
  preserveLibrary.current = library.saveCurrent;
  useEffect(() => {
    const scene = useJve.getState().project?.scene;
    if (!scene || !projectRevision || !active || editor.busy || library.busy || restoringScene.current === projectRevision) return;
    let stopped = false;
    queueMicrotask(() => {
      if (stopped) return;
      restoringScene.current=projectRevision;
      void loadScene.current(scene.name, async () => {
        await preserveLibrary.current();
        return new File([JSON.stringify(scene)],'project.scene.json');
      }, document => {
        library.adoptProject();
        setGroundAltitude(undefined);
        groundPlane.current = {feed, altitude:document.groundAltitude};
        if(document.georeference)feed.origin=document.georeference;
        feed.clearTrails();
        restoredScene.current = projectRevision;
      });
    });
    return () => { stopped=true; };
  },[active,projectRevision,editor.busy,library.busy]);
  const viewportEditor = library.busy && !editor.busy ? { ...editor, busy: true, busyMessage: library.message || uiText('正在处理场景', 'Preparing scene') } : editor;
  const radialVector = isRadialVectorQuad(selectedModel);
  const gimbalArms = radialVector ? RADIAL_VECTOR_ARMS.map(arm => uiText(arm.zh, arm.en))
    : isMorphQuad(selectedModel) ? MORPHQUAD_ARMS.map(arm => arm.label) : [];
  const [grasp, setGrasp] = useState(false);
  const platformEnabled = pose?.platformEnabled === true;
  const platformProbe = !!selectedModel && pose?.platformAvailable !== false && pose?.platformEnabled === undefined;
  const monitorExtras = useMemo(() => [...customKeys, ...(platformEnabled ? PLATFORM_SIGNAL_KEYS : platformProbe ? ['moving-platform/enabled'] : [])], [platformEnabled, platformProbe, customSignature]);
  const monitorSignature = monitorExtras.join('\n');
  const runtimeOrigin = captureGroundOrigin(entry, now);
  const modelOrigin = useSceneModelOrigin(selectedModel, active && !demo, editor.applyModelOrigin, runtimeOrigin);
  const mountsLoaded = !!(pose?.armGeometry?.offsets && pose.armGeometry.upperMm && pose.armGeometry.propIn);
  useEffect(() => {
    if (!active) return;
    onMonitorTargetChange?.(demo ? null : { instance: selected, model: selectedModel, mountsLoaded, armEnabled: pose?.armGeometry?.enabled, platformEnabled: pose?.platformEnabled, extraKeys: monitorSignature ? monitorSignature.split('\n') : [] });
    return () => onMonitorTargetChange?.(null);
  }, [active, onMonitorTargetChange, demo, selected, selectedModel, mountsLoaded, pose?.armGeometry?.enabled, pose?.platformEnabled, monitorSignature]);
  const online = [...feed.aircraft.values()].filter(item => fresh(item.latest, now)).length;
  const ids = [...new Set([...Object.keys(bindings).filter(id => bindings[id]), ...feed.aircraft.keys()])].sort();
  const selectedFresh = fresh(pose, now);
  const managedRuntime = !demo && runtimeStatus !== undefined;
  const runtime = managedRuntime && runtimeStatus?.id === selected ? runtimeStatus : null;
  const poseState = !pose ? uiText("等待数据", "Waiting for data") : !selectedFresh ? uiText("数据过期", "Data Stale")
    : pose.state === 'running' ? uiText("运行中", "Running") : pose.state === 'paused' ? uiText("已暂停", "Paused")
    : pose.state === 'fault' ? uiText("故障", "Fault") : uiText("已停止", "Stopped");
  const state = managedRuntime ? runtime?.label ?? uiText('等待状态', 'Awaiting status') : poseState;
  const stateActive = managedRuntime ? !!runtime?.active : selectedFresh;
  const groundAltitude = groundOverride !== undefined ? groundOverride
    : pose && !demo ? null : editor.document.groundAltitude;
  const ground = groundAltitude ?? pose?.ground ?? (pose?.agl != null ? pose.altitude - pose.agl
    : modelOrigin.origin?.altitude ?? null);
  useEffect(() => registerScene(async () => {
    const existing=useJve.getState().project;
    if (existing?.scene && projectRevision && restoredScene.current!==projectRevision)
      return {scene:existing.scene,sceneFiles:existing.sceneFiles};
    if(editor.busy || library.busy)throw Error(uiText('请等待场景加载完成','Wait for the scene to load'));
    const scene={...editor.document,groundAltitude:ground};
    if(!scene.georeference||!scene.objects.some(o=>o.visible&&o.collision))return {scene,sceneFiles:undefined};
    const generated=await editor.getSensorScene(()=>{});
    return {scene,sceneFiles:{'scene.collision':generated.collision,[generated.visualName]:{base64:asBase64(generated.visual)}}};
  }),[editor.document,editor.models,editor.busy,library.busy,projectRevision,ground]);
  // Workshop exports use a local (0, 0) test bench. Render it in metres
  // from its own datum without rewriting the saved airfield georeference.
  const benchOrigin = !demo && (isWorkshop(selectedModel) || isWorkshopW6(selectedModel)) && runtimeOrigin &&
    Math.abs(runtimeOrigin.latitude) < 0.001 && Math.abs(runtimeOrigin.longitude) < 0.001
    ? runtimeOrigin : undefined;
  useEffect(() => {
    const geo = benchOrigin ?? editor.document.georeference;
    if (geo) { if (feed.origin !== geo) feed.origin = geo; }
    else if (demo && feed.origin && ground !== null) editor.applyModelOrigin({ ...feed.origin, altitude: ground });
  }, [feed, revision, benchOrigin, editor.document.georeference, ground, demo, editor.applyModelOrigin]);
  useEffect(() => {
    if (!active || !import.meta.env.DEV || import.meta.env.VITE_SCENE_DIAGNOSTICS !== '1') return;
    const publish = () => {
      const measured = feed.aircraft.get(selected)?.latest, monitorState = useSignalMonitorStore.getState();
      const observed = monitorState.running[selected];
      import.meta.hot?.send('jsbsim:scene-diagnostics', { selected, demo, model: measured?.model,
        state: measured?.state, monitorError: monitorState.error, source: measured?.tiltSource, tilt: measured?.tilt, tiltAgeMs: propertyAgeMs(measured?.tiltSampleAt),
        motors: measured?.motors, motorAgeMs: measured?.motorSampleAt.map(time => propertyAgeMs(time)),
        bodyAgeMs: measured ? performance.now() - measured.receivedAt : null,
        rpm: measured?.rpm, rpmModelVersion: measured?.rpmModelVersion, rpmTailCalibrated: measured?.rpmTailCalibrated,
        observer: observed ? { source: observed.source, sequence: observed.sequence, generation: observed.generation,
          ageMs: performance.now() - observed.seen } : null, requestedRevision: monitorState.revisions[selected] });
    };
    const timer = window.setInterval(publish, 1000);
    return () => clearInterval(timer);
  }, [active, feed, selected, demo]);
  // Keep the field at the last known elevation when property samples expire.
  // Fresh AGL still requires a known current ground value in the inspector.
  if (groundPlane.current.feed !== feed) groundPlane.current = { feed, altitude: null };
  if (ground !== null) groundPlane.current.altitude = ground;
  const agl = ground !== null && pose ? pose.altitude - ground : null;
  const recent = entry?.samples ?? [];
  const elapsed = recent.length > 1 ? recent[recent.length - 1].receivedAt - recent[0].receivedAt : 0;
  const hz = selectedFresh && elapsed > 0 ? (recent.length - 1) * 1000 / elapsed : null;
  const poseAgeText = `${format(propertyAgeMs(pose?.receivedAt, now), 0)} ms`;
  const toggleDemo = () => {
    setDemo(value => !value); setDemoPaused(false); demoTime.current = 0; setFeed(new FlightSceneFeed());
    setDemoSelected('01'); setGroundAltitude(null); setError(''); setCameraVersion(v => v + 1);
  };
  const command = async () => {
    if (demo) { setDemoPaused(value => !value); return; }
    if (managedRuntime) { runtime?.togglePause?.(); return; }
    if (!pose || !selectedFresh || busy || !['running', 'paused'].includes(pose.state)) return;
    setBusy(true); setError('');
    try { await simInstanceControl({ instanceId: selected, action: pose.state === 'paused' ? 'resume' : 'pause' }); }
    catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  const editScene = () => { const enabled = !editor.enabled; editor.setEnabled(enabled); setFocus(false); setPanel(enabled ? 'editor' : null); };
  const toggleTrend = () => { setFocus(false); setDisplay(current => ({ ...current, trend: !current.trend })); };
  const openInstruments = (hud = false, index = valueSelected) => { setFocus(false); setHudSettings(hud); setValueSelected(index); setPanel('instruments'); };
  // The workspace keeps the editor session, but releases the WebGL canvas
  // and the live scene subscriptions while another workspace is active.
  if (!active) return null;
  const plan = sceneMonitorPlan({ instance: selected, model: selectedModel, mountsLoaded, armEnabled: pose?.armGeometry?.enabled, platformEnabled, extraKeys: monitorExtras });
  const subscribed = new Set((monitorKeys ?? mergeSceneMonitorKeys([], plan.keys, plan.reserved)).map(canonicalMonitorProperty));
  const platformChannelsAvailable = PLATFORM_SIGNAL_KEYS.every(key => subscribed.has(canonicalMonitorProperty(key)));
  const unavailableKeys = demo ? [] : customKeys.filter(key => !subscribed.has(canonicalMonitorProperty(key)));
  const rightOpen = !focus && (panel === 'telemetry' || panel === 'instruments' || editor.enabled && panel === 'editor');
  const sidebarOpen = ['aircraft', 'layers', 'settings', 'camera'].includes(panel ?? '');
  const cameraSettingsLabel = uiText('设置第三视角', 'Configure Third Person');
  const sidebarTitle = panel === 'camera' ? cameraSettingsLabel
    : panel === 'layers' ? uiText('场景图层', 'Scene layer')
    : panel === 'settings' ? uiText('视图设置', 'View Settings') : uiText('飞行器 · {0} 架', 'Aircraft {0}', ids.length);
  const testVisible = testDisplay !== 'hidden' && !focus && !editor.enabled && !sidebarOpen;
  const selectCamera = (next: CameraMode, button: HTMLButtonElement) => {
    setMode(next);
    library.remember({ mode: next });
    button.closest('details')?.removeAttribute('open');
    if (next !== 'third-person' && panel === 'camera') setPanel(null);
  };
  const restoreTest = () => { setFocus(false); setPanel(null); editor.setEnabled(false); setTestDisplay('compact'); };
  const paused = demo ? demoPaused : managedRuntime ? !!runtime?.paused : pose?.state === 'paused';
  const pauseAction = paused ? uiText("继续", "Resume") : uiText("暂停", "Pause");
  const pauseLabel = `${pauseAction} ${selected}`;
  const pauseDisabled = !demo && (managedRuntime ? !runtime?.togglePause
    : !selectedFresh || busy || !['running', 'paused'].includes(pose?.state ?? ''));
  const editLabel = editor.enabled ? uiText("完成编辑", "Finish Edit") : uiText("编辑场景", "Edit scene");
  const focusLabel = focus ? uiText("退出专注", "Exit Focus") : uiText("专注", "Focus.");
  const toggleFocus = () => setFocus(value => !value);
  const toolbar = <div className={`scene-toolbar ${toolbarHost ? 'scene-toolbar-embedded' : ''}`}>
      <div className="scene-breadcrumb"><button onClick={onClose} title={uiText("返回模型编辑", "Return Model Editor")} aria-label={uiText("返回模型编辑", "Return Model Editor")}>←</button><strong>{uiText("飞行视景", "Flight Scene")}</strong></div>
      <select className="scene-aircraft-select" aria-label={uiText("选择视景飞行器", "Select the visual vehicle.")} title={`${selected} · ${selectedModel || uiText("等待飞机", "Wait for the plane.")}`} value={selected} onChange={event => setSelected(event.target.value)}>
        {!ids.includes(selected) && <option value={selected}>{selected}{uiText(" · 等待飞机", " • Waiting for aircraft")}</option>}
        {ids.map(id => <option key={id} value={id}>{id} · {modelFor(id)}</option>)}
      </select>
      <SceneLibraryMenu library={library} disabled={editor.busy || !!mcpSceneLoad || testRunning} />
      {w6Live && <button className="scene-action" disabled={w6Run === 'running'} onClick={() => void startW6()}>
        {w6Run === 'running' ? uiText('W6 仿真中', 'Running W6') : uiText('运行 W6', 'Run W6')}
      </button>}
      <div className="scene-toolbar-right">
        <button className={`scene-action ${editor.enabled ? 'active' : ''}`} aria-pressed={editor.enabled} disabled={library.busy} onClick={editScene}>{editLabel}</button>
        <button className="scene-action scene-focus-toggle" aria-pressed={focus} onClick={toggleFocus}><SceneIcon name="focus" />{focusLabel}</button>
        <details className="scene-more" onClick={event => { if ((event.target as Element).closest('button')) event.currentTarget.open = false; }}><summary aria-label={uiText("更多视景操作", "More View Operations")}>⋯</summary><div>
          <button className="scene-more-pause-action" disabled={pauseDisabled} onClick={command}>{pauseLabel}</button>
          <button className="scene-more-compact-action" aria-pressed={editor.enabled} onClick={editScene}>{editLabel}</button>
          <button className="scene-more-compact-action" aria-pressed={focus} onClick={toggleFocus}>{focusLabel}</button>
          <button onClick={() => { feed.clearTrails(); setRevision(v => v + 1); }}>{uiText("清除航迹", "Clear the trail.")}</button>
          <button onClick={toggleDemo}>{demo ? uiText("退出演示", "Quit Presentation") : uiText("演示场景", "Presentation scene")}</button>
          <button onClick={e => { e.currentTarget.closest('details')?.removeAttribute('open'); setGrasp(true); }}>{uiText("F450 · PX4 抓取回放", "F450 · PX4 grasp replay")}</button>
          <button onClick={() => togglePanel('settings')}>{uiText("视图设置", "View Settings")}</button>
          <button onClick={() => openInstruments()}>{uiText("自定义数值与 HUD", "Custom Values and HUD")}</button>
        </div></details>
      </div>
    </div>;
  return <div className={`flight-scene flight-scene-immersive ${focus ? 'scene-focus' : ''}`} data-testid="flight-scene" data-mode={demo ? 'demo' : 'live'}>
    {toolbarHost ? createPortal(toolbar, toolbarHost) : toolbar}
    {active && grasp && createPortal(<Suspense fallback={null}>
      <GraspScene playback onClose={() => setGrasp(false)} />
    </Suspense>, document.body)}
    {error && <div className="scene-error" role="alert">{error}<button onClick={() => setError('')}>{uiText("关闭", "Close")}</button></div>}
    {storageError && <div className="scene-error" role="status">{uiText('本机存储不可用，显示设置仅在当前窗口保留。', 'Local storage is unavailable. Display settings will be kept in this window.')}</div>}
    <div className={`scene-layout ${rightOpen && (display.pinned || editor.enabled || panel === 'instruments') ? 'scene-panel-docked' : ''}`}>
      <nav className="scene-tool-rail" aria-label={uiText("视景工具", "View Tool")}>
        <button aria-label={uiText("飞行器列表", "List of aircraft")} aria-pressed={panel === 'aircraft'} onClick={() => togglePanel('aircraft')}><SceneIcon name="plane" /><span>{uiText("飞机", "Aircraft")}</span></button>
        <button aria-label={uiText("场景图层", "Scene layer")} aria-pressed={panel === 'layers'} onClick={() => togglePanel('layers')}><SceneIcon name="layers" /><span>{uiText("图层", "Layer")}</span></button>
        <button aria-label={editor.enabled ? uiText("场景属性", "Scenario Properties") : uiText("飞行遥测", "Flight telemetry")} aria-pressed={panel === 'telemetry' || panel === 'editor'} onClick={() => togglePanel(editor.enabled ? 'editor' : 'telemetry')}><SceneIcon name="gauge" /><span>{editor.enabled ? uiText("属性", "Properties") : uiText("遥测", "Telemetry")}</span></button>
        <button aria-label={uiText("姿态趋势", "Posture trends")} aria-pressed={display.trend} disabled={editor.enabled} onClick={toggleTrend}><SceneIcon name="chart" /><span>{uiText("趋势", "Trends")}</span></button>
        <button className="scene-test-tool" aria-label={testVisible ? uiText("隐藏仿真测试", "Hide Simulation Test") : uiText("显示仿真测试", "Show simulation tests")} aria-pressed={testVisible} onClick={() => testVisible ? setTestDisplay('hidden') : restoreTest()}><SceneIcon name="test" /><span>{uiText("测试", "Test")}</span>{testRunning && <i />}</button>
        <button aria-label={uiText("视图设置", "View Settings")} aria-pressed={panel === 'settings'} onClick={() => togglePanel('settings')}><SceneIcon name="settings" /><span>{uiText("设置", "Settings")}</span></button>
      </nav>
      <aside className="scene-sidebar" hidden={focus || !sidebarOpen}><header><strong>{sidebarTitle}</strong><button className="scene-panel-close" aria-label={uiText("收起侧栏", "Close Sidebar")} onClick={() => setPanel(null)}><SceneIcon name="close" /></button></header>
        <div hidden={panel !== 'aircraft'}>
        <div className="scene-aircraft-list">{ids.length ? ids.map(id => {
          const item = feed.aircraft.get(id)?.latest;
          return <button key={id} data-aircraft={id} title={modelFor(id)} className={selected === id ? 'selected' : ''} onClick={() => setSelected(id)} aria-pressed={selected === id}>
            <i className={`scene-dot ${(selected === id ? stateActive : fresh(item, now)) ? 'online' : ''}`} /><span><b>{id} · {modelFor(id)}</b><small>{selected === id ? state : fresh(item, now) ? uiText("实时遥测", "Real-time telemetry") : uiText("等待数据", "Waiting for data")}</small></span><em style={{ background: color(id) }} />
          </button>;
        }) : <p className="scene-muted">{uiText("尚无飞行器数据", "We don't have flight data.")}</p>}</div>
        </div><div hidden={panel !== 'layers'}>
        <SceneLayerControls layers={layers} onChange={changeLayer} />
        <WindStatus pose={pose} instance={selected} demo={demo} now={now} />
        <details className="scene-resource-info"><summary>{uiText("环境与资源信息", "Information on environment and resources")}</summary><div className="scene-environment"><strong>{uiText("△ 离线试验场", "Offline Test Range")}</strong><span>{ground === null ? uiText("参考平面 · 地面高程未知", "Reference plane. Land height unknown") : uiText("地面海拔 {0} m", "Surface altitude {0} m", format(ground))}</span><small>{editor.document.georeference ? uiText("固定场景基准 {0} m", "Fixed scene base {0} m", format(editor.document.georeference.altitude)) : uiText("场景尚未固定地理基准", "The scene is not yet geographically benchmarked.")}</small><small>{uiText("场景比例 1 m / 单位", "Scene ratio 1 m/ unit")}</small><small>{uiText("场景素材：Poly Haven · CC0", "Site material: Poly Haven CC0")}</small>
          {editor.document.objects.some(object => object.builtin === 'f35') && <small>F-35A：<a href="https://sketchfab.com/3d-models/f-35a-lightning-ii-a06d6113cfb44a0aa7b8f17106aca9c4" target="_blank" rel="noreferrer">shangus930</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>{uiText(" · 已转换为静态模型", " • Converted to static models")}</small>}
        </div></details></div>
        <div className="scene-view-settings" hidden={panel !== 'settings'}>
          <label className="scene-view-check"><input type="checkbox" checked={display.numbers} onChange={event => setDisplay(current => ({ ...current, numbers: event.target.checked }))} />{uiText("显示数值信息条", "Show Numeric Info Bars")}</label>
          <label className="scene-view-check"><input type="checkbox" checked={display.hud} onChange={event => setDisplay(current => ({ ...current, hud: event.target.checked }))} />{uiText("显示圆形 HUD", "Show circle HUD")}</label>
          <label className="scene-view-check"><input type="checkbox" checked={display.minimap} onChange={event => setDisplay(current => ({ ...current, minimap: event.target.checked }))} />{uiText("显示小地图", "Show small maps")}</label>
          <button className="scene-action" onClick={() => openInstruments()}>{uiText("自定义数值与 HUD", "Custom Values and HUD")}</button>
          <details><summary>{uiText("参考地面与场景原点", "Reference ground and scene sites")}</summary><label>{uiText("参考地面海拔 / m", "Reference Earth Altitude / m")}<input aria-label={uiText("参考地面海拔", "Reference to Earth Altitude")} type="number" placeholder={uiText("使用遥测地面", "Use telemetric ground")} value={groundAltitude ?? ''} onChange={event => setGroundAltitude(event.target.value === '' || !Number.isFinite(event.target.valueAsNumber) ? null : event.target.valueAsNumber)} /></label>
            <p className="scene-muted">{uiText("未收到地面高程时显示参考平面，离地高度留空。", "The reference plane is displayed when no ground altitude is received and the altitude is left empty.")}</p><button className="scene-action" disabled={!pose || !!editor.document.georeference} onClick={() => { feed.recenter(selected); setCameraVersion(v => v + 1); }}>{uiText("以所选飞机重设场景原点", "Reset the scene with the selected aircraft")}</button></details>
        </div>
        {panel === 'camera' && <ThirdPersonSettings camera={display.thirdPerson}
          onChange={settings => setDisplay(current => ({ ...current, thirdPerson: { ...current.thirdPerson, ...settings } }))} />}
      </aside>
      <main className="scene-main"><div className="scene-viewport">
        <SceneBoundary resetKey={cameraVersion}>{visible && <FlightSceneCanvas feed={feed} selected={selected} onSelect={setSelected} mode={w6Live && viewMode === 'free' ? 'follow' : viewMode} layers={layers} onFps={setFps} groundAltitude={groundPlane.current.altitude}
          localBench={!!benchOrigin} alignGroundStarts={active && !demo} selectedModelGround={modelOrigin.origin?.altitude ?? groundAltitude ?? undefined} cameraVersion={cameraVersion} editor={viewportEditor}
          sensorMounts={sensorMounts} thirdPerson={display.thirdPerson}
          sensorAlignedInstance={library.matches && (sensorMounts?.camera || sensorMounts?.mid360) ? selected : undefined}
          hiddenRoof={library.view.roofHidden ? library.entry?.roof : undefined} />}</SceneBoundary>
        {platformEnabled && <div style={{ position: 'absolute', left: 12, top: 48, color: '#d4e9ed', background: '#17303cdd', padding: '6px 10px', borderRadius: 5, fontSize: 12 }} role="status">{uiText("移动平台 · ", "Mobile platform ")}{!platformChannelsAvailable ? uiText("订阅通道不足，请减少观察信号", "Insufficient subscription channel, reduce observation signal") : pose?.platform ? (propertyAgeMs(pose.platform.sampleAt, now) ?? Infinity) < STALE_MS ? uiText("仿真遥测", "Simulation of telemetry") : uiText("数据已过期 · 保持最后位姿", "The data is out of date. Keep the last position.") : uiText("等待完整位姿和尺寸", "Waiting for full position and size")} · Kenney CC0</div>}
        {pose?.armGeometry?.layoutMissing && <div className="scene-stale" role="status">{uiText("本机缺少该装配版本，当前显示参考机架", "Local layout missing. Showing the reference frame.")}</div>}
        <div className="scene-viewport-caption">◉ {viewCaption} <span>{selected} · {selectedModel || uiText("等待数据", "Waiting for data")}</span></div>
        {w6Live && <div className="scene-stale" role="status">
          {w6Error || (w6Run === 'finished' ? uiText('W6 已完成 20 秒 UDP 回环仿真', 'W6 UDP loopback run complete')
            : uiText('W6 · JSBSim/MuJoCo · PX4 UDP 回环', 'W6 · JSBSim/MuJoCo · PX4 UDP loopback'))}
        </div>}
        <div className="scene-viewport-tools"><span>N ↑</span><button title={uiText("重新定位相机", "Reposition camera")} aria-label={uiText("重新定位相机", "Reposition camera")} onClick={() => setCameraVersion(v => v + 1)}>◎</button></div>
        <SceneFlightTestPanel hidden={!testVisible} selected={selected} model={selectedModel} onSelectInstance={setSelected} />
        {!feed.aircraft.size && !editor.enabled && !editor.document.objects.some(object => object.assetId) && <div className="scene-empty"><span>{uiText("飞行视景已就绪", "Flight Scene Ready")}</span><p>{uiText("连接仿真机后显示实时飞机与航迹", "Show real-time aircraft and tracks after connecting to a simulator")}</p><button onClick={toggleDemo}>{uiText("浏览演示场景 →", "Browse for presentations")}</button></div>}
        {!demo && isXcd20(selectedModel) && selectedFresh && pose?.platformEnabled === undefined && <div className="scene-stale" role="status">
          {pose?.platformAvailable === false ? uiText('当前 XCD20 实例未提供移动平台属性', 'This XCD20 instance reports no moving platform property')
            : uiText('等待读取 XCD20 移动平台状态', 'Waiting for the XCD20 platform status')}
        </div>}
        {pose && !selectedFresh && <div className="scene-stale" role="status">
          {runtime ? uiText('实例 {0} · {1}。', 'Instance {0} · {1}. ', selected, runtime.label) : `${selected} · `}
          {uiText('位姿遥测已过期，视景显示最后位姿。', 'Pose telemetry is stale. Showing the last pose.')}
        </div>}
        <details className="scene-camera-select">
          <summary><SceneIcon name="camera" />{cameraLabel(viewMode)}<SceneIcon name="chevron" /></summary>
          <div className="scene-camera-tabs" aria-label={uiText('相机视角', 'Camera Perspective')}>
            {cameraModes.map(([key, zh, en]) => <button key={key} type="button" disabled={editor.enabled && key !== 'free'}
              aria-pressed={viewMode === key} className={viewMode === key ? 'active' : ''}
              onClick={event => selectCamera(key, event.currentTarget)}>{uiText(zh, en)}</button>)}
            <button type="button" className="scene-camera-configure" disabled={editor.enabled} onClick={event => {
              selectCamera('third-person', event.currentTarget);
              setPanel('camera');
            }}>{cameraSettingsLabel}</button>
          </div>
        </details>
        <button className="scene-minimap-toggle" aria-label={uiText("切换小地图", "Switch Small Maps")} aria-pressed={display.minimap} onClick={() => setDisplay(current => ({ ...current, minimap: !current.minimap }))}><SceneIcon name="map" /><span>{uiText("小地图", "Small Map")}</span></button>
        {display.minimap && <MiniMap feed={feed} selected={selected} onSelect={setSelected} />}
        {!editor.enabled && <div className={`scene-instruments ${display.hud ? 'with-hud' : ''}`}>
          {display.numbers && <SceneValueGrid layout={display.values} pose={pose} ground={ground} now={now} demo={demo} editing={panel === 'instruments'} selected={valueSelected}
            onSelect={index => openInstruments(false, index)} onConfigure={() => panel === 'instruments' ? setPanel(null) : openInstruments()}
            onMove={(from, to) => { setDisplay(current => { const cells = [...current.values.cells]; [cells[from], cells[to]] = [cells[to], cells[from]]; return { ...current, values: { ...current.values, cells } }; }); setValueSelected(to); }} />}
          {display.hud && <CircularSceneHud pose={pose} noseUp={display.noseUp} now={now} onConfigure={() => openInstruments(true)} />}
        </div>}
      </div>{display.trend && !editor.enabled && !focus && <div className="scene-trend-drawer"><button className="scene-trend-close" aria-label={uiText("收起姿态趋势", "Putting aside posturing trends")} onClick={() => setDisplay(current => ({ ...current, trend: false }))}><SceneIcon name="chevron" /></button><Trend history={entry?.history ?? []} selected={selected} /></div>}</main>
      {panel === 'instruments' && !focus && <SceneInstrumentSettings display={display} selected={valueSelected} onSelected={setValueSelected} onChange={setDisplay} onClose={() => setPanel(null)} unavailableKeys={unavailableKeys} initialHud={hudSettings} />}
      {editor.enabled ? <div className="scene-editor-container" hidden={focus || panel !== 'editor'}><SceneEditorPanel model={selectedModel} modelOrigin={demo ? undefined : modelOrigin} sceneLoaded={selectedFresh && (propertyAgeMs(pose?.sceneStatusSampleAt) ?? Infinity) < 2000 ? pose?.sceneLoaded ?? null : null} sceneRevision={pose?.sceneRevision ?? null} sceneContacts={pose?.sceneContacts ?? null} editor={viewportEditor} groundAltitude={ground} onSceneFile={library.importFile} onCollapse={() => setPanel(null)}
        libraryInstall={library.board?.supported ? { enabled: library.canInstall && !library.installed, run: () => library.synchronize(false), message: library.message, error: library.error } : undefined}
        airframeGroundCorrection={platformEnabled ? undefined : entry?.visualGroundCorrectionM} platformEnabled={platformEnabled} /></div> : <aside className="scene-inspector scene-telemetry-inspector" hidden={focus || panel !== 'telemetry'}><header><strong>{selected} · {selectedModel || uiText("未选择", "None selected")}</strong><span className={selectedFresh ? 'live' : ''}>{demo ? uiText("演示", "Presentation") : selectedFresh ? uiText("实时", "Real time") : uiText("等待", "Wait")}</span><div className="scene-panel-buttons"><button aria-label={uiText("固定遥测面板", "Fixed telemetry panel")} aria-pressed={display.pinned} onClick={() => setDisplay(current => ({ ...current, pinned: !current.pinned }))}><SceneIcon name="pin" /></button><button aria-label={uiText("收起遥测面板", "Put away the telemetry panel")} onClick={() => setPanel(null)}><SceneIcon name="close" /></button></div></header>
        <section><h3>{uiText("飞行状态", "Flight status")}</h3><div className="scene-metrics">
          <Metric label={uiText("离地高度", "Height from the ground")} value={agl} unit="m" /><Metric label={uiText("地速", "Ground Speed")} value={pose?.speed} unit="m/s" />
          <Metric label={uiText("海拔高度", "Altitude")} value={pose?.altitude} unit="m" /><Metric label={uiText("航向", "Heading")} value={pose?.yaw} unit="°" />
        </div>{ground === null && <p className="scene-muted">{uiText("地面高程未知，可在视图设置中指定。", "The altitude of the ground is unknown and can be specified in the view settings.")}</p>}</section>
        <section><h3>{uiText("地图碰撞", "Map collision")}</h3><p className="scene-muted">{!selectedFresh || (propertyAgeMs(pose?.sceneStatusSampleAt) ?? Infinity) >= 2000 ? uiText("状态未知 / 数据过期", "Unknown / Expiry") : pose?.sceneLoaded === 1 ? uiText("已加载版本 {0} · 接触 {1}", "{0}. Contact {1}.", pose.sceneRevision ?? uiText("未知", "Unknown"), pose.sceneContacts ?? uiText("未知", "Unknown")) : pose?.sceneLoaded === -1 ? uiText("地图加载失败", "Map Load Failed") : uiText("未加载碰撞地图", "Unmounted collision maps")}</p></section>
        <section><h3>{uiText("姿态", "Attitude")}</h3><div className="scene-sampling-status scene-pose-status" data-source={pose?.poseSource ?? 'none'}>{!pose ? uiText("等待位姿采样", "Waiting for position sampling") : !selectedFresh ? uiText("保留上次位姿", "Keep Last Position") : pose.poseSource === 'monitor' ? uiText("位姿高速采样", "High-speed position sampling.") : uiText("位姿遥测采样", "Portal telemetry")}<span>{sampleAgeText(pose?.receivedAt, now)}</span></div><div className="scene-attitude">
          <div className="scene-horizon"><div style={{ transform: `rotate(${-(pose?.roll ?? 0)}deg) translateY(${Math.max(-25, Math.min(25, pose?.pitch ?? 0))}px)` }} /><i>— · —</i></div>
          <dl><dt>{uiText("横滚", "Roll")}</dt><dd>{format(pose?.roll)}°</dd><dt>{uiText("俯仰", "Pitch")}</dt><dd>{format(pose?.pitch)}°</dd><dt>{uiText("偏航", "Yaw")}</dt><dd>{format(pose?.yaw)}°</dd></dl>
        </div></section>
        {gimbalArms.length > 0 ? <section className="scene-gimbals"><h3>{radialVector
          ? uiText("四组双轴舵机", "Four Two-Axis Servos") : uiText("双轴云台 · 四组共轴桨", "Two-Axis Gimbals · Four Coaxial Rotor Pairs")}</h3>
          {gimbalArms.map((arm, i) => {
            const gimbal = pose?.gimbals[i];
            return <div key={i} className="scene-gimbal-row" data-arm={i}>
              <span>{arm}<small>{radialVector ? `M${i + 1}` : `M${i * 2 + 1} / M${i * 2 + 2}`}</small></span>
              <div><span>{radialVector ? uiText("A 绕机臂 ", "A · Roll ") : uiText("外环 α ", "Outer ring, alpha ")}
                <SampleValue sampleAt={gimbal?.outerSampleAt} now={now}>{format(gimbal?.outer == null ? null : gimbal.outer * 180 / Math.PI)}°</SampleValue></span>
                <span>{radialVector ? uiText("B 前后翻转 ", "B · Tilt ") : uiText("内环 β ", "Inner ring, beta ")}
                <SampleValue sampleAt={gimbal?.innerSampleAt} now={now}>{format(gimbal?.inner == null ? null : gimbal.inner * 180 / Math.PI)}°</SampleValue></span></div>
            </div>;
          })}
          <p className="scene-muted">{radialVector
            ? uiText("蓝色标记随 A 轴转动，橙色标记随 B 轴翻转。灰色角度为上次采样。", "The blue marker follows A, and the amber marker tilts with B. Values in grey are older samples.")
            : uiText("显示模型云台角；灰色为上次采样，未收到的角度显示为空，外形暂用零位。", "Displays a model cloud-top angle; grey is the last sample taken, the non-receivable angle is empty and the outer shape is temporarily zero.")}</p>
        </section> : <section><h3>{/voliro/i.test(pose?.model ?? '') ? uiText("倾转与推力", "Swing and push.") : uiText("执行器状态", "Executor Status")}</h3>
          <div className="scene-sampling-status scene-mechanism-status" data-source={pose?.tiltSource ?? 'none'}>{pose?.tilt == null ? uiText("等待机构属性", "Waiting for institutional attributes") : (propertyAgeMs(pose.tiltSampleAt, now) ?? Infinity) >= STALE_MS ? uiText("保留上次采样", "Keep the last sample") : pose.tiltSource === 'monitor' ? uiText("机构高速采样", "Institutional high-speed sampling") : uiText("属性轮询采样", "Properties Round Sample")}<span>{sampleAgeText(pose?.tiltSampleAt, now)}</span></div>
          <div className="scene-tilt"><span>{uiText("共用倾转角", "Common tipping")}</span><SampleValue sampleAt={pose?.tiltSampleAt} now={now}>{pose?.tilt == null ? '—' : `${format(pose.tilt * 180 / Math.PI)}°`}</SampleValue></div>
          <div className="scene-tilt-track"><i style={{ width: `${Math.min(100, Math.abs(pose?.tilt ?? 0) / Math.PI * 100)}%` }} /></div>
          {(pose?.motors ?? Array<number | null>(rotorCount(selectedModel)).fill(null)).map((value, i) => <div className={`scene-motor ${(propertyAgeMs(pose?.motorSampleAt[i], now) ?? 0) >= STALE_MS ? 'stale' : ''}`} key={i}><span>M{i + 1}</span><div>{value !== null && <i style={{ width: `${Math.min(1, Math.max(0, value)) * 100}%` }} />}</div><SampleValue sampleAt={pose?.motorSampleAt[i]} now={now}>{value === null ? '—' : `${Math.round(value * 100)}%`}</SampleValue></div>)}
          <div className="scene-total"><span>{uiText("合计有符号推力", "Total Signed Thrust")}</span><SampleValue sampleAt={pose?.thrustSampleAt} now={now}>{format(pose?.thrust)} N</SampleValue></div><p className="scene-muted">{uiText("显示实际采样值；灰色数值为上次采样，悬停可查看采样年龄。尚未收到的属性显示为空。", "Displays the actual sample value; the grey value is the last sample, suspended to see the age of the sample. Properties not yet received are shown as empty.")}</p>
        </section>}
        <RotorMetrics pose={pose} model={selectedModel} now={now} />
        <section className="scene-position"><h3>{uiText("位置", "Position")}</h3><span>{uiText("纬度 ", "Latitude ")}<b>{format(pose?.latitude, 7)}°</b></span><span>{uiText("经度 ", "Longitude ")}<b>{format(pose?.longitude, 7)}°</b></span><span>{uiText("垂直速度 ", "Vertical speed ")}<b>{format(pose?.verticalSpeed)} m/s</b></span></section>
      </aside>}
    </div>
    <footer className="scene-status">
      <span className="scene-status-link"><i className={`scene-dot ${online ? 'online' : ''}`} />{demo ? uiText("演示模式", "Presentation Mode") : online ? uiText("正在接收仿真数据", "Receiving simulation data") : uiText("等待仿真遥测", "Waiting for telemetry")}</span>
      <span className="scene-status-metric">{uiText("位姿 ", "Position ")}<b className="scene-status-reading">{format(hz, 0)} Hz</b></span>
      <span className="scene-status-metric scene-status-detail">{uiText("渲染 ", "Render ")}<b className="scene-status-reading">{visible ? fps : 0} FPS</b></span>
      <span className="scene-status-metric scene-status-detail">{uiText("数据年龄 ", "Data age ")}<b className="scene-status-reading scene-status-age" title={poseAgeText}>{poseAgeText}</b></span>
      <span className="scene-status-metric scene-status-detail"><b>{online} / {ids.length}</b>{uiText(" 在线", " Online")}</span>
      {px4StatusRef && <div className="scene-px4-status-host" ref={px4StatusRef} />}
      {!demo && !editor.enabled && <HoverAssessmentStatus selected={selected} running={selectedFresh && pose?.state === 'running'} />}
      <SceneFlightTestStatus hidden={!testVisible} onRestore={restoreTest} />
      <small className="scene-status-detail">{demo ? uiText("演示数据 · 不控制仿真机", "• Uncontrolled simulator.") : uiText("实时视景 · 本地资源", "Real time view. Local resources.")}</small>
      <button aria-pressed={display.trend} disabled={editor.enabled} onClick={toggleTrend}>{uiText("姿态趋势 ", "Posture trends")}<SceneIcon name="chevron" /></button>
    </footer>
  </div>;
}

function sampleAgeText(sampleAt: number | null | undefined, now: number) {
  const age = propertyAgeMs(sampleAt, now);
  return age === null ? uiText("未收到采样", "No Sample Received") : age < 1000 ? uiText("{0} ms 前", "{0} ms ago", Math.round(age)) : uiText("{0} s 前", "{0} s ago", (age / 1000).toFixed(1));
}
function SampleValue({ children, sampleAt, now }: { children: ReactNode; sampleAt: number | null | undefined; now: number }) {
  const age = propertyAgeMs(sampleAt, now);
  return <b className={age !== null && age >= STALE_MS ? 'scene-value-stale' : undefined} title={age === null ? uiText("尚未收到实际采样", "No actual sampling has yet been received") : uiText("实际采样于 {0}", "Actual sampled at {0}", sampleAgeText(sampleAt, now))}>{children}</b>;
}

function Metric({ label, value, unit }: { label: string; value: number | null | undefined; unit: string }) {
  return <div><span>{label}</span><strong>{format(value)}<small>{unit}</small></strong></div>;
}

function RotorMetrics({ pose, model, now }: { pose: ScenePose | undefined; model: string; now: number }) {
  if (isWorkshopW6(model)) return <section className="scene-rpm">
    <h3>{uiText("轮足机器人", "Wheel-legged robot")}</h3>
    <Metric label={uiText("腿长", "Leg length")} value={pose?.w6?.legMm} unit="mm" />
    {[uiText("左轮角度", "Left wheel"), uiText("右轮角度", "Right wheel")].map((label, i) =>
      <div className="scene-rpm-row" key={i}><span>{label}</span><div>
        <SampleValue sampleAt={pose?.w6?.sampleAt[i]} now={now}>{format(pose?.w6?.wheels[i])}</SampleValue>
        <small>rad</small></div></div>)}
  </section>;
  const labels = { model: uiText("JSBSim RPM 状态", "JSBSim RPM Status"), bench: uiText("台架估算 · 非模型 RPM", "No model RPM."), visual: uiText("旋转示意 · 未提供 RPM", "Rotation Icon No RPM provided"), none: uiText("未提供模型 RPM", "No model provided RPM") };
  return <section className="scene-rpm"><h3>{uiText("螺旋桨转速", "Propeller RPM")}</h3>
    {Array.from({ length: rotorCount(model) }, (_, index) => {
      const reading = pose ? rotorReading(pose, index, now) : null;
      const source = reading?.source ?? 'none';
      return <div className="scene-rpm-row" key={index} data-rotor={index} data-source={source}>
        <span>{rotorLabel(model, index)}<small>{labels[source]}{source === 'model' && /voliro/i.test(model) && index >= 4 && pose?.rpmModelVersion != null && pose.rpmTailCalibrated !== true ? uiText(" · 未标定", " • Unmarked") : ''}</small></span>
        <div><SampleValue sampleAt={reading?.sampleAt} now={now}>{reading?.rpm != null ? `${source === 'bench' ? '≈ ' : ''}${format(reading.rpm, 0)}` : source === 'visual' ? uiText("随输出", "Follow Output") : '—'}</SampleValue>{reading?.rpm != null && <small>RPM</small>}</div>
      </div>;
    })}
    <p className="scene-muted">{pose?.rpmModelVersion != null ? uiText("读取 JSBSim 独立转速。M5、M6 使用单向电机模型，尾桨负载待标定。", "Independent JSBSim rotor speeds. M5 and M6 use one-way motor models with estimated propeller loads.") : /voliro/i.test(model) ? uiText("尚未收到模型 RPM；≈ 为台架估算，尾桨仅旋转示意。", "Model RPM is unavailable. ≈ marks a bench estimate. Tail rotor rotation is illustrative.") : uiText("显示 JSBSim 螺旋桨 RPM；未提供的转速留空。", "Displays JSBSim propeller RPM; unprovided rotation speed left empty.")}{uiText(" 动画作可视化降速，RPM 数值保持原值。", " Animation can be visualized at speeds, and RPM values remain original.")}</p>
  </section>;
}
