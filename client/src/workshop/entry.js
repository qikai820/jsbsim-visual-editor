import { $, I, btn, html, bottomTabs } from './ui';
import { currentProject, isProject, projects, rememberProject } from './project';
import { demoActions, projectViews, targetOrigin, workshopButtons, workshopOrigin } from './toolbar';
import { modelSync } from './sync';
import { partMap } from './partMap';
import { createCatalog } from './parts/browser';
import { normalizePartQuery } from './parts/catalog';
import { freeAssembly } from './freeAssembly';
import './workspace.css';

const hosted = document.documentElement.classList.contains('hosted');
const selector = $('project');
const dialogOpen = () => !!document.querySelector('dialog[open]');
const state = { project: currentProject(), view: 'work', action: 'demo', sync: 'pending', message: '' };
let active,
  controller,
  pending,
  queued = false;

function toolbar() {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    if (!active) return;
    if (active.summary) refreshSummary();
    state.drawer = $('library-drawer').getAttribute('aria-expanded') === 'true';
    state.modal = dialogOpen();
    selector.value = state.project;
    const [glyph, label] = demoActions[state.action];
    html('play', I(glyph) + label);
    $('play').disabled = !!state.playDisabled;
    for (const button of $('mode').children) {
      const selected = button.dataset.view === state.view;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    if (hosted) parent.postMessage({ type: 'workshop.toolbar', state }, targetOrigin);
  });
}

const catalog = createCatalog(() => active, openProject);
const { library } = catalog;
const sync = modelSync(
  (sync, message) => {
    Object.assign(state, { sync, message });
    const status = $('publish').querySelector('small');
    if (status) {
      status.dataset.status = sync;
      status.title = message;
      status.textContent =
        sync === 'error' ? message : sync === 'pending' ? '正在生成…' : '已生成 · ' + activeModel;
    }
    toolbar();
  },
  async () => active?.visual?.() ?? {},
);
const mapping = partMap(
  () => active.current(),
  id => {
    showTree(true);
    active.locate(id);
  },
);
let activeModel = '';
function showTree(tree) {
  $('library-sidebar').classList.toggle('tree-on', tree);
  for (const [i, tab] of Array.from($('lt').children).entries()) {
    tab.classList.toggle('active', !!i === tree);
    tab.setAttribute('aria-pressed', String(!!i === tree));
  }
  if (tree) {
    $('q').value = '';
    renderTree();
  }
}
const treeVisible = () => $('library-sidebar').classList.contains('tree-on');
function renderTree() {
  if (active?.tree) return active.tree();
  const terms = normalizePartQuery($('q').value).split(/\s+/).filter(Boolean);
  for (const row of $('lib').querySelectorAll('[data-search]')) {
    const words = normalizePartQuery(row.dataset.search);
    row.hidden = !terms.every(term => words.includes(term));
  }
  for (const section of $('lib').querySelectorAll('section')) {
    section.hidden = !section.querySelector('[data-search]:not([hidden])');
  }
  $('tree-empty').hidden = !!$('lib').querySelector('[data-search]:not([hidden])');
}
function setView(view) {
  library.closeDrawer();
  state.view = view;
  document.body.classList.toggle('preview-only', view === 'solo' && state.project !== 'quad');
  toolbar();
}
function demo(action, disabled = false) {
  state.action = action;
  state.playDisabled = disabled;
  toolbar();
}

for (const p of projects) selector.add(new Option(p.zh, p.id));
selector.onchange = () => openProject(selector.value);
$('q').before(document.createRange().createContextualFragment(I('search')));
$('q').oninput = renderTree;
btn('lt', 'cube', '模型库', () => showTree(false));
btn('lt', 'tree', '装配树', () => showTree(true));
html('reset', I('reset') + '<span class=tiny3>重置</span>');
$('mapClose').onclick = () => $('mapping').close();
const observer = new MutationObserver(toolbar);
for (const dlg of document.querySelectorAll('dialog')) observer.observe(dlg, { attributeFilter: ['open'] });
observer.observe($('library-drawer'), { attributeFilter: ['aria-expanded'] });

document.addEventListener('keydown', e => {
  if (!active || dialogOpen() || e.isComposing || e.defaultPrevented) return;
  if (e.key === 'Escape') {
    if (treeVisible()) {
      $('q').value = '';
      renderTree();
    } else library.clear();
    library.closeDrawer();
    active.stop?.();
  }
  if (
    e.key === '/' &&
    !e.target.closest('input,select,textarea') &&
    (state.view === 'work' || (state.project !== 'quad' && state.view === 'dual'))
  ) {
    e.preventDefault();
    library.openDrawer();
    $(treeVisible() ? 'q' : 'library-query').focus();
  }
});
window.addEventListener('message', event => {
  if (event.source !== parent || !workshopOrigin(event.origin)) return;
  const { type, command } = event.data ?? {};
  if (type === 'workshop.hide') active?.stop?.();
  if (!hosted) return;
  if (type === 'workshop.requestToolbar') toolbar();
  if (type === 'workshop.links') {
    mapping.bind(event.data.project, event.data.links);
    return;
  }
  if (type === 'workshop.locate' && !dialogOpen()) {
    const {project,id}=event.data;
    if (!isProject(project) || typeof id!=='string') return;
    void openProject(project).then(() => {
      if (active && state.project === project) {
        showTree(true);
        active.locate(id);
      }
    });
    return;
  }
  if (type !== 'workshop.command' || dialogOpen()) return;
  if (isProject(command?.project)) openProject(command.project);
  else if (!active) return;
  else if (projectViews(state.project).some(([view]) => view === command)) active.view(command);
  else if (workshopButtons.includes(command)) $(command).click();
});

