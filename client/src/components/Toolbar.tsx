import { invoke } from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import { modelStorage } from '../utils/modelStorage';
import workspaceIcon from '../../../src-tauri/icons/128x128.png';
import { version as configuredAppVersion } from '../../../src-tauri/tauri.conf.json';
import { windProfileError } from '../sim/windProfile';
import { useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { cachedEditBaseline, changedModelPaths, compactModelBaseline, editBaselineFor, mainXmlPath, readRemoteBaseline, remoteBaselineKey, restoreModelBaseline, type ModelProject } from '../utils/modelChanges';
import { environmentFromProject, environmentFields } from '../sim/runtimeParameters';
import { getComponentDef } from '../utils/componentDefs';
import { ftpDownloadSimConfig, ftpUploadSimConfig, openWorkshopSlot, missingUserModelFiles, saveUserModelFiles, syncSimulatorIdleUsbPorts } from '../utils/tauriApi';
import { prepareModelXml, compareModelXml, type RemoteXmlChange } from '../utils/modelXmlSync';
import { validatePropellerAero } from '../utils/propellerAero';
import { batteryValidationError } from '../utils/propulsionBattery';
import { useFlowStore } from '../store/flowStore';
import { generateXml, generateSubfile, parseXml, loadProject as loadProjectApi, loadAircraft, simListModels, ftpDownloadXml, ftpUploadFile, ftpUploadModelAssets, checkModelAssets, listRemoteXmlParent, isRemoteUploadEnabled } from '../utils/tauriApi';
import { parseSerialSensors, serializeSerialSensors } from '../utils/serialSensorXml';
import { parsePwmCaptures, serializePwmCaptures } from '../utils/pwmCaptureXml';
import AircraftWizard from './AircraftWizard';
import AircraftLibrary from './AircraftLibrary';
import SimMenu, { type FleetControls, type SceneRuntimeStatus } from './SimMenu';
import JsbsimConsole, { type JsbsimConsoleProps, type JsbsimLogSink } from './JsbsimConsole';
import TelemetryRecorder from './TelemetryRecorder';
import SimulationConfigDialog from './SimulationConfigDialog';
import type { FleetOverrideProps } from './FleetInstanceOverrides';
import { FLEET_INSTANCE_IDS, fleetNetwork, fleetSlotIds, instanceNetwork, type FleetModelGroup } from '../utils/fleetModelGroups';
import LocalSettingsDialog from './LocalSettingsDialog';
import VoiceAssistant from './VoiceAssistant';
import J23GuideDialog from './J23GuideDialog';
import NshConsoleDialog from './NshConsoleDialog';
import Px4ToolboxWindowHost from './Px4ToolboxWindow';
import WindowControls from './WindowControls';
import { useDesktopUpdate } from './DesktopUpdate';
import ToolbarMenu, { MenuIcon, visibleMenuTrigger, type CommandCategory, type MenuCategory, type MenuGroup, type ToolbarMenuId } from './ToolbarMenu';
import { hideTestToolbox, openTestToolbox, rcSourceOptions, sessionIsActive, setTestDisplay, useFlightTestStore } from '../flight-test/session';
import { phaseOneHandler } from '../flight-test/mcpPhaseOne';
import { useUpperMcp, type McpSceneLoader } from '../flight-test/mcp';
import type { WorkshopMcpHandler } from '../workshop/mcp';
import { isSlotModel, type BindWorkshop } from '../workshop/slots';
import SerialAssistantDialog from './SerialAssistantDialog';
import UsbFileManager from './UsbFileManager';
import XmlSourceBrowser, { type XmlSourceDocument } from './XmlSourceBrowser';
import ModelSyncBar from './ModelSyncBar';
import ModelVersionsDialog from './ModelVersionsDialog';
import { captureModelVersion, MODEL_COMMIT_NOTE_LIMIT, openCheckedEditorModel, readSimulatorEditorLayout, saveSimulatorEditorLayout, type CheckedEditorModel, type ModelRevision } from '../utils/tauriApi';
import ModelPullDialog from './ModelPullDialog';
import { comparePulledModel } from '../utils/modelPull';
import { editorLayoutPath, parseEditorLayout, serializeEditorLayout } from '../utils/editorLayout';
import { useSignalMonitorStore } from '../store/signalMonitorStore';
import { isTauri, selectModelImport, getSimulatorTransportMode, getPlotJugglerRate, setPlotJugglerRate, startPlotJuggler, simListInstances, type SimInstanceSummary } from '../utils/tauriApi';
import { getVersion } from '@tauri-apps/api/app';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { uiText, useLanguage } from '../i18n';
import { validateXmlSource, showXmlDiagnostic } from '../utils/xmlDiagnostics';
import { getToolbarAppearance, saveToolbarAppearance, toolbarBackground, type ToolbarAppearance } from '../utils/toolbarAppearance';
import { useAppTheme } from '../utils/appTheme';
import { loadHudLayout } from '../sim/flightHud';
import { useEditorInstanceControl, type EditorSimInstance } from '../sim/useEditorInstanceControl';
import { sameInstanceModel, startupSimulatorInstance } from '../utils/fleetInstanceStatus';

import { applyResolved,reportMissing,resolveStructure } from '../urdf/resolve';
import { restoreStructure, useUrdfSession } from '../urdf/session';
import { pickProject } from '../utils/tauriApi';
import {captureScene, setProject, useJve, type Project} from '../project/state';
import {readPackage, savedProjectModel, writePackage} from '../project/archive';
import {captureModel, includeModel, workshopModel} from '../project/capture';
import {ProjectManager} from '../project/ProjectManager';
import { ProjectTarget, useProjectRuntime } from '../project/ProjectRuntime';
import {listenProjectParameters} from '../project/controllerBridge';

interface ToolbarProps extends FleetOverrideProps {
  onMcpLoadScene?: McpSceneLoader;
  onWorkshopMcp?: WorkshopMcpHandler;
  workshopBindingRef?: RefObject<BindWorkshop>;
  onMcpOpenScene?: (instance: string) => void;
  mcpConfigDirty?: boolean;
  sceneToolbarRef?: (element: HTMLDivElement | null) => void;
  workshopToolbarRef?: (element: HTMLDivElement | null) => void;
  scenePx4StatusHost?: HTMLDivElement | null;
  sceneInstance?: string;
  onSelectSceneInstance?: (id: string) => void;
  onSceneRuntimeChange?: (status: SceneRuntimeStatus | null) => void;
  onShow3D?: () => void;
  jsbsimConsole?: JsbsimConsoleProps;
  onLog?: JsbsimLogSink;
  onToggleHud?: () => void;
  onEditHud?: () => void;
  hudVisible?: boolean;
  onShowLogCenter?: () => void;
  fleetControls?: FleetControls;
  workspace?: 'editor' | 'multi' | 'scene' | 'workshop';
  onSelectWorkspace?: (workspace: 'editor' | 'multi' | 'scene' | 'workshop', canvasLoaded?: boolean) => void;
  onProjectInstance?: (id?: string) => void;
  activeInstance?: string;
  instanceSlots?: Record<string, string>;
  simConnected?: boolean;
  instanceSnapshot?: SimInstanceSummary | null;
  editorSwitchRequest?: string | null;
  onEditorSwitchHandled?: (result: 'switched' | 'cancelled' | 'failed') => void;
  onSelectInstance?: (id: string) => void;
  onSelectMultiInstance?: (id: string) => void;
  onAssignInstanceModel?: (id: string, model: string) => void;
  onLoadFleetGroup?: (group: FleetModelGroup) => boolean | void;
  onModelContextChange?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onCopy?: () => void;
  onPaste?: () => void;
}

type ImportFileCategory = 'initialization' | 'model-config' | 'system' | 'engine' | 'companion';
type ImportFile = { name: string; xml: string; category: ImportFileCategory };

interface PendingModelImport {
  mainFileName: string;
  mainXml: string;
  referenceFiles: ImportFile[];
  assets: Array<{ name: string; size: number }>;
  fromDirectory: boolean;
  sourceDirectory?: string;
  originalModelName: string;
  modelName: string;
  renameFdmConfig: boolean;
}

function projectFingerprint(project: { aircraft: any; nodes: any[]; edges: any[]; subFiles?: any[]; xmlFiles?: any[] }): string {
  return JSON.stringify({
    aircraft: project.aircraft,
    nodes: project.nodes,
    edges: project.edges,
    subFiles: project.subFiles || [],
    xmlFiles: project.xmlFiles || [],
  });
}

function modelSyncFingerprint(project: ModelProject): string {
  return JSON.stringify({ model: compactModelBaseline(project), sources: project.xmlFiles?.map(file => [file.path, file.originalXml, file.currentXml]) });
}

function setRemoteBaseline(model: string, value: string, localWorkshop = false) {
  const baseline = compactModelBaseline(JSON.parse(value));
  if (localWorkshop) baseline.localWorkshop = true;
  modelStorage.setItem(remoteBaselineKey(model), JSON.stringify(baseline));
  window.dispatchEvent(new Event('jsbsim-remote-baseline-changed'));
}

function serialSensorPath(model: string): string {
  return `config/models/${model}.serial.xml`;
}

function pwmCapturePath(model: string): string {
  return `config/models/${model}.pwm.xml`;
}

// Keep the library's editable copy current after an explicit local save or
// verified simulator write. A deleted/renamed entry must not be resurrected.
async function updateUserModel(project: ModelProject, model: string, files: Map<string, string>) {
  const copy = project.xmlFiles?.find(file => file.category === 'main')?.userModel;
  if (!copy) return;
  const entry = JSON.parse(localStorage.getItem('jsbsim-user-models') || '[]')
    .find((item: any) => item.snapshotKey === copy.key && item.id === model);
  if (!entry) return;
  files.set(editorLayoutPath(model), serializeEditorLayout(project, model));
  await saveUserModelFiles(copy.key, model, entry.name, Object.fromEntries(files));
}

async function readEnvironmentConfig(path: string): Promise<string | null> {
  try { return (await ftpDownloadSimConfig(path)).content; }
  catch (error) {
    const parent = await listRemoteXmlParent('config/models');
    if (!parent.exists || !parent.files.includes(path.split('/').pop()!)) return null;
    throw error;
  }
}
async function withEnvironment(data: any, model: string) {
  return applyEnvironment(data, await readEnvironmentConfig(`config/models/${model}.json`));
}

function applyEnvironment(data: any, content: string | null) {
  if (!content) return data;
  const environment = JSON.parse(content).environment;
  if (!environment || typeof environment !== 'object') return data;
  const def = getComponentDef('environment')!;
  const params = Object.fromEntries(Object.entries(def.params).map(([key, value]) => [key, value.default]));
  for (const [field, configKey] of environmentFields) if (Number.isFinite(environment[configKey])) params[field] = environment[configKey];
  if (environment.windProfile) params.wind_profile = environment.windProfile;
  return { ...data, nodes: [...data.nodes.filter((node: any) => node.data.componentType !== 'environment'), {
    id: 'runtime-environment', type: 'aircraftComponent', position: { x: 40, y: 40 },
    data: { label: def.label, componentType: 'environment', params },
  }] };
}

async function loadRemoteXmlForReview(path: string): Promise<string | null> {
  try {
    return (path.endsWith('.json') ? await ftpDownloadSimConfig(path) : await ftpDownloadXml(path)).content;
  } catch (error) {
    const separator = path.lastIndexOf('/');
    if (separator < 0) throw error;
    const parent = await listRemoteXmlParent(path.slice(0, separator));
    const name = path.slice(separator + 1).toLowerCase();
    if (!parent.exists || !parent.files.some(file => file.toLowerCase() === name)) return null;
    throw error;
  }
}

async function withPwmCaptures(data: any, model: string, onSource?: (path: string, content: string) => void): Promise<any> {
  let source: string;
  try {
    source = (await ftpDownloadXml(pwmCapturePath(model))).content;
  } catch (error) {
    const parent = await listRemoteXmlParent('config/models');
    if (parent.files.some(file => file.toLowerCase() === `${model}.pwm.xml`.toLowerCase())) throw error;
    return data;
  }
  onSource?.(pwmCapturePath(model), source);
  return applyPwmCaptures(data, source);
}

function applyPwmCaptures(data: any, source: string | null): any {
  if (source === null) return data;
  const captures = parsePwmCaptures(source);
  const existing = Array.isArray(data.nodes) ? data.nodes : [];
  const right = existing.reduce((x: number, node: any) => Math.max(x, Number(node.position?.x) || 0), 0) + 320;
  const pwmNodes = captures.map((capture, index) => ({
    id: `pwm-capture-${index}`, type: 'aircraftComponent', data: capture,
    position: { x: right, y: index * 170 },
  }));
  return { ...data, nodes: [...existing, ...pwmNodes] };
}

async function withSerialSensors(data: any, model: string, onSource?: (path: string, content: string) => void): Promise<any> {
  let source: string | null = null;
  try {
    const remote = await ftpDownloadXml(serialSensorPath(model));
    source = remote.content;
    onSource?.(serialSensorPath(model), source);
  } catch (error) {
    const parent = await listRemoteXmlParent('config/models');
    if (parent.files.some(file => file.toLowerCase() === `${model}.serial.xml`.toLowerCase())) {
      throw error;
    }
  }
  return applySerialSensors(data, model, source);
}

function applySerialSensors(data: any, model: string, source: string | null): any {
  if (source === null) {
    if (model !== 'H7') return data;
    source = '<?xml version="1.0"?><serial_outputs version="1"><output name="Viztra HYM1" protocol="VIZTRA_HYM1" device="/dev/ttyS1" baud="115200" logic_name="H7_Viztra"/></serial_outputs>';
  }
  const sensors = parseSerialSensors(source);
  const existing = Array.isArray(data.nodes) ? data.nodes : [];
  const right = existing.reduce((x: number, node: any) => Math.max(x, Number(node.position?.x) || 0), 0) + 320;
  const serialNodes = sensors.map((sensor, index) => ({
    id: `serial-sensor-${index}`, type: 'aircraftComponent', data: sensor,
    position: { x: right, y: index * 170 },
  }));
  const serialEdges = serialNodes.flatMap(node => {
    const logicName = String(node.data.params.logic_name || '');
    const source = existing.find((candidate: any) => {
      const params = candidate.data?.params || {};
      const file = String(params.file || params._source_file || '').replace(/\.xml$/i, '').split('/').pop();
      return candidate.data?.componentType === 'system' && logicName &&
        (file === logicName || params.name === logicName);
    });
    return source ? [{ id: `serial-link-${node.id}`, source: source.id, sourceHandle: 'system',
      target: node.id, targetHandle: 'sensor', type: 'smoothstep' }] : [];
  });
  return { ...data, nodes: [...existing, ...serialNodes], edges: [...(data.edges || []), ...serialEdges] };
}

function comparableXml(xml: string): string {
  return String(xml || '').replace(/\r\n?/g, '\n').trim();
}

function escapeXmlAttribute(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function getXmlAttribute(tag: string, name: string): string {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'));
  return match?.[2] || '';
}

function setXmlAttribute(tag: string, name: string, value: unknown): string {
  if (value === undefined || value === null || String(value).trim() === '') return tag;
  const escaped = escapeXmlAttribute(value);
  const expression = new RegExp(`(\\s${name}\\s*=\\s*)(["'])(.*?)\\2`, 'i');
  if (expression.test(tag)) {
    return tag.replace(expression, (_match, prefix) => `${prefix}"${escaped}"`);
  }
  return tag.replace(/(\s*\/?>)$/, (_match, ending) => ` ${name}="${escaped}"${ending}`);
}

function removeXmlAttribute(tag: string, name: string): string {
  return tag.replace(new RegExp(`\\s${name}\\s*=\\s*(["']).*?\\1`, 'i'), '');
}

function fdmConfigName(xml: string): string {
  const tag = xml.match(/<fdm_config\b[^>]*>/i)?.[0] || '';
  return getXmlAttribute(tag, 'name').trim();
}

function renameFdmConfig(xml: string, modelName: string): string {
  let changed = false;
  const renamed = xml.replace(/<fdm_config\b[^>]*>/i, tag => {
    changed = true;
    return setXmlAttribute(tag, 'name', modelName);
  });
  if (!changed) throw new Error(uiText("未找到 <fdm_config> 主模型标签。", "Could not find the main model’s <fdm_config> element."));
  return renamed;
}

function xmlRoot(xml: string, name: string): string {
  validateXmlSource(xml, name);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error(uiText("{0} 不是有效的 XML，请检查文件内容。", "{0} is not valid XML. Check the file contents.", name));
  return doc.documentElement.localName.toLowerCase();
}

function importedFileCategory(name: string, xml: string): ImportFileCategory {
  const lower = name.toLowerCase();
  const root = xmlRoot(xml, name);
  // Check the actual document root, including comments/DOCTYPE before it.
  // A misleading filename must not turn a system/model into initialization.
  if (root === 'initialize') return 'initialization';
  if (root === 'propertylist' || root === 'fdm_config' || lower.endsWith('-set.xml')) return 'model-config';
  if (['system', 'flight_control'].includes(root)) return 'system';
  if (['piston_engine', 'turbine_engine', 'turboprop_engine', 'rocket_engine', 'electric_engine', 'propeller', 'thruster'].includes(root)) return 'engine';
  if (lower.includes('/systems/') || lower.startsWith('systems/')) return 'system';
  if (lower.includes('/engine/') || lower.startsWith('engine/')) return 'engine';
  return 'companion';
}

function suggestedImportModelName(mainFileName: string): string {
  const base = mainFileName.replace(/\\/g, '/').split('/').pop() || 'aircraft';
  return base.replace(/\.xml$/i, '').replace(/[^a-zA-Z0-9_.-]/g, '_') || 'aircraft';
}

function importCategoryLabel(category: ImportFileCategory | 'main', isZh: boolean): string {
  const zh: Record<ImportFileCategory | 'main', string> = {
    main: '主模型', initialization: '初始化/重置', 'model-config': '模型配置', system: '系统', engine: '发动机/螺旋桨', companion: '关联文件',
  };
  const en: Record<ImportFileCategory | 'main', string> = {
    main: 'Main model', initialization: 'Initialization', 'model-config': 'Model config', system: 'System', engine: 'Engine / propeller', companion: 'Companion',
  };
  return (isZh ? zh : en)[category];
}

export default function Toolbar({ onShow3D, jsbsimConsole, onLog, onToggleHud, onEditHud, hudVisible = true, onShowLogCenter, fleetControls, workspace = 'editor', onSelectWorkspace, activeInstance = '01', instanceSlots = {}, instanceSnapshot, simConnected = false, editorSwitchRequest,
  onEditorSwitchHandled, onProjectInstance, onSelectInstance, onSelectMultiInstance, onAssignInstanceModel, initialOverrides, onInitialOverridesChange, localHil, networkOverrides, onNetworkOverridesChange, onLoadFleetGroup, onModelContextChange, onUndo, onRedo, onCopy, onPaste, sceneToolbarRef, workshopToolbarRef, workshopBindingRef, scenePx4StatusHost, sceneInstance, onSelectSceneInstance, onSceneRuntimeChange, onMcpLoadScene, onWorkshopMcp, onMcpOpenScene, mcpConfigDirty }: ToolbarProps) {
  const { isZh } = useLanguage();
  const { aircraft, setAircraft, nodes, edges, subFiles, xmlFiles, xmlEditBaseline, loadProject, clearAll } = useFlowStore();
  const hasLoadedModel = nodes.length > 0 || xmlFiles.length > 0;
  const loadedModelDirectory = (() => {
    const mainPath = xmlFiles.find(file => file.category === 'main')?.path || '';
    const match = mainPath.replace(/\\/g, '/').match(/^aircraft\/([^/]+)\//i);
    return match?.[1] || '';
  })();
  // handleOpenRemoteModel records the exact FTP directory selected by the
  // user/script. This remains authoritative even when parsing replaces the
  // project aircraft name with the human-readable fdm_config name.
  const remoteModelDirectory = modelStorage.getItem('jsbsim-remote-model') || '';
  const [showXml, setShowXml] = useState(false);
  const [showXmlSourceBrowser, setShowXmlSourceBrowser] = useState(false);
  const urdfTrial = useUrdfSession(s=>s.trial);
  const [pendingImport, setPendingImport] = useState<PendingModelImport | null>(null);
  const [xmlContent, setXmlContent] = useState('');
  // An import result belongs to the current import action. Restoring the old
  // modal on startup makes stale references look like a new import result.
  const [importedSubFiles, setImportedSubFiles] = useState<Array<{ name: string; referenced: boolean; category?: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [switchingInstance, setSwitchingInstance] = useState<string | null>(null);
  const [instanceCheck, setInstanceCheck] = useState<(Pick<CheckedEditorModel, 'status' | 'revision'> & { model: string }) | null>(null);
  const appliedCheck = useRef<{ model: string; fingerprint: string; baseline: ModelProject | null; layout: string } | null>(null);
  const instanceSwitchInFlight = useRef(false);
  const latestInstanceSlots = useRef(instanceSlots);
  latestInstanceSlots.current = instanceSlots;
  const [startupSynchronized, setStartupSynchronized] = useState(false);
  const [startupInstances, setStartupInstances] = useState<SimInstanceSummary[]>();
  useEffect(() => {
    if (!isTauri || startupSynchronized || useJve.getState().project) return;
    if (!simConnected || workspace !== 'editor') {
      setStartupInstances(undefined);
      return;
    }
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const items = await simListInstances();
        if (active) setStartupInstances(items);
      } catch (error) {
        console.warn('[Instance sync] Could not read simulator instances:', error);
      } finally { pending = false; }
    };
    void refresh();
    const timer = window.setInterval(refresh, 750);
    return () => { active = false; window.clearInterval(timer); };
  }, [simConnected, startupSynchronized, workspace]);
  const [showWizard, setShowWizard] = useState(false);
  const [showLibrary, setShowLibrary] = useState(false);
  const [activeMenu, setActiveMenu] = useState<ToolbarMenuId | null>(null);
  const desktopUpdate = useDesktopUpdate(isZh);
  const [appVersion, setAppVersion] = useState(configuredAppVersion);
  useEffect(() => {
    if (!isTauri) return;
    void getVersion().then(version => {
      if (typeof version === 'string' && version) setAppVersion(version);
    }).catch(() => {});
  }, []);
  const workspaceClickTimer = useRef<number>();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [instanceModels, setInstanceModels] = useState<string[]>([]);
  const [instanceModelsError, setInstanceModelsError] = useState('');
  const [showTelemetryRecorder, setShowTelemetryRecorder] = useState(false);
  const [telemetryRecording, setTelemetryRecording] = useState(false);
  const [showNshConsole, setShowNshConsole] = useState(false);
  const showPx4Toolbox = useFlightTestStore(s => s.toolboxVisible);
  const px4ToolboxVisited = useFlightTestStore(s => s.toolboxVisited);
  const setShowPx4Toolbox = (visible: boolean) => visible ? openTestToolbox() : hideTestToolbox();
  const [showSerialAssistant, setShowSerialAssistant] = useState(false);
  const [showUsbFiles, setShowUsbFiles] = useState(false);
  const [versionsModel, setVersionsModel] = useState<string | null>(null);
  const [pullInitialModel, setPullInitialModel] = useState<string | null>(null);
  const [simulationConfig, setSimulationConfig] = useState<'parameters' | 'hil' | 'dynamics' | null>(null);
  const [plotJugglerOpening, setPlotJugglerOpening] = useState(false);
  const [showLocalSettings, setShowLocalSettings] = useState(false);
  const [showVoiceAssistant, setShowVoiceAssistant] = useState(false);
  const [voiceExecuting,setVoiceExecuting] = useState(false);
  useEffect(() => {
    const open = () => setShowVoiceAssistant(true);
    window.addEventListener('jsbsim-voice-open', open);
    return () => window.removeEventListener('jsbsim-voice-open', open);
  }, []);
  const [showJ23Guide, setShowJ23Guide] = useState(false);
  const theme = useAppTheme();
  const [toolbarAppearances, setToolbarAppearances] = useState(() => ({
    default: getToolbarAppearance('default'),
    dark: getToolbarAppearance('dark'),
    'soft-light': getToolbarAppearance('soft-light'),
    outdoor: getToolbarAppearance('outdoor'),
  }));
  const toolbarAppearance = toolbarAppearances[theme];
  const updateToolbarAppearance = (appearance: ToolbarAppearance) => {
    setToolbarAppearances(previous => ({ ...previous, [theme]: appearance }));
    saveToolbarAppearance(theme, appearance);
  };
  const [librarySimulationModel, setLibrarySimulationModel] = useState('');
  const [recentProjects, setRecentProjects] = useState<Array<{ filename: string; path: string; openedAt: string }>>(() => JSON.parse(modelStorage.getItem('jsbsim-recent-projects') || '[]'));
  const fileInputRef = useRef<HTMLInputElement>(null);
  const directoryInputRef = useRef<HTMLInputElement>(null);
  const [, refreshSyncBaseline] = useState(0);
  useEffect(() => {
    const refresh = () => refreshSyncBaseline(value => value + 1);
    window.addEventListener('jsbsim-remote-baseline-changed', refresh);
    return () => window.removeEventListener('jsbsim-remote-baseline-changed', refresh);
  }, []);
  const syncModel = loadedModelDirectory || remoteModelDirectory || aircraft.name;
  const packageModel = !!xmlEditBaseline?.fromPackage;
  const remoteBaseline = packageModel ? null : readRemoteBaseline(syncModel);
  const localWorkshop = !!remoteBaseline?.localWorkshop && syncModel === instanceSlots[activeInstance];
  const editBaseline = remoteBaseline || xmlEditBaseline;
  const currentProject = { aircraft, nodes, edges, subFiles, xmlFiles };
  const modifiedXmlFiles = hasLoadedModel && editBaseline ? changedModelPaths(currentProject, editBaseline, syncModel) : [];
  const environmentPending = hasLoadedModel && environmentFromProject(currentProject) && JSON.stringify(environmentFromProject(currentProject)) !== JSON.stringify(editBaseline && environmentFromProject(editBaseline))
    ? [`config/models/${syncModel}.json`] : [];
  const needsInitialUpload = hasLoadedModel && !packageModel && !remoteBaseline;
  const localCopy = xmlFiles.find(file => file.category === 'main')?.userModel;
  const instanceLabel = (id: string) => localCopy && instanceSlots[id] === syncModel
    ? aircraft.name : instanceSlots[id] || (isZh ? '未绑定模型' : 'No model assigned');
  const initialPaths = needsInitialUpload && localCopy ? [
    ...xmlFiles.map(file => file.path), editorLayoutPath(syncModel),
    ...(localCopy.serial ? [serialSensorPath(syncModel)] : []),
    ...(localCopy.pwm ? [pwmCapturePath(syncModel)] : []),
    ...(localCopy.config ? [`config/models/${syncModel}.json`] : []),
    ...(localCopy.parameters ? [`aircraft/${syncModel}/px4.params.json`] : []),
    ...localCopy.assets.map(file => `aircraft/${syncModel}/${file.name}`),
  ] : [mainXmlPath(currentProject, syncModel)];
  const pendingPaths = needsInitialUpload
    ? [...new Set([...initialPaths, ...modifiedXmlFiles])]
    : [...modifiedXmlFiles, ...environmentPending];
  const pendingRevision = pendingPaths.length ? JSON.stringify([syncModel, needsInitialUpload, compactModelBaseline(currentProject),
    editBaseline ? compactModelBaseline(editBaseline) : null,
    xmlFiles.filter(file => file.currentXml !== file.originalXml).map(file => [file.path, file.currentXml])]) : '';
  const [pendingPreparation, setPendingPreparation] = useState<{ revision: string; paths: string[]; error?: string }>({ revision: '', paths: [] });
  useEffect(() => {
    if (!pendingRevision || !editBaseline) return;
    let canceled = false;
    const timer = setTimeout(() => {
      void prepareModelXml(currentProject, editBaseline, syncModel, { generateXml, generateSubfile,
        originalMainSource: modelStorage.getItem('jsbsim-raw-xml') || '' }).then(documents => {
        if (canceled) return;
        const paths = [...documents.filter(file => file.dirty).map(file => file.path), ...environmentPending];
        if (needsInitialUpload) paths.push(...initialPaths);
        setPendingPreparation({ revision: pendingRevision, paths: [...new Set(paths)] });
      }).catch(error => {
        if (!canceled) setPendingPreparation({ revision: pendingRevision, paths: pendingPaths, error: error.message || String(error) });
      });
    }, 160);
    return () => { canceled = true; clearTimeout(timer); };
  }, [pendingRevision]);
  // A completed empty result is authoritative. While preparing a new revision,
  // candidate graph/string changes must not flash a false unsaved-model notice.
  const visiblePendingPaths = pendingPreparation.revision === pendingRevision
    ? pendingPreparation.paths : needsInitialUpload ? pendingPaths : [];
  const resolvePendingModelPaths = async (): Promise<string[]> => {
    if (!pendingRevision) return [];
    if (pendingPreparation.revision === pendingRevision && !pendingPreparation.error) return pendingPreparation.paths;
    if (!editBaseline) return pendingPaths;
    const documents = await prepareModelXml(currentProject, editBaseline, syncModel, { generateXml, generateSubfile,
      originalMainSource: modelStorage.getItem('jsbsim-raw-xml') || '' });
    if (modelSyncFingerprint(useFlowStore.getState()) !== modelSyncFingerprint(currentProject)) {
      throw new Error(uiText("核对期间模型已变化，请重新操作。", "The model changed during verification. Verify it again."));
    }
    return [...new Set([...documents.filter(file => file.dirty).map(file => file.path), ...environmentPending,
      ...(needsInitialUpload ? initialPaths : [])])];
  };
  const [xmlSourceDocuments, setXmlSourceDocuments] = useState<XmlSourceDocument[]>([]);
  const [syncError, setSyncError] = useState('');
  useEffect(() => setSyncError(''), [syncModel, hasLoadedModel, xmlEditBaseline]);
  const syncInFlight = useRef(false);
  const pendingVersion = useRef(new Map<string, { note: string; paths?: string[]; layoutOnly?: boolean }>());
  const pullContext = useRef('');
  pullContext.current = JSON.stringify([activeInstance, syncModel, workspace]);
  const [pullReview, setPullReview] = useState<(ReturnType<typeof comparePulledModel> & {
    model: string; resolve: (accepted: boolean) => void;
  }) | null>(null);
  const [syncReview, setSyncReview] = useState<{
    changes: RemoteXmlChange[]; assets: Array<{ name: string; size: number }>;
    note: string;
    resolve: (note: string | null) => void;
  } | null>(null);

  const openPlotJuggler = async () => {
    setPlotJugglerOpening(true);
    try {
      await setPlotJugglerRate(getPlotJugglerRate());
      await startPlotJuggler();
    } catch (error) {
      window.alert(`${isZh ? '无法打开 PlotJuggler' : 'Could not open PlotJuggler'}: ${String(error)}`);
    } finally {
      setPlotJugglerOpening(false);
    }
  };
  const startWindowDrag = async (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isTauri || event.button !== 0) return;
    if ((event.target as HTMLElement).closest('button, input, select, [role="menu"]')) return;
    void getCurrentWindow().startDragging();
  };
  // The import summary describes one import action, not persistent project data.
  const clearImportedSubFiles = () => {
    setImportedSubFiles([]);
  };

  useEffect(() => {
    // Remove summaries persisted by older versions. They describe a previous
    // import and must never appear as a result of launching the editor.
    modelStorage.removeItem('jsbsim-imported-subfiles');
  }, []);

  const rememberProject = (filename: string, path: string) => {
    setRecentProjects(current => {
      const next = [{ filename, path, openedAt: new Date().toISOString() }, ...current.filter(item => item.path !== path)].slice(0, 6);
      modelStorage.setItem('jsbsim-recent-projects', JSON.stringify(next));
      return next;
    });
  };

  useEffect(() => {
    const bar = toolbarRef.current!;
    const outside = (event: Event) => {
      const target = event.target instanceof Element && bar.contains(event.target) ? event.target : null;
      if (!target?.closest('.workspace-menu-trigger')) window.clearTimeout(workspaceClickTimer.current);
      if (activeMenu && !target?.closest('[data-toolbar-panel], [data-menu-trigger]')) setActiveMenu(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      window.clearTimeout(workspaceClickTimer.current);
      if (!activeMenu) return;
      event.preventDefault();
      visibleMenuTrigger(bar, activeMenu)?.focus();
      setActiveMenu(null);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [activeMenu]);
  useEffect(() => {
    setActiveMenu(null);
    return () => window.clearTimeout(workspaceClickTimer.current);
  }, [workspace]);

  const handleExportXml = async () => {
    setLoading(true);
    try {
      validatePropellerAero({ aircraft, nodes, edges });
      const batteryError = batteryValidationError(aircraft.battery);
      if (batteryError) throw new Error(batteryError);
      const xml = await generateXml({ aircraft, nodes, edges });
      setXmlContent(xml);
      setShowXml(true);
    } catch (err: any) {
      alert(uiText("导出失败: ", "Export failed: ") + err.message);
    }
    setLoading(false);
  };

  const commitModelImport = async (pending: PendingModelImport) => {
    const modelName = pending.modelName.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(modelName)) {
      alert(uiText("模型目录名只能使用字母、数字、点、下划线或连字符，并且必须以字母或数字开头。", "Start the model folder name with a letter or digit. Use only letters, digits, periods, underscores or hyphens."));
      return;
    }
    setLoading(true);
    try {
      const mainXml = pending.renameFdmConfig
        ? renameFdmConfig(pending.mainXml, modelName)
        : pending.mainXml;
      const refFiles = pending.referenceFiles;
      const allXml = [mainXml, ...refFiles.map(file => file.xml)].join('\n').toLowerCase();
      const data = await parseXml(mainXml, refFiles,
        pending.sourceDirectory ? `${pending.sourceDirectory}/${pending.mainFileName}` : pending.mainFileName);
      const mechanism=await resolveStructure(modelName,data,null,pending.sourceDirectory,mainXml)
        .catch(error=>{onLog?.('载入机械结构失败 '+String(error));return reportMissing(data,error);});
      loadProject(data);
      applyResolved(mechanism);
      const selectedFiles = refFiles.map(file => file.name);
      const parsedFiles = (data.xmlFiles || []).filter((file: any) => file.category !== 'main').map((file: any) => String(file.path || ''));
      const packageCategories = new Map<string, string>((data.packageFiles || []).map((file: any) => [String(file.path || ''), String(file.category || 'companion')]));
      const packagePaths = Array.from(packageCategories.keys()).filter(Boolean);
      const importedFiles = Array.from(new Set([...selectedFiles, ...parsedFiles, ...packagePaths].filter(Boolean))).map(name => {
        const normalized = name.replace(/\\/g, '/').toLowerCase();
        const basename = normalized.split('/').pop() || normalized;
        const selected = refFiles.find(file => file.name === name);
        return {
          name,
          referenced: parsedFiles.includes(name) || allXml.includes(normalized) || allXml.includes(basename),
          category: packageCategories.get(name) || selected?.category || 'companion',
        };
      }).sort((a, b) => Number(b.referenced) - Number(a.referenced) || a.name.localeCompare(b.name));
      setImportedSubFiles(importedFiles);

      // Store the edited source as the canonical import snapshot. This keeps
      // the model identity used by the UI, the upload directory and fdm_config
      // aligned instead of recreating the former dflyer/quadrotor_x mismatch.
      modelStorage.setItem('jsbsim-project', JSON.stringify(data));
      modelStorage.setItem('jsbsim-raw-xml', mainXml);
      modelStorage.setItem('jsbsim-reference-files', JSON.stringify(refFiles));
      modelStorage.setItem('jsbsim-import-assets', JSON.stringify(pending.assets));
      if (pending.sourceDirectory?.startsWith('/')) modelStorage.setItem('jsbsim-import-directory', pending.sourceDirectory);
      else modelStorage.removeItem('jsbsim-import-directory');
      // The directory chosen in the import dialog is the remote pathname.
      // The XML's fdm_config name can intentionally remain different.
      modelStorage.setItem('jsbsim-remote-model', modelName);
      modelStorage.removeItem(remoteBaselineKey(modelName));
      setLibrarySimulationModel(modelName);
      setInstanceCheck(null);
      onSelectInstance?.(activeInstance);
      onAssignInstanceModel?.(activeInstance, modelName);
      if (refFiles.length > 0) {
        console.log(`[Import] Associated ${refFiles.length} XML file(s): ${refFiles.map(file => file.name).join(', ')}`);
      }
      setPendingImport(null);
    } catch (err: any) {
      showXmlDiagnostic(err, uiText("XML 导入失败", "XML Import Failed"));
    } finally {
      setLoading(false);
    }
  };

  const prepareModelImport = (files: Array<{ name: string; xml: string }>, fromDirectory: boolean, sourceDirectory?: string, selectedMain?: string | null, assets: Array<{ name: string; size: number }> = []) => {
    const mainFiles = files.filter(file => xmlRoot(file.xml, file.name) === 'fdm_config');
    const folderName = sourceDirectory?.replace(/\\/g, '/').split('/').pop();
    const mainFile = selectedMain
      ? mainFiles.find(file => file.name === selectedMain)
      : mainFiles.find(file => file.name === `${folderName}.xml`) || (mainFiles.length === 1 ? mainFiles[0] : undefined);
    if (!mainFile) throw new Error(mainFiles.length > 1
      ? uiText("目录包含多个主模型，请使用「导入 XML」指定其中一个主模型文件。", "The folder contains multiple main model files. Use Import XML File to select one.")
      : uiText("所选主模型必须以 <fdm_config> 为根标签。", "The main model XML must have an <fdm_config> root element."));
    const originalModelName = fdmConfigName(mainFile.xml);
    const suggestedName = suggestedImportModelName(mainFile.name);
    setPendingImport({
      mainFileName: mainFile.name, mainXml: mainFile.xml,
      referenceFiles: files.filter(file => file !== mainFile).map(file => ({ ...file, category: importedFileCategory(file.name, file.xml) })), assets,
      fromDirectory, sourceDirectory, originalModelName, modelName: suggestedName,
      renameFdmConfig: Boolean(originalModelName && originalModelName !== suggestedName),
    });
  };

  const beginModelImport = async (directory: boolean) => {
    if (!isTauri || !/Linux/i.test(navigator.userAgent)) {
      (directory ? directoryInputRef : fileInputRef).current?.click();
      return;
    }
    setLoading(true);
    clearImportedSubFiles();
    try {
      const scanned = await selectModelImport(directory);
      if (scanned) prepareModelImport(scanned.files, true, scanned.directory, scanned.mainFile, scanned.assets);
    } catch (err: any) {
      showXmlDiagnostic(err, uiText("XML 导入失败", "XML Import Failed"));
    } finally { setLoading(false); }
  };

  const handleImportXml = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    clearImportedSubFiles();
    try {
      // Read all files
      const allFiles: { name: string; xml: string }[] = [];
      for (let i = 0; i < fileList.length; i++) {
        const f = fileList[i];
        if (!/\.xml$/i.test(f.name)) continue;
        const text = await f.text();
        // Keep the relative path when a directory is selected.  JSBSim XML
        // references are relative to the data root, so flattening filenames
        // breaks aircraft/engine/system relationships.
        allFiles.push({ name: (f as any).webkitRelativePath || f.name, xml: text });
      }

      // Browser directory selection prefixes every entry with the selected
      // folder name (for example jsbsim/systems/Foo.xml).  JSBSim references
      // are rooted at aircraft/, engine/, systems/ and scripts/, so remove
      // only the common browser-added directory prefix.
      const normalizedFiles = allFiles.map(file => ({ ...file, name: file.name.replace(/\\/g, '/').replace(/^\.\//, '') }));
      const firstSegments = normalizedFiles.map(file => file.name.split('/')[0]);
      const commonRoot = normalizedFiles.length > 0 && normalizedFiles.every(file => file.name.includes('/')) && firstSegments.every(segment => segment === firstSegments[0]) ? `${firstSegments[0]}/` : '';
      if (commonRoot) normalizedFiles.forEach(file => { file.name = file.name.slice(commonRoot.length); });

      prepareModelImport(normalizedFiles, e.target === directoryInputRef.current, commonRoot.replace(/\/$/, '') || undefined);
    } catch (err: any) {
      showXmlDiagnostic(err, uiText("XML 导入失败", "XML Import Failed"));
    }
    // Reset the input that actually fired. A <input type="file"> only raises
    // `change` when its value differs from the previous selection, so leaving
    // the directory picker populated makes re-importing the same folder a
    // silent no-op.
    e.target.value = '';
  };

  useEffect(listenProjectParameters,[]);
  const [manager,setManager]=useState(false);
  const [projectBusy,setProjectBusy]=useState(false);
  const jve = useJve(state => state.project);
  const runtime = useProjectRuntime(jve, !!localHil);
  const packageActive = packageModel && jve?.active === syncModel;
  const projectId = packageActive ? runtime.id : undefined;
  useEffect(() => { onProjectInstance?.(projectId); }, [projectId, onProjectInstance]);
  const editorId = projectId || activeInstance;
  const editorLabel = packageActive ? jve.active : instanceLabel(activeInstance);
  const quickRun = () => {
    const session = useUrdfSession.getState();
    if (session.saving || session.trial || projectBusy || runtime.busy) return;
    if ((pendingRevision && pendingPreparation.revision !== pendingRevision) || visiblePendingPaths.length || session.draft?.dirty || session.configDirty || session.bindingDraft?.issue) {
      alert(uiText('当前机型有未保存的修改，请先保存工程。', 'Save your model changes before running the project.'));
      return;
    }
    void runtime.launch('quick');
  };
  const stageProject = async ():Promise<Project|undefined> => {
      if(!hasLoadedModel){
        if(jve)return jve;
        if(workspace==='workshop'){
          const model=await workshopModel(localStorage.getItem('workshop.project')||'quad');
          return includeModel(undefined,model,instanceSlots);
        }
        return;
      }
      const model=syncModel;
      const session=useUrdfSession.getState();
      const json=session.saved?.model===aircraft.name?session.saved.json:undefined;
      const unified=!!aircraft.urdf?.file||!!json;
      const tools=unified ? await import('../urdf/project') : undefined;
      const embedded=await tools?.captureStructure(currentProject);
      if (unified && !embedded) return;
      const pending=session.joined && session.bindingDraft;
      if (pending?.issue) throw Error(pending.issue);
      const config=json && pending ? (await import('../urdf/binding')).applyBinding(session.config!,pending.binding) : session.config;
      const snapshot=pending&&!json?{...currentProject,aircraft:{...aircraft,urdf:pending.binding}}:currentProject;
      const baseline=xmlEditBaseline??currentProject;
      const prepared=await tools?.projectXml(snapshot,baseline,model,!!json);
      const latest=useFlowStore.getState();
      if (latest.aircraft!==aircraft || latest.nodes!==nodes || latest.edges!==edges ||
        latest.xmlFiles!==xmlFiles || latest.subFiles!==subFiles || session.draft!==useUrdfSession.getState().draft) {
        throw Error(uiText('保存期间模型已变化，请重新保存','The model changed during save. Save again.'));
      }
      const project = {
        format: 'jsbsim-model-project', version: unified?4:3, model, savedAt: new Date().toISOString(),
        project: { ...snapshot, xmlEditBaseline: baseline ? compactModelBaseline(baseline) : undefined, monitoring: useSignalMonitorStore.getState().project },
        files: {
          main: { name: `${model}.xml`, xml: modelStorage.getItem('jsbsim-raw-xml') || '' },
          references: JSON.parse(modelStorage.getItem('jsbsim-reference-files') || '[]'),
          ...(prepared && { ...prepared, urdf:embedded?.source, dynamicsConfig:config,
            originalReferences:JSON.parse(modelStorage.getItem('jsbsim-reference-files')||'[]') }),
          assets: JSON.parse(modelStorage.getItem('jsbsim-import-assets') || '[]'),
          assetSource: modelStorage.getItem('jsbsim-import-directory') || '',
          subFiles,
          xmlFiles,
        },
        layout: { nodes: nodes.map(node => ({ id: node.id, position: node.position })), urdf:embedded?.layout, physics:session.view },
        simulation:embedded?.settings,
        userSettings: {
          pinnedProperties: JSON.parse(modelStorage.getItem('jsbsim-pinned-properties') || '[]'),
          unitSystem: modelStorage.getItem('jsbsim-unit-system') || 'imperial',
          paletteCollapsed: modelStorage.getItem('jsbsim-palette-collapsed') === 'true',
          paletteWidth: Number(modelStorage.getItem('jsbsim-palette-width') || 250),
          hudPosition: JSON.parse(modelStorage.getItem('jsbsim-hud-position') || '{"x":0,"y":0}'),
          hudLayout: loadHudLayout(),
        },
      };
      const before=jve?.models.find(item=>item.name===model);
      const captured=await captureModel(project,baseline,before,
        !before&&session.saved?.model===model?session.saved.workshopFiles:undefined);
      if(useFlowStore.getState().nodes!==nodes||useFlowStore.getState().aircraft!==aircraft||useUrdfSession.getState().draft!==session.draft)
        throw Error(uiText('收集资源时模型已改变，请重试','Model changed while collecting files. Retry.'));
      return includeModel(jve,captured,instanceSlots,initialOverrides);
  };
  const projectAction=async(action:'save'|'as'|'manage'|'unpack'|'pack'='save',mode:'full'|'light'|'archive'='full')=>{
    const session=useUrdfSession.getState();
    if(session.saving||session.trial||runtime.busy)return;
    useUrdfSession.setState({saving:true});
    setProjectBusy(true);
    try{
      const project=await stageProject();
      if(!project){
        if(action==='manage')setManager(true);
        else if(!hasLoadedModel)alert(uiText('请先添加模型','Add a model first'));
        return;
      }
      if(action==='manage'){setProject(project);setManager(true);return;}
      const scene=mode==='light'?undefined:await captureScene();
      if(useJve.getState().project!==jve)throw Error('收集期间工程已变化，请重新保存');
      const saved = action === 'save' || action === 'as';
      const snapshot = { ...project, ...scene, models: saved ? project.models.map(savedProjectModel) : project.models };
      const path=await writePackage(snapshot,action!=='save',action==='unpack',mode);
      if(!path)return;
      rememberProject(path.split(/[\\/]/).pop()!,path);
      if(useJve.getState().project!==jve){
        alert(uiText('已保存快照，期间发生的新修改请再次保存。','Snapshot saved. Save again for newer edits.'));
        return;
      }
      setProject(saved?{...snapshot,path}:snapshot);
      if(saved){
        const entry = snapshot.models.find(m => m.name === syncModel);
        // A local save advances the open package, never the baseline of a
        // simulator model that was exported from its own editing session.
        if (entry && hasLoadedModel && packageModel) {
          const live = useFlowStore.getState();
          if (live.xmlEditBaseline !== xmlEditBaseline || live.aircraft !== aircraft || live.nodes !== nodes ||
              live.edges !== edges || live.subFiles !== subFiles || live.xmlFiles !== xmlFiles ||
              useUrdfSession.getState().draft !== session.draft) {
            alert(uiText('已保存快照，期间发生的新修改请再次保存。','Snapshot saved. Save again for newer edits.'));
            return;
          }
          const { files, project: savedGraph } = entry.canvas;
          modelStorage.setItem('jsbsim-raw-xml', files.main.xml);
          modelStorage.setItem('jsbsim-reference-files', JSON.stringify(files.references));
          useFlowStore.setState({ xmlEditBaseline: savedGraph.xmlEditBaseline, xmlFiles: savedGraph.xmlFiles });
        }
        if(entry?.canvas.version===4&&hasLoadedModel){
          const embedded=(await import('../urdf/project')).embeddedFrom(entry.canvas);
          if(session.bindingDraft&&!embedded.json)setAircraft(entry.canvas.project.aircraft);
          useUrdfSession.setState({saved:{...embedded,assembly:entry.assembly,workshopFiles:session.saved?.workshopFiles},config:embedded.config,configDirty:false,layoutDirty:false});
          session.draft?.saved(path);
          if(session.draft)return;
        }
      }
      alert(uiText('工程已写入 {0}','Project written to {0}',path));
    }catch(e){alert(uiText('工程操作失败 {0}','Project operation failed {0}',String(e)));}
    finally{setProjectBusy(false);useUrdfSession.setState({saving:false});}
  };
  const handleSave=()=>void projectAction();

  const layoutForLoad = (data: { editorLayout?: string | null; editorLayoutError?: string }, model: string) => {
    try {
      if (data.editorLayoutError) throw new Error(data.editorLayoutError);
      return typeof data.editorLayout === 'string' ? parseEditorLayout(data.editorLayout, model) : undefined;
    } catch (error) {
      onLog?.(uiText("{0} 的画布布局读取失败，使用自动排列：{1}", "{0} image layout failed to read, using automatic ranking: {1}", model, String(error)));
      return undefined;
    }
  };

  const prepareSync = async (model: string, force: boolean, includeLayout: boolean) => {
    const state = useFlowStore.getState();
    const snapshot: ModelProject = { aircraft: state.aircraft, nodes: state.nodes, edges: state.edges,
      subFiles: state.subFiles, xmlFiles: state.xmlFiles };
    const main = snapshot.xmlFiles?.find(file => file.category === 'main');
    const directory = main?.path.match(/^aircraft\/([^/]+)\//)?.[1];
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(model) || directory && directory !== model ||
        !main && snapshot.aircraft.name !== model && modelStorage.getItem('jsbsim-remote-model') !== model) {
      throw new Error(uiText("当前模型与目标目录 {0} 不匹配，请先加载对应模型。", "The current model does not match folder {0}. Load the matching model first.", model));
    }
    const copy = main?.userModel;
    // Opening a package establishes a local baseline only. Compare its XML
    // against actual simulator files during an explicit sync, even with a cache.
    const fromPackage = !!state.xmlEditBaseline?.fromPackage;
    const saved = fromPackage ? null : readRemoteBaseline(model);
    const baseline = saved || state.xmlEditBaseline || snapshot;
    const documents = await prepareModelXml(snapshot, baseline, model, { generateXml, generateSubfile,
      originalMainSource: modelStorage.getItem('jsbsim-raw-xml') || '' });
    const candidates = new Map(documents.filter(file => force || fromPackage || file.dirty || !saved && (copy || ['main', 'hardware'].includes(file.category || '')))
      .map(file => [file.path, file]));
    let assets: Array<{ name: string; size: number }> = [];
    let assetSource = '';
    if (!saved) {
      const references: ImportFile[] = copy ? [] : JSON.parse(modelStorage.getItem('jsbsim-reference-files') || '[]');
      if (!Array.isArray(references)) throw new Error(uiText("关联文件清单格式无效", "Invalid linked file list."));
      for (const reference of references) {
        const name = String(reference.name || '').replace(/\\/g, '/');
        if (!name.split('/').every(part => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(part) && part !== '..') ||
            !/\.xml$/i.test(name) || !reference.xml?.trim()) throw new Error(uiText("关联 XML 无效：{0}", "Invalid linked XML: {0}", name));
        const path = name.startsWith(`aircraft/${model}/`) || name.startsWith('systems/') || name.startsWith('engine/')
          ? name : `aircraft/${model}/${name}`;
        const prepared = documents.find(file => file.path === path) || documents.find(file => file.path === name);
        candidates.set(path, { path, content: prepared?.content || reference.xml, dirty: true, category: prepared?.category });
      }
      assets = copy?.assets ?? JSON.parse(modelStorage.getItem('jsbsim-import-assets') || '[]');
      assetSource = copy ? 'user-model://' + copy.key : modelStorage.getItem('jsbsim-import-directory') || '';
      if (!Array.isArray(assets) || assets.some(file => !file.name ||
          !file.name.split('/').every(part => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(part) && part !== '..') ||
          !Number.isSafeInteger(file.size) || file.size < 0) || assets.length && !copy && !assetSource.startsWith('/')) {
        throw new Error(uiText("模型资源清单或源目录无效，请重新导入", "The asset list or source folder is invalid. Import the model again."));
      }
      if (assets.length) await checkModelAssets(assetSource, assets.map(file => file.name));
    }
    if (copy) {
      for (const path of candidates.keys()) {
        if (!path.startsWith(`aircraft/${model}/`) && path !== serialSensorPath(model) && path !== pwmCapturePath(model)) {
          throw new Error(uiText("用户模型不能写入共享文件：{0}", "User models cannot write shared files: {0}", path));
        }
      }
    }
    // Resolve every local source and read every remote candidate before showing
    // approval. A failed read is never treated as a missing or unchanged file.
    const missing = copy && !saved ? await missingUserModelFiles(model, [
      ...candidates.keys(), `aircraft/${model}/px4.params.json`, `config/models/${model}.json`, editorLayoutPath(model),
    ]) : new Set<string>();
    const readCandidate = (path: string) => missing.has(path) ? Promise.resolve(null) : loadRemoteXmlForReview(path);
    const changes = await compareModelXml([...candidates.values()], readCandidate);
    const environment = environmentFromProject(snapshot);
    if (environment?.windProfile) {
      const error = windProfileError(environment.windProfile);
      if (error) throw new Error(error);
    }
    if (copy?.parameters && !saved) {
      const path = `aircraft/${model}/px4.params.json`;
      const remote = await readCandidate(path);
      if (remote !== copy.parameters) changes.push({ path, remote, content: copy.parameters, dirty: true, category: 'parameters' });
    }
    const initialConfig = !saved && copy?.config;
    const environmentChanged = environment && (force || fromPackage || JSON.stringify(environment) !== JSON.stringify(environmentFromProject(baseline)));
    if (initialConfig || environmentChanged) {
      const path = `config/models/${model}.json`, remote = missing.has(path) ? null : await readEnvironmentConfig(path);
      const previous = JSON.parse(initialConfig || remote || '{"version":1}');
      const content = initialConfig && !environmentChanged ? initialConfig
        : JSON.stringify({ ...previous, environment: { ...previous.environment, ...environment } }, null, 2);
      if (content !== remote) changes.push({ path, content, remote, dirty: true, category: 'environment' });
    }
    const layoutPath = editorLayoutPath(model);
    const layout = includeLayout || copy && !saved ? serializeEditorLayout(snapshot, model) : undefined;
    if (layout !== undefined) {
      parseEditorLayout(layout, model);
      const remote = missing.has(layoutPath) ? null : await readSimulatorEditorLayout(model);
      if (layout !== remote) changes.push({ path: layoutPath, content: layout, remote, dirty: true, category: 'layout' });
    }
    const destinations = new Map<string, string>();
    for (const { path } of changes) {
      const folded = path.toLowerCase();
      const previous = destinations.get(folded);
      if (previous && previous !== path) {
        throw new Error(uiText("本次有两个仅大小写不同的写入路径：{0}、{1}。仿真机可能将它们识别为同一文件。", "Two paths differ only by case: {0} and {1}. The simulator may treat them as the same file.", previous, path));
      }
      destinations.set(folded, path);
    }
    return { model, snapshot, documents, changes, assets, assetSource, layout, missing };
  };

  const runModelSync = async (model: string, force = false, includeLayout = false): Promise<boolean> => {
    if (isSlotModel(model) && readRemoteBaseline(model)?.localWorkshop) {
      throw new Error(uiText('这是本地装配副本。请在本地配置启用电脑端模型仿真，重启后在车间重新生成到同一实例。',
        'Local workshop copy. Enable local simulation, restart and generate the model for this instance again.'));
    }
    if (syncInFlight.current) throw new Error(uiText("模型 XML 对比或保存正在进行，请先完成当前操作。", "Model XML comparison or save is in progress. Please complete the current operation."));
    syncInFlight.current = true;
    setSyncError('');
    setLoading(true);
    try {
      const plan = await prepareSync(model, force, includeLayout);
      // Import packages can contain aircraft-relative companion paths. The
      // reviewed changes already use their final destinations on the SD card.
      const ownedPaths = plan.documents.map(file => file.path).filter(path => /^(aircraft|engine|systems|config)\//.test(path));
      const versionPaths = [...new Set([...ownedPaths, ...plan.changes.map(file => file.path)])];
      const previousCommit = pendingVersion.current.get(model);
      const layoutChange = plan.changes.find(file => file.category === 'layout');
      const layoutOnly = layoutChange && plan.changes.length === 1 && !plan.assets.length;
      let revision: ModelRevision | undefined;
      if (plan.changes.length || plan.assets.length) {
        setLoading(false);
        const note = await new Promise<string | null>(resolve => setSyncReview({
          changes: plan.changes, assets: plan.assets, note: previousCommit?.note ?? '', resolve,
        }));
        setSyncReview(null);
        if (note === null) throw Object.assign(new Error(uiText("已取消保存，本地修改尚未同步到仿真机。", "Save canceled. Local changes are still waiting to sync.")), { name: 'ModelSyncCancelledError' });
        setLoading(true);
        if (!isRemoteUploadEnabled()) throw Object.assign(new Error(uiText("请在本地配置中开启“允许写入仿真机模型”。", "Enable simulator model writes in Local Settings.")), { name: 'ModelSyncRequiredError' });
        const current = useFlowStore.getState();
        if (modelSyncFingerprint(current) !== modelSyncFingerprint(plan.snapshot) ||
            plan.layout !== undefined && serializeEditorLayout(current, model) !== plan.layout) {
          throw new Error(uiText("对比期间模型已变化，请重新对比后保存。", "The model changed during comparison. Compare it again before saving."));
        }
        if (layoutOnly) {
          const paths = [...new Set([...(previousCommit?.paths ?? []), ...versionPaths])];
          pendingVersion.current.set(model, { note: note.trim(), paths, layoutOnly: true });
          revision = await saveSimulatorEditorLayout(model, paths, layoutChange.content, layoutChange.remote, note);
          pendingVersion.current.delete(model);
        } else if (plan.changes.length) {
          pendingVersion.current.set(model, { note: note.trim(), paths: previousCommit?.paths });
          await captureModelVersion(model, versionPaths, '', 'before');
          // Layout is checked at the end of a mixed batch, immediately before writing it.
          const stillMissing = plan.missing.size ? await missingUserModelFiles(model, [...plan.missing]) : new Set<string>();
          for (const file of plan.changes) {
            if (file !== layoutChange && !stillMissing.has(file.path) && await loadRemoteXmlForReview(file.path) !== file.remote) {
              throw new Error(uiText("{0} 在对比后已变化，请重新对比。", "{0} changed after comparison. Compare it again.", file.path));
            }
          }
        }
      }
      const verified = new Map<string, string>();
      let uploaded = Boolean(layoutOnly);
      const upload = async (file: RemoteXmlChange) => {
        const result = file.path.endsWith('.json')
          ? { uploaded: (await ftpUploadSimConfig(file.path, file.content, true)).saved }
          : await ftpUploadFile(file.path, file.content, { batchConfirmed: true });
        let readback = file.content;
        // The layout transport already verifies the exact final bytes.
        if (file !== layoutChange) {
          const remote = file.path.endsWith('.json') ? await ftpDownloadSimConfig(file.path) : await ftpDownloadXml(file.path);
          if (file.path.endsWith('.json') ? remote.content !== file.content : comparableXml(remote.content) !== comparableXml(file.content)) throw new Error(uiText("{0} 回读不一致，仍保留待保存状态。", "Readback verification failed for {0}. Its changes are still pending.", file.path));
          readback = remote.content;
        }
        verified.set(file.path, readback);
        uploaded ||= result.uploaded;
      };
      const mainPath = mainXmlPath(plan.snapshot, model);
      const mainChange = plan.changes.find(file => file.path === mainPath);
      for (const file of plan.changes) {
        if (file !== layoutChange && file !== mainChange) await upload(file);
      }
      if (plan.assets.length) {
        const result = await ftpUploadModelAssets(plan.assetSource, model, plan.assets.map(file => file.name));
        const expected = plan.assets.map(file => `/mnt/sdcard/jsbsim/aircraft/${model}/${file.name}`);
        if (JSON.stringify(result.files) !== JSON.stringify(expected)) throw new Error(uiText("模型资源上传结果与源目录不一致", "The uploaded assets do not match the source folder."));
        uploaded = true;
      }
      if (mainChange) await upload(mainChange);
      if (layoutChange && !layoutOnly) {
        if (await readSimulatorEditorLayout(model) !== layoutChange.remote) {
          throw new Error(uiText("{0} 在保存期间已变化，请重新对比。", "{0} changed while saving. Compare it again.", layoutChange.path));
        }
        await upload(layoutChange);
      }
      const pendingCommit = pendingVersion.current.get(model);
      if (pendingCommit && plan.changes.length) {
        pendingCommit.paths = [...new Set([...(pendingCommit.paths ?? []), ...versionPaths])];
      }
      const directories = new Map<string, string[]>();
      for (const path of [...verified.keys(), ...plan.assets.map(file => `aircraft/${model}/${file.name}`)]) {
        const split = path.lastIndexOf('/'), parent = path.slice(0, split), name = path.slice(split + 1);
        if (!directories.has(parent)) {
          const listing = await listRemoteXmlParent(parent);
          if (!listing.exists) throw new Error(uiText("仿真机目录不存在：{0}", "Simulator folder not found: {0}", parent));
          directories.set(parent, listing.files);
        }
        if (!directories.get(parent)!.includes(name)) throw new Error(uiText("回读成功但目录中找不到 {0}，请检查 SD 文件系统。", "Readback succeeded, but {0} is missing from the folder. Check the SD card file system.", path));
      }
      if (pendingCommit?.paths && (!pendingCommit.layoutOnly || includeLayout)) {
        try {
          revision = await captureModelVersion(model, pendingCommit.paths, pendingCommit.note, 'saved', Object.fromEntries(verified));
          pendingVersion.current.delete(model);
        } catch (error) {
          throw new Error(uiText("模型文件已回读，版本提交失败。再次保存可重试，也可在“模型版本历史”中提交当前模型。\n{0}", "The model files passed readback, but the version could not be committed. Save again or commit the current model from Model Version History.\n{0}", String(error)));
        }
      }
      // Only a fully verified batch advances the baseline. Edits made while
      // uploading remain in live nodes and are compared with this snapshot.
      const prepared = new Map(plan.documents.map(file => [file.path, file.content]));
      for (const file of plan.changes) prepared.set(file.path, file.content);
      if (uploaded) await updateUserModel(plan.snapshot, model, prepared);
      const cleanFiles = (plan.snapshot.xmlFiles || []).map(file => {
        const content = prepared.get(file.path);
        if (content === undefined) return file;
        const clean = { ...file, originalXml: content, currentXml: content, dirty: false };
        if (file.userModel) clean.userModel = {
          ...file.userModel,
          serial: prepared.get(serialSensorPath(model)) ?? file.userModel.serial,
          pwm: prepared.get(pwmCapturePath(model)) ?? file.userModel.pwm,
          config: prepared.get(`config/models/${model}.json`) ?? file.userModel.config,
        };
        return clean;
      });
      for (const document of plan.documents) {
        if (document.category === 'hardware' || cleanFiles.some(file => file.path === document.path)) continue;
        const category = document.category === 'main' ? 'main' : document.path.startsWith('engine/') ? 'engine' : 'system';
        cleanFiles.push({ id: `${category}:${document.path}`, path: document.path, category,
          originalXml: document.content, currentXml: document.content, dirty: false });
      }
      const baseline = { ...plan.snapshot, xmlFiles: cleanFiles };
      const live = useFlowStore.getState();
      const liveFiles = live.xmlFiles.map(file => {
        const clean = cleanFiles.find(item => item.path === file.path);
        if (!clean) return file;
        const atStart = plan.snapshot.xmlFiles?.find(item => item.path === file.path);
        return { ...clean, currentXml: file.currentXml !== atStart?.currentXml ? file.currentXml : clean.currentXml };
      });
      for (const file of cleanFiles) if (!liveFiles.some(item => item.path === file.path)) liveFiles.push(file);
      if (!live.xmlEditBaseline?.fromPackage) {
        useFlowStore.setState({ xmlEditBaseline: baseline, xmlFiles: liveFiles });
        const main = cleanFiles.find(file => file.category === 'main');
        if (main) modelStorage.setItem('jsbsim-raw-xml', main.currentXml);
      }
      modelStorage.setItem('jsbsim-remote-model', model);
      onAssignInstanceModel?.(activeInstance, model);
      setRemoteBaseline(model, projectFingerprint(baseline));
      const verifiedCount = verified.size + plan.assets.length + Number(Boolean(layoutOnly));
      const detail = uploaded
        ? uiText('已写入并回读确认 {0} 个文件。', 'Wrote and verified {0} files.', verifiedCount)
        : uiText('已核对的文件与仿真机一致。', 'Checked files match those on the simulator.');
      onLog?.({
        tone: 'success',
        title: uploaded ? uiText('文件保存成功', 'Files saved') : uiText('文件核对通过', 'File check passed'),
        context: model,
        detail: detail + (revision?.number ? uiText(' 已提交 v{0}。', ' Committed v{0}.', revision.number) : ''),
      });
      return uploaded;
    } catch (error: any) {
      setSyncError(error?.name === 'ModelSyncCancelledError' ? '' : error?.message || String(error));
      throw error;
    } finally {
      setLoading(false);
      syncInFlight.current = false;
    }
  };

  const handleSaveToSimulator = async () => {
    try { await runModelSync(syncModel, false, true); }
    catch (error: any) { if (error.name !== 'ModelSyncCancelledError') alert(uiText("保存到仿真机失败：{0}", "Save to Simulator Failed: {0}", error.message || error)); }
  };

  const rememberModelCheck = (model: string, checked: CheckedEditorModel | null) => {
    const project = useFlowStore.getState();
    appliedCheck.current = checked ? { model, fingerprint: checked.fingerprint, baseline: project.xmlEditBaseline,
      layout: serializeEditorLayout(project, model) } : null;
  };

  const readEditorModel = async (model: string, checked: CheckedEditorModel | null, onSource?: (path: string, source: string) => void) => {
    if (!checked) return withEnvironment(await withPwmCaptures(await withSerialSensors(await loadAircraft(model), model, onSource), model, onSource), model);
    if (checked.serial !== null) onSource?.(serialSensorPath(model), checked.serial);
    if (checked.pwm !== null) onSource?.(pwmCapturePath(model), checked.pwm);
    return applyEnvironment(applyPwmCaptures(applySerialSensors(checked.data, model, checked.serial), checked.pwm), checked.environment);
  };

  const handlePullModel = async (model: string, ready?: CheckedEditorModel, beforeApply?: () => Promise<void>) => {
    if (syncInFlight.current) throw new Error(uiText("模型对比或保存正在进行，请先完成当前操作。", "The model comparison or preservation is in progress and please complete the current operation."));
    syncInFlight.current = true;
    setLoading(true);
    setSyncError('');
    try {
      const state = useFlowStore.getState();
      const snapshot: ModelProject = { aircraft: state.aircraft, nodes: state.nodes, edges: state.edges,
        subFiles: state.subFiles, xmlFiles: state.xmlFiles };
      const fingerprint = modelSyncFingerprint(snapshot), context = pullContext.current;
      const currentLayout = snapshot.nodes.length ? serializeEditorLayout(snapshot, syncModel) : null;
      const checkCurrent = () => {
        const current = useFlowStore.getState();
        if (pullContext.current !== context || modelSyncFingerprint(current) !== fingerprint ||
            (current.nodes.length ? serializeEditorLayout(current, syncModel) : null) !== currentLayout) {
          throw new Error(uiText("拉取或对比期间上位机模型已变化，请重新拉取并对比。", "The desktop model changed during the pull or comparison. Pull and compare it again."));
        }
      };
      // Prepare actual local edits, including graph-only changes, before any
      // replacement. Never load the incoming graph merely to preview it.
      const local = snapshot.nodes.length || snapshot.xmlFiles?.length
        ? await prepareModelXml(snapshot, editBaselineFor(syncModel, state.xmlEditBaseline) || snapshot, syncModel,
          { generateXml, generateSubfile, originalMainSource: modelStorage.getItem('jsbsim-raw-xml') || '' }) : [];
      const hardware = new Map<string, string>();
      const onSource = (path: string, content: string) => { hardware.set(path, content); };
      const checked = ready ?? (isTauri ? await openCheckedEditorModel(model) : null);
      if (checked?.status === 'offline') throw new Error(uiText('仿真机模型未校验，无法进行在线对比。', 'The simulator model is unverified. Reconnect before comparing changes.'));
      const data = await readEditorModel(model, checked, onSource);
      const mechanism=await resolveStructure(model,data,checked).catch(e=>{onLog?.(String(e));return reportMissing(data,e,checked?.environment);});
      const layout = layoutForLoad(data, model);
      if (!Array.isArray(data.nodes) || !Array.isArray(data.edges) || !data.sourceXml ||
          !data.xmlFiles?.some((file: any) => file.category === 'main')) {
        throw new Error(uiText("仿真机返回的模型不完整，无法覆盖上位机模型。", "The simulator returned an incomplete model. The current desktop model was retained."));
      }
      const incoming = await prepareModelXml(data, data, model, { generateXml, generateSubfile });
      if (currentLayout !== null && !data.editorLayoutError) {
        local.push({ path: editorLayoutPath(syncModel), content: currentLayout, category: 'layout', dirty: false });
      }
      if (typeof data.editorLayout === 'string') {
        incoming.push({ path: editorLayoutPath(model), content: data.editorLayout, category: 'layout', dirty: false });
      }
      for (const [path, content] of hardware) {
        const file = incoming.find(file => file.path === path);
        if (file) file.content = content;
        else incoming.push({ path, content, category: 'hardware', dirty: false });
      }
      // Only the environment group is represented by the editor; other runtime
      // settings in the simulator's JSON are not part of this replacement.
      for (const [project, documents, directory] of [[snapshot, local, syncModel], [data, incoming, model]] as const) {
        const environment = environmentFromProject(project);
        if (environment) documents.push({ path: `config/models/${directory}.json`, category: 'environment',
          content: JSON.stringify({ environment }, null, 2), dirty: false });
      }
      checkCurrent();
      const comparison = comparePulledModel(local, incoming);
      setPullInitialModel(null);
      setLoading(false);
      const accepted = await new Promise<boolean>(resolve => setPullReview({ ...comparison, model, resolve }));
      setPullReview(null);
      if (!accepted) return false;
      checkCurrent();
      await beforeApply?.();
      setLoading(true);
      // Roll back both the editor and its caches if persistence fails. The
      // baseline advances only after the user accepts this downloaded snapshot.
      const previous = useFlowStore.getState(), monitoring = useSignalMonitorStore.getState().project;
      const keys = ['jsbsim-project', 'jsbsim-raw-xml', 'jsbsim-reference-files', 'jsbsim-remote-model',
        'jsbsim-import-assets', 'jsbsim-import-directory', 'jsbsim-cache-version', remoteBaselineKey(model)];
      const cache = keys.map(key => [key, modelStorage.getItem(key)] as const);
      try {
        loadProject({ ...data, editorLayout: layout });
        applyResolved(mechanism);
        const saved = projectFingerprint(useFlowStore.getState());
        modelStorage.setItem('jsbsim-project', saved);
        modelStorage.setItem('jsbsim-raw-xml', data.sourceXml);
        modelStorage.setItem('jsbsim-reference-files', JSON.stringify(data.referenceFiles || []));
        modelStorage.setItem('jsbsim-remote-model', model);
        modelStorage.setItem('jsbsim-cache-version', '2');
        modelStorage.removeItem('jsbsim-import-assets');
        modelStorage.removeItem('jsbsim-import-directory');
        setRemoteBaseline(model, saved, checked?.status === 'workshop');
      } catch (error) {
        useFlowStore.setState(previous);
        useSignalMonitorStore.getState().load(monitoring);
        for (const [key, value] of cache) {
          try { if (value === null) modelStorage.removeItem(key); else modelStorage.setItem(key, value); } catch { /* best effort after a storage failure */ }
        }
        throw error;
      }
      clearImportedSubFiles();
      setLibrarySimulationModel(model);
      onAssignInstanceModel?.(activeInstance, model);
      onModelContextChange?.();
      rememberModelCheck(model, checked);
      setInstanceCheck(checked ? { model, status: checked.status, revision: checked.revision } : null);
      onLog?.(uiText("已确认使用仿真机模型覆盖上位机：{0}", "It has been confirmed that a simulation model is used to overwhelm the upper jet: {0}", model));
      return true;
    } catch (error: any) {
      setSyncError(uiText("拉取模型失败：{0}", "Pulling the model failed: {0}", error.message || error));
      throw error;
    } finally {
      setLoading(false);
      syncInFlight.current = false;
    }
  };

  const handleDiscardLocalChanges = (): string | null => {
    if (loading || syncInFlight.current || !editBaseline) return uiText("当前无法恢复模型，请先完成正在进行的操作。", "Complete the current operation before restoring the model.");
    try {
      const state = useFlowStore.getState();
      const restored = restoreModelBaseline(state, editBaseline);
      // Persist before replacing the canvas so a storage failure leaves the
      // editable model intact. Keep monitor settings with the cached project.
      modelStorage.setItem('jsbsim-project', JSON.stringify({ ...restored,
        xmlEditBaseline: cachedEditBaseline(restored, editBaseline), monitoring: useSignalMonitorStore.getState().project }));
      const main = restored.xmlFiles?.find(file => file.category === 'main');
      if (main) modelStorage.setItem('jsbsim-raw-xml', main.originalXml);
      state.restoreModelContent(restored);
      setSyncError('');
      onLog?.(uiText("已取消本地模型更改：{0}", "Local model changes cancelled: {0}", syncModel));
      return null;
    } catch (error: any) {
      setSyncError(error.message || String(error));
      return error.message || String(error);
    }
  };

  const openXmlSource = async () => {
    setLoading(true);
    try {
      const state = useFlowStore.getState();
      const baseline = editBaselineFor(syncModel, state.xmlEditBaseline) || state;
      setXmlSourceDocuments(await prepareModelXml(state, baseline, syncModel, { generateXml, generateSubfile,
        originalMainSource: modelStorage.getItem('jsbsim-raw-xml') || '' }));
      setShowXmlSourceBrowser(true);
      setSyncError('');
    } catch (error: any) { setSyncError(error.message || String(error)); }
    finally { setLoading(false); }
  };

  // Unload the model currently held by the editor and return to a blank
  // project. The simulator binding (jsbsim-remote-model) is deliberately kept
  // so the same model can be re-downloaded afterwards.
  const handleCloseModel = async () => {
    const current = useFlowStore.getState();
    let changes: string[];
    try { changes = await resolvePendingModelPaths(); }
    catch (error: any) { setSyncError(error.message || String(error)); return; }
    if (changes.length && !confirm(
      uiText("当前模型存在未保存的修改：\n\n{0}\n\n关闭后会丢失这些修改。确认关闭吗？", "Close the model and discard these unsaved changes?\n\n{0}", changes.map(file => `  • ${file}`).join('\n'))
    )) return;
    const closedName = current.aircraft?.name || '';
    clearAll();
    // clearAll() only drops the canvas; the aircraft identity has to be reset
    // separately or the next save would still target the closed model.
    setAircraft({ name: 'New Aircraft', version: '2.0', release: 'PRODUCTION' });
    clearImportedSubFiles();
    modelStorage.removeItem('jsbsim-project');
    modelStorage.removeItem('jsbsim-raw-xml');
    modelStorage.removeItem('jsbsim-reference-files');
    modelStorage.removeItem('jsbsim-import-assets');
    modelStorage.removeItem('jsbsim-import-directory');
    Object.keys(localStorage)
      .filter(key => key.startsWith('jsbsim-remote-baseline:'))
      .forEach(key => modelStorage.removeItem(key));
    onLog?.(uiText("已关闭模型: {0}", "Closed model: {0}", closedName || uiText("未命名", "Unnamed")));
  };

  const activateCanvas=async(data:any,runtime?:Record<string,unknown>,assembly?:string)=>{
      const content = data.project || data;
      const embedded=data.version===4 ? {...(await import('../urdf/project')).embeddedFrom(data),assembly} :
        runtime?(await import('../urdf/binding')).fromRuntime(data.model,content.aircraft,runtime,assembly):undefined;
      loadProject({ ...content, preserveLayout: true });
      restoreStructure(embedded);
      if (workspace!=='editor') onSelectWorkspace?.('editor', true);
      clearImportedSubFiles();
      const original=content.xmlFiles?.find((f:any)=>f.category==='main')?.originalXml;
      modelStorage.setItem('jsbsim-raw-xml', original || data.files?.originalMain || data.files?.main?.xml || '');
      modelStorage.setItem('jsbsim-reference-files', JSON.stringify(data.files?.originalReferences??data.files?.references??[]));
      modelStorage.setItem('jsbsim-import-assets', JSON.stringify(data.files?.assets || []));
      if (data.files?.assetSource) modelStorage.setItem('jsbsim-import-directory', data.files.assetSource);
      else modelStorage.removeItem('jsbsim-import-directory');
      if (data.model) modelStorage.setItem('jsbsim-remote-model', data.model);
      setLibrarySimulationModel(data.model || '');
      setInstanceCheck(null);
      appliedCheck.current = null;
      if (data.userSettings) {
        modelStorage.setItem('jsbsim-pinned-properties', JSON.stringify(data.userSettings.pinnedProperties || []));
        modelStorage.setItem('jsbsim-unit-system', data.userSettings.unitSystem || 'imperial');
        modelStorage.setItem('jsbsim-palette-collapsed', String(!!data.userSettings.paletteCollapsed));
        modelStorage.setItem('jsbsim-palette-width', String(data.userSettings.paletteWidth || 250));
        modelStorage.setItem('jsbsim-hud-position', JSON.stringify(data.userSettings.hudPosition || { x: 0, y: 0 }));
        window.dispatchEvent(new CustomEvent('jsbsim-project-settings-loaded', { detail: data.userSettings }));
      }
  };
  const activateModel=async(project:Project,name:string)=>{
    const model=project.models.find(item=>item.name===name);
    if(!model)throw Error('未找到工程模型 '+name);
    await activateCanvas(model.canvas,model.runtime,model.assembly);
    setProject({...project,active:name});
    setManager(false);
  };
  const handleLoad = async (requestedFilename?: string, requested=false) => {
    const session=useUrdfSession.getState();
    if (session.saving || session.trial || runtime.busy) return;
    useUrdfSession.setState({saving:true});
    try {
      const picked = requested || /\.jve(proj)?$/.test(requestedFilename??'')
        ? await invoke<any>('jve_requested',{recent:requestedFilename??null})
        : requestedFilename ? await loadProjectApi(requestedFilename) : await pickProject();
      if (!picked || (requested && picked.format !== 'jve-project')) return;
      const project=picked.format==='jve-project'?await readPackage(picked.entries,picked._projectPath):undefined;
      const entry = project?.models.find(m => m.name === project.active);
      const data = entry?.canvas ?? picked;
      if(data.format!=='jsbsim-model-project'||![3,4].includes(data.version))throw Error('不支持的工程格式');
      if((jve||hasLoadedModel||session.draft?.dirty)&&!confirm(uiText('打开工程将替换当前工作区，请确认已保存所需修改。','Replace the current workspace? Save your changes first.')))return;
      await activateCanvas(data, entry?.runtime, entry?.assembly);
      if (!project && data.model) {
        onSelectInstance?.(activeInstance);
        onAssignInstanceModel?.(activeInstance, data.model);
      }
      setStartupSynchronized(true);
      setProject(project,true);
      setManager(false);
      if(project?.path)rememberProject(project.path.split(/[\\/]/).pop()!,project.path);
      else if(requestedFilename)rememberProject(requestedFilename,picked._projectPath||requestedFilename);
    } catch (err: any) {
      alert(uiText("加载失败: ", "Loading failed: ") + (err.message||String(err)));
    } finally {useUrdfSession.setState({saving:false});}
  };

  const openRequested=useRef(handleLoad);
  openRequested.current=handleLoad;
  useEffect(()=>{
    if(!isTauri)return;
    let stopped=false;
    const open=()=>{if(!stopped)void openRequested.current(undefined,true)};
    const listener=listen('jve-open-requested',open);
    void listener.then(open).catch(()=>{});
    return ()=>{stopped=true;void listener.then(stop=>stop()).catch(()=>{})};
  },[]);
  useEffect(()=>{
    useUrdfSession.setState({commands:{save:handleSave,open:()=>void handleLoad()}});
    const shortcut=(event:KeyboardEvent)=>{
      if(!(event.ctrlKey||event.metaKey)||event.defaultPrevented||event.altKey||useUrdfSession.getState().editor)return;
      const key=event.key.toLowerCase();
      if(key==='s'){event.preventDefault();void projectAction(event.shiftKey?'as':'save')}
      if(key==='o'){event.preventDefault();void handleLoad()}
    };
    window.addEventListener('keydown',shortcut);
    return ()=>window.removeEventListener('keydown',shortcut);
  });

  const handleCopyXml = () => {
    navigator.clipboard.writeText(xmlContent);
  };

  const handleOpenRemoteModel = async (model: string, bindInstance = activeInstance, beforeApply?: () => void | Promise<void>,
                                       ready?: CheckedEditorModel | null) => {
    // The aircraft XML consists mostly of file references. Fetch the whole
    // reference tree before replacing the current canvas.
    const checked = ready === undefined && isTauri ? await openCheckedEditorModel(model) : ready ?? null;
    const data = await readEditorModel(model, checked);
    const mechanism=await resolveStructure(model,data,checked).catch(e=>{
      if(checked?.workshopFiles)throw e;
      onLog?.('机械结构未载入 '+String(e));return reportMissing(data,e,checked?.environment);
    });
    await beforeApply?.();
    const previous = useFlowStore.getState();
    const monitoring = useSignalMonitorStore.getState().project;
    const cache = ['jsbsim-remote-model', 'jsbsim-project', 'jsbsim-raw-xml', 'jsbsim-reference-files',
      'jsbsim-import-assets', 'jsbsim-import-directory'].map(key => [key, modelStorage.getItem(key)] as const);
    try {
      // The directory is the model identity even if the fdm_config name differs.
      modelStorage.setItem('jsbsim-remote-model', model);
      loadProject({ ...data, editorLayout: layoutForLoad(data, model) });
      applyResolved(mechanism);
      const snapshot = projectFingerprint(useFlowStore.getState());
      modelStorage.removeItem('jsbsim-import-assets');
      modelStorage.removeItem('jsbsim-import-directory');
      modelStorage.setItem('jsbsim-project', snapshot);
      modelStorage.setItem('jsbsim-raw-xml', data.sourceXml || '');
      modelStorage.setItem('jsbsim-reference-files', JSON.stringify(data.referenceFiles || []));
      setRemoteBaseline(model, snapshot, checked?.status === 'workshop');
    } catch (error) {
      useFlowStore.setState(previous);
      useSignalMonitorStore.getState().load(monitoring);
      for (const [key, value] of cache) {
        try { if (value === null) modelStorage.removeItem(key); else modelStorage.setItem(key, value); }
        catch { /* Best effort if storage is unavailable. */ }
      }
      throw error;
    }
    setLibrarySimulationModel(model);
    clearImportedSubFiles();
    onAssignInstanceModel?.(bindInstance, model);
    rememberModelCheck(model, checked);
    setInstanceCheck(checked ? { model, status: checked.status, revision: checked.revision } : null);
    if (!checked) onLog?.(uiText("已从 NuttX 加载模型: {0}", "Loaded model from NuttX: {0}", model));
  };

  const handleSelectInstance = async (id: string, binding?: string, verify?: () => Promise<void>, workshopFiles?: Record<string, string>) => {
    if (loading || syncInFlight.current || instanceSwitchInFlight.current || !onSelectInstance ||
        (binding === undefined && !Object.prototype.hasOwnProperty.call(instanceSlots, id))) return false;
    const model = binding ?? instanceSlots[id] ?? '';
    const currentModel = loadedModelDirectory || modelStorage.getItem('jsbsim-remote-model');
    // A startup switch to the simulator also refreshes the model files for that slot.
    const replacesCanvas = packageModel || !!workshopFiles || !!verify || !model || model !== currentModel || !hasLoadedModel;
    instanceSwitchInFlight.current = true;
    setSwitchingInstance(id);
    setLoading(true);
    try {
      const startProject = useFlowStore.getState();
      const source = modelSyncFingerprint(startProject);
      const startLayout = currentModel ? serializeEditorLayout(startProject, currentModel) : '';
      const checkTarget = async () => {
        await verify?.();
        const current = useFlowStore.getState();
        if (latestInstanceSlots.current[id] !== instanceSlots[id] || modelSyncFingerprint(current) !== source ||
            (currentModel && serializeEditorLayout(current, currentModel) !== startLayout)) {
          throw new Error(uiText("加载期间实例绑定或当前画布已更改，请重新切换。", "The instance binding or current canvas changed during loading. Try switching again."));
        }
      };
      const pendingLocalChanges = async () => {
        const changes = [...await resolvePendingModelPaths()];
        const mechanism=useUrdfSession.getState();
        if(mechanism.draft?.dirty||mechanism.configDirty)changes.push('MuJoCo / URDF');
        const baseline = appliedCheck.current;
        if (baseline?.model === currentModel && baseline.baseline === startProject.xmlEditBaseline && baseline.layout !== startLayout) {
          changes.push(editorLayoutPath(currentModel));
        }
        return changes;
      };
      const confirmChanges = (changes: string[]) => !changes.length || confirm(uiText("当前模型有未保存的修改：\n{0}\n切换实例会丢弃这些修改。继续吗？", "Switch instance and discard these unsaved changes?\n\n{0}", changes.join('\n')));
      let checked: CheckedEditorModel | null = null;
      if (workshopFiles) {
        // Ask before publishing, even when regenerating the same model.
        if (!confirmChanges(await pendingLocalChanges())) return false;
        await checkTarget();
        checked = await openWorkshopSlot(model, workshopFiles);
        if (!checked || checked.data?.model !== model) throw Error('装配模型未成功加载，请重试。');
      } else if (model && isTauri) {
        if (binding === undefined && isSlotModel(model) && readRemoteBaseline(model)?.localWorkshop) {
          checked = await openWorkshopSlot(model);
        }
        checked ??= await openCheckedEditorModel(model);
      }
      const applied = appliedCheck.current;
      const sameCheckedSource = !!checked && applied?.model === model && applied.fingerprint === checked.fingerprint &&
        applied.baseline === startProject.xmlEditBaseline;
      const sameModelRefresh = !!checked && checked.status !== 'offline' && currentModel === model && hasLoadedModel && !sameCheckedSource;
      if (!workshopFiles && checked && sameModelRefresh && (await pendingLocalChanges()).length) {
        if (!await handlePullModel(model, checked, checkTarget)) return false;
      } else if (replacesCanvas || sameModelRefresh) {
        if (!workshopFiles && replacesCanvas && (!checked || currentModel !== model) && !confirmChanges(await pendingLocalChanges())) return false;
        if (model) {
          if (sameCheckedSource && !workshopFiles) await checkTarget();
          else await handleOpenRemoteModel(model, id, checkTarget, checked);
        } else {
          await checkTarget();
          clearAll();
          setAircraft({ name: 'New Aircraft', version: '2.0', release: 'PRODUCTION' });
          modelStorage.removeItem('jsbsim-remote-model');
          modelStorage.removeItem('jsbsim-project');
          modelStorage.removeItem('jsbsim-raw-xml');
          modelStorage.removeItem('jsbsim-reference-files');
          modelStorage.removeItem('jsbsim-import-assets');
          modelStorage.removeItem('jsbsim-import-directory');
          clearImportedSubFiles();
          setLibrarySimulationModel('');
          appliedCheck.current = null;
        }
        onModelContextChange?.();
      } else {
        await checkTarget();
        if (binding !== undefined && binding !== instanceSlots[id]) onAssignInstanceModel?.(id, binding);
      }
      setInstanceCheck(checked ? { model, status: checked.status, revision: checked.revision } : null);
      onSelectInstance(id);
      setActiveMenu(null);
      return true;
    } catch (error) {
      if (verify || workshopFiles) throw error;
      const message = uiText("实例 {0} 模型加载失败：{1}", "Could not load the model for instance {0}: {1}", id, String(error));
      if (workspace === 'scene' && id === editorSwitchRequest) throw new Error(message);
      alert(message);
      return false;
    } finally {
      instanceSwitchInFlight.current = false;
      setSwitchingInstance(null);
      setLoading(false);
    }
  };

  useImperativeHandle(workshopBindingRef, () => async (id, previous, model, files) => {
    if (workspace !== 'workshop' || instanceSlots[id] !== previous || !isSlotModel(model) || !model.endsWith('_' + id))
      throw Error('实例已更改，请重新选择。');
    if (loading || syncReview || pullReview || syncInFlight.current || instanceSwitchInFlight.current)
      throw Error('正在加载或保存模型，请稍后重试。');
    const shared = fleetSlotIds(instanceSlots).filter(other => other !== id && instanceSlots[other] === model);
    if (shared.length) throw Error('该副本还绑定到实例 ' + shared.join('、') + '，请选择其他空槽。');
    const saved=useUrdfSession.getState().saved;
    const original=saved?.model===model?saved.workshopFiles:undefined;
    const changed=original?Array.from(new Set([...Object.keys(original),...Object.keys(files)]))
      .filter(path=>path!=='assembly.json'&&files[path]!==original[path]):[];
    const diff=changed.length?'\n相对上次生成的文件，以下内容有变化。\n'+changed.join('\n'):'';
    if (previous && !confirm(previous === model
      ? `重新生成实例 ${id} 的 ${model}？将更新上次生成的副本。${diff}`
      : `实例 ${id} 已绑定 ${previous}。改为 ${model} 并清除该实例的初始位置和网络覆盖设置？原模型文件会保留。`)) return false;
    const context = pullContext.current;
    const success = await handleSelectInstance(id, model, async () => {
      if (pullContext.current !== context) throw Error('工作区已更改，请重新绑定。');
    }, files);
    if (success) {
      setInstanceModels([]);
      setInstanceModelsError('');
      onSelectWorkspace?.('editor');
    }
    return success;
  });

  useEffect(() => {
    if (!editorSwitchRequest || loading || syncReview || pullReview || syncInFlight.current || instanceSwitchInFlight.current) return;
    void handleSelectInstance(editorSwitchRequest).then(
      switched => onEditorSwitchHandled?.(switched ? 'switched' : 'cancelled'),
      error => {
        setSyncError(error.message);
        onLog?.(error.message);
        onEditorSwitchHandled?.('failed');
      },
    );
    // The latest render can start the request once any pending model operation finishes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorSwitchRequest, loading, syncReview, pullReview]);

  const loadInstanceModels = () => {
    void simListModels().then(items => {
      setInstanceModels([...new Set(items.map(item => String(item?.name || '')).filter(Boolean))].sort());
      setInstanceModelsError('');
    }).catch(error => setInstanceModelsError(String(error)));
  };
  const openInstanceMenu = () => {
    toggleMenu('instance');
    if (!instanceModels.length && !localWorkshop && !packageActive) loadInstanceModels();
  };

  const handleSyncRemoteModel = (model: string) => runModelSync(model);
  const handleForceSyncRemoteModel = (model: string) => runModelSync(model, true);
  const instanceControl = useEditorInstanceControl(onLog);
  const phaseOneHost = {
    workspace, selected: workspace === 'scene' ? sceneInstance : activeInstance, slots: instanceSlots,
    initial: initialOverrides, network: networkOverrides,
    select: workspace === 'scene' ? onSelectSceneInstance : onSelectInstance,
    assign: onAssignInstanceModel, updateInitial: onInitialOverridesChange, updateNetwork: onNetworkOverridesChange,
    run: instanceControl.run,
    busy: loading || !!syncReview || !!pullReview || syncInFlight.current || !!fleetControls?.busy ||
      Object.values(instanceControl.commands).some(command => !!command.action),
    dirty: !!mcpConfigDirty,
  };
  const phaseOneHostRef = useRef(phaseOneHost);
  phaseOneHostRef.current = phaseOneHost;
  useUpperMcp(onMcpLoadScene, async (action, sessionId) => {
    const id = '03';
    const model = instanceSlots[id];
    const state = useFlightTestStore.getState();
    const context = state.context;
    if (model !== 'F210' || sessionIsActive(state) || state.rcSourceSwitching ||
        !context || context.disabled || context.instance !== 3 || !context.bidirectional ||
        !context.link?.alive || context.link.transport.sessionId !== sessionId) {
      throw Error('请确认上位机的 F210 03 编组及已连接的 PX4 工具箱');
    }
    const before = await invoke<EditorSimInstance['snapshot']>('sim_instance_snapshot', { instanceId: id });
    const active = before?.state === 'running' || before?.state === 'paused';
    if (active && ((before.age_ms ?? Infinity) > 3000 || before.model !== model)) {
      throw Error('03 上报的运行模型或数据年龄不符合 F210 HIL');
    }
    if (action === 'hold') {
      if (before?.state !== 'running') throw Error('F210 实例尚未运行');
      await invoke('flight_test_f210_ground_hold', { options: rcSourceOptions(context) });
      return { instance_id: id, mode: 'AUTO.LOITER' };
    }
    if ((action === 'start' && before?.state === 'running') ||
        (action === 'stop' && before?.state === 'stopped' && (before.age_ms ?? Infinity) <= 3000)) {
      return { instance_id: id, state: before.state };
    }
    if ((action === 'start' && before && before.state !== 'stopped') ||
        (action === 'stop' && !active)) {
      throw Error('03 实例状态未确认，请检查上位机当前状态');
    }
    const ran = await instanceControl.run({
      id, model, snapshot: before,
      initial: initialOverrides?.[id],
      network: fleetNetwork(networkOverrides?.[id]),
    }, action);
    if (!ran) throw Error('03 实例操作未确认，请查询状态和上位机运行日志');
    return { instance_id: id, state: action === 'start' ? 'running' : 'stopped' };
  }, phaseOneHandler(() => phaseOneHostRef.current), onMcpOpenScene, onWorkshopMcp);
  const simulationId = workspace === 'scene' ? sceneInstance : workspace === 'editor' ? activeInstance : undefined;
  const configurationInstance = simulationId ?? activeInstance;
  const flightControllerBindings = Object.fromEntries(fleetSlotIds(instanceSlots).flatMap(id => {
    const model = instanceSlots[id];
    const override = networkOverrides?.[id];
    if (!model && !override) return [];
    const remote = [override?.sensor, override?.gps].find(endpoint => endpoint?.ip);
    const endpoint = override?.usbPort != null ? `/dev/ttyACM${override.usbPort}`
      : remote ? `${remote.ip}:${remote.port}` : undefined;
    return [[id, { model, endpoint }] as const];
  }));
  // USB overrides uniquely bind a board device to a slot even while its FDM is stopped.
  const idleUsbPorts = FLEET_INSTANCE_IDS.map(id => instanceSlots[id] ? (networkOverrides?.[id]?.usbPort ?? -1) + 1 : 0).join(',');
  const managedIdleUsb = useRef(false);
  const idleUsbRequest = useRef(Promise.resolve());
  useEffect(() => {
    if (!isTauri || !simConnected || localHil) return;
    const ports = idleUsbPorts.split(',').map(Number);
    if (!managedIdleUsb.current && !ports.some(Boolean)) return;
    managedIdleUsb.current = true;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const sync = () => {
      idleUsbRequest.current = idleUsbRequest.current.then(async () => {
        if (active) await syncSimulatorIdleUsbPorts(ports).catch(() => {});
      });
      void idleUsbRequest.current.then(() => { if (active) timer = setTimeout(sync, 5000); });
    };
    sync();
    return () => { active = false; clearTimeout(timer); };
  }, [simConnected, idleUsbPorts, localHil]);
  const simulationInstance: EditorSimInstance | undefined = workspace === 'editor' && packageActive ? {
    id: editorId, model: jve.active, snapshot: runtime.frame ?? null,
  } : simulationId ? {
    id: simulationId,
    model: instanceSlots[simulationId],
    snapshot: instanceSnapshot?.instance_id === simulationId ? instanceSnapshot : null,
    initial: initialOverrides?.[simulationId],
    network: localHil && simulationId === '01' ? fleetNetwork(networkOverrides?.[simulationId])
      : instanceNetwork(networkOverrides?.[simulationId]),
  } : undefined;
  const desktopModel = (hasLoadedModel ? loadedModelDirectory || remoteModelDirectory || aircraft.name : '') || instanceSlots[activeInstance] || '';
  const desktopTarget = { id: activeInstance, model: desktopModel };
  const simulatorTarget = !startupSynchronized && simConnected && workspace === 'editor'
    ? startupSimulatorInstance(startupInstances ?? [], desktopTarget) : null;
  const matchingStartupTarget = sameInstanceModel(desktopTarget, simulatorTarget);
  useEffect(() => {
    if (!matchingStartupTarget) return;
    if (instanceSlots[activeInstance] !== desktopModel) onAssignInstanceModel?.(activeInstance, desktopModel);
    setStartupSynchronized(true);
  }, [matchingStartupTarget, activeInstance, desktopModel, instanceSlots, onAssignInstanceModel]);
  const verifySimulatorTarget = async () => {
    const latest = startupSimulatorInstance(await simListInstances(), desktopTarget);
    if (!simulatorTarget || !sameInstanceModel(simulatorTarget, latest)) {
      throw new Error(uiText('仿真机实例已变化，请核对后重新选择。', 'The simulator instance changed. Check it and choose again.'));
    }
  };
  const selectSimulationModel = async (model: string) => {
    const id = simulationId ?? '01';
    if (workspace === 'editor' || id === activeInstance) {
      setLoading(true);
      try { await handleOpenRemoteModel(model, id); }
      finally { setLoading(false); }
    }
    else onAssignInstanceModel?.(id, model);
  };

  const handleDownloadXml = () => {
    const blob = new Blob([xmlContent], { type: 'application/xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${aircraft.name.replace(/\s+/g, '_')}.xml`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const tr = (zh: string, en: string) => isZh ? zh : en;
  const categories: MenuCategory[] = workspace === 'scene' ? [{id:'tools', label:tr('工具','Tools')}] : [
    {id:'file', label:tr('文件','File'), disabled:loading}, {id:'edit', label:tr('编辑','Edit')},
    {id:'view', label:tr('显示','View')}, {id:'tools', label:tr('工具','Tools')},
  ];
  const category = categories.find(item => item.id === activeMenu);
  const compactMenuLabel = categories.length === 1 ? categories[0].label : tr('菜单','Menu');
  const closeMenu = () => setActiveMenu(null);
  const toggleMenu = (id: ToolbarMenuId) => {
    window.clearTimeout(workspaceClickTimer.current);
    setActiveMenu(current => current === id ? null : id);
  };
  const workspaceShortcut = workspace === 'editor' ? 'scene' : 'editor';
  const handleWorkspaceClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    window.clearTimeout(workspaceClickTimer.current);
    if (event.detail === 0) {
      toggleMenu('workspace');
    } else if (event.detail === 1) {
      workspaceClickTimer.current = window.setTimeout(() => toggleMenu('workspace'), 300);
    }
  };
  const handleWorkspaceDoubleClick = () => {
    window.clearTimeout(workspaceClickTimer.current);
    closeMenu();
    onSelectWorkspace?.(workspaceShortcut);
  };
  const openWithArrow = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (event.currentTarget.getAttribute('aria-expanded') === 'true') {
      toolbarRef.current?.querySelector<HTMLElement>('.command-body [role^="menuitem"]:not(:disabled)')?.focus();
    } else event.currentTarget.click();
  };
  const workspaceCommands: MenuGroup[] = [
    { label: tr('切换工作区','Switch workspace'), items: [
      {icon:'edit', label:tr('模型编辑','Model Editor'), current:workspace === 'editor', disabled:!!switchingInstance, run:() => onSelectWorkspace?.('editor')},
      {icon:'grid', label:tr('组装车间','Assembly Workshop'), current:workspace === 'workshop', disabled:!!switchingInstance, run:() => onSelectWorkspace?.('workshop')},
      {icon:'scene', label:tr('飞行视景','Flight Scene'), current:workspace === 'scene', disabled:!!switchingInstance, run:() => onSelectWorkspace?.('scene')},
      {icon:'fleet', label:tr('多机仿真','Multi-Aircraft'), current:workspace === 'multi', disabled:!!switchingInstance, run:() => onSelectWorkspace?.('multi')},
      {icon:'history', label:tr('日志中心','Log Center'), run:() => onShowLogCenter?.()},
    ]},
    { label: tr('模型与配置','Models & settings'), items: [
      {icon:'cube', label:tr('模型库','Models'), disabled:loading, run:() => setShowLibrary(true)},
      {icon:'settings', label:tr('仿真配置','Simulation'), disabled:loading,
        title:!instanceSlots[configurationInstance] ? tr('先给当前实例绑定模型','Assign a model to this instance first') : undefined, run:() => setSimulationConfig('parameters')},
      {icon:'settings', label:tr('六自由度模型','6-DOF Model'), disabled:loading || !instanceSlots[configurationInstance],
        title:tr('选择当前机型的六自由度求解器','Choose the 6-DOF solver for this model'), run:() => setSimulationConfig('dynamics')},
      {icon:'port', label:tr('本地配置','Local Settings'), run:() => setShowLocalSettings(true)},
    ]},
  ];
  const newProject = () => {
    if((jve||hasLoadedModel)&&!confirm(tr('新建工程将清空当前工作区，继续？','Clear the current workspace?')))return;
    setProject(undefined,true);
    setManager(false);
    clearAll();
    setAircraft({name:'New Aircraft',version:'2.0',release:'PRODUCTION'});
    for(const key of ['jsbsim-reference-files','jsbsim-import-directory','jsbsim-import-assets','jsbsim-remote-model'])modelStorage.removeItem(key);
    modelStorage.removeItem('jsbsim-project');
    modelStorage.removeItem('jsbsim-raw-xml');
    Object.keys(localStorage).filter(k => k.startsWith('jsbsim-remote-baseline:')).forEach(k => modelStorage.removeItem(k));
  };
  const commands: Record<CommandCategory, MenuGroup[][]> = {
    file: [[
      {label:tr('工程','Project'), items:[
        {icon:'open', label:tr('打开工程','Open Project'), run:() => void handleLoad()},
        {icon:'open', label:tr('浏览工程文件','Browse project files'), run:() => void handleLoad()},
        {icon:'cube', label:tr('工程管理器','Project Manager'),run:()=>void projectAction('manage')},
        {icon:'save', label:tr('保存工程','Save Project'),shortcut:'Ctrl+S',run:handleSave},
        {icon:'save', label:tr('工程另存为','Save Project As'),shortcut:'Ctrl+Shift+S',run:()=>void projectAction('as')},
        {icon:'download', label:tr('打包工程','Package Project'),run:()=>void projectAction('manage')},
        {icon:'open', label:tr('解包工程','Unpack Project'),run:()=>void projectAction('unpack')},
        {icon:'new', label:tr('新建工程','New Project'), run:newProject},
        {icon:'wizard', label:tr('创建向导','New Wizard'), run:() => setShowWizard(true)},
        {icon:'close', label:tr('关闭模型','Close Model'), disabled:!hasLoadedModel,
          title:tr('关闭已加载模型，保留仿真机绑定','Close the loaded model and keep its simulator binding'), run:handleCloseModel},
      ]},
      {label:tr('仿真机同步','Simulator sync'), items:[
        {icon:'upload', label:tr('保存到仿真机','Save to Simulator'), run:handleSaveToSimulator},
        {icon:'history', label:tr('模型版本历史','Model version history'), disabled:loading || !!syncReview || !!pullReview,
          run:() => setVersionsModel(hasLoadedModel ? syncModel : instanceSlots[activeInstance] || remoteModelDirectory)},
        {icon:'download', label:tr('从仿真机拉取模型','Pull Model from Simulator'), disabled:!!syncReview || !!pullReview || loading, run:() => setPullInitialModel(hasLoadedModel ? syncModel : instanceSlots[activeInstance] || remoteModelDirectory)},
      ]},
    ], [
      {label:tr('模型 XML','Model XML'), items:[
        {icon:'file', label:tr('导入 XML 文件','Import XML File'), title:tr('选择主模型，自动关联同目录及子目录 XML','Select main XML and scan sibling XML files'), run:() => void beginModelImport(false)},
        {icon:'open', label:tr('导入 XML 目录','Import XML folder'), run:() => void beginModelImport(true)},
        {icon:'export', label:tr('导出 XML','Export XML'), run:handleExportXml},
        {icon:'code', label:tr('XML 源码浏览器','XML Source Browser'), disabled:!hasLoadedModel || loading, run:openXmlSource},
        {icon:'cube', label:tr('URDF 可视化编辑器','URDF Visual Editor'), run:() => useUrdfSession.setState({editor:'file'})},
      ]},
      ...(recentProjects.length ? [{label:tr('最近打开','Recent projects'), items:recentProjects.map(project => ({
        icon:'history' as const, label:project.filename, detail:project.path, title:project.path, run:() => void handleLoad(/\.jve(proj)?$/.test(project.filename)?project.path:project.filename),
      }))}] : []),
    ]],
    edit: [[
      {items:[
        {icon:'undo', label:tr('撤销','Undo'), shortcut:'Ctrl+Z', run:() => onUndo?.()},
        {icon:'redo', label:tr('恢复','Redo'), shortcut:'Ctrl+Y', run:() => onRedo?.()},
      ]},
      {items:[
        {icon:'copy', label:tr('复制','Copy'), shortcut:'Ctrl+C', run:() => onCopy?.()},
        {icon:'paste', label:tr('粘贴','Paste'), shortcut:'Ctrl+V', run:() => onPaste?.()},
      ]},
    ]],
    view: [[{items:[
      {icon:'hud', label:tr('平视显示器 HUD','Heads-up display (HUD)'), checked:hudVisible, run:() => onToggleHud?.()},
      {icon:'settings', label:tr('编辑 HUD','Edit HUD'), disabled:!onEditHud, run:() => onEditHud?.()},
      {icon:'cube', label:tr('3D 模型','3D Model'), run:() => onShow3D?.()},
      ...(jsbsimConsole ? [{icon:'message' as const, label:tr('JSBSim 信息','JSBSim Console'),
        checked:jsbsimConsole.open, run:() => jsbsimConsole.onOpenChange(!jsbsimConsole.open)}] : []),
    ]}]],
    tools: [[
      {label:tr('遥测与分析','Telemetry & analysis'), items:[
        {icon:'chart', label:tr('PlotJuggler 实时曲线','PlotJuggler Live'), disabled:plotJugglerOpening, run:openPlotJuggler},
        {icon:'record', label:tr('遥测记录','Telemetry Recording'), className:'telemetry-record-menuitem', detail:telemetryRecording ? tr('记录中','Recording') : undefined, run:() => setShowTelemetryRecorder(true)},
      ]},
      {label:tr('助手与帮助','Assistant & help'), items:[
        {icon:'mic', label:tr('大模型语音操作','AI Voice Control'), run:() => setShowVoiceAssistant(true)},
        ...desktopUpdate.menu,
        {icon:'guide', label:tr('使用说明','User Guide'), run:() => setShowJ23Guide(true)},
      ]},
    ], [
      {label:tr('设备工具','Device tools'), items:[
        {icon:'tools', label:tr('PX4 工具箱','PX4 Toolbox'), title:tr('参数、日志、打印、NSH、仿真测试、软件飞控、固件升级','Parameters, logs, messages, NSH, tests, SITL and firmware'), run:() => setShowPx4Toolbox(true)},
        {icon:'open', label:tr('仿真机文件管理','Simulator Files'), run:() => setShowUsbFiles(true)},
        {icon:'console', label:tr('NuttX NSH 控制台','NuttX NSH Console'), run:() => setShowNshConsole(true)},
        {icon:'port', label:tr('串口与网口助手','Serial & Network Assistant'), title:tr('本机串口与网口','Local serial and network ports'), run:() => setShowSerialAssistant(true)},
      ]},
    ]],
  };

  const messageControl = jsbsimConsole && <JsbsimConsole {...jsbsimConsole} />;

  return (
    <>
      {desktopUpdate.panel}
      {!manager && workspace === 'editor' && packageActive && (runtime.error || runtime.progress || (runtime.result && !runtime.live)) &&
        <div className="jve-run-message" role={runtime.error ? 'alert' : 'status'}>
          {runtime.error || runtime.progress || (runtime.result?.host
            ? uiText('已发布 {0} · 实例 {1} 尚未运行', 'Published {0} · Instance {1} has not started', runtime.result.model, editorId)
            : uiText('未连接仿真机，{0} 已在本机试跑 {1} 步', 'Simulator offline. {0} completed {1} steps locally', editorLabel, runtime.result?.report.steps ?? 0))}
          {!runtime.busy && <button onClick={runtime.clear} aria-label={tr('关闭', 'Close')}>×</button>}
        </div>}
      {manager&&<ProjectManager project={jve} runtime={runtime} busy={projectBusy || runtime.busy} onClose={()=>setManager(false)}
        onOpen={()=>handleLoad()} onActivate={activateModel} onSave={projectAction}
        onAdd={mode=>{setManager(false);onSelectWorkspace?.('editor');if(mode==='library')setShowLibrary(true);else void beginModelImport(mode==='directory');}}
        onWorkspace={id=>{setManager(false);onSelectWorkspace?.(id)}}/>}
      <div className="toolbar-shell">
      <div ref={toolbarRef} className={`toolbar editor-toolbar ${workspace === 'scene' ? 'toolbar-scene' : workspace === 'workshop' ? 'toolbar-workshop' : ''}`} style={{ '--toolbar-background': toolbarBackground(toolbarAppearance) } as CSSProperties} data-tauri-drag-region onPointerDown={event => { void startWindowDrag(event); }}>
        <div className="toolbar-content" data-tauri-drag-region>
        <div className="toolbar-center" data-tauri-drag-region>
          <div className="file-menu-anchor workspace-menu-anchor">
            <button type="button" className="workspace-menu-trigger"
              disabled={!!switchingInstance}
              title={workspaceShortcut === 'scene'
                ? tr('工作区 · 双击进入飞行视景', 'Workspace · Double-click to open Flight Scene')
                : tr('工作区 · 双击返回主界面', 'Workspace · Double-click to return to Model Editor')}
              aria-label={isZh ? '工作区菜单' : 'Workspace menu'}
              aria-haspopup="menu" data-menu-trigger="workspace" aria-expanded={activeMenu === 'workspace'} onKeyDown={openWithArrow}
              onClick={handleWorkspaceClick} onDoubleClick={handleWorkspaceDoubleClick}>
              <img src={workspaceIcon} alt="" draggable={false} />
              <svg width="0" height="0" aria-hidden="true">
                <defs>
                  <filter id="workspace-icon-airframe" colorInterpolationFilters="sRGB">
                    {/* Blue minus red isolates the plane from the neutral tile. */}
                    <feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -2 0 2 0 -.05" />
                    <feComposite in2="SourceGraphic" operator="in" result="airframe" />
                    <feFlood floodColor="currentColor" />
                    <feComposite in2="airframe" operator="in" />
                  </filter>
                </defs>
              </svg>
            </button>
            {activeMenu === 'workspace' && <ToolbarMenu id="workspace" label={tr('工作区','Workspace')}
              headingDetail={`v${desktopUpdate.version ?? appVersion}`} icon="grid" columns={[workspaceCommands]} onClose={closeMenu}/>}
          </div>
          {(switchingInstance || editorSwitchRequest) && <span role="status">
            {uiText("正在切换到实例 {0}…", "Switching to instance {0}…", switchingInstance || editorSwitchRequest)}
          </span>}
          {workspace === 'scene' && <div className="scene-toolbar-host" ref={sceneToolbarRef} onPointerDown={event => event.stopPropagation()} />}
          {workspace === 'editor' && <div className="file-menu-anchor">
            <button type="button" className={`file-menu-trigger editor-instance-trigger ${activeMenu === 'instance' ? 'active' : ''}`}
              aria-label={uiText("{0}，编辑实例 {1}", "{0}, editing instance {1}", editorLabel, editorId)} aria-haspopup="menu" data-menu-trigger="instance" aria-expanded={activeMenu === 'instance'} onKeyDown={openWithArrow}
              title={packageActive ? uiText('当前工程 {0} · 运行实例 {1}', 'Current project model {0} · Run instance {1}', editorLabel, editorId) : [isZh ? '切换当前编辑的仿真实例' : 'Switch edited aircraft instance',
                instanceCheck && instanceCheck.model === instanceSlots[activeInstance] && instanceCheck.revision?.number ? `v${instanceCheck.revision.number}` : ''].filter(Boolean).join(' · ')}
              data-model-check={localWorkshop ? 'workshop' : instanceCheck?.model === instanceSlots[activeInstance] ? instanceCheck?.status : undefined}
              data-workshop-slot={isSlotModel(packageActive ? editorLabel : instanceSlots[activeInstance] || '') || undefined}
              data-project-instance={projectId}
              onClick={openInstanceMenu}>
              {packageActive && <small className="jve-instance-number">{runtime.local ? tr('本机 ', 'PC ') : ''}{projectId || '—'}</small>}
              <span className="editor-instance-model">{editorLabel}</span>
              {localWorkshop && <small>{tr('本地装配', 'Local assembly')}</small>}
              {instanceCheck?.model === instanceSlots[activeInstance] && instanceCheck?.status === 'offline' && <small>{tr('未校验', 'Unverified')}</small>}
              <span className="file-menu-caret" aria-hidden="true">▾</span>
            </button>
            {activeMenu === 'instance' && <ToolbarMenu id="instance" label={tr('切换编辑实例','Edit instance')} icon="fleet" onClose={closeMenu}>
              <div className="editor-instance-dropdown">
              {packageActive && <>
                <label className="editor-instance-assign">
                  <span>{tr('当前工程', 'Project')} · {editorLabel}</span>
                  <ProjectTarget runtime={runtime} />
                </label>
                <div className="file-menu-separator" />
                <small>{tr('切换到仿真机模型', 'Switch to a simulator model')}</small>
              </>}
              {fleetSlotIds(instanceSlots).map(id =>
                <button key={id} type="button" role="menuitem" className={!packageActive && activeInstance === id ? 'editor-instance-selected' : ''}
                  aria-current={!packageActive && activeInstance === id ? 'true' : undefined} disabled={loading || runtime.busy} onClick={() => void handleSelectInstance(id)}>
                  <strong>{id}</strong><span>{instanceLabel(id)}</span>{!packageActive && activeInstance === id && <b>✓</b>}
                </button>)}
              <div className="file-menu-separator" />
              <label className="editor-instance-assign">
                <span>{isZh ? `实例 ${activeInstance} 绑定模型` : `Assign model to ${activeInstance}`}</span>
                <select aria-label={uiText("实例 {0} 绑定模型", "Assign a model to instance {0}", activeInstance)} value={instanceSlots[activeInstance] || ''}
                  disabled={loading} onChange={event => { if (event.target.value) void handleSelectInstance(activeInstance, event.target.value); }}>
                  <option value="">{isZh ? '选择仿真机模型' : 'Select simulator model'}</option>
                  {instanceSlots[activeInstance] && !instanceModels.includes(instanceSlots[activeInstance]) &&
                    <option value={instanceSlots[activeInstance]}>{instanceSlots[activeInstance]}</option>}
                  {instanceModels.map(model => <option key={model} value={model}>{model}</option>)}
                </select>
              </label>
              {(localWorkshop || packageActive) && !instanceModels.length && <button type="button" role="menuitem" disabled={loading} onClick={loadInstanceModels}>
                {tr('读取仿真机模型列表', 'Fetch simulator models')}
              </button>}
              {instanceModelsError && <small className="editor-instance-error">{instanceModelsError}</small>}
              <button type="button" role="menuitem" disabled={!!switchingInstance} onClick={() => { onSelectWorkspace?.('multi'); closeMenu(); }}>
                {isZh ? '打开多机仿真配置' : 'Open multi-aircraft setup'}
              </button>
            </div></ToolbarMenu>}
          </div>}
          <nav className="command-menus" aria-label={tr('主菜单','Main menu')}>
            <div className="command-menu-triggers">
              <div className="compact-menu-anchor">
                <button type="button" className="file-menu-trigger" data-menu-trigger="compact" aria-haspopup="menu"
                  aria-label={compactMenuLabel} title={compactMenuLabel}
                  aria-expanded={!!category} aria-controls={category ? 'toolbar-menu-' + category.id : undefined}
                  disabled={categories.every(item => item.disabled)} onKeyDown={openWithArrow}
                  onClick={() => setActiveMenu(category ? null : categories.find(item => !item.disabled)!.id)}>
                  <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path d="M3 5h14M3 10h14M3 15h14" fill="none" stroke="currentColor" strokeWidth="1.6"/></svg><span>{compactMenuLabel}</span>
                </button>
              </div>
              {categories.map(item => <div key={item.id} className="file-menu-anchor">
                <button type="button" className={'file-menu-trigger' + (category?.id === item.id ? ' active' : '')} data-menu-trigger={item.id}
                  aria-haspopup="menu" aria-expanded={category?.id === item.id} aria-controls={category?.id === item.id ? 'toolbar-menu-' + item.id : undefined}
                  aria-label={workspace === 'scene' ? item.label : undefined} title={workspace === 'scene' ? item.label : undefined}
                  disabled={item.disabled} onKeyDown={openWithArrow} onClick={() => toggleMenu(item.id)}>
                  {item.id === 'tools' && telemetryRecording && <i className="toolbar-recording"/>}
                  {workspace === 'scene' ? <><MenuIcon name={item.id}/><span>{item.label}</span></> : item.label}
                </button>
              </div>)}
            </div>
            {category && <ToolbarMenu id={category.id} label={category.label} icon={category.id} columns={commands[category.id]}
              categories={categories.length > 1 ? categories : undefined} onCategory={setActiveMenu} onClose={closeMenu}/>}
          </nav>
          {urdfTrial ? <strong style={{paddingInline:12}}>URDF　/　PX4 SITL　·　{urdfTrial.binding.backend==='combined'?'F450_PX4':'W6PX4'}</strong>
          : workspace === 'workshop' ? <div className="workshop-toolbar-host" ref={workshopToolbarRef} />
          : workspace === 'multi' ? <SimMenu key="fleet" statusOnly flightControllerInstance={activeInstance} flightControllerBindings={flightControllerBindings} onLog={onLog} fleetControls={fleetControls} messageControl={messageControl} />
          : <SimMenu key={simulationId && simulationId !== '01' ? simulationId : 'primary'}
            inFlightScene={workspace === 'scene'} scenePx4StatusHost={scenePx4StatusHost} loading={loading||voiceExecuting||projectBusy} onLog={onLog} messageControl={messageControl}
            onSceneRuntimeChange={onSceneRuntimeChange}
            selectedInstance={simulationInstance} flightControllerBindings={flightControllerBindings}
            projectRun={workspace === 'editor' && packageActive ? { runtime, start: quickRun } : undefined}
            checkingStartupInstance={isTauri && workspace === 'editor' && !startupSynchronized && simConnected && !startupInstances}
            startupInstanceSync={simulatorTarget && !matchingStartupTarget ? {
              simulator: simulatorTarget,
              desktop: { ...(instanceSlots[activeInstance] === desktopModel ? simulationInstance : undefined), ...desktopTarget },
              useSimulator: async () => {
                if (await handleSelectInstance(simulatorTarget.id, simulatorTarget.model, verifySimulatorTarget)) {
                  setStartupSynchronized(true);
                }
              },
              prepareDesktop: async () => {
                await verifySimulatorTarget();
                if (!hasLoadedModel && !await handleSelectInstance(activeInstance, desktopModel, verifySimulatorTarget)) {
                  throw new Error(uiText('请先加载上位机实例的模型。', 'Load the desktop instance model first.'));
                }
              },
              verifySimulator: verifySimulatorTarget,
              confirmDesktop: () => setStartupSynchronized(true),
            } : undefined}
            instanceCommand={simulationId ? instanceControl.commands[simulationId] : undefined}
            onInstanceCommand={instanceControl.run}
            onOpenInstanceHil={() => setSimulationConfig('hil')}
            onOpenRemoteModel={selectSimulationModel}
            onSyncRemoteModel={!packageActive && (simulationId ?? '01') === activeInstance ? handleSyncRemoteModel : undefined}
            // aircraft.name is the XML's display name (for example
            // "OV10 Bronco"), while the simulator needs the model directory
            // ID ("OV10"). Keep the library selection as the authoritative
            // launch target when a model has been loaded.
            selectedModelFromLibrary={activeInstance === '01' && (simulationId ?? '01') === '01'
              ? librarySimulationModel || remoteModelDirectory || loadedModelDirectory || (hasLoadedModel ? aircraft.name : '')
              : ''} />}
        </div>
        {showNshConsole && <NshConsoleDialog onClose={() => setShowNshConsole(false)} />}
        {showUsbFiles && <UsbFileManager onClose={() => setShowUsbFiles(false)} />}
        <div className="toolbar-right">
          <button aria-label={isZh ? '大模型语音操作' : 'AI Voice Control'} title={isZh ? '语音与文字控制上位机' : 'Voice and text control'} onClick={() => setShowVoiceAssistant(value => !value)}>
            <svg width="15" height="15" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="8" y="2" width="6" height="12" rx="3"/><path d="M5 10a6 6 0 0 0 12 0m-6 6v4m-3 0h6"/></svg>
            <span>{isZh ? '语音' : 'Voice'}</span></button>
          <input ref={fileInputRef} type="file" accept=".xml" multiple onChange={handleImportXml} style={{ display: 'none' }} />
          <input ref={directoryInputRef} type="file" accept=".xml" multiple onChange={handleImportXml} style={{ display: 'none' }} {...({ webkitdirectory: '', directory: '' } as any)} />
        </div>
        </div>
        {isTauri && <WindowControls zh={isZh}/>}
      </div>
      </div>

      <Px4ToolboxWindowHost visible={showPx4Toolbox} visited={px4ToolboxVisited} instance={configurationInstance} instanceIds={fleetSlotIds(instanceSlots)}
        onShowScene={() => { hideTestToolbox(); setTestDisplay('compact'); onSelectWorkspace?.('scene'); }} />
      {showSerialAssistant && <SerialAssistantDialog onClose={() => setShowSerialAssistant(false)} />}
      {simulationConfig && <SimulationConfigDialog instanceId={configurationInstance} model={instanceSlots[configurationInstance] || ''} slots={instanceSlots}
        localHil={localHil} allowUsb={workspace === 'multi'} initialInstancePage={simulationConfig === 'hil' ? 'HIL覆盖' : simulationConfig === 'dynamics' ? '数值积分' : undefined}
        initialOverrides={initialOverrides} onInitialOverridesChange={onInitialOverridesChange}
        networkOverrides={networkOverrides} onNetworkOverridesChange={onNetworkOverridesChange}
        onSelectInstance={async id => {
          if (workspace === 'multi') onSelectMultiInstance?.(id);
          else if (workspace === 'scene') onSelectSceneInstance?.(id);
          else await handleSelectInstance(id);
        }}
        onClose={() => setSimulationConfig(null)} />}
      <TelemetryRecorder open={showTelemetryRecorder} onClose={() => setShowTelemetryRecorder(false)} onRecordingChange={setTelemetryRecording} />
      {showLocalSettings && <LocalSettingsDialog onClose={() => setShowLocalSettings(false)} toolbarAppearance={toolbarAppearance} onToolbarAppearanceChange={updateToolbarAppearance} />}
      <VoiceAssistant open={showVoiceAssistant} onClose={() => setShowVoiceAssistant(false)} onExecutingChange={setVoiceExecuting} host={{
        binding: () => ({ instance: activeInstance || '01', selectedModel: librarySimulationModel || remoteModelDirectory || loadedModelDirectory || '', busy: loading || !!syncReview || !!pullReview || syncInFlight.current }),
        selectModel: model => handleOpenRemoteModel(model),
        syncModel: model => model === (librarySimulationModel || remoteModelDirectory || loadedModelDirectory) ? handleSyncRemoteModel(model) : Promise.resolve(false),
        openToolbox: () => setShowPx4Toolbox(true),
        showScene: () => onSelectWorkspace ? onSelectWorkspace('scene') : onShow3D?.(),
        showLogs: () => onShowLogCenter?.(),
      }}/>
      {showJ23Guide && <J23GuideDialog onClose={() => setShowJ23Guide(false)} />}
      {versionsModel !== null && <ModelVersionsDialog key={`versions-${versionsModel}`} model={versionsModel}
        paths={versionsModel === syncModel ? xmlFiles.map(file => file.path).filter(path => /^(aircraft|engine|systems|config)\//.test(path)) : []}
        onClose={() => setVersionsModel(null)}
        onPull={model => { setVersionsModel(null); setShowLibrary(false); setPullInitialModel(model); }} />}
      {pullInitialModel !== null && <ModelPullDialog initialModel={pullInitialModel}
        onPull={async model => { await handlePullModel(model); }} onClose={() => setPullInitialModel(null)} />}

      {visiblePendingPaths.length > 0 && <ModelSyncBar key={syncModel} paths={visiblePendingPaths}
        packageModel={packageModel} initialUpload={needsInitialUpload} busy={loading || projectBusy || !!syncReview || !!pullReview}
        canDiscard={!!editBaseline && (modifiedXmlFiles.length > 0 || environmentPending.length > 0)}
        onSave={packageModel ? handleSave : () => void handleSaveToSimulator()} onDiscard={handleDiscardLocalChanges} />}
      {(syncError || pendingPreparation.revision === pendingRevision && pendingPreparation.error) &&
        <div className="model-sync-error" role="alert">{syncError || pendingPreparation.error}</div>}
      {pullReview && <XmlSourceBrowser documents={pullReview.documents} comparisonDirection="pull"
        initialPath={pullReview.documents.find(file => file.dirty)?.path}
        title={uiText("从仿真机拉取模型 · {0}", "Pull Model from Simulator · {0}", pullReview.model)}
        subtitle={uiText("新增 {0} · 修改 {1} · 移除 {2} · 文本变化 {3} · 一致 {4}；左侧上位机当前版本 → 右侧本次拉取版本", "Added {0} · Modified {1} · Removed {2} · Text only {3} · Identical {4}. Desktop version on the left, incoming version on the right.", pullReview.counts.added, pullReview.counts.modified, pullReview.counts.removed, pullReview.counts.text, pullReview.counts.same)}
        remoteContents={pullReview.localContents} onClose={() => pullReview.resolve(false)}
        footer={<footer className="model-sync-review-footer model-pull-review-footer">
          <div>{uiText("确认后将用本次拉取的模型替换上位机当前模型及本地缓存，当前未保存的修改会被覆盖。已另存的工程文件需通过“保存”更新。", "Confirm to replace the current desktop model and its local cache. Unsaved changes will be lost. Save to update any separate project file.")}</div>
          <button onClick={() => pullReview.resolve(false)}>{uiText("取消，保留上位机模型", "Cancel and Keep Current Model")}</button>
          <button className="primary" onClick={() => pullReview.resolve(true)}>{uiText("确认覆盖上位机模型", "Replace Current Model")}</button>
        </footer>} />}
      {syncReview && <XmlSourceBrowser documents={syncReview.changes}
        title={uiText("对比并保存到仿真机", "Review and Save to Simulator")} subtitle={uiText("{0} 个文件将写入；请逐项查看本机编辑结果与仿真机版本的差异", "Review all {0} changed files before writing them to the simulator.", syncReview.changes.length)}
        remoteContents={Object.fromEntries(syncReview.changes.map(file => [file.path, file.remote]))}
        onClose={() => syncReview.resolve(null)}
        footer={<footer className="model-sync-review-footer">
          <div>{syncReview.assets.length > 0 && <span>{uiText("另将上传 ", "Also uploading ")}{syncReview.assets.length}{uiText(" 个资源：", " assets: ")}{syncReview.assets.map(file => file.name).join('、')}。 </span>}
            <span>{isRemoteUploadEnabled() ? uiText("模型源文件回读成功后会提交新版本。", "A new version is committed after the saved source files pass readback.") : uiText("写入已关闭，请先在本地配置中开启“允许写入仿真机模型”。", "Simulator model writes are off. Enable them in Local Settings.")}</span></div>
          {syncReview.changes.length > 0 && isRemoteUploadEnabled() && <label className="model-commit-note">
            <span>{tr('提交说明（选填）', 'Commit message (optional)')}</span>
            <input value={syncReview.note} maxLength={MODEL_COMMIT_NOTE_LIMIT} placeholder={tr('例如修正悬停推力', 'For example, adjust hover thrust')}
              onChange={event => { const note = event.target.value; setSyncReview(current => current && { ...current, note }); }} />
          </label>}
          <button onClick={() => syncReview.resolve(null)}>{uiText("取消", "Cancel")}</button>
          <button className="primary" disabled={!isRemoteUploadEnabled()} onClick={() => syncReview.resolve(syncReview.note)}>{uiText("确认保存到仿真机", "Save to Simulator")}</button>
        </footer>} />}
      {showXmlSourceBrowser && <XmlSourceBrowser documents={xmlSourceDocuments} loadRemoteContent={loadRemoteXmlForReview} onClose={() => setShowXmlSourceBrowser(false)} />}


      {showXml && (
        <div className="xml-modal-overlay" onPointerDown={event => { if (event.target === event.currentTarget) setShowXml(false); }}>
          <div className="xml-modal" onClick={e => e.stopPropagation()}>
            <div className="xml-modal-header">
              <h3>{uiText("生成的 JSBSim XML", "Generated JSBSim XML")}</h3>
              <div className="xml-modal-actions">
                <button onClick={handleCopyXml}>{uiText("📋 复制", "Copy")}</button>
                <button onClick={handleDownloadXml}>{uiText("💾 下载", "Download")}</button>
                <button onClick={() => setShowXml(false)}>{uiText("✖ 关闭", "Close")}</button>
              </div>
            </div>
            <textarea className="xml-content" readOnly value={xmlContent} />
          </div>
        </div>
      )}

      {pendingImport && (
        <div className="model-import-overlay" role="dialog" aria-labelledby="model-import-title">
          <div className="model-import-dialog">
            <header>
              <div>
                <strong id="model-import-title">{isZh ? '导入模型确认' : 'Confirm model import'}</strong>
                <small>{isZh ? `主模型：${pendingImport.mainFileName}` : `Main model: ${pendingImport.mainFileName}`}</small>
              </div>
              <button aria-label={isZh ? '取消导入' : 'Cancel import'} onClick={() => setPendingImport(null)}>×</button>
            </header>
            <div className="model-import-body">
              {pendingImport.sourceDirectory && <p className="model-import-selection-note">{uiText("已扫描目录：", "Scanned folder: ")}{pendingImport.sourceDirectory}{uiText("（含子目录，仅 XML）", " (XML files in this folder and its subfolders)")}</p>}
              <p>{isZh
                ? '模型目录名将用于仿真机路径，并可同步写回主 XML 的 <fdm_config name>。'
                : 'The model directory name is used for simulator paths and can be written back to <fdm_config name>.'}</p>
              <p>{isZh
                ? '此步骤只把模型导入上位机；要写入 SD 卡，还需在文件菜单选择「保存到仿真机」，并等待回读确认。'
                : 'This step imports the model into the editor. Use “Save to Simulator” afterward and wait for readback verification to write the SD card.'}</p>
              <label className="model-import-name">
                <span>{isZh ? '模型目录名 / fdm_config 名称' : 'Model directory / fdm_config name'}</span>
                <input autoFocus value={pendingImport.modelName} maxLength={80} spellCheck={false}
                  onChange={event => setPendingImport(current => current ? { ...current, modelName: event.target.value } : current)} />
                <small>{isZh ? '允许：字母、数字、点、下划线、连字符。保存到仿真机时将使用此名称。' : 'Letters, digits, dots, underscores and hyphens only. This name is used when saving to the simulator.'}</small>
              </label>
              <label className="model-import-check">
                <input type="checkbox" checked={pendingImport.renameFdmConfig}
                  onChange={event => setPendingImport(current => current ? { ...current, renameFdmConfig: event.target.checked } : current)} />
                <span>{isZh ? '重命名主 XML 的 fdm_config name 属性' : 'Rename the main XML fdm_config name attribute'}</span>
              </label>
              {pendingImport.originalModelName && pendingImport.originalModelName !== pendingImport.modelName && (
                <div className="model-import-rename-note">
                  {isZh ? `检测到原名称 “${pendingImport.originalModelName}”。确认后将${pendingImport.renameFdmConfig ? `改为 “${pendingImport.modelName || '…'}”` : '保留原名称'}。` :
                    `Detected original name “${pendingImport.originalModelName}”. It will ${pendingImport.renameFdmConfig ? `be changed to “${pendingImport.modelName || '…'}”` : 'be retained'}.`}
                </div>
              )}
              <section className="model-import-associated">
                <div>
                  <strong>{isZh ? `确认 ${pendingImport.referenceFiles.length + 1} 个 XML 的文件类型` : `Confirm types for ${pendingImport.referenceFiles.length + 1} XML file(s)`}</strong>
                  <small>{isZh ? '初始化文件会与模型一并保留；可在导入前逐项核对或调整关联文件类型。' : 'Initialization files are retained with the model; review or adjust every associated XML type before importing.'}</small>
                  <small>{uiText("检测到 ", "Found ")}{pendingImport.referenceFiles.filter(file => file.category === 'initialization').length}{uiText(" 个初始化/重置 XML，确认后与模型关联保存。", " initialization or reset XML files. Confirm to link them to the model.")}</small>
                  {pendingImport.assets.length > 0 && <small>{uiText("另有 ", "Also found ")}{pendingImport.assets.length}{uiText(" 个模型资源文件（例如 .ac、图片），保存到仿真机时会一并上传。", " model assets, such as .ac files and images, to upload when saving to the simulator.")}</small>}
                </div>
                {!pendingImport.fromDirectory && <p className="model-import-selection-note">{isZh
                  ? '当前是文件选择：上位机只能读取你选中的 XML。若要同时导入同目录的 initfile.xml、reset.xml，请取消后选择「导入 XML 目录」。'
                  : 'Only selected XML files are available. To include initfile.xml and reset.xml from the same folder, cancel and choose “Import XML folder”.'}</p>}
                <ul>
                  <li className="main-file">🛩️ <span>{pendingImport.mainFileName}</span><em>{importCategoryLabel('main', isZh)}</em></li>
                  {pendingImport.referenceFiles.map((file, index) => <li key={file.name}>
                    <span className="model-import-file-icon">{file.category === 'initialization' ? '🎯' : file.category === 'model-config' ? '⚙️' : file.category === 'system' ? '🔗' : file.category === 'engine' ? '⚙️' : '📄'}</span>
                    <span>{file.name}</span>
                    <select aria-label={uiText("{0} 文件类型", "{0} File Type", file.name)} value={file.category} onChange={event => setPendingImport(current => current ? {
                      ...current,
                      referenceFiles: current.referenceFiles.map((candidate, candidateIndex) => candidateIndex === index ? { ...candidate, category: event.target.value as ImportFileCategory } : candidate),
                    } : current)}>
                      <option value="initialization">{importCategoryLabel('initialization', isZh)}</option>
                      <option value="model-config">{importCategoryLabel('model-config', isZh)}</option>
                      <option value="system">{importCategoryLabel('system', isZh)}</option>
                      <option value="engine">{importCategoryLabel('engine', isZh)}</option>
                      <option value="companion">{importCategoryLabel('companion', isZh)}</option>
                    </select>
                  </li>)}
                </ul>
              </section>
            </div>
            <footer>
              <button className="secondary" onClick={() => setPendingImport(null)}>{isZh ? '取消' : 'Cancel'}</button>
              <button disabled={!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(pendingImport.modelName.trim()) || loading}
                onClick={() => void commitModelImport(pendingImport)}>{isZh ? '确认并导入' : 'Confirm and import'}</button>
            </footer>
          </div>
        </div>
      )}

      {importedSubFiles.length > 0 && (
        <div className="xml-import-files-overlay" role="dialog" aria-label={uiText("影响的 XML 子文件", "Linked XML Files")} onClick={event => event.stopPropagation()}>
          <div className="xml-import-files-dialog" onClick={event => event.stopPropagation()}>
            <header><strong>{uiText("📂 影响的 XML 子文件", "Linked XML Files")}</strong><button onClick={event => { event.preventDefault(); event.stopPropagation(); clearImportedSubFiles(); }}>×</button></header>
            <small>{uiText("共 ", "Total ")}{importedSubFiles.length}{uiText(" 个关联/引用文件；已关联 ", " linked or referenced files, including ")}{importedSubFiles.filter(file => file.category === 'initialization').length}{uiText(" 个初始化/重置 XML", " initialization or reset XML files")}</small>
            {!importedSubFiles.some(file => file.category === 'initialization') && <p className="model-import-selection-note">{uiText("本次未关联任何初始化/重置 XML。请检查所选目录是否包含以 <initialize> 为根标签的文件。", "No initialization or reset XML was linked. Check the selected folder for files with an <initialize> root element.")}</p>}
            <ul>{importedSubFiles.map(file => <li key={file.name}>{file.category === 'initialization' ? '🎯' : file.category === 'model-config' ? '⚙️' : file.category === 'system' ? '🔗' : file.category === 'engine' ? '⚙️' : '📄'} {file.name} <em>{file.category === 'initialization' ? uiText("初始化/重置", "Initialization / Reset") : file.category === 'model-config' ? uiText("模型配置", "Model Configuration") : file.category === 'system' ? uiText("系统", "System") : file.category === 'engine' ? uiText("发动机/螺旋桨", "Engine / Propeller") : file.referenced ? uiText("已引用", "Referenced") : uiText("关联文件", "Linked Files")}</em></li>)}</ul>
            <footer><button onClick={event => { event.preventDefault(); event.stopPropagation(); clearImportedSubFiles(); }}>{uiText("确认关闭", "Close")}</button></footer>
          </div>
        </div>
      )}

      {showWizard && (
        <AircraftWizard
          onClose={() => setShowWizard(false)}
          onGenerate={async (xml) => {
            try {
              const data = await parseXml(xml);
              loadProject(data);
              setShowWizard(false);
            } catch (err: any) {
              showXmlDiagnostic(err, uiText("XML 导入失败", "XML Import Failed"));
            }
          }}
        />
      )}

      {showLibrary && (
        <AircraftLibrary
          onClose={() => setShowLibrary(false)}
          onOpenModelVersions={setVersionsModel}
          initialTab={workspace === 'multi' ? 'fleet' : 'models'}
          currentFleetSlots={instanceSlots}
          currentFleetInitialOverrides={initialOverrides}
          currentFleetNetworkOverrides={networkOverrides}
          onLoadFleetGroup={(group) => {
            if (onLoadFleetGroup?.(group) === false) return false;
            onSelectWorkspace?.('multi');
            onLog?.(uiText("已从模型库载入多机模型组：{0} 架", "Loaded from the model library: {0}", Object.values(group.slots).filter(Boolean).length));
            return true;
          }}
          onLoad={async (loaded, signal) => {
            const modelName = String(loaded?.model || loaded?.aircraft?.name || '').trim();
            const copy = loaded.userModel;
            const data = copy
              ? applyEnvironment(applyPwmCaptures(applySerialSensors(loaded, modelName, copy.serial), copy.pwm), copy.config)
              : modelName ? await withEnvironment(await withPwmCaptures(await withSerialSensors(loaded, modelName), modelName), modelName) : loaded;
            if (signal.aborted) return;
            if (copy) {
              setInstanceCheck(null);
              appliedCheck.current = null;
              data.xmlFiles = data.xmlFiles.map((file: any) => file.category === 'main' ? { ...file, userModel: copy } : file);
              modelStorage.removeItem(remoteBaselineKey(modelName));
            }
            const mechanism=await resolveStructure(modelName,data,null,copy?'user-model://'+copy.key:undefined)
              .catch(e=>{onLog?.(String(e));return reportMissing(data,e,copy?.config);});
            if(signal.aborted)return;
            loadProject({ ...data, editorLayout: layoutForLoad(data, modelName) });
            applyResolved(mechanism);
            if (data.sourceXml) modelStorage.setItem('jsbsim-raw-xml', data.sourceXml);
            if (data.referenceFiles) modelStorage.setItem('jsbsim-reference-files', JSON.stringify(data.referenceFiles));
            if (copy) {
              modelStorage.setItem('jsbsim-import-assets', JSON.stringify(copy.assets));
              modelStorage.setItem('jsbsim-import-directory', 'user-model://' + copy.key);
            } else {
              modelStorage.removeItem('jsbsim-import-assets');
              modelStorage.removeItem('jsbsim-import-directory');
            }
            const loadedModel = String(data?.model || data?.aircraft?.name || '').trim();
            if (loadedModel) {
              setLibrarySimulationModel(loadedModel);
              modelStorage.setItem('jsbsim-remote-model', loadedModel);
              onAssignInstanceModel?.(activeInstance, loadedModel);
              if (!copy && data.sourceXml) setRemoteBaseline(loadedModel, projectFingerprint(useFlowStore.getState()));
            }
            // Persist to localStorage
            try {
              modelStorage.setItem('jsbsim-project', projectFingerprint(useFlowStore.getState()));
              modelStorage.setItem('jsbsim-cache-version', '2');
            } catch (e) { /* ignore */ }
          }}
          onSelectForSimulation={(model) => {
            setLibrarySimulationModel(model);
            onLog?.(uiText("已从模型库选择待运行模型: {0}", "Models have been selected from the model library for operation: {0}", model));
          }}
          onSelectScriptForSimulation={(script) => {
            window.dispatchEvent(new CustomEvent('jsbsim-library-script-selected', { detail: { path: script, openEditor: true } }));
            onLog?.(uiText("已从脚本库选择待运行脚本: {0}", "Script selected to run from Script Library: {0}", script));
          }}
        />
      )}
    </>
  );
}
