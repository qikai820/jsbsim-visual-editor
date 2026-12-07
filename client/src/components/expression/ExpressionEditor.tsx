import { expressionShape } from '../../sim/runtimeParameters';
import { useLanguage } from '../../i18n';
import { useState, useCallback, useRef, useMemo, useEffect, Component, type ReactNode } from 'react';
import {
  ReactFlow, Background, Controls, MiniMap,
  ReactFlowProvider, ConnectionMode,
  addEdge, type Node, type Edge, type Connection, type ReactFlowInstance,
  applyNodeChanges, applyEdgeChanges,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { ExprNode } from '../../types';
import {
  treeToGraph, graphToTree, createBlock, resetBlockIdCounter,
  BLOCK_DEFS,
} from '../../utils/expressionConverter';
import FunctionBlockNode from './FunctionBlockNode';
import { pendingExpressionIds } from './pendingOperators';
import { MonitorGraphProvider, useMonitorGraph, monitorNodeTypes, MonitorBranch, PlainSignalEdge } from '../monitor/MonitorGraph';
import { withSignalMonitor } from '../monitor/MonitoredEdge';
import { useSignalMonitorStore } from '../../store/signalMonitorStore';
import { addScopeInView } from '../monitor/scopePlacement';
import ExpressionPalette from './ExpressionPalette';
import { BlockPropertyPanel } from './BlockPropertyPanel';
import { layoutExpressionNodes } from '../../utils/expressionLayout';
import ExpressionTextPanel from './ExpressionTextPanel';
import { useExpressionModes } from './useExpressionModes';
import { helpTopicForNode } from '../help/helpTopics';
import { useComponentHelpMenu } from '../help/useComponentHelpMenu';
import './expressionModes.css';

const nodeTypes = { functionBlock: FunctionBlockNode, ...monitorNodeTypes };
const edgeTypes = { smoothstep: withSignalMonitor(PlainSignalEdge), signal: withSignalMonitor(PlainSignalEdge), monitorBranch: MonitorBranch };

// Error boundary
class ExprErrorBoundary extends Component<{ children: ReactNode; isZh: boolean }, { hasError: boolean; error: string }> {
  constructor(props: { children: ReactNode; isZh: boolean }) {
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
            <p style={{ color: '#ef4444', fontSize: 14, marginBottom: 12 }}>{this.props.isZh ? '表达式编辑器错误' : 'Expression Editor Error'}</p>
            <p style={{ color: '#666', fontSize: 12, marginBottom: 16 }}>{this.state.error}</p>
            <button onClick={() => this.setState({ hasError: false, error: '' })}
              style={{ padding: '8px 20px', background: '#3b82f6', color: '#fff', border: 'none',
                borderRadius: 6, cursor: 'pointer', fontSize: 13 }}>
              {this.props.isZh ? '重试' : 'Retry'}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

interface ExpressionEditorProps {
  expression: ExprNode;
  baselineExpression?: ExprNode | null;
  monitorOwner?: string;
  onChange: (expr: ExprNode) => void;
  onLiveChange?: (expr: ExprNode) => void;
  onBack: () => void;
  propertySource?: { signal: string; label: string } | null;
  onOpenPropertySource?: (signal: string) => void;
}

export default function ExpressionEditor({ expression, baselineExpression, monitorOwner, onChange, onLiveChange, onBack, propertySource, onOpenPropertySource }: ExpressionEditorProps) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const { openHelpMenu, componentHelp } = useComponentHelpMenu();
  // Convert expression tree to graph (only once on mount)
  const initial = useMemo(() => {
    resetBlockIdCounter();
    return treeToGraph(expression, monitorOwner);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [nodes, setNodes] = useState<Node[]>(initial.nodes);
  const [edges, setEdges] = useState<Edge[]>(initial.edges);
  const [rootId, setRootId] = useState(initial.rootId);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const rfWrapper = useRef<HTMLDivElement>(null);
  const rfInstance = useRef<ReactFlowInstance | null>(null);

  // Use refs to track latest state for callbacks
  const pendingIds = useMemo(() => baselineExpression === undefined ? new Set<string>() : pendingExpressionIds(nodes, edges, baselineExpression), [nodes, edges, baselineExpression]);
  const monitor = useMonitorGraph(`expr:${monitorOwner || 'anonymous'}`, nodes, edges);
  const displayedNodes = useMemo(() => monitor.nodes.map(node => pendingIds.has(node.id) ? { ...node, data: { ...node.data, pendingSync: true } } : node), [monitor.nodes, pendingIds]);
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  useEffect(() => { nodesRef.current = nodes; }, [nodes]);
  useEffect(() => { edgesRef.current = edges; }, [edges]);

  const currentGraphExpression = useCallback((): ExprNode => {
    const tree = graphToTree(nodesRef.current, edgesRef.current, rootId);
    if (!tree?.kind) throw new Error(isZh ? '请将有效表达式连接到输出模块' : 'Connect a valid expression to the output block');
    return tree;
  }, [rootId, isZh]);

  const replaceCanvas = useCallback((tree: ExprNode) => {
    const graph = treeToGraph(tree, monitorOwner);
    nodesRef.current = graph.nodes;
    edgesRef.current = graph.edges;
    setNodes(graph.nodes);
    setEdges(graph.edges);
    setRootId(graph.rootId);
    setSelectedNodeId(null);
  }, []);
  const { mode, text, error, switchMode, editText, currentExpression, reportError } =
    useExpressionModes(expression, currentGraphExpression, replaceCanvas);

  const onNodesChange = useCallback((changes: any) => {
    setNodes(ns => applyNodeChanges(changes, ns));
  }, []);

  const onEdgesChange = useCallback((changes: any) => {
    setEdges(es => applyEdgeChanges(changes, es));
  }, []);

  const onConnect = useCallback((connection: Connection) => {
    setEdges(es => addEdge({
      ...connection,
      type: 'smoothstep',
      animated: false,
    }, es));
  }, []);

  const onNodeClick = useCallback((_: any, node: Node) => {
    setSelectedNodeId(node.id);
  }, []);

  const onPaneClick = useCallback(() => {
    setSelectedNodeId(null);
  }, []);

  // Add a new block from palette
  const handleAddBlock = useCallback((kind: string) => {
    if (kind === 'scope') { addScopeInView(`expr:${monitorOwner || 'anonymous'}`, rfInstance.current, rfWrapper.current); return; }
    const newExpr = createBlock(kind);
    const def = BLOCK_DEFS[kind];
    if (!def) return;

    const id = `blk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const inputCount = def.inputCount === 'variable' ? 2 : def.inputCount;

    // Position: center of viewport or offset
    let position = { x: 300, y: 200 };
    if (rfInstance.current && rfWrapper.current) {
      const bounds = rfWrapper.current.getBoundingClientRect();
      position = rfInstance.current.screenToFlowPosition({
        x: bounds.width / 2,
        y: bounds.height / 2,
      });
      position.x += (Math.random() - 0.5) * 80;
      position.y += (Math.random() - 0.5) * 80;
    }

    const newNode: Node = {
      id,
      type: 'functionBlock',
      position,
      data: {
        exprNode: newExpr,
        blockDef: def,
        inputCount,
        blockId: id,
      },
    };

    setNodes(ns => [...ns, newNode]);
    setSelectedNodeId(id);
  }, []);

  // Delete selected node
  const handleDelete = useCallback(() => {
    if (selectedNodeId && useSignalMonitorStore.getState().project.scopes.some(scope => scope.id === selectedNodeId)) { useSignalMonitorStore.getState().removeScope(selectedNodeId); setSelectedNodeId(null); return; }
    if (!selectedNodeId || selectedNodeId === rootId) return;
    setNodes(ns => ns.filter(n => n.id !== selectedNodeId));
    setEdges(es => es.filter(e => e.source !== selectedNodeId && e.target !== selectedNodeId));
    setSelectedNodeId(null);
  }, [selectedNodeId, rootId]);

  // Update selected node's expression data (with error handling)
  const handleUpdateNode = useCallback((updatedExpr: ExprNode) => {
    if (!selectedNodeId) return;
    try {
      if (updatedExpr.kind === 'value' && monitorOwner) {
        const before = currentGraphExpression();
        const changed = nodesRef.current.map(n => n.id === selectedNodeId ? { ...n, data: { ...n.data, exprNode: updatedExpr } } : n);
        const after = graphToTree(changed, edgesRef.current, rootId);
        if (before && after && expressionShape(before) === expressionShape(after)) (onLiveChange || onChange)(after);
      }
      setNodes(ns => ns.map(n => {
        if (n.id !== selectedNodeId) return n;
        const def = BLOCK_DEFS[updatedExpr.kind];
        const inputCount = def
          ? (def.inputCount === 'variable' ? (updatedExpr as any).children?.length || 2 : def.inputCount)
          : 0;
        return {
          ...n,
          data: {
            ...n.data,
            exprNode: updatedExpr,
            blockDef: def || n.data.blockDef,
            inputCount,
          },
        };
      }));
    } catch (e) {
      console.warn('[ExpressionEditor] handleUpdateNode error:', e);
    }
  }, [selectedNodeId, currentGraphExpression, rootId, onChange, onLiveChange, monitorOwner]);

  // Apply and go back
  const handleApply = useCallback(() => {
    try {
      onChange(currentExpression());
      onBack();
    } catch (cause) {
      reportError(cause);
    }
  }, [currentExpression, onChange, onBack, reportError]);

  // Go back without applying changes
  const handleBack = useCallback(() => {
    onBack();
  }, [onBack]);

  // Fit view to show all nodes
  const handleFitView = useCallback(() => {
    if (rfInstance.current) {
      rfInstance.current.fitView({ padding: 0.2, duration: 300 });
    }
  }, []);

  const handleAutoLayout = useCallback(() => {
    const currentNodes = nodesRef.current;
    if (!currentNodes.length) return;
    const nextNodes = layoutExpressionNodes(currentNodes, edgesRef.current, {
      nodeSize: node => {
        const manual = node.data?.manualSize as { width?: number; height?: number } | undefined;
        return {
          width: node.measured?.width || node.width || manual?.width || 80,
          height: node.measured?.height || node.height || manual?.height || 60,
        };
      },
      nodesep: 36, ranksep: 80, marginx: 40, marginy: 40,
    });
    nodesRef.current = nextNodes;
    setNodes(nextNodes);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      rfInstance.current?.fitView({ padding: 0.12, maxZoom: 1.4, duration: 300 });
    }));
  }, []);

  // Selected node data
  const selectedNode = nodes.find(n => n.id === selectedNodeId);
  const selectedExpr = selectedNode?.data?.exprNode as ExprNode | undefined;

  return (
    <ExprErrorBoundary isZh={isZh}>
    <ReactFlowProvider>
    <div className="expr-modal-overlay" onPointerDown={event => { if (event.target === event.currentTarget) handleBack(); }}>
    <div className="expr-editor" onClick={e => e.stopPropagation()}>
      {/* Top bar */}
      <div className="expr-editor-topbar">
        <button className="expr-back-btn" onClick={handleBack}>{tr('← 返回', '← Back')}</button>
        <span className="expr-editor-title">{tr('表达式编辑器', 'Expression Editor')}</span>
        <div style={{ display: 'flex', gap: 8 }}>
          {mode === 'canvas' && <button className="expr-layout-btn" onClick={handleAutoLayout}
            title={tr('按现有连线重新排列模块', 'Arrange blocks by their connections')}>{tr('自动布局', 'Auto Layout')}</button>}
          {mode === 'canvas' && <button className="expr-fit-btn" onClick={handleFitView}>{tr('适应视图', 'Fit View')}</button>}
          <button className="expr-apply-btn" onClick={handleApply}>{tr('应用', 'Apply')}</button>
        </div>
      </div>

      <div className="expr-mode-tabs" role="tablist" aria-label={tr('表达式编辑方式', 'Expression Editing Mode')}>
        {([['formula', tr('手写公式', 'Formula')], ['source', tr('XML 源码', 'XML Source')], ['canvas', tr('画布', 'Diagram')]] as const).map(([value, label]) =>
          <button key={value} type="button" role="tab" aria-selected={mode === value}
            className={mode === value ? 'active' : ''} onClick={() => switchMode(value)}>{label}</button>)}
      </div>
      {error && <div className="expr-edit-error" role="alert">{error}</div>}

      {propertySource && onOpenPropertySource && (
        <div role="note" style={{ padding: '10px 16px', borderBottom: '1px solid #dbe3ef', fontSize: 12, color: '#475569' }}>
          {tr('当前函数引用', 'This function references')} <code>{propertySource.signal}</code>
          {' · '}{tr('来源', 'Source')}: {propertySource.label}
          <button type="button" style={{ marginLeft: 12 }} onClick={() => onOpenPropertySource(propertySource.signal)}>
            {tr('打开计算来源 →', 'Open Source →')}
          </button>
        </div>
      )}

      {mode === 'canvas' ? <div className="expr-editor-main">
        {/* Left: Palette */}
        <ExpressionPalette onAddBlock={handleAddBlock} />

        {/* Center: Canvas */}
        <div
          className="expr-canvas-wrapper"
          ref={rfWrapper}
          onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}
          onDrop={(e) => {
            e.preventDefault();
            const kind = e.dataTransfer.getData('application/expression-block');
            if (kind === 'scope' && rfInstance.current) {
              addScopeInView(`expr:${monitorOwner || 'anonymous'}`, rfInstance.current, rfWrapper.current, rfInstance.current.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
              return;
            }
            if (kind) {
              // Calculate drop position relative to the ReactFlow canvas
              if (rfInstance.current && rfWrapper.current) {
                const bounds = rfWrapper.current.getBoundingClientRect();
                const position = rfInstance.current.screenToFlowPosition({
                  x: e.clientX - bounds.left,
                  y: e.clientY - bounds.top,
                });
                // Create block at drop position
                const newExpr = createBlock(kind);
                const def = BLOCK_DEFS[kind];
                if (!def) return;
                const id = `blk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                const inputCount = def.inputCount === 'variable' ? 2 : def.inputCount;
                const newNode: Node = {
                  id,
                  type: 'functionBlock',
                  position,
                  data: { exprNode: newExpr, blockDef: def, inputCount, blockId: id },
                };
                setNodes(ns => [...ns, newNode]);
                setSelectedNodeId(id);
              } else {
                handleAddBlock(kind);
              }
            }
          }}
        >
          <MonitorGraphProvider value={monitor.context}><ReactFlow
            nodes={displayedNodes}
            edges={monitor.edges}
            onNodesChange={changes => { const modelChanges = monitor.filterChanges(changes); if (modelChanges.length) onNodesChange(modelChanges); }}
            onEdgesChange={onEdgesChange}
            onConnect={connection => { if (!monitor.connect(connection)) onConnect(connection); }}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onInit={(instance) => { rfInstance.current = instance; }}
            onNodeClick={onNodeClick}
            onNodeContextMenu={(event, node) => {
              const topic = helpTopicForNode(node);
              if (topic) openHelpMenu(event, topic);
            }}
            onPaneClick={onPaneClick}
            fitView
            deleteKeyCode={null}
            snapToGrid
            snapGrid={[20, 20]}
            nodesDraggable
            nodesConnectable
            elementsSelectable
            connectionMode={ConnectionMode.Loose}
          >
            <Background gap={20} size={1} />
            <Controls />
            <MiniMap />
          </ReactFlow></MonitorGraphProvider>
        </div>

        {/* Right: Property panel for selected block */}
        <div className="expr-props">
          {selectedNode && selectedExpr ? (
            <BlockPropertyPanel
              expr={selectedExpr}
              onChange={handleUpdateNode}
              onDelete={handleDelete}
              isRoot={selectedNodeId === rootId}
            />
          ) : (
            <div className="expr-props-empty">
              <p>{tr('选择一个模块查看属性', 'Select a block to view its properties')}</p>
              <p className="expr-props-hint">
                {tr('从左侧添加模块并连线来构建表达式。', 'Add blocks from the left panel and connect them to build an expression.')}
              </p>
            </div>
          )}
        </div>
      </div> : <ExpressionTextPanel mode={mode} text={text} onChange={editText}
        fallbackExpression={expression} onSyncToCanvas={() => switchMode('canvas')} />}
    {componentHelp}
    </div>
    </div>
    </ReactFlowProvider>
    </ExprErrorBoundary>
  );
}

// ── Block Property Panel ────────────────────────────────────────────────────
// (BlockPropertyPanel / TableEditor are now defined in
//  ./BlockPropertyPanel and shared with ModuleExpressionCanvas.)
