import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { assembly, model, type Trial } from '../../workshop/f450/assembly';
import { decodeFlight, measuredState, type FlightLog } from '../../workshop/f450/flight';
import GraspScene, { Gauges, label } from '../../workshop/f450/GraspScene';
import { Stage, views, type View } from '../../workshop/f450/Stage';

type Packet = {
  frame:number[]; instance:number; case:string; px4Time:number;
  events:Partial<FlightLog['px4']>; armed:boolean; offboard:boolean; airborne:boolean; final:boolean;
};
type Snapshot = {
  id:string; instance:number; seq:number; folder:string; ageMs:number|null; frames:Packet[];
  state:'starting'|'live'|'stopping'|'stopped'|'saving'|'done'|'failed'; error:string|null;
};

const statusText = {
  starting:'等待 PX4 与动力学就绪', live:'实时仿真', stopping:'正在结束仿真',
  stopped:'已停止', saving:'已上锁，正在生成本次记录', done:'飞行结束', failed:'仿真中断',
};

// Only the current process's FDM clock advances this view. Retain all samples
// between draws for the trace and contact transitions, even on slow GPUs.
class Measurements {
  history:number[][]=[];
  ground=0;
  private count=0;
  private phase=[0,0,0,0];
  private times:Record<string,number>={};
  last?:Packet;
  carried=false;
  dropped=false;
  supported=false;
  peak=0;
  gaps=0;
  append(packet:Packet, trial:Trial, instance:number) {
    const f=packet.frame, prev=this.last?.frame;
    if (packet.case!==trial.preset || packet.instance!==instance || f.length!==27 || !f.every(Number.isFinite))
      throw Error('机型、实例或遥测字段不匹配');
    if (prev && f[0]<prev[0]) throw Error('仿真时钟回退');
    this.last=packet;
    if (prev && f[0]===prev[0]) return;
    if (prev) {
      this.gaps+=Math.max(0,Math.round((f[0]-prev[0])/.02)-1);
      for(let i=0;i<4;i++) this.phase[i]+=(f[0]-prev[0])*(prev[23+i]+f[23+i])*Math.PI/60;
    }
    // Use the settled skid height, matching the offline analysis at 6–9 s.
    if (!this.count) this.ground=f[3];
    if (f[0]>=6 && f[0]<9) this.ground+=(f[3]-this.ground)/++this.count;
    const state=measuredState(f,this.phase,this.ground,model.cases[trial.preset].grams);
    if (state.fingers>=2) this.times.contact??=f[0];
    if (state.held) {
      this.carried=true;
      this.times.pickup??=f[0];
    }
    if (this.carried && f[0]>=39.5 && !state.fingers && state.gap>.001) {
      this.dropped=true;
      this.times.release??=f[0];
    }
    if(this.dropped && state.support>.01 && state.gap<.002) {
      this.supported=true;
      this.times.table??=f[0];
    }
    if (f[0]>=29 && f[0]<47) this.peak=Math.max(this.peak,Math.hypot(state.roll,state.pitch));
    this.history.push(f);
  }

  display(grams:number) {
    const p=this.last;
    if (!p) return null;
    const t=p.frame[0], e=p.events;
    const state=measuredState(p.frame,this.phase,this.ground,grams);
    const stage = e.stop?'上锁':e.down?'触地':e.auto?'降落':t>=47?'返航':t>=40.5?'恢复':
      t>=39.5?'释放':t>=35.5?'悬停':t>=33.2?'收臂':t>=32.5?'闭爪':t>=31?'伸臂':
      t>=25?'悬停':t>=19?'进场':e.up?'起飞':p.armed?'解锁':'待机';
    const contact = !grams?'空载对照':state.held?'带载离台':state.fingers>=2?'双指接触':
      state.support>.01?'台面支承':state.gap>.001?'自由下落':'接触过渡';
    const mode=e.stop?'已上锁':!p.armed?'待机':p.offboard?'OFFBOARD':e.auto?'AUTO LAND':'已解锁';
    return {t,state,stage,contact,mode,history:{frames:this.history,ground:this.ground},
      peak:this.peak,gaps:this.gaps,times:{...this.times},events:e,px4Time:p.px4Time};
  }
}

