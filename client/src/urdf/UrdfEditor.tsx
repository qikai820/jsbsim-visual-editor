import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useFlowStore } from '../store/flowStore';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { MenuIcon } from '../components/ToolbarMenu';
import { uiText as tr, useLanguage } from '../i18n';
import { isTauri } from '../utils/tauriApi';
import { examples, identify } from './examples';
import { closureError, forward, parseUrdf, validate, value, type Changes, type Field, type Mutation } from './model';
import Workspace from './Workspace';
import {requireStableChannels} from './signals';
import './urdf.css';

import { useUrdfSession, type Source } from './session';
import { workshopSource } from './workshop';
type Example = keyof typeof examples;
type Intent = Example | 'open' | 'close' | 'quit';
const initial = (base:string) => ({steps:[{base,edits:{} as Changes}], index:0});
function release(id?:string) {
  if (id) void invoke('urdf_release',{id});
}

type Host = {main?:ReactElement; inModel:boolean; onClose:()=>void};
export default function UrdfEditor({entry,initialSource,...host}:Host & {entry:'file'|Example; initialSource?:Source}) {
  const [source] = useState(()=>{
    try { return {file:initialSource ?? (entry==='file'?examples.w6:workshopSource(entry)),error:''}; }
    catch(e) {return {file:examples.w6,error:String(e)};}
  });
  if (source.error) return createPortal(<dialog open className="ue-import-error">
    <b>{tr('请先检查车间装配','Check the workshop assembly')}</b><p>{source.error}</p>
    <button onClick={host.onClose}>{tr('返回车间','Return to workshop')}</button>
  </dialog>,document.body);
  return <Editor source={source.file} workshop={entry!=='file'} {...host}/>;
}

