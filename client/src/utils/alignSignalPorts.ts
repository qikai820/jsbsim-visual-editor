import { Position, type Edge, type InternalNode, type NodeChange, type XYPosition } from '@xyflow/react';

const SNAP_PIXELS = 8;
const MAX_SNAP_DISTANCE = 12;

function portPosition(node: InternalNode | undefined, side: 'source' | 'target',
  id: string | null | undefined, proposed?: XYPosition) {
  if (!node || node.hidden) return;
  const handle = node.internals.handleBounds?.[side]?.find(port => !id || port.id === id);
  const outgoing = side === 'source';
  if (handle?.position !== (outgoing ? Position.Right : Position.Left)) return;
  const origin = node.internals.positionAbsolute;
  return {
    x: origin.x + (proposed ? proposed.x - node.position.x : 0) + handle.x + (outgoing ? handle.width : 0),
    y: origin.y + (proposed ? proposed.y - node.position.y : 0) + handle.y + handle.height / 2,
  };
}

/** Align a dragged group to a connected, stationary port with one translation. */
export function alignSignalPorts(changes: NodeChange[], edges: Edge[],
  getInternalNode: (id: string) => InternalNode | undefined, zoom: number): NodeChange[] {
  const moving = new Map<string, XYPosition>();
  for (const change of changes) {
    if (change.type === 'position' && change.position && typeof change.dragging === 'boolean') {
      moving.set(change.id, change.position);
    }
  }
  if (!moving.size) return changes;

  let distance = Math.min(MAX_SNAP_DISTANCE, SNAP_PIXELS / zoom);
  let offsetY = 0;
  for (const edge of edges) {
    if (edge.type !== 'signal' || edge.hidden || (edge.data?.bendpoints as XYPosition[] | undefined)?.length) continue;
    const sourceMove = moving.get(edge.source), targetMove = moving.get(edge.target);
    if (!!sourceMove === !!targetMove) continue;
    const source = portPosition(getInternalNode(edge.source), 'source', edge.sourceHandle, sourceMove);
    const target = portPosition(getInternalNode(edge.target), 'target', edge.targetHandle, targetMove);
    if (!source || !target || source.x >= target.x) continue;
    const delta = sourceMove ? target.y - source.y : source.y - target.y;
    if (Math.abs(delta) >= distance) continue;
    distance = Math.abs(delta);
    offsetY = delta;
  }
  if (!offsetY) return changes;

  return changes.map(change => change.type === 'position' && change.position && moving.has(change.id)
    ? { ...change, position: { x: change.position.x, y: change.position.y + offsetY } } : change);
}
