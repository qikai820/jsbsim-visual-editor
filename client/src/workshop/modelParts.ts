import { mountLabels, propellers, rotorSense, type Assembly, type balance } from './assembly';
import { label, mountsExtra, type layout } from './construction';
import { sensorDef } from './sensors';

export interface PartBinding {
  id: string;
  label: string;
  role: string;
  file: string;
  fields: string[];
  specification?: string;
  partId?: string;
  grams?: number;
  centerMm?: number[];
  channel?: number;
  sense?: number;
}

const rounded = (x: number) => +x.toFixed(5);
export function partBindings(
  a: Assembly, name: string, engine: string, prop: string, points: ReturnType<typeof balance>['points'],
  pieces: ReturnType<typeof layout>, links: Map<string, {mass: number}>,
) {
  const main = 'aircraft/' + name + '/' + name + '.xml';
  const robot = 'aircraft/' + name + '/arm.urdf';
  const names = [...mountLabels, ...mountsExtra];
  const list: PartBinding[] = [];
  const { motor, bench, diameter, pitch } = propellers[a.prop];
  for (const [i, title] of names.entries()) {
    const id = 'mount-' + i;
    if (i >= 9 && i <= 13) {
      // A row represents the selectable assembly group, including its fixed links.
      const group = [
        a.standalone ? ['pedestal', 'mount'] : ['mount'],
        ['swivel'], ['upper'], ['forearm'], ['palm', 'left', 'right'],
      ][i - 9];
      const joints = [a.standalone ? ['base'] : [], ['yaw'], ['shoulder'], ['elbow'], ['wrist', 'left_jaw', 'right_jaw']][i-9];
      const fields = [...group.map(link => 'link/' + link), ...joints.map(j => 'joint/' + j)];
      const grams = rounded(group.reduce((sum, l) => sum + links.get(l)!.mass, 0) * 1000);
      const target = i === 9 ? (a.standalone ? '固定底座' : 'dynamics.attachments[0].position_m')
        : i === 13 ? 'robot/joint[3]/target · robot/joint[4]/target' : 'robot/joint[' + (i - 10) + ']/target';
      const partId = i === 13 ? 'demo-gripper' : i >= 10 ? 'demo-joint' : undefined;
      list.push({ id, label: title, partId, role: '机械臂', file: robot, fields, specification: target, grams });
      continue;
    }
    if (a.standalone) continue;
    const point = points.find(p => p.mount === i);
    if (!point) continue;
    const row: PartBinding = {
      id, label: title, role: '质量与惯量', file: main, fields: ['mass_balance'],
      grams: rounded(point.kg * 1000), centerMm: point.pos.map(rounded),
    };
    if (i === 18 || i === 19) {
      row.partId = i === 18 ? 'PLATE-LOWER' : 'PLATE-UPPER';
      const plate = i === 18 ? a.frame?.plates?.lower : a.frame?.plates?.upper;
      row.specification = plate ? (plate.mat ? '玻璃纤维板' : '碳纤维板') + ' · 加工后净质量' : '原机架简化板';
    } else if (i < 4) {
      Object.assign(row, {
        label: title.replace('动力组', '电机'), role: '电机', channel: i, file: 'engine/' + engine + '.xml',
        fields: ['velocityconstant', 'coilresistance', 'noloadcurrent', 'maxvolts'],
        specification: motor.model + ' · ' + bench.id, partId: motor.id,
      });
    } else if (i < 8) {
      const j = i - 4;
      Object.assign(row, {
        role: '电调', channel: j, specification: 'Tekko32 F4 45A · 静态油门曲线', partId: 'HB-45',
        fields: ['fcs/throttle-cmd-norm[' + j + ']', 'fcs/throttle-pos-norm[' + j + ']'],
      });
    } else if (i === 8) {
      Object.assign(row, { role: '供电', partId: 'TAA10K6SP25E5', file: 'engine/' + engine + '.xml', fields: ['maxvolts'],
        specification: 'Tattu Plus 6S · 恒压 ' + bench.voltage_V + ' V，未模拟放电' });
    } else if (i < 18) {
      const j = i - 14;
      Object.assign(row, {
        role: '螺旋桨', channel: j, sense: rotorSense[j], file: 'engine/' + prop + '.xml',
        fields: ['diameter', 'ixx', 'C_THRUST', 'C_POWER', 'CT_MACH', 'CP_MACH'],
        specification: bench.prop + ' · ' + diameter + ' × ' + pitch + ' in', partId: bench.prop,
      });
    }
    if (row.file === main) row.fields.push('workshop/parts/' + id + '/mass-g');
    list.push(row);
  }
  return list.concat(memberBindings(pieces, main, !a.standalone));
}
export function memberBindings(pieces: ReturnType<typeof layout>, main: string, quad = false) {
  const list: PartBinding[] = [];
  let tube = 0, sensor = 0;
  for (const { item, grams, massCenter } of pieces) {
    const id = 'member-' + item.id;
    const row: PartBinding = {
      id, label: label(item), role: '质量与惯量', file: main,
      fields: ['workshop/' + id + '/mass-g', 'mass_balance'],
      grams: rounded(grams), centerMm: massCenter.map(rounded),
    };
    if (item.kind === 'tube') {
      row.role = '结构与碰撞';
      row.partId = item.spec.tube;
      row.specification = item.spec.tube;
      row.fields.push('robot/collision/tube-' + tube++ + '/radius-m');
    } else if (item.kind === 'sensor') {
      row.role = '传感器参数';
      row.partId = sensorDef(item.device).id;
      row.specification = sensorDef(item.device).model + ' · 不生成观测';
      row.fields.push('workshop/sensor-' + sensor++ + '/id');
    } else if (item.kind === 'catalog') {
      row.role = '附加质量';
      row.partId = item.ref.part;
      row.specification = [item.ref.vendor, item.ref.model, item.ref.part].join(' · ');
    } else if (item.kind === 'fastener') {
      row.partId = item.partId;
      row.specification = item.params.head + ' · ' + item.params.material;
    } else if (item.kind === 'plate') {
      row.partId = item.plate.mat ? 'PLATE-GFRP' : 'PLATE-CFRP';
      row.specification = item.plate.mat ? '玻璃纤维板' : '碳纤维板';
    }
    else if (item.kind === 'clamp') row.partId = row.specification = item.material;
    if (!quad) {
      if (item.kind === 'tube') row.role = '固定结构件';
      row.fields = ['mass_balance', 'assembly.json → members[' + list.length + ']'];
    }
    list.push(row);
  }
  return list;
}
