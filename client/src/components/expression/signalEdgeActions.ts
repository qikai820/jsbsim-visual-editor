import { createContext } from 'react';
import type { SignalRoute } from '../../utils/signalLayout';
import type { Bendpoint } from '../edges/bendpoints';

// Bridge between SignalEdge (rendered inside ReactFlow) and ModuleExpressionCanvas
// (which owns the controlled edges state). Avoids a SignalEdge <-> Canvas import cycle.
export const SignalEdgeActionsContext = createContext<{
  updateBendpoints: (edgeId: string, bps: Bendpoint[]) => void;
  previewDraggedRoutes: (routes?: ReadonlyMap<string, SignalRoute>) => void;
  commitDraggedRoutes: (routes: ReadonlyMap<string, SignalRoute>) => void;
  persistBendpoints: () => void;
} | null>(null);
