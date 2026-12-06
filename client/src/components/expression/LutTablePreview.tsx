import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ExprNode, ExprTable } from '../../types';
import { useLanguage } from '../../i18n';
import TableChart from './TableChart';
import FloatInput from '../FloatInput';
import SignalPathInput from '../SignalPathInput';
import { axisBreakpoints, axisCount, axisLabel, axisName, axisVariable, convertTableDimension, expressionTables,
  formatTableNumber, pasteTableValues, resizeTableAxis, setAxisBreakpoint, setTableValue, tableRange, tableSlice, tableValue,
  validateTable, valueColor, type TableAxis, type TablePoint } from '../../utils/tableData';
import './tableWorkspace.css';

interface LutTablePreviewProps {
  title: string;
  expression?: ExprNode;
  onChange?: (expression: ExprNode) => void;
  onClose: () => void;
  fixedVariables?: boolean;
  validate?: typeof validateTable;
}
const fmt = (value: number | undefined) => value === undefined || !Number.isFinite(value) ? '—' : formatTableNumber(value);

function TableWorkspace({ table, onChange, fixedVariables, validate }: {
  table: ExprTable; onChange?: (table: ExprTable) => void;
  fixedVariables: boolean; validate: typeof validateTable;
}) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const name = (axis: TableAxis) => axisName(axis, isZh);
  const label = (axis: TableAxis) => axisLabel(table, axis, isZh);
  const [fixedAxis, setFixedAxis] = useState<TableAxis>(2);
  const [selected, setSelected] = useState<TablePoint>([0, 0, 0]);
  const [mode, setMode] = useState<'surface' | 'heatmap'>('surface');
  const [pasteMessage, setPasteMessage] = useState('');
  const grid = useRef<HTMLDivElement>(null);
  const dimensions = axisCount(table);
  const point = selected.map((index, axis) => Math.max(0, Math.min(index,
    (axis < dimensions ? axisBreakpoints(table, axis as TableAxis).length : 1) - 1))) as TablePoint;
  const slice = point[fixedAxis];
  const view = useMemo(() => tableSlice(table, fixedAxis, slice), [table, fixedAxis, slice]);
  const [min, max] = useMemo(() => tableRange(table), [table]);
  const activeAxes = ([0, 1, 2] as TableAxis[]).slice(0, dimensions);
  const selectPoint = (next: TablePoint, scroll = false) => {
    setSelected(next);
    if (scroll) requestAnimationFrame(() => grid.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  };
  const changeSlice = (index: number) => {
    const next = [...point] as TablePoint; next[fixedAxis] = Math.max(0, Math.min(axisBreakpoints(table, fixedAxis).length - 1, index));
    setSelected(next);
  };
  const resizeAxis = (axis: TableAxis, remove = false) => {
    if (!onChange) return;
    const next = resizeTableAxis(table, axis, remove ? point[axis] : undefined);
    const nextPoint = [...point] as TablePoint;
    nextPoint[axis] = remove ? Math.min(point[axis], axisBreakpoints(next, axis).length - 1) : axisBreakpoints(next, axis).length - 1;
    setSelected(nextPoint); onChange(next); setPasteMessage('');
  };
  const errors = validate(table, isZh);
  return <>
    <div className="lut-workspace-summary">
      <div className="lut-workspace-dimension"><span>{table.tableType}</span><div><b>{dimensions === 1 ? tr('一维曲线', '1D Curve')
        : dimensions === 2 ? tr('二维插值曲面', '2D Lookup Surface') : tr('切片曲面', 'Slice Surface')}</b>
        <small>{activeAxes.map(axis => `${axisBreakpoints(table, axis).length} ${name(axis)}`).join(' × ')}<i> / </i>
          {table.data.reduce((sum, row) => sum + row.length, 0)} {tr('个数值', 'values')}</small></div></div>
      <div className="lut-workspace-range"><span>{tr('输出范围', 'Output Range')}</span><b>{fmt(min)} <i>—</i> {fmt(max)}</b></div>
    </div>
    {!fixedVariables && <details className="lut-axis-config">
      <summary>{tr('变量与维度', 'Variables and Dimensions')} <span>{activeAxes.map(axis => `${name(axis)}: ${label(axis)}`).join(' · ')}</span></summary>
      <div className="lut-axis-fields"><label>{tr('表格维度', 'Table Dimensions')}<select aria-label={tr('表格维度', 'Table Dimensions')} disabled={!onChange} value={table.tableType}
        onChange={event => {
          onChange?.(convertTableDimension(table, event.target.value as ExprTable['tableType'], point));
          setSelected([point[0], 0, 0]); setFixedAxis(2);
        }}><option value="1D">{tr('1D · 一个自变量', '1D · One Variable')}</option><option value="2D">{tr('2D · 两个自变量', '2D · Two Variables')}</option><option value="3D">{tr('3D · 三个自变量', '3D · Three Variables')}</option></select></label>
        {activeAxes.map(axis => <label key={axis}>{tr(`${name(axis)}自变量`, `${name(axis)} Variable`)}
          <SignalPathInput value={axisVariable(table, axis)} readOnly={!onChange}
            placeholder={tr(`输入${name(axis)}自变量路径`, `Enter the ${name(axis).toLowerCase()} variable path`)}
            onChange={value => onChange?.({ ...table, [`var${axis + 1}`]: value })} />
        </label>)}
      </div>
      {onChange && <p>{tr('升维会复制已有数值。降维保留当前选中层，降为 1D 时保留当前列。点击“重置修改”可恢复。',
        'Adding a dimension copies existing values. Reducing dimensions keeps the selected slice or column. Reset Changes restores the original table.')}</p>}
    </details>}
    {dimensions === 3 && <div className="lut-workspace-slice">
      <label>{tr('固定轴', 'Fixed Axis')}<select aria-label={tr('固定切片轴', 'Fixed Slice Axis')} value={fixedAxis} onChange={e => setFixedAxis(Number(e.target.value) as TableAxis)}>
        {activeAxes.map(axis => <option key={axis} value={axis}>{name(axis)} · {label(axis)}</option>)}
      </select></label>
      <div className="lut-slice-navigation"><button type="button" aria-label={tr('上一个切片', 'Previous Slice')} disabled={slice <= 0} onClick={() => changeSlice(slice - 1)}>‹</button>
        <select aria-label={tr('当前切片', 'Current Slice')} value={slice} onChange={e => changeSlice(Number(e.target.value))}>
          {axisBreakpoints(table, fixedAxis).map((value, index) => <option key={index} value={index}>{label(fixedAxis)} = {fmt(value)}</option>)}
        </select>
        <button type="button" aria-label={tr('下一个切片', 'Next Slice')} disabled={slice >= axisBreakpoints(table, fixedAxis).length - 1} onClick={() => changeSlice(slice + 1)}>›</button>
      </div>
      <input type="range" aria-label={tr('切片位置', 'Slice Position')} min={0} max={Math.max(0, axisBreakpoints(table, fixedAxis).length - 1)} value={slice}
        onChange={e => changeSlice(Number(e.target.value))} />
      <span className="lut-slice-count">{slice + 1} / {axisBreakpoints(table, fixedAxis).length}</span>
      {onChange && <label className="lut-slice-value">{tr('断点', 'Breakpoint')}<FloatInput formatValue={formatTableNumber} key={`${fixedAxis}-${slice}`} aria-label={tr('当前切片断点', 'Current Slice Breakpoint')} value={axisBreakpoints(table, fixedAxis)[slice]}
        onValueChange={value => onChange(setAxisBreakpoint(table, fixedAxis, slice, value))} /></label>}
    </div>}
    <div className="lut-workspace-content">
      <section className="lut-workspace-visual">
        <div className="lut-workspace-panel-heading"><div><b>{dimensions === 1 ? tr('插值曲线', 'Lookup Curve') : tr('曲面与数值分布', 'Surface and Value Distribution')}</b>
          {dimensions === 3 && <span>{label(fixedAxis)} = {fmt(axisBreakpoints(table, fixedAxis)[slice])}</span>}</div>
          {dimensions > 1 && <div className="lut-view-tabs" role="group" aria-label={tr('图形显示方式', 'Chart Display Mode')}>
            <button type="button" aria-pressed={mode === 'surface'} onClick={() => setMode('surface')}>{tr('3D 曲面', '3D Surface')}</button>
            <button type="button" aria-pressed={mode === 'heatmap'} onClick={() => setMode('heatmap')}>{tr('热力图', 'Heatmap')}</button>
          </div>}
        </div>
        <TableChart expr={table} width={660} height={390} fixedAxis={fixedAxis} slice={slice} selected={point} mode={mode} onSelect={next => selectPoint(next, true)} />
        <p className="lut-chart-explanation">{dimensions === 1
          ? tr('横轴是自变量，纵轴是输出。点击曲线上的点可定位单元格。', 'The horizontal axis is the input and the vertical axis is the output. Click a point to locate its cell.')
          : tr('底面两轴是自变量，曲面高度和颜色表示输出值。', 'The base axes are the inputs. Surface height and color show the output.')}</p>
      </section>
      <section className="lut-workspace-grid-panel">
        <div className="lut-workspace-panel-heading"><div><b>{tr('断点与输出值', 'Breakpoints and Outputs')}</b>
          <span>{onChange ? tr('编辑单元格 · 支持从 Excel 粘贴数值区域', 'Edit cells or paste a range from Excel')
            : tr('点击单元格可在图中定位', 'Click a cell to locate it in the chart')}</span></div><span className="lut-grid-size">{view.rows.length} × {view.columns.length}</span></div>
        <div className="lut-workspace-grid-scroll" ref={grid}>
          <table className="lut-edit-grid"><thead><tr><th className="lut-grid-corner"><b>{name(0)} ↓ {label(view.rowAxis ?? 0)}</b>
            <span>{view.columnAxis === undefined ? tr('输出 f(x)', 'Output f(x)') : `${name(1)} → ${label(view.columnAxis)}`}</span></th>
            {view.columnAxis === undefined ? <th>{tr('输出值', 'Output')}</th> : view.columns.map((bp, col) => <th key={col}>
              {onChange ? <FloatInput formatValue={formatTableNumber} aria-label={tr(`列断点 ${col + 1}`, `Column Breakpoint ${col + 1}`)} value={bp} onValueChange={value => onChange(setAxisBreakpoint(table, view.columnAxis!, col, value))} /> : fmt(bp)}
            </th>)}
          </tr></thead><tbody>{view.rows.map((bp, row) => <tr key={row}><th>
            {onChange ? <FloatInput formatValue={formatTableNumber} aria-label={tr(`行断点 ${row + 1}`, `Row Breakpoint ${row + 1}`)} value={bp} onValueChange={value => onChange(setAxisBreakpoint(table, view.rowAxis, row, value))} /> : fmt(bp)}
          </th>{view.columns.map((_, col) => {
            const cellPoint = view.pointAt(row, col), value = tableValue(table, cellPoint), isSelected = point.every((v, i) => v === cellPoint[i]);
            return <td key={col} data-selected={isSelected} style={{ backgroundColor: value === undefined ? '#f1f5f9' : valueColor(value, min, max, .13) }}
              onClick={() => selectPoint(cellPoint)} title={activeAxes.map(axis => `${label(axis)} = ${fmt(axisBreakpoints(table, axis)[cellPoint[axis]])}`).join('\n')}>
              {onChange ? <FloatInput formatValue={formatTableNumber} key={cellPoint.join('-')} data-lut-cell={`${row}-${col}`} aria-label={tr(`输出 行 ${row + 1} 列 ${col + 1}`, `Output Row ${row + 1} Column ${col + 1}`)} value={value}
                onFocus={() => selectPoint(cellPoint)} onValueChange={next => onChange(setTableValue(table, cellPoint, next))}
                onPaste={event => {
                  const text = event.clipboardData.getData('text/plain');
                  if (!/[\t\n;,]/.test(text)) return;
                  event.preventDefault();
                  try {
                    onChange(pasteTableValues(table, fixedAxis, slice, row, col, text, isZh));
                    setPasteMessage(tr('数值区域已粘贴到当前切片。', 'Pasted values into the selected slice.'));
                  }
                  catch (error) { setPasteMessage((error as Error).message); }
                }} /> : <button type="button" onClick={() => selectPoint(cellPoint)}>{fmt(value)}</button>}
            </td>;
          })}</tr>)}</tbody></table>
        </div>
        {onChange && <div className="lut-grid-actions">{activeAxes.map(axis => <div key={axis}><span>{tr(`${name(axis)}断点`, `${name(axis)} Breakpoints`)}</span>
          <button type="button" aria-label={tr(`添加${name(axis)}断点`, `Add ${name(axis)} Breakpoint`)} onClick={() => resizeAxis(axis)}>＋</button>
          <button type="button" aria-label={tr(`删除选中${name(axis)}断点`, `Delete Selected ${name(axis)} Breakpoint`)} disabled={axisBreakpoints(table, axis).length <= 1} onClick={() => resizeAxis(axis, true)}>−</button>
        </div>)}</div>}
        {onChange && <p className="lut-grid-help">{tr('表头断点在各层共享。新增断点沿用边界值，删除作用于当前选中的断点。',
          'Headers are shared across slices. New breakpoints reuse boundary values. Delete removes the selected breakpoint.')}</p>}
        {pasteMessage && <p className="lut-paste-message" role="status">{pasteMessage}</p>}
      </section>
    </div>
    <div className="lut-selected-point"><span>{tr('当前坐标', 'Selected Coordinates')}</span>{activeAxes.map(axis => <span key={axis} title={axisVariable(table, axis)}>{label(axis)}<b>{fmt(axisBreakpoints(table, axis)[point[axis]])}</b></span>)}
      <span className="lut-selected-output">{tr('输出', 'Output')}<b>{fmt(tableValue(table, point))}</b></span></div>
    {onChange && errors.length > 0 && <div className="lut-validation" role="alert">{errors.join(tr('。', '. '))}</div>}
  </>;
}

