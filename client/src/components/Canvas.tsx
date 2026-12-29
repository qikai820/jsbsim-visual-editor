import { memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useMemo, type CSSProperties, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  ReactFlow, Background, Controls, ControlButton, Panel, MiniMap, SelectionMode,
  type Node, type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useShallow } from 'zustand/react/shallow';
import { useFlowStore } from '../store/flowStore';
import AircraftNode from './nodes/AircraftNode';
import ComponentGallery from './nodes/ComponentGallery';
import AircraftOutline from './nodes/AircraftOutline';
import AircraftCardDetails from './nodes/AircraftCardDetails';
import { useAircraftRoutes } from '../utils/useAircraftRoutes';
import { aircraftPropertyEdges } from '../utils/aircraftPropertyEdges';
import { getComponentDef } from '../utils/componentDefs';
import { componentSection, componentSections } from '../utils/componentPresentation';
import { CanvasDensityContext, RepeatedAircraftTypesContext, densityLabels, englishDensityLabels, useCanvasDensity, type CanvasDensity } from './nodes/canvasDensity';
import { MonitorGraphProvider, useMonitorGraph, monitorNodeTypes, MonitorBranch } from './monitor/MonitorGraph';
import { withSignalMonitor } from './monitor/MonitoredEdge';
import { addScopeInView } from './monitor/scopePlacement';
import BendableEdge from './edges/BendableEdge';
import type { ComponentType } from '../types';
import { useLanguage } from '../i18n';
import NodeContextMenu, { type NodeMenuAction } from './NodeContextMenu';
import ComponentHelpDialog from './help/ComponentHelpDialog';
import { helpTopicForNode, type HelpTopic } from './help/helpTopics';
import { copyAircraftFragment, pasteAircraftFragment } from '../store/aircraftClipboard';
import type { CanvasClipboardCommands } from '../utils/canvasClipboard';
import { MechanismContext } from '../urdf/canvasBridge';
import OpenStructure from '../urdf/OpenStructure';

const nodeTypes = { aircraftComponent: AircraftNode, ...monitorNodeTypes };
// Map the built-in 'smoothstep' edge type (used by onConnect) to the bendable
// edge so existing edges gain waypoints with no data migration.
const MonitoredEdge = withSignalMonitor(BendableEdge);
const edgeTypes = { smoothstep: MonitoredEdge, bendable: MonitoredEdge, monitorBranch: MonitorBranch };

interface CanvasProps {
  onDragStart: (type: ComponentType) => void;
  dragType: ComponentType | null;
  statusHost?: HTMLDivElement | null;
  clipboard?: MutableRefObject<CanvasClipboardCommands | null>;
  onCopy?: (text: string) => void;
  onPaste?: () => void;
}

type CanvasContextMenu = { x: number; y: number } & (
  { kind: 'node'; id: string; topic?: HelpTopic } | { kind: 'selection' } | { kind: 'pane' }
);

// Node types that own an internal signal-flow "module canvas".
const MODULE_TYPES = new Set(['system', 'flight_control', 'aero_coefficients']);

function minimapColor(node: Node) {
  const def = getComponentDef(node.type === 'monitorScope' ? 'scope' : String(node.data.componentType));
  const color = def && componentSection(def)?.color;
  return color ? color + '80' : '#bdc8d1';
}

