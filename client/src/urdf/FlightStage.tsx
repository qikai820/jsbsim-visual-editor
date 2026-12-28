import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { Euler, MathUtils, Vector3 } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Hangar, Shade } from '../workshop/f450/Stage';
import { model } from '../workshop/f450/assembly';
import { Workpiece } from '../components/flight-scene/HoverArmAirframe';
import { parseUrdf, type Pose } from './model';
import { createUrdfRig } from './rig';
import type { Request, Flight } from './session';

const point = ([n,e,d]:number[])=>new Vector3(e,-d,-n);
type Props={request:Request; frame?:Flight; names:string[]; view:string; com:boolean; collision:boolean};

function World({request,frame:f,names,view,com,collision}:Props) {
  const robot=useMemo(()=>parseUrdf(request.xml),[request.xml]);
  const rig=useMemo(()=>createUrdfRig(robot,request.additions),[robot,request.additions]);
  const {camera,gl,invalidate,size}=useThree();
  const controls=useRef<OrbitControls>();
  const last=useRef(0);
  const arm=!!rig.arm;
  const body=point(f?.ned??[0,0,-.36]);
  const box=f?.box&&point(f.box);
  useEffect(()=>()=>rig.dispose(),[rig]);
  useLayoutEffect(()=>{
    const control=controls.current=new OrbitControls(camera,gl.domElement);
    control.minDistance=.08;
    control.maxDistance=9;
    control.addEventListener('change',()=>invalidate());
    return ()=>control.dispose();
  },[camera,gl,invalidate]);
  useLayoutEffect(()=>{
    const pose:Pose={};
    for(const joint of robot.joints) {
      const i=names.indexOf(joint.name);
      if(i>=0) pose[joint.child]=f?.positions[i]??0;
    }
    const leg=f&&!arm?Math.round(110*Math.sin(.980367276+pose.L_FrontArm)+
      195*Math.sin(2.274936972+pose.L_FrontArm+pose.L_FrontRod)):240;
    const offset=request.binding.xyz?.split(/\s+/).map(Number)??[0,0,0];
    rig.update({selected:'',edits:{},pose,leg:MathUtils.clamp(leg||240,200,270),collision,
      transparent:false,showCom:false,sample:f??null,offset});
    rig.assembly.position.copy(body);
    rig.center.visible=!!f&&com;
    if(f) {
      rig.center.position.copy(point(f.cg));
      rig.arm?.spin(f.rpm??[],Math.min(.1,Math.max(0,f.t-last.current)));
      last.current=f.t;
    }
    const c=controls.current!;
    c.enabled=view==='free';
    if(!c.enabled) {
      const t=f?.t??0;
      const step=(a:number,b:number)=>MathUtils.smoothstep(t,a,b);
      const wide=view==='wide'?1:view==='auto'&&arm?step(9,13)-step(21,26)+step(46,51)-step(60,63):0;
      const detail=arm?(view==='close'?1:view==='auto'?step(28,31.6)-step(34,36.5)+step(37.7,39.2)-step(40.2,43.5):0):0;
      const focus=body.clone().add(new Vector3(0,arm?-.15:-.135,0));
      const delta=arm?new Vector3(1.08,.44,.58):new Vector3(-.66,.32,-.86);
      if(rig.arm) {
        const palm=rig.arm.links.palm.getWorldPosition(new Vector3());
        focus.lerp(palm.add(new Vector3(0,-.042,0)),detail);
        delta.lerp(new Vector3(.48,.12,.1),detail);
      }
      focus.lerp(arm?new Vector3(0,1.9,-.55):new Vector3(0,.25,0),wide);
      delta.lerp(arm?new Vector3(6.5,1.05,1.3):new Vector3(-1.8,.75,-1.2),wide);
      camera.position.copy(focus).addScaledVector(delta,Math.max(1,1.18*size.height/size.width));
      camera.lookAt(focus);
      c.target.copy(focus);
    }
    invalidate();
  },[f,names,rig,view,com,collision,camera,body,arm,robot,request,size,invalidate]);
  const [r,p,y]=f?.boxRpy??[0,0,0];
  return <>
    <color attach="background" args={['#dce7f1']}/>
    <hemisphereLight args={['#ffffff','#bad3e8',1.85]}/>
    <directionalLight position={[4,7,-3]} intensity={2}/>
    <directionalLight position={[-3,4,5]} intensity={1.25}/>
    <primitive object={rig.assembly}/>
    {arm?<Hangar/>:<>
      <gridHelper args={[12,120,'#7f98ac','#a8bac8']}/>
      <mesh rotation={[-Math.PI/2,0,0]} position={[0,-.001,0]}>
        <planeGeometry args={[12,12]}/><meshStandardMaterial color="#bccbd6"/>
      </mesh>
    </>}
    {box&&<>
      <group position={box} rotation={new Euler(p,-y,-r,'YXZ')}>
        <Workpiece size={model.size as [number,number,number]}/>
      </group>
      <Shade at={[box.x,model.table.height+.001,box.z]} size={.24} opacity={.7/(1+Math.max(0,f?.clearance??0)*24)}/>
    </>}
    <Shade size={.8} at={[body.x,.004,body.z]} opacity={.7/(1+body.y)}/>
  </>;
}

export default function FlightStage(props:Props) {
  return <Canvas frameloop="demand" camera={{fov:35, near:.005, far:70}} dpr={[1,1.5]}>
    <World {...props}/>
  </Canvas>;
}
