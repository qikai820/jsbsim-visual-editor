import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useLanguage } from '../../i18n';
import {
  aeroAxisInfo, groupAeroChannels, groupVoliroSharedFunctions,
  type AeroChannel, type AeroGroup, type SharedFunctionEntry, type VoliroSharedFunctionGroup,
} from '../../utils/aeroCanvas';
import './aeroModuleCanvas.css';

type CanvasTarget = { axis: string; functionIndex?: number };
type View = 'overview' | 'full' | 'shared' | CanvasTarget;
type CatalogFocus = { groupId?: string; functionIndex?: number };

const stationLabels: Record<string, [string, string]> = {
  fuselage: ['机身本体', 'Airframe'],
  gps_and_electronics: ['GPS 与电子设备', 'GPS and Electronics'],
  tail_motor: ['尾电机', 'Tail Motor'],
};
const stationLabel = (name: string, isZh: boolean) => stationLabels[name]?.[isZh ? 0 : 1] ?? name;

interface Props {
  channels: AeroChannel[];
  title?: string;
  disabled?: boolean;
  onBack: () => void;
  onCreateSharedFunction?: () => number;
  renderCanvas: (navigation: ReactNode, view: CanvasTarget | undefined,
    openAxis: (axis: string, functionIndex?: number) => void) => ReactNode;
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
  return <section className="aero-axis-overview">
    <div className="aero-overview-heading">
      <h2>{tr('气动轴', 'Aerodynamic Axes')}</h2>
      <span>{tr(`${axisCount} 组 · ${functionCount} 个函数`,
        `${axisCount} ${axisCount === 1 ? 'axis' : 'axes'} · ${functionCount} ${functionCount === 1 ? 'function' : 'functions'}`)}</span>
    </div>
    {!groups.length && <p className="aero-empty">{tr('可在气动轴画布中添加气动函数。', 'Add aerodynamic functions in the axes diagram.')}</p>}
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
  </section>;
}

function SharedFunctionLinks({ functions, currentIndex, onOpen }: {
  functions: (SharedFunctionEntry & { station?: string })[];
  currentIndex?: number;
  onOpen: (index: number) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const active = list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]');
    if (active && list.current) {
      list.current.scrollTop = Math.max(0, active.offsetTop + active.offsetHeight - list.current.clientHeight);
    }
  }, [currentIndex]);
  return <ul className="aero-shared-functions" ref={list}>
    {functions.map(fn => <li key={fn.index}>
      <button type="button" title={fn.name} aria-label={fn.name} data-shared-function={fn.index}
        aria-current={fn.index === currentIndex || undefined} onClick={() => onOpen(fn.index)}>
        <code>{fn.label}</code>
        {fn.station && <small>{fn.station}</small>}
      </button>
    </li>)}
  </ul>;
}

function AeroSharedFunctions({ groups, functions, expanded, focus, onToggle, onCreate, onOpenFunction }: {
  groups: VoliroSharedFunctionGroup[];
  functions: SharedFunctionEntry[];
  expanded: ReadonlySet<string>;
  focus?: CatalogFocus;
  onToggle: (id: string, open: boolean) => void;
  onCreate?: () => void;
  onOpenFunction: (index: number) => void;
}) {
  const { isZh } = useLanguage();
  const catalog = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focus || !catalog.current) return;
    const fn = focus.functionIndex === undefined ? null
      : catalog.current.querySelector<HTMLElement>(`[data-shared-function="${focus.functionIndex}"]`);
    const group = focus.groupId === undefined ? null
      : catalog.current.querySelector<HTMLElement>(`[data-shared-group="${focus.groupId}"] > summary`);
    const target = fn ?? group;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  }, [focus]);
  return <section className="aero-shared-catalog" ref={catalog}>
    <div className="aero-overview-heading">
      <h2>{isZh ? '公共函数' : 'Shared Functions'}</h2>
      {onCreate && <button type="button" className="expr-fit-btn" onClick={onCreate}>
        {isZh ? '＋ 新建公共函数' : '+ New Shared Function'}
      </button>}
    </div>
    <div className="aero-shared-groups">
      {groups.map(group => <details key={group.id} className="aero-shared-group" data-shared-group={group.id} open={expanded.has(group.id)}
        onToggle={event => onToggle(group.id, event.currentTarget.open)}>
        <summary><span>{group.label}</span><span className="aero-axis-count">{group.count}</span></summary>
        {expanded.has(group.id) && <div className="aero-shared-sections">
          {group.sections.map(section => <section key={section.station}>
            {section.station && <h3>{stationLabel(section.station, isZh)}</h3>}
            <SharedFunctionLinks functions={section.functions} onOpen={onOpenFunction} />
          </section>)}
        </div>}
      </details>)}
      {!groups.length && (functions.length
        ? <div className="aero-shared-group aero-shared-sections">
          <SharedFunctionLinks functions={functions} onOpen={onOpenFunction} />
        </div>
        : <p className="aero-empty">{isZh ? '暂无公共函数。' : 'No shared functions.'}</p>)}
    </div>
  </section>;
}

