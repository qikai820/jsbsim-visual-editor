import { useEffect, useState } from 'react';
import { useReactFlow, useStore, type Edge, type ReactFlowState } from '@xyflow/react';
import { solveSignalGraph } from './signalGraphWorker';
import type { SignalRoute } from './signalLayout';

// Pan, zoom and selection leave this key unchanged. Include measured handles
// because switching card density or changing an interface can move just a pin.
function geometryKey({ nodeLookup }: ReactFlowState) {
  return JSON.stringify([...nodeLookup.values()].filter(node => !node.hidden && node.type !== 'monitorTap')
    .map(node => [node.id, node.internals.positionAbsolute, node.measured, node.dragging, node.resizing, node.internals.handleBounds]));
}

export function useAircraftRoutes(edges: Edge[]) {
  const geometry = useStore(geometryKey);
  const { getNodes, getInternalNode } = useReactFlow();
  const [routes, setRoutes] = useState<ReadonlyMap<string, SignalRoute>>(() => new Map());
  const topology = JSON.stringify(edges.map(edge =>
    [edge.id, edge.source, edge.sourceHandle, edge.target, edge.targetHandle, edge.hidden, edge.type, edge.data?.bendpoints]));

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const nodes = getNodes().filter(node => !node.hidden && node.type !== 'monitorTap')
        .map(node => {
          const internal = getInternalNode(node.id);
          return { ...node, position: internal?.internals.positionAbsolute ?? node.position,
            measured: internal?.measured ?? node.measured };
        });
      if (!nodes.length || nodes.some(node => node.dragging || node.resizing ||
          !node.measured?.width || !node.measured?.height)) return;
      const ids = new Set(nodes.map(node => node.id));
      const links = edges.filter(edge => !edge.hidden && ids.has(edge.source) && ids.has(edge.target) &&
        ['default', 'smoothstep', 'bendable'].includes(edge.type ?? 'default'));
      if (!links.length) {
        setRoutes(new Map());
        return;
      }
      try {
        const result = await solveSignalGraph(nodes, links, getInternalNode, { signal: controller.signal, aircraft: true });
        if (controller.signal.aborted) return;
        const next = new Map<string, SignalRoute>();
        for (const edge of result.edges) {
          const route = edge.data?.elkRoute as SignalRoute | undefined;
          if (route?.points?.length && !edge.data?.routingBlocked) next.set(edge.id, route);
        }
        setRoutes(next);
      } catch (error) {
        if (!controller.signal.aborted) {
          setRoutes(new Map());
          console.warn('[aircraft routing]', error);
        }
      }
    }, 90);
    return () => { clearTimeout(timer); controller.abort(); };
    // Edge selection and custom labels do not change routing topology.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geometry, topology, getNodes, getInternalNode]);

  return routes;
}
