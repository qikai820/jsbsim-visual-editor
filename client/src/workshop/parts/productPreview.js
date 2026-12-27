import { motorSize, motorModel, propSize, propModel } from './propulsionPreview.js';
import { fastenerMesh } from './fastenerMesh';
import { isFastenerPart } from '../fasteners';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

function dimensions(part) {
  const text = part.parameters.dimensions_mm;
  const values = typeof text === 'string' ? text.match(/\d+(?:\.\d+)?/g)?.map(Number) : [];
  const size = part.kind === 'servo' ? 3 : part.kind === 'joint' && part.id === 'GO-M8010-6' ? 3 : 2;
  return values?.length === size && values.every((value) => value > 0 && value < 1000) ? values : null;
}

export function productModelAvailable(part) {
  if (isFastenerPart(part)) return true;
  if (part.kind === 'motor') return Boolean(motorSize(part));
  if (part.kind === 'prop') return Boolean(propSize(part));
  if (part.kind === 'hub_motor')
    return part.vendor === '本末科技' && typeof part.parameters.tire_included === 'boolean' && Boolean(dimensions(part));
  if (!['CubeMars', 'MyActuator', '宇树', 'Hitec', 'Futaba', 'Savöx', 'Waveshare'].includes(part.vendor))
    return false;
  if (!['joint', 'servo'].includes(part.kind)) return false;
  return Boolean(dimensions(part));
}

function tools(group) {
  const paint = (color, metalness = 0.08) =>
    new THREE.MeshStandardMaterial({ color, metalness, roughness: 0.48 });
  const black = paint(0x202428);
  const steel = paint(0xafbac5, 0.62);
  const darkMetal = paint(0x464b50, 0.46);
  const blue = paint(0x0d3b7d, 0.35);
  const gold = paint(0xc58854, 0.55);
  const place = (geometry, material, x, y, z) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    group.add(mesh);
    return mesh;
  };
  const box = (x, y, z, width, height, depth, material, radius = 1) =>
    place(new RoundedBoxGeometry(width, height, depth, 2, radius), material, x, y, z);
  const disk = (x, y, z, radius, height, material, segments = 48) =>
    place(new THREE.CylinderGeometry(radius, radius, height, segments), material, x, y, z);
  const ring = (x, y, z, radius, inner, height, material, holes = []) => {
    const shape = new THREE.Shape();
    shape.absarc(0, 0, radius, 0, 2 * Math.PI);
    for (const [hx, hz, r] of [[0, 0, inner], ...holes]) {
      if (r <= 0) continue;
      const hole = new THREE.Path();
      hole.absarc(hx, hz, r, 0, 2 * Math.PI, true);
      shape.holes.push(hole);
    }
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth: height,
      bevelEnabled: false,
      curveSegments: 40,
    });
    geometry.translate(0, 0, -height / 2);
    const mesh = place(geometry, material, x, y, z);
    mesh.rotation.x = -Math.PI / 2;
    return mesh;
  };
  const wire = (points, material, diameter) => {
    const curve = new THREE.CatmullRomCurve3(points.map((v) => new THREE.Vector3(...v)));
    return place(new THREE.TubeGeometry(curve, 20, diameter / 2, 8), material, 0, 0, 0);
  };
  return { box, disk, ring, wire, paint, black, steel, darkMetal, blue, gold, place };
}

