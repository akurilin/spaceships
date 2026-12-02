import * as THREE from 'three';
import { MAPS } from '../config/maps.js';
import { buildDebrisCatalog } from './debrisCatalog.js';
import {
  createAsteroidLODGeometries,
  createHyperRingGate,
  createHyperDerelictStation
} from './environment.js';
import { createCelestialBody } from './planetBuilder.js';
import {
  createHullPBRSet,
  createAsteroidPBRTextures,
  createGlowSpriteTexture
} from '../textures/proceduralTextures.js';
import {
  createUnrealGridTextures,
  createLabelPadTexture,
  buildStudioEnvironmentMap,
  createStudioSkyDome
} from './shipShowcase.js';

/**
 * Registry of all developer object visualizers exposed in the Developer Sub-Menu.
 */
export const DEV_VISUALIZERS = [
  {
    id: 'ships',
    badge: 'SHIP VIEW',
    name: 'Ship View',
    tag: '3 CRAFT',
    description: 'Inspect all player spacecraft on rotating turntables with engine plumes & Unreal grid.'
  },
  {
    id: 'objects',
    badge: 'OBJECTS & DEBRIS',
    name: 'In-Game Objects',
    tag: '22 ASSETS',
    description: 'All 20 gothic-industrial debris models plus the Dead Ring Gate and Derelict Spinal Vessel.'
  },
  {
    id: 'planets',
    badge: 'PLANETS & MOONS',
    name: 'Planets & Moons',
    tag: '11 BODIES',
    description: 'Colossal atmospheric super-world, ringed planets, moons, black hole & shader-lab test worlds.'
  },
  {
    id: 'asteroids',
    badge: 'ASTEROIDS & LOD',
    name: 'Asteroids & LODs',
    tag: '13 SAMPLES',
    description: 'All 3 procedural cratered variants across LOD0–LOD2 plus all 4 sector mineral palettes.'
  },
  {
    id: 'nebulae',
    badge: 'VOLUMETRIC CLOUDS',
    name: 'Volumetric Clouds',
    tag: '2 TECHNIQUES',
    description: 'Ship-free ghost-spectator arena for the raymarched cloud techniques: Cloudflight & Emissive.'
  }
];

/**
 * Shared dark deep-space starfield dome so planetary atmospheres, auroras, halos,
 * and rings read with crisp contrast in the Planets & Moons visualizer.
 */
function createCosmicBackdropDome() {
  const group = new THREE.Group();
  const geo = new THREE.SphereGeometry(1400, 32, 20);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision mediump float;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 deep = vec3(0.012, 0.018, 0.030);
        vec3 band = vec3(0.035, 0.055, 0.085);
        float horizon = exp(-abs(d.y) * 3.8);
        vec3 col = mix(deep, band, horizon * 0.65);
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  const dome = new THREE.Mesh(geo, mat);
  dome.frustumCulled = false;
  group.add(dome);

  // Subtle distant pinpoint stars
  const starCount = 1200;
  const positions = new Float32Array(starCount * 3);
  let seed = 4242;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < starCount; i++) {
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(2 * rand() - 1);
    const r = 980 + rand() * 240;
    positions[i * 3 + 0] = r * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = r * Math.cos(phi);
    positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const starMat = new THREE.PointsMaterial({
    map: createGlowSpriteTexture(false),
    color: 0xe8eff8,
    size: 4.5,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false
  });
  const stars = new THREE.Points(starGeo, starMat);
  stars.frustumCulled = false;
  group.add(stars);

  return group;
}

/**
 * Helper: builds standard Unreal prototyping floor + 3-point studio lighting + PMREM map.
 */
function buildStudioArenaShell(root, renderer, isMobile, { floorSize = 440, shadowExtent = 75, darkFloor = false } = {}) {
  const maxAniso = Math.min(renderer.capabilities.getMaxAnisotropy?.() || 8, 16);
  const gridTex = createUnrealGridTextures(maxAniso);

  const skyDome = createStudioSkyDome();
  root.add(skyDome);

  gridTex.map.repeat.set(floorSize / 10, floorSize / 10);
  gridTex.roughnessMap.repeat.set(floorSize / 10, floorSize / 10);

  const floorGeo = new THREE.PlaneGeometry(floorSize, floorSize);
  floorGeo.rotateX(-Math.PI / 2);
  const floorMat = new THREE.MeshStandardMaterial({
    color: darkFloor ? 0x2a313a : 0xffffff,
    map: gridTex.map,
    roughnessMap: gridTex.roughnessMap,
    roughness: 0.9,
    metalness: 0.06
  });
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.receiveShadow = true;
  root.add(floorMesh);

  const lightsGroup = new THREE.Group();
  root.add(lightsGroup);

  const keyLight = new THREE.DirectionalLight(0xfffaf0, 2.9);
  keyLight.position.set(38, 56, 44);
  keyLight.castShadow = true;
  const shadowRes = isMobile ? 1024 : 2048;
  keyLight.shadow.mapSize.set(shadowRes, shadowRes);
  keyLight.shadow.camera.near = 4;
  keyLight.shadow.camera.far = 220;
  keyLight.shadow.camera.left = -shadowExtent;
  keyLight.shadow.camera.right = shadowExtent;
  keyLight.shadow.camera.top = shadowExtent;
  keyLight.shadow.camera.bottom = -shadowExtent;
  keyLight.shadow.bias = -0.0004;
  keyLight.shadow.normalBias = 0.025;
  lightsGroup.add(keyLight);
  lightsGroup.add(keyLight.target);

  const fillLight = new THREE.DirectionalLight(0xcfe4ff, 1.35);
  fillLight.position.set(-44, 28, -32);
  lightsGroup.add(fillLight);

  const rimLight = new THREE.DirectionalLight(0xffe6cc, 0.95);
  rimLight.position.set(0, 24, -56);
  lightsGroup.add(rimLight);

  const hemiLight = new THREE.HemisphereLight(0xdce6f5, 0x5c626b, 1.0);
  lightsGroup.add(hemiLight);

  const studioEnvRT = buildStudioEnvironmentMap(renderer);
  return { maxAniso, skyDome, floorMesh, lightsGroup, keyLight, studioEnvRT };
}

