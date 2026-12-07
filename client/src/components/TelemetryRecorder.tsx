import { uiText } from '../i18n';
import { useEffect, useState } from 'react';
import { telemetryRecordStart, telemetryRecordStop, telemetryRecordStatus, type TelemetryRecordingStatus } from '../utils/tauriApi';

export default function TelemetryRecorder({ open, onClose, onRecordingChange }: { open: boolean; onClose: () => void; onRecordingChange: (recording: boolean) => void }) {
  const [status, setStatus] = useState<TelemetryRecordingStatus>({ recording: false, written: 0, dropped: 0 });
  const [directory, setDirectory] = useState(() => localStorage.getItem('telemetry-record-directory') || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let disposed = false;
    const refresh = async () => {
      try { const next = await telemetryRecordStatus(); if (!disposed) setStatus(next); }
      catch (e) { if (!disposed) setError(String(e)); }
    };
    void refresh();
    const timer = window.setInterval(refresh, 1000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, []);
  useEffect(() => { onRecordingChange(status.recording); }, [status.recording, onRecordingChange]);
  const toggle = async () => {
    setBusy(true); setError('');
    try {
      const next = status.recording ? await telemetryRecordStop() : await telemetryRecordStart(directory.trim() || undefined);
      setStatus(next);
      localStorage.setItem('telemetry-record-directory', directory);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  if (!open) return null;
  return <div className="telemetry-record-panel">
      <div className="telemetry-record-heading"><b>{uiText("本机遥测记录", "Local Telemetry Recording")}</b><button type="button" aria-label={uiText("关闭遥测记录面板", "Close Telemetry Recording")} onClick={onClose}>×</button></div>
      <p>{uiText("保存每条收到的遥测报文，包含 CPU、FDM、状态和属性数据。PlotJuggler 打开或关闭都不影响记录；断线期间保留文件，重连后继续。", "Keeps each telemetry submission received, containing CPU, FDM, status and attribute data. Plat Juggler opens or closes without prejudice to the record; keeps the file while the line is cut and continues after reconnecting.")}</p>
      <label>{uiText("保存目录", "Output Folder")}<input aria-label={uiText("遥测保存目录", "Telemetry Output Folder")} value={directory} disabled={status.recording || busy}
        placeholder={uiText("默认：文档 / JSBSim / Telemetry", "Default: Document / JSBSim / Telemetry")} onChange={event => setDirectory(event.target.value)} /></label>
      <p>{uiText("格式：JSONL · 每条报文附接收时间 · 属性保持原始单位", "Format: JSONL. Time of receipt for each article. Properties to maintain original unit")}</p>
      <div className="telemetry-record-counts"><span>{uiText("已写入 ", "Written ")}<b>{status.written}</b>{uiText(" 条", " records")}</span><span>{uiText("丢弃 ", "Discard ")}<b>{status.dropped}</b>{uiText(" 条", " records")}</span></div>
      {status.path && <div className="telemetry-record-path"><b>{status.recording ? uiText("当前文件", "Current File") : uiText("记录文件", "Recording File")}</b><code>{status.path}</code></div>}
      {(error || status.error) && <p role="alert" className="telemetry-record-error">{error || status.error}</p>}
      {status.dropped > 0 && <p role="alert" className="telemetry-record-error">{uiText("写入未能跟上接收速度，记录不完整。", "Some samples were dropped because disk writes could not keep up.")}</p>}
      <button type="button" className="telemetry-record-action" disabled={busy} onClick={() => void toggle()}>
        {busy ? uiText("正在处理…", "Processing...") : status.recording ? uiText("停止并保存", "Stop and Save") : uiText("开始记录", "Start Recording")}
      </button>
      {!status.recording && status.path && !status.error && !error && <p>{uiText("已保存。关闭面板不会删除文件。", "Saved. Closing the panel does not delete files.")}</p>}
  </div>;
}