function jointModel(group, part, size) {
  const { box, disk, ring, black, steel, darkMetal, blue, gold } = tools(group);
  const unitree = part.id === 'GO-M8010-6';
  const myactuator = part.vendor === 'MyActuator';
  const diameter = unitree ? 82 : size[0];
  const height = size.at(-1);
  const radius = diameter / 2;
  const face = height / 2;
  const hollow = Number(part.parameters.hollow_shaft_mm) / 2 || 0;
  const shell = unitree ? steel : black;
  const flange = unitree ? blue : myactuator ? steel : darkMetal;
  if (unitree) {
    for (const side of [-1, 1]) {
      box((side * (size[0] - 17)) / 2, -face + 4, 0, 17, 8, 48, steel, 3);
    }
    box(0, -face + 6, -radius + 9.5, 64, 12, size[1] - diameter + 19, black, 3);
  }
  ring(0, -1, 0, radius - 1.1, hollow, height - 8, shell);
  ring(0, -face + 4, 0, radius, hollow, 8, darkMetal);
  ring(0, face - 5.6, 0, radius, hollow, 4, shell);
  const boltCircle = (n, r, hole) =>
    Array.from({ length: n }, (_, i) => {
      const ang = (i * 2 * Math.PI) / n + Math.PI / n;
      return [Math.cos(ang) * r, Math.sin(ang) * r, hole];
    });
  ring(0, face - 2.8, 0, radius * 0.78, hollow, 2.2, flange, boltCircle(6, radius * 0.67, radius * 0.034));
  ring(
    0,
    face - 1,
    0,
    radius * 0.49,
    hollow || radius * 0.1,
    2,
    unitree ? blue : steel,
    boltCircle(6, radius * 0.35, radius * 0.04),
  );
  for (const [x, z] of boltCircle(6, radius * 0.9, 0)) {
    disk(x, face - 3.1, z, radius * 0.036, 1.4, steel, 12);
  }
  box(-radius + 5, -face + 5, 3, 10, 8, radius * 0.45, black);
  for (const offset of [-1, 1]) {
    box(-radius + 3.7, -face + 5, 3 + offset * radius * 0.11, 2.6, 3, 2.4, gold);
  }
}

function hubMotorModel(group, part, [diameter, width]) {
  const { disk, ring, box, paint, black, steel, darkMetal } = tools(group);
  const radius = diameter / 2;
  const withTire = part.parameters.tire_included;
  const fineTread = /^M1505/.test(part.model);
  const lugTread = /^M0603/.test(part.model);
  const silverFace = /^M0603A_111$|^M1503/.test(part.model);
  const faceRadius = radius * (withTire ? (fineTread ? 0.88 : 0.77) : 0.97);
  const face = width / 2;
  const shell = withTire || /^M1502/.test(part.model) ? darkMetal : steel;
  const flange = silverFace ? steel : black;
  disk(0, 0, 0, faceRadius, width * 0.9, shell, 72);
  for (const side of [-1, 1]) {
    disk(0, side * width * 0.465, 0, faceRadius * 0.98, width * 0.06, flange, 72);
    ring(0, side * width * 0.49, 0, faceRadius * 0.91, faceRadius * 0.86, width * 0.02, shell);
  }
  if (fineTread) {
    const facePanel = paint(0x3b3e42, 0.26);
    for (let i = 0; i < 8; i++) {
      const angle = i * Math.PI / 4;
      const panel = box(Math.cos(angle) * faceRadius * 0.53, face - width * 0.01,
        Math.sin(angle) * faceRadius * 0.53, faceRadius * 0.56, width * 0.02,
        faceRadius * 0.16, facePanel, width * 0.009);
      panel.rotation.y = -angle;
    }
  }
  const raisedHub = /^M060[12]C|^M0701/.test(part.model);
  const hubRadius = faceRadius * (raisedHub ? 0.26 : 0.095);
  disk(0, face * 0.88, 0, hubRadius, width * 0.12, raisedHub ? darkMetal : steel);
  if (raisedHub || silverFace) {
    const boltRadius = faceRadius * (silverFace ? 0.53 : 0.18);
    for (let i = 0; i < 3; i++) {
      const angle = i * 2 * Math.PI / 3;
      disk(Math.cos(angle) * boltRadius, face - width * 0.007, Math.sin(angle) * boltRadius,
        faceRadius * 0.05, width * 0.014, black, 16);
    }
  }
  if (!withTire) return;

  const rubber = paint(0x232425);
  const tireRadius = radius * (lugTread ? 0.94 : fineTread ? 0.985 : 1);
  ring(0, 0, 0, tireRadius, faceRadius * 0.97, width * 0.91, rubber);
  const count = fineTread ? 60 : lugTread ? 24 : 32;
  for (let i = 0; i < count; i++) {
    const angle = i * 2 * Math.PI / count;
    if (fineTread || lugTread) {
      const depth = radius - tireRadius;
      const lug = box(Math.cos(angle) * tireRadius, 0, Math.sin(angle) * tireRadius,
        2 * depth, width * (lugTread ? 0.74 : 0.83), radius * Math.PI / count, rubber, depth * 0.5);
      lug.rotation.order = 'YXZ';
      lug.rotation.set(fineTread ? 0.28 : 0, -angle, 0);
    } else {
      const vent = radius * 0.9;
      for (const side of [-1, 1]) {
        disk(Math.cos(angle) * vent, side * width * 0.456, Math.sin(angle) * vent,
          radius * 0.036, width * 0.006, black, 12);
      }
    }
  }
}

