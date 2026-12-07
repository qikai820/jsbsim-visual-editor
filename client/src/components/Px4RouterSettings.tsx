import { uiText } from '../i18n';
import { useEffect, useState } from 'react';
import { DEFAULT_ROUTER_CONFIG, validateRouterConfig, type RouterConfig, type RouterController } from '../px4/router';
const bytes=(n:number)=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KiB':(n/1048576).toFixed(2)+' MiB';
export default function Px4RouterSettings({router,disabled=false}:{router:RouterController;disabled?:boolean}) {
  const {snapshot,busy:routerBusy,error}=router;
  const busy=routerBusy||disabled;
  const [draft,setDraft]=useState<RouterConfig>(DEFAULT_ROUTER_CONFIG),[baseline,setBaseline]=useState<RouterConfig>(),[editing,setEditing]=useState(false),[message,setMessage]=useState('');
  const [baselineSimulator,setBaselineSimulator]=useState('');
  const fingerprint=JSON.stringify([snapshot?.simulator,snapshot?.config]);
  useEffect(()=>{if(snapshot&&!editing){setDraft(snapshot.config);setBaseline(snapshot.config);setBaselineSimulator(snapshot.simulator);}},[fingerprint,editing]);
  const update=(key:keyof RouterConfig,value:string|number)=>{setEditing(true);setMessage('');setDraft(c=>({...c,[key]:value}));};
  const invalid=validateRouterConfig(draft),dirty=!!baseline&&JSON.stringify(draft)!==JSON.stringify(baseline);
  const discard=()=>{if(snapshot){setDraft(snapshot.config);setBaseline(snapshot.config);}setEditing(false);setMessage('');router.clearError();};
  const apply=async()=>{if(!baseline||invalid)return;try{const next=await router.apply(draft,baseline,baselineSimulator);setDraft(next.config);setBaseline(next.config);setEditing(false);setMessage(next.state==='running'?uiText("配置已保存，服务已按新配置运行", "Configuration saved, service running with the new configuration"):uiText("配置已保存，下次启动服务时生效", "Configuration saved, effective next time service starts"));}catch{}};
  const control=async()=>{if(!snapshot)return;try{const next=await router.control(snapshot.state==='running'?'stop':'start');setMessage(next.state==='running'?uiText("转发服务已启动", "Forward service started"):uiText("转发服务已停止；仿真机重启后会自动启动", "Forward service stopped; the simulator is automatically activated once restarted"));}catch{}};
  return <div className="px4-router-settings">
    <div className="px4-router-heading"><div><h3>{uiText("仿真机 MAVLink 转发", "Simulator MAVLink forwarding")}</h3><p>{uiText("开机自动启动。QGC 与工具箱共享飞控通道；UDP HIL 自动跟随主实例的连接。", "Starts automatically. QGC shares the flight channel with the toolbox; UDP HIL automatically follows the main instance.")}</p></div>
      <div className="px4-router-actions"><span role="status">{snapshot?({running:'运行中',stopped:'已停止',starting:'正在启动',stopping:'正在停止'})[snapshot.state]:uiText("等待服务状态", "Waiting for service status")}</span>
        <button disabled={busy} onClick={()=>{router.clearError();void router.refresh();}}>{uiText("刷新状态", "Refresh Status")}</button>
        <button disabled={!snapshot||busy||dirty||!['running','stopped'].includes(snapshot.state)} onClick={()=>void control()}>{snapshot?.state==='running'?uiText("停止服务", "Stop Service"):uiText("启动服务", "Start service.")}</button></div></div>
    {snapshot&&<small className="px4-muted">{uiText("仿真机 ", "Simulator ")}{snapshot.simulator}{uiText(" · 配置保存在仿真机，关闭工具箱后继续运行", " Configure to remain in operation after off the toolbox while keeping the simulator.")}</small>}
    {snapshot&&<p className="px4-muted">{uiText("飞控来源：", "Flying control source: ")}{snapshot.source==='udp'?uiText("主实例 UDP HIL", "Main instance UDP HIL"):snapshot.source==='none'?uiText("HIL 失联，等待重新加载模型", "HIL is missing, waiting to reload the model"):snapshot.source==='usb'?'USB': uiText("当前固件仅支持 USB；UDP HIL 转发需更新仿真机固件", "The current solid only supports USB; UDP HIL forwarding requires an update of the emulsifier")}</p>}
    {error&&<div className="px4-notice error" role="alert">{error}</div>}
    <form onSubmit={e=>{e.preventDefault();void apply();}}>
      <fieldset disabled={!snapshot||busy}><legend>{uiText("USB 连接与转发目标", "USB Connect and Forward Targets")}</legend><div className="px4-router-fields">
        <label>{uiText("USB 设备", "USB Devices")}<input aria-label={uiText("转发 USB 设备", "Forward USB Device")} value={draft.device} onChange={e=>update('device',e.target.value)}/><small>{uiText("仿真机上的串口路径", "Serial path on the simulator")}</small></label>
        <label>{uiText("波特率", "Porter Rate ")}<select aria-label={uiText("转发波特率", "Forward Porter Rate")} value={draft.baud} onChange={e=>update('baud',Number(e.target.value))}>{[57600,115200,230400,460800,921600].map(n=><option key={n}>{n}</option>)}</select></label>
        <label>{uiText("目标电脑 IPv4", "Target computer IPv4")}<input aria-label={uiText("转发目标电脑 IP", "Forward target computer IP")} value={draft.host} onChange={e=>update('host',e.target.value)}/><small>{uiText("电脑与仿真机相连网口的地址", "The address of the computer connected to the simulator.")}</small></label>
      </div></fieldset>
      <fieldset disabled={!snapshot||busy}><legend>{uiText("双向转发通道", "Two-way Forward Channels")}</legend><div className="px4-router-fields">
        <label>{uiText("QGroundControl UDP 端口", "QGroupControl UDP port")}<input aria-label={uiText("QGC 转发端口", "QGC forward port")} type="number" min="1" max="65535" value={draft.qgc_port} onChange={e=>update('qgc_port',Number(e.target.value))}/></label>
        <label>{uiText("PX4 工具箱 UDP 端口", "PX4 Toolbox UDP Port")}<input aria-label={uiText("工具箱转发端口", "Toolbox forward port")} type="number" min="1" max="65535" value={draft.toolbox_port} onChange={e=>update('toolbox_port',Number(e.target.value))}/><small>{uiText("应用后工具箱自动切换到新端口", "Apply the post-toolbox automatically to the new port")}</small></label>
      </div></fieldset>
      {dirty&&invalid&&<div className="px4-notice error" role="alert">{invalid}</div>}
      <div className="px4-router-save"><small>{uiText("保存会回读校验配置；服务运行时会重新启动转发，短暂中断两路通信。", "The save will read-check the configuration back; the service will restart the forwarding and short interruption of two-way communication.")}</small><div>
        <button type="button" disabled={!editing||busy} onClick={discard}>{uiText("放弃修改", "Discard Changes")}</button><button className="px4-primary" type="submit" disabled={!snapshot||busy||!dirty||!!invalid}>{busy?uiText("正在应用…", "Applying..."):uiText("保存并应用", "Save and apply")}</button></div></div>
    </form>
    {message&&<div className="px4-notice" role="status">{message}</div>}
    <div className="px4-router-traffic"><h3>{uiText("板端收发统计", "Board receipt and dispatch statistics")}</h3><table><thead><tr><th>{uiText("通道", "Channels")}</th><th>{uiText("飞控 → 电脑", "Flying control, computer.")}</th><th>{uiText("电脑 → 飞控", "Computer, fly control.")}</th><th>{uiText("错误", "Error")}</th></tr></thead><tbody>{snapshot?.routes.map(r=><tr key={r.name}><td>{r.name==='qgc'?'QGroundControl':uiText("PX4 工具箱", "PX4 Toolbox")}</td><td>{bytes(r.rx_bytes)}</td><td>{bytes(r.tx_bytes)}</td><td>{r.errors}{r.last_error?' · errno '+r.last_error:''}</td></tr>)}</tbody></table></div>
  </div>;
}
