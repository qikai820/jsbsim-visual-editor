import type { PartBinding } from '../workshop/modelParts';

export type PartLocation={project:'w6'|'quad'|'arm'; id:string};
export function assemblyLinks(raw?:string) {
  if(!raw) return;
  try {
    const {assembly,bindings}=JSON.parse(raw);
    if(!assembly || !Array.isArray(bindings)) return;
    const project:PartLocation['project']=assembly.kind==='w6'?'w6':assembly.standalone?'arm':'quad';
    const parts=new Map<string,PartBinding>();
    for(const part of bindings){
      if(typeof part?.id!=='string'||typeof part.label!=='string'||!Array.isArray(part.fields))continue;
      for(const field of part.fields){
        const link=typeof field==='string' && /^link[ /](.+)$/.exec(field)?.[1];
        if(link)parts.set(link,part);
      }
    }
    if(parts.size) return {project,parts};
  } catch { return; }
}
