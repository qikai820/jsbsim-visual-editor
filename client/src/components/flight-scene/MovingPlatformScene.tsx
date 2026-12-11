import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Box3, Group } from 'three';
import { FlightSceneFeed } from '../../sim/flightSceneState';
import type { PlatformReading } from '../../sim/sceneMovingPlatform';
import { createMovingPlatformModel } from '../../sim/sceneMovingPlatformVisual';
import { useMovingPlatformAsset } from './useMovingPlatformAsset';

export default function MovingPlatformScene({ feed, id, reading, surfaceAltitude }: {
  feed: FlightSceneFeed; id: string; reading: PlatformReading; surfaceAltitude: number | null;
}) {
  const { model: source, error } = useMovingPlatformAsset();
  const signature = JSON.stringify(reading.geometry);
  const model = useMemo(() => source ? createMovingPlatformModel(source, reading.geometry) : null, [source, signature]);
  const root = useRef<Group>(null);
  useEffect(() => () => model?.dispose(), [model]);
  useFrame(({ clock }) => {
    const vessel = root.current;
    if (!vessel) return;
    const platform = feed.sample(id, clock.oldTime)?.platform;
    vessel.visible = !!platform;
    if (!platform) return;
    vessel.position.copy(platform.position);
    vessel.quaternion.copy(platform.quaternion);
    const entry = feed.aircraft.get(id);
    if (entry && model && !platform.stale && entry.visualPlatformLiftM === undefined
      && surfaceAltitude !== null && feed.origin) {
      // The hull extends below the measured deck. Lift the pair once so later
      // heave and aircraft motion retain their measured vertical displacement.
      model.collision.updateWorldMatrix(true, false);
      const bottom = new Box3().setFromObject(model.collision, true).min.y;
      if (Number.isFinite(bottom)) entry.visualPlatformLiftM = Math.max(0, surfaceAltitude - feed.origin.altitude - bottom);
    }
    vessel.position.y += feed.platformDisplayLift(id);
    Object.assign(vessel.userData, { sampleAt: platform.sampleAt, displayTime: platform.time, stale: platform.stale });
  });
  useEffect(() => { if (error) console.error('移动平台船模加载失败', error); }, [error]);
  return <group ref={root} name={`scene-moving-platform-${id}`} visible={false} dispose={null}>
    {model && <primitive object={model.root} />}
  </group>;
}
