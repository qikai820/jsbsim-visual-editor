import { gunzipSync, strFromU8 } from 'fflate';
import { Euler, Vector3 } from 'three';
import { model, presets, type Preset } from './assembly';
import center100 from './recordings/center100.json.gz?inline&url';
import center250 from './recordings/center250.json.gz?inline&url';
import center500 from './recordings/center500.json.gz?inline&url';
import front500 from './recordings/front500.json.gz?inline&url';

const sources = {center100, center250, center500, front500};
export type Flight = keyof typeof sources;
export const ramps: Record<Flight,number> = {center100:.6,center250:.8,center500:.6,front500:.6};
export const flights = Object.keys(sources) as Flight[];
export const isFlight = (p: Preset): p is Flight => flights.includes(p as Flight);
export type FlightLog = {
  model: typeof model; case: Preset; frames: number[][]; phases: number[][]; fields: string[];
  steps: number; ground: number; version: number;
  px4: {arm:number; up:number; auto:number; down:number; stop:number};
  grasp: {grams:number; mount_x:number; lift_seconds:number; north_m:number; table_m:number; size_m:number[];
    reach:number; close:number; lift:number; release:number; depart:number};
};

export async function loadFlight(key: Flight) {
  const url = sources[key];
  const bytes = url.startsWith('data:') ?
    Uint8Array.from(atob(url.split(',')[1]), c => c.charCodeAt(0)) :
    new Uint8Array(await (await fetch(url)).arrayBuffer());
  return decodeFlight(strFromU8(gunzipSync(bytes)),key);
}

const xyz=['north-m','east-m','down-m'];
const fields=['simulation/sim-time-sec', ...xyz.map(v=>'robot/base/'+v),
  ...['phi','theta','psi'].map(v=>'attitude/'+v+'-rad'),
  ...[0,1,2].map(i=>'robot/joint['+i+']/position'),
  ...[...xyz,'roll-rad','pitch-rad','yaw-rad','clearance-m','support-mean-n','grip-n','load-down-n',
    'touching-links'].map(v=>'robot/payload/'+v),
  'robot/arm/reaction-fz-n','robot/system/cg-x-m',
  ...['','[1]','[2]','[3]'].map(v=>'propulsion/engine'+v+'/propeller-rpm')];

export function decodeFlight(text:string, expected?:Preset) {
  const data = JSON.parse(text) as FlightLog;
  const {frames,grasp,px4} = data;
  const key=data.case;
  if (data.version !== 1 || !presets.includes(key) || (expected && (key!==expected || !isFlight(expected) || grasp.lift_seconds!==ramps[expected])) ||
      JSON.stringify(model)!==JSON.stringify(data.model) || JSON.stringify(data.fields)!==JSON.stringify(fields) ||
      !Number.isFinite(data.ground) || !model.ramps.includes(grasp.lift_seconds) ||
      ![px4.arm,px4.up,grasp.reach,grasp.close,grasp.lift,grasp.release,grasp.depart,px4.auto,px4.down,px4.stop]
        .every((v,i,a)=>Number.isFinite(v) && v>(i ? a[i-1] : 0)) ||
      grasp.mount_x !== model.cases[key].mountX ||
      grasp.grams !== model.cases[key].grams || grasp.table_m !== model.table.height ||
      grasp.north_m !== model.table.north || !model.size.every((v,i) => v === grasp.size_m[i]) ||
      !Number.isInteger(data.steps) || frames.length !== Math.ceil((data.steps-1)/10)+1 ||
      frames[frames.length-1][0] < px4.stop || frames.some((f,i) => f.length !== fields.length ||
        !f.every(Number.isFinite) || Math.abs(f[0]-Math.min(data.steps,10*i+1)*model.dt)>1e-6))
    throw Error('录制数据和装配不匹配');
  // Integrate measured RPM once. Scrubbing backwards must also rewind blade phase.
  const phase = [0,0,0,0];
  data.phases = frames.map((f, j) => {
    const prev = frames[j-1] ?? f;
    return phase.map((_,i) => phase[i] += (f[0]-prev[0]) * (prev[23+i]+f[23+i]) * Math.PI/60);
  });
  return data;
}

export function sampleFlight(log: FlightLog, t: number) {
  const {frames,phases} = log;
  let i = 0, j = frames.length-1;
  while (i+1 < j) {
    const m = (i+j)>>1;
    if (frames[m][0] <= t) i=m;
    else j=m;
  }
  const a=frames[i], b=frames[j], u=Math.min(1,Math.max(0,(t-a[0])/(b[0]-a[0])));
  const f=a.map((v,k) => {
    // Contact flags and forces are samples, not interpolated constraints.
    if (k>=17 && k<=21) return u>=1 ? b[k] : v;
    const d=b[k]-v;
    return v+u*((k>=4 && k<=6 || k>=13 && k<=15) ? Math.atan2(Math.sin(d),Math.cos(d)) : d);
  });
  return measuredState(f, phases[i].map((v,k) => v+u*(phases[j][k]-v)), log.ground, log.grasp.grams);
}

export function measuredState(f:number[], phase:number[], ground:number, grams:number) {
  const body = new Vector3(f[2],-f[3],-f[1]), box = new Vector3(f[11],-f[12],-f[10]);
  const angles = new Euler(f[5],-f[6],-f[4],'YXZ');
  const held = f[20]>=2 && f[16]>.001 && f[17]<.01 && f[18]>0;
  const kg = model.kg + Object.values(model.links).reduce((s,l) => s+l.kg,0);
  const load = held ? grams / 1000 : 0;
  const local = box.clone().sub(body).applyEuler(new Euler(f[5]*-1,f[6],f[4],'ZXY'));
  return {body, angles, box, rotation: new Euler(f[14],-f[15],-f[13],'YXZ'), joints:f.slice(7,10),
    rpm:f.slice(23), phase, height:ground-f[3],
    held, cgX:(f[22]*kg-local.z*load)/(kg+load), gap:f[16], support:f[17], grip:f[18], load:f[19],
    fingers:f[20], reaction:f[21], roll:f[4]*180/Math.PI, pitch:f[5]*180/Math.PI};
}

export function stages({px4:p, grasp:g}: FlightLog): [number,string][] {
  return [[0,'待机'],[p.arm,'解锁'],[p.up,'起飞'],[19,'进场'],[25,'悬停'],[g.reach,'伸臂'],
    [g.close,'夹持'],[g.lift,'提起'],[g.lift+2.3,g.grams?'带载悬停':'空载悬停'],[g.release,'释放'],[g.release+1,'恢复'],
    [g.depart,'返航'],[p.auto,'降落'],[p.down,'触地'],[p.stop,'上锁']];
}
