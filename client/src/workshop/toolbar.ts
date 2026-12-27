import type { Project } from './project';
// Shared with the standalone workshop. Messages carry identifiers, never HTML or SVG.
export const toolbarIcons = {
  cube: 'M12 2 3 7v10l9 5 9-5V7L12 2M3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  dual: 'M9 4H3v16h6M15 4h6v16h-6M12 3v18',
  plane:
    'M3 3l18 18M21 3 3 21M7 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M21 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M7 19a2 2 0 1 1-4 0 2 2 0 1 1 4 0M21 19a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  play: 'M6 3v18l14-9z',
  pause: 'M5 4h4v16H5zM15 4h4v16h-4z',
  stop: 'M5 5h14v14H5z',
  reset: 'M3 11a9 9 0 1 1 2 7M3 4v7h7',
  library: 'M3 4h18v16H3zM9 4v16M5.5 8h1m-1 4h1',
  parameters: 'M3 6h5m4 0h9M3 18h11m4 0h3M8 3h4v6H8zM14 15h4v6h-4z',
  catalog: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
};

export const workshopViews = [
  ['work', 'cube', '组装车间', 'Workshop'],
  ['dual', 'dual', '双屏联动', 'Split view'],
  ['solo', 'plane', '飞行预览', 'Flight preview'],
] as const;

const moduleViews = [
  ['work', 'cube', '组装车间', 'Workshop'],
  ['dual', 'dual', '分解视图', 'Exploded view'],
  ['solo', 'plane', '整机预览', 'Preview'],
] as const;

export function projectViews(project: Project) {
  if (project === 'quad') return workshopViews;
  if (project === 'arm' || project === 'f450') return [moduleViews[0], moduleViews[2]] as const;
  return moduleViews;
}

export const demoActions = {
  replay: ['play', '飞行回放', 'Replay'],
  return: ['stop', '查看装配', 'Assembly'],
  assemble: ['play', '分步装配', 'Assembly steps'],
  finish: ['stop', '结束分步', 'Finish steps'],
  tilt: ['play', '倾转演示', 'Tilt demo'],
  demo: ['play', '动作演示', 'Play demo'],
  grasp: ['play', '抓取演示', 'Grasp demo'],
  resume: ['play', '继续演示', 'Resume'],
  pause: ['pause', '暂停演示', 'Pause'],
  stop: ['stop', '停止演示', 'Stop'],
} as const;

export type WorkshopView = (typeof workshopViews)[number][0];
export const workshopButtons = ['library-drawer', 'review', 'openCat', 'reset', 'play'] as const;
export type WorkshopCommand = WorkshopView | { project: Project } | (typeof workshopButtons)[number];
export type SyncStatus = 'pending' | 'ok' | 'error';
export interface WorkshopToolbarState {
  view: WorkshopView;
  project: Project;
  playDisabled?: boolean;
  action: keyof typeof demoActions;
  sync: SyncStatus;
  message: string;
  modal: boolean;
  drawer: boolean;
}

export function workshopOrigin(origin: string) {
  return origin === location.origin || (location.protocol === 'tauri:' && origin === 'null');
}
export const targetOrigin = location.protocol === 'tauri:' ? '*' : location.origin;
