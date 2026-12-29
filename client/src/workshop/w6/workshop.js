import { serveWorkshopMcp, partPage } from '../mcp';
import { productPhoto } from '../parts/productPhotos';
import { normalizePartQuery } from '../parts/catalog';
import { checkW6, compileW6, defaultW6, label as title, w6Key, w6Name } from './model';
import { w6Visual } from './visual';
import { toolbarIcons } from '../toolbar';
import { modules, motor, all, knee, assemble, installation } from './rig';
import { createStage } from './scene';
import { circuits, cableKinds, harness } from './harness';
const $ = id => document.getElementById(id);
const icons = {
  ...toolbarIcons,
  plane: 'M2 8V3h5M17 3h5v5M2 16v5h5m10 0h5v-5',
  dual: 'M3 5h5v14H3zM16 5h5v14h-5zM12 3v18',
  cable: 'M4 2v4m-2 0h4v4H2zM4 10v4a4 4 0 0 0 8 0v-4a4 4 0 0 1 8 0v4m-2 0h4v4h-4zM20 18v4',
  joint: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 3v3m0 12v3M3 12h3m12 0h3',
  rod: 'M3 15 15 3a4.25 4.25 0 0 1 6 6L9 21a4.25 4.25 0 0 1-6-6zM17 7h.5M6 18h.5',
  wheel: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M18 12a6 6 0 1 1-12 0 6 6 0 1 1 12 0M12 6v12m-5-3 10-6m0 6L7 9',
  bolt: 'M14 2 4 14h7l-1 8 10-12h-7z',
  grid: 'M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18',
  step: 'M4 4v16l12-8zM20 4v16',
  file: 'M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5',
};
const icon = k => '<svg aria-hidden="true" class="i" viewBox="0 0 24 24"><path d="' + icons[k] + '"/></svg>';

