import DisplayNumberInput from '../DisplayNumberInput';
import FloatInput from '../FloatInput';
import { useState, type ReactNode } from 'react';
import SignalPathInput from '../SignalPathInput';
import type { ExprNode } from '../../types';
import { BLOCK_DEFS } from '../../utils/expressionConverter';
import { functionConstants } from './InlineFunctionBlock';

interface ComponentPropertyPanelProps {
  data: any;
  onChange: (patch: any) => void;
  onDelete: () => void;
  onEditExpression?: () => void;
  onConstantChange?: (index: number, value: number) => void;
}

const interchangeableOperations = ['product', 'sum', 'min', 'max', 'avg', 'and', 'or'] as const;

// Fields that are represented elsewhere (ports / name) and should not be shown
// as generic scalar params.
const EXCLUDED = new Set(['input', 'output', 'properties', 'clipto']);

// Friendly labels for common component params.
const PARAM_LABELS: Record<string, string> = {
  gain: '增益 gain',
  lag: '滞后 lag',
  bias: '偏置 bias',
  clipto_min: '限幅下限 clipto_min',
  clipto_max: '限幅上限 clipto_max',
  deadband: '死区 deadband',
  trigger: '触发 trigger',
  width: '宽度 width',
  center: '中心 center',
  c1: '系数 c1', c2: '系数 c2', c3: '系数 c3',
  c4: '系数 c4', c5: '系数 c5', c6: '系数 c6',
  kp: '比例 Kp', ki: '积分 Ki', kd: '微分 Kd',
  delay: '延迟 delay',
  noise: '噪声 noise',
  drift_rate: '漂移率 drift_rate',
  constant: '常数 constant',
  zero_centered: '零点居中 zero_centered',
};

function shortName(s: string): string {
  if (!s) return '—';
  return s.split('/').pop() || s;
}

