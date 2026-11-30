import * as THREE from 'three';
import { disposeGroupResources } from '../rendering/disposeGroupResources.js';
import {
  createPlanetTexture,
  createNebulaCloudTexture,
  createHullPBRSet,
  createAsteroidPBRTextures,
  createGlowSpriteTexture
} from '../textures/proceduralTextures.js';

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
 * Custom planet + Fresnel atmospheric halo shader mesh.
 */
function createPlanetMesh(cfg, sunDirVec) {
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

  return { group, planet };
}

/**
 * Generates a matched 3-tier Level-of-Detail (LOD0 / LOD1 / LOD2) set of organic
 * cratered asteroid geometries from a single deterministic shape recipe so LOD switches
 * preserve the exact silhouette and crater placement with zero visual snapping!
 */
function createAsteroidLODGeometries(seed = 11) {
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

  const buildAtDetail = (detail) => {
    const geo = new THREE.IcosahedronGeometry(1.0, detail);
    const pos = geo.attributes.position;
    const v = new THREE.Vector3();
    const dir = new THREE.Vector3();

    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      dir.copy(v).normalize();

      const n1 = Math.sin(dir.x * 2.6 + p1) * Math.cos(dir.y * 2.4 - p2) * Math.sin(dir.z * 2.8 + p3);
      const n2 = 1.0 - Math.abs(Math.sin(dir.x * 5.2 - dir.z * 4.7 + p2) * Math.cos(dir.y * 5.5 + p1));
      const n3 = Math.sin(dir.x * 11.3 + dir.y * 9.7) * Math.cos(dir.z * 10.4 - p3);

      let radius = 1.0 + n1 * 0.22 + (n2 - 0.5) * 0.14 + n3 * 0.035;

      for (const cr of craters) {
        const dist = dir.distanceTo(cr.center);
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

      v.set(dir.x * radius * axX, dir.y * radius * axY, dir.z * radius * axZ);
      pos.setXYZ(i, v.x, v.y, v.z);
    }

    geo.computeVertexNormals();
    return geo;
  };

  return [
    buildAtDetail(4), // LOD0: Hero close-up (2,562 verts)
    buildAtDetail(3), // LOD1: Mid-range (642 verts)
    buildAtDetail(2) // LOD2: Far horizon silhouette (162 verts)
  ];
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

/**
 * Creates a curved torn ribbed spacecraft hull plate geometry for realistic wreckage fields
 * (directly inspired by the drifting curved hull arcs in HX_NTQsXYAE-aiO & HX_MzeiWMAAiOPS).
 */
function createCurvedHullDebrisGeometry() {
  const geo = new THREE.CylinderGeometry(1.4, 1.4, 1.8, 12, 2, true, 0, Math.PI * 0.55);
  // Give the curved plate slight jagged warpage
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const rib = Math.abs(y) < 0.15 ? 1.06 : 1.0;
    pos.setXYZ(i, x * rib, y + Math.sin(x * 3.1) * 0.18, z * rib);
  }
  geo.computeVertexNormals();
  return geo;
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
function createHyperRingGate(hullMat, darkMat, gunmetalMat, radius = 44, seed = 1) {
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
      const spire = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.72, spireLen, 8),
        sp === 0 ? darkMat : hullMat
      );
      spire.rotation.z = -Math.PI / 2;
      spire.position.set(4.5 + spireLen * 0.48, (sp - 0.35) * 2.4, (sp - 0.5) * 4.2);
      mod.add(spire);

      // Crossbar mast & aviation beacon tip
      const cross = new THREE.Mesh(new THREE.BoxGeometry(0.45, 3.6, 0.45), gunmetalMat);
      cross.position.set(4.5 + spireLen * 0.78, (sp - 0.35) * 2.4, (sp - 0.5) * 4.2);
      mod.add(cross);

      if (sp === 0) {
        // Burnt-out aviation beacon housing
        const tipBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.65, 8, 8), darkMat);
        tipBeacon.position.set(4.5 + spireLen * 0.96, (sp - 0.35) * 2.4, (sp - 0.5) * 4.2);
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

  return { group: gate, radius };
}

/**
 * Builds a HYPERREALISTIC Colossal Derelict Spinal Vessel / Orbital Engine Tower
 * directly inspired by HX_MzdjWIAAZl2i.jpg, HX_MzdTWYAI3T59.jpg & HX_MzeCW8AAgpeC.jpg!
 */
function createHyperDerelictStation(hullMat, darkMat, gunmetalMat, accentHex) {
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

  return wreck;
}