function Editor({source,workshop,onClose,main,inModel}:Host & {source:Source; workshop:boolean}) {
  const trial=useUrdfSession(s=>s.trial);
  const model=useFlowStore(s=>s.aircraft.name);
  const jsonFile=useUrdfSession(s=>s.saved?.model===model?s.saved.json?.file:undefined);
  const bound=useFlowStore(s=>s.aircraft.urdf?.file)??jsonFile;
  const integrated=!!main;
  const view=useUrdfSession(s=>s.view);
  const configDirty=useUrdfSession(s=>s.configDirty);
  const {language} = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [file,setFile] = useState(source);
  const [example,setExample] = useState<Example|''>(source===examples.w6?'w6':'');
  const [selected,setSelected] = useState(source.trial?'palm':jsonFile==='w6.urdf'?'L_Wheel':'L_FrontArm');
  const select=useCallback((id:string)=>{
    if (integrated) {
      const state=useFlowStore.getState();
      const selected=state.nodes.filter(n=>n.selected);
      if (selected.length) state.onNodesChange(selected.map(n=>({type:'select',id:n.id,selected:false})));
      state.setEditingSubFile(null);
    }
    setSelected(id);
  },[integrated]);
  const [revision,refresh] = useState(0);
  const [version,setVersion] = useState(0);
  const [history,setHistory] = useState(()=>initial(file.xml));
  const grouping = useRef('');
  const {base,edits} = history.steps[history.index];
  const robot = useMemo(()=>parseUrdf(base),[base]);
  const focusLink=useUrdfSession(s=>s.focusLink);
  useEffect(()=>{
    if(integrated&&inModel&&focusLink){
      if(robot.links.has(focusLink))select(focusLink);
      useUrdfSession.setState({focusLink:undefined});
    }
  },[focusLink,integrated,inModel,robot,select]);
  const active = robot.links.has(selected)||robot.loops.some(l=>l.id===selected) ? selected : robot.root;
  const xml = useMemo(()=>robot.serialize(edits),[robot,edits]);
  const [projectCopy,setProjectCopy]=useState<string>();
  const moved=useUrdfSession(s=>s.layoutDirty);
  const saving=useUrdfSession(s=>s.saving);
  const dirty = xml!==(projectCopy??file.xml) || !!moved || !!configDirty;
  const problem = validate(robot,edits);
  const rest = problem ? null : forward(robot,edits,{});
  const gap = rest ? Math.max(0,...robot.loops.map(l=>closureError(l,rest,edits))) : 0;
  const outside = identify(robot)!=='generic' && robot.joints.find(j=>
    (j.lower && +value(j.lower,edits)>0) || (j.upper && +value(j.upper,edits)<0));
  const error = problem || (outside ? tr('{0} 的限位须包含 MuJoCo 初始零位','{0} limits must include the MuJoCo zero pose',outside.name) : '') ||
    (gap>=.0001 ? tr('零位闭环间隙 {0} mm，须小于 0.1 mm',
    'Rest loop gap {0} mm must be below 0.1 mm',(gap*1000).toFixed(4)) : '');
  const [busy,setBusy] = useState(false);
  const [failure,fail] = useState('');
  const [message,notify] = useState('');
  const [pending,confirm] = useState<Intent|null>(null);
  useLayoutEffect(()=>{
    useUrdfSession.setState({draft:{
      source:{name:file.name,xml,additions:file.additions,trial:file.trial},dirty,error,
      saved:path=>{setProjectCopy(xml);notify(tr('工程已保存 · ','Project saved · ')+path);fail('');},
    }});
  },[xml,file,dirty,error]);
  useEffect(()=>{
    if (useUrdfSession.getState().joined && (!integrated || bound!==file.name))
      useUrdfSession.setState({joined:undefined});
  },[integrated,bound,file.name]);

  function finish() {grouping.current='';}
  function edit(f:Field,raw:string) {
    const group = grouping.current===f.id;
    grouping.current=f.id;
    notify(''); fail('');
    setHistory(h=>{
      const next = {...h.steps[h.index].edits};
      if (raw===f.initial) delete next[f.id]; else next[f.id]=raw;
      const steps = [...h.steps.slice(0,h.index+(group?0:1)),{base,edits:next}].slice(-101);
      return {steps,index:steps.length-1};
    });
  }
  function mutate(change:Mutation) {
    if (busy || pending || problem) return;
    finish(); notify(''); fail('');
    try {
      const next = parseUrdf(xml).mutate(change);
      if (next.xml===xml) return;
      const parsed = parseUrdf(next.xml);
      if(integrated)requireStableChannels(robot,parsed);
      const issue = validate(parsed,{});
      if (issue) throw Error(issue);
      const steps = [...history.steps.slice(0,history.index+1),{base:next.xml,edits:{}}].slice(-101);
      setHistory({steps,index:steps.length-1});
      select(next.selected);
      refresh(n=>n+1);
    } catch(e) { fail(String(e)); }
  }
  function step(delta:number) {
    finish(); notify(''); fail('');
    const index=Math.min(history.steps.length-1,Math.max(0,history.index+delta));
    if (history.steps[index].base!==base) {
      try{if(integrated)requireStableChannels(robot,parseUrdf(history.steps[index].base));}
      catch(error){fail(String(error));return;}
      refresh(n=>n+1);
    }
    setHistory({...history,index});
  }
  function load(source:Source, preset:Example|''='') {
    try {
      const next = parseUrdf(source.xml);
      if(integrated&&source.name===bound)requireStableChannels(robot,next);
      const problem = validate(next,{});
      if (problem) throw Error(problem);
      const kind = identify(next);
      select(kind==='w6'?'L_FrontArm':kind==='arm'?'palm':next.root);
      setVersion(v=>v+1);
      setProjectCopy(undefined);
      useUrdfSession.setState({layout:undefined,layoutDirty:false,settings:undefined});
      setExample(preset); setFile(source);
      setHistory(initial(source.xml)); finish(); fail(''); notify('');
    } catch(e) {
      release(source.id);
      fail(String(e));
    }
  }
  async function save(as=false) {
    if (error || busy || pending) return;
    setBusy(true); fail(''); notify(''); finish();
    try {
      const name = file.name;
      if (isTauri) {
        const result = await invoke<Source|null>('urdf_save',{language,id:as?null:file.id??null,
          name,xml,original:file.xml});
        if (result) {
          setProjectCopy(undefined);
          setFile({...file,...result}); setExample(''); notify(tr('已保存','Saved'));
        }
      } else {
        const a = document.createElement('a');
        a.href=URL.createObjectURL(new Blob([xml],{type:'application/xml'}));
        a.download=name; a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),1500);
        setProjectCopy(undefined); setFile({name,xml}); notify(tr('已导出副本','Copy exported'));
      }
    } catch(e) {fail(String(e));}
    finally {setBusy(false);}
  }
  async function perform(intent:Intent) {
    confirm(null);
    if (busy) return;
    if (intent==='close') { onClose(); return; }
    if (intent==='open' && !isTauri) { picker.current?.click(); return; }
    setBusy(true); fail(''); notify('');
    try {
      if (intent==='quit') {
        await invoke('urdf_dirty',{dirty:false});
        onClose();
        await getCurrentWindow().close();
      } else if (intent==='open') {
        const source = await invoke<Source|null>('urdf_open',{language});
        if (source) load(source);
      } else load(examples[intent],intent);
    } catch(e) {fail(String(e));}
    finally {setBusy(false);}
  }
  function request(intent:Intent) {
    if (busy) return;
    if (dirty) confirm(intent); else void perform(intent);
  }
  useEffect(()=>{
    const el=dialog.current;
    if (!el || (trial && !pending)) return;
    el.showModal();
    return ()=>el.close();
  },[trial,!!pending,integrated]);
  // StrictMode replays effects on mount. Keep an already opened native
  // document alive across that replay, release it only on change or close.
  const activeDocument=useRef<string|undefined>(undefined);
  useEffect(()=>{
    activeDocument.current=file.id;
    return ()=>{
      activeDocument.current=undefined;
      queueMicrotask(()=>{if (activeDocument.current!==file.id) release(file.id);});
    };
  },[file.id]);
  useEffect(()=>{
    if (!isTauri) return;
    const stop = listen('urdf-close-request',()=>confirm('quit'));
    return ()=>{void stop.then(fn=>fn()); void invoke('urdf_dirty',{dirty:false});};
  },[]);
  useEffect(()=>{
    if (isTauri) {void invoke('urdf_dirty',{dirty}); return;}
    if (!dirty) return;
    const guard = (e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true;};
    window.addEventListener('beforeunload',guard);
    return ()=>window.removeEventListener('beforeunload',guard);
  },[dirty]);
  useEffect(()=>{
    const keys = (e:KeyboardEvent)=>{
      if (trial || (integrated && !inModel)) return;
      const state=useFlowStore.getState();
      if (!(e.ctrlKey||e.metaKey)) return;
      const key=e.key.toLowerCase();
      if (integrated && !e.shiftKey && (key==='s'||key==='o')) {
        e.preventDefault(); e.stopImmediatePropagation();
        if (!busy && !pending && !saving) useUrdfSession.getState().commands?.[key==='s'?'save':'open']();
        return;
      }
      if (integrated && (state.selectedNodeId || state.editingSubFileId)) return;
      if (!['s','o','z','y'].includes(key)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (busy || pending) return;
      if (key==='s') void save(e.shiftKey);
      else if (key==='o') request('open');
      else step(key==='y'||e.shiftKey?1:-1);
    };
    window.addEventListener('keydown',keys,true);
    return ()=>window.removeEventListener('keydown',keys,true);
  });

  const title = tr('URDF 可视化编辑器','URDF Visual Editor');
  const content=<>
    <fieldset className="ue-shell" disabled={busy||!!pending||saving}>
      <div className="ue-top">
        <strong><MenuIcon name="cube"/>{integrated?'JSBSim · '+model:title}</strong>
        {integrated&&<div className="ue-modes">{(['split','graph','scene'] as const).map((m,i)=>
          <button key={m} data-mode={m} aria-pressed={(view?.mode??'split')===m} onClick={()=>{
            useFlowStore.getState().setSelectedNode(null);
            useFlowStore.getState().setEditingSubFile(null);
            useUrdfSession.setState({view:{...view,mode:m},layoutDirty:true});
          }}>{[tr('分屏','Split'),tr('画布','Canvas'),tr('三维','3D')][i]}</button>)}</div>}
        <select aria-label={tr('示例模型','Example model')} value={example} onChange={e=>request(e.target.value as Example)}>
          {!example && <option value="" disabled>{workshop&&!version?tr('车间 · ','Workshop · '):''}{file.name}</option>}
          <option value="w6">{tr('W6 轮足','W6 wheel-leg')} · w6.urdf</option>
          <option value="arm">{tr('F450_PX4 机械臂','F450_PX4 arm')} · arm.urdf</option>
        </select>
        <button data-action="open" title="Ctrl+O" onClick={()=>request('open')}><MenuIcon name="open"/>{tr('打开 URDF','Open URDF')}</button>
        {inModel && <button data-action="join" aria-pressed={integrated} disabled={bound!==file.name}
          title={bound===file.name ? tr('切换 JSBSim 和 URDF 共用画布','Toggle shared canvas')
            : tr('先在下方 <urdf> 中将当前文件绑定到模型','Bind this file to the model via <urdf> below')}
          onClick={()=>{
            useFlowStore.getState().setEditingSubFile(null);
            useUrdfSession.setState({joined:integrated?undefined:{model,file:file.name}});
          }}>{integrated?tr('单独编辑','URDF only'):tr('合并画布','Join JSBSim')}</button>}
        <input ref={picker} type="file" hidden accept=".urdf" onChange={async e=>{
          const entry=e.target.files?.[0];
          e.target.value='';
          if(!entry)return;
          setBusy(true);
          try {
            if(entry.size>4*1024*1024 || !/\.urdf$/i.test(entry.name))
              throw Error(tr('请选择 4 MiB 以内的 URDF 文件','Select a URDF file up to 4 MiB'));
            load({name:entry.name,xml:await entry.text()});
          } catch(e) {fail(String(e));}
          finally {setBusy(false);}
        }}/>
        <span className="ue-divider"/>
        <button title={tr('撤销','Undo')+' Ctrl+Z'} data-action="undo" disabled={!history.index} onClick={()=>step(-1)}><MenuIcon name="undo"/></button>
        <button title={tr('重做','Redo')+' Ctrl+Y'} data-action="redo" disabled={history.index===history.steps.length-1} onClick={()=>step(1)}><MenuIcon name="redo"/></button>
        <span className="ue-grow"/>
        {dirty && <b className="ue-dirty">{tr('未保存','Unsaved')}</b>}
        {integrated && <>
          <button data-action="open-project" title="Ctrl+O" onClick={()=>useUrdfSession.getState().commands?.open()}>
            <MenuIcon name="open"/>{tr('打开工程','Open Project')}</button>
          <button className="ue-primary" data-action="save-project" disabled={!!error} title="Ctrl+S"
            onClick={()=>useUrdfSession.getState().commands?.save()}>
            <MenuIcon name="save"/>{tr('保存工程','Save Project')}</button>
        </>}
        <button className={integrated?'':'ue-primary'} data-action="save" disabled={!!error} title={integrated?file.name:'Ctrl+S'} onClick={()=>save()}>
          <MenuIcon name="save"/>{isTauri?tr('保存 URDF','Save URDF'):tr('导出 URDF','Export URDF')}</button>
        {isTauri && <button data-action="save-as" disabled={!!error} title="Ctrl+Shift+S" onClick={()=>save(true)}>{tr('另存为','Save as')}</button>}
        <button title={tr('关闭','Close')} data-action="close" onClick={()=>request('close')}><MenuIcon name="close"/></button>
      </div>
      <Workspace key={version} main={main} robot={robot} edits={edits} xml={xml} invalid={!!problem} edit={edit} finish={finish}
        selected={active} select={select} mutate={mutate} revision={revision}
        file={file.name} additions={file.additions} trial={file.trial} blocked={!!error} busy={setBusy} fail={fail} notify={notify}/>
      <footer className="ue-status">
        <span title={file.path??file.name}>{file.path || (example?tr('内置示例','Example')+' / ':integrated?tr('工程内嵌 · ','Embedded · '):'')+file.name}</span>
        {error||failure ? <b role="alert">{error||failure}</b> : <span role="status">{message||
          (file.additions ? tr('车间自装件 {0} 件 · 已合入根连杆惯性 · 碰撞按 URDF','{0} parts included in root inertia · URDF collisions',file.additions.items.length)
          : example&&isTauri ? tr('示例首次保存将另存为新文件','Save a copy of the example') : robot.name)}</span>}
      </footer>
    </fieldset>
    {pending && <div className="ue-confirm">
      <div role="alertdialog" aria-modal="true">
        <h3>{tr('放弃未保存的修改？','Discard unsaved changes?')}</h3>
        <p>{file.name}</p>
        <button autoFocus onClick={()=>confirm(null)}>{tr('取消','Cancel')}</button>
        <button className="ue-primary" data-action="discard" onClick={()=>perform(pending)}>{tr('放弃修改','Discard')}</button>
      </div>
    </div>}
  </>;
  if (integrated) return <div className="urdf-editor ue-integrated" hidden={!inModel&&!pending}>{content}</div>;
  return createPortal(<dialog ref={dialog} className="urdf-editor" aria-label={title}
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault(); if(pending) confirm(null);else request('close');}}>
    {content}</dialog>,document.body);
}
