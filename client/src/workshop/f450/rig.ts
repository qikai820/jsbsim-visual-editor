import { Group, Mesh, CircleGeometry, RingGeometry, MeshBasicMaterial, DoubleSide, type Material, type Texture } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { workshopParts } from '../rig';
import { model } from './assembly';

// Keep movable link frames separate. Batch only permanently fixed workshop parts.
function batch(root: Group) {
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert();
  const groups = new Map<Material, Mesh[]>();
  root.traverse(o => {
    if (!(o instanceof Mesh)) return;
    if (!groups.has(o.material)) groups.set(o.material, []);
    groups.get(o.material)!.push(o);
  });
  root.clear();
  for (const [mat, meshes] of groups) {
    const shapes = meshes.map(m => {
      const shape = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      shape.applyMatrix4(inverse.clone().multiply(m.matrixWorld));
      m.geometry.dispose();
      return shape;
    });
    const combined = new Mesh(mergeGeometries(shapes), mat);
    shapes.forEach(s => s.dispose());
    combined.castShadow = combined.receiveShadow = true;
    root.add(combined);
  }
}

export function createF450(id: string) {
  const { group, box, cyl, rod, wire, bolt, battery, motor, esc, prop, carbon,
    tire, dark, black, slate, white, red, silver, orange, gold } = workshopParts();
  const root = new Group();
  root.name = 'workshop-f450-' + id;
  const deck = group(root), gear = group(root);
  const side = [-1, 1];
  // Workshop builds in mm, right/up/aft. The outer transform is the FDM body origin.
  const rotors = model.rotors.map(({frd, sense, diameter_m}, i) => {
    const [x,y,z] = frd.map(v => v * 1000);
    const boom = group(deck);
    boom.rotation.y = Math.atan2(y, -x);
    const r = Math.hypot(x,y), color = x > 0 ? red : white;
    for (const s of side) {
      rod(boom, color, [s*19, -20, 45], [s*11, -5, r], 4.4);
      rod(boom, color, [s*19, 3, 45], [s*11, -5, r], 3.6);
      for (let j=0; j<6; j++) {
        const point = (k: number) => [s*(19-k*1.25), -8+k*1.3+(k%2 ? 1 : -1)*(11-k*1.5), 46+k*(r-46)/6];
        rod(boom, color, point(j), point(j+1), 2.9);
      }
      bolt(boom, s*17, 5, 55);
      wire(boom, s===1 ? red : tire, [[s*6,0,48],[s*6,8,91],[s*6,6,147],[s*6,0,r]], 1.7);
    }
    const controller = esc(boom);
    controller.position.set(0,5,123);
    controller.scale.setScalar(.76);
    cyl(boom,color,0,-5,r,20,7);
    const bell = motor(boom);
    bell.scale.setScalar(.72);
    bell.position.set(0,-z-26,r);
    const hub = group(root, y, -z, -x);
    hub.name = 'F450_PX4/M' + (i+1);
    const blades = prop(hub), radius = diameter_m * 500;
    blades.scale.setScalar(radius / 190);
    batch(blades);
    blades.scale.z *= sense;
    const blur = new Mesh(new CircleGeometry(radius, 64), new MeshBasicMaterial({
      color: 0x405368, transparent: true, opacity: .21, side: DoubleSide, depthWrite: false
    }));
    blur.rotation.x = -Math.PI/2;
    blur.add(new Mesh(new RingGeometry(radius*.88,radius*.91,64), new MeshBasicMaterial({
      color:0xff913a,transparent:true,opacity:.36,side:DoubleSide,depthWrite:false
    })));
    cyl(hub,silver,0,4,0,4,7,3,8);
    hub.add(blur);
    return {hub, blades, blur, sense};
  });
  for (const y of [3, -22]) box(deck, carbon, 0, y, 0, 139, 4, 162, 2);
  for (const s of side) for (const t of side) {
    cyl(deck, gold, s*59, -10, t*69, 3.5, 24);
    bolt(deck, s*59, 6, t*69, 3);
  }
  const pack = battery(deck);
  pack.scale.setScalar(.82);
  pack.position.y = 30;
  for (const s of side) {
    wire(deck, s > 0 ? red : black, [[s*15, 29, 52], [s*18, 19, 88], [s*25, -10, 78]], 3);
    box(deck, dark, s*52, 13, 15, 20, 15, 53, 3);
    box(deck, white, s*52, 21, 15, 12, 1, 27);
    box(deck, red, s*43, 7, -67, 24, 4, 13, 2);
  }
  cyl(deck, dark, 0, 31, -69, 3, 52);
  cyl(deck, black, 0, 60, -69, 18, 8);
  cyl(deck, white, 0, 65, -69, 17, 5, 14);
  batch(deck);

  for (const skid of model.skids) {
    const y = skid.y1*1000, h = -skid.z1*1000;
    rod(gear, carbon, [y,h,-skid.x1*1000], [y,h,-skid.x2*1000], skid.radius*1000);
    for (const s of side) {
      const x = s*107;
      rod(gear, carbon, [y*.4,-18,s*57], [y,h,x], 6);
      rod(gear, slate, [y*.4,-18,s*49], [y*.52,-69,s*65], 8);
      rod(gear, orange, [y,h,x-11], [y,h,x+11], 10.1);
      rod(gear, silver, [y,h,x-14], [y,h,x-11], 10.1);
    }
  }
  batch(gear);
  const mount = group(root);
  mount.name = 'scene-hoverarm-' + id;
  const links: Record<string, Group> = {mount};
  for (const joint of model.sliders) {
    const node = group(links[joint.parent]);
    node.name = 'scene-hoverarm-' + joint.child + '-' + id;
    links[joint.child] = node;
  }
  // URDF positive z points up. No zero-pose offsets are baked into the meshes.
  for (const [name, link] of Object.entries(model.links)) {
    const shell = group(links[name]);
    const [d,w,h] = link.size.map(a => a*1000);
    if (name === 'front' || name === 'rear') {
      const s = name === 'front' ? -1 : 1;
      box(shell,orange,0,0,1.5*s,w,h,d-3,1);
      box(shell,tire,0,0,-s*(d/2-1.5),w,h,3,.8);
      box(shell,slate,0,h/2-5,s*2,w+2,9,d,1);
    } else {
      box(shell, dark, 0,0,0,w,h,d,2);
      for (const s of side) {
        box(shell, silver, s*w/2, 0,0, 1,h*.62,d*.94);
        box(shell, black, s*(w/2+.6), 0,0, .6,h*.29,d*.72);
        for (const t of side) bolt(shell,s*w*.35,h/2,t*d*.4);
      }
    }
    batch(shell);
  }
  const clamp = group(mount);
  cyl(clamp, carbon, 0, 38, 0, 21, 76);
  cyl(clamp, silver, 0, 70, 0, 26, 7);
  cyl(clamp, slate, 0,-66,0,20,86);
  cyl(clamp, orange,0,-102,0,21,10);
  cyl(clamp, black,0,-111,0,17,8);
  batch(clamp);
  const piston = cyl(mount,silver,0,0,0,11,1);
  piston.castShadow = true;
  cyl(links.palm,slate,0,12,0,15,8);
  root.scale.setScalar(.001);

  function pose(enabled: boolean, offset: number[] = model.mount, joints: number[] = []) {
    gear.visible = mount.visible = enabled;
    mount.position.set(offset[1]*1000, -offset[2]*1000, -offset[0]*1000);
    model.sliders.forEach(({child, origin, axis}, i) => {
      const [x,y,z] = origin.map((v, k) => 1000*(v + axis[k]*(joints[i] ?? 0)));
      links[child].position.set(y,z,-x);
    });
    const length = -links.palm.position.y;
    piston.position.y = -length/2;
    piston.scale.y = length;
  }
  function spin(rpm: (number|null)[], dt: number, phase?: number[]) {
    rotors.forEach(({hub,blades,blur,sense}, i) => {
      const speed = rpm[i] ?? 0;
      hub.rotation.y = phase ? sense * phase[i] : hub.rotation.y + sense * speed * Math.PI / 30 * dt;
      blur.visible = speed > 900;
      blades.visible = speed < 2100;
    });
  }
  function dispose() {
    const materials = new Set<Material & {map?: Texture}>();
    root.traverse(o => {
      if (o instanceof Mesh) { o.geometry.dispose(); materials.add(o.material); }
    });
    for (const m of materials) { m.map?.dispose(); m.dispose(); }
  }
  pose(false);
  spin([],0);
  return {root, pose, spin, dispose, links, piston};
}
