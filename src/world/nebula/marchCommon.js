import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

/*
 * Shared plumbing for nebula volume techniques.
 *
 * Every technique is a box-bounded volume that renders one low-res fullscreen march into its own
 * target (rgb = in-scattered light, a = transmittance). The shared shader `main` builds the
 * world ray, clips it to the box and to the opaque depth, then calls the technique's
 *
 *     vec4 marchVolume(vec3 ro, vec3 rd, float tStart, float tEnd, float sceneDist, float jitter)
 *
 * with ro in box-local space. It's called for every pixel (even when the ray misses the box) so
 * techniques can draw things like a star's glow that reach beyond their box.
 */

// Per-platform march budget. dt = clamp(t * growth, dtMin, dtMax), t = distance from the camera
export const MARCH_QUALITY = {
  desktop: { scale: 0.5, steps: 96, dtMin: 10, growth: 0.028, dtMax: 150, sunTaps: 3 },
  mobile: { scale: 0.4, steps: 52, dtMin: 16, growth: 0.045, dtMax: 220, sunTaps: 2 }
};

// Depth-buffer value treated as "nothing drawn here" (sky), e.g. mini-warp past the 22 km far plane
export const SKY_DEPTH = 0.9999;

export const FULLSCREEN_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/** Uniforms + helpers every technique's march shader starts with. */
export const MARCH_HEADER = /* glsl */ `
  precision highp float;
  precision highp sampler3D;
  #include <packing>
  #define PI 3.14159265
  uniform sampler2D uDepth;
  uniform mat4 uInvProj;
  uniform mat4 uCamToWorld;
  uniform float uNear;
  uniform float uFar;
  uniform vec3 uCamPos;
  uniform vec3 uBoxCenter;
  uniform vec3 uHalfSize;
  uniform float uDtMin;
  uniform float uGrowth;
  uniform float uDtMax;
  varying vec2 vUv;

  float ign(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }

  // Ray/box slab test in box-local space → (tNear, tFar)
  vec2 boxHit(vec3 ro, vec3 rd) {
    vec3 inv = 1.0 / rd;
    vec3 t0 = (-uHalfSize - ro) * inv;
    vec3 t1 = (uHalfSize - ro) * inv;
    vec3 tMin = min(t0, t1);
    vec3 tMax = max(t0, t1);
    return vec2(max(max(tMin.x, tMin.y), tMin.z), min(min(tMax.x, tMax.y), tMax.z));
  }

  float hg(float cosT, float g) {
    float g2 = g * g;
    return (1.0 - g2) / (4.0 * PI * pow(max(1.0 + g2 - 2.0 * g * cosT, 1e-4), 1.5));
  }

  float stepSize(float t) {
    return clamp(t * uGrowth, uDtMin, uDtMax);
  }

  // Distance along the view ray to the opaque surface (or "infinite" for sky)
  float rayDistanceToDepth(float depth, float viewDirZ) {
    if (depth >= ${SKY_DEPTH}) return 1e9;
    return perspectiveDepthToViewZ(depth, uNear, uFar) / viewDirZ;
  }

  // Glow of a point light (box-local pos) seen along the ray, hidden behind opaque geometry.
  // coreR / hazeR = falloff radii (u) of the tight core and the broad haze around it.
  vec3 starGlow(vec3 ro, vec3 rd, vec3 starPos, float sceneDist, vec3 col, float coreR, float hazeR) {
    vec3 toStar = starPos - ro;
    float tc = dot(toStar, rd);
    if (tc <= 0.0 || tc > sceneDist) return vec3(0.0);
    float d = length(toStar - rd * tc);
    return col * (exp(-d / coreR) * 4.0 + exp(-d / hazeR) * 0.6);
  }
`;