export class SpaceEnvironment {
  constructor(scene, initialSector) {
    this.scene = scene;
    this.root = new THREE.Group();
    this.scene.add(this.root);

    this.sector = initialSector;
    this.gates = [];
    this.asteroidGroups = []; // 3 high-poly organic asteroid variants!
    this.debrisGroups = []; // 2 detailed wreckage variants!
    this.cloudSprites = [];
    this.celestialGroup = new THREE.Group();
    this.megaGroup = new THREE.Group();
    this.root.add(this.celestialGroup);
    this.root.add(this.megaGroup);

    this.cloudTex = createNebulaCloudTexture(303);
    this.dustTex = createGlowSpriteTexture(false);
    this.asteroidPBR = createAsteroidPBRTextures(505);
    this.debrisPBR = createHullPBRSet({
      baseColor: '#4c5c64',
      accentColor: '#c97b2c',
      darkColor: '#1d262c',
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

    const variantCounts = [140, 140, 140];
    variantCounts.forEach((count, vIdx) => {
      const [geo0, geo1, geo2] = createAsteroidLODGeometries(19 + vIdx * 47);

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

        items.push({
          pos: new THREE.Vector3(x, y, z),
          rot: new THREE.Euler(rng() * 6.28, rng() * 6.28, rng() * 6.28),
          rotSpeed: new THREE.Vector3((rng() - 0.5) * 0.22, (rng() - 0.5) * 0.22, (rng() - 0.5) * 0.18),
          scale: new THREE.Vector3(sx, sy, sz),
          radius: Math.max(sx, sy, sz) * 0.84,
          lod: 2
        });
      }

      this.asteroidGroups.push({
        lodMeshes: [lod0Mesh, lod1Mesh, lod2Mesh],
        items
      });
    });

    // 2. Realistic Torn Industrial Hull Wreckage & Structural Girders with Horizon Dissolve
    this.debrisSpan = 680;
    this.debrisFadeEnd = 620;
    this.debrisMat = new THREE.MeshStandardMaterial({
      color: 0x5c727a,
      map: this.debrisPBR.map,
      normalMap: this.debrisPBR.normalMap,
      normalScale: new THREE.Vector2(1.4, 1.4),
      roughnessMap: this.debrisPBR.roughnessMap,
      metalnessMap: this.debrisPBR.metalnessMap,
      roughness: 0.78,
      metalness: 0.72,
      side: THREE.DoubleSide
    });
    attachHorizonDissolve(this.debrisMat, {
      fadeStart: 360,
      fadeEnd: this.debrisFadeEnd,
      sharedUniforms: this.horizonUniforms
    });

    const curvedPlateGeo = createCurvedHullDebrisGeometry();
    const girderGeo = new THREE.CylinderGeometry(0.18, 0.24, 3.2, 6);
    const debrisSpecs = [
      { geo: curvedPlateGeo, count: 110 },
      { geo: girderGeo, count: 100 }
    ];

    for (const spec of debrisSpecs) {
      const mesh = new THREE.InstancedMesh(spec.geo, this.debrisMat, spec.count);
      mesh.frustumCulled = false;
      const items = [];
      for (let i = 0; i < spec.count; i++) {
        let x = (rng() - 0.5) * this.debrisSpan * 2;
        let y = (rng() - 0.5) * this.debrisSpan * 2;
        let z = (rng() - 0.5) * this.debrisSpan * 2;
        if (Math.hypot(x, y) < 32 && Math.abs(z) < 110) {
          x += 48;
        }
        const s = 1.8 + Math.pow(rng(), 1.8) * 9.5;
        items.push({
          pos: new THREE.Vector3(x, y, z),
          rot: new THREE.Euler(rng() * 6.28, rng() * 6.28, rng() * 6.28),
          rotSpeed: new THREE.Vector3((rng() - 0.5) * 0.28, (rng() - 0.5) * 0.28, (rng() - 0.5) * 0.28),
          scale: new THREE.Vector3(s, s * (0.7 + rng() * 0.7), s)
        });
      }
      this.root.add(mesh);
      this.debrisGroups.push({ mesh, items });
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
      opacity: 0.72,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    this.dustPoints = new THREE.Points(this.dustGeo, this.dustMat);
    this.dustPoints.frustumCulled = false;
    this.root.add(this.dustPoints);
  }

  applySector(sector) {
    this.sector = sector;

    this._clearGroup(this.celestialGroup);
    this._clearGroup(this.megaGroup);
    this.gates.length = 0;

    const sunDir = new THREE.Vector3(...sector.sky.sunDir).normalize();

    this.heroPlanetAnchor = new THREE.Vector3(...sector.heroPlanet.position);
    this.heroPlanetObj = createPlanetMesh(sector.heroPlanet, sunDir);
    this.heroPlanetObj.group.position.copy(this.heroPlanetAnchor);
    this.celestialGroup.add(this.heroPlanetObj.group);

    this.secondMoonAnchor = new THREE.Vector3(...sector.secondMoon.position);
    this.secondMoonObj = createPlanetMesh(sector.secondMoon, sunDir);
    this.secondMoonObj.group.position.copy(this.secondMoonAnchor);
    this.celestialGroup.add(this.secondMoonObj.group);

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

    const megaHullMat = new THREE.MeshStandardMaterial({
      map: megaPBR.map,
      normalMap: megaPBR.normalMap,
      normalScale: new THREE.Vector2(1.45, 1.45),
      roughnessMap: megaPBR.roughnessMap,
      metalnessMap: megaPBR.metalnessMap,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: megaPBR.emissiveMap,
      emissiveIntensity: 1.15,
      roughness: 0.85,
      metalness: 0.72
    });

    const megaDarkMat = new THREE.MeshStandardMaterial({
      color: 0x24333b,
      normalMap: megaPBR.normalMap,
      normalScale: new THREE.Vector2(1.1, 1.1),
      roughness: 0.52,
      metalness: 0.78
    });

    const megaGunmetalMat = new THREE.MeshStandardMaterial({
      color: 0x455863,
      normalMap: megaPBR.normalMap,
      normalScale: new THREE.Vector2(0.9, 0.9),
      roughness: 0.42,
      metalness: 0.86
    });

    // Dead ring-gate wrecks scattered ahead of the launch heading (-Z), tilted at odd angles
    const gateSpecs = [
      { pos: [0, 4, -148], rot: [0.22, 0.12, 0.4], r: 42 },
      { pos: [-78, 28, -325], rot: [-0.38, 0.46, 1.9], r: 44 },
      { pos: [65, -12, -495], rot: [0.5, -0.38, -0.9], r: 46 },
      { pos: [175, 42, -265], rot: [0.14, -1.12, 2.6], r: 42 },
      { pos: [-160, -26, -115], rot: [-0.45, 1.05, -2.2], r: 44 }
    ];

    gateSpecs.forEach((spec, idx) => {
      const built = createHyperRingGate(megaHullMat, megaDarkMat, megaGunmetalMat, spec.r, idx + 7);
      built.group.position.set(...spec.pos);
      built.group.rotation.set(...spec.rot);
      built.id = idx;
      // Slow inert tumble about an arbitrary axis + a barely perceptible drift, like debris
      built.tumbleAxis = new THREE.Vector3(Math.sin(idx * 2.1), Math.cos(idx * 1.3), Math.sin(idx * 0.7 + 1)).normalize();
      built.tumbleRate = GATE_TUMBLE_RATE * (idx % 2 === 0 ? 1 : -0.7);
      built.driftVel = new THREE.Vector3(Math.cos(idx * 1.7), Math.sin(idx * 0.9) * 0.4, Math.sin(idx * 1.7)).multiplyScalar(GATE_DRIFT_SPEED);
      this.megaGroup.add(built.group);
      this.gates.push(built);
    });

    // Colossal 24-ribbed Derelict Spinal Vessels framing the skyline
    const wreckSpecs = [
      { pos: [148, 72, -300], rot: [0.42, 0.25, -0.68], scale: 1.15 },
      { pos: [-188, -35, -365], rot: [-0.35, 0.5, 0.85], scale: 1.05 },
      { pos: [35, 145, -545], rot: [0.78, -0.3, 0.52], scale: 1.35 }
    ];
    for (const w of wreckSpecs) {
      const wreck = createHyperDerelictStation(megaHullMat, megaDarkMat, megaGunmetalMat, sector.megaAccent);
      wreck.userData.isDerelictStation = true;
      wreck.position.set(...w.pos);
      wreck.rotation.set(...w.rot);
      wreck.scale.setScalar(w.scale);
      this.megaGroup.add(wreck);
    }

    // Harmonize rock, wreckage, dust, horizon mist & cloud palettes to active sector
    this.asteroidMat.color.setHex(sector.asteroidColor).offsetHSL(0, 0, 0.14);
    this.asteroidFarMat.color.copy(this.asteroidMat.color);
    this.debrisMat.color.setHex(sector.megaHullColor).offsetHSL(0, 0, 0.16);
    this.dustMat.color.setHex(sector.dustColor);
    this.horizonUniforms.uHazeColor.value.setHex(sector.fogColor);

    const cloudPalette = sector.clouds.colors;
    for (const c of this.cloudSprites) {
      const hex = cloudPalette[c.colorIndex % cloudPalette.length];
      c.sprite.material.color.set(hex);
      c.sprite.material.opacity = c.baseOpacity * (sector.clouds.opacity / 0.34);
    }
  }

  _clearGroup(group) {
    disposeGroupResources(group);
    group.clear();
  }

  update(dt, playerPos) {
    // 1. Planetary parallax
    if (this.heroPlanetObj) {
      this.heroPlanetObj.group.position.set(
        this.heroPlanetAnchor.x + playerPos.x * 0.93,
        this.heroPlanetAnchor.y + playerPos.y * 0.93,
        this.heroPlanetAnchor.z + playerPos.z * 0.93
      );
      this.heroPlanetObj.planet.rotation.y += dt * 0.008;
    }
    if (this.secondMoonObj) {
      this.secondMoonObj.group.position.set(
        this.secondMoonAnchor.x + playerPos.x * 0.91,
        this.secondMoonAnchor.y + playerPos.y * 0.91,
        this.secondMoonAnchor.z + playerPos.z * 0.91
      );
      this.secondMoonObj.planet.rotation.y -= dt * 0.014;
    }

    // 2. Dead ring gates: inert debris tumbling and drifting. Not checkpoints — flying
    // through one deliberately triggers nothing.
    for (const gate of this.gates) {
      gate.group.rotateOnWorldAxis(gate.tumbleAxis, gate.tumbleRate * dt);
      gate.group.position.addScaledVector(gate.driftVel, dt);
    }

    // Keep horizon dissolve centered spherically on the player's ship
    this.horizonUniforms.uPlayerPos.value.copy(playerPos);

    // 3. Wrap, rotate & dynamically bucket all 420 asteroids into 3 smooth LOD tiers!
    const pushVec = new THREE.Vector3();
    const astSpan = this.asteroidSpan;
    const astCullDistSq = (this.asteroidFadeEnd + 30) * (this.asteroidFadeEnd + 30);

    for (const grp of this.asteroidGroups) {
      const { lodMeshes, items } = grp;
      let c0 = 0;
      let c1 = 0;
      let c2 = 0;

      for (let i = 0; i < items.length; i++) {
        const a = items[i];
        // Uniform ±1050 wrap cube guarantees every wrap happens strictly OUTSIDE the 960 visibility sphere!
        a.pos.x = wrapCoord(a.pos.x, playerPos.x, astSpan);
        a.pos.y = wrapCoord(a.pos.y, playerPos.y, astSpan);
        a.pos.z = wrapCoord(a.pos.z, playerPos.z, astSpan);

        a.rot.x += a.rotSpeed.x * dt;
        a.rot.y += a.rotSpeed.y * dt;
        a.rot.z += a.rotSpeed.z * dt;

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

        // Gentle bumper deflection only needed for nearby rocks
        const minClear = a.radius + 5.8;
        if (dist < minClear && dist > 0.001) {
          this._tmpVec.subVectors(playerPos, a.pos).divideScalar(dist);
          pushVec.addScaledVector(this._tmpVec, (minClear - dist) * 1.8);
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
      let count = 0;
      for (let i = 0; i < items.length; i++) {
        const d = items[i];
        d.pos.x = wrapCoord(d.pos.x, playerPos.x, debSpan);
        d.pos.y = wrapCoord(d.pos.y, playerPos.y, debSpan);
        d.pos.z = wrapCoord(d.pos.z, playerPos.z, debSpan);

        d.rot.x += d.rotSpeed.x * dt;
        d.rot.y += d.rotSpeed.y * dt;
        d.rot.z += d.rotSpeed.z * dt;

        if (d.pos.distanceToSquared(playerPos) > debCullDistSq) continue;

        this._dummy.position.copy(d.pos);
        this._dummy.rotation.copy(d.rot);
        this._dummy.scale.copy(d.scale);
        this._dummy.updateMatrix();
        mesh.setMatrixAt(count++, this._dummy.matrix);
      }
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
    }

    // 5. Volumetric space clouds
    const cSpan = this.cloudSpan;
    for (const c of this.cloudSprites) {
      const p = c.sprite.position;
      p.addScaledVector(c.drift, dt);
      p.x = wrapCoord(p.x, playerPos.x, cSpan);
      p.y = wrapCoord(p.y, playerPos.y, cSpan * 0.65);
      p.z = wrapCoord(p.z, playerPos.z, cSpan);

      const d = p.distanceTo(playerPos);
      const nearFade = THREE.MathUtils.smoothstep(d, 28, 95);
      const farFade = 1.0 - THREE.MathUtils.smoothstep(d, cSpan * 0.72, cSpan * 0.98);
      c.sprite.material.opacity = c.baseOpacity * nearFade * farFade * (this.sector.clouds.opacity / 0.34);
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

    return pushVec;
  }
}
