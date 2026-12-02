import * as THREE from 'three';

/**
 * Tileable 3D noise volumes for raymarched clouds, generated once on the CPU at load.
 *
 *   R = Perlin-Worley  — soft billows with rounded, cauliflower-like cells (cloud shape)
 *   G = Worley FBM     — rounded domes with sharp seams (cauliflower lobes, pockets)
 *
 * Both channels tile seamlessly every `size` texels, so the shader can sample them at several
 * world scales with RepeatWrapping and never show a seam.
 */

// Lattice periods (cells per tile) for each noise layer; must divide evenly into the tile
const PERLIN_PERIOD = 4;
const PERLIN_OCTAVES = 4;
const WORLEY_PERIODS = [4, 8, 16];
const DETAIL_WORLEY_PERIODS = [8, 16, 32];
// Octave weights for the 3-layer Worley FBM (sum to 1)
const WORLEY_WEIGHTS = [0.625, 0.25, 0.125];
// Squared F1 distance is ~0..0.75 inside a cell; this stretches it so seams reach 0
const ROUNDED_DOME_SCALE = 1.6;

function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const wrap = (i, p) => ((i % p) + p) % p;
const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a, b, t) => a + (b - a) * t;

/** Tileable gradient-noise sampler with a fixed random gradient per lattice point. */
function makePerlin(rng, maxPeriod) {
  const count = maxPeriod * maxPeriod * maxPeriod;
  const grads = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    // Uniform random direction
    const z = rng() * 2 - 1;
    const a = rng() * Math.PI * 2;
    const r = Math.sqrt(1 - z * z);
    grads[i * 3] = r * Math.cos(a);
    grads[i * 3 + 1] = r * Math.sin(a);
    grads[i * 3 + 2] = z;
  }
  // x,y,z in lattice space; period = cells before repeating (≤ maxPeriod)
  return (x, y, z, period) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const zi = Math.floor(z);
    const xf = x - xi;
    const yf = y - yi;
    const zf = z - zi;
    const corner = (dx, dy, dz) => {
      const gx = wrap(xi + dx, period);
      const gy = wrap(yi + dy, period);
      const gz = wrap(zi + dz, period);
      const g = ((gz * maxPeriod + gy) * maxPeriod + gx) * 3;
      return grads[g] * (xf - dx) + grads[g + 1] * (yf - dy) + grads[g + 2] * (zf - dz);
    };
    const u = fade(xf);
    const v = fade(yf);
    const w = fade(zf);
    return lerp(
      lerp(lerp(corner(0, 0, 0), corner(1, 0, 0), u), lerp(corner(0, 1, 0), corner(1, 1, 0), u), v),
      lerp(lerp(corner(0, 0, 1), corner(1, 0, 1), u), lerp(corner(0, 1, 1), corner(1, 1, 1), u), v),
      w
    );
  };
}

/** One random feature point per cell of a `period`³ grid (in cell-local 0..1 coords). */
function makeWorleyPoints(rng, period) {
  const pts = new Float32Array(period * period * period * 3);
  for (let i = 0; i < pts.length; i++) pts[i] = rng();
  return pts;
}

/**
 * Inverted, tileable F1 Worley noise at normalised position (0..1 per tile) → 0..1, 1 = cell centre.
 * rounded = true uses squared distance: parabolic domes with sharp seams (cauliflower lobes)
 * instead of cones.
 */
function worley(pts, period, x, y, z, rounded = false) {
  const px = x * period;
  const py = y * period;
  const pz = z * period;
  const cx = Math.floor(px);
  const cy = Math.floor(py);
  const cz = Math.floor(pz);
  let minD2 = Infinity;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx;
        const ny = cy + dy;
        const nz = cz + dz;
        const idx = ((wrap(nz, period) * period + wrap(ny, period)) * period + wrap(nx, period)) * 3;
        const fx = nx + pts[idx] - px;
        const fy = ny + pts[idx + 1] - py;
        const fz = nz + pts[idx + 2] - pz;
        const d2 = fx * fx + fy * fy + fz * fz;
        if (d2 < minD2) minD2 = d2;
      }
    }
  }
  return 1 - Math.min(1, rounded ? minD2 * ROUNDED_DOME_SCALE : Math.sqrt(minD2));
}

const remap = (v, lo, hi, newLo, newHi) => newLo + ((v - lo) / (hi - lo)) * (newHi - newLo);
const clamp01 = (v) => Math.min(1, Math.max(0, v));

/**
 * Builds a size³ RG8 Data3DTexture (R = Perlin-Worley shape, G = Worley FBM detail).
 * 64³ ≈ 260k voxels, ~100–200 ms on a laptop.
 */
export function createCloudNoiseTexture3D({ size = 64, seed = 1 } = {}) {
  const rng = mulberry32(seed * 7919 + 17);
  const maxPerlinPeriod = PERLIN_PERIOD << (PERLIN_OCTAVES - 1);
  const perlin = makePerlin(rng, maxPerlinPeriod);
  const shapeWorley = WORLEY_PERIODS.map((p) => makeWorleyPoints(rng, p));
  const detailWorley = DETAIL_WORLEY_PERIODS.map((p) => makeWorleyPoints(rng, p));

  const data = new Uint8Array(size * size * size * 2);
  let o = 0;
  for (let z = 0; z < size; z++) {
    const nz = z / size;
    for (let y = 0; y < size; y++) {
      const ny = y / size;
      for (let x = 0; x < size; x++) {
        const nx = x / size;

        // Perlin FBM, -1..1 → 0..1
        let p = 0;
        let amp = 0.5;
        let period = PERLIN_PERIOD;
        for (let oct = 0; oct < PERLIN_OCTAVES; oct++) {
          p += amp * perlin(nx * period, ny * period, nz * period, period);
          amp *= 0.5;
          period *= 2;
        }
        p = clamp01(p * 0.9 + 0.5);

        let wShape = 0;
        let wDetail = 0;
        for (let i = 0; i < WORLEY_PERIODS.length; i++) {
          wShape += WORLEY_WEIGHTS[i] * worley(shapeWorley[i], WORLEY_PERIODS[i], nx, ny, nz);
          wDetail += WORLEY_WEIGHTS[i] * worley(detailWorley[i], DETAIL_WORLEY_PERIODS[i], nx, ny, nz, true);
        }

        // Perlin-Worley: Perlin's soft gradients, re-floored by Worley so billows stay rounded
        const pw = clamp01(remap(p, wShape - 1, 1, 0, 1));

        data[o++] = Math.round(pw * 255);
        data[o++] = Math.round(clamp01(wDetail) * 255);
      }
    }
  }

  const tex = new THREE.Data3DTexture(data, size, size, size);
  tex.format = THREE.RGFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}
