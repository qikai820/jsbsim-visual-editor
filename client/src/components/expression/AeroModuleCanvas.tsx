import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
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
  const sections = [{ kind: 'force', label: '力' }, { kind: 'moment', label: '力矩' }, { kind: 'shared', label: '' }] as const;
  return <div className="aero-overview">
    <div className="aero-overview-heading">
      <h2>气动轴</h2>
      <span>{groups.filter(group => group.kind !== 'shared').length} 组 · {groups.reduce((sum, group) => sum + group.count, 0)} 个函数</span>
    </div>
    {!groups.length && <p className="aero-empty">当前模型还没有气动函数，可在完整画布中添加。</p>}
    <div className="aero-overview-grid">
      {sections.map(({ kind, label }) => {
        const items = groups.filter(group => group.kind === kind);
        if (!items.length) return null;
        return <section key={kind} className={`aero-axis-section aero-axis-section--${kind}`}>
          {label && <h3>{label}</h3>}
          {items.map(group => <button type="button" className="aero-axis-card" style={axisStyle(group)}
            key={group.axis} onClick={() => onChoose(group.axis)}>
            <span className="aero-axis-symbol" aria-hidden="true">{group.symbol}</span>
            <span className="aero-axis-name"><strong>{group.label}</strong><small>{group.axis || '轴外定义'}</small></span>
            <span className="aero-axis-count">{group.count} 项</span>
            <span aria-hidden="true">›</span>
          </button>)}
        </section>;
      })}
    </div>
  </div>;
}

export default function AeroModuleCanvas({ channels, title, disabled, onBack, renderCanvas }: Props) {
  const [view, setView] = useState<View>('overview');
  const groups = useMemo(() => groupAeroChannels(channels), [channels]);
  const current = typeof view === 'object' ? view : undefined;
  const openAxis = (axis: string, selectedId?: string) => setView({ axis, selectedId });
  const tabs = current && !groups.some(group => group.axis === current.axis)
    ? [...groups, { ...aeroAxisInfo(current.axis), count: 0 }] : groups;

  const navigation = <nav className="aero-view-nav" aria-label="气动系数分类">
    <button type="button" aria-pressed={view === 'overview'} onClick={() => setView('overview')}>分类总览</button>
    {tabs.map(item => <button type="button" key={item.axis} aria-pressed={current?.axis === item.axis}
      onClick={() => openAxis(item.axis)} title={item.axis || '轴外定义的公共函数'}>
      {item.label}<span>{item.count}</span>
    </button>)}
    <button type="button" className="aero-full-button" aria-pressed={view === 'full'} onClick={() => setView('full')}>完整画布</button>
  </nav>;
  if (view !== 'overview') return renderCanvas(navigation, current, openAxis);

  return <div className="module-canvas-root aero-module-canvas">
    <header className="expr-editor-topbar">
      <button className="expr-back-btn" type="button" onClick={onBack}>← 返回主模型</button>
      <span className="expr-editor-title" title={title}>{title || '气动系数数据流'}</span>
    </header>
    {navigation}
    {disabled && <div className="module-structure-notice" role="status">气动系数模块已注释 · 只读</div>}
    <AeroOverview groups={groups} onChoose={openAxis} />
  </div>;
}
