import {
  densities, fastenerKind, fastenerMass, fastenerSize, fastenerType, shaftLength,
  validateFastener, type FastenerSpec, type Head,
} from '../fasteners';

// Nominal metric dimensions in mm. The links below describe the head and thread
// series. Length choices are workshop presets, not a supplier inventory.
const series = {
  '内六角圆柱头': 'ISO 4762',
  '十字盘头': 'DIN 7985',
  '十字沉头': 'DIN 965',
  '外六角头': 'ISO 4017',
};
const sizes = [
  // d, pitch, socket Ø, pan k, countersunk Ø/k, hex s/k, suggested lengths
  [2,   0.4,  3.8, 1.6, 3.8, 1.2,  4,   1.4, [4, 5, 6, 8, 10, 12, 16]],
  [2.5, 0.45, 4.5, 2,   4.7, 1.5,  5,   1.7, [4, 5, 6, 8, 10, 12, 16, 20]],
  [3,   0.5,  5.5, 2.4, 5.6, 1.65, 5.5, 2,   [4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 25, 30, 35, 40]],
  [4,   0.7,  7,   3.1, 7.5, 2.2,  7,   2.8, [6, 8, 10, 12, 16, 20, 25, 30, 35, 40, 50]],
  [5,   0.8,  8.5, 3.8, 9.2, 2.5,  8,   3.5, [8, 10, 12, 16, 20, 25, 30, 35, 40, 50, 60]],
  [6,   1,    10,  4.6, 11,  3,    10,  4,   [10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80]],
  [8,   1.25, 13,  6,   14.5,4,    13,  5.3, [12, 16, 20, 25, 30, 35, 40, 50, 60, 70, 80, 100]],
  [10,  1.5,  16,  7.5, 18,  5,    16,  6.4, [16, 20, 25, 30, 35, 40, 50, 60, 70, 80, 100]],
  [12,  1.75, 18,  0,   0,   0,    18,  7.5, [20, 25, 30, 40, 50, 60, 70, 80, 100]],
] as const;

export const diameters = sizes.map(row => row[0]);
export function metricDimensions(head: Head, diameter: number) {
  const row = sizes.find(([d]) => d === diameter);
  if (!row) return;
  const [d, pitch_mm, socket, pan, flat, flatHeight, hex, hexHeight] = row;
  const [head_size_mm, head_height_mm] = {
    '内六角圆柱头': [socket, d], '十字盘头': [d * 2, pan],
    '十字沉头': [flat, flatHeight], '外六角头': [hex, hexHeight],
  }[head];
  if (head_height_mm) return { pitch_mm, head_size_mm, head_height_mm };
}

export function fastenerPart(id: string, p: FastenerSpec, standard?: string) {
  validateFastener(p);
  const kind = fastenerKind(p);
  const thread = p.thread_mm === shaftLength(p) ? '全螺纹' : '半螺纹';
  const category = fastenerType(p);
  const model = fastenerSize(p) + ' ' + p.head + category + (kind === 'bolt' ? ' ' + thread : '');
  return {
    id, version: '1.0.0', kind, category, vendor: standard ? 'Workshop' : '我的规格',
    model: p.alias ? p.alias + ' · ' + model : model,
    mass_g: +fastenerMass(p).grams.toPrecision(4),
    ports: [{ id: 'thread', kind: 'thread', standard: 'M' + p.diameter_mm + '×' + p.pitch_mm }],
    visual: { template: 'fastener' },
    parameters: { ...p, thread_type: thread, ...(standard && { series: standard }) },
    source: standard ? 'https://www.fasteners.eu/standards/' + standard.replace(' ', '/') + '/' : '用户自定义',
    note: (p.head === '十字沉头' ? '公称长度含头高。' : '公称长度从头下支承面量起。') +
      '按简化头部和螺纹中径估重，外形用于装配预览，未校核公差和强度。',
  };
}

function presets() {
  const parts: ReturnType<typeof fastenerPart>[] = [];
  for (const [diameter_mm, , , , , , , , lengths] of sizes) {
    for (const length_mm of lengths) {
      for (const head of Object.keys(series) as Head[]) {
        const dims = metricDimensions(head, diameter_mm);
        if (!dims || (head === '外六角头' && diameter_mm < 3)) continue;
        const p: FastenerSpec = {
          head, diameter_mm, length_mm, ...dims, thread_mm: length_mm,
          material: '碳钢', density_kg_m3: densities.碳钢,
        };
        const maxThread = head === '内六角圆柱头' ? 2 * diameter_mm + 12
          : head === '外六角头' ? length_mm : Math.ceil(3 * diameter_mm + 10);
        p.thread_mm = Math.min(shaftLength(p), maxThread);
        const add = (code: string) =>
          parts.push(fastenerPart(code.replace(' ', '') + '-' + fastenerSize(p).replace('×', 'x'), p, code));
        add(series[head]);
        if (head === '外六角头' && length_mm >= 3 * diameter_mm + 6) {
          p.thread_mm = 2 * diameter_mm + 6;
          add('ISO 4014');
        }
      }
    }
  }
  return parts;
}

export const fastenerPack = {
  format: 'jsbsim.parts/1', id: 'workshop.fasteners', version: '1.0.0', parts: presets(), bench: [],
};
