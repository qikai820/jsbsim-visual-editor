import DisplayNumberInput from '../DisplayNumberInput';
import FloatInput from '../FloatInput';
import { Fragment, type ReactNode } from 'react';
import SignalPathInput from '../SignalPathInput';
import PropertyPanelHeader from '../PropertyPanelHeader';
import { useLanguage } from '../../i18n';
import type { ExprNode } from '../../types';
import { expressionBlockName } from '../../utils/expressionConverter';
import { signalComponentName } from '../../utils/signalGraph';
import { sensorComponentKind } from '../../utils/sensorPrecision';
import { functionConstants } from './InlineFunctionBlock';

interface ComponentPropertyPanelProps {
  data: any;
  onChange: (patch: any) => void;
  onDelete: () => void;
  onEditExpression?: () => void;
  onConstantChange?: (index: number, value: number) => void;
  linkedSensor?: { data: any; onChange?: (patch: any) => void };
}

const interchangeableOperations = ['product', 'sum', 'min', 'max', 'avg', 'and', 'or'] as const;
const sensorTypes = new Set(['sensor', 'accelerometer', 'gyro', 'magnetometer']);

// Fields that are represented elsewhere (ports / name) and should not be shown
// as generic scalar params.
const EXCLUDED = new Set(['input', 'output', 'properties', 'clipto']);

// Friendly labels for common component params.
const PARAM_LABELS: Record<string, [string, string]> = {
  gain: ['增益', 'Gain'], lag: ['滞后', 'Lag'], bias: ['偏置', 'Bias'],
  clipto_min: ['限幅下限', 'Clip Minimum'], clipto_max: ['限幅上限', 'Clip Maximum'],
  deadband: ['死区', 'Deadband'], trigger: ['触发', 'Trigger'],
  width: ['宽度', 'Width'], center: ['中心', 'Center'], axis: ['轴向', 'Axis'],
  c1: ['系数 c1', 'Coefficient c1'], c2: ['系数 c2', 'Coefficient c2'], c3: ['系数 c3', 'Coefficient c3'],
  c4: ['系数 c4', 'Coefficient c4'], c5: ['系数 c5', 'Coefficient c5'], c6: ['系数 c6', 'Coefficient c6'],
  kp: ['比例 Kp', 'Proportional Kp'], ki: ['积分 Ki', 'Integral Ki'], kd: ['微分 Kd', 'Derivative Kd'],
  delay: ['延迟', 'Delay'], noise: ['噪声', 'Noise'],
  drift_rate: ['漂移率', 'Drift Rate'], constant: ['常数', 'Constant'],
  zero_centered: ['零点居中', 'Zero-Centered'],
};

function parameterFields(data: any) {
  const selectedType = data.compProps?.type?.value;
  return Object.entries(data.compProps || {}).filter(([key, value]) => {
    if (EXCLUDED.has(key) || !value || typeof value !== 'object' || !('value' in value)) return false;
    if (data.itemType === 'constant' && key === 'constant') return false;
    if (data.itemType === 'aerosurface_scale' && (key === 'domain' || key === 'range')) return false;
    // HIL output configuration fields belong to the selected protocol.
    if (selectedType === 'HIL_SENSOR') return !key.startsWith('hil_gps_');
    if (selectedType === 'HIL_GPS') return !key.startsWith('hil_imu_');
    return !key.startsWith('hil_');
  });
}

function scalarPatch(data: any, field: string, value: string, attrs = data.compProps?.[field]?.attrs || {}) {
  return {
    ...(field === 'gain' ? { gains: [value, ...(data.gains || []).slice(1)] } : {}),
    compProps: {
      ...(data.compProps || {}),
      [field]: { ...data.compProps?.[field], value, attrs },
    },
  };
}