function addFloorPad(root, x, z, size, topLabel, bottomLabel, maxAniso, accentColor = '#f0a243') {
  const padTex = createLabelPadTexture(topLabel, bottomLabel, maxAniso, accentColor);
  const padGeo = new THREE.PlaneGeometry(size, size);
  padGeo.rotateX(-Math.PI / 2);
  const padMat = new THREE.MeshBasicMaterial({
    map: padTex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1
  });
  const padMesh = new THREE.Mesh(padGeo, padMat);
  padMesh.position.set(x, 0.03, z);
  root.add(padMesh);
  return padMesh;
}

// ============================================================================
// 1. IN-GAME OBJECTS & DEBRIS VISUALIZER (20 Debris + 2 Megastructures)
// ============================================================================
export class ObjectsShowcaseEnvironment {
  constructor(scene, renderer, isMobile = false, { mergeMeshes = true } = {}) {
    this.viewId = 'objects';
    this.badge = 'OBJECTS & DEBRIS';
    this.supportsEngines = false;
    this.supportsWireframe = true;
    this.defaultLighting = 'studio';

    this.scene = scene;
    this.renderer = renderer;
    this.isMobile = isMobile;
    this.mergeMeshes = mergeMeshes;
    this.root = new THREE.Group();
    this.root.name = 'ObjectsShowcaseRoot';
    this.root.visible = false;
    this.scene.add(this.root);

    this.built = false;
    this.bays = [];
    this.focusPresets = [];
    this.wireframeMaterials = [];
    this.wireframe = false;
    this.studioEnvRT = null;
    this.skyDome = null;
    this.lightsGroup = null;
    this.keyLight = null;
    this.fogColor = new THREE.Color(0x8e98a6);
    this.fogDensity = 0.0014;
  }

  ensureBuilt() {
    if (this.built) return;
    this._buildAllSync();
  }

