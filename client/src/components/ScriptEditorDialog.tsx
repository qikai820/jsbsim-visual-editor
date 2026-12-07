import { uiText } from '../i18n';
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
  { key: 'aircraft', get label() { return uiText("模型", "Model"); }, get placeholder() { return uiText("机型名称", "Type Name"); }, time: false },
  { key: 'initialize', get label() { return uiText("初始化", "Initialize"); }, get placeholder() { return uiText("默认初始化", "Default Initialization"); }, time: false },
  { key: 'start', get label() { return uiText("起始时间", "Start Time"); }, get placeholder() { return uiText("未设置", "Not set"); }, time: true },
  { key: 'end', get label() { return uiText("结束时间", "End Time"); }, get placeholder() { return uiText("未设置", "Not set"); }, time: true },
  { key: 'dt', get label() { return uiText("步长 Δt", "Step length"); }, get placeholder() { return uiText("未设置", "Not set"); }, time: true },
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
      <div className="script-editor-modal" role="dialog" aria-label={uiText("测试脚本逻辑", "Test script logic")} onClick={event => event.stopPropagation()}>
        <header className="script-editor-head">
          <div className="script-editor-heading">
            <h2>{uiText("测试脚本逻辑", "Test script logic")}</h2>
            <code title={value.name}>{value.name}</code>
          </div>
          <div className="script-editor-toolbar">
            <button type="button" className="script-editor-save" disabled={saving} onClick={save}>
              {saving ? uiText("正在上传…", "Uploading...") : uiText("保存到仿真机", "Save to Simulator")}
            </button>
            <button type="button" className="script-icon-button" aria-label={uiText("关闭脚本编辑器", "Close Script Editor")} title={uiText("关闭", "Close")} onClick={onClose}>×</button>
          </div>
        </header>
        {saveError && <div className="script-editor-save-error" role="alert">{uiText("保存失败：", "Save failed: ")}{saveError}</div>}

        <section className="script-editor-summary" aria-label={uiText("仿真参数", "Simulation Parameters")}>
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
              <span>{uiText("开始仿真", "Start Simulation")}</span><code>{value.start ? `${value.start} s` : uiText("未设置", "Not set")}</code>
            </div>

            {value.events.map((scriptEvent, eventIndex) => {
              const [left, operator, right] = splitCondition(scriptEvent.condition);
              const normalizedOperator = operator.toLowerCase();
              const selectedOperator = operators.find(item => item.value === normalizedOperator || item.aliases.includes(normalizedOperator));
              const updateCondition = (a: string, op: string, b: string) =>
                updateEvent(eventIndex, { condition: `${a} ${op} ${b}`.trim() });

              return (
                <article className="script-flow-event" key={eventIndex}>
                  <span className="script-event-number" aria-label={uiText("事件 {0}", "Incident {0}", eventIndex + 1)}>{eventIndex + 1}</span>
                  <header className="script-flow-node-title">
                    <input ref={eventIndex === value.events.length - 1 ? lastEventName : undefined} aria-label={uiText("事件名称", "Event Name")}
                      value={scriptEvent.name} placeholder={uiText("事件名称", "Event Name")}
                      onChange={event => updateEvent(eventIndex, { name: event.target.value })} />
                    <button type="button" className="script-icon-button script-delete" aria-label={uiText("删除事件", "Delete Event")} title={uiText("删除事件", "Delete Event")}
                      onClick={() => onChange({ ...value, events: value.events.filter((_, i) => i !== eventIndex) })}>×</button>
                  </header>

                  <div className="script-event-fields">
                    <div className="script-field-row script-flow-condition">
                      <span className="script-field-label">{uiText("触发条件", "Trigger Condition")}</span>
                      <SignalPathInput inputLabel={uiText("条件变量", "Conditional variable")} title={left} value={left} placeholder={variablePlaceholder}
                        onChange={path => updateCondition(path, operator, right)} />
                      <select aria-label={uiText("条件运算符", "Conditional Operators")} value={selectedOperator?.value || '=='}
                        onChange={event => updateCondition(left, event.target.value, right)}>
                        {operators.map(item => <option key={item.value} value={item.value}>{item.symbol}</option>)}
                      </select>
                      <SignalPathInput className="script-field-value" inputLabel={uiText("条件比较值", "Conditional comparison value")} title={right} value={right} placeholder={uiText("数值或信号", "Value or signal")}
                        onChange={next => updateCondition(left, operator, next)} />
                    </div>

                    {scriptEvent.sets.map((set, setIndex) => (
                      <div className="script-field-row" key={`set-${setIndex}`}>
                        <span className="script-field-label">{setIndex === 0 && uiText("设置变量", "Set Variables")}</span>
                        <SignalPathInput inputLabel={uiText("设置变量", "Set Variables")} title={set.name} value={set.name} placeholder={variablePlaceholder}
                          onChange={name => updateEvent(eventIndex, {
                            sets: scriptEvent.sets.map((item, i) => i === setIndex ? { ...item, name } : item),
                          })} />
                        <span className="script-field-equals" aria-hidden="true">=</span>
                        <SignalPathInput className="script-field-value" inputLabel={uiText("设置值", "Set Value")} title={set.value} value={set.value} placeholder={uiText("数值或信号", "Value or signal")}
                          onChange={next => updateEvent(eventIndex, {
                            sets: scriptEvent.sets.map((item, i) => i === setIndex ? { ...item, value: next } : item),
                          })} />
                        <button type="button" className="script-icon-button script-delete" aria-label={uiText("删除变量", "Delete Variable")} title={uiText("删除变量", "Delete Variable")}
                          onClick={() => updateEvent(eventIndex, { sets: scriptEvent.sets.filter((_, i) => i !== setIndex) })}>−</button>
                      </div>
                    ))}

                    {scriptEvent.notifies.map((notify, notifyIndex) => (
                      <div className="script-field-row" key={`notify-${notifyIndex}`}>
                        <span className="script-field-label">{notifyIndex === 0 && uiText("通知", "Announcements")}</span>
                        <SignalPathInput className="script-notify-input" inputLabel={uiText("通知信号", "Notify the signal.")} title={notify} value={notify}
                          placeholder={uiText("输入通知信号或从索引选择", "Enter a notification signal or select it from the index")}
                          onChange={path => updateEvent(eventIndex, {
                            notifies: scriptEvent.notifies.map((item, i) => i === notifyIndex ? path : item),
                          })} />
                        <button type="button" className="script-icon-button script-delete" aria-label={uiText("删除通知", "Delete Notification")} title={uiText("删除通知", "Delete Notification")}
                          onClick={() => updateEvent(eventIndex, { notifies: scriptEvent.notifies.filter((_, i) => i !== notifyIndex) })}>−</button>
                      </div>
                    ))}
                  </div>

                  <footer className="script-event-actions">
                    <button type="button" className="script-add-button"
                      onClick={() => updateEvent(eventIndex, { sets: [...scriptEvent.sets, { name: '', value: '' }] })}>
                      <span aria-hidden="true">+</span>{uiText("添加变量", " Add Variable")}</button>
                    <button type="button" className="script-add-button"
                      onClick={() => updateEvent(eventIndex, { notifies: [...scriptEvent.notifies, ''] })}>
                      <span aria-hidden="true">+</span>{uiText("添加通知", " Organisation")}</button>
                  </footer>
                </article>
              );
            })}

            <div className="script-event-insert">
              <button type="button" className="script-add-button" onClick={addEvent}>
                <span aria-hidden="true">+</span>{uiText("添加事件", " Add Event")}</button>
            </div>
            <div className="script-flow-stage script-flow-end">
              <span>{uiText("结束仿真", "End Simulation")}</span><code>{value.end ? `${value.end} s` : uiText("未设置", "Not set")}</code>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
