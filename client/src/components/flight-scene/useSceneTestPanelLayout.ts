import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';

const STORAGE_KEY = 'jsbsim-scene-flight-test-layout-v1';
const MARGIN = 8;
const RAIL_SPACE = 65;
const MIN_WIDTH = 204;
const DEFAULT_WIDTH = 240;
const AUTO_MAX_HEIGHT = 440;
const MIN_DETAILS_SPACE = 64;
const ARROWS: Partial<Record<string, [number, number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

type Layout = { left: number; top: number; width: number; compactHeight?: number; detailsHeight?: number };
type PanelRect = { left: number; top: number; width: number; height: number };
type PanelBounds = { width: number; height: number; panelHeight: number; summaryHeight: number };
type GestureMode = 'move' | 'resize';
type Gesture = { mode: GestureMode; id: number; x: number; y: number; scale: number; start: PanelRect; next?: Layout };

function readLayout(): Layout | null {
  try {
    const { left, top, width, compactHeight, detailsHeight, height } = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') ?? {};
    if (![left, top, width].every(Number.isFinite)) return null;
    return {
      left, top, width,
      compactHeight: Number.isFinite(compactHeight) ? compactHeight : undefined,
      // The old panel used one height for both views. Apply it to details so the compact view can size to its content.
      detailsHeight: Number.isFinite(detailsHeight) ? detailsHeight : Number.isFinite(height) ? height : undefined,
    };
  } catch { /* Use the default layout if storage is unavailable. */ }
  return null;
}

function saveLayout(layout: Layout) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(layout)); } catch { /* Keep the layout in memory. */ }
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
const leftEdge = (viewportWidth: number) => clamp(viewportWidth - MIN_WIDTH - MARGIN, MARGIN, RAIL_SPACE);

export function useSceneTestPanelLayout(hidden: boolean, expanded: boolean) {
  const panelRef = useRef<HTMLElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [layout, setLayout] = useState(readLayout);
  const [bounds, setBounds] = useState<PanelBounds | null>(null);
  const heightKey = expanded ? 'detailsHeight' : 'compactHeight';
  const preferredHeight = layout?.[heightKey];
  const detailsSpace = expanded ? MIN_DETAILS_SPACE : 0;

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const summary = summaryRef.current;
    const viewport = panel?.parentElement;
    if (hidden || !panel || !viewport || !summary) return;
    const measure = () => {
      const next = { width: viewport.clientWidth, height: viewport.clientHeight, panelHeight: panel.offsetHeight,
        summaryHeight: summary.offsetHeight + panel.offsetHeight - panel.clientHeight };
      setBounds(current => current?.width === next.width && current.height === next.height &&
        current.panelHeight === next.panelHeight && current.summaryHeight === next.summaryHeight ? current : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(panel);
    observer.observe(summary);
    return () => { observer.disconnect(); gesture.current = null; };
  }, [hidden]);

  let style: CSSProperties | undefined;
  if (bounds) {
    const minLeft = leftEdge(bounds.width);
    const width = clamp(layout?.width ?? DEFAULT_WIDTH, MIN_WIDTH, Math.max(0, bounds.width - minLeft - MARGIN));
    const heightLimit = Math.max(0, bounds.height - 2 * MARGIN);
    const height = preferredHeight === undefined ? undefined : clamp(preferredHeight, bounds.summaryHeight + detailsSpace, heightLimit);
    const maxHeight = height ?? Math.min(AUTO_MAX_HEIGHT, heightLimit);
    style = {
      width, height, maxHeight,
      left: clamp(layout?.left ?? minLeft, minLeft, bounds.width - width - MARGIN),
      top: clamp(layout?.top ?? (bounds.width <= 850 ? 98 : 55), MARGIN,
        Math.max(MARGIN, bounds.height - Math.min(height ?? bounds.panelHeight, maxHeight) - MARGIN)),
    };
  }

  function panelRect(): PanelRect | undefined {
    const panel = panelRef.current;
    if (panel) return { left: panel.offsetLeft, top: panel.offsetTop, width: panel.offsetWidth, height: panel.offsetHeight };
  }

  function adjust(mode: GestureMode, start: PanelRect, dx: number, dy: number): Layout | undefined {
    const viewport = panelRef.current?.parentElement;
    if (!viewport) return;
    const right = viewport.clientWidth - MARGIN;
    const bottom = viewport.clientHeight - MARGIN;
    if (mode === 'move') return {
      ...layout, width: start.width,
      left: clamp(start.left + dx, leftEdge(viewport.clientWidth), right - start.width),
      top: clamp(start.top + dy, MARGIN, Math.max(MARGIN, bottom - start.height)),
    };
    return {
      ...layout, left: start.left, top: start.top,
      width: clamp(start.width + dx, MIN_WIDTH, right - start.left),
      [heightKey]: clamp(start.height + dy, (bounds?.summaryHeight ?? 0) + detailsSpace, bottom - start.top),
    };
  }

  function handle(mode: GestureMode) {
    const onPointerDown = (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0 || !event.isPrimary || gesture.current ||
        (mode === 'move' && (event.target as Element).closest('button'))) return;
      const start = panelRect();
      const viewport = panelRef.current?.parentElement;
      if (!start || !viewport) return;
      const scale = viewport.getBoundingClientRect().width / viewport.offsetWidth || 1;
      event.preventDefault();
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      gesture.current = { mode, id: event.pointerId, x: event.clientX, y: event.clientY, scale, start };
    };
    const onPointerMove = (event: PointerEvent<HTMLElement>) => {
      const current = gesture.current;
      if (!current || current.id !== event.pointerId) return;
      const dx = (event.clientX - current.x) / current.scale;
      const dy = (event.clientY - current.y) / current.scale;
      if (!current.next && Math.hypot(dx, dy) < 2) return;
      current.next = adjust(current.mode, current.start, dx, dy);
      if (current.next) setLayout(current.next);
    };
    const finish = (event: PointerEvent<HTMLElement>) => {
      const current = gesture.current;
      if (current?.id !== event.pointerId) return;
      gesture.current = null;
      if (current.next) saveLayout(current.next);
    };
    const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
      if (event.target !== event.currentTarget) return;
      const distance = event.shiftKey ? 24 : 8;
      const direction = ARROWS[event.key];
      const start = panelRect();
      if (!direction || !start) return;
      event.preventDefault();
      event.stopPropagation();
      const next = adjust(mode, start, direction[0] * distance, direction[1] * distance);
      if (next) { setLayout(next); saveLayout(next); }
    };
    return { onPointerDown, onPointerMove, onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish, onKeyDown };
  }

  return { panelRef, summaryRef, style, moveHandle: handle('move'), resizeHandle: handle('resize') };
}
