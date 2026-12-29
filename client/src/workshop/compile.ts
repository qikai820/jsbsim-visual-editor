import { combineMass } from './additions';
import { Euler, Quaternion, Vector3 } from 'three';
import { compileW6 } from './w6/model';
import { compileVoliro } from './voliro/model';
import { assemblySolvers, slotModel, type WorkshopSolver } from './slots';
import { sensorDef } from './sensors';
import { designKeys, designId, layout, robotRPY, zero } from './construction';
import {
  balance,
  propTransforms,
  offsetKeys,
  encodeOffset,
  zeroOffsets,
  type Assembly,
  type WorkshopAssembly,
  checkAssembly,
  forearmMm,
  geometryKeys,
  jointKeys,
  limits,
  modelName,
  motorCenters,
  jawCenterMm,
  wristAngle,
  payloadSizeM,
  payloadKg,
  propellers,
  rotorSense,
  targets,
} from './assembly';
import { analyzeBoom, defaultFrame, structureKeys, encodeBoom, material } from './structure';
import { defaultGear, gearKeys, encodeGear, gearLayout, gearNames } from './landingGear';
import { escXml, staticDrive, propTables, staticThrottle } from './powertrain';
import { partBindings } from './modelParts';

const n = (v: number) => Number(v.toFixed(10));
const rad = (deg: number) => n((deg * Math.PI) / 180);
const json = (o: unknown) => JSON.stringify(o, null, 2) + '\n';
const xml = (s: string) => '<?xml version="1.0" encoding="UTF-8"?>\n' + s + '\n';
type Vector = [number, number, number];
const vec = (v: Vector) => v.map(n).join(' ');
function inertia(kg: number, [x, y, z]: Vector) {
  return [y * y + z * z, x * x + z * z, x * x + y * y].map((s) => n((kg * s) / 12));
}
function linkXml(id: string, mass: number, size: Vector, center: Vector) {
  const [x, y, z] = inertia(mass, size);
  const origin = `<origin xyz="${vec(center)}"/>`;
  return `  <link name="${id}">
    <inertial>${origin}<mass value="${n(mass)}"/><inertia ixx="${x}" iyy="${y}" izz="${z}"/></inertial>
    <collision>${origin}<geometry><box size="${vec(size)}"/></geometry></collision>
  </link>`;
}

