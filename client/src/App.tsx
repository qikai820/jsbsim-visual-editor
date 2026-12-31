import { modelStorage } from './utils/modelStorage';
import { uiText, useLanguage } from './i18n';
import { useState, useCallback, useEffect, useRef, useMemo, Component, type ReactNode, Suspense, lazy } from 'react';
import { disabledDependencies } from './utils/disabledGraph';
import { ReactFlowProvider } from '@xyflow/react';
import { shallow } from 'zustand/shallow';
import Toolbar from './components/Toolbar';
import type { JsbsimLogSink, JsbsimMessage } from './components/JsbsimConsole';
import type { SceneRuntimeStatus } from './components/SimMenu';
import RuntimeTuningPanel from './components/RuntimeTuningPanel';
import XmlDiagnosticDialog from './components/XmlDiagnosticDialog';
import Palette from './components/Palette';
import Canvas from './components/Canvas';
import PropertyPanel from './components/PropertyPanel';
import FileManager from './components/FileManager';
import ModuleExpressionCanvas from './components/expression/ModuleExpressionCanvas';
import Airplane3DViewer from './components/Airplane3DViewer';
import FlightHud from './components/FlightHud';
import LogCenter from './components/LogCenter';
import MultiSimPanel from './components/MultiSimPanel';
import { useSimSocket, type Telemetry } from './sim/useSimSocket';
import { decodeHudLayout, decodeHudPosition, HUD_LAYOUT_KEY, hudMonitorKeys, loadHudLayout, loadHudPosition } from './sim/flightHud';
import { resolveNodeOwnedPath, useFlowStore } from './store/flowStore';
import { cachedEditBaseline, editBaselineFor } from './utils/modelChanges';
import type { ComponentType } from './types';
import './App.css';
import './components/EditorToolbar.css';
import './components/monitor/monitor.css';
import ScopeWindow from './components/monitor/ScopeWindow';
import { useSignalMonitor } from './sim/useSignalMonitor';
import { useFlightTestStore, testIsActive } from './flight-test/session';
import type { McpSceneLoad, McpSceneLoader, McpSceneResult } from './flight-test/mcp';
import type { WorkshopMcpHandler } from './workshop/mcp';
import type { BindWorkshop } from './workshop/slots';
import type { Trial } from './workshop/f450/assembly';
import { xcd20ObservationKeys } from './flight-test/xcd20Monitor';
import { sceneMonitorPlan, type SceneMonitorTarget } from './sim/sceneSignals';
import { useSignalMonitorStore } from './store/signalMonitorStore';
import { getLocalSimulator, initializeSimulatorTransport, isTauri, listenJsbsimLog, simConsoleRead, simGetStatus, simInstanceControl, simInstanceSnapshot, simSyncTime, type SimInstanceSummary } from './utils/tauriApi';
import { networkLogUpdate } from './sim/nshLog';
import { systemCanvasChannels, splitSystemCanvasChannels } from './utils/systemSignalCanvas';
import { extractOutputSignal, type ChannelItem } from './utils/signalGraph';
import { systemPropertyDefinitions } from './utils/sensorPrecision';
import { aeroCoefficientsToChannels, channelsToAeroCoefficients, mergeAeroLayout, replaceAeroAxisCoefficients,
  type StoredAeroCoefficient } from './utils/aeroCanvas';
import { installDialogDragging } from './utils/dialogDragging';
import { defaultFleetSlots, fleetNetwork, usbConflict, fleetSlotIds, FLEET_SLOT_BINDINGS_KEY, normalizeFleetInitialOverrides, normalizeFleetNetworkOverrides, normalizeFleetSlots, readFleetSlotBindings, type FleetInitialOverrides, type FleetNetworkOverrides, type FleetModelGroup } from './utils/fleetModelGroups';
import { INSTANCE_FRESH_MS } from './utils/fleetInstanceStatus';
import { readCanvasClipboard, writeCanvasClipboard, type CanvasClipboardCommands } from './utils/canvasClipboard';

import { useUrdfSession } from './urdf/session';
const UrdfEditor = lazy(() => import('./urdf/UrdfEditor'));
const UrdfFlightScene = lazy(() => import('./urdf/UrdfFlightScene'));
const WorkshopHost = lazy(() => import('./workshop/WorkshopHost'));
const FlightScene = lazy(() => import('./components/flight-scene/FlightScene'));

function sameHistoryValue(previous: unknown, next: unknown): boolean {
  return previous === next || JSON.stringify(previous) === JSON.stringify(next);
}

function sameHistoryList<T>(previous: readonly T[], next: readonly T[], equal: (a: T, b: T) => boolean = sameHistoryValue): boolean {
  return previous === next || (previous.length === next.length &&
    previous.every((entry, index) => equal(entry, next[index])));
}

function sameGraphEntry<T extends { selected?: boolean }>(previous: T, next: T): boolean {
  if (previous === next) return true;
  const { selected: _oldSelection, ...oldContent } = previous;
  const { selected: _newSelection, ...newContent } = next;
  return shallow(oldContent, newContent) || sameHistoryValue(oldContent, newContent);
}

// Check WebGL before loading Three.js - must actually work, not just exist
function checkWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
    if (!gl) return false;
    // Verify the context is actually functional
    const glCtx = gl as WebGLRenderingContext;
    glCtx.clearColor(0, 0, 0, 0);
    glCtx.clear(glCtx.COLOR_BUFFER_BIT);
    // Check for essential extensions/capabilities
    const maxTexSize = glCtx.getParameter(glCtx.MAX_TEXTURE_SIZE);
    return maxTexSize > 0 && maxTexSize < 100000;
  } catch { return false; }
}

function parseAeroCoefficients(raw: string): StoredAeroCoefficient[] {
  try {
    const coefficients = JSON.parse(raw);
    return Array.isArray(coefficients) ? coefficients : [];
  } catch { return []; }
}

function findPropertyProducer(signal: string): { moduleId: string; componentId: string; label: string } | null {
  const matches: { moduleId: string; componentId: string; label: string }[] = [];
  for (const node of useFlowStore.getState().nodes) {
    if (node.data.componentType !== 'system' && node.data.componentType !== 'flight_control') continue;
    let channels: any[];
    try { channels = JSON.parse(node.data.params.channels || '[]'); }
    catch { continue; }
    if (!Array.isArray(channels)) continue;
    channels.forEach((channel, ci) => (channel.items || []).forEach((item: ChannelItem, ii: number) => {
      if ((item.type === 'function' || item.type === 'fcs_function') &&
          extractOutputSignal(item) === signal) {
        matches.push({
          moduleId: node.id,
          componentId: `c-${ci}-${ii}`,
          label: String(node.data.label || node.data.params.name || channel.name || uiText('系统', 'System')),
        });
      }
    }));
  }
  return matches.length === 1 ? matches[0] : null;
}

// Global error boundary
class GlobalErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; error: string }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, error: '' };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error: error.message };
  }
  componentDidCatch(error: Error, info: any) {
    console.error('[GlobalError]', error, info.componentStack);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: '100vw', height: '100vh', background: 'var(--bg-primary, #f5f7fa)', fontFamily: 'sans-serif' }}>
          <div style={{ textAlign: 'center', padding: 40, background: 'var(--bg-secondary, #fff)',
            borderRadius: 12, boxShadow: '0 4px 20px rgba(0,0,0,0.1)', maxWidth: 500 }}>
            <div style={{ fontSize: 48, marginBottom: 16 }}>⚠️</div>
            <h2 style={{ color: 'var(--text-primary, #1a2332)', marginBottom: 8, fontSize: 18 }}>{uiText("应用发生错误", "Application error")}</h2>
            <p style={{ color: 'var(--text-secondary, #6b7b8d)', fontSize: 13, marginBottom: 16, lineHeight: 1.5 }}>
              {this.state.error}
            </p>
            <button onClick={() => { this.setState({ hasError: false, error: '' }); window.location.reload(); }}
              style={{ padding: '10px 24px', background: '#3b82f6', color: '#fff', border: 'none',
                borderRadius: 8, cursor: 'pointer', fontSize: 14, fontWeight: 500 }}>{uiText("刷新页面", "Reload")}</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// Safety boundary: catches Three.js crashes and auto-closes the 3D viewer
