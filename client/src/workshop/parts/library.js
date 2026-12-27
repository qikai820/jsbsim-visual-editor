import { projectOf } from './modelLibrary';
import {
  catalogKeywords,
  catalogCategory,
  catalogPageSize,
  fillOptions,
  filterByDiameter,
  normalizePartQuery,
  propulsionUses,
} from './catalog';

const paths = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  star: '<path d="m12 2.5 3 6.1 6.7 1-4.85 4.72 1.14 6.68L12 17.88 6 21l1.14-6.68L2.3 9.6l6.7-1Z"/>',
  clock: '<path d="M3.2 10A9 9 0 1 1 5 17.8M3 4.8v5.6h5.4M12 7.3V12l3.6 2.2"/>',
  search: '<circle cx="10.3" cy="10.3" r="7.4"/><path d="m16 16 5.3 5.3"/>',
  left: '<path d="m15.5 5-7 7 7 7"/>',
  right: '<path d="m8.5 5 7 7-7 7"/>',
  close: '<rect x="2.2" y="3.5" width="19.6" height="17" rx="2"/><path d="M9 4v16m8-11-3 3 3 3"/>',
  open: '<rect x="2.2" y="3.5" width="19.6" height="17" rx="2"/><path d="M9 4v16m5-11 3 3-3 3"/>',
  tight: '<path d="M3 5h18M3 10h18M3 15h18M3 20h18"/>',
  comfy:
    '<rect x="2" y="4" width="5" height="5" rx="1"/><rect x="2" y="15" width="5" height="5" rx="1"/><path d="M11 6.5h11M11 17.5h11"/>',
};
const glyph = k => '<svg class="glyph" viewBox="0 0 24 24" aria-hidden="true">' + paths[k] + '</svg>';
const stack =
  '<svg viewBox="0 0 56 50" fill="none"><g stroke="white" stroke-width="1.3" stroke-linejoin="round">' +
  [
    [2, 15],
    [28, 15],
    [15, 0],
  ]
    .map(
      ([x, y]) =>
        '<g transform="translate(' +
        x +
        ' ' +
        y +
        ')"><path fill="#6ab3ff" d="M1 9 13 2 25 9 13 16Z"/><path fill="#2382ed" d="M1 9 13 16V30L1 23Z"/><path fill="#075bc4" d="M13 16 25 9V23L13 30Z"/></g>',
    )
    .join('') +
  '</g></svg>';

// The tile order and short labels are presentation only. The live packs determine
// membership and totals, including categories that only exist in imported packs.
const layout = [
  ['motor', '无刷电机'],
  ['prop', '螺旋桨'],
  ['esc', '电调'],
  ['power_unit', '动力套装'],
  ['battery', '电池'],
  ['fc', '飞控'],
  ['pdb', '配电模块'],
  ['wire', '线材'],
  ['gnss', 'GNSS'],
  ['lidar', '激光雷达'],
  ['camera', '相机'],
  ['aircraft', '整机平台'],
  ['frame', '机架'],
  ['plate', '板材'],
  ['tube', '圆管'],
  ['connector', '管夹连接件'],
  ['screw', '螺钉'],
  ['bolt', '螺栓'],
  ['joint', '关节电机'],
  ['servo', '舵机'],
  ['dc_motor', '直流电机'],
  ['manipulator', '机械臂'],
  ['gripper', '夹爪'],
  ['cylinder', '电缸'],
  ['guide', '滑轨'],
  ['link', '连杆与型材'],
  ['hub_motor', '轮毂电机'],
];
const $ = name => document.getElementById('library-' + name);
const number = n => n.toLocaleString('en-US');
const storageKey = 'workshop.library.v1';
const assemblyTargets = new Map([
  ['link', 'arm'],
  ['guide', 'slide'],
  ...['motor', 'prop', 'esc', 'battery', 'fc', 'frame', 'joint', 'gripper'].map(k => [k, k]),
]);

function readPreferences() {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey));
    const ids = a => (Array.isArray(a) ? a.filter(x => typeof x === 'string') : []);
    return { favorites: ids(value?.favorites), recent: ids(value?.recent), dense: value?.dense === true };
  } catch {
    return { favorites: [], recent: [], dense: false };
  }
}

function button(title, svg, click) {
  const el = document.createElement('button');
  el.type = 'button';
  el.title = title;
  el.setAttribute('aria-label', title);
  el.innerHTML = svg;
  el.onclick = click;
  return el;
}

