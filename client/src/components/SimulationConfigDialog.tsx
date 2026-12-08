import { useFlowStore } from '../store/flowStore';
import FloatInput from './FloatInput';
import WindProfileEditor from './WindProfileEditor';
import { profileFromEnvironment, windProfileEdits, windProfileError, type WindProfile } from '../sim/windProfile';
import { withoutAutomaticRuntimeTuning } from '../sim/runtimeTuningOrigin';
import { environmentEdits, environmentFields, projectModelNames } from '../sim/runtimeParameters';
import { submitRuntimeEdits, useRuntimeTuningStore, refreshRuntimeSnapshot, runtimeTuningNotice } from '../store/runtimeTuningStore';
import { useEffect, useMemo, useRef, useState } from 'react';
import { firmwareRollback, firmwareInfo, type FirmwareInfo, firmwareApply, firmwareReboot, firmwareStage, firmwareStageFile, selectFirmwareFile, isTauri, ftpDownloadSimConfig, ftpUploadSimConfig, MODEL_COMMIT_NOTE_LIMIT, simInstanceSnapshot, ftpGetSimulatorVersion, listenFirmwareProgress, getPlotJugglerRate, setPlotJugglerRate, readSimulatorNetwork, setSimulatorNetwork, SimulatorVersion, type FirmwareSelection, type SimulatorNetworkInterface } from '../utils/tauriApi';
import { useLanguage } from '../i18n';
import { useSimSocket } from '../sim/useSimSocket';
import { fleetSlotIds, modelGeocentricToGpsLatitude } from '../utils/fleetModelGroups';
import { cacheLocalText, tryStoreLocalText } from '../utils/browserCache';

type Tab = '系统设置' | '运行与时间' | '数值积分' | '初始状态' | '环境模型' | 'MCAP日志' | '性能与安全' | '固件升级';
type VariableCategory = 'attitude' | 'position' | 'inertia' | 'controls' | 'propulsion' | 'environment' | 'simulation' | 'other';
const tabs: Tab[] = ['系统设置', '运行与时间', '数值积分', '初始状态', '环境模型', 'MCAP日志', '性能与安全', '固件升级'];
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
const validPreflightTimeout = (seconds: unknown): seconds is number =>
  typeof seconds === 'number' && Number.isInteger(seconds) && seconds >= 0 && seconds <= 0xffffffff;
