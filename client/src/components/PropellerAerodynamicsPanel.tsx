import { useId, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useLanguage } from '../i18n';
import { useFlowStore } from '../store/flowStore';
import type { AeroFactorTable, CoaxialPair, ExprTable, PropellerAero } from '../types';
import { coaxialFactorNames, coaxialMounts, factorTableExpression, groundFactorNames, hubSpacingMeters,
  neutralFactorTable, validateFactorTable } from '../utils/propellerAero';
import FloatInput from './FloatInput';
import LutTablePreview from './expression/LutTablePreview';

const factorLabels: Record<string, [string, string]> = {
  THRUST_FACTOR: ['推力修正', 'Thrust factor'],
  TORQUE_FACTOR: ['轴扭矩修正', 'Torque factor'],
  FIRST_THRUST_FACTOR: ['第一桨推力修正', 'First propeller thrust factor'],
  SECOND_THRUST_FACTOR: ['第二桨推力修正', 'Second propeller thrust factor'],
  FIRST_TORQUE_FACTOR: ['第一桨轴扭矩修正', 'First propeller torque factor'],
  SECOND_TORQUE_FACTOR: ['第二桨轴扭矩修正', 'Second propeller torque factor'],
};

function NumberField({ label, value, onValueChange, onClear, placeholder, min = 0, max = Infinity, positive = false, title }: {
  label: string; value: number | undefined; onValueChange: (value: number) => void;
  onClear?: () => void; placeholder?: string; min?: number; max?: number; positive?: boolean; title?: string;
}) {
  const id = useId();
  const { isZh } = useLanguage();
  const [error, setError] = useState('');
  return <div className="field-row inspector-inline-field">
    <label htmlFor={id} title={title}>{label}</label>
    <FloatInput id={id} value={value} placeholder={placeholder} title={title}
      onClear={onClear && (() => { onClear(); setError(''); })}
      onValueChange={number => {
        if (number < min || number > max || (positive && number <= 0)) {
          setError(positive ? (isZh ? '数值必须大于 0' : 'Enter a positive value')
            : Number.isFinite(max) ? (isZh ? `数值范围为 ${min}～${max}` : `Enter a value from ${min} to ${max}`)
            : (isZh ? '数值不能小于 0' : 'Enter a nonnegative value'));
          return;
        }
        setError('');
        onValueChange(number);
      }} />
    {error && <small role="alert">{error}</small>}
  </div>;
}

function FactorTables({ names, tables, dimension, onChange }: {
  names: readonly string[]; tables: AeroFactorTable[]; dimension: '1D' | '2D';
  onChange?: (tables: AeroFactorTable[]) => void;
}) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const [active, setActive] = useState<string | null>(null);
  const label = (name: string) => tr(...factorLabels[name]);
  const selected = tables.find(table => table.name === active);
  return <div className="propeller-factor-tables">
    {names.map(name => {
      const table = tables.find(entry => entry.name === name);
      const required = dimension === '2D' && name.endsWith('_THRUST_FACTOR');
      if (!table && !onChange) return null;
      const tableLabel = label(name);
      const removeLabel = `${tr('移除', 'Remove ')}${tableLabel}`;
      return <div className="propeller-factor-row" key={name}>
        <span>{tableLabel}</span>
        <div className="propeller-factor-actions">
          {table ? <>
            <button type="button" className="propeller-aero-action" aria-label={`${tr('打开', 'Open ')}${tableLabel}`}
              onClick={() => setActive(name)}>{onChange ? tr('编辑表', 'Edit table') : tr('查看表', 'View table')}</button>
            {onChange && !required && <button type="button" className="propeller-aero-action propeller-factor-remove is-destructive"
              aria-label={removeLabel} title={removeLabel}
              onClick={() => onChange(tables.filter(item => item.name !== name))}>×</button>}
          </> : <button type="button" className="propeller-aero-action" aria-label={`${tr('添加', 'Add ')}${tableLabel}`}
            onClick={() => onChange?.([...tables, neutralFactorTable(name, dimension)])}>{tr('添加表', 'Add table')}</button>}
        </div>
      </div>;
    })}
    {selected && <LutTablePreview key={selected.name} title={label(selected.name)} fixedVariables
      expression={factorTableExpression(selected.expression, dimension, isZh)}
      validate={(table, chinese = true) => validateFactorTable(table, dimension, chinese)}
      onChange={onChange ? expression => onChange(tables.map(table => table.name === active ? {
        ...table, expression: { ...(expression as ExprTable), var1: '', var2: '', var3: '' },
      } : table)) : undefined}
      onClose={() => setActive(null)} />}
  </div>;
}

