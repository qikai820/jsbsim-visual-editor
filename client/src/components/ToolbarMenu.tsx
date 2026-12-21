import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';

const paths = {
  file: 'M5 2.5h8l4 4V18H5z M13 2.5v4h4',
  open: 'M2 15V5h6l2 2h7v2 M2 16l2.5-7H19l-3 7z',
  save: 'M3 3h12l2 2v12H3z M6 3v5h8V3 M6 17v-6h8v6',
  new: 'M5 2.5h8l4 4V18H5z M13 2.5v4h4 M8 12h6m-3-3v6',
  wizard: 'm3 16 9-9 2 2-9 9z M13 2v3m-1.5-1.5h3 M16 10h3m-1.5-1.5v3',
  close: 'M5 5l10 10m0-10L5 15',
  upload: 'M3 12v4h14v-4 M10 13V3m-4 4 4-4 4 4',
  download: 'M3 12v4h14v-4 M10 3v10m-4-4 4 4 4-4',
  code: 'm6.5 6-4 4 4 4m7-8 4 4-4 4 M11.5 4l-3 12',
  export: 'M10 4H4v12h12v-6 M10 10l7-7m-5 0h5v5',
  history: 'M3 8a7 7 0 1 1 .5 6 M2.5 3.5V8H7 M10 6v4l3 2',
  edit: 'm4 12 8.5-8.5 3 3L7 15l-4 1z M11 5l3 3',
  undo: 'M7 4 3 8l4 4 M3 8h8a5 5 0 0 1 5 5v2',
  redo: 'm13 4 4 4-4 4 M17 8H9a5 5 0 0 0-5 5v2',
  copy: 'M7 7h10v10H7z M4 13H3V3h10v1',
  paste: 'M7 4H4v13h12V4h-3 M7 2.5h6V6H7z',
  view: 'M1.5 10s3-6 8.5-6 8.5 6 8.5 6-3 6-8.5 6-8.5-6-8.5-6z M12 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  hud: 'M3 7V4h4m6 0h4v3m0 6v3h-4m-6 0H3v-3 M5 10h4l1 2 1-2h4',
  console: 'M2.5 4h15v12h-15z M5.5 7l3 3-3 3 M10 13h4',
  message: 'M4 3.5h12a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H7l-4.5 3V5A1.5 1.5 0 0 1 4 3.5z',
  cube: 'm10 2 7 4v8l-7 4-7-4V6z M3 6l7 4 7-4m-7 4v8',
  tools: 'M3 6h14v10H3z M7 6V4h6v2 M3 10h14m-8 0v2h2v-2',
  chart: 'M3 3v13h14 M5 12l3-5 3 3 5-6',
  record: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z M12 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  port: 'M4 3h12v9l-3 3H7l-3-3z M7 5v4m3-4v4m3-4v4 M10 15v3',
  mic: 'M7 5a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0z M4 9a6 6 0 0 0 12 0m-6 6v3m-3 0h6',
  link: 'm7 11 6-6 M8 6l2-2a4 4 0 0 1 6 6l-2 2 M12 14l-2 2a4 4 0 0 1-6-6l2-2',
  guide: 'M10 5C8 3 5 3 2.5 3.5V16c2.5-.5 5.5-.5 7.5 1 2-1.5 5-1.5 7.5-1V3.5C15 3 12 3 10 5z M10 5v12',
  grid: 'M3 3h5.5v5.5H3z M11.5 3H17v5.5h-5.5z M3 11.5h5.5V17H3z M11.5 11.5H17V17h-5.5z',
  scene: 'M2 15l5-7 3 4 2-3 6 6z M13 5a1.5 1.5 0 1 1 3 0 1.5 1.5 0 0 1-3 0z',
  fleet: 'M7 2.5h6v5H7z M2 12.5h6v5H2z M12 12.5h6v5h-6z M10 7.5v3m-5 2v-2h10v2',
  settings: 'M3 5h14M3 10h14M3 15h14 M7 3v4m6 1v4m-5 1v4',
  check: 'm4 10 4 4 8-9',
  circleCheck: 'M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0z M6.5 10l2.5 2.5 4.5-5',
  warning: 'M9.1 3.5a1 1 0 0 1 1.8 0l7.2 11.8a1 1 0 0 1-.9 1.5H2.8a1 1 0 0 1-.9-1.5z M10 7.5v4m0 2.5h.01',
  trash: 'M3 5h14 M7 5V3h6v2 M5 5l.7 11h8.6L15 5 M8.5 8v5m3-5v5',
};
export type MenuIconName = keyof typeof paths;
export function MenuIcon({ name }: { name: MenuIconName }) {
  return <svg className="command-icon" width="17" height="17" viewBox="0 0 20 20" aria-hidden="true">
    <path d={paths[name]} fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>;
}

export type CommandCategory = 'file' | 'edit' | 'view' | 'tools';
export type ToolbarMenuId = CommandCategory | 'workspace' | 'instance';
export type MenuCategory = { id: CommandCategory; label: string; disabled?: boolean };
export interface MenuAction {
  icon: MenuIconName;
  label: string;
  run: () => void;
  title?: string;
  shortcut?: string;
  detail?: string;
  disabled?: boolean;
  current?: boolean;
  checked?: boolean;
  className?: string;
}
export interface MenuGroup {
  label?: string;
  items: MenuAction[];
}

