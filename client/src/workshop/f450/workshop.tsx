import { createRoot } from 'react-dom/client';
import { targetOrigin, type WorkshopView } from '../toolbar';
import type { Workspace } from '../workspace';
import { model, presets, partsKey, trialKey, type Trial } from './assembly';
import GraspScene from './GraspScene';

const $ = (id: string) => document.getElementById(id)!;

export function mount(workspace: Workspace) {
  const { signal, setView, selectBottom, state, members } = workspace;
  const root = document.createElement('div');
  root.dataset.scene = 'f450';
  $('viewport').prepend(root);
  const scene = createRoot(root);
  const query = new URLSearchParams(location.search);
  const replay = query.has('replay');
  let saved: Trial | undefined;
  try {
    members.load(JSON.parse(localStorage.getItem(partsKey) ?? '[]'));
  } catch {
    members.load();
  }
  try {
    const data = JSON.parse(localStorage.getItem(trialKey) || 'null');
    if (!replay && data && presets.includes(data.preset) && model.ramps.includes(data.ramp)) saved = data;
  } catch {
    /* Invalid drafts don't affect other projects. */
  }

  $('rt').textContent = '零件属性';
  $('hint').textContent = '关节行程预览 · 选择自由视角可拖动旋转';
  $('mapping').querySelector('.chip')!.textContent = 'F450_PX4';
  $('syncHelp').textContent =
    '装配 JSON 保存机架、自装件、挂点、试验载荷和回收时长。原生试飞与回放使用标准机架和挂载方案。';
  $('mapping').querySelector('main p')!.textContent = '可在装配界面导入本地试验记录，或选择已录制方案进行回放。';
  $('syncReport').textContent = 'F450_PX4 · 本地 SITL 工程';
  $('syncDot').style.background = '#17a579';
  state.message = 'F450_PX4 · 本地装配参数';
  state.sync = 'ok';

  const parts = ['原生机架与旋翼', '伸臂', '前指', '后指', '挂点与试验载荷'];
  for (const [index, name] of parts.entries()) {
    const item = document.createElement('button');
    item.className = 'section';
    item.textContent = item.dataset.search = name;
    item.onclick = () => {
      for (const row of $('lib').children) row.classList.toggle('active', row === item);
      if (index > 0 && index < 4) {
        selectBottom(0);
        $('lower').querySelectorAll('input')[index - 1]?.focus();
      } else $('part').querySelector('select')?.focus();
    };
    $('lib').append(item);
  }
  scene.render(
    <GraspScene
      workshop={workspace}
      initial={saved?.preset}
      initialRamp={saved?.ramp}
      playback={replay}
      onStart={
        parent !== window && query.get('sitl') === '1'
          ? (preset, ramp) => parent.postMessage({ type: 'workshop.f450.start', preset, ramp }, targetOrigin)
          : undefined
      }
    />,
  );
  signal.addEventListener('abort', () => scene.unmount(), { once: true });
  return {
    membersChanged() {
      try {
        localStorage.setItem(partsKey, JSON.stringify(members.items));
        state.sync = 'ok';
        state.message = '已保存 F450_PX4 装配';
      } catch {
        state.sync = 'error';
        state.message = '本机装配保存失败';
      }
      $('syncReport').textContent = state.message;
      $('syncDot').style.background = state.sync === 'ok' ? '#17a579' : '#d03838';
      window.dispatchEvent(new Event('workshop.f450.parts'));
    },
    view(view: WorkshopView) {
      if (view !== 'work') members.leave();
      if (document.querySelector('.f450-studio[data-source=px4]')) $('play').click();
      setView(view);
    },
    resetPose: () => $('f450-home')?.click(),
    summary: (bom: boolean) =>
      bom
        ? ['F450_PX4 机架 × 1', '旋翼 × ' + model.rotors.length, '伸臂 × 1', '夹指 × 2']
        : ['关节行程受模型限位约束', $('foot').textContent, '试验载荷不计入空机质量'],
  };
}
