import { readBinding, configPath } from '../urdf/binding';
import { parseUrdf, validate, type Field } from '../urdf/model';
import type { Model } from './state';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function documentRoot(xml: string) {
  if (/<!DOCTYPE\b/i.test(xml)) throw Error('不支持 DTD');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw Error('XML 语法错误');
  return doc.documentElement;
}

// An attached native model is independent of the JSBSim/URDF graph. Preserve
// exact source, including defaults, comments, custom fields and new MJCF tags.
export function checkNative(xml: string) {
  const root = documentRoot(xml);
  if (root.tagName !== 'mujoco') throw Error('MJCF 根元素应为 mujoco');
  if (root.querySelector('include, [file], [fileup], [filedown], [fileleft], [fileright], [filefront], [fileback]'))
    throw Error('请使用已展开 include 且不依赖外部资源的单文件 MJCF');
  if (root.querySelector('custom > text[name="jve.project"], custom > text[name="jve.archive"]'))
    throw Error('此文件包含工程扩展，请使用打开工程');
  return root.children.length || /<\/mujoco\s*>/.test(xml) ? xml : new XMLSerializer().serializeToString(root).replace(/\/>$/, '></mujoco>');
}

function sectionSource(model: Model, aircraft: Element, tag: string) {
  const field = aircraft.querySelector(':scope > ' + tag);
  const file = field?.getAttribute('file');
  const name = file && (/\.xml$/i.test(file) ? file : file + '.xml');
  const raw = name && model.runtime['aircraft/' + model.name + '/' + name];
  return typeof raw === 'string' && raw ? documentRoot(raw) : field;
}

function airframe(mass: Element | null) {
  // A JSBSim empty airframe is only a mechanical preview. Do not assign
  // arbitrary mass, inertia or collision dimensions to unsupported models.
  function si(key: string, units: Record<string, number>) {
    const el = mass?.querySelector(':scope > ' + key);
    const unit = el?.getAttribute('unit')?.toUpperCase() || '';
    return Number(el?.textContent) * units[unit];
  }
  const kg = si('emptywt', { KG: 1, LBS: 0.45359237, '': 0.45359237 });
  const inertia = ['ixx', 'iyy', 'izz'].map((k) =>
    si(k, { 'KG*M2': 1, 'SLUG*FT2': 1.3558179483314, '': 1.3558179483314 }),
  );
  if (![kg, ...inertia].every((n) => Number.isFinite(n) && n > 0) ||
      2 * Math.max(...inertia) > inertia.reduce((a, b) => a + b)) return '';
  return '<inertial pos="0 0 0" mass="' + kg + '" diaginertia="' + inertia.join(' ') + '"/>';
}

function location(el: Element | null) {
  if (!el) return;
  const scale: Record<string, number> = { M: 1, CM: .01, MM: .001, FT: .3048, IN: .0254 };
  const factor = scale[el.getAttribute('unit')?.toUpperCase() || 'IN'];
  const coords = ['x', 'y', 'z'].map(k => Number(el.querySelector(k)?.textContent) * factor);
  return coords.every(Number.isFinite) ? coords : undefined;
}

// The sites show measured locations only. They add no thrust or contact forces.
function referenceSites(model: Model, aircraft: Element, mass: Element | null) {
  const sites = ['<site name="jve_cg" size="0.015"/>'];
  const cg = location(mass?.querySelector('location[name="CG"]') ?? null);
  if (!cg) return sites;
  const add = (section: string, selector: string, prefix: string) => {
    sectionSource(model, aircraft, section)?.querySelectorAll(selector).forEach((node, index) => {
      const p = location(node);
      if (!p) return;
      // JSBSim structural axes (aft, right, up) to model axes (forward, left, up).
      const offset = [cg[0] - p[0], cg[1] - p[1], p[2] - cg[2]];
      const tag = prefix + '_' + index;
      sites.push(`<site name="${tag}" pos="${offset.join(' ')}" size="0.01"/>`);
      if (Math.hypot(...offset) > 1e-6) {
        sites.push(`<site name="${tag}_line" type="capsule" fromto="0 0 0 ${offset.join(' ')}" size="0.003"/>`);
      }
    });
  };
  add('propulsion', 'engine > thruster > location', 'jve_thruster');
  add('ground_reactions', 'contact > location', 'jve_contact');
  return sites;
}

const pose = ([xyz, rpy]: Field[]) => 'pos="' + xyz.initial + '" euler="' + rpy.initial + '"';

