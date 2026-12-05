import { createContext, useContext, useId } from 'react';
import type { NodeProps } from '@xyflow/react';
import type { ExprNode, ExprValue } from '../../types';
import { moduleIsDisabled } from '../../utils/disabledXml';
import { portCenterFraction } from '../../utils/diagramPortGeometry';
import { BLOCK_DEFS, getChildren } from '../../utils/expressionConverter';
import type { InlineFunctionDiagram } from '../../utils/inlineFunctionDiagram';
import FloatInput from '../FloatInput';
import OperatorBlock from './OperatorBlock';
import OperatorSymbol from './OperatorSymbol';

export const FunctionConstantChangeContext = createContext<
  ((id: string, index: number, value: number) => void) | null
>(null);

export function functionConstants(expr: ExprNode | undefined): ExprValue[] {
  if (!expr) return [];
  if (expr.kind === 'value') return [expr];
  return (getChildren(expr) || []).flatMap(functionConstants);
}

type DiagramSource = InlineFunctionDiagram['root'];

function renderDiagram(diagram: InlineFunctionDiagram, width: number, height: number, numPorts: number,
  arrowId: string, onConstantChange: (index: number, value: number) => void, editable: boolean) {
  const rowY = (row: number) => height * (row + 0.5) / diagram.rowCount;
  const positions = new Map(diagram.boxes.map(box => {
    const isRoot = box === diagram.root.box;
    const isConstant = box.expr.kind === 'value';
    const w = isConstant ? 78 : 54;
    const h = isConstant ? 23 : Math.max(40, (box.children.length + 1) * 8);
    const columnStep = (width - 92) / Math.max(1, diagram.columns - 1);
    const x = isRoot && !isConstant ? width - 76 : 16 + box.column * columnStep;
    const y = (isRoot ? height / 2 : rowY(box.row)) - h / 2;
    return [box, { x, y, w, h }];
  }));
  const sourcePoint = (source: DiagramSource) => {
    if (source.box) {
      const { x, y, w, h } = positions.get(source.box)!;
      return { x: x + w, y: y + h / 2 };
    }
    if (source.port !== undefined) return { x: 0, y: height * portCenterFraction(source.port, numPorts) };
  };
  const wire = (key: string, source: DiagramSource, x: number, y: number, arrow: boolean) => {
    const start = sourcePoint(source);
    if (!start) return null;
    const bend = start.x + (x - start.x) * 0.62;
    return <path key={key} className="inline-function-wire"
      d={`M ${start.x} ${start.y} C ${bend} ${start.y}, ${bend} ${y}, ${x} ${y}`}
      markerEnd={arrow ? `url(#${arrowId})` : undefined} />;
  };

  return <>
    <svg className="inline-function-wiring" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <defs><marker id={arrowId} viewBox="0 0 6 6" refX="6" refY="3" markerWidth="5" markerHeight="5" orient="auto">
        <path d="M 0 0 L 6 3 L 0 6 L 1.5 3 Z" fill="currentColor" />
      </marker></defs>
      {diagram.boxes.flatMap(box => {
        const { x, y, h } = positions.get(box)!;
        return box.children.map((child, index) => wire(`${box.id}/${index}`, child,
          x, y + h * (index + 1) / (box.children.length + 1), true));
      })}
      {wire('output', diagram.root, width, height / 2, false)}
    </svg>
    {diagram.boxes.map(box => {
      const { x, y, w, h } = positions.get(box)!;
      const position = { left: x, top: y, width: w, height: h };
      const { expr, constantIndex } = box;
      if (expr.kind === 'value' && constantIndex !== undefined) return <div key={box.id}
        className="inline-function-constant nodrag nopan" style={position}>
        <FloatInput aria-label={`常数 ${constantIndex + 1}`} value={expr.value} readOnly={!editable}
          onDoubleClick={event => event.stopPropagation()}
          onValueChange={value => onConstantChange(constantIndex, value)} />
      </div>;
      const title = BLOCK_DEFS[expr.kind]?.label || expr.kind;
      return <div key={box.id} className={`inline-function-operator${expr.kind === 'table' ? ' inline-function-table' : ''}`}
        style={position} title={title}>
        <OperatorSymbol kind={expr.kind} table={expr.kind === 'table' ? expr : undefined} />
        <span>{title.replace(/ [×+−÷^]$/, '')}</span>
      </div>;
    })}
  </>;
}

export default function InlineFunctionBlock({ node, diagram, title, caption }: {
  node: NodeProps; diagram: InlineFunctionDiagram; title?: string; caption?: string;
}) {
  const editConstant = useContext(FunctionConstantChangeContext);
  const arrowId = `function-wire${useId()}`;
  const editable = !!editConstant && !moduleIsDisabled(node.data);
  return <OperatorBlock node={node} kind={diagram.kind} title={title} caption={caption}
    inputs={diagram.portIds.map(id => ({ id }))}
    diagram={{
      width: diagram.width,
      height: diagram.height,
      render: (width, height) => renderDiagram(diagram, width - 2, height - 2, diagram.portIds.length, arrowId,
        (index, value) => editConstant?.(node.id, index, value), editable),
    }} />;
}
