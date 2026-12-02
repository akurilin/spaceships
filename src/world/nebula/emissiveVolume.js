import * as THREE from 'three';
import { NebulaVolume } from './marchCommon.js';

/*
 * Technique "emissive": a glowing emission nebula (think Orion / Carina) lit from inside.
 *
 *          ░▒▓ filaments ▓▒░
 *       ▒▓   ┌ cavity ┐   ▓▒      gas  = ridged FBM in a hollow shell → glowing filaments
 *       ▓    │   ✺    │    ▓      dust = soft FBM lanes that only absorb (dark silhouettes)
 *       ▒▓   └────────┘   ▓▒      colour by distance to the star: white-hot → rose → violet
 *          ░▒▓▓▓▓▓▓▓▓▓▒░
 *
 * Emission + absorption only (no scattering/light march): the gas IS the light source, which
 * is cheap and reads completely differently from the lit cloud techniques.
 */

// Tile sizes (u) of the gas filaments and the dust lanes
const FILAMENT_SCALE = 1900;
const DUST_SCALE = 2600;
// Shell radii as fractions of the nebula radius: inner cavity edge, outer fade start
const CAVITY_RADIUS = 0.18;
const OUTER_FADE_START = 0.7;
// How far the domain warp displaces lookups (fraction of the radius): big enough that the nebula
// reads as torn lobes rather than a ball
const BOUNDARY_WARP = 0.6;
// Tile size (u) of the warp field, and the finer second warp's strength relative to the first
const WARP_SCALE = 2600;
const FINE_WARP = 0.3;
// Furthest any envelope lobe reaches from the centre (fraction of the radius; see LOBE_* below)
const LOBE_EXTENT = 1.15;