function servoModel(group, part, size) {
  const { box, disk, ring, wire, paint, black, steel, darkMetal, gold, place } = tools(group);
  const [length, depth, height] = size;
  const top = height / 2;
  const finned = /^D95|^SC-/.test(part.model);
  const shaftX = (length - depth) * 0.32;
  box(0, -height * 0.1, 0, length, height * 0.8, depth, black, 1.3);
  box(0, top - height * 0.16, 0, length, height * 0.32, depth, black, 1.5);
  box(0, -height * 0.02, 0, length + 0.15, height * 0.47, depth + 0.12, finned ? darkMetal : black, 1);
  if (finned) {
    for (const side of [-1, 1]) {
      for (let row = -4; row <= 4; row++) {
        box(0, row * height * 0.049, (side * depth) / 2, length * 0.91, 0.42, 1, steel, 0.12);
      }
    }
  }
  const span = Number(part.parameters.width_over_tabs_mm) || length + depth * 0.56;
  const ear = (span - length) / 2;
  const tabY = top - height * 0.28;
  const tabThickness = height / 17;
  for (const side of [-1, 1]) {
    const shape = new THREE.Shape();
    shape.moveTo(-ear / 2, -depth / 2);
    shape.lineTo(ear / 2, -depth / 2);
    shape.lineTo(ear / 2, depth / 2);
    shape.lineTo(-ear / 2, depth / 2);
    shape.closePath();
    for (const offset of [-1, 1]) {
      const hole = new THREE.Path();
      hole.absarc(0, offset * depth * 0.31, Math.min(ear * 0.31, 1.5), 0, 2 * Math.PI, true);
      shape.holes.push(hole);
    }
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth: tabThickness,
      bevelEnabled: false,
      curveSegments: 16,
    });
    const tab = place(geometry, black, (side * (length + ear)) / 2, tabY, 0);
    tab.rotation.x = -Math.PI / 2;
  }
  disk(shaftX, top + depth * 0.052, 0, depth * 0.245, depth * 0.104, black);
  ring(
    shaftX,
    top + depth * 0.205,
    0,
    Number(part.parameters.spline_mm) / 2 || depth * 0.14,
    depth * 0.054,
    depth * 0.19,
    finned ? steel : gold,
  );
  for (const [i, color] of [0x30231b, 0xb94135, 0xe29c47].entries()) {
    const z = (i - 1) * depth * 0.05;
    wire(
      [
        [-length * 0.49, -height * 0.31, z],
        [-length * 0.64, -height * 0.32, z],
        [-length * 0.77, -height * 0.43, z + 2],
        [-length * 0.82, -height * 0.45, z + 6],
      ],
      paint(color),
      depth * 0.038,
    );
  }
}

