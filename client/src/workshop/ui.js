import { toolbarIcons } from './toolbar';

export const $ = id => document.getElementById(id);
export const thumbs = {};
const paths = {
  ...toolbarIcons,
  grid: 'M3 3v18h18V3zM9 3v18m6 0V3M3 9h18M3 15h18',
  arm: 'M3 21h12M6 21l2-6h3l2 6M8 15 4 8l4-4 10 5-2 4-9-5M16 13v3l2 2m0-9 3 2v5',
  tree: 'M3 3h7v5H3zM5 8v11h6M5 13h6M12 11h9v4h-9zM12 17h9v4h-9z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  more: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  bolt: 'M13 2 4 14h7l-1 8 10-12h-8z',
  select: 'M4 3l5 17 3-7 8-3z',
  fit: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  check: 'M5 12l5 5L20 6',
  settings: 'M3 6h5m4 0h9M3 18h11m4 0h3M8 3h4v6H8zM14 15h4v6h-4z',
  mouse: 'M12 2c-9 0-7 10-7 13a7 7 0 0 0 14 0c0-3 2-13-7-13M12 6v4',
  list: 'M4 6h1m4 0h12M4 12h1m4 0h12M4 18h1m4 0h12',
  chart: 'M3 3v18h18M6 16l6-6 3 3 6-8',
  layers: 'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  pin: 'M21 10a9 9 0 1 0-18 0q0 5 9 12 9-7 9-12M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  shield: 'M12 2 4 5v7q1 7 8 10 7-3 8-10V5zM8 12l3 3 5-6',
  focus: 'M2 12h5m10 0h5M12 2v5m0 10v5M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
};
export function I(k) {
  return k ? '<svg class=i viewBox="0 0 24 24"><path d="' + paths[k] + '"/></svg>' : '';
}
export function btn(parent, k, label, fn, sel = false, title = '') {
  let b = document.createElement('button');
  b.innerHTML = I(k) + label;
  b.onclick = fn;
  b.classList.toggle('active', sel);
  b.title = title || b.innerText;
  $(parent).append(b);
  return b;
}
export function html(id, t) {
  $(id).innerHTML = t;
}
export function spec(rows) {
  return rows.map(([s, a]) => '<div class=spec><span>' + s + '</span><b>' + a + '</b></div>').join('');
}
export const escHTML = x =>
  String(x).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
paths.link = 'M10 14l4-4m-7 1L4 14a4.2 4.2 0 0 0 6 6l4-4m-4-8 4-4a4.2 4.2 0 0 1 6 6l-3 3';
paths.eye = 'M1 12q11-17 22 0-11 17-22 0M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0';

export function bottomTabs(index, select, reset, collapsed, toggle) {
  $('bt').replaceChildren();
  ['关节调试', '装配检查', '物料清单'].forEach((name, i) => {
    btn('bt', ['settings', 'shield', 'list'][i], name, () => select(i), i === index);
  });
  $('bt').insertAdjacentHTML('beforeend', '<div class="grow"></div>');
  btn('bt', 'reset', '复位', reset);
  btn('bt', collapsed ? 'more' : 'down', '', toggle, false, '展开或收起');
}
