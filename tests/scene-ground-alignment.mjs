// Exercise the real canvas with a matching sensor scene and recorded landing heights.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { uiBrowser } from './support/ui-browser.mjs';

const source = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {_roots} from '@react-three/fiber';
import {Box3, Vector3, Quaternion} from 'three';
import FlightSceneCanvas from './src/components/flight-scene/FlightSceneCanvas';
import {FlightSceneFeed} from './src/sim/flightSceneState';

const datum=582.569992853234;
const feed=new FlightSceneFeed();
const origin={latitude:34.0718902,longitude:108.99726267,altitude:datum};
const editor={document:{objects:[],georeference:origin,showBase:true},models:new Map()};
const camera={position:new Vector3(0,-.043,-.235),orientation:new Quaternion(),horizontalFov:78};
const root=createRoot(document.getElementById('root'));
window.draw=(mode='follow', axes=true,selected='01')=>root.render(<div style={{height:'100vh'}}>
  <FlightSceneCanvas feed={feed} selected={selected} mode={mode} onSelect={()=>{}} onFps={()=>{}}
    groundAltitude={datum} editor={editor} layers={{axes}} cameraVersion={0} alignGroundStarts
    sensorAlignedInstance={selected} sensorMounts={{camera}} />
</div>);
window.frame=(state,altitude_m,timestamp,generation=4,id='01',roll=0,terrain=datum,model='MorphQuad',force,platform)=>{
 const ground='position/terrain-elevation-asl-ft';
 const properties=terrain===null?{}:{[ground]:terrain/.3048};
 if(force!=null) properties['/forces/fbz-gear-lbs']=force;
 if(platform!=null) properties['moving-platform/enabled']=platform;
 feed.ingest({instance_id:id,tree_generation:generation,model,state,timestamp,
   latitude_deg:34.07152121,longitude_deg:108.99697792,altitude_m,roll_deg:roll,pitch_deg:0,yaw_deg:274.181,
   groundspeed_mps:0,vertical_speed_mps:0,properties,scene_property_age_ms:Object.fromEntries(Object.keys(properties).map(key=>[key,0]))},performance.now());
 feed.origin=origin;
};
window.support=(model,generation,timestamp,force)=>feed.ingestMonitor({instance_id:'01',model,tree_generation:generation,
 timestamp,state:'paused',monitor:{version:1,revision:1,sequence:1,samples:{'forces/fbz-gear-lbs':[force,timestamp,false]}}});
