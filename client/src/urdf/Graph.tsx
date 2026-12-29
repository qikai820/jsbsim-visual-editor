import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import {SignalCard,signalGraph,wireSignal,validSignal} from './signals';
import type {Joint} from './model';
import type {View} from './binding';
import {useJve} from '../project/state';
import { useUrdfSession } from './session';
import { useFlowStore } from '../store/flowStore';
import { MechanismContext, type Mechanism } from './canvasBridge';
import {
  Background, BaseEdge, Controls, Handle, Panel, Position, ReactFlow, SmoothStepEdge, useReactFlow, useStore,
  getViewportForBounds, useNodesInitialized,
  type Edge, type EdgeProps, type Node, type NodeProps,
} from '@xyflow/react';
import dagre from 'dagre';
import { uiText as tr } from '../i18n';
import { visualKind, reference, fixedW6 } from './examples';
import { value, type Changes, type Robot, type Mutation } from './model';

type State = {robot: Robot; edits: Changes; selected: string};
const Data = createContext<State | null>(null);
const width = 152;
const height = 68;

function Card({id:nodeId,data}: NodeProps) {
  const id=String(data.linkKey??nodeId);
  const {robot, edits, selected} = useContext(Data)!;
  const joint = robot.incoming.get(id);
  const link = robot.links.get(id);
  const mass = link?.inertia[0];
  const loop = robot.loops.findIndex(l => l.id === id);
  const mode = !link ? 'loop' : !joint ? 'root' : joint.drive ? value(joint.drive,edits) : 'fixed';
  const labels: Record<string,string> = {
    root: tr('根连杆','Root'), fixed: tr('固定','Fixed'), passive:tr('被动','Passive'),
    servo:tr('位置驱动','Servo'), torque:tr('扭矩驱动','Torque'), loop:tr('闭环约束','Loop'),
  };
  return <div className={'ue-node ue-' + mode} data-id={id} data-current={selected === id} title={joint?.name ?? id}>
    <Handle type="target" position={Position.Top} id="top" isConnectable={!!joint}
      title={tr('从新父节点的底部拖到此处','Drop the new parent connection here')}/>
    <Handle type="target" position={Position.Left} id="left" isConnectable={false}/>
    <Handle type="target" position={Position.Right} id="right" isConnectable={false}/>
    <Handle type="source" position={Position.Left} id="west" isConnectable={false}/>
    <Handle type="source" position={Position.Right} id="east" isConnectable={false}/>
    <Handle type="source" position={Position.Bottom} id="bottom" isConnectable={!!link}
      title={tr('拖到子节点顶部以重连','Drag to a child to reparent')}/>
    <strong>{link ? id : 'Loop ' + (loop+1)}</strong>
    <div><span>{mode==='servo'&&joint?.type==='continuous'?tr('速度驱动','Velocity'):labels[mode]}{joint && joint.index >= 0 && ' · J'+joint.index}</span>
      {mass && <small>{Math.round(1000*Number(value(mass,edits)))} g</small>}</div>
  </div>;
}

// Route the motor branch through the gap between the two fixed hip mounts.
function ArmEdge({sourceX:x,sourceY:y,targetX:a,targetY:b,...props}: EdgeProps) {
  const lane = a + (props.data?.front ? 87 : -87);
  const path = 'M'+x+' '+y+' V'+(y+19)+' H'+lane+' V'+(b-18)+' H'+a+' V'+b;
  return <BaseEdge path={path} style={props.style}/>;
}
const nodeTypes = {link:Card};
const edgeTypes = {arm:ArmEdge};

