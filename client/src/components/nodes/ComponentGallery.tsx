import { useEffect, useRef, useState } from 'react';
import type { ComponentDef } from '../../types';
import { componentDefs, getComponentDef } from '../../utils/componentDefs';
import { componentSections } from '../../utils/componentPresentation';
import { BLOCK_DEFS } from '../../utils/expressionConverter';
import { COMPONENT_META } from '../../utils/signalGraph';
import OperatorSymbol from '../expression/OperatorSymbol';
import { AircraftCard } from './AircraftNode';
import AircraftCardDetails from './AircraftCardDetails';

const groupNames = [...componentSections.map(s => s.name), '信号组件', '表达式运算块', '接口变体'];
const ioVariants = ['HIL_ACTUATOR_CONTROLS', 'HIL_SENSOR', 'HIL_GPS', 'VIZTRA_UDP_JSON', 'VIZTRA_UDP_QGC'];

function sample(def: ComponentDef, variant?: string) {
  const params = Object.fromEntries(Object.entries(def.params).map(([key, field]) => [key, field.default]));
  if (variant) params.type = variant;
  return { def, data: { label: variant || def.label, componentType: def.type, params } };
}
const models = componentDefs.map(def => sample(def));
const interfaces = ioVariants.map(type => sample(getComponentDef(type === 'HIL_ACTUATOR_CONTROLS' ? 'input' : 'output')!, type));

export default function ComponentGallery({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [group, setGroup] = useState(groupNames[0]);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const section = componentSections.find(s => s.name === group);
  const cards = section ? models.filter(({ def }) => section.categories.includes(def.category))
    : group === '接口变体' ? interfaces : [];
  const operators = group === '信号组件' ? Object.entries(COMPONENT_META) : group === '表达式运算块' ? Object.entries(BLOCK_DEFS) : [];

  return <dialog ref={dialog} className="component-gallery" aria-labelledby="component-gallery-title" onClose={onClose}>
    <header>
      <h2 id="component-gallery-title">部件总览</h2>
      <select aria-label="部件分组" value={group} onChange={e => setGroup(e.target.value)}>
        {groupNames.map(name => <option key={name}>{name}</option>)}
      </select>
      <button type="button" onClick={() => dialog.current?.close()} aria-label="关闭部件总览">关闭</button>
    </header>
    <div className="component-gallery-grid" key={group} data-operators={operators.length > 0}>
      {cards.map(({ data, def }) => <details key={data.label}>
        <summary aria-label={data.label}><AircraftCard def={def} data={data} sample /></summary>
        <AircraftCardDetails data={data} def={def} />
        <p>{def.description}</p>
      </details>)}
      {operators.map(([kind, def]) => <div key={kind} className="gallery-operator">
        <OperatorSymbol kind={kind} /><strong>{def.label}</strong><code>{kind}</code>
      </div>)}
    </div>
  </dialog>;
}
