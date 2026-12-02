import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { bakeNebulaShape, SDF_RANGE } from '../nebulaShape.js';
import { FULLSCREEN_VERTEX, NebulaVolume } from './marchCommon.js';

/*
 * Technique "cumulus": a towering, crisp-edged cauliflower cloud bank, back-lit by the map's sun.
 *
 *   load:  blob SDF (CPU, R8 3D tex) ──► GPU bake, slice by slice, into one RGBA8 3D texture
 *            R = shape potential (u below the pre-lobe surface: SDF + billows − carved pockets)
 *            G = sqrt(optical depth to the sun / TAU_MAX)   (sqrt keeps the thin rim precise)
 *            B = 6-direction ambient visibility
 *            A = macro SDF (empty-space skipping)
 *   frame: per step 1 baked fetch + inverted-Worley lobes (2 fetches) → crisp surface;
 *          short sun taps for per-lobe self-shadowing; lobe seams darken as crevices.
 *
 * Lighting and shape never change, so the long light paths are marched once in the bake.
 */

// Edge length of a baked voxel (world units, 1 u = 10 m)
const BAKE_VOXEL_DESKTOP = 55;
const BAKE_VOXEL_MOBILE = 85;
const BAKE_MAX_DIM = 192;
// Optical depth that maps to G = 1
const TAU_MAX = 24.0;
// How far big billows may push the surface outward beyond the macro SDF (world units)
const BILLOW_AMPLITUDE = 520;
// Baked shape potential is stored over ±POT_RANGE world units
const POT_RANGE = 600;
// Runtime cauliflower lobes (inverted Worley: bumps are cell centres, seams are crevices).
// Tile size (u) & surface displacement (u): big lobes ~400 u, sub-lobes ~140 u (Worley period 8/tile)
const LOBE_SCALE = 3200;
const LOBE_AMPLITUDE = 420;
const FINE_SCALE = 1100;
const FINE_AMPLITUDE = 150;
// Everything a ray can skip safely: the macro SDF minus every outward displacement
const SKIP_MARGIN = BILLOW_AMPLITUDE + (LOBE_AMPLITUDE + FINE_AMPLITUDE) * 0.5 + 20;
// Fine lobes fade out between these camera distances (sub-pixel beyond)
const DETAIL_FADE_START = 3000;
const DETAIL_FADE_END = 5000;

const DEFINES_GLSL = /* glsl */ `
  #define SDF_RANGE ${SDF_RANGE.toFixed(1)}
  #define TAU_MAX ${TAU_MAX.toFixed(1)}
  #define BILLOW_AMPLITUDE ${BILLOW_AMPLITUDE.toFixed(1)}
  #define POT_RANGE ${POT_RANGE.toFixed(1)}
  #define LOBE_AMPLITUDE ${LOBE_AMPLITUDE.toFixed(1)}
`;