// Emit only standard MJCF mechanics. The embedded snapshot remains the source
// for the controller, JSBSim loads, velocity limits and the original servos.
function mechanism(source: string, rootPose: string, free: boolean, combined: boolean) {
  const robot = parseUrdf(source);
  const issue = validate(robot, {});
  if (issue) throw Error(issue);
  const urdf = documentRoot(source);
  const filter = urdf.getAttribute('self_collision') === 'false' ? ' contype="2" conaffinity="1"' : '';
  const actuators: string[] = [];
  const connections: string[] = [];
  const sensors: string[] = [];
  function body(name: string, indent: string): string {
    const j = robot.incoming.get(name);
    const link = robot.links.get(name)!;
    const lines: string[] = [];
    if (!j && free) lines.push('<freejoint/>');
    if (j && j.type !== 'fixed') {
      const joint = esc(j.name);
      const type = j.type === 'prismatic' ? 'slide' : 'hinge';
      const range = j.lower && j.upper ? ' range="' + j.lower.initial + ' ' + j.upper.initial + '"' : '';
      lines.push(`<joint name="${joint}" type="${type}" axis="${j.axis?.initial ?? '1 0 0'}"${range}/>`);
      sensors.push(`<jointpos name="pos_${joint}" joint="${joint}"/>`, `<jointvel name="vel_${joint}" joint="${joint}"/>`);
      if (j.drive?.initial !== 'passive') {
        const limit = j.fields.find((f) => f.unit === 'N' || f.unit === 'N·m');
        const force = limit ? ` forcerange="${-Number(limit.initial)} ${Number(limit.initial)}"` : '';
        const driver = j.drive?.initial === 'torque' ? 'motor' : j.type === 'continuous' ? 'velocity' : 'position';
        actuators.push(`<${driver} name="${joint}" joint="${joint}"${force}/>`);
      }
    }
    if (link.inertia.length) {
      const [mass, xx, yy, zz, com] = link.inertia.map(f => f.initial);
      lines.push(`<inertial pos="${com}" mass="${mass}" diaginertia="${xx} ${yy} ${zz}"/>`);
    }
    for (const shape of link.shapes) {
      const dims = shape.dimensions.map(f => f.initial);
      if (!['box', 'cylinder', 'sphere'].includes(shape.type)) continue;
      const size = shape.type === 'box' ? dims[0].trim().split(/\s+/).map(n => +n / 2).join(' ')
        : shape.type === 'cylinder' ? dims[0] + ' ' + +dims[1] / 2 : dims[0];
      lines.push(`<geom type="${shape.type}" size="${size}" ${pose(shape.origin)}${filter}/>`);
    }
    robot.loops.forEach((loop, i) => {
      const side = loop.a === name ? 0 : loop.b === name ? 1 : -1;
      if (side < 0) return;
      lines.push(`<site name="anchor_${i}_${side}" pos="${loop.anchors[side].initial}" size="0.002"/>`);
      if (!side) connections.push(`<connect site1="anchor_${i}_0" site2="anchor_${i}_1"/>`);
    });
    const next = indent + '  ';
    const children = robot.joints.filter(c => c.parent === name).map(c => body(c.child, next));
    return [`${indent}<body name="${esc(name)}" ${j ? pose(j.origin) : rootPose}>`,
      ...lines.map(l => next + l), ...children, indent + '</body>'].join('\n');
  }
  const tree = body(robot.root, combined ? '      ' : '    ');
  return { tree, actuators, connections, sensors };
}

export function nativeModel(model: Model): string {
  if (model.mjcf !== undefined) return checkNative(model.mjcf);
  const aircraft = documentRoot(model.canvas.files.main.xml);
  const raw = model.runtime[configPath(model.name)];
  const config = typeof raw === 'string' ? JSON.parse(raw) : {};
  const b = readBinding(model.canvas.project.aircraft.urdf, typeof raw === 'string' ? raw : undefined);
  const combined = b?.backend === 'combined';
  const step = Number(config.runtime?.dt) / Number(b?.substeps ?? config.dynamics?.substeps ?? (b ? 2 : 1));
  const h = Number(config.initial?.altitudeM) - Number(config.initial?.terrainAltitudeM);
  const start = 'pos="0 0 ' + (Number.isFinite(h) ? h : 0) + '"';
  const out = [
    `<mujoco model="${esc(model.name)}">`,
    '  <!-- Native mechanism. JSBSim loads and controller logic are supplied by the JVE runtime. -->',
    '  <compiler angle="radian" eulerseq="XYZ" autolimits="true"/>',
    '  <option gravity="0 0 -9.80665"' + (Number.isFinite(step) && step > 0 ? ` timestep="${step}"` : '') + '/>',
    '  <worldbody>',
  ];
  if (!b || combined) {
    const source = sectionSource(model, aircraft, 'mass_balance');
    const mass = airframe(source);
    out.push(`    <body name="jve_airframe" ${start}>`);
    if (mass) out.push('      <freejoint/>', '      ' + mass);
    else out.push('      <!-- No compatible empty mass tensor. Fixed reference frame only. -->');
    out.push(...referenceSites(model, aircraft, source).map(site => '      ' + site));
  }
  let robot;
  if (b) {
    const source = model.runtime['aircraft/' + model.name + '/' + b.file];
    if (typeof source !== 'string') throw Error('找不到机械模型 ' + b.file);
    const [x, y, z] = (b.xyz ?? '0 0 0').trim().split(/\s+/).map(Number);
    const mount = combined ? `pos="${x} ${-y} ${-z}"` : start;
    robot = mechanism(source, mount, !combined && b.fixed_base !== 'true', combined);
    out.push(robot.tree);
  }
  if (!b || combined) out.push('    </body>');
  if (b) out.push('    <geom type="plane" size="0 0 0.1"/>');
  out.push('  </worldbody>');
  function section(tag: string, lines?: string[]) {
    if (lines?.length) out.push('  <' + tag + '>', ...lines.map(l => '    ' + l), '  </' + tag + '>');
  }
  section('equality', robot?.connections);
  section('actuator', robot?.actuators);
  section('sensor', robot?.sensors);
  out.push('</mujoco>', '');
  return out.join('\n');
}
