import * as THREE from 'three';
import { createPlanetTexture } from '../textures/proceduralTextures.js';
import {
  CUBE_FACE_DIR_GLSL,
  bakeShaderToCubeRenderTarget
} from '../rendering/cubeMapBaker.js';

const NOISE_GLSL = /* glsl */ `
  float pHash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float pNoise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);

    return mix(
      mix(
        mix(pHash31(i + vec3(0.0, 0.0, 0.0)), pHash31(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(pHash31(i + vec3(0.0, 1.0, 0.0)), pHash31(i + vec3(1.0, 1.0, 0.0)), f.x),
        f.y
      ),
      mix(
        mix(pHash31(i + vec3(0.0, 0.0, 1.0)), pHash31(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(pHash31(i + vec3(0.0, 1.0, 1.0)), pHash31(i + vec3(1.0, 1.0, 1.0)), f.x),
        f.y
      ),
      f.z
    );
  }

  float pFbm4(vec3 p) {
    float v = 0.0;
    float amp = 0.52;
    for (int i = 0; i < 4; i++) {
      v += amp * pNoise(p);
      p = p * 2.08 + vec3(13.7, 29.3, 7.9);
      amp *= 0.49;
    }
    return v;
  }

  float pFbm5(vec3 p) {
    float v = 0.0;
    float amp = 0.52;
    for (int i = 0; i < 5; i++) {
      v += amp * pNoise(p);
      p = p * 2.06 + vec3(19.1, 11.7, 23.3);
      amp *= 0.48;
    }
    return v;
  }

  float pFbm6(vec3 p) {
    float v = 0.0;
    float amp = 0.50;
    for (int i = 0; i < 6; i++) {
      v += amp * pNoise(p);
      p = p * 2.12 + vec3(17.3, 29.7, 11.9);
      amp *= 0.49;
    }
    return v;
  }
`;

// Single source of truth for colossal planet terrain elevation, biome albedo & relief normal.
// Shared between the one-time cubemap baker (baked mode) and the live fragment shader (bake: false).
const PLANET_TERRAIN_GLSL = /* glsl */ `
  uniform vec3 uSeedOffset;
  uniform vec3 uOceanColor;
  uniform vec3 uShallowColor;
  uniform vec3 uLandColor;
  uniform vec3 uHighlandColor;
  uniform vec3 uPolarColor;

  float evalTerrain(vec3 p) {
    // High-frequency multi-scale continents, archipelagos & mountain spines sell colossal planetary scale
    vec3 q = p * 7.8 + uSeedOffset;
    float warp = pFbm4(q * 0.65 + vec3(4.1, -2.3, 1.7));
    float cont = pFbm6(q + vec3(warp * 1.15, -warp * 0.95, warp * 0.85));
    float ridge = 1.0 - abs(pNoise(q * 2.8 + warp * 1.3) * 2.0 - 1.0);
    ridge = ridge * ridge;
    float fine = pFbm4(q * 6.5 - warp * 1.1);
    return cont * 0.72 + ridge * 0.18 + fine * 0.12;
  }

  vec3 evalSurfaceAlbedo(vec3 p, float h, out float isLand, out float polar) {
    float lat = abs(p.y);
    float seaLevel = 0.525;
    isLand = smoothstep(seaLevel - 0.009, seaLevel + 0.015, h);
    float coastal = smoothstep(seaLevel - 0.075, seaLevel, h) * (1.0 - isLand);
    float highland = smoothstep(seaLevel + 0.045, seaLevel + 0.19, h);
    polar = smoothstep(0.75, 0.91, lat + (h - 0.5) * 0.2);

    // Deep cerulean oceans, glowing turquoise coastal shelves, detailed continental terrain & snow ridges
    float bathy = pFbm4(p * 18.0 + uSeedOffset);
    vec3 waterCol = mix(uOceanColor, uShallowColor, coastal * 0.96 + smoothstep(0.42, seaLevel, h) * 0.32 + bathy * 0.14);
    float strata = pFbm4(p * 34.0 + uSeedOffset);
    vec3 landCol = mix(uLandColor, uHighlandColor, highland * 0.8 + strata * 0.34);
    // Subtle green-teal biome basins in coastal lowlands matching map's cerulean-teal aesthetic
    landCol = mix(landCol, uShallowColor * 0.75, (1.0 - highland) * smoothstep(0.42, 0.75, strata) * 0.36);
    vec3 albedo = mix(waterCol, landCol, isLand);
    return mix(albedo, uPolarColor, polar * 0.86);
  }

  vec3 evalLocalReliefNormal(vec3 p, float h, float isLand) {
    float eps = 0.0045;
    vec3 t1 = normalize(abs(p.y) < 0.92 ? cross(vec3(0.0, 1.0, 0.0), p) : cross(vec3(1.0, 0.0, 0.0), p));
    vec3 t2 = cross(p, t1);
    float h1 = evalTerrain(normalize(p + t1 * eps));
    float h2 = evalTerrain(normalize(p + t2 * eps));
    float reliefScale = isLand * 2.6;
    return normalize(p - t1 * (h1 - h) * reliefScale - t2 * (h2 - h) * reliefScale);
  }

  float evalNightGlints(vec3 p, float isLand, float polar) {
    float cityNoise = pNoise(p * 52.0 + uSeedOffset) * pNoise(p * 21.0 - uSeedOffset);
    return smoothstep(0.56, 0.72, cityNoise) * isLand * (1.0 - polar);
  }
`;

