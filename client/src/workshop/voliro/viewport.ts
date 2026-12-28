import type { FreeAssembly } from '../workspace';
import { ownScene, watchSize } from '../sceneLifetime';
import {
  CircleGeometry, DoubleSide, GridHelper, HemisphereLight, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  OrthographicCamera, PMREMGenerator, Raycaster, Scene, Vector2, Vector3, WebGLRenderer, DirectionalLight,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { voliroRig } from './rig';
import { modules, rotors, type ModuleId } from './model';

export function viewport(container: HTMLElement, select: (id: ModuleId) => void, signal: AbortSignal, members: FreeAssembly) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  const canvas = renderer.domElement;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  container.prepend(canvas);
  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = pmrem.fromScene(room, .04).texture;
  room.dispose();
  pmrem.dispose();
  const camera = new OrthographicCamera(-1, 1, 1, -1, .01, 20);
  const controls = new OrbitControls(camera, canvas);
  controls.minZoom = .45;
  controls.maxZoom = 6;
  const rig = voliroRig();
  const light = new DirectionalLight(0xfff8ee, 2.1);
  light.position.set(-2, 4, -1);
  const grid = new GridHelper(5, 50, 0x8299b4, 0xb5c4d6);
  grid.material.transparent = true;
  grid.material.opacity = .44;
  scene.add(grid, rig.root, light, new HemisphereLight(0xfbfdff, 0xd9e3f0, 1.4));

  const meshes = new Map<Mesh, ModuleId>();
  const highlight = new Map<Mesh, MeshStandardMaterial>();
  const originals = new Map<Mesh, MeshStandardMaterial>();
  rig.root.traverse(node => {
    if (!(node instanceof Mesh)) return;
    let group = node.parent;
    while (group && !group.userData.moduleId) group = group.parent;
    if (group) meshes.set(node, group.userData.moduleId);
    originals.set(node, node.material);
  });
  const disks = rotors.map(({ id, radius }) => {
    const disk = new Mesh(new CircleGeometry(radius, 80), new MeshBasicMaterial({
      color: 0x237be4, opacity: .085, transparent: true, side: DoubleSide, depthWrite: false,
    }));
    disk.rotation.x = -Math.PI / 2;
    rig.groups[id]!.add(disk);
    return disk;
  });
  let exploded = false, tilt = 0, phase = 0, view = 0;
  function draw() {
    rig.arrange(exploded, tilt, phase);
    renderer.render(scene, camera);
    members.overlay();
  }
  function resize() {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    const unit = Math.max(1.72 / w, (view === 1 ? 1.38 : 1.2) / h) * (exploded ? 1.14 : 1);
    camera.right = w * unit / 2;
    camera.left = -camera.right;
    camera.top = h * unit / 2;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    draw();
  }
  function orient(index: number) {
    view = index;
    controls.target.set(0, -.025, view === 1 ? .21 : .085);
    camera.position.copy(controls.target).add([
      new Vector3(1.48, 2.85, 3.35), new Vector3(0, 4, .0001),
      new Vector3(0, 0, -4), new Vector3(4, 0, 0),
    ][view]);
    camera.zoom = 1;
    controls.update();
    resize();
  }
  const start = new Vector2();
  canvas.addEventListener('pointerdown', e => start.set(e.clientX, e.clientY));
  canvas.addEventListener('pointerup', e => {
    if (start.distanceTo(new Vector2(e.clientX, e.clientY)) > 4) return;
    const bounds = canvas.getBoundingClientRect();
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(2 * (e.clientX - bounds.left) / bounds.width - 1,
      1 - 2 * (e.clientY - bounds.top) / bounds.height), camera);
    const visible: Mesh[] = [];
    rig.root.traverseVisible(object => { if (object instanceof Mesh && meshes.has(object)) visible.push(object); });
    const hit = ray.intersectObjects(visible, false)[0];
    if (members.pick(ray,hit?.distance)) return;
    if (hit) select(meshes.get(hit.object as Mesh)!);
  });
  controls.addEventListener('change', draw);
  ownScene(signal, renderer, controls, scene);
  watchSize(signal, container, resize);
  members.bind(rig.root,camera,draw,.001);
  orient(0);
  return {
    orient,
    grid,
    display(installed: ModuleId[], selected: ModuleId | null, split: boolean, showDisks: boolean) {
      for (const [id] of modules) rig.groups[id]!.visible = installed.includes(id);
      for (const [mesh, id] of meshes) {
        if (id === selected && !highlight.has(mesh)) {
          const material = originals.get(mesh)!.clone();
          material.emissive.set(0x1266bb);
          highlight.set(mesh, material);
        }
        mesh.material = id === selected ? highlight.get(mesh)! : originals.get(mesh)!;
      }
      exploded = split;
      grid.position.y = exploded ? -.355 : -.192;
      disks.forEach(disk => { disk.visible = showDisks; });
      resize();
    },
    pose(degrees: number, spin: number) { tilt = degrees; phase = spin; draw(); },
  };
}
