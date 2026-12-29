import { useFrame } from '@react-three/fiber';
import { useEffect, useState } from 'react';
import { type Object3D } from 'three';
import { loadSceneAsset, disposeSceneAsset } from '../components/flight-scene/sceneAssetLoader';
import type { FlightSceneFeed } from '../sim/flightSceneState';
import { rotorReading } from '../sim/sceneRotors';
import type { Visual } from './state';

export function ProjectAirframe({ visual, id, feed }: { visual: Visual; id: string; feed: FlightSceneFeed }) {
  const [root, setRoot] = useState<Object3D>();
  useEffect(() => {
    const abort = new AbortController();
    let owned: Object3D | undefined;
    setRoot(undefined);
    loadSceneAsset(visual.asset, abort.signal)
      .then((scene) => {
        if (abort.signal.aborted) return disposeSceneAsset(scene);
        owned = scene;
        setRoot(scene);
      })
      .catch((error) => {
        if (!abort.signal.aborted) console.error('JVE visual', error);
      });
    return () => {
      abort.abort();
      if (owned) disposeSceneAsset(owned);
    };
  }, [visual]);
  useFrame((_, dt) => {
    const pose = feed.aircraft.get(id)?.latest;
    if (!root || !pose) return;
    for (const a of visual.animations) {
      const node = root.getObjectByName(a.node);
      if (!node) continue;
      if (a.channel === 'rotor') {
        const speed = rotorReading(pose, a.index).visualAngularVelocity;
        node.rotation[a.axis] +=
          a.sign * Math.sign(speed) * Math.min(Math.abs(speed) * Math.min(dt, 0.1), Math.PI * 0.375);
      } else {
        const value = a.channel === 'tilt' ? pose.tilt : pose.gimbals[a.index]?.[a.channel];
        if (value != null) node.rotation[a.axis] = a.sign * value;
      }
    }
  });
  return root ? (
    <group scale={visual.scale}>
      <primitive object={root} />
    </group>
  ) : null;
}
