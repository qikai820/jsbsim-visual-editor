import { useMemo } from 'react';
import { useFrame, useLoader } from '@react-three/fiber';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { FlightSceneFeed } from '../../sim/flightSceneState';
import { rotorReading } from '../../sim/sceneRotors';

const assetUrl = `${import.meta.env.BASE_URL}aircraft/f210/f210-x500.glb`;

export default function F210Airframe({ feed, id }: { feed: FlightSceneFeed; id: string }) {
  const { scene } = useLoader(GLTFLoader, assetUrl);
  const { airframe, rotors } = useMemo(() => {
    const airframe = scene.clone(true);
    const rotors = Array.from({ length: 4 }, (_, index) => {
      const spinner = airframe.getObjectByName(`x500-rotor-${index}`);
      if (!spinner) throw new Error(`F210 visual model is missing rotor ${index + 1}`);
      spinner.name = `scene-rotor-${id}-${index}`;
      return spinner;
    });
    return { airframe, rotors };
  }, [scene, id]);

  useFrame((_, dt) => {
    const pose = feed.aircraft.get(id)?.latest;
    if (!pose) return;
    rotors.forEach((spinner, index) => {
      const reading = rotorReading(pose, index);
      const speed = reading.visualAngularVelocity;
      const step = Math.sign(speed) * Math.min(Math.abs(speed) * Math.min(dt, .1), Math.PI * .375);
      spinner.rotation.y = (spinner.rotation.y + step) % (Math.PI * 2);
      Object.assign(spinner.userData, reading);
    });
  });

  return <primitive object={airframe} />;
}