class Viewer3DSafety extends Component<{ children: ReactNode; onClose: () => void }, { hasError: boolean; error: string }> {
  constructor(props: { children: ReactNode; onClose: () => void }) {
    super(props);
    this.state = { hasError: false, error: '' };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error: error.message };
  }
  componentDidCatch(error: Error) {
    console.error('[3D Viewer Error]', error);
    // Auto-close after a brief delay so user sees the error
    setTimeout(() => this.props.onClose(), 100);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="viewer3d-overlay" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ textAlign: 'center', color: '#fff', padding: 40, maxWidth: 400 }}>
            <div style={{ fontSize: 48, marginBottom: 16 }}>⚠️</div>
            <h2 style={{ marginBottom: 8 }}>{uiText("3D 渲染失败", "3D rendering failed")}</h2>
            <p style={{ color: '#aaa', marginBottom: 20, fontSize: 13 }}>{this.state.error}</p>
            <p style={{ color: '#888', marginBottom: 20, fontSize: 12 }}>{uiText("可能原因：浏览器不支持 WebGL、显卡驱动过旧、或运行在远程/虚拟环境中", "Check WebGL support, your graphics driver, and whether the app is running in a remote session or virtual machine.")}</p>
            <button onClick={this.props.onClose} style={{
              padding: '10px 24px', background: '#3b82f6', color: '#fff',
              border: 'none', borderRadius: 8, cursor: 'pointer', fontSize: 14,
            }}>{uiText("← 返回编辑器", "← Back to Editor")}</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const INITIAL_OVERRIDE_KEY = 'jsbsim-multi-initial-overrides-v1';
