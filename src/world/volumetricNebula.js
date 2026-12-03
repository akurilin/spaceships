import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { createCloudNoiseTexture3D } from '../textures/cloudNoise3D.js';
import { FULLSCREEN_VERTEX, MARCH_QUALITY, SKY_DEPTH } from './nebula/marchCommon.js';
import { EmissiveVolume } from './nebula/emissiveVolume.js';
import { CloudflightVolume } from './nebula/cloudflightVolume.js';

/*
 * Raymarched volumetric nebulae — a map lists several, each rendered by its own technique.
 *
 *   far pass ─► near OPAQUES (colour + depth) ─► VolumetricCloudPass ─► near TRANSPARENTS ─► bloom ─► grade
 *                                                 │ each volume: low-res march into its own target
 *                                                 │ composite: joint-bilateral upsample of every
 *                                                 │   volume, layered far → near over the scene
 *                                                 └ writes the opaque depth back (gl_FragDepth)
 *
 * Techniques (src/world/nebula/):
 *   emissive    — glowing gas filaments + dust lanes around an embedded star
 *   cloudflight — two-stage SDF pre-march + fringe-lit canyon deck with horizon star lens flare
 *
 * Transparents (plumes, trails, shield, dust) render after the clouds: they write no depth, so a
 * depth-driven cloud pass would otherwise paint distant cloud straight over them.
 * Approach debated with Gemini 4 Neon via the Antigravity CLI.
 */

const TECHNIQUES = {
  emissive: EmissiveVolume,
  cloudflight: CloudflightVolume
};
// Volumes composited per frame (one low-res target each)
const MAX_VOLUMES = 4;
const NOISE_TEX_SIZE = 64;
const NOISE_SEED = 11;

/** All nebula volumes of the active map; answers CPU lighting queries for the ship. */
export class VolumetricNebula {
  constructor(renderer, { isMobile = false } = {}) {
    this.renderer = renderer;
    this.isMobile = isMobile;
    this.volumes = [];
    this.noiseTex = createCloudNoiseTexture3D({ size: NOISE_TEX_SIZE, seed: NOISE_SEED });
    this._sample = { immersion: 0, sunVisibility: 1 };
  }

  get active() {
    return this.volumes.length > 0;
  }

  /** Builds (and bakes) the map's volumes; maps without `volumetricClouds` get none. */
  setMap(sector) {
    const specs = sector.volumetricClouds ?? [];
    this.setVolumes(specs, sector.sky?.sunDir ?? [0, 0, -1]);
  }

  /** Builds volumes from an explicit list of world-space specs (e.g. gathered across map Sites). */
  setVolumes(specs = [], sunDirArr = [0, 0, -1]) {
    for (const v of this.volumes) v.dispose();
    this.volumes = [];
    const ctx = {
      renderer: this.renderer,
      isMobile: this.isMobile,
      noiseTex: this.noiseTex,
      sunDir: new THREE.Vector3(...sunDirArr).normalize()
    };
    for (const spec of specs.slice(0, MAX_VOLUMES)) {
      const Technique = TECHNIQUES[spec.technique];
      if (!Technique) {
        console.warn(`Unknown nebula technique "${spec.technique}"`);
        continue;
      }
      this.volumes.push(new Technique(spec, ctx));
    }
  }

  rebase(shift) {
    for (const v of this.volumes) v.rebase(shift);
  }

  /**
   * Combined effect of all volumes on light at a world position:
   * out = { immersion 0..1, sunVisibility 0..1, ambientColor: THREE.Color | null }.
   */
  sampleLighting(worldPos, out) {
    out.immersion = 0;
    out.sunVisibility = 1;
    out.ambientColor = null;
    for (const v of this.volumes) {
      const s = v.sampleLighting(worldPos, this._sample);
      out.sunVisibility = Math.min(out.sunVisibility, s.sunVisibility);
      if (s.immersion > out.immersion) {
        out.immersion = s.immersion;
        out.ambientColor = v.ambientColor;
      }
    }
    return out;
  }

  dispose() {
    for (const v of this.volumes) v.dispose();
    this.volumes = [];
    this.noiseTex.dispose();
  }
}

/** Tells the opaque/transparent split which materials to draw. */
function isTransparentMaterial(m) {
  return m.transparent === true;
}

/**
 * RenderPass that can draw only the opaque or only the transparent materials of a scene, by
 * hiding the rest via material.visible for the duration of the render (object.visible would
 * also hide children, e.g. a plume parented to an opaque hull).
 */
