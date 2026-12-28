import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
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
import { visualKind, reference } from './examples';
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
    <div><span>{labels[mode]}{joint && joint.index >= 0 && ' · J'+joint.index}</span>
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
  const w6 = visualKind(robot) === 'w6';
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

function FitGraph({revision}:{revision?:number}) {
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
    <button type="button" data-action="fit-jsbsim" onClick={()=>fit('jsbsim')}>JSBSim</button>
    <button type="button" data-action="fit-urdf" onClick={()=>fit('urdf')}>URDF</button>
  </Panel>;
}

const jointTypes = {urdfJoint:SmoothStepEdge,urdfArm:ArmEdge};
const linkTypes = {urdfLink:Card};
const key=(name:string)=>'urdf:'+name;

// Place the mechanism once. Dragging a JSBSim card must not move the robot.
function origin() {
  const visible=useFlowStore.getState().nodes.filter(n=>!n.hidden);
  if (!visible.length) return {x:0,y:0};
  const left=Math.min(...visible.map(n=>n.position.x));
  const right=Math.max(...visible.map(n=>n.position.x+(n.measured?.width??242)));
  const bottom=Math.max(...visible.map(n=>n.position.y+(n.measured?.height??140)));
  return {x:(left+right)/2,y:bottom+95};
}

export function JoinedGraph({children,select,mutate,revision,file,...state}:State & {
  children:ReactNode; select:(id:string)=>void; mutate:(c:Mutation)=>void; revision:number; file:string;
}) {
  const {robot}=state;
  const [start]=useState(origin);
  const [moved,setMoved]=useState(()=>new Map(useUrdfSession.getState().layout?.map(n=>[key(n.id),n.position])));
  const anchor=useFlowStore(s=>s.nodes.find(n=>!n.hidden&&n.data.componentType==='fuselage')?.id);
  const graph=useMemo(()=>{
    const {nodes,edges}=layout(robot);
    const center=(Math.min(...nodes.map(n=>n.position.x))+Math.max(...nodes.map(n=>n.position.x+width)))/2;
    const links=nodes.map(n=>({...n,type:'urdfLink',id:key(n.id),data:{linkKey:n.id},
      deletable:false,selectable:false,
      position:{x:start.x-center+n.position.x,y:start.y+n.position.y}}));
    const joints:Edge[]=edges.map(e=>({...e,id:key(e.id),source:key(e.source),target:key(e.target),
      type:e.type==='arm'?'urdfArm':'urdfJoint',deletable:false,selectable:false}));
    if (anchor) joints.push({
      id:'urdf:binding',source:anchor,sourceHandle:'urdf-model',target:key(robot.root),targetHandle:'top',
      type:'urdfJoint',label:'<urdf> · '+file,labelStyle:{fontSize:15,fill:'var(--text-primary)',fontWeight:600},
      labelBgStyle:{fill:'var(--bg-card)'},labelBgPadding:[9,5],labelBgBorderRadius:5,
      style:{stroke:'#238d95',strokeWidth:2.4,strokeDasharray:'7 4'},
      reconnectable:false,deletable:false,selectable:false,
    });
    return {nodes:links,edges:joints,anchor,nodeTypes:linkTypes,edgeTypes:jointTypes,
      nodeIds:new Set(links.map(n=>n.id)),edgeIds:new Set(joints.map(e=>e.id))};
  },[robot,start,anchor,file]);
  const nodes=useMemo(()=>graph.nodes.map(n=>moved.has(n.id)?{...n,position:moved.get(n.id)!}:n),[graph,moved]);
  useLayoutEffect(()=>{
    useUrdfSession.setState({layout:nodes.map(n=>({id:n.data.linkKey,position:n.position}))});
  },[nodes]);
  const layer:Mechanism={...graph,nodes,fit:<FitGraph revision={revision}/>,
    select:id=>select(id.slice(5)),
    move(changes) {
      const moves=changes.filter(c=>c.type==='position' && c.position && graph.nodeIds.has(c.id));
      if (!moves.length) return;
      useUrdfSession.setState({layoutDirty:true});
      setMoved(prev=>{
        const next=new Map(prev);
        for (const change of moves) if (change.type==='position' && change.position) next.set(change.id,change.position);
        return next;
      });
    },
    reparent(child,parent) {
      if (!graph.nodeIds.has(child)||!graph.nodeIds.has(parent)) return;
      mutate({op:'parent',id:child.slice(5),parent:parent.slice(5)});
    },
  };
  return <Data.Provider value={state}><MechanismContext.Provider value={layer}>
    {children}
  </MechanismContext.Provider></Data.Provider>;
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
