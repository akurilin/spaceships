import * as THREE from 'three';
import { NebulaVolume } from './marchCommon.js';

/*
 * Technique "cloud-sea": a vast, rolling sea of soft cloud with its own star hanging low over the
 * far side — the classic shadertoy cloud look (iq's clouds, nimitz's "Cloud Ten").
 *
 *        ✺  ← star (own light, glow drawn in-shader)
 *   ~~~~~~~^^~~~~~^^^~~~~   ← turbulent top: FBM displaces a wavy surface
 *   ░░░░░░░░░░░░░░░░░░░░░   ← density thickens with depth below the surface
 *
 * No bake and no light march: lighting is ONE extra density tap toward the light —
 *   dif = clamp((density(p) − density(p + L·δ)) / k, 0, 1)
 * i.e. "how much thinner does the cloud get toward the light". Tops facing the light glow, the
 * rest takes the sky's tint; distance fog melts it into the haze around the star.
 */

// Rolling swells of the sea surface: tile size (u) and height (u)
const SWELL_SCALE = 6500;
const SWELL_AMPLITUDE = 260;
// FBM turbulence of the cloud tops: base tile size (u)
const TURBULENCE_SCALE = 2400;
// Depth (u) over which density goes 0 → 1 below the surface
const SURFACE_THICKNESS = 420;
// Derivative-lighting tap distance toward the light (u) and normaliser
const DIF_DISTANCE = 80;
const DIF_NORMALISE = 0.22;
// How far the surface sinks at the side walls (u) and how deep the cloud layer runs (u)
const WALL_SINK = 900;
const LAYER_DEPTH = 1300;
// Sky-light (top) derivative tap distance (u)
const SKY_TAP = 110;
// Sea fades out over this fraction of the box near its side walls (no hard border)
const WALL_FADE = 0.25;
// How strongly FBM churns the cloud tops (in surface thicknesses) and the sky light every
// voxel gets even in troughs, so the sea reads as lit cloud rather than a dark slab
const TOP_TURBULENCE = 2.6;
const SKY_FLOOR = 0.55;

