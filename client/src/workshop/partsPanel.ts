import { matNames } from './machining/profile';
import { validateJob, tubeJob } from './machining/jobs';
import { weight } from './machining/mass';
import { sensorDef } from './sensors';
import { sensorPanel } from './sensorPanel';
import { fastenerMass } from './fasteners';
import {
  type Frame,
  type Piece,
  baseCount,
  setPivot,
  attach,
  detach,
  label,
  resizeClamps,
  worldPoses,
} from './construction';
import { type Offset, mountLabels } from './assembly';
import { analyzeBoom, clampMass, material, memberLimits, checkBoom } from './structure';
import { mountsExtra } from './construction';
const el = (id: string) => document.getElementById(id)!;
const field = (id: string) => el('member-' + id) as HTMLInputElement;
const xyz = ['X', 'Y', 'Z'];
const caption = (n: number) => String(+n.toFixed(3));
type Options = {
  panel?: string;
  frame: Frame;
  index: number;
  offsets: Offset[];
  change: () => void;
  refresh: () => void;
  select: (i: number) => void;
  add: (what: string) => void;
  mode: (rotate: boolean) => void;
};
export function partsPanel({ panel: prefix = '', frame, index, offsets, change, refresh, add, select, mode }: Options) {
  const p = frame.items[index - baseCount];
  const pose = p ?? frame.poses[index];
  if (!pose) return;
  const top = el(prefix + 'part');
  const main = el(prefix + 'details');
  const names = [...mountLabels, ...mountsExtra, ...frame.items.map(label)];
  const title = names[index];
  const input = (key: string, value: number, step: number | string = 'any') =>
    `<input type="number" required id="member-${key}" step="${step}" value="${caption(value)}">`;
  if (p) {
    el(prefix + 'rt').innerHTML = '零件属性<span class="grow"></span><small>自由装配</small>';
    top.innerHTML = `<select aria-label="选择装配零件" id="member-picker"></select>
  <div class="build-actions"><button id="member-copy">复制</button><button id="member-delete">移除</button><button id="member-clamp">＋ 管夹</button></div>`;
    field('picker').replaceChildren(...frame.items.map((t, i) => {
      const detail = t.kind === 'catalog' ? t.ref.model : t.kind === 'sensor' ? sensorDef(t.device).model
        : t.kind === 'fastener' ? t.params.alias || t.params.head
        : t.kind === 'plate' ? matNames[t.plate.mat]
        : material(t.kind === 'tube' ? t.spec.tube : t.material).category;
      return new Option(label(t) + ' · ' + detail, String(i + baseCount), false, t === p);
    }));
    field('picker').onchange = () => select(+field('picker').value);
    for (const k of ['copy', 'delete', 'clamp']) field(k).onclick = () => add(k);
    const connection = `  <section><div class="boom-head"><b>连接</b><small>${p.parent ? '跟随 #' + p.parent : '机身坐标'}</small></div>
  <select id="member-parent" aria-label="连接目标"><option value="">独立安装</option>${frame.items
    .filter((t) => t !== p)
    .map((t) => `<option value="${t.id}" ${p.parent === t.id ? 'selected' : ''}>${label(t)}</option>`)
    .join('')}</select>
  <div class="build-actions">${['起点', '中心', '末端'].map((s, i) => `<button data-snap="${i - 1}">吸附${s}</button>`).join('')}</div>
  <div id="member-world"></div></section>
`;
    if (p.kind === 'catalog') {
      field('clamp').hidden = true;
      main.innerHTML = `<div class="boom-panel"><section>
        <div class="boom-head"><b id="mass-model"></b></div>
        <small id="mass-reference"></small>
        <label>质量 (g) ${input('grams', p.grams)}</label>
        <p>有三维模型时显示参考外形，其余用橙色标记表示质心。按固定件安装，不启用驱动、电气或碰撞。</p>
        </section>${connection}</div>`;
      el('mass-model').textContent = p.ref.vendor + ' · ' + p.ref.model;
      el('mass-reference').textContent = p.ref.category + ' · ' + p.ref.part;
      const grams = field('grams');
      grams.value = String(p.grams);
      grams.onchange = () => {
        if (!(grams.valueAsNumber > 0 && grams.valueAsNumber <= 1e6)) {
          el('pose-error').textContent = '质量应大于 0 且不超过 1000000 g';
          grams.value = String(p.grams);
          return;
        }
        el('pose-error').textContent = '';
        p.grams = grams.valueAsNumber;
        change();
      };
    } else if (p.kind === 'fastener') {
      const a = p.params;
      field('clamp').textContent = '修改规格';
      field('clamp').onclick = () => add('edit-fastener');
      main.innerHTML = `<div class="boom-panel"><section>
        <div class="boom-head"><b>${a.head}</b><small id="member-grams">${+fastenerMass(a).grams.toPrecision(4)} g</small></div>
        <div class="spec">材质<b>${a.material} · ${a.density_kg_m3} kg/m³</b></div>
        <div class="spec">螺距 / 螺纹长<b>${a.pitch_mm} / ${a.thread_mm} mm</b></div>
        <div class="spec">${a.head === '外六角头' ? '对边宽' : '头径'} / 头高<b>${a.head_size_mm} / ${a.head_height_mm} mm</b></div>
        <p>安装面为${a.head === '十字沉头' ? '沉头顶面' : '头下支承面'}，杆端沿局部 −Z。请核对孔径和安装深度。</p>
        </section>${connection}</div>`;
    } else if (p.kind === 'sensor') {
      field('clamp').textContent = '恢复规格';
      sensorPanel(p, main, connection, change, refresh);
    } else if (p.kind === 'plate') {
      const a = p.plate;
      field('clamp').hidden = true;
      main.innerHTML = `<div class="boom-panel"><section>
        <div class="boom-head"><b>${matNames[a.mat]}</b><small id="member-grams">${weight(a)[1].toFixed(2)} g</small></div>
        <div class="spec">宽 × 长 × 厚<b>${a.w} × ${a.h} × ${a.t} mm</b></div>
        <div class="spec">孔槽特征<b>${a.features.length} 组</b></div>
        </section>${connection}</div>`;
    } else {
      const dimensions =
        p.kind === 'tube' ? (['length', 'diameter', 'wall'] as const) : (['diameter'] as const);
      const b = p.kind === 'tube' ? p.spec : p;
      const opt =
        p.kind === 'tube'
          ? ['碳管 · 拉挤碳纤维', '铝管 · 6061-T6']
          : ['金属管夹 · 6061-T6', '非金属管夹 · PA6'];
      main.innerHTML = `<div class="boom-panel">
  <section><div class="boom-head"><b>${p.kind === 'tube' ? '圆管规格' : '管夹规格'}</b><small id="member-grams"></small></div>
  <select id="member-material" aria-label="材料"><option>${opt[0]}</option><option>${opt[1]}</option></select>
  <div class="boom-dims">${dimensions.map((k) => `<label>${k === 'length' ? '长度' : k === 'wall' ? '壁厚' : p.kind === 'tube' ? '外径' : '孔径'}<div>${input(k, (b as any)[k], memberLimits[k][2])}<small>mm</small></div></label>`).join('')}</div></section>
  ${p.kind === 'tube' ? `<label>旋转支点<select id="member-pivot">${['起点', '中点', '末端'].map((x, i) => `<option value="${i - 1}" ${(p.pivot ?? 0) === i - 1 ? 'selected' : ''}>${x}</option>`).join('')}</select></label>` : ''}
  ${connection}
  ${p.kind === 'tube' ? `<section><div class="boom-head"><b>单管悬臂试算</b><small>夹持 20 mm</small></div><label>端载 N ${input('load', p.spec.load, 0.1)}</label><div id="member-results"></div>${p.machining?.features.length ? '<small>按整管截面试算，未计入孔槽削弱。</small>' : ''}</section>` : ''}</div>`;
      const mat = field('material') as unknown as HTMLSelectElement;
      mat.selectedIndex = p.kind === 'tube' ? +(p.spec.tube === 'AL6061-T6') : +(p.material === 'CLAMP-PA6');
      function stats(t: Piece) {
        if (t.kind === 'tube') {
          const a = analyzeBoom(t.spec, true);
          field('grams').textContent =
            (t.machining ? weight(tubeJob(t.spec, t.machining))[1] : a.tubeG).toFixed(2) + ' g';
          field('results').innerHTML = [
            ['抗弯刚度 EI', a.flexuralRigidityNm2, 'N·m²'],
            ['端部挠度', a.deflectionMm, 'mm'],
            ['根部应力', a.stressMPa, 'MPa'],
            ['名义应力比', a.utilization * 100, '%'],
          ]
            .map(([k, v, u]) => `<div class="spec">${k}<b>${Number(v).toFixed(2)} ${u}</b></div>`)
            .join('');
        } else if (t.kind === 'clamp')
          field('grams').textContent = clampMass(t.diameter, t.material).toFixed(2) + ' g';
        const pose = worldPoses(frame).get(t.id)!;
        field('world').textContent = '机身坐标  ' + pose.position.map(caption).join(' / ') + ' mm';
      }
      stats(p);
      const update = () => {
        try {
          if (p.kind === 'tube') {
            const next = {
              ...p.spec,
              tube: mat.selectedIndex ? ('AL6061-T6' as const) : ('CFRP-UD' as const),
            };
            for (const k of ['length', 'wall', 'diameter', 'load'] as const) next[k] = field(k).valueAsNumber;
            checkBoom(next, memberLimits);
            if (p.machining) {
              if (p.spec.length !== next.length || p.spec.diameter !== next.diameter)
                throw Error('请在零件加工中修改成品长度与外径，保持 A 端定位');
              validateJob(tubeJob(next, p.machining), 'tube');
              if (next.tube !== p.spec.tube) delete p.machining.rho;
            }
            Object.assign(p.spec, next);
            resizeClamps(frame, p);
          } else {
            const d = field('diameter').valueAsNumber;
            if (!(d >= 6 && d <= 100 && Number.isInteger(2 * d)))
              throw Error('孔径范围 6–100 mm，步长 0.5 mm');
            p.material = mat.selectedIndex ? 'CLAMP-PA6' : 'CLAMP-AL';
            p.diameter = d;
          }
          stats(p);
          el('pose-error').textContent = '';
          change();
        } catch (e) {
          el('pose-error').textContent = (e as Error).message;
        }
      };
      if (p.kind === 'tube' && p.machining) {
        for (const key of ['length', 'diameter']) {
          field(key).readOnly = true;
          field(key).title = '请在零件加工中修改，保持 A 端定位';
        }
      }
      mat.onchange = update;
      main.querySelectorAll('input').forEach((e) => (e.oninput = update));
      if (p.kind === 'tube')
        field('pivot').onchange = () => {
          setPivot(p, +field('pivot').value);
          refresh();
        };
    }
    field('world').textContent =
      '机身坐标  ' + worldPoses(frame).get(p.id)!.position.map(caption).join(' / ') + ' mm';
    const showStations = () => {
      if (p.kind !== 'fastener') return;
      const target = frame.items.find(t => t.id === Number(field('parent').value));
      const names = target?.kind === 'clamp' ? ['左孔', '中心', '右孔'] : ['起点', '中心', '末端'];
      main.querySelectorAll<HTMLButtonElement>('[data-snap]').forEach((button, i) => {
        button.textContent = '吸附' + names[i];
        button.hidden = i !== 1 && target?.kind !== 'clamp' && target?.kind !== 'tube';
      });
    };
    showStations();
    field('parent').onchange = () => {
      showStations();
      if (!field('parent').value) {
        detach(frame, p);
        refresh();
      }
    };
    main.querySelectorAll<HTMLButtonElement>('[data-snap]').forEach(
      (button) =>
        (button.onclick = () => {
          const other = frame.items.find((t) => t.id === Number(field('parent').value));
          if (!other) {
            el('pose-error').textContent = '请先选择连接目标';
            return;
          }
          try {
            attach(frame, p, other, Number(button.dataset.snap));
            refresh();
          } catch (e) {
            el('pose-error').textContent = (e as Error).message;
          }
        }),
    );
  }
  const position = index < 14 ? offsets[index] : pose.position;
  const panel = document.createElement('div');
  panel.className = 'pose-fields';
  panel.innerHTML = `<div class="boom-head"><b>${p ? (p.pivot ? '支点位置' : p.parent ? '相对位置' : p.kind === 'fastener' ? '安装面位置' : '中心位置') : title}</b><small>mm / °</small></div>
 ${[position, pose.rotation].map((vec, j) => `<div><button id="member-${j ? 'rotate' : 'move'}">${j ? '旋转' : '移动'}</button>${xyz.map((a, i) => `<label>${a}${input((j ? 'r' : 'p') + i, vec[i])}</label>`).join('')}</div>`).join('')}<small id="pose-error" role="alert"></small>`;
  top.append(panel);
  field('move').onclick = () => mode(false);
  field('rotate').onclick = () => mode(true);
  [position, pose.rotation].forEach((v, j) =>
    xyz.forEach((_, i) => {
      const f = field((j ? 'r' : 'p') + i);
      f.onchange = () => {
        const num = f.valueAsNumber;
        if (!Number.isFinite(num) || (!j && Math.abs(num) > 10000)) {
          el('pose-error').textContent = '坐标范围 ±10000 mm';
          f.value = caption(v[i]);
          return;
        }
        v[i] = j ? (((num % 360) + 540) % 360) - 180 : num;
        f.value = caption(v[i]);
        el('pose-error').textContent = '';
        if (p)
          field('world').textContent =
            '机身坐标  ' + worldPoses(frame).get(p.id)!.position.map(caption).join(' / ') + ' mm';
        change();
      };
    }),
  );
}
