import type { Embedded, Layout, Source } from './session';
import { parseUrdf, validate } from './model';

export type Binding = Record<string,string>;
export type Dynamics = {
  backend:'jsbsim'|'mujoco'|'combined';
  fixed_base?:boolean; substeps?:number; model?:string;
  attachments?:{model:string;type:string;position_m?:number[]}[];
  table_height_m?:number;
  payload?:{mass_kg:number;size_m?:number[];position_m?:number[]};
};
export type Config = { dynamics?:Dynamics; runtime?:{dt?:number}; urdf_world?:Partial<Dynamics>; mcap?:{rateHz?:number;selectedVariables?:string[]} };
export type View = { folded?:boolean; aircraft?:boolean; mode?:'graph'|'split'|'scene'; solver?:{x:number;y:number} };
export const safeFile=(file:string)=>typeof file==='string' && /^[\w.-]+\.urdf$/i.test(file)&&!file.includes('..');
export const configPath=(name:string)=>'config/models/'+name+'.json';

// Old aircraft keep their persisted spelling until explicitly edited.
export const canonicalBackend=(backend?:string)=>backend==='bullet'?'mujoco':backend;
export function readBinding(xml?:Binding, raw?:string):Binding|undefined {
  const cfg:Config=raw?JSON.parse(raw):{};
  const d=cfg.dynamics;
  if(d && String(d.backend)==='bullet') d.backend='mujoco';
  if(xml?.backend==='bullet') xml={...xml,backend:'mujoco'};
  if(cfg.urdf_world && (!xml || d || ['backend','attachments','substeps','fixed_base','model'].some(k=>k in cfg.urdf_world!)))
    throw Error('urdf_world 只能为 XML 引用的结构设置环境，不能重复指定求解器或挂载。');
  const payload=(d??cfg.urdf_world)?.payload;
  if(payload&&(!Number.isFinite(payload.mass_kg)||payload.mass_kg<0||
     [payload.size_m,payload.position_m].some(v=>v!==undefined&&(!Array.isArray(v)||v.length!==3||!v.every(Number.isFinite)))))
    throw Error('请检查载荷质量、尺寸和位置。');
  if (xml && d) throw Error('XML 的 <urdf> 和 JSON 的 dynamics 重复声明，请保留一个来源。');
  if(!xml && (!d || d.backend==='jsbsim')) return;
  if(!xml && d?.backend==='combined' && !d.attachments?.length) return;
  if(!xml && d?.backend!=='combined' && d?.backend!=='mujoco') throw Error('未知动力学后端');
  const attachment=d?.attachments?.[0];
  if(d?.backend==='combined' && (d.attachments?.length!==1 || attachment?.type!=='manipulator')) throw Error('仅支持一个机械臂挂点');
  const b:Binding=xml ?? (d?.backend==='combined'
    ? {backend:'combined',file:attachment!.model,xyz:(attachment!.position_m??[0,0,0]).join(' '),substeps:String(d.substeps??2)}
    : {backend:'mujoco',file:d!.model!,substeps:String(d!.substeps??2),...(d!.fixed_base?{fixed_base:'true'}:{})});
  if(!safeFile(b.file) || !['mujoco','combined'].includes(b.backend??'mujoco') || !/^[1-8]$/.test(b.substeps??'2')) throw Error('无效的 URDF 文件、后端或子步数');
  const xyz=b.xyz?.trim().split(/\s+/).map(Number);
  if(xyz && (xyz.length!==3||!xyz.every(Number.isFinite))) throw Error('安装位置需要三个有效数值');
  return b;
}

// Preserve the user's config source, vendor fields and unchanged bytes. Never
// mirror JSON dynamics into an XML tag, even temporarily on the aircraft graph.
export function applyBinding(raw:string, b:Binding) {
  const cfg:Config=JSON.parse(raw);
  const d=cfg.dynamics;
  if(!d || canonicalBackend(b.backend)!==canonicalBackend(d.backend) || readBinding(undefined,raw)?.file!==b.file) throw Error('动力学来源已改变，请重新加载模型。');
  const old=JSON.stringify(cfg);
  if(Number(b.substeps)!==(d.substeps??2)) d.substeps=Number(b.substeps);
  if(d.backend==='combined'){
    const mount=d.attachments![0], xyz=b.xyz.trim().split(/\s+/).map(Number);
    if(xyz.some((x,i)=>x!==(mount.position_m?.[i]??0))) mount.position_m=xyz;
  } else if((b.fixed_base==='true')!==!!d.fixed_base) d.fixed_base=b.fixed_base==='true';
  const result=old===JSON.stringify(cfg)?raw:JSON.stringify(cfg,null,2)+'\n';
  readBinding(undefined,result);
  return result;
}

export function validateSource(source:Source,layout:Layout,file:string):Source {
  if(!source || !safeFile(file) || source.name!==file || typeof source.xml!=='string' ||
    new TextEncoder().encode(source.xml).length>4194304 || !Array.isArray(layout)) throw Error('URDF 文件或布局无效');
  const robot=parseUrdf(source.xml);
  const issue=validate(robot,{});
  if (issue) throw Error(issue);
  const ids=new Set([...robot.links.keys(),...robot.loops.map(l=>l.id)]);
  for (const item of layout) {
    if (!item || !ids.delete(item.id) || !Number.isFinite(item.position?.x) || !Number.isFinite(item.position?.y)) throw Error('URDF 节点布局不匹配');
  }
  return {name:source.name,xml:source.xml,additions:source.additions,trial:source.trial};
}
export function fromRuntime(model:string, aircraft:{name:string;urdf?:Binding}, runtime:Record<string,unknown>, assembly?:string):Embedded|undefined {
  const raw=runtime[configPath(model)];
  const config=typeof raw==='string'?raw:undefined;
  const binding=readBinding(aircraft.urdf,config);
  if(!binding) return;
  const xml=runtime['aircraft/'+model+'/'+binding.file];
  if(typeof xml!=='string') throw Error(model+' 缺少 '+binding.file);
  const source=validateSource({name:binding.file,xml},[],binding.file);
  const snapshot=assembly??runtime['aircraft/'+model+'/assembly.json']??runtime['assembly.json'];
  return {model:aircraft.name,source,layout:[],config,assembly:typeof snapshot==='string'?snapshot:undefined,
    json:!aircraft.urdf?binding:undefined};
}

export function validView(v?:View):View|undefined {
  if(!v)return;
  const solver=v.solver;
  return {folded:typeof v.folded==='boolean'?v.folded:undefined,aircraft:typeof v.aircraft==='boolean'?v.aircraft:undefined,mode:v.mode==='scene'||v.mode==='graph'?v.mode:'split',
    solver:solver&&Number.isFinite(solver.x)&&Number.isFinite(solver.y)?{x:solver.x,y:solver.y}:undefined};
}
