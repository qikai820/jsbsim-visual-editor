import { uiText } from '../i18n';
import { delay, type Px4Connection } from './connection';
import type { ControlOutcome, ControlProgress } from './flightControl';
import type { Px4Shell } from './shell';
import { readFlightControllerUid, waitForFlightControllerRestart, type FlightControllerRebootOptions } from './simulation';

const ETH_CONFIG_READ = 'netman show -i eth0';
const ETH_CONFIG_UPDATE = 'netman update -i eth0';
const ETH_STATUS = 'ifconfig eth0';
const CONFIG_PATH = '/fs/microsd/net.cfg';

type Options = FlightControllerRebootOptions & {
  link: Px4Connection;
  shell: Px4Shell;
  getShell: () => Px4Shell | null;
  assertTarget: () => void;
  commandProgress: ControlProgress;
};

const CONFIG_KEYS = ['DEVICE', 'BOOTPROTO', 'IPADDR', 'NETMASK', 'ROUTER', 'DNS'] as const;
type NetworkConfig = Record<typeof CONFIG_KEYS[number], string>;

function ipv4Number(value: string) {
  const octets = value.split('.');
  if (octets.length !== 4 || octets.some(octet => !/^(0|[1-9]\d{0,2})$/.test(octet) || Number(octet) > 255)) return undefined;
  return octets.reduce((address, octet) => address * 256 + Number(octet), 0);
}

export function validUnicastIp(value: string, allowLoopback = false) {
  const address = ipv4Number(value);
  if (address === undefined) return false;
  const firstOctet = address >>> 24;
  return firstOctet > 0 && firstOctet < 224 && (allowLoopback || firstOctet !== 127);
}

export function flightControllerIpPlan(address: string, stagingId: string) {
  if (!validUnicastIp(address) || !/^[0-9a-f]{8}$/.test(stagingId)) {
    throw Error(uiText('飞控 IPv4 更新配置无效。', 'Invalid PX4 IPv4 update configuration.'));
  }
  const temporary = '/fs/microsd/.ip-' + stagingId;
  const protocol = 'BOOTPROTO=static';
  const ip = `IPADDR=${address}`;
  return {
    stagedContents: `${protocol}\n${ip}`,
    commands: {
      readConfig: ETH_CONFIG_READ,
      readStatus: ETH_STATUS,
      stageProtocol: `echo ${protocol} > ${temporary}`,
      stageAddress: `echo ${ip} >> ${temporary}`,
      readStaged: `cat ${temporary}`,
      checkPending: `test ! -e ${CONFIG_PATH}`,
      publish: `mv ${temporary} ${CONFIG_PATH}`,
      apply: ETH_CONFIG_UPDATE,
      verifyConfig: ETH_CONFIG_READ,
      verifyStatus: ETH_STATUS,
    },
    cleanup: `rm ${temporary}`,
  };
}

function parseNetworkConfig(output: string): NetworkConfig {
  const fields = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const match = line.trim().match(/^([A-Z]+)=(\S+)$/);
    if (!match) continue;
    if (fields.has(match[1])) throw Error(uiText('飞控网口配置有重复字段。', 'PX4 returned duplicate network settings.'));
    fields.set(match[1], match[2]);
  }
  if (fields.get('DEVICE') !== 'eth0' || !/^(static|dhcp|fallback)$/.test(fields.get('BOOTPROTO') ?? '')
    || CONFIG_KEYS.slice(2).some(key => ipv4Number(fields.get(key) ?? '') === undefined)) {
    throw Error(uiText('无法读取飞控 eth0 的完整 netman 配置。', 'Could not read the full netman configuration for PX4 eth0.'));
  }
  return Object.fromEntries(CONFIG_KEYS.map(key => [key, fields.get(key)!])) as NetworkConfig;
}

function activeAddress(output: string) {
  let interfaceName = '';
  for (const line of output.split(/\r?\n/)) {
    const header = line.match(/^\s*(\S+)\s+Link encap:/);
    if (header) interfaceName = header[1];
    if (interfaceName !== 'eth0') continue;
    const address = line.match(/\b(?:inet |IP)addr:\s*([\d.]+)\b/)?.[1];
    if (address && ipv4Number(address) !== undefined) return address;
  }
}

