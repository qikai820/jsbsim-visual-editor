import { CanvasTexture, NoColorSpace, RepeatWrapping, SRGBColorSpace } from 'three';

// Shared canvas maps start with an immediate procedural fallback, then receive
// bundled CC0 photography once. No remote services or per-frame texture work.
function random(seed: number) {
  return () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
}

function canvas(width: number, height: number) {
  const image = document.createElement('canvas');
  image.width = width; image.height = height;
  const ctx = image.getContext('2d');
  if (!ctx) throw new Error('Cannot create scene surface texture');
  return { image, ctx };
}

function texture(image: HTMLCanvasElement, repeat = 1) {
  const map = new CanvasTexture(image);
  map.colorSpace = SRGBColorSpace;
  if (repeat !== 1) {
    map.wrapS = map.wrapT = RepeatWrapping;
    map.repeat.set(repeat, repeat);
  }
  return map;
}

function runwayMarkings(a: CanvasRenderingContext2D) {
  const rng = random(4103);
  a.fillStyle = '#ced0c8';
  a.fillRect(9, 16, 3, 2016); a.fillRect(244, 16, 3, 2016);
  for (let y = 130; y < 1950; y += 120) a.fillRect(126, y, 4, 52);
  for (let x = 29; x < 230; x += 27) {
    a.fillRect(x, 34, 13, 67); a.fillRect(x, 1947, 13, 67);
  }
  a.font = 'bold 49px sans-serif'; a.textAlign = 'center'; a.fillText('18', 128, 173);
  a.save(); a.translate(128, 1875); a.rotate(Math.PI); a.fillText('36', 0, 0); a.restore();
  a.fillStyle = 'rgba(19, 23, 23, .09)';
  for (let i = 0; i < 70; i++) {
    const x = 110 + rng() * 36, y = rng() < .5 ? 180 + rng() * 200 : 1640 + rng() * 200;
    a.fillRect(x, y, .5 + rng(), 20 + rng() * 95);
  }
}

function helipadMarkings(ctx: CanvasRenderingContext2D) {
  ctx.strokeStyle = '#e8ddaa'; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.arc(128, 128, 103, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#e8ddaa';
  ctx.fillRect(91, 76, 9, 104); ctx.fillRect(156, 76, 9, 104); ctx.fillRect(91, 124, 74, 9);
}

function apronMarkings(ctx: CanvasRenderingContext2D) {
  const { width, height } = ctx.canvas;
  ctx.save(); ctx.scale(width / 800, height / 880);
  // Concrete expansion joints and a perimeter safety line, 40 x 44 metres.
  ctx.strokeStyle = 'rgba(50,57,57,.24)'; ctx.lineWidth = 1;
  for (let x = 0; x <= 800; x += 100) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 880); ctx.stroke(); }
  for (let y = 0; y <= 880; y += 100) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(800, y); ctx.stroke(); }
  ctx.strokeStyle = '#e9bf45'; ctx.lineWidth = 4; ctx.strokeRect(24, 24, 752, 832);
  ctx.setLineDash([20, 12]); ctx.lineWidth = 3; ctx.strokeRect(230, 200, 340, 440); ctx.setLineDash([]);
  ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(400, 852); ctx.lineTo(400, 540); ctx.moveTo(365, 540); ctx.lineTo(435, 540); ctx.stroke();
  ctx.fillStyle = '#e9bf45'; ctx.textAlign = 'center'; ctx.font = 'bold 34px sans-serif'; ctx.fillText('01', 400, 755);
  ctx.font = 'bold 20px sans-serif'; ctx.fillText('F-35', 400, 176);
  ctx.restore();
}

function noiseLayer(cells: number, rng: () => number) {
  const values = Array.from({ length: cells * cells }, rng);
  return (u: number, v: number) => {
    const x = u * cells, y = v * cells, ix = Math.floor(x), iy = Math.floor(y);
    const sx = x - ix, sy = y - iy, tx = sx * sx * (3 - 2 * sx), ty = sy * sy * (3 - 2 * sy);
    const at = (a: number, b: number) => values[(b % cells) * cells + a % cells];
    const top = at(ix, iy) * (1 - tx) + at(ix + 1, iy) * tx;
    const bottom = at(ix, iy + 1) * (1 - tx) + at(ix + 1, iy + 1) * tx;
    return top * (1 - ty) + bottom * ty - .5;
  };
}

