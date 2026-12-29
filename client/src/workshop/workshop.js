import { memberTools } from './memberTools';
import { $, I, btn, html, spec, escHTML, thumbs, bottomTabs } from './ui';
import { armKey, quadKey, projectModel } from './project';
import { watchSize, ownScene } from './sceneLifetime';
import { normalizePartQuery } from './parts/catalog';
import { base as stockTemplates, matNames, fmt } from './machining/profile';
import { weight } from './machining/mass';
import { tubeJob } from './machining/jobs';
import { fastenerMass, headTypes } from './fasteners';
import { fastenerPack } from './parts/fastenerPack';
import { sensorPack, sensorDef, makeSensor } from './sensors';
import { sensorGuide } from './sensorGuide';
import * as T from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createWorkshopRig } from './rig';
import { structurePanel } from './structurePanel';
import { clampCenters, defaultFrame, defaultBoom, rootRadius, material } from './structure';
import {
  fromLegacy,
  baseCount,
  layout,
  label as pieceLabel,
  resizeClamps,
  mountsExtra,
  quat,
  rotate,
  plus,
} from './construction';
import { partsPanel } from './partsPanel';
import { balance } from './assembly';
import { placement } from './placement';
import {
  motorPositions,
  jawCenterMm,
  mountLabels,
  zeroOffsets,
  checkAssembly,
  initialAssembly,
  limits,
  propellers,
  rotorSense,
  gapMm,
} from './assembly';
import { compileAssembly } from './compile';
import { partPage, serveWorkshopMcp } from './mcp';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import rotorPack from './parts/rotors.parts.json';
const data = propellers.map(({ bench }) =>
  bench.samples.map(s => [
    s.throttle_pct,
    s.current_A,
    s.power_W,
    Math.round(s.thrust_N / 0.00980665),
    s.thrust_N,
    s.rpm,
  ]),
);

