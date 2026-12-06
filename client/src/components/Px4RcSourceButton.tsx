import { uiText } from '../i18n';
import {useEffect} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {rcSourceOptions,selectRcSource,sessionIsActive,useFlightTestStore,type RcSourceStatus} from '../flight-test/session';

export default function Px4RcSourceButton(){
  const state=useFlightTestStore(),context=state.context,link=context?.link;
  const alive=link?.alive,hil=link?.hilEnabled,sessionId=link?.transport.sessionId;
  const generation=link?.bootGeneration,heartbeatGeneration=link?.heartbeatGeneration;
  const source=state.rcSource,switching=state.rcSourceSwitching||source?.switching;
  const needsStart=source?.selected===1&&!source.ready&&!source.idleSending&&!sessionIsActive(state);
  useEffect(()=>{
    let disposed=false,polling=false;
    useFlightTestStore.setState({rcSource:null,rcSourceError:'',rcSourceStatusError:''});
    if(!context||!alive||!hil||!context.bidirectional)return;
    const poll=async()=>{
      if(polling||useFlightTestStore.getState().rcSourceSwitching)return;
      polling=true;
      const previous=useFlightTestStore.getState().rcSource;
      try{
        await link.ready;
        const before=useFlightTestStore.getState();
        if(disposed||before.rcSourceSwitching||before.context?.link!==link||!link.alive)return;
        const result=await invoke<RcSourceStatus>('flight_test_rc_source_status',{options:rcSourceOptions(context)});
        const current=useFlightTestStore.getState();
        if(!disposed&&!current.rcSourceSwitching&&current.rcSource===previous&&current.context?.link===link)useFlightTestStore.setState({rcSource:result,rcSourceStatusError:''});
      }catch(e){if(!disposed&&!useFlightTestStore.getState().rcSourceSwitching)useFlightTestStore.setState({rcSource:null,rcSourceStatusError:String(e)});}
      finally{polling=false;}
    };
    void poll();const timer=setInterval(()=>void poll(),500);
    return()=>{disposed=true;clearInterval(timer);};
  },[link,alive,hil,sessionId,generation,heartbeatGeneration,context?.instance,context?.bidirectional]);
  const name=source?.selected===0?uiText("实体遥控器", "Physical Transmitter"):source?.selected===1?uiText("工具箱模拟", "Toolbox Input"):source?.supported?uiText("自动／混合输入", "Automatic / Mixed Input"):uiText("遥控器来源", "RC Input Source");
  const feedback=switching?uiText("正在切换…", "Switching…"):!alive?uiText("未连接", "Disconnected"):!hil?uiText("非 HIL", "HIL Inactive"):!source?uiText("读取中", "Reading…"):!source.supported?uiText("读取中", "Reading…"):needsStart?uiText("待启用", "Enable Pending"):source.ready?uiText("已确认", "Confirmed"):(source.feedbackAgeMs??0)>=1200?uiText("反馈过期", "Feedback Stale"):uiText("未就绪", "Not Ready");
  const locked=sessionIsActive(state)||context?.disabled||link?.armed!==false;
  const reason=state.rcSourceError||state.rcSourceStatusError||(!alive?uiText("请先连接飞控", "Connect a flight controller first."):!hil?uiText("仅在 HIL 仿真中切换", "Input selection is available during HIL simulation."):switching?uiText("等待飞控参数及实际来源确认", "Waiting for PX4 to confirm the parameter and input source."):locked?(link?.armed?uiText("飞控已解锁，请上锁后切换", "Disarm PX4 before changing the input source."):uiText("测试或其他飞控操作进行中", "A flight test or another PX4 operation is in progress.")):!source?.supported?(source?.reason||uiText("正在读取输入来源", "Reading the input source.")):source.selected!==1?uiText("COM_RC_IN_MODE → 1：选择工具箱 MANUAL_CONTROL 主杆", "COM_RC_IN_MODE → 1: Select toolbox MANUAL_CONTROL input."):needsStart?uiText("点击启用工具箱模拟输入（零油门待机）", "Enable toolbox input with zero throttle."):uiText("COM_RC_IN_MODE → 0：选择实体主输入", "COM_RC_IN_MODE → 0: Select physical transmitter input."));
  return <button type="button" className="ft-rc-source" data-state={switching?'switching':source?.ready?'ready':'waiting'}
    aria-label={`${name} · ${feedback}`} title={reason} aria-busy={!!switching}
    disabled={!!switching||!!locked||!alive||!hil||!context?.bidirectional||!source?.supported}
    onClick={()=>void selectRcSource().catch(()=>{})}><span aria-hidden="true">⊕</span><span>{name}</span><small>{feedback}</small><span aria-hidden="true">{switching?'…':locked?'▣':needsStart?'▶':'⇄'}</span></button>;
}