// Only the quad's flight view has a second scene and a linked control dock.
const flight = $('flight').cloneNode(true);
const dock = $('linkdock').cloneNode(true);
const mapNote = $('mapping').querySelector('main p');
const defaultNote = mapNote.textContent;
function clearPanels(id) {
  document.body.className = 'work';
  document.body.dataset.project = id;
  delete document.body.dataset.ready;
  for (const key of [
    'lib',
    'tree-actions',
    'tools',
    'views',
    'bt',
    'lower',
    'rt',
    'part',
    'details',
    'free-rt',
    'free-part',
    'free-details',
    'publish',
    'foot',
    'mode',
  ]) {
    $(key).replaceChildren();
  }
  $('tree-empty').hidden = true;
  $('q').value = '';
  $('inspector').classList.remove('editing-member');
  $('inspector').scrollTop = 0;
  $('lower').className = '';
  $('bottom-summary').hidden = true;
  $('bottom-summary').replaceChildren();
  $('switches').replaceChildren();
  $('toast').style.display = 'none';
  $('viewport')
    .querySelectorAll('canvas,#mountAxes,#mountPanel,[data-scene]')
    .forEach(node => node.remove());
  $('flight').replaceWith(flight.cloneNode(true));
  $('linkdock').replaceWith(dock.cloneNode(true));
  $('mapping').querySelector('.chip').textContent = 'JSBSim + MuJoCo';
  mapNote.textContent = defaultNote;
  $('exportMapping').disabled = false;
  $('exportMapping').onclick = $('review').onclick = $('reset').onclick = $('play').onclick = null;
  $('mapLength').onchange = $('mapProp').onchange = null;
  $('hint').innerHTML = I('mouse') + ' 左键旋转　右键平移　滚轮缩放';
  activeModel = '';
}
let bottom = 0,
  collapsed = false;
function selectBottom(index, hide = false) {
  bottom = index;
  collapsed = hide;
  bottomTabs(
    index,
    selectBottom,
    () => active.resetPose(),
    hide,
    () => selectBottom(index, !hide),
  );
  $('lower').classList.toggle('hide', !!bottom || hide);
  $('bottom-summary').hidden = !bottom || hide;
  refreshSummary();
}
function refreshSummary() {
  if (!bottom || collapsed) return;
  const items = active.summary(bottom === 2);
  $('bottom-summary').replaceChildren(
    ...items.map(label => {
      const item = document.createElement('span');
      item.textContent = label;
      return item;
    }),
  );
}
function modelPanel(name, prefix, mapId) {
  activeModel = name;
  $('mapping').querySelector('.chip').textContent = name;
  html('tree-actions', '<span id="vt-count"></span><button id="vt-all">全部装配</button>');
  html('rt', I('settings') + '零件属性<span class="grow"></span>');
  btn('rt', '', '零件对应', () => active.reviewPart()).id = mapId;
  html('publish', '<small id="' + prefix + '-status" role="status"></small>');
  const generate = btn('publish', '', '生成模型', () => $('review').click());
  generate.className = 'primary';
  generate.id = prefix + '-generate';
}
function load(id) {
  if (id === 'voliro_t') return import('./voliro/workshop');
  if (id === 'w6') return import('./w6/workshop');
  if (id === 'f450') return import('./f450/workshop');
  return import('./workshop');
}
async function openProject(id, initial = false) {
  if (!isProject(id) || dialogOpen()) return;
  const request = (pending = Symbol(id));
  if (active && state.project === id) {
    showTree(true);
    return;
  }
  try {
    const module = await load(id);
    if (request !== pending || dialogOpen()) return;
    active?.stop?.();
    controller?.abort();
    sync.switchProject();
    active = null;
    controller = new AbortController();
    clearPanels(id);
    Object.assign(state, { project: id, sync: 'pending', message: '', playDisabled: false });
    setView('work');
    for (const [view, glyph, label] of projectViews(id)) {
      btn('mode', glyph, label, () => active.view(view)).dataset.view = view;
    }
    const members =
      id === 'quad' || id === 'arm'
        ? undefined
        : freeAssembly({
            id,
            signal: controller.signal,
            catalog,
            treeVisible,
            state,
            toolbar,
            renderTree,
          });
    active = module.mount({
      members,
      id,
      signal: controller.signal,
      sync,
      mapping,
      catalog,
      modelPanel,
      setView,
      demo,
      selectBottom,
      showTree,
      treeVisible,
      toolbar,
      state,
    });
    members?.start(active);
    if (active.summary) selectBottom(0);
    if (!initial) rememberProject(id);
    library.refreshPhotos();
    showTree(!initial || (id !== 'quad' && id !== 'arm'));
    toolbar();
  } catch (error) {
    if (pending !== request) return;
    console.error(error);
    $('foot').textContent = '工程加载失败 · ' + error;
    selector.value = state.project;
  }
}
openProject(state.project, true);
