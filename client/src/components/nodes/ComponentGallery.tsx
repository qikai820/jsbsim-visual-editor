import { uiText, useLanguage } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import type { ComponentDef } from '../../types';
import { componentDefs, getComponentDef } from '../../utils/componentDefs';
import { componentSections } from '../../utils/componentPresentation';
import { BLOCK_DEFS, expressionBlockName } from '../../utils/expressionConverter';
import { COMPONENT_META, signalComponentName } from '../../utils/signalGraph';
import OperatorSymbol from '../expression/OperatorSymbol';
import { AircraftCard } from './AircraftNode';
import AircraftCardDetails from './AircraftCardDetails';

const groups = [
  ...componentSections,
  { name: '信号组件', englishName: 'Signal Components' },
  { name: '表达式运算块', englishName: 'Expression Blocks' },
  { name: '接口变体', englishName: 'Interface Variants' },
];
const ioVariants = ['HIL_ACTUATOR_CONTROLS', 'HIL_SENSOR', 'HIL_GPS', 'VIZTRA_UDP_JSON', 'VIZTRA_UDP_QGC'];

function sample(def: ComponentDef, variant?: string) {
  const params = Object.fromEntries(Object.entries(def.params).map(([key, field]) => [key, field.default]));
  if (variant) params.type = variant;
  return { def, data: { label: variant || def.label, componentType: def.type, params } };
}
const models = componentDefs.map(def => sample(def));
const interfaces = ioVariants.map(type => sample(getComponentDef(type === 'HIL_ACTUATOR_CONTROLS' ? 'input' : 'output')!, type));

export default function ComponentGallery({ onClose }: { onClose: () => void }) {
  const { isZh } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const [group, setGroup] = useState(groups[0].name);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const section = componentSections.find(s => s.name === group);
  const cards = section ? models.filter(({ def }) => section.categories.includes(def.category))
    : group === '接口变体' ? interfaces : [];
  const signalComponents = group === '信号组件';
  const operators = signalComponents ? Object.keys(COMPONENT_META) : group === '表达式运算块' ? Object.keys(BLOCK_DEFS) : [];

  return <dialog ref={dialog} className="component-gallery" aria-labelledby="component-gallery-title" onClose={onClose}>
    <header>
      <h2 id="component-gallery-title">{uiText("部件总览", "Component Gallery")}</h2>
      <select aria-label={uiText("部件分组", "Component Group")} value={group} onChange={e => setGroup(e.target.value)}>
        {groups.map(({ name, englishName }) => <option key={name} value={name}>{isZh ? name : englishName}</option>)}
      </select>
      <button type="button" onClick={() => dialog.current?.close()} aria-label={uiText("关闭部件总览", "Close Component Gallery")}>{uiText("关闭", "Close")}</button>
    </header>
    <div className="component-gallery-grid" key={group} data-operators={operators.length > 0}>
      {cards.map(({ data, def }) => <details key={data.label}>
        <summary aria-label={data.label}><AircraftCard def={def} data={data} sample /></summary>
        <AircraftCardDetails data={data} def={def} />
        <p>{def.description}</p>
      </details>)}
      {operators.map(kind => <div key={kind} className="gallery-operator">
        <OperatorSymbol kind={kind} />
        <strong>{signalComponents ? signalComponentName(kind, isZh) : expressionBlockName(kind, isZh)}</strong>
        <code>{kind}</code>
      </div>)}
    </div>
  </dialog>;
}
