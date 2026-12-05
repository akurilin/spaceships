import * as THREE from 'three';
import { disposeGroupResources } from '../rendering/disposeGroupResources.js';
import { mergeStaticMeshes } from '../rendering/mergeStaticMeshes.js';
import {
  buildMeshColliderData,
  collideSpheresWithMeshInstance,
  collideSpheresWithRingGate,
  collideSpheresWithDerelictStation
} from './collision.js';
import {
  createNebulaCloudTexture,
  createHullPBRSet,
  createAsteroidPBRTextures,
  createGlowSpriteTexture
} from '../textures/proceduralTextures.js';
import { createCelestialBody, PLANET_LOD, TEXTURE_DETAIL } from './planetBuilder.js';
import { buildDebrisCatalog } from './debrisCatalog.js';
import { VolumetricNebula } from './volumetricNebula.js';
import { resolveMapAnchors } from '../config/mapSchema.js';

/*
 * Real-scale celestial LOD & far-pass tuning (all pixel values are on-screen radius in CSS px).
 *
 *   radius px:  0 ──── 1.5 ─────────── 60 ────────────▶
 *               POINT  │     LOW        │     FULL
 *               (dot)  │ coarse sphere  │ authored spheres
 *
 * Upward transitions use a ×LOD_HYSTERESIS higher threshold so a body sitting on a boundary
 * never flickers between tiers.
 */
const LOD_POINT_MAX_PX = 1.5;
const LOD_LOW_MAX_PX = 60;
const LOD_HYSTERESIS = 1.2;
// First time a body exceeds this radius its cubemaps re-bake at full resolution (one-way)
const TEXTURE_UPGRADE_PX = 40;
// Nominal view used to guess spawn-time texture detail before the first real frame
const NOMINAL_VIEW_HEIGHT_PX = 1000;
const NOMINAL_FOV_DEG = 60;
const IMPOSTOR_SIZE_PX = 3;
// Far-pass clip planes: near sits at this fraction of the gap to the nearest body's outer
// geometry (after the screen-corner correction in syncFarCamera), far just past the farthest
// body's back side (radius × FAR_BODY_EXTENT)
const FAR_NEAR_FRACTION = 0.7;
const FAR_NEAR_MIN = 1;
const FAR_BODY_EXTENT = 2.2;
const CLOUD_ENVELOPE = 1.01; // Outermost layer that faces the camera (surface + cloud deck)
const DEFAULT_FAR_NEAR = 1;
const DEFAULT_FAR_FAR = 1e6;
const DUST_OPACITY = 0.72;
const _tmpRingQuat = new THREE.Quaternion();

/** Exact 3D Euclidean distance from `point` to a flat ring annulus centred at `center`. */
function distanceToRingAnnulus(point, center, ringNormal, innerRadius, outerRadius, tmp) {
  tmp.subVectors(point, center);
  const h = tmp.dot(ringNormal);
  const rho = Math.sqrt(Math.max(0, tmp.lengthSq() - h * h));
  const dr = rho < innerRadius ? innerRadius - rho : rho > outerRadius ? rho - outerRadius : 0;
  return Math.hypot(h, dr);
}

/** On-screen radius in pixels of a sphere of `radius` at `dist` (centre distance). */
function projectedRadiusPx(radius, dist, fovDeg, viewHeightPx) {
  const angR = Math.asin(Math.min(1, radius / Math.max(dist, 1e-6)));
  const halfFov = THREE.MathUtils.degToRad(fovDeg) * 0.5;
  return (Math.tan(Math.min(angR, 1.4)) / Math.tan(halfFov)) * viewHeightPx * 0.5;
}

function setClip(camera, near, far) {
  if (camera.near === near && camera.far === far) return;
  camera.near = near;
  camera.far = far;
  camera.updateProjectionMatrix();
}

/** Single-vertex dot standing in for a body smaller than ~1.5 px on screen. */
function createImpostorPoint(spec) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3));
  const mat = new THREE.PointsMaterial({
    color: new THREE.Color(spec.atmoColor || spec.baseColor || spec.shallowColor || '#ffffff'),
    size: IMPOSTOR_SIZE_PX,
    sizeAttenuation: false,
    depthWrite: false,
    fog: false
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.visible = false;
  return pts;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wrapCoord(val, center, halfSpan) {
  const span = halfSpan * 2;
  let d = val - center;
  if (d > halfSpan) d -= Math.ceil((d - halfSpan) / span) * span;
  else if (d < -halfSpan) d += Math.ceil((-halfSpan - d) / span) * span;
  return center + d;
}

/**
 * Generates a matched 3-tier Level-of-Detail (LOD0 / LOD1 / LOD2) set of organic
 * cratered asteroid geometries from a single deterministic shape recipe so LOD switches
 * preserve the exact silhouette and crater placement with zero visual snapping!
 */
export function createAsteroidLODGeometries(seed = 11) {
  const rng = mulberry32(seed);

  // Shared deterministic crater field & tectonic displacement recipe across all 3 LODs
  const craters = [];
  for (let c = 0; c < 10; c++) {
    const theta = rng() * Math.PI * 2;
    const phi = Math.acos(2 * rng() - 1);
    craters.push({
      center: new THREE.Vector3(
        Math.sin(phi) * Math.cos(theta),
        Math.sin(phi) * Math.sin(theta),
        Math.cos(phi)
      ),
      radius: 0.22 + rng() * 0.32,
      depth: 0.09 + rng() * 0.12
    });
  }

  const axX = 0.85 + rng() * 0.42;
  const axY = 0.65 + rng() * 0.35;
  const axZ = 0.82 + rng() * 0.45;
  const p1 = rng() * 20;
  const p2 = rng() * 20;
  const p3 = rng() * 20;

  const evalSurfaceRadius = (dx, dy, dz) => {
    const n1 = Math.sin(dx * 2.6 + p1) * Math.cos(dy * 2.4 - p2) * Math.sin(dz * 2.8 + p3);
    const n2 = 1.0 - Math.abs(Math.sin(dx * 5.2 - dz * 4.7 + p2) * Math.cos(dy * 5.5 + p1));
    const n3 = Math.sin(dx * 11.3 + dy * 9.7) * Math.cos(dz * 10.4 - p3);

    let radius = 1.0 + n1 * 0.22 + (n2 - 0.5) * 0.14 + n3 * 0.035;

    for (let c = 0; c < craters.length; c++) {
      const cr = craters[c];
      const cx = dx - cr.center.x;
      const cy = dy - cr.center.y;
      const cz = dz - cr.center.z;
      const dist = Math.hypot(cx, cy, cz);
      if (dist < cr.radius * 1.28) {
        const u = dist / cr.radius;
        if (u < 1.0) {
          radius -= (1.0 - u * u) * cr.depth;
        } else {
          const rimU = (u - 1.0) / 0.28;
          radius += Math.sin(rimU * Math.PI) * cr.depth * 0.24;
        }
      }
    }
    return radius;
  };

  // Exact analytical inside-surface test for the star-shaped asteroid in local unscaled space.
  // Because vertex v(dir) = (dir.x * r(dir) * axX, dir.y * r(dir) * axY, dir.z * r(dir) * axZ),
  // dividing any local point by (axX, axY, axZ) recovers dir * uLen, so it is inside iff uLen < r(dir).
  const invAxX = 1 / axX;
  const invAxY = 1 / axY;
  const invAxZ = 1 / axZ;
  const isInsideLocal = (lx, ly, lz) => {
    const ux = lx * invAxX;
    const uy = ly * invAxY;
    const uz = lz * invAxZ;
    const uLen = Math.hypot(ux, uy, uz);
    if (uLen < 1e-5) return true;
    const invLen = 1 / uLen;
    return uLen < evalSurfaceRadius(ux * invLen, uy * invLen, uz * invLen);
  };

  const buildAtDetail = (detail) => {
    const geo = new THREE.IcosahedronGeometry(1.0, detail);
    const pos = geo.attributes.position;
    const v = new THREE.Vector3();
    const dir = new THREE.Vector3();

    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      dir.copy(v).normalize();
      const radius = evalSurfaceRadius(dir.x, dir.y, dir.z);
      v.set(dir.x * radius * axX, dir.y * radius * axY, dir.z * radius * axZ);
      pos.setXYZ(i, v.x, v.y, v.z);
    }

    geo.computeVertexNormals();
    return geo;
  };

  const lod0 = buildAtDetail(4); // LOD0: Hero close-up (500 tris — also used directly for exact BVH collision!)
  const lod1 = buildAtDetail(3); // LOD1: Mid-range (320 tris)
  const lod2 = buildAtDetail(2); // LOD2: Far horizon silhouette (180 tris)

  return {
    geometries: [lod0, lod1, lod2],
    colliderData: buildMeshColliderData(lod0, { isInsideLocal })
  };
}

/**
 * Injects spherical distance-based atmospheric haze blending + fine interleaved-gradient-noise
 * horizon dissolve into any Three.js MeshStandardMaterial (supporting InstancedMesh!).
 * Guarantees asteroids and debris emerge silently out of the distant nebula with ZERO pop-in.
 */
function attachHorizonDissolve(material, { fadeStart, fadeEnd, sharedUniforms }) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uPlayerPos = sharedUniforms.uPlayerPos;
    shader.uniforms.uHazeColor = sharedUniforms.uHazeColor;
    shader.uniforms.uFadeStart = { value: fadeStart };
    shader.uniforms.uFadeEnd = { value: fadeEnd };

    shader.vertexShader =
      `uniform vec3 uPlayerPos;\nvarying float vPlayerDist;\n` +
      shader.vertexShader.replace(
        '#include <project_vertex>',
        /* glsl */ `
        vec4 hWorldPos = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          hWorldPos = instanceMatrix * hWorldPos;
        #endif
        hWorldPos = modelMatrix * hWorldPos;
        vPlayerDist = length(hWorldPos.xyz - uPlayerPos);
        #include <project_vertex>
        `
      );

    shader.fragmentShader =
      `uniform vec3 uHazeColor;\nuniform float uFadeStart;\nuniform float uFadeEnd;\nvarying float vPlayerDist;\n` +
      `float horizonIGN(vec2 p) {\n  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));\n}\n` +
      shader.fragmentShader.replace(
        '#include <dithering_fragment>',
        /* glsl */ `
        float hazeT = smoothstep(uFadeStart, uFadeEnd, vPlayerDist);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uHazeColor, hazeT * 0.96);
        float dissolveStart = mix(uFadeStart, uFadeEnd, 0.68);
        float dissolveT = smoothstep(dissolveStart, uFadeEnd, vPlayerDist);
        if (dissolveT > 0.001 && dissolveT >= horizonIGN(gl_FragCoord.xy)) {
          discard;
        }
        #include <dithering_fragment>
        `
      );
  };
  material.customProgramCacheKey = () => `horizon-dissolve-${fadeStart}-${fadeEnd}`;
}

