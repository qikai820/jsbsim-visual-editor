import {
  analyzeBoom,
  checkBoom,
  clamps,
  tubes,
  limits,
  material,
  defaultBoom,
  type Boom,
  type Tube,
  type Clamp,
} from './structure';

type PanelOptions = {
  booms: Boom[];
  index: number;
  change: () => void;
  select: (i: number) => void;
};
const names = ['左后', '左前', '右后', '右前'];
const dimension = (key: keyof typeof limits, label: string, unit: string, b: Boom) => {
  const [min, max, step] = limits[key];
  return `<label>${label}<div><input id="boom-${key}" type="number" value="${b[key]}" min="${min}" max="${max}" step="${step}" required aria-label="${label}" title="${min}–${max} ${unit}，步长 ${step}"><small>${unit}</small></div></label>`;
};
const options = (ids: readonly (Tube | Clamp)[], value: string) =>
  ids
    .map(
      (id) =>
        `<option value="${id}" ${id === value ? 'selected' : ''}>${material(id).category} · ${id === 'CFRP-UD' ? '拉挤碳纤维' : id === 'CLAMP-PA6' ? 'PA6' : '6061-T6'}</option>`,
    )
    .join('');
const measure = (label: string, value: string) => `<div class="spec">${label}<b>${value}</b></div>`;