const BAKE_FRAGMENT = /* glsl */ `
  precision highp float;
  precision highp sampler3D;
  ${DEFINES_GLSL}
  uniform sampler3D uSdf;
  uniform sampler3D uNoise;
  uniform vec3 uHalfSize;
  uniform vec3 uSunDir;
  uniform float uLayerW;
  uniform float uExtinction;
  varying vec2 vUv;

  // Noise tile sizes in world units: huge rounded billows, soft swells, medium swells
  const float BILLOW_SCALE_DOMES = 7000.0;
  const float BILLOW_SCALE_A = 2400.0;
  const float BILLOW_SCALE_B = 1100.0;
  const float POCKET_SCALE = 1900.0;
  // Carves clear pockets & channels through the bank so there's something to fly through
  const float POCKET_DEPTH = 650.0;
  // Bake-res stand-in for the crisp runtime surface: soft, and averaged over the lobes
  const float BAKE_EDGE = 160.0;

  float macroSdf(vec3 p) {
    vec3 uvw = p / (2.0 * uHalfSize) + 0.5;
    return (texture(uSdf, uvw).r * 2.0 - 1.0) * SDF_RANGE;
  }

  // Signed depth below the (pre-lobe) cloud surface, world units
  float potentialAt(vec3 p) {
    if (any(greaterThan(abs(p), uHalfSize))) return -POT_RANGE;
    float sdf = macroSdf(p);
    if (sdf > BILLOW_AMPLITUDE) return -POT_RANGE;
    float b1 = texture(uNoise, p / BILLOW_SCALE_A).r;
    // Swizzled axes so the two octaves never line up into visible tiling
    float b2 = texture(uNoise, p.zxy / BILLOW_SCALE_B + 0.37).r;
    // Rounded Worley domes (~900 u) give the bank big billows that the lobes then subdivide
    float domes = texture(uNoise, p.yxz / BILLOW_SCALE_DOMES + 0.13).g;
    float billow = domes * 0.5 + b1 * 0.3 + b2 * 0.2;
    float pocket = texture(uNoise, p.yzx / POCKET_SCALE + 0.71).g;
    float carve = (1.0 - smoothstep(0.2, 0.55, pocket)) * POCKET_DEPTH;
    return -sdf + (billow - 0.5) * 2.0 * BILLOW_AMPLITUDE - carve;
  }

  float densityAt(vec3 p) {
    return smoothstep(-LOBE_AMPLITUDE * 0.3, BAKE_EDGE, potentialAt(p));
  }

  // Optical depth along dir from p with exponentially growing steps
  float opticalDepth(vec3 p, vec3 dir, const int steps, float dt0, float growth) {
    float tau = 0.0;
    float dt = dt0;
    float t = dt0 * 0.5;
    for (int i = 0; i < steps; i++) {
      tau += densityAt(p + dir * t) * dt;
      t += dt;
      dt *= growth;
    }
    return tau * uExtinction;
  }

  void main() {
    vec3 p = (vec3(vUv, uLayerW) - 0.5) * 2.0 * uHalfSize;
    float pot = potentialAt(p);

    // Sun: 32 steps reaching ~4,900 u, starting past the runtime light taps' reach
    float tauSun = opticalDepth(p + uSunDir * 60.0, uSunDir, 32, 16.0, 1.12);

    // Sky/ambient visibility from 6 directions (up weighted most), each reaching ~1,000 u.
    // Soft falloff: multiple scattering keeps cloud interiors glowing well past the sun's reach
    const float AMBIENT_TAU_SCALE = 0.03;
    float amb = 0.0;
    amb += 0.30 * exp(-AMBIENT_TAU_SCALE * opticalDepth(p, vec3(0.0, 1.0, 0.0), 10, 30.0, 1.25));
    amb += 0.08 * exp(-AMBIENT_TAU_SCALE * opticalDepth(p, vec3(0.0, -1.0, 0.0), 10, 30.0, 1.25));
    amb += 0.155 * exp(-AMBIENT_TAU_SCALE * opticalDepth(p, vec3(1.0, 0.0, 0.0), 10, 30.0, 1.25));
    amb += 0.155 * exp(-AMBIENT_TAU_SCALE * opticalDepth(p, vec3(-1.0, 0.0, 0.0), 10, 30.0, 1.25));
    amb += 0.155 * exp(-AMBIENT_TAU_SCALE * opticalDepth(p, vec3(0.0, 0.0, 1.0), 10, 30.0, 1.25));
    amb += 0.155 * exp(-AMBIENT_TAU_SCALE * opticalDepth(p, vec3(0.0, 0.0, -1.0), 10, 30.0, 1.25));

    float sdfNorm = clamp(macroSdf(p) / SDF_RANGE, -1.0, 1.0) * 0.5 + 0.5;
    gl_FragColor = vec4(
      clamp(pot / POT_RANGE, -1.0, 1.0) * 0.5 + 0.5,
      sqrt(clamp(tauSun / TAU_MAX, 0.0, 1.0)),
      amb,
      sdfNorm
    );
  }
`;

