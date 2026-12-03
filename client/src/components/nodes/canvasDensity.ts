import { createContext, useState } from 'react';
import type { ComponentType } from '../../types';

export const densityLabels = { standard: '标准', compact: '紧凑', original: '原样' } as const;
export type CanvasDensity = keyof typeof densityLabels;
export const englishDensityLabels: Record<CanvasDensity, string> = { standard: 'Standard', compact: 'Compact', original: 'Original' };
export const CanvasDensityContext = createContext<CanvasDensity>('standard');
export const RepeatedAircraftTypesContext = createContext<ReadonlySet<ComponentType>>(new Set());

const storageKey = 'jsbsim-canvas-node-density';
export function useCanvasDensity() {
  const [density, setDensity] = useState<CanvasDensity>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved === 'compact' || saved === 'original') return saved;
    } catch { /* Storage can be unavailable in embedded contexts. */ }
    return 'standard';
  });
  function changeDensity(next: CanvasDensity) {
    setDensity(next);
    try { localStorage.setItem(storageKey, next); } catch { /* The choice still applies to this canvas. */ }
  }
  return { density, changeDensity };
}
