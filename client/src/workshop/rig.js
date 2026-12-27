import { boardGeometry, tubeGeometry } from './machining/geometry';
import { tubeJob } from './machining/jobs';
import { sensorSize } from './sensors';
import { resolveModel } from './parts/modelLibrary';
import { productMesh, productModelAvailable } from './parts/productPreview';
import { fastenerMesh } from './parts/fastenerMesh';
import { fromLegacy, worldPoses, quat, threeQ, plus, identity } from './construction';
import * as T from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { defaultFrame, clampShape } from './structure';
import { bodyAnchor, escPosition, wristAngle, offsetMm, forearmMm, motorPositions, rotorSense } from './assembly';
// All rig dimensions are mm. Both workshop views and telemetry use this same hierarchy.
export function workshopParts() {
  const pi = Math.PI,
    v = (...x) => new T.Vector3(...x);
  const group = (p, x = 0, y = 0, z = 0) => {
    let a = new T.Group();
    p.add(a);
    a.position.set(x, y, z);
    return a;
  };
  function mat(color, m = 0.45, rough = 0.36) {
    return new T.MeshStandardMaterial({ color, metalness: m, roughness: rough, envMapIntensity: 0.83 });
  }
  let black = mat(0x151c27),
    dark = mat(0x354052),
    slate = mat(0x506073),
    silver = mat(0xb4bfcc, 0.82, 0.26),
    white = mat(0xe5ecf4, 0.34),
    red = mat(0xf3361a, 0.28),
    orange = mat(0xff6411, 0.27),
    blue = mat(0x006ee7, 0.37),
    gold = mat(0xe68633, 0.65),
    tire = mat(0x121720, 0.08, 0.68),
    ice = mat(0x56c8ff, 0.1);
  let cf = document.createElement('canvas');
  cf.width = cf.height = 64;
  let ctx = cf.getContext('2d');
  for (let i = 0; i < 8; i++)
    for (let j = 0; j < 8; j++) {
      ctx.fillStyle = ['#242c34', '#343e48', '#2b333e', '#191e24'][(i + j) % 4];
      ctx.fillRect(i * 8, j * 8, 8, 8);
    }
  const map = new T.CanvasTexture(cf);
  map.wrapS = map.wrapT = T.RepeatWrapping;
  map.repeat.set(13, 13);
  map.colorSpace = T.SRGBColorSpace;
  let carbon = mat(0xffffff, 0.45, 0.36);
  carbon.map = map;
  function mesh(p, g, m, x = 0, y = 0, z = 0) {
    let a = new T.Mesh(g, m);
    p.add(a);
    a.position.set(x, y, z);
    return a;
  }
  const box = (p, m, x, y, z, w, h, d, b = 0) =>
    mesh(p, b ? new RoundedBoxGeometry(w, h, d, 2, b) : new T.BoxGeometry(w, h, d), m, x, y, z);
  const cyl = (p, m, x, y, z, r, h, rt = r, n = 36) =>
    mesh(p, new T.CylinderGeometry(rt, r, h, n), m, x, y, z);
  function rod(p, m, a, b, w) {
    let e = v(...a),
      f = v(...b),
      d = f.clone().sub(e),
      o = cyl(p, m, ...e.lerp(f, 0.5).toArray(), w, d.length());
    o.quaternion.setFromUnitVectors(v(0, 1, 0), d.normalize());
    return o;
  }
  function wire(p, m, pts, w) {
    mesh(p, new T.TubeGeometry(new T.CatmullRomCurve3(pts.map((q) => v(...q))), 22, w, 8), m);
  }
  function bolt(p, x, y, z, s = 2) {
    cyl(p, silver, x, y, z, s, 1.8, s, 8);
    cyl(p, black, x, y + 1, z, s * 0.45, 0.2, s * 0.45, 6);
  }
  let side = [-1, 1];
  function motor(p, on = false) {
    let b = group(p);
    for (let [y, rad, h, m] of [
      [1, 18, 4, black],
      [5, 22, 5, slate],
      [11, 19, 9, gold],
      [16, 22.5, 14, on ? blue : black],
      [16, 22.7, 2, on ? ice : orange],
      [24, 22, 3, dark],
      [26, 19, 2, black],
      [28, 10, 5, silver],
      [32, 4, 7, black],
    ])
      cyl(b, m, 0, y, 0, rad, h);
    for (let i = 0; i < 12; i++) {
      let g = group(b);
      g.rotation.y = (i * pi) / 6;
      box(g, black, 0, 9, 19, 3, 6, 3);
      box(g, gold, 0, 27, 14, 4, 1.4, 7, 0.6);
    }
    return b;
  }
  function prop(p) {
    let g = group(p);
    for (let i = 0; i < 2; i++) {
      let b = group(g);
      b.rotation.y = i * pi;
      let s = new T.Shape();
      s.moveTo(0, -6);
      s.bezierCurveTo(53, -7, 82, -23, 184, 1);
      s.quadraticCurveTo(192, 3, 190, 12);
      s.bezierCurveTo(100, 24, 69, 19, 0, 6);
      s.closePath();
      let k = mesh(
        b,
        new T.ExtrudeGeometry(s, {
          depth: 2.4,
          bevelEnabled: true,
          bevelSize: 0.8,
          bevelThickness: 0.6,
          bevelSegments: 2,
        }),
        carbon,
      );
      k.rotation.x = -1.43;
      for (let [x, w, m] of [
        [167, 5, orange],
        [176, 2, white],
      ])
        box(b, m, x, 2.3, -5, w, 4, 17).rotation.x = 0.14;
    }
    cyl(g, slate, 0, 3, 0, 12, 7);
    cyl(g, silver, 0, 9, 0, 6, 6, 5, 6);
    return g;
  }
  function battery(p) {
    let a = group(p);
    box(a, tire, 0, 0, 0, 84, 54, 145, 8);
    box(a, slate, 0, 27, 0, 67, 1, 125);
    for (let s of side) {
      box(a, black, 0, 0, s * 45, 89, 60, 18, 4);
      box(a, orange, 0, 30, s * 45, 45, 1, 11);
      for (let i = 0; i < 5; i++) box(a, dark, s * 42, i * 8 - 16, 0, 1, 3, 65);
    }
    box(a, black, 0, 28, 0, 67, 2, 48);
    for (let j = 0; j < 4; j++) box(a, white, 0, 29.1, j * 5 - 5, 43 - j * 3, 0.2, 2);
    return a;
  }
  function esc(p) {
    let a = group(p);
    box(a, black, 0, 0, 0, 24, 10, 50, 3);
    for (let i = -4; i < 5; i++) box(a, slate, 0, 5, i * 4, 22, 3, 2);
    for (let i = -1; i < 2; i++) rod(a, black, [i * 6, 0, 24], [i * 7, 0, 46], 2);
    for (let i of side) rod(a, i === 1 ? red : black, [i * 5, 0, -24], [i * 6, 0, -49], 2);
    return a;
  }
  function joint(p, rad = 1) {
    let a = group(p);
    a.scale.setScalar(rad);
    for (let s of side) {
      cyl(a, black, 0, 0, s * 18, 24, 16).rotation.x = pi / 2;
      cyl(a, orange, 0, 0, s * 25, 22, 4).rotation.x = pi / 2;
      cyl(a, dark, 0, 0, s * 28, 19, 4).rotation.x = pi / 2;
      cyl(a, silver, 0, 0, s * 30, 9, 2).rotation.x = pi / 2;
      for (let i = 0; i < 6; i++)
        cyl(a, silver, 14 * Math.sin((i * pi) / 3), 14 * Math.cos((i * pi) / 3), s * 30, 1.6, 2).rotation.x =
          pi / 2;
    }
    cyl(a, slate, 0, 0, 0, 20, 40).rotation.x = pi / 2;
    return a;
  }
  function gripper(p) {
    let g = group(p);
    box(g, black, 0, -15, 0, 69, 29, 35, 4);
    box(g, silver, 0, -19, 0, 71, 10, 36, 2);
    let fingers = [];
    for (let s of side) {
      let b = group(g, 23 * s, -30, 0);
      fingers.push(b);
      box(b, slate, 0, -6, 0, 16, 18, 31, 1.5);
      box(b, black, 0, -27, 0, 10, 45, 20, 2);
      box(b, tire, -4 * s, -44, 0, 10, 22, 24, 1);
      for (let i = 0; i < 4; i++) box(b, slate, -9 * s, -39 - i * 4, 0, 2, 2, 24);
    }
    return fingers;
  }
  function frame(p) {
    let a = group(p);
    for (let s of side) for (let t of side) rod(a, carbon, [0, 0, 0], [s * 120, 0, t * 120], 6);
    box(a, black, 0, 0, 0, 75, 16, 75, 4);
    for (let s of side) for (let t of side) cyl(a, slate, s * 120, 0, t * 120, 14, 7);
    return a;
  }
  return { pi, v, group, mat, black, dark, slate, silver, white, red, orange, blue, gold,
    tire, ice, carbon, mesh, box, cyl, rod, wire, bolt, side, motor, prop, battery, esc, joint, gripper, frame };
}

