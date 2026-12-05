import type { Edge, InternalNode, Node } from '@xyflow/react';
import { solveSignalGraph } from './signalGraphWorker';
import { layoutSignalGraph } from './signalLayout';
import { SIGNAL_ROW_GAP } from './diagramPortGeometry';
import { preferSignalLayout } from './signalLayoutQuality';
import type { LayoutOptions } from 'elkjs/lib/elk-api';

/** Route without moving nodes; synchronous WASM and path refinement stay in a
 * cancellable worker so large graphs cannot freeze the editor. */
export async function routeSignalGraph(
  nodes: Node[], edges: Edge[], getInternalNode: (id: string) => InternalNode | undefined,
  signal?: AbortSignal,
): Promise<Edge[]> {
  const result = await solveSignalGraph(nodes, edges, getInternalNode, { signal });
  return mergeRoutes(edges, result.edges);
}

function mergeRoutes(edges: Edge[], routedEdges: Edge[]) {
  const routes = new Map(routedEdges.map(edge => [edge.id, edge]));
  return edges.map(edge => {
    const routed = routes.get(edge.id);
    return routed ? { ...edge, type: routed.type || edge.type, data: { ...edge.data, ...routed.data } } : edge;
  });
}

const compact: LayoutOptions = {
  'elk.spacing.nodeNode': '34',
  'elk.layered.spacing.nodeNodeBetweenLayers': '68',
  'elk.layered.thoroughness': '16',
  'elk.layered.crossingMinimization.greedySwitch.type': 'TWO_SIDED',
};
const placements: LayoutOptions[] = [
  { ...compact, 'elk.spacing.nodeNode': String(SIGNAL_ROW_GAP), 'elk.layered.nodePlacement.bk.fixedAlignment': 'LEFTUP' },
  { ...compact, 'elk.layered.nodePlacement.bk.fixedAlignment': 'LEFTUP' },
  { ...compact, 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX' },
  { ...compact, 'elk.layered.nodePlacement.bk.fixedAlignment': 'LEFTDOWN', 'elk.randomSeed': '2' },
  { ...compact, 'elk.randomSeed': '3' },
];

/** Compare fully routed alternatives to the original ELK placement. Keep all
 * speculative geometry private until a winner is ready to publish. */
export async function optimizeSignalLayout(
  placed: { nodes: Node[]; edges: Edge[] }, getInternalNode: (id: string) => InternalNode | undefined,
  aspectRatio: number, signal: AbortSignal,
) {
  const start = performance.now();
  const baseline = await solveSignalGraph(placed.nodes, placed.edges, getInternalNode, { signal, measure: true });
  let best = { nodes: placed.nodes, edges: mergeRoutes(placed.edges, baseline.edges) };
  const initialQuality = baseline.quality;
  const edgeCount = placed.edges.filter(edge => !edge.hidden).length;
  if (!initialQuality || !edgeCount) return best;

  let bestQuality = initialQuality;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel, { once: true });
  // Give a dense canvas time for another comparable route. A drag or edit
  // still terminates the active computation immediately.
  const budget = Math.min(60000, Math.max(5000, (performance.now() - start) * 2));
  const timer = setTimeout(cancel, budget);
  const positionKey = (nodes: Node[]) => JSON.stringify(nodes.map(node => [node.position.x, node.position.y]));
  const seen = new Set([positionKey(placed.nodes)]);
  try {
    for (const options of edgeCount === 1 ? placements.slice(0, 1) : placements) {
      const candidate = await layoutSignalGraph(placed.nodes, placed.edges, getInternalNode, aspectRatio, controller.signal, options);
      const key = positionKey(candidate.nodes);
      if (seen.has(key)) continue;
      seen.add(key);
      const result = await solveSignalGraph(candidate.nodes, candidate.edges, getInternalNode, { signal: controller.signal, measure: true });
      if (result.quality && preferSignalLayout(result.quality, bestQuality, initialQuality)) {
        best = { nodes: candidate.nodes, edges: mergeRoutes(candidate.edges, result.edges) };
        bestQuality = result.quality;
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    if (!controller.signal.aborted) console.warn('[signal layout alternative]', error);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
  return best;
}
