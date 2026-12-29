// Generate the same files used by the desktop binding command.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';

const dir = mkdtempSync(join(tmpdir(), 'workshop-slots-'));
try {
  const outfile = join(dir, 'generator.cjs');
  buildSync({
    stdin: {
      contents: `export * from './workshop/compile'; export * from './workshop/assembly';
        export * from './workshop/voliro/model'; export * from './workshop/w6/model'; export * from './sim/sceneSignals';`,
      resolveDir: resolve('client/src'),
    },
    bundle: true, platform: 'node', outfile,
  });
  const api = createRequire(import.meta.url)(outfile);
  const quad = api.initialAssembly;
  assert.throws(() => api.compileAssembly(quad, '33'));
  const packages = {};
  const paths = new Set();
  for (const [id, assembly] of [['03', quad], ['04', {...quad, prop:2}], ['05', {...quad, standalone:true}], ['32', api.defaultVoliro()], ['06', api.defaultW6()], ['07', {...api.defaultW6(),articulated:true}]]) {
    const base = api.modelName(assembly);
    const model = base + '_' + id;
    const files = api.compileAssembly(assembly, id);
    assert.ok(files['aircraft/'+model+'/'+model+'.xml'].includes('fdm_config name="'+model+'"'));
    assert.ok(files['scripts/'+model+'.xml'].includes('aircraft="'+model+'"'));
    assert.deepEqual(api.sceneMonitorPlan({model, instance:id}), api.sceneMonitorPlan({model:base, instance:id}));
    if(base==='WorkshopW6'){
      const xml=files['aircraft/'+model+'/'+model+'.xml'];
      const cfg=JSON.parse(files['config/models/'+model+'.json']);
      const robot=files['aircraft/'+model+'/w6.urdf'];
      assert.equal(!!cfg.dynamics,!assembly.articulated);
      assert.equal(xml.includes('<urdf '),!!assembly.articulated);
      assert.equal((robot.match(/<loop /g)||[]).length,assembly.articulated?2:0);
      assert.equal((robot.match(/type="(?:continuous|revolute)"/g)||[]).length,assembly.articulated?10:2);
    }
    packages[model] = files;
    for (const [name, body] of Object.entries(files)) {
      const path = name === 'assembly.json' ? 'aircraft/'+model+'/assembly.json' : name;
      assert.ok(!paths.has(path), 'Shared output '+path);
      paths.add(path);
      mkdirSync(dirname(join(dir,path)), {recursive:true});
      writeFileSync(join(dir,path), body);
    }
  }
  assert.notEqual(packages.WorkshopQuad_03['engine/WorkshopProp_03.xml'], packages.WorkshopQuad_04['engine/WorkshopProp_04.xml']);
  if (process.argv.includes('--json')) {
    process.stdout.write(JSON.stringify(packages));
  } else {
    const runtime = process.env.WORKSHOP_RUNTIME || resolve('../jsbsim_realtime/build/pc-bullet/bin/jsbsim_realtime');
    for (const model of Object.keys(packages)) {
      const logs = mkdtempSync(join(tmpdir(), 'slot-run-'));
      try {
        for (const launch of [['--model', model], ['--script', model+'.xml']]) {
          const stdout = execFileSync(runtime, ['--root', dir, ...launch, '--steps','190','--output',logs,'--no-network','--no-realtime'],
            {encoding:'utf8', timeout:20000});
          const result = JSON.parse(stdout.match(/^RESULT (.+)$/m)[1]);
          assert.equal(result.model, model);
          assert.equal(result.steps, 190);
          assert.equal(result.error, '');
          console.log(model, launch[0], result.steps, 'steps');
        }
      } finally { rmSync(logs, {recursive:true,force:true}); }
    }
  }
} finally { rmSync(dir,{recursive:true,force:true}); }
