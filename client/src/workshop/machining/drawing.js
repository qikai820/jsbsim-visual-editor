import { profile, cuts, wrap, matCode } from './profile';
import { zipSync, strToU8 } from 'fflate';

export function drawing(p) {
  const out = [
    0,
    'SECTION',
    2,
    'HEADER',
    9,
    '$ACADVER',
    1,
    'AC1015',
    9,
    '$INSUNITS',
    70,
    4,
    0,
    'ENDSEC',
    0,
    'SECTION',
    2,
    'ENTITIES',
  ];
  function poly(line, layer, closed = true) {
    out.push(0, 'LWPOLYLINE', 100, 'AcDbEntity', 8, layer, 100, 'AcDbPolyline', 90, line.length, 70, +closed);
    for (const [x, y] of line) out.push(10, +x.toFixed(6), 20, +y.toFixed(6));
  }
  if (!p.dia) {
    poly(profile(p), 'OUTLINE');
    for (const { x, y, f, pts } of cuts(p)) {
      if (f.l) poly(pts, 'SLOTS');
      else out.push(0, 'CIRCLE', 100, 'AcDbEntity', 8, 'HOLES', 100, 'AcDbCircle', 10, x, 20, y, 40, f.d / 2);
    }
  } else {
    const r = p.dia / 2,
      b = Math.PI * r;
    poly(
      [
        [0, -b],
        [p.l, -b],
        [p.l, b],
        [0, b],
      ],
      'STOCK',
    );
    poly(
      [
        [0, 0],
        [p.l, 0],
      ],
      'ZERO_DEG',
      false,
    );
    for (const f of p.features) {
      for (const angle of f.both ? [f.y, f.y + 180] : [f.y]) {
        const pts = [];
        for (const side of [1, -1])
          for (let j = 0; j <= 48; j++) {
            const t = Math.PI * (j / 48 - 0.5),
              u = (side * Math.sin(t) * f.d) / 2;
            pts.push([
              f.x + (side * ((f.l ?? f.d) - f.d + f.d * Math.cos(t))) / 2,
              (wrap(angle) * b) / 180 + r * Math.asin(u / r),
            ]);
          }
        // Cross-seam features appear on both edges of the unfolded outer surface.
        for (const offset of [-2 * b, 0, 2 * b]) {
          let line = pts.map(([x, y]) => [x, y + offset]);
          for (const side of [-1, 1]) {
            const clipped = [];
            for (let i = 0; i < line.length; i++) {
              const [x, y] = line[i],
                [u, v] = line[(i + 1) % line.length];
              if (side * y <= b) clipped.push([x, y]);
              if (side * y > b !== side * v > b)
                clipped.push([x + ((u - x) * (side * b - y)) / (v - y), side * b]);
            }
            line = clipped;
          }
          if (line.length > 2) poly(line, f.l ? 'SLOTS' : 'HOLES');
        }
      }
    }
  }
  return [...out, 0, 'ENDSEC', 0, 'EOF', ''].join('\r\n');
}

export function holeTable(p) {
  const rows = [
    [
      '材料',
      '外径_mm',
      '壁厚_mm',
      '原长_mm',
      '成品长_mm',
      '特征',
      '距A端_mm',
      '周向角_deg',
      '直径或槽宽_mm',
      '槽长_mm',
      '加工侧数',
    ],
  ];
  const common = [matCode[p.mat], p.dia, p.t, p.stock, p.l];
  if (!p.features.length) rows.push([...common, '截切', '', '', '', '', '']);
  for (const f of p.features) rows.push([...common, f.name, f.x, f.y, f.d, f.l ?? '', f.both ? 2 : 1]);
  return '\uFEFF' + rows.map((row) => row.join(',')).join('\r\n');
}
export function downloadDrawing(p, name) {
  const dxf = drawing(p),
    a = document.createElement('a');
  const file = p.dia
    ? new Blob([zipSync({ 'holes.csv': strToU8(holeTable(p)), 'outer-surface.dxf': strToU8(dxf) })], {
        type: 'application/zip',
      })
    : new Blob([dxf], { type: 'application/dxf' });
  a.download = name + (p.dia ? '-孔位与展开图.zip' : '.dxf');
  a.href = URL.createObjectURL(file);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