const TECHNIQUE_GLSL = /* glsl */ `
  uniform sampler3D uNoise;
  uniform vec3 uStarPos;
  uniform vec3 uHotCol;
  uniform vec3 uWarmCol;
  uniform vec3 uCoolCol;
  uniform vec3 uStarCol;
  uniform float uRadius;
  uniform float uEmission;
  uniform float uAbsorption;
  uniform float uGlowStrength;

  const float BOUNDARY_WARP = ${BOUNDARY_WARP.toFixed(2)};
  // Envelope = union of offset ellipsoid lobes (centre, radii; fractions of uRadius): a core
  // with asymmetric wings, so the silhouette is a distinct torn shape rather than a ball
  const int LOBE_COUNT = 4;
  const vec3 LOBE_CENTER[LOBE_COUNT] = vec3[](
    vec3(0.0), vec3(0.55, 0.25, -0.1), vec3(-0.6, -0.2, 0.15), vec3(0.1, -0.45, 0.2));
  const vec3 LOBE_RADII[LOBE_COUNT] = vec3[](
    vec3(0.7, 0.5, 0.6), vec3(0.5, 0.32, 0.4), vec3(0.55, 0.28, 0.4), vec3(0.28, 0.4, 0.3));
  // Smallest lobe radius: bounds how far "r" can over-state the true gap when skipping
  const float MIN_LOBE_RADIUS = 0.28;
  const float SKIP_FRACTION = 0.5;
  const float FINE_WARP = ${FINE_WARP.toFixed(2)};

  // < 1 inside the envelope; roughly "how many lobe radii away" outside it
  float envelope(vec3 q) {
    float r = 1e9;
    for (int i = 0; i < LOBE_COUNT; i++) r = min(r, length((q - LOBE_CENTER[i]) / LOBE_RADII[i]));
    return r;
  }

  const mat3 OCTAVE_ROT = mat3(0.8, 0.6, 0.0, -0.48, 0.64, 0.6, 0.36, -0.48, 0.8);

  // Ridged FBM: sharp bright creases where the noise crosses its midpoint → filaments
  float ridged(vec3 p) {
    float f = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) {
      float n = 1.0 - abs(texture(uNoise, p).r * 2.0 - 1.0);
      f += a * n * n;
      p = OCTAVE_ROT * p * 2.03;
      a *= 0.5;
    }
    return f / 0.97;
  }

  float fbm3(vec3 p) {
    float f = 0.0;
    float a = 0.5;
    for (int i = 0; i < 3; i++) {
      f += a * texture(uNoise, p).r;
      p = OCTAVE_ROT * p * 2.03;
      a *= 0.5;
    }
    return f / 0.875;
  }

  vec4 marchVolume(vec3 ro, vec3 rd, float tStart, float tEnd, float sceneDist, float jitter) {
    vec4 acc = vec4(0.0, 0.0, 0.0, 1.0);
    float starT = 1.0;
    float tStar = dot(uStarPos - ro, rd);
    if (tStart < tEnd) {
      float t = tStart + stepSize(tStart) * jitter;
      for (int i = 0; i < MAX_STEPS; i++) {
        if (t >= tEnd || acc.a < 0.01) break;
        float dt = min(stepSize(t), tEnd - t);
        vec3 p = ro + rd * t;
        // Domain warp: displace the lookup point by low-frequency noise so the boundary and the
        // filaments swirl into torn lobes and tendrils instead of a ball (iq's warped FBM)
        vec3 wq = p / ${WARP_SCALE.toFixed(1)};
        vec3 pw = p + (vec3(texture(uNoise, wq + 0.3).r, texture(uNoise, wq.yzx + 1.7).r,
                            texture(uNoise, wq.zxy + 4.1).r) - 0.5) * uRadius * BOUNDARY_WARP;
        // Second, finer warp of the already-warped point → tendrils curl off the lobes
        vec3 wq2 = pw / ${(WARP_SCALE * 0.45).toFixed(1)};
        pw += (vec3(texture(uNoise, wq2 + 2.2).r, texture(uNoise, wq2.zxy + 5.3).r,
                    texture(uNoise, wq2.yzx + 0.9).r) - 0.5) * uRadius * BOUNDARY_WARP * FINE_WARP;
        float r = envelope(pw / uRadius);
        float ds = length(p - uStarPos) / uRadius;
        if (r < 1.0) {
          // Hollow carved around the star by its wind: the brightest gas is the cavity's rim
          float shell = (1.0 - smoothstep(${OUTER_FADE_START.toFixed(2)}, 1.0, r)) *
                        smoothstep(${CAVITY_RADIUS.toFixed(2)}, ${(CAVITY_RADIUS + 0.2).toFixed(2)}, ds);
          float gas = shell * smoothstep(0.25, 0.7, ridged(pw / ${FILAMENT_SCALE.toFixed(1)}));
          // Dark dust lanes cutting across the glow (absorb only)
          float dust = (1.0 - smoothstep(0.6, 1.0, r)) * smoothstep(0.55, 0.75, fbm3(pw.yzx / ${DUST_SCALE.toFixed(1)} + 2.7))
                       * smoothstep(${CAVITY_RADIUS.toFixed(2)} + 0.1, ${CAVITY_RADIUS.toFixed(2)} + 0.3, ds); // keep the core clear

          vec3 col = mix(uHotCol, uWarmCol, smoothstep(0.0, 0.4, ds));
          col = mix(col, uCoolCol, smoothstep(0.35, 0.9, ds));
          // Gas near the star is ionised brightest
          float energy = 0.3 + 1.0 / (1.0 + 14.0 * ds * ds);

          float sigma = (gas * 0.3 + dust) * uAbsorption;
          float stepT = exp(-sigma * dt);
          acc.rgb += acc.a * col * gas * energy * uEmission * dt;
          acc.a *= stepT;
        }
        if (t < tStar) starT = acc.a;
        // Empty-space skip: outside the envelope, jump half the apparent gap (the warp field is
        // low-frequency, so it can't swing much over that) — otherwise a camera inside the box
        // spends its whole step budget in vacuum before reaching the gas
        t += max(dt, (r - 1.0) * uRadius * MIN_LOBE_RADIUS * SKIP_FRACTION);
      }
    }
    acc.rgb += starGlow(ro, rd, uStarPos, sceneDist, uStarCol, 90.0, 900.0) * uGlowStrength * starT;
    return acc;
  }
`;

export class EmissiveVolume extends NebulaVolume {
  constructor(cfg, ctx) {
    // Cube box just larger than the lobes plus the furthest both warps can pull them out
    const BOX_MARGIN = LOBE_EXTENT + BOUNDARY_WARP * 0.5 * (1 + FINE_WARP) + 0.05;
    const h = cfg.radius * BOX_MARGIN;
    super({ ...cfg, halfSize: [h, h, h] }, ctx);
    this.starPos = new THREE.Vector3(...(cfg.starOffset ?? [0, 0, 0]));
    this.createMaterial(TECHNIQUE_GLSL);
  }

  createUniforms() {
    const { cfg } = this;
    return {
      uNoise: { value: this.noiseTex },
      uStarPos: { value: this.starPos },
      uHotCol: { value: new THREE.Color(cfg.colors.hot) },
      uWarmCol: { value: new THREE.Color(cfg.colors.warm) },
      uCoolCol: { value: new THREE.Color(cfg.colors.cool) },
      uStarCol: { value: new THREE.Color(cfg.colors.star) },
      uRadius: { value: cfg.radius },
      uEmission: { value: cfg.emission },
      uAbsorption: { value: cfg.absorption },
      uGlowStrength: { value: cfg.glow }
    };
  }
}