function SharedFunctionNavigation({ index, group, groups, functions, onParent, onGroup, onFunction }: {
  index: number;
  group?: VoliroSharedFunctionGroup;
  groups: VoliroSharedFunctionGroup[];
  functions: SharedFunctionEntry[];
  onParent: () => void;
  onGroup: (groupId: string) => void;
  onFunction: (index: number) => void;
}) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const peers = group ? group.sections.flatMap(section => {
    const station = stationLabel(section.station, isZh);
    return section.functions.map(fn => ({ ...fn, station }));
  }) : functions;
  return <nav className="aero-function-nav" aria-label={tr('公共函数层级', 'Shared Function Hierarchy')}>
    <div className="aero-function-groups">
      <button type="button" onClick={onParent}>{tr('← 上一级', '← Parent')}</button>
      {groups.map(item => <button type="button" key={item.id} aria-current={item.id === group?.id || undefined}
        onClick={() => item.id === group?.id ? onParent() : onGroup(item.id)}>
        {item.label}<span>{item.count}</span>
      </button>)}
    </div>
    <div className="aero-function-peers">
      <h2>{tr('同级函数', 'Functions at This Level')}</h2>
      <SharedFunctionLinks functions={peers} currentIndex={index} onOpen={onFunction} />
    </div>
  </nav>;
}

export default function AeroModuleCanvas({ channels, title, disabled, onBack, onCreateSharedFunction, renderCanvas }: Props) {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const [view, setView] = useState<View>('overview');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [catalogFocus, setCatalogFocus] = useState<CatalogFocus>();
  const groups = useMemo(() => groupAeroChannels(channels, isZh), [channels, isZh]);
  const sharedGroups = useMemo(() => groupVoliroSharedFunctions(channels, isZh), [channels, isZh]);
  const sharedInOverview = sharedGroups.length > 0;
  const axisGroups = sharedInOverview ? groups.filter(group => group.kind !== 'shared') : groups;
  const sharedItems = channels.find(channel => channel.name === '')?.items ?? [];
  const sharedFunctions = sharedInOverview ? [] : sharedItems.map(({ name }, index) => ({
    name, label: name.split('/').pop() || name, index,
  }));
  const current = typeof view === 'object' ? view : undefined;
  const functionIndex = current?.axis === '' ? current.functionIndex : undefined;
  const currentGroup = functionIndex === undefined ? undefined : sharedGroups.find(group =>
    group.sections.some(section => section.functions.some(fn => fn.index === functionIndex)));
  const showSharedList = view === 'shared' || current?.axis === '' && !sharedItems[current.functionIndex ?? -1];
  const showOverview = view === 'overview' || sharedInOverview && showSharedList;
  const showSharedCatalog = showSharedList || sharedInOverview && showOverview;
  const currentAxis = !sharedInOverview && showSharedList ? '' : current?.axis;
  const toggleGroup = (id: string, open: boolean) => setExpanded(previous => {
    if (previous.has(id) === open) return previous;
    const next = new Set(previous);
    if (open) next.add(id);
    else next.delete(id);
    return next;
  });
  const openCatalog = (focus?: CatalogFocus) => {
    if (focus?.groupId !== undefined) toggleGroup(focus.groupId, true);
    setCatalogFocus(focus);
    setView(sharedInOverview ? 'overview' : 'shared');
  };
  const openParent = () => openCatalog(functionIndex === undefined ? undefined : { groupId: currentGroup?.id, functionIndex });
  const openAxis = (axis: string, functionIndex?: number) => {
    if (axis === '' && functionIndex === undefined) openParent();
    else setView({ axis, functionIndex });
  };
  const emptyAxes = [
    ...(sharedInOverview ? [] : ['']), ...(current?.axis ? [current.axis] : []),
  ].filter(axis => !axisGroups.some(group => group.axis === axis));
  const tabs = [...axisGroups, ...emptyAxes.map(axis => ({ ...aeroAxisInfo(axis, isZh), count: 0 }))];

  const navigation = <><nav className="aero-view-nav" aria-label={tr('气动系数分类', 'Aerodynamic Coefficient Groups')}>
    <button type="button" aria-pressed={showOverview} onClick={() => {
      setCatalogFocus(undefined);
      setView('overview');
    }}>{tr('分类总览', 'Overview')}</button>
    {tabs.map(item => <button type="button" key={item.axis} aria-pressed={currentAxis === item.axis}
      onClick={() => openAxis(item.axis)} title={item.axis || tr('轴外定义的公共函数', 'Shared Functions Outside Axes')}>
      {item.label}<span>{item.count}</span>
    </button>)}
    <button type="button" className="aero-full-button" aria-pressed={view === 'full'} onClick={() => setView('full')}>{tr('全部气动轴', 'All Aerodynamic Axes')}</button>
  </nav>
    {functionIndex !== undefined && !showSharedList && <SharedFunctionNavigation index={functionIndex}
      group={currentGroup} groups={sharedGroups} functions={sharedFunctions} onParent={openParent}
      onGroup={groupId => openCatalog({ groupId })} onFunction={index => openAxis('', index)} />}
  </>;
  if (!showOverview && !showSharedCatalog) return renderCanvas(navigation, current, openAxis);

  return <div className="module-canvas-root aero-module-canvas">
    <header className="expr-editor-topbar">
      <button className="expr-back-btn" type="button" onClick={onBack}>{tr('← 返回主模型', '← Back to Model')}</button>
      <span className="expr-editor-title" title={title}>{title || tr('气动系数数据流', 'Aerodynamic Coefficient Diagram')}</span>
    </header>
    {navigation}
    {disabled && <div className="module-structure-notice" role="status">{tr('气动系数模块已注释 · 只读', 'Aerodynamic module commented out · Read-only')}</div>}
    <div className="aero-overview">
      {showSharedCatalog && <AeroSharedFunctions groups={sharedGroups} expanded={expanded} focus={catalogFocus}
        functions={sharedFunctions} onToggle={toggleGroup}
        onCreate={onCreateSharedFunction && !disabled ? () => openAxis('', onCreateSharedFunction()) : undefined}
        onOpenFunction={index => openAxis('', index)} />}
      {showOverview && <AeroOverview groups={axisGroups} onChoose={openAxis} />}
    </div>
  </div>;
}
