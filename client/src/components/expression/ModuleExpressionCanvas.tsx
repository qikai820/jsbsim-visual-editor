import { uiText, useLanguage } from '../../i18n';
import { useState, useCallback, useRef, useMemo, useEffect, useLayoutEffect, Component, type ReactNode, type MutableRefObject } from 'react';
import {
  ReactFlow, Background, Controls, MiniMap, SelectionMode,
  ReactFlowProvider, ConnectionMode,
  addEdge, type Node, type Edge, type Connection, type NodeChange, type ReactFlowInstance,
  applyNodeChanges, applyEdgeChanges,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { ExprNode } from '../../types';
import {
  treeToGraph, graphToTree, createBlock, BLOCK_DEFS, expressionAtPath, replaceExpressionAtPath,
} from '../../utils/expressionConverter';
import {
  buildSignalGraph, graphToChannels, SINGLE_INPUT_TYPES, COMPONENT_META,
  assignActuatorNumbers, assignSignalEdgeRouting, collectPropertyNodes, hideFunctionSignalLabels, insertProductTables, setFunctionInputs,
} from '../../utils/signalGraph';
import SignalEdge from './SignalEdge';
import { MonitorGraphProvider, useMonitorGraph, monitorNodeTypes, MonitorBranch, PlainSignalEdge } from '../monitor/MonitorGraph';
import { withSignalMonitor } from '../monitor/MonitoredEdge';
import { useSignalMonitorStore } from '../../store/signalMonitorStore';
import { addScopeInView } from '../monitor/scopePlacement';
import { SignalEdgeActionsContext } from './signalEdgeActions';
import type { Bendpoint } from '../edges/bendpoints';
import { layoutAeroAxis, savedAeroRoutesAreClear } from '../../utils/aeroAxisLayout';
import { layoutSignalGraph, type SignalRoute } from '../../utils/signalLayout';
import { optimizeSignalLayout, routeSignalGraph } from '../../utils/signalRouting';
import { alignSignalPorts } from '../../utils/alignSignalPorts';
import { canvasLayoutNeedsRepair } from '../../utils/canvasLayoutIntegrity';
import { estimateSignalEndpointSize } from '../../utils/diagramPortGeometry';
import { pendingOperatorIds } from './pendingOperators';
import FunctionBlockNode from './FunctionBlockNode';
import { InlineFunctionEditContext, functionConstants } from './InlineFunctionBlock';
import SignalBlockNode from './SignalBlockNode';
import SignalEndNode from './SignalEndNode';
import SignalPalette from './SignalPalette';
import ExpressionPalette from './ExpressionPalette';
import { BlockPropertyPanel } from './BlockPropertyPanel';
import ComponentPropertyPanel from './ComponentPropertyPanel';
import ExpressionEditor from './ExpressionEditor';
import LutTablePreview from './LutTablePreview';
import FormulaNotebook from './FormulaNotebook';
import AeroModuleCanvas from './AeroModuleCanvas';
import { aeroAxisChannels, aeroAxisInfo, aeroAxisLayout, editSharedAeroFunction, findAeroFunctionSource } from '../../utils/aeroCanvas';
import SignalPathInput from '../SignalPathInput';
import NodeContextMenu from '../NodeContextMenu';
import ComponentHelpDialog from '../help/ComponentHelpDialog';
import { helpTopicForNode, helpTopicTitle, type HelpTopic } from '../help/helpTopics';
import { moduleIsDisabled } from '../../utils/disabledXml';
import { disabledGraph } from '../../utils/disabledGraph';
import { accelerometerErrorModel } from '../../utils/sensorPrecision';
import { pasteOffset, type CanvasClipboardCommands } from '../../utils/canvasClipboard';
import { cloneSignalFragment, copySignalFragment, readSignalFragment, signalPortKey } from '../../utils/signalClipboard';

const nodeTypes = {
  ...monitorNodeTypes,
  functionBlock: FunctionBlockNode,
  signalBlock: SignalBlockNode,
  signalEnd: SignalEndNode,
};

// Custom edge that fans out wires sharing a handle (see SignalEdge). Stable
// reference so ReactFlow doesn't warn about changing edgeTypes identity.
const MonitoredSignalEdge = withSignalMonitor(SignalEdge);
const MonitoredPlainEdge = withSignalMonitor(PlainSignalEdge);
const edgeTypes = { signal: MonitoredSignalEdge, smoothstep: MonitoredPlainEdge, monitorBranch: MonitorBranch };

export interface ModuleExpression {
  id: string;
  name: string;
  expression: ExprNode;
}

interface ModuleExpressionCanvasProps {
  expressions?: ModuleExpression[];
  onChange?: (id: string, expr: ExprNode) => void;
  channels?: any[];
  baselineChannels?: any[] | null;
  moduleDisabled?: boolean;
  allowChannelDisable?: boolean;
  topLevelProps?: string[];
  propertyDefinitions?: { name: string; attrs?: Record<string, string> }[];
  onPropertyValueChange?: (name: string, value: string) => void;
  onChannelsChange?: (channels: any[], axis?: string) => void;
  onBack: () => void;
  title?: string;
  mode?: 'expr' | 'signal';
  /** When true, render filling its container (integrated into the main
   *  workspace) instead of as a full-screen modal overlay. */
  embedded?: boolean;
  /** Per-model identity + layout persistence. When provided, the canvas
   *  restores saved node positions on open and writes them back on change,
   *  so each model remembers its own tidy arrangement. */
  modelId?: string;
  initialLayout?: Record<string, { x: number; y: number }>;
  onLayoutChange?: (layout: Record<string, { x: number; y: number }>, axis?: string) => void;
  onInit?: (instance: ReactFlowInstance) => void;
  initialOpenComponentId?: string;
  findPropertySource?: (signal: string) => { label: string } | null;
  onOpenPropertySource?: (signal: string) => void;
  aero?: boolean;
  clipboard?: MutableRefObject<CanvasClipboardCommands | null>;
}

function withInitialPropertyValues(nodes: Node[], definitions: ModuleExpressionCanvasProps['propertyDefinitions']): Node[] {
  const values = new Map((definitions || [])
    .filter(definition => definition?.name && definition.attrs?.value !== undefined)
    .map(definition => [definition.name, String(definition.attrs!.value)]));
  return nodes.map(node => {
    if (node.data?.kind !== 'signal' || node.data.signalRole !== 'source') return node;
    const initialValue = values.get(String(node.data.signalName || ''));
    return node.data.initialValue === initialValue ? node
      : { ...node, data: { ...node.data, initialValue } };
  });
}

function signalRoutingKey(nodes: Node[], edges: Edge[]) {
  return JSON.stringify([
    nodes.map(n => [n.id, n.hidden, n.position, n.measured, n.dragging, n.resizing,
      n.data?.inputs, n.data?.inputCount, n.data?.manualSize]),
    edges.map(e => [e.id, e.source, e.sourceHandle, e.target, e.targetHandle, e.hidden, e.data?.bendpoints]),
  ]);
}

function signalRoutingError(edges: Edge[]) {
  const blocked = edges.filter(edge => edge.data?.routingBlocked).length;
  return blocked ? `${blocked} 条连线空间不足，请移动相邻组件或调整手动折点；也可点击自动布局。` : '';
}

function signalRoutingFailure(error: unknown) {
  const reason = error instanceof Error ? error.message : String(error);
  return `连线整理未完成，已保留全部连接。${reason ? `原因：${reason}。` : ''}可点击自动布局重试。`;
}

function InitialPropertyValue({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { isZh } = useLanguage();
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => { setDraft(value); setInvalid(false); }, [value]);

  const commit = () => {
    const next = draft.trim();
    if (!next || !Number.isFinite(Number(next))) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (next !== value) onChange(next);
  };

  return <div className="signal-panel-field">
    <label htmlFor="signal-initial-value">{isZh ? '初始值' : 'Initial Value'}</label>
    <input id="signal-initial-value" type="text" inputMode="decimal" value={draft}
      onChange={event => { setDraft(event.target.value); setInvalid(false); }}
      onBlur={commit}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
    <small>{isZh ? '模型加载时使用的数值。按 Enter 或离开输入框后应用。'
      : 'Value used when the model loads. Press Enter or leave the field to commit.'}</small>
    {invalid && <p className="signal-panel-error" role="alert">{isZh ? '请输入有效数字' : 'Enter a valid number'}</p>}
  </div>;
}

// ── Merge multiple expression trees into one graph (expr mode) ───────────────
function buildMergedGraph(expressions: ModuleExpression[]) {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const rootIds: Record<string, string> = {};
  const propMerge = new Map<string, string>();
  let offsetX = 0;

  expressions.forEach((exprItem, i) => {
    if (!exprItem.expression || !exprItem.expression.kind) return;
    const sub = treeToGraph(exprItem.expression, exprItem.name);
    const prefix = `e${i}_`;
    const idMap = new Map<string, string>();
    let localMaxX = 0;

    for (const n of sub.nodes) {
      const globalId = prefix + n.id;
      const exprNodeAny = n.data?.exprNode as any;
      const isProp = exprNodeAny?.kind === 'property';
      const pname: string | undefined = isProp ? exprNodeAny?.name : undefined;
      if (isProp) {
        if (pname && propMerge.has(pname)) {
          idMap.set(n.id, propMerge.get(pname)!);
          continue;
        }
        if (pname) propMerge.set(pname, globalId);
      }
      idMap.set(n.id, globalId);

      const cloned: Node = {
        ...n,
        id: globalId,
        position: { x: n.position.x + offsetX, y: n.position.y },
        data: { ...n.data },
        selected: false,
      };
      if (n.id === sub.rootId) {
        (cloned.data as any).exprName = exprItem.name;
        (cloned.data as any).isExprRoot = true;
      }
      if (isProp && pname && propMerge.get(pname) === globalId) {
        (cloned.data as any).shared = true;
      }
      localMaxX = Math.max(localMaxX, n.position.x);
      nodes.push(cloned);
    }

    for (const e of sub.edges) {
      edges.push({
        ...e,
        id: prefix + e.id,
        source: idMap.get(e.source)!,
        target: idMap.get(e.target)!,
      });
    }

    rootIds[exprItem.id] = prefix + sub.rootId;
    offsetX = localMaxX + offsetX + 80;
  });

  return { nodes, edges, rootIds };
}

// ── Reconcile signal-flow endpoints + edges from node data (signal mode) ─────
// Single source of truth = component node data (name / inputs / compProps /
// expression). Edges and source/sink endpoint nodes are always derived.
// prevEdges lets in-canvas expression subgraphs (expanded functions) survive the
// rebuild: their internal edges are carried over and their block nodes are kept.
function recomputeGraph(nodes: any[], prevEdges: any[] = []): { nodes: any[]; edges: any[] } {
  const comps = nodes.filter(n => n.data?.kind === 'component').map(n => ({ ...n, data: { ...n.data } }));
  assignActuatorNumbers(comps);
  for (const { data } of comps) {
    delete data.diagramInputIndices;
    if (!data.expression) continue;
    // Keep the expression and port list in sync so editing a constant or
    // opening the full editor cannot restore an old signal after a rewire.
    const refs = collectPropertyNodes(data.expression).filter(ref => ref.name);
    if (refs.some((ref, index) => data.inputs?.[index] && data.inputs[index] !== ref.name)) {
      data.expression = setFunctionInputs(structuredClone(data.expression), data.inputs);
    }
  }
  const exprNodes = nodes.filter(n => n.data?.kind === 'exprBlock');
  // Expanded function: ownerId -> subgraph root node; ownerId -> leaf (signal inlet) nodes.
  const expandedOf = new Map<string, any>();
  const leavesOf = new Map<string, any[]>();
  for (const n of exprNodes) {
    const owner = n.data.ownerId;
    const k = n.data.exprNode?.kind;
    if (k === 'property' || k === 'function_ref') {
      if (!leavesOf.has(owner)) leavesOf.set(owner, []);
      leavesOf.get(owner)!.push(n);
    }
  }
  for (const c of comps) {
    if (c.data.expanded && c.data.expRootId) {
      const root = exprNodes.find(n => n.id === c.data.expRootId);
      if (root) expandedOf.set(c.id, root);
    }
  }
  // A component's output wire comes from its subgraph root when expanded.
  const srcOf = (carrierId: string) =>
    expandedOf.has(carrierId)
      ? { node: expandedOf.get(carrierId).id, handle: 'out-0' }
      : { node: carrierId, handle: 'out' };

  const producers = new Map<string, string>();
  for (const c of comps) {
    const sig = c.data.outputSignal || c.data.name;
    if (sig && !producers.has(sig)) producers.set(sig, c.id);
  }
  const consumed = new Set<string>();
  for (const c of comps) for (const s of (c.data.inputs || [])) if (s) consumed.add(s);

  const neededSources = new Set<string>();
  for (const s of consumed) if (!producers.has(s)) neededSources.add(s);
  const neededSinks = new Set<string>();
  for (const [sig] of producers) if (!consumed.has(sig)) neededSinks.add(sig);

  const existing = new Map<string, any>();
  for (const n of nodes) if (n.data?.kind === 'signal') existing.set(n.id, n);

  let minX = Infinity, maxX = -Infinity, maxY = 0;
  for (const c of comps) {
    minX = Math.min(minX, c.position.x);
    maxX = Math.max(maxX, c.position.x);
    maxY = Math.max(maxY, c.position.y);
  }
  if (!isFinite(minX)) { minX = 0; maxX = 0; }

  // Per-signal consumer list (for lane-aligned endpoint placement).
  const consumersOfSig = new Map<string, string[]>();
  for (const c of comps) {
    for (const s of (c.data.inputs || [])) {
      if (!s) continue;
      if (!consumersOfSig.has(s)) consumersOfSig.set(s, []);
      consumersOfSig.get(s)!.push(c.id);
    }
  }

  // Endpoints aligned to the row of their connected component, so source/sink
  // leads stay attached to the right channel lane after edits.
  const compY = (id?: string) => (id ? (comps.find(c => c.id === id)?.position.y) : undefined);
  const endpoints: any[] = [];
  for (const s of neededSources) {
    const nid = `src-${s}`;
    if (existing.has(nid)) { endpoints.push(existing.get(nid)); continue; }
    const y = compY((consumersOfSig.get(s) || [])[0]) ?? maxY + 140;
    endpoints.push({ id: nid, type: 'signalEnd', position: { x: minX - 280, y }, data: { kind: 'signal', signalRole: 'source', signalName: s } });
  }
  for (const s of neededSinks) {
    const nid = `sink-${s}`;
    if (existing.has(nid)) { endpoints.push(existing.get(nid)); continue; }
    const y = compY(producers.get(s)) ?? maxY + 140;
    endpoints.push({ id: nid, type: 'signalEnd', position: { x: maxX + 280, y }, data: { kind: 'signal', signalRole: 'sink', signalName: s } });
  }

  const finalNodes = [...comps, ...exprNodes, ...endpoints];
  const edges: any[] = [];
  for (const c of comps) {
    if (expandedOf.has(c.id)) {
      // Expanded: one inlet wire per leaf, keyed by the leaf's property name.
      for (const leaf of (leavesOf.get(c.id) || [])) {
        const s = leaf.data.exprNode?.name; if (!s) continue;
        const prod = producers.get(s);
        const src = prod && prod !== c.id ? srcOf(prod) : { node: `src-${s}`, handle: 'out' };
        edges.push({ id: `e-${src.node}-${leaf.id}`, source: src.node, sourceHandle: src.handle, target: leaf.id, targetHandle: 'in-signal', label: s, data: { signal: s }, type: 'signal' });
      }
      continue;
    }
    // Preserve a terminal connection for every declared input occurrence.
    (c.data.inputs || []).forEach((s: string, i: number) => {
      // Repeated references still have separate ports; only their routed
      // trunk is shared. Keep every terminal when rebuilding the graph.
      if (!s) return;
      const prod = producers.get(s);
      const src = prod && prod !== c.id ? srcOf(prod) : { node: `src-${s}`, handle: 'out' };
      edges.push({ id: `e-${src.node}-${c.id}-${i}`, source: src.node, sourceHandle: src.handle, target: c.id, targetHandle: `in-${i}`, label: s, data: { signal: s }, type: 'signal' });
    });
  }
  for (const s of neededSinks) {
    const src = srcOf(producers.get(s)!);
    edges.push({ id: `e-${src.node}-sink-${s}`, source: src.node, sourceHandle: src.handle, target: `sink-${s}`, targetHandle: 'in', label: s, data: { signal: s }, type: 'signal' });
  }
  // Carry over in-canvas subgraph internal edges whose endpoints survived.
  const alive = new Set(finalNodes.map(n => n.id));
  for (const e of prevEdges) {
    if (e.data?.kind === 'expr-internal' && alive.has(e.source) && alive.has(e.target)) edges.push(e);
  }
  insertProductTables(finalNodes, edges, nodes);
  hideFunctionSignalLabels(finalNodes, edges);
  // Preserve signal-edge waypoints (bendpoints) across the rebuild, keyed by edge id.
  const prevBp = new Map<string, Bendpoint[]>();
  for (const e of prevEdges) {
    const b = e.data?.bendpoints;
    if (Array.isArray(b) && b.length) prevBp.set(e.id, b);
  }
  if (prevBp.size) {
    for (const e of edges) {
      const b = prevBp.get(e.id);
      if (b) e.data = { ...(e.data || {}), bendpoints: b };
    }
  }
  const previous = new Map(prevEdges.map(e => [e.id, e]));
  for (const e of edges) {
    const old = previous.get(e.id);
    if (old?.data?.elkRoute && old.sourceHandle === e.sourceHandle && old.targetHandle === e.targetHandle) {
      e.data = { ...e.data, elkRoute: old.data.elkRoute };
    }
  }
  // Recreate common fan-out trunks after edits/reloads as well as auto-layout.
  assignSignalEdgeRouting(edges, finalNodes);
  return { nodes: finalNodes, edges };
}

export default function ModuleExpressionCanvas(props: ModuleExpressionCanvasProps) {
  const { isZh } = useLanguage();
  if (!props.aero) return <ModuleExpressionEditor {...props} />;
  const channels = props.channels ?? [];
  const [shared] = aeroAxisChannels(channels, '');
  const createSharedFunction = () => {
    const names = new Set(channels.flatMap(channel => channel.items.map((item: { name: string }) => item.name)));
    let sequence = 1;
    while (names.has(`aero/function/shared-${sequence}`)) sequence++;
    const index = shared.items.length;
    props.onChannelsChange?.([editSharedAeroFunction(shared, index, {
      name: `aero/function/shared-${sequence}`, type: 'function', expression: { kind: 'value', value: 0 },
    })], '');
    return index;
  };
  return <AeroModuleCanvas channels={channels} title={props.title} disabled={props.moduleDisabled} onBack={props.onBack}
    onCreateSharedFunction={props.onChannelsChange ? createSharedFunction : undefined}
    renderCanvas={(navigation, view, openAxis) => {
      const axis = view?.axis;
      const functionIndex = view?.functionIndex;
      const item = axis === '' && functionIndex !== undefined ? shared.items[functionIndex] : undefined;
      const occurrence = item ? shared.items.slice(0, functionIndex).filter(entry => entry.name === item.name).length : 0;
      const visibleChannels = item ? [{ ...shared, items: [item] }]
        : axis !== undefined ? aeroAxisChannels(channels, axis) : channels.filter(channel => channel.name !== '');
      let baseline = props.baselineChannels;
      if (baseline) {
        if (item) {
          const [baselineShared] = aeroAxisChannels(baseline, '');
          const baselineItem = baselineShared.items.filter(entry => entry.name === item.name)[occurrence];
          baseline = [{ ...baselineShared, items: baselineItem ? [baselineItem] : [] }];
        } else {
          baseline = axis !== undefined ? aeroAxisChannels(baseline, axis) : baseline.filter(channel => channel.name !== '');
        }
      }
      const title = item?.name ?? (axis === undefined ? props.title
        : `${props.title || (isZh ? '气动系数数据流' : 'Aerodynamic Coefficient Diagram')} · ${aeroAxisInfo(axis, isZh).label}`);
      const layoutKey = item ? `shared-function:${item.name}:${occurrence}`
        : axis ?? (shared.items.length ? 'all-aerodynamic-axes' : undefined);
      const producer = (signal: string) => {
        const source = findAeroFunctionSource(channels, signal);
        if (!source) return undefined;
        const visible = item ? source.axis === '' && source.index === functionIndex
          : axis === undefined ? source.axis !== '' : source.axis === axis;
        return visible ? undefined : source;
      };
      return <ModuleExpressionEditor key={item ? `shared:${functionIndex}` : `axis:${axis ?? 'all'}`} {...props}
        navigation={navigation} aeroAxis={axis} singleFunction={!!item} title={title}
        onBack={item ? () => openAxis('') : props.onBack}
        backLabel={item ? (isZh ? '← 返回目录' : '← Back to Function List') : undefined}
        modelId={layoutKey === undefined ? props.modelId : `${props.modelId || 'aero'}/axis/${encodeURIComponent(layoutKey)}`}
        channels={visibleChannels.length ? visibleChannels : [{ name: 'LIFT', items: [] }]}
        baselineChannels={baseline}
        initialLayout={layoutKey === undefined ? props.initialLayout : aeroAxisLayout(props.initialLayout, layoutKey)}
        onLayoutChange={props.onLayoutChange && ((layout) => props.onLayoutChange?.(layout, layoutKey))}
        onChannelsChange={props.onChannelsChange && ((edited) => {
          if (item && functionIndex !== undefined) {
            const [next] = edited[0]?.items ?? [];
            if (next && !next.name) return;
            props.onChannelsChange?.([editSharedAeroFunction(shared, functionIndex, next)], '');
            if (!next) openAxis('');
          } else if (axis === undefined && shared.items.length) {
            const merged = [...edited];
            merged.splice(channels.findIndex(channel => channel.name === ''), 0, shared);
            props.onChannelsChange?.(merged);
          } else {
            props.onChannelsChange?.(edited, axis);
          }
        })}
        initialSelectedNodeId={item ? 'c-0-0' : functionIndex === undefined ? undefined : `c-0-${functionIndex}`}
        findPropertySource={signal => {
          const source = producer(signal);
          return source ? { label: source.axis ? aeroAxisInfo(source.axis, isZh).label : shared.items[source.index].name }
            : props.findPropertySource?.(signal) ?? null;
        }}
        onOpenPropertySource={signal => {
          const source = producer(signal);
          if (source) openAxis(source.axis, source.index);
          else props.onOpenPropertySource?.(signal);
        }} />;
    }} />;
}

function ModuleExpressionEditor(props: ModuleExpressionCanvasProps & {
  navigation?: ReactNode;
  aeroAxis?: string;
  singleFunction?: boolean;
  backLabel?: string;
  initialSelectedNodeId?: string;
}) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const {
    expressions = [], onChange, channels = [], topLevelProps = [],
    onChannelsChange, onBack, title, mode, embedded = false,
    initialLayout, onLayoutChange, aeroAxis,
  } = props;
  const isSignal = mode === 'signal' || mode !== 'expr' && props.channels != null;
  const hasFormulaView = mode === 'signal' || props.channels != null;

  const initial = useMemo(() => {
    // Build identities/wiring immediately; measured, port-aware placement is
    // asynchronous below. A saved layout must never pay for a discarded Dagre
    // layout (especially with hundreds of operators).
    const g = isSignal ? buildSignalGraph(channels, topLevelProps, { layout: false, inlineTables: aeroAxis !== undefined })
      : buildMergedGraph(expressions);
    if (isSignal) g.nodes = withInitialPropertyValues(g.nodes, props.propertyDefinitions);
    // Restore saved positions for this model, if any.
    if (initialLayout) {
      for (const n of g.nodes) {
        const p = initialLayout[n.id];
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) n.position = { x: p.x, y: p.y };
        const size = (initialLayout as any).__sizes?.[n.id];
        if (n.type !== 'signalEnd' && size && Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0) {
          n.data = { ...n.data, manualSize: size };
          n.style = { ...n.style, width: size.width, height: size.height };
          n.width = size.width;
          n.height = size.height;
        }
      }
      // Older saved layouts predate the derived LUT nodes. Place each new
      // table in its owner's existing input corridor instead of mixing old
      // component coordinates with the freshly calculated graph coordinates.
      for (const table of g.nodes.filter(n => n.data?.kind === 'tablePreview' && !initialLayout[n.id])) {
        const owner = g.nodes.find(n => n.id === table.data.ownerId);
        const incoming = g.edges.find(e => e.target === table.id);
        const source = g.nodes.find(n => n.id === incoming?.source);
        if (!owner) continue;
        const tableWidth = 88;
        const sourceWidth = source?.data?.kind === 'signal' ? estimateSignalEndpointSize(source.data.signalName).width : 94;
        const sourceRight = source ? source.position.x + sourceWidth : owner.position.x - 180;
        table.position = {
          x: (sourceRight + owner.position.x - tableWidth) / 2,
          y: source && Math.abs(source.position.y - owner.position.y) < 80
            ? (source.position.y + owner.position.y) / 2 : owner.position.y,
        };
      }
      // Restore edge waypoints saved alongside the layout.
      const savedBps = (initialLayout as any).__bendpoints as Record<string, Bendpoint[]> | undefined;
      if (savedBps) {
        for (const e of g.edges) {
          const b = savedBps[e.id];
          if (b) e.data = { ...(e.data || {}), bendpoints: b };
        }
      }
      const savedRoutes = (initialLayout as any).__routes as Record<string, number> | undefined;
      if (savedRoutes) {
        for (const e of g.edges) {
          if (savedRoutes[e.id] !== undefined) {
            e.data = { ...(e.data || {}), routeX: savedRoutes[e.id] };
          }
        }
      }
      const elkRoutes = (initialLayout as any).__elkRoutes;
      for (const e of g.edges) {
        if (elkRoutes?.[e.id]) e.data = { ...e.data, elkRoute: elkRoutes[e.id] };
      }
    }
    return g;
  }, []); // build once on mount

  const [nodes, setNodes] = useState<Node[]>(initial.nodes);
  const [edges, setEdges] = useState<Edge[]>(initial.edges);
  const [draggedRoutes, setDraggedRoutes] = useState<ReadonlyMap<string, SignalRoute>>();
  const draggingSegment = draggedRoutes !== undefined;
  const rootIdsRef = useRef<Record<string, string>>((initial as { rootIds?: Record<string, string> }).rootIds || {});
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(props.initialSelectedNodeId ?? null);
  const [inlineSelection, setInlineSelection] = useState<{ nodeId: string; path: readonly number[] } | null>(null);
  const [lutPreview, setLutPreview] = useState<{ nodeId: string; path?: readonly number[] } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; id: string; topic?: HelpTopic } | null>(null);
  const [helpTopic, setHelpTopic] = useState<HelpTopic | null>(null);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const [disabledChanged, setDisabledChanged] = useState(false);
  // In-canvas function expansion (MVP: at most one function expanded at a time).
  const [expandedFnId, setExpandedFnId] = useState<string | null>(null);
  const rfWrapper = useRef<HTMLDivElement>(null);
  const propertiesPanel = useRef<HTMLDivElement>(null);
  const rfInstance = useRef<ReactFlowInstance | null>(null);
  const [layoutBusy, setLayoutBusy] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [initializing, setInitializing] = useState(isSignal && initial.nodes.length > 0);
  const [routingBusy, setRoutingBusy] = useState(false);
  const [formulaView, setFormulaView] = useState(false);
  const [layoutError, setLayoutError] = useState('');
  const layoutRequest = useRef(0);
  const layoutAbort = useRef<AbortController | null>(null);
  const routingAbort = useRef<AbortController | null>(null);
  const lastRoutedKey = useRef('');
  const activeLayoutKey = useRef('');
  useEffect(() => () => {
    layoutRequest.current++;
    layoutAbort.current?.abort();
    routingAbort.current?.abort();
  }, []);

  const pendingIds = useMemo(() => props.baselineChannels === undefined ? new Set<string>() : pendingOperatorIds(nodes, props.baselineChannels), [nodes, props.baselineChannels]);
  const disabledView = useMemo(() => disabledGraph(nodes, edges, props.moduleDisabled), [nodes, edges, props.moduleDisabled]);
  const monitor = useMonitorGraph(props.modelId || props.title || 'module', disabledView.nodes, disabledView.edges);
  const displayedEdges = useMemo(() => draggedRoutes ? monitor.edges.map(edge => {
    const route = draggedRoutes.get(edge.id);
    return route ? { ...edge, data: { ...edge.data, elkRoute: route, routingBlocked: false } } : edge;
  }) : monitor.edges, [monitor.edges, draggedRoutes]);
  const selectedInline = inlineSelection?.nodeId === selectedNodeId ? inlineSelection : null;
  const displayedNodes = useMemo(() => monitor.nodes.map(node => {
    const pending = pendingIds.has(node.id);
    const path = selectedInline?.nodeId === node.id ? selectedInline.path : undefined;
    return pending || path ? { ...node, data: { ...node.data, ...(pending && { pendingSync: true }), inlineSelectedPath: path } } : node;
  }), [monitor.nodes, pendingIds, selectedInline]);
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  const sourceChannelsRef = useRef(channels);
  const committedChannelsRef = useRef(JSON.stringify(channels));
  useEffect(() => { nodesRef.current = nodes; }, [nodes]);
  useEffect(() => { edgesRef.current = edges; }, [edges]);
  const propertyValuesKey = JSON.stringify(props.propertyDefinitions || []);
  useEffect(() => {
    setNodes(current => {
      const updated = withInitialPropertyValues(current, props.propertyDefinitions);
      if (updated.every((node, index) => node === current[index])) return current;
      nodesRef.current = updated;
      return updated;
    });
  }, [propertyValuesKey]);

  // Per-model layout persistence (optional).
  const onLayoutChangeRef = useRef(onLayoutChange);
  useEffect(() => { onLayoutChangeRef.current = onLayoutChange; }, [onLayoutChange]);

  function layoutFromNodes(ns: any[], savedIds: Map<string, string>): Record<string, { x: number; y: number }> {
    const layout: Record<string, { x: number; y: number }> = {};
    const sizes: Record<string, unknown> = {};
    for (const n of ns) {
      if (n.type === 'signalBlock' || n.type === 'functionBlock' || n.type === 'signalEnd') {
        const id = savedIds.get(n.id) ?? n.id;
        layout[id] = { ...n.position };
        if (n.data?.manualSize) sizes[id] = n.data.manualSize;
      }
    }
    if (Object.keys(sizes).length) (layout as any).__sizes = sizes;
    return layout;
  }
  const persistLayout = useCallback(() => {
    if (!onLayoutChangeRef.current) return;
    // The XML loader reconstructs component IDs from channel and item order.
    const savedIds = new Map<string, string>();
    if (isSignal) {
      const counts = new Map<number, number>();
      for (const node of nodesRef.current) if (node.data.kind === 'component') {
        const channel = Number(node.data.ch) || 0;
        const index = counts.get(channel) ?? 0;
        counts.set(channel, index + 1);
        savedIds.set(node.id, `c-${channel}-${index}`);
      }
      for (const node of nodesRef.current) if (node.data.kind === 'tablePreview') {
        const owner = String(node.data.ownerId);
        if (savedIds.has(owner)) savedIds.set(node.id, savedIds.get(owner) + node.id.slice(owner.length));
      }
    }
    const layout = layoutFromNodes(nodesRef.current, savedIds);
    const bps: Record<string, Bendpoint[]> = {};
    const routes: Record<string, number> = {};
    const elkRoutes: Record<string, unknown> = {};
    for (const e of edgesRef.current) {
      const prefix = `e-${e.source}-${e.target}`;
      const id = e.id.startsWith(prefix)
        ? `e-${savedIds.get(e.source) ?? e.source}-${savedIds.get(e.target) ?? e.target}${e.id.slice(prefix.length)}` : e.id;
      const bp = e.data?.bendpoints as Bendpoint[] | undefined;
      if (bp?.length) bps[id] = bp;
      if (typeof e.data?.routeX === 'number') routes[id] = e.data.routeX;
      if (e.data?.elkRoute) elkRoutes[id] = e.data.elkRoute;
    }
    if (Object.keys(bps).length) (layout as any).__bendpoints = bps;
    if (Object.keys(routes).length) (layout as any).__routes = routes;
    if (Object.keys(elkRoutes).length) (layout as any).__elkRoutes = elkRoutes;
    onLayoutChangeRef.current(layout, aeroAxis);
  }, [aeroAxis, isSignal]);

  // ── Signal-mode commit (recompute edges + report channel changes) ──
  const commitSignal = useCallback((nextNodes: any[], pastedLinks?: Edge[]) => {
    if (props.moduleDisabled) return;
    const { nodes: rn, edges: re } = recomputeGraph(nextNodes, edgesRef.current);
    if (pastedLinks?.length) {
      const links = new Map(pastedLinks.map(edge => [signalPortKey(edge), edge.data]));
      for (const edge of re) {
        const saved = links.get(signalPortKey(edge));
        if (saved?.bendpoints || saved?.elkRoute) edge.data = { ...edge.data, bendpoints: saved.bendpoints, elkRoute: saved.elkRoute };
      }
    }
    const valuedNodes = withInitialPropertyValues(rn, props.propertyDefinitions);
    nodesRef.current = valuedNodes;
    edgesRef.current = re;
    setNodes(valuedNodes);
    setEdges(re);
    const ch = graphToChannels(valuedNodes, re, sourceChannelsRef.current);
    const serialized = JSON.stringify(ch);
    if (serialized !== committedChannelsRef.current) {
      committedChannelsRef.current = serialized;
      sourceChannelsRef.current = ch;
      onChannelsChange?.(ch, aeroAxis);
    }
    persistLayout();
  }, [onChannelsChange, persistLayout, propertyValuesKey, props.moduleDisabled, aeroAxis]);

  const clipboardSelection = useRef(selectedNodeId);
  clipboardSelection.current = selectedNodeId;
  const commitClipboard = useRef(commitSignal);
  commitClipboard.current = commitSignal;
  useLayoutEffect(() => {
    const clipboard = props.clipboard;
    if (!clipboard || !isSignal || formulaView) return;
    const commands = {
      copy: () => copySignalFragment(rfInstance.current?.getNodes() ?? nodesRef.current, edgesRef.current,
        clipboardSelection.current, !!props.aero),
      paste: (text: string) => {
        if (props.moduleDisabled || props.singleFunction || expandedFnId) return;
        const fragment = readSignalFragment(text, !!props.aero);
        if (!fragment) return;
        const current = nodesRef.current;
        const instance = rfInstance.current;
        const offset = pasteOffset(fragment.nodes, current, instance, rfWrapper.current);
        const pasted = cloneSignalFragment(fragment, current, sourceChannelsRef.current, offset, aeroAxis !== undefined);
        setInlineSelection(null);
        setSelectedNodeId(fragment.components.length === 1 ? pasted.nodes[0].id : null);
        commitClipboard.current([...current.map(node => node.selected ? { ...node, selected: false } : node), ...pasted.nodes], pasted.edges);
        requestAnimationFrame(() => { if (instance === rfInstance.current) void instance?.fitView({ padding: .1, maxZoom: 1.4 }); });
      },
    };
    clipboard.current = commands;
    return () => { if (clipboard.current === commands) clipboard.current = null; };
  }, [props.clipboard, props.aero, props.moduleDisabled, props.singleFunction, isSignal, formulaView, expandedFnId, aeroAxis]);

  const toggleDisabled = useCallback((id: string, channel = false) => {
    const target = nodesRef.current.find(node => node.id === id);
    if (!target || props.moduleDisabled || target.data?.kind !== 'component') return;
    if (!channel && target.data.channelDisabled) return;
    const field = channel ? 'channelDisabled' : 'disabled';
    const disabled = !target.data[field];
    const changed = nodesRef.current.map(node => node.id === id || channel && node.data?.kind === 'component' && node.data.ch === target.data.ch
      ? { ...node, data: { ...node.data, [field]: disabled } } : node);
    // Collapse any expanded owner before rebuilding the signal graph.
    const owners = new Set(changed.filter(node => node.data?.kind === 'component' && (node.id === id || channel && node.data.ch === target.data.ch)).map(node => node.id));
    const next = changed.filter(node => !owners.has(String(node.data?.ownerId)) || node.data?.kind !== 'exprBlock')
      .map(node => owners.has(node.id) ? { ...node, data: { ...node.data, expanded: false } } : node);
    if (expandedFnId && owners.has(expandedFnId)) setExpandedFnId(null);
    setEditingExprId(null); setLutPreview(null);
    setDisabledChanged(true);
    commitSignal(next);
  }, [commitSignal, expandedFnId, props.moduleDisabled]);

  // ── Signal-edge bendpoints (waypoints) ──
  // Write waypoints to edges state only (no recompute), so a drag isn't blown
  // away by recomputeGraph. persistLayout bundles them into the layout JSON.
  const updateEdgeBendpoints = useCallback((edgeId: string, bps: Bendpoint[]) => {
    setEdges(prev => {
      const next = prev.map(e => (e.id === edgeId ? { ...e, data: { ...(e.data || {}), elkRoute: undefined, bendpoints: bps } } : e));
      edgesRef.current = next;
      return next;
    });
  }, []);
  const previewDraggedRoutes = useCallback((routes?: ReadonlyMap<string, SignalRoute>) => {
    if (routes) {
      layoutAbort.current?.abort();
      routingAbort.current?.abort();
    }
    setDraggedRoutes(routes);
  }, []);
  const commitDraggedRoutes = useCallback((routes: ReadonlyMap<string, SignalRoute>) => {
    const current = edgesRef.current;
    const fullyRouted = lastRoutedKey.current === signalRoutingKey(nodesRef.current, current);
    const next = current.map(edge => {
      const route = routes.get(edge.id);
      if (!route) return edge;
      const previous = (edge.data?.elkRoute as SignalRoute | undefined)?.points;
      const moved = !previous || previous.length !== route.points.length || route.points.some((point, i) =>
        Math.hypot(point.x - previous[i].x, point.y - previous[i].y) >= .05);
      return { ...edge, data: { ...edge.data, elkRoute: route,
        ...(moved ? { bendpoints: route.points.slice(1, -1), routingBlocked: false } : {}) } };
    });
    edgesRef.current = next;
    if (fullyRouted) lastRoutedKey.current = signalRoutingKey(nodesRef.current, next);
    setEdges(next);
    setDraggedRoutes(undefined);
    persistLayout();
  }, [persistLayout]);
  const signalEdgeActions = useMemo(() => ({
    updateBendpoints: updateEdgeBendpoints, previewDraggedRoutes, commitDraggedRoutes, persistBendpoints: persistLayout,
  }), [updateEdgeBendpoints, previewDraggedRoutes, commitDraggedRoutes, persistLayout]);

  // ── In-canvas function expansion (Simulink-style operator subgraph) ──
  // Collapse: rebuild the expression from the subgraph (source of truth) and
  // restore the single carrier block.
  const collapseFunction = useCallback((fnId: string) => {
    const carrier: any = nodesRef.current.find(n => n.id === fnId);
    if (!carrier?.data?.expanded) return;
    const subNodes = nodesRef.current.filter(n => n.data?.kind === 'exprBlock' && n.data?.ownerId === fnId);
    const subEdges = edgesRef.current.filter(e => e.data?.kind === 'expr-internal' && e.data?.ownerId === fnId);
    let expr = carrier.data.expression;
    let inputs = carrier.data.inputs;
    try {
      const t = graphToTree(subNodes, subEdges, carrier.data.expRootId);
      if (t && t.kind) {
        expr = t;
        inputs = collectPropertyNodes(t).map((n: any) => n.name).filter(Boolean);
      }
    } catch (e) { console.warn('[collapseFunction] graphToTree failed, keep cached expression', e); }
    const rootPos = subNodes.find(n => n.id === carrier.data.expRootId)?.position;
    const next = nodesRef.current
      .filter(n => !(n.data?.kind === 'exprBlock' && n.data?.ownerId === fnId))
      .map(n => n.id === fnId
        ? { ...n, hidden: false,
            position: rootPos ? { x: Math.round(rootPos.x), y: Math.round(rootPos.y) } : n.position,
            data: { ...n.data, expression: expr, inputs, expanded: false, expRootId: undefined } }
        : n);
    setExpandedFnId(null);
    commitSignal(next);
  }, [commitSignal]);

  // Expand: hide the carrier block and inline its expression as a functionBlock
  // subgraph rooted at the carrier's position.
  const toggleExpand = useCallback((fnId: string) => {
    const carrier: any = nodesRef.current.find(n => n.id === fnId);
    if (!carrier || carrier.data?.kind !== 'component') return;
    if (carrier.data.expanded) { collapseFunction(fnId); return; }
    const expr = carrier.data.expression;
    if (!expr || !expr.kind) return;
    if (expandedFnId && expandedFnId !== fnId) collapseFunction(expandedFnId);

    const sub = treeToGraph(expr, carrier.data.name);
    const pref = (id: string) => `${fnId}/exp/${id}`;
    const subNodes = sub.nodes.map(n => ({
      ...n,
      id: pref(n.id),
      data: { ...n.data, kind: 'exprBlock', ownerId: fnId, inSignalFlow: true },
    }));
    const subEdges = sub.edges.map(e => ({
      ...e, id: pref(e.id), source: pref(e.source), target: pref(e.target),
      data: { ...e.data, kind: 'expr-internal', ownerId: fnId },
    }));
    // Align the subgraph root to the carrier's position (root is the rightmost column).
    const rootOld = sub.nodes.find(n => n.id === sub.rootId)!.position;
    const dx = carrier.position.x - rootOld.x, dy = carrier.position.y - rootOld.y;
    for (const n of subNodes) n.position = { x: n.position.x + dx, y: n.position.y + dy };

    const next = nodesRef.current
      .map(n => n.id === fnId
        ? { ...n, hidden: true, data: { ...n.data, expanded: true, expRootId: pref(sub.rootId) } }
        : n)
      .concat(subNodes);
    edgesRef.current = [...edgesRef.current, ...subEdges];
    setExpandedFnId(fnId);
    commitSignal(next);
  }, [expandedFnId, commitSignal, collapseFunction]);

  // Re-sync an expanded subgraph back into its carrier's expression + inputs cache.
  const expSync = useCallback((ownerId: string) => {
    setTimeout(() => {
      const carrier: any = nodesRef.current.find(n => n.id === ownerId);
      if (!carrier?.data?.expanded) return;
      const subNodes = nodesRef.current.filter(n => n.data?.kind === 'exprBlock' && n.data?.ownerId === ownerId);
      const subEdges = edgesRef.current.filter(e => e.data?.kind === 'expr-internal' && e.data?.ownerId === ownerId);
      let expr: ExprNode | null = null;
      try { expr = graphToTree(subNodes, subEdges, carrier.data.expRootId); }
      catch (e) { console.warn('[expSync]', e); }
      if (!expr || !expr.kind) return;
      const inputs = collectPropertyNodes(expr).map((n: any) => n.name).filter(Boolean);
      const next = nodesRef.current.map(n => n.id === ownerId
        ? { ...n, data: { ...n.data, expression: expr, inputs } } : n);
      commitSignal(next);
    }, 0);
  }, [commitSignal]);

  // Update one operator block's expression inside an expanded subgraph.
  const handleExprBlockUpdate = useCallback((nodeId: string, updatedExpr: ExprNode) => {
    const node: any = nodesRef.current.find(n => n.id === nodeId);
    if (!node || node.data?.kind !== 'exprBlock') return;
    const ownerId = node.data.ownerId;
    const def = BLOCK_DEFS[updatedExpr.kind];
    const inputCount = def
      ? (def.inputCount === 'variable' ? ((updatedExpr as any).children?.length || 2) : def.inputCount)
      : node.data.inputCount;
    const next = nodesRef.current.map(n => n.id === nodeId
      ? { ...n, data: { ...n.data, exprNode: updatedExpr, blockDef: def || n.data.blockDef, inputCount } } : n);
    nodesRef.current = next; setNodes(next);
    expSync(ownerId);
  }, [expSync]);

  // Add a new operator block into the currently-expanded subgraph.
  const handleAddExprBlock = useCallback((kind: string) => {
    if (kind === 'scope') { addScopeInView(props.modelId || props.title || 'module', rfInstance.current, rfWrapper.current); return; }
    if (!expandedFnId) return;
    const newExpr = createBlock(kind);
    const def = BLOCK_DEFS[kind];
    if (!def) return;
    const id = `${expandedFnId}/exp/blk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const inputCount = def.inputCount === 'variable' ? 2 : def.inputCount;
    let position = { x: 300, y: 200 };
    if (rfInstance.current && rfWrapper.current) {
      const b = rfWrapper.current.getBoundingClientRect();
      position = rfInstance.current.screenToFlowPosition({ x: b.width / 2, y: b.height / 2 });
      position.x += (Math.random() - 0.5) * 80;
      position.y += (Math.random() - 0.5) * 80;
    }
    const newNode: any = {
      id, type: 'functionBlock', position,
      data: { kind: 'exprBlock', ownerId: expandedFnId, inSignalFlow: true, exprNode: newExpr, blockDef: def, inputCount, blockId: id },
    };
    const next = [...nodesRef.current, newNode];
    nodesRef.current = next; setNodes(next);
    expSync(expandedFnId);
  }, [expandedFnId, expSync]);

  const syncToTree = useCallback(() => {
    const currentNodes = nodesRef.current;
    const currentEdges = edgesRef.current;
    if (!currentNodes || currentNodes.length === 0) return;
    for (const [id, rootId] of Object.entries(rootIdsRef.current)) {
      try {
        const tree = graphToTree(currentNodes, currentEdges, rootId);
        if (tree && tree.kind) onChange?.(id, tree);
      } catch (e) {
        console.warn('[ModuleExpressionCanvas] syncToTree error:', e);
      }
    }
  }, [onChange]);

  const signalDragInProgress = useRef(false);
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const instance = rfInstance.current;
    if (isSignal && instance && changes.some(change => change.type === 'position')) {
      const dragging = changes.some(change => change.type === 'position' && change.dragging);
      if (dragging || signalDragInProgress.current) {
        changes = alignSignalPorts(changes, edgesRef.current, instance.getInternalNode, instance.getZoom());
      }
      signalDragInProgress.current = dragging;
    }
    if (changes.some(c => c.type === 'position' || c.type === 'remove' || c.type === 'dimensions' && c.resizing)) {
      // Moving any obstacle invalidates the automatically routed paths.
      layoutRequest.current++;
      layoutAbort.current?.abort();
      routingAbort.current?.abort();
      lastRoutedKey.current = '';
      setLayoutBusy(false);
      setPlacing(false);
      setEdges(es => {
        const next = es.map(e => e.data?.elkRoute ? { ...e, data: { ...e.data, elkRoute: undefined } } : e);
        edgesRef.current = next;
        return next;
      });
    }
    setNodes(ns => {
      const next = applyNodeChanges(changes, ns);
      nodesRef.current = next;
      return next;
    });
  }, [isSignal]);
  const onNodeDragStop = useCallback((_: unknown, node: Node, draggedNodes: Node[] = []) => {
    if ([node, ...draggedNodes].every(item => item.type === 'monitorScope' || item.type === 'monitorTap')) return;
    if (isSignal) {
      setTimeout(() => commitSignal(nodesRef.current), 0);
    } else {
      setTimeout(syncToTree, 0);
      persistLayout();
    }
  }, [isSignal, commitSignal, syncToTree, persistLayout]);

  // Layout the current graph, so expanded functions and unsaved edits survive.
  const handleAutoLayout = useCallback(async () => {
    const instance = rfInstance.current;
    if (!instance) return;
    layoutAbort.current?.abort();
    routingAbort.current?.abort();
    const controller = new AbortController();
    layoutAbort.current = controller;
    const request = ++layoutRequest.current;
    const inputNodes = nodesRef.current;
    const inputEdges = edgesRef.current;
    setLayoutBusy(true);
    setPlacing(true);
    setLayoutError('');
    try {
      const bounds = rfWrapper.current;
      const aspectRatio = bounds ? bounds.clientWidth / Math.max(1, bounds.clientHeight) : 1.6;
      const axisLayout = isSignal && aeroAxis !== undefined
        ? layoutAeroAxis(inputNodes, inputEdges, instance.getInternalNode) : undefined;
      const placed = isSignal
        ? axisLayout ?? await layoutSignalGraph(inputNodes, inputEdges, instance.getInternalNode, aspectRatio, controller.signal)
        : buildMergedGraph(expressions);
      if (request !== layoutRequest.current) return;
      // Publish complete measured placement immediately. Detailed obstacle
      // routing can take much longer on dense graphs and must not delay a
      // usable, fully connected canvas.
      if (nodesRef.current !== inputNodes || edgesRef.current !== inputEdges) {
        setLayoutError(uiText("画布已变化，请重新整理布局。", "The canvas has changed, please rearrange the layout."));
        return;
      }
      nodesRef.current = placed.nodes;
      edgesRef.current = placed.edges;
      setNodes(placed.nodes);
      setEdges(placed.edges);
      setPlacing(false);
      setInitializing(false);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (request === layoutRequest.current) instance.fitView({ padding: 0.08, maxZoom: 1.4, duration: 300 });
      }));
      const placementKey = signalRoutingKey(placed.nodes, placed.edges);
      activeLayoutKey.current = placementKey;
      let arranged = placed;
      let routingFailure = '';
      if (isSignal && !axisLayout) {
        try {
          arranged = await optimizeSignalLayout(placed, instance.getInternalNode, aspectRatio, controller.signal);
        } catch (error) {
          if (controller.signal.aborted) return;
          // ELK already produced a complete layout. Keep it on screen even
          // if optional path refinement fails or times out.
          routingFailure = signalRoutingFailure(error);
          console.warn('[signal routing]', error);
        }
      }
      if (request !== layoutRequest.current || signalRoutingKey(nodesRef.current, edgesRef.current) !== placementKey) return;
      if (arranged.nodes !== placed.nodes) {
        const positions = new Map(arranged.nodes.map(node => [node.id, node.position]));
        const currentNodes = nodesRef.current.map(node => ({ ...node, position: positions.get(node.id) ?? node.position }));
        nodesRef.current = currentNodes;
        setNodes(currentNodes);
        requestAnimationFrame(() => {
          if (request === layoutRequest.current) instance.fitView({ padding: 0.08, maxZoom: 1.4, duration: 200 });
        });
      }
      const routes = new Map(arranged.edges.map(edge => [edge.id, edge]));
      const currentEdges = edgesRef.current.map(edge => {
        const routed = routes.get(edge.id);
        return routed ? { ...edge, type: routed.type, data: { ...edge.data, ...routed.data } } : edge;
      });
      edgesRef.current = currentEdges;
      lastRoutedKey.current = signalRoutingKey(nodesRef.current, currentEdges);
      activeLayoutKey.current = lastRoutedKey.current;
      if (isSignal) setLayoutError(routingFailure || signalRoutingError(currentEdges));
      setEdges(currentEdges);
      persistLayout();
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error('[signal layout]', error);
      if (request === layoutRequest.current) setLayoutError(uiText("自动布局失败，已保留原布局，请重试。", "Automatic layout failed, the original layout has been reserved, please try again."));
    } finally {
      if (request === layoutRequest.current) { setLayoutBusy(false); setPlacing(false); }
    }
  }, [isSignal, aeroAxis, expressions, persistLayout]);

  // Reroute after moves, resizes, port edits and saved-layout restoration.
  // Positions remain user-controlled; only the paths are recomputed here.
  const routingKey = signalRoutingKey(nodes, edges);
  const latestRoutingKey = useRef(routingKey);
  latestRoutingKey.current = routingKey;
  useEffect(() => {
    if (layoutBusy && !placing && activeLayoutKey.current && activeLayoutKey.current !== routingKey) {
      layoutRequest.current++;
      layoutAbort.current?.abort();
      setLayoutBusy(false);
    }
  }, [routingKey, layoutBusy, placing]);
  useEffect(() => {
    if (!isSignal || layoutBusy || initializing || draggingSegment || !nodes.length ||
      routingKey === lastRoutedKey.current || nodes.some(n => n.dragging || n.resizing)) {
      setRoutingBusy(false);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    routingAbort.current = controller;
    setRoutingBusy(true);
    const timer = setTimeout(async () => {
      const instance = rfInstance.current;
      if (!instance) { setRoutingBusy(false); return; }
      try {
        const routed = await routeSignalGraph(nodesRef.current, edgesRef.current, instance.getInternalNode, controller.signal);
        if (cancelled || controller.signal.aborted || latestRoutingKey.current !== routingKey) return;
        const byId = new Map(routed.map(e => [e.id, e]));
        const next = edgesRef.current.map(e => {
          const r = byId.get(e.id);
          return r ? { ...e, type: r.type, data: { ...e.data, ...r.data } } : e;
        });
        edgesRef.current = next;
        lastRoutedKey.current = routingKey;
        setEdges(next);
        setLayoutError(signalRoutingError(next));
        persistLayout();
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error('[signal routing]', error);
        if (!cancelled && latestRoutingKey.current === routingKey) setLayoutError(signalRoutingFailure(error));
      } finally {
        if (!cancelled) setRoutingBusy(false);
      }
    }, 100);
    return () => { cancelled = true; clearTimeout(timer); controller.abort(); };
  }, [routingKey, isSignal, layoutBusy, initializing, draggingSegment, persistLayout]);

  // Check complete, measured geometry before accepting a saved layout. Never
  // persist provisional positions or route a partial/overlapping old layout.
  useEffect(() => {
    if (!isSignal || !initial.nodes.length) return;
    let frame: number;
    let cancelled = false;
    const arrangeWhenMeasured = () => {
      if (cancelled || !nodesRef.current.length) return;
      const instance = rfInstance.current;
      if (instance && nodesRef.current.filter(n => !n.hidden).every(n => instance.getInternalNode(n.id)?.measured?.width)) {
        if (canvasLayoutNeedsRepair(nodesRef.current, initialLayout, instance.getInternalNode)) {
          void handleAutoLayout().finally(() => { if (!cancelled) setInitializing(false); });
        } else {
          if (aeroAxis !== undefined && savedAeroRoutesAreClear(nodesRef.current, edgesRef.current, instance.getInternalNode)) {
            lastRoutedKey.current = signalRoutingKey(nodesRef.current, edgesRef.current);
          }
          setInitializing(false);
        }
      } else frame = requestAnimationFrame(arrangeWhenMeasured);
    };
    frame = requestAnimationFrame(arrangeWhenMeasured);
    return () => { cancelled = true; cancelAnimationFrame(frame); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onEdgesChange = useCallback((changes: any) => {
    setEdges(es => applyEdgeChanges(changes, es));
  }, []);
  const onConnect = useCallback((connection: Connection) => {
    if (props.moduleDisabled || [connection.source, connection.target].some(id => {
      const node = nodesRef.current.find(item => item.id === id);
      return moduleIsDisabled(node?.data) || moduleIsDisabled(nodesRef.current.find(owner => owner.id === node?.data.ownerId)?.data);
    })) return;
    if (isSignal) {
      const src: any = nodesRef.current.find(n => n.id === connection.source);
      const tgt: any = nodesRef.current.find(n => n.id === connection.target);
      if (!src || !tgt) return;
      // The visible LUT is derived from the function expression. Reconnecting
      // an axis edits that expression's independent variable, then rebuilds
      // the derived node and its wires.
      if (tgt.data?.kind === 'tablePreview') {
        const port = Number(String(connection.targetHandle).replace('in-', ''));
        const index = tgt.data.inputIndices?.[port];
        const signal = src.data?.kind === 'component'
          ? src.data.outputSignal || src.data.name : src.data?.signalName;
        if (!Number.isInteger(index) || !signal) return;
        const next = nodesRef.current.map(n => {
          if (n.id !== tgt.data.ownerId) return n;
          const expression = structuredClone(n.data.expression);
          const ref = collectPropertyNodes(expression)[index];
          if (!ref?.__tableRef) return n;
          ref.__tableRef[ref.__tableKey] = signal;
          const inputs = [...((n.data.inputs as string[]) || [])];
          inputs[index] = signal;
          return { ...n, data: { ...n.data, expression, inputs } };
        });
        commitSignal(next);
        return;
      }
      const srcExp = src.data?.kind === 'exprBlock';
      const tgtExp = tgt.data?.kind === 'exprBlock';

      // (a) external signal -> subgraph leaf inlet: retarget the leaf's input.
      if (!srcExp && tgtExp && connection.targetHandle === 'in-signal') {
        const outSig = src.data?.kind === 'component'
          ? (src.data.outputSignal || src.data.name) : src.data?.signalName;
        if (!outSig) return;
        const ownerId = tgt.data.ownerId;
        const next = nodesRef.current.map(n => n.id === tgt.id
          ? { ...n, data: { ...n.data, exprNode: { ...(n.data.exprNode as any), name: outSig } } } : n);
        nodesRef.current = next; setNodes(next);
        expSync(ownerId);
        return;
      }
      // (b) internal subgraph wire: same owner, in-<n> port only.
      if (srcExp && tgtExp) {
        if (src.data.ownerId !== tgt.data.ownerId || !/^in-\d+$/.test(String(connection.targetHandle))) return;
        const ownerId = src.data.ownerId;
        const e = { ...connection, id: `${ownerId}/exp/e-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type: 'smoothstep', data: { kind: 'expr-internal', ownerId } };
        edgesRef.current = [...edgesRef.current, e]; setEdges(edgesRef.current);
        expSync(ownerId);
        return;
      }
      // (c) subgraph root -> external component: retarget that component's input
      // to this function's output signal.
      if (srcExp && !tgtExp) {
        const carrier: any = nodesRef.current.find(n => n.id === src.data.ownerId);
        if (!carrier || src.id !== carrier.data.expRootId || tgt.data?.kind !== 'component') return;
        const outSig = carrier.data.outputSignal || carrier.data.name;
        const idx = parseInt(String(connection.targetHandle).replace('in-', ''), 10);
        if (isNaN(idx) || !outSig) return;
        const next = nodesRef.current.map(n => {
          if (n.id !== tgt.id) return n;
          const inputs = [...((n.data.inputs as any) || [])];
          const oldSig = inputs[idx]; inputs[idx] = outSig; for (let j = 0; j < inputs.length; j++) { if (j !== idx && inputs[j] === oldSig) inputs[j] = outSig; }
          return { ...n, data: { ...n.data, inputs } };
        });
        commitSignal(next);
        return;
      }
      // (d) component -> component (existing behaviour).
      if (tgt.data?.kind !== 'component') return;
      const outSig = src.data?.kind === 'component'
        ? (src.data.outputSignal || src.data.name)
        : src.data?.signalName;
      const idx = parseInt(String(connection.targetHandle).replace('in-', ''), 10);
      if (isNaN(idx) || !outSig) return;
      const next = nodesRef.current.map(n => {
        if (n.id !== tgt.id) return n;
        const inputs = [...((n.data.inputs as any) || [])];
        const oldSig = inputs[idx]; inputs[idx] = outSig; for (let j = 0; j < inputs.length; j++) { if (j !== idx && inputs[j] === oldSig) inputs[j] = outSig; }
        return { ...n, data: { ...n.data, inputs } };
      });
      commitSignal(next);
      return;
    }
    setEdges(es => addEdge({ ...connection, type: 'smoothstep', animated: false }, es));
    setTimeout(syncToTree, 0);
  }, [isSignal, commitSignal, syncToTree, expSync, props.moduleDisabled]);

  const onNodeClick = useCallback((e: any, node: Node) => {
    setInlineSelection(null);
    // Expand/collapse a function block via its ⤢ button (event delegation).
    const el = (e.target as HTMLElement)?.closest?.('[data-expand-toggle]');
    if (el && node.data?.kind === 'component' &&
        (node.data.itemType === 'function' || node.data.itemType === 'fcs_function')) {
      toggleExpand(node.id);
      return;
    }
    setSelectedNodeId(node.id);
  }, [toggleExpand]);

  // Double-clicking the function body selects its properties in this canvas.
  const onNodeDoubleClick = useCallback((_: any, node: Node) => {
    setInlineSelection(null);
    if (props.moduleDisabled || moduleIsDisabled(node.data)) { setSelectedNodeId(node.id); return; }
    const d = node.data;
    if (d?.kind === 'tablePreview' || d?.kind === 'component' && d.itemType === 'aero_table') {
      setSelectedNodeId(node.id);
      setLutPreview({ nodeId: node.id });
      return;
    }
    if (d?.kind === 'component' && (d.itemType === 'function' || d.itemType === 'fcs_function')) {
      setSelectedNodeId(node.id);
      setEditingExprId(d.expression ? null : node.id);
    }
  }, [props.moduleDisabled]);
  const onPaneClick = useCallback(() => {
    setInlineSelection(null);
    setSelectedNodeId(null);
  }, []);

  // ── Signal-mode: update a component node's data ──
  const updateComponent = useCallback((id: string, patch: any) => {
    if (props.moduleDisabled || moduleIsDisabled(nodesRef.current.find(node => node.id === id)?.data)) return;
    if (patch.expression && !patch.inputs) {
      patch = { ...patch, inputs: collectPropertyNodes(patch.expression).map(ref => ref.name).filter(Boolean) };
    }
    const next = nodesRef.current.map(n => {
      if (n.id !== id) return n;
      return { ...n, data: { ...n.data, ...patch } };
    });
    commitSignal(next);
  }, [commitSignal, props.moduleDisabled]);

  const updateFunctionConstant = useCallback((id: string, index: number, value: number) => {
    const expression = nodesRef.current.find(node => node.id === id)?.data.expression as ExprNode | undefined;
    if (!expression || !Number.isFinite(value)) return;
    const next = JSON.parse(JSON.stringify(expression)) as ExprNode;
    const constant = functionConstants(next)[index];
    if (!constant || constant.value === value) return;
    constant.value = value;
    updateComponent(id, { expression: next });
  }, [updateComponent]);

  // ── Function expression editing (signal mode) ──
  const [editingExprId, setEditingExprId] = useState<string | null>(null);
  const selectInlineBlock = useCallback((nodeId: string, path: readonly number[]) => {
    const expression = nodesRef.current.find(node => node.id === nodeId)?.data.expression as ExprNode | undefined;
    const block = expressionAtPath(expression, path);
    if (!block) return;
    setSelectedNodeId(nodeId);
    setEditingExprId(null);
    setInlineSelection({ nodeId, path });
    if (block.kind === 'table') setLutPreview({ nodeId, path });
    if (propertiesPanel.current) propertiesPanel.current.scrollTop = 0;
  }, []);
  const inlineEditing = useMemo(() => props.moduleDisabled ? null : {
    changeConstant: updateFunctionConstant, selectBlock: selectInlineBlock,
  }, [props.moduleDisabled, updateFunctionConstant, selectInlineBlock]);
  const updateInlineBlock = useCallback((selection: NonNullable<typeof inlineSelection>, replacement: ExprNode) => {
    const expression = nodesRef.current.find(node => node.id === selection.nodeId)?.data.expression as ExprNode | undefined;
    if (!expression || expressionAtPath(expression, selection.path) === replacement) return;
    const next = replaceExpressionAtPath(expression, selection.path, replacement);
    if (next !== expression) updateComponent(selection.nodeId, { expression: next });
  }, [updateComponent]);
  const editingNode = nodes.find(n => n.id === editingExprId);
  const lutPreviewNode = nodes.find(n => n.id === lutPreview?.nodeId);
  const lutPreviewPath = lutPreview?.path;
  const lutPreviewRoot = lutPreviewNode?.data.expression as ExprNode | undefined;
  const lutPreviewExpression = lutPreviewPath ? expressionAtPath(lutPreviewRoot, lutPreviewPath) : lutPreviewRoot;
  useEffect(() => {
    const id = props.initialOpenComponentId;
    if (!id) return;
    const target = nodesRef.current.find(n => n.id === id);
    if (target?.data?.kind === 'component' &&
        (target.data.itemType === 'function' || target.data.itemType === 'fcs_function')) {
      setInlineSelection(null);
      setSelectedNodeId(id);
      setEditingExprId(target.data.expression ? null : id);
    }
  }, [props.initialOpenComponentId]);
  const handleExprSave = useCallback((expr: ExprNode) => {
    if (editingExprId) updateComponent(editingExprId, { expression: expr });
    setEditingExprId(null);
  }, [editingExprId, updateComponent]);

  // ── Add / delete components (signal mode) ──
  const handleAddComponent = useCallback((type: string, dropPosition?: { x: number; y: number }) => {
    if (props.moduleDisabled) return;
    if (type === 'scope') { addScopeInView(props.modelId || props.title || 'module', rfInstance.current, rfWrapper.current, dropPosition); return; }
    if (props.singleFunction) return;
    if (aeroAxis !== undefined && type !== 'function') return;
    const meta = COMPONENT_META[type] || { label: type, icon: '•', color: '#64748b' };
    const id = `c-new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const isFunction = type === 'function' || type === 'fcs_function';
    const inputs = type === 'constant' || isFunction ? [] : SINGLE_INPUT_TYPES.has(type) ? [''] : ['', ''];
    const compProps: any = {};
    const channel = nodesRef.current.find(node => node.data?.kind === 'component' && node.data.ch === 0)?.data;
    // A constant needs both a value and an output property before it can be
    // represented in JSBSim XML. Give a new block a usable, unique draft.
    let name = '';
    if (type === 'constant') {
      const names = new Set(nodesRef.current.map(node => String((node.data as any)?.name || '')));
      let index = 1;
      while (names.has(`fcs/constant-${index}`)) index++;
      name = `fcs/constant-${index}`;
      compProps.constant = { value: '0', attrs: {} };
    }
    if (type === 'pure_gain') compProps.gain = { value: '1', attrs: {} };
    if (type === 'pid') { compProps.kp = { value: '1', attrs: {} }; compProps.ki = { value: '0', attrs: {} }; compProps.kd = { value: '0', attrs: {} }; }
    let position = dropPosition || { x: 400, y: 200 };
    if (!dropPosition && rfInstance.current && rfWrapper.current) {
      const b = rfWrapper.current.getBoundingClientRect();
      const p = rfInstance.current.screenToFlowPosition({ x: b.width / 2, y: b.height / 2 });
      position = { x: p.x + (Math.random() - 0.5) * 60, y: p.y + (Math.random() - 0.5) * 60 };
    }
    const newNode: any = {
      id, type: 'signalBlock', position,
      data: {
        kind: 'component', itemType: type, name, outputSignal: name,
        inputs, expression: isFunction ? { kind: 'value', value: 0 } : undefined,
        ...(aeroAxis !== undefined ? { inlineTables: true } : {}),
        compProps, ch: 0,
        channelDisabled: !!channel?.channelDisabled, channelAttrs: channel?.channelAttrs,
        chName: String(channel?.chName || ''),
        itemIdx: 0, meta,
      },
    };
    commitSignal([...nodesRef.current, newNode]);
    setSelectedNodeId(id);
  }, [commitSignal, props.moduleDisabled, props.singleFunction, props.modelId, props.title, aeroAxis]);

  const createFormula = useCallback((name: string, expression: ExprNode) => {
    if (props.moduleDisabled || props.singleFunction) return;
    const id = `c-formula-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const existing = nodesRef.current.find(node => node.data?.kind === 'component' &&
      (node.data as any).chName === '__JSBSIM_SYSTEM_TOP_LEVEL_FUNCTIONS__') ||
      nodesRef.current.find(node => node.data?.kind === 'component' &&
        ['function', 'fcs_function'].includes(String((node.data as any).itemType))) ||
      nodesRef.current.find(node => node.data?.kind === 'component');
    const ch = Number((existing?.data as any)?.ch ?? 0);
    const chName = String((existing?.data as any)?.chName ?? '');
    const node: Node = {
      id, type: 'signalBlock', position: { x: 400, y: 180 + nodesRef.current.length * 16 },
      data: { kind: 'component', itemType: 'function', name, outputSignal: name,
        inputs: collectPropertyNodes(expression).map(property => property.name), expression, compProps: {}, ch, chName, itemIdx: 0,
        ...(aeroAxis !== undefined ? { inlineTables: true } : {}),
        meta: COMPONENT_META.function, channelDisabled: !!existing?.data.channelDisabled, channelAttrs: existing?.data.channelAttrs },
    };
    commitSignal([...nodesRef.current, node]);
    setSelectedNodeId(id);
  }, [commitSignal, props.moduleDisabled, props.singleFunction, aeroAxis]);

  const handleDelete = useCallback(() => {
    if (props.moduleDisabled) return;
    if (selectedNodeId && useSignalMonitorStore.getState().project.scopes.some(scope => scope.id === selectedNodeId)) { useSignalMonitorStore.getState().removeScope(selectedNodeId); setSelectedNodeId(null); return; }
    if (!selectedNodeId) return;
    const sel: any = nodesRef.current.find(n => n.id === selectedNodeId);
    if (!sel) return;
    if (sel.data?.kind === 'tablePreview') return;
    // Deleting an expanded function carrier: cascade to its subgraph.
    if (sel.data?.kind === 'component') {
      const ownerId = sel.id;
      const next = nodesRef.current.filter(n => n.id !== ownerId && !(n.data?.kind === 'exprBlock' && n.data?.ownerId === ownerId));
      edgesRef.current = edgesRef.current.filter(e => !(e.data?.kind === 'expr-internal' && e.data?.ownerId === ownerId));
      if (expandedFnId === ownerId) setExpandedFnId(null);
      commitSignal(next);
      setSelectedNodeId(null);
      return;
    }
    // Deleting a node inside an expanded subgraph (root is protected).
    if (sel.data?.kind === 'exprBlock') {
      const ownerId = sel.data.ownerId;
      const carrier: any = nodesRef.current.find(n => n.id === ownerId);
      if (carrier && sel.id === carrier.data.expRootId) return;
      const next = nodesRef.current.filter(n => n.id !== selectedNodeId);
      nodesRef.current = next; setNodes(next);
      edgesRef.current = edgesRef.current.filter(e => !(e.data?.kind === 'expr-internal' && e.data?.ownerId === ownerId && (e.source === selectedNodeId || e.target === selectedNodeId)));
      setEdges(edgesRef.current);
      setSelectedNodeId(null);
      expSync(ownerId);
      return;
    }
    // Fallback: signal endpoint or other node — existing behaviour.
    const next = nodesRef.current.filter(n => n.id !== selectedNodeId);
    commitSignal(next);
    setSelectedNodeId(null);
  }, [selectedNodeId, commitSignal, expandedFnId, expSync, props.moduleDisabled]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      const target = event.target as HTMLElement | null;
      if (target?.matches('input, textarea, select, [contenteditable="true"]')) return;
      if (!selectedNodeId) return;
      event.preventDefault();
      if (!selectedInline) handleDelete();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedNodeId, selectedInline, handleDelete]);

  // ── Expr-mode add/edit (kept for aero / propulsion tables) ──
  const handleAddBlock = useCallback((kind: string) => {
    if (kind === 'scope') { addScopeInView(props.modelId || props.title || 'module', rfInstance.current, rfWrapper.current); return; }
    const newExpr = createBlock(kind);
    const def = BLOCK_DEFS[kind];
    if (!def) return;
    const id = `blk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const inputCount = def.inputCount === 'variable' ? 2 : def.inputCount;
    let position = { x: 300, y: 200 };
    if (rfInstance.current && rfWrapper.current) {
      const b = rfWrapper.current.getBoundingClientRect();
      position = rfInstance.current.screenToFlowPosition({ x: b.width / 2, y: b.height / 2 });
      position.x += (Math.random() - 0.5) * 80;
      position.y += (Math.random() - 0.5) * 80;
    }
    setNodes(ns => [...ns, { id, type: 'functionBlock', position, data: { exprNode: newExpr, blockDef: def, inputCount, blockId: id } }]);
    setSelectedNodeId(id);
    setTimeout(syncToTree, 0);
  }, [syncToTree]);

  const handleExprUpdateNode = useCallback((updatedExpr: ExprNode) => {
    if (!selectedNodeId) return;
    try {
      setNodes(ns => ns.map(n => {
        if (n.id !== selectedNodeId) return n;
        const def = BLOCK_DEFS[updatedExpr.kind];
        const inputCount = def ? (def.inputCount === 'variable' ? (updatedExpr as any).children?.length || 2 : def.inputCount) : 0;
        return { ...n, data: { ...n.data, exprNode: updatedExpr, blockDef: def || n.data.blockDef, inputCount } };
      }));
      setTimeout(syncToTree, 0);
    } catch (e) { console.warn('[ModuleExpressionCanvas] updateNode error:', e); }
  }, [selectedNodeId, syncToTree]);

  const handleBack = useCallback(() => {
    if (isSignal) commitSignal(nodesRef.current);
    else syncToTree();
    onBack();
  }, [isSignal, commitSignal, syncToTree, onBack]);

  const handleFitView = useCallback(() => {
    if (rfInstance.current) rfInstance.current.fitView({ padding: 0.08, maxZoom: 1.4, duration: 300 });
  }, []);

  const selectedNode = nodes.find(n => n.id === selectedNodeId);
  const selectedInlineExpr = selectedInline
    ? expressionAtPath(selectedNode?.data.expression as ExprNode | undefined, selectedInline.path) : undefined;
  const contextTarget = nodes.find(node => node.id === contextMenu?.id);
  const menuTopic = contextMenu?.topic;
  const contextOwner = contextTarget?.data?.kind === 'component' ? contextTarget
    : nodes.find(node => node.id === contextTarget?.data?.ownerId);
  const selectedDisabled = !!selectedNode && moduleIsDisabled(disabledView.nodes.find(node => node.id === selectedNode.id)?.data);
  const disabledSignals = selectedNode ? disabledView.edges.filter(edge => edge.source === selectedNode.id && edge.data?.moduleDisabled &&
    !moduleIsDisabled(disabledView.nodes.find(node => node.id === edge.target)?.data)).map(edge => String(edge.data?.signal || edge.label || '')).filter(Boolean) : [];
  const missingInputs = disabledView.nodes.find(node => node.id === selectedNodeId)?.data.disabledInputs as string[] | undefined;
  const selectedInput = props.aero && selectedNode?.data.signalRole === 'source'
    ? String(selectedNode.data.signalName || '') : '';
  const inputSource = selectedInput ? props.findPropertySource?.(selectedInput) : null;
  const selectedExpr = selectedNode?.data?.exprNode as ExprNode | undefined;
  const selectedIsRoot = !!(selectedNode?.data as any)?.isExprRoot;
  const hasExprs = !isSignal && expressions.some(e => e.expression && e.expression.kind);
  const errorModel = accelerometerErrorModel(nodes, selectedNode?.data);
  const linkedSensor = errorModel ? {
    data: errorModel.data,
    onChange: selectedDisabled || props.moduleDisabled || moduleIsDisabled(errorModel.data)
      ? undefined : (patch: any) => updateComponent(errorModel.id, patch),
  } : undefined;

  const editorInner = (
    <>
      <div className="expr-editor-topbar">
        <button className="expr-back-btn" onClick={handleBack}>{props.backLabel ?? (embedded ? uiText("← 返回主模型", "← Back to Model") : uiText("← 返回", "← Back"))}</button>
        <span className="expr-editor-title">
          {embedded
            ? uiText("🛩️ 主模型 › {0}", "The main model {0}", isSignal ? (title || uiText("模块信号流", "Modular Signal Stream")) : (title || uiText("模块表达式", "Module Expression")))
            : `${isSignal ? uiText("🔗 模块信号流画布 (Simulink 风格)", "Module Signal Flow Diagram") : uiText("📐 模块表达式画布 (Simulink 风格)", "Module Expression Diagram")}${title ? ` — ${title}` : ''}`}
        </span>
        <div style={{ display: 'flex', gap: 8 }}>
          {hasFormulaView && <button className={`formula-view-toggle${formulaView ? ' active' : ''}`}
            onClick={() => setFormulaView(value => !value)}
            aria-pressed={formulaView} title={formulaView ? uiText("返回原信号画布", "Back to the original signal canvas") : uiText("查看多行公式", "View multiline formulae")}>
            {formulaView ? uiText("▦ 返回画布", "Back to Diagram") : uiText("✎ 多行公式", "Formula Notebook")}
          </button>}
          {(routingBusy || initializing && !layoutBusy) && <span role="status" style={{ alignSelf: 'center', color: '#64748b', fontSize: 11 }}>{initializing ? uiText("加载画布…", "Load canvas...") : uiText("整理连线…", "Collapse the connection...")}</span>}
          {!formulaView && <button className="expr-layout-btn" onClick={handleAutoLayout} disabled={layoutBusy} title={uiText("调整模块位置，减少连线交叉、直角拐弯和总长度", "Repositioning of modules to reduce cross-link, straight angle and total length")}>{layoutBusy ? uiText("整理中…", "Collating...") : uiText("⤢ 自动布局", "Auto Layout")}</button>}
          {!formulaView && <button className="expr-fit-btn" onClick={handleFitView} title={uiText("适应视图", "Adaption View")}>{uiText("⊞ 居中", "Centred")}</button>}
          <button className="expr-apply-btn" onClick={handleBack}>{uiText("✓ 完成", "Zip, finish.")}</button>
        </div>
      </div>

      {props.navigation}
      {layoutError && <div role="status" style={{ padding: '6px 12px', color: '#b45309' }}>{layoutError}</div>}
      {(disabledChanged || props.moduleDisabled) && <div className="module-structure-notice" role="status">
        {props.moduleDisabled ? uiText("所属模块已注释，内部为只读状态。返回主模型可取消注释。", "The module to which you belong has been commented, and is internally read-only. Returns the main model to cancel the comment.") : uiText("注释和取消注释属于结构修改；保存到仿真机并重新加载模型后生效。", "Notes and remove notes are structural changes; effective when saved to the simulator and reloading of the model.")}
      </div>}

      {isSignal && expandedFnId && (
        <div className="expr-subgraph-bar">{uiText("🧩 正在就地编辑 ", "He's editing locally. ")}<b>{(nodes.find(n => n.id === expandedFnId)?.data as any)?.name || expandedFnId}</b>{uiText(" 的运算子图", " A sub-chart of operations ")}<button className="expr-subgraph-collapse-btn" onClick={() => collapseFunction(expandedFnId)}>{uiText("⊟ 折叠", "Collapse")}</button>
        </div>
      )}

      {!isSignal && !hasExprs ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1, color: '#888' }}>{uiText("该模块没有可编辑的公式", "There is no editable formula for this module")}</div>
      ) : (
      <div className={`expr-editor-main${hasFormulaView && formulaView ? ' expr-editor-main--formula' : ''}`}>
        {props.moduleDisabled ? null : isSignal ? (
          expandedFnId ? (
            <ExpressionPalette onAddBlock={handleAddExprBlock} />
          ) : (
            <SignalPalette onAdd={handleAddComponent} functionOnly={aeroAxis !== undefined} scopeOnly={props.singleFunction} />
          )
        ) : (
          <ExpressionPalette onAddBlock={handleAddBlock} />
        )}

        <div
          className="expr-canvas-wrapper"
          ref={rfWrapper}
          onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}
          onDrop={(e) => {
            const type = e.dataTransfer.getData('application/signal-component');
            if (!type || !rfInstance.current) return;
            e.preventDefault();
            handleAddComponent(type, rfInstance.current.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
          }}
        >
          <MonitorGraphProvider value={monitor.context}><SignalEdgeActionsContext.Provider value={signalEdgeActions}>
          <InlineFunctionEditContext.Provider value={inlineEditing}>
          <ReactFlow
            nodes={displayedNodes}
            edges={displayedEdges}
            onNodesChange={changes => { const modelChanges = monitor.filterChanges(changes); if (modelChanges.length) onNodesChange(modelChanges); }}
            onEdgesChange={onEdgesChange}
            onConnect={connection => { if (!monitor.connect(connection)) onConnect(connection); }}
            onNodeDragStop={onNodeDragStop}
            nodeTypes={nodeTypes}
            onInit={(instance) => { rfInstance.current = instance; props.onInit?.(instance); }}
            onNodeClick={(event, node) => {
              if (props.moduleDisabled || moduleIsDisabled(node.data)) { setSelectedNodeId(node.id); return; }
              onNodeClick(event, node);
            }}
            onNodeContextMenu={(event, node) => {
              event.preventDefault(); event.stopPropagation();
              setInlineSelection(null);
              setSelectedNodeId(node.id);
              setContextMenu({ x: event.clientX, y: event.clientY, id: node.id, topic: helpTopicForNode(node, event.target) });
            }}
            onNodeDoubleClick={onNodeDoubleClick}
            onPaneClick={onPaneClick}
            onSelectionStart={onPaneClick}
            fitView
            fitViewOptions={{ padding: 0.08, maxZoom: 1.4 }}
            minZoom={0.05}
            deleteKeyCode={null}
            snapToGrid={!isSignal}
            snapGrid={[20, 20]}
            nodesDraggable={!placing && !initializing}
            nodesConnectable={!placing && !initializing && !props.moduleDisabled}
            elementsSelectable
            connectionMode={ConnectionMode.Loose}
            edgeTypes={edgeTypes}
            selectionOnDrag
            panOnDrag={[1, 2]}
            multiSelectionKeyCode="Shift"
            selectionMode={SelectionMode.Partial}
            onPaneContextMenu={(e) => e.preventDefault()}
          >
            <Background gap={20} size={1} />
            <Controls />
            <MiniMap />
          </ReactFlow>
          </InlineFunctionEditContext.Provider>
          </SignalEdgeActionsContext.Provider></MonitorGraphProvider>
        </div>

        {selectedNode && <div className="expr-props" ref={propertiesPanel}>
          {(disabledSignals.length > 0 || !!missingInputs?.length) && <div role="status" className="module-dependency-notice">
            <strong>{disabledSignals.length ? tr('下游仍引用此模块输出', 'Downstream components still use this output')
              : tr('输入来自已注释模块', 'Input comes from a commented-out module')}</strong>
            {[...new Set(disabledSignals.length ? disabledSignals : missingInputs)].map(signal => <code key={signal}>{signal}</code>)}
          </div>}
          {selectedDisabled ? <div className="module-disabled-panel">
            <span className="module-status-badge">{tr('已注释 · 不参与计算', 'Commented Out')}</span>
            {selectedNode?.data.kind === 'component' ? <fieldset disabled className="module-readonly-fields">
              <ComponentPropertyPanel key={selectedNode.id} data={selectedNode.data}
                linkedSensor={linkedSensor} onChange={() => {}} onDelete={() => {}} />
            </fieldset> : <p>{String(selectedNode?.data.name || selectedNode?.data.itemType || tr('模块', 'Module'))}</p>}
            <p>{tr('位置、参数与连线已保留。', 'Position, parameters and connections are retained.')}</p>
            <p>{tr('保存并重新加载模型后生效。', 'Save and reload the model to apply changes.')}</p>
            <button className="module-enable-button" disabled={props.moduleDisabled} onClick={() => selectedNode && toggleDisabled(selectedNode.id, !!selectedNode.data.channelDisabled)}>
              {selectedNode?.data.channelDisabled ? tr('取消所在通道注释', 'Uncomment Channel') : tr('取消注释（启用）', 'Uncomment')}
            </button>
          </div> : editingExprId && editingNode ? (
            <ExpressionEditor
              expression={(editingNode.data as any).expression as ExprNode}
              baselineExpression={props.baselineChannels === undefined ? undefined : (props.baselineChannels ? (buildSignalGraph(props.baselineChannels).nodes.find(n => n.id === editingNode.id)?.data.expression as ExprNode | undefined) || null : null)}
              monitorOwner={String(editingNode.data.name || '')}
              onChange={handleExprSave}
              onLiveChange={expr => updateComponent(editingNode.id, { expression: expr })}
              onBack={() => setEditingExprId(null)}
              propertySource={(() => {
                const expr = (editingNode.data as any).expression as ExprNode;
                if (expr?.kind !== 'property') return null;
                const source = props.findPropertySource?.(expr.name);
                return source ? { signal: expr.name, label: source.label } : null;
              })()}
              onOpenPropertySource={props.onOpenPropertySource}
            />
          ) : selectedInline && selectedInlineExpr ? (
            <div className="inline-expression-editor">
              <button type="button" className="expr-fit-btn" onClick={() => setInlineSelection(null)}>{tr('← 函数属性', '← Function Properties')}</button>
              <BlockPropertyPanel key={`${selectedInline.nodeId}:${selectedInline.path.join('.')}`} expr={selectedInlineExpr}
                isRoot editOperation onChange={replacement => updateInlineBlock(selectedInline, replacement)} />
            </div>
          ) : selectedNode.data.kind === 'exprBlock' ? (
            <BlockPropertyPanel
              expr={(selectedNode.data as any).exprNode as ExprNode}
              onChange={(updatedExpr: ExprNode) => handleExprBlockUpdate(selectedNode.id, updatedExpr)}
              onDelete={handleDelete}
              isRoot={selectedNode.id === ((nodes.find(n => n.id === (selectedNode.data as any).ownerId)?.data as any)?.expRootId)}
            />
          ) : selectedNode.data.kind === 'component' ? (
            <ComponentPropertyPanel
              key={selectedNode.id}
              data={selectedNode.data as any}
              linkedSensor={linkedSensor}
              onChange={(patch) => updateComponent(selectedNode.id, patch)}
              onDelete={handleDelete}
              onConstantChange={(index, value) => updateFunctionConstant(selectedNode.id, index, value)}
              onEditExpression={((selectedNode.data as any).itemType === 'function' || (selectedNode.data as any).itemType === 'fcs_function')
                ? () => setEditingExprId(selectedNode.id) : (selectedNode.data as any).itemType === 'aero_table'
                  ? () => setLutPreview({ nodeId: selectedNode.id }) : undefined}
            />
          ) : selectedNode.data.kind === 'tablePreview' ? (
            <div className="expr-props-empty">
              <p>{String((selectedNode.data as any).expression?.tableType || '')} {tr('插值表', 'Lookup Table')}</p>
              <p className="expr-props-hint">{tr('输入：', 'Inputs: ')}{((selectedNode.data as any).inputs || []).join(tr('、', ', '))}</p>
              <button onClick={() => setLutPreview({ nodeId: selectedNode.id })}>{tr('3D 预览与编辑数据', '3D Preview and Edit Data')}</button>
              <button onClick={() => setEditingExprId(String((selectedNode.data as any).ownerId))}>{tr('编辑所属函数', 'Edit Containing Function')}</button>
            </div>
          ) : selectedNode.data.kind === 'signal' ? (
            <div className="expr-props-empty signal-end-editor">
              <div className="signal-panel-heading">
                <div><strong>{tr('信号属性', 'Signal Properties')}</strong></div>
                <span className={`signal-panel-role ${(selectedNode.data as any).signalRole === 'source' ? 'source' : 'sink'}`}>
                  {(selectedNode.data as any).signalRole === 'source' ? tr('输入信号', 'Input Signal') : tr('输出信号', 'Output Signal')}
                </span>
              </div>
              <div className="signal-panel-field">
                <label>{tr('变量名', 'Variable Name')}</label>
                <SignalPathInput value={String((selectedNode.data as any).signalName || '')}
                  onChange={signalName => updateComponent(selectedNode.id, { signalName })}
                  inputLabel={tr('变量名', 'Variable Name')} placeholder={tr('例如 position/h-sl-ft', 'e.g. position/h-sl-ft')} preferTail />
              </div>
              {(() => {
                if ((selectedNode.data as any).signalRole !== 'source') return null;
                const name = String((selectedNode.data as any).signalName || '');
                const definition = props.propertyDefinitions?.find(item => item.name === name);
                const value = definition?.attrs?.value;
                return value === undefined ? null :
                  <InitialPropertyValue key={name} value={value}
                    onChange={next => props.onPropertyValueChange?.(name, next)} />;
              })()}
              {inputSource && props.onOpenPropertySource && <button type="button" className="expr-fit-btn"
                onClick={() => props.onOpenPropertySource?.(selectedInput)}>{tr('定位来源', 'Find Source')} · {inputSource.label}</button>}
              <p className="signal-panel-hint">{tr('修改变量名会更新同名连线。初始值保存到仿真机后，在下次加载模型时生效。',
                'Renaming the variable updates connections with the same name. Saved initial values take effect when the model reloads.')}</p>
            </div>
          ) : selectedExpr ? (
            <BlockPropertyPanel
              expr={selectedExpr}
              onChange={handleExprUpdateNode}
              onDelete={handleDelete}
              isRoot={selectedIsRoot}
            />
          ) : null}
        </div>}
        {hasFormulaView && formulaView && <FormulaNotebook nodes={nodes.filter(node => !props.moduleDisabled && !moduleIsDisabled(node.data))}
          onUpdate={(id, expression) => updateComponent(id, {
            expression, inputs: collectPropertyNodes(expression).map(property => property.name),
          })}
          onCreate={props.singleFunction ? undefined : createFormula} />}
      </div>
      )}
      {contextMenu && (contextTarget || menuTopic) && <NodeContextMenu {...contextMenu}
        title={String(contextTarget?.data.name || contextOwner?.data.name ||
          (menuTopic ? helpTopicTitle(menuTopic, isZh) : tr('模块', 'Block')))}
        onClose={closeContextMenu} onHelp={menuTopic && (() => setHelpTopic(menuTopic))}
        actions={contextTarget ? [
          { label: uiText("查看属性", "View Properties"), run: () => setSelectedNodeId(contextOwner?.id || contextTarget.id) },
          { label: `${contextOwner?.data.disabled ? uiText("取消注释（启用）", "Remove Comment (enabled)") : uiText("注释模块（停用）", "Comment module (disable)")}${contextOwner && contextOwner.id !== contextTarget.id ? uiText(" · 所属函数", " :: Functions to which they belong") : ''}`,
            disabled: !contextOwner || !!props.moduleDisabled || !!contextOwner.data.channelDisabled,
            hint: props.moduleDisabled ? uiText("请先返回主模型取消所属模块注释", "Please return to the main model to cancel the module comment") : contextOwner?.data.channelDisabled ? uiText("请先取消所在通道注释", "Please cancel the channel comment") : !contextOwner ? uiText("请选择完整组件；表达式算子需注释所属函数", "Select the full component; expression algorithms to comment on function") : undefined,
            run: () => contextOwner && toggleDisabled(contextOwner.id) },
          ...(contextOwner && props.allowChannelDisable !== false && typeof contextOwner.data.ch === 'number' &&
            contextOwner.data.chName !== '__JSBSIM_SYSTEM_TOP_LEVEL_FUNCTIONS__' ? [{
              label: contextOwner.data.channelDisabled ? uiText("取消所在通道注释", "Cancel the channel comment") : uiText("注释所在通道（停用）", "Comment Channel (disable)"),
              disabled: !!props.moduleDisabled,
              run: () => toggleDisabled(contextOwner.id, true),
            }] : []),
          ...(contextOwner?.id === contextTarget.id && !props.moduleDisabled ? [{ label: uiText("删除模块", "Remove module"), danger: true, run: handleDelete }] : []),
        ] : []} />}
      {helpTopic && <ComponentHelpDialog initialTopic={helpTopic} onClose={() => setHelpTopic(null)} />}
      {lutPreviewNode && lutPreviewExpression && (!lutPreviewPath || lutPreviewExpression.kind === 'table') && (
        <LutTablePreview
          key={`${lutPreviewNode.id}:${lutPreviewPath?.join('.') ?? 'node'}`}
          title={String((lutPreviewNode.data as any).name || (lutPreviewNode.data as any).outputSignal || tr('插值表', 'Lookup Table'))}
          expression={lutPreviewExpression}
          onChange={expression => {
            if (lutPreviewPath) {
              updateInlineBlock({ nodeId: lutPreviewNode.id, path: lutPreviewPath }, expression);
              return;
            }
            const data = lutPreviewNode.data as any;
            if (data.kind === 'tablePreview') {
              const owner = nodesRef.current.find(node => node.id === data.ownerId);
              const root = owner?.data.expression as ExprNode | undefined;
              if (root?.kind !== 'product') return;
              const next = { ...root, children: root.children.map((child, index) => index === data.factorIndex ? expression : child) };
              updateComponent(String(data.ownerId), { expression: next, inputs: collectPropertyNodes(next).map(property => property.name) });
            } else {
              updateComponent(lutPreviewNode.id, { expression, inputs: collectPropertyNodes(expression).map(property => property.name) });
            }
          }}
          onClose={() => setLutPreview(null)}
        />
      )}
    </>
  );

  return (
    <ExprErrorBoundary>
    <ReactFlowProvider>
      {embedded ? (
        <div className="module-canvas-root">{editorInner}</div>
      ) : (
        <div className="expr-modal-overlay" onPointerDown={event => { if (event.target === event.currentTarget) handleBack(); }}>
          <div className="expr-editor" onClick={(e) => e.stopPropagation()}>{editorInner}</div>
        </div>
      )}
    </ReactFlowProvider>
    </ExprErrorBoundary>
  );

}

// Error boundary
class ExprErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; error: string }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, error: '' };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error: error.message };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="expr-editor" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ textAlign: 'center', padding: 32 }}>
            <p style={{ color: '#ef4444', fontSize: 14, marginBottom: 12 }}>{uiText("⚠️ 模块画布错误", "Module Diagram Error")}</p>
            <p style={{ color: '#666', fontSize: 12, marginBottom: 16 }}>{this.state.error}</p>
            <button onClick={() => this.setState({ hasError: false, error: '' })}
              style={{ padding: '8px 20px', background: '#3b82f6', color: '#fff', border: 'none',
                borderRadius: 6, cursor: 'pointer', fontSize: 13 }}>{uiText("重试", "Try again")}</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
