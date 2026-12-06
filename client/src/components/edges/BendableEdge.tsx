import {
  BaseEdge, getSmoothStepPath, useReactFlow, type EdgeProps,
} from '@xyflow/react';
import { useFlowStore } from '../../store/flowStore';
import BendpointHandles from './BendpointHandles';
import type { SignalRoute } from '../../utils/signalLayout';
import {
  edgePoints, polylinePath, polylinePointAt, nearestSegment, type Bendpoint,
} from './bendpoints';

// Manual waypoints belong to the project. Automatic paths are display data
// computed from the current card positions and measured port coordinates.
export default function BendableEdge({
  id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition,
  data, selected, label, markerEnd, markerStart, style,
}: EdgeProps) {
  const updateEdgeData = useFlowStore(s => s.updateEdgeData);
  const { screenToFlowPosition } = useReactFlow();
  const bps = (data?.bendpoints as Bendpoint[] | undefined) ?? [];
  const setBps = (next: Bendpoint[]) => updateEdgeData(id, { bendpoints: next });
  const start = { x: sourceX, y: sourceY };
  const end = { x: targetX, y: targetY };
  const route = (data?.aircraftRoute as SignalRoute | undefined)?.points;
  const matches = (a: Bendpoint, b: Bendpoint) => Math.hypot(a.x - b.x, a.y - b.y) < .25;
  const automatic = route && matches(route[0], start) && matches(route[route.length - 1], end);
  const points = bps.length ? edgePoints(start, end, bps) : automatic ? route : undefined;
  const middle = points && polylinePointAt(points, .5);
  const [path, labelX, labelY] = points && middle
    ? [polylinePath(points, bps.length ? 10 : 3), middle.x, middle.y]
    : getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const edgeStyle = selected ? { ...style, strokeWidth: 2.8, opacity: 1 } : style;

  const addBp = (event: React.MouseEvent) => {
    event.stopPropagation();
    const cursor = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const { segIndex, point } = nearestSegment(points ?? [start, end], cursor);
    const next = points?.slice(1, -1) ?? [];
    next.splice(segIndex, 0, points ? point : cursor);
    setBps(next);
  };
  return (
    <>
      <path d={path} className="aircraft-wire-halo" fill="none" stroke="var(--bg-primary, #f5f7fa)"
        strokeWidth={Number(edgeStyle?.strokeWidth ?? 1.75) + 2.6} opacity={edgeStyle?.opacity}
        pointerEvents="none" />
      <BaseEdge id={id} style={edgeStyle} path={path} labelX={labelX} labelY={labelY} label={label}
        markerEnd={markerEnd} markerStart={markerStart} interactionWidth={0} />
      <path d={path} className="bp-add-hit" fill="none" stroke="transparent" strokeWidth={14}
        onDoubleClick={data?.propertyPaths ? undefined : addBp} />
      {selected && bps.length > 0 && <BendpointHandles bendpoints={bps} onChange={setBps} />}
    </>
  );
}