export default function LutTablePreview({ title, expression, onChange, onClose,
  fixedVariables = false, validate = validateTable }: LutTablePreviewProps) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const [initialExpression] = useState(expression);
  const tables = useMemo(() => initialExpression ? expressionTables(initialExpression) : [], [initialExpression]);
  const [tableIndex, setTableIndex] = useState(0);
  const [drafts, setDrafts] = useState<Record<number, ExprTable>>({});
  const [message, setMessage] = useState('');
  const [resetVersion, setResetVersion] = useState(0);
  const dialog = useRef<HTMLElement>(null);
  const titleId = useId();
  const selectedTable = drafts[tableIndex] || tables[tableIndex]?.table;
  const dirty = Object.entries(drafts).some(([index, table]) => JSON.stringify(table) !== JSON.stringify(tables[Number(index)].table));
  const errors = Object.values(drafts).flatMap(table => validate(table, isZh));
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  if (!selectedTable) return null;
  const apply = () => {
    if (!onChange || !initialExpression) return;
    if (dialog.current?.querySelector('[aria-invalid="true"]')) {
      setMessage(tr('请修正无效数值，或按 Esc 恢复原值。', 'Correct invalid values or press Esc to restore them.'));
      return;
    }
    if (errors.length) return;
    let next = initialExpression;
    for (const [index, table] of Object.entries(drafts)) next = expressionTables(next)[Number(index)].replace(table);
    onChange(next); onClose();
  };
  return createPortal(<div className="lut-preview-overlay lut-workspace-overlay" onPointerDown={event => event.stopPropagation()}>
    <section ref={dialog} className="lut-preview-dialog lut-workspace-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          if (dirty) setMessage(tr('修改尚未应用。可应用到模型或取消修改。', 'Apply changes to the model or cancel to discard them.'));
          else onClose();
        }
        if (event.key === 'Tab') {
          const elements = [...(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [tabindex="0"]') || [])].filter(el => el.getClientRects().length);
          const first = elements[0], last = elements[elements.length - 1];
          if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) { event.preventDefault(); first?.focus(); }
        }
      }}>
      <header className="lut-workspace-header"><div><span className="lut-header-icon">▦</span><div>
        <b id={titleId}>{onChange ? tr('插值表编辑器', 'Lookup Table Editor') : tr('插值表预览', 'Lookup Table Preview')}</b><span title={title}>{title}</span></div></div>
        <button type="button" aria-label={tr('关闭插值表', 'Close Lookup Table')} onClick={onClose}>×</button></header>
      {tables.length > 1 && <div className="lut-table-switcher"><span>{tr('函数中的插值表', 'Lookup Tables in This Function')}</span>{tables.map((entry, index) => <button type="button" key={index} aria-pressed={tableIndex === index}
        onClick={() => { setTableIndex(index); setMessage(''); }}>{index + 1}. {entry.table.tableType} · {axisLabel(entry.table, 0, isZh)}</button>)}</div>}
      <div className="lut-workspace-body"><TableWorkspace key={`${tableIndex}-${resetVersion}`} table={selectedTable}
        fixedVariables={fixedVariables} validate={validate}
        onChange={onChange ? table => { setDrafts(current => ({ ...current, [tableIndex]: table })); setMessage(''); } : undefined} /></div>
      <footer className="lut-workspace-footer"><span role="status">{message || (dirty
        ? tr('有未应用的修改 · 图表已实时更新', 'Unapplied changes · Chart updated')
        : onChange ? tr('编辑后应用到模型，再从主界面保存。', 'Apply edits to the model, then save from the main editor.')
          : tr('只读预览', 'Read-Only Preview'))}</span>
        {onChange && <button type="button" onClick={() => { setDrafts({}); setResetVersion(current => current + 1); setMessage(''); }}>{tr('重置修改', 'Reset Changes')}</button>}
        <button type="button" onClick={onClose}>{onChange ? tr('取消', 'Cancel') : tr('关闭', 'Close')}</button>
        {onChange && <button type="button" className="lut-apply-button" disabled={!dirty || errors.length > 0} onClick={apply}>{tr('应用到模型', 'Apply to Model')}</button>}
      </footer>
    </section>
  </div>, document.body);
}
