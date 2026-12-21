import { uiText } from '../i18n';

type RouterPorts = { device: string; baud: number; host: string; toolbox_port: number; qgc_port?: number };
export type SimulatorPx4Source = { key: string; id: string; name: string; port: number; enabled: boolean; bidirectional: boolean; fingerprint: string; scoped: boolean };

// Matches FGMavlinkRouter::FleetPort on the board.
export function fleetToolboxPort(port: number, qgcPort: number, instance: number): number {
  const direction = port <= 65535 - 128 - 32 ? 1 : -1;
  const first = port + direction * 128;
  const selected = first + direction * (instance - 1);
  const skipQgc = direction * (qgcPort - first) >= 0 && direction * (selected - qgcPort) >= 0;
  return selected + (skipQgc ? direction : 0);
}

/** The toolbox uses the board service; canvas nodes no longer own forwarding. */
export function simulatorPx4Sources(_nodes: unknown[], config?: RouterPorts, running = true, instance = '01', scoped = false): SimulatorPx4Source[] {
  const basePort = config?.toolbox_port ?? 14553;
  const port = scoped ? fleetToolboxPort(basePort, config?.qgc_port ?? 14550, Number(instance)) : basePort;
  const supported = scoped || instance === '01';
  return [{ key: scoped ? instance : 'simulator-service', id: 'px4-toolbox',
    name: scoped ? uiText('实例 {0} 转发', 'Instance {0} forwarding', instance)
      : uiText('仿真机常驻转发服务', 'Simulator Forwarding Service'),
    port, enabled: running && supported, bidirectional: supported, fingerprint: JSON.stringify(config ?? {toolbox_port: basePort}), scoped }];
}

/** Recover obsolete model selections to the independent service. */
export function selectSimulatorPx4Source(sources: SimulatorPx4Source[], selectedKey = ''): SimulatorPx4Source {
  return sources.find(source => source.key === selectedKey)
    || sources.find(source => source.enabled && ['toolbox', 'px4-toolbox'].includes(source.id))
    || sources.find(source => source.enabled)
    || sources[0];
}

export function simulatorPx4AttachError(port: number, error: unknown): string {
  const message = String(error);
  return /Address already in use|os error (?:98|48|10048)|地址.*(?:使用|占用)/i.test(message)
    ? uiText('UDP {0} 已被占用。QGC 与工具箱需要使用不同端口，请检查工具箱专用端口是否被占用。', 'UDP {0} is in use. QGC and the toolbox need distinct ports. Check whether another application uses the dedicated toolbox port.', port)
    : uiText('等待仿真机转发：{0}', 'Waiting for simulator forwarding: {0}', message);
}
