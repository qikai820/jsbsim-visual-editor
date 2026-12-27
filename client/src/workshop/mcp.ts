import { checkAssembly, modelName, mountLabels, type WorkshopAssembly } from './assembly';
import { compileAssembly } from './compile';
import { fromLegacy } from './construction';
import { defaultFrame } from './structure';
import { targetOrigin, workshopOrigin } from './toolbar';
import type { modelSync } from './sync';
import { checkW6 } from './w6/model';
import { checkVoliro, fields, type Field, type VoliroAssembly } from './voliro/model';

export type WorkshopMcpRequest =
  | { name: 'upper_workshop_open' | 'upper_workshop_get'; arguments: Record<string, never> }
  | { name: 'upper_workshop_list_parts'; arguments: { query?: string; kind?: string; offset?: number; limit?: number } }
  | { name: 'upper_workshop_compile'; arguments: { assembly?: WorkshopAssembly; includeFiles?: boolean } }
  | { name: 'upper_workshop_apply'; arguments: { assembly: WorkshopAssembly; revision: string } }
  | { name: 'upper_workshop_publish'; arguments: { revision: string } };

export type WorkshopMcpHandler = (id: number, request: WorkshopMcpRequest) => Promise<unknown>;

// Probe until the lazy frame is ready, then deliver the actual request once.
export function requestWorkshopFrame(
  frameWindow: () => Window | null | undefined,
  id: number,
  request: WorkshopMcpRequest,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let sent = false;
    const expiresAt = Date.now() + 20_000;
    function cleanup() {
      clearInterval(probing);
      clearTimeout(deadline);
      window.removeEventListener('message', receive);
    }
    function receive(event: MessageEvent) {
      const source = frameWindow();
      if (!source) return;
      if (event.source !== source || !workshopOrigin(event.origin) || !event.data) return;
      if (event.data.type === 'workshop.mcpReady' && !sent && Date.now() < expiresAt) {
        sent = true;
        clearInterval(probing);
        source.postMessage({ type: 'workshop.mcpRequest', id, request, expiresAt }, targetOrigin);
      } else if (event.data.type === 'workshop.mcpResult' && event.data.id === id && sent) {
        cleanup();
        if (event.data.error) reject(Error(event.data.error));
        else resolve(event.data.result);
      }
    }
    const probe = () => frameWindow()?.postMessage({ type: 'workshop.mcpProbe', id }, targetOrigin);
    const probing = window.setInterval(probe, 150);
    const deadline = window.setTimeout(() => {
      cleanup();
      reject(Error(sent ? '装配中心未及时回复，请重新读取装配和同步状态' : '装配中心未就绪'));
    }, 20_000);
    window.addEventListener('message', receive);
    probe();
  });
}

function prepare(assembly: WorkshopAssembly): WorkshopAssembly {
  if ('kind' in assembly) {
    if (assembly.kind === 'w6') {
      checkW6(assembly);
      return { kind: 'w6', installed: assembly.installed, additions: assembly.additions, legMm: assembly.legMm };
    }
    checkVoliro(assembly);
    const parameters = {} as VoliroAssembly['parameters'];
    for (const key of Object.keys(fields) as Field[]) parameters[key] = assembly.parameters[key];
    return { kind: 'voliro_t', parameters, installed: assembly.installed, additions: assembly.additions };
  }
  checkAssembly(assembly);
  const booms = assembly.booms ?? defaultFrame();
  const frame = assembly.frame ?? fromLegacy(assembly.gear, booms, assembly.offsets);
  return {
    prop: assembly.prop, upperMm: assembly.upperMm, joints: assembly.joints,
    standalone: assembly.standalone, booms, frame: { bench: frame.bench, items: frame.items, poses: frame.poses, plates: frame.plates },
    offsets: frame.poses.slice(0, mountLabels.length).map(pose => pose.position),
  };
}

type PartsQuery = Extract<WorkshopMcpRequest, { name: 'upper_workshop_list_parts' }>['arguments'];

export function partPage<T>(parts: T[], { offset = 0, limit = 20 }: PartsQuery) {
  return { parts: parts.slice(offset, offset + limit), total: parts.length, offset, limit };
}

export function serveWorkshopMcp<T extends WorkshopAssembly>({
  current, replace, busy, parts, details, sync, signal,
}: {
  signal: AbortSignal;
  current: () => T;
  replace: (assembly: T) => void;
  busy: () => boolean;
  parts: (query: PartsQuery) => unknown;
  details: () => object;
  sync: ReturnType<typeof modelSync>;
}) {
  const instance = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  let previous = '';
  let version = 0;
  function read() {
    const assembly = current();
    const data = JSON.stringify(assembly);
    if (data !== previous) {
      previous = data;
      version++;
    }
    const { revision, ...syncStatus } = sync.state();
    return { model: modelName(assembly), assembly, revision: instance + '-' + revision + '-' + version, sync: syncStatus, ...details() };
  }
  function execute(request: WorkshopMcpRequest) {
    if (request.name === 'upper_workshop_list_parts') return parts(request.arguments);
    if (request.name === 'upper_workshop_open' || request.name === 'upper_workshop_get') return read();
    if (request.name === 'upper_workshop_compile') {
      const assembly = prepare(request.arguments.assembly ?? current());
      const files = compileAssembly(assembly);
      const { assembly: _input, ...report } = JSON.parse(files['assembly.json']);
      return { model: modelName(assembly), report, paths: Object.keys(files), ...(request.arguments.includeFiles && { files }) };
    }
    if (request.name !== 'upper_workshop_apply' && request.name !== 'upper_workshop_publish') throw Error('未知装配请求');
    if (busy()) throw Error('请先结束拖动或关闭装配对话框');
    if (request.arguments.revision !== read().revision) throw Error('装配版本已变化，请重新读取装配');
    if (request.name === 'upper_workshop_publish') {
      const assembly = current();
      const { revision } = request.arguments;
      return sync.publish(assembly).then(message => ({ model: modelName(assembly), revision, message }));
    }
    const assembly = prepare(request.arguments.assembly);
    const active = current();
    if (modelName(assembly) !== modelName(active)) throw Error('请先在装配中心切换到对应项目');
    const files = compileAssembly(assembly);
    const encoder = new TextEncoder();
    for (const [path, body] of Object.entries(files)) {
      if (encoder.encode(body).length > (path === 'assembly.json' ? 768 : 512) * 1024) {
        throw Error('生成文件超出本地模型库限制：' + path);
      }
    }
    replace(assembly as T);
    return read();
  }

  window.addEventListener('message', async event => {
    if (parent === window || event.source !== parent || !workshopOrigin(event.origin)) return;
    const { type, id, request, expiresAt } = event.data ?? {};
    if (type === 'workshop.mcpProbe') {
      parent.postMessage({ type: 'workshop.mcpReady', id }, targetOrigin);
    } else if (type === 'workshop.mcpRequest') {
      try {
        if (!(Date.now() < expiresAt)) throw Error('装配请求已过期');
        const result = await execute(request);
        parent.postMessage({ type: 'workshop.mcpResult', id, result }, targetOrigin);
      } catch (error) {
        parent.postMessage({ type: 'workshop.mcpResult', id, error: String(error) }, targetOrigin);
      }
    }
  }, { signal });
  if (parent !== window) parent.postMessage({ type: 'workshop.mcpReady' }, targetOrigin);
}
