import {Handle,Position,type Connection,type Edge,type Node,type NodeProps} from '@xyflow/react';
import {useFlowStore} from '../store/flowStore';
import {useSignalMonitorStore,sampleText} from '../store/signalMonitorStore';
import {canonicalMonitorProperty,propertyBinding} from '../sim/monitorIdentity';
import {extractOutputSignal,extractInputSignals,type ChannelItem} from '../utils/signalGraph';
import {value,type Changes,type Joint,type Robot} from './model';
import {uiText as tr} from '../i18n';

type Channel={name:string;items:ChannelItem[]};
type Owner={id:string;data:{componentType:string;params:Record<string,any>}};
export const jointKey=(j:Joint,key:string)=>'robot/joint['+j.index+']/'+key;
function read(n:Owner):Channel[]{
  const parsed=JSON.parse(n.data.params.channels||'[]');
  if(!Array.isArray(parsed)||parsed.some(c=>!Array.isArray(c?.items)||c.items.some((i:any)=>!i||typeof i.type!=='string')))throw Error('无效的控制通道');
  return parsed;
}
function signal(item:ChannelItem){
  const name=extractOutputSignal(item);
  return name.includes('/')?name:'fcs/'+name.toLowerCase().replace(/ /g,'-');
}
function entries(nodes:Owner[],display=false){
  return nodes.filter(n=>['flight_control','system'].includes(n.data.componentType)&&!n.data.params.disabled).flatMap(owner=>{
    let channels:Channel[];
    try {channels=read(owner);} catch(error){if(display)return [];throw error;}
    return channels.flatMap((c,i)=>c.items.flatMap((item,j)=>item.disabled?[]:[{owner,channels,item,id:'io:'+owner.id+':'+i+':'+j}]));
  });
}
const jointId=(j:Joint)=>'drive:'+j.index;
function endpoint(robot:Robot,c:Connection,edits:Changes){
  const active=robot.joints.filter(j=>j.index>=0);
  const from=active.find(j=>jointId(j)===c.source);
  const to=active.find(j=>jointId(j)===c.target);
  const items=entries(useFlowStore.getState().nodes);
  const input=items.find(e=>e.id===c.target);
  const output=items.find(e=>e.id===c.source);
  if(to&&c.targetHandle==='target'&&output&&c.sourceHandle==='value'&&output.item.name&&
    (!to.drive||value(to.drive,edits)!=='passive'))return {to,output,items};
  if(from&&input&&['rate','position'].includes(c.sourceHandle??'')&&c.targetHandle?.startsWith('input-'))
    return {from,input,index:Number(c.targetHandle.slice(6)),items};
}
export function validSignal(robot:Robot,c:Connection,edits:Changes){
  try{return !!endpoint(robot,c,edits);}catch{return false;}
}

// The graph is a projection of real channel items. No separate, executable
// wiring table is stored alongside the aircraft XML.
export function wireSignal(robot:Robot,c:Connection,edits:Changes){
  const result=endpoint(robot,c,edits);
  if(!result)return;
  const {updateNodeParams,nodes}=useFlowStore.getState();
  if(result.to){
    const target=jointKey(result.to,'target');
    const src=signal(result.output.item);
    if(result.items.some(e=>canonicalMonitorProperty(signal(e.item))===canonicalMonitorProperty(target)))throw Error('关节已有控制源，请先在控制通道中解除原输出');
    const owner=nodes.find(n=>n.data.componentType==='flight_control'&&!n.data.params.disabled);
    if(!owner)throw Error('请先添加飞行控制模块');
    const channels=read(owner);
    const name='fcs/jve-drive-'+result.to.index;
    if(result.items.some(e=>signal(e.item)===name))throw Error('已有同名驱动 '+name);
    const item:ChannelItem={name,type:'pure_gain',componentProps:{input:{value:src},gain:{value:'1'},output:{value:target}}};
    channels.push({name:'MuJoCo · '+result.to.name,items:[item]});
    updateNodeParams(owner.id,{channels:JSON.stringify(channels)});
  }else if(result.input&&result.from){
    const {owner,item,channels}=result.input;
    const p=item.componentProps!;
    const next=jointKey(result.from,c.sourceHandle!);
    const previous=Array.isArray(p.inputs)?p.inputs[result.index]:p.input?.value;
    if(previous&&previous!==next&&!confirm(tr('将 {0} 的输入 {1} 换成 {2}？','Replace {0} input {1} with {2}?',item.name,previous,next)))return;
    if(Array.isArray(p.inputs))p.inputs[result.index]=next;
    else if(p.input)p.input.value=next;
    else throw Error('该输入请在飞行控制子画布编辑');
    updateNodeParams(owner.id,{channels:JSON.stringify(channels)});
  }
}

