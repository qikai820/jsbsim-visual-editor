import { useSyncExternalStore } from 'react';

export const APP_THEMES = ['default', 'dark', 'soft-light', 'outdoor'] as const;
export type AppTheme = typeof APP_THEMES[number];

const THEME_KEY = 'jsbsim-app-theme';
const listeners = new Set<() => void>();
let currentTheme: AppTheme = 'default';

function applyTheme(value: string | null): void {
  const theme = APP_THEMES.find(option => option === value) ?? 'default';
  document.documentElement.dataset.theme = theme;
  if (currentTheme === theme) return;
  currentTheme = theme;
  listeners.forEach(listener => listener());
}

export function setAppTheme(theme: AppTheme): void {
  applyTheme(theme);
  localStorage.setItem(THEME_KEY, theme);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAppTheme(): AppTheme {
  return useSyncExternalStore(subscribe, () => currentTheme);
}

if (typeof window !== 'undefined') {
  applyTheme(localStorage.getItem(THEME_KEY));
  window.addEventListener('storage', event => {
    if (event.storageArea === localStorage && (event.key === THEME_KEY || event.key === null)) {
      applyTheme(localStorage.getItem(THEME_KEY));
    }
  });
}
