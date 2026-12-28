import { useEffect, useRef, useState } from 'react';
import * as T from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { uiText as tr } from '../i18n';
import { createUrdfRig, type Frame } from './rig';
import type { Additions } from './session';
import type { Robot } from './model';

function viewport(host: HTMLDivElement, robot: Robot, select: (id: string) => void, additions?:Additions) {
  const renderer = new T.WebGLRenderer({antialias:true,alpha:true});
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));
  const canvas = renderer.domElement;
  host.appendChild(canvas);
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(35,1,.001,1000);
  const controls = new OrbitControls(camera,canvas);
  controls.minDistance = .04;

  const rig = createUrdfRig(robot,additions);
  const {assembly,arm,w6,groups,cad,kind,solids}=rig;
  scene.add(assembly);
  const grid = new T.GridHelper(3,60,0x95aabc,0xb2c5d7);
  grid.position.y = kind === 'generic' ? 0 : -.36;
  grid.material.transparent = true;
  grid.material.opacity = .55;
  scene.add(grid);
  const key = new T.DirectionalLight(0xfff8e9,2.4);
  key.position.set(-3,5,-4);
  const fill = new T.DirectionalLight(0xc5dbff,2.3);
  fill.position.set(2,3,4);
  scene.add(key,fill,new T.HemisphereLight(0xffffff,0xc6d7e9,2.1));

  function draw() { renderer.render(scene,camera); }
  function reset() {
    const center = new T.Vector3(0,arm ? -.13 : -.157,0);
    let distance = arm ? 1.44 : 1.04;
    if (kind === 'generic') {
      const box = new T.Box3().setFromObject(solids);
      box.getCenter(center);
      distance = Math.max(.15,box.getSize(new T.Vector3()).length()*1.65);
    }
    controls.target.copy(center);
    camera.position.copy(center).addScaledVector(new T.Vector3(-.83,.39,-.70).normalize(),
      distance / Math.min(1,camera.aspect));
    controls.update();
    draw();
  }
  function update(frame: Frame) {
    rig.update(frame);
    const {leg}=frame;
    grid.position.y = frame.sample ? frame.sample.down+assembly.position.y : (kind==='generic'?0:-(leg+120)/1000);
    draw();
  }
  let down: [number,number] | undefined;
  const ray = new T.Raycaster();
  canvas.onpointerdown = e => {down = [e.clientX,e.clientY];};
  canvas.onpointerup = e => {
    if (!down || Math.hypot(e.clientX-down[0],e.clientY-down[1]) > 4) return;
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(new T.Vector2(2*(e.clientX-r.left)/r.width-1,1-2*(e.clientY-r.top)/r.height),camera);
    const objects = solids.children.filter(o=>o.visible);
    if(w6?.root.visible || arm?.root.visible) {
      for(const [mesh,item] of cad) if(groups.get(item.name)?.visible) objects.push(mesh);
    }
    const hit = ray.intersectObjects(objects,true)[0];
    let node: T.Object3D | null = hit?.object;
    while (node && !node.userData.urdf) node = node.parent;
    if (node) select(node.userData.urdf);
  };
  let first = true;
  const observer = new ResizeObserver(() => {
    if (!host.clientWidth || !host.clientHeight) return;
    camera.aspect = host.clientWidth / host.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(host.clientWidth,host.clientHeight,false);
    if (first) reset();
    first = false;
    draw();
  });
  observer.observe(host);
  controls.addEventListener('change',draw);
  function dispose() {
    observer.disconnect();
    controls.dispose();
    rig.dispose();
    grid.dispose();
    renderer.dispose();
    canvas.remove();
  }
  return {update,reset,dispose};
}

export default function Viewport({robot,frame,select,resetId,additions}:{
  robot:Robot; frame:Frame; additions?:Additions; select:(id:string)=>void; resetId:number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<ReturnType<typeof viewport>>();
  const [error,setError] = useState('');
  useEffect(() => {
    setError('');
    try {
      view.current = viewport(host.current!,robot,select,additions);
    } catch (e) {
      setError(tr('无法初始化三维视图','Cannot initialize 3D view')+' · '+String(e));
    }
    return () => {view.current?.dispose(); view.current = undefined;};
  }, [robot,select,additions]);
  useEffect(() => {view.current?.update(frame);}, [frame,robot]);
  useEffect(() => {view.current?.reset();}, [resetId,robot]);
  return <div className="ue-viewport" ref={host}>{error && <div role="alert">{error}</div>}</div>;
}
