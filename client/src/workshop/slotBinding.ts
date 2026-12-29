import { assemblySolvers, slotId, slotModel } from './slots';
import { targetOrigin, workshopOrigin } from './toolbar';
import type { WorkshopAssembly } from './assembly';

// Both workshop presets share the model parameters dialog.
export function slotBinding(current: () => { name: string; assembly: string; revision: number }) {
  if (window === parent) return () => {};
  const dialog = document.getElementById('mapping') as HTMLDialogElement;
  const panel = document.getElementById('slotBinding')!;
  const select = document.getElementById('slotTarget') as HTMLSelectElement;
  const solver = document.getElementById('slotSolver') as HTMLSelectElement;
  const solverHint = document.getElementById('solverHint')!;
  const button = document.getElementById('bindModel') as HTMLButtonElement;
  const variant = document.getElementById('w6Variant')!;
  const dynamics = document.getElementById('w6Dynamics') as HTMLSelectElement;
  const hint = document.getElementById('slotHint')!;
  const result = document.getElementById('slotResult')!;
  let slots: Record<string, string> = {};
  let managed = false;
  let pending: number | undefined;
  function refresh() {
    const { name, assembly } = current();
    const id = select.value;
    const modes = assemblySolvers(name);
    const key = name + '/' + id;
    if (solver.dataset.target !== key) {
      solver.dataset.target = key;
      solver.replaceChildren(...modes.map(mode => new Option(mode.label,mode.value)));
    }
    solver.disabled = modes.length < 2;
    const selected = modes.find(mode => mode.value === solver.value);
    solverHint.textContent = selected?.hint ?? '';
    if (name==='WorkshopQuad' && solver.value==='jsbsim') solverHint.textContent += ' 仅运行裸机，保留机械臂文件供编辑。';
    variant.hidden=name!=='WorkshopW6';
    if(variant.hidden)dynamics.value='simple';
    const full=!variant.hidden&&dynamics.value==='full';
    button.disabled = !selected || !assembly || !id || pending !== undefined;
    result.textContent = '';
    if (!assembly) hint.textContent = '请先修正装配错误，再生成模型。';
    else if (full&&JSON.parse(assembly).legMm!==240) {
      button.disabled=true;
      hint.textContent='完整模型要求初始腿长 240 mm，运行时可改变腿长。';
    }
    else if (!id) hint.textContent = '没有空闲实例。请选择要替换的绑定，或在多机仿真中添加实例。';
    else {
      const model = slotModel(name, id);
      hint.textContent = (full?'完整 W6PX4 · 10 个活动关节，2 个闭环。':'') + (slots[id] ? '将更新实例 ' + id + ' 的绑定。' : '') +
        '生成独立副本 ' + model + ' 并在模型编辑中打开。' +
        (managed ? '写入本机运行库，不自动启动。' : '仅保存到本地，不上传仿真机。') +
        (id === '01' ? '' : '电脑端仿真仅能运行实例 01。');
    }
  }
  function options() {
    const ids = Object.keys(slots).filter(id => slotId.test(id)).sort();
    const empty = ids.find(id => !slots[id]);
    select.replaceChildren(...ids.map(id => new Option(id + '　' + (slots[id] || '未绑定模型'), id)));
    if (!empty) select.prepend(new Option('选择要替换的实例', ''));
    select.value = empty || '';
    refresh();
    select.dispatchEvent(new Event('workshop-options'));
  }
  function lock(value: boolean) {
    dialog.querySelector('main')!.inert = value;
    (document.getElementById('mapClose') as HTMLButtonElement).disabled = value;
  }
  dialog.addEventListener('cancel', event => { if (pending !== undefined) event.preventDefault(); });
  dialog.addEventListener('close', () => { if (!dialog.open) options(); });
  select.onchange = dynamics.onchange = solver.onchange = refresh;
  button.onclick = () => {
    const { assembly, revision } = current();
    const id = select.value;
    if (!assembly || !id || pending !== undefined) return;
    pending = revision;
    lock(true);
    result.dataset.error = 'false';
    result.textContent = '正在生成并加载模型…';
    const draft=JSON.parse(assembly);
    if(draft.kind==='w6'&&dynamics.value==='full')draft.articulated=true;
    parent.postMessage({ type: 'workshop.bind', id, previous: slots[id], revision, solver:solver.value, assembly:draft }, targetOrigin);
  };
  window.addEventListener('message', event => {
    if (event.source !== parent || !workshopOrigin(event.origin)) return;
    const data = event.data;
    if (data?.type === 'workshop.slots') {
      slots = data.slots;
      managed = data.managed;
      panel.hidden = false;
      if (pending === undefined) options();
    } else if (data?.type === 'workshop.bound' && pending !== undefined && data.revision === pending) {
      pending = undefined;
      lock(false);
      refresh();
      if (data.success) dialog.close();
      else {
        result.dataset.error = String(!!data.error);
        result.textContent = data.error || '已取消，实例绑定未更改。';
      }
    }
  });
  parent.postMessage({ type: 'workshop.requestSlots' }, targetOrigin);
  return refresh;
}
