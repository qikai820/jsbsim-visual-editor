import { useEffect, useRef, useState } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import { uiText as tr } from '../i18n';
import FlightStage from './FlightStage';
import type { Request, Flight } from './session';
import './flight.css';

type Packet = {names?:string[]; frame?:Flight; folder?:string; instance?:number};
type Report = {cancelled?:boolean; passed:boolean; steps:number; max_pitch_deg:number; max_roll_deg:number;
  cgSpan:number; heightSpan?:number; lifted?:number; released?:number; clearance?:number; max_loop_error_mm?:number;
  recovered?:number; release_settle_s?:number; limits?:string[]; checks_failed?:string; saturation_samples?:number};
const deg=180/Math.PI;
const fmt=(v?:number|null,n=2)=>v==null?'—':(Math.abs(v)<.5*10**-n?0:v).toFixed(n);
const mm=(v?:number)=>v==null?'—':fmt(v*1000,1);
function Trend({list,keys}:{list:Flight[]; keys:((s:Flight)=>number)[]}) {
  const values=keys.map(k=>list.map(k));
  const lo=Math.min(0,...values.flat()), hi=Math.max(0,...values.flat());
  const dx=Math.max(10,(list[list.length-1]?.t??0)-(list[0]?.t??0));
  const x=(i:number)=>298-296*((list[list.length-1]?.t??0)-list[i].t)/dx;
  const y=(v:number)=>43-40*(v-lo)/Math.max(.0001,hi-lo);
  return <svg viewBox="0 0 300 46" preserveAspectRatio="none" aria-hidden="true">
    <path d={'M0 '+y(0)+' H300'} stroke="currentColor" opacity=".18"/>
    {values.map((row,k)=><polyline key={k} fill="none" stroke={k?'#10a68a':'#3989e4'} strokeWidth="1.65"
      points={row.map((v,i)=>x(i).toFixed(1)+','+y(v).toFixed(1)).join(' ')}/>)}
  </svg>;
}

function phase(f:Flight,arm:boolean,task:string) {
  if(!arm) return !f.active?tr('控制未激活','Inactive'):task==='legs'?tr('变腿长自平衡','Leg sweep'):
    task==='push'?tr('抗推扰自平衡','Push recovery'):tr('静止自平衡','Balance');
  if(!f.armed) return f.t>55?tr('已上锁','Disarmed'):tr('飞控初始化','Initializing');
  if(f.t>=55) return tr('降落','Landing');
  if(f.t>=47) return tr('返航','Returning');
  if(f.t>=39.5) return tr('释放','Releasing');
  if(f.held) return tr('持物悬停','Carrying');
  if(f.t>=32.5) return tr('夹持与提升','Grasping');
  if(f.t>=31) return tr('伸臂','Reaching');
  if(f.t>=19) return tr('接近工作台','Approach');
  return tr('起飞与悬停','Takeoff and hover');
}

