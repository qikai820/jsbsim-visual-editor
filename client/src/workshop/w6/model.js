import { projectModel } from '../project';
import { additions, memberFrame, memberReport, combineMass } from '../additions';
import { memberBindings } from '../modelParts';
import { slotModel } from '../slots';
import { modules, all, assemble, joints, R, motor } from './rig';
import { harness, harnessSnapshot, circuits } from './harness';

export const w6Name = projectModel('w6');
export const w6Key = 'workshop.w6.v1';
export const defaultW6 = () => ({ kind: 'w6', installed: [...all], legMm: 240 });
export function checkW6(a, draft = false) {
  if (a?.kind !== 'w6' || !Array.isArray(a.installed)) throw Error('无效的 W6 装配');
  if (!Number.isInteger(a.legMm) || a.legMm < 200 || a.legMm > 270) throw Error('W6 腿长应为 200–270 mm 的整数');
  const missing = modules.filter((m) => !a.installed.includes(m.id));
  if (!draft && missing.length) throw Error('待安装 · ' + missing.map(label).join('、'));
  if (a.additions !== undefined) memberFrame(a.additions);
  if (!a.installed.includes(1) || a.installed.length + missing.length !== all.length) throw Error('W6 装配含重复或未知组件');
  if (modules.some(m => m.parent && a.installed.includes(m.id) && !a.installed.includes(m.parent)))
    throw Error('W6 已装组件缺少上级连接件');
}
export const label = (p) =>
  (p.name.startsWith('L_') ? '左侧 · ' : p.name.startsWith('R_') ? '右侧 · ' : '') + p.label;
const n = (x) => +x.toFixed(9);
const xml = (body) => '<?xml version="1.0" encoding="UTF-8"?>\n' + body + '\n';
const json = (value) => JSON.stringify(value, null, 2) + '\n';
const vec = (v) => v.map(n).join(' ');
const midpoint = (a, b) => a.map((v, i) => (v + b[i]) / 2);

// URDF is a tree. Freeze both five-bar linkages at the chosen pose and
// keep the two wheel bearings independently driven. One mass per part.
// The root is the hip midpoint, coordinates here are FLU, metres.
function buildLinks(assembly, legMm) {
  const pos = (id) => assembly.poses.get(id).position;
  const origin = R + legMm;
  const links = [];
  function link(id, center, size, pitch = 0, radius = 0, rolling = false) {
    const mod = modules[id - 1],
      mass = mod.grams / 1000;
    const [x, y, z] = size.map((v) => v / 1000);
    const r = radius / 1000;
    const across = (mass * (3 * r * r + y * y)) / 12;
    const inertia = r
      ? [across, (mass * r * r) / 2, across]
      : [y * y + z * z, x * x + z * z, x * x + y * y].map((a) => (mass * a) / 12);
    const xyz = [center[1] / 1000, -center[0] / 1000, (center[2] - origin) / 1000];
    const collision = r
      ? '<origin rpy="1.570796327 0 0"/><geometry><cylinder radius="' + r + '" length="' + y + '"/></geometry>'
      : '<geometry><box size="' + vec([x, y, z]) + '"/></geometry>';
    links.push({ id, name: mod.name, mass, inertia, xyz, pitch, collision, rolling, center });
  }
  link(1, pos(1), [268, 190, 115]);
  link(2, pos(2), [180, 100, 96]);
  link(3, pos(3), [268, 180, 3]);
  for (const { leg, drive, wheel } of joints) {
    for (const { m, arm, rod } of leg) {
      link(m, pos(m), [0, 42.3, 0], 0, 48.25);
      for (const [id, end, length, width] of [
        [arm, pos(rod), 110, 36],
        [rod, pos(wheel), 195, 32],
      ]) {
        const start = pos(id),
          center = midpoint(start, end);
        center[0] = start[0];
        const pitch = Math.atan2(start[2] - end[2], end[1] - start[1]);
        link(id, center, [length, 8, width], pitch);
      }
    }
    link(drive, pos(drive), [0, 42.3, 0], 0, 48.25);
    link(wheel, pos(wheel), [0, 70, 0], 0, R, true);
  }
  return links;
}

