import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Group } from 'three';
import type { FlightSceneFeed } from '../../sim/flightSceneState';
import type { W6Visual } from './visual';

export function W6Airframe({ feed, id }: { feed: FlightSceneFeed; id: string }) {
  const holder = useMemo(() => new Group(), []);
  const robot = useRef<W6Visual>();
  const height = useRef(240);
  useEffect(() => {
    let disposed = false;
    // Keep the mesh data out of the normal aircraft startup path.
    import('./visual').then(({ createRobot }) => {
      if (disposed) return;
      const model = createRobot();
      height.current = feed.aircraft.get(id)?.latest.w6?.legMm ?? 240;
      model.setLeg(height.current);
      holder.add(model.root);
      robot.current = model;
    });
    return () => {
      disposed = true;
      holder.clear();
      robot.current?.dispose();
      robot.current = undefined;
    };
  }, [feed, id, holder]);
  useFrame(({ clock }) => {
    const pose = feed.sample(id, clock.oldTime)?.pose.w6 ?? feed.aircraft.get(id)?.latest.w6;
    if (!robot.current || !pose) return;
    if (pose.joints && pose.legMm != null) {
      robot.current.setArticulatedPose(pose.joints, pose.legMm);
      return;
    }
    if (pose.legMm != null && height.current !== pose.legMm) {
      height.current = pose.legMm;
      robot.current.setLeg(pose.legMm);
    }
    robot.current.setWheels(pose.wheels);
  });
  return <primitive object={holder} />;
}
