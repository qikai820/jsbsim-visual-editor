import { SIGNAL_NODE_CLEARANCE } from './signalClearance';

export const SIGNAL_ENDPOINT_SIZE = { width: 126, height: 24 };
export const SIGNAL_ROW_GAP = 2 * SIGNAL_NODE_CLEARANCE;

// Reserve one row per port on the busier side. The percentage positions are
// relative to the padding box, so exclude the block's two 1px borders.
export function operatorPortHeight(inputs: number, outputs = 1): number {
  const count = Math.max(inputs, outputs);
  return count > 1 ? 2 + count * (SIGNAL_ENDPOINT_SIZE.height + SIGNAL_ROW_GAP) : 48;
}

export function portCenterFraction(index: number, count: number): number {
  return (index + 0.5) / count;
}