export function mount({ id, signal, sync: model, mapping, catalog, setView, demo, treeVisible }) {
  const { library, openCatalog } = catalog;
  const dlg = $('catdlg');
  const pi = Math.PI,
    v = (...x) => new T.Vector3(...x),
    main = $('viewport');
  const r = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  const sc = new T.Scene(),
    cam = new T.OrthographicCamera(-1, 1, 1, -1, 1, 7000);
  const pm = new T.PMREMGenerator(r);
  sc.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  const rig = createWorkshopRig(sc);
  const showGuide = sensorGuide(id === 'arm' ? sc : rig.quad);
  const {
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
  } = rig;
  let lengthMM = 150;
  const sun = new T.DirectionalLight(0xfffbf3, 1.75);
  sun.position.set(-350, 800, 600);
  function lighting(s) {
    s.environment = sc.environment;
    s.add(sun.clone(), new T.HemisphereLight(0xf1f7ff, 0xb7c5d3, 0.82));
    let rim = new T.DirectionalLight(0xe1f5ff, 1.15);
    rim.position.set(300, 500, -600);
    s.add(rim);
  }
  lighting(sc);
  const newThumbnails = !thumbs.motor;
  r.setSize(220, 156, false);
  for (let [name, fn] of Object.entries({
    motor,
    prop,
    esc,
    battery,
    joint,
    gripper,
    frame,
    lidar: p => rig.sensorMesh(p, makeSensor('lidar')),
    camera: p => {
      rig.sensorMesh(p, makeSensor('camera')).rotation.y = Math.PI;
    },
    gps: p => rig.sensorMesh(p, makeSensor('gps')),
    upperPlate: p => rig.plateMesh(p, stockTemplates().parts[0]),
    lowerPlate: p => rig.plateMesh(p, stockTemplates().parts[1]),
    carbonPlate: p => rig.plateMesh(p, stockTemplates().parts[2]),
    glassPlate: p => rig.plateMesh(p, { ...stockTemplates().parts[2], mat: 1 }),
    carbonTube: p => rig.tubeShape(p, { ...defaultBoom(), length: 85 }),
    aluminumTube: p => rig.tubeShape(p, { ...defaultBoom(), length: 85, tube: 'AL6061-T6' }),
    metalClamp: p => rig.clampMesh(p, 22, 'CLAMP-AL'),
    polyClamp: p => rig.clampMesh(p, 22, 'CLAMP-PA6'),
    ...Object.fromEntries(
      headTypes.map(head => [
        head,
        p => {
          const sample = fastenerPack.parts.find(
            x => x.parameters.head === head && x.parameters.diameter_mm === 4 && x.parameters.length_mm === 12,
          );
          rig.fastener(p, sample.parameters).rotation.z = -0.85;
        },
      ]),
    ),
    arm: p => {
      box(p, white, 0, 0, 0, 125, 25, 35, 5);
      for (let s of side) joint(group(p, s * 65), 0.8);
    },
    slide: p => {
      for (let s of side) rod(p, silver, [s * 10, -58, 0], [s * 10, 58, 0], 4);
      for (let s of side) box(p, dark, 0, s * 58, 0, 35, 12, 22, 2);
      box(p, blue, 0, 0, 0, 35, 22, 22);
    },
    fc: p => {
      box(p, black, 0, 0, 0, 50, 15, 76, 4);
      box(p, slate, 0, 7, 0, 48, 4, 59, 1);
      box(p, orange, 0, 10, 0, 28, 2, 6);
      for (let s of side) box(p, silver, 0, 0, s * 37, 38, 6, 4);
    },
  })) {
    if (thumbs[name]) continue;
    let s = new T.Scene(),
      g = group(s);
    fn(g);
    lighting(s);
    let bb = new T.Box3().setFromObject(g);
    g.position.sub(bb.getCenter(v()));
    let size = bb.getSize(v()).length() * 0.39;
    if (name == 'prop') size = 150;
    let c = new T.OrthographicCamera(-size * 1.41, size * 1.41, size, -size, 1, 3000);
    c.position.set(-380, 500, 800);
    c.lookAt(0, 0, 0);
    r.render(s, c);
    thumbs[name] = r.domElement.toDataURL();
  }
  thumbs.tube = thumbs.carbonTube;
  thumbs.connector = thumbs.metalClamp;
  thumbs.member = thumbs.tube;
  thumbs.body = thumbs.frame;
  if (newThumbnails) library.reindex();
  main.prepend(r.domElement);
  r.setPixelRatio(Math.min(2, Math.max(1.45, devicePixelRatio)));
  const grid = new T.GridHelper(5000, 100, 0x839cbb, 0x9cb4cb);
  grid.material.transparent = true;
  grid.material.opacity = 0.32;
  sc.add(grid);
  function shadow(x, z, sz, alpha) {
    let c = document.createElement('canvas');
    c.width = c.height = 128;
    let ct = c.getContext('2d'),
      grad = ct.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, '#294770');
    grad.addColorStop(1, '#29477000');
    ct.fillStyle = grad;
    ct.fillRect(0, 0, 128, 128);
    let o = mesh(
      sc,
      new T.PlaneGeometry(sz, sz),
      new T.MeshBasicMaterial({
        map: new T.CanvasTexture(c),
        transparent: true,
        opacity: alpha,
        depthWrite: false,
      }),
      x,
      0,
      z,
    );
    o.rotation.x = -pi / 2;
    return o;
  }
  let shade = shadow(0, 0, 750, 0.2);

  const parts = {
    motor: ['MN4014 KV330', '无刷电机 · T-Motor', '电机', '4–8S', '171 g'],
    prop: ['15 × 5 CF', '碳纤维桨 · T-Motor', '螺旋桨', '直径', '381 mm'],
    esc: ['Tekko32 F4 45A', '电调 · Holybro', '电子调速器', '2–6S', '5.8 g'],
    battery: ['Tattu Plus 6S', '电池 · 10000 mAh', '电池', '22.2 V', '1517 g'],
    fc: ['Pixhawk 6C', '飞控 · Holybro', '飞行控制器', '塑壳版', '34.6 g'],
    joint: ['回转关节', '关节模组 · 自定义', '回转关节', '转动', 'J1'],
    arm: ['轻量连杆', '机械臂 · 150 mm', '机械臂连杆', '中心距', '150 mm'],
    gripper: ['平行夹爪', '末端工具 · 60 mm', '夹爪', '开口', '0–60 mm'],
    slide: ['双杆滑台', '直线导轨 · 自定义', '滑台', '被动', '直线运动'],
    frame: ['四旋翼机架', '管材与管夹', '机架'],
    member: ['自由装配', '圆管 / 连接件', '自由装配'],
    body: ['机身部件', '独立安装', '机身部件', '位置与旋转', '独立可调'],
    tube: ['机臂圆管', '碳管 / 铝管', '参数化圆管'],
    connector: ['管夹连接件', '金属 / 非金属', '连接件'],
  };
  let standalone = [-15, 84, -56, 34];
  let alone = false,
    cur = 'motor',
    mi = 3,
    bottom = 0,
    view = 0,
    propID = 0,
    point = 1,
    explode = false,
    playing = false,
    measure = false,
    hide = false;
  const dyn = propellers.map(p => p.diameter + ' × ' + p.pitch + ' CF'),
    mnames = ['左后', '左前', '右后', '右前'],
    def = [-12, 43, -69, 54],
    q = [...def];
  const powerName = i => propellers[i].motor.model + ' · ' + dyn[i];
  function setPower(i) {
    propID = i;
    const { motor, diameter } = propellers[i];
    parts.prop[0] = dyn[i];
    parts.prop[4] = +(diameter * 25.4).toFixed(1) + ' mm';
    parts.motor[0] = motor.model;
    parts.motor[3] = motor.parameters.supply;
    parts.motor[4] = motor.mass_g + ' g';
  }
  const sliders = ['J1  回转', 'J2  肩关节', 'J3  肘关节', '夹爪开口'],
    ranges = limits;
  const offsets = zeroOffsets();
  const booms = defaultFrame();
  const design = fromLegacy();
  const selectedPiece = () => (cur === 'member' ? design.items[gizmo.index - baseCount] : undefined);
  const tubeCount = () => design.items.filter(p => p.kind === 'tube').length;
  const plateCount = () => design.items.filter(t => t.kind === 'plate').length;
  const clampCount = () => design.items.filter(t => t.kind === 'clamp').length;
  const installedSensors = () => design.items.filter(t => t.kind === 'sensor');
  const fasteners = () => design.items.filter(t => t.kind === 'fastener');
  const frameWeight = () =>
    layout(design).reduce((sum, p) => sum + (['sensor', 'catalog'].includes(p.item.kind) ? 0 : p.grams), 0);
  const isStructure = () => !alone && ['frame', 'tube', 'connector', 'member'].includes(cur);
  const frameScale = () =>
    Math.max(
      1,
      ...booms.map(b => (b.length + rootRadius + 210) / 535),
      ...design.items.map(p => (p.kind === 'tube' ? p.spec.length / 900 : 0)),
    );
  const treeNames = [...mountLabels, ...mountsExtra];
  function partKey(i) {
    return i >= baseCount
      ? 'member'
      : i >= 18
        ? 'body'
        : i >= 14
          ? 'prop'
          : i < 4
            ? 'motor'
            : i < 8
              ? 'esc'
              : i === 8
                ? 'battery'
                : i === 13
                  ? 'gripper'
                  : i === 12
                    ? 'arm'
                    : 'joint';
  }
  function choose(i) {
    if (mode !== 'work') switchView('work');
    if (i < 8) mi = i % 4;
    if (i >= 14 && i < 18) mi = i - 14;
    select(partKey(i), i);
  }
  function redraw() {
    lower();
    foot();
    lib();
    resize();
  }
  function refresh() {
    panel();
    redraw();
  }
  function installFrame(frame) {
    design.items = frame.items;
    if (frame.plates) design.plates = frame.plates;
    else delete design.plates;
    for (let i = 0; i < 4; i++) offsets[i].splice(0, 3, ...frame.poses[i].position);
    bindOffsets();
  }
  const previousPresets = booms.map(b => JSON.stringify(b));
  function applyPreset() {
    for (const t of design.items) {
      if (t.slot === undefined) continue;
      const b = booms[t.slot];
      if (previousPresets[t.slot] === JSON.stringify(b)) continue;
      if (t.machining) {
        Object.assign(b, JSON.parse(previousPresets[t.slot]));
        toast('M' + (t.slot + 1) + ' 已加工，请在零件加工中修改圆管');
        panel();
        continue;
      }
      previousPresets[t.slot] = JSON.stringify(b);
      if (JSON.stringify(t.spec) === JSON.stringify(b)) continue;
      const delta = b.length - t.spec.length;
      t.position = plus(t.position, rotate([0, delta / 2, 0], quat(t.rotation)));
      const old = clampCenters(t.spec.length);
      design.items
        .filter(c => c.kind === 'clamp' && c.parent === t.id)
        .forEach(c => {
          const k = old.findIndex(d => Math.abs(c.position[1] - d + t.spec.length / 2) < 0.001);
          if (k >= 0) {
            c.position[1] = clampCenters(b.length)[k] - b.length / 2;
            c.material = k < 2 ? b.root : b.tip;
          }
        });
      t.spec = { ...b };
      resizeClamps(design, t);
    }
    redraw();
  }
  function bindOffsets() {
    booms.forEach((b, i) => (previousPresets[i] = JSON.stringify(b)));
    offsets.forEach((pos, i) => {
      design.poses[i].position = pos;
    });
  }
  let targets = [...q];
  const gizmo = placement({
    signal,
    mounts: rig.mounts,
    members: rig.members,
    frame: design,
    camera: cam,
    offsets,
    select(i) {
      if (mode === 'work') stop();
      else setPlay(false);
      explode = false;
      if (i < 8) mi = i % 4;
      if (i >= 14 && i < 18) mi = i - 14;
      cur = partKey(i);
      if (mode === 'work') {
        panel();
        lib();
        tools();
      }
      draw();
    },
    change(finished) {
      if (finished && mode === 'work') {
        tools();
        panel();
        lower();
        foot();
      }
      draw();
    },
  });
  let ctl = new OrbitControls(cam, r.domElement);
  ctl.enablePan = true;
  ctl.minZoom = 0.45;
  ctl.maxZoom = 4;
  ctl.addEventListener('change', draw);
  let timer;
  function toast(msg) {
    clearTimeout(timer);
    html('toast', msg);
    $('toast').style.display = 'block';
    timer = setTimeout(() => ($('toast').style.display = 'none'), 2200);
  }
  function pose() {
    rig.articulate(...q.slice(0, 3).map(x => (x * pi) / 180), q[3] / 2, q[3] / 2, alone);
  }
  function draw() {
    let w = main.clientWidth,
      h = main.clientHeight;
    rig.mount(alone);
    rig.place(offsets, lengthMM, alone, booms, undefined, alone ? { ...design, bench: true } : design);
    const sensor = selectedPiece();
    const preview =
      mode === 'work' && sensor?.kind === 'sensor' && $('sensor-guide')?.getAttribute('aria-pressed') === 'true';
    showGuide(preview ? sensor : null, preview ? rig.members.get(sensor.id) : null);
    if (ready && mode !== 'work') {
      motion.copy(stepMotion());
      syncUI();
    }
    if (ready && sync && !loadingAssembly) {
      sync.update(assemblyState(), gizmo.dragging);
      rig.resizeProps(propellers[propID].diameter);
    }
    if (!w || !h) {
      drawFlight();
      return;
    }
    pose();
    grid.position.y = alone ? -18.25 : -510;
    shade.position.y = grid.position.y + 1;
    shade.scale.setScalar(alone ? 0.47 : 1);
    motors.forEach((m, i) => {
      m.children[3].material = i == mi && cur == 'motor' ? blue : black;
      m.children[4].material = i == mi && cur == 'motor' ? ice : orange;
      rings[i].visible = i === mi && cur == 'motor';
      props[i].scale.setScalar(propellers[propID].diameter / 15);
      props[i].parent.position.y = explode ? 92 : 0;
      m.position.y = explode ? 41 : 0;
    });
    if (explode && !alone) arm.position.y -= 87;
    if (ready) spins.forEach(a => (a.visible = false));
    r.render(sc, cam);
    drawFlight();
    let overlay = '',
      tag = $('tag');
    tag.hidden = !(cur == 'motor' || cur == 'prop' || alone || ['gripper', 'joint', 'arm'].includes(cur));
    tag.style.transform = '';
    function pt(vec) {
      let a = vec.project(cam);
      return [(a.x + 1) * w * 0.5, (1 - a.y) * h * 0.5];
    }
    const pick = selectedPiece() ?? (isStructure() ? design.items.find(t => t.slot === mi) : null);
    if (pick && mode === 'work') {
      tag.hidden = false;
      const node = rig.members.get(pick.id);
      const b = pick.spec ?? { diameter: pick.diameter, length: 16 };
      const [x, y] = pt(node.localToWorld(v(0, 0, 0)));
      tag.textContent =
        pick.kind === 'catalog'
          ? pieceLabel(pick) + ' · ' + pick.ref.model + ' · ' + pick.grams + ' g'
          : pick.kind === 'sensor'
            ? pieceLabel(pick) + ' · ' + sensorDef(pick.device).model
            : pick.kind === 'fastener'
              ? pieceLabel(pick) + ' · ' + pick.params.head
              : pick.kind === 'plate'
                ? pieceLabel(pick) + ' · ' + matNames[pick.plate.mat] + ' ' + fmt(pick.plate) + ' mm'
                : pieceLabel(pick) +
                  ' · ' +
                  material(pick.spec?.tube ?? pick.material).category +
                  ' Ø' +
                  b.diameter +
                  (pick.spec ? ' × ' + b.wall + ' · ' + b.length : '') +
                  ' mm';
      tag.style.transform = 'none';
      const width = tag.offsetWidth;
      const left = Math.max(
        8,
        Math.min(w - width - 8, pick ? (x > w / 2 ? x + 65 : x - width - 65) : x - width / 2),
      );
      const top = Math.max(74, Math.min(h - 66, pick ? y + 30 : y < 115 ? y + 42 : y - 62));
      tag.style.left = left + 'px';
      tag.style.top = top + 'px';
      if (pick.kind === 'tube' || pick.kind === 'clamp') {
        const [a, bx] = [-1, 1].map(s => pt(node.localToWorld(v(0, 0, (s * b.length) / 2))));
        overlay =
          '<path d="M' +
          a.join(' ') +
          'L' +
          bx.join(' ') +
          '" stroke="#1681ff" stroke-width="12" stroke-linecap="round" opacity=".45"/>';
      }
      if (!gizmo.active)
        overlay +=
          '<path stroke="#0969df" stroke-width="1.8" d="M' +
          x +
          ' ' +
          y +
          'L' +
          (left + width / 2) +
          ' ' +
          (top + 13) +
          '"/><circle cx="' +
          x +
          '" cy="' +
          y +
          '" r="4" fill="#0969df" stroke="white"/>';
    } else if (['body', 'battery', 'esc'].includes(cur) && mode === 'work') {
      const [x, y] = pt(rig.mounts[gizmo.index].getWorldPosition(v()));
      tag.hidden = false;
      tag.textContent = treeNames[gizmo.index];
      tag.style.left = x + 33 + 'px';
      tag.style.top = y - 34 + 'px';
      overlay =
        '<path d="M' +
        x +
        ' ' +
        y +
        'l20 -43" stroke="#0969df" stroke-width="2"/><circle cx="' +
        x +
        '" cy="' +
        y +
        '" r="5" fill="#0969df"/>';
    } else if (!tag.hidden) {
      let node =
        cur == 'prop'
          ? props[mi]
          : cur == 'motor'
            ? motors[mi]
            : cur == 'gripper'
              ? wrist
              : cur == 'joint'
                ? (rig.mounts[gizmo.index] ?? shoulder)
                : elbow;
      let [x, y] = pt(node.localToWorld(v(0, cur == 'motor' ? 14 : 0, 0)));
      let text =
        cur == 'motor'
          ? 'M' + (mi + 1) + '  ·  ' + parts.motor[0]
          : cur == 'prop'
            ? dyn[propID]
            : cur == 'gripper'
              ? '平行夹爪'
              : cur == 'joint'
                ? treeNames[gizmo.index]
                : 'J3  ·  肘关节';
      let X = Math.min(w - 57, Math.max(124, x + (alone ? -55 : 54))),
        Y = y - 62;
      if (Y < 85) Y = y + 88;
      overlay =
        '<path d="M' +
        x +
        ' ' +
        y +
        ' L' +
        X +
        ' ' +
        (Y > y ? Y - 26 : Y) +
        '" fill="none" stroke="#146ded" stroke-width="1.5"/><circle cx="' +
        x +
        '" cy="' +
        y +
        '" r="4" fill="#086aee" stroke="white" stroke-width="2"/>';
      tag.textContent = text;
      tag.style.left = X + 'px';
      tag.style.top = Y + 'px';
    }
    if (measure && !alone) {
      for (let m of rig.mounts.slice(14, 18)) {
        let out = [];
        for (let i = 0; i <= 64; i++) {
          let t = (i * pi) / 32,
            rad = propellers[propID].diameter * 12.7;
          out.push(pt(m.localToWorld(v(Math.cos(t) * rad, 0, Math.sin(t) * rad))).join(','));
        }
        overlay +=
          '<polygon points="' + out.join(' ') + '" fill="#0874e809" stroke="#1570d7" stroke-dasharray="6 4"/>';
      }
    }
    $('foot').classList.toggle('interference', !alone && gapMm(propID, offsets, booms, design) <= 0);
    html('overlay', overlay);
    gizmo.render(!playing && !explode, alone);
    $('switches')
      .querySelector('[data-move]')
      ?.classList.toggle('active', gizmo.active && !gizmo.rotating);
    $('switches').querySelector('[data-rotate]')?.classList.toggle('active', gizmo.rotating);
    if (gizmo.active) tag.hidden = true;
    let g = '',
      a = cam.quaternion.clone().invert();
    for (let [i, c] of ['#dc5558', '#19a474', '#2378e5'].entries()) {
      let u = [v(1, 0, 0), v(0, 0, -1), v(0, 1, 0)][i].applyQuaternion(a),
        x = 45 + u.x * 33,
        y = 45 - u.y * 33;
      g +=
        '<path d="M45 45L' +
        x +
        ' ' +
        y +
        '" stroke="' +
        c +
        '" stroke-width="2.3"/><circle cx="' +
        x +
        '" cy="' +
        y +
        '" r="9" fill="' +
        c +
        '"/><text x="' +
        x +
        '" y="' +
        (y + 4) +
        '" text-anchor="middle" fill="white" font-weight="600" font-size="11">' +
        'XYZ'[i] +
        '</text>';
    }
    html('axis', g + '<circle cx="45" cy="45" r="4" fill="#7f93a8"/>');
  }
  function resize() {
    let w = main.clientWidth,
      h = main.clientHeight;
    if (!w || !h) {
      drawFlight();
      return;
    }
    r.setSize(w, h, false);
    let unit = Math.max(
      (alone ? 580 : 1070 * frameScale()) / w,
      (alone ? 494 : (view === 1 ? 1070 : 840) * frameScale()) / h,
    );
    cam.left = (-w / 2) * unit;
    cam.right = -cam.left;
    cam.top = (h / 2) * unit;
    cam.bottom = -cam.top;
    cam.updateProjectionMatrix();
    draw();
  }
  function resetView(i = 0) {
    view = i;
    ctl.target.set(alone ? 142 : 0, alone ? 115 : view === 1 ? 0 : -111, 0);
    cam.position.copy(ctl.target).add([v(-700, 760, 1500), v(0, 2000, 0.1), v(0, 0, 2000)][i]);
    cam.zoom = 1;
    ctl.update();
    resize();
    tools();
  }
  function tools() {
    html('tools', '');
    btn(
      'tools',
      'select',
      '选择',
      () => {
        if (gizmo.active) gizmo.toggle(false);
        else if (cur === 'member' || isStructure()) select(alone ? 'arm' : 'motor');
        else toast('单击电机、桨叶、电调、电池或机械臂查看属性');
      },
      !gizmo.active && !isStructure(),
    );
    btn(
      'tools',
      'focus',
      '移动',
      () => gizmo.toggle(!gizmo.active || gizmo.rotating),
      gizmo.active && !gizmo.rotating,
      '沿局部 X / Y / Z 轴移动部件',
    ).dataset.move = '';
    btn(
      'tools',
      'reset',
      '旋转',
      () => gizmo.toggle(!gizmo.rotating, true),
      gizmo.rotating,
      '拖动旋转环 · Shift 吸附 15°',
    ).dataset.rotate = '';
    btn(
      'tools',
      'grid',
      '网格',
      () => {
        grid.visible = !grid.visible;
        draw();
        tools();
      },
      grid.visible,
    );
    editor.buttons();
    if (!alone) {
      btn(
        'tools',
        'cube',
        '机臂',
        () => select('tube'),
        isStructure() && cur !== 'member',
        '设置管材、尺寸和连接件',
      ).id = 'structureTool';
      btn(
        'tools',
        'focus',
        '桨盘',
        () => {
          measure = !measure;
          draw();
          tools();
        },
        measure,
      );
      btn(
        'tools',
        'layers',
        '爆炸图',
        () => {
          explode = !explode;
          draw();
          tools();
        },
        explode,
      );
    }
    html('views', '');
    ['轴测', '俯视', '正视'].forEach((s, i) => btn('views', '', s, () => resetView(i), i === view));
    $('views').insertAdjacentHTML('beforeend', '<div class=divider></div>');
    for (let [k, z] of [
      ['minus', 0.85],
      ['plus', 1.18],
      ['fit', 0],
    ])
      btn(
        'views',
        k,
        '',
        () => {
          if (!z) return resetView();
          cam.zoom = T.MathUtils.clamp(cam.zoom * z, 0.45, 4);
          cam.updateProjectionMatrix();
          draw();
        },
        false,
        z ? (z < 1 ? '缩小' : '放大') : '适配窗口',
      );
  }
  function select(k, mount) {
    const i =
      mount ??
      {
        prop: mi + 14,
        motor: mi,
        esc: mi + 4,
        battery: 8,
        arm: 12,
        joint: 10,
        gripper: 13,
      }[k];
    if (i !== undefined) gizmo.focus(i);
    else if (gizmo.active) gizmo.toggle(false);
    if (alone && !['joint', 'gripper', 'arm', 'slide', 'member'].includes(k)) {
      return;
    }
    cur = k;
    if (isStructure()) {
      stop();
      $('details').parentElement.scrollTop = 0;
    }
    $('structureTool')?.classList.toggle('active', isStructure());
    if (mode === 'work') tools();
    panel();
    lib();
    draw();
  }
  const closed = new Set();
  function lib() {
    if (!treeVisible()) return;

    html('lib', '');
    const keys = [...treeNames, ...design.items.map(pieceLabel)].map((name, i) => {
      const t = design.items[i - baseCount],
        key = 'placed' + i;
      if (t?.kind === 'catalog') {
        parts[key] = [name + ' · ' + t.ref.model, t.ref.vendor + ' · ' + t.grams + ' g'];
        thumbs[key] = thumbs.frame;
        return key;
      }
      if (t?.kind === 'sensor') {
        parts[key] = [name, sensorDef(t.device).model + ' · ' + t.params.mass_g + ' g', t.device];
        thumbs[key] = thumbs[t.device];
        return key;
      }
      if (t?.kind === 'fastener') {
        const a = t.params;
        parts[key] = [
          name,
          (a.alias || a.head) + ' · ' + a.material + (t.parent ? ' · 连接 #' + t.parent : ''),
          a.head,
        ];
        thumbs[key] = thumbs[a.head];
        return key;
      }
      const plate =
        t?.kind === 'plate' ? t.plate : i === 18 ? design.plates?.lower : i === 19 ? design.plates?.upper : null;
      if (plate) {
        parts[key] = [name, matNames[plate.mat] + ' · ' + fmt(plate) + ' mm', '板材'];
        thumbs[key] = thumbs[plate.mat ? 'glassPlate' : 'carbonPlate'];
        return key;
      }
      const mat = t ? material(t.kind === 'tube' ? t.spec.tube : t.material) : null;
      parts[key] = [
        name,
        t
          ? mat.category + ' Ø' + (t.spec?.diameter ?? t.diameter) + (t.parent ? ' · 连接 #' + t.parent : '')
          : '位置 / 旋转',
      ];
      thumbs[key] = t ? thumbs[mat.visual.template] : thumbs[partKey(i)];
      return key;
    });
    const catalog = alone
      ? [
          ['自由装配', 'cube', keys.slice(baseCount)],
          ['机械臂', 'arm', keys.slice(9, 14)],
        ]
      : [
          ['感知与定位', 'eye', keys.slice(baseCount).filter((k, i) => design.items[i].kind === 'sensor')],
          ['附加质量', 'cube', keys.slice(baseCount).filter((k, i) => design.items[i].kind === 'catalog')],
          [
            '板材',
            'layers',
            [keys[19], keys[18], ...keys.slice(baseCount).filter((k, i) => design.items[i].kind === 'plate')],
          ],
          ['圆管', 'cube', keys.slice(baseCount).filter((k, i) => design.items[i].kind === 'tube')],
          ['管夹连接件', 'layers', keys.slice(baseCount).filter((k, i) => design.items[i].kind === 'clamp')],
          ['螺钉与螺栓', 'cube', keys.slice(baseCount).filter((k, i) => design.items[i].kind === 'fastener')],
          ['机身零件', 'plane', keys.slice(20, baseCount)],
          ['动力与供电', 'bolt', [...keys.slice(0, 9), ...keys.slice(14, 18)]],
          ['机械臂', 'arm', keys.slice(9, 14)],
        ];
    editor.clearButton();
    for (let [name, icon, keys] of catalog) {
      let q = $('q').value.toLowerCase();
      keys = keys.filter(
        k => !q || normalizePartQuery(parts[k].join(' ')).includes(normalizePartQuery(q)) || name.includes(q),
      );
      if (!keys.length) continue;
      let open = q || !closed.has(name);
      let b = btn(
        'lib',
        icon,
        name + '<div class=grow></div><small>' + keys.length + '</small>' + I(open ? 'down' : 'more'),
        () => {
          if (open) closed.add(name);
          else closed.delete(name);
          lib();
        },
      );
      b.className = 'section';
      if (open)
        for (let k of keys) {
          const [label, detail] = parts[k];
          const index = Number(k.slice(6));
          const active = index === gizmo.index;
          btn(
            'lib',
            '',
            '<img alt="" src="' +
              thumbs[k] +
              '"><span>' +
              escHTML(label) +
              '<small>' +
              escHTML(detail) +
              '</small></span>' +
              I(active ? 'check' : 'more'),
            () => choose(index),
            active,
            label,
          ).classList.add('piece');
        }
    }
    if (!$('lib').children.length) html('lib', '<div class=block>未找到零件</div>');
  }
  function slider(id, val, min, max) {
    return (
      '<input type=range id="' +
      id +
      '" value="' +
      val +
      '" min="' +
      min +
      '" max="' +
      max +
      '" style="--a:' +
      (100 * (val - min)) / (max - min) +
      '%">'
    );
  }
  function panel() {
    if (cur === 'body') parts.body[0] = treeNames[gizmo.index];
    basicPanel();
    if ((!isStructure() || cur === 'member') && !['fc', 'slide'].includes(cur)) {
      partsPanel({
        frame: design,
        index: gizmo.index,
        offsets,
        change: redraw,
        refresh,
        select: choose,
        add: addPart,
        mode: r => gizmo.toggle(true, r),
      });
      const p = selectedPiece();
      btn('rt', '', '零件对应', () => review(p ? 'member-' + p.id : 'mount-' + gizmo.index)).id = 'inspectBinding';
      if (cur === 'member' && (p?.kind === 'tube' || p?.kind === 'plate'))
        machiningButton(p.kind === 'tube' ? 3 : 2, p);
      if (cur === 'body' && [18, 19].includes(gizmo.index)) {
        const board = gizmo.index === 18 ? design.plates?.lower : design.plates?.upper;
        $('part').querySelector('img').src = board
          ? thumbs[board.mat ? 'glassPlate' : 'carbonPlate']
          : thumbs.frame;
        $('part').querySelector('.muted').textContent = board ? matNames[board.mat] : '原机架简化板';
        html(
          'details',
          '<div class=block><div class=sub>板材规格</div>' +
            spec(
              board
                ? [
                    ['材料', matNames[board.mat]],
                    ['宽 × 长 × 厚', fmt(board) + ' mm'],
                    ['成品估重', weight(board)[1].toFixed(2) + ' g'],
                    ['孔槽特征', board.features.length + ' 组'],
                    ['安装孔', design.plates.linked ? '上下共用' : '独立'],
                  ]
                : [
                    ['原机架简化板', '184 × 198 × 8 mm'],
                    ['原估重', '30 g'],
                  ],
            ) +
            '</div>',
        );
        machiningButton(19 - gizmo.index);
      }
    }
  }
  function basicPanel() {
    if (cur === 'member') return;

    if (!alone) parts.frame[1] = '轴距 ' + wheelbase();
    let item = parts[cur],
      power = cur === 'motor' || cur === 'prop';
    html('rt', I('settings') + '零件属性<span class=grow></span><small>' + item[2] + '</small>');
    html(
      'part',
      '<div class=crumb>' +
        (alone ? '固定工作台' : '四旋翼抓取平台') +
        '　/　' +
        (power ? mnames[mi] + '动力组　/　M' + (mi + 1) : item[2]) +
        '</div><div class=row style="gap:13px"><img src="' +
        thumbs[cur] +
        '"><div><h2>' +
        item[0] +
        '</h2><span class=muted>' +
        item[1] +
        '</span></div></div>',
    );
    if (isStructure()) {
      structurePanel({
        booms,
        index: mi,
        select(i) {
          mi = i;
          panel();
          draw();
        },
        change: applyPreset,
      });
      const t = design.items.find(p => p.slot === mi);
      if (t) {
        const edit = btn('part', 'focus', '单独编辑圆管位置与旋转', () =>
          choose(baseCount + design.items.indexOf(t)),
        );
        edit.className = 'edit-piece';
        if (t.machining) {
          const job = tubeJob(t.spec, t.machining);
          html(
            'details',
            '<div class=block><div class=sub>已加工圆管 · M' +
              (mi + 1) +
              '</div>' +
              spec([
                ['材料', matNames[job.mat]],
                ['原管长', job.stock + ' mm'],
                ['外径 × 壁厚 × 成品长', 'Ø' + job.dia + ' × ' + job.t + ' × ' + job.l + ' mm'],
                ['特征', job.features.length + ' 组'],
                ['净重', weight(job)[1].toFixed(2) + ' g'],
              ]) +
              '<p>已加工管件保留独立参数，不参与四臂规格覆盖。管夹可从装配树单独调整。</p></div>',
          );
          $('boom-all').disabled = true;
        }
        machiningButton(3, t);
      }
      return;
    }
    if (!power) {
      html(
        'details',
        '<div class=block><div class=sub>零件信息</div>' +
          spec([
            ['类型', item[2]],
            ['规格', item[3]],
            ['参数', item[4]],
          ]) +
          '</div><div class=block><div class=sub>装配状态</div>' +
          (cur === 'slide' || cur === 'fc' ? '库内备选件 · 尚未安装' : '当前装配体') +
          '</div>',
      );
      if (cur === 'joint') {
        btn('details', 'layers', '查看关节电机规格', () => openCatalog('关节电机')).className = 'outline bigbtn';
      }
      if (['joint', 'gripper', 'arm'].includes(cur)) jointPanel();
      return;
    }
    const { motor, bench, diameter, pitch } = propellers[propID];
    const specMotor = motor.parameters;
    html(
      'details',
      '<div class=block><div class="sub spread">基础参数<span class=badge>厂商规格</span></div>' +
        spec(
          cur === 'motor'
            ? [
                ['速度常数', specMotor.kv_rpm_V + ' rpm/V'],
                ['电池节数', specMotor.supply],
                ['含线质量', motor.mass_g + ' g'],
                ['内阻', specMotor.resistance_mohm + ' mΩ'],
                ['轴径', specMotor.shaft_mm + ' mm'],
                ['电流限制 · 180 s', specMotor.current_180s_A + ' A'],
              ]
            : [
                ['桨径', diameter + ' in'],
                ['螺距', pitch + ' in'],
                ['材料', '碳纤维'],
                ['相邻桨尖间隙', gapMm(propID, offsets, booms, design).toFixed(1) + ' mm'],
              ],
        ) +
        '</div><div class=block><div class="sub spread">电机与桨叶<span class=badge>22.2 V · ' +
        bench.id +
        '</span></div><select id=propChoice style="width:100%">' +
        dyn
          .map((_, i) => '<option ' + (i == propID ? 'selected' : '') + '>' + powerName(i) + '</option>')
          .join('') +
        '</select><div id=plot></div><div class=row><span>油门</span>' +
        slider('power', point, 0, 4) +
        '<output id=pct></output></div><div class=metrics id=metrics></div><div class=spread style="margin-top:11px"><small>单轴静推 · 5 个测试点</small><a href="' +
        bench.source +
        '" rel=noopener target=_blank>原始数据 ↗</a></div></div>',
    );
    $('propChoice').onchange = e => {
      setPower(e.target.selectedIndex);
      panel();
      lib();
      draw();
      foot();
      lower();
      toast('已同步更新四组电机和桨叶');
    };
    $('power').oninput = e => {
      point = +e.target.value;
      plot();
    };
    const category = cur === 'motor' ? '无刷动力电机' : '螺旋桨';
    btn('details', 'layers', '浏览' + category, () => openCatalog(category)).className = 'outline bigbtn';
    plot();
  }
  function plot() {
    let a = data[propID],
      row = a[point],
      X = x => 39 + (x - 50) * 4.65,
      Y = y => 135 - y * 0.036;
    let path = a.map(d => X(d[0]) + ',' + Y(d[3])).join(' L');
    let g =
      '<svg viewBox="0 0 292 167" class=plot font-size="10.5" fill="#657994"><defs><linearGradient id=grad x1="0" x2="0" y1="0" y2="1"><stop stop-color="#2883f7" stop-opacity=".24"/><stop offset="1" stop-color="#2883f7" stop-opacity=".02"/></linearGradient></defs><text x="4" y="9">推力 (gf)</text>';
    for (let y of [0, 1000, 2000, 3000])
      g +=
        '<text x="32" y="' +
        (Y(y) + 4) +
        '" text-anchor="end">' +
        y +
        '</text><path stroke="#d9e3ee" stroke-dasharray="3 3" d="M39 ' +
        Y(y) +
        'H272"/>';
    g +=
      '<path fill="url(#grad)" d="M' +
      path +
      'L271.5 135H39Z"/><path fill="none" stroke="#1575ed" stroke-width="2.5" d="M' +
      path +
      '"/><path stroke="#2577ef" stroke-dasharray="4 3" d="M' +
      X(row[0]) +
      ' ' +
      Y(row[3]) +
      'V135"/>';
    for (let d of a)
      g +=
        '<circle fill="' +
        (d === row ? '#1576ef' : 'white') +
        '" stroke="' +
        (d === row ? 'white' : '#1576ef') +
        '" stroke-width="2" cx="' +
        X(d[0]) +
        '" cy="' +
        Y(d[3]) +
        '" r="' +
        (d === row ? 5.5 : 3) +
        '"/><text x="' +
        X(d[0]) +
        '" y="153" text-anchor="middle">' +
        d[0] +
        '%</text>';
    html('plot', g + '</svg>');
    html('pct', row[0] + ' %');
    $('power').style.setProperty('--a', 25 * point + '%');
    html(
      'metrics',
      [
        ['推力', row[3], 'gf'],
        ['转速', row[5], 'rpm'],
        ['电流', row[1], 'A'],
        ['输入功率', row[2].toFixed(2), 'W'],
      ]
        .map(([s, n, u]) => '<div><small>' + s + '</small><strong>' + n + '<em>' + u + '</em></strong></div>')
        .join(''),
    );
  }

  function jointPanel() {
    html(
      'details',
      $('details').innerHTML +
        '<div class=block><div class=sub>机械臂姿态</div>' +
        spec(sliders.map((x, i) => [x, '<span id="j' + i + '">' + q[i] + unit(i) + '</span>'])) +
        '</div><div id=act class=block><div class=sub>示教动作</div></div>',
    );
    for (let [s, t] of [
      ['伸臂', [-15, 82, -28, 55]],
      ['抓取', [0, 85, -38, 10]],
      ['收臂', [30, 80, -108, 10]],
      ['释放', standalone],
    ])
      btn('act', '', s, () => {
        stop();
        q.splice(0, 4, ...(alone ? t : [t[0], t[1] - 36, t[2], t[3]]));
        targets = [...q];
        lower();
        draw();
        update();
      }).classList.add('outline');
  }
  function unit(i) {
    return i === 3 ? ' mm' : '°';
  }
  function update() {
    q.forEach((v, i) => {
      if ($('j' + i)) html('j' + i, v + unit(i));
      if ($('s' + i)) {
        let e = $('s' + i);
        e.value = v;
        e.style.setProperty('--a', ((v - e.min) / (e.max - e.min)) * 100 + '%');
        html('o' + i, v + unit(i));
      }
    });
  }
  function lower() {
    bottomTabs(
      bottom,
      index => {
        bottom = index;
        hide = false;
        lower();
      },
      () => {
        stop();
        q.splice(0, 4, ...(alone ? standalone : def));
        targets = [...q];
        update();
        draw();
      },
      hide,
      () => {
        hide = !hide;
        lower();
      },
    );
    $('lower').classList.toggle('hide', hide);
    if (bottom === 0) {
      html(
        'lower',
        sliders
          .map(
            (s, i) =>
              '<label class=row><span>' +
              s +
              '</span>' +
              slider('s' + i, q[i], ...ranges[i]) +
              '<output id=o' +
              i +
              '>' +
              q[i] +
              unit(i) +
              '</output></label>',
          )
          .join(''),
      );
      sliders.forEach(
        (_, i) =>
          ($('s' + i).oninput = e => {
            stop();
            q[i] = +e.target.value;
            targets = [...q];
            update();
            draw();
          }),
      );
    } else if (bottom === 1)
      html(
        'lower',
        '<span class=ok>✓　关节角度在演示范围内</span><span class=warn>△　连杆质量与惯量为估算值</span>' +
          (alone
            ? ''
            : (gapMm(propID, offsets, booms, design) > 0
                ? '<span class=ok>✓　最小桨尖间隙 '
                : '<span class=warn>⚠　桨盘投影重叠 ') +
              gapMm(propID, offsets, booms, design).toFixed(1) +
              ' mm</span><span class=warn>△　需核对电池转接线</span>'),
      );
    else
      html(
        'lower',
        (alone
          ? [
              '旋转关节 × 3',
              lengthMM + ' mm 连杆 × 1',
              '143 mm 连杆 × 1',
              '平行夹爪 × 1',
              '底座 × 1',
              ...layout(design).map(p => escHTML(pieceLabel(p.item)) + ' · ' + p.grams.toFixed(2) + ' g'),
            ]
          : [
              parts.motor[0] + ' × 4',
              dyn[propID] + ' × 4',
              'Tekko32 F4 45A × 4',
              '三轴机械臂 × 1',
              'Tattu Plus × 1',
              '圆管 × ' + tubeCount(),
              '管夹 × ' + clampCount(),
              '中心板 × 2 · 独立板 × ' + plateCount(),
              ...(fasteners().length ? ['螺钉与螺栓 × ' + fasteners().length] : []),
              ...design.items
                .filter(t => t.kind === 'catalog')
                .map(t => escHTML(t.ref.model) + ' · ' + t.grams + ' g'),
              '结构件合计 ' + frameWeight().toFixed(1) + ' g',
              ...sensorPack.parts.flatMap(d => {
                const n = installedSensors().filter(p => p.device === d.kind).length;
                return n ? [d.category + ' × ' + n] : [];
              }),
            ]
        )
          .map(s => '<span>' + s + '</span>')
          .join(''),
      );
  }
  function wheelbase() {
    const positions = motorPositions(offsets, booms);
    const diagonals = [0, 1].map(
      i => +Math.hypot(...positions[i].map((v, j) => v - positions[3 - i][j])).toFixed(1),
    );
    return [...new Set(diagonals)].join(' / ') + ' mm';
  }
  function foot() {
    html(
      'foot',
      '<span class="row ok"><i class=dot></i>装配预览</span><i class=divider></i>' +
        (alone ? '固定底座' : '<span>轴距　<b>' + wheelbase() + '</b></span><span>旋翼　<b>4</b></span>') +
        '<span>机械臂　<b>3 轴 + 夹爪</b></span><span class="tiny row">' +
        (!alone ? '桨尖间隙　<b>' + gapMm(propID, offsets, booms, design).toFixed(1) + ' mm</b>' : '') +
        '</span><span class=grow></span><span class="tiny3 muted">模型示意　·　未运行物理仿真</span><i class="divider tiny"></i><span class="tiny">单位　mm / °</span>',
    );
  }
  function setMode(a) {
    stop();
    if (a !== alone) q.splice(0, 4, ...(a ? standalone : def));
    if (a !== alone) targets = [...q];
    gizmo.focus(a ? 9 : 3);
    alone = a;
    cur = a ? 'arm' : 'motor';
    bottom = 0;
    explode = false;
    mi = 3;
    propID = propID || 0;
    $('q').value = '';
    lib();
    lower();
    panel();
    foot();
    resetView();
  }

  let anim;
  function demoButton(action) {
    demo(action);
  }
  function stop() {
    playing = false;
    cancelAnimationFrame(anim);
    demoButton('demo');
  }
  $('play').onclick = () => {
    if (playing) return stop();
    playing = true;
    demoButton('stop');
    bottom = 0;
    hide = false;
    lower();
    let start = performance.now(),
      seq = alone
        ? [[...q], [-25, 87, -38, 50], [-25, 87, -38, 10], [30, 86, -69, 10], [30, 86, -69, 55], standalone]
        : [[...q], [-23, 27, -45, 55], [-22, 17, -41, 10], [23, 60, -97, 10], [23, 60, -97, 55], def];
    function step(t) {
      let f = Math.max(0, (t - start) / 1250),
        i = Math.floor(f);
      if (i >= 5) {
        q.splice(0, 4, ...(alone ? standalone : def));
        update();
        draw();
        return stop();
      }
      for (let j = 0; j < 4; j++)
        q[j] = Math.round(seq[i][j] + ((seq[i + 1][j] - seq[i][j]) * (1 - Math.cos((f - i) * pi))) / 2);
      draw();
      update();
      anim = requestAnimationFrame(step);
    }
    anim = requestAnimationFrame(step);
  };
  $('reset').onclick = () => {
    q.splice(0, 4, ...(alone ? standalone : def));
    targets = [...q];
    offsets.splice(0, offsets.length, ...zeroOffsets());
    booms.splice(0, 4, ...defaultFrame());
    Object.assign(design, fromLegacy());
    delete design.plates;
    if (alone) design.items = [];
    bindOffsets();
    editor.reset();
    gizmo.focus(alone ? 9 : 3);
    setPower(0);
    point = 1;
    grid.visible = true;
    measure = false;
    hide = false;
    closed.clear();
    setMode(alone);
  };
  let start;
  r.domElement.addEventListener('pointerdown', e => (start = [e.clientX, e.clientY]));
  r.domElement.addEventListener('pointerup', e => {
    if (!start || Math.hypot(start[0] - e.clientX, start[1] - e.clientY) > 4) return;
    let b = main.getBoundingClientRect(),
      rc = new T.Raycaster();
    rc.setFromCamera(
      new T.Vector2(((e.clientX - b.x) / b.width) * 2 - 1, 1 - ((e.clientY - b.y) / b.height) * 2),
      cam,
    );
    let h = rc.intersectObjects(
      alone
        ? [arm, ...rig.members.values()]
        : [arm, ...motors, ...props, ...rig.mounts.slice(4, 9), ...rig.mounts.slice(18), ...rig.members.values()],
      true,
    )[0]?.object;
    while (h) {
      if (h.userData.piece !== undefined) {
        choose(baseCount + design.items.findIndex(p => p.id === h.userData.piece));
        return;
      }
      if (props.includes(h) || motors.includes(h)) {
        mi = Math.max(props.indexOf(h), motors.indexOf(h));
        select(props.includes(h) ? 'prop' : 'motor');
        return;
      }
      const i = rig.mounts.indexOf(h);
      if (i >= 14) {
        choose(i);
        return;
      }
      if (i >= 4) {
        if (i < 8) mi = i - 4;
        select(i < 8 ? 'esc' : i === 8 ? 'battery' : i === 13 ? 'gripper' : i === 12 ? 'arm' : 'joint', i);
        return;
      }
      h = h.parent;
    }
  });

  const editor = memberTools({
    design,
    catalog,
    treeVisible,
    selectedPiece,
    gizmo,
    selectAfterEdit(index) {
      choose(index);
      redraw();
    },
    refresh,
    toast,
    installFrame,
    fallback: id === 'arm' ? 9 : 3,
    placeNew(p) {
      if (alone && p.position[2] < 0) p.position[2] = 45;
    },
    pause() {
      if (mode === 'work') stop();
      else setPlay(false);
    },
    ensureWork() {
      if (mode !== 'work') switchView('work');
    },
    quad:
      id === 'quad'
        ? {
            select,
            slot: () => mi,
            boom: () => booms[mi],
            drive(box, part, pairs) {
              box.innerHTML =
                '<strong>四轴动力组合</strong><select id="drivePair" aria-label="匹配的动力组合"></select>' +
                '<button class="primary" id="installDrive">换装四组动力</button><small>22.2 V · 同时更换四路电机、桨叶和电调曲线。安装孔和轴套需另行核对。</small>';
              for (const i of pairs) $('drivePair').add(new Option(powerName(i), String(i), false, i === propID));
              $('installDrive').onclick = () => {
                const index = Number($('drivePair').value);
                dlg.close();

                setPower(index);
                choose((part.kind === 'motor' ? 0 : 14) + mi);
                redraw();
                toast('已换装 ' + powerName(index) + ' × 4');
              };
              return;
            },
            locate(part) {
              choose(part.id === 'HB-45' ? 4 + mi : 8);
            },
            changeMaterial(target, x, label, tube) {
              const apply = (key, text) =>
                btn('info', 'cube', text, () => {
                  target[key] = x.id;
                  dlg.close();
                  if (mode !== 'work') switchView('work');
                  select('tube');
                  applyPreset();
                });
              if (tube) apply('tube', '替换' + label + '管材');
              else {
                apply('root', '替换根部管夹');
                apply('tip', '替换末端管夹');
              }
            },
          }
        : undefined,
    offerLink(x) {
      let l = x.parameters.length_mm;
      if (
        typeof l === 'number' &&
        l >= 100 &&
        l <= 200 &&
        x.ports.length === 2 &&
        x.ports.every(
          (pt, i) =>
            pt.kind === 'mount' &&
            pt.standard === 'demo-flange-A' &&
            JSON.stringify(pt.position_mm) === JSON.stringify([0, -i * l, 0]),
        )
      ) {
        let b = btn('info', 'arm', '替换上臂连杆 · ' + l + ' mm', () => {
          stop();
          lengthMM = l;
          rig.resizeArm(l);
          parts.arm[4] = l + ' mm';
          parts.arm[1] = '机械臂 · ' + l + ' mm';
          dlg.close();
          select('arm');
          lower();
          if (mode !== 'work') setPlay(false);
          toast('已更新上臂中心距至 ' + l + ' mm');
        });
        b.className = 'primary bigbtn';
      } else
        $('info').insertAdjacentHTML(
          'beforeend',
          '<p>当前示例仅匹配双端 demo-flange-A、中心距 100–200 mm 的连杆。</p>',
        );
    },
  });
  const { actions, addPart, machiningButton } = editor;
  const flight = $('flight');
  const outdoor = new T.Scene(),
    fcam = new T.PerspectiveCamera(32, 1, 12, 540000),
    fr = new T.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
  flight.prepend(fr.domElement);
  fr.setPixelRatio(Math.min(1.75, Math.max(devicePixelRatio, 1.3)));
  lighting(outdoor);
  outdoor.environment = new T.PMREMGenerator(fr).fromScene(new RoomEnvironment(), 0.04).texture;
  outdoor.fog = new T.FogExp2(0xc0dbf0, 0.000017);
  const orbit = new OrbitControls(fcam, fr.domElement);
  orbit.minDistance = 290;
  orbit.maxDistance = 12000;
  orbit.maxPolarAngle = pi * 0.54;
  let sync = null;
  let loadingAssembly = false;
  let texs = [],
    ready = false,
    mode = 'dual',
    angle = 0,
    track = true,
    clock = 0,
    manual = false,
    phase = 0,
    load = false,
    raf = 0,
    lastTime = 0;
  const field = group(outdoor, 0, -1320, 0);
  function asset(url, repeat = 1) {
    const tx = new T.TextureLoader().load(url, () => {
      if (ready) draw();
    });
    tx.colorSpace = T.SRGBColorSpace;
    tx.wrapS = tx.wrapT = T.RepeatWrapping;
    tx.repeat.setScalar(repeat);
    tx.anisotropy = 4;
    texs.push(tx);
    return tx;
  }
  let sky = mesh(
    outdoor,
    new T.SphereGeometry(420000, 48, 32),
    new T.ShaderMaterial({
      uniforms: { skyMap: { value: asset('/scenery/polyhaven/sky.jpg') } },
      side: T.BackSide,
      depthWrite: false,
      vertexShader:
        'varying vec3 n; void main(){n=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader: `varying vec3 n;uniform sampler2D skyMap;void main(){
 vec3 d=normalize(n);float h=max(d.y,0.);vec3 sky=texture2D(skyMap,vec2(atan(d.z,d.x)/6.283+.48,.515+asin(min(.999,h*2.1))/3.14159)).rgb;
 float t=smoothstep(0.,.34,h);vec3 c=mix(vec3(.62,.81,.98),vec3(.055,.33,.76),sqrt(t));
 c=mix(c,vec3(.99),smoothstep(.2,.82,sky.r)*t*.9);
 gl_FragColor=vec4(c,1.);
 #include <colorspace_fragment>
 }`,
    }),
  );
  const flat = (p, w, d, x, y, z, m) => {
    let b = mesh(p, new T.PlaneGeometry(w, d), m, x, y, z);
    b.rotation.x = -pi / 2;
    return b;
  };
  let grass = mat(0xd5e5ac, 0.03, 0.99);
  grass.map = asset('/scenery/polyhaven/grass.jpg', 125);
  flat(field, 390000, 390000, 0, 0, 0, grass);
  let cement = mat(0xb6c4cf, 0.1, 0.91);
  cement.map = asset('/scenery/polyhaven/concrete.jpg', 12);
  let ash = mat(0xa4acb1, 0.04, 0.95);
  ash.map = asset('/scenery/polyhaven/asphalt.jpg');
  ash.map.repeat.set(42, 4);
  let yellow = mat(0xffb936, 0.06, 0.75),
    cobalt = mat(0x0965ab, 0.4),
    navy = mat(0x214269, 0.45),
    paint = mat(0xe6ebeb, 0.04, 0.8);
  flat(field, 10400, 8400, 0, 3, 0, cement);
  for (let i = -2; i <= 2; i++) {
    flat(field, 10400, 7, 0, 5, i * 2010, slate);
    flat(field, 7, 8400, i * 2010, 5, 0, slate);
  }
  for (let s of side) {
    flat(field, 72, 8400, 3400 * s, 5, 0, yellow);
    flat(field, 10400, 70, 0, 6, 3200 * s, yellow);
    for (let i = -4; i <= 4; i++) flat(field, 420, 52, 1000 * i, 6, s * 3050, paint);
  }
  let strip = group(field, 0, 9, -14300);
  strip.rotation.y = -0.11;
  flat(strip, 180000, 8900, 0, 0, 0, ash);
  for (let s of side) {
    flat(strip, 180000, 170, 0, 6, s * 4070, paint);
    flat(strip, 180000, 45, 0, 6, s * 3800, yellow);
  }
  for (let i = -9; i <= 9; i++) flat(strip, 4200, 180, i * 7900, 9, 0, paint);
  let seed = 327;
  function rand() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  function backdrop(scale, level, color) {
    let pts = [],
      idx = [];
    for (let i = 0; i <= 210; i++) {
      let t = (i * pi) / 105;
      let h = level * (0.55 + 0.24 * Math.sin(t * 7) + 0.12 * Math.cos(t * 17) + 0.23 * rand());
      pts.push(Math.cos(t) * scale, -100, Math.sin(t) * scale, Math.cos(t) * scale, h, Math.sin(t) * scale);
      let j = i * 2;
      if (i) idx.push(j, j - 1, j - 2, j, j + 1, j - 1);
    }
    let gg = new T.BufferGeometry();
    gg.setAttribute('position', new T.Float32BufferAttribute(pts, 3));
    gg.setIndex(idx);
    gg.computeVertexNormals();
    mesh(field, gg, new T.MeshBasicMaterial({ color, side: T.DoubleSide }));
  }
  backdrop(102000, 15800, 0x4d78a6);
  backdrop(72000, 7400, 0x517989);
  backdrop(53000, 3450, 0x437e60);
  function oak() {
    let c = document.createElement('canvas');
    c.width = c.height = 384;
    let g = c.getContext('2d');
    let leaf = (x, y, r) => {
      for (let i = 0; i < 140; i++) {
        let t = rand() * pi * 2,
          d = Math.sqrt(rand()) * r;
        let z = rand() * 8 - ((Math.sin(t) * d) / r) * 7;
        g.fillStyle =
          'hsl(' + (84 + rand() * 18) + ', ' + (28 + rand() * 14) + '%, ' + (16 + z + (200 - y) / 10) + '%)';
        g.beginPath();
        g.arc(x + Math.cos(t) * d, y + Math.sin(t) * d, 1 + rand() * 5.4, 0, pi * 2);
        g.fill();
      }
    };
    function branch(x, y, a, len, k) {
      let ex = x + Math.sin(a) * len,
        ey = y - Math.cos(a) * len;
      g.lineWidth = k * 1.7;
      g.strokeStyle = '#423d34';
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(ex, ey);
      g.stroke();
      if (k > 1) {
        for (let j of [-1, 0, 1])
          branch(ex, ey, a * 0.62 + j * (0.42 + 0.46 * rand()), len * (0.6 + 0.18 * rand()), k - 1);
      } else leaf(ex, ey, 22 + 13 * rand());
    }
    branch(190, 385, 0.04, 109, 5);
    let tx = new T.CanvasTexture(c);
    tx.colorSpace = T.SRGBColorSpace;
    return new T.MeshBasicMaterial({ map: tx, transparent: false, alphaTest: 0.42, side: T.DoubleSide });
  }
  let Oaks = [oak(), oak(), oak()];
  for (let i = 0; i < 245; i++) {
    let th = rand() * pi * 2,
      rad = 42800 + rand() * 13500,
      x = rad * Math.cos(th),
      z = rad * Math.sin(th),
      h = 1600 + rand() * 2100;
    let obj = mesh(field, new T.PlaneGeometry(h * 1.25, h), Oaks[i % 3], x, h / 2, z);
    obj.rotation.y = pi / 2 - th;
  }

  function banner(p, str, w, h, x, y, z, bg = '#15588d', fg = '#ffffff') {
    let c = document.createElement('canvas');
    c.width = 768;
    c.height = 192;
    let g = c.getContext('2d');
    g.fillStyle = bg;
    g.fillRect(0, 0, 768, 192);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = 'bold 135px Arial';
    g.fillStyle = fg;
    g.fillText(str, 384, 102, 700);
    let tx = new T.CanvasTexture(c);
    tx.colorSpace = T.SRGBColorSpace;
    return mesh(p, new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ map: tx }), x, y, z);
  }
  function hangar(x, z, n) {
    let b = group(field, x, 0, z);
    b.scale.setScalar(0.67);
    box(b, white, 0, 2520, 0, 13100, 5040, 9500);
    box(b, slate, 0, 4950, 0, 13600, 320, 9940);
    box(b, cobalt, 0, 390, 0, 13200, 780, 9640);
    box(b, cobalt, 0, 4580, 0, 13200, 560, 9630);
    for (let s of side) {
      box(b, slate, s * 2950, 2080, 4840, 5480, 4240, 130);
      for (let j = 0; j < 6; j++) box(b, silver, s * 2950, 410 + j * 665, 4920, 5400, 610, 80);
      for (let j = 0; j < 6; j++) box(b, navy, s * 2950, 3300, 5000, 5370, 530, 60);
      box(b, white, s * 5875, 2200, 4920, 195, 4310, 135);
    }
    banner(b, 'H 0' + n, 1880, 610, 0, 4550, 4930);
  }
  hangar(-6200, -30500, 1);
  hangar(26700, -34300, 2);
  hangar(42200, -34300, 3);
  let tower = group(field, 2400, 0, -33500);
  tower.scale.setScalar(0.42);
  box(tower, white, 0, 3630, 0, 2360, 7260, 2300);
  for (let i = 0; i < 6; i++) box(tower, navy, 0, 800 + 1030 * i, 1160, 1300, 550, 65);
  for (let [y, d, h, m, u] of [
    [6710, 2100, 340, navy, 2100],
    [7410, 1490, 1100, white, 2000],
    [8820, 2040, 1640, navy, 2500],
    [9780, 2720, 280, white, 2720],
    [10000, 2510, 190, cobalt, 2510],
  ])
    cyl(tower, m, 0, y, 0, d, h, u, 8);
  for (let i = 0; i < 8; i++) {
    let a = (i * pi) / 4;
    rod(
      tower,
      white,
      [2030 * Math.sin(a), 7930, 2030 * Math.cos(a)],
      [2500 * Math.sin(a), 9660, 2500 * Math.cos(a)],
      53,
    );
  }
  cyl(tower, slate, 0, 11200, 0, 35, 2800);
  cyl(tower, red, 0, 12600, 0, 102, 170);
  let sock = group(field, 11000, 0, -19300);
  sock.scale.setScalar(0.68);
  cyl(sock, slate, 0, 2060, 0, 28, 4120);
  for (let j = 0; j < 5; j++) {
    let o = cyl(sock, j % 2 ? paint : orange, 125 + j * 240, 4190 - j * 33, 0, 215 - j * 28, 249, 183 - j * 28);
    o.rotation.z = -1.707;
  }
  const targetY = -555,
    txA = 70,
    txB = 455,
    tz = 42,
    table = group(outdoor, 252, targetY, tz);
  box(table, dark, 0, -29, 0, 776, 54, 404, 9);
  box(table, mat(0x96a9be, 0.55, 0.68), 0, -6, 0, 780, 10, 410, 4);
  box(table, slate, 0, -31, 204, 774, 32, 5);
  for (let s of side)
    for (let t of side) {
      let x = 347 * s,
        z = 155 * t;
      box(table, slate, x, -393, z, 39, 680, 39);
      box(table, silver, x, -380, z + 18, 20, 666, 5);
      cyl(table, tire, x, -742, z, 33, 39);
      box(table, orange, x, -60, z, 53, 42, 51, 3);
      bolt(table, x, -1, z, 5);
    }
  for (let i = 0; i < 2; i++) {
    let x = [txA, txB][i] - 252;
    box(table, tire, x, -1, 0, 210, 2, 220, 2);
    for (let s of side)
      for (let t of side) {
        flat(table, 50, 5, x + 64 * s, 0.4, t * 92, paint);
        flat(table, 5, 50, x + 88 * s, 0.5, t * 70, paint);
      }
    flat(table, 128, 3, x, 0.1, 0, slate);
    flat(table, 3, 128, x, 0.2, 0, slate);
    banner(table, i ? 'B   DROP' : 'A   PICK', 98, 22, x, -31, 207);
  }
  for (let s of side)
    for (let i = 0; i < 5; i++)
      box(table, i % 2 ? tire : yellow, s * (312 + i * 14), -31, 208, 14, 27, 3).rotation.z = -0.35;
  let workpiece = group(outdoor);
  box(workpiece, orange, 0, 0, 0, 38, 28, 38, 3);
  box(workpiece, tire, 0, 1, 0, 38.5, 8, 38.5, 1);
  box(workpiece, yellow, 0, 10, 0, 39, 4, 39, 1);
  box(workpiece, white, 0, 14, 0, 15, 1, 15);
  function softShadow(x, y, z, w, h, alpha) {
    let c = document.createElement('canvas');
    c.width = c.height = 128;
    let g = c.getContext('2d'),
      k = g.createRadialGradient(64, 64, 0, 64, 64, 63);
    k.addColorStop(0, '#162436');
    k.addColorStop(0.5, '#16243688');
    k.addColorStop(1, '#16243600');
    g.fillStyle = k;
    g.fillRect(0, 0, 128, 128);
    return flat(
      outdoor,
      w,
      h,
      x,
      y,
      z,
      new T.MeshBasicMaterial({
        map: new T.CanvasTexture(c),
        transparent: true,
        opacity: alpha,
        depthWrite: false,
      }),
    );
  }
  softShadow(300, -1308, 50, 1550, 900, 0.85);
  let shade2 = softShadow(100, targetY + 1, 20, 420, 420, 0.43),
    shade3 = softShadow(100, targetY + 1.4, 20, 92, 84, 0.82);
  const angular = props.map(p => p.parent.rotation.y);
  let spins = props.map(p => {
    let rot = p.parent.parent;
    let g = group(rot, 0, 2);
    let a = mesh(
      g,
      new T.CircleGeometry(190.5, 96),
      new T.MeshBasicMaterial({
        color: 0x63748b,
        side: T.DoubleSide,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
      }),
    );
    a.rotation.x = -pi / 2;
    for (let i = 0; i < 5; i++) {
      let b = mesh(
        g,
        new T.RingGeometry(185, 190, 64, 1, i * 1.256, 0.64),
        new T.MeshBasicMaterial({
          color: 0xff8119,
          transparent: true,
          opacity: 0.58,
          depthWrite: false,
          side: T.DoubleSide,
        }),
      );
      b.rotation.x = -pi / 2;
    }
    return g;
  });
  let selected = cur;
  function stepMotion() {
    let t = clock / 1000,
      part = (start, end) => 0.5 - 0.5 * Math.cos(pi * T.MathUtils.clamp((t - start) / (end - start), 0, 1));
    let reached = part(0.6, 2.5) - part(9.8, 11.7),
      transfer = part(4.55, 7.45);
    let closed = part(2.5, 3.2) - part(8.9, 9.65);
    phase = t < 0.6 ? 0 : t < 2.5 ? 1 : t < 3.2 ? 2 : t < 4.55 ? 3 : t < 7.45 ? 4 : t < 8.9 ? 5 : t < 9.8 ? 6 : 7;
    load = t >= 3.2 && t < 8.9;
    let carry = part(3.2, 4.55) - part(7.45, 8.9);
    if (!manual) {
      let bend = Math.round(43 - 11 * reached + 14 * carry);
      q[0] = Math.round(-12 * (1 - reached));
      q[1] = bend;
      q[2] = -26 - bend;
      q[3] = Math.round(54 - 16 * closed);
    }
    pose();
    const grasp = wrist.localToWorld(v(0, -jawCenterMm, 0));
    const ref = v(txA + (txB - txA) * transfer, targetY + 14, tz);
    let move = v(0, 0, 0);
    if (!manual) {
      let rise = carry * 169;
      move.set(txA - grasp.x, ref.y - grasp.y + rise, tz - grasp.z).multiplyScalar(reached);
      move.x += transfer * (txB - txA);
    } else {
      load = false;
      move.copy(hold);
    }
    workpiece.position.copy(load ? grasp.clone().add(move) : ref);
    workpiece.rotation.y = load ? swivel.rotation.y : 0;
    shade2.position.x = move.x;
    shade2.position.z = move.z;
    shade3.position.x = workpiece.position.x + 6;
    shade3.position.z = workpiece.position.z;
    shade3.material.opacity = load ? 0.25 : 0.85;
    return move;
  }

  let hold = v(),
    motion = v(),
    lastMove = v(),
    camMode = 0,
    rendering = false;
  const phases = ['悬停', '伸臂', '夹取', '提升', '转运', '下放', '释放', '收臂'];
  const sec = [0, 600, 2500, 3200, 4550, 7450, 8900, 9800];
  function camFocus(index) {
    camMode = index;
    track = true;
    lastMove.copy(motion);
    const target = [v(70, -218, 0), v(165, -342, 0), v(0, -80, 0), v(70, -433, 0)][index];
    let offset = [v(-682, 405, 1710), v(-515, 675, 2320), v(0, 1750, 1), v(-198, 91, 540)][index];
    orbit.target.copy(target.add(motion));
    fcam.position.copy(target).add(offset);
    orbit.update();
    for (let [i, b] of [...$('flybuttons').children].entries()) b.classList.toggle('active', i === index);
  }
  function fSize() {
    if (mode === 'work') return;
    let w = flight.clientWidth,
      h = flight.clientHeight;
    if (!w || !h) return;
    if (
      fr.domElement.width !== Math.floor(w * fr.getPixelRatio()) ||
      fr.domElement.height !== Math.floor(h * fr.getPixelRatio())
    )
      fr.setSize(w, h, false);
    fcam.aspect = w / h;
    let diag = Math.max(800, 1080 / fcam.aspect) * frameScale();
    fcam.fov = (2 * Math.atan(diag / 3150) * 180) / pi;
    fcam.updateProjectionMatrix();
  }
  function drawFlight() {
    if (!ready || mode === 'work' || rendering || !flight.clientWidth || !flight.clientHeight) return;
    rendering = true;
    fSize();
    if (track) {
      let change = motion.clone().sub(lastMove);
      fcam.position.add(change);
      orbit.target.add(change);
    }
    lastMove.copy(motion);
    outdoor.add(plane);
    plane.position.copy(motion);

    let rot = clock * 0.0075;
    motors.forEach((m, i) => {
      m.position.y = 0;
      props[i].parent.position.y = 0;
      props[i].scale.setScalar(propellers[propID].diameter / 15);
      m.children[3].material = i == mi && cur === 'motor' ? blue : black;
      m.children[4].material = i == mi && cur === 'motor' ? ice : orange;
      spins[i].visible = true;
      spins[i].scale.setScalar(propellers[propID].diameter / 15);
      let sign = rotorSense[i];
      props[i].parent.rotation.y = angular[i] + sign * rot;
      spins[i].rotation.y = sign * rot;
      rings[i].visible = false;
    });
    fr.render(outdoor, fcam);
    sc.add(plane);
    plane.position.set(0, 0, 0);
    plane.updateMatrixWorld(true);
    motors.forEach((m, i) => {
      spins[i].visible = false;
      props[i].parent.rotation.y = angular[i];
      rings[i].visible = i === mi && cur === 'motor';
    });
    const bearing =
      ((Math.atan2(orbit.target.x - fcam.position.x, fcam.position.z - orbit.target.z) * 180) / pi + 360) % 360;
    $('rose').setAttribute('transform', 'rotate(' + -bearing + ' 42 42)');
    html('alt', ((1320 + motion.y) / 1000).toFixed(2) + ' <i>m</i>');
    html('grip', q[3] + ' <i>mm</i>');
    html('payload', load ? '已夹持' : clock >= 8900 ? '已放置' : '待抓取');
    rendering = false;
  }
  function syncUI() {
    if (!ready || mode === 'work') return;
    $('propSelect').selectedIndex = propID;
    $('motorSelect').selectedIndex = mi;
    if (![...$('lenSelect').options].some(o => +o.value === lengthMM))
      $('lenSelect').add(new Option(lengthMM + ' mm', lengthMM));
    $('lenSelect').value = lengthMM;
    for (let i = 0; i < 4; i++) {
      let s = $('range' + i);
      s.value = q[i];
      s.style.setProperty('--a', (100 * (q[i] - s.min)) / (s.max - s.min) + '%');
      html('num' + i, q[i] + unit(i));
    }
    let t = $('scrub');
    t.value = clock;
    t.style.setProperty('--a', clock / 120 + '%');
    for (let [i, el] of [...$('ticks').querySelectorAll('i')].entries()) {
      el.className = sec[i] <= clock ? 'on' : '';
      el.classList.toggle('now', Math.abs(clock - sec[i]) < 120);
    }
    for (let b of $('phaseButtons').children) b.classList.toggle('active', !manual && phase === +b.dataset.n);
    html('timer', (clock / 1000).toFixed(1).padStart(4, '0') + ' / 12.0 s');
    html('phase', manual ? '手动调节' : (phase + 1).toString().padStart(2, '0') + '　' + phases[phase]);
    html(
      'fleet',
      '<div class=floatCard><div class="sub row">' +
        I('link') +
        '装配联动</div>' +
        spec([
          ['动力组', 'M' + (mi + 1) + ' · ' + mnames[mi]],
          ['桨叶', dyn[propID]],
          ['上臂', lengthMM + ' mm'],
        ]) +
        '</div><div class=floatCard><div class="sub row">' +
        I('arm') +
        '关节状态</div>' +
        spec(sliders.map((n, i) => [n, q[i] + unit(i)])) +
        '</div>',
    );
    html(
      'settingsStrip',
      '<b>' + parts.motor[0] + '　× 4</b><span>' + dyn[propID] + '　/　轴距 ' + wheelbase() + '</span>',
    );
    html(
      'foot',
      '<span class="row ok"><i class=dot></i>同一装配体</span><i class=divider></i><span>桨尖间隙　<b>' +
        gapMm(propID, offsets, booms, design).toFixed(1) +
        ' mm</b></span><span class=tiny3>上臂　<b>' +
        lengthMM +
        ' mm</b></span><span class=tiny>机械臂　<b>3 轴 + 夹爪</b></span><span class=grow></span><span class=muted>运动学预览 · 未接入飞控与动力学</span>',
    );
  }
  function setPlay(on) {
    playing = on;
    cancelAnimationFrame(raf);
    lastTime = 0;
    demoButton(on ? 'pause' : clock === 0 || clock === 12000 ? 'grasp' : 'resume');
    html('go', I(on ? 'pause' : 'play'));
    $('go').title = on ? '暂停' : '播放';
    if (on) raf = requestAnimationFrame(run);
  }
  function run(t) {
    if (!playing) return;
    if (lastTime) clock = Math.min(12000, clock + (t - lastTime) * +$('speed').value);
    lastTime = t;
    draw();
    if (clock >= 12000) {
      setPlay(false);
      draw();
    } else raf = requestAnimationFrame(run);
  }
  function seek(ms) {
    manual = false;
    clock = ms;
    setPlay(false);
    draw();
  }
  function switchView(m) {
    if (playing) {
      if (mode === 'work') stop();
      else setPlay(false);
    }
    if (alone && m === 'solo') {
      setView(m);
      resize();
      return;
    }
    if (explode) {
      explode = false;
      tools();
    }
    if (mode === 'work') {
      if (q.join(',') !== previousJoints) {
        manual = true;
        clock = 0;
      }
    }
    mode = m;
    document.body.className = m;
    setView(m);
    if (m === 'work') {
      tools();
      previousJoints = q.join(',');
      panel();
      lower();
      foot();
      lib();
      stop();
    } else {
      setPlay(false);
    }
    resize();
    draw();
  }
  let previousJoints = '';
  function setup() {
    html('dockTitle', I('cube') + '组装车间');
    html('fTitle', I('plane') + '<b>飞行预览</b><div class=divider></div><span>试飞场 · 抓取台</span>');
    html(
      'compass',
      '<svg viewBox="0 0 84 84"><g id=rose>' +
        Array.from(
          { length: 36 },
          (_, i) =>
            '<path d="M42 4V' +
            (i % 3 == 0 ? 10 : 7) +
            '" stroke="#bccede" transform="rotate(' +
            i * 10 +
            ' 42 42)"/>',
        ).join('') +
        '<g font-size="10" fill="#edf7ff" text-anchor="middle"><text x="42" y="20" fill="#ffae5e">N</text><text x="68" y="46">E</text><text x="16" y="46">W</text><text x="42" y="71">S</text></g></g><path fill="#ff964b" d="m42 24 12 29-12-6-12 6z"/><path d="M42 24v23l-12 6z" fill="white"/></svg>',
    );
    html(
      'titleA',
      I('settings') + '装配参数 <span class=grow></span><span id=flag>' + I('link') + '联动已开启</span>',
    );
    html(
      'titleB',
      I('arm') +
        '关节调试 <small class=dksub>拖动滑块可手动接管</small><span class=grow></span><button id=jogReset>恢复初始姿态</button>',
    );
    $('jogReset').onclick = () => {
      targets = [...def];
      seek(0);
    };
    html(
      'jogs',
      sliders
        .map(
          (s, i) =>
            '<label class=row><span>' +
            s +
            '</span>' +
            slider('range' + i, q[i], ...ranges[i]) +
            '<output id=num' +
            i +
            '></output></label>',
        )
        .join(''),
    );
    sliders.forEach(
      (_, i) =>
        ($('range' + i).oninput = e => {
          setPlay(false);
          manual = true;
          clock = 0;
          hold.set(0, 0, 0);
          q[i] = +e.target.value;
          targets = [...q];
          draw();
        }),
    );
    html('motorSelect', mnames.map((n, i) => '<option>M' + (i + 1) + ' · ' + n + '电机</option>').join(''));
    $('motorSelect').onchange = e => {
      mi = e.target.selectedIndex;
      gizmo.focus(mi);
      cur = 'motor';
      draw();
    };
    $('propSelect').replaceChildren(...dyn.map((_, i) => new Option(powerName(i))));
    $('propSelect').onchange = e => {
      setPower(e.target.selectedIndex);
      draw();
    };
    $('lenSelect').onchange = e => {
      let l = +e.target.value;
      lengthMM = l;
      rig.resizeArm(l);
      parts.arm[4] = l + ' mm';
      parts.arm[1] = '机械臂 · ' + l + ' mm';
      draw();
    };
    $('scrub').oninput = e => seek(+e.target.value);
    html('restart', I('reset'));
    $('restart').onclick = () => seek(0);
    for (let [i, t] of sec.entries()) {
      let a = document.createElement('i');
      a.style.left = t / 120 + '%';
      $('ticks').append(a);
      let b = btn('phaseButtons', '', phases[i], () => seek(t + 10));
      b.dataset.n = i;
    }
    $('go').onclick = () => {
      if (!playing && (clock >= 12000 || manual)) {
        manual = false;
        clock = 0;
      }
      setPlay(!playing);
    };
    html('closeHUD', I('eye'));
    $('closeHUD').onclick = () => $('flight').classList.toggle('minimal');
    ['跟随', '全景', '俯视', '夹爪'].forEach((n, i) => btn('flybuttons', '', n, () => camFocus(i), i === 0));
    btn(
      'switches',
      'grid',
      '网格',
      () => {
        grid.visible = !grid.visible;
        tools();
        draw();
        $('switches').children[0].classList.toggle('active', grid.visible);
      },
      true,
    );
    btn('switches', 'focus', '桨盘', () => {
      measure = !measure;
      tools();
      draw();
      $('switches').children[1].classList.toggle('active', measure);
    });
    btn(
      'switches',
      'cube',
      '结构',
      () => {
        switchView('work');
        select('tube');
      },
      false,
      '机身材料与结构参数',
    ).id = 'openStructure';
    btn('switches', 'layers', '＋ 圆管', () => addPart('tube')).id = 'openBuild';
    btn('switches', 'focus', '移动', () => gizmo.toggle(!gizmo.active || gizmo.rotating)).dataset.move = '';
    btn('switches', 'reset', '旋转', () => gizmo.toggle(!gizmo.rotating, true)).dataset.rotate = '';
    btn('switches', 'fit', '', () => resetView(0), false, '恢复装配视角');
    const orig = $('play').onclick,
      origreset = $('reset').onclick;
    $('play').onclick = () => {
      if (alone) {
        orig();
        return;
      }
      if (mode === 'work') switchView('dual');
      $('go').click();
    };
    $('reset').onclick = () => {
      clock = 0;
      manual = false;
      motion.set(0, 0, 0);
      lastMove.set(0, 0, 0);
      origreset();
      camFocus(0);
      if (alone) setView('work');
      if (mode !== 'work') setPlay(false);
      $('switches').children[0].classList.add('active');
      $('switches').children[1].classList.remove('active');
    };
    window.addEventListener(
      'keydown',
      e => {
        if (mode === 'work' || dlg.open || $('mapping').open || e.target.closest('input,button,select')) return;
        if (e.code === 'Space') {
          e.preventDefault();
          $('go').click();
        }
      },
      { signal },
    );
    camFocus(0);
    orbit.addEventListener('change', drawFlight);
    ready = true;
    switchView('dual');

    watchSize(signal, flight, () => {
      if (mode !== 'work') draw();
    });
  }
  ownScene(signal, r, ctl, sc);
  ownScene(signal, fr, orbit, outdoor);
  signal.addEventListener(
    'abort',
    () => {
      ready = false;
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      cancelAnimationFrame(anim);
    },
    { once: true },
  );
  setup();

  function assemblyState() {
    return {
      prop: propID,
      upperMm: lengthMM,
      joints: targets,
      standalone: alone,
      offsets,
      booms,
      frame: alone ? { ...design, bench: true } : design,
    };
  }
  function loadAssembly(assembly) {
    loadingAssembly = true;
    try {
      setMode(assembly.standalone);
      setPower(assembly.prop);
      lengthMM = assembly.upperMm;
      rig.resizeArm(lengthMM);
      parts.arm[4] = lengthMM + ' mm';
      parts.arm[1] = '机械臂 · ' + lengthMM + ' mm';
      q.splice(0, 4, ...assembly.joints);
      targets = [...q];
      offsets.splice(0, offsets.length, ...(assembly.offsets ?? zeroOffsets()));
      booms.splice(0, 4, ...(assembly.booms ?? defaultFrame()));
      const frame = assembly.frame ?? fromLegacy(assembly.gear, booms, offsets);
      design.items = alone && !frame.bench ? [] : frame.items;
      design.poses = frame.poses;
      if (!alone && frame.plates) design.plates = frame.plates;
      else delete design.plates;
      bindOffsets();
      gizmo.focus(alone ? 9 : 3);
      manual = !alone && q.join(',') !== def.join(',');
    } finally {
      loadingAssembly = false;
    }
  }
  loadAssembly(readProject());
  sync = model;
  if (alone) mode = 'work';
  switchView('work');
  watchSize(signal, main, resize);
  serveWorkshopMcp({
    signal,
    current: assemblyState,
    replace(assembly) {
      loadAssembly(assembly);
      editor.reset();
      if (alone && mode !== 'work') switchView('work');
      else refresh();
      // The editor can be hidden or in a narrow layout where resize skips draw.
      sync.update(assemblyState(), false);
    },
    busy: () => gizmo.dragging || !!document.querySelector('dialog[open]'),
    parts: query => partPage(library.findParts(query.query ?? '', query.kind), query),
    details: () => ({
      mounts: treeNames,
      propellers: propellers.map(({ bench, diameter, pitch }) => ({
        id: bench.prop,
        motor: bench.motor,
        bench: bench.id,
        diameterIn: diameter,
        pitchIn: pitch,
      })),
    }),
    sync,
  });

  function readProject() {
    const arm = id === 'arm';
    try {
      const saved = JSON.parse(localStorage.getItem(arm ? armKey : quadKey) || localStorage.getItem(quadKey));
      checkAssembly(saved);
      if (saved.standalone === arm) return saved;
      // Seed the second project once, preserving the assembly from before the split.
      if (!arm && !localStorage.getItem(armKey)) localStorage.setItem(armKey, JSON.stringify(saved));
      return { ...saved, standalone: arm, joints: [...(arm ? standalone : def)] };
    } catch {
      return arm ? { ...initialAssembly, standalone: true, joints: [...standalone] } : initialAssembly;
    }
  }
  function snapshot() {
    const { bench } = propellers[propID];
    let propInfo = rotorPack.parts.find(x => x.id === bench.prop);
    let mInfo = rotorPack.parts.find(x => x.id === bench.motor);
    let diameter = propInfo.parameters.diameter_in;
    return {
      format: 'workshop.mapping/1',
      runtimeReloaded: false,
      model: projectModel(id),
      ...(alone
        ? {}
        : {
            motorId: mInfo.id,
            propellerId: propInfo.id,
            benchId: bench.id,
            voltage_V: bench.voltage_V,
            source: bench.source,
          }),
      visual: {
        diameter_mm: +(diameter * 25.4).toFixed(2),
        tip_gap_mm: +gapMm(propID, offsets, booms, design).toFixed(2),
        upperArm_mm: lengthMM,
      },
      assemblyFrame: design,
      structure: layout(design),
      offsets_mm: Object.fromEntries(mountLabels.map((name, i) => [name, offsets[i]])),
      targets,
      parameters: {
        jsbsim: { diameter_in: diameter, velocityconstant_rpm_V: mInfo.parameters.kv_rpm_V },
        urdf: { joint: 'elbow', offset_m: +(lengthMM / 1000).toFixed(4) },
      },
      pose: { joint_deg: q.slice(0, 3), opening_mm: q[3], mode: manual ? 'manual' : phases[phase] },
      reference65: bench.samples.find(x => x.throttle_pct === 65),
    };
  }
  function reflect() {
    let o = snapshot();
    $('mapProp').selectedIndex = propID;
    $('mapLength').value = lengthMM;
    let rows = [
      ['JSBSim', '四轴动力组合 · ' + o.benchId, powerName(propID)],
      ['三维模型', '桨盘直径', o.visual.diameter_mm.toFixed(1) + ' mm'],
      ['几何检查', '相邻桨尖间隙', o.visual.tip_gap_mm.toFixed(1) + ' mm'],
      ['动力台架', '22.2 V · 65% 单轴静推', o.reference65.thrust_N.toFixed(2) + ' N'],
      ['JSBSim', 'propeller / diameter', o.parameters.jsbsim.diameter_in + ' in'],
      ['JSBSim', 'motor / velocityconstant', o.parameters.jsbsim.velocityconstant_rpm_V + ' rpm/V'],
      ['MuJoCo / URDF', '肩轴到肘轴的距离', o.parameters.urdf.offset_m.toFixed(3) + ' m'],
      ['姿态预览', 'J1 / J2 / J3', q.slice(0, 3).join('° / ') + '°'],
    ];
    if (alone) rows.splice(0, 6);
    else {
      const { mass, cg } = balance(propID, offsets, booms, undefined, design);
      rows.push([
        '自由装配',
        '圆管 / 管夹 / 独立板',
        tubeCount() + ' / ' + clampCount() + ' / ' + plateCount() + ' · ' + frameWeight().toFixed(1) + ' g',
      ]);
      if (installedSensors().length)
        rows.push([
          '感知与定位',
          installedSensors().length + ' 件',
          installedSensors()
            .reduce((m, p) => m + p.params.mass_g, 0)
            .toFixed(1) + ' g',
        ]);
      if (fasteners().length)
        rows.push([
          '螺钉与螺栓',
          fasteners().length + ' 件',
          fasteners()
            .reduce((sum, p) => sum + fastenerMass(p.params).grams, 0)
            .toFixed(3) + ' g',
        ]);
      rows.push(
        ['JSBSim', '机体质量 · 不含机械臂', mass.toFixed(4) + ' kg'],
        ['重心', 'X / Y / Z', cg.map(x => x.toFixed(1)).join(' / ') + ' mm'],
      );
      for (const { item, center, grams } of layout(design))
        rows.push([pieceLabel(item), center.map(x => x.toFixed(1)).join(' / ') + ' mm', grams.toFixed(2) + ' g']);
    }
    rows.push(['模型目标', 'J1 / J2 / J3 / 夹爪', targets.slice(0, 3).join('° / ') + '° / ' + targets[3] + ' mm']);
    offsets.forEach((o, i) => {
      if (o.some(Boolean) && (!alone || i >= 9))
        rows.push([mountLabels[i], 'X / Y / Z 偏移', o.join(' / ') + ' mm']);
    });
    html('syncRows', rows.map(a => '<tr>' + a.map(b => '<td>' + b + '</td>').join('') + '</tr>').join(''));
  }

  function locate(id) {
    const [kind, value] = id.split('-');
    const index = kind === 'mount' ? +value : baseCount + design.items.findIndex(p => p.id === +value);
    $('q').value = '';
    closed.clear();
    choose(index);
    $('lib').querySelector('.piece.active')?.scrollIntoView({ block: 'nearest' });
  }
  $('review').onclick = () => review();
  function review(id = '') {
    $('mapProp').parentElement.hidden = alone;
    $('mapProp').parentElement.style.display = alone ? 'none' : 'flex';
    if (mode !== 'work') setPlay(false);
    else stop();
    draw();
    html('mapProp', $('propSelect').innerHTML);
    if (![...$('lenSelect').options].some(o => +o.value === lengthMM))
      $('lenSelect').add(new Option(lengthMM + ' mm', lengthMM));
    html('mapLength', $('lenSelect').innerHTML);
    reflect();
    $('syncHelp').textContent = alone
      ? '固定底座使用 MuJoCo 和 URDF。关节、夹爪及各连杆质量见零件对应。'
      : '四路动力按 22.2 V 单桨静推数据拟合，低于 50% 油门采用估算，未校准前飞。机体采用对角惯量近似。修改后需重新加载模型。';
    mapping.open(id);
  }
  function applyMapping(s, t) {
    $(t).value = $(s).value;
    $(t).dispatchEvent(new Event('change'));
    if (mode === 'work') {
      lib();
      panel();
      foot();
      lower();
    }
    reflect();
    mapping.refresh();
  }
  $('mapProp').onchange = () => applyMapping('mapProp', 'propSelect');
  $('mapLength').onchange = () => applyMapping('mapLength', 'lenSelect');
  $('exportMapping').onclick = () => {
    let a = document.createElement('a');
    a.download = 'workshop.json';
    const report = snapshot();
    report.bindings = JSON.parse(compileAssembly(assemblyState())['assembly.json']).bindings;
    if (alone) {
      delete report.reference65;
      delete report.parameters.jsbsim;
      delete report.visual.diameter_mm;
      delete report.visual.tip_gap_mm;
    }
    a.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  return {
    catalog: actions,
    current: assemblyState,
    locate,
    tree: lib,
    view: switchView,
    stop: () => (mode === 'work' ? stop() : setPlay(false)),
  };
}
