import { uiText } from '../i18n';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { PX4_MESSAGE_LIMIT, PX4_SEVERITIES, type Px4Message, type Px4Messages as MessageBuffer } from '../px4/messages';

const timeText = (time: number) => new Date(time).toLocaleTimeString(uiText('zh-CN', 'en-US'), { hour12: false }) + '.' + String(time % 1000).padStart(3, '0');

export default function Px4Messages({ messages, online, visible }: { messages: MessageBuffer; online: boolean; visible: boolean }) {
  const entries = useSyncExternalStore(messages.subscribe, messages.getSnapshot);
  const [search, setSearch] = useState(''), [severity, setSeverity] = useState('all');
  const [paused, setPaused] = useState<Px4Message[] | null>(null), [follow, setFollow] = useState(true);
  const [copyResult, setCopyResult] = useState('');
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!entries.length) setPaused(value => value ? [] : null); }, [entries]);
  const rows = useMemo(() => (paused || entries).filter(entry =>
    (severity === 'all' || entry.severity <= Number(severity)) && entry.text.toLowerCase().includes(search.trim().toLowerCase())
  ), [entries, paused, search, severity]);
  useEffect(() => {
    if (visible && follow && !paused && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [rows, visible, follow, paused]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(rows.map(entry => `[${timeText(entry.time)}] [${PX4_SEVERITIES[entry.severity]}] [${entry.system}/${entry.component}] ${entry.incomplete ? '[分片不完整] ' : ''}${entry.text}`).join('\n'));
      setCopyResult('已复制当前显示内容');
    } catch { setCopyResult('复制失败，请选择文字后手动复制'); }
  };
  return <div className="px4-messages">
    <div className="px4-message-heading"><div><h3>{uiText("PX4 打印", "PX4 Printing")}</h3><small>{paused ? uiText("已暂停显示 · 后台继续接收", "Paused to show that backstage continues receiving") : online ? uiText("正在接收飞控消息", "Received flight message.") : uiText("等待飞控消息 · 已接收内容保留", "Waiting for flight information.")}</small></div><div className="px4-message-actions">
      <button aria-pressed={!!paused} onClick={() => setPaused(value => value ? null : entries)}>{paused ? uiText("继续显示", "Continue Show") : uiText("暂停显示", "Pause Display")}</button>
      <button disabled={!rows.length} onClick={() => void copy()}>{uiText("复制显示内容", "Copy Display")}</button>
      <button disabled={!entries.length && !paused?.length} onClick={() => { messages.clear(); setPaused(value => value ? [] : null); setCopyResult(''); }}>{uiText("清空打印", "Empty Printing")}</button>
    </div></div>
    <div className="px4-filter px4-message-filter">
      <input aria-label={uiText("搜索 PX4 打印", "Search for PX4 printing")} placeholder={uiText("搜索打印内容", "Search for print contents")} value={search} onChange={e => setSearch(e.target.value)}/>
      <select aria-label={uiText("PX4 打印级别", "PX4 Print Level")} value={severity} onChange={e => setSeverity(e.target.value)}><option value="all">{uiText("全部级别", "All levels")}</option><option value="4">{uiText("警告及以上", "Warning and above")}</option><option value="3">{uiText("错误及以上", "Errors and above")}</option><option value="6">{uiText("信息及以上", "Information and above")}</option></select>
      <label><input type="checkbox" checked={follow} onChange={e => setFollow(e.target.checked)}/>{uiText("自动滚动", "AutoScroll")}</label>
    </div>
    <div className="px4-message-output" ref={viewport} role="region" aria-label={uiText("PX4 打印内容", "PX4 Print Contents")} tabIndex={0} onScroll={e => {
      const el = e.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight > 32) setFollow(false);
    }}>
      {rows.map(entry => <div key={entry.id} className={'px4-message-row px4-severity-' + entry.severity}>
        <time dateTime={new Date(entry.time).toISOString()}>{timeText(entry.time)}</time><span className="px4-message-level">{PX4_SEVERITIES[entry.severity]}</span><span className="px4-message-source">{entry.system}/{entry.component}</span><span className="px4-message-text">{entry.incomplete && <span className="px4-message-incomplete">{uiText("[分片不完整] ", "[Specific Incomplete]")}</span>}{entry.text}</span>
      </div>)}
      {!rows.length && <div className="px4-empty">{(paused || entries).length ? uiText("没有匹配的打印消息", "No matching print messages") : uiText("等待 PX4 打印；收到状态、警告或错误消息后会显示在这里", "Waiting for PX4 printing; status, warning or error message will be displayed here")}</div>}
    </div>
    <div className="px4-message-footer"><span>{uiText("显示 ", "Show ")}{rows.length}{uiText(" / 已接收 ", " / Received ")}{entries.length}{uiText(" 条 · 最多保留 ", " Article · Maximum retention ")}{PX4_MESSAGE_LIMIT}{uiText(" 条", " records ")}{paused ? uiText(" · 暂停期间继续缓存", " • Continued caches during the moratorium") : ''}</span><span role="status">{copyResult}</span><small>{uiText("接收飞控 MAVLink 状态消息；命令输出请查看 NSH 控制台。", "Receives flight control MAVLink status messages; the command output is available on the NSH console.")}</small></div>
  </div>;
}
