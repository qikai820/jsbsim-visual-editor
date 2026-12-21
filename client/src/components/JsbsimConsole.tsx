import { memo, useLayoutEffect, useRef, useState } from 'react';
import { uiText } from '../i18n';
import StatusPopover from './StatusPopover';
import { MenuIcon } from './ToolbarMenu';
import './JsbsimConsole.css';

type JsbsimLogEntry = string | {
  tone: 'success' | 'warning';
  title: string;
  context: string;
  detail: string;
};

export type JsbsimLogSink = (entry: JsbsimLogEntry) => void;

export interface JsbsimMessage {
  id: number;
  receivedAt: number;
  entry: JsbsimLogEntry;
}

export interface JsbsimConsoleProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  messages: readonly JsbsimMessage[];
  unread: number;
  onViewThrough: (id: number) => void;
  onClear: () => void;
  showNshPrints: boolean;
  onNshPrintsChange: (enabled: boolean) => void;
  nshReadError: string;
}

const popoverId = 'jsbsim-console-popover';
const formatTime = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

const LogRow = memo(function LogRow({ message }: { message: JsbsimMessage }) {
  const { entry, receivedAt } = message;
  const time = <time dateTime={new Date(receivedAt).toISOString()}>{formatTime.format(receivedAt)}</time>;
  if (typeof entry === 'string') {
    return <div className="jsbsim-console-raw"><code>{entry}</code>{time}</div>;
  }
  return <div className={`jsbsim-console-event ${entry.tone}`}>
    <span className="jsbsim-console-event-icon"><MenuIcon name={entry.tone === 'success' ? 'circleCheck' : 'warning'} /></span>
    <strong>{entry.title}</strong>
    {time}
    <div className="jsbsim-console-detail">
      <span className="jsbsim-console-context">{entry.context}</span>
      <span>{entry.detail}</span>
    </div>
  </div>;
});

export default function JsbsimConsole({ open, onOpenChange, messages, unread, onViewThrough,
  onClear, showNshPrints, onNshPrintsChange, nshReadError }: JsbsimConsoleProps) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const followTail = useRef(true);
  const latest = messages[messages.length - 1]?.id;
  const label = uiText('JSBSim 信息', 'JSBSim Console');

  useLayoutEffect(() => {
    const log = logRef.current;
    if (!open || !anchor || !log) {
      followTail.current = true;
      return;
    }
    const followLatest = () => {
      if (!followTail.current) return;
      log.scrollTop = log.scrollHeight;
      if (latest !== undefined && document.visibilityState === 'visible') onViewThrough(latest);
    };
    followLatest();
    document.addEventListener('visibilitychange', followLatest);
    return () => document.removeEventListener('visibilitychange', followLatest);
  }, [open, anchor, latest, onViewThrough]);

  function closeAndRestoreFocus() {
    onOpenChange(false);
    anchor?.focus({ preventScroll: true });
  }

  return <>
    <button ref={setAnchor} type="button" className="sim-jsbsim-messages"
      aria-label={unread > 0 ? uiText('JSBSim 信息，{0} 条未查看', 'JSBSim Console, {0} unread', unread) : label}
      title={label} aria-expanded={open} aria-controls={open ? popoverId : undefined}
      onClick={() => onOpenChange(!open)}>
      <MenuIcon name="message" />
      {unread > 0 && <span className="jsbsim-unread-badge" aria-hidden="true">{unread}</span>}
    </button>
    {open && anchor && <StatusPopover anchor={anchor} label={label} id={popoverId} align="end"
      onClose={() => onOpenChange(false)} onEscape={closeAndRestoreFocus}>
      <header className="jsbsim-console-header">
        <div className="jsbsim-console-title">
          <span><MenuIcon name="console" /></span>
          <strong>{label}</strong>
        </div>
        <div className="jsbsim-console-actions">
          <label className="jsbsim-console-switch" title={uiText('按仿真机通信设置读取板端日志', 'Read board logs over the selected simulator connection')}>
            <input type="checkbox" role="switch" checked={showNshPrints} onChange={event => onNshPrintsChange(event.target.checked)} />
            {uiText('NSH 打印', 'NSH Output')}
          </label>
          <button type="button" className="jsbsim-console-clear" disabled={!messages.length} onClick={() => {
            onClear();
            closeRef.current?.focus({ preventScroll: true });
          }}>
            <MenuIcon name="trash" />{uiText('清空', 'Clear')}
          </button>
          <button ref={closeRef} type="button" className="jsbsim-console-close" autoFocus
            aria-label={uiText('关闭 JSBSim 信息', 'Close JSBSim Console')} onClick={closeAndRestoreFocus}>
            <MenuIcon name="close" />
          </button>
        </div>
      </header>
      {showNshPrints && nshReadError && <div className="jsbsim-console-nsh-error" role="status">
        {uiText('NSH 打印读取失败，正在重试。{0}', 'NSH output unavailable. Retrying. {0}', nshReadError)}
      </div>}
      <div ref={logRef} className="jsbsim-console-lines" tabIndex={0} onScroll={event => {
        const log = event.currentTarget;
        followTail.current = log.scrollHeight - log.scrollTop - log.clientHeight < 2;
        if (followTail.current && latest !== undefined && document.visibilityState === 'visible') onViewThrough(latest);
      }}>
        {messages.length === 0 ? <div className="jsbsim-console-empty" role="status">
          <MenuIcon name="message" />{uiText('暂无信息', 'No output yet')}
        </div> : messages.map(message => <LogRow key={message.id} message={message} />)}
      </div>
    </StatusPopover>}
  </>;
}
