import {useJve} from '../../project/state';
import {ProjectAirframe} from '../../project/ProjectAirframe';
import { W6Airframe } from '../../workshop/w6/W6Airframe';
import { isWorkshop, isWorkshopW6 } from '../../workshop/assembly';
import { WorkshopAirframe } from '../../workshop/WorkshopAirframe';
import { memo, useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { createF450 } from '../../workshop/f450/rig';
import { ArrowHelper, BoxGeometry, Color, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Vector3 } from 'three';
import { bodyToSceneBasis, propertyAgeMs, STALE_MS, type FlightSceneFeed } from '../../sim/flightSceneState';
import { isF210, rotorReading } from '../../sim/sceneRotors';
import { isMorphQuad, MORPHQUAD_ARMS, MORPHQUAD_GEOMETRY } from '../../sim/sceneMorphQuad';
import { createMorphQuadModel } from '../../sim/sceneMorphQuadVisual';
import { isXcd20, XCD20_ROTORS } from '../../sim/sceneXcd20';
import { createXcd20Model } from '../../sim/sceneXcd20Visual';
import { createVoliroTModel, VOLIRO_T_GEOMETRY } from '../../sim/sceneVoliroT';
import { createPropellerBlade, createPropellerHub } from '../../sim/scenePropeller';
import { isRadialVectorQuad, RADIAL_VECTOR_ARMS, RADIAL_VECTOR_GEOMETRY } from '../../sim/sceneRadialVectorQuad';
import { createRadialVectorModel } from '../../sim/sceneRadialVectorVisual';
import F210Airframe from './F210Airframe';
import { isHoverArm } from '../../sim/sceneHoverArm';
import HoverArmAirframe, { VerticalGripper } from './HoverArmAirframe';

const Rotor = memo(function Rotor({ x, y, z, radius = .28, feed, id, index, blades = 2, showMotor = true, bladeOffset = .029, pitch, handedness = 1, flipped = false, bladeColor, phase = 0 }: {
  x: number; y: number; z: number; radius?: number; feed: FlightSceneFeed; id: string; index: number; blades?: number; showMotor?: boolean; bladeOffset?: number; pitch?: number; handedness?: number; flipped?: boolean; bladeColor?: string; phase?: number;
}) {
  const bladeGeometry = useMemo(() => {
    const blade = pitch ? createPropellerBlade(radius, pitch, handedness) : new BoxGeometry(radius * .95, .008, .024);
    return flipped ? blade.rotateX(Math.PI) : blade;
  }, [radius, pitch, handedness, flipped]);
  const hubGeometry = useMemo(() => pitch ? createPropellerHub(blades === 2 ? .0095 : .006, blades === 2 ? .0048 : .004, blades === 2 ? .003 : .0015) : null, [pitch, blades]);
  useEffect(() => () => { bladeGeometry.dispose(); hubGeometry?.dispose(); }, [bladeGeometry, hubGeometry]);
  const spinner = useRef<Group>(null), blur = useRef<Mesh>(null);
  const bladeMesh = useRef<InstancedMesh>(null);
  const bladeMaterial = useRef<MeshStandardMaterial>(null), blurMaterial = useRef<MeshBasicMaterial>(null);
  useEffect(() => {
    if (!bladeMesh.current) return;
    // One draw per propeller, retaining the contrasting lead blade.
    for (let blade = 0; blade < blades; blade++) {
      const angle = blade * Math.PI * 2 / blades;
      const transform = new Matrix4().makeRotationY(angle);
      if (!pitch) transform.setPosition(Math.cos(angle) * radius * .48, 0, -Math.sin(angle) * radius * .48);
      bladeMesh.current.setMatrixAt(blade, transform);
      bladeMesh.current.setColorAt(blade, new Color(bladeColor ?? (pitch ? (blade === 0 ? '#42464b' : '#353a40') : (blade === 0 ? '#dce4ee' : '#a7b7c8'))));
    }
    bladeMesh.current.instanceMatrix.needsUpdate = true;
    if (bladeMesh.current.instanceColor) bladeMesh.current.instanceColor.needsUpdate = true;
    bladeMesh.current.computeBoundingSphere();
  }, [radius, blades, pitch, bladeColor]);
  useFrame((_, dt) => {
    const pose = feed.aircraft.get(id)?.latest;
    if (!pose || !spinner.current) return;
    const reading = rotorReading(pose, index);
    // Cap the visible step below half a blade interval even at low frame rates.
    // Full RPM is retained in the inspector; this avoids the wagon-wheel illusion.
    const step = Math.sign(reading.visualAngularVelocity) * Math.min(
      Math.abs(reading.visualAngularVelocity) * Math.min(dt, .1), Math.PI / blades * .75);
    spinner.current.rotation.y = (spinner.current.rotation.y + step) % (Math.PI * 2);
    spinner.current.userData.rpm = reading.rpm;
    spinner.current.userData.source = reading.source;
    spinner.current.userData.angularVelocity = reading.angularVelocity;
    spinner.current.userData.visualAngularVelocity = reading.visualAngularVelocity;
    if (blur.current) blur.current.visible = reading.blur > 0;
    if (blurMaterial.current) blurMaterial.current.opacity = reading.blur;
    if (bladeMaterial.current) bladeMaterial.current.opacity = reading.blur ? .45 : 1;
  });
  return <group position={[x, y, z]}>
    {showMotor && <mesh><cylinderGeometry args={[.021, .021, .045, 8]} /><meshStandardMaterial color="#343e49" /></mesh>}
    <mesh ref={blur} rotation={[-Math.PI / 2, 0, 0]} position={[0, bladeOffset - .002, 0]} visible={false}>
      <circleGeometry args={[radius, 24]} /><meshBasicMaterial ref={blurMaterial} color="#dce8f2" transparent opacity={0} depthWrite={false} side={2} />
    </mesh>
    <group ref={spinner} name={`scene-rotor-${id}-${index}`} position={[0, bladeOffset, 0]} rotation={[0, phase, 0]}>
      <instancedMesh ref={bladeMesh} args={[undefined, undefined, blades]}>
        <primitive object={bladeGeometry} attach="geometry" /><meshStandardMaterial ref={bladeMaterial} color="#ffffff" transparent roughness={pitch ? .7 : .5} metalness={pitch ? .12 : .1} />
      </instancedMesh>
      {hubGeometry && <mesh geometry={hubGeometry}><meshStandardMaterial color={bladeColor ?? '#363b40'} roughness={.7} /></mesh>}
    </group>
  </group>;
});

function ThrustArrow() {
  const arrow = useMemo(() => new ArrowHelper(new Vector3(0, 1, 0), new Vector3(), .8, '#22c8ce', .12, .07), []);
  useEffect(() => () => arrow.dispose(), [arrow]);
  return <primitive object={arrow} />;
}

export function MorphQuadAirframe({ feed, id, color, showThrust }: {
  feed: FlightSceneFeed; id: string; color: string; showThrust: boolean;
}) {
  const model = useMemo(() => createMorphQuadModel(color), [color]);
  useEffect(() => () => model.dispose(), [model]);
  const g = MORPHQUAD_GEOMETRY;
  const outer = useRef<(Group | null)[]>([]), inner = useRef<(Group | null)[]>([]);
  const arrows = useRef<(Group | null)[]>([]);
  useFrame(() => {
    const pose = feed.aircraft.get(id)?.latest;
    pose?.gimbals.forEach((gimbal, arm) => {
      // Rx(-alpha) Rz(-beta) maps the rotor's +Y axis to the XML thrust vector.
      // Absolute angles retain inverted configurations and the last known pose.
      if (outer.current[arm]) outer.current[arm]!.rotation.x = -(gimbal.outer ?? 0);
      if (inner.current[arm]) inner.current[arm]!.rotation.z = -(gimbal.inner ?? 0);
      if (arrows.current[arm]) arrows.current[arm]!.visible = gimbal.outer !== null && gimbal.inner !== null
        && (propertyAgeMs(gimbal.outerSampleAt) ?? Infinity) < STALE_MS
        && (propertyAgeMs(gimbal.innerSampleAt) ?? Infinity) < STALE_MS;
    });
  });
  return <group name={`scene-morphquad-${id}`}>
    <primitive object={model.frame} />
    {MORPHQUAD_ARMS.map((arm, i) => <group key={i} position={[arm.x, g.gimbalY, arm.z]}>
      <group ref={node => { outer.current[i] = node; }} name={`scene-gimbal-outer-${id}-${i}`}>
        <primitive object={model.rings[i]} />
        <group ref={node => { inner.current[i] = node; }} name={`scene-gimbal-inner-${id}-${i}`}>
          <primitive object={model.pods[i]} />
          {arm.senses.map((sense, pair) => <Rotor key={pair} feed={feed} id={id} index={i * 2 + pair}
            x={0} y={pair ? -g.propellerY : g.propellerY} z={0} radius={g.rotorRadius}
            pitch={g.propellerPitch} handedness={sense} blades={3} showMotor={false} bladeOffset={0} bladeColor="#ef840b" phase={pair * Math.PI / 3} />)}
          {showThrust && <group ref={node => { arrows.current[i] = node; }} visible={false}><ThrustArrow /></group>}
        </group>
      </group>
    </group>)}
  </group>;
}

export function RadialVectorQuadAirframe({ feed, id, color, showThrust }: {
  feed: FlightSceneFeed; id: string; color: string; showThrust: boolean;
}) {
  const model = useMemo(() => createRadialVectorModel(color), [color]);
  useEffect(() => () => model.dispose(), [model]);
  const outer = useRef<(Group | null)[]>([]), inner = useRef<(Group | null)[]>([]);
  const arrows = useRef<(Group | null)[]>([]);
  useFrame(() => {
    const gimbals = feed.aircraft.get(id)?.latest.gimbals;
    gimbals?.forEach((gimbal, index) => {
      const roll = outer.current[index], tilt = inner.current[index], arrow = arrows.current[index];
      // The arm frame is radial/up/tangent. Rx(A) Rz(-B) gives exactly the
      // thrust direction used in RadialGimbals.xml, including inverted poses.
      if (roll && gimbal.outer !== null) roll.rotation.x = gimbal.outer;
      if (tilt && gimbal.inner !== null) tilt.rotation.z = -gimbal.inner;
      if (arrow) arrow.visible = (propertyAgeMs(gimbal.outerSampleAt) ?? Infinity) < STALE_MS
        && (propertyAgeMs(gimbal.innerSampleAt) ?? Infinity) < STALE_MS;
    });
  });
  return <group name={`scene-radial-vector-quad-${id}`}>
    <mesh geometry={model.fixed} material={model.material} />
    {RADIAL_VECTOR_ARMS.map((arm, index) => <group key={index} position={[arm.x, RADIAL_VECTOR_GEOMETRY.jointHeight, arm.z]} rotation={[0, arm.azimuth, 0]}>
      <group ref={node => { outer.current[index] = node; }} name={`scene-radial-a-${id}-${index}`}>
        <mesh geometry={model.outer} material={model.material} />
        <group ref={node => { inner.current[index] = node; }} name={`scene-radial-b-${id}-${index}`}>
          <mesh geometry={model.inner} material={model.material} />
          <Rotor x={0} y={RADIAL_VECTOR_GEOMETRY.hubOffset} z={0} radius={RADIAL_VECTOR_GEOMETRY.rotorRadius}
            pitch={RADIAL_VECTOR_GEOMETRY.rotorPitch} handedness={arm.sense} showMotor={false} bladeOffset={0}
            feed={feed} id={id} index={index} bladeColor="#242e39" phase={Math.PI / 4} />
          {showThrust && <group ref={node => { arrows.current[index] = node; }} visible={false} scale={.35}><ThrustArrow /></group>}
        </group>
      </group>
    </group>)}
  </group>;
}

export function Xcd20Airframe({ feed, id, color, showThrust }: {
  feed: FlightSceneFeed; id: string; color: string; showThrust: boolean;
}) {
  const model = useMemo(() => createXcd20Model(color), [color]);
  useEffect(() => () => model.dispose(), [model]);
  const arrows = useRef<(Group | null)[]>([]);
  useFrame((_, dt) => {
    const pose = feed.aircraft.get(id)?.latest;
    if (!pose) return;
    model.rotors.forEach((spinner, index) => {
      const reading = rotorReading(pose, index);
      const step = Math.sign(reading.visualAngularVelocity) * Math.min(
        Math.abs(reading.visualAngularVelocity) * Math.min(dt, .1), Math.PI / 3 * .75);
      spinner.rotation.y = (spinner.rotation.y + step) % (Math.PI * 2);
      Object.assign(spinner.userData, { rpm: reading.rpm, source: reading.source,
        angularVelocity: reading.angularVelocity, visualAngularVelocity: reading.visualAngularVelocity });
      model.blurDisks[index].visible = reading.blur > 0;
      model.blurDisks[index].material.opacity = reading.blur;
      if (arrows.current[index]) arrows.current[index]!.visible = reading.angularVelocity !== 0;
    });
  });
  return <group name={`scene-xcd20-${id}`}>
    <primitive object={model.root} />
    {showThrust && XCD20_ROTORS.map(r => <group key={r.channel}
      ref={node => { arrows.current[r.channel] = node; }} visible={false}
      position={[r.x, r.y, r.z]} scale={.35}><ThrustArrow /></group>)}
  </group>;
}

function F450Airframe({feed,id}: {feed: FlightSceneFeed; id: string}) {
  const rig = useMemo(() => createF450(id), [id]);
  useEffect(() => rig.dispose, [rig]);
  useFrame(({clock},dt) => {
    const sample = feed.sample(id,clock.oldTime);
    if (!sample) return;
    const {pose,hoverArm} = sample;
    rig.pose(!!pose.armGeometry?.enabled, pose.armGeometry?.mount, hoverArm?.joints);
    rig.spin(pose.rpm.map((rpm,i) => (propertyAgeMs(pose.rpmSampleAt[i]) ?? Infinity) < STALE_MS ? rpm : null),
      !sample.stale && pose.state === 'running' ? dt : 0);
  });
  return <primitive object={rig.root} />;
}

export function SceneAirframe({ model, color, feed, id, showThrust, showAxes }: {
  model: string; color: string; feed: FlightSceneFeed; id: string; showThrust: boolean; showAxes: boolean;
}) {
  const voliro = /voliro/i.test(model);
  const radialVector = isRadialVectorQuad(model);
  const photoModel = useMemo(() => voliro ? createVoliroTModel(color) : null, [voliro, color]);
  useEffect(() => () => photoModel?.dispose(), [photoModel]);
  const multirotor = /f450|quad|multi|h7|morph/i.test(model);
  const latest = feed.aircraft.get(id)?.latest;
  const lastTilt = useRef(latest?.tilt ?? 0);
  const pivots = useRef<(Group | null)[]>([]);
  useEffect(() => { lastTilt.current = feed.aircraft.get(id)?.latest.tilt ?? 0; }, [feed, id, latest?.generation, model]);
  useFrame(() => {
    const measured = feed.aircraft.get(id)?.latest;
    if (measured?.tilt != null && (propertyAgeMs(measured.tiltSampleAt) ?? Infinity) < STALE_MS) lastTilt.current = measured.tilt;
    for (const pivot of pivots.current) if (pivot) pivot.rotation.x = -lastTilt.current;
  });
  const visual=useJve(s=>s.project?.models.find(m=>m.name===model)?.visual);
  if(visual?.renderer==='asset')return <group>
    <ProjectAirframe visual={visual} id={id} feed={feed}/>
    {showAxes && <axesHelper args={[1]} quaternion={bodyToSceneBasis()} />}
  </group>;
  if (isF210(model)) return <group name={`scene-f210-${id}`}>
    <F210Airframe key={latest?.generation} feed={feed} id={id} />
    {showAxes && <axesHelper args={[1]} quaternion={bodyToSceneBasis()} />}
  </group>;
  if (/^F450_PX4$/i.test(model)) return <group>
    <F450Airframe key={latest?.generation} feed={feed} id={id} />
    {showAxes && <axesHelper args={[1]} quaternion={bodyToSceneBasis()} />}
  </group>;
  if (isWorkshopW6(model)) return <group name={`scene-w6-${id}`}>
    <W6Airframe key={latest?.generation} feed={feed} id={id} />
    {showAxes && <axesHelper args={[1]} quaternion={bodyToSceneBasis()} />}
  </group>;
  if (isWorkshop(model)) return <group>
    <WorkshopAirframe key={latest?.generation} feed={feed} id={id} model={model} />
    {showAxes && <axesHelper args={[1]} quaternion={bodyToSceneBasis()} />}
  </group>;
  if (isHoverArm(model) && latest?.armGeometry?.enabled !== false) return <group>
    <HoverArmAirframe feed={feed} id={id} color={color} />
    {showAxes && <axesHelper args={[1]} quaternion={bodyToSceneBasis()} />}
  </group>;
  return <group>
    {latest?.armGeometry?.enabled && <VerticalGripper key={latest.generation} id={id} mount={latest.armGeometry.mount}
      read={now => feed.sample(id,now)?.hoverArm?.joints}/>}
    {!voliro && !radialVector && !isMorphQuad(model) && !isXcd20(model) && <><mesh><boxGeometry args={[.16, .09, .22]} /><meshStandardMaterial color="#d9e1e8" roughness={.65} /></mesh>
      <mesh position={[0, .048, -.065]}><boxGeometry args={[.12, .008, .04]} /><meshBasicMaterial color={color} /></mesh></>}
    {radialVector ? <RadialVectorQuadAirframe key={`${model}:${latest?.generation}`} feed={feed} id={id} color={color} showThrust={showThrust} />
      : isMorphQuad(model) ? <MorphQuadAirframe key={`${model}:${latest?.generation}`} feed={feed} id={id} color={color} showThrust={showThrust} /> : isXcd20(model) ? <Xcd20Airframe key={`${model}:${latest?.generation}`} feed={feed} id={id} color={color} showThrust={showThrust} /> : voliro ? <>
      {photoModel && <primitive object={photoModel.frame} />}
      {[-VOLIRO_T_GEOMETRY.halfSpan, VOLIRO_T_GEOMETRY.halfSpan].map((x, index) => <group key={x} name={`scene-tilt-${id}-${index}`} ref={node => { pivots.current[index] = node; }} position={[x, 0, -VOLIRO_T_GEOMETRY.frontBodyX]}>
        {photoModel && <primitive object={photoModel.pods[index]} />}
        <Rotor feed={feed} id={id} index={index === 1 ? 0 : 2} x={0} y={VOLIRO_T_GEOMETRY.coaxialSpacing / 2} z={0} radius={VOLIRO_T_GEOMETRY.frontPropellerRadius} pitch={VOLIRO_T_GEOMETRY.frontPropellerPitch} handedness={index === 1 ? 1 : -1} showMotor={false} bladeOffset={0} />
        <Rotor feed={feed} id={id} index={index === 1 ? 1 : 3} x={0} y={-VOLIRO_T_GEOMETRY.coaxialSpacing / 2} z={0} radius={VOLIRO_T_GEOMETRY.frontPropellerRadius} pitch={VOLIRO_T_GEOMETRY.frontPropellerPitch} handedness={index === 1 ? -1 : 1} showMotor={false} bladeOffset={0} />
        {showThrust && latest?.tilt != null && (propertyAgeMs(latest.tiltSampleAt) ?? Infinity) < STALE_MS && <ThrustArrow />}
      </group>)}
      <Rotor feed={feed} id={id} index={4} x={0} y={VOLIRO_T_GEOMETRY.tailHubOffset} z={-VOLIRO_T_GEOMETRY.tailBodyX} radius={VOLIRO_T_GEOMETRY.tailPropellerRadius} pitch={VOLIRO_T_GEOMETRY.tailPropellerPitch} handedness={-1} blades={3} showMotor={false} bladeOffset={0} />
      <Rotor feed={feed} id={id} index={5} x={0} y={-VOLIRO_T_GEOMETRY.tailHubOffset} z={-VOLIRO_T_GEOMETRY.tailBodyX} radius={VOLIRO_T_GEOMETRY.tailPropellerRadius} pitch={VOLIRO_T_GEOMETRY.tailPropellerPitch} handedness={-1} flipped phase={Math.PI / 3} blades={3} showMotor={false} bladeOffset={0} />
    </> : multirotor ? <>
      {[-Math.PI / 4, Math.PI / 4].map(angle => <mesh key={angle} rotation={[0, angle, 0]}>
        <boxGeometry args={[.64, .024, .025]} /><meshStandardMaterial color="#35414f" />
      </mesh>)}
      {[-1, 1].flatMap((x, a) => [-1, 1].map((z, b) => <Rotor key={`${x}:${z}`} feed={feed} id={id} index={a * 2 + b} x={x * .225} y={0} z={z * .225} radius={.127} />))}
    </> : <>
      <mesh position={[0, 0, .12]}><boxGeometry args={[.12, .13, 1.15]} /><meshStandardMaterial color="#dbe4ed" /></mesh>
      <mesh position={[0, 0, -.05]}><boxGeometry args={[1.8, .035, .3]} /><meshStandardMaterial color={color} /></mesh>
      <mesh position={[0, .04, .62]}><boxGeometry args={[.65, .025, .18]} /><meshStandardMaterial color="#dbe4ed" /></mesh>
      <mesh position={[0, .16, .62]}><boxGeometry args={[.025, .28, .2]} /><meshStandardMaterial color={color} /></mesh>
      <group position={[0, 0, -.49]} rotation={[-Math.PI / 2, 0, 0]}><Rotor feed={feed} id={id} index={0} x={0} y={0} z={0} radius={.18} /></group>
    </>}
    {showAxes && <axesHelper args={[1]} quaternion={bodyToSceneBasis()} />}
  </group>;
}
