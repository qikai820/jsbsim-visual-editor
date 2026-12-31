import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import { test } from 'node:test';
import worker from './worker.mjs';

// Minimal Workers API shims for the two server-side storage paths.
Object.defineProperty(globalThis, 'crypto', { value: { subtle: { timingSafeEqual } }, configurable: true });
globalThis.FixedLengthStream = class extends TransformStream {
  constructor(length) {
    super({
      transform(bytes, output) { length -= bytes.byteLength; output.enqueue(bytes); },
      flush() { assert.equal(length, 0); },
    });
  }
};
const token = 'x'.repeat(42);
const digest = 'a'.repeat(64);
const asset = Buffer.concat([Buffer.alloc(8 * 1024 * 1024, 17), Buffer.from('second part')]);
const release = { full: { sha256: digest, size: asset.length }, delta: {} };
const feed = Buffer.from(JSON.stringify({ payload: Buffer.from(JSON.stringify(release)).toString('base64') }));
const parts = new Map([
  ['jve/beta.json', feed],
  ['jve/' + digest + '/0', asset.subarray(0, -11)],
  ['jve/' + digest + '/1', asset.subarray(-11)],
]);
const kv = {
  async get(key, type) {
    const bytes = parts.get(key);
    if (!bytes) return null;
    const blob = new Blob([bytes]);
    return type === 'stream' ? blob.stream() : blob.arrayBuffer();
  },
};
const r2 = {
  async get(key, options) {
    const bytes = key === 'jve/beta.json' ? feed : key === 'jve/' + digest ? asset : null;
    if (!bytes) return null;
    const response = new Response(bytes.subarray(options?.range?.offset ?? 0));
    return Object.assign(response, { size: bytes.length });
  },
};

for (const storage of [{ RELEASE_KV: kv }, { RELEASES: r2 }]) {
  test(Object.keys(storage)[0] + ' verifies access and supports resumable downloads', async () => {
    const env = { ...storage, JVE_UPDATE_TOKEN: token };
    const get = (path, headers = {}) => worker.fetch(new Request('https://updates.example/v1/beta/' + path,
      { headers: { Authorization: 'Bearer ' + token, ...headers } }), env);
    assert.equal((await get('linux-x86_64.json', { Authorization: '' })).status, 401);
    assert.equal(await (await get('linux-x86_64.json')).text(), feed.toString());
    assert.deepEqual(await (await get('tickets/' + digest)).json(), { url: null });
    assert.equal((await get('objects/' + '0'.repeat(64))).status, 404);
    const path = 'objects/' + digest;
    assert.deepEqual(Buffer.from(await (await get(path)).arrayBuffer()), asset);
    for (const offset of [asset.length - 18, asset.length - 11, asset.length - 3]) {
      const response = await get(path, { Range: 'bytes=' + offset + '-' });
      assert.equal(response.status, 206);
      assert.equal(response.headers.get('Content-Range'), `bytes ${offset}-${asset.length - 1}/${asset.length}`);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), asset.subarray(offset));
    }
    assert.equal((await get(path, { Range: 'bytes=' + asset.length + '-' })).status, 416);
  });
}