/** Shared fragment main: appended after the technique's GLSL. */
export const MARCH_MAIN = /* glsl */ `
  void main() {
    vec4 v = uInvProj * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
    vec3 viewDir = normalize(v.xyz / v.w);
    vec3 rd = normalize((uCamToWorld * vec4(viewDir, 0.0)).xyz);
    vec3 ro = uCamPos - uBoxCenter;
    float sceneDist = rayDistanceToDepth(texture(uDepth, vUv).x, viewDir.z);
    vec2 hit = boxHit(ro, rd);
    float tStart = max(hit.x, 0.0);
    float tEnd = min(hit.y, sceneDist);
    gl_FragColor = marchVolume(ro, rd, tStart, tEnd, sceneDist, ign(gl_FragCoord.xy));
  }
`;

/**
 * Base class for one nebula volume. Subclasses provide `techniqueGlsl` + their own uniforms and
 * may override build() (e.g. to bake) and sampleLighting().
 */
export class NebulaVolume {
  constructor(cfg, { renderer, isMobile, noiseTex, sunDir }) {
    this.cfg = cfg;
    this.renderer = renderer;
    this.isMobile = isMobile;
    this.noiseTex = noiseTex;
    this.sunDir = sunDir.clone();
    this.center = new THREE.Vector3(...cfg.center);
    this.halfSize = new THREE.Vector3(...cfg.halfSize);
    this.quality = isMobile ? MARCH_QUALITY.mobile : MARCH_QUALITY.desktop;
    // Tint the ship's ambient light takes on while inside this volume
    this.ambientColor = new THREE.Color(cfg.shipTint ?? '#ffffff');
    this._local = new THREE.Vector3();
    this._camUniformsBound = null;
  }

  /** Technique-specific uniforms (merged with the shared ones). */
  createUniforms() {
    return {};
  }

  /** Creates the march material; call once the technique's resources exist. */
  createMaterial(techniqueGlsl, extraDefines = {}) {
    this.material = new THREE.ShaderMaterial({
      defines: { MAX_STEPS: this.quality.steps, SUN_TAPS: this.quality.sunTaps, ...extraDefines },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: MARCH_HEADER + techniqueGlsl + MARCH_MAIN,
      uniforms: {
        uBoxCenter: { value: this.center },
        uHalfSize: { value: this.halfSize },
        uDtMin: { value: this.quality.dtMin },
        uGrowth: { value: this.quality.growth },
        uDtMax: { value: this.quality.dtMax },
        ...this.createUniforms()
      },
      depthTest: false,
      depthWrite: false
    });
    this.quad = new FullScreenQuad(this.material);
  }

  /** Shares the pass's per-frame camera uniform objects with this material (once). */
  bindCameraUniforms(camUniforms) {
    if (this._camUniformsBound === camUniforms) return;
    Object.assign(this.material.uniforms, camUniforms);
    this._camUniformsBound = camUniforms;
  }

  rebase(shift) {
    this.center.add(shift);
  }

  /** Distance from a world point to this volume's box (0 inside), for far→near compositing. */
  distanceTo(worldPos) {
    const l = this._local.copy(worldPos).sub(this.center);
    const dx = Math.max(Math.abs(l.x) - this.halfSize.x, 0);
    const dy = Math.max(Math.abs(l.y) - this.halfSize.y, 0);
    const dz = Math.max(Math.abs(l.z) - this.halfSize.z, 0);
    return Math.hypot(dx, dy, dz);
  }

  /**
   * Effect on the ship's lights at worldPos. Default: immersion grows toward the box centre
   * (ellipsoidal), sun untouched. out = { immersion 0..1, sunVisibility 0..1 }.
   */
  sampleLighting(worldPos, out) {
    const l = this._local.copy(worldPos).sub(this.center);
    const r = Math.hypot(l.x / this.halfSize.x, l.y / this.halfSize.y, l.z / this.halfSize.z);
    out.immersion = 1 - THREE.MathUtils.smoothstep(r, 0.4, 0.9);
    out.sunVisibility = 1;
    return out;
  }

  dispose() {
    this.material?.dispose();
    this.quad?.dispose();
  }
}
