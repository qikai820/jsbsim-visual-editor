/** Tauri desktop IPC adapter. The standalone HTTP/web edition is removed. */
import { getLanguage, uiText } from '../i18n';
import { validateXmlSource } from './xmlDiagnostics';
import { compareXmlContent, parseXmlSemantics } from './xmlContentEqual';
import { tryStoreLocalText } from './browserCache';
import type { ModelParameterDocument } from '../px4/modelParameterSets';

// Detect Tauri runtime
export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const REMOTE_UPLOAD_KEY = 'jsbsim-remote-upload-enabled';
const SIMULATOR_TRANSPORT_KEY = 'jsbsim-simulator-transport';
const PLOTJUGGLER_RATE_KEY = 'jsbsim-plotjuggler-rate-hz-v2';
const LEGACY_PLOTJUGGLER_RATE_KEY = 'jsbsim-plotjuggler-rate-hz';

export type SimulatorTransportMode = 'auto' | 'network' | 'usb';
let runtimeTransportMode: SimulatorTransportMode | undefined;

// Writing to the NuttX SD card is opt-in. Until the user enables it in the
// local settings the editor treats the simulator model data as read-only.
export function isRemoteUploadEnabled(): boolean {
  return localStorage.getItem(REMOTE_UPLOAD_KEY) === 'true';
}

export function setRemoteUploadEnabled(enabled: boolean): void {
  localStorage.setItem(REMOTE_UPLOAD_KEY, String(enabled));
}

export function getSimulatorTransportMode(): SimulatorTransportMode {
  if (runtimeTransportMode) return runtimeTransportMode;
  const value = localStorage.getItem(SIMULATOR_TRANSPORT_KEY);
  return value === 'network' || value === 'usb' ? value : 'auto';
}

// Lazy-load Tauri APIs (only available inside Tauri)
let tauriInvoke: any = null;
let tauriListen: any = null;

async function ensureTauri() {
  if (tauriInvoke) return;
  const [api, event] = await Promise.all([
    import('@tauri-apps/api/core'),
    import('@tauri-apps/api/event'),
  ]);
  tauriInvoke = api.invoke;
  tauriListen = event.listen;
}

// ── Generic Tauri invoke wrapper ───────────────────────────────────────────

async function call(command: string, args: Record<string, any> = {}): Promise<any> {
  if (!isTauri) throw new Error(uiText('此功能需要使用桌面版。', 'This feature requires the desktop app.'));
  await ensureTauri();
  return tauriInvoke(command, args);
}

export async function setSimulatorTransportMode(mode: SimulatorTransportMode): Promise<void> {
  const effective = await call('simulator_transport_set', { mode });
  if (effective === 'auto' || effective === 'network' || effective === 'usb') runtimeTransportMode = effective;
  localStorage.setItem(SIMULATOR_TRANSPORT_KEY, mode);
}

export async function getSimulatorNetworkTarget(): Promise<string | null> {
  return call('simulator_network_target_get');
}

export async function initializeSimulatorTransport(): Promise<void> {
  if (!isTauri) return;
  const effective = await call('simulator_transport_set', { mode: getSimulatorTransportMode() });
  if (effective === 'auto' || effective === 'network' || effective === 'usb') runtimeTransportMode = effective;
  window.dispatchEvent(new Event('jsbsim-local-settings-changed'));
}

// ── Typed API functions ─────────────────────────────────────────────────────

export interface LocalSimulatorConfig {
  enabled: boolean; bundled: boolean; projectDirectory: string; buildDirectory: string; hilHost: string; hilPort: number;
}
export interface LocalSimulatorStatus {
  defaultModel?: string | null; defaultScript?: string | null;
  config: LocalSimulatorConfig; activeConfig?: LocalSimulatorConfig | null; active: boolean; restartRequired: boolean; running: boolean; ready: boolean;
  pid: number | null; exitCode: number | null; error: string | null; logs: string[];
  builtin?: { available: boolean; name: string; version: string | null; error: string | null } | null; px4Running?: boolean | null;
}
export async function getLocalSimulator(): Promise<LocalSimulatorStatus> { return call('local_sim_get'); }
export async function saveLocalSimulator(config: LocalSimulatorConfig): Promise<LocalSimulatorStatus> { return call('local_sim_save', { config }); }

export interface PlotJugglerStatus {
  running: boolean;
  ready: boolean;
  sent: number;
  received: number;
  dropped: number;
  lastPacketAgeMs: number | null;
  error: string | null;
  logPath: string | null;
  rateHz: number;
}
export async function startPlotJuggler(): Promise<PlotJugglerStatus> { return call('plotjuggler_start'); }
export interface LocalMcapLog { path: string; name: string; size: number; modified: number | null }
export async function pickPlotJugglerLog(): Promise<LocalMcapLog | null> { return call('plotjuggler_pick_log', { language: getLanguage() }); }
export async function listDownloadedMcapLogs(directory?: string): Promise<LocalMcapLog[]> { return call('plotjuggler_list_downloaded_logs', { directory }); }
export async function openPlotJugglerLog(path: string): Promise<string> { return call('plotjuggler_open_log', { path }); }
export function getPlotJugglerRate(): number {
  const saved = localStorage.getItem(PLOTJUGGLER_RATE_KEY);
  if (saved !== null) {
    const value = Number(saved);
    return Number.isInteger(value) && value >= 0 && value <= 200 ? value : 50;
  }
  // Older versions saved the former 0 Hz default even without user input.
  const previous = Number(localStorage.getItem(LEGACY_PLOTJUGGLER_RATE_KEY));
  return Number.isInteger(previous) && previous > 0 && previous <= 200 ? previous : 50;
}
export async function setPlotJugglerRate(rateHz: number): Promise<PlotJugglerStatus & { preferenceSaved: boolean }> {
  if (!Number.isInteger(rateHz) || rateHz < 0 || rateHz > 200) {
    throw new Error(uiText("PlotJuggler 发送频率须为 0～200 Hz 的整数。", "Plot Juggler must send an integer number of 0 to 200 Hz."));
  }
  const status = await call('plotjuggler_set_rate', { rateHz });
  const preferenceSaved = tryStoreLocalText(PLOTJUGGLER_RATE_KEY, String(rateHz));
  if (preferenceSaved) {
    try { localStorage.removeItem(LEGACY_PLOTJUGGLER_RATE_KEY); } catch { /* The applied rate remains valid. */ }
  }
  return { ...status, preferenceSaved };
}