// Single source of truth for cyclonic planetary cloud density (shared by bake & live shaders)
const PLANET_CLOUD_GLSL = /* glsl */ `
  uniform vec3 uSeedOffset;
  uniform float uStormIntensity;

  float evalClouds(vec3 p, float t) {
    // Gentle, natural planetary jet-stream flow (NO harsh latitude stretching!)
    float lat = p.y;
    float jetTwist = sin(lat * 3.8 + 0.5) * 0.22 + cos(lat * 7.0) * 0.07;
    float ca = cos(jetTwist);
    float sa = sin(jetTwist);
    vec3 sheared = vec3(p.x * ca - p.z * sa, p.y * 1.18, p.x * sa + p.z * ca);

    // Multi-scale crisp cloud fronts, cyclonic eddies & wispy cirrus streaks sell immense world scale
    vec3 q = sheared * 8.2 + uSeedOffset * 0.5 + vec3(t * 0.009, 0.0, -t * 0.005);
    float w1 = pFbm4(q * 0.75);
    float w2 = pFbm4(q * 1.65 + vec3(w1 * 1.85, -w1 * 1.05, w1 * 1.55));

    float macroFronts = pFbm6(q * 0.92 + vec3(w2 * 2.1, w1 * 0.85, -w2 * 1.75));
    float fineCells = pFbm4(q * 3.6 - vec3(w1 * 1.4, w2 * 0.9, w2 * 1.3));

    // Carve crisp openings between sweeping cloud decks so oceans & continents shine through
    float density = smoothstep(0.49, 0.77, macroFronts * 0.74 + fineCells * 0.30);
    return clamp(density * uStormIntensity, 0.0, 1.0);
  }
`;

// Shared dynamic planetary surface lighting (used identically by baked & live surface shaders)
const PLANET_SURFACE_LIGHTING_GLSL = /* glsl */ `
  vec3 shadePlanetSurface(
    vec3 n,
    vec3 litNormal,
    vec3 v,
    vec3 l,
    vec3 albedo,
    float isLand,
    float polar,
    float cloudDens,
    float glintMask
  ) {
    float ndlRaw = dot(n, l);
    float ndl = dot(litNormal, l);
    float diffuse = smoothstep(-0.18, 0.74, ndl);

    float cloudShadow = 1.0 - cloudDens * 0.30 * smoothstep(-0.08, 0.35, ndlRaw);

    // Day vs night lighting with crisp sunlit readability
    vec3 nightCol = albedo * 0.07 + uShadowTint * 0.45;
    vec3 dayCol = albedo * (0.36 + 1.18 * diffuse) * cloudShadow;
    vec3 col = mix(nightCol, dayCol, smoothstep(-0.22, 0.16, ndlRaw));

    // Warm sunlit ocean specular shimmer
    vec3 halfVec = normalize(l + v);
    float spec = pow(max(dot(n, halfVec), 0.0), 42.0) * (1.0 - isLand) * (1.0 - polar * 0.85) * cloudShadow;
    float broadSpec = pow(max(dot(n, halfVec), 0.0), 9.0) * (1.0 - isLand) * 0.2 * cloudShadow;
    float dayMask = smoothstep(-0.08, 0.32, ndlRaw);
    col += mix(uRayleighInner, vec3(1.0, 0.95, 0.84), 0.7) * (spec * 0.75 + broadSpec) * dayMask;

    // Twilight sunset band along the day/night terminator
    float terminatorBand = exp(-pow((ndlRaw - 0.03) * 5.2, 2.0));
    col += uTerminatorColor * terminatorBand * (0.26 + 0.14 * (1.0 - isLand)) * uAtmoDensity;

    // Atmospheric aerial perspective / limb in-scattering across the curving horizon
    float ndv = max(dot(n, v), 0.0);
    float limb = pow(max(1.0 - ndv, 0.0001), 2.55);
    float sharpRim = pow(max(1.0 - ndv, 0.0001), 5.2);

    vec3 atmoDayCol = mix(uRayleighOuter, uRayleighInner, pow(max(1.0 - ndv, 0.0001), 1.25));
    vec3 atmoScatterCol = mix(atmoDayCol, uTerminatorColor, terminatorBand * 0.62);
    float sunLimbBoost = smoothstep(-0.35, 0.55, ndlRaw);

    // Smooth aerial perspective makes distant continents soften into glowing cerulean horizon mist
    col = mix(col, atmoScatterCol * (0.48 + 0.65 * sunLimbBoost), clamp(limb * 0.68 * uAtmoDensity, 0.0, 0.82));
    col += atmoScatterCol * sharpRim * (0.16 + 0.45 * sunLimbBoost) * uAtmoDensity;

    // Subtle nocturnal glints on deep night side
    float nightMask = smoothstep(-0.14, -0.45, ndlRaw);
    col += uTerminatorColor * glintMask * nightMask * 0.55;

    return col;
  }
`;

