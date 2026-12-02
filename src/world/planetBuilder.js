import * as THREE from 'three';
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

/*
 * Close-up detail past the baked cubemap's resolution (baked runtime shaders only).
 *
 * A 1024² cube face spans 90° of the planet, so on an Earth-sized world one texel ≈ 10 km and
 * coastlines turn into blurry stair-steps once you're within a few thousand km. These octaves
 * continue the terrain/cloud noise upward in frequency. Each octave fades in only when its
 * wavelength covers > ~2-4 px, measured by fp = unit-sphere distance per pixel (fwidth), so:
 *
 *   planet far away → every octave sub-pixel → loop exits on the first iteration (free)
 *   1,000 km up     → ~4 octaves active      → crisp fractal coasts down to ~1.5 km
 *   floor (127 km)  → all octaves active     → detail down to ~200 m
 *
 * DETAIL_OCTAVES is lowered on mobile via a #define.
 */
const PLANET_DETAIL_GLSL = /* glsl */ `
  #ifndef DETAIL_OCTAVES
  #define DETAIL_OCTAVES 7
  #endif
  // Lowest detail frequency in cycles per unit-sphere distance: wavelength ≈ 2.5 texels of a
  // 1024 face (e.g. ~25 km on Earth), just past what the bake can resolve
  const float DETAIL_BASE_FREQ = 260.0;
  const float DETAIL_LACUNARITY = 2.03;
  const float DETAIL_HEIGHT_AMP = 0.016;

  // Fade weight for an octave of frequency f at pixel footprint fp (1 = fully resolved)
  float detailOctaveWeight(float fp, float f) {
    return 1.0 - smoothstep(0.22, 0.5, fp * f);
  }

  // Signed (≈ ±amp) band-limited fBm continuing a baked field above DETAIL_BASE_FREQ
  float evalDetailNoise(vec3 p, float fp, float amp, float gain, vec3 seed) {
    float sum = 0.0;
    float f = DETAIL_BASE_FREQ;
    for (int i = 0; i < DETAIL_OCTAVES; i++) {
      float w = detailOctaveWeight(fp, f);
      if (w <= 0.0) break;
      sum += (pNoise(p * f + seed + float(i) * 17.31) - 0.5) * 2.0 * amp * w;
      f *= DETAIL_LACUNARITY;
      amp *= gain;
    }
    return sum;
  }

  // 0 while one baked texel is under ~1 px (bake is enough), 1 once it spans ~3 px
  float detailBlend(float fp, float cubeTexel) {
    return smoothstep(cubeTexel, cubeTexel * 0.35, fp);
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
    // Alpha stores raw terrain height so the runtime can re-derive land/sea & polar caps from
    // a detail-perturbed height (crisp coastlines up close)
    gl_FragColor = vec4(albedo, h);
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
  uniform float uCubeTexel; // unit-sphere size of one baked texel, e.g. (π/2)/1024
  uniform float uDetailRelief; // world units of bump height per unit of terrain height

  ${NOISE_GLSL}
  ${PLANET_TERRAIN_GLSL}
  ${PLANET_DETAIL_GLSL}
  ${PLANET_SURFACE_LIGHTING_GLSL}

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 l = normalize(uSunDir);
    vec3 p = normalize(vLocalDir);

    vec4 surfA = textureCube(uSurfaceAlbedoCube, p);
    vec4 surfN = textureCube(uSurfaceNormalCube, p);
    float hBaked = surfA.a;

    // Close-up: perturb the baked height with detail octaves, then rebuild albedo from it
    float fp = length(fwidth(p));
    float detailMix = detailBlend(fp, uCubeTexel);
    float hDetail = 0.0;
    if (detailMix > 0.001) {
      // Small amplitude vs. the ~0.024-wide sea-level band: roughens existing coastlines
      // into fractal edges without sprinkling new islands across the shallow shelves
      hDetail = evalDetailNoise(p, fp, DETAIL_HEIGHT_AMP, 0.55, uSeedOffset) * detailMix;
    }
    float h = hBaked + hDetail;

    float isLand;
    float polar;
    vec3 albedo = surfA.rgb;
    if (detailMix > 0.001) {
      vec3 liveAlbedo = evalSurfaceAlbedo(p, h, isLand, polar);
      // Fine rocky light/dark mottling on land so close terrain never reads as flat paint
      liveAlbedo *= 1.0 + hDetail * 6.0 * isLand;
      albedo = mix(albedo, liveAlbedo, detailMix);
    } else {
      isLand = smoothstep(0.525 - 0.009, 0.525 + 0.015, h);
      polar = smoothstep(0.75, 0.91, abs(p.y) + (h - 0.5) * 0.2);
    }

    vec3 localLitN = normalize(surfN.rgb * 2.0 - 1.0);
    vec3 litNormal = normalize(uSurfaceRot * localLitN);

    // Derivative bump mapping (Mikkelsen 2010) from the detail height: relief light & shadow
    // on land at every zoom level without any extra texture memory
    vec3 dpdx = dFdx(vWorldPos);
    vec3 dpdy = dFdy(vWorldPos);
    float bump = hDetail * uDetailRelief * isLand * (1.0 - polar * 0.6);
    float dhx = dFdx(bump);
    float dhy = dFdy(bump);
    vec3 r1 = cross(dpdy, litNormal);
    vec3 r2 = cross(litNormal, dpdx);
    float det = dot(dpdx, r1);
    if (abs(det) > 1e-12) {
      vec3 grad = sign(det) * (dhx * r1 + dhy * r2);
      litNormal = normalize(abs(det) * litNormal - grad);
    }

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
  uniform vec3 uSeedOffset;
  uniform float uCubeTexel;

  ${NOISE_GLSL}
  ${PLANET_DETAIL_GLSL}
  ${PLANET_CLOUD_LIGHTING_GLSL}

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 l = normalize(uSunDir);
    vec3 p = normalize(vLocalDir);

    float d = textureCube(uCloudCube, p).r;
    // Sample slightly sunward in local cloud space for crisp 3D volumetric cloud-top relief
    float dSun = textureCube(uCloudCube, normalize(p + uLocalSunDir * 0.008)).r;

    // Close-up: break the blurry baked fronts into wispy fractal edges. Detail is strongest
    // where density is mid-range (edges); solid decks & clear sky stay mostly untouched.
    float fp = length(fwidth(p));
    float detailMix = detailBlend(fp, uCubeTexel);
    if (detailMix > 0.001 && d > 0.002) {
      float edge = 4.0 * d * (1.0 - d);
      float wisps = evalDetailNoise(p, fp, 0.5, 0.55, uSeedOffset * 1.7) * detailMix;
      d = clamp(d + wisps * (0.25 + 0.75 * edge), 0.0, 1.0);
      dSun = clamp(dSun + wisps * 0.35, 0.0, 1.0);
    }
    if (d < 0.015) discard;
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

/*
 * Banded gas / ice giant surface (shaderStyle 'colossal-atmo' + surfaceStyle 'gas').
 *
 *   latitude ──► turbulence-warped latitude ──► stacked band frequencies ──► palette
 *                 (pFbm warp so bands waver)     (broad + fine streaks)      deep / light / accent
 *   + optional dark anticyclone storm (oval in its local east/north frame)
 *   + white cirrus streaks on the cloud deck, stretched along longitude
 *
 * Every field is smooth at the scale of a baked texel, so the 1024² bake stays clean even up
 * close; PLANET_DETAIL_GLSL adds fine streaky turbulence on approach.
 */
const GAS_FIELD_GLSL = /* glsl */ `
  uniform vec3 uSeedOffset;
  uniform vec3 uBandDeep;
  uniform vec3 uBandLight;
  uniform vec3 uBandAccent;
  uniform float uAccentAmount;
  uniform vec3 uStormColor;
  uniform vec3 uStormDir;
  uniform vec2 uStormSize; // oval half-extent (east, north) on the unit sphere
  // 0 = soft classic bands; 1 = Juno-style eddies, filaments & many thin belts (per planet)
  uniform float uTurbulence;
  uniform float uCirrusAmount; // scales the white cirrus deck (1 = default)

  // Storm oval coordinate: 0 at the eye, 1 at the rim, >1 outside
  float stormRadius(vec3 p) {
    vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), uStormDir));
    vec3 north = cross(uStormDir, east);
    vec3 d = p - uStormDir;
    return length(vec2(dot(d, east) / max(uStormSize.x, 1e-4), dot(d, north) / max(uStormSize.y, 1e-4))) + step(dot(p, uStormDir), 0.0) * 9.0;
  }

  /*
   * Mid-scale turbulence (baked): latitude-stretched, doubly domain-warped flow. Strongest on
   * band edges (where real jets shear), it curls the belts into eddies & festoons and is
   * still smooth at the scale of one 2048² texel.
   */
  float gasTurbulenceLat(vec3 p, float lat, float w1, float w2) {
    if (uTurbulence <= 0.0) return 0.0;
    vec3 s = vec3(p.x * 9.0, lat * 26.0, p.z * 9.0) + uSeedOffset * 1.3;
    float t1 = pFbm5(s + vec3(w1 * 3.2, w2 * 1.4, -w2 * 3.0));
    float t2 = pFbm4(vec3(s.x * 2.4, s.y * 2.0, s.z * 2.4) + vec3(t1 * 3.4, -t1 * 1.2, t1 * 2.8));
    float shear = 0.45 + 0.55 * abs(cos(lat * 7.0 + 0.6));
    return ((t1 - 0.5) * 0.030 + (t2 - 0.5) * 0.014) * shear * uTurbulence;
  }

  /*
   * Cloud-top texture (baked, turbulent planets only): doubly warped fBm whose octaves run
   * from ~2,000 km features down to ~2 texels of the 2048² bake, so the spectrum is
   * continuous into the runtime detail octaves (no gap → no "ripples pasted on paint").
   * Returns a signed value ≈ ±1.
   */
  float gasCloudTexture(vec3 p, float lat) {
    // Elongated ×3 along the jets so belts still read as belts from afar
    vec3 s = vec3(p.x * 24.0, lat * 72.0, p.z * 24.0) + uSeedOffset * 2.1;
    vec3 sw = s * 0.4;
    vec3 warp = vec3(pFbm4(sw), pFbm4(sw + vec3(17.3, 5.1, 9.7)) * 0.4, pFbm4(sw + vec3(41.7, 23.9, 3.3)));
    return (pFbm5(s + (warp - 0.5) * 4.0) - 0.5) * 2.2;
  }

  /*
   * latDetail: extra signed latitude displacement supplied by the runtime close-up layer
   * (0 when baking). Displacing latitude, not brightness, keeps band edges razor-sharp and
   * makes them curl fractally at every zoom.
   */
  vec3 evalGasAlbedoDetailed(vec3 p, float latDetail, float cloudDetail) {
    vec3 q = p * 2.6 + uSeedOffset;
    float w1 = pFbm4(q * 1.2);
    float w2 = pFbm4(q * 3.1 + vec3(w1 * 1.6, -w1, w1 * 0.7));
    // Latitude wavers with turbulence so bands never look ruler-straight
    float lat = p.y + (w1 - 0.5) * 0.07 + (w2 - 0.5) * 0.03;
    lat += gasTurbulenceLat(p, lat, w1, w2) + latDetail;

    float broad = 0.5 + 0.5 * sin(lat * 7.0 + 0.6);
    float mid = 0.5 + 0.5 * sin(lat * 19.0 + w1 * 2.2);
    float fine = 0.5 + 0.5 * sin(lat * 53.0 + w2 * 4.0);
    // Many thin belts (turbulent planets only): resolve as you approach
    float thin = 0.5 + 0.5 * sin(lat * 137.0 + w1 * 5.0 + w2 * 3.0);
    float hair = 0.5 + 0.5 * sin(lat * 311.0 + w2 * 9.0);
    // Long thin streaks along longitude (noise stretched ×10 in latitude)
    float streak = pNoise(vec3(p.x * 5.0, lat * 60.0, p.z * 5.0) + uSeedOffset);

    // Soft, mostly broad banding; turbulent planets trade some of it for fine belts
    float tb = uTurbulence;
    float tone = broad * (0.62 - 0.14 * tb) + mid * 0.22 + fine * (0.09 + 0.04 * tb) + streak * 0.07
      + thin * 0.07 * tb + hair * 0.03 * tb;
    vec3 col = mix(uBandDeep, uBandLight, smoothstep(0.1, 0.95, tone));
    if (uTurbulence > 0.0) {
      // Swirled cloud tops: darker troughs, brighter crests within every belt
      float ct = gasCloudTexture(p, lat) + cloudDetail;
      col *= 1.0 + ct * 0.24 * uTurbulence;
      col = mix(col, uBandLight, clamp(ct, 0.0, 1.0) * 0.22 * uTurbulence);
    }

    // Warm accent bands confined to a few latitudes, broken up by the fine streaks
    float accentBand = smoothstep(0.62, 0.95, 0.5 + 0.5 * sin(lat * 11.0 + 2.1 + w1 * 1.5));
    col = mix(col, uBandAccent, accentBand * (0.55 + 0.45 * fine) * uAccentAmount);

    // Deeper, richer colour toward the poles
    col = mix(col, uBandDeep * 0.8, smoothstep(0.55, 0.97, abs(p.y)) * 0.55);

    // Dark anticyclone storm
    float r = stormRadius(p);
    float eye = 1.0 - smoothstep(0.35, 1.0, r);
    col = mix(col, uStormColor, eye * 0.55);
    return col;
  }

  vec3 evalGasAlbedo(vec3 p) {
    return evalGasAlbedoDetailed(p, 0.0, 0.0);
  }

  // High white cirrus density for the cloud deck (0..1)
  float evalGasCirrus(vec3 p) {
    vec3 q = p + uSeedOffset * 0.31;
    float lat = p.y + (pFbm4(q * 3.0) - 0.5) * 0.05;
    // Streaks: noise squashed hard in latitude → long, thin longitudinal wisps
    float n1 = pFbm4(vec3(q.x * 6.0, lat * 90.0, q.z * 6.0));
    float n2 = pNoise(vec3(q.x * 14.0, lat * 160.0, q.z * 14.0));
    float streaks = smoothstep(0.62, 0.86, n1 * 0.8 + n2 * 0.3);
    // Only a few latitude belts carry cirrus
    float belts = smoothstep(0.55, 0.9, 0.5 + 0.5 * sin(lat * 9.0 + 1.3));
    // Bright companion clouds hugging the storm rim
    float r = stormRadius(p);
    float rim = smoothstep(0.75, 1.0, r) * (1.0 - smoothstep(1.0, 1.7, r));
    float companion = rim * smoothstep(0.55, 0.9, n1 + n2 * 0.4) * 0.7;
    return clamp((streaks * belts * 0.6 + companion) * uCirrusAmount, 0.0, 1.0);
  }
