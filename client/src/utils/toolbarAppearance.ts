import type { AppTheme } from './appTheme';

export interface ToolbarAppearance {
  color: string;
  transparency: number;
}

const COLOR_KEY = 'jsbsim-toolbar-color';
const TRANSPARENCY_KEY = 'jsbsim-toolbar-transparency';
const PRESET_APPEARANCE: Record<AppTheme, ToolbarAppearance> = {
  default: { color: '#ffffff', transparency: 28 },
  dark: { color: '#1a2634', transparency: 12 },
  'soft-light': { color: '#e6e7ea', transparency: 0 },
  outdoor: { color: '#eceff3', transparency: 0 },
};

function appearanceKey(key: string, theme: AppTheme): string {
  return theme === 'default' ? key : `${key}-${theme}`;
}

export function getToolbarAppearance(theme: AppTheme): ToolbarAppearance {
  const preset = PRESET_APPEARANCE[theme];
  const storedColor = localStorage.getItem(appearanceKey(COLOR_KEY, theme));
  const storedTransparency = localStorage.getItem(appearanceKey(TRANSPARENCY_KEY, theme));
  const transparency = Number(storedTransparency);
  return {
    color: storedColor && /^#[0-9a-f]{6}$/i.test(storedColor) ? storedColor : preset.color,
    transparency: storedTransparency !== null && Number.isFinite(transparency)
      ? Math.max(0, Math.min(100, transparency)) : preset.transparency,
  };
}

export function saveToolbarAppearance(theme: AppTheme, appearance: ToolbarAppearance): void {
  localStorage.setItem(appearanceKey(COLOR_KEY, theme), appearance.color);
  localStorage.setItem(appearanceKey(TRANSPARENCY_KEY, theme), String(appearance.transparency));
}

export function toolbarBackground({ color, transparency }: ToolbarAppearance): string {
  const red = parseInt(color.slice(1, 3), 16);
  const green = parseInt(color.slice(3, 5), 16);
  const blue = parseInt(color.slice(5, 7), 16);
  return `rgba(${red}, ${green}, ${blue}, ${1 - transparency / 100})`;
}