  _buildArenaAndMaterials() {
    const shell = buildStudioArenaShell(this.root, this.renderer, this.isMobile, {
      floorSize: 520,
      shadowExtent: 92
    });
    this._maxAniso = shell.maxAniso;
    this.skyDome = shell.skyDome;
    this.lightsGroup = shell.lightsGroup;
    this.keyLight = shell.keyLight;
    this.studioEnvRT = shell.studioEnvRT;

    const debrisPBR = createHullPBRSet({
      baseColor: '#8d9ca4',
      accentColor: '#d48b3b',
      darkColor: '#3d4a52',
      stripeStyle: 'industrial',
      seed: 909,
      size: 512,
      normalStrength: 3.0
    });

    this.debrisMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x527482).offsetHSL(0, 0, 0.24),
      map: debrisPBR.map,
      normalMap: debrisPBR.normalMap,
      normalScale: new THREE.Vector2(1.45, 1.45),
      roughnessMap: debrisPBR.roughnessMap,
      metalnessMap: debrisPBR.metalnessMap,
      roughness: 0.68,
      metalness: 0.72,
      vertexColors: true,
      side: THREE.DoubleSide
    });
    this.wireframeMaterials.push(this.debrisMat);

    // Megastructure PBR materials (matching live game)
    const megaPBR = createHullPBRSet({
      baseColor: '#3b6370',
      accentColor: '#ff9a2e',
      darkColor: '#1a2830',
      stripeStyle: 'industrial',
      seed: 410,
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

    this.megaHullMat = new THREE.MeshStandardMaterial({
      map: megaPBR.map,
      normalMap: megaPBR.normalMap,
      normalScale: new THREE.Vector2(1.45, 1.45),
      roughnessMap: megaPBR.roughnessMap,
      metalnessMap: megaPBR.metalnessMap,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: megaPBR.emissiveMap,
      emissiveIntensity: 1.15,
      roughness: 0.82,
      metalness: 0.72
    });
    this.megaDarkMat = new THREE.MeshStandardMaterial({
      color: 0x24333b,
      normalMap: megaPBR.normalMap,
      normalScale: new THREE.Vector2(1.1, 1.1),
      roughness: 0.52,
      metalness: 0.78
    });
    this.megaGunmetalMat = new THREE.MeshStandardMaterial({
      color: 0x455863,
      normalMap: megaPBR.normalMap,
      normalScale: new THREE.Vector2(0.9, 0.9),
      roughness: 0.42,
      metalness: 0.86
    });
    this.wireframeMaterials.push(this.megaHullMat, this.megaDarkMat, this.megaGunmetalMat);
  }

  _buildDebrisBays() {
    const catalog = buildDebrisCatalog();
    const cols = 5;
    const spacingX = 18;
    const spacingZ = 19;
    const startX = -((cols - 1) * spacingX) * 0.5;
    const startZ = 28; // Row 0 nearest front (+Z), moving backward to -Z

    const categoryLabels = {
      'armada-hull': 'ARMADA HULL',
      propulsion: 'PROPULSION',
      station: 'ORBITAL STATION',
      battlefield: 'BATTLEFIELD'
    };

    catalog.forEach((entry, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = startX + col * spacingX;
      const z = startZ - row * spacingZ;
      const y = 4.6;
      const numStr = String(idx + 1).padStart(2, '0');
      const tris = Math.round(entry.geometry.attributes.position.count / 3);
      const catText = categoryLabels[entry.category] || entry.category.toUpperCase();

      addFloorPad(this.root, x, z, 13.5, `#${numStr} // ${entry.id.toUpperCase()}`, catText, this._maxAniso);

      const turntable = new THREE.Group();
      turntable.position.set(x, y, z);
      turntable.rotation.y = 0.52 + (idx % 3) * 0.2;

      const mesh = new THREE.Mesh(entry.geometry, this.debrisMat);
      mesh.scale.setScalar(2.35);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      turntable.add(mesh);
      this.root.add(turntable);

      this.bays.push({
        id: entry.id,
        index: idx,
        callsign: `#${numStr} ${entry.id.toUpperCase()}`,
        name: `${entry.name} (${tris} tris)`,
        category: entry.category,
        position: new THREE.Vector3(x, y, z),
        turntable,
        focusOffset: new THREE.Vector3(6.8, 3.2, 9.6)
      });
    });
  }

  _buildMegastructureBays() {
    // 1. Dead Ring Gate (scaled to 0.28x = ~25m diameter for clear gallery inspection)
    const gatePos = new THREE.Vector3(-28, 17, -64);
    addFloorPad(this.root, gatePos.x, gatePos.z, 34, 'MEGA 01 // DEAD RING GATE', 'FRACTURED HYPER-GATE', this._maxAniso);
    const gateBuilt = createHyperRingGate(this.megaHullMat, this.megaDarkMat, this.megaGunmetalMat, 42, 7, {
      mergeMeshes: this.mergeMeshes
    });
    const gateTurntable = new THREE.Group();
    gateTurntable.position.copy(gatePos);
    gateBuilt.group.scale.setScalar(0.28);
    gateTurntable.add(gateBuilt.group);
    this.root.add(gateTurntable);

    this.bays.push({
      id: 'dead-ring-gate',
      index: this.bays.length,
      callsign: 'MEGA 01 // RING GATE',
      name: 'Dead Hyper-Ring Gate (0.28x Scale)',
      category: 'megastructures',
      position: gatePos.clone(),
      turntable: gateTurntable,
      spinScale: 0.42,
      focusOffset: new THREE.Vector3(16, 8, 34)
    });

    // 2. Colossal Derelict Spinal Vessel (scaled to 0.16x = ~36m long)
    const wreckPos = new THREE.Vector3(28, 17, -64);
    addFloorPad(
      this.root,
      wreckPos.x,
      wreckPos.z,
      34,
      'MEGA 02 // DERELICT VESSEL',
      '24-RIBBED SPINAL HULK',
      this._maxAniso
    );
    const wreck = createHyperDerelictStation(this.megaHullMat, this.megaDarkMat, this.megaGunmetalMat, 0xff9a2e, {
      mergeMeshes: this.mergeMeshes
    });
    const wreckTurntable = new THREE.Group();
    wreckTurntable.position.copy(wreckPos);
    wreck.scale.setScalar(0.16);
    wreck.rotation.set(0.32, 0.25, -0.58);
    wreckTurntable.add(wreck);
    this.root.add(wreckTurntable);

    this.bays.push({
      id: 'derelict-vessel',
      index: this.bays.length,
      callsign: 'MEGA 02 // DERELICT',
      name: 'Colossal Spinal Vessel (0.16x Scale)',
      category: 'megastructures',
      position: wreckPos.clone(),
      turntable: wreckTurntable,
      spinScale: 0.42,
      focusOffset: new THREE.Vector3(18, 9, 36)
    });
  }

  _buildPresets() {
    this.focusPresets = [
      {
        id: 'all',
        key: '0',
        label: 'Overview',
        pose: this.getOverviewPose()
      },
      {
        id: 'row-armada',
        key: '1',
        label: 'Armada Hull',
        pose: { position: new THREE.Vector3(0, 14, 52), lookAt: new THREE.Vector3(0, 4.2, 24) }
      },
      {
        id: 'row-propulsion',
        key: '2',
        label: 'Propulsion',
        pose: { position: new THREE.Vector3(0, 14, 32), lookAt: new THREE.Vector3(0, 4.2, 7) }
      },
      {
        id: 'row-station',
        key: '3',
        label: 'Station',
        pose: { position: new THREE.Vector3(0, 14, 13), lookAt: new THREE.Vector3(0, 4.2, -12) }
      },
      {
        id: 'row-battlefield',
        key: '4',
        label: 'Battlefield',
        pose: { position: new THREE.Vector3(0, 14, -6), lookAt: new THREE.Vector3(0, 4.2, -31) }
      },
      {
        id: 'row-mega',
        key: '5',
        label: 'Megastructures',
        pose: { position: new THREE.Vector3(0, 24, -10), lookAt: new THREE.Vector3(0, 16, -64) }
      }
    ];
  }

  _buildAllSync() {
    this._buildArenaAndMaterials();
    this._buildDebrisBays();
    this._buildMegastructureBays();
    this._buildPresets();
    this.built = true;
  }

  async ensureBuiltAsync(onProgress = null, yieldFrame = null) {
    if (this.built) return;
    const pause = yieldFrame || (() => new Promise((r) => requestAnimationFrame(r)));

    onProgress?.(20, 'Generating Unreal grid arena & industrial PBR textures...');
    await pause();
    this._buildArenaAndMaterials();

    onProgress?.(50, 'Assembling 20 gothic-industrial debris models...');
    await pause();
    this._buildDebrisBays();

    onProgress?.(78, 'Constructing Dead Ring Gate & Derelict Spinal Vessel...');
    await pause();
    this._buildMegastructureBays();
    this._buildPresets();

    this.built = true;
  }

  setVisible(visible) {
    if (visible) this.ensureBuilt();
    this.root.visible = visible;
  }

  setStudioLightingActive(active) {
    if (!this.built) return;
    if (this.lightsGroup) this.lightsGroup.visible = active;
    if (this.skyDome) this.skyDome.visible = active;
  }

  setShadowsEnabled(enabled) {
    if (this.keyLight) this.keyLight.castShadow = enabled;
  }

  setWireframe(enabled) {
    this.wireframe = Boolean(enabled);
    for (const m of this.wireframeMaterials) {
      m.wireframe = this.wireframe;
    }
  }

  getRotationAngle() {
    return this.bays[0] ? this.bays[0].turntable.rotation.y % (Math.PI * 2) : 0;
  }

  setRotationAngle(angleRad) {
    for (const bay of this.bays) {
      bay.turntable.rotation.y = angleRad;
    }
  }

  getOverviewPose() {
    return {
      position: new THREE.Vector3(0, 38, 76),
      lookAt: new THREE.Vector3(0, 5, -10)
    };
  }

  getBayById(id) {
    return this.bays.find((b) => b.id === id) || this.bays[0] || null;
  }

  getFocusPose(id) {
    const preset = this.focusPresets.find((p) => p.id === id);
    if (preset) {
      return { position: preset.pose.position.clone(), lookAt: preset.pose.lookAt.clone() };
    }
    const bay = this.getBayById(id);
    if (!bay) return this.getOverviewPose();
    return {
      position: bay.position.clone().add(bay.focusOffset),
      lookAt: bay.position.clone()
    };
  }

  getNearestBay(cameraPos) {
    let best = null;
    let bestDistSq = Infinity;
    for (const bay of this.bays) {
      const d = bay.position.distanceToSquared(cameraPos);
      if (d < bestDistSq) {
        bestDistSq = d;
        best = bay;
      }
    }
    return best;
  }

  update(dt, { rotate = true, rotSpeed = 0.38, cameraPos = null } = {}) {
    if (!this.built || !this.root.visible) return;
    if (rotate) {
      for (const bay of this.bays) {
        bay.turntable.rotation.y += rotSpeed * (bay.spinScale ?? 1.0) * dt;
      }
    }
    if (this.skyDome && cameraPos) {
      this.skyDome.position.copy(cameraPos);
    }
  }
}