export function memberMeshes(root, kit = workshopParts()) {
  const { pi, v, group, mat, black, dark, slate, silver, white, red, orange, blue, gold,
    tire, ice, carbon, mesh, box, cyl, rod, wire, bolt, side } = kit;
  function hollow(parent, mat, outer, inner, length, start) {
    const shape = new T.Shape();
    if (typeof outer === 'number') shape.absarc(0, 0, outer / 2, 0, 2 * pi, false);
    else {
      const w = outer.width / 2,
        h = outer.height / 2;
      shape.moveTo(-w, -h);
      shape.lineTo(w, -h);
      shape.lineTo(w, h);
      shape.lineTo(-w, h);
      shape.closePath();
    }
    const hole = new T.Path();
    hole.absarc(0, 0, inner / 2, 0, 2 * pi, true);
    shape.holes.push(hole);
    return mesh(
      parent,
      new T.ExtrudeGeometry(shape, { depth: length, bevelEnabled: false, curveSegments: 24 }),
      mat,
      0,
      0,
      start,
    );
  }
  function tubeShape(parent, b, start = 0) {
    return hollow(
      parent,
      b.tube === 'CFRP-UD' ? carbon : silver,
      b.diameter,
      b.diameter - 2 * b.wall,
      b.length,
      start,
    );
  }
  const board = mat(0x176850, 0.35, 0.33),
    glass = mat(0x163553, 0.8, 0.11),
    lens = mat(0x107baa, 0.65, 0.14);
  function sensorMesh(parent, s) {
    const shell = group(parent);
    const [w, d, h] = sensorSize(s);
    if (s.device === 'lidar') {
      shell.scale.set(w / 65, h / 60, d / 65);
      box(shell, dark, 0, -16, 0, 65, 28, 65, 7);
      box(shell, black, 0, -4, 0, 64, 7, 64, 4);
      for (let k = -3; k <= 3; k++) box(shell, slate, 0, -20 + k * 2.3, 32.3, 43, 1.3, 1);
      for (const a of side) for (const b of side) cyl(shell, silver, 27 * a, -0.4, 27 * b, 2, 2, 2, 8);
      cyl(shell, glass, 0, 12, 0, 30, 26, 28);
      cyl(shell, lens, 0, 1, 0, 30.2, 2);
      cyl(shell, black, 0, 26, 0, 28.5, 5, 27);
      cyl(shell, slate, 0, 29, 0, 24, 2);
      box(shell, orange, 0, -12, -32, 23, 4, 1);
    } else if (s.device === 'camera') {
      shell.scale.set(w / 25, h / 24, d / 11.5);
      box(shell, board, 0, 0, 4.9, 25, 24, 1.7, 0.45);
      for (const a of side)
        for (const b of side) cyl(shell, gold, a * 10, b * 9, 4, 1.45, 0.5).rotation.x = Math.PI / 2;
      box(shell, black, 0, 0, 2, 11, 11, 4, 1.1);
      for (const [m, z, r, t] of [
        [dark, -1, 5.6, 3],
        [black, -3, 5, 2],
        [slate, -4.5, 4.5, 1.5],
        [glass, -5.3, 3.7, 0.8],
        [lens, -5.7, 2.1, 0.1],
      ])
        cyl(shell, m, 0, 0, z, r, t).rotation.x = Math.PI / 2;
      box(shell, white, 0, -9, 2.6, 15, 3, 3, 0.3);
      for (let j = -5; j <= 5; j++) box(shell, gold, j, -9, 1, 0.45, 2.4, 0.3);
    } else {
      shell.scale.set(w / 51, h / 18.5, d / 51);
      cyl(shell, black, 0, -5, 0, 25.5, 8.5);
      cyl(shell, orange, 0, -0.6, 0, 25.4, 1.5);
      cyl(shell, dark, 0, 3.8, 0, 25.5, 7.6, 23.8);
      cyl(shell, slate, 0, 8.2, 0, 20, 1.5);
      box(shell, ice, 0, 9, 3, 3, 0.5, 15);
      for (const a of side) box(shell, ice, a * 3, 9, -4, 3, 0.5, 10).rotation.y = (a * Math.PI) / 4;
      cyl(shell, white, 0, 9, 15, 1.7, 0.5);
    }
    return shell;
  }
  function clampMesh(parent, d, id, z = 0) {
    const size = clampShape(d);
    const clamp = group(parent, 0, 0, z);
    hollow(clamp, id === 'CLAMP-AL' ? slate : tire, size, d, size.depth, -size.depth / 2);
    box(
      clamp,
      id === 'CLAMP-AL' ? orange : dark,
      0,
      size.height / 2 + 0.5,
      0,
      size.width - 1,
      1,
      size.depth - 1,
    );
    clamp.userData.caps = side.map(sign => {
      const cap = group(clamp, sign * size.pitch / 2, size.height / 2 + 1, 0);
      bolt(cap, 0, 0, 0);
      return cap;
    });
    return clamp;
  }
  const laminate = mat(0xdab765, 0.08, 0.52);
  const plateMesh = (node, plate) => mesh(node, boardGeometry(plate), plate.mat ? laminate : carbon);
  const fastener = (node, params) => fastenerMesh(node, params, { steel: silver, dark, white, black });
  const members = new Map();
  function orient(node, position, rotation) {
    node.position.set(position[0], position[2], -position[1]);
    node.quaternion.copy(threeQ(quat(rotation)));
  }
  function releasePiece(node) {
    node.traverse(o => o.geometry?.dispose());
    // Catalog products own their materials. Workshop-kit materials are shared.
    const product=node.children.find(o=>o.name.startsWith('workshop-product-'));
    if (product) {
      const materials=new Set();
      product.traverse(o=>{if(o.material) materials.add(o.material)});
      materials.forEach(material=>material.dispose());
    }
  }
  function fitMembers(design, parent = root) {
    const world = worldPoses(design);
    for (const [id, node] of members)
      if (!world.has(id)) {
        releasePiece(node);
        node.removeFromParent();
        members.delete(id);
      }
    for (const item of design.items) {
      const { id } = item;
      let node = members.get(id);
      if (!node) {
        node = group(parent);
        members.set(id, node);
        node.name = 'workshop-piece-' + id;
        node.userData.piece = id;
      }
      if (node.parent !== parent) parent.add(node);
      const { position, rotation } = world.get(id);
      orient(node, position, rotation);
      const b = item.spec,
        signature =
          item.kind === 'catalog' ? JSON.stringify(item.ref)
          : item.kind === 'fastener' ? JSON.stringify(item.params)
          : item.kind === 'sensor'
            ? item.device + sensorSize(item).join('/')
            : item.kind === 'plate'
              ? JSON.stringify(item.plate)
              : b
                ? [b.tube, b.length, b.diameter, b.wall, item.slot, JSON.stringify(item.machining)].join('/')
                : item.material + item.diameter;
      if (signature === node.userData.signature) continue;
      releasePiece(node);
      node.clear();
      node.userData.signature = signature;
      if (item.kind === 'tube') {
        const tube = item.machining?.features.length
          ? mesh(node, tubeGeometry(tubeJob(b, item.machining)), b.tube === 'CFRP-UD' ? carbon : silver)
          : tubeShape(node, b, -b.length / 2);
        tube.name = item.slot !== undefined ? 'workshop-tube-' + item.slot : 'workshop-member-' + id;
        if (item.slot !== undefined)
          for (const x of side)
            wire(
              node,
              x === 1 ? red : black,
              [
                [x * 5, 0, b.length * 0.42],
                [x * 9, b.diameter / 2 + 1, b.length * 0.26],
                [x * 9, b.diameter / 2 + 1, 0],
                [x * 10, b.diameter / 2 + 2, -b.length * 0.36],
                [x * 6, b.diameter / 2 + 3, -b.length * 0.48],
              ],
              2.2,
            );
      } else if (item.kind === 'sensor') sensorMesh(node, item).name = 'workshop-' + item.device + '-' + id;
      else if (item.kind === 'catalog') {
        const part = resolveModel(item.ref);
        if (part && productModelAvailable(part)) node.add(productMesh(part));
        else {
          mesh(node, new T.OctahedronGeometry(10), orange).name = 'workshop-catalog-' + id;
          mesh(node, new T.TorusGeometry(12, 1.2, 6, 32), gold).rotation.x = Math.PI / 2;
        }
      }
      else if (item.kind === 'fastener') fastener(node, item.params).name = 'workshop-fastener-' + id;
      else if (item.kind === 'plate') plateMesh(node, item.plate).name = 'workshop-plate-' + id;
      else clampMesh(node, item.diameter, item.material);
    }
    // A real fastener replaces the decorative head at the same mounting point.
    for (const node of members.values())
      for (const cap of node.children[0]?.userData.caps ?? []) cap.visible = true;
    for (const item of design.items) {
      if (item.kind !== 'fastener' || !item.parent) continue;
      const caps = members.get(item.parent)?.children[0]?.userData.caps;
      if (!caps) continue;
      const [x, y, z] = item.position;
      for (const cap of caps)
        if (Math.hypot(cap.position.x - x, y, cap.position.y - z) < 0.01) cap.visible = false;
    }
  }
  return { members, fitMembers, orient, sensorMesh, clampMesh, plateMesh, tubeShape, fastener };
}