export function PropellerAerodynamicsPanel({ value, defaults, onChange }: {
  value?: PropellerAero; defaults?: PropellerAero; onChange: (value: PropellerAero | undefined) => void;
}) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const ground = value?.groundEffect;
  const setValue = (patch: Partial<PropellerAero>) => {
    const next = { ...value, ...patch };
    onChange(next.diskDragCoefficient === undefined && !next.groundEffect ? undefined : next);
  };
  return <details className="inspector-disclosure propeller-aero">
    <summary>{tr('桨盘气动', 'Propeller Aerodynamics')}</summary>
    <NumberField label={tr('横向阻力 Cd', 'Disk drag Cd')} value={value?.diskDragCoefficient}
      title={tr('无量纲，留空使用桨文件默认值。填 0 关闭横向阻力。', 'Dimensionless. Clear to use the propeller file default. Set 0 to disable disk drag.')}
      placeholder={defaults?.diskDragCoefficient === undefined ? tr('未启用', 'Off')
        : `${defaults.diskDragCoefficient} · ${tr('桨文件', 'Propeller file')}`}
      onValueChange={diskDragCoefficient => setValue({ diskDragCoefficient })}
      onClear={() => setValue({ diskDragCoefficient: undefined })} />
    <div className="propeller-aero-section">
      <div className="propeller-aero-heading">
        <strong>{tr('下洗地效', 'Ground effect')}</strong>
        <button type="button" className={`propeller-aero-action${ground && !defaults?.groundEffect ? ' is-destructive' : ''}`}
          onClick={() => setValue({
            groundEffect: ground ? undefined : defaults?.groundEffect ?? { tables: [neutralFactorTable('THRUST_FACTOR', '1D')] },
          })}>{ground ? defaults?.groundEffect ? tr('恢复桨文件', 'Use file settings') : tr('移除地效', 'Remove ground effect')
            : defaults?.groundEffect ? tr('按安装位置覆盖', 'Override for this mount') : tr('添加地效', 'Add ground effect')}</button>
      </div>
      {ground && <>
        <NumberField key="ground-ratio" label={tr('最大横流比', 'Max crossflow ratio')} value={ground.maxCrossflowRatio ?? 0.15}
          title={tr('桨盘内空速 ÷ 桨尖速度', 'Disk-plane airspeed ÷ tip speed')}
          positive onValueChange={maxCrossflowRatio => setValue({ groundEffect: { ...ground, maxCrossflowRatio } })} />
        <FactorTables names={groundFactorNames} tables={ground.tables} dimension="1D"
          onChange={tables => setValue({ groundEffect: tables.length ? { ...ground, tables } : undefined })} />
      </>}
      {!ground && defaults?.groundEffect && <FactorTables names={groundFactorNames}
        tables={defaults.groundEffect.tables} dimension="1D" />}
    </div>
  </details>;
}

