import { displayNumber } from '../utils/displayNumber';
import FloatInput from './FloatInput';
import { useState, useCallback, useMemo, Component, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useFlowStore } from '../store/flowStore';
import { useLanguage } from '../i18n';
import type { ExprNode, AeroCoefficient } from '../types';
import { migrateOldCoefficient } from '../utils/expressionConverter';
import { exprToSegments } from '../utils/exprToFormula';
import ExpressionEditor from './expression/ExpressionEditor';
import { aeroAxisInfo, aeroAxisKey } from '../utils/aeroCanvas';
import TableChart from './expression/TableChart';
import SignalPathInput from './SignalPathInput';

// Error boundary
class AeroErrorBoundary extends Component<{ children: ReactNode; isZh: boolean }, { hasError: boolean; error: string }> {
  constructor(props: { children: ReactNode; isZh: boolean }) {
    super(props);
    this.state = { hasError: false, error: '' };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error: error.message };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: 16, color: '#ef4444', fontSize: 12 }}>
          <p>{this.props.isZh ? '渲染错误' : 'Rendering error'} · {this.state.error}</p>
          <button onClick={() => this.setState({ hasError: false, error: '' })}
            style={{ marginTop: 8, padding: '4px 12px', fontSize: 11, cursor: 'pointer',
              background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 4, color: '#ef4444' }}>
            {this.props.isZh ? '重试' : 'Retry'}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// ── Axis definitions with colors and icons ────────────────────────────────

const AXIS_DEFS: Record<string, { icon: string; color: string }> = {
  LIFT:  { icon: '⬆️', color: '#3b82f6' },
  DRAG:  { icon: '⬅️', color: '#ef4444' },
  SIDE:  { icon: '↔️', color: '#f59e0b' },
  ROLL:  { icon: '🔄', color: '#8b5cf6' },
  PITCH: { icon: '🔃', color: '#10b981' },
  YAW:   { icon: '↩️', color: '#ec4899' },
};

const AXIS_ORDER = Object.keys(AXIS_DEFS);
const axisDefinition = (axis: string, isZh: boolean) => {
  const info = aeroAxisInfo(axis, isZh);
  return { ...info, icon: info.symbol, ...(AXIS_ORDER.includes(axis) ? AXIS_DEFS[axis] : undefined) };
};

function parseCoefficients(json: string): AeroCoefficient[] {
  try {
    const arr = JSON.parse(json);
    if (!Array.isArray(arr)) return [];
    return arr.map((item: any) => {
      if (item.expression) return item as AeroCoefficient;
      return {
        name: item.name || '',
        description: item.description || '',
        axis: aeroAxisKey(item.axis),
        expression: migrateOldCoefficient(item),
      };
    });
  } catch { return []; }
}

function emptyCoeff(axis = 'LIFT'): AeroCoefficient {
  return { name: '', description: '', axis, expression: { kind: 'value', value: 0 } };
}

function getExprSummary(expr: ExprNode | undefined | null): string {
  if (!expr || !expr.kind) return '?';
  try {
    switch (expr.kind) {
      case 'value': return `= ${displayNumber(expr.value)}`;
      case 'property': return `= ${expr.name.split('/').pop()}`;
      case 'function_ref': return `→ ${expr.name.split('/').pop()}`;
      case 'table': return `📊 ${expr.tableType}(${expr.var1.split('/').pop()})`;
      case 'product': return `×(${expr.children?.length || 0})`;
      case 'sum': return `+(${expr.children?.length || 0})`;
      case 'difference': return 'a−b';
      case 'quotient': return 'a÷b';
      case 'pow': return 'a^b';
      case 'sin': case 'cos': case 'tan':
      case 'asin': case 'acos': case 'atan':
      case 'sqrt': case 'abs': case 'exp':
        return `${expr.kind}()`;
      case 'ifthen': return 'if…';
      case 'switch': return `sw(${expr.cases?.length || 0})`;
      default: return '?';
    }
  } catch { return '?'; }
}

// ── Main Component ────────────────────────────────────────────────────────