// Shared dynamic cloud deck lighting (used identically by baked & live cloud shaders)
const PLANET_CLOUD_LIGHTING_GLSL = /* glsl */ `
  vec4 shadePlanetCloud(vec3 n, vec3 v, vec3 l, float d, float dSun) {
    float puffHighlight = clamp((d - dSun) * 3.2 + 0.6, 0.0, 1.0);

    float ndl = dot(n, l);
    float dayLit = smoothstep(-0.22, 0.52, ndl);
    float terminator = exp(-pow((ndl - 0.04) * 4.8, 2.0));

    // Bright sunlit ivory-aqua cloud tops, cerulean-slate undersides, warm amber sunset edges
    vec3 litCloud = mix(uCloudShadowColor * 1.35, uCloudColor * 1.18, puffHighlight * 0.82 + 0.18);
    litCloud = mix(litCloud, uTerminatorColor * 1.32, terminator * 0.72);
    vec3 darkCloud = uCloudShadowColor * 0.22;
    vec3 col = mix(darkCloud, litCloud, dayLit);

    // Soft luminous atmospheric scatter near the curved horizon
    float ndv = max(dot(n, v), 0.0);
    float fresnel = pow(max(1.0 - ndv, 0.0001), 3.0);
    vec3 rimTint = mix(uRayleighInner, uTerminatorColor, terminator * 0.52);
    col = mix(col, rimTint * (0.45 + 0.58 * dayLit), fresnel * 0.52);

    float alpha = d * (0.72 + 0.18 * fresnel) * (0.24 + 0.76 * smoothstep(-0.34, 0.18, ndl));
    return vec4(col, clamp(alpha, 0.0, 0.94));
  }
`;

const SURFACE_BAKE_ALBEDO_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  ${CUBE_FACE_DIR_GLSL}
  ${NOISE_GLSL}
  ${PLANET_TERRAIN_GLSL}

  void main() {
    vec3 p = cubeFaceDir(vUv, uFace);
    float h = evalTerrain(p);
    float isLand;
    float polar;
    vec3 albedo = evalSurfaceAlbedo(p, h, isLand, polar);
    gl_FragColor = vec4(albedo, isLand);
  }
`;

const SURFACE_BAKE_NORMAL_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  ${CUBE_FACE_DIR_GLSL}
  ${NOISE_GLSL}
  ${PLANET_TERRAIN_GLSL}

  void main() {
    vec3 p = cubeFaceDir(vUv, uFace);
    float h = evalTerrain(p);
    float seaLevel = 0.525;
    float isLand = smoothstep(seaLevel - 0.009, seaLevel + 0.015, h);
    float polar = smoothstep(0.75, 0.91, abs(p.y) + (h - 0.5) * 0.2);
    vec3 localN = evalLocalReliefNormal(p, h, isLand);
    float glints = evalNightGlints(p, isLand, polar);
    gl_FragColor = vec4(localN * 0.5 + 0.5, glints);
  }
`;

const CLOUD_BAKE_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  ${CUBE_FACE_DIR_GLSL}
  ${NOISE_GLSL}
  ${PLANET_CLOUD_GLSL}

  void main() {
    vec3 p = cubeFaceDir(vUv, uFace);
    float d = evalClouds(p, 0.0);
    gl_FragColor = vec4(d, d, d, 1.0);
  }
