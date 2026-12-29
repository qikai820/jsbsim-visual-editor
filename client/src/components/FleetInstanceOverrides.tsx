import { useEffect, useState } from 'react';
import { uiText } from '../i18n';
import { useFlowStore } from '../store/flowStore';
import { instanceNetwork, usbConflict, modelGeocentricToGpsLatitude, normalizeFleetNetworkOverrides,
  type FleetInitialOverrides, type FleetInitialPose, type FleetNetworkOverrides } from '../utils/fleetModelGroups';
import { readFleetUsbDevice, readHilEndpoints, readHilEndpointsFromNodes, type HilEndpointKey, type HilEndpoints } from '../utils/hilEndpoints';
import { ftpDownloadModel, ftpDownloadSimConfig, isTauri } from '../utils/tauriApi';

export interface FleetOverrideProps {
  localHil?: 'bundled' | 'custom';
  initialOverrides: FleetInitialOverrides;
  onInitialOverridesChange: (update: (current: FleetInitialOverrides) => FleetInitialOverrides) => void;
  networkOverrides: FleetNetworkOverrides;
  onNetworkOverridesChange: (update: (current: FleetNetworkOverrides) => FleetNetworkOverrides) => void;
}

const positionFields = [
  ['latitudeDeg', '纬度', 'Latitude', '°'], ['longitudeDeg', '经度', 'Longitude', '°'], ['altitudeM', '海拔', 'Elevation', 'm'],
] as const;
const attitudeFields = [
  ['rollDeg', 'Roll', 'Roll', '°'], ['pitchDeg', 'Pitch', 'Pitch', '°'], ['yawDeg', 'Yaw', 'Yaw', '°'],
] as const;
const initialFields = [...positionFields, ...attitudeFields];
type InitialDraft = Record<keyof FleetInitialPose, string>;
const endpointKeys = ['input', 'sensor', 'gps'] as const;

function readInitialPose(config: any): FleetInitialPose {
  const pose = Object.fromEntries(initialFields.map(([key]) =>
    [key, typeof config?.initial?.[key] === 'number' ? config.initial[key] : 0])) as FleetInitialPose;
  if (config?.initial?.latitudeKind !== 'geodetic') {
    pose.latitudeDeg = modelGeocentricToGpsLatitude(pose.latitudeDeg, pose.altitudeM);
  }
  return pose;
}

function initialDraft(pose: FleetInitialPose): InitialDraft {
  return Object.fromEntries(initialFields.map(([key]) => [key, String(pose[key])])) as InitialDraft;
}

export function parseInitialDraft(draft: InitialDraft): FleetInitialPose {
  const pose = {} as FleetInitialPose;
  for (const [key, zh, en] of initialFields) {
    const value = draft[key].trim();
    if (!value || !Number.isFinite(Number(value))) {
      throw new Error(uiText("{0}必须是有限数值。", "{0} must be a finite number.", uiText(zh, en)));
    }
    pose[key] = Number(value);
  }
  if (Math.abs(pose.latitudeDeg) > 90) throw new Error(uiText("纬度必须在 -90～90° 之间。", "Latitude must be between −90° and 90°."));
  if (Math.abs(pose.longitudeDeg) > 180) throw new Error(uiText("经度必须在 -180～180° 之间。", "Longitude must be between −180° and 180°."));
  if (pose.altitudeM < -1000 || pose.altitudeM > 100000) throw new Error(uiText("海拔必须在 -1000～100000 m 之间。", "Elevation must be between −1,000 and 100,000 m."));
  if ([pose.rollDeg, pose.pitchDeg, pose.yawDeg].some(value => Math.abs(value) > 360)) {
    throw new Error(uiText("姿态角必须在 -360～360° 之间。", "Attitude angles must be between −360° and 360°."));
  }
  return pose;
}

function instanceModelEndpoints(endpoints: HilEndpoints, id: string): HilEndpoints {
  const offset = Number(id) - 1;
  return Object.fromEntries(endpointKeys.map(key => {
    const endpoint = endpoints[key];
    return [key, endpoint ? { ...endpoint,
      port: /^\d+$/.test(endpoint.port) ? String(Number(endpoint.port) + offset) : endpoint.port,
    } : null];
  })) as HilEndpoints;
}

