import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import SignalPathInput from './SignalPathInput';
import './scriptEditorDialog.css';

interface ScriptEvent {
  name: string;
  condition: string;
  sets: { name: string; value: string }[];
  notifies: string[];
}

export interface ScriptEditorValue {
  name: string;
  aircraft: string;
  initialize: string;
  start: string;
  end: string;
  dt: string;
  events: ScriptEvent[];
}

interface Props {
  value: ScriptEditorValue;
  variables: string[];
  onChange: (value: ScriptEditorValue) => void;
  onSave: (value: ScriptEditorValue) => Promise<void>;
  onClose: () => void;
}

const parameters = [
  { key: 'aircraft', label: '模型', placeholder: '机型名称', time: false },
  { key: 'initialize', label: '初始化', placeholder: '默认初始化', time: false },
  { key: 'start', label: '起始时间', placeholder: '未设置', time: true },
  { key: 'end', label: '结束时间', placeholder: '未设置', time: true },
  { key: 'dt', label: '步长 Δt', placeholder: '未设置', time: true },
] as const;

const operators = [
  { value: '==', symbol: '=', aliases: ['eq', '='] },
  { value: '!=', symbol: '≠', aliases: ['ne', 'nq'] },
  { value: '>', symbol: '>', aliases: ['gt'] },
  { value: '<', symbol: '<', aliases: ['lt'] },
  { value: '>=', symbol: '≥', aliases: ['ge'] },
  { value: '<=', symbol: '≤', aliases: ['le'] },
];

function splitCondition(condition: string): [string, string, string] {
  const match = condition.match(/^\s*(.*?)\s*(<=|>=|!=|==|<|>|=|\s(?:le|ge|lt|gt|eq|ne|nq)\s)\s*(.*?)\s*$/i);
  return match ? [match[1], match[2].trim(), match[3]] : [condition, '==', ''];
}

