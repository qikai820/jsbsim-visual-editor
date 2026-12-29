// Run from the editor root after building the sibling pc-mujoco runtime.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { buildSync } from 'esbuild';

const temp = mkdtempSync(join(tmpdir(), 'workshop-models-'));
const pc = resolve('../jsbsim_realtime');
const binary = process.env.WORKSHOP_RUNTIME || join(pc, 'build/pc-mujoco/bin/jsbsim_realtime');
try {
  const outfile = join(temp, 'models.cjs');
  buildSync({
    stdin: {
      contents: `export * from './workshop/compile';export * from './workshop/sensors';export * from './workshop/construction';export * from './workshop/landingGear';export * from './workshop/structure';export * from './workshop/assembly';
 export * from './workshop/machining/apply';export * from './workshop/machining/profile';
 export * from './workshop/fasteners';export * from './workshop/parts/fastenerPack';
 export * from './sim/flightSceneState';export * from './sim/sceneSignals';`,
      resolveDir: resolve('client/src'),
    },
    bundle: true,
    platform: 'node',
    outfile,
  });
  const api = createRequire(import.meta.url)(outfile);
  const booms = api.defaultFrame();
  const carbon = api.analyzeBoom(booms[0]);
  const aluminum = api.analyzeBoom({ ...booms[0], tube: 'AL6061-T6' });
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, `${a} ≠ ${b}`);
  near(carbon.tubeG, 21 * Math.PI * 290 * 0.0016);
  near(carbon.flexuralRigidityNm2, (110000 * Math.PI * (22 ** 4 - 20 ** 4)) / 64e6);
  near(aluminum.tubeG / carbon.tubeG, 2700 / 1600);
  near(carbon.stiffnessNPerMm / aluminum.stiffnessNPerMm, 110 / 70);
  near(carbon.deflectionMm, 20 / carbon.stiffnessNPerMm);
  near(carbon.stressMPa, (20 * 208) / carbon.sectionModulusMm3);
  near(api.analyzeBoom({ ...booms[0], length: 498 }).deflectionMm, carbon.deflectionMm * 8);
  near(api.analyzeBoom({ ...booms[0], tip: 'CLAMP-PA6' }).tipG / carbon.tipG, 1140 / 2700);
  for (const spec of [
    { diameter: 10, wall: 5 },
    { length: 0 },
    { wall: -1 },
    { diameter: 22.25 },
    { load: NaN },
    { root: 'bad' },
  ])
    assert.throws(() => api.analyzeBoom({ ...booms[0], ...spec }));
  for (const b of [
    booms[0],
    { ...booms[1], length: 690, diameter: 40, wall: 5, tube: 'AL6061-T6', tip: 'CLAMP-PA6', root: 'CLAMP-PA6' },
  ])
    assert.deepEqual(api.decodeBoom(Math.fround(api.encodeBoom(b))), b);
  booms[3] = { ...booms[3], length: 360, diameter: 25, wall: 1.5, tube: 'AL6061-T6', tip: 'CLAMP-PA6' };
  const unchanged = api.compileAssembly(api.initialAssembly);
  const changedFrame = api.compileAssembly({ ...api.initialAssembly, booms });
  const baseline = JSON.parse(unchanged['assembly.json']).estimates;
  const gear = api.defaultGear();
  const invalidGear = api.defaultGear();
  invalidGear.tubes[0].installed = invalidGear.tubes[1].installed = false;
  assert.throws(() => api.checkGear(invalidGear), /先拆下/);
  invalidGear.tubes[0].installed = true;
  invalidGear.tubes[4].length = 185;
  assert.throws(() => api.checkGear(invalidGear), /186 mm/);
  gear.tubes[3].length = 210;
  gear.tubes[3].tube = 'AL6061-T6';
  gear.tubes[4].installed = false;
  gear.shifts[1] = [5, -1, 0];
  assert.deepEqual(api.decodeGear(api.encodeGear(gear).map(Math.fround)), gear);
  const layout = api.gearLayout(gear);
  for (const { ends, tube } of layout) near(Math.hypot(...ends[0].map((v, i) => v - ends[1][i])), tube.length);
  assert.ok(layout[5].axis[2] < 0);
  assert.equal(layout[4].grams, 0);
  const withGear = JSON.parse(api.compileAssembly({ ...api.initialAssembly, gear })['assembly.json']).estimates;
  near(
    (withGear.airframeMassKg - baseline.airframeMassKg) * 1000,
    layout.reduce((v, p) => v + p.grams, 0) -
      api.gearLayout(api.defaultGear()).reduce((v, p) => v + p.grams, 0),
  );
  assert.ok(withGear.cgMm[0] > baseline.cgMm[0]);
  const shifted = JSON.parse(changedFrame['assembly.json']).estimates;
  near(
    (shifted.airframeMassKg - baseline.airframeMassKg) * 1000,
    api.analyzeBoom(booms[3]).totalG - carbon.totalG,
  );
  assert.ok(
    shifted.cgMm[0] > 0 &&
      shifted.cgMm[1] > 0 &&
      shifted.inertiaDiagonalKgM2[2] > baseline.inertiaDiagonalKgM2[2],
  );
  assert.notEqual(
    unchanged['config/models/WorkshopQuad.json'],
    changedFrame['config/models/WorkshopQuad.json'],
  );
  console.log(
    'Structural estimates',
    carbon.tubeG,
    aluminum.tubeG,
    carbon.deflectionMm,
    aluminum.deflectionMm,
    shifted.cgMm,
  );
  const offsets = api.zeroOffsets();
  offsets[3] = [12, 20, 12];
  offsets[4] = [3, 1, 5];
  offsets[8] = [0, 0, 4];
  offsets[9] = [10, -4, -8];
  offsets[12] = [9, 0, 0];
  assert.throws(() => api.compileAssembly({ ...api.initialAssembly, offsets: [[0, 0, 200]] }));
  function run(assembly, script = true, checkBench = false) {
    const model = api.modelName(assembly),
      root = mkdtempSync(join(temp, 'model-'));
    const files = api.compileAssembly(assembly);
    for (const [name, body] of Object.entries(files)) {
      const path = join(root, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
    }
    const plan = api.sceneMonitorPlan({ instance: '01', model });
    const signals = api.mergeSceneMonitorKeys([], plan.keys, plan.reserved);
    assert.ok(signals.length <= 32 && api.offsetKeys.every((k) => signals.includes(k)));
    if (!assembly.standalone) {
      const refreshed = api.sceneMonitorPlan({ instance: '01', model, mountsLoaded: true,
        extraKeys: ['moving-platform/enabled'] });
      const latest = api.mergeSceneMonitorKeys([], refreshed.keys, refreshed.reserved);
      assert.ok(signals.includes('robot/skid-stand-height-m'));
      assert.ok(latest.includes('robot/table-height-m'));
      assert.ok(latest.includes('robot/skid-stand-height-m'));
      assert.ok(latest.includes('robot/payload/down-m'));
      assert.deepEqual(latest.slice(0, 4), ['robot/payload/north-m', 'robot/payload/east-m',
        'robot/payload/down-m', 'robot/table-height-m']);
      assert.ok(latest.indexOf('robot/base/down-m') < 16);
      assert.ok(
        latest.length <= 32 && [...api.structureKeys, ...api.gearKeys].every((k) => latest.includes(k)),
      );
    }
    const logs = mkdtempSync(join(temp, 'logs-'));
    execFileSync(
      binary,
      [
        '--root',
        root,
        ...(script ? ['--script', model + '.xml'] : ['--model', model]),
        '--steps',
        checkBench ? (script ? '200' : '3000') : '190',
        '--output',
        logs,
        '--no-network',
        '--no-realtime',
      ],
      { cwd: pc, env: { ...process.env, JSBSIM_DEBUG: '0' }, timeout: 20000, stdio: 'pipe' },
    );
    const frames = JSON.parse(
      execFileSync(
        'python3',
        [
          '-c',
          `
from pathlib import Path
import sys,json
sys.path.insert(0,'boards/pc/x86_64/tests')
from mcap_reader import read_mcap
_,msgs=read_mcap(next(Path(sys.argv[1]).rglob('*.mcap')))
print(json.dumps([p for k,p in msgs if k=='/jsbsim/telemetry']))
`,
          logs,
        ],
        { cwd: pc, encoding: 'utf8' },
      ),
    );
    assert.ok(frames.length >= 15);
    const feed = new api.FlightSceneFeed();
    for (const frame of frames) {
      frame.scene_property_age_ms = Object.fromEntries(Object.keys(frame.properties).map((k) => [k, 0]));
      feed.ingest(frame, 1000 + frame.timestamp * 1000);
    }
    const final = frames.at(-1);
    const sample = feed.sample('01', 1000 + final.timestamp * 1000);
    assert.equal(sample.pose.model, model);
    const mounts = assembly.offsets ?? assembly.frame?.poses.slice(0, api.offsetKeys.length).map(p => p.position);
    assert.deepEqual(sample.pose.armGeometry.offsets, mounts ?? api.zeroOffsets());
    assert.equal(sample.pose.armGeometry.upperMm, assembly.upperMm);
    assert.equal(sample.pose.armGeometry.propIn, api.propellers[assembly.prop].diameter);
    assert.equal(final.properties['/01/jsbsim/robot/joint-count'], 5);
    assert.equal(sample.hoverArm.joints.length, 3);
    assert.equal(sample.hoverArm.fingers.length, 2);
    assert.ok(sample.hoverArm.fingers.every((v) => v > 0 && v <= 0.031));
    if (!assembly.standalone) assert.ok(sample.hoverArm.payload);
    // Exercise the separate VMON allow list using 4 channels per packet.
    const monitorFeed = new api.FlightSceneFeed();
    monitorFeed.ingest({ ...final, properties: {} }, 1000);
    const entries = Object.entries(final.properties);
    for (let i = 0; i < entries.length; i += 4) {
      const samples = Object.fromEntries(entries.slice(i, i + 4).map(([k, v]) => [k, [v, final.timestamp, 0]]));
      monitorFeed.ingestMonitor(
        { ...final, monitor: { version: 1, revision: 1, sequence: i + 1, samples } },
        1001 + i,
      );
    }
    const live = monitorFeed.sample('01', 1050);
    assert.deepEqual(live.pose.armGeometry.offsets, sample.pose.armGeometry.offsets);
    assert.equal(live.hoverArm.fingers.length, 2);
    if (!assembly.standalone) {
      if (assembly.frame) {
        const expected = JSON.parse(JSON.stringify(assembly.frame));
        assert.deepEqual(live.pose.armGeometry.frame, expected);
        assert.deepEqual(sample.pose.armGeometry.frame, expected);
        assert.equal(
          final.properties['/01/jsbsim/robot/collision/tube-count'],
          assembly.frame.items.filter((p) => p.kind === 'tube').length,
        );
      } else {
        assert.deepEqual(live.pose.armGeometry.gear, assembly.gear ?? api.defaultGear());
        assert.deepEqual(sample.pose.armGeometry.gear, live.pose.armGeometry.gear);
        assert.equal(
          final.properties['/01/jsbsim/robot/collision/tube-count'],
          live.pose.armGeometry.gear.tubes.filter((t) => t.installed).length,
        );
      }
      assert.deepEqual(live.pose.armGeometry.booms, assembly.booms ?? api.defaultFrame());
      assert.deepEqual(sample.pose.armGeometry.booms, live.pose.armGeometry.booms);
    }
    const rpm = sample.pose.rpm[0];
    if (checkBench) {
      const props = frames[0].properties;
      api.targets(assembly).forEach((value, i) => {
        const measured = props['/01/jsbsim/' + api.jointKeys[i]] ?? props['/01/jsbsim/robot/joint/position'];
        assert.ok(Math.abs(measured - value) < .001);
      });
      near(sample.pose.armGeometry.table, .765);
      near(sample.pose.armGeometry.stand, .43);
      assert.ok(frames.every(f => Math.abs(f.roll_deg) < 1 && Math.abs(f.pitch_deg) < 1));
      if (script) assert.ok(final.altitude_m > frames[0].altitude_m + .01, 'free liftoff');
      else {
        assert.equal(rpm, 0);
        assert.ok(Math.abs(final.altitude_m - frames[0].altitude_m) < .002);
      }
    }
    if (!assembly.standalone && script) {
      assert.ok(rpm > 1000);
      assert.ok(final.properties['/01/jsbsim/forces/fbz-prop-lbs'] < 0);
    }
    console.log(
      model,
      script ? 'script' : 'model',
      frames.length + ' frames',
      assembly.upperMm + ' mm',
      rpm,
      'rpm',
      sample.hoverArm.fingers,
    );
    return rpm;
  }
  const frame = api.fromLegacy();
  api.remember(frame);
  const benchCase = { ...api.initialAssembly, frame, joints: [19, -26, -69, 42] };
  run(benchCase, true, true);
  run(benchCase, false, true);
  const initialFrame = JSON.parse(api.compileAssembly({ ...api.initialAssembly, frame })['assembly.json']);
  near(initialFrame.estimates.airframeMassKg, baseline.airframeMassKg);
  assert.equal(frame.items.length, 38);
  const pipe = {
    kind: 'tube',
    id: 39,
    position: [100, 120, -50],
    rotation: [90, 0, 0],
    spec: api.defaultBoom(),
  };
  const bracket = { kind: 'clamp', id: 40, material: 'CLAMP-AL', diameter: 18, ...api.identity() };
  frame.items.push(pipe, bracket);
  api.attach(frame, bracket, pipe, 1);
  near(api.worldPoses(frame).get(40).position[2], 85);
  api.setPivot(pipe, -1);
  const pinned = api.layout(frame).at(-2).ends[0];
  pipe.rotation[0] = 12;
  api
    .layout(frame)
    .at(-2)
    .ends[0].forEach((x, i) => near(x, pinned[i]));
  pipe.rotation[0] = 90;
  api.setPivot(pipe, 0);
  assert.throws(() => api.attach(frame, pipe, bracket, -1), /循环/);
  api.detach(frame, bracket);
  api.removePiece(frame, pipe);
  near(api.worldPoses(frame).get(40).position[2], 85);
  frame.items.push(pipe);
  frame.poses[0].rotation[0] = 15;
  frame.poses[9].rotation[2] = 8;
  frame.poses[11].rotation[0] = 9;
  frame.poses[14].position[0] = 22;
  frame.poses[18].position[2] = -12;
  const built = api.compileAssembly({ ...api.initialAssembly, frame });
  assert.match(built['aircraft/WorkshopQuad/WorkshopQuad.xml'], /<pitch>75<.pitch>/);
  assert.match(built['aircraft/WorkshopQuad/arm.urdf'], /rpy="0 -0.157/);
  const sensorItems = ['lidar', 'camera', 'gps'].map((device, i) => ({
    ...api.makeSensor(device),
    id: 41 + i,
    position: api.initialSensorPosition(device, 0),
    rotation: api.zero(),
  }));
  frame.items.push(...sensorItems);
  const [lidar, camera, gps] = sensorItems;
  camera.rotation[0] = -90;
  api.attach(frame, gps, pipe, 1);
  const instrumented = api.compileAssembly({ ...api.initialAssembly, frame });
  const manifest = JSON.parse(instrumented['assembly.json']);
  near(manifest.estimates.airframeMassKg - JSON.parse(built['assembly.json']).estimates.airframeMassKg, 0.3058);
  near(manifest.sensors[1].rotationFRDrad[1], -Math.PI / 2);
  near(
    manifest.sensors[2].positionFRDm[2],
    (manifest.estimates.cgMm[2] - api.worldPoses(frame).get(gps.id).position[2]) / 1000,
  );
  assert.match(instrumented['aircraft/WorkshopQuad/WorkshopQuad.xml'], /workshop\/sensor-0\/range-m/);
  assert.throws(() => api.validateSensor({ ...lidar, params: { ...lidar.params, range_m: 0.05 } }));
  assert.throws(() => api.validateSensor({ ...camera, params: { ...camera.params, hfov_deg: 181 } }));
  assert.throws(() => api.validateSensor({ ...gps, params: { ...gps.params, mass_g: -4 } }));
  const hardware = api.fastenerPack.parts;
  assert.equal(new Set(hardware.map(p => p.id)).size, hardware.length);
  assert.deepEqual(new Set(hardware.map(p => p.parameters.series)),
    new Set(['ISO 4762', 'DIN 7985', 'DIN 965', 'ISO 4014', 'ISO 4017']));
  for (const part of hardware) {
    assert.ok(api.isFastenerPart(part));
    const mass = api.fastenerMass(part.parameters);
    assert.ok(mass.grams > 0 && mass.axial > 0 && mass.transverse > 0);
    assert.ok(mass.z > -part.parameters.length_mm && mass.z < api.headTop(part.parameters));
  }
  const params = id => hardware.find(p => p.id === id).parameters;
  near(api.shaftLength(params('DIN965-M3x10')), 8.35);
  near(params('ISO4014-M6x40').thread_mm, 18);
  near(params('ISO4017-M6x40').thread_mm, 40);
  const screw = { ...api.identity(), id: 44, kind: 'fastener', params: params('ISO4762-M3x10') };
  const bolt = { ...api.identity(), id: 45, kind: 'fastener', params: params('ISO4014-M6x40') };
  frame.items.push(screw, bolt);
  api.attach(frame, screw, bracket, -1);
  near(screw.position[0], -api.clampShape(bracket.diameter).pitch / 2);
  bolt.rotation[0] = 90;
  const installed = api.layout(frame).at(-1);
  near(installed.massCenter[1], -api.fastenerMass(bolt.params).z);
  near(installed.massCenter[2], 0);
  assert.ok(installed.intrinsic[0] < installed.intrinsic[1]);
  const withHardware = api.compileAssembly({ ...api.initialAssembly, frame });
  const full = JSON.parse(withHardware['assembly.json']);
  near(full.estimates.airframeMassKg - manifest.estimates.airframeMassKg,
    (api.fastenerMass(screw.params).grams + installed.grams) / 1000);
  assert.deepEqual(full.assembly.frame.items.at(-1), bolt);
  assert.match(withHardware['aircraft/WorkshopQuad/WorkshopQuad.xml'], /workshop\/member-45\/mass-g/);
  for (const bad of [{ thread_mm: 20 }, { pitch_mm: 0 }, { density_kg_m3: Infinity },
    { diameter_mm: -2 }, { head_size_mm: 2 }, { material: 'bad' }, { head: 'bad' }]) {
    assert.throws(() => api.validateFrame({ ...frame, items: [
      { ...screw, parent: undefined, params: { ...screw.params, ...bad } },
    ] }));
  }
  api.remember(frame);
  run({ ...api.initialAssembly, frame });
  run({ ...api.initialAssembly, frame, standalone: true });
  const {parts:[upper,lower,blank,arm]} = api.base();
  arm.l = 268;
  arm.features.push({ name:'径向孔', kind:'radial', x:126, y:40, d:4.2, both:true });
  const machined = api.applyJobs(api.fromLegacy(), [
    { index:0, job:upper }, { index:1, job:lower }, { index:2, job:blank }, { index:3, job:arm, target:1 },
  ], true, 0).frame;
  api.remember(machined);
  run({ ...api.initialAssembly, frame:machined, offsets:machined.poses.slice(0,14).map(t=>t.position) });
  const base = run(api.initialAssembly);
  // Vary only the propeller here. Changing the arm pose and frame also
  // changes the per-rotor trim, masking the effect on the first rotor.
  const changed = run({ ...api.initialAssembly, prop: 2 });
  run({ ...api.initialAssembly, prop: 4, frame: machined });
  run({ ...api.initialAssembly, prop: 5, frame: machined });
  assert.ok(Math.abs(base - changed) > 100);
  run({ ...api.initialAssembly, booms, gear, offsets, prop: 2, upperMm: 143 });
  run({ ...api.initialAssembly, standalone: true, offsets, upperMm: 180 });
  run({ ...api.initialAssembly, standalone: true, offsets, upperMm: 180 }, false);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