export function useFleetInstanceOverrides({
  instanceId, model, initialOverrides, onInitialOverridesChange, networkOverrides, onNetworkOverridesChange,
  loadInitial = true, loadHil = true, allowUsb: fleetUsb = false, localHil,
}: FleetOverrideProps & {
  instanceId: string; model: string; loadInitial?: boolean; loadHil?: boolean; allowUsb?: boolean;
}) {
  const desktop = !!localHil && instanceId === '01';
  const allowUsb = desktop || fleetUsb;
  const defaultLink = localHil === 'bundled'
    ? uiText("软件飞控 · PX4 SITL", "Software controller · PX4 SITL")
    : uiText("使用本地配置的 HIL 目标", "Use local HIL target");
  const identity = instanceId + ':' + model;
  const initialPath = `config/models/${model.replace(/[^a-zA-Z0-9_.-]/g, '_')}.json`;
  const initialOverride = initialOverrides[instanceId];
  const stored = networkOverrides[instanceId];
  const networkOverride = instanceNetwork(stored);
  const [usbEdit, setUsbEdit] = useState<number | null>();
  const usbPort = usbEdit === undefined ? stored?.usbPort : usbEdit ?? undefined;
  const usbEdited = allowUsb && usbPort !== stored?.usbPort;
  const [initialSource, setInitialSource] = useState<{ identity: string; pose: FleetInitialPose; terrainAltitudeM?: number; error?: string }>();
  const [hilSource, setHilSource] = useState<{ identity: string; display: HilEndpoints | null; usbDevice?: string | null; editorDirty?: boolean; error?: string }>();
  const [initialEdit, setInitialEdit] = useState<{ enabled: boolean; values: InitialDraft }>();
  const [hilEdit, setHilEdit] = useState<{ enabled: boolean; values: HilEndpoints }>();
  const [initialMessage, setInitialMessage] = useState('');
  const [hilMessage, setHilMessage] = useState('');
  const [initialError, setInitialError] = useState('');
  const [hilError, setHilError] = useState('');
  const [initialRevision, setInitialRevision] = useState(0);
  const [hilRevision, setHilRevision] = useState(0);
  const [initialReading, setInitialReading] = useState(false);
  const [hilReading, setHilReading] = useState(false);

  useEffect(() => {
    setInitialEdit(undefined); setHilEdit(undefined); setUsbEdit(undefined);
    setInitialMessage(''); setHilMessage('');
    setInitialError(''); setHilError('');
  }, [identity]);

  useEffect(() => {
    if (!loadInitial || !model) return;
    let active = true;
    setInitialReading(true);
    const fallback = (error: string) => setInitialSource({ identity, pose: readInitialPose({}), error });
    if (!isTauri) {
      fallback(uiText("模型基础值未读取，0 为占位。", "Model values are unavailable. Zeros are placeholders."));
      setInitialReading(false);
      return;
    }
    void ftpDownloadSimConfig(initialPath).then(result => {
      if (!active) return;
      const config = JSON.parse(result.content);
      const terrainAltitudeM = config?.initial?.terrainAltitudeM;
      setInitialSource({ identity, pose: readInitialPose(config),
        terrainAltitudeM: typeof terrainAltitudeM === 'number' && Number.isFinite(terrainAltitudeM) ? terrainAltitudeM : undefined });
    }).catch(error => {
      if (active) fallback(uiText("模型基础值读取失败，0 为占位：{0}", "Model values could not be read. Zeros are placeholders: {0}", String(error)));
    }).finally(() => { if (active) setInitialReading(false); });
    return () => { active = false; setInitialReading(false); };
  }, [loadInitial, model, identity, initialPath, initialRevision]);

  useEffect(() => {
    if (!loadHil || !model) return;
    let active = true;
    setHilReading(true);
    if (!isTauri) {
      setHilSource({ identity, display: null, error: uiText("请在桌面端连接仿真机后读取模型 XML。", "Connect from the desktop app to read the model XML.") });
      setHilReading(false);
      return;
    }
    void ftpDownloadModel(model).then(result => {
      if (!active) return;
      const usbDevice = readFleetUsbDevice(result.xml);
      const remote = readHilEndpoints(result.xml, !!usbDevice, desktop);
      if (usbDevice && !Object.values(remote).some(Boolean)) {
        setHilSource({ identity, display: null, usbDevice });
        return;
      }
      const state = useFlowStore.getState();
      const mainPath = `aircraft/${model}/${model}.xml`;
      let display = remote;
      if (state.xmlFiles.some(file => file.category === 'main' && file.path === mainPath)) {
        const editor = readHilEndpointsFromNodes(state.nodes);
        display = { input: remote.input && (editor.input || remote.input),
          sensor: remote.sensor && (editor.sensor || remote.sensor), gps: remote.gps && (editor.gps || remote.gps) };
      }
      setHilSource({ identity, usbDevice, display: instanceModelEndpoints(display, instanceId),
        editorDirty: JSON.stringify(display) !== JSON.stringify(remote) });
    }).catch(error => {
      if (active) setHilSource({ identity, display: null, error: uiText("读取 {0} 的模型 XML 失败：{1}", "Failed to read model XML for {0}: {1}", model, String(error)) });
    }).finally(() => { if (active) setHilReading(false); });
    return () => { active = false; setHilReading(false); };
  }, [loadHil, model, identity, instanceId, hilRevision, desktop]);

  const initialBase = initialSource?.identity === identity ? initialSource : undefined;
  const hilBase = hilSource?.identity === identity ? hilSource : undefined;
  const modelSerialDevice = hilBase?.display === null ? hilBase.usbDevice : undefined;
  const initialStored = initialOverride || initialBase?.pose;
  const hilStored = networkOverride || hilBase?.display;
  const initialEnabled = initialEdit?.enabled ?? !!initialOverride;
  const hilEnabled = !modelSerialDevice && (hilEdit?.enabled ?? !!networkOverride);
  const initialValues = initialEnabled && initialEdit ? initialEdit.values :
    !initialEnabled && initialBase ? initialDraft(initialBase.pose) : initialStored && initialDraft(initialStored);
  const hilDraft = modelSerialDevice ? null :
    hilEnabled && hilEdit ? hilEdit.values : !hilEnabled && hilBase?.display ? hilBase.display : hilStored;
  const initialEdited = !!initialEdit && (initialEdit.enabled !== !!initialOverride ||
    initialEdit.enabled && JSON.stringify(initialEdit.values) !== JSON.stringify(initialStored && initialDraft(initialStored)));
  const hilEdited = usbEdited || !!hilEdit && (hilEdit.enabled !== !!networkOverride ||
    hilEdit.enabled && JSON.stringify(hilEdit.values) !== JSON.stringify(hilStored));

  function changeInitial(enabled: boolean, values: InitialDraft) {
    setInitialEdit({ enabled, values });
    setInitialError(''); setInitialMessage('');
  }

  function changeHil(enabled: boolean, values: HilEndpoints) {
    setHilEdit({ enabled, values });
    setHilError(''); setHilMessage('');
  }

  function saveInitial() {
    if (!initialEdit || !initialEdited || initialReading) return;
    try {
      const pose = initialEdit.enabled ? parseInitialDraft(initialEdit.values) : undefined;
      onInitialOverridesChange(current => {
        const next = { ...current };
        if (pose) next[instanceId] = pose;
        else delete next[instanceId];
        return next;
      });
      setInitialEdit(undefined);
      setInitialMessage(pose ? savedMessage(instanceId) : uiText("已恢复使用模型初始状态。", "Model initial state restored."));
      setInitialError('');
    } catch (error) {
      setInitialError(error instanceof Error ? error.message : String(error));
    }
  }

  function saveHil() {
    if (!hilEdited || hilReading) return;
    if (allowUsb && usbPort != null) {
      const conflict = usbConflict(networkOverrides, instanceId, usbPort);
      if (conflict) { setHilError(conflict); return; }
    }
    const value = hilEdit ? (hilEdit.enabled ? normalizeFleetNetworkOverrides({ [instanceId]: hilEdit.values })[instanceId] : undefined)
      : networkOverride;
    if (hilEdit?.enabled && (!value || (desktop && !endpointKeys.every(key => value[key]?.ip)))) {
      setHilError(uiText("请检查 IP 和端口；端口须为 1～65535。", "Check IP and port. Ports must be within 1–65535."));
      return;
    }
    onNetworkOverridesChange(current => {
      const next = { ...current };
      if (usbPort != null) next[instanceId] = { input: null, sensor: null, gps: null, ...value, usbPort };
      else if (value) next[instanceId] = value;
      else delete next[instanceId];
      return next;
    });
    setHilEdit(undefined); setUsbEdit(undefined);
    setHilMessage(desktop
      ? uiText("实例 {0} 的飞控接口已保存，下次启动或重新运行生效。", "Controller for instance {0} saved. Applies on start or restart.", instanceId)
      : allowUsb && usbPort != null
      ? uiText("已保存实例 {0} 的 USB 端口 /dev/ttyACM{1}，下次多机启动生效。", "Saved /dev/ttyACM{1} for instance {0} on the next fleet start.", instanceId, usbPort)
      : value
      ? uiText("实例 {0} 的 HIL 端口已保存，下次启动生效。", "HIL ports saved for instance {0}. They apply on the next start.", instanceId)
      : uiText("已恢复使用模型 HIL 输入与输出。", "Model HIL settings restored."));
    setHilError('');
  }

  return {
    instanceId, model, initialPath, initialBase, hilBase, initialValues, hilDraft, initialEnabled, hilEnabled,
    initialEdited, hilEdited, initialLoading: initialReading, hilLoading: hilReading,
    initialError, hilError, initialMessage, hilMessage, changeInitial, changeHil, saveInitial, saveHil,
    toggleInitial: (enabled: boolean) => {
      if (!initialValues) return;
      const terrainAltitudeM = initialBase?.terrainAltitudeM;
      const values = enabled && terrainAltitudeM !== undefined && !initialOverride
        ? { ...initialValues, altitudeM: String(terrainAltitudeM) } : initialValues;
      changeInitial(enabled, values);
    },
    allowUsb, usbPort, modelSerialDevice, networkOverrides, desktop, defaultLink,
    changeUsb: (port: number | null) => {
      if (port != null) setHilEdit(undefined);
      setUsbEdit(port);
      setHilError(''); setHilMessage('');
    },
    initialStatus: sourceLabel(initialEdited, initialEnabled),
    hilStatus: hilEdited ? uiText("有未保存修改", "Unsaved changes")
      : allowUsb && usbPort != null ? `USB · /dev/ttyACM${usbPort}`
      : desktop ? (hilEnabled ? uiText("实例 UDP 配置", "Instance UDP settings") : defaultLink)
      : modelSerialDevice ? uiText("继承模型串口 · {0}", "Inherited model serial port · {0}", modelSerialDevice)
      : hilEnabled ? uiText("实例独立配置", "Instance-specific settings") : uiText("继承模型端口", "Inherited model ports"),
    reloadInitial: () => { setInitialEdit(undefined); setInitialRevision(value => value + 1); },
    reloadHil: () => { setHilEdit(undefined); setHilRevision(value => value + 1); },
  };
}

