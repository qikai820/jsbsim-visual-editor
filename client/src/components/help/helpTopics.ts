import type { Node } from '@xyflow/react';
import { componentDefs, getComponentDef } from '../../utils/componentDefs';
import { aircraftComponentName } from '../../utils/componentPresentation';
import { BLOCK_DEFS, expressionBlockName } from '../../utils/expressionConverter';
import { COMPONENT_META, signalComponentName } from '../../utils/signalGraph';
import { aircraftHelp } from './aircraftHelp';
import { expressionHelp, signalHelp } from './blockHelp';

export type HelpFamily = 'aircraft' | 'signal' | 'expression';
export interface HelpTopic {
  family: HelpFamily;
  type: string;
  variant?: string;
}

const interfaceTopics = [
  { type: 'input', variant: 'HIL_ACTUATOR_CONTROLS' },
  { type: 'output', variant: 'HIL_SENSOR' },
  { type: 'output', variant: 'HIL_GPS' },
  { type: 'output', variant: 'VIZTRA_UDP_JSON' },
  { type: 'output', variant: 'VIZTRA_UDP_QGC' },
];
const legacySignalTypes: Readonly<Record<string, string>> = {
  lag: 'lag_filter',
  filter: 'second_order_filter',
  aerosurface: 'aerosurface_scale',
};

export const helpTopics: HelpTopic[] = [
  ...componentDefs.map(({ type }): HelpTopic => ({ family: 'aircraft', type })),
  ...interfaceTopics.map((topic): HelpTopic => ({ family: 'aircraft', ...topic })),
  ...[...Object.keys(COMPONENT_META), 'source', 'sink'].map((type): HelpTopic => ({ family: 'signal', type })),
  ...Object.keys(BLOCK_DEFS).map((type): HelpTopic => ({ family: 'expression', type })),
];

export function helpTopicKey({ family, type, variant }: HelpTopic) {
  return `${family}/${type}${variant ? '/' + variant : ''}`;
}

export function helpTopicTitle({ family, type, variant }: HelpTopic, isZh: boolean) {
  if (family === 'aircraft') {
    const def = getComponentDef(type);
    const name = def ? aircraftComponentName(def, isZh) : type;
    return variant ? `${name} · ${variant}` : name;
  }
  if (family === 'expression') return Object.prototype.hasOwnProperty.call(BLOCK_DEFS, type) ? expressionBlockName(type, isZh) : type;
  if (type === 'source') return isZh ? '模块输入属性' : 'Module Input Property';
  if (type === 'sink') return isZh ? '模块输出属性' : 'Module Output Property';
  return Object.prototype.hasOwnProperty.call(COMPONENT_META, type) ? signalComponentName(type, isZh) : type;
}

export function helpTopicText(topic: HelpTopic, isZh: boolean) {
  let article;
  if (topic.family === 'aircraft') {
    const key = topic.variant ? `${topic.type}/${topic.variant}` : topic.type;
    article = Object.prototype.hasOwnProperty.call(aircraftHelp, key) ? aircraftHelp[key] : undefined;
  } else {
    const catalog = topic.family === 'expression' ? expressionHelp : signalHelp;
    const type = topic.family === 'signal' && Object.prototype.hasOwnProperty.call(legacySignalTypes, topic.type)
      ? legacySignalTypes[topic.type] : topic.type;
    article = Object.prototype.hasOwnProperty.call(catalog, type) ? catalog[type] : undefined;
  }
  return article?.[isZh ? 'zh' : 'en'];
}

export function helpTopicForNode(node: Node, target?: EventTarget | null): HelpTopic | undefined {
  const data = node.data;
  if (node.type === 'monitorScope') return { family: 'aircraft', type: 'scope' };
  if (typeof data.componentType === 'string') {
    const params = data.params as Record<string, unknown> | undefined;
    const variant = interfaceTopics.find(topic => topic.type === data.componentType && topic.variant === params?.type)?.variant;
    return { family: 'aircraft', type: data.componentType, variant };
  }
  const inlineKind = target instanceof Element ? target.closest<HTMLElement>('[data-help-expression]')?.dataset.helpExpression : undefined;
  const expression = data.exprNode as { kind?: unknown } | undefined;
  const expressionKind = inlineKind ?? expression?.kind;
  if (typeof expressionKind === 'string') return { family: 'expression', type: expressionKind };
  if (typeof data.itemType === 'string') return { family: 'signal', type: data.itemType };
  if (data.signalRole === 'source' || data.signalRole === 'sink') return { family: 'signal', type: data.signalRole };
}
