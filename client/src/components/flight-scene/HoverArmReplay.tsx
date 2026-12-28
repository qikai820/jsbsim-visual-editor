import { useRef, type MutableRefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import type { Group } from 'three';
import trace from '../../sim/hoverArmTrace.json';
import type { Triple } from '../../sim/sceneHoverArm';
import { HoverQuad, VerticalGripper, Workpiece, WorkTable } from './HoverArmAirframe';

// 50 Hz MCAP from the 100 g table run. All lengths are in 0.1 mm,
// angles in 0.1 mrad. See scripts/export-hoverarm-replay.py.
export const duration = trace.length / 50;
export function reading(seconds: number) {
  return trace[Math.min(trace.length - 1, Math.max(0, Math.round(seconds * 50) - 1))];
}

export function ReplayAssembly({time}: {time: MutableRefObject<number>}) {
  const vehicle = useRef<Group>(null), payload = useRef<Group>(null), shade = useRef<Group>(null);
  const joints = useRef<Triple>([0,0,0]);
  useFrame(() => {
    const row = reading(time.current);
    function pose(group: Group, i: number) {
      group.position.set(row[i+1]/1e4, -row[i+2]/1e4, -row[i]/1e4);
      group.rotation.set(row[i+4]/1e4, -row[i+5]/1e4, -row[i+3]/1e4, 'YXZ');
    }
    pose(vehicle.current!,0);
    pose(payload.current!,9);
    for (let i=0; i<3; ++i) joints.current[i] = row[i+6]/1e4;
    shade.current!.position.set(row[10]/1e4, .7504, -row[9]/1e4);
    shade.current!.scale.setScalar(1 + Math.max(0,row[15]/2500));
  }, -1);
  return <>
    <hemisphereLight args={['#eef6ff','#b0c1cf',1.65]}/>
    <directionalLight position={[2,4,-2]} intensity={2.05} color="#fff6ec"/>
    <directionalLight position={[-2,1,2]} intensity={1.3} color="#95c6ff"/>
    <group ref={vehicle} name="replay-vehicle">
      <HoverQuad color="#12a8ab"/>
      <VerticalGripper id="replay" read={() => joints.current}/>
    </group>
    <group ref={payload} name="replay-payload"><Workpiece/></group>
    <WorkTable height={.75}/>
    <group ref={shade}>
      {[.026,.031,.036,.041].map(r => <mesh key={r} rotation={[-Math.PI/2,0,0]}>
        <circleGeometry args={[r,32]}/><meshBasicMaterial color="#122638" transparent depthWrite={false} opacity={.1}/>
      </mesh>)}
    </group>
    {[0,-.16].map((z,i) => <group position={[0,.7506,z]} key={z}>
      {[0,1,2,3].map(k => <group key={k} rotation={[0,k*Math.PI/2,0]}>
        <mesh position={[.048,0,.033]}><boxGeometry args={[.003,.0004,.033]}/><meshBasicMaterial color={i ? '#00857e' : '#eef6ff'}/></mesh>
        <mesh position={[.033,0,.048]}><boxGeometry args={[.033,.0004,.003]}/><meshBasicMaterial color={i ? '#00857e' : '#eef6ff'}/></mesh>
      </group>)}
    </group>)}
  </>;
}