type Props={trial:Trial;onClose:()=>void};
export default function LiveGrasp({trial,onClose}:Props) {
  const {preset,ramp}=trial;
  const grams=model.cases[preset].grams;
  const [view,camera]=useState<View>('自动跟拍');
  const [snap,setSnap]=useState<Snapshot>();
  const [data,setData]=useState<ReturnType<Measurements['display']>>(null);
  const [error,setError]=useState('');
  const [recording,setRecording]=useState<FlightLog>();
  const [closing,setClosing]=useState(false);
  const closeRef=useRef(onClose);
  closeRef.current=onClose;

  useEffect(()=>{
    let disposed=false, id='', seq=0, timer=0;
    const samples=new Measurements();
    const stop=()=>{ if(id) void invoke('f450_stop',{id}).catch(()=>{}); };
    const poll=async()=>{
      try {
        const packet=await invoke<Snapshot>('f450_status',{id,since:seq});
        if(disposed) return;
        if(packet.id!==id || packet.seq<seq) throw Error('试飞会话已更换');
        for(const frame of packet.frames) samples.append(frame,{preset,ramp},packet.instance);
        if (packet.frames.length) setData(samples.display(grams));
        seq=packet.seq;
        setSnap(packet);
        if (packet.state==='stopped') {closeRef.current();return;}
        if (packet.state==='done'||packet.state==='failed') return;
        timer=window.setTimeout(poll,packet.state==='live'?22:120);
      } catch(e) {
        stop();
        if(!disposed) setError(String(e));
      }
    };
    // Defer until the scene is mounted. StrictMode's mount probe is cancelled
    // before it can issue a second native start.
    timer=window.setTimeout(async()=>{
      try {
        const run=await invoke<Snapshot>('f450_start',{assemblyJson:JSON.stringify(assembly(preset,ramp))});
        id=run.id;
        if(disposed) {stop();return;}
        setSnap(run);
        void poll();
      } catch(e) { if(!disposed) setError(String(e)); }
    },0);
    window.addEventListener('pagehide',stop);
    return ()=>{disposed=true;clearTimeout(timer);window.removeEventListener('pagehide',stop);stop();};
  },[preset,ramp,grams]);

  const running=snap && ['starting','live','stopping'].includes(snap.state);
  // A stop request can race the last disarm sample or an IPC failure.
  useEffect(()=>{
    if(closing && (!running || error)) closeRef.current();
  },[closing,running,error]);
  const close=async()=>{
    if(!running || error) {onClose();return;}
    setClosing(true);
    try {await invoke('f450_stop',{id:snap.id});}
    catch(e){setError(String(e));setClosing(false);}
  };
  const review=async()=>{
    if(!snap) return;
    try {
      const log=decodeFlight(await invoke<string>('f450_recording',{id:snap.id}));
      if(log.case!==preset || log.grasp.lift_seconds!==ramp) throw Error('试飞参数不符');
      setRecording(log);
    } catch(e) {setError(String(e));}
  };
  if(recording) return <GraspScene playback recording={recording} initial={preset} onClose={()=>setRecording(undefined)}/>;
  const stale = snap?.state==='live' && (snap.ageMs??0)>500;
  const message=error || snap?.error;
  const status=message?'试飞异常':stale?'遥测超时，保留最后姿态':snap?statusText[snap.state]:'启动本机 PX4 SITL…';
  const marks:[string,number|undefined][]=[
    ['解锁',data?.events.arm],['起飞',data?.events.up],['双指接触',data?.times.contact],
    ['离台',data?.times.pickup],['释放',data?.times.release],['落台',data?.times.table],
    ['着地',data?.events.down],['上锁',data?.events.stop],
  ];
  return <div className="f450-studio f450-live" role="dialog" aria-label="飞行视景 · PX4 实时闭环"
    data-testid="flight-scene" data-mode="px4-live" data-run={snap?.id} data-state={snap?.state}
    data-seq={snap?.seq} data-time={data?.t}>
    <div className="f-bar">
      <strong>F450_PX4</strong><span className="f-sub">飞行视景　/　PX4 SITL {snap?.instance}</span>
      <span className="f-spec">{label(preset)} · {ramp} s</span>
      {snap?.state==='done' && <button className="f-main" onClick={review}>回看本次试飞</button>}
      <button className={running?'f-stop':''} disabled={closing} onClick={close}>
        {closing?'正在停止…':running?'停止仿真并返回车间':'返回车间'}</button>
    </div>
    <div className="f-main-area">
      <div className="f-canvas">
        <Stage state={data?.state} preset={preset} time={data?.t??0} view={view} joints={[0,0,0]}/>
        <div className="f-views">{views.map(v=><button key={v} aria-pressed={view===v} onClick={()=>camera(v)}>{v}</button>)}</div>
        {data && <div className="f-status"><i/>{data.stage}　/　{data.contact}</div>}
        <div className="f-caption">JSBSim + Bullet　/　500 Hz · 视景 50 Hz　{snap?.state==='live' && '实时遥测'}</div>
        {(!data || message || stale) && <div role="status" className="f-notice">{message || status}</div>}
      </div>
      <div className="f-data">
        {data ? <Gauges state={data.state} current={data.history} time={data.t} mode={data.mode}/> :
          <><h3>闭环试验</h3><p>正在准备本机独立实例，等待飞控与动力学遥测。</p></>}
      </div>
    </div>
    <div className="f-transport">
      <div className="f-row"><b>{status}</b>
        <output>FDM {data?.t.toFixed(3)??'—'} s　 PX4 {data?.px4Time.toFixed(3)??'—'} s</output>
        <span>抓取峰值倾角 {data?.peak.toFixed(2)??'—'}°</span>
        {data && <span>视景缺帧 {data.gaps}</span>}
        {snap?.state==='done' && <span>{!grams?'空载对照':data?.times.table?'已抓起并释放落台':'未确认完整抓取，请检查记录'}</span>}
      </div>
      <div className="f-events">{marks.map(([name,time])=>
        <div key={name} data-detected={time!=null}>{name}<span>{time!=null?time.toFixed(2)+' s':'—'}</span></div>)}</div>
      {(message || snap?.state==='done') && snap?.folder && <small>试飞目录　{snap.folder}</small>}
    </div>
  </div>;
}
