import * as THREE from 'three';
import {
  CUBE_FACE_DIR_GLSL,
  bakeShaderToCubeRenderTarget
} from '../rendering/cubeMapBaker.js';

const vertexShader = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vWorldDir = normalize(position);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    // Pin depth to the far plane (z = w) so the sky is never clipped by the far pass's
    // dynamic near plane, which can sit hundreds of km out while orbiting a planet
    vec4 clip = projectionMatrix * mvPos;
    gl_Position = clip.xyww;
  }
`;

// Compact 3D hash (shared by live, baked, and starfield shaders)
const HASH_GLSL = /* glsl */ `
  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }
`;

// 3D value noise + 5-octave FBM (used by live mode and by the one-time cubemap bake pass)
const NOISE_FBM_GLSL = /* glsl */ `
  ${HASH_GLSL}

  float noise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);

    return mix(
      mix(
        mix(hash31(i + vec3(0,0,0)), hash31(i + vec3(1,0,0)), f.x),
        mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x),
        f.y
      ),
      mix(
        mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x),
        mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x),
        f.y
      ),
      f.z
    );
  }

  float fbm(vec3 p) {
    float v = 0.0;
    float amp = 0.52;
    for (int i = 0; i < 5; i++) {
      v += amp * noise(p);
      p = p * 2.06 + vec3(17.1, 31.7, 11.3);
      amp *= 0.49;
    }
    return v;
  }
`;

// Single source of truth for the painterly nebula backdrop (shared by bake & live shaders)
const NEBULA_EVAL_GLSL = /* glsl */ `
  uniform vec3 uDeepColor;
  uniform vec3 uMidColor;
  uniform vec3 uNebulaWarm;
  uniform vec3 uNebulaHot;
  uniform vec3 uNebulaAccent;
  uniform float uNebulaIntensity;
  uniform vec3 uSunDir;

  vec3 evalNebulaBackdrop(vec3 dir, vec3 sunDir, float time) {
    // Subtle galactic diagonal gradient
    float band = 1.0 - abs(dot(dir, normalize(vec3(0.32, 0.86, 0.39))));
    band = pow(max(clamp(band, 0.0, 1.0), 0.0001), 1.6);

    // Domain-warped painterly nebula clouds
    vec3 q = dir * 2.25;
    float warp = fbm(q + vec3(0.0, time * 0.004, 0.0));
    float n1 = fbm(q * 1.4 + vec3(warp * 2.1, -warp * 1.5, warp * 0.9));
    float n2 = fbm(q * 3.1 - vec3(warp * 1.8, warp * 1.4, 0.0));

    // Sunward glow illumination of the nebula
    float sunDot = max(dot(dir, sunDir), 0.0001);
    float sunProximity = pow(sunDot, 1.8);

    // Base rich gradient from deep color to mid teal/crimson
    vec3 col = mix(uDeepColor, uMidColor, smoothstep(0.18, 0.85, n1 * 0.75 + band * 0.45) * uNebulaIntensity);

    // Painterly dark dust filaments (like Homeworld / Blanché smoke ribbons)
    float darkLane = smoothstep(0.56, 0.82, n2) * smoothstep(0.25, 0.75, n1);
    col = mix(col, uDeepColor * 0.48, darkLane * 0.65);

    // Warm sunlit nebula billow
    float warmMask = smoothstep(0.32, 0.82, n1 * 0.7 + sunProximity * 0.55) * (0.45 + 0.55 * band);
    col = mix(col, uNebulaAccent, smoothstep(0.22, 0.75, n2 * band) * 0.52 * uNebulaIntensity);
    col = mix(col, uNebulaWarm, warmMask * 0.78 * uNebulaIntensity);

    // Luminous hot nebula core near the sun
    float hotMask = pow(max(smoothstep(0.42, 0.92, n1 * 0.55 + sunProximity * 0.75), 0.0001), 1.6);
    col = mix(col, uNebulaHot, hotMask * 0.72 * uNebulaIntensity);

    return col;
  }
