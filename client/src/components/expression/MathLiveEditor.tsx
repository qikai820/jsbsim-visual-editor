import { uiText } from '../../i18n';
import { createElement, useEffect, useRef, useState } from 'react';
import 'mathlive';
import type { MathfieldElement } from 'mathlive';
import type { ExprNode } from '../../types';
import { expressionToMathLive, mathLiveSymbols, parseMathLive } from '../../utils/mathLiveFormula';
import { expressionToFormulaText, parseFormulaText } from '../../utils/expressionText';
import SignalPathInput from '../SignalPathInput';
import { activateMathLiveKeyboard, registerMathLiveKeyboard, toggleMathLiveKeyboard } from './mathLiveKeyboardPopup';
import './mathLiveEditor.css';

type Field = MathfieldElement;

const OPERATORS = [
  { label: '+', get title() { return uiText("加", "Add"); }, latex: '+', text: ' + ' },
  { label: '−', get title() { return uiText("减", "Less"); }, latex: '-', text: ' − ' },
  { label: '×', get title() { return uiText("乘", "Multiply"); }, latex: '\\cdot ', text: ' × ' },
  { get label() { return uiText("分式", "Split"); }, get title() { return uiText("分式", "Split"); }, latex: '\\frac{#@}{#?}', text: '() ÷ ()', cursorBack: 6 },
  { label: 'min', get title() { return uiText("最小值", "Min"); }, latex: '\\min\\left(#?,#?\\right)', text: 'min(, )', cursorBack: 3 },
  { label: 'max', get title() { return uiText("最大值", "Maximum value"); }, latex: '\\max\\left(#?,#?\\right)', text: 'max(, )', cursorBack: 3 },
  { label: 'sin', get title() { return uiText("正弦", "Sine"); }, latex: '\\sin\\left(#?\\right)', text: 'sin()', cursorBack: 1 },
] as const;

const AVIATION_SYMBOLS = [
  { label: 'x', get title() { return uiText("纵向位置", "Vertical position"); } }, { label: 'y', get title() { return uiText("横向位置", "Horizontal position"); } }, { label: 'z', get title() { return uiText("垂向位置", "Positioning"); } },
  { label: 'u', get title() { return uiText("机体系前向速度", "Forward speed of the system"); } }, { label: 'v', get title() { return uiText("机体系侧向速度", "Side speed of the system."); } }, { label: 'w', get title() { return uiText("机体系垂向速度", "The speed of the system's protraction."); } },
  { label: 'p', get title() { return uiText("滚转角速度", "Roll corner speed"); } }, { label: 'q', get title() { return uiText("俯仰角速度", "Alternation speed"); } }, { label: 'r', get title() { return uiText("偏航角速度", "Deviation angle speed"); } },
  { label: 'V', get title() { return uiText("速度", "Speed"); } },
  { label: 'φ', get title() { return uiText("滚转角", "Roll corner"); }, latex: '\\phi' }, { label: 'θ', get title() { return uiText("俯仰角", "♪ Over the angles ♪"); }, latex: '\\theta' },
  { label: 'ψ', get title() { return uiText("航向角", "The directional angle."); }, latex: '\\psi' }, { label: 'α', get title() { return uiText("迎角", "Brace yourself."); }, latex: '\\alpha' },
  { label: 'β', get title() { return uiText("侧滑角", "Side Skid"); }, latex: '\\beta' }, { label: 'γ', get title() { return uiText("航迹倾角", "The course is leaning."); }, latex: '\\gamma' },
  { label: 'δ', get title() { return uiText("操纵面偏角", "Manipulate an angle"); }, latex: '\\delta' }, { label: 'ρ', get title() { return uiText("空气密度", "Air density"); }, latex: '\\rho' },
] as const;

const aviationSymbolTitle = Object.fromEntries(AVIATION_SYMBOLS.map(symbol => [symbol.label, symbol.title]));

