import { createContext, type ReactNode } from 'react';
import type { Connection, Edge, EdgeTypes, Node, NodeChange, NodeTypes } from '@xyflow/react';

// Only the rendered graph contains this layer. Aircraft XML, routing and signal
// monitoring must never receive mechanical node IDs or joint connections.
export type Mechanism = {
  nodes:Node[]; edges:Edge[]; nodeTypes:NodeTypes; edgeTypes:EdgeTypes;
  nodeIds:Set<string>; edgeIds:Set<string>; anchor?:string;
  select:(id:string)=>void;
  move:(changes:NodeChange[])=>void;
  reparent:(child:string,parent:string)=>void;
  hideAircraft:boolean;
  valid:(c:Connection)=>boolean;
  connect:(c:Connection)=>void;
  drop:(kind:string,position:{x:number;y:number})=>void;
  fit:ReactNode;
};
export const MechanismContext=createContext<Mechanism|null>(null);