// Dead ring gates: fraction of the ring that survived (radians = fraction × 2π), and how
// many structural pieces have been torn away
const GATE_ARC_MIN = 0.55;
const GATE_ARC_MAX = 0.85;
const GATE_MISSING_CLAMP_CHANCE = 0.3;
const GATE_MISSING_RIB_CHANCE = 0.22;
// Damaged clamp modules sit slightly askew (max radians of twist)
const GATE_CLAMP_WARP = 0.14;
// Inert motion of the wrecks: radians/sec of tumble and units/sec of drift
const GATE_TUMBLE_RATE = 0.012;
const GATE_DRIFT_SPEED = 0.35;

/**
 * Builds a colossal DEAD ring gate (inspired by HX_MzeWWMAEtItf.jpg & HX_MzeiWMAAiOPS.jpg):
 * a fractured, powered-down megastructure drifting as debris. No lights, no energy track,
 * missing clamps and ribs, twisted modules, torn girders at the break.
 */
export function createHyperRingGate(hullMat, darkMat, gunmetalMat, radius = 44, seed = 1, { mergeMeshes = true } = {}) {
  const gate = new THREE.Group();
  // Small deterministic LCG so each wreck is different but stable between sector loads
  let state = (seed * 2654435761) >>> 0;
  const rand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const arc = Math.PI * 2 * THREE.MathUtils.lerp(GATE_ARC_MIN, GATE_ARC_MAX, rand());

  // 1. Concentric Triple-Ring Structural Skeleton:
  // Outer heavy armored torus casing
  const outerShell = new THREE.Mesh(
    new THREE.TorusGeometry(radius + 2.4, 2.8, 12, 72, arc),
    hullMat
  );
  gate.add(outerShell);

  // Mid recessed structural frame ring (offset front & back to form deep industrial channel!)
  for (const zOff of [-3.4, 3.4]) {
    const flankRing = new THREE.Mesh(
      new THREE.TorusGeometry(radius - 0.6, 1.35, 10, 72, arc),
      darkMat
    );
    flankRing.position.z = zOff;
    gate.add(flankRing);
  }

  // Inner armored conduit ring + long-dead (unlit, scorched) energy track
  const innerArmor = new THREE.Mesh(
    new THREE.TorusGeometry(radius - 3.6, 1.15, 10, 72, arc),
    gunmetalMat
  );
  gate.add(innerArmor);

  const energyRing = new THREE.Mesh(
    new THREE.TorusGeometry(radius - 4.75, 0.72, 12, 128, arc),
    darkMat
  );
  gate.add(energyRing);

  // 2. Dense Radial Structural Truss Ribs (40 radial cross-beams inside the ring trench!)
  const ribCount = 36;
  const ribGeo = new THREE.BoxGeometry(6.2, 0.75, 7.6);
  for (let i = 0; i < ribCount; i++) {
    if (rand() < GATE_MISSING_RIB_CHANCE) continue;
    const a = (i / ribCount) * arc;
    const rib = new THREE.Mesh(ribGeo, i % 3 === 0 ? gunmetalMat : darkMat);
    rib.position.set(Math.cos(a) * radius, Math.sin(a) * radius, 0);
    rib.rotation.z = a;
    gate.add(rib);
  }

  // 3. Monumental Stepped Armor Clamp Superstructures, Silos, Windows & Antenna Spires!
  const clampColliders = [];
  const spireColliders = [];
  const clampCount = 12;
  for (let i = 0; i < clampCount; i++) {
    if (rand() < GATE_MISSING_CLAMP_CHANCE) continue;
    const a = (i / clampCount) * arc;
    const mod = new THREE.Group();
    mod.position.set(Math.cos(a) * (radius + 0.5), Math.sin(a) * (radius + 0.5), 0);
    mod.rotation.set(
      (rand() - 0.5) * GATE_CLAMP_WARP,
      (rand() - 0.5) * GATE_CLAMP_WARP,
      a + (rand() - 0.5) * GATE_CLAMP_WARP
    );

    const modQuat = new THREE.Quaternion().setFromEuler(mod.rotation);
    clampColliders.push({
      center: mod.position.clone(),
      quat: modQuat,
      halfExtents: new THREE.Vector3(5.2, 3.6, 6.8)
    });

    // Stepped tiered armor housing (wide base + narrower upper superstructure = real sci-fi scale!)
    const baseBlock = new THREE.Mesh(new THREE.BoxGeometry(8.6, 6.4, 11.2), hullMat);
    mod.add(baseBlock);

    const upperDeck = new THREE.Mesh(new THREE.BoxGeometry(5.8, 4.4, 13.6), darkMat);
    upperDeck.position.x = 2.2;
    mod.add(upperDeck);

    // Armored lateral heat-sink radiator fins protruding on Z flanks
    for (const side of [-1, 1]) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(6.8, 1.4, 0.55), gunmetalMat);
      fin.position.set(1.2, side * 3.5, side * 4.8);
      mod.add(fin);
    }

    // Dark, gutted hangar bay recess (once lit, now dead)
    if (i % 2 === 0) {
      const bay = new THREE.Mesh(new THREE.BoxGeometry(1.1, 2.2, 5.2), darkMat);
      bay.position.set(-4.35, 0, 0);
      mod.add(bay);
    }

    // Spherical/cylindrical pressurized fuel silo tucked beside alternating clamps
    if (i % 2 === 1) {
      const silo = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 2.1, 7.8, 12), gunmetalMat);
      silo.rotation.x = Math.PI / 2;
      silo.position.set(5.4, 2.4, 0);
      mod.add(silo);
    }

    // Tall tapered communication & sensor spires radiating outward (signature HX_MzeWWMAEtItf!)
    const spireCount = i % 2 === 0 ? 2 : 1;
    for (let sp = 0; sp < spireCount; sp++) {
      const spireLen = 15 + ((i * 7 + sp * 11) % 24);
      const spY = (sp - 0.35) * 2.4;
      const spZ = (sp - 0.5) * 4.2;
      const spire = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.72, spireLen, 8),
        sp === 0 ? darkMat : hullMat
      );
      spire.rotation.z = -Math.PI / 2;
      spire.position.set(4.5 + spireLen * 0.48, spY, spZ);
      mod.add(spire);

      // Record spire capsule in gate-local space
      const spA = new THREE.Vector3(4.5, spY, spZ).applyQuaternion(modQuat).add(mod.position);
      const spB = new THREE.Vector3(4.5 + spireLen, spY, spZ).applyQuaternion(modQuat).add(mod.position);
      spireColliders.push({ a: spA, b: spB, r: 0.75 });

      // Crossbar mast & aviation beacon tip
      const cross = new THREE.Mesh(new THREE.BoxGeometry(0.45, 3.6, 0.45), gunmetalMat);
      cross.position.set(4.5 + spireLen * 0.78, spY, spZ);
      mod.add(cross);

      if (sp === 0) {
        // Burnt-out aviation beacon housing
        const tipBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.65, 8, 8), darkMat);
        tipBeacon.position.set(4.5 + spireLen * 0.96, spY, spZ);
        mod.add(tipBeacon);
      }
    }

    gate.add(mod);
  }

  // 4. Jagged exposed structural girders at both fractured ends
  {
    for (const endAngle of [0, arc]) {
      for (let g = 0; g < 4; g++) {
        const girder = new THREE.Mesh(new THREE.BoxGeometry(0.9, 9 + g * 3.5, 1.1), gunmetalMat);
        const rOff = radius + (g - 1.5) * 2.1;
        girder.position.set(Math.cos(endAngle) * rOff, Math.sin(endAngle) * rOff, (g - 1.5) * 1.9);
        girder.rotation.z = endAngle + (g - 1.5) * 0.12 + (rand() - 0.5) * 0.5;
        gate.add(girder);
      }
    }
  }

  const collider = {
    radius,
    arc,
    tubeRadius: 5.4,
    broadphaseR: radius + 45,
    clamps: clampColliders,
    spires: spireColliders
  };

  if (mergeMeshes) {
    mergeStaticMeshes(gate, { namePrefix: `ringGate_${seed}` });
  }

  return { group: gate, radius, collider };
}

/**
 * Builds a HYPERREALISTIC Colossal Derelict Spinal Vessel / Orbital Engine Tower
 * directly inspired by HX_MzdjWIAAZl2i.jpg, HX_MzdTWYAI3T59.jpg & HX_MzeCW8AAgpeC.jpg!
 */