`;

// Cheap analytical sun/eclipse/starburst + razor-sharp twinkling procedural starfield + dither.
// Runs per-frame in both live and baked modes so stars and solar discs never blur on cubemap texels.
const SUN_AND_STARS_GLSL = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSunColor;
  uniform vec3 uSunHalo;
  uniform float uSunRadius;
  uniform float uSunHaloScale;
  uniform float uSunGlowPower;
  uniform float uSunStarburst;
  uniform float uEclipsed;

  vec3 addSunAndStars(vec3 col, vec3 dir, vec3 sunDir) {
    float sunDot = max(dot(dir, sunDir), 0.0001);

    // Broad atmospheric scattering haze around the star (scaled per map so distant suns stay crisp)
    col += uSunHalo * pow(sunDot, uSunGlowPower) * 0.42 * uSunHaloScale;
    col += uSunColor * pow(sunDot, uSunGlowPower * 5.2) * 0.48 * uSunHaloScale;

    // Crisp star disc or eclipsed sun corona
    float angDist = acos(clamp(dot(dir, sunDir), -1.0, 1.0));
    if (uEclipsed > 0.5) {
      float bodyRadius = 0.088;
      float corona = exp(-max(angDist - bodyRadius, 0.0) * 32.0) * 1.15;
      float rim = smoothstep(bodyRadius + 0.015, bodyRadius, angDist) * smoothstep(bodyRadius - 0.008, bodyRadius, angDist);
      col += uSunHalo * corona + uSunColor * rim * 2.1;
      // Dark eclipsing planet silhouette
      float disc = 1.0 - smoothstep(bodyRadius - 0.003, bodyRadius + 0.002, angDist);
      col = mix(col, uDeepColor * 0.42 + uSunHalo * 0.06, disc);
      // Diamond-ring flare on top-right rim
      vec3 flareDir = normalize(sunDir + vec3(0.062, 0.062, 0.0));
      float flareDot = max(dot(dir, flareDir), 0.0001);
      col += uSunColor * pow(flareDot, 420.0) * 1.8;
    } else {
      float softEdge = max(uSunRadius * 0.34, 0.0032);
      float sunDisc = 1.0 - smoothstep(uSunRadius, uSunRadius + softEdge, angDist);
      // Tight radiant solar corona hugging the distant star disc
      float tightCorona = exp(-max(angDist - uSunRadius, 0.0) / max(uSunRadius * 2.4, 0.012)) * 0.82;
      col += uSunHalo * tightCorona * (0.45 + 0.55 * uSunHaloScale);
      col += uSunColor * (sunDisc * 1.65 + exp(-angDist / max(uSunRadius * 1.15, 0.008)) * 0.55);

      // Optional subtle optical diffraction spike for crisp distant stars
      if (uSunStarburst > 0.01 && angDist < 0.24) {
        vec3 sRight = normalize(cross(abs(sunDir.y) < 0.92 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), sunDir));
        vec3 sUp = cross(sunDir, sRight);
        vec3 delta = dir - sunDir * dot(dir, sunDir);
        float dx = abs(dot(delta, sRight));
        float dy = abs(dot(delta, sUp));
        float horizSpike = exp(-dy * 260.0) * exp(-dx * 16.0);
        float vertSpike = exp(-dx * 320.0) * exp(-dy * 34.0);
        col += uSunColor * (horizSpike * 0.85 + vertSpike * 0.55) * uSunStarburst;
      }
    }

    // Crisp multi-layer procedural starfield
    vec3 starGrid1 = floor(dir * 260.0);
    float s1 = hash31(starGrid1);
    if (s1 > 0.9935) {
      vec3 cellCenter = normalize(starGrid1 + 0.5);
      float d = length(dir - cellCenter) * 260.0;
      float twinkle = 0.75 + 0.25 * sin(uTime * (2.0 + fract(s1 * 73.1) * 3.0) + s1 * 120.0);
      float starBright = smoothstep(0.32, 0.0, d) * twinkle;
      vec3 starTint = mix(vec3(0.75, 0.92, 1.0), vec3(1.0, 0.92, 0.72), fract(s1 * 19.7));
      col += starTint * starBright * (1.2 + fract(s1 * 43.3) * 1.4);
    }

    // Hero bright stars with subtle bloom halo
    vec3 starGrid2 = floor(dir * 95.0);
    float s2 = hash31(starGrid2 + 19.3);
    if (s2 > 0.9965) {
      vec3 cellCenter = normalize(starGrid2 + 0.5);
      float d = length(dir - cellCenter) * 95.0;
      float twinkle = 0.8 + 0.2 * sin(uTime * 1.8 + s2 * 88.0);
      float core = smoothstep(0.18, 0.0, d);
      float halo = smoothstep(0.45, 0.0, d) * 0.35;
      col += mix(uSunColor, vec3(0.85, 0.97, 1.0), fract(s2 * 31.1)) * (core * 2.2 + halo) * twinkle;
    }

    // Subtle painterly paper/film dither to prevent gradient banding
    float dither = (hash31(dir * 900.0 + fract(uTime)) - 0.5) * 0.012;
    col += dither;

    return col;
  }
`;

