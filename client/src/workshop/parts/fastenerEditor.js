import { densities, fastenerSize, fastenerType, headTypes, shaftLength, validateFastener } from '../fasteners';
import { diameters, fastenerPart, metricDimensions } from './fastenerPack';
import { displayProductModel } from './productPreview';
import './fastenerEditor.css';

const storageKey = 'workshop.fasteners.v1';
const $ = key => document.getElementById('fastener-' + key);
const fields = ['diameter_mm', 'pitch_mm', 'length_mm', 'head_size_mm', 'head_height_mm', 'thread_mm', 'density_kg_m3'];

// Only persist user inputs, never HTML, URLs or derived fields from imported catalogs.
export function fastenerSpec(p) {
  const spec = { head: p.head, material: p.material };
  for (const key of fields) spec[key] = p[key];
  if (p.alias) spec.alias = p.alias;
  return spec;
}

export function userFasteners() {
  const pack = { format: 'jsbsim.parts/1', id: 'workshop.my-fasteners', version: '1.0.0', parts: [], bench: [] };
  try {
    const records = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    const ids = new Set();
    for (const record of records) {
      const { id, params } = record ?? {};
      if (typeof id !== 'string' || !/^custom-[a-z0-9-]{1,64}$/.test(id) || ids.has(id)) continue;
      try {
        pack.parts.push(fastenerPart(id, fastenerSpec(params)));
        ids.add(id);
      } catch { /* Ignore a damaged record without losing the rest. */ }
    }
  } catch { /* Built-in templates remain available without local storage. */ }

  function persist(parts) {
    if (parts.length > 1000) throw Error('自定义部件包最多保存 1000 项');
    try {
      localStorage.setItem(storageKey, JSON.stringify(parts.map(p => ({ id: p.id, params: fastenerSpec(p.parameters) }))));
    } catch {
      throw Error('本机存储不可用，未保存规格。请检查可用空间或存储权限。');
    }
    pack.parts = parts;
  }

  return {
    pack,
    save(params) {
      const id = 'custom-' + crypto.getRandomValues(new Uint32Array(3)).join('-');
      const part = fastenerPart(id, params);
      const existing = pack.parts.find(x => JSON.stringify(x.parameters) === JSON.stringify(part.parameters));
      if (existing) return existing;
      persist([part, ...pack.parts]);
      return part;
    },
    remove(part) {
      persist(pack.parts.filter(x => x !== part));
    },
  };
}

export function editFastener(initial, { instance, commit, cancel }) {
  const dialog = $('dialog'), form = $('form');
  const field = key => form.elements.namedItem(key);
  const options = values => values.map(value => new Option(value, value));
  field('head').replaceChildren(...options(headTypes));
  field('material').replaceChildren(...options(Object.keys(densities)));
  $('sizes').replaceChildren(...options(diameters));
  for (const key of [...fields, 'alias', 'head', 'material']) field(key).value = initial[key] ?? '';
  field('full').checked = initial.thread_mm === shaftLength(initial);
  $('title').textContent = instance ? '修改紧固件 #' + instance.id : '自定义螺钉与螺栓';
  $('save').textContent = instance ? '另存到模型库' : '保存到模型库';
  $('apply').textContent = instance ? '应用到零件' : '保存并装配';
  $('hint').textContent = instance
    ? '应用只修改当前零件。另存会在本机创建规格，原零件保持不变。'
    : '自定义规格保存在本机，可在模型库按“我的规格”筛选。';

  function read() {
    const p = { head: field('head').value, material: field('material').value, alias: field('alias').value.trim() };
    for (const key of fields) p[key] = field(key).valueAsNumber;
    if (field('full').checked) p.thread_mm = shaftLength(p);
    return fastenerSpec(p);
  }
  function update(event) {
    const changed = event?.target.name;
    const head = field('head').value;
    if (changed === 'head' || changed === 'diameter_mm') {
      const defaults = metricDimensions(head, field('diameter_mm').valueAsNumber);
      if (defaults) for (const [key, value] of Object.entries(defaults)) field(key).value = value;
    }
    if (changed === 'material') field('density_kg_m3').value = densities[field('material').value];
    $('length').textContent = head === '十字沉头' ? '含头总长 (mm)' : '头下长度 (mm)';
    $('width').textContent = head === '外六角头' ? '对边宽 (mm)' : '头径 (mm)';
    const p = read();
    field('thread_mm').disabled = field('full').checked;
    if (field('full').checked) field('thread_mm').value = p.thread_mm > 0 ? p.thread_mm : '';
    if (changed === 'alias' && $('preview').children.length) return;
    $('error').textContent = '';
    $('preview').replaceChildren();
    try {
      const part = fastenerPart('preview', p);
      $('spec').textContent = fastenerSize(p) + ' · ' + p.head + fastenerType(p);
      $('mass').textContent = '单件估重 ' + part.mass_g + ' g';
      displayProductModel(part, $('preview'));
    } catch (e) {
      displayProductModel(null);
      $('mass').textContent = $('spec').textContent = '';
      $('error').textContent = e.message;
    }
  }
  function close() {
    displayProductModel(null);
    dialog.close();
  }
  dialog.oncancel = e => {
    e.preventDefault();
    close();
    cancel();
  };
  $('close').onclick = $('cancel').onclick = () => {
    close();
    cancel();
  };
  form.oninput = update;
  form.onsubmit = e => {
    e.preventDefault();
    try {
      const params = read();
      validateFastener(params);
      commit(params, e.submitter === $('apply'), close);
    } catch (error) {
      $('error').textContent = error.message;
    }
  };
  dialog.showModal();
  update();
}