export function addVisualMembers(parent, items, scale, height = 0) {
  const group = new T.Group();
  group.name = 'workshop-additions';
  group.scale.setScalar(scale);
  group.position.y = height;
  parent.add(group);
  memberMeshes(group).fitMembers({items});
}

export function createWorkshopRig(sc) {
  const kit = workshopParts();
  const { pi, v, group, mat, black, dark, slate, silver, white, red, orange, blue, gold,
    tire, ice, carbon, mesh, box, cyl, rod, wire, bolt, side, motor, prop, battery, esc, joint, gripper, frame } = kit;
  const plane = group(sc),
    quad = group(plane),
    motors = [],
    props = [],
    rings = [],
    propAxes = [],
    escs = [];
  const defaults = defaultFrame();
  const { members, fitMembers, orient, sensorMesh, clampMesh, plateMesh, tubeShape, fastener } = memberMeshes(quad, kit);
  for (let s of side)
    for (let t of side) {
      const controller = group(quad);
      escs.push(controller);
      esc(controller);
      let a = group(quad, offsetMm * s, 13, offsetMm * t);
      let mo = motor(a, s == 1 && t == 1);
      motors.push(mo);
      const shaft = group(a, 0, 32, 0);
      propAxes.push(shaft);
      let k = group(shaft);
      k.scale.z = rotorSense[props.length];
      k.rotation.y = [0.39, 1.65, 2.45, 0.31][props.length];
      let pr = prop(k);
      props.push(pr);
      let ring = mesh(
        a,
        new T.RingGeometry(33, 35, 64),
        new T.MeshBasicMaterial({ color: 0x087aff, side: T.DoubleSide }),
        0,
        2,
        0,
      );
      ring.rotation.x = -pi / 2;
      rings.push(ring);
    }
  const bodyNodes = Array.from({ length: 21 }, () => group(quad));
  for (let i = 0; i < 2; i++) {
    box(bodyNodes[i], carbon, 0, 0, 0, 184, 8, 198, 4);
    const module = bodyNodes[i + 2],
      s = i ? 1 : -1;
    box(module, dark, 0, 0, 0, 133, 29, 13, 4);
    for (let j = -4; j <= 4; j++) box(module, tire, j * 10, 0, 7 * s, 5, 18, 3, 1);
    for (let t of side) box(module, orange, 66 * t, 0, 5 * s, 17, 17, 11, 2);
    const rail = bodyNodes[i + 4];
    box(rail, white, 0, 0, 0, 31, 25, 143, 5);
    for (let j = 0; j < 5; j++) box(rail, black, 0, 13, j * 11 - 32, 19, 1, 5);
  }
  for (let i = 0; i < 8; i++) {
    const k = bodyNodes[9 + i];
    box(k, slate, 0, 0, 0, 28, 9, 23, 2);
    bolt(k, 0, 6, 0, 3.5);
    if (i >= 4) cyl(k, silver, 0, -24, 0, 4, 44);
  }
  for (let i = 0; i < 4; i++) {
    const a = bodyNodes[17 + i];
    cyl(a, black, 0, 0, 0, 30, 10);
    cyl(a, slate, 0, 6, 0, 27, 4);
  }
  const pack = group(quad, 0, 58, 0);
  battery(pack);
  wire(
    bodyNodes[8],
    red,
    [
      [21, 14, -17],
      [18, 11, 13],
      [-10, -12, 32],
      [-50, -21, -4],
    ],
    3,
  );
  wire(
    bodyNodes[8],
    black,
    [
      [34, 14, -17],
      [34, 0, 20],
      [-7, -16, 27],
      [-47, -25, -4],
    ],
    3,
  );
  box(bodyNodes[6], orange, 0, 0, 0, 29, 16, 13, 2);
  cyl(bodyNodes[7], black, 0, 0, 0, 4, 112);
  cyl(bodyNodes[7], black, 0, 58, 0, 26, 10);
  cyl(bodyNodes[7], white, 0, 65, 0, 25, 7, 21);
  const arm = group(plane, 0, -29, 10);
  box(arm, black, 0, -6, 0, 102, 12, 100, 4);
  cyl(arm, silver, 0, -16, 0, 42, 10);
  cyl(arm, orange, 0, -24, 0, 36, 9);
  cyl(arm, black, 0, -35, 0, 35, 15);
  let swivel = group(arm, 0, -44);
  box(swivel, white, 0, -17, 0, 51, 46, 46, 7);
  let upper;
  let shoulder = group(swivel, 0, -34),
    elbow = group(shoulder, 0, -150),
    wrist = group(elbow, 0, -forearmMm);
  for (let [a, len, f] of [
    [shoulder, 150, 1],
    [elbow, forearmMm, 0.84],
  ]) {
    let q = group(a);
    if (a === shoulder) upper = q;
    q.scale.set(f, 1, f);
    box(q, white, 0, -len / 2, 0, 41, len - 11, 38, 11);
    for (let s of side) {
      box(q, slate, 0, -len / 2, 19 * s, 17, len - 63, 3, 1.5);
      box(q, orange, 0, -len / 2 - 7, 21 * s, 6, len - 97, 2, 1);
      wire(
        q,
        black,
        [
          [s * 14, -7, 0],
          [s * 24, -28, 0],
          [s * 23, -len + 24, 0],
          [s * 16, -len + 8, 0],
        ],
        3,
      );
    }
    joint(a, f);
  }
  joint(wrist, 0.74);
  box(wrist, white, 0, -21, 0, 27, 36, 27, 5);
  cyl(wrist, orange, 0, -35, 0, 18, 6);
  let fingers = gripper(group(wrist, 0, -39));
  let base = group(sc, 0, -18, 0);
  cyl(base, dark, 0, 7, 0, 85, 14);
  cyl(base, slate, 0, 15, 0, 69, 6);
  for (let i = 0; i < 8; i++) bolt(base, 75 * Math.sin((i * pi) / 4), 14, 75 * Math.cos((i * pi) / 4), 4);

  function articulate(yaw, pitch, bend, leftMm, rightMm, standalone) {
    [yaw, pitch, bend, wristAngle(standalone)].forEach((angle, i) => {
      const n = mounts[10 + i];
      n.quaternion.copy(n.userData.rest);
      if (i === 0) n.rotateY(angle);
      else n.rotateZ(angle);
    });
    fingers[0].position.x = -leftMm - 9;
    fingers[1].position.x = rightMm + 9;
  }
  function resizeArm(mm) {
    upper.scale.y = mm / 150;
    elbow.position.y = -mm;
  }
  function resizeProps(inches) {
    for (const p of props) p.scale.setScalar(inches / 15);
    // The two smaller 6S combinations use the 41.8 mm MN3508 housing.
    // Keep the common shaft datum at 32 mm for the installed adapter.
    const ratio = inches < 15 ? 41.8 / 44.7 : 1;
    for (const m of motors) m.scale.set(ratio, 1, ratio);
  }
  function mount(standalone) {
    quad.visible = !standalone;
    base.visible = standalone;
    plane.rotation.z = standalone ? pi : 0;
    plane.rotation.y = standalone ? pi : 0;
    plane.position.y = standalone ? -29 : 0;
  }
  const mounts = [
    ...motors.map((m) => m.parent),
    ...escs,
    pack,
    arm,
    swivel,
    shoulder,
    elbow,
    wrist,
    ...propAxes,
    ...bodyNodes,
  ];
  mounts.forEach((node, index) => (node.name = 'workshop-mount-' + index));
  fingers.forEach((node, index) => (node.name = 'workshop-finger-' + index));
  function place(offsets, mm, standalone, frame = defaults, gear, design) {
    const state = design ?? fromLegacy(gear, frame, offsets);
    if (!standalone || state.bench) fitMembers(state, standalone ? sc : quad);
    else if (members.size) fitMembers({items:[]});
    for (const [index, plate] of [state.plates?.lower, state.plates?.upper].entries()) {
      const node = bodyNodes[index],
        signature = JSON.stringify(plate);
      if (signature === node.userData.plate) continue;
      node.userData.plate = signature;
      node.children[0].geometry.dispose();
      node.clear();
      if (plate) plateMesh(node, plate);
      else box(node, carbon, 0, 0, 0, 184, 8, 198, 4);
    }
    const poses = state.poses;
    const positions = motorPositions(offsets, frame);
    positions.forEach((pos, i) => {
      orient(mounts[i], pos, poses[i].rotation);
      const prop = poses[14 + i];
      orient(propAxes[i], plus([0, 0, 32], prop.position), prop.rotation);
      orient(escs[i], escPosition(i, offsets, frame[i]), poses[4 + i].rotation);
      escs[i].rotateY(([135, 45, -135, -45][i] * pi) / 180);
    });
    bodyNodes.forEach((node, i) =>
      orient(
        node,
        plus(bodyAnchor(18 + i, offsets, frame, state), poses[18 + i].position),
        poses[18 + i].rotation,
      ),
    );
    for (let i = 8; i <= 13; i++) {
      const n = mounts[i];
      n.quaternion.copy(threeQ(quat(poses[i].rotation)));
      if (i > 9) n.userData.rest = n.quaternion.clone();
    }
    const d = offsets[8];
    pack.position.set(d[0], 58 + d[2], -d[1]);
    const [x, y, z] = offsets[9];
    if (standalone) arm.position.set(x, -29 - z, y);
    else arm.position.set(x, -29 + z, 10 - y);
    [-44, -34, -mm, -forearmMm].forEach((height, i) => {
      const [dx, dy, dz] = offsets[10 + i];
      mounts[10 + i].position.set(dx, height + dz, -dy);
    });
  }
  place(
    Array.from({ length: 14 }, () => [0, 0, 0]),
    150,
    false,
  );
  return {
    mounts,
    members,
    fastener,
    sensorMesh,
    clampMesh,
    plateMesh,
    tubeShape,
    place,
    articulate,
    resizeArm,
    resizeProps,
    mount,
    group,
    mat,
    black,
    dark,
    slate,
    silver,
    white,
    red,
    orange,
    blue,
    gold,
    tire,
    ice,
    mesh,
    box,
    cyl,
    rod,
    wire,
    bolt,
    side,
    motor,
    prop,
    battery,
    esc,
    joint,
    gripper,
    frame,
    plane,
    quad,
    motors,
    props,
    rings,
    arm,
    swivel,
    shoulder,
    elbow,
    wrist,
    upper,
    fingers,
    base,
  };
}
