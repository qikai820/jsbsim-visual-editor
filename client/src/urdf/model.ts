import { xmlLanguage } from '@codemirror/lang-xml';
import { Euler, Matrix4, Vector3 } from 'three';
import { uiText as tr } from '../i18n';

export type Changes = Record<string, string>;
export type Field = {
  id: string;
  label: string;
  unit: string;
  initial: string;
  count: number;
  positive: boolean;
  options?: string[];
};
export type Shape = {type: string; dimensions: Field[]; origin: Field[]};
export type Link = {name: string; inertia: Field[]; shapes: Shape[]};
export type Joint = {
  name: string; type: string; parent: string; child: string; index: number;
  origin: Field[]; axis?: Field; drive?: Field; lower?: Field; upper?: Field;
  fields: Field[];
};
export type Loop = {id: string; a: string; b: string; anchors: Field[]};
export type Robot = ReturnType<typeof parseUrdf>;
export type Pose = Record<string, number>;
export type Mutation =
  | {op:'add'; parent:string; name:string; type:string}
  | {op:'shape'; id:string; shape:string}
  | {op:'remove'; id:string}
  | {op:'parent'; id:string; parent:string}
  | {op:'loop'; a:string; b:string};

export function branch(robot:Robot, id:string) {
  const result = new Set([id]);
  for (const j of robot.joints) if (result.has(j.parent)) result.add(j.child);
  return result;
}
function escapeXml(raw:string) {
  return raw.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/'/g,'&apos;').replace(/</g,'&lt;');
}
export const value = (field: Field, edits: Changes) => edits[field.id] ?? field.initial;
export const numbers = (field: Field, edits: Changes) => value(field, edits).trim().split(/\s+/).map(Number);

function required(el: Element, key: string) {
  const v = el.getAttribute(key);
  if (!v?.trim()) throw Error(tr('缺少属性 {0}', 'Missing attribute {0}', el.tagName + '.' + key));
  return v;
}

function children(el: Element, tag: string) {
  return Array.from(el.children).filter(child => child.tagName === tag);
}

function one(el: Element, tag: string) {
  const found = children(el, tag);
  if (found.length !== 1) throw Error(tr('应有一个 {0} 元素', 'Expected one {0} element', tag));
  return found[0];
}

