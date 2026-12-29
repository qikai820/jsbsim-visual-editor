// Run from the editor directory. All packages and recordings stay in a temporary directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';

const temp = mkdtempSync(join(tmpdir(), 'workshop-parts-'));
const runtime = process.env.WORKSHOP_RUNTIME || resolve('../jsbsim_realtime/build/pc-mujoco/bin/jsbsim_realtime');
try {
  const outfile = join(temp, 'builder.cjs');
  buildSync({
    stdin: {
      contents: ['compile','assembly','construction','sensors','voliro/model','parts/fastenerPack']
        .map(name => "export * from './workshop/" + name + "';").join('\n'),
      resolveDir: resolve('client/src'),
    },
    bundle: true, platform: 'node', outfile,
  });
  const api = createRequire(import.meta.url)(outfile);
  function check(assembly, count) {
    const files = api.compileAssembly(assembly, '03');
    const report = JSON.parse(files['assembly.json']);
    const map = report.bindings;
    assert.equal(map.length, count);
    assert.equal(new Set(map.map(row => row.id)).size, count);
    for (const { id, file, fields } of map) {
      assert.ok(files[file], id + ' file missing ' + file);
      for (const field of fields) {
        const target = file.endsWith('.urdf') ? '<' + field.replace('/', ' name="') + '"' : field;
        assert.ok(files[file].includes(target), id + ' missing ' + field + ' in ' + file);
      }
    }
    return { report, files };
  }
  const frame = api.fromLegacy();
  const assembly = { ...api.initialAssembly, frame };
  const initial = check(assembly, 77).report;
  const standalone = check({ ...assembly, standalone: true }, 5).report;
  assert.ok(!standalone.drive && standalone.bindings.every(p => p.file.endsWith('arm.urdf')));
  const { report: voliro, files: vtFiles } = check(api.defaultVoliro(), 12);
  const tail = vtFiles['aircraft/' + voliro.model + '/TailPropulsion.xml'];
  for (const part of ['Motor', 'Prop']) {
    const drive = voliro.model + part;
    assert.equal(tail.split('file="' + drive + '"').length - 1, 2);
    assert.ok(vtFiles['engine/' + drive + '.xml'].includes('<reversible>0</reversible>'));
  }
  const bench = vtFiles['scripts/' + voliro.model + '.xml'];
  for (const [channel, expected] of [[4, [.22, 0, 0]], [5, [0, .22, 0]]]) {
    const cmds = [...bench.matchAll(/motor-cmd\[(\d+)\]" value="([^"]+)"/g)];
    assert.deepEqual(cmds.filter(m => +m[1] === channel).map(m => +m[2]), expected);
  }
  assert.equal(voliro.bindings.find(p => p.id === 'M5').channel, 0);
  assert.equal(voliro.bindings.find(p => p.id === 'M6').channel, 1);
  assert.deepEqual(voliro.rotors.slice(4).map(r => r.hubFRDm[2]), [-.031, .031]);
  const extra = { ...api.identity(), id: 96, kind:'catalog', grams:34.6,
    ref: { pack:'reference.rotors', part:'P6C', version:'1.0.0', category:'飞控', model:'Pixhawk 6C 塑壳', vendor:'Holybro' } };
  frame.items.push(extra);
  api.attach(frame, extra, frame.items[0], 1);
  const result = check(assembly, 78).report;
  const mass = result.bindings.at(-1);
  assert.equal(mass.grams, 34.6);
  const before = initial.estimates.airframeMassKg;
  assert.ok(Math.abs(result.estimates.airframeMassKg - before - 0.0346) < 1e-8);
  for (let i = 0; i < 3; i++) {
    const expected = (before * initial.estimates.cgMm[i] + 0.0346 * mass.centerMm[i]) / (before + 0.0346);
    assert.ok(Math.abs(expected - result.estimates.cgMm[i]) < 1e-5);
  }
  assert.ok(result.estimates.inertiaDiagonalKgM2[2] > initial.estimates.inertiaDiagonalKgM2[2]);
  extra.grams = 0;
  assert.throws(() => api.checkAssembly(assembly), /附加质量/);
  extra.grams = 34.6;
  frame.items.push({ ...api.identity(), id: 97, ...api.makeSensor('lidar') },
    { ...api.identity(), id: 98, kind:'fastener', params:api.fastenerPack.parts[0].parameters });
  const mixed = check(assembly, 80).report;
  assert.equal(mixed.bindings.at(-2).role, '传感器参数');
  assert.equal(mixed.bindings.at(-1).id, 'member-98');
  api.removePiece(frame, extra);
  assert.ok(!check(assembly, 79).report.bindings.some(p => p.id === 'member-96'));

  // Hold the generated propulsion system stationary without the MuJoCo submodel.
  // Run every reference point for 2 s and measure the actual JSBSim properties.
  for (const [prop, { bench }] of api.propellers.entries()) {
    const { files, report } = check({ ...assembly, prop }, 79);
    const name = report.name, config = 'config/models/' + name + '.json';
    const model = JSON.parse(files[config]);
    const events = [...bench.samples.map(p => Array(4).fill(p.throttle_pct / 100)),
      ...[0,1,2,3].map(i => [0,1,2,3].map(j => i===j ? 0.65 : 0))];
    delete model.dynamics;
    model.mcap = { enabled:true, rateHz:10, selectedVariables: [
      'forces/hold-down', 'forces/fbz-prop-lbs', ...['l','m','n'].map(x => 'moments/' + x + '-prop-lbsft'),
      ...[0,1,2,3].flatMap(i => ['propeller-rpm','thrust-lbs','battery-current-amperes','propeller-sense']
        .map(key => 'propulsion/engine' + (i ? '[' + i + ']' : '') + '/' + key)),
    ] };
    files[config] = JSON.stringify(model);
    files['scripts/' + name + '.xml'] =
      '<runscript name="Static"><use aircraft="' + name + '" initialize="initGrnd"/><run start="0" end="18.1" dt="0.002">' +
      events.map((values,j) => '<event name="point' + j + '"><condition>simulation/sim-time-sec ge ' + (2*j+0.002) +
        '</condition><set name="forces/hold-down" value="1"/>' +
        values.map((value,i) => '<set name="fcs/throttle-cmd-norm[' + i + ']" value="' + value + '"/>').join('') +
        '</event>').join('') + '</run></runscript>';
    const root = join(temp, 'root'), output = join(temp, bench.id);
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root,path)),{recursive:true});
      writeFileSync(join(root,path),body);
    }
    mkdirSync(output);
    const stdout = execFileSync(runtime, ['--root',root,'--script',name+'.xml','--steps','9000',
      '--output',output,'--no-network','--no-realtime'], {encoding:'utf8', timeout:25000});
    const status = JSON.parse(stdout.match(/^RESULT (.+)$/m)[1]);
    assert.equal(status.error,'');
    const frames = JSON.parse(execFileSync('python3',['-c',`
import json,sys
from pathlib import Path
sys.path.insert(0,'../jsbsim_realtime/boards/pc/x86_64/tests')
from mcap_reader import read_mcap
_,msgs=read_mcap(next(Path(sys.argv[1]).rglob('*.mcap')))
print(json.dumps([[m['timestamp'],{k.split('/jsbsim/')[-1]:v for k,v in m['properties'].items()}]
                  for topic,m in msgs if topic=='/jsbsim/telemetry']))
`,output],{encoding:'utf8'}));
    let maxError = 0;
    for (let n = 0; n < events.length; n++) {
      const stop = 2*n+2;
      const sample = frames.findLast(([t]) => t <= stop && t >= stop-.5);
      assert.ok(sample, 'Missing steady sample at ' + stop);
      const p = sample[1];
      assert.equal(p['forces/hold-down'],1);
      let total = 0;
      for(let i=0;i<4;i++) {
        const read = k => p['propulsion/engine'+(i?'['+i+']':'')+'/'+k];
        assert.equal(read('propeller-sense'), [1,-1,-1,1][i]);
        const thrust = read('thrust-lbs') * 4.4482216152605;
        total += thrust;
        if (!events[n][i]) { assert.ok(thrust < .005); continue; }
        const ref = bench.samples[n < 5 ? n : 1];
        for (const [actual, expected] of [[thrust,ref.thrust_N], [read('propeller-rpm'),ref.rpm],
          [read('battery-current-amperes'),ref.current_A]]) {
          maxError = Math.max(maxError, Math.abs(actual/expected - 1));
          assert.ok(maxError < .005, bench.id+' point '+n+' motor '+i+' measured '+actual+' expected '+expected);
        }
      }
      assert.ok(Math.abs(total + p['forces/fbz-prop-lbs'] * 4.4482216152605) < 1e-5);
      if (n >= 5) assert.deepEqual(['l','m','n'].map(x => Math.sign(p['moments/'+x+'-prop-lbsft'])),
        [[1,-1,1], [1,1,-1], [-1,-1,-1], [-1,1,1]][n-5]);
    }
    console.log(bench.id, bench.motor, bench.prop, 'max. reference residual', (maxError*100).toFixed(3)+'%');
  }
} finally { rmSync(temp,{recursive:true,force:true}); }