// One-time GPU cubemap bake shader for the expensive 15-octave FBM nebula backdrop
const bakeNebulaFragmentShader = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  ${CUBE_FACE_DIR_GLSL}
  ${NOISE_FBM_GLSL}
  ${NEBULA_EVAL_GLSL}

  void main() {
    vec3 dir = cubeFaceDir(vUv, uFace);
    vec3 col = evalNebulaBackdrop(dir, normalize(uSunDir), 0.0);
    gl_FragColor = vec4(col, 1.0);
  }
`;

// Fast runtime fragment shader: 1 cubemap lookup for the nebula + razor-sharp analytical sun & stars
const bakedRuntimeFragmentShader = /* glsl */ `
  precision highp float;
  varying vec3 vWorldDir;
  uniform samplerCube uNebulaCube;
  uniform vec3 uDeepColor;
  uniform vec3 uSunDir;
  ${HASH_GLSL}
  ${SUN_AND_STARS_GLSL}

  void main() {
    vec3 dir = normalize(vWorldDir);
    vec3 sunDir = normalize(uSunDir);
    vec3 col = textureCube(uNebulaCube, dir).rgb;
    col = addSunAndStars(col, dir, sunDir);
    gl_FragColor = vec4(col, 1.0);
  }
`;

// Original full per-pixel live procedural shader (used when bake: false for direct iteration/comparison)
const liveFragmentShader = /* glsl */ `
  precision highp float;
  varying vec3 vWorldDir;
  ${NOISE_FBM_GLSL}
  ${NEBULA_EVAL_GLSL}
  ${SUN_AND_STARS_GLSL}

  void main() {
    vec3 dir = normalize(vWorldDir);
    vec3 sunDir = normalize(uSunDir);
    vec3 col = evalNebulaBackdrop(dir, sunDir, uTime);
    col = addSunAndStars(col, dir, sunDir);
    gl_FragColor = vec4(col, 1.0);
  }