const defaults = {
  version: 1,
  runtime: { dt: 0.002, iterationsPerCycle: 1, catchupIterations: 4, realtimeFactor: 1, displayRateHz: 25, endBehavior: 'stop' },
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

type DefaultPosition = { latitudeDeg: number; longitudeDeg: number; altitudeM: number; terrainAltitudeM: number };
const defaultPosition = (source: any): DefaultPosition => {
  const initial = source?.initial || {};
  const altitudeM = Number(initial.altitudeM ?? 0);
  const latitude = Number(initial.latitudeDeg ?? 0);
  return { latitudeDeg: initial.latitudeKind === 'geodetic' ? latitude : modelGeocentricToGpsLatitude(latitude, altitudeM),
    longitudeDeg: Number(initial.longitudeDeg ?? 0), altitudeM,
    terrainAltitudeM: Number(initial.terrainAltitudeM ?? 0) };
};

function NumberField({ label, value, onChange, unit, step = 1, min, max, commit = false }: any) {
  return <label className="sim-config-field"><span>{label}</span><div>{commit ? <FloatInput value={value} onValueChange={onChange} /> : <input type="number" value={value} step={step} min={min} max={max} onChange={e => onChange(Number(e.target.value))} />}{unit && <em>{unit}</em>}</div></label>;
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

export default function SimulationConfigDialog({ model, instanceId, slots, onSelectInstance, onClose }: { model: string; instanceId: string; slots: Record<string, string>; onSelectInstance: (id: string) => void | Promise<void>; onClose: () => void }) {
  const { isZh } = useLanguage();
  const { telemetry, connected } = useSimSocket();
  const windTuning = useRuntimeTuningStore();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const safeModel = (model || 'default').replace(/[^a-zA-Z0-9_.-]/g, '_');
  const variableCacheKey = `jsbsim-mcap-variables:${safeModel}`;
  const path = `config/models/${safeModel}.json`;
  const [tab, setTab] = useState<Tab>('系统设置');
  const [networkInterfaces, setNetworkInterfaces] = useState<SimulatorNetworkInterface[]>([]);
  const [networkInput, setNetworkInput] = useState<SimulatorNetworkInterface>({ name: 'eth0', address: '', netmask: '', gateway: '' });
  const [networkBusy, setNetworkBusy] = useState(false);
  const [networkSaving, setNetworkSaving] = useState(false);
  const [networkStatus, setNetworkStatus] = useState('');
  const networkBaseline = networkInterfaces.find(item => item.name === networkInput.name);
  const networkCanSave = !networkBusy && !!networkBaseline &&
    !!networkInput.address.trim() && !!networkInput.netmask.trim() && !!networkInput.gateway.trim() &&
    (['address', 'netmask', 'gateway'] as const).some(key => networkInput[key] !== networkBaseline[key]);
  const [config, setConfig] = useState<any>(defaults);
  const [baseline, setBaseline] = useState('');
  const [globalPreflightTimeout, setGlobalPreflightTimeout] = useState(defaultPreflightRebootTimeout);
  // Keep an inherited value absent from the model JSON until the user edits it.
  const preflightTimeout = config.safety.preflightRebootTimeoutSec ?? globalPreflightTimeout;
  const [status, setStatus] = useState(tr('正在读取仿真机配置…', 'Reading simulator configuration…'));
  const [saving, setSaving] = useState(false);
  const [commitNote, setCommitNote] = useState('');
  const [simulatorPosition, setSimulatorPosition] = useState<DefaultPosition | null>(null);
  const [simulatorPositionBaseline, setSimulatorPositionBaseline] = useState('');
  const [simulatorPositionMessage, setSimulatorPositionMessage] = useState('');
  const [simulatorPositionSaving, setSimulatorPositionSaving] = useState(false);
  const [simulatorPositionRevision, setSimulatorPositionRevision] = useState(0);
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
    ftpDownloadSimConfig(path).then(result => {
      if (!active) return;
      const loaded = merge(JSON.parse(result.content));
      setBaseline(JSON.stringify(loaded, null, 2));
      const profile = draft();
      setConfig(profile ? { ...loaded, environment: { ...loaded.environment, windProfile: profile } } : loaded);
      setStatus(tr('已从仿真机读取', 'Loaded from simulator'));
    }).catch(() => {
      if (!active) return;
      const profile = draft();
      setConfig(profile ? { ...defaults, environment: { ...defaults.environment, windProfile: profile } } : defaults);
      setBaseline(''); setStatus(tr('未找到模型配置，当前使用默认值', 'No model configuration found; using defaults'));
    });
    return () => { active = false; };
  }, [path]);

  useEffect(() => {
    let active = true;
    setSimulatorPositionMessage(tr('正在读取仿真机默认位置…', 'Reading simulator default position…'));
    ftpDownloadSimConfig('config/global.json').then(result => {
      if (!active) return;
      const globalConfig = JSON.parse(result.content);
      const timeout = globalConfig.safety?.preflightRebootTimeoutSec;
      setGlobalPreflightTimeout(validPreflightTimeout(timeout) ? timeout : defaultPreflightRebootTimeout);
      const position = defaultPosition(globalConfig);
      setSimulatorPosition(position); setSimulatorPositionBaseline(JSON.stringify(position));
      setSimulatorPositionMessage('');
    }).catch(error => { if (active) setSimulatorPositionMessage(`${tr('读取失败', 'Read failed')}: ${error}`); });
    return () => { active = false; };
  }, [simulatorPositionRevision]);

  const saveSimulatorPosition = async () => {
    if (!simulatorPosition || simulatorPositionSaving) return;
    if (Object.values(simulatorPosition).some(value => !Number.isFinite(value)) ||
        Math.abs(simulatorPosition.latitudeDeg) > 90 || Math.abs(simulatorPosition.longitudeDeg) > 180) {
      setSimulatorPositionMessage(tr('请输入有效的经纬度和海拔。', 'Enter valid coordinates and altitudes.')); return;
    }
    setSimulatorPositionSaving(true);
    try {
      const current = JSON.parse((await ftpDownloadSimConfig('config/global.json')).content);
      const next = { ...current, version: current.version ?? 1,
        initial: { ...current.initial, ...simulatorPosition, positionConfigured: true, latitudeKind: 'geodetic' } };
      await ftpUploadSimConfig('config/global.json', JSON.stringify(next, null, 2));
      const readback = defaultPosition(JSON.parse((await ftpDownloadSimConfig('config/global.json')).content));
      if (JSON.stringify(readback) !== JSON.stringify(simulatorPosition)) throw Error(tr('保存回读不一致', 'Saved position does not match readback'));
      setSimulatorPositionBaseline(JSON.stringify(simulatorPosition));
      setSimulatorPositionMessage(tr('已保存到仿真机；下次启动模型生效。', 'Saved to simulator; applies on the next model start.'));
    } catch (error) { setSimulatorPositionMessage(`${tr('保存失败，修改已保留', 'Save failed; edits retained')}: ${error}`); }
    finally { setSimulatorPositionSaving(false); }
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
    setNetworkBusy(true);
    setNetworkStatus(tr('正在从仿真机回读网口…', 'Reading simulator interfaces…'));
    try {
      const interfaces = await readSimulatorNetwork();
      setNetworkInterfaces(interfaces);
      setNetworkInput(current => interfaces.find(item => item.name === current.name) || interfaces[0]);
      setNetworkStatus(tr('已从仿真机回读当前配置', 'Current configuration read from simulator'));
    } catch (error: any) {
      setNetworkStatus(`${tr('回读失败', 'Readback failed')}: ${error?.message || error}`);
    } finally { setNetworkBusy(false); }
  };

  useEffect(() => { void refreshNetwork(); }, []);

  const applyNetwork = async () => {
    if (!networkCanSave || !window.confirm(tr(
      `将 ${networkInput.name} 改为 ${networkInput.address}？修改 IP 后将重新连接并回读核对。`,
      `Change ${networkInput.name} to ${networkInput.address}? The editor will reconnect and verify the configuration.`
    ))) return;
    setNetworkBusy(true);
    setNetworkSaving(true);
    setNetworkStatus(tr('正在选择可用连接、保存并回读…', 'Selecting an available connection, saving and verifying…'));
    try {
      const actual = await setSimulatorNetwork(networkInput);
      setNetworkInterfaces(current => [...current.filter(item => item.name !== actual.name), actual].sort((a, b) => a.name.localeCompare(b.name)));
      setNetworkInput(actual);
      const via = actual.transport === 'usb' ? 'USB' : tr('网口', 'Ethernet');
      setNetworkStatus(tr(`已通过 ${via} 保存并核对 IP、掩码和网关（当前运行有效）`, `Saved over ${via}; IP, mask and gateway verified for this runtime`));
    } catch (error: any) {
      setNetworkStatus(`${tr('保存失败，修改已保留', 'Save failed; edits retained')}: ${error?.message || error}`);
    } finally { setNetworkBusy(false); setNetworkSaving(false); }
  };

  const save = async () => {
    if (saving) return;
    if (config.environment.windProfile) {
      const error = windProfileError(config.environment.windProfile, isZh);
      if (error) { setStatus(error); return; }
    }
    if (!Number.isInteger(config.runtime.displayRateHz) || config.runtime.displayRateHz < 1 || config.runtime.displayRateHz > 100) {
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
    const changedGroups = Object.keys(defaults).filter(key => key !== 'version' && JSON.stringify((config as any)[key]) !== JSON.stringify((baseline ? JSON.parse(baseline) : defaults as any)[key]));
    if (!window.confirm(isZh
      ? `保存到仿真机：\n/mnt/sdcard/jsbsim/${path}\n\n变更分组：${changedGroups.join('、') || '无'}\n环境参数可实时应用；其他配置将在下次重新加载模型时生效。`
      : `Save to simulator:\n/mnt/sdcard/jsbsim/${path}\n\nChanged groups: ${changedGroups.join(', ') || 'None'}\nEnvironment parameters support live updates; other configuration takes effect after model reload.`)) return;
    setSaving(true);
    setStatus(tr('正在写入仿真机SD卡并回读校验…', 'Writing to simulator SD card and verifying…'));
    try {
      const { revision } = await ftpUploadSimConfig(path, serialized, false, commitNote.trim());
      setBaseline(serialized);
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

  const switchInstance = (id: string) => {
    if (id === instanceId || !slots[id] || saving || firmwareUpdating) return;
    const original = baseline || JSON.stringify(defaults, null, 2);
    if (serialized !== original && !window.confirm(tr('当前实例的配置尚未保存，切换后将丢失修改。继续吗？', 'Unsaved configuration changes will be lost when switching instances. Continue?'))) return;
    void onSelectInstance(id);
  };

  return <div className="sim-config-overlay" onMouseDown={e => { if (e.target === e.currentTarget && !firmwareUpdating) onClose(); }}>
    <div className="sim-config-dialog">
      <header><div><b>⚙ {tr('仿真配置', 'Simulation Configuration')}</b><label className="sim-config-instance-picker"><span>{tr('实例', 'Instance')}</span><select aria-label={tr('切换配置实例', 'Switch configuration instance')} value={instanceId} disabled={saving || firmwareUpdating} onChange={event => switchInstance(event.target.value)}>{fleetSlotIds(slots).map(id => <option key={id} value={id} disabled={!slots[id]}>{id} · {slots[id] || tr('未绑定', 'Unassigned')}</option>)}</select></label><span>{tr('模型', 'Model')}: {safeModel}</span></div><button disabled={firmwareUpdating} onClick={onClose}>×</button></header>
      <div className="simulator-version-card">
        <div><strong>{tr('仿真机版本', 'Simulator Version')}</strong><small>{versionStatus}</small></div>
        {simulatorVersion ? <div className="simulator-version-values"><b>{simulatorVersion.product || 'JSBSim Realtime'} {simulatorVersion.version || '—'}</b><span>{simulatorVersion.firmware || '—'} · JSBSim {simulatorVersion.jsbsim || '—'} · {tr('航空库', 'Aviation library')} {simulatorVersion.aviation_library || '—'}</span><span title={simulatorVersion.build_time}>{tr('编译时间', 'Built')} {formatBuildTime(simulatorVersion.build_time, isZh)} · Git {simulatorVersion.git_short_hash || '—'}</span></div> : <span className="simulator-version-unavailable">—</span>}
        <button type="button" disabled={firmwareUpdating} onClick={() => setTab('固件升级')}>{tr('升级固件', 'Upgrade Firmware')}</button>
        <button type="button" disabled={firmwareUpdating} onClick={() => setShowVersionManager(true)}>{tr('版本管理', 'Version Manager')}</button>
        <button type="button" disabled={firmwareUpdating} onClick={() => void refreshSimulatorVersion()}>{tr('刷新', 'Refresh')}</button>
      </div>
      <div className="sim-config-path">{tr('SD卡路径', 'SD card path')}: /mnt/sdcard/jsbsim/{path}</div>
      <div className="sim-config-layout">
        <nav>{tabs.map(item => <button key={item} disabled={firmwareUpdating} className={tab === item ? 'active' : ''} onClick={() => setTab(item)}>{({系统设置:'System Settings',运行与时间:'Runtime & Time',数值积分:'Integration',初始状态:'Initial State',环境模型:'Environment',MCAP日志:'MCAP Logging',性能与安全:'Performance & Safety',固件升级:'Firmware Upgrade'} as any)[item] && !isZh ? ({系统设置:'System Settings',运行与时间:'Runtime & Time',数值积分:'Integration',初始状态:'Initial State',环境模型:'Environment',MCAP日志:'MCAP Logging',性能与安全:'Performance & Safety',固件升级:'Firmware Upgrade'} as any)[item] : item}</button>)}</nav>
        <main>
          {tab === '系统设置' && <section className="sim-config-network"><h3>{tr('系统设置', 'System Settings')}</h3><p>{tr('仿真机网口 IPv4 配置与实时回读。', 'Simulator Ethernet IPv4 configuration and live readback.')}</p>
            <div className="sim-config-network-head"><b>{tr('仿真机 IP', 'Simulator IP')}</b><button type="button" disabled={networkBusy} onClick={() => void refreshNetwork()}>{tr('回读', 'Read Back')}</button></div>
            <div className="sim-config-grid">
              <label className="sim-config-field"><span>{tr('网口', 'Interface')}</span><select value={networkInput.name} onChange={event => { const selected = networkInterfaces.find(item => item.name === event.target.value); if (selected) setNetworkInput(selected); }} disabled={networkBusy}>{networkInterfaces.length ? networkInterfaces.map(item => <option key={item.name} value={item.name}>{item.name}</option>) : <option value="eth0">eth0</option>}</select></label>
              {([['address', tr('IP 地址', 'IP address')], ['netmask', tr('子网掩码', 'Subnet mask')], ['gateway', tr('网关', 'Gateway')]] as const).map(([key, label]) => <label className="sim-config-field" key={key}><span>{label}</span><input type="text" inputMode="decimal" value={networkInput[key]} onChange={event => setNetworkInput(current => ({ ...current, [key]: event.target.value }))} disabled={networkBusy} placeholder="192.168.101.81" /></label>)}
            </div>
            <div className="sim-config-network-actions"><span role="status">{networkStatus}</span></div>
            <p>{tr('修改后点击底部“保存并应用”。自动模式优先使用可用的 USB，未连接 USB 时使用网口；通过网口修改 IP 时，电脑需要能够访问新地址。修改仅对当前运行生效，重启后恢复固件默认配置。', 'After editing, click Save & Apply below. Auto mode uses USB when available, otherwise Ethernet. When changing the IP over Ethernet, the new address must be reachable from this computer. Changes apply to this runtime; reboot restores firmware defaults.')}</p>
          </section>}
          {tab === '运行与时间' && <section><h3>{tr('运行与时间','Runtime & Time')}</h3><div className="sim-config-grid">
            <NumberField label={tr('仿真步长','Time step')} value={config.runtime.dt} step={0.0001} min={0.00001} unit="s" onChange={(v:any)=>set('runtime','dt',v)} />
            <SimulationRateField label={tr('仿真频率','Simulation rate')} dt={config.runtime.dt} onChange={v=>set('runtime','dt',v)} />
            <NumberField label={tr('连线/示波器显示频率','Wire / scope display rate')} value={config.runtime.displayRateHz} min={1} max={100} unit="Hz" onChange={(v:number)=>set('runtime','displayRateHz',v)} />
            <NumberField label={tr('每周期迭代次数','Iterations per cycle')} value={config.runtime.iterationsPerCycle} min={1} onChange={(v:any)=>set('runtime','iterationsPerCycle',v)} />
            <NumberField label={tr('最大追赶迭代次数','Maximum catch-up iterations')} value={config.runtime.catchupIterations} min={1} onChange={(v:any)=>set('runtime','catchupIterations',v)} />
            <NumberField label={tr('实时倍率','Real-time factor')} value={config.runtime.realtimeFactor} step={0.1} min={0.1} unit="×" onChange={(v:any)=>set('runtime','realtimeFactor',v)} />
            <SelectField label={tr('脚本结束行为','End-of-script action')} value={config.runtime.endBehavior} onChange={(v:any)=>set('runtime','endBehavior',v)}><option value="stop">{tr('停止','Stop')}</option><option value="pause">{tr('暂停','Pause')}</option><option value="loop">{tr('循环','Loop')}</option></SelectField>
          </div><p>{tr('显示频率为任务机运行时的遥测发送频率，范围 1～100 Hz，保存到任务机并重新加载模型后生效。多通道和属性轮询时，单个信号的实际频率可能更低。', 'Display rate controls simulator telemetry from 1 to 100 Hz. Save to the simulator and reload the model to apply. Individual signals may update more slowly when channels or property-tree slices are rotated.')}</p><div className="sim-config-plotjuggler">
            <label htmlFor="sim-config-plot-rate">{tr('PlotJuggler 发送频率', 'PlotJuggler send rate')}</label>
            <div><input id="sim-config-plot-rate" type="number" min="0" max="200" step="1" value={plotRateInput}
              onChange={event => { setPlotRateInput(event.target.value); setPlotRateStatus(''); }}
              onKeyDown={event => { if (event.key === 'Enter') void applyPlotRate(); }} />
              <span>Hz</span><button type="button" disabled={plotRateSaving} onClick={() => void applyPlotRate()}>{tr('应用', 'Apply')}</button>
              <small>{tr(`当前：${plotRateApplied === 0 ? '逐包发送' : `${plotRateApplied} Hz`}`, `Current: ${plotRateApplied === 0 ? 'every packet' : `${plotRateApplied} Hz`}`)}</small>
            </div>
            <p>{tr('0 为逐包发送；1～200 Hz 为上位机转发上限。本机设置立即生效，无需保存到仿真机。', '0 sends every packet; 1–200 Hz caps forwarding from this computer. Applies immediately and does not require saving to the simulator.')}</p>
            {plotRateStatus && <small role="status">{plotRateStatus}</small>}
          </div></section>}
          {tab === '数值积分' && <section><h3>{tr('数值积分','Numerical Integration')}</h3><p>{tr('修改后需重新加载模型。','Reload the model to apply changes.')}</p><div className="sim-config-grid">
            {([['rotationalRate',tr('旋转角速度','Rotational rate')],['translationalRate',tr('平移速度','Translational rate')],['rotationalPosition',tr('旋转姿态','Rotational position')],['translationalPosition',tr('平移位置','Translational position')]] as const).map(([key,label]) => <SelectField key={key} label={label} value={String(config.integrators[key])} onChange={(v:any)=>set('integrators',key,Number(v))}>{integratorOptions(isZh)}</SelectField>)}
          </div></section>}
          {tab === '初始状态' && <><section aria-label={tr('仿真机默认位置', 'Simulator default position')}><h3>{tr('仿真机默认位置', 'Simulator default position')}</h3>
            <p>{tr('所有模型共用的 GPS 位置。模型没有初始化位置时使用；模型自身的位置及实例覆盖优先。', 'Shared GPS position used when a model has no initial position. Model settings and instance overrides take precedence.')}</p>
            {simulatorPosition && <div className="sim-config-grid">{([
              ['latitudeDeg', tr('默认纬度', 'Default latitude'), '°', 0.0000001],
              ['longitudeDeg', tr('默认经度', 'Default longitude'), '°', 0.0000001],
              ['altitudeM', tr('默认模型海拔', 'Default aircraft altitude'), 'm', 0.01],
              ['terrainAltitudeM', tr('默认地面海拔', 'Default terrain altitude'), 'm', 0.01],
            ] as const).map(([key, label, unit, step]) => <NumberField key={key} label={label} value={simulatorPosition[key]} unit={unit} step={step}
              onChange={(value: number) => { setSimulatorPosition(current => current && ({ ...current, [key]: value })); setSimulatorPositionMessage(''); }} />)}</div>}
            <div className="sim-config-default-position-actions"><button type="button" disabled={simulatorPositionSaving || !simulatorPosition || JSON.stringify(simulatorPosition) === simulatorPositionBaseline} onClick={() => void saveSimulatorPosition()}>{tr('保存仿真机默认位置', 'Save simulator default position')}</button>
              <button type="button" disabled={simulatorPositionSaving || !!simulatorPosition && JSON.stringify(simulatorPosition) !== simulatorPositionBaseline} onClick={() => setSimulatorPositionRevision(value => value + 1)}>{tr('重新读取', 'Reload')}</button>
              {simulatorPositionMessage && <small role="status">{simulatorPositionMessage}</small>}</div>
          </section><section className="sim-config-model-initial"><h3>{tr('模型初始状态','Model initial state')}</h3>
            <p>{tr('模型模板中全零的位置表示未设置，将读取初始化文件；文件未设置的字段使用上面的仿真机默认值。', 'An all-zero template position is unset. The initialization file is used first; missing fields use the simulator defaults above.')}</p><div className="sim-config-grid">
            {([['latitudeDeg',tr('纬度','Latitude'),'°'],['longitudeDeg',tr('经度','Longitude'),'°'],['altitudeM',tr('海拔','Altitude'),'m'],['rollDeg','Roll','°'],['pitchDeg','Pitch','°'],['yawDeg','Yaw','°'],['airspeedMps',tr('初始空速','Initial airspeed'),'m/s']] as const).map(([key,label,unit]) => <NumberField key={key} label={label} value={config.initial[key]} step={0.1} unit={unit} onChange={(v:any)=>set('initial',key,v)} />)}
            <label className="sim-config-check"><input type="checkbox" checked={config.initial.trim} onChange={e=>set('initial','trim',e.target.checked)} />{tr('启动时执行配平','Trim on startup')}</label>
          </div></section></>}
          {tab === '环境模型' && <section><h3>{tr('环境模型','Environment Model')}</h3><p>{tr('大气与湍流参数支持实时调参；环境风请点击“应用风场”。保存后下次启动保留。','Atmosphere and turbulence edits apply live; click Apply wind for wind changes. Save to retain for the next start.')}</p><div className="sim-config-grid">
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
          {tab === 'MCAP日志' && <section><h3>{tr('MCAP日志','MCAP Logging')}</h3><div className="sim-config-grid">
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
          {tab === '性能与安全' && <section><h3>{tr('性能与安全','Performance & Safety')}</h3><div className="sim-config-grid">
            <NumberField label={tr('CPU核心','CPU core')} value={config.safety.cpuCore} min={0} onChange={(v:any)=>set('safety','cpuCore',v)} /><NumberField label={tr('任务优先级','Task priority')} value={config.safety.taskPriority} min={1} onChange={(v:any)=>set('safety','taskPriority',v)} /><NumberField label={tr('任务栈','Task stack')} value={config.safety.stackKb} min={64} unit="KiB" onChange={(v:any)=>set('safety','stackKb',v)} />
            <NumberField label={tr('FDM超时阈值','FDM timeout')} value={config.safety.fdmTimeoutMs} step={0.1} unit="ms" onChange={(v:any)=>set('safety','fdmTimeoutMs',v)} /><NumberField label={tr('CPU告警','CPU warning')} value={config.safety.cpuWarningPercent} unit="%" onChange={(v:any)=>set('safety','cpuWarningPercent',v)} /><NumberField label={tr('RAM告警','RAM warning')} value={config.safety.ramWarningPercent} unit="%" onChange={(v:any)=>set('safety','ramWarningPercent',v)} />
            <NumberField label={tr('飞控预检重启超时','Flight controller preflight reboot timeout')} value={preflightTimeout} min={0} unit="s" onChange={(v: number) => set('safety', 'preflightRebootTimeoutSec', v)} />
            <p className="sim-config-readonly">{tr('模型运行时，若 HIL 飞控持续报告预检未通过，仿真机将请求重启飞控。每次加载模型最多一次。设为 0 可关闭。', 'While the model runs, the simulator requests a reboot if the HIL flight controller keeps reporting failed preflight checks. Limited to once per model load. Set to 0 to disable.')}</p>
            <label className="sim-config-check"><input type="checkbox" checked={config.safety.nanCheck} onChange={e=>set('safety','nanCheck',e.target.checked)} />{tr('NaN/Inf检测','NaN/Inf detection')}</label><SelectField label={tr('异常处理','Fault action')} value={config.safety.faultAction} onChange={(v:any)=>set('safety','faultAction',v)}><option value="stop">{tr('停止仿真','Stop simulation')}</option><option value="pause">{tr('暂停','Pause')}</option><option value="restart">{tr('重新加载','Reload')}</option></SelectField>
            <label className="sim-config-check"><input type="checkbox" checked={config.diagnostics.usbDebugPrint} onChange={e=>set('diagnostics','usbDebugPrint',e.target.checked)} />{tr('USB 调试打印','USB debug prints')}</label>
            <p className="sim-config-readonly">{tr('默认关闭 USB 状态和收发统计打印。保存后重新加载模型生效；开启可用于排查通信问题。', 'USB status and transfer statistics are off by default. Save and reload the model to apply; enable when diagnosing communication issues.')}</p>
          </div></section>}
          {tab === '固件升级' && <section className="firmware-upgrade-page">
            <h3>{tr('固件升级', 'Firmware Upgrade')}</h3>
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
        <span role="status">{tab === '固件升级' ? firmwareStatus : tab === '系统设置' ? networkStatus : status}</span>
        {tab === '固件升级' && rebootToken && <div className="firmware-reboot-entry">
          <button type="button" className="primary" disabled={firmwareUpdating} onClick={openFirmwareReboot}>{tr('重启仿真机', 'Reboot simulator')}</button>
        </div>}
        {tab === '系统设置' ? <div>
          <button type="button" className="primary" disabled={!networkCanSave} onClick={() => void applyNetwork()}>
            {networkSaving ? tr('保存中…', 'Saving…') : tr('保存并应用', 'Save & Apply')}
          </button>
        </div> : tab !== '固件升级' && <>
          {serialized !== baseline && <label className="model-commit-note">
            <span>{tr('提交说明（选填）', 'Commit message (optional)')}</span>
            <input value={commitNote} disabled={saving} maxLength={MODEL_COMMIT_NOTE_LIMIT}
              placeholder={tr('例如调整仿真步长', 'For example, adjust the time step')}
              onChange={event => setCommitNote(event.target.value)} />
          </label>}
          <div>
            <button disabled={saving} onClick={() => setConfig(defaults)}>{tr('恢复默认值', 'Restore Defaults')}</button>
            <button className="primary" disabled={saving || serialized === baseline} onClick={() => void save()}>
              {saving ? tr('保存中…', 'Saving…') : tr('保存到仿真机', 'Save to Simulator')}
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
