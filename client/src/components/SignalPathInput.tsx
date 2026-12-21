import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useLanguage } from '../i18n';
import { useSignalIndex } from '../hooks/useSignalIndex';
import type { SignalEntry } from '../utils/signalIndex';
import './signalPathInput.css';

interface Props {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  style?: CSSProperties;
  className?: string;
  title?: string;
  inputLabel?: string;
  autoFocus?: boolean;
  invalid?: boolean;
  multiple?: boolean;
  readOnly?: boolean;
  preferTail?: boolean;
  browseTree?: boolean;
}

export default function SignalPathInput({ value, onChange, placeholder, style, className, title, inputLabel, autoFocus, invalid, multiple, readOnly, preferTail, browseTree }: Props) {
  const { isZh } = useLanguage();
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

  const field = <input ref={input} type="text" value={value ?? ''} aria-label={inputLabel} aria-invalid={invalid} autoFocus={autoFocus}
    title={title ?? (preferTail && value ? value : undefined)} placeholder={placeholder}
    className={preferTail && value ? 'signal-path-tail-value' : undefined}
    readOnly={readOnly} onChange={event => onChange(event.target.value)}
    onKeyDown={event => { if (event.key === 'Escape') setOpen(false); }} />;

  return <div className={`signal-path-input ${className || ''}`} ref={root} style={style}>
    {preferTail ? <div className="signal-path-tail-field">
      {field}
      {value && <span className="signal-path-tail-preview" dir="rtl" aria-hidden="true"><bdi dir="ltr">{value}</bdi></span>}
    </div> : field}
    {!readOnly && <button type="button" className="signal-path-trigger"
      title={browseTree ? (isZh ? '从变量树选择' : 'Choose from the Variable Tree')
        : (isZh ? '从全局信号索引选择' : 'Choose from the Signal Index')}
      aria-label={browseTree ? (isZh ? '打开变量树' : 'Open Variable Tree')
        : (isZh ? '选择信号' : 'Choose Signal')} aria-expanded={open}
      onClick={() => { placeMenu(); setOpen(!open); }}>⌕</button>}
    {open && createPortal(<SignalPathMenu menu={menu} position={menuPosition} onChoose={choose} browseTree={browseTree} />, document.body)}
  </div>;
}

interface SignalBranch {
  folders: Map<string, SignalBranch>;
  signals: SignalEntry[];
}

function buildSignalTree(signals: SignalEntry[]) {
  const root: SignalBranch = { folders: new Map(), signals: [] };
  for (const signal of signals) {
    let branch = root;
    for (const part of signal.path.split('/').filter(Boolean).slice(0, -1)) {
      let folder = branch.folders.get(part);
      if (!folder) {
        folder = { folders: new Map(), signals: [] };
        branch.folders.set(part, folder);
      }
      branch = folder;
    }
    branch.signals.push(signal);
  }
  return root;
}

function SignalTreeContents({ branch, renderSignal }: { branch: SignalBranch; renderSignal: (signal: SignalEntry) => ReactNode }) {
  return <>
    {Array.from(branch.folders, ([name, folder]) =>
      <SignalTreeFolder key={name} name={name} branch={folder} renderSignal={renderSignal} />)}
    {branch.signals.map(renderSignal)}
  </>;
}

function SignalTreeFolder({ name, branch, renderSignal }: {
  name: string;
  branch: SignalBranch;
  renderSignal: (signal: SignalEntry) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  return <details onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{name}</summary>
    {expanded && <SignalTreeContents branch={branch} renderSignal={renderSignal} />}
  </details>;
}

function SignalPathMenu({ menu, position, onChoose, browseTree }: {
  menu: RefObject<HTMLDivElement>;
  position: { top: number; left: number; width: number };
  onChoose: (path: string) => void;
  browseTree?: boolean;
}) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const originKinds = {
    'graph-input': tr('组件输入', 'Component Input'),
    'graph-output': tr('组件输出', 'Component Output'),
    'xml-definition': tr('XML 定义', 'XML Definition'),
    'xml-reference': tr('XML 引用', 'XML Reference'),
    runtime: tr('运行缓存', 'Runtime Cache'),
  };
  const signals = useSignalIndex();
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const visible = useMemo(() => signals.filter(signal => signal.path.toLowerCase().includes(search)).slice(0, 100), [signals, search]);
  const tree = useMemo(() => browseTree ? buildSignalTree(signals) : null, [browseTree, signals]);
  const renderSignal = (signal: SignalEntry) => <button type="button" key={signal.path}
    title={signal.origins.map(origin => `${origin.source} · ${originKinds[origin.kind]}`).join('\n')}
    onClick={() => onChoose(signal.path)}>
    <code>{signal.path}</code>
    <small>{signal.origins.some(origin => origin.kind === 'graph-output' || origin.kind === 'xml-definition')
      ? tr('工程定义', 'Project Definition') : signal.origins.some(origin => origin.kind === 'graph-input' || origin.kind === 'xml-reference')
        ? tr('工程引用', 'Project Reference') : tr('运行缓存', 'Runtime Cache')}</small>
  </button>;
  return <div ref={menu} className="signal-path-menu" role="dialog"
    aria-label={browseTree ? tr('变量树', 'Variable Tree') : tr('全局信号索引', 'Signal Index')} style={position}>
    <input autoFocus type="search" value={query} placeholder={tr('搜索当前工程和已发现信号', 'Search project and discovered signals')}
      onChange={event => setQuery(event.target.value)} />
    <div className="signal-path-count">{tr(`${signals.length} 条信号 · 可继续手动填写`, `${signals.length} signals · Manual entry available`)}</div>
    <div className="signal-path-results">
      {tree && !search ? <SignalTreeContents branch={tree} renderSignal={renderSignal} /> : visible.map(renderSignal)}
      {!visible.length && <p>{tr('没有匹配信号，可手动输入新路径', 'No matching signals. Enter a new path manually.')}</p>}
    </div>
  </div>;
}
