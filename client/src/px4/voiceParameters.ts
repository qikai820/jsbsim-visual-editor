import { checkHilScope, type HilScope } from '../flight-test/hilScope';
import { uiText } from '../i18n';
import { aborted, type Px4Connection } from './connection';
import { validateParameterEdit, type MetadataCatalog } from './metadata';
import { readParameter, writeParameter, type Parameter } from './services';

export type Px4VoiceParameterRequest = (
  | { kind: 'read'; instance: string; name?: string }
  | { kind: 'prepare'; instance: string; name?: string; value: number }
  | { kind: 'commit'; instance: string; previewId: string }) & { expectedHil?: HilScope };

type ParameterResult = { name: string; value: number; type: number; target: string; units?: string; rebootRequired?: boolean };
export type Px4VoiceParameterPreview = ParameterResult & { kind: 'preview'; previewId: string; expiresAt: number; next: number };
export type Px4VoiceParameterResult = Px4VoiceParameterPreview | (ParameterResult & { kind: 'read' | 'written' });
type Handler = (request: Px4VoiceParameterRequest) => Promise<Px4VoiceParameterResult>;
type OwnerContext = {
  link: Px4Connection | null;
  instance: string;
  source: string;
  sourceIdentity: string;
  bidirectional: boolean;
  catalog?: MetadataCatalog;
  blocked: boolean;
  selectedParameter: string;
};

let owner: Handler | undefined;
let remote: Handler | undefined;
export function registerPx4VoiceParameterOwner(handler: Handler) {
  owner = handler;
  return () => { if (owner === handler) owner = undefined; };
}
export function setRemotePx4VoiceParameters(handler?: Handler) { remote = handler; }
export async function runOwnerPx4VoiceParameter(request: Px4VoiceParameterRequest) {
  if (!owner) throw Error(uiText("请先打开 PX4 工具箱并连接飞控", "Please open the PX4 toolbox and connect to flight control"));
  return owner(request);
}
export async function requestPx4VoiceParameter(request: Px4VoiceParameterRequest) {
  return owner ? runOwnerPx4VoiceParameter(request) : remote ? remote(request) : runOwnerPx4VoiceParameter(request);
}

const fingerprint = (context: OwnerContext, link: Px4Connection) => JSON.stringify([
  context.instance, context.sourceIdentity, link.expectedHost, link.transport.sessionId,
  link.target.system, link.target.component, link.heartbeatGeneration, link.bootGeneration, link.uid, link.version, link.bytewise,
]);
const matchedMetadata = (context: OwnerContext, name: string) =>
  context.catalog?.source.matched ? context.catalog.get(name) : undefined;

