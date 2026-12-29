import {assemblyLinks} from './parts';
import {useUrdfSession} from './session';
import {addGain,baseKeys,jointKey,scopeJoint,SampleValue} from './signals';
import type {View} from './binding';
import {useSignalMonitorStore} from '../store/signalMonitorStore';
import { useEffect,useRef,useMemo, useState, type ReactElement } from 'react';
import { useFlowStore } from '../store/flowStore';
import { uiText as tr } from '../i18n';
import { MenuIcon } from '../components/ToolbarMenu';
import { identify, legPose, visualKind, fixedW6 } from './examples';
import { closureError, forward, value, type Changes, type Field, type Pose, type Robot, type Mutation } from './model';
import MuJoCoPanel, {type Sample} from './MuJoCoPanel';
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
  const view=useUrdfSession(s=>s.view);
  const json=useUrdfSession(s=>s.saved?.json);
  const assembly=useUrdfSession(s=>s.saved?.assembly);
  const [signals,setSignals]=useState(false);
  const host=useRef<HTMLDivElement>(null);
  const openSolver=()=>{const e=host.current?.querySelector<HTMLDetailsElement>('.ue-binding');if(e)e.open=true;};
  const mode=main?(view?.mode??'split'):'split';
  const change=(patch:Partial<View>)=>useUrdfSession.setState({view:{...view,...patch},layoutDirty:true});
  const hideAircraft=!(view?.aircraft??(json?.backend!=='mujoco'));
  const fixed=robot.joints.filter(j=>j.type==='fixed'&&j.parent===robot.root&&!robot.joints.some(c=>c.parent===j.child)
    && !robot.loops.some(l=>l.a===j.child||l.b===j.child));
  const folded=view?.folded??(fixed.length>5&&fixed.length+robot.channel===robot.joints.length);
  const mapping=useMemo(()=>assemblyLinks(assembly),[assembly]);
  const part=mapping?.parts.get(selected);
  const visual = visualKind(robot);
  const [sample,show] = useState<Sample|null>(null);
  const [follow,setFollow]=useState(false);
  const instance=useUrdfSession(s=>s.liveInstance);
  const modelName=useFlowStore(s=>s.aircraft.name);
  const joints=useMemo(()=>robot.joints.filter(j=>j.index>=0),[robot]);
  useEffect(()=>{
    if(!main||!follow||sample)return;
    const liveKeys=joints.map(j=>jointKey(j,'position'));
    if(joint&&joint.index>=0) liveKeys.push(jointKey(joint,'rate'),jointKey(joint,'target'));
    liveKeys.push(...baseKeys);
    useUrdfSession.setState({liveKeys});
    return ()=>useUrdfSession.setState({liveKeys:undefined});
  },[!!main,follow,!!sample,joints,selected]);
  const observed=useSignalMonitorStore(s=>{
    if(!instance||!follow||sample||instance!==s.instance)return '';
    const run=s.running[instance],now=performance.now();
    if(!run||!run.generation.startsWith(modelName+':')||now-run.seen>2000||
      !['running','paused'].includes(run.state))return '';
    const values=joints.map(j=>{
      const point=s.samples[instance+':'+jointKey(j,'position')];
      return point && now-point.seen<=2000 && point.captureT===run.t ? point.value : null;
    });
    return values.length&&values.every(v=>Number.isFinite(v))?JSON.stringify(values):'';
  });
  const [offset,mount] = useState([0,0,.10]);
  const [source,setSource] = useState(false);
  const [transparent,setTransparent] = useState(false);
  const [showAxis,setShowAxis]=useState(false);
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
    const positions=observed?JSON.parse(observed):undefined;
    const pose:Pose = kind==='w6' ? legPose(leg) : {};
    for (const joint of robot.joints) {
      if (joint.index < 0) continue;
      const lo = joint.lower ? +value(joint.lower,safe) : -Math.PI;
      const hi = joint.upper ? +value(joint.upper,safe) : Math.PI;
      pose[joint.child] = sample?.positions[joint.index] ?? positions?.[joint.index] ?? Math.min(hi,Math.max(lo,pose[joint.child]??angles[joint.child]??0));
    }
    const wheel=robot.incoming.get('L_Wheel');
    const height=fixedW6(robot)&&wheel ? -1000*Number(value(wheel.origin[0],safe).trim().split(/\s+/)[2]) : (sample||observed)&&kind==='w6' ? Math.round(110*Math.sin(.980367276+pose.L_FrontArm)+
      195*Math.sin(2.274936972+pose.L_FrontArm+pose.L_FrontRod)) : leg;
    return {selected,edits:safe,pose,leg:Math.min(270,Math.max(200,height)),collision,transparent,showCom,showAxis,sample,offset};
  },[robot,safe,angles,leg,kind,selected,collision,transparent,showCom,showAxis,sample,offset,observed]);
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
  return <div ref={host} className="ue-work" data-mode={mode} data-aircraft={inspecting}>
    <section className="ue-structure">
      <div className="ue-bar">
        <button aria-pressed={!source&&!signals} onClick={()=>{setSource(false);setSignals(false);}}><MenuIcon name="fleet"/>{main?tr('动力学','Dynamics'):tr('节点画布','Graph')}</button>
        {main&&<>
          <button data-action="signals" aria-pressed={signals&&!source} onClick={()=>{setSource(false);setSignals(!signals);}}>{tr('控制与反馈','Signals')}</button>
          {!signals&&<button data-action="aircraft" aria-pressed={!hideAircraft} onClick={()=>change({aircraft:hideAircraft})}>JSBSim</button>}
          {!signals&&fixed.length>1&&<button data-action="fold" aria-pressed={folded} onClick={()=>{if(!folded)select(robot.root);change({folded:!folded});}}>
            {folded?tr('展开固定件','Show fixed'):tr('折叠固定件','Fold fixed')}</button>}
        </>}
        <button aria-pressed={source} onClick={()=>setSource(true)}><MenuIcon name="code"/>{main?'URDF XML':'XML'}</button>
        <span className="ue-grow"/>
        <span>{tr('{0} 连杆','{0} links',robot.links.size)}</span>
        <span>{tr('{0} 活动关节','{0} movable',robot.channel)}</span>
        {!!robot.loops.length && <span>{tr('{0} 闭环','{0} loops',robot.loops.length)}</span>}
        <b>{invalid?'—':total.toFixed(3)} kg</b>
      </div>
      {!source&&main&&signals&&<div className="ue-tools ue-topology">
        <button data-action="gain" onClick={()=>{try{addGain()}catch(e){actions.fail(String(e));}}}>＋ {tr('控制增益','Control gain')}</button>
        <button onClick={()=>{const s=useFlowStore.getState();const fc=s.nodes.find(n=>n.data.componentType==='flight_control');if(fc)s.setFocusedNodeId(fc.id);else actions.fail(tr('请先添加飞行控制模块','Add flight control first'));}}>{tr('编辑控制器','Edit FCS')}</button>
        <small>{tr('拖线连接控制输出和关节目标，或将反馈接到控制输入。','Wire outputs to drives or feedback to controller inputs.')}</small></div>}
      {!source && !signals && !inspecting && <Topology key={revision+selected} robot={robot} selected={selected} mutate={mutate} invalid={invalid}/>}
      <div className="ue-diagram">
        <div className={main?'ue-main-diagram':'ue-flow'} style={{visibility:source?'hidden':'visible'}}>
          {main ? <JoinedGraph robot={robot} edits={safe} selected={inspecting?'':selected} select={select}
            revision={revision} file={actions.file} mutate={mutate} signals={signals} setSignals={setSignals}
            openSolver={openSolver} fail={actions.fail}>{main}</JoinedGraph>
          : <Graph key={revision} robot={robot} edits={safe} selected={selected} select={select} mutate={mutate}/>}
        </div>
        {source && <pre className="ue-source" tabIndex={0}>{xml}</pre>}
      </div>
      <MuJoCoPanel xml={xml} robot={robot} {...actions} show={show} mount={mount}/>
    </section>
    <section className="ue-render">
      <div className="ue-bar">
        <strong>{tr('三维联动','3D view')}</strong><span className="ue-grow"/>
        {main&&robot.channel>0&&<button data-action="follow" disabled={!!sample} aria-pressed={follow}
          title={tr('跟随当前实例的关节位置，需对应模型和全部关节的新鲜采样。','Follow fresh joint samples for this instance and model.')}
          onClick={()=>setFollow(!follow)}>{tr('跟随','Follow')}</button>}
        <button disabled={!joint||joint.index<0} aria-pressed={showAxis} onClick={()=>setShowAxis(!showAxis)}>{tr('关节轴','Axis')}</button>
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
        <strong>MuJoCo · {sample.t.toFixed(3)} s</strong>
        <span>{tr('总质量','Mass')} {sample.mass.toFixed(4)} kg</span>
        <span>{tr('接触点','Contacts')} {sample.contacts}</span>
        <span>{tr('俯仰','Pitch')} {(sample.rpy[1]*180/Math.PI).toFixed(2)}°</span>
        <span>{tr('高度','Height')} {(-sample.down).toFixed(3)} m</span>
        {joint && joint.index>=0 && <span>J{joint.index} {sample.positions[joint.index]?.toFixed(4)} {joint.type==='prismatic'?'m':'rad'}</span>}
        {!!robot.loops.length && <span>{tr('闭环','Gap')} {(sample.gap*1000).toFixed(3)} mm</span>}
      </div> : follow&&main ? <div className="ue-live">
        <strong>{observed?tr('实例 {0} · 关节反馈','Instance {0} · Joint positions',instance??''):tr('等待同型号实例的全部关节数据','Waiting for all joints on a matching instance')}</strong>
        {observed&&<span>{tr('接触点','Contacts')} <SampleValue path="robot/contact-count"/></span>}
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
        {mapping&&part&&<button type="button" className="ue-info" data-assembly={part.id}
          title={tr('在当前装配草稿定位，不覆盖草稿','Find part in the current workshop draft')}
          onClick={()=>useUrdfSession.setState({locate:{project:mapping.project,id:part.id}})}>
          {tr('定位车间零件','Locate part')} · {part.label}　{part.partId}</button>}
        {main&&selected===robot.root&&<div className="ue-properties ue-feedback" data-action="state-outputs">
          <h4>{tr('状态输出','State outputs')} <button onClick={()=>scopeJoint()}>{tr('示波器','Scope')}</button></h4>
          {baseKeys.map(k=><div key={k}><code>{k}</code><SampleValue path={k}/></div>)}
        </div>}
        {main&&joint&&joint.index>=0&&<div className="ue-properties ue-feedback">
          <h4>J{joint.index} · {tr('控制与反馈','Signals')}
            <button data-action="scope" onClick={()=>scopeJoint(joint)}>{tr('示波器','Scope')}</button>
          </h4>
          {['target','position','rate'].map(k=><div key={k}><code>{jointKey(joint,k)}</code><SampleValue path={jointKey(joint,k)}/></div>)}
        </div>}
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
            <h4>{tr('碰撞体','Collision')} {i+1}
              {link.shapes.length===1&&s.dimensions.length?<select data-action="shape" disabled={invalid} value={s.type}
                onChange={e=>{setCollision(true);mutate({op:'shape',id:link.name,shape:e.target.value});}}>
                {['box','sphere','cylinder'].map(k=><option key={k}>{k}</option>)}</select>:<small>{s.type}</small>}</h4>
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