`;

// Soft gas-giant lighting: wrapped diffuse, limb darkening, violet-tinted terminator, no glint
const GAS_LIGHTING_GLSL = /* glsl */ `
  vec3 shadeGasGiant(vec3 n, vec3 v, vec3 l, vec3 albedo, float cloudDens) {
    float ndl = dot(n, l);
    float diffuse = smoothstep(-0.28, 0.95, ndl);
    float ndv = max(dot(n, v), 0.0);
    float limbDark = mix(0.5, 1.0, pow(ndv, 0.4));
    float cloudShadow = 1.0 - cloudDens * 0.25 * smoothstep(-0.1, 0.4, ndl);

    vec3 col = albedo * (0.03 + 1.2 * diffuse) * limbDark * cloudShadow;
    col += uShadowTint * 0.35 * (1.0 - diffuse);

    // Terminator glow & hazy atmospheric rim
    float terminatorBand = exp(-pow((ndl + 0.02) * 4.0, 2.0));
    col += uTerminatorColor * terminatorBand * 0.22 * uAtmoDensity;
    float rim = pow(max(1.0 - ndv, 0.0001), 3.2);
    vec3 rimCol = mix(uRayleighOuter, uRayleighInner, diffuse);
    col = mix(col, rimCol * (0.25 + 0.9 * diffuse), clamp(rim * 0.7 * uAtmoDensity, 0.0, 0.85));
    return col;
  }
`;

const GAS_BAKE_ALBEDO_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  ${CUBE_FACE_DIR_GLSL}
  ${NOISE_GLSL}
  ${GAS_FIELD_GLSL}
  void main() {
    gl_FragColor = vec4(evalGasAlbedo(cubeFaceDir(vUv, uFace)), 1.0);
  }
`;

const GAS_CLOUD_BAKE_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  ${CUBE_FACE_DIR_GLSL}
  ${NOISE_GLSL}
  ${GAS_FIELD_GLSL}
  void main() {
    float d = evalGasCirrus(cubeFaceDir(vUv, uFace));
    gl_FragColor = vec4(d, d, d, 1.0);
  }
`;

const GAS_SURFACE_UNIFORMS_GLSL = /* glsl */ `
  varying vec3 vLocalDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  uniform vec3 uSunDir;
  uniform vec3 uShadowTint;
  uniform vec3 uRayleighInner;
  uniform vec3 uRayleighOuter;
  uniform vec3 uTerminatorColor;
  uniform float uAtmoDensity;
  uniform float uCloudDeltaYaw;
