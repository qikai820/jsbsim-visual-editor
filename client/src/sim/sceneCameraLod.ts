import { BufferAttribute, BufferGeometry, Vector3, type Matrix4 } from 'three';
import { MeshoptSimplifier } from 'meshoptimizer';

const maxChunkTriangles = 4096;
const minLodTriangles = 256;

type Detail = { geometry: BufferGeometry; errorMicrometres: number };
type Chunk = { geometry: BufferGeometry; details: Detail[] };

// Split by triangle centroid, keeping the original material and UV seams
// within each chunk. Small authored objects already have a useful AABB.
export function cameraGeometry(source: BufferGeometry, matrix: Matrix4): Chunk[] | undefined {
  const position = source.getAttribute('position');
  const count = source.index?.count ?? position?.count;
  if (!count || count < minLodTriangles * 3 || count % 3 ||
      source.drawRange.start || source.drawRange.count < count || !position ||
      !MeshoptSimplifier.supported) return;
  const indices = Uint32Array.from({ length: count }, (_, i) => source.index?.getX(i) ?? i);
  const world = new Float32Array(position.count * 3);
  const point = new Vector3();
  for (let i = 0; i < position.count; ++i) {
    point.fromBufferAttribute(position, i).applyMatrix4(matrix).toArray(world, i * 3);
  }
  if (!world.every(Number.isFinite)) return;
  const triangleCount = count / 3;
  const centroids = new Float32Array(count);
  for (let i = 0; i < count; i += 3) {
    for (let axis = 0; axis < 3; ++axis) {
      centroids[i + axis] = (world[3 * indices[i] + axis] +
        world[3 * indices[i + 1] + axis] + world[3 * indices[i + 2] + axis]) / 3;
    }
  }
  const chunks: Chunk[] = [];
  function split(triangles: number[]) {
    if (triangles.length <= maxChunkTriangles) {
      const chunk = new Uint32Array(triangles.length * 3);
      // Keep draw order within each chunk and keep distinct vertices at UV seams.
      triangles.sort((a, b) => a - b);
      for (const [i, t] of triangles.entries()) chunk.set(indices.subarray(t * 3, t * 3 + 3), i * 3);
      chunks.push(makeChunk(source, world, chunk));
      return;
    }
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const t of triangles) {
      for (let axis = 0; axis < 3; ++axis) {
        const value = centroids[t * 3 + axis];
        min[axis] = Math.min(min[axis], value);
        max[axis] = Math.max(max[axis], value);
      }
    }
    const span = max.map((value, i) => value - min[i]);
    const axis = span.indexOf(Math.max(...span));
    triangles.sort((a, b) => centroids[a * 3 + axis] - centroids[b * 3 + axis]);
    const middle = Math.floor(triangles.length / 2);
    split(triangles.slice(0, middle));
    split(triangles.slice(middle));
  }
  split(Array.from({ length: triangleCount }, (_, i) => i));
  return chunks;
}

function makeChunk(source: BufferGeometry, world: Float32Array, indices: Uint32Array): Chunk {
  const [remap, count] = MeshoptSimplifier.compactMesh(indices);
  const oldIndices = new Uint32Array(count);
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < remap.length; ++i) {
    const mapped = remap[i];
    if (mapped === 0xffffffff) continue;
    oldIndices[mapped] = i;
    positions.set(world.subarray(i * 3, i * 3 + 3), mapped * 3);
  }
  const geometry = subset(source, oldIndices, indices);
  const details: Detail[] = [];
  const scale = MeshoptSimplifier.getScale(positions, 3);
  let previousSize = indices.length;
  let previousError = 0;
  if (!scale || indices.length < minLodTriangles * 3) return { geometry, details };
  for (const ratio of [.35, .12]) {
    const target = Math.max(3, Math.floor(indices.length / 3 * ratio) * 3);
    const [simplified, error] = MeshoptSimplifier.simplify(indices, positions, 3, target, .03, ['LockBorder']);
    if (simplified.length >= previousSize * .85) continue;
    const errorMicrometres = Math.max(previousError, Math.ceil(error * scale * 1e6));
    if (!Number.isFinite(errorMicrometres) || errorMicrometres > 0xffffffff) continue;
    const [map, size] = MeshoptSimplifier.compactMesh(simplified);
    const retained = new Uint32Array(size);
    for (let i = 0; i < map.length; ++i)
      if (map[i] !== 0xffffffff) retained[map[i]] = oldIndices[i];
    details.push({ geometry: subset(source, retained, simplified), errorMicrometres });
    previousSize = simplified.length;
    previousError = errorMicrometres;
  }
  return { geometry, details };
}

function subset(source: BufferGeometry, vertices: Uint32Array, indices: Uint32Array) {
  const geometry = new BufferGeometry();
  for (const [name, attribute] of Object.entries(source.attributes)) {
    const size = attribute.itemSize;
    const data = new Float32Array(vertices.length * size);
    for (const [out, i] of vertices.entries()) {
      data[out * size] = attribute.getX(i);
      if (size >= 2) data[out * size + 1] = attribute.getY(i);
      if (size >= 3) data[out * size + 2] = attribute.getZ(i);
      if (size >= 4) data[out * size + 3] = attribute.getW(i);
    }
    geometry.setAttribute(name, new BufferAttribute(data, size));
  }
  geometry.setIndex(new BufferAttribute(vertices.length <= 65536 ? Uint16Array.from(indices) : indices, 1));
  return geometry;
}