`;

const SURFACE_BAKED_RUNTIME_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vLocalDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  uniform samplerCube uSurfaceAlbedoCube;
  uniform samplerCube uSurfaceNormalCube;
  uniform samplerCube uCloudCube;
  uniform mat3 uSurfaceRot;
  uniform float uCloudDeltaYaw;
  uniform vec3 uSunDir;
  uniform vec3 uShadowTint;
  uniform vec3 uRayleighInner;
  uniform vec3 uRayleighOuter;
  uniform vec3 uTerminatorColor;
  uniform float uAtmoDensity;

  ${PLANET_SURFACE_LIGHTING_GLSL}

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 l = normalize(uSunDir);
    vec3 p = normalize(vLocalDir);

    vec4 surfA = textureCube(uSurfaceAlbedoCube, p);
    vec4 surfN = textureCube(uSurfaceNormalCube, p);
    vec3 albedo = surfA.rgb;
    float isLand = surfA.a;
    float polar = smoothstep(0.75, 0.91, abs(p.y));

    vec3 localLitN = normalize(surfN.rgb * 2.0 - 1.0);
    vec3 litNormal = normalize(uSurfaceRot * localLitN);

    // Sample cast cloud shadows directly from the baked cloud deck rotated into lockstep
    float ca = cos(uCloudDeltaYaw);
    float sa = sin(uCloudDeltaYaw);
    vec3 cloudDir = vec3(p.x * ca + p.z * sa, p.y, -p.x * sa + p.z * ca);
    float cloudDens = textureCube(uCloudCube, cloudDir).r;

    vec3 col = shadePlanetSurface(n, litNormal, v, l, albedo, isLand, polar, cloudDens, surfN.a);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const SURFACE_LIVE_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vLocalDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  uniform vec3 uSunDir;
  uniform float uTime;
  uniform vec3 uShadowTint;
  uniform vec3 uRayleighInner;
  uniform vec3 uRayleighOuter;
  uniform vec3 uTerminatorColor;
  uniform vec3 uCloudShadowColor;
  uniform float uAtmoDensity;

  ${NOISE_GLSL}
  ${PLANET_TERRAIN_GLSL}
  ${PLANET_SURFACE_LIGHTING_GLSL}

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 l = normalize(uSunDir);
    vec3 p = normalize(vLocalDir);

    float h = evalTerrain(p);
    float isLand;
    float polar;
    vec3 albedo = evalSurfaceAlbedo(p, h, isLand, polar);

    // Perturb lighting normal on land for crisp topographic relief
    float eps = 0.0045;
    vec3 t1 = normalize(abs(p.y) < 0.92 ? cross(vec3(0.0, 1.0, 0.0), p) : cross(vec3(1.0, 0.0, 0.0), p));
    vec3 t2 = cross(p, t1);
    float h1 = evalTerrain(normalize(p + t1 * eps));
    float h2 = evalTerrain(normalize(p + t2 * eps));
    vec3 worldT1 = normalize(abs(n.y) < 0.92 ? cross(vec3(0.0, 1.0, 0.0), n) : cross(vec3(1.0, 0.0, 0.0), n));
    vec3 worldT2 = cross(n, worldT1);
    float reliefScale = isLand * 2.6;
    vec3 litNormal = normalize(n - worldT1 * (h1 - h) * reliefScale - worldT2 * (h2 - h) * reliefScale);

    // Soft cast cloud shadows matching the unstretched swirling weather deck above
    vec3 cloudP = p * 7.6 + vec3(uTime * 0.006, 0.0, -uTime * 0.004);
    float swirl = pFbm4(cloudP * 0.75);
    float cloudDens = smoothstep(0.47, 0.74, pFbm4(cloudP + vec3(swirl * 1.4, -swirl * 0.8, swirl * 1.2)));

    float glints = evalNightGlints(p, isLand, polar);
    vec3 col = shadePlanetSurface(n, litNormal, v, l, albedo, isLand, polar, cloudDens, glints);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const CLOUD_BAKED_RUNTIME_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vLocalDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  uniform samplerCube uCloudCube;
  uniform vec3 uSunDir;
  uniform vec3 uLocalSunDir;
  uniform vec3 uCloudColor;
  uniform vec3 uCloudShadowColor;
  uniform vec3 uRayleighInner;
  uniform vec3 uTerminatorColor;

  ${PLANET_CLOUD_LIGHTING_GLSL}

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 l = normalize(uSunDir);
    vec3 p = normalize(vLocalDir);

    float d = textureCube(uCloudCube, p).r;
    if (d < 0.015) discard;

    // Sample slightly sunward in local cloud space for crisp 3D volumetric cloud-top relief
    float dSun = textureCube(uCloudCube, normalize(p + uLocalSunDir * 0.008)).r;
    gl_FragColor = shadePlanetCloud(n, v, l, d, dSun);
  }
`;

const CLOUD_LIVE_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vLocalDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  uniform vec3 uSunDir;
  uniform float uTime;
  uniform vec3 uCloudColor;
  uniform vec3 uCloudShadowColor;
  uniform vec3 uRayleighInner;
  uniform vec3 uTerminatorColor;

  ${NOISE_GLSL}
  ${PLANET_CLOUD_GLSL}
  ${PLANET_CLOUD_LIGHTING_GLSL}

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 l = normalize(uSunDir);
    vec3 p = normalize(vLocalDir);

    float d = evalClouds(p, uTime);
    if (d < 0.015) discard;

    // Sample slightly sunward for crisp 3D volumetric cloud-top relief
    float dSun = evalClouds(normalize(p + l * 0.008), uTime);
    gl_FragColor = shadePlanetCloud(n, v, l, d, dSun);
  }
