import { uiText } from '../i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { voiceCancel,voiceGetConfig,voiceInterpret,voiceProbe,voiceRecordCancel,voiceRecordStart,voiceSaveConfig,voiceSynthesize,voiceTranscribe,type VoiceConfiguration } from '../voice/api';
import { checkPlan,describeAction,isLocalVoiceRead,isReadOnly,matchLocalVoiceAction,runVoicePlan,validatePlan,voiceInterpretationContext,type StepResult,type VoiceConfig,type VoiceContext,type VoicePlan } from '../voice/model';
import { collectVoiceContext,executeVoiceAction,executeVoiceReadAction,readVoiceContext,type VoiceHost } from '../voice/runtime';
import { commitVoiceParameterEdit,isParameterCancellation,isParameterConfirmation,isParameterFollowUpPrefix,prepareVoiceParameterCommand,type VoiceParameterEdit } from '../voice/modelParameters';
import { parsePx4VoiceParameter } from '../voice/px4Parameters';
import { requestPx4VoiceParameter, type Px4VoiceParameterPreview, type Px4VoiceParameterResult } from '../px4/voiceParameters';
import { formatParameterValue } from '../px4/protocol';
import VoiceSettingsForm from './VoiceSettingsForm';
import './VoiceAssistant.css';

type Phase='idle'|'starting_recording'|'recording'|'transcribing'|'context'|'thinking'|'executing'|'speaking'|'saving'|'probing';
const phaseLabels:Record<Phase,string>={get idle() { return uiText("就绪", "Ready"); },get starting_recording() { return uiText("打开麦克风", "Opening microphone…"); },get recording() { return uiText("正在录音", "Recording"); },get transcribing() { return uiText("识别语音", "Transcribing…"); },get context() { return uiText("读取当前上下文", "Reading context…"); },get thinking() { return uiText("大模型解析中", "Interpreting command…"); },get executing() { return uiText("执行操作中", "Executing…"); },get speaking() { return uiText("语音播报中", "Speaking…"); },get saving() { return uiText("保存配置", "Save Settings"); },get probing() { return uiText("检查服务连接", "Checking connection…"); }};
type Pending={kind:'simulation';plan:VoicePlan;context:VoiceContext}|{kind:'parameter';edit:VoiceParameterEdit}|
  {kind:'px4-parameter';preview:Px4VoiceParameterPreview;instance:string};
const px4ValueText=(result:Px4VoiceParameterResult,value=result.value)=>
  [formatParameterValue(value,result.type),result.units].filter(Boolean).join(' ');
