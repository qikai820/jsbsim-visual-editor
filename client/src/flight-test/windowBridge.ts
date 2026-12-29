import type { HilScope } from './hilScope';
import { emitTo, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { runOwnerLog, setRemoteLogHandler, type LogRequest } from './mcpLogs';
import type { Px4Connection } from '../px4/connection';
import { useSignalMonitorStore } from '../store/signalMonitorStore';
import { hideTestToolbox, latestTestSnapshot, selectRcSource, setRemoteTestController, startFlightTest, startSuppliedTest, stopFlightTest, useFlightTestStore, type RcSource, type RcSourceStatus, type SessionState, type TestSnapshot } from './session';
import { runOwnerNsh, setRemoteNshHandler, type NshRequest, type NshResult } from './mcpNsh';
import { runOwnerPx4VoiceParameter, setRemotePx4VoiceParameters, type Px4VoiceParameterRequest, type Px4VoiceParameterResult } from '../px4/voiceParameters';
import { editIdentificationModel, type IdentificationEditRequest, type IdentificationEditResponse } from '../utils/modelIdentificationEditor';

import { runToolboxConnection, setRemoteToolboxConnection, type ToolboxConnectionCommand, type ToolboxConnectionResult } from './toolboxConnection';

export const TOOLBOX_WINDOW = 'px4-toolbox';
const EVENT = 'px4-toolbox-bridge';
type ContextSummary = { instance: number; disabled: boolean; bidirectional: boolean; link: { alive: boolean; hilEnabled: boolean | undefined; armed: boolean | undefined; target: { system: number; component: number }; transport: { sessionId: number | null }; expectedHost?: string; uid: string; version: string } | null };
export type SessionMirror = Pick<SessionState, 'toolboxTransportEnabled'|'snapshot'|'starting'|'stopping'|'error'|'statusError'|'runInstance'|'runOrigin'|'rcSource'|'rcSourceSwitching'|'rcSourceError'|'rcSourceStatusError'> & Partial<Pick<SessionState,'workspace'|'runDocument'|'runProgress'|'timingHistory'|'allocatorAb'>> & { context: ContextSummary | null };
export type ToolboxInstances = { instance: string; instanceIds: string[] };
type WindowView = ToolboxInstances & { visible: boolean; autoAttach: boolean; display: SessionState['display']; testingRequest: number };
type ToolboxCommand = { action: 'start'; dryRun: boolean; source?: string; origin?: 'ui' | 'mcp'; expected?: HilScope } |
  { action: 'stop' } | { action: 'select-rc-source'; source: RcSource } | ToolboxConnectionCommand;
type ToolboxResult = TestSnapshot | RcSourceStatus | ToolboxConnectionResult | undefined;
type Message = {kind:'log-command';id:string;deadline:number;request:LogRequest}|{kind:'log-result';id:string;result?:unknown;error?:string}|{ kind: 'ready'|'hidden'|'scene' } | { kind: 'view'; view: WindowView } | { kind: 'state'; state: SessionMirror } |
  { kind: 'voice-open' } |
  { kind: 'voice-parameter-command'; id: string; deadline: number; request: Px4VoiceParameterRequest } |
  { kind: 'voice-parameter-result'; id: string; result?: Px4VoiceParameterResult; error?: string } |
  { kind: 'nsh-command'; id: string; deadline: number; request: NshRequest } |
  { kind: 'nsh-result'; id: string; result?: NshResult; error?: string } |
  { kind: 'model-identification-command'; id: string; deadline: number; request: IdentificationEditRequest } |
  { kind: 'model-identification-result'; id: string; result?: IdentificationEditResponse; error?: string } |
  ({ kind: 'command'; id: string; deadline: number } & ToolboxCommand) |
  { kind: 'result'; id: string; state: SessionMirror; result?: ToolboxResult; error?: string };

export function sessionMirror(): SessionMirror {
  const s = useFlightTestStore.getState(), c = s.context;
  return { toolboxTransportEnabled:s.toolboxTransportEnabled, snapshot:s.snapshot, starting:s.starting, stopping:s.stopping, error:s.error, statusError:s.statusError,
    rcSource:s.rcSource,rcSourceSwitching:s.rcSourceSwitching,rcSourceError:s.rcSourceError,rcSourceStatusError:s.rcSourceStatusError,
    workspace:s.workspace, runDocument:s.runDocument, runInstance:s.runInstance, runOrigin:s.runOrigin, allocatorAb:s.allocatorAb,
    runProgress:s.runProgress, timingHistory:s.timingHistory,
    context:c ? { instance:c.instance, disabled:c.disabled, bidirectional:c.bidirectional,
      link:c.link ? { alive:c.link.alive, hilEnabled:c.link.hilEnabled, armed:c.link.armed, target:c.link.target, transport:{sessionId:c.link.transport.sessionId},
        expectedHost:c.link.expectedHost, uid:c.link.uid, version:c.link.version } : null } : null };
}
function applyMirror(s: SessionMirror) {
  // This context never sends packets. Commands always execute in the owner webview.
  useFlightTestStore.setState(state => ({ ...s, snapshot: latestTestSnapshot(state.snapshot, s.snapshot),
    context:s.context ? { ...s.context, link:s.context.link as Px4Connection | null, beforeRun:async()=>{} } : null }));
}
const send = (label: string, message: Message) => emitTo(label, EVENT, message);
export function sendToolboxView(instances: ToolboxInstances) {
  const s = useFlightTestStore.getState();
  return send(TOOLBOX_WINDOW, { kind:'view', view:{...instances, visible:s.toolboxVisible, autoAttach:s.toolboxAutoAttach, display:s.display, testingRequest:s.toolboxTestingRequest} });
}

export async function installToolboxHost(onReady: () => void, onScene: () => void, onVoice: () => void, instances: () => ToolboxInstances) {
  let disposed = false;
  const voicePending = new Map<string, { resolve:(value:Px4VoiceParameterResult)=>void; reject:(error:Error)=>void; timer:ReturnType<typeof setTimeout> }>();
  const voiceParameter = (request: Px4VoiceParameterRequest) => new Promise<Px4VoiceParameterResult>((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      voicePending.delete(id);
      reject(Error(request.kind === 'commit' ? '未收到 PX4 写入结果，请查询当前参数值' : 'PX4 工具箱未及时返回参数'));
    }, 15_000);
    voicePending.set(id, { resolve, reject, timer });
    void send(TOOLBOX_WINDOW, { kind: 'voice-parameter-command', id, deadline: Date.now() + 5000, request }).catch(error => {
      const pending = voicePending.get(id);
      if (!pending) return;
      voicePending.delete(id);
      clearTimeout(pending.timer);
      reject(error);
    });
  });
  const logPending=new Map<string,{resolve:(v:unknown)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
  const log=(request:LogRequest)=>new Promise<unknown>((resolve,reject)=>{const id=crypto.randomUUID();const timer=setTimeout(()=>{logPending.delete(id);reject(Error('日志请求未确认，请查询下载状态，不要自动重试'));},70000);logPending.set(id,{resolve,reject,timer});void send(TOOLBOX_WINDOW,{kind:'log-command',id,deadline:Date.now()+5000,request}).catch(error=>{const p=logPending.get(id);if(p){logPending.delete(id);clearTimeout(p.timer);reject(error);}});});
  const nshPending = new Map<string, { resolve:(value:NshResult)=>void; reject:(error:Error)=>void; timer:ReturnType<typeof setTimeout> }>();
  const nsh = (request:NshRequest) => new Promise<NshResult>((resolve,reject) => {
    const id=crypto.randomUUID();
    const timer=setTimeout(()=>{nshPending.delete(id);reject(Error('NSH 请求结果未确认，请先查询状态，不要自动重试'));},(request.timeoutMs??10000)+7000);
    nshPending.set(id,{resolve,reject,timer});
    void send(TOOLBOX_WINDOW,{kind:'nsh-command',id,deadline:Date.now()+5000,request}).catch(error=>{
      const pending=nshPending.get(id);if(pending){nshPending.delete(id);clearTimeout(pending.timer);reject(error);}
    });
  });
  const pending = new Map<string, { resolve:(value:ToolboxResult)=>void; reject:(error:Error)=>void; timer:ReturnType<typeof setTimeout> }>();
  const command = (request: ToolboxCommand) => new Promise<ToolboxResult>((resolve,reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => { pending.delete(id); reject(Error('工具箱未及时完成操作，请先查询当前状态')); }, 150000);
    pending.set(id,{resolve,reject,timer});
    // A queued command expires before it can execute in a suspended window.
    void send(TOOLBOX_WINDOW,{kind:'command',id,deadline:Date.now()+5000,...request}).catch(error=>{
      const item=pending.get(id);if(item){pending.delete(id);clearTimeout(timer);reject(error);}
    });
  });
  const unlisten = await listen<Message>(EVENT, ({payload:m}) => {
    if(disposed)return;
    if(m.kind==='ready'||m.kind==='state') {
      setRemoteNshHandler(nsh);setRemoteLogHandler(log);
      if (m.kind === 'state' && m.state.context) setRemoteToolboxConnection(async request => {
        const result = await command(request);
        if (!result || !('connected' in result) || !('instanceId' in result)) throw Error('工具箱未返回连接结果');
        return result as ToolboxConnectionResult;
      });
      setRemotePx4VoiceParameters(voiceParameter);
      setRemoteTestController({
        start: async (dryRun, source, origin, expected) => {
          const result = await command({ action: 'start', dryRun, source, origin, expected });
          if (!result || !('id' in result)) throw Error('工具箱未返回测试状态');
          return result;
        },
        stop: async () => { await command({ action: 'stop' }); },
        selectRcSource: async source => {
          const result = await command({ action: 'select-rc-source', source });
          if (!result || !('selected' in result)) throw Error('工具箱未返回遥控器来源状态');
          return result;
        },
      });
      if(m.kind==='ready'){onReady();void sendToolboxView(instances());}
    }
    if(m.kind==='state')applyMirror(m.state);
    if(m.kind==='hidden')hideTestToolbox();
    if(m.kind==='scene')onScene();
    if(m.kind==='voice-open')onVoice();
    if(m.kind==='voice-parameter-result'){
      const pending=voicePending.get(m.id);
      if(!pending)return;
      voicePending.delete(m.id);
      clearTimeout(pending.timer);
      if(m.result)pending.resolve(m.result);
      else pending.reject(Error(m.error || 'PX4 工具箱未返回参数结果'));
    }
    if (m.kind === 'model-identification-command') {
      void (async () => {
        try {
          if (Date.now() > m.deadline) throw Error('模型变更请求已过期，请重新预览。');
          const result = await editIdentificationModel(m.request);
          await send(TOOLBOX_WINDOW, { kind: 'model-identification-result', id: m.id, result });
        } catch (e) {
          const error = e instanceof Error ? e.message : String(e);
          await send(TOOLBOX_WINDOW, { kind: 'model-identification-result', id: m.id, error }).catch(() => {});
        }
      })();
    }
    if(m.kind==='log-result'){const p=logPending.get(m.id);if(!p)return;logPending.delete(m.id);clearTimeout(p.timer);if(m.error)p.reject(Error(m.error));else p.resolve(m.result);}
    if(m.kind==='nsh-result'){
      const item=nshPending.get(m.id);if(!item)return;
      nshPending.delete(m.id);clearTimeout(item.timer);
      if(m.error)item.reject(Error(m.error));else if(m.result)item.resolve(m.result);else item.reject(Error('NSH 未返回结果'));
    }
    if(m.kind==='result'){
      const item=pending.get(m.id);if(!item)return;
      pending.delete(m.id);clearTimeout(item.timer);applyMirror(m.state);
      if(m.error)item.reject(Error(m.error));else item.resolve(m.result);
    }
  });
  const sync=()=>{void sendToolboxView(instances()).catch(()=>{});};
  const stopSession=useFlightTestStore.subscribe((s,p)=>{if(s.toolboxAutoAttach!==p.toolboxAutoAttach||s.toolboxVisible!==p.toolboxVisible||s.toolboxTestingRequest!==p.toolboxTestingRequest||s.display!==p.display)sync();});
  return()=>{
    disposed=true;unlisten();stopSession();setRemoteToolboxConnection();setRemoteTestController(null);setRemoteNshHandler(null);setRemoteLogHandler(null);setRemotePx4VoiceParameters();
    for(const requests of [logPending,pending,nshPending,voicePending]){
      for(const item of requests.values()){clearTimeout(item.timer);item.reject(Error('工具箱会话已关闭'));}
      requests.clear();
    }
  };
}

