import type { modelSync } from './sync';
import type { partMap } from './partMap';
import type { WorkshopToolbarState, WorkshopView } from './toolbar';

export interface Workspace {
  signal: AbortSignal;
  catalog: { library: { findParts(query:string, kind?:string): unknown[] } };
  members: FreeAssembly;
  state: WorkshopToolbarState;
  demo: (action: WorkshopToolbarState['action'], disabled?: boolean) => void;
  setView: (view: WorkshopView) => void;
  modelPanel: (model: string, prefix: string, mapId: string) => void;
  mapping: ReturnType<typeof partMap>;
  sync: ReturnType<typeof modelSync>;
  selectBottom: (index: number) => void;
  showTree: (visible: boolean) => void;
  toolbar: () => void;
}

export interface FreeAssembly {
  root: import('three').Group;
  readonly items: import('./construction').Piece[];
  readonly kg: number;
  readonly dragging: boolean;
  installedParts(): { id: string; label: string; kind: string; specification: string; installed: boolean }[];
  load(items?: import('./construction').Piece[]): void;
  bind(
    parent: import('three').Object3D,
    camera: import('three').Camera,
    draw: () => void,
    scale?: number,
  ): (() => void) | undefined;
  bindCanvas(canvas: HTMLCanvasElement): () => void;
  overlay(): void;
  pick(ray: import('three').Raycaster, distance?: number): boolean;
  leave(): void;
}
