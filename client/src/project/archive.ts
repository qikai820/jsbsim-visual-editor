import { invoke } from '@tauri-apps/api/core';
import { normalizeFleetInitialOverrides } from '../utils/fleetModelGroups';
import { getLanguage } from '../i18n';
import { compactModelBaseline, type ModelProject } from '../utils/modelChanges';
import { packSceneSources, validateSceneDocument, type SceneAsset } from '../sim/sceneDocument';
import { checkParameters, qgc, type Controller, type Files, type Model, type Project } from './state';

const encode = (data: unknown) => JSON.stringify(data, null, 2);
const pathOK = (path: string) =>
  !/[\\:\x00-\x1f]/.test(path) && path.split('/').every((p) => p && p !== '.' && p !== '..');
export function modelName(name: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name) || name.includes('..')) throw Error('模型目录名无效 ' + name);
  return name;
}
function text(files: Files, path: string) {
  const body = files[path];
  if (typeof body !== 'string') throw Error('工程缺少文件 ' + path);
  return body;
}
function json(files: Files, path: string) {
  return JSON.parse(text(files, path));
}
function putAsset(files: Files, prefix: string, asset: SceneAsset) {
  return {
    ...asset,
    files: asset.files.map((file) => {
      if (!pathOK(file.path)) throw Error('资源路径无效 ' + file.path);
      const comma = file.data.indexOf(',');
      files[prefix + file.path] = { base64: file.data.slice(comma + 1) };
      return { path: file.path, data: file.data.slice(0, comma + 1) };
    }),
  };
}
function getAsset(files: Files, prefix: string, asset: SceneAsset) {
  const packed = {
    ...asset,
    files: asset.files.map((file) => {
      const data = files[prefix + file.path];
      if (!pathOK(file.path) || !data || typeof data === 'string') throw Error('资源缺失 ' + file.path);
      return { path: file.path, data: file.data + data.base64 };
    }),
  };
  if (!packSceneSources(packed.files).some((item) => item.entry === asset.entry)) throw Error('视景入口无效');
  return packed;
}
function subset(files: Files, prefix: string): Files {
  return Object.fromEntries(
    Object.entries(files)
      .filter(([name]) => name.startsWith(prefix))
      .map(([name, body]) => [name.slice(prefix.length), body]),
  );
}
function putFiles(files: Files, prefix: string, items: Files) {
  for (const [name, value] of Object.entries(items)) {
    if (!pathOK(name)) throw Error('工程资源路径无效 ' + name);
    files[prefix + name] = value;
  }
}

