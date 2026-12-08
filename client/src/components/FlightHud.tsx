import { useEffect, useMemo, useRef, useState, type PointerEvent, type KeyboardEvent, type Dispatch, type SetStateAction, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { uiText } from '../i18n';
import { useSignalMonitorStore } from '../store/signalMonitorStore';
import { SIGNAL_UNIT_GROUPS } from '../sim/signalUnits';
import type { Telemetry } from '../sim/useSimSocket';
import {
  clampHudValue, defaultHudLayout, formatHudReading, hudPropertyPath, hudReadingName, hudReadingUnits, hudSourceName, newHudReading, readHudTelemetry,
  HUD_MAX_FONT, HUD_MAX_HEIGHT, HUD_MAX_WIDTH, HUD_MIN_FONT, HUD_MIN_HEIGHT, HUD_MIN_WIDTH, HUD_SIM_TIME_PROPERTY, HUD_SOURCES,
  type HudLayout, type HudPosition, type HudReading, type HudSource,
} from '../sim/flightHud';
import FlightHudAircraft from './FlightHudAircraft';
import SignalPathInput from './SignalPathInput';
import { useAppTheme } from '../utils/appTheme';
import './FlightHud.css';

interface Props {
  telemetry: Telemetry | null;
  connected: boolean;
  instance: string;
  model: string;
  layout: HudLayout;
  position: HudPosition;
  editing: boolean;
  onLayoutChange: Dispatch<SetStateAction<HudLayout>>;
  onPositionChange: (position: HudPosition) => void;
  onEditChange: (editing: boolean) => void;
  onHide: () => void;
}

type Target = 'move-reading' | 'resize-reading' | 'move-window' | 'resize-window';
type Draft = { position?: HudPosition; size?: Pick<HudLayout, 'width' | 'height'>; reading?: HudReading };
type Gesture = { x: number; y: number; target: Target; reading?: HudReading;
  position: HudPosition; size: Pick<HudLayout, 'width' | 'height'>; stage: DOMRect; box: DOMRect;
  workspace: DOMRect; scale: number; metric: DOMRect | null };

function dragChange(current: Gesture, x: number, y: number): Draft | null {
  const dx = x - current.x, dy = y - current.y;
  if (Math.hypot(dx, dy) < 3) return null;
  const { reading, stage, workspace, box, scale, metric } = current;
  const deltaX = dx / scale, deltaY = dy / scale;
  switch (current.target) {
    case 'move-reading': {
      if (!reading) return null;
      const marginX = Math.min(49, (metric?.width ?? 0) * 50 / stage.width);
      const marginY = Math.min(49, (metric?.height ?? 0) * 50 / stage.height);
      return { reading: { ...reading,
        x: clampHudValue(reading.x + dx * 100 / stage.width, marginX, 100 - marginX),
        y: clampHudValue(reading.y + dy * 100 / stage.height, marginY, 100 - marginY) } };
    }
    case 'resize-reading':
      return reading ? { reading: { ...reading, fontSize: Math.round(clampHudValue(
        reading.fontSize + (deltaX + deltaY) / 4, HUD_MIN_FONT, HUD_MAX_FONT)) } } : null;
    case 'move-window':
      return { position: {
        x: current.position.x + clampHudValue(deltaX, (workspace.left - box.left) / scale, (workspace.right - box.right) / scale),
        y: current.position.y + clampHudValue(deltaY, (workspace.top - stage.top) / scale, (workspace.bottom - stage.bottom) / scale),
      } };
    case 'resize-window': {
      const availableWidth = clampHudValue((box.right - workspace.left) / scale, HUD_MIN_WIDTH, HUD_MAX_WIDTH);
      const availableHeight = clampHudValue((workspace.bottom - stage.top) / scale, HUD_MIN_HEIGHT, HUD_MAX_HEIGHT);
      return { size: {
        width: Math.round(clampHudValue(current.size.width - deltaX, HUD_MIN_WIDTH, availableWidth)),
        height: Math.round(clampHudValue(current.size.height + deltaY, HUD_MIN_HEIGHT, availableHeight)),
      } };
    }
  }
}

export default function FlightHud({ telemetry, connected, instance, model, layout, position, editing,
  onLayoutChange, onPositionChange, onEditChange, onHide }: Props) {
  const windowRef = useRef<HTMLDivElement>(null), stageRef = useRef<HTMLDivElement>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [pendingReading, setPendingReading] = useState<Pick<HudReading, 'source' | 'path'> | null>(null);
  const [invalidPath, setInvalidPath] = useState(false);
  const [editorHost, setEditorHost] = useState<Element | null>(null);
  const [maxStageHeight, setMaxStageHeight] = useState(HUD_MAX_HEIGHT);
  const [themeColor, setThemeColor] = useState('#1a2332');
  const theme = useAppTheme();
  const selected = layout.readings.find(reading => reading.id === selectedId) ?? layout.readings[0];
  const selectedUnits = selected && hudReadingUnits(selected);
  const customUnitLabel = selected?.source === 'custom'
    && (!selectedUnits?.source || Boolean(selected.unit && !selected.sourceUnit && !selected.displayUnit));
  const activePosition = draft?.position ?? position;
  const { width, height } = draft?.size ?? layout;
  const data = useMemo(() => readHudTelemetry(telemetry, instance), [telemetry, instance]);
  const hasCustom = layout.readings.some(reading => reading.source === 'custom');
  const samples = useSignalMonitorStore(state => hasCustom ? state.samples : undefined);
  const run = useSignalMonitorStore(state => hasCustom ? state.running[instance] : undefined);
  const clock = useSignalMonitorStore(state => hasCustom ? state.tick : 0);
  const monitor = useMemo(() => {
    const paths = new Map<string, number>();
    const namespace = instance + ':';
    const modelMatches = telemetry?.tree_generation == null
      ? run?.generation.startsWith(model + ':')
      : run?.generation === `${model}:${telemetry.tree_generation}`;
    if (connected && modelMatches) {
      const now = performance.now();
      for (const [channel, sample] of Object.entries(samples ?? {})) {
        if (channel.startsWith(namespace) && sample.value !== null && now - sample.seen <= Math.max(2000, (sample.periodMs ?? 0) * 3)) {
          paths.set(hudPropertyPath(channel.slice(namespace.length)), sample.value);
        }
      }
    }
    return paths;
  }, [clock, connected, instance, model, run, samples, telemetry?.model, telemetry?.tree_generation]);
  const editingProperty = editing && selected?.source === 'custom';
  const propertyOptions = useMemo(() => editingProperty
    ? Object.keys(data.properties).filter(path => path.includes('/')).sort() : [], [data, editingProperty]);
  useEffect(() => {
    if (editing) setEditorHost(windowRef.current?.closest('.main-content') ?? null);
    else {
      setPendingReading(null);
      setInvalidPath(false);
    }
  }, [editing]);
  useEffect(() => {
    const stage = stageRef.current;
    if (!editing || !stage) return;
    const color = getComputedStyle(stage).getPropertyValue('--text-primary').trim();
    if (/^#[0-9a-f]{6}$/i.test(color)) setThemeColor(color);
  }, [editing, theme]);

  function updateReading(id: string, patch: Partial<HudReading>) {
    onLayoutChange(current => ({ ...current, readings: current.readings.map(reading => reading.id === id ? { ...reading, ...patch } : reading) }));
  }

  function editReading(id: string) {
    setSelectedId(id);
    setPendingReading(null);
    onEditChange(true);
  }

  function addReading(source: HudSource, path = '') {
    // The desktop WebView may expose getRandomValues without randomUUID.
    const id = 'hud-' + crypto.getRandomValues(new Uint32Array(4)).join('-');
    const placements = [13, 36.5, 60, 86].flatMap(x => [76, 67, 58, 22, 32].map(y => ({ x, y })));
    if (source === 'time') placements.unshift({ x: 50, y: 83 });
    onLayoutChange(current => {
      const point = placements.find(candidate => current.readings.every(item =>
        Math.abs(item.x - candidate.x) > 14 || Math.abs(item.y - candidate.y) > 8)) ?? { x: 50, y: 50 };
      return { ...current, readings: [...current.readings, { ...newHudReading(id, source, point.x, point.y), path }] };
    });
    setSelectedId(id);
    setPendingReading(null);
    setInvalidPath(false);
  }

  function addSimulationTime() {
    const existing = layout.readings.find(reading => reading.source === 'time'
      || (reading.source === 'custom' && hudPropertyPath(reading.path) === HUD_SIM_TIME_PROPERTY));
    if (existing) editReading(existing.id);
    else addReading('time');
  }

  function submitReading(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pendingReading) return;
    const { source } = pendingReading;
    const path = source === 'custom' ? hudPropertyPath(pendingReading.path) : '';
    if (source === 'custom' && !path) {
      setInvalidPath(true);
      return;
    }
    addReading(source, path);
  }

  function readingValue(reading: HudReading): number | null {
    if (reading.source !== 'custom') return data.values[reading.source];
    const path = hudPropertyPath(reading.path);
    if (!path) return null;
    return (path === HUD_SIM_TIME_PROPERTY ? data.values.time : null)
      ?? monitor.get(path) ?? data.properties[path] ?? null;
  }

  useEffect(() => {
    const element = windowRef.current;
    const workspace = element?.closest('.main-content');
    if (!element || !workspace || draft) return;
    const adjust = () => {
      const box = element.getBoundingClientRect(), area = workspace.getBoundingClientRect();
      const scale = box.width / (element.offsetWidth || box.width || 1);
      if (!scale || !area.width) return;
      setMaxStageHeight(Math.max(1, Math.floor(area.height / scale)));
      const x = position.x + Math.max(0, area.left - box.left) / scale - Math.max(0, box.right - area.right) / scale;
      const stage = stageRef.current?.getBoundingClientRect() ?? box;
      const y = position.y + Math.max(0, area.top - stage.top) / scale - Math.max(0, stage.bottom - area.bottom) / scale;
      if (Math.abs(x - position.x) > .5 || Math.abs(y - position.y) > .5) onPositionChange({ x, y });
    };
    const observer = new ResizeObserver(adjust);
    observer.observe(workspace);
    if (stageRef.current) observer.observe(stageRef.current);
    return () => observer.disconnect();
  }, [draft, onPositionChange, position]);

  function start(event: PointerEvent<HTMLButtonElement>, target: Target, reading?: HudReading) {
    if (event.button !== 0 || stopDrag.current) return;
    const element = windowRef.current, stage = stageRef.current;
    const workspace = element?.closest('.main-content');
    if (!element || !stage || !workspace) return;
    const box = element.getBoundingClientRect();
    const metric = event.currentTarget.closest('.flight-hud-reading')?.querySelector('button')?.getBoundingClientRect() ?? null;
    const gesture: Gesture = { x: event.clientX, y: event.clientY, target, reading, position,
      size: { width, height }, stage: stage.getBoundingClientRect(), box, workspace: workspace.getBoundingClientRect(),
      scale: box.width / (element.offsetWidth || box.width || 1), metric };
    const pointerId = event.pointerId;
    const move = (next: globalThis.PointerEvent) => {
      if (next.pointerId === pointerId) setDraft(dragChange(gesture, next.clientX, next.clientY));
    };
    const stop = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', end, true);
      window.removeEventListener('pointercancel', end, true);
      window.removeEventListener('blur', cancel);
      stopDrag.current = null;
    };
    const cancel = () => { stop(); setDraft(null); };
    const end = (next: globalThis.PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      cancel();
      if (next.type !== 'pointerup') return;
      const change = dragChange(gesture, next.clientX, next.clientY);
      if (change?.position) onPositionChange(change.position);
      const size = change?.size;
      if (size) onLayoutChange(current => ({ ...current, ...size }));
      if (change?.reading) {
        const { id, x, y, fontSize } = change.reading;
        updateReading(id, { x, y, fontSize });
      }
    };
    event.preventDefault();
    if (reading) setSelectedId(reading.id);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', end, true);
    window.addEventListener('pointercancel', end, true);
    window.addEventListener('blur', cancel);
    stopDrag.current = stop;
  }

  function nudge(event: KeyboardEvent<HTMLButtonElement>, reading: HudReading) {
    if (!editing) return;
    const step = event.shiftKey ? 5 : 1;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0],
      ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (!arrows[event.key]) return;
    event.preventDefault();
    const [dx, dy] = arrows[event.key];
    updateReading(reading.id, { x: clampHudValue(reading.x + dx, 0, 100), y: clampHudValue(reading.y + dy, 0, 100) });
  }

  const floating = Boolean(activePosition.x || activePosition.y || draft?.position);
  const { roll, pitch, heading } = data.values;
  return <div ref={windowRef} className={`jsbsim-hud-window${editing ? ' hud-editing' : ''}`}
    style={{ width, position: floating ? 'absolute' : undefined, transform: floating ? `translate(${activePosition.x}px, ${activePosition.y}px)` : undefined }}>
    <div ref={stageRef} className="flight-hud" style={{ height: Math.min(height, maxStageHeight) }} aria-label={uiText('飞行状态 HUD', 'Flight status HUD')}
      onContextMenu={event => {
        if ((event.target as HTMLElement).closest('.flight-hud-actions')) return;
        event.preventDefault();
        onEditChange(true);
      }}>
      <FlightHudAircraft instance={instance} model={model} telemetry={telemetry} connected={connected} editing={editing}
        attitude={{ roll: roll ?? 0, pitch: pitch ?? 0, yaw: heading ?? 0 }} />
      <div className="flight-hud-actions">
        {editing && <button type="button" className="flight-hud-move-window"
          aria-label={uiText('移动 HUD', 'Move HUD')} title={uiText('拖动移动 HUD', 'Drag to move HUD')}
          onPointerDown={event => start(event, 'move-window')}>✥</button>}
        <button type="button" onClick={() => onEditChange(!editing)}
          title={editing ? uiText('完成 HUD 编辑', 'Finish HUD editing') : uiText('编辑 HUD', 'Edit HUD')}
          aria-label={editing ? uiText('完成 HUD 编辑', 'Finish HUD editing') : uiText('编辑 HUD', 'Edit HUD')}>{editing ? '✓' : '⚙'}</button>
        <button type="button" onClick={onHide} title={uiText('隐藏 HUD', 'Hide HUD')} aria-label={uiText('隐藏 HUD', 'Hide HUD')}>×</button>
      </div>
      {layout.readings.map(saved => {
        const reading = draft?.reading?.id === saved.id ? draft.reading : saved;
        const { text, unit } = formatHudReading(reading, readingValue(reading));
        const name = hudReadingName(reading);
        const isSelected = editing && selected?.id === reading.id;
        return <div className="flight-hud-reading" key={reading.id} data-hud-reading={reading.id}
          style={{ left: `${reading.x}%`, top: `${reading.y}%`, fontSize: reading.fontSize, color: reading.color }}
          data-custom-color={reading.color ? true : undefined}
          data-tooltip-below={reading.y < 24 || undefined}
          data-tooltip-align={reading.x < 25 ? 'left' : reading.x > 75 ? 'right' : undefined}
          data-selected={isSelected || undefined}>
          <button type="button" className="flight-hud-value"
            aria-label={`${name} ${text}${unit ? ' ' + unit : ''}`}
            onPointerDown={editing ? event => start(event, 'move-reading', reading) : undefined}
            onClick={editing ? () => setSelectedId(reading.id) : undefined}
            onDoubleClick={() => editReading(reading.id)}
            onContextMenu={event => { event.preventDefault(); event.stopPropagation(); editReading(reading.id); }}
            onKeyDown={event => nudge(event, reading)}>
            <strong>{text}</strong>{unit && <small className={unit === '°' ? 'is-angle' : ''}>{unit}</small>}
            <span className="flight-hud-variable-name" aria-hidden="true">{name}</span>
          </button>
          {isSelected && <button type="button" className="flight-hud-resize-reading"
            aria-label={uiText('拖动调整读数大小', 'Drag to resize reading')}
            onPointerDown={event => start(event, 'resize-reading', reading)}>◢</button>}
        </div>;
      })}
      {editing && <button type="button" className="flight-hud-resize-window"
        aria-label={uiText('拖动调整 HUD 大小', 'Drag to resize HUD')}
        onPointerDown={event => start(event, 'resize-window')}>◣</button>}
    </div>
    {editing && editorHost && createPortal(<aside className="flight-hud-editor" aria-label={uiText('HUD 变量设置', 'HUD variable settings')}>
      <div className="flight-hud-editor-actions">
        <button type="button" disabled={!!pendingReading} onClick={() => { setPendingReading({ source: 'custom', path: '' }); setInvalidPath(false); }}>
          {uiText('添加变量', 'Add variable')}
        </button>
        <button type="button" disabled={!!pendingReading} onClick={addSimulationTime}>{uiText('添加仿真时间', 'Add simulation time')}</button>
        <button type="button" onClick={() => onEditChange(false)}>{uiText('完成', 'Done')}</button>
        <button type="button" onClick={() => { onPositionChange({ x: 0, y: 0 }); onLayoutChange(defaultHudLayout()); setSelectedId(''); }}>
          {uiText('恢复默认布局', 'Reset layout')}
        </button>
      </div>
      {pendingReading ? <form className="flight-hud-add-form" aria-label={uiText('新增 HUD 变量', 'New HUD variable')} onSubmit={submitReading}>
        <label>{uiText('数据来源', 'Source')}
          <select value={pendingReading.source} onChange={event => {
            setPendingReading({ ...pendingReading, source: event.target.value as HudSource });
            setInvalidPath(false);
          }}>
            {(Object.keys(HUD_SOURCES) as HudSource[]).map(source => <option key={source} value={source}>{hudSourceName(source)}</option>)}
          </select>
        </label>
        {pendingReading.source === 'custom' && <div className="flight-hud-path-field">
          <span>{uiText('JSBSim 属性路径', 'JSBSim property path')}</span>
          <SignalPathInput value={pendingReading.path} autoFocus invalid={invalidPath}
            inputLabel={uiText('JSBSim 属性路径', 'JSBSim property path')} placeholder={HUD_SIM_TIME_PROPERTY}
            onChange={path => { setPendingReading({ ...pendingReading, path }); setInvalidPath(false); }} />
        </div>}
        {invalidPath && <p className="flight-hud-add-error" role="alert">
          {uiText('请输入有效的 JSBSim 属性路径，或从信号索引选择。', 'Enter a valid JSBSim property path or choose one from the signal index.')}
        </p>}
        <div className="flight-hud-editor-actions">
          <button type="submit">{uiText('添加到 HUD', 'Add to HUD')}</button>
          <button type="button" onClick={() => setPendingReading(null)}>{uiText('取消', 'Cancel')}</button>
        </div>
      </form> : selected && selectedUnits && <>
        <label>{uiText('编辑变量', 'Edit variable')}
          <select value={selected.id} onChange={event => setSelectedId(event.target.value)}>
            {layout.readings.map(reading => <option key={reading.id} value={reading.id}>{hudReadingName(reading)}</option>)}
          </select>
        </label>
        <label>{uiText('数据来源', 'Source')}
          <select value={selected.source} onChange={event => {
            const source = event.target.value as HudSource;
            updateReading(selected.id, { source, precision: HUD_SOURCES[source][3], sourceUnit: undefined, displayUnit: undefined });
          }}>
            {(Object.keys(HUD_SOURCES) as HudSource[]).map(source => <option key={source} value={source}>{hudSourceName(source)}</option>)}
          </select>
        </label>
        {selected.source === 'custom' && <>
          <label>{uiText('JSBSim 属性路径', 'JSBSim property path')}
            <input key={selected.id + ':path'} list="flight-hud-property-options" maxLength={200} defaultValue={selected.path}
              aria-invalid={!!selected.path && !hudPropertyPath(selected.path)}
              onBlur={event => {
                const path = event.currentTarget.value.trim();
                if (path === selected.path) return;
                const changedProperty = selected.path && hudPropertyPath(selected.path) !== hudPropertyPath(path);
                updateReading(selected.id, changedProperty ? { path, unit: '', sourceUnit: undefined, displayUnit: undefined } : { path });
              }}
              onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
              placeholder="fcs/..." />
            <datalist id="flight-hud-property-options">{propertyOptions.map(path => <option key={path} value={path} />)}</datalist>
          </label>
          {hudPropertyPath(selected.path) && readingValue(selected) === null && <p className="flight-hud-reading-status" role="status">
            {uiText('变量已保存，等待该属性的遥测读数。', 'Variable is saved. Waiting for telemetry.')}
          </p>}
          <label>{uiText('原始单位', 'Source unit')}
            <select value={selected.sourceUnit || ''} onChange={event =>
              updateReading(selected.id, { sourceUnit: event.target.value || undefined, displayUnit: undefined, unit: '' })}>
              <option value="">{uiText('自动识别', 'Auto-detect')}{selectedUnits.inferred ? ` · ${selectedUnits.inferred}` : ''}</option>
              {SIGNAL_UNIT_GROUPS.map(group => <optgroup key={group.label} label={group.label}>
                {group.units.map(unit => <option key={unit.id} value={unit.id}>{unit.label}</option>)}
              </optgroup>)}
            </select>
          </label>
          {customUnitLabel && <label>{uiText('单位', 'Unit')}
            <input value={selected.unit} maxLength={16} onChange={event => updateReading(selected.id, { unit: event.target.value })} />
          </label>}
        </>}
        {selectedUnits.group && <label>{uiText('显示单位', 'Display unit')}
          <select value={selectedUnits.target === selectedUnits.source ? '' : selectedUnits.target ?? ''}
            onChange={event => updateReading(selected.id, { displayUnit: event.target.value || undefined, unit: '' })}>
            <option value="">{uiText('原始单位', 'Original unit')} · {selectedUnits.group.units.find(unit => unit.id === selectedUnits.source)?.label}</option>
            {selectedUnits.group.units.filter(unit => unit.id !== selectedUnits.source)
              .map(unit => <option key={unit.id} value={unit.id}>{unit.label}</option>)}
          </select>
        </label>}
        <label>{uiText('悬停显示名', 'Hover name')}
          <input value={selected.label} maxLength={80} onChange={event => updateReading(selected.id, { label: event.target.value })} />
        </label>
        <label>{uiText('字体大小', 'Font size')}
          <input type="range" min={HUD_MIN_FONT} max={HUD_MAX_FONT} value={selected.fontSize}
            onChange={event => updateReading(selected.id, { fontSize: Number(event.target.value) })} />
          <output>{selected.fontSize} px</output>
        </label>
        <div className="flight-hud-color">
          <label htmlFor="flight-hud-font-color">{uiText('字体颜色', 'Font color')}</label>
          <input id="flight-hud-font-color" type="color" value={selected.color ?? themeColor}
            onChange={event => updateReading(selected.id, { color: event.currentTarget.value })} />
          <button type="button" disabled={!selected.color} onClick={() => updateReading(selected.id, { color: undefined })}>
            {uiText('跟随主题', 'Use theme color')}
          </button>
        </div>
        <label>{uiText('小数位', 'Decimals')}
          <select value={selected.precision} onChange={event => updateReading(selected.id, { precision: Number(event.target.value) })}>
            {Array.from({ length: 7 }, (_, index) => <option key={index}>{index}</option>)}
          </select>
        </label>
        <button type="button" className="flight-hud-remove" onClick={() =>
          onLayoutChange(current => ({ ...current, readings: current.readings.filter(reading => reading.id !== selected.id) }))}>
          {uiText('移除此变量', 'Remove variable')}
        </button>
      </>}
    </aside>, editorHost)}
  </div>;
}
