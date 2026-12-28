import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
const directory = await mkdtemp(path.join(tmpdir(), 'scene-monitor-plan-'));
try {
  const output = path.join(directory, 'signals.cjs');
  await build({ entryPoints: [fileURLToPath(new URL('../client/src/sim/sceneSignals.ts', import.meta.url))], outfile: output, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const { SCENE_POSE_KEYS, sceneSignalKeys, sceneMonitorKeys, mergeSceneMonitorKeys } = createRequire(import.meta.url)(output);
  for (const model of ['voliro_t', 'F450', 'MorphQuad', 'XCD20', 'RadialVectorQuad', 'FixedWing']) {
    const active = mergeSceneMonitorKeys([], sceneMonitorKeys(model));
    assert.ok(active.includes('forces/fbz-gear-lbs'), model + ' ground reaction observation');
    for (const signal of sceneSignalKeys(model).filter(key => /propeller-rpm|thrust-lbf/.test(key))) {
      assert.ok(active.includes(signal), model + ' keeps ' + signal);
    }
  }
  const scene = sceneSignalKeys('voliro_t');
  assert.equal(scene.length, 30); assert.equal(scene[0], 'fcs/voliro_t/pitch-rad');
  for (const key of ['fcs/voliro_t/rpm[5]', 'fcs/esc-out[5]', 'fcs/voliro_t/total-thrust-lbf']) {
    assert.ok(mergeSceneMonitorKeys([], sceneMonitorKeys('voliro_t')).includes(key), key);
  }
  for (const model of ['voliro_t','F450','MorphQuad']) {
    const keys=mergeSceneMonitorKeys([],sceneSignalKeys(model));
    for(const axis of ['north','east','down'])assert.ok(keys.includes(`atmosphere/total-wind-${axis}-fps`));
    assert.ok(keys.length<=32);
  }
  assert.ok(sceneSignalKeys('F450').includes('propulsion/engine[3]/propeller-rpm'));
  assert.ok(sceneSignalKeys('F450').includes('propulsion/engine[3]/propeller-sense'));
  assert.ok(SCENE_POSE_KEYS.every(key => scene.includes(key)), 'all six measured position and attitude channels are subscribed');
  const user = ['fcs/esc-out', '_monitor/value/n123'];
  const merged = mergeSceneMonitorKeys(user, scene);
  assert.ok(user.every(key => merged.includes(key)), 'user observations remain subscribed');
  assert.ok(!merged.includes('fcs/esc-out[0]'), 'index-zero aliases use one subscription');
  assert.equal(merged[0], 'fcs/voliro_t/pitch-rad');
  const full = Array.from({ length: 32 }, (_, i) => `test/${i}`);
  assert.deepEqual(new Set(mergeSceneMonitorKeys(full, scene)), new Set(full), 'a full user subscription is preserved');
  const partial = mergeSceneMonitorKeys(full.slice(0, 30), scene);
  assert.equal(partial.length, 32); assert.ok(partial.includes('fcs/voliro_t/pitch-rad'));
  assert.deepEqual(mergeSceneMonitorKeys(user, []), [...user].sort(), 'leaving scene restores user signals');
  assert.equal(sceneSignalKeys('F450').length, 22);
  const morph = sceneSignalKeys('MorphQuad');
  assert.equal(morph.length, 38); assert.equal(new Set(morph).size, 38);
  assert.deepEqual(morph.slice(0, 6), [...SCENE_POSE_KEYS], 'MorphQuad retains measured pose priority');
  for (let i = 0; i < 4; i++) for (const axis of ['outer', 'inner']) assert.ok(morph.includes(`fcs/gimbal-${axis}-rad[${i}]`));
  assert.ok(morph.includes('propulsion/engine[7]/propeller-rpm'));
  assert.ok(morph.includes('propulsion/engine[7]/propeller-sense'));
  const constrained = mergeSceneMonitorKeys(['user/signal'], morph);
  assert.ok(['scene/loaded', 'scene/revision', 'scene/contact-count', 'position/h-agl-ft'].every(key => constrained.includes(key)), 'collision status and ground retain priority in a full scene subscription');
  assert.equal(constrained.length, 32); assert.ok(constrained.includes('user/signal'));
  assert.ok(SCENE_POSE_KEYS.every(key => constrained.includes(key)));
  console.log('Scene monitor subscriptions: actual servo priority, merged user signals, alias deduplication, limits and restoration passed.');
} finally { await rm(directory, { recursive: true, force: true }); }
