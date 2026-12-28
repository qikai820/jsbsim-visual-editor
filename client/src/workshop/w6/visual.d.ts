import type { Group } from 'three';
export interface W6Visual {
  root: Group;
  groups: Map<number, Group>;
  setLeg(legMm: number): void;
  setWheels(radians: (number | null)[]): void;
  setArticulatedPose(joints: number[], legMm: number): void;
  dispose(): void;
}
export function createRobot(): W6Visual;
export function w6Visual(legMm: number, items?: import('../construction').Piece[]): Promise<Record<string, Uint8Array>>;