// The PX4 rig uses FLU frames at the hinges, not at the part centres.
// Preserve source order so joint channels agree with the native URDF loader.
function articulatedJoint(link, links) {
  const key=link.name, side=key.startsWith('L_')?1:-1, prefix=key.slice(0,2);
  const sign=key.includes('Front')?1:-1;
  const arm=key.endsWith('Arm'), rod=key.endsWith('Rod');
  const parent=rod?key.replace('Rod','Arm'):link.rolling?prefix+'WheelMotor':key.endsWith('WheelMotor')?prefix+'FrontRod':'Body';
  const xyz=arm?[.065*sign,.1333*side,0]:rod?[.11,.0107*side*sign,0]:link.rolling?[0,.02185*side,0]:
    key.endsWith('WheelMotor')?[.195,.02915*side,0]:link.xyz;
  const pitch=link.rolling?0:link.pitch-links.find(p=>p.name===parent).pitch;
  const type=arm||rod?'revolute':link.rolling?'continuous':'fixed';
  const drive=arm?'servo':rod?'passive':link.rolling?'torque':'';
  const limit=arm ? .55 : 1.1;
  return '  <joint name="'+key+(link.rolling?'_drive':'_mount')+'" type="'+type+'"'+(drive?' drive="'+drive+'"':'')+'>\n'+
    '    <parent link="'+parent+'"/><child link="'+key+'"/>\n    <origin xyz="'+vec(xyz)+'" rpy="0 '+n(pitch)+' 0"/>'+
    (drive?'\n    <axis xyz="0 1 0"/><limit '+(link.rolling?'':'lower="-'+limit+'" upper="'+limit+'" ')+
      'effort="'+motor.parameters.peak_Nm+'" velocity="'+motor.parameters.max_rad_s+'"/>':'')+'\n  </joint>';
}

function robotXml(name, links, full) {
  const elements = links.map(({ name: key, mass, inertia, collision, baseMass, xyz }) => {
    const [x, y, z] = inertia.map(n);
    const local=full&&(key.endsWith('Arm')||key.endsWith('Rod'))?'<origin xyz="'+(key.endsWith('Arm') ? .055 : .0975)+' 0 0"/>':'';
    return `  <link name="${key}">
    <inertial>${local}${baseMass ? '<origin xyz="' + vec(xyz) + '"/>' : ''}<mass value="${n(mass)}"/><inertia ixx="${x}" iyy="${y}" izz="${z}"/></inertial>
    <collision>${local}${collision}</collision>
  </link>`;
  });
  if(full){
    for(const link of links.slice(1))elements.push(articulatedJoint(link,links));
    for(const side of ['L','R'])elements.push('  <loop a="'+side+'_FrontRod" b="'+side+'_RearRod" xyz_a=".195 0 0" xyz_b=".195 '+(side==='L'?'.0214':'-.0214')+' 0"/>');
    return xml('<robot name="'+name+'" self_collision="false">\n'+elements.join('\n')+'\n</robot>');
  }
  for (const { name: key, xyz, pitch, rolling } of links.slice(1)) {
    elements.push(`  <joint name="${key}_${rolling ? 'drive' : 'mount'}" type="${rolling ? 'continuous' : 'fixed'}">
    <parent link="Body"/><child link="${key}"/>
    <origin xyz="${vec(xyz)}" rpy="0 ${n(pitch)} 0"/>${
      rolling
        ? '<axis xyz="0 1 0"/><limit effort="' +
          motor.parameters.peak_Nm +
          '" velocity="' +
          motor.parameters.max_rad_s +
          '"/>'
        : ''
    }
  </joint>`);
  }
  return xml('<robot name="' + name + '">\n' + elements.join('\n') + '\n</robot>');
}

