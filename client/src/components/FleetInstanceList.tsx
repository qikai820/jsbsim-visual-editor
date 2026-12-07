import { uiText } from '../i18n';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { SimInstanceSummary } from '../utils/tauriApi';
import { isTauri, simInstanceFields } from '../utils/tauriApi';
import { fleetSlotIds, MAX_FLEET_SLOTS } from '../utils/fleetModelGroups';
import {
  BUILTIN_FLEET_FIELDS, DEFAULT_FLEET_COLUMN_GAP, DEFAULT_FLEET_LIST_FIELDS,
  FLEET_LIST_DISPLAY_KEY, MAX_FLEET_COLUMN_GAP,
  MAX_FLEET_LIST_FIELDS, canonicalFleetPropertyPath, fleetFieldIcon, fleetFieldLabel,
  fleetFieldValue, normalizeFleetColumnGap, normalizeFleetListFields,
  readFleetListDisplay, type FleetListField,
} from '../utils/fleetListDisplay';
import './FleetInstanceList.css';

const FRESH_MS = 2000;
const DISCONNECTED_MS = 10000;

type IconName = 'up' | 'right' | 'time' | 'unlock';

// The simple paths match QGroundControl's InstrumentValueIcons used by its telemetry bar.
const ICON_PATHS: Record<IconName, string> = {
  up: 'M9 3.828 2.929 9.899 1.515 8.485 10 0l.707.707 7.778 7.778-1.414 1.414L11 3.828V20H9z',
  right: 'm16.172 9-6.071-6.071 1.414-1.414L20 10l-.707.707-7.778 7.778-1.414-1.414L16.172 11H0V9z',
  time: 'M10 20a10 10 0 1 1 0-20 10 10 0 0 1 0 20m0-2a8 8 0 1 0 0-16 8 8 0 0 0 0 16m-1-7.59V4h2v5.59l3.95 3.95-1.41 1.41z',
  unlock: 'M4 8V6a6 6 0 1 1 12 0h-3v2h4a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2v-8c0-1.1.9-2 2-2zm5 6.73V17h2v-2.27a2 2 0 1 0-2 0M7 6v2h6V6a3 3 0 0 0-6 0',
};

function FleetIcon({ name }: { name: IconName }) {
  return <svg className="fleet-icon" viewBox="0 0 20 20" aria-hidden="true"><path d={ICON_PATHS[name]} /></svg>;
}

type SlotActionIconName = 'add' | 'remove' | 'copy' | 'paste';
function SlotActionIcon({ name }: { name: SlotActionIconName }) {
  return <svg className="fleet-slot-action-icon" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === 'add' && <path d="M12 5v14M5 12h14" />}
    {name === 'remove' && <><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" /><path d="M10 10v6M14 10v6" /></>}
    {name === 'copy' && <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>}
    {name === 'paste' && <><path d="M8 4h8M9 3h6v3H9zM8 6H6a2 2 0 0 0-2 2v12h12" /><path d="M16 6h2a2 2 0 0 1 2 2v5M12 17h8m-3-3 3 3-3 3" /></>}
  </svg>;
}