export class FilteredRenderPass extends RenderPass {
  constructor(scene, camera) {
    super(scene, camera);
    /** 'opaque' | 'transparent' | null (draw everything) */
    this.filter = null;
    this._hidden = [];
  }

  render(renderer, writeBuffer, readBuffer, deltaTime, maskActive) {
    if (!this.filter) {
      super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
      return;
    }
    const hideTransparent = this.filter === 'opaque';
    const hidden = this._hidden;
    const consider = (m) => {
      if (m.visible && isTransparentMaterial(m) === hideTransparent) {
        m.visible = false;
        hidden.push(m);
      }
    };
    this.scene.traverseVisible((obj) => {
      const m = obj.material;
      if (!m) return;
      if (Array.isArray(m)) m.forEach(consider);
      else consider(m);
    });

    // The opaque pass already refreshed the shadow map this frame
    const prevShadowUpdate = renderer.shadowMap.autoUpdate;
    if (this.filter === 'transparent') renderer.shadowMap.autoUpdate = false;
    super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
    renderer.shadowMap.autoUpdate = prevShadowUpdate;

    for (const m of hidden) m.visible = true;
    hidden.length = 0;
  }
}

const COMPOSITE_FRAGMENT = /* glsl */ `
  precision highp float;
  #include <packing>
  uniform sampler2D tDiffuse;
  uniform sampler2D uDepth;
  uniform sampler2D uCloud0;
  uniform sampler2D uCloud1;
  uniform sampler2D uCloud2;
  uniform sampler2D uCloud3;
  uniform int uCount;
  uniform vec2 uLowSize;
  uniform float uNear;
  uniform float uFar;
  varying vec2 vUv;

  float viewDistance(float depth) {
    return depth >= ${SKY_DEPTH} ? uFar * 4.0 : -perspectiveDepthToViewZ(depth, uNear, uFar);
  }

  // Joint-bilateral upsample of one volume with precomputed tap UVs & weights
  vec4 upsample(sampler2D tex, vec2 uv[4], vec4 w) {
    return (texture(tex, uv[0]) * w.x + texture(tex, uv[1]) * w.y +
            texture(tex, uv[2]) * w.z + texture(tex, uv[3]) * w.w);
  }

  vec3 layer(vec3 col, vec4 cloud) {
    return col * cloud.a + cloud.rgb;
  }

  void main() {
    vec4 scene = texture(tDiffuse, vUv);
    float depth = texture(uDepth, vUv).x;
    float dist = viewDistance(depth);

    // Tap weights favour low-res texels whose depth matches this pixel (no halos round the ship)
    vec2 lowPos = vUv * uLowSize - 0.5;
    vec2 base = floor(lowPos);
    vec2 f = lowPos - base;
    vec2 uv[4];
    vec4 w;
    for (int k = 0; k < 4; k++) {
      vec2 o = vec2(float(k - (k / 2) * 2), float(k / 2));
      uv[k] = (base + o + 0.5) / uLowSize;
      float tapDist = viewDistance(texture(uDepth, uv[k]).x);
      float bil = (o.x < 0.5 ? 1.0 - f.x : f.x) * (o.y < 0.5 ? 1.0 - f.y : f.y);
      w[k] = bil / (0.02 + abs(tapDist - dist) / dist) + 1e-5;
    }
    w /= (w.x + w.y + w.z + w.w);

    // Volumes arrive sorted far → near
    vec3 col = scene.rgb;
    if (uCount > 0) col = layer(col, upsample(uCloud0, uv, w));
    if (uCount > 1) col = layer(col, upsample(uCloud1, uv, w));
    if (uCount > 2) col = layer(col, upsample(uCloud2, uv, w));
    if (uCount > 3) col = layer(col, upsample(uCloud3, uv, w));

    gl_FragColor = vec4(col, scene.a);
    // Restore the opaque depth so the transparent pass still depth-tests against rocks & ship
    gl_FragDepth = depth;
  }
`;

/**
 * Raymarches every nebula volume behind/around the opaque near scene and composites them.
 * Needs the composer's render targets to carry a DepthTexture.
 */
