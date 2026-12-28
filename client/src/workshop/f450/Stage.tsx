import { memo, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CanvasTexture, MathUtils, Vector3 } from 'three';
import { WorkTable, Workpiece } from '../../components/flight-scene/HoverArmAirframe';
import { createF450 } from './rig';
import { model, mount, type Preset } from './assembly';
import { type sampleFlight } from './flight';

export const views = ['自动跟拍','机体','夹爪','全景','自由'] as const;
export type View = typeof views[number];
type State = ReturnType<typeof sampleFlight>;
type Props = {members?:import('../workspace').FreeAssembly;state?: State; time:number; preset:Preset; joints:number[]; view:View};
type XYZ = [number, number, number];
const {height:H,north:N,east:E} = model.table;

function Beam({at,size,color}:{at:XYZ;size:XYZ;color:string}) {
  return <mesh position={at}><boxGeometry args={size}/><meshStandardMaterial color={color}/></mesh>;
}

export function Shade({size,at,opacity}:{size:number;at:XYZ;opacity:number}) {
  const map = useMemo(() => {
    const c=document.createElement('canvas');
    c.width=c.height=128;
    const ctx=c.getContext('2d')!, gradient=ctx.createRadialGradient(64,64,0,64,64,64);
    gradient.addColorStop(0,'#122033'); gradient.addColorStop(1,'#12203300');
    ctx.fillStyle=gradient; ctx.fillRect(0,0,128,128);
    return new CanvasTexture(c);
  },[]);
  useEffect(()=>()=>map.dispose(),[map]);
  return <mesh position={at} rotation={[-Math.PI/2,0,0]}>
    <planeGeometry args={[size,size]}/><meshBasicMaterial map={map} opacity={opacity} transparent depthWrite={false}/>
  </mesh>;
}

export const Hangar = memo(function Hangar() {
  return <>
    <fog attach="fog" args={['#e0edf5',2,17]}/>
    <Beam at={[0,-.051,0]} size={[32,.1,32]} color="#94a9b9"/>
    <gridHelper args={[28,56,'#758ea0','#8399aa']}/>
    <mesh position={[0,.002,0]} rotation={[-Math.PI/2,0,0]}>
      <ringGeometry args={[.42,.435,96]}/><meshBasicMaterial color="#fff9ec"/>
    </mesh>
    {[-1,1].map(s => <group key={s}>
      <Beam at={[s*.094,.002,0]} size={[.037,.003,.26]} color="#ffffff"/>
      <Beam at={[s*1.18,.001,0]} size={[.044,.002,10]} color="#ffae25"/>
    </group>)}
    <Beam at={[0,.002,0]} size={[.2,.003,.034]} color="#ffffff"/>
    {[0,1,2,3].map(s=><group rotation={[0,Math.PI*s/2,0]} key={s}>
      <Beam at={[0,3.4,-7]} size={[14,7,.08]} color="#c7d5df"/>
      <Beam at={[0,.54,-6.9]} size={[14,1.08,.13]} color="#5e788e"/>
      <Beam at={[0,1.12,-6.9]} size={[14,.05,.13]} color="#ffc04e"/>
      <mesh position={[0,4,-6.88]}><planeGeometry args={[14,2.3]}/><meshBasicMaterial color="#f8fdff"/></mesh>
      {[3.3,4.1,4.9].map(h=><Beam key={h} at={[0,h,-6.8]} size={[14,.035,.06]} color="#a9bdcd"/>)}
      {Array.from({length:10},(_,i)=><Beam key={i} at={[i*1.4-7,3.5,-6.8]} size={[.08,7,.08]} color="#93a7b8"/>)}
    </group>)}
    <group position={[E,0,-N]}>
      <WorkTable height={H}/>
      {[-1,1].map(s=><group key={s}>
        <Beam at={[s*.356,H+.0003,0]} size={[.008,.0005,1.11]} color="#f2f8ff"/>
        <Beam at={[0,H+.0003,s*.55]} size={[.719,.0005,.008]} color="#f2f8ff"/>
        <Beam at={[s*.35,H-.07,0]} size={[.048,.07,1.15]} color="#334960"/>
        <Beam at={[0,H-.07,s*.55]} size={[.75,.07,.048]} color="#334960"/>
        <Beam at={[s*.4,H-.017,0]} size={[.001,.019,1.2]} color="#f5ad1d"/>
        <Beam at={[0,H-.017,s*.6]} size={[.8,.019,.001]} color="#f5ad1d"/>
      </group>)}
      <mesh position={[0,H+.0004,0]} rotation={[-Math.PI/2,0,0]}>
        <ringGeometry args={[.148,.152,96]}/><meshBasicMaterial color="#f1fcff"/>
      </mesh>
    </group>
  </>;
});