export default function VoiceAssistant({open,onClose,host,onExecutingChange}:{open:boolean;onClose:()=>void;host:VoiceHost;onExecutingChange?:(busy:boolean)=>void}){
  const hostRef=useRef(host);hostRef.current=host;
  const [tab,setTab]=useState<'operation'|'settings'>('operation'),[settings,setSettings]=useState<VoiceConfiguration>(),[draft,setDraft]=useState<VoiceConfig>();
  const [phase,setPhase]=useState<Phase>('idle'),[text,setText]=useState(''),[reply,setReply]=useState(''),[error,setError]=useState(''),[speechError,setSpeechError]=useState('');
  const [configLoading,setConfigLoading]=useState(false);
  const [pending,setPending]=useState<Pending>(),[steps,setSteps]=useState<StepResult[]>([]),[probe,setProbe]=useState(''),[elapsed,setElapsed]=useState(0),[executionBusy,setExecutionBusy]=useState(false);
  const epoch=useRef(0),request=useRef(''),recording=useRef<{id:number;maxSeconds:number;started:number}>(),autoStop=useRef<ReturnType<typeof setTimeout>>(),player=useRef<HTMLAudioElement>(),audioUrl=useRef(''),executing=useRef(false);
  const stopAudio=()=>{player.current?.pause();player.current=undefined;if(audioUrl.current){URL.revokeObjectURL(audioUrl.current);audioUrl.current='';}};
  const cancel=useCallback((keepParameterEdit=false)=>{
    epoch.current++;if(request.current){void voiceCancel(request.current).catch(()=>{});request.current='';}
    if(recording.current){void voiceRecordCancel(recording.current.id).catch(()=>{});recording.current=undefined;}
    clearTimeout(autoStop.current);stopAudio();setPending(current=>keepParameterEdit&&current?.kind!=='simulation'?current:undefined);setPhase('idle');
  },[]);
  useEffect(()=>()=>{cancel();},[cancel]);
  useEffect(()=>{onExecutingChange?.(executionBusy);return()=>onExecutingChange?.(false);},[executionBusy,onExecutingChange]);
  useEffect(()=>{if(!open){cancel();return;}let disposed=false;setConfigLoading(true);void voiceGetConfig().then(async value=>{if(!disposed&&value.recordingId&&!recording.current)await voiceRecordCancel(value.recordingId);if(!disposed){setSettings(value);setDraft(value.config);}}).catch(e=>{if(!disposed){setSettings(undefined);setDraft(undefined);setError(String(e));}}).finally(()=>{if(!disposed)setConfigLoading(false);});return()=>{disposed=true;};},[open,cancel]);
  useEffect(()=>{const show=(event:Event)=>{const detail=(event as CustomEvent).detail;if(detail==='settings'||detail==='operation'){cancel();setTab(detail);}};window.addEventListener('jsbsim-voice-open',show);return()=>window.removeEventListener('jsbsim-voice-open',show);},[cancel]);
  useEffect(()=>{if(phase!=='recording')return;const timer=setInterval(()=>setElapsed(recording.current?(Date.now()-recording.current.started)/1000:0),200);return()=>clearInterval(timer);},[phase]);
  const speak=async(message:string,token:number)=>{
    if(!settings?.config.speakReplies||token!==epoch.current)return;
    setSpeechError('');setPhase('speaking');const id=crypto.randomUUID();request.current=id;
    try{const audio=await voiceSynthesize(message.slice(0,400),id);if(token!==epoch.current)return;request.current='';
      const bytes=Uint8Array.from(atob(audio.data),char=>char.charCodeAt(0));audioUrl.current=URL.createObjectURL(new Blob([bytes],{type:audio.mime}));
      const element=new Audio(audioUrl.current);player.current=element;element.onended=()=>{if(token===epoch.current){stopAudio();setPhase('idle');}};element.onerror=()=>{if(token===epoch.current){stopAudio();setSpeechError(uiText("语音播放失败；文字结果仍可查看", "Voice playing failed; text results are still available"));setPhase('idle');}};await element.play();
    }catch(e){if(token===epoch.current){setSpeechError(uiText("播报失败：{0}", "Failed to broadcast: {0}", String(e)));setPhase('idle');}}
  };
  const execute=async(value:Pending,token:number)=>{
    if(executing.current||token!==epoch.current)return;executing.current=true;setExecutionBusy(true);setPending(undefined);setSteps([]);setError('');setPhase('executing');const results:StepResult[]=[];
    try{
      if(value.kind==='parameter'){
        const message=commitVoiceParameterEdit(value.edit,hostRef.current.binding());
        results.push({action:value.edit.changes.join('；'),ok:true,message});setSteps(results);
      }else if(value.kind==='px4-parameter'){
        const binding=hostRef.current.binding();
        if(binding.instance!==value.instance||Date.now()>=value.preview.expiresAt)throw Error(uiText("实例已变化或 PX4 参数预览已过期，请重新解析", "Instance changed or PX4 parameter preview expired, please resolve"));
        const actual=await requestPx4VoiceParameter({kind:'commit',instance:value.instance,previewId:value.preview.previewId});
        if(token!==epoch.current)return;
        if(actual.kind!=='written')throw Error(uiText("PX4 工具箱未确认写入结果", "The PX4 toolbox did not confirm the writing result"));
        const message=uiText("{0} 已写入并回读确认：{1}{2}", "{0} written and read back: {1} {2}", actual.name, px4ValueText(actual), actual.rebootRequired?uiText("。需重启飞控后生效。", ". Effective once the flight control is restarted."):'');
        results.push({action:actual.target,ok:true,message});setSteps(results);
      }else await runVoicePlan(value.plan,value.context,{
        current:()=>readVoiceContext(hostRef.current,{models:value.context.models,scripts:value.context.scripts,errors:value.context.catalogErrors}),
        binding:()=>hostRef.current.binding(),cancelled:()=>epoch.current!==token,
        execute:(action,context)=>executeVoiceAction(action,context,hostRef.current,()=>epoch.current===token&&Date.now()<=value.plan.expiresAtMs),
        onStep:result=>{results.push(result);setSteps([...results]);},
      });
      if(token===epoch.current){setPhase('idle');await speak(results[results.length-1]?.message||'操作已完成',token);}
    }catch(e){if(token===epoch.current){setError(String(e));setPhase('idle');}}
    finally{executing.current=false;setExecutionBusy(false);}
  };
  const analyze=async(input=text,fromSpeech=false)=>{
    if(executing.current||!input.trim())return;
    const confirmingParameter=isParameterConfirmation(input);
    cancel();const token=epoch.current;setError('');setSpeechError('');setReply('');setSteps([]);
    try{
      if(confirmingParameter){
        if(pending?.kind!=='parameter'&&pending?.kind!=='px4-parameter')throw Error(uiText("当前没有待确认的参数修改", "There are currently no parameters to be confirmed"));
        await execute(pending,token);return;
      }
      if((pending?.kind==='parameter'||pending?.kind==='px4-parameter')&&isParameterCancellation(input)){
        const message=uiText("已放弃参数修改", "Dropped Parameter Changes");
        setReply(message);await speak(message,token);return;
      }
      const px4=parsePx4VoiceParameter(input,hostRef.current.binding().instance,fromSpeech);
      if(px4){
        setPhase('context');
        const result=await requestPx4VoiceParameter(px4);
        if(token!==epoch.current)return;
        setPhase('idle');
        if(result.kind==='preview'){
          setPending({kind:'px4-parameter',preview:result,instance:px4.instance});
          await speak(`准备写入 PX4 参数 ${result.name}。原值 ${px4ValueText(result)}，新值 ${px4ValueText(result,result.next)}。请确认写入。`,token);
        }else{
          const message=`${result.target} · ${result.name} = ${px4ValueText(result)}`;
          setReply(message);await speak(message,token);
        }
        return;
      }
      const parameter=prepareVoiceParameterCommand(input,hostRef.current.binding(),fromSpeech);
      if(parameter){
        if(parameter.type==='edit_model_parameter'){
          setPending({kind:'parameter',edit:parameter});
          await speak(`已预览 ${parameter.changes.length} 项模型参数修改。${parameter.changes.join('。')}。请确认修改。`,token);
        }else{setReply(parameter.reply);await speak(parameter.reply,token);}
        return;
      }
      setPhase('context');
      const local=matchLocalVoiceAction(input);
      if(local){
        if(isLocalVoiceRead(local)){
          const message=await executeVoiceReadAction(local,hostRef.current,()=>{if(token!==epoch.current)throw Error(uiText("已取消操作", "Canceled"));});
          if(token!==epoch.current)return;
          setSteps([{action:describeAction({type:local}),ok:true,message}]);setPhase('idle');await speak(message,token);
        }else{
          const context=await readVoiceContext(hostRef.current,{models:[],scripts:[],errors:[]});
          if(token!==epoch.current)return;
          const now=Date.now(),plan:VoicePlan={id:crypto.randomUUID(),createdAtMs:now,expiresAtMs:now+60_000,reply:'',actions:[{type:local}]};
          checkPlan(plan,context);setPending({kind:'simulation',plan,context});setPhase('idle');
        }
        return;
      }
      const context=await collectVoiceContext(hostRef.current);if(token!==epoch.current)return;
      setPhase('thinking');const id=crypto.randomUUID();request.current=id;const plan=await voiceInterpret(input,voiceInterpretationContext(context),id);
      if(token!==epoch.current)return;request.current='';validatePlan(plan);checkPlan(plan,context);setReply(plan.reply);setPhase('idle');
      if(plan.actions.length&&plan.actions.every(isReadOnly))await execute({kind:'simulation',plan,context},token);
      else if(plan.actions.length)setPending({kind:'simulation',plan,context});else await speak(plan.reply,token);
    }catch(e){if(token===epoch.current){request.current='';setError(String(e));setPhase('idle');}}
  };
  const finishRecording=async()=>{
    const session=recording.current;if(!session)return;recording.current=undefined;clearTimeout(autoStop.current);setPhase('transcribing');const token=epoch.current,id=crypto.randomUUID();request.current=id;
    try{const transcript=await voiceTranscribe(session.id,id);if(token!==epoch.current)return;request.current='';setText(transcript);await analyze(transcript,true);}
    catch(e){void voiceRecordCancel(session.id).catch(()=>{});if(token===epoch.current){setError(String(e));setPhase('idle');}}
  };
  const startRecording=async()=>{
    if(executing.current)return;cancel(true);const token=epoch.current;setError('');setReply('');setSteps([]);setElapsed(0);setPhase('starting_recording');
    try{const session=await voiceRecordStart();if(token!==epoch.current){void voiceRecordCancel(session.id);return;}recording.current={...session,started:Date.now()};setPhase('recording');autoStop.current=setTimeout(()=>void finishRecording(),session.maxSeconds*1000);}
    catch(e){if(token===epoch.current){setError(String(e));setPhase('idle');}}
  };
  const save=async()=>{if(!draft)return;setPhase('saving');setError('');const token=epoch.current;try{const config=await voiceSaveConfig(draft);if(token===epoch.current){setSettings(s=>s&&({...s,config}));setDraft(config);setProbe('语音配置已保存，立即生效');setPending(undefined);}}catch(e){if(token===epoch.current)setError(String(e));}finally{if(token===epoch.current)setPhase('idle');}};
  const check=async()=>{if(!draft)return;setPhase('probing');setError('');const token=epoch.current,id=crypto.randomUUID();request.current=id;try{const result=await voiceProbe(draft,id);if(token===epoch.current)setProbe(`大模型：${result.llm.ok?'✓':'×'} ${result.llm.message}\n语音识别：${result.asr.ok?'✓':'×'} ${result.asr.message}${result.llm.models.length?'\n可用模型：'+result.llm.models.join('、'):''}`);}catch(e){if(token===epoch.current)setError(String(e));}finally{if(token===epoch.current){request.current='';setPhase('idle');}}};
  if(!open)return null;
  const busy=configLoading||phase!=='idle'&&phase!=='speaking',enabled=!!settings?.config.enabled;
  return <aside className="voice-assistant" role="dialog" aria-label={uiText("大模型语音操作", "AI Voice Control")}>
    <header><div><b>{uiText("🎙 大模型语音操作", "AI Voice Control")}</b><small>{uiText("实例 ", "Instance ")}{host.binding().instance} · {phaseLabels[phase]}{phase==='recording'?` ${elapsed.toFixed(1)} s`:''}</small></div><button aria-label={uiText("关闭语音助手", "Close Voice Assistant")} onClick={onClose}>×</button></header>
    <nav><button className={tab==='operation'?'active':''} onClick={()=>setTab('operation')}>{uiText("语音操作", "Voice Commands")}</button><button className={tab==='settings'?'active':''} onClick={()=>{cancel();setTab('settings');}}>{uiText("服务配置", "Service Settings")}</button></nav>
    <div className="voice-content">
      {error&&<p className="voice-error" role="alert">{error}</p>}
      {tab==='settings'?(draft?<><VoiceSettingsForm value={draft} onChange={setDraft} onSave={()=>void save()} onProbe={()=>void check()} busy={busy||executionBusy} recorders={settings?.capabilities.recorders||[]}/>{probe&&<pre className="voice-probe" role="status">{probe}</pre>}</>:<p>{uiText("正在读取语音配置…", "Reading voice configuration...")}</p>):<>
        {!enabled&&<p className="voice-notice">{uiText("尚未启用。请在“服务配置”中配置语音识别地址，启用并保存。模型参数指令在本机解析。", "Not yet enabled. Please configure the voice recognition address in Service Configuration to enable and save. Model Parameter commands are parsed on this machine.")}</p>}
        <div className="voice-buttons"><button className={'voice-record'+(phase==='recording'?' recording':'')} disabled={!enabled||busy&&phase!=='recording'||executionBusy} onClick={()=>void(phase==='recording'?finishRecording():startRecording())}>{phase==='recording'?uiText("■ 停止并识别", "Stop and Transcribe"):uiText("🎙 开始录音", "Start Recording")}</button>{phase!=='idle'&&<button onClick={()=>cancel()}>{phase==='executing'?uiText("取消后续操作", "Cancel Remaining Actions"):uiText("取消", "Cancel")}</button>}</div>
        <label className="voice-instruction">{uiText("识别文字 / 文字指令", "Transcript or Typed Command")}<textarea aria-label={uiText("语音指令文字", "Speech command text")} rows={4} disabled={busy} value={text} placeholder={uiText("例如：把空重改成3.2千克，再把翼展改成2米", "Example: set empty weight to 3.2 kg and wingspan to 2 m")} onChange={e=>{const input=e.target.value;cancel(isParameterFollowUpPrefix(input));setText(input);setReply('');}}/></label>
        <div className="voice-buttons"><button className="voice-primary" disabled={!enabled||busy||!text.trim()||executionBusy} onClick={()=>void analyze()}>{uiText("解析指令", "Parsing Command")}</button><small>{uiText("改参数和运行操作会先预览。", "The reparators and running operations are previewed.")}</small></div>
        {reply&&<div className="voice-reply" role="status"><p>{reply}</p></div>}
        {pending?.kind==='simulation'&&<section className="voice-preview" aria-label={uiText("语音操作预览", "Voice Operation Preview")}><b>{uiText("待执行操作", "Pending Actions")}</b><ol>{pending.plan.actions.map((a,i)=><li key={i}>{describeAction(a)}</li>)}</ol><small>{uiText("实例 ", "Instance ")}{pending.context.binding.instance}{uiText(" · 有效 60 秒。预览后改变连接或运行状态，需要重新解析。", " · Preview expires in 60 seconds. Recheck the command if the connection or runtime state changes.")}</small>{pending.plan.actions.some(a=>a.type==='start_test')&&<p>{uiText("当前测试脚本：", "Current test script: ")}{pending.context.test.name}</p>}{pending.plan.actions.some(a=>a.type==='start_px4')&&<pre className="voice-probe">{JSON.stringify(pending.context.px4Config,null,2)||uiText("尚未保存软件飞控配置", "Software flight configuration not yet saved")}</pre>}<div className="voice-buttons"><button className="voice-primary" disabled={busy||executionBusy} onClick={()=>void execute(pending,epoch.current)}>{uiText("执行上述操作", "Run These Actions")}</button><button onClick={()=>cancel()}>{uiText("放弃", "Discard")}</button></div></section>}
        {pending?.kind==='parameter'&&<section className="voice-preview" aria-label={uiText("参数修改预览", "Parameter Changes Preview")}>
          <b>{pending.edit.aircraft.name}{uiText(" · 编辑器草稿", " • Draft editor")}</b>
          <ul>{pending.edit.changes.map((change,index)=><li key={index}>{change}</li>)}</ul>
          {pending.edit.notes.map(note=><p key={note}>{note}</p>)}
          <small>{uiText("预览有效 60 秒。可点击确认，或再次录音说“确认修改”或“取消修改”。", "Preview is valid for 60 seconds. You can either confirm by clicking, or record again \" Confirm Changes \" or \" Cancel Changes \".")}</small>
          <div className="voice-buttons"><button className="voice-primary" disabled={busy||executionBusy} onClick={()=>void execute(pending,epoch.current)}>{uiText("确认修改", "Confirm changes")}</button><button onClick={()=>cancel()}>{uiText("放弃", "Discard")}</button></div>
        </section>}
        {pending?.kind==='px4-parameter'&&<section className="voice-preview" aria-label={uiText("PX4 参数写入预览", "Review PX4 Parameter Writes")}>
          <b>{uiText("写入 PX4 · ", "Write PX4. ")}{pending.preview.name}</b>
          <p>{pending.preview.target}</p>
          <p>{px4ValueText(pending.preview)} → {px4ValueText(pending.preview,pending.preview.next)}</p>
          {pending.preview.rebootRequired&&<p>{uiText("此参数需重启飞控后生效。", "This parameter shall be effective once the flight control has been restarted.")}</p>}
          <small>{uiText("预览有效 60 秒。可再次录音说“确认写入”或“取消写入”。", "Preview is valid for 60 seconds. Recording is repeated to say \" Confirmed writing\" or \" Cancel writing\".")}</small>
          <div className="voice-buttons"><button className="voice-primary" disabled={busy||executionBusy} onClick={()=>void execute(pending,epoch.current)}>{uiText("确认写入飞控", "Write to Flight Controller")}</button><button onClick={()=>cancel()}>{uiText("放弃", "Discard")}</button></div>
        </section>}
        {!!steps.length&&<section className="voice-results" aria-label={uiText("语音执行结果", "Voice Command Results")}><b>{uiText("执行结果", "Results")}</b>{steps.map((s,i)=><div key={i} className={s.ok?'':'voice-error'}><strong>{s.ok?'✓':'×'} {s.action}</strong><p>{s.message}</p></div>)}</section>}
        {speechError&&<div className="voice-notice"><p>{speechError}</p>{player.current&&<button onClick={()=>{setSpeechError('');setPhase('speaking');void player.current?.play().catch(e=>{setSpeechError(String(e));setPhase('idle');});}}>{uiText("播放播报", "Play the broadcast.")}</button>}</div>}
        {executionBusy&&<p className="voice-notice">{uiText("已提交的操作可能继续完成；取消只阻止后续步骤。", "Submitted actions may still complete. Cancel stops subsequent actions.")}</p>}
        <p className="voice-scope">{uiText("说“这个模块有哪些参数”可查询所选模型模块。也可以在 PX4 工具箱点选参数，再说“查询工具箱选中的参数”。", "Says \"What are the parameters of this module\" to search for the selected model module. You can also click on the PX4 toolbox and add \" the parameters selected in the query toolbox\".")}</p>
      </>}
    </div>
  </aside>;
}
