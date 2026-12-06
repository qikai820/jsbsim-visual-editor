import { useContext, useEffect, useRef, useState } from 'react';
import {
  BaseEdge, getSmoothStepPath, useReactFlow, useStore, type EdgeProps,
} from '@xyflow/react';
import BendpointHandles from '../edges/BendpointHandles';
import {
  edgePoints, polylinePath, polylinePointAt, nearestSegment, type Bendpoint,
} from '../edges/bendpoints';
import { SignalEdgeActionsContext } from './signalEdgeActions';
import type { SignalRoute } from '../../utils/signalLayout';
import { smoothSignalPath } from '../../utils/signalStepTransition';
import { canEditSignalRoute, createSignalSegmentDrag } from '../../utils/signalSegmentDrag';
import { signalObstacles } from '../../utils/signalClearance';

const DRAG_THRESHOLD = 4;

// Ensure all segments are orthogonal (horizontal or vertical only).
// Inserts intermediate bendpoints at boundaries where a diagonal would appear.
function orthogonalize(
  src: { x: number; y: number },
  tgt: { x: number; y: number },
  bps: Bendpoint[],
): Bendpoint[] {
  const all = [src, ...bps, tgt];
  const result: { x: number; y: number }[] = [all[0]];

  for (let i = 1; i < all.length; i++) {
    const prev = result[result.length - 1];
    const cur = all[i];
    const sameX = Math.abs(prev.x - cur.x) < 0.5;
    const sameY = Math.abs(prev.y - cur.y) < 0.5;

    if (sameX || sameY) {
      // Already orthogonal
      result.push(cur);
    } else {
      // Diagonal — need an intermediate bendpoint.
      // Determine previous segment direction to decide the step pattern.
      let prevHoriz = true; // default for first segment
      if (result.length >= 2) {
        const pp = result[result.length - 2];
        prevHoriz = Math.abs(pp.y - prev.y) < 0.5;
      }
      let inter: { x: number; y: number };
      if (prevHoriz) {
        // prev segment horizontal → step: vertical then horizontal
        inter = { x: cur.x, y: prev.y };
      } else {
        // prev segment vertical → step: horizontal then vertical
        inter = { x: prev.x, y: cur.y };
      }
      result.push(inter);
      result.push(cur);
    }
  }

  // Strip src and tgt, return only bendpoints
  return result.slice(1, -1).map(p => ({ x: p.x, y: p.y }));
}

