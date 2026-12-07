import type { CSSProperties, ReactNode } from 'react';
import { useLanguage } from '../i18n';
import './propertyInspector.css';

export default function PropertyPanelHeader({ title, icon, color, onRemove }: {
  title: string;
  icon?: ReactNode;
  color?: string;
  onRemove?: () => void;
}) {
  const { isZh } = useLanguage();
  return (
    <header className="inspector-heading" style={{ '--inspector-color': color } as CSSProperties}>
      {icon && <span className="inspector-icon" aria-hidden="true">{icon}</span>}
      <h3 className="inspector-title">{title}</h3>
      {onRemove && <button type="button" className="delete-btn" onClick={onRemove}>{isZh ? '删除' : 'Delete'}</button>}
    </header>
  );
}