// ============================================================================
// 2. PLANETS & MOONS VISUALIZER (All Celestial Bodies across all Maps)
// ============================================================================
export class PlanetsShowcaseEnvironment {
  constructor(scene, renderer, isMobile = false, { bakeShaders = true } = {}) {
    this.viewId = 'planets';
    this.badge = 'PLANETS & MOONS';
    this.supportsEngines = false;
    this.supportsWireframe = false;
    this.defaultLighting = 'studio'; // Uses deep-space cosmic backdrop in studio mode so atmospheres shine

    this.scene = scene;
    this.renderer = renderer;
    this.isMobile = isMobile;
    this.bakeShaders = bakeShaders;
    this.root = new THREE.Group();
    this.root.name = 'PlanetsShowcaseRoot';
    this.root.visible = false;
    this.scene.add(this.root);

    this.built = false;
    this.bays = [];
    this.focusPresets = [];
    this.studioEnvRT = null;
    this.skyDome = null;
    this.lightsGroup = null;
    this.keyLight = null;
    this.fogColor = new THREE.Color(0x060a12);
    this.fogDensity = 0.00025;
    this._sunDir = new THREE.Vector3(0.55, 0.36, 0.75).normalize();
  }

  ensureBuilt() {
    if (this.built) return;
    this._buildArena();
    this._buildCelestialsSync();
    this.built = true;
  }

