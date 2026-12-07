import { uiText } from '../i18n';
import { useFlowStore } from '../store/flowStore';
import { useSignalMonitorStore } from '../store/signalMonitorStore';
import { cachedEditBaseline, readRemoteBaseline } from './modelChanges';
import { planIdentificationChange, type Identification, type IdentificationChangePreview } from './modelIdentificationApply';
import { modelStorage } from './modelStorage';
import { prepareModelXml } from './modelXmlSync';
import { generateSubfile, generateXml } from './tauriApi';
import { xmlContentEqual } from './xmlContentEqual';

export type IdentificationEditRequest = { action: 'preview'; result: Identification }
  | { action: 'apply'; token: string };
export type IdentificationEditResponse = { action: 'preview'; token: string; overview: IdentificationChangePreview }
  | { action: 'apply'; model: string };

type FlowState = ReturnType<typeof useFlowStore.getState>;
let prepared: {
  snapshot: FlowState;
  token: string;
  path: string;
  content: string;
  model: string;
} | null = null;

function checkRevision(snapshot: FlowState) {
  const live = useFlowStore.getState();
  if (live.xmlFiles !== snapshot.xmlFiles || live.xmlEditBaseline !== snapshot.xmlEditBaseline ||
      live.nodes !== snapshot.nodes || live.edges !== snapshot.edges || live.aircraft !== snapshot.aircraft ||
      live.subFiles !== snapshot.subFiles) {
    throw Error(uiText("预览后模型或模型内容已变更，请重新预览。", "A preview of the model or model content has been changed."));
  }
}

export async function editIdentificationModel(request: IdentificationEditRequest): Promise<IdentificationEditResponse> {
  if (request.action === 'apply') {
    const plan = prepared;
    if (!plan || request.token !== plan.token) throw Error(uiText("变更预览已失效，请重新预览。", "The change preview is invalid. Please re-prepare."));
    prepared = null;
    checkRevision(plan.snapshot);
    const xmlFiles = plan.snapshot.xmlFiles.map(file => file.path === plan.path
      ? { ...file, currentXml: plan.content, dirty: !xmlContentEqual(file.originalXml, plan.content) } : file);
    const { aircraft, nodes, edges, subFiles, xmlEditBaseline } = plan.snapshot;
    const updated = { aircraft, nodes, edges, subFiles, xmlFiles };
    // Persist an editor revision before publishing it to the canvas.
    modelStorage.setItem('jsbsim-project', JSON.stringify({ ...updated,
      xmlEditBaseline: cachedEditBaseline(updated, xmlEditBaseline),
      monitoring: useSignalMonitorStore.getState().project }));
    useFlowStore.setState({ xmlFiles });
    return { action: 'apply', model: plan.model };
  }
  prepared = null;
  const snapshot = useFlowStore.getState();
  const main = snapshot.xmlFiles.find(file => file.category === 'main');
  if (!main) throw Error(uiText("请先在主窗口加载完整的 MorphQuad2 模型。", "Please load the complete MorphQuad2 model first in the main window."));
  const model = main.path.match(/^aircraft\/([^/]+)\//)?.[1] || snapshot.aircraft.name;
  const baseline = readRemoteBaseline(model) || snapshot.xmlEditBaseline || snapshot;
  const files = await prepareModelXml(snapshot, baseline, model, { generateXml, generateSubfile });
  checkRevision(snapshot);
  const { overview, content } = planIdentificationChange(files, request.result);
  const source = snapshot.xmlFiles.find(file => file.path === overview.path);
  const effective = files.find(file => file.path === overview.path)!;
  if (!source || !xmlContentEqual(source.currentXml || source.originalXml, effective.content)) {
    throw Error(uiText("BoardActuators.xml 有尚未保存的图形编辑。请先保存模型修改，再重新预览。", "BoardActuators.xml has an unsaved graphic editor. Save the model changes and then preview."));
  }
  const token = crypto.randomUUID();
  if (overview.changed) prepared = { snapshot, token, path: overview.path, content, model: overview.model };
  return { action: 'preview', token, overview };
}
