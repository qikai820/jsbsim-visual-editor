import { parseXmlDocument } from '../utils/xmlDelta';
import { readRemoteBaseline } from '../utils/modelChanges';
import { useFlowStore } from '../store/flowStore';
import FloatInput from './FloatInput';
import WindProfileEditor from './WindProfileEditor';
import { profileFromEnvironment, windProfileEdits, windProfileError, type WindProfile } from '../sim/windProfile';
import { withoutAutomaticRuntimeTuning } from '../sim/runtimeTuningOrigin';
import { environmentEdits, environmentFields, projectModelNames } from '../sim/runtimeParameters';
import { submitRuntimeEdits, useRuntimeTuningStore, refreshRuntimeSnapshot, runtimeTuningNotice } from '../store/runtimeTuningStore';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { firmwareRollback, firmwareInfo, type FirmwareInfo, firmwareApply, firmwareReboot, firmwareStage, firmwareStageFile, selectFirmwareFile, isTauri, saveUserModelFiles, ftpDownloadModel, listRemoteXmlParent, ftpDownloadSimConfig, ftpUploadSimConfig, MODEL_COMMIT_NOTE_LIMIT, simInstanceSnapshot, ftpGetSimulatorVersion, listenFirmwareProgress, getPlotJugglerRate, setPlotJugglerRate, readSimulatorNetwork, setSimulatorNetwork, SimulatorVersion, type FirmwareSelection, type SimulatorNetworkInterface } from '../utils/tauriApi';
import { useLanguage } from '../i18n';
import { useSimSocket } from '../sim/useSimSocket';
import { fleetSlotIds, modelGeocentricToGpsLatitude } from '../utils/fleetModelGroups';
import { cacheLocalText, tryStoreLocalText } from '../utils/browserCache';
import { FleetHilOverrideFields, FleetInitialOverrideFields, useFleetInstanceOverrides, type FleetOverrideProps } from './FleetInstanceOverrides';
import { FleetInstancePowerFields, useFleetInstancePower } from './FleetInstancePower';
import './MultiSimPanel.css';
import './SixDof.css';

const systemPages = { 系统设置: ['仿真机网口', 'Simulator Ethernet'], 全局默认: ['全局默认', 'Global Defaults'],
  固件升级: ['固件与版本', 'Firmware & Versions'], 本机转发: ['PlotJuggler 转发', 'PlotJuggler Forwarding'] } as const;
const overridePages = { 初始覆盖: ['初始位置与姿态', 'Initial Position & Attitude'],
  HIL覆盖: ['HIL 输入与输出', 'HIL Input & Output'], 供电: ['供电', 'Power Supply'] } as const;
const modelPages = { 初始状态: ['模型初始状态', 'Model Initial State'], 运行与时间: ['运行与时间', 'Runtime & Time'],
  数值积分: ['六自由度模型', '6-DOF Model'], 环境模型: ['环境模型', 'Environment'],
  MCAP日志: ['MCAP 日志', 'MCAP Logging'], 性能与安全: ['性能与安全', 'Performance & Safety'] } as const;
