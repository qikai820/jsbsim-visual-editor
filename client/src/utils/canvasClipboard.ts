import { invoke } from '@tauri-apps/api/core';
import type { Edge, Node, ReactFlowInstance, XYPosition } from '@xyflow/react';
import { isTauri } from './tauriApi';

type CanvasKind = 'aircraft' | 'signal' | 'aerodynamics';

export interface CanvasClipboardCommands {
  copy: () => string | null;
  paste: (text: string) => void;
}

const format = 'jsbsim-canvas/1';

interface CanvasFragment {
  nodes: Node[];
  edges: Edge[];
  settings?: Record<string, unknown>;
}

export function serializeCanvasFragment(kind: CanvasKind, nodes: Node[], edges: Edge[], settings?: CanvasFragment['settings']): string | null {
  if (!nodes.length) return null;
  const ids = new Set(nodes.map(node => node.id));
  return JSON.stringify({ format, kind, settings,
    nodes: nodes.map(({ id, type, position, data, width, height, measured }) => ({ id, type, position, data, width, height, measured })),
    edges: edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)).map(({ selected, ...edge }) => edge),
  });
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function point(value: unknown): value is XYPosition {
  return record(value) && Number.isFinite(value.x) && Number.isFinite(value.y);
}

export function parseCanvasFragment(text: string, kind: CanvasKind): CanvasFragment | null {
  try {
    const value = JSON.parse(text);
    if (value?.format !== format || value.kind !== kind || !Array.isArray(value.nodes) ||
        !Array.isArray(value.edges) || !value.nodes.length) return null;
    const ids = new Set<string>();
    const nodes: Node[] = [];
    for (const node of value.nodes) {
      if (!record(node) || typeof node.id !== 'string' || ids.has(node.id) || !point(node.position) ||
          !record(node.data) || typeof node.type !== 'string') return null;
      ids.add(node.id);
      nodes.push({ id: node.id, type: node.type, data: node.data, position: node.position,
        ...(typeof node.width === 'number' && node.width > 0 && { width: node.width }),
        ...(typeof node.height === 'number' && node.height > 0 && { height: node.height }),
        ...(record(node.measured) && typeof node.measured.width === 'number' && typeof node.measured.height === 'number' &&
          { measured: { width: node.measured.width, height: node.measured.height } }),
      });
    }
    const edges = value.edges.filter((edge: Edge) => edge && typeof edge.id === 'string' &&
      ids.has(edge.source) && ids.has(edge.target));
    return { nodes, edges, settings: record(value.settings) ? value.settings : undefined };
  } catch { return null; }
}

export function canvasSelection<T extends Node>(nodes: T[], selectedNodeId: string | null): T[] {
  const selected = nodes.filter(node => node.selected && !node.hidden);
  return selected.length ? selected : nodes.filter(node => node.id === selectedNodeId && !node.hidden);
}

export function translatePoint(point: XYPosition, offset: XYPosition): XYPosition {
  return { ...point, x: point.x + offset.x, y: point.y + offset.y };
}

export function pasteOffset(nodes: Node[], existing: Node[], view: Pick<ReactFlowInstance, 'screenToFlowPosition'> | null,
  wrapper: HTMLElement | null): XYPosition {
  const left = Math.min(...nodes.map(node => node.position.x));
  const top = Math.min(...nodes.map(node => node.position.y));
  let offset = { x: 35, y: 35 };
  if (view && wrapper) {
    const bounds = wrapper.getBoundingClientRect();
    const start = view.screenToFlowPosition({ x: bounds.left + 30, y: bounds.top + 60 }, { snapToGrid: false });
    const end = view.screenToFlowPosition({ x: bounds.right - 30, y: bounds.bottom - 30 }, { snapToGrid: false });
    if (left + 35 < start.x || left + 35 > end.x || top + 35 < start.y || top + 35 > end.y) {
      offset = { x: start.x + (end.x - start.x) / 4 - left, y: start.y + (end.y - start.y) / 4 - top };
    }
  }
  const box = (node: Node) => ({ ...node.position,
    right: node.position.x + (node.measured?.width || node.width || 120),
    bottom: node.position.y + (node.measured?.height || node.height || 64),
  });
  const occupied = existing.filter(node => !node.hidden).map(box);
  const group = nodes.map(box);
  const gap = 24;
  if (occupied.some(a => group.some(b => a.x < b.right + offset.x + gap && b.x + offset.x < a.right + gap &&
      a.y < b.bottom + offset.y + gap && b.y + offset.y < a.bottom + gap))) {
    const right = Math.max(...occupied.map(b => b.right)) + gap - left;
    const below = Math.max(...occupied.map(b => b.bottom)) + gap - top;
    offset = Math.abs(right - offset.x) < Math.abs(below - offset.y)
      ? { x: right, y: offset.y } : { x: offset.x, y: below };
  }
  return offset;
}

export function translateEdgeData(data: Edge['data'], offset: XYPosition): Edge['data'] {
  if (!data) return data;
  const result = { ...data };
  if (Array.isArray(result.bendpoints)) result.bendpoints = result.bendpoints.filter(point).map(p => translatePoint(p, offset));
  if (typeof result.routeX === 'number') result.routeX += offset.x;
  if (record(result.elkRoute) && Array.isArray(result.elkRoute.points) && Array.isArray(result.elkRoute.junctions)) {
    result.elkRoute = { ...result.elkRoute,
      points: result.elkRoute.points.filter(point).map(p => translatePoint(p, offset)),
      junctions: result.elkRoute.junctions.filter(point).map(p => translatePoint(p, offset)),
    };
  }
  return result;
}

export const readCanvasClipboard = async (): Promise<string> => isTauri
  ? invoke('plugin:clipboard-manager|read_text') : navigator.clipboard.readText();

export const writeCanvasClipboard = async (text: string): Promise<void> => isTauri
  ? invoke('plugin:clipboard-manager|write_text', { text }) : navigator.clipboard.writeText(text);