export function structurePanel({ booms, index, change, select }: PanelOptions) {
  const top = document.getElementById('part')!;
  const main = document.getElementById('details')!;
  const b = booms[index];
  top.innerHTML = `<div class="boom-actions"><select id="boom-index" aria-label="选择机臂">${names.map((name, i) => `<option value="${i}" ${i === index ? 'selected' : ''}>M${i + 1} · ${name}机臂</option>`).join('')}</select><button id="boom-all" class="outline">应用到四臂</button></div>`;
  main.innerHTML = `<div class="boom-panel">
 <section><div class="boom-head"><b>圆管规格</b><button id="boom-reset">恢复默认</button></div>
 <select id="boom-tube" aria-label="管材">${options(tubes, b.tube)}</select>
 <div class="boom-dims">${dimension('length', '长度', 'mm', b)}${dimension('diameter', '外径', 'mm', b)}${dimension('wall', '壁厚', 'mm', b)}</div>
 <div id="boom-section"></div></section>
 <section><div class="boom-head"><b>连接件</b><small>单臂 4 只 · 孔径随管径</small></div>
 <label>根部 × 2<select aria-label="根部管夹" id="boom-root">${options(clamps, b.root)}</select></label>
 <label>末端 × 2<select aria-label="末端管夹" id="boom-tip">${options(clamps, b.tip)}</select></label>
 <div id="boom-mass"></div></section>
 <section><div class="boom-head"><b>刚度与强度</b><small>悬臂梁 · 端部横向力</small></div>${dimension('load', '校核载荷', 'N', b)}
 <div id="boom-results"></div>
 <details id="boom-help"><summary>材料依据与计算条件</summary><div id="boom-explain"></div></details></section></div>`;
  const field = (name: string) => document.getElementById('boom-' + name) as HTMLInputElement;
  const all = field('all');
  function refresh(note = '') {
    const s = analyzeBoom(b),
      mat = material(b.tube),
      p = mat.parameters;

    const sum = booms.reduce((v, boom) => v + analyzeBoom(boom).totalG, 0);
    const bore = (25 * s.innerMm) / b.diameter;
    field('section').innerHTML = `<svg width="64" height="64" viewBox="0 0 64 64" aria-label="管壁截面">
   <circle cx="32" cy="32" r="25" fill="${b.tube === 'CFRP-UD' ? '#243c59' : '#9eb1ca'}"/>
   <circle cx="32" cy="32" r="${bore}" fill="#f3f8ff" stroke="#5279a3" stroke-width=".5"/>
   <path d="M4 32h56M32 4v56" stroke="#6089b4" stroke-dasharray="3 3" opacity=".65"/></svg>
   <div>内径 Ø${s.innerMm.toFixed(1)} mm<br>截面积 ${s.areaMm2.toFixed(1)} mm²<br>密度 ${p.density_kg_m3} kg/m³</div>
   <strong>${s.tubeG.toFixed(1)} g<small>单根管重</small></strong>`;
    field('mass').innerHTML =
      measure('根部 / 末端管夹', s.rootG.toFixed(1) + ' / ' + s.tipG.toFixed(1) + ' g') +
      measure('单臂 / 四臂结构', s.totalG.toFixed(1) + ' / ' + sum.toFixed(1) + ' g');
    field('results').innerHTML =
      measure('自由跨长', s.spanMm + ' mm') +
      measure('抗弯刚度 EI', s.flexuralRigidityNm2.toFixed(2) + ' N·m²') +
      measure('端部刚度 k', s.stiffnessNPerMm.toFixed(2) + ' N/mm') +
      measure('端部挠度', s.deflectionMm.toFixed(3) + ' mm') +
      measure('根部弯曲应力', s.stressMPa.toFixed(2) + ' MPa') +
      measure(p.reference_type!, s.referenceMPa + ' MPa') +
      measure('参考弯矩', s.referenceMomentNm.toFixed(2) + ' N·m') +
      measure('名义应力比', (100 * s.utilization).toFixed(2) + '%') +
      `<meter min="0" max="1" value="${Math.min(1, s.utilization)}"></meter>` +
      (s.utilization >= 1 ? '<p class="boom-warning">名义应力达到或超过材料参考值。</p>' : '') +
      (s.deflectionRatio > 0.05 ? '<p class="boom-warning">挠度超过跨长 5%，小挠度估算可能失效。</p>' : '') +
      '<p>仅估算管身静弯曲，不代表整机或连接承载能力。</p>';
    field('explain').innerHTML =
      `<a target="_blank" rel="noopener" href="${mat.source}">材料参考数据 ↗</a> · E = ${p.bending_GPa} GPa<br>
   最外侧根夹边缘视为固支，跨长 ℓ = L − 82 mm。<br>
   I = π(D⁴ − d⁴)/64 = ${s.secondMomentMm4.toFixed(2)} mm⁴<br>
   W = 2I/D = ${s.sectionModulusMm3.toFixed(2)} mm³<br>
   k = 3EI/ℓ³，挠度 = F/k，弯曲应力 = Fℓ/W。应力比为计算应力除以材料参考值。<br>
   ${mat.note} 管夹估重扣除孔位，不含螺栓。未计自重弯矩、夹持变形、疲劳、失稳或冲击。校核载荷不施加到飞行模型。`;
    field('all').title = note || '复制管材、尺寸、连接件与校核载荷，保留各安装位状态';
  }
  const error = document.createElement('div');
  error.setAttribute('role', 'alert');
  error.className = 'boom-warning';
  top.append(error);
  function edit() {
    const next: Boom = {
      tube: field('tube').value as Tube,
      root: field('root').value as Clamp,
      tip: field('tip').value as Clamp,
      length: field('length').valueAsNumber,
      diameter: field('diameter').valueAsNumber,
      wall: field('wall').valueAsNumber,
      load: field('load').valueAsNumber,
    };
    try {
      checkBoom(next);
    } catch (e) {
      error.textContent = (e as Error).message + '。保留上次有效结果。';
      all.disabled = true;
      return;
    }
    all.disabled = false;
    error.textContent = '';
    Object.assign(b, next);
    refresh();
    change();
  }
  main.querySelectorAll('input').forEach((el) => (el.oninput = edit));
  main.querySelectorAll('select').forEach((el) => (el.onchange = edit));
  field('index').onchange = () => select(Number(field('index').value));
  field('reset').onclick = () => {
    Object.assign(b, defaultBoom());
    select(index);
    change();
  };
  all.onclick = () => {
    for (const arm of booms) Object.assign(arm, b);
    refresh();
    change();
    all.textContent = '已同步';
    window.setTimeout(() => (all.textContent = '应用到四臂'), 1000);
  };
  refresh();
}