`;

const GAS_SURFACE_BAKED_FRAG = /* glsl */ `
  precision highp float;
  ${GAS_SURFACE_UNIFORMS_GLSL}
  uniform samplerCube uSurfaceAlbedoCube;
  uniform samplerCube uCloudCube;
  uniform float uCubeTexel;
  ${NOISE_GLSL}
  ${PLANET_DETAIL_GLSL}
  ${GAS_FIELD_GLSL}
  ${GAS_LIGHTING_GLSL}

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 l = normalize(uSunDir);
    vec3 p = normalize(vLocalDir);
    vec3 albedo = textureCube(uSurfaceAlbedoCube, p).rgb;

    float fp = length(fwidth(p));
    float detailMix = detailBlend(fp, uCubeTexel);
    if (detailMix > 0.001) {
      // Close-up: re-evaluate the band field live (pixel-exact, no texel blur) with the
      // latitude displaced by detail octaves, so belt edges stay sharp and keep curling into
      // finer eddies as you descend. Octaves are warped by a coarser octave set for swirl.
      // Mildly latitude-stretched space (flow runs along the jets), domain-warped by two coarse
      // swirl fields about one base wavelength deep → curling, marbled cloud structure
      vec3 sp = vec3(p.x, p.y * 2.5, p.z);
      float spFp = fp * 2.5;
      float sw1 = evalDetailNoise(sp * 0.5, spFp * 0.5, 1.0, 0.5, uSeedOffset * 0.7);
      float sw2 = evalDetailNoise(sp * 0.5, spFp * 0.5, 1.0, 0.5, uSeedOffset * 0.7 + vec3(31.7, 7.3, 19.1));
      vec3 wp = sp + vec3(sw1, sw2 * 0.35, sw2) * (1.1 / DETAIL_BASE_FREQ);
      float latD = evalDetailNoise(wp, spFp, 0.0011, 0.5, uSeedOffset) * (0.35 + 0.65 * uTurbulence);
      // Cloud-top texture continues the baked gasCloudTexture spectrum at matching amplitude
      float cloudD = evalDetailNoise(wp, spFp, 0.1, 0.52, uSeedOffset * 1.9);
      vec3 liveAlbedo = evalGasAlbedoDetailed(p, latD * detailMix, cloudD * detailMix);
      if (uTurbulence <= 0.0) liveAlbedo *= 1.0 + cloudD;
      albedo = mix(albedo, liveAlbedo, detailMix);
    }

    float ca = cos(uCloudDeltaYaw);
    float sa = sin(uCloudDeltaYaw);
    float cloudDens = textureCube(uCloudCube, vec3(p.x * ca + p.z * sa, p.y, -p.x * sa + p.z * ca)).r;
    gl_FragColor = vec4(shadeGasGiant(n, v, l, albedo, cloudDens), 1.0);
  }
`;

const GAS_SURFACE_LIVE_FRAG = /* glsl */ `
  precision highp float;
  ${GAS_SURFACE_UNIFORMS_GLSL}
  ${NOISE_GLSL}
  ${GAS_FIELD_GLSL}
  ${GAS_LIGHTING_GLSL}
  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 p = normalize(vLocalDir);
    gl_FragColor = vec4(shadeGasGiant(n, v, normalize(uSunDir), evalGasAlbedo(p), 0.0), 1.0);
  }
