import { projects } from '../project';
import { sensorPack } from '../sensors';
import platePack from './plates.parts.json';
import { fastenerPack } from './fastenerPack';
import structurePack from './structure.parts.json';
import rotorPack from './rotors.parts.json';
import robotPack from './robotics.parts.json';
import marketPack from './market.parts.json';
import directDriveTechPack from './direct-drive-tech.parts.json';
import aircraftMotors from './aircraft-motors.parts.json';
import aircraftPropellers from './aircraft-propellers.parts.json';
import apcPropellers from './apc-propellers.parts.json';
import aircraftWires from './aircraft-wires.parts.json';

// Whole models live in the same index as parts. Only these built-in records can open a project.
export const projectPack = {
  format: 'jsbsim.parts/1',
  id: 'workshop.projects',
  version: '1.0.0',
  bench: [],
  parts: projects.map(p => ({
    id: p.model,
    model: p.zh,
    kind: 'aircraft',
    category: '整机平台',
    vendor: 'Workshop',
    version: '1.0.0',
    mass_g: null,
    ports: [],
    visual: { template: 'project' },
    parameters: { project: p.id, english: p.en, spec: p.spec },
    source: '车间内置工程',
    note: '打开此工程将保留当前装配草稿。所有工程共用模型库。',
  })),
};
export const projectOf = part => (projectPack.parts.includes(part) ? part.parameters.project : undefined);
export const builtins = [
  rotorPack,
  projectPack,
  robotPack,
  structurePack,
  platePack,
  sensorPack,
  marketPack,
  directDriveTechPack,
  aircraftMotors,
  aircraftPropellers,
  apcPropellers,
  aircraftWires,
  fastenerPack,
];

// Resolve a placed instance by its original pack, identifier and version.
// Keep geometry out of drafts. Unavailable references still contribute their saved mass.
const definitions = new Map();
export function indexPack(pack) {
  for (const part of pack.parts) definitions.set(part.id, { part, pack });
}
builtins.forEach(indexPack);
export function resolveModel(ref) {
  const found = definitions.get(ref.part);
  if (found && found.pack.id === ref.pack && found.part.version === ref.version) return found.part;
}
