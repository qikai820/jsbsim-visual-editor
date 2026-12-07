import { uiText } from '../i18n';
import type { Edge, Node } from '@xyflow/react';
import type { AircraftNodeData } from '../types';
import { nodeXmlPath, type ModelProject } from './modelChanges';
import { extractInputSignals, extractOutputSignal } from './signalGraph';

type Point = { x: number; y: number };
type ModuleLayout = Record<string, unknown>;
type EditorNode = Node<AircraftNodeData>;

export interface EditorLayout {
  version: 1;
  model: string;
  nodes: { key: string; position: Point; module?: { topology: string; layout: ModuleLayout } }[];
  edges: { key: string; bendpoints: Point[] }[];
}

export const editorLayoutPath = (model: string) => `aircraft/${model}/editor.layout.json`;
export const isEditorLayoutPath = (path: string) => path.endsWith('/editor.layout.json');
const limit = 2 * 1024 * 1024;

function record(value: any): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function coordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000;
}

function point(value: any): value is Point {
  return record(value) && coordinate(value.x) && coordinate(value.y);
}

function points(value: any): value is Point[] {
  return Array.isArray(value) && value.every(point);
}

function twoDecimals(value: number): number {
  return Number(value.toFixed(2));
}

function roundPoint({ x, y }: Point): Point {
  return { x: twoDecimals(x), y: twoDecimals(y) };
}

function roundJunction(point: Point & { radius?: unknown }) {
  const { radius } = point;
  return typeof radius === 'number' && radius >= .8 && radius <= 2.3
    ? { ...roundPoint(point), radius: twoDecimals(radius) } : roundPoint(point);
}

function sortedEntries<T>(pairs: [string, T][]): [string, T][] {
  return pairs.sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1);
}

function parseArray(value: unknown): any[] {
  try {
    const data = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(data) ? data : [];
  } catch { return []; }
}

function expressionShape(expr: any): unknown {
  if (!record(expr)) return null;
  return [expr.kind, expr.name ?? null, expr.tableType ?? null,
    Array.isArray(expr.children) ? expr.children.map(expressionShape) : []];
}

function moduleTopology(type: string, params: AircraftNodeData['params']): string {
  if (type === 'aero_coefficients') {
    return JSON.stringify(parseArray(params.coefficients).map(item =>
      [item.axis, item.name, expressionShape(item.expression)]));
  }
  const itemKey = (item: any) => [item.type, item.name, extractInputSignals(item),
    extractOutputSignal(item), expressionShape(item.expression)];
  return JSON.stringify([
    parseArray(params.channels).map(channel => [channel.name, parseArray(channel.items).map(itemKey)]),
    parseArray(params.topLevelItems).map(itemKey),
  ]);
}

function cleanModuleLayout(value: unknown, includeAeroAxes = false): ModuleLayout {
  if (!record(value)) return {};
  const entries: [string, unknown][] = Object.entries(value)
    .flatMap(([name, item]) => point(item) ? [[name, roundPoint(item)]] : []);
  const groups = {
    __sizes: (item: unknown) => {
      if (!record(item) || !coordinate(item.width) || !coordinate(item.height)) return;
      const width = twoDecimals(item.width), height = twoDecimals(item.height);
      if (width > 0 && height > 0) return { width, height };
    },
    __bendpoints: (item: unknown) => points(item) ? item.map(roundPoint) : undefined,
    __routes: (item: unknown) => coordinate(item) ? twoDecimals(item) : undefined,
    __elkRoutes: (item: unknown) => record(item) && points(item.points) ? {
      points: item.points.map(roundPoint),
      junctions: points(item.junctions) ? item.junctions.map(roundJunction) : [],
    } : undefined,
  };
  for (const [name, normalize] of Object.entries(groups)) {
    if (!record(value[name])) continue;
    const valid: [string, unknown][] = Object.entries(value[name]).flatMap(([key, item]) => {
      const rounded = normalize(item);
      return rounded === undefined ? [] : [[key, rounded]];
    });
    if (valid.length) entries.push([name, Object.fromEntries(sortedEntries(valid))]);
  }
  if (includeAeroAxes && record(value.__aeroAxes)) {
    const axes: [string, ModuleLayout][] = [];
    for (const [axis, saved] of Object.entries(value.__aeroAxes)) {
      const layout = cleanModuleLayout(saved);
      if (Object.keys(layout).length) axes.push([axis, layout]);
    }
    if (axes.length) entries.push(['__aeroAxes', Object.fromEntries(sortedEntries(axes))]);
  }
  return Object.fromEntries(sortedEntries(entries));
}

function nodeKeys(project: ModelProject, model: string): Map<string, string> {
  const groups = new Map<string, string[]>();
  for (const node of project.nodes) {
    const { componentType, params } = node.data;
    const mount = params.location;
    const orient = params.orient;
    const key = JSON.stringify([componentType, nodeXmlPath(node, project, model), params.name || '',
      params.type || '', params.device || '', mount ? [mount.x, mount.y, mount.z, mount.unit || 'IN'] : null,
      orient ? [orient.x, orient.y, orient.z, orient.unit || 'DEG'] : null, params.sense ?? null]);
    const group = groups.get(key) || [];
    group.push(node.id);
    groups.set(key, group);
  }
  const keys = new Map<string, string>();
  for (const [key, ids] of groups) {
    // For indistinguishable instances, reuse declaration order only while
    // the count agrees. A removed duplicate must not shift another's layout.
    ids.forEach((id, index) => keys.set(id, JSON.stringify([key, ids.length, index])));
  }
  return keys;
}

