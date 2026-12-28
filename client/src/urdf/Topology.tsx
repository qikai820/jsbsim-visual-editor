import { useState } from 'react';
import { uiText as tr } from '../i18n';
import { MenuIcon } from '../components/ToolbarMenu';
import { branch, type Mutation, type Robot } from './model';

export default function Topology({robot,selected,mutate,invalid}:{
  robot:Robot; selected:string; mutate:(c:Mutation)=>void; invalid:boolean;
}) {
  const [mode,open] = useState<'add'|'remove'|'loop'|null>(null);
  const [name,setName] = useState('');
  const [type,setType] = useState('fixed');
  const joint = robot.incoming.get(selected);
  const parent = robot.links.has(selected) ? selected : robot.root;
  const cut = branch(robot,selected);
  const candidates = [...robot.links.keys()].filter(id=>!cut.has(id));
  const loopTargets = [...robot.incoming.keys()].filter(id=>id!==selected);
  const [target,setTarget] = useState(loopTargets[0]);
  const affected = robot.loops.filter(l=>cut.has(l.a)||cut.has(l.b)||l.id===selected).length;
  function apply(c:Mutation) {
    mutate(c);
    open(null);
  }
  return <div className="ue-topology">
    <div className="ue-tools">
      <button data-action="add" disabled={invalid} onClick={()=>open(mode==='add'?null:'add')}>
        <MenuIcon name="new"/>{tr('新增节点','Add link')}</button>
      <button data-action="loop" disabled={invalid||!joint||!loopTargets.length||robot.loops.length>=8}
        onClick={()=>open(mode==='loop'?null:'loop')}>{tr('加闭环','Loop')}</button>
      <button data-action="remove" disabled={invalid||selected===robot.root}
        onClick={()=>open(mode==='remove'?null:'remove')}>{tr('删除','Delete')}</button>
      <span className="ue-grow"/>
      {joint && <label title={tr('重连后保留关节局部位姿','Retains the local joint transform')}>
        {tr('父节点','Parent')}
        <select data-action="parent" value={joint.parent} disabled={invalid}
          onChange={e=>apply({op:'parent',id:selected,parent:e.target.value})}>
          {candidates.map(id=><option key={id}>{id}</option>)}
        </select>
      </label>}
    </div>
    {mode && <form className="ue-mutate" onSubmit={e=>{
      e.preventDefault();
      if(mode==='add') apply({op:'add',parent,name:name.trim(),type});
      if(mode==='loop') apply({op:'loop',a:selected,b:target});
      if(mode==='remove') apply({op:'remove',id:selected});
    }}>
      {mode==='add' && <>
        <strong>{parent} →</strong>
        <input data-action="name" placeholder={tr('新连杆名称','Link name')} required autoFocus
          value={name} maxLength={70} onChange={e=>setName(e.target.value)}/>
        <select data-action="joint-type" value={type} onChange={e=>setType(e.target.value)}>
          {['fixed','revolute','prismatic','continuous'].map(t=><option key={t}>{t}</option>)}
        </select>
      </>}
      {mode==='loop' && <>
        <strong>{selected} ↔</strong>
        <select value={target} onChange={e=>setTarget(e.target.value)}>
          {loopTargets.map(id=><option key={id}>{id}</option>)}
        </select>
      </>}
      {mode==='remove' && <span>{tr('将删除 {0}、共 {1} 个连杆和 {2} 处闭环。',
        'Remove {0}, including {1} links and {2} loops?',selected,joint?cut.size:0,affected)}</span>}
      <button type="submit" data-action="apply" className="ue-primary" disabled={invalid}>{tr('确认','Apply')}</button>
      <button type="button" onClick={()=>open(null)}>{tr('取消','Cancel')}</button>
    </form>}
  </div>;
}