function ActionRows({ items, onSelect }: { items: MenuAction[]; onSelect: () => void }) {
  return <>{items.map(action => (
    <button key={action.label} type="button" className={'command-action ' + (action.className || '')}
      role={action.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={action.checked}
      aria-current={action.current ? 'page' : undefined} disabled={action.disabled} title={action.title}
      onClick={() => { onSelect(); action.run(); }}>
      <MenuIcon name={action.icon}/>
      <span className="command-name">{action.label}{action.detail && <small>{action.detail}</small>}</span>
      {action.shortcut && <kbd>{action.shortcut}</kbd>}
      {(action.current || action.checked) && <MenuIcon name="check"/>}
    </button>
  ))}</>;
}

function itemsIn(panel: HTMLElement) {
  return Array.from(panel.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled),select:not(:disabled)'))
    .filter(item => item.getClientRects().length > 0);
}
export function visibleMenuTrigger(bar: HTMLElement, id: ToolbarMenuId) {
  const trigger = bar.querySelector<HTMLButtonElement>(`[data-menu-trigger="${id}"]`);
  return trigger?.getClientRects().length ? trigger : bar.querySelector<HTMLButtonElement>('[data-menu-trigger="compact"]');
}

interface Props {
  id: ToolbarMenuId;
  label: string;
  headingDetail?: string;
  icon: MenuIconName;
  columns?: MenuGroup[][];
  categories?: MenuCategory[];
  onCategory?: (id: CommandCategory) => void;
  onClose: () => void;
  children?: ReactNode;
}

export default function ToolbarMenu({ id, label, headingDetail, icon, columns, categories, onCategory, onClose, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = ref.current!;
    const bar = panel.closest<HTMLElement>('.editor-toolbar')!;
    const workspaceTrigger = visibleMenuTrigger(bar, 'workspace');
    const position = () => {
      const trigger = visibleMenuTrigger(bar, id);
      const parent = panel.offsetParent as HTMLElement | null;
      if (!trigger || !parent) return;
      const zoom = bar.getBoundingClientRect().width / bar.offsetWidth || 1;
      const origin = parent.getBoundingClientRect();
      const toolbarBottom = bar.getBoundingClientRect().bottom;
      const top = Math.max(toolbarBottom, workspaceTrigger?.getBoundingClientRect().bottom ?? toolbarBottom) + 3 * zoom;
      const left = Math.max(5 * zoom, Math.min(trigger.getBoundingClientRect().left, window.innerWidth - (panel.offsetWidth + 5) * zoom));
      panel.style.top = (top - origin.top) / zoom - parent.clientTop + 'px';
      panel.style.left = (left - origin.left) / zoom - parent.clientLeft + 'px';
      panel.style.maxHeight = Math.max(32, (window.innerHeight - top) / zoom - 5) + 'px';
    };
    const observer = new ResizeObserver(position);
    observer.observe(bar);
    if (workspaceTrigger) observer.observe(workspaceTrigger);
    observer.observe(panel);
    position();
    const body = panel.querySelector<HTMLElement>('.command-body')!;
    body.scrollTop = 0;
    itemsIn(body)[0]?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    return () => { observer.disconnect(); window.removeEventListener('resize', position); };
  }, [id]);

  const finishAction = () => {
    const bar = ref.current?.closest<HTMLElement>('.editor-toolbar');
    if (bar) visibleMenuTrigger(bar, id)?.focus({ preventScroll: true });
    onClose();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // The native model selector owns its arrows and Home/End keys.
    if ((event.target as HTMLElement).closest('select') || event.altKey || event.ctrlKey || event.metaKey) return;
    const panel = event.currentTarget;
    const items = itemsIn(panel);
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (categories && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      const available = categories.filter(category => !category.disabled);
      const next = available.findIndex(category => category.id === id) + (event.key === 'ArrowRight' ? 1 : -1);
      onCategory?.(available[(next + available.length) % available.length].id);
    } else if (items.length && ['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
        (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next].focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return <div ref={ref} id={'toolbar-menu-' + id} data-toolbar-panel="" className={`file-menu-dropdown toolbar-dropdown menu-${id}${columns && columns.length > 1 ? ' menu-wide' : ''}`} onKeyDown={onKeyDown}>
    <div className={'command-heading' + (categories ? ' with-categories' : '')}>
      <MenuIcon name={icon}/><strong>{label}</strong>
      {headingDetail && <small>{headingDetail}</small>}
    </div>
    {categories && <div className="command-categories" role="group" aria-label={label}>{categories.map(category =>
      <button type="button" key={category.id} aria-pressed={id === category.id} disabled={category.disabled}
        onClick={() => onCategory?.(category.id)}>{category.label}</button>)}</div>}
    <div className="command-body" role="menu" aria-label={label}>
      {columns?.map((groups, index) => <div role="presentation" className="command-column" key={index}>{groups.map((group, i) =>
        <div className="command-group" role="group" aria-label={group.label} key={i}>
          {group.label && <div className="command-group-title" aria-hidden="true">{group.label}</div>}
          <ActionRows items={group.items} onSelect={finishAction}/>
        </div>)}</div>)}
      {children}
    </div>
  </div>;
}
