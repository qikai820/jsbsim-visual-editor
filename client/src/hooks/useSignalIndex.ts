import { useEffect, useMemo, useState } from 'react';
import { useLanguage } from '../i18n';
import { useFlowStore } from '../store/flowStore';
import { indexGraphSignals, indexSubFileSignals, indexXmlSignals, mergeSignalIndexes, runtimeSignalIndex } from '../utils/signalIndex';
import type { Node } from '@xyflow/react';
import type { AircraftNodeData, ProjectXmlFile, SubFile } from '../types';
import type { SignalEntry } from '../utils/signalIndex';

let sharedIndex: { nodes: Node<AircraftNodeData>[]; files: ProjectXmlFile[]; subFiles: SubFile[]; runtimeKey: string; isZh: boolean; entries: SignalEntry[] } | null = null;
let xmlCache: { files: ProjectXmlFile[]; entries: SignalEntry[] } | null = null;
let graphCache: { nodes: Node<AircraftNodeData>[]; isZh: boolean; entries: SignalEntry[] } | null = null;
let subFileCache: { files: SubFile[]; entries: SignalEntry[] } | null = null;
function sameSignalNodes(a: Node<AircraftNodeData>[], b: Node<AircraftNodeData>[]): boolean {
  return a.length === b.length && a.every((node, index) =>
    node.id === b[index].id && node.data.params === b[index].data.params &&
    node.data.label === b[index].data.label && node.data.componentType === b[index].data.componentType);
}
function projectSignalIndex(nodes: Node<AircraftNodeData>[], files: ProjectXmlFile[], subFiles: SubFile[], runtimePaths: string[], isZh: boolean): SignalEntry[] {
  const runtimeKey = runtimePaths.join('\n');
  if (sharedIndex?.nodes === nodes && sharedIndex.files === files && sharedIndex.subFiles === subFiles &&
      sharedIndex.runtimeKey === runtimeKey && sharedIndex.isZh === isZh)
    return sharedIndex.entries;
  if (xmlCache?.files !== files) xmlCache = { files, entries: indexXmlSignals(files) };
  if (!graphCache || graphCache.isZh !== isZh || !sameSignalNodes(graphCache.nodes, nodes))
    graphCache = { nodes, isZh, entries: indexGraphSignals(nodes, isZh) };
  if (subFileCache?.files !== subFiles) subFileCache = { files: subFiles, entries: indexSubFileSignals(subFiles) };
  const entries = mergeSignalIndexes(xmlCache.entries, graphCache.entries,
    subFileCache.entries, runtimeSignalIndex(runtimePaths, isZh));
  sharedIndex = { nodes, files, subFiles, runtimeKey, isZh, entries };
  return entries;
}

function readRuntimePaths(): string[] {
  if (typeof localStorage === 'undefined') return [];
  const paths = new Set<string>();
  for (const key of ['jsbsim-available-variables', 'jsbsim-global-variables']) {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || '[]');
      if (Array.isArray(saved)) saved.forEach(path => { if (typeof path === 'string') paths.add(path); });
    } catch { /* Ignore a corrupt legacy cache. */ }
  }
  return [...paths];
}

/** One project-wide index shared by all signal inputs. Unsaved graph edits are
 * included immediately; runtime paths are labeled as cached observations. */
export function useSignalIndex() {
  const { isZh } = useLanguage();
  const nodes = useFlowStore(state => state.nodes);
  const xmlFiles = useFlowStore(state => state.xmlFiles);
  const subFiles = useFlowStore(state => state.subFiles);
  const [runtimePaths, setRuntimePaths] = useState(readRuntimePaths);

  useEffect(() => {
    const refresh = () => setRuntimePaths(readRuntimePaths());
    window.addEventListener('jsbsim-variables-updated', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('jsbsim-variables-updated', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  return useMemo(() => projectSignalIndex(nodes, xmlFiles, subFiles, runtimePaths, isZh), [xmlFiles, nodes, subFiles, runtimePaths, isZh]);
}
