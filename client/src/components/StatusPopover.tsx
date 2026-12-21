import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './StatusPopover.css';

export default function StatusPopover({ anchor, label, wide, id = 'board-status-popover', align = 'start', children, onClose, onEscape }: {
  anchor: HTMLElement; label: string; wide?: boolean; id?: string; align?: 'start' | 'end';
  children: ReactNode; onClose: () => void; onEscape: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const actions = useRef({onClose,onEscape});
  actions.current = {onClose,onEscape};
  useLayoutEffect(() => {
    const el = ref.current!;
    const position = () => {
      const trigger = anchor.getBoundingClientRect();
      if (!trigger.width || !trigger.height) { actions.current.onClose(); return; }
      const zoom = el.getBoundingClientRect().width / el.offsetWidth || 1;
      const top = (anchor.closest('.toolbar')?.getBoundingClientRect().bottom ?? trigger.bottom) / zoom + 4;
      const left = align === 'end' ? trigger.right / zoom - el.offsetWidth : trigger.left / zoom;
      el.style.top = top + 'px';
      el.style.left = Math.max(4,Math.min(left,window.innerWidth / zoom - el.offsetWidth - 4)) + 'px';
      el.style.maxHeight = Math.max(40,window.innerHeight / zoom - top - 5) + 'px';
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(anchor); observer.observe(el);
    const bar = anchor.closest('.toolbar'); if (bar) observer.observe(bar);
    if (align === 'end' && anchor.parentElement) observer.observe(anchor.parentElement);
    const outside = (event: PointerEvent) => {
      const node = event.target as Node;
      if (!el.contains(node) && !anchor.contains(node)) actions.current.onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); actions.current.onEscape(); }
    };
    window.addEventListener('resize',position);document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',key,true);
    return () => {observer.disconnect();window.removeEventListener('resize',position);document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',key,true);};
  },[anchor, align]);
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
  },[label]);
  return createPortal(<div ref={ref} role="region" onPointerDown={event => event.stopPropagation()} aria-label={label} id={id}
    className={'board-status-popover'+(wide?' wide':'')}>{children}</div>,document.body);
}