function savedMessage(id: string) {
  return uiText("实例 {0} 的覆盖已保存到当前编组，下次启动生效。", "Instance {0} override saved to the current fleet. Applies on the next start.", id);
}

function sourceLabel(edited: boolean, enabled: boolean) {
  if (edited) return uiText("有未保存修改", "Unsaved changes");
  return enabled ? uiText("使用仿真组覆盖", "Using fleet override") : uiText("使用模型基础值", "Using model defaults");
}

type Editor = ReturnType<typeof useFleetInstanceOverrides>;

export function FleetInitialOverrideFields({ editor }: { editor: Editor }) {
  const { instanceId, model, initialPath, initialValues, initialEnabled, initialLoading, initialEdited } = editor;
  return <div className="multi-sim-expand-body">
    <div className="multi-sim-panel-tools">
      <small>{model ? initialPath : uiText("请先选择模型", "Select a model first")}</small>
      <button type="button" disabled={!model || initialLoading || initialEdited} onClick={editor.reloadInitial}>{uiText("重新读取", "Read again")}</button>
    </div>
    {initialLoading && <p role="status">{uiText("正在读取仿真机初始状态…", "Reading model initial state…")}</p>}
    {initialValues && <div className="multi-sim-initial-groups">
      <label className="multi-sim-initial-toggle">
        <input type="checkbox" checked={initialEnabled} disabled={initialLoading} onChange={event => editor.toggleInitial(event.target.checked)} />
        {uiText("启用实例覆盖", "Enable instance override")}
      </label>
      {([['初始位置', 'Initial position', positionFields], ['初始姿态', 'Initial attitude', attitudeFields]] as const).map(([zh, en, fields]) =>
        <div key={en}><h4>{uiText(zh, en)}</h4><div className="multi-sim-initial-fields">
          {fields.map(([key, zhLabel, enLabel, unit]) => {
            const label = initialEnabled && key === 'altitudeM' ? uiText("地面海拔", "Terrain elevation") : uiText(zhLabel, enLabel);
            return <label key={key}>{label}<span>
              <input type="number" step="any" aria-label={uiText("实例 {0} {1}", "Instance {0} {1}", instanceId, label)}
                value={initialValues[key]} disabled={!initialEnabled || initialLoading}
                onChange={event => editor.changeInitial(true, { ...initialValues, [key]: event.target.value })} />
              <em>{unit}</em>
            </span></label>;
          })}
        </div></div>)}
    </div>}
    <p className="multi-sim-hil-note">{uiText("开启覆盖后，经纬度按 GPS 坐标解释，海拔为地面海拔。覆盖随实例启动发送。", "Overrides use GPS coordinates and terrain elevation. They are sent on instance start.")}</p>
    {editor.initialBase?.error && <p className="multi-sim-error" role="alert">{editor.initialBase.error}</p>}
    {editor.initialError && <p className="multi-sim-error" role="alert">{editor.initialError}</p>}
    {editor.initialMessage && <p className="multi-sim-hil-success" role="status">{editor.initialMessage}</p>}
  </div>;
}