`;

const GAS_CLOUD_LIVE_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vLocalDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  uniform vec3 uSunDir;
  uniform vec3 uCloudColor;
  uniform vec3 uCloudShadowColor;
  uniform vec3 uRayleighInner;
  uniform vec3 uTerminatorColor;
  ${NOISE_GLSL}
  ${GAS_FIELD_GLSL}
  ${PLANET_CLOUD_LIGHTING_GLSL}
  void main() {
    vec3 p = normalize(vLocalDir);
    float d = evalGasCirrus(p);
    if (d < 0.015) discard;
    vec3 n = normalize(vWorldNormal);
    gl_FragColor = shadePlanetCloud(n, normalize(cameraPosition - vWorldPos), normalize(uSunDir), d, d);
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

/*
 * Distance LOD for real-scale bodies. environment.js picks a tier from the body's on-screen
 * radius in pixels and calls setLod / setTextureDetail:
 *
 *   'point' → every mesh hidden; environment draws a 1-vertex impostor dot instead
 *   'low'   → every layer swaps to a coarse sphere (LOW_LOD_SEGMENTS)
 *   'full'  → the authored high-poly spheres
 *
 * Textures: cubemaps first bake at LOW_DETAIL_CUBE_SIZE (e.g. a 0.6 AU giant that is a dot on
 * screen costs 6×128² texels) and re-bake once at full size the first time the body gets big.
 */
export const PLANET_LOD = Object.freeze({ POINT: 'point', LOW: 'low', FULL: 'full' });
export const TEXTURE_DETAIL = Object.freeze({ LOW: 'low', HIGH: 'high' });
const LOW_DETAIL_CUBE_SIZE = 128;
const LOW_LOD_SEGMENTS = [32, 24];
// Push opaque planet surfaces back a few depth steps so their own cloud deck always wins the
// depth test, even from a million km away where both quantize to the same depth value.
const SURFACE_POLYGON_OFFSET_UNITS = 4;
// Close-up detail octave budget (see PLANET_DETAIL_GLSL)
const DESKTOP_DETAIL_OCTAVES = 7;
const MOBILE_DETAIL_OCTAVES = 4;
// Bump height per unit of terrain height as a fraction of radius, e.g. Earth → ~6,000 u
// (60 km)... ×2.5 to compensate the small DETAIL_HEIGHT_AMP, so a ±0.016 octave reads as
// ~2.4 km of relief
const DETAIL_RELIEF_PER_RADIUS = 0.024;

/** Unit-sphere arc covered by one texel of a cube face of `size` (a face spans π/2). */
function cubeTexelSize(size) {
  return (Math.PI * 0.5) / size;
}

/** Registers a mesh for LOD swapping; the coarse sphere is built lazily on first use. */
function makeLodSwitcher(group) {
  const entries = [];
  let tier = PLANET_LOD.FULL;
  return {
    add(mesh) {
      entries.push({ mesh, hiGeo: mesh.geometry, loGeo: null });
    },
    get tier() {
      return tier;
    },
    set(nextTier) {
      if (nextTier === tier) return;
      tier = nextTier;
      group.visible = tier !== PLANET_LOD.POINT;
      for (const e of entries) {
        if (tier === PLANET_LOD.LOW) {
          if (!e.loGeo) {
            const { radius } = e.hiGeo.parameters;
            e.loGeo = new THREE.SphereGeometry(radius, LOW_LOD_SEGMENTS[0], LOW_LOD_SEGMENTS[1]);
          }
          e.mesh.geometry = e.loGeo;
        } else {
          e.mesh.geometry = e.hiGeo;
        }
      }
    },
    dispose() {
      for (const e of entries) e.loGeo?.dispose();
    }
  };
}

function applySurfacePolygonOffset(mat) {
  mat.polygonOffset = true;
  mat.polygonOffsetFactor = 1;
  mat.polygonOffsetUnits = SURFACE_POLYGON_OFFSET_UNITS;
}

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
function createColossalAtmoPlanet(
  cfg,
  sunDirVec,
  { renderer = null, isMobile = false, bake = true, textureDetail = TEXTURE_DETAIL.HIGH } = {}
) {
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
  const isGas = cfg.surfaceStyle === 'gas';
  const fullCubeSize = isMobile ? 512 : 1024;
  // Gas giants bake only two cubes (no relief normals), so their albedo can afford one step
  // more resolution: thin belts & eddies stay crisp all the way until live detail takes over
  const fullGasAlbedoSize = isMobile ? 1024 : 2048;
  let detail = textureDetail;
  const cubeSize = () => (detail === TEXTURE_DETAIL.HIGH ? fullCubeSize : LOW_DETAIL_CUBE_SIZE);
  const gasAlbedoSize = () => (detail === TEXTURE_DETAIL.HIGH ? fullGasAlbedoSize : LOW_DETAIL_CUBE_SIZE);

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
    uAtmoDensity: { value: atmo.density ?? 1.15 },
    uCubeTexel: { value: cubeTexelSize(cubeSize()) },
    uDetailRelief: { value: radius * DETAIL_RELIEF_PER_RADIUS },
    // Gas-giant band palette & storm (unused by rocky 'terrain' surfaces)
    uBandDeep: { value: new THREE.Color(cfg.bands?.deep || '#24479e') },
    uBandLight: { value: new THREE.Color(cfg.bands?.light || '#6aa6ea') },
    uBandAccent: { value: new THREE.Color(cfg.bands?.accent || '#d8a68e') },
    uAccentAmount: { value: cfg.bands?.accentAmount ?? 0.5 },
    uStormColor: { value: new THREE.Color(cfg.storm?.color || '#1a2f7a') },
    uStormDir: { value: new THREE.Vector3(...(cfg.storm?.dir || [0, -0.3, 1])).normalize() },
    uStormSize: { value: new THREE.Vector2(...(cfg.storm?.size || [0, 0])) },
    uTurbulence: { value: cfg.bands?.turbulence ?? 0 },
    uCirrusAmount: { value: cfg.bands?.cirrus ?? 1 }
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
    uStormIntensity: { value: atmo.stormIntensity ?? 1.0 },
    uCubeTexel: { value: cubeTexelSize(cubeSize()) },
    // Shared with the surface so the gas cirrus bake/live shaders see the same storm & palette
    uBandDeep: surfaceUniforms.uBandDeep,
    uBandLight: surfaceUniforms.uBandLight,
    uBandAccent: surfaceUniforms.uBandAccent,
    uAccentAmount: surfaceUniforms.uAccentAmount,
    uStormColor: surfaceUniforms.uStormColor,
    uStormDir: surfaceUniforms.uStormDir,
    uStormSize: surfaceUniforms.uStormSize,
    uTurbulence: surfaceUniforms.uTurbulence,
    uCirrusAmount: surfaceUniforms.uCirrusAmount
  };

  let albedoCubeRT = null;
  let normalCubeRT = null;
  let cloudCubeRT = null;

  const bakePlanetCubemaps = () => {
    if (!useBaked) return;

    if (isGas) {
      // Gas giants need no relief-normal cube: albedo bands + cirrus deck only
      const gasUniforms = {
        uSeedOffset: surfaceUniforms.uSeedOffset,
        uBandDeep: surfaceUniforms.uBandDeep,
        uBandLight: surfaceUniforms.uBandLight,
        uBandAccent: surfaceUniforms.uBandAccent,
        uAccentAmount: surfaceUniforms.uAccentAmount,
        uStormColor: surfaceUniforms.uStormColor,
        uStormDir: surfaceUniforms.uStormDir,
        uStormSize: surfaceUniforms.uStormSize,
        uTurbulence: surfaceUniforms.uTurbulence,
        uCirrusAmount: surfaceUniforms.uCirrusAmount
      };
      albedoCubeRT = bakeShaderToCubeRenderTarget(renderer, {
        size: gasAlbedoSize(),
        type: THREE.UnsignedByteType,
        generateMipmaps: true,
        fragmentShader: GAS_BAKE_ALBEDO_FRAG,
        uniforms: gasUniforms,
        existingTarget: albedoCubeRT
      });
      cloudCubeRT = bakeShaderToCubeRenderTarget(renderer, {
        size: cubeSize(),
        type: THREE.UnsignedByteType,
        generateMipmaps: true,
        fragmentShader: GAS_CLOUD_BAKE_FRAG,
        uniforms: gasUniforms,
        existingTarget: cloudCubeRT
      });
      surfaceUniforms.uSurfaceAlbedoCube.value = albedoCubeRT.texture;
      surfaceUniforms.uCloudCube.value = cloudCubeRT.texture;
      cloudUniforms.uCloudCube.value = cloudCubeRT.texture;
      surfaceUniforms.uCubeTexel.value = cubeTexelSize(gasAlbedoSize());
      cloudUniforms.uCubeTexel.value = cubeTexelSize(cubeSize());
      return;
    }

    const terrainUniforms = {
      uSeedOffset: surfaceUniforms.uSeedOffset,
      uOceanColor: surfaceUniforms.uOceanColor,
      uShallowColor: surfaceUniforms.uShallowColor,
      uLandColor: surfaceUniforms.uLandColor,
      uHighlandColor: surfaceUniforms.uHighlandColor,
      uPolarColor: surfaceUniforms.uPolarColor
    };

    albedoCubeRT = bakeShaderToCubeRenderTarget(renderer, {
      size: cubeSize(),
      type: THREE.UnsignedByteType,
      generateMipmaps: true,
      fragmentShader: SURFACE_BAKE_ALBEDO_FRAG,
      uniforms: terrainUniforms,
      existingTarget: albedoCubeRT
    });

    normalCubeRT = bakeShaderToCubeRenderTarget(renderer, {
      size: cubeSize(),
      type: THREE.UnsignedByteType,
      generateMipmaps: true,
      fragmentShader: SURFACE_BAKE_NORMAL_FRAG,
      uniforms: terrainUniforms,
      existingTarget: normalCubeRT
    });

    cloudCubeRT = bakeShaderToCubeRenderTarget(renderer, {
      size: cubeSize(),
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
    // Detail fade-in tracks the current bake resolution (low-res bakes get detail sooner)
    surfaceUniforms.uCubeTexel.value = cubeTexelSize(cubeSize());
    cloudUniforms.uCubeTexel.value = cubeTexelSize(cubeSize());
  };

  bakePlanetCubemaps();

  const detailDefines = { DETAIL_OCTAVES: isMobile ? MOBILE_DETAIL_OCTAVES : DESKTOP_DETAIL_OCTAVES };
  const surfaceMat = new THREE.ShaderMaterial({
    uniforms: surfaceUniforms,
    defines: detailDefines,
    vertexShader: PLANET_SPHERE_VERT,
    fragmentShader: isGas
      ? useBaked
        ? GAS_SURFACE_BAKED_FRAG
        : GAS_SURFACE_LIVE_FRAG
      : useBaked
        ? SURFACE_BAKED_RUNTIME_FRAG
        : SURFACE_LIVE_FRAG,
    fog: false
  });
  applySurfacePolygonOffset(surfaceMat);

  const planet = new THREE.Mesh(surfaceGeo, surfaceMat);
  tiltPivot.add(planet);

  const cloudMat = new THREE.ShaderMaterial({
    uniforms: cloudUniforms,
    defines: detailDefines,
    vertexShader: PLANET_SPHERE_VERT,
    fragmentShader: useBaked ? CLOUD_BAKED_RUNTIME_FRAG : isGas ? GAS_CLOUD_LIVE_FRAG : CLOUD_LIVE_FRAG,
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
    uPlanetCenter: { value: new THREE.Vector3(...(cfg.position || [0, 0, 0])) },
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
  let ringInfo = null;
  let ringUniforms = null;
  if (cfg.hasRings) {
    const ringInner = radius * (cfg.ringInner || 1.28);
    const ringOuter = radius * (cfg.ringOuter || 2.05);
    const ringGeo = new THREE.RingGeometry(ringInner, ringOuter, 128);
    ringUniforms = {
      uColor: { value: new THREE.Color(cfg.ringColor || '#d8c298') },
      uSunDir: { value: sunDirNorm.clone() },
      uPlanetCenter: { value: new THREE.Vector3(...(cfg.position || [0, 0, 0])) },
      uPlanetRadius: { value: radius }
    };
    const ringMat = new THREE.ShaderMaterial({
      uniforms: ringUniforms,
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
        precision highp float;
        varying vec2 vPos;
        varying vec3 vWorldPos;
        uniform vec3 uColor;
        uniform vec3 uSunDir;
        uniform vec3 uPlanetCenter;
        uniform float uPlanetRadius;
        void main() {
          // Analytical planet-sphere occlusion so back-side rings can never z-fight through
          // the planet even when the ship flies straight through the ring plane (near ≈ 1)
          vec3 toFrag = vWorldPos - cameraPosition;
          float tFrag = length(toFrag);
          vec3 rd = toFrag / max(tFrag, 1e-4);
          vec3 oc = (cameraPosition - uPlanetCenter) / max(uPlanetRadius, 1.0);
          float b = dot(oc, rd);
          float dPerp = length(cross(oc, rd));
          if (b < 0.0 && dPerp < 0.997) {
            float tHit = (-b - sqrt(max(0.0, 0.997 * 0.997 - dPerp * dPerp))) * uPlanetRadius;
            if (tHit < tFrag) discard;
          }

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
    // Rings orbit the equator (aligned with the gas bands); use axialTilt to angle them
    rings.rotation.x = Math.PI * 0.5;
    tiltPivot.add(rings);
    ringInfo = { mesh: rings, innerRadius: ringInner, outerRadius: ringOuter };
  }

  const lod = makeLodSwitcher(group);
  lod.add(planet);
  lod.add(cloudMesh);
  lod.add(atmoMesh);

  return {
    group,
    planet,
    cloudMesh,
    atmoMesh,
    ringInfo,
    isBaked: useBaked,
    rebake: bakePlanetCubemaps,
    setLod: (tier) => lod.set(tier),
    get textureDetail() {
      return detail;
    },
    setTextureDetail(next) {
      if (next === detail) return;
      detail = next;
      bakePlanetCubemaps();
    },
    dispose() {
      lod.dispose();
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
        if (ringUniforms) ringUniforms.uPlanetCenter.value.copy(worldPos);
      }
      planet.rotation.y += dt * (cfg.rotationSpeed ?? 0.0022);
      cloudMesh.rotation.y += dt * (cfg.cloudRotationSpeed ?? 0.0036);
      syncBakedRotationUniforms();
    }
  };
}

// ============================================================================
// SEAMLESS 3D SPHERICAL PROCEDURAL SHADERS FOR CLASSIC PLANETS & MOONS
// Evaluates craters, mineral maria, and turbulent atmospheric bands in true 3D
// unit-sphere coordinates (zero equirectangular UV seams, zero polar pinching!).
// ============================================================================
const CLASSIC_SPHERE_GLSL = /* glsl */ `
  uniform vec3 uSeedOffset;
  uniform vec3 uBaseColor;
  uniform vec3 uSecondaryColor;
  uniform float uIsMoon;

  vec3 pHash33(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.xxy + p.yxx) * p.zyx);
  }

  /**
   * Evaluates one isotropic 3D spherical crater layer on unit-sphere direction p.
   * Because distances are measured in true 3D chord space on the unit sphere, every
   * crater is perfectly circular everywhere — including across poles and meridians.
   */
  vec2 evalCraterOctave(vec3 p, float scale, vec3 offset, float density, float minR, float maxR) {
    vec3 q = p * scale + offset;
    vec3 baseCell = floor(q);

    float heightDelta = 0.0;
    float rimMask = 0.0;

    for (int dz = -1; dz <= 1; dz++) {
      for (int dy = -1; dy <= 1; dy++) {
        for (int dx = -1; dx <= 1; dx++) {
          vec3 cell = baseCell + vec3(float(dx), float(dy), float(dz));
          vec3 rnd = pHash33(cell);
          if (rnd.z > density) continue;

          // Jittered feature point in cell, projected cleanly onto the unit sphere
          vec3 rawPt = cell + 0.16 + 0.68 * rnd - offset;
          float rawLen = length(rawPt);
          // Only accept cells whose center lies near the sphere shell to avoid duplicates
          if (abs(rawLen - scale) > 0.72) continue;

          vec3 centerDir = rawPt / max(rawLen, 0.0001);
          float chord = length(p - centerDir) * scale;
          float r = mix(minR, maxR, fract(rnd.x * 13.71 + rnd.y * 7.13));

          if (chord < r * 1.48) {
            // Subtle rocky edge irregularity so rims feel geological, not drawn with a compass
            float rough = (pNoise(p * scale * 4.8 + rnd * 19.0) - 0.5) * 0.11 * r;
            float u = max((chord + rough) / r, 0.0);

            if (u < 1.0) {
              // Concave impact bowl with slightly flattened floor + subtle central peak on large craters
              float bowl = (1.0 - smoothstep(0.0, 1.0, u * u));
              float floorFlat = smoothstep(0.0, 0.65, u);
              float centralPeak = smoothstep(0.32, 0.0, u) * smoothstep(0.36, 0.52, r) * 0.22;
              heightDelta -= bowl * (0.65 + 0.35 * floorFlat) - centralPeak;
            }
            // Gently raised ejecta collar ring around crater lip
            float rim = exp(-pow((u - 1.01) * 4.8, 2.0));
            heightDelta += rim * 0.28;
            rimMask = max(rimMask, rim);
          }
        }
      }
    }
    return vec2(heightDelta, rimMask);
  }

  /**
   * Evaluates surface height & albedo for either a rocky cratered moon (uIsMoon > 0.5)
   * or a banded turbulent atmospheric world (uIsMoon <= 0.5) in pure 3D space.
   */
  void evalClassicSurface(vec3 p, out vec3 albedo, out float height) {
    if (uIsMoon > 0.5) {
      // 1. Broad volcanic maria & silicate highland strata
      vec3 q = p * 3.4 + uSeedOffset;
      float maria = pFbm5(q * 0.78);
      float regolith = pFbm5(q * 2.4 - uSeedOffset * 0.5);
      float grit = pFbm4(p * 26.0 + uSeedOffset);

      // 2. Three isotropic 3D spherical crater scales (major basins, medium impacts, micro-pitting)
      vec2 cLarge = evalCraterOctave(p, 2.4, uSeedOffset * 0.7, 0.44, 0.24, 0.46);
      vec2 cMed   = evalCraterOctave(p, 5.2, uSeedOffset * 1.3 + vec3(5.2, -3.1, 2.7), 0.42, 0.19, 0.38);
      vec2 cSmall = evalCraterOctave(p, 11.0, uSeedOffset * 2.1 + vec3(-7.4, 4.3, -1.9), 0.34, 0.16, 0.32);

      float craterH = cLarge.x * 0.62 + cMed.x * 0.36 + cSmall.x * 0.18;
      float ejectaRim = clamp(cLarge.y * 0.65 + cMed.y * 0.38 + cSmall.y * 0.18, 0.0, 1.0) * (0.45 + 0.55 * grit);
      float bowlDark = clamp(-craterH * 0.78, 0.0, 0.68);

      height = maria * 0.32 + regolith * 0.20 + grit * 0.06 + craterH * 0.78;

      // Blend dusty highlands, darker basaltic maria basins, darkened crater floors & subtle sunlit rim dust
      float highlandMask = smoothstep(0.36, 0.66, maria * 0.72 + regolith * 0.28);
      vec3 col = mix(uSecondaryColor, uBaseColor, highlandMask);
      col *= 0.86 + grit * 0.28;
      col = mix(col, uSecondaryColor * 0.62, bowlDark);
      vec3 rimDust = mix(uBaseColor, vec3(0.95, 0.92, 0.85), 0.20);
      col = mix(col, rimDust, ejectaRim * 0.16);
      albedo = col;
    } else {
      // Banded atmospheric giant / desert world with 3D domain-warped jet-streams & polar hoods
      float lat = p.y;
      float polar = smoothstep(0.64, 0.95, abs(lat));

      // 3D anisotropic flow warp (zero meridian seam, smooth polar vortex calm!)
      vec3 q = p * 3.1 + uSeedOffset;
      float warpA = pFbm4(q * 0.95);
      float warpB = pFbm5(vec3(p.x * 2.4, p.y * 6.8, p.z * 2.4) + uSeedOffset + vec3(warpA * 1.5, -warpA * 0.45, warpA * 1.3));
      float wisps = pFbm4(vec3(p.x * 7.5, p.y * 16.0, p.z * 7.5) - uSeedOffset + warpB * 1.8);

      float flowAmp = 1.0 - polar * 0.62;
      float bandY = lat * 9.2 + (warpA - 0.5) * 1.85 * flowAmp + (warpB - 0.5) * 1.05 * flowAmp;

      float b1 = 0.5 + 0.5 * sin(bandY * 1.25);
      float b2 = 0.5 + 0.5 * sin(bandY * 2.65 + 1.35 + warpB * 1.6);
      float b3 = 0.5 + 0.5 * cos(bandY * 0.55 - 0.6);
      float bandMix = clamp(b1 * 0.52 + b2 * 0.28 + b3 * 0.20, 0.0, 1.0);

      // Soft filled anticyclonic storm ovals (pure 3D spherical placement, mid/low latitudes only, no hollow ring!)
      vec3 stormDir = normalize(vec3(p.x, p.y * 1.85, p.z));
      vec2 stormCell = evalCraterOctave(stormDir, 2.7, uSeedOffset * 1.4, 0.30, 0.14, 0.26);
      float stormCore = clamp(max(-stormCell.x, 0.0) * 1.15, 0.0, 1.0) * (1.0 - polar);

      vec3 lightBand = mix(uBaseColor, vec3(0.96, 0.94, 0.88), 0.26);
      vec3 deepBand = mix(uSecondaryColor, uSecondaryColor * 0.72, 0.35);
      vec3 col = mix(deepBand, uBaseColor, smoothstep(0.18, 0.78, bandMix));
      col = mix(col, lightBand, smoothstep(0.66, 0.94, bandMix * 0.75 + wisps * 0.32) * 0.68);
      // Soft filled storm vortex tint
      col = mix(col, mix(uSecondaryColor, lightBand, 0.45), stormCore * 0.48);
      // Darkened cyclonic polar hoods (like Saturn/Jupiter)
      col = mix(col, uSecondaryColor * 0.74, polar * 0.55);

      height = bandMix * 0.28 + wisps * 0.14 + stormCore * 0.22;
      albedo = col;
    }
  }

  vec3 evalClassicReliefNormal(vec3 p, float h) {
    float eps = 0.008;
    vec3 t1 = normalize(abs(p.y) < 0.92 ? cross(vec3(0.0, 1.0, 0.0), p) : cross(vec3(1.0, 0.0, 0.0), p));
    vec3 t2 = cross(p, t1);
    vec3 dummyA;
    float h1, h2;
    evalClassicSurface(normalize(p + t1 * eps), dummyA, h1);
    evalClassicSurface(normalize(p + t2 * eps), dummyA, h2);
    float relief = uIsMoon > 0.5 ? 3.2 : 0.75;
    return normalize(p - t1 * (h1 - h) * relief - t2 * (h2 - h) * relief);
  }
