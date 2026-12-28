import { Group, BoxHelper, Raycaster, Vector2 } from 'three';
import { $, btn, I, escHTML } from './ui';
import { placement } from './placement';
import { memberTools } from './memberTools';
import { memberMeshes } from './rig';
import { sensorGuide } from './sensorGuide';
import { partsPanel } from './partsPanel';
import { sensorDef } from './sensors';
import { label, layout, baseCount } from './construction';
import { memberFrame } from './additions';

// A preset keeps its own mechanism. The same part graph, editor, and millimetre
// geometry used by the quad are mounted at the preset's body datum.
export function freeAssembly({ id, signal, catalog, treeVisible, state, toolbar, renderTree }) {
  const design = memberFrame();
  const root = new Group();
  root.name = 'workshop-additions';
  const { members, fitMembers } = memberMeshes(root);
  const guide = sensorGuide(root);
  const outline = new BoxHelper(undefined, 0x117aff);
  outline.material.depthTest = false;
  outline.material.transparent = true;
  outline.material.opacity = 0.65;
  outline.renderOrder = 1000;
  let camera,
    draw,
    project,
    selected,
    timer,
    resetting = false;
  const selectedPiece = () => design.items.find(p => p.id === selected);
  const section = document.createElement('section');
  section.id = 'free-parts';
  const controls = document.createElement('div');
  controls.id = 'free-tools';
  const gizmo = placement({
    signal,
    mounts: [],
    members,
    frame: design,
    offsets: [],
    camera: () => camera,
    select: choose,
    change(finished) {
      if (resetting) return;
      if (finished) refresh();
      else paint();
    },
  });
  const editor = memberTools({
    design,
    catalog,
    treeVisible,
    selectedPiece,
    gizmo,
    refresh,
    toast,
    selectAfterEdit(index) {
      if (design.items[index - baseCount]) choose(index);
      else {
        leave();
        refresh();
      }
    },
    fallback: -1,
    panel: 'free-part',
    pause: () => project.stop?.(),
    ensureWork() {
      if (state.view !== 'work') project.view('work');
      project.stop?.();
    },
    installFrame(frame) {
      design.items = frame.items;
    },
    placeNew(p) {
      // W6 starts with its top cover above the hip datum.
      if (id === 'w6') p.position[2] = Math.max(88, p.position[2]);
      if (id === 'f450') {
        if (p.kind === 'sensor') p.position[2] = Math.min(75, p.position[2]);
        if (p.kind === 'plate') p.position[2] = 60;
      }
    },
  });

  function toast(message) {
    clearTimeout(timer);
    $('toast').textContent = message;
    $('toast').style.display = 'block';
    timer = setTimeout(() => ($('toast').style.display = 'none'), 2600);
  }
  function title(p) {
    const detail =
      p.kind === 'catalog'
        ? p.ref.model
        : p.kind === 'sensor'
          ? sensorDef(p.device).model
          : p.kind === 'fastener'
            ? p.params.alias || p.params.head
            : p.kind === 'tube'
              ? p.spec.tube
              : p.kind === 'clamp'
                ? p.material
                : '';
    return label(p) + (detail ? ' · ' + detail : '');
  }
  function list() {
    section.replaceChildren();
    section.hidden = !design.items.length;
    if (!design.items.length) return;
    const head = document.createElement('div');
    head.className = 'free-heading';
    head.textContent = '自由装配 · ' + design.items.length + ' 件';
    section.append(head);
    editor.clearButton('free-parts');
    for (const { item, grams } of layout(design)) {
      const name = title(item);
      const line = grams.toFixed(2) + ' g' + (item.parent ? ' · 连接 #' + item.parent : '');
      const button = btn(
        'free-parts',
        'cube',
        '<span>' + escHTML(name) + '<small>' + line + '</small></span>' + I('more'),
        () => locate(item.id),
        selected === item.id,
        name,
      );
      button.dataset.search = [name, item.kind, line, item.device, item.partId, item.ref?.part].join(' ');
      button.dataset.piece = item.id;
      button.classList.add('piece');
    }
  }
  function buttons() {
    controls.replaceChildren();
    btn(
      'free-tools',
      'select',
      '选择',
      () => {
        if (gizmo.active) gizmo.toggle(false);
        else leave();
      },
      !gizmo.active,
    );
    function transform(rotate) {
      if (!design.items.length) return toast('请先从模型库添加零件');
      if (!selectedPiece()) choose(baseCount + design.items.length - 1);
      gizmo.toggle(!gizmo.active || rotate !== gizmo.rotating, rotate);
    }
    btn('free-tools', 'focus', '移动', () => transform(false), gizmo.active && !gizmo.rotating).dataset.move = '';
    btn('free-tools', 'reset', '旋转', () => transform(true), gizmo.rotating).dataset.rotate = '';
    editor.buttons('free-tools');
  }
  function panel() {
    const item = selectedPiece();
    $('inspector').classList.toggle('editing-member', !!item);
    for (const key of ['free-rt', 'free-part', 'free-details']) $(key).replaceChildren();
    if (!item) return;
    partsPanel({
      panel: 'free-',
      frame: design,
      index: gizmo.index,
      offsets: [],
      change: redraw,
      refresh,
      add: editor.addPart,
      select: choose,
      mode: r => gizmo.toggle(true, r),
    });
    btn('free-rt', '', '返回整机', leave).id = 'member-back';
    if (project.reviewMember)
      btn('free-rt', '', '零件对应', () => project.reviewMember('member-' + item.id)).id = 'inspectBinding';
    if (item.kind === 'tube' || item.kind === 'plate') editor.machiningButton(item.kind === 'tube' ? 3 : 2, item);
  }
  function overlay() {
    if (!camera || signal.aborted) return;
    const item = selectedPiece();
    const node = item && members.get(item.id);
    const show = !!node && state.view === 'work';
    outline.visible = show && !gizmo.active;
    if (outline.visible) outline.setFromObject(node);
    gizmo.render(show, false);
  }
  function paint() {
    fitMembers(design);
    const item = selectedPiece();
    const show = item?.kind === 'sensor' && state.view === 'work' && $('sensor-guide')?.ariaPressed === 'true';
    guide(show ? item : null, show ? members.get(item.id) : null);
    overlay();
    draw?.();
  }
  function redraw() {
    list();
    renderTree();
    paint();
    project.membersChanged();
    toolbar();
  }
  function refresh() {
    panel();
    buttons();
    redraw();
  }
  function choose(index) {
    if (!design.items[index - baseCount]) {
      leave();
      return;
    }
    if (state.view !== 'work') project.view('work');
    project.stop?.();
    catalog.library.closeDrawer();
    selected = design.items[index - baseCount].id;
    gizmo.focus(index);
    $('inspector').scrollTop = 0;
    project.unselect?.();
    refresh();
  }
  function locate(id) {
    const i = design.items.findIndex(p => p.id === id);
    if (i < 0) return;
    choose(i + baseCount);
    if (treeVisible()) section.querySelector('[data-piece="' + id + '"]')?.scrollIntoView({ block: 'nearest' });
  }
  function leave() {
    if (selected === undefined && !gizmo.active) return;
    selected = undefined;
    resetting = true;
    if (gizmo.active) gizmo.toggle(false);
    resetting = false;
    panel();
    buttons();
    list();
    renderTree();
    paint();
  }
  function load(items) {
    design.items = memberFrame(items).items;
    editor.reset();
    if (project) {
      leave();
      list();
      buttons();
      renderTree();
      paint();
    }
  }
  function bind(parent, cam, render, scale = 1) {
    if (signal.aborted) return;
    camera = cam;
    draw = render;
    root.scale.setScalar(scale);
    parent.add(root);
    // BoxHelper coordinates are already in world space.
    let scene = parent;
    while (scene.parent) scene = scene.parent;
    scene.add(outline);
    fitMembers(design);
    overlay();
    render();
    return () => {
      root.removeFromParent();
      outline.removeFromParent();
      camera = draw = undefined;
    };
  }
  function pick(ray, distance = Infinity) {
    if (state.view !== 'work') return false;
    const hit = ray.intersectObjects([...members.values()], true)[0];
    if (!hit || hit.distance > distance) return false;
    let node = hit.object;
    while (node && !node.userData.piece) node = node.parent;
    if (!node) return false;
    locate(node.userData.piece);
    return true;
  }
  function bindCanvas(canvas) {
    const start = new Vector2();
    const down = e => start.set(e.clientX, e.clientY);
    const up = e => {
      if (!camera || e.button || start.distanceTo(new Vector2(e.clientX, e.clientY)) > 4) return;
      const b = canvas.getBoundingClientRect(),
        ray = new Raycaster();
      ray.setFromCamera(
        new Vector2((2 * (e.clientX - b.left)) / b.width - 1, 1 - (2 * (e.clientY - b.top)) / b.height),
        camera,
      );
      pick(ray);
    };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointerup', up);
    return () => {
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointerup', up);
    };
  }
  signal.addEventListener(
    'abort',
    () => {
      clearTimeout(timer);
      outline.removeFromParent();
      outline.geometry.dispose();
      outline.material.dispose();
      root.removeFromParent();
      const materials = new Set();
      root.traverse(node => {
        node.geometry?.dispose();
        if (node.material) materials.add(node.material);
      });
      materials.forEach(m => {
        m.map?.dispose();
        m.dispose();
      });
    },
    { once: true },
  );
  return {
    root,
    load,
    bind,
    bindCanvas,
    overlay,
    pick,
    leave,
    locate,
    installedParts() {
      return design.items.map(p => ({
        id: 'member-' + p.id,
        label: label(p),
        kind: p.device ?? p.kind,
        specification: title(p),
        installed: true,
      }));
    },
    get dragging() {
      return gizmo.dragging;
    },
    get items() {
      return design.items;
    },
    get kg() {
      return layout(design).reduce((m, p) => m + p.kg, 0);
    },
    summary(bom) {
      if (!design.items.length) return [];
      const rows = layout(design);
      return [
        '自装 ' + rows.length + ' 件 · ' + rows.reduce((n, p) => n + p.grams, 0).toFixed(2) + ' g',
        ...(bom ? rows.map(({ item, grams }) => title(item) + ' · ' + grams.toFixed(2) + ' g') : []),
      ];
    },
    start(active) {
      project = active;
      project.catalog = editor.actions;
      $('lib').prepend(section);
      $('tools').prepend(controls);
      $('lib').addEventListener(
        'click',
        e => {
          if (!section.contains(e.target)) leave();
        },
        { capture: true, signal },
      );
      if (project.locate) {
        const native = project.locate;
        project.locate = id => (id.startsWith('member-') ? locate(+id.slice(7)) : native(id));
      }
      const nativeSummary = project.summary;
      project.summary = bom => [...this.summary(bom), ...nativeSummary(bom)];
      list();
      buttons();
      paint();
    },
  };
}
