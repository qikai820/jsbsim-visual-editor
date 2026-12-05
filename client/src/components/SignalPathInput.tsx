import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useSignalIndex } from '../hooks/useSignalIndex';
import './signalPathInput.css';

interface Props {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  style?: CSSProperties;
  className?: string;
  title?: string;
  inputLabel?: string;
  multiple?: boolean;
  readOnly?: boolean;
}

export default function SignalPathInput({ value, onChange, placeholder, style, className, title, inputLabel, multiple, readOnly }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0, width: 360 });

  const placeMenu = useCallback(() => {
    const rect = root.current?.getBoundingClientRect();
    if (!rect) return;
    const position = {
      top: Math.min(rect.bottom + 4, window.innerHeight - 330),
      left: Math.min(rect.left, Math.max(8, window.innerWidth - 490)),
      width: Math.max(280, Math.min(480, window.innerWidth - 16)),
    };
    setMenuPosition(previous => previous.top === position.top && previous.left === position.left &&
      previous.width === position.width ? previous : position);
  }, []);

  useEffect(() => {
    if (!open) return;
    let frame: number | null = null;
    const schedulePlacement = (event: Event) => {
      if (event.type === 'scroll' && event.target instanceof Node && menu.current?.contains(event.target)) return;
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        placeMenu();
      });
    };
    const closeOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as globalThis.Node) &&
          !menu.current?.contains(event.target as globalThis.Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    window.addEventListener('resize', schedulePlacement);
    window.addEventListener('scroll', schedulePlacement, { capture: true, passive: true });
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      window.removeEventListener('resize', schedulePlacement);
      window.removeEventListener('scroll', schedulePlacement, true);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [open, placeMenu]);

  const choose = (path: string) => {
    if (multiple) {
      const cursor = input.current?.selectionStart ?? value.length;
      const before = value.slice(0, cursor);
      const after = value.slice(cursor);
      const start = before.lastIndexOf(',') + 1;
      const end = after.indexOf(',');
      const suffix = end < 0 ? '' : after.slice(end);
      onChange(`${before.slice(0, start)}${start ? ' ' : ''}${path}${suffix}`);
    } else onChange(path);
    setOpen(false);
    input.current?.focus();
  };

  return <div className={`signal-path-input ${className || ''}`} ref={root} style={style}>
    <input ref={input} type="text" value={value ?? ''} aria-label={inputLabel} title={title} placeholder={placeholder}
      readOnly={readOnly} onChange={event => onChange(event.target.value)}
      onKeyDown={event => { if (event.key === 'Escape') setOpen(false); }} />
    {!readOnly && <button type="button" className="signal-path-trigger" title="从全局信号索引选择"
      aria-label="选择信号" aria-expanded={open} onClick={() => { placeMenu(); setOpen(!open); }}>⌕</button>}
    {open && createPortal(<SignalPathMenu menu={menu} position={menuPosition} onChoose={choose} />, document.body)}
  </div>;
}

function SignalPathMenu({ menu, position, onChoose }: {
  menu: RefObject<HTMLDivElement>;
  position: { top: number; left: number; width: number };
  onChoose: (path: string) => void;
}) {
  const signals = useSignalIndex();
  const [query, setQuery] = useState('');
  const search = query.toLowerCase();
  const visible = useMemo(() => signals.filter(signal => signal.path.toLowerCase().includes(search)).slice(0, 100), [signals, search]);
  return <div ref={menu} className="signal-path-menu" role="dialog" aria-label="全局信号索引" style={position}>
    <input autoFocus type="search" value={query} placeholder="搜索当前工程和已发现信号"
      onChange={event => setQuery(event.target.value)} />
    <div className="signal-path-count">{signals.length} 条信号 · 可继续手动填写</div>
    <div className="signal-path-results">
      {visible.map(signal => <button type="button" key={signal.path} title={signal.origins.map(origin => `${origin.source} · ${origin.kind}`).join('\n')}
        onClick={() => onChoose(signal.path)}>
        <code>{signal.path}</code>
        <small>{signal.origins.some(origin => origin.kind === 'graph-output' || origin.kind === 'xml-definition') ? '工程定义' : signal.origins.some(origin => origin.kind === 'graph-input' || origin.kind === 'xml-reference') ? '工程引用' : '运行缓存'}</small>
      </button>)}
      {!visible.length && <p>没有匹配信号；可手动输入新路径</p>}
    </div>
  </div>;
}