function setIcon(el, name, label) {
  el.innerHTML = glyph(name);
  el.title = label;
  el.setAttribute('aria-label', label);
}

export function createPartsLibrary({ packs, picture, icon, initial, inspect, actions, openProject }) {
  const sidebar = $('sidebar'),
    panel = document.getElementById('library');
  const categories = $('categories'),
    tabs = $('tabs'),
    rows = $('results');
  const query = $('query'),
    brand = $('brand'),
    use = $('use'),
    field = $('page');
  const preferences = readPreferences();
  const favorites = new Set(preferences.favorites);
  let recent = preferences.recent;
  const byId = new Map(),
    groups = new Map(),
    search = new Map();
  // null is the overview. The empty key explicitly opens the full inventory.
  let category = null,
    tab = 'browse',
    wide = false,
    page = 0,
    selected = initial;
  let matches = [];
  function persist() {
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({ favorites: [...favorites], recent, dense: preferences.dense }),
      );
    } catch {
      /* Storage may be unavailable. Keep the current session usable. */
    }
  }

  function reindex() {
    groups.clear();
    byId.clear();
    search.clear();
    groups.set('', { label: '全部模型', kind: 'all', items: [] });
    for (const [kind, label] of layout) groups.set(catalogCategory({ kind }), { kind, label, items: [] });
    for (const pack of packs) {
      for (const part of pack.parts) {
        const key = catalogCategory(part);
        if (!groups.has(key)) groups.set(key, { label: key, items: [] });
        const group = groups.get(key);
        group.items.push(part);
        groups.get('').items.push(part);
        byId.set(part.id, part);
        search.set(part, catalogKeywords(part));
      }
    }
    categories.replaceChildren();
    for (const [key, group] of groups) {
      const { kind, label, items } = group;
      if (!items.length) continue;
      // Only built-in kinds have a bundled tile. Imported labels are plain text.
      const tile = ['plate', 'screw', 'bolt'].includes(kind)
        ? picture(items[0])
        : key
          ? kind
            ? '<img alt="" src="/workshop-categories/' + kind + '.png"/>'
            : icon('cube')
          : stack;
      const b = button(
        label + ' · ' + number(items.length) + ' 项',
        '<span class="pic">' + tile + '</span><span class="word"><span></span><span class="num"></span></span>',
        () => go('browse', key),
      );
      b.dataset.kind = kind || items[0].kind;
      b.querySelector('.word span').textContent = label;
      b.querySelector('.num').textContent = number(items.length);
      group.button = b;
      categories.append(b);
    }
    refresh();
  }

  function go(section, key = null) {
    category = key;
    tab = section;
    query.value = '';
    resetFilters();
  }
  function resetFilters() {
    brand.value = use.value = '';
    page = 0;
    refresh();
  }
  function refresh() {
    const terms = normalizePartQuery(query.value).split(/\s+/).filter(Boolean);
    const browsing = tab === 'browse' && !terms.length;
    const showList = wide || !browsing || category !== null;
    panel.classList.toggle('wide', wide);
    panel.classList.toggle('list', showList);
    setIcon($('toggle'), wide ? 'close' : 'open', wide ? '收起模型库' : '展开模型库');
    $('toggle').setAttribute('aria-expanded', String(wide));
    for (const b of tabs.children) {
      b.classList.toggle('active', b.dataset.tab === tab);
      b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
    }
    for (const [key, group] of groups) {
      const active = browsing && key === (category ?? '');
      group.button?.classList.toggle('active', active);
      group.button?.setAttribute('aria-pressed', String(active));
    }
    if (!showList) return;
    const group = groups.get(category ?? '');
    let data = group.items;
    if (tab === 'favorites') data = data.filter(p => favorites.has(p.id));
    if (tab === 'recent') data = recent.map(id => byId.get(id)).filter(Boolean);
    if (terms.length) data = data.filter(p => terms.every(t => search.get(p).includes(t)));
    const sorted = values => [...new Set(values)].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    fillOptions('library-brand', '全部品牌', sorted(data.map(p => p.vendor)));
    if (brand.value) data = data.filter(p => p.vendor === brand.value);
    if (['screw', 'bolt'].includes(group.kind)) {
      matches = filterByDiameter('library-use', data);
    } else {
      const uses = sorted(data.flatMap(propulsionUses));
      use.hidden = !uses.length;
      use.setAttribute('aria-label', '适用机型');
      fillOptions('library-use', '全部机型', uses);
      matches = use.value ? data.filter(p => propulsionUses(p).includes(use.value)) : data;
    }
    const { select, stock, newFastener } = actions() || {};
    const heading = $('heading');
    const label = terms.length
      ? '搜索结果'
      : tab === 'favorites'
        ? '我的收藏'
        : tab === 'recent'
          ? '最近浏览'
          : group.label;
    heading.replaceChildren();
    if (!wide) heading.append(button('返回分类', glyph('left'), clear));
    const title = document.createElement('strong'),
      count = document.createElement('small');
    title.textContent = title.title = label;
    count.textContent = number(matches.length) + ' 项';
    heading.append(title, count);
    if (newFastener && ['screw', 'bolt'].includes(group.kind)) {
      const create = button('自定义创建' + group.label, '＋ 自定义', () => {
        closeDrawer();
        newFastener(group.kind, use.value ? matches[0] : undefined);
      });
      create.className = 'open-stock';
      heading.append(create);
    }
    if (stock && ['tube', 'plate'].includes(group.kind)) {
      const open = button('常用规格与自定义尺寸', '规格库', () => {
        closeDrawer();
        stock(group.kind);
      });
      open.className = 'open-stock';
      heading.append(open);
    }
    // Keep the former shortcuts to the current assembly separate from product selection.
    const target = assemblyTargets.get(group.kind);
    if (target && select) {
      const focus = button('查看车间的' + group.label + '属性', icon('focus'), () => {
        closeDrawer();
        select(target);
      });
      focus.className = 'locate';
      heading.append(focus);
    }
    renderPage(page);
  }
  function setStar(b, p) {
    const on = favorites.has(p.id);
    b.classList.toggle('mark', on);
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? '取消收藏' : '收藏';
    b.setAttribute('aria-label', b.title + ' ' + p.model);
  }
  function makeRow(p) {
    const row = document.createElement('div');
    row.className = 'entry';
    row.dataset.part = p.id;
    row.classList.toggle('on', p === selected);
    const sub = [
      projectOf(p) ? '装配工程' : p.vendor,
      p.parameters.wire_gauge,
      p.visual.template === 'fastener' ? p.parameters.material : '',
      projectOf(p)
        ? p.id
        : category && ['motor', 'prop'].includes(p.kind)
          ? p.parameters.supply || p.parameters.airframe_use
          : catalogCategory(p),
      p.mass_g != null ? p.mass_g + ' g' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const choose = button(
      p.model + ' · ' + sub,
      '<span class="pic">' + picture(p) + '</span><span class="names"><span></span><small></small></span>',
      () => {
        visit(p);
        inspect(p);
      },
    );
    choose.className = 'choose';
    choose.querySelector('.names span').textContent = p.model;
    choose.querySelector('small').textContent = sub;
    row.append(choose);
    const project = projectOf(p);
    if (project) {
      const open = button('打开工程 · ' + p.model, '打开', () => {
        visit(p);
        closeDrawer();
        openProject(project);
      });
      open.dataset.project = project;
      open.className = 'open-project';
      row.append(open);
    }
    const add = !project && actions()?.quickAdd?.(p);
    if (add) {
      const plus = button('添加 ' + p.model, icon('plus'), () => {
        visit(p);
        closeDrawer();
        add();
      });
      plus.className = 'add';
      plus.dataset.addPart = p.id;
      if (['lidar', 'camera', 'gps'].includes(p.kind)) plus.dataset.sensorAdd = p.kind;
      row.append(plus);
    }
    const star = button('收藏', glyph('star'), () => {
      if (favorites.has(p.id)) favorites.delete(p.id);
      else favorites.add(p.id);
      persist();
      setStar(star, p);
      if (tab === 'favorites') refreshKeepingScroll();
    });
    star.className = 'fav';
    setStar(star, p);
    row.append(star);
    return row;
  }
  function renderPage(index) {
    const pages = Math.max(1, Math.ceil(matches.length / catalogPageSize));
    page = Math.min(pages - 1, Math.max(0, index));
    const start = page * catalogPageSize,
      items = matches.slice(start, start + catalogPageSize);
    rows.replaceChildren(...items.map(makeRow));
    rows.scrollTop = 0;
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'nothing';
      empty.textContent =
        tab === 'favorites' ? '暂无匹配的收藏' : tab === 'recent' ? '暂无匹配的浏览记录' : '没有匹配的部件';
      empty.append(
        document.createElement('br'),
        button('查看全部模型', '查看全部模型', () => go('browse', '')),
      );
      rows.append(empty);
    }
    $('paging').firstElementChild.textContent = items.length
      ? number(start + 1) + '–' + number(start + items.length) + ' / ' + number(matches.length)
      : '0 项';
    field.value = String(page + 1);
    $('pages').textContent = '/ ' + pages;
    $('prev').disabled = page === 0;
    $('next').disabled = page === pages - 1;
  }
  function refreshKeepingScroll() {
    const pos = rows.scrollTop;
    refresh();
    rows.scrollTop = pos;
  }
  function visit(part) {
    selected = part;
    recent = [part.id, ...recent.filter(id => id !== part.id)].slice(0, 48);
    persist();
    if (tab === 'recent') refreshKeepingScroll();
    else for (const row of rows.children) row.classList.toggle('on', row.dataset.part === part.id);
  }
  function density() {
    rows.classList.toggle('dense', preferences.dense);
    setIcon($('density'), preferences.dense ? 'comfy' : 'tight', preferences.dense ? '图文列表' : '紧凑列表');
  }
  function clear() {
    wide = false;
    query.blur();
    go('browse');
  }
  const narrow = matchMedia('(max-width: 970px)');
  const singlePane = matchMedia('(max-width: 460px)');
  function drawer(open) {
    open = open && narrow.matches;
    sidebar.classList.toggle('drawer-open', open);
    $('drawer').setAttribute('aria-expanded', String(open));
  }
  const closeDrawer = () => drawer(false);
  narrow.addEventListener('change', e => {
    // The resize notification can arrive after the first narrow-screen click.
    if (!e.matches) closeDrawer();
  });
  singlePane.addEventListener('change', () => {
    if (singlePane.matches && wide) {
      wide = false;
      refreshKeepingScroll();
    }
  });
  $('drawer').onclick = () => drawer(!sidebar.classList.contains('drawer-open'));
  document.addEventListener('pointerdown', e => {
    if (sidebar.classList.contains('drawer-open') && !sidebar.contains(e.target) && !$('drawer').contains(e.target))
      closeDrawer();
  });
  for (const [name, key, label] of [
    ['browse', 'grid', '分类'],
    ['favorites', 'star', '收藏'],
    ['recent', 'clock', '最近'],
  ]) {
    const b = button(label, glyph(key) + label, () => go(name));
    b.dataset.tab = name;
    tabs.append(b);
  }
  $('search').insertAdjacentHTML('afterbegin', glyph('search'));
  $('toggle').onclick = () => {
    wide = !wide;
    if (!wide && category === '') category = null;
    refreshKeepingScroll();
  };
  $('density').onclick = () => {
    preferences.dense = !preferences.dense;
    density();
    persist();
  };
  query.oninput = () => {
    category = null;
    tab = 'browse';
    resetFilters();
  };
  brand.onchange = use.onchange = () => {
    page = 0;
    refresh();
  };
  setIcon($('prev'), 'left', '上一页');
  setIcon($('next'), 'right', '下一页');
  $('prev').onclick = () => renderPage(page - 1);
  $('next').onclick = () => renderPage(page + 1);
  field.onchange = () => renderPage(/^\d+$/.test(field.value) ? Number(field.value) - 1 : page);
  field.onkeydown = e => {
    if (e.key === 'Enter') field.blur();
  };
  density();
  reindex();
  return {
    reindex,
    findParts(query, kind) {
      const terms = normalizePartQuery(query).split(/\s+/).filter(Boolean);
      return groups
        .get('')
        .items.filter(
          part =>
            (!kind || part.kind === kind || catalogCategory(part) === kind) &&
            terms.every(term => search.get(part).includes(term)),
        );
    },
    reveal(part) {
      go('browse', catalogCategory(part));
      renderPage(Math.floor(matches.indexOf(part) / catalogPageSize));
      visit(part);
      rows.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
      drawer(true);
    },
    visit,
    clear,
    openDrawer: () => drawer(true),
    closeDrawer,
    refreshPhotos: refreshKeepingScroll,
  };
}
