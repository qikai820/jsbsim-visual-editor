import * as THREE from 'three';

// Catalog dimensions are in millimetres. These exterior studies are deliberately
// separate from mounting ports, collision shapes and propulsion performance.
export function motorSize(part) {
  if (part.kind !== 'motor' || !['Scorpion', 'T-Motor', 'E-flite'].includes(part.vendor)) return null;
  const match = /^[ΦØ]([\d.]+)\s*×\s*([\d.]+)/u.exec(part.parameters.dimensions_mm);
  if (!match) return null;
  const [, d, h] = match;
  // For a threaded output, use the metric thread's nominal major diameter.
  const shaft = part.parameters.shaft_mm ?? Number(/^M(\d+)/.exec(part.parameters.shaft_thread)?.[1]);
  return d > 0 && d < 500 && h > 0 && h < 500 && shaft > 0 && shaft < d / 2 ? [+d, +h, +shaft] : null;
}

export function motorModel(group, part, tools) {
  const [diameter, length, shaft] = motorSize(part);
  const { box, disk, ring, paint, steel, darkMetal, place } = tools;
  const radius = diameter / 2;
  const scorpion = part.vendor === 'Scorpion';
  const flat = scorpion && /^S-(18|25)/.test(part.model);
  const saver = flat && part.model.startsWith('S-25');
  const rim = paint(scorpion ? 0xffaf12 : 0x89949e, 0.38);
  const bell = paint(part.vendor === 'E-flite' ? 0x17489a : 0x252429, 0.23);
  const copper = paint(0xc06329, 0.36);
  const face = length * (flat ? 0.68 : 0.84);
  const base = flat ? length * 0.28 : length * 0.1;
  const height = face - base;
  const forEachSpoke = (count, fn) => {
    for (let i = 0; i < count; i++) {
      const a = (i * 2 * Math.PI) / count;
      fn(Math.cos(a), Math.sin(a), a);
    }
  };

  // The S-18 and S-25 photographs show a cross mount behind a shallow
  // four-spoke bell. Only the S-25 has the transverse prop-saver screws.
  if (flat) {
    const width = radius * 0.22;
    const arm = radius * 1.29;
    forEachSpoke(4, (x, z, a) => {
      const angle = a + Math.PI / 4;
      const px = arm * Math.cos(angle);
      const pz = arm * Math.sin(angle);
      box(px / 2, width * 0.16, pz / 2, arm, width * 0.32, width, rim, width * 0.08).rotation.y = -angle;
      ring(px, width * 0.16, pz, width / 2, width * 0.26, width * 0.32, rim);
    });
  } else {
    disk(0, base / 2, 0, radius * 0.75, base, darkMetal);
    disk(0, base, 0, radius * 0.95, base * 0.6, rim);
  }
  disk(0, length / 2, 0, radius * 0.22, length, rim);
  ring(0, base + height * 0.41, 0, radius, radius * 0.89, height * 0.82, bell);
  ring(0, base + height * 0.91, 0, radius, radius * 0.84, height * 0.18, rim);
  const coils = flat && !saver ? 9 : 12;
  forEachSpoke(coils, (x, z, a) => {
    const coil = box(x * radius * 0.61, base + height * 0.57, z * radius * 0.61,
      radius * 0.48, Math.min(radius * 0.35, height * 0.63), radius * 0.28, copper, radius * 0.11);
    coil.rotation.y = -a;
    for (let j = -2; j <= 2; j++) {
      const winding = place(new THREE.TorusGeometry(radius * 0.144, radius * 0.019, 6, 16), copper,
        x * radius * (0.61 + j * 0.061), base + height * 0.58, z * radius * (0.61 + j * 0.061));
      winding.rotation.y = Math.PI / 2 - a;
    }
  });
  const spokes = flat ? 4 : scorpion ? 8 : 6;
  const cap = flat ? face : face + length * 0.033;
  disk(0, cap, 0, radius * (flat ? 0.33 : 0.42), height * 0.14, rim);
  forEachSpoke(spokes, (_x, _z, a) => {
    const angle = flat ? a + Math.PI / 4 : a;
    const spoke = box(Math.cos(angle) * radius * 0.57, (cap + face) / 2, Math.sin(angle) * radius * 0.57,
      radius * 0.77, height * 0.105, radius * (flat ? 0.19 : 0.16), rim, radius * 0.033);
    spoke.rotation.order = 'YXZ';
    spoke.rotation.y = -angle;
    spoke.rotation.z = -Math.atan2(cap - face, 0.77 * radius);
  });
  if (saver) {
    for (const side of [-1, 1]) {
      const y = length * 0.9;
      disk(side * radius * 0.38, y, 0, radius * 0.081, radius * 0.38, steel).rotation.z = Math.PI / 2;
      disk(side * radius * 0.58, y, 0, radius * 0.155, radius * 0.075, steel).rotation.z = Math.PI / 2;
      disk(side * radius * 0.62, y, 0, radius * 0.064, radius * 0.014, darkMetal, 6).rotation.z = Math.PI / 2;
    }
  }
  const exposed = shaft * (flat ? 0.48 : 2.6);
  disk(0, length + exposed / 2, 0, shaft / 2, exposed, steel);
}