`;

const CLASSIC_BAKE_ALBEDO_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  ${CUBE_FACE_DIR_GLSL}
  ${NOISE_GLSL}
  ${CLASSIC_SPHERE_GLSL}

  void main() {
    vec3 p = cubeFaceDir(vUv, uFace);
    vec3 albedo;
    float h;
    evalClassicSurface(p, albedo, h);
    gl_FragColor = vec4(albedo, clamp(h * 0.5 + 0.5, 0.0, 1.0));
  }
`;

const CLASSIC_BAKE_NORMAL_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  ${CUBE_FACE_DIR_GLSL}
  ${NOISE_GLSL}
  ${CLASSIC_SPHERE_GLSL}

  void main() {
    vec3 p = cubeFaceDir(vUv, uFace);
    vec3 dummyA;
    float h;
    evalClassicSurface(p, dummyA, h);
    vec3 n = evalClassicReliefNormal(p, h);
    gl_FragColor = vec4(n * 0.5 + 0.5, 1.0);
  }
`;

const CLASSIC_RUNTIME_VERT = /* glsl */ `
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

const CLASSIC_BAKED_RUNTIME_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vLocalDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  uniform samplerCube uAlbedoCube;
  uniform samplerCube uNormalCube;
  uniform mat3 uSurfaceRot;
  uniform vec3 uSunDir;
  uniform vec3 uShadowTint;
  uniform vec3 uAtmoColor;

  void main() {
    vec3 dir = normalize(vLocalDir);
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 l = normalize(uSunDir);

    vec3 albedo = textureCube(uAlbedoCube, dir).rgb;
    vec3 localN = normalize(textureCube(uNormalCube, dir).xyz * 2.0 - 1.0);
    vec3 litNormal = normalize(uSurfaceRot * localN);

    float ndlRaw = dot(n, l);
    float ndl = dot(litNormal, l);
    float diffuse = smoothstep(-0.20, 0.76, ndl);
    float dayMask = smoothstep(-0.24, 0.14, ndlRaw);

    vec3 nightCol = albedo * 0.12 + uShadowTint * 0.45;
    vec3 dayCol = albedo * (0.28 + 1.04 * diffuse);
    vec3 lit = mix(nightCol, dayCol, dayMask);

    float fresnel = pow(max(1.0 - max(dot(n, v), 0.0), 0.0001), 3.1);
    float rimLit = smoothstep(-0.35, 0.55, ndlRaw);
    lit += uAtmoColor * fresnel * (0.22 + 0.78 * rimLit);

    gl_FragColor = vec4(lit, 1.0);
  }
