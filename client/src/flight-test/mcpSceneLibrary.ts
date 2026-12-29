type SyncRequest = (id: string, spawn: number | undefined, instance: string, guard: () => Promise<void>) => Promise<unknown>;
let owner: SyncRequest | undefined;

export function installMcpSceneLibrary(handler: SyncRequest) {
  owner = handler;
  return () => { if (owner === handler) owner = undefined; };
}

export async function requestSceneSync(...args: Parameters<SyncRequest>) {
  const deadline = performance.now() + 8000;
  while (!owner && performance.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!owner) throw Error('场景工作区未就绪');
  return owner(...args);
}