function MiniHud({ id, item, fresh }: { id: string; item: SimInstanceSummary | null; fresh: boolean }) {
  const clipId = useId().replace(/:/g, '');
  const roll = item?.roll_deg;
  const pitch = item?.pitch_deg;
  const yaw = item?.yaw_deg;
  const attitudeValid = fresh && typeof roll === 'number' && Number.isFinite(roll)
    && typeof pitch === 'number' && Number.isFinite(pitch);
  const bank = attitudeValid ? Math.max(-80, Math.min(80, roll)) : 0;
  const pitchShift = attitudeValid ? Math.max(-15, Math.min(15, pitch * 0.7)) : 0;
  const heading = attitudeValid && typeof yaw === 'number' && Number.isFinite(yaw)
    ? `${String(Math.round(((yaw % 360) + 360) % 360)).padStart(3, '0')}°` : '---';
  const label = attitudeValid
    ? uiText("实例 {0} 姿态：Roll {1}°，Pitch {2}°，航向 {3}", "Instance {0} Posture: Roll {1}°, Pitch {2}°, heading {3}", id, roll!.toFixed(1), pitch!.toFixed(1), heading)
    : uiText("实例 {0} 暂无新鲜姿态数据", "Instance {0} No fresh attitude data available", id);
  return <svg className={`fleet-mini-hud${attitudeValid ? '' : ' offline'}`} viewBox="0 0 56 56"
      role="img" aria-label={label}>
    <defs><clipPath id={clipId}><rect x="1" y="1" width="54" height="54" rx="7" /></clipPath></defs>
    <g clipPath={`url(#${clipId})`}>
      <g transform={`translate(0 ${pitchShift}) rotate(${-bank} 28 28)`}>
        <rect x="-30" y="-30" width="116" height="58" fill="#6ea8cc" />
        <rect x="-30" y="28" width="116" height="58" fill="#b68f70" />
        <line x1="-30" y1="28" x2="86" y2="28" stroke="#f8f2e9" strokeWidth="2" />
      </g>
      <path d="M8 31h12l8 4 8-4h12" fill="none" stroke="#fff" strokeWidth="2" />
      <circle cx="28" cy="31" r="2" fill="#fff" />
      <text x="28" y="10" textAnchor="middle" fill="#fff" fontSize="8" fontWeight="700">{heading}</text>
      <rect x="2" y="41" width="21" height="13" rx="3" fill="rgba(20,41,54,.75)" />
      <text x="12.5" y="51" textAnchor="middle" fill="#fff" fontSize="10" fontWeight="700">{id}</text>
    </g>
    <rect x="1" y="1" width="54" height="54" rx="7" fill="none" stroke="#8ab9d4" strokeWidth="1.5" />
  </svg>;
}

function instanceState(item: SimInstanceSummary | null, connected: boolean) {
  const age = item?.age_ms ?? Infinity;
  if (!item) return { name: uiText('待接入', 'Awaiting Connection'), dot: 'offline', fresh: false };
  if (!connected || age >= DISCONNECTED_MS) return { name: uiText('未连接', 'Disconnected'), dot: 'offline', fresh: false };
  if (age >= FRESH_MS) return { name: uiText('遥测延迟', 'Telemetry Delayed'), dot: 'delayed', fresh: false };
  if (item.state === 'fault') return { name: uiText('故障', 'Fault'), dot: 'fault', fresh: true };
  if (item.state === 'paused') return { name: uiText('已暂停', 'Paused'), dot: 'paused', fresh: true };
  if (item.state === 'stopped') return { name: uiText('已停止', 'Stopped'), dot: 'offline', fresh: true };
  if (item.state === 'running') return { name: uiText('运行中', 'Running'), dot: 'running', fresh: true };
  return { name: item.state || uiText('待更新', "Awaiting update"), dot: 'offline', fresh: true };
}

function Metric({ field, item, values, fresh }: {
  field: FleetListField; item: SimInstanceSummary | null;
  values?: Record<string, number>; fresh: boolean;
}) {
  const icon = fleetFieldIcon(field);
  const label = fleetFieldLabel(field);
  const value = fleetFieldValue(field, fresh ? item : null, values);
  const title = field.kind === 'property' ? field.path : field.key === 'realtime_factor'
    ? uiText("实时倍率（板端仿真时间 ÷ 单调时间，近 1–3 秒）：{0}", "Real-time factor (simulator time divided by monotonic time over the last 1–3 s): {0}", value) : `${label} ${value}`;
  return <span className="fleet-list-metric" title={title}>
    {icon && <FleetIcon name={icon as IconName} />}
    <small>{label}</small><b>{value}</b>
  </span>;
}

interface Props {
  slots: Record<string, string>;
  summaries: SimInstanceSummary[];
  fallback: SimInstanceSummary | null;
  connected: boolean;
  selected: string;
  onSelect: (id: string) => void;
  onAddSlot: () => void;
  onRemoveSlot: () => void;
  onCopySlot: () => void;
  onPasteSlot: () => void;
  copiedFrom: string | null;
  canRemove: boolean;
  canPaste: boolean;
  actionMessage: string;
}