export default function ScriptEditorDialog({ value, variables, onChange, onSave, onClose }: Props) {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const focusAddedEvent = useRef(false);
  const lastEventName = useRef<HTMLInputElement>(null);
  const variablePlaceholder = variables[0] || '输入变量或选择信号';

  useLayoutEffect(() => {
    if (!focusAddedEvent.current) return;
    focusAddedEvent.current = false;
    lastEventName.current?.focus();
    lastEventName.current?.select();
  }, [value.events.length]);

  function updateEvent(index: number, next: Partial<ScriptEvent>) {
    onChange({ ...value, events: value.events.map((event, i) => i === index ? { ...event, ...next } : event) });
  }

  function addEvent() {
    focusAddedEvent.current = true;
    const newEvent = { name: `事件 ${value.events.length + 1}`, condition: '', sets: [], notifies: [] };
    onChange({ ...value, events: [...value.events, newEvent] });
  }

  async function save() {
    setSaving(true);
    setSaveError('');
    try {
      await onSave(value);
      onClose();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  return createPortal(
    <div className="script-editor-overlay">
      <div className="script-editor-modal" role="dialog" aria-label="测试脚本逻辑" onClick={event => event.stopPropagation()}>
        <header className="script-editor-head">
          <div className="script-editor-heading">
            <h2>测试脚本逻辑</h2>
            <code title={value.name}>{value.name}</code>
          </div>
          <div className="script-editor-toolbar">
            <button type="button" className="script-editor-save" disabled={saving} onClick={save}>
              {saving ? '正在上传…' : '保存到仿真机'}
            </button>
            <button type="button" className="script-icon-button" aria-label="关闭脚本编辑器" title="关闭" onClick={onClose}>×</button>
          </div>
        </header>
        {saveError && <div className="script-editor-save-error" role="alert">保存失败：{saveError}</div>}

        <section className="script-editor-summary" aria-label="仿真参数">
          {parameters.map(({ key, label, placeholder, time }) => (
            <label key={key} className={time ? 'script-parameter-time' : 'script-parameter-model'}>
              <span>{label}{time && <small> / s</small>}</span>
              <input value={value[key]} placeholder={placeholder} inputMode={time ? 'decimal' : undefined}
                onChange={event => onChange({ ...value, [key]: event.target.value })} />
            </label>
          ))}
        </section>

        <div className="script-flow-board">
          <div className="script-flow-timeline">
            <div className="script-flow-stage script-flow-start">
              <span>开始仿真</span><code>{value.start ? `${value.start} s` : '未设置'}</code>
            </div>

            {value.events.map((scriptEvent, eventIndex) => {
              const [left, operator, right] = splitCondition(scriptEvent.condition);
              const normalizedOperator = operator.toLowerCase();
              const selectedOperator = operators.find(item => item.value === normalizedOperator || item.aliases.includes(normalizedOperator));
              const updateCondition = (a: string, op: string, b: string) =>
                updateEvent(eventIndex, { condition: `${a} ${op} ${b}`.trim() });

              return (
                <article className="script-flow-event" key={eventIndex}>
                  <span className="script-event-number" aria-label={`事件 ${eventIndex + 1}`}>{eventIndex + 1}</span>
                  <header className="script-flow-node-title">
                    <input ref={eventIndex === value.events.length - 1 ? lastEventName : undefined} aria-label="事件名称"
                      value={scriptEvent.name} placeholder="事件名称"
                      onChange={event => updateEvent(eventIndex, { name: event.target.value })} />
                    <button type="button" className="script-icon-button script-delete" aria-label="删除事件" title="删除事件"
                      onClick={() => onChange({ ...value, events: value.events.filter((_, i) => i !== eventIndex) })}>×</button>
                  </header>

                  <div className="script-event-fields">
                    <div className="script-field-row script-flow-condition">
                      <span className="script-field-label">触发条件</span>
                      <SignalPathInput inputLabel="条件变量" title={left} value={left} placeholder={variablePlaceholder}
                        onChange={path => updateCondition(path, operator, right)} />
                      <select aria-label="条件运算符" value={selectedOperator?.value || '=='}
                        onChange={event => updateCondition(left, event.target.value, right)}>
                        {operators.map(item => <option key={item.value} value={item.value}>{item.symbol}</option>)}
                      </select>
                      <SignalPathInput className="script-field-value" inputLabel="条件比较值" title={right} value={right} placeholder="数值或信号"
                        onChange={next => updateCondition(left, operator, next)} />
                    </div>

                    {scriptEvent.sets.map((set, setIndex) => (
                      <div className="script-field-row" key={`set-${setIndex}`}>
                        <span className="script-field-label">{setIndex === 0 && '设置变量'}</span>
                        <SignalPathInput inputLabel="设置变量" title={set.name} value={set.name} placeholder={variablePlaceholder}
                          onChange={name => updateEvent(eventIndex, {
                            sets: scriptEvent.sets.map((item, i) => i === setIndex ? { ...item, name } : item),
                          })} />
                        <span className="script-field-equals" aria-hidden="true">=</span>
                        <SignalPathInput className="script-field-value" inputLabel="设置值" title={set.value} value={set.value} placeholder="数值或信号"
                          onChange={next => updateEvent(eventIndex, {
                            sets: scriptEvent.sets.map((item, i) => i === setIndex ? { ...item, value: next } : item),
                          })} />
                        <button type="button" className="script-icon-button script-delete" aria-label="删除变量" title="删除变量"
                          onClick={() => updateEvent(eventIndex, { sets: scriptEvent.sets.filter((_, i) => i !== setIndex) })}>−</button>
                      </div>
                    ))}

                    {scriptEvent.notifies.map((notify, notifyIndex) => (
                      <div className="script-field-row" key={`notify-${notifyIndex}`}>
                        <span className="script-field-label">{notifyIndex === 0 && '通知'}</span>
                        <SignalPathInput className="script-notify-input" inputLabel="通知信号" title={notify} value={notify}
                          placeholder="输入通知信号或从索引选择"
                          onChange={path => updateEvent(eventIndex, {
                            notifies: scriptEvent.notifies.map((item, i) => i === notifyIndex ? path : item),
                          })} />
                        <button type="button" className="script-icon-button script-delete" aria-label="删除通知" title="删除通知"
                          onClick={() => updateEvent(eventIndex, { notifies: scriptEvent.notifies.filter((_, i) => i !== notifyIndex) })}>−</button>
                      </div>
                    ))}
                  </div>

                  <footer className="script-event-actions">
                    <button type="button" className="script-add-button"
                      onClick={() => updateEvent(eventIndex, { sets: [...scriptEvent.sets, { name: '', value: '' }] })}>
                      <span aria-hidden="true">+</span>添加变量
                    </button>
                    <button type="button" className="script-add-button"
                      onClick={() => updateEvent(eventIndex, { notifies: [...scriptEvent.notifies, ''] })}>
                      <span aria-hidden="true">+</span>添加通知
                    </button>
                  </footer>
                </article>
              );
            })}

            <div className="script-event-insert">
              <button type="button" className="script-add-button" onClick={addEvent}>
                <span aria-hidden="true">+</span>添加事件
              </button>
            </div>
            <div className="script-flow-stage script-flow-end">
              <span>结束仿真</span><code>{value.end ? `${value.end} s` : '未设置'}</code>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