export function createPx4VoiceParameterHandler(
  getContext: () => OwnerContext,
  run: <T>(kind: string, task: (signal: AbortSignal) => Promise<T>) => Promise<T>,
  observe: (link: Px4Connection, parameter: Parameter) => void,
): Handler {
  let pending: { preview: Px4VoiceParameterPreview; link: Px4Connection; fingerprint: string; fromSelection: boolean } | undefined;

  return async request => {
    if (!request || !['read', 'prepare', 'commit'].includes(request.kind) ||
        typeof request.instance !== 'string' || !/^\d{1,3}$/.test(request.instance))
      throw Error(uiText("无效的 PX4 参数请求", "Invalid PX4 argument request"));
    const validName = (name: string) => typeof name === 'string' && /^[A-Z0-9_]{1,16}$/.test(name);
    if (request.kind !== 'commit' && request.name !== undefined && !validName(request.name)) throw Error(uiText("无效的 PX4 参数名称", "Invalid PX4 parameter name"));
    if (request.kind === 'prepare' && !Number.isFinite(request.value)) throw Error(uiText("请输入有效数值", "Please enter a valid value"));
    if (request.kind === 'commit' && typeof request.previewId !== 'string') throw Error(uiText("无效的 PX4 参数预览", "Invalid PX4 Parameter Preview"));

    return run('voice-parameter', async signal => {
      const checkContext = (writing: boolean) => {
        aborted(signal);
        const context = getContext(), link = context.link;
        if (context.blocked) throw Error(uiText("其他飞控操作进行中，请等待完成", "Other flight operations in progress, please wait for completion."));
        if (Number(context.instance) !== Number(request.instance)) throw Error(uiText("工具箱正在切换实例，请重新查询", "The toolbox is changing the example. Please re-examine."));
        if (!context.bidirectional || !link?.alive || link.transport.sessionId === null)
          throw Error(uiText("请先连接双向 PX4 工具箱并等待新鲜心跳", "Please connect to the PX4 toolbox and wait for a fresh heartbeat"));
        if (request.expectedHil) checkHilScope(request.expectedHil, context.instance, link);
        if (writing && link.armed !== false) throw Error(uiText("语音写入需要确认飞控已上锁", "Voice writing requires confirmation that the flight is locked."));
        return { context, link, identity: fingerprint(context, link) };
      };
      const describe = (context: OwnerContext, link: Px4Connection, parameter: Parameter): ParameterResult => {
        const meta = matchedMetadata(context, parameter.name);
        const target = [`实例 ${context.instance}`, link.expectedHost || context.source,
          `SYS ${link.target.system} / COMP ${link.target.component}`, link.uid && link.uid !== '0' && `UID ${link.uid}`].filter(Boolean).join(' · ');
        return { name: parameter.name, value: parameter.value, type: parameter.type, target, units: meta?.units, rebootRequired: meta?.rebootRequired };
      };
      if (request.kind === 'commit') {
        const prepared = pending;
        if (!prepared || request.previewId !== prepared.preview.previewId) throw Error(uiText("PX4 参数预览已失效，请重新解析", "The PX4 parameter preview is not working, please resolve"));
        pending = undefined;
        const { link, preview } = prepared;
        const recheck = () => {
          if (Date.now() >= preview.expiresAt) throw Error(uiText("PX4 参数预览已过期，请重新解析", "The PX4 parameter preview is expired, please resolve"));
          const current = checkContext(true);
          if (current.link !== link || current.identity !== prepared.fingerprint)
            throw Error(uiText("目标飞控或连接已变化，请重新解析", "Target flight control or connection has changed, please re-analyze"));
          if (prepared.fromSelection && current.context.selectedParameter !== preview.name)
            throw Error(uiText("工具箱所选参数已变化，请重新解析", "The selected parameters for the toolbox have changed, please re-describe"));
          return current.context;
        };
        recheck();
        const original = await readParameter(link, preview.name, signal);
        recheck();
        observe(link, original);
        if (original.value !== preview.value || original.type !== preview.type)
          throw Error(uiText("{0} 当前值或类型已变化，请重新解析", "{0} Current values or types have changed, please resolve", original.name));
        const actual = await writeParameter(link, original, preview.next, signal, value => observe(link, value), () => {
          const context = recheck();
          validateParameterEdit(preview.next, original.type, link.bytewise, matchedMetadata(context, original.name));
        });
        const current = getContext();
        if (current.link !== link || !link.alive || fingerprint(current, link) !== prepared.fingerprint)
          throw Error(uiText("写入后飞控连接已变化，请重新查询参数确认", "The flight connection has changed after writing. Please re-examine the parameters to confirm"));
        return { ...describe(current, link, actual), kind: 'written' };
      }

      if (request.kind === 'prepare') pending = undefined;
      const { context, link, identity } = checkContext(request.kind === 'prepare');
      const fromSelection = request.name === undefined;
      const name = request.name ?? context.selectedParameter;
      if (!validName(name)) throw Error(uiText("请先在 PX4 工具箱参数列表中选中一个参数", "Please select a parameter first in the list of PX4 resource parameters"));
      const current = await readParameter(link, name, signal);
      const checked = checkContext(request.kind === 'prepare');
      if (checked.link !== link || checked.identity !== identity) throw Error(uiText("目标飞控或连接已变化，请重新查询", "Target flight control or connection has changed, re-inquiries"));
      if (fromSelection && checked.context.selectedParameter !== name) throw Error(uiText("工具箱所选参数已变化，请重新查询", "The selected parameters for the toolbox have changed. Please re-examine"));
      observe(link, current);
      const result = describe(checked.context, link, current);
      if (request.kind === 'read') return { ...result, kind: 'read' };
      const next = validateParameterEdit(request.value, current.type, link.bytewise, matchedMetadata(checked.context, current.name));
      if (next === current.value) return { ...result, kind: 'read' };
      const preview: Px4VoiceParameterPreview = { ...result, kind: 'preview', next,
        previewId: crypto.randomUUID(), expiresAt: Date.now() + 60_000 };
      pending = { preview, link, fingerprint: identity, fromSelection };
      return preview;
    });
  };
}
