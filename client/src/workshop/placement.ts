import { Object3D, Camera, Vector3 } from 'three';
import { baseCount, mountsExtra, worldPoses, threeQ, quat, label, type Frame } from './construction';
import { mountLabels, type Offset } from './assembly';

const axes = [new Vector3(1, 0, 0), new Vector3(0, 0, -1), new Vector3(0, 1, 0)];
const colors = ['#d73c48', '#07865b', '#1069de'];
const xyz = ['X', 'Y', 'Z'];

interface Options {
  signal: AbortSignal;
  mounts: Object3D[];
  camera: Camera | (() => Camera);
  offsets: Offset[];
  frame: Frame;
  members: Map<number, Object3D>;
  select: (i: number) => void;
  change: (finished: boolean) => void;
}

// Project each local installation axis onto the orthographic viewport.
// During capture retain the original scale even if the camera moves.
export function placement({ signal, mounts, camera, offsets, frame, members, select, change }: Options) {
  const view = document.getElementById('viewport')!;
  const tools = document.createElement('div');
  tools.id = 'mountPanel';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.id = 'mountAxes';
  tools.hidden = true;
  svg.style.display = 'none';
  view.append(svg, tools);
  tools.innerHTML = `<select aria-label="选择零件"></select>
 <div id="mountMode"></div>
 ${xyz.map((s, i) => `<label style="color:${colors[i]}">${s}<input aria-label="${s} 值" type="number" step="any"></label>`).join('')}
 <button title="恢复所选部件的安装位置">归零</button><button title="结束移动">完成</button>`;
  const choices = tools.querySelector('select')!;
  const fields = Array.from(tools.querySelectorAll('input'));
  let rotating = false,
    signature = '',
    pivot = [0, 0];
  const freeOnly = mounts.length === 0;
  let index = freeOnly ? baseCount : 3,
    open = false;
  type Drag = { pointer: number; axis: number; x: number; y: number; value: number; dx: number; dy: number };
  let drag: Drag | null = null;
  let basis: number[][] = [];
  const part = () => frame.items[index - baseCount];
  const current = () =>
    rotating
      ? (part() ?? frame.poses[index]).rotation
      : index < 14
        ? offsets[index]
        : (part() ?? frame.poses[index]).position;
  const clamp = (v: number) =>
    rotating
      ? Math.round((((((v + 180) % 360) + 360) % 360) - 180) * 100) / 100
      : Math.max(-10000, Math.min(10000, Math.round(v * 100) / 100));
  const reset = () => {
    current().fill(0);
    change(true);
  };
  tools.querySelectorAll('button')[0].onclick = reset;
  tools.querySelectorAll('button')[1].onclick = () => toggle(false);
  choices.onchange = () => {
    index = +choices.value;
    select(index);
  };
  fields.forEach(
    (field, i) =>
      (field.onchange = () => {
        current()[i] = clamp(Number(field.value) || 0);
        field.value = String(current()[i]);
        change(true);
      }),
  );
  function toggle(value = !open, rotate = false) {
    rotating = rotate;
    open = value;
    if (open) select(index);
    else change(true);
  }
  function finish(cancel = false) {
    if (!drag) return;
    if (cancel) current()[drag.axis] = drag.value;
    drag = null;
    change(true);
  }
  svg.onpointerdown = (e) => {
    const handle = (e.target as Element).closest('[data-axis]');
    if (!handle || e.button !== 0 || drag) return;
    const axis = Number(handle.getAttribute('data-axis'));
    const [dx, dy] = basis[axis];
    if (!rotating && Math.hypot(dx, dy) < 0.04) return;
    e.preventDefault();
    e.stopPropagation();
    svg.setPointerCapture(e.pointerId);
    drag = { pointer: e.pointerId, axis, x: e.clientX, y: e.clientY, dx, dy, value: current()[axis] };
  };
  svg.onpointermove = (e) => {
    if (!drag || drag.pointer !== e.pointerId) return;
    const { x, y, dx, dy, axis, value } = drag;
    if (rotating) {
      const angle = (u: number, v: number) => Math.atan2(v - pivot[1], u - pivot[0]);
      const delta = ((angle(e.clientX, e.clientY) - angle(x, y)) * 180) / Math.PI;
      current()[axis] = clamp(e.shiftKey ? Math.round((value - delta) / 15) * 15 : value - delta);
    } else current()[axis] = clamp(value + ((e.clientX - x) * dx + (e.clientY - y) * dy) / (dx * dx + dy * dy));
    change(false);
  };
  svg.onpointerup = (e) => {
    if (drag?.pointer === e.pointerId) finish();
  };
  svg.onlostpointercapture = () => finish();
  svg.onpointercancel = () => finish(true);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && drag) finish(true);
  }, { signal });
  function render(visible: boolean, alone: boolean) {
    tools.hidden = !(open && visible) || (freeOnly && !frame.items.length);
    svg.style.display = tools.hidden ? 'none' : 'block';
    if (tools.hidden) return;
    const available = (i: number) => i >= baseCount || (!freeOnly && (!alone || (i >= 9 && i <= 13)));
    if (!available(index) || index >= baseCount + frame.items.length) index = freeOnly ? baseCount : alone ? 9 : 3;
    const names = [...mountLabels, ...mountsExtra, ...frame.items.map(label)];
    const sig = names.join('/') + alone;
    if (sig !== signature) {
      choices.replaceChildren(
        ...names.flatMap((name, i) => {
          if (freeOnly && i < baseCount) return [];
          const o = new Option(name, String(i));
          o.disabled = !available(i);
          return o;
        }),
      );
      signature = sig;
    }
    tools.querySelector('#mountMode')!.textContent = rotating
      ? '旋转 · °  Shift 15°'
      : (index < baseCount
          ? '安装偏移'
          : part()?.pivot
            ? '支点位置'
            : part()?.parent
              ? '相对位置'
              : part()?.kind === 'fastener' ? '安装面位置' : '中心位置') + ' · mm';
    choices.value = String(index);
    fields.forEach((f, i) => {
      if (f !== document.activeElement) f.value = String(+current()[i].toFixed(3));
    });
    const p = part();
    const node = p ? members.get(p.id) : mounts[index];
    if (!node) return;
    const parentRotation = p?.parent ? threeQ(quat(worldPoses(frame).get(p.parent)!.rotation)) : undefined;
    const origin =
      p?.kind === 'tube' && p.pivot
        ? node.localToWorld(new Vector3(0, 0, (-p.pivot * p.spec.length) / 2))
        : node.getWorldPosition(new Vector3());
    const project = (p: Vector3) => {
      p.project(typeof camera === 'function' ? camera() : camera);
      return [((1 + p.x) * view.clientWidth) / 2, ((1 - p.y) * view.clientHeight) / 2];
    };
    const [x, y] = project(origin.clone());
    const rect = view.getBoundingClientRect();
    pivot = [x + rect.left, y + rect.top];
    basis = axes.map((a) => {
      // On the fixed bench the pedestal is upright; its mount is in world coordinates.
      const axis = a.clone();
      if (parentRotation) axis.applyQuaternion(parentRotation);
      // Apply the full parent transform, including the mm-to-m scale on aircraft.
      if (!(alone && index === 9)) {
        const parent = node.parent!;
        axis.applyMatrix4(parent.matrixWorld).sub(new Vector3().setFromMatrixPosition(parent.matrixWorld));
      }
      const [u, v] = project(origin.clone().add(axis));
      return [u - x, v - y];
    });
    svg.innerHTML =
      basis
        .map(([dx, dy], i) => {
          if (rotating) {
            const r = 46 + i * 21,
              a = ((-40 + i * 120) * Math.PI) / 180,
              u = x + r * Math.cos(a),
              w = y + r * Math.sin(a);
            return `<g data-axis="${i}" style="cursor:grab;pointer-events:all">
            <circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="transparent" stroke-width="16" style="pointer-events:stroke"/>
            <circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${colors[i]}" stroke-width="2.5" style="pointer-events:stroke"/>
            <circle cx="${u}" cy="${w}" r="11" fill="${colors[i]}" stroke="white" stroke-width="2"/>
            <text x="${u}" y="${w + 4}" text-anchor="middle" fill="white" font-weight="bold">${xyz[i]}</text></g>`;
          }
          const scale = Math.hypot(dx, dy);
          if (scale < 0.04) return '';
          const x1 = x + (dx * 84) / scale,
            y1 = y + (dy * 84) / scale;
          const color = colors[i];
          return `<g data-axis="${i}" style="cursor:grab;pointer-events:all">
       <line x1="${x}" y1="${y}" x2="${x1}" y2="${y1}" stroke="transparent" stroke-width="18"/>
       <line x1="${x}" y1="${y}" x2="${x1}" y2="${y1}" stroke="white" stroke-width="6"/>
       <line x1="${x}" y1="${y}" x2="${x1}" y2="${y1}" stroke="${color}" stroke-width="3"/>
       <circle cx="${x1}" cy="${y1}" r="13" fill="${color}" stroke="white" stroke-width="2"/>
       <text x="${x1}" y="${y1 + 4}" fill="white" text-anchor="middle" font-weight="700">${xyz[i]}</text></g>`;
        })
        .join('') + `<circle cx="${x}" cy="${y}" r="5" fill="#fff" stroke="#32455e" stroke-width="2"/>`;
  }
  return {
    render,
    toggle,
    get dragging() {
      return !!drag;
    },
    get rotating() {
      return rotating && open;
    },
    get active() {
      return open;
    },
    focus(i: number) {
      if (!drag) index = i;
    },
    get index() {
      return index;
    },
  };
}
