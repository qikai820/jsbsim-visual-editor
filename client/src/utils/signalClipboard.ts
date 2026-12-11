import type { Edge, Node, XYPosition } from '@xyflow/react';
import { canvasSelection, parseCanvasFragment, serializeCanvasFragment, translateEdgeData, translatePoint } from './canvasClipboard';

export function copySignalFragment(nodes: Node[], edges: Edge[], selectedId: string | null, aero: boolean) {
  const selected = canvasSelection(nodes, selectedId);
  const components = new Set(selected.filter(node => node.data.kind === 'component').map(node => node.id));
  if (components.size === 0) return null;
  const tables = nodes.filter(node => node.data.kind === 'tablePreview' && components.has(String(node.data.ownerId)));
  const copiedIds = new Set([...components, ...tables.map(node => node.id)]);
  return serializeCanvasFragment(aero ? 'aerodynamics' : 'signal', [...tables, ...selected.filter(node =>
    components.has(node.id) ||
    node.data.kind === 'signal' && edges.some(edge =>
      edge.source === node.id && copiedIds.has(edge.target) || edge.target === node.id && copiedIds.has(edge.source)))], edges);
}

export function readSignalFragment(text: string, aero: boolean) {
  const fragment = parseCanvasFragment(text, aero ? 'aerodynamics' : 'signal');
  if (!fragment) return null;
  const components = fragment.nodes.filter(node => node.type === 'signalBlock' && node.data.kind === 'component' &&
    typeof node.data.itemType === 'string' && typeof node.data.name === 'string' && Array.isArray(node.data.inputs) &&
    node.data.inputs.every(input => typeof input === 'string') && (!aero || ['function', 'fcs_function', 'aero_table'].includes(node.data.itemType)));
  return components.length ? { ...fragment, components } : null;
}

export function cloneSignalFragment(fragment: NonNullable<ReturnType<typeof readSignalFragment>>, existing: Node[],
  channels: { name?: string; attrs?: unknown; disabled?: boolean }[], offset: XYPosition, pasteIntoFirstChannel: boolean) {
  const ids = new Map<string, string>();
  const names = new Set(existing.flatMap(({ data }) => [data.name, data.outputSignal, data.signalName].filter(Boolean)));
  const renamedOutputs = new Map<string, string>();
  const usedChannels = [...channels];
  const existingNodeIds = new Set(existing.map(node => node.id));
  const counts = new Map<number, number>();
  for (const node of existing) if (node.data.kind === 'component') {
    const index = Number(node.data.ch) || 0;
    counts.set(index, (counts.get(index) ?? 0) + 1);
  }
  const unique = (name: string) => {
    if (!name) return name;
    let result = name;
    for (let index = 1; names.has(result); index++) result = `${name}-copy${index > 1 ? `-${index}` : ''}`;
    names.add(result);
    return result;
  };

  const clones = fragment.components.map((node): Node => {
    const originalOutput = String(node.data.outputSignal || node.data.name || '');
    const name = unique(String(node.data.name));
    const outputSignal = originalOutput === node.data.name ? name : unique(originalOutput);
    if (originalOutput && !renamedOutputs.has(originalOutput)) renamedOutputs.set(originalOutput, outputSignal);
    const chName = String(node.data.chName || '');
    let ch = pasteIntoFirstChannel ? 0 : usedChannels.findIndex(channel => (channel.name || '') === chName);
    if (ch < 0) {
      ch = usedChannels.length;
      usedChannels.push({ ...node.data.sourceChannel as object, name: chName, disabled: !!node.data.channelDisabled });
    }
    const channel = usedChannels[ch];
    const index = counts.get(ch) ?? 0;
    counts.set(ch, index + 1);
    const savedId = `c-${ch}-${index}`;
    const id = existingNodeIds.has(savedId) ? `c-copy-${crypto.randomUUID()}` : savedId;
    existingNodeIds.add(id);
    ids.set(node.id, id);
    return { ...node, id, measured: undefined, selected: true, position: translatePoint(node.position, offset), data: {
      ...node.data, name, outputSignal, ch, chName: channel?.name || '', sourceChannel: channel,
      channelAttrs: channel?.attrs, channelDisabled: !!channel?.disabled,
      disabled: !!node.data.disabled || !!node.data.channelDisabled && !channel?.disabled,
      expanded: false, expRootId: undefined,
    } };
  });
  // Remap only links whose producers were copied. External property names
  // remain valid input references in the destination module.
  const clonedInputPorts = new Map<string, Set<string>>();
  const bySourceId = new Map(fragment.nodes.map(node => [node.id, node]));
  for (const edge of fragment.edges) if (ids.has(edge.source)) {
    const target = bySourceId.get(edge.target);
    let targetId = edge.target;
    let port = edge.targetHandle;
    if (target?.data.kind === 'tablePreview' && Array.isArray(target.data.inputIndices)) {
      targetId = String(target.data.ownerId);
      port = `in-${target.data.inputIndices[Number(port?.slice(3))]}`;
    }
    const ports = clonedInputPorts.get(targetId) ?? new Set<string>();
    if (port) ports.add(port);
    clonedInputPorts.set(targetId, ports);
  }
  for (const [index, node] of clones.entries()) {
    const componentId = fragment.components[index].id;
    const ports = clonedInputPorts.get(componentId);
    node.data.inputs = (node.data.inputs as string[]).map((name, port) =>
      ports?.has(`in-${port}`) ? renamedOutputs.get(name) ?? name : name);
  }

  const derived = fragment.nodes.flatMap(node => {
    let id: string;
    if (node.type === 'signalEnd' && typeof node.data.signalName === 'string' && ['source', 'sink'].includes(String(node.data.signalRole))) {
      const source = node.data.signalRole === 'source';
      const name = source ? node.data.signalName : renamedOutputs.get(node.data.signalName) ?? node.data.signalName;
      id = `${source ? 'src' : 'sink'}-${name}`;
      if (existingNodeIds.has(id)) return [];
      node = { ...node, data: { ...node.data, signalName: name } };
    } else if (node.type === 'signalBlock' && node.data.kind === 'tablePreview' && typeof node.data.ownerId === 'string') {
      const owner = ids.get(node.data.ownerId);
      if (!owner || !node.id.startsWith(`${node.data.ownerId}/table-`)) return [];
      id = owner + node.id.slice(node.data.ownerId.length);
    } else return [];
    ids.set(node.id, id);
    return [{ ...node, id, measured: undefined, position: translatePoint(node.position, offset), selected: true }];
  });
  const edges = fragment.edges.flatMap(edge => {
    const source = ids.get(edge.source), target = ids.get(edge.target);
    if (!source || !target) return [];
    return [{ ...edge, source, target, data: translateEdgeData(edge.data, offset) }];
  });
  return { nodes: [...clones, ...derived], edges };
}

export const signalPortKey = (edge: Edge) => JSON.stringify([edge.source, edge.sourceHandle, edge.target, edge.targetHandle]);