  _buildArena() {
    const maxAniso = Math.min(this.renderer.capabilities.getMaxAnisotropy?.() || 8, 16);
    this._maxAniso = maxAniso;

    // Deep-space cosmic backdrop dome with starfield (planets' additive atmospheres look best on space!)
    this.skyDome = createCosmicBackdropDome();
    this.root.add(this.skyDome);

    // Subtle dark-slate Unreal reference floor far beneath the planets for spatial orientation
    const gridTex = createUnrealGridTextures(maxAniso);
    const floorSize = 640;
    gridTex.map.repeat.set(floorSize / 16, floorSize / 16);
    const floorGeo = new THREE.PlaneGeometry(floorSize, floorSize);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshBasicMaterial({
      color: 0x263140,
      map: gridTex.map,
      transparent: true,
      opacity: 0.34,
      depthWrite: false
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.position.y = 0;
    this.root.add(floorMesh);

    this.lightsGroup = new THREE.Group();
    this.root.add(this.lightsGroup);
    const hemi = new THREE.HemisphereLight(0xaec8e8, 0x1a2230, 0.7);
    this.lightsGroup.add(hemi);
    this.studioEnvRT = buildStudioEnvironmentMap(this.renderer);
  }

  _collectCelestialSpecs() {
    const items = [];
    MAPS.forEach((map, mapIndex) => {
      let planetSlot = 0;
      for (const cel of map.celestials || []) {
        const displayName =
          cel.name ||
          cel.id
            .split('-')
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
            .join(' ');
        items.push({
          mapName: map.name,
          mapAccent: map.accent,
          mapIndex,
          // Extra planets in a map (e.g. Aurelia's outer giant) stack further back in its column
          planetSlot: cel.type === 'moon' ? 0 : planetSlot++,
          displayName,
          cel
        });
      }
    });

    // Standalone shader-lab test planet in the next open column beside the sector planets
    const occupiedCols = new Set(items.map((it) => it.mapIndex));
    let labCol = 0;
    while (occupiedCols.has(labCol)) labCol++;
    items.push({
      mapName: 'Shader Lab',
      mapAccent: '#d9a47a',
      mapIndex: labCol,
      planetSlot: 0,
      displayName: 'Jupiter Shader',
      cel: {
        id: 'jupiter-shader',
        name: 'Jupiter Shader',
        type: 'planet',
        shaderStyle: 'jupiter-shader',
        rotationSpeed: 0.009,
        atmoColor: '#b39980',
        hasRings: false
      }
    });

    items.push({
      mapName: 'Shader Lab',
      mapAccent: '#a896ff',
      mapIndex: labCol,
      planetSlot: 0,
      frontRow: true,
      showcaseRadius: 28,
      showcaseY: 30,
      focusOffset: new THREE.Vector3(-18, 4, 50),
      displayName: 'Black Hole',
      cel: {
        id: 'black-hole',
        name: 'Black Hole',
        type: 'planet',
        shaderStyle: 'black-hole',
        rotationSpeed: 0.0,
        rollAngle: -0.35,
        pitchAngle: 0.045,
        intensity: 2.0,
        hasRings: false
      }
    });

    return items;
  }

  _addCelestialBay(item, idx, totalPerRow) {
    const isMoon = item.cel.type === 'moon';
    const col = item.mapIndex; // One column per map: planets & moons of the same map line up
    const spacingX = 82;
    const startX = -((totalPerRow - 1) * spacingX) * 0.5;
    const x = startX + col * spacingX;
    const z = isMoon || item.frontRow ? 58 : -16 - item.planetSlot * 74;
    const radius = item.showcaseRadius ?? (isMoon ? 12 : 22); // >= 20 so colossal-atmo shell thickness > 1.0!
    const y = item.showcaseY ?? (isMoon ? 18 : 30);
    const pos = new THREE.Vector3(x, y, z);

    const styleLabel = item.cel.shaderStyle === 'colossal-atmo'
      ? 'COLOSSAL ATMO'
      : item.cel.shaderStyle === 'jupiter-shader'
        ? 'ANIMATED GLSL'
        : item.cel.shaderStyle === 'black-hole'
          ? 'RELATIVISTIC'
          : item.cel.hasRings
            ? 'CLASSIC RINGED'
            : isMoon
              ? 'CLASSIC MOON'
              : 'CLASSIC PLANET';

    addFloorPad(
      this.root,
      x,
      z,
      isMoon ? 28 : 48,
      `${item.displayName.toUpperCase()}`,
      `${item.mapName.toUpperCase()} · ${styleLabel}`,
      this._maxAniso,
      item.mapAccent
    );

    const showcaseCfg = {
      ...item.cel,
      radius,
      position: [x, y, z],
      seed: item.cel.seed ?? Math.floor((item.cel.radius || 100) * 7),
      rotationSpeed: item.cel.rotationSpeed ?? (isMoon ? -0.14 : 0.09),
      cloudRotationSpeed: 0.14
    };

    const built = createCelestialBody(showcaseCfg, this._sunDir, {
      renderer: this.renderer,
      isMobile: this.isMobile,
      bake: this.bakeShaders
    });
    built.group.position.copy(pos);
    this.root.add(built.group);

    this.bays.push({
      id: item.cel.id,
      index: idx,
      callsign: item.displayName.toUpperCase(),
      name: `${item.mapName} · ${styleLabel}`,
      position: pos,
      turntable: built.group,
      celestialObj: built,
      radius,
      focusOffset: item.focusOffset
        ? item.focusOffset.clone()
        : new THREE.Vector3(radius * 1.15, radius * 0.45, radius * 2.55)
    });
  }

  _buildPresets() {
    this.focusPresets = [
      {
        id: 'all',
        key: '0',
        label: 'Overview',
        pose: this.getOverviewPose()
      },
      ...this.bays.map((bay, i) => ({
        id: bay.id,
        key: String(i + 1),
        label: bay.callsign.length > 13 ? bay.callsign.slice(0, 12) + '…' : bay.callsign,
        pose: {
          position: bay.position.clone().add(bay.focusOffset),
          lookAt: bay.position.clone()
        }
      }))
    ];
  }

  _buildCelestialsSync() {
    const items = this._collectCelestialSpecs();
    const cols = Math.max(1, ...items.map((it) => it.mapIndex + 1));
    items.forEach((item, idx) => this._addCelestialBay(item, idx, cols));
    this._buildPresets();
  }

  async ensureBuiltAsync(onProgress = null, yieldFrame = null) {
    if (this.built) return;
    const pause = yieldFrame || (() => new Promise((r) => requestAnimationFrame(r)));

    onProgress?.(18, 'Initializing orbital gallery & cosmic starfield...');
    await pause();
    this._buildArena();

    const items = this._collectCelestialSpecs();
    const cols = Math.max(1, ...items.map((it) => it.mapIndex + 1));
    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      const pct = Math.round(28 + ((idx + 1) / (items.length + 1)) * 60);
      onProgress?.(pct, `Synthesizing ${item.displayName} (${item.mapName})...`);
      await pause();
      this._addCelestialBay(item, idx, cols);
    }

    this._buildPresets();
    this.built = true;
  }

  setVisible(visible) {
    if (visible) this.ensureBuilt();
    this.root.visible = visible;
  }

  setStudioLightingActive(active) {
    if (!this.built) return;
    if (this.lightsGroup) this.lightsGroup.visible = active;
    if (this.skyDome) this.skyDome.visible = active;
  }

  setShadowsEnabled() {}

  getRotationAngle() {
    return this.bays[0]?.celestialObj?.planet?.rotation?.y || 0;
  }

  setRotationAngle(angleRad) {
    for (const bay of this.bays) {
      if (bay.celestialObj?.planet) {
        bay.celestialObj.planet.rotation.y = angleRad;
      }
    }
  }

  getOverviewPose() {
    return {
      position: new THREE.Vector3(0, 96, 272),
      lookAt: new THREE.Vector3(0, 22, 12)
    };
  }

  getBayById(id) {
    return this.bays.find((b) => b.id === id) || this.bays[0] || null;
  }

  getFocusPose(id) {
    const preset = this.focusPresets.find((p) => p.id === id);
    if (preset) {
      return { position: preset.pose.position.clone(), lookAt: preset.pose.lookAt.clone() };
    }
    const bay = this.getBayById(id);
    if (!bay) return this.getOverviewPose();
    return {
      position: bay.position.clone().add(bay.focusOffset),
      lookAt: bay.position.clone()
    };
  }

  getNearestBay(cameraPos) {
    let best = null;
    let bestDistSq = Infinity;
    for (const bay of this.bays) {
      const d = bay.position.distanceToSquared(cameraPos);
      if (d < bestDistSq) {
        bestDistSq = d;
        best = bay;
      }
    }
    return best;
  }

  update(dt, { rotate = true, rotSpeed = 0.38, cameraPos = null } = {}) {
    if (!this.built || !this.root.visible) return;
    const stepDt = rotate ? dt * (rotSpeed / 0.38) : 0;
    for (const bay of this.bays) {
      bay.celestialObj.update(stepDt, bay.position, dt);
    }
    if (this.skyDome && cameraPos) {
      this.skyDome.position.copy(cameraPos);
    }
  }
}

// ============================================================================
// 3. ASTEROIDS & LOD VISUALIZER (3 Variants x 3 LODs + 4 Sector Tints)
// ============================================================================
export class AsteroidsShowcaseEnvironment {
  constructor(scene, renderer, isMobile = false) {
    this.viewId = 'asteroids';
    this.badge = 'ASTEROIDS & LOD';
    this.supportsEngines = false;
    this.supportsWireframe = true;
    this.defaultLighting = 'studio';

    this.scene = scene;
    this.renderer = renderer;
    this.isMobile = isMobile;
    this.root = new THREE.Group();
    this.root.name = 'AsteroidsShowcaseRoot';
    this.root.visible = false;
    this.scene.add(this.root);

    this.built = false;
    this.bays = [];
    this.focusPresets = [];
    this.wireframeMaterials = [];
    this.wireframe = false;
    this.studioEnvRT = null;
    this.skyDome = null;
    this.lightsGroup = null;
    this.keyLight = null;
    this.fogColor = new THREE.Color(0x8e98a6);
    this.fogDensity = 0.0018;
  }

