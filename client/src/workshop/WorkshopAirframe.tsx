import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import { Group, Mesh, type Material, type Texture } from 'three';
import type { FlightSceneFeed } from '../sim/flightSceneState';
import { balance, isWorkshopArm, propellers, rotorSense, zeroOffsets } from './assembly';
import { createWorkshopRig } from './rig';

export function WorkshopAirframe({ feed, id, model }: { feed: FlightSceneFeed; id: string; model: string }) {
  const standalone = isWorkshopArm(model);
  const { root, rig } = useMemo(() => {
    const root = new Group();
    root.name = 'workshop-' + id;
    root.scale.setScalar(0.001);
    const rig = createWorkshopRig(root);
    rig.mount(standalone);
    rig.rings.forEach((o) => (o.visible = false));
    // No selection overlay on measured aircraft.
    rig.motors.forEach((m) => {
      (m.children[3] as Mesh).material = rig.black;
      (m.children[4] as Mesh).material = rig.orange;
    });
    return { root, rig };
  }, [id, standalone]);
  useEffect(
    () => () => {
      const materials = new Set<Material & { map?: Texture }>();
      root.traverse((o) => {
        if (o instanceof Mesh) {
          o.geometry.dispose();
          materials.add(o.material);
        }
      });
      materials.forEach((m) => {
        m.map?.dispose();
        m.dispose();
      });
    },
    [root],
  );
  useFrame(({ clock }, dt) => {
    const sample = feed.sample(id, clock.oldTime);
    if (!sample) return;
    const geometry = sample.pose.armGeometry;
    if (geometry?.upperMm) rig.resizeArm(geometry.upperMm);
    if (geometry?.propIn) rig.resizeProps(geometry.propIn);
    const offsets = geometry?.offsets ?? zeroOffsets();
    rig.place(offsets, geometry?.upperMm ?? 150, standalone, geometry?.booms, geometry?.gear, geometry?.frame);
    if (!standalone) {
      const {
        cg: [x, y, z],
      } = balance(Math.max(0, propellers.findIndex(p => p.diameter === geometry?.propIn)),
        offsets, geometry?.booms, geometry?.gear, geometry?.frame);
      rig.plane.position.set(-x, -z, y);
    }
    const arm = sample.hoverArm;
    if (arm?.fingers) rig.articulate(...arm.joints, arm.fingers[0] * 1000, arm.fingers[1] * 1000, standalone);
    if (!standalone && !sample.stale)
      rig.props.forEach((p, i) => {
        const rpm = sample.pose.rpm[i];
        if (rpm != null && p.parent)
          p.parent.rotation.y += ((rotorSense[i] * rpm * Math.PI) / 30) * dt;
      });
  });
  return <primitive object={root} />;
}
