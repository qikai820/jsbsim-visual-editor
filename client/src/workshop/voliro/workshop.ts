import {
  checkVoliro,
  compileVoliro,
  defaultVoliro,
  fields,
  modules,
  rotors,
  voliroKey,
  voliroName,
  type Field,
  type ModuleId,
} from './model';
import { voliroVisual } from './rig';
import { viewport } from './viewport';
import { partPage, serveWorkshopMcp } from '../mcp';
import { normalizePartQuery } from '../parts/catalog';
import type { Workspace } from '../workspace';
import type { WorkshopView } from '../toolbar';
import g from '../../sim/voliroTGeometry.json';

const $ = (id: string) => document.getElementById(id)!;
export function mount({ signal, state, members, catalog, demo, setView, mapping, sync, modelPanel }: Workspace) {
  const dialog = $('mapping') as HTMLDialogElement;
  modelPanel(voliroName, 'vt', 'vt-part-map');
  const project = (() => {
    try {
      const saved = JSON.parse(localStorage.getItem(voliroKey) || 'null');
      if (saved) {
        checkVoliro(saved, true);
        return saved as ReturnType<typeof defaultVoliro>;
      }
    } catch {
      /* Recover only the Voliro-T preset. */
    }
    return defaultVoliro();
  })();
  members.load(project.additions);
  let active: ModuleId | null = null;
  let showDisks = true;
  let animation = 0;

  $('tools').innerHTML = `
  <button id="grid" aria-pressed="true">网格</button>
  <button id="vt-disks" aria-pressed="true">桨盘</button>`;
  $('lower').innerHTML = `
  <div class="vt-tilt">
    <label for="vt-angle">共用倾转轴</label>
    <input id="vt-angle" type="range" min="-160" max="160" value="0" step="1"/>
    <output id="vt-deg" for="vt-angle">0°</output>
    <button id="vt-zero" class="outline">回零</button>
    <small id="vt-clearance"></small>
  </div>`;

  $('details').innerHTML = `
  <div id="vt-inspector" class="scroll">
    <section><h3>安装尺寸</h3><dl id="vt-dimensions"></dl></section>
    <section><h3>质量与惯量</h3><div id="vt-mass"></div></section>
    <section><h3>起落架与动力</h3><div id="vt-power"></div></section>
    <p>质量含机腹电池。惯量、共轴干扰和尾桨性能采用工程估算。倾转滑块只控制外形预览。</p>
  </div>
`;
  $('part').innerHTML =
    '<div class="crumb">Voliro-T</div><h2 id="vt-selection"></h2><span class="muted" id="vt-spec"></span>';
  $('foot').innerHTML =
    '<span id="vt-check"></span><i class="divider"></i>双侧共轴倾转 · 上下双尾桨<span class="grow"></span><span class="tiny">装配预览　·　仿真未运行</span>';
  $('syncHelp').textContent =
    'ZIP 包含机型 XML、动力与传感器文件、初始条件、运行配置、测试脚本、装配快照和中立姿态 GLB。';
  dialog.querySelector('main p')!.textContent =
    '用本项目 JSBSim Realtime 加载。直接加载时电机停转，示例脚本运行 1.5 秒，演示低功率倾转与双尾桨交替出力。';
  const mm = (m: number) => Number((m * 1000).toFixed(2)) + ' mm';
  const dimensions = [
    ['左右动力舱中心距', mm(2 * g.halfSpan)],
    ['前轴至尾电机', mm(g.frontBodyX - g.tailBodyX)],
    ['上下桨面间距', mm(g.coaxialSpacing)],
    ['起落架高度', mm(g.gear.contactsBody[0][2])],
  ];
  $('vt-dimensions').innerHTML = dimensions.map(([k, v]) => '<dt>' + k + '</dt><dd>' + v + '</dd>').join('');
  const stage = viewport($('viewport'), id => select(id), signal, members);
  const angle = $('vt-angle') as HTMLInputElement;
  function display() {
    stage.display(project.installed, state.view === 'solo' ? null : active, state.view === 'dual', showDisks);
    const selected = modules.find(([id]) => id === active);
    $('vt-selection').textContent = selected && state.view !== 'solo' ? selected[1] : '共轴倾转无人机';
    $('vt-spec').textContent = selected?.[2] ?? '双侧共轴倾转 · 上下双尾桨';
    for (const [id] of modules) {
      const row = $('vt-' + id);
      row.classList.toggle('active', id === active);
      const installed = project.installed.includes(id);
      row.classList.toggle('missing', !installed);
      row.querySelector('input')!.checked = installed;
    }
    const count = project.installed.length;
    $('vt-count').textContent = count + ' / ' + modules.length;
    $('vt-check').textContent =
      (count === modules.length ? '部件齐全' : '缺少 ' + (modules.length - count) + ' 件') +
      (members.items.length ? ' · 装齐后总重 ' + (project.parameters.massKg + members.kg).toFixed(3) + ' kg' : '');
  }
  function select(id: ModuleId) {
    members.leave();
    active = active === id ? null : id;
    display();
    if (active) $('vt-' + id).scrollIntoView({ block: 'nearest' });
  }
  function refresh() {
    project.additions = members.items;
    display();

    sync.update(project, false);
    const invalid = ($('saveModel') as HTMLButtonElement).disabled;
    ($('vt-generate') as HTMLButtonElement).disabled = invalid;
    ($('exportMapping') as HTMLButtonElement).disabled = invalid;
  }
  function install(id: ModuleId, checked: boolean) {
    const installed = new Set(project.installed);
    if (checked) installed.add(id);
    else installed.delete(id);
    for (const rotor of rotors) {
      if (!checked && rotor.parent === id) installed.delete(rotor.id);
      if (checked && rotor.id === id) installed.add(rotor.parent);
    }
    project.installed = modules.map(([key]) => key).filter(key => installed.has(key));
    active = checked ? id : null;
    refresh();
  }
  for (const [id, label, spec] of modules) {
    const row = document.createElement('div');
    row.id = 'vt-' + id;
    row.className = 'vt-row' + (id.startsWith('M') ? ' vt-child' : '');
    row.innerHTML =
      '<button><strong>' +
      label +
      '</strong><small>' +
      spec +
      '</small></button>' +
      '<input type="checkbox" aria-label="安装' +
      label +
      '"/>';
    const toggle = row.querySelector('input')!;
    toggle.disabled = id === 'frame';
    toggle.onchange = () => install(id, toggle.checked);
    row.querySelector('button')!.onclick = () => select(id);
    row.dataset.search = [id, label, spec].join(' ');
    $('lib').append(row);
  }
  $('vt-all').onclick = () => {
    project.installed = defaultVoliro().installed;
    active = null;
    refresh();
  };

  const inputs = new Map<Field, HTMLInputElement>();
  for (const key of Object.keys(fields) as Field[]) {
    const [name, unit, min, max, step] = fields[key];
    const label = document.createElement('label');
    label.innerHTML =
      '<span>' + name + '</span><input type="number" id="vt-' + key + '"/><small>' + unit + '</small>';
    const input = label.querySelector('input')!;
    Object.assign(input, { min, max, step, value: project.parameters[key] });
    input.oninput = () => {
      project.parameters[key] = input.valueAsNumber;
      refresh();
    };
    inputs.set(key, input);
    $(['massKg', 'ixx', 'iyy', 'izz'].includes(key) ? 'vt-mass' : 'vt-power').append(label);
  }

  function changeView(view: WorkshopView) {
    if (view !== 'work') members.leave();
    setView(view);
    display();
  }
  ['轴测', '俯视', '正视', '侧视'].forEach((label, index) => {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => stage.orient(index);
    $('views').append(button);
  });
  $('vt-disks').onclick = () => {
    showDisks = !showDisks;
    $('vt-disks').setAttribute('aria-pressed', String(showDisks));
    display();
  };
  function pose(degrees: number, phase = 0) {
    angle.value = String(degrees);
    angle.style.setProperty('--a', (degrees + 160) / 3.2 + '%');
    $('vt-deg').textContent = degrees + '°';
    stage.pose(degrees, phase);
    const rad = (degrees * Math.PI) / 180;
    const gap =
      g.gear.contactsBody[0][2] -
      Math.abs(Math.sin(rad)) * g.frontPropellerRadius -
      (Math.abs(Math.cos(rad)) * g.coaxialSpacing) / 2;
    $('vt-clearance').textContent = '水平机体 · 前桨盘最低点距地 ' + mm(gap) + (gap < 0 ? '，桨盘穿过地面' : '');
    $('vt-clearance').classList.toggle('warning', gap < 0);
  }
  function stop() {
    if (!animation) return;
    cancelAnimationFrame(animation);
    animation = 0;
    demo('tilt');
  }
  angle.oninput = () => {
    stop();
    pose(angle.valueAsNumber);
  };
  $('vt-zero').onclick = () => {
    stop();
    pose(0);
  };
  $('play').onclick = () => {
    if (animation) return stop();
    demo('stop');

    const start = performance.now();
    function step(t: number) {
      const seconds = (t - start) / 1000;
      pose(Math.round(24 * Math.sin(seconds * 1.6)), seconds * 4);
      animation = requestAnimationFrame(step);
    }
    animation = requestAnimationFrame(step);
  };
  $('reset').onclick = () => {
    stop();
    showDisks = stage.grid.visible = true;
    $('grid').setAttribute('aria-pressed', 'true');
    $('vt-disks').setAttribute('aria-pressed', 'true');
    members.load();
    Object.assign(project, defaultVoliro());
    for (const [key, input] of inputs) input.value = String(project.parameters[key]);
    active = null;
    changeView('work');
    stage.orient(0);
    pose(0);
    refresh();
  };
  $('vt-generate').onclick = () => $('review').click();

  function locate(id: string) {
    changeView('work');
    active = null;
    select(id as ModuleId);
  }
  $('review').onclick = () => review();
  function review(id = '') {
    stop();
    const rows = [
      ...(members.items.length
        ? [['装配', '含自装总质量', (project.parameters.massKg + members.kg).toFixed(4) + ' kg']]
        : []),
      ...dimensions.map(([key, value]) => ['几何', key, value]),
      ...Object.entries(fields).map(([key, [label, unit]]) => [
        'JSBSim',
        label,
        project.parameters[key as Field] + ' ' + unit,
      ]),
      ['仿真步长', 'dt', '2.5 ms'],
      ['装配状态', '部件', $('vt-count').textContent],
    ];
    $('syncRows').innerHTML = rows
      .map(row => '<tr>' + row.map(v => '<td>' + v + '</td>').join('') + '</tr>')
      .join('');
    mapping.open(id);
  }
  $('exportMapping').onclick = () => {
    const a = document.createElement('a');
    a.download = voliroName + '.json';
    a.href = URL.createObjectURL(new Blob([compileVoliro(project)['assembly.json']], { type: 'application/json' }));
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  $('grid').onclick = () => {
    stage.grid.visible = !stage.grid.visible;
    $('grid').setAttribute('aria-pressed', String(stage.grid.visible));
    display();
  };
  demo('tilt');
  changeView('work');
  pose(0);
  refresh();
  serveWorkshopMcp({
    signal,
    current: () => project,
    replace(assembly) {
      members.load(assembly.additions);
      Object.assign(project, assembly);
      for (const [key, input] of inputs) input.value = String(project.parameters[key]);
      if (active && !project.installed.includes(active)) active = null;
      refresh();
    },
    busy: () => members.dragging || !!document.querySelector('dialog[open]'),
    parts(query) {
      const terms = normalizePartQuery(query.query ?? '')
        .split(/\s+/)
        .filter(Boolean);
      const matches = [
        ...modules.map(([id, label, specification]) => ({
          id,
          label,
          specification,
          kind: 'module',
          installed: project.installed.includes(id),
        })),
        ...members.installedParts(),
      ].filter(
        part =>
          (!query.kind || query.kind === part.kind) &&
          terms.every(term =>
            normalizePartQuery([part.id, part.label, part.specification].join(' ')).includes(term),
          ),
      );
      return partPage([...matches, ...catalog.library.findParts(query.query ?? '', query.kind)], query);
    },
    details: () => ({ modules: modules.map(([id, label]) => ({ id, label })) }),
    sync,
  });

  return {
    current: () => project,
    view: changeView,
    stop,
    locate,
    visual: () => voliroVisual(members.items),
    membersChanged: refresh,
    reviewMember: review,
    unselect: () => {
      active = null;
    },
    reviewPart: () => review(active || 'frame'),
    resetPose: () => $('vt-zero').click(),
    summary: (bom: boolean) =>
      bom
        ? modules.filter(([id]) => project.installed.includes(id)).map(([, label]) => label)
        : [
            $('vt-check').textContent,
            $('vt-clearance').textContent,
            sync.state().status === 'error' ? sync.state().message : '质量与惯量参数通过范围检查',
          ],
  };
}