export class VolumetricCloudPass extends Pass {
  /**
   * @param getNebula  () => VolumetricNebula | null — resolved each frame (the world loads lazily)
   * @param camera     the near-scene camera whose depth buffer the read buffer holds
   */
  constructor(getNebula, camera, { isMobile = false } = {}) {
    super();
    this.getNebula = getNebula;
    this.camera = camera;
    this.quality = isMobile ? MARCH_QUALITY.mobile : MARCH_QUALITY.desktop;
    this.needsSwap = true;
    this._lowSize = new THREE.Vector2(1, 1);
    this._camPos = new THREE.Vector3();
    this._order = [];

    this.lowTargets = Array.from(
      { length: MAX_VOLUMES },
      () =>
        new THREE.WebGLRenderTarget(1, 1, {
          type: THREE.HalfFloatType,
          depthBuffer: false,
          minFilter: THREE.LinearFilter,
          magFilter: THREE.LinearFilter
        })
    );

    // Shared by reference with every volume's march material
    this.camUniforms = {
      uDepth: { value: null },
      uInvProj: { value: new THREE.Matrix4() },
      uCamToWorld: { value: new THREE.Matrix4() },
      uNear: { value: 0.1 },
      uFar: { value: 1000 },
      uCamPos: { value: this._camPos }
    };

    this.compositeMaterial = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: COMPOSITE_FRAGMENT,
      uniforms: {
        tDiffuse: { value: null },
        uDepth: this.camUniforms.uDepth,
        uNear: this.camUniforms.uNear,
        uFar: this.camUniforms.uFar,
        uCloud0: { value: this.lowTargets[0].texture },
        uCloud1: { value: this.lowTargets[1].texture },
        uCloud2: { value: this.lowTargets[2].texture },
        uCloud3: { value: this.lowTargets[3].texture },
        uCount: { value: 0 },
        uLowSize: { value: this._lowSize }
      },
      // Writes gl_FragDepth everywhere, so depth must be enabled but never reject a pixel
      depthTest: true,
      depthWrite: true,
      depthFunc: THREE.AlwaysDepth
    });
    this.compositeQuad = new FullScreenQuad(this.compositeMaterial);
  }

  /** Maximum distance from a volume's bounding box before it is culled (avoids wasting GPU or leaking lens flares across AU). */
  _volumeDrawRange(volume) {
    const maxHalf = Math.max(volume.halfSize.x, volume.halfSize.y, volume.halfSize.z);
    return Math.max(maxHalf * 22, 85000);
  }

  /** True when there is at least one nebula volume within draw range this frame. */
  isActive() {
    const nebula = this.getNebula();
    if (!nebula?.active) return false;
    this._camPos.setFromMatrixPosition(this.camera.matrixWorld);
    for (const v of nebula.volumes) {
      if (v.distanceTo(this._camPos) <= this._volumeDrawRange(v)) return true;
    }
    return false;
  }

  setSize(width, height) {
    const w = Math.max(1, Math.round(width * this.quality.scale));
    const h = Math.max(1, Math.round(height * this.quality.scale));
    for (const rt of this.lowTargets) rt.setSize(w, h);
    this._lowSize.set(w, h);
  }

  render(renderer, writeBuffer, readBuffer) {
    const nebula = this.getNebula();
    const cam = this.camera;
    const cu = this.camUniforms;
    cu.uDepth.value = readBuffer.depthTexture;
    cu.uInvProj.value.copy(cam.projectionMatrixInverse);
    cu.uCamToWorld.value.copy(cam.matrixWorld);
    cu.uNear.value = cam.near;
    cu.uFar.value = cam.far;
    this._camPos.setFromMatrixPosition(cam.matrixWorld);

    // Far → near, culling volumes that belong to distant interplanetary Sites
    const order = this._order;
    order.length = 0;
    for (const v of nebula.volumes) {
      if (v.distanceTo(this._camPos) <= this._volumeDrawRange(v)) {
        order.push(v);
      }
    }
    order.sort((a, b) => b.distanceTo(this._camPos) - a.distanceTo(this._camPos));

    const uniforms = this.compositeMaterial.uniforms;
    order.forEach((volume, i) => {
      volume.bindCameraUniforms(cu);
      renderer.setRenderTarget(this.lowTargets[i]);
      volume.quad.render(renderer);
      uniforms[`uCloud${i}`].value = this.lowTargets[i].texture;
    });
    uniforms.uCount.value = order.length;

    uniforms.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.compositeQuad.render(renderer);
  }

  dispose() {
    for (const rt of this.lowTargets) rt.dispose();
    this.compositeMaterial.dispose();
    this.compositeQuad.dispose();
  }
}
