import type { Group, Object3D, Mesh } from 'three';
type Part = import('three').MeshStandardMaterial;
type Parent = Object3D;
export function workshopParts(): Record<'black' | 'dark' | 'slate' | 'silver' | 'white' | 'red' | 'orange' | 'blue' | 'gold' | 'tire' | 'ice' | 'carbon', Part> & {
  group(p: Parent, x?: number, y?: number, z?: number): Group;
  box(p: Parent, m: Part, x: number, y: number, z: number, w: number, h: number, d: number, bevel?: number): Mesh;
  cyl(p: Parent, m: Part, x: number, y: number, z: number, r: number, h: number, rt?: number, n?: number): Mesh;
  rod(p: Parent, m: Part, a: number[], b: number[], r: number): Mesh;
  wire(p: Parent, m: Part, path: number[][], r: number): void;
  bolt(p: Parent, x: number, y: number, z: number, r?: number): void;
  motor(p: Parent): Group;
  prop(p: Parent): Group;
  battery(p: Parent): Group;
  esc(p: Parent): Group;
};
export function addVisualMembers(parent:Object3D, items: import('./construction').Piece[], scale:number, height?: number):void;
export function memberMeshes(parent: Object3D): {
  members: Map<number, Group>;
  fitMembers(design: import('./construction').Frame): void;
};
export interface WorkshopRig {
  mounts: Group[];
  place(
    offsets: import('./assembly').Offset[],
    mm: number,
    standalone: boolean,
    booms?: import('./structure').Boom[],
    gear?: import('./landingGear').LandingGear,
    frame?: import('./construction').Frame,
  ): void;
  plane: Group;
  rings: Mesh[];
  motors: Group[];
  props: Group[];
  black: Mesh['material'];
  orange: Mesh['material'];
  mount(standalone: boolean): void;
  resizeArm(mm: number): void;
  resizeProps(diameter: number): void;
  articulate(
    yaw: number,
    pitch: number,
    bend: number,
    leftMm: number,
    rightMm: number,
    standalone: boolean,
  ): void;
}
export function createWorkshopRig(root: Object3D): WorkshopRig;
