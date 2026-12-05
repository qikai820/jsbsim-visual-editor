import type { ExprNode } from '../types';
import { operatorPortHeight } from './diagramPortGeometry';
import { getChildren } from './expressionConverter';
import { collectPropertyNodes } from './signalGraph';

type DiagramSource = { row: number; port?: number; box?: DiagramBox };

interface DiagramBox {
  id: string;
  expr: ExprNode;
  row: number;
  column: number;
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
  const visit = (expr: ExprNode, id: string, parent?: ExprNode): DiagramSource => {
    if (expr.kind === 'property' || expr.kind === 'function_ref') return input(refs.get(expr)?.shift());
    const tableRefs = expr.kind === 'table' ? refs.get(expr) || [] : [];
    // The complete signal graph routes direct table factors through separate
    // table nodes. Inline tables receive their axis inputs inside the function.
    if (!inlineTables && tableRefs.length && expression.kind === 'product' && parent === expression) return input(tableRefs[0]);
    const children = expr.kind === 'table' ? tableRefs.map(input)
      : (getChildren(expr) || []).filter(child => child?.kind).map((child, i) => visit(child, `${id}.${i}`, expr));
    const row = children.length ? (children[0].row + children[children.length - 1].row) / 2 : rowCount++;
    const column = children.length ? Math.max(...children.map(child => (child.box?.column ?? -1) + 1)) : 0;
    const box = { id, expr, children, row, column,
      constantIndex: expr.kind === 'value' ? constantCount++ : undefined };
    boxes.push(box);
    return { row, box };
  };
  const root = visit(expression, '0');
  const columns = 1 + (root.box?.column ?? 0);
  return {
    kind: expression.kind, boxes, root, rowCount, columns, portIds,
    width: 144 + (columns - 1) * 80,
    height: Math.max(64, rowCount * 28 + 12, operatorPortHeight(portIds.length)),
  };
}

export type InlineFunctionDiagram = ReturnType<typeof buildInlineFunctionDiagram>;
