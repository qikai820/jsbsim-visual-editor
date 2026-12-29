import { phaseTwoTools, runMcpPhaseTwo } from './mcpPhaseTwo';
import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { openTestToolbox, selectRcSource, sessionIsActive, startMcpFlightTest, stopFlightTest, useFlightTestStore } from './session';
import { hasLogHandler, requestMcpLog, type LogRequest } from './mcpLogs';
import { hasNshHandler, requestMcpNsh, validateNshRequest } from './mcpNsh';
import type { WorkshopMcpHandler, WorkshopMcpRequest } from '../workshop/mcp';

type Request = { name: string; arguments: { source?: string; dryRun?: boolean; id?: number; command?: string; timeoutMs?: number; path?: string; focusObject?: string; action?: string; sessionId?: number } };
export type McpSceneResult = { name: string; objectCount: number; assetCount: number; focusedObject: string | null };
export type McpSceneLoad = {
  id: number;
  path: string;
  focusObject?: string;
  signal: AbortSignal;
  resolve: (result: McpSceneResult) => void;
  reject: (error: unknown) => void;
};
export type McpSceneLoader = (id: number, path: string, focusObject?: string) => Promise<McpSceneResult>;
export type McpHilControl = (action: 'start' | 'stop' | 'hold', sessionId: number) => Promise<unknown>;
let modelControlBusy=false;
export async function executeMcpRequest(request: Request) {
  if(modelControlBusy)throw Error('模型启停正在处理中；请先查询状态，不要重复控制请求');
  if(request.name==='upper_sim_start'||request.name==='upper_sim_stop') {
    const state=useFlightTestStore.getState();
    if(sessionIsActive(state)||state.rcSourceSwitching||state.context?.disabled)throw Error('飞控操作进行中，未启停模型');
    modelControlBusy=true;
    try {
      const args=request.arguments as Record<string,any>;
      if(request.name==='upper_sim_stop')await invoke('sim_instance_control',{instanceId:'01',action:'stop'});
      else if(args.latitudeDeg!==undefined) {
        const caps=await invoke<string>('nsh_execute',{command:'jsbsim --hil-capabilities'});
        if(!caps.split(/\s+/).includes('moving_platform_version=1'))throw Error('显式平台初始姿态需要移动平台固件 v1');
        await invoke('sim_instance_control',{instanceId:'01',action:'start',model:args.model,
          initial:{latitudeDeg:args.latitudeDeg,longitudeDeg:args.longitudeDeg,altitudeM:args.terrainAltitudeM,rollDeg:args.rollDeg??0,pitchDeg:args.pitchDeg??0,yawDeg:args.yawDeg??0}});
      } else await invoke('sim_start',{model:args.model,script:args.script});
      const deadline=performance.now()+20000;
      while(performance.now()<deadline) {
        const snapshot=await invoke<any>('sim_instance_snapshot',{instanceId:'01'});
        if(snapshot && snapshot.age_ms<3000 && (request.name==='upper_sim_stop'?snapshot.state==='stopped':snapshot.state==='running'&&snapshot.model===args.model))
          return {snapshot,simulation:await invoke('sim_status')};
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      throw Error('未确认模型状态；已发送一次控制，未自动重试。请查询状态');
    } finally {modelControlBusy=false;}
  }
  if(['upper_list_logs','upper_download_log','upper_cancel_log_download'].includes(request.name)){
    openTestToolbox();const deadline=performance.now()+5000;while(!hasLogHandler()){if(performance.now()>=deadline)throw Error('工具箱日志拥有者未就绪，未执行');await new Promise(r=>setTimeout(r,50));}
    const args=request.arguments as Record<string,any>;const logRequest:LogRequest=request.name==='upper_list_logs'?{action:'list'}:request.name==='upper_cancel_log_download'?{action:'cancel',jobId:args.jobId}:{action:'download',id:args.id,expectedSize:args.expectedSize,expectedTime:args.expectedTime};return requestMcpLog(logRequest);
  }
  if (request.name === 'upper_nsh_command') {
    if (typeof request.arguments.command !== 'string') throw Error('NSH command 必须是字符串');
    const valid=validateNshRequest({ command: request.arguments.command, timeoutMs: request.arguments.timeoutMs });
    const before=useFlightTestStore.getState();
    if(sessionIsActive(before)||before.rcSourceSwitching||before.context?.disabled)throw Error('其他飞控操作进行中，未发送 NSH 命令');
    // Opening a view and waiting for the existing owner is not a command retry.
    openTestToolbox();
    const deadline=performance.now()+5000;
    while(!hasNshHandler()||!useFlightTestStore.getState().context?.link?.alive){
      if(performance.now()>=deadline)throw Error('工具箱连接未就绪，未发送 NSH 命令');
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    return requestMcpNsh(valid);
  }
  if (request.name === 'upper_select_rc_source') {
    const { source } = request.arguments;
    if (source !== 'physical' && source !== 'toolbox') throw Error('遥控器来源须为 physical 或 toolbox');
    return selectRcSource(source === 'physical' ? 0 : 1);
  }
  if (request.name === 'upper_start_test') {
    if (typeof request.arguments.source !== 'string' || typeof request.arguments.dryRun !== 'boolean') throw Error('MCP 测试请求无效');
    return startMcpFlightTest(request.arguments.source, request.arguments.dryRun);
  }
  if (request.name === 'upper_stop_test') {
    const state = useFlightTestStore.getState();
    if (state.snapshot?.id !== request.arguments.id) throw Error('测试运行标识已变化');
    if (state.starting || state.stopping) throw Error('测试启动或退出处理中，请查询状态');
    if (!sessionIsActive(state)) return state.snapshot;
    await stopFlightTest();
    const result = useFlightTestStore.getState();
    if (result.error) throw Error(result.error);
    return result.snapshot;
  }
  throw Error('未知 MCP 控制请求');
}
// Mounted once with Toolbar; toolbox visibility and MCP process lifetime do
// not own the runner or the device connection.
export function useUpperMcp(loadScene?: McpSceneLoader, controlHil?: McpHilControl,
  phaseOne?: (name: string, args: Record<string, unknown>) => Promise<unknown>, openScene?: (instance: string) => void, workshop?: WorkshopMcpHandler) {
  const sceneOpener = useRef(openScene);
  sceneOpener.current = openScene;
  const phaseOneHandler = useRef(phaseOne);
  phaseOneHandler.current = phaseOne;
  const sceneLoader = useRef(loadScene);
  sceneLoader.current = loadScene;
  const hilControl = useRef(controlHil);
  hilControl.current = controlHil;
  const workshopHandler = useRef(workshop);
  workshopHandler.current = workshop;
  useEffect(() => {
    let disposed = false, unlisten: (() => void) | undefined;
    void listen<{ id: number }>('upper-mcp-request', async event => {
      if (disposed) return;
      let request: Request | WorkshopMcpRequest;
      try { request = await invoke<Request | WorkshopMcpRequest>('mcp_claim_request', { id: event.payload.id }); }
      catch { return; } // Expired requests must never execute later.
      let result: unknown = null, error: string | null = null;
      try {
        if (request.name.startsWith('upper_workshop_')) {
          if (!workshopHandler.current) throw Error('装配中心未就绪');
          result = await workshopHandler.current(event.payload.id, request as WorkshopMcpRequest);
        } else if (request.name === 'upper_load_scene') {
          const { path, focusObject } = (request as Request).arguments;
          if (typeof path !== 'string' || (focusObject !== undefined && typeof focusObject !== 'string')) {
            throw Error('MCP 场景加载参数无效');
          }
          if (!sceneLoader.current) throw Error('主窗口的视景加载功能未就绪');
          result = await sceneLoader.current(event.payload.id, path, focusObject);
        } else if (request.name === 'upper_f210_hil_control') {
          const { action, sessionId } = request.arguments;
          if (!hilControl.current || (action !== 'start' && action !== 'stop' && action !== 'hold') ||
              typeof sessionId !== 'number' || !Number.isSafeInteger(sessionId) || sessionId < 1) {
            throw Error('F210 HIL 控制请求无效');
          }
          result = await hilControl.current(action, sessionId);
        } else if (phaseTwoTools.has(request.name)) {
          result = await runMcpPhaseTwo(request.name, request.arguments, sceneOpener.current);
        } else if (phaseOneHandler.current && phaseOneTools.has(request.name)) {
          result = await phaseOneHandler.current(request.name, request.arguments);
        } else {
          result = await executeMcpRequest(request as Request);
        }
      }
      catch (e) { error = String(e); }
      await invoke('mcp_complete_request', { id: event.payload.id, result, error }).catch(() => {});
    }).then(stop => { if (disposed) stop(); else unlisten = stop; }).catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, []);
}

const phaseOneTools = new Set([
  'upper_app_status', 'upper_list_instances', 'upper_select_instance', 'upper_get_instance_config',
  'upper_set_instance_config', 'upper_bind_controller', 'upper_connect_px4', 'upper_disconnect_px4',
  'upper_instance_start', 'upper_instance_stop', 'upper_instance_restart', 'upper_instance_status',
  'upper_wait_ready', 'upper_diagnose',
]);