export default function UrdfFlightScene({request,back}:{request:Request;back:()=>void}) {
  const arm=request.binding.backend==='combined';
  const [id]=useState(()=>String(Date.now()));
  const [view,setView]=useState('auto');
  const [com,setCom]=useState(true);
  const [collision,setCollision]=useState(false);
  const [meta,setMeta]=useState<Packet>({});
  const [names,setNames]=useState<string[]>([]);
  const [live,setLive]=useState<Flight[]>([]);
  const [report,setReport]=useState<Report>();
  const [error,fail]=useState('');
  const [stopping,stop]=useState(false);
  const [stale,setStale]=useState(false);
  const latest=useRef(0);
  const f=live[live.length-1];
  const done=!!report||!!error;
  useEffect(()=>{
    let closed=false, started=false, ended=false;
    let queue:Flight[]=[];
    let pending=0;
    const channel=new Channel<Packet>();
    channel.onmessage=p=>{
      if(closed) return;
      if(p.names) setNames(p.names);
      if(p.folder) setMeta(p);
      if(!p.frame) return;
      latest.current=performance.now();
      queue.push(p.frame);
      if(!pending) pending=requestAnimationFrame(()=>{
        const head=queue[queue.length-1].t;
        queue=queue.filter(s=>head-s.t<10);
        setLive(queue.slice());
        pending=0;
      });
    };
    const timer=setTimeout(()=>{
      started=true;
      const {xml,binding,preset,ramp,project}=request;
      invoke<Report>('urdf_sitl_start',{id,request:{xml,binding,preset,ramp,project},onFrame:channel})
        .then(result=>{if(!closed)setReport(result);})
        .catch(e=>{if(!closed)fail(String(e));}).finally(()=>{ended=true;});
    },0);
    const clock=setInterval(()=>setStale(!!latest.current&&performance.now()-latest.current>1500),400);
    return ()=>{
      closed=true; clearTimeout(timer);clearInterval(clock);cancelAnimationFrame(pending);
      if(started&&!ended) void invoke('urdf_sitl_stop',{id});
    };
  },[request,id]);
  const status=error?tr('试验失败','Failed'):report?.cancelled?tr('已停止','Stopped'):
    report?report.passed?tr('验收通过','Passed'):report.checks_failed?tr('未达标','Check failed'):tr('超出观察限值','Limit exceeded'):
    stopping?tr('正在停止','Stopping'):stale?tr('等待数据或日志核验','Waiting for data or log checks'):
    f?phase(f,arm,request.preset):tr('正在启动','Starting');
  const warning=!!error||(done&&!report?.cancelled&&!report?.passed)||(!done&&(stale||
    !!f&&(!arm&&!f.active||Math.abs(f.rpy[1])*deg>10||Math.abs(f.rpy[0])*deg>(arm?10:3))));
  const row=(key:string,v:string,unit='')=><div className="uf-row"><span>{key}</span><b>{v} <small>{unit}</small></b></div>;
  const angles=f?.rpy.map(v=>v*deg);
  return <section className="urdf-flight" data-testid="urdf-flight">
    <header>
      <strong>{tr('飞行视景','Flight scene')}</strong>
      <b data-warning={warning}>{status}</b>
      <code>{fmt(f?.t)} s</code>
      <span>{arm?'F450_PX4 · '+request.preset+' · '+request.ramp+' s':'W6PX4 · '+request.preset}</span>
      <i/>
      <select value={view} aria-label={tr('视角','Camera')} onChange={e=>setView(e.target.value)}>
        <option value="auto">{tr('自动跟拍','Auto follow')}</option>
        <option value="body">{tr('机体','Body')}</option>
        {arm&&<option value="close">{tr('夹爪','Gripper')}</option>}
        <option value="wide">{tr('全景','Overview')}</option>
        <option value="free">{tr('自由','Orbit')}</option>
      </select>
      <label><input type="checkbox" checked={com} onChange={()=>setCom(!com)}/>{tr('重心','CG')}</label>
      <label><input type="checkbox" checked={collision} onChange={()=>setCollision(!collision)}/>{tr('碰撞体','Collision')}</label>
      {done?<button data-action="back" onClick={back}>{tr('返回 URDF 编辑','Back to URDF')}</button>:
        <button data-action="stop" disabled={stopping} onClick={()=>{
          stop(true); void invoke('urdf_sitl_stop',{id}).catch(e=>{stop(false);fail(String(e));});
        }}>{tr('停止试验','Stop trial')}</button>}
    </header>
    <main>
      <div className="uf-stage">
        <FlightStage request={request} frame={f} names={names} view={view} com={com} collision={collision}/>
        {com&&<span className="uf-legend">● {tr('系统重心','System CG')} {f?.held&&tr('（含载荷）',' + payload')}</span>}
        {error&&<div role="alert">{error}</div>}
        {report&&!report.cancelled&&<div className="uf-report" role="status">
          <strong>{status}　{report.steps} {tr('步','steps')} · 500 Hz</strong>
          <span>{arm?tr('抓取段 30–42 s','Grasp 30–42 s'):tr('全程','Run')}　{tr('姿态峰值','Peak roll / pitch')} {fmt(report.max_roll_deg)}° / {fmt(report.max_pitch_deg)}°</span>
          <span>Δ CG Z　{mm(report.cgSpan)} mm</span>
          {arm?<><span>{tr('高度极差','Height span')}　{mm(report.heightSpan)} mm</span>
            <span>{tr('最低离台','Min. lift')} 35–39 s　{mm(report.clearance)} mm</span>
            <span>{tr('抓起 / 释放 / 恢复','Lift / release / recovery')}　{report.lifted?'✓':'×'} / {report.released?'✓':'×'} / {report.recovered?'✓':'×'}</span>
            <span>{tr('释放后稳定','Settling time')}　{fmt(report.release_settle_s)} s</span>
            <span>{tr('电机饱和次数','Saturation samples')}　{report.saturation_samples}</span>
            {!!report.limits?.length&&<b>{tr('超限','Limits')}　{report.limits.join(' · ')}</b>}
            </>:
            <span>{tr('闭链峰值误差','Peak closure error')}　{fmt(report.max_loop_error_mm,4)} mm</span>}
          {report.checks_failed&&<b>{report.checks_failed}</b>}
        </div>}
      </div>
      <aside>
        <h3>PX4 SITL　{meta.instance??'—'} <small>{arm?f?.armed?f.offboard?'OFFBOARD':'ARMED':tr('未解锁','DISARMED'):f?.active?'ACTIVE':'—'}</small></h3>
        {row(tr('基座高度','Base height'),fmt(f&&-f.down,3),'m')}
        {row(tr('横滚 / 俯仰','Roll / pitch'),fmt(angles?.[0])+' / '+fmt(angles?.[1]),'°')}
        <Trend list={live} keys={[s=>s.rpy[0]*deg,s=>s.rpy[1]*deg]}/>
        {arm?row(tr('伸缩 / 夹爪行程','Arm / jaw travel'),mm(f?.positions[0])+' / '+mm(f?.positions[1]),'mm'):
          <>{row(tr('控制序号 / 闭链误差','Cycle / closure'),fmt(f?.seq,0)+' / '+fmt(f&&f.gap*1000,4),'mm')}
            {row(tr('俯仰估计误差','Pitch estimate error'),fmt(f&&f.estimate!=null?f.estimate-f.rpy[1]*deg:null,3),'°')}</>}
        <h3>{tr('质量与重心','Mass and CG')} <small>FRD</small></h3>
        {row(tr('系统质量','System mass'),fmt(f?.mass,3),'kg')}
        {row('CG X / Y / Z',f?f.cg.map(mm).join(' / '):'—','mm')}
        <Trend list={live} keys={[s=>s.cg[0]*1000,s=>s.cg[2]*1000]}/>
        <h3>{tr('接触反作用力','Reaction forces')} <small>Bullet</small></h3>
        {row(tr('地面支撑 ↑','Surface ↑'),fmt(f?.surface),'N')}
        {arm?<>{row(tr('安装点反力 Z','Mount Fz'),fmt(f?.reaction),'N')}
          {row(tr('夹紧力 / 载荷力 ↓','Grip / load ↓'),fmt(f?.grip)+' / '+fmt(f?.load),'N')}
          {row(tr('桌面支撑 ↑','Table ↑'),fmt(f?.support),'N')}
          {row(tr('物体离台 / 接触点','Gap / contacts'),mm(f?.clearance)+' mm / '+fmt(f?.points,0))}
          <Trend list={live} keys={[s=>s.load??0,s=>s.support??0]}/>
        </>:<>{row(tr('接触点','Contacts'),fmt(f?.contacts,0))}
          <Trend list={live} keys={[s=>s.surface]}/></>}
        <p>{tr('最近 10 s · 蓝 / 绿','Last 10 s · blue / green')}<br/>
          {tr('横滚 / 俯仰','Roll / pitch')}　CG X / Z　{arm?tr('载荷 / 桌面','Load / table'):tr('地面支撑','Surface')}</p>
      </aside>
    </main>
    <footer title={meta.folder}>JSBSim + Bullet　·　Δt 2 ms / {request.binding.substeps} {tr('子步','substeps')}　·　{meta.folder}</footer>
  </section>;
}
