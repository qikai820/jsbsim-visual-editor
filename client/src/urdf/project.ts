import {invoke} from '@tauri-apps/api/core';
import {uiText as tr,getLanguage} from '../i18n';
import {modelStorage} from '../utils/modelStorage';
import {mainXmlPath,type ModelProject} from '../utils/modelChanges';
import {generateXml,generateSubfile,isTauri} from '../utils/tauriApi';
import {prepareModelXml} from '../utils/modelXmlSync';
import {parseXmlDocument} from '../utils/xmlDelta';
import {readBinding,validateSource as checkSource,validView} from './binding';
import {useUrdfSession,type Embedded,type Layout,type Source,type XmlSet} from './session';

const invalid=()=>Error(tr('工程的 XML、URDF 引用或布局不一致','Inconsistent project XML, URDF binding or layout'));
const localName=(name:string)=>typeof name==='string' && /^[\w.-]+\.urdf$/i.test(name) && !name.includes('..');
const same=(a:Record<string,string>,b:Record<string,string>)=>
  Object.keys(a).length===Object.keys(b).length && Object.entries(a).every(([k,v])=>b[k]===v);

function checkXml(files:XmlSet,aircraft:ModelProject['aircraft'],json=false) {
  if (!files.main?.xml || !Array.isArray(files.references)) throw invalid();
  const main=parseXmlDocument(files.main.xml).documentElement;
  const tags=Array.from(main.children).filter(c=>c.tagName==='urdf');
  if (main.tagName!=='fdm_config'||(json ? (tags.length!==0||!!aircraft.urdf) : (tags.length!==1||!aircraft.urdf||
    !same(Object.fromEntries(Array.from(tags[0].attributes,a=>[a.name,a.value])),aircraft.urdf)))) throw invalid();
  const names=new Set([files.main.name]);
  for (const ref of files.references) {
    if (typeof ref.name!=='string'||names.has(ref.name)||!ref.xml) throw invalid();
    names.add(ref.name);
    parseXmlDocument(ref.xml);
  }
}

// Preserve source-only sections and imported siblings even when a particular
// XML file has no editable card (e.g. Mass.xml or initGrnd.xml).
export async function projectXml(current:ModelProject,baseline:ModelProject,model:string,json=false):Promise<XmlSet> {
  const main=mainXmlPath(current,model);
  const prefix=main.slice(0,main.lastIndexOf('/')+1);
  const refs=new Map<string,string>();
  const xmlFiles=[...current.xmlFiles??[]];
  for (const {name,xml} of JSON.parse(modelStorage.getItem('jsbsim-reference-files')||'[]')) {
    if (!name || !xml || !/\.xml$/i.test(name)) continue;
    const path=/^(aircraft|engine|systems)\//.test(name)?name:prefix+name;
    if (path===main) continue;
    const key=path.startsWith(prefix)?path.slice(prefix.length):path;
    refs.set(key,xml);
    if (!xmlFiles.some(f=>f.path===path || f.path==='systems/'+name)) {
      xmlFiles.push({path,originalXml:xml,currentXml:xml,id:'system:'+path,category:'system',dirty:false});
    }
  }
  const documents=await prepareModelXml({...current,xmlFiles},baseline,model,{
    generateXml,generateSubfile,originalMainSource:modelStorage.getItem('jsbsim-raw-xml')||'',
  });
  const mainXml=documents.find(d=>d.path===main)?.content;
  if (!mainXml) throw invalid();
  for (const doc of documents) {
    if (doc.path===main || doc.category==='hardware' || !doc.content) continue;
    const name=doc.path.startsWith(prefix)?doc.path.slice(prefix.length):doc.path;
    // A model-local system takes precedence over its global library fallback.
    const local=name.startsWith('systems/')?name.slice(8):'';
    refs.set(local && refs.has(local)?local:name,doc.content);
  }
  const files={main:{name:main.slice(prefix.length),xml:mainXml},references:Array.from(refs,([name,xml])=>({name,xml}))};
  checkXml(files,current.aircraft,json);
  return files;
}


export function embeddedFrom(data:any):Embedded {
  const {aircraft,nodes,edges}=data.project;
  if (!aircraft?.name || !Array.isArray(nodes) || !Array.isArray(edges) || !data.files || !data.layout) throw invalid();
  const ids=new Set<string>();
  for (const node of nodes) {
    if (!node?.data || typeof node.id!=='string' || ids.has(node.id) ||
      !Number.isFinite(node.position?.x) || !Number.isFinite(node.position?.y)) throw invalid();
    ids.add(node.id);
  }
  const config=data.files.dynamicsConfig;
  if(config!==undefined && typeof config!=='string') throw invalid();
  const binding=readBinding(aircraft.urdf,config);
  if(!binding) throw invalid();
  checkXml(data.files,aircraft,!aircraft.urdf);
  const layout:Layout=data.layout.urdf;
  const source=checkSource(data.files.urdf,layout,binding.file);
  return {model:aircraft.name,source,layout,config,json:aircraft.urdf?undefined:binding,view:validView(data.layout.physics),settings:data.simulation,opened:data._projectPath};
}

export async function captureStructure(current:ModelProject):Promise<Embedded|null> {
  const {name:model,urdf}=current.aircraft;
  const json=useUrdfSession.getState().saved?.json;
  const file=urdf?.file??json?.file;
  if(!file)throw invalid();
  const {draft,saved,layout=[],settings}=useUrdfSession.getState();
  if (draft && useUrdfSession.getState().joined) {
    if (draft.error) throw Error(draft.error);
    return {model,source:checkSource(draft.source,layout,file),layout,settings};
  }
  if (saved && saved.model===model && saved.source.name===file) return saved;
  if (!localName(file)||!isTauri) throw Error(tr('请先展开对应的 URDF','Open the referenced URDF first'));
  const source=await invoke<Source|null>('urdf_open',{language:getLanguage(),companion:file,
    directory:modelStorage.getItem('jsbsim-import-directory')});
  if (!source) return null;
  try {return {model,source:checkSource(source,[],file),layout:[]};}
  finally {if (source.id) await invoke('urdf_release',{id:source.id});}
}