`;

export function createNebulaSkybox(sector, { renderer = null, isMobile = false, bake = true } = {}) {
  const geo = new THREE.SphereGeometry(15000, 48, 32);
  const useBaked = Boolean(bake && renderer);
  const cubeSize = isMobile ? 256 : 512;

  const uniforms = {
    uTime: { value: 0 },
    uNebulaCube: { value: null },
    uDeepColor: { value: new THREE.Color(sector.sky.deepColor) },
    uMidColor: { value: new THREE.Color(sector.sky.midColor) },
    uNebulaWarm: { value: new THREE.Color(sector.sky.nebulaWarm) },
    uNebulaHot: { value: new THREE.Color(sector.sky.nebulaHot) },
    uNebulaAccent: { value: new THREE.Color(sector.sky.nebulaAccent) },
    uNebulaIntensity: { value: sector.sky.nebulaIntensity ?? 1.0 },
    uSunDir: { value: new THREE.Vector3(...sector.sky.sunDir).normalize() },
    uSunColor: { value: new THREE.Color(sector.sky.sunColor) },
    uSunHalo: { value: new THREE.Color(sector.sky.sunHalo) },
    uSunRadius: { value: sector.sky.sunAngularRadius ?? 0.036 },
    uSunHaloScale: { value: sector.sky.sunHaloScale ?? 1.0 },
    uSunGlowPower: { value: sector.sky.sunGlowPower ?? 6.0 },
    uSunStarburst: { value: sector.sky.sunStarburst ?? 0.0 },
    uEclipsed: { value: sector.sky.eclipsed ? 1.0 : 0.0 }
  };

  let nebulaCubeRT = null;

  const bakeNebula = () => {
    if (!useBaked) return;
    nebulaCubeRT = bakeShaderToCubeRenderTarget(renderer, {
      size: cubeSize,
      type: THREE.HalfFloatType,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      fragmentShader: bakeNebulaFragmentShader,
      uniforms: {
        uDeepColor: uniforms.uDeepColor,
        uMidColor: uniforms.uMidColor,
        uNebulaWarm: uniforms.uNebulaWarm,
        uNebulaHot: uniforms.uNebulaHot,
        uNebulaAccent: uniforms.uNebulaAccent,
        uNebulaIntensity: uniforms.uNebulaIntensity,
        uSunDir: uniforms.uSunDir
      },
      existingTarget: nebulaCubeRT
    });
    uniforms.uNebulaCube.value = nebulaCubeRT.texture;
  };

  bakeNebula();

  const mat = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader: useBaked ? bakedRuntimeFragmentShader : liveFragmentShader,
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;

  let bakedSectorId = sector.id;

  const applyMap = (newSector) => {
    uniforms.uDeepColor.value.set(newSector.sky.deepColor);
    uniforms.uMidColor.value.set(newSector.sky.midColor);
    uniforms.uNebulaWarm.value.set(newSector.sky.nebulaWarm);
    uniforms.uNebulaHot.value.set(newSector.sky.nebulaHot);
    uniforms.uNebulaAccent.value.set(newSector.sky.nebulaAccent);
    uniforms.uNebulaIntensity.value = newSector.sky.nebulaIntensity ?? 1.0;
    uniforms.uSunDir.value.set(...newSector.sky.sunDir).normalize();
    uniforms.uSunColor.value.set(newSector.sky.sunColor);
    uniforms.uSunHalo.value.set(newSector.sky.sunHalo);
    uniforms.uSunRadius.value = newSector.sky.sunAngularRadius ?? 0.036;
    uniforms.uSunHaloScale.value = newSector.sky.sunHaloScale ?? 1.0;
    uniforms.uSunGlowPower.value = newSector.sky.sunGlowPower ?? 6.0;
    uniforms.uSunStarburst.value = newSector.sky.sunStarburst ?? 0.0;
    uniforms.uEclipsed.value = newSector.sky.eclipsed ? 1.0 : 0.0;

    if (useBaked && bakedSectorId !== newSector.id) {
      bakeNebula();
      bakedSectorId = newSector.id;
    }
  };

  return {
    mesh,
    uniforms,
    isBaked: useBaked,
    applyMap,
    applySector: applyMap,
    rebake: bakeNebula,
    dispose() {
      nebulaCubeRT?.dispose();
      nebulaCubeRT = null;
      geo.dispose();
      mat.dispose();
    },
    update(dt, cameraPos) {
      uniforms.uTime.value += dt;
      mesh.position.copy(cameraPos);
    }
  };
}
