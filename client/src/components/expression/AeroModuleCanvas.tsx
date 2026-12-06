import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useLanguage } from '../../i18n';
import { aeroAxisInfo, groupAeroChannels, type AeroChannel, type AeroGroup } from '../../utils/aeroCanvas';
import './aeroModuleCanvas.css';

type View = 'overview' | 'full' | { axis: string; selectedId?: string };

interface Props {
  channels: AeroChannel[];
  title?: string;
  disabled?: boolean;
  onBack: () => void;
  renderCanvas: (navigation: ReactNode, view: { axis: string; selectedId?: string } | undefined,
    openAxis: (axis: string, selectedId?: string) => void) => ReactNode;
}

function axisStyle(group: AeroGroup): CSSProperties {
  return { '--aero-axis-color': group.color, '--aero-axis-tint': group.tint } as CSSProperties;
}

function AeroOverview({ groups, onChoose }: { groups: AeroGroup[]; onChoose: (axis: string) => void }) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const sections = [{ kind: 'force', label: tr('力', 'Forces') }, { kind: 'moment', label: tr('力矩', 'Moments') }, { kind: 'shared', label: '' }] as const;
  const axisCount = groups.filter(group => group.kind !== 'shared').length;
  const functionCount = groups.reduce((sum, group) => sum + group.count, 0);
  return <div className="aero-overview">
    <div className="aero-overview-heading">
      <h2>{tr('气动轴', 'Aerodynamic Axes')}</h2>
      <span>{tr(`${axisCount} 组 · ${functionCount} 个函数`,
        `${axisCount} ${axisCount === 1 ? 'axis' : 'axes'} · ${functionCount} ${functionCount === 1 ? 'function' : 'functions'}`)}</span>
    </div>
    {!groups.length && <p className="aero-empty">{tr('可在完整画布中添加气动函数。', 'Add aerodynamic functions in the full diagram.')}</p>}
    <div className="aero-overview-grid">
      {sections.map(({ kind, label }) => {
        const items = groups.filter(group => group.kind === kind);
        if (!items.length) return null;
        return <section key={kind} className={`aero-axis-section aero-axis-section--${kind}`}>
          {label && <h3>{label}</h3>}
          {items.map(group => <button type="button" className="aero-axis-card" style={axisStyle(group)}
            key={group.axis} onClick={() => onChoose(group.axis)}>
            <span className="aero-axis-symbol" aria-hidden="true">{group.symbol}</span>
            <span className="aero-axis-name"><strong>{group.label}</strong><small>{group.axis || tr('轴外定义', 'Outside Axes')}</small></span>
            <span className="aero-axis-count">{group.count}</span>
            <span aria-hidden="true">›</span>
          </button>)}
        </section>;
      })}
    </div>
  </div>;
}

export default function AeroModuleCanvas({ channels, title, disabled, onBack, renderCanvas }: Props) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const [view, setView] = useState<View>('overview');
  const groups = useMemo(() => groupAeroChannels(channels, isZh), [channels, isZh]);
  const current = typeof view === 'object' ? view : undefined;
  const openAxis = (axis: string, selectedId?: string) => setView({ axis, selectedId });
  const tabs = current && !groups.some(group => group.axis === current.axis)
    ? [...groups, { ...aeroAxisInfo(current.axis, isZh), count: 0 }] : groups;

  const navigation = <nav className="aero-view-nav" aria-label={tr('气动系数分类', 'Aerodynamic Coefficient Groups')}>
    <button type="button" aria-pressed={view === 'overview'} onClick={() => setView('overview')}>{tr('分类总览', 'Overview')}</button>
    {tabs.map(item => <button type="button" key={item.axis} aria-pressed={current?.axis === item.axis}
      onClick={() => openAxis(item.axis)} title={item.axis || tr('轴外定义的公共函数', 'Shared Functions Outside Axes')}>
      {item.label}<span>{item.count}</span>
    </button>)}
    <button type="button" className="aero-full-button" aria-pressed={view === 'full'} onClick={() => setView('full')}>{tr('完整画布', 'Full Diagram')}</button>
  </nav>;
  if (view !== 'overview') return renderCanvas(navigation, current, openAxis);

  return <div className="module-canvas-root aero-module-canvas">
    <header className="expr-editor-topbar">
      <button className="expr-back-btn" type="button" onClick={onBack}>{tr('← 返回主模型', '← Back to Model')}</button>
      <span className="expr-editor-title" title={title}>{title || tr('气动系数数据流', 'Aerodynamic Coefficient Diagram')}</span>
    </header>
    {navigation}
    {disabled && <div className="module-structure-notice" role="status">{tr('气动系数模块已注释 · 只读', 'Aerodynamic module commented out · Read-only')}</div>}
    <AeroOverview groups={groups} onChoose={openAxis} />
  </div>;
}