const TECHNIQUE_GLSL = /* glsl */ `
  uniform sampler3D uNoise;
  uniform vec3 uLightPos;
  uniform vec3 uLightCol;
  uniform vec3 uSkyCol;
  uniform vec3 uThinCol;
  uniform vec3 uThickCol;
  uniform vec3 uFogCol;
  uniform float uSeaLevel;
  uniform float uDensity;
  uniform float uFogDensity;
  uniform float uLightStrength;
  uniform float uGlowStrength;

  // Orthonormal rotation between FBM octaves so lattice artefacts never line up
  const float TOP_TURBULENCE = ${TOP_TURBULENCE.toFixed(2)};
  const float SKY_FLOOR = ${SKY_FLOOR.toFixed(2)};

  const mat3 OCTAVE_ROT = mat3(0.8, 0.6, 0.0, -0.48, 0.64, 0.6, 0.36, -0.48, 0.8);

  float fbm4(vec3 p) {
    float f = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      f += a * texture(uNoise, p).r;
      p = OCTAVE_ROT * p * 2.02;
      a *= 0.5;
    }
    return f / 0.9375;
  }

  float seaDensity(vec3 p) {
    float swell = (texture(uNoise, p.xzy / ${SWELL_SCALE.toFixed(1)}).r - 0.5) * 2.0 * ${SWELL_AMPLITUDE.toFixed(1)};
    // Toward the side walls the sea surface sinks away, so its edge tapers like a cloud bank
    vec2 wall = smoothstep(uHalfSize.xz * ${(1 - WALL_FADE).toFixed(2)}, uHalfSize.xz, abs(p.xz));
    float sink = max(wall.x, wall.y) * ${WALL_SINK.toFixed(1)};
    float depth = uSeaLevel + swell - sink - p.y;
    float below = depth / ${SURFACE_THICKNESS.toFixed(1)};
    if (below < -1.5) return 0.0;
    float n = fbm4(p / ${TURBULENCE_SCALE.toFixed(1)});
    float d = below + (n - 0.5) * TOP_TURBULENCE;
    // A layer, not a slab: thins out underneath so its flanks aren't an opaque wall
    float floorFade = 1.0 - smoothstep(${LAYER_DEPTH.toFixed(1)} * 0.5, ${LAYER_DEPTH.toFixed(1)}, depth);
    return clamp(d, 0.0, 1.0) * floorFade * (1.0 - max(wall.x, wall.y));
  }

  vec4 marchVolume(vec3 ro, vec3 rd, float tStart, float tEnd, float sceneDist, float jitter) {
    vec4 acc = vec4(0.0, 0.0, 0.0, 1.0);
    // Transmittance up to the star, so cloud in front of it dims its glow
    float starT = 1.0;
    float tStar = dot(uLightPos - ro, rd);
    if (tStart < tEnd) {
      float t = tStart + stepSize(tStart) * jitter;
      for (int i = 0; i < MAX_STEPS; i++) {
        if (t >= tEnd || acc.a < 0.01) break;
        float dt = min(stepSize(t), tEnd - t);
        vec3 p = ro + rd * t;
        float den = seaDensity(p);
        if (den > 0.01) {
          vec3 L = normalize(uLightPos - p);
          float dif = clamp((den - seaDensity(p + L * ${DIF_DISTANCE.toFixed(1)})) / ${DIF_NORMALISE}, 0.0, 1.0);
          // Forward scattering: tops between you and the star blaze, side-lit ones stay soft
          float fwd = mix(1.0, 4.0 * PI * hg(dot(rd, L), 0.55), 0.6);
          // Second derivative tap straight up: billow crowns catch sky light, troughs sink
          float crown = clamp((den - seaDensity(p + vec3(0.0, ${SKY_TAP.toFixed(1)}, 0.0))) / ${DIF_NORMALISE}, 0.0, 1.0);
          vec3 albedo = mix(uThinCol, uThickCol, den);
          vec3 lin = uSkyCol * (SKY_FLOOR + 0.8 * crown) * (1.0 - 0.25 * den) + uLightCol * dif * fwd * uLightStrength;
          vec3 col = albedo * lin;
          col = mix(col, uFogCol, 1.0 - exp(-uFogDensity * t));
          float a = 1.0 - exp(-den * uDensity * dt);
          acc.rgb += acc.a * a * col;
          acc.a *= 1.0 - a;
        }
        if (t < tStar) starT = acc.a;
        t += dt;
      }
    }
    acc.rgb += starGlow(ro, rd, uLightPos, sceneDist, uLightCol, 220.0, 2400.0) * uGlowStrength * starT;
    return acc;
  }
`;

export class CloudSeaVolume extends NebulaVolume {
  constructor(cfg, ctx) {
    super(cfg, ctx);
    this.lightPos = new THREE.Vector3(...cfg.light.position);
    this.createMaterial(TECHNIQUE_GLSL);
  }

  createUniforms() {
    const { cfg } = this;
    return {
      uNoise: { value: this.noiseTex },
      uLightPos: { value: this.lightPos },
      uLightCol: { value: new THREE.Color(cfg.light.color) },
      uSkyCol: { value: new THREE.Color(cfg.skyColor) },
      uThinCol: { value: new THREE.Color(cfg.thinColor) },
      uThickCol: { value: new THREE.Color(cfg.thickColor) },
      uFogCol: { value: new THREE.Color(cfg.fogColor) },
      uSeaLevel: { value: cfg.seaLevel },
      uDensity: { value: cfg.density },
      uFogDensity: { value: cfg.fogDensity },
      uLightStrength: { value: cfg.light.strength },
      uGlowStrength: { value: cfg.light.glow }
    };
  }

  /** Immersion from depth below the (swell-less) sea level; the map's sun dims under it. */
  sampleLighting(worldPos, out) {
    const IMMERSION_RANGE = 450; // u from just above the surface to fully submerged
    const l = this._local.copy(worldPos).sub(this.center);
    const inside = Math.abs(l.x) < this.halfSize.x && Math.abs(l.z) < this.halfSize.z;
    const below = this.cfg.seaLevel + SWELL_AMPLITUDE - l.y;
    out.immersion = inside ? THREE.MathUtils.clamp(below / IMMERSION_RANGE, 0, 1) : 0;
    out.sunVisibility = 1 - 0.75 * out.immersion;
    return out;
  }
}