export async function updateFlightControllerIp(address: string, stagingId: string, options: Options): Promise<ControlOutcome> {
  const { commands, stagedContents, cleanup } = flightControllerIpPlan(address, stagingId);
  const requested = ipv4Number(address)!;
  const { link, shell, signal, assertTarget, commandProgress } = options;
  let staged = false, publishing = false, applying = false;
  const issue = (terminal: Px4Shell, command: string, check: () => void, onSend?: () => void) => {
    check();
    commandProgress(command);
    return terminal.runCommand(command, 10000, signal, () => {
      check();
      onSend?.();
    }).then(reply => {
      commandProgress(command, reply);
      return reply;
    });
  };
  const outputOf = (reply: Awaited<ReturnType<Px4Shell['runCommand']>>) => {
    if (!reply.succeeded || reply.truncated) {
      throw Error(uiText('飞控命令失败或回显不完整（{0}）。', 'PX4 command failed or returned incomplete output ({0}).', reply.command));
    }
    return reply.output;
  };
  const read = async (command: string, onSend?: () => void) => {
    const reply = await issue(shell, command, assertTarget, onSend);
    assertTarget();
    return outputOf(reply);
  };
  const confirmed = (alreadySet = false): ControlOutcome => ({
    state: 'done',
    message: alreadySet
      ? uiText('飞控 eth0 已使用静态 IP {0}。', 'PX4 eth0 already uses static IP {0}.', address)
      : uiText('飞控 eth0 已保存并启用静态 IP {0}。', 'Static IP {0} was saved and verified on PX4 eth0.', address),
  });

  try {
    const previous = parseNetworkConfig(await read(commands.readConfig));
    const currentAddress = activeAddress(await read(commands.readStatus));
    if (!currentAddress) throw Error(uiText('飞控未返回 eth0 的运行状态。', 'PX4 did not report the running state of eth0.'));
    if (previous.BOOTPROTO === 'static' && previous.IPADDR === address && currentAddress === address) return confirmed(true);

    const hostBits = (~ipv4Number(previous.NETMASK)!) >>> 0;
    const host = (requested & hostBits) >>> 0;
    if (hostBits > 1 && (host === 0 || host === hostBits)) {
      throw Error(uiText('该地址是当前掩码下的网络或广播地址。', 'This is the network or broadcast address under the current netmask.'));
    }

    const uid = await readFlightControllerUid(link, signal);
    staged = true;
    await read(commands.stageProtocol);
    await read(commands.stageAddress);
    if ((await read(commands.readStaged)).trim().replace(/\r\n/g, '\n') !== stagedContents) {
      throw Error(uiText('临时网口配置回读不符。', 'The staged PX4 network settings did not match on readback.'));
    }
    const vacant = await issue(shell, commands.checkPending, assertTarget);
    assertTarget();
    if (!vacant.succeeded || vacant.truncated || vacant.output.trim()) {
      throw Error(uiText('飞控 SD 卡已有待应用的 net.cfg，或无法检查该文件。', 'A pending net.cfg exists on the PX4 SD card or the file could not be checked.'));
    }
    await read(commands.publish, () => { publishing = true; });

    await waitForFlightControllerRestart(options, link, uid, async () => {
      const reply = await issue(shell, commands.apply, assertTarget, () => { applying = true; }).catch(error => {
        if (!applying || signal.aborted) throw error;
        // netman reboots PX4 before the shell can return its command status.
        return undefined;
      });
      if (reply) outputOf(reply);
      return !!reply;
    }, async current => {
      const terminal = options.getShell();
      if (!terminal) throw Error(uiText('重连后飞控 NSH 尚未就绪。', 'PX4 NSH was unavailable after reconnecting.'));
      const check = () => {
        if (options.getLink() !== current || options.getShell() !== terminal || signal.aborted
          || !current.alive || Date.now() - current.lastHeartbeat > 2500 || current.armed !== false) {
          throw Error(uiText('回读时飞控连接或上锁状态变化。', 'The PX4 connection or disarmed state changed during readback.'));
        }
      };
      check();
      if (terminal === shell) await terminal.close(false);
      const stored = outputOf(await issue(terminal, commands.verifyConfig, check));
      const actual = parseNetworkConfig(stored);
      const expected = { ...previous, BOOTPROTO: 'static', IPADDR: address };
      if (!CONFIG_KEYS.every(key => expected[key] === actual[key])) {
        throw Error(uiText('重连后飞控保存的网口配置与预期不符。', 'The saved PX4 network settings did not match after reconnecting.'));
      }
      for (let attempt = 0; attempt < 5; attempt++) {
        if (attempt) await delay(500, signal);
        const status = outputOf(await issue(terminal, commands.verifyStatus, check));
        check();
        if (activeAddress(status) === address) return;
      }
      throw Error(uiText('飞控已保存 {0}，eth0 运行地址尚未确认。', 'PX4 saved {0}. The active eth0 address is still unconfirmed.', address));
    });
    return confirmed();
  } catch (error) {
    if (staged && !publishing) await read(cleanup).catch(() => {});
    const detail = error instanceof Error ? error.message : String(error);
    if (publishing && !applying) {
      return { state: 'unconfirmed', message: uiText('{0} 飞控 SD 卡可能留有待应用的 net.cfg。', '{0} A pending net.cfg may remain on the PX4 SD card.', detail) };
    }
    return { state: publishing ? 'unconfirmed' : 'failed', message: detail };
  }
}
