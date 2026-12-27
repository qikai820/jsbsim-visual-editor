import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { RoundedBox } from '@react-three/drei';
import type { Group, Mesh } from 'three';
import type { FlightSceneFeed } from '../../sim/flightSceneState';
import type { Triple } from '../../sim/sceneHoverArm';

const graphite = '#253446', alloy = '#b6c8d8', accent = '#23c2b4';
function Part({size, at = [0,0,0], color = graphite, radius = .002}: {
  size: Triple; at?: Triple; color?: string; radius?: number;
}) {
  return <RoundedBox args={size} position={at} radius={radius} smoothness={2}>
    <meshStandardMaterial color={color} roughness={.51} metalness={.17}/>
  </RoundedBox>;
}

// The ideal collective model has no per-motor RPM. Use translucent rotor
// discs for context, without inventing a measured motor speed.
export function HoverQuad({color}: {color: string}) {
  return <group>
    <Part size={[.152,.071,.195]} color="#e2eaf1" radius={.021}/>
    <Part size={[.16,.034,.201]} at={[0,-.012,0]} radius={.012}/>
    <Part size={[.082,.012,.149]} at={[0,.036,0]} color="#435568" radius={.005}/>
    <Part size={[.062,.005,.039]} at={[0,.042,-.041]} color={color} />
    <Part size={[.076,.014,.006]} at={[0,-.01,-.101]} color={accent} />
    <mesh position={[0,-.052,0]}><cylinderGeometry args={[.052,.033,.046,16]}/><meshStandardMaterial color={graphite}/></mesh>
    {[0,1,2,3].map(i => <group key={i} rotation={[0,Math.PI*(.25+i*.5),0]}>
      <Part size={[.026,.018,.181]} at={[0,0,-.131]} color="#304258" radius={.006}/>
      <Part size={[.0265,.019,.021]} at={[0,0,-.18]} color={i===0 || i===3 ? accent : color}/>
      <group position={[0,.008,-.219]}>
        <mesh><cylinderGeometry args={[.024,.022,.045,20]}/><meshStandardMaterial color={graphite}/></mesh>
        <mesh position={[0,.024,0]}><cylinderGeometry args={[.021,.023,.011,20]}/><meshStandardMaterial color={alloy}/></mesh>
        <group rotation={[-Math.PI/2,0,0]} position={[0,.037,0]}>
          <mesh><circleGeometry args={[.119,48]}/><meshBasicMaterial color="#bfd4e8" side={2} transparent opacity={.28} depthWrite={false}/></mesh>
          <mesh><ringGeometry args={[.115,.119,48]}/><meshBasicMaterial color="#e6f3fb" side={2} transparent opacity={.55} depthWrite={false}/></mesh>
        </group>
        <mesh rotation={[0,.71*i,0]} position={[0,.037,0]}>
          <boxGeometry args={[.23,.004,.014]}/><meshStandardMaterial color="#394457" transparent opacity={.64}/>
        </mesh>
        <mesh position={[0,.04,0]}><cylinderGeometry args={[.008,.014,.014,12]}/><meshStandardMaterial color={graphite}/></mesh>
      </group>
    </group>)}
  </group>;
}

// The arm.urdf link origins are expressed in forward/left/up. The attachment
// offset is measured in body FRD. Three.js uses right/up/aft.
export function VerticalGripper({id, mount = [0,0,.1], read}: {
  id: string; mount?: Triple; read: (now: number) => Triple | undefined;
}) {
  const shaft = useRef<Mesh>(null), palm = useRef<Group>(null);
  const front = useRef<Group>(null), rear = useRef<Group>(null);
  useFrame(({clock}) => {
    const joints = read(clock.oldTime);
    if (!joints || !shaft.current || !palm.current || !front.current || !rear.current) return;
    const [extension, closeFront, closeRear] = joints;
    const length = .15 + extension;
    shaft.current.position.y = -length / 2;
    shaft.current.scale.y = length;
    palm.current.position.y = -length;
    front.current.position.z = -.05 + closeFront;
    rear.current.position.z = .05 - closeRear;
  });
  return <group name={`scene-hoverarm-${id}`} position={[mount[1],-mount[2],-mount[0]]}>
    <Part size={[.058,.05,.058]} color="#344456" radius={.008}/>
    <mesh position={[0,-.061,0]}><cylinderGeometry args={[.022,.02,.081,24]}/><meshStandardMaterial color="#54677c"/></mesh>
    <mesh position={[0,-.102,0]}><cylinderGeometry args={[.022,.02,.012,24]}/><meshStandardMaterial color={accent}/></mesh>
    <mesh ref={shaft} position={[0,-.075,0]} scale={[1,.15,1]}>
      <cylinderGeometry args={[.011,.011,1,20]}/><meshStandardMaterial color={alloy} metalness={.35} roughness={.35}/>
    </mesh>
    <group ref={palm} name={`scene-hoverarm-palm-${id}`} position={[0,-.15,0]}>
      <Part size={[.04,.02,.12]} color="#35475e" radius={.004}/>
      <Part size={[.043,.008,.053]} at={[0,.012,0]} color={alloy}/>
      {([-1,1] as const).map(sign => <group key={sign} ref={sign < 0 ? front : rear}
        name={`scene-hoverarm-${sign < 0 ? 'front' : 'rear'}-${id}`} position={[0,-.035,.05*sign]}>
        <Part size={[.04,.05,.009]} at={[0,0,.0015*sign]} color={accent}/>
        <Part size={[.04,.043,.003]} at={[0,-.002,-.0045*sign]} color="#162631" radius={.001}/>
        <Part size={[.044,.012,.021]} at={[0,.021,.002*sign]} color="#b2c6d5"/>
      </group>)}
    </group>
  </group>;
}

export function Workpiece({size = [.04,.04,.05]}: {size?: Triple}) {
  return <group scale={[size[1],size[2],size[0]]}>
    <Part size={[1,1,1]} radius={.054} color="#ff901b"/>
    <Part size={[1.008,.1,1.008]} at={[0,.17,0]} radius={.018} color="#fff0be"/>
  </group>;
}

export function WorkTable({height, stand = 0}: {height: number; stand?: number}) {
  const thickness = Math.min(height,.032);
  return <group>
    <Part size={[.8,thickness,1.2]} at={[0,height-thickness/2,0]} color="#9bacbe" radius={Math.min(.004, thickness/3)}/>
    {stand > 0 && [-1,1].map(x => [-1,1].map(z => <Part key={'stand'+x+':'+z} size={[.04,stand,.04]}
      at={[x*.14,height+stand/2,z*.135]} color="#4c6784" radius={.002}/>))}
    {height > .05 && [-1,1].map(x => [-1,1].map(z => <Part key={x+':'+z} size={[.045,height-thickness,.045]}
      at={[x*.35,(height-thickness)/2,z*.55]}/>))}
  </group>;
}

export default function HoverArmAirframe({ feed, id, color }: { feed: FlightSceneFeed; id: string; color: string }) {
  return <>
    <HoverQuad color={color}/>
    <VerticalGripper id={id} mount={feed.aircraft.get(id)?.latest.armGeometry?.mount}
      read={now => feed.sample(id,now)?.hoverArm?.joints}/>
  </>;
}