`;

const CLASSIC_LIVE_RUNTIME_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vLocalDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  uniform mat3 uSurfaceRot;
  uniform vec3 uSunDir;
  uniform vec3 uShadowTint;
  uniform vec3 uAtmoColor;
  ${NOISE_GLSL}
  ${CLASSIC_SPHERE_GLSL}

  void main() {
    vec3 dir = normalize(vLocalDir);
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 l = normalize(uSunDir);

    vec3 albedo;
    float h;
    evalClassicSurface(dir, albedo, h);
    vec3 localN = evalClassicReliefNormal(dir, h);
    vec3 litNormal = normalize(uSurfaceRot * localN);

    float ndlRaw = dot(n, l);
    float ndl = dot(litNormal, l);
    float diffuse = smoothstep(-0.20, 0.76, ndl);
    float dayMask = smoothstep(-0.24, 0.14, ndlRaw);

    vec3 nightCol = albedo * 0.12 + uShadowTint * 0.45;
    vec3 dayCol = albedo * (0.28 + 1.04 * diffuse);
    vec3 lit = mix(nightCol, dayCol, dayMask);

    float fresnel = pow(max(1.0 - max(dot(n, v), 0.0), 0.0001), 3.1);
    float rimLit = smoothstep(-0.35, 0.55, ndlRaw);
    lit += uAtmoColor * fresnel * (0.22 + 0.78 * rimLit);

    gl_FragColor = vec4(lit, 1.0);
  }
`;

/**
 * Seamless 3D spherical procedural planet / moon with baked GPU cubemap relief normals
 * (zero UV seams, zero polar pinching) and soft Fresnel atmospheric halo.
 */
