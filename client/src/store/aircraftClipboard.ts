import type { Node, ReactFlowInstance } from '@xyflow/react';
import type { AircraftNode, CoaxialPair, PropulsionBattery, SubFile } from '../types';
import { getComponentDef } from '../utils/componentDefs';
import { mainXmlPath, subFileXmlPath } from '../utils/modelChanges';
import { canvasSelection, parseCanvasFragment, pasteOffset, serializeCanvasFragment, translateEdgeData, translatePoint } from '../utils/canvasClipboard';
import { resolveNodeOwnedPath, useFlowStore } from './flowStore';
import { useSignalMonitorStore, type MonitorScope } from './signalMonitorStore';

export function copyAircraftFragment(visibleNodes: Node[], contextNodeId?: string): string | null {
  const state = useFlowStore.getState();
  const contextNode = visibleNodes.find(node => node.id === contextNodeId && !node.hidden);
  const selected = contextNode && !contextNode.selected ? [contextNode] : canvasSelection(visibleNodes, state.selectedNodeId);
  const selection = new Map(selected.map(node => [node.id, node]));
  const nodes: Node[] = state.nodes.flatMap(node => {
    const visible = selection.get(node.id);
    return visible ? [{ ...node, measured: visible.measured }] : [];
  });
  const scopes = useSignalMonitorStore.getState().project.scopes.filter(scope => scope.graph === 'main' && selection.has(scope.id));
  return serializeCanvasFragment('aircraft', nodes.concat(scopes.map(scope => ({
    id: scope.id, type: 'monitorScope', position: scope.position, data: { scope },
  }))), state.edges, {
    ...(nodes.some(node => node.data.componentType === 'battery') && { battery: state.aircraft.battery }),
    coaxialPairs: state.aircraft.coaxialPairs?.filter(pair => selection.has(pair.firstEngineId) && selection.has(pair.secondEngineId)),
  });
}

const singleton = new Set(['battery', 'environment', 'moving_platform']);

export function pasteAircraftFragment(text: string, view: ReactFlowInstance | null, wrapper: HTMLElement | null) {
  const fragment = parseCanvasFragment(text, 'aircraft');
  if (!fragment) return;
  const state = useFlowStore.getState();
  const existingTypes = new Set(state.nodes.map(node => node.data.componentType));
  const sources = fragment.nodes.filter((node): node is AircraftNode => {
    if (node.type !== 'aircraftComponent' || typeof node.data.componentType !== 'string' || !getComponentDef(node.data.componentType) ||
        typeof node.data.label !== 'string' || !node.data.params || typeof node.data.params !== 'object') return false;
    const type = node.data.componentType as AircraftNode['data']['componentType'];
    if (singleton.has(type) && existingTypes.has(type)) return false;
    existingTypes.add(type);
    return true;
  });
  const scopes = fragment.nodes.filter(node => node.type === 'monitorScope');
  if (!sources.length && !scopes.length) return;
  const offset = pasteOffset([...sources, ...scopes], view?.getNodes() ?? state.nodes, view, wrapper);
  const ids = new Map(sources.map(node => [node.id, node.data.componentType === 'battery'
    ? 'propulsion-battery' : `node-copy-${crypto.randomUUID()}`]));
  const subFiles = [...state.subFiles];
  const knownPaths = new Set([...state.xmlFiles.map(file => file.path), ...subFiles.map(subFileXmlPath)]);
  const mainPath = mainXmlPath(state, state.aircraft.name);
  const clones = sources.map(node => {
    const id = ids.get(node.id)!;
    const params = { ...node.data.params };
    if (params.source?.category === 'main') {
      params.source = { fileId: `main:${mainPath}`, path: mainPath, category: 'main' };
    }
    const path = resolveNodeOwnedPath(node);
    const fileName = /^(?:engine|systems)\/([\w.-]+(?:\/[\w.-]+)*)\.xml$/.exec(path)?.[1];
    if (fileName && !fileName.split('/').some(part => part === '.' || part === '..') && !knownPaths.has(path)) {
      const fileType = path.startsWith('systems/') ? 'system' : node.data.componentType === 'propeller' ? 'thruster' : 'engine';
      subFiles.push({ id: `subfile-copy-${crypto.randomUUID()}`, fileName, fileType, data: params as SubFile['data'] });
      knownPaths.add(path);
    }
    return { ...node, id, measured: undefined, data: { ...node.data, params }, position: translatePoint(node.position, offset), selected: true };
  });
  const edgeIds = new Map<string, string>();
  const connections = fragment.edges.flatMap(edge => {
    const source = ids.get(edge.source), target = ids.get(edge.target);
    if (!source || !target) return [];
    const id = `edge-copy-${crypto.randomUUID()}`;
    edgeIds.set(edge.id, id);
    return [{ ...edge, id, source, target, data: translateEdgeData(edge.data, offset) }];
  });
  const copiedPairs = fragment.settings?.coaxialPairs;
  const pairs = Array.isArray(copiedPairs) ? (copiedPairs as CoaxialPair[]).flatMap(pair => {
    const firstEngineId = ids.get(pair?.firstEngineId), secondEngineId = ids.get(pair?.secondEngineId);
    return firstEngineId && secondEngineId && Array.isArray(pair.tables) ? [{ ...pair, firstEngineId, secondEngineId }] : [];
  }) : [];
  const battery = clones.some(node => node.data.componentType === 'battery')
    ? fragment.settings?.battery as PropulsionBattery | undefined : undefined;
  if (clones.length) useFlowStore.setState({
    nodes: [...state.nodes.map(node => node.selected ? { ...node, selected: false } : node), ...clones],
    edges: [...state.edges.map(edge => edge.selected ? { ...edge, selected: false } : edge), ...connections],
    subFiles: subFiles.length === state.subFiles.length ? state.subFiles : subFiles,
    aircraft: pairs.length || battery ? { ...state.aircraft,
      ...(pairs.length > 0 && { coaxialPairs: [...(state.aircraft.coaxialPairs ?? []), ...pairs] }),
      ...(battery && { battery }),
    } : state.aircraft,
    selectedNodeId: clones.length === 1 ? clones[0].id : null,
    editingSubFileId: null,
  });
  if (scopes.length) useSignalMonitorStore.getState().insertScopes(scopes.flatMap(node => {
    const scope = node.data.scope as MonitorScope | undefined;
    if (typeof scope?.title !== 'string' || !Array.isArray(scope.channels) ||
        !scope.channels.every(channel => channel && typeof channel.key === 'string')) return [];
    return [{ ...scope, id: `scope-${crypto.randomUUID()}`, graph: 'main', position: translatePoint(node.position, offset),
      channels: scope.channels.map(({ tap, sourceEdge, ...channel }) => {
        const edge = sourceEdge && edgeIds.get(sourceEdge);
        return edge && tap ? { ...channel, sourceEdge: edge, tap: translatePoint(tap, offset) } : channel;
      }),
    }];
  }));
  if (view) requestAnimationFrame(() => void view.fitView({ padding: .12 }));
}