function layout(robot: Robot) {
  const w6 = visualKind(robot) === 'w6' && !fixedW6(robot);
  const ids = [...robot.links.keys(),...robot.loops.map(l=>l.id)];
  const graph = new dagre.graphlib.Graph().setGraph({ranksep:50,nodesep:33}).setDefaultEdgeLabel(()=>({}));
  for (const id of ids) graph.setNode(id,{width,height});
  const edges: Edge[] = [];
  function connection(source:string,target:string,loop=false) {
    graph.setEdge(source,target);
    const edge: Edge & {pathOptions?:{offset:number}} = {
      source, target, id:'connection-'+edges.length, type:'smoothstep', sourceHandle:'bottom', targetHandle:'top',
      reconnectable:loop ? false : 'source',
      style:loop ? {stroke:'#cb8b26',strokeWidth:2,strokeDasharray:'6 4'} : {stroke:'#869cb4',strokeWidth:1.8},
    };
    if (w6) {
      edge.pathOptions = {offset:8};
      if (source === robot.root && reference.w6.links.has(target) && target.endsWith('Arm')) {
        edge.type = 'arm';
        edge.data = {front:target.includes('Front')};
      } else if (target === 'Electrics') {
        edge.sourceHandle = 'west'; edge.targetHandle = 'right';
      } else if (target === 'Top' || target.endsWith('_Wheel')) {
        edge.sourceHandle = 'east'; edge.targetHandle = 'left';
      }
      if (loop) edge.targetHandle = source.includes('Front') ? 'left' : 'right';
    }
    edges.push(edge);
  }
  robot.joints.forEach(j=>connection(j.parent,j.child));
  for (const l of robot.loops) {
    connection(l.a,l.id,true);
    connection(l.b,l.id,true);
  }
  const positions = new Map<string,{x:number;y:number}>();
  if (w6) {
    positions.set('Body',{x:271,y:0});
    positions.set('Electrics',{x:40,y:0});
    positions.set('Top',{x:502,y:0});
    for (const [side,x] of [['L_',0],['R_',368]] as const) {
      for (const [tag,dx] of [['Front',0],['Rear',174]] as const) {
        for (const [part,y] of [['Hip',106],['Arm',210],['Rod',314]] as const)
          positions.set(side+tag+part,{x:x+dx,y});
      }
      positions.set(side+'WheelMotor',{x,y:546});
      positions.set(side+'Wheel',{x:x+174,y:546});
    }
    const rows=[0,0];
    robot.loops.forEach(loop=>{
      const left=loop.a.startsWith('L_');
      const row=rows[left?0:1]++;
      positions.set(loop.id,{x:left?87:455,y:row?546+row*100:423});
    });
    let extra=0;
    for(const name of robot.links.keys()) {
      if (!positions.has(name)) {
        positions.set(name,{x:736+186*Math.floor(extra/6),y:106*(extra%6)});
        extra++;
      }
    }
  } else {
    dagre.layout(graph);
    for (const id of ids) {
      const {x,y} = graph.node(id);
      positions.set(id,{x:x-width/2,y:y-height/2});
    }
  }
  const nodes: Node[] = ids.map(id=>({id,position:positions.get(id)!,type:'link',data:{},width,height}));
  return {nodes,edges};
}

function FitGraph({revision,toggle,hidden}:{revision?:number;toggle?:()=>void;hidden?:boolean}) {
  const {fitView,getNodes,getNodesBounds,setViewport} = useReactFlow();
  const initialized=useNodesInitialized();
  const width = useStore(s=>s.width);
  const height = useStore(s=>s.height);
  const joined=revision!==undefined;
  const ready=!!(width && height && initialized);
  const fit=(scope?:'jsbsim'|'urdf')=>{
    if (!joined) return fitView({padding:.075,maxZoom:1.32});
    // fitView queues a node update. The aircraft store filters empty model
    // changes, so that update can otherwise land in the middle of a drag.
    const nodes=getNodes().filter(n=>!n.hidden && (!scope || (n.type==='urdfLink')===(scope==='urdf')));
    if (nodes.length) return setViewport(getViewportForBounds(getNodesBounds(nodes),width,height,.05,1.32,
      {top:'52px',bottom:'18px',x:'30px'}));
  };
  // Switching inspectors changes the available area. Preserve a user's zoom
  // and pan in the shared view until the topology changes or they refit.
  const resizeKey=joined?'':width+'x'+height;
  useEffect(()=>{
    if (ready) void fit();
  },[ready,resizeKey,fitView,revision]);
  if (!joined) return null;
  return <Panel position="top-right" className="canvas-node-density ue-focus nodrag nopan">
    <button type="button" data-action="fit-all" onClick={()=>fit()}>{tr('全图','Fit all')}</button>
    <button type="button" data-action="fit-jsbsim" onClick={()=>hidden?toggle?.():fit('jsbsim')}>JSBSim</button>
    <button type="button" data-action="fit-urdf" onClick={()=>fit('urdf')}>URDF</button>
  </Panel>;
}

