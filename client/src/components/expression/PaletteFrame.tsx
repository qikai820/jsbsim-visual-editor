import { useId, useState, type ReactNode } from 'react';
import { useLanguage } from '../../i18n';
import { modelStorage } from '../../utils/modelStorage';
import './paletteFrame.css';

export default function PaletteFrame({ title, storageKey, className = '', action, children }: {
  title: string;
  storageKey: string;
  className?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const { isZh } = useLanguage();
  const contentId = useId();
  const [collapsed, setCollapsed] = useState(() => modelStorage.getItem(storageKey) === 'true');
  const toggleLabel = collapsed
    ? (isZh ? '展开左侧栏' : 'Expand Left Sidebar')
    : (isZh ? '折叠左侧栏' : 'Collapse Left Sidebar');

  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    modelStorage.setItem(storageKey, String(next));
  };

  return <aside className={`expr-palette palette-frame ${className}`} data-collapsed={collapsed} aria-label={title}>
    <header className="palette-frame-header">
      <div className="expr-palette-title" hidden={collapsed}>{title}</div>
      {action && <div className="palette-frame-action" hidden={collapsed}>{action}</div>}
      <button type="button" className="palette-frame-toggle" onClick={toggle}
        aria-expanded={!collapsed} aria-controls={contentId} aria-label={toggleLabel} title={toggleLabel}>
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <rect x="2" y="3" width="16" height="14" rx="2" />
          <path d="M7 3v14" />
          <path d={collapsed ? 'm10.5 7 3 3-3 3' : 'm13.5 7-3 3 3 3'} />
        </svg>
      </button>
    </header>
    <div id={contentId} className="palette-frame-body" hidden={collapsed}>{children}</div>
  </aside>;
}
