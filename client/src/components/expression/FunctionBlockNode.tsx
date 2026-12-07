import { uiText, useLanguage } from '../../i18n';
import { memo } from 'react';
import { displayNumber } from '../../utils/displayNumber';
import type { NodeProps } from '@xyflow/react';
import { expressionBlockName } from '../../utils/expressionConverter';
import OperatorBlock from './OperatorBlock';

function FunctionBlockNode(node: NodeProps) {
  const { isZh } = useLanguage();
  const { exprNode, blockDef, inputCount, inSignalFlow } = node.data as any;
  const isSignalLeaf = inSignalFlow && ['property', 'function_ref'].includes(exprNode.kind);
  const inputs = Array.from({ length: inputCount }, (_, i) => ({ id: `in-${i}`, title: uiText("输入 {0}", "Enter {0}", i + 1) }));
  if (isSignalLeaf) inputs.push({ id: 'in-signal', title: exprNode.name });
  const value = exprNode.kind === 'value' ? displayNumber(exprNode.value)
    : ['property', 'function_ref'].includes(exprNode.kind) ? exprNode.name?.split('/').pop() : undefined;
  const label = expressionBlockName(exprNode.kind, isZh);
  const caption = blockDef.category === 'input' || blockDef.category === 'table' ? label : undefined;
  return <OperatorBlock node={node} kind={exprNode.kind} value={value}
    table={exprNode.kind === 'table' ? exprNode : undefined} inputs={inputs} outputs={['out-0']}
    title={exprNode.name || label} caption={caption} />;
}
export default memo(FunctionBlockNode);