export default function AeroEditor() {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const { nodeId, rawCoeffs, updateNodeParams } = useFlowStore(useShallow(state => {
    const node = state.nodes.find(candidate => candidate.id === state.selectedNodeId);
    return { nodeId: node?.id, rawCoeffs: node?.data.params.coefficients || '[]',
      updateNodeParams: state.updateNodeParams };
  }));
  const coeffs = useMemo(() => parseCoefficients(rawCoeffs), [rawCoeffs]);
  const [editIdx, setEditIdx] = useState<number | null>(null);
  const [showExprEditor, setShowExprEditor] = useState(false);
  const [previewIdx, setPreviewIdx] = useState<number | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());

  const save = useCallback((updated: AeroCoefficient[]) => {
    if (nodeId) {
      try {
        updateNodeParams(nodeId, { coefficients: JSON.stringify(updated) });
      } catch (e) {
        console.warn('[AeroEditor] save error:', e);
      }
    }
  }, [nodeId, updateNodeParams]);

  const addCoeff = (axis?: string) => {
    const c = emptyCoeff(axis);
    c.name = `aero/coefficient/C_${axis?.toLowerCase() || 'new'}`;
    const updated = [...coeffs, c];
    save(updated);
    setEditIdx(updated.length - 1);
    // Expand the group if collapsed
    if (axis) {
      setCollapsedGroups(prev => { const n = new Set(prev); n.delete(axis); return n; });
    }
  };

  const removeCoeff = (idx: number) => {
    const updated = coeffs.filter((_, i) => i !== idx);
    save(updated);
    if (editIdx === idx) setEditIdx(null);
    else if (editIdx !== null && editIdx > idx) setEditIdx(editIdx - 1);
    if (previewIdx === idx) setPreviewIdx(null);
  };

  const updateCoeff = (idx: number, patch: Partial<AeroCoefficient>) => {
    const updated = coeffs.map((c, i) => i === idx ? { ...c, ...patch } : c);
    save(updated);
  };

  const updateExpression = (idx: number, expr: ExprNode) => {
    if (!expr || !expr.kind) return;
    const updated = coeffs.map((c, i) => i === idx ? { ...c, expression: expr } : c);
    save(updated);
  };

  const toggleGroup = (axis: string) => {
    setCollapsedGroups(prev => {
      const n = new Set(prev);
      if (n.has(axis)) n.delete(axis); else n.add(axis);
      return n;
    });
  };

  // Group coefficients by axis
  const grouped = useMemo(() => {
    const groups: Record<string, { coeff: AeroCoefficient; origIdx: number }[]> = Object.create(null);
    for (const axis of AXIS_ORDER) groups[axis] = [];
    coeffs.forEach((c, i) => {
      const axis = aeroAxisKey(c.axis);
      if (!groups[axis]) groups[axis] = [];
      groups[axis].push({ coeff: c, origIdx: i });
    });
    return groups;
  }, [coeffs]);

  const current = editIdx !== null ? coeffs[editIdx] : null;
  const currentAxis = current ? axisDefinition(aeroAxisKey(current.axis), isZh) : undefined;
  const groupAxes = Object.keys(grouped);

  // Show expression editor
  if (showExprEditor && editIdx !== null && current) {
    return (
      <ExpressionEditor
        expression={current.expression}
        monitorOwner={current.name}
        onChange={(expr) => updateExpression(editIdx, expr)}
        onBack={() => setShowExprEditor(false)}
      />
    );
  }

  return (
    <AeroErrorBoundary isZh={isZh}>
    <div className="aero-editor">
      <h4 className="ae-header">{tr(`${coeffs.length} 个系数`, `${coeffs.length} ${coeffs.length === 1 ? 'coefficient' : 'coefficients'}`)}</h4>

      {/* Grouped coefficient list */}
      <div className="ae-groups">
        {groupAxes.map(axis => {
          const items = grouped[axis] || [];
          const def = axisDefinition(axis, isZh);
          const addLabel = tr(`向${def.label}分组添加系数`, `Add coefficient to ${def.label}`);
          const isCollapsed = collapsedGroups.has(axis);
          if (items.length === 0 && !isCollapsed) {
            // Show empty group header with add button
            return (
              <div key={axis} className="ae-group">
                <div className="ae-group-header" style={{ borderLeftColor: def.color }}>
                  <span className="ae-group-icon">{def.icon}</span>
                  <span className="ae-group-label">{def.label}</span>
                  <span className="ae-group-count">0</span>
                  <button className="ae-group-add" onClick={() => addCoeff(axis)} title={addLabel}>+</button>
                </div>
              </div>
            );
          }
          if (items.length === 0) return null;
          return (
            <div key={axis} className="ae-group">
              <div className="ae-group-header" style={{ borderLeftColor: def.color }}
                onClick={() => toggleGroup(axis)}>
                <span className="ae-group-icon">{def.icon}</span>
                <span className="ae-group-label">{def.label}</span>
                <span className="ae-group-count">{items.length}</span>
                <span className="ae-group-toggle">{isCollapsed ? '▶' : '▼'}</span>
                <button className="ae-group-add" onClick={e => { e.stopPropagation(); addCoeff(axis); }} title={addLabel}>+</button>
              </div>
              {!isCollapsed && (
                <div className="ae-group-items">
                  {items.map(({ coeff: c, origIdx: i }) => (
                    <div key={i}>
                      <div className={`ae-item ${editIdx === i ? 'active' : ''}`}
                        style={{ borderLeftColor: def.color }}
                        onClick={() => setEditIdx(i)}
                        onDoubleClick={() => { setEditIdx(i); setShowExprEditor(true); }}
                      >
                        <div className="ae-item-info">
                          <span className="ae-item-name">{c.name.split('/').pop() || tr('（未命名）', '(Unnamed)')}</span>
                          <span className="ae-item-type">{getExprSummary(c.expression)}</span>
                        </div>
                        <div className="ae-item-actions">
                          <button
                            className={`ae-preview-btn ${previewIdx === i ? 'active' : ''}`}
                            onClick={e => { e.stopPropagation(); setPreviewIdx(previewIdx === i ? null : i); }}
                            title={tr('预览公式', 'Preview Formula')}
                          >
                            {previewIdx === i ? '▲' : '▼'}
                          </button>
                          <button className="ae-item-del" aria-label={tr('删除系数', 'Delete Coefficient')}
                            onClick={e => { e.stopPropagation(); removeCoeff(i); }}>✕</button>
                        </div>
                      </div>
                      {previewIdx === i && (
                        <div className="ae-formula-preview" style={{ borderLeftColor: def.color }}>
                          <FormulaDisplay expr={c.expression} />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {coeffs.length === 0 && (
          <div className="ae-empty">
            {tr('点击分组旁的 + 添加系数。', 'Use + beside a group to add a coefficient.')}
          </div>
        )}
      </div>

      {/* Editor panel */}
      {current && editIdx !== null && (
        <div className="ae-editor-panel">
          {/* Group indicator */}
          <div className="ae-panel-group-tag" style={{ background: currentAxis?.color }}>
            {currentAxis?.icon} {currentAxis?.label}
          </div>

          <div className="ae-field">
            <label>{tr('名称', 'Name')}</label>
            <SignalPathInput value={current.name} inputLabel={tr('系数名称', 'Coefficient Name')}
              onChange={name => updateCoeff(editIdx, { name })} placeholder="aero/coefficient/CLalpha" />
          </div>
          <div className="ae-field">
            <label>{tr('描述', 'Description')}</label>
            <input aria-label={tr('描述', 'Description')} value={current.description}
              onChange={e => updateCoeff(editIdx, { description: e.target.value })}
              placeholder={tr('例如：迎角产生的升力', 'e.g. lift due to angle of attack')} />
          </div>
          <div className="ae-field">
            <label>{tr('力或力矩轴', 'Force or Moment Axis')}</label>
            <select aria-label={tr('力或力矩轴', 'Force or Moment Axis')}
              value={aeroAxisKey(current.axis)} onChange={e => updateCoeff(editIdx, { axis: e.target.value })}>
              {groupAxes.map(a => {
                return <option key={a} value={a}>{axisDefinition(a, isZh).label}</option>;
              })}
            </select>
          </div>

          {/* Expression formula preview */}
          <div className="ae-expr-summary">
            <div className="ae-expr-label">{tr('公式预览', 'Formula Preview')}</div>
            <div className="ae-expr-formula">
              <FormulaDisplay expr={current?.expression} />
            </div>
          </div>

          {/* Open expression editor button */}
          <button className="ae-open-expr-btn" onClick={() => setShowExprEditor(true)}>
            {tr('打开表达式编辑器', 'Open Expression Editor')}
          </button>

          {/* Quick edit for simple expressions */}
          {current.expression?.kind === 'value' && (
            <div className="ae-quick-edit">
              <label>{tr('常数值', 'Constant Value')}</label>
              <FloatInput
                aria-label={tr('常数值', 'Constant Value')}
                value={current.expression.value}
                onValueChange={value => updateExpression(editIdx, { kind: 'value', value })}
              />
            </div>
          )}

          {/* Chart preview for table expressions */}
          {current.expression?.kind === 'table' && (
            <div className="ae-chart-preview">
              <label>{tr('数据预览', 'Data Preview')}</label>
              <TableChart expr={current.expression} width={270} height={current.expression.tableType === '3D' ? 260 : 170} />
            </div>
          )}

          {/* Chart for product containing a table */}
          {current.expression?.kind === 'product' && (() => {
            try {
              const tableChild = (current.expression as any).children?.find((c: ExprNode) => c?.kind === 'table');
              if (!tableChild) return null;
              return (
                <div className="ae-chart-preview">
                  <label>{tr('数据预览', 'Data Preview')}</label>
                  <TableChart expr={tableChild} width={270} height={tableChild.tableType === '3D' ? 260 : 170} />
                </div>
              );
            } catch { return null; }
          })()}
        </div>
      )}
    </div>
    </AeroErrorBoundary>
  );
}

// ── Formula Display Component ──────────────────────────────────────────────

function FormulaDisplay({ expr }: { expr: ExprNode | undefined }) {
  const { isZh } = useLanguage();
  if (!expr || !expr.kind) return <span className="formula-empty">{isZh ? '未定义' : 'Undefined'}</span>;
  try {
    const segments = exprToSegments(expr);
    if (segments.length === 0) return <span className="formula-empty">{isZh ? '空表达式' : 'Empty Expression'}</span>;
    return (
      <span className="formula-root">
        {segments.map((seg, i) => (
          <span key={i} className={`formula-seg formula-${seg.type}`}>{seg.text}</span>
        ))}
      </span>
    );
  } catch {
    return <span className="formula-empty">{isZh ? '渲染错误' : 'Rendering Error'}</span>;
  }
}
