import { validateNshRequest } from '../flight-test/mcpNsh';
import { uiText } from '../i18n';
import { delay } from './connection';
import { flightControllerIpPlan, validUnicastIp } from './flightControllerIp';
import type { Px4Shell } from './shell';

export type FlightControlAction =
  | { kind: 'mavlink'; listen: number; host: string; peer: number }
  | { kind: 'ekf2' }
  | { kind: 'ipv4'; address: string; stagingId: string }
  | { kind: 'custom'; commands: string[] };

export type ControlReply = Awaited<ReturnType<Px4Shell['runCommand']>>;
export type ControlProgress = (command: string, reply?: ControlReply) => void;
export type ControlOutcome = { state: 'done' | 'failed' | 'unconfirmed'; message: string };
type NshFlightControlAction = Exclude<FlightControlAction, { kind: 'ipv4' }>;

const MAVLINK_STATUS = 'mavlink status';
const EKF2_STATUS = 'ekf2 status';
const EKF2_STOP = 'ekf2 stop';
const EKF2_START = 'ekf2 start';

export function validControlPort(value: string) {
  return /^\d{1,5}$/.test(value) && Number(value) >= 1 && Number(value) <= 65535;
}

export function validControlHost(value: string) {
  return validUnicastIp(value, true);
}

export function controlCommands(action: FlightControlAction): string[] {
  switch (action.kind) {
    case 'mavlink':
      if (!validControlHost(action.host) || !validControlPort(String(action.listen)) || !validControlPort(String(action.peer))) {
        throw Error(uiText('请填写有效的 IPv4 地址和 UDP 端口（1～65535）。', 'Enter a valid IPv4 address and UDP ports (1–65535).'));
      }
      return [MAVLINK_STATUS, `mavlink start -u ${action.listen} -t ${action.host} -o ${action.peer} -r 100000`, MAVLINK_STATUS];
    case 'ekf2':
      return [EKF2_STATUS, EKF2_STOP, EKF2_STATUS, EKF2_START, EKF2_STATUS];
    case 'ipv4':
      return Object.values(flightControllerIpPlan(action.address, action.stagingId).commands);
    case 'custom':
      if (!action.commands.length) throw Error(uiText('至少添加一条 NSH 命令。', 'Add at least one NSH command.'));
      return action.commands.map(command => validateNshRequest({ command }).command);
  }
}

function mavlinkPorts(output: string) {
  if (!/^\s*instance #\d+:/im.test(output)) return;
  return new Map(Array.from(output.matchAll(/^\s*transport protocol:\s*UDP\s*\((\d+),\s*remote port:\s*(\d+)\)/gim),
    ([, local, remote]) => [Number(local), Number(remote)]));
}

function ekf2Instances(output: string) {
  const matches = [...output.matchAll(/^\s*ekf2:(\d+)\s+EKF dt:/gim)];
  return matches.length ? new Set(matches.map(([, id]) => id)).size : undefined;
}

export async function executeFlightControl(
  action: NshFlightControlAction,
  execute: (command: string) => Promise<ControlReply>,
  progress: ControlProgress,
  signal: AbortSignal,
): Promise<ControlOutcome> {
  const commands = controlCommands(action);
  let changed = false;
  const send = async (command: string, changesState = false) => {
    progress(command);
    changed ||= changesState;
    const reply = await execute(command);
    progress(command, reply);
    if (!reply.succeeded) throw Error(uiText('飞控返回命令失败：{0}', 'PX4 reported command failure: {0}', command));
    if (reply.truncated && action.kind !== 'custom') {
      throw Error(uiText('NSH 回显不完整，无法核验：{0}', 'Incomplete NSH output, unable to verify: {0}', command));
    }
    return reply.output;
  };
  // Only repeat readbacks. A missing reply must not replay a mutating command.
  const waitForStatus = async (command: string, matches: (output: string) => boolean) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await delay(250, signal);
      if (matches(await send(command))) return true;
    }
    return false;
  };
  try {
    if (action.kind === 'mavlink') {
      const ports = mavlinkPorts(await send(commands[0]));
      if (!ports) return { state: 'failed', message: uiText('无法识别 MAVLink 实例列表，未添加端口。', 'Could not read the MAVLink instance list. No port was added.') };
      const existing = ports.get(action.listen);
      if (existing !== undefined) {
        if (existing !== action.peer) return { state: 'failed', message: uiText('UDP {0} 已被 MAVLink 使用，当前回传端口为 {1}。', 'MAVLink already uses UDP {0} with remote port {1}.', action.listen, existing) };
        return { state: 'done', message: uiText('UDP {0} 已监听，保留原有实例。对端 IP 和 HIL 收包待核验。', 'UDP {0} was already listening. The existing instance was kept. Peer IP and HIL reception are unverified.', action.listen) };
      }
      await send(commands[1], true);
      if (!await waitForStatus(commands[2], output => mavlinkPorts(output)?.get(action.listen) === action.peer)) {
        return { state: 'unconfirmed', message: uiText('未能回读确认 UDP {0} 的监听端口和回传端口。', 'Could not verify the listener and remote port for UDP {0}.', action.listen) };
      }
      return { state: 'done', message: uiText('UDP {0} 已监听。HIL 收包待核验。', 'UDP {0} is listening. HIL reception is unverified.', action.listen) };
    }
    if (action.kind === 'ekf2') {
      const before = ekf2Instances(await send(commands[0]));
      if (!before) return { state: 'failed', message: uiText('未识别到正在运行的 EKF2 实例，未执行重启。', 'No running EKF2 instance was identified. Restart was not executed.') };
      await send(commands[1], true);
      if (!await waitForStatus(commands[2], output => !output.trim() || /^\s*(?:WARN\s+\[ekf2\]\s+)?(?:ekf2\s+(?:is\s+)?)?not running\.?\s*$/i.test(output))) {
        return { state: 'unconfirmed', message: uiText('未确认 EKF2 已退出，未发送启动命令。', 'EKF2 exit was not confirmed. The start command was not sent.') };
      }
      await send(commands[3], true);
      if (!await waitForStatus(commands[4], output => (ekf2Instances(output) ?? 0) >= before)) {
        return { state: 'unconfirmed', message: uiText('未能回读确认 EKF2 实例全部重新运行。', 'Could not verify that all EKF2 instances are running again.') };
      }
      return { state: 'done', message: uiText('EKF2 已重新运行。估计器健康状态待核验。', 'EKF2 is running again. Estimator health is unverified.') };
    }
    for (const command of commands) await send(command, true);
    return { state: 'done', message: uiText('{0} 条 NSH 命令已完成。', 'Completed {0} NSH commands.', commands.length) };
  } catch (error) {
    return { state: changed ? 'unconfirmed' : 'failed', message: error instanceof Error ? error.message : String(error) };
  }
}
