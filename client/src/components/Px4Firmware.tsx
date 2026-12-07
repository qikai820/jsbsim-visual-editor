import { getLanguage, uiText } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { usbFileList, usbFileStorage, type UsbFileEntry } from '../utils/tauriApi';
import { isMicoAirApplication, isMicoAirBootloader, MICOAIR_H743_V2_BOARD, type FirmwareUsbTarget as UsbTarget } from '../px4/firmwareBootloader';
import './Px4Firmware.css';

type Metadata = { name:string; source:string; boardId:number; boardRevision:number; imageSize:number; description:string; gitIdentity:string; hardware?:string; compiledAt?:string|null; packageBuiltAt?:number|null };
type Firmware = Metadata & { id:number; simulator?:string|null; libraryId?:string|null };
type Entry = Metadata & { id:string; packageSize:number; savedAt:number; lastUsedAt:number|null };
type Library = { simulator:string; root:string; entries:Entry[]; warnings:string[] };
type Snapshot = { id:number; running:boolean; stage:string; completed:number; total:number; message:string; canCancel:boolean; target:UsbTarget|null; firmware:Firmware|null; board:{boardId:number; boardRevision:number; protocol:number; flashSize:number}|null; archive?:Entry|null };
const size = (n:number) => n >= 1048576 ? (n/1048576).toFixed(2)+' MiB' : (n/1024).toFixed(1)+' KiB';
const date = (n:number|null|undefined) => n ? new Date(n).toLocaleString(uiText('zh-CN', 'en-US'),{hour12:false}) : uiText("尚未使用", "Never Used");
const packageTime = (seconds?:number|null) => {
  if (!seconds || seconds < 0) return null;
  const value = new Date(seconds * 1000);
  if (Number.isNaN(value.getTime())) return null;
  const pad = (n:number) => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
};
function FirmwareTime({value}:{value?:string|null}) {
  if (!value) return <span className="px4-muted">{uiText("未提供", "Not provided")}</span>;
  const [day, clock] = value.split(' ');
  return <time dateTime={`${day}T${clock}`}>{day}<span>{clock}</span></time>;
}
const hardware = (f:Metadata) => f.hardware || `Board ID ${f.boardId}`;
const stages:Record<string,string> = {get archive() { return uiText("保存到固件库", "Archive Firmware"); },get waiting() { return uiText("等待 Bootloader", "Waiting for Bootloader"); },get upload() { return uiText("上传固件", "Upload Firmware"); },get erase() { return uiText("擦除 Flash", "Erase Flash"); },get program() { return uiText("写入固件", "Write Firmware"); },get verify() { return uiText("校验固件", "Verify Firmware"); },get reboot() { return uiText("重启飞控", "Restart Flight Controller"); },get complete() { return uiText("升级完成", "Update Complete"); },get error() { return uiText("升级失败", "Update Failed"); },get cancelled() { return uiText("已取消", "Canceled"); }};