export function createHyperDerelictStation(hullMat, darkMat, gunmetalMat, accentHex, { mergeMeshes = true } = {}) {
  const wreck = new THREE.Group();
  const warmMat = new THREE.MeshBasicMaterial({ color: 0xffd066 });
  const accentGlowMat = new THREE.MeshBasicMaterial({ color: accentHex, side: THREE.DoubleSide });

  // 1. Multi-tiered Stepped Lathe Industrial Spinal Hull (rich silhouettes, never a plain cylinder!)
  const spineProfile = [
    new THREE.Vector2(11, -95),
    new THREE.Vector2(16, -86),
    new THREE.Vector2(16, -54),
    new THREE.Vector2(21, -48),
    new THREE.Vector2(21, -18),
    new THREE.Vector2(15.5, -12),
    new THREE.Vector2(15.5, 16),
    new THREE.Vector2(20, 22),
    new THREE.Vector2(20, 56),
    new THREE.Vector2(14.5, 66),
    new THREE.Vector2(17, 78)
  ];
  const spineGeo = new THREE.LatheGeometry(spineProfile, 24);
  wreck.add(new THREE.Mesh(spineGeo, hullMat));

  // 2. Iconic 24-Ribbed Colossal Retro-Thruster Bell Nozzle (straight out of HX_MzdjWIAAZl2i!)
  const bellProfile = [
    new THREE.Vector2(16.5, 76),
    new THREE.Vector2(21.5, 86),
    new THREE.Vector2(30.5, 102),
    new THREE.Vector2(41.5, 120),
    new THREE.Vector2(45.0, 128),
    new THREE.Vector2(43.2, 128),
    new THREE.Vector2(28.0, 100),
    new THREE.Vector2(15.0, 76)
  ];
  const bellGeo = new THREE.LatheGeometry(bellProfile, 32);
  wreck.add(new THREE.Mesh(bellGeo, darkMat));

  // 24 Bold External Longitudinal Cooling Ribs around the colossal engine bell!
  const ribCount = 24;
  for (let i = 0; i < ribCount; i++) {
    const a = (i / ribCount) * Math.PI * 2;
    const rib = new THREE.Mesh(new THREE.BoxGeometry(1.35, 52, 3.2), gunmetalMat);
    const midR = 30.5;
    rib.position.set(Math.cos(a) * midR, 102, Math.sin(a) * midR);
    rib.rotation.y = -a;
    rib.rotation.z = -0.49; // Matches flare slope of bell!
    wreck.add(rib);
  }

  // Heavy reinforcing circumferential flange bands around the engine bell
  for (const [yPos, rad] of [
    [88, 23.2],
    [104, 32.5],
    [122, 43.2]
  ]) {
    const flange = new THREE.Mesh(new THREE.TorusGeometry(rad, 1.4, 8, 36), gunmetalMat);
    flange.rotation.x = Math.PI / 2;
    flange.position.y = yPos;
    wreck.add(flange);
  }

  // Deep glowing ember combustion chamber inside the colossal nozzle bell
  const emberCore = new THREE.Mesh(new THREE.CircleGeometry(19.5, 24), accentGlowMat);
  emberCore.rotation.x = Math.PI / 2;
  emberCore.position.y = 84;
  wreck.add(emberCore);

  // 3. Monumental Segmented Docking Collars, Tank Clusters & External Superstructures
  for (const yPos of [-42, 10, 52]) {
    const collar = new THREE.Mesh(new THREE.TorusGeometry(27.5, 3.4, 10, 28), darkMat);
    collar.rotation.x = Math.PI / 2;
    collar.position.y = yPos;
    wreck.add(collar);

    // 8 radial docking clamp piers connecting collar to main spinal hull
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const pier = new THREE.Mesh(new THREE.BoxGeometry(13.5, 4.2, 4.8), k % 2 === 0 ? hullMat : gunmetalMat);
      pier.position.set(Math.cos(a) * 23, yPos, Math.sin(a) * 23);
      pier.rotation.y = -a;
      wreck.add(pier);
    }
  }

  // Massive Deep-Space Parabolic Dish Antenna (signature detail from HX_MzdiXEAMNYIL!)
  const dishPts = [
    new THREE.Vector2(0.5, 0),
    new THREE.Vector2(9, 1.4),
    new THREE.Vector2(17, 4.2),
    new THREE.Vector2(21, 7.6)
  ];
  const giantDish = new THREE.Mesh(new THREE.LatheGeometry(dishPts, 28), darkMat);
  giantDish.position.set(-28, -28, 12);
  giantDish.rotation.z = 0.95;
  giantDish.rotation.x = 0.4;
  wreck.add(giantDish);

  // External pressurized fuel silo clusters strapped along the spinal hull
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.3;
    const tank = new THREE.Mesh(new THREE.CapsuleGeometry(3.6, 22, 6, 12), gunmetalMat);
    tank.position.set(Math.cos(a) * 21.5, -62, Math.sin(a) * 21.5);
    wreck.add(tank);
  }

  // Towering external communications & radiator masts
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const len = 26 + (i % 4) * 14;
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.85, len, 8), darkMat);
    mast.rotation.z = Math.PI / 2;
    mast.position.set(Math.cos(a) * (19 + len * 0.45), -68 + i * 12, Math.sin(a) * (19 + len * 0.45));
    mast.rotation.y = -a;
    wreck.add(mast);
  }

  // Warm illuminated hangar bay alcoves (matching HX_MzdtXYAAkmOB & HX_MzeCW8AAgpeC!)
  for (const [yPos, ang] of [
    [-30, 0.2],
    [-16, 0.2],
    [28, 1.4],
    [40, -1.1]
  ]) {
    const bayGroup = new THREE.Group();
    bayGroup.position.set(Math.cos(ang) * 20.4, yPos, Math.sin(ang) * 20.4);
    bayGroup.rotation.y = -ang;
    const frame = new THREE.Mesh(new THREE.BoxGeometry(2.6, 11.5, 8.2), darkMat);
    bayGroup.add(frame);
    const glow = new THREE.Mesh(new THREE.BoxGeometry(2.8, 8.6, 5.8), warmMat);
    bayGroup.add(glow);
    wreck.add(bayGroup);
  }

  wreck.userData.collider = {
    broadphaseR: 138,
    profile: [
      { y: -95, r: 12 },
      { y: -86, r: 16.5 },
      { y: -54, r: 24.5 }, // includes strapped fuel tank cluster
      { y: -48, r: 21.5 },
      { y: -18, r: 21.5 },
      { y: -12, r: 16.0 },
      { y: 16, r: 16.0 },
      { y: 22, r: 20.5 },
      { y: 56, r: 20.5 },
      { y: 66, r: 15.0 },
      { y: 76, r: 17.5 },
      { y: 86, r: 23.0 },
      { y: 102, r: 32.5 },
      { y: 120, r: 43.0 },
      { y: 128, r: 45.5 }
    ],
    collars: [
      { y: -42, majorR: 27.5, tubeR: 3.8 },
      { y: 10, majorR: 27.5, tubeR: 3.8 },
      { y: 52, majorR: 27.5, tubeR: 3.8 }
    ],
    dishCenter: new THREE.Vector3(-28, -28, 12),
    dishRadius: 19
  };

  if (mergeMeshes) {
    mergeStaticMeshes(wreck, { namePrefix: 'derelict' });
  }

  return wreck;
}

export class SpaceEnvironment {
  /**
   * @param farScene  separate scene rendered first with its own clip planes (see syncFarCamera);
   *                  real-scale planets live there so their million-unit depth range never
   *                  costs the ship & debris any depth precision.
   */
  constructor(
    scene,
    initialSector,
    { renderer = null, isMobile = false, mergeMeshes = true, bakeShaders = true, farScene = null } = {}
  ) {
    this.scene = scene;
    this.renderer = renderer;
    this.isMobile = isMobile;
    this.mergeMeshes = mergeMeshes;
    this.bakeShaders = bakeShaders;
    this.root = new THREE.Group();
    this.scene.add(this.root);

    this.sector = initialSector;
    this.worldOriginOffset = new THREE.Vector3();
    this.celestials = [];
    this.sites = [];
    this.beacons = [];
    this.primaryWorldPlanet = null;
    this.gates = [];
    this.derelicts = [];
    this.heroSetpieces = []; // Per-map curated colossal debris & asteroid landmarks (sharing persistent BVH geometry!)
    this.asteroidGroups = []; // 3 high-poly organic asteroid variants!
    this.debrisGroups = []; // 20 gothic-industrial human armada & station wreckage variants!
    this.debrisById = new Map();
    this.cloudSprites = [];
    this.baseAsteroidDensity = 1.0;
    this.baseDebrisDensity = 1.0;
    this.activeAsteroidDensity = 1.0;
    this.activeDebrisDensity = 1.0;
    this.activeCloudDensity = 1.0;
    this.celestialGroup = new THREE.Group();
    this.megaGroup = new THREE.Group();
    this.heroGroup = new THREE.Group();
    this.beaconGroup = new THREE.Group();
    (farScene || this.root).add(this.celestialGroup);
    this.root.add(this.megaGroup);
    this.root.add(this.heroGroup);
    this.root.add(this.beaconGroup);
    this._megaMats = null;

    this._worldSpheres = [];
    // 1 = local asteroid/debris/cloud/dust fields fully present, 0 = thinned out (high warp speed)
    this.fieldPresence = 1;
    this._camDir = new THREE.Vector3();
    this._sunDir = new THREE.Vector3(0, 0, -1);
    this._shipBroadCenter = new THREE.Vector3();
    this._planetRadial = new THREE.Vector3();

    this.cloudTex = createNebulaCloudTexture(303);
    this.dustTex = createGlowSpriteTexture(false);
    this.asteroidPBR = createAsteroidPBRTextures(505);
    this.debrisPBR = createHullPBRSet({
      baseColor: '#8d9ca4',
      accentColor: '#d48b3b',
      darkColor: '#3d4a52',
      stripeStyle: 'industrial',
      seed: 909,
      size: 512,
      normalStrength: 3.0
    });

    this._dummy = new THREE.Object3D();
    this._tmpVec = new THREE.Vector3();

    // Shared GPU uniforms for seamless spherical horizon dissolve (zero pop-in!)
    this.horizonUniforms = {
      uPlayerPos: { value: new THREE.Vector3() },
      uHazeColor: { value: new THREE.Color(initialSector.fogColor) }
    };

    // Raymarched cloud bank (only maps with a `volumetricCloud` block); drawn by VolumetricCloudPass
    this.nebula = renderer ? new VolumetricNebula(renderer, { isMobile }) : null;

    this._buildPersistentFields();
    this.applySector(initialSector);
  }