export async function installToolboxOwner(onView:(view:WindowView)=>void) {
  let disposed=false;
  const seen=new Set<string>();
  const unlisten=await listen<Message>(EVENT,async({payload:m})=>{
    if(disposed)return;
    if(m.kind==='voice-parameter-command'){
      if(seen.has(m.id))return;seen.add(m.id);
      if(seen.size>256)seen.delete(seen.values().next().value!);
      let result:Px4VoiceParameterResult|undefined,error:string|undefined;
      try {
        if(!Number.isFinite(m.deadline)||Date.now()>=m.deadline)throw Error('PX4 参数请求已过期，请重新解析');
        result=await runOwnerPx4VoiceParameter(m.request);
      } catch(e){error=String(e);}
      await send('main',{kind:'voice-parameter-result',id:m.id,result,error}).catch(()=>{});
    }
    if(m.kind==='log-command'){if(seen.has(m.id))return;seen.add(m.id);if(seen.size>256)seen.delete(seen.values().next().value!);let result:unknown,error:string|undefined;try{if(Date.now()>m.deadline)throw Error('日志操作请求已过期，未执行');result=await runOwnerLog(m.request);}catch(e){error=String(e);}await send('main',{kind:'log-result',id:m.id,result,error}).catch(()=>{});}
    if(m.kind==='nsh-command'){
      if(seen.has(m.id))return;seen.add(m.id);
      if(seen.size>256)seen.delete(seen.values().next().value!);
      let result:NshResult|undefined,error:string|undefined;
      try{if(Date.now()>m.deadline)throw Error('NSH 操作请求已过期，未执行');result=await runOwnerNsh(m.request);}catch(e){error=String(e);}
      await send('main',{kind:'nsh-result',id:m.id,result,error}).catch(()=>{});
    }
    if(m.kind==='view'){
      useSignalMonitorStore.setState({instance:m.view.instance});
      useFlightTestStore.setState({display:m.view.display,toolboxTestingRequest:m.view.testingRequest});
      onView(m.view);
      void send('main',{kind:'state',state:sessionMirror()});
    }
    if(m.kind==='command'){
      if(seen.has(m.id))return;
      seen.add(m.id);if(seen.size>256)seen.delete(seen.values().next().value!);
      let result:ToolboxResult,error:string|undefined;
      try{
        if(!Number.isFinite(m.deadline)||Date.now()>=m.deadline)throw Error('操作请求已过期，未执行，请先查询当前状态');
        if(m.action==='start'){
          if(typeof m.dryRun!=='boolean')throw Error('测试请求无效');
          result=m.source===undefined?await startFlightTest(m.dryRun):await startSuppliedTest(m.source,m.dryRun,m.origin??'mcp',m.expected);
        }else if(m.action==='stop'){
          await stopFlightTest();const state=useFlightTestStore.getState();if(state.error)throw Error(state.error);
        }else if(m.action==='select-rc-source'){
          if(m.source!==0&&m.source!==1)throw Error('遥控器来源请求无效');
          result=await selectRcSource(m.source);
        }else if(m.action==='connect-px4'||m.action==='disconnect-px4'||m.action==='reboot-px4'){
          result=await runToolboxConnection(m);
        }else throw Error('工具箱操作请求无效');
      }catch(e){error=String(e);}
      await send('main',{kind:'result',id:m.id,state:sessionMirror(),result,error}).catch(()=>{});
    }
  });
  let scheduled=false,lastWorkspace:SessionState['workspace']|undefined,lastRunDocument:SessionState['runDocument']|undefined;
  let lastRunProgress:SessionState['runProgress']|undefined,lastTimingHistory:SessionState['timingHistory']|undefined;
  const publish=()=>{if(scheduled||disposed)return;scheduled=true;queueMicrotask(()=>{
    scheduled=false;if(disposed)return;
    const state=sessionMirror();
    // Complete MorphQuad XML can exceed 3 MiB. Send it on edits, never on every
    // 250 ms telemetry tick. The scene retains the last received workspace.
    if(state.workspace===lastWorkspace)delete state.workspace;else lastWorkspace=state.workspace;
    if(state.runDocument===lastRunDocument)delete state.runDocument;else lastRunDocument=state.runDocument;
    if(state.runProgress===lastRunProgress)delete state.runProgress;else lastRunProgress=state.runProgress;
    if(state.timingHistory===lastTimingHistory)delete state.timingHistory;else lastTimingHistory=state.timingHistory;
    void send('main',{kind:'state',state}).catch(()=>{});
  });};
  const unsubscribe=useFlightTestStore.subscribe(publish);
  await send('main',{kind:'ready'});
  publish();
  return()=>{disposed=true;unlisten();unsubscribe();};
}
export const notifyToolboxHidden=()=>send('main',{kind:'hidden'});
export const notifyToolboxScene=()=>send('main',{kind:'scene'});
export const notifyToolboxVoice=()=>send('main',{kind:'voice-open'});

export async function requestToolboxIdentificationEdit(request: IdentificationEditRequest): Promise<IdentificationEditResponse> {
  const id = crypto.randomUUID();
  let receive: (result: IdentificationEditResponse) => void;
  let fail: (error: unknown) => void;
  const outcome = new Promise<IdentificationEditResponse>((resolve, reject) => {
    receive = resolve;
    fail = reject;
  });
  const stop = await listen<Message>(EVENT, ({ payload }) => {
    if (payload.kind !== 'model-identification-result' || payload.id !== id) return;
    if (payload.result) receive(payload.result);
    else fail(Error(payload.error || '主窗口未返回模型变更结果。'));
  });
  const deadline = Date.now() + 15_000;
  const timer = setTimeout(() => fail(Error('主窗口未及时确认，请检查当前模型后重新预览。')), 15_000);
  try {
    void send('main', { kind: 'model-identification-command', id, deadline, request }).catch(fail!);
    return await outcome;
  } finally {
    clearTimeout(timer);
    stop();
  }
}