`;

const PLANET_SPHERE_VERT = /* glsl */ `
  varying vec3 vLocalDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  void main() {
    vLocalDir = normalize(position);
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const _tmpQuat = new THREE.Quaternion();
const _tmpMat4 = new THREE.Matrix4();

/**
 * Builds a colossal, close-orbit procedural planet with:
 *  1. High-resolution 3D-noise planetary surface (zero UV seams, oceanic specular glint,
 *     relief micro-shading, cast cloud shadows, twilight terminator scattering, aerial perspective)
 *  2. Animated swirling cyclonic volumetric cloud deck with sunlit crests and copper-amber sunsets
 *  3. Physically-inspired ray-marched Rayleigh + Mie outer atmosphere limb halo with subtle
 *     shimmering high-altitude ionospheric/aurora bands harmonized to the map palette.
 *
 * When `bake: true` (default) and `renderer` is provided, the expensive 3D FBM terrain,
 * relief normals, and cyclonic cloud deck are baked once on the GPU into seamless cubemaps,
 * eliminating ~99 per-pixel 3D noise evaluations per frame while preserving full dynamic
 * lighting, rotation, axial tilt, and live iteration on the source GLSL shaders.
 */
function createColossalAtmoPlanet(cfg, sunDirVec, { renderer = null, isMobile = false, bake = true } = {}) {
  const group = new THREE.Group();
  const radius = cfg.radius;
  const atmo = cfg.atmosphere || {};
  const cloudScale = atmo.cloudScale || 1.0075;
  const shellScale = atmo.shellScale || 1.072;
  const sunDirNorm = sunDirVec.clone().normalize();
  const seedOffset = new THREE.Vector3(
    ((cfg.seed || 42) * 1.37) % 19,
    ((cfg.seed || 42) * 2.71) % 23,
    ((cfg.seed || 42) * 0.89) % 17
  );
  const useBaked = Boolean(bake && renderer);
  const cubeSize = isMobile ? 512 : 1024;

  // Inner spinning pivot so axial tilt applies cleanly to surface & clouds
  const tiltPivot = new THREE.Group();
  if (cfg.axialTilt) {
    tiltPivot.rotation.set(...cfg.axialTilt);
  }
  group.add(tiltPivot);

  // ---------- 1. Procedural / GPU-Baked Planetary Surface ----------
  const surfaceGeo = new THREE.SphereGeometry(radius, 128, 96);
  const surfaceUniforms = {
    uSurfaceAlbedoCube: { value: null },
    uSurfaceNormalCube: { value: null },
    uCloudCube: { value: null },
    uSurfaceRot: { value: new THREE.Matrix3() },
    uCloudDeltaYaw: { value: 0 },
    uSunDir: { value: sunDirNorm.clone() },
    uTime: { value: 0 },
    uSeedOffset: { value: seedOffset },
    uOceanColor: { value: new THREE.Color(cfg.oceanColor || '#092338') },
    uShallowColor: { value: new THREE.Color(cfg.shallowColor || '#17546e') },
    uLandColor: { value: new THREE.Color(cfg.landColor || '#7a634b') },
    uHighlandColor: { value: new THREE.Color(cfg.highlandColor || '#c29d6b') },
    uPolarColor: { value: new THREE.Color(cfg.polarColor || '#cfdce3') },
    uShadowTint: { value: new THREE.Color(cfg.shadowTint || '#030d1a') },
    uRayleighInner: { value: new THREE.Color(atmo.rayleighInner || '#5ce0f5') },
    uRayleighOuter: { value: new THREE.Color(atmo.rayleighOuter || '#1c63a6') },
    uTerminatorColor: { value: new THREE.Color(atmo.terminatorColor || '#e8823c') },
    uCloudShadowColor: { value: new THREE.Color(atmo.cloudShadowColor || '#133147') },
    uAtmoDensity: { value: atmo.density ?? 1.15 }
  };

  // ---------- 2. Swirling Cyclonic Cloud Deck ----------
  const cloudGeo = new THREE.SphereGeometry(radius * cloudScale, 112, 84);
  const cloudUniforms = {
    uCloudCube: { value: null },
    uSunDir: { value: sunDirNorm.clone() },
    uLocalSunDir: { value: sunDirNorm.clone() },
    uTime: { value: 0 },
    uSeedOffset: { value: seedOffset },
    uCloudColor: { value: new THREE.Color(atmo.cloudColor || '#f2ead8') },
    uCloudShadowColor: { value: new THREE.Color(atmo.cloudShadowColor || '#133147') },
    uRayleighInner: { value: new THREE.Color(atmo.rayleighInner || '#5ce0f5') },
    uTerminatorColor: { value: new THREE.Color(atmo.terminatorColor || '#e8823c') },
    uStormIntensity: { value: atmo.stormIntensity ?? 1.0 }
  };

  let albedoCubeRT = null;
  let normalCubeRT = null;
  let cloudCubeRT = null;

  const bakePlanetCubemaps = () => {
    if (!useBaked) return;

    const terrainUniforms = {
      uSeedOffset: surfaceUniforms.uSeedOffset,
      uOceanColor: surfaceUniforms.uOceanColor,
      uShallowColor: surfaceUniforms.uShallowColor,
      uLandColor: surfaceUniforms.uLandColor,
      uHighlandColor: surfaceUniforms.uHighlandColor,
      uPolarColor: surfaceUniforms.uPolarColor
    };

    albedoCubeRT = bakeShaderToCubeRenderTarget(renderer, {
      size: cubeSize,
      type: THREE.UnsignedByteType,
      generateMipmaps: true,
      fragmentShader: SURFACE_BAKE_ALBEDO_FRAG,
      uniforms: terrainUniforms,
      existingTarget: albedoCubeRT
    });

    normalCubeRT = bakeShaderToCubeRenderTarget(renderer, {
      size: cubeSize,
      type: THREE.UnsignedByteType,
      generateMipmaps: true,
      fragmentShader: SURFACE_BAKE_NORMAL_FRAG,
      uniforms: terrainUniforms,
      existingTarget: normalCubeRT
    });

    cloudCubeRT = bakeShaderToCubeRenderTarget(renderer, {
      size: cubeSize,
      type: THREE.UnsignedByteType,
      generateMipmaps: true,
      fragmentShader: CLOUD_BAKE_FRAG,
      uniforms: {
        uSeedOffset: cloudUniforms.uSeedOffset,
        uStormIntensity: cloudUniforms.uStormIntensity
      },
      existingTarget: cloudCubeRT
    });

    surfaceUniforms.uSurfaceAlbedoCube.value = albedoCubeRT.texture;
    surfaceUniforms.uSurfaceNormalCube.value = normalCubeRT.texture;
    surfaceUniforms.uCloudCube.value = cloudCubeRT.texture;
    cloudUniforms.uCloudCube.value = cloudCubeRT.texture;
  };

  bakePlanetCubemaps();

  const surfaceMat = new THREE.ShaderMaterial({
    uniforms: surfaceUniforms,
    vertexShader: PLANET_SPHERE_VERT,
    fragmentShader: useBaked ? SURFACE_BAKED_RUNTIME_FRAG : SURFACE_LIVE_FRAG,
    fog: false
  });

  const planet = new THREE.Mesh(surfaceGeo, surfaceMat);
  tiltPivot.add(planet);

  const cloudMat = new THREE.ShaderMaterial({
    uniforms: cloudUniforms,
    vertexShader: PLANET_SPHERE_VERT,
    fragmentShader: useBaked ? CLOUD_BAKED_RUNTIME_FRAG : CLOUD_LIVE_FRAG,
    transparent: true,
    depthWrite: false,
    fog: false
  });

  const cloudMesh = new THREE.Mesh(cloudGeo, cloudMat);
  tiltPivot.add(cloudMesh);

  const syncBakedRotationUniforms = () => {
    if (!useBaked) return;
    group.updateMatrixWorld(true);
    planet.getWorldQuaternion(_tmpQuat);
    _tmpMat4.makeRotationFromQuaternion(_tmpQuat);
    surfaceUniforms.uSurfaceRot.value.setFromMatrix4(_tmpMat4);
    surfaceUniforms.uCloudDeltaYaw.value = planet.rotation.y - cloudMesh.rotation.y;

    cloudMesh.getWorldQuaternion(_tmpQuat).invert();
    cloudUniforms.uLocalSunDir.value.copy(sunDirNorm).applyQuaternion(_tmpQuat).normalize();
  };
  syncBakedRotationUniforms();

  // ---------- 3. Volumetric Optical-Depth Rayleigh/Mie + Aurora Atmosphere Shell ----------
  const atmoRadius = radius * shellScale;
  const atmoGeo = new THREE.SphereGeometry(atmoRadius, 128, 96);
  const atmoUniforms = {
    uPlanetCenter: { value: new THREE.Vector3(...cfg.position) },
    uPlanetRadius: { value: radius },
    uAtmoRadius: { value: atmoRadius },
    uSunDir: { value: sunDirNorm.clone() },
    uTime: { value: 0 },
    uRayleighInner: { value: new THREE.Color(atmo.rayleighInner || '#5ce0f5') },
    uRayleighOuter: { value: new THREE.Color(atmo.rayleighOuter || '#1c63a6') },
    uTerminatorColor: { value: new THREE.Color(atmo.terminatorColor || '#e8823c') },
    uAuroraColor: { value: new THREE.Color(atmo.auroraColor || '#7af2d8') },
    uAuroraSecondary: { value: new THREE.Color(atmo.auroraSecondary || '#f0c26e') },
    uDensity: { value: atmo.density ?? 1.18 },
    uAuroraStrength: { value: atmo.auroraStrength ?? 0.55 }
  };

  const atmoMat = new THREE.ShaderMaterial({
    uniforms: atmoUniforms,
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vWorldPos;

      uniform vec3 uPlanetCenter;
      uniform float uPlanetRadius;
      uniform float uAtmoRadius;
      uniform vec3 uSunDir;
      uniform float uTime;
      uniform vec3 uRayleighInner;
      uniform vec3 uRayleighOuter;
      uniform vec3 uTerminatorColor;
      uniform vec3 uAuroraColor;
      uniform vec3 uAuroraSecondary;
      uniform float uDensity;
      uniform float uAuroraStrength;

      vec2 raySphere(vec3 ro, vec3 rd, vec3 center, float r) {
        vec3 oc = ro - center;
        float b = dot(oc, rd);
        float c = dot(oc, oc) - r * r;
        float disc = b * b - c;
        if (disc < 0.0) return vec2(-1.0);
        float s = sqrt(disc);
        return vec2(-b - s, -b + s);
      }

      void main() {
        vec3 ro = cameraPosition;
        vec3 rd = normalize(vWorldPos - cameraPosition);
        vec3 sunDir = normalize(uSunDir);

        vec2 hitAtmo = raySphere(ro, rd, uPlanetCenter, uAtmoRadius);
        if (hitAtmo.y <= 0.0) discard;

        float tStart = max(hitAtmo.x, 0.0);
        float tEnd = hitAtmo.y;

        // If ray hits solid surface (handled mostly by depth test, clamp for safety when inside shell)
        vec2 hitSurf = raySphere(ro, rd, uPlanetCenter, uPlanetRadius * 0.999);
        if (hitSurf.x > 0.0) {
          tEnd = min(tEnd, hitSurf.x);
        }

        float segLen = max(tEnd - tStart, 0.0);
        if (segLen <= 0.001) discard;

        float atmoThick = max(uAtmoRadius - uPlanetRadius, 1.0);

        // Closest approach altitude along the ray for ultra-smooth outer falloff
        vec3 midClosest = ro + rd * clamp(-dot(ro - uPlanetCenter, rd), tStart, tEnd);
        float minAlt = clamp((length(midClosest - uPlanetCenter) - uPlanetRadius) / atmoThick, 0.0, 1.0);

        const int STEPS = 8;
        float dt = segLen / float(STEPS);
        vec3 scatterSum = vec3(0.0);
        vec3 auroraSum = vec3(0.0);
        float opticalDepth = 0.0;

        for (int i = 0; i < STEPS; i++) {
          float t = tStart + (float(i) + 0.5) * dt;
          vec3 samplePos = ro + rd * t;
          vec3 radial = samplePos - uPlanetCenter;
          float dist = length(radial);
          vec3 radialDir = radial / max(dist, 0.001);

          float h = clamp((dist - uPlanetRadius) / atmoThick, 0.0, 1.0);
          float rayleighRho = exp(-h * 4.6) * (1.0 - h * h);
          float mieRho = exp(-h * 11.0) * (1.0 - h);

          float sunElev = dot(radialDir, sunDir);
          float dayFactor = smoothstep(-0.34, 0.36, sunElev);
          float twilight = exp(-pow((sunElev - 0.04) * 4.4, 2.0));

          // Color shifts from luminous cerulean-aqua near the surface to deep sapphire aloft,
          // warming into copper-amber right along the twilight terminator
          vec3 bandCol = mix(uRayleighInner, uRayleighOuter, smoothstep(0.05, 0.72, h));
          bandCol = mix(bandCol, uTerminatorColor * 1.28, twilight * 0.76);

          float weight = (rayleighRho * 0.85 + mieRho * 0.65) * (dt / atmoThick);
          opticalDepth += weight;

          // Sunlit + subtle twilight ambient scatter
          scatterSum += bandCol * weight * (0.09 + 0.98 * dayFactor + 0.42 * twilight);

          // Ethereal high-altitude shimmering ionospheric / aurora ribbon currents
          float auroraBand = exp(-pow((h - 0.38) * 5.2, 2.0));
          float wave1 = sin(radialDir.x * 16.0 + radialDir.z * 11.0 + uTime * 0.35 + sin(radialDir.y * 9.0) * 1.8);
          float wave2 = cos(radialDir.z * 22.0 - radialDir.y * 14.0 - uTime * 0.26);
          float curtain = pow(clamp(0.5 + 0.5 * wave1 * wave2, 0.0, 1.0), 3.2);
          float latRibbon = smoothstep(0.15, 0.78, abs(radialDir.y) + 0.35 * sin(radialDir.x * 5.0 + radialDir.z * 4.0));
          vec3 aCol = mix(uAuroraColor, uAuroraSecondary, smoothstep(-0.2, 0.5, wave2) * 0.55 + twilight * 0.45);
          auroraSum += aCol * auroraBand * curtain * latRibbon * (dt / atmoThick) * (0.35 + 0.65 * dayFactor);
        }

        // Forward Mie sun-grazing phase boost across the limb
        float sunView = max(dot(rd, sunDir), 0.0);
        float miePhase = pow(sunView, 7.0) * 0.55 + pow(sunView, 28.0) * 0.65;
        vec3 mieCol = mix(uRayleighInner, uTerminatorColor, 0.55) * miePhase * clamp(opticalDepth * 0.55, 0.0, 1.0);

        // Taper smoothly to zero at outer geometric edge so there is NEVER a hard sphere boundary
        float edgeFade = pow(clamp(1.0 - minAlt, 0.0, 1.0), 1.45);
        vec3 finalCol = (scatterSum * 0.62 * uDensity + mieCol * 0.75 + auroraSum * 0.48 * uAuroraStrength) * edgeFade;

        // Soft tonemap compression inside additive glow so bloom stays silky & painterly
        finalCol = finalCol / (vec3(1.0) + finalCol * 0.42);
        float alpha = clamp(length(finalCol) * 1.15, 0.0, 1.0);

        gl_FragColor = vec4(finalCol, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    fog: false
  });

  const atmoMesh = new THREE.Mesh(atmoGeo, atmoMat);
  group.add(atmoMesh);

  // Optional planetary rings if a colossal map ever enables them
  if (cfg.hasRings) {
    const ringGeo = new THREE.RingGeometry(
      radius * (cfg.ringInner || 1.28),
      radius * (cfg.ringOuter || 2.05),
      128
    );
    const ringMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(cfg.ringColor || '#d8c298') },
        uSunDir: { value: sunDirNorm.clone() },
        uPlanetCenter: { value: new THREE.Vector3(...cfg.position) },
        uPlanetRadius: { value: radius }
      },
      vertexShader: /* glsl */ `
        varying vec2 vPos;
        varying vec3 vWorldPos;
        void main() {
          vPos = position.xy;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        precision mediump float;
        varying vec2 vPos;
        varying vec3 vWorldPos;
        uniform vec3 uColor;
        uniform vec3 uSunDir;
        uniform vec3 uPlanetCenter;
        uniform float uPlanetRadius;
        void main() {
          float r = length(vPos) / max(uPlanetRadius, 1.0);
          float bands = 0.5 + 0.3 * sin(r * 42.0) + 0.2 * cos(r * 115.0);
          float edge = smoothstep(1.28, 1.38, r) * (1.0 - smoothstep(1.92, 2.05, r));
          // Planet shadow cast onto rings
          vec3 rel = vWorldPos - uPlanetCenter;
          float proj = dot(rel, uSunDir);
          float perp = length(rel - uSunDir * proj);
          float inShadow = proj < 0.0 ? smoothstep(uPlanetRadius * 0.96, uPlanetRadius * 1.04, perp) : 1.0;
          gl_FragColor = vec4(uColor * (0.2 + 0.8 * inShadow), clamp(bands, 0.0, 1.0) * edge * 0.42);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false
    });
    const rings = new THREE.Mesh(ringGeo, ringMat);
    rings.rotation.x = Math.PI * 0.42;
    rings.rotation.y = 0.22;
    tiltPivot.add(rings);
  }

  return {
    group,
    planet,
    cloudMesh,
    atmoMesh,
    isBaked: useBaked,
    rebake: bakePlanetCubemaps,
    dispose() {
      surfaceUniforms.uSurfaceAlbedoCube.value = null;
      surfaceUniforms.uSurfaceNormalCube.value = null;
      surfaceUniforms.uCloudCube.value = null;
      cloudUniforms.uCloudCube.value = null;
      albedoCubeRT?.dispose();
      normalCubeRT?.dispose();
      cloudCubeRT?.dispose();
      albedoCubeRT = null;
      normalCubeRT = null;
      cloudCubeRT = null;
    },
    update(dt, worldPos) {
      surfaceUniforms.uTime.value += dt;
      cloudUniforms.uTime.value += dt;
      atmoUniforms.uTime.value += dt;
      if (worldPos) {
        atmoUniforms.uPlanetCenter.value.copy(worldPos);
      }
      planet.rotation.y += dt * (cfg.rotationSpeed ?? 0.0022);
      cloudMesh.rotation.y += dt * (cfg.cloudRotationSpeed ?? 0.0036);
      syncBakedRotationUniforms();
    }
  };
}

/**
 * Classic procedural-canvas distant planet / moon with Fresnel atmospheric halo.
 */
function createClassicPlanet(cfg, sunDirVec) {
  const group = new THREE.Group();
  const tex = createPlanetTexture(cfg.baseColor, cfg.secondaryColor, Math.floor(cfg.radius * 7));

  const geo = new THREE.SphereGeometry(cfg.radius, 56, 40);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: tex },
      uSunDir: { value: sunDirVec.clone().normalize() },
      uShadowTint: { value: new THREE.Color(cfg.shadowTint || '#0a1f28') },
      uAtmoColor: { value: new THREE.Color(cfg.atmoColor || '#ffdd88') }
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      uniform sampler2D uMap;
      uniform vec3 uSunDir;
      uniform vec3 uShadowTint;
      uniform vec3 uAtmoColor;

      void main() {
        vec3 n = normalize(vWorldNormal);
        vec3 v = normalize(cameraPosition - vWorldPos);
        vec3 l = normalize(uSunDir);

        vec3 albedo = texture2D(uMap, vUv).rgb;
        float ndl = dot(n, l);
        float diffuse = smoothstep(-0.22, 0.72, ndl);

        vec3 lit = mix(albedo * 0.16 + uShadowTint * 0.45, albedo * 1.18, diffuse);

        float fresnel = pow(max(1.0 - max(dot(n, v), 0.0), 0.0001), 3.2);
        float rimLit = smoothstep(-0.35, 0.55, ndl);
        lit += uAtmoColor * fresnel * (0.28 + 0.85 * rimLit);

        gl_FragColor = vec4(lit, 1.0);
      }
    `,
    fog: false
  });

  const planet = new THREE.Mesh(geo, mat);
  group.add(planet);

  const haloGeo = new THREE.SphereGeometry(cfg.radius * 1.075, 40, 32);
  const haloMat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(cfg.atmoColor || '#ffdd88') },
      uSunDir: { value: sunDirVec.clone().normalize() }
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      void main() {
        vNormal = normalize(mat3(modelMatrix) * normal);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision mediump float;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      uniform vec3 uColor;
      uniform vec3 uSunDir;
      void main() {
        vec3 n = normalize(vNormal);
        vec3 v = normalize(cameraPosition - vWorldPos);
        float rim = pow(max(clamp(1.0 - abs(dot(n, v)), 0.0, 1.0), 0.0001), 2.8);
        float sunSide = smoothstep(-0.35, 0.65, dot(n, normalize(uSunDir)));
        float alpha = rim * (0.2 + 0.55 * sunSide);
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    fog: false
  });
  group.add(new THREE.Mesh(haloGeo, haloMat));

  if (cfg.hasRings) {
    const ringGeo = new THREE.RingGeometry(cfg.radius * 1.32, cfg.radius * 2.08, 96);
    const ringMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(cfg.ringColor || '#f2c16b') }
      },
      vertexShader: /* glsl */ `
        varying vec2 vPos;
        void main() {
          vPos = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision mediump float;
        varying vec2 vPos;
        uniform vec3 uColor;
        void main() {
          float r = length(vPos);
          float bands = 0.5 + 0.35 * sin(r * 0.48) + 0.15 * cos(r * 1.35);
          gl_FragColor = vec4(uColor, clamp(bands, 0.0, 1.0) * 0.36);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false
    });
    const rings = new THREE.Mesh(ringGeo, ringMat);
    rings.rotation.x = Math.PI * 0.41;
    rings.rotation.y = 0.24;
    group.add(rings);
  }

  return {
    group,
    planet,
    update(dt) {
      planet.rotation.y += dt * (cfg.rotationSpeed ?? 0.008);
    }
  };
}

/**
 * Factory creating any celestial body defined in a Map's `celestials` array.
 */
export function createCelestialBody(cfg, sunDirVec, options = {}) {
  if (cfg.shaderStyle === 'colossal-atmo') {
    return createColossalAtmoPlanet(cfg, sunDirVec, options);
  }
  return createClassicPlanet(cfg, sunDirVec);
}
