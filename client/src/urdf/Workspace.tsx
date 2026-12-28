import { useMemo, useState, type ReactElement } from 'react';
import { useFlowStore } from '../store/flowStore';
import { uiText as tr } from '../i18n';
import { MenuIcon } from '../components/ToolbarMenu';
import { identify, legPose, visualKind } from './examples';
import { closureError, forward, value, type Changes, type Field, type Pose, type Robot, type Mutation } from './model';
import BulletPanel, {type Sample} from './BulletPanel';
import Topology from './Topology';
import Graph, {JoinedGraph} from './Graph';
import Viewport from './Viewport';

type Props = {
  main?:ReactElement;
  additions?:import('./session').Additions; trial?:import('../workshop/f450/assembly').Trial;
  robot:Robot; edits: Changes; xml:string; invalid:boolean;
  edit:(field:Field,raw:string)=>void; finish:()=>void;
  selected:string; select:(id:string)=>void; mutate:(c:Mutation)=>void; revision:number;
  file:string; blocked:boolean; busy:(v:boolean)=>void; fail:(s:string)=>void; notify:(s:string)=>void;
};

export default function Workspace({main,robot,edits,xml,invalid,edit,finish,selected,select,mutate,revision,...actions}: Props) {
  const inspecting=useFlowStore(s=>!!main && !!(s.selectedNodeId||s.editingSubFileId));
  const kind = identify(robot);
  const visual = visualKind(robot);
  const [sample,show] = useState<Sample|null>(null);
  const [offset,mount] = useState([0,0,.10]);
  const [source,setSource] = useState(false);
  const [transparent,setTransparent] = useState(false);
  const [showCom,setShowCom] = useState(false);
  const [collision,setCollision] = useState(visual==='generic');
  const [resetId,reset] = useState(0);
  const [leg,setLeg] = useState(240);
  const [angles,move] = useState<Pose>({});
  const joint = robot.incoming.get(selected);
  const link = robot.links.get(selected);
  const loop = robot.loops.find(l=>l.id===selected);
  // Never send incomplete numeric tokens from a text field to WebGL.
  const safe = useMemo(()=>invalid ? {} : edits,[edits,invalid]);
  const sliders = robot.joints.filter(j=>j.index>=0 && (kind==='arm' ||
    (j===joint && (kind!=='w6' || j.type==='continuous'))));
  const frame = useMemo(()=>{
    const pose:Pose = kind==='w6' ? legPose(leg) : {};
    for (const joint of robot.joints) {
      if (joint.index < 0) continue;
      const lo = joint.lower ? +value(joint.lower,safe) : -Math.PI;
      const hi = joint.upper ? +value(joint.upper,safe) : Math.PI;
      pose[joint.child] = sample?.positions[joint.index] ?? Math.min(hi,Math.max(lo,pose[joint.child]??angles[joint.child]??0));
    }
    const height=sample&&kind==='w6' ? Math.round(110*Math.sin(.980367276+pose.L_FrontArm)+
      195*Math.sin(2.274936972+pose.L_FrontArm+pose.L_FrontRod)) : leg;
    return {selected,edits:safe,pose,leg:Math.min(270,Math.max(200,height)),collision,transparent,showCom,sample,offset};
  },[robot,safe,angles,leg,kind,selected,collision,transparent,showCom,sample,offset]);
  const frames = forward(robot,safe,frame.pose);
  const current = frames.get(selected);
  const total = [...robot.links.values()].reduce((sum,l)=>sum+(l.inertia[0]?+value(l.inertia[0],safe):0),0);
  const error = Math.max(0,...robot.loops.map(l=>closureError(l,frames,safe)));
  function fields(items:Field[],shape=false) {
    return items.map(f=><label className="ue-field" key={f.id} title={f.label}>
      <span>{f.label}</span>
      {f.options ? <select value={value(f,edits)} onChange={e=>{edit(f,e.target.value);finish();}}>
        {f.options.map(s=><option key={s}>{s}</option>)}
      </select> : <input type="text" spellCheck={false} autoComplete="off" data-field={f.label}
        value={value(f,edits)} onBlur={finish} onChange={e=>{
          if (shape) setCollision(true);
          edit(f,e.target.value);
        }} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}/>}
      <small>{f.unit}</small>
    </label>);
  }
  return <div className="ue-work" data-aircraft={inspecting}>
    <section className="ue-structure">
      <div className="ue-bar">
        <button aria-pressed={!source} onClick={()=>setSource(false)}><MenuIcon name="fleet"/>{main?'JSBSim + URDF':tr('节点画布','Graph')}</button>
        <button aria-pressed={source} onClick={()=>setSource(true)}><MenuIcon name="code"/>{main?'URDF XML':'XML'}</button>
        <span className="ue-grow"/>
        <span>{tr('{0} 连杆','{0} links',robot.links.size)}</span>
        <span>{tr('{0} 活动关节','{0} movable',robot.channel)}</span>
        {!!robot.loops.length && <span>{tr('{0} 闭环','{0} loops',robot.loops.length)}</span>}
        <b>{invalid?'—':total.toFixed(3)} kg</b>
      </div>
      {!source && !inspecting && <Topology key={revision+selected} robot={robot} selected={selected} mutate={mutate} invalid={invalid}/>}
      <div className="ue-diagram">
        <div className={main?'ue-main-diagram':'ue-flow'} style={{visibility:source?'hidden':'visible'}}>
          {main ? <JoinedGraph robot={robot} edits={safe} selected={inspecting?'':selected} select={select}
            revision={revision} file={actions.file} mutate={mutate}>{main}</JoinedGraph>
          : <Graph key={revision} robot={robot} edits={safe} selected={selected} select={select} mutate={mutate}/>}
        </div>
        {source && <pre className="ue-source" tabIndex={0}>{xml}</pre>}
      </div>
      <BulletPanel xml={xml} robot={robot} {...actions} show={show} mount={mount}/>
    </section>
    <section className="ue-render">
      <div className="ue-bar">
        <strong>{tr('三维联动','3D view')}</strong><span className="ue-grow"/>
        <button disabled={!total} title={tr('红点标记 URDF 连杆合成质心','Red dot shows URDF center of mass')}
          aria-pressed={showCom} onClick={()=>setShowCom(!showCom)}>{tr('质心','COM')}</button>
        <button disabled={visual==='generic'} aria-pressed={collision} onClick={()=>setCollision(!collision)}>{tr('碰撞体','Collision')}</button>
        <button aria-pressed={transparent} onClick={()=>setTransparent(!transparent)}>{tr('透视','X-ray')}</button>
        <button title={tr('复位视角','Reset camera')} onClick={()=>reset(n=>n+1)}><MenuIcon name="hud"/></button>
      </div>
      <Viewport robot={robot} frame={frame} select={select} resetId={resetId} additions={actions.additions}/>
      <div className="ue-readout">
        <b>{selected}</b>
        {current && <span>XYZ {current.elements.slice(12,15).map(n=>Math.round(n*1000)).join('  ')} mm</span>}
      </div>
      {sample ? <div className="ue-live">
        <strong>Bullet · {sample.t.toFixed(3)} s</strong>
        <span>{tr('总质量','Mass')} {sample.mass.toFixed(4)} kg</span>
        <span>{tr('接触点','Contacts')} {sample.contacts}</span>
        <span>{tr('俯仰','Pitch')} {(sample.rpy[1]*180/Math.PI).toFixed(2)}°</span>
        <span>{tr('高度','Height')} {(-sample.down).toFixed(3)} m</span>
        {joint && joint.index>=0 && <span>J{joint.index} {sample.positions[joint.index]?.toFixed(4)} {joint.type==='prismatic'?'m':'rad'}</span>}
        {!!robot.loops.length && <span>{tr('闭环','Gap')} {(sample.gap*1000).toFixed(3)} mm</span>}
      </div> : <div className="ue-preview">
        <div><strong>{tr('运动预览','Motion preview')}</strong>
          <span>{robot.loops.length ? tr('闭环间隙','Loop gap')+' '+(error*1000).toFixed(3)+' mm' :
            tr('仅预览，不写入文件','Preview only')}</span>
          <button onClick={()=>{move({});setLeg(240);}}>{tr('归零','Reset')}</button>
        </div>
        {kind==='w6' && <label>{tr('腿长','Leg height')}
          <input type="range" min="200" max="270" value={leg} onChange={e=>setLeg(+e.target.value)}/><output>{leg} mm</output>
        </label>}
        {sliders.map(j=>{
          const slide = j.type==='prismatic', scale = slide ? 1000 : 180/Math.PI;
          const min = j.lower ? +value(j.lower,safe)*scale : -180;
          const max = j.upper ? +value(j.upper,safe)*scale : 180;
          const pos = frame.pose[j.child]*scale;
          return <label key={j.child} title={j.name}>
            <span>{j.name}</span><input type="range" data-joint={j.name} min={min} max={max} step="any" value={pos}
              onChange={e=>{select(j.child);move({...angles,[j.child]:+e.target.value/scale});}}/>
            <output>{Number(pos.toFixed(2))}{slide?' mm':'°'}</output>
          </label>;
        })}
        {!sliders.length && kind!=='w6' && <span>{tr('选择活动关节预览运动','Select a movable joint to preview')}</span>}
      </div>}
    </section>
    <section className="ue-inspector">
      <div className="ue-bar">
        <strong>{tr('属性','Properties')}</strong>
        <select aria-label={tr('选中节点','Selected node')} value={selected} onChange={e=>select(e.target.value)}>
          {[...robot.links.keys()].map(name=><option key={name}>{name}</option>)}
          {robot.loops.map((l,i)=><option key={l.id} value={l.id}>Loop {i+1}</option>)}
        </select>
      </div>
      <div className="ue-scroll" key={selected}>
        {joint && <div className="ue-properties">
          <h4>{tr('关节','Joint')} {joint.index>=0 && 'J'+joint.index} <small>{joint.type}</small></h4>
          <div className="ue-info">{joint.name}<br/>{joint.parent} → {joint.child}</div>
          {fields(joint.fields)}
        </div>}
        {link && <>
          <div className="ue-properties">
            <h4>{tr('连杆惯性','Inertial')} <small>{link.name}</small></h4>
            {link.inertia.length ? fields(link.inertia) : <span>{tr('未定义','Undefined')}</span>}
          </div>
          {link.shapes.map((s,i)=><div className="ue-properties" key={i}>
            <h4>{tr('碰撞体','Collision')} {i+1} <small>{s.type}</small></h4>
            {fields(s.dimensions,true)}{fields(s.origin,true)}
          </div>)}
        </>}
        {loop && <div className="ue-properties">
          <h4>{tr('闭环锚点','Loop anchors')}</h4>
          {loop.anchors.map(f=><div key={f.id}>{f.label}{fields([{...f,label:'XYZ'}])}</div>)}
          <div>{tr('当前间隙','Current gap')} {(closureError(loop,frames,safe)*1000).toFixed(4)} mm</div>
        </div>}
      </div>
    </section>
  </div>;
}