export default memo(function Canvas({ dragType, statusHost, clipboard, onCopy, onPaste }: CanvasProps) {
  const layer = useContext(MechanismContext);
  const types = useMemo(()=>layer ? {...nodeTypes,...layer.nodeTypes} : nodeTypes,[layer?.nodeTypes]);
  const wires = useMemo(()=>layer ? {...edgeTypes,...layer.edgeTypes} : edgeTypes,[layer?.edgeTypes]);
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const { nodes, edges, selectedNodeId, onNodesChange, onEdgesChange, onConnect, addNode, removeNode, setSelectedNode, updateNodeParams, setFocusedNodeId, restoreLayout } = useFlowStore(useShallow(state => ({
    nodes: state.nodes, edges: state.edges, selectedNodeId: state.selectedNodeId,
    onNodesChange: state.onNodesChange, onEdgesChange: state.onEdgesChange, onConnect: state.onConnect,
    addNode: state.addNode, removeNode: state.removeNode, setSelectedNode: state.setSelectedNode,
    updateNodeParams: state.updateNodeParams, setFocusedNodeId: state.setFocusedNodeId, restoreLayout: state.restoreLayout,
  })));
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const { density, changeDensity } = useCanvasDensity();
  const repeatedTypes = useMemo(() => {
    const seen = new Set<ComponentType>(), repeated = new Set<ComponentType>();
    for (const { data, hidden } of nodes) {
      if (hidden) continue;
      if (seen.has(data.componentType)) repeated.add(data.componentType);
      seen.add(data.componentType);
    }
    return repeated;
  }, [nodes]);
  // Imported aircraft (including saved projects) call the landing-gear output
  // "gear". The editable port is "ground". Project data keeps its original IDs.
  const canvasEdges = useMemo(() => [
    ...edges.map(edge => edge.sourceHandle === 'gear' && edge.targetHandle === 'structure'
      ? { ...edge, sourceHandle: 'ground' } : edge),
    ...aircraftPropertyEdges(nodes, edges),
  ], [edges, nodes]);
  const routedWires = useAircraftRoutes(canvasEdges);
  const monitor = useMonitorGraph('main', nodes, canvasEdges);
  const [contextMenu, setContextMenu] = useState<CanvasContextMenu | null>(null);
  const [helpTopic, setHelpTopic] = useState<HelpTopic | null>(null);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const nodeMenu = contextMenu?.kind === 'node' ? contextMenu : null;
  const menuTopic = nodeMenu?.topic;
  const contextNode = nodes.find(node => node.id === nodeMenu?.id);
  const contextScope = monitor.scopes.find(scope => scope.id === nodeMenu?.id);
  const selectedNode = nodes.find(node => node.id === selectedNodeId);
  const selectedDef = selectedNode && getComponentDef(selectedNode.data.componentType);
  const selectedScope = monitor.scopes.find(scope => scope.id === selectedNodeId);
  const wireColors = useMemo(() => new Map(nodes.map(node => {
    const definition = getComponentDef(node.data.componentType);
    return [node.id, definition && componentSection(definition)?.color];
  })), [nodes]);
  const disabledNodeIds = useMemo(() => new Set(nodes.filter(node => node.data.params?.disabled).map(node => node.id)), [nodes]);
  const displayedNodes = useMemo(() => monitor.nodes.map(node =>
    disabledNodeIds.has(node.id) ? { ...node, connectable: false } : node), [monitor.nodes, disabledNodeIds]);
  const displayedEdges = useMemo(() => monitor.edges.map(edge => {
    const type = !edge.type || edge.type === 'default' ? 'smoothstep' : edge.type;
    if (type !== 'smoothstep' && type !== 'bendable') return edge;
    const direct = edge.source === selectedNodeId || edge.target === selectedNodeId;
    const disabled = disabledNodeIds.has(edge.source) || disabledNodeIds.has(edge.target);
    const style = { ...edge.style,
      stroke: disabled ? '#87959f' : wireColors.get(edge.source) ?? '#64798a',
      strokeWidth: direct ? 2.5 : 1.75,
      opacity: selectedNodeId && !direct && !edge.selected ? 'var(--aircraft-muted-wire-opacity, .32)' : 1,
      ...(disabled ? { strokeDasharray: '5 4' } : {}),
    };
    return { ...edge, type, style,
      data: { ...edge.data, aircraftRoute: routedWires.get(edge.id) },
    };
  }), [monitor.edges, disabledNodeIds, selectedNodeId, routedWires, wireColors]);
  const counts = useMemo(() => {
    const visible = monitor.nodes.filter(n => !n.hidden && (n.type === 'monitorScope' || n.type === 'monitorTap' || getComponentDef(String(n.data.componentType))));
    const ids = new Set(visible.map(n => n.id));
    const wires = monitor.edges.filter(e => !e.hidden && ids.has(e.source) && ids.has(e.target));
    return { parts: visible.filter(n => n.type !== 'monitorTap').length, wires: wires.length,
      direct: wires.filter(e => e.source === selectedNodeId || e.target === selectedNodeId).length };
  }, [monitor.nodes, monitor.edges, selectedNodeId]);
  const reactFlowWrapper = useRef<HTMLDivElement>(null);
  const rfInstance = useRef<ReactFlowInstance | null>(null);
  const fitInProgress = useRef(false);
  useLayoutEffect(() => {
    if (!clipboard) return;
    const commands = {
      copy: () => copyAircraftFragment(rfInstance.current?.getNodes().filter(n=>n.type!=='urdfLink') || []),
      paste: (text: string) => pasteAircraftFragment(text, rfInstance.current, reactFlowWrapper.current),
    };
    clipboard.current = commands;
    return () => { if (clipboard.current === commands) clipboard.current = null; };
  }, [clipboard]);

  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  }, []);

  const onDrop = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    const droppedType = (event.dataTransfer.getData('application/x-jsbsim-component') || dragType) as ComponentType | '';
    const part=event.dataTransfer.getData('application/x-jve-mechanism');
    if (!part && !droppedType) return;

    if (!reactFlowWrapper.current || !rfInstance.current) return;

    // screenToFlowPosition expects viewport/client coordinates.  Subtracting
    // the wrapper bounds here applies the canvas offset a second time, which
    // makes dropped nodes appear away from the mouse release point.
    const position = rfInstance.current.screenToFlowPosition({
      x: event.clientX,
      y: event.clientY,
    });

    if (part) {layer?.drop(part,position);return;}
    if (!droppedType) return;
    if (droppedType === 'scope') { addScopeInView('main', rfInstance.current, reactFlowWrapper.current, position); return; }
    addNode(droppedType, position);
  }, [dragType, addNode,layer]);

  const onNodeClick = useCallback((_: any, node: any) => {
    setSelectedNode(node.id);
  }, [setSelectedNode]);

  const onPaneClick = useCallback(() => {
    setSelectedNode(null);
  }, [setSelectedNode]);

  const onFitView = useCallback(() => {
    fitInProgress.current = true;
    window.requestAnimationFrame(() => {
      const instance = rfInstance.current;
      const wrapper = reactFlowWrapper.current;
      if (!instance || !wrapper) {
        fitInProgress.current = false;
        return;
      }
      const visibleNodes = instance.getNodes().filter(node => !node.hidden);
      if (visibleNodes.length === 0) {
        fitInProgress.current = false;
        return;
      }
      const bounds = instance.getNodesBounds(visibleNodes);
      const rect = wrapper.getBoundingClientRect();
      const padding = 0.12;
      const availableWidth = rect.width * (1 - padding * 2);
      const availableHeight = rect.height * (1 - padding * 2);
      const widthZoom = availableWidth / Math.max(bounds.width, 1);
      const heightZoom = availableHeight / Math.max(bounds.height, 1);
      const zoom = Math.min(2, Math.max(0.05, Math.min(widthZoom, heightZoom)));
      const x = rect.width / 2 - (bounds.x + bounds.width / 2) * zoom;
      const y = rect.height / 2 - (bounds.y + bounds.height / 2) * zoom;
      void instance.setViewport({ x, y, zoom }, { duration: 300 });
      window.setTimeout(() => { fitInProgress.current = false; }, 350);
    });
  }, []);

  useEffect(() => {
    let timer: number | undefined;
    const fitAfterResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(onFitView, 120);
    };
    window.addEventListener('resize', fitAfterResize);
    return () => {
      window.removeEventListener('resize', fitAfterResize);
      window.clearTimeout(timer);
    };
  }, [onFitView]);

  const onMoveEnd = useCallback((event: MouseEvent | TouchEvent | null, viewport: { x: number; y: number; zoom: number }) => {
    setZoom(viewport.zoom);
    if (!event || fitInProgress.current) return;
    const instance = rfInstance.current;
    if (!instance) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    // Quantise the transform to quarter device pixels. Arbitrary fractional
    // CSS transforms make all node text intermittently look soft after zoom.
    const zoomStep = 0.25 / dpr;
    // Large aircraft graphs may need a zoom below 0.2 to fit the canvas.
    // Clamping here made the Fit View control appear to do nothing.
    const zoom = Math.min(2, Math.max(0.05, Math.round(viewport.zoom / zoomStep) * zoomStep));
    const x = Math.round(viewport.x * dpr) / dpr;
    const y = Math.round(viewport.y * dpr) / dpr;
    if (Math.abs(zoom - viewport.zoom) > 0.001 || Math.abs(x - viewport.x) > 0.01 || Math.abs(y - viewport.y) > 0.01) {
      void instance.setViewport({ x, y, zoom }, { duration: 0 });
    }
  }, []);

  // Double-click a module to drill into its internal signal-flow canvas.
  // Only initialize canvas layout metadata; that does not change XML.
  const onNodeDoubleClick = useCallback((_: any, node: any) => {
    const t = node.data?.componentType;
    if (!MODULE_TYPES.has(t)) return;
    const params = node.data?.params || {};
    const patch: Record<string, any> = {};
    // Opening an empty module does not edit its XML. The signal canvas already
    // accepts a missing channels value and creates one on the first real edit.
    if (!('layout' in params) || !params.layout) patch.layout = '{}';
    if (Object.keys(patch).length) updateNodeParams(node.id, patch);
    setFocusedNodeId(node.id);
  }, [updateNodeParams, setFocusedNodeId]);

  const canvasStatus = density === 'standard' && <>
    <div className="aircraft-canvas-key">
      <div className="aircraft-zoom-presets" role="group" aria-label={tr('画布缩放', 'Canvas Zoom')}>
        {[1, .75].map(level => <button key={level} type="button" aria-pressed={Math.abs(zoom - level) < .005}
          onClick={() => void rfInstance.current?.zoomTo(level)}>{level * 100}%</button>)}
      </div>
      <div className="aircraft-family-legend" aria-label={tr('部件类别', 'Component Categories')}>
        {componentSections.map(section => {
          const label = tr(section.name, section.englishName);
          return <span key={section.name} title={label} style={{ '--component-color': section.color } as CSSProperties}>
            <i><AircraftOutline type={section.symbol} /></i><span className="aircraft-family-name">{label}</span>
          </span>;
        })}
      </div>
      <span className="aircraft-canvas-count">{tr(`${counts.parts} 个部件 · ${counts.wires} 条连线`,
        `${counts.parts} ${counts.parts === 1 ? 'component' : 'components'} · ${counts.wires} ${counts.wires === 1 ? 'connection' : 'connections'}`)}</span>
    </div>
    {selectedNodeId && (selectedDef || selectedScope) && <div className="aircraft-canvas-selection" aria-label={tr('所选部件', 'Selected Component')}>
      {selectedNode && selectedDef && <AircraftCardDetails data={selectedNode.data} def={selectedDef} connections={counts.direct} />}
      {selectedScope && <div className="aircraft-selection-details">
        <strong>{selectedScope.title}</strong>
        <span>{tr('信号通道', 'Signal Channels')} <b>{selectedScope.channels.length}</b></span>
        {selectedScope.windowSeconds != null && <span>{tr('时间窗', 'Time Window')} <b>{selectedScope.windowSeconds} s</b></span>}
        <span>{tr(`${counts.direct} 条直接连接`, `${counts.direct} direct ${counts.direct === 1 ? 'connection' : 'connections'}`)}</span>
        <span>{tr('输入 信号', 'Signal Input')}</span>
      </div>}
      <button type="button" onClick={() => {
        const changes = monitor.filterChanges([{ type: 'select', id: selectedNodeId, selected: false }]);
        if (changes.length) onNodesChange(changes);
        setSelectedNode(null);
      }}>{tr('收起', 'Collapse')}</button>
    </div>}
  </>;

  const menuActions: NodeMenuAction[] = [];
  if (contextNode) menuActions.push({ label: tr('查看属性', 'View Properties'), run: () => setSelectedNode(contextNode.id) });
  if (onCopy && (contextNode || contextScope || contextMenu?.kind === 'selection')) {
    menuActions.push({ label: tr('复制', 'Copy'), run: () => {
      const text = copyAircraftFragment(rfInstance.current?.getNodes().filter(n=>n.type!=='urdfLink') ?? [], nodeMenu?.id);
      if (text) onCopy(text);
    } });
  }
  if (onPaste && contextMenu?.kind === 'pane') menuActions.push({ label: tr('粘贴', 'Paste'), run: onPaste });
  if (contextNode) {
    const canComment = ['system', 'flight_control'].includes(contextNode.data.componentType);
    menuActions.push(
      { label: contextNode.data.params?.disabled ? tr('取消注释（启用）', 'Uncomment (Enable)') : tr('注释模块（停用）', 'Comment Out Module'),
        disabled: !canComment,
        hint: canComment ? undefined : tr('支持系统和飞控模块；内部算子请注释所属函数', 'Available for system and flight control modules. Comment out the containing function for internal operators.'),
        run: () => updateNodeParams(contextNode.id, { disabled: !contextNode.data.params?.disabled }) },
      { label: tr('删除模块', 'Delete Component'), danger: true, run: () => removeNode(contextNode.id) },
    );
  }

  return (
    <div className="canvas-wrapper aircraft-canvas" data-density={density}>
      <div className="aircraft-flow-pane" ref={reactFlowWrapper} data-reduced={zoom <= 0.8 || undefined}>
      <CanvasDensityContext.Provider value={density}><RepeatedAircraftTypesContext.Provider value={repeatedTypes}>
      <MonitorGraphProvider value={monitor.context}><ReactFlow
        nodes={layer ? [...(layer.hideAircraft?displayedNodes.filter(n=>n.type==='monitorScope'):displayedNodes),...layer.nodes] : displayedNodes}
        edges={layer ? [...(layer.hideAircraft?[]:displayedEdges),...layer.edges] : displayedEdges}
        onNodesChange={changes => {
          layer?.move(changes);
          const modelChanges = monitor.filterChanges(layer ? changes.filter(c=>!layer.nodeIds.has(c.type==='add'?c.item.id:c.id)) : changes);
          if (modelChanges.length) onNodesChange(modelChanges);
        }}
        onEdgesChange={changes=>{
          const aircraft=layer ? changes.filter(c=>!layer.edgeIds.has(c.type==='add'?c.item.id:c.id)) : changes;
          if (aircraft.length) onEdgesChange(aircraft);
        }}
        isValidConnection={layer ? c=>layer.nodeIds.has(c.source)||layer.nodeIds.has(c.target)?layer.valid({...c,sourceHandle:c.sourceHandle??null,targetHandle:c.targetHandle??null}):true : undefined}
        edgesReconnectable={layer ? false : undefined}
        onReconnect={layer ? (edge,c)=>{
          if (layer.edgeIds.has(edge.id) && edge.reconnectable==='source') layer.reparent(edge.target,c.source);
        } : undefined}
        onConnect={connection => {
          if (layer && (layer.nodeIds.has(connection.source)||layer.nodeIds.has(connection.target))) {
            layer.connect(connection);
            return;
          }
          if (disabledNodeIds.has(connection.source!) || disabledNodeIds.has(connection.target!)) return;
          if (!monitor.connect(connection)) onConnect(connection);
        }}
        nodeTypes={types}
        edgeTypes={wires}
        onInit={(instance) => { rfInstance.current = instance; setZoom(instance.getZoom()); }}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onNodeClick={(e,node)=>layer?.nodeIds.has(node.id) ? layer.select(node.id) : onNodeClick(e,node)}
        onNodeDragStop={(_,node)=>{if (layer?.nodeIds.has(node.id)) layer.select(node.id);}}
        onNodeContextMenu={(event, node) => {
          event.preventDefault(); event.stopPropagation();
          if (layer?.nodeIds.has(node.id)) { layer.select(node.id); return; }
          setSelectedNode(node.id);
          setContextMenu({ kind: 'node', x: event.clientX, y: event.clientY, id: node.id, topic: helpTopicForNode(node) });
        }}
        onSelectionContextMenu={onCopy && (event => {
          event.preventDefault(); event.stopPropagation();
          setContextMenu({ kind: 'selection', x: event.clientX, y: event.clientY });
        })}
        onPaneContextMenu={event => {
          event.preventDefault();
          if (onPaste) setContextMenu({ kind: 'pane', x: event.clientX, y: event.clientY });
        }}
        onNodeDoubleClick={onNodeDoubleClick}
        onPaneClick={onPaneClick}
        onSelectionStart={onPaneClick}
        onEdgeClick={(_, edge) => {
          if (layer?.edgeIds.has(edge.id)) { layer.select(edge.target); return; }
          if (!edge.data?.propertyPaths) onPaneClick();
        }}
        onMoveEnd={onMoveEnd}
        fitView
        minZoom={0.05}
        deleteKeyCode="Delete"
        snapToGrid
        snapGrid={[15, 15]}
        selectionOnDrag
        panOnDrag={[1, 2]}
        multiSelectionKeyCode="Shift"
        selectionMode={SelectionMode.Partial}
      >
        <Background gap={16} size={1} color="var(--canvas-grid, #cbd5df)" />
        {layer?.fit}
        <Panel position="top-left" className="canvas-node-density nodrag nopan" role="group" aria-label={tr('节点显示方式', 'Node Display')}>
          {!layer && <OpenStructure/>}
          {(Object.keys(densityLabels) as CanvasDensity[]).map(mode =>
            <button key={mode} type="button" aria-pressed={mode === density} onClick={() => changeDensity(mode)}>{isZh ? densityLabels[mode] : englishDensityLabels[mode]}</button>)}
          <button type="button" aria-haspopup="dialog" onClick={() => setGalleryOpen(true)}>{tr('部件总览', 'Component Gallery')}</button>
        </Panel>
        <Controls showZoom showFitView showInteractive fitViewOptions={{ padding: 0.12, minZoom: 0.05, maxZoom: 2 }} onFitView={onFitView}>
          <ControlButton onClick={restoreLayout} title={tr('恢复紧凑布局', 'Restore Compact Layout')} aria-label={tr('恢复紧凑布局', 'Restore Compact Layout')}>↺</ControlButton>
        </Controls>
        <MiniMap nodeColor={density === 'standard' ? minimapColor : undefined}
          style={layer ? {width:112,height:84} : undefined}/>
      </ReactFlow></MonitorGraphProvider></RepeatedAircraftTypesContext.Provider></CanvasDensityContext.Provider>
      </div>
      {canvasStatus && (statusHost
        ? createPortal(canvasStatus, statusHost)
        : statusHost === undefined && <footer className="app-status-bar">{canvasStatus}</footer>)}
      {galleryOpen && <ComponentGallery onClose={() => setGalleryOpen(false)} />}
      {contextMenu && (menuActions.length > 0 || contextScope) && <NodeContextMenu {...contextMenu}
        title={contextNode?.data.label ?? contextScope?.title ?? (contextMenu.kind === 'selection'
          ? tr('所选部件', 'Selected Components') : tr('主页画布', 'Aircraft Canvas'))} onClose={closeContextMenu}
        onHelp={menuTopic && (() => setHelpTopic(menuTopic))} actions={menuActions} />}
      {helpTopic && <ComponentHelpDialog initialTopic={helpTopic} onClose={() => setHelpTopic(null)} />}
    </div>
  );
});