function airfieldAtlases() {
  const leaf = canvas(1024, 1024), hangar = canvas(1024, 1024);
  const rng = random(587);
  // A small twig silhouette remains usable while the bundled atlas decodes.
  for (let i = 0; i < 4; i++) {
    const x = i % 2 * 512, y = Math.floor(i / 2) * 496, ctx = leaf.ctx;
    ctx.fillStyle = ['#536039', '#697840', '#4a5b34', '#586c42'][i];
    for (let j = 0; j < 80; j++) {
      const a = rng() * Math.PI * 2, radius = Math.sqrt(rng());
      ctx.beginPath(); ctx.ellipse(x + 256 + Math.cos(a) * radius * 193, y + 233 + Math.sin(a) * radius * 177,
        22 + 22 * rng(), 12 + 13 * rng(), a, 0, Math.PI * 2); ctx.fill();
    }
    hangar.ctx.fillStyle = ['#848b83', '#87918e', '#69757b', '#78827b'][i];
    hangar.ctx.fillRect(x, Math.floor(i / 2) * 512, 512, 512);
  }
  leaf.ctx.fillStyle = 'white'; leaf.ctx.fillRect(0, 994, 1024, 30);
  hangar.ctx.fillStyle = '#596161'; hangar.ctx.fillRect(30, 128, 370, 384);
  return { foliage: texture(leaf.image), hangar: texture(hangar.image) };
}

export function createSceneSurfaceTextures() {
  const rng = random(4817);
  const grass = canvas(512, 512), pixels = grass.ctx.createImageData(512, 512);
  const broad = noiseLayer(4, rng), patch = noiseLayer(24, rng), fine = noiseLayer(96, rng);
  for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
    const n = broad(x / 512, y / 512) * 18 + patch(x / 512, y / 512) * 12 + fine(x / 512, y / 512) * 12 + (rng() - .5) * 14;
    const i = (y * 512 + x) * 4;
    pixels.data[i] = 105 + n; pixels.data[i + 1] = 119 + n; pixels.data[i + 2] = 73 + n * .7; pixels.data[i + 3] = 255;
  }
  grass.ctx.putImageData(pixels, 0, 0);

  const asphalt = canvas(256, 2048), road = asphalt.ctx.createImageData(256, 2048);
  for (let y = 0; y < 2048; y++) for (let x = 0; x < 256; x++) {
    const n = (rng() - .5) * 14 + Math.sin(y * .023) * 2;
    const i = (y * 256 + x) * 4;
    road.data[i] = 64 + n; road.data[i + 1] = 68 + n; road.data[i + 2] = 69 + n; road.data[i + 3] = 255;
  }
  asphalt.ctx.putImageData(road, 0, 0);
  runwayMarkings(asphalt.ctx);

  const concrete = canvas(256, 256), c = concrete.ctx;
  c.fillStyle = '#a2a49a'; c.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 9000; i++) {
    c.fillStyle = rng() < .5 ? 'rgba(255,255,235,.06)' : 'rgba(40,45,38,.06)';
    c.fillRect(rng() * 256, rng() * 256, 1, 1);
  }
  c.strokeStyle = 'rgba(55,60,55,.23)'; c.lineWidth = 1;
  for (let p = 0; p < 256; p += 64) { c.beginPath(); c.moveTo(p, 0); c.lineTo(p, 256); c.moveTo(0, p); c.lineTo(256, p); c.stroke(); }
  const pad = canvas(256, 256);
  pad.ctx.drawImage(concrete.image, 0, 0);
  helipadMarkings(pad.ctx);
  const apron = canvas(1024, 1024);
  apron.ctx.drawImage(concrete.image, 0, 0, 1024, 1024); apronMarkings(apron.ctx);

  const shadow = canvas(64, 64), gradient = shadow.ctx.createRadialGradient(32, 32, 3, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(255,255,255,.65)');
  gradient.addColorStop(.45, 'rgba(255,255,255,.30)'); gradient.addColorStop(1, 'rgba(255,255,255,0)');
  shadow.ctx.fillStyle = gradient; shadow.ctx.fillRect(0, 0, 64, 64);

  const sky = canvas(1024, 512), skyGradient = sky.ctx.createLinearGradient(0, 0, 0, 256);
  skyGradient.addColorStop(0, '#638fb8'); skyGradient.addColorStop(1, '#9eabb6');
  sky.ctx.fillStyle = skyGradient; sky.ctx.fillRect(0, 0, 1024, 512);

  // The fallback grass uses a 64 m tile; the photograph switches to its measured 2.51 m width.
  const ground = texture(grass.image, 4000 / 64);
  // The baked ground shader samples and outputs display RGB directly.
  ground.colorSpace = NoColorSpace; ground.anisotropy = 4;
  const turfFallback = canvas(1024, 1024);
  turfFallback.ctx.drawImage(grass.image, 0, 0, turfFallback.image.width, turfFallback.image.height);
  const turf = texture(turfFallback.image);
  turf.wrapS = turf.wrapT = RepeatWrapping; turf.colorSpace = NoColorSpace; turf.anisotropy = 8;
  const background = texture(sky.image); background.wrapS = RepeatWrapping; background.colorSpace = NoColorSpace;
  const runway = texture(asphalt.image); runway.anisotropy = 2;
  return { ...airfieldAtlases(), grass: ground, turf, runway, concrete: texture(concrete.image), pad: texture(pad.image), apron: texture(apron.image), shadow: texture(shadow.image), sky: background };
}