export function CoaxialPairPanel({ nodeId }: { nodeId: string }) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const { nodes, edges, pairs } = useFlowStore(useShallow(state => ({
    nodes: state.nodes, edges: state.edges, pairs: state.aircraft.coaxialPairs,
  })));
  const mounts = coaxialMounts(nodes, edges);
  const mount = mounts.find(entry => entry.engine.id === nodeId || entry.propeller.id === nodeId);
  const engineId = mount?.engine.id || nodeId;
  const pair = pairs?.find(entry => entry.firstEngineId === engineId || entry.secondEngineId === engineId);
  if (!mount && !pair) return null;

  const label = (id: string) => {
    const candidate = mounts.find(entry => entry.engine.id === id);
    if (!candidate) return nodes.find(node => node.id === id)?.data.label || id;
    return `[${candidate.index}] ${candidate.engine.data.params.name || candidate.engine.data.label}`;
  };
  const otherMounts = mounts.filter(entry => entry.engine.id !== engineId && !pairs?.some(item =>
    item.firstEngineId === entry.engine.id || item.secondEngineId === entry.engine.id));
  const update = (next?: CoaxialPair) => {
    const { aircraft, setAircraft } = useFlowStore.getState();
    const current = aircraft.coaxialPairs || [];
    const updated = pair ? current.flatMap(item =>
      item.firstEngineId === pair.firstEngineId && item.secondEngineId === pair.secondEngineId
        ? next ? [next] : [] : [item])
      : next ? [...current, next] : current;
    setAircraft({ ...aircraft, coaxialPairs: updated.length ? updated : undefined });
  };
  const tables = pair?.tables || [];
  const first = pair && mounts.find(entry => entry.engine.id === pair.firstEngineId);
  const second = pair && mounts.find(entry => entry.engine.id === pair.secondEngineId);
  const spacing = first && second ? hubSpacingMeters(first.propeller, second.propeller) : null;
  const id = `coaxial-partner-${nodeId}`;

  return <details className="inspector-disclosure propeller-aero coaxial-aero">
    <summary>{tr('共轴配对', 'Coaxial Pair')}</summary>
    {!pair ? <div className="field-row">
      <label htmlFor={id}>{tr('配对发动机', 'Partner engine')}</label>
      <select id={id} value="" disabled={!otherMounts.length} onChange={event => {
        const partner = mounts.find(entry => entry.engine.id === event.target.value);
        if (!mount || !partner) return;
        const [first, second] = [mount, partner].sort((a, b) => a.index - b.index);
        update({ firstEngineId: first.engine.id, secondEngineId: second.engine.id, tables: [] });
      }}>
        <option value="">{otherMounts.length ? tr('选择一台发动机', 'Select an engine') : tr('暂无可配对的发动机', 'No partner engine available')}</option>
        {otherMounts.map(entry => <option key={entry.engine.id} value={entry.engine.id}>{label(entry.engine.id)}</option>)}
      </select>
    </div> : <>
      <div className="propeller-pair-details">
        <span title={label(pair.firstEngineId)}>{tr('第一桨', 'First')} · {label(pair.firstEngineId)}</span>
        <span title={label(pair.secondEngineId)}>{tr('第二桨', 'Second')} · {label(pair.secondEngineId)}</span>
      </div>
      {spacing !== null && spacing > 0.0000000254
        ? <p className="inspector-note">{tr('桨毂间距', 'Hub spacing')} {(spacing * 1000).toFixed(2)} mm</p>
        : <p className="inspector-note" role="alert">{tr('请为两副桨填写不同的桨毂位置。', 'Enter distinct hub positions for the two propellers.')}</p>}
      <NumberField label={tr('干扰强度', 'Coupling strength')} value={pair.strength ?? 1} max={1}
        onValueChange={strength => update({ ...pair, strength })} />
      <NumberField label={tr('最大来流比', 'Max flow ratio')} value={pair.maxFlowRatio ?? 0.15} positive
        title={tr('局部空速 ÷ 桨尖速度', 'Local airspeed ÷ tip speed')}
        onValueChange={maxFlowRatio => update({ ...pair, maxFlowRatio })} />
      <div className="propeller-aero-section">
        <div className="propeller-aero-heading">
          <strong>{tables.length ? tr('实测表', 'Calibrated tables') : tr('入流估算', 'Estimated inflow')}</strong>
          <button type="button" className={`propeller-aero-action${tables.length ? ' is-destructive' : ''}`}
            onClick={() => update({ ...pair,
              tables: tables.length ? [] : coaxialFactorNames.slice(0, 2).map(name => neutralFactorTable(name, '2D')),
            })}>{tables.length ? tr('移除实测表', 'Remove calibrated tables') : tr('添加实测表', 'Add calibrated tables')}</button>
        </div>
        {!!tables.length && <FactorTables names={coaxialFactorNames} tables={tables} dimension="2D"
          onChange={tables => update({ ...pair, tables })} />}
      </div>
      <div className="propeller-aero-footer">
        <button type="button" className="propeller-aero-action is-destructive" onClick={() => update()}>{tr('移除配对', 'Remove pair')}</button>
      </div>
    </>}
  </details>;
}