export function propSize(part) {
  if (part.kind !== 'prop') return null;
  const p = part.parameters;
  const diameter = p.diameter_in * 25.4;
  const pitch = p.pitch_in * 25.4;
  const blades = p.blade_count ?? (['APC', 'aero-naut', 'T-Motor'].includes(part.vendor) ? 2 : null);
  if (!(diameter > 0 && diameter < 4000 && pitch > 0 && pitch < 4000 && [2, 3, 4].includes(blades))) return null;
  return { diameter, pitch, blades };
}

export function propModel(group, part, tools) {
  const { diameter, pitch, blades } = propSize(part);
  const { ring, paint, place } = tools;
  const p = part.parameters;
  const r = diameter / 2;
  const wood = part.vendor === 'Xoar';
  const folding = p.prop_type === '折叠桨' || p.prop_type === '可拆桨叶组' || /Folding/.test(part.model);
  const material = paint(wood ? 0xd6a262 : part.vendor === 'APC' ? 0x969793 : 0x363c43);
  material.side = THREE.DoubleSide;
  const hub = p.hub_mm > 0 && p.hub_mm < r ? p.hub_mm / 2 : r * (folding ? 0.14 : 0.087);
  const bore = p.bore_mm > 0 && p.bore_mm < hub * 2 ? p.bore_mm / 2 : hub * 0.29;
  const thickness = p.hub_thickness_mm > 0 && p.hub_thickness_mm < r ? p.hub_thickness_mm : hub * 0.87;
  if (!folding) ring(0, 0, 0, hub, bore, thickness, material);
  const reverse = /反向|^CW$/.test(p.direction ?? '') || /\bCW\b/.test(part.model);
  const vertices = [];
  const indices = [];
  const stations = 36;
  const section = 20;
  // Approximate planform and camber. A constant geometric pitch sets the
  // radial twist. This mesh must not be used as measured airfoil data.
  for (let i = 0; i <= stations; i++) {
    const t = i / stations;
    const x = THREE.MathUtils.lerp(folding ? hub : hub * 0.73, r, t);
    const twist = Math.atan2(pitch, 2 * Math.PI * x) * (reverse ? -1 : 1);
    const chord = r * (wood ? 0.151 : 0.18) * (0.4 + 0.69 * Math.sin(Math.PI * Math.pow(t, 0.83)))
      * Math.sqrt(Math.min(1, (1 - t) * 23));
    for (let j = 0; j < section; j++) {
      const a = (2 * Math.PI * j) / section;
      const u = Math.cos(a);
      const z = chord * 0.5 * u;
      const y = chord * (Math.sin(a) * (0.057 + 0.08 * (1 - t) ** 5) * (1 - u * 0.45) + 0.035 * (1 - u * u));
      vertices.push(x, y * Math.cos(twist) - z * Math.sin(twist), z * Math.cos(twist) + y * Math.sin(twist));
      if (i) {
        const prev = (i - 1) * section;
        const a0 = prev + j;
        const a1 = prev + ((j + 1) % section);
        indices.push(a0, a1, a0 + section, a1, a1 + section, a0 + section);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  for (let i = 0; i < blades; i++) {
    const angle = (i * 2 * Math.PI) / blades;
    place(geometry, material, 0, 0, 0).rotation.y = angle;
    if (folding) {
      ring(hub * Math.cos(angle), 0, -hub * Math.sin(angle), hub * 0.35, hub * 0.12, hub * 0.31, material);
    }
  }
}