function edgeKey(edge: Edge, keys: Map<string, string>): string | undefined {
  const source = keys.get(edge.source), target = keys.get(edge.target);
  if (!source || !target) return undefined;
  const sourceHandle = edge.sourceHandle === 'gear' && edge.targetHandle === 'structure' ? 'ground' : edge.sourceHandle;
  return JSON.stringify([source, sourceHandle ?? null, target, edge.targetHandle ?? null]);
}

export function serializeEditorLayout(project: ModelProject, model: string): string {
  const keys = nodeKeys(project, model);
  const layout: EditorLayout = { version: 1, model, nodes: [], edges: [] };
  for (const node of project.nodes) {
    if (!point(node.position)) continue;
    const item: EditorLayout['nodes'][number] = { key: keys.get(node.id)!, position: roundPoint(node.position) };
    const { componentType, params } = node.data;
    if (params.layout && ['system', 'flight_control', 'aero_coefficients'].includes(componentType)) {
      try {
        const layout = cleanModuleLayout(JSON.parse(params.layout), componentType === 'aero_coefficients');
        if (Object.keys(layout).length) item.module = { topology: moduleTopology(componentType, params), layout };
      } catch { /* Obsolete local layout can be regenerated on the next open. */ }
    }
    layout.nodes.push(item);
  }
  for (const edge of project.edges) {
    const key = edgeKey(edge, keys);
    const bendpoints: unknown = edge.data?.bendpoints;
    if (key && points(bendpoints) && bendpoints.length) {
      layout.edges.push({ key, bendpoints: bendpoints.map(roundPoint) });
    }
  }
  layout.nodes.sort(byKey);
  layout.edges.sort(byKey);
  return JSON.stringify(layout) + '\n';
}

function byKey(a: { key: string }, b: { key: string }): number {
  return a.key < b.key ? -1 : a.key === b.key ? 0 : 1;
}

export function parseEditorLayout(raw: string, model: string): EditorLayout {
  if (new TextEncoder().encode(raw).length > limit) throw new Error(uiText("画布布局超过 2 MiB", "Paint layout more than 2 MiB"));
  const layout = JSON.parse(raw);
  if (layout?.version !== 1 || layout.model !== model || !Array.isArray(layout.nodes) || !Array.isArray(layout.edges)) {
    throw new Error(uiText("画布布局版本、机型或结构无效", "The layout version, type or structure of the painting is invalid"));
  }
  const nodes = new Map<string, EditorLayout['nodes'][number]>();
  for (const item of layout.nodes) {
    if (typeof item?.key !== 'string' || !point(item.position) || nodes.has(item.key)) throw new Error(uiText("画布节点位置无效", "The canvas node position is invalid"));
    const node: EditorLayout['nodes'][number] = { key: item.key, position: { x: item.position.x, y: item.position.y } };
    if (typeof item.module?.topology === 'string') {
      node.module = { topology: item.module.topology, layout: cleanModuleLayout(item.module.layout, true) };
    }
    nodes.set(item.key, node);
  }
  const edges = new Map<string, EditorLayout['edges'][number]>();
  for (const item of layout.edges) {
    const bendpoints: unknown = item?.bendpoints;
    if (typeof item?.key !== 'string' || !points(bendpoints) || edges.has(item.key)) throw new Error(uiText("画布连线折点无效", "Painting liner folding point invalid"));
    edges.set(item.key, { key: item.key, bendpoints: bendpoints.map(({ x, y }) => ({ x, y })) });
  }
  return { version: 1, model, nodes: [...nodes.values()], edges: [...edges.values()] };
}

export function applyEditorLayout(project: ModelProject, layout: EditorLayout): { nodes: EditorNode[]; edges: Edge[] } {
  const keys = nodeKeys(project, layout.model);
  const savedNodes = new Map(layout.nodes.map(item => [item.key, item]));
  const savedEdges = new Map(layout.edges.map(item => [item.key, item.bendpoints]));
  const matched = new Map<string, EditorLayout['nodes'][number]>();
  for (const [id, key] of keys) {
    const entry = savedNodes.get(key);
    if (entry) matched.set(id, entry);
  }
  const restoredPositions = [...matched.values()].map(item => item.position);
  const overlaps = (a: Point, b: Point) => Math.abs(a.x - b.x) < 270 && Math.abs(a.y - b.y) < 120;
  const displaced = project.nodes.filter(node => !matched.has(node.id) && restoredPositions.some(position => overlaps(position, node.position)));
  const right = Math.max(0, ...project.nodes.map(node => (matched.get(node.id)?.position || node.position).x));
  const displacedPositions = new Map(displaced.map((node, index) => [node.id, { x: right + 300, y: 60 + index * 140 }]));
  const nodes = project.nodes.map(node => {
    const item = matched.get(node.id);
    if (!item) return displacedPositions.has(node.id) ? { ...node, position: displacedPositions.get(node.id)! } : node;
    const { componentType, params } = node.data;
    const module = item.module;
    const data = module && module.topology === moduleTopology(componentType, params)
      ? { ...node.data, params: { ...params, layout: JSON.stringify(module.layout) } }
      : node.data;
    return { ...node, position: item.position, data };
  });
  const edges = project.edges.map(edge => {
    const key = edgeKey(edge, keys);
    const bendpoints = key ? savedEdges.get(key) : undefined;
    return bendpoints && matched.has(edge.source) && matched.has(edge.target)
      ? { ...edge, data: { ...edge.data, bendpoints } } : edge;
  });
  return { nodes, edges };
}
