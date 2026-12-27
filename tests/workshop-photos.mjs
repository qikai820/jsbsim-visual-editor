import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';

const lib = new URL('../client/src/workshop/parts/', import.meta.url);
const { outputFiles } = buildSync({
  stdin: {
    contents: "export * from './catalog.js';export * from './productPreview.js';export * from './fastenerPack.ts';",
    resolveDir: fileURLToPath(lib),
  },
  write: false,
  bundle: true,
  format: 'esm',
});
const { catalogCategory, productModelAvailable, fastenerPack } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
);
const photos = new URL('../client/public/workshop-photos/', import.meta.url);
const json = (file) => JSON.parse(readFileSync(new URL(file, lib), 'utf8'));
const parts = readdirSync(lib)
  .filter((name) => name.endsWith('.parts.json') && name !== 'example.parts.json')
  .flatMap((name) => json(name).parts);
const index = new Map();
const assets = new Set();
for (const entry of json('productPhotos.json')) {
  assert.match(entry.file, /^[a-f0-9]{16}\.webp$/);
  assert.equal(new URL(entry.source).protocol, 'https:');
  assert.ok(entry.label && entry.ids.length);
  assert.ok(['product', 'series', 'reference'].includes(entry.match));
  for (const id of entry.ids) {
    assert.ok(!index.has(id), 'Duplicate photo for ' + id);
    index.set(id, entry);
  }
  assets.add(entry.file);
}
assert.deepEqual(new Set(readdirSync(photos)), assets);
for (const asset of assets) {
  const image = readFileSync(new URL(asset, photos));
  assert.equal(image.toString('ascii', 0, 4), 'RIFF');
  assert.equal(image.toString('ascii', 8, 12), 'WEBP');
  assert.equal(image.readUInt32LE(4) + 8, image.length);
}
// Parametric plates and fasteners use live workshop geometry as thumbnails.
const templates = json('plates.parts.json').parts;
assert.deepEqual(templates.map(p => p.visual.template), ['upperPlate','lowerPlate','carbonPlate','glassPlate']);
assert.ok(templates.every(p => p.vendor === 'Workshop' && p.kind === 'plate' && !index.has(p.id)));
const rendered = new Set(templates.map(p => p.id));
for (const part of fastenerPack.parts) {
  assert.ok(productModelAvailable(part) && !index.has(part.id));
  rendered.add(part.id);
  parts.push(part);
}
assert.deepEqual(new Set(index.keys()), new Set(parts.map((part) => part.id).filter(id => !rendered.has(id))));
const categories = new Set(parts.map(catalogCategory));
const covered = new Set();
const counts = { product: 0, series: 0, reference: 0 };
const models = {};
for (const part of parts) {
  if (rendered.has(part.id)) {
    covered.add(catalogCategory(part));
    continue;
  }
  const photo = index.get(part.id);
  if (photo.match !== 'reference') covered.add(catalogCategory(part));
  if (part.kind === 'motor') assert.notEqual(photo.match, 'reference', part.id);
  if (part.vendor === 'Workshop') assert.equal(photo.match, 'reference');
  else counts[photo.match]++;
  if (productModelAvailable(part)) models[part.kind] = (models[part.kind] || 0) + 1;
}
assert.deepEqual(covered, categories);
const sample = index.get('Scorpion-S-2503-1960KV');
assert.equal(sample.match, 'series');
assert.equal(sample.file, index.get('Scorpion-S-2503-1610KV').file);
assert.notEqual(sample.file, index.get('Scorpion-S-1804-1650KV').file);
assert.match(sample.source, /scorpionsystem\.com\/.*#page=5$/);
console.log({ categories: categories.size, assets: assets.size, counts, models });