// The loader converts FLU to FRD. Three's local (right, up, aft) maps to (-z,-x,y) in FLU.
function arm(a: Assembly, offsets: Vector[], base: ReturnType<typeof combineMass>) {
  const l = a.upperMm / 1000,
    f = forearmMm / 1000;
  const links = new Map<string, { mass: number; center: Vector }>();
  function link(id: string, mass: number, size: Vector, center: Vector) {
    links.set(id, { mass, center });
    return linkXml(id, mass, size, center);
  }
  // Evaluate the same URDF chain in FLU at the saved pose. This is only
  // used for bench thrust allocation. MuJoCo owns all the link masses.
  const initial = targets(a);
  const orientation = (rpy: Vector) => new Quaternion().setFromEuler(new Euler(...rpy, 'ZYX'));
  const mount = originForMount(offsets[9]);
  const poses = new Map([
    ['mount', { p: new Vector3(...mount), q: orientation(robotRPY(a.frame?.poses[9].rotation ?? zero())) }],
    ['pedestal', { p: new Vector3(), q: new Quaternion() }],
  ]);
  const origin = (index: number, z: number): Vector => {
    const [x, y, dz] = offsets[index];
    return [y / 1000, -x / 1000, z + dz / 1000];
  };
  const nodes = [
    link('mount', 0.08, [0.08, 0.08, 0.04], [0, 0, -0.02]),
    link('swivel', 0.065, [0.048, 0.048, 0.034], [0, 0, -0.017]),
    link('upper', 0.055 + 0.42 * l, [0.038, 0.041, l], [0, 0, -l / 2]),
    link('forearm', 0.05 + 0.35 * f, [0.032, 0.034, f], [0, 0, -f / 2]),
    link('palm', 0.065, [0.035, 0.069, 0.029], [0, 0, -0.0535]),
  ];
  function joint(
    name: string,
    parent: string,
    child: string,
    pos: Vector,
    axis: string,
    index: number,
    rx = 0,
  ) {
    const type = index < 0 ? 'fixed' : index < 3 ? 'revolute' : 'prismatic';
    const range =
      index < 0
        ? ''
        : index < 3
          ? `<limit lower="${rad(limits[index][0])}" upper="${rad(limits[index][1])}" effort="6" velocity="2.5"/>`
          : '<limit lower="0" upper="0.03" effort="25" velocity="0.08"/>';
    const slot = name === 'base' ? 9 : name === 'wrist' ? 13 : index >= 0 && index < 3 ? 10 + index : -1;
    const rpy = robotRPY(a.frame?.poses[slot]?.rotation ?? zero(), rx);
    const from = poses.get(parent)!;
    const p = new Vector3(...pos).applyQuaternion(from.q).add(from.p);
    const q = from.q.clone().multiply(orientation(rpy));
    if (index >= 0) {
      const direction = new Vector3().fromArray(axis.split(' ').map(Number));
      if (type === 'revolute') q.multiply(new Quaternion().setFromAxisAngle(direction, initial[index]));
      else p.addScaledVector(direction.applyQuaternion(q), initial[index]);
    }
    poses.set(child, { p, q });
    nodes.push(`  <joint name="${name}" type="${type}">
    <parent link="${parent}"/><child link="${child}"/>
    <origin xyz="${vec(pos)}" rpy="${vec(rpy)}"/>${axis ? `<axis xyz="${axis}"/>` : ''}${range}
  </joint>`);
  }
  if (a.standalone) {
    const [x,y,z] = base.diagonal.map(n);
    links.set('pedestal', {mass: 1, center:[0,0,-0.009]});
    nodes.push(`  <link name="pedestal">
    <inertial><origin xyz="${vec(base.cg)}"/><mass value="${n(base.mass)}"/><inertia ixx="${x}" iyy="${y}" izz="${z}"/></inertial>
    <collision><origin xyz="0 0 -0.009"/><geometry><box size="0.16 0.16 0.018"/></geometry></collision>
  </link>`);
    joint('base', 'pedestal', 'mount', origin(9, 0), '', -1, Math.PI);
  }
  joint('yaw', 'mount', 'swivel', origin(10, -0.044), '0 0 1', 0);
  joint('shoulder', 'swivel', 'upper', origin(11, -0.034), '-1 0 0', 1);
  joint('elbow', 'upper', 'forearm', origin(12, -l), '-1 0 0', 2);
  joint('wrist', 'forearm', 'palm', origin(13, -f), '', -1, -wristAngle(a.standalone));
  for (const side of [1, -1]) {
    const name = side === 1 ? 'left' : 'right';
    nodes.push(link(name, 0.016, [0.024, 0.01, 0.026], [0, 0, 0]));
    joint(name + '_jaw', 'palm', name, [0, 0.005 * side, -jawCenterMm / 1000], '0 ' + side + ' 0', 3);
  }
  let mass = 0;
  const moment = new Vector3();
  for (const [id, body] of links) {
    const { p, q } = poses.get(id)!;
    moment.addScaledVector(new Vector3(...body.center).applyQuaternion(q).add(p), body.mass);
    mass += body.mass;
  }
  return { urdf: xml('<robot name="Workshop">\n' + nodes.join('\n') + '\n</robot>'), mass, moment, mount, links };
}

function originForMount([right, forward, up]: Vector): Vector {
  return [(forward - 10) / 1000, -right / 1000, (up - 29) / 1000];
}

