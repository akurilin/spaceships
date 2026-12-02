import * as THREE from 'three';
import { NebulaVolume } from './marchCommon.js';

/*
 * Technique "cloudflight": nimitz-style two-stage hybrid raymarched cloud canyons.
 *
 *   Stage 1 (march):  fast SDF-like sphere-trace through empty air using map(q) * stepScale
 *   Stage 2 (marchV): density-adaptive volumetric march with:
 *                       • 2-octave lacunarity-4 value-noise FBM + sinuous meandering ridges
 *                       • sky-corona (bgc) forward-scattered color & deep cobalt valley shading
 *                       • translucent silver-lining fringes on thin sunlit crests
 *                       • depth occlusion & single-tap directional self-shadows
 *                     plus the horizon star's multi-band solar corona and pentagonal lens flare.
 *
 * Bounded smoothly inside the volume's box (radial XZ taper + billowing underside) so the player
 * can fly around, above, below, and straight through the cloud canyons from any angle.
 */

// 256×256 RG8 tileable noise texture matching Shadertoy's iChannel0 3D value-noise layout
const NOISE_SIZE = 256;
const Z_OFFSET_X = 37;
const Z_OFFSET_Y = 17;

// Pre-march & volumetric march constants (in shader units; multiplied by cfg.scale for world units)
const PREMARCH_STEPS = 22;
const PREMARCH_PRECIS = 0.3;
const PREMARCH_STEP_MULT = 3.5; // conservative Lipschitz factor for map() including boundary taper
const PREMARCH_BACKOFF = 4.0; // back up before marchV so thin fringes are never skipped
const BASE_DT_DESKTOP = 0.3;
const BASE_DT_MOBILE = 0.45;
const MAX_DT_SHADER = 1.4; // keep distant wispy fringes crisp without over-stepping
// Bounding fade spans (fractions of box half-extents) so the deck tapers cleanly before box walls
const WALL_FADE_START = 0.52;
const WALL_FADE_END = 0.96;
const FLOOR_FADE_START = 0.12;
const FLOOR_FADE_END = 0.94;
// Must exceed max negative depth at bottom/side walls (|q.y*0.07| + wave/fbm ≈ 2.8) so edges never clip
const WALL_PENALTY = 3.2;
const FLOOR_PENALTY = 3.4;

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

/**
 * Generates a 256×256 RG8 tileable texture where G(x, y) = R(x - 37, y - 17).
 * Enables IQ's 1-tap 3D smoothstep value noise (`noise3`) and 1D flare noise (`noise1`).
 */
