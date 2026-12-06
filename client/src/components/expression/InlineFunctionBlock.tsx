import { uiText, useLanguage } from '../../i18n';
import { createContext, useContext, useId } from 'react';
import type { NodeProps } from '@xyflow/react';
import type { ExprNode, ExprValue } from '../../types';
import { moduleIsDisabled } from '../../utils/disabledXml';
import { portCenterFraction } from '../../utils/diagramPortGeometry';
import { expressionBlockName, getChildren } from '../../utils/expressionConverter';
import type { InlineFunctionDiagram } from '../../utils/inlineFunctionDiagram';
import FloatInput from '../FloatInput';
import OperatorBlock from './OperatorBlock';
import OperatorSymbol from './OperatorSymbol';

export const InlineFunctionEditContext = createContext<{
  changeConstant: (id: string, index: number, value: number) => void;
  selectBlock: (id: string, path: readonly number[]) => void;
} | null>(null);

export function functionConstants(expr: ExprNode | undefined): ExprValue[] {
  if (!expr) return [];
  if (expr.kind === 'value') return [expr];
  return (getChildren(expr) || []).flatMap(functionConstants);
}

type DiagramSource = InlineFunctionDiagram['root'];

function roundedStep(fromX: number, fromY: number, toX: number, toY: number, turnX: number) {
  if (Math.abs(fromY - toY) < 0.001) return ` H ${toX}`;
  const radius = Math.min(4, Math.abs(toY - fromY) / 2, turnX - fromX, toX - turnX);
  const dy = Math.sign(toY - fromY) * radius;
  return ` H ${turnX - radius} Q ${turnX} ${fromY} ${turnX} ${fromY + dy}`
    + ` V ${toY - dy} Q ${turnX} ${toY} ${turnX + radius} ${toY} H ${toX}`;
}

function renderDiagram(diagram: InlineFunctionDiagram, width: number, height: number, numPorts: number,
  arrowId: string, isZh: boolean, onConstantChange: (index: number, value: number) => void,
  selectBlock?: (path: readonly number[]) => void, selectedPathKey?: string) {
  const positions = new Map(diagram.boxes.map(box => {
    const { x, y } = diagram.positions.get(box)!;
    return [box, { x: x + width / 2 - diagram.center.x, y: y + height / 2 - diagram.center.y, w: box.w, h: box.h }];
  }));
  const sourcePoint = (source: DiagramSource) => {
    if (source.box) {
      const { x, y, w, h } = positions.get(source.box)!;
      return { x: x + w, y: y + h / 2 };
    }
    if (source.port !== undefined) return { x: 0, y: height * portCenterFraction(source.port, numPorts) };
  };
  const wire = (key: string, source: DiagramSource, x: number, y: number, inputIndex?: number, inputCount = 0) => {
    const start = sourcePoint(source);
    if (!start) return null;
    const laneY = source.port === undefined || diagram.boxes.length <= 1 ? start.y
      : Math.max(6, Math.min(height - 6, source.row * diagram.rowStep + height / 2 - diagram.center.y));
    const lead = laneY === start.y ? 0 : Math.min(12, x / 3);
    const entry = lead ? roundedStep(0, start.y, lead, laneY, lead / 2) : '';
    const fromX = start.x + lead;
    const turnOrder = inputIndex === undefined ? 0 : laneY < y ? inputIndex + 1 : inputCount - inputIndex;
    const turnX = x - Math.min((x - fromX) / 2, 5 + 14 * turnOrder / (inputCount + 1));
    return <path key={key} className="inline-function-wire"
      d={`M ${start.x} ${start.y}${entry}${roundedStep(fromX, laneY, x, y, turnX)}`}
      markerEnd={inputIndex !== undefined ? `url(#${arrowId})` : undefined} />;
  };

  return <>
    <svg className="inline-function-wiring" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <defs><marker id={arrowId} viewBox="0 0 6 6" refX="6" refY="3" markerWidth="4" markerHeight="4" orient="auto">
        <path d="M 0 0 L 6 3 L 0 6 L 1.5 3 Z" fill="currentColor" />
      </marker></defs>
      {diagram.boxes.flatMap(box => {
        const { x, y, h } = positions.get(box)!;
        return box.children.map((child, index) => wire(`${box.id}/${index}`, child,
          x, y + h * (index + 1) / (box.children.length + 1), index, box.children.length));
      })}
      {wire('output', diagram.root, width, height / 2)}
    </svg>
    {diagram.boxes.map(box => {
      const { x, y, w, h } = positions.get(box)!;
      const position = { left: x, top: y, width: w, height: h };
      const { expr, constantIndex } = box;
      if (expr.kind === 'value' && constantIndex !== undefined) return <div key={box.id}
        className="inline-function-constant nodrag nopan" style={position} data-help-expression={expr.kind}>
        <FloatInput aria-label={uiText("常数 {0}", "Constant {0}", constantIndex + 1)} value={expr.value} readOnly={!selectBlock}
          onDoubleClick={event => event.stopPropagation()}
          onValueChange={value => onConstantChange(constantIndex, value)} />
      </div>;
      const title = expressionBlockName(expr.kind, isZh);
      const table = expr.kind === 'table' ? expr : undefined;
      const className = ['inline-function-operator', table && 'inline-function-table',
        box === diagram.root.box && 'inline-function-result'].filter(Boolean).join(' ');
      const contents = <>
        <OperatorSymbol kind={expr.kind} table={table} />
        {table && <span>{title}</span>}
      </>;
      return selectBlock ? <button key={box.id} type="button" className={`${className} nodrag nopan`}
        style={position} data-help-expression={expr.kind} title={uiText("编辑{0}", "Edit {0}", title)} aria-label={uiText("编辑{0}", "Edit {0}", title)}
        aria-pressed={selectedPathKey === box.path.join('.')}
        onClick={event => { event.stopPropagation(); selectBlock(box.path); }}
        onDoubleClick={event => event.stopPropagation()}
        onKeyDown={event => { if (event.key === 'Delete' || event.key === 'Backspace') event.stopPropagation(); }}>
        {contents}
      </button> : <div key={box.id} className={className} style={position} data-help-expression={expr.kind} title={title}>{contents}</div>;
    })}
  </>;
}

export default function InlineFunctionBlock({ node, diagram, title, caption }: {
  node: NodeProps; diagram: InlineFunctionDiagram; title?: string; caption?: string;
}) {
  const { isZh } = useLanguage();
  const editing = useContext(InlineFunctionEditContext);
  const arrowId = `function-wire${useId()}`;
  const editor = moduleIsDisabled(node.data) ? null : editing;
  const selectedPath = node.data.inlineSelectedPath as readonly number[] | undefined;
  return <OperatorBlock node={node} kind={diagram.kind} title={title} caption={caption}
    inputs={diagram.portIds.map(id => ({ id }))}
    diagram={{
      width: diagram.width,
      height: diagram.height,
      render: (width, height) => renderDiagram(diagram, width - 2, height - 2, diagram.portIds.length, arrowId, isZh,
        (index, value) => editor?.changeConstant(node.id, index, value),
        editor ? path => editor.selectBlock(node.id, path) : undefined, selectedPath?.join('.')),
    }} />;
}
