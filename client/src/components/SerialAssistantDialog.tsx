import { uiText } from '../i18n';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  localSerialClose, localSerialExport, localSerialListPorts, localSerialOpen, localSerialPickCapture,
  localSerialRecordStart, localSerialRecordStop, localSerialReplay, localSerialSetDtr,
  localSerialSetRts, localSerialWrite, type LocalSerialConfig, type LocalSerialEvent,
  localNetworkOpen, type LocalNetworkConfig, type LocalSerialPort,
} from '../utils/tauriApi';
import {
  decodeField, DEFAULT_FRAMING_RULE, FrameDecoder, parseHex, toAscii, toHex,
  validateFramingRule, type FramingMode, type FramingRule, type SerialChunk, type SerialField,
  type SerialFrame,
} from '../utils/serialProtocol';
import './SerialAssistantDialog.css';
import SerialPortPicker from './SerialPortPicker';
import EditableComboBox from './EditableComboBox';
import SerialAssistantIcon from './SerialAssistantIcon';

const SETTINGS_KEY = 'local-serial-assistant-settings-v1';
const PROFILES_KEY = 'local-serial-assistant-profiles-v1';
const COMMANDS_KEY = 'local-serial-assistant-commands-v1';
const MAX_VIEW_BYTES = 2 * 1024 * 1024;
const MAX_VIEW_CHUNKS = 4000;
const MAX_VIEW_FRAMES = 4000;
const COMMON_BAUD_RATES = [
  300, 600, 1200, 2400, 4800, 9600, 14400, 19200, 38400, 57600, 115200,
  128000, 230400, 256000, 460800, 500000, 921600, 1000000, 1500000,
  2000000, 3000000, 4000000,
];

type SavedSettings = { config: LocalSerialConfig; rule: FramingRule; transport: 'serial' | 'network'; network: LocalNetworkConfig };
type CommandTemplate = { text: string; mode: 'hex' | 'text'; lineEnding: 'none' | 'lf' | 'cr' | 'crlf' };
const DEFAULT_CONFIG: LocalSerialConfig = {
  path: '', baudRate: 115200, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'none',
};
const DEFAULT_NETWORK: LocalNetworkConfig = {
  mode: 'tcpClient', host: '127.0.0.1', port: 9000, localHost: '0.0.0.0', localPort: 9001,
};
const NETWORK_LABELS = { get tcpClient() { return uiText("TCP 客户端", "TCP client"); }, get tcpServer() { return uiText("TCP 服务端", "TCP server"); }, udp: 'UDP' };

function savedSettings(): SavedSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    const candidate = { ...DEFAULT_FRAMING_RULE, ...(saved.rule || {}) } as FramingRule;
    let rule = DEFAULT_FRAMING_RULE;
    try { validateFramingRule(candidate); rule = candidate; } catch { /* ignore stale settings */ }
    return {
      config: { ...DEFAULT_CONFIG, ...(saved.config || {}) },
      rule,
      transport: saved.transport === 'network' ? 'network' : 'serial',
      network: { ...DEFAULT_NETWORK, ...(saved.network || {}),
        mode: ['tcpClient', 'tcpServer', 'udp'].includes(saved.network?.mode) ? saved.network.mode : DEFAULT_NETWORK.mode },
    };
  } catch { return { config: DEFAULT_CONFIG, rule: DEFAULT_FRAMING_RULE, transport: 'serial', network: DEFAULT_NETWORK }; }
}

function savedProfiles(): Record<string, FramingRule> {
  try {
    const stored = JSON.parse(localStorage.getItem(PROFILES_KEY) || '{}');
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
    return Object.fromEntries(Object.entries(stored).filter(([, rule]) => {
      try { validateFramingRule(rule as FramingRule); return true; } catch { return false; }
    })) as Record<string, FramingRule>;
  } catch { return {}; }
}

function formatTime(timeMs: number): string {
  const date = new Date(timeMs);
  return `${date.toLocaleTimeString(uiText('zh-CN', 'en-US'), { hour12: false })}.${String(date.getMilliseconds()).padStart(3, '0')}`;
}

function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

