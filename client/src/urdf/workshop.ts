import { additions, combineMass } from '../workshop/additions';
import { partsKey, trialKey, presets, mount, model, type Trial } from '../workshop/f450/assembly';
import { w6Key, checkW6, defaultW6 } from '../workshop/w6/model';
import type { Offset } from '../workshop/assembly';
import { examples } from './examples';
import type { Source } from './session';

export function workshopSource(kind:'w6'|'arm'):Source {
  const source:Source = {...examples[kind]};
  const arm = kind==='arm';
  let origin = [0,0,0];
  const items = arm ? JSON.parse(localStorage.getItem(partsKey)??'[]') : (() => {
    const project = JSON.parse(localStorage.getItem(w6Key)??'null') ?? defaultW6();
    checkW6(project);
    return project.additions??[];
  })();
  if (arm) {
    const trial:Trial = JSON.parse(localStorage.getItem(trialKey)??'null') ?? {preset:'center100',ramp:.8};
    if (!presets.includes(trial.preset)||!model.ramps.includes(trial.ramp)) throw Error('F450_PX4 · Invalid trial');
    origin = mount(trial.preset);
    source.trial = trial;
  }
  const rows = additions(items);
  if (!rows.length) return source;
  // Mount CAD is in right/forward/up mm. Move its inertia to the root FLU frame.
  const [x,y,z] = origin;
  const relative = rows.map(row=>{
    const [a,b,c] = row.massCenter;
    return {...row,massCenter:[a-y*1000,b-x*1000,c+z*1000] as Offset};
  });
  const doc = new DOMParser().parseFromString(source.xml,'application/xml');
  const body = doc.querySelector('link[name="'+(arm?'mount':'Body')+'"] > inertial')!;
  const mass = body.querySelector('mass')!;
  const tensor = body.querySelector('inertia')!;
  const axes = ['ixx','iyy','izz'];
  const result = combineMass(Number(mass.getAttribute('value')),axes.map(k=>Number(tensor.getAttribute(k))),relative);
  mass.setAttribute('value',String(result.mass));
  axes.forEach((axis,i)=>tensor.setAttribute(axis,String(result.diagonal[i])));
  const center = doc.createElement('origin');
  center.setAttribute('xyz',result.cg.join(' '));
  body.prepend(center);
  source.xml = new XMLSerializer().serializeToString(doc);
  source.additions = {items, origin};
  return source;
}