  _buildPersistentFields() {
    const rng = mulberry32(2026);

    // 1. Far-Horizon 3-Tier LOD Photorealistic Asteroid Field (420 rocks across ±1050 cube!)
    // Wrap boundary (1050) is strictly outside the spherical fadeEnd (960) on ALL 3 axes,
    // so asteroids coalesce silently out of the colored nebula mist with ZERO pop-in.
    this.asteroidSpan = 1050;
    this.asteroidFadeEnd = 960;

    this.asteroidMat = new THREE.MeshStandardMaterial({
      color: 0x7c8a8c,
      map: this.asteroidPBR.map,
      normalMap: this.asteroidPBR.normalMap,
      normalScale: new THREE.Vector2(1.85, 1.85),
      roughnessMap: this.asteroidPBR.roughnessMap,
      roughness: 0.94,
      metalness: 0.08
    });
    attachHorizonDissolve(this.asteroidMat, {
      fadeStart: 560,
      fadeEnd: this.asteroidFadeEnd,
      sharedUniforms: this.horizonUniforms
    });

    // Lightweight far-LOD material (skips per-pixel normal-map sampling beyond 440 units)
    this.asteroidFarMat = new THREE.MeshStandardMaterial({
      color: 0x7c8a8c,
      map: this.asteroidPBR.map,
      roughness: 0.94,
      metalness: 0.06
    });
    attachHorizonDissolve(this.asteroidFarMat, {
      fadeStart: 560,
      fadeEnd: this.asteroidFadeEnd,
      sharedUniforms: this.horizonUniforms
    });

    // Non-dissolving persistent materials for curated colossal hero setpieces (shared across sectors, re-tinted per map)
    this.heroAsteroidMat = new THREE.MeshStandardMaterial({
      color: 0x7c8a8c,
      map: this.asteroidPBR.map,
      normalMap: this.asteroidPBR.normalMap,
      normalScale: new THREE.Vector2(1.9, 1.9),
      roughnessMap: this.asteroidPBR.roughnessMap,
      roughness: 0.94,
      metalness: 0.08
    });

    this.heroDebrisMat = new THREE.MeshStandardMaterial({
      color: 0x7a909a,
      map: this.debrisPBR.map,
      normalMap: this.debrisPBR.normalMap,
      normalScale: new THREE.Vector2(1.5, 1.5),
      roughnessMap: this.debrisPBR.roughnessMap,
      metalnessMap: this.debrisPBR.metalnessMap,
      roughness: 0.72,
      metalness: 0.76,
      vertexColors: true,
      side: THREE.DoubleSide
    });

    const variantCounts = [140, 140, 140];
    variantCounts.forEach((count, vIdx) => {
      const { geometries, colliderData } = createAsteroidLODGeometries(19 + vIdx * 47);
      const [geo0, geo1, geo2] = geometries;

      const lod0Mesh = new THREE.InstancedMesh(geo0, this.asteroidMat, count);
      const lod1Mesh = new THREE.InstancedMesh(geo1, this.asteroidMat, count);
      const lod2Mesh = new THREE.InstancedMesh(geo2, this.asteroidFarMat, count);
      lod0Mesh.frustumCulled = false;
      lod1Mesh.frustumCulled = false;
      lod2Mesh.frustumCulled = false;
      this.root.add(lod0Mesh, lod1Mesh, lod2Mesh);

      const items = [];
      for (let i = 0; i < count; i++) {
        let x = (rng() - 0.5) * this.asteroidSpan * 2;
        let y = (rng() - 0.5) * this.asteroidSpan * 2;
        let z = (rng() - 0.5) * this.asteroidSpan * 2;

        // Keep launch & initial ring-gate corridor unobstructed
        if (Math.hypot(x, y) < 44 && z < 55 && z > -210) {
          x += (x >= 0 ? 1 : -1) * 68;
        }

        // Mix of intimate mid-sized rocks and colossal distant boulders for epic depth
        const radius = 3.2 + Math.pow(rng(), 2.1) * 28.0;
        const sx = radius * (0.82 + rng() * 0.36);
        const sy = radius * (0.76 + rng() * 0.34);
        const sz = radius * (0.82 + rng() * 0.36);
        const rot = new THREE.Euler(rng() * 6.28, rng() * 6.28, rng() * 6.28);

        items.push({
          pos: new THREE.Vector3(x, y, z),
          rot,
          quat: new THREE.Quaternion().setFromEuler(rot),
          rotSpeed: new THREE.Vector3((rng() - 0.5) * 0.22, (rng() - 0.5) * 0.22, (rng() - 0.5) * 0.18),
          scale: new THREE.Vector3(sx, sy, sz),
          broadphaseR: colliderData.maxRadius * Math.max(sx, sy, sz),
          lod: 2
        });
      }

      this.asteroidGroups.push({
        lodMeshes: [lod0Mesh, lod1Mesh, lod2Mesh],
        colliderData,
        items
      });
    });

    // 2. Gothic-Industrial Armada & Station Wreckage Field (20 distinct instanced models)
    this.debrisSpan = 680;
    this.debrisFadeEnd = 620;
    this.debrisMat = new THREE.MeshStandardMaterial({
      color: 0x7a909a,
      map: this.debrisPBR.map,
      normalMap: this.debrisPBR.normalMap,
      normalScale: new THREE.Vector2(1.45, 1.45),
      roughnessMap: this.debrisPBR.roughnessMap,
      metalnessMap: this.debrisPBR.metalnessMap,
      roughness: 0.72,
      metalness: 0.76,
      vertexColors: true,
      side: THREE.DoubleSide
    });
    attachHorizonDissolve(this.debrisMat, {
      fadeStart: 360,
      fadeEnd: this.debrisFadeEnd,
      sharedUniforms: this.horizonUniforms
    });

    const debrisSpecs = buildDebrisCatalog();

    for (const spec of debrisSpecs) {
      const mesh = new THREE.InstancedMesh(spec.geometry, this.debrisMat, spec.count);
      mesh.name = `debris_${spec.id}`;
      mesh.frustumCulled = false;
      const colliderData = buildMeshColliderData(spec.geometry);
      const [minS, maxS] = spec.scaleRange;
      const stretchVar = spec.stretchVariance ?? 0.14;
      const items = [];
      for (let i = 0; i < spec.count; i++) {
        let x = (rng() - 0.5) * this.debrisSpan * 2;
        let y = (rng() - 0.5) * this.debrisSpan * 2;
        let z = (rng() - 0.5) * this.debrisSpan * 2;
        if (Math.hypot(x, y) < 32 && Math.abs(z) < 110) {
          x += (x >= 0 ? 1 : -1) * 48;
        }
        const s = minS + Math.pow(rng(), 1.85) * (maxS - minS);
        const sx = s * (1 + (rng() - 0.5) * stretchVar * 0.7);
        const sy = s * (1 + (rng() - 0.5) * stretchVar * 1.4);
        const sz = s * (1 + (rng() - 0.5) * stretchVar * 0.7);
        const rot = new THREE.Euler(rng() * 6.28, rng() * 6.28, rng() * 6.28);
        // Subtle per-instance weathering & soot variation (warm rust/brass vs cold gunmetal)
        const lum = 0.80 + rng() * 0.30;
        const warmth = (rng() - 0.5) * 0.12;
        const tint = new THREE.Color(
          THREE.MathUtils.clamp(lum + warmth, 0.55, 1.15),
          THREE.MathUtils.clamp(lum + warmth * 0.35, 0.55, 1.15),
          THREE.MathUtils.clamp(lum - warmth * 0.65, 0.55, 1.15)
        );
        mesh.setColorAt(i, tint);

        // Larger capital-ship hulks tumble more slowly and ponderously than small shards
        const spinFactor = THREE.MathUtils.clamp(4.5 / Math.max(2.0, s), 0.28, 1.15);
        items.push({
          pos: new THREE.Vector3(x, y, z),
          rot,
          quat: new THREE.Quaternion().setFromEuler(rot),
          rotSpeed: new THREE.Vector3(
            (rng() - 0.5) * 0.24 * spinFactor,
            (rng() - 0.5) * 0.24 * spinFactor,
            (rng() - 0.5) * 0.24 * spinFactor
          ),
          scale: new THREE.Vector3(sx, sy, sz),
          tint,
          broadphaseR: colliderData.maxRadius * Math.max(sx, sy, sz)
        });
      }
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.root.add(mesh);
      const entry = {
        id: spec.id,
        name: spec.name,
        category: spec.category,
        scaleRange: spec.scaleRange,
        stretchVariance: spec.stretchVariance ?? 0.14,
        activeWeight: 1.0,
        geometry: spec.geometry,
        mesh,
        colliderData,
        items
      };
      this.debrisGroups.push(entry);
      this.debrisById.set(spec.id, entry);
    }

    // 3. Volumetric Layered Colored Space Clouds
    const cloudCount = 72;
    this.cloudSpan = 480;
    for (let i = 0; i < cloudCount; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.cloudTex,
        color: 0xffffff,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
        blending: THREE.NormalBlending,
        fog: true
      });
      const sprite = new THREE.Sprite(mat);
      const scale = 115 + rng() * 215;
      sprite.scale.set(scale * (1.1 + rng() * 0.5), scale * (0.85 + rng() * 0.35), 1);

      let x = (rng() - 0.5) * this.cloudSpan * 2;
      let y = (rng() - 0.5) * this.cloudSpan * 1.25;
      let z = (rng() - 0.5) * this.cloudSpan * 2;
      if (Math.hypot(x, y, z) < 95) z -= 145;