window.frame('stopped',582.627,410.99625);
window.draw();
window.view=()=>_roots.get(document.querySelector('canvas'))?.store.getState();
window.measure=(id='01')=>{
 const s=view().scene, body=s.getObjectByName('scene-aircraft-'+id);
 const mesh=s.getObjectByName('scene-airframe-'+id), sensor=s.getObjectByName('scene-camera-optical-center');
 const bounds=new Box3();mesh.traverseVisible(o=>{if(o.isMesh) bounds.expandByObject(o,true);});
 return {body:body.position.y, lift:mesh.position.y,
   feet:bounds.min.y,
   camera:sensor?.getWorldPosition(new Vector3()).y};
};
document.body.style.margin='0';
`;
const ui=await uiBrowser(source,{port:5199,width:1050,height:650,graphics:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const {ev,until,send}=ui;
try {
  await until("window.view && view()?.scene.getObjectByName('scene-camera-optical-center') && view().controls");
  await until('measure().body > .05');
  const parked=await ev('measure()');
  console.log('Stopped pose',parked);
  if(process.argv[2]){
    await ev(`draw('follow',false);const v=view(),p=v.scene.getObjectByName('scene-aircraft-01').position;
      v.controls.target.copy(p);v.controls.target.y=.15;v.camera.position.copy(p);v.camera.position.x+=.54;
      v.camera.position.z+=.61;v.camera.position.y=.21;v.controls.update()`);
    await until("!view().scene.getObjectByName('scene-camera-optical-center')");
    await new Promise(r=>setTimeout(r,450));
    await writeFile(process.argv[2],Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
  }
  assert.ok(Math.abs(parked.feet)<1e-6,'feet on the scene plane after joining a stopped run');
  assert.ok(Math.abs(parked.body-.057007147)<1e-6);
  assert.ok(Math.abs(parked.camera-(parked.body-.043))<1e-6,'sensor follows measured body');
  await ev("draw('cockpit')");
  await until('Math.abs(view().camera.position.y-.014007147)<1e-6 && measure().lift===0');
  await ev("draw();frame('paused',582.627,42,5)");
  await until('Math.abs(measure().feet)<1e-6');
  await ev("frame('paused',592.627,43,5)");
  await until('measure().body>10 && measure().lift===0');
  await ev("frame('paused',582.633,44,5)");
  await until('Math.abs(measure().body-.063007147)<1e-6 && Math.abs(measure().feet)<1e-6');
  await ev("frame('paused',582.633,45,5,'01',0,null)");
  await until("view().scene.getObjectByName('scene-aircraft-01').userData.displayTime===45");
  assert.ok(Math.abs((await ev('measure()')).feet)<1e-6,'a missing terrain slice retains the contact height');
  await ev("frame('paused',582.633,46,5,'01',90)");
  await until("view().scene.getObjectByName('scene-aircraft-01').userData.displayTime===46 && measure().lift===0");
  await ev("frame('paused',582.070,47,5)");
  await until('measure().body<-.49 && measure().lift===0');
  await ev("frame('paused',582.627,45,6,'01',90);draw()");
  await until('Math.abs(measure().body-.057007147)<1e-6 && measure().lift===0');
  await ev("frame('running',582.627,20,7);draw()");
  await until("view().scene.getObjectByName('scene-aircraft-01')?.userData.displayTime===20");
  for(const time of [20.15,20.30,20.45,20.6]){
    await ev("frame('running',582.627,"+time+",7)");
    await new Promise(r=>setTimeout(r,150));
  }
  await until('Math.abs(measure().feet)<1e-6');
  await ev("frame('paused',583.624,21,1,'02',0,583.57);draw('follow',true,'02')");
  await until("view().scene.getObjectByName('scene-airframe-02') && Math.abs(measure('02').feet-1.000007147)<1e-6");
  assert.ok(Math.abs((await ev('measure()')).feet)<1e-6,'instance 02 must not move 01');
  await ev("draw('follow',true,'01');frame('paused',582.625,60,7)");
  await until("Math.abs(measure().feet)<1e-6 && Math.abs(measure().body-.055007147)<1e-6");
  assert.ok(Math.abs((await ev("measure('02')")).feet-1.000007147)<1e-6,'independent terrain per instance');
  let generation=10;
  for(const [model,height] of [['F450',.08],['XCD20_FlightIdentified',.32],['voliro_t',.19],
    ['RadialVectorQuad',.14],['NewFixedWing',.65],['CustomQuad',.21]]) {
    const g=++generation;
    const pose=(time,force,platform=0)=>"frame('paused',"+(582.569992853234+height)+","+time+","+g+",'01',0,582.569992853234,'"+model+"',"+force+","+platform+");draw()";
    const displayed=time=>"view().scene.getObjectByName('scene-aircraft-01')?.userData.displayTime==="+time;
    await ev(pose(100+g,0));
    await until(displayed(100+g));
    assert.equal(await ev("measure().lift"),0,model+' hovering with zero support stays uncorrected');
    await ev(pose(200+g,-14.97));
    await until(displayed(200+g));
    const aligned=await ev('measure()');
    console.log(model,aligned);
    assert.ok(Math.abs(aligned.body-height)<1e-6,model+' measured body unmoved');
    assert.ok(Math.abs(aligned.feet)<1e-5,model+' visual bottom on surface');
    await ev(pose(300+g,-14.97,1));
    await until(displayed(300+g));
    assert.equal(await ev("measure().lift"),0,model+' platform uses actual deck coordinates');
  }
  await ev("frame('paused',582.70,400,30,'01',0,582.569992853234,'F450');support('F450',30,400,0);draw()");
  await until("view().scene.getObjectByName('scene-aircraft-01')?.userData.displayTime===400");
  assert.equal(await ev('measure().lift'),0,'dedicated monitor zero inhibits alignment');
  assert.deepEqual(ui.errors,[]);
  console.log('PASS multi-model ground alignment, late entry, stopped pose, sensor origin, cockpit, climb, crash, roll, missing terrain, repeated landings and instance isolation');
} finally {await ui.close();}