function createValueNoiseTexture2D(seed = 42) {
  const rng = mulberry32(seed * 2654435761 + 1013904223);
  const raw = new Uint8Array(NOISE_SIZE * NOISE_SIZE);
  for (let i = 0; i < raw.length; i++) raw[i] = Math.floor(rng() * 256);

  const data = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 2);
  for (let y = 0; y < NOISE_SIZE; y++) {
    const gy = (y - Z_OFFSET_Y + NOISE_SIZE) & (NOISE_SIZE - 1);
    for (let x = 0; x < NOISE_SIZE; x++) {
      const gx = (x - Z_OFFSET_X + NOISE_SIZE) & (NOISE_SIZE - 1);
      const idx = (y * NOISE_SIZE + x) * 2;
      data[idx] = raw[y * NOISE_SIZE + x];
      data[idx + 1] = raw[gy * NOISE_SIZE + gx];
    }
  }

  const tex = new THREE.DataTexture(data, NOISE_SIZE, NOISE_SIZE, THREE.RGFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

const TECHNIQUE_GLSL = /* glsl */ `
  uniform sampler2D uValNoise;
  uniform vec3 uLightPos;
  uniform float uScale;
  uniform float uDeckOffset;
  uniform float uYawCos;
  uniform float uYawSin;
  uniform float uMoodY;
  uniform float uColorShift;
  uniform float uFlareStrength;
  uniform float uCoronaStrength;
  uniform float uBaseDt;

  const float NOISE_SIZE_F = ${NOISE_SIZE.toFixed(1)};

  float noise1(float t) {
    return textureLod(uValNoise, vec2(t, 0.0) / NOISE_SIZE_F, 0.0).x;
  }

  float noise3(vec3 p) {
    vec3 ip = floor(p);
    vec3 fp = fract(p);
    fp = fp * fp * (3.0 - 2.0 * fp);
    vec2 tap = (ip.xy + vec2(${Z_OFFSET_X.toFixed(1)}, ${Z_OFFSET_Y.toFixed(1)}) * ip.z) + fp.xy;
    vec2 rz = textureLod(uValNoise, (tap + 0.5) / NOISE_SIZE_F, 0.0).yx;
    return mix(rz.x, rz.y, fp.z);
  }

  float fbm2(vec3 x) {
    float rz = 0.0;
    float a = 0.35;
    for (int i = 0; i < 2; i++) {
      rz += noise3(x) * a;
      a *= 0.35;
      x *= 4.0;
    }
    return rz;
  }

  // Transform box-local world coordinates into shader canyon coordinates (oriented along yaw)
  vec3 toShaderPos(vec3 p) {
    vec2 xz = vec2(p.x * uYawCos - p.z * uYawSin, p.x * uYawSin + p.z * uYawCos);
    return vec3(xz.x, p.y - uDeckOffset, xz.y) / uScale;
  }

  // Signed cloud-surface field in box-local space: < 0 inside cloud, > 0 outside
  float mapField(vec3 p, out float qy) {
    vec3 q = toShaderPos(p);
    qy = q.y;

    float d = q.y * 0.07
            + (fbm2(q * 0.3) - 0.1)
            + sin(q.x * 0.24 + sin(q.z * 0.015) * 7.0) * 0.22 + 0.15
            + sin(q.z * 0.08) * 0.05;

    // Smoothly bound the cloud deck inside the box (no hard side walls or flat bottom slab).
    // Additive wall + floor penalties exceed the deepest negative y term so the underside billows
    // organically into empty space well before the bottom face of the bounding box.
    float rXZ = length(p.xz / uHalfSize.xz);
    float wallFade = smoothstep(${WALL_FADE_START.toFixed(2)}, ${WALL_FADE_END.toFixed(2)}, rXZ);
    float floorFade = smoothstep(${FLOOR_FADE_START.toFixed(2)}, ${FLOOR_FADE_END.toFixed(2)}, -p.y / uHalfSize.y);
    return d + wallFade * ${WALL_PENALTY.toFixed(2)} + floorFade * ${FLOOR_PENALTY.toFixed(2)};
  }

  float mapV(vec3 p, out float qy) {
    return clamp(-mapField(p, qy), 0.0, 1.0);
  }

  float mapVOnly(vec3 p) {
    float unusedY;
    return clamp(-mapField(p, unusedY), 0.0, 1.0);
  }

  // Stage 1: fast sphere-traced pre-march through empty space to the cloud surface
  float preMarch(vec3 ro, vec3 rd, float tStart, float tEnd) {
    float d = tStart;
    for (int i = 0; i < ${PREMARCH_STEPS}; i++) {
      if (d >= tEnd) return tEnd;
      vec3 pos = ro + rd * d;
      pos.y += 0.5 * uScale;
      float unusedY;
      float res = mapField(pos, unusedY);
      if (res < ${PREMARCH_PRECIS.toFixed(2)}) break;
      d += max(res * ${PREMARCH_STEP_MULT.toFixed(2)} * uScale, 0.5 * uScale);
    }
    return d;
  }

  // Virtual sunset sky & solar corona color used to illuminate the clouds along view ray rd
  vec3 sunsetField(vec3 rd, vec3 lgt) {
    float rdl = clamp(dot(rd, lgt), 0.0, 1.0);
    vec3 hor = mix(vec3(0.9, 0.6, 0.7) * 0.35, vec3(0.5, 0.05, 0.05), rdl);
    hor = mix(hor, vec3(0.5, 0.8, 1.0), uMoodY);
    vec3 col = mix(vec3(0.2, 0.2, 0.6), hor, exp2(-(1.0 + 3.0 * (1.0 - rdl)) * max(abs(rd.y), 0.0))) * 0.6;
    col += 0.8 * vec3(1.0, 0.9, 0.9) * exp2(rdl * 650.0 - 650.0);
    col += 0.3 * vec3(1.0, 1.0, 0.1) * exp2(rdl * 100.0 - 100.0);
    col += 0.5 * vec3(1.0, 0.7, 0.0) * exp2(rdl * 50.0 - 50.0);
    col += 0.4 * vec3(1.0, 0.0, 0.05) * exp2(rdl * 10.0 - 10.0);
    return col;
  }

  // Localized multi-band star corona drawn into the scene at uLightPos (display-ready, tight disc)
  vec3 starCorona(vec3 rd, vec3 lgt, float coreVis) {
    float rdl = clamp(dot(rd, lgt), 0.0, 1.0);
    vec3 col = vec3(0.0);
    col += 1.25 * vec3(1.0, 0.94, 0.88) * exp2(rdl * 2400.0 - 2400.0) * coreVis;
    col += 0.45 * vec3(1.0, 0.92, 0.35) * exp2(rdl * 360.0 - 360.0) * coreVis;
    col += 0.42 * vec3(1.0, 0.56, 0.14) * exp2(rdl * 90.0 - 90.0) * coreVis;
    col += 0.18 * vec3(0.95, 0.12, 0.16) * exp2(rdl * 26.0 - 26.0);
    return col;
  }

  // Optional hue swizzle from original shader (uColorShift = 0 keeps classic crimson/gold/cobalt)
  vec3 applyColorShift(vec3 col) {
    if (uColorShift <= 0.001) return col;
    float g = smoothstep(0.03, 0.97, uColorShift);
    return mix(
      mix(col, col.brg * vec3(1.0, 0.75, 1.0), clamp(g * 2.0, 0.0, 1.0)),
      col.bgr,
      clamp((g - 0.5) * 2.0, 0.0, 1.0)
    );
  }

  // Stage 2: adaptive-step volumetric cloud march
  vec4 marchV(vec3 ro, vec3 rd, float tStart, float tEnd, vec3 bgc, vec3 lgt, float tStar, float jitter, out float starT) {
    vec4 rz = vec4(0.0);
    starT = 1.0;

    float dtMinWorld = uBaseDt * uScale;
    float alphaGain = uBaseDt / ${BASE_DT_DESKTOP.toFixed(2)};
    float t = tStart + jitter * dtMinWorld;

    for (int i = 0; i < MAX_STEPS; i++) {
      if (rz.a > 0.985 || t >= tEnd) break;

      vec3 pos = ro + t * rd;
      float qy;
      float den = mapV(pos, qy);

      if (den > 0.001) {
        vec4 col = vec4(mix(vec3(0.8, 0.75, 0.85), vec3(0.0), den), den);
        col.xyz *= mix(
          bgc * bgc * 2.5,
          mix(vec3(0.1, 0.2, 0.55), vec3(0.8, 0.85, 0.9), uMoodY * 0.4),
          clamp(-(den * 40.0) * qy * 0.03 - uMoodY * 0.5, 0.0, 1.0)
        );
        // Glowing backlit silver-lining fringes on thin crests
        col.rgb += clamp((1.0 - den * 6.0) + qy * 0.13 + 0.55, 0.0, 1.0) * 0.35 * mix(bgc, vec3(1.0), 0.7);
        // Depth occlusion in deeper troughs
        col += clamp(den * qy * 0.15, -0.02, 0.0);
        // Single-tap self-shadow toward the horizon star
        col *= smoothstep(0.2 + uMoodY * 0.05, 0.0, mapVOnly(pos + lgt * uScale)) * 0.85 + 0.15;

        col = max(col, 0.0);
        col.a = clamp(col.a * 0.95 * alphaGain, 0.0, 1.0);
        col.rgb *= col.a;
        rz = rz + col * (1.0 - rz.a);
      }

      if (t < tStar) starT = 1.0 - rz.a;

      // Adaptive step: coarse in empty air (capped so distant fringes stay crisp), tightens inside cloud
      float tShader = t / uScale;
      float dtShader = clamp((2.0 - den * 30.0) * tShader * 0.011, uBaseDt, ${MAX_DT_SHADER.toFixed(2)});
      t += dtShader * uScale;
    }

    return clamp(rz, 0.0, 2.5);
  }

  // Pentagonal aperture shape & lens flare from the original shader
  float pent(vec2 p) {
    vec2 q = abs(p);
    return max(max(q.x * 1.176 - p.y * 0.385, q.x * 0.727 + p.y), -p.y * 1.237);
  }

  vec3 lensFlare(vec2 p, vec2 pos) {
    vec2 q = p - pos;
    float dq = dot(q, q);
    vec2 dist = p * length(p) * 0.75;
    float ang = atan(q.x, q.y);
    vec2 pp = mix(p, dist, 0.5);
    float sz = 0.01;
    // Starburst rays radiating out of the star
    float rays = pow(abs(fract(ang * 0.8 + 0.12) - 0.5), 3.0) * noise1(ang * 15.0) * 0.5;
    rays *= smoothstep(1.0, 0.0, dq);
    rays *= smoothstep(0.0, 0.01, dq);
    // Pentagonal aperture ghosts along the optical axis (fade slightly when dead-center so they don't
    // stack into a single bright polygon right over the star disc)
    float ghostSpread = smoothstep(0.03, 0.16, length(pos));
    float ghosts = max(1.0 / (1.0 + 30.0 * pent(dist + 0.8 * pos)), 0.0) * 0.17;
    ghosts += clamp(sz - pow(pent(pp + 0.15 * pos), 1.55), 0.0, 1.0) * 5.0;
    ghosts += clamp(sz - pow(pent(pp + 0.10 * pos), 2.40), 0.0, 1.0) * 4.0;
    ghosts += clamp(sz - pow(pent(pp - 0.05 * pos), 1.20), 0.0, 1.0) * 4.0;
    ghosts += clamp(sz - pow(pent(pp + 0.50 * pos), 1.70), 0.0, 1.0) * 4.0;
    ghosts += clamp(sz - pow(pent(pp + 0.30 * pos), 1.90), 0.0, 1.0) * 3.0;
    ghosts += clamp(sz - pow(pent(pp - 0.20 * pos), 1.30), 0.0, 1.0) * 4.0;
    return vec3(clamp(rays + ghosts * mix(0.18, 1.0, ghostSpread), 0.0, 1.0));
  }

  // Matches the original shader's S-curve contrast + linear->sRGB tone response, keeping mild HDR
  vec3 toneGrade(vec3 c) {
    c = applyColorShift(c);
    vec3 c01 = clamp(c, 0.0, 1.0);
    vec3 hdr = max(c - 1.0, 0.0) * 0.28;
    c01 = c01 * 0.5 + 0.5 * c01 * c01 * (3.0 - 2.0 * c01);
    c01 = max(pow(c01, vec3(0.416667)) * 1.055 - 0.055, 0.0);
    return c01 + hdr;
  }

  // Coarse 5-step cloud transmittance check along the single ray from camera to star (for lens flare)
  float starCloudVisibility(vec3 ro, vec3 starDir, float distToStar) {
    vec2 hit = boxHit(ro, starDir);
    float a = max(hit.x, 0.0);
    float b = min(hit.y, distToStar);
    if (a >= b) return 1.0;
    float occ = 0.0;
    float span = b - a;
    for (int i = 0; i < 5; i++) {
      float f = (float(i) + 0.5) / 5.0;
      occ += mapVOnly(ro + starDir * (a + span * f));
    }
    return exp(-occ * 2.2);
  }

  vec4 marchVolume(vec3 ro, vec3 rd, float tStart, float tEnd, float sceneDist, float jitter) {
    vec3 toStar = uLightPos - ro;
    float distToStar = length(toStar);
    vec3 lgt = toStar / max(distToStar, 1e-3);
    float tStar = dot(toStar, rd);

    vec4 rz = vec4(0.0);
    float starT = 1.0;

    if (tStart < tEnd) {
      float hitT = preMarch(ro, rd, tStart, tEnd);
      if (hitT < tEnd) {
        float marchStart = max(tStart, hitT - ${PREMARCH_BACKOFF.toFixed(1)} * uScale);
        vec3 bgc = sunsetField(rd, lgt);
        rz = marchV(ro, rd, marchStart, tEnd, bgc, lgt, tStar, jitter, starT);
      }
    }

    float alpha = clamp(rz.a, 0.0, 1.0);
    vec3 outRgb = vec3(0.0);
    if (alpha > 1e-4) {
      outRgb = toneGrade(rz.rgb / alpha) * alpha;
    }

    // Star multi-band solar corona (occluded by cloud in front of it & by opaque near geometry)
    float coreVis = (tStar > 0.0 && tStar < sceneDist) ? 1.0 : 0.0;
    if (uCoronaStrength > 0.001 && dot(rd, lgt) > 0.45) {
      vec3 corona = applyColorShift(starCorona(rd, lgt, coreVis)) * uCoronaStrength;
      outRgb += corona * starT;
    }

    // Pentagonal lens flare projected from the nebula's horizon star
    if (uFlareStrength > 0.001) {
      vec3 starView = transpose(mat3(uCamToWorld)) * lgt;
      if (starView.z < -0.05) {
        float tanHalfFov = uInvProj[1][1];
        float asp = uInvProj[0][0] / max(tanHalfFov, 1e-4);
        vec2 starP = (starView.xy / (-starView.z)) / (2.0 * tanHalfFov);
        vec2 starUv = starP / vec2(asp, 1.0) + 0.5;
        float onScreen = 1.0 - smoothstep(0.65, 1.15, max(abs(starP.x / asp), abs(starP.y)));
        float facing = smoothstep(0.05, 0.4, -starView.z);
        if (onScreen * facing > 0.001) {
          // Hide flare if an opaque body (ship, asteroid) blocks the star pixel
          float geomVis = 1.0;
          if (all(greaterThanEqual(starUv, vec2(0.0))) && all(lessThanEqual(starUv, vec2(1.0)))) {
            float starSceneDist = rayDistanceToDepth(texture(uDepth, starUv).x, starView.z);
            geomVis = starSceneDist < distToStar ? 0.0 : 1.0;
          }
          if (geomVis > 0.0) {
            float cloudVis = starCloudVisibility(ro, lgt, distToStar);
            vec2 p = (vUv - 0.5) * vec2(asp, 1.0);
            vec3 flare = 1.4 * vec3(0.7, 0.7, 0.4) * lensFlare(p, starP) * (-starView.z);
            outRgb += applyColorShift(flare) * uFlareStrength * onScreen * facing * cloudVis;
          }
        }
      }
    }

    return vec4(outRgb, 1.0 - alpha);
  }
`;

export class CloudflightVolume extends NebulaVolume {
  constructor(cfg, ctx) {
    super(cfg, ctx);
    this.valNoiseTex = createValueNoiseTexture2D(cfg.seed ?? 42);
    this.lightPos = new THREE.Vector3(...cfg.light.position);
    this.createMaterial(TECHNIQUE_GLSL);
  }

  createUniforms() {
    const { cfg } = this;
    const yaw = cfg.yaw ?? 0;
    return {
      uValNoise: { value: this.valNoiseTex },
      uLightPos: { value: this.lightPos },
      uScale: { value: cfg.scale ?? 60 },
      uDeckOffset: { value: cfg.deckOffset ?? 360 },
      uYawCos: { value: Math.cos(yaw) },
      uYawSin: { value: Math.sin(yaw) },
      uMoodY: { value: cfg.moodY ?? 0.06 },
      uColorShift: { value: cfg.colorShift ?? 0.0 },
      uFlareStrength: { value: cfg.light.flare ?? 0.65 },
      uCoronaStrength: { value: cfg.light.corona ?? 0.85 },
      uBaseDt: { value: this.isMobile ? BASE_DT_MOBILE : BASE_DT_DESKTOP }
    };
  }

  /** Immersion rises as the ship drops below the undulating cloud-canyon deck. */
  sampleLighting(worldPos, out) {
    const IMMERSION_RANGE = 480;
    const l = this._local.copy(worldPos).sub(this.center);
    const rXZ = Math.hypot(l.x / this.halfSize.x, l.z / this.halfSize.z);
    if (rXZ >= 1 || l.y < -this.halfSize.y) {
      out.immersion = 0;
      out.sunVisibility = 1;
      return out;
    }
    const edgeFade = 1 - THREE.MathUtils.smoothstep(rXZ, WALL_FADE_START, WALL_FADE_END);
    const floorFade = 1 - THREE.MathUtils.smoothstep(-l.y / this.halfSize.y, FLOOR_FADE_START, FLOOR_FADE_END);
    const deckY = (this.cfg.deckOffset ?? 360) - 4.0 * (this.cfg.scale ?? 60);
    const below = THREE.MathUtils.clamp((deckY + 240 - l.y) / IMMERSION_RANGE, 0, 1);
    out.immersion = below * edgeFade * floorFade;
    out.sunVisibility = 1 - 0.72 * out.immersion;
    return out;
  }

  dispose() {
    super.dispose();
    this.valNoiseTex?.dispose();
  }
}
