import { targetOrigin } from './toolbar';
import type { PartBinding } from './modelParts';
import type { WorkshopAssembly } from './assembly';
import type { WorkshopSolver } from './slots';
import { compileAssembly } from './compile';
import { normalizePartQuery } from './parts/catalog';

const el = (id: string) => document.getElementById(id)!;
const text = (tag: string, content: string) => {
  const node = document.createElement(tag);
  node.textContent = content;
  return node;
};

// Always use the same package builder as binding/export, including slot-specific
// paths. The preview never writes a file or changes the selected instance.
export function partMap(current: () => WorkshopAssembly, locate: (id: string) => void) {
  const dialog = el('mapping') as HTMLDialogElement;
  const search = el('partSearch') as HTMLInputElement;
  const role = el('partRole') as HTMLSelectElement;
  const slot = el('slotTarget') as HTMLSelectElement;
  let rows: PartBinding[] = [];
  let bound:{project:string;links:{id:string;link:string}[]}|undefined;
  let focus = '';
  let status = '';
  function render() {
    const terms = normalizePartQuery(search.value).split(/\s+/).filter(Boolean);
    const found = rows.filter(row => {
      if (role.value && row.role !== role.value) return false;
      const key = normalizePartQuery([row.label, row.id, row.partId, row.role, row.specification, row.file, ...row.fields,
        row.channel === undefined || !row.id.startsWith('mount-') ? '' : 'M' + (row.channel + 1),
        row.channel === undefined ? '' : 'engine[' + row.channel + ']'].join(' '));
      return terms.every(term => key.includes(term));
    });
    el('partStatus').textContent = rows.length ? [found.length + ' / ' + rows.length + ' 件', status,
      found.length ? '点击零件返回装配树' : '未找到匹配的零件'].join('　·　') : status;
    el('partList').replaceChildren(...found.map(row => {
      const item = document.createElement('button');
      item.type = 'button';
      item.dataset.binding = row.id;
      item.title = [row.id, row.partId].filter(Boolean).join(' · ');
      item.classList.toggle('chosen', row.id === focus);
      item.onclick = () => { dialog.close(); locate(row.id); };
      const head = document.createElement('div');
      head.append(text('strong', row.label), text('span', row.role));
      if (row.grams != null) head.append(text('small', +row.grams.toFixed(3) + ' g'));
      const labels = [
        row.specification,
        row.channel === undefined ? '' : 'engine[' + row.channel + ']',
        row.sense === undefined ? '' : 'sense ' + (row.sense > 0 ? '+1' : '−1'),
        row.centerMm && '右 / 前 / 上 ' + row.centerMm.map(x => +x.toFixed(1)).join(' / ') + ' mm',
      ].filter(Boolean);
      if(bound && bound.project===document.body.dataset.project) {
        for(const {id,link} of bound.links.filter(b=>b.id===row.id)) {
          const focus=text('span','画布 → '+link);
          focus.tabIndex=0;
          focus.setAttribute('role','button');
          const go=()=>{dialog.close();parent.postMessage({type:'workshop.focusLink',project:bound?.project,id,link},targetOrigin);};
          focus.onclick=e=>{e.stopPropagation();go();};
          focus.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();go();}};
          head.append(focus);
        }
      }
      item.append(head);
      if (labels.length) item.append(text('div', labels.join(' · ')));
      item.append(text('code', row.file + '  →  ' + row.fields.join(' · ')));
      return item;
    }));
  }
  function refresh() {
    if (!dialog.open || document.body.dataset.project === 'f450') return;
    const id = el('slotBinding').hidden ? '' : slot.value;
    try {
      const draft=current();
      const full='kind' in draft && draft.kind==='w6' && (el('w6Dynamics') as HTMLSelectElement).value==='full';
      rows = JSON.parse(compileAssembly(full?{...draft,articulated:true}:draft, id || undefined, (el('slotSolver') as HTMLSelectElement)?.value as WorkshopSolver || undefined)['assembly.json']).bindings;
      status = id ? '实例 ' + id + ' 预览，导出使用草稿名' : '当前草稿';
    } catch (e) {
      rows = [];
      status = '装配尚未生成 · ' + (e as Error).message;
    }
    el('mapCount').textContent = String(rows.length);
    const selected = role.value;
    role.replaceChildren(new Option('全部作用', ''), ...[...new Set(rows.map(r => r.role))].map(r => new Option(r, r)));
    if (rows.some(r => r.role === selected)) role.value = selected;
    if (!el('partMap').hidden) render();
  }
  function toggle(open: boolean) {
    el('mapParts').setAttribute('aria-pressed', String(open));
    el('mapSummary').setAttribute('aria-pressed', String(!open));
    el('modelSummary').hidden = open;
    el('partMap').hidden = !open;
    if (open) render();
  }
  el('mapSummary').onclick = () => toggle(false);
  el('mapParts').onclick = () => toggle(true);
  search.oninput = role.onchange = render;
  slot.addEventListener('change', refresh);
  el('slotSolver').addEventListener('change',refresh);
  el('w6Dynamics').addEventListener('change',refresh);
  slot.addEventListener('workshop-options', refresh);
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    toggle(false);
    el('partList').replaceChildren();
  });
  return {
    bind(project:string,links:{id:string;link:string}[]){
      bound=Array.isArray(links)?{project,links}:undefined;
      if(dialog.open && !el('partMap').hidden)render();
    },
    refresh,
    open(id = '') {
      focus = id;
      search.value = role.value = '';
      dialog.showModal();
      refresh();
      toggle(!!id);
      dialog.scrollTop = 0;
      if (id) el('partList').querySelector('.chosen')?.scrollIntoView({ block: 'nearest' });
    },
  };
}
