import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLanguage } from '../../i18n';
import type { ComponentDef } from '../../types';
import { getComponentDef } from '../../utils/componentDefs';
import { aircraftInputs, aircraftPropertyName } from '../../utils/componentPresentation';
import { BLOCK_DEFS } from '../../utils/expressionConverter';
import { helpTopicKey, helpTopicText, helpTopicTitle, helpTopics, type HelpFamily, type HelpTopic } from './helpTopics';
import { helpCalculation } from './helpCalculations';
import { localize, type CalculationDetails } from './calculationDetails';
import './componentHelp.css';

const families: Record<HelpFamily, [string, string]> = {
  aircraft: ['飞机部件', 'Aircraft Components'],
  signal: ['信号组件', 'Signal Components'],
  expression: ['表达式运算块', 'Expression Blocks'],
};

const hilFields = ['transport', 'host', 'device', 'baud'];

function helpFields(def: ComponentDef, variant?: string) {
  return Object.entries(def.params).filter(([key]) => {
    if (def.type === 'input') return variant === 'HIL_ACTUATOR_CONTROLS' || !hilFields.includes(key);
    if (def.type !== 'output') return true;
    const common = ['name', 'type', 'rate', 'port'];
    if (variant?.startsWith('VIZTRA_')) return common.includes(key) || key === 'host' || key.startsWith('viztra_');
    if (variant === 'HIL_GPS') return common.includes(key) || hilFields.includes(key) || key.startsWith('hil_gps_');
    if (variant === 'HIL_SENSOR') return common.includes(key) || hilFields.includes(key) || key === 'imu_rotation' ||
      (key.startsWith('hil_') && !key.startsWith('hil_gps_'));
    return key !== 'imu_rotation' && !hilFields.includes(key) && !key.startsWith('hil_') && !key.startsWith('viztra_');
  });
}

