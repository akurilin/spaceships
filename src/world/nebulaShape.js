import * as THREE from 'three';

/**
 * Macro shape of a volumetric cloud bank: a seeded cluster of soft blobs smooth-unioned into a
 * towering cumulus wall, baked once into a low-res signed-distance volume.
 *
 *            ▄▄██▄          ▄█▄
 *       ▄▄██████████▄  ▄▄██████▄▄        ← towers & billowing tops
 *    ▄███████████████████████████████▄
 *   ████████  base ridge  █████████████  ← long flattened base
 *     ▀▀▀█▀▀▀▀▀▀▀▀▀█▀▀▀▀▀▀▀▀▀▀▀▀█▀▀▀▀
 *        ●      ●        ●              ← small front billows reaching toward the spawn
 *
 * The same SDF grid is sampled on the GPU (trilinear R8 Data3DTexture, used for empty-space
 * skipping & the overall silhouette) and on the CPU (how deep the ship is inside the cloud).
 */

// Signed distances are stored in 8 bits over ±SDF_RANGE world units (≈12 u per step at 1,500)
export const SDF_RANGE = 1500;
// Smooth-union blend radius between neighbouring blobs (bigger = gooier joins)
const BLOB_BLEND = 420;
// Target voxel edge length of the baked grid (world units)
const VOXEL_SIZE = 90;
const MAX_GRID_DIM = 128;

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

/** Polynomial smooth minimum (iq), k = blend radius in world units. */
function smin(a, b, k) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/**
 * Lays out blobs inside the box. Positions are local to the box centre; each blob is an
 * ellipsoid (rx, ry, rz) so the base can be flattened and towers stretched.
 */
function layoutBlobs(halfSize, seed) {
  const rng = mulberry32(seed * 4241 + 3);
  const [hx, hy, hz] = halfSize;
  const blobs = [];
  const add = (x, y, z, rx, ry, rz) => blobs.push({ x, y, z, rx, ry, rz });

  // 1. Long flattened base ridge across the whole width, slightly bowed toward the player
  const BASE_COUNT = 9;
  for (let i = 0; i < BASE_COUNT; i++) {
    const t = i / (BASE_COUNT - 1) - 0.5;
    const r = 1300 + rng() * 600;
    add(
      t * hx * 1.1 + (rng() - 0.5) * 400,
      -hy * 0.45 + (rng() - 0.5) * 300,
      (rng() - 0.5) * hz * 0.5 + Math.abs(t) * hz * 0.35,
      r * 1.25,
      r * 0.7,
      r
    );
  }

  // 2. Towers rising out of the base; the tallest sits right of centre, nearest the sun
  const TOWER_COUNT = 7;
  for (let i = 0; i < TOWER_COUNT; i++) {
    const t = i / (TOWER_COUNT - 1) - 0.5;
    const hero = i === 4;
    const r = hero ? 1350 : 750 + rng() * 450;
    add(
      t * hx * 1.1 + (rng() - 0.5) * 500,
      hero ? hy * 0.2 : -hy * 0.15 + rng() * hy * 0.35,
      (rng() - 0.5) * hz * 0.6,
      r,
      r * (hero ? 1.45 : 1.15),
      r
    );
    // Billowing cap on each tower
    const capR = r * (0.55 + rng() * 0.2);
    add(
      t * hx * 1.1 + (rng() - 0.5) * 600,
      (hero ? hy * 0.55 : hy * 0.1 + rng() * hy * 0.3),
      (rng() - 0.5) * hz * 0.5,
      capR * 1.2,
      capR,
      capR * 1.1
    );
  }

  // 3. Smaller billows bulging out of the front face toward the spawn (+z side)
  const FRONT_COUNT = 10;
  for (let i = 0; i < FRONT_COUNT; i++) {
    const t = i / (FRONT_COUNT - 1) - 0.5;
    const r = 420 + rng() * 380;
    add(
      t * hx * 1.2 + (rng() - 0.5) * 500,
      -hy * 0.35 + rng() * hy * 0.7,
      hz * 0.42 + rng() * hz * 0.18,
      r * 1.1,
      r * 0.9,
      r
    );
  }

  return blobs;
}