// A saved canvas may still describe the edits used to produce its runtime XML.
// Start the next edit from the graph and bytes that were actually packaged.
export function savedProjectModel(model: Model): Model {
  const { name, canvas, runtime } = model;
  const prefix = `aircraft/${name}/`;
  const source = (path: string) => runtime[/^(aircraft|systems|engine|config|scripts)\//.test(path) ? path : prefix + path];
  const graph: ModelProject = canvas.project;
  const xmlFiles = (graph.xmlFiles ?? []).map(file => {
    const bytes = file.category === 'main' ? canvas.files.main.xml : source(file.path);
    const xml = typeof bytes === 'string' ? bytes : file.currentXml || file.originalXml;
    return { ...file, originalXml: xml, currentXml: xml, dirty: false };
  });
  const references = (canvas.files.references ?? []).map((ref: { name: string; xml: string }) => {
    const xml = source(ref.name);
    return typeof xml === 'string' ? { ...ref, xml } : ref;
  });
  const xmlEditBaseline = { ...compactModelBaseline(graph), fromPackage: true };
  const files = { ...canvas.files, xmlFiles, references };
  delete files.originalMain;
  delete files.originalReferences;
  return {
    ...model,
    canvas: { ...canvas, files, project: { ...graph, xmlFiles, xmlEditBaseline } },
  };
}

export function checkBindings(project: Project) {
  if (
    !project.models.length ||
    !project.models.some((m) => m.name === project.active) ||
    new Set(project.models.map((m) => m.name.toLowerCase())).size !== project.models.length
  )
    throw Error('工程机型重复或当前机型缺失');
  for (const [id, b] of Object.entries(project.instances)) {
    const model = project.models.find((m) => m.name === b.model);
    if (b.initial && !normalizeFleetInitialOverrides({ [id]: b.initial })[id])
      throw Error('无效的实例初始条件 ' + id);
    if (
      !/^(0[1-9]|[12]\d|3[0-2])$/.test(id) ||
      !model ||
      (b.profile && !model.parameters.profiles.some((p) => p.id === b.profile))
    )
      throw Error('实例绑定无效 ' + id);
  }
}
export function pack(project: Project, mode: 'full' | 'light' | 'archive' = 'full'): Files {
  checkBindings(project);
  const files: Files = {};
  const { id, name, active, instances, models } = project;
  files['project.jveproj'] = encode({
    format: 'jve-project',
    version: 1,
    id,
    name,
    active,
    models: models.map((m) => m.name),
    mode,
    savedAt: new Date().toISOString(),
  });
  files['simulation/instances.json'] = encode(instances);
  for (const model of models) {
    const base = 'models/' + modelName(model.name) + '/';
    const { canvas, runtime, parameters, controller, assembly, visual } = model;
    checkParameters(parameters, controller, model.name);
    files[base + 'model.json'] = encode({
      name: model.name,
      version: 1,
      main: `aircraft/${model.name}/${model.name}.xml`,
    });
    files[base + 'editor/canvas.json'] = encode(canvas);
    putFiles(files, base + 'jsbsim/', runtime);
    if (model.mjcf !== undefined) files[base + 'mjcf/model.xml'] = model.mjcf;
    if (assembly) files[base + 'assembly/assembly.json'] = assembly;
    if (model.draft) files[base + 'assembly/draft.json'] = model.draft;
    if (visual) {
      files[base + 'visual/visual.json'] = encode({
        asset: putAsset(files, base + 'visual/assets/', visual.asset),
        renderer: visual.renderer,
        scale: visual.scale,
      });
      files[base + 'visual/animations.json'] = encode(visual.animations);
    }
    const px = base + 'flight-controller/';
    files[px + 'px4.params.json'] = encode(parameters);
    const { originals, ...info } = controller;
    const names: Record<string, string> = {};
    for (const p of parameters.profiles) {
      files[px + 'profiles/' + p.id + '.params'] = qgc(p, controller);
      const original = originals[p.id];
      if (original) {
        names[p.id] = original.name;
        files[px + 'originals/' + p.id + '.params'] = original.text;
      }
    }
    files[px + 'controller.json'] = encode({ ...info, names });
  }
  if (mode !== 'light' && project.scene) {
    const doc = validateSceneDocument(project.scene);
    files['scenes/default/scene.json'] = encode({
      ...doc,
      assets: doc.assets.map((asset, i) => putAsset(files, 'scenes/default/assets/' + i + '/', asset)),
    });
    putFiles(files, 'scenes/default/runtime/', project.sceneFiles || {});
  }
  if (mode !== 'light') putFiles(files, 'archive/', project.extras || {});
  return files;
}
export async function readPackage(entries: Files, path: string): Promise<Project> {
  const index = json(entries, 'project.jveproj');
  if (
    index.format !== 'jve-project' ||
    index.version !== 1 ||
    !Array.isArray(index.models) ||
    !index.models.length ||
    typeof index.name !== 'string' ||
    typeof index.id !== 'string'
  )
    throw Error('无效的 JVE 工程');
  const models: Model[] = [];
  for (const name of index.models) {
    const base = 'models/' + modelName(name) + '/';
    const canvas = json(entries, base + 'editor/canvas.json');
    const runtime = subset(entries, base + 'jsbsim/');
    const main = `aircraft/${name}/${name}.xml`;
    const meta = json(entries, base + 'model.json');
    if (
      meta.name !== name ||
      meta.main !== main ||
      canvas.model !== name ||
      canvas.format !== 'jsbsim-model-project' ||
      ![3, 4].includes(canvas.version) ||
      !Array.isArray(canvas.project?.nodes) ||
      !Array.isArray(canvas.project?.edges) ||
      !canvas.project.aircraft?.name ||
      text(runtime, main) !== canvas.files.main.xml
    )
      throw Error('模型与编辑器数据不一致 ' + name);
    // Imported archives cannot grant permission to reuse any local source or write handle.
    delete canvas.files.assetSource;
    delete canvas._projectPath;
    for (const file of canvas.project.xmlFiles ?? []) delete file.userModel;
    if (canvas.version === 4) {
      const cfg=runtime['config/models/'+name+'.json'];
      if(canvas.files.dynamicsConfig!==undefined && cfg!==canvas.files.dynamicsConfig)throw Error(name+' 动力学配置不一致');
      if(typeof cfg==='string')canvas.files.dynamicsConfig=cfg;
      const structure=(await import('../urdf/project')).embeddedFrom(canvas);
      if(runtime['aircraft/'+name+'/'+structure.source.name]!==structure.source.xml) throw Error(name+' URDF 与工程不一致');
    }
    const px = base + 'flight-controller/';
    const parameters = json(entries, px + 'px4.params.json');
    const { names, ...ctrl } = json(entries, px + 'controller.json');
    const controller: Controller = { ...ctrl, originals: {} };
    checkParameters(parameters, controller, name);
    for (const p of parameters.profiles) {
      if (text(entries, px + 'profiles/' + p.id + '.params') !== qgc(p, controller))
        throw Error('参数文件与索引不一致 ' + p.name);
      if (names[p.id])
        controller.originals[p.id] = {
          name: names[p.id],
          text: text(entries, px + 'originals/' + p.id + '.params'),
        };
    }
    const model: Model = { name, runtime, canvas, parameters, controller };
    if (base + 'mjcf/model.xml' in entries) {
      model.mjcf = (await import('./mjcf')).checkNative(text(entries, base + 'mjcf/model.xml'));
    }
    if (entries[base + 'assembly/assembly.json']) {
      model.assembly = text(entries, base + 'assembly/assembly.json');
      JSON.parse(model.assembly);
    }
    if (entries[base + 'assembly/draft.json']) {
      model.draft = text(entries, base + 'assembly/draft.json');
      JSON.parse(model.draft);
    }
    if (entries[base + 'visual/visual.json']) {
      const { asset, renderer, scale } = json(entries, base + 'visual/visual.json');
      const animations = json(entries, base + 'visual/animations.json');
      if (
        !['asset', 'native'].includes(renderer) ||
        !Number.isFinite(scale) ||
        scale <= 0 ||
        !Array.isArray(animations) ||
        animations.some(
          (a) =>
            !['rotor', 'outer', 'inner', 'tilt'].includes(a.channel) ||
            !['x', 'y', 'z'].includes(a.axis) ||
            ![1, -1].includes(a.sign) ||
            typeof a.node !== 'string' ||
            !Number.isInteger(a.index) ||
            a.index < 0 ||
            a.index >= 64,
        )
      )
        throw Error('视景动画配置无效');
      model.visual = { asset: getAsset(entries, base + 'visual/assets/', asset), renderer, scale, animations };
    }
    await invoke('jve_collect', { model: name, source: null, files: runtime, offline: true });
    models.push(savedProjectModel(model));
  }
  const project: Project = {
    id: index.id,
    name: index.name,
    path,
    active: index.active,
    models,
    instances: json(entries, 'simulation/instances.json'),
    extras: subset(entries, 'archive/'),
  };
  if (entries['scenes/default/scene.json']) {
    const scene = json(entries, 'scenes/default/scene.json');
    scene.assets = scene.assets.map((a: SceneAsset, i: number) =>
      getAsset(entries, 'scenes/default/assets/' + i + '/', a),
    );
    project.scene = validateSceneDocument(scene);
    project.sceneFiles = subset(entries, 'scenes/default/runtime/');
  }
  checkBindings(project);
  return project;
}
export async function writePackage(
  project: Project,
  saveAs = false,
  unpack = false,
  mode: 'full' | 'light' | 'archive' = 'full',
) {
  const entries = pack(project, mode);
  const filename = project.name.trim().replace(/[\\/:*?"<>|]/g, '_') || 'Project';
  const opened = !saveAs && !unpack && project.path?.endsWith('.jve') ? project.path : null;
  const mjcf = unpack ? null : (await import('./mjcf')).nativeModel(project.models.find(m => m.name === project.active)!);
  return invoke<string | null>('jve_save', { filename, opened, unpack, entries, mjcf, language: getLanguage() });
}
