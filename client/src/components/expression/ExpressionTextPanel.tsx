import { uiText } from '../../i18n';
import type { ExpressionMode } from './useExpressionModes';
import type { ExprNode } from '../../types';
import { expressionToFormulaText, parseFormulaText } from '../../utils/expressionText';
import MathLiveEditor from './MathLiveEditor';
import SignalPathInput from '../SignalPathInput';
import { useRef, useState } from 'react';

interface ExpressionTextPanelProps {
  mode: Exclude<ExpressionMode, 'canvas'>;
  text: string;
  onChange: (value: string) => void;
  onSyncToCanvas: () => void;
  fallbackExpression: ExprNode;
}

export default function ExpressionTextPanel({ mode, text, onChange, onSyncToCanvas, fallbackExpression }: ExpressionTextPanelProps) {
  const textArea = useRef<HTMLTextAreaElement>(null);
  const [signal, setSignal] = useState('');
  const insertSignal = () => {
    if (!signal.trim()) return;
    const input = textArea.current;
    const start = input?.selectionStart ?? text.length;
    const end = input?.selectionEnd ?? start;
    const inserted = mode === 'formula' ? `{${signal.trim()}}` : signal.trim();
    onChange(text.slice(0, start) + inserted + text.slice(end));
    requestAnimationFrame(() => {
      input?.focus(); input?.setSelectionRange(start + inserted.length, start + inserted.length);
    });
  };
  let visualExpression = fallbackExpression;
  if (mode === 'formula') {
    try { visualExpression = parseFormulaText(text); } catch { /* Text errors remain in the text editor. */ }
  }
  return <div className="expr-text-workspace">
    <div className="expr-text-sheet">
      <div className="expr-text-heading">
        <strong>{mode === 'formula' ? uiText("手写公式", "Handwritten Formula") : uiText("JSBSim 函数 XML", "JSBSim function XML")}</strong>
        <button type="button" onClick={onSyncToCanvas}>{uiText("校验并更新画布 →", "Verify and update canvas")}</button>
      </div>
      {mode === 'formula' && <div className="expr-mathlive-inline">
        <MathLiveEditor key={text} expression={visualExpression}
          onApply={expression => onChange(expressionToFormulaText(expression))} />
      </div>}
      <textarea ref={textArea} aria-label={mode === 'formula' ? uiText("手写公式", "Handwritten Formula") : uiText("XML 源码", "XML Source")} spellCheck={false}
        value={text} onChange={event => onChange(event.target.value)} />
    </div>
    <aside className="expr-text-help">
      {mode === 'formula' ? <>
        <strong>{uiText("公式写法", "Formula")}</strong>
        <p>{uiText("可用 MathLive 输入数学式，并在 u 的绑定栏中选择信号；下方文本框支持完整路径写法 ", "Enter a mathematical style using MathLive and select a signal in the u-column; the bottom text box supports complete path writing ")}<code>{'{fcs/throttle-cmd-norm}'}</code>。</p>
        <p>{uiText("支持 ", "Support ")}<code>+ − × ÷ ^</code>{uiText("、括号、比较运算，以及 ", ", brackets, comparative calculations, and ")}<code>sin(...)</code>、<code>min(...)</code>、<code>ifthen(...)</code>{uiText(" 等函数。", " Equals.")}</p>
        <p>{uiText("查表可在画布中编辑，或在 XML 源码中修改数据。", "Checksheets can be edited in canvas or modified in XML source code.")}</p>
      </> : <>
        <strong>{uiText("源码写法", "Source Writing")}</strong>
        <p>{uiText("编辑当前函数的 ", "Edits the current function ")}<code>&lt;function&gt;</code>{uiText(" 表达式。标签与 JSBSim 模型一致。", " Expression. The label is consistent with the JSBSim model.")}</p>
        <p>{uiText("切换视图或点击“应用”时校验。XML 或公式有错时不会写入模型。", "Toggle the view or verify when clicking on Apply. XML or formulae do not write to a model if they are wrong.")}</p>
      </>}
      <div className="expr-signal-insert">
        <strong>{uiText("插入信号路径", "Insert Signal Path")}</strong>
        <SignalPathInput value={signal} onChange={setSignal} placeholder={uiText("选择或输入信号", "Select or enter a signal")} />
        <button type="button" onClick={insertSignal} disabled={!signal.trim()}>{uiText("插入到光标位置", "Insert to Cursor Position")}</button>
      </div>
    </aside>
  </div>;
}