// Split thrust equally between the two spin directions. Within each pair
// solve for zero roll and pitch moments about the loaded CG. Use the selected
// static curve to convert each target back to an ESC input.
function benchThrottle(index: number, disks: ReturnType<typeof propTransforms>, right: number, forward: number) {
  const equal = disks.map(() => 0.65);
  if (disks.some((d) => d.axis[2] < 0.999999)) return equal;
  const [a, b, c, d] = disks.map((disk) => disk.position);
  const x = 2 * right - c[0] - d[0], y = 2 * forward - c[1] - d[1];
  const ux = a[0] - d[0], uy = a[1] - d[1], vx = b[0] - c[0], vy = b[1] - c[1];
  const det = ux * vy - uy * vx;
  if (Math.abs(det) < 1e-6) return equal;
  const u = (x * vy - y * vx) / det, v = (ux * y - uy * x) / det;
  if (Math.min(u, v, 1 - u, 1 - v) < 0) return equal;
  return [u, v, 1 - v, 1 - u].map((fraction) => n(staticThrottle(index, 2 * fraction)));
}

export function compileAssembly(a: WorkshopAssembly, instance?: string, solver?: WorkshopSolver): Record<string, string> {
  const base = modelName(a);
  const modes = assemblySolvers(base);
  const mode = modes.find(item => item.value === (solver ?? modes[0]?.value));
  if (!mode) throw Error('此装配与所选六自由度求解器不兼容');
  const files = buildAssembly(a, instance, mode.value);
  // Keep unbound drafts and previously generated models unchanged.
  if (!instance) return files;
  const name = slotModel(base,instance);
  const path = 'config/models/'+name+'.json';
  const cfg = JSON.parse(files[path]);
  const xml = files['aircraft/'+name+'/'+name+'.xml'];
  const binding = /<urdf\s[^>]*>/.exec(xml)?.[0];
  if (binding && cfg.dynamics) throw Error('XML 与 JSON 重复声明动力学');
  if (base === 'WorkshopVoliroT' && mode.value === 'combined') {
    cfg.dynamics = {backend:'combined',aircraft:name,physics:'mujoco',substeps:2,attachments:[]};
    files[path] = json(cfg);
  }
  const backend = binding ? /backend="([^"]+)"/.exec(binding)?.[1] : cfg.dynamics?.backend ?? 'jsbsim';
  if (mode.value !== backend) throw Error('求解器与生成模型不一致');
  const snapshot = JSON.parse(files['assembly.json']);
  snapshot.dynamics = {
    backend, solver: backend === 'jsbsim' ? 'jsbsim' : 'mujoco',
    source: binding ? 'xml' : cfg.dynamics ? 'json' : 'default',
    dt: cfg.runtime.dt,
    substeps: binding ? Number(/substeps="(\d+)"/.exec(binding)?.[1] ?? 2) : cfg.dynamics?.substeps,
    massSource: backend === 'mujoco' ? 'urdf' : cfg.dynamics?.attachments?.length ? 'airframe+links' : 'airframe',
  };
  files['assembly.json'] = JSON.stringify(snapshot,null,files['assembly.json'].length>150000 ? 0 : 2)+'\n';
  return files;
}

