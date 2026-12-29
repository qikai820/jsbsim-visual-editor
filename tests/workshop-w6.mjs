import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { buildSync } from 'esbuild';

const { outputFiles } = buildSync({
  stdin: {
    contents: `export * from './workshop/w6/model';
      export * from './workshop/w6/rig';
      export * from './workshop/w6/harness';
      export * from './workshop/w6/visual';
      export {decodeScenePose} from './sim/flightSceneState';
      export {sceneMonitorPlan} from './sim/sceneSignals';
      export {Vector3, Box3} from 'three';`,
    resolveDir: resolve('client/src'),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(
  mod,
  mod.exports,
  createRequire(import.meta.url),
);
const {
  compileW6,
  defaultW6,
  assemble,
  modules,
  joints,
  installation,
  harness,
  createRobot,
  Vector3,
  Box3,
  decodeScenePose,
  sceneMonitorPlan,
} = mod.exports;
const project = defaultW6();
const near = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) < tolerance, a + ' ≠ ' + b);
assert.equal(project.installed.length, 19);
for (const legMm of [199, 240.5, 271, null]) assert.throws(() => compileW6({ ...project, legMm }));
assert.throws(() => compileW6({ ...project, installed: [...project.installed, 1] }));
const partial = installation(project.installed, joints[0].leg[0].m, false);
assert.throws(() => compileW6({ ...project, installed: partial }));
assert.ok(!harness(assemble(240, partial).poses).some((r) => r.id === 'L_flex'));
assert.deepEqual(installation(partial, joints[0].wheel, true), project.installed);
assert.equal(harness(assemble(240, installation(project.installed, 2, false)).poses).length, 0);

for (let legMm = 200; legMm <= 270; legMm++) {
  const { poses, kg } = assemble(legMm);
  near(kg, 11.819);
  const routes = harness(poses);
  assert.equal(routes.length, 16);
  assert.equal(new Set(routes.map((r) => r.id)).size, 16);
  for (const side of joints) {
    const wheel = poses.get(side.wheel).position;
    near(wheel[0], 195 * side.s);
    near(wheel[1], 0);
    near(wheel[2], 120);
    for (const { arm, rod } of side.leg) {
      const a = poses.get(arm).position,
        k = poses.get(rod).position;
      near(Math.hypot(a[1] - k[1], a[2] - k[2]), 110);
      near(Math.hypot(k[1] - wheel[1], k[2] - wheel[2]), 195);
    }
    const cable = routes.find((r) => r.id === (side.s < 0 ? 'L_flex' : 'R_flex'));
    near(cable.lengthMm, side.s < 0 ? 552 : 511, 0.02);
    assert.deepEqual(
      cable.pairs.map((p) => p.kind),
      ['power', 'bus'],
    );
    near(cable.points[0][2], legMm + 105);
    const end = cable.points.at(-1);
    near(end[0], side.s * 152);
    near(Math.hypot(end[1] - wheel[1], end[2] - wheel[2]), 18 * Math.SQRT2);
  }
}
const bundle = compileW6({ ...project, legMm: 255 }, '06');
const state = JSON.parse(bundle['assembly.json']);
assert.equal(state.bindings.length, 35);
assert.equal(state.harness.routes.length, 16);
const urdf = bundle['aircraft/WorkshopW6_06/w6.urdf'];
assert.equal(urdf.match(/<link name=/g).length, 19);
assert.equal(urdf.match(/type="continuous"/g).length, 2);
const properties = {
  '/06/jsbsim/workshop/w6-leg-mm': 255,
  '/06/jsbsim/robot/joint/position': 0.42,
  '/04/jsbsim/robot/joint[1]/position': 12,
  '/06/jsbsim/robot/joint[1]/position': -0.23,
};
const pose = decodeScenePose(
  {
    model: state.model,
    instance_id: '06',
    pos: [0, 0, 0.375],
    att: [0, 0, 0],
    t: 1,
    properties,
    scene_property_age_ms: Object.fromEntries(Object.keys(properties).map((key) => [key, 5])),
  },
  100,
);
assert.deepEqual(pose.w6, { legMm: 255, wheels: [0.42, -0.23], sampleAt: [95, 95], joints: undefined });
assert.equal(pose.rpm.length, 0);
assert.equal(pose.hoverArm, null);
assert.equal(sceneMonitorPlan({ model: state.model, instance: '06' }).reserved.length, 3);
// The articulated URDF numbers all ten moving joints, including passive rods.
const jointSamples = [0, 0, 0, 0, 0.42, 0, 0, 0, 0, -0.23];
const jointKeys = jointSamples.map((_,i) => '/06/jsbsim/robot/joint[' + i + ']/position');
const articulated = decodeScenePose({
  model: 'W6PX4', instance_id: '06', pos: [0, 0, 0.36], att: [0, 0, 0], t: 1,
  properties: Object.fromEntries(jointKeys.map((key, i) => [key, jointSamples[i]])),
  scene_property_age_ms: Object.fromEntries(jointKeys.map(key => [key, 5])),
}, 100);
assert.deepEqual(articulated.w6.joints, jointSamples);
assert.deepEqual(articulated.w6.wheels, [jointSamples[4], jointSamples[9]]);
near(articulated.w6.legMm, 240, .001);
assert.equal(sceneMonitorPlan({ model: 'W6PX4', instance: '06' }).reserved.length, 10);
const slotPose = decodeScenePose({
  model: 'WorkshopW6_06', instance_id:'06',pos:[0,0,.36],att:[0,0,0],t:1,
  properties: {'robot/joint-count':10,...Object.fromEntries(jointKeys.map((key,i)=>[key,jointSamples[i]]))},
  scene_property_age_ms: {'robot/joint-count':5,...Object.fromEntries(jointKeys.map(key=>[key,5]))},
},100);
assert.deepEqual(slotPose.w6,articulated.w6);
assert.ok(sceneMonitorPlan({model:'WorkshopW6_06',instance:'06'}).keys.includes('robot/joint[9]/position'));
const robot = createRobot();
try {
  assert.equal(robot.cad.size, 80);
  assert.deepEqual([...robot.cad.keys()].sort(), modules.flatMap((p) => p.meshes).sort());
  robot.setLeg(pose.w6.legMm);
  const wires = robot.root.getObjectByName('W6 wiring');
  assert.equal(new Set(wires.children.map((c) => c.name)).size, 16);
  const socket = robot.root.getObjectByName('L_WheelMotor');
  const fixed = socket.quaternion.clone();
  robot.setWheels(pose.w6.wheels);
  robot.root.updateMatrixWorld(true);
  near(new Box3().setFromObject(robot.root, true).min.y, -0.375, 0.001);
  const left = robot.root.getObjectByName('L_Wheel');
  near(left.getWorldPosition(new Vector3()).x, -0.195);
  near(left.getWorldPosition(new Vector3()).y, -0.255);
  near(left.rotation.x, -0.42);
  near(robot.root.getObjectByName('R_Wheel').rotation.x, 0.23);
  assert.ok(socket.quaternion.equals(fixed));
} finally {
  robot.dispose();
}
console.log('W6: 71 poses, linkage closure, cable lengths, attachment points, URDF, telemetry and CAD passed.');
