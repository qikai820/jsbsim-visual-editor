import type { Binding, View } from './binding';
import { create } from 'zustand';
import type { Piece } from '../workshop/construction';
import type { Trial } from '../workshop/f450/assembly';
import type { Sample } from './MuJoCoPanel';

export type Additions = {items:Piece[]; origin:number[]};
export type Source = {name:string; xml:string; path?:string; id?:string; additions?:Additions; trial?:Trial};
export type Layout = {id:string; position:{x:number;y:number}}[];
export type XmlSet = {main:{name:string;xml:string}; references:{name:string;xml:string}[]};
export type Settings = {task:string; grams:number; ramp:number};
export type Embedded = {workshopFiles?:Record<string,string>;json?:Binding; config?:string; assembly?:string;view?:View;model:string; source:Source; layout:Layout; settings?:Settings; opened?:string};
export type Request = {
  xml:string; binding:Record<string,string>; preset:string; ramp:number; additions?:Additions;
  project?:XmlSet;
};
export type Flight = Sample & {
  ned:number[]; cg:number[]; surface:number; active?:boolean; seq?:number; estimate?:number;
  held?:boolean; box?:number[]; boxRpy?:number[]; clearance?:number; support?:number;
  grip?:number; load?:number; points?:number; payload?:number; rpm?:number[]; reaction?:number|null;
  armed?:boolean; offboard?:boolean; airborne?:boolean;
};
export const useUrdfSession = create<{
  locate?:import('./parts').PartLocation;
  focusLink?:string;
  unresolved?:{model:string;error:string;config?:string};
  liveKeys?:string[];
  liveInstance?:string;
  editor?:'file'|'w6'|'arm';
  initialSource?:Source;
  joined?:{model:string;file:string};
  saved?:Embedded;
  layout?:Layout;
  view?:View;
  config?:string;
  configDirty?:boolean;
  settings?:Settings;
  bindingDraft?:{binding:Record<string,string>; issue:string};
  draft?:{source:Source; error:string; dirty:boolean; saved:(path:string)=>void};
  commands?:{save:()=>void; open:()=>void};
  epoch?:number;
  saving?:boolean;
  layoutDirty?:boolean;
  trial?:Request;
}>(()=>({}));

export function restoreStructure(saved?:Embedded) {
  useUrdfSession.setState(s=>({
    unresolved:undefined,liveKeys:undefined,liveInstance:undefined,locate:undefined,focusLink:undefined,editor:saved?'file':undefined,initialSource:saved?.source,
    joined:saved?{model:saved.model,file:saved.source.name}:undefined,
    saved,view:saved?.view,config:saved?.config,configDirty:false,draft:undefined,layout:saved?.layout,settings:saved?.settings,bindingDraft:undefined,
    layoutDirty:false,epoch:(s.epoch??0)+1,
  }));
}

export function detachStructure() {
  const s=useUrdfSession.getState();
  if(s.unresolved)useUrdfSession.setState({unresolved:undefined});
  if (s.joined && !s.draft?.dirty) restoreStructure();
  else if (s.saved || s.joined) useUrdfSession.setState({saved:undefined,joined:undefined,config:undefined,view:undefined,configDirty:false});
}
