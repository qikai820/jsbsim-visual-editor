import { uiText } from '../i18n';
import { command, encode, Parser, type Frame, stringAt, view } from './protocol';
import { ToolTransport, type TransportConfig } from './transport';
export type Target = { system: number; component: number };
export class Px4Connection {
  readonly transport = new ToolTransport('px4');
  readonly target: Target;
  private parser = new Parser();
  private listeners = new Set<(frame: Frame) => void>();
  private sequence = 0;
  private timer?: ReturnType<typeof setInterval>;
  private aborter = new AbortController();
  private peer?: string;
  private pinning: Promise<void> = Promise.resolve();
  connected = false;
  lastHeartbeat = 0;
  heartbeatMode?: number;
  heartbeatGeneration = 0;
  bootGeneration = 0;
  bootTimeMs?: number;
  bytewise = true;
  onChange: () => void = () => {};
  onError: (error: string) => void = () => {};
  endpoint = '';
  version = '';
  uid = '';
  constructor(target: Target, readonly expectedHost?: string) {
    this.target = target;
    this.transport.onStatus = (connected, error) => {
      this.connected = connected; if (!connected) { this.lastHeartbeat = 0; this.heartbeatMode = undefined; this.aborter.abort(); if (this.timer) clearInterval(this.timer); this.timer = undefined; }
      if (error) this.onError(error); this.onChange();
    };
    this.transport.onEndpoint = label => { this.endpoint = label; this.onChange(); };
    this.transport.onPacket = (bytes, peer, datagram) => {
      if (this.peer && peer && peer !== this.peer) return;
      const parser = datagram ? new Parser() : this.parser;
      for (const frame of parser.push(bytes)) {
        if (frame.signed) { this.onError('此链路使用 MAVLink 签名；当前工具未配置签名密钥，拒绝处理签名帧'); continue; }
        if (this.expectedHost && peer && peer.slice(0,peer.lastIndexOf(':')) !== this.expectedHost) continue;
        if (target.system === 0) {
          if (frame.id !== 0 || frame.payload[5] !== 12 || frame.component !== 1) continue;
          target.system = frame.system; target.component = frame.component;
        }
        if (frame.system !== target.system || frame.component !== target.component) continue;
        if (frame.id === 0) {
          if (frame.payload[5] !== 12) continue;
          if (!this.peer && peer && datagram) { this.pinning = this.transport.pinPeer(peer); void this.pinning.catch(e => this.onError(String(e))); }
          if (this.lastHeartbeat && Date.now() - this.lastHeartbeat > 2500) this.heartbeatGeneration++;
          this.peer = peer; this.lastHeartbeat = Date.now(); this.heartbeatMode = frame.payload[6]; this.onChange();
        }
        if (!this.lastHeartbeat) continue;
        if (frame.id === 30) {
          const bootTime = view(frame.payload).getUint32(0, true);
          // Ignore small out-of-order samples and the natural uint32 uptime wrap.
          if (this.bootTimeMs !== undefined && bootTime + 1000 < this.bootTimeMs && this.bootTimeMs - bootTime < 0xffff0000) this.bootGeneration++;
          this.bootTimeMs = bootTime;
        }
        if (frame.id === 148) {
          const v = view(frame.payload), flags = v.getBigUint64(0, true), version = v.getUint32(16, true);
          if ((flags & 16n) !== 0n) this.bytewise = true; else if ((flags & 131072n) !== 0n) this.bytewise = false;
          this.version = `${version >>> 24}.${(version >>> 16) & 255}.${(version >>> 8) & 255}`;
          this.uid = v.getBigUint64(8, true).toString(16); this.onChange();
        }
        this.listeners.forEach(fn => fn(frame));
      }
    };
  }
  get alive() { return this.connected && this.lastHeartbeat > Date.now() - 5000; }
  get armed() { return this.alive && this.heartbeatMode !== undefined ? !!(this.heartbeatMode & 128) : undefined; }
  get hilEnabled() { return this.alive && this.heartbeatMode !== undefined ? !!(this.heartbeatMode & 32) : undefined; }
  get signal() { return this.aborter.signal; }
  // A heartbeat can arrive before the native worker acknowledges its UDP
  // reply target. Native operations must wait for that same pin as send().
  get ready(): Promise<void> { return this.pinning; }
  subscribe = (fn: (frame: Frame) => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  async open(config: TransportConfig) {
    this.aborter = new AbortController(); this.parser.reset(); this.peer = undefined; this.pinning = Promise.resolve(); this.lastHeartbeat = 0; this.heartbeatMode = undefined; this.bootTimeMs = undefined;
    await this.transport.open(config);
    if (this.signal.aborted) throw Error(uiText("连接已断开", "Connection disconnected"));
    this.timer = setInterval(() => {
      if (!this.lastHeartbeat && config.network?.mode === 'udp' && !config.network.host) { this.onChange(); return; }
      const p = new Uint8Array([0, 0, 0, 0, 6, 8, 0, 4, 3]);
      void this.send(0, p).catch(e => this.onError(String(e))); this.onChange();
    }, 1000);
  }
  async send(id: number, payload: Uint8Array, beforeSend?: () => void) {
    await this.pinning;
    beforeSend?.();
    await this.transport.write(encode(id, payload, this.sequence++));
  }
  async requestMessage(id: number) { await this.send(76, command(this.target, 512, [id])); }
  wait(predicate: (frame: Frame) => boolean, timeout: number, signal?: AbortSignal): Promise<Frame> {
    return new Promise((resolve, reject) => {
      if (this.signal.aborted || signal?.aborted) { reject(Error(uiText("操作已取消或连接已断开", "Operation canceled or connection disconnected"))); return; }
      let timer: ReturnType<typeof setTimeout>;
      const clean = () => { unsubscribe(); clearTimeout(timer); this.signal.removeEventListener('abort', abort); signal?.removeEventListener('abort', abort); };
      const abort = () => { clean(); reject(Error(uiText("操作已取消或连接已断开", "Operation canceled or connection disconnected"))); };
      const unsubscribe = this.subscribe(frame => { if (predicate(frame)) { clean(); resolve(frame); } });
      timer = setTimeout(() => { clean(); reject(Error(uiText("等待飞控响应超时", "Waiting for flight response time out."))); }, timeout);
      this.signal.addEventListener('abort', abort, { once: true }); signal?.addEventListener('abort', abort, { once: true });
    });
  }
  async close() {
    if (this.timer) clearInterval(this.timer); this.timer = undefined; this.aborter.abort(); this.lastHeartbeat = 0; this.connected = false;
    await this.transport.close(); this.onChange();
  }
}
export function aborted(...signals: Array<AbortSignal | undefined>) { if (signals.some(s => s?.aborted)) throw Error(uiText("操作已取消或连接已断开", "Operation canceled or connection disconnected")); }
export function delay(ms: number, ...signals: Array<AbortSignal | undefined>): Promise<void> {
  return new Promise((resolve, reject) => {
    try { aborted(...signals); } catch (e) { reject(e); return; }
    const cleanup = () => { signals.forEach(s => s?.removeEventListener('abort', abort)); clearTimeout(timer); };
    const abort = () => { cleanup(); reject(Error(uiText("操作已取消或连接已断开", "Operation canceled or connection disconnected"))); };
    const timer = setTimeout(() => { cleanup(); resolve(); }, ms); signals.forEach(s => s?.addEventListener('abort', abort, { once: true }));
  });
}
export class FtpReader {
  // PX4 caches replies by sequence, so a new reader must not restart at zero.
  private static sequence = Math.floor(Math.random() * 32768) * 2;
  constructor(private connection: Px4Connection) {}
  private async request(opcode: number, session: number, offset: number, data: Uint8Array, size: number, signal?: AbortSignal) {
    const seq = FtpReader.sequence; FtpReader.sequence = (FtpReader.sequence + 2) & 65535;
    const p = new Uint8Array(254), v = view(p); p[1] = this.connection.target.system; p[2] = this.connection.target.component;
    v.setUint16(3, seq, true); p[5] = session; p[6] = opcode; p[7] = size; v.setUint32(11, offset, true); p.set(data, 15);
    for (let attempt = 0; attempt < 4; attempt++) {
      aborted(this.connection.signal, signal);
      const waiting = this.connection.wait(f => f.id === 110 && (f.payload[1] === 254 || f.payload[1] === 0) && (f.payload[2] === 190 || f.payload[2] === 0) && view(f.payload).getUint16(3, true) === ((seq + 1) & 65535) && f.payload[8] === opcode && (opcode === 4 || f.payload[5] === session) && (opcode !== 5 || view(f.payload).getUint32(11, true) === offset), 1000, signal);
      // Attach a rejection handler before writing: a failed transport must not leave an unobserved waiter.
      void waiting.catch(() => {});
      await this.connection.send(110, p);
      let response: Frame;
      try { response = await waiting; } catch (e) { if (attempt === 3 || signal?.aborted || this.connection.signal.aborted) throw e; continue; }
      if (response.payload[6] === 129) {
        const code = response.payload[15];
        throw Error(uiText("飞控 FTP {0}（错误码 {1}）", "Flight control FTP {0} (microcode {1})", code === 10 ? '文件或目录不存在' : '拒绝请求', code));
      }
      if (response.payload[6] !== 128 || response.payload[7] > 239) throw Error(uiText("飞控 FTP 响应无效", "Flight Control FTP response invalid"));
      return response.payload;
    }
    throw Error(uiText("飞控 FTP 无响应", "Flight Control FTP no response"));
  }
  async read(uri: string, signal?: AbortSignal): Promise<Uint8Array> {
    // PX4's first path segment (e.g. etc/) is a device directory, not a hostname.
    const match = uri.match(/^mftp:\/\/(.+)$/); if (!match) throw Error(uiText("无效的 MAVLink FTP URI", "Invalid MAVLink FTP URI"));
    const path = new TextEncoder().encode(decodeURIComponent(match[1]) + '\0'); if (path.length > 239) throw Error(uiText("元数据路径过长", "The metadata path is too long"));
    let opened: Uint8Array;
    try { opened = await this.request(4, 0, 0, path, path.length, signal); }
    catch (error) { throw Error(uiText("无法打开飞控元数据 {0}：{1}", "Could not open flight metadata {0}: {1}", uri, error instanceof Error ? error.message : String(error))); }
    const session = opened[5];
    try {
      const length = view(opened).getUint32(15, true); if (opened[7] < 4 || length > 16 * 1024 * 1024) throw Error(uiText("元数据文件过大或响应无效", "The metadata file is too large or the response is invalid"));
      const file = new Uint8Array(length); let offset = 0;
      while (offset < length) {
        const response = await this.request(5, session, offset, new Uint8Array(), Math.min(239, length - offset), signal), n = response[7];
        if (!n || n > length - offset) throw Error(uiText("元数据传输提前结束", "The transfer of metadata ends early.")); file.set(response.subarray(15, 15 + n), offset); offset += n;
      }
      return file;
    } finally { await this.request(1, session, 0, new Uint8Array(), 0).catch(() => {}); }
  }
}
export const frameUri = (f: Frame) => f.id === 397 ? stringAt(f.payload, 8, 100) : stringAt(f.payload, 12, 100);