  ensureBuilt() {
    if (this.built) return;
    this._buildArenaAndMaterials();
    this._buildAsteroidBays();
    this._buildPresets();
    this.built = true;
  }

  _buildArenaAndMaterials() {
    const shell = buildStudioArenaShell(this.root, this.renderer, this.isMobile, {
      floorSize: 380,
      shadowExtent: 68
    });
    this._maxAniso = shell.maxAniso;
    this.skyDome = shell.skyDome;
    this.lightsGroup = shell.lightsGroup;
    this.keyLight = shell.keyLight;
    this.studioEnvRT = shell.studioEnvRT;

    this.asteroidPBR = createAsteroidPBRTextures(505);

    this.nearMat = new THREE.MeshStandardMaterial({
      color: 0x8e9da0,
      map: this.asteroidPBR.map,
      normalMap: this.asteroidPBR.normalMap,
      normalScale: new THREE.Vector2(1.85, 1.85),
      roughnessMap: this.asteroidPBR.roughnessMap,
      roughness: 0.94,
      metalness: 0.08
    });
    this.farMat = new THREE.MeshStandardMaterial({
      color: 0x8e9da0,
      map: this.asteroidPBR.map,
      roughness: 0.94,
      metalness: 0.06
    });
    this.wireframeMaterials.push(this.nearMat, this.farMat);
  }

