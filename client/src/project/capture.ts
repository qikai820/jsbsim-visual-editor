import { invoke } from '@tauri-apps/api/core';
import { type ModelProject, mainXmlPath } from '../utils/modelChanges';
import { prepareModelXml } from '../utils/modelXmlSync';
import { generateXml, generateSubfile, parseXml, selectModelImport } from '../utils/tauriApi';
import { environmentFromProject } from '../sim/runtimeParameters';
import {
  type Files,
  type Model,
  type Project,
  seenParameters,
  attachDocument,
  addParams,
  checkParameters,
  setModel,
  useJve,
} from './state';
import { modelName } from './archive';
import { type FleetInitialOverrides } from '../utils/fleetModelGroups';
import { isSlotModel } from '../workshop/slots';

const draftKeys: Record<string, string> = {
  WorkshopQuad: 'workshop.assembly.v1',
  WorkshopArm: 'workshop.arm.v1',
  WorkshopVoliroT: 'workshop.voliro_t.v1',
  WorkshopW6: 'workshop.w6.v1',
  F450_PX4: 'workshop.f450.v1',
};
const workshopKey = (name: string) => draftKeys[isSlotModel(name) ? name.slice(0, -3) : name];
const parse = (s: string | null) => (s ? JSON.parse(s) : undefined);
export function workshopDraft(name: string) {
  const key = workshopKey(name);
  if (!key) return;
  const body = parse(localStorage.getItem(key));
  if (name === 'F450_PX4')
    return JSON.stringify({
      trial: body ?? { preset: 'front500', ramp: 0.6 },
      parts: parse(localStorage.getItem('workshop.f450.parts.v1')) ?? [],
    });
  if (body) return JSON.stringify(body);
}
export function restoreDraft(model: Model) {
  const key = workshopKey(model.name);
  if (!model.draft || !key) throw Error('此机型没有车间装配草稿');
  const draft = JSON.parse(model.draft);
  if (model.name === 'F450_PX4') {
    localStorage.setItem('workshop.f450.parts.v1', JSON.stringify(draft.parts));
    localStorage.setItem(key, JSON.stringify(draft.trial));
  } else localStorage.setItem(key, model.draft);
  const project = {
    'workshop.assembly.v1': 'quad',
    'workshop.arm.v1': 'arm',
    'workshop.w6.v1': 'w6',
    'workshop.voliro_t.v1': 'voliro_t',
    'workshop.f450.v1': 'f450',
  }[key];
  localStorage.setItem('workshop.project', project!);
  useJve.setState((s) => ({ workshop: project, workshopRevision: s.workshopRevision + 1 }));
}
export async function compileDraft(name: string, draft: string) {
  if (name === 'F450_PX4') {
    const { assembly } = await import('../workshop/f450/assembly');
    const { trial, parts } = JSON.parse(draft);
    return { 'assembly.json': JSON.stringify(assembly(trial.preset, trial.ramp, parts)) } as Record<
      string,
      string
    >;
  }
  const { compileAssembly } = await import('../workshop/compile');
  return compileAssembly(JSON.parse(draft), isSlotModel(name) ? name.slice(-2) : undefined);
}
function validateRuntime(files: Files, name: string) {
  for (const [path, source] of Object.entries(files)) {
    if (typeof source !== 'string' || (!path.endsWith('.urdf') && !path.endsWith('.xml'))) continue;
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    for (const element of doc.querySelectorAll('urdf[file],mesh[filename],texture[filename]')) {
      const ref = element.getAttribute('file') || element.getAttribute('filename') || '';
      const local = path.slice(0, path.lastIndexOf('/') + 1) + ref.replace(/^\.\//, '');
      if (!Object.prototype.hasOwnProperty.call(files, local) && !Object.prototype.hasOwnProperty.call(files, ref))
        throw Error(name + ' 缺少关联文件 ' + ref + ' ← ' + path);
    }
  }
}
export async function captureModel(
  canvas: any,
  baseline: ModelProject,
  previous?: Model,
  generated?: Record<string, string>,
): Promise<Model> {
  const name = modelName(canvas.model);
  const prefix = 'aircraft/' + name + '/';
  const current = canvas.project;
  const main = mainXmlPath(current, name);
  const local = current.xmlFiles?.find((f: any) => f.category === 'main')?.userModel;
  const source = local ? 'user-model://' + local.key : canvas.files.assetSource || null;
  // Assemble a run tree from the current (including unsaved) graph. Keep
  // source-only sections, initial conditions and generated hardware files.
  const runtime: Files = { ...previous?.runtime, ...generated };
  if (generated?.['assembly.json']) {
    runtime[prefix + 'assembly.json'] = generated['assembly.json'];
    delete runtime['assembly.json'];
  }
  const docs = await prepareModelXml(current, baseline, name, {
    generateXml,
    generateSubfile,
    originalMainSource: canvas.files.main.xml,
  });
  const refPath = (n: string) => (/^(aircraft|engine|systems|scripts|config)\//.test(n) ? n : prefix + n);
  for (const ref of canvas.files.references ?? []) {
    const path = refPath(ref.name);
    // Other aircraft variants in the same folder are not dependencies.
    if (path.toLowerCase() === (prefix + name + '.xml').toLowerCase() || /<fdm_config[\s>]/.test(ref.xml))
      continue;
    if (path !== main && ref.xml && !runtime[path]) runtime[path] = ref.xml;
  }
  for (const doc of docs) {
    if (!doc.content) continue;
    const path = doc.path === main ? prefix + name + '.xml' : refPath(doc.path);
    runtime[path] = doc.content;
    if (path.startsWith('systems/') && runtime[prefix + path.slice(8)] && doc.dirty)
      runtime[prefix + path.slice(8)] = doc.content;
  }
  if (canvas.files.urdf) runtime[prefix + canvas.files.urdf.name] = canvas.files.urdf.xml;
  const configPath = 'config/models/' + name + '.json';
  if (local?.config) runtime[configPath] = local.config;
  if(canvas.files.dynamicsConfig)runtime[configPath]=canvas.files.dynamicsConfig;
  const collect = (directory: string | null) =>
    invoke<Files>('jve_collect', { model: name, source: directory, files: runtime, offline: !!previous });
  let files: Files;
  try {
    files = await collect(source);
  } catch (error) {
    if (previous || !source || !String(error).includes('重新选择原模型目录')) throw error;
    if (!confirm('旧工程引用了本地目录，请重新选择原目录以收集资源。\n' + source)) throw error;
    const selected = await selectModelImport(true);
    if (!selected) throw error;
    if (
      !selected.files.some(
        (f) => f.name.toLowerCase() === name.toLowerCase() + '.xml' || f.xml === canvas.files.main.xml,
      )
    )
      throw Error('所选目录中没有匹配的主模型');
    files = await collect(selected.directory);
  }
  const environment = environmentFromProject(current);
  if (environment) {
    const config = JSON.parse(String(files[configPath] || '{"version":1}'));
    files[configPath] = JSON.stringify(
      { ...config, environment: { ...config.environment, ...environment } },
      null,
      2,
    );
  }
  const snapshot = files[prefix + 'assembly.json'];
  let assembly = previous?.assembly ?? (typeof snapshot === 'string' ? snapshot : undefined);
  let draft = previous?.draft;
  if (!draft && assembly && workshopKey(name)) {
    const value = JSON.parse(assembly);
    draft = JSON.stringify(
      name === 'F450_PX4'
        ? { trial: { preset: value.case, ramp: value.lift_seconds }, parts: value.additions || [] }
        : value.assembly,
    );
  }
  if (!draft && !isSlotModel(name)) draft = workshopDraft(name);
  if (draft && previous && useJve.getState().workshop && workshopDraft(name) !== draft) {
    const currentDraft = workshopDraft(name);
    const { projectModel, isProject } = await import('../workshop/project');
    const id = useJve.getState().workshop;
    if (currentDraft && isProject(id) && projectModel(id) === (isSlotModel(name) ? name.slice(0, -3) : name)) {
      const generated = await compileDraft(name, currentDraft);
      const diffs = Object.keys(generated).filter(
        (path) => path !== 'assembly.json' && files[path] !== generated[path],
      );
      if (
        confirm(
          '将车间的修改保存为工程装配草稿及视景？保留当前动力学文件，以下文件和生成结果不同。独立修改请在工程管理器中核对。\n' +
            diffs.join('\n'),
        )
      ) {
        draft = currentDraft;
        assembly = generated['assembly.json'];
      }
    }
  }
  if (!assembly && draft) assembly = (await compileDraft(name, draft))['assembly.json'];
  if (assembly) delete files[prefix + 'assembly.json'];
  const pxPath = prefix + 'px4.params.json';
  const saved = local?.parameters || files[pxPath];
  let params = previous
    ? { parameters: previous.parameters, controller: previous.controller }
    : attachDocument(
        (saved ? JSON.parse(String(saved)) : seenParameters.get(name)) ?? {
          version: 1,
          model: name,
          defaultId: null,
          profiles: [],
        },
      );
  delete files[pxPath];
  for (const [file, body] of Object.entries(files)) {
    if (/\.params?$/i.test(file) && typeof body === 'string') {
      params = addParams(params.parameters, params.controller, file.split('/').pop()!, body);
      delete files[file];
    }
  }
  checkParameters(params.parameters, params.controller, name);
  validateRuntime(files, name);
  for (const asset of canvas.files.assets ?? []) {
    if (!files[prefix + asset.name] && !files[asset.name] && !/\.params?$/i.test(asset.name))
      throw Error('缺少模型资源 ' + asset.name);
  }
  const visual =
    previous?.draft === draft && previous?.visual
      ? previous.visual
      : await (await import('./visual')).modelVisual(name, files, draft);
  const copy = JSON.parse(
    JSON.stringify(canvas, (key, value) =>
      ['userModel', 'assetSource', '_projectPath'].includes(key) ? undefined : value,
    ),
  );
  copy.files.assets = [];
  if(canvas.version===4){
    const {readBinding}=await import('../urdf/binding');
    const raw=files[configPath];
    const config=typeof raw==='string'?raw:undefined;
    const b=readBinding(current.aircraft.urdf,config);
    if(!b||files[prefix+b.file]!==canvas.files.urdf?.xml)throw Error(name+' 的 URDF 与画布不一致');
    copy.files.dynamicsConfig=config;
  }
  // XML-only imports may have no main card to hold the original for later graph edits.
  if (canvas.version === 3 && !current.xmlFiles?.some((file: any) => file.category === 'main' && file.originalXml))
    copy.files.originalMain = canvas.files.main.xml;
  copy.files.main = { name: name + '.xml', xml: files[prefix + name + '.xml'] };
  if (!copy.files.main.xml) throw Error('无法生成主模型 ' + name);
  return { name, canvas: copy, runtime: files, mjcf: previous?.mjcf, assembly, draft, visual, ...params };
}
export function includeModel(
  current: Project | undefined,
  model: Model,
  slots: Record<string, string>,
  poses?: FleetInitialOverrides,
) {
  const project: Project = current ?? {
    id: crypto.randomUUID(),
    name: model.name,
    active: model.name,
    models: [],
    instances: {},
  };
  const instances = { ...project.instances };
  if (!project.models.some((m) => m.name === model.name)) {
    for (const [id, name] of Object.entries(slots))
      if (name === model.name && !instances[id] && /^(0[1-9]|[12]\d|3[0-2])$/.test(id))
        instances[id] = { model: name, initial: poses?.[id] };
  }
  return setModel({ ...project, active: model.name, instances }, model);
}

export async function workshopModel(id: string): Promise<Model> {
  const { isProject, projectModel } = await import('../workshop/project');
  if (!isProject(id)) throw Error('请先在组装车间完成装配');
  const name = projectModel(id),
    draft = workshopDraft(name);
  if (!draft || id === 'f450') throw Error('请先导入对应的动力学模型。F450_PX4 需从模型库或本地目录打开。');
  const files = await compileDraft(name, draft);
  const main = 'aircraft/' + name + '/' + name + '.xml';
  const references = Object.entries(files)
    .filter(([path]) => path.endsWith('.xml') && path !== main && !path.startsWith('scripts/'))
    .map(([name, xml]) => ({ name, xml }));
  const data = await parseXml(files[main], references, main);
  const canvas = {
    format: 'jsbsim-model-project',
    version: 3,
    model: name,
    project: data,
    files: { main: { name: name + '.xml', xml: files[main] }, references, assets: [] },
    layout: {},
  };
  const model = await captureModel(canvas, data, undefined, files);
  return {
    ...model,
    assembly: files['assembly.json'],
    draft,
    runtime: {
      ...model.runtime,
      ...Object.fromEntries(Object.entries(files).filter(([p]) => p !== 'assembly.json')),
    },
  };
}