/** Signed distance (world units) from a box-local point to the smooth union of all blobs. */
function blobSdf(blobs, x, y, z) {
  let d = Infinity;
  for (const b of blobs) {
    // Ellipsoid distance approximation: scale space to a unit sphere, rescale by min radius
    const ex = (x - b.x) / b.rx;
    const ey = (y - b.y) / b.ry;
    const ez = (z - b.z) / b.rz;
    const k = Math.sqrt(ex * ex + ey * ey + ez * ez);
    const di = (k - 1) * Math.min(b.rx, b.ry, b.rz);
    d = d === Infinity ? di : smin(d, di, BLOB_BLEND);
  }
  return d;
}

/**
 * Bakes the blob SDF over the box into an R8 3D texture (+ keeps the bytes for CPU lookups).
 * @returns {{ texture: THREE.Data3DTexture, sampleSdf: (x:number,y:number,z:number)=>number, dims:number[] }}
 *          sampleSdf takes a box-local position (world units from the box centre).
 */
export function bakeNebulaShape({ halfSize, seed = 1 }) {
  const blobs = layoutBlobs(halfSize, seed);
  const dims = halfSize.map((h) => Math.min(MAX_GRID_DIM, Math.max(8, Math.round((h * 2) / VOXEL_SIZE))));
  const [nx, ny, nz] = dims;
  const data = new Uint8Array(nx * ny * nz);

  let o = 0;
  for (let k = 0; k < nz; k++) {
    // Texel centres span the box exactly like GPU texture coordinates (0.5/n … 1-0.5/n)
    const z = ((k + 0.5) / nz - 0.5) * 2 * halfSize[2];
    for (let j = 0; j < ny; j++) {
      const y = ((j + 0.5) / ny - 0.5) * 2 * halfSize[1];
      for (let i = 0; i < nx; i++) {
        const x = ((i + 0.5) / nx - 0.5) * 2 * halfSize[0];
        let d = blobSdf(blobs, x, y, z);
        // Fade the field to "outside" at the box walls so nothing is cut flat by the bounds
        const wall = Math.min(halfSize[0] - Math.abs(x), halfSize[1] - Math.abs(y), halfSize[2] - Math.abs(z));
        d = Math.max(d, -wall);
        const n = THREE.MathUtils.clamp(d / SDF_RANGE, -1, 1) * 0.5 + 0.5;
        data[o++] = Math.round(n * 255);
      }
    }
  }

  const texture = new THREE.Data3DTexture(data, nx, ny, nz);
  texture.format = THREE.RedFormat;
  texture.type = THREE.UnsignedByteType;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.wrapR = THREE.ClampToEdgeWrapping;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;

  const texel = (i, j, k) => data[(k * ny + j) * nx + i] / 255;
  /** Trilinear CPU lookup mirroring the GPU sampler; outside the box returns +SDF_RANGE. */
  const sampleSdf = (x, y, z) => {
    const u = (x / (2 * halfSize[0]) + 0.5) * nx - 0.5;
    const v = (y / (2 * halfSize[1]) + 0.5) * ny - 0.5;
    const w = (z / (2 * halfSize[2]) + 0.5) * nz - 0.5;
    if (u < -0.5 || v < -0.5 || w < -0.5 || u > nx - 0.5 || v > ny - 0.5 || w > nz - 0.5) return SDF_RANGE;
    const i0 = THREE.MathUtils.clamp(Math.floor(u), 0, nx - 1);
    const j0 = THREE.MathUtils.clamp(Math.floor(v), 0, ny - 1);
    const k0 = THREE.MathUtils.clamp(Math.floor(w), 0, nz - 1);
    const i1 = Math.min(i0 + 1, nx - 1);
    const j1 = Math.min(j0 + 1, ny - 1);
    const k1 = Math.min(k0 + 1, nz - 1);
    const fu = THREE.MathUtils.clamp(u - i0, 0, 1);
    const fv = THREE.MathUtils.clamp(v - j0, 0, 1);
    const fw = THREE.MathUtils.clamp(w - k0, 0, 1);
    const l = THREE.MathUtils.lerp;
    const n = l(
      l(l(texel(i0, j0, k0), texel(i1, j0, k0), fu), l(texel(i0, j1, k0), texel(i1, j1, k0), fu), fv),
      l(l(texel(i0, j0, k1), texel(i1, j0, k1), fu), l(texel(i0, j1, k1), texel(i1, j1, k1), fu), fv),
      fw
    );
    return (n * 2 - 1) * SDF_RANGE;
  };

  return { texture, sampleSdf, dims };
}