export default function SignalEdge(props: EdgeProps) {
  const {
    id, source, target, sourceX, sourceY, targetX, targetY,
    sourcePosition, targetPosition, data, selected, label, markerEnd,
  } = props;
  const actions = useContext(SignalEdgeActionsContext);
  const { screenToFlowPosition, getEdges, getNodes } = useReactFlow();
  const routeOffset = (data?.routeOffset as number) ?? 0;
  const configuredRouteX = data?.routeX as number | undefined;
  const manualBps = (data?.bendpoints as Bendpoint[]) ?? [];
  const route = data?.elkRoute as SignalRoute | undefined;
  const first = route?.points?.[0];
  const last = route?.points?.[route.points.length - 1];
  const useRoute = !!first && !!last &&
    Math.hypot(first.x - sourceX, first.y - sourceY) < 2 &&
    Math.hypot(last.x - targetX, last.y - targetY) < 2;
  const bps: Bendpoint[] = useRoute ? route!.points.slice(1, -1)
    : manualBps.length ? orthogonalize({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, manualBps) : [];
  const [hovered, setHovered] = useState(false);

  const isHighlighted = useStore(state => !!(state.nodeLookup.get(source)?.selected || state.nodeLookup.get(target)?.selected));
  const showLabel = selected || hovered || isHighlighted;
  const edgeStyle = data?.moduleDisabled ? { stroke: '#94a3b8', strokeWidth: 1.4, strokeDasharray: '5 4' } : isHighlighted || selected
    ? { stroke: '#f59e0b', strokeWidth: 2.6 }
    : data?.routingBlocked ? { stroke: '#b45309', strokeWidth: 1.4, strokeDasharray: '5 3' }
    : { stroke: '#475569', strokeWidth: 1.4 };

  const src = { x: sourceX, y: sourceY };
  const tgt = { x: targetX, y: targetY };
  const autoRouteX = configuredRouteX ?? ((sourceX + targetX) / 2 + routeOffset);
  const straight = src.x < tgt.x && Math.abs(src.y - tgt.y) < .05;

  // Track whether a drag actually happened (to avoid conflict with dblclick)
  const dragMovedRef = useRef(false);

  const releaseDrag = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => releaseDrag.current?.(), []);
  const fallback = straight
    ? [src, tgt]
    : [{ ...src }, { x: autoRouteX, y: src.y }, { x: autoRouteX, y: tgt.y }, { ...tgt }];
  const setBps = (next: Bendpoint[]) => {
    if (!actions) return;
    const edges = getEdges();
    const edge = edges.find(item => item.id === id);
    const points = useRoute || bps.length ? edgePoints(src, tgt, bps) : fallback;
    if (edge && canEditSignalRoute(edge, points, edgePoints(src, tgt, next), edges, signalObstacles(getNodes()))) {
      actions.updateBendpoints(id, next);
    }
  };
  const startDrag = (e: React.MouseEvent) => {
    if (e.button !== 0 || !actions) return;
    const edges = getEdges();
    const edge = edges.find(item => item.id === id);
    if (!edge) return;
    releaseDrag.current?.();
    const start = { x: e.clientX, y: e.clientY };
    const origin = screenToFlowPosition(start, { snapToGrid: false });
    const points = useRoute || bps.length ? edgePoints(src, tgt, bps) : fallback;
    const { segIndex } = nearestSegment(points, origin);
    const drag = createSignalSegmentDrag(edge, points, segIndex, edges, signalObstacles(getNodes()));
    if (!drag) return;
    let preview: Map<string, SignalRoute> | undefined;
    dragMovedRef.current = false;

    const onMove = (event: MouseEvent) => {
      const cursor = { x: event.clientX, y: event.clientY };
      if (!dragMovedRef.current && Math.abs(cursor[drag.axis] - start[drag.axis]) < DRAG_THRESHOLD) return;
      dragMovedRef.current = true;
      const delta = screenToFlowPosition(cursor, { snapToGrid: false })[drag.axis] - origin[drag.axis];
      const next = Math.abs(delta) < .05 ? undefined : drag.move(delta);
      if (!next && Math.abs(delta) >= .05) return;
      preview = next;
      actions.previewDraggedRoutes(preview);
    };
    const cleanup = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', finish);
      window.removeEventListener('blur', finish);
      releaseDrag.current = undefined;
    };
    const finish = () => {
      cleanup();
      if (preview) actions.commitDraggedRoutes(preview);
    };
    releaseDrag.current = () => {
      cleanup();
      if (preview) actions.previewDraggedRoutes(undefined);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', finish);
    window.addEventListener('blur', finish);
  };

  const addBp = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (dragMovedRef.current) { dragMovedRef.current = false; return; }
    const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const pts = useRoute || bps.length ? edgePoints(src, tgt, bps) : fallback;
    const { segIndex, point } = nearestSegment(pts, p);
    const next = pts.slice(1, -1);
    next.splice(segIndex, 0, point);
    setBps(next);
  };

  const hitPathProps = {
    className: 'bp-add-hit',
    fill: 'none',
    stroke: 'transparent',
    strokeWidth: 14,
    onDoubleClick: addBp,
    onMouseDown: startDrag,
    onMouseEnter: () => setHovered(true),
    onMouseLeave: () => setHovered(false),
    style: { cursor: 'crosshair' } as React.CSSProperties,
  };

  if (bps.length === 0 && !useRoute) {
    const branchX = autoRouteX;
    const [path, lx, ly] = straight
      ? [`M ${src.x},${src.y} L ${tgt.x},${tgt.y}`, (src.x + tgt.x) / 2, src.y] as [string, number, number]
      : getSmoothStepPath({
          sourceX, sourceY: src.y, targetX, targetY: tgt.y, sourcePosition, targetPosition,
          centerX: branchX,
          borderRadius: 0,
        });
    // Keep every logical connection visible while routing is pending, during
    // dragging, or when an old layout leaves insufficient routing space.
    return (
      <>
        <path d={path} fill="none" stroke="var(--bg-primary, #f5f7fa)" strokeWidth={4.4} style={{ pointerEvents: 'none' }} />
        <BaseEdge id={id} path={path} interactionWidth={0} labelX={lx} labelY={ly} label={showLabel ? label : undefined}
          labelStyle={{ fill: 'var(--theme-text, #0f172a)', fontSize: 11, fontWeight: 600 }}
          labelBgStyle={{ fill: 'var(--theme-surface, #ffffff)', fillOpacity: 0.94 }}
          labelBgPadding={[4, 3]} labelBgBorderRadius={3}
          markerEnd={markerEnd} style={edgeStyle} />
        <path d={path} {...hitPathProps} />
      </>
    );
  }

  const pts = edgePoints(src, tgt, bps);
  const smoothSteps = useRoute ? route?.smoothSteps : undefined;
  const path = Array.isArray(smoothSteps) && smoothSteps.length
    ? smoothSignalPath(pts, smoothSteps) : polylinePath(pts, 0);
  const mid = polylinePointAt(pts, 0.5);
  return (
    <>
      <path d={path} fill="none" stroke="var(--bg-primary, #f5f7fa)" strokeWidth={4.4} style={{ pointerEvents: 'none' }} />
      <BaseEdge id={id} path={path} interactionWidth={0} labelX={mid.x} labelY={mid.y} label={showLabel ? label : undefined}
        labelStyle={{ fill: 'var(--theme-text, #0f172a)', fontSize: 11, fontWeight: 600 }}
        labelBgStyle={{ fill: 'var(--theme-surface, #ffffff)', fillOpacity: 0.94 }}
        labelBgPadding={[4, 3]} labelBgBorderRadius={3}
        markerEnd={markerEnd} style={edgeStyle} />
      <path d={path} {...hitPathProps} />
      {useRoute && route!.junctions.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r={p.radius ?? 2.3} fill="#334155" style={{ pointerEvents: 'none' }} />
      ))}
      {selected && (
        <BendpointHandles bendpoints={bps}
          onChange={(next) => setBps(orthogonalize(src, tgt, next))}
          onDragEnd={() => actions?.persistBendpoints()} />
      )}
    </>
  );
}