function createClassicPlanet(
  cfg,
  sunDirVec,
  { renderer = null, isMobile = false, bake = true, textureDetail = TEXTURE_DETAIL.HIGH } = {}
) {
  const group = new THREE.Group();
  const seed = cfg.seed ?? Math.floor((cfg.radius || 100) * 7);
  const seedOffset = new THREE.Vector3(
    ((seed * 17.3) % 41) - 20.5,
    ((seed * 31.7) % 41) - 20.5,
    ((seed * 53.1) % 41) - 20.5
  );
  const isMoon = cfg.type === 'moon' ? 1.0 : 0.0;
  const baseColor = new THREE.Color(cfg.baseColor || '#a8b8c0');
  const secondaryColor = new THREE.Color(cfg.secondaryColor || '#485862');
  const useBaked = Boolean(bake && renderer);

  const bakeUniforms = {
    uSeedOffset: { value: seedOffset },
    uBaseColor: { value: baseColor },
    uSecondaryColor: { value: secondaryColor },
    uIsMoon: { value: isMoon }
  };

  let albedoCubeRT = null;
  let normalCubeRT = null;
  const fullBakeSize = isMobile ? 256 : 512;
  let detail = textureDetail;
  const bakeSize = () => (detail === TEXTURE_DETAIL.HIGH ? fullBakeSize : LOW_DETAIL_CUBE_SIZE);

  const bakeClassicCubemaps = () => {
    if (!useBaked) return;
    albedoCubeRT = bakeShaderToCubeRenderTarget(renderer, {
      size: bakeSize(),
      type: THREE.UnsignedByteType,
      generateMipmaps: true,
      fragmentShader: CLASSIC_BAKE_ALBEDO_FRAG,
      uniforms: bakeUniforms,
      existingTarget: albedoCubeRT
    });
    normalCubeRT = bakeShaderToCubeRenderTarget(renderer, {
      size: bakeSize(),
      type: THREE.UnsignedByteType,
      generateMipmaps: true,
      fragmentShader: CLASSIC_BAKE_NORMAL_FRAG,
      uniforms: bakeUniforms,
      existingTarget: normalCubeRT
    });
  };

  if (useBaked) {
    bakeClassicCubemaps();
  }

  const surfaceUniforms = {
    uSunDir: { value: sunDirVec.clone().normalize() },
    uShadowTint: { value: new THREE.Color(cfg.shadowTint || '#0a1f28') },
    uAtmoColor: { value: new THREE.Color(cfg.atmoColor || '#ffdd88') },
    uSurfaceRot: { value: new THREE.Matrix3() },
    ...(useBaked
      ? {
          uAlbedoCube: { value: albedoCubeRT.texture },
          uNormalCube: { value: normalCubeRT.texture }
        }
      : bakeUniforms)
  };

  const geo = new THREE.SphereGeometry(cfg.radius, 64, 48);
  const mat = new THREE.ShaderMaterial({
    uniforms: surfaceUniforms,
    vertexShader: CLASSIC_RUNTIME_VERT,
    fragmentShader: useBaked ? CLASSIC_BAKED_RUNTIME_FRAG : CLASSIC_LIVE_RUNTIME_FRAG,
    fog: false
  });

  const planet = new THREE.Mesh(geo, mat);
  group.add(planet);

  const syncRotationUniform = () => {
    group.updateMatrixWorld(true);
    planet.getWorldQuaternion(_tmpQuat);
    _tmpMat4.makeRotationFromQuaternion(_tmpQuat);
    surfaceUniforms.uSurfaceRot.value.setFromMatrix4(_tmpMat4);
  };
  syncRotationUniform();

  const haloGeo = new THREE.SphereGeometry(cfg.radius * 1.09, 48, 36);
  const haloUniforms = {
    uColor: { value: new THREE.Color(cfg.atmoColor || '#ffdd88') },
    uSunDir: { value: sunDirVec.clone().normalize() },
    uPlanetCenter: { value: new THREE.Vector3(...(cfg.position || [0, 0, 0])) },
    uPlanetRadius: { value: cfg.radius }
  };
  const haloMat = new THREE.ShaderMaterial({
    uniforms: haloUniforms,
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
      precision highp float;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      uniform vec3 uColor;
      uniform vec3 uSunDir;
      uniform vec3 uPlanetCenter;
      uniform float uPlanetRadius;
      void main() {
        // Analytically discard rays that hit the opaque planet disc (or point away from it
        // when the camera is inside the 1.09R halo shell) so the BackSide additive glow can
        // never z-fight or bleed through the planet surface at extreme near/far ratios.
        vec3 rd = normalize(vWorldPos - cameraPosition);
        vec3 oc = (cameraPosition - uPlanetCenter) / max(uPlanetRadius, 1.0);
        float b = dot(oc, rd);
        if (b >= 0.0 || length(cross(oc, rd)) < 0.997) discard;

        vec3 n = normalize(vNormal);
        vec3 v = -rd;
        // Smooth radial limb glow that peaks near planet edge and fades to zero at outer sphere boundary
        float ndv = clamp(abs(dot(n, v)), 0.0, 1.0);
        // Visible rim spans 0..0.40: peaks softly at the planet limb and falls smoothly to zero at the outer sphere edge.
        float rim = smoothstep(0.0, 0.40, ndv);
        float glow = rim * rim;
        float sunSide = smoothstep(-0.35, 0.65, dot(n, normalize(uSunDir)));
        float alpha = clamp(glow * (0.16 + 0.58 * sunSide), 0.0, 0.82);
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    fog: false
  });
  const haloMesh = new THREE.Mesh(haloGeo, haloMat);
  group.add(haloMesh);

  let ringInfo = null;
  let ringUniforms = null;
  if (cfg.hasRings) {
    const ringInner = cfg.radius * 1.32;
    const ringOuter = cfg.radius * 2.08;
    const ringGeo = new THREE.RingGeometry(ringInner, ringOuter, 96);
    ringUniforms = {
      uColor: { value: new THREE.Color(cfg.ringColor || '#f2c16b') },
      uPlanetCenter: { value: new THREE.Vector3(...(cfg.position || [0, 0, 0])) },
      uPlanetRadius: { value: cfg.radius }
    };
    const ringMat = new THREE.ShaderMaterial({
      uniforms: ringUniforms,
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
        precision highp float;
        varying vec2 vPos;
        varying vec3 vWorldPos;
        uniform vec3 uColor;
        uniform vec3 uPlanetCenter;
        uniform float uPlanetRadius;
        void main() {
          // Analytically occlude ring fragments behind the planet so back-side rings never
          // z-fight through the planet when flying through the ring plane (near ≈ 1).
          vec3 toFrag = vWorldPos - cameraPosition;
          float tFrag = length(toFrag);
          vec3 rd = toFrag / max(tFrag, 1e-4);
          vec3 oc = (cameraPosition - uPlanetCenter) / max(uPlanetRadius, 1.0);
          float b = dot(oc, rd);
          float dPerp = length(cross(oc, rd));
          if (b < 0.0 && dPerp < 0.997) {
            float tHit = (-b - sqrt(max(0.0, 0.997 * 0.997 - dPerp * dPerp))) * uPlanetRadius;
            if (tHit < tFrag) discard;
          }

          float r = length(vPos) / max(uPlanetRadius, 1.0);
          float bands = 0.5 + 0.32 * sin(r * 46.0) + 0.18 * cos(r * 112.0);
          float edge = smoothstep(1.32, 1.40, r) * (1.0 - smoothstep(1.96, 2.08, r));
          gl_FragColor = vec4(uColor, clamp(bands, 0.0, 1.0) * edge * 0.42);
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
    ringInfo = { mesh: rings, innerRadius: ringInner, outerRadius: ringOuter };
  }

  const lod = makeLodSwitcher(group);
  lod.add(planet);
  lod.add(haloMesh);

  return {
    group,
    planet,
    ringInfo,
    isBaked: useBaked,
    rebake: bakeClassicCubemaps,
    setLod: (tier) => lod.set(tier),
    get textureDetail() {
      return detail;
    },
    setTextureDetail(next) {
      if (next === detail) return;
      detail = next;
      bakeClassicCubemaps();
      // A new size means new render targets — repoint the runtime samplers at them
      if (useBaked) {
        surfaceUniforms.uAlbedoCube.value = albedoCubeRT.texture;
        surfaceUniforms.uNormalCube.value = normalCubeRT.texture;
      }
    },
    dispose() {
      lod.dispose();
      if (useBaked) {
        surfaceUniforms.uAlbedoCube.value = null;
        surfaceUniforms.uNormalCube.value = null;
      }
      albedoCubeRT?.dispose();
      normalCubeRT?.dispose();
      albedoCubeRT = null;
      normalCubeRT = null;
    },
    update(dt, worldPos) {
      if (worldPos) {
        haloUniforms.uPlanetCenter.value.copy(worldPos);
        if (ringUniforms) ringUniforms.uPlanetCenter.value.copy(worldPos);
      }
      planet.rotation.y += dt * (cfg.rotationSpeed ?? 0.008);
      syncRotationUniform();
    }
  };
}

const JUPITER_SHADER_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vLocalDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uAtmoColor;

  const float PI = 3.14159265359;

  // Modern fract-based hash replacing legacy sin-hash (which breaks across modern GPUs)
  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float rand(vec2 co, float seed) {
    return hash12(co + seed);
  }

  vec3 makeJupiter(vec2 uv) {
    float time = uTime;
    float timeScale = 0.5;
    vec2 zoom = vec2(20.0, 5.5);
    vec2 offset = vec2(2.0, 1.0);

    vec2 point = uv * zoom + offset;
    float a_x = 0.2;
    float a_y = 0.3;

    for (int i = 1; i < 10; i++) {
      float float_i = float(i);
      point.x += a_x * sin(float_i * point.y + time * timeScale);
      point.y += a_y * cos(float_i * point.x + time * 0.2);
    }

    float r = cos(point.x + point.y + 2.0) * 0.5 + 0.5;
    float g = sin(point.x + point.y + 2.2) * 0.5 + 0.5;
    float b = (sin(point.x + point.y + 1.0) + cos(point.x + point.y + 1.5)) * 0.5 + 0.5;

    vec3 col = vec3(r, g, b);
    col += vec3(0.5);

    return col;
  }

  void main() {
    vec3 dir = normalize(vLocalDir);
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 l = normalize(uSunDir);

    // Map 3D sphere direction to swapped (lat, lon) UV so point.y wraps by exact 2*PI (zero longitude seam)
    float lat = asin(clamp(dir.y, -1.0, 1.0)) / PI + 0.5;
    float lon = atan(dir.z, dir.x);
    vec2 sphereUv = vec2(lat, (lon + PI) / 5.5);

    vec3 surfaceColor = makeJupiter(sphereUv);
    // Smoothly blend into a singularity-free polar cap near |lat| -> 1
    float poleBlend = smoothstep(0.86, 0.99, abs(dir.y));
    if (poleBlend > 0.001) {
      vec2 poleUv = vec2(lat, (dir.x * 1.15 + dir.z * 1.15) / 5.5);
      surfaceColor = mix(surfaceColor, makeJupiter(poleUv), poleBlend);
    }

    // 3D spherical lighting & atmosphere inspired by the original Shadertoy shader
    float ndl = dot(n, l);
    float litCoord = clamp(ndl * 0.5 + 0.5, 0.0, 1.0);
    float light = 0.04 + 0.96 * pow(litCoord, 2.0 * (cos(uTime * 0.1 + 1.0) * 0.25 + 1.35));
    float lightAtmosphere = pow(litCoord, 2.0);
    float latShade = mix(0.62, 1.12, lat);

    vec3 litSurface = surfaceColor * light * latShade * 0.68;

    // Spherical limb distance matches 2D dis/radius exactly from every viewing angle
    float ndv = max(dot(n, v), 0.0);
    float limbDist = sqrt(max(1.0 - ndv * ndv, 0.0));
    float fresnelIntensity = pow(limbDist, 3.0);

    vec3 fresnel = mix(litSurface, uAtmoColor, clamp(fresnelIntensity * lightAtmosphere, 0.0, 1.0));
    // Subtle dithering via modern fract hash12 to prevent 8-bit terminator banding
    float dither = (rand(gl_FragCoord.xy, 0.0) - 0.5) / 255.0;

    gl_FragColor = vec4(max(fresnel + dither, 0.0), 1.0);
  }
`;

/**
 * Animated procedural gas-giant shader planet (domain-warped trigonometric bands + warm
 * Fresnel atmospheric rim & outer glow shell) for the Planets & Moons shader lab.
 */
function createJupiterShaderPlanet(cfg, sunDirVec) {
  const group = new THREE.Group();
  const atmoColor = new THREE.Color(cfg.atmoColor || '#b39980'); // vec3(0.7, 0.6, 0.5)

  const surfaceUniforms = {
    uTime: { value: cfg.initialTime ?? 0 },
    uSunDir: { value: sunDirVec.clone().normalize() },
    uAtmoColor: { value: atmoColor }
  };

  const geo = new THREE.SphereGeometry(cfg.radius, 64, 48);
  const mat = new THREE.ShaderMaterial({
    uniforms: surfaceUniforms,
    vertexShader: CLASSIC_RUNTIME_VERT,
    fragmentShader: JUPITER_SHADER_FRAG,
    fog: false
  });
  const planet = new THREE.Mesh(geo, mat);
  group.add(planet);

  // Outer warm atmospheric glow matching the shader's pow(outer, 2.8) falloff
  const haloGeo = new THREE.SphereGeometry(cfg.radius * 1.15, 48, 36);
  const haloUniforms = {
    uColor: { value: atmoColor.clone() },
    uSunDir: { value: sunDirVec.clone().normalize() },
    uPlanetCenter: { value: new THREE.Vector3(...(cfg.position || [0, 0, 0])) },
    uPlanetRadius: { value: cfg.radius }
  };
  const haloMat = new THREE.ShaderMaterial({
    uniforms: haloUniforms,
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
      precision highp float;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      uniform vec3 uColor;
      uniform vec3 uSunDir;
      uniform vec3 uPlanetCenter;
      uniform float uPlanetRadius;
      void main() {
        vec3 rd = normalize(vWorldPos - cameraPosition);
        vec3 oc = (cameraPosition - uPlanetCenter) / max(uPlanetRadius, 1.0);
        float b = dot(oc, rd);
        if (b >= 0.0 || length(cross(oc, rd)) < 0.997) discard;

        vec3 n = normalize(vNormal);
        vec3 v = -rd;
        float ndv = clamp(abs(dot(n, v)), 0.0, 1.0);
        float rim = smoothstep(0.0, 0.50, ndv);
        float glow = pow(rim, 2.8);
        float sunSide = smoothstep(-0.35, 0.65, dot(n, normalize(uSunDir)));
        float alpha = clamp(glow * (0.20 + 0.65 * sunSide), 0.0, 0.85);
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    fog: false
  });
  const haloMesh = new THREE.Mesh(haloGeo, haloMat);
  group.add(haloMesh);

  const lod = makeLodSwitcher(group);
  lod.add(planet);
  lod.add(haloMesh);

  return {
    group,
    planet,
    ringInfo: null,
    isBaked: false,
    rebake() {},
    setLod: (tier) => lod.set(tier),
    get textureDetail() {
      return TEXTURE_DETAIL.HIGH;
    },
    setTextureDetail() {},
    dispose() {
      lod.dispose();
    },
    update(dt, worldPos, animDt = dt) {
      if (worldPos) {
        haloUniforms.uPlanetCenter.value.copy(worldPos);
      }
      surfaceUniforms.uTime.value += animDt * (cfg.shaderSpeed ?? 1.0);
      planet.rotation.y += dt * (cfg.rotationSpeed ?? 0.008);
    }
  };
}

let _cachedBlackHoleNoise3D = null;

/**
 * Generates a tileable 32³ smooth 3D grey-noise volume texture (matching Shadertoy's iChannel2
 * 3D noise volume) once and caches it across black hole instances.
 */
function getBlackHoleNoise3DTexture() {
  if (_cachedBlackHoleNoise3D) return _cachedBlackHoleNoise3D;
  const size = 32;
  const data = new Uint8Array(size * size * size);
  let s = 1337901;
  for (let i = 0; i < data.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    data[i] = (s >>> 24) & 0xff;
  }
  const tex = new THREE.Data3DTexture(data, size, size, size);
  tex.format = THREE.RedFormat;
  tex.type = THREE.UnsignedByteType;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.wrapR = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  _cachedBlackHoleNoise3D = tex;
  return tex;
}

const BLACK_HOLE_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec3 vCenter;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vCenter = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

// Relativistic raymarched black hole with volumetric accretion disc (inspired by Matthew K. Wilson)
const BLACK_HOLE_FRAG = /* glsl */ `
  precision highp float;
  precision highp sampler3D;

  #define PI 3.14159265
  #ifndef BH_MAX_ITER
  #define BH_MAX_ITER 200
  #endif
  #define BH_RADIUS 1.0
  #define BH_DISC_RADIUS 8.0
  #define BH_BOUND_RADIUS 8.5

  varying vec3 vWorldPos;
  varying vec3 vCenter;

  uniform sampler3D uNoiseTex;
  uniform float uCoreRadius;
  uniform float uTime;
  uniform vec3 uSunPos;
  uniform float uIntensity;
  uniform float uRollAngle;
  uniform float uPitchAngle;

  // Modern fract-based hash for subtle lensed background star glints
  float bhHash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  vec2 getPolarUV(vec3 pos) {
    float dist = length(pos.xz);
    float u = atan(pos.z, pos.x) / (2.0 * PI) + 0.5;
    float v = (dist - BH_RADIUS) / (BH_DISC_RADIUS - BH_RADIUS);
    return vec2(u, v);
  }

  float getCloudDensity(vec3 pos) {
    float absY = abs(pos.y);
    if (absY >= 0.32) return 0.0;
    float dist = length(pos.xz);
    if (dist < BH_RADIUS || dist > BH_DISC_RADIUS) return 0.0;

    const vec3 scale = vec3(4.0, 2.0, 4.0);
    vec2 uv = getPolarUV(pos);

    float speed = 0.04;
    float angle = speed * uTime + (1.0 - uv.y);

    vec3 samplePos = vec3(uv.x + angle, (pos.y + 0.3) / 0.6, uv.y);

    float noise = texture(uNoiseTex, samplePos * scale).r +
      texture(uNoiseTex, samplePos * scale * 0.5).r +
      texture(uNoiseTex, samplePos * scale * 0.25).r;
    float heightGradient = 1.0 - smoothstep(0.0, 0.3, absY);

    return noise * heightGradient * (1.0 - smoothstep(BH_DISC_RADIUS * 0.25, BH_DISC_RADIUS, dist));
  }

  vec3 getColor(vec3 pos) {
    float dist = length(pos.xz);
    vec3 centralColor = vec3(1.0, 1.0, 1.0);
    vec3 middleColor = vec3(0.9, 0.7, 0.7);
    vec3 edgeColor = vec3(0.1, 0.1, 0.5);
    float ratio = clamp((dist - BH_RADIUS) / BH_DISC_RADIUS, 0.0, 1.0);
    if (ratio < 0.5) {
      return mix(centralColor, middleColor, ratio * 2.0) * mix(uIntensity, 0.0, ratio);
    } else {
      return mix(middleColor, edgeColor, (ratio - 0.5) * 2.0) * mix(uIntensity, 0.0, ratio);
    }
  }

  vec3 getLighting(vec3 pos) {
    vec3 o = pos;
    vec3 d = normalize(uSunPos - pos);

    float s = 0.1;
    vec3 color = getColor(pos);
    for (int it = 0; it < 2; it++) {
      o += d * s;
      float density = getCloudDensity(o);
      color *= exp(-density * s);
    }

    return color;
  }

  void main() {
    // Build a camera-facing orthonormal frame with fixed iconic grazing pitch & diagonal roll
    // so the black hole always presents its signature edge-on lensed silhouette from any angle.
    vec3 toCam = cameraPosition - vCenter;
    float camDist = max(length(toCam), 1e-4);
    vec3 fwd = toCam / camDist;
    vec3 worldUp = abs(fwd.y) < 0.995 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0);
    vec3 right = normalize(cross(worldUp, fwd));
    vec3 up = cross(fwd, right);

    float cr = cos(uRollAngle);
    float sr = sin(uRollAngle);
    vec3 bx = right * cr + up * sr;
    vec3 uTilted = -right * sr + up * cr;

    float cp = cos(uPitchAngle);
    float sp = sin(uPitchAngle);
    vec3 by = uTilted * cp + fwd * sp;
    vec3 bz = -uTilted * sp + fwd * cp;

    vec3 fragDelta = vWorldPos - vCenter;
    vec3 camLocal = vec3(0.0, sp, cp) * (camDist / uCoreRadius);
    vec3 fragLocal = vec3(dot(fragDelta, bx), dot(fragDelta, by), dot(fragDelta, bz)) / uCoreRadius;
    vec3 rd = normalize(fragLocal - camLocal);

    // Intersect bounding sphere in normalized black-hole units (RADIUS = 1, DISC_RADIUS = 8)
    float b = dot(camLocal, rd);
    float c = dot(camLocal, camLocal) - BH_BOUND_RADIUS * BH_BOUND_RADIUS;
    float h = b * b - c;
    if (h < 0.0) discard;

    float sqrtH = sqrt(h);
    float tEnter = max(0.0, -b - sqrtH);
    float tExit = -b + sqrtH;
    if (tExit <= 0.0) discard;

    vec3 o = camLocal + rd * tEnter;
    vec3 d = rd;

    float dist = length(o);
    float t = 1.0;
    vec3 color = vec3(0.0);

    for (int it = 0; it < BH_MAX_ITER; it++) {
      dist = length(o);
      if (dist <= BH_RADIUS) break;
      if (dist > BH_BOUND_RADIUS + 0.35 && dot(o, d) > 0.0) break;

      float s = clamp(0.2 * (dist - BH_RADIUS), 0.015, 0.095);

      // Relativistic geodesic light bending around the black hole
      vec3 O = o / dist;
      vec3 A = -BH_RADIUS / (dist * dist * dist) * (O - 3.0 * dot(d, O) * d);
      d = normalize(d + A * s);
      o += d * s;

      float density = getCloudDensity(o);
      if (density > 0.01) {
        vec3 currColor = getLighting(o);
        color += currColor * density * s * t;
        t *= exp(-density * s);
        if (t < 0.05) break;
      }
    }

    if (dist <= BH_RADIUS) {
      // Captured by the event horizon: pitch-black core occluded behind any foreground disc emission
      gl_FragColor = vec4(color, 1.0);
      return;
    }

    // Subtle Einstein-ring lensed pinpoint star glints on strongly bent rays near the photon sphere
    float bend = length(d - rd);
    if (bend > 0.14) {
      vec2 skyUv = vec2(atan(d.z, d.x) / (2.0 * PI) + 0.5, asin(clamp(d.y, -1.0, 1.0)) / PI + 0.5);
      vec2 cell = floor(skyUv * vec2(260.0, 130.0));
      float starRoll = bhHash12(cell);
      if (starRoll > 0.992) {
        vec2 cellF = fract(skyUv * vec2(260.0, 130.0)) - 0.5;
        float star = smoothstep(0.35, 0.0, length(cellF)) * smoothstep(0.14, 0.55, bend);
        color += vec3(0.92, 0.94, 1.0) * star * 1.15 * t;
      }
    }

    float alpha = clamp(1.0 - t, 0.0, 1.0);
    if (alpha < 0.002 && dot(color, color) < 1e-6) discard;
    gl_FragColor = vec4(color, alpha);
  }
`;

/**
 * Relativistic raymarched black hole with glowing volumetric accretion disc and gravitational
 * lensing (BackSide bounding sphere rendered with premultiplied transmittance compositing).
 * Always orients its grazing disc plane relative to the viewer so the lensed silhouette stays
 * crisp from every approach angle.
 */
function createBlackHolePlanet(cfg, _sunDirVec, { isMobile = false } = {}) {
  const group = new THREE.Group();
  // cfg.radius represents the visual footprint radius (~DISC_RADIUS in local normalized units)
  const boundScale = 8.5;
  const coreRadius = (cfg.radius || 28) / boundScale;
  const boundRadius = coreRadius * boundScale;

  const noiseTex = getBlackHoleNoise3DTexture();

  const uniforms = {
    uNoiseTex: { value: noiseTex },
    uCoreRadius: { value: coreRadius },
    uTime: { value: cfg.initialTime ?? 12.0 },
    uSunPos: { value: new THREE.Vector3(100.0, 100.0, 100.0) },
    uIntensity: { value: cfg.intensity ?? 2.0 },
    // Negative roll tilts left wing up & right wing down (~20°); slight pitch (~2.6°) gives
    // a razor-thin edge-on crossing belt with prominent upper & lower gravitational lensing arches
    uRollAngle: { value: cfg.rollAngle ?? -0.35 },
    uPitchAngle: { value: cfg.pitchAngle ?? 0.045 }
  };

  const geo = new THREE.SphereGeometry(boundRadius, 48, 36);
  const mat = new THREE.ShaderMaterial({
    defines: {
      BH_MAX_ITER: isMobile ? 130 : 200
    },
    uniforms,
    vertexShader: BLACK_HOLE_VERT,
    fragmentShader: BLACK_HOLE_FRAG,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    // Premultiplied emission + transmittance absorption: src.rgb * 1 + dst.rgb * (1 - src.a)
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    fog: false
  });

  const planet = new THREE.Mesh(geo, mat);
  planet.renderOrder = 4;
  group.add(planet);

  const lod = makeLodSwitcher(group);
  lod.add(planet);

  return {
    group,
    planet,
    ringInfo: null,
    isBaked: false,
    rebake() {},
    setLod: (tier) => lod.set(tier),
    get textureDetail() {
      return TEXTURE_DETAIL.HIGH;
    },
    setTextureDetail() {},
    dispose() {
      lod.dispose();
    },
    update(dt, _worldPos, animDt = dt) {
      uniforms.uTime.value += animDt;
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
  if (cfg.shaderStyle === 'jupiter-shader') {
    return createJupiterShaderPlanet(cfg, sunDirVec, options);
  }
  if (cfg.shaderStyle === 'black-hole') {
    return createBlackHolePlanet(cfg, sunDirVec, options);
  }
  return createClassicPlanet(cfg, sunDirVec, options);
}