// DOM provides the semantic model. Lezer supplies exact source ranges so an
// attribute edit never reformats comments, declarations or vendor extensions.
export function parseUrdf(source: string) {
  if (/<!DOCTYPE\b/i.test(source)) throw Error(tr('不支持 DTD 声明', 'DTD declarations are unsupported'));
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  const root = doc.documentElement;
  if (root.tagName !== 'robot' || doc.querySelector('parsererror')) {
    throw Error(tr('需要有效的 URDF，根元素为 robot', 'Expected valid URDF with a robot root'));
  }
  const elements = Array.from(doc.getElementsByTagName('*'));
  const spans = new Map<Element, [number,number]>();
  let closingTag = -1;
  const tags = new Map<Element, {end: number; body: number; ranges: Map<string, [number, number]>}>();
  let index = 0;
  xmlLanguage.parser.parse(source).iterate({
    enter(ref) {
      if (ref.name !== 'OpenTag' && ref.name !== 'SelfClosingTag') return;
      const el = elements[index++];
      const tag = ref.node;
      const tagName = tag.getChild('TagName');
      if (!el || !tagName || el.tagName !== source.slice(tagName.from, tagName.to)) throw Error('URDF · XML tag mismatch');
      const ranges = new Map<string, [number, number]>();
      for (const attr of tag.getChildren('Attribute')) {
        const key = attr.getChild('AttributeName');
        const v = attr.getChild('AttributeValue');
        if (key && v) ranges.set(source.slice(key.from, key.to), [v.from + 1, v.to - 1]);
      }
      tags.set(el, {end: tag.lastChild!.from, body:tag.to, ranges});
      spans.set(el,[tag.from,tag.parent!.to]);
      if(el===root) closingTag=tag.parent!.getChild('CloseTag')?.from??-1;
    },
  });
  if (index !== elements.length) throw Error('URDF · XML element mismatch');

  const fields: Field[] = [];
  type Write = {start: number; end: number; format: (s: string) => string};
  const writes = new Map<string, Write>();
  function field(el: Element, key: string, label: string, unit = '', count = 1, positive = false,
                 fallback?: string, options?: string[]): Field {
    const initial = el.getAttribute(key) ?? fallback ?? required(el, key);
    const tag = tags.get(el)!;
    const range = tag.ranges.get(key);
    if (!range && el.hasAttribute(key)) throw Error('URDF · XML attribute mismatch');
    const id = String(fields.length);
    writes.set(id, range
      ? {start: range[0], end: range[1], format: s => s}
      : {start: tag.end, end: tag.end, format: s => ' ' + key + '="' + s + '"'});
    const input = {id, label, unit, initial, count, positive, options};
    fields.push(input);
    return input;
  }
  // A missing origin is an implicit zero. Materialize it only if edited.
  const implicit = new Map<Element,Field[]>();
  function origin(el: Element, center=false) {
    let target = children(el,'origin')[0];
    if (!target) {
      target = doc.createElement('origin');
      const pos = tags.get(el)!.body;
      tags.set(target,{end:pos,body:pos,ranges:new Map()});
    }
    const xyz = field(target,'xyz',center ? tr('质心','COM') : 'XYZ','m',3,false,'0 0 0');
    const items = center ? [xyz] : [xyz,field(target,'rpy','RPY','rad',3,false,'0 0 0')];
    if (!target.parentNode) implicit.set(target,items);
    return items;
  }

  const links = new Map<string,Link>();
  for (const el of children(root,'link')) {
    const name = required(el,'name');
    if (links.has(name)) throw Error(tr('连杆重名 {0}', 'Duplicate link {0}',name));
    const inertia: Field[] = [];
    const inertial = children(el,'inertial')[0];
    if (inertial) {
      const mass = one(inertial,'mass');
      inertia.push(field(mass,'value',tr('质量','Mass'),'kg',1,true));
      const tensor = one(inertial,'inertia');
      for (const k of ['ixx','iyy','izz']) inertia.push(field(tensor,k,k,'kg·m²',1,true));
      inertia.push(...origin(inertial,true));
    }
    const shapes = children(el,'collision').map(collision => {
      const shape = one(collision,'geometry').firstElementChild;
      if (!shape) throw Error(name + ' · missing geometry');
      const dimensions: Field[] = [];
      if (shape.tagName === 'box') dimensions.push(field(shape,'size',tr('长宽高','Size'),'m',3,true));
      if (shape.tagName === 'cylinder' || shape.tagName === 'sphere')
        dimensions.push(field(shape,'radius',tr('半径','Radius'),'m',1,true));
      if (shape.tagName === 'cylinder') dimensions.push(field(shape,'length',tr('长度','Length'),'m',1,true));
      return {type:shape.tagName, dimensions, origin: origin(collision)};
    });
    links.set(name, {name, inertia, shapes});
  }
  if (!links.size) throw Error(tr('URDF 缺少连杆','No links in URDF'));
  const incoming = new Map<string, Joint>();
  const names = new Set<string>();
  for (const el of children(root,'joint')) {
    const name = required(el,'name');
    const type = required(el,'type');
    const parent = required(one(el,'parent'),'link');
    const child = required(one(el,'child'),'link');
    if (!links.has(parent) || !links.has(child) || incoming.has(child) || names.has(name))
      throw Error(tr('检查父子连杆或重复关节 {0}', 'Unknown link, duplicate parent or joint {0}',name));
    if (!['fixed','continuous','revolute','prismatic'].includes(type))
      throw Error(tr('暂不支持关节类型 {0}','Unsupported joint type {0}',type));
    names.add(name);
    const j: Joint = {name,type,parent,child,index:-1,origin:origin(el),fields:[]};
    if (type !== 'fixed') {
      const slide = type === 'prismatic';
      const limit = children(el,'limit')[0];
      const axis = children(el,'axis')[0];
      if (axis) j.axis = field(axis,'xyz',tr('转轴 / 方向','Axis'),'',3);
      const choices = ['servo','passive'];
      if (type === 'continuous') choices.push('torque');
      j.drive = field(el,'drive',tr('驱动','Drive'),'',1,false,'servo',choices);
      j.fields.push(j.drive);
      if (j.axis) j.fields.push(j.axis);
      if (limit) {
        if (type !== 'continuous') {
          j.lower = field(limit,'lower',tr('下限','Lower'),slide?'m':'rad');
          j.upper = field(limit,'upper',tr('上限','Upper'),slide?'m':'rad');
          j.fields.push(j.lower,j.upper);
        }
        j.fields.push(field(limit,'velocity',tr('速度上限','Speed'),slide?'m/s':'rad/s',1,true),
          field(limit,'effort',tr('力 / 力矩','Effort'),slide?'N':'N·m',1,true));
      }
    }
    j.fields.push(...j.origin);
    incoming.set(child,j);
  }
  const roots = [...links.keys()].filter(key => !incoming.has(key));
  if (roots.length !== 1) throw Error(tr('URDF 需要唯一根连杆','Expected one root link'));
  // Mirror UrdfLoader.cpp's stable traversal, including out-of-order files.
  const reached = new Set(roots);
  const joints: Joint[] = [];
  let channel = 0;
  while (reached.size < links.size) {
    const before = reached.size;
    for (const j of incoming.values()) {
      if (!reached.has(j.parent) || reached.has(j.child)) continue;
      if (j.type !== 'fixed') j.index = channel++;
      joints.push(j);
      reached.add(j.child);
    }
    if (before === reached.size) throw Error(tr('关节树存在环或断开','Disconnected or cyclic joints'));
  }
  const loops: Loop[] = children(root,'loop').map((el,i) => {
    const a = required(el,'a'), b = required(el,'b');
    if (a === b || !incoming.has(a) || !incoming.has(b)) throw Error(tr('闭环端点无效','Invalid loop anchors'));
    let id = 'loop-' + i;
    while (links.has(id)) id = '_' + id;
    return {id,a,b,anchors:[field(el,'xyz_a',a,'m',3),field(el,'xyz_b',b,'m',3)]};
  });

  function serialize(edits: Changes) {
    const patches: {start:number;end:number;text:string}[] = [];
    const changes = {...edits};
    function formatted(id:string,raw:string) {
      const write = writes.get(id)!;
      return write.format(escapeXml(raw));
    }
    for (const [el,items] of implicit) {
      const attrs = items.filter(f=>changes[f.id]!==undefined);
      if (!attrs.length) continue;
      const start = tags.get(el)!.body;
      const text = '<origin'+attrs.map(f=>formatted(f.id,changes[f.id])).join('')+'/>';
      patches.push({start,end:start,text});
      for (const f of attrs) delete changes[f.id];
    }
    for (const [id,raw] of Object.entries(changes))
      patches.push({...writes.get(id)!,text:formatted(id,raw)});
    patches.sort((a,b)=>b.start-a.start);
    let xml = source;
    for (const p of patches) xml = xml.slice(0,p.start) + p.text + xml.slice(p.end);
    return xml;
  }
  // Topology commands run on the current serialized snapshot. Splice only the
  // affected elements so vendor tags, comments and numeric formatting survive.
  function mutate(change:Mutation): {xml:string; selected:string} {
    function insert(fragment:string) {
      const pos = closingTag;
      if (pos<0) throw Error('Missing robot closing tag');
      return source.slice(0,pos)+fragment+'\n'+source.slice(pos);
    }
    if(change.op==='shape'){
      const link=children(root,'link').find(l=>l.getAttribute('name')===change.id);
      const shape=link?.querySelector('collision > geometry')?.firstElementChild;
      const next=new Map([['box','<box size="0.04 0.04 0.04"/>'],['sphere','<sphere radius="0.02"/>'],['cylinder','<cylinder radius="0.02" length="0.04"/>']]).get(change.shape);
      if(!shape||!next)throw Error(tr('请选择有效碰撞体','Choose a valid collision shape'));
      const [start,end]=spans.get(shape)!;
      return {xml:source.slice(0,start)+next+source.slice(end),selected:change.id};
    }
    if (change.op==='add') {
      const {name,parent,type} = change;
      if (!links.has(parent) || !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name) ||
          links.has(name) || names.has(name+'_joint') || loops.some(l=>l.id===name))
        throw Error(tr('请使用不重复的字母、数字或下划线名称，不能以数字开头','Enter a unique link identifier'));
      if (!['fixed','revolute','continuous','prismatic'].includes(type)) throw Error('Invalid joint type');
      const range = type==='continuous' ? '' : type==='prismatic' ? ' lower="0" upper="0.1"' : ' lower="-1" upper="1"';
      const axis = type==='fixed' ? '' : '\n    <axis xyz="0 0 1"/>\n    <limit'+range+' effort="5" velocity="1"/>';
      // Initial 40 mm uniform cube, m=0.05 kg, I=m*a²/6.
      const fragment = [
        '  <link name="'+name+'">',
        '    <inertial><mass value="0.05"/><inertia ixx="0.0000133333" iyy="0.0000133333" izz="0.0000133333"/></inertial>',
        '    <collision><geometry><box size="0.04 0.04 0.04"/></geometry></collision>',
        '  </link>',
        '  <joint name="'+name+'_joint" type="'+type+'">',
        '    <parent link="'+escapeXml(parent)+'"/><child link="'+name+'"/>',
        '    <origin xyz="0 0 0.10" rpy="0 0 0"/>'+axis,
        '  </joint>',
      ].join('\n');
      return {xml:insert(fragment),selected:name};
    }
    if (change.op==='loop') {
      const {a,b} = change;
      if (a===b || !incoming.has(a) || !incoming.has(b) || loops.length>=8)
        throw Error(tr('需要两个不同的非根连杆，最多 8 处闭环','Choose two different non-root links, at most eight loops'));
      const frames = forward(robot,{}, {});
      const local = new Vector3().applyMatrix4(frames.get(a)!).applyMatrix4(frames.get(b)!.clone().invert());
      let selected = 'loop-'+loops.length;
      while (links.has(selected)) selected='_'+selected;
      return {xml:insert('  <loop a="'+escapeXml(a)+'" b="'+escapeXml(b)+'" xyz_a="0 0 0" xyz_b="'+
        local.toArray().join(' ')+'"/>'),selected};
    }
    const id = change.id;
    const joint = incoming.get(id);
    const cut = branch(robot,id);
    if (change.op==='parent') {
      if (!joint || cut.has(change.parent) || !links.has(change.parent))
        throw Error(tr('不能重连根节点，或将自身和后代设为父节点','Root or cyclic reparenting is invalid'));
      const j = children(root,'joint').find(el=>el.getAttribute('name')===joint.name)!;
      const [from,to] = tags.get(one(j,'parent'))!.ranges.get('link')!;
      return {xml:source.slice(0,from)+escapeXml(change.parent)+source.slice(to),selected:id};
    }
    if (!joint && !loops.some(l=>l.id===id)) throw Error(tr('不能删除根节点','Cannot delete the root'));
    const remove = [
      ...children(root,'link').filter(el=>cut.has(required(el,'name'))),
      ...children(root,'joint').filter(el=>cut.has(required(one(el,'child'),'link'))),
      ...children(root,'loop').filter((_,i)=>loops[i].id===id || cut.has(loops[i].a) || cut.has(loops[i].b)),
    ];
    let xml=source;
    for (const [start,end] of remove.map(el=>spans.get(el)!).sort((a,b)=>b[0]-a[0])) {
      const line = xml.lastIndexOf('\n',start-1)+1;
      const standalone = !xml.slice(line,start).trim() && /^\r?\n/.test(xml.slice(end));
      xml = standalone ? xml.slice(0,line)+xml.slice(end).replace(/^\r?\n/,'') : xml.slice(0,start)+xml.slice(end);
    }
    return {xml,selected:joint?.parent??roots[0]};
  }
  const robot = {name:required(root,'name'), root:roots[0], links, incoming, joints, loops, fields, channel, serialize,mutate};
  return robot;
}

