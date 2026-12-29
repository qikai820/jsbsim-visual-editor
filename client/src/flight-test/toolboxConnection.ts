export type ToolboxConnectionCommand = {
  action: 'connect-px4' | 'disconnect-px4' | 'reboot-px4';
  instanceId: string;
  simulator: string;
  sessionId?: number;
  hardwareUid?: string;
  timeoutMs?: number;
  startRouter?: boolean;
};
export type ToolboxConnectionResult = {
  instanceId: string;
  simulator: string;
  sessionId: number | null;
  connected: boolean;
};
type Handler = (request: ToolboxConnectionCommand) => Promise<ToolboxConnectionResult>;
let owner: Handler | undefined;
let remote: Handler | undefined;

export function installToolboxConnection(handler: Handler) {
  owner = handler;
  return () => { if (owner === handler) owner = undefined; };
}
export function setRemoteToolboxConnection(handler?: Handler) { remote = handler; }
export function toolboxConnectionAvailable() { return !!(owner || remote); }
export function runToolboxConnection(request: ToolboxConnectionCommand) {
  if (!owner) throw Error('PX4 工具箱连接处理器未就绪');
  return owner(request);
}
export function requestToolboxConnection(request: ToolboxConnectionCommand) {
  return remote ? remote(request) : runToolboxConnection(request);
}