function csvCell(value: string | number | boolean): string {
  const text = typeof value === 'string' && /^[=+@\-\t\r]/.test(value) ? `'${value}` : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function formatBytes(value: number): string {
  return value < 1024 ? `${value} B` : value < 1024 * 1024 ? `${(value / 1024).toFixed(1)} KiB` : `${(value / 1024 / 1024).toFixed(1)} MiB`;
}

export default function SerialAssistantDialog({ onClose }: { onClose: () => void }) {
  const initial = useMemo(savedSettings, []);
  const [config, setConfig] = useState<LocalSerialConfig>(initial.config);
  const [transport, setTransport] = useState(initial.transport);
  const [network, setNetwork] = useState(initial.network);
  const [endpoint, setEndpoint] = useState<{ localAddr: string; peerAddr: string | null } | null>(null);
  const [baudRateInput, setBaudRateInput] = useState(String(initial.config.baudRate));
  const [rule, setRule] = useState<FramingRule>(initial.rule);
  const [profiles, setProfiles] = useState(savedProfiles);
  const [ports, setPorts] = useState<LocalSerialPort[]>([]);
  const [sessionId, setSessionId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordPath, setRecordPath] = useState('');
  const [offlinePath, setOfflinePath] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<'raw' | 'frames'>('raw');
  const [search, setSearch] = useState('');
  const [showRx, setShowRx] = useState(true);
  const [showTx, setShowTx] = useState(true);
  const [paused, setPaused] = useState(false);
  const [chunks, setChunks] = useState<SerialChunk[]>([]);
  const [frames, setFrames] = useState<SerialFrame[]>([]);
  const [selectedFrameId, setSelectedFrameId] = useState<number | null>(null);
  const [rxBytes, setRxBytes] = useState(0);
  const [txBytes, setTxBytes] = useState(0);
  const [viewDropped, setViewDropped] = useState(0);
  const [sendText, setSendText] = useState('');
  const [sendMode, setSendMode] = useState<'hex' | 'text'>('hex');
  const [lineEnding, setLineEnding] = useState<'none' | 'lf' | 'cr' | 'crlf'>('none');
  const [sendHistory, setSendHistory] = useState<CommandTemplate[]>([]);
  const [savedCommands, setSavedCommands] = useState<CommandTemplate[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COMMANDS_KEY) || '[]');
      return Array.isArray(saved) ? saved.filter(value => typeof value?.text === 'string' && ['hex', 'text'].includes(value.mode) && ['none', 'lf', 'cr', 'crlf'].includes(value.lineEnding)) : [];
    } catch { return []; }
  });
  const [repeatMs, setRepeatMs] = useState(1000);
  const [repeating, setRepeating] = useState(false);
  const [dtr, setDtr] = useState<boolean | null>(null);
  const [rts, setRts] = useState<boolean | null>(null);
  const [connected, setConnected] = useState(false);
  const sessionRef = useRef<number | null>(null);
  const generationRef = useRef(0);
  const chunksRef = useRef<SerialChunk[]>([]);
  const framesRef = useRef<SerialFrame[]>([]);
  const decoderRef = useRef(new FrameDecoder(DEFAULT_FRAMING_RULE));
  const byteWindowRef = useRef(0);
  const droppedRef = useRef(0);
  const rxRef = useRef(0);
  const txRef = useRef(0);
  const lastArrivalRef = useRef<{ rx: number; tx: number }>({ rx: 0, tx: 0 });
  const pausedRef = useRef(false);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendingRef = useRef(false);
  const rawEndRef = useRef<HTMLDivElement>(null);
  const isSerial = transport === 'serial';
  const canSend = connected && (isSerial || network.mode === 'tcpClient' || !!endpoint?.peerAddr);
  const showPeers = !isSerial || chunks.some(chunk => !!chunk.peer);
  const baudRateError = /^\d+$/.test(baudRateInput) && Number(baudRateInput) >= 300 && Number(baudRateInput) <= 4000000
    ? '' : uiText("请输入 300～4000000 之间的整数", "Enter an integer between 300 and 4000000.");

  const ruleError = useMemo(() => {
    try { validateFramingRule(rule); return ''; } catch (error) { return errorText(error); }
  }, [rule]);

  const selectedFrame = frames.find(frame => frame.id === selectedFrameId) || frames[frames.length - 1] || null;
  const filteredChunks = chunks.filter(chunk => (chunk.direction === 'rx' ? showRx : showTx) &&
    (!search || `${toHex(chunk.bytes)} ${toAscii(chunk.bytes)}`.toLowerCase().includes(search.toLowerCase()))).slice(-500);
  const filteredFrames = frames.filter(frame => (frame.direction === 'rx' ? showRx : showTx) &&
    (!search || `${toHex(frame.bytes)} ${frame.problem || ''}`.toLowerCase().includes(search.toLowerCase()))).slice(-500);

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ config, rule, transport, network }));
  }, [config, rule, transport, network]);

  useEffect(() => {
    if (transport !== 'serial') return;
    let active = true;
    void localSerialListPorts().then(found => {
      if (!active) return;
      setPorts(found);
      setConfig(current => current.path ? current : { ...current, path: found[0]?.path || '' });
    }).catch(error => { if (active) setError(errorText(error)); });
    return () => { active = false; };
  }, [transport]);

  useEffect(() => {
    return () => {
      generationRef.current++;
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      if (sessionRef.current !== null) void localSerialClose(sessionRef.current).catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (ruleError) return;
    const decoder = new FrameDecoder(rule);
    const rebuilt = chunksRef.current.flatMap(chunk => decoder.push(chunk));
    decoderRef.current = decoder;
    framesRef.current = rebuilt.slice(-MAX_VIEW_FRAMES);
    setFrames(framesRef.current);
    setSelectedFrameId(null);
  }, [rule, ruleError]);

  useEffect(() => { pausedRef.current = paused; if (!paused) refresh(); }, [paused]);
  useEffect(() => {
    if (rule.mode !== 'gap' || ruleError) return;
    const timer = setInterval(() => {
      for (const direction of ['rx', 'tx'] as const) {
        if (lastArrivalRef.current[direction] && Date.now() - lastArrivalRef.current[direction] >= rule.gapMs) {
          const completed = decoderRef.current.flushGap(direction);
          if (completed.length) {
            framesRef.current.push(...completed);
            if (framesRef.current.length > MAX_VIEW_FRAMES) framesRef.current.splice(0, framesRef.current.length - MAX_VIEW_FRAMES);
            scheduleRefresh();
          }
        }
      }
    }, Math.min(100, Math.max(10, rule.gapMs)));
    return () => clearInterval(timer);
  }, [rule.mode, rule.gapMs, ruleError]);
  useEffect(() => { if (tab === 'raw' && !paused) rawEndRef.current?.scrollIntoView({ block: 'end' }); }, [chunks, tab, paused]);
  useEffect(() => {
    if (!repeating || !canSend || !sendText.trim() || !Number.isFinite(repeatMs) || repeatMs < 50) return;
    const timer = setInterval(() => { void send(); }, repeatMs);
    return () => clearInterval(timer);
  }, [repeating, canSend, repeatMs, sendText, sendMode, lineEnding, sessionId]);

  function refresh() {
    setChunks([...chunksRef.current]);
    setFrames([...framesRef.current]);
    setRxBytes(rxRef.current);
    setTxBytes(txRef.current);
    setViewDropped(droppedRef.current);
  }

  function scheduleRefresh() {
    if (pausedRef.current || refreshTimer.current) return;
    refreshTimer.current = setTimeout(() => { refreshTimer.current = null; refresh(); }, 80);
  }

  function clearData() {
    chunksRef.current = [];
    framesRef.current = [];
    byteWindowRef.current = 0;
    droppedRef.current = 0;
    rxRef.current = 0;
    txRef.current = 0;
    decoderRef.current = new FrameDecoder(ruleError ? DEFAULT_FRAMING_RULE : rule);
    setSelectedFrameId(null);
    refresh();
  }

  function receiveChunk(event: Extract<LocalSerialEvent, { kind: 'data' }>) {
    const chunk: SerialChunk = { direction: event.direction, timeMs: event.timeMs, elapsedUs: event.elapsedUs, bytes: event.bytes,
      peer: event.peer, streamId: event.streamId, datagram: event.datagram };
    if (!isSerial && network.mode === 'udp' && !network.host.trim() && event.direction === 'rx' && event.peer) {
      setEndpoint(previous => ({ localAddr: previous?.localAddr || '', peerAddr: event.peer! }));
    }
    lastArrivalRef.current[chunk.direction] = Date.now();
    chunksRef.current.push(chunk);
    byteWindowRef.current += chunk.bytes.length;
    if (chunk.direction === 'rx') rxRef.current += chunk.bytes.length; else txRef.current += chunk.bytes.length;
    while (chunksRef.current.length > MAX_VIEW_CHUNKS || byteWindowRef.current > MAX_VIEW_BYTES) {
      const removed = chunksRef.current.shift();
      if (!removed) break;
      byteWindowRef.current -= removed.bytes.length;
      droppedRef.current += removed.bytes.length;
    }
    framesRef.current.push(...decoderRef.current.push(chunk));
    if (framesRef.current.length > MAX_VIEW_FRAMES) framesRef.current.splice(0, framesRef.current.length - MAX_VIEW_FRAMES);
    scheduleRefresh();
  }

  function handleEvent(event: LocalSerialEvent, generation: number) {
    if (generation !== generationRef.current) return;
    if (event.kind === 'data') { receiveChunk(event); return; }
    if (event.kind === 'endpoint') {
      setEndpoint({ localAddr: event.localAddr, peerAddr: event.peerAddr });
      if (network.mode === 'tcpServer') {
        framesRef.current.push(...decoderRef.current.flush());
        if (!event.peerAddr) setRepeating(false);
        refresh();
      }
      return;
    }
    if (event.kind === 'replayDone') {
      framesRef.current.push(...decoderRef.current.flush());
      setNotice(uiText("记录回放完成，共 {0} 条数据", "Record playback complete, {0} data", event.records));
      refresh();
      return;
    }
    if (event.error) setError(event.error);
    setConnected(event.connected);
    setRecording(event.recording);
    if (!event.connected) {
      setRepeating(false);
      sessionRef.current = null;
      setSessionId(null);
      framesRef.current.push(...decoderRef.current.flush());
      refresh();
    }
  }

  async function refreshPorts() {
    try { setPorts(await localSerialListPorts()); setError(''); } catch (error) { setError(errorText(error)); }
  }

  async function disconnect() {
    const id = sessionRef.current;
    generationRef.current++;
    sessionRef.current = null;
    setSessionId(null);
    setConnected(false);
    setRecording(false);
    setRepeating(false);
    setEndpoint(null);
    if (id !== null) await localSerialClose(id).catch(error => setError(errorText(error)));
    framesRef.current.push(...decoderRef.current.flush());
    refresh();
  }

  async function toggleConnection() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (sessionRef.current !== null) { await disconnect(); return; }
      if (isSerial && !config.path.trim()) throw new Error(uiText("请选择本机串口，或输入设备路径", "Please select your own serial, or enter the device path"));
      if (isSerial && baudRateError) throw new Error(baudRateError);
      if (!isSerial) {
        if (network.mode !== 'tcpServer' && (network.mode === 'tcpClient' || network.host.trim()) &&
          (!network.host.trim() || !Number.isInteger(network.port) || network.port < 1 || network.port > 65535)) {
          throw new Error(uiText("请输入目标地址和 1～65535 的目标端口", "Enter the target address and target port for 1-65535."));
        }
        if (network.mode !== 'tcpClient' && (!network.localHost.trim() || !Number.isInteger(network.localPort) || network.localPort < 0 || network.localPort > 65535)) {
          throw new Error(uiText("请输入本地 IP 地址和 0～65535 的本地端口", "Enter the local IP address and local port for 0-65535"));
        }
      }
      const generation = ++generationRef.current;
      const pending: LocalSerialEvent[] = [];
      let ready = false;
      const onEvent = (event: LocalSerialEvent) => {
        if (ready) handleEvent(event, generation); else pending.push(event);
      };
      const info = isSerial ? await localSerialOpen({ ...config, path: config.path.trim() }, onEvent)
        : await localNetworkOpen({ ...network, host: network.host.trim(), localHost: network.localHost.trim() }, onEvent);
      if (generation !== generationRef.current) { await localSerialClose(info.sessionId); return; }
      clearData();
      setPaused(false);
      sessionRef.current = info.sessionId;
      setSessionId(info.sessionId);
      setConnected(true);
      setDtr(null);
      setRts(null);
      setOfflinePath('');
      setEndpoint(null);
      setNotice(`${!isSerial && network.mode !== 'tcpClient' ? uiText("已启动", "Started") : uiText("已连接", "Connected")} ${info.path}`);
      ready = true;
      pending.forEach(event => handleEvent(event, generation));
    } catch (error) { setError(errorText(error)); } finally { setBusy(false); }
  }

  async function toggleRecording() {
    if (sessionId === null) return;
    setError('');
    try {
      if (recording) {
        await localSerialRecordStop(sessionId);
        setRecording(false);
        setNotice(uiText("记录已保存：{0}", "Record kept: {0}", recordPath));
      } else {
        const path = await localSerialPickCapture(true);
        if (!path) return;
        await localSerialRecordStart(sessionId, path);
        setRecordPath(path);
        setRecording(true);
        setNotice(uiText("记录中：{0}", "Record: {0}", path));
      }
    } catch (error) { setError(errorText(error)); }
  }

  async function openRecording() {
    if (busy) return;
    setBusy(true);
    try {
      const path = await localSerialPickCapture(false);
      if (!path) return;
      if (sessionRef.current !== null) await disconnect();
      clearData();
      setPaused(false);
      setOfflinePath(path);
      setNotice(uiText("正在读取记录：{0}", "Reading records: {0}", path));
      const generation = ++generationRef.current;
      await localSerialReplay(path, event => handleEvent(event, generation));
    } catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }

  async function replayAgain() {
    if (!offlinePath || busy) return;
    if (ruleError) { setError(ruleError); return; }
    setBusy(true);
    clearData();
    setNotice(uiText("正在重新分析：{0}", "Reanalyzing: {0}", offlinePath));
    const generation = ++generationRef.current;
    try { await localSerialReplay(offlinePath, event => handleEvent(event, generation)); }
    catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }

  async function send() {
    if (sessionId === null || !canSend || sendingRef.current) return;
    sendingRef.current = true;
    try {
      let bytes = sendMode === 'hex' ? parseHex(sendText) : Array.from(new TextEncoder().encode(sendText));
      if (sendMode === 'text') {
        const suffix = lineEnding === 'crlf' ? '\r\n' : lineEnding === 'cr' ? '\r' : lineEnding === 'lf' ? '\n' : '';
        bytes = [...bytes, ...new TextEncoder().encode(suffix)];
      }
      await localSerialWrite(sessionId, bytes);
      const command = { text: sendText, mode: sendMode, lineEnding };
      setSendHistory(previous => [command, ...previous.filter(value => value.text !== command.text || value.mode !== command.mode || value.lineEnding !== command.lineEnding)].slice(0, 20));
      setError('');
    } catch (error) { setError(errorText(error)); setRepeating(false); }
    finally { sendingRef.current = false; }
  }

  function saveCommand() {
    if (!sendText.trim()) return;
    const command = { text: sendText, mode: sendMode, lineEnding };
    if (savedCommands.some(value => value.text === command.text && value.mode === command.mode && value.lineEnding === command.lineEnding)) return;
    const updated = [...savedCommands, command].slice(-30);
    setSavedCommands(updated);
    localStorage.setItem(COMMANDS_KEY, JSON.stringify(updated));
    setNotice(uiText("已保存常用报文", "Common message saved"));
  }

  function chooseCommand(value: string) {
    const [source, indexText] = value.split(':');
    const command = (source === 'saved' ? savedCommands : sendHistory)[Number(indexText)];
    if (!command) return;
    setSendText(command.text);
    setSendMode(command.mode);
    setLineEnding(command.lineEnding);
  }

  async function exportData(kind: 'binary' | 'csv' | 'json') {
    try {
      let bytes: number[];
      if (kind === 'binary') {
        bytes = chunksRef.current.filter(chunk => chunk.direction === 'rx' ? showRx : showTx).flatMap(chunk => chunk.bytes);
      } else {
        const rows = framesRef.current.filter(frame => frame.direction === 'rx' ? showRx : showTx)
          .map(frame => ({ frame: frame.id, timeMs: frame.timeMs, direction: frame.direction,
            hex: toHex(frame.bytes), valid: frame.valid, problem: frame.problem || '',
            peer: frame.peer || '', streamId: frame.streamId ?? '', datagram: frame.datagram ?? false,
            fields: Object.fromEntries(rule.fields.map(field => [field.name, decodeField(frame, field)])) }));
        const content = kind === 'json' ? JSON.stringify(rows, null, 2) : [
          ['frame', 'timeMs', 'direction', 'hex', 'valid', 'problem', 'peer', 'streamId', 'datagram', ...rule.fields.map(field => field.name)].map(csvCell).join(','),
          ...rows.map(row => [row.frame, row.timeMs, row.direction, row.hex, row.valid ?? '', row.problem, row.peer, row.streamId, row.datagram,
            ...rule.fields.map(field => row.fields[field.name])].map(csvCell).join(',')),
        ].join('\n');
        bytes = Array.from(new TextEncoder().encode(content));
      }
      if (!bytes.length) throw new Error(uiText("当前窗口没有可导出的数据", "The current window does not have exportable data"));
      const path = await localSerialExport(kind, bytes);
      if (path) setNotice(uiText("已导出：{0}{1}", "Exported: {0} {1}", path, kind === 'binary' ? uiText("。BIN 不含时间与方向，完整记录请使用 .serialcap", ". BIN does not contain time and direction, please use .serialcap for the complete record") : ''));
      setError('');
    } catch (error) { setError(errorText(error)); }
  }

  async function changeLine(which: 'dtr' | 'rts', value: boolean) {
    if (sessionId === null) return;
    try {
      if (which === 'dtr') { await localSerialSetDtr(sessionId, value); setDtr(value); }
      else { await localSerialSetRts(sessionId, value); setRts(value); }
    } catch (error) { setError(errorText(error)); }
  }

  function saveProfile() {
    if (ruleError) { setError(ruleError); return; }
    const name = window.prompt(uiText("给这套拆帧规则命名：", "Name this framing rule:"));
    if (!name?.trim()) return;
    const updated = { ...profiles, [name.trim()]: rule };
    setProfiles(updated);
    localStorage.setItem(PROFILES_KEY, JSON.stringify(updated));
    setNotice(uiText("已保存规则：{0}", "Saved rules: {0}", name.trim()));
  }

  function updateRule(change: Partial<FramingRule>) { setRule(previous => ({ ...previous, ...change })); }
  function updateBaudRate(value: string) {
    setBaudRateInput(value);
    if (/^\d+$/.test(value) && Number(value) >= 300 && Number(value) <= 4000000) {
      setConfig(previous => ({ ...previous, baudRate: Number(value) }));
    }
  }

  function changeTransport(mode: 'serial' | LocalNetworkConfig['mode']) {
    setTransport(mode === 'serial' ? 'serial' : 'network');
    if (mode !== 'serial') setNetwork(previous => ({ ...previous, mode }));
    setEndpoint(null); setError(''); setNotice('');
  }
  function updateField(index: number, change: Partial<SerialField>) {
    setRule(previous => ({ ...previous, fields: previous.fields.map((field, at) => at === index ? { ...field, ...change } : field) }));
  }

  const frameStatus = selectedFrame?.problem || (selectedFrame?.valid === true ? uiText("校验正确", "Checksum valid") : selectedFrame?.valid === false ? uiText("校验错误", "Checksum invalid") : uiText("未配置校验", "No checksum configured"));
  const connectionStatus = !connected ? offlinePath ? uiText("○ 离线记录 · {0}", "○ Offline capture · {0}", offlinePath.split('/').pop()) : uiText("○ 未连接", "○ Disconnected")
    : isSerial ? uiText("● 已连接 · {0} · {1} {2}{3}{4}", "● Connected · {0} · {1} {2}{3}{4}", config.path, config.baudRate, config.dataBits, config.parity === 'none' ? 'N' : config.parity === 'even' ? 'E' : 'O', config.stopBits)
    : uiText("● {0} · 本地 {1} · {2}", "● {0} · Local {1} · {2}", NETWORK_LABELS[network.mode], endpoint?.localAddr || '…', endpoint?.peerAddr ? uiText("对端 {0}", "Peer {0}", endpoint.peerAddr) : network.mode === 'tcpServer' ? uiText("等待客户端连接", "Waiting for a client") : uiText("等待报文，可回复最近来源", "Waiting for datagrams. Replies go to the most recent sender."));

  return <div className="serial-assistant-overlay" role="dialog" aria-label={uiText("串口与网口助手", "Serial & Network Assistant")}>
    <section className="serial-assistant">
      <header className="serial-assistant-head">
        <div className="serial-assistant-heading"><span className="serial-assistant-logo"><SerialAssistantIcon name="connection" /></span><div><strong>{uiText("串口与网口助手", "Serial & Network Assistant")}</strong><small>{uiText("收发监控 · 协议分析", "- Protocol analysis.")}</small></div></div>
        <div className="serial-assistant-window-actions"><span className={`serial-assistant-connection-badge ${connected ? 'connected' : ''}`}><i />{connected ? !isSerial && network.mode === 'tcpServer' && !endpoint?.peerAddr ? uiText("监听中", "Listening") : uiText("已连接", "Connected") : uiText("未连接", "Disconnected")}</span><button onClick={onClose} aria-label={uiText("关闭串口与网口助手", "Close Serial and Network Assistant")}><SerialAssistantIcon name="close" /></button></div>
      </header>
      <div className="serial-assistant-body">
      <aside className="serial-assistant-connect" aria-label={uiText("连接配置", "Connection Configuration")}>
        <div className="serial-assistant-modes" role="group" aria-label={uiText("调试方式", "Debug")}>
          {(['serial', 'tcpClient', 'tcpServer', 'udp'] as const).map(mode => <button type="button" key={mode} data-mode={mode}
            aria-pressed={(isSerial ? 'serial' : network.mode) === mode} disabled={connected || busy} onClick={() => changeTransport(mode)}>
            {mode === 'serial' ? uiText("串口", "Serial") : NETWORK_LABELS[mode]}
          </button>)}
        </div>
        {isSerial ? <div className="serial-assistant-serial-fields">
          <SerialPortPicker ports={ports} value={config.path} disabled={connected || busy} onChange={path => setConfig({ ...config, path })} onRefresh={() => void refreshPorts()} refreshing={busy} />
          <EditableComboBox label={uiText("波特率", "Porter Rate")} ariaLabel={uiText("选择或输入波特率", "Select or enter baud rate")} options={COMMON_BAUD_RATES.map(value => ({ value: String(value), label: String(value) }))}
            value={baudRateInput} disabled={connected || busy} onChange={updateBaudRate} placeholder={uiText("选择或输入波特率", "Select or enter baud rate")} inputMode="numeric" suffix="bps" error={baudRateError} />
        </div> : <div className="serial-assistant-network-fields">
          {network.mode !== 'tcpClient' && <>
            <label>{uiText("本地 IP", "Local IP")}<input aria-label={uiText("本地 IP", "Local IP")} value={network.localHost} disabled={connected || busy} onChange={event => setNetwork({ ...network, localHost: event.target.value })} placeholder="0.0.0.0" /></label>
            <label>{uiText("本地端口", "Local Port")}<input aria-label={uiText("本地端口", "Local Port")} type="number" min="0" max="65535" step="1" value={network.localPort} disabled={connected || busy} onChange={event => setNetwork({ ...network, localPort: Number(event.target.value) })} title={uiText("0 表示由系统分配端口", "0 means the port is allocated by the system")} /></label>
          </>}
          {network.mode !== 'tcpServer' && <>
            <label>{uiText("目标地址", "Destination Address")}<input aria-label={uiText("目标地址", "Destination Address")} value={network.host} disabled={connected || busy} onChange={event => setNetwork({ ...network, host: event.target.value })} placeholder={network.mode === 'udp' ? uiText("留空则回复最近来源", "Leave empty and respond to the latest source") : uiText("IP 或主机名", "IP or hostname")} /></label>
            <label>{uiText("目标端口", "Destination Port")}<input aria-label={uiText("目标端口", "Destination Port")} type="number" min="1" max="65535" step="1" value={network.port} disabled={connected || busy || (network.mode === 'udp' && !network.host.trim())} onChange={event => setNetwork({ ...network, port: Number(event.target.value) })} /></label>
          </>}
        </div>}
        <button className="serial-assistant-primary" disabled={busy || (isSerial && !connected && !!baudRateError)} onClick={() => void toggleConnection()}><SerialAssistantIcon name="connection" />{busy ? uiText("处理中…", "Processing...") : connected ? (!isSerial && network.mode !== 'tcpClient' ? uiText("停止", "Stop") : uiText("断开", "Disconnect")) : !isSerial && network.mode !== 'tcpClient' ? uiText("启动", "Start") : uiText("连接", "Connect")}</button>
        {isSerial ? <>
          <div className="serial-assistant-serial-options">
            <label>{uiText("数据位", "Data bits ")}<select value={config.dataBits} disabled={connected || busy} onChange={event => setConfig({ ...config, dataBits: Number(event.target.value) })}>{[5, 6, 7, 8].map(value => <option key={value}>{value}</option>)}</select></label>
            <label>{uiText("校验", "Verify ")}<select value={config.parity} disabled={connected || busy} onChange={event => setConfig({ ...config, parity: event.target.value as LocalSerialConfig['parity'] })}><option value="none">{uiText("无", "None")}</option><option value="even">{uiText("偶", "Meow.")}</option><option value="odd">{uiText("奇", "Chi.")}</option></select></label>
            <label>{uiText("停止位", "Stop position ")}<select value={config.stopBits} disabled={connected || busy} onChange={event => setConfig({ ...config, stopBits: Number(event.target.value) })}><option>1</option><option>2</option></select></label>
            <label>{uiText("流控", "Flow Control ")}<select value={config.flowControl} disabled={connected || busy} onChange={event => setConfig({ ...config, flowControl: event.target.value as LocalSerialConfig['flowControl'] })}><option value="none">{uiText("无", "None")}</option><option value="software">XON/XOFF</option><option value="hardware">RTS/CTS</option></select></label>
          </div>
          <details className="serial-assistant-line-settings"><summary>DTR / RTS<SerialAssistantIcon name="chevron" /></summary><div>
            <label>DTR<select aria-label={uiText("DTR 电平", "DTR level")} value={dtr === null ? 'keep' : dtr ? 'high' : 'low'} disabled={!connected} onChange={event => void changeLine('dtr', event.target.value === 'high')}><option value="keep" disabled={dtr !== null}>{uiText("未设置", "Not set")}</option><option value="low">{uiText("低", "Low")}</option><option value="high">{uiText("高", "High")}</option></select></label>
            <label>RTS<select aria-label={uiText("RTS 电平", "RTS level")} value={rts === null ? 'keep' : rts ? 'high' : 'low'} disabled={!connected} onChange={event => void changeLine('rts', event.target.value === 'high')}><option value="keep" disabled={rts !== null}>{uiText("未设置", "Not set")}</option><option value="low">{uiText("低", "Low")}</option><option value="high">{uiText("高", "High")}</option></select></label>
          </div></details>
        </> : <p className="serial-assistant-network-hint">{network.mode === 'tcpServer' ? uiText("一次调试一个客户端，断开后继续监听。", "Debug one client at a time and continue listening after it is disconnected.") : network.mode === 'udp' ? uiText("每次发送一个报文。目标留空时回复最近来源。", "Each time you send a message. The target is left empty to respond to the latest source.") : uiText("连接目标 TCP 服务端，按字节流拆帧。", "Connects to the target TCP service end, debugging by byte.")}</p>}
      </aside>
      <div className="serial-assistant-main">
      <div className={`serial-assistant-workspace ${tab === 'frames' ? 'with-analysis' : ''}`}>
        <div className="serial-assistant-data">
          <div className="serial-assistant-data-head">
            <div className="serial-assistant-tabs" role="tablist" aria-label={uiText("数据视图", "Data View")}><button role="tab" aria-selected={tab === 'raw'} onClick={() => setTab('raw')}>{uiText("原始数据", "Original data")}</button><button role="tab" aria-selected={tab === 'frames'} onClick={() => setTab('frames')}>{uiText("帧分析 ", "Frame Analysis ")}<span>{frames.length}</span></button></div>
            <div className="serial-assistant-data-actions"><button onClick={() => setPaused(value => !value)}><SerialAssistantIcon name={paused ? 'play' : 'pause'} />{paused ? uiText("继续显示", "Continue Show") : uiText("暂停显示", "Pause Display")}</button><button className={recording ? 'recording' : ''} onClick={() => void toggleRecording()} disabled={!connected || busy}><SerialAssistantIcon name="record" />{recording ? uiText("停止记录", "Stop Recording") : uiText("开始记录", "Start Recording")}</button><button onClick={() => void openRecording()} disabled={busy}><SerialAssistantIcon name="folder" />{uiText("打开记录", "Open Record")}</button><button onClick={clearData}><SerialAssistantIcon name="clear" />{uiText("清屏", "Clear")}</button></div>
          </div>
          <div className="serial-assistant-filter"><label className="serial-assistant-search"><SerialAssistantIcon name="search" /><input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder={uiText("查找 HEX 或文本", "Find HEX or text")} aria-label={uiText("查找数据", "Find Data")} /></label><label><input type="checkbox" checked={showRx} onChange={event => setShowRx(event.target.checked)} />{uiText("接收 RX", "Receive (RX)")}</label><label><input type="checkbox" checked={showTx} onChange={event => setShowTx(event.target.checked)} />{uiText("发送 TX", "Transmit (TX)")}</label><span></span><select aria-label={uiText("导出当前窗口数据", "Export the current window data")} value="" onChange={event => { const kind = event.target.value as 'binary' | 'csv' | 'json'; if (kind) void exportData(kind); }}><option value="">{uiText("导出当前窗口…", "Export visible data…")}</option><option value="binary">{uiText("原始 BIN", "Original BIN")}</option><option value="csv">{uiText("帧列表 CSV", "Frames (CSV)")}</option><option value="json">{uiText("帧列表 JSON", "Frames (JSON)")}</option></select></div>
          {viewDropped > 0 && <p className="serial-assistant-limited">{uiText("当前窗口已移出 ", "Current window moved out ")}{formatBytes(viewDropped)}{uiText(" 较早数据；已开启的记录文件仍保存完整字节。", " Early data; the open record file is still fully byte saved.")}</p>}
          <div className="serial-assistant-scroll">
            {tab === 'raw' ? <div role="tabpanel"><div className={`serial-assistant-raw-grid serial-assistant-grid-head ${showPeers ? 'network' : ''}`}><span>{uiText("时间", "Time")}</span><span>{uiText("方向", "Direction")}</span><span>{uiText("长度", "Length")}</span>{showPeers && <span>{uiText("对端地址", "End Address")}</span>}<span>HEX</span><span>ASCII</span></div>
              {filteredChunks.map((chunk, index) => <div className={`serial-assistant-raw-grid serial-assistant-row ${showPeers ? 'network' : ''}`} key={`${chunk.elapsedUs}-${chunk.direction}-${index}`}><span>{formatTime(chunk.timeMs)}</span><span className={chunk.direction === 'rx' ? 'serial-assistant-rx' : 'serial-assistant-tx'}>{chunk.direction === 'rx' ? '↓ RX' : '↑ TX'}</span><span>{chunk.bytes.length}</span>{showPeers && <span className="serial-assistant-peer" title={chunk.peer}>{chunk.peer || '—'}</span>}<code>{toHex(chunk.bytes)}</code><code>{toAscii(chunk.bytes)}</code></div>)}
              {!filteredChunks.length && <div className="serial-assistant-empty">{uiText("连接串口、启动网口调试，或打开本地记录文件后查看原始字节。", "Connects the serial, starts debugging the net or opens the local log file and looks at the original bytes.")}</div>}<div ref={rawEndRef} /></div>
              : <div role="tabpanel"><div className="serial-assistant-frame-grid serial-assistant-grid-head"><span>{uiText("帧号", "Frame")}</span><span>{uiText("时间", "Time")}</span><span>{uiText("方向", "Direction")}</span><span>{uiText("间隔", "Interval")}</span><span>{uiText("长度", "Length")}</span><span>{uiText("校验", "Verify")}</span><span>HEX</span></div>
                {filteredFrames.map((frame, index) => <button className={`serial-assistant-frame-grid serial-assistant-frame-row ${selectedFrame?.id === frame.id ? 'selected' : ''}`} key={frame.id} onClick={() => setSelectedFrameId(frame.id)}><span>#{frame.id}</span><span>{formatTime(frame.timeMs)}</span><span className={frame.direction === 'rx' ? 'serial-assistant-rx' : 'serial-assistant-tx'}>{frame.direction === 'rx' ? '↓ RX' : '↑ TX'}</span><span>{index ? `${((frame.elapsedUs - filteredFrames[index - 1].elapsedUs) / 1000).toFixed(1)} ms` : '—'}</span><span>{frame.bytes.length} B</span><span className={frame.problem || frame.valid === false ? 'serial-assistant-bad' : 'serial-assistant-ok'}>{frame.problem ? uiText("异常", "Unusual") : frame.valid === null ? '—' : frame.valid ? uiText("正确", "Correct.") : uiText("错误", "Error")}</span><code>{toHex(frame.bytes)}</code></button>)}
                {!filteredFrames.length && <div className="serial-assistant-empty">{uiText("选择拆帧规则后，收到的字节会在这里组成协议帧。", "When the frame is selected, the byte received here will form the frame of agreement.")}</div>}</div>}
          </div>
        </div>
        {tab === 'frames' && <aside className="serial-assistant-analysis">
          <div className="serial-assistant-side-title"><strong>{uiText("拆帧规则", "Frame-breaking Rules")}</strong><button onClick={saveProfile}>{uiText("保存配置", "Save Settings")}</button></div>
          <select aria-label={uiText("已保存的拆帧规则", "Saved Framing Rules")} defaultValue="" onChange={event => { const saved = profiles[event.target.value]; if (saved) setRule(saved); }}><option value="">{uiText("自定义规则", "Custom Rule")}</option>{Object.keys(profiles).map(name => <option key={name}>{name}</option>)}</select>
          <label>{uiText("拆帧方式", "Frame Dismantling ")}<select value={rule.mode} onChange={event => updateRule({ mode: event.target.value as FramingMode })}><option value="gap">{uiText("空闲间隔", "Free interval")}</option><option value="fixed">{uiText("固定帧长", "Fixed Frame Length")}</option><option value="headerLength">{uiText("帧头 + 长度字段", "Frame + Length Field")}</option><option value="headerFooter">{uiText("帧头 + 帧尾", "Frame + frametail")}</option><option value="delimiter">{uiText("结束符", "Ender")}</option></select></label>
          {['headerLength', 'headerFooter'].includes(rule.mode) && <label>{uiText("帧头 HEX", "Frame HEX")}<input value={rule.header} onChange={event => updateRule({ header: event.target.value })} /></label>}
          {rule.mode === 'headerFooter' && <label>{uiText("帧尾 HEX", "Frametail HEX")}<input value={rule.footer} onChange={event => updateRule({ footer: event.target.value })} /></label>}
          {rule.mode === 'delimiter' && <label>{uiText("结束符 HEX", "Ender HEX")}<input value={rule.delimiter} onChange={event => updateRule({ delimiter: event.target.value })} /></label>}
          {rule.mode === 'fixed' && <label>{uiText("固定帧长", "Fixed Frame Length")}<input type="number" value={rule.fixedLength} onChange={event => updateRule({ fixedLength: Number(event.target.value) })} /></label>}
          {rule.mode === 'gap' && <label>{uiText("间隔阈值 ms", "Interval threshold ms")}<input type="number" min="0.1" step="0.1" value={rule.gapMs} onChange={event => updateRule({ gapMs: Number(event.target.value) })} /></label>}
          {rule.mode === 'headerLength' && <><div className="serial-assistant-rule-pair"><label>{uiText("长度偏移", "Length Offset")}<input type="number" min="0" value={rule.lengthOffset} onChange={event => updateRule({ lengthOffset: Number(event.target.value) })} /></label><label>{uiText("长度字节", "Length bytes ")}<select value={rule.lengthWidth} onChange={event => updateRule({ lengthWidth: Number(event.target.value) as 1 | 2 | 4 })}><option>1</option><option>2</option><option>4</option></select></label></div><div className="serial-assistant-rule-pair"><label>{uiText("字节序", "Byte Order ")}<select value={rule.lengthEndian} onChange={event => updateRule({ lengthEndian: event.target.value as 'little' | 'big' })}><option value="little">{uiText("小端", "Small End")}</option><option value="big">{uiText("大端", "Large")}</option></select></label><label>{uiText("长度含义", "Length Meaning ")}<select value={rule.lengthMeaning} onChange={event => updateRule({ lengthMeaning: event.target.value as 'payload' | 'total' })}><option value="payload">{uiText("后续数据", "Subsequent data")}</option><option value="total">{uiText("整帧", "Full Frame")}</option></select></label></div></>}
          <div className="serial-assistant-rule-pair"><label>{uiText("最大帧长", "Maximum frame length")}<input type="number" min="2" max="65536" value={rule.maxLength} onChange={event => updateRule({ maxLength: Number(event.target.value) })} /></label><label>{uiText("校验", "Verify ")}<select value={rule.checksum} onChange={event => updateRule({ checksum: event.target.value as FramingRule['checksum'] })}><option value="none">{uiText("无", "None")}</option><option value="sum8">SUM8</option><option value="xor8">XOR8</option><option value="crc16Modbus">CRC16 Modbus</option></select></label></div>
          {rule.checksum !== 'none' && <label>{uiText("校验起始字节偏移", "Verify Start Bytes Offset")}<input type="number" min="0" value={rule.checksumStart} onChange={event => updateRule({ checksumStart: Number(event.target.value) })} /></label>}
          {ruleError && <span className="serial-assistant-bad" role="alert">{ruleError}</span>}
          {offlinePath && <button disabled={busy || !!ruleError} onClick={() => void replayAgain()}>{uiText("按当前规则重新分析记录", "Reanalysing the records according to current rules")}</button>}
          <div className="serial-assistant-divider" />
          <div className="serial-assistant-side-title"><strong>{selectedFrame ? uiText("帧 #{0}", "Frame #{0}", selectedFrame.id) : uiText("字段解析", "Field Parsing")}</strong><span className={selectedFrame?.valid === false || selectedFrame?.problem ? 'serial-assistant-bad' : 'serial-assistant-ok'}>{selectedFrame ? frameStatus : uiText("选择一帧", "Select a frame")}</span></div>
          {selectedFrame?.peer && <span className="serial-assistant-peer" title={selectedFrame.peer}>{uiText("对端：",  "Peer: ")}{selectedFrame.peer}{selectedFrame.datagram ? uiText(" · UDP 报文", " UDP Information") : ''}</span>}
          {selectedFrame && <><div className="serial-assistant-byte-strip">{selectedFrame.bytes.slice(0, 80).map((byte, index) => <span key={index} title={uiText("偏移 {0}", "Offset {0}", index)}>{byte.toString(16).padStart(2, '0').toUpperCase()}</span>)}{selectedFrame.bytes.length > 80 && <span>…</span>}</div>{selectedFrame.problem && <span className="serial-assistant-bad">{selectedFrame.problem}</span>}</>}
          <div className="serial-assistant-side-title"><strong>{uiText("字段定义", "Field definition")}</strong><button onClick={() => updateRule({ fields: [...rule.fields, { name: '新字段', offset: 0, length: 1, type: 'u8', endian: 'little', scale: 1 }] })}>{uiText("＋ 添加", "+ Add")}</button></div>
          {rule.fields.map((field, index) => <div className="serial-assistant-field-editor" key={index}><div><input aria-label={uiText("字段名", "Field name")} value={field.name} onChange={event => updateField(index, { name: event.target.value })} /><button aria-label={uiText("删除字段 {0}", "Delete Field {0}", field.name)} onClick={() => updateRule({ fields: rule.fields.filter((_, at) => at !== index) })}>×</button></div><div><label>{uiText("偏移", "Offset")}<input type="number" min="0" value={field.offset} onChange={event => updateField(index, { offset: Number(event.target.value) })} /></label><label>{uiText("长度", "Length")}<input type="number" min="1" value={field.length} onChange={event => updateField(index, { length: Number(event.target.value) })} /></label></div><div><select aria-label={uiText("字段类型", "Field Type")} value={field.type} onChange={event => updateField(index, { type: event.target.value as SerialField['type'] })}>{['u8','s8','u16','s16','u32','s32','f32','f64','ascii','hex'].map(type => <option key={type}>{type}</option>)}</select><select aria-label={uiText("字段字节序", "Field bytes")} value={field.endian} onChange={event => updateField(index, { endian: event.target.value as SerialField['endian'] })}><option value="little">{uiText("小端", "Small End")}</option><option value="big">{uiText("大端", "Large")}</option></select><input type="number" step="any" aria-label={uiText("比例系数", "Ratio coefficient")} value={field.scale} onChange={event => updateField(index, { scale: Number(event.target.value) })} /></div>{selectedFrame && <output>{field.name}：{decodeField(selectedFrame, field)}</output>}</div>)}
        </aside>}
      </div>
      <div className="serial-assistant-send">
        <div className="serial-assistant-send-options">
          <strong>{uiText("发送", "Transmit")}</strong>
          <select value={sendMode} onChange={event => setSendMode(event.target.value as 'hex' | 'text')} aria-label={uiText("发送格式", "Send Format")}><option value="hex">HEX</option><option value="text">{uiText("文本", "Text")}</option></select>
          <select aria-label={uiText("历史与常用报文", "History & Common Messages")} value="" onChange={event => chooseCommand(event.target.value)}>
            <option value="">{uiText("历史与常用报文", "History & Common Messages")}</option>
            {savedCommands.length > 0 && <optgroup label={uiText("常用报文", "Common submission")}>{savedCommands.map((value, index) => <option key={`saved-${index}`} value={`saved:${index}`}>{value.mode.toUpperCase()} · {value.text}</option>)}</optgroup>}
            {sendHistory.length > 0 && <optgroup label={uiText("本次发送", "Organisation")}>{sendHistory.map((value, index) => <option key={`history-${index}`} value={`history:${index}`}>{value.mode.toUpperCase()} · {value.text}</option>)}</optgroup>}
          </select>
          <button onClick={saveCommand} disabled={!sendText.trim()}><SerialAssistantIcon name="save" />{uiText("保存报文", "Save Message")}</button>
        </div>
        <div className="serial-assistant-send-input">
          <textarea value={sendText} onChange={event => setSendText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(); } }} placeholder={sendMode === 'hex' ? uiText("例如 AA 55 01 00", "For example, AA 55 01 00") : uiText("输入要发送的文本，Shift + Enter 换行", "Enter text to send, Shift + Enter line break")} aria-label={uiText("发送内容", "Send Contents")} spellCheck={false} />
          <button className="serial-assistant-primary" disabled={!canSend || !sendText.trim()} onClick={() => void send()}><SerialAssistantIcon name="send" />{uiText("发送", "Transmit")}</button>
        </div>
        <div className="serial-assistant-send-settings">
          <label>{uiText("换行", "Line Break ")}<select value={lineEnding} disabled={sendMode === 'hex'} onChange={event => setLineEnding(event.target.value as typeof lineEnding)} aria-label={uiText("换行方式", "Line Break")}><option value="none">{uiText("不追加", "Do Not Add")}</option><option value="lf">LF</option><option value="cr">CR</option><option value="crlf">CRLF</option></select></label>
          <label>{uiText("间隔", "Interval")}<input type="number" min="50" step="50" value={repeatMs} onChange={event => setRepeatMs(Number(event.target.value))} aria-label={uiText("定时发送间隔", "Time sent interval")} />ms</label>
          <button disabled={!canSend || !sendText.trim() || !Number.isFinite(repeatMs) || repeatMs < 50} onClick={() => setRepeating(value => !value)}><SerialAssistantIcon name="timer" />{repeating ? uiText("停止定时", "Stop Time") : uiText("定时发送", "Send on time")}</button>
        </div>
      </div>
      </div>
      </div>
      <footer className="serial-assistant-status"><span>{connectionStatus}</span><span>RX {formatBytes(rxBytes)}　TX {formatBytes(txBytes)}　{recording ? uiText("● 记录中", "• In the record") : uiText("记录未开始", "Records not started")}</span></footer>
      {(error || notice) && <div className={`serial-assistant-message ${error ? 'error' : ''}`} role={error ? 'alert' : 'status'}>{error || notice}<button onClick={() => { setError(''); setNotice(''); }} aria-label={uiText("关闭提示", "Close Hint")}>×</button></div>}
    </section>
  </div>;
}
