import * as THREE from 'three';
import { SHIP_ROSTER, buildSpaceship } from '../ships/shipBuilder.js';

const BAY_SPACING = 26;
const SHIP_ELEVATION = 4.6;

/**
 * Generates a crisp Unreal Engine-style prototyping grid texture (albedo + roughness).
 * Each tile represents a 10m x 10m macro cell subdivided into 1m squares and 5m half-lines,
 * with subtle checker shading, precision corner ticks, and classic UE amber-orange major accents.
 */
export function createUnrealGridTextures(maxAnisotropy = 8) {
  const size = 1024;
  const cells = 10;
  const cellPx = size / cells;

  // --- Albedo canvas ---
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // Neutral studio-grey 1m checker base
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const even = (x + y) % 2 === 0;
      ctx.fillStyle = even ? '#4b5058' : '#555b64';
      ctx.fillRect(x * cellPx, y * cellPx, cellPx, cellPx);
    }
  }

  // Subtle 0.5m sub-grid lines
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 1; i < cells * 2; i += 2) {
    const p = i * (cellPx * 0.5);
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
  }
  ctx.stroke();

  // Crisp 1m grid lines
  ctx.strokeStyle = 'rgba(22, 25, 30, 0.55)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 1; i < cells; i++) {
    const p = Math.round(i * cellPx) + 0.5;
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
  }
  ctx.stroke();

  // Subtle bright highlight along 1m lines for UE prototyping texture crispness
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 1; i < cells; i++) {
    const p = Math.round(i * cellPx) + 2;
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
  }
  ctx.stroke();

  // 5m mid-cell emphasis cross
  const mid = size * 0.5;
  ctx.strokeStyle = 'rgba(235, 240, 248, 0.24)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(mid, 0);
  ctx.lineTo(mid, size);
  ctx.moveTo(0, mid);
  ctx.lineTo(size, mid);
  ctx.stroke();

  // 10m macro cell border (dark groove + UE orange accent border)
  ctx.strokeStyle = '#1f2329';
  ctx.lineWidth = 8;
  ctx.strokeRect(0, 0, size, size);

  ctx.strokeStyle = '#e08a2e';
  ctx.lineWidth = 3;
  ctx.strokeRect(4, 4, size - 8, size - 8);

  // Corner L-brackets and precision crosshairs
  ctx.fillStyle = '#f0a243';
  const bLen = 28;
  const bThk = 4;
  ctx.fillRect(6, 6, bLen, bThk);
  ctx.fillRect(6, 6, bThk, bLen);
  ctx.fillRect(size - 6 - bLen, 6, bLen, bThk);
  ctx.fillRect(size - 6 - bThk, 6, bThk, bLen);
  ctx.fillRect(6, size - 6 - bThk, bLen, bThk);
  ctx.fillRect(6, size - 6 - bLen, bThk, bLen);
  ctx.fillRect(size - 6 - bLen, size - 6 - bThk, bLen, bThk);
  ctx.fillRect(size - 6 - bThk, size - 6 - bLen, bThk, bLen);

  // Center crosshair dot
  ctx.fillStyle = 'rgba(240, 162, 67, 0.55)';
  ctx.fillRect(mid - 14, mid - 1.5, 28, 3);
  ctx.fillRect(mid - 1.5, mid - 14, 3, 28);

  // Subtle scale stencil inside corner
  ctx.font = '600 22px "JetBrains Mono", monospace';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.26)';
  ctx.fillText('10M', 18, 42);
  ctx.fillStyle = 'rgba(240, 162, 67, 0.35)';
  ctx.fillText('1M GRID', 18, 66);

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = maxAnisotropy;
  map.needsUpdate = true;

  // --- Matching Roughness canvas (lines slightly rougher, tile centers semi-matte) ---
  const rCanvas = document.createElement('canvas');
  rCanvas.width = 512;
  rCanvas.height = 512;
  const rCtx = rCanvas.getContext('2d');
  rCtx.fillStyle = '#c8c8c8'; // ~0.78 roughness
  rCtx.fillRect(0, 0, 512, 512);
  const rCell = 512 / cells;
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      rCtx.fillStyle = (x + y) % 2 === 0 ? '#bcbcbc' : '#cfcfcf';
      rCtx.fillRect(x * rCell + 2, y * rCell + 2, rCell - 4, rCell - 4);
    }
  }
  rCtx.strokeStyle = '#e8e8e8';
  rCtx.lineWidth = 4;
  rCtx.strokeRect(2, 2, 508, 508);

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = maxAnisotropy;
  roughnessMap.needsUpdate = true;

  return { map, roughnessMap };
}