export default function FleetInstanceList({ slots, summaries, fallback, connected, selected, onSelect,
  onAddSlot, onRemoveSlot, onCopySlot, onPasteSlot, copiedFrom, canRemove, canPaste, actionMessage }: Props) {
  const ids = fleetSlotIds(slots);
  const [savedDisplay, setSavedDisplay] = useState(readFleetListDisplay);
  const [draftFields, setDraftFields] = useState<FleetListField[]>(savedDisplay.fields);
  const [draftColumnGap, setDraftColumnGap] = useState(savedDisplay.columnGap);
  const [editing, setEditing] = useState(false);
  const [customPath, setCustomPath] = useState('');
  const [customLabel, setCustomLabel] = useState('');
  const [customUnit, setCustomUnit] = useState('');
  const [customDigits, setCustomDigits] = useState(1);
  const [error, setError] = useState('');
  const [customValues, setCustomValues] = useState<Record<string, Record<string, number>>>({});
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [previewColumns, setPreviewColumns] = useState<string | null>(null);
  const draggedFieldRef = useRef<number | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previewMetricsRef = useRef<HTMLSpanElement>(null);
  const savedFields = savedDisplay.fields;
  const visibleFields = editing ? draftFields : savedFields;
  const columnGap = editing ? draftColumnGap : savedDisplay.columnGap;
  const byId = useMemo(() => new Map(summaries.map(item => [item.instance_id, item])), [summaries]);
  const propertyPaths = useMemo(() => [...new Set(visibleFields.flatMap(field =>
    field.kind === 'property' ? [field.path] : []))].sort(), [visibleFields]);
  const propertyKey = propertyPaths.join('\u0000');

  useEffect(() => {
    if (!isTauri || !propertyKey) { setCustomValues({}); return; }
    let alive = true;
    let busy = false;
    const paths = propertyKey.split('\u0000');
    const load = () => {
      if (busy) return;
      busy = true;
      void simInstanceFields(paths).then(items => {
        if (alive) setCustomValues(Object.fromEntries(items.map(item => [item.instance_id, item.values])));
      }).catch(() => { if (alive) setCustomValues({}); })
        .finally(() => { busy = false; });
    };
    load();
    const timer = window.setInterval(load, 1000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [propertyKey]);

  const itemFor = (id: string) => byId.get(id) || (id === '01' ? fallback : null);
  const valuesFor = (id: string, item: SimInstanceSummary | null) => {
    const values = { ...(customValues[id] || {}) };
    if (item?.properties) for (const path of propertyPaths) {
      const value = item.properties[`/${id}${path}`] ?? item.properties[path];
      if (typeof value === 'number') values[path] = value;
    }
    return values;
  };
  const openEditor = () => {
    setDraftFields(savedFields.map(field => ({ ...field })));
    setDraftColumnGap(savedDisplay.columnGap);
    setCustomPath(''); setCustomLabel(''); setCustomUnit(''); setCustomDigits(1); setError('');
    draggedFieldRef.current = null; setDraggingIndex(null); setDropIndex(null);
    setEditing(true);
    dialogRef.current?.showModal();
  };
  const closeEditor = () => { dialogRef.current?.close(); };
  const addBuiltin = (key: (typeof BUILTIN_FLEET_FIELDS)[number]['key']) => {
    setError('');
    setDraftFields(current => current.length >= MAX_FLEET_LIST_FIELDS ||
      current.some(field => field.kind === 'builtin' && field.key === key)
      ? current : [...current, { kind: 'builtin', key }]);
  };
  const addRow = () => {
    const slots = Math.min(3 - draftFields.length % 3, MAX_FLEET_LIST_FIELDS - draftFields.length);
    const available = BUILTIN_FLEET_FIELDS.filter(option => !draftFields.some(field =>
      field.kind === 'builtin' && field.key === option.key)).slice(0, slots);
    if (!available.length) { setError(uiText("可添加自定义数值属性。", "You can add a custom numerical attribute.")); return; }
    setDraftFields(current => [...current, ...available.slice(0, MAX_FLEET_LIST_FIELDS - current.length)
      .map(option => ({ kind: 'builtin' as const, key: option.key }))]);
    setError('');
  };
  const addCustom = () => {
    const path = canonicalFleetPropertyPath(customPath);
    if (!path) { setError(uiText("请输入 /jsbsim/ 开头的数值属性路径。", "Please enter a numerical attribute path for the beginning of /jsbsim/.")); return; }
    if (draftFields.some(field => field.kind === 'property' && field.path === path)) {
      setError(uiText("这个属性已在列表中。", "This attribute is already in the list.")); return;
    }
    if (draftFields.length >= MAX_FLEET_LIST_FIELDS) { setError(uiText("最多显示 {0} 项。", "A maximum of {0} items is shown.", MAX_FLEET_LIST_FIELDS)); return; }
    const label = customLabel.trim() || path.split('/').pop() || uiText("属性", "Properties");
    setDraftFields(current => [...current, { kind: 'property', path,
      label: label.slice(0, 24), unit: customUnit.trim().slice(0, 12), digits: customDigits }]);
    setCustomPath(''); setCustomLabel(''); setCustomUnit(''); setError('');
  };
  const swapFields = (index: number, target: number) => {
    if (target < 0 || target >= draftFields.length || target === index) return;
    const next = [...draftFields];
    [next[index], next[target]] = [next[target], next[index]];
    setDraftFields(next);
  };
  const endFieldDrag = () => {
    draggedFieldRef.current = null;
    setDraggingIndex(null);
    setDropIndex(null);
  };
  const handleFieldKey = (event: KeyboardEvent<HTMLDivElement>, index: number) => {
    if (event.target !== event.currentTarget) return;
    let target = index;
    if (event.key === 'ArrowLeft' && index % 3 > 0) target--;
    else if (event.key === 'ArrowRight' && index % 3 < 2) target++;
    else if (event.key === 'ArrowUp') target -= 3;
    else if (event.key === 'ArrowDown') target += 3;
    if (target === index || target < 0 || target >= draftFields.length) return;
    event.preventDefault();
    swapFields(index, target);
  };
  const saveEditor = () => {
    const next = normalizeFleetListFields(draftFields);
    const display = { fields: next, columnGap: normalizeFleetColumnGap(draftColumnGap) };
    try { localStorage.setItem(FLEET_LIST_DISPLAY_KEY, JSON.stringify(display)); }
    catch { setError(uiText("本机无法保存显示设置，请检查本地存储权限。", "This machine cannot save the display settings. Please check local storage privileges.")); return; }
    setSavedDisplay(display);
    closeEditor();
  };
  const renderCardContents = (id: string, item: SimInstanceSummary | null, preview = false) => {
    const state = instanceState(item, connected);
    const values = valuesFor(id, item);
    return <>
      <MiniHud id={id} item={item} fresh={state.fresh} />
      <span ref={preview ? previewMetricsRef : undefined} className="fleet-list-metrics"
        style={{ columnGap: `${columnGap}px` }}>{visibleFields.map(field =>
        <Metric key={field.kind === 'builtin' ? field.key : field.path} field={field}
          item={item} values={values} fresh={state.fresh} />)}</span>
      <i className={`fleet-list-dot ${state.dot}`} aria-hidden="true" />
    </>;
  };
  const selectedItem = itemFor(selected);

  useLayoutEffect(() => {
    if (!editing || !previewMetricsRef.current) return;
    const metrics = previewMetricsRef.current;
    const syncColumns = () => {
      if (metrics.clientWidth === 0) return;
      const columns = getComputedStyle(metrics).gridTemplateColumns;
      setPreviewColumns(current => current === columns ? current : columns);
    };
    syncColumns();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncColumns);
    observer.observe(metrics);
    return () => observer.disconnect();
  }, [editing, draftFields, draftColumnGap, selectedItem]);

  return <>
    <div className="multi-sim-section-title fleet-list-title">
      <div><h2>{uiText("实例", "Instance")}</h2><small>{ids.length}/{MAX_FLEET_SLOTS}{uiText(" 槽位", " Slot")}</small></div>
      <div className="fleet-list-actions" role="group" aria-label={uiText("槽位操作", "Slot Operations")}>
        <button type="button" className="fleet-list-action add" onClick={onAddSlot}
          disabled={ids.length >= MAX_FLEET_SLOTS} aria-label={uiText("添加槽位", "Add Slot")} title={ids.length >= MAX_FLEET_SLOTS ? uiText("最多 32 个槽位", "Maximum 32 slots") : uiText("添加槽位", "Add Slot")}><SlotActionIcon name="add" /></button>
        <button type="button" className="fleet-list-action remove" onClick={onRemoveSlot}
          disabled={!canRemove} aria-label={uiText("删除所选槽位 {0}", "Delete the selected slot {0}", selected)} title={canRemove ? uiText("删除所选槽位 {0}", "Delete the selected slot {0}", selected) : uiText("至少保留一个槽位，运行中的实例请先停止", "Keep at least one slot, please stop the running instance first")}><SlotActionIcon name="remove" /></button>
        <button type="button" className="fleet-list-action" onClick={onCopySlot}
          aria-label={uiText("复制槽位 {0}", "Copy slot {0}", selected)} title={uiText("复制槽位 {0}", "Copy slot {0}", selected)}><SlotActionIcon name="copy" /></button>
        <button type="button" className="fleet-list-action" onClick={onPasteSlot}
          disabled={!canPaste} aria-label={uiText("粘贴到槽位 {0}", "Paste to slot {0}", selected)}
          title={!copiedFrom ? uiText("请先复制槽位", "Please copy the slot first.") : copiedFrom === selected ? uiText("请选择其他目标槽位", "Please select another target slot") : uiText("将槽位 {0} 的配置粘贴到 {1}", "Paste the configuration of slot {0} to {1}", copiedFrom, selected)}><SlotActionIcon name="paste" /></button>
        <button type="button" className="fleet-list-edit-trigger" onClick={openEditor}
          aria-haspopup="dialog" aria-label={uiText("编辑显示项", "Edit Display")} title={uiText("编辑显示项", "Edit Display")}><FleetIcon name="unlock" /></button>
      </div>
    </div>
    {actionMessage && <p className="fleet-list-action-message" role="status">{actionMessage}</p>}
    <div className="fleet-list-cards">{ids.map(id => {
      const item = itemFor(id);
      const state = instanceState(item, connected);
      return <button key={id} type="button"
        className={`fleet-list-card${selected === id ? ' selected' : ''}`}
        onClick={() => onSelect(id)} aria-pressed={selected === id}
        aria-label={uiText("实例 {0}，{1}", "Instance {0}, {1}", id, state.name)} title={uiText("实例 {0} · {1}", "Instance {0} {1}", id, state.name)}>
        {renderCardContents(id, item)}
      </button>;
    })}</div>
    <dialog ref={dialogRef} className="fleet-list-dialog" aria-labelledby="fleet-list-dialog-title"
      onClose={() => { setEditing(false); setDraftFields(savedFields); setDraftColumnGap(savedDisplay.columnGap); setError(''); }}>
      <div className="fleet-list-dialog-head">
        <div><h2 id="fleet-list-dialog-title">{uiText("自定义实例信息带", "Custom instance message tape")}</h2>
          <p>{uiText("拖动字段交换位置；左、中、右三列与实例卡片一致，也可用方向键调整。", "Drags the field exchange position; the three left, middle and right columns are consistent with the instance card and can also be adjusted by direction keys.")}</p></div>
        <button type="button" onClick={closeEditor} aria-label={uiText("关闭显示设置", "Close Display Settings")}>×</button>
      </div>
      <div className="fleet-list-dialog-body">
        <h3>{uiText("实例 ", "Instance ")}{selected}{uiText(" 预览", " Preview")}</h3>
        <div className="fleet-list-card fleet-list-preview">{renderCardContents(selected, selectedItem, true)}</div>
        <label className="fleet-list-spacing">
          <span>{uiText("列间距 ", "Column Space ")}<strong>{draftColumnGap} px</strong></span>
          <input type="range" min={0} max={MAX_FLEET_COLUMN_GAP} step={1} value={draftColumnGap}
            onChange={event => setDraftColumnGap(normalizeFleetColumnGap(Number(event.target.value)))} />
        </label>
        <div className="fleet-list-edit-head"><h3>{uiText("当前显示", "Current Display")}</h3><small>{draftFields.length} / {MAX_FLEET_LIST_FIELDS}{uiText(" 项", " Item")}</small></div>
        <div className="fleet-list-edit-fields" style={{ columnGap: `${draftColumnGap}px`, gridTemplateColumns: previewColumns ?? undefined }}
          role="list" aria-label={uiText("实例卡片字段位置", "Instance Card Field Location")}>{draftFields.map((field, index) =>
          <div className={`fleet-list-edit-field${draggingIndex === index ? ' dragging' : ''}${dropIndex === index && draggingIndex !== index ? ' drop-target' : ''}`}
            key={field.kind === 'builtin' ? field.key : field.path} role="listitem" tabIndex={0} draggable
            title={field.kind === 'property' ? `${fleetFieldLabel(field)} · ${field.path}` : fleetFieldLabel(field)}
            aria-label={uiText("{0}，第 {1} 行{2}列；拖动或用方向键交换位置", "{0}, row {1}, column {2}; drag or switch position with direction keys", fleetFieldLabel(field), Math.floor(index / 3) + 1, [uiText("左", "Left"), uiText("中", "Medium"), uiText("右", "Right")][index % 3])}
            onKeyDown={event => handleFieldKey(event, index)}
            onDragStart={event => { if ((event.target as HTMLElement).closest('button')) { event.preventDefault(); return; }
              draggedFieldRef.current = index; setDraggingIndex(index);
              event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', String(index)); }}
            onDragOver={event => { if (draggedFieldRef.current === null) return;
              event.preventDefault(); event.dataTransfer.dropEffect = 'move';
              if (dropIndex !== index) setDropIndex(index); }}
            onDrop={event => { event.preventDefault();
              if (draggedFieldRef.current !== null) swapFields(draggedFieldRef.current, index);
              endFieldDrag(); }}
            onDragEnd={endFieldDrag}>
            <span className="fleet-list-drag-handle" aria-hidden="true">⠿</span>
            <span>{fleetFieldLabel(field)}{field.kind === 'property' && <small>{field.path}</small>}</span>
            <button type="button" onClick={() => setDraftFields(current => current.filter((_, position) => position !== index))}
              disabled={draftFields.length === 1} aria-label={uiText("移除{0}", "Remove {0}", fleetFieldLabel(field))}>−</button>
          </div>)}</div>
        <div className="fleet-list-row-actions">
          <button type="button" onClick={addRow} disabled={draftFields.length >= MAX_FLEET_LIST_FIELDS}>{uiText("＋ 添加一行", "+ Add a line")}</button>
          <button type="button" onClick={() => setDraftFields(current =>
            current.slice(0, Math.max(1, Math.floor((current.length - 1) / 3) * 3)))}
            disabled={draftFields.length <= 1}>{uiText("− 移除末行", "- Remove the last line")}</button>
        </div>
        <h3>{uiText("添加现有字段", "Add an existing field")}</h3>
        <div className="fleet-list-options">{BUILTIN_FLEET_FIELDS.map(option => {
          const added = draftFields.some(field => field.kind === 'builtin' && field.key === option.key);
          return <button type="button" key={option.key} onClick={() => addBuiltin(option.key)}
            disabled={added || draftFields.length >= MAX_FLEET_LIST_FIELDS}>{added ? '✓' : '＋'} {option.label}</button>;
        })}</div>
        <h3>{uiText("添加自定义数值属性", "Add Custom Numeric Properties")}</h3>
        <div className="fleet-list-custom-fields">
          <label>{uiText("属性路径", "Properties Path")}<input value={customPath} onChange={event => setCustomPath(event.target.value)}
            placeholder="/jsbsim/velocities/vc-kts" /></label>
          <label>{uiText("显示名称", "Display Name")}<input value={customLabel} onChange={event => setCustomLabel(event.target.value)} placeholder={uiText("表显速度", "Show speed")} /></label>
          <label>{uiText("单位", "Unit")}<input value={customUnit} onChange={event => setCustomUnit(event.target.value)} placeholder="kt" /></label>
          <label>{uiText("小数位", "Decimal places ")}<select value={customDigits} onChange={event => setCustomDigits(Number(event.target.value))}>
            {[0, 1, 2, 3, 4, 5, 6].map(value => <option key={value} value={value}>{value}</option>)}
          </select></label>
          <button type="button" onClick={addCustom}>{uiText("添加", "Add")}</button>
        </div>
        <p className="fleet-list-hint">{uiText("可从实例详情的“属性变量”复制路径。设置用于全部 ", "The path can be copied from the Properties Variable for instance details. Settings are used for all ")}{ids.length}{uiText(" 个实例；无新鲜数据时显示 —。", " An instance; showing when no new data are available.")}</p>
        {error && <p className="fleet-list-error" role="alert">{error}</p>}
      </div>
      <div className="fleet-list-dialog-foot">
        <button type="button" onClick={() => { setDraftFields([...DEFAULT_FLEET_LIST_FIELDS]); setDraftColumnGap(DEFAULT_FLEET_COLUMN_GAP); setError(''); }}>{uiText("恢复默认", "Reset to Defaults")}</button>
        <div><button type="button" onClick={closeEditor}>{uiText("取消", "Cancel")}</button><button type="button" className="primary" onClick={saveEditor}>{uiText("保存设置", "Save Settings")}</button></div>
      </div>
    </dialog>
  </>;
}