// Local serial/network assistant; separate from simulator transport.
export interface LocalSerialPort { path: string; label: string }
export interface LocalSerialConfig {
  path: string; baudRate: number; dataBits: number; parity: 'none' | 'even' | 'odd';
  stopBits: number; flowControl: 'none' | 'software' | 'hardware';
}
export interface LocalNetworkConfig {
  mode: 'tcpClient' | 'tcpServer' | 'udp';
  host: string; port: number; localHost: string; localPort: number;
}
export type LocalSerialEvent =
  | { kind: 'data'; sessionId: number; direction: 'rx' | 'tx'; timeMs: number; elapsedUs: number; bytes: number[]; peer?: string; streamId?: number; datagram?: boolean }
  | { kind: 'endpoint'; sessionId: number; localAddr: string; peerAddr: string | null }
  | { kind: 'status'; sessionId: number; connected: boolean; recording: boolean; error: string | null }
  | { kind: 'replayDone'; sessionId: number; records: number };

export async function localSerialListPorts(): Promise<LocalSerialPort[]> { return call('serial_assistant_list_ports'); }
export async function localSerialOpen(config: LocalSerialConfig, onEvent: (event: LocalSerialEvent) => void): Promise<{ sessionId: number; path: string }> {
  const { Channel } = await import('@tauri-apps/api/core');
  const channel = new Channel<LocalSerialEvent>();
  channel.onmessage = onEvent;
  return call('serial_assistant_open', { config, onEvent: channel });
}
export async function localNetworkOpen(config: LocalNetworkConfig, onEvent: (event: LocalSerialEvent) => void): Promise<{ sessionId: number; path: string }> {
  const { Channel } = await import('@tauri-apps/api/core');
  const channel = new Channel<LocalSerialEvent>();
  channel.onmessage = onEvent;
  return call('serial_assistant_network_open', { config, onEvent: channel });
}
export async function localSerialClose(sessionId: number): Promise<void> { return call('serial_assistant_close', { sessionId }); }
export async function localSerialWrite(sessionId: number, bytes: number[]): Promise<number> { return call('serial_assistant_write', { sessionId, bytes }); }
export async function localSerialRecordStart(sessionId: number, path: string): Promise<void> { return call('serial_assistant_record_start', { sessionId, path }); }
export async function localSerialRecordStop(sessionId: number): Promise<void> { return call('serial_assistant_record_stop', { sessionId }); }
export async function localSerialSetDtr(sessionId: number, value: boolean): Promise<void> { return call('serial_assistant_set_dtr', { sessionId, value }); }
export async function localSerialSetRts(sessionId: number, value: boolean): Promise<void> { return call('serial_assistant_set_rts', { sessionId, value }); }
export async function localSerialPickCapture(save: boolean): Promise<string | null> { return call('serial_assistant_pick_capture', { save, language: getLanguage() }); }
export async function localSerialReplay(path: string, onEvent: (event: LocalSerialEvent) => void): Promise<number> {
  const { Channel } = await import('@tauri-apps/api/core');
  const channel = new Channel<LocalSerialEvent>();
  channel.onmessage = onEvent;
  return call('serial_assistant_replay', { path, onEvent: channel });
}
export async function localSerialExport(kind: 'binary' | 'csv' | 'json', bytes: number[]): Promise<string | null> {
  return call('serial_assistant_export', { kind, bytes, language: getLanguage() });
}

export interface ReferenceFile {
  name: string;
  xml: string;
  /** User-confirmed import classification for package-only XML files. */
  category?: 'initialization' | 'model-config' | 'system' | 'engine' | 'companion';
}

export async function selectModelImport(directory: boolean): Promise<{
  directory: string; mainFile: string | null; files: Array<{ name: string; xml: string }>;
  assets: Array<{ name: string; size: number }>;
} | null> {
  const preferenceKey = 'jsbsim-last-model-import-directory';
  const initialDirectory = localStorage.getItem(preferenceKey);
  const selected = await call('select_model_import', { directory, initialDirectory, language: getLanguage() });
  if (selected?.directory) localStorage.setItem(preferenceKey, selected.directory);
  return selected;
}

export async function generateXml(data: any): Promise<string> {
  const result = await call('generate_xml', { data });
  if (result.error) throw new Error(result.error);
  return result.xml;
}

export async function parseXml(xml: string, files?: ReferenceFile[], sourceName = 'model.xml'): Promise<any> {
  validateXmlSource(xml, sourceName);
  for (const file of files || []) validateXmlSource(file.xml, file.name);
  const result = await call('parse_xml', { xml, files: files || null, sourceName });
  if (result.error) throw new Error(result.error);
  return result;
}

export async function getJsbsimFiles(): Promise<any> {
  return call('get_jsbsim_files');
}

export async function generateSubfile(fileType: string, name: string, params: any): Promise<string> {
  const request = { type: fileType, name, params };
  const result = await call('generate_subfile', { req: request });
  if (result.error) throw new Error(result.error);
  return result.xml;
}

export async function parseSubfile(xml: string, fileType: string): Promise<any> {
  const request = { xml, fileType };
  const result = await call('parse_subfile', { req: request });
  if (result.error) throw new Error(result.error);
  return result;
}

export async function saveProject(filename: string, data: any, opened?:string): Promise<{ path?: string }> {
  let result: any;
  if (isTauri) {
    await ensureTauri();
    result = await tauriInvoke('save_project', { filename, data, opened });
  } else {
    result = await call('save_project', { filename, ...data });
  }
  if (result.error) throw new Error(result.error);
  return result;
}

