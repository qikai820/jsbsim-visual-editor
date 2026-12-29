import { create } from 'zustand';
import { parseParameterFile, type ModelParameterDocument, type ParameterProfile } from '../px4/modelParameterSets';
import type { SceneDocument, SceneAsset } from '../sim/sceneDocument';

export type Entry = string | { base64: string };
export type Files = Record<string, Entry>;
export type Controller = {
  board?: string;
  firmware?: string;
  targets: Record<string, [number, number]>;
  originals: Record<string, { name: string; text: string }>;
};
export type Binding = {
  model: string;
  profile?: string;
  initial?: import('../utils/fleetModelGroups').FleetInitialPose;
};
export type Animation = {
  node: string;
  channel: 'rotor' | 'outer' | 'inner' | 'tilt';
  index: number;
  axis: 'x' | 'y' | 'z';
  sign: 1 | -1;
};
export type Visual = { asset: SceneAsset; animations: Animation[]; renderer: 'native' | 'asset'; scale: number };
export type Model = {
  name: string;
  // Existing v3/v4 canvas format is private to the editor. It never carries a
  // local asset path or writable user-model key across the package boundary.
  canvas: any;
  runtime: Files;
  mjcf?: string; // Optional, verbatim native model for standalone MuJoCo.
  assembly?: string;
  draft?: string;
  parameters: ModelParameterDocument;
  controller: Controller;
  visual?: Visual;
};
export type Project = {
  id: string;
  name: string;
  path?: string;
  active: string;
  models: Model[];
  instances: Record<string, Binding>;
  scene?: SceneDocument;
  sceneFiles?: Files;
  extras?: Files;
};
export const useJve = create<{
  project?: Project;
  workshopRevision: number;
  workshop?: string;
  sceneRevision: number;
}>(() => ({ workshopRevision: 0, sceneRevision: 0 }));
export function setProject(project?: Project, restoreScene = false) {
  useJve.setState((s) => ({
    project,
    sceneRevision: s.sceneRevision + Number(restoreScene),
    ...(restoreScene && s.workshop ? { workshop: undefined, workshopRevision: s.workshopRevision + 1 } : {}),
  }));
}
export function setModel(project: Project, model: Model): Project {
  const index = project.models.findIndex((item) => item.name === model.name);
  const models = project.models.slice();
  if (index < 0) models.push(model);
  else models[index] = model;
  return { ...project, models };
}
export const seenParameters = new Map<string, ModelParameterDocument>();
export const originalFiles = new Map<string, { name: string; text: string }>();
export function emptyController(): Controller {
  return { targets: {}, originals: {} };
}
export function target(text: string): [number, number] {
  const [sys, comp] = text
    .split(/\r?\n/)
    .find((l) => l.trim() && !l.trim().startsWith('#'))!
    .trim()
    .split(/\s+/);
  return [Number(sys), Number(comp)];
}
export function qgc(profile: ParameterProfile, controller: Controller): string {
  const [sys, comp] = controller.targets[profile.id] ?? [1, 1];
  return (
    [
      '# JVE PX4 parameters',
      '# SYS\tCOMP\tNAME\tVALUE\tTYPE',
      ...profile.parameters.map((p) => [sys, comp, p.name, p.value, p.type].join('\t')),
    ].join('\n') + '\n'
  );
}
export function addParams(parameters: ModelParameterDocument, controller: Controller, name: string, text: string) {
  const rows = parseParameterFile(text);
  let label =
    name
      .replace(/\.(?:params?|txt)$/i, '')
      .trim()
      .slice(0, 58) || 'PX4';
  const stem = label;
  for (let i = 2; parameters.profiles.some((p) => p.name === label); i++) label = stem + ' ' + i;
  const id = crypto.randomUUID();
  const profile: ParameterProfile = { id, name: label, parameters: rows, source: 'file', updatedAtMs: Date.now() };
  const result = {
    parameters: {
      ...parameters,
      defaultId: parameters.defaultId || id,
      profiles: [...parameters.profiles, profile],
    },
    controller: {
      ...controller,
      targets: { ...controller.targets, [id]: target(text) },
      originals: { ...controller.originals, [id]: { name, text } },
    },
  };
  checkParameters(result.parameters, result.controller, parameters.model);
  return result;
}
export function checkParameters(doc: ModelParameterDocument, controller: Controller, model: string) {
  const ids = new Set<string>(),
    names = new Set<string>();
  if (
    doc?.version !== 1 ||
    doc.model !== model ||
    !Array.isArray(doc.profiles) ||
    doc.profiles.length > 64 ||
    new Blob([JSON.stringify(doc)]).size > 2 * 1024 * 1024
  )
    throw Error(model + ' 的 PX4 参数集无效或超限');
  for (const p of doc.profiles) {
    if (
      !/^[a-z0-9-]{1,64}$/i.test(p.id) ||
      ids.has(p.id) ||
      !p.name?.trim() ||
      p.name.length > 64 ||
      names.has(p.name) ||
      !['controller', 'file'].includes(p.source)
    )
      throw Error('无效或重复的 PX4 参数集 ' + p.name);
    ids.add(p.id);
    names.add(p.name);
    parseParameterFile(qgc(p, controller));
  }
  if (ids.size ? !ids.has(doc.defaultId!) : doc.defaultId !== null) throw Error('默认 PX4 参数集不存在');
}
export function attachDocument(parameters: ModelParameterDocument): Pick<Model, 'parameters' | 'controller'> {
  const controller = emptyController();
  for (const profile of parameters.profiles) {
    const source = originalFiles.get(profile.id);
    if (source) {
      controller.originals[profile.id] = source;
      controller.targets[profile.id] = target(source.text);
    }
  }
  return { parameters, controller };
}
export function asBase64(bytes: Uint8Array) {
  let result = '';
  for (let i = 0; i < bytes.length; i += 8192) result += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(result);
}
export type SceneSource = () => Promise<{ scene: SceneDocument; sceneFiles?: Files }>;
let sceneSource: SceneSource | undefined;
export function registerScene(source: SceneSource) {
  sceneSource = source;
  return () => {
    if (sceneSource === source) sceneSource = undefined;
  };
}
export function captureScene() {
  return sceneSource?.();
}