function buildAssembly(a: WorkshopAssembly, instance: string | undefined, solver: WorkshopSolver): Record<string, string> {
  if ('kind' in a) return a.kind === 'w6' ? compileW6(a, instance) : compileVoliro(a, instance);
  checkAssembly(a);
  const name = slotModel(modelName(a), instance),
    base = 'aircraft/' + name + '/';
  const files: Record<string, string> = {};
  const { diameter, bench } = propellers[a.prop];
  const drive = staticDrive(a.prop);
  const d = diameter * 0.0254;
  const offsets = a.offsets ?? a.frame?.poses.slice(0, offsetKeys.length).map(p => p.position) ?? zeroOffsets();
  const booms = a.booms ?? defaultFrame();
  const gear = a.gear ?? defaultGear(),
    members = a.standalone ? [] : gearLayout(gear);
  const { propMass, points, cg, mass } = balance(a.prop, offsets, booms, gear, a.frame);
  const pieces = a.frame && (!a.standalone || a.frame.bench) ? layout(a.frame) : [];
  const pedestal = combineMass(1, inertia(1, [0.16, 0.16, 0.018]), a.standalone ? pieces : [], [0,0,-0.009]);
  const sensors = pieces.flatMap(({ item, pose }) => {
    if (item.kind !== 'sensor') return [];
    const {
      position: [right, forward, up],
      rotation,
    } = pose;
    return [
      {
        id: item.id,
        device: item.device,
        model: sensorDef(item.device).id,
        reference: sensorDef(item.device).source,
        params: item.params,
        positionFRDm: [(forward - cg[1]) / 1000, (right - cg[0]) / 1000, (cg[2] - up) / 1000],
        rotationFRDrad: robotRPY(rotation, 0, true),
      },
    ];
  });
  const installed = a.frame
    ? pieces.flatMap(({ tube, ends }) => (tube ? [{ tube, ends }] : []))
    : members.filter((part) => part.tube.installed);
  // The hanging arm extends below the skids. Use four physical bench posts
  // only when both level rails actually span the support points in CG axes.
  const table = 0.765;
  const rails = [-140, 140].map((side) =>
    installed.find(({ ends: [p, q] }) =>
      [p, q].every((v) => Math.abs(v[0] - cg[0] - side) <= 12) &&
      Math.abs(p[2] - q[2]) < 0.01 &&
      Math.min(p[1], q[1]) - cg[1] < -140 &&
      Math.max(p[1], q[1]) - cg[1] > 140,
    ),
  );
  const depths = rails.map((rail) => rail ? cg[2] - rail.ends[0][2] + rail.tube.diameter / 2 : NaN);
  const stand = depths[0] > 0 && Math.abs(depths[0] - depths[1]) < 0.01 ? 0.43 : 0;
  const keys = a.frame ? designKeys : [];
  const property = (key: string, value: number) => `<property value="${n(value)}">${key}</property>`;
  const collisionProps = a.standalone
    ? []
    : [
        property('robot/collision/tube-count', installed.length),
        property('robot/skid-stand-height-m', stand),
        ...installed.flatMap(({ ends, tube }, i) => {
          const prefix = 'robot/collision/tube-' + i + '/';
          return [
            property(prefix + 'radius-m', tube.diameter / 2000),
            ...ends.flatMap(([right, forward, up], j) =>
              [forward - cg[1], right - cg[0], cg[2] - up].map((v, k) =>
                property(prefix + 'xyz'[k] + (j + 1) + '-m', v / 1000),
              ),
            ),
          ];
        }),
      ];
  // JSBSim structural coordinates: aft, right, up. MuJoCo uses FRD about CG.
  // In FRD the displaced mass has coordinates [forward,right,-up].
  // JSBSim's default XML cross-term convention stores [-Jxy,Jxz,-Jyz].
  const products = [0,0,0];
  const moments = inertia(points[0].kg, [0.26, 0.26, 0.15]);
  for (const { kg, pos, intrinsic } of points) {
    if (intrinsic) intrinsic.forEach((value, i) => (moments[i] += value));
    const [right, forward, up] = pos.map((value, i) => (value - cg[i]) / 1000);
    products[0] += kg*forward*right;
    products[1] += kg*forward*up;
    products[2] -= kg*right*up;
    moments[0] += kg * (right ** 2 + up ** 2);
    moments[1] += kg * (forward ** 2 + up ** 2);
    moments[2] += kg * (forward ** 2 + right ** 2);
  }
  const [ix, iy, iz] = a.standalone ? pedestal.diagonal.map(n) : moments.map(n);
  const engine = slotModel('WorkshopMotor', instance),
    prop = slotModel('WorkshopProp', instance);
  function location(x: number, y: number, z: number) {
    return `<x>${n(x)}</x><y>${n(y)}</y><z>${n(z)}</z>`;
  }
  const manipulator = arm(a, offsets, pedestal);
  const bindings = partBindings(a, name, engine, prop, points, pieces, manipulator.links);
  const disks = propTransforms(offsets, booms, a.frame);
  const bare = solver === 'jsbsim';
  const totalMass = mass + manipulator.mass;
  const throttle = bare ? benchThrottle(a.prop,disks,cg[0],cg[1]) : benchThrottle(a.prop, disks, (cg[0] * mass - manipulator.moment.y * 1000) / totalMass,
    (cg[1] * mass + manipulator.moment.x * 1000) / totalMass);
  const engines = disks
    .map(
      ({ position: [x, y, z], pitch, yaw }, i) => `
    <engine file="${engine}" name="M${i + 1}">
      <thruster file="${prop}">
        <location unit="M">${location(-y / 1000, x / 1000, z / 1000)}</location>
        <orient unit="DEG"><roll>0</roll><pitch>${n(pitch)}</pitch><yaw>${n(yaw)}</yaw></orient>
        <sense>${rotorSense[i]}</sense><p_factor>0</p_factor>
      </thruster>
    </engine>`,
    )
    .join('');
  const control = motorCenters.map((_, i) => escXml(drive, i)).join('');
  if (!a.standalone) {
    files['engine/' + engine + '.xml'] = xml(`<brushless_dc_motor name="${drive.motor}">
  <velocityconstant>${drive.kv}</velocityconstant>
  <coilresistance>${drive.ohms}</coilresistance>
  <noloadcurrent>${drive.noLoadA}</noloadcurrent><maxvolts>${drive.voltage}</maxvolts>
</brushless_dc_motor>`);
    files['engine/' + prop + '.xml'] = xml(`<propeller name="${bench.prop}" version="1.1">
  <!-- Static approximation only. No forward flight calibration. -->
  <ixx unit="KG*M2">${n((propMass * d * d) / 12)}</ixx>
  <diameter unit="IN">${diameter}</diameter><numblades>2</numblades><constspeed>0</constspeed>
  ${propTables(drive)}
</propeller>`);
  }
  // Derive native ground points from the same installed rails as MuJoCo.
  const supports = bare ? rails.flatMap((rail,side) => rail
    ? rail.ends.map(([r,f,u]) => [-f/1000,r/1000,(u-rail.tube.diameter/2)/1000])
    : [-1,1].map(sign => [-cg[1]/1000+.099*sign,cg[0]/1000+(side ? .092 : -.092),cg[2]/1000-.028])) : [];
  const ground = supports.map(([x,y,z],i) => `<contact type="BOGEY" name="support_${i}">
    <location unit="M">${location(x,y,z)}</location>
    <static_friction>0.8</static_friction><dynamic_friction>0.5</dynamic_friction><rolling_friction>0.02</rolling_friction>
    <spring_coeff unit="N/M">3000</spring_coeff><damping_coeff unit="N/M/SEC">100</damping_coeff>
  </contact>`).join('\n    ');
  const z = a.standalone ? 0.018 : bare ? n(cg[2]/1000-Math.min(...supports.map(p=>p[2]))+.001) : stand ? n(table + stand + depths[0] / 1000 + 0.001) : 1.32;
  files[base + name + '.xml'] = xml(`<fdm_config name="${name}" release="ALPHA" version="2.0">
  <metrics><wingarea unit="M2">.04</wingarea><wingspan unit="M">.65</wingspan><chord unit="M">.2</chord>
    ${['AERORP', 'EYEPOINT', 'VRP'].map((k) => `<location name="${k}" unit="M">${location(0, 0, 0)}</location>`).join('\n    ')}
  </metrics>
  <mass_balance>
    <emptywt unit="KG">${a.standalone ? n(pedestal.mass) : n(mass)}</emptywt>
    <location name="CG" unit="M">${a.standalone ? location(-pedestal.cg[0],-pedestal.cg[1],pedestal.cg[2]) : location(-cg[1] / 1000, cg[0] / 1000, cg[2] / 1000)}</location>
    <ixx unit="KG*M2">${ix}</ixx><iyy unit="KG*M2">${iy}</iyy><izz unit="KG*M2">${iz}</izz>
    ${instance && !a.standalone ? ['ixy','ixz','iyz'].map((key,i)=>`<${key} unit="KG*M2">${n(products[i])}</${key}>`).join('') : '<!-- Diagonal inertia approximation for combined dynamics. -->'}
  </mass_balance>
  ${bare ? `<ground_reactions>${ground}</ground_reactions>` : '<ground_reactions/>'}
  ${
    a.standalone
      ? ''
      : `<propulsion>${engines}
  </propulsion>`
  }
  <flight_control name="Workshop">
    <property value="${a.upperMm}">${geometryKeys[0]}</property>
    <property value="${diameter}">${geometryKeys[1]}</property>
    ${bindings.filter(row => row.centerMm && row.id.startsWith('mount-')).map(row =>
      property('workshop/parts/' + row.id + '/mass-g', row.grams!)).join('\n    ')}
    ${a.standalone ? '' : booms.map((b, i) => `<property value="${encodeBoom(b)}">${structureKeys[i]}</property>`).join('\n    ')}
    ${
      a.standalone
        ? ''
        : a.frame
          ? pieces
              .flatMap(({ item, tube, specs, grams }) =>
                Object.entries({
                  'mass-g': grams,
                  ...(tube
                    ? {
                        'length-mm': tube.length,
                        'outer-mm': tube.diameter,
                        'wall-mm': tube.wall,
                        'ei-nm2': specs!.flexuralRigidityNm2,
                      }
                    : {}),
                }).map(([k, v]) => property('workshop/member-' + item.id + '/' + k, v)),
              )
              .join('\n    ')
          : booms
              .map((b, i) => {
                const section = analyzeBoom(b);
                const props = {
                  'length-mm': b.length,
                  'outer-mm': b.diameter,
                  'wall-mm': b.wall,
                  'mass-g': section.totalG,
                  'tube-mass-g': section.tubeG,
                  'ei-nm2': section.flexuralRigidityNm2,
                  'k-n-mm': section.stiffnessNPerMm,
                  'reference-mpa': section.referenceMPa,
                };
                return Object.entries(props)
                  .map(([key, value]) => `<property value="${n(value)}">workshop/arm-${i}/${key}</property>`)
                  .join('\n    ');
              })
              .join('\n    ')
    }
    ${
      a.frame
        ? designId(a.frame)
            .map((v, i) => property(keys[i], v))
            .join('\n    ')
        : ''
    }
    ${
      a.frame && !a.standalone
        ? robotRPY(a.frame.poses[9].rotation, 0, true)
            .map((v, i) => property('robot/attachment/' + ['roll', 'pitch', 'yaw'][i] + '-rad', v))
            .join('\n    ')
        : ''
    }
    ${
      a.standalone
        ? ''
        : [
            property('workshop/sensor-count', sensors.length),
            ...sensors.flatMap((s, i) => {
              const prefix = 'workshop/sensor-' + i + '/';
              return [
                property(prefix + 'id', s.id),
                property(prefix + s.device, 1),
                ...s.positionFRDm.map((v, k) => property(prefix + 'xyz'[k] + '-m', v)),
                ...s.rotationFRDrad.map((v, k) => property(prefix + ['roll', 'pitch', 'yaw'][k] + '-rad', v)),
                ...Object.entries(s.params).map(([k, v]) => property(prefix + k.replace(/_/g, '-'), v)),
              ];
            }),
          ].join('\n    ')
    }
    ${collisionProps.join('\n    ')}
    ${
      a.standalone
        ? ''
        : a.frame
          ? ''
          : encodeGear(gear)
              .map((code, i) => property(gearKeys[i], code))
              .join('\n    ')
    }
    ${offsets.map((o, i) => `<property value="${encodeOffset(o.map((v) => Math.max(-127, Math.min(127, Math.round(v)))) as Vector)}">${offsetKeys[i]}</property>`).join('\n    ')}
    ${targets(a)
      .flatMap((u, i) => [
        ...(!a.standalone ? [property(`robot/joint[${i}]/initial-position`, u)] : []),
        property(`robot/joint[${i}]/target`, u),
      ])
      .join('\n    ')}
    ${a.standalone ? '' : `<channel name="ESC">${control}</channel>`}
  </flight_control>
  <aerodynamics/>
</fdm_config>`);
  files[base + 'arm.urdf'] = manipulator.urdf;
  files[base + 'initGrnd.xml'] = xml(`<initialize name="Workshop initial">
  <vt unit="M/S">0</vt><latitude unit="DEG">0</latitude><longitude unit="DEG">0</longitude>
  <altitude unit="M">${z}</altitude><elevation unit="M">0</elevation><psi unit="DEG">0</psi>
</initialize>`);
  const commands = bare ? [] : targets(a).map((u, i) => `<set name="robot/joint[${i}]/target" value="${n(u)}"/>`);
  if (!a.standalone)
    throttle.forEach((u, i) => commands.push(`<set name="fcs/throttle-cmd-norm[${i}]" value="${u}"/>`));
  files['scripts/' + name + '.xml'] = xml(`<runscript name="Workshop open-loop bench test">
  <use aircraft="${name}" initialize="initGrnd"/>
  <run start="0" end="0.4" dt="0.002"><event name="Apply targets">
    <condition>simulation/sim-time-sec ge 0.002</condition>
    ${commands.join('\n    ')}
  </event></run>
</runscript>`);
  const dynamics = a.standalone
    ? { backend: 'mujoco', model: 'arm.urdf', fixed_base: true }
    : {
        backend: 'combined',
        aircraft: name,
        attachments: [
          {
            type: 'manipulator',
            model: 'arm.urdf',
            position_m: [manipulator.mount[0] - cg[1] / 1000, -manipulator.mount[1] - cg[0] / 1000,
              -manipulator.mount[2] + cg[2] / 1000].map(n),
          },
        ],
        body_size_m: [0.198, 0.184, 0.056],
        table_height_m: table,
        payload: { mass_kg: payloadKg, size_m: payloadSizeM, position_m: [-0.042, 0.07, -0.779] },
      };
  files['config/models/' + name + '.json'] = json({
    version: 1,
    runtime: { dt: 0.002 },
    initial: { altitudeM: z, terrainAltitudeM: 0, positionConfigured: true, latitudeDeg: 0, longitudeDeg: 0 },
    dynamics: bare ? {backend:'jsbsim'} : { ...dynamics, physics: 'mujoco', substeps: 2 },
    mcap: {
      enabled: true,
      rateHz: 50,
      selectedVariables: [
        ...geometryKeys,
        ...keys,
        ...(a.standalone
          ? []
          : [...structureKeys, ...(a.frame ? [] : gearKeys), 'robot/collision/tube-count']),
        ...offsetKeys,
        ...(bare ? [] : jointKeys),
        'robot/joint-count',
        'robot/base/north-m',
        'robot/base/east-m',
        'robot/base/down-m',
        ...(a.standalone
          ? []
          : [
              'forces/fbz-prop-lbs',
              ...motorCenters.flatMap((_, i) => ['propeller-rpm', 'thrust-lbs', 'battery-current-amperes'].map(key =>
                'propulsion/engine' + (i ? '[' + i + ']' : '') + '/' + key)),
              'robot/payload/down-m',
              'robot/payload/north-m',
              'robot/payload/east-m',
              'robot/table-height-m',
              'robot/payload/mass-kg',
              'robot/skid-stand-height-m',
            ]),
      ].filter(key=>!bare || !key.startsWith('robot/')),
    },
  });
  // Large assemblies can otherwise spend half the manifest budget on indentation.
  const snapshot = {
    version: a.frame ? 2 : 1,
    machining:
      a.frame &&
      (a.frame.plates || a.frame.items.some((p) => p.kind === 'plate' || (p.kind === 'tube' && p.machining)))
        ? {
            version: 1,
            materials: ['CFRP plate', 'GFRP plate', 'CFRP-UD', 'AL6061-T6'],
            defaultDensity: [1.6, 1.85, 1.6, 2.7],
            densityUnit: 'g/cm³',
            dimensions: 'mm',
            tubeDatum: 'A (-Y), angle from +Z toward +X in degrees',
            limitations: 'Gross tube stiffness. Collision shapes omit cutouts.',
          }
        : undefined,
    name,
    bindings,
    assembly: a.standalone ? a : { ...a, booms, gear: a.frame ? undefined : gear },
    sensors: a.standalone ? undefined : sensors,
    members:
      a.frame && (!a.standalone || a.frame.bench)
        ? pieces.map(({ item, pose, tube, ends, grams, specs, massCenter }) => ({
            id: item.id,
            pose,
            grams,
            massCenterMm: massCenter,
            endsMm: tube ? ends : undefined,
            EI_Nm2: specs?.flexuralRigidityNm2,
          }))
        : undefined,
    landingGear:
      a.standalone || a.frame
        ? undefined
        : members.map(({ tube, ends, specs, grams }, i) => ({
            name: gearNames[i],
            installed: tube.installed,
            endsMm: ends,
            grams,
            tubeMassG: tube.installed ? specs.tubeG : 0,
            EI_Nm2: specs.flexuralRigidityNm2,
          })),
    structure: a.standalone || a.frame ? undefined : booms.map((b, i) => ({ arm: i + 1, ...analyzeBoom(b) })),
    materialReferences: a.standalone
      ? undefined
      : Object.fromEntries(
          [
            ...new Set(
              a.frame
                ? a.frame.items.flatMap((p) =>
                    p.kind === 'tube' ? [p.spec.tube] : p.kind === 'clamp' ? [p.material] : [],
                  )
                : [...booms, ...gear.tubes].flatMap((b) => [b.tube, b.root, b.tip]),
            ),
          ].map((id) => {
            const part = material(id);
            const { length_mm, outer_mm, wall_mm, ...data } = part.parameters;
            return [id, { ...data, source: part.source, version: part.version }];
          }),
        ),
    bench: a.standalone ? undefined : bench.id,
    source: a.standalone ? undefined : bench.source,
    drive: a.standalone ? undefined : drive,
    estimates: {
      linkInertia: 'uniform boxes',
      inertiaDiagonalKgM2: [ix, iy, iz],
      productsOfInertiaIgnored: !instance || a.standalone,
      ...(instance && !a.standalone ? {inertiaCrossTermsKgM2:products.map(n)} : {}),
      chassisMassKg: a.standalone ? 1 : points[0].kg,
      airframeMassKg: a.standalone ? pedestal.mass : mass,
      cgMm: a.standalone ? [-pedestal.cg[1]*1000, pedestal.cg[0]*1000, pedestal.cg[2]*1000] : cg,
      propMassKg: a.standalone ? undefined : propMass,
      staticOnly: a.standalone ? undefined : true,
    },
  };
  files['assembly.json'] = JSON.stringify(snapshot, null, pieces.length > 128 ? 0 : 2) + '\n';
  return files;
}