const hilFields = [
  ['input', 'Input · 执行器接收', 'Input · Actuator receiver', '仿真机监听 IP', 'Simulator listen IP', '仿真机监听端口', 'Simulator listen port'],
  ['sensor', 'Output · HIL_SENSOR', 'Output · HIL_SENSOR', 'PX4 目标 IP', 'PX4 destination IP', 'PX4 接收端口', 'PX4 receive port'],
  ['gps', 'Output · HIL_GPS', 'Output · HIL_GPS', 'PX4 目标 IP', 'PX4 destination IP', 'PX4 接收端口', 'PX4 receive port'],
] as const;

export function FleetHilOverrideFields({ editor }: { editor: Editor }) {
  const { instanceId, model, hilDraft, hilEnabled, hilLoading, hilEdited } = editor;
  function change(key: HilEndpointKey, field: 'ip' | 'port', value: string) {
    if (!hilDraft) return;
    const endpoint = hilDraft[key];
    if (endpoint) editor.changeHil(true, { ...hilDraft, [key]: { ...endpoint, [field]: value } });
  }
  return <div className="multi-sim-expand-body">
    <div className="multi-sim-panel-tools">
      <small>{model ? `aircraft/${model}/${model}.xml` : uiText("请先选择模型", "Select a model first")}</small>
      <button type="button" disabled={!model || hilLoading || hilEdited} onClick={editor.reloadHil}>{uiText("重新读取", "Read again")}</button>
    </div>
    {hilLoading && <p role="status">{uiText("正在读取模型 XML…", "Reading model XML…")}</p>}
    {editor.hilBase?.editorDirty && <p className="multi-sim-hil-note">{uiText("基础值包含模型编辑器中尚未写入仿真机的修改。", "Model defaults include editor changes pending upload.")}</p>}
    {!editor.allowUsb && editor.modelSerialDevice && <div className="multi-sim-usb">
      <strong>{uiText("模型 HIL 串口", "Model HIL serial port")}</strong> <code>{editor.modelSerialDevice}</code>
      <p className="multi-sim-hil-note">{uiText("在多机仿真中可以为实例指定 USB 飞控端口。", "Use the fleet workspace to assign a USB flight controller port to this instance.")}</p>
    </div>}
    {editor.allowUsb && (editor.hilBase?.usbDevice || editor.networkOverrides[instanceId]?.usbPort != null ||
      (editor.desktop && hilDraft?.input && hilDraft.sensor)) &&
      <div className="multi-sim-usb">
        <label>{uiText("USB 飞控端口", "USB flight controller")}
          <select aria-label={uiText("实例 {0} USB 端口", "Instance {0} USB port", instanceId)}
            disabled={hilLoading} value={editor.usbPort ?? ''}
            onChange={event => editor.changeUsb(event.target.value === '' ? null : Number(event.target.value))}>
            <option value="">{hilEnabled ? uiText("使用下方网口配置", "Use UDP settings below")
              : editor.desktop ? editor.defaultLink
              : uiText("继承模型设置", "Use model settings") + (editor.hilBase?.usbDevice ? ` · ${editor.hilBase.usbDevice}` : '')}</option>
            {Array.from({ length: 32 }, (_, port) => {
              const owner = Object.keys(editor.networkOverrides).find(id => id !== instanceId && editor.networkOverrides[id]?.usbPort === port);
              return <option key={port} value={port} disabled={!!owner || (!editor.desktop && !editor.hilBase?.usbDevice)}>
                /dev/ttyACM{port}{owner ? uiText(" · 实例 {0} 已选", " · assigned to {0}", owner) : ''}
              </option>;
            })}
          </select>
        </label>
        <p className="multi-sim-hil-note">{editor.desktop
          ? uiText("选择电脑上的 USB 飞控，或留空并勾选独立 HIL 端口使用 UDP。两项都不选时使用{0}。", "Select a USB controller or enable instance HIL ports for UDP. Default: {0}.", editor.defaultLink)
          : uiText("仅多机仿真生效。指定端口后，执行器、传感器和 GPS 共用该 USB 设备，保留模型波特率。", "Fleet only. Actuators, sensors and GPS share this USB device at the model baud rate.")}</p>
        {editor.usbPort != null && usbConflict(editor.networkOverrides, instanceId, editor.usbPort) &&
          <p className="multi-sim-error" role="alert">{usbConflict(editor.networkOverrides, instanceId, editor.usbPort)}</p>}
      </div>}
    {hilDraft && (!editor.allowUsb || editor.usbPort == null) && <>
      <label className="multi-sim-override-toggle">
        <input type="checkbox" checked={hilEnabled} disabled={hilLoading || !Object.values(hilDraft).some(Boolean)}
          onChange={event => editor.changeHil(event.target.checked, hilDraft)} />
        {uiText("使用独立 HIL 端口", "Use instance-specific HIL ports")}
      </label>
      <div className="multi-sim-hil-rows">{hilFields.map(([key, zh, en, ipZh, ipEn, portZh, portEn]) => {
        const endpoint = hilDraft[key];
        const title = uiText(zh, en);
        return <div className="multi-sim-hil-row" key={key}><strong>{title}</strong>{endpoint ? <>
          <label>{uiText(ipZh, ipEn)}<input value={endpoint.ip} disabled={!hilEnabled || hilLoading}
            aria-label={uiText("实例 {0} {1} {2}", "Instance {0} {1} {2}", instanceId, title, uiText(ipZh, ipEn))}
            onChange={event => change(key, 'ip', event.target.value)} /></label>
          <label>{uiText(portZh, portEn)}<input value={endpoint.port} inputMode="numeric" disabled={!hilEnabled || hilLoading}
            aria-label={uiText("实例 {0} {1} {2}", "Instance {0} {1} {2}", instanceId, title, uiText(portZh, portEn))}
            onChange={event => change(key, 'port', event.target.value)} /></label>
        </> : <span>{uiText("模型 XML 未配置此通道", "Channel absent from the model XML")}</span>}</div>;
      })}</div>
      <p className="multi-sim-hil-note">{uiText("独立配置使用填写的实际端口，下次启动或重新运行时生效。PX4 的执行器回传端口须与仿真机监听端口对应。", "Instance-specific ports are used as entered on the next start or restart. The PX4 actuator return port must match the simulator listen port.")}</p>
    </>}
    {editor.hilBase?.error && <p className="multi-sim-error" role="alert">{editor.hilBase.error}</p>}
    {editor.hilError && <p className="multi-sim-error" role="alert">{editor.hilError}</p>}
    {editor.hilMessage && <p className="multi-sim-hil-success" role="status">{editor.hilMessage}</p>}
  </div>;
}
