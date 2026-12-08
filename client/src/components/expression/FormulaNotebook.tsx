import { uiText } from '../../i18n';
import { useMemo, useState } from 'react';
import type { Node } from '@xyflow/react';
import type { ExprNode } from '../../types';
import { formulaRelations, signalFormulaSheets } from '../../utils/formulaNotebook';
import MathLiveEditor from './MathLiveEditor';
import SignalPathInput from '../SignalPathInput';
import './formulaNotebook.css';

export default function FormulaNotebook({ nodes, onUpdate, onCreate }: {
  nodes: Node[];
  onUpdate: (id: string, expression: ExprNode) => void;
  onCreate?: (name: string, expression: ExprNode) => void;
}) {
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [createError, setCreateError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const sheets = useMemo(() => signalFormulaSheets(nodes), [nodes]);
  const relations = useMemo(() => formulaRelations(sheets), [sheets]);
  const sheetsByName = useMemo(() => new Map(sheets.map(sheet => [sheet.name, sheet])), [sheets]);
  const selected = sheets.find(sheet => sheet.id === selectedId) || sheets[0];
  const incoming = selected ? relations.filter(relation => relation.target.id === selected.id) : [];
  const outgoing = selected ? relations.filter(relation => relation.source.id === selected.id) : [];
  const normalized = query.trim().toLowerCase();
  const visible = sheets.filter(sheet => !normalized ||
    sheet.name.toLowerCase().includes(normalized) ||
    sheet.inputs.some(input => input.path.toLowerCase().includes(normalized) ||
      input.symbol.toLowerCase() === normalized));
  const jumpToSheet = (id: string) => {
    setQuery('');
    setSelectedId(id);
    requestAnimationFrame(() => document.getElementById(`formula-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const showRelations = (id: string) => {
    setQuery('');
    setSelectedId(id);
    requestAnimationFrame(() => document.getElementById('formula-relationship')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  return <section className="formula-notebook" aria-label={uiText("多行公式视图", "Multiline Formula View")}>
    <aside className="formula-index">
      <div className="formula-index-heading">{uiText("公式目录 ", "Formula Directory ")}<span>{sheets.length}</span></div>
      {onCreate && <button type="button" className="formula-create" onClick={() => { setCreating(true); setEditing(null); }}>{uiText("＋ 新建公式", "+ New Formula")}</button>}
      <div className="formula-index-count" aria-live="polite">{uiText("显示 ", "Show ")}{visible.length} / {sheets.length}{uiText(" 条公式", " Bar Formula")}</div>
      <nav aria-label={uiText("公式索引", "Formula Index")}>
        {visible.map(sheet => <a key={sheet.id} href={`#formula-${sheet.id}`} title={sheet.name} onClick={() => setSelectedId(sheet.id)}>
          <span>{String(sheet.sequence).padStart(2, '0')}</span>{sheet.output}
        </a>)}
      </nav>
    </aside>
    <div className="formula-paper-scroll">
      <div className="formula-paper-heading">
        <div className="formula-eyebrow">SYSTEM EQUATIONS · MATHLIVE</div>
        <h2>{uiText("系统公式手稿", "System formula manuscript")}</h2>
        <p>{uiText("按 XML 运算顺序逐步展开。u 表示输入信号，t 表示中间结果；选择公式可编辑并回写 XML。", "Gradually in XML order. u indicates input signals, t indicates intermediate results; selects formulae to edit and write back XML.")}</p>
        <div className="formula-search">
          <label htmlFor="formula-search">{uiText("搜索已有公式中的变量名", "Search for variable names in existing formulas")}</label>
          <input id="formula-search" type="search" value={query} onChange={event => setQuery(event.target.value)}
            placeholder={uiText("如 position/h-sl-meters 或 camera-pitch-rad", "E. g. position/h-sl-meters or camera-pitch-rad")} />
          <span aria-live="polite">{uiText("找到 ", "Found it. ")}{visible.length}{uiText(" 条公式", " Bar Formula")}</span>
        </div>
      </div>
      {selected && <div className="formula-relationship" id="formula-relationship" aria-label={uiText("所有公式的信号关联", "Signal association for all formulae")}>
        <div className="formula-relationship-heading">
          <label htmlFor="formula-relationship-select">{uiText("信号关联", "Signal Association")}</label>
          <select id="formula-relationship-select" value={selected.id} onChange={event => setSelectedId(event.target.value)}>
            {sheets.map(sheet => <option key={sheet.id} value={sheet.id}>
              {String(sheet.sequence).padStart(2, '0')} {sheet.output}{sheet.kind === 'integrator' ? uiText(" · 积分器", " • Scorers") : ''}
            </option>)}
          </select>
          <span>{sheets.length}{uiText(" 个节点 · ", " Node... ")}{relations.length}{uiText(" 条内部关联", " Internal linkages")}</span>
        </div>
        <div className="formula-relationship-track">
          <div className="formula-relationship-group">
            <div className="formula-relationship-label">{uiText("输入来源 · ", "Source of input. ")}{incoming.length}</div>
            {incoming.length ? incoming.map(({ source }) => <button type="button" className={`formula-relationship-step${source.kind === 'integrator' ? ' integrator' : ''}`}
              key={source.id} onClick={() => setSelectedId(source.id)} aria-label={uiText("查看 {0} 的关联", "View {0} association", source.name)}>
              <span>{source.kind === 'integrator' ? uiText("积分器", "Scorer") : uiText("{0} · 系统函数", "{0}. System Functions", String(source.sequence).padStart(2, '0'))}</span>
              <strong>{source.output}</strong><code>{source.name}</code>
            </button>) : <div className="formula-relationship-empty">{uiText("无内部公式来源", "No internal formula source")}</div>}
          </div>
          <span className="formula-relationship-arrow" aria-hidden="true">→</span>
          <div className={`formula-relationship-current${selected.kind === 'integrator' ? ' integrator' : ''}`}>
            <span>{selected.kind === 'integrator' ? uiText("积分器", "Scorer") : uiText("{0} · 当前公式", "{0} Current formula", String(selected.sequence).padStart(2, '0'))}</span>
            <strong>{selected.output}</strong><code>{selected.name}</code>
            <button type="button" onClick={() => jumpToSheet(selected.id)}>{uiText("定位卡片", "Position card")}</button>
          </div>
          <span className="formula-relationship-arrow" aria-hidden="true">→</span>
          <div className="formula-relationship-group">
            <div className="formula-relationship-label">{uiText("输出去向 · ", "Output Goes... ")}{outgoing.length}</div>
            {outgoing.length ? outgoing.map(({ target }) => <button type="button" className={`formula-relationship-step${target.kind === 'integrator' ? ' integrator' : ''}`}
              key={target.id} onClick={() => setSelectedId(target.id)} aria-label={uiText("查看 {0} 的关联", "View {0} association", target.name)}>
              <span>{target.kind === 'integrator' ? uiText("积分器", "Scorer") : uiText("{0} · 系统函数", "{0}. System Functions", String(target.sequence).padStart(2, '0'))}</span>
              <strong>{target.output}</strong><code>{target.name}</code>
            </button>) : <div className="formula-relationship-empty">{uiText("无内部公式去向", "No internal formula to go")}</div>}
          </div>
        </div>
      </div>}
      {creating && onCreate && <section className="formula-edit-card">
        <h3>{uiText("新建公式", "New Formula")}</h3>
        <label>{uiText("输出信号名", "Output signal name")}</label>
        <SignalPathInput value={newName} onChange={setNewName} placeholder={uiText("如 fcs/new-output", "For example fcs/new-output")} />
        {createError && <p role="alert" className="mathlive-error">{createError}</p>}
        <MathLiveEditor expression={{ kind: 'value', value: 0 }} onCancel={() => setCreating(false)}
          onApply={expression => {
            const name = newName.trim();
            if (!name) { setCreateError(uiText("请填写输出信号名", "Please fill out the output signal name.")); return; }
            if (sheets.some(sheet => sheet.name === name)) { setCreateError(uiText("该输出信号已存在", "The output signal already exists.")); return; }
            onCreate(name, expression);
            setCreating(false); setNewName(''); setCreateError('');
          }} />
      </section>}
      {visible.length ? <div className="formula-sheets">
        {visible.map(sheet => {
          const destinations = relations.filter(relation => relation.source.id === sheet.id).map(relation => relation.target);
          return <article className="formula-sheet" id={`formula-${sheet.id}`} key={sheet.id}>
          <header>
            <span className="formula-sheet-number">{String(sheet.sequence).padStart(2, '0')}</span>
            <div><div className="formula-channel">{sheet.channel}</div><h3>{sheet.output}</h3>
              <div className="formula-path" title={sheet.name}>{sheet.name}</div></div>
            <button type="button" className="formula-show-relations" onClick={() => showRelations(sheet.id)}>{uiText("查看关联", "View Association")}</button>
          </header>
          {(['function', 'fcs_function'].includes(String(nodes.find(node => node.id === sheet.id)?.data?.itemType))) &&
            <button type="button" className="formula-edit-toggle" onClick={() => setEditing(editing === sheet.id ? null : sheet.id)}>
              {editing === sheet.id ? uiText("收起编辑器", "Collapse Editor") : uiText("✎ MathLive 编辑", "MathLive Edit")}
            </button>}
          {editing === sheet.id && (() => {
            const expression = nodes.find(node => node.id === sheet.id)?.data?.expression as ExprNode | undefined;
            return expression ? <MathLiveEditor key={sheet.id} expression={expression}
              onApply={next => { onUpdate(sheet.id, next); setEditing(null); }} onCancel={() => setEditing(null)} /> : null;
          })()}
          <div className="formula-equations" aria-label={uiText("{0} 的计算步骤", "{0} calculation steps", sheet.output)}>
            {sheet.lines.map((line, index) => <div className={`formula-line${line.result ? ' result' : ''}`} key={index}>
              <span className="formula-line-left">{line.left}</span><span className="formula-equals">=</span>
              <span className="formula-line-right">{line.right}</span>
            </div>)}
          </div>
          {!!sheet.inputs.length && <div className="formula-inputs">
            {sheet.inputs.map(input => {
              const source = sheetsByName.get(input.path);
              const matched = normalized && (input.path.toLowerCase().includes(normalized) || input.symbol.toLowerCase() === normalized);
              return <div key={input.path} title={input.path}
                className={[matched && 'formula-input-match', source && 'formula-input-linked'].filter(Boolean).join(' ') || undefined}>
                <strong>{input.symbol}</strong><span>=</span>
                {source ? <button type="button" className="formula-input-link" onClick={() => jumpToSheet(source.id)}
                  aria-label={uiText("跳转到信号来源 {0}", "Jump to signal source {0}.", source.name)}><code>{input.path}</code></button> : <code>{input.path}</code>}
              </div>;
            })}
          </div>}
          {!!destinations.length && <div className="formula-relationship-output">
            <span>{uiText("输出到", "Output to")}</span>
            {destinations.map(target => <button type="button" key={target.id} onClick={() => jumpToSheet(target.id)}>
              {target.kind === 'integrator' ? uiText("积分器", "Scorer") : String(target.sequence).padStart(2, '0')} {target.output}
            </button>)}
          </div>}
        </article>})}
      </div> : <div className="formula-empty">{uiText("没有找到匹配的公式", "No matching formula found")}</div>}
    </div>
  </section>;
}