export const baseKeys=['robot/base/north-m','robot/base/east-m','robot/base/down-m','robot/contact-count'];
export function scopeJoint(j?:Joint,position={x:100,y:120}){
  const s=useSignalMonitorStore.getState();
  const bindings=(j?['position','rate','target'].map(k=>jointKey(j,k)):baseKeys).map(k=>propertyBinding(k));
  const existing=s.project.scopes.find(scope=>scope.graph==='main'&&bindings.every(b=>scope.channels.some(c=>c.key===b.key)));
  if(existing){useSignalMonitorStore.setState({openScope:existing.id});return;}
  const id=s.addScope('main',position);
  s.bindScope(id,bindings);
  if(useSignalMonitorStore.getState().error){s.removeScope(id);return;}
  s.patchScope(id,{title:j?'J'+j.index+' · '+j.name:tr('基座与接触','Base and contacts')});
  useSignalMonitorStore.setState({openScope:id});
}
export function SampleValue({path}:{path:string}){
  const model=useFlowStore(s=>s.aircraft.name);
  const reading=useSignalMonitorStore(s=>{
    if(s.running[s.instance]&&!s.running[s.instance].generation.startsWith(model+':'))return tr('— · 模型不匹配','— · Model mismatch');
    const v=sampleText(propertyBinding(path),s.instance,s);
    return v.text+' · '+v.status;
  });
  return <small>{reading}</small>
}
export function SignalCard({data}:NodeProps){
  if(data.event)return <div className="ue-fold ue-script">
    <strong>{tr('脚本事件','Script event')} · {String(data.event)}</strong>
    <span title={String(data.signal)}>{String(data.signal)}</span>
    <span>{tr('目标值','Target')} {String(data.value)}</span>
    <Handle type="source" id="value" position={Position.Right} isConnectable={false}/>
  </div>;
  const joint=data.joint as Joint|undefined;
  const inputs=data.inputs as string[];
  return <div className={'ue-io '+(joint?'ue-drive':'')}>
    <strong title={String(data.title)}>{String(data.title)}</strong>
    {joint?<><span>J{joint.index} · {joint.type}</span>
      {!!data.driven&&<Handle type="target" position={Position.Left} id="target" title={jointKey(joint,'target')}/>}
      {['position','rate'].map((k,i)=><div key={k}>{k}<Handle type="source" id={k} title={jointKey(joint,k)} position={Position.Right} style={{top:65+21*i}}/></div>)}
      <button className="nodrag" onClick={()=>scopeJoint(joint)}>{tr('示波器','Scope')}</button></>:
      <><span title={String(data.signal)}>{String(data.signal)}</span>
      {inputs.map((input,i)=><Handle key={i} type="target" id={'input-'+i} title={input} position={Position.Left} style={{top:(i+1)*100/(inputs.length+1)+'%'}}/>)}
      <Handle type="source" position={Position.Right} id="value" title={String(data.signal)}/></>}
  </div>;
}

