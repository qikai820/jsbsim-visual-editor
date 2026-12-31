import type { CameraMode } from './flightSceneState';
import type { SceneDocument, SpawnPoint } from './sceneDocument';

export type { SpawnPoint } from './sceneDocument';
export type SceneEntry = { id: string; name: string; file?: string; thumbnail?: string; roof?: string; spawns?: SpawnPoint[] };
export type SceneKey = { id: string; bundle: string };
export type SceneManifest = SceneKey & { revision: number };
export type SceneReport = { model: string; request_id: number; load_state: string; message?: string;
  scene?: SceneManifest & { camera: 'ready' | 'disabled' | 'failed'; lidar: 'ready' | 'disabled' | 'failed' } };
export type SceneBoard = { connected: boolean; supported: boolean; state?: string; canReload: boolean; report?: SceneReport };
export type SceneView = { mode: CameraMode; roofHidden: boolean; spawn: number };

export const AIRFIELD_REVISION = 3868584921;
export const AIRFIELD_BUNDLE = '78aaee1a152c06a85c9f918e';
export const SCENE_LIBRARY_ASSETS = `${import.meta.env.BASE_URL}scenery/scene-library/`;
export const DEFAULT_SCENE: SceneEntry = {
  id: 'pucheng-two-blades-slam', name: '陆上场地 · 蒲城完整双叶片（SLAM 地标）',
  file: 'pucheng-two-blades-slam.scene.json', thumbnail: 'pucheng-two-blades-slam.jpg',
  spawns: [{ name: '巡检起降坪', east: 0, south: 0, height: 0, yaw: 0 }],
};

export const BUILTIN_SCENES: SceneEntry[] = [
  { id: 'airfield', name: '综合试验场', file: 'airfield.scene.json', thumbnail: 'airfield.png' },
  { id: 'warehouse', name: '工业仓库 · 室内导航', file: 'warehouse.scene.json', thumbnail: 'warehouse.jpg', roof: 'warehouse-roof', spawns: [
    { name: '中央交叉通道', east: -7, south: 0, height: 0, yaw: 0 },
    { name: '货架通道入口', east: 22, south: 5, height: 0, yaw: 270 },
    { name: '装卸区', east: -39, south: 10, height: 0, yaw: 90 },
  ] },
  DEFAULT_SCENE,
];

const LIBRARY_PREFS = 'jsbsim-scene-library-v1';
type Preferences = { defaultId: string; defaultChosen?: boolean; entries: SceneEntry[]; views: Record<string, SceneView>;
  modelSpawns?: Record<string, Record<string, Record<string, number>>> };
export function readScenePreferences(): Preferences {
  try {
    const prefs = JSON.parse(localStorage.getItem(LIBRARY_PREFS) ?? 'null') as Preferences | null;
    if (prefs && Array.isArray(prefs.entries) && prefs.views && typeof prefs.defaultId === 'string') {
      // Older clients also saved the factory airfield when only the camera changed.
      const defaultId = prefs.defaultId === 'airfield' && !prefs.defaultChosen ? DEFAULT_SCENE.id : prefs.defaultId;
      return { ...prefs, defaultId, entries: prefs.entries.filter(entry => /^custom-[a-f0-9]{24}$/.test(entry.id) && typeof entry.name === 'string') };
    }
  } catch { /* Fall back to the bundled scene. */ }
  return { defaultId: DEFAULT_SCENE.id, entries: [], views: {} };
}

export function writeScenePreferences(prefs: Preferences) {
  localStorage.setItem(LIBRARY_PREFS, JSON.stringify(prefs));
}

export function newSceneEntry(document: SceneDocument, source?: SceneEntry): SceneEntry {
  const id = `custom-${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
  return { id, name: document.name, roof: source?.roof, spawns: document.spawns ?? source?.spawns, thumbnail: source?.thumbnail };
}

export function sceneDocumentStore<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open('jsbsim-scene-library', 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore('documents');
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result, transaction = db.transaction('documents', mode);
      const work = action(transaction.objectStore('documents'));
      transaction.oncomplete = () => { db.close(); resolve(work.result); };
      transaction.onabort = () => { db.close(); reject(transaction.error ?? work.error); };
    };
  });
}

async function sha256Text(source: string) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source)));
}

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const LEGACY_WAREHOUSE_EQUIPMENT = new Set([
  '1293d844f551f2fdd9e6694988b4a2087899082fd5f5638d0e2a654dd070254c',
  '131a179d0ec01e81ad9dd5f634812bf55a39337440a0c133ab65aec2f89bd3c5',
]);

export async function upgradeWarehouseEquipment(document: SceneDocument, bundled: () => Promise<SceneDocument>) {
  const equipment = document.assets.find(asset => asset.id === 'equipment'
    && asset.entry === 'warehouse-equipment.glb' && asset.files.length === 1);
  if (!equipment) return document;
  const [file] = equipment.files;
  // Upgrade only the previously bundled equipment mesh. Keep the user's
  // placement, visibility, collision settings, and any imported replacements.
  if (file.path !== equipment.entry || !LEGACY_WAREHOUSE_EQUIPMENT.has(hex(await sha256Text(file.data)))) return document;
  const replacement = (await bundled()).assets.find(asset => asset.id === equipment.id);
  if (!replacement) throw new Error('仓库货架资源缺失');
  return { ...document, assets: document.assets.map(asset => asset === equipment ? replacement : asset) };
}

export async function sceneBundleKey(id: string, document: SceneDocument): Promise<SceneKey> {
  // Display preferences and display names do not enter the simulated geometry.
  const { showBase, assets, georeference, objects } = document;
  const geometry = objects.map(({ id, assetId, builtin, seed, visible, collision, position, rotation, scale }) =>
    [id, assetId, builtin, seed, visible, collision ?? true, position, rotation, scale]);
  const source = JSON.stringify([1, showBase, georeference && [georeference.latitude, georeference.longitude, georeference.altitude],
    document.collisionRadius ?? .5, assets, geometry]);
  const digest = await sha256Text(source);
  return { id, bundle: hex(digest.subarray(0, 12)) };
}

export function geographicSpawn(point: SpawnPoint, origin: NonNullable<SceneDocument['georeference']>) {
  const wgs84EccentricitySquared = 6.69437999014e-3;
  const latitude = origin.latitude * Math.PI / 180;
  const curvature = 1 - wgs84EccentricitySquared * Math.sin(latitude) ** 2;
  const primeVertical = 6378137 / Math.sqrt(curvature);
  const meridional = primeVertical * (1 - wgs84EccentricitySquared) / curvature;
  const longitude = origin.longitude + point.east / (primeVertical * Math.cos(latitude)) * 180 / Math.PI;
  return { latitude: origin.latitude - point.south / meridional * 180 / Math.PI,
    longitude: ((longitude + 540) % 360) - 180, elevation: origin.altitude + point.height, yaw: point.yaw };
}