  _buildAsteroidBays() {
    const variantMeta = [
      { code: 'VAR A', seed: 19, name: 'Variant A (Seed 19)' },
      { code: 'VAR B', seed: 66, name: 'Variant B (Seed 66)' },
      { code: 'VAR C', seed: 113, name: 'Variant C (Seed 113)' }
    ];
    const lodMeta = [
      { label: 'LOD0', desc: 'Hero Close-Up · Normal+Rough' },
      { label: 'LOD1', desc: 'Mid-Range · Normal+Rough' },
      { label: 'LOD2', desc: 'Far Silhouette · Albedo Only' }
    ];

    const spacingX = 22;
    const spacingZ = 22;
    const y = 6.2;

    // Rows 0..2: 3 Variants x 3 LOD tiers
    const variantHeroGeos = [];
    variantMeta.forEach((v, row) => {
      const { geometries } = createAsteroidLODGeometries(v.seed);
      variantHeroGeos.push(geometries[0]);
      const z = 24 - row * spacingZ;

      geometries.forEach((geo, col) => {
        const x = (col - 1) * spacingX;
        const tris = Math.round((geo.index ? geo.index.count : geo.attributes.position.count) / 3);
        const lod = lodMeta[col];

        addFloorPad(
          this.root,
          x,
          z,
          16,
          `${v.code} // ${lod.label} (${tris} TRIS)`,
          lod.desc.toUpperCase(),
          this._maxAniso
        );

        const turntable = new THREE.Group();
        turntable.position.set(x, y, z);
        turntable.rotation.y = 0.4;

        const mesh = new THREE.Mesh(geo, col === 2 ? this.farMat : this.nearMat);
        mesh.scale.setScalar(4.4);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        turntable.add(mesh);
        this.root.add(turntable);

        this.bays.push({
          id: `ast-${row}-lod${col}`,
          index: this.bays.length,
          callsign: `${v.code} // ${lod.label}`,
          name: `${v.name} · ${tris} tris`,
          position: new THREE.Vector3(x, y, z),
          turntable,
          focusOffset: new THREE.Vector3(8.5, 4.2, 12.0)
        });
      });
    });

    // Row 3: 4 Sector Mineral Palettes (LOD0 tinted for each playable map)
    const sectorZ = -48;
    const sectorSpacingX = 22;
    const sectorStartX = -((MAPS.length - 1) * sectorSpacingX) * 0.5;
    MAPS.forEach((map, idx) => {
      const x = sectorStartX + idx * sectorSpacingX;
      const geo = variantHeroGeos[idx % variantHeroGeos.length];
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(map.asteroidColor).offsetHSL(0, 0, 0.14),
        map: this.asteroidPBR.map,
        normalMap: this.asteroidPBR.normalMap,
        normalScale: new THREE.Vector2(1.85, 1.85),
        roughnessMap: this.asteroidPBR.roughnessMap,
        roughness: 0.94,
        metalness: 0.08
      });
      this.wireframeMaterials.push(mat);

      addFloorPad(
        this.root,
        x,
        sectorZ,
        16,
        `PALETTE // ${map.name.toUpperCase()}`,
        `#${map.asteroidColor.toString(16).padStart(6, '0').toUpperCase()} · LOD0`,
        this._maxAniso,
        map.accent
      );

      const turntable = new THREE.Group();
      turntable.position.set(x, y, sectorZ);
      turntable.rotation.y = 0.5 + idx * 0.4;

      const mesh = new THREE.Mesh(geo, mat);
      mesh.scale.setScalar(4.4);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      turntable.add(mesh);
      this.root.add(turntable);

      this.bays.push({
        id: `ast-map-${map.id}`,
        index: this.bays.length,
        callsign: `${map.name.toUpperCase()} ROCK`,
        name: `${map.subtitle} · Sector Mineral Palette`,
        position: new THREE.Vector3(x, y, sectorZ),
        turntable,
        focusOffset: new THREE.Vector3(8.5, 4.2, 12.0)
      });
    });
  }

  _buildPresets() {
    this.focusPresets = [
      {
        id: 'all',
        key: '0',
        label: 'Overview',
        pose: this.getOverviewPose()
      },
      {
        id: 'var-a',
        key: '1',
        label: 'Variant A (LOD0–2)',
        pose: { position: new THREE.Vector3(0, 14, 52), lookAt: new THREE.Vector3(0, 6, 24) }
      },
      {
        id: 'var-b',
        key: '2',
        label: 'Variant B (LOD0–2)',
        pose: { position: new THREE.Vector3(0, 14, 30), lookAt: new THREE.Vector3(0, 6, 2) }
      },
      {
        id: 'var-c',
        key: '3',
        label: 'Variant C (LOD0–2)',
        pose: { position: new THREE.Vector3(0, 14, 8), lookAt: new THREE.Vector3(0, 6, -20) }
      },
      {
        id: 'sector-tints',
        key: '4',
        label: 'Sector Palettes',
        pose: { position: new THREE.Vector3(0, 16, -16), lookAt: new THREE.Vector3(0, 6, -48) }
      }
    ];
  }

  async ensureBuiltAsync(onProgress = null, yieldFrame = null) {
    if (this.built) return;
    const pause = yieldFrame || (() => new Promise((r) => requestAnimationFrame(r)));

    onProgress?.(25, 'Generating Unreal grid & rock PBR normal maps...');
    await pause();
    this._buildArenaAndMaterials();

    onProgress?.(65, 'Sculpting 3 cratered asteroid variants across LOD0–LOD2...');
    await pause();
    this._buildAsteroidBays();
    this._buildPresets();

    this.built = true;
  }

  setVisible(visible) {
    if (visible) this.ensureBuilt();
    this.root.visible = visible;
  }

  setStudioLightingActive(active) {
    if (!this.built) return;
    if (this.lightsGroup) this.lightsGroup.visible = active;
    if (this.skyDome) this.skyDome.visible = active;
  }

  setShadowsEnabled(enabled) {
    if (this.keyLight) this.keyLight.castShadow = enabled;
  }

  setWireframe(enabled) {
    this.wireframe = Boolean(enabled);
    for (const m of this.wireframeMaterials) {
      m.wireframe = this.wireframe;
    }
  }

  getRotationAngle() {
    return this.bays[0] ? this.bays[0].turntable.rotation.y % (Math.PI * 2) : 0;
  }

  setRotationAngle(angleRad) {
    for (const bay of this.bays) {
      bay.turntable.rotation.y = angleRad;
    }
  }

  getOverviewPose() {
    return {
      position: new THREE.Vector3(0, 36, 72),
      lookAt: new THREE.Vector3(0, 6, -8)
    };
  }

  getBayById(id) {
    return this.bays.find((b) => b.id === id) || this.bays[0] || null;
  }

  getFocusPose(id) {
    const preset = this.focusPresets.find((p) => p.id === id);
    if (preset) {
      return { position: preset.pose.position.clone(), lookAt: preset.pose.lookAt.clone() };
    }
    const bay = this.getBayById(id);
    if (!bay) return this.getOverviewPose();
    return {
      position: bay.position.clone().add(bay.focusOffset),
      lookAt: bay.position.clone()
    };
  }

  getNearestBay(cameraPos) {
    let best = null;
    let bestDistSq = Infinity;
    for (const bay of this.bays) {
      const d = bay.position.distanceToSquared(cameraPos);
      if (d < bestDistSq) {
        bestDistSq = d;
        best = bay;
      }
    }
    return best;
  }

  update(dt, { rotate = true, rotSpeed = 0.38, cameraPos = null } = {}) {
    if (!this.built || !this.root.visible) return;
    if (rotate) {
      for (const bay of this.bays) {
        bay.turntable.rotation.y += rotSpeed * dt;
      }
    }
    if (this.skyDome && cameraPos) {
      this.skyDome.position.copy(cameraPos);
    }
  }
}
