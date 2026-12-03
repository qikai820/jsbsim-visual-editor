import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './StatusPopover.css';

export default function StatusPopover({ anchor, label, wide, children, onClose, onEscape }: {
  anchor: HTMLElement; label: string; wide?: boolean; children: ReactNode; onClose: () => void; onEscape: () => void;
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
      el.style.top = top + 'px';
      el.style.left = Math.max(4,Math.min(trigger.left / zoom,window.innerWidth / zoom - el.offsetWidth - 4)) + 'px';
      el.style.maxHeight = Math.max(40,window.innerHeight / zoom - top - 5) + 'px';
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(anchor); observer.observe(el);
    const bar = anchor.closest('.toolbar'); if (bar) observer.observe(bar);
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
  },[anchor]);
  const previousLabel = useRef(label);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.scrollTop = 0;
    if (previousLabel.current === '状态曲线') el.querySelector<HTMLButtonElement>('.status-curve-link')?.focus({preventScroll:true});
    previousLabel.current = label;
  },[label]);
  return createPortal(<div ref={ref} role="region" onPointerDown={event => event.stopPropagation()} aria-label={label} id="board-status-popover"
    className={'board-status-popover'+(wide?' wide':'')}>{children}</div>,document.body);
}