export default function ComponentPropertyPanel({ data, onChange, onDelete, onEditExpression, onConstantChange,
  linkedSensor }: ComponentPropertyPanelProps) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const meta = data.meta || { icon: '•', color: '#64748b' };
  const componentTitle = signalComponentName(sensorComponentKind(data) ?? data.itemType, isZh);
  const lowerLimit = tr('下限', 'Minimum');
  const upperLimit = tr('上限', 'Maximum');
  const isFunction = data.itemType === 'function' || data.itemType === 'fcs_function';
  const expression = isFunction ? data.expression as ExprNode | undefined : undefined;
  const constants = functionConstants(expression);
  const canChangeOperation = expression && 'children' in expression &&
    interchangeableOperations.some(kind => kind === expression.kind);
  const isConstant = data.itemType === 'constant' || expression?.kind === 'value';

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

  const paramFields = parameterFields(data);
  const linkedFields = linkedSensor ? parameterFields(linkedSensor.data) : [];
  type Path = Array<['children' | 'repeated', number]>;
  type Patch = (patch: any) => void;
  const structuredField = (entry: any, path: Path, label: string,
    change: (path: Path, value: string, attribute: boolean) => void): ReactNode => {
    const value=String(entry.value ?? ''),hasOutput=entry.attrs && 'value' in entry.attrs;
    const children=entry.children || [],repeated=entry.repeated || [];
    const row=(text:string,current:string,attribute=false)=> <div className="field-row" key={`${text}:${path.map(part=>part.join(':')).join('/')}`}>
      <label>{text}{entry.attrs?.sense ? ` (${entry.attrs.sense})` : ''}</label>
      {/[\r\n\s]/.test(current.trim()) || entry.name==='tableData'
        ? <textarea key={text+current} aria-label={text} defaultValue={current} rows={4} onBlur={event=>change(path,event.target.value,attribute)} />
        : entry.name==='independentVar' ? <SignalPathInput value={current} onChange={value=>change(path,value,attribute)} />
        : <DisplayNumberInput commitOnBlur aria-label={text} value={current} onChange={event=>change(path,event.target.value,attribute)} />}
    </div>;
    return <div key={label}>
      {hasOutput && row(label+'.value',String(entry.attrs.value),true)}
      {(!hasOutput && !children.length || value.trim()) && row(label,value)}
      {children.map((child:any,i:number)=>structuredField(child,[...path,['children',i]],label+'.'+(child.name || i),change))}
      {repeated.map((child:any,i:number)=>structuredField(child,[...path,['repeated',i]],label+`[${i+1}]`,change))}
    </div>;
  };

  const renderParameter = (component: any, apply: Patch | undefined, [field, entry]: [string, any]) => {
    if (entry.children || entry.repeated || entry.attrs && 'value' in entry.attrs) {
      return structuredField(entry, [], field, (path, value, attribute) => {
        const compProps = structuredClone(component.compProps);
        let target = compProps[field];
        for (const [kind, index] of path) target = target[kind][index];
        if (attribute) target.attrs = { ...target.attrs, value };
        else target.value = value;
        apply?.({ compProps });
      });
    }

    const label = PARAM_LABELS[field]?.[isZh ? 0 : 1] || field;
    const value = String(entry.value ?? '');
    const setValue = (value: string) => apply?.(scalarPatch(component, field, value));
    return <Fragment key={field}>
      <div className="field-row" data-parameter={field}>
        <label>{label}</label>
        {field === 'axis' ? <select aria-label={label} value={(value || 'X').toUpperCase()} onChange={event=>setValue(event.target.value)}>
          {['X','Y','Z'].map(axis=><option key={axis}>{axis}</option>)}
        </select> : field === 'zero_centered' ? <select aria-label={label} value={['false','0'].includes(value.toLowerCase()) ? '0' : '1'} onChange={event=>setValue(event.target.value)}>
          <option value="1">{tr('启用', 'Enabled')}</option><option value="0">{tr('关闭', 'Disabled')}</option>
        </select> : field === 'property' || field.startsWith('hil_')
          ? <SignalPathInput value={value} onChange={setValue} inputLabel={label} />
          : <DisplayNumberInput commitOnBlur exactValue={sensorTypes.has(component.itemType)}
              aria-label={label} value={value} onChange={event=>setValue(event.target.value)} />}
      </div>
      {field === 'noise' && ([
        ['distribution', tr('噪声分布', 'Noise Distribution'), [['GAUSSIAN', tr('高斯', 'Gaussian')], ['UNIFORM', tr('均匀', 'Uniform')]]],
        ['variation', tr('噪声幅值类型', 'Noise Magnitude Type'), [['ABSOLUTE', tr('绝对值', 'Absolute')], ['PERCENT', tr('百分比', 'Percent')]]],
      ] as const).map(([attribute, title, choices]) => {
        const current = entry.attrs?.[attribute];
        if (current === undefined) return null;
        return <div className="field-row" key={attribute} data-parameter={`noise-${attribute}`}>
          <label>{title}</label>
          <select aria-label={title} value={current} onChange={event=>apply?.(scalarPatch(component, field, value,
            { ...entry.attrs, [attribute]: event.target.value }))}>
            {!choices.some(([key]) => key === current) && <option value={current}>{current}</option>}
            {choices.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
          </select>
        </div>;
      })}
    </Fragment>;
  };

  return (
    <div className="comp-prop-panel property-inspector">
      <PropertyPanelHeader title={componentTitle} icon={meta.icon} color={meta.color} onRemove={onDelete} />

      <div className="field-row">
        <label>{tr('输出信号', 'Output Signal')}</label>
        <SignalPathInput
          value={data.name || ''}
          onChange={setOutput}
          inputLabel={tr('输出信号', 'Output Signal')}
          placeholder={tr('组件名 = 输出属性', 'Component name = output property')}
        />
      </div>

      {data.itemType === 'constant' && (
        <div className="field-row">
          <label>{tr('常数值', 'Constant Value')}</label>
          <DisplayNumberInput commitOnBlur
            value={String(data.compProps?.constant?.value ?? '0')}
            onChange={event => onChange(scalarPatch(data, 'constant', event.target.value))} />
        </div>
      )}

      {!isConstant && (!isFunction || !!data.inputs?.length) && <>
        <div className="prop-divider" />
        <div className="comp-prop-subtitle">
          {tr('输入信号', 'Input Signals')}
          {!isFunction && <span className="expr-props-hint">{tr('改名即改变该端口接收的信号（重连）', 'Editing an input name reconnects the port to that signal.')}</span>}
        </div>
        {(data.inputs && data.inputs.length > 0 ? data.inputs : ['']).map((s: string, i: number) => (
          <div className="field-row" key={i}>
            <label>{tr('输入', 'Input')} {i + 1}</label>
            <SignalPathInput
              value={s || ''}
              onChange={value => setInput(i, value)}
              inputLabel={`${tr('输入', 'Input')} ${i + 1}`}
              placeholder={tr('信号名，如 fcs/cmd', 'Signal name, e.g. fcs/cmd')}
            />
          </div>
        ))}
      </>}

      {(isFunction || data.compProps?.clipto) && (
        <>
          <div className="prop-divider" />
          <div className="comp-prop-subtitle">{tr('输出限幅', 'Output Limits')}</div>
          <div className="inspector-paired-fields">
            <div className="field-row">
              <label>{lowerLimit}</label>
              <DisplayNumberInput commitOnBlur aria-label={lowerLimit}
                value={data.cliptoMin ?? nestedValue('clipto', 'min')}
                onChange={e => setClip('cliptoMin', e.target.value)}
                placeholder="0.0"
              />
            </div>
            <div className="field-row">
              <label>{upperLimit}</label>
              <DisplayNumberInput commitOnBlur aria-label={upperLimit}
                value={data.cliptoMax ?? nestedValue('clipto', 'max')}
                onChange={e => setClip('cliptoMax', e.target.value)}
                placeholder="0.9999"
              />
            </div>
          </div>
        </>
      )}

      {data.itemType === 'aerosurface_scale' && (
        <>
          <div className="prop-divider" />
          <div className="comp-prop-subtitle">{tr('输入范围（默认 −1 到 1）', 'Input Range (Default: −1 to 1)')}</div>
          <div className="inspector-paired-fields">{(['min', 'max'] as const).map(bound => (
            <div className="field-row" key={`domain-${bound}`}>
              <label>{bound === 'min' ? lowerLimit : upperLimit}</label>
              <DisplayNumberInput commitOnBlur value={nestedValue('domain', bound)}
                placeholder={bound === 'min' ? '-1' : '1'}
                onChange={e => setNestedParam('domain', bound, e.target.value)} />
            </div>
          ))}</div>
          <div className="prop-divider" />
          <div className="comp-prop-subtitle">{tr('输出范围', 'Output Range')}</div>
          <div className="inspector-paired-fields">{(['min', 'max'] as const).map(bound => (
            <div className="field-row" key={`range-${bound}`}>
              <label>{bound === 'min' ? lowerLimit : upperLimit}</label>
              <DisplayNumberInput commitOnBlur value={nestedValue('range', bound)}
                onChange={e => setNestedParam('range', bound, e.target.value)} />
            </div>
          ))}</div>
        </>
      )}

      {expression && (
        <>
          <div className="prop-divider" />
          <div className="comp-prop-subtitle">{tr('函数表达式', 'Function Expression')}</div>
          {expression.kind !== 'value' && <div className="field-row">
            <label>{tr('运算', 'Operation')}</label>
            {canChangeOperation ? <select aria-label={tr('运算', 'Operation')} value={expression.kind}
              onChange={event => onChange({ expression: { ...expression, kind: event.target.value } })}>
              {interchangeableOperations.map(kind => <option key={kind} value={kind}>{expressionBlockName(kind, isZh)}</option>)}
            </select> : <span>{expressionBlockName(expression.kind, isZh)}</span>}
          </div>}
          {constants.map((constant, index) => {
            const constantLabel = tr('常数', 'Constant');
            const title = constants.length === 1 ? constantLabel : `${constantLabel} ${index + 1}`;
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
            {data.itemType === 'aero_table' ? tr('3D 预览与编辑数据', '3D Preview and Edit Data')
              : expression ? tr('高级表达式编辑', 'Advanced Expression Editing') : tr('编辑函数表达式', 'Edit Function Expression')}
          </button>
        </>
      )}

      {(paramFields.length > 0 || linkedFields.length > 0) && (
        <details className="inspector-disclosure" open>
          <summary>{tr('参数', 'Parameters')}</summary>
          {linkedSensor && linkedFields.length > 0 && (
            <fieldset className="linked-sensor-parameters" disabled={!linkedSensor.onChange}>
              <legend className="comp-prop-subtitle">{tr('误差模型', 'Error Model')} · {linkedSensor.data.name}</legend>
              {linkedFields.map(field => renderParameter(linkedSensor.data, linkedSensor.onChange, field))}
            </fieldset>
          )}
          {paramFields.map(field => renderParameter(data, onChange, field))}
        </details>
      )}
    </div>
  );
}