const TECHNIQUE_GLSL = /* glsl */ `
  ${DEFINES_GLSL}
  uniform sampler3D uBaked;
  uniform sampler3D uNoise;
  uniform vec3 uSunDir;
  uniform vec3 uShadowCol;
  uniform vec3 uMidCol;
  uniform vec3 uLitCol;
  uniform vec3 uRimCol;
  uniform vec3 uAmbientCol;
  uniform float uSunStrength;
  uniform float uAmbientStrength;
  uniform float uExtinction;

  const float LOBE_SCALE = ${LOBE_SCALE.toFixed(1)};
  const float FINE_SCALE = ${FINE_SCALE.toFixed(1)};
  const float FINE_AMPLITUDE = ${FINE_AMPLITUDE.toFixed(1)};
  // Crisp surface: density ramps 0 → 1 over this depth (widened with step size far away)
  const float EDGE_MIN = 22.0;
  // Seams between lobes darken to this fraction of the ambient light (cauliflower crevices)
  const float CREVICE_FLOOR = 0.28;
  // Top-light tap height (u): lobes with open space above get a lit crown, undersides shade
  const float UP_TAP = 60.0;
  // Short runtime light taps toward the sun, so every lobe self-shadows and its rim catches light
  const float SUN_TAP0 = 14.0;
  const float SUN_TAP_GROWTH = 2.6;
  // The bake already covers the long sun path; it's soft, so it's weighted down near surfaces
  const float BAKED_TAU_WEIGHT = 0.6;
  // Multi-scatter octaves: energy kept (a), extinction drop (b), phase isotropisation (c)
  const float MS_A = 0.52;
  const float MS_B = 0.48;
  const float MS_C = 0.5;
  const float HG_FORWARD = 0.72;
  const float HG_BACK = -0.25;
  const float HG_FORWARD_WEIGHT = 0.7;
  // Thin, sun-facing material glows gold; light that went deeper turns orange then ember red
  const float RAMP_TAU_SCALE = 0.45;

  // Dual-lobe phase, normalised so an isotropic lobe = 1
  float phase(float cosT, float scale) {
    return 4.0 * PI * mix(hg(cosT, HG_BACK * scale), hg(cosT, HG_FORWARD * scale), HG_FORWARD_WEIGHT);
  }

  // Colour of sunlight after passing through the cloud: ember → orange → gold
  vec3 sunRamp(float x) {
    vec3 c = mix(uMidCol, uLitCol, smoothstep(0.0, 0.5, x));
    return mix(c, uRimCol, smoothstep(0.5, 1.0, x));
  }

  vec3 bakedUvw(vec3 p) {
    return p / (2.0 * uHalfSize) + 0.5;
  }

  // Big-lobe density only (cheap: 2 fetches), used by the sun taps
  float lobeDensity(vec3 p, float edge) {
    float pot = (texture(uBaked, bakedUvw(p)).r * 2.0 - 1.0) * POT_RANGE;
    if (pot < -LOBE_AMPLITUDE) return 0.0;
    pot += (texture(uNoise, p / LOBE_SCALE).g - 0.5) * LOBE_AMPLITUDE;
    return smoothstep(0.0, edge, pot);
  }

  // Integrates one step at box-local p. acc.rgb = in-scatter, acc.a = transmittance. Returns macro SDF.
  float shadeStep(vec3 p, float t, float dt, vec3 phases, inout vec4 acc) {
    vec4 s = texture(uBaked, bakedUvw(p));
    float sdf = (s.a * 2.0 - 1.0) * SDF_RANGE;
    float pot = (s.r * 2.0 - 1.0) * POT_RANGE;
    if (pot < -(LOBE_AMPLITUDE + FINE_AMPLITUDE) * 0.5) return sdf;

    // Cauliflower lobes: displace the surface by inverted Worley (bumps = cell centres)
    float lobe = texture(uNoise, p / LOBE_SCALE).g;
    pot += (lobe - 0.5) * LOBE_AMPLITUDE;
    float fineFade = 1.0 - smoothstep(${DETAIL_FADE_START.toFixed(1)}, ${DETAIL_FADE_END.toFixed(1)}, t);
    float fine = 0.5;
    if (fineFade > 0.0) {
      fine = texture(uNoise, p.zxy / FINE_SCALE + 0.5).g;
      pot += (fine - 0.5) * FINE_AMPLITUDE * fineFade;
    }
    float edge = max(EDGE_MIN, dt * 0.75);
    float dens = smoothstep(0.0, edge, pot);
    if (dens < 0.002) return sdf;

    // Local self-shadowing toward the sun (lobe scale), on top of the baked long-range shadow
    float tauLocal = 0.0;
    float tapT = SUN_TAP0;
    float tapDt = SUN_TAP0;
    for (int i = 0; i < SUN_TAPS; i++) {
      tauLocal += lobeDensity(p + uSunDir * tapT, edge) * tapDt;
      tapDt *= SUN_TAP_GROWTH;
      tapT += tapDt;
    }
    float tau = s.g * s.g * TAU_MAX * BAKED_TAU_WEIGHT + tauLocal * uExtinction;

    float ms = exp(-tau) * phases.x
             + MS_A * exp(-tau * MS_B) * phases.y
             + MS_A * MS_A * exp(-tau * MS_B * MS_B) * phases.z;
    vec3 sunLight = sunRamp(exp(-tau * RAMP_TAU_SCALE)) * ms * uSunStrength;

    // Sky light: lavender on open lobe tops, sinking to indigo in seams and buried regions
    float seam = smoothstep(0.25, 0.7, lobe) * mix(1.0, smoothstep(0.2, 0.75, fine), fineFade * 0.6);
    float crown = 1.0 - lobeDensity(p + vec3(0.0, UP_TAP, 0.0), edge);
    float open = s.b * mix(CREVICE_FLOOR, 1.0, seam) * mix(0.45, 1.2, crown);
    vec3 ambient = mix(uShadowCol, uAmbientCol, open) * (0.3 + 0.7 * open) * uAmbientStrength;

    float sigma = dens * uExtinction;
    float stepT = exp(-sigma * dt);
    acc.rgb += acc.a * (sunLight + ambient) * (1.0 - stepT);
    acc.a *= stepT;
    return sdf;
  }

  vec4 marchVolume(vec3 ro, vec3 rd, float tStart, float tEnd, float sceneDist, float jitter) {
    vec4 acc = vec4(0.0, 0.0, 0.0, 1.0);
    if (tStart >= tEnd) return acc;
    float cosT = dot(rd, uSunDir);
    vec3 phases = vec3(phase(cosT, 1.0), phase(cosT, MS_C), phase(cosT, MS_C * MS_C));
    float t = tStart + stepSize(tStart) * jitter;
    for (int i = 0; i < MAX_STEPS; i++) {
      if (t >= tEnd || acc.a < 0.01) break;
      float dt = min(stepSize(t), tEnd - t);
      float sdf = shadeStep(ro + rd * t, t, dt, phases, acc);
      // Empty-space skip: the macro SDF minus every outward displacement is a safe distance
      t += max(dt, sdf - ${SKIP_MARGIN.toFixed(1)});
    }
    return acc;
  }
`;