export async function getProjectPath(filename: string): Promise<string> {
  const result = await call('get_project_path', { filename });
  if (result.error) throw new Error(result.error);
  return result.path || filename;
}

export async function loadProject(filename: string): Promise<any> {
  const result = await call('load_project', { filename });
  if (result.error) throw new Error(result.error);
  return result;
}

export async function pickProject(): Promise<any> {
  return call('pick_project',{language:getLanguage()});
}

export async function projectExists(filename:string):Promise<boolean> {
  return !!(await call('get_project_path',{filename})).exists;
}

export async function listProjects(): Promise<string[]> {
  return call('list_projects');
}

export async function generateAircraft(data: any): Promise<string> {
  const result = await call('generate_aircraft', { data });
  if (result.error) throw new Error(result.error);
  return result.xml;
}

export async function getAircraftLibrary(): Promise<any[]> {
  const result = await call('get_aircraft_library');
  return result.library || [];
}

let modelReadSequence = 0;
async function readAircraft(command: 'load_aircraft' | 'get_aircraft_type' | 'open_user_model', aircraftId: string, signal?: AbortSignal, options?: Record<string, string | undefined>): Promise<any> {
  if (signal?.aborted) throw new DOMException('已取消加载', 'AbortError');
  const requestId = `model-${Date.now()}-${++modelReadSequence}-${Math.random().toString(36).slice(2)}`;
  const cancel = () => {
    // Cancel the backend too: ignoring a late result leaves FTP/NSH work
    // queued, so another load can otherwise stall until the app restarts.
    void call('cancel_aircraft_load', { requestId }).catch(error => console.warn('取消后台模型读取失败', error));
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const result = await call(command, { ...options, aircraftId, requestId });
    if (signal?.aborted) throw new DOMException('已取消加载', 'AbortError');
    // Tauri commands throw on Err, but check for error field just in case
    if (result && typeof result === 'object' && 'error' in result && result.error) {
      throw new Error(result.error);
    }
    return result;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

export function loadAircraft(aircraftId: string, signal?: AbortSignal): Promise<any> {
  return readAircraft('load_aircraft', aircraftId, signal);
}

export function openUserModel(model: string, name: string, source: string | undefined, key: string | undefined, signal: AbortSignal) {
  return readAircraft('open_user_model', model, signal, { model, name, source, key });
}

export async function missingUserModelFiles(model: string, paths: string[]): Promise<Set<string>> {
  return new Set(await call('missing_user_model_files', { model, paths }));
}

export async function deleteUserModelFiles(key: string): Promise<void> {
  await call('delete_user_model', { key });
}

export async function saveUserModelFiles(key: string, model: string, name: string, files: Record<string, string>): Promise<void> {
  await call('save_user_model', { key, model, name, files });
}

export interface CheckedEditorModel {
  workshopFiles?: Record<string, string>;
  status: 'cached' | 'updated' | 'loaded' | 'offline' | 'workshop';
  data: any;
  fingerprint: string;
  revision: ModelRevision | null;
  serial: string | null;
  pwm: string | null;
  environment: string | null;
  changed: string[];
  downloaded: string[];
}

export async function openCheckedEditorModel(model: string): Promise<CheckedEditorModel | null> {
  const requestId = `editor-${Date.now()}-${++modelReadSequence}-${Math.random().toString(36).slice(2)}`;
  const result = await call('open_checked_editor_model', { model, requestId });
  return result?.status && result.status !== 'unsupported' ? result : null;
}

export async function openWorkshopSlot(model: string, files?: Record<string, string>): Promise<CheckedEditorModel | null> {
  return call('open_workshop_slot', { model, files: files ?? null });
}

export function getAircraftType(aircraftId: string, signal: AbortSignal): Promise<string | null> {
  return readAircraft('get_aircraft_type', aircraftId, signal);
}

export async function sendControl(override: boolean, channels: number[]): Promise<void> {
  await call('send_control', { msg: { override, channels } });
}

export async function getSimStatus(): Promise<{ connected: boolean; latest: any }> {
  return call('get_sim_status');
}

export async function parseDataflow(xml: string, files?: ReferenceFile[]): Promise<any> {
  const result = await call('parse_dataflow', { xml, files: files || null });
  if (typeof result === 'string') throw new Error(result);
  return result;
}

// ── JSBSim Simulation Control ───────────────────────────────────────────────

export async function simStart(options: { script?: string; model?: string; network?: import('./hilEndpoints').HilEndpoints | { usbPort: number } }): Promise<any> {
  return call('sim_start', options);
}

export async function simStop(): Promise<any> {
  return call('sim_stop');
}

export async function nshExecute(command: string): Promise<string> {
  return call('nsh_execute', { command });
}

export async function listSimulatorUsbSerialPorts(): Promise<Set<string> | null> {
  // The completion marker distinguishes an empty directory listing from a
  // command error or a truncated reply. This only reads the board's devfs.
  const marker = 'JSBSIM_USB_PORTS_END';
  const output = await nshExecute(`if ls /dev; then echo ${marker}; fi`);
  const lines = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r/g, '').split('\n').map(line => line.trim());
  const first = lines.indexOf('/dev:');
  const last = lines.indexOf(marker, first + 1);
  if (first < 0 || last <= first) return null;
  return new Set(lines.slice(first + 1, last).filter(line => /^ttyACM\d+$/.test(line)).map(line => `/dev/${line}`));
}

export async function syncSimulatorIdleUsbPorts(ports: number[]): Promise<void> {
  await call('px4_router_sync_idle_usb', { ports });
}

export type SimConsoleRead =
  | { transport: 'usb'; data: number[]; next: number; lost: boolean }
  | { transport: 'network'; host: string; snapshot: string };

export async function simConsoleRead(cursor: number): Promise<SimConsoleRead> {
  return call('sim_console_read', { cursor });
}

export interface SimulatorNetworkInterface {
  name: string;
  address: string;
  netmask: string;
  gateway: string;
  linkState?: 'running' | 'disconnected' | 'disabled' | null;
  linkSpeedMbps?: number | null;
}

export async function readSimulatorNetwork(): Promise<SimulatorNetworkInterface[]> {
  return call('sim_network_read');
}

export async function setSimulatorNetwork(config: SimulatorNetworkInterface): Promise<SimulatorNetworkInterface & { transport: 'usb' | 'network' }> {
  return call('sim_network_set', {
    name: config.name, address: config.address.trim(), netmask: config.netmask.trim(), gateway: config.gateway.trim(),
  });
}

export async function simPause(): Promise<any> {
  return call('sim_pause');
}

export async function simResume(): Promise<any> {
  return call('sim_resume');
}

export async function simRestart(): Promise<any> {
  return call('sim_restart');
}

export interface FlightControllerStatus {
  network_configured?: boolean;
  network_connected?: boolean;
  network_peer?: string;
  network_local_port?: number;
  usb_connected: boolean;
  device_path?: string;
  heartbeat_alive: boolean;
  heartbeat_count: number;
  heartbeat_age_ms: number;
  actuator_rate_available?: boolean;
  actuator_rate_hz?: number;
  armed: boolean;
  autopilot: number;
  vehicle_type: number;
  base_mode: number;
  custom_mode: number;
  board_id_available?: boolean;
  board_id?: number;
  vendor_name?: string;
  model_name?: string;
  usb_info_available?: boolean;
  usb_vendor_id?: number;
  usb_product_id?: number;
  usb_product?: string;
  status_stale?: boolean;
  status_age_ms?: number;
}

export interface FdmWindowStats {
  averageMs: number;
  maxMs: number;
  samples: number;
  sequence?: number | null;
  coreMs?: number | null;
  ioMs?: number | null;
  captureMs?: number | null;
  workMs?: number | null;
  periodMs?: number | null;
  realtimeFactor?: number | null;
  overruns?: number | null;
  windowMs?: number | null;
}

interface InstanceFdmStatus {
  ageMs: number;
  state: string;
  model: string;
  treeGeneration?: number | null;
  timestamp?: number | null;
  fdmRunMs?: number | null;
  fdmWindow?: FdmWindowStats | null;
}

export interface McapStatus {
  recording: boolean;
  stopping: boolean;
  writing: boolean;
  writeFailed: boolean;
  bufferFull: boolean;
  recordedBytes: number;
  writtenBytes: number;
  bufferCapacityBytes?: number;
  writeThresholdBytes?: number;
  bufferUsedBytes?: number;
  bufferPeakBytes?: number;
  recycledBytes?: number;
}

export async function simGetStatus(instanceId?: string): Promise<{ running: boolean; paused?: boolean; stopped?: boolean; state?: string; script?: string; model?: string; external?: boolean; local?: boolean; connected?: boolean; packets?: number; taskAlive?: boolean; cpu?: number; cpuCores?: number[]; healthAgeMs?: number | null; temperatures?: { cpuC: number | null; ssdC: number | null } | null; memory?: { total: number; used: number; free: number; percent: number }; network?: { name: string; rxBytes: number; txBytes: number }[]; fdmRunMs?: number; fdmWindow?: FdmWindowStats; instanceFdm?: InstanceFdmStatus | null; simulationDt?: number; flightController?: FlightControllerStatus | null; flightControllers?: Record<string, FlightControllerStatus>; mcap?: McapStatus | null }> {
  return call('sim_status', instanceId ? { instanceId } : undefined);
}

export interface SimInstanceSummary {
  instance_id: string;
  age_ms?: number;
  model?: string;
  state?: string;
  error?: string;
  timestamp?: number;
  tree_generation?: number;
  fdm_run_ms?: number | null;
  realtime_factor?: number;
  altitude_m?: number;
  latitude_deg?: number;
  longitude_deg?: number;
  roll_deg?: number;
  pitch_deg?: number;
  yaw_deg?: number;
  airspeed_mps?: number;
  groundspeed_mps?: number;
  properties?: Record<string, number>;
  property_count?: number;
}

export async function simInstanceSnapshot(instanceId: string): Promise<SimInstanceSummary | null> {
  return call('sim_instance_snapshot', { instanceId });
}

export async function simListInstances(): Promise<SimInstanceSummary[]> {
  const instances = await call('sim_list_instances');
  return Array.isArray(instances) ? instances : [];
}

export interface SimInstanceFieldValues {
  instance_id: string;
  values: Record<string, number>;
}

export async function simInstanceFields(paths: string[]): Promise<SimInstanceFieldValues[]> {
  return call('sim_instance_fields', { paths });
}

export type JveGuard = {simulator: string; model: string};
export type JveRunResult = {
  model: string; compiled: boolean; host: string | null;
  report: { steps: number; dt: number; joints?: number; mass_kg?: number; loop_m?: number; pitch_deg?: number };
};
export async function runJve(path: string, active: string, host: string | null): Promise<JveRunResult> {
  if (host && host !== '127.0.0.1' && !isRemoteUploadEnabled())
    throw Error(uiText('请在本地配置中开启“允许写入仿真机模型”。', 'Enable simulator model writes in Local Settings.'));
  return call('jve_run', { path, active, host });
}

export async function simInstanceControl(options: {
  expectedJve?: JveGuard;
  instanceId: string;
  action: 'start' | 'stop' | 'pause' | 'resume';
  expectedHil?: { simulator: string; sessionId: number; hardwareUid: string };
  model?: string;
  host?: string;
  port?: number;
  initial?: import('./fleetModelGroups').FleetInitialPose;
  network?: import('./hilEndpoints').HilEndpoints | { usbPort: number } | { modelPorts: true };
}): Promise<{ instance_id: string; action: string; sent: boolean }> {
  return call('sim_instance_control', options);
}

export async function simListTests(): Promise<any[]> {
  const result = await call('sim_list_tests');
  return result.tests || [];
}

export async function simListModels(): Promise<any[]> {
  const result = await call('sim_list_models');
  return result.models || [];
}

export async function ftpDownloadModel(model: string): Promise<{ model: string; xml: string; source: string }> {
  return call('ftp_download_model', { model });
}

export async function ftpDownloadXml(path: string): Promise<{ path: string; content: string; source: string }> {
  return call('ftp_download_xml', { path });
}

export async function ftpListSystems(): Promise<string[]> {
  const result = await call('ftp_list_systems');
  if (Array.isArray(result.files) && typeof result.files[0] === 'string') return result.files;
  return (result.files || []).map((file: any) => String(file.path || '').replace(/^systems\//, ''));
}

export async function listRemoteXmlParent(parent: string): Promise<{ exists: boolean; files: string[] }> {
  const result = await call('ftp_list_xml_parent', { parent });
  return { exists: result.exists === true, files: (result.files || []).map((file: unknown) => String(file)) };
}

async function remoteXmlOrNew(parent: string, name: string, loadRemote: () => Promise<string>): Promise<string | null> {
  const listing = await listRemoteXmlParent(parent);
  if (!listing.exists || !listing.files.some(entry => entry.toLowerCase() === name.toLowerCase())) return null;
  return loadRemote();
}

export async function ftpListEngines(): Promise<string[]> {
  const result = await call('ftp_list_engines');
  return (result.engines || result.files || []).map((file: any) => String(file.path || file).replace(/^engine\//, ''));
}

export interface RemoteLogFile {
  name: string;
  size?: number | null;
  modified?: string | null;
}

export interface RemoteMcapInfo {
  profile: string;
  library: string;
  compression: string;
  startNs: number;
  endNs: number;
  chunkCount: number;
  messageCount: number | null;
  channels: Array<{ topic: string; encoding: string; messageCount: number | null }>;
  statisticsSource: 'summary' | 'chunk-scan';
}

export async function ftpLogInfo(file: string): Promise<RemoteMcapInfo> {
  return call('ftp_log_info', { file });
}

export async function ftpListLogs(): Promise<RemoteLogFile[]> {
  const result = await call('ftp_list_logs');
  return (result.files || []).map((file: any) => typeof file === 'string'
    ? { name: file, size: null, modified: null }
    : { name: String(file.name || ''), size: typeof file.size === 'number' ? file.size : null, modified: file.modified || null });
}

export async function ftpDownloadLog(file: string, directory?: string, expectedSize?: number | null, forViewing = true): Promise<{ file: string; path: string; size: number; hasMcapMarkers: boolean }> {
  return call('ftp_download_log', { file, directory, expectedSize, forViewing });
}

export async function listenLogDownloadProgress(callback: (progress: { file: string; bytes: number }) => void): Promise<() => void> {
  if (!isTauri) return () => {};
  await ensureTauri();
  return tauriListen('ftp-log-download-progress', (event: any) => callback(event.payload));
}

export async function simSyncTime(thresholdSecs: number): Promise<{ checked: boolean; synchronized: boolean; differenceSeconds?: number | null }> {
  return call('sim_sync_time', { thresholdSecs });
}

export async function ftpDeleteLog(file: string): Promise<{ file: string; deleted: boolean }> {
  return call('ftp_delete_log', { file });
}

export async function ftpListEngineCatalog(): Promise<{ engines: string[]; propellers: string[] }> {
  const result = await call('ftp_list_engines');
  return {
    engines: (result.engines || []).map((file: any) => String(file.path || file).replace(/^engine\//, '')),
    propellers: (result.propellers || []).map((file: any) => String(file.path || file).replace(/^engine\//, '')),
  };
}

export async function ftpListDsdl(): Promise<string[]> {
  const result = await call('ftp_list_dsdl');
  return result.files || [];
}

export async function ftpDownloadDsdl(file: string): Promise<string> {
  const result = await call('ftp_download_dsdl', { file });
  return result.content || '';
}

function xmlChangePreview(remoteXml: string, localXml: string): string {
  const remoteLines = remoteXml.split('\n');
  const localLines = localXml.split('\n');
  const changes: string[] = [];
  let changedLines = 0;
  const total = Math.max(remoteLines.length, localLines.length);
  for (let index = 0; index < total; index++) {
    const before = remoteLines[index] ?? '';
    const after = localLines[index] ?? '';
    if (before === after) continue;
    changedLines++;
    if (changes.length < 24) {
      const line = index + 1;
      changes.push(`- ${line}: ${before.slice(0, 180)}`);
      changes.push(`+ ${line}: ${after.slice(0, 180)}`);
    }
  }
  const omitted = changedLines - changes.length / 2;
  return `${changes.join('\n')}${omitted > 0 ? `\n…另有 ${omitted} 行差异` : ''}`;
}

async function confirmRemoteXmlUpdate(path: string, localXml: string, loadRemote: () => Promise<string | null>, batchConfirmed = false): Promise<boolean> {
  if (!isRemoteUploadEnabled()) {
    throw new Error(uiText("仿真机 XML 上传已关闭，请先在“本地配置”中启用", "Simulator XML upload has been closed. Enable Local Configuration first"));
  }
  parseXmlSemantics(localXml);
  let remoteXml: string | null;
  try {
    remoteXml = await loadRemote();
  } catch (error: any) {
    throw new Error(uiText("无法读取仿真机原文件，不能比较变更，已禁止上传：{0}", "Unable to read original simulation files, no comparison, upload is prohibited: {0}", error?.message || error));
  }
  if (remoteXml === null) {
    if (batchConfirmed) return true;
    const confirmed = window.confirm(
      uiText("仿真机上尚无此 XML，将新建：\n/mnt/sdcard/jsbsim/{0}\n\n不会覆盖已有文件。确认创建吗？", "This XML does not exist on the Simulator, and will be created: /mnt/sdcard/jsbsim/{0} does not overwrite existing files. Confirm creation?", path)
    );
    if (!confirmed) throw new Error(uiText("用户取消新建 XML，仿真机文件未修改", "User cancels new XML, simulator file unmodified"));
    return true;
  }
  const comparison = compareXmlContent(remoteXml, localXml);
  if (comparison.error) throw new Error(uiText("{0}：{1}，已禁止上传", "{0}: {1}, is banned from uploading", path, comparison.error));
  if (comparison.equal) return false;
  if (batchConfirmed) return true;
  const preview = xmlChangePreview(comparison.left!.xml, comparison.right!.xml);
  const confirmed = window.confirm(
    uiText("即将更新仿真机 XML：\n/mnt/sdcard/jsbsim/{0}\n\n请比较以下语义变更（规范化行号）：\n\n{1}\n\n确认覆盖原文件吗？", "The simulator is about to be updated XML: /mnt/sdcard/jsbsim/{0}, compare the semantic changes (normative line numbers): {1} Confirm overwrite the original file?", path, preview)
  );
  if (!confirmed) throw new Error(uiText("用户取消 XML 更新，仿真机文件未修改", "User cancel XML update. Simulator file unmodified"));
  return true;
}

export async function ftpUploadFile(path: string, content: string, options?: { batchConfirmed?: boolean }): Promise<{ path: string; uploaded: boolean }> {
  const normalizedPath = String(path).replace(/^\/+|^jsbsim\//g, '');
  const shouldUpload = await confirmRemoteXmlUpdate(normalizedPath, content, async () => {
    const load = async () => (await ftpDownloadXml(normalizedPath)).content;
    const parts = normalizedPath.split('/');
    const filename = parts.pop() || '';
    const directory = parts.join('/');
    if (!filename || !/^(?:systems|engine|scripts|config\/models|aircraft\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*)$/.test(directory)) return load();
    return remoteXmlOrNew(directory, filename, load);
  }, options?.batchConfirmed);
  if (!shouldUpload) return { path: normalizedPath, uploaded: false };
  return call('ftp_upload_file', { path: normalizedPath, content });
}

export async function ftpUploadModelAssets(sourceDirectory: string, model: string, expectedFiles: string[]): Promise<{ files: string[] }> {
  return call('ftp_upload_model_assets', { sourceDirectory, model, expectedFiles });
}

export async function checkModelAssets(sourceDirectory: string, expectedFiles: string[]): Promise<void> {
  await call('check_model_assets', { sourceDirectory, expectedFiles });
}

export async function ftpDownloadScript(file: string): Promise<{ file: string; xml: string; source: string }> {
  return call('ftp_download_script', { file });
}

export async function ftpUploadModel(model: string, xml: string, options?: { batchConfirmed?: boolean }): Promise<{ model: string; uploaded: boolean }> {
  const modelName = String(model).replace(/^aircraft\//, '').replace(/\/.*$/, '');
  const path = `aircraft/${modelName}/${modelName}.xml`;
  const shouldUpload = await confirmRemoteXmlUpdate(path, xml, async () => {
    return remoteXmlOrNew(`aircraft/${modelName}`, `${modelName}.xml`, async () => (await ftpDownloadModel(modelName)).xml);
  }, options?.batchConfirmed);
  if (!shouldUpload) return { model: modelName, uploaded: false };
  return call('ftp_upload_model', { model: modelName, xml });
}

export async function ftpDownloadSimConfig(path: string): Promise<{ path: string; content: string }> {
  return call('ftp_download_sim_config', { path });
}

export async function readInstanceSupply(instance: number): Promise<number | null> {
  return call('read_instance_supply', { instance });
}

export async function writeInstanceSupply(instance: number, voltage: number | null): Promise<void> {
  return call('write_instance_supply', { instance, voltage });
}

export async function ftpUploadSimConfig(path: string, content: string, modelBatch = false, note?: string): Promise<{ path: string; saved: boolean; revision?: ModelRevision | null }> {
  const result = await call('ftp_upload_sim_config', { path, content, modelBatch, note });
  if (result.revision) announceModelCommit();
  return result;
}

export interface ModelRevision {
  id: string;
  number: number | null;
  createdAtMs: number;
}

export interface ModelVersionPreview {
  note: string;
  count: number;
  token: string;
  changes: { path: string; current: string | null; target: string | null }[];
}

export const MODEL_COMMIT_NOTE_LIMIT = 160;
export const MODEL_COMMIT_EVENT = 'jsbsim-model-versions-changed';

function announceModelCommit() {
  window.dispatchEvent(new Event(MODEL_COMMIT_EVENT));
}

export function listVersionedModels(): Promise<string[]> {
  return call('model_versions_models');
}

export function listModelVersions(model: string): Promise<ModelRevision[]> {
  return call('model_versions_list', { model });
}

export function modelVersionCatalog(): Promise<Record<string, ModelRevision>> {
  return call('model_versions_catalog');
}

export async function captureModelVersion(model: string, paths: string[], note: string,
                                          phase: 'before' | 'saved' | 'manual' = 'manual', verified?: Record<string, string>): Promise<ModelRevision> {
  if (!isRemoteUploadEnabled()) throw new Error(uiText("请在本地配置中开启“允许写入仿真机模型”。", "Enable simulator model writes in Local Settings."));
  const revision = await call('model_versions_capture', { model, paths, note, phase, verified });
  if (phase !== 'before') announceModelCommit();
  return revision;
}

export function readSimulatorEditorLayout(model: string): Promise<string | null> {
  return call('model_editor_layout_read', { model });
}

export async function saveSimulatorEditorLayout(model: string, paths: string[], content: string, expected: string | null, note: string): Promise<ModelRevision> {
  if (!isRemoteUploadEnabled()) throw new Error(uiText("请在本地配置中开启“允许写入仿真机模型”。", "Enable simulator model writes in Local Settings."));
  const revision = await call('model_editor_layout_save', { model, paths, content, expected, note });
  announceModelCommit();
  return revision;
}

export interface ModelParameterSets {
  document: ModelParameterDocument;
  token: string;
  revision: ModelRevision | null;
}

export function readModelParameterSets(model: string): Promise<ModelParameterSets> {
  return call('model_parameter_sets_read', { model });
}

export async function saveModelParameterSets(document: ModelParameterDocument, expected: string, note: string): Promise<ModelParameterSets> {
  if (!isRemoteUploadEnabled()) throw new Error(uiText("请在本地配置中开启“允许写入仿真机模型”。", "Enable simulator model writes in Local Settings."));
  const saved = await call('model_parameter_sets_save', { model: document.model, document, expected, note });
  announceModelCommit();
  return saved;
}

export function readModelVersionNote(model: string, id: string): Promise<string> {
  return call('model_versions_note', { model, id });
}

export function previewModelVersion(model: string, id: string): Promise<ModelVersionPreview> {
  return call('model_versions_preview', { model, id });
}

export async function restoreModelVersion(model: string, id: string, token: string): Promise<{ count: number; revision: ModelRevision | null }> {
  if (!isRemoteUploadEnabled()) throw new Error(uiText("请在本地配置中开启“允许写入仿真机模型”。", "Enable simulator model writes in Local Settings."));
  const result = await call('model_versions_restore', { model, id, token });
  if (result.revision) announceModelCommit();
  return result;
}

export interface SimulatorVersion {
  product?: string;
  version?: string;
  firmware?: string;
  jsbsim?: string;
  aviation_library?: string;
  build_time?: string;
  git_short_hash?: string;
  schema?: number;
  [key: string]: unknown;
}

export async function ftpGetSimulatorVersion(): Promise<SimulatorVersion> {
  const result = await call('ftp_get_simulator_version');
  return result.version || {};
}

export interface UsbFileStatus {
  connected: boolean;
  identity?: string | null;
  vid: number;
  pid: number;
}

export interface UsbFileEntry {
  name: string;
  directory: boolean;
  size: number;
  modified?: number | null;
}

export interface UsbStorageUsage {
  volume: 'sd' | 'data';
  mountPath: string;
  totalBytes: number | null;
  usedBytes: number | null;
  availableBytes: number | null;
}

export async function usbFileStorage(): Promise<UsbStorageUsage[]> {
  return call('usb_file_storage');
}

export async function usbFileStatus(): Promise<UsbFileStatus> {
  return call('usb_file_status');
}

export async function usbFilePing(): Promise<{ identity: string; source: string }> {
  return call('usb_file_ping');
}

export async function usbFileDirectory(path: string): Promise<{ files: UsbFileEntry[]; skipped: number; source?: string }> {
  const result = await call('usb_file_list', { path });
  return { files: result.files || [], skipped: result.skipped ?? 0, source: result.source };
}

export async function usbFileList(path: string): Promise<UsbFileEntry[]> {
  return (await usbFileDirectory(path)).files;
}

export async function usbFileListWithModified(path: string): Promise<UsbFileEntry[]> {
  const result = await call('usb_file_list_with_modified', { path });
  return result.files || [];
}

export async function usbFileRead(path: string): Promise<Uint8Array> {
  const result = await call('usb_file_read', { path });
  return Uint8Array.from(result.bytes || []);
}

export async function usbFileWrite(path: string, bytes: Uint8Array | number[]): Promise<void> {
  await call('usb_file_write', { path, bytes: Array.from(bytes) });
}

export async function usbFileDelete(path: string): Promise<void> {
  await call('usb_file_delete', { path });
}

export async function usbFileDeleteDirectory(path: string): Promise<void> {
  await call('usb_file_delete_directory', { path });
}

export async function usbFileMkdir(path: string): Promise<void> {
  await call('usb_file_mkdir', { path });
}

export async function usbFileTransfer(source: string, destination: string, moveSource: boolean): Promise<void> {
  await call('usb_file_transfer', { source, destination, moveSource });
}

export async function usbFileDownload(path: string, directory: string): Promise<{ localPath: string; size: number }> {
  return call('usb_file_download', { path, directory });
}

export interface UsbEditorSession {
  id: string;
  remotePath: string;
  localPath: string;
  application: string;
  modified: boolean;
  localError: string | null;
}

export interface UsbBuiltInDocument {
  path: string;
  content: string;
  size: number;
  checksum: number;
}

export async function usbFileOpenBuiltIn(path: string): Promise<UsbBuiltInDocument> {
  return call('usb_file_open_builtin', { path });
}

export async function usbFileSaveBuiltIn(document: UsbBuiltInDocument, content: string): Promise<{ changed: boolean; size: number; checksum: number }> {
  return call('usb_file_save_builtin', {
    path: document.path, content, expectedSize: document.size, expectedChecksum: document.checksum,
  });
}

export async function usbFileOpenEditor(path: string, directory: string): Promise<UsbEditorSession | null> {
  return call('usb_file_open_editor', { path, directory, language: getLanguage() });
}

export async function usbFileEditSessions(): Promise<UsbEditorSession[]> {
  return call('usb_file_edit_sessions');
}

export async function usbFileSaveEditor(id: string): Promise<{ changed: boolean; size: number }> {
  return call('usb_file_save_editor', { id });
}

export async function usbFileFinishEditor(id: string): Promise<void> {
  await call('usb_file_finish_editor', { id });
}

export async function usbFileUploadLocal(directory: string, previousPath?: string): Promise<{ localPath: string; remotePath: string; size: number } | null> {
  return call('usb_file_upload_local', { directory, previousPath: previousPath || null, language: getLanguage() });
}

export interface UsbFolderUploadResult {
  localPath: string;
  remotePath: string;
  files: number;
  directories: number;
  bytes: number;
  skipped: number;
  overwritten: number;
}

export async function usbFileUploadFolder(directory: string, previousPath?: string): Promise<UsbFolderUploadResult | null> {
  return call('usb_file_upload_folder', { directory, previousPath: previousPath || null, language: getLanguage() });
}

export async function listenUsbFolderUploadProgress(callback: (progress: {
  path: string; completedFiles: number; totalFiles: number;
}) => void): Promise<() => void> {
  if (!isTauri) return () => {};
  await ensureTauri();
  return tauriListen('usb-folder-upload-progress', (event: any) => callback(event.payload));
}

export interface FirmwareInfo {
  target: string;
  storage: string;
  source: string;
  path: string;
  boot: string;
  activeSlot?: string;
  standbySlot?: string;
  rebootToken?: number;
}

export async function firmwareReboot(token: number): Promise<void> {
  await call('firmware_reboot', { token });
}

export async function firmwareRollback(): Promise<{rebootRequired: boolean}> {
  return call('firmware_rollback', {});
}

export async function firmwareInfo(): Promise<FirmwareInfo> {
  return call('firmware_info', {});
}

export interface FirmwareStageResult {
  fileName: string;
  path: string;
  size: number;
  crc32: number;
  staged: boolean;
  source: string;
}

export interface FirmwareApplyResult {
  path: string;
  installed: boolean;
  verification: string;
  rebootRequired: boolean;
  rebootToken?: number;
  source: string;
}

export interface FirmwareProgress {
  stage: 'upload' | 'write' | 'verify';
  completed: number;
  total: number;
}

export interface FirmwareSelection {
  path: string;
  name: string;
  size: number;
}

export async function selectFirmwareFile(): Promise<FirmwareSelection | null> {
  const preferenceKey = 'jsbsim-last-firmware-path';
  const previousPath = localStorage.getItem(preferenceKey);
  const selected = await call('select_firmware_file', { previousPath, language: getLanguage() }) as FirmwareSelection | null;
  if (selected?.path) localStorage.setItem(preferenceKey, selected.path);
  return selected;
}

export async function firmwareStageFile(path: string): Promise<FirmwareStageResult> {
  return call('firmware_stage_file', { path });
}

export async function firmwareStage(fileName: string, bytes: Uint8Array): Promise<FirmwareStageResult> {
  return call('firmware_stage', { fileName, bytes: Array.from(bytes) });
}

export async function firmwareApply(expectedSize: number, expectedCrc32: number): Promise<FirmwareApplyResult> {
  return call('firmware_apply', { expectedSize, expectedCrc32 });
}

// ── Tauri event listeners (for telemetry) ───────────────────────────────────

type EventCallback = (payload: any) => void;
let unlistenFns: (() => void)[] = [];

export async function listenSimProcessStatus(callback: EventCallback): Promise<() => void> {
  if (!isTauri) return () => {};
  await ensureTauri();
  const unlisten = await tauriListen('sim-process-status', (event: any) => {
    callback(event.payload);
  });
  unlistenFns.push(unlisten);
  return unlisten;
}

export async function listenFirmwareProgress(callback: (progress: FirmwareProgress) => void): Promise<() => void> {
  if (!isTauri) return () => {};
  await ensureTauri();
  const unlisten = await tauriListen('firmware-progress', (event: any) => callback(event.payload as FirmwareProgress));
  unlistenFns.push(unlisten);
  return unlisten;
}

export async function listenJsbsimLog(callback: EventCallback): Promise<() => void> {
  if (!isTauri) return () => {};
  await ensureTauri();
  const unlisten = await tauriListen('jsbsim-log', (event: any) => callback(event.payload));
  unlistenFns.push(unlisten);
  return unlisten;
}

export async function listenTelemetry(callback: EventCallback, retainForGlobalCleanup = true): Promise<() => void> {
  if (!isTauri) return () => {};
  await ensureTauri();
  const unlisten = await tauriListen('telemetry', (event: any) => {
    callback(event.payload);
  });
  if (retainForGlobalCleanup) unlistenFns.push(unlisten);
  return unlisten;
}

export async function listenSceneFrames(callback: (frames: Record<string, unknown>[]) => void): Promise<() => void> {
  if (!isTauri) return () => {};
  await ensureTauri();
  // This listener owns its cleanup; avoid retaining closed scene windows globally.
  return tauriListen('scene-frames', (event: any) => {
    if (Array.isArray(event.payload)) callback(event.payload);
  });
}

export async function listenSimInstances(callback: (items: SimInstanceSummary[]) => void): Promise<() => void> {
  if (!isTauri) return () => {};
  await ensureTauri();
  const unlisten = await tauriListen('sim-instances', (event: any) => {
    if (Array.isArray(event.payload)) callback(event.payload as SimInstanceSummary[]);
  });
  unlistenFns.push(unlisten);
  return unlisten;
}

export async function listenSimStatus(callback: EventCallback): Promise<() => void> {
  if (!isTauri) return () => {};
  await ensureTauri();
  const unlisten = await tauriListen('sim-status', (event: any) => {
    callback(event.payload);
  });
  unlistenFns.push(unlisten);
  return unlisten;
}

export function removeAllListeners() {
  for (const fn of unlistenFns) {
    fn();
  }
  unlistenFns = [];
}

export interface TelemetryRecordingStatus {
  recording: boolean;
  path?: string | null;
  written: number;
  dropped: number;
  error?: string | null;
}
export async function telemetryRecordStart(directory?: string): Promise<TelemetryRecordingStatus> {
  return call('telemetry_record_start', { directory: directory ?? null });
}
export async function telemetryRecordStop(): Promise<TelemetryRecordingStatus> {
  return call('telemetry_record_stop');
}
export async function telemetryRecordStatus(): Promise<TelemetryRecordingStatus> {
  return call('telemetry_record_status');
}

export async function simMonitorSubscribe(instanceId: number, revision: number, keys: string[]): Promise<void> {
  if (!isTauri) return;
  await call('sim_monitor_subscribe', { instanceId, revision, keys });
}

export async function simMonitorSnapshot(instanceId: string): Promise<any> {
  return call('sim_monitor_snapshot', { instanceId });
}
