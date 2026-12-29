import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import { uiText as tr } from '../i18n';
import WorldFields from './WorldFields';
import { identify } from './examples';
import { useFlowStore } from '../store/flowStore';
import { isTauri } from '../utils/tauriApi';
import type { Robot } from './model';
import { useUrdfSession, type Additions } from './session';
import { model, mount as mountPoint, type Trial } from '../workshop/f450/assembly';

export type Sample = {t:number; mass:number; contacts:number; down:number; rpy:number[]; gap:number; positions:number[]};
type Summary = {steps:number; dt:number; frames:number; names:string[]};
type Props = {
  trial?:Trial; additions?:Additions;
  xml:string; file:string; robot:Robot; blocked:boolean;
  busy:(v:boolean)=>void; fail:(v:string)=>void; notify:(v:string)=>void;
  show:(s:Sample|null)=>void; mount:(v:number[])=>void;
};

export default function MuJoCoPanel({xml,file,robot,blocked,busy,fail,notify,show,mount,trial,additions}:Props) {
  const aircraft=useFlowStore(s=>s.aircraft);
  const saved=useUrdfSession(s=>s.saved);
  const json=saved?.model===aircraft.name?saved.json:undefined;
  const current=aircraft.urdf?.file===file ? aircraft.urdf : json?.file===file?json:undefined;
  const joined=useUrdfSession(s=>s.joined);
  const sitl=identify(robot);
  const fullSlot=sitl==='w6'&&/^WorkshopW6(?:_\d\d)?$/.test(aircraft.name)&&!!aircraft.urdf&&!json;
  const [arm,setArm]=useState(current ? current.backend==='combined' : robot.root==='mount' && robot.name==='vertical_gripper');
  const compatible=sitl===(arm?'arm':'w6')&&(!joined || fullSlot || aircraft.name===(arm?'F450_PX4':'W6PX4'));
  const [settings]=useState(()=>useUrdfSession.getState().settings);
  const [xyz,setXyz]=useState(current?.xyz??(trial?mountPoint(trial.preset).join(' '):'0 0 0.10'));
  const [grams,setGrams]=useState(settings?.grams??(trial?model.cases[trial.preset].grams:100));
  const [ramp,setRamp]=useState(settings?.ramp??trial?.ramp??.8);
  const [task,setTask]=useState(settings?.task??'legs');
  const [steps,setSteps]=useState(current?.substeps??(current||arm?'2':'4'));
  const [fixed,setFixed]=useState(current?.fixed_base==='true');
  const [running,setRunning]=useState(false);
  const [result,setResult]=useState<Summary>();
  const [index,setIndex]=useState(-1);
  const samples=useRef<Sample[]>([]);
  const point=xyz.trim().split(/\s+/).map(Number);
  const okPoint=point.length===3 && point.every(Number.isFinite);
  const binding:Record<string,string>={file,backend:arm?'combined':'mujoco',substeps:steps};
  if(arm) binding.xyz=xyz.trim();
  else if(fixed) binding.fixed_base='true';
  const config=useUrdfSession(s=>s.config);
  const same=!!current&&(current.backend==='bullet'?'mujoco':current.backend??'mujoco')===binding.backend&&(current.substeps??'2')===steps&&
    (arm?(current.xyz??'0 0 0.10')===binding.xyz:(current.fixed_base==='true')===fixed);
  const tag='<urdf '+Object.entries(binding).map(([k,v])=>k+'="'+v+'"').join(' ')+'/>';
  const badName=!/^[\w.-]+\.urdf$/.test(file)||file.includes('..');
  const issue=badName ? tr('请另存为英文 .urdf 文件名','Save with a local ASCII .urdf filename')
    : arm && (!okPoint || !/^[\d.+\-eE\s]+$/.test(xyz)) ? tr('安装位置需 3 个数值','Enter 3 mount coordinates') : '';
  const limit=arm?32:33;
  const runIssue=issue || (robot.links.size>limit?tr('连杆数量超过 {0}','More than {0} links',limit):'');
  useLayoutEffect(()=>{
    useUrdfSession.setState({settings:{task,grams,ramp}});
  },[task,grams,ramp]);
  useLayoutEffect(()=>{
    useUrdfSession.setState({bindingDraft:{binding:same&&current&&!json?current:binding,issue}});
    if(joined)useUrdfSession.setState({configDirty:!same||config!==saved?.config});
    return ()=>useUrdfSession.setState({bindingDraft:undefined});
  },[tag,issue,same,config,saved,joined]);
  function clear() {
    samples.current=[]; setResult(undefined); setIndex(-1); show(null);
  }
  useEffect(()=>{clear();},[xml,tag]);
  useEffect(()=>{mount(arm&&okPoint ? point : [0,0,0]);},[arm,xyz]);
  function apply(remove=false) {
    try {
      const state=useFlowStore.getState();
      // Project XML is projected once by prepareModelXml. A second raw
      // XML edit here would conflict with the same change in the graph.
      const next={...state.aircraft};
      if (remove) delete next.urdf; else next.urdf=binding;
      state.setAircraft(next);
      fail('');
      notify(remove?tr('已解除工程引用','Project reference removed'):
        tr('已更新引用，保存工程将内嵌 URDF','Reference updated. Save Project embeds this URDF.'));
    } catch(e) {fail(String(e));}
  }
  async function run() {
    if (running || blocked || runIssue || !isTauri) return;
    clear(); fail(''); notify(''); setRunning(true); busy(true);
    const onFrame=new Channel<Sample>();
    onFrame.onmessage=s=>{
      samples.current.push(s);
      setIndex(samples.current.length-1);
      show(s);
    };
    try {
      const done=await invoke<Summary>('urdf_simulate',{xml,binding,onFrame});
      const names=robot.joints.filter(j=>j.index>=0).map(j=>j.name);
      if(!samples.current.length || JSON.stringify(names)!==JSON.stringify(done.names))
        throw Error(tr('关节通道与模型不一致','Joint channels differ from the document'));
      setResult(done);
      notify(tr('MuJoCo 完成 · {0} 步 · {1} 帧','MuJoCo complete · {0} steps · {1} frames',done.steps,done.frames));
    } catch(e) {clear();fail(String(e));}
    finally {setRunning(false);busy(false);}
  }
  return <div className="ue-mujoco">
    <div className="ue-tools">
      <button type="button" data-action="simulate" className="ue-primary" disabled={running||blocked||!!runIssue||!isTauri}
        title={isTauri?tr('运行当前编辑内容，无需先保存','Run the current in-memory document'):tr('请使用桌面版','Requires desktop editor')}
        onClick={run}>{running?tr('仿真中…','Running…'):tr('▶ 启动 MuJoCo','▶ Run MuJoCo')}</button>
      <span>{!isTauri?tr('仿真需桌面版','Desktop required'):arm?tr('F450_PX4 · 开环伸缩','F450_PX4 · open loop'):
        fixed?tr('固定基座','Fixed base'):tr('自由基座 · 接触测试','Free base · contact')}</span>
      <span className="ue-grow"/>
      {compatible && (arm ? <>
        <select aria-label={tr('载荷','Payload')} value={grams} onChange={e=>setGrams(+e.target.value)}>
          {(!grams?[0,50,100,250,500]:[50,100,250,500]).map(g=><option key={g} value={g}>{g} g</option>)}
        </select>
        <select aria-label={tr('收臂时间','Retraction time')} value={ramp} onChange={e=>setRamp(+e.target.value)}>
          {model.ramps.map(t=><option key={t} value={t}>{tr('收臂','Lift')} {t} s</option>)}
        </select>
      </> : <select aria-label={tr('闭环任务','SITL task')} value={task} onChange={e=>setTask(e.target.value)}>
        <option value="legs">{tr('变腿长自平衡','Leg sweep')}</option>
        <option value="push">{tr('抗推扰自平衡','Push recovery')}</option>
        <option value="idle">{tr('静止自平衡','Balance')}</option>
      </select>)}
      {compatible && <button type="button" data-action="sitl" className="ue-primary"
        disabled={running||blocked||!!runIssue||!isTauri||(arm?!grams:fixed)}
        title={!isTauri?tr('请使用桌面版','Desktop required'):!arm&&fixed?tr('请关闭固定基座','Disable fixed base'):
          arm&&!grams?tr('请选择载荷','Select payload'):tr('按当前结构启动并进入飞行视景','Fly the current structure in Flight Scene')}
        onClick={async ()=>{
          clear(); fail(''); notify('');
          const preset=arm?(point[0]===.04?'front':'center')+grams:task;
          busy(true);
          try {
            let project;
            if (useUrdfSession.getState().joined) {
              const state=useFlowStore.getState();
              if (!fullSlot && state.aircraft.name!==(arm?'F450_PX4':'W6PX4')) throw Error(tr('当前机型与闭环控制器不匹配','Model does not match SITL controller'));
              const {projectXml}=await import('./project');
              project=await projectXml({...state,aircraft:{...state.aircraft,urdf:binding}},
                state.xmlEditBaseline??state,state.aircraft.name);
              if(fullSlot){
                // The isolated PX4 bench requires the canonical controller
                // model name. Only alias the transient trial document.
                const doc=new DOMParser().parseFromString(project.main.xml,'application/xml');
                doc.documentElement.setAttribute('name','W6PX4');
                project={...project,main:{name:'W6PX4.xml',xml:new XMLSerializer().serializeToString(doc)}};
              }
            }
            useUrdfSession.setState({trial:{xml,binding,preset,ramp,additions,project}});
          } catch(e) {fail(String(e));}
          finally {busy(false);}
        }}>▶ {tr('PX4 闭环','PX4 SITL')}</button>}
      <details className="ue-binding">
        <summary title={tag}>{json?'JSON · MuJoCo':'<urdf>'}</summary>
        <div>
          <strong>{json?'JSON · dynamics':tr('机型扩展标签','Aircraft extension')}</strong>
          <label>{tr('仿真配置','Profile')}
            <select disabled={!!json} value={arm?'arm':'free'} onChange={e=>setArm(e.target.value==='arm')}>
              <option value="free">{tr('独立机器人','Robot')} · mujoco</option>
              <option value="arm">{tr('机身挂载','Airframe mount')} · combined</option>
            </select>
          </label>
          {arm ? <label>XYZ · FRD (m)<input type="text" value={xyz} onChange={e=>setXyz(e.target.value)}/></label> :
            <label>{tr('固定基座','Fixed base')}<input type="checkbox" checked={fixed} onChange={e=>setFixed(e.target.checked)}/></label>}
          {joined&&<WorldFields/>}
          <label>{tr('每步子步数','Substeps')}
            <select value={steps} onChange={e=>setSteps(e.target.value)}>
              {[1,2,3,4,5,6,7,8].map(n=><option key={n}>{n}</option>)}
            </select>
          </label>
          <code>{json?file+' · '+binding.backend:tag}</code>
          <span>{tr('当前 JSBSim 工程','Current JSBSim project')} · {aircraft.name}</span>
          {json ? <small>{tr('保存工程时更新 JSON，保留 XML。','Save project updates JSON only.')}</small> : <div className="ue-tools">
            <button disabled={blocked||!!issue} data-action="bind" onClick={()=>apply()}>{tr('写入工程引用','Bind to project')}</button>
            {aircraft.urdf && <button onClick={()=>apply(true)}>{tr('解除引用','Unbind')}</button>}
          </div>}
        </div>
      </details>
    </div>
    {runIssue && <div role="alert">{runIssue}</div>}
    {result && <div className="ue-tools">
      <span>{tr('结果','Result')} · {(result.dt*1000).toFixed(0)} ms</span>
      <input aria-label="MuJoCo" type="range" min={0} max={samples.current.length-1} value={index}
        onChange={e=>{setIndex(+e.target.value);show(samples.current[+e.target.value]);}}/>
      <button onClick={clear}>{tr('返回预览','Exit result')}</button>
    </div>}
  </div>;
}
