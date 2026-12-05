import { memo, useMemo } from 'react';
import { displayNumber } from '../../utils/displayNumber';
import type { NodeProps } from '@xyflow/react';
import OperatorBlock from './OperatorBlock';
import type { ExprTable } from '../../types';
import { buildInlineFunctionDiagram } from '../../utils/inlineFunctionDiagram';
import InlineFunctionBlock from './InlineFunctionBlock';

function SignalBlockNode(node: NodeProps) {
  const d = node.data as any;
  const functional = ['function', 'fcs_function'].includes(d.itemType) || (d.inlineTables && d.itemType === 'aero_table');
  const indices = useMemo(() => d.diagramInputIndices ?? (d.inputs || []).map((_: string, i: number) => i),
    [d.diagramInputIndices, d.inputs]);
  const diagram = useMemo(() => functional && d.expression?.kind
    ? buildInlineFunctionDiagram(d.expression, indices, d.inlineTables) : undefined, [functional, d.expression, indices, d.inlineTables]);
  if (diagram) return <InlineFunctionBlock node={node} diagram={diagram}
    title={d.inlineTables ? d.name : undefined} caption={d.inlineTables ? d.name?.split('/').pop() : undefined} />;
  let kind = functional ? d.expression?.kind || 'function' : d.itemType;
  const scalar = (v: any) => v && typeof v === 'object' ? v.value ?? v['#text'] : v;
  const bound = (v: any) => {
    const text = String(scalar(v) ?? '').trim();
    return text || undefined;
  };
  const clipMin = bound(d.cliptoMin ?? d.compProps?.clipto_min);
  const clipMax = bound(d.cliptoMax ?? d.compProps?.clipto_max);
  const range = `[${clipMin === undefined ? '−∞' : displayNumber(clipMin)}, ${clipMax === undefined ? '∞' : displayNumber(clipMax)}]`;
  // Simplify only a plain clipping actuator. Additional parameters (including
  // property-driven or unknown ones) retain the general actuator label.
  const clipOnly = kind === 'actuator' && clipMin !== undefined && clipMax !== undefined &&
    Object.keys(d.compProps || {}).every(key =>
      ['input', 'inputs', 'output', 'properties', 'clipto_min', 'clipto_max', 'description'].includes(key));
  let value: string | undefined;
  if (clipOnly) {
    kind = 'saturation';
    value = range;
  }
  if (kind === 'pure_gain' || kind === 'scheduled_gain') value = displayNumber(String(scalar(d.compProps?.gain) ?? '1'));
  if (kind === 'constant') value = displayNumber(String(scalar(d.compProps?.constant) ?? '0'));
  if (kind === 'value') value = displayNumber(d.expression.value);
  if (kind === 'property' || kind === 'function_ref') value = d.expression?.name?.split('/').pop();
  const name = d.name || d.outputSignal || d.meta?.label;
  const title = d.kind === 'tablePreview'
    ? `${name}\n${(d.inputs || []).join(', ')} → 查表结果（双击查看数据）`
    : d.itemType === 'actuator'
    ? `${name || '执行器'}\n${clipOnly ? `限幅 ${range}` : '执行器：按配置处理输入信号'}` : name;
  const inputIndices: number[] = kind === 'constant' ? [] : indices;
  const table = d.expression?.kind === 'table' ? d.expression as ExprTable : undefined;
  return <OperatorBlock node={node} kind={kind} value={value} table={table} title={title} caption={name?.split('/').pop() || d.meta?.label}
    inputs={inputIndices.map((i: number) => ({ id: `in-${i}`, title: d.inputs[i] }))}>
    {!clipOnly && (clipMin !== undefined || clipMax !== undefined) &&
      <span className="diagram-clip">{range}</span>}
  </OperatorBlock>;
}
export default memo(SignalBlockNode);