export function mount({ signal, sync, mapping, modelPanel, setView, demo, catalog, selectBottom, members }) {
  const dialog = $('mapping');
  modelPanel(w6Name, 'w6', 'w6-map');
  function restore() {
    try {
      const project = JSON.parse(localStorage.getItem(w6Key));
      if (project) {
        checkW6(project, true);
        return project;
      }
    } catch {
      /* Recover only this preset. */
    }
    return defaultW6();
  }
  const saved = restore();
  members.load(saved.additions);
  let xray = false,
    visibleKinds = [...cableKinds];
  let installed = saved.installed,
    view = 'work',
    selected = null,
    grid = true,
    stage,
    step = 5;

  $('part').innerHTML = '<div class="crumb">W6 双轮足机器人</div><h2 id="caption"></h2>';
  $('tools').innerHTML = `
    <button id="grid" aria-pressed="true">${icon('grid')}网格</button>
    <button id="xray" aria-pressed="false">${icon('cable')}线束透视</button>`;
  const error = document.createElement('div');
  error.id = 'err';
  error.dataset.scene = '';
  $('viewport').append(error);
  $('lower').innerHTML = `
  <div id="steps" hidden><button id="prev" class="outline">上一步</button><b id="progress"></b><button id="next" class="primary">下一步</button></div>
  <div id="pose">
    <label for="height">腿长</label>
    <input type="range" id="height" min="200" max="270" value="240" step="1">
    <output for="height" id="length"></output>
    <button class="outline" id="home">回到标称</button>
  </div>`;

  $('details').innerHTML = `
  <div id="vt-inspector" class="scroll">
    <section id="wires">
      <h3>导线 <small id="wire-count" title="点击颜色切换显示，规格仅作外观参考"></small></h3>
      <div id="legend"></div>
      <div id="wire-panel" hidden>
        <p>每侧总线从主控依次经过后髋、前髋及轮端。点选线段查看走线。</p>
        <div id="routes"></div>
        <p id="wire-note">长度按线束中心线估算，不含端子或裁线余量。线径、接头、卡箍和侧板出线孔为示意，载流量与弯曲寿命待校核。</p>
      </div>
    </section>
    <section id="selection" hidden><h3 id="component"></h3><p id="description"></p><dl id="w6-info"></dl></section>
    <div id="standard-info"><section><h3>五连杆机构 <small>右侧视图</small></h3>
      <svg id="kinematics" viewBox="0 0 276 185" role="img" aria-label="右腿五连杆几何示意"></svg>
      <dl id="geometry-info"></dl>
    </section>
    <section><h3>整机尺寸 <small>装齐后</small></h3><dl id="specs"></dl></section>
    <section><h3>驱动配置</h3>
      <div class="motor"><img src="${productPhoto(motor).url}" alt="宇树关节电机"><div><b>${motor.vendor} ${motor.model}</b><small id="motor-summary"></small></div></div>
      <dl id="power-info"></dl>
    </section>
    <p>电池、主控和双目窗口为占位件。线径仅作外观参考，点击色条可隐藏相应导线。</p></div>
  </div>`;
  $('foot').innerHTML =
    '<span id="w6-count"></span><i class="divider"></i><span id="weight"></span><span class="grow"></span><span class="tiny">装配视图　·　仿真采用固定腿长和独立轮驱动</span>';
  const dl = rows => rows.map(([k, v]) => '<dt>' + k + '</dt><dd>' + v + '</dd>').join('');

  function changeView(next) {
    if (next !== 'work') members.leave();
    view = next;
    selected = null;
    setView(view);
    refresh();
  }
  function select(id) {
    members.leave();
    selected = id === selected ? null : id;
    if (typeof selected === 'number') {
      $('row-' + id).scrollIntoView({ block: 'nearest' });
      $('details').scrollTop = 0;
    }
    if (typeof selected === 'string' && !xray) $('details').scrollTop = 0;
    catalog.library.closeDrawer();
    refresh();
  }
  for (const [label, prefix] of [
    ['机身总成', ''],
    ['左轮足', 'L_'],
    ['右轮足', 'R_'],
  ]) {
    const section = document.createElement('section');
    const group = modules.filter(p => (prefix ? p.name.startsWith(prefix) : !p.name.includes('_')));
    section.innerHTML = '<div class="group"><b>' + label + '</b><small>' + group.length + ' 件</small></div>';
    for (const p of group) {
      const row = document.createElement('div');
      const glyph =
        p.ref.part === motor.id
          ? 'joint'
          : p.ref.category === '连杆'
            ? 'rod'
            : p.name.endsWith('_Wheel')
              ? 'wheel'
              : p.id === 2
                ? 'bolt'
                : 'cube';
      row.className = 'vt-row ' + glyph + (p.name.endsWith('Arm') ? ' active-arm' : '');
      row.id = 'row-' + p.id;
      row.dataset.search = [label, title(p), p.name, p.ref.model].join(' ');
      row.innerHTML =
        '<button aria-label="' +
        title(p) +
        '">' +
        icon(glyph) +
        p.label +
        '</button><input type="checkbox" aria-label="安装' +
        title(p) +
        '">';
      const cb = row.querySelector('input');
      cb.disabled = p.id === 1;
      cb.onchange = () => {
        installed = installation(installed, p.id, cb.checked);
        endSteps();
        selected = null;
        refresh();
      };
      row.querySelector('button').onclick = () => select(p.id);
      section.append(row);
    }
    $('lib').append(section);
  }
  ['轴测', '正视', '侧视', '俯视'].forEach((label, i) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = () => stage?.orient(i);
    $('views').append(b);
  });
  const height = $('height');
  height.value = saved.legMm;
  for (const key of cableKinds) {
    const { label, colors, types } = circuits[key];
    const b = document.createElement('button');
    b.dataset.kind = key;
    b.title = '显示或隐藏' + label;
    b.innerHTML =
      '<span class="swatch" style="--one:' +
      colors[0] +
      ';--two:' +
      colors[1] +
      '"></span><span>' +
      label +
      '</span><small>' +
      types.map(t => t.awg).join(' / ') +
      ' AWG</small>';
    b.onclick = () => {
      visibleKinds = visibleKinds.includes(key) ? visibleKinds.filter(k => k !== key) : [...visibleKinds, key];
      selected = null;
      refresh();
    };
    $('legend').append(b);
  }
  $('xray').onclick = () => {
    members.leave();
    xray = !xray;
    selected = null;
    if (xray && !visibleKinds.length) visibleKinds = [...cableKinds];
    $('details').scrollTop = 0;
    refresh();
    if (xray && view !== 'dual') stage?.detail();
    else stage?.orient(0);
  };
  function wiringPanel(routes) {
    const shown = routes.filter(r => r.pairs.some(p => visibleKinds.includes(p.kind)));
    $('xray').setAttribute('aria-pressed', String(xray));
    $('wire-panel').hidden = !xray;
    $('standard-info').hidden = xray;
    $('wire-count').textContent = '显示 ' + shown.length + ' / ' + routes.length + ' 段';
    for (const b of $('legend').children)
      b.setAttribute('aria-pressed', String(visibleKinds.includes(b.dataset.kind)));
    if (!xray) return;
    const rows = $('routes');
    const key = JSON.stringify([shown.map(r => r.id), visibleKinds]);
    if (key !== rows.dataset.key) {
      rows.replaceChildren();
      rows.dataset.key = key;
      for (const r of shown) {
        const b = document.createElement('button');
        const dots = r.pairs
          .filter(p => visibleKinds.includes(p.kind))
          .map(p => '<i style="background:' + circuits[p.kind].colors[0] + '"></i>')
          .join('');
        b.dataset.route = r.id;
        b.innerHTML = '<span>' + dots + '</span>' + r.label + '<small></small>';
        b.onclick = () => select(r.id);
        rows.append(b);
      }
      if (!shown.length) rows.textContent = routes.length ? '导线已隐藏' : '当前组件没有可连接的导线';
    }
    shown.forEach((r, i) => {
      const b = rows.children[i];
      b.classList.toggle('active', selected === r.id);
      b.querySelector('small').textContent = Math.round(r.lengthMm) + ' mm';
    });
  }
  function mechanism(d) {
    const k = knee(d, 1),
      cx = 121,
      scale = 0.61,
      bottom = 176;
    const x = 65 * scale,
      y = bottom - d * scale,
      kx = k.y * scale,
      ky = y + k.drop * scale;
    const h = cx + 116;
    $('kinematics').innerHTML = `
    <g stroke-linecap="round" stroke-linejoin="round" fill="none">
      <path d="M${cx - x},${y}H${cx + x}" stroke="#2f4963" stroke-width="10"/>
      <path d="M${cx - kx},${ky} L${cx},${bottom} L${cx + kx},${ky}" stroke="#6284a2" stroke-width="9"/>
      <path d="M${cx - x},${y} L${cx - kx},${ky} M${cx + x},${y} L${cx + kx},${ky}" stroke="#ef7025" stroke-width="10"/>
      <path d="M${cx},${y + 7}V${bottom - 11} M${cx + x + 10},${y}H${h + 7} M${cx + 11},${bottom}H${h + 7}" stroke="#9baebe" stroke-dasharray="3 4"/>
      <path d="M${h},${y}V${bottom}m-3 -4l3 4 3-4 M${h - 3},${y + 4}l3 -4 3 4" stroke="#186ad0" stroke-width="1.5"/>
      ${[
        [cx - x, y],
        [cx + x, y],
        [cx - kx, ky],
        [cx + kx, ky],
        [cx, bottom],
      ]
        .map(
          ([a, b], i) =>
            '<circle cx="' +
            a +
            '" cy="' +
            b +
            '" r="' +
            (i === 4 ? 7 : 5) +
            '" fill="#fff" stroke="#293f56" stroke-width="3"/>',
        )
        .join('')}
    </g>
    <g font-size="12" fill="#476282" text-anchor="middle"><text x="${cx}" y="${y + 22}">130</text>
      <text x="${cx + kx + 10}" y="${(y + ky) / 2}">110</text><text x="${cx + kx * 0.52 + 23}" y="${(ky + bottom) / 2 + 8}">195</text>
      <rect x="${h - 22}" y="${(y + bottom) / 2 - 11}" width="44" height="22" rx="4" fill="#e9f3ff"/>
      <text x="${h}" y="${(y + bottom) / 2 + 4}" fill="#115fc2" font-weight="bold">${d}</text>
      <text x="18" y="177">mm</text>
    </g>`;
    $('geometry-info').innerHTML = dl([
      ['前髋角 / 后髋角', (-k.arm).toFixed(1) + '° / ' + (-knee(d, -1).arm).toFixed(1) + '°'],
      ['底板离地', d + 62.5 + ' mm'],
    ]);
  }
  const steps = [
    ['机身与髋座', p => p.id === 1],
    ['电控与顶盖', p => p.id <= 3],
    ['四台髋电机', p => p.name.endsWith('Hip')],
    ['主动臂与从动臂', p => /(Arm|Rod)$/.test(p.name)],
    ['轮端电机与线束', p => p.name.endsWith('Motor')],
    ['轮辋与轮胎', () => true],
  ];
  function endSteps() {
    step = 5;
    $('steps').hidden = true;
  }
  function setStep(i) {
    members.leave();
    if (i >= steps.length) {
      endSteps();
      refresh();
      return;
    }
    selectBottom(0);
    step = i;
    selected = null;
    installed = modules.filter(p => steps.slice(0, i + 1).some(([, test]) => test(p))).map(p => p.id);
    $('steps').hidden = false;
    $('prev').disabled = !i;
    $('progress').textContent = i + 1 + ' / 6　' + steps[i][0];
    $('next').textContent = i === 5 ? '完成' : '下一步';

    refresh();
  }
  $('next').onclick = () => setStep(step + 1);
  $('prev').onclick = () => setStep(step - 1);
  $('play').onclick = () => {
    if ($('steps').hidden) setStep(0);
    else $('vt-all').click();
  };
  $('vt-all').onclick = () => {
    installed = all;
    selected = null;
    endSteps();
    refresh();
  };
  $('grid').onclick = () => {
    grid = !grid;
    refresh();
  };
  $('reset').onclick = () => {
    members.load();
    setView('work');
    view = 'work';
    grid = true;
    xray = false;
    visibleKinds = [...cableKinds];
    height.value = 240;
    catalog.library.closeDrawer();
    $('vt-all').click();
    stage?.orient(0);
  };
  $('home').onclick = () => {
    height.value = 240;
    refresh();
  };
  height.oninput = refresh;
  function refresh() {
    const d = +height.value,
      assembly = assemble(d, installed),
      complete = installed.length === all.length;
    const routes = harness(assembly.poses);
    const wire = routes.find(r => r.id === selected);
    wiringPanel(routes);
    const motors = assembly.parts.filter(p => p.item.ref.part === motor.id);
    for (const p of modules) {
      const row = $('row-' + p.id);
      row.classList.toggle('active', selected === p.id);
      row.classList.toggle('missing', !installed.includes(p.id));
      row.querySelector('input').checked = installed.includes(p.id);
    }
    $('vt-count').textContent = installed.length + ' / ' + all.length;
    $('w6-count').classList.toggle('partial', !complete);
    $('w6-count').innerHTML =
      '<i class="dot"></i>' +
      (complete ? '组件齐全' : '已装 ' + installed.length + ' 组') +
      '　' +
      installed.reduce((sum, id) => sum + modules[id - 1].meshes.length, 0) +
      ' 个 CAD 节点';
    $('weight').textContent =
      (complete ? '整机估重 ' : '已装估重 ') + (assembly.kg + members.kg).toFixed(2) + ' kg';
    height.style.setProperty('--a', ((d - 200) * 100) / 70 + '%');
    $('length').textContent = d + ' mm';
    $('grid').setAttribute('aria-pressed', String(grid));
    $('hint').textContent = view === 'solo' ? '拖动旋转　滚轮缩放' : '拖动旋转　滚轮缩放　单击选件';
    $('caption').textContent = wire
      ? wire.label + ' · ' + Math.round(wire.lengthMm) + ' mm'
      : view === 'dual'
        ? '分解视图 · 线束保留合装位置'
        : xray
          ? '线束透视 · 线径放大显示'
          : selected
            ? title(modules[selected - 1])
            : '双侧五连杆  ·  双轮独立驱动';
    $('selection').hidden = !selected || !!wire || xray;
    if (selected && !wire && !xray) {
      const p = modules[selected - 1];
      $('component').textContent = title(p);
      $('description').textContent = p.note;
      $('w6-info').innerHTML = dl([
        ['装配状态', installed.includes(selected) ? '已安装' : '已拆下'],
        ['连接至', p.parent ? modules[p.parent - 1].label : '装配基准'],
        ['CAD 节点', p.meshes.length],
      ]);
    }
    mechanism(d);
    $('specs').innerHTML = dl([
      ['轮径 × 胎宽', '240 × 70 mm'],
      ['轮心距', '390 mm'],
      ['外宽', '461.6 mm'],
      ['高度（含急停）', d + 203.5 + ' mm'],
    ]);
    $('motor-summary').textContent =
      '髋部 ' +
      motors.filter(p => modules[p.item.id - 1].name.endsWith('Hip')).length +
      ' 台　轮端 ' +
      motors.filter(p => modules[p.item.id - 1].name.endsWith('Motor')).length +
      ' 台';
    $('power-info').innerHTML = dl([
      ['单台质量', motor.mass_g + ' g'],
      ['减速比', motor.parameters.ratio + ' : 1'],
      ['通信接口', motor.parameters.protocol],
    ]);
    stage?.update(assembly, selected, view, grid, routes, visibleKinds, xray);
    sync.update(current(), false);
    $('w6-generate').disabled = $('exportMapping').disabled = !complete;

    demo($('steps').hidden ? 'assemble' : 'finish');
  }
  function current() {
    return { kind: 'w6', installed, additions: members.items, legMm: height.valueAsNumber };
  }
  $('syncHelp').textContent =
    '常规导出固定腿长，左右轮独立驱动。绑定实例时可选完整版，初始腿长 240 mm，包含双侧五连杆闭环。示例脚本只做接地检查，自平衡需另接控制器。';
  dialog.querySelector('main p').textContent =
    '模型包包含机型 XML、URDF、运行配置、脚本、装配快照和含完整线束的 GLB。透视、分解和隐藏导线不影响导出。';

  function locate(id) {
    const wire = id.startsWith('wire-');
    setView('work');
    view = 'work';
    selected = null;
    xray = wire;
    visibleKinds = [...cableKinds];
    select(wire ? id.slice(5) : modules.find(p => p.name === id)?.id);
    stage.orient(0);
    if (wire) $('routes').querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }
  function review(id = '') {
    const d = height.valueAsNumber,
      assembly = assemble(d, installed);
    const routes = harness(assembly.poses);
    const rows = [
      ['整机', '装配状态', $('vt-count').textContent],
      ['整机', '已装估重', (assembly.kg + members.kg).toFixed(3) + ' kg'],
      ['几何', '髋轴至轮轴垂距', d + ' mm'],
      ['几何', '主动臂 / 从动臂', '110 / 195 mm'],
      ['几何', '轮距 / 轮径', '390 / 240 mm'],
      ['驱动', '关节电机', motor.model + ' × ' + assembly.parts.filter(p => p.item.ref.part === motor.id).length],
      ['导线', '线束段数', routes.length],
      ...routes.map(r => ['导线', r.label, r.lengthMm + ' mm']),
      ['仿真', '关节通道', '左轮 0 / 右轮 1'],
      ['仿真', '步长', '2 ms'],
    ];
    $('syncRows').innerHTML = rows
      .map(row => '<tr>' + row.map(v => '<td>' + v + '</td>').join('') + '</tr>')
      .join('');
    mapping.open(id);
  }
  $('review').onclick = () => review();
  $('w6-generate').onclick = () => review();
  $('exportMapping').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([compileW6(current())['assembly.json']], { type: 'application/json' }));
    a.download = w6Name + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  try {
    stage = createStage($('viewport'), select, signal, members);
    refresh();
    document.body.dataset.ready = 'true';
  } catch (e) {
    $('err').textContent = '无法显示三维预览，请使用支持 WebGL 的浏览器打开。' + e.message;
    throw e;
  }
  serveWorkshopMcp({
    signal,
    current,
    sync,
    replace(a) {
      members.load(a.additions);
      installed = a.installed;
      height.value = a.legMm;
      selected = null;
      endSteps();
      refresh();
    },
    busy: () => members.dragging || !!document.querySelector('dialog[open]') || !$('steps').hidden,
    parts(query) {
      const terms = normalizePartQuery(query.query ?? '')
        .split(/\s+/)
        .filter(Boolean);
      const parts = modules.map(m => ({
        id: m.name,
        label: title(m),
        kind: 'module',
        specification: m.ref.model,
        installed: installed.includes(m.id),
      }));
      const routes = harness(assemble(height.valueAsNumber, installed).poses);
      for (const r of harness(assemble(height.valueAsNumber).poses)) {
        parts.push({
          id: 'wire-' + r.id,
          label: r.label,
          kind: 'wire',
          installed: routes.some(t => t.id === r.id),
          specification: r.pairs.map(p => circuits[p.kind].label + ' ' + p.wire.awg + ' AWG').join(' / '),
        });
      }
      parts.push(...members.installedParts());
      return partPage(
        [
          ...parts.filter(
            p =>
              (!query.kind || p.kind === query.kind) &&
              terms.every(t => normalizePartQuery([p.id, p.label, p.specification].join(' ')).includes(t)),
          ),
          ...catalog.library.findParts(query.query ?? '', query.kind),
        ],
        query,
      );
    },
    details: () => ({
      modules: modules.map(m => ({ id: m.id, name: m.name, label: title(m) })),
      wires: harness(assemble(height.valueAsNumber, installed).poses).map(({ id, label, lengthMm }) => ({
        id,
        label,
        lengthMm,
      })),
    }),
  });

  return {
    resetPose: () => $('home').click(),
    summary: bom =>
      bom
        ? [
            ...modules.filter(p => installed.includes(p.id)).map(p => title(p)),
            '线束 × ' + harness(assemble(height.valueAsNumber, installed).poses).length + ' 段',
          ]
        : [
            $('w6-count').textContent,
            $('weight').textContent,
            $('wire-count').textContent,
            sync.state().status === 'error' ? sync.state().message : '五连杆按当前腿长固定',
          ],
    current,
    view: changeView,
    locate,
    visual: () => w6Visual(height.valueAsNumber, members.items),
    membersChanged: refresh,
    reviewMember: review,
    unselect: () => {
      selected = null;
      xray = false;
    },
    reviewPart: () => review(typeof selected === 'string' ? 'wire-' + selected : modules[(selected || 1) - 1].name),
  };
}