      sprite.position.set(x, y, z);
      this.root.add(sprite);
      this.cloudSprites.push({
        sprite,
        baseOpacity: 0.18 + rng() * 0.24,
        colorIndex: i,
        drift: new THREE.Vector3((rng() - 0.5) * 1.6, (rng() - 0.5) * 0.8, (rng() - 0.5) * 1.6)
      });
    }

    // 4. Velocity-Reactive 3D Space Dust Motes
    const dustCount = 650;
    this.dustSpan = 135;
    const dustPos = new Float32Array(dustCount * 3);
    for (let i = 0; i < dustCount; i++) {
      dustPos[i * 3 + 0] = (rng() - 0.5) * this.dustSpan * 2;
      dustPos[i * 3 + 1] = (rng() - 0.5) * this.dustSpan * 2;
      dustPos[i * 3 + 2] = (rng() - 0.5) * this.dustSpan * 2;
    }
    this.dustGeo = new THREE.BufferGeometry();
    this.dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    this.dustMat = new THREE.PointsMaterial({
      map: this.dustTex,
      color: 0xffe8b0,
      size: 1.45,
      transparent: true,
      opacity: DUST_OPACITY,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    this.dustPoints = new THREE.Points(this.dustGeo, this.dustMat);
    this.dustPoints.frustumCulled = false;
    this.root.add(this.dustPoints);
  }

  _disposeMegaPBR() {
    if (!this._megaPBR) return;
    for (const tex of Object.values(this._megaPBR)) {
      tex?.dispose?.();
    }
    this._megaPBR = null;
  }

  _createBeaconMesh(spec, idx) {
    const group = new THREE.Group();
    const isWarp = spec.kind === 'warp';
    group.name = `${isWarp ? 'warp_beacon' : 'beacon'}_${spec.id || idx}`;
    const accentHex = spec.color || (isWarp ? '#6ce4ff' : '#f6c15c');
    const accent = new THREE.Color(accentHex);

    // Armored inner core (tall navigation spire for warp buoys; octahedron transponder for story beacons)
    const coreGeo = new THREE.OctahedronGeometry(isWarp ? 2.4 : 2.6, 0);
    const coreMat = new THREE.MeshStandardMaterial({
      color: isWarp ? 0x1c313f : 0x26343d,
      emissive: accent,
      emissiveIntensity: isWarp ? 1.75 : 1.4,
      roughness: 0.3,
      metalness: 0.88
    });
    const core = new THREE.Mesh(coreGeo, coreMat);
    if (isWarp) core.scale.set(0.85, 2.3, 0.85);
    group.add(core);

    if (isWarp) {
      // Engineered upper & lower stabilization pylons so warp buoys read distinctly from story beacons
      const pylonGeo = new THREE.CylinderGeometry(0.18, 0.55, 4.6, 6);
      const pylonMat = new THREE.MeshStandardMaterial({
        color: 0x6c8594,
        emissive: accent,
        emissiveIntensity: 0.45,
        roughness: 0.35,
        metalness: 0.92
      });
      const topPylon = new THREE.Mesh(pylonGeo, pylonMat);
      topPylon.position.y = 7.4;
      group.add(topPylon);
      const botPylon = new THREE.Mesh(pylonGeo, pylonMat);
      botPylon.position.y = -7.4;
      botPylon.rotation.x = Math.PI;
      group.add(botPylon);
    }

    // Outer gimbal frame ring
    const ringGeo = new THREE.TorusGeometry(isWarp ? 5.8 : 5.2, isWarp ? 0.26 : 0.28, 8, 32);
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0x768894,
      emissive: accent,
      emissiveIntensity: isWarp ? 0.85 : 0.65,
      roughness: 0.4,
      metalness: 0.9
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = Math.PI * 0.35;
    group.add(ring);

    // Second counter-tilted thin halo ring
    const haloGeo = new THREE.TorusGeometry(isWarp ? 9.4 : 7.8, 0.16, 6, 36);
    const haloMat = new THREE.MeshBasicMaterial({
      color: accent,
      transparent: true,
      opacity: isWarp ? 0.68 : 0.55,
      depthWrite: false
    });
    const halo = new THREE.Mesh(haloGeo, haloMat);
    halo.rotation.y = Math.PI * 0.25;
    group.add(halo);

    // Additive beacon pulse sprite (visible from several km away)
    const spriteMat = new THREE.SpriteMaterial({
      map: this.dustTex,
      color: accent,
      transparent: true,
      opacity: isWarp ? 0.92 : 0.85,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.scale.set(isWarp ? 28 : 22, isWarp ? 28 : 22, 1);
    group.add(sprite);

    return { group, core, ring, halo, sprite, pulsePhase: idx * 1.7, isWarp };
  }

  applySector(sector) {
    this.sector = sector;
    this.worldOriginOffset.set(0, 0, 0);
    const layout = sector.layout || {};

    for (const c of this.celestials) {
      c.obj?.dispose?.();
    }
    this._clearGroup(this.celestialGroup);
    this._disposeMegaPBR();
    this.celestials.length = 0;
    this.primaryWorldPlanet = null;

    const sunDir = new THREE.Vector3(...sector.sky.sunDir).normalize();

    // Build all celestial bodies defined for this map (colossal world-space planets + distant moons)
    const celestialSpecs = Array.isArray(sector.celestials) && sector.celestials.length > 0
      ? sector.celestials
      : [
          ...(sector.heroPlanet ? [{ ...sector.heroPlanet, parallax: 0.93, rotationSpeed: 0.008 }] : []),
          ...(sector.secondMoon ? [{ ...sector.secondMoon, parallax: 0.91, rotationSpeed: -0.014 }] : [])
        ];

    this._sunDir.copy(sunDir);
    const spawnPos = new THREE.Vector3(...(sector.spawn?.position || [0, 0, 0]));
    for (const spec of celestialSpecs) {
      // Real-scale bodies are authored as direction + distance from the map origin
      const anchor = spec.direction
        ? new THREE.Vector3(...spec.direction).normalize().multiplyScalar(spec.distance)
        : new THREE.Vector3(...(spec.position || [0, 0, 0]));
      // Bake cubemaps small for bodies that start as specks; they upgrade once they loom large
      const spawnPx = projectedRadiusPx(
        spec.radius,
        anchor.distanceTo(spawnPos),
        NOMINAL_FOV_DEG,
        NOMINAL_VIEW_HEIGHT_PX
      );
      const built = createCelestialBody({ ...spec, position: anchor.toArray() }, sunDir, {
        renderer: this.renderer,
        isMobile: this.isMobile,
        bake: this.bakeShaders,
        textureDetail: spawnPx > TEXTURE_UPGRADE_PX ? TEXTURE_DETAIL.HIGH : TEXTURE_DETAIL.LOW
      });
      built.group.position.copy(anchor);
      this.celestialGroup.add(built.group);

      const impostor = createImpostorPoint(spec);
      impostor.position.copy(anchor);
      this.celestialGroup.add(impostor);

      const floorScale = spec.atmosphereFloorScale ?? 1.028;
      let ringNormal = null;
      if (built.ringInfo) {
        built.group.updateMatrixWorld(true);
        built.ringInfo.mesh.getWorldQuaternion(_tmpRingQuat);
        ringNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(_tmpRingQuat).normalize();
      }
      const entry = {
        spec,
        anchor,
        radius: spec.radius,
        collidable: spec.collidable ?? true,
        floorRadius: spec.radius * floorScale,
        exclusionRadius: spec.radius * (floorScale + 0.045),
        group: built.group,
        obj: built,
        ringInfo: built.ringInfo || null,
        ringNormal,
        impostor,
        impostorColor: impostor.material.color.clone(),
        lodTier: PLANET_LOD.FULL,
        pixelRadius: spawnPx
      };
      this.celestials.push(entry);

      if (entry.collidable && !this.primaryWorldPlanet) {
        this.primaryWorldPlanet = entry;
      }
    }

    // Per-map base field densities
    this.baseAsteroidDensity = THREE.MathUtils.clamp(layout.asteroidDensity ?? 1.0, 0, 1);
    this.baseDebrisDensity = THREE.MathUtils.clamp(layout.debrisDensity ?? 1.0, 0, 1);
    this.activeAsteroidDensity = this.baseAsteroidDensity;
    this.activeDebrisDensity = this.baseDebrisDensity;
    this.activeCloudDensity = THREE.MathUtils.clamp(sector.clouds?.density ?? 1.0, 0, 1);

    // Full 4-channel PBR + tiny kilometer-scale glowing window-grid emissive maps for megastructures!
    const megaPBR = createHullPBRSet({
      baseColor: '#' + sector.megaHullColor.toString(16).padStart(6, '0'),
      accentColor: '#' + sector.megaAccent.toString(16).padStart(6, '0'),
      darkColor: '#1a2830',
      stripeStyle: 'industrial',
      seed: sector.id.length * 41,
      size: 1024,
      includeWindowLights: true,
      windowColor: '#ffd478',
      normalStrength: 3.2
    });
    megaPBR.map.repeat.set(3, 3);
    megaPBR.normalMap.repeat.set(3, 3);
    megaPBR.roughnessMap.repeat.set(3, 3);
    megaPBR.metalnessMap.repeat.set(3, 3);
    if (megaPBR.emissiveMap) megaPBR.emissiveMap.repeat.set(3, 3);
    this._megaPBR = megaPBR;

    // Harmonize rock, wreckage, dust, horizon mist & cloud palettes to active map
    this.asteroidMat.color.setHex(sector.asteroidColor).offsetHSL(0, 0, 0.14);
    this.asteroidFarMat.color.copy(this.asteroidMat.color);
    this.heroAsteroidMat.color.copy(this.asteroidMat.color);
    this.debrisMat.color.setHex(sector.megaHullColor).offsetHSL(0, 0, 0.22);
    this.heroDebrisMat.color.copy(this.debrisMat.color);
    this.dustMat.color.setHex(sector.dustColor);
    this.horizonUniforms.uHazeColor.value.setHex(sector.fogColor);

    // Build all sites (gates, derelicts, hero debris/asteroids, beacons, volumetric clouds)
    this.rebuildSiteGeometry(sector);

    // Deterministically reseed dynamic asteroid, debris & cloud layouts per map so no two sectors share positions!
    this._layoutDynamicFieldsForSector(sector);
  }

  /**
   * Rebuilds all site-level props (gates, derelicts, hero debris, hero asteroids, beacons,
   * volumetric clouds) cleanly in-place without regenerating planet cubemaps. Used both on
   * map load and for instant live updates from the 2D Level Editor.
   */
  rebuildSiteGeometry(sector = this.sector, { rebuildNebula = true } = {}) {
    this.sector = sector;

    // Dispose megaGroup geometries & materials, keeping cached _megaPBR textures alive
    const sharedTex = this._megaPBR ? new Set(Object.values(this._megaPBR).filter(Boolean)) : new Set();
    const disposeMegaChild = (group) => {
      const geos = new Set();
      const mats = new Set();
      group.traverse((obj) => {
        if (obj.geometry) geos.add(obj.geometry);
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => mats.add(m));
          else mats.add(obj.material);
        }
      });
      for (const g of geos) g.dispose();
      for (const m of mats) {
        for (const v of Object.values(m)) {
          if (v?.isTexture && !sharedTex.has(v)) v.dispose?.();
        }
        m.dispose?.();
      }
      group.clear();
    };
    disposeMegaChild(this.megaGroup);
    // heroGroup shares persistent geometries & materials owned by debrisGroups / asteroidGroups — NEVER dispose them!
    this.heroGroup.clear();
    // beaconGroup shares this.dustTex; dispose its small geometries & materials only
    const beaconShared = new Set([this.dustTex]);
    {
      const geos = new Set();
      const mats = new Set();
      this.beaconGroup.traverse((obj) => {
        if (obj.geometry) geos.add(obj.geometry);
        if (obj.material) mats.add(obj.material);
      });
      for (const g of geos) g.dispose();
      for (const m of mats) {
        if (m.map && !beaconShared.has(m.map)) m.map.dispose?.();
        m.dispose?.();
      }
      this.beaconGroup.clear();
    }

    this.gates.length = 0;
    this.derelicts.length = 0;
    this.heroSetpieces.length = 0;
    this.beacons.length = 0;
    this.sites.length = 0;

    const megaPBR = this._megaPBR;
    const megaHullMat = new THREE.MeshStandardMaterial({
      map: megaPBR?.map || null,
      normalMap: megaPBR?.normalMap || null,
      normalScale: new THREE.Vector2(1.45, 1.45),
      roughnessMap: megaPBR?.roughnessMap || null,
      metalnessMap: megaPBR?.metalnessMap || null,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: megaPBR?.emissiveMap || null,
      emissiveIntensity: 1.15,
      roughness: 0.85,
      metalness: 0.72
    });
    const megaDarkMat = new THREE.MeshStandardMaterial({
      color: 0x24333b,
      normalMap: megaPBR?.normalMap || null,
      normalScale: new THREE.Vector2(1.1, 1.1),
      roughness: 0.52,
      metalness: 0.78
    });
    const megaGunmetalMat = new THREE.MeshStandardMaterial({
      color: 0x455863,
      normalMap: megaPBR?.normalMap || null,
      normalScale: new THREE.Vector2(0.9, 0.9),
      roughness: 0.42,
      metalness: 0.86
    });

    const resolved = resolveMapAnchors(sector);
    const shift = this.worldOriginOffset;

    const allGates = [];
    const allDerelicts = [];
    const allHeroDebris = [];
    const allHeroAsteroids = [];
    const allBeacons = [];
    const allVolumetricClouds = [];

    for (const entry of resolved.sites) {
      const { site, pos: anchorArr } = entry;
      const anchorScene = new THREE.Vector3(
        anchorArr[0] + shift.x,
        anchorArr[1] + shift.y,
        anchorArr[2] + shift.z
      );
      this.sites.push({
        id: site.id,
        spec: site,
        worldAnchor: new THREE.Vector3(...anchorArr),
        position: anchorScene,
        radius: site.radius ?? 1000,
        ambient: site.ambient || null
      });

      const offsetPos = (localPos) => [
        localPos[0] + anchorScene.x,
        localPos[1] + anchorScene.y,
        localPos[2] + anchorScene.z
      ];

      if (Array.isArray(site.gates)) {
        for (const g of site.gates) {
          allGates.push({ ...g, pos: offsetPos(g.pos), siteId: site.id });
        }
      }
      if (Array.isArray(site.derelicts)) {
        for (const d of site.derelicts) {
          allDerelicts.push({ ...d, pos: offsetPos(d.pos), siteId: site.id });
        }
      }
      if (Array.isArray(site.heroDebris)) {
        for (const h of site.heroDebris) {
          allHeroDebris.push({ ...h, pos: offsetPos(h.pos), siteId: site.id });
        }
      }
      if (Array.isArray(site.heroAsteroids)) {
        for (const a of site.heroAsteroids) {
          allHeroAsteroids.push({ ...a, pos: offsetPos(a.pos), siteId: site.id });
        }
      }
      if (Array.isArray(site.beacons)) {
        for (const b of site.beacons) {
          allBeacons.push({ ...b, pos: offsetPos(b.pos), siteId: site.id });
        }
      }
      if (Array.isArray(site.volumetricClouds)) {
        for (const v of site.volumetricClouds) {
          allVolumetricClouds.push({
            ...v,
            center: offsetPos(v.center || [0, 0, 0])
          });
        }
      }
    }

    // Build the gates from all resolved site anchors.
    allGates.forEach((spec, idx) => {
      const built = createHyperRingGate(
        megaHullMat,
        megaDarkMat,
        megaGunmetalMat,
        spec.r ?? 46,
        idx + 7 + sector.id.length * 3,
        { mergeMeshes: this.mergeMeshes }
      );
      built.group.position.set(...spec.pos);
      built.group.rotation.set(...(spec.rot || [0, 0, 0]));
      built.id = idx;
      built.name = spec.name || null;
      built.subtitle = spec.subtitle || null;
      built.siteId = spec.siteId || null;
      built.tumbleAxis = new THREE.Vector3(Math.sin(idx * 2.1), Math.cos(idx * 1.3), Math.sin(idx * 0.7 + 1)).normalize();
      built.tumbleRate = spec.static ? 0 : GATE_TUMBLE_RATE * (idx % 2 === 0 ? 1 : -0.7);
      built.driftVel = spec.static
        ? new THREE.Vector3(0, 0, 0)
        : new THREE.Vector3(Math.cos(idx * 1.7), Math.sin(idx * 0.9) * 0.4, Math.sin(idx * 1.7)).multiplyScalar(GATE_DRIFT_SPEED);
      this.megaGroup.add(built.group);
      this.gates.push(built);
    });

    // Colossal 24-ribbed Derelict Spinal Vessels
    let derelictProto = null;
    for (let i = 0; i < allDerelicts.length; i++) {
      const w = allDerelicts[i];
      let wreck;
      if (i === 0) {
        derelictProto = createHyperDerelictStation(
          megaHullMat,
          megaDarkMat,
          megaGunmetalMat,
          sector.megaAccent,
          { mergeMeshes: this.mergeMeshes }
        );
        wreck = derelictProto;
      } else {
        wreck = derelictProto.clone(true);
        wreck.userData.collider = derelictProto.userData.collider;
      }
      wreck.userData.isDerelictStation = true;
      wreck.userData.displayName = w.name || null;
      wreck.userData.subtitle = w.subtitle || null;
      wreck.userData.siteId = w.siteId || null;
      wreck.position.set(...w.pos);
      wreck.rotation.set(...(w.rot || [0, 0, 0]));
      wreck.scale.setScalar(w.scale ?? 1.1);
      this.megaGroup.add(wreck);
      this.derelicts.push(wreck);
    }

    // Curated colossal hero debris landmarks
    for (const spec of allHeroDebris) {
      const src = this.debrisById.get(spec.id);
      if (!src) continue;
      const mesh = new THREE.Mesh(src.geometry, this.heroDebrisMat);
      mesh.name = `heroDebris_${spec.id}`;
      mesh.position.set(...spec.pos);
      if (spec.rot) mesh.rotation.set(...spec.rot);
      if (Array.isArray(spec.scale)) {
        mesh.scale.set(...spec.scale);
      } else {
        mesh.scale.setScalar(spec.scale ?? 18);
      }
      this.heroGroup.add(mesh);
      const maxS = Math.max(mesh.scale.x, mesh.scale.y, mesh.scale.z);
      this.heroSetpieces.push({
        kind: 'debris',
        siteId: spec.siteId || null,
        mesh,
        colliderData: src.colliderData,
        broadphaseR: src.colliderData.maxRadius * maxS,
        spin: spec.spin ? new THREE.Vector3(...spec.spin) : null
      });
    }

    // Curated colossal asteroid monoliths
    for (const spec of allHeroAsteroids) {
      const grp = this.asteroidGroups[(spec.variant ?? 0) % this.asteroidGroups.length];
      if (!grp) continue;
      const geo = grp.lodMeshes[0].geometry;
      const mesh = new THREE.Mesh(geo, this.heroAsteroidMat);
      mesh.name = `heroAsteroid_${spec.variant ?? 0}`;
      mesh.position.set(...spec.pos);
      if (spec.rot) mesh.rotation.set(...spec.rot);
      if (Array.isArray(spec.scale)) {
        mesh.scale.set(...spec.scale);
      } else {
        mesh.scale.setScalar(spec.scale ?? 42);
      }
      this.heroGroup.add(mesh);
      const maxS = Math.max(mesh.scale.x, mesh.scale.y, mesh.scale.z);
      this.heroSetpieces.push({
        kind: 'asteroid',
        siteId: spec.siteId || null,
        mesh,
        colliderData: grp.colliderData,
        broadphaseR: grp.colliderData.maxRadius * maxS,
        spin: spec.spin ? new THREE.Vector3(...spec.spin) : null
      });
    }

    // 3D Diegetic Objective / Story & Warp Navigation Beacons
    allBeacons.forEach((spec, idx) => {
      const built = this._createBeaconMesh(spec, idx);
      const enabled = spec.enabled !== false;
      built.group.position.set(...spec.pos);
      built.group.visible = enabled;
      this.beaconGroup.add(built.group);
      this.beacons.push({
        id: spec.id || `beacon-${idx}`,
        siteId: spec.siteId || null,
        kind: spec.kind || 'objective',
        enabled,
        spec,
        ...built
      });
    });

    if (rebuildNebula) {
      this.nebula?.setVolumes(allVolumetricClouds, sector.sky?.sunDir ?? [0, 0, -1]);
    }
  }

  /**
   * Fast live sync for the 2D Level Editor: moves planets/moons and updates sun lighting
   * uniforms without rebaking procedural cubemaps, then refreshes site anchors.
   */
  syncCelestialPositions(sector = this.sector) {
    this.sector = sector;
    const sunDir = new THREE.Vector3(...sector.sky.sunDir).normalize();
    this._sunDir.copy(sunDir);
    const shift = this.worldOriginOffset;

    for (const c of this.celestials) {
      const spec = sector.celestials?.find((s) => s.id === c.spec.id) || c.spec;
      c.spec = spec;
      if (spec.direction && Number.isFinite(spec.distance)) {
        c.anchor.set(...spec.direction).normalize().multiplyScalar(spec.distance).add(shift);
      } else if (Array.isArray(spec.position)) {
        c.anchor.set(...spec.position).add(shift);
      }
      c.group.position.copy(c.anchor);
      c.impostor.position.copy(c.anchor);
      c.group.traverse((obj) => {
        const u = obj.material?.uniforms;
        if (u?.uSunDir?.value?.copy) {
          u.uSunDir.value.copy(sunDir);
        }
      });
    }

    this.rebuildSiteGeometry(sector);
  }

  _layoutDynamicFieldsForSector(sector) {
    const layout = sector.layout || {};
    const seed = layout.fieldSeed ?? (sector.id.length * 997 + 2026);
    const rng = mulberry32(seed);

    const spawnPos = sector.spawn?.position || [0, 2, 24];
    const clearR = layout.spawnClearRadius ?? 48;
    const astScaleMult = layout.asteroidScaleMult ?? 1.0;
    const debScaleMult = layout.debrisScaleMult ?? 1.0;
    const catWeights = layout.debrisCategoryWeights || null;

    // 1. Reseed asteroids with per-map scale multiplier and unique spatial distribution
    for (const grp of this.asteroidGroups) {
      for (const a of grp.items) {
        let x = (rng() - 0.5) * this.asteroidSpan * 2;
        let y = (rng() - 0.5) * this.asteroidSpan * 2;
        let z = (rng() - 0.5) * this.asteroidSpan * 2;

        const dx = x - spawnPos[0];
        const dy = y - spawnPos[1];
        const dz = z - spawnPos[2];
        // Keep a generous long runway ahead of spawn so players can cruise cleanly before weaving around obstacles
        if (Math.hypot(dx, dy) < clearR && dz < 80 && dz > -480) {
          x += (dx >= 0 ? 1 : -1) * (clearR + 58);
        }

        const radius = (3.2 + Math.pow(rng(), 2.1) * 28.0) * astScaleMult;
        const sx = radius * (0.82 + rng() * 0.36);
        const sy = radius * (0.76 + rng() * 0.34);
        const sz = radius * (0.82 + rng() * 0.36);
        a.pos.set(x, y, z);
        a.rot.set(rng() * 6.28, rng() * 6.28, rng() * 6.28);
        a.quat.setFromEuler(a.rot);
        a.scale.set(sx, sy, sz);
        a.broadphaseR = grp.colliderData.maxRadius * Math.max(sx, sy, sz);
        a.lod = 2;
      }
    }

    // 2. Reseed all 20 gothic debris variants with per-map category weighting & scale
    for (const grp of this.debrisGroups) {
      grp.activeWeight = catWeights ? THREE.MathUtils.clamp(catWeights[grp.category] ?? 0.6, 0, 1) : 1.0;
      const [minS, maxS] = grp.scaleRange;
      const stretchVar = grp.stretchVariance ?? 0.14;
      for (const d of grp.items) {
        let x = (rng() - 0.5) * this.debrisSpan * 2;
        let y = (rng() - 0.5) * this.debrisSpan * 2;
        let z = (rng() - 0.5) * this.debrisSpan * 2;

        const dx = x - spawnPos[0];
        const dy = y - spawnPos[1];
        const dz = z - spawnPos[2];
        if (Math.hypot(dx, dy) < clearR * 0.85 && dz < 60 && dz > -420) {
          x += (dx >= 0 ? 1 : -1) * (clearR + 42);
        }

        const s = (minS + Math.pow(rng(), 1.85) * (maxS - minS)) * debScaleMult;
        const sx = s * (1 + (rng() - 0.5) * stretchVar * 0.7);
        const sy = s * (1 + (rng() - 0.5) * stretchVar * 1.4);
        const sz = s * (1 + (rng() - 0.5) * stretchVar * 0.7);
        d.pos.set(x, y, z);
        d.rot.set(rng() * 6.28, rng() * 6.28, rng() * 6.28);
        d.quat.setFromEuler(d.rot);
        d.scale.set(sx, sy, sz);
        d.broadphaseR = grp.colliderData.maxRadius * Math.max(sx, sy, sz);
      }
    }

    // 3. Harmonize & reseed volumetric nebula clouds per map
    const cloudPalette = sector.clouds.colors;
    const activeClouds = Math.round(this.cloudSprites.length * this.activeCloudDensity);
    this.cloudSprites.forEach((c, idx) => {
      const visible = idx < activeClouds && sector.clouds.opacity > 0.005;
      c.sprite.visible = visible;
      if (visible) {
        let x = (rng() - 0.5) * this.cloudSpan * 2;
        let y = (rng() - 0.5) * this.cloudSpan * 1.25;
        let z = (rng() - 0.5) * this.cloudSpan * 2;
        if (Math.hypot(x, y, z) < 95) z -= 145;
        c.sprite.position.set(x, y, z);

        const hex = cloudPalette[c.colorIndex % cloudPalette.length];
        c.sprite.material.color.set(hex);
        c.sprite.material.opacity = c.baseOpacity * (sector.clouds.opacity / 0.34);
      }
    });
  }

  applyMap(map) {
    this.applySector(map);
  }

  /** Enables or disables a beacon by id (for story progression / testing). */
  setBeaconEnabled(beaconId, enabled) {
    const next = Boolean(enabled);
    for (const b of this.beacons) {
      if (b.id === beaconId) {
        b.enabled = next;
        b.spec.enabled = next;
        b.group.visible = next;
        return true;
      }
    }
    return false;
  }

  /** Returns all currently enabled warp navigation beacons in this sector. */
  getWarpBeacons() {
    return this.beacons.filter((b) => b.enabled && (b.kind === 'warp' || b.spec?.kind === 'warp'));
  }

  rebake() {
    for (const c of this.celestials) {
      c.obj?.rebake?.();
    }
  }

  /**
   * Floating origin: main.js re-centres the world on the ship whenever it strays far from the
   * origin, so float32 GPU maths never sees huge coordinates (the moon is ~2e7 u away).
   * Everything that stores an absolute position moves by `shift`; wrap-around fields move too
   * so their layout around the ship is unchanged (no visible pop).
   */
  rebase(shift) {
    this.worldOriginOffset.add(shift);
    for (const c of this.celestials) c.anchor.add(shift);
    for (const s of this.sites) s.position.add(shift);
    for (const child of this.megaGroup.children) child.position.add(shift);
    for (const child of this.heroGroup.children) child.position.add(shift);
    for (const child of this.beaconGroup.children) child.position.add(shift);
    for (const grp of this.asteroidGroups) for (const a of grp.items) a.pos.add(shift);
    for (const grp of this.debrisGroups) for (const d of grp.items) d.pos.add(shift);
    for (const c of this.cloudSprites) c.sprite.position.add(shift);
    this.nebula?.rebase(shift);
    const arr = this.dustGeo.attributes.position.array;
    for (let i = 0; i < arr.length; i += 3) {
      arr[i] += shift.x;
      arr[i + 1] += shift.y;
      arr[i + 2] += shift.z;
    }
    this.dustGeo.attributes.position.needsUpdate = true;
  }

  /**
   * Thins the local fields out at extreme warp speeds: at hundreds of km/s the ship crosses the
   * whole wrap cube every frame, so rocks would just flicker randomly. 0..1, 1 = fully present.
   */
  setFieldPresence(presence) {
    this.fieldPresence = THREE.MathUtils.clamp(presence, 0, 1);
  }

  _asteroidLimit(items) {
    return Math.floor(items.length * this.activeAsteroidDensity * this.fieldPresence);
  }

  _debrisLimit(grp) {
    return Math.floor(grp.items.length * this.activeDebrisDensity * (grp.activeWeight ?? 1.0) * this.fieldPresence);
  }

  /**
   * Per-frame celestial view update, called right before rendering:
   *  - picks each body's LOD tier & texture detail from its on-screen radius
   *  - tints impostor dots by phase (a backlit crescent planet reads dimmer)
   *  - fits farCamera's near/far tightly around the visible bodies for depth precision
   */
  syncFarCamera(farCamera, viewHeightPx) {
    this.celestialGroup.visible = this.root.visible;
    if (!this.root.visible || this.celestials.length === 0) {
      setClip(farCamera, DEFAULT_FAR_NEAR, DEFAULT_FAR_FAR);
      return;
    }

    const camPos = farCamera.position;
    let nearest = Infinity;
    let farthest = 0;
    for (const c of this.celestials) {
      const dist = camPos.distanceTo(c.group.position);
      const px = projectedRadiusPx(c.radius, dist, farCamera.fov, viewHeightPx);
      c.pixelRadius = px;

      // Tier selection with hysteresis
      const tier = c.lodTier;
      const pointMax = LOD_POINT_MAX_PX * (tier === PLANET_LOD.POINT ? LOD_HYSTERESIS : 1);
      const lowMax = LOD_LOW_MAX_PX * (tier === PLANET_LOD.FULL ? 1 : LOD_HYSTERESIS);
      const nextTier = px < pointMax ? PLANET_LOD.POINT : px < lowMax ? PLANET_LOD.LOW : PLANET_LOD.FULL;
      if (nextTier !== tier) {
        c.lodTier = nextTier;
        c.obj.setLod?.(nextTier);
      }
      if (px > TEXTURE_UPGRADE_PX && c.obj.textureDetail === TEXTURE_DETAIL.LOW) {
        c.obj.setTextureDetail(TEXTURE_DETAIL.HIGH);
      }

      c.impostor.visible = nextTier === PLANET_LOD.POINT;
      if (c.impostor.visible) {
        // Phase: 1 when we see the fully lit face, 0 when looking at the night side
        this._camDir.subVectors(camPos, c.group.position).normalize();
        const phase = 0.5 + 0.5 * this._camDir.dot(this._sunDir);
        c.impostor.material.color.copy(c.impostorColor).multiplyScalar(0.25 + 0.75 * phase);
        c.impostor.position.copy(c.group.position);
      } else {
        let bodyNearest = dist - c.radius * CLOUD_ENVELOPE;
        if (c.ringInfo) {
          bodyNearest = Math.min(
            bodyNearest,
            distanceToRingAnnulus(
              camPos,
              c.group.position,
              c.ringNormal,
              c.ringInfo.innerRadius,
              c.ringInfo.outerRadius,
              this._camDir
            )
          );
        }
        nearest = Math.min(nearest, bodyNearest);
      }
      farthest = Math.max(farthest, dist + c.radius * FAR_BODY_EXTENT);
    }

    // The near plane is flat, so a point at distance d seen in a screen corner only has view
    // depth d·cos(cornerAngle). Scale by that worst case or wide warp FOVs (≈95°, corner ≈ 64°)
    // slice the near side of a planet off along a diagonal in the corners.
    const halfFovTan = Math.tan(THREE.MathUtils.degToRad(farCamera.fov) * 0.5);
    const cornerCos = Math.cos(Math.atan(halfFovTan * Math.hypot(1, farCamera.aspect)));
    const near = Number.isFinite(nearest)
      ? Math.max(FAR_NEAR_MIN, nearest * cornerCos * FAR_NEAR_FRACTION)
      : DEFAULT_FAR_NEAR;
    setClip(farCamera, near, Math.max(farthest, near * 10));
  }

  _isInsidePlanetExclusion(pos, extraPad = 0) {
    for (let i = 0; i < this.celestials.length; i++) {
      const c = this.celestials[i];
      if (!c.collidable) continue;
      const excl = c.exclusionRadius + extraPad;
      if (pos.distanceToSquared(c.group.position) < excl * excl) {
        return true;
      }
    }
    return false;
  }

  _clearGroup(group) {
    disposeGroupResources(group);
    group.clear();
  }

  update(dt, playerPos) {
    // 1. Update all celestial bodies (real-scale world-space planets & moons)
    for (let i = 0; i < this.celestials.length; i++) {
      const c = this.celestials[i];
      c.group.position.copy(c.anchor);
      c.obj.update(dt, c.group.position);
    }

    // 2. Dead ring gates, curated hero setpieces & diegetic story beacons.
    for (const gate of this.gates) {
      if (gate.tumbleRate) gate.group.rotateOnWorldAxis(gate.tumbleAxis, gate.tumbleRate * dt);
      if (gate.driftVel.lengthSq() > 0) gate.group.position.addScaledVector(gate.driftVel, dt);
    }
    for (let i = 0; i < this.heroSetpieces.length; i++) {
      const h = this.heroSetpieces[i];
      if (h.spin) {
        h.mesh.rotation.x += h.spin.x * dt;
        h.mesh.rotation.y += h.spin.y * dt;
        h.mesh.rotation.z += h.spin.z * dt;
      }
    }
    for (let i = 0; i < this.beacons.length; i++) {
      const b = this.beacons[i];
      if (!b.enabled) continue;
      b.pulsePhase += dt * 2.4;
      b.core.rotation.y += dt * (b.isWarp ? 0.9 : 0.7);
      if (!b.isWarp) b.core.rotation.x += dt * 0.35;
      b.ring.rotation.z -= dt * 0.55;
      b.halo.rotation.x += dt * 0.4;
      const pulse = 0.72 + 0.28 * Math.sin(b.pulsePhase);
      const baseScale = b.isWarp ? 24 : 18;
      const scale = baseScale + 9 * Math.pow(0.5 + 0.5 * Math.sin(b.pulsePhase * 1.15), 2);
      b.sprite.scale.set(scale, scale, 1);
      b.sprite.material.opacity = 0.55 + 0.35 * pulse;
      b.core.material.emissiveIntensity = (b.isWarp ? 1.35 : 1.0) + 0.85 * pulse;
    }

    // Smoothly blend ambient asteroid/debris densities toward the nearest Site's overrides
    let targetAst = this.baseAsteroidDensity;
    let targetDeb = this.baseDebrisDensity;
    if (this.sites.length > 0) {
      let bestBlend = 0;
      for (const s of this.sites) {
        if (!s.ambient) continue;
        const d = playerPos.distanceTo(s.position);
        const outer = Math.max(1200, (s.radius || 1000) * 2.2);
        if (d < outer) {
          const blend = 1 - THREE.MathUtils.smoothstep(d, (s.radius || 1000) * 0.85, outer);
          if (blend > bestBlend) {
            bestBlend = blend;
            if (s.ambient.asteroidDensity != null) {
              targetAst = THREE.MathUtils.lerp(this.baseAsteroidDensity, s.ambient.asteroidDensity, blend);
            }
            if (s.ambient.debrisDensity != null) {
              targetDeb = THREE.MathUtils.lerp(this.baseDebrisDensity, s.ambient.debrisDensity, blend);
            }
          }
        }
      }
    }
    const densityLerp = Math.min(1, dt * 2.5);
    this.activeAsteroidDensity = THREE.MathUtils.lerp(this.activeAsteroidDensity, targetAst, densityLerp);
    this.activeDebrisDensity = THREE.MathUtils.lerp(this.activeDebrisDensity, targetDeb, densityLerp);

    // Keep horizon dissolve centered spherically on the player's ship
    this.horizonUniforms.uPlayerPos.value.copy(playerPos);

    // 3. Wrap, rotate & dynamically bucket active asteroids into 3 smooth LOD tiers!
    const astSpan = this.asteroidSpan;
    const astCullDistSq = (this.asteroidFadeEnd + 30) * (this.asteroidFadeEnd + 30);

    for (const grp of this.asteroidGroups) {
      const { lodMeshes, items } = grp;
      const activeLimit = this._asteroidLimit(items);
      let c0 = 0;
      let c1 = 0;
      let c2 = 0;

      for (let i = 0; i < activeLimit; i++) {
        const a = items[i];
        // Uniform ±1050 wrap cube guarantees every wrap happens strictly OUTSIDE the 960 visibility sphere!
        a.pos.x = wrapCoord(a.pos.x, playerPos.x, astSpan);
        a.pos.y = wrapCoord(a.pos.y, playerPos.y, astSpan);
        a.pos.z = wrapCoord(a.pos.z, playerPos.z, astSpan);

        a.rot.x += a.rotSpeed.x * dt;
        a.rot.y += a.rotSpeed.y * dt;
        a.rot.z += a.rotSpeed.z * dt;

        // Keep asteroids cleanly outside world-space planets & their dense upper atmospheres
        if (this._isInsidePlanetExclusion(a.pos, a.broadphaseR)) {
          a.active = false;
          continue;
        }
        a.active = true;

        const distSq = a.pos.distanceToSquared(playerPos);
        // Skip rocks in the invisible far corners of the wrap cube (zero GPU cost!)
        if (distSq > astCullDistSq) {
          a.lod = 2;
          continue;
        }

        const dist = Math.sqrt(distSq);

        // Smooth LOD selection with ±20-unit hysteresis band so boundaries never flicker
        if (a.lod === 0) {
          if (dist > 205) a.lod = dist > 480 ? 2 : 1;
        } else if (a.lod === 1) {
          if (dist < 165) a.lod = 0;
          else if (dist > 480) a.lod = 2;
        } else {
          if (dist < 165) a.lod = 0;
          else if (dist < 425) a.lod = 1;
        }

        this._dummy.position.copy(a.pos);
        this._dummy.rotation.copy(a.rot);
        this._dummy.scale.copy(a.scale);
        this._dummy.updateMatrix();

        if (a.lod === 0) {
          lodMeshes[0].setMatrixAt(c0++, this._dummy.matrix);
        } else if (a.lod === 1) {
          lodMeshes[1].setMatrixAt(c1++, this._dummy.matrix);
        } else {
          lodMeshes[2].setMatrixAt(c2++, this._dummy.matrix);
        }
      }

      lodMeshes[0].count = c0;
      lodMeshes[1].count = c1;
      lodMeshes[2].count = c2;
      lodMeshes[0].instanceMatrix.needsUpdate = true;
      lodMeshes[1].instanceMatrix.needsUpdate = true;
      lodMeshes[2].instanceMatrix.needsUpdate = true;
    }

    // 4. Wrap & tumble detailed hull wreckage & girders (uniform spherical fade-in!)
    const debSpan = this.debrisSpan;
    const debCullDistSq = (this.debrisFadeEnd + 25) * (this.debrisFadeEnd + 25);
    for (const grp of this.debrisGroups) {
      const { mesh, items } = grp;
      const activeLimit = this._debrisLimit(grp);
      let count = 0;
      for (let i = 0; i < activeLimit; i++) {
        const d = items[i];
        d.pos.x = wrapCoord(d.pos.x, playerPos.x, debSpan);
        d.pos.y = wrapCoord(d.pos.y, playerPos.y, debSpan);
        d.pos.z = wrapCoord(d.pos.z, playerPos.z, debSpan);

        d.rot.x += d.rotSpeed.x * dt;
        d.rot.y += d.rotSpeed.y * dt;
        d.rot.z += d.rotSpeed.z * dt;

        if (this._isInsidePlanetExclusion(d.pos, d.broadphaseR)) {
          d.active = false;
          continue;
        }
        d.active = true;

        if (d.pos.distanceToSquared(playerPos) > debCullDistSq) continue;

        this._dummy.position.copy(d.pos);
        this._dummy.rotation.copy(d.rot);
        this._dummy.scale.copy(d.scale);
        this._dummy.updateMatrix();
        mesh.setMatrixAt(count, this._dummy.matrix);
        mesh.setColorAt(count, d.tint);
        count++;
      }
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }

    // 5. Volumetric space clouds
    const cSpan = this.cloudSpan;
    for (const c of this.cloudSprites) {
      if (!c.sprite.visible) continue;
      const p = c.sprite.position;
      p.addScaledVector(c.drift, dt);
      p.x = wrapCoord(p.x, playerPos.x, cSpan);
      p.y = wrapCoord(p.y, playerPos.y, cSpan * 0.65);
      p.z = wrapCoord(p.z, playerPos.z, cSpan);

      const d = p.distanceTo(playerPos);
      const nearFade = THREE.MathUtils.smoothstep(d, 28, 95);
      const farFade = 1.0 - THREE.MathUtils.smoothstep(d, cSpan * 0.72, cSpan * 0.98);
      c.sprite.material.opacity =
        c.baseOpacity * nearFade * farFade * (this.sector.clouds.opacity / 0.34) * this.fieldPresence;
    }

    // 6. 3D space dust motes
    const dustAttr = this.dustGeo.attributes.position;
    const arr = dustAttr.array;
    const dSpan = this.dustSpan;
    for (let i = 0; i < arr.length; i += 3) {
      arr[i + 0] = wrapCoord(arr[i + 0], playerPos.x, dSpan);
      arr[i + 1] = wrapCoord(arr[i + 1], playerPos.y, dSpan);
      arr[i + 2] = wrapCoord(arr[i + 2], playerPos.z, dSpan);
    }
    dustAttr.needsUpdate = true;
    this.dustMat.opacity = DUST_OPACITY * this.fieldPresence;
  }

  /**
   * Resolves the deepest collision between the active ship collider (shield sphere or hull spheres)
   * and all solid world obstacles: BVH LOD1 asteroid meshes, hull wreckage, dead ring gates,
   * derelict spinal stations, and colossal world-space planet atmospheric floors.
   */
  resolveShipCollision(shipCollider, shipPos, shipQuat, outContact) {
    outContact.hit = false;
    outContact.penetration = 0;
    outContact.kind = null;

    if (!shipCollider || !shipCollider.spheres || shipCollider.spheres.length === 0) {
      return outContact;
    }

    // Transform active ship collider spheres into world space (reusing scratch array)
    const srcSpheres = shipCollider.spheres;
    while (this._worldSpheres.length < srcSpheres.length) {
      this._worldSpheres.push({ center: new THREE.Vector3(), r: 0 });
    }
    this._worldSpheres.length = srcSpheres.length;

    for (let i = 0; i < srcSpheres.length; i++) {
      const src = srcSpheres[i];
      const dst = this._worldSpheres[i];
      dst.center.copy(src.offset).applyQuaternion(shipQuat).add(shipPos);
      dst.r = src.r;
    }

    const shipBroadCenter = this._shipBroadCenter
      .copy(shipCollider.broadphaseOffset)
      .applyQuaternion(shipQuat)
      .add(shipPos);
    const shipBroadR = shipCollider.broadphaseRadius;

    // 1. Asteroids (exact LOD1 triangle-mesh BVH + star-shaped inside test)
    for (let g = 0; g < this.asteroidGroups.length; g++) {
      const { colliderData, items } = this.asteroidGroups[g];
      const activeLimit = this._asteroidLimit(items);
      for (let i = 0; i < activeLimit; i++) {
        const a = items[i];
        if (a.active === false) continue;
        const maxD = shipBroadR + a.broadphaseR;
        if (shipBroadCenter.distanceToSquared(a.pos) > maxD * maxD) continue;

        a.quat.setFromEuler(a.rot);
        const prevPen = outContact.penetration;
        collideSpheresWithMeshInstance(this._worldSpheres, a.pos, a.quat, a.scale, colliderData, outContact);
        if (outContact.penetration > prevPen) {
          outContact.kind = 'asteroid';
        }
      }
    }

    // 2. Torn hull wreckage & structural girders (exact triangle-mesh BVH)
    for (let g = 0; g < this.debrisGroups.length; g++) {
      const grp = this.debrisGroups[g];
      const { colliderData, items } = grp;
      const activeLimit = this._debrisLimit(grp);
      for (let i = 0; i < activeLimit; i++) {
        const d = items[i];
        if (d.active === false) continue;
        const maxD = shipBroadR + d.broadphaseR;
        if (shipBroadCenter.distanceToSquared(d.pos) > maxD * maxD) continue;

        d.quat.setFromEuler(d.rot);
        const prevPen = outContact.penetration;
        collideSpheresWithMeshInstance(this._worldSpheres, d.pos, d.quat, d.scale, colliderData, outContact);
        if (outContact.penetration > prevPen) {
          outContact.kind = 'debris';
        }
      }
    }

    // 2b. Per-map curated colossal hero debris & monolith asteroids (exact triangle-mesh BVH!)
    for (let i = 0; i < this.heroSetpieces.length; i++) {
      const h = this.heroSetpieces[i];
      const maxD = shipBroadR + h.broadphaseR;
      if (shipBroadCenter.distanceToSquared(h.mesh.position) > maxD * maxD) continue;

      h.mesh.quaternion.setFromEuler(h.mesh.rotation);
      const prevPen = outContact.penetration;
      collideSpheresWithMeshInstance(
        this._worldSpheres,
        h.mesh.position,
        h.mesh.quaternion,
        h.mesh.scale,
        h.colliderData,
        outContact
      );
      if (outContact.penetration > prevPen) {
        outContact.kind = h.kind;
      }
    }

    // 3. Dead Ring Gates (partial torus arc + clamps + spires; central aperture stays flyable!)
    for (let i = 0; i < this.gates.length; i++) {
      const gate = this.gates[i];
      if (!gate.collider) continue;
      const maxD = shipBroadR + gate.collider.broadphaseR;
      if (shipBroadCenter.distanceToSquared(gate.group.position) > maxD * maxD) continue;

      const prevPen = outContact.penetration;
      collideSpheresWithRingGate(this._worldSpheres, gate, outContact);
      if (outContact.penetration > prevPen) {
        outContact.kind = 'gate';
      }
    }

    // 4. Colossal Derelict Spinal Vessels (lathe hull + nozzle bell + docking collars + dish)
    for (let i = 0; i < this.derelicts.length; i++) {
      const station = this.derelicts[i];
      const col = station.userData.collider;
      if (!col) continue;
      const maxD = shipBroadR + col.broadphaseR * station.scale.x;
      if (shipBroadCenter.distanceToSquared(station.position) > maxD * maxD) continue;

      const prevPen = outContact.penetration;
      collideSpheresWithDerelictStation(this._worldSpheres, station, outContact);
      if (outContact.penetration > prevPen) {
        outContact.kind = 'derelict';
      }
    }

    // 5. Colossal World-Space Planet Atmospheric Floor (prevents clipping into the planet)
    for (let i = 0; i < this.celestials.length; i++) {
      const c = this.celestials[i];
      if (!c.collidable) continue;
      const pCenter = c.group.position;
      const broadLim = c.floorRadius + shipBroadR;
      if (shipBroadCenter.distanceToSquared(pCenter) > broadLim * broadLim) continue;

      for (let s = 0; s < this._worldSpheres.length; s++) {
        const sp = this._worldSpheres[s];
        this._planetRadial.subVectors(sp.center, pCenter);
        const dist = this._planetRadial.length();
        const minDist = c.floorRadius + sp.r;
        if (dist < minDist) {
          const pen = minDist - dist;
          if (pen > outContact.penetration) {
            if (dist > 1e-4) this._planetRadial.multiplyScalar(1 / dist);
            else this._planetRadial.set(0, 1, 0);
            outContact.hit = true;
            outContact.penetration = pen;
            outContact.kind = 'planet';
            outContact.normal.copy(this._planetRadial);
            outContact.point.copy(pCenter).addScaledVector(this._planetRadial, c.floorRadius);
            outContact.objectCenter.copy(pCenter);
          }
        }
      }
    }

    return outContact;
  }
}