// Millimetre geometry, centered on the installation datum. Both catalog and
// placed instances use this factory. Camera setup is strictly preview-only.
export function productMesh(part) {
  const group = new THREE.Group();
  if (isFastenerPart(part)) {
    const { steel, black, darkMetal, paint } = tools(group);
    fastenerMesh(group, part.parameters, { steel, black, dark: darkMetal, white: paint(0xf4f4ed) }).rotation.z = -0.8;
  } else if (part.kind === 'motor') motorModel(group, part, tools(group));
  else if (part.kind === 'prop') propModel(group, part, tools(group));
  else if (part.kind === 'joint') jointModel(group, part, dimensions(part));
  else if (part.kind === 'hub_motor') hubMotorModel(group, part, dimensions(part));
  else servoModel(group, part, dimensions(part));
  const bounds = new THREE.Box3().setFromObject(group);
  group.position.sub(bounds.getCenter(new THREE.Vector3()));
  group.name = "workshop-product-" + part.id;
  return group;
}

let renderer;
let release;

export function displayProductModel(part, element) {
  release?.();
  release = undefined;
  if (!part || !element || !productModelAvailable(part)) return;
  try {
    renderer ??= new THREE.WebGLRenderer({ antialias: true });
  } catch {
    element.textContent = '当前图形环境无法显示三维外形';
    return;
  }
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xeef3fa);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xa1adbc, 2));
  const key = new THREE.DirectionalLight(0xfff6ed, 2.5);
  key.position.set(-3, 7, 5);
  scene.add(key);
  const group = productMesh(part);
  scene.add(group);
  const bounds = new THREE.Box3().setFromObject(group);
  const extent = bounds.getBoundingSphere(new THREE.Sphere()).radius;
  const camera = new THREE.PerspectiveCamera(34, 1, extent / 100, extent * 24);
  if (isFastenerPart(part)) camera.position.set(0.4, 0.35, 1);
  else if (part.kind === 'prop') camera.position.set(-0.87, 1.8, 0.89);
  else if (part.kind === 'motor') {
    camera.up.set(0, 0, -1);
    camera.position.set(0.76, 1.5, -0.26);
  } else if (part.kind === 'hub_motor') {
    camera.up.set(0, 0, -1);
    camera.position.set(0.76, 1.25, 0.09);
  } else camera.position.set(-0.62, 0.72, 0.91);
  const distance = isFastenerPart(part) ? 3 : part.kind === 'motor' ? 3.05 : part.kind === 'prop' ? 3.2 : 3.6;
  camera.position.setLength(extent * distance);
  const header = document.createElement('div');
  header.className = 'product-preview-heading';
  header.textContent = '参考外形 · 拖动旋转';
  if (part.kind === 'motor') header.title = '按厂家机身尺寸、轴径和系列图建模，安装耳、出轴与孔位为示意';
  if (part.kind === 'prop') header.title = '按标称桨径、螺距和叶数生成，叶型、扭转及桨根为近似外形';
  if (part.kind === 'hub_motor') header.title = '按官网外形尺寸与产品图建模，安装孔和胎纹为示意';
  element.append(header, renderer.domElement);
  renderer.domElement.setAttribute('aria-label', part.model + ' 三维外形');
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enablePan = false;
  orbit.minDistance = extent * 1.2;
  orbit.maxDistance = extent * 10;
  const render = () => renderer.render(scene, camera);
  const resize = () => {
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(Math.max(element.clientWidth, 1), 190);
    camera.aspect = Math.max(element.clientWidth, 1) / 190;
    camera.zoom = Math.min(1, camera.aspect);
    camera.updateProjectionMatrix();
    render();
  };
  orbit.addEventListener('change', render);
  orbit.update();
  const observer = new ResizeObserver(resize);
  observer.observe(element);
  resize();
  release = () => {
    observer.disconnect();
    orbit.dispose();
    group.traverse((node) => {
      node.geometry?.dispose();
      node.material?.dispose();
    });
    renderer.domElement.remove();
  };
}