function displayDefault(value: unknown) {
  if (value === '' || value == null) return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function WorkedCalculation({ details, isZh }: { details: CalculationDetails; isZh: boolean }) {
  const tr = (zh: string, en: string) => isZh ? zh : en;
  return <>
    <section>
      <h3>{tr('公式变量与组件字段', 'Formula Variables and Component Fields')}</h3>
      <div className="component-help-table component-help-variables">
        <table>
          <thead><tr>
            <th scope="col">{tr('符号', 'Symbol')}</th>
            <th scope="col">{tr('字段或来源', 'Field or Source')}</th>
            <th scope="col">{tr('单位', 'Unit')}</th>
            <th scope="col">{tr('范围与条件', 'Range and Conditions')}</th>
          </tr></thead>
          <tbody>{details.variables.map(({ symbol, field, unit, range }) => <tr key={symbol}>
            <th scope="row"><code>{symbol}</code></th>
            <td>{localize(field, isZh)}</td>
            <td>{localize(unit, isZh)}</td>
            <td>{localize(range, isZh)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>
    <section className="component-help-example component-help-worked">
      <h3>{tr('数值代入', 'Worked Example')}</h3>
      {details.context && <p>{localize(details.context, isZh)}</p>}
      <pre><code>{details.steps}</code></pre>
      <dl>
        <dt>{tr('预期输出', 'Expected Output')}</dt>
        <dd>{localize(details.expected, isZh)}</dd>
      </dl>
    </section>
  </>;
}

function AircraftReference({ def, variant, isZh }: { def: ComponentDef; variant?: string; isZh: boolean }) {
  const inputs = aircraftInputs(def, variant ?? def.params.type?.default);
  const fields = helpFields(def, variant);
  return <>
    {(inputs.length > 0 || def.outputs.length > 0) && <section>
      <h3>{isZh ? '画布端口' : 'Canvas Ports'}</h3>
      <div className="component-help-ports">
        {[{ label: isZh ? '输入' : 'Inputs', ports: inputs }, { label: isZh ? '输出' : 'Outputs', ports: def.outputs }].map(({ label, ports }) => (
          <div key={label}>
            <h4>{label}</h4>
            {ports.length > 0 ? <ul>{ports.map(port => <li key={port.id}>
              {isZh ? <>{port.label} <code>{port.id}</code></> : <code>{port.id}</code>}
            </li>)}</ul> : <span>—</span>}
          </div>
        ))}
      </div>
    </section>}
    {fields.length > 0 && <section>
      <h3>{isZh ? '参数' : 'Parameters'}</h3>
      <div className="component-help-table">
        <table>
          <thead><tr>
            <th scope="col">{isZh ? '参数' : 'Parameter'}</th>
            <th scope="col">{isZh ? '默认值' : 'Default'}</th>
            <th scope="col">{isZh ? '单位或选项' : 'Units or Options'}</th>
          </tr></thead>
          <tbody>{fields.map(([key, field]) => (
            <tr key={key}>
              <th scope="row">{aircraftPropertyName(def, key, isZh)}<br /><code>{key}</code></th>
              <td><code>{displayDefault(key === 'type' && variant ? variant : field.default)}</code></td>
              <td>{field.options?.join(' · ') || (field.unit === '帧/秒' && !isZh ? 'fps' : field.unit || '—')}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>}
  </>;
}

export default function ComponentHelpDialog({ initialTopic, onClose }: { initialTopic: HelpTopic; onClose: () => void }) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const [topic, setTopic] = useState(initialTopic);
  const [family, setFamily] = useState(initialTopic.family);
  const [query, setQuery] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const article = useRef<HTMLElement>(null);
  const titleId = useId();
  const currentKey = helpTopicKey(topic);
  const initialKey = helpTopicKey(initialTopic);
  const index = [...helpTopics];
  if (!index.some(item => helpTopicKey(item) === initialKey)) index.unshift(initialTopic);
  const search = query.trim().toLowerCase();
  const items = index.filter(item => search
    ? [helpTopicKey(item), helpTopicTitle(item, true), helpTopicTitle(item, false)].some(text => text.toLowerCase().includes(search))
    : item.family === family);
  const definition = topic.family === 'aircraft' ? getComponentDef(topic.type) : undefined;
  const block = topic.family === 'expression' && Object.prototype.hasOwnProperty.call(BLOCK_DEFS, topic.type) ? BLOCK_DEFS[topic.type] : undefined;
  const help = helpTopicText(topic, isZh);
  const calculation = helpCalculation(topic);
  const closeDialog = () => {
    dialog.current?.close();
    onClose();
  };

  useEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);
  useEffect(() => { if (article.current) article.current.scrollTop = 0; }, [currentKey]);
  useEffect(() => {
    const selected = dialog.current?.querySelector('[aria-current="page"]');
    selected?.scrollIntoView({ block: 'nearest' });
  }, [currentKey, family]);

  return createPortal(<dialog ref={dialog} className="component-help" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); closeDialog(); }} onKeyDown={event => event.stopPropagation()}>
    <header className="component-help-header">
      <h2 id={titleId}>{tr('组件帮助', 'Component Help')}</h2>
      <button type="button" onClick={closeDialog}>{tr('关闭', 'Close')}</button>
    </header>
    <div className="component-help-layout">
      <nav className="component-help-index" aria-label={tr('帮助目录', 'Help Topics')}>
        <div className="component-help-filters">
          <input type="search" value={query} autoFocus aria-label={tr('搜索组件', 'Search Components')}
            placeholder={tr('搜索组件…', 'Search components…')} onChange={event => setQuery(event.target.value)} />
          <select aria-label={tr('组件类别', 'Component Category')} value={family}
            onChange={event => { setFamily(event.target.value as HelpFamily); setQuery(''); }}>
            {Object.entries(families).map(([key, [zh, en]]) => <option key={key} value={key}>{tr(zh, en)}</option>)}
          </select>
        </div>
        <div className="component-help-topics">
          {items.map(item => {
            const key = helpTopicKey(item);
            return <button key={key} type="button" aria-current={key === currentKey ? 'page' : undefined}
              onClick={() => { setTopic(item); setFamily(item.family); }}>
              {helpTopicTitle(item, isZh)}
              <small>{item.variant || item.type}</small>
            </button>;
          })}
          {items.length === 0 && <p>{tr('没有匹配的组件', 'No matching components')}</p>}
        </div>
      </nav>
      <article className="component-help-article" ref={article} tabIndex={0} aria-label={helpTopicTitle(topic, isZh)}>
        <div className="component-help-category">{tr(...families[topic.family])}</div>
        <h2>{helpTopicTitle(topic, isZh)}</h2>
        <code className="component-help-type">{topic.variant || topic.type}</code>
        <section>
          <h3>{tr('详细介绍', 'Overview')}</h3>
          <p>{help?.overview ?? tr('此导入组件没有内置说明。可在所选组件的属性面板或模型 XML 中查看其定义。',
            'This imported component has no built-in article. See the selected component’s properties or its definition in the model XML.')}</p>
        </section>
        {calculation && <section className="component-help-calculation">
          <h3>{tr('计算方式与参数作用', 'Calculation and Parameter Behavior')}</h3>
          {calculation.formula && <pre><code>{calculation.formula}</code></pre>}
          {(isZh ? calculation.zh : calculation.en) && <p>{isZh ? calculation.zh : calculation.en}</p>}
          <p className="component-help-source">{tr('源码', 'Source')} <code>{calculation.source}</code></p>
        </section>}
        {calculation && <WorkedCalculation details={calculation.details} isZh={isZh} />}
        {help?.example && <section className="component-help-example">
          <h3>{tr('使用示例', 'Example')}</h3>
          <p>{help.example}</p>
          {help.settings && <pre><code>{help.settings}</code></pre>}
        </section>}
        {definition && <AircraftReference def={definition} variant={topic.variant} isZh={isZh} />}
        {block && block.kind !== 'table' && <section>
          <h3>{tr('画布端口', 'Canvas Ports')}</h3>
          <p>{tr('输入', 'Inputs')} <b>{block.inputCount === 'variable' ? tr('可变', 'Variable') : block.inputCount}</b>
            {' · '}{tr('输出', 'Outputs')} <b>{block.outputCount}</b></p>
        </section>}
      </article>
    </div>
  </dialog>, document.body);
}
