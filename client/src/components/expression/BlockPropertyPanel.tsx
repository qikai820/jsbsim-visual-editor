import { useState } from 'react';
import { useLanguage } from '../../i18n';
import FloatInput from '../FloatInput';
import LutTablePreview from './LutTablePreview';
import { axisCount, formatTableNumber, tableRange } from '../../utils/tableData';
import type { ExprNode } from '../../types';
import { BLOCK_DEFS, changeExpressionOperation, compatibleExpressionOperations, expressionBlockName } from '../../utils/expressionConverter';
import TableChart from './TableChart';
import SignalPathInput from '../SignalPathInput';
import PropertyPanelHeader from '../PropertyPanelHeader';

export interface BlockPropertyPanelProps {
  expr: ExprNode;
  onChange: (expr: ExprNode) => void;
  onDelete?: () => void;
  isRoot: boolean;
  editOperation?: boolean;
}

export function BlockPropertyPanel({ expr, onChange, onDelete, isRoot, editOperation }: BlockPropertyPanelProps) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const def = BLOCK_DEFS[expr.kind];
  const operations = editOperation ? compatibleExpressionOperations(expr) : [];

  return (
    <div className="expr-block-props property-inspector">
      <PropertyPanelHeader title={expressionBlockName(expr.kind, isZh)} icon={def?.icon}
        color={def?.color} onRemove={isRoot ? undefined : onDelete} />
      {operations.length > 1 && <div className="field-row inspector-inline-field">
        <label>{tr('运算符', 'Operator')}</label>
        <select aria-label={tr('运算符', 'Operator')} value={expr.kind}
          onChange={event => onChange(changeExpressionOperation(expr, event.target.value))}>
          {operations.map(operation => <option key={operation.kind} value={operation.kind}>{expressionBlockName(operation.kind, isZh)}</option>)}
        </select>
      </div>}

      {/* Value block */}
      {expr.kind === 'value' && (
        <div className="field-row inspector-inline-field">
          <label>{tr('数值', 'Value')}</label>
          <FloatInput
            aria-label={tr('数值', 'Value')}
            value={expr.value}
            onValueChange={value => onChange({ ...expr, value })}
          />
        </div>
      )}

      {/* Property block */}
      {expr.kind === 'property' && (
        <div className="field-row">
          <label>{tr('属性名', 'Property Name')}</label>
          <SignalPathInput
            inputLabel={tr('属性名', 'Property Name')}
            value={expr.name}
            onChange={name => onChange({ ...expr, name })}
            placeholder="aero/alpha-rad"
          />
        </div>
      )}

      {/* Function reference */}
      {expr.kind === 'function_ref' && (
        <div className="field-row">
          <label>{tr('函数名', 'Function Name')}</label>
          <SignalPathInput
            inputLabel={tr('函数名', 'Function Name')}
            value={expr.name}
            onChange={name => onChange({ ...expr, name })}
            placeholder="aero/function/kCDge"
          />
        </div>
      )}

      {/* Table block */}
      {expr.kind === 'table' && (
        <>
          <TableEditor expr={expr} onChange={onChange} />
          <div className="expr-table-chart">
            <label>{tr('数据图表', 'Data Chart')}</label>
            <TableChart expr={expr} width={230} height={expr.tableType === '3D' ? 280 : 180} />
          </div>
        </>
      )}

      {/* Variable arity: add/remove children */}
      {(expr.kind === 'product' || expr.kind === 'sum') && (
        <div className="expr-bp-actions">
          <button
            className="expr-bp-add-child"
            onClick={() => {
              const children = [...(expr as any).children, { kind: 'value', value: 0 } as ExprNode];
              onChange({ ...expr, children } as any);
            }}
          >
            {tr('+ 添加输入', '+ Add Input')}
          </button>
          {(expr as any).children.length > 1 && (
            <button
              className="expr-bp-remove-child"
              onClick={() => {
                const children = (expr as any).children.slice(0, -1);
                onChange({ ...expr, children } as any);
              }}
            >
              {tr('− 移除末输入', '− Remove Last Input')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ── Table Editor (inline) ───────────────────────────────────────────────────

interface TableEditorProps {
  expr: ExprNode & { kind: 'table' };
  onChange: (expr: ExprNode) => void;
}

export function TableEditor({ expr, onChange }: TableEditorProps) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const [open, setOpen] = useState(false);
  const [min, max] = tableRange(expr);
  return <div className="expr-table-editor">
    <div className="lut-compact-summary"><strong>{expr.tableType} · {axisCount(expr)} {tr('个自变量', 'axes')}</strong>
      {expr.breakpoints1.length} {tr('行', 'rows')}{expr.tableType !== '1D' && ` × ${expr.breakpoints2.length} ${tr('列', 'columns')}`}{expr.tableType === '3D' && ` × ${expr.breakpoints3.length} ${tr('层', 'layers')}`}<br />
      {tr('输出', 'Output')} {formatTableNumber(min)} – {formatTableNumber(max)}
    </div>
    <button type="button" className="lut-open-editor" onClick={() => setOpen(true)}>{tr('3D 预览与编辑数据', '3D Preview and Edit Data')}</button>
    {open && <LutTablePreview title={tr('插值表', 'Lookup Table')} expression={expr} onChange={onChange} onClose={() => setOpen(false)} />}
  </div>;
}
