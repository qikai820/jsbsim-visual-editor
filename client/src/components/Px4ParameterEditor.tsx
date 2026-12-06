import { uiText } from '../i18n';
import { useEffect, useState } from 'react';
import { validateParameterEdit, type ParameterMeta } from '../px4/metadata';
import type { Parameter } from '../px4/services';
import { formatParameterValue } from '../px4/protocol';

export default function Px4ParameterEditor({ parameter, meta, matched, connected, bidirectional, busy, bytewise, onWrite }: {
  parameter: Parameter; meta?: ParameterMeta; matched: boolean; connected: boolean;
  bidirectional: boolean; busy: boolean; bytewise: boolean; onWrite: (value: number) => void;
}) {
  const [draft, setDraft] = useState(() => formatParameterValue(parameter.value, parameter.type));
  useEffect(() => setDraft(formatParameterValue(parameter.value, parameter.type)), [parameter.name, parameter.value, parameter.type]);
  const readOnly = matched && meta?.readOnly;
  let value = NaN, error = '';
  try {
    if (!draft.trim()) throw Error(uiText("请输入新值", "Please enter a new value"));
    value = validateParameterEdit(Number(draft), parameter.type, bytewise, matched ? meta : undefined);
  } catch (e) { error = e instanceof Error ? e.message : String(e); }
  const changed = value !== parameter.value, disabled = !connected || !bidirectional || busy || !!readOnly;
  return <form className="px4-parameter-editor" onSubmit={event => { event.preventDefault(); if (!disabled && changed && !error) onWrite(value); }}>
    <label>{uiText("新值", "New Value")}<input aria-label={uiText("参数新值", "New value for parameters")} inputMode={parameter.type === 9 ? 'decimal' : 'numeric'} value={draft} disabled={disabled} onChange={event => setDraft(event.target.value)} aria-invalid={!!error}/></label>
    {!!meta?.values.length && <select aria-label={uiText("参数枚举值", "Parameter Count Values")} value={meta.values.some(option => String(option.value) === draft) ? draft : ''} disabled={disabled} onChange={event => { if (event.target.value) setDraft(event.target.value); }}>
      <option value="">{uiText("按数值输入", "Enter by Value")}</option>{meta.values.map(option => <option key={option.value} value={option.value}>{option.value} · {option.description}</option>)}
    </select>}
    {error && <small className="px4-error-text" role="alert">{error}</small>}
    <div className="px4-parameter-edit-actions"><button type="button" disabled={disabled || meta?.default === undefined} onClick={() => setDraft(String(meta?.default))}>{uiText("使用默认值", "Use default value")}</button><button className="px4-primary" type="submit" disabled={disabled || !changed || !!error}>{busy ? uiText("等待飞控确认…", "Waiting for flight confirmation...") : uiText("写入飞控", "Write to Flight Control")}</button></div>
    <small className="px4-muted">{readOnly ? uiText("固件标记为只读", "Solidware Mark as Read-only") : !connected ? uiText("等待飞控连接", "Waiting for flight connection") : !bidirectional ? uiText("当前通道不支持写入", "Writing is not supported in the current channel") : meta?.rebootRequired ? uiText("此参数写入后需重启飞控才生效", "This parameter needs to be re-engineered before it becomes effective after writing.") : uiText("写入后自动回读，确认飞控实际值", "Automatically read back after writing to confirm the actual flight value")}</small>
  </form>;
}
