import { useSyncExternalStore } from 'react';

export type Language = 'zh-CN' | 'en-US';
const STORAGE_KEY = 'jsbsim-language';
const listeners = new Set<() => void>();

function initialLanguage(): Language {
  if (typeof window === 'undefined') return 'zh-CN';
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === 'zh-CN' || saved === 'en-US') return saved;
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}

let currentLanguage = initialLanguage();

function applyLanguage(language: Language) {
  if (currentLanguage === language) return;
  currentLanguage = language;
  if (typeof document !== 'undefined') document.documentElement.lang = language;
  listeners.forEach(listener => listener());
}

export function setLanguage(language: Language) {
  if (typeof window !== 'undefined') localStorage.setItem(STORAGE_KEY, language);
  applyLanguage(language);
}

export function getLanguage(): Language {
  return currentLanguage;
}

export function uiText(zh: string, en: string, ...values: unknown[]): string {
  const text = currentLanguage === 'zh-CN' ? zh : en;
  return values.length ? text.replace(/\{(\d+)\}/g, (placeholder, index) =>
    Number(index) < values.length ? String(values[Number(index)]) : placeholder) : text;
}

function subscribe(callback: () => void) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

export function useLanguage() {
  const language = useSyncExternalStore(subscribe, getLanguage, getLanguage);
  return { language, setLanguage, isZh: language === 'zh-CN' };
}

if (typeof window !== 'undefined') {
  document.documentElement.lang = currentLanguage;
  window.addEventListener('storage', event => {
    if (event.key === STORAGE_KEY && (event.newValue === 'zh-CN' || event.newValue === 'en-US')) {
      applyLanguage(event.newValue);
    }
  });
}