export class CumulusVolume extends NebulaVolume {
  constructor(cfg, ctx) {
    super(cfg, ctx);
    this.shape = bakeNebulaShape({ halfSize: cfg.halfSize, seed: cfg.seed });
    this._bake();
    this.createMaterial(TECHNIQUE_GLSL);
  }

  createUniforms() {
    const { cfg } = this;
    return {
      uBaked: { value: this.bakedTarget.texture },
      uNoise: { value: this.noiseTex },
      uSunDir: { value: this.sunDir },
      uShadowCol: { value: new THREE.Color(cfg.palette.shadow) },
      uMidCol: { value: new THREE.Color(cfg.palette.mid) },
      uLitCol: { value: new THREE.Color(cfg.palette.lit) },
      uRimCol: { value: new THREE.Color(cfg.palette.rim) },
      uAmbientCol: { value: new THREE.Color(cfg.ambient) },
      uSunStrength: { value: cfg.sunStrength },
      uAmbientStrength: { value: cfg.ambientStrength },
      uExtinction: { value: cfg.extinction }
    };
  }

  _bake() {
    const voxel = this.isMobile ? BAKE_VOXEL_MOBILE : BAKE_VOXEL_DESKTOP;
    const [nx, ny, nz] = this.halfSize
      .toArray()
      .map((h) => Math.min(BAKE_MAX_DIM, Math.max(8, Math.round((h * 2) / voxel))));
    const target = new THREE.WebGL3DRenderTarget(nx, ny, nz, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      generateMipmaps: false
    });
    const tex = target.texture;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;

    const material = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: BAKE_FRAGMENT,
      uniforms: {
        uSdf: { value: this.shape.texture },
        uNoise: { value: this.noiseTex },
        uHalfSize: { value: this.halfSize },
        uSunDir: { value: this.sunDir },
        uLayerW: { value: 0 },
        uExtinction: { value: this.cfg.extinction }
      },
      depthTest: false,
      depthWrite: false
    });
    const quad = new FullScreenQuad(material);
    const renderer = this.renderer;
    const prevTarget = renderer.getRenderTarget();
    for (let k = 0; k < nz; k++) {
      material.uniforms.uLayerW.value = (k + 0.5) / nz;
      renderer.setRenderTarget(target, k);
      quad.render(renderer);
    }
    renderer.setRenderTarget(prevTarget);
    quad.dispose();
    material.dispose();
    this.bakedTarget = target;
  }

  /** Immersion from the CPU macro SDF; sun visibility from a coarse march toward the sun. */
  sampleLighting(worldPos, out) {
    const IMMERSION_OUTSIDE = 250; // SDF (u) where immersion starts
    const IMMERSION_DEEP = -400; // SDF (u) of full immersion
    const SUN_STEPS = 6;
    const SUN_STEP0 = 60;
    const SUN_STEP_GROWTH = 2.0;
    const SUN_EDGE = 380; // soft surface width for this coarse estimate
    const local = this._local.copy(worldPos).sub(this.center);
    const sdf = this.shape.sampleSdf(local.x, local.y, local.z);
    out.immersion = THREE.MathUtils.smoothstep(-sdf, -IMMERSION_OUTSIDE, -IMMERSION_DEEP);

    let tau = 0;
    let t = SUN_STEP0 * 0.5;
    let dt = SUN_STEP0;
    for (let i = 0; i < SUN_STEPS; i++) {
      const d = this.shape.sampleSdf(
        local.x + this.sunDir.x * t,
        local.y + this.sunDir.y * t,
        local.z + this.sunDir.z * t
      );
      tau += THREE.MathUtils.clamp(-d / SUN_EDGE, 0, 1) * dt;
      t += dt;
      dt *= SUN_STEP_GROWTH;
    }
    out.sunVisibility = Math.exp(-tau * this.cfg.extinction * 0.2);
    return out;
  }

  dispose() {
    super.dispose();
    this.bakedTarget?.dispose();
    this.shape?.texture.dispose();
  }
}
