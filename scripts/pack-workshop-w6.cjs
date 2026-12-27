// Regenerate the checked-in W6 mesh asset from the original CAD export.
// Usage: node scripts/pack-workshop-w6.cjs /path/to/W6
const { readFileSync: read, writeFileSync: write } = require('node:fs');
const { resolve, join } = require('node:path');
const { MeshoptSimplifier: simplify } = require('meshoptimizer');
const { gzipSync } = require('node:zlib');
const assert = require('node:assert/strict');
if (!process.argv[2]) throw Error('Specify the directory containing W6.glb and parts.json');
const cad = resolve(process.argv[2]);
// Compact the six detailed STEP motor meshes only for interactive rendering.
async function pack(reference) {
  await simplify.ready;
  const data = read(join(cad, 'W6.glb'));
  const end = data.readUInt32LE(12) + 20;
  const gltf = JSON.parse(data.subarray(20, end));
  const bin = data.subarray(end + 8);
  assert.deepEqual(gltf.nodes.map((o) => o.name).sort(), reference);
  const accessor = (id) => {
    const a = gltf.accessors[id],
      view = gltf.bufferViews[a.bufferView];
    const off = bin.byteOffset + (view.byteOffset || 0) + (a.byteOffset || 0);
    if (a.componentType === 5126) return new Float32Array(bin.buffer, off, a.count * 3);
    return a.componentType === 5123
      ? Uint32Array.from(new Uint16Array(bin.buffer, off, a.count))
      : new Uint32Array(bin.buffer, off, a.count);
  };
  const buffers = [],
    records = [];
  let faces = 0;
  for (const node of gltf.nodes) {
    const p = gltf.meshes[node.mesh].primitives[0];
    const pos = accessor(p.attributes.POSITION),
      normals = accessor(p.attributes.NORMAL);
    let index = accessor(p.indices);
    if (/Hip|WheelMotor/.test(node.name)) [index] = simplify.simplify(index, pos, 3, 3 * 17000, 0.002);
    const [map, n] = simplify.compactMesh(index);
    const xyz = new Int16Array(3 * n),
      ns = new Int8Array(3 * n);
    for (let i = 0; i < map.length; i++)
      if (map[i] !== 0xffffffff) {
        for (let j = 0; j < 3; j++) {
          const a = map[i] * 3 + j,
            b = i * 3 + j;
          assert.ok(Math.abs(pos[b]) < 512);
          xyz[a] = Math.round(pos[b] * 64);
          ns[a] = Math.round(normals[b] * 127);
        }
      }
    assert.ok(n < 65536);
    for (const a of [xyz, ns, new Uint16Array(index)]) {
      buffers.push(Buffer.from(a.buffer));
      if (a.byteLength % 2) buffers.push(Buffer.alloc(1));
    }
    faces += index.length / 3;
    records.push([node.name, p.material, n, index.length]);
  }
  console.log('Preview triangles', faces);
  return {
    records,
    materials: gltf.materials.map((m) => ({ name: m.name, ...m.pbrMetallicRoughness })),
    blob: gzipSync(Buffer.concat(buffers)).toString('base64'),
  };
}
pack(
  JSON.parse(read(join(cad, 'parts.json')))
    .map((p) => p[0])
    .sort(),
).then((data) => {
  write(join(__dirname, '../client/src/workshop/w6/cad.json'), JSON.stringify(data) + '\n');
});
