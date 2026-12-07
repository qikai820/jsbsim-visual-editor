import { SIGNAL_NODE_CLEARANCE } from './signalClearance';

export const SIGNAL_ENDPOINT_HEIGHT = 24;
export const SIGNAL_ENDPOINT_MIN_WIDTH = 44;
export const SIGNAL_ENDPOINT_MAX_WIDTH = 240;
export const SIGNAL_ROW_GAP = 2 * SIGNAL_NODE_CLEARANCE;

export function signalEndpointLabel(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1) || name || '—';
}

/** Width for provisional layout, before React Flow measures the rendered label. */
export function estimateSignalEndpointSize(name: string): { width: number; height: number } {
  const label = signalEndpointLabel(name);
  const textWidth = /^[\x00-\x7f]*$/.test(label) ? label.length * 7 : Array.from(label).length * 12;
  const width = Math.min(SIGNAL_ENDPOINT_MAX_WIDTH, Math.max(SIGNAL_ENDPOINT_MIN_WIDTH, textWidth + 20));
  return { width, height: SIGNAL_ENDPOINT_HEIGHT };
}

// Reserve one row per port on the busier side. The percentage positions are
// relative to the padding box, so exclude the block's two 1px borders.
export function operatorPortHeight(inputs: number, outputs = 1): number {
  const count = Math.max(inputs, outputs);
  return count > 1 ? 2 + count * (SIGNAL_ENDPOINT_HEIGHT + SIGNAL_ROW_GAP) : 48;
}

export function portCenterFraction(index: number, count: number): number {
  return (index + 0.5) / count;
}
