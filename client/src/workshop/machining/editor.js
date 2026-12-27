import template from './panel.html?raw';
import css from './panel.css?inline';
import {
  names as defaults,
  base,
  rhoOf,
  matNames,
  density,
  profile,
  capsule,
  cuts,
  inside,
  badPoly,
  wrap,
  invalid,
  boardSizes,
  boardGauges,
  roundSizes,
  lengths,
  measure,
  extract,
  keys,
  safe,
  matCode,
  fmt,
  validValue,
  validSpec,
} from './profile';
import { weight } from './mass';
import { downloadDrawing } from './drawing';
const storageKey = 'workshop.stock.v1';
export function editStock(dialog, options) {
  const host = document.createElement('div');
  dialog.replaceChildren(host);
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '<style>' + css + '</style>' + template;
  const names = defaults.slice();
  const independent = !!options.independent;
  const allowed = i => !independent || (i >= 2 && (i !== 3 || !!options.tubeName));
  let data = base();
  data.link = options.linked;
  for (const [i, p] of options.jobs.entries()) if (p) data.parts[i] = structuredClone(p);
  if (options.plateName) names[2] = options.plateName;
  if (options.tubeName) names[3] = options.tubeName;
  if (options.material !== undefined) {
    data.parts[options.index].mat = options.material;
    delete data.parts[options.index].rho;
  }
  const initial = data.parts.map((p) => JSON.stringify(p));
  dialog.showModal();
  const app = shadow.getElementById('wk-machine'),
    $ = (s) => app.querySelector(s),
    $$ = (s) => [...app.querySelectorAll(s)];
  const icons = {
    box: 'M12 2 2.7 7.2v9.7L12 22l9.3-5.1V7.2L12 2zm0 20V12L2.7 7.2M12 12l9.3-4.8M7 4.8l9.4 5.1',
    layers: 'm12 2 10 5.1L12 12 2 7.1 12 2ZM2 12l10 5 10-5M2 17l10 5 10-5',
    next: 'm9 5 7 7-7 7',
    down: 'm6 9 6 6 6-6',
    minus: 'M5 12h14',
    plus: 'M12 5v14M5 12h14',
    undo: 'M3 11h12a6 6 0 0 1 0 12h-4M3 11l6-6M3 11l6 6',
    redo: 'M21 11H9a6 6 0 0 0 0 12h4M21 11l-6-6M21 11l-6 6',
    tree: 'M3 3h8v5H3zM13 11h8v4h-8zM13 18h8v4h-8zM6 8v12h7M6 13h7',
    spec: 'M2 6h7m5 0h8M9 3h5v6H9zM2 18h12m5 0h3m-8-3h5v6h-5zM2 12h2m5 0h13M4 10h5v4H4z',
    shape: 'M3 4h13l5 5v11H3zM8 4v4M3 9h4M16 4v5h5',
    pointer: 'M4 3l16 8-7.1 2.1L10 21z',
    hole: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 1v6M12 17v6M1 12h6M17 12h6M12 11v2M11 12h2',
    slot: 'M7 7h10a5 5 0 1 1 0 10H7A5 5 0 1 1 7 7zM6 12h2m8 0h2',
    grid: 'M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM15 15h6v6h-6z',
    cut: 'M4 6h7M4 18h7M14 3v18M18 6h3M18 18h3M4 6v12M21 6v12',
    fit: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6M8 8h8v8H8z',
    check: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M8 12l3 3 5-6',
    warn: 'M12 3 1.5 21h21L12 3zM12 9v5M12 17v.3',
    trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
    pencil: 'm4 16-1 5 5-1L21 7l-4-4L4 16ZM14 6l4 4',
    flat: 'M3 5h18v14H3zM8 12h8m-4-4v8',
    scale: 'M3 5h18v14H3zM6 5v5M10 5v3M14 5v5M18 5v3',
    link: 'M9 15l6-6M7 12l-2 2a4 4 0 0 0 5 6l4-4M17 12l2-2a4 4 0 0 0-5-6l-4 4',
  };
  const ico = (name, n = 16) =>
    `<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
  $$('[data-icon]').forEach((b) => (b.innerHTML = ico(b.dataset.icon, 18)));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  let which = options.index,
    sel = data.parts[which].features.length ? 0 : -1,
    view = 0,
    tool = 'pick',
    yaw = 30,
    zoom = 1,
    pitch = 0.72,
    roll = 26,
    sketch = [],
    hover = null,
    drag = null,
    err = '',
    before = [],
    after = [];
  const styles = { showDim: true, weave: true, grid: true };
  const part = () => data.parts[which],
    tube = () => which >= 3,
    feat = () => part().features[sel],
    plate = () => which < 2;
  let draft = null;
  const pi = Math.PI,
    rad = pi / 180,
    rnd = (x, n = 1) => +x.toFixed(n),
    clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const hypot = Math.hypot,
    unit = (a, b) => [a / hypot(a, b), b / hypot(a, b)];
  function snap() {
    return clone({ which, sel, data });
  }
  function change(fn) {
    const prev = snap();
    fn();
    if (JSON.stringify(prev.data) !== JSON.stringify(data)) {
      before.push(prev);
      if (before.length > 42) before.shift();
      after = [];
    }
    err = '';
    render();
  }
  function undo(back) {
    const from = back ? before : after,
      to = back ? after : before;
    if (!from.length) return;
    to.push(snap());
    const s = from.pop();
    if (which !== s.which) {
      zoom = 1;
      view = 0;
    }
    data = s.data;
    which = s.which;
    sel = s.sel;
    cancel();
    render();
  }
  function cancel() {
    tool = 'pick';
    sketch = [];
    hover = null;
    err = '';
    draft = null;
  }
  function linkMount() {
    if (!data.link || !plate()) return;
    const m = part().features.find((f) => f.kind === 'mount'),
      other = data.parts[1 - which];
    if (m)
      other.features = [
        { ...m, id: other.features[0].id },
        ...other.features.filter((f) => f.kind !== 'mount'),
      ];
  }
  function check() {
    const v = invalid(part());
    if (v) return v;
    if (plate() && (data.link || view === 2) && invalid(data.parts[1 - which]))
      return names[1 - which] + ' · ' + invalid(data.parts[1 - which]);
    if (plate() && view === 2 && options.misaligned) return '上下板位姿不同，请复核安装孔对齐';
    if (plate() && view === 2 && !data.link) {
      const a = data.parts[0].features[0],
        b = data.parts[1].features[0];
      if (a.x !== b.x || a.y !== b.y) return '上下安装孔轴线偏移';
    }
    return '';
  }
  const swatches = new Map();
  function textile(m) {
    if (swatches.has(m)) return swatches.get(m);
    const c = document.createElement('canvas');
    c.width = c.height = 96;
    const g = c.getContext('2d');
    let seed = 73;
    const noise = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const pix = g.createImageData(96, 96);
    for (let j = 0; j < 96; j++)
      for (let i = 0; i < 96; i++) {
        const u = (i + j + 96) % 96,
          v = (i - j + 96) % 96;
        const a = Math.floor(u / 12),
          b = Math.floor(v / 12),
          weft = m === 1 ? (a + b) % 2 : (a + b) % 4 < 2;
        const x = (weft ? u : v) % 12,
          y = (weft ? v : u) % 12,
          k = Math.sin((pi * x) / 12),
          line = 4 * Math.sin(x * 2.4) + 3 * noise();
        const l = (weft ? 1 : 0.48) * (8 + 24 * k + line + 4 * Math.cos((pi * y) / 12)),
          idx = 4 * (j * 96 + i);
        const rgb =
          m === 1 ? [164 + l * 0.75, 157 + l * 0.78, 85 + l * 0.95] : [13 + l * 0.9, 20 + l, 29 + l * 1.02];
        pix.data.set([...rgb, 255], idx);
      }
    g.putImageData(pix, 0, 0);
    swatches.set(m, c);
    return c;
  }
  function makeCanvas(c, mult = 1) {
    const w = c.clientWidth,
      h = c.clientHeight,
      d = Math.max(2, Math.min(3, window.devicePixelRatio || 1)) * mult;
    if (!w || !h) return null;
    c.width = Math.round(w * d);
    c.height = Math.round(h * d);
    const g = c.getContext('2d');
    g.scale(d, d);
    g.lineJoin = g.lineCap = 'round';
    return { g, w, h };
  }
  let colors = {};
  function palette() {
    const ctx = document.createElement('canvas').getContext('2d');
    const el = document.createElement('span');
    app.append(el);
    for (const k of [
      'paper',
      'text',
      'dim',
      'blue',
      'sel',
      'hot',
      'grid',
      'base',
      'good',
      'bad',
      'inputline',
    ]) {
      el.style.color = 'var(--' + k + ')';
      ctx.fillStyle = getComputedStyle(el).color;
      colors[k] = ctx.fillStyle;
    }
    el.remove();
  }
  function line(g, a, b, color = colors.dim, width = 1, dash = []) {
    g.save();
    g.beginPath();
    g.setLineDash(dash);
    g.moveTo(...a);
    g.lineTo(...b);
    g.strokeStyle = color;
    g.lineWidth = width;
    g.stroke();
    g.restore();
  }
  function polygon(P) {
    const q = new Path2D();
    P.forEach(([x, y], i) => (i ? q.lineTo(x, y) : q.moveTo(x, y)));
    q.closePath();
    return q;
  }
  function circ(g, p, r, fill, stroke, width = 1) {
    g.beginPath();
    g.arc(...p, r, 0, 2 * pi);
    if (fill) {
      g.fillStyle = fill;
      g.fill();
    }
    if (stroke) {
      g.lineWidth = width;
      g.strokeStyle = stroke;
      g.stroke();
    }
  }
  function caption(g, t, [x, y], col = colors.dim, sz = 12, align = 'center', bold = 500) {
    g.save();
    g.font = bold + ' ' + sz + 'px Inter,Arial,"Noto Sans CJK SC",sans-serif';
    g.textAlign = align;
    g.fillStyle = col;
    g.textBaseline = 'middle';
    g.fillText(t, x, y);
    g.restore();
  }
  function grad(g, x, y, u, v, stops) {
    const s = g.createLinearGradient(x, y, u, v);
    stops.forEach((col, i) => s.addColorStop(i / (stops.length - 1), col));
    return s;
  }
  function texture(g, m, scale, x, y, angle = 0) {
    const pattern = g.createPattern(textile(m), 'repeat');
    const s = clamp(scale * 0.145, 0.135, 0.42);
    pattern.setTransform(
      new DOMMatrix()
        .translate(x, y)
        .rotate(angle)
        .scale(s, s * 0.88),
    );
    return pattern;
  }
  function dim(g, a, b, t, offset, sz = 12) {
    let [x, y] = unit(b[0] - a[0], b[1] - a[1]),
      n = [-y, x],
      d = hypot(a[0] - b[0], a[1] - b[1]);
    if (!isFinite(x) || d < 42) return;
    const point = (p, v) => [p[0] + v * n[0], p[1] + v * n[1]];
    const l = point(a, offset),
      r = point(b, offset),
      col = colors.dim;
    for (const p of [a, b])
      line(g, point(p, Math.sign(offset) * 3), point(p, offset + Math.sign(offset) * 5), col, 0.8);
    line(g, l, r, col, 0.9);
    for (const [p, f] of [
      [l, 1],
      [r, -1],
    ]) {
      g.fillStyle = col;
      g.fill(
        polygon([
          p,
          ...[1, -1].map((j) => [p[0] + x * f * 7 + j * n[0] * 1.9, p[1] + y * f * 7 + j * n[1] * 1.9]),
        ]),
      );
    }
    g.save();
    g.translate((l[0] + r[0]) / 2, (l[1] + r[1]) / 2);
    g.rotate(Math.atan2(y, x) + (x < 0 ? pi : 0));
    g.font = '500 ' + sz + 'px Arial';
    let w = g.measureText(t).width + 10;
    g.fillStyle = colors.base;
    g.fillRect(-w / 2, -sz * 0.75, w, sz * 1.5);
    caption(g, t, [0, 0], colors.text, sz);
    g.restore();
  }
  function callout(g, w, h, point, label, side = 1) {
    const sx = point[0],
      sy = point[1];
    if (sx < 0 || sx > w || sy < 0 || sy > h) return;
    const right = side === 1;
    g.save();
    g.font = '600 12px Arial';
    let width = g.measureText(label).width + 18;
    let x = clamp(sx + (right ? 24 : -24 - width), 8, w - width - 8),
      y = clamp(sy - 63, 10, h - 36);
    if (sy - y < 24) y = clamp(sy + 40, 10, h - 36);
    const mid = [right ? x + 5 : x + width - 5, y + 13],
      knee = [mid[0] + (right ? -11 : 11), y + 13];
    line(g, point, knee, colors.blue, 1.35);
    line(g, knee, mid, colors.blue, 1.35);
    circ(g, point, 3, colors.blue, colors.paper, 1.1);
    g.beginPath();
    g.roundRect(x, y, width, 26, 5);
    g.fillStyle = '#1169e7';
    g.fill();
    caption(g, label, [x + width / 2, y + 13.5], '#fff', 12, 'center', 600);
    g.restore();
  }
  function axes(g, h, proj) {
    const origin = [34, h - 29],
      p = proj(0, 0);
    for (const [v, label, c] of [
      [proj(1, 0), 'X', '#e25b53'],
      [proj(0, 1), 'Y', '#0caa7f'],
      [proj(0, 0, 1), 'Z', '#2e7ce6'],
    ]) {
      const a = v[0] - p[0],
        b = v[1] - p[1];
      if (hypot(a, b) < 0.01) continue;
      const [x, y] = unit(a, b);
      line(g, origin, [origin[0] + 17 * x, origin[1] + 17 * y], c, 1.8);
      caption(g, label, [origin[0] + 25 * x, origin[1] + 25 * y], c, 11, 'center', 600);
    }
    circ(g, origin, 2.5, colors.dim);
  }
  function grid(g, w, h, P, s) {
    if (!styles.grid) return;
    const step = s > 1.4 ? 10 : s > 0.8 ? 20 : 50;
    g.save();
    g.globalAlpha = 0.88;
    const count = Math.min(100, Math.ceil(((w + h) / (step * s)) * 1.6));
    for (let i = -count; i <= count; i++) {
      const v = i * step,
        j = count * step,
        t = i % 5 === 0;
      const c = t ? colors.inputline : colors.grid;
      line(g, P(-j, v), P(j, v), c, t ? 0.85 : 0.65);
      line(g, P(v, -j), P(v, j), c, t ? 0.85 : 0.65);
    }
    g.restore();
  }
  function ortho(cx, cy, s, a, k) {
    const c = Math.cos(a * rad),
      b = Math.sin(a * rad),
      u = Math.sqrt(1 - k * k);
    const P = (x, y, z = 0) => [cx + s * (x * c + y * b), cy + s * ((x * b - y * c) * k - z * u)];
    P.inv = ([x, y]) => [
      ((x - cx) * c) / s + ((y - cy) * b) / (s * k),
      ((x - cx) * b) / s - ((y - cy) * c) / (s * k),
    ];
    return P;
  }
  function drawPlate(g, p, P, s, z, mark, small = false) {
    const cc = cuts(p),
      edge = profile(p),
      pts = (arr) => arr.map(([x, y]) => P(x, y, z)),
      outside = polygon(pts(edge)),
      face = new Path2D(outside),
      [cx, cy] = P(0, 0, z);
    const paths = cc.map((c) => polygon(pts(c.pts)));
    paths.forEach((q) => face.addPath(q));
    const dep = P(0, 0, z - p.t)[1] - cy,
      delta = dep * (small ? 1.7 : 1);
    const light = p.mat === 1;
    g.save();
    if (delta > 0.02) {
      g.save();
      g.translate(0, delta);
      g.shadowColor = 'rgba(22,41,65,.33)';
      g.shadowBlur = small ? 5 : 24;
      g.shadowOffsetY = small ? 3 : 14;
      g.fillStyle = '#152136';
      g.fill(face, 'evenodd');
      g.restore();
      g.save();
      const steps = Math.max(3, Math.ceil(delta * 2));
      for (let i = steps; i > 0; i--) {
        g.save();
        g.translate(0, (i * delta) / steps);
        const col = light
          ? ['#827645', '#af9b65', '#655329', '#b2a06e', '#706334']
          : ['#0c111b', '#364252', '#141921', '#495465', '#10141e'];
        g.fillStyle = grad(g, cx - s * p.w * 0.56, 0, cx + s * p.w * 0.58, 0, col);
        g.fill(face, 'evenodd');
        if (i === steps) {
          g.lineWidth = 0.65;
          g.strokeStyle = light ? '#82733e' : '#0b1526';
          g.stroke(face);
        }
        if (!small && Math.abs(i % 4) === 0) {
          g.lineWidth = 0.5;
          g.strokeStyle = light ? '#ebd59a60' : '#8c98a74d';
          g.stroke(face);
        }
        g.restore();
      }
      g.restore();
    }
    g.fillStyle = styles.weave
      ? texture(g, p.mat, s, cx, cy, Math.atan2(P(1, 0)[1] - P(0, 0)[1], P(1, 0)[0] - P(0, 0)[0]) / rad)
      : light
        ? '#c2b979'
        : '#303a49';
    g.fill(face, 'evenodd');
    g.fillStyle = grad(
      g,
      cx - s * p.w * 0.32,
      cy - s * p.h * 0.56,
      cx + s * p.w * 0.32,
      cy + s * p.h * 0.52,
      light
        ? ['#fcfbbc30', '#f3e7a145', '#cdda9f52', '#a2924125', '#fde7a944']
        : ['#e2efff22', '#8098ad18', '#0b17253a', '#03071138', '#7292ae1c', '#12151e18'],
    );
    g.fill(face, 'evenodd');
    g.lineWidth = small ? 0.55 : 1;
    g.strokeStyle = light ? '#786f36' : '#101d2c';
    g.stroke(face);
    g.save();
    g.clip(face, 'evenodd');
    g.translate(0, 0.8);
    g.strokeStyle = light ? '#fff7cce8' : '#bcd0e797';
    g.lineWidth = small ? 0.45 : 1.25;
    g.stroke(face);
    g.restore();
    if (mark) {
      if (sel === -1 && tool === 'pick') {
        g.lineWidth = 1.7;
        g.strokeStyle = colors.blue;
        g.stroke(outside);
      }
      cc.forEach((c, j) => {
        if (c.i !== sel || tool !== 'pick') return;
        g.lineWidth = 4;
        g.strokeStyle = '#1a88ff70';
        g.stroke(paths[j]);
        g.strokeStyle = '#77cdff';
        g.lineWidth = 1.6;
        g.stroke(paths[j]);
        if (!c.f.l) {
          const pos = P(c.x, c.y, z),
            r = Math.max(7, (c.f.d * s) / 2 + 4);
          circ(g, pos, r, '#258dff1f', '#2993ff', 1.4);
          line(g, [pos[0] - r - 2, pos[1]], [pos[0] + r + 2, pos[1]], '#69bdff', 0.85);
          line(g, [pos[0], pos[1] - r - 2], [pos[0], pos[1] + r + 2], '#69bdff', 0.85);
        }
      });
    }
    g.restore();
    return cc;
  }
  function stand(g, P, x, y, base, top, s) {
    const a = P(x, y, base),
      b = P(x, y, top),
      r = s * 3.7;
    const [cx, cy] = a;
    g.save();
    g.fillStyle = grad(g, cx - r, 0, cx + r, 0, [
      '#435165',
      '#8d9baa',
      '#e2ecf6',
      '#b4c0cc',
      '#617183',
      '#35455a',
    ]);
    g.fillRect(cx - r, b[1], 2 * r, cy - b[1]);
    for (const point of [a, b]) {
      g.beginPath();
      g.ellipse(...point, r, r * 0.58, 0, 0, 2 * pi);
      g.fill();
    }
    g.restore();
  }
  let hit = null;
  function drawBoard(g, w, h, p) {
    const flat = view === 1,
      stack = view === 2 && plate(),
      compare = view === 2 && !plate(),
      a = flat ? 0 : yaw,
      k = flat ? 1 : stack ? 0.52 : pitch;
    const dw = p.w,
      dh = p.h,
      ex = stack ? Math.max(dw, data.parts[1 - which].w) : dw,
      ey = stack ? Math.max(dh, data.parts[1 - which].h) : dh;
    const u = Math.abs(Math.cos(a * rad)),
      v = Math.abs(Math.sin(a * rad));
    const spanX = ex * u + ey * v,
      spanY = (ex * v + ey * u) * k + (stack ? 84 : 0);
    const pad = styles.showDim && !stack ? 46 : 22;
    const s = Math.min((w - pad * 2) / spanX, (h - pad * 1.74) / spanY) * zoom;
    const P = ortho(w / 2, h / 2 - (flat ? 6 : 1), s, a, k);
    grid(g, w, h, P, s);
    if (stack) {
      const z = 42;
      drawPlate(g, data.parts[1], P, s, -z, false);
      const mount = data.parts[1].features.find((f) => f.kind === 'mount');
      if (mount)
        for (const j of [1, -1])
          for (const i of [1, -1]) stand(g, P, mount.x * i, mount.y * j, -z, z - data.parts[0].t, s);
      drawPlate(g, data.parts[0], P, s, z, false);
      for (const [idx, level] of [
        [0, z],
        [1, -z],
      ]) {
        const d = data.parts[idx],
          corner = P(d.w * 0.43, d.h * 0.38, level);
        callout(g, w, h, corner, names[idx], 1);
      }
      axes(g, h, P);
      hit = null;
      return;
    }
    if (compare || tool === 'draw') {
      g.save();
      const frame = polygon([P(-dw / 2, dh / 2), P(dw / 2, dh / 2), P(dw / 2, -dh / 2), P(-dw / 2, -dh / 2)]);
      g.fillStyle = '#247ef31c';
      g.fill(frame);
      g.lineWidth = 1.5;
      g.strokeStyle = colors.blue;
      g.setLineDash([6, 5]);
      g.stroke(frame);
      g.restore();
    }
    if (tool === 'draw') g.globalAlpha = 0.28;
    const cc = drawPlate(g, p, P, s, 0, !compare);
    g.globalAlpha = 1;
    if (styles.showDim && zoom < 1.36 && tool !== 'draw') {
      let x1 = -dw / 2,
        x2 = dw / 2,
        y1 = -dh / 2,
        y2 = dh / 2;
      if (p.outline === 2 && !compare && p.poly.length) {
        const xx = p.poly.map((v) => v[0]),
          yy = p.poly.map((v) => v[1]);
        x1 = Math.min(...xx);
        x2 = Math.max(...xx);
        y1 = Math.min(...yy);
        y2 = Math.max(...yy);
      }
      const side = flat ? 1 : Math.cos(rad * a) >= 0 ? 1 : -1;
      dim(g, P(x1, side === 1 ? y1 : y2), P(x2, side === 1 ? y1 : y2), '' + rnd(x2 - x1, 2), 24 * side);
      dim(g, P(side === 1 ? x1 : x2, y1), P(side === 1 ? x1 : x2, y2), '' + rnd(y2 - y1, 2), -24 * side);
    }
    if (tool !== 'pick') {
      line(g, P(-dw / 2, 0), P(dw / 2, 0), '#5fa4edbf', 0.9, [5, 4]);
      line(g, P(0, -dh / 2), P(0, dh / 2), '#5fa4edbf', 0.9, [5, 4]);
      circ(g, P(0, 0), 2, colors.blue, colors.paper);
    }
    if (tool === 'draw') {
      const pts = sketch.map((v) => P(...v));
      if (hover) pts.push(P(...hover));
      if (pts.length > 1) {
        const path = polygon(pts);
        g.strokeStyle = colors.blue;
        g.fillStyle = '#2880fb45';
        g.fill(path);
        pts.slice(1).forEach((v, i) => line(g, pts[i], v, colors.blue, 2));
        line(g, pts.at(-1), pts[0], colors.blue, 1, [4, 4]);
      }
      sketch.forEach((v, i) => circ(g, P(...v), i === 0 ? 5 : 3.5, colors.blue, colors.paper, 1));
      if (hover) callout(g, w, h, P(...hover), hover.join(', '));
    } else if (draft) {
      const pos = hover || [draft.x, draft.y];
      const f = capsule(...pos, draft.d, draft.l, draft.vert);
      g.strokeStyle = colors.blue;
      g.fillStyle = '#438eff92';
      g.lineWidth = 1.5;
      const path = polygon(f.map((v) => P(...v)));
      g.fill(path);
      g.stroke(path);
      callout(g, w, h, P(...pos), pos.join(', '));
    } else if (!compare && tool === 'pick' && sel !== -1 && styles.showDim) {
      const choices = cc.filter((c) => c.i === sel).sort((a, b) => P(b.x, b.y)[0] - P(a.x, a.y)[0]),
        c = choices[0];
      if (c) {
        const f = c.f;
        let point = P(c.x, c.y);
        callout(
          g,
          w,
          h,
          point,
          (choices.length > 1 ? choices.length + ' × ' : '') + (f.l ? f.l + ' × ' + f.d : 'Ø' + f.d),
          point[0] < w * 0.38 ? -1 : 1,
        );
      }
    }
    if (!flat || w > 470 || p.w < p.h) axes(g, h, P);
    hit = {
      at: (pt) => P.inv(pt),
      pick: (pt) => {
        const xy = P.inv(pt);
        const f = cc.find((c) => inside(c.pts, xy) || hypot(c.x - xy[0], c.y - xy[1]) * s < 10);
        return f ? f.i : inside(profile(p), xy) ? -1 : null;
      },
    };
  }
  function previewGrid(g, w, h) {
    if (!styles.grid) return;
    for (let i = -30; i <= 30; i++) {
      const k = i % 5 === 0 ? colors.inputline : colors.grid;
      line(g, [0, h / 2 + i * 20], [w, h / 2 + i * 20], k, 0.7);
      line(g, [w / 2 + i * 20, 0], [w / 2 + i * 20, h], k, 0.7);
    }
  }
  function drawTube(g, p, w, h, small = false, stockView = false) {
    const flat = !stockView && !small && view === 1,
      d = p.dia,
      r = d / 2,
      cmp = !stockView && !small && view === 2;
    const L = cmp ? p.stock : p.l,
      u = small ? 0.38 : flat ? 0 : stockView ? 0.37 : 0.53,
      k = small ? 0.46 : flat ? 0 : 0.36;
    const stretch = Math.sqrt(1 - k * k);
    const c = Math.cos(u),
      b = Math.sin(u),
      size = small ? Math.min(p.l, 3.8 * d) : L;
    const span = flat ? pi * d : d,
      om = small ? 5 : 70;
    const s =
      Math.min(
        (w - om) / (c * stretch * size + span * b + d * k),
        (h - (small ? 3 : stockView ? 84 : 110)) / (b * stretch * size + span * c + d * k),
      ) * (small || stockView ? 1 : zoom);
    const x0 = w / 2 - (size * stretch * s * c) / 2,
      y0 = h / 2 + (size * stretch * s * b) / 2 - (flat ? 12 : 0);
    const T = (x, y) => [x0 + s * (x * stretch * c + y * b), y0 + s * (-x * stretch * b + y * c)];
    const V = (x, t, rr = r) =>
      T(x - (rr * k * Math.cos((t - roll) * rad)) / stretch, -rr * Math.sin((t - roll) * rad));
    const local = ([x, y]) => [
      ((x - x0) * c - (y - y0) * b) / (s * stretch),
      ((x - x0) * b + (y - y0) * c) / s,
    ];
    const end = (x, rr) => polygon(Array.from({ length: 80 }, (_, i) => V(x, i * 4.5, rr)));
    const chosen = [],
      paths = [];
    const al = p.mat === 3;
    if (!small) previewGrid(g, w, h);
    if (cmp) {
      const ghost = polygon([T(0, -r), T(L, -r), T(L, r), T(0, r)]);
      g.save();
      g.fillStyle = '#2e86f72b';
      g.fill(ghost);
      g.strokeStyle = colors.blue;
      g.setLineDash([5, 4]);
      g.lineWidth = 1.2;
      g.stroke(ghost);
      g.stroke(end(L, r));
      g.restore();
    }
    if (!flat) {
      const l = small ? size : p.l;
      const shell = polygon([
        T(0, -r),
        T(l, -r),
        ...Array.from({ length: 41 }, (_, i) => V(l, roll + 90 + i * 4.5)),
        T(0, r),
        ...Array.from({ length: 41 }, (_, i) => V(0, roll - 90 + i * 4.5)),
      ]);
      g.save();
      g.shadowBlur = small ? 5 : 24;
      g.shadowColor = '#16284456';
      g.shadowOffsetY = small ? 3 : 12;
      g.fillStyle = al ? '#bac3cc' : '#172331';
      g.fill(shell);
      g.restore();
      g.fillStyle =
        al || !styles.weave ? (al ? '#d4e0e9' : '#354252') : texture(g, p.mat, s * 1.1, x0, y0, -u / rad);
      g.fill(shell);
      g.fillStyle = grad(
        g,
        ...T(0, -r),
        ...T(0, r),
        al
          ? ['#607080', '#afbfcd', '#f9fcff', '#d6e0ea', '#a2b0ba', '#657787', '#3f4a58', '#8e9eab']
          : [
              '#0e151ee8',
              '#8ca8bd33',
              '#c1cedc60',
              '#6a809928',
              '#12233427',
              '#09121ab0',
              '#060b14d9',
              '#56708566',
            ],
      );
      g.fill(shell);
      g.lineWidth = 0.75;
      g.strokeStyle = al ? '#677483' : '#192736';
      g.stroke(shell);
      const opening = end(0, r);
      g.fillStyle = grad(
        g,
        ...T(0, -r),
        ...T(0, r),
        al ? ['#dbe5ef', '#fcfdff', '#a8b3bd'] : ['#8597ab', '#364254', '#5d7185'],
      );
      g.fill(opening);
      g.stroke(opening);
      const inner = end(0, Math.max(0.05, r - Math.max(p.t, small ? r * 0.16 : 0)));
      g.fillStyle = grad(
        g,
        ...T(0, -r),
        ...T(0, r),
        al ? ['#1b2733', '#435666', '#8392a0'] : ['#030711', '#0b131f', '#283240'],
      );
      g.fill(inner);
      if (small) return;
    } else {
      const body = polygon([T(0, -span / 2), T(p.l, -span / 2), T(p.l, span / 2), T(0, span / 2)]);
      g.fillStyle = al ? '#abbac7' : texture(g, 2, s, x0, y0);
      g.fill(body);
      g.strokeStyle = colors.dim;
      g.lineWidth = 0.9;
      g.stroke(body);
      for (const i of [-90, 0, 90]) {
        const y = -i * rad * r;
        line(g, T(0, y), T(p.l, y), '#e2ebf793', 0.8, [4, 4]);
        caption(g, i + '°', T(-6 / s, y), colors.dim, 11, 'right');
      }
      caption(g, '±180°', [x0, y0 - (span * s) / 2 - 12], colors.dim, 11, 'left');
      if (styles.showDim && zoom < 1.3)
        caption(g, '展开周长  ' + rnd(span) + ' mm', [w / 2, y0 + (span * s) / 2 + 51], colors.dim, 12);
      g.save();
      g.clip(body);
    }
    p.features.forEach((f, i) => {
      for (const theta of f.both ? [f.y, f.y + 180] : [f.y]) {
        const angle = wrap(theta);
        if (!flat && Math.cos((angle - roll) * rad) < 0.03) continue;
        const phi = flat ? [angle, angle + 360, angle - 360] : [angle];
        for (const a of phi) {
          const center = flat ? T(f.x, -a * rad * r) : V(f.x, a);
          const pts = capsule(f.x, 0, Math.min(f.d, d * 0.96), f.l).map(([x, y]) =>
            flat
              ? T(x, r * (Math.asin(clamp(y / r, -1, 1)) - a * rad))
              : V(x, a + Math.asin(clamp(y / r, -1, 1)) / rad),
          );
          const hole = polygon(pts);
          g.fillStyle = flat ? colors.paper : '#060b13';
          g.fill(hole);
          if (!flat) {
            g.save();
            g.clip(hole);
            g.translate(1, 1.6);
            g.strokeStyle = '#728294';
            g.lineWidth = 2.6;
            g.stroke(hole);
            g.restore();
          }
          g.lineWidth = i === sel && !cmp && !draft && !stockView ? 2 : 1;
          g.strokeStyle = i === sel && !cmp && !draft && !stockView ? '#5ebaff' : '#9baebb';
          g.stroke(hole);
          if (!flat || Math.abs(a) <= 180) {
            paths.push({ i, pts, center });
            if (i === sel) chosen.push(center);
          }
        }
      }
    });
    if (flat) g.restore();
    if (stockView) {
      if (styles.showDim) {
        dim(g, T(0, r), T(L, r), String(L), 27);
        caption(g, 'Ø' + d + ' × ' + p.t, [15, 20], colors.text, 12, 'left', 600);
      }
      return;
    }
    if (!small && styles.showDim && zoom < 1.4) {
      dim(g, T(0, span / 2), T(L, span / 2), String(L), flat ? 26 : 36);
      if (!flat)
        caption(
          g,
          'Ø' + p.dia + ' × ' + p.t,
          [20 + Math.min(34, w * 0.068), Math.min(34, w * 0.068) * 2 + 58],
          colors.text,
        );
      if (!cmp && !draft && feat() && chosen.length) {
        const f = feat(),
          pt = chosen.sort((a, b) => a[1] - b[1])[0];
        callout(
          g,
          w,
          h,
          pt,
          f.l ? f.l + ' × ' + f.d : 'Ø' + f.d + '  ·  ' + f.y + '°',
          pt[0] > w * 0.76 ? -1 : 1,
        );
        if (f.x * s > 56) dim(g, T(0, -span / 2), T(f.x, -span / 2), '' + f.x, -32);
      }
      if (cmp && p.stock > p.l)
        callout(g, w, h, T((p.stock + p.l) / 2, 0), '−' + (p.stock - p.l) + ' mm', -1);
    }
    if (flat && draft) {
      const [x, theta] = hover || [draft.x, draft.y];
      if (Math.abs(theta) <= 180 && x <= p.l && x >= 0) {
        for (const phi of draft.both ? [theta, wrap(theta + 180)] : [theta]) {
          const outline = polygon(capsule(x, -phi * rad * r, draft.d, draft.l).map((v) => T(...v)));
          g.strokeStyle = colors.blue;
          g.fillStyle = '#66b6ffb5';
          g.lineWidth = 2;
          g.fill(outline);
          g.stroke(outline);
        }
        callout(g, w, h, T(x, -theta * rad * r), x + ' · ' + theta + '°');
      }
    }
    if (!flat && !cmp && feat() && !chosen.length)
      caption(g, '所选特征在背面 · 拖动旋转或切换展开图', [w / 2, h - 23], colors.dim, 12);
    if (!flat && !small) {
      const rr = Math.min(34, w * 0.068),
        o = [rr + 20, rr + 24];
      circ(g, o, rr, colors.paper, colors.dim, 1.2);
      circ(g, o, rr * Math.max(0.05, 1 - p.t / r), colors.base, colors.inputline, 1);
      line(g, [o[0], o[1] - rr - 6], [o[0], o[1] + rr + 5], colors.dim, 0.7, [3, 4]);
      line(g, [o[0] - rr - 6, o[1]], [o[0] + rr + 6, o[1]], colors.dim, 0.7, [3, 4]);
      if (feat()) {
        let a = feat().y * rad;
        const v = (j) => [o[0] + j * Math.sin(a) * rr, o[1] - j * Math.cos(a) * rr];
        line(g, v(feat().both ? -1 : 0), v(1), colors.blue, 1.6);
        circ(g, v(1), 3, colors.blue);
      }
      caption(g, 'A 端', [o[0], o[1] + rr + 16], colors.dim, 11);
    }
    hit = {
      at: (pt) => {
        const [x, y] = local(pt);
        return [x, -y / r / rad];
      },
      pick: (pt) =>
        paths.find((c) => inside(c.pts, pt) || hypot(c.center[0] - pt[0], c.center[1] - pt[1]) < 9)?.i ??
        null,
    };
  }
  function thumb(c, n) {
    const context = makeCanvas(c);
    if (!context) return;
    const { g, w, h } = context,
      p = data.parts[n];
    if (n >= 3) drawTube(g, p, w, h, true);
    else {
      const s = Math.min((w - 5) / (0.87 * p.w + 0.5 * p.h), (h - 4) / (0.55 * (0.87 * p.h + 0.5 * p.w)));
      drawPlate(g, p, ortho(w / 2, h / 2 - 1, s, -28, 0.55), s, 0, false, true);
    }
  }
  function draw() {
    const canvas = $('#wm-model'),
      ctx = makeCanvas(canvas);
    if (!ctx) return;
    const { g, w, h } = ctx;
    hit = null;
    if (tube()) drawTube(g, part(), w, h);
    else drawBoard(g, w, h, part());
    const fade = grad(g, 0, 0, 0, 18, ['#0000', '#000']);
    g.save();
    g.globalCompositeOperation = 'destination-in';
    g.fillStyle = fade;
    g.fillRect(0, 0, w, h);
    g.restore();
    canvas.classList.toggle('wm-place', tool !== 'pick');
  }
  function redraw() {
    if (shelf.open) {
      palette();
      paintStock();
      return;
    }
    palette();
    draw();
    $$('#wm-stock .wm-stockbtn canvas').forEach(c => thumb(c, +c.parentElement.dataset.go.slice(5)));
    $$('.wm-swatch').forEach((c) => {
      const ctx = makeCanvas(c);
      if (!ctx) return;
      let { g, w, h } = ctx,
        m = +c.dataset.mat;
      g.fillStyle =
        m === 3 ? grad(g, 0, 0, w, h, ['#566676', '#f3f7fc', '#7f8d99']) : texture(g, m, 1.25, 0, 0);
      g.fillRect(0, 0, w, h);
    });
  }
  const pressed = (b) => 'aria-pressed="' + !!b + '"';
  const btn = (go, label, icon, active, cls = '') =>
    `<button data-go="${go}" class="${cls}" ${active === null ? '' : pressed(active)}>${icon ? ico(icon) : ''}${label}</button>`;
  const typeIcon = (f) =>
    ({
      mount: 'grid',
      array: 'grid',
      hole: 'hole',
      radial: 'hole',
      long: 'slot',
      slot: 'slot',
      belt: 'slot',
    })[f.kind];
  const nCuts = (f) => (['mount', 'array', 'belt'].includes(f.kind) ? 4 : 1);
  function stockUI() {
    const entry = (i) => {
      if (!allowed(i)) return "";
      const p = data.parts[i];
      return `<button class="wm-stockbtn" data-go="stock${i}" ${pressed(which === i)}><canvas aria-hidden="true"></canvas><span>${names[i]}<small>${i >= 3 ? 'Ø' + p.dia + ' × ' + p.t + ' × ' + p.l : p.w + ' × ' + p.h + ' × ' + p.t}</small></span></button>`;
    };
    $('#wm-stock').innerHTML =
      '<div class="wm-cat">' +
      ico('down', 13) +
      '板材</div>' +
      entry(0) +
      entry(1) +
      entry(2) +
      '<div class="wm-cat">' +
      ico('down', 13) +
      '管材</div>' +
      entry(3) +
      entry(4);
    $('#wm-ops').innerHTML =
      btn(
        'feature-1',
        tube() ? '定长截切' : '外形雕刻',
        tube() ? 'cut' : 'shape',
        !draft && sel === -1,
        'wm-op',
      ) +
      part()
        .features.map((f, i) =>
          btn(
            'feature' + i,
            f.name +
              '<span class="wm-sp"></span><small>' +
              (nCuts(f) > 1 ? '× 4' : f.l ? f.l + ' × ' + f.d : 'Ø' + f.d) +
              '</small>',
            typeIcon(f),
            !draft && i === sel,
            'wm-op',
          ),
        )
        .join('');
  }
  function barUI() {
    const isTube = tube();
    const assem = $('[data-go=assembly]');
    assem.innerHTML =
      ico(view === 2 ? 'pencil' : 'layers', 17) +
      (view === 2 ? '返回加工' : plate() ? '装配预览' : '毛坯对比');
    $('[data-go=undo]').disabled = !before.length;
    $('[data-go=redo]').disabled = !after.length;
    $('#wm-tools').innerHTML =
      btn('pick', '选择', 'pointer', tool === 'pick' && sel >= 0) +
      '<span class="wm-sep"></span>' +
      btn(
        'feature-1',
        isTube ? '截切' : '外形雕刻',
        isTube ? 'cut' : 'shape',
        tool === 'draw' || (sel === -1 && tool === 'pick'),
      ) +
      btn('hole', isTube ? '径向孔' : '打孔', 'hole', tool === 'hole') +
      btn('slot', '开槽', 'slot', tool === 'slot');
    $('#wm-views').innerHTML =
      btn('iso', '轴测', 'box', view === 0) + btn('top', isTube ? '展开' : '俯视', 'flat', view === 1);
    promptUI();
  }
  function promptUI() {
    let s = '';
    if (tool === 'draw')
      s =
        '沿外形点选顶点 · ' +
        sketch.length +
        ' 点' +
        (sketch.length ? btn('pop', '退一点', 'undo', null) : '') +
        (sketch.length >= 3 ? btn('finish', '闭合轮廓', 'check', null) : '') +
        btn('cancel', '取消', '', null);
    else if (tool !== 'pick')
      s =
        '点击' +
        (tube() ? '展开图' : '板面') +
        '放置' +
        (tool === 'hole' ? '孔' : '长槽') +
        '，或输入坐标' +
        btn('cancel', '取消', '', null);
    else if (view === 2) s = plate() ? '上下板分解示意 · 仅预览' : '虚线表示毛坯轮廓';
    else if (view === 0)
      s = ico('pointer', 14) + (tube() ? '拖动滚转 · 点选孔槽' : '拖动旋转 · 点选加工特征');
    $('#wm-prompt').innerHTML = err ? '<span role="alert" class="wm-error">' + err + '</span>' + s : s;
  }
  function number(key, label, val, min, max, step = 0.1) {
    return `<label>${label}<input type="number" data-key="${key}" value="${val}" min="${min}" max="${max}" step="${step}" inputmode="decimal"></label>`;
  }
  function yesno(key, label, value) {
    return `<label class="wm-choice"><input data-key="${key}" type="checkbox" ${value ? 'checked' : ''}>${label}</label>`;
  }
  const fields = (items, n = 2) => `<div class="wm-fields" style="--n:${n}">${items.join('')}</div>`;
  const head = (text, other = '') => `<h4>${text}<span class="wm-sp"></span>${other}</h4>`;
  const opts = (items, go, active) =>
    '<div class="wm-segments">' + items.map((t, i) => btn(go + i, t, '', i === active)).join('') + '</div>';
  function rightUI(keep = false) {
    const p = part(),
      f = draft || feat(),
      isTube = tube(),
      limit = check();
    const mat =
      '<div class="wm-swatches">' +
      (isTube ? [2, 3] : [0, 1])
        .map((m) =>
          btn(
            'mat' + m,
            `<canvas data-mat="${m}" class="wm-swatch" aria-hidden="true"></canvas>${matNames[m]}`,
            '',
            m === p.mat,
          ),
        )
        .join('') +
      '</div>';
    const size = isTube
      ? fields(
          [
            number('dia', '外径 D', p.dia, 6, 100, 0.5),
            number('t', '壁厚 t', p.t, 0.1, 5),
            number('l', '管长 L', p.l, 25, 3000, 1),
          ],
          3,
        )
      : fields(
          [
            number('w', '宽度 X', p.w, 40, 600),
            number('h', '长度 Y', p.h, 40, 600),
            number('t', '厚度 t', p.t, 0.5, 12),
          ],
          3,
        );
    let detail = '';
    if (!f) {
      if (isTube)
        detail =
          head('定长截切', '<small>A 端为基准</small>') +
          fields([number('stock', '原管长', p.stock, 25, 3000, 1), number('l', '成品长', p.l, 25, 3000, 1)]) +
          '<div class="wm-sub">从 B 端截去 ' +
          Math.max(0, p.stock - p.l) +
          ' mm，保留 A 端孔位基准。</div>' +
          btn('assembly', view === 2 ? '返回加工' : '查看截切余量', 'cut', null, 'wm-action');
      else
        detail =
          head('外形雕刻') +
          opts(['收腰', '圆角矩形', '自绘'], 'outline', tool === 'draw' ? 2 : p.outline) +
          (tool === 'draw'
            ? '<div class="wm-sub">顶点吸附到 2 mm 网格，点击首点闭合。</div>'
            : p.outline === 2
              ? '<div class="wm-sub">' + p.poly.length + ' 个轮廓顶点</div>'
              : fields(
                  [
                    ...(p.outline === 0
                      ? [number('inset', '收腰深度', p.inset, 0, Math.floor(Math.min(p.w, p.h) * 0.325))]
                      : []),
                    number('r', '圆角大小', p.r, 0, Math.floor(Math.min(p.w, p.h) * 0.4)),
                  ],
                  p.outline === 0 ? 2 : 1,
                )) +
          btn(
            tool === 'draw' ? 'cancel' : 'draw',
            tool === 'draw' ? '取消绘制' : p.outline === 2 ? '重新绘制' : '绘制自定义轮廓',
            'pencil',
            null,
            'wm-action',
          );
    } else {
      const group = ['mount', 'array'].includes(f.kind),
        slot = !!f.l,
        belt = f.kind === 'belt',
        mount = f.kind === 'mount';
      const erase =
        '<button class="wm-del" data-go="delete" aria-label="删除当前特征">' + ico('trash', 16) + '</button>';
      detail = draft
        ? head('新增' + (slot ? '长槽' : isTube ? '径向孔' : '通孔'), '<small>待放置</small>')
        : head(f.name + (group ? '阵列' : ''), mount ? '<small>4 个通孔</small>' : erase);
      const nums = [];
      if (isTube) {
        nums.push(number('fx', '距 A 端', f.x, 0, p.l), number('fy', '周向角 θ (°)', f.y, -180, 180, 1));
        if (slot) nums.push(number('fl', '槽长', f.l, 0.5, 1000));
        nums.push(number('fd', slot ? '槽宽' : '孔径 Ø', f.d, 0.5, 100));
        detail +=
          fields(nums) +
          (slot ? '<div class="wm-sub">沿轴向开槽 · 单侧管壁</div>' : yesno('both', '贯穿两侧管壁', f.both));
      } else {
        if (group) {
          detail +=
            fields([number('fd', '孔径 Ø', f.d, 0.5, 80)], 1) +
            '<div style="height:10px"></div>' +
            fields([
              number('px', '横向孔距 X', rnd(f.x * 2, 2), 1, 600),
              number('py', '纵向孔距 Y', rnd(f.y * 2, 2), 1, 600),
            ]);
          if (mount) detail += yesno('link', '上下板共用安装孔', data.link);
          else detail += '<div class="wm-sub">孔阵列以板中心为对称原点。</div>';
        } else {
          nums.push(
            number('fx', belt ? '侧槽偏距 X' : '中心 X', f.x, belt ? 0 : -300, 300),
            number('fy', belt ? '端槽偏距 Y' : '中心 Y', f.y, belt ? 0 : -300, 300),
          );
          if (slot) nums.push(number('fl', '槽长', f.l, 0.5, 600));
          nums.push(number('fd', slot ? '槽宽' : '孔径 Ø', f.d, 0.5, 150));
          detail += fields(nums);
          if (slot && !belt) detail += yesno('vert', '沿 Y 方向开槽', f.vert);
          if (!slot && plate() && !draft)
            detail += btn('copyhole', '复制孔到' + names[1 - which], 'link', null, 'wm-action');
        }
      }
    }
    if (draft) detail += btn('place', '按坐标添加', 'plus', null, 'wm-action wm-commit');
    const [raw, m] = weight(p);
    let results = `<div class="wm-line">毛坯质量<b>${raw.toFixed(1)} g</b></div><div class="wm-line">预计减重<b>${limit ? '—' : (raw - m).toFixed(1) + ' g'}</b></div><div class="wm-line">成品估重<b class="wm-strong">${limit ? '—' : m.toFixed(1) + ' g'}</b></div>`;
    const content = `<h3>${ico('spec', 17)}零件属性<span class="wm-sp"></span><small>${names[which]}</small></h3>
  <div class="wm-section">${head('材料与尺寸', '<small>mm</small>')}${mat}${size}</div>
  <div class="wm-section">${detail}${limit ? '<div class="wm-error wm-sub" role="alert">' + limit + '</div>' : ''}</div>
  <div class="wm-section">${head('质量估算', '<small>ρ ' + rhoOf(p).toFixed(2) + ' g/cm³</small>')}${results}</div>`;
    const panel = $('#wm-right');
    if (!keep) panel.innerHTML = content;
    else {
      const tmp = document.createElement('div');
      tmp.innerHTML = content;
      const next = tmp.querySelectorAll('input');
      panel.querySelectorAll('input').forEach((el, i) => {
        if (!next[i]) return;
        if (el.type === 'number' && el.valueAsNumber !== next[i].valueAsNumber) el.value = next[i].value;
        for (const prop of ['min', 'max', 'step']) if (el[prop] !== next[i][prop]) el[prop] = next[i][prop];
      });
      panel.querySelectorAll('.wm-sub').forEach((a, i) => {
        const b = tmp.querySelectorAll('.wm-sub')[i];
        if (b) a.innerHTML = b.innerHTML;
        else a.remove();
      });
      const issue = tmp.querySelector('[role=alert]');
      if (issue && !panel.querySelector('[role=alert]')) panel.children[2].append(issue);
      panel.lastElementChild.innerHTML = tmp.lastElementChild.innerHTML;
    }
    const counts = isTube ? p.features : cuts(p).map((c) => c.f),
      nh = counts.filter((f) => !f.l).length;
    $('#wm-status').innerHTML =
      `<span class="${limit ? 'wm-error' : 'wm-ok'}">${ico(limit ? 'warn' : 'check', 15)}${limit ? '请检查几何尺寸' : '几何初检通过'}</span><span>${isTube ? '径向孔' : '通孔'}<b>${nh}</b></span><span>长槽<b>${counts.length - nh}</b></span><span class="wm-sp"></span><span class="wm-extra">${isTube ? 'A 端基准' : '板中心原点'}</span><span>单位<b>mm</b></span>`;
  }
  let lastOpen;
  function render(keep = false) {
    if (app.classList.toggle('sl-open', shelf.open) !== lastOpen) {
      dialog.scrollTop = 0;
      lastOpen = shelf.open;
    }
    $('#sl-title').textContent = shelf.open ? '材料规格库' : '零件加工';
    summary();
    if (shelf.open) {
      renderShelf();
      return;
    }
    stockUI();
    barUI();
    rightUI(keep);
    redraw();
    $$('button').forEach((b) => {
      b.type = 'button';
      b.classList.add('cursor-interaction');
    });
  }
  function fieldEdit(e) {
    const el = e.target,
      key = el.dataset.key;
    if (!key) return;
    const p = part(),
      f = draft || feat(),
      v = el.type === 'checkbox' ? el.checked : el.valueAsNumber;
    if (!el.validity.valid || (typeof v === 'number' && !isFinite(v))) {
      const min = el.min,
        max = el.max,
        step = el.step;
      err = '数值未采用。范围 ' + min + ' 至 ' + max + '，步长 ' + step + '。';
      render();
      return;
    }
    const prev = snap();
    if (key === 'link') {
      data.link = v;
      linkMount();
    } else if (key === 'vert' || key === 'both') f[key] = v;
    else if (key[0] === 'f' || key[0] === 'p') {
      f[key.slice(1)] = key[0] === 'p' ? v / 2 : v;
      if (f.kind === 'mount') linkMount();
    } else p[key] = v;
    if (JSON.stringify(prev.data) !== JSON.stringify(data)) {
      before.push(prev);
      if (before.length > 42) before.shift();
      after = [];
    }
    err = '';
    hover = null;
    render(true);
  }
  app.addEventListener('change', fieldEdit);
  app.addEventListener('keydown', (e) => {
    if (shelf.open) {
      if (e.key === 'Escape') {
        e.preventDefault();
        libraryAction('leave');
      }
      return;
    }
    if (e.key === 'Escape' && tool !== 'pick') {
      e.preventDefault();
      cancel();
      render();
    }
    if (e.target.type === 'number' && e.key === 'Enter') {
      e.preventDefault();
      e.target.blur();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.matches('input')) {
      e.preventDefault();
      undo(!e.shiftKey);
    }
  });
  function drawStart() {
    cancel();
    view = 1;
    tool = 'draw';
    zoom = 1;
    sel = -1;
    render();
  }
  function addCut(pt) {
    const p = part(),
      onTube = tube(),
      [x, y] = pt;
    if (p.features.length >= 12) {
      err = '最多可保留 12 组特征。';
      promptUI();
      return;
    }
    if (!draft) return;
    const f = { ...draft, x, y };
    const warning = invalid({ ...p, features: [...p.features, f] });
    if (warning) {
      err = warning + ' (' + x + ', ' + y + (onTube ? '°' : '') + ')，请换个位置。';
      promptUI();
      return;
    }
    change(() => {
      sel = p.features.length;
      p.features.push(f);
      cancel();
    });
  }
  function closePoly() {
    if (badPoly(sketch)) {
      err = '轮廓自交、顶点重复或面积过小。';
      promptUI();
      return;
    }
    change(() => {
      part().poly = clone(sketch);
      part().outline = 2;
      cancel();
    });
  }
  function go(cmd) {
    const p = part();
    if (cmd === 'lib') {
      cancel();
      openShelf();
      return;
    }
    if (cmd === 'undo' || cmd === 'redo') {
      undo(cmd === 'undo');
      return;
    }
    if (cmd.startsWith('stock')) {
      which = +cmd.slice(5);
      sel = part().features.length ? 0 : -1;
      view = 0;
      zoom = 1;
      cancel();
    } else if (cmd.startsWith('feature')) {
      sel = +cmd.slice(7);
      cancel();
      if (view === 2) view = 0;
      if (tube() && sel >= 0 && view === 0) roll = feat().y - 15;
    } else if (cmd.startsWith('mat')) {
      change(() => {
        const m = +cmd.slice(3);
        if (p.mat !== m) {
          p.mat = m;
          delete p.rho;
        }
      });
      return;
    } else if (cmd.startsWith('outline')) {
      const kind = +cmd.slice(7);
      if (kind === 2 && !p.poly.length) {
        drawStart();
        return;
      }
      cancel();
      change(() => {
        p.outline = kind;
      });
      return;
    } else if (cmd === 'pick' || cmd === 'cancel') {
      cancel();
      if (view === 2) view = 0;
    } else if (cmd === 'hole' || cmd === 'slot') {
      if (tool === cmd) cancel();
      else {
        cancel();
        tool = cmd;
        view = 1;
        zoom = 1;
        const slot = cmd === 'slot',
          onTube = tube();
        const stem = slot ? '长槽 ' : onTube ? '径向孔 ' : '通孔 ';
        let n = 1;
        while (p.features.some((f) => f.name === stem + n)) n++;
        draft = {
          kind: onTube ? (slot ? 'long' : 'radial') : slot ? 'slot' : 'hole',
          name: stem + n,
          x: onTube ? rnd(p.l * 0.3) : 0,
          y: plate() ? 30 : 0,
          d: slot ? 6 : 4.2,
          ...(slot ? { l: 24 } : {}),
        };
        if (onTube && !slot) draft.both = false;
      }
    } else if (cmd === 'place' && draft) {
      addCut([draft.x, draft.y]);
      return;
    } else if (cmd === 'assembly') {
      cancel();
      view = view === 2 ? 0 : 2;
      zoom = 1;
    } else if (cmd === 'iso' || cmd === 'top') {
      cancel();
      view = cmd === 'iso' ? 0 : 1;
      zoom = 1;
    } else if (cmd === 'fit') {
      zoom = 1;
      pitch = 0.72;
      roll = 26;
      yaw = 30;
    } else if (cmd === 'in' || cmd === 'out') {
      zoom = clamp(zoom * (cmd === 'in' ? 1.16 : 1 / 1.16), 0.65, 2);
    } else if (cmd === 'delete' && feat() && feat().kind !== 'mount') {
      change(() => {
        p.features.splice(sel, 1);
        sel = Math.min(sel, p.features.length - 1);
        cancel();
      });
      return;
    } else if (cmd === 'draw') {
      drawStart();
      return;
    } else if (cmd === 'finish') {
      closePoly();
      return;
    } else if (cmd === 'pop') {
      sketch.pop();
      hover = null;
      err = '';
      promptUI();
      draw();
      return;
    } else if (cmd === 'copyhole' && feat() && plate()) {
      const opp = data.parts[1 - which],
        cp = { ...feat(), id: undefined },
        test = invalid({ ...opp, features: [...opp.features, cp] });
      if (test || opp.features.length >= 12) {
        err = names[1 - which] + ' · ' + (test || '特征数量达到上限');
        promptUI();
        return;
      }
      change(() => {
        opp.features.push(cp);
        which = 1 - which;
        sel = opp.features.length - 1;
        cancel();
      });
      return;
    }
    render();
  }
  app.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-go]');
    if (b && !b.disabled) go(b.dataset.go);
  });
  const canvas = $('#wm-model');
  function mouse(e) {
    const b = canvas.getBoundingClientRect();
    return [e.clientX - b.left, e.clientY - b.top];
  }
  function targetPoint(pt) {
    const p = part(),
      [x, y] = hit.at(pt);
    if (tube()) return [rnd(x), Math.round(y)];
    const step = tool === 'draw' ? 2 : 0.5;
    return [
      clamp(Math.round(x / step) * step, -p.w / 2, p.w / 2),
      clamp(Math.round(y / step) * step, -p.h / 2, p.h / 2),
    ];
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    const [x, y] = mouse(e);
    drag = { x, y, yaw, pitch, roll, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    const pt = mouse(e);
    if (tool !== 'pick' && hit) {
      hover = targetPoint(pt);
      draw();
      return;
    }
    if (!drag || view === 1) return;
    const dx = pt[0] - drag.x,
      dy = pt[1] - drag.y;
    if (hypot(dx, dy) < 4) return;
    drag.moved = true;
    if (tube()) roll = wrap(drag.roll + dy * 1.2 + dx * 0.4);
    else {
      yaw = wrap(drag.yaw + dx * 0.42);
      pitch = clamp(drag.pitch + dy * 0.004, 0.32, 0.97);
    }
    draw();
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (moved) {
      return;
    }
    const pt = mouse(e);
    if (!hit || view === 2) return;
    if (tool === 'pick') {
      const i = hit.pick(pt);
      if (i !== null) {
        sel = i;
        err = '';
        render();
      }
      return;
    }
    const pos = targetPoint(pt);
    if (tool === 'draw') {
      if (sketch.length >= 3 && hypot(sketch[0][0] - pos[0], sketch[0][1] - pos[1]) < 4) {
        closePoly();
        return;
      }
      if (sketch.length >= 60) {
        err = '最多可绘制 60 个顶点。';
        promptUI();
        return;
      }
      sketch.push(pos);
      hover = null;
      err = '';
      promptUI();
      draw();
      return;
    }
    if (tube() && (Math.abs(pos[1]) > 180 || pos[0] < 0 || pos[0] > part().l)) {
      err = '请选择管壁内的位置。';
      promptUI();
      return;
    }
    addCut(pos);
  });
  canvas.addEventListener('pointercancel', () => (drag = null));
  canvas.addEventListener('pointerleave', () => {
    if (hover) {
      hover = null;
      draw();
    }
  });
  function freshShelf() {
    const bt = which < 3 ? which : independent ? 2 : 0,
      tt = which >= 3 ? which : independent ? 4 : 3;
    return {
      open: true,
      to: which,
      bt,
      tt,
      raw: false,
      cut: data.parts[tt].l,
      options: [extract(data.parts[bt]), extract(data.parts[tt])],
      saved: [],
    };
  }
  let shelf = freshShelf(),
    minePage = 0,
    removing = -1,
    notice = '',
    specError = '',
    editName = '',
    activeSaved = -1;
  const onPipe = () => shelf.to >= 3;
  const spec = () => shelf.options[+onPipe()];
  const candidate = () => ({ ...data.parts[shelf.to], ...spec(), ...(onPipe() ? { l: shelf.cut } : {}) });
  function resetTransient() {
    notice = specError = editName = '';
    removing = activeSaved = -1;
  }
  function openShelf() {
    const saved = shelf.saved;
    shelf = freshShelf();
    shelf.saved = saved;
    resetTransient();
    minePage = 0;
    render();
  }
  function specIssue() {
    const c = spec();
    if (specError) return specError;
    if (!validSpec(c)) return '请检查材料尺寸和密度';
    if (onPipe() && 2 * c.t >= c.dia) return '壁厚必须小于外径的一半';
    return '';
  }
  function fitIssue() {
    const issue = specIssue();
    if (issue) return issue;
    const p = candidate();
    if (onPipe() && !validValue('l', p.l)) return '请检查成品长';
    if (!onPipe() && p.outline === 0 && p.inset > Math.min(p.w, p.h) * 0.325) return '收腰深度超过板幅范围';
    if (!onPipe() && p.outline !== 2 && p.r > Math.min(p.w, p.h) * 0.4) return '圆角大小超过板幅范围';
    return invalid(p);
  }
  function stockTarget(i) {
    const keep = onPipe() === i >= 3;
    shelf.to = i;
    if (i >= 3) {
      shelf.tt = i;
      shelf.cut = i === 4 && !data.parts[i].features.length ? spec().stock : data.parts[i].l;
    } else shelf.bt = i;
    if (!keep) resetTransient();
  }
  function stockButton(cmd, html, on = null, cls = '') {
    return `<button type="button" data-lib="${cmd}" class="${cls} cursor-interaction" ${on === null ? '' : pressed(on)}>${html}</button>`;
  }
  function materialUI() {
    const entry = (i) =>
      stockButton(
        'mat' + i,
        `<canvas data-sample="${i}" aria-hidden="true"></canvas><span>${matNames[i]}<small>${matCode[i]}</small></span>`,
        spec().mat === i,
        'wm-stockbtn',
      );
    $('#sl-materials').innerHTML =
      '<div class="wm-cat">' +
      ico('down', 14) +
      '板材库</div>' +
      entry(0) +
      entry(1) +
      '<div class="wm-cat">' +
      ico('down', 14) +
      '管材库</div>' +
      entry(2) +
      entry(3);
  }
  function savedUI() {
    const all = shelf.saved,
      count = all.length,
      pages = Math.ceil(count / 3);
    minePage = clamp(minePage, 0, Math.max(0, pages - 1));
    const rows = all
      .slice(3 * minePage, 3 * minePage + 3)
      .map((v, j) => {
        const i = j + minePage * 3;
        if (removing === i)
          return `<div class="sl-confirm">移除「${safe(v.name)}」？<div>${stockButton('cancel', '取消')}${stockButton('confirm', '移除', null, 'wm-error')}</div></div>`;
        const item = stockButton(
          'load' + i,
          safe(v.name) + '<small>' + matNames[v.mat] + '<br>' + fmt(v) + '</small>',
          activeSaved === i,
        );
        return `<div class="sl-item">${item}<button type="button" data-lib="remove${i}" class="wm-del cursor-interaction" aria-label="移除${safe(v.name)}">${ico('trash', 15)}</button></div>`;
      })
      .join('');
    const none = `<div class="sl-empty">${ico('layers', 30)}暂无保存的规格</div>`;
    const paging =
      pages <= 1
        ? ''
        : `<div class="sl-paging">${stockButton('prev', ico('next', 14) + '<span>上页</span>')}<small>${minePage + 1} / ${pages}</small>${stockButton('next', '<span>下页</span>' + ico('next', 14))}</div>`;
    $('#sl-mine').innerHTML =
      `<h3>${ico('layers', 16)}我的规格<span class="wm-sp"></span><small>${count} / 16</small></h3>` +
      (count ? '<div class="sl-saved-grid">' + rows + '</div>' + paging : none);
  }
  function picksUI() {
    const useTube = onPipe(),
      a = spec();
    const sizes = useTube ? roundSizes : boardSizes,
      singles = useTube ? lengths : boardGauges;
    const h1 = useTube ? '常用圆管截面' : '常用板幅',
      h2 = useTube ? '原管长度' : '板厚';
    const label = useTube ? '外径 × 壁厚' : '宽度 × 长度';
    const chooseSize = sizes
      .map(([x, y], i) =>
        stockButton(
          'pair' + i,
          (useTube ? 'Ø' : '') + x + ' × ' + y,
          useTube ? a.dia === x && a.t === y : a.w === x && a.h === y,
        ),
      )
      .join('');
    const chooseSingle = singles
      .map((v, i) => stockButton('value' + i, '' + v, (useTube ? a.stock : a.t) === v))
      .join('');
    $('#sl-picks').innerHTML =
      head(h1, '<small>' + label + ' · mm</small>') +
      '<div class="sl-grid">' +
      chooseSize +
      '</div>' +
      head(h2, '<small>mm</small>') +
      '<div class="sl-grid" style="--cols:' +
      (useTube ? 4 : 5) +
      '">' +
      chooseSingle +
      '</div>';
  }
  function formUI() {
    const options = names
      .map((name, i) =>
        allowed(i) && onPipe() === i >= 3
          ? `<option value="${i}" ${i === shelf.to ? 'selected' : ''}>${name}</option>`
          : '',
      )
      .join('');
    const inputs = keys(onPipe()).map((k) => {
      const [title, lo, hi, step] = measure[k],
        v = k === 'l' ? shelf.cut : spec()[k === 'wall' ? 't' : k];
      return `<label>${title}<input type="number" data-spec="${k}" required min="${lo}" max="${hi}" value="${v}" step="${step}" inputmode="decimal"></label>`;
    });
    if (onPipe()) inputs.push('<label>内径<span id="sl-id"></span></label>');
    $('#sl-form').innerHTML =
      `<h3>${ico('spec', 17)}规格参数<span class="wm-sp"></span><small>mm</small></h3><div class="sl-inputs"><label>应用对象<select id="sl-target" class="cursor-interaction">${options}</select></label>${head('自定义尺寸', '<small>' + matCode[spec().mat] + '</small>')}${fields(inputs)}</div>`;
    $('#sl-label').value = editName;
  }
  function resultUI() {
    const p = candidate(),
      issue = fitIssue(),
      bad = specIssue(),
      tube = onPipe(),
      raw = shelf.raw || !!issue;
    const id = $('#sl-id');
    if (id) id.textContent = bad ? '—' : rnd(p.dia - 2 * p.t, 2) + ' mm';
    const summary = $('#sl-current');
    summary.textContent = matNames[p.mat] + ' · ' + names[shelf.to];
    $('[data-lib=raw]').setAttribute('aria-pressed', raw);
    $('[data-lib=product]').setAttribute('aria-pressed', !raw);
    $('[data-lib=product]').disabled = !!issue;
    const [source, finished] = bad ? [0, 0] : weight(p);
    const label =
      issue ||
      (p.features.length ? '沿用孔槽位置和尺寸' : p.outline === 2 ? '沿用自绘轮廓' : '可从毛坯开始加工');
    const count = tube ? p.features.length : cuts(p).length;
    const msg = `<div class="sl-result-msg ${issue ? 'wm-error' : 'wm-ok'}">${ico(issue ? 'warn' : 'check', 15)}<span>${label}</span></div>`;
    const alt =
      issue && !bad && ![2, 4].includes(shelf.to)
        ? stockButton('blank', '改用' + (tube ? '圆管毛坯' : '板材毛坯') + ico('next', 14))
        : '';
    $('#sl-result').innerHTML =
      `${head('质量估算', '<small>g</small>')}<div class="wm-line">毛坯质量<b>${bad ? '—' : source.toFixed(1) + ' g'}</b></div><div class="wm-line">成品估重<b class="wm-strong">${issue ? '—' : finished.toFixed(1) + ' g'}</b></div>${msg}${alt}`;
    $('[data-lib=apply]').disabled = !!issue;
    $('#machining-summary').textContent = issue || '规格保存在本机。进入加工后可确认装配。';
    $('#machining-summary').className = issue ? 'wm-error' : '';
    $('[data-lib=save]').disabled = !!bad;
    $('#sl-message').textContent = notice;
    $('#sl-message').className = notice.startsWith('已') ? 'wm-ok' : 'wm-error';
    $('#wm-status').innerHTML =
      `<span>${ico('scale', 16)}${bad ? '请检查输入' : fmt(p) + ' mm'}</span><span class="wm-extra">${tube ? '外径 × 壁厚 × 原管长' : '宽 × 长 × 厚'}</span><span class="wm-sp"></span><span>${names[shelf.to]} · ${count} 处孔槽</span>`;
  }
  function paintStock() {
    if (!shelf.open) return;
    $$('[data-sample]').forEach((c) => {
      const ctx = makeCanvas(c);
      if (!ctx) return;
      const { g, w, h } = ctx,
        m = +c.dataset.sample;
      if (m >= 2) drawTube(g, { dia: 20, mat: m, t: 1.5, l: 100, features: [] }, w, h, true, true);
      else {
        const p = { w: 90, h: 72, t: 4, r: 1.5, outline: 1, features: [], mat: m },
          s = (w - 4) / 115;
        const P = ortho(w / 2, h / 2 - 4, s, -24, 0.51);
        for (const z of [-12, -6, 0]) drawPlate(g, p, P, s, z, false, true);
      }
    });
    const ctx = makeCanvas($('#sl-canvas'));
    if (!ctx) return;
    const { g, w, h } = ctx,
      p = candidate(),
      raw = shelf.raw || !!fitIssue();
    if (specIssue()) {
      previewGrid(g, w, h);
      caption(g, '请检查规格参数', [w / 2, h / 2], colors.dim);
      return;
    }
    if (onPipe()) {
      drawTube(g, raw ? { ...p, l: p.stock, features: [] } : p, w, h, false, true);
      return;
    }
    const shape = raw ? { ...p, outline: 1, r: 0, features: [] } : p;
    const X = p.w / 2,
      Y = p.h / 2,
      angle = 28,
      c = Math.cos(rad * angle),
      b = Math.sin(rad * angle),
      k = 0.618;
    const s = Math.min((w - 77) / (p.w * c + p.h * b), (h - 60) / (k * (p.h * c + p.w * b) + p.t));
    const P = ortho(w / 2, h / 2 - 4, s, angle, k);
    grid(g, w, h, P, s);
    if (!raw && p.outline === 2) {
      g.save();
      g.setLineDash([5, 4]);
      g.strokeStyle = colors.inputline;
      g.stroke(polygon([P(-X, Y), P(X, Y), P(X, -Y), P(-X, -Y)]));
      g.restore();
    }
    drawPlate(g, shape, P, s, 0, false);
    if (styles.showDim) {
      dim(g, P(-X, -Y), P(X, -Y), '' + p.w, 18);
      dim(g, P(-X, -Y), P(-X, Y), '' + p.h, -18);
      const corner = P(X * 0.93, Y * 0.83);
      if (raw || shape.outline !== 2) callout(g, w, h, corner, 't = ' + p.t);
      else caption(g, 't = ' + p.t, [w - 18, 20], colors.blue, 12, 'right', 600);
    }
  }
  function renderShelf() {
    materialUI();
    savedUI();
    picksUI();
    formUI();
    resultUI();
    redraw();
    $$('#sl-main button,.sl-exit').forEach((b) => b.classList.add('cursor-interaction'));
  }
  function userEntry(input) {
    const k = input.dataset.spec,
      v = input.valueAsNumber;
    if (input.validity.valid && validValue(k, v)) {
      if (k === 'l') shelf.cut = v;
      else {
        spec()[k === 'wall' ? 't' : k] = v;
        if (k === 'stock' && shelf.to === 4 && !data.parts[4].features.length) {
          shelf.cut = v;
          const len = $('[data-spec=l]');
          if (len.valueAsNumber !== v) len.value = v;
        }
        if (activeSaved !== -1) {
          activeSaved = -1;
          editName = '';
          $('#sl-label').value = '';
          savedUI();
        }
      }
    }
    const wrong = $$('[data-spec]').find(
      (el) => !el.validity.valid || !validValue(el.dataset.spec, el.valueAsNumber),
    );
    if (wrong) {
      const [text, lo, hi, step] = measure[wrong.dataset.spec];
      specError = text + ' 范围 ' + lo + '–' + hi + '，步长 ' + step;
    } else specError = '';
    notice = '';
    picksUI();
    resultUI();
    paintStock();
  }
  function libraryAction(cmd) {
    const v = spec(),
      isTube = onPipe();
    if (cmd === 'leave') {
      shelf.open = false;
      resetTransient();
      render();
      return;
    }
    if (cmd === 'apply') {
      if (fitIssue()) return;
      const p = candidate(),
        i = shelf.to;
      if (p.rho === density[p.mat]) delete p.rho;
      const targetChange = i !== which;
      shelf.open = false;
      resetTransient();
      cancel();
      view = 0;
      zoom = 1;
      change(() => {
        which = i;
        data.parts[i] = p;
        if (targetChange || !p.features[sel]) sel = p.features.length ? 0 : -1;
      });
      return;
    }
    if (cmd === 'save') {
      if (specIssue()) return;
      const name = $('#sl-label').value.trim() || matNames[v.mat] + ' ' + fmt(v),
        saved = shelf.saved;
      const duplicate = saved.findIndex(
        (item) => JSON.stringify(extract(item)) === JSON.stringify(extract(v)),
      );
      if (duplicate !== -1) {
        notice = '已有相同规格，见「' + saved[duplicate].name + '」';
        minePage = Math.floor(duplicate / 3);
        activeSaved = duplicate;
      } else if (saved.some((item) => item.name === name)) {
        notice = '名称已使用，请换一个名称';
      } else if (saved.length >= 16) {
        notice = '最多保存 16 条，请先移除一条';
      } else {
        saved.unshift({ ...extract(v), name });
        activeSaved = 0;
        minePage = 0;
        editName = name;
        notice = '已保存「' + name + '」';
        storeSaved();
      }
      removing = -1;
      $('#sl-label').value = editName;
      savedUI();
      resultUI();
      return;
    }
    if (
      cmd === 'prev' ||
      cmd === 'next' ||
      cmd === 'cancel' ||
      cmd.startsWith('remove') ||
      cmd === 'confirm'
    ) {
      if (cmd === 'prev' || cmd === 'next') {
        const n = Math.ceil(shelf.saved.length / 3);
        minePage = (minePage + (cmd === 'prev' ? -1 : 1) + n) % n;
      }
      if (cmd === 'confirm' && shelf.saved[removing]) {
        shelf.saved.splice(removing, 1);
        if (activeSaved === removing) {
          activeSaved = -1;
          editName = '';
          $('#sl-label').value = '';
        } else if (activeSaved > removing) activeSaved--;
        notice = '已移除，当前工件未改变';
        storeSaved();
      }
      removing = cmd.startsWith('remove') ? +cmd.slice(6) : -1;
      savedUI();
      resultUI();
      return;
    }
    if (cmd === 'raw' || cmd === 'product') {
      shelf.raw = cmd === 'raw';
      resultUI();
      paintStock();
      return;
    }
    if (cmd === 'blank' || cmd.startsWith('to')) {
      stockTarget(cmd === 'blank' ? (isTube ? 4 : 2) : +cmd.slice(2));
      notice = specError = '';
      removing = -1;
    } else {
      const oldName = activeSaved === -1 ? editName : '';
      resetTransient();
      if (cmd.startsWith('mat')) {
        const m = +cmd.slice(3);
        if (isTube !== m >= 2) shelf.to = m >= 2 ? shelf.tt : shelf.bt;
        if (spec().mat !== m) {
          spec().mat = m;
          spec().rho = density[m];
        }
      } else if (cmd.startsWith('load')) {
        const index = +cmd.slice(4),
          saved = shelf.saved[index];
        if (!saved) return;
        const pipe = saved.mat >= 2;
        shelf.to = pipe ? shelf.tt : shelf.bt;
        shelf.options[+pipe] = extract(saved);
        activeSaved = index;
        editName = saved.name;
      } else if (cmd.startsWith('pair')) {
        const [x, y] = (isTube ? roundSizes : boardSizes)[+cmd.slice(4)];
        Object.assign(v, isTube ? { dia: x, t: y } : { w: x, h: y });
        editName = oldName;
      } else if (cmd.startsWith('value')) {
        const x = (isTube ? lengths : boardGauges)[+cmd.slice(5)];
        v[isTube ? 'stock' : 't'] = x;
        editName = oldName;
      }
      if (
        (cmd.startsWith('value') || cmd.startsWith('load')) &&
        shelf.to === 4 &&
        !data.parts[4].features.length
      )
        shelf.cut = spec().stock;
    }
    renderShelf();
  }
  app.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-lib]');
    if (b && shelf.open && !b.disabled) libraryAction(b.dataset.lib);
  });
  app.addEventListener('input', (e) => {
    if (!shelf.open) return;
    if (e.target.dataset.spec) userEntry(e.target);
    if (e.target.id === 'sl-label') {
      editName = e.target.value;
      notice = '';
      $('#sl-message').textContent = '';
    }
  });
  app.addEventListener('change', (e) => {
    if (!shelf.open) return;
    if (e.target.id === 'sl-target') libraryAction('to' + e.target.value);
  });
  function storeSaved() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(shelf.saved));
    } catch {
      notice = '本机存储不可用，规格仅在本次窗口有效';
    }
  }
  function pending() {
    const changes = data.parts.flatMap((job, index) =>
      JSON.stringify(job) !== initial[index] ? [{ job, index }] : [],
    );
    if (!changes.length) changes.push({ index: which, job: part() });
    return changes;
  }
  function summary() {
    const commit = $('#commit-job'),
      download = $('#export-job'),
      note = $('#machining-summary');
    commit.hidden = download.hidden = shelf.open;
    if (shelf.open) return;
    const changes = pending();
    let error = tool !== 'pick' ? '请先完成或取消当前操作' : '';
    for (const { index, job } of changes) {
      const problem = invalid(job);
      if (problem) {
        error = names[index] + ' · ' + problem;
        break;
      }
    }
    const labels = changes.map(
      ({ index }) => names[index] + (index < 2 && !options.jobs[index] ? '（替换原板）' : ''),
    );
    const tips = [];
    if (changes.some((t) => t.index < 2)) {
      tips.push('保留板中心高度');
      const a = data.parts[0].features[0],
        b = data.parts[1].features[0];
      if (options.misaligned || a.x !== b.x || a.y !== b.y) tips.push('上下安装孔可能错位，请复核');
    }
    if (changes.some((t) => t.index === 3) && options.tubeName) tips.push(options.follow);
    note.textContent = error || ['本次应用 ' + labels.join('、'), ...tips].join(' · ');
    note.className = error ? 'wm-error' : '';
    download.textContent = tube() ? '孔位表与展开图' : '导出 DXF';
    download.disabled = !!invalid(part()) || tool !== 'pick';
    commit.disabled = !!error;
  }
  $('#export-job').onclick = () => downloadDrawing(part(), names[which]);
  $('#cancel-job').onclick = () => dialog.close();
  $('#commit-job').onclick = () => {
    try {
      options.commit(pending(), data.link, which);
      dialog.close();
    } catch (error) {
      $('#machining-summary').textContent = error.message;
      $('#machining-summary').className = 'wm-error';
    }
  };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(saved))
      shelf.saved = saved
        .filter((o) => validSpec(o) && typeof o.name === 'string' && o.name.length <= 40)
        .slice(0, 16)
        .map((o) => ({ ...extract(o), name: o.name }));
  } catch {
    notice = '读取本机规格失败';
  }
  shelf.open = options.library;
  render();
  const resize = new ResizeObserver(() => redraw());
  resize.observe($('#sl-canvas'));
  resize.observe(canvas);
  // close events are queued. A fast reopen can install another editor before
  // an earlier close event fires on the same native dialog.
  function cleanup() {
    if (dialog.open && host.isConnected) return;
    resize.disconnect();
    host.remove();
    dialog.removeEventListener('close', cleanup);
  }
  dialog.addEventListener('close', cleanup);
}
