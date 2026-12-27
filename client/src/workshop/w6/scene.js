import { ownScene, watchSize } from '../sceneLifetime';
import * as T from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { modules } from './rig';
import { createRobot } from './visual';
const world = ([x, y, z]) => new T.Vector3(x, z, -y);
const direction = [
  [0.95, 0.5, -0.93],
  [0, 0, -1],
  [1, 0, 0],
  [0, 1, -0.0001],
];
export function createStage(container, select, signal, members) {
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
  const canvas = renderer.domElement;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  container.prepend(canvas);
  const scene = new T.Scene(),
    camera = new T.OrthographicCamera(-1, 1, 1, -1, 1, 15000);
  const pmrem = new T.PMREMGenerator(renderer),
    room = new RoomEnvironment();
  scene.environment = pmrem.fromScene(room, 0.04).texture;
  room.dispose();
  pmrem.dispose();
  const controls = new OrbitControls(camera, canvas);
  controls.minZoom = 0.35;
  controls.maxZoom = 6;
  const key = new T.DirectionalLight(0xfff4e5, 1.67);
  key.position.set(2, 4, -3);
  const rim = new T.DirectionalLight(0xd9efff, 1.55);
  rim.position.set(-1, 2, 3);
  const fill = new T.DirectionalLight(0xf4f7ff, 1.2);
  fill.position.set(4, 1.2, 2);
  scene.add(fill);
  const grid = new T.GridHelper(4500, 90, 0x90a7bf, 0xafc2d7);
  grid.position.y = -0.8;
  grid.material.transparent = true;
  grid.material.opacity = 0.34;
  // Fade the floor toward the horizon, keeping the dimension labels clear.
  grid.material.onBeforeCompile = (shader) => {
    shader.vertexShader =
      'varying vec3 groundPos;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n groundPos = position;');
    shader.fragmentShader =
      'varying vec3 groundPos;\n' +
      shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        'diffuseColor.a *= 1. - smoothstep(220.,1050.,length(groundPos.xz));\n#include <opaque_fragment>',
      );
  };
  scene.add(grid, key, rim, new T.HemisphereLight(0xebf3ff, 0xe0ebf7, 1.48));
  const { root, groups, wires, cad, place, dispose } = createRobot();
  signal.addEventListener('abort', dispose, { once: true });
  scene.add(root);
  function shadow(w, h, alpha) {
    const tex = document.createElement('canvas');
    tex.width = tex.height = 128;
    const c = tex.getContext('2d'),
      gradient = c.createRadialGradient(64, 64, 0, 64, 64, 64);
    gradient.addColorStop(0, 'rgba(23,42,61,' + alpha + ')');
    gradient.addColorStop(0.45, 'rgba(39,55,75,' + alpha * 0.5 + ')');
    gradient.addColorStop(1, 'rgba(63,78,99,0)');
    c.fillStyle = gradient;
    c.fillRect(0, 0, 128, 128);
    const mesh = new T.Mesh(
      new T.PlaneGeometry(w, h),
      new T.MeshBasicMaterial({ map: new T.CanvasTexture(tex), transparent: true, depthWrite: false }),
    );
    mesh.rotation.x = -Math.PI / 2;
    scene.add(mesh);
    return mesh;
  }
  const baseShadow = shadow(780, 570, 0.17);
  const tireShadows = modules
    .filter((m) => m.name.endsWith('_Wheel'))
    .map((m) => ({ id: m.id, soft: shadow(245, 285, 0.38), contact: shadow(119, 127, 0.69) }));
  const axes = new T.Group();
  scene.add(axes);
  const guideMaterial = new T.LineDashedMaterial({
    color: 0x547fa4,
    dashSize: 7,
    gapSize: 5,
    transparent: true,
    opacity: 0.73,
  });
  const guide = (a, b) =>
    axes.add(
      new T.Line(new T.BufferGeometry().setFromPoints([world(a), world(b)]), guideMaterial).computeLineDistances(),
    );
  let exploded = false,
    index = 0,
    solo = false,
    showGrid = true;
  const draw = () => {renderer.render(scene, camera); members.overlay();};
  function resize() {
    const w = container.clientWidth,
      h = container.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    const [span, tall] = exploded
      ? [
          [1420, 970],
          [1510, 855],
          [565, 840],
          [1550, 605],
        ][index]
      : [
          [652, 704],
          [626, 622],
          [481, 632],
          [621, 480],
        ][index];
    const unit = Math.max(span / w, tall / h);
    camera.right = (w * unit) / 2;
    camera.top = (h * unit) / 2;
    camera.left = -camera.right;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    draw();
  }
  function orient(i) {
    index = i;
    controls.target.set(0, exploded ? 310 : 218, 0);
    camera.position
      .copy(controls.target)
      .add(
        new T.Vector3(...(exploded && i === 0 ? [0.43, 0.55, -1] : direction[i])).normalize().multiplyScalar(2700),
      );
    camera.zoom = 1;
    controls.update();
    resize();
  }
  let seeThrough = false;
  const point = new T.Vector2();
  canvas.addEventListener('pointerdown', (e) => point.set(e.clientX, e.clientY));
  canvas.addEventListener('pointerup', (e) => {
    if (solo || e.button || point.distanceTo(new T.Vector2(e.clientX, e.clientY)) > 4) return;
    const b = canvas.getBoundingClientRect(),
      ray = new T.Raycaster();
    ray.setFromCamera(
      new T.Vector2((2 * (e.clientX - b.left)) / b.width - 1, 1 - (2 * (e.clientY - b.top)) / b.height),
      camera,
    );
    const solids = [...cad.values()].filter((m) => m.parent.visible);
    const hit = ray.intersectObjects(seeThrough ? wires.meshes() : [...solids, ...wires.meshes()], false)[0];
    if(!seeThrough && members.pick(ray,hit?.distance))return;
    select(hit?.object.userData.route ?? hit?.object.userData.id ?? null);
  });
  controls.addEventListener('change', draw);
  ownScene(signal, renderer, controls, scene);
  watchSize(signal, container, resize);
  members.bind(root,camera,draw);
  orient(0);
  function update(assembly, selected, view, gridOn, routes, kinds, xray) {
    seeThrough = xray;
    members.root.visible = !xray;
    members.root.position.y = assembly.poses.get(1).position[2];
    const split = view === 'dual',
      changed = exploded !== split;
    exploded = split;
    solo = view === 'solo';
    showGrid = gridOn;
    grid.visible = showGrid;
    grid.material.opacity = xray ? 0.12 : 0.34;
    baseShadow.visible = !split && !xray;
    place(assembly, routes, kinds, solo ? null : selected, xray, split);
    for (const { id, soft, contact } of tireShadows) {
      for (const shadow of [soft, contact]) {
        shadow.visible = groups.get(id).visible && !xray;
        shadow.position.x = groups.get(id).position.x;
      }
    }
    for (const line of axes.children) line.geometry.dispose();
    axes.clear();
    if (split) {
      const z = assembly.poses.get(1).position[2];
      guide([0, 0, z + 58], [0, 0, z + 243]);
      for (const s of [-1, 1]) {
        guide([s * 116, 0, 120], [s * 661, 0, 120]);
        for (const j of [-1, 1]) guide([s * 95, j * 65, z], [s * 300, j * 65, z]);
      }
    }
    if (changed) orient(0);
    else draw();
  }
  function detail() {
    if (exploded) return orient(0);
    controls.target.set(0, 236, -6);
    camera.position.set(1850, 805, -2035);
    camera.zoom = 1.14;
    controls.update();
    resize();
  }
  return { orient, update, detail };
}
