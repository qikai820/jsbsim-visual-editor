// The desktop PX4 toolbox has a separate JS context. Only snapshots cross
// this bridge. The project window never sends a command to the controller.
import { emitTo, listen } from '@tauri-apps/api/event';
import type { ParameterProfile, ModelParameterDocument } from '../px4/modelParameterSets';
import {
  setModel,
  setProject,
  useJve,
  originalFiles,
  seenParameters,
  checkParameters,
  attachDocument,
} from './state';

const toolbox = 'px4-toolbox',
  event = 'jve-controller-document';
function label() {
  return (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label;
}
type Snapshot = { document: ModelParameterDocument; originals: [string, { name: string; text: string }][] };
type Capture = { model: string; profile: ParameterProfile; firmware?: string; target: [number, number] };
type Message = Snapshot | Capture;
function receive(message: Message) {
  if ('document' in message) {
    const { document, originals } = message;
    const allowed = new Set(document.profiles.map((p) => p.id));
    for (const [id, source] of originals) if (allowed.has(id)) originalFiles.set(id, source);
    checkParameters(document, attachDocument(document).controller, document.model);
    seenParameters.set(document.model, document);
    return;
  }
  const current = useJve.getState().project;
  const model = current?.models.find((m) => m.name === message.model);
  if (!model || !current) throw Error('请先在主窗口工程管理器中收录 ' + message.model);
  const id = message.profile.id;
  const parameters = {
    ...model.parameters,
    defaultId: model.parameters.defaultId || id,
    profiles: [...model.parameters.profiles, message.profile],
  };
  const controller = {
    ...model.controller,
    firmware: message.firmware || model.controller.firmware,
    targets: { ...model.controller.targets, [id]: message.target },
  };
  checkParameters(parameters, controller, model.name);
  setProject(setModel(current, { ...model, parameters, controller }));
}
export function listenProjectParameters() {
  if (label() !== 'main') return;
  const listener = listen<Message>(event, async ({ payload }) => {
    let error = '';
    try {
      receive(payload);
    } catch (e) {
      error = String(e);
    }
    if ('profile' in payload) await emitTo(toolbox, event + '-result', { id: payload.profile.id, error });
  });
  return () => {
    void listener.then((stop) => stop()).catch(() => {});
  };
}
export function rememberProfiles(document: ModelParameterDocument) {
  const ids = new Set(document.profiles.map((p) => p.id));
  const originals = [...originalFiles].filter(([id]) => ids.has(id));
  seenParameters.set(document.model, document);
  if (label() === toolbox) void emitTo('main', event, { document, originals }).catch(() => {});
}
export async function captureProfile(message: Capture) {
  if (label() !== toolbox) return receive(message);
  let finish: (value: string) => void;
  const response = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const stop = await listen<{ id: string; error: string }>(event + '-result', ({ payload }) => {
    if (payload.id === message.profile.id) finish(payload.error);
  });
  const timer = setTimeout(() => finish('未收到主窗口确认，请在工程管理器中核对。'), 5000);
  try {
    await emitTo('main', event, message);
    const error = await response;
    if (error) throw Error(error);
  } finally {
    clearTimeout(timer);
    stop();
  }
}
