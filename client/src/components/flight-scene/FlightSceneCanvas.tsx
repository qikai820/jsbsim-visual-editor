import { uiText } from '../../i18n';
import { Suspense, useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Html, Line, OrbitControls } from '@react-three/drei';
import { Box3, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { bodyToSceneBasis, DEFAULT_THIRD_PERSON_CAMERA, FlightSceneFeed, localPosition, sceneAttitude, SCENE_COLORS, type CameraMode, type ThirdPersonCamera } from '../../sim/flightSceneState';
import { cameraVerticalFov, type SceneSensorMount, type SceneSensorMounts } from '../../sim/sceneSensorMounts';
import { isXcd20 } from '../../sim/sceneXcd20';
import { SceneGroundAlignment } from '../../sim/sceneGroundAlignment';
import { SceneAirframe } from './SceneAirframes';
import { isRadialVectorQuad } from '../../sim/sceneRadialVectorQuad';
import { isW6PX4, isWorkshopQuad } from '../../workshop/assembly';
import { WorkTable, Workpiece } from './HoverArmAirframe';
import { isHoverArm } from '../../sim/sceneHoverArm';
export { MorphQuadAirframe, Xcd20Airframe } from './SceneAirframes';
import { Field, SCENE_FOG, SceneSky } from './FlightSceneEnvironment';
import { createSceneSurfaceTextures, loadSceneSurfaceTextures, type SceneSurfaceTextures } from './sceneSurfaceTextures';
import SceneObjects from './SceneObjects';
import type { SceneEditor } from './useSceneEditor';
import MovingPlatformScene from './MovingPlatformScene';

export type SceneLayers = { grid: boolean; trails: boolean; labels: boolean; thrust: boolean; axes: boolean };
type Props = {
  feed: FlightSceneFeed; selected: string; onSelect: (id: string) => void;
  mode: CameraMode; layers: SceneLayers; onFps: (fps: number) => void; groundAltitude: number | null;
  cameraVersion: number;
  editor: SceneEditor;
  hiddenRoof?: string;
  alignGroundStarts: boolean;
  localBench?: boolean;
  selectedModelGround: number | undefined;
  sensorMounts?: SceneSensorMounts;
  sensorAlignedInstance?: string;
  thirdPerson?: ThirdPersonCamera;
};

const DEFAULT_FOV = 55;
const FRD_AXES = bodyToSceneBasis();
const MID360_AXES = bodyToSceneBasis().multiply(new Quaternion(1, 0, 0, 0));
const FIRST_PERSON_MOUNT = { position: new Vector3(0, .15, -.25), orientation: new Quaternion() };

function SensorOrigin({ name, mount, color, axes }: { name: string; mount: SceneSensorMount; color: string; axes: Quaternion }) {
  return <group name={name} position={mount.position} quaternion={mount.orientation}>
    <mesh><sphereGeometry args={[.012, 12, 8]} /><meshBasicMaterial color={color} /></mesh>
    <axesHelper args={[.085]} quaternion={axes} />
  </group>;
}

function Aircraft({ id, feed, layers, onSelect, groundY, groundKnown, alignGroundStarts, modelGround, maps, sensorMounts, showBody }: {
  id: string; feed: FlightSceneFeed; layers: SceneLayers;
  onSelect: (id: string) => void; groundY: number; groundKnown: boolean; maps: SceneSurfaceTextures;
  alignGroundStarts: boolean; modelGround?: number; sensorMounts?: SceneSensorMounts; showBody: boolean;
}) {
  const group = useRef<Group>(null);
  const airframe = useRef<Group>(null);
  const placement = useRef<Group>(null);
  const payload = useRef<Group>(null), table = useRef<Group>(null);
  const entry = feed.aircraft.get(id)!;
  const alignment = useMemo(() => new SceneGroundAlignment(), [entry]);
  const inverseAttitude = useMemo(() => new Quaternion(), []);
  const shadow = useRef<Mesh>(null), shadowMaterial = useRef<MeshBasicMaterial>(null);
  const latest = entry.latest;
  const hoverArm = latest.armGeometry?.enabled ?? isHoverArm(latest.model);
  const color = SCENE_COLORS[(Number(id) - 1) % SCENE_COLORS.length];
  const stale = performance.now() - latest.receivedAt > 2000;
  const trail = feed.aircraft.get(id)!.trail, lastTrail = trail[trail.length - 1];
  const points = useMemo(() => feed.origin ? trail.map(point => localPosition(point, feed.origin!)) : [], [feed.origin, trail, lastTrail]);
  useFrame(({ clock }) => {
    if (feed.aircraft.get(id) !== entry) return;
    const sample = feed.sample(id, clock.oldTime);
    if (payload.current) {
      const position = sample?.hoverArm?.payload;
      payload.current.visible = !!position;
      if (position) payload.current.position.copy(position);
      if (sample?.hoverArm?.rotation) payload.current.quaternion.copy(sample.hoverArm.rotation);
    }
    if (table.current) {
      table.current.visible = !!sample?.hoverArm;
      if (sample?.hoverArm) {
        table.current.position.copy(sample.hoverArm.origin);
        table.current.position.x += sample.pose.armGeometry?.tableEast ?? 0;
        table.current.position.z -= sample.pose.armGeometry?.tableNorth ?? 0;
      }
    }
    const platformLift = feed.platformDisplayLift(id);
    if (placement.current) placement.current.position.y = platformLift;
    if (sample && group.current && airframe.current && feed.origin) {
      const { pose, time } = sample;
      const onPlatform = pose.platformEnabled === true || !!pose.platform;
      group.current.position.copy(sample.position);
      group.current.quaternion.copy(sample.quaternion);
      group.current.userData.displayTime = time;
      // XCD20 can publish body pose before the platform probe is answered.
      const platformPending = isXcd20(pose.model) && pose.platformEnabled === undefined && pose.platformAvailable !== false;
      const enabled = alignGroundStarts && !hoverArm && !isW6PX4(pose.model) && !onPlatform && !platformPending;
      const lift = enabled ? alignment.update(airframe.current, pose, time, clock.oldTime,
        sample.position.y + feed.origin.altitude, feed.origin.altitude, modelGround) : 0;
      entry.visualGroundCorrectionM = enabled ? alignment.correction : undefined;
      airframe.current.position.set(0, lift, 0)
        .applyQuaternion(inverseAttitude.copy(sample.quaternion).invert());
    }
    if (shadow.current && shadowMaterial.current) {
      const height = sample ? sample.position.y + platformLift - groundY : -1;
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
    {hoverArm && <group ref={payload} name={`scene-hoverarm-payload-${id}`} visible={false}>
      <Workpiece size={latest.armGeometry?.size}/>
    </group>}
    {hoverArm && !!latest.armGeometry?.table && <group ref={table} name={`scene-hoverarm-table-${id}`} visible={false}>
      <WorkTable height={latest.armGeometry.table} stand={latest.armGeometry.stand}/>
    </group>}
    <mesh ref={shadow} name={`scene-ground-shade-${id}`} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
      <planeGeometry /><meshBasicMaterial ref={shadowMaterial} map={maps.shadow} color="#1b251d" transparent opacity={0} depthWrite={false} polygonOffset polygonOffsetFactor={-1} />
    </mesh>
    <group ref={placement}>
      {layers.trails && points.length > 1 && <Line points={points} color={stale ? '#82919e' : color} lineWidth={1.4} transparent opacity={.7} />}
      <group ref={group} name={`scene-aircraft-${id}`} visible={showBody}
        onClick={showBody ? event => { event.stopPropagation(); onSelect(id); } : undefined}>
        <group ref={airframe} name={`scene-airframe-${id}`}>
          <SceneAirframe model={latest.model} color={stale ? '#89949f' : color} feed={feed} id={id} showThrust={layers.thrust && !stale} showAxes={layers.axes} />
        </group>
        {layers.axes && sensorMounts?.camera && <SensorOrigin name="scene-camera-optical-center" mount={sensorMounts.camera} color="#8fd3ff" axes={FRD_AXES} />}
        {layers.axes && sensorMounts?.mid360 && <SensorOrigin name="scene-mid360-scan-origin" mount={sensorMounts.mid360} color="#ffc15d" axes={MID360_AXES} />}
        {showBody && layers.labels && <Html position={[0, .55, 0]} center zIndexRange={[20, 0]}>
          <button className={`scene-aircraft-label ${stale ? 'stale' : ''}`} style={{ borderColor: color }} onClick={() => onSelect(id)}>
            {id} · {latest.model}{stale ? uiText(" · 数据过期", " :: Expiry of data") : ''}
          </button>
        </Html>}
      </group>
    </group>
  </>;
}

function Rig({ feed, selected, mode, onFps, cameraVersion, groundY, editor, hiddenRoof, sensorMounts,
  thirdPerson = DEFAULT_THIRD_PERSON_CAMERA }: Props & { groundY: number }) {
  const controls = useRef<any>(null);
  const previous = useRef(new Vector3());
  const reset = useRef(true);
  const fps = useRef({ elapsed: 0, frames: 0 });
  const focus = useRef(-1);
  // The scene body frame and camera both face -Z, with +Y up.
  const thirdPersonMount = useMemo(() => ({
    position: new Vector3(thirdPerson.right, thirdPerson.up, thirdPerson.back),
    orientation: sceneAttitude(thirdPerson),
  }), [thirdPerson]);
  const bodyMount = mode === 'third-person' ? thirdPersonMount : mode === 'first-person' ? FIRST_PERSON_MOUNT : undefined;
  const model = feed.aircraft.get(selected)?.latest.model ?? '';
  const radialVector = isRadialVectorQuad(model), hoverArm = feed.aircraft.get(selected)?.latest.armGeometry?.enabled ?? isHoverArm(model);
  const w6 = isW6PX4(model);
  useEffect(() => { reset.current = true; }, [selected, mode, cameraVersion, feed.origin, radialVector, hoverArm, w6, hiddenRoof]);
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
    const cameraMount = mode === 'cockpit' ? sensorMounts?.camera : undefined;
    if (camera instanceof PerspectiveCamera) {
      const fov = cameraMount ? cameraVerticalFov(cameraMount.horizontalFov, camera.aspect) : DEFAULT_FOV;
      if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
    }
    if (cameraMount && sample) {
      camera.position.copy(cameraMount.position).applyQuaternion(sample.quaternion).add(sample.position);
      camera.quaternion.copy(sample.quaternion).multiply(cameraMount.orientation);
      return;
    }
    const target = sample?.position ?? new Vector3(0, 1, 0);
    target.y += feed.platformDisplayLift(selected);
    if (bodyMount && sample) {
      camera.position.copy(bodyMount.position).applyQuaternion(sample.quaternion).add(target);
      camera.quaternion.copy(sample.quaternion).multiply(bodyMount.orientation);
    } else if (mode === 'cockpit' && sample) {
      camera.position.copy(new Vector3(0, .15, -.25).applyQuaternion(sample.quaternion).add(target));
      camera.up.copy(new Vector3(0, 1, 0).applyQuaternion(sample.quaternion));
      camera.lookAt(new Vector3(0, 0, -10).applyQuaternion(sample.quaternion).add(target));
    } else {
      if (hoverArm && (mode === 'follow' || mode === 'free')) target.y -= .22;
      camera.up.set(0, 1, 0);
      if (reset.current) {
        let offset = new Vector3(2.5, 1.8, 3.8);
        if (w6 && (mode === 'follow' || mode === 'free')) offset.set(.91, .45, -.88);
        if (radialVector && (mode === 'follow' || mode === 'free')) offset.multiplyScalar(.30);
        if (hoverArm && (mode === 'follow' || mode === 'free')) {
          if (isWorkshopQuad(model)) offset.set(1.52, .53, .77);
          else offset.set(.99,.23,.38);
        }
        if (sample && mode === 'follow') offset.applyAxisAngle(new Vector3(0, 1, 0), -sample.pose.yaw * Math.PI / 180);
        let focus = target;
        if (mode === 'free' && hiddenRoof && !editor.enabled) {
          focus = new Vector3(0, groundY, 0);
          offset = new Vector3(38, 98, 49);
        }
        if (mode === 'fleet') {
          const positions = [...feed.aircraft.keys()].flatMap(id => {
            const position = feed.sample(id, clock.oldTime)?.position;
            if (!position) return [];
            position.y += feed.platformDisplayLift(id);
            return [position];
          });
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
  return <OrbitControls ref={controls} makeDefault enabled={!bodyMount && mode !== 'cockpit' && mode !== 'ground'} enableDamping dampingFactor={.12}
    minDistance={.4} maxDistance={1500} maxPolarAngle={Math.PI * (mode === 'ground' ? .99 : .495)} />;
}

export default function FlightSceneCanvas(props: Props) {
  const maps = useMemo(createSceneSurfaceTextures, []);
  useEffect(() => {
    const stop = loadSceneSurfaceTextures(maps);
    return () => { stop(); for (const map of Object.values(maps)) map.dispose(); };
  }, [maps]);
  const baseline = props.localBench ? props.groundAltitude
    : props.editor.document.georeference?.altitude ?? props.groundAltitude;
  const visualOffset = props.editor.document.visualGroundOffsetM ?? 0;
  const groundY = (baseline !== null && props.feed.origin ? baseline - props.feed.origin.altitude : 0)
    + visualOffset;
  return <Canvas className="flight-scene-webgl" dpr={[1, 1.5]} resize={{ offsetSize: true }} camera={{ position: [10, 8, 18], near: .05, far: 5000, fov: DEFAULT_FOV }}
    gl={{ antialias: true, powerPreference: 'low-power' }}>
    <color attach="background" args={[SCENE_FOG.color]} /><fog attach="fog" args={[SCENE_FOG.color, SCENE_FOG.near, SCENE_FOG.far]} />
    <SceneSky maps={maps} />
    <hemisphereLight args={['#d6e7f5', '#74795e', 1.7]} /><directionalLight position={[-30, 60, 20]} intensity={2} color="#fff1d6" />
    <Field grid={props.layers.grid} groundY={groundY} maps={maps} scenery={props.editor.document.showBase} />
    <SceneObjects editor={props.editor} groundY={groundY} maps={maps} feed={props.feed} instance={props.selected} hiddenObject={props.hiddenRoof} />
    {[...props.feed.aircraft].filter(([, entry]) => entry.latest.platformEnabled !== false && entry.latest.platform).map(([id, entry]) =>
      <MovingPlatformScene key={`${id}:${entry.latest.model}:${entry.latest.generation}`} feed={props.feed} id={id} reading={entry.latest.platform!}
        surfaceAltitude={baseline === null ? null : baseline + visualOffset} />)}
    {[...props.feed.aircraft].map(([id, entry]) =>
      <Suspense key={`${id}:${entry.latest.model}:${entry.latest.generation}:${entry.latest.epoch ?? ''}`} fallback={null}>
        <Aircraft id={id} {...props} groundY={groundY} groundKnown={props.groundAltitude !== null}
          showBody={props.mode !== 'first-person' || id !== props.selected}
          alignGroundStarts={props.alignGroundStarts && !(id === props.sensorAlignedInstance && props.mode === 'cockpit')}
          sensorMounts={id === props.selected && props.mode !== 'cockpit' ? props.sensorMounts : undefined}
          modelGround={props.selected === id ? props.selectedModelGround : undefined} maps={maps} />
      </Suspense>)}
    <Rig {...props} groundY={groundY} />
  </Canvas>;
}
