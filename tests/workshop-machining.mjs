import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { buildSync } from 'esbuild';
const bundle = buildSync({
  stdin: {
    contents: [
      'compile',
      'assembly',
      'construction',
      'structure',
      'machining/profile',
      'machining/mass',
      'machining/geometry',
      'machining/jobs',
      'machining/apply',
      'machining/drawing',
    ]
      .map((x) => "export * from './" + x + "'")
      .join('\n'),
    resolveDir: resolve('client/src/workshop'),
  },
  format: 'esm',
  bundle: true,
  write: false,
});
const api = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
);
const {
  parts: [upper, lower, plate, tube],
} = api.base();
const frame = api.fromLegacy(),
  original = JSON.stringify(frame);
const near = (x, y, tol = 1e-7) => assert.ok(Math.abs(x - y) < tol, x + ' vs ' + y);
const details = (f) => api.balance(0, api.zeroOffsets(), undefined, undefined, f);
const q = api.quat([0, 0, 0]);
assert.deepEqual(
  [api.boardSizes.length, api.boardGauges.length, api.roundSizes.length, api.lengths.length],
  [12, 10, 16, 8],
);
for (const [w, h] of api.boardSizes)
  for (const t of api.boardGauges) api.validateJob({ ...plate, w, h, t }, 'plate');
for (const [dia, t] of api.roundSizes)
  for (const stock of api.lengths) api.validateJob({ ...tube, dia, t, stock }, 'tube');
api.validateJob(upper, 'center');
api.validateJob(lower, 'center');
assert.match(api.invalid({ ...upper, w: 100, h: 100 }), /安装孔/);
assert.match(api.invalid({ ...tube, t: 11 }), /壁厚/);
assert.match(api.invalid({ ...tube, stock: 280 }), /长度/);
for (const poly of [
  [
    [0, 0],
    [30, 30],
    [0, 20],
    [40, 0],
  ],
  [
    [0, 0],
    [20, 0],
    [1, 0],
    [10, 20],
  ],
])
  assert.ok(api.badPoly(poly));
const rectangle = { ...plate, r: 0, w: 150, h: 100, t: 2 };
const job = { ...rectangle, features: [{ kind: 'hole', name: '通孔', x: 40, y: 0, d: 10 }] };
const ref = api.jobMass(rectangle, q);
near(ref.kg, 0.048);
near(ref.intrinsic[0], (0.048 * (150 ** 2 + 4)) / 12e6);
near(ref.intrinsic[2], (0.048 * (150 ** 2 + 100 ** 2)) / 12e6);
const off = api.jobMass(job, q);
near(off.kg, ref.kg - 25 * Math.PI * 2 * 1.6e-6);
near(off.delta[0], (-40 * 25 * Math.PI) / (15000 - 25 * Math.PI));
near(api.jobMass(job, api.quat([0, 0, 90])).delta[1], off.delta[0]);
near(api.jobMass(upper, q).delta[0], 0);
assert.match(api.invalid({ ...job, features: [...job.features, { ...job.features[0], x: 50 }] }), /重叠/);
assert.match(api.invalid({ ...job, features: [{ ...job.features[0], x: 70 }] }), /越过/);
const single = api.applyJobs(frame, [{ index: 0, job: upper }], true, 0).frame;
assert.equal(single.plates.lower, undefined);
near(details(single).mass - details(frame).mass, api.weight(upper)[1] / 1000 - 0.03);
const custom = api.applyJobs(single, [{ index: 2, job: { ...job, rho: 1.75 } }], true, 0).frame;
near(details(custom).mass - details(single).mass, (off.kg * 1.75) / 1.6);
assert.throws(() =>
  api.applyJobs(
    frame,
    [
      { index: 0, job: upper },
      { index: 1, job: { ...lower, w: 100 } },
    ],
    true,
    0,
  ),
);
assert.throws(() => api.validateJob({ ...job, features: [{ ...job.features[0], name: '<img>' }] }, 'plate'));
const opening = { kind: 'radial', name: '径向孔', x: 50, y: 0, d: 4, both: true };
const slot = { kind: 'long', name: '槽', x: 160, y: 179, d: 6, l: 30 };
const drilled = { ...tube, stock: 500, l: 265, features: [opening, slot] };
const half = api.jobMass({ ...tube, features: [{ ...opening, both: false }] }, q);
const both = api.jobMass({ ...tube, features: [opening] }, q);
near(api.jobMass(tube, q).kg - half.kg, half.kg - both.kg);
near(both.delta[2], 0);
assert.ok(half.delta[2] < 0 && half.delta[1] > 0);
assert.match(api.invalid({ ...drilled, features: [slot, { ...slot, y: -179 }] }), /重叠/);
assert.match(api.invalid({ ...drilled, l: 166 }), /超出管端/);
assert.match(api.invalid({ ...drilled, features: [{ ...opening, d: 20 }] }), /管内径/);
const cut = api.applyJobs(custom, [{ index: 3, target: 1, job: drilled }], true, 0).frame;
const a = api.layout(custom)[0],
  b = api.layout(cut)[0];
