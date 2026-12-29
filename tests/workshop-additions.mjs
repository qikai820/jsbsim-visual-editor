import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = mkdtempSync(join(tmpdir(), 'workshop-additions-'));
const dir = join(tmp, 'aviation');
const runtime = process.env.WORKSHOP_RUNTIME || resolve('../jsbsim_realtime/build/pc-mujoco/bin/jsbsim_realtime');
try {
  const outfile = join(tmp, 'assembly.cjs');
  buildSync({
    stdin: {
      contents: ['assembly', 'compile', 'construction', 'additions', 'voliro/model', 'w6/model', 'sensors']
        .map(s => "export * from './" + s + "';")
        .join('\n'),
      resolveDir: resolve('client/src/workshop'),
    },
    bundle: true,
    platform: 'node',
    outfile,
  });
  const api = createRequire(import.meta.url)(outfile);
  const ref = { pack: 'fixture', part: 'mass', version: '1', category: 'sensor', model: 'Test', vendor: 'Test' };
  const items = [
    { ...api.identity(), kind: 'catalog', ref, grams: 200, id: 1, position: [250, 100, 90], rotation: [0, 0, 90] },
    { ...api.identity(), kind: 'catalog', ref, grams: 100, id: 2, parent: 1, position: [100, 0, 0] },
  ];
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' vs ' + b);
  const voliro = api.defaultVoliro();
  const robot = api.defaultW6();
  const missing = (model, id) => ({ ...model, installed: model.installed.filter(m => m !== id), additions: items });
  api.checkVoliro(missing(voliro, 'gear'), true);
  api.checkW6(missing(robot, 2), true);
  assert.throws(() => api.checkVoliro(missing(voliro, 'right'), true), /缺少动力舱/);
  assert.throws(() => api.checkW6(missing(robot, 4), true), /上级连接件/);
  assert.throws(() => api.compileAssembly(missing(voliro, 'gear')), /待安装/);
  assert.throws(() => api.compileAssembly(missing(robot, 2)), /待安装/);
  const base = api.memberFrame();
  base.bench = true;
  const bench = { ...api.initialAssembly, standalone: true, frame: base };
  const add = (model, items) =>
    model.standalone ? { ...model, frame: { ...base, items } } : { ...model, additions: items };
  for (const model of [api.defaultVoliro(), api.defaultW6(), bench]) {
    const before = JSON.parse(api.compileAssembly(model)['assembly.json']);
    const files = api.compileAssembly(add(model, items), '07');
    const report = JSON.parse(files['assembly.json']);
    const name = report.model || report.name;
    const main = files['aircraft/' + name + '/' + name + '.xml'];
    assert.ok(main);
    const num = (xml, re) => Number(xml.match(re)[1]);
    const mass = before.massKg ?? before.estimates.airframeMassKg;
    near(num(main, /<emptywt[^>]*>([^<]+)/), mass + 0.3);
    const pos = report.members.at(-1).massCenterMm;
    pos.forEach((v, i) => near(v, [250, 200, 90][i]));
    const bindings = report.bindings.filter(b => b.id.startsWith('member-'));
    assert.deepEqual(
      bindings.map(b => b.grams),
      [200, 100],
    );
    assert.ok(bindings.every(b => b.file === 'aircraft/' + name + '/' + name + '.xml'));
    const oldCg = before.cgFluM ?? [0, 0, -0.009];
    const updated = report.cgFluM ?? [
      report.estimates.cgMm[1] / 1000,
      -report.estimates.cgMm[0] / 1000,
      report.estimates.cgMm[2] / 1000,
    ];
    updated.forEach((v, i) => near(v, (oldCg[i] * mass + [0.04, -0.075, 0.027][i]) / (mass + 0.3)));
    const tensor = report.inertiaKgM2 ?? report.estimates.inertiaDiagonalKgM2;
    const original = before.inertiaKgM2 ?? before.estimates.inertiaDiagonalKgM2;
    tensor.forEach((v, i) => assert.ok(v > original[i]));
    if (model.kind === 'w6' || model.standalone) {
      const urdf = files['aircraft/' + name + '/' + (model.standalone ? 'arm.urdf' : 'w6.urdf')];
      const root = model.standalone ? 'pedestal' : 'Body';
      const link = urdf.split('<link name="' + root + '">')[1].split('</link>')[0];
      near(num(link, /<mass value="([^"]+)/), (model.standalone ? 1 : before.bindings[0].grams / 1000) + 0.3);
    }
    assert.throws(() => api.compileAssembly(add(model, [items[1]])), /未找到/);
    assert.throws(() => api.compileAssembly(add(model, [{ ...items[0], parent: 2 }, items[1]])), /循环/);
    for (const [path, body] of Object.entries(files)) {
      const dest = join(dir, path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, body);
    }
    if (!process.argv.includes('--compile-only')) {
      const output = execFileSync(
        runtime,
        ['--root', dir, '--model', name, '--steps', '190', '--output', tmp, '--no-realtime', '--no-network'],
        { timeout: 20000, encoding: 'utf8' },
      );
      const result = JSON.parse(output.match(/^RESULT (.+)$/m)[1]);
      assert.equal(result.steps, 190);
      assert.equal(result.error, '');
    }
    console.log(name, '+300 g, parent rotation, CG and diagonal inertia, bindings and invalid graphs passed');
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
