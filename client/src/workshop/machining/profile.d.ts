export interface Feature {
  id?: number;
  name: string;
  kind: 'mount' | 'array' | 'hole' | 'belt' | 'slot' | 'radial' | 'long';
  x: number;
  y: number;
  d: number;
  l?: number;
  vert?: boolean;
  both?: boolean;
}
export type Point = [number, number];
export interface Plate {
  mat: 0 | 1;
  w: number;
  h: number;
  t: number;
  rho?: number;
  outline: 0 | 1 | 2;
  r: number;
  inset: number;
  poly: Point[];
  features: Feature[];
}
export interface Machining {
  stock: number;
  rho?: number;
  features: Feature[];
}
export interface TubeJob extends Machining {
  dia: number;
  t: number;
  l: number;
  mat: 2 | 3;
}
export type Job = Plate | TubeJob;
export function profile(p: Plate): Point[];
export function cuts(p: Plate): { x: number; y: number; pts: Point[]; f: Feature }[];
export function invalid(p: Job): string;
export function rhoOf(p: Job): number;
export function validValue(key: string, v: number): boolean;
export function validSpec(v: unknown): boolean;
export function extract(p: Job): object;
export function base(): { link: boolean; parts: [Plate, Plate, Plate, TubeJob, TubeJob] };
export const matNames: string[];