export default function ComponentPropertyPanel({ data, onChange, onDelete, onEditExpression, onConstantChange }: ComponentPropertyPanelProps) {
  const [collapsed, setCollapsed] = useState(false);
  const meta = data.meta || { label: data.itemType, icon: '•', color: '#64748b' };
  const isFunction = data.itemType === 'function' || data.itemType === 'fcs_function';
  const expression = isFunction ? data.expression as ExprNode | undefined : undefined;
  const constants = functionConstants(expression);
  const canChangeOperation = expression && 'children' in expression &&
    interchangeableOperations.some(kind => kind === expression.kind);
  const isConstant = data.itemType === 'constant' || expression?.kind === 'value';

  const setParam = (field: string, value: string) => {
    const cur = data.compProps?.[field] || {};
    onChange({
      ...(field === 'gain' ? { gains: [value, ...(data.gains || []).slice(1)] } : {}),
      compProps: {
        ...(data.compProps || {}),
        [field]: { ...cur, value, attrs: cur.attrs || {} },
      },
    });
  };

  const nestedValue = (field: string, child: string): string =>
    String(data.compProps?.[field]?.children?.find((entry: any) => entry.name === child)?.value ?? '');

  const setNestedParam = (field: 'domain' | 'range' | 'clipto', child: 'min' | 'max', value: string) => {
    const current = data.compProps?.[field] || {};
    const children: any[] = current.children
      ? current.children.map((entry: any) => ({ ...entry }))
      : field === 'domain'
        ? [{ name: 'min', value: '-1', attrs: {} }, { name: 'max', value: '1', attrs: {} }]
        : [];
    const entry = children.find(item => item.name === child);
    if (entry) entry.value = value;
    else children.push({ name: child, value, attrs: {} });
    onChange({
      compProps: {
        ...(data.compProps || {}),
        [field]: { ...current, value: current.value ?? '', attrs: current.attrs || {}, children },
      },
    });
  };

  const setInput = (idx: number, value: string) => {
    const inputs = [...(data.inputs || [])];
    inputs[idx] = value;
    onChange({ inputs });
  };

  const setOutput = (value: string) => {
    onChange({ name: value, outputSignal: value });
  };

  const setClip = (which: 'cliptoMin' | 'cliptoMax', value: string) => {
    if (data.compProps?.clipto) { setNestedParam('clipto', which === 'cliptoMin' ? 'min' : 'max', value); return; }
    onChange({ [which]: value === '' ? undefined : value });
  };

  const selectedType = data.compProps?.type?.value;
  const paramFields = Object.entries(data.compProps || {}).filter(
    ([k, v]) => {
      if (EXCLUDED.has(k) || (data.itemType === 'constant' && k === 'constant') || (data.itemType === 'aerosurface_scale' && (k === 'domain' || k === 'range')) || !v || typeof v !== 'object' || !('value' in v)) return false;
      // HIL output configuration is protocol-specific: never show the IMU
      // mapping while GPS is selected, or vice versa.
      if (selectedType === 'HIL_SENSOR' && k.startsWith('hil_gps_')) return false;
      if (selectedType === 'HIL_GPS' && k.startsWith('hil_imu_')) return false;
      if (selectedType !== 'HIL_SENSOR' && selectedType !== 'HIL_GPS' && k.startsWith('hil_')) return false;
      return true;
    }
  );
  type Path = Array<['children'|'repeated',number]>;
  const setStructured = (field:string,path:Path,value:string,attribute=false) => {
    const props=JSON.parse(JSON.stringify(data.compProps || {}));
    let target=props[field];for(const [kind,index] of path) target=target[kind][index];
    if(attribute) target.attrs={...target.attrs,value};else target.value=value;
    onChange({compProps:props});
  };
  const structuredField = (field:string,entry:any,path:Path,label:string):ReactNode => {
    const value=String(entry.value ?? ''),hasOutput=entry.attrs && 'value' in entry.attrs;
    const children=entry.children || [],repeated=entry.repeated || [];
    const row=(text:string,current:string,attribute=false)=> <div className="field-row" key={`${text}:${path.map(part=>part.join(':')).join('/')}`}>
      <label>{text}{entry.attrs?.sense ? ` (${entry.attrs.sense})` : ''}</label>
      {/[\r\n\s]/.test(current.trim()) || entry.name==='tableData'
        ? <textarea key={text+current} aria-label={text} defaultValue={current} rows={4} onBlur={event=>setStructured(field,path,event.target.value,attribute)} />
        : entry.name==='independentVar' ? <SignalPathInput value={current} onChange={value=>setStructured(field,path,value,attribute)} />
        : <DisplayNumberInput commitOnBlur aria-label={text} value={current} onChange={event=>setStructured(field,path,event.target.value,attribute)} />}
    </div>;
    return <div key={label}>
      {hasOutput && row(label+'.value',String(entry.attrs.value),true)}
      {(!hasOutput && !children.length || value.trim()) && row(label,value)}
      {children.map((child:any,i:number)=>structuredField(field,child,[...path,['children',i]],label+'.'+(child.name || i)))}
      {repeated.map((child:any,i:number)=>structuredField(field,child,[...path,['repeated',i]],label+`[${i+1}]`))}
    </div>;
  };

  return (
    <div className="comp-prop-panel">
      <div className="comp-prop-header">
        <span className="comp-prop-badge" style={{ background: meta.color }}>
          {meta.icon} {meta.label}
        </span>
        {onDelete && (
          <button className="delete-btn" onClick={onDelete} title="删除组件">🗑️ 删除</button>
        )}
      </div>

      <div className="field-row">
        <label>输出信号 name</label>
        <SignalPathInput
          value={data.name || ''}
          onChange={setOutput}
          inputLabel="输出信号"
          placeholder="组件名 = 输出属性"
        />
      </div>

      {data.itemType === 'constant' && (
        <div className="field-row">
          <label>常数值</label>
          <DisplayNumberInput commitOnBlur
            value={String(data.compProps?.constant?.value ?? '0')}
            onChange={event => setParam('constant', event.target.value)} />
        </div>
      )}

      {!isConstant && (!isFunction || !!data.inputs?.length) && <>
        <div className="prop-divider" />
        <div className="comp-prop-subtitle">
          输入信号（端口）
          {!isFunction && <span className="expr-props-hint">改名即改变该端口接收的信号（重连）</span>}
        </div>
        {(data.inputs && data.inputs.length > 0 ? data.inputs : ['']).map((s: string, i: number) => (
          <div className="field-row" key={i}>
            <label>输入 {i + 1}</label>
            <SignalPathInput
              value={s || ''}
              onChange={value => setInput(i, value)}
              inputLabel={`输入 ${i + 1}`}
              placeholder="信号名，如 fcs/cmd"
            />
          </div>
        ))}
      </>}

      {(isFunction || data.compProps?.clipto) && (
        <>
          <div className="prop-divider" />
          <div className="comp-prop-subtitle">输出限幅 clipto</div>
          <div className={isFunction ? 'inline-function-clip-fields' : undefined}>
            <div className="field-row">
              <label>下限 min</label>
              <DisplayNumberInput commitOnBlur aria-label="下限 min"
                value={data.cliptoMin ?? nestedValue('clipto', 'min')}
                onChange={e => setClip('cliptoMin', e.target.value)}
                placeholder="如 0.0"
              />
            </div>
            <div className="field-row">
              <label>上限 max</label>
              <DisplayNumberInput commitOnBlur aria-label="上限 max"
                value={data.cliptoMax ?? nestedValue('clipto', 'max')}
                onChange={e => setClip('cliptoMax', e.target.value)}
                placeholder="如 0.9999"
              />
            </div>
          </div>
        </>
      )}

      {data.itemType === 'aerosurface_scale' && (
        <>
          <div className="prop-divider" />
          <div className="comp-prop-subtitle">输入范围 domain（省略时 −1 到 1）</div>
          {(['min', 'max'] as const).map(bound => (
            <div className="field-row" key={`domain-${bound}`}>
              <label>{bound === 'min' ? '下限 min' : '上限 max'}</label>
              <DisplayNumberInput commitOnBlur value={nestedValue('domain', bound)}
                placeholder={bound === 'min' ? '-1' : '1'}
                onChange={e => setNestedParam('domain', bound, e.target.value)} />
            </div>
          ))}
          <div className="prop-divider" />
          <div className="comp-prop-subtitle">输出范围 range</div>
          {(['min', 'max'] as const).map(bound => (
            <div className="field-row" key={`range-${bound}`}>
              <label>{bound === 'min' ? '下限 min' : '上限 max'}</label>
              <DisplayNumberInput commitOnBlur value={nestedValue('range', bound)}
                onChange={e => setNestedParam('range', bound, e.target.value)} />
            </div>
          ))}
        </>
      )}

      {expression && (
        <>
          <div className="prop-divider" />
          <div className="comp-prop-subtitle">函数表达式</div>
          {expression.kind !== 'value' && <div className="field-row">
            <label>运算</label>
            {canChangeOperation ? <select aria-label="运算" value={expression.kind}
              onChange={event => onChange({ expression: { ...expression, kind: event.target.value } })}>
              {interchangeableOperations.map(kind => <option key={kind} value={kind}>{BLOCK_DEFS[kind].label}</option>)}
            </select> : <span>{BLOCK_DEFS[expression.kind]?.label || expression.kind}</span>}
          </div>}
          {constants.map((constant, index) => {
            const title = constants.length === 1 ? '常数' : `常数 ${index + 1}`;
            return <div key={index} className="field-row">
              <label>{title}</label>
              <FloatInput aria-label={title} readOnly={!onConstantChange} value={constant.value}
                onValueChange={value => onConstantChange?.(index, value)} />
            </div>;
          })}
        </>
      )}

      {onEditExpression && (
        <>
          {!expression && <div className="prop-divider" />}
          <button className={expression ? 'diagram-auto-size' : 'ae-open-expr-btn'} style={{ width: '100%' }} onClick={onEditExpression}>
            {data.itemType === 'aero_table' ? '▦ 3D 预览与编辑数据' : expression ? '高级表达式编辑' : '📐 编辑函数表达式'}
          </button>
        </>
      )}

      {paramFields.length > 0 && (
        <>
          <div className="prop-divider" />
          <div className="comp-prop-subtitle" style={{ cursor: 'pointer' }} onClick={() => setCollapsed(!collapsed)}>
            参数 {collapsed ? '▶' : '▼'}
          </div>
          {!collapsed && paramFields.map(([field, v]: [string, any]) => (
            v.children || v.repeated || v.attrs && 'value' in v.attrs ? structuredField(field,v,[],field) : <div className="field-row" key={field}>
              <label>{PARAM_LABELS[field] || field}</label>
              {field==='axis' ? <select value={String(v.value || 'X').toUpperCase()} onChange={event=>setParam(field,event.target.value)}>{['X','Y','Z'].map(axis=><option key={axis}>{axis}</option>)}</select>
                : field==='zero_centered' ? <select value={String(['false','0'].includes(String(v.value).toLowerCase())?0:1)} onChange={event=>setParam(field,event.target.value)}><option value="1">启用</option><option value="0">关闭</option></select>
                : field === 'property' || field === 'properties' || field === 'input' || field === 'output' || field.startsWith('hil_')
                ? <SignalPathInput value={String(v.value ?? '')} onChange={value => setParam(field, value)} multiple={field === 'properties'} />
                : <DisplayNumberInput commitOnBlur value={String(v.value ?? '')} onChange={e => setParam(field, e.target.value)} />}
            </div>
          ))}
        </>
      )}

      {!isFunction && <div className="expr-props-empty" style={{ marginTop: 12 }}>
        <p className="expr-props-hint">
          输出：<code>{shortName(data.name || data.outputSignal)}</code><br />
          类型：{data.itemType}
        </p>
      </div>}
    </div>
  );
}
