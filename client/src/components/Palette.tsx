import {useUrdfSession} from '../urdf/session';
import { useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { getCategories } from '../utils/componentDefs';
import type { ComponentDef, ComponentType } from '../types';
import AviationIcon from './AviationIcon';
import { aircraftComponentName, componentSections as sections } from '../utils/componentPresentation';
import { useLanguage } from '../i18n';
import { useComponentHelpMenu } from './help/useComponentHelpMenu';
import { PropulsionBatteryDialog } from './PropulsionBatteryPanel';

interface PaletteProps {
  onDragStart: (type: ComponentType) => void;
  collapsed: boolean;
  onToggle: () => void;
  width: number;
  onResizeStart: (event: ReactPointerEvent) => void;
}

const categories = getCategories();
const groups = [
  ...sections,
  ...categories.filter(cat => !sections.some(section => section.categories.includes(cat.name)))
    .map(cat => ({ name: cat.name, englishName: 'Other Components', color: '#536679', categories: [cat.name] })),
].map(section => ({
  ...section,
  defs: section.categories.flatMap(name => categories.find(cat => cat.name === name)?.defs ?? []),
}));

const shortNames: Partial<Record<ComponentType, string>> = {
  pwm_capture: 'PWM 捕获',
  mid360: 'MID-360',
  uavcan: 'UAVCAN',
};

function compactName(def: ComponentDef) {
  // Chinese-first bilingual labels use a space before their English translation.
  return shortNames[def.type] ?? def.label.replace(/^([\u3400-\u9fff]+) [A-Za-z].*$/, '$1');
}

export default function Palette({ onDragStart, collapsed, onToggle, width, onResizeStart }: PaletteProps) {
  const { isZh } = useLanguage();
  const mechanical=useUrdfSession(s=>!!s.joined);
  const { openHelpMenu, componentHelp } = useComponentHelpMenu();
  const [query, setQuery] = useState('');
  const [folded, setFolded] = useState<string[]>([]);
  const [batteryOpen, setBatteryOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const filter = query.trim().toLowerCase();
  const visibleGroups = groups.map(group => ({
    ...group,
    title: isZh ? group.name : group.englishName,
    defs: group.defs.filter(def => [def.label, def.type, def.category, group.name, group.englishName, aircraftComponentName(def, false)]
      .some(value => value.toLowerCase().includes(filter))),
  })).filter(group => group.defs.length > 0);
  const count = visibleGroups.reduce((sum, group) => sum + group.defs.length, 0);
  const title = isZh ? '部件库' : 'Component Library';
  const searchLabel = isZh ? '搜索部件' : 'Search Components';
  const clearLabel = isZh ? '清除搜索' : 'Clear Search';
  const toggleLabel = collapsed ? (isZh ? '展开部件库' : 'Expand Component Library')
    : (isZh ? '折叠部件库' : 'Collapse Component Library');

  return (
    <aside className={`palette${collapsed ? ' palette-collapsed' : ''}`} aria-label={title} style={{ width: collapsed ? 24 : width }}>
      <header className="palette-header">
        <div className="palette-heading-row">
          {!collapsed && <>
            <svg className="palette-airfoil" viewBox="0 0 120 48" fill="none" aria-hidden="true">
              <path d="M1 29h117M15 7v34m87-35v31" stroke="currentColor" strokeDasharray="2 4" opacity=".55" />
              <path d="M8 27C12 9 41 8 69 13l41 7C80 20 47 27 23 30c-8 1-16 1-15-3Z" stroke="currentColor" fill="currentColor" fillOpacity=".09" />
              <path d="M9 27c21-13 53-10 101-7m-89 4 5-9m11 7 5-9m10 8 5-7m10 6 3-5" stroke="currentColor" opacity=".6" />
            </svg>
            <h3>{title}</h3>
            <span className="palette-total" aria-live="polite">{isZh ? `${count} 项` : count}</span>
          </>}
          <button className="palette-toggle" type="button" onClick={onToggle} aria-label={toggleLabel} title={toggleLabel} aria-expanded={!collapsed}>
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <rect x="2" y="3" width="16" height="14" rx="2" /><path d="M7 3v14" />
              <path className="palette-toggle-arrow" d="m13.5 7-3 3 3 3" />
            </svg>
          </button>
        </div>
        {!collapsed && <div className="palette-search">
          <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 4 4" />
          </svg>
          <input ref={searchInput} aria-label={searchLabel} placeholder={`${searchLabel}…`} value={query}
            onChange={event => setQuery(event.target.value)} onKeyDown={event => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.stopPropagation();
                setQuery('');
              }
            }} />
          {query && <button type="button" title={clearLabel} aria-label={clearLabel} onClick={() => {
            setQuery('');
            searchInput.current?.focus();
          }}>×</button>}
        </div>}
      </header>
      {!collapsed && <>
        <div className="palette-list">
          {mechanical&&<section className="palette-category" style={{'--group-color':'#168473'} as CSSProperties}>
            <div className="palette-group-heading">{isZh?'多体动力学 · Bullet':'Bullet dynamics'}</div>
            <div className="palette-grid">
              {[['solver','求解器'],['fixed','固定刚体'],['revolute','旋转关节'],['continuous','连续转轴'],['prismatic','直线关节'],['loop','闭环约束'],['box','长方体'],['sphere','球体'],['cylinder','圆柱'],['signals','控制与反馈']]
              .filter(([type,name])=>(type+name+'bullet').includes(filter)).map(([type,name])=>
                <div className="palette-item" draggable key={type} data-bullet={type}
                  title={isZh?'拖入画布，对选中连杆操作':'Drag to the canvas to operate on the selected link'}
                  onDragStart={e=>{e.dataTransfer.setData('application/x-jve-mechanism',type);e.dataTransfer.effectAllowed='move';}}>
                  <span className="palette-label">{isZh?name:type}</span>
                </div>)}
            </div>
          </section>}
          {visibleGroups.map(group => {
            const open = Boolean(filter) || !folded.includes(group.name);
            const heading = <>
              <span>{group.title}</span><span className="palette-group-count">{group.defs.length}</span>
            </>;
            return (
              <section className="palette-category" key={group.name} aria-label={group.title}
                style={{ '--group-color': group.color } as CSSProperties}>
                {filter ? <div className="palette-group-heading">{heading}</div> :
                  <button type="button" className="palette-group-heading" aria-expanded={open} onClick={() =>
                    setFolded(previous => previous.includes(group.name)
                      ? previous.filter(name => name !== group.name) : [...previous, group.name])}>
                    {heading}<span className="palette-chevron" aria-hidden="true" />
                  </button>}
                {open && <div className="palette-grid">
                  {group.defs.map(def => {
                    const battery = def.type === 'battery';
                    const Item = battery ? 'button' : 'div';
                    const tooltip = battery ? (isZh ? '拖入画布或点击配置动力电池' : 'Drag onto the canvas or click to configure the battery')
                      : isZh ? `${def.label}\n${def.description}` : aircraftComponentName(def, false);
                    return <Item className={battery ? 'palette-item palette-battery' : 'palette-item'} key={def.type}
                      type={battery ? 'button' : undefined} draggable title={tooltip}
                      aria-haspopup={battery ? 'dialog' : undefined} onClick={battery ? () => setBatteryOpen(true) : undefined}
                      onContextMenu={event => openHelpMenu(event, { family: 'aircraft', type: def.type })}
                      onDragStart={event => {
                        event.dataTransfer.setData('application/x-jsbsim-component', def.type);
                        event.dataTransfer.effectAllowed = 'move';
                        onDragStart(def.type);
                      }}>
                      <span className="palette-icon"><AviationIcon type={def.type} size={18} /></span>
                      <span className="palette-label">{isZh ? compactName(def) : aircraftComponentName(def, false)}</span>
                    </Item>;
                  })}
                </div>}
              </section>
            );
          })}
          {count === 0 && <p className="palette-empty">{isZh ? '没有匹配的部件' : 'No matching components'}</p>}
        </div>
        <div className="palette-resizer" onPointerDown={onResizeStart} />
      </>}
      {componentHelp}
      {batteryOpen && <PropulsionBatteryDialog onClose={() => setBatteryOpen(false)} />}
    </aside>
  );
}
