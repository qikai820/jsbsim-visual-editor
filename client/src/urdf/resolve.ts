import {invoke} from '@tauri-apps/api/core';
import {isTauri,type CheckedEditorModel} from '../utils/tauriApi';
import {restoreStructure,useUrdfSession,type Embedded} from './session';
import {modelStorage} from '../utils/modelStorage';
import {readRemoteBaseline} from '../utils/modelChanges';
import {isSlotModel} from '../workshop/slots';
import {useFlowStore} from '../store/flowStore';

// Only files in this load transaction (or a verified local source) may join
// the current aircraft. Do not resolve a basename against example models.
export async function resolveStructure(model:string,data:any,checked?:CheckedEditorModel|null,source?:string,xml?:string):Promise<Embedded|undefined>{
  const files=checked?.workshopFiles;
  if(files) {
    const embedded=(await import('./binding')).fromRuntime(model,data.aircraft,files);
    return embedded && {...embedded,workshopFiles:files};
  }
  if(!isTauri || (!source && !data.aircraft?.urdf && !checked?.environment?.includes('"dynamics"'))) return;
  const main=xml??data.sourceXml;
  if(!main)return;
  const path='aircraft/'+model+'/'+model+'.xml';
  const config=data.xmlFiles?.find((f:any)=>f.category==='main')?.userModel?.config??checked?.environment;
  const inputs:Record<string,string>={[path]:main};
  if(config)inputs['config/models/'+model+'.json']=config;
  for(const f of data.referenceFiles??[]){
    if(typeof f.xml==='string' && f.name)inputs[f.name.includes('/')?f.name:'aircraft/'+model+'/'+f.name]=f.xml;
  }
  const runtime=await invoke<Record<string,unknown>>('jve_collect',{model,source:source||null,offline:false,files:inputs});
  if(runtime)return (await import('./binding')).fromRuntime(model,data.aircraft,runtime);
}

// Do not publish a warning until the pending load actually replaces the canvas.
export function reportMissing(data:any,error:unknown,raw?:string|null){
  let json;
  if(!data.aircraft?.urdf&&raw){
    try{
      const d=JSON.parse(raw).dynamics;
      if(d&&['mujoco','bullet','combined'].includes(d.backend))json=d;
    }catch{/* A malformed config is reported in the model log. */}
  }
  if(!json&&!data.aircraft?.urdf)return;
  return {warning:{model:data.aircraft.name,error:String(error),config:raw??undefined}};
}

export function applyResolved(result?:Embedded|ReturnType<typeof reportMissing>){
  if(!result)return;
  if('warning' in result)useUrdfSession.setState({unresolved:result.warning});
  else restoreStructure(result);
}

export async function restoreSlotCache(){
  const model=modelStorage.getItem('jsbsim-remote-model')||'';
  if(!isTauri||!isSlotModel(model)||!readRemoteBaseline(model)?.localWorkshop)return;
  const aircraft=useFlowStore.getState().aircraft;
  if(aircraft.name!==model)return;
  const {openWorkshopSlot}=await import('../utils/tauriApi');
  const ready=await openWorkshopSlot(model);
  if(!ready?.workshopFiles||ready.data.sourceXml!==modelStorage.getItem('jsbsim-raw-xml')) return;
  const embedded=await resolveStructure(model,ready.data,ready);
  if(embedded && aircraft===useFlowStore.getState().aircraft&&!useUrdfSession.getState().editor)restoreStructure(embedded);
}