function SolverCard({data}:NodeProps) {
  const draft=useUrdfSession(s=>s.bindingDraft?.binding);
  const json=useUrdfSession(s=>s.saved?.json);
  const cfg=useUrdfSession(s=>s.config);
  const b=draft??json;
  const dt=cfg?JSON.parse(cfg).runtime?.dt:undefined;
  return <div className="ue-solver" data-action="solver">
    <Handle type="target" id="top" position={Position.Top} isConnectable={false}/>
    <Handle type="target" id="model" position={Position.Left} isConnectable={false}/>
    <Handle type="source" id="state" position={Position.Right} isConnectable={false}/>
    <b>{b?.backend==='combined'?'JSBSim + MuJoCo':'MuJoCo'}</b><small>{json?'JSON':'XML'} · {String(data.file)}</small>
    <span>{dt?dt*1000+' ms · ':''}{tr('{0} 子步','{0} substeps',b?.substeps??2)} · {b?.backend==='combined'?tr('挂载','Mounted'):b?.fixed_base==='true'?tr('固定基座','Fixed'):tr('自由基座','Free')}</span>
    <Handle type="source" id="bottom" position={Position.Bottom} isConnectable={false}/>
  </div>;
}
function SummaryCard({data}:NodeProps){
  const config=useUrdfSession(s=>s.config);
  const rate=config?JSON.parse(config).mcap?.rateHz:undefined;
  return data.outputs?<div className="ue-fold ue-outputs" data-action="mujoco-status">
    <Handle id="input" type="target" position={Position.Left} isConnectable={false}/>
    <strong>{tr('状态输出','State outputs')}</strong>
    <span>{tr('基座位置 · 接触数','Base · Contacts')}</span>
    <span>{rate?'MCAP · '+rate+' Hz':tr('监视信号','Monitor')}</span>
  </div>:<div className="ue-fold ue-airframe" data-action="mujoco-aircraft">
    <strong>JSBSim</strong><span>{tr('机身 · 飞行控制','Airframe · FCS')}</span>
    <span>{tr('展开模型','Show aircraft')} ＋</span>
    <Handle id="output" type="source" position={Position.Right} isConnectable={false}/>
  </div>;
}
function FoldCard({data}:NodeProps){
  return <div className="ue-fold"><Handle type="target" id="top" position={Position.Top} isConnectable={false}/>
    <strong>{tr('固定连接','Fixed links')} · {String(data.count)}</strong><span>{tr('展开零件清单','Show parts')} ＋</span></div>
}
const jointTypes = {urdfJoint:SmoothStepEdge,urdfArm:ArmEdge};
const linkTypes = {urdfLink:Card,mujocoSolver:SolverCard,mujocoSummary:SummaryCard,mujocoGroup:FoldCard,mujocoSignal:SignalCard};
const key=(name:string)=>'urdf:'+name;
const solver='mujoco:solver',fixed='mujoco:fixed';

function origin() {
  const visible=useFlowStore.getState().nodes.filter(n=>!n.hidden);
  if (!visible.length) return {x:0,y:0};
  const left=Math.min(...visible.map(n=>n.position.x));
  const right=Math.max(...visible.map(n=>n.position.x+(n.measured?.width??242)));
  const bottom=Math.max(...visible.map(n=>n.position.y+(n.measured?.height??140)));
  return {x:(left+right)/2,y:bottom+150};
}

