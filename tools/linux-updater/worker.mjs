const route = /^\/v1\/(beta|stable)\/(linux-x86_64\.json|(?:tickets|objects)\/[a-f0-9]{64})$/;
const encoder = new TextEncoder();
const noCache = { "Cache-Control": "private, no-store, no-transform" };

function response(status, headers = {}) {
  return new Response(null, { status, headers: { ...noCache, ...headers } });
}

function authorized(request, secret) {
  const actual = encoder.encode(request.headers.get("Authorization") ?? "");
  const expected = encoder.encode(`Bearer ${secret}`);
  return actual.length === expected.length && crypto.subtle.timingSafeEqual(actual, expected);
}

// KV deployments use immutable, content-addressed 8 MiB parts. Only the
// signed channel index changes when a fully uploaded release is promoted.
const partSize = 8 * 1024 * 1024;
async function streamParts(kv, key, size, offset, writable) {
  try {
    for (let index = Math.floor(offset / partSize); index * partSize < size; index++) {
      const part = key + '/' + index;
      const skip = Math.max(0, offset - index * partSize);
      if (skip) {
        const bytes = await kv.get(part, 'arrayBuffer');
        if (!bytes || bytes.byteLength !== Math.min(partSize, size - index * partSize)) throw Error('Invalid part');
        const writer = writable.getWriter();
        try { await writer.write(new Uint8Array(bytes, skip)); } finally { writer.releaseLock(); }
      } else {
        const body = await kv.get(part, 'stream');
        if (!body) throw Error('Missing part');
        await body.pipeTo(writable, { preventClose: true });
      }
    }
    await writable.close();
  } catch (error) {
    await writable.abort(error).catch(() => {});
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const match = route.exec(url.pathname);
    if (!match || url.search) return response(404);
    if (request.method !== "GET") return response(405, { Allow: "GET" });
    if (!env.JVE_UPDATE_TOKEN || env.JVE_UPDATE_TOKEN.length < 32) return response(503);
    if (!authorized(request, env.JVE_UPDATE_TOKEN)) {
      return response(401, { "WWW-Authenticate": "Bearer" });
    }
    if (!env.RELEASES && !env.RELEASE_KV) return response(503);

    const [, channel, endpoint] = match;
    const feedKey = `jve/${channel}.json`;
    let feed;
    if (env.RELEASE_KV) {
      const bytes = await env.RELEASE_KV.get(feedKey, 'arrayBuffer');
      if (!bytes) return response(404);
      if (bytes.byteLength > 128 * 1024) return response(503);
      feed = new Response(bytes);
    } else {
      feed = await env.RELEASES.get(feedKey);
      if (!feed) return response(404);
      if (feed.size > 128 * 1024) {
        await feed.body.cancel();
        return response(503);
      }
    }
    if (endpoint === "linux-x86_64.json") {
      return new Response(feed.body, {
        headers: { ...noCache, "Content-Type": "application/json" },
      });
    }

    const [action, digest] = endpoint.split("/");
    // The client verifies this signed envelope. The private bucket also limits
    // which objects the Worker can serve to those listed in the active feed.
    let size;
    try {
      const envelope = await feed.json();
      const payload = Uint8Array.from(atob(envelope.payload), (byte) => byte.charCodeAt(0));
      const release = JSON.parse(new TextDecoder().decode(payload));
      const object = [release.full, ...Object.values(release.delta)]
        .find((item) => item.sha256 === digest);
      if (!object) return response(404);
      size = object.size;
    } catch {
      return response(503);
    }
    if (!Number.isSafeInteger(size) || size <= 0 || size > 2 ** 31) return response(503);
    if (action === "tickets") {
      // The existing updater interprets a null URL as a same-origin download.
      return Response.json({ url: null }, { headers: noCache });
    }

    const range = request.headers.get("Range");
    const offsetMatch = range === null ? null : /^bytes=(\d+)-$/.exec(range);
    const offset = offsetMatch ? Number(offsetMatch[1]) : 0;
    if ((range !== null && !offsetMatch) || offset >= size) {
      return response(416, { "Content-Range": `bytes */${size}` });
    }
    const key = `jve/${digest}`;
    const headers = {
      ...noCache,
      "Content-Type": "application/octet-stream",
      "Accept-Ranges": "bytes",
    };
    if (range !== null) headers["Content-Range"] = `bytes ${offset}-${size - 1}/${size}`;
    // A fixed-length stream lets Workers emit Content-Length and keeps bundle
    // bytes out of the Worker's memory. curl uses the length when resuming.
    const { readable, writable } = new FixedLengthStream(size - offset);
    if (env.RELEASE_KV) {
      void streamParts(env.RELEASE_KV, key, size, offset, writable);
    } else {
      const object = await env.RELEASES.get(key, offset ? { range: { offset } } : undefined);
      if (!object) return response(404);
      if (object.size !== size) {
        await object.body.cancel();
        return response(503);
      }
      object.body.pipeTo(writable).catch(() => {});
    }
    return new Response(readable, { status: range === null ? 200 : 206, headers });
  },
};