export default function MathLiveEditor({ expression, onApply, onCancel }: {
  expression: ExprNode;
  onApply: (expression: ExprNode) => void;
  onCancel?: () => void;
}) {
  const initial = useRef<ExprNode>(expression);
  const [prepared] = useState(() => {
    try { return { visual: expressionToMathLive(expression), unsupported: '' }; }
    catch (cause) { return { visual: null, unsupported: cause instanceof Error ? cause.message : String(cause) }; }
  }); // The parent remounts when selecting another expression.
  const [signals, setSignals] = useState(() => prepared.visual?.signals || []);
  const [latex, setLatex] = useState(() => prepared.visual?.latex || '');
  const [symbolBindings, setSymbolBindings] = useState<Record<string, string>>({});
  const [formulaText, setFormulaText] = useState(() => expressionToFormulaText(expression));
  const [error, setError] = useState('');
  const field = useRef<Field | null>(null);
  const textArea = useRef<HTMLTextAreaElement | null>(null);
  const usedSymbols = prepared.unsupported ? [] : mathLiveSymbols(latex);

  useEffect(() => {
    if (field.current) field.current.value = latex;
  }, []); // Initial value only; MathLive owns later keystrokes.

  useEffect(() => {
    if (prepared.unsupported) return;
    const unregister = registerMathLiveKeyboard();
    const currentField = field.current;
    return () => unregister(currentField);
  }, [prepared.unsupported]);

  const addSignal = () => {
    const next = [...signals, ''];
    setSignals(next);
    field.current?.insert(`u_{${next.length}}`);
    setLatex(field.current?.value || latex);
  };
  const insertSymbol = (symbol: typeof AVIATION_SYMBOLS[number]) => {
    const mathField = field.current;
    if (!mathField) return;
    mathField.insert('latex' in symbol ? symbol.latex : symbol.label, { focus: true });
    setLatex(mathField.value);
    setError('');
  };
  const insertOperator = (operator: typeof OPERATORS[number]) => {
    if (prepared.unsupported) {
      const input = textArea.current;
      const start = input?.selectionStart ?? formulaText.length;
      const end = input?.selectionEnd ?? start;
      setFormulaText(formulaText.slice(0, start) + operator.text + formulaText.slice(end));
      setError('');
      requestAnimationFrame(() => {
        input?.focus();
        const cursor = start + operator.text.length - ('cursorBack' in operator ? operator.cursorBack : 0);
        input?.setSelectionRange(cursor, cursor);
      });
      return;
    }
    const mathField = field.current;
    if (!mathField) return;
    mathField.insert(operator.latex, { selectionMode: 'placeholder', focus: true });
    setLatex(mathField.value);
    setError('');
  };
  const apply = () => {
    try {
      if (prepared.unsupported) { onApply(parseFormulaText(formulaText)); setError(''); return; }
      if (signals.some(path => !path.trim())) throw new Error(uiText("请为每个 u 输入信号路径", "Enter a signal path for each u"));
      const unbound = usedSymbols.find(name => !symbolBindings[name]?.trim());
      if (unbound) throw new Error(uiText("请为 {0} 选择信号路径", "Select the signal path for {0}", unbound));
      const result = latex === prepared.visual?.latex &&
        signals.every((path, index) => path === prepared.visual?.signals[index])
        ? initial.current : parseMathLive(latex, signals, symbolBindings);
      onApply(result);
      setError('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };

  return <div className="mathlive-editor">
    <div className="mathlive-operator-toolbar" role="toolbar" aria-label={uiText("公式运算符", "Formula Operator")}>
      {OPERATORS.map(operator => <button key={operator.label} type="button"
        title={uiText("插入{0}", "Insert {0}", operator.title)} aria-label={uiText("插入{0}", "Insert {0}", operator.title)}
        onPointerDown={event => event.preventDefault()}
        onClick={() => insertOperator(operator)}>{operator.label}</button>)}
      {!prepared.unsupported && <button type="button" className="mathlive-keyboard-trigger"
        aria-label={uiText("打开公式键盘", "Open Formula Keyboard")} title={uiText("打开完整公式键盘", "Open full formula keyboard")}
        onPointerDown={event => event.preventDefault()}
        onClick={() => toggleMathLiveKeyboard(field.current)}>{uiText("⌨ 键盘", "Keyboard")}</button>}
    </div>
    {!prepared.unsupported && <div className="mathlive-symbol-toolbar" role="toolbar" aria-label={uiText("航空常用字母", "Letters commonly used in aviation")}>
      <span>{uiText("航空字母", "Air Letters")}</span>
      {AVIATION_SYMBOLS.map(symbol => <button key={symbol.label} type="button"
        title={`${symbol.label} · ${symbol.title}`} aria-label={uiText("插入{0} {1}", "Insert {0} {1}", symbol.title, symbol.label)}
        onPointerDown={event => event.preventDefault()}
        onClick={() => insertSymbol(symbol)}>{symbol.label}</button>)}
    </div>}
    {prepared.unsupported ? <>
      <p className="mathlive-hint">{uiText("此运算使用公式文本编辑，保存时同样校验并回写 XML。", "This operation is edited using formula text, which is equally verified and rewritten when saved.")}</p>
      <textarea ref={textArea} aria-label={uiText("公式文本", "Formula text")} spellCheck={false} value={formulaText}
        onChange={event => { setFormulaText(event.target.value); setError(''); }} />
    </> : <>
      {createElement('math-field', {
        ref: field, 'aria-label': uiText("MathLive 公式输入", "MathLive Formula Input"),
        onFocus: () => activateMathLiveKeyboard(field.current),
        onInput: (event: Event) => { setLatex((event.currentTarget as Field).value); setError(''); },
      })}
      <div className="mathlive-signals">
        {usedSymbols.map(name => <div key={name} className="mathlive-symbol-binding">
          <label title={aviationSymbolTitle[name] || uiText("公式变量", "Formula Variables")}>{name}</label>
          <SignalPathInput value={symbolBindings[name] || ''}
            onChange={value => { setSymbolBindings(current => ({ ...current, [name]: value })); setError(''); }}
            placeholder={uiText("为 {0} 选择或输入信号路径", "Select or enter a signal path for {0}", name)} />
        </div>)}
        {signals.map((path, index) => <div key={index}>
          <label>u<sub>{index + 1}</sub></label>
          <SignalPathInput value={path} onChange={value => setSignals(current => current.map((item, i) => i === index ? value : item))}
            placeholder={uiText("从全局信号索引选择或输入路径", "Select or enter a path from the global signal index")} />
        </div>)}
      </div>
      <button type="button" onClick={addSignal}>{uiText("＋ 插入信号", "+ Insert Signal")}</button>
      <p className="mathlive-hint">{uiText("可输入拉丁和常用希腊字母；字母需绑定信号路径。支持加减乘除、幂、三角函数及比较。", "You can enter Latin and commonly used Greek letters; letters need to bind the signal path. Supports multiplication, triangulation, and comparison.")}</p>
    </>}
    {error && <p className="mathlive-error" role="alert">{error}</p>}
    <div className="mathlive-actions">
      {onCancel && <button type="button" onClick={onCancel}>{uiText("取消", "Cancel")}</button>}
      <button type="button" onClick={apply}>{uiText("校验并写入公式", "Verify and write formulae")}</button>
    </div>
  </div>;
}