const NETWORK_OVERRIDE_KEY = 'jsbsim-multi-network-overrides-v1';
const EDITOR_INSTANCE_KEY = 'jsbsim-editor-instance';
function savedInitialOverrides(): FleetInitialOverrides {
  try { return normalizeFleetInitialOverrides(JSON.parse(modelStorage.getItem(INITIAL_OVERRIDE_KEY) || '{}')); }
  catch { return {}; }
}
function savedNetworkOverrides(key: string): FleetNetworkOverrides {
  try { return normalizeFleetNetworkOverrides(JSON.parse(modelStorage.getItem(key) || '{}')); }
  catch { return {}; }
}
function AppContent({ localHil }: { localHil?: 'bundled' | 'custom' }) {
  // A board's /dev/ttyACM0 and the computer's /dev/ttyACM0 are different devices.
  const networkKey = localHil ? NETWORK_OVERRIDE_KEY + '-pc-' + localHil : NETWORK_OVERRIDE_KEY;
  const { isZh } = useLanguage();
  useEffect(installDialogDragging, []);
  const selectedNodeId = useFlowStore(state => state.selectedNodeId);
  const modelNodes = useFlowStore(state => state.nodes);
  const modelName = useFlowStore(state => state.aircraft.name);
  const focusedNode = useFlowStore(s => s.nodes.find(node => node.id === s.focusedNodeId));
  const focusedModule = focusedNode && ['system', 'flight_control', 'aero_coefficients'].includes(focusedNode.data.componentType) ? focusedNode : null;
  const xmlEditBaseline = useFlowStore(state => state.xmlEditBaseline);
  const moduleDependencies = useMemo(() => disabledDependencies(modelNodes), [modelNodes]);
  const editingSubFileId = useFlowStore(state => state.editingSubFileId);
  const [showJsbsimLog, setShowJsbsimLog] = useState(false);
  const [jsbsimLog, setJsbsimLog] = useState<{ messages: JsbsimMessage[]; latestId: number; viewedThrough: number }>({
    messages: [], latestId: 0, viewedThrough: 0,
  });
  const appendJsbsimMessages = useCallback((entries: JsbsimMessage['entry'][]) => {
    const receivedAt = Date.now();
    setJsbsimLog(current => {
      const messages = entries.map((entry, index) => ({ id: current.latestId + index + 1, receivedAt, entry }));
      return { ...current, latestId: current.latestId + entries.length, messages: [...current.messages, ...messages].slice(-500) };
    });
  }, []);
  const addJsbsimMessage = useCallback<JsbsimLogSink>(entry => appendJsbsimMessages([entry]), [appendJsbsimMessages]);
  const markJsbsimViewed = useCallback((id: number) => {
    setJsbsimLog(current => id > current.viewedThrough ? { ...current, viewedThrough: id } : current);
  }, []);
  const [showNshPrints, setShowNshPrints] = useState(() => modelStorage.getItem('jsbsim-log-show-nsh') === 'true');
  const [nshReadError, setNshReadError] = useState('');
  const changeNshPrints = useCallback((enabled: boolean) => {
    setShowNshPrints(enabled);
    setNshReadError('');
    modelStorage.setItem('jsbsim-log-show-nsh', String(enabled));
  }, []);
  const nshCursor = useRef(0);
  const nshNetworkSnapshot = useRef<{ host: string; snapshot: string }>();
  const [dragType, setDragType] = useState<ComponentType | null>(null);
  const [paletteCollapsed, setPaletteCollapsed] = useState(() => modelStorage.getItem('jsbsim-palette-collapsed') === 'true');
  const [paletteWidth, setPaletteWidth] = useState(() => Number(modelStorage.getItem('jsbsim-palette-width') || 250));
  const paletteResize = useRef<{ x: number; width: number } | null>(null);
  const [show3D, setShow3D] = useState(false);
  const [showLogCenter, setShowLogCenter] = useState(false);
  const [hudPos, setHudPos] = useState(loadHudPosition);
  const [hudLayout, setHudLayout] = useState(loadHudLayout);
  const [hudEditing, setHudEditing] = useState(false);
  const [hudVisible, setHudVisible] = useState(() => modelStorage.getItem('jsbsim-hud-visible') !== 'false');
  const [workspace, setWorkspace] = useState<'editor' | 'multi' | 'scene' | 'workshop'>(() => {
    const requested = new URLSearchParams(window.location.search).get('workspace');
    return requested === 'workshop' || requested === 'multi' || requested === 'scene' ? requested : 'editor';
  });
  const [workshopOpened, setWorkshopOpened] = useState(workspace === 'workshop');
  const workshopHost = useRef<{ request: WorkshopMcpHandler }>(null);
  const workshopBinding = useRef<BindWorkshop>(null);
  const [sceneOpened, setSceneOpened] = useState(workspace === 'scene');
  const [graspTrial, setGraspTrial] = useState<Trial | null>(null);
  const urdfTrial = useUrdfSession(s=>s.trial);
  const urdfEditor = useUrdfSession(s=>s.editor);
  const initialSource = useUrdfSession(s=>s.initialSource);
  const structureEpoch = useUrdfSession(s=>s.epoch);
  const joined = useUrdfSession(s=>s.joined);
  const jsonFile=useUrdfSession(s=>s.saved?.model===modelName?s.saved.json?.file:undefined);
  const boundFile = useFlowStore(s=>s.aircraft.urdf?.file)??jsonFile;
  const [structurePalette, setStructurePalette] = useState(false);
  const previousWorkspace = useRef(workspace);
  useEffect(()=>{
    if (!urdfTrial) return;
    previousWorkspace.current=workspace;
    setWorkspace('scene');
  },[urdfTrial]);
  const [mcpSceneLoad, setMcpSceneLoad] = useState<McpSceneLoad | null>(null);
  useEffect(() => { if (workspace === 'scene') setSceneOpened(true); }, [workspace]);
  const [multiConfigEdited, setMultiConfigEdited] = useState(false);
  const [fleetBusy, setFleetBusy] = useState(false);
  const [fleetError, setFleetError] = useState('');
  const [fleetState, setFleetState] = useState({ running: 0, paused: 0 });
  const [instanceSlots, setInstanceSlots] = useState(readFleetSlotBindings);
  const instanceIds = fleetSlotIds(instanceSlots);
  const [fleetEditorInstance, setActiveInstance] = useState(() => {
    const saved = modelStorage.getItem(EDITOR_INSTANCE_KEY);
    if (saved && instanceIds.includes(saved)) return saved;
    const model = modelStorage.getItem('jsbsim-remote-model');
    return instanceIds.find(id => model && instanceSlots[id] === model) ?? instanceIds[0];
  });
  // A project can focus an instance without rebinding or saving a fleet slot.
  const [projectInstance, setProjectInstance] = useState<string>();
  const activeInstance = projectInstance || fleetEditorInstance;
  const [multiSelectedInstance, setMultiSelectedInstance] = useState(activeInstance);
  const [sceneInstance, setSceneInstance] = useState(activeInstance);
  const [sceneRuntime, setSceneRuntime] = useState<SceneRuntimeStatus | null>(null);
  const statusInstance = workspace === 'scene' ? sceneInstance : activeInstance;
  const scopedStatusEnabled = workspace !== 'multi' && statusInstance !== '01';
  const [initialOverrides, setInitialOverrides] = useState(savedInitialOverrides);
  const [networkOverrides, setNetworkOverrides] = useState(() => savedNetworkOverrides(networkKey));
  const [editorSwitchRequest, setEditorSwitchRequest] = useState<string | null>(null);
  const [editorBinding, setEditorBinding] = useState(instanceSlots[activeInstance]);
  // A fleet edit can rebind the same instance while the editor is hidden.
  const canResumeEditor = workspace === 'scene' && editorBinding === instanceSlots[activeInstance];
  const [canvasRevision, setCanvasRevision] = useState(0);
  const [sourceJump, setSourceJump] = useState<{ moduleId: string; componentId: string } | null>(null);
  const [webglFail, setWebglFail] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { telemetry, connected } = useSimSocket();
  const [sceneMonitorTarget, setSceneMonitorTarget] = useState<SceneMonitorTarget | null>(null);
  const [sceneToolbarHost, setSceneToolbarHost] = useState<HTMLDivElement | null>(null);
  const [workshopToolbarHost, setWorkshopToolbarHost] = useState<HTMLDivElement | null>(null);
  const [scenePx4StatusHost, setScenePx4StatusHost] = useState<HTMLDivElement | null>(null);
  const [canvasStatusHost, setCanvasStatusHost] = useState<HTMLDivElement | null>(null);
  // Test observations share the existing simulator monitor. Their freshness
  // must not depend on whether the optional 3-D view is open.
  const testDocument = useFlightTestStore(state => state.starting || testIsActive(state.snapshot) ? state.runDocument : null);
  const testInstance = useFlightTestStore(state => state.runInstance);
  const testKeys = xcd20ObservationKeys(testDocument);
  const monitorInstance = testKeys.length && testInstance !== null ? String(testInstance).padStart(2, '0') : sceneMonitorTarget?.instance ?? activeInstance;
  const monitorTarget = sceneMonitorTarget?.instance === monitorInstance ? sceneMonitorTarget : null;
  const monitorPlan = sceneMonitorPlan(monitorTarget, testKeys);
  const showHud = hudVisible && workspace === 'editor' && !focusedModule && !show3D && !showLogCenter;
  const hudKeys = showHud && monitorInstance === activeInstance ? hudMonitorKeys(hudLayout) : [];
  const mechanismKeys=useUrdfSession(s=>s.liveKeys);
  const monitoringMechanism=workspace==='editor' && monitorInstance===activeInstance &&
    joined?.model===modelName && joined?.file===boundFile && !!mechanismKeys?.length;
  const monitorKeys = useSignalMonitor(monitorInstance,
    [...(monitoringMechanism?mechanismKeys:[]), ...monitorPlan.keys, ...hudKeys], monitorPlan.reserved);
  useEffect(()=>{
    useUrdfSession.setState({liveInstance:monitoringMechanism?monitorInstance:undefined});
  },[monitoringMechanism,monitorInstance]);
  const armedScope = useSignalMonitorStore(state => state.armedScope);
  const monitorWindow = useSignalMonitorStore(state => state.openScope);
  const monitorError = useSignalMonitorStore(state => state.error);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = useSignalMonitorStore.subscribe((next, previous) => {
      if (next.project === previous.project) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const current = useFlowStore.getState();
        modelStorage.setItem('jsbsim-project', JSON.stringify({ nodes: current.nodes, edges: current.edges, aircraft: current.aircraft, subFiles: current.subFiles, xmlFiles: current.xmlFiles, xmlEditBaseline: cachedEditBaseline(current, current.xmlEditBaseline), monitoring: useSignalMonitorStore.getState().project }));
      }, 250);
    });
    return () => { stop(); clearTimeout(timer); };
  }, []);
  useEffect(() => { const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') useSignalMonitorStore.setState({ armedScope: null, openScope: null }); }; window.addEventListener('keydown', cancel); return () => window.removeEventListener('keydown', cancel); }, []);
  const [instanceSnapshot, setInstanceSnapshot] = useState<SimInstanceSummary | null>(null);
  useEffect(() => {
    if (!isTauri || !scopedStatusEnabled) { setInstanceSnapshot(null); return; }
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const value = await simInstanceSnapshot(statusInstance);
        if (active) setInstanceSnapshot(value?.instance_id === statusInstance ? value : null);
      } catch {
        if (active) setInstanceSnapshot(null);
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 750);
    return () => { active = false; window.clearInterval(timer); };
  }, [scopedStatusEnabled, statusInstance]);
  const editorSnapshot = instanceSnapshot?.instance_id === activeInstance ? instanceSnapshot : null;
  const hudTelemetry = useMemo<Telemetry | null>(() => activeInstance === '01'
    ? (telemetry?.instance_id == null || Number(telemetry.instance_id) === 1 ? telemetry : null)
    : editorSnapshot && editorSnapshot.instance_id === activeInstance
      ? { ...editorSnapshot.properties, t: editorSnapshot.timestamp, model: editorSnapshot.model, state: editorSnapshot.state,
          altitude_m: editorSnapshot.altitude_m, latitude_deg: editorSnapshot.latitude_deg, longitude_deg: editorSnapshot.longitude_deg,
          roll_deg: editorSnapshot.roll_deg, pitch_deg: editorSnapshot.pitch_deg, yaw_deg: editorSnapshot.yaw_deg,
          airspeed_mps: editorSnapshot.airspeed_mps, groundspeed_mps: editorSnapshot.groundspeed_mps, age_ms: editorSnapshot.age_ms }
      : null, [activeInstance, editorSnapshot, telemetry]);
  const hudConnected = activeInstance === '01' ? connected : connected && !!editorSnapshot &&
    editorSnapshot.instance_id === activeInstance && (editorSnapshot.age_ms ?? Infinity) < INSTANCE_FRESH_MS;
  const undoStack = useRef<any[]>([]);
  const redoStack = useRef<any[]>([]);
  const historyCurrent = useRef<any>(null);
  const historyBurst = useRef<ReturnType<typeof setTimeout> | null>(null);
  const applyingHistory = useRef(false);
  const canvasClipboard = useRef<CanvasClipboardCommands | null>(null);
  const clipboardInstance = useRef(activeInstance);
  clipboardInstance.current = activeInstance;
  const [clipboardError, setClipboardError] = useState('');

  useEffect(() => { modelStorage.setItem(FLEET_SLOT_BINDINGS_KEY, JSON.stringify(instanceSlots)); }, [instanceSlots]);
  useEffect(() => { modelStorage.setItem(EDITOR_INSTANCE_KEY, fleetEditorInstance); }, [fleetEditorInstance]);
  useEffect(() => { modelStorage.setItem(INITIAL_OVERRIDE_KEY, JSON.stringify(initialOverrides)); }, [initialOverrides]);
  useEffect(() => { modelStorage.setItem(networkKey, JSON.stringify(networkOverrides)); }, [networkKey, networkOverrides]);
  useEffect(() => { modelStorage.setItem('jsbsim-palette-collapsed', String(paletteCollapsed)); }, [paletteCollapsed]);
  useEffect(() => { modelStorage.setItem('jsbsim-palette-width', String(paletteWidth)); }, [paletteWidth]);
  useEffect(() => { modelStorage.setItem('jsbsim-hud-position', JSON.stringify(hudPos)); }, [hudPos]);
  useEffect(() => { modelStorage.setItem(HUD_LAYOUT_KEY, JSON.stringify(hudLayout)); }, [hudLayout]);
  useEffect(() => { modelStorage.setItem('jsbsim-hud-visible', String(hudVisible)); }, [hudVisible]);
  useEffect(() => { if (!showHud) setHudEditing(false); }, [showHud]);
  useEffect(() => {
    void initializeSimulatorTransport().catch(error => {
      console.error('[transport] unable to apply saved simulator transport', error);
    });
  }, []);
  useEffect(() => {
    if (!isTauri) return;
    let active = true;
    const synchronize = () => {
      const threshold = Math.max(1, Number(modelStorage.getItem('jsbsim-time-sync-threshold-secs') || 60));
      void simSyncTime(threshold).then(result => {
        if (active && result.synchronized) {
          addJsbsimMessage(uiText("已自动同步仿真机时间（偏差 {0}s）", "Synchronized the simulator clock (offset {0} s)", result.differenceSeconds));
        }
      }).catch(() => { /* board may not have sent telemetry yet */ });
    };
    synchronize();
    const timer = window.setInterval(synchronize, 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [addJsbsimMessage]);
  useEffect(() => {
    const restore = (event: Event) => {
      const settings = (event as CustomEvent).detail || {};
      setPaletteCollapsed(!!settings.paletteCollapsed);
      setPaletteWidth(Number(settings.paletteWidth || 250));
      setHudPos(decodeHudPosition(settings.hudPosition));
      if (settings.hudLayout !== undefined) setHudLayout(decodeHudLayout(settings.hudLayout));
    };
    window.addEventListener('jsbsim-project-settings-loaded', restore);
    return () => window.removeEventListener('jsbsim-project-settings-loaded', restore);
  }, []);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (!paletteResize.current) return;
      setPaletteWidth(Math.max(180, Math.min(420, paletteResize.current.width + e.clientX - paletteResize.current.x)));
    };
    const up = () => { paletteResize.current = null; };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  }, []);

  const snapshotProject = useCallback(() => {
    const state = useFlowStore.getState();
    return { nodes: state.nodes, edges: state.edges, aircraft: state.aircraft, subFiles: state.subFiles, xmlFiles: state.xmlFiles, monitoring: useSignalMonitorStore.getState().project };
  }, []);

  useEffect(() => {
    historyCurrent.current = snapshotProject();
    return useFlowStore.subscribe((state, before) => {
      if (applyingHistory.current || (state.nodes === before.nodes && state.edges === before.edges &&
          state.aircraft === before.aircraft && state.subFiles === before.subFiles && state.xmlFiles === before.xmlFiles)) return;
      const next = { nodes: state.nodes, edges: state.edges, aircraft: state.aircraft, subFiles: state.subFiles, xmlFiles: state.xmlFiles, monitoring: useSignalMonitorStore.getState().project };
      const previous = historyCurrent.current;
      // Loading another aircraft replaces the whole project in one store
      // update. That is navigation, not an edit to the newly selected model;
      // otherwise the old model's graph is reported as a local XML change.
      const previousMainPath = previous?.xmlFiles?.find((file: any) => file.category === 'main')?.path;
      const nextMainPath = next.xmlFiles?.find((file: any) => file.category === 'main')?.path;
      if (previous && (previous.aircraft?.name !== next.aircraft?.name || previousMainPath !== nextMainPath)) {
        historyCurrent.current = next;
        undoStack.current = [];
        redoStack.current = [];
        if (historyBurst.current) clearTimeout(historyBurst.current);
        historyBurst.current = null;
        return;
      }
      // Upload/readback advances XML source snapshots without changing the
      // editable model. It must not create an undo step that restores stale
      // source bytes while leaving parameter values unchanged.
      if (previous && sameHistoryList(previous.nodes, next.nodes, sameGraphEntry) &&
          sameHistoryList(previous.edges, next.edges, sameGraphEntry) &&
          sameHistoryValue(previous.aircraft, next.aircraft) && sameHistoryList(previous.subFiles, next.subFiles) &&
          sameHistoryValue(previous.monitoring, next.monitoring)) {
        historyCurrent.current = next;
        return;
      }
      if (!historyBurst.current && historyCurrent.current) undoStack.current.push(historyCurrent.current);
      redoStack.current = [];
      historyCurrent.current = next;
      if (historyBurst.current) clearTimeout(historyBurst.current);
      historyBurst.current = setTimeout(() => { historyBurst.current = null; }, 250);
    });
  }, [snapshotProject]);

  useEffect(() => useSignalMonitorStore.subscribe((next, previous) => {
    if (next.project === previous.project || applyingHistory.current) return;
    if (!historyBurst.current && historyCurrent.current) {
      undoStack.current.push(historyCurrent.current);
      if (undoStack.current.length > 100) undoStack.current.shift();
    }
    if (historyBurst.current) clearTimeout(historyBurst.current);
    historyBurst.current = setTimeout(() => { historyBurst.current = null; }, 250);
    redoStack.current = [];
    historyCurrent.current = snapshotProject();
  }), [snapshotProject]);

  const applySnapshot = useCallback((snapshot: any) => {
    applyingHistory.current = true;
    useSignalMonitorStore.setState({ project: snapshot.monitoring || { version: 1, labels: {}, scopes: [] } });
    const { xmlFiles: _oldSources, ...editable } = snapshot;
    useFlowStore.setState({ ...editable, selectedNodeId: null, focusedNodeId: null });
    historyCurrent.current = snapshot;
    queueMicrotask(() => { applyingHistory.current = false; });
  }, []);
  const handleUndo = useCallback(() => {
    const previous = undoStack.current.pop();
    if (!previous) return;
    redoStack.current.push(snapshotProject());
    applySnapshot(previous);
  }, [applySnapshot, snapshotProject]);
  const handleRedo = useCallback(() => {
    const next = redoStack.current.pop();
    if (!next) return;
    undoStack.current.push(snapshotProject());
    applySnapshot(next);
  }, [applySnapshot, snapshotProject]);
  const copyCanvasText = useCallback((text: string) => {
    setClipboardError('');
    void writeCanvasClipboard(text).catch(() => setClipboardError(uiText('无法写入系统剪贴板。', 'Unable to write to the system clipboard.')));
  }, []);
  const handleCopy = useCallback(() => {
    const text = canvasClipboard.current?.copy();
    if (text) copyCanvasText(text);
  }, [copyCanvasText]);
  const handlePaste = useCallback(() => {
    const destination = canvasClipboard.current;
    if (!destination) return;
    const instance = clipboardInstance.current;
    const project = useFlowStore.getState().aircraft;
    setClipboardError('');
    void readCanvasClipboard().then(text => {
      if (canvasClipboard.current !== destination || clipboardInstance.current !== instance || useFlowStore.getState().aircraft !== project) return;
      if (historyBurst.current) clearTimeout(historyBurst.current);
      historyBurst.current = null;
      destination.paste(text);
    }).catch(() => setClipboardError(uiText('无法从系统剪贴板粘贴。', 'Unable to paste from the system clipboard.')));
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), math-field')) return;
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && event.shiftKey) { event.preventDefault(); handleRedo(); }
      else if (key === 'z') { event.preventDefault(); handleUndo(); }
      else if (key === 'y') { event.preventDefault(); handleRedo(); }
      else if (target instanceof Element && target.closest('[role="dialog"]')) return;
      else if (key === 'c' && canvasClipboard.current && !window.getSelection()?.toString()) { event.preventDefault(); handleCopy(); }
      else if (key === 'v' && canvasClipboard.current) { event.preventDefault(); handlePaste(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCopy, handlePaste, handleRedo, handleUndo]);
  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    listenJsbsimLog((payload: any) => {
      if (!active || !payload?.line) return;
      addJsbsimMessage(`[JSBSim/${payload.stream || 'output'}] ${payload.line}`);
    }).then(fn => {
      if (active) dispose = fn;
      else fn();
    });
    return () => { active = false; dispose?.(); };
  }, [addJsbsimMessage]);

  useEffect(() => {
    if (!showNshPrints || !isTauri) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let pending = '';
    let lastWasCr = false;
    let failures = 0;
    let source: string | undefined;
    const decoder = new TextDecoder();
    const poll = async () => {
      try {
        const chunk = await simConsoleRead(nshCursor.current);
        if (!active) return;
        if (failures >= 3) setNshReadError('');
        failures = 0;
        const nextSource = chunk.transport === 'usb' ? 'usb' : chunk.host;
        const prefix = chunk.transport === 'usb' ? '[NSH/USB]' : '[NSH/TCP]';
        const previous = nshNetworkSnapshot.current;
        const network = chunk.transport === 'network'
          ? networkLogUpdate(previous?.host === chunk.host ? previous.snapshot : undefined, chunk.snapshot)
          : null;
        const lost = chunk.transport === 'usb' ? chunk.lost : network?.lost;
        if (source !== nextSource || lost) {
          pending = '';
          lastWasCr = false;
          decoder.decode();
          source = nextSource;
        }
        if (lost) {
          addJsbsimMessage(uiText('{0} 日志缓冲区已覆盖或重置', '{0} The log buffer wrapped or was reset.', prefix));
        }
        let output: string;
        let delay: number;
        if (chunk.transport === 'usb') {
          nshCursor.current = chunk.next;
          output = decoder.decode(new Uint8Array(chunk.data), { stream: true });
          delay = chunk.data.length === 1024 ? 30 : 150;
        } else {
          nshNetworkSnapshot.current = { host: chunk.host, snapshot: chunk.snapshot };
          output = network?.text ?? '';
          delay = 1000;
        }
        const empty = !output && (chunk.transport === 'network' || chunk.data.length === 0);
        if (lastWasCr && output.startsWith('\n')) output = output.slice(1);
        if (output) lastWasCr = output.endsWith('\r');
        pending += output.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const lines = pending.split('\n');
        pending = lines.pop() || '';
        if (pending && (empty || pending.length > 8192)) { lines.push(pending); pending = ''; }
        if (lines.length) {
          appendJsbsimMessages(lines.map(line => `${prefix} ${line}`));
        }
        timer = setTimeout(poll, delay);
      } catch (error) {
        if (!active) return;
        const message = String(error);
        if (/通道忙|transport (?:is )?busy/.test(message)) {
          timer = setTimeout(poll, 300);
        } else {
          failures++;
          if (failures === 3) setNshReadError(message);
          timer = setTimeout(poll, failures >= 3 ? 5000 : 600);
        }
      }
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [showNshPrints, addJsbsimMessage, appendJsbsimMessages]);

  // Auto-restore from localStorage on mount
  const CACHE_VERSION = 2;
  useEffect(() => {
    try {
      const ver = Number(modelStorage.getItem('jsbsim-cache-version') || '0');
      if (ver < CACHE_VERSION) {
        modelStorage.removeItem('jsbsim-project');
        modelStorage.removeItem('jsbsim-raw-xml');
        modelStorage.setItem('jsbsim-cache-version', String(CACHE_VERSION));
        return;
      }
      const saved = modelStorage.getItem('jsbsim-project');
      if (saved) {
        const data = JSON.parse(saved);
        if (data && data.nodes && data.nodes.length > 0) {
          useFlowStore.getState().loadProject({ ...data, preserveLayout: true });
          void import('./urdf/resolve').then(m=>m.restoreSlotCache()).catch(e=>console.warn('[MuJoCo]',e));
        }
      }
    } catch (e) {
      console.warn('[Restore] Failed to load from localStorage:', e);
    }
  }, []);

  // Debounce writes for changes to the saved project.
  useEffect(() => {
    const scheduleSave = () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = null;
      if (useFlowStore.getState().nodes.length === 0) return;
      saveTimer.current = setTimeout(() => {
        saveTimer.current = null;
        try {
          const { nodes, edges, aircraft, subFiles, xmlFiles, xmlEditBaseline } = useFlowStore.getState();
          modelStorage.setItem('jsbsim-project', JSON.stringify({ nodes, edges, aircraft, subFiles, xmlFiles, xmlEditBaseline: cachedEditBaseline({ nodes, edges, aircraft, subFiles, xmlFiles }, xmlEditBaseline), monitoring: useSignalMonitorStore.getState().project }));
        } catch (e) {
          console.warn('[AutoSave] Failed:', e);
        }
      }, 500);
    };
    const stopFlow = useFlowStore.subscribe((state, previous) => {
      if (state.aircraft !== previous.aircraft || state.subFiles !== previous.subFiles ||
          state.xmlFiles !== previous.xmlFiles || state.xmlEditBaseline !== previous.xmlEditBaseline ||
          !sameHistoryList(previous.nodes, state.nodes, sameGraphEntry) ||
          !sameHistoryList(previous.edges, state.edges, sameGraphEntry)) scheduleSave();
    });
    const stopMonitor = useSignalMonitorStore.subscribe((state, previous) => {
      if (state.project !== previous.project) scheduleSave();
    });
    return () => { stopFlow(); stopMonitor(); if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, []);

  const handleDragStart = useCallback((type: ComponentType) => {
    setDragType(type);
  }, []);

  const handleShow3D = useCallback(() => {
    if (!checkWebGL()) {
      setWebglFail(true);
      return;
    }
    setShow3D(true);
  }, []);

  // Module (flight_control / system) drill-down: when a module node is focused,
  // the main workspace area is replaced by its internal signal-flow canvas.
  const [, refreshRemoteBaseline] = useState(0);
  useEffect(() => {
    const refresh = () => refreshRemoteBaseline(value => value + 1);
    window.addEventListener('jsbsim-remote-baseline-changed', refresh);
    return () => window.removeEventListener('jsbsim-remote-baseline-changed', refresh);
  }, []);
  const setFocusedNodeId = useFlowStore((s) => s.setFocusedNodeId);
  const updateNodeParams = useFlowStore((s) => s.updateNodeParams);
  const focusedAero = focusedModule?.data.componentType === 'aero_coefficients';
  const rawFocusedCoefficients = focusedAero ? focusedModule?.data.params.coefficients || '[]' : '[]';
  const focusedCoefficients = useMemo(() => parseAeroCoefficients(rawFocusedCoefficients), [rawFocusedCoefficients]);
  const aeroChannels = useMemo(() => aeroCoefficientsToChannels(focusedCoefficients), [focusedCoefficients]);
  const focusedXmlPath = (() => {
    if (!focusedModule) return '';
    return resolveNodeOwnedPath(focusedModule as any) || String(focusedModule.data.params?.source?.path || '');
  })();
  let focusedChannels: any[] = [];
  let focusedTopLevelItems: any[] = [];
  const focusedPropertyDefinitions = focusedModule?.data.componentType === 'system'
    ? systemPropertyDefinitions(focusedModule.data.params.propertyDefinitions) : [];
  let focusedLayout: Record<string, { x: number; y: number }> | undefined;
  if (focusedModule) {
    try {
      if (focusedAero) focusedChannels = aeroChannels;
      else {
        const parsed = JSON.parse(focusedModule.data.params.channels);
        if (Array.isArray(parsed)) focusedChannels = parsed;
      }
    } catch { /* ignore malformed */ }
    if (focusedModule.data.componentType === 'system') {
      try {
        const parsed = JSON.parse(focusedModule.data.params.topLevelItems || '[]');
        if (Array.isArray(parsed)) focusedTopLevelItems = parsed;
      } catch { /* ignore malformed */ }
    }
    try {
      if (focusedModule.data.params.layout) {
        const lp = JSON.parse(focusedModule.data.params.layout);
        if (lp && typeof lp === 'object') focusedLayout = lp;
      }
    } catch { /* ignore malformed */ }
  }

  let baselineChannels: any[] | null = null;
  if (focusedModule) {
    try {
      const model = modelStorage.getItem('jsbsim-remote-model') || useFlowStore.getState().aircraft.name || '';
      const baseline = editBaselineFor(model, xmlEditBaseline);
      const old = baseline?.nodes.find(node => node.id === focusedModule.id && node.data?.componentType === focusedModule.data.componentType);
      if (old) {
        const params = old.data.params || {};
        if (focusedAero) baselineChannels = aeroCoefficientsToChannels(parseAeroCoefficients(params.coefficients || '[]'));
        else {
          const channels = JSON.parse(params.channels || '[]');
          baselineChannels = focusedModule.data.componentType === 'system'
            ? systemCanvasChannels(channels, JSON.parse(params.topLevelItems || '[]')) : channels;
        }
      }
    } catch { /* A missing baseline cannot establish that blocks are synced. */ }
  }

  const selectMultiInstanceFromToolbar = (id: string) => {
    if (id !== multiSelectedInstance && multiConfigEdited &&
        !window.confirm(uiText("当前模型配置尚未保存，切换实例会丢失本页修改。继续吗？", "The current model configuration has not yet been saved. Toggle instances will lose the changes on this page. Continue?"))) return;
    setMultiSelectedInstance(id);
  };

  async function runFleetCommand(action: 'start' | 'pause' | 'resume' | 'stop') {
    if (fleetBusy || !connected) return;
    const ids = action === 'start' ? instanceIds.filter(id => !!instanceSlots[id]) : instanceIds;
    if (action === 'start' && multiConfigEdited) {
      setFleetError(uiText("请先保存当前多机配置，再启动编组。", "Save the current multi-machine configuration before starting the group."));
      return;
    }
    if (!ids.length) {
      setFleetError(uiText("请先为实例选择模型。", "Select a model for the instance first."));
      return;
    }
    if (action === 'start') {
      const conflict = ids.map(id => usbConflict(networkOverrides, id)).find(Boolean);
      if (conflict) { setFleetError(conflict); return; }
    }
    setFleetBusy(true);
    setFleetError('');
    try {
      const results = await Promise.allSettled(ids.map(id => simInstanceControl({ instanceId: id, action,
        ...(action === 'start' ? { model: instanceSlots[id], initial: initialOverrides[id], network: fleetNetwork(networkOverrides[id]) } : {}) })));
      const failures = results.flatMap((result, index) => result.status === 'rejected'
        ? [`${ids[index]}: ${String(result.reason)}`] : []);
      const sent = ids.length - failures.length;
      const actionName = { start: uiText('启动', 'Start'), pause: uiText('暂停', 'Pause'), resume: uiText('继续', 'Resume'), stop: uiText('停止', 'Stop') }[action];
      const result = failures.length
        ? uiText("编组{0}：{1} 架命令已发送；{2}", "Fleet {0}: sent commands to {1} instances. {2}", actionName, sent, failures.join("; "))
        : uiText("编组{0}：{1} 架命令已发送。", "Fleet {0}: sent commands to {1} instances.", actionName, sent);
      addJsbsimMessage(result);
      if (failures.length) setFleetError(result);
    } finally {
      setFleetBusy(false);
    }
  }

  const handleModelContextChange = () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    undoStack.current = [];
    redoStack.current = [];
    if (historyBurst.current) clearTimeout(historyBurst.current);
    historyBurst.current = null;
    historyCurrent.current = snapshotProject();
    setSourceJump(null);
    setCanvasRevision(revision => revision + 1);
  };

  const selectWorkspace = (next: typeof workspace, canvasLoaded = false) => {
    if (urdfTrial) return;
    if (next === workspace || editorSwitchRequest) return;
    if (workspace === 'multi' && multiConfigEdited &&
        !window.confirm(uiText("当前模型配置尚未保存，离开后会丢失本页修改。继续吗？", "The current model configuration has not yet been saved, and changes to this page will be lost when you leave. Continue?"))) return;
    setShow3D(false);
    if (workspace === 'editor') setEditorBinding(instanceSlots[activeInstance]);
    const target = workspace === 'multi' ? multiSelectedInstance : workspace === 'scene' ? sceneInstance : activeInstance;
    const instance = instanceIds.includes(target) ? target : instanceIds[0];
    if (next === 'editor' && !canvasLoaded && workspace !== 'workshop' && (!canResumeEditor || instance !== activeInstance)) {
      setEditorSwitchRequest(instance);
      return;
    }
    if (next === 'scene') setSceneInstance(instance);
    if (next !== 'scene') setGraspTrial(null);
    if (next === 'workshop') setWorkshopOpened(true);
    setWorkspace(next);
  };

  const locatePart=useUrdfSession(s=>s.locate);
  const focusLink=useUrdfSession(s=>s.focusLink);
  useEffect(()=>{if(locatePart)selectWorkspace('workshop');},[locatePart]);
  useEffect(()=>{if(focusLink)selectWorkspace('editor');},[focusLink]);

  const runWorkshopMcp: WorkshopMcpHandler = async (id, request) => {
    if (request.name === 'upper_workshop_open') {
      if (editorSwitchRequest || (workspace === 'multi' && multiConfigEdited)) {
        throw Error(uiText('请先完成当前工作区的切换或保存配置。', 'Finish switching workspaces or save the current configuration first.'));
      }
      selectWorkspace('workshop');
      setShowLogCenter(false);
    } else if (!workshopOpened) {
      throw Error('请先打开装配中心或调用 upper_workshop_open');
    }
    const deadline = performance.now() + 10_000;
    while (!workshopHost.current && performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!workshopHost.current) throw Error('装配中心未就绪');
    return workshopHost.current.request(id, request);
  };

  const loadMcpScene: McpSceneLoader = async (id, path, focusObject) => {
    if (editorSwitchRequest || (workspace === 'multi' && multiConfigEdited)) {
      throw Error(uiText('请先完成当前工作区的切换或保存配置。', 'Finish switching workspaces or save the current configuration first.'));
    }
    if (mcpSceneLoad) throw Error(uiText('正在加载场景。', 'A scene is already loading.'));
    const controller = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<McpSceneResult>((resolve, reject) => {
        deadline = setTimeout(() => {
          controller.abort();
          reject(Error(uiText('场景加载超时。', 'Scene loading timed out.')));
        }, 120_000);
        selectWorkspace('scene');
        setShowLogCenter(false);
        setMcpSceneLoad({ id, path, focusObject, signal: controller.signal, resolve, reject });
      });
    } finally {
      clearTimeout(deadline);
      controller.abort();
      setMcpSceneLoad(null);
    }
  };

  const inModel = workspace === 'editor' && !focusedModule;
  const together = !!(urdfEditor && joined && joined.file === boundFile && joined.model === modelName);
  const modelCanvas = <ReactFlowProvider key={`${activeInstance}:${canvasRevision}`}>
    <Canvas dragType={dragType} onDragStart={handleDragStart} statusHost={canvasStatusHost}
      clipboard={canvasClipboard} onCopy={copyCanvasText} onPaste={handlePaste} />
  </ReactFlowProvider>;
  return (
    <div className="app">
      <Toolbar localHil={localHil} onShow3D={handleShow3D} sceneToolbarRef={setSceneToolbarHost} scenePx4StatusHost={scenePx4StatusHost}
        onMcpOpenScene={id => {
          if (editorSwitchRequest || (workspace === 'multi' && multiConfigEdited)) throw Error('当前工作区有未保存配置');
          setSceneInstance(id);
          selectWorkspace('scene');
        }}
        onMcpLoadScene={loadMcpScene} mcpConfigDirty={workspace === 'multi' && multiConfigEdited}
        onWorkshopMcp={runWorkshopMcp} workshopBindingRef={workshopBinding}
        onShowLogCenter={() => setShowLogCenter(true)}
        workspace={workspace} onSelectWorkspace={selectWorkspace} workshopToolbarRef={setWorkshopToolbarHost}
        fleetControls={{ connected, configuredCount: instanceIds.filter(id => !!instanceSlots[id]).length,
          runningCount: fleetState.running, pausedCount: fleetState.paused,
          busy: fleetBusy, error: fleetError, onCommand: action => void runFleetCommand(action) }}
        activeInstance={workspace === 'multi' ? multiSelectedInstance : activeInstance} instanceSlots={instanceSlots}
        simConnected={connected}
        instanceSnapshot={instanceSnapshot}
        sceneInstance={sceneInstance} onSelectSceneInstance={setSceneInstance}
        onSceneRuntimeChange={setSceneRuntime}
        editorSwitchRequest={editorSwitchRequest} onEditorSwitchHandled={result => {
          setEditorSwitchRequest(null);
          if (result === 'switched' || (result === 'failed' && canResumeEditor)) setWorkspace('editor');
        }}
        onProjectInstance={setProjectInstance}
        onSelectInstance={id => { setActiveInstance(id); setMultiSelectedInstance(id); }}
        onSelectMultiInstance={selectMultiInstanceFromToolbar}
        onAssignInstanceModel={(id, model) => {
          if (workspace === 'multi' && id === multiSelectedInstance &&
              instanceSlots[id] !== model && multiConfigEdited &&
              !window.confirm(uiText("当前模型配置尚未保存，更换模型会丢失本页修改。继续吗？", "The current model configuration has not been saved, and replacing the model will lose the changes on this page. Continue?"))) return;
          if (instanceSlots[id] !== model) setInitialOverrides(current => {
            const next = { ...current }; delete next[id]; return next;
          });
          if (instanceSlots[id] !== model) setNetworkOverrides(current => {
            const next = { ...current }; delete next[id]; return next;
          });
          // Selecting a model for the active instance in Flight Scene also loads its canvas.
          if (workspace === 'scene' && id === activeInstance) setEditorBinding(model);
          setInstanceSlots(current => ({ ...current, [id]: model }));
        }}
        initialOverrides={initialOverrides} onInitialOverridesChange={setInitialOverrides}
        networkOverrides={networkOverrides} onNetworkOverridesChange={setNetworkOverrides}
        onLoadFleetGroup={(group: FleetModelGroup) => {
          if (workspace === 'multi' && multiConfigEdited &&
              !window.confirm(uiText("当前模型配置尚未保存，加载模型组会丢失本页修改。继续吗？", "The current model configuration has not been saved, and loading the model group will lose this page. Continue?"))) return false;
          const next = normalizeFleetSlots(group.slots);
          const first = fleetSlotIds(next)[0] || '01';
          setInstanceSlots(fleetSlotIds(next).length ? next : defaultFleetSlots());
          if (!next[multiSelectedInstance] && !Object.prototype.hasOwnProperty.call(next, multiSelectedInstance)) setMultiSelectedInstance(first);
          setInitialOverrides(group.initialOverrides);
          setNetworkOverrides(group.networkOverrides);
          return true;
        }}
        onModelContextChange={handleModelContextChange}
        onUndo={handleUndo} onRedo={handleRedo} onCopy={handleCopy} onPaste={handlePaste}
        jsbsimConsole={{ open: showJsbsimLog, onOpenChange: setShowJsbsimLog, messages: jsbsimLog.messages,
          unread: Math.min(jsbsimLog.messages.length, jsbsimLog.latestId - jsbsimLog.viewedThrough),
          onViewThrough: markJsbsimViewed,
          onClear: () => setJsbsimLog(current => ({ ...current, messages: [], viewedThrough: current.latestId })),
          showNshPrints, onNshPrintsChange: changeNshPrints, nshReadError }}
        hudVisible={hudVisible}
        onToggleHud={() => setHudVisible(value => !value)}
        onEditHud={workspace === 'editor' && !focusedModule && !show3D && !showLogCenter
          ? () => { setHudVisible(true); setHudEditing(true); } : undefined}
        onLog={addJsbsimMessage} />
      {workspace === 'editor' && moduleDependencies.length > 0 && <details className="module-structure-notice module-project-dependencies">
        <summary>⚠ {moduleDependencies.length}{uiText(" 处信号引用来自已注释模块，请检查下游输入", " signal references point to commented-out modules. Check their downstream inputs.")}</summary>
        {moduleDependencies.map((dependency, index) => <div key={index}><code>{dependency.signal}</code> → {dependency.consumer}</div>)}
      </details>}
      {showLogCenter && <LogCenter onClose={() => setShowLogCenter(false)} />}
      <div className="main-content">
        {(workspace === 'scene' || sceneOpened) && (
          <Suspense fallback={workspace === 'scene' ? <div style={{ padding: 24, paddingInlineStart: 'calc(var(--workspace-menu-size) + 8px)' }}>{uiText("加载飞行视景…", "Loading Flight Scene…")}</div> : null}>
            {urdfTrial ? <UrdfFlightScene request={urdfTrial} back={()=>{
              setWorkspace(previousWorkspace.current);
              useUrdfSession.setState({trial:undefined});
            }}/> : <FlightScene active={workspace === 'scene'} slots={instanceSlots} liveInstance={sceneInstance} onSelectLiveInstance={setSceneInstance}
              mcpSceneLoad={mcpSceneLoad} graspTrial={graspTrial}
              runtimeStatus={isTauri && new URLSearchParams(window.location.search).get('simulation') !== 'w6' ? sceneRuntime : undefined}
              toolbarHost={sceneToolbarHost} px4StatusRef={setScenePx4StatusHost} monitorKeys={monitorTarget ? monitorKeys : []}
              onMonitorTargetChange={setSceneMonitorTarget}
              onClose={() => selectWorkspace(graspTrial ? 'workshop' : 'editor')} />}
          </Suspense>
        )}
        {workshopOpened && <Suspense fallback={null}>
          <WorkshopHost ref={workshopHost} active={workspace === 'workshop'} toolbarHost={workshopToolbarHost}
            onFlight={trial => {
              if (workspace !== 'workshop' || editorSwitchRequest || !isTauri) return;
              setGraspTrial(trial);
              selectWorkspace('scene');
            }}
            slots={instanceSlots} bindingRef={workshopBinding} />
        </Suspense>}
        {workspace === 'scene' || workspace === 'workshop' ? null : workspace === 'multi' ? (
          <MultiSimPanel localHil={localHil} connected={connected} singleTelemetry={telemetry} onFleetStateChange={setFleetState}
            selected={multiSelectedInstance} onSelect={setMultiSelectedInstance}
            slots={instanceSlots} onSlotsChange={change => {
              const next = normalizeFleetSlots(typeof change === 'function' ? change(instanceSlots) : change);
              if (!fleetSlotIds(next).length) return;
              setInitialOverrides(current => {
                const updated = { ...current };
                for (const id of instanceIds) if (!Object.prototype.hasOwnProperty.call(next, id) || next[id] !== instanceSlots[id]) delete updated[id];
                return updated;
              });
              setNetworkOverrides(current => {
                const updated = { ...current };
                for (const id of instanceIds) if (!Object.prototype.hasOwnProperty.call(next, id) || next[id] !== instanceSlots[id]) delete updated[id];
                return updated;
              });
              const first = fleetSlotIds(next)[0];
              if (!Object.prototype.hasOwnProperty.call(next, multiSelectedInstance)) setMultiSelectedInstance(first);
              setInstanceSlots(next);
            }}
            initialOverrides={initialOverrides} onInitialOverridesChange={setInitialOverrides}
            networkOverrides={networkOverrides} onNetworkOverridesChange={setNetworkOverrides}
            onPendingChange={setMultiConfigEdited}
            onOpenLogCenter={() => setShowLogCenter(true)}
            onOpenEditor={() => setEditorSwitchRequest(request => request ?? multiSelectedInstance)} />
        ) : focusedModule ? (
          <ModuleExpressionCanvas
            key={focusedModule.id}
            clipboard={canvasClipboard}
            embedded
            mode="signal"
            moduleDisabled={!!focusedModule.data.params.disabled}
            allowChannelDisable={!focusedAero}
            aero={focusedAero}
            initialOpenComponentId={sourceJump?.moduleId === focusedModule.id ? sourceJump.componentId : undefined}
            findPropertySource={(signal) => findPropertyProducer(signal)}
            onOpenPropertySource={(signal) => {
              const source = findPropertyProducer(signal);
              if (!source) return;
              setSourceJump({ moduleId: source.moduleId, componentId: source.componentId });
              setFocusedNodeId(source.moduleId);
            }}
            title={`${focusedAero ? (isZh ? '气动系数数据流' : 'Aerodynamic Coefficient Diagram')
              : focusedModule.data.componentType === 'flight_control' ? (isZh ? '飞控信号流' : 'Flight Control Signal Flow')
                : (isZh ? '系统信号流' : 'System Signal Flow')} · XML: ${focusedXmlPath || (isZh ? '未绑定' : 'Unbound')}`}
            channels={focusedModule.data.componentType === 'system'
              ? systemCanvasChannels(focusedChannels, focusedTopLevelItems)
              : focusedChannels}
            topLevelProps={focusedAero ? [] : (focusedModule.data.params.properties || '')
              .split(',')
              .map((s: string) => s.trim())
              .filter(Boolean)}
            propertyDefinitions={focusedPropertyDefinitions}
            onPropertyValueChange={(name, value) => {
              const definitions = focusedPropertyDefinitions.map(definition =>
                definition.name === name
                  ? { ...definition, attrs: { ...definition.attrs, value } }
                  : definition);
              updateNodeParams(focusedModule.id, {
                propertyDefinitions: JSON.stringify(definitions),
              });
            }}
            modelId={focusedModule.id}
            baselineChannels={baselineChannels}
            initialLayout={focusedLayout}
            onChannelsChange={(chs, axis) => {
              if (focusedAero) {
                const current = useFlowStore.getState().nodes.find(node => node.id === focusedModule.id);
                if (!current || current.data.params.disabled) return;
                const previous = parseAeroCoefficients(current.data.params.coefficients || '[]');
                const next = axis === undefined ? channelsToAeroCoefficients(chs, previous)
                  : replaceAeroAxisCoefficients(previous, axis, chs.find(channel => channel.name === axis)?.items || []);
                if (!sameHistoryValue(previous, next)) updateNodeParams(current.id, { coefficients: JSON.stringify(next) });
              } else if (focusedModule.data.componentType === 'system') {
                const separated = splitSystemCanvasChannels(chs);
                updateNodeParams(focusedModule.id, {
                  channels: JSON.stringify(separated.channels),
                  topLevelItems: JSON.stringify(separated.topLevelItems),
                });
              } else {
                updateNodeParams(focusedModule.id, { channels: JSON.stringify(chs) });
              }
            }}
            onLayoutChange={(layout, axis) => {
              const current = useFlowStore.getState().nodes.find(node => node.id === focusedModule.id);
              if (!current) return;
              const saved = focusedAero ? mergeAeroLayout(current.data.params.layout, layout, axis) : layout;
              const next = JSON.stringify(saved);
              if (next !== current.data.params.layout) updateNodeParams(current.id, { layout: next });
            }}
            onBack={() => { setSourceJump(null); setFocusedNodeId(null); }}
          />
        ) : (
          <>
            <Palette onDragStart={handleDragStart} collapsed={together ? !structurePalette : paletteCollapsed}
              onToggle={() => together ? setStructurePalette(value=>!value) : setPaletteCollapsed(value => !value)} width={paletteWidth}
              onResizeStart={e => { e.preventDefault(); paletteResize.current = { x: e.clientX, width: paletteWidth }; }} />
            {!together && modelCanvas}
          </>
        )}
        {urdfEditor && <Suspense fallback={null}>
          <UrdfEditor key={structureEpoch} entry={urdfEditor} initialSource={initialSource} inModel={inModel}
            main={together ? (inModel ? modelCanvas : <></>) : undefined}
            onClose={()=>useUrdfSession.setState({editor:undefined,joined:undefined,initialSource:undefined,draft:undefined,
              layout:undefined,settings:undefined,layoutDirty:false})}/>
        </Suspense>}
        <div className="right-workspace-dock">
          {showHud && !(together && inModel) && <FlightHud instance={activeInstance} telemetry={hudTelemetry} connected={hudConnected}
            model={typeof hudTelemetry?.model === 'string' && hudTelemetry.model ? hudTelemetry.model : instanceSlots[activeInstance] || modelName}
            layout={hudLayout} position={hudPos} editing={hudEditing}
            onLayoutChange={setHudLayout} onPositionChange={setHudPos} onEditChange={setHudEditing} onHide={() => setHudVisible(false)} />}
          <div className="right-dock-panels">
            {workspace === 'editor' && !focusedModule && (selectedNodeId || editingSubFileId) && <div className="right-sidebar">
              <PropertyPanel />
              <FileManager />
            </div>}
          </div>
        </div>
      </div>

      {workspace !== 'scene' && workspace !== 'workshop' && <footer className="app-status-bar editor-status-bar">
        <RuntimeTuningPanel />
        <div className="canvas-status-host" ref={setCanvasStatusHost} />
      </footer>}
      {monitorWindow && <ScopeWindow key={monitorWindow} />}
      {clipboardError && <div className="monitor-connection-hint" role="status">{clipboardError}<button onClick={() => setClipboardError('')}>{uiText('关闭', 'Close')}</button></div>}
      {monitorError && <div className="monitor-connection-hint" style={{ bottom: 80 }}>{monitorError}<button onClick={() => useSignalMonitorStore.setState({ error: '' })}>{uiText("关闭", "Close")}</button></div>}
      {armedScope && <div className="monitor-connection-hint">{uiText("点击任意信号线，接入示波器通道", "Select a signal wire to add it to the scope. ")}<button onClick={() => useSignalMonitorStore.setState({ armedScope: null })}>{uiText("取消 / Esc", "Cancel / Esc")}</button></div>}
      {/* WebGL not available dialog */}
      {webglFail && (
        <div className="viewer3d-overlay" style={{ alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ textAlign: 'center', color: '#fff', padding: 40, maxWidth: 400 }}>
            <div style={{ fontSize: 48, marginBottom: 16 }}>🖥️</div>
            <h2 style={{ marginBottom: 8 }}>{uiText("WebGL 不可用", "WebGL unavailable")}</h2>
            <p style={{ color: '#aaa', marginBottom: 20, lineHeight: 1.6 }}>{uiText("您的浏览器不支持 WebGL 3D 渲染。", "This browser does not support WebGL rendering.")}<br />{uiText("请尝试使用最新版 Chrome / Firefox / Edge 浏览器。", "Try a current version of Chrome, Firefox, or Edge.")}</p>
            <button onClick={() => setWebglFail(false)} style={{
              padding: '10px 24px', background: '#3b82f6', color: '#fff',
              border: 'none', borderRadius: 8, cursor: 'pointer', fontSize: 14,
            }}>{uiText("← 返回编辑器", "← Back to Editor")}</button>
          </div>
        </div>
      )}

      {/* 3D Viewer overlay with safety error boundary */}
      {show3D && (
        <Suspense fallback={
          <div className="viewer3d-overlay" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div style={{ color: '#fff', fontSize: 16 }}>{uiText("🛩️ 加载 3D 引擎...", "Loading 3D engine…")}</div>
          </div>
        }>
          <Viewer3DSafety onClose={() => setShow3D(false)}>
            <Airplane3DViewer onClose={() => setShow3D(false)} />
          </Viewer3DSafety>
        </Suspense>
      )}

    </div>
  );
}

export default function App() {
  // The backend is immutable for this session. Resolve it before restoring
  // or writing any instance endpoints, including during React StrictMode.
  const [target, setTarget] = useState<'board' | 'bundled' | 'custom' | null>(isTauri ? null : 'board');
  useEffect(() => {
    if (!isTauri) return;
    let mounted = true;
    void getLocalSimulator().then(s => {
      if (mounted) setTarget(s?.active ? (s.activeConfig?.bundled ? 'bundled' : 'custom') : 'board');
    }).catch(async () => {
      // A failed settings read must not restore a board's USB/UDP targets
      // into a running desktop session.
      const status = await simGetStatus().catch(() => undefined);
      if (mounted) setTarget(status?.local ? 'custom' : 'board');
    });
    return () => { mounted = false; };
  }, []);
  if (!target) return null;
  return (
    <GlobalErrorBoundary>
      <ReactFlowProvider>
        <AppContent localHil={target === 'board' ? undefined : target} />
        <XmlDiagnosticDialog />
      </ReactFlowProvider>
    </GlobalErrorBoundary>
  );
}