export function transform(origin: Field[], edits: Changes) {
  const matrix = new Matrix4();
  if (origin.length) {
    const [roll,pitch,yaw] = numbers(origin[1],edits);
    matrix.makeRotationFromEuler(new Euler(roll,pitch,yaw,'ZYX'));
    matrix.setPosition(new Vector3().fromArray(numbers(origin[0],edits)));
  }
  return matrix;
}

// Poses stay in the source's forward/left/up frame until the rendering boundary.
export function forward(robot: Robot, edits: Changes, pose: Pose) {
  const frames = new Map([[robot.root,new Matrix4()]]);
  for (const j of robot.joints) {
    const matrix = frames.get(j.parent)!.clone().multiply(transform(j.origin,edits));
    const q = pose[j.child] ?? 0;
    if (j.index >= 0 && q) {
      const axis = j.axis ? new Vector3().fromArray(numbers(j.axis,edits)).normalize() : new Vector3(1,0,0);
      const motion = new Matrix4();
      if (j.type === 'prismatic') motion.makeTranslation(axis.multiplyScalar(q));
      else motion.makeRotationAxis(axis,q);
      matrix.multiply(motion);
    }
    frames.set(j.child,matrix);
  }
  return frames;
}

export function closureError(loop: Loop, frames: Map<string, Matrix4>, edits: Changes) {
  const [a,b] = loop.anchors.map((anchor,i) => new Vector3().fromArray(numbers(anchor,edits))
    .applyMatrix4(frames.get(i ? loop.b : loop.a)!));
  return a.distanceTo(b);
}

export function validate(robot: Robot, edits: Changes) {
  for (const f of robot.fields) {
    const raw = value(f,edits);
    if (f.options) {
      if (!f.options.includes(raw)) return tr('无效驱动方式','Invalid drive');
      continue;
    }
    const parts = raw.trim().split(/\s+/);
    if (parts.length !== f.count || parts.some(s => !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)
      || !Number.isFinite(+s) || (f.positive && +s <= 0))) {
      return f.label + ' · ' + tr('请输入 {0} 个有效数值','Enter {0} valid numbers', f.count)
        + (f.positive ? tr('，且必须大于 0',' greater than zero') : '');
    }
  }
  for (const j of robot.joints) {
    if (j.axis && numbers(j.axis,edits).every(n => n === 0)) return j.name + tr(' 关节轴不能为零',' · Zero axis');
    if (j.lower && j.upper && +value(j.lower,edits) >= +value(j.upper,edits))
      return j.name + tr(' 下限必须小于上限',' · Lower limit must be below upper limit');
  }
  return '';
}
