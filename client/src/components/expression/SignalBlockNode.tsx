import { uiText, useLanguage } from '../../i18n';
import { memo, useMemo } from 'react';
import { displayNumber } from '../../utils/displayNumber';
import type { NodeProps } from '@xyflow/react';
import OperatorBlock from './OperatorBlock';
import type { ExprTable } from '../../types';
import { BLOCK_DEFS } from '../../utils/expressionConverter';
import { signalComponentName } from '../../utils/signalGraph';
import { sensorComponentKind } from '../../utils/sensorPrecision';
import { buildInlineFunctionDiagram } from '../../utils/inlineFunctionDiagram';
import InlineFunctionBlock from './InlineFunctionBlock';

const SIGNAL_OPERATORS = new Set(['summer', 'bias', 'pure_gain', 'scheduled_gain', 'integrator', 'log', 'log10']);

function SignalBlockNode(node: NodeProps) {
  const { isZh } = useLanguage();
  const d = node.data as any;
  const functional = ['function', 'fcs_function'].includes(d.itemType) || (d.inlineTables && d.itemType === 'aero_table');
  const indices = useMemo(() => d.diagramInputIndices ?? (d.inputs || []).map((_: string, i: number) => i),
    [d.diagramInputIndices, d.inputs]);
  const diagram = useMemo(() => functional && d.expression?.kind
    ? buildInlineFunctionDiagram(d.expression, indices, d.inlineTables) : undefined, [functional, d.expression, indices, d.inlineTables]);
  if (diagram) return <InlineFunctionBlock node={node} diagram={diagram}
    title={d.inlineTables ? d.name : undefined} caption={d.inlineTables ? d.name?.split('/').pop() : undefined} />;
  const kind = functional ? d.expression?.kind || 'function' : sensorComponentKind(d) ?? d.itemType;
  const magnetometer = kind === 'magnetometer';
  const actuator = kind === 'actuator';
  const gain = kind === 'pure_gain' || kind === 'scheduled_gain';
  const scalar = (v: any) => v && typeof v === 'object' ? v.value ?? v['#text'] : v;
  const bound = (v: any) => {
    const text = String(scalar(v) ?? '').trim();
    return text || undefined;
  };
  const clipMin = bound(d.cliptoMin ?? d.compProps?.clipto_min);
  const clipMax = bound(d.cliptoMax ?? d.compProps?.clipto_max);
  const range = `[${clipMin === undefined ? '−∞' : displayNumber(clipMin)}, ${clipMax === undefined ? '∞' : displayNumber(clipMax)}]`;
  let value: string | undefined;
  if (gain) {
    const rawGain = bound(d.compProps?.gain) ?? bound(d.gains?.[0]) ?? '1';
    const numericGain = Number(rawGain);
    value = Number.isFinite(numericGain) ? numericGain.toFixed(2).replace(/^-0\.00$/, '0.00') : rawGain;
  }
  if (kind === 'constant') value = displayNumber(String(scalar(d.compProps?.constant) ?? '0'));
  if (kind === 'value') value = displayNumber(d.expression.value);
  if (kind === 'property' || kind === 'function_ref') value = d.expression?.name?.split('/').pop();
  const blockDef = BLOCK_DEFS[kind];
  const symbolOnly = kind === 'sensor' || SIGNAL_OPERATORS.has(kind) ||
    blockDef?.category === 'math' || blockDef?.category === 'func' || blockDef?.category === 'logic';
  const hasClip = clipMin !== undefined || clipMax !== undefined;
  const name = d.name || d.outputSignal || signalComponentName(d.itemType || kind, isZh);
  const clip = hasClip && uiText('限幅 {0}', 'Output Limits {0}', range);
  const title = d.kind === 'tablePreview'
    ? uiText("{0}\n{1} → 查表结果（双击查看数据）", "{0}\n{1} → Lookup Result (double-click to view data)", name, (d.inputs || []).join(', '))
    : actuator
    ? [name, d.outputSignal !== name && d.outputSignal, clip].filter(Boolean).join('\n')
    : gain
    ? [name, uiText('增益 {0}', 'Gain {0}', value), clip].filter(Boolean).join('\n')
    : magnetometer ? `${signalComponentName(kind, isZh)} · ${name}`
    : symbolOnly && clip ? `${name}\n${clip}` : name;
  const caption = actuator ? d.actuatorNumber : symbolOnly ? undefined : name?.split('/').pop();
  const inputIndices: number[] = kind === 'constant' ? [] : indices;
  const table = d.expression?.kind === 'table' ? d.expression as ExprTable : undefined;
  return <OperatorBlock node={node} kind={kind} value={value} table={table} title={title}
    caption={caption}
    inputs={inputIndices.map((i: number) => ({ id: `in-${i}`, title: d.inputs[i] }))}>
    {!symbolOnly && !actuator && hasClip &&
      <span className="diagram-clip">{range}</span>}
  </OperatorBlock>;
}
export default memo(SignalBlockNode);