function World({members,state,time:t,preset,joints,view}:Props) {
  const rig=useMemo(()=>createF450('preview'),[]);
  useEffect(()=>rig.dispose,[rig]);
  const {camera,gl,size,invalidate}=useThree();
  const control=useRef<OrbitControls>();
  useLayoutEffect(()=>{
    const c=control.current=new OrbitControls(camera,gl.domElement);
    c.minDistance=.13; c.maxDistance=10;
    c.addEventListener('change', () => invalidate());
    return ()=>{ c.dispose(); control.current=undefined; };
  },[camera,gl,invalidate]);
  useLayoutEffect(()=>{
    if(!members) return;
    // createF450 already scales its millimetre children to metres at the root.
    const unbind=members.bind(rig.root,camera,invalidate);
    const unpick=members.bindCanvas(gl.domElement);
    const c=control.current;
    const update=()=>members.overlay();
    c?.addEventListener('change',update);
    return ()=>{c?.removeEventListener('change',update);unpick();unbind?.();};
  },[members,camera,gl,rig,invalidate]);
  const body=state?.body ?? new Vector3(0,.62,0);
  const box=state?.box;
  useLayoutEffect(()=>{
    rig.root.position.copy(body);
    if (state) rig.root.rotation.copy(state.angles);
    else rig.root.rotation.set(0,0,0);
    rig.pose(true,mount(preset),state?.joints ?? joints);
    rig.spin(state?.rpm ?? [],0,state?.phase ?? [0,.8,1.6,2.4]);
    const c=control.current;
    if(c) c.enabled=view==='自由';
    if(view!=='自由') {
      const focus=body.clone().add(new Vector3(0,state ? -.16 : -.22,0));
      const offset=new Vector3(1.17,.52,.42);
      if (state && box) {
        const step=(a:number,b:number)=>MathUtils.smoothstep(t,a,b);
        const wide=view==='全景' ? 1 : view==='自动跟拍' ?
          step(9,13)-step(21,26)+step(46,51)-step(60,63) : 0;
        const detail=view==='夹爪' ? 1 : view==='自动跟拍' ?
          step(28,31.6)-step(34,36.5)+step(37.7,39.2)-step(40.2,43.5) : 0;
        const palm=rig.root.getObjectByName('scene-hoverarm-palm-preview')!;
        const tip=palm.getWorldPosition(new Vector3());
        tip.y-=.04;
        const release=step(36,39);
        if (model.cases[preset].grams) tip.lerp(box,.48*step(26,28)*(1-step(43,45)));
        focus.lerp(tip,detail).lerp(new Vector3(0,1.92,-.61),wide);
        const close=new Vector3(.56,.17,.10).lerp(new Vector3(.29,.14,.73),release);
        close.multiplyScalar(1+.44*step(39.5,40.1));
        offset.lerp(close,detail).lerp(new Vector3(6.1,1.05,1.33),wide);
      }
      offset.multiplyScalar(Math.max(1,1.16*size.height/size.width));
      camera.position.copy(focus).add(offset);
      camera.lookAt(focus);
      if(c) c.target.copy(focus);
    }
    if(members) {
      camera.updateMatrixWorld();
      rig.root.updateMatrixWorld();
      members.overlay();
    }
    invalidate();
  },[members,state,body,box,t,preset,joints,view,rig,camera,size,invalidate]);
  return <>
    <color attach="background" args={['#dce7f1']}/>
    <hemisphereLight args={['#ffffff','#bad3e8',1.85]}/>
    <directionalLight position={[4,7,-3]} intensity={2}/>
    <directionalLight position={[-3,4,5]} intensity={1.25}/>
    <primitive object={rig.root}/>
    {state && box ? <>
      <Hangar/>
      {model.cases[preset].grams>0 && <>
        <group position={box} rotation={state.rotation}><Workpiece size={model.size as XYZ}/></group>
        <Shade size={.22+state.gap*.65} at={[box.x,H+.001,box.z]} opacity={.8/(1+Math.max(0,state.gap)*24)}/>
      </>}
      <Shade size={.8} at={[body.x,.004,body.z]} opacity={.7/(1+body.y)}/>
    </> : <>
      <gridHelper args={[6,60,'#8ba9be','#aec4d5']}/>
      <Shade size={.88} at={[0,.001,0]} opacity={.35}/>
    </>}
  </>;
}

export function Stage(props:Props) {
  return <Canvas frameloop="demand" dpr={[1,1.5]} gl={{antialias:true}} camera={{fov:38,near:.006,far:40}}>
    <World {...props}/>
  </Canvas>;
}
