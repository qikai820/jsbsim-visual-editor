import { useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useFlowStore } from '../store/flowStore';
import { modelStorage } from '../utils/modelStorage';
import { isTauri } from '../utils/tauriApi';
import { uiText as tr, useLanguage } from '../i18n';
import { readBinding } from './binding';
import { restoreStructure, useUrdfSession, type Source } from './session';

export default function OpenStructure() {
  const model=useFlowStore(s=>s.aircraft.name);
  const savedBinding=useUrdfSession(s=>s.saved?.model===model?s.saved.json:undefined);
  const missing=useUrdfSession(s=>s.unresolved?.model===model?s.unresolved:undefined);
  const xml=useFlowStore(s=>s.aircraft.urdf);
  let binding=savedBinding;
  if(missing?.config&&!xml){
    try{binding=readBinding(undefined,missing.config);}catch{/* Display the original diagnostic below. */}
  }
  const file=xml?.file??binding?.file;
  const {language}=useLanguage();
  const picker=useRef<HTMLInputElement>(null);
  const [busy,setBusy]=useState(false);
  const [error,fail]=useState('');
  if (!file) return missing?<span role="alert">{missing.error}</span>:null;

  async function open(local?:File) {
    const saved=useUrdfSession.getState().saved;
    if (saved && saved.model===model && saved.source.name===file) {
      restoreStructure(saved);
      return;
    }
    if (!local && !isTauri) { picker.current?.click(); return; }
    let source:Source|null=null;
    setBusy(true); fail('');
    try {
      if (local && local.size>4*1024*1024) throw Error(tr('URDF 文件超过 4 MiB','URDF exceeds 4 MiB'));
      const directory=modelStorage.getItem('jsbsim-import-directory');
      source=local ? {name:local.name,xml:await local.text()} :
        await invoke<Source|null>('urdf_open',{language,directory,companion:file});
      if (!source) return;
      if (source.name!==file) throw Error(tr('请选择模型引用的 {0}','Select the referenced file {0}',file));
      const {parseUrdf,validate}=await import('./model');
      const issue=validate(parseUrdf(source.xml),{});
      if (issue) throw Error(issue);
      const state=useFlowStore.getState();
      if (state.aircraft.name!==model || (state.aircraft.urdf?.file??binding?.file)!==file || useUrdfSession.getState().editor)
        throw Error(tr('当前模型已切换','The current model changed'));
      state.setEditingSubFile(null);
      if(missing){
        readBinding(xml,missing.config);
        restoreStructure({model,source,layout:[],config:missing.config,json:xml?undefined:binding});
      }
      else useUrdfSession.setState({editor:'file',initialSource:source,joined:{file,model},layout:undefined,layoutDirty:false});
    } catch(e) {
      if (source?.id) void invoke('urdf_release',{id:source.id});
      fail(String(e));
    } finally { setBusy(false); }
  }
  return <>
    {missing&&<span role="alert" title={missing.error}>MuJoCo · {tr('未载入','Unavailable')} {file}</span>}
    <button type="button" data-action="expand-urdf" title={file} disabled={busy}
      onClick={()=>void open()}>{tr('展开 URDF','Expand URDF')}</button>
    <input ref={picker} type="file" accept=".urdf" hidden onChange={e=>{
      const file=e.target.files?.[0]; e.target.value='';
      if (file) void open(file);
    }}/>
    {error && <button type="button" role="alert" onClick={()=>fail('')}>{error} ×</button>}
  </>;
}
