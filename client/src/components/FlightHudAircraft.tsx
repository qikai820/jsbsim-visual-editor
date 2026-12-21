import { Suspense, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { Box3, BufferGeometry, Color, Float32BufferAttribute, Vector3, type Group } from 'three';
import { uiText } from '../i18n';
import { FlightSceneFeed, sceneAttitude } from '../sim/flightSceneState';
import type { Telemetry } from '../sim/useSimSocket';
import { useAppTheme } from '../utils/appTheme';
import { listenSceneFrames } from '../utils/tauriApi';
import { SceneAirframe } from './flight-scene/SceneAirframes';

function ReferenceGrid() {
  const dark = useAppTheme() === 'dark';
  const geometry = useMemo(() => {
    const positions: number[] = [];
    const colors: number[] = [];
    const spacing = .10;
    const extent = 9;
    const regular = new Color(dark ? '#8da5b5' : '#7892a5');
    const axis = new Color(dark ? '#a9c5d0' : '#547988');
    const vertex = (x: number, z: number, centre: boolean) => {
      const color = centre ? axis : regular;
      const fade = Math.max(0, Math.min(1, (extent * spacing - Math.hypot(x, z)) / .47));
      positions.push(x, 0, z);
      colors.push(color.r, color.g, color.b, fade ** 1.4 * (centre ? .71 : .45));
    };
    for (let line = -extent; line <= extent; line++) {
      const fixed = line * spacing;
      for (let segment = -extent; segment < extent; segment++) {
        const a = segment * spacing, b = a + spacing;
        vertex(fixed, a, line === 0);
        vertex(fixed, b, line === 0);
        vertex(a, fixed, line === 0);
        vertex(b, fixed, line === 0);
      }
    }
    return new BufferGeometry()
      .setAttribute('position', new Float32BufferAttribute(positions, 3))
      .setAttribute('color', new Float32BufferAttribute(colors, 4));
  }, [dark]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return <lineSegments name="hud-attitude-grid" position={[0, -.265, 0]} geometry={geometry}>
    <lineBasicMaterial vertexColors transparent depthWrite={false} />
  </lineSegments>;
}

type Props = {
  instance: string;
  model: string;
  telemetry: Telemetry | null;
  connected: boolean;
  editing: boolean;
  attitude: { roll: number; pitch: number; yaw: number };
};

function ScaledAirframe({ model, instance, feed }: { model: string; instance: string; feed: FlightSceneFeed }) {
  const content = useRef<Group>(null);
  useLayoutEffect(() => {
    const group = content.current;
    if (!group) return;
    group.scale.setScalar(1);
    group.position.set(0, 0, 0);
    group.updateWorldMatrix(true, true);
    // Measure in this branch's own coordinates so measured pitch/roll/yaw
    // cannot change the zoom or the aircraft's local pivot.
    const pivot = group.parent;
    const quaternion = pivot?.quaternion.clone();
    pivot?.quaternion.identity();
    pivot?.updateWorldMatrix(true, true);
    const bounds = new Box3().setFromObject(group);
    if (quaternion) pivot!.quaternion.copy(quaternion);
    if (bounds.isEmpty()) return;
    const size = bounds.getSize(new Vector3()), centre = bounds.getCenter(new Vector3());
    const scale = .56 / Math.max(size.x, size.y, size.z);
    group.scale.setScalar(scale);
    group.position.set(-centre.x * scale, -.198 - bounds.min.y * scale, -centre.z * scale);
  }, [model]);
  return <group ref={content}>
    <SceneAirframe model={model} color="#25bbc1" feed={feed} id={instance} showThrust={false} showAxes={false} />
  </group>;
}

export default function FlightHudAircraft({ instance, model, telemetry, connected, editing, attitude }: Props) {
  const feed = useMemo(() => new FlightSceneFeed(), [connected, instance, model]);
  useEffect(() => {
    if (!connected) return;
    let stop: (() => void) | undefined;
    let active = true;
    void listenSceneFrames(frames => {
      if (!active) return;
      for (const frame of frames) {
        if (Number(frame.instance_id) === Number(instance) && (!frame.model || frame.model === model)) feed.ingest(frame);
      }
    }).then(unlisten => { if (active) stop = unlisten; else unlisten(); }).catch(() => {});
    return () => { active = false; stop?.(); };
  }, [connected, feed, instance, model]);
  useEffect(() => {
    if (!connected || !telemetry) return;
    const properties = Object.fromEntries(Object.entries(telemetry).filter(([key]) => key.includes('/')));
    feed.ingest({ ...telemetry, instance_id: instance, model, properties }, performance.now(), 'fallback');
  }, [connected, feed, instance, model, telemetry]);
  const orientation = sceneAttitude(attitude);
  return <div className="flight-hud-aircraft" role="img" aria-label={uiText('机模及水平三维网格', 'Aircraft model on a level 3D grid')}>
    <Canvas frameloop={connected ? 'always' : 'demand'} dpr={[1, 2]} gl={{ alpha: true, antialias: true }}
      camera={{ position: [.87, .89, .36], fov: 29, near: .01, far: 10 }}
      onCreated={({ camera }) => camera.lookAt(0, -.11, 0)}>
      <hemisphereLight args={['#f5f9ff', '#a7b7c5', 2.45]} />
      <directionalLight position={[1, 2, .8]} intensity={3} color="#fff5e6" />
      <directionalLight position={[-1.1, .6, -1.3]} intensity={2.3} color="#e7f1ff" />
      <OrbitControls enabled={!editing} enablePan={false} enableZoom={false} target={[0, -.11, 0]} />
      <ReferenceGrid />
      <group name="hud-airframe-pose" quaternion={orientation}>
        <Suspense fallback={null}>
          <ScaledAirframe model={model} instance={instance} feed={feed} />
        </Suspense>
      </group>
    </Canvas>
  </div>;
}