for (let i = 0; i < 3; i++) {
  near(a.ends[0][i], b.ends[0][i]);
  near(cut.poses[0].position[i], b.ends[1][i] - a.ends[1][i]);
}
near(cut.items[1].position[1] + drilled.l / 2, 44);
near(cut.items[4].position[1] - drilled.l / 2, -21);
near(b.grams, api.weight(drilled)[1]);
assert.throws(
  () => api.applyJobs(frame, [{ index: 3, target: 1, job: { ...tube, l: 30 } }], true, 0),
  /管夹/,
);
assert.equal(JSON.stringify(frame), original);
const compiled = api.compileAssembly({
  ...api.initialAssembly,
  frame: cut,
  offsets: cut.poses.slice(0, 14).map((t) => t.position),
});
const json = JSON.parse(compiled['assembly.json']);
api.validateFrame(json.assembly.frame);
assert.deepEqual(api.designId(json.assembly.frame), api.designId(cut));
assert.equal(json.assembly.frame.items[0].machining.features[1].id, 2);
assert.equal(json.assembly.frame.items.at(-1).plate.rho, 1.75);
api.remember(cut);
assert.deepEqual(api.designId(api.recall(api.designId(cut))), api.designId(cut));
// Each oriented edge should have exactly one matching opposite face. Integrate
// signed tetrahedra as an independent check of the mesh and the mass estimate.
function checkSolid(mesh, p) {
  const v = mesh.attributes.position,
    edges = new Map();
  let volume = 0;
  for (let i = 0; i < v.count; i += 3) {
    const points = [0, 1, 2].map((j) => [v.getX(i + j), v.getY(i + j), v.getZ(i + j)]);
    const [a, b, c] = points;
    for (let k = 0; k < 3; k++) {
      volume += (a[k] * (b[(k + 1) % 3] * c[(k + 2) % 3] - b[(k + 2) % 3] * c[(k + 1) % 3])) / 6;
      const name = (t) => t.map((x) => Math.round(x * 1e5)).join(',');
      const from = name(points[k]),
        to = name(points[(k + 1) % 3]);
      if (from === to) continue;
      const key = [from, to].sort().join('/');
      edges.set(key, (edges.get(key) ?? 0) + (from < to ? 1 : -1));
    }
  }
  const leaks = [...edges].filter(([, n]) => n !== 0);
  assert.equal(leaks.length, 0, JSON.stringify(leaks.slice(0, 4)));
  const ratio = (volume * api.rhoOf(p)) / 1000 / api.weight(p)[1];
  near(ratio, 1, 0.002);
}
for (const board of [upper, lower, job]) checkSolid(api.boardGeometry(board), board);
for (const t of [tube, drilled, { ...drilled, features: [opening, { ...opening, y: 90, x: 51 }, slot] }])
  checkSolid(api.tubeGeometry(t), t);
const dxf = api.drawing(upper);
assert.match(dxf, /\$INSUNITS\r\n70\r\n4/);
assert.equal(dxf.split('\r\nCIRCLE\r\n').length - 1, 9);
assert.match(dxf, /10\r\n78\r\n20\r\n82\r\n40\r\n2.1/);
assert.match(api.holeTable(drilled), /22,1,500,265,径向孔,50,0,4,,2/);
assert.match(api.drawing(drilled), /ZERO_DEG/);
console.log(
  'Stock, validation, net mass, inertia, assembly round-trip, manifold geometry, DXF and tube CSV passed',
);