export function compileW6(a, instance) {
  checkW6(a);
  const full=a.articulated===true;
  if(full&&a.legMm!==240)throw Error('W6PX4 初始腿长应为 240 mm');
  const name = slotModel(w6Name, instance),
    base = 'aircraft/' + name + '/',
    urdf = base + 'w6.urdf';
  const assembly = assemble(a.legMm),
    routes = harness(assembly.poses);
  const links = buildLinks(assembly, a.legMm);
  const pieces = additions(a.additions);
  const body = links[0];
  const combined = combineMass(body.mass, body.inertia, pieces);
  if (pieces.length) {
    body.baseMass = body.mass;
    body.mass = combined.mass;
    body.xyz = combined.cg;
    body.inertia = combined.diagonal;
  }
  const total = n(assembly.kg + combined.mass - (body.baseMass ?? body.mass)),
    dt = 0.002,
    altitude = (R + a.legMm + 1) / 1000;
  const cg = [0, 1, 2].map((i) => links.reduce((sum, p) => sum + p.mass * p.xyz[i], 0) / total);
  const diagonal = [0, 0, 0];
  for (const {
    mass,
    xyz,
    pitch,
    inertia: [xx, yy, zz],
  } of links) {
    const [x, y, z] = xyz.map((v, i) => v - cg[i]);
    const s = Math.sin(pitch) ** 2;
    diagonal[0] += xx * (1 - s) + zz * s + mass * (y * y + z * z);
    diagonal[1] += yy + mass * (x * x + z * z);
    diagonal[2] += xx * s + zz * (1 - s) + mass * (x * x + y * y);
  }
  const [ix, iy, iz] = diagonal.map(n);
  const keys = [
    'workshop/w6-leg-mm',
    'robot/contact-count',
    'robot/base/north-m',
    'robot/base/east-m',
    'robot/base/down-m',
    ...[0, 1].flatMap((i) => ['position', 'rate', 'target'].map((k) => 'robot/joint[' + i + ']/' + k)),
  ];
  const files = {};
  const control={'w6/enable':1,'w6/speed-cmd':0,'w6/yaw-cmd':0,'w6/leg-cmd':0.24,'w6/estimated-pitch':0,
    'w6/estimated-speed':0,'w6/active':0,'w6/sequence':0,'w6/gyro-bias':0,'robot/external-fx-n':0};
  if(full)keys.push(...Object.keys(control),'robot/loop-error-m','robot/system/mass-kg',
    ...Array.from({length:10},(_,i)=>['position','rate','target','effort'].map(k=>'robot/joint['+i+']/'+k)).flat().filter(k=>!keys.includes(k)));
  files[urdf] = robotXml(name, links, full);
  files[base + name + '.xml'] = xml(`<fdm_config name="${name}" release="ALPHA" version="2.0">
  ${full?'<urdf file="w6.urdf" backend="bullet" substeps="4"/>\n  ':''}<metrics>
    <wingarea unit="M2">0.05</wingarea><wingspan unit="M">0.4616</wingspan><chord unit="M">0.268</chord>
    ${['AERORP', 'EYEPOINT', 'VRP'].map((k) => '<location name="' + k + '" unit="M"><x>0</x><y>0</y><z>0</z></location>').join('\n    ')}
  </metrics>
  <mass_balance>
    <emptywt unit="KG">${total}</emptywt>
    <location name="CG" unit="M"><x>${n(-cg[0])}</x><y>${n(-cg[1])}</y><z>${n(cg[2])}</z></location>
    <ixx unit="KG*M2">${ix}</ixx><iyy unit="KG*M2">${iy}</iyy><izz unit="KG*M2">${iz}</izz>
  </mass_balance>
  <ground_reactions/>
  <flight_control name="W6">
    <property value="${a.legMm}">workshop/w6-leg-mm</property>
    <property value="${routes.length}">workshop/w6-wire-count</property>${full?Object.entries(control).map(([k,v])=>'\n    <property value="'+v+'">'+k+'</property>').join(''):''}
  </flight_control>
  <aerodynamics/>
</fdm_config>`);
  files[base + 'initGrnd.xml'] = xml(`<initialize name="${name}">
  <vt unit="M/S">0</vt><latitude unit="DEG">0</latitude><longitude unit="DEG">0</longitude>
  <altitude unit="M">${altitude}</altitude><elevation unit="M">0</elevation><psi unit="DEG">0</psi>
</initialize>`);
  files['config/models/' + name + '.json'] = json({
    version: 1,
    runtime: { dt },
    initial: {
      altitudeM: altitude,
      terrainAltitudeM: 0,
      positionConfigured: true,
      latitudeDeg: 0,
      longitudeDeg: 0,
      trim: false,
    },
    ...(!full&&{dynamics: { backend: 'bullet', model: 'w6.urdf', substeps: 2 }}),
    mcap: { enabled: true, rateHz: full?500:50, selectedVariables: keys },
  });
  files['scripts/' + name + '.xml'] = xml(`<runscript name="W6 ground contact">
  <use aircraft="${name}" initialize="initGrnd"/>
  <run start="0" end="0.5" dt="${dt}">
    <event name="Rest"><condition>simulation/sim-time-sec ge 0</condition>
      <set name="robot/joint[0]/target" value="0"/><set name="robot/joint[1]/target" value="0"/>
    </event>
  </run>
</runscript>`);
  if(full)files['scripts/'+name+'.xml']=files['scripts/'+name+'.xml'].replace('joint[0]','joint[4]').replace('joint[1]','joint[9]');
  const bindings = links.map(({ id, name: key, mass, baseMass, center, rolling }) => {
    const m = modules[id - 1];
    return {
      id: key,
      label: label(m),
      partId: m.ref.part,
      role: rolling ? '驱动轮' : m.ref.category,
      specification: m.ref.model,
      grams: n((baseMass ?? mass) * 1000),
      centerMm: center.map(n),
      file: urdf,
      fields: [
        'link ' + key,
        ...(rolling ? ['joint ' + key + '_drive', 'robot/joint[' + (full?(key==='L_Wheel'?4:9):(key === 'L_Wheel' ? 0 : 1)) + ']/target'] : []),
      ],
    };
  });
  routes.forEach((r, i) =>
    bindings.push({
      id: 'wire-' + r.id,
      label: r.label,
      role: '导线',
      file: 'assembly.json',
      specification:
        r.pairs.map((p) => circuits[p.kind].label + ' ' + p.wire.awg + ' AWG').join(' / ') +
        ' · ' +
        r.lengthMm +
        ' mm',
      fields: ['harness.routes[' + i + ']'],
    }),
  );
  files['assembly.json'] = json({
    version: 1,
    model: name,
    assembly: { kind: 'w6', installed: [...all], legMm: a.legMm, additions: a.additions, ...(full&&{articulated:true}) },
    bindings: bindings.concat(memberBindings(pieces, base + name + '.xml')),
    members: memberReport(pieces),
    source: 'W6 CAD',
    massKg: total,
    cgFluM: cg.map(n),
    inertiaKgM2: diagonal.map(n),
    frame: assembly.frame,
    groups: modules.map(({ id, name, label, meshes }) => ({ id, name, label, meshes })),
    harness: harnessSnapshot(routes),
    notes:full?'双五连杆 · 10 个活动关节，2 个闭环。轮轴 J4 和 J9 为扭矩驱动，自平衡需配套控制器。':
      '预设腿长固定，两轮独立，左轮通道 0、右轮通道 1。无平衡控制。质量和惯量为估算。导线计入配电预算，不单独计算碰撞和电气性能。',
  });
  return files;
}
