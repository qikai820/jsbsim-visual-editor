import { uiText } from '../../i18n';
import { useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Html, Line, OrbitControls } from '@react-three/drei';
import { ArrowHelper, Box3, Group, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { FlightSceneFeed, localPosition, propertyAgeMs, SCENE_COLORS, STALE_MS, type CameraMode } from '../../sim/flightSceneState';
import { MAX_VISUAL_GROUND_OFFSET_M } from '../../sim/sceneDocument';
import { SceneAirframe } from './SceneAirframes';
export { MorphQuadAirframe, Xcd20Airframe } from './SceneAirframes';
import { Field, SCENE_FOG, SceneSky } from './FlightSceneEnvironment';
import { createSceneSurfaceTextures, loadSceneSurfaceTextures, type SceneSurfaceTextures } from './sceneSurfaceTextures';
import SceneObjects from './SceneObjects';
import type { SceneEditor } from './useSceneEditor';
import MovingPlatformScene from './MovingPlatformScene';

export type SceneLayers = { grid: boolean; trails: boolean; labels: boolean; thrust: boolean; axes: boolean };
type StartupGround = { altitude: number; complete: (offset?: number) => void };
type Props = {
  feed: FlightSceneFeed; revision: number; selected: string; onSelect: (id: string) => void;
  mode: CameraMode; layers: SceneLayers; onFps: (fps: number) => void; groundAltitude: number | null;
  cameraVersion: number;
  editor: SceneEditor;
  startupGround?: StartupGround;
};

const STARTUP_WINDOW_S = 5;
const GROUND_CLEARANCE_TOLERANCE_M = .3;

function airframeBottom(airframe: Group): number {
  const bounds = new Box3();
  airframe.updateWorldMatrix(true, true);
  airframe.traverseVisible(object => {
    if (object instanceof Mesh && !(object.parent instanceof ArrowHelper)) {
      bounds.expandByObject(object, true);
    }
  });
  return bounds.min.y;
}

function Aircraft({ id, feed, layers, selected, onSelect, revision, groundY, groundKnown, baseAltitude, startupGround, maps }: {
  id: string; feed: FlightSceneFeed; layers: SceneLayers; selected: boolean;
  onSelect: (id: string) => void; revision: number; groundY: number; groundKnown: boolean; maps: SceneSurfaceTextures;
  baseAltitude: number | null; startupGround?: StartupGround;
}) {
  const group = useRef<Group>(null);
  const airframe = useRef<Group>(null);
  const alignmentRevision = useRef(-1);
  const shadow = useRef<Mesh>(null), shadowMaterial = useRef<MeshBasicMaterial>(null);
  const latest = feed.aircraft.get(id)!.latest;
  const color = SCENE_COLORS[(Number(id) - 1) % SCENE_COLORS.length];
  const stale = performance.now() - latest.receivedAt > 2000;
  const trail = feed.aircraft.get(id)!.trail, lastTrail = trail[trail.length - 1];
  const points = useMemo(() => feed.origin ? trail.map(point => localPosition(point, feed.origin!)) : [], [feed.origin, trail, lastTrail]);
  useFrame(({ clock }) => {
    const sample = feed.sample(id, clock.oldTime);
    if (sample && group.current) { group.current.position.copy(sample.position); group.current.quaternion.copy(sample.quaternion); group.current.userData.displayTime = sample.time; }
    if (startupGround && alignmentRevision.current !== revision && baseAltitude !== null && feed.origin
      && sample && !sample.stale && sample.pose.time <= STARTUP_WINDOW_S
      && (sample.pose.state === 'running' || sample.pose.state === 'paused') && airframe.current
      && !sample.pose.platformEnabled && !sample.pose.platform) {
      alignmentRevision.current = revision;
      const bottomAltitude = airframeBottom(airframe.current) + feed.origin.altitude;
      const offset = bottomAltitude - baseAltitude;
      // Use the physical ground as the eligibility check even if display offsets
      // or a loaded scene datum have already moved the scenery.
      if (Math.abs(bottomAltitude - startupGround.altitude) > GROUND_CLEARANCE_TOLERANCE_M
        || Math.abs(offset) > MAX_VISUAL_GROUND_OFFSET_M) {
        startupGround.complete();
      } else if (Math.abs(sample.pose.verticalSpeed ?? 0) <= .5 && Math.abs(sample.pose.speed ?? 0) <= 2) {
        startupGround.complete(offset);
      }
    }
    if (shadow.current && shadowMaterial.current) {
      const height = sample ? sample.position.y - groundY : -1;
      shadow.current.visible = groundKnown && height >= 0 && height < 30;
      if (sample && shadow.current.visible) {
        // Soft reference-plane shade, aligned with the sun. No shadow-map pass.
        // Above the thin runway/pad overlays as well as the reference grass.
        shadow.current.position.set(sample.position.x + height * .5, groundY + .05, sample.position.z - height / 3);
        const size = /voliro/i.test(latest.model) ? 1.6 : 1.1;
        shadow.current.scale.set(size + height * .12, size + height * .09, 1);
        shadowMaterial.current.opacity = .42 * Math.max(0, 1 - height / 30);
      }
    }
  });
  return <>
    <mesh ref={shadow} name={`scene-ground-shade-${id}`} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
      <planeGeometry /><meshBasicMaterial ref={shadowMaterial} map={maps.shadow} color="#1b251d" transparent opacity={0} depthWrite={false} polygonOffset polygonOffsetFactor={-1} />
    </mesh>
    {layers.trails && points.length > 1 && <Line points={points} color={stale ? '#82919e' : color} lineWidth={1.4} transparent opacity={.7} />}
    <group ref={group} name={`scene-aircraft-${id}`} onClick={event => { event.stopPropagation(); onSelect(id); }}>
      <group ref={airframe}>
        <SceneAirframe model={latest.model} color={stale ? '#89949f' : color} feed={feed} id={id} showThrust={layers.thrust && !stale} showAxes={layers.axes} />
      </group>
      {layers.labels && <Html position={[0, .55, 0]} center zIndexRange={[20, 0]}>
        <button className={`scene-aircraft-label ${stale ? 'stale' : ''}`} style={{ borderColor: color }} onClick={() => onSelect(id)}>
          {id} · {latest.model}{stale ? uiText(" · 数据过期", " :: Expiry of data") : ''}
        </button>
      </Html>}
    </group>
  </>;
}

function Rig({ feed, selected, mode, onFps, cameraVersion, groundY, editor }: Props & { groundY: number }) {
  const controls = useRef<any>(null);
  const previous = useRef(new Vector3());
  const reset = useRef(true);
  const fps = useRef({ elapsed: 0, frames: 0 });
  const focus = useRef(-1);
  useEffect(() => { reset.current = true; }, [selected, mode, cameraVersion, feed.origin]);
  useEffect(() => { if (mode === 'ground') reset.current = true; }, [mode, groundY]);
  useFrame(({ camera, clock, scene }, dt) => {
    fps.current.elapsed += dt; fps.current.frames++;
    if (fps.current.elapsed > 1) { onFps(Math.round(fps.current.frames / fps.current.elapsed)); fps.current = { elapsed: 0, frames: 0 }; }
    if (!controls.current) return;
    if (editor.enabled && editor.selectedId && (focus.current !== editor.focusRevision || reset.current)) {
      const object = scene.getObjectByName(`scene-object-${editor.selectedId}`);
      if (object) {
        object.updateWorldMatrix(true, true);
        const bounds = object.userData.sceneFocusBounds;
        const box = bounds ? new Box3(new Vector3().fromArray(bounds[0]), new Vector3().fromArray(bounds[1])).applyMatrix4(object.matrixWorld)
          : new Box3().setFromObject(object);
        if (!box.isEmpty()) {
          const center = box.getCenter(new Vector3()), radius = Math.max(1, box.getSize(new Vector3()).length() * .5);
          camera.position.copy(center).add(new Vector3(1, .7, 1.2).normalize().multiplyScalar(radius * 3));
          camera.up.set(0, 1, 0); controls.current.target.copy(center); controls.current.update();
          reset.current = false;
        }
        focus.current = editor.focusRevision;
      }
    }
    const sample = feed.sample(selected, clock.oldTime);
    const target = sample?.position ?? new Vector3(0, 1, 0);
    if (mode === 'cockpit' && sample) {
      camera.position.copy(new Vector3(0, .15, -.25).applyQuaternion(sample.quaternion).add(target));
      camera.up.copy(new Vector3(0, 1, 0).applyQuaternion(sample.quaternion));
      camera.lookAt(new Vector3(0, 0, -10).applyQuaternion(sample.quaternion).add(target));
    } else {
      camera.up.set(0, 1, 0);
      if (reset.current) {
        let offset = new Vector3(2.5, 1.8, 3.8);
        if (sample && mode === 'follow') offset.applyAxisAngle(new Vector3(0, 1, 0), -sample.pose.yaw * Math.PI / 180);
        let focus = target;
        if (mode === 'fleet') {
          const positions = [...feed.aircraft.keys()].map(id => feed.sample(id, clock.oldTime)?.position).filter((p): p is Vector3 => !!p);
          const center = positions.reduce((sum, p) => sum.add(p), new Vector3()).divideScalar(Math.max(1, positions.length));
          const extent = Math.max(12, ...positions.map(p => p.distanceTo(center)));
          focus = center; offset = new Vector3(extent * .5, extent * 1.3, extent * 1.7);
        }
        if (mode === 'ground') {
          offset = new Vector3(14, groundY + 2 - target.y, 18);
        }
        camera.position.copy(focus).add(offset); controls.current.target.copy(focus);
      } else if (mode === 'follow') {
        const delta = target.clone().sub(previous.current);
        camera.position.add(delta); controls.current.target.add(delta);
      } else if (mode === 'ground') controls.current.target.copy(target);
      controls.current.update();
    }
    previous.current.copy(target); reset.current = false;
  });
  return <OrbitControls ref={controls} makeDefault enabled={mode !== 'cockpit' && mode !== 'ground'} enableDamping dampingFactor={.12}
    minDistance={.4} maxDistance={1500} maxPolarAngle={Math.PI * (mode === 'ground' ? .99 : .495)} />;
}

export default function FlightSceneCanvas(props: Props) {
  const maps = useMemo(createSceneSurfaceTextures, []);
  useEffect(() => {
    const stop = loadSceneSurfaceTextures(maps);
    return () => { stop(); for (const map of Object.values(maps)) map.dispose(); };
  }, [maps]);
  const baseline = props.editor.document.georeference?.altitude ?? props.groundAltitude;
  const groundY = (baseline !== null && props.feed.origin ? baseline - props.feed.origin.altitude : 0)
    + (props.editor.document.visualGroundOffsetM ?? 0);
  return <Canvas className="flight-scene-webgl" dpr={[1, 1.5]} resize={{ offsetSize: true }} camera={{ position: [10, 8, 18], near: .05, far: 5000, fov: 55 }}
    gl={{ antialias: true, powerPreference: 'low-power' }}>
    <color attach="background" args={[SCENE_FOG.color]} /><fog attach="fog" args={[SCENE_FOG.color, SCENE_FOG.near, SCENE_FOG.far]} />
    <SceneSky maps={maps} />
    <hemisphereLight args={['#d6e7f5', '#74795e', 1.7]} /><directionalLight position={[-30, 60, 20]} intensity={2} color="#fff1d6" />
    <Field grid={props.layers.grid} groundY={groundY} maps={maps} scenery={props.editor.document.showBase} />
    <SceneObjects editor={props.editor} groundY={groundY} maps={maps} feed={props.feed} instance={props.selected} />
    {[...props.feed.aircraft].filter(([, entry]) => entry.latest.platformEnabled !== false && entry.latest.platform).map(([id, entry]) =>
      <MovingPlatformScene key={`${id}:${entry.latest.model}:${entry.latest.generation}`} feed={props.feed} id={id} reading={entry.latest.platform!} />)}
    {[...props.feed.aircraft.keys()].map(id => <Aircraft key={id} id={id} {...props} selected={props.selected === id}
      groundY={groundY} groundKnown={props.groundAltitude !== null} baseAltitude={baseline}
      startupGround={props.selected === id ? props.startupGround : undefined} maps={maps} />)}
    <Rig {...props} groundY={groundY} />
  </Canvas>;
}