type SystemPage = keyof typeof systemPages;
type InstancePage = keyof typeof overridePages | keyof typeof modelPages;
type VariableCategory = 'attitude' | 'position' | 'inertia' | 'controls' | 'propulsion' | 'environment' | 'simulation' | 'other';
const categoryOrder: VariableCategory[] = ['attitude', 'position', 'inertia', 'controls', 'propulsion', 'environment', 'simulation', 'other'];
const variableCategory = (path: string): VariableCategory => {
  const value = path.replace(/^\/+/, '').toLowerCase();
  if (/^(attitude|aero|aerodynamics|orientation)\//.test(value)) return 'attitude';
  if (/^(position|velocities|velocity|navigation|gps)\//.test(value)) return 'position';
  if (/^(accelerations|inertia|rates|imu)\//.test(value)) return 'inertia';
  if (/^(fcs|controls|gear|flight-control)\//.test(value)) return 'controls';
  if (/^(propulsion|engine|engines|thruster|thrusters)\//.test(value)) return 'propulsion';
  if (/^(atmosphere|environment|weather|wind)\//.test(value)) return 'environment';
  if (/^(simulation|metrics|jsbsim)\//.test(value)) return 'simulation';
  return 'other';
};
const defaultPreflightRebootTimeout = 10;
const defaultDisplayRate = 25;
const globalPath = 'config/global.json';
const networkPorts = ['eth0', 'eth1'] as const;
const networkKeys = ['address', 'netmask', 'gateway'] as const;
type NetworkKey = typeof networkKeys[number];
type NetworkEdits = Partial<Pick<SimulatorNetworkInterface, NetworkKey>>;

const validPreflightTimeout = (seconds: unknown): seconds is number =>
  typeof seconds === 'number' && Number.isInteger(seconds) && seconds >= 0 && seconds <= 0xffffffff;
const validDisplayRate = (rate: unknown): rate is number =>
  typeof rate === 'number' && Number.isInteger(rate) && rate >= 1 && rate <= 100;
const defaults = {
  version: 1,
  runtime: { dt: 0.002, iterationsPerCycle: 1, catchupIterations: 4, realtimeFactor: 1, endBehavior: 'stop' },
  integrators: { rotationalRate: 1, translationalRate: 3, rotationalPosition: 1, translationalPosition: 4 },
  initial: { latitudeDeg: 0, longitudeDeg: 0, altitudeM: 0, rollDeg: 0, pitchDeg: 0, yawDeg: 0, airspeedMps: 0, trim: false },
  environment: { pressureSlPsf: 2116.22, temperatureBiasR: 0, relativeHumidityPct: 0, windNorthFps: 0, windEastFps: 0, windDownFps: 0, turbulenceType: 0, turbulenceWindspeed20ftFps: 0, turbulenceSeverity: 0 },
  mcap: { enabled: true, rateHz: 50, backgroundRateHz: 50, directory: '/mnt/sdcard/LOG', maxFileMb: 512, maxDurationMin: 60, queueDepth: 1024, bufferMb: 8, writeThresholdMb: 6, minFreeMb: 128, selectedVariables: [] as string[], criticalVariables: [] as string[] },
  safety: { cpuCore: 0, taskPriority: 120, stackKb: 256, fdmTimeoutMs: 4, cpuWarningPercent: 90, ramWarningPercent: 85, nanCheck: true, faultAction: 'stop' },
  diagnostics: { usbDebugPrint: false },
};

const merge = (source: any) => ({
  ...defaults, ...source,
  runtime: { ...defaults.runtime, ...source?.runtime },
  integrators: { ...defaults.integrators, ...source?.integrators },
  initial: { ...defaults.initial, ...source?.initial },
  environment: { ...defaults.environment, ...source?.environment },
  mcap: { ...defaults.mcap, ...source?.mcap,
    writeThresholdMb: source?.mcap?.writeThresholdMb ?? Math.min(defaults.mcap.writeThresholdMb,
      (source?.mcap?.bufferMb ?? defaults.mcap.bufferMb) - 1 / 16) },
  safety: { ...defaults.safety, ...source?.safety },
  diagnostics: { ...defaults.diagnostics, ...source?.diagnostics },
});

type SimulatorDefaults = {
  latitudeDeg: number; longitudeDeg: number; altitudeM: number; terrainAltitudeM: number;
  displayRateHz: number; preflightRebootTimeoutSec: number;
};
const readSimulatorDefaults = (source: any): SimulatorDefaults => {
  const initial = source?.initial || {};
  const altitudeM = Number(initial.altitudeM ?? 0);
  const latitude = Number(initial.latitudeDeg ?? 0);
  return { latitudeDeg: initial.latitudeKind === 'geodetic' ? latitude : modelGeocentricToGpsLatitude(latitude, altitudeM),
    longitudeDeg: Number(initial.longitudeDeg ?? 0), altitudeM,
    terrainAltitudeM: Number(initial.terrainAltitudeM ?? 0),
    displayRateHz: validDisplayRate(source?.runtime?.displayRateHz) ? source.runtime.displayRateHz : defaultDisplayRate,
    preflightRebootTimeoutSec: validPreflightTimeout(source?.safety?.preflightRebootTimeoutSec)
      ? source.safety.preflightRebootTimeoutSec : defaultPreflightRebootTimeout };
};

function NumberField({ label, value, onChange, unit, step = 1, min, max, disabled, commit = false }: any) {
  return <label className="sim-config-field"><span>{label}</span><div>{commit ? <FloatInput value={value} onValueChange={onChange} /> : <input type="number" value={value} step={step} min={min} max={max} disabled={disabled} onChange={e => onChange(Number(e.target.value))} />}{unit && <em>{unit}</em>}</div></label>;
}
function SimulationRateField({ dt, label, onChange }: { dt: number; label: string; onChange: (dt: number) => void }) {
  const rate = Number.isFinite(dt) && dt > 0 ? Math.round(1 / dt) : 0;
  const [draft, setDraft] = useState(String(rate));
  useEffect(() => setDraft(String(rate)), [dt, rate]);
  return <label className="sim-config-field"><span>{label}</span><div><input type="text" inputMode="numeric" value={draft} onChange={e => {
    const value = e.target.value;
    if (!/^\d*$/.test(value)) return;
    setDraft(value);
    const hz = Number(value);
    if (Number.isSafeInteger(hz) && hz >= 2 && hz <= 99999) onChange(1 / hz);
  }} onBlur={() => setDraft(String(rate))} /><em>Hz</em></div></label>;
}
function SelectField({ label, value, onChange, children }: any) {
  return <label className="sim-config-field"><span>{label}</span><select value={value} onChange={e => onChange(e.target.value)}>{children}</select></label>;
}
type Vector3 = [number, number, number];
type DynamicsConfig = {
  backend: 'jsbsim' | 'mujoco' | 'combined';
  model?: string;
  substeps?: number;
  fixed_base?: boolean;
  aircraft?: string;
  physics?: string;
  attachments?: {type: string; model: string; position_m?: Vector3}[];
  table_height_m?: number;
  payload?: {mass_kg: number; size_m?: Vector3; position_m?: Vector3};
};

// Normalize for display and validation only. Unrelated saves preserve the source.
function solverView(value?: DynamicsConfig): DynamicsConfig | undefined {
  if (!value) return;
  const d = {...value};
  if (String(d.backend) === 'bullet') d.backend = 'mujoco';
  if (d.physics === 'bullet') d.physics = 'mujoco';
  return d;
}
function dynamicsError(raw: DynamicsConfig | undefined, model: string, zh: boolean) {
  const d = solverView(raw);
  if (d === undefined || d?.backend === 'jsbsim') return;
  const combined = d?.backend === 'combined';
  const mount = d?.attachments?.[0];
  if (!combined && d?.backend !== 'mujoco')
    return zh ? '请选择动力学后端。' : 'Choose a dynamics backend.';
  if (combined && ((d.attachments !== undefined && (!Array.isArray(d.attachments) ||
    d.attachments.length > 1 || (d.attachments.length === 1 && mount?.type !== 'manipulator'))) ||
    (d.aircraft !== undefined && d.aircraft !== model) || (d.physics !== undefined && d.physics !== 'mujoco')))
    return zh ? '组合模式需使用当前机型和 MuJoCo，最多挂载一个机械臂。' : 'Combined mode supports the current aircraft, MuJoCo and up to one manipulator.';
  const file = (combined ? mount?.model : d.model) ?? '';
  if ((!combined || mount) && (!/^[A-Za-z0-9_.-]+\.urdf$/.test(file) || file.includes('..')))
    return zh ? '请输入机型目录内的 URDF 文件名，例如 arm.urdf。' : 'Enter a local URDF filename such as arm.urdf.';
  if (combined && mount && isWholeRobot(model, mount.model))
    return zh ? 'W6 的整机 URDF 已包含机身质量，不能再次作为机械臂挂载。' : 'The full W6 URDF includes the chassis mass and cannot serve as an arm attachment.';
  const steps = d.substeps ?? 2;
  if (!Number.isInteger(steps) || steps < 1 || steps > 8)
    return zh ? '物理子步数须为 1 至 8 的整数。' : 'Physics substeps must be an integer from 1 to 8.';
  const vector = (v?: Vector3) => v === undefined || Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  if (combined && !vector(mount?.position_m) || !vector(d.payload?.position_m) || !vector(d.payload?.size_m) ||
      d.payload?.size_m?.some(n => n <= 0) || d.payload && (!Number.isFinite(d.payload.mass_kg) || d.payload.mass_kg < 0) ||
      !Number.isFinite(d.table_height_m ?? 0) || (d.table_height_m ?? 0) < 0)
    return zh ? '请检查安装位置、载荷质量、尺寸和桌面高度。' : 'Check the mount, payload mass and size, and table height.';
}

// JSON uses three profiles for two integrators. Both MuJoCo profiles
// advance the full state in MuJoCo. Only combined takes loads from JSBSim.
function isWholeRobot(model: string, file?: string) {
  return /^WorkshopW6(?:_\d\d)?$/i.test(model) && file?.toLowerCase() === 'w6.urdf';
}

function DynamicsFields({ value, model, isZh, onChange, original }: {
  value?: DynamicsConfig; original?: DynamicsConfig; model: string; isZh: boolean;
  onChange: (value?: DynamicsConfig) => void;
}) {
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const d = solverView(value) ?? { backend: 'jsbsim' };
  const combined = d.backend === 'combined';
  const selected = combined || d.backend === 'mujoco' ? 'mujoco' : 'jsbsim';
  const attachment = d.attachments?.[0];
  const armDraft = useRef({ type: 'manipulator', model: 'arm.urdf', position_m: [0, 0, .1] as Vector3 });
  const offset = attachment?.position_m ?? [0, 0, 0];
  const update = (change: Partial<DynamicsConfig>) => onChange({ ...d, ...change });
  const drafts = useRef<Partial<Record<DynamicsConfig['backend'],DynamicsConfig>>>({});
  const lastMuJoCo = useRef<'combined'|'mujoco'>(d.backend === 'mujoco' || (d.backend === 'jsbsim' && d.model && !d.aircraft) ? 'mujoco' : 'combined');
  const choose = (backend: DynamicsConfig['backend']) => {
    if (backend === d.backend) return;
    drafts.current[d.backend] = value ?? d;
    if (backend !== 'jsbsim') lastMuJoCo.current = backend;
    if (backend === 'jsbsim') {
      // Returning to an implicit default must not manufacture a config edit.
      // For an existing robot keep its definition dormant and reversible.
      onChange(original && {...original, backend});
      return;
    }
    const saved = drafts.current[backend];
    if (saved) { onChange(saved); return; }
    if (backend === 'combined') update({backend, aircraft: model, physics: 'mujoco', attachments: d.attachments ?? []});
    else update({backend, model: d.model ?? ''});
  };
  const group = useId();
  return <>
    <fieldset className="sim-solver-choice">
      <legend>{tr('六自由度求解器','6-DOF solver')}</legend>
      <div>
        {(['jsbsim','mujoco'] as const).map(solver => <label key={solver} className={selected === solver ? 'chosen' : ''}>
          <input type="radio" name={group} value={solver} checked={selected === solver}
            onChange={() => choose(solver === 'jsbsim' ? 'jsbsim' : lastMuJoCo.current)} />
          <span><b>{solver === 'jsbsim' ? 'JSBSim' : 'MuJoCo'}</b>
            <small>{solver === 'jsbsim' ? tr('机体运动与起落架接地','Aircraft motion and landing gear')
              : tr('刚体运动、关节与碰撞','Rigid bodies, joints and collisions')}</small>
          </span>
        </label>)}
      </div>
    </fieldset>
    {selected === 'jsbsim' && !!(original?.model || original?.attachments?.length) && <p className="sim-solver-warning" role="status">
      {tr('切换到 JSBSim 后，URDF 关节和碰撞将停用。无 HIL 通道的机器人将无法按独立 MuJoCo 模式启动。','JSBSim disables URDF joints and collisions. A robot with no HIL channels loses its standalone MuJoCo startup.')}
    </p>}
    {selected === 'mujoco' && <div className="sim-config-grid">
      <SelectField label={tr('MuJoCo 工作模式', 'MuJoCo mode')} value={d.backend} onChange={choose}>
        <option value="mujoco">{tr('独立机器人 · URDF', 'Standalone robot · URDF')}</option>
        <option value="combined">{tr('联合仿真 · JSBSim 气动与推进', 'Combined · JSBSim flight loads')}</option>
      </SelectField>
      <NumberField label={tr('每步物理子步数', 'Physics substeps')} value={d.substeps ?? 2} min={1} max={8}
        onChange={(substeps: number) => update({substeps})} />
      {combined && <label className="sim-config-check">
        <input type="checkbox" checked={!!attachment} onChange={e => {
          if (attachment) armDraft.current = {...attachment, position_m: offset};
          update({attachments: e.target.checked ? [armDraft.current] : []});
        }} />{tr('挂载机械臂', 'Attach manipulator')}
      </label>}
      {(!combined || attachment) && <label className="sim-config-field"><span>{tr('URDF 文件名', 'URDF filename')}</span>
        <div><input placeholder={tr('机型目录内的 .urdf 文件','Local .urdf filename')} value={(combined ? attachment?.model : d.model) ?? ''} onChange={e => {
          const file = e.target.value;
          update(combined && attachment ? {attachments: [{...attachment, model: file}]} : {model: file});
        }} /></div>
      </label>}
      {combined && attachment && [tr('安装位置 X 向前', 'Mount X forward'),tr('安装位置 Y 向右', 'Mount Y right'),tr('安装位置 Z 向下', 'Mount Z down')].map((label, i) =>
        <NumberField key={i} label={label} value={offset[i]} unit="m" step={.01} commit
          onChange={(v: number) => {
            const position: Vector3 = [...offset];
            position[i] = v;
            update({attachments: [{...attachment, position_m: position}]});
          }} />)}
      {!combined && <label className="sim-config-check"><input type="checkbox" checked={d.fixed_base ?? false}
            onChange={e => update({fixed_base: e.target.checked})} />{tr('固定基座', 'Fixed base')}</label>}
      <NumberField label={tr('桌面高度，0 为地面', 'Table height, 0 for ground')} unit="m" min={0} step={.01}
        value={d.table_height_m ?? 0} onChange={(table_height_m: number) => update({table_height_m})} />
      <NumberField label={tr('抓取物质量，0 为空载', 'Payload mass, 0 for unloaded')} unit="g" min={0} step={50}
        value={(d.payload?.mass_kg ?? 0)*1000}
        onChange={(grams: number) => update({payload: {...d.payload, mass_kg: grams/1000}})} />
    </div>}
    {combined && isWholeRobot(model, d.model) && <p className="sim-solver-warning" role="status">
      {tr('联合模式使用 XML 的裸机质量。W6 整机应选独立机器人模式，才能保留左右轮关节。','Combined mode uses the bare aircraft mass from XML. Select standalone robot to keep both W6 wheel joints.')}
    </p>}
    {selected === 'mujoco' && <p style={{marginTop: 14}}>{!combined ? tr(
      'MuJoCo 从整机 URDF 读取质量、惯量与关节。机型目录须包含所选文件，仿真机须启用 MuJoCo。',
      'MuJoCo reads mass, inertia and joints from the complete robot URDF. The model directory must contain the file and the simulator must support MuJoCo.') : !attachment ? tr(
      '裸机使用机型 XML 的质量和惯量，无需 URDF。仿真机需启用 MuJoCo。请从空中启动，当前接地使用简化碰撞体。',
      'Bare aircraft use mass and inertia from the aircraft XML. Enable MuJoCo and start airborne. Ground contacts use simplified geometry.') : tr(
      '仿真机需启用 MuJoCo。将 URDF 放入机型目录，按桌面高度设置初始离地高度。安装位置相对裸机重心。',
      'Enable MuJoCo on the simulator and place the URDF in the aircraft folder. Adjust the starting height for the table. Mount offsets are relative to the bare aircraft CG.')}</p>}
  </>;
}

const integratorOptions = (isZh: boolean) => <>{[['0',isZh?'冻结':'Freeze'],['1',isZh?'矩形欧拉':'Rectangular Euler'],['2',isZh?'梯形':'Trapezoidal'],['3','Adams–Bashforth 2'],['4','Adams–Bashforth 3'],['5','Adams–Bashforth 4']].map(([v,n]) => <option key={v} value={v}>{n}</option>)}</>;

const formatBuildTime = (value: string | undefined, isZh: boolean) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const locale = isZh ? 'zh-CN' : 'en-US';
  const localTime = date.toLocaleString(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  });
  const zone = new Intl.DateTimeFormat(locale, { timeZoneName: 'short' })
    .formatToParts(date).find(part => part.type === 'timeZoneName')?.value;
  return zone ? `${localTime} ${zone}` : localTime;
};

export default function SimulationConfigDialog({ model, instanceId, slots, initialInstancePage, onSelectInstance, onClose, ...fleet }: FleetOverrideProps & {
  model: string; instanceId: string; slots: Record<string, string>;
  initialInstancePage?: InstancePage; allowUsb?: boolean;
  onSelectInstance: (id: string) => void | Promise<void>; onClose: () => void;
}) {
  const { isZh } = useLanguage();
  const { telemetry, connected } = useSimSocket();
  const windTuning = useRuntimeTuningStore();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const safeModel = (model || 'default').replace(/[^a-zA-Z0-9_.-]/g, '_');
  const variableCacheKey = `jsbsim-mcap-variables:${safeModel}`;
  const path = `config/models/${safeModel}.json`;
  const mainFile = useFlowStore(state => state.xmlFiles.find(file =>
    file.category === 'main' && file.path === `aircraft/${safeModel}/${safeModel}.xml`));
  const copy = mainFile?.userModel;
  const localOnly = !!copy && !readRemoteBaseline(safeModel);
  const [scope, setScope] = useState<'system' | 'instance'>(model ? 'instance' : 'system');
  const [systemPage, setSystemPage] = useState<SystemPage>('系统设置');
  const [instancePage, setInstancePage] = useState<InstancePage>(initialInstancePage ?? '初始覆盖');
  const tab = scope === 'system' ? systemPage : instancePage;
  const initialPage = tab === '初始覆盖';
  const hilPage = tab === 'HIL覆盖';
  const powerPage = tab === '供电';
  const overridePage = initialPage || hilPage || powerPage;
  const modelPage = scope === 'instance' && !overridePage;
  const scopeId = useId();
  const overrides = useFleetInstanceOverrides({ ...fleet, model, instanceId,
    loadInitial: initialPage, loadHil: hilPage });
  const power = useFleetInstancePower(instanceId, connected && !!model);
  const [networkInterfaces, setNetworkInterfaces] = useState<SimulatorNetworkInterface[]>([]);
  const [networkEdits, setNetworkEdits] = useState<Record<string, NetworkEdits>>({});
  const [networkOperation, setNetworkOperation] = useState<'reading' | 'saving' | null>('reading');
  const [networkStatus, setNetworkStatus] = useState('');
  const networkReadInFlight = useRef(false);
  const networkLabels = { address: tr('IP 地址', 'IP address'), netmask: tr('子网掩码', 'Subnet mask'), gateway: tr('网关', 'Gateway') };
  const networkRows = networkPorts.map(name => {
    const actual = networkInterfaces.find(item => item.name === name);
    const draft = actual && { ...actual, ...networkEdits[name] };
    const dirty = !!actual && !!draft && networkKeys.some(key => draft[key].trim() !== actual[key]);
    return { name, actual, draft, dirty };
  });
  const networkChanges = networkRows.flatMap(({ draft, dirty }) => dirty && draft ? [draft] : []);
  const networkCanSave = !networkOperation && networkChanges.length > 0 &&
    networkChanges.every(draft => networkKeys.every(key => draft[key].trim()));
  const [config, setConfig] = useState<any>(defaults);
  const [baseline, setBaseline] = useState('');
  const rawConfig = useRef<Record<string, unknown>>({});
  const [solverSource, setSolverSource] = useState<{model: string; xml?: {backend: string; file: string}; failed?: boolean}>();
  const [loadError, setLoadError] = useState('');
  const [loadRetry, setLoadRetry] = useState(0);
  const [loadedModelPath, setLoadedModelPath] = useState('');
  const [switchingInstance, setSwitchingInstance] = useState(false);
  const [status, setStatus] = useState(tr('正在读取仿真机配置…', 'Reading simulator configuration…'));
  const [saving, setSaving] = useState(false);
  const [commitNote, setCommitNote] = useState('');
  const [globalDefaults, setGlobalDefaults] = useState<SimulatorDefaults | null>(null);
  const [savedGlobalDefaults, setSavedGlobalDefaults] = useState<SimulatorDefaults | null>(null);
  const globalEdited = JSON.stringify(globalDefaults) !== JSON.stringify(savedGlobalDefaults);
  const preflightTimeout = config.safety.preflightRebootTimeoutSec ?? savedGlobalDefaults?.preflightRebootTimeoutSec ?? defaultPreflightRebootTimeout;
  const displayRate = config.runtime.displayRateHz ?? savedGlobalDefaults?.displayRateHz ?? defaultDisplayRate;
  const [globalDefaultsMessage, setGlobalDefaultsMessage] = useState('');
  const [globalDefaultsSaving, setGlobalDefaultsSaving] = useState(false);
  const [globalDefaultsReading, setGlobalDefaultsReading] = useState(true);
  const [globalDefaultsRevision, setGlobalDefaultsRevision] = useState(0);
  const [plotRateInput, setPlotRateInput] = useState(() => String(getPlotJugglerRate()));
  const [plotRateApplied, setPlotRateApplied] = useState(() => getPlotJugglerRate());
  const [plotRateSaving, setPlotRateSaving] = useState(false);
  const [plotRateStatus, setPlotRateStatus] = useState('');
  const [simulatorVersion, setSimulatorVersion] = useState<SimulatorVersion | null>(null);
  const [versionStatus, setVersionStatus] = useState(tr('正在读取仿真机版本…', 'Reading simulator version…'));
  const [showVersionManager, setShowVersionManager] = useState(false);
  const [snapshotStatus, setSnapshotStatus] = useState('');
  const [firmwareFile, setFirmwareFile] = useState<File | FirmwareSelection | null>(null);
  const [firmwareUpdating, setFirmwareUpdating] = useState(false);
  const [showFirmwareReboot, setShowFirmwareReboot] = useState(false);
  const [firmwareRebootError, setFirmwareRebootError] = useState('');
  const rebootDialog = useRef<HTMLDialogElement>(null);
  const [firmwareStatus, setFirmwareStatus] = useState(tr('请选择 nuttx.bin 固件', 'Select a nuttx.bin firmware image'));
  const [firmwareUploadProgress, setFirmwareUploadProgress] = useState(0);
  const [firmwareInstallProgress, setFirmwareInstallProgress] = useState(0);
  const [firmwareInstallStage, setFirmwareInstallStage] = useState<'idle' | 'write' | 'verify' | 'success' | 'error'>('idle');
  const [versionSnapshots, setVersionSnapshots] = useState<Array<SimulatorVersion & { savedAt: string }>>(() => {
    try { const saved = JSON.parse(localStorage.getItem('jsbsim-simulator-version-snapshots') || '[]'); return Array.isArray(saved) ? saved : []; } catch { return []; }
  });
  const [variableFilter, setVariableFilter] = useState('');
  const [manualVariable, setManualVariable] = useState('');
  const [manualVariableError, setManualVariableError] = useState('');
  const [availableVariables, setAvailableVariables] = useState<string[]>(() => {
    try { const saved = JSON.parse(localStorage.getItem(variableCacheKey) || '[]'); return Array.isArray(saved) ? saved.filter(value => typeof value === 'string') : []; } catch { return []; }
  });
  const serialized = useMemo(() => JSON.stringify(config, null, 2), [config]);
  const modelReady = !!model && loadedModelPath === path && !switchingInstance;
  const originalConfig = useMemo(() => baseline ? JSON.parse(baseline) : defaults, [baseline]);
  const dynamicsChanged = JSON.stringify(config.dynamics) !== JSON.stringify(originalConfig.dynamics);
  const source = solverSource?.model === model ? solverSource : undefined;
  const modelEdited = modelReady && serialized !== (baseline || JSON.stringify(defaults, null, 2));
  const overrideEdited = initialPage ? overrides.initialEdited : hilPage ? overrides.hilEdited : power.edited;
  const operationInProgress = saving || firmwareUpdating || globalDefaultsSaving || plotRateSaving ||
    networkOperation === 'saving' || switchingInstance || power.saving;
  const set = (group: string, key: string, value: any) => {
    const fixed = group === 'environment' && ['windNorthFps', 'windEastFps', 'windDownFps'].includes(key) && config.environment.windProfile
      ? { ...config.environment.windProfile, active: 0 as const } : null;
    setConfig((current: any) => ({ ...current, [group]: { ...current[group], [key]: value, ...(fixed ? { windProfile: fixed } : {}) } }));
    if (group === 'environment') {
      const project = useFlowStore.getState();
      const node = project.nodes.find(node => node.data.componentType === 'environment');
      const field = environmentFields.find(([, configKey]) => configKey === key)?.[0];
      if (node && field && projectModelNames(project).includes(model)) project.updateNodeParams(node.id, { [field]: Number(value) });
      else submitRuntimeEdits([...(fixed ? windProfileEdits(fixed) : []), ...environmentEdits({ [key]: Number(value) })], [model], Number(instanceId));
    }
  };
  const changeWind = (profile: WindProfile) => {
    useRuntimeTuningStore.setState({
      ...runtimeTuningNotice('风场修改已保留，点击“应用风场”生效', 'Wind edits retained. Select Apply wind to activate.'),
      error: false,
    });
    setConfig((current: any) => ({ ...current, environment: { ...current.environment, windProfile: profile } }));
    const project = useFlowStore.getState();
    const node = project.nodes.find(node => node.data.componentType === 'environment');
    if (node && projectModelNames(project).includes(model))
      withoutAutomaticRuntimeTuning(() => project.updateNodeParams(node.id, { wind_profile: profile }));
  };
  const applyWind = async (profile: WindProfile) => {
    try {
      await refreshRuntimeSnapshot();
      const edits = windProfileEdits(profile);
      if (!profile.active) edits.push(...environmentEdits(config.environment).filter(edit => edit.key.startsWith('atmosphere/wind-')));
      submitRuntimeEdits(edits, [model], Number(instanceId));
    } catch (error) { useRuntimeTuningStore.setState({ ...runtimeTuningNotice(String(error)), error: true }); }
  };
  const selectedVariables: string[] = Array.isArray(config.mcap.selectedVariables) ? config.mcap.selectedVariables : [];
  const criticalVariables: string[] = Array.isArray(config.mcap.criticalVariables) ? config.mcap.criticalVariables : [];
  const toggleVariable = (path: string) => {
    if (selectedVariables.includes(path)) setConfig((current: any) => ({ ...current, mcap: { ...current.mcap, selectedVariables: selectedVariables.filter(item => item !== path), criticalVariables: criticalVariables.filter(item => item !== path) } }));
    else set('mcap', 'selectedVariables', [...selectedVariables, path]);
  };
  const toggleCriticalVariable = (path: string) => set('mcap', 'criticalVariables',
    criticalVariables.includes(path) ? criticalVariables.filter(item => item !== path) : [...criticalVariables, path]);
  const allVariables = useMemo(() => [...new Set([...availableVariables, ...selectedVariables])].sort((a, b) => a.localeCompare(b)), [availableVariables, selectedVariables]);
  const filteredVariables = useMemo(() => allVariables.filter(path => path.toLowerCase().includes(variableFilter.trim().toLowerCase())), [allVariables, variableFilter]);
  const variableGroups = useMemo(() => categoryOrder.map(category => ({ category, paths: filteredVariables.filter(path => variableCategory(path) === category) })).filter(group => group.paths.length > 0), [filteredVariables]);
  const categoryLabel = (category: VariableCategory) => ({
    attitude: tr('姿态与气动', 'Attitude & Aerodynamics'),
    position: tr('位置与速度', 'Position & Velocity'),
    inertia: tr('惯性与加速度', 'Inertia & Acceleration'),
    controls: tr('飞控与执行机构', 'FCS & Actuators'),
    propulsion: tr('推进系统', 'Propulsion'),
    environment: tr('环境', 'Environment'),
    simulation: tr('仿真与性能', 'Simulation & Performance'),
    other: tr('其他', 'Other'),
  } as Record<VariableCategory, string>)[category];
  const selectPaths = (paths: string[]) => set('mcap', 'selectedVariables', [...new Set([...selectedVariables, ...paths])]);
  const addManualVariable = () => {
    const path = `/${manualVariable.trim().replace(/^\/+/, '')}`;
    if (path === '/' || /\s/.test(path)) {
      setManualVariableError(tr('请输入有效的属性路径', 'Enter a valid property path'));
      return;
    }
    selectPaths([path]);
    setManualVariable('');
    setManualVariableError('');
  };

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(variableCacheKey) || '[]');
      setAvailableVariables(Array.isArray(saved) ? saved.filter(value => typeof value === 'string') : []);
    } catch { setAvailableVariables([]); }
  }, [variableCacheKey]);

  useEffect(() => {
    if (instanceId !== '01' || telemetry?.model !== model) return;
    const paths = Object.entries(telemetry)
      .filter(([path, value]) => path.startsWith('/') && typeof value === 'number' && Number.isFinite(value))
      .map(([path]) => path)
      .sort((a, b) => a.localeCompare(b));
    if (paths.length === 0) return;
    setAvailableVariables(previous => {
      if (previous.length === paths.length && previous.every((path, index) => path === paths[index])) return previous;
      cacheLocalText(variableCacheKey, JSON.stringify(paths));
      return paths;
    });
  }, [telemetry, model, instanceId, variableCacheKey]);

  useEffect(() => {
    if (!isTauri) return;
    let active = true;
    const refresh = () => { void simInstanceSnapshot(instanceId).then(snapshot => {
      if (!active || !snapshot || (snapshot.model && snapshot.model !== model)) return;
      const paths = Object.entries(snapshot.properties || {})
        .filter(([path, value]) => path.startsWith('/') && typeof value === 'number' && Number.isFinite(value))
        .map(([path]) => path.replace(/^\/\d{2}\/jsbsim\//, '/').replace(/^\/jsbsim\[\d+\]\//, '/'))
        .sort((a, b) => a.localeCompare(b));
      if (!paths.length) return;
      setAvailableVariables(previous => {
        if (previous.length === paths.length && previous.every((path, index) => path === paths[index])) return previous;
        cacheLocalText(variableCacheKey, JSON.stringify(paths));
        return paths;
      });
    }).catch(() => {}); };
    refresh();
    const timer = window.setInterval(refresh, 1500);
    return () => { active = false; window.clearInterval(timer); };
  }, [instanceId, model, variableCacheKey]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listenFirmwareProgress(progress => {
      const ratio = progress.total > 0 ? Math.min(1, progress.completed / progress.total) : 0;
      if (progress.stage === 'upload') {
        setFirmwareUploadProgress(Math.round(ratio * 100));
      } else if (progress.stage === 'write') {
        setFirmwareInstallStage('write');
        setFirmwareInstallProgress(Math.round(ratio * 50));
      } else {
        setFirmwareInstallStage('verify');
        setFirmwareInstallProgress(50 + Math.round(ratio * 50));
      }
    }).then(stop => { unlisten = stop; });
    return () => unlisten?.();
  }, []);

  useEffect(() => {
    let active = true;
    const draft = () => {
      const project = useFlowStore.getState();
      return projectModelNames(project).includes(model) ? project.nodes.find(node => node.data.componentType === 'environment')?.data.params.wind_profile : undefined;
    };
    setLoadedModelPath('');
    rawConfig.current = {};
    setSolverSource(undefined);
    setLoadError('');
    setCommitNote('');
    setVariableFilter('');
    setStatus(tr('正在读取仿真机配置…', 'Reading simulator configuration…'));
    if (!model) return;
    const request = localOnly ? Promise.resolve({ content: copy.config || '{}' }) :
      ftpDownloadSimConfig(path).catch(async (error) => {
        // Missing overrides inherit defaults. A failed read of an existing
        // robot must never offer to overwrite its backend with defaults.
        const parent = await listRemoteXmlParent('config/models');
        if (parent.exists && parent.files.some(file => file.toLowerCase() === (safeModel + '.json').toLowerCase()))
          throw error;
        return {content: '{}'};
      });
    request.then(result => {
      if (!active) return;
      const parsed = JSON.parse(result.content);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(path);
      rawConfig.current = parsed;
      const loaded = merge(parsed);
      setBaseline(JSON.stringify(loaded, null, 2));
      const profile = draft();
      setConfig(profile ? { ...loaded, environment: { ...loaded.environment, windProfile: profile } } : loaded);
      setLoadedModelPath(path);
      setStatus(localOnly ? tr('已读取本机用户模型配置', 'Loaded local user model settings') : tr('已从仿真机读取', 'Loaded from simulator'));
    }).catch(error => {
      if (!active) return;
      const message = tr('无法读取模型配置，已保留原文件。', 'Cannot load model settings. The original file is unchanged.');
      setLoadError(message + ' ' + String(error));
      setStatus(message);
    });
    return () => { active = false; };
  }, [path, model, localOnly, copy?.key, loadRetry]);

  // The firmware rejects simultaneous <urdf> and JSON dynamics declarations.
  // Inspect the actual model selected in this dialog, not another canvas.
  useEffect(() => {
    if (!modelReady || tab !== '数值积分' || source) return;
    let active = true;
    const read = localOnly ? Promise.resolve(mainFile?.currentXml ?? '') : ftpDownloadModel(model).then(r => r.xml);
    read.then(xml => {
      if (!active) return;
      const root = parseXmlDocument(xml).documentElement;
      if (root.tagName !== 'fdm_config') throw new Error('Unexpected model root');
      const binding = Array.from(root.children).find(c => c.tagName === 'urdf');
      setSolverSource({model, xml: binding ? {file: binding.getAttribute('file') ?? '',
        backend: binding.getAttribute('backend') ?? 'mujoco'} : undefined});
    }).catch(() => { if (active) setSolverSource({model, failed:true}); });
    return () => { active = false; };
  }, [modelReady, tab, source, model, localOnly, mainFile?.currentXml]);

  useEffect(() => {
    let active = true;
    setGlobalDefaultsReading(true);
    setGlobalDefaultsMessage(tr('正在读取全局默认…', 'Reading global defaults…'));
    ftpDownloadSimConfig(globalPath).then(result => {
      if (!active) return;
      const loaded = readSimulatorDefaults(JSON.parse(result.content));
      setGlobalDefaults(loaded); setSavedGlobalDefaults(loaded);
      setGlobalDefaultsMessage('');
    }).catch(error => {
      if (active) setGlobalDefaultsMessage(`${tr('读取失败', 'Read failed')}: ${error}`);
    }).finally(() => { if (active) setGlobalDefaultsReading(false); });
    return () => { active = false; };
  }, [globalDefaultsRevision]);

  const saveGlobalDefaults = async () => {
    if (!globalDefaults || !savedGlobalDefaults || !globalEdited || globalDefaultsSaving || globalDefaultsReading) return;
    const { displayRateHz, preflightRebootTimeoutSec, ...position } = globalDefaults;
    const { displayRateHz: previousRate, preflightRebootTimeoutSec: previousTimeout, ...previousPosition } = savedGlobalDefaults;
    const positionChanged = JSON.stringify(position) !== JSON.stringify(previousPosition);
    if (Object.values(position).some(value => !Number.isFinite(value)) ||
        Math.abs(position.latitudeDeg) > 90 || Math.abs(position.longitudeDeg) > 180) {
      setGlobalDefaultsMessage(tr('请输入有效的经纬度和海拔。', 'Enter valid coordinates and altitudes.')); return;
    }
    if (!validDisplayRate(displayRateHz) || !validPreflightTimeout(preflightRebootTimeoutSec)) {
      setGlobalDefaultsMessage(tr('显示频率须为 1～100 Hz，预检重启超时须为有效的非负整数秒。', 'Display rate must be 1–100 Hz and preflight timeout must be valid whole nonnegative seconds.'));
      return;
    }
    setGlobalDefaultsSaving(true);
    try {
      const current = JSON.parse((await ftpDownloadSimConfig(globalPath)).content);
      const next = { ...current, version: current.version ?? 1 };
      if (positionChanged) next.initial = { ...current.initial, ...position, positionConfigured: true, latitudeKind: 'geodetic' };
      if (displayRateHz !== previousRate) next.runtime = { ...current.runtime, displayRateHz };
      if (preflightRebootTimeoutSec !== previousTimeout) next.safety = { ...current.safety, preflightRebootTimeoutSec };
      await ftpUploadSimConfig(globalPath, JSON.stringify(next, null, 2));
      const readback = readSimulatorDefaults(JSON.parse((await ftpDownloadSimConfig(globalPath)).content));
      const { displayRateHz: verifiedRate, preflightRebootTimeoutSec: verifiedTimeout, ...verifiedPosition } = readback;
      if (positionChanged && JSON.stringify(verifiedPosition) !== JSON.stringify(position) ||
          displayRateHz !== previousRate && verifiedRate !== displayRateHz ||
          preflightRebootTimeoutSec !== previousTimeout && verifiedTimeout !== preflightRebootTimeoutSec) {
        throw Error(tr('保存回读不一致', 'Saved defaults do not match readback'));
      }
      setGlobalDefaults(readback);
      setSavedGlobalDefaults(readback);
      setGlobalDefaultsMessage(tr('已保存全局默认并回读校验。下次加载模型时生效。', 'Global defaults saved and verified. Applies on the next model load.'));
    } catch (error) { setGlobalDefaultsMessage(`${tr('保存失败，修改已保留', 'Save failed; edits retained')}: ${error}`); }
    finally { setGlobalDefaultsSaving(false); }
  };

  const refreshSimulatorVersion = async () => {
    setVersionStatus(tr('正在读取仿真机版本…', 'Reading simulator version…'));
    try {
      const version = await ftpGetSimulatorVersion();
      setSimulatorVersion(version);
      setVersionStatus(tr('已读取仿真机版本', 'Simulator version loaded'));
    } catch (error: any) {
      setSimulatorVersion(null);
      setVersionStatus(`${tr('读取失败', 'Read failed')}: ${error?.message || error}`);
    }
  };

  const saveVersionSnapshot = () => {
    if (!simulatorVersion) return;
    const next = [{ ...simulatorVersion, savedAt: new Date().toISOString() }, ...versionSnapshots].slice(0, 20);
    if (!tryStoreLocalText('jsbsim-simulator-version-snapshots', JSON.stringify(next))) {
      setSnapshotStatus(tr('未能保存快照：本机存储空间不足或不可用。', 'Snapshot not saved: local storage is full or unavailable.'));
      return;
    }
    setVersionSnapshots(next);
    setSnapshotStatus(tr('快照已保存到本机', 'Snapshot saved locally'));
  };

  const chooseFirmware = async () => {
    try {
      const selected = await selectFirmwareFile();
      if (!selected) return;
      setFirmwareFile(selected);
      setFirmwareUploadProgress(0);
      setFirmwareInstallProgress(0);
      setFirmwareInstallStage('idle');
      setFirmwareStatus(`${selected.name} · ${(selected.size / 1024 / 1024).toFixed(2)} MiB`);
    } catch (error: any) {
      setFirmwareStatus(`${tr('选择固件失败', 'Failed to select firmware')}: ${error?.message || error}`);
    }
  };

  const [firmwareTarget, setFirmwareTarget] = useState<FirmwareInfo | null>(null);
  const rebootToken = firmwareTarget?.rebootToken;
  const rebootRequired = tr('固件已写入并校验，重启仿真机后生效。', 'Firmware installed and verified. Reboot the simulator to activate it.');
  useEffect(() => {
    if (showFirmwareReboot && rebootToken) rebootDialog.current?.showModal();
  }, [showFirmwareReboot, rebootToken]);

  const openFirmwareReboot = () => {
    setFirmwareRebootError('');
    setShowFirmwareReboot(true);
  };

  const restartSimulator = async () => {
    if (!rebootToken || firmwareUpdating) return;
    setFirmwareUpdating(true);
    setFirmwareRebootError('');
    try {
      await firmwareReboot(rebootToken);
      setShowFirmwareReboot(false);
      setFirmwareTarget(null);
      setSimulatorVersion(null);
      setVersionStatus(tr('连接恢复后刷新版本', 'Refresh the version after reconnecting'));
      setFirmwareStatus(tr('已发送重启指令。连接恢复后，点击“刷新”确认固件版本。', 'Reboot command sent. Once the connection returns, click Refresh to check the firmware version.'));
    } catch (error) {
      setFirmwareRebootError(String(error));
    } finally {
      setFirmwareUpdating(false);
    }
  };

  useEffect(() => {
    if (tab !== '固件升级') return;
    let active = true;
    setFirmwareTarget(null);
    void firmwareInfo().then(info => {
      if (!active) return;
      setFirmwareTarget(info);
      if (info.rebootToken) setFirmwareStatus(rebootRequired);
    })
      .catch(error => { if (active) setFirmwareStatus(`${tr('无法读取升级通道', 'Upgrade service unavailable')}: ${error}`); });
    return () => { active = false; };
  }, [tab, rebootRequired]);

  const refreshFirmwareTarget = async () => {
    setFirmwareTarget(null);
    try {
      const info = await firmwareInfo();
      setFirmwareTarget(info);
      setFirmwareStatus(info.rebootToken ? rebootRequired : tr('已读取升级通道和槽位', 'Upgrade service and slots refreshed'));
    }
    catch (error) { setFirmwareStatus(`${tr('无法读取升级通道', 'Upgrade service unavailable')}: ${error}`); }
  };

  const rollbackFirmware = async () => {
    if (firmwareUpdating || firmwareTarget?.target !== 'rk3588') return;
    if (!window.confirm(tr('回退到保留的另一槽固件？重启仿真机后生效。', 'Switch to the retained firmware slot? Reboot the simulator to activate.'))) return;
    setFirmwareUpdating(true);
    try {
      await firmwareRollback();
      setFirmwareTarget(current => current && { ...current, rebootToken: undefined });
      setFirmwareStatus(tr('已选择上一固件，重启仿真机后生效', 'Previous firmware selected; reboot the simulator to activate'));
    } catch (error) { setFirmwareStatus(`${tr('回退失败', 'Rollback failed')}: ${error}`); }
    finally { setFirmwareUpdating(false); }
  };

  const updateFirmware = async () => {
    if (!firmwareFile || firmwareUpdating) return;
    if (!firmwareFile.name.toLowerCase().endsWith('.bin')) {
      setFirmwareStatus(tr('请选择 .bin 固件文件', 'Select a .bin firmware file'));
      return;
    }
    if (firmwareFile.size < 64 * 1024 || firmwareFile.size > 64 * 1024 * 1024) {
      setFirmwareStatus(tr('固件大小必须在 64 KiB 到 64 MiB 之间', 'Firmware size must be between 64 KiB and 64 MiB'));
      return;
    }
    setFirmwareUpdating(true);
    try {
      const target = await firmwareInfo();
      setFirmwareTarget(target);
      if (!window.confirm(tr(
        `即将升级仿真机固件：\n${firmwareFile.name}\n${(firmwareFile.size / 1024 / 1024).toFixed(2)} MiB\n\n文件将先完整上传并校验，再写入 ${target.storage} 并回读校验。写入期间请保持供电和连接。确认继续吗？`,
        `Upgrade simulator firmware?\n${firmwareFile.name}\n${(firmwareFile.size / 1024 / 1024).toFixed(2)} MiB\n\nThe complete file is uploaded and checked before installation and readback verification on ${target.storage}. Keep power and the connection stable.`
      ))) return;

      setFirmwareUploadProgress(0);
      setFirmwareInstallProgress(0);
      setFirmwareInstallStage('idle');
      setFirmwareStatus(target.source === 'usb-bulk' ? tr('正在通过 USB 上传固件…', 'Uploading firmware over USB…') : tr('正在通过网口上传固件…', 'Uploading firmware over Ethernet…'));
      const staged = 'path' in firmwareFile
        ? await firmwareStageFile(firmwareFile.path)
        : await firmwareStage(firmwareFile.name, new Uint8Array(await firmwareFile.arrayBuffer()));
      setFirmwareUploadProgress(100);
      setFirmwareInstallStage('write');
      setFirmwareStatus(tr(`上传完成，正在写入并回读校验 ${target.storage}…`, `Upload complete; writing and verifying ${target.storage}…`));
      setFirmwareTarget({ ...target, rebootToken: undefined });
      const result = await firmwareApply(staged.size, staged.crc32);
      if (!result.installed) throw new Error(tr('仿真机未确认固件安装成功', 'The simulator did not confirm installation'));
      setFirmwareInstallProgress(100);
      setFirmwareInstallStage('success');
      setFirmwareStatus(`${result.rebootRequired ? rebootRequired : tr('固件已写入并校验。', 'Firmware installed and verified.')} · ${result.verification}`);
      if (result.rebootRequired && result.rebootToken) {
        setFirmwareTarget({ ...target, rebootToken: result.rebootToken });
        openFirmwareReboot();
      }
    } catch (error: any) {
      setFirmwareInstallStage('error');
      setFirmwareStatus(`${tr('升级失败', 'Upgrade failed')}: ${error?.message || error}`);
    } finally {
      setFirmwareUpdating(false);
    }
  };

  useEffect(() => { void refreshSimulatorVersion(); }, []);

  const refreshNetwork = async () => {
    if (networkReadInFlight.current) return;
    networkReadInFlight.current = true;
    setNetworkOperation('reading');
    setNetworkStatus(tr('正在从仿真机回读网口…', 'Reading simulator interfaces…'));
    try {
      const interfaces = await readSimulatorNetwork();
      if (!Array.isArray(interfaces)) {
        throw new Error(tr('仿真机未返回网口列表。', 'The simulator did not return its interface list.'));
      }
      setNetworkInterfaces(interfaces);
      setNetworkEdits(current => {
        const next = { ...current };
        for (const actual of interfaces) {
          const edits = { ...current[actual.name] };
          for (const key of networkKeys) {
            if (edits[key]?.trim() === actual[key]) delete edits[key];
          }
          next[actual.name] = edits;
        }
        return next;
      });
      setNetworkStatus(tr('已从仿真机回读当前配置', 'Current configuration read from simulator'));
    } catch (error: any) {
      setNetworkStatus(`${tr('回读失败', 'Readback failed')}: ${error?.message || error}`);
    } finally {
      networkReadInFlight.current = false;
      setNetworkOperation(null);
    }
  };

  useEffect(() => {
    if (tab === '系统设置' && !networkStatus) void refreshNetwork();
  }, [tab, networkStatus]);

  const applyNetwork = async () => {
    if (!networkCanSave) return;
    const addresses = networkChanges.map(draft => `${draft.name} · ${draft.address.trim()}`).join('\n');
    if (!window.confirm(tr(
      `保存以下网口配置？修改 IP 后将重新连接并回读核对。\n\n${addresses}`,
      `Save these interface settings? The editor will reconnect and verify any IP changes.\n\n${addresses}`
    ))) return;
    setNetworkOperation('saving');
    const saved: string[] = [];
    let pendingPort = '';
    try {
      for (const draft of networkChanges) {
        pendingPort = draft.name;
        setNetworkStatus(tr(`正在保存并回读 ${draft.name}…`, `Saving and verifying ${draft.name}…`));
        const actual = await setSimulatorNetwork(draft);
        setNetworkInterfaces(current => current.map(item => item.name === actual.name ? actual : item));
        setNetworkEdits(current => ({ ...current, [actual.name]: {} }));
        const via = actual.transport === 'usb' ? 'USB' : tr('网口', 'Ethernet');
        saved.push(tr(`已通过 ${via} 保存并核对 ${actual.name}`, `Saved over ${via} and verified ${actual.name}`));
      }
      setNetworkStatus(saved.join(' · '));
    } catch (error: any) {
      setNetworkStatus([...saved, `${pendingPort} ${tr('保存失败，修改已保留', 'Save failed; edits retained')}: ${error?.message || error}`].join(' · '));
    } finally { setNetworkOperation(null); }
  };

  const save = async () => {
    if (!modelEdited || saving) return;
    if (dynamicsChanged && config.dynamics && (!source || source.failed || source.xml || config.urdf_world)) {
      setStatus(tr('请先在六自由度模型页核对 XML 的 URDF 引用。','Check the XML URDF binding on the 6-DOF Model page first.'));
      return;
    }
    const dynamicsIssue = dynamicsError(config.dynamics, model, isZh);
    if (dynamicsIssue) { setStatus(dynamicsIssue); return; }
    if (config.environment.windProfile) {
      const error = windProfileError(config.environment.windProfile, isZh);
      if (error) { setStatus(error); return; }
    }
    if (!validDisplayRate(displayRate)) {
      setStatus(tr('显示频率请输入 1～100 Hz 的整数。', 'Display rate must be an integer from 1 to 100 Hz.'));
      return;
    }
    if (!validPreflightTimeout(preflightTimeout)) {
      setStatus(tr('请输入有效的非负整数秒数，0 表示关闭预检超时重启。', 'Enter a valid nonnegative timeout in whole seconds. Use 0 to disable preflight reboots.'));
      return;
    }
    if (!Number.isFinite(config.mcap.writeThresholdMb) || config.mcap.writeThresholdMb < 1 / 16 ||
        config.mcap.writeThresholdMb > config.mcap.bufferMb - 1 / 16) {
      setStatus(tr('写入阈值至少为 0.0625 MiB，并须比日志缓存容量小至少 0.0625 MiB。',
        'Write threshold must be at least 0.0625 MiB and leave at least 0.0625 MiB of buffer space.'));
      return;
    }
    const changedGroups = [...Object.keys(defaults), 'dynamics', 'urdf_world'].filter(key => key !== 'version' &&
      JSON.stringify(config[key]) !== JSON.stringify(originalConfig[key]));
    // Solver-only saves must not turn inherited runtime, environment or MCAP
    // defaults into model overrides.
    const content = dynamicsChanged && changedGroups.length === 1
      ? JSON.stringify({...rawConfig.current, dynamics: config.dynamics}, null, 2) : serialized;
    if (localOnly) {
      if (!window.confirm(tr('保存到本机用户模型？配置将在模型同步时一并写入仿真机。', 'Save locally and include these settings in the next model sync?'))) return;
    } else if (!window.confirm(isZh
      ? `保存 ${safeModel} 的共享模型配置？\n${path}\n\n变更分组：${changedGroups.join('、') || '无'}\n同模型实例下次加载时使用这份配置。环境参数也可实时应用。`
      : `Save the shared configuration for ${safeModel}?\n${path}\n\nChanged groups: ${changedGroups.join(', ') || 'None'}\nInstances of this model use these settings on the next load. Environment settings also support live updates.`)) return;
    setSaving(true);
    setStatus(tr('正在写入仿真机模型库并回读校验…', 'Writing to the simulator library and verifying…'));
    try {
      const revision = localOnly ? null : (await ftpUploadSimConfig(path, content, false, commitNote.trim())).revision;
      if (copy) {
        const state = useFlowStore.getState();
        const name = state.aircraft.name;
        await saveUserModelFiles(copy.key, safeModel, name, { [path]: content });
        useFlowStore.setState(current => ({ xmlFiles: current.xmlFiles.map(file =>
          file.userModel?.key === copy.key ? { ...file, userModel: { ...file.userModel, config: content } } : file) }));
      }
      rawConfig.current = JSON.parse(content);
      setBaseline(serialized);
      if (localOnly) {
        setStatus(tr('已保存到本机用户模型，等待同步到仿真机', 'Saved locally, pending simulator sync'));
        return;
      }
      setCommitNote('');
      const saved = tr('已保存并回读校验', 'Saved and verified');
      const version = revision?.number ? ` · ${tr('已提交', 'Committed')} v${revision.number}` : '';
      setStatus(`${saved}${version}${tr('。环境实时应用结果见调参提示，其他配置重新加载后生效。', '. See live tuning status for environment edits. Reload to apply other settings.')}`);
    } catch (error: any) {
      setStatus(`${tr('保存失败，修改已保留', 'Save failed; edits retained')}: ${error?.message || error}`);
    } finally {
      setSaving(false);
    }
  };

  const applyPlotRate = async () => {
    if (plotRateSaving) return;
    const rate = Number(plotRateInput);
    if (plotRateInput.trim() === '' || !Number.isInteger(rate) || rate < 0 || rate > 200) {
      setPlotRateStatus(tr('请输入 0～200 的整数。', 'Enter an integer from 0 to 200.'));
      return;
    }
    setPlotRateSaving(true);
    try {
      const result = await setPlotJugglerRate(rate);
      setPlotRateApplied(rate);
      setPlotRateStatus(result.preferenceSaved
        ? tr('已应用并保存到本机。', 'Applied and saved locally.')
        : tr('已应用；本机存储空间不足或不可用，未保存此偏好。', 'Applied; preference not saved because local storage is full or unavailable.'));
    } catch (error) {
      setPlotRateStatus(`${tr('应用失败', 'Failed to apply')}: ${String(error)}`);
    } finally {
      setPlotRateSaving(false);
    }
  };

  const closeConfig = () => {
    if (operationInProgress) return;
    const dirty = modelEdited || overrides.initialEdited || overrides.hilEdited || power.edited || globalEdited ||
      networkChanges.length > 0 || plotRateInput !== String(plotRateApplied);
    if (!dirty || window.confirm(tr('仿真配置有未保存的修改。放弃修改并关闭？', 'Discard unsaved simulation settings and close?'))) onClose();
  };

  const switchInstance = async (id: string) => {
    if (id === instanceId || !slots[id] || operationInProgress) return;
    const dirty = overrides.initialEdited || overrides.hilEdited || power.edited || modelEdited && slots[id] !== model;
    if (dirty && !window.confirm(tr('切换实例会放弃当前未保存的修改。继续吗？', 'Switch instances and discard unsaved changes for the current selection?'))) return;
    setSwitchingInstance(true);
    try { await onSelectInstance(id); }
    finally { setSwitchingInstance(false); }
  };

  const renderNavigation = <Page extends string>(
    pages: Partial<Record<Page, readonly [string, string]>>, select: (page: Page) => void,
  ) => (Object.keys(pages) as Page[]).map(page => <button type="button" key={page}
    disabled={operationInProgress} className={tab === page ? 'active' : ''}
    aria-current={tab === page ? 'page' : undefined}
    onClick={() => select(page)}>{tr(pages[page]![0], pages[page]![1])}</button>);

  const scopeLabel = overridePage ? tr(`仅当前实例 · ${instanceId}`, `This instance only · ${instanceId}`) :
    modelPage ? tr(`同模型共享 · ${safeModel}`, `Shared by model · ${safeModel}`) :
    tab === '本机转发' ? tr('上位机本机', 'This computer') : tr('仿真机级', 'Simulator-wide');
  const tabStatus = scope === 'instance' ? !model ? tr('请先选择已绑定模型的实例。', 'Select an instance with an assigned model.') :
    overridePage ? (initialPage ? overrides.initialStatus : hilPage ? overrides.hilStatus : power.summary) + ' · ' +
      tr(`随实例 ${instanceId} 下次启动应用`, `Applies on next start of instance ${instanceId}`) : status :
    tab === '系统设置' ? networkStatus : tab === '全局默认' ? globalDefaultsMessage || tr('模型下次加载时读取全局默认。', 'Global defaults apply on the next model load.') :
    tab === '本机转发' ? plotRateStatus || tr('应用后在上位机立即生效。', 'Applies immediately on this computer.') : firmwareStatus;

  return <div className="sim-config-overlay" onMouseDown={e => { if (e.target === e.currentTarget) closeConfig(); }}>
    <div className="sim-config-dialog" role="dialog" aria-modal="true" aria-label={tr('仿真配置', 'Simulation Configuration')}>
      <header><div className="sim-config-heading"><span className="sim-config-title-icon" aria-hidden="true">⚙</span>
        <div><span>JSBSim Realtime</span><b>{tr('仿真配置', 'Simulation Configuration')}</b></div>
      </div><button type="button" aria-label={tr('关闭', 'Close')} disabled={operationInProgress} onClick={closeConfig}>×</button></header>
      <div className="sim-config-scope-tabs" role="tablist" aria-label={tr('参数范围', 'Parameter scope')}>
        {(['system', 'instance'] as const).map(item => <button key={item} type="button" role="tab"
          id={`${scopeId}-${item}`} aria-selected={scope === item} aria-controls={`${scopeId}-panel`}
          tabIndex={scope === item ? 0 : -1} disabled={operationInProgress}
          onClick={() => setScope(item)}
          onKeyDown={event => {
            if (operationInProgress || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const target = event.key === 'Home' ? 'system' : event.key === 'End' ? 'instance' :
              item === 'system' ? 'instance' : 'system';
            setScope(target);
            document.getElementById(`${scopeId}-${target}`)?.focus();
          }}>{item === 'system' ? tr('系统参数', 'System Parameters') : tr('实例参数', 'Instance Parameters')}</button>)}
      </div>
      <div className="sim-config-layout" role="tabpanel" id={`${scopeId}-panel`} aria-labelledby={`${scopeId}-${scope}`}>
        <nav aria-label={tr('参数分类', 'Parameter categories')}>{scope === 'system' ? <>
          <span>{tr('仿真机', 'Simulator')}</span>
          {renderNavigation<SystemPage>({ 系统设置: systemPages.系统设置, 全局默认: systemPages.全局默认, 固件升级: systemPages.固件升级 }, setSystemPage)}
          <span>{tr('上位机本机', 'This computer')}</span>
          {renderNavigation<SystemPage>({ 本机转发: systemPages.本机转发 }, setSystemPage)}
        </> : <>
          <span>{tr('单实例覆盖', 'Instance overrides')}</span>
          {renderNavigation<InstancePage>(overridePages, setInstancePage)}
          <span>{tr('模型基础配置', 'Model configuration')}</span>
          {renderNavigation<InstancePage>(modelPages, setInstancePage)}
        </>}</nav>
        <main>
          <div className="sim-config-context">
            {scope === 'instance' && <label className="sim-config-instance-picker"><span>{tr('当前实例', 'Current instance')}</span>
              <select aria-label={tr('切换配置实例', 'Switch configuration instance')} value={instanceId}
                disabled={operationInProgress} onChange={event => void switchInstance(event.target.value)}>
                {fleetSlotIds(slots).map(id => <option key={id} value={id} disabled={!slots[id]}>{id} · {slots[id] || tr('未绑定', 'Unassigned')}</option>)}
              </select>
            </label>}
            {(scope === 'system' || model) && <span className={modelPage ? 'sim-config-scope-label shared' : 'sim-config-scope-label'}>{scopeLabel}</span>}
          </div>
          {overridePage && model && <section className="sim-config-override">
            <h3>{initialPage ? tr(...overridePages.初始覆盖) : hilPage ? tr(...overridePages.HIL覆盖) : tr(...overridePages.供电)}</h3>
            {initialPage ? <FleetInitialOverrideFields editor={overrides} /> : hilPage ? <FleetHilOverrideFields editor={overrides} />
              : <FleetInstancePowerFields power={power} />}
          </section>}
          {modelPage && model && <div className="sim-config-path">{localOnly ? tr('本机用户模型', 'Local user model') : tr('仿真机模型库', 'Simulator library')} · {path}</div>}
          {modelPage && model && !modelReady && (loadError ?
            <div role="alert">{loadError} <button type="button" onClick={() => setLoadRetry(n => n+1)}>{tr('重试','Retry')}</button></div> :
            <p>{tr('正在读取模型配置…', 'Reading model configuration…')}</p>)}
          {tab === '系统设置' && <section className="sim-config-network">
            <div className="sim-config-network-head">
              <h3>{tr('仿真机网口', 'Simulator Ethernet')}</h3>
              <button type="button" disabled={!!networkOperation} onClick={() => void refreshNetwork()}>
                {tr('全部回读', 'Read Back All')}
              </button>
            </div>
            <div className="sim-config-network-columns" aria-hidden="true">
              <span>{tr('网口', 'Port')}</span>
              {networkKeys.map(key => <span key={key}>{networkLabels[key]}</span>)}
              <span>{tr('链路速率', 'Link speed')}</span>
            </div>
            {networkRows.map(({ name, actual, draft, dirty }) => {
              const speed = actual?.linkSpeedMbps;
              let linkText = tr('未回读', 'Unavailable');
              if (speed) linkText = `${speed} Mbps`;
              else if (actual?.linkState === 'disabled') linkText = tr('已禁用', 'Disabled');
              else if (actual?.linkState === 'disconnected') linkText = tr('未连接', 'Disconnected');
              else if (actual) linkText = tr('速率未上报', 'Speed unavailable');
              return <div key={name} className="sim-config-network-row" data-interface={name}
                role="group" aria-label={name}>
                <strong className="sim-config-network-port">
                  {name}{dirty && <span title={tr('未保存', 'Unsaved')} aria-label={tr('未保存', 'Unsaved')}>*</span>}
                </strong>
                {networkKeys.map(key => <label className="sim-config-field" key={key}>
                  <span>{networkLabels[key]}</span>
                  <input type="text" inputMode="decimal" spellCheck={false}
                    aria-label={`${name} ${networkLabels[key]}`} placeholder="—"
                    value={draft?.[key] ?? ''} disabled={!actual || !!networkOperation}
                    onChange={event => {
                      const value = event.target.value;
                      setNetworkEdits(current => {
                        const edits = { ...current[name], [key]: value };
                        if (value === actual?.[key]) delete edits[key];
                        return { ...current, [name]: edits };
                      });
                    }} />
                </label>)}
                <span className="sim-config-network-speed" data-connected={!!speed}
                  aria-label={`${tr('链路速率', 'Link speed')} · ${linkText}`}>{linkText}</span>
              </div>;
            })}
            <p>{tr('网口配置在本次运行中生效。通过网口修改 IP 时，电脑须能访问新地址。', 'Settings apply until the simulator restarts. If you change an IP over Ethernet, the new address must be reachable.')}</p>
          </section>}
          {modelReady && tab === '运行与时间' && <section><h3>{tr('运行与时间','Runtime & Time')}</h3><div className="sim-config-grid">
            <NumberField label={tr('仿真步长','Time step')} value={config.runtime.dt} step={0.0001} min={0.00001} unit="s" onChange={(v:any)=>set('runtime','dt',v)} />
            <SimulationRateField label={tr('仿真频率','Simulation rate')} dt={config.runtime.dt} onChange={v=>set('runtime','dt',v)} />
            <NumberField label={tr('连线/示波器显示频率','Wire / scope display rate')} value={displayRate} min={1} max={100} unit="Hz" onChange={(v:number)=>set('runtime','displayRateHz',v)} />
            <NumberField label={tr('每周期迭代次数','Iterations per cycle')} value={config.runtime.iterationsPerCycle} min={1} onChange={(v:any)=>set('runtime','iterationsPerCycle',v)} />
            <NumberField label={tr('最大追赶迭代次数','Maximum catch-up iterations')} value={config.runtime.catchupIterations} min={1} onChange={(v:any)=>set('runtime','catchupIterations',v)} />
            <NumberField label={tr('实时倍率','Real-time factor')} value={config.runtime.realtimeFactor} step={0.1} min={0.1} unit="×" onChange={(v:any)=>set('runtime','realtimeFactor',v)} />
            <SelectField label={tr('脚本结束行为','End-of-script action')} value={config.runtime.endBehavior} onChange={(v:any)=>set('runtime','endBehavior',v)}><option value="stop">{tr('停止','Stop')}</option><option value="pause">{tr('暂停','Pause')}</option><option value="loop">{tr('循环','Loop')}</option></SelectField>
          </div><p>{tr('显示频率为任务机运行时的遥测发送频率，范围 1～100 Hz，保存到任务机并重新加载模型后生效。多通道和属性轮询时，单个信号的实际频率可能更低。', 'Display rate controls simulator telemetry from 1 to 100 Hz. Save to the simulator and reload the model to apply. Individual signals may update more slowly when channels or property-tree slices are rotated.')}</p></section>}
          {tab === '本机转发' && <section><h3>{tr(...systemPages.本机转发)}</h3><div className="sim-config-plotjuggler">
            <label htmlFor="sim-config-plot-rate">{tr('PlotJuggler 发送频率', 'PlotJuggler send rate')}</label>
            <div><input id="sim-config-plot-rate" type="number" min="0" max="200" step="1" disabled={plotRateSaving} value={plotRateInput}
              onChange={event => { setPlotRateInput(event.target.value); setPlotRateStatus(''); }}
              onKeyDown={event => { if (event.key === 'Enter') void applyPlotRate(); }} />
              <span>Hz</span><button type="button" disabled={plotRateSaving} onClick={() => void applyPlotRate()}>{tr('应用', 'Apply')}</button>
              <small>{tr(`当前：${plotRateApplied === 0 ? '逐包发送' : `${plotRateApplied} Hz`}`, `Current: ${plotRateApplied === 0 ? 'every packet' : `${plotRateApplied} Hz`}`)}</small>
            </div>
            <p>{tr('0 为逐包发送；1～200 Hz 为上位机转发上限。本机设置立即生效，无需保存到仿真机。', '0 sends every packet; 1–200 Hz caps forwarding from this computer. Applies immediately and does not require saving to the simulator.')}</p>
            {plotRateStatus && <small role="status">{plotRateStatus}</small>}
          </div></section>}
          {modelReady && tab === '数值积分' && <section><h3>{tr(...modelPages.数值积分)}</h3>
            <p>{tr('同一机型的所有实例在下次加载时使用所选求解器。切换求解器不会改变仿真步长。','All instances of this model use the selected solver on the next load. The time step stays unchanged.')}</p>
            {!source ? <p>{tr('正在核对模型 XML…','Checking model XML…')}</p> :
              source.failed ? <div role="alert">{tr('无法核对模型 XML。','Unable to check the model XML.')}
                <button type="button" onClick={() => setSolverSource(undefined)}>{tr('重试','Retry')}</button></div> :
              (source.xml && config.dynamics) || (!source.xml && config.urdf_world) ?
                <p className="sim-solver-warning" role="alert">{tr('XML 和 JSON 的动力学声明不一致。请检查 <urdf>、dynamics 和 urdf_world。','Conflicting solver sources. Check <urdf>, dynamics and urdf_world.')}</p> :
              source.xml ? <div className="sim-config-readonly">
                <strong>MuJoCo · {source.xml.backend === 'combined' ? tr('联合仿真','Combined') : tr('独立机器人','Standalone robot')} · {source.xml.file}</strong>
                <p>{tr('此模型通过 XML 的 <urdf> 声明动力学。请在画布的 MuJoCo 节点修改或解除引用，避免重复写入 JSON。','The XML <urdf> binding owns this solver. Change or remove it on the MuJoCo canvas node to avoid a second JSON declaration.')}</p>
              </div> : <>
              <DynamicsFields key={model} model={model} isZh={isZh} value={config.dynamics} original={originalConfig.dynamics}
                onChange={dynamics => setConfig((current: any) => ({...current, dynamics}))} />
              {(!config.dynamics || config.dynamics.backend === 'jsbsim') && <><h4>{tr('数值积分','Numerical Integration')}</h4><div className="sim-config-grid">
            {([['rotationalRate',tr('旋转角速度','Rotational rate')],['translationalRate',tr('平移速度','Translational rate')],['rotationalPosition',tr('旋转姿态','Rotational position')],['translationalPosition',tr('平移位置','Translational position')]] as const).map(([key,label]) => <SelectField key={key} label={label} value={String(config.integrators[key])} onChange={(v:any)=>set('integrators',key,Number(v))}>{integratorOptions(isZh)}</SelectField>)}
              </div></>}
            </>}
          </section>}
          {tab === '全局默认' && <section><h3>{tr(...systemPages.全局默认)}</h3>
            <p>{tr('模型缺少对应字段时使用全局默认。启动位置也可由实例覆盖指定。', 'Global defaults fill missing model settings. Instance overrides can set the starting position.')}</p>
            {globalDefaults && <div className="sim-config-grid">{([
              ['latitudeDeg', tr('默认纬度', 'Default latitude'), '°', 0.0000001],
              ['longitudeDeg', tr('默认经度', 'Default longitude'), '°', 0.0000001],
              ['altitudeM', tr('默认模型海拔', 'Default aircraft altitude'), 'm', 0.01],
              ['terrainAltitudeM', tr('默认地面海拔', 'Default terrain altitude'), 'm', 0.01],
            ] as const).map(([key, label, unit, step]) => <NumberField key={key} label={label} value={globalDefaults[key]} unit={unit} step={step} disabled={globalDefaultsSaving || globalDefaultsReading}
              onChange={(value: number) => { setGlobalDefaults(current => current && ({ ...current, [key]: value })); setGlobalDefaultsMessage(''); }} />)}
              <NumberField label={tr('默认遥测显示频率', 'Default telemetry display rate')} value={globalDefaults.displayRateHz} disabled={globalDefaultsSaving || globalDefaultsReading} unit="Hz" min={1} max={100}
                onChange={(value: number) => setGlobalDefaults(current => current && ({ ...current, displayRateHz: value }))} />
              <NumberField label={tr('默认飞控预检重启超时', 'Default flight controller preflight reboot timeout')} value={globalDefaults.preflightRebootTimeoutSec} disabled={globalDefaultsSaving || globalDefaultsReading} unit="s" min={0}
                onChange={(value: number) => setGlobalDefaults(current => current && ({ ...current, preflightRebootTimeoutSec: value }))} />
            </div>}
            <div className="sim-config-default-position-actions"><button type="button"
              disabled={globalDefaultsSaving || globalDefaultsReading || globalEdited} onClick={() => setGlobalDefaultsRevision(value => value + 1)}>{tr('重新读取', 'Reload')}</button></div>
          </section>}
          {modelReady && tab === '初始状态' && <section><h3>{tr(...modelPages.初始状态)}</h3>
            <p>{tr('模型模板中全零的位置表示未设置，将读取初始化文件；文件未设置的字段使用系统参数中的全局默认值。', 'An all-zero template position is unset. The initialization file is used first; missing fields use the simulator-wide defaults.')}</p><div className="sim-config-grid">
            {([['latitudeDeg',tr('纬度','Latitude'),'°'],['longitudeDeg',tr('经度','Longitude'),'°'],['altitudeM',tr('海拔','Altitude'),'m'],['rollDeg','Roll','°'],['pitchDeg','Pitch','°'],['yawDeg','Yaw','°'],['airspeedMps',tr('初始空速','Initial airspeed'),'m/s']] as const).map(([key,label,unit]) => <NumberField key={key} label={label} value={config.initial[key]} step={0.1} unit={unit} onChange={(v:any)=>set('initial',key,v)} />)}
            <label className="sim-config-check"><input type="checkbox" checked={config.initial.trim} onChange={e=>set('initial','trim',e.target.checked)} />{tr('启动时执行配平','Trim on startup')}</label>
          </div></section>}
          {modelReady && tab === '环境模型' && <section><h3>{tr('环境模型','Environment Model')}</h3><p>{tr('大气与湍流参数支持实时调参；环境风请点击“应用风场”。保存后下次启动保留。','Atmosphere and turbulence edits apply live; click Apply wind for wind changes. Save to retain for the next start.')}</p><div className="sim-config-grid">
            <NumberField commit label={tr('海平面压力','Sea-level pressure')} value={config.environment.pressureSlPsf} step={0.01} min={0} unit="PSF" onChange={(v:any)=>set('environment','pressureSlPsf',v)} />
            <NumberField commit label={tr('温度偏差','Temperature bias')} value={config.environment.temperatureBiasR} step={0.1} unit="R" onChange={(v:any)=>set('environment','temperatureBiasR',v)} />
            <NumberField commit label={tr('相对湿度','Relative humidity')} value={config.environment.relativeHumidityPct} step={1} min={0} unit="%" onChange={(v:any)=>set('environment','relativeHumidityPct',v)} />
            <SelectField label={tr('湍流模型','Turbulence model')} value={String(config.environment.turbulenceType)} onChange={(v:any)=>set('environment','turbulenceType',Number(v))}><option value="0">0 · {tr('关闭','Off')}</option><option value="1">1 · Standard</option><option value="2">2 · Culp</option><option value="3">3 · MIL-SPEC</option><option value="4">4 · Tustin</option></SelectField>
            <NumberField commit label={tr('20 ft 风速','20 ft wind speed')} value={config.environment.turbulenceWindspeed20ftFps} step={0.1} min={0} unit="ft/s" onChange={(v:any)=>set('environment','turbulenceWindspeed20ftFps',v)} />
            <NumberField commit label={tr('湍流强度','Turbulence severity')} value={config.environment.turbulenceSeverity} step={1} min={0} unit="0–7" onChange={(v:any)=>set('environment','turbulenceSeverity',Math.min(7, Math.max(0, v)))} />
          </div><WindProfileEditor value={profileFromEnvironment(config.environment)} onChange={changeWind} onApply={profile => void applyWind(profile)} busy={windTuning.busy}
            message={isZh ? windTuning.message : windTuning.messageEn} error={windTuning.error}
            legacyFields={<div className="sim-config-grid">
            <NumberField commit label={tr('北向风','North wind')} value={config.environment.windNorthFps} step={0.1} unit="ft/s" onChange={(v:any)=>set('environment','windNorthFps',v)} />
            <NumberField commit label={tr('东向风','East wind')} value={config.environment.windEastFps} step={0.1} unit="ft/s" onChange={(v:any)=>set('environment','windEastFps',v)} />
            <NumberField commit label={tr('地向风','Down wind')} value={config.environment.windDownFps} step={0.1} unit="ft/s" onChange={(v:any)=>set('environment','windDownFps',v)} />
            </div>} />
          </section>}
          {modelReady && tab === 'MCAP日志' && <section><h3>{tr('MCAP日志','MCAP Logging')}</h3><div className="sim-config-grid">
            <label className="sim-config-check"><input type="checkbox" checked={config.mcap.enabled} onChange={e=>set('mcap','enabled',e.target.checked)} />{tr('启用 MCAP 日志','Enable MCAP logging')}</label>
            <NumberField label={tr('状态与关键字段频率','State and critical field rate')} value={config.mcap.rateHz} min={1} unit="Hz" onChange={(v:any)=>set('mcap','rateHz',Math.min(500,v))} /><NumberField label={tr('普通字段频率','Background field rate')} value={config.mcap.backgroundRateHz} min={1} unit="Hz" onChange={(v:any)=>set('mcap','backgroundRateHz',Math.min(500,v))} /><NumberField label={tr('队列深度','Queue depth')} value={config.mcap.queueDepth} min={32} onChange={(v:any)=>set('mcap','queueDepth',Math.min(2048,v))} />
            <NumberField label={tr('日志缓存容量','Log buffer capacity')} value={config.mcap.bufferMb} min={1} unit="MiB" onChange={(v:any)=>{
              const bufferMb = Math.max(1, Math.min(1536, Math.trunc(v)));
              setConfig((current:any)=>({...current,mcap:{...current.mcap,bufferMb,
                writeThresholdMb:Math.min(current.mcap.writeThresholdMb,bufferMb-1/16)}}));
            }} />
            <NumberField label={tr('写入阈值','Write threshold')} value={config.mcap.writeThresholdMb} min={1/16} max={config.mcap.bufferMb-1/16} step={1/16} unit="MiB" onChange={(v:any)=>set('mcap','writeThresholdMb',v)} />
            <NumberField label={tr('单文件上限','Maximum file size')} value={config.mcap.maxFileMb} min={16} unit="MiB" onChange={(v:any)=>set('mcap','maxFileMb',v)} /><NumberField label={tr('最长记录时间','Maximum duration')} value={config.mcap.maxDurationMin} min={1} unit="min" onChange={(v:any)=>set('mcap','maxDurationMin',v)} /><NumberField label={tr('最小剩余空间','Minimum free space')} value={config.mcap.minFreeMb} min={32} unit="MiB" onChange={(v:any)=>set('mcap','minFreeMb',v)} />
          </div>
          <p>{tr('缓存容量和写入阈值在下次加载模型时生效。缓存达到阈值后集中写入；模型停止或提前结束时保存全部剩余日志。同步成功后回收缓存。板端内存不足时会降低实际容量及有效阈值。', 'Buffer capacity and write threshold apply on the next model load. Reaching the threshold triggers a batch write; stopping or ending the model early saves all remaining logs. Blocks are reused after a successful sync. Limited board memory may reduce the effective capacity and threshold.')}</p>
          <div className="mcap-variable-selector">
            <div>
              <b>{tr('记录变量选择器', 'Recorded Variable Selector')}</b>
              <small>{tr(
                `已选 ${selectedVariables.length} 项，其中 ${criticalVariables.length} 项关键字段按状态频率记录，其余按普通字段频率记录。基础状态始终按状态频率记录。重新加载模型后生效。`,
                `${selectedVariables.length} selected; ${criticalVariables.length} critical fields use the state rate, others use the background rate. Base state always uses the state rate. Applies after model reload.`
              )}</small>
            </div>
            <div className="mcap-variable-toolbar">
              <button type="button" onClick={() => selectPaths(availableVariables)} disabled={availableVariables.length === 0}>{tr('全选', 'Select All')}</button>
              <button type="button" onClick={() => setConfig((current: any) => ({ ...current, mcap: { ...current.mcap, selectedVariables: [], criticalVariables: [] } }))} disabled={selectedVariables.length === 0}>{tr('清空选择', 'Clear')}</button>
              <span>{tr(`已发现 ${availableVariables.length} 项`, `${availableVariables.length} discovered`)}</span>
            </div>
            <input value={variableFilter} onChange={event => setVariableFilter(event.target.value)} placeholder={tr('搜索属性路径…', 'Search property paths…')} />
            <div className="mcap-variable-manual">
              <input value={manualVariable} onChange={event => { setManualVariable(event.target.value); setManualVariableError(''); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addManualVariable(); } }} placeholder={tr('手动输入属性路径，如 /attitude/phi-deg', 'Enter a property path, e.g. /attitude/phi-deg')} />
              <button type="button" onClick={addManualVariable}>{tr('添加', 'Add')}</button>
            </div>
            {manualVariableError && <small role="alert">{manualVariableError}</small>}
            {connected && telemetry?.model && telemetry.model !== model &&
              <small>{tr(`当前运行模型为 ${telemetry.model}；此处仅显示 ${model} 的已保存变量。`, `Running model: ${telemetry.model}; showing saved variables for ${model}.`)}</small>}
            {selectedVariables.length > 0 && <div className="mcap-selected-variables">
              {selectedVariables.map(path => <span key={path}><button onClick={() => toggleVariable(path)} title={tr('移除', 'Remove')}>× {path}</button><label><input type="checkbox" checked={criticalVariables.includes(path)} onChange={() => toggleCriticalVariable(path)} />{tr('关键','Critical')}</label></span>)}
            </div>}
            <div className="mcap-variable-list">
              {variableGroups.map(group => <section className="mcap-variable-category" key={group.category}>
                <header><b>{categoryLabel(group.category)}</b><span>{group.paths.length}</span><button type="button" onClick={() => selectPaths(group.paths)} disabled={group.paths.every(path => selectedVariables.includes(path))}>{tr('选择本类', 'Select category')}</button></header>
                {group.paths.map(path => <label key={path}><input type="checkbox" checked={selectedVariables.includes(path)} onChange={() => toggleVariable(path)} /><span>{path}</span></label>)}
              </section>)}
              {allVariables.length === 0 && <span className="mcap-variable-empty">{tr('暂无已发现的属性。加载当前模型并等待遥测属性树，或在上方手动输入路径。', 'No properties discovered. Load this model and wait for telemetry, or enter a path above.')}</span>}
              {allVariables.length > 0 && variableGroups.length === 0 && <span className="mcap-variable-empty">{tr('没有匹配的变量。', 'No matching variables.')}</span>}
            </div>
          </div>
          <div className="sim-config-readonly">{tr('目录','Directory')}: {config.mcap.directory}<br />{tr('变量数量不再设上限；可记录数量取决于仿真机可用内存和存储空间。压缩：LZ4 Frame；Chunk：1 MiB/最长5秒；CRC：开启；正常关闭后 .active 重命名为 .mcap。','The variable count is unlimited; the practical limit is available simulator memory and storage. Compression: LZ4 Frame; chunk: 1 MiB/maximum 5 seconds; CRC enabled; .active is renamed to .mcap after a clean close.')}</div></section>}
          {modelReady && tab === '性能与安全' && <section><h3>{tr('性能与安全','Performance & Safety')}</h3><div className="sim-config-grid">
            <NumberField label={tr('CPU核心','CPU core')} value={config.safety.cpuCore} min={0} onChange={(v:any)=>set('safety','cpuCore',v)} /><NumberField label={tr('任务优先级','Task priority')} value={config.safety.taskPriority} min={1} onChange={(v:any)=>set('safety','taskPriority',v)} /><NumberField label={tr('任务栈','Task stack')} value={config.safety.stackKb} min={64} unit="KiB" onChange={(v:any)=>set('safety','stackKb',v)} />
            <NumberField label={tr('FDM超时阈值','FDM timeout')} value={config.safety.fdmTimeoutMs} step={0.1} unit="ms" onChange={(v:any)=>set('safety','fdmTimeoutMs',v)} /><NumberField label={tr('CPU告警','CPU warning')} value={config.safety.cpuWarningPercent} unit="%" onChange={(v:any)=>set('safety','cpuWarningPercent',v)} /><NumberField label={tr('RAM告警','RAM warning')} value={config.safety.ramWarningPercent} unit="%" onChange={(v:any)=>set('safety','ramWarningPercent',v)} />
            <NumberField label={tr('飞控预检重启超时','Flight controller preflight reboot timeout')} value={preflightTimeout} min={0} unit="s" onChange={(v: number) => set('safety', 'preflightRebootTimeoutSec', v)} />
            <p className="sim-config-readonly">{tr('模型运行时，若 HIL 飞控持续报告预检未通过，仿真机将请求重启飞控。每次加载模型最多一次。设为 0 可关闭。', 'While the model runs, the simulator requests a reboot if the HIL flight controller keeps reporting failed preflight checks. Limited to once per model load. Set to 0 to disable.')}</p>
            <label className="sim-config-check"><input type="checkbox" checked={config.safety.nanCheck} onChange={e=>set('safety','nanCheck',e.target.checked)} />{tr('NaN/Inf检测','NaN/Inf detection')}</label><SelectField label={tr('异常处理','Fault action')} value={config.safety.faultAction} onChange={(v:any)=>set('safety','faultAction',v)}><option value="stop">{tr('停止仿真','Stop simulation')}</option><option value="pause">{tr('暂停','Pause')}</option><option value="restart">{tr('重新加载','Reload')}</option></SelectField>
            <label className="sim-config-check"><input type="checkbox" checked={config.diagnostics.usbDebugPrint} onChange={e=>set('diagnostics','usbDebugPrint',e.target.checked)} />{tr('USB 调试打印','USB debug prints')}</label>
            <p className="sim-config-readonly">{tr('默认关闭 USB 状态和收发统计打印。保存后重新加载模型生效；开启可用于排查通信问题。', 'USB status and transfer statistics are off by default. Save and reload the model to apply; enable when diagnosing communication issues.')}</p>
          </div></section>}
          {tab === '固件升级' && <section className="firmware-upgrade-page">
            <h3>{tr(...systemPages.固件升级)}</h3>
            <div className="simulator-version-card">
              <div><strong>{tr('仿真机版本', 'Simulator Version')}</strong><small>{versionStatus}</small></div>
              {simulatorVersion ? <div className="simulator-version-values">
                <b>{simulatorVersion.product || 'JSBSim Realtime'} {simulatorVersion.version || '—'}</b>
                <span>{simulatorVersion.firmware || '—'} · JSBSim {simulatorVersion.jsbsim || '—'} · {tr('航空库', 'Aviation library')} {simulatorVersion.aviation_library || '—'}</span>
                <span title={simulatorVersion.build_time}>{tr('编译时间', 'Built')} {formatBuildTime(simulatorVersion.build_time, isZh)} · Git {simulatorVersion.git_short_hash || '—'}</span>
              </div> : <span className="simulator-version-unavailable">—</span>}
              <button type="button" disabled={firmwareUpdating} onClick={() => setShowVersionManager(true)}>{tr('版本管理', 'Version Manager')}</button>
              <button type="button" disabled={firmwareUpdating} onClick={() => void refreshSimulatorVersion()}>{tr('刷新', 'Refresh')}</button>
            </div>
            <p>{tr('先完整上传并校验固件，再写入仿真机启动存储并回读校验。', 'Upload and check the complete image, then install and verify it on the simulator boot storage.')}</p>
            <div className="firmware-upgrade-card">
              <button type="button" disabled={firmwareUpdating} onClick={() => void refreshFirmwareTarget()}>{tr('刷新设备与槽位', 'Refresh device and slots')}</button>
              <div className="firmware-target"><span>{tr('暂存位置', 'Staging')}</span><b>{firmwareTarget?.path || '—'}</b><span>{firmwareTarget?.target === 'rk3588' ? tr('运行槽 → 升级槽', 'Running → Update slot') : tr('启动位置', 'Boot slot')}</span><b>{firmwareTarget?.boot || '—'}</b></div>
              {isTauri && /Linux/i.test(navigator.userAgent)
                ? <button type="button" className="firmware-file-picker" disabled={firmwareUpdating} onClick={() => void chooseFirmware()} title={firmwareFile && 'path' in firmwareFile ? firmwareFile.path : undefined}><span>{firmwareFile ? firmwareFile.name : tr('选择 nuttx.bin 固件', 'Choose nuttx.bin firmware')}</span></button>
                : <label className="firmware-file-picker"><input type="file" accept=".bin,application/octet-stream" disabled={firmwareUpdating} onChange={event => { const file = event.target.files?.[0] || null; setFirmwareFile(file); setFirmwareUploadProgress(0); setFirmwareInstallProgress(0); setFirmwareInstallStage('idle'); setFirmwareStatus(file ? `${file.name} · ${(file.size / 1024 / 1024).toFixed(2)} MiB` : tr('请选择 nuttx.bin 固件', 'Select a nuttx.bin firmware image')); }} /><span>{firmwareFile ? firmwareFile.name : tr('选择 nuttx.bin 固件', 'Choose nuttx.bin firmware')}</span></label>}
              <div className="firmware-file-details">{firmwareFile ? `${(firmwareFile.size / 1024 / 1024).toFixed(2)} MiB · ${tr('允许 64 KiB–64 MiB', '64 KiB–64 MiB allowed')}` : tr('请选择 AArch64 NuttX .bin 文件', 'Select an AArch64 NuttX .bin file')}</div>
              <div className="firmware-progress-row"><div><span>{tr('上传到数据分区', 'Upload to data partition')}</span><b>{firmwareUploadProgress}%</b></div><div className="firmware-progress-track"><i style={{ width: `${firmwareUploadProgress}%` }} /></div></div>
              <div className="firmware-progress-row"><div><span>{firmwareInstallStage === 'verify' ? tr(`${firmwareTarget?.storage || ''} 回读校验`, `${firmwareTarget?.storage || ''} readback verification`) : tr(`写入 ${firmwareTarget?.storage || ''} 固件`, `Write ${firmwareTarget?.storage || ''} firmware`)}</span><b>{firmwareInstallProgress}%</b></div><div className={`firmware-progress-track ${firmwareInstallStage}`}><i style={{ width: `${firmwareInstallProgress}%` }} /></div></div>
              <button type="button" className="firmware-update-button" disabled={!firmwareFile || !firmwareTarget || firmwareUpdating} onClick={() => void updateFirmware()}>{firmwareUpdating ? tr('升级中…', 'Updating…') : tr('开始升级', 'Start Upgrade')}</button>
              {firmwareTarget?.target === 'rk3588' && <>
                <button type="button" disabled={firmwareUpdating} onClick={() => void rollbackFirmware()}>{tr('回退到上一固件', 'Roll back to previous firmware')}</button>
                <small>{tr('升级写入备用槽并保留当前槽。新固件在服务启动后确认；未确认则下次重启回退。', 'Updates write the standby slot and retain the current slot. The new image confirms after service startup; an unconfirmed image rolls back on the next reboot.')}</small>
              </>}
              <p className={firmwareInstallStage === 'error' ? 'error' : ''}>{firmwareStatus}</p>
              <small>{tr('写入期间请保持供电和连接。升级完成后重启生效。', 'Keep power and the connection stable during installation. Reboot after a successful upgrade.')}</small>
            </div>
          </section>}
        </main>
      </div>
      <footer>
        <span role="status">{tabStatus}</span>
        {tab === '固件升级' && rebootToken && <div className="firmware-reboot-entry">
          <button type="button" className="primary" disabled={firmwareUpdating} onClick={openFirmwareReboot}>{tr('重启仿真机', 'Reboot simulator')}</button>
        </div>}
        {tab === '系统设置' && <div>
          <button type="button" className="primary" disabled={!networkCanSave} onClick={() => void applyNetwork()}>
            {networkOperation === 'saving' ? tr('保存中…', 'Saving…') : tr('保存并应用网口', 'Save & Apply Interfaces')}
          </button>
        </div>}
        {tab === '全局默认' && <div>
          <button type="button" className="primary" disabled={!globalEdited || globalDefaultsSaving || globalDefaultsReading} onClick={() => void saveGlobalDefaults()}>
            {globalDefaultsSaving ? tr('保存中…', 'Saving…') : tr('保存全局默认', 'Save Global Defaults')}
          </button>
        </div>}
        {overridePage && model && <div>
          <button type="button" className="primary" disabled={!overrideEdited || switchingInstance ||
            (initialPage ? overrides.initialLoading : hilPage ? overrides.hilLoading : !power.ready || !power.valid)}
            onClick={initialPage ? overrides.saveInitial : hilPage ? overrides.saveHil : () => void power.save()}>
            {tr(`保存实例 ${instanceId} 覆盖`, `Save Instance ${instanceId} Override`)}
          </button>
        </div>}
        {modelPage && model && <>
          {modelEdited && !localOnly && <label className="model-commit-note">
            <span>{tr('提交说明（选填）', 'Commit message (optional)')}</span>
            <input value={commitNote} disabled={saving} maxLength={MODEL_COMMIT_NOTE_LIMIT}
              placeholder={tr('例如调整仿真步长', 'For example, adjust the time step')}
              onChange={event => setCommitNote(event.target.value)} />
          </label>}
          <div>
            <button disabled={!modelReady || saving} onClick={() => setConfig(defaults)}>{tr('恢复默认值', 'Restore Defaults')}</button>
            <button className="primary" disabled={saving || !modelEdited} onClick={() => void save()}>
              {saving ? tr('保存中…', 'Saving…') : tr('保存模型配置', 'Save Model Configuration')}
            </button>
          </div>
        </>}
      </footer>
      {showFirmwareReboot && rebootToken && <dialog ref={rebootDialog} className="firmware-reboot-dialog"
        aria-labelledby="firmware-reboot-title" aria-describedby="firmware-reboot-description"
        onCancel={event => { event.preventDefault(); if (!firmwareUpdating) setShowFirmwareReboot(false); }}>
        <h3 id="firmware-reboot-title">{tr('固件升级完成', 'Firmware upgrade complete')}</h3>
        <p id="firmware-reboot-description">{tr('新固件将在仿真机重启后生效。立即重启会中断正在运行的仿真。', 'The new firmware takes effect after reboot. Rebooting now interrupts any running simulation.')}</p>
        {firmwareRebootError && <p className="firmware-reboot-error" role="alert">{tr('重启失败', 'Reboot failed')} · {firmwareRebootError}</p>}
        <div className="firmware-reboot-actions">
          <button type="button" autoFocus disabled={firmwareUpdating} onClick={() => setShowFirmwareReboot(false)}>{tr('稍后重启', 'Reboot later')}</button>
          <button type="button" className="firmware-update-button" disabled={firmwareUpdating} onClick={() => void restartSimulator()}>
            {firmwareUpdating ? tr('正在发送重启指令…', 'Sending reboot command…') : tr('立即重启', 'Reboot now')}
          </button>
        </div>
      </dialog>}
      {showVersionManager && <div className="sim-config-version-overlay" onMouseDown={event => { if (event.target === event.currentTarget && !firmwareUpdating) setShowVersionManager(false); }}>
        <section className="sim-config-version-manager">
          <header><b>{tr('仿真机版本管理', 'Simulator Version Manager')}</b><button type="button" disabled={firmwareUpdating} onClick={() => setShowVersionManager(false)}>×</button></header>
          <p>{tr('版本来自仿真机只读 VERSION.json；快照保存在本机，便于记录每次固件和航空库组合。', 'The version comes from the simulator read-only VERSION.json. Snapshots are stored locally to track firmware and aviation-library combinations.')}</p>
          <div className="sim-config-version-actions"><button type="button" disabled={firmwareUpdating} onClick={() => void refreshSimulatorVersion()}>{tr('重新读取仿真机', 'Read simulator')}</button><button type="button" disabled={!simulatorVersion || firmwareUpdating} onClick={saveVersionSnapshot}>{tr('保存当前快照', 'Save snapshot')}</button></div>
          {snapshotStatus && <p role="status">{snapshotStatus}</p>}
          <div className="sim-config-version-list">{versionSnapshots.length === 0 ? <span>{tr('暂无版本快照', 'No version snapshots')}</span> : versionSnapshots.map((item, index) => <article key={`${item.savedAt}-${index}`}><b>{item.product || 'JSBSim Realtime'} {item.version || '—'}</b><span>{item.firmware || '—'} · JSBSim {item.jsbsim || '—'} · {new Date(item.savedAt).toLocaleString()}</span></article>)}</div>
        </section>
      </div>}
    </div>
  </div>;
}