export default function Px4Firmware({disabled=false,beforeOperation,onBusyChange,onSoftwareReboot}:{disabled?:boolean;beforeOperation:()=>Promise<void>;onBusyChange:(busy:boolean)=>void;onSoftwareReboot?:(target:UsbTarget)=>Promise<UsbTarget>}) {
  const [firmware,setFirmware]=useState<Firmware>(),[ports,setPorts]=useState<UsbTarget[]>([]),[port,setPort]=useState('');
  const [snapshot,setSnapshot]=useState<Snapshot>(),[busy,setBusy]=useState(''),[error,setError]=useState(''),[statusError,setStatusError]=useState('');
  const [library,setLibrary]=useState<Library>(),[libraryError,setLibraryError]=useState(''),[loadingLibrary,setLoadingLibrary]=useState(false),[selected,setSelected]=useState(''),[preparing,setPreparing]=useState(false);
  const [remote,setRemote]=useState(false),[directory,setDirectory]=useState('data'),[entries,setEntries]=useState<UsbFileEntry[]>([]),[listing,setListing]=useState(false),[listError,setListError]=useState('');
  const [volumes,setVolumes]=useState([{mountPath:'/data',volume:'data'},{mountPath:'/mnt/sdcard',volume:'sd'}]);
  const [listRevision,setListRevision]=useState(0),[acknowledged,setAcknowledged]=useState(false);
  const mounted=useRef(true),active=useRef(false),current=useRef<Snapshot>(),archiveJob=useRef(0),librarySequence=useRef(0),callbacks=useRef({beforeOperation,onBusyChange});
  callbacks.current={beforeOperation,onBusyChange};
  const running=!!snapshot?.running,locked=disabled||!!busy||running;
  const displayed=snapshot?.firmware?.id===firmware?.id?snapshot:undefined;
  const selectedEntry=library?.entries.find(e=>e.id===selected);
  const detail:Metadata|undefined=firmware||selectedEntry;
  const selectedTarget=ports.find(p=>p.path===port);
  const cuavTarget=selectedTarget?.vid===0x3163&&selectedTarget.pid===0x004c;
  const targetBoard=cuavTarget?7000:selectedTarget&&(isMicoAirApplication(selectedTarget)||isMicoAirBootloader(selectedTarget))?MICOAIR_H743_V2_BOARD:undefined;
  const mismatch=targetBoard!==undefined&&!!detail&&detail.boardId!==targetBoard;
  const softwareAvailable=!!onSoftwareReboot&&firmware?.boardId===MICOAIR_H743_V2_BOARD&&!!selectedTarget&&isMicoAirApplication(selectedTarget);
  const archived=firmware?.libraryId?library?.entries.find(e=>e.id===firmware.libraryId):selectedEntry;
  const loadLibrary=async()=>{
    const sequence=++librarySequence.current;setLoadingLibrary(true);setLibraryError('');
    try{
      const value=await invoke<Library>('px4_firmware_library');
      if(!mounted.current||sequence!==librarySequence.current)return;
      setLibrary(value);setSelected(id=>value.entries.some(e=>e.id===id)?id:value.entries[0]?.id||'');
      setFirmware(f=>f?.simulator&&f.simulator!==value.simulator?undefined:f);
    }catch(e){if(mounted.current&&sequence===librarySequence.current){setLibrary(undefined);setSelected('');setLibraryError(String(e));}}
    finally{if(mounted.current&&sequence===librarySequence.current)setLoadingLibrary(false);}
  };
  const receive=(s:Snapshot)=>{
    if(!mounted.current)return;const previous=current.current;
    if(previous&&(s.id<previous.id||(s.id===previous.id&&!previous.running&&s.running)))return;
    current.current=s;setSnapshot(s);setStatusError('');
    if(s.running&&s.firmware){setFirmware(s.firmware);setPreparing(true);}
    if(s.archive&&s.target&&archiveJob.current!==s.id){
      archiveJob.current=s.id;const archive=s.archive,host=s.target.simulator;
      setLibrary(value=>value?.simulator===host?{...value,entries:[archive,...value.entries.filter(e=>e.id!==archive.id)]}:value);
      setSelected(archive.id);
    }
    callbacks.current.onBusyChange(s.running||active.current);
  };
  const refreshPorts=async()=>{const value=await invoke<UsbTarget[]>('px4_firmware_ports');if(mounted.current){setPorts(value);setPort(id=>value.some(p=>p.path===id)?id:'');}};
  useEffect(()=>{
    mounted.current=true;let polling=false;
    const poll=async()=>{if(polling)return;polling=true;try{receive(await invoke<Snapshot>('px4_firmware_status'));}catch(e){if(mounted.current)setStatusError(String(e));}finally{polling=false;}};
    void poll();void refreshPorts().catch(e=>{if(mounted.current)setError(String(e));});void loadLibrary();
    const timer=setInterval(()=>void poll(),350);
    return()=>{mounted.current=false;librarySequence.current++;clearInterval(timer);};
  },[]);
  useEffect(()=>{setAcknowledged(false);},[firmware?.id,port]);
  useEffect(()=>{
    if(!remote)return;let disposed=false;
    void usbFileStorage().then(value=>{if(disposed)return;const available=value.filter(v=>v.totalBytes!==null);if(available.length){setVolumes(available);setDirectory(path=>available.some(v=>path===v.volume||path.startsWith(v.volume+'/'))?path:available[0].volume);}}).catch(()=>{});
    return()=>{disposed=true;};
  },[remote]);
  useEffect(()=>{
    if(!remote)return;let disposed=false;setListing(true);setListError('');setEntries([]);
    void usbFileList(directory).then(value=>{if(!disposed)setEntries(value.filter(e=>e.directory||e.name.toLowerCase().endsWith('.px4')));}).catch(e=>{if(!disposed)setListError(String(e));}).finally(()=>{if(!disposed)setListing(false);});
    return()=>{disposed=true;};
  },[remote,directory,listRevision]);
  const act=async(kind:string,operation:()=>Promise<void>)=>{
    if(active.current||disabled||current.current?.running)return;active.current=true;setBusy(kind);setError('');callbacks.current.onBusyChange(true);
    try{await callbacks.current.beforeOperation();await operation();}catch(e){if(mounted.current)setError(String(e));}
    finally{active.current=false;if(mounted.current){setBusy('');callbacks.current.onBusyChange(!!current.current?.running);}}
  };
  const accept=(value:Firmware)=>{if(!mounted.current)return;setAcknowledged(false);setFirmware(value);setSelected(value.libraryId||'');setPreparing(true);setSnapshot(undefined);setRemote(false);};
  const pickLocal=()=>act('pick',async()=>{const value=await invoke<Firmware|null>('px4_firmware_pick', { language: getLanguage() });if(value)accept(value);});
  const pickRemote=(name:string)=>act('remote',async()=>accept(await invoke<Firmware>('px4_firmware_remote',{path:directory+'/'+name})));
  const chooseLibrary=()=>act('select',async()=>{
    if(!selectedEntry||!library)throw Error(uiText("请先选择当前仿真机固件库中的固件", "Please select the solids in the current simulator library first"));
    accept(await invoke<Firmware>('px4_firmware_select',{simulator:library.simulator,firmwareId:selectedEntry.id}));
  });
  const selectRow=(e:Entry)=>{if(locked)return;setSelected(e.id);setFirmware(undefined);setPreparing(false);setAcknowledged(false);setError('');};
  const start=(software=false)=>act(software?'software':'start',async()=>{
    if(!selectedTarget||!firmware||!acknowledged)throw Error(uiText("请选择固件、仿真机 USB 目标并确认升级准备", "Select the solidware, simulation USB target and confirm your upgrade readiness"));
    if(mismatch)throw Error(uiText("所选固件不支持当前飞控硬件", "The selected solid does not support the current flight control hardware"));
    if(firmware.simulator&&firmware.simulator!==selectedTarget.simulator)throw Error(uiText("固件所属仿真机与升级目标不一致，请刷新固件库", "The simulator to which the solidware belongs does not match the upgrade target. Please refresh the secure repository"));
    if(software&&!softwareAvailable)throw Error(uiText("当前飞控的双向连接或固件选择不支持软件进入 Bootloader", "Current flight-controlled two-way connection or solidware selection does not support software entry into Bootloader"));
    const target=software?await onSoftwareReboot!(selectedTarget):selectedTarget;
    if(mounted.current)receive(await invoke<Snapshot>('px4_firmware_start',{selectionId:firmware.id,target}));
  });
  const cancel=async()=>{if(!snapshot?.canCancel)return;try{receive(await invoke<Snapshot>('px4_firmware_cancel',{id:snapshot.id}));}catch(e){setError(String(e));}};
  const selectedVolume=volumes.find(v=>directory===v.volume||directory.startsWith(v.volume+'/'));
  const selectedRoot=selectedVolume?.volume||'data';
  const displayDirectory=(selectedVolume?.mountPath||'/data')+directory.slice(selectedRoot.length);
  return <div className="px4-firmware">
    <header><div><h2>{uiText("PX4 固件升级", "PX4 Solidware Upgrade")}</h2><p>{uiText("飞控 USB 插在仿真机上，从固件库选择后直接升级。", "The flight control USB is inserted on a simulator, which upgrades directly after selection from the solid repository.")}</p></div><span className={'firmware-badge '+(displayed?.stage||'')}>{displayed?.stage?stages[displayed.stage]||displayed.stage:uiText("准备升级", "Prepare for upgrade.")}</span></header>
    {error&&<div className="px4-notice error" role="alert">{error}</div>}
    {statusError&&<div className="px4-notice error" role="alert">{uiText("升级状态读取失败：", "Could not read update status: ")}{statusError}</div>}
    <div className="firmware-retain"><strong>{uiText("每次升级前，自动保存固件到仿真机", "Automatically save the solidware to the simulator before each upgrade")}</strong><span>{uiText("保留原始 .px4 文件与编译信息。保存并回读校验成功后才开始刷写；相同固件复用文件，每次升级单独保存使用记录。", "Saves the original.px4 file and compiles information. Saves and reads back to check successful before you start brushing; same solid copy files are used and records are kept separately for each upgrade.")}</span></div>
    <div className="firmware-library-heading"><div><h3>{uiText("仿真机固件库", "Simulator Solid Library")}</h3>{library&&<span>{library.entries.length}{uiText(" 份固件", " A solid piece")}</span>}</div><div className="firmware-actions">
      <button disabled={locked||loadingLibrary} onClick={()=>void loadLibrary()}>{loadingLibrary?uiText("读取固件库…", "Read Solid Library..."):uiText("刷新固件库", "Refresh Solid Library")}</button>
      <button disabled={locked} onClick={()=>void pickLocal()}>{uiText("从本地导入", "Import locally")}</button>
      <button disabled={locked} aria-expanded={remote} onClick={()=>setRemote(v=>!v)}>{uiText("从仿真机选择", "Select From Simulator")}</button>
    </div></div>
    {libraryError&&<div className="px4-notice error" role="alert">{uiText("固件库读取失败：", "Solid library reading failed: ")}{libraryError}</div>}
    {library?.warnings.map((warning,i)=><div key={i} className="px4-notice error" role="alert">{warning}</div>)}
    {remote&&<section className="firmware-browser" aria-label={uiText("仿真机固件文件", "Simulator solidware file")}>
      <div className="firmware-actions">{volumes.map(v=><button key={v.volume} disabled={locked} aria-pressed={selectedRoot===v.volume} onClick={()=>setDirectory(v.volume)}>{v.volume==='sd'?uiText("SD 卡", "SD card"):v.mountPath==='/mnt/home'?'SSD':uiText("数据盘", "Data Disk")}</button>)}<button disabled={locked||directory===selectedRoot} onClick={()=>setDirectory(directory.slice(0,directory.lastIndexOf('/'))||selectedRoot)}>{uiText("上一级", "Upper")}</button></div>
      <code>{displayDirectory}</code><button disabled={locked||listing} onClick={()=>setListRevision(v=>v+1)}>{uiText("刷新目录", "Refresh Directory")}</button>{listError&&<div role="alert" className="px4-notice error">{listError}</div>}
      <div className="firmware-file-list">{listing?<p>{uiText("读取目录中…", "Reading directory...")}</p>:entries.map(entry=><button key={entry.name} disabled={locked} onClick={()=>entry.directory?setDirectory(directory+'/'+entry.name):void pickRemote(entry.name)}><span>{entry.directory?'📁':'📄'} {entry.name}</span><small>{entry.directory?uiText("打开", "Open"):size(entry.size)}</small></button>)}{!listing&&!listError&&!entries.length&&<p className="px4-muted">{uiText("此目录没有 .px4 固件包或子目录。", "This directory does not have.px4 solid package or subdirectories.")}</p>}</div>
    </section>}
    {busy==='remote'&&<p role="status">{uiText("正在从仿真机读取并校验固件…", "Reading and verifying solidware from a simulation...")}</p>}
    {busy==='select'&&<p role="status">{uiText("正在读取固件库原文件并验证完整性…", "Reading solid library original files and verifying completeness...")}</p>}
    <div className="firmware-grid firmware-library-grid"><section className="firmware-library-list" aria-label={uiText("已保存的 PX4 固件", "Saved PX4 Solid")}>
      <table className="firmware-table"><thead><tr><th>{uiText("固件", "Firmware")}</th><th>{uiText("固件包生成时间", "Solid package generation time")}</th><th>{uiText("版本模块编译时间", "Version module compilation time")}</th><th>{uiText("支持的飞控硬件", "Supported flight control hardware")}</th></tr></thead><tbody>
        {library?.entries.map(e=><tr key={e.id} className={selected===e.id?'selected':''}>
          <td><button className="firmware-name" disabled={locked} aria-pressed={selected===e.id} onClick={()=>selectRow(e)}>{e.name}</button><span className="firmware-version">{e.gitIdentity||uiText("版本未提供", "Version not available")}</span></td>
          <td data-label="固件包生成时间"><FirmwareTime value={packageTime(e.packageBuiltAt)}/></td>
          <td data-label="版本模块编译时间"><FirmwareTime value={e.compiledAt}/></td>
          <td data-label="支持硬件"><span>{hardware(e)}</span><small>Board ID {e.boardId}</small></td>
        </tr>)}
      </tbody></table>
      {!loadingLibrary&&library&&!library.entries.length&&<p className="firmware-library-empty">{uiText("尚无已保存的固件。首次升级前会自动保存，后续可在这里直接选择。", "There is no saved solid. The first upgrade will be automatically saved, and the next option can be chosen here.")}</p>}
      {loadingLibrary&&!library&&<p role="status">{uiText("正在读取仿真机固件库…", "Reading simulation solidware library...")}</p>}
      <div className="firmware-library-foot">{library?`${library.simulator} · ${library.root}`:uiText("连接仿真机后显示固件库", "Show the solidware library after connecting the simulator")}</div>
    </section><aside className="firmware-card firmware-detail" aria-label={uiText("固件详情", "Solidware Details")}>
      <div className="firmware-detail-heading"><h3>{uiText("固件详情", "Solidware Details")}</h3>{detail&&<span className={'firmware-saved '+(archived?'saved':'')}>{archived?uiText("已保存在仿真机", "Saved in Simulator"):uiText("升级前自动保存", "Autosave Before Upgrade")}</span>}</div>
      {detail?<><strong className="firmware-detail-name">{detail.name}</strong><dl>
        <dt>{uiText("固件包生成时间", "Solid package generation time")}</dt><dd>{packageTime(detail.packageBuiltAt)||uiText("未提供", "Not provided")}</dd>
        <dt>{uiText("版本模块编译时间", "Version module compilation time")}</dt><dd>{detail.compiledAt||uiText("未提供", "Not provided")}</dd>
        <dt>{uiText("支持硬件", "Support hardware")}</dt><dd>{hardware(detail)}<small>Board ID {detail.boardId} · Revision {detail.boardRevision}</small></dd>
        <dt>{uiText("固件版本", "Solidware Version")}</dt><dd><code>{detail.gitIdentity||uiText("未提供", "Not provided")}</code></dd><dt>{uiText("镜像大小", "Mirror Size")}</dt><dd>{size(detail.imageSize)}</dd>
        {archived&&<><dt>{uiText("保存时间", "Save Time")}</dt><dd>{date(archived.savedAt)}</dd><dt>{uiText("最近使用", "Recent Use")}</dt><dd>{date(archived.lastUsedAt)}</dd></>}
        <dt>{uiText("来源", "Source")}</dt><dd>{detail.source}</dd>
      </dl>
      {detail.description&&<p className="px4-muted">{detail.description}</p>}
      {!preparing&&<div className="firmware-actions"><button className="px4-primary" disabled={locked||!selectedEntry||!!libraryError} onClick={()=>void chooseLibrary()}>{uiText("使用此固件升级", "Use this solidware to upgrade")}</button></div>}
      {archived&&<details className="firmware-extra"><summary>{uiText("文件信息", "File Information")}</summary><p>{uiText("原文件：", "Original document: ")}{size(archived.packageSize)}</p><code>SHA-256：{archived.id}</code>{library&&<code>{library.root}/{archived.id}/firmware.px4</code>}</details>}
      </>:<p className="px4-muted">{uiText("选择历史固件查看详情，或从本地、仿真机选择新的 .px4 固件。", "Select the historical solid to see details, or select the new.px4 solid from the local, simulator.")}</p>}
      {preparing&&firmware&&<section className="firmware-preparation" aria-label={uiText("升级准备", "Upgrade readiness")}>
        <h3>{uiText("升级准备", "Upgrade readiness")}</h3><p className="px4-muted">{uiText("请先停止仿真模型并上锁飞控，升级期间自动暂停 USB 的 HIL / MAVLink 读写。", "Please stop simulating the model and lock up the flight control and automatically suspend USB 's HIL/ MAVLink reading and writing while you upgrade.")}</p>
        <label className="firmware-port">{uiText("仿真机 USB 目标", "Simulator USB target ")}<select aria-label={uiText("升级目标仿真机 USB", "Upgrade Target Simulator USB")} disabled={locked} value={port} onChange={e=>setPort(e.target.value)}><option value="">{uiText("请选择目标飞控", "Please select the target flight control.")}</option>{ports.map(p=><option key={p.path} value={p.path}>{p.label}</option>)}</select></label>
        <button disabled={locked} onClick={()=>void refreshPorts().catch(e=>setError(String(e)))}>{uiText("刷新仿真机 USB", "Refresh Simulator USB")}</button>
        {!ports.length&&<p className="px4-muted">{uiText("尚未发现仿真机上的 USB 飞控，请检查连接并刷新。", "No USB controls have been found on the Simulator, please check the connection and refresh it.")}</p>}
        {mismatch&&<p className="px4-notice error" role="alert">{uiText("所选固件不支持当前飞控硬件，无法开始升级。", "The selected solid does not support the current flight control hardware and cannot start upgrading.")}</p>}
        <p>{cuavTarget?uiText("支持 USB 重启的仿真机会在保存固件后自动让 CUAV 7 Nano 进入 Bootloader，请保持连接。", "A simulation opportunity to support USB restarts automatically allows CUAV 7 Nano to enter Bootloader after saving the solidware. Please keep the connection."):selectedTarget&&isMicoAirBootloader(selectedTarget)?uiText("已选择 Bootloader USB，保持连接即可升级。", "Bootloader USB has been selected, which can be upgraded by keeping the connection."):uiText("手动升级会先保存固件，再提示重新插拔所选飞控 USB。MicoAir H743-v2 双向连接时可选择软件重启并升级。", "Manual upgrades save the solidware and then hint to replug in the selected flight control USB. MicoAir H743-v2 can select software to restart and upgrade when connected in two directions.")}</p>
        <label className="firmware-confirm"><input type="checkbox" checked={acknowledged} disabled={locked} onChange={e=>setAcknowledged(e.target.checked)}/>{uiText("已拆桨、断开动力电源并备份参数，确认升级所选飞控。", "Paddles have been removed, power power has been disconnected and parameters have been backed up to confirm the upgrade of the selected flight control.")}</label>
        <div className="firmware-actions">{softwareAvailable&&<button className="px4-primary" disabled={locked||!snapshot||!!statusError||!acknowledged||mismatch} onClick={()=>void start(true)}>{uiText("软件重启并升级", "Resume and upgrade software")}</button>}<button className={softwareAvailable?'':'px4-primary'} disabled={locked||!snapshot||!!statusError||!firmware||!port||!acknowledged||mismatch} onClick={()=>void start()}>{running?uiText("升级进行中…", "Upgrading ongoing..."):uiText("开始升级", "Start Upgrade")}</button>{snapshot?.canCancel&&<button onClick={()=>void cancel()}>{uiText("取消等待", "Cancel Waiting")}</button>}</div>
        {busy==='software'&&<p role="status">{uiText("正在通过 NSH 进入 Bootloader，请保持 USB 连接。", "Enter Bootloader via NSH, please keep USB connection.")}</p>}
        <p className="px4-muted">{uiText("固件库保存失败时不会擦除飞控。擦除后请保持供电和仿真机 USB 连接。", "Solid repository does not erase flight controls when it is saved. Please maintain power supply and USB connection after the removal has failed.")}</p>
      </section>}
    </aside></div>
    {snapshot?.stage&&snapshot.firmware?.id===firmware?.id&&<section className={'firmware-progress firmware-card '+snapshot.stage} aria-live="polite"><div><h3>{stages[snapshot.stage]}</h3>{snapshot.total>0&&<span>{Math.floor(snapshot.completed/snapshot.total*100)}%</span>}</div>{snapshot.running&&(snapshot.total>0?<progress max={snapshot.total} value={snapshot.completed}/>:<progress/>)}<p role={snapshot.stage==='error'?'alert':'status'}>{snapshot.stage==='waiting'&&snapshot.target&&isMicoAirBootloader(snapshot.target)?uiText("固件已保存，正在与所选 Bootloader 握手，请保持 USB 连接。", "The solidware has been saved and is shaking hands with the selected Bootloader, please keep USB connected."):snapshot.message}</p>{snapshot.board&&<small>{uiText("飞控 Board ID ", "Board ID ")}{snapshot.board.boardId} · Revision {snapshot.board.boardRevision} · Bootloader v{snapshot.board.protocol} · Flash {size(snapshot.board.flashSize)}</small>}{snapshot.archive&&<small>{uiText("✓ 原始固件及本次使用记录已保存到仿真机固件库", "Original firmware and this usage record were saved to the simulator firmware library.")}</small>}{snapshot.target&&<small>{uiText("仿真机 USB：", "Simulator USB: ")}{snapshot.target.label}</small>}</section>}
  </div>;
}