export function signalGraph(robot:Robot,owners:Owner[],edits:Changes,script?:string){
  const nodes:Node[]=[],edges:Edge[]=[];
  const producers=new Map<string,{source:string;sourceHandle:string}>();
  const active=robot.joints.filter(j=>j.index>=0);
  const items=entries(owners,true).filter(e=>!!e.item.name);
  const routes:{target:string;targetHandle:string;input:string}[]=[];
  const add=(id:string,x:number,y:number,data:Record<string,unknown>,height=84)=>{
    nodes.push({id,data,type:'mujocoSignal',position:{x,y},width:228,height,draggable:false,deletable:false,selectable:false});
  };
  active.forEach((j,i)=>{
    add(jointId(j),476,i*174,{title:j.name,joint:j,driven:!j.drive||value(j.drive,edits)!=='passive'},132);
    for(const k of ['position','rate'])producers.set(canonicalMonitorProperty(jointKey(j,k)),{source:jointId(j),sourceHandle:k});
    routes.push({target:jointId(j),targetHandle:'target',input:jointKey(j,'target')});
  });
  let y=0;
  for(const {id,item,owner} of items){
    const output=signal(item);
    const p=item.componentProps;
    const inputs=Array.isArray(p?.inputs)?p.inputs:p?.input?[p.input.value]:[];
    const height=Math.max(80,inputs.length*18);
    add(id,0,y,{title:item.name,owner:owner.id,signal:output,inputs},height);
    y+=height+28;
    producers.set(canonicalMonitorProperty(output),{source:id,sourceHandle:'value'});
    inputs.forEach((input:string,i:number)=>routes.push({input,target:id,targetHandle:'input-'+i}));
  }
  // Show script events separately from continuously evaluated FCS components.
  if(script){
    const doc=new DOMParser().parseFromString(script,'application/xml');
    const assignments=Array.from(doc.querySelectorAll('runscript > run > event > set[name][value]'));
    for(const j of active){
      const target=jointKey(j,'target');
      const writes=assignments.filter(e=>e.getAttribute('name')===target);
      if(!writes.length||producers.has(canonicalMonitorProperty(target)))continue;
      const e=writes[0],id='script:'+j.index;
      add(id,0,y,{signal:target,event:e.parentElement?.getAttribute('name')||'1',
        value:e.getAttribute('value')+(writes.length>1?' …':'')},90);
      y+=118;
      producers.set(canonicalMonitorProperty(target),{source:id,sourceHandle:'value'});
    }
  }
  for(const r of routes){
    const source=producers.get(canonicalMonitorProperty(String(r.input).replace(/^-/,'').trim()));
    if(!source||source.source===r.target)continue;
    edges.push({id:'joint-wire-'+edges.length,...source,target:r.target,targetHandle:r.targetHandle,
      type:'smoothstep',label:r.input,deletable:false,selectable:false,reconnectable:false,
      style:{stroke:source.sourceHandle==='value'?'#9359b4':'#3678bb',strokeWidth:2,strokeDasharray:'6 3'}});
  }
  return {nodes,edges};
}


export function addGain(){
  const {nodes,updateNodeParams}=useFlowStore.getState();
  const owner=nodes.find(n=>n.data.componentType==='flight_control'&&!n.data.params.disabled);
  if(!owner)throw Error('请先添加飞行控制模块');
  const channels=read(owner);
  let i=1;
  const used=entries(nodes);
  while(used.some(e=>signal(e.item)==='fcs/jve-gain-'+i))i++;
  channels.push({name:'MuJoCo gain '+i,items:[{name:'fcs/jve-gain-'+i,type:'pure_gain',componentProps:{input:{value:'0'},gain:{value:'1'}}}]});
  updateNodeParams(owner.id,{channels:JSON.stringify(channels)});
}

export function requireStableChannels(before:Robot,after:Robot){
  const active=(r:Robot)=>r.joints.filter(j=>j.index>=0).map(j=>j.name);
  const a=active(before),b=active(after);
  const watched=useSignalMonitorStore.getState().project;
  const props=entries(useFlowStore.getState().nodes).flatMap(e=>[signal(e.item),...extractInputSignals(e.item)]);
  props.push(...watched.scopes.flatMap(s=>s.channels.map(c=>c.key)),...Object.values(watched.labels).flatMap(l=>l.bindings.map(c=>c.key)));
  for(const key of props){
    const m=key.match(/robot\/joint(?:\[(\d+)\])?\//);
    if(!m)continue;
    const idx=Number(m[1]??0);
    if(a[idx]!==b[idx])throw Error('J'+idx+' 已有控制或监视连接，请先解除，避免重排后误接到其他关节。');
  }
}