export type SceneSurfaceTextures = ReturnType<typeof createSceneSurfaceTextures>;

function tiled(ctx: CanvasRenderingContext2D, image: HTMLImageElement, width: number, height: number, tile: number) {
  const pattern = ctx.createPattern(image, 'repeat');
  if (!pattern) throw new Error('Cannot tile scenery image');
  pattern.setTransform(new DOMMatrix().scale(ctx.canvas.width / width * tile / image.width, ctx.canvas.height / height * tile / image.height));
  ctx.fillStyle = pattern; ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
}

/** Fill existing maps so materials, uniforms and GPU texture identities persist. */
export function loadSceneSurfaceTextures(maps: SceneSurfaceTextures, settled?: () => void) {
  let active = true, pending = 0;
  const done = () => { if (--pending === 0 && active) settled?.(); };
  const images: HTMLImageElement[] = [];
  const context = (map: CanvasTexture) => (map.image as HTMLCanvasElement).getContext('2d')!;
  function load(file: string, asset: string, targets: CanvasTexture[], paint: (image: HTMLImageElement) => void, folder = 'polyhaven') {
    const source = folder === 'polyhaven' ? 'polyHaven' : folder;
    const image = new Image(); images.push(image); pending++;
    for (const map of targets) map.userData[source] = { asset, state: 'loading' };
    image.onload = () => {
      if (!active) return;
      try {
        paint(image);
        for (const map of targets) { map.needsUpdate = true; map.userData[source].state = 'ready'; }
      } catch {
        for (const map of targets) map.userData[source].state = 'fallback';
      } finally { done(); }
    };
    image.onerror = () => { if (active) for (const map of targets) map.userData[source].state = 'fallback'; done(); };
    image.src = `${import.meta.env.BASE_URL}scenery/${folder}/${file}`;
  }
  for (const key of ['foliage', 'hangar', 'turf'] as const) {
    load(`${key}.webp`, key, [maps[key]], image => {
      const ctx = context(maps[key]); ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height); ctx.drawImage(image, 0, 0, ctx.canvas.width, ctx.canvas.height);
    }, 'airfield');
  }
  load('sky.jpg', 'kloppenheim_03_puresky', [maps.sky], image => context(maps.sky).drawImage(image, 0, 0, 1024, 512));
  load('grass.jpg', 'grass_ground', [maps.grass], image => {
    context(maps.grass).drawImage(image, 0, 0, 512, 512);
    maps.grass.repeat.set(4000 / 2.51, 4000 / 2.51);
  });
  load('asphalt.jpg', 'asphalt_02', [maps.runway], image => {
    const ctx = context(maps.runway); tiled(ctx, image, 18, 320, 3);
    ctx.fillStyle = 'rgba(0,0,0,.18)'; ctx.fillRect(0, 0, 256, 2048);
    runwayMarkings(ctx);
  });
  load('concrete.jpg', 'concrete_floor_01', [maps.concrete, maps.pad, maps.apron], image => {
    tiled(context(maps.concrete), image, 30, 22, 2);
    const ctx = context(maps.pad); tiled(ctx, image, 8, 8, 2); helipadMarkings(ctx);
    const apron = context(maps.apron); tiled(apron, image, 40, 44, 4); apronMarkings(apron);
  });
  return () => {
    active = false;
    for (const image of images) { image.onload = null; image.onerror = null; image.src = ''; }
  };
}