export function JoinedGraph({children,select,mutate,revision,file,signals,setSignals,fail,openSolver,...state}:State & {
  children:ReactNode; select:(id:string)=>void; mutate:(c:Mutation)=>void; revision:number; file:string;
  signals:boolean;setSignals:(s:boolean)=>void;fail:(s:string)=>void;openSolver:()=>void;
}) {
  const {robot}=state;
  const [start]=useState(origin);
  const [moved,setMoved]=useState(()=>new Map(useUrdfSession.getState().layout?.map(n=>[key(n.id),n.position])));
  const owners=useFlowStore(s=>s.nodes);
  const anchor=owners.find(n=>!n.hidden&&n.data.componentType==='fuselage')?.id;
  const view=useUrdfSession(s=>s.view);
  const json=useUrdfSession(s=>s.saved?.json);
  const saved=useUrdfSession(s=>s.saved);
  const scriptPath='scripts/'+saved?.model+'.xml';
  const runtimeScript=useJve(s=>s.project?.models.find(m=>m.name===saved?.model)?.runtime[scriptPath]);
  const script=typeof runtimeScript==='string'?runtimeScript:saved?.workshopFiles?.[scriptPath];
  const compact=json?.backend==='mujoco';
  const hideAircraft=signals||!(view?.aircraft??!compact);
  const leaves=useMemo(()=>robot.joints.filter(j=>j.parent===robot.root&&j.type==='fixed'&&
    !robot.joints.some(c=>c.parent===j.child)&&!robot.loops.some(l=>l.a===j.child||l.b===j.child)).map(j=>j.child),[robot]);
  const fold=leaves.length>1&&(view?.folded??(leaves.length>5&&leaves.length+robot.channel===robot.joints.length));
  const change=(patch:Partial<View>)=>useUrdfSession.setState({view:{...view,...patch},layoutDirty:true});
  useEffect(()=>{if(fold&&leaves.includes(state.selected))change({folded:false});},[state.selected]);
  const graph=useMemo(()=>{
    const {nodes,edges}=layout(robot);
    const center=(Math.min(...nodes.map(n=>n.position.x))+Math.max(...nodes.map(n=>n.position.x+width)))/2;
    const flat=leaves.length>5 && robot.joints.every(j=>j.parent===robot.root);
    const main=nodes.filter(n=>!leaves.includes(n.id)&&n.id!==robot.root);
    const links:Node[]=nodes.map(n=>{
      const i=leaves.indexOf(n.id);
      const local=!flat?{x:n.position.x-center,y:n.position.y}
        :i>=0?{x:(i%4-1.5)*190-width/2,y:420+Math.floor(i/4)*120}
        :n.id===robot.root?{x:-width/2,y:0}
        :{x:(main.indexOf(n)-(main.length-1)/2)*304-width/2,y:162};
      const id=key(n.id);
      return {...n,id,type:'urdfLink',data:{linkKey:n.id},hidden:fold&&i>=0,deletable:false,selectable:false,
        position:{x:start.x+local.x,y:start.y+local.y+145}};
    });
    const joints:Edge[]=edges.filter(e=>!fold||!leaves.includes(e.target)).map(e=>({...e,id:key(e.id),source:key(e.source),target:key(e.target),
      type:e.type==='arm'?'urdfArm':'urdfJoint',deletable:false,selectable:false,
      style:e.style?.strokeDasharray?e.style:{stroke:'#228979',strokeWidth:2}}));
    const root=links.find(n=>n.id===key(robot.root))!;
    const cx=root.position.x+width/2;
    const addEdge=(id:string,source:string,target:string,handle='bottom')=>joints.push({
      id,source,target,sourceHandle:handle,targetHandle:'top',type:'urdfJoint',
      style:{stroke:source===anchor?'#768ea6':'#148974',strokeWidth:2.4},reconnectable:false,deletable:false,selectable:false});
    if(fold){
      links.push({id:fixed,position:{x:cx+(flat?-92:418),y:root.position.y+(flat?302:100)},data:{count:leaves.length},type:'mujocoGroup',draggable:false,
        width:184,height:70,deletable:false,selectable:false});
      addEdge('mujoco:group',root.id,fixed);
    }
    links.push({id:solver,type:'mujocoSolver',position:view?.solver??{x:cx-115,y:start.y},data:{file},width:230,height:90,deletable:false,selectable:false});
    addEdge('mujoco:root',solver,root.id);
    if(hideAircraft&&!signals){
      const {x,y}=links.find(n=>n.id===solver)!.position;
      for(const outputs of [false,true]){
        const id=outputs?'mujoco:status':'mujoco:aircraft';
        links.push({id,type:'mujocoSummary',data:{outputs},draggable:false,deletable:false,selectable:false,
          position:{x:x+(outputs?300:-254),y},width:184,height:90});
        joints.push({id:id+'-ref',source:outputs?solver:id,target:outputs?id:solver,
          sourceHandle:outputs?'state':'output',targetHandle:outputs?'input':'model',type:'urdfJoint',
          style:{stroke:outputs?'#397ab9':'#8857ac',strokeWidth:2,strokeDasharray:'6 4'},
          selectable:false,deletable:false,reconnectable:false});
      }
    }
    if(anchor&&!hideAircraft)addEdge('urdf:binding',anchor,solver,'urdf-model');
    return {nodes:links,edges:joints};
  },[robot,start,anchor,file,view?.solver,fold,leaves,hideAircraft,signals]);
  const structure=useMemo(()=>graph.nodes.map(n=>moved.has(n.id)?{...n,position:moved.get(n.id)!}:n),[graph,moved]);
  useLayoutEffect(()=>{
    const layout=structure.filter(n=>n.type==='urdfLink').map(n=>({id:String(n.data.linkKey),position:n.position}));
    useUrdfSession.setState({layout});
  },[structure]);
  const {nodes,edges}=useMemo(()=>signals?signalGraph(robot,owners,state.edits,script):{nodes:structure,edges:graph.edges},[signals,robot,owners,structure,graph,state.edits,script]);
  const layer:Mechanism={nodes,edges,anchor,nodeTypes:linkTypes,edgeTypes:jointTypes,hideAircraft,
    nodeIds:new Set(nodes.map(n=>n.id)),edgeIds:new Set(edges.map(e=>e.id)),
    fit:<FitGraph revision={revision*10+Number(fold)+Number(signals)*2+Number(hideAircraft)*4}
      toggle={()=>{setSignals(false);change({aircraft:true});}} hidden={hideAircraft} />,
    select(id){
      if(id==='mujoco:aircraft'){change({aircraft:true});return;}
      if(id==='mujoco:status'){select(robot.root);return;}
      if(id===solver){select(robot.root);openSolver();return;}
      if(id===fixed){change({folded:false});return;}
      const data=nodes.find(n=>n.id===id)?.data;
      if(data?.joint)select((data.joint as Joint).child);
      else if(data?.owner)useFlowStore.getState().setFocusedNodeId(String(data.owner));
      else if(id.startsWith('urdf:'))select(id.slice(5));
    },
    valid:c=>signals?validSignal(robot,c,state.edits):
      c.sourceHandle==='bottom'&&c.targetHandle==='top'&&c.source.startsWith('urdf:')&&c.target.startsWith('urdf:')&&
      !!robot.incoming.get(c.target.slice(5))&&robot.links.has(c.source.slice(5))&&c.source!==c.target,
    connect(c){
      if(!layer.valid(c))return;
      try{if(signals)wireSignal(robot,c,state.edits);else layer.reparent(c.target,c.source);}
      catch(e){fail(String(e));}
    },
    drop(kind,position){
      if(kind==='solver'){layer.select(solver);return;}
      if(kind==='signals'){setSignals(true);return;}
      setSignals(false);
      const parent=robot.links.has(state.selected)?state.selected:robot.root;
      if(['box','cylinder','sphere'].includes(kind)){mutate({op:'shape',id:parent,shape:kind});return;}
      if(kind==='loop'){document.querySelector<HTMLButtonElement>('.ue-integrated [data-action=loop]')?.click();return;}
      if(!['fixed','continuous','revolute','prismatic'].includes(kind))return;
      let i=1;
      while(robot.links.has('Link_'+i))i++;
      const name='Link_'+i;
      change({folded:false});
      setMoved(prev=>new Map(prev).set(key(name),position));
      mutate({op:'add',parent,name,type:kind});
    },
    move(changes) {
      for(const c of changes){
        if(c.type!=='position'||!c.position||!layer.nodeIds.has(c.id))continue;
        if(c.id===solver)change({solver:c.position});
        else if(c.id.startsWith('urdf:')){
          useUrdfSession.setState({layoutDirty:true});
          setMoved(prev=>new Map(prev).set(c.id,c.position!));
        }
      }
    },
    reparent(child,parent) {
      if(!child.startsWith('urdf:')||!parent.startsWith('urdf:'))return;
      mutate({op:'parent',id:child.slice(5),parent:parent.slice(5)});
    },
  };
  return <Data.Provider value={state}><MechanismContext.Provider value={layer}>{children}</MechanismContext.Provider></Data.Provider>;
}
export default function Graph({select,mutate,...state}: State & {select:(id:string)=>void; mutate:(c:Mutation)=>void}) {
  const {nodes,edges} = useMemo(()=>layout(state.robot),[state.robot]);
  return <Data.Provider value={state}>
    <ReactFlow defaultNodes={nodes} defaultEdges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      minZoom={.08} maxZoom={2.4}
      deleteKeyCode={null} edgesFocusable={false}
      onConnect={c=>mutate({op:'parent',id:c.target,parent:c.source})}
      onReconnect={(edge,c)=>mutate({op:'parent',id:edge.target,parent:c.source})}
      onNodeClick={(_,node)=>select(node.id)} onNodeDragStart={(_,node)=>select(node.id)}
      onNodeDoubleClick={(_,node)=>select(node.id)} proOptions={{hideAttribution:true}}>
      <FitGraph/>
      <Background gap={18} size={1} color="#9eafc3"/>
      <Controls showInteractive={false}/>
    </ReactFlow>
  </Data.Provider>;
}
