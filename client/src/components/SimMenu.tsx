import { useState, useEffect, useRef, useCallback, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { uiText, useLanguage } from '../i18n';
import {
  simStart,
  simStop,
  simPause,
  simResume,
  simRestart,
  simGetStatus,
  getLocalSimulator,
  simListTests,
  simListModels,
  simListInstances,
  listSimulatorUsbSerialPorts,
  type FlightControllerStatus,
  type FdmWindowStats,
  type McapStatus,
  ftpDownloadScript,
  ftpUploadFile,
} from '../utils/tauriApi';
import ScriptEditorDialog, { type ScriptEditorValue } from './ScriptEditorDialog';
import { useSimSocket } from '../sim/useSimSocket';
import { useFlowStore } from '../store/flowStore';
import { validateXmlSource, showXmlDiagnostic } from '../utils/xmlDiagnostics';
import { chartTickLabels, fitChartRange } from '../utils/chartRange';
import { FDM_TIME_UNIT, formatFdmTime, millisecondsToMicroseconds } from '../utils/fdmTime';
import { MAX_PERFORMANCE_PERIOD_SECONDS, readPerformancePeriod } from '../utils/performanceSettings';
import { fleetInstanceModel, fleetInstanceStatus, INSTANCE_FRESH_MS, type InstanceModel } from '../utils/fleetInstanceStatus';
import type { ProjectRunner } from '../project/ProjectRuntime';
import type { EditorInstanceAction, EditorSimInstance } from '../sim/useEditorInstanceControl';

import StatusHistoryChart, { type BoardHistory, type HistorySelection } from './StatusHistoryChart';
import StatusPopover from './StatusPopover';
import RuntimeMetric, { type RuntimeMetricKind } from './RuntimeMetric';

type StatusDetail = 'link' | 'log';
type StatusSource = StatusDetail | 'charts' | RuntimeMetricKind;
type StatusView = 'chart' | 'overview' | StatusDetail;
type StatusPanel = { source: StatusSource; anchor: HTMLElement; selection: HistorySelection; view: StatusView };
const statusCurves: Record<StatusSource, HistorySelection> = {
  cpu: {tab: 'cpu'}, ram: {tab: 'memory'}, fdm: {tab: 'fdm'}, charts: {tab: 'fdm'},
  temperature: {tab: 'temperature'},
  link: {tab: 'network'}, log: {tab: 'log'},
};

function statusDetail(source: StatusSource): StatusDetail | undefined {
  if (source === 'link' || source === 'log') return source;
}

export interface FleetControls {
  connected: boolean;
  configuredCount: number;
  runningCount: number;
  pausedCount: number;
  busy: boolean;
  error: string;
  onCommand: (action: 'start' | 'pause' | 'resume' | 'stop') => void;
}

export interface SceneRuntimeStatus {
  id: string;
  label: string;
  active: boolean;
  paused: boolean;
  togglePause: (() => void) | null;
}

interface SimMenuProps {
  projectRun?: { runtime: ProjectRunner; start: () => void };
  inFlightScene?: boolean;
  scenePx4StatusHost?: HTMLDivElement | null;
  onSceneRuntimeChange?: (status: SceneRuntimeStatus | null) => void;
  fleetControls?: FleetControls;
  statusOnly?: boolean;
  flightControllerInstance?: string;
  flightControllerBindings?: Record<string, { model: string; endpoint?: string }>;
  selectedInstance?: EditorSimInstance;
  onOpenInstanceHil?: () => void;
  instanceCommand?: { action?: EditorInstanceAction; error?: string; modelDefaults?: boolean };
  onInstanceCommand?: (instance: EditorSimInstance, action: EditorInstanceAction, prepare?: () => Promise<void>) => Promise<boolean>;
  checkingStartupInstance?: boolean;
  startupInstanceSync?: {
    simulator: InstanceModel;
    desktop: EditorSimInstance & InstanceModel;
    useSimulator: () => Promise<void>;
    prepareDesktop: () => Promise<void>;
    verifySimulator: () => Promise<void>;
    confirmDesktop: () => void;
  };
  loading?: boolean;
  messageControl?: ReactNode;
  onLog?: (message: string) => void;
  onOpenRemoteModel?: (model: string) => Promise<void>;
  onSyncRemoteModel?: (model: string) => Promise<boolean>;
  selectedModelFromLibrary?: string;
}

interface TestScript {
  name: string;
  file: string;
  path: string;
}

interface AircraftModel {
  name: string;
  file: string;
  path: string;
}

function flightMode(status: FlightControllerStatus | null): string {
  if (!status?.heartbeat_alive || status.status_stale) return '--';
  if (status.autopilot === 12) { // MAV_AUTOPILOT_PX4
    const main = (status.custom_mode >>> 16) & 0xff;
    const sub = (status.custom_mode >>> 24) & 0xff;
    if (main === 4) {
      const autoModes: Record<number, string> = {
        1: uiText("自动待命", "Hold"), 2: uiText("起飞", "Takeoff"), 3: uiText("盘旋", "Loiter"), 4: uiText("任务", "Mission"), 5: uiText("返航", "Return to Launch"),
        6: uiText("降落", "Land"), 7: uiText("返场", "Return"), 8: uiText("跟随", "Follow"), 9: uiText("精准降落", "Precision Land"),
      };
      return autoModes[sub] || uiText("自动({0})", "Auto ({0})", sub);
    }
    const modes: Record<number, string> = {
      1: uiText("手动", "Manual"), 2: uiText("高度", "Altitude"), 3: uiText("位置", "Position"), 5: uiText("特技", "Acro"), 6: 'Offboard',
      7: uiText("增稳", "Stabilized"), 8: 'Rattitude',
    };
    return modes[main] || `PX4(${main})`;
  }
  return status.base_mode & 1 ? uiText("自定义({0})", "Custom ({0})", status.custom_mode) :
    status.base_mode & 4 ? uiText("自动", "Auto") : status.base_mode & 8 ? uiText("引导", "Guided") : uiText("手动", "Manual");
}

function ScenePx4Status({ controller }: { controller: FlightControllerStatus | null }) {
  const px4 = controller?.autopilot === 12 && controller.heartbeat_alive && !controller.status_stale ? controller : null;
  const arming = px4?.armed === true ? 'armed' : px4?.armed === false ? 'disarmed' : 'unknown';
  const mode = px4 && Number.isFinite(px4.custom_mode) ? flightMode(px4) : '—';
  return <span className="scene-px4-status" role="status" title={uiText("仿真机上报的 PX4 飞控状态", "PX4 status reported by the simulator")}>
    <span>{uiText("PX4 模式", "PX4 Mode")} <b>{mode}</b></span>
    <span className="scene-px4-arming" data-state={arming}>
      {arming === 'armed' ? uiText("已解锁", "Armed") : arming === 'disarmed' ? uiText("未解锁", "Disarmed") : uiText("解锁状态未知", "Arming status unknown")}
    </span>
  </span>;
}

function confirmRunExistingModel(model: string, error: unknown, action: 'start' | 'restart'): boolean {
  const detail = error instanceof Error ? error.message : String(error);
  const verb = action === 'start' ? uiText('启动', 'Start') : uiText('重新运行', 'Restart');
  return window.confirm(
    uiText("本地模型同步失败：\n{0}\n\n是否{1}仿真机上现有的 {2}？本地新增或修改的模块不会生效。\n\n确定 = 使用板上现有模型；取消 = 留在编辑器修正配置。", "Local model sync failed:\n{0}\n\n{1} {2} using the copy already on the simulator? Local changes will be skipped.\n\nChoose OK to use the simulator copy, or Cancel to return to the editor.", detail, verb, model),
  );
}

// These IDs are unique in the PX4 board configurations used by this project.
// Other IDs can be shared by different boards and must remain unidentified.
const UNEXPECTED_EXIT = ['JSBSim 任务异常退出', 'JSBSim exited unexpectedly'] as const;

const PX4_BOARD_MODELS: Record<number, string> = {
  get 0x0033() { return uiText("PX4 FMU v5X 系列", "PX4 FMU v5X Series"); },
  get 0x0035() { return uiText("PX4 FMU v6X 系列", "PX4 FMU v6X Series"); },
  0x0039: 'ARK FMU v6X',
  0x003a: 'ARK Pi6X',
  0x004e: 'Holybro Pix32 v5',
  0x1012: 'CubePilot Cube Yellow',
  0x1013: 'Matek H743 Slim',
  0x1016: 'CubePilot Cube Orange',
  0x1017: 'mRo Pixracer Pro',
  0x1022: 'mRo Control Zero Classic',
  0x1023: 'mRo Control Zero H7',
  0x1024: 'mRo Control Zero H7 OEM',
  0x1058: 'CubePilot Cube Orange+',
};

function flightControllerModel(status: FlightControllerStatus): string {
  if (status.status_stale) return '--';
  const model = status.heartbeat_alive ? status.model_name?.trim() : '';
  if (model) {
    const vendor = status.vendor_name?.trim();
    return vendor && !model.toLowerCase().includes(vendor.toLowerCase()) ? `${vendor} ${model}` : model;
  }
  const usbProduct = !status.network_configured && status.usb_connected ? status.usb_product?.trim() : '';
  if (usbProduct && !/^(PX4|ArduPilot|CDC ACM Serial|USB Serial|USB CDC|NuttX CDC\/ACM)$/i.test(usbProduct)) return usbProduct;
  if (status.heartbeat_alive && status.autopilot === 12 && status.board_id_available && status.board_id != null) {
    const boardModel = PX4_BOARD_MODELS[status.board_id];
    return boardModel ? uiText("{0}（Board ID 推断）", "{0} (inferred from board ID)", boardModel) : uiText("未识别", "Unknown");
  }
  return uiText("未识别", "Unknown");
}

function flightControllerUsbId(status: FlightControllerStatus): string {
  if (status.status_stale || !status.usb_connected || !status.usb_info_available ||
      status.usb_vendor_id == null || status.usb_product_id == null) return '--';
  return `${status.usb_vendor_id.toString(16).toUpperCase().padStart(4, '0')}:${status.usb_product_id.toString(16).toUpperCase().padStart(4, '0')}`;
}

function flightControllerFirmware(autopilot: number): string {
  if (autopilot === 12) return 'PX4';
  if (autopilot === 3) return 'ArduPilot';
  return uiText("MAVLink 类型 {0}", "MAVLink type {0}", autopilot);
}

function readVariableCache(key: string): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

const SIM_TARGET_CACHE_KEY = 'jsbsim-last-simulation-target';

function readSavedSimulationTarget(): { script: string; model: string } {
  try {
    const value = JSON.parse(localStorage.getItem(SIM_TARGET_CACHE_KEY) || '{}');
    return {
      script: typeof value?.script === 'string' ? value.script : '',
      model: typeof value?.model === 'string' ? value.model : '',
    };
  } catch {
    return { script: '', model: '' };
  }
}

function saveSimulationTarget(script: string, model: string) {
  localStorage.setItem(SIM_TARGET_CACHE_KEY, JSON.stringify({ script, model }));
}

function scriptEditorCacheKey(path: string) {
  const file = path.split('/').pop() || path;
  return `jsbsim-script-editor:${file}`;
}

function readSavedScriptEditor(path: string): ScriptEditorValue | null {
  if (!path) return null;
  try {
    const value = JSON.parse(localStorage.getItem(scriptEditorCacheKey(path)) || 'null');
    return value && typeof value.name === 'string' ? value : null;
  } catch {
    return null;
  }
}

function parseScriptEditorValue(file: string, xml: string): ScriptEditorValue {
  validateXmlSource(xml, file);
  const documentXml = new DOMParser().parseFromString(xml, 'application/xml');
  if (documentXml.querySelector('parsererror')) throw new Error(uiText("脚本 XML 解析失败: {0}", "Script XML parsing failed: {0}", file));
  const aircraft = documentXml.querySelector('use')?.getAttribute('aircraft')?.trim();
  if (!aircraft) throw new Error(uiText("脚本 {0} 未声明 <use aircraft=\"...\">", "Script {0} does not declare <use aircraft=\"...\"", file));
  return {
    name: file,
    aircraft,
    initialize: documentXml.querySelector('use')?.getAttribute('initialize') || '',
    start: documentXml.querySelector('run')?.getAttribute('start') || '0',
    end: documentXml.querySelector('run')?.getAttribute('end') || '',
    dt: documentXml.querySelector('run')?.getAttribute('dt') || '',
    events: Array.from(documentXml.querySelectorAll('event')).map(event => ({
      name: event.getAttribute('name') || uiText("未命名事件", "Unnamed Event"),
      condition: event.querySelector('condition')?.textContent?.trim().replace(/\s+/g, ' ') || uiText("无条件", "Unconditional"),
      sets: Array.from(event.querySelectorAll('set')).map(set => ({ name: set.getAttribute('name') || '', value: set.getAttribute('value') || '' })),
      notifies: Array.from(event.querySelectorAll('notify')).map(notify => notify.textContent?.trim().replace(/\s+/g, ' ') || notify.getAttribute('name') || ''),
    })),
  };
}

function directChildren(element: Element, tagName: string): Element[] {
  return Array.from(element.children).filter(child => child.tagName.toLowerCase() === tagName);
}

function setOptionalAttribute(element: Element, name: string, value: string) {
  const normalized = value.trim();
  if (normalized) element.setAttribute(name, normalized);
  else element.removeAttribute(name);
}

/** Patch the downloaded runscript DOM so comments and unsupported attributes survive. */
function serializeRunScript(sourceXml: string, value: ScriptEditorValue): string {
  const documentXml = new DOMParser().parseFromString(sourceXml, 'application/xml');
  if (documentXml.querySelector('parsererror')) throw new Error(uiText("原始脚本 XML 无法解析", "Original script XML could not be parsed"));
  const use = documentXml.querySelector('runscript > use, use');
  const run = documentXml.querySelector('runscript > run, run');
  if (!use || !run) throw new Error(uiText("脚本缺少 <use> 或 <run> 节点", "Script is missing <use> or <run> node"));

  setOptionalAttribute(use, 'aircraft', value.aircraft);
  setOptionalAttribute(use, 'initialize', value.initialize);
  setOptionalAttribute(run, 'start', value.start);
  setOptionalAttribute(run, 'end', value.end);
  setOptionalAttribute(run, 'dt', value.dt);

  const existingEvents = directChildren(run, 'event');
  value.events.forEach((editedEvent, eventIndex) => {
    const eventElement = existingEvents[eventIndex] || documentXml.createElement('event');
    if (!existingEvents[eventIndex]) run.appendChild(eventElement);
    setOptionalAttribute(eventElement, 'name', editedEvent.name);

    let condition = directChildren(eventElement, 'condition')[0];
    if (!condition) {
      condition = documentXml.createElement('condition');
      eventElement.insertBefore(condition, eventElement.firstChild);
    }
    condition.textContent = editedEvent.condition.trim() ? ` ${editedEvent.condition.trim()} ` : '';

    const existingSets = directChildren(eventElement, 'set');
    editedEvent.sets.forEach((editedSet, setIndex) => {
      const setElement = existingSets[setIndex] || documentXml.createElement('set');
      if (!existingSets[setIndex]) {
        const notify = directChildren(eventElement, 'notify')[0];
        eventElement.insertBefore(setElement, notify || null);
      }
      setOptionalAttribute(setElement, 'name', editedSet.name);
      setOptionalAttribute(setElement, 'value', editedSet.value);
    });
    existingSets.slice(editedEvent.sets.length).forEach(element => element.remove());

    const existingNotifies = directChildren(eventElement, 'notify');
    editedEvent.notifies.forEach((editedNotify, notifyIndex) => {
      const notifyElement = existingNotifies[notifyIndex] || documentXml.createElement('notify');
      if (!existingNotifies[notifyIndex]) eventElement.appendChild(notifyElement);
      const text = editedNotify.trim();
      const originalText = notifyElement.textContent?.trim().replace(/\s+/g, ' ') || notifyElement.getAttribute('name') || '';
      // An untouched <notify> may contain many <property> children and other
      // JSBSim metadata. Keep that structure when editing another field.
      if (existingNotifies[notifyIndex] && text === originalText) return;
      if (notifyElement.hasAttribute('name')) {
        setOptionalAttribute(notifyElement, 'name', text);
      } else {
        const properties = directChildren(notifyElement, 'property');
        if (!text) {
          properties.forEach(element => element.remove());
          return;
        }
        const property = properties[0] || documentXml.createElement('property');
        if (!properties[0]) notifyElement.appendChild(property);
        property.textContent = text;
        properties.slice(1).forEach(element => element.remove());
      }
    });
    existingNotifies.slice(editedEvent.notifies.length).forEach(element => element.remove());
  });
  existingEvents.slice(value.events.length).forEach(element => element.remove());

  return new XMLSerializer().serializeToString(documentXml);
}

function formatCondition(condition: string): string {
  return condition
    .replace(/\bAND\b/gi, '∧')
    .replace(/\bOR\b/gi, '∨')
    .replace(/\bNOT\b/gi, '¬')
    .replace(/\b(nq|ne)\b/gi, '≠')
    .replace(/\b(le)\b/gi, '≤')
    .replace(/\b(ge)\b/gi, '≥')
    .replace(/\blt\b/gi, '<')
    .replace(/\bgt\b/gi, '>')
    .replace(/\beq\b/gi, '=')
    .replace(/\bproduct\b/gi, '×')
    .replace(/\bdifference\b/gi, '−')
    .replace(/\bquotient\b/gi, '÷')
    .replace(/\bsum\b/gi, 'Σ')
    .replace(/\b(avg|average)\b/gi, uiText("平均", "avg"))
    .replace(/\bpow\b/gi, uiText("幂", "pow"))
    .replace(/\bsqrt\b/gi, '√')
    .replace(/\b(abs)\b/gi, '|·|')
    .replace(/\b(mod)\b/gi, ' mod ')
    .replace(/\b(pi)\b/gi, 'π')
    .replace(/\b(ifthen)\b/gi, uiText("条件选择", "ifthen"))
    .replace(/\b(switch)\b/gi, uiText("分支选择", "switch"))
    .replace(/\s*&&\s*/g, ' ∧ ')
    .replace(/\s*\|\|\s*/g, ' ∨ ')
    .replace(/!=/g, ' ≠ ')
    .replace(/>=/g, ' ≥ ')
    .replace(/<=/g, ' ≤ ')
    .replace(/==/g, ' = ')
    .replace(/(^|\s)!\s*/g, '$1¬ ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitCondition(condition: string): [string, string, string] {
  const match = condition.match(/^\s*(.*?)\s*(<=|>=|!=|==|<|>|=|\ble\b|\bge\b|\blt\b|\bgt\b|\beq\b|\bnq\b)\s*(.*?)\s*$/i);
  return match ? [match[1], match[2], match[3]] : [condition, '==', ''];
}

type Submenu = 'model' | 'script' | null;
type SimPhase = 'idle' | 'starting' | 'running' | 'stopping' | 'restarting' | 'pausing' | 'paused' | 'resuming' | 'loading';
const COMMAND_PHASE: Record<EditorInstanceAction, SimPhase> = {
  start: 'starting', stop: 'stopping', pause: 'pausing', resume: 'resuming', restart: 'restarting',
};
type NetworkCounter = { at: number; rxBytes: number; txBytes: number };
type NetworkRate = { rx: number; tx: number };
type NetworkPort = 'eth0' | 'eth1';
type NetworkHistorySample = { at: number; name: NetworkPort; rx: number; tx: number };
type McapCounter = { at: number; bytes: number };
type Temperatures = { cpuC: number | null; ssdC: number | null };
type TemperatureSample = Temperatures & { at: number };

function formatMcapBytes(bytes: number): string {
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(1)} GiB`;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MiB`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function formatNetworkRate(bytesPerSecond: number): string {
  if (bytesPerSecond >= 1048576) return `${(bytesPerSecond / 1048576).toFixed(2)} MiB/s`;
  return `${(bytesPerSecond / 1024).toFixed(1)} KiB/s`;
}

export default function SimMenu({ projectRun, inFlightScene = false, scenePx4StatusHost, onSceneRuntimeChange, statusOnly = false, flightControllerInstance, flightControllerBindings = {}, selectedInstance, onOpenInstanceHil, instanceCommand, onInstanceCommand, checkingStartupInstance, startupInstanceSync, loading: parentLoading = false, messageControl, onLog, fleetControls, onOpenRemoteModel, onSyncRemoteModel, selectedModelFromLibrary = '' }: SimMenuProps) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const scopedInstance = selectedInstance && selectedInstance.id !== '01' ? selectedInstance : undefined;
  const scopedInstanceId = scopedInstance?.id;
  const usesInstanceFdm = !!scopedInstanceId;
  const usesPrimaryRuntime = !statusOnly && !scopedInstance;
  const { telemetry } = useSimSocket();
  const savedTargetRef = useRef(readSavedSimulationTarget());
  const [open, setOpen] = useState(false);
  const [submenu, setSubmenu] = useState<Submenu>(null);
  const [running, setRunning] = useState(false);
  const [external, setExternal] = useState(false);
  const [localRuntime, setLocalRuntime] = useState(false);
  const [modelDefaultsActive, setModelDefaultsActive] = useState(false);
  const [builtinSession, setBuiltinSession] = useState(false);
  const builtinSelected = useRef(false), builtinCanvasLoaded = useRef(false);
  const [connected, setConnected] = useState(false);
  const [statusReceived, setStatusReceived] = useState(false);
  const [cpuLoad, setCpuLoad] = useState<number | null>(null);
  const [cpuCores, setCpuCores] = useState<number[]>([]);
  const [flightControllers, setFlightControllers] = useState<Record<string, FlightControllerStatus>>({});
  const [reportedModels, setReportedModels] = useState<Record<string, string>>({});
  const [usbPorts, setUsbPorts] = useState<Set<string> | null>(null);
  const currentFlightInstance = flightControllerInstance ?? selectedInstance?.id ?? '01';
  const [cardInstance, setCardInstance] = useState(currentFlightInstance);
  const flightController = flightControllers[currentFlightInstance] ?? null;
  const cardBinding = flightControllerBindings[cardInstance];
  const controllerChoices = [...new Set([currentFlightInstance, cardInstance,
    ...Object.keys(flightControllerBindings), ...Object.keys(reportedModels), ...Object.keys(flightControllers)])].sort();
  const [panel, setPanel] = useState<StatusPanel | null>(null);
  const flightCardOpen = panel?.source === 'link';
  const probeUsbPorts = flightCardOpen && external && connected && Object.entries(flightControllerBindings).some(([id, binding]) =>
    binding.endpoint?.startsWith('/dev/ttyACM') && (!flightControllers[id] || flightControllers[id].status_stale));
  useEffect(() => {
    setUsbPorts(null);
    if (!probeUsbPorts) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const ports = await listSimulatorUsbSerialPorts().catch(() => null);
      if (!active) return;
      setUsbPorts(ports);
      timer = setTimeout(poll, 2000);
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [probeUsbPorts]);
  const usbPortMissing = (id: string) => {
    const endpoint = flightControllerBindings[id]?.endpoint;
    const report = flightControllers[id];
    return !!(probeUsbPorts && usbPorts && endpoint?.startsWith('/dev/ttyACM') &&
      (!report || report.status_stale) && !usbPorts.has(endpoint));
  };
  const cardUsbMissing = usbPortMissing(cardInstance);
  const cardController = cardUsbMissing ? null : flightControllers[cardInstance] ?? null;
  useEffect(() => {
    if (!flightCardOpen) return;
    let active = true;
    setReportedModels({});
    void simListInstances().then(instances => {
      if (active) setReportedModels(Object.fromEntries(instances.flatMap(instance =>
        instance.model ? [[instance.instance_id, instance.model]] : [])));
    }).catch(() => {});
    return () => { active = false; };
  }, [flightCardOpen]);
  const detailView = panel ? statusDetail(panel.source) : undefined;
  const openStatus = (source: StatusSource, anchor: HTMLElement, selection = statusCurves[source]) => {
    setOpen(false);
    if (source === 'link') setCardInstance(currentFlightInstance);
    setPanel(current => current?.anchor === anchor ? null : {
      source, anchor, selection, view: statusDetail(source) ?? 'chart',
    });
  };
  const showStatusView = (view: StatusView) => setPanel(current => current && {...current, view});
  const closeStatus = () => {
    const trigger = panel?.anchor;
    const focusTarget = trigger?.getClientRects().length ? trigger :
      trigger?.closest('.sim-runtime-metrics')?.querySelector<HTMLElement>('.sim-metric-trigger');
    focusTarget?.focus({preventScroll: true});
    setPanel(null);
  };
  const leaveChart = () => detailView ? showStatusView(detailView) : closeStatus();
  const openDetailChart = () => setPanel(current => current && {
    ...current, selection: statusCurves[current.source], view: 'chart',
  });
  const detailChartLink = <button type="button" className="status-curve-link" onClick={openDetailChart}>
    {tr('查看曲线详情', 'View Curve Details')}<span aria-hidden="true">→</span>
  </button>;
  const metricAction = (kind: RuntimeMetricKind, selection?: HistorySelection) => ({
    expanded: panel?.source === kind,
    onClick: (event: ReactMouseEvent<HTMLButtonElement>) => openStatus(kind, event.currentTarget, selection),
  });
  const [mcapStatus, setMcapStatus] = useState<McapStatus | null>(null);
  const [mcapRate, setMcapRate] = useState<number | null>(null);
  const mcapCounterRef = useRef<McapCounter | null>(null);
  const [resourceHistory, setResourceHistory] = useState<BoardHistory['resources']>([]);
  const recordResources = useCallback((memory: number | null, bytes: number | null, fresh: boolean) => {
    const at = Date.now();
    setResourceHistory(history => {
      const last = history[history.length - 1];
      if (last && at - last.at < 950 && last.memory === memory && last.bytes === bytes && last.fresh === fresh) return history;
      return [...history.filter(sample => at - sample.at <= 121000), {at, memory, bytes, fresh}];
    });
  }, []);
  const [healthFresh, setHealthFresh] = useState(false);
  const [temperatures, setTemperatures] = useState<Temperatures>({ cpuC: null, ssdC: null });
  const [temperatureHistory, setTemperatureHistory] = useState<TemperatureSample[]>([]);
  const recordTemperatures = useCallback((values: Temperatures) => {
    setTemperatures(values);
    const now = Date.now();
    setTemperatureHistory(history => {
      const last = history[history.length - 1];
      // Keep a one-second trace of the latest reported sensor values, while
      // recording changes and missing readings immediately to preserve gaps.
      if (last && now - last.at < 1000 && last.cpuC === values.cpuC && last.ssdC === values.ssdC) return history;
      return [...history, { at: now, ...values }]
        .filter(sample => now - sample.at <= MAX_PERFORMANCE_PERIOD_SECONDS * 4 * 1000);
    });
  }, []);
  const [memory, setMemory] = useState<{ total: number; used: number; free: number; percent: number } | null>(null);
  const [fdmRunMs, setFdmRunMs] = useState<number | null>(null);
  const [fdmIsWindow, setFdmIsWindow] = useState(false);
  const [fdmDetails, setFdmDetails] = useState<FdmWindowStats | null>(null);
  const fdmSampleKeyRef = useRef<string | null>(null);
  const fdmSampleSourceRef = useRef<string | null>(null);
  const [simulationDt, setSimulationDt] = useState<number | null>(null);
  const [fdmHistory, setFdmHistory] = useState<{ at: number; value: number; peak: number; samples: number }[]>([]);
  const appendFdmSample = useCallback((value: number, peak: number, samples: number) => {
    const at = Date.now();
    setFdmHistory(history => [...history, { at, value, peak, samples }]
      .filter(sample => at - sample.at <= MAX_PERFORMANCE_PERIOD_SECONDS * 4 * 1000));
  }, []);
  const performancePopupOpen = panel?.view === 'overview';
  const [hiddenPerformanceSeries, setHiddenPerformanceSeries] = useState<Record<string, boolean>>({});
  const togglePerformanceSeries = (series: string) => {
    setHiddenPerformanceSeries(hidden => ({ ...hidden, [series]: !hidden[series] }));
  };
  const [performancePeriod, setPerformancePeriod] = useState(readPerformancePeriod);
  const [fdmMultiplier, setFdmMultiplier] = useState<1 | 2 | 3 | 4>(1);
  const fdmWindow = performancePeriod * fdmMultiplier;
  const [cpuHistory, setCpuHistory] = useState<{ at: number; values: number[] }[]>([]);
  const networkCounterRef = useRef<Record<string, NetworkCounter>>({});
  const networkSeenRef = useRef<Record<string, number>>({});
  const [networkRates, setNetworkRates] = useState<Record<string, NetworkRate>>({});
  const [networkHistory, setNetworkHistory] = useState<NetworkHistorySample[]>([]);
  const [networkAvailable, setNetworkAvailable] = useState<string[]>([]);
  const [networkReported, setNetworkReported] = useState(false);
  const [remoteState, setRemoteState] = useState('disconnected');
  const [paused, setPaused] = useState(false);
  const [currentScript, setCurrentScript] = useState<string | null>(null);
  const [currentModel, setCurrentModel] = useState<string | null>(null);
  const [tests, setTests] = useState<TestScript[]>([]);
  const [models, setModels] = useState<AircraftModel[]>([]);
  const [selectedTest, setSelectedTest] = useState(() => readSavedSimulationTarget().script);
  const [selectedModel, setSelectedModel] = useState(() => readSavedSimulationTarget().model);
  /* The bridge clears status.model/status.script after STOP.  Keep the
   * user's last valid launch target independently so STOP never forces an
   * unnecessary second model selection before START can be used again. */
  const [preparedTarget, setPreparedTarget] = useState(() => readSavedSimulationTarget());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<SimPhase>('idle');
  const [scriptEditor, setScriptEditor] = useState<ScriptEditorValue>(() =>
    readSavedScriptEditor(savedTargetRef.current.script) || { name: '', aircraft: '', initialize: '', start: '', end: '', dt: '', events: [] });
  const [scriptEditorExpanded, setScriptEditorExpanded] = useState(false);
  const [globalVariables, setGlobalVariables] = useState<string[]>(() => Array.from(new Set([
    ...readVariableCache('jsbsim-global-variables'),
    ...readVariableCache('jsbsim-available-variables'),
  ])));

  useEffect(() => {
    if (!usesPrimaryRuntime || builtinSession) return;
    if (selectedTest || selectedModel || preparedTarget.script || preparedTarget.model) {
      saveSimulationTarget(
        selectedTest || preparedTarget.script,
        selectedModel || preparedTarget.model,
      );
    }
  }, [usesPrimaryRuntime, builtinSession, selectedTest, selectedModel, preparedTarget]);

  useEffect(() => {
    const updatePeriod = () => setPerformancePeriod(readPerformancePeriod());
    window.addEventListener('jsbsim-local-settings-changed', updatePeriod);
    return () => window.removeEventListener('jsbsim-local-settings-changed', updatePeriod);
  }, []);

  const wrapRef = useRef<HTMLDivElement>(null);
  const scriptSourceRef = useRef<{ path: string; xml: string }>({ path: '', xml: '' });
  useEffect(() => {
    const update = (event: Event) => {
      const paths = (event as CustomEvent<string[]>).detail || [];
      setGlobalVariables(Array.from(new Set([...paths, ...readVariableCache('jsbsim-global-variables')])));
    };
    window.addEventListener('jsbsim-variables-updated', update);
    return () => window.removeEventListener('jsbsim-variables-updated', update);
  }, []);
  /* Once this UI has issued a lifecycle command, its successful result is
   * authoritative.  The NuttX bridge reports asynchronously over UDP and a
   * status poll must never alternate the Start/Stop button with stale frames. */
  const localLifecycleControlUntilRef = useRef(0);
  const launchInProgressRef = useRef(false);
  const crashReportedRef = useRef(false);
  const logSink = useRef(onLog);
  useEffect(() => { logSink.current = onLog; }, [onLog]);
  const appendLog = useCallback((message: string) => {
    logSink.current?.(message);
  }, []);

  useEffect(() => {
    if (!usesPrimaryRuntime || builtinSession) return;
    const path = savedTargetRef.current.script;
    if (!path) return;
    let cancelled = false;
    const file = path.split('/').pop() || path;
    void ftpDownloadScript(file).then(script => {
      if (cancelled || builtinSelected.current) return;
      const value = parseScriptEditorValue(file, script.xml);
      scriptSourceRef.current = { path: path.startsWith('scripts/') ? path : `scripts/${file}`, xml: script.xml };
      localStorage.setItem(scriptEditorCacheKey(path), JSON.stringify(value));
      setScriptEditor(value);
      setSelectedModel(value.aircraft);
      setPreparedTarget({ script: path, model: value.aircraft });
    }).catch(error => appendLog(uiText("恢复脚本编辑失败: {0}", "Restore script editing failed: {0}", error?.message || error)));
    return () => { cancelled = true; };
    // Restore once at startup; parent log callback identity is not stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [builtinSession, usesPrimaryRuntime]);

  useEffect(() => {
    if (!usesPrimaryRuntime) return;
    let disposed = false, polling = false;
    const detect = async () => {
      if (polling) return; polling = true;
      try {
        const state = await getLocalSimulator();
        if (disposed || !state?.active || !state.activeConfig?.bundled) return;
        setBuiltinSession(true);
        const model = state.defaultModel, file = state.defaultScript;
        if (!state.ready || !model || !file || builtinCanvasLoaded.current) return;
        // An existing canvas or an explicit library selection owns the start target.
        const canvas = useFlowStore.getState();
        const existing = selectedInstance?.model || lastLibraryModelRef.current || canvas.xmlFiles.find(f => f.category === 'main')?.path.split('/')[1];
        const target = existing || model;
        const script = target === model ? file : '';
        if (!builtinSelected.current) {
          builtinSelected.current = true;
          setSelectedTest(script);
          setSelectedModel(target);
          setPreparedTarget({script, model:target});
          if (!script) setScriptEditor({ name:'', aircraft:'', initialize:'', start:'', end:'', dt:'', events:[] });
        }
        if (script) {
          const source = await ftpDownloadScript(file);
          if (disposed || lastLibraryModelRef.current && lastLibraryModelRef.current !== model) return;
          setScriptEditor(parseScriptEditorValue(file, source.xml));
          scriptSourceRef.current = { path: 'scripts/' + file, xml: source.xml };
          if (!useFlowStore.getState().nodes.length && onOpenRemoteModel) await onOpenRemoteModel(model);
        }
        builtinCanvasLoaded.current = true;
      } catch (error) { if (!disposed) appendLog(uiText("内置模型界面准备：{0}", "Internal model interface preparation: {0}", String(error))); }
      finally { polling = false; }
    };
    void detect(); const timer = setInterval(() => void detect(), 1500);
    return () => { disposed = true; clearInterval(timer); };
    // Bind only to the owning menu; toolbar callbacks change every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usesPrimaryRuntime]);

  const loadLists = useCallback(async () => {
    try {
      const [testList, modelList] = await Promise.all([
        simListTests(),
        simListModels(),
      ]);
      setTests(testList);
      setModels(modelList);
    } catch (err: any) {
      console.error('[SimMenu] Failed to load lists:', err);
      const message = err?.message || String(err) || uiText("无法读取 NuttX 模型目录", "Unable to read NuttX model directory");
      setError(uiText("模型/脚本列表加载失败: {0}", "Failed to load model/script list: {0}", message));
      onLog?.(uiText("FTP 列表加载失败: {0}", "FTP list failed to load: {0}", message));
    }
  }, [onLog]);

  const checkStatus = useCallback(async (active: () => boolean) => {
    try {
      const status = await simGetStatus(scopedInstanceId);
      if (!active()) return;
      setExternal(!!status.external);
      setStatusReceived(true);
      setLocalRuntime(!!status.local);
      setConnected(!!status.connected);
      setCpuLoad(typeof status.cpu === 'number' ? status.cpu : null);
      const cores = Array.isArray(status.cpuCores) && status.cpuCores.every(value =>
        Number.isFinite(value) && value >= 0 && value <= 100) ? status.cpuCores : [];
      setCpuCores(cores);
      // A short loss of the desktop transport must not erase the board's
      // independently reported flight-controller state. The backend marks a
      // cached record stale once it has genuinely aged out.
      setFlightControllers(status.flightControllers ?? (status.flightController ? { '01': status.flightController } : {}));
      const fresh = !!status.connected && typeof status.healthAgeMs === 'number' && status.healthAgeMs >= 0 &&
        status.healthAgeMs <= 1500;
      setHealthFresh(fresh);
      const validTemperature = (value: unknown, min: number, max: number) =>
        fresh && typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null;
      recordTemperatures({
        cpuC: validTemperature(status.temperatures?.cpuC, -40, 125),
        ssdC: validTemperature(status.temperatures?.ssdC, -100.15, 199.85),
      });
      const mcap = fresh ? status.mcap || null : null;
      setMcapStatus(mcap);
      if (!mcap?.recording || mcap.stopping || mcap.bufferFull || !Number.isSafeInteger(mcap.recordedBytes)) {
        mcapCounterRef.current = null;
        setMcapRate(null);
      } else {
        const now = Date.now();
        const previous = mcapCounterRef.current;
        if (!previous || mcap.recordedBytes < previous.bytes) {
          mcapCounterRef.current = { at: now, bytes: mcap.recordedBytes };
          setMcapRate(null);
        } else if (now - previous.at >= 900) {
          setMcapRate((mcap.recordedBytes - previous.bytes) * 1000 / (now - previous.at));
          mcapCounterRef.current = { at: now, bytes: mcap.recordedBytes };
        }
      }
      setNetworkReported(Array.isArray(status.network));
      if (!fresh) {
        networkCounterRef.current = {};
        networkSeenRef.current = {};
        setNetworkRates({});
        setNetworkAvailable([]);
      } else {
        const counters = Array.isArray(status.network) ? status.network : [];
        const now = Date.now();
        const available = counters.filter(counter =>
          (counter.name === 'eth0' || counter.name === 'eth1') &&
          Number.isSafeInteger(counter.rxBytes) && counter.rxBytes >= 0 &&
          Number.isSafeInteger(counter.txBytes) && counter.txBytes >= 0);
        for (const counter of available) networkSeenRef.current[counter.name] = now;
        const visible = ['eth0', 'eth1'].filter(name =>
          networkSeenRef.current[name] != null && now - networkSeenRef.current[name] < 2000);
        setNetworkAvailable(visible);
        for (const name of ['eth0', 'eth1']) {
          if (!visible.includes(name)) {
            delete networkCounterRef.current[name];
          }
        }
        for (const counter of available) {
          const previous = networkCounterRef.current[counter.name];
          if (!previous || counter.rxBytes < previous.rxBytes || counter.txBytes < previous.txBytes) {
            networkCounterRef.current[counter.name] = { at: now, rxBytes: counter.rxBytes, txBytes: counter.txBytes };
            if (previous) setNetworkHistory(history => history.filter(sample => sample.name !== counter.name));
            setNetworkRates(rates => {
              const next = { ...rates };
              delete next[counter.name];
              return next;
            });
          } else if (now - previous.at >= 900) {
            const seconds = (now - previous.at) / 1000;
            const rate = {
              rx: (counter.rxBytes - previous.rxBytes) / seconds,
              tx: (counter.txBytes - previous.txBytes) / seconds,
            };
            setNetworkRates(rates => ({ ...rates, [counter.name]: rate }));
            setNetworkHistory(history => [...history, { at: now, name: counter.name as NetworkPort, ...rate }]
              .filter(sample => now - sample.at <= MAX_PERFORMANCE_PERIOD_SECONDS * 4 * 1000));
            networkCounterRef.current[counter.name] = { at: now, rxBytes: counter.rxBytes, txBytes: counter.txBytes };
          }
        }
      }
      const remoteMemory = status.memory;
      const validMemory = remoteMemory && Number.isFinite(remoteMemory.percent) &&
        remoteMemory.percent >= 0 && remoteMemory.percent <= 100 ? remoteMemory : null;
      setMemory(validMemory);
      const bytes = mcap && Number.isSafeInteger(mcap.recordedBytes) && mcap.recordedBytes >= 0 ? mcap.recordedBytes : null;
      recordResources(fresh && validMemory ? validMemory.percent : null, bytes, fresh);
      if (usesInstanceFdm) {
        const instance = status.connected ? status.instanceFdm : null;
        const window = instance?.fdmWindow;
        const running = instance?.state === 'running' && instance.ageMs >= 0 && instance.ageMs < INSTANCE_FRESH_MS;
        const value = window ? (window.samples > 0 ? window.averageMs : null) : instance?.fdmRunMs;
        const usableValue = typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
        setFdmRunMs(running ? usableValue : null);
        if (running) {
          setFdmIsWindow(!!window);
          const source = `${scopedInstanceId}:${instance.model}:${instance.treeGeneration ?? ''}:${window ? 'window' : 'sample'}`;
          if (source !== fdmSampleSourceRef.current) {
            fdmSampleSourceRef.current = source;
            fdmSampleKeyRef.current = null;
            setFdmHistory([]);
          }
          const sequence = window ? window.sequence : instance.timestamp;
          const peak = window?.maxMs ?? usableValue;
          if (usableValue != null && peak != null && Number.isFinite(peak) && peak >= usableValue &&
              sequence != null && String(sequence) !== fdmSampleKeyRef.current) {
            fdmSampleKeyRef.current = String(sequence);
            appendFdmSample(usableValue, peak, window?.samples ?? 1);
          }
        }
      } else {
        const window = status.fdmWindow;
        const validWindow = window && window.samples > 0 && Number.isFinite(window.averageMs) && Number.isFinite(window.maxMs)
          ? window : null;
        const value = validWindow?.averageMs ?? status.fdmRunMs;
        const usableValue = typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
        setFdmRunMs(fresh ? usableValue : null);
        const running = status.state === 'running';
        setFdmDetails(fresh && running ? validWindow : null);
        if (!fresh || !running) {
          fdmSampleKeyRef.current = null;
          if (!running) fdmSampleSourceRef.current = null;
        } else {
          setFdmIsWindow(!!validWindow);
          const sampleSource = `${status.model || ''}:${validWindow ? 'window' : 'sample'}`;
          if (sampleSource !== fdmSampleSourceRef.current) {
            fdmSampleSourceRef.current = sampleSource;
            fdmSampleKeyRef.current = null;
            setFdmHistory([]);
          }
          const sampleKey = validWindow?.sequence != null ? `${sampleSource}:${validWindow.sequence}` : null;
          if (usableValue != null && !launchInProgressRef.current &&
              (sampleKey === null || sampleKey !== fdmSampleKeyRef.current)) {
            fdmSampleKeyRef.current = sampleKey;
            appendFdmSample(usableValue, validWindow?.maxMs ?? usableValue, validWindow?.samples ?? 1);
          }
        }
      }
      const remoteSimulationDt = Number(status.simulationDt);
      setSimulationDt(Number.isFinite(remoteSimulationDt) && remoteSimulationDt > 0
        ? remoteSimulationDt : null);
      if (fresh && cores.length) {
        const now = Date.now();
        setCpuHistory(history => [...history, { at: now, values: cores }]
          .filter(sample => now - sample.at <= MAX_PERFORMANCE_PERIOD_SECONDS * 4 * 1000));
      }
      setRemoteState(status.state || (status.connected ? 'waiting' : 'disconnected'));
      /* LOAD recreates the remote task and may briefly return the old
       * `stopped` snapshot or report disconnected.  Only a confirmed crash
       * may bypass the local command grace period; otherwise that stale
       * snapshot makes the Start button flash back after one status poll. */
      const remoteCrashed = status.state !== 'loading' &&
        (status.taskAlive === false || status.state === 'crashed');
      /* A stopped state has already passed the backend's command-handshake
       * resolution and now comes from the periodic board heartbeat. Let it
       * end the local start grace period immediately when a script finishes. */
      const heartbeatStopped = status.state === 'stopped';
      if (!launchInProgressRef.current &&
          (remoteCrashed || heartbeatStopped || status.state === 'loading' ||
           Date.now() >= localLifecycleControlUntilRef.current)) {
        if (heartbeatStopped) localLifecycleControlUntilRef.current = 0;
        setRunning(status.running);
        setPaused(!!status.paused);
        setPhase(status.state === 'loading' ? 'loading' :
          status.paused || status.state === 'paused' ? 'paused' :
          status.running || status.state === 'running' ? 'running' : 'idle');
      }
      if (!launchInProgressRef.current && remoteCrashed) {
        if (!crashReportedRef.current) {
          crashReportedRef.current = true;
          setError(uiText(...UNEXPECTED_EXIT));
          appendLog(uiText("检测到 NuttX 上的 JSBSim 任务已退出", "The JSBSim job on NutX has been logged out"));
        }
      } else if (status.running) {
        crashReportedRef.current = false;
        setError(current => UNEXPECTED_EXIT.some(message => message === current) ? '' : current);
      }
      setCurrentScript(status.script || null);
      setCurrentModel(status.model || null);
    } catch {
      if (!active()) return;
      setConnected(false);
      setHealthFresh(false);
      recordResources(null, null, false);
      setMcapStatus(null);
      setFdmRunMs(null);
      setFlightControllers(previous => Object.fromEntries(Object.entries(previous).map(([id, controller]) =>
        [id, {...controller, status_stale: true}])));
      mcapCounterRef.current = null;
      networkCounterRef.current = {};
      networkSeenRef.current = {};
      setNetworkRates({});
      recordTemperatures({ cpuC: null, ssdC: null });
    }
  }, [appendLog, recordTemperatures, recordResources, usesInstanceFdm, scopedInstanceId, appendFdmSample]);

  // Refresh the remote lists only when the menu is opened.
  useEffect(() => {
    if (open) {
      void loadLists();
    }
    // The toolbar log callback is recreated by the parent on render.  Do not
    // use that callback identity as a reason to reconnect to FTP repeatedly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Keep the primary start/stop control correct even while the dropdown is
  // closed or the bridge state is changed by another client.
  useEffect(() => {
    let mounted = true, busy = false;
    const poll = async () => {
      if (busy) return;
      busy = true;
      try { await checkStatus(() => mounted); } finally { busy = false; }
    };
    void poll();
    const id = setInterval(poll, 100);
    return () => { mounted = false; clearInterval(id); };
  }, [checkStatus]);

  // The model library is also a simulation source.  Selecting an item there
  // prepares it for the primary "开始" action without forcing an XML upload.
  const lastLibraryModelRef = useRef(selectedModelFromLibrary);
  useEffect(() => {
    if (!selectedModelFromLibrary || lastLibraryModelRef.current === selectedModelFromLibrary) return;
    lastLibraryModelRef.current = selectedModelFromLibrary;
    /* Selecting a run script loads its aircraft into the canvas too.  That
     * model update must not be mistaken for an explicit model selection: it
     * would clear the script context and make the script editor disappear. */
    const scriptModel = scriptEditor.aircraft.trim() || preparedTarget.model;
    if ((selectedTest || preparedTarget.script) && scriptModel === selectedModelFromLibrary) {
      setSelectedModel(selectedModelFromLibrary);
      setPreparedTarget(current => current.script
        ? { ...current, model: selectedModelFromLibrary }
        : current);
      saveSimulationTarget(
        selectedTest || preparedTarget.script,
        selectedModelFromLibrary,
      );
      return;
    }
    setSelectedModel(selectedModelFromLibrary);
    setSelectedTest('');
    setPreparedTarget({ script: '', model: selectedModelFromLibrary });
    setScriptEditor({ name: '', aircraft: '', initialize: '', start: '', end: '', dt: '', events: [] });
    setScriptEditorExpanded(false);
    setPhase('idle');
    saveSimulationTarget('', selectedModelFromLibrary);
    // Only an actual model-library change should replace the selected script.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedModelFromLibrary]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const onDown = (e: globalThis.MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
        setSubmenu(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const startupDialog = useRef<HTMLDialogElement>(null);
  const startupActionInFlight = useRef(false);
  const [startupChoice, setStartupChoice] = useState<'simulator' | 'desktop' | null>(null);
  const [startupDeferred, setStartupDeferred] = useState(false);
  const [startupError, setStartupError] = useState('');
  const showStartupDialog = !!startupInstanceSync && !startupDeferred && startupChoice !== 'desktop';
  useEffect(() => {
    if (showStartupDialog) startupDialog.current?.showModal();
  }, [showStartupDialog]);
  const startupBlocked = checkingStartupInstance || !!startupInstanceSync;
  const runBusy = parentLoading || loading || !!instanceCommand?.action || !!startupChoice ||
    (!scopedInstance && external && connected && remoteState === 'loading');
  const phaseText: Record<SimPhase, string> = {
    idle: uiText("已停止", "Stopped"), starting: uiText("正在启动", "Starting"), running: uiText("运行中", "Running"), stopping: uiText("正在停止", "Stopping"),
    restarting: uiText("正在重新运行", "Restarting"), pausing: uiText("正在暂停", "Pausing"), paused: uiText("已暂停", "Paused"), resuming: uiText("正在继续", "Resuming"), loading: uiText("正在加载模型", "Loading Model"),
  };
  const savedScript = selectedTest || preparedTarget.script || undefined;
  const scriptModel = scriptEditor.aircraft.trim() || preparedTarget.model || selectedModel;
  const boundTarget = selectedInstance && !(inFlightScene && selectedInstance.id === '01' && !selectedInstance.model);
  const launchModel = (boundTarget ? selectedInstance.model : selectedModel || preparedTarget.model) || undefined;
  const launchScript = !modelDefaultsActive && usesPrimaryRuntime && (!boundTarget || (launchModel && scriptModel === launchModel))
    ? savedScript : undefined;
  const instanceLaunchTarget = scopedInstance ??
    (external && !localRuntime && selectedInstance?.id === '01' && selectedInstance.network && !launchScript &&
      launchModel !== 'F450_PX4' ? selectedInstance : undefined);
  const visibleModel = boundTarget ? selectedInstance.model || '' : selectedModel;
  const activeName = launchScript || launchModel || (!scopedInstance && (currentScript || currentModel)) || '';
  const localName = useFlowStore(state => state.xmlFiles.some(file =>
    file.category === 'main' && file.userModel && file.path === `aircraft/${activeName}/${activeName}.xml`)
    ? state.aircraft.name : '');
  const displayName = localName || activeName.split('/').pop()?.replace(/\.xml$/i, '') || '';
  const scriptStart = Number.parseFloat(scriptEditor.start);
  const scriptEnd = Number.parseFloat(scriptEditor.end);
  const totalSimulationTime = Number.isFinite(scriptStart) && Number.isFinite(scriptEnd) && scriptEnd >= scriptStart
    ? scriptEnd - scriptStart
    : null;
  const simulationTime = scopedInstance ? scopedInstance.snapshot?.timestamp : telemetry?.t;
  const elapsedSimulationTime = typeof simulationTime === 'number' && Number.isFinite(simulationTime)
    ? Math.max(0, simulationTime - (!scopedInstance && Number.isFinite(scriptStart) ? scriptStart : 0))
    : null;

  const handleRunSelected = useCallback(async (options?: { model?: string; verifySimulator?: () => Promise<void>; modelDefaults?: boolean; restart?: boolean }) => {
    const modelToSync = options?.model || launchModel;
    const useDefaults = options?.modelDefaults === true;
    const script = useDefaults ? (modelToSync === 'F450_PX4' ? 'F450_PX4_lan.xml' : undefined)
      : options?.verifySimulator ? (scriptModel === options.model ? savedScript : undefined) : launchScript;
    const model = !script ? modelToSync : undefined;
    if (!script && !model) return;
    launchInProgressRef.current = true;
    setLoading(true);
    setPhase(options?.restart ? 'restarting' : 'starting');
    appendLog(uiText("启动请求: {0}", "Request for commencement: {0}", script || model || uiText("当前选择", "Current Selection")));
    setError('');
    try {
      if (!useDefaults && script && modelToSync && scriptEditor.aircraft.trim() && scriptEditor.aircraft.trim() !== modelToSync) {
        throw new Error(uiText("脚本关联模型是 {0}，当前选择的是 {1}。请重新选择对应脚本。", "Script-related models are {0}, and {1}. Select the corresponding script.", scriptEditor.aircraft.trim(), modelToSync));
      }
      if (!script && modelToSync === 'F450_PX4') {
        throw new Error(uiText("F450_PX4 请从“脚本选择”启动 F450_PX4_lan.xml，以应用地面初始状态。", "F450_PX4 Please start F450_PX4_lan.xml from Script Select to apply the initial ground state."));
      }
      if (modelToSync && onSyncRemoteModel) {
        setPhase('loading');
        try {
          const synced = await onSyncRemoteModel(modelToSync);
          if (synced) appendLog(uiText("检测到本地修改，已同步模型到 NuttX: {0}", "Local changes detected, synchronized model to NuttX: {0}", modelToSync));
          else appendLog(uiText("未上传本地修改，直接运行 NuttX 现有模型: {0}", "Do not upload local changes, run the NuttX current model: {0}", modelToSync));
        } catch (syncErr: any) {
          if (options?.verifySimulator || !confirmRunExistingModel(modelToSync, syncErr, options?.restart ? 'restart' : 'start')) {
            appendLog(uiText("模型同步失败，未启动 {0}: {1}", "Model sync failed, not started {0}: {1}", modelToSync, syncErr?.message || syncErr));
            throw syncErr;
          }
          appendLog(uiText("模型未同步，按用户选择启动仿真机现有模型: {0}", "Models are not synchronized, starting the existing model of the simulator by user selection: {0}", modelToSync));
        }
      }
      await options?.verifySimulator?.();
      localLifecycleControlUntilRef.current = Date.now() + 35000;
      const network = localRuntime && selectedInstance?.id === '01' ? selectedInstance.network : undefined;
      const res = await simStart({ script, model: script ? modelToSync : model, ...(network ? { network } : {}) });
      if (localRuntime && !script) setSelectedTest('');
      setPreparedTarget({ script: script || '', model: modelToSync || '' });
      saveSimulationTarget(script || '', modelToSync || '');
      setRunning(true);
      setPaused(false);
      setCurrentScript(res.script || null);
      setCurrentModel(res.model || null);
      setPhase('running');
      setModelDefaultsActive(useDefaults);
    } catch (err: any) {
      const message = err?.message || String(err || uiText("启动失败", "Failed to Start"));
      localLifecycleControlUntilRef.current = 0;
      setError(message);
      appendLog(uiText("启动失败: {0}", "Launch failure: {0}", message));
      setPhase('idle');
      setOpen(true);
      setSubmenu(null);
      if (options?.verifySimulator) throw err;
      if (/xml|:\d+:\d+:/i.test(message)) showXmlDiagnostic(message, uiText("仿真机加载诊断", "Simulator Load Diagnosis"));
    } finally {
      launchInProgressRef.current = false;
      setLoading(false);
    }
  }, [launchScript, launchModel, scriptModel, savedScript, scriptEditor.aircraft, onSyncRemoteModel, appendLog, localRuntime, selectedInstance]);

  async function synchronizeStartupInstance(choice: 'simulator' | 'desktop') {
    if (!startupInstanceSync || startupActionInFlight.current || runBusy) return;
    const { desktop, useSimulator, prepareDesktop, verifySimulator, confirmDesktop } = startupInstanceSync;
    startupActionInFlight.current = true;
    setStartupChoice(choice);
    setStartupError('');
    try {
      if (choice === 'simulator') {
        await useSimulator();
      } else {
        if (!desktop.model || !onSyncRemoteModel) return;
        await prepareDesktop();
        const launchesScript = scriptModel === desktop.model && !!savedScript;
        if (desktop.id === '01' && (localRuntime || !external || !desktop.network || launchesScript || desktop.model === 'F450_PX4')) {
          await handleRunSelected({ model: desktop.model, verifySimulator });
        } else if (!await onInstanceCommand?.(desktop, 'start', async () => {
          await onSyncRemoteModel(desktop.model);
          await verifySimulator();
        })) return;
        confirmDesktop();
      }
    } catch (reason) {
      setStartupError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      startupActionInFlight.current = false;
      setStartupChoice(null);
    }
  }

  const handleRunScript = useCallback(async (path: string) => {
    setSubmenu(null);
    setLoading(true);
    setPhase('loading');
    appendLog(uiText("正在读取 NuttX 脚本: {0}", "Reading NutX script: {0}", path.split('/').pop()));
    setError('');
    try {
      if (running) {
        appendLog(uiText("切换脚本，先停止当前仿真", "Switch scripts, stop current simulations first"));
        setPhase('stopping');
        await simStop();
        setRunning(false);
        setPaused(false);
        setCurrentScript(null);
        setCurrentModel(null);
        setPhase('loading');
      }
      setSelectedTest(path);
      const file = path.split('/').pop() || path;
      const script = await ftpDownloadScript(file);
      const editorValue = parseScriptEditorValue(file, script.xml);
      const aircraft = editorValue.aircraft;
      if (models.length > 0 && !models.some(model => model.path === aircraft)) {
        throw new Error(uiText("脚本关联模型 {0} 不在 NuttX 模型库中", "Script Association Model {0} not in NuttX Library", aircraft));
      }
      setScriptEditor(editorValue);
      localStorage.setItem(scriptEditorCacheKey(path), JSON.stringify(editorValue));
      scriptSourceRef.current = {
        path: path.startsWith('scripts/') ? path : `scripts/${file}`,
        xml: script.xml,
      };
      setScriptEditorExpanded(true);
      setSelectedModel(aircraft);
      setPreparedTarget({ script: path, model: aircraft });
      saveSimulationTarget(path, aircraft);
      if (!onOpenRemoteModel) throw new Error(uiText("编辑器模型加载接口不可用", "Editor Model Loading Interface Not Available"));
      appendLog(uiText("正在准备脚本关联模型: {0}", "Preparing script aircraft: {0}", aircraft));
      await onOpenRemoteModel(aircraft);
      appendLog(uiText("脚本 {0} 及模型 {1} 已选择，点击“运行”启动脚本", "Script {0} and model {1} selected, click Run-start script", file, aircraft));
      setPhase('idle');
    } catch (err: any) {
      setSelectedModel('');
      const message = err?.message || String(err);
      setError(message);
      showXmlDiagnostic(message, uiText("脚本 XML 加载失败", "Script XML Load failed"));
      appendLog(uiText("脚本加载失败: {0}", "Script loading failed: {0}", message));
      setPhase('idle');
    }
      setLoading(false);
  }, [models, onOpenRemoteModel, running, paused, appendLog]);

  const handleSaveScript = useCallback(async (value: ScriptEditorValue) => {
    if (!value.aircraft.trim()) throw new Error(uiText("关联模型不能为空", "Associated model cannot be empty"));
    const source = scriptSourceRef.current;
    if (!source.path || !source.xml) throw new Error(uiText("缺少从仿真机下载的原始脚本", "Missing original script downloaded from the simulator"));
    const remotePath = source.path.startsWith('scripts/')
      ? source.path
      : `scripts/${source.path.split('/').pop()}`;
    const xml = serializeRunScript(source.xml, value);
    appendLog(uiText("正在上传脚本到 NuttX: {0}", "Uploading script to NuttX: {0}", remotePath));
    await ftpUploadFile(remotePath, xml);

    // Read the file back through the same FTP path. A successful upload alone
    // is not enough evidence that the live script contains the edited bytes.
    const file = remotePath.split('/').pop() || value.name;
    const verified = await ftpDownloadScript(file);
    if (verified.xml.trim() !== xml.trim()) {
      throw new Error(uiText("上传后回读内容不一致，仿真机脚本未确认更新", "Read back after uploading inconsistently, simulation script not confirmed for update"));
    }
    scriptSourceRef.current = { path: remotePath, xml: verified.xml };
    localStorage.setItem(`jsbsim-script-editor:${value.name}`, JSON.stringify(value));
    setScriptEditor(value);
    setSelectedTest(remotePath);
    setSelectedModel(value.aircraft.trim());
    setPreparedTarget({ script: remotePath, model: value.aircraft.trim() });
    saveSimulationTarget(remotePath, value.aircraft.trim());
    appendLog(uiText("脚本已写入并回读确认: /mnt/sdcard/jsbsim/{0}", "Script written and read back to confirm: /mnt/sdcard/jsbsim/{0}", remotePath));
    await loadLists();
  }, [appendLog, loadLists]);

  useEffect(() => {
    if (!usesPrimaryRuntime) return;
    const selectScript = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; openEditor?: boolean }>).detail;
      const path = String(typeof detail === 'string' ? detail : detail?.path || '').trim();
      if (path) {
        void handleRunScript(path).then(() => {
          if (detail && typeof detail !== 'string' && detail.openEditor) setScriptEditorExpanded(true);
        });
      }
    };
    window.addEventListener('jsbsim-library-script-selected', selectScript);
    return () => window.removeEventListener('jsbsim-library-script-selected', selectScript);
  }, [handleRunScript, usesPrimaryRuntime]);

  const handleSelectModel = useCallback(async (path: string) => {
    setSubmenu(null);
    setLoading(true);
    setPhase('loading');
    appendLog(uiText("正在打开 NuttX 模型: {0}", "Opening NutX model: {0}", path.split('/').pop()?.replace(/\.xml$/i, '')));
    setError('');
    try {
      // A direct model selection replaces the script context; do not leave
      // the previous script mini-flow floating over the canvas.
      setScriptEditor({ name: '', aircraft: '', initialize: '', start: '', end: '', dt: '', events: [] });
      setScriptEditorExpanded(false);
      if (usesPrimaryRuntime && running) {
        appendLog(uiText("切换模型，先停止当前仿真", "Switch the model, stop current simulations first"));
        setPhase('stopping');
        await simStop();
        setRunning(false);
        setPaused(false);
        setCurrentScript(null);
        setCurrentModel(null);
        setPhase('loading');
      }
      if (!onOpenRemoteModel) throw new Error(uiText("编辑器模型加载接口不可用", "Editor Model Loading Interface Not Available"));
      await onOpenRemoteModel(path);
      if (usesPrimaryRuntime) {
        setSelectedModel(path);
        setSelectedTest('');
        setPreparedTarget({ script: '', model: path });
        saveSimulationTarget('', path);
      }
      appendLog(uiText("已选择仿真模型: {0}", "Selected simulation model: {0}", path));
      setPhase('idle');
    } catch (err: any) {
      const message = err?.message || String(err);
      setError(message);
      showXmlDiagnostic(message, uiText("模型 XML 加载失败", "Model XML Load Failed"));
      appendLog(uiText("模型加载失败: {0}", "Model load failed: {0}", message));
      setPhase('idle');
    }
    setLoading(false);
  }, [onOpenRemoteModel, running, usesPrimaryRuntime, appendLog]);

  const handleStop = useCallback(async () => {
    setLoading(true);
    setPhase('stopping');
    appendLog(uiText("发送停止请求", "Send Stop Request"));
    setError('');
    try {
      await simStop();
      localLifecycleControlUntilRef.current = Date.now() + 3000;
      setRunning(false);
      setPaused(false);
      /* Restore a target only if another state change cleared the visible
       * selection while the simulation was running. */
      setSelectedTest(current => current || preparedTarget.script);
      setSelectedModel(current => current || preparedTarget.model);
      setPhase('idle');
    } catch (err: any) {
      const message = err.message || uiText("停止失败", "Stop Failure");
      setError(message);
      appendLog(uiText("停止失败: {0}", "Stop failure: {0}", message));
      setPhase(paused ? 'paused' : 'running');
    }
    setLoading(false);
  }, [preparedTarget, paused, appendLog]);

  const handleRestart = useCallback(async () => {
    launchInProgressRef.current = true;
    setLoading(true);
    setPhase('restarting');
    appendLog(uiText("重新运行当前模型: {0}", "Re-run current model: {0}", displayName || uiText("当前模型", "Current Model")));
    setError('');
    let syncFailed = false;
    try {
      const modelToSync = currentModel || preparedTarget.model || selectedModel || scriptEditor.aircraft.trim();
      if (modelToSync && onSyncRemoteModel) {
        try {
          const synced = await onSyncRemoteModel(modelToSync);
          if (synced) appendLog(uiText("检测到本地修改，已同步模型到 NuttX: {0}", "Local changes detected, synchronized model to NuttX: {0}", modelToSync));
          else appendLog(uiText("未上传本地修改，重新运行 NuttX 现有模型: {0}", "Not upload local changes, restarting NuttX existing model: {0}", modelToSync));
        } catch (syncErr: any) {
          if (!confirmRunExistingModel(modelToSync, syncErr, 'restart')) {
            syncFailed = true;
            throw syncErr;
          }
          appendLog(uiText("模型未同步，按用户选择重新运行仿真机现有模型: {0}", "Model not synchronized, rerun existing model of the simulator according to user selection: {0}", modelToSync));
        }
      }
      await simRestart();
      localLifecycleControlUntilRef.current = Date.now() + 3000;
      setRunning(true);
      setPaused(false);
      setPhase('running');
    } catch (err: any) {
      const message = err?.message || String(err);
      if (syncFailed) {
        setPhase(paused ? 'paused' : 'running');
        setError(message);
        appendLog(uiText("模型同步失败，未重新运行: {0}", "Model sync failed, not restarted: {0}", message));
        setOpen(true);
        setSubmenu(null);
      } else {
        setError(message);
        setPhase('idle');
        appendLog(uiText("重新加载失败: {0}", "Reload failed: {0}", message));
        if (/xml|:\d+:\d+:/i.test(message)) showXmlDiagnostic(message, uiText("仿真机加载诊断", "Simulator Load Diagnosis"));
      }
    }
    launchInProgressRef.current = false;
    setLoading(false);
  }, [appendLog, currentModel, displayName, onSyncRemoteModel, paused, preparedTarget.model, scriptEditor.aircraft, selectedModel]);

  const handlePauseToggle = useCallback(async () => {
    setLoading(true);
    setPhase(paused ? 'resuming' : 'pausing');
    appendLog(paused ? uiText("发送继续请求", "Send Continue Request") : uiText("发送暂停请求", "Send Pause Request"));
    setError('');
    try {
      if (paused) {
        await simResume();
        localLifecycleControlUntilRef.current = Date.now() + 3000;
        setPaused(false);
        setPhase('running');
      } else {
        const result = await simPause();
        localLifecycleControlUntilRef.current = Date.now() + 3000;
        if (result?.stopped) {
          setPaused(false);
          setRunning(false);
          setPhase('idle');
          appendLog(uiText("模型已自然结束，当前为停止状态", "The model has been automatically terminated and is currently in a state of cessation"));
        } else {
          setPaused(true);
          setPhase('paused');
        }
      }
    } catch (err: any) {
      const message = err instanceof Error ? err.message :
        (typeof err === 'string' ? err : uiText("操作失败", "Operation failed"));
      setError(message);
      appendLog(uiText("错误: {0}", "Error: {0}", message));
    }
    setLoading(false);
  }, [paused]);

  const toggleSubmenu = (key: Submenu) => {
    setSubmenu(prev => (prev === key ? null : key));
  };

  useEffect(() => {
    if (!submenu) return;
    const id = window.setTimeout(() => {
      const selected = wrapRef.current?.querySelector<HTMLElement>(
        `[data-submenu="${submenu}"][data-selected="true"]`,
      );
      selected?.scrollIntoView({ block: 'nearest' });
    }, 0);
    return () => window.clearTimeout(id);
  }, [submenu, selectedTest, selectedModel]);

  const primaryStatusText = external
    ? (!connected ? uiText("等待连接", "Waiting for connection")
      : remoteState === 'waiting' ? uiText("已连接 · 等待开始", "Connected · Ready to start")
      : remoteState === 'crashed' ? uiText(...UNEXPECTED_EXIT) : phaseText[phase])
    : phaseText[phase];
  /* Reload creates a new bridge/UDP task.  It can legitimately take longer
   * than the two-second packet timeout, so distinguish that expected gap from
   * a real disconnected board while a lifecycle request is still pending. */
  const awaitingReloadTelemetry = external && !connected &&
    Date.now() < localLifecycleControlUntilRef.current;
  const connectionLabel = connected ? uiText("已连接", "Connected") :
    (awaitingReloadTelemetry ? uiText("重载中", "Reloading") : uiText("等待连接", "Waiting for connection"));
  const instanceSnapshot = scopedInstance?.snapshot ?? null;
  const instanceStatus = scopedInstance ? fleetInstanceStatus(instanceSnapshot, connected) : null;
  const isPaused = scopedInstance ? instanceSnapshot?.state === 'paused' : paused;
  const isRunning = scopedInstance ? instanceSnapshot?.state === 'running' || isPaused : running;
  const displayPhase = instanceCommand?.action ? COMMAND_PHASE[instanceCommand.action]
    : scopedInstance ? (loading ? 'loading' : isPaused ? 'paused' : isRunning ? 'running' : 'idle') : phase;
  const statusText = instanceCommand?.action ? phaseText[displayPhase] : instanceStatus?.name ?? primaryStatusText;
  const sceneModel = inFlightScene && selectedInstance
    ? fleetInstanceModel(selectedInstance.model, scopedInstance ? instanceSnapshot
      : { state: remoteState, model: currentModel ?? undefined }) : '';
  const statusTarget = sceneModel || (instanceStatus?.fresh && instanceSnapshot?.model) || activeName;
  const instanceCanControl = !instanceLaunchTarget || (external && connected);
  const canUseInstanceState = !scopedInstance || !instanceSnapshot || !!instanceStatus?.fresh;
  const stopWithStaleState = isRunning && !canUseInstanceState;
  const canTogglePause = isRunning && (!isPaused || !startupBlocked) && !runBusy && instanceCanControl && canUseInstanceState && (!external || connected);
  // The board can accept START even when an idle slot has no current telemetry.
  const waitingForConnection = !instanceCanControl && (isRunning || !!launchModel);
  const awaitingInstanceSync = startupBlocked && (!isRunning || (isPaused && !stopWithStaleState));
  const project = projectRun?.runtime;
  const primaryActionDisabled = runBusy || (project ? project.busy : waitingForConnection || awaitingInstanceSync);
  const startWithModelDefaults = !localRuntime && !!selectedInstance && !!launchModel && !launchScript;
  const connectionDescription = selectedInstance
    ? uiText('实例 {0} · {1}，仿真机{2}，仿真目标 {3}', 'Instance {0} · {1}. Simulator {2}. Target {3}',
        selectedInstance.id, statusText, connectionLabel, statusTarget || uiText('未选择', 'unselected'))
    : uiText('仿真机{0}，仿真目标 {1}', 'Simulator {0}. Target {1}', connectionLabel, activeName || uiText('未选择', 'unselected'));
  // On an external NuttX target this is a simulator/system status bar rather
  // than a model-only indicator.  Keep connection, CPU, RAM and the latest FDM
  // timing visible while the model is stopped so board health remains
  // observable between runs and reloads.
  const showBoardStatus = !!selectedInstance || statusOnly || inFlightScene || external;
  const fdmLoading = usesInstanceFdm ? instanceCommand?.action === 'start' || instanceCommand?.action === 'restart'
    : external && (launchInProgressRef.current || remoteState === 'loading');
  const periodMs = usesInstanceFdm ? null : fdmDetails?.periodMs;
  const hasPeriod = periodMs != null && Number.isFinite(periodMs) && periodMs > 0;
  const fdmTimeoutMs = healthFresh && !fdmLoading && hasPeriod ? periodMs : null;
  const chartNow = Date.now();
  const fdmVisibleHistory = performancePopupOpen ? fdmHistory.filter(sample => chartNow - sample.at <= fdmWindow * 1000) : [];
  const cpuVisibleHistory = performancePopupOpen ? cpuHistory.filter(sample => chartNow - sample.at <= fdmWindow * 1000) : [];
  const networkVisibleHistory = performancePopupOpen ? networkHistory.filter(sample => chartNow - sample.at <= fdmWindow * 1000) : [];
  const temperatureVisibleHistory = performancePopupOpen ? temperatureHistory.filter(sample => chartNow - sample.at <= fdmWindow * 1000) : [];
  const temperatureSensors = (['cpuC', 'ssdC'] as const).filter(sensor => !hiddenPerformanceSeries[`temperature-${sensor}`]);
  const temperatureRange = fitChartRange(temperatureVisibleHistory.flatMap(sample => temperatureSensors.map(sensor => sample[sensor])),
    { minSpan: 1, empty: { min: 20, max: 60 } });
  const networkValues = networkVisibleHistory.flatMap(sample => (['rx', 'tx'] as const)
    .filter(direction => !hiddenPerformanceSeries[`${sample.name}-${direction}`]).map(direction => sample[direction]));
  const networkPeak = networkValues.reduce((peak, value) => Math.max(peak, value), 0);
  const networkUnitBytes = networkPeak >= 1048576 ? 1048576 : 1024;
  const networkUnitLabel = networkUnitBytes === 1048576 ? 'MiB/s' : 'KiB/s';
  const networkRange = fitChartRange(networkValues.map(value => value / networkUnitBytes),
    { minSpan: networkUnitBytes === 1024 ? .04 : .004, limits: [0, Infinity], empty: { min: 0, max: .4 } });
  const visibleCores = cpuCores.flatMap((_, core) => hiddenPerformanceSeries[`cpu-${core}`] ? [] : [core]);
  // The existing theme defines the first two cores. Desktop CPUs can have many more.
  const coreColor = (index: number) => index < 2 ? undefined : `hsl(${(index * 137.5) % 360}deg 62% 43%)`;
  const cpuRange = fitChartRange(cpuVisibleHistory.flatMap(sample => visibleCores.map(core => sample.values[core] ?? null)),
    { minSpan: 1, limits: [0, 100], empty: { min: 0, max: 5 } });
  const showFdmMean = !fdmLoading && !hiddenPerformanceSeries['fdm-mean'];
  const showFdmPeak = !fdmLoading && fdmIsWindow && !hiddenPerformanceSeries['fdm-peak'];
  const fdmRange = fitChartRange([
    ...fdmVisibleHistory.flatMap(sample => [showFdmMean ? sample.value : null, showFdmPeak ? sample.peak : null]),
    fdmTimeoutMs,
  ], { minSpan: .004, limits: [0, Infinity], empty: { min: 0, max: .1 } });
  const fdmValues = fdmVisibleHistory.map(sample => sample.value);
  const fdmSampleCount = fdmVisibleHistory.reduce((sum, sample) => sum + sample.samples, 0);
  const fdmAverage = fdmSampleCount ? fdmVisibleHistory.reduce((sum, sample) => sum + sample.value * sample.samples, 0) / fdmSampleCount : 0;
  const fdmMaximum = fdmVisibleHistory.length ? Math.max(...fdmVisibleHistory.map(sample => sample.peak)) : 0;
  const fdmMinimum = fdmValues.length ? Math.min(...fdmValues) : 0;
  const fdmCurveLabel = fdmIsWindow ? uiText("FDM 窗口均值", "FDM window average") : uiText("FDM 周期采样", "FDM periodic sampling");
  const fdmCurveDescription = fdmIsWindow
    ? uiText("板端统计窗口内的周期平均耗时，包含输入、输出等待", "Average cycle time over the board reporting window, including I/O wait.")
    : uiText("板端每次上报最近一个周期的耗时，包含输入、输出等待；下方统计覆盖收到的样本", "Latest reported cycle time, including I/O wait. The statistics below cover the received samples.");
  const chartX = (at: number) => 40 + (1 - Math.min(fdmWindow * 1000, Math.max(0, chartNow - at)) / (fdmWindow * 1000)) * 280;
  const chartY = (value: number, { min, max }: { min: number; max: number }, bottom: number, height: number) =>
    bottom - (value - min) * height / (max - min);
  const fdmTimeoutY = fdmTimeoutMs == null ? null : chartY(fdmTimeoutMs, fdmRange, 122, 96);
  const fdmTickLabels = chartTickLabels({
    min: millisecondsToMicroseconds(fdmRange.min), max: millisecondsToMicroseconds(fdmRange.max),
  });
  const temperatureChartPath = (sensor: keyof Temperatures) => {
    let path = '';
    let previousAt: number | null = null;
    for (const sample of temperatureVisibleHistory) {
      const value = sample[sensor];
      if (value == null) {
        previousAt = null;
        continue;
      }
      const x = chartX(sample.at).toFixed(1);
      const y = chartY(value, temperatureRange, 104, 80).toFixed(1);
      // A zero-length segment makes even a single valid sample visible.
      path += previousAt != null && sample.at - previousAt <= 3000 ? `L${x} ${y} ` : `M${x} ${y} L${x} ${y} `;
      previousAt = sample.at;
    }
    return path;
  };
  const cpuChartPoints = (core: number) => cpuVisibleHistory.flatMap(sample => {
    const value = sample.values[core];
    if (value == null) return [];
    const x = chartX(sample.at);
    const y = chartY(value, cpuRange, 122, 96);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const fdmChartPoints = (field: 'value' | 'peak') => fdmVisibleHistory.map(sample => {
    const x = chartX(sample.at);
    const y = chartY(sample[field], fdmRange, 122, 96);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');

  const networkChartPath = (name: NetworkPort, direction: 'rx' | 'tx') => {
    let path = '';
    let previousAt = 0;
    for (const sample of networkVisibleHistory) {
      if (sample.name !== name) continue;
      const x = chartX(sample.at);
      const y = chartY(sample[direction] / networkUnitBytes, networkRange, 104, 80);
      path += `${previousAt && sample.at - previousAt <= 3000 ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)} `;
      previousAt = sample.at;
    }
    return path;
  };

  const runInstanceAction = (action: EditorInstanceAction, modelDefaults = false) => {
    if (!instanceLaunchTarget || runBusy || !instanceCanControl) return;
    const model = instanceLaunchTarget.model;
    const prepare = model && onSyncRemoteModel && (action === 'start' || action === 'restart')
      ? async () => {
          try { await onSyncRemoteModel(model); }
          catch (error) {
            if (!confirmRunExistingModel(model, error, action)) throw error;
          }
        }
      : undefined;
    const target = modelDefaults ? { ...instanceLaunchTarget, modelDefaults: true } : instanceLaunchTarget;
    void onInstanceCommand?.(target, action, prepare);
  };

  const togglePause = () => {
    if (!canTogglePause) return;
    if (scopedInstance) runInstanceAction(isPaused ? 'resume' : 'pause');
    else void handlePauseToggle();
  };
  const scenePause = useRef(togglePause);
  useEffect(() => { scenePause.current = togglePause; });
  const toggleScenePause = useCallback(() => scenePause.current(), []);
  const sceneRuntimeId = inFlightScene ? selectedInstance?.id : undefined;
  const sceneStatusLabel = statusReceived ? statusText : uiText('等待状态', 'Awaiting status');
  const sceneStatusActive = statusReceived && isRunning && canUseInstanceState && (!external || connected);
  useEffect(() => {
    if (!sceneRuntimeId || !onSceneRuntimeChange) return;
    return () => onSceneRuntimeChange(null);
  }, [sceneRuntimeId, onSceneRuntimeChange]);
  useEffect(() => {
    if (!sceneRuntimeId) return;
    onSceneRuntimeChange?.({ id: sceneRuntimeId, label: sceneStatusLabel, active: sceneStatusActive,
      paused: isPaused, togglePause: canTogglePause ? toggleScenePause : null });
  }, [sceneRuntimeId, onSceneRuntimeChange, sceneStatusLabel, sceneStatusActive, isPaused, canTogglePause, toggleScenePause]);

  useEffect(() => {
    if (instanceCommand?.error) setOpen(true);
  }, [instanceCommand?.error]);

  const handlePrimaryAction = () => {
    if (primaryActionDisabled) return;
    if (projectRun) {
      if (projectRun.runtime.live) void projectRun.runtime.control('stop');
      else projectRun.start();
      return;
    }
    if (scopedInstance) {
      if (isRunning) runInstanceAction(isPaused && !stopWithStaleState ? 'resume' : 'stop');
      else if (startWithModelDefaults) void runInstanceAction('start', true);
      else if (launchModel) runInstanceAction('start');
      else setOpen(true);
      return;
    }
    if (running) {
      if (paused) {
        void handlePauseToggle();
      } else {
        void handleStop();
      }
    } else if (startWithModelDefaults) {
      void handleRunSelected({ modelDefaults: true });
    } else if (instanceLaunchTarget) {
      runInstanceAction('start');
    } else if (launchScript || launchModel) {
      void handleRunSelected();
    } else {
      setOpen(true);
    }
  };

  useEffect(() => {
    if (showBoardStatus) return;
    setPanel(null);
  }, [showBoardStatus]);

  const flightTransport = flightController?.network_configured ? '网口' : flightController ? 'USB' : '飞控';
  const flightConnected = flightController?.network_configured
    ? flightController.network_connected : flightController?.usb_connected;
  const flightConnection = !flightController || flightController.status_stale
    ? '待更新' : flightConnected ? '已连接' : '未连接';
  const flightDescription = tr(`${flightTransport === '飞控' ? '飞控' : `飞控 ${flightTransport}`} ${flightConnection}`,
    `Flight Controller${flightController?.network_configured ? ' Ethernet' : flightController ? ' USB' : ''} ${
      !flightController || flightController.status_stale ? 'awaiting status' : flightConnected ? 'connected' : 'disconnected'}`);
  const flightConnectionClass = !flightController || flightController.status_stale
    ? 'stale' : flightConnected ? 'online' : 'offline';
  const cpuPeak = healthFresh && cpuCores.length > 0 ? Math.max(...cpuCores) : null;
  const memoryPercent = healthFresh && memory ? memory.percent : null;
  const cpuSummary = cpuPeak == null ? '--' : `${cpuPeak.toFixed(1)}%`;
  const memorySummary = memoryPercent == null ? '--' : `${memoryPercent.toFixed(1)}%`;
  const fdmSummary = fdmLoading ? '…' : formatFdmTime(fdmRunMs);
  // An instance's time step belongs to its own property tree. Never use the
  // primary board timing window to scale a secondary instance's stopwatch.
  const properties = instanceSnapshot?.properties;
  const dt = scopedInstance
    ? properties?.[`/${scopedInstance.id}/jsbsim/simulation/dt`] ?? properties?.['/jsbsim/simulation/dt']
    : simulationDt;
  const hasStep = dt != null && Number.isFinite(dt) && dt > 0;
  const fdmScale = hasPeriod ? periodMs : hasStep ? dt * 1000 : 2.5;
  const fdmScaleLabel = hasPeriod ? tr('目标周期', 'Target period')
    : hasStep ? tr('仿真步长', 'Time step') : tr('参考刻度', 'Reference scale');
  const unavailable = tr('不可用', 'Unavailable');
  const cpuC = healthFresh ? temperatures.cpuC : null;
  const ssdC = healthFresh ? temperatures.ssdC : null;
  const cpuTemperature = cpuC != null ? `${cpuC.toFixed(1)}°C` : unavailable;
  const ssdTemperature = ssdC != null ? `${ssdC.toFixed(1)}°C` : unavailable;
  const ssdIsHotter = ssdC != null && (cpuC == null || ssdC > cpuC);
  const hottestTemperature = ssdIsHotter ? ssdC : cpuC;
  const temperatureLabel = hottestTemperature == null ? tr('温度', 'Temperature')
    : ssdIsHotter ? tr('SSD 温度', 'SSD temperature') : tr('CPU 温度', 'CPU temperature');
  const temperatureDescription = `${temperatureLabel} ${ssdIsHotter ? ssdTemperature : cpuTemperature}`;
  const metricsDescription = isZh
    ? `CPU 最高核心 ${cpuSummary}${healthFresh && cpuCores.length > 0 ? `（${cpuCores.map((value, index) => `${index}: ${value.toFixed(1)}%`).join('，')}）` : ''}；内存 ${memorySummary}${memory ? `（已用 ${(memory.used / 1048576).toFixed(1)} / ${(memory.total / 1048576).toFixed(1)} MiB）` : ''}；FDM ${fdmLoading ? '加载中' : fdmRunMs == null ? '等待更新' : fdmSummary}；${temperatureDescription}。点击查看性能曲线`
    : `Peak CPU core ${cpuSummary}, RAM ${memorySummary}, FDM ${fdmSummary}, ${temperatureDescription}. Open performance charts.`;
  const metricsTitle = `${connectionDescription} · ${metricsDescription}`;
  const mcapState = !healthFresh || !mcapStatus ? uiText("待更新", "Awaiting update")
    : mcapStatus.stopping ? uiText("保存中", "Saving") : mcapStatus.bufferFull ? uiText("缓存已满", "Buffer Full")
      : mcapStatus.recording ? uiText("录制中", "Recording") : uiText("未录制", "Not Recording");
  const mcapWriteState = !healthFresh || !mcapStatus ? uiText("写入待更新", "Awaiting write status")
    : mcapStatus.writeFailed ? uiText("写入失败", "Write Failed")
      : mcapStatus.writing ? uiText("写入 SD", "Writing to SD")
        : mcapStatus.recording ? uiText("仅缓存", "Buffered Only") : mcapStatus.writtenBytes > 0 ? uiText("已写入", "Written") : uiText("未写入", "Not Written");
  const mcapIndicator = !healthFresh || !mcapStatus ? 'stale' : mcapStatus.writeFailed ? 'failed'
    : mcapStatus.recording && !mcapStatus.stopping && !mcapStatus.bufferFull ? 'recording' : '';
  const mcapDescription = uiText('MCAP 日志 · {0}', 'MCAP Log · {0}', mcapIndicator === 'failed' ? mcapWriteState : mcapState);

  const fleetPrimary = fleetControls && (fleetControls.runningCount > 0 ? 'stop' :
    fleetControls.pausedCount > 0 ? 'resume' : 'start');
  const fleetActive = !!fleetControls && (fleetControls.runningCount > 0 || fleetControls.pausedCount > 0);
  const fleetSection = fleetControls && <div className="sim-fleet-section" aria-label={uiText("编组控制", "Group Control")}>
    <div className="sim-menu-section-title">{uiText("编组控制", "Group Control")}</div>
    {(['start', 'pause', 'resume', 'stop'] as const).map((action, index) =>
      <button key={action} type="button" className="sim-menu-item"
        disabled={!fleetControls.connected || fleetControls.busy || (action === 'start' && !fleetControls.configuredCount)}
        onClick={() => fleetControls.onCommand(action)}>
        {fleetControls.busy ? '⏳ ' : ''}{[uiText("全组启动", "Start All"), uiText("全组暂停", "Pause All"), uiText("全组继续", "Resume All"), uiText("全组停止", "Stop All")][index]}
      </button>)}
    {fleetControls.error && <div className="sim-error" role="alert">{fleetControls.error}</div>}
  </div>;

  const overview = performancePopupOpen && (
        <div id="sim-performance-popup" className="sim-performance-popup" role="region" aria-label={uiText("性能曲线", "Performance Curve")}>
          <div className="sim-performance-head">
            <b>{uiText("性能曲线", "Performance Curve")}</b>
            <span>{healthFresh ? uiText("实时", "Real time") : uiText("等待更新", "Waiting for update")}</span>
            <div className="sim-performance-window" aria-label={uiText("{0} 秒周期时间范围", "{0}-second cycle time window", performancePeriod)}>
              <span>{uiText("周期 ", "Cycle ")}{performancePeriod}s</span>
              {([1, 2, 3, 4] as const).map(multiplier => <button key={multiplier} type="button" className={fdmMultiplier === multiplier ? 'active' : ''} aria-pressed={fdmMultiplier === multiplier} onClick={() => setFdmMultiplier(multiplier)}>×{multiplier}</button>)}
            </div>
            <button type="button" className="sim-performance-close" aria-label={uiText("收起性能曲线", "Collapse Performance Curve")} onClick={() => showStatusView('chart')}>×</button>
          </div>
          <div className="sim-performance-legend">
            {cpuCores.map((value, core) => <button key={core} type="button" className={`sim-performance-series core-${core}`}
              style={{ '--series-color': coreColor(core) } as CSSProperties}
              aria-label={uiText("CPU{0} 曲线", "CPU {0} Curve", core)} aria-pressed={!hiddenPerformanceSeries[`cpu-${core}`]}
              title={uiText("{0} CPU{1} 曲线", "{0} CPU {1} Curve", hiddenPerformanceSeries[`cpu-${core}`] ? uiText("显示", "Show") : uiText("隐藏", "Hide"), core)}
              onClick={() => togglePerformanceSeries(`cpu-${core}`)}>
              <i aria-hidden="true" />CPU{core} <b>{healthFresh ? `${value.toFixed(1)}%` : '--'}</b>
            </button>)}
            {!fdmLoading && fdmRunMs != null && <>
              <button type="button" className="sim-performance-series fdm-mean" aria-label={uiText("{0}曲线", "{0} Curve", fdmCurveLabel)}
                aria-pressed={!hiddenPerformanceSeries['fdm-mean']} title={fdmCurveDescription}
                onClick={() => togglePerformanceSeries('fdm-mean')}><i aria-hidden="true" />{fdmCurveLabel}</button>
              {fdmIsWindow && <button type="button" className="sim-performance-series fdm-peak" aria-label={uiText("FDM 峰值曲线", "FDM peak curve")}
                aria-pressed={!hiddenPerformanceSeries['fdm-peak']} title={uiText("{0} FDM 峰值曲线", "{0} FDM peak curve", hiddenPerformanceSeries['fdm-peak'] ? uiText("显示", "Show") : uiText("隐藏", "Hide"))}
                onClick={() => togglePerformanceSeries('fdm-peak')}><i aria-hidden="true" />{uiText("峰值", "Peak")}</button>}
            </>}
          </div>
          <div className="sim-performance-network-row" aria-label={uiText("板端网口实时速率", "Real-time rate of the plate port")}>
            {(['eth0', 'eth1'] as const).map(name => {
              const rate = healthFresh && networkReported && networkAvailable.includes(name) ? networkRates[name] : undefined;
              const status = !healthFresh ? uiText("等待连接", "Waiting for connection")
                : !networkReported ? uiText("遥测未上报网口统计", "Network Statistics Not Reported")
                : !networkAvailable.includes(name) ? uiText("暂未取得统计", "Statistics Unavailable")
                : uiText("采样中", "Sampling");
              return <span key={name} className={`sim-performance-network network-${name}`} aria-label={uiText("{0} 网速", "{0} Net speed", name)}>
                <b>{name}</b>{rate
                  ? ([['rx', '↓'], ['tx', '↑']] as const).map(([direction, arrow]) => {
                    const key = `${name}-${direction}`;
                    return <button key={direction} type="button" className={`sim-network-series network-${key}`}
                      aria-label={uiText("{0} {1}速率曲线", "{0} {1} Rate Curve", name, direction === 'rx' ? uiText("接收", "Receive") : uiText("发送", "Transmit"))}
                      aria-pressed={!hiddenPerformanceSeries[key]}
                      title={uiText("{0} {1} {2}速率曲线", "{0} {1} {2}", hiddenPerformanceSeries[key] ? uiText("显示", "Show") : uiText("隐藏", "Hide"), name, direction === 'rx' ? uiText("接收", "Receive") : uiText("发送", "Transmit"))}
                      onClick={() => togglePerformanceSeries(key)}>
                      <i aria-hidden="true" />{arrow} {formatNetworkRate(rate[direction])}
                    </button>;
                  })
                  : <b className="sim-network-wait">{status}</b>}
              </span>;
            })}
          </div>
          <svg className="sim-performance-chart" viewBox="0 0 360 152" role="img" aria-label={uiText("CPU 利用率与 FDM 周期耗时共用时间轴，左轴为 CPU 百分比，右轴为 FDM 微秒", "CPU utilization and FDM cycle time share a time axis, with CPU percentage on the left and FDM microseconds on the right")}>
            <text x="40" y="14">CPU %</text><text x="320" y="14" textAnchor="end">FDM {FDM_TIME_UNIT}</text>
            {chartTickLabels(cpuRange).map((cpuLabel, step) => {
              const y = 122 - step * 24;
              return <g key={step}>
                <line x1="40" x2="320" y1={y} y2={y} className="sim-performance-grid" />
                <text x="36" y={y + 3} textAnchor="end">{cpuLabel}</text>
                <text x="324" y={y + 3}>{fdmTickLabels[step]}</text>
              </g>;
            })}
            {visibleCores.map(core => <polyline key={core} points={cpuChartPoints(core)} stroke={coreColor(core)} className={`sim-performance-line core-${core}`} />)}
            {showFdmMean && <polyline points={fdmChartPoints('value')} className="sim-performance-line fdm-mean" />}
            {showFdmPeak && <polyline points={fdmChartPoints('peak')} className="sim-performance-line fdm-peak" />}
            {fdmTimeoutY != null && <>
              <line x1="40" x2="320" y1={fdmTimeoutY} y2={fdmTimeoutY} className="fdm-timeout-line" />
              <text x="316" y={fdmTimeoutY - 5} textAnchor="end" className="fdm-timeout-label">
                {uiText('超时阈值 {0}', 'Timeout threshold {0}', formatFdmTime(fdmTimeoutMs))}
              </text>
            </>}
            <text x="40" y="145">-{fdmWindow}s</text><text x="320" y="145" textAnchor="end">{uiText("现在", "Now.")}</text>
          </svg>
          <svg className="sim-performance-chart sim-network-chart" viewBox="0 0 360 128" role="img" aria-label={uiText("eth0 与 eth1 接收和发送速率曲线，纵轴单位 {0}", "Eth0 and eth1 receiving and transmitting rate curves in vertical axis {0}", networkUnitLabel)}>
            <text x="40" y="14">{uiText("网速 ", "Net Speed ")}{networkUnitLabel}</text>
            {chartTickLabels(networkRange).map((label, step) => {
              const y = 104 - step * 20;
              return <g key={step}>
                <line x1="40" x2="320" y1={y} y2={y} className="sim-performance-grid" />
                <text x="36" y={y + 3} textAnchor="end">{label}</text>
              </g>;
            })}
            {(['eth0', 'eth1'] as const).flatMap(name => (['rx', 'tx'] as const).map(direction => {
              const key = `${name}-${direction}`;
              return !hiddenPerformanceSeries[key] && <path key={key} d={networkChartPath(name, direction)} className={`sim-network-line network-${key}`} />;
            }))}
            {!networkVisibleHistory.length && <text x="180" y="68" textAnchor="middle">{uiText("等待网速采样", "Waiting for netshot")}</text>}
            <text x="40" y="123">-{fdmWindow}s</text><text x="320" y="123" textAnchor="end">{uiText("现在", "Now.")}</text>
          </svg>
          <div className="sim-performance-legend" aria-label={uiText("板端温度", "Board temperature")}>
            {(['cpuC', 'ssdC'] as const).map(sensor => {
              const label = sensor === 'cpuC' ? uiText("CPU 温度", "CPU temperature") : uiText("SSD 温度", "SSD Temperature");
              const key = `temperature-${sensor}`;
              return <button key={sensor} type="button" className={`sim-performance-series ${key}`}
                aria-label={uiText("{0}曲线", "{0} Curve", label)} aria-pressed={!hiddenPerformanceSeries[key]}
                title={uiText("{0} {1}曲线", "{0} {1} curve", hiddenPerformanceSeries[key] ? uiText("显示", "Show") : uiText("隐藏", "Hide"), label)}
                onClick={() => togglePerformanceSeries(key)}>
                <i aria-hidden="true" />{label} <b>{sensor === 'cpuC' ? cpuTemperature : ssdTemperature}</b>
              </button>;
            })}
          </div>
          <svg className="sim-performance-chart sim-temperature-chart" viewBox="0 0 360 128" role="img" aria-label={uiText("CPU 与 SSD 温度曲线，纵轴单位摄氏度，共用性能曲线时间范围", "CPU and SSD temperature curves, vertical axis °C, shared performance curve timescale")}>
            <text x="40" y="14">{uiText("温度 °C", "Temperature °C")}</text>
            {chartTickLabels(temperatureRange).map((label, step) => {
              const y = 104 - step * 20;
              return <g key={step}>
                <line x1="40" x2="320" y1={y} y2={y} className="sim-performance-grid" />
                <text x="36" y={y + 3} textAnchor="end">{label}</text>
              </g>;
            })}
            {temperatureSensors.map(sensor =>
              <path key={sensor} d={temperatureChartPath(sensor)} className={`sim-performance-line temperature-${sensor}`} />)}
            {!temperatureVisibleHistory.some(sample => sample.cpuC != null || sample.ssdC != null) &&
              <text x="180" y="68" textAnchor="middle">{uiText("等待温度采样", "Waiting for temperature sampling")}</text>}
            <text x="40" y="123">-{fdmWindow}s</text><text x="320" y="123" textAnchor="end">{uiText("现在", "Now.")}</text>
          </svg>
          {!fdmLoading && fdmVisibleHistory.length > 0 && <div className="sim-performance-stats">
            <span>{fdmIsWindow ? uiText("周期均值", "Periodic average") : uiText("采样均值", "Sample Mean")} <b>{formatFdmTime(fdmAverage)}</b></span>
            <span>{fdmIsWindow ? uiText("最大", "Max") : uiText("采样最大", "Maximum sample")} <b>{formatFdmTime(fdmMaximum)}</b></span>
            <span>{fdmIsWindow ? uiText("最低均值", "Minimum mean") : uiText("采样最小", "Minimal sample")} <b>{formatFdmTime(fdmMinimum)}</b></span>
          </div>}
          {!fdmLoading && fdmDetails && fdmDetails.coreMs != null && <div className="sim-performance-stats"
            title={uiText("最近统计窗口的每周期平均耗时；计算和 I/O 含调度等待，日志采样为读取变量耗时。超时按含遥测、日志入队的周期总工作时间超过目标周期统计。", "The average time per cycle for the most recent statistical window; calculation and I/O contains scheduling waiting, and log sampling is time-consuming to read variables. Timeout is measured by total working time exceeding the target period in a cycle with telemetry and logs.")}>
            <span>{uiText("计算 ", "Calculate ")}<b>{formatFdmTime(fdmDetails.coreMs)}</b></span>
            <span>I/O <b>{formatFdmTime(fdmDetails.ioMs)}</b></span>
            <span>{uiText("日志采样 ", "Log Sample ")}<b>{formatFdmTime(fdmDetails.captureMs)}</b></span>
            <span>{uiText("目标周期 ", "Target cycle ")}<b>{formatFdmTime(fdmDetails.periodMs)}</b></span>
            <span>{uiText("实时倍率 ", "Real-time multiplier ")}<b>{fdmDetails.realtimeFactor?.toFixed(2) ?? '--'}×</b></span>
            <span>{uiText("超时周期 ", "Timeout Period ")}<b>{fdmDetails.overruns ?? '--'}/{fdmDetails.samples}</b></span>
          </div>}
        </div>
      );

  return (
    <div className="sim-menu-wrap" ref={wrapRef}>
      {startupInstanceSync && startupDeferred && <button type="button" className="instance-sync-trigger" onClick={() => setStartupDeferred(false)}>
        {uiText('同步实例', 'Sync Instances')}
      </button>}
      {showStartupDialog && startupInstanceSync && <dialog ref={startupDialog} className="model-discard-dialog instance-sync-dialog"
        aria-labelledby="instance-sync-title" onCancel={event => {
          event.preventDefault();
          if (!startupChoice) setStartupDeferred(true);
        }}>
        <header><h2 id="instance-sync-title">{uiText('上位机与仿真机实例不一致', 'Desktop and simulator instances differ')}</h2></header>
        <div className="model-discard-body">
          <dl>
            <dt>{uiText('上位机画布', 'Desktop Canvas')}</dt>
            <dd>{uiText('实例 {0}', 'Instance {0}', startupInstanceSync.desktop.id)} · <b>{startupInstanceSync.desktop.model || uiText('未选择模型', 'No model selected')}</b></dd>
            <dt>{uiText('仿真机', 'Simulator')}</dt>
            <dd>{uiText('实例 {0}', 'Instance {0}', startupInstanceSync.simulator.id)} · <b>{startupInstanceSync.simulator.model}</b></dd>
          </dl>
          <p>{uiText('以仿真机为准会切换画布。以上位机为准会同步模型并运行所选实例。', 'Use the simulator to switch the canvas. Use the desktop to sync its model and run the selected instance.')}</p>
          {(startupError || instanceCommand?.error) && <p className="model-discard-error" role="alert">{startupError || instanceCommand?.error}</p>}
        </div>
        <footer>
          <button type="button" disabled={!!startupChoice} onClick={() => setStartupDeferred(true)}>{uiText('稍后处理', 'Decide Later')}</button>
          <button type="button" disabled={runBusy} onClick={() => void synchronizeStartupInstance('simulator')}>
            {startupChoice === 'simulator' ? uiText('正在加载画布…', 'Loading Canvas…') : uiText('以仿真机为准', 'Use Simulator Instance')}
          </button>
          <button type="button" disabled={runBusy || !startupInstanceSync.desktop.model} onClick={() => void synchronizeStartupInstance('desktop')}>
            {uiText('以上位机为准并运行', 'Use Desktop Instance and Run')}
          </button>
        </footer>
      </dialog>}
      {inFlightScene && scenePx4StatusHost && createPortal(<ScenePx4Status controller={flightController} />, scenePx4StatusHost)}
      {!statusOnly && <div className={`sim-split-trigger ${(project ? project.live : isRunning && canUseInstanceState) ? 'active' : ''}`} role="group"
        aria-label={selectedInstance ? uiText('实例 {0} 仿真控制', 'Simulation Controls for Instance {0}', selectedInstance.id)
          : tr('主实例 01 仿真控制', 'Simulation Controls for Instance 01')}>
        <button
          className="sim-primary-action"
          onClick={handlePrimaryAction}
          disabled={primaryActionDisabled}
          title={project ? (project.live ? tr('停止当前工程', 'Stop project') :
            uiText('运行已保存的 {0} · 实例 {1}，离线时在本机试跑 500 步', 'Run saved {0} · Instance {1}. Offline runs 500 PC steps.', selectedInstance?.model ?? '', project.id)) : (inFlightScene ? uiText('实例 {0} · ', 'Instance {0} · ', selectedInstance?.id ?? '01') : '') + (awaitingInstanceSync
            ? checkingStartupInstance ? tr('正在核对仿真实例', 'Checking simulator instances') : tr('请先同步实例', 'Sync instances first') : waitingForConnection
            ? tr('等待仿真机连接', 'Waiting for simulator connection') : stopWithStaleState
            ? tr('实例遥测未更新，发送停止请求', 'Instance telemetry is stale. Send a stop request.') : isRunning
            ? (isPaused ? tr('继续当前仿真', 'Resume Simulation') : tr('停止当前仿真', 'Stop Simulation'))
            : (startWithModelDefaults ? tr('按模型原始位置和端口启动所选实例', 'Start the selected instance with the model position and ports')
              : launchScript || launchModel ? tr('启动当前选择', 'Start Selected Target') : tr('选择脚本或模型', 'Select a Script or Model')))}
        >
          {project ? (project.busy ? tr('处理中…', 'Working…') : project.live ? tr('⏹ 停止', '⏹ Stop') : tr('▶ 运行工程', '▶ Run Project')) :
           startupChoice === 'desktop' ? tr('⏳ 同步中', '⏳ Syncing') :
           displayPhase === 'starting' || displayPhase === 'loading' ? tr('⏳ 加载中', '⏳ Loading') :
           displayPhase === 'stopping' ? tr('⏳ 停止中', '⏳ Stopping') : stopWithStaleState ? tr('发送停止', 'Send Stop') :
           isRunning ? (isPaused ? tr('▶ 继续', '▶ Resume') : tr('⏹ 停止', '⏹ Stop')) : tr('▶ 开始', '▶ Start')}
        </button>
        <button
          className="sim-dropdown-toggle"
          onClick={() => setOpen(o => !o)}
          disabled={runBusy}
          title={tr('仿真菜单', 'Simulation Menu')}
          aria-label={tr('打开仿真菜单', 'Open Simulation Menu')}
          aria-expanded={open}
        >▾</button>
      </div>}
      {statusOnly && fleetControls && <div className={`sim-split-trigger ${fleetActive ? 'active' : ''}`}>
        <button type="button" className="sim-primary-action"
          disabled={!fleetControls.connected || fleetControls.busy || (fleetPrimary === 'start' && !fleetControls.configuredCount)}
          title={tr('控制全部仿真实例', 'Control All Simulator Instances')} onClick={() => { if (fleetPrimary) fleetControls.onCommand(fleetPrimary); }}>
          {fleetControls.busy ? tr('⏳ 发送中', '⏳ Sending') : fleetPrimary === 'stop' ? tr('⏹ 停止', '⏹ Stop') :
            fleetPrimary === 'resume' ? tr('▶ 继续', '▶ Resume') : tr('▶ 开始', '▶ Start')}
        </button>
        <button type="button" className="sim-dropdown-toggle" title={tr('编组操作', 'Fleet Actions')} aria-label={tr('打开编组操作菜单', 'Open Fleet Actions Menu')}
          aria-expanded={open} onClick={() => setOpen(value => !value)}>▾</button>
      </div>}
      {statusOnly && open && fleetControls && <div className="sim-dropdown">{fleetSection}</div>}
      {showBoardStatus && <>
        <button type="button" className={`sim-flight-controller ${flightConnectionClass}`}
          aria-label={flightDescription} title={flightDescription} aria-expanded={panel?.source === 'link'}
          onClick={e => openStatus('link',e.currentTarget)}>
          <svg viewBox="0 0 22 22" aria-hidden="true">
            {flightTransport === 'USB' ? <>
              <path d="M11 16V3m-2 2 2-2 2 2M11 12 6 9V7m5 7 5-3V8" />
              <circle cx="6" cy="6" r="1" /><rect x="14.5" y="5" width="3" height="3" rx=".5" />
              <circle cx="11" cy="18" r="2" />
            </> : <path d="M3 4h16v11h-4v3H7v-3H3zM7 6v3m3-3v3m3-3v3m3-3v3" />}
          </svg>
        </button>
        <div className="sim-runtime-metrics" role="group" title={metricsTitle} aria-label={metricsTitle}
          data-open={panel?.anchor.closest('.sim-runtime-metrics') ? true : undefined}>
          <RuntimeMetric kind="cpu" {...metricAction('cpu')} label={tr('CPU 最高核心占用', 'Peak CPU core')} value={cpuPeak} />
          <RuntimeMetric kind="temperature" {...metricAction('temperature', hottestTemperature == null ? undefined
            : {tab: 'temperature', sensor: ssdIsHotter ? 'ssdC' : 'cpuC'})}
            label={temperatureLabel} value={hottestTemperature} temperatureSource={ssdIsHotter ? 'ssd' : 'cpu'} empty={tr('不可用', 'N/A')} />
          <RuntimeMetric kind="ram" {...metricAction('ram')} label={tr('内存占用', 'Memory usage')} value={memoryPercent} />
          <RuntimeMetric kind="fdm" {...metricAction('fdm')} label={`FDM (${fdmScaleLabel} ${formatFdmTime(fdmScale)})`}
            value={fdmLoading ? null : fdmRunMs} scale={fdmScale} empty={fdmLoading ? '…' : '--'} />
          <button type="button" className="sim-metric-trigger" aria-label={tr('查看性能曲线', 'Open performance charts')}
            aria-expanded={panel?.source === 'charts'} onClick={e => openStatus('charts', e.currentTarget)}>
            <svg className="metric-compact" viewBox="0 0 22 22" aria-hidden="true"><path d="M2 12h4l3-7 4 13 3-8 2 2h2"/></svg>
            <svg className="sim-metric-caret" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
          </button>
        </div>
        <button type="button" className={`sim-mcap-status ${mcapIndicator}`}
          aria-label={mcapDescription} title={mcapDescription} aria-expanded={panel?.source === 'log'}
          onClick={e => openStatus('log',e.currentTarget)}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6"/><circle cx="10" cy="10" r="3"/></svg>
        </button>
      </>}
      {messageControl}
      {panel && <StatusPopover anchor={panel.anchor.closest<HTMLElement>('.sim-runtime-metrics') ?? panel.anchor}
        wide={panel.view === 'chart' || performancePopupOpen}
        label={{chart: tr('状态曲线', 'Status Curve'), overview: tr('性能总览', 'Performance Overview'),
          link: tr('飞控详细状态', 'Flight Controller Details'), log: tr('MCAP 日志状态', 'MCAP Log Status')}[panel.view]}
        onClose={() => setPanel(null)}
        onEscape={performancePopupOpen ? () => showStatusView('chart') : panel.view === 'chart' ? leaveChart : closeStatus}>
        {performancePopupOpen ? overview : panel.view === 'chart' ? <StatusHistoryChart key={panel.source} selection={panel.selection}
          onTab={tab => setPanel(current => current && {...current, selection: {tab}})}
          onClose={leaveChart} returnToDetails={detailView !== undefined} onOverview={() => showStatusView('overview')} now={chartNow}
          fault={instanceStatus?.fresh && instanceSnapshot?.state === 'fault' ? instanceSnapshot.error : undefined}
          fresh={usesInstanceFdm && panel.selection.tab === 'fdm' ? fdmRunMs != null : healthFresh}
          fdmTimeoutMs={fdmTimeoutMs}
          windowStats={fdmIsWindow} history={{fdm:fdmHistory,cpu:cpuHistory,temperature:temperatureHistory,network:networkHistory,resources:resourceHistory}}/>
        : panel.view === 'link' ? (
            <div id="sim-flight-controller-popover" className="sim-flight-controller-popover" role="region" aria-label={uiText("飞控详细状态", "Flying Detail Status")}>
              <div className="sim-flight-controller-popover-head">
                <strong>{uiText("飞控信息", "Flight Information")}</strong>
                <button type="button" autoFocus aria-label={uiText("关闭飞控信息", "Close Flight Controller Details")} onClick={closeStatus}>×</button>
              </div>
              <label className="sim-flight-controller-select">
                <span>{tr('选择飞控', 'Flight controller')}</span>
                <select value={cardInstance} onChange={event => setCardInstance(event.target.value)}>
                  {controllerChoices.map(id => {
                    const controller = flightControllers[id];
                    const binding = flightControllerBindings[id];
                    const port = controller?.network_configured ? controller.network_peer : controller?.device_path;
                    const missing = usbPortMissing(id);
                    const configured = binding?.endpoint?.replace(/^\/dev\//, '') || binding?.model || reportedModels[id];
                    const label = controller && !missing
                      ? [flightControllerModel(controller), port?.replace(/^\/dev\//, '') || configured,
                        !controller.status_stale && !controller.network_configured && !controller.usb_connected ? tr('USB 未连接', 'USB disconnected') : undefined]
                      : [configured, missing ? tr('USB 未连接', 'USB disconnected') : tr('待上报', 'Awaiting status')];
                    return <option key={id} value={id}>{[uiText('实例 {0}', 'Instance {0}', id), ...label].filter(part => part && part !== '--').join(' · ')}</option>;
                  })}
                </select>
              </label>
              {!cardController && <p role="status">{cardUsbMissing
                ? tr('仿真机未检测到该 USB 端口上的飞控', 'No flight controller detected on this simulator USB port')
                : tr('等待仿真机上报飞控状态', 'Waiting for flight controller status')}</p>}
              {!cardController && cardBinding?.endpoint && <dl>
                <dt>{tr('配置端点', 'Configured endpoint')}</dt><dd>{cardBinding.endpoint}</dd>
                {cardUsbMissing && <><dt>{tr('USB 连接', 'USB connection')}</dt><dd>{tr('未连接', 'Disconnected')}</dd></>}
              </dl>}
              {cardController && <>
                {cardController.status_stale && <p>{uiText("状态上报已中断 ", "Status reported interrupted. ")}{((cardController.status_age_ms ?? 0) / 1000).toFixed(1)}{uiText(" 秒，等待更新", " Sec, waiting for update")}</p>}
                <dl>
                  <dt>{uiText("当前链路", "Current link")}</dt><dd>{cardController?.network_configured ? uiText("网口（UDP HIL）", "Ethernet (UDP HIL)") : cardController ? 'USB' : uiText("飞控", "Flight Controller")}</dd>
                  <dt>{uiText("网口连接", "Internet connection")}</dt><dd>{cardController.status_stale ? uiText("待更新", "Awaiting update") : cardController.network_configured == null ? uiText("未上报", "Not reported") : cardController.network_connected ? uiText("已连接", "Connected") : cardController.network_configured ? uiText("等待飞控数据", "Waiting for flight data") : uiText("未启用", "Not enabled")}</dd>
                  {cardController.network_configured && <>
                    <dt>{uiText("飞控地址", "Flying Address")}</dt><dd>{!cardController.status_stale && cardController.network_connected && cardController.network_peer?.trim() || '--'}</dd>
                    <dt>{uiText("本地 HIL 端口", "Local HIL Port")}</dt><dd>{!cardController.status_stale && cardController.network_local_port || '--'}</dd>
                  </>}
                  <dt>{uiText("飞控型号", "Flying Control Model")}</dt><dd>{flightControllerModel(cardController)}</dd>
                  <dt>Board ID</dt><dd>{cardController.heartbeat_alive && !cardController.status_stale && cardController.board_id_available && cardController.board_id != null ? `0x${cardController.board_id.toString(16).toUpperCase().padStart(4, '0')} (${cardController.board_id})` : '--'}</dd>
                  <dt>{uiText("USB 产品名", "USB Product Name")}</dt><dd>{(!cardController.status_stale && cardController.usb_connected && cardController.usb_product?.trim()) || '--'}</dd>
                  <dt>USB VID:PID</dt><dd>{flightControllerUsbId(cardController)}</dd>
                  <dt>{uiText("USB 设备路径", "USB Device Path")}</dt><dd>{(!cardController.status_stale && cardController.usb_connected && cardController.device_path?.trim()) || '--'}</dd>
                  <dt>{uiText("飞控固件", "Flying Solids")}</dt><dd>{cardController.heartbeat_alive && !cardController.status_stale ? flightControllerFirmware(cardController.autopilot) : '--'}</dd>
                  <dt>{uiText("USB 连接", "USB Connection")}</dt><dd>{cardController.status_stale ? uiText("待更新", "Awaiting update") : cardController.usb_connected ? uiText("已连接", "Connected") : uiText("未连接", "Disconnected")}</dd>
                  <dt>{uiText("心跳", "Heart rate.")}</dt><dd>{cardController.status_stale ? uiText("待更新", "Awaiting update") : cardController.heartbeat_alive ? uiText("在线", "Online") : uiText("离线", "Offline")}</dd>
                  <dt>{uiText("已接收心跳", "Heart beats received")}</dt><dd>{cardController.heartbeat_count}{uiText(" 包", " Package")}</dd>
                  <dt>{uiText("最近心跳", "My heart's been beating lately.")}</dt><dd>{cardController.heartbeat_alive && !cardController.status_stale ? uiText("{0} ms 前", "{0} ms", cardController.heartbeat_age_ms) : '--'}</dd>
                  <dt>HIL_ACTUATOR_CONTROLS</dt><dd>{!cardController.status_stale && cardController.actuator_rate_available && Number.isFinite(cardController.actuator_rate_hz) ? `${cardController.actuator_rate_hz!.toFixed(1)} Hz` : '--'}</dd>
                  <dt>{uiText("解锁状态", "Unlock Status")}</dt><dd>{cardController.heartbeat_alive && !cardController.status_stale ? (cardController.armed ? uiText("已解锁", "Armed") : uiText("未解锁", "Un unlocked")) : uiText("未知", "Unknown")}</dd>
                  <dt>{uiText("模式", "Mode")}</dt><dd>{flightMode(cardController)}</dd>
                </dl>
              </>}
              {detailChartLink}
            </div>
        ) : (
            <div id="sim-mcap-popover" className="sim-flight-controller-popover sim-mcap-popover" role="region" aria-label={uiText("MCAP 日志状态", "MMAP Log Status")}>
              <div className="sim-flight-controller-popover-head">
                <strong>{uiText("MCAP 日志", "MMAP Log")}</strong>
                <button type="button" autoFocus aria-label={uiText("关闭 MCAP 日志状态", "Close MCAP Log Status")} onClick={closeStatus}>×</button>
              </div>
              {!mcapStatus && <p>{uiText("等待任务机上报 MCAP 状态", "Waiting for tasker to report MMAP status")}</p>}
              {mcapStatus && <>
                {mcapStatus.bufferFull && <p>{uiText("日志缓存暂满，新数据可能丢弃；写盘释放空间后自动恢复。", "Log caches are temporarily closed and new data may be discarded; write disks will automatically recover after release of space.")}</p>}
                <dl>
                  <dt>{uiText("录制状态", "Record Status")}</dt><dd>{mcapState}</dd>
                  <dt>{uiText("已录制数据", "Recorded data")}</dt><dd>{formatMcapBytes(mcapStatus.recordedBytes)}</dd>
                  {typeof mcapStatus.bufferCapacityBytes === 'number' && mcapStatus.bufferCapacityBytes > 0 && <>
                    <dt>{uiText("缓存占用 / 容量", "Cache Occupancy/ Capacity")}</dt><dd>{formatMcapBytes(mcapStatus.bufferUsedBytes ?? 0)} / {formatMcapBytes(mcapStatus.bufferCapacityBytes)}</dd>
                    {typeof mcapStatus.writeThresholdBytes === 'number' && mcapStatus.writeThresholdBytes > 0 && <>
                      <dt>{uiText("有效写入阈值", "Effectively write thresholds")}</dt><dd>{formatMcapBytes(mcapStatus.writeThresholdBytes)}</dd>
                    </>}
                  </>}
                  <dt>{uiText("录制速度", "Record speed")}</dt><dd>{mcapRate == null ? (mcapStatus.recording ? uiText("计算中", "Calculating") : '--') : formatNetworkRate(mcapRate)}</dd>
                  <dt>{uiText("SD 写入", "SD Write")}</dt><dd>{mcapWriteState}</dd>
                  <dt>{uiText("已写入 SD", "Written in SD")}</dt><dd>{formatMcapBytes(mcapStatus.writtenBytes)}</dd>
                </dl>
                <p className="sim-mcap-note">{uiText("已录制数据为累计原始数据量。已同步写盘的数据会释放缓存，最终文件大小随压缩率变化。", "Recorded data are cumulative raw data volumes. Data that are synchronized will release caches, and the final file size changes with compression rate.")}</p>
              </>}
              {detailChartLink}
            </div>
        )}
      </StatusPopover>}
      {!statusOnly && open && (
        <div className="sim-dropdown">
          <div className="sim-dropdown-header">
            <div className="sim-status-info">
              <span className="sim-status-text">{statusText}</span>
              {(sceneModel || displayName) && <span className="sim-status-target" title={sceneModel || activeName}>{sceneModel || displayName}</span>}
              {displayPhase !== 'idle' && (
                <span className="sim-status-target sim-runtime-time">{uiText("⏱ 已运行 ", "Elapsed ")}{elapsedSimulationTime == null ? '--' : `${elapsedSimulationTime.toFixed(1)} s`}
                  {uiText(" / 总计 ", " Total ")}
                  {scopedInstance || totalSimulationTime == null ? uiText("未设置", "Not set") : `${totalSimulationTime.toFixed(1)} s`}
                </span>
              )}
              {external && cpuLoad !== null && (
                <span className="sim-status-target">
                  CPU {cpuLoad.toFixed(1)}%
                  {!scopedInstance && simulationDt != null && uiText(" · 步长 {0} s · {1} Hz", " · Time step {0} s · {1} Hz", simulationDt.toFixed(4), (1 / simulationDt).toFixed(0))}
                </span>
              )}
            </div>
          </div>

          {external && (
            <div className="sim-menu-external-hint">
              {localRuntime ? uiText("JSBSim 由上位机本机模型服务管理", "JSBSim is managed by an onboard machine model service") : uiText("JSBSim 由 px4-jsbsim-bridge 管理", "JSBSim managed by px4-jsbsim-bridge")}
            </div>
          )}

          <div className="sim-menu-list">
            <div className="sim-menu-section-title">{uiText("🎮 仿真", "♪ The simulations ♪")}</div>
            {project?.live && <button type="button" className="sim-menu-item" disabled={primaryActionDisabled}
              onClick={() => { setOpen(false); void project.control(project.frame?.state === 'paused' ? 'resume' : 'pause'); }}>
              {project.frame?.state === 'paused' ? tr('▶ 继续', '▶ Resume') : tr('⏸ 暂停', '⏸ Pause')}
            </button>}
            {!project && isRunning && (
              <>
                <button className="sim-menu-item" onClick={() => scopedInstance ? runInstanceAction('restart', instanceCommand?.modelDefaults)
                  : localRuntime ? void handleRunSelected({ restart: true })
                  : modelDefaultsActive ? void handleRunSelected({ modelDefaults: true, restart: true })
                    : instanceLaunchTarget ? runInstanceAction('restart') : void handleRestart()}
                  disabled={startupBlocked || runBusy || (instanceLaunchTarget ? !instanceCanControl || !canUseInstanceState || !launchModel : external && !connected)}>
                  {displayPhase === 'restarting' ? uiText("⏳ 重新运行中…", "⏳ Restarting…") : uiText("🔄 重新运行", "Rerun")}
                </button>
                <button className="sim-menu-item" onClick={togglePause} disabled={!canTogglePause}>
                  {displayPhase === 'pausing' ? uiText("⏳ 暂停中…", "⏳ Pausing…") : displayPhase === 'resuming' ? uiText("⏳ 继续中…", "⏳ Resuming…") : isPaused ? uiText("▶ 继续", "▶ Resume") : uiText("⏸ 暂停", "⏸ Pause")}
                </button>
              </>
            )}
            {!project && !isRunning && startWithModelDefaults && instanceLaunchTarget && selectedInstance && (
              <button type="button" className="sim-menu-item" disabled={primaryActionDisabled}
                onClick={() => { setOpen(false); setSubmenu(null); runInstanceAction('start'); }}>
                {uiText('按实例 {0} 配置启动', 'Start With Instance {0} Settings', selectedInstance.id)}
              </button>
            )}
            {selectedInstance?.model && onOpenInstanceHil && (
              <button type="button" className="sim-menu-item" disabled={runBusy}
                onClick={() => { setOpen(false); onOpenInstanceHil(); }}>
                {uiText('实例 {0} HIL 端口', 'Instance {0} HIL ports', selectedInstance.id)}
              </button>
            )}

            <div className="sim-menu-divider" />

            <div className="sim-submenu">
              <button
                className={`sim-menu-item sim-menu-parent ${submenu === 'script' ? 'open' : ''}`}
                disabled={!!scopedInstance}
                title={scopedInstance ? uiText('脚本运行由主实例 01 支持', 'Scripts run on instance 01') : undefined}
                onClick={() => toggleSubmenu('script')}
              >{uiText("📋 脚本选择", "Script Selection ")}{launchScript && ` · ${launchScript.split('/').pop()?.replace(/\.xml$/i, '')}`} <span className="sim-caret">▸</span>
              </button>
              {submenu === 'script' && (
                <div className="sim-submenu-list">
                  {tests.length === 0 && <div className="sim-submenu-empty">{uiText("无可用脚本", "No script available")}</div>}
                  {tests.map(t => (
                    <button
                      key={t.path}
                      data-submenu="script"
                      data-selected={selectedTest === t.path ? 'true' : 'false'}
                      className={`sim-submenu-item sim-script-card ${selectedTest === t.path ? 'selected' : ''}`}
                      onClick={() => handleRunScript(t.path)}
                      disabled={runBusy}
                      title={uiText("选择脚本 {0}", "Select Script {0}", t.file)}
                    >
                      <span className="sim-script-icon">▶</span>
                      <span className="sim-script-info">
                        <span className="sim-script-name">{t.name}</span>
                        <span className="sim-script-file">{t.file}</span>
                      </span>
                      <span className="sim-script-state">{selectedTest === t.path ? uiText("已选", "Selected") : uiText("可运行", "Ready")}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="sim-submenu">
              <button
                className={`sim-menu-item sim-menu-parent ${submenu === 'model' ? 'open' : ''}`}
                onClick={() => toggleSubmenu('model')}
              >{uiText("🛩️ 模型", "Models ")}{visibleModel && ` · ${visibleModel.split('/').pop()?.replace(/\.xml$/i, '')}`} <span className="sim-caret">▸</span>
              </button>
              {submenu === 'model' && (
                <div className="sim-submenu-list">
                  {models.length === 0 && <div className="sim-submenu-empty">{uiText("无可用模型", "No model available")}</div>}
                  {models.map(m => (
                    <button
                      key={m.path}
                      data-submenu="model"
                      data-selected={visibleModel === m.path ? 'true' : 'false'}
                      className={`sim-submenu-item ${visibleModel === m.path ? 'selected' : ''}`}
                      onClick={() => handleSelectModel(m.path)}
                      disabled={runBusy}
                      title={uiText("选择仿真模型 {0}", "Select simulation model {0}", m.name)}
                    >
                      {m.name}
                    </button>
                  ))}
                </div>
              )}
            </div>

          </div>

          {(instanceCommand?.error || error) && <div className="sim-error">{instanceCommand?.error || error}</div>}
        </div>
      )}
      {usesPrimaryRuntime && !inFlightScene && scriptEditor.name && !scriptEditorExpanded && createPortal(
        <button className="script-flow-mini" onClick={() => setScriptEditorExpanded(true)} title={uiText("点击查看完整脚本逻辑", "Click to see full script logic")}>
          <span className="script-flow-mini-head">📋 {scriptEditor.name}</span>
          <span className="script-flow-mini-meta">
            ✈️ {scriptEditor.aircraft}{uiText("　⏱ 步长 ", " Long walk. ")}{scriptEditor.dt || '—'}s
            <span className="script-flow-mini-duration">{uiText("总时长 ", "Total duration ")}{totalSimulationTime == null ? uiText("未设置", "Not set") : `${totalSimulationTime.toFixed(1)}s`}
            </span>
          </span>
          <span className="script-flow-mini-track"><i>▶</i>{scriptEditor.events.slice(0, 4).map((event, index) => <i key={`${event.name}-${index}`}>{index + 1}</i>)}<i>■</i></span>
          <span className="script-flow-mini-hint">{uiText("点击展开完整逻辑", "Click to expand full logic")}</span>
        </button>, document.body
      )}
      {usesPrimaryRuntime && scriptEditor.name && scriptEditorExpanded && <ScriptEditorDialog value={scriptEditor} variables={globalVariables} onChange={setScriptEditor} onSave={handleSaveScript} onClose={() => setScriptEditorExpanded(false)} />}
    </div>
  );
}