/**
 * Generates a floor turntable decal texture with degree ticks and bay label.
 */
export function createLabelPadTexture(topLine, bottomLine = '', maxAnisotropy = 8, accentColor = '#f0a243') {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const cx = size * 0.5;
  const cy = size * 0.5;

  ctx.clearRect(0, 0, size, size);

  // Subtle dark slate pad disc
  const grad = ctx.createRadialGradient(cx, cy, 40, cx, cy, 460);
  grad.addColorStop(0, 'rgba(34, 38, 44, 0.72)');
  grad.addColorStop(0.84, 'rgba(42, 47, 54, 0.58)');
  grad.addColorStop(1, 'rgba(42, 47, 54, 0.0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, 460, 0, Math.PI * 2);
  ctx.fill();

  // Concentric technical rings
  ctx.strokeStyle = 'rgba(240, 162, 67, 0.78)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(cx, cy, 420, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, 385, 0, Math.PI * 2);
  ctx.stroke();

  ctx.setLineDash([12, 12]);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.beginPath();
  ctx.arc(cx, cy, 260, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Degree ticks every 15 degrees, heavier every 45
  for (let deg = 0; deg < 360; deg += 15) {
    const rad = (deg * Math.PI) / 180;
    const major = deg % 45 === 0;
    const r0 = major ? 392 : 405;
    const r1 = 420;
    ctx.strokeStyle = major ? accentColor : 'rgba(255, 255, 255, 0.4)';
    ctx.lineWidth = major ? 4 : 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(rad) * r0, cy + Math.sin(rad) * r0);
    ctx.lineTo(cx + Math.cos(rad) * r1, cy + Math.sin(rad) * r1);
    ctx.stroke();
  }

  // Center crosshairs
  ctx.strokeStyle = 'rgba(240, 162, 67, 0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx - 120, cy);
  ctx.lineTo(cx + 120, cy);
  ctx.moveTo(cx, cy - 120);
  ctx.lineTo(cx, cy + 120);
  ctx.stroke();

  // Floor stencil nameplate on front edge (+Z side = bottom of canvas)
  ctx.save();
  ctx.textAlign = 'center';
  ctx.fillStyle = accentColor;
  ctx.font = '700 30px "JetBrains Mono", monospace';
  ctx.fillText(topLine, cx, size - 54);
  if (bottomLine) {
    ctx.fillStyle = 'rgba(235, 240, 246, 0.74)';
    ctx.font = '500 21px "JetBrains Mono", monospace';
    ctx.fillText(bottomLine, cx, size - 22);
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createBayPadTexture(bayIndex, shipCfg, maxAnisotropy = 8) {
  return createLabelPadTexture(`BAY 0${bayIndex + 1} // ${shipCfg.callsign}`, shipCfg.name.toUpperCase(), maxAnisotropy);
}

/**
 * Builds a clean neutral softbox studio PMREM environment map so PBR metallic hulls,
 * clearcoat paint, normal maps, and cockpit canopies read with full clarity.
 */
export function buildStudioEnvironmentMap(renderer) {
  const envScene = new THREE.Scene();

  const domeGeo = new THREE.SphereGeometry(30, 32, 24);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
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
        float y = d.y;
        // Neutral UE-style bright studio gradient: soft slate floor -> crisp horizon -> bright sky
        vec3 ground = vec3(0.24, 0.26, 0.29);
        vec3 horizon = vec3(0.68, 0.73, 0.80);
        vec3 zenith = vec3(0.42, 0.50, 0.62);
        vec3 col = y >= 0.0
          ? mix(horizon, zenith, pow(y, 0.65))
          : mix(horizon, ground, smoothstep(0.0, -0.35, y));

        // Overhead key softbox + front-right fill softbox for crisp hull speculars
        vec3 keyDir = normalize(vec3(0.45, 0.78, 0.42));
        vec3 fillDir = normalize(vec3(-0.65, 0.45, -0.55));
        col += vec3(1.0, 0.97, 0.92) * smoothstep(0.84, 0.96, dot(d, keyDir)) * 2.2;
        col += vec3(0.82, 0.90, 1.0) * smoothstep(0.80, 0.95, dot(d, fillDir)) * 1.1;

        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  envScene.add(new THREE.Mesh(domeGeo, domeMat));

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const rt = pmrem.fromScene(envScene, 0.03);
  pmrem.dispose();
  domeGeo.dispose();
  domeMat.dispose();
  return rt;
}

/**
 * Clean Unreal-viewport sky dome (visible backdrop in Ship View).
 */
export function createStudioSkyDome() {
  const geo = new THREE.SphereGeometry(900, 32, 20);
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
        float y = d.y;
        vec3 horizon = vec3(0.56, 0.60, 0.66);
        vec3 zenith = vec3(0.24, 0.29, 0.37);
        vec3 nadir = vec3(0.20, 0.22, 0.25);
        vec3 col = y >= 0.0
          ? mix(horizon, zenith, pow(clamp(y, 0.0, 1.0), 0.58))
          : mix(horizon, nadir, smoothstep(0.0, -0.25, y));

        // Subtle atmospheric glow near studio sun direction
        vec3 sunDir = normalize(vec3(0.45, 0.65, 0.52));
        float sunAmt = max(dot(d, sunDir), 0.0);
        col += vec3(0.95, 0.91, 0.84) * pow(sunAmt, 16.0) * 0.28;

        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * Unreal Engine-style test arena displaying all ships in the roster simultaneously,
 * slowly rotating around the Y-axis so you can fly right up to inspect models in detail.
 */
export class ShipShowcaseEnvironment {
  constructor(scene, renderer, isMobile = false, { mergeMeshes = true } = {}) {
    this.scene = scene;
    this.renderer = renderer;
    this.isMobile = isMobile;
    this.mergeMeshes = mergeMeshes;
    this.root = new THREE.Group();
    this.root.name = 'ShipShowcaseRoot';
    this.root.visible = false;
    this.scene.add(this.root);

    this.built = false;
    this._arenaBuilt = false;
    this._maxAniso = Math.min(this.renderer.capabilities.getMaxAnisotropy?.() || 8, 16);
    this.bays = []; // { id, index, config, position, turntable, ship }
    this.studioEnvRT = null;
    this.skyDome = null;
    this.lightsGroup = null;
    this.keyLight = null;
    this.fogColor = new THREE.Color(0x8e98a6);
    this.fogDensity = 0.0022;
  }

  _buildArenaBase() {
    if (this._arenaBuilt) return;
    this._arenaBuilt = true;

    const maxAniso = this._maxAniso;
    const gridTex = createUnrealGridTextures(maxAniso);

    // 1. Studio sky cyclorama dome
    this.skyDome = createStudioSkyDome();
    this.root.add(this.skyDome);

    // 2. Massive UE-style prototyping grid floor (400m x 400m -> 40 x 40 macro 10m tiles)
    const floorSize = 400;
    const floorMap = gridTex.map;
    const floorRough = gridTex.roughnessMap;
    floorMap.repeat.set(floorSize / 10, floorSize / 10);
    floorRough.repeat.set(floorSize / 10, floorSize / 10);

    const floorGeo = new THREE.PlaneGeometry(floorSize, floorSize);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorMap,
      roughnessMap: floorRough,
      roughness: 0.88,
      metalness: 0.06
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.receiveShadow = true;
    this.root.add(floorMesh);

    // 3. Classic UE greybox scale-reference backdrop blocks behind the bays (clear of 360° ship orbit)
    const blockTex = gridTex.map.clone();
    blockTex.needsUpdate = true;
    blockTex.wrapS = THREE.RepeatWrapping;
    blockTex.wrapT = THREE.RepeatWrapping;
    blockTex.repeat.set(1, 1);

    const blockMat = new THREE.MeshStandardMaterial({
      map: blockTex,
      roughness: 0.82,
      metalness: 0.08
    });

    const refBlocks = [
      { pos: [-48, 5, -28], size: [10, 10, 10] },
      { pos: [48, 5, -28], size: [10, 10, 10] },
      { pos: [-56, 2, -16], size: [4, 4, 4] },
      { pos: [56, 2, -16], size: [4, 4, 4] },
      { pos: [0, 3, -34], size: [20, 6, 4] }
    ];
    for (const b of refBlocks) {
      const geo = new THREE.BoxGeometry(...b.size);
      const mesh = new THREE.Mesh(geo, blockMat);
      mesh.position.set(...b.pos);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.root.add(mesh);
    }

    // 4. Studio 3-point + hemisphere lighting tailored for accurate model evaluation
    this.lightsGroup = new THREE.Group();
    this.root.add(this.lightsGroup);

    const keyLight = new THREE.DirectionalLight(0xfffaf0, 2.8);
    keyLight.position.set(28, 42, 34);
    keyLight.castShadow = true;
    const shadowRes = this.isMobile ? 1024 : 2048;
    keyLight.shadow.mapSize.set(shadowRes, shadowRes);
    keyLight.shadow.camera.near = 4;
    keyLight.shadow.camera.far = 140;
    keyLight.shadow.camera.left = -52;
    keyLight.shadow.camera.right = 52;
    keyLight.shadow.camera.top = 24;
    keyLight.shadow.camera.bottom = -24;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.025;
    this.lightsGroup.add(keyLight);
    this.lightsGroup.add(keyLight.target);
    this.keyLight = keyLight;

    const fillLight = new THREE.DirectionalLight(0xd2e4ff, 1.25);
    fillLight.position.set(-34, 22, -24);
    this.lightsGroup.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xffe6cc, 0.85);
    rimLight.position.set(0, 18, -42);
    this.lightsGroup.add(rimLight);

    const hemiLight = new THREE.HemisphereLight(0xdce6f5, 0x5c626b, 0.95);
    this.lightsGroup.add(hemiLight);

    this.studioEnvRT = buildStudioEnvironmentMap(this.renderer);
  }

  _buildBay(shipCfg, idx, startX) {
    if (this.bays.some((b) => b.id === shipCfg.id)) return;
    const bayX = startX + idx * BAY_SPACING;
    const bayPos = new THREE.Vector3(bayX, SHIP_ELEVATION, 0);

    // Floor turntable ring / stencil decal
    const padTex = createBayPadTexture(idx, shipCfg, this._maxAniso);
    const padGeo = new THREE.PlaneGeometry(18, 18);
    padGeo.rotateX(-Math.PI / 2);
    const padMat = new THREE.MeshBasicMaterial({
      map: padTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1
    });
    const padMesh = new THREE.Mesh(padGeo, padMat);
    padMesh.position.set(bayX, 0.02, 0);
    this.root.add(padMesh);

    // Low-profile pedestal ring for grounding visual scale
    const ringGeo = new THREE.RingGeometry(6.8, 7.15, 64);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0xe08a2e,
      emissive: 0x5c3008,
      emissiveIntensity: 0.35,
      roughness: 0.45,
      metalness: 0.5
    });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.position.set(bayX, 0.035, 0);
    this.root.add(ringMesh);

    // Rotating turntable pivot holding the ship model
    const turntable = new THREE.Group();
    turntable.position.copy(bayPos);
    turntable.rotation.y = 0.55;

    const ship = buildSpaceship(shipCfg.id, { mergeMeshes: this.mergeMeshes });
    turntable.add(ship.group);
    this.root.add(turntable);

    this.bays.push({
      id: shipCfg.id,
      index: idx,
      config: shipCfg,
      position: bayPos,
      turntable,
      ship
    });
  }

  /** Synchronous fallback builder. */
  ensureBuilt() {
    if (this.built) return;
    this._buildArenaBase();
    const startX = -((SHIP_ROSTER.length - 1) * BAY_SPACING) * 0.5;
    SHIP_ROSTER.forEach((shipCfg, idx) => this._buildBay(shipCfg, idx, startX));
    this.built = true;
  }

  /**
   * Staged async builder that yields to the browser between the Unreal grid arena and
   * each ship model so the loading screen animates progress smoothly instead of freezing.
   */
  async ensureBuiltAsync(onProgress = null, yieldFrame = null) {
    if (this.built) return;
    const pause = yieldFrame || (() => new Promise((r) => requestAnimationFrame(r)));

    if (!this._arenaBuilt) {
      onProgress?.(22, 'Generating Unreal prototyping grid & studio lighting...');
      await pause();
      this._buildArenaBase();
    }

    const total = SHIP_ROSTER.length;
    const startX = -((total - 1) * BAY_SPACING) * 0.5;
    for (let idx = 0; idx < total; idx++) {
      const shipCfg = SHIP_ROSTER[idx];
      const pct = Math.round(35 + ((idx + 1) / (total + 1)) * 52);
      onProgress?.(pct, `Assembling Bay 0${idx + 1} // ${shipCfg.callsign} (${shipCfg.name})...`);
      await pause();
      this._buildBay(shipCfg, idx, startX);
    }

    this.built = true;
  }

  setVisible(visible) {
    if (visible) this.ensureBuilt();
    this.root.visible = visible;
  }

  /** Apply studio lights vs gothic space lighting visibility inside the showcase. */
  setStudioLightingActive(active) {
    if (!this.built) return;
    if (this.lightsGroup) this.lightsGroup.visible = active;
    if (this.skyDome) this.skyDome.visible = active;
  }

  setShadowsEnabled(enabled) {
    if (this.keyLight) this.keyLight.castShadow = enabled;
  }

  getRotationAngle() {
    // The bays spin in sync. One revolution is enough to reproduce a paused pose.
    return this.bays[0].turntable.rotation.y % (2 * Math.PI);
  }

  setRotationAngle(angleRad) {
    for (const bay of this.bays) {
      bay.turntable.rotation.y = angleRad;
    }
  }

  getBayByShipId(shipId) {
    return this.bays.find((b) => b.id === shipId) || this.bays[0] || null;
  }

  getOverviewPose() {
    return {
      position: new THREE.Vector3(0, 12.0, 35),
      lookAt: new THREE.Vector3(0, SHIP_ELEVATION, 0)
    };
  }

  getShipFocusPose(shipId) {
    const bay = this.getBayByShipId(shipId);
    if (!bay) return this.getOverviewPose();
    return {
      position: new THREE.Vector3(bay.position.x + 8.5, bay.position.y + 3.4, bay.position.z + 11.8),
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

  update(dt, { rotate = true, rotSpeed = 0.38, engines = 'idle', cameraPos = null } = {}) {
    if (!this.built || !this.root.visible) return;

    const throttle = engines === 'boost' ? 1.0 : engines === 'idle' ? 0.24 : 0.0;

    for (const bay of this.bays) {
      if (rotate) {
        bay.turntable.rotation.y += rotSpeed * dt;
      }
      bay.ship.update(dt, throttle);
    }

    if (this.skyDome && cameraPos) {
      this.skyDome.position.copy(cameraPos);
    }
  }
}
