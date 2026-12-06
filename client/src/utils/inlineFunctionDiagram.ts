import type { ExprNode } from '../types';
import { operatorPortHeight } from './diagramPortGeometry';
import { displayNumber } from './displayNumber';
import { getChildren } from './expressionConverter';
import { collectPropertyNodes } from './signalGraph';

const COLUMN_GAP = 22;
const ROW_GAP = 6;
const HORIZONTAL_PADDING = 14;
const VERTICAL_PADDING = 8;

type DiagramSource = { row: number; port?: number; box?: DiagramBox };

interface DiagramBox {
  id: string;
  path: readonly number[];
  expr: ExprNode;
  row: number;
  column: number;
  w: number;
  h: number;
  children: DiagramSource[];
  constantIndex?: number;
}

export function buildInlineFunctionDiagram(expression: ExprNode, indices: readonly number[], inlineTables = false) {
  const portIds = indices.map(index => `in-${index}`);
  const inputPositions = new Map(indices.map((key, index) => [key, index]));
  const refs = new Map<ExprNode, number[]>();
  collectPropertyNodes(expression).filter(ref => ref.name).forEach((ref, index) => {
    const owner = ref.__tableRef || ref;
    const keys = refs.get(owner) || [];
    keys.push(index);
    refs.set(owner, keys);
  });
  const boxes: DiagramBox[] = [];
  let rowCount = 0;
  let constantCount = 0;

  const input = (key: number | undefined): DiagramSource => ({
    row: rowCount++, port: key === undefined ? undefined : inputPositions.get(key),
  });
  const visit = (expr: ExprNode, path: readonly number[], parent?: ExprNode): DiagramSource => {
    if (expr.kind === 'property' || expr.kind === 'function_ref') return input(refs.get(expr)?.shift());
    const tableRefs = expr.kind === 'table' ? refs.get(expr) || [] : [];
    // The complete signal graph routes direct table factors through separate
    // table nodes. Inline tables receive their axis inputs inside the function.
    if (!inlineTables && tableRefs.length && expression.kind === 'product' && parent === expression) return input(tableRefs[0]);
    const children = expr.kind === 'table' ? tableRefs.map(input)
      : (getChildren(expr) || []).flatMap((child, i) => child?.kind ? [visit(child, [...path, i], expr)] : []);
    const row = children.length ? (children[0].row + children[children.length - 1].row) / 2 : rowCount++;
    const column = children.length ? Math.max(...children.map(child => (child.box?.column ?? -1) + 1)) : 0;
    const isConstant = expr.kind === 'value';
    const isTable = expr.kind === 'table';
    const box = { id: `0${path.map(index => `.${index}`).join('')}`, path, expr, children, row, column,
      w: isConstant ? Math.max(44, Math.min(90, 14 + displayNumber(expr.value).length * 7)) : isTable ? 56 : 38,
      h: isConstant ? 22 : Math.max(isTable ? 38 : 28, (children.length + 1) * 7),
      constantIndex: expr.kind === 'value' ? constantCount++ : undefined };
    boxes.push(box);
    return { row, box };
  };
  const root = visit(expression, []);
  const columns = Array.from({ length: (root.box?.column ?? 0) + 1 }, () => [] as DiagramBox[]);
  for (const box of boxes) columns[box.column].push(box);
  let rowStep = 24;
  for (const column of columns) {
    column.sort((a, b) => a.row - b.row);
    for (let i = 1; i < column.length; i++) {
      const a = column[i - 1], b = column[i];
      rowStep = Math.max(rowStep, ((a.h + b.h) / 2 + ROW_GAP) / (b.row - a.row));
    }
  }
  const positions = new Map<DiagramBox, { x: number; y: number }>();
  let right = 0;
  for (const [index, column] of columns.entries()) {
    if (index > 0) right += COLUMN_GAP;
    right += Math.max(0, ...column.map(box => box.w));
    for (const box of column) positions.set(box, { x: right - box.w, y: box.row * rowStep - box.h / 2 });
  }
  const operands = boxes.filter(box => box !== root.box);
  const top = operands.length ? Math.min(...operands.map(box => positions.get(box)!.y)) : 0;
  const bottom = operands.length ? Math.max(...operands.map(box => positions.get(box)!.y + box.h)) : 0;
  const centerY = (top + bottom) / 2;
  // The last column only contains the result. Center it on the operands so
  // the outgoing wire meets the card's output port in a straight line.
  if (root.box) positions.get(root.box)!.y = centerY - root.box.h / 2;
  return {
    kind: expression.kind, boxes, root, positions, portIds, rowStep,
    center: { x: right / 2, y: centerY },
    width: Math.max(68, right + 2 * HORIZONTAL_PADDING + 2),
    height: Math.max(operands.length ? bottom - top + 2 * VERTICAL_PADDING + 2 : 0,
      (root.box?.h ?? 0) + 2 * VERTICAL_PADDING + 2, operatorPortHeight(portIds.length)),
  };
}

export type InlineFunctionDiagram = ReturnType<typeof buildInlineFunctionDiagram>;
