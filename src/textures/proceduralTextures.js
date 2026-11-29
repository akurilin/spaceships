import * as THREE from 'three';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Converts a grayscale height canvas into a crisp tangent-space Normal Map texture
 * using a 3x3 Sobel filter. Gives flat/curved surfaces rich beveled armor seams,
 * recessed vents, bolts, rivets, and rock crags!
 */
function heightCanvasToNormalTexture(heightCanvas, strength = 2.6, repeat = true) {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const hCtx = heightCanvas.getContext('2d');
  const src = hCtx.getImageData(0, 0, w, h).data;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const outCtx = outCanvas.getContext('2d');
  const outImg = outCtx.createImageData(w, h);
  const dst = outImg.data;

  const sample = (x, y) => {
    const wx = ((x % w) + w) % w;
    const wy = ((y % h) + h) % h;
    return src[(wy * w + wx) * 4] / 255.0;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dX = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dY = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dZ = 1.0;

      const invLen = 1.0 / Math.hypot(dX, dY, dZ);
      const nx = -dX * invLen;
      const ny = -dY * invLen;
      const nz = dZ * invLen;

      const idx = (y * w + x) * 4;
      dst[idx + 0] = Math.round((nx * 0.5 + 0.5) * 255);
      dst[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      dst[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      dst[idx + 3] = 255;
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  const tex = new THREE.CanvasTexture(outCanvas);
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Generates a full hyper-detailed PBR texture set for aerospace hulls & megastructures:
 * - map (albedo with layered armor plates, weathered grime, chipped bare metal edges, stencils)
 * - normalMap (deep panel seams, recessed vents, micro-rivets, bolt hatches, louvers)
 * - roughnessMap (satin paint vs shiny chipped steel vs matte exhaust soot)
 * - metalnessMap (painted dielectric vs exposed brushed titanium edges & grilles)
 * - emissiveMap (optional tiny window/bay light grids for kilometer-scale megastructures!)
 */
export function createHullPBRSet(options) {
  const {
    baseColor = '#d4d8db',
    accentColor = '#e03e1a',
    darkColor = '#252e36',
    stripeStyle = 'wing60',
    decalText = '',
    seed = 42,
    size = 1024,
    includeWindowLights = false,
    windowColor = '#ffcf6b',
    normalStrength = 2.8,
    // refined: ship-scale look — fewer/subtler plate patches, finer seams, soft weathering.
    // The default (busy patchwork) still suits kilometre-scale megastructures.
    refined = false
  } = options;

  // Detail budgets: [refined, megastructure]
  const PLATE_COUNT = refined ? 22 : 65;
  const PLATE_TONE = refined ? 0.4 : 1.0;
  const BARE_METAL_PLATE_CHANCE = refined ? 0.08 : 0.28;
  const VENT_COUNT = refined ? 7 : 28;
  const HATCH_COUNT = refined ? 14 : 40;
  const SEAM_WIDTH = refined ? 1.3 : 2.6;
  const SEAM_ALPHA = refined ? 0.42 : 0.68;
  const RIVET_SPACING = refined ? 34 : 22;

  const rng = mulberry32(seed);

  const albedoCanvas = document.createElement('canvas');
  const heightCanvas = document.createElement('canvas');
  const roughCanvas = document.createElement('canvas');
  const metalCanvas = document.createElement('canvas');
  const emissiveCanvas = includeWindowLights ? document.createElement('canvas') : null;

  [albedoCanvas, heightCanvas, roughCanvas, metalCanvas, emissiveCanvas].forEach((c) => {
    if (!c) return;
    c.width = size;
    c.height = size;
  });

  const aCtx = albedoCanvas.getContext('2d');
  const hCtx = heightCanvas.getContext('2d');
  const rCtx = roughCanvas.getContext('2d');
  const mCtx = metalCanvas.getContext('2d');
  const eCtx = emissiveCanvas ? emissiveCanvas.getContext('2d') : null;

  // Base fill
  aCtx.fillStyle = baseColor;
  aCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = 'rgb(148,148,148)';
  hCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = 'rgb(148,148,148)'; // ~0.58 satin paint roughness
  rCtx.fillRect(0, 0, size, size);
  mCtx.fillStyle = 'rgb(52,52,52)'; // ~0.20 painted metalness
  mCtx.fillRect(0, 0, size, size);
  if (eCtx) {
    eCtx.fillStyle = '#000000';
    eCtx.fillRect(0, 0, size, size);
  }

  // 1. Hierarchical interlocking aerospace armor plates (different heights & subtle tone shifts)
  const cells = 8;
  const cell = size / cells;
  for (let i = 0; i < PLATE_COUNT; i++) {
    const gx = Math.floor(rng() * 16) * (size / 16);
    const gy = Math.floor(rng() * 16) * (size / 16);
    const gw = (1 + Math.floor(rng() * 4)) * (size / 16);
    const gh = (1 + Math.floor(rng() * 3)) * (size / 16);

    const toneDelta = (rng() - 0.5) * 0.16 * PLATE_TONE;
    aCtx.fillStyle = toneDelta > 0 ? `rgba(255,255,255,${toneDelta})` : `rgba(8,14,20,${-toneDelta})`;
    aCtx.fillRect(gx, gy, gw, gh);

    const hVal = Math.round(125 + rng() * 68);
    hCtx.fillStyle = `rgb(${hVal},${hVal},${hVal})`;
    hCtx.fillRect(gx + 2, gy + 2, gw - 4, gh - 4);

    const rVal = Math.round(115 + rng() * 75);
    rCtx.fillStyle = `rgb(${rVal},${rVal},${rVal})`;
    rCtx.fillRect(gx, gy, gw, gh);

    if (rng() < BARE_METAL_PLATE_CHANCE) {
      // Exposed unpainted titanium/steel plate
      mCtx.fillStyle = 'rgb(205,205,205)';
      mCtx.fillRect(gx, gy, gw, gh);
      rCtx.fillStyle = 'rgb(88,88,88)';
      rCtx.fillRect(gx, gy, gw, gh);
    }
  }

  // 2. Signature Livery Paint Schemes
  if (stripeStyle === 'wing60') {
    aCtx.fillStyle = accentColor;
    aCtx.fillRect(0, size * 0.12, size, size * 0.14);
    aCtx.fillRect(0, size * 0.64, size, size * 0.085);
    aCtx.fillStyle = darkColor;
    aCtx.fillRect(0, size * 0.80, size, size * 0.20);
    aCtx.fillStyle = '#eef2f5';
    aCtx.fillRect(0, size * 0.275, size, size * 0.014);
    aCtx.fillRect(0, size * 0.785, size, size * 0.012);
  } else if (stripeStyle === 'wasp04') {
    aCtx.fillStyle = darkColor;
    const bands = 6;
    const step = size / bands;
    for (let i = 0; i < bands; i++) {
      aCtx.fillRect(i * step + step * 0.46, 0, step * 0.36, size);
    }
    aCtx.fillStyle = accentColor;
    aCtx.fillRect(0, size * 0.06, size, size * 0.024);
    aCtx.fillRect(0, size * 0.90, size, size * 0.024);
  } else if (stripeStyle === 'crescent77') {
    aCtx.fillStyle = darkColor;
    aCtx.fillRect(0, size * 0.03, size, size * 0.035);
    aCtx.fillRect(0, size * 0.90, size, size * 0.06);
    aCtx.fillStyle = accentColor;
    aCtx.fillRect(size * 0.06, size * 0.43, size * 0.88, size * 0.018);
  } else if (stripeStyle === 'industrial') {
    aCtx.fillStyle = darkColor;
    for (let y = 0; y < size; y += size / 8) {
      if (rng() > 0.48) aCtx.fillRect(0, y, size, size / 16);
    }
    // Bold industrial accent band + hazard chevrons
    aCtx.fillStyle = accentColor;
    aCtx.fillRect(0, size * 0.45, size, size * 0.06);
    aCtx.save();
    aCtx.beginPath();
    aCtx.rect(0, size * 0.45, size, size * 0.06);
    aCtx.clip();
    aCtx.fillStyle = '#12181c';
    for (let x = -size; x < size * 2; x += 44) {
      aCtx.beginPath();
      aCtx.moveTo(x, size * 0.45);
      aCtx.lineTo(x + 20, size * 0.45);
      aCtx.lineTo(x - 12, size * 0.52);
      aCtx.lineTo(x - 32, size * 0.52);
      aCtx.closePath();
      aCtx.fill();
    }
    aCtx.restore();
  }

  // 3. Recessed cooling louvers, intake grates & mechanical vents
  for (let i = 0; i < VENT_COUNT; i++) {
    const vx = Math.floor(rng() * 14 + 1) * (size / 16) + 6;
    const vy = Math.floor(rng() * 14 + 1) * (size / 16) + 6;
    const vw = 24 + rng() * 68;
    const vh = 14 + rng() * 34;

    // Dark recessed vent cavity
    aCtx.fillStyle = 'rgba(8, 12, 16, 0.72)';
    aCtx.fillRect(vx, vy, vw, vh);
    hCtx.fillStyle = 'rgb(28,28,28)';
    hCtx.fillRect(vx, vy, vw, vh);
    mCtx.fillStyle = 'rgb(210,210,210)';
    mCtx.fillRect(vx, vy, vw, vh);
    rCtx.fillStyle = 'rgb(95,95,95)';
    rCtx.fillRect(vx, vy, vw, vh);

    // Finned horizontal or vertical louver slats
    const slats = Math.max(3, Math.floor(vh / 6));
    for (let s = 0; s < slats; s++) {
      const sy = vy + (s + 0.3) * (vh / slats);
      aCtx.fillStyle = 'rgba(130, 145, 155, 0.35)';
      aCtx.fillRect(vx + 2, sy, vw - 4, 2);
      hCtx.fillStyle = 'rgb(165,165,165)';
      hCtx.fillRect(vx + 2, sy, vw - 4, 2.2);
    }
  }

  // 4. Crisp recessed panel seam trenches + micro-rivet lines + chipped metallic edge wear
  for (let i = 0; i <= cells; i++) {
    const p = i * cell;

    // Deep dark AO groove in albedo & height
    aCtx.strokeStyle = `rgba(8, 13, 18, ${SEAM_ALPHA})`;
    aCtx.lineWidth = SEAM_WIDTH;
    aCtx.beginPath();
    aCtx.moveTo(p, 0);
    aCtx.lineTo(p, size);
    aCtx.moveTo(0, p);
    aCtx.lineTo(size, p);
    aCtx.stroke();

    hCtx.strokeStyle = 'rgb(22,22,22)';
    hCtx.lineWidth = SEAM_WIDTH * 1.25;
    hCtx.beginPath();
    hCtx.moveTo(p, 0);
    hCtx.lineTo(p, size);
    hCtx.moveTo(0, p);
    hCtx.lineTo(size, p);
    hCtx.stroke();

    // Subtle bare-metal chipped edge highlight along seams
    aCtx.strokeStyle = 'rgba(220, 232, 238, 0.22)';
    aCtx.lineWidth = 1.2;
    aCtx.beginPath();
    aCtx.moveTo(p + 2.2, 0);
    aCtx.lineTo(p + 2.2, size);
    aCtx.moveTo(0, p + 2.2);
    aCtx.lineTo(size, p + 2.2);
    aCtx.stroke();

    mCtx.strokeStyle = 'rgb(230,230,230)';
    mCtx.lineWidth = 2.0;
    mCtx.beginPath();
    mCtx.moveTo(p + 2, 0);
    mCtx.lineTo(p + 2, size);
    mCtx.moveTo(0, p + 2);
    mCtx.lineTo(size, p + 2);
    mCtx.stroke();

    // Rivet rows alongside primary seams
    for (let r = 10; r < size; r += RIVET_SPACING) {
      hCtx.fillStyle = 'rgb(220,220,220)';
      hCtx.fillRect(p + 6, r, 2.5, 2.5);
      hCtx.fillRect(r, p + 6, 2.5, 2.5);
      aCtx.fillStyle = 'rgba(15, 20, 26, 0.35)';
      aCtx.fillRect(p + 6, r, 2.5, 2.5);
      aCtx.fillRect(r, p + 6, 2.5, 2.5);
    }
  }

  // 5. Sub-panel bolted hatches & inspection plates
  for (let i = 0; i < HATCH_COUNT; i++) {
    const hx = Math.floor(rng() * 16) * (size / 16) + 8;
    const hy = Math.floor(rng() * 16) * (size / 16) + 8;
    const hw = 18 + rng() * 88;
    const hh = 16 + rng() * 68;

    hCtx.strokeStyle = 'rgb(30,30,30)';
    hCtx.lineWidth = 2.4;
    hCtx.strokeRect(hx, hy, hw, hh);
    aCtx.strokeStyle = 'rgba(10,16,22,0.55)';
    aCtx.lineWidth = 1.8;
    aCtx.strokeRect(hx, hy, hw, hh);

    // 4 corner fasteners
    const corners = [
      [hx + 4, hy + 4],
      [hx + hw - 6, hy + 4],
      [hx + 4, hy + hh - 6],
      [hx + hw - 6, hy + hh - 6]
    ];
    for (const [cx, cy] of corners) {
      hCtx.fillStyle = 'rgb(235,235,235)';
      hCtx.fillRect(cx, cy, 2.5, 2.5);
    }
  }

  // 6. Grime streaks, oil leaks, battle pitting & brushed metal scratches
  for (let i = 0; i < 240; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 16 + rng() * 95;
    const thickness = 1.2 + rng() * 4.2;

    const grad = aCtx.createLinearGradient(x, y, x + len, y);
    grad.addColorStop(0, 'rgba(14, 18, 22, 0.34)');
    grad.addColorStop(1, 'rgba(14, 18, 22, 0)');
    aCtx.fillStyle = grad;
    aCtx.fillRect(x, y, len, thickness);

    // Grime raises roughness (more matte)
    rCtx.fillStyle = 'rgba(235,235,235,0.35)';
    rCtx.fillRect(x, y, len * 0.7, thickness);
  }

  // Paint chipping & micro impact craters (signature Pascal Blanché weathered look!)
  for (let i = 0; i < 420; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rx = 1.2 + rng() * 4.5;
    const ry = 1.0 + rng() * 3.0;
    const isBareMetal = rng() > 0.42;
    aCtx.fillStyle = isBareMetal ? 'rgba(185, 198, 206, 0.42)' : 'rgba(16, 20, 24, 0.45)';
    aCtx.fillRect(x, y, rx, ry);
    if (isBareMetal) {
      mCtx.fillStyle = 'rgb(235,235,235)';
      mCtx.fillRect(x, y, rx, ry);
      rCtx.fillStyle = 'rgb(65,65,65)';
      rCtx.fillRect(x, y, rx, ry);
      hCtx.fillStyle = 'rgb(95,95,95)';
      hCtx.fillRect(x, y, rx, ry);
    }
  }

  // 6b. Ship-scale weathering: broad soft paint fading + soot blooms + vertical runoff streaks,
  // so large panels have tonal variation instead of reading as flat plastic
  if (refined) {
    for (let i = 0; i < 70; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const rad = 30 + rng() * 160;
      const dark = rng() > 0.35;
      const g = aCtx.createRadialGradient(x, y, 0, x, y, rad);
      g.addColorStop(0, dark ? `rgba(20, 18, 16, ${0.05 + rng() * 0.1})` : `rgba(255, 250, 240, ${0.03 + rng() * 0.05})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      aCtx.fillStyle = g;
      aCtx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    for (let i = 0; i < 90; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const len = 30 + rng() * 140;
      const g = aCtx.createLinearGradient(x, y, x, y + len);
      g.addColorStop(0, `rgba(18, 16, 14, ${0.08 + rng() * 0.14})`);
      g.addColorStop(1, 'rgba(18, 16, 14, 0)');
      aCtx.fillStyle = g;
      aCtx.fillRect(x, y, 1 + rng() * 2.5, len);
    }
  }

  // 7. Tiny megastructure habitat & bay window clusters (sells kilometer-scale realism!)
  if (eCtx) {
    for (let i = 0; i < 46; i++) {
      const wx = Math.floor(rng() * 32) * (size / 32) + 4;
      const wy = Math.floor(rng() * 32) * (size / 32) + 4;
      const cols = 2 + Math.floor(rng() * 6);
      const rows = 1 + Math.floor(rng() * 3);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (rng() > 0.28) {
            const px = wx + c * 6;
            const py = wy + r * 6;
            eCtx.fillStyle = rng() > 0.18 ? windowColor : '#94f2ff';
            eCtx.fillRect(px, py, 3.2, 2.2);
            aCtx.fillStyle = '#fff3cf';
            aCtx.fillRect(px, py, 3.2, 2.2);
          }
        }
      }
    }
  }

  // 8. Optional crisp aerospace stencil markings
  if (decalText) {
    aCtx.save();
    aCtx.font = `900 ${Math.floor(size * 0.19)}px "Chakra Petch", "Arial Black", sans-serif`;
    aCtx.textAlign = 'center';
    aCtx.textBaseline = 'middle';
    aCtx.fillStyle = stripeStyle === 'crescent77' ? 'rgba(235, 244, 240, 0.78)' : 'rgba(18, 24, 30, 0.88)';
    aCtx.fillText(decalText, size * 0.5, size * 0.46);
    aCtx.restore();
  }

  const wrapTex = (canvas, isColor) => {
    const tex = new THREE.CanvasTexture(canvas);
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 8;
    return tex;
  };

  return {
    map: wrapTex(albedoCanvas, true),
    normalMap: heightCanvasToNormalTexture(heightCanvas, normalStrength, true),
    roughnessMap: wrapTex(roughCanvas, false),
    metalnessMap: wrapTex(metalCanvas, false),
    emissiveMap: emissiveCanvas ? wrapTex(emissiveCanvas, true) : null
  };
}

/**
 * Generates a dedicated decal wing PBR set (e.g., bold weathered "60" on Wing-60's wing).
 */
export function createWingDecalPBR({
  baseColor = '#dadfe2',
  stripeColor = '#e63e1c',
  tipColor = '#242e38',
  number = '60',
  numberColor = '#14191e',
  size = 512
}) {
  const rng = mulberry32(number.charCodeAt(0) * 131);
  const aCan = document.createElement('canvas');
  const hCan = document.createElement('canvas');
  aCan.width = hCan.width = size;
  aCan.height = hCan.height = size;
  const ctx = aCan.getContext('2d');
  const hCtx = hCan.getContext('2d');

  ctx.fillStyle = baseColor;
  ctx.fillRect(0, 0, size, size);
  hCtx.fillStyle = 'rgb(148,148,148)';
  hCtx.fillRect(0, 0, size, size);

  ctx.fillStyle = stripeColor;
  ctx.fillRect(0, size * 0.52, size, size * 0.22);
  ctx.fillRect(0, size * 0.05, size, size * 0.08);
  ctx.fillStyle = tipColor;
  ctx.fillRect(0, size * 0.82, size, size * 0.18);

  // Panel trenches + rivets
  for (let i = 1; i < 8; i++) {
    const p = (i * size) / 8;
    ctx.strokeStyle = 'rgba(10, 15, 20, 0.58)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();

    hCtx.strokeStyle = 'rgb(28,28,28)';
    hCtx.lineWidth = 2.6;
    hCtx.beginPath();
    hCtx.moveTo(0, p);
    hCtx.lineTo(size, p);
    hCtx.moveTo(p, 0);
    hCtx.lineTo(p, size);
    hCtx.stroke();
  }

  // Bold weathered military stencil number
  ctx.save();
  ctx.translate(size * 0.5, size * 0.31);
  ctx.font = `900 ${Math.floor(size * 0.34)}px "Chakra Petch", "Impact", "Arial Black", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = numberColor;
  ctx.fillText(number, 0, 0);
  ctx.fillStyle = stripeColor;
  ctx.fillRect(-size * 0.24, size * 0.17, size * 0.48, 8);
  ctx.restore();

  // Weathering scratches & paint chips
  for (let i = 0; i < 240; i++) {
    const x = rng() * size;
    const y = rng() * size;
    ctx.fillStyle = rng() > 0.48 ? 'rgba(18,22,26,0.28)' : 'rgba(255,255,255,0.22)';
    ctx.fillRect(x, y, 2 + rng() * 16, 1.5 + rng() * 2.2);
  }

  const map = new THREE.CanvasTexture(aCan);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  return {
    map,
    normalMap: heightCanvasToNormalTexture(hCan, 2.4, false)
  };
}

/**
 * Generates photorealistic asteroid rock PBR maps (cratered mineral strata + sharp rock normal map + roughness).
 */
export function createAsteroidPBRTextures(seed = 505) {
  const size = 512;
  const rng = mulberry32(seed);

  const aCan = document.createElement('canvas');
  const hCan = document.createElement('canvas');
  const rCan = document.createElement('canvas');
  aCan.width = hCan.width = rCan.width = size;
  aCan.height = hCan.height = rCan.height = size;

  const aCtx = aCan.getContext('2d');
  const hCtx = hCan.getContext('2d');
  const rCtx = rCan.getContext('2d');

  // Mid-tone silicate rock base (tinted per sector via material.color!)
  aCtx.fillStyle = '#9aa0a3';
  aCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = 'rgb(128,128,128)';
  hCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = 'rgb(215,215,215)';
  rCtx.fillRect(0, 0, size, size);

  // Layered geological strata & mineral veins
  for (let i = 0; i < 160; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 10 + rng() * 64;
    const dark = rng() > 0.48;
    const grad = aCtx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, dark ? 'rgba(28,32,36,0.28)' : 'rgba(235,238,240,0.24)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    aCtx.fillStyle = grad;
    aCtx.beginPath();
    aCtx.arc(x, y, r, 0, Math.PI * 2);
    aCtx.fill();

    const hGrad = hCtx.createRadialGradient(x, y, 0, x, y, r);
    hGrad.addColorStop(0, dark ? 'rgba(30,30,30,0.34)' : 'rgba(240,240,240,0.32)');
    hGrad.addColorStop(1, 'rgba(128,128,128,0)');
    hCtx.fillStyle = hGrad;
    hCtx.beginPath();
    hCtx.arc(x, y, r, 0, Math.PI * 2);
    hCtx.fill();
  }

  // Sharp rocky fracture fissures
  for (let i = 0; i < 75; i++) {
    let x = rng() * size;
    let y = rng() * size;
    aCtx.strokeStyle = 'rgba(16, 20, 22, 0.45)';
    aCtx.lineWidth = 1.2 + rng() * 1.8;
    hCtx.strokeStyle = 'rgba(15, 15, 15, 0.72)';
    hCtx.lineWidth = 1.8 + rng() * 2.2;
    aCtx.beginPath();
    hCtx.beginPath();
    aCtx.moveTo(x, y);
    hCtx.moveTo(x, y);
    const segs = 3 + Math.floor(rng() * 5);
    for (let s = 0; s < segs; s++) {
      x += (rng() - 0.5) * 44;
      y += (rng() - 0.5) * 44;
      aCtx.lineTo(x, y);
      hCtx.lineTo(x, y);
    }
    aCtx.stroke();
    hCtx.stroke();
  }

  // Impact micro-craters with raised bright rims & sunken floors
  for (let i = 0; i < 110; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 3 + Math.pow(rng(), 2.1) * 28;

    // Raised ejecta rim in height
    hCtx.strokeStyle = 'rgba(235,235,235,0.65)';
    hCtx.lineWidth = Math.max(1.5, r * 0.22);
    hCtx.beginPath();
    hCtx.arc(x, y, r, 0, Math.PI * 2);
    hCtx.stroke();

    // Sunken crater bowl
    const bowl = hCtx.createRadialGradient(x, y, 0, x, y, r * 0.9);
    bowl.addColorStop(0, 'rgba(20,20,20,0.82)');
    bowl.addColorStop(0.75, 'rgba(65,65,65,0.45)');
    bowl.addColorStop(1, 'rgba(128,128,128,0)');
    hCtx.fillStyle = bowl;
    hCtx.beginPath();
    hCtx.arc(x, y, r * 0.9, 0, Math.PI * 2);
    hCtx.fill();

    // Darkened crater floor + dusty sheen variation
    aCtx.fillStyle = 'rgba(18, 22, 24, 0.28)';
    aCtx.beginPath();
    aCtx.arc(x, y, r * 0.85, 0, Math.PI * 2);
    aCtx.fill();

    // Exposed rocky quartz glint in roughness map
    if (rng() > 0.65) {
      rCtx.fillStyle = 'rgb(120,120,120)';
      rCtx.beginPath();
      rCtx.arc(x, y, r * 0.45, 0, Math.PI * 2);
      rCtx.fill();
    }
  }

  // Fine rock grain speckle
  for (let i = 0; i < 2400; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const v = rng() > 0.5 ? 225 : 35;
    hCtx.fillStyle = `rgba(${v},${v},${v},0.28)`;
    hCtx.fillRect(x, y, 2, 2);
    aCtx.fillStyle = `rgba(${v},${v},${v},0.16)`;
    aCtx.fillRect(x, y, 2, 2);
  }

  const wrap = (can, isColor) => {
    const t = new THREE.CanvasTexture(can);
    if (isColor) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    return t;
  };

  return {
    map: wrap(aCan, true),
    normalMap: heightCanvasToNormalTexture(hCan, 3.8, true),
    roughnessMap: wrap(rCan, false)
  };
}

/**
 * Generates a soft painterly nebula puff sprite for volumetric 3D space clouds.
 */
export function createNebulaCloudTexture(seed = 101) {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const rng = mulberry32(seed);

  ctx.clearRect(0, 0, size, size);

  for (let i = 0; i < 24; i++) {
    const angle = rng() * Math.PI * 2;
    const dist = rng() * size * 0.22;
    const cx = size * 0.5 + Math.cos(angle) * dist;
    const cy = size * 0.5 + Math.sin(angle) * dist;
    const r = size * (0.16 + rng() * 0.26);

    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    const alpha = 0.08 + rng() * 0.11;
    grad.addColorStop(0, `rgba(255, 255, 255, ${alpha})`);
    grad.addColorStop(0.5, `rgba(255, 255, 255, ${alpha * 0.45})`);
    grad.addColorStop(1, 'rgba(255, 255, 255, 0)');

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.globalCompositeOperation = 'destination-in';
  const mask = ctx.createRadialGradient(size / 2, size / 2, size * 0.08, size / 2, size / 2, size * 0.49);
  mask.addColorStop(0, 'rgba(255,255,255,1)');
  mask.addColorStop(0.65, 'rgba(255,255,255,0.65)');
  mask.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, size, size);
  ctx.globalCompositeOperation = 'source-over';

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Generates a high-detail painterly cratered & banded planet / moon surface texture.
 */
export function createPlanetTexture(baseHex, secondaryHex, seed = 7) {
  const w = 1024;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const rng = mulberry32(seed);

  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, secondaryHex);
  grad.addColorStop(0.28, baseHex);
  grad.addColorStop(0.52, baseHex);
  grad.addColorStop(0.85, secondaryHex);
  grad.addColorStop(1, secondaryHex);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  for (let i = 0; i < 160; i++) {
    const y = rng() * h;
    const bandH = 5 + rng() * 30;
    ctx.fillStyle = rng() > 0.5 ? 'rgba(255, 250, 225, 0.07)' : 'rgba(10, 18, 22, 0.09)';
    ctx.fillRect(0, y, w, bandH);
  }

  for (let i = 0; i < 42; i++) {
    const x = rng() * w;
    const y = rng() * h;
    const rx = 25 + rng() * 115;
    const ry = 15 + rng() * 68;
    const g = ctx.createRadialGradient(x, y, rx * 0.1, x, y, rx);
    g.addColorStop(0, 'rgba(12, 22, 26, 0.28)');
    g.addColorStop(0.7, 'rgba(12, 22, 26, 0.08)');
    g.addColorStop(1, 'rgba(12, 22, 26, 0)');
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, ry / rx);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  for (let i = 0; i < 95; i++) {
    const x = rng() * w;
    const y = 24 + rng() * (h - 48);
    const r = 3.5 + Math.pow(rng(), 2.2) * 48;

    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(15, 22, 24, 0.24)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(x - r * 0.1, y - r * 0.1, r * 0.92, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 250, 215, 0.26)';
    ctx.lineWidth = Math.max(1.2, r * 0.11);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Generates a soft glowing radial spark/flare texture for stars, beacons, and dust motes.
 */
export function createGlowSpriteTexture(crossGlint = false) {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const c = size / 2;

  const grad = ctx.createRadialGradient(c, c, 0, c, c, c);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.2, 'rgba(255,255,255,0.75)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.16)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  if (crossGlint) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let angle of [0, Math.PI / 2]) {
      ctx.save();
      ctx.translate(c, c);
      ctx.rotate(angle);
      const flare = ctx.createLinearGradient(-c, 0, c, 0);
      flare.addColorStop(0, 'rgba(255,255,255,0)');
      flare.addColorStop(0.45, 'rgba(255,255,255,0.55)');
      flare.addColorStop(0.5, 'rgba(255,255,255,0.95)');
      flare.addColorStop(0.55, 'rgba(255,255,255,0.55)');
      flare.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = flare;
      ctx.fillRect(-c, -1.6, size, 3.2);
      ctx.restore();
    }
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
