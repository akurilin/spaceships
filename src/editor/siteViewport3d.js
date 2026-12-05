import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { resolveMapAnchors, resolveCelestialWorldPos, resolveSiteWorldAnchor } from '../config/mapSchema.js';
import { DEBRIS_CATALOG } from '../world/debrisCatalog.js';

const DEG = 180 / Math.PI;
const TAU = Math.PI * 2;

export const ENTITY_COLORS = {
  arrival: '#8cf4ff',
  beacon: '#ffd266',
  warpBeacon: '#6ce4ff',
  gate: '#54bcd1',
  derelict: '#e89b5a',
  debris: '#a7b8c6',
  asteroid: '#9b8170',
  cloud: '#e57ab0'
};

const DEBRIS_CATEGORY_BY_ID = new Map(DEBRIS_CATALOG.map((d) => [d.id, d.category]));

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalize3(v, fallback = [0, 0, -1]) {
  const arr = Array.isArray(v) && v.length >= 3 ? v : fallback;
  const l = Math.hypot(arr[0], arr[1], arr[2]) || 1;
  return [arr[0] / l, arr[1] / l, arr[2] / l];
}

function shortDebrisLabel(id) {
  if (!id) return 'debris';
  return id.split('-').slice(0, 2).join(' ');
}

function entityKey(kind, index = null) {
  return index !== null && index !== undefined ? `${kind}:${index}` : kind;
}

/**
 * Deterministic low-poly faceted rock geometry for lightweight editor asteroid proxies.
 * Three distinct silhouettes matching variants 0 (monolith), 1 (jagged ridge), 2 (flat slab).
 */
function createAsteroidProxyGeo(variant) {
  const geo = new THREE.IcosahedronGeometry(1.0, 1);
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  const s = variant * 13.7 + 2.3;
  const ax = variant === 2 ? [1.12, 0.72, 1.05] : variant === 1 ? [0.92, 1.08, 0.96] : [1.0, 1.04, 0.94];
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n =
      0.86 +
      0.16 * Math.sin(v.x * 3.1 + s) * Math.cos(v.y * 2.7 - s * 0.6) +
      0.1 * Math.cos(v.z * 4.3 + s * 1.3);
    pos.setXYZ(i, v.x * n * ax[0], v.y * n * ax[1], v.z * n * ax[2]);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Lightweight primitive proxies for debris categories (normalized to ~1.5 radius to match
 * debrisCatalog's targetRadius = 1.48..1.65 so 1:1 world scale matches the rendered game).
 */
function createDebrisProxyGeos() {
  // Hull: beveled wedge/block
  const hull = new THREE.BoxGeometry(2.2, 1.15, 1.5);
  // Propulsion: flared nozzle cylinder
  const propulsion = new THREE.CylinderGeometry(0.7, 1.35, 2.2, 10);
  // Station: ring/arch torus
  const station = new THREE.TorusGeometry(1.15, 0.34, 6, 14, Math.PI * 1.4);
  // Battlefield: faceted prism/turret block
  const battlefield = new THREE.OctahedronGeometry(1.45, 0);
  return { hull, propulsion, station, battlefield };
}

/**
 * Builds a sleek 2D ground grid on Y = 0 with major/minor lines and X/Z axis highlights.
 */
function createGroundPlaneGroup() {
  const group = new THREE.Group();
  group.name = 'editorGroundPlane';

  // Subtle translucent plane so objects above/below Y=0 remain clearly visible
  const planeGeo = new THREE.PlaneGeometry(5200, 5200);
  planeGeo.rotateX(-Math.PI / 2);
  const planeMat = new THREE.MeshBasicMaterial({
    color: 0x0d1a26,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
    side: THREE.DoubleSide
  });
  const planeMesh = new THREE.Mesh(planeGeo, planeMat);
  planeMesh.renderOrder = -2;
  group.add(planeMesh);

  // Minor grid (50u) + Major grid (250u)
  const extent = 2500;
  const minorStep = 50;
  const majorStep = 250;
  const minorPts = [];
  const majorPts = [];

  for (let i = -extent; i <= extent; i += minorStep) {
    if (i === 0) continue;
    const target = i % majorStep === 0 ? majorPts : minorPts;
    target.push(i, 0, -extent, i, 0, extent);
    target.push(-extent, 0, i, extent, 0, i);
  }

  const minorGeo = new THREE.BufferGeometry();
  minorGeo.setAttribute('position', new THREE.Float32BufferAttribute(minorPts, 3));
  const minorMat = new THREE.LineBasicMaterial({
    color: 0xc8c0b0,
    transparent: true,
    opacity: 0.065,
    depthWrite: false
  });
  group.add(new THREE.LineSegments(minorGeo, minorMat));

  const majorGeo = new THREE.BufferGeometry();
  majorGeo.setAttribute('position', new THREE.Float32BufferAttribute(majorPts, 3));
  const majorMat = new THREE.LineBasicMaterial({
    color: 0xd9d1c1,
    transparent: true,
    opacity: 0.16,
    depthWrite: false
  });
  group.add(new THREE.LineSegments(majorGeo, majorMat));

  // X axis (soft red) and Z axis (soft blue) centerlines on Y=0
  const xGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-extent, 0.15, 0),
    new THREE.Vector3(extent, 0.15, 0)
  ]);
  group.add(
    new THREE.Line(
      xGeo,
      new THREE.LineBasicMaterial({ color: 0xd96055, transparent: true, opacity: 0.45, depthWrite: false })
    )
  );

  const zGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0.15, -extent),
    new THREE.Vector3(0, 0.15, extent)
  ]);
  group.add(
    new THREE.Line(
      zGeo,
      new THREE.LineBasicMaterial({ color: 0x5498d9, transparent: true, opacity: 0.45, depthWrite: false })
    )
  );

  // Origin ring on Y=0
  const origPts = [];
  const origSegs = 32;
  for (let i = 0; i <= origSegs; i++) {
    const a = (i / origSegs) * TAU;
    origPts.push(new THREE.Vector3(Math.cos(a) * 16, 0.2, Math.sin(a) * 16));
  }
  const origGeo = new THREE.BufferGeometry().setFromPoints(origPts);
  group.add(
    new THREE.Line(
      origGeo,
      new THREE.LineBasicMaterial({ color: 0xc9a35f, transparent: true, opacity: 0.55, depthWrite: false })
    )
  );

  return group;
}

/**
 * Lightweight 3D Unreal-style viewport for editing a single Site scenario.
 * Uses simple clay/wireframe primitive proxies (zero heavy shaders, shadows, or post-FX)
 * so editing stays instant and silky smooth while matching 1:1 real world coordinates.
 */
export function createSiteViewport3D({
  container,
  onSelect,
  onTransformInput,
  onTransformCommit,
  onDropAsset,
  onDeleteSelected,
  onDuplicateSelected,
  onHoverCoord,
  onModeChange,
  onSpeedChange
} = {}) {
  // Viewport DOM structure: WebGL canvas + floating labels layer + orientation triad canvas
  const wrap = document.createElement('div');
  wrap.className = 'le-3d-wrap';
  wrap.innerHTML = `
    <canvas class="le-3d-canvas" data-le3d-canvas></canvas>
    <div class="le-3d-labels" data-le3d-labels></div>
    <canvas class="le-3d-triad" width="84" height="84" data-le3d-triad title="Axis Orientation (X Red · Y Green · Z Blue)"></canvas>
  `;
  container.appendChild(wrap);

  const canvas = wrap.querySelector('[data-le3d-canvas]');
  const labelsLayer = wrap.querySelector('[data-le3d-labels]');
  const triadCanvas = wrap.querySelector('[data-le3d-triad]');
  const triadCtx = triadCanvas.getContext('2d');

  // Lightweight Three.js renderer (no shadows, no bloom, no cubemaps!)
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: 'default'
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x090f17, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(54, 16 / 9, 1, 40000);

  // Clean lightweight studio-clay lighting (sunDir synced with map!)
  const hemiLight = new THREE.HemisphereLight(0xd4e8f7, 0x1a2432, 0.92);
  scene.add(hemiLight);
  const sunLight = new THREE.DirectionalLight(0xfff1d6, 1.2);
  sunLight.position.set(-400, 300, -500);
  scene.add(sunLight);
  const fillLight = new THREE.DirectionalLight(0x5fa2cc, 0.48);
  fillLight.position.set(450, -220, 420);
  scene.add(fillLight);

  // Ground plane Y = 0 & site boundary circle
  const groundGroup = createGroundPlaneGroup();
  scene.add(groundGroup);

  const siteRingMat = new THREE.LineDashedMaterial({
    color: 0xc9a35f,
    transparent: true,
    opacity: 0.42,
    dashSize: 28,
    gapSize: 18,
    depthWrite: false
  });
  let siteRingLine = null;

  // Directional Sun & Host Planet indicator arrows floating at site rim
  const compassGroup = new THREE.Group();
  scene.add(compassGroup);

  // Entity root + elevation stems group
  const entitiesGroup = new THREE.Group();
  scene.add(entitiesGroup);
  const stemsGroup = new THREE.Group();
  scene.add(stemsGroup);

  // Drag-and-drop ghost preview on Y=0 plane
  const dropGhostGroup = new THREE.Group();
  dropGhostGroup.visible = false;
  const dropRing = new THREE.Mesh(
    new THREE.RingGeometry(18, 22, 32),
    new THREE.MeshBasicMaterial({
      color: 0x8cf4ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
      depthWrite: false
    })
  );
  dropRing.rotation.x = -Math.PI / 2;
  dropRing.position.y = 0.5;
  const dropBox = new THREE.Mesh(
    new THREE.BoxGeometry(36, 36, 36),
    new THREE.MeshBasicMaterial({ color: 0x8cf4ff, wireframe: true, transparent: true, opacity: 0.75 })
  );
  dropBox.position.y = 18;
  dropGhostGroup.add(dropRing, dropBox);
  scene.add(dropGhostGroup);

  // Shared cached geometries & materials (ultra-low memory & instant rebuilds)
  const shared = {
    asteroidGeos: [createAsteroidProxyGeo(0), createAsteroidProxyGeo(1), createAsteroidProxyGeo(2)],
    debrisGeos: createDebrisProxyGeos(),
    unitBoxGeo: new THREE.BoxGeometry(2, 2, 2),
    unitBoxEdges: new THREE.EdgesGeometry(new THREE.BoxGeometry(2, 2, 2)),
    beaconCoreGeo: new THREE.OctahedronGeometry(10, 0),
    beaconRingGeo: new THREE.TorusGeometry(19, 0.75, 6, 24),
    cloudAnchorGeo: new THREE.SphereGeometry(14, 12, 10),
    arrivalConeGeo: new THREE.ConeGeometry(10, 28, 4),
    shipConeGeo: new THREE.ConeGeometry(7, 20, 4),
    stemDotGeo: new THREE.RingGeometry(3.2, 5.2, 14),
    // Derelict proxy sub-geometries (matches createHyperDerelictStation local Y: -95..+128)
    derelictSpineGeo: new THREE.CylinderGeometry(17.5, 16, 170, 12),
    derelictBellGeo: new THREE.CylinderGeometry(44, 17, 52, 14),
    derelictCollarGeo: new THREE.TorusGeometry(27.5, 3.0, 6, 16),
    // Gate proxy sub-geometries (unit radius, scaled by r)
    gateRingGeo: new THREE.TorusGeometry(1.0, 0.095, 8, 36, Math.PI * 1.58),
    gateInnerGeo: new THREE.TorusGeometry(0.92, 0.03, 6, 36, TAU),
    gateClampGeo: new THREE.BoxGeometry(0.18, 0.14, 0.24)
  };
  shared.arrivalConeGeo.rotateX(-Math.PI / 2);
  shared.shipConeGeo.rotateX(-Math.PI / 2);
  shared.stemDotGeo.rotateX(-Math.PI / 2);

  // TransformControls (3-axis Unreal/Blender gizmo!)
  const transformControls = new TransformControls(camera, canvas);
  transformControls.setMode('translate');
  transformControls.setSpace('world');
  transformControls.setSize(0.95);
  const gizmoHelper = transformControls.getHelper();
  scene.add(gizmoHelper);

  // ======================== STATE ========================
  let active = false;
  let peeking = false;
  let showLabels = true;
  let showGrid = true;
  let snapEnabled = false;
  let gizmoMode = 'translate'; // 'translate' | 'rotate' | 'scale'
  let gizmoSpace = 'world'; // 'world' | 'local'

  let currentMap = null;
  let currentSite = null;
  let currentSelection = null;
  let currentShipLocalPose = null;

  // Map from entityKey -> { key, kind, index, entity, root, pickTargets, mats, stemLine, stemDot, labelEl, labelText, color }
  const entryMap = new Map();
  let pickableMeshes = [];
  let cloudHandleMeshes = [];
  let shipMarkerGroup = null;

  // Unreal-style Camera State
  const camState = {
    pos: new THREE.Vector3(240, 260, 220),
    yaw: 0.45, // radians: 0 looks toward -Z
    pitch: -0.52, // radians: negative looks down
    pivot: new THREE.Vector3(0, 0, -180),
    flySpeed: 320, // u/s
    // Smooth animation target for Fit / Focus / View Presets
    anim: null
  };

  // Pointer & keyboard interaction state
  let gizmoDragging = false;
  let pointerMode = null; // null | 'flyLook' | 'orbit' | 'pan' | 'pendingSelect'
  let pointerStart = { x: 0, y: 0, lastX: 0, lastY: 0, moved: false };
  let activePointerId = null;
  const keysDown = new Set();
  let rmbHeld = false;

  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const _vA = new THREE.Vector3();
  const _vB = new THREE.Vector3();
  const _vC = new THREE.Vector3();
  const _fwd = new THREE.Vector3();
  const _right = new THREE.Vector3();
  const _up = new THREE.Vector3();
  const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const _proj = new THREE.Vector3();

  // ======================== CAMERA HELPERS ========================
  function applyCameraPose() {
    camState.pitch = clamp(camState.pitch, -1.53, 1.53);
    camera.position.copy(camState.pos);
    _euler.set(camState.pitch, camState.yaw, 0, 'YXZ');
    camera.quaternion.setFromEuler(_euler);
    camera.updateMatrixWorld();
  }

  function getCameraBasis(outFwd, outRight, outUp) {
    _euler.set(camState.pitch, camState.yaw, 0, 'YXZ');
    outFwd.set(0, 0, -1).applyEuler(_euler).normalize();
    outRight.set(1, 0, 0).applyEuler(_euler).normalize();
    outUp.set(0, 1, 0).applyEuler(_euler).normalize();
  }

  function syncPivotInFront(dist = null) {
    getCameraBasis(_fwd, _right, _up);
    const d = dist ?? clamp(camState.pos.distanceTo(camState.pivot), 60, 1800);
    camState.pivot.copy(camState.pos).addScaledVector(_fwd, d);
  }

  function lookAtPoint(pos, target) {
    camState.pos.copy(pos);
    camState.pivot.copy(target);
    _vA.subVectors(target, pos);
    const len = _vA.length() || 1;
    camState.pitch = clamp(Math.asin(clamp(_vA.y / len, -1, 1)), -1.53, 1.53);
    camState.yaw = Math.atan2(-_vA.x, -_vA.z);
    applyCameraPose();
  }

  function animateCameraTo(targetPos, targetPivot, duration = 0.28) {
    _vA.subVectors(targetPivot, targetPos);
    const len = _vA.length() || 1;
    const dstPitch = clamp(Math.asin(clamp(_vA.y / len, -1, 1)), -1.53, 1.53);
    let dstYaw = Math.atan2(-_vA.x, -_vA.z);
    // Shortest angular path for yaw
    let dy = dstYaw - camState.yaw;
    while (dy > Math.PI) dy -= TAU;
    while (dy < -Math.PI) dy += TAU;
    dstYaw = camState.yaw + dy;

    camState.anim = {
      t: 0,
      duration,
      startPos: camState.pos.clone(),
      endPos: targetPos.clone(),
      startPivot: camState.pivot.clone(),
      endPivot: targetPivot.clone(),
      startYaw: camState.yaw,
      endYaw: dstYaw,
      startPitch: camState.pitch,
      endPitch: dstPitch
    };
  }

  function computeSiteBounds(site) {
    const box = new THREE.Box3();
    let count = 0;
    const addPt = (p, pad = 25) => {
      if (!p) return;
      box.expandByPoint(_vA.set(p[0] - pad, p[1] - pad, p[2] - pad));
      box.expandByPoint(_vA.set(p[0] + pad, p[1] + pad, p[2] + pad));
      count++;
    };
    if (site?.arrival?.pos) addPt(site.arrival.pos, 35);
    for (const a of site?.heroAsteroids || []) {
      const r = Array.isArray(a.scale) ? Math.max(...a.scale) : a.scale ?? 42;
      addPt(a.pos, r);
    }
    for (const d of site?.derelicts || []) addPt(d.pos, 110 * (d.scale ?? 1.1));
    for (const g of site?.gates || []) addPt(g.pos, (g.r ?? 46) * 1.2);
    for (const h of site?.heroDebris || []) {
      const r = Array.isArray(h.scale) ? Math.max(...h.scale) : h.scale ?? 18;
      addPt(h.pos, r * 1.6);
    }
    for (const b of site?.beacons || []) addPt(b.pos, 30);
    // Include cloud centers (not giant 6000u cloud halfSizes so framing stays focused on props)
    for (const c of site?.volumetricClouds || []) addPt(c.center, 80);

    if (count === 0) {
      return { center: new THREE.Vector3(0, 0, -180), radius: 280 };
    }
    const center = new THREE.Vector3();
    const sphere = new THREE.Sphere();
    box.getCenter(center);
    box.getBoundingSphere(sphere);
    return { center, radius: clamp(sphere.radius, 120, 2400) };
  }

  function fitSiteView(instant = false) {
    const { center, radius } = computeSiteBounds(currentSite);
    const dist = radius * 1.75;
    // Dramatic 3/4 Unreal perspective angle looking across the site from behind arrival (+Z, elevated +Y)
    const offset = new THREE.Vector3(dist * 0.42, dist * 0.56, dist * 0.82);
    const targetPos = center.clone().add(offset);
    if (instant) {
      camState.anim = null;
      lookAtPoint(targetPos, center);
    } else {
      animateCameraTo(targetPos, center, 0.32);
    }
  }

  function focusSelected() {
    if (!currentSelection) {
      fitSiteView(false);
      return;
    }
    const key = entityKey(currentSelection.kind, currentSelection.index);
    const entry = entryMap.get(key);
    if (!entry) {
      fitSiteView(false);
      return;
    }
    const center = entry.root.position.clone();
    const r = entry.focusRadius || 85;
    getCameraBasis(_fwd, _right, _up);
    const dist = clamp(r * 2.8, 90, 950);
    const targetPos = center.clone().addScaledVector(_fwd, -dist);
    animateCameraTo(targetPos, center, 0.25);
  }

  function setCameraPreset(preset) {
    const { center, radius } = computeSiteBounds(currentSite);
    const pivot = currentSelection
      ? entryMap.get(entityKey(currentSelection.kind, currentSelection.index))?.root.position.clone() || center
      : center;
    const dist = currentSelection ? clamp((entryMap.get(entityKey(currentSelection.kind, currentSelection.index))?.focusRadius || 90) * 3.2, 160, 1200) : radius * 1.85;

    if (preset === 'top') {
      animateCameraTo(pivot.clone().add(new THREE.Vector3(0, dist * 1.25, 0.5)), pivot, 0.28);
    } else if (preset === 'front') {
      animateCameraTo(pivot.clone().add(new THREE.Vector3(0, dist * 0.06, dist)), pivot, 0.28);
    } else if (preset === 'side') {
      animateCameraTo(pivot.clone().add(new THREE.Vector3(dist, dist * 0.08, 0)), pivot, 0.28);
    } else {
      // 'persp'
      animateCameraTo(pivot.clone().add(new THREE.Vector3(dist * 0.42, dist * 0.56, dist * 0.82)), pivot, 0.28);
    }
  }

  function getPlacementPointOnGround(clientX = null, clientY = null) {
    if (clientX !== null && clientY !== null) {
      const rect = canvas.getBoundingClientRect();
      pointerNdc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(pointerNdc, camera);
    } else {
      pointerNdc.set(0, 0);
      raycaster.setFromCamera(pointerNdc, camera);
    }

    const hit = new THREE.Vector3();
    const ok = raycaster.ray.intersectPlane(groundPlane, hit);
    if (ok && hit.distanceTo(camera.position) < 4800) {
      return [Math.round(hit.x), 0, Math.round(hit.z)];
    }
    // Fallback if looking up above horizon: place 240u in front of camera
    const fallback = camera.position.clone().addScaledVector(raycaster.ray.direction, 240);
    return [Math.round(fallback.x), Math.round(fallback.y), Math.round(fallback.z)];
  }

  // ======================== PROXY MESH BUILDERS ========================
  function makeClayMat(hex, { opacity = 1, transparent = false, emissive = 0x000000, emissiveIntensity = 0 } = {}) {
    return new THREE.MeshLambertMaterial({
      color: new THREE.Color(hex),
      flatShading: true,
      transparent,
      opacity,
      emissive: new THREE.Color(emissive),
      emissiveIntensity
    });
  }

  function addWireOverlay(geo, colorHex, opacity = 0.28) {
    const wire = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        color: colorHex,
        wireframe: true,
        transparent: true,
        opacity,
        depthWrite: false
      })
    );
    wire.scale.setScalar(1.008);
    wire.raycast = () => {}; // Never intercept raycasts
    return wire;
  }

  function buildEntityProxy(kind, entity, index) {
    const root = new THREE.Group();
    const pickTargets = [];
    const mats = [];
    let labelText = '';
    let color = ENTITY_COLORS[kind] || '#ffffff';
    let focusRadius = 60;
    let isCloud = false;

    if (kind === 'asteroid') {
      const variant = (entity.variant ?? 0) % 3;
      const geo = shared.asteroidGeos[variant];
      const mat = makeClayMat(ENTITY_COLORS.asteroid);
      mats.push(mat);
      const mesh = new THREE.Mesh(geo, mat);
      root.add(mesh);
      root.add(addWireOverlay(geo, 0xd9c2b2, 0.22));
      pickTargets.push(mesh);

      const sc = Array.isArray(entity.scale)
        ? entity.scale
        : [entity.scale ?? 42, entity.scale ?? 42, entity.scale ?? 42];
      root.position.set(...(entity.pos || [0, 0, 0]));
      root.rotation.set(...(entity.rot || [0, 0, 0]));
      root.scale.set(sc[0], sc[1], sc[2]);
      labelText = `AST-${index + 1}`;
      focusRadius = Math.max(sc[0], sc[1], sc[2]) * 1.4;
    } else if (kind === 'derelict') {
      const matHull = makeClayMat(ENTITY_COLORS.derelict);
      const matBell = makeClayMat('#c9773c');
      const matCollar = makeClayMat('#f2c08d');
      mats.push(matHull, matBell, matCollar);

      const spine = new THREE.Mesh(shared.derelictSpineGeo, matHull);
      spine.position.y = -10;
      const bell = new THREE.Mesh(shared.derelictBellGeo, matBell);
      bell.position.y = 102;
      root.add(spine, bell);
      pickTargets.push(spine, bell);

      for (const yPos of [-42, 10, 52]) {
        const collar = new THREE.Mesh(shared.derelictCollarGeo, matCollar);
        collar.rotation.x = Math.PI / 2;
        collar.position.y = yPos;
        root.add(collar);
        pickTargets.push(collar);
      }

      const s = entity.scale ?? 1.1;
      root.position.set(...(entity.pos || [0, 0, 0]));
      root.rotation.set(...(entity.rot || [0, 0, 0]));
      root.scale.setScalar(s);
      labelText = entity.name || `DERELICT ${index + 1}`;
      focusRadius = 135 * s;
    } else if (kind === 'gate') {
      const mat = makeClayMat(ENTITY_COLORS.gate);
      const matAccent = makeClayMat('#8cf4ff', { emissive: 0x359ab0, emissiveIntensity: 0.45 });
      mats.push(mat, matAccent);

      const ring = new THREE.Mesh(shared.gateRingGeo, mat);
      const inner = new THREE.Mesh(shared.gateInnerGeo, matAccent);
      root.add(ring, inner);
      pickTargets.push(ring, inner);

      // 4 clamp blocks around ring
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 1.45 + 0.15;
        const clampMesh = new THREE.Mesh(shared.gateClampGeo, mat);
        clampMesh.position.set(Math.cos(a) * 1.04, Math.sin(a) * 1.04, 0);
        clampMesh.rotation.z = a;
        root.add(clampMesh);
        pickTargets.push(clampMesh);
      }

      // Sightline direction arrow pointing through gate along local -Z
      const arrow = new THREE.ArrowHelper(
        new THREE.Vector3(0, 0, -1),
        new THREE.Vector3(0, 0, 0.35),
        1.75,
        0x8cf4ff,
        0.34,
        0.18
      );
      root.add(arrow);

      const r = entity.r ?? 46;
      root.position.set(...(entity.pos || [0, 0, 0]));
      root.rotation.set(...(entity.rot || [0, 0, 0]));
      root.scale.setScalar(r);
      labelText = entity.name || `RING GATE ${index + 1}`;
      focusRadius = r * 1.65;
    } else if (kind === 'debris') {
      const cat = DEBRIS_CATEGORY_BY_ID.get(entity.id) || 'hull';
      const geo = shared.debrisGeos[cat] || shared.debrisGeos.hull;
      const mat = makeClayMat(ENTITY_COLORS.debris);
      mats.push(mat);
      const mesh = new THREE.Mesh(geo, mat);
      root.add(mesh);
      root.add(addWireOverlay(geo, 0xd8e8f5, 0.3));
      pickTargets.push(mesh);

      root.position.set(...(entity.pos || [0, 0, 0]));
      root.rotation.set(...(entity.rot || [0, 0, 0]));
      if (Array.isArray(entity.scale)) {
        root.scale.set(...entity.scale);
        focusRadius = Math.max(...entity.scale) * 2.1;
      } else {
        const s = entity.scale ?? 18;
        root.scale.setScalar(s);
        focusRadius = s * 2.1;
      }
      labelText = shortDebrisLabel(entity.id);
    } else if (kind === 'beacon') {
      const isWarp = entity.kind === 'warp';
      const disabled = entity.enabled === false;
      color = entity.color || (isWarp ? ENTITY_COLORS.warpBeacon : ENTITY_COLORS.beacon);
      const mat = makeClayMat(color, {
        emissive: color,
        emissiveIntensity: disabled ? 0.1 : 0.65,
        transparent: disabled,
        opacity: disabled ? 0.42 : 1
      });
      mats.push(mat);
      const core = new THREE.Mesh(shared.beaconCoreGeo, mat);
      const ring = new THREE.Mesh(shared.beaconRingGeo, mat);
      ring.rotation.x = Math.PI / 2;
      root.add(core, ring);
      pickTargets.push(core, ring);

      root.position.set(...(entity.pos || [0, 0, 0]));
      labelText = `${isWarp ? '◈' : '★'} ${entity.name || 'BEACON'}${disabled ? ' (OFF)' : ''}`;
      focusRadius = 55;
    } else if (kind === 'cloud') {
      isCloud = true;
      const hs = entity.halfSize || [2000, 1000, 2000];
      const boxMat = new THREE.MeshBasicMaterial({
        color: ENTITY_COLORS.cloud,
        transparent: true,
        opacity: 0.08,
        depthWrite: false,
        side: THREE.DoubleSide
      });
      const edgesMat = new THREE.LineBasicMaterial({
        color: ENTITY_COLORS.cloud,
        transparent: true,
        opacity: 0.55
      });
      const anchorMat = makeClayMat(ENTITY_COLORS.cloud, {
        emissive: ENTITY_COLORS.cloud,
        emissiveIntensity: 0.45
      });
      mats.push(anchorMat);

      const volGroup = new THREE.Group();
      const boxMesh = new THREE.Mesh(shared.unitBoxGeo, boxMat);
      boxMesh.raycast = () => {}; // Don't block clicks on objects inside the cloud!
      const boxWire = new THREE.LineSegments(shared.unitBoxEdges, edgesMat);
      boxWire.raycast = () => {};
      volGroup.add(boxMesh, boxWire);
      volGroup.scale.set(hs[0], hs[1], hs[2]);
      volGroup.name = 'cloudVolume';
      root.add(volGroup);

      // Clickable center handle sphere
      const handle = new THREE.Mesh(shared.cloudAnchorGeo, anchorMat);
      handle.name = 'cloudHandle';
      root.add(handle);
      pickTargets.push(handle);

      root.position.set(...(entity.center || [0, 0, 0]));
      root.rotation.y = entity.yaw || 0;
      labelText = `CLOUD (${entity.technique || 'cloudflight'})`;
      focusRadius = clamp(Math.max(hs[0], hs[2]) * 0.45, 180, 900);
    } else if (kind === 'arrival') {
      const mat = makeClayMat(ENTITY_COLORS.arrival, {
        emissive: ENTITY_COLORS.arrival,
        emissiveIntensity: 0.5
      });
      mats.push(mat);
      const cone = new THREE.Mesh(shared.arrivalConeGeo, mat);
      root.add(cone);
      pickTargets.push(cone);

      const sightArrow = new THREE.ArrowHelper(
        new THREE.Vector3(0, 0, -1),
        new THREE.Vector3(0, 0, -14),
        68,
        0x8cf4ff,
        14,
        7
      );
      root.add(sightArrow);

      root.position.set(...(entity.pos || [0, 0, 0]));
      root.rotation.order = 'YXZ';
      root.rotation.set(entity.pitch || 0, entity.yaw || 0, 0);
      labelText = 'ARRIVAL';
      focusRadius = 75;
    }

    const key = entityKey(kind, index);
    root.userData = { key, kind, index };
    for (const m of pickTargets) {
      m.userData = { key, kind, index };
    }

    // Elevation drop-line stem to Y=0 plane
    const stemGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(root.position.x, root.position.y, root.position.z),
      new THREE.Vector3(root.position.x, 0, root.position.z)
    ]);
    const stemMat = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: 0.36,
      depthWrite: false
    });
    const stemLine = new THREE.Line(stemGeo, stemMat);
    const stemDot = new THREE.Mesh(
      shared.stemDotGeo,
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.48,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    stemDot.position.set(root.position.x, 0.25, root.position.z);
    const hasHeight = Math.abs(root.position.y) > 1.5;
    stemLine.visible = hasHeight && showGrid;
    stemDot.visible = showGrid;

    // Projected HTML label
    const labelEl = document.createElement('div');
    labelEl.className = `le-3d-label is-${kind}`;
    labelEl.style.setProperty('--lbl-color', color);
    labelEl.textContent = labelText;
    labelsLayer.appendChild(labelEl);

    return {
      key,
      kind,
      index,
      entity,
      root,
      pickTargets,
      mats,
      stemLine,
      stemDot,
      labelEl,
      labelText,
      color,
      focusRadius,
      isCloud
    };
  }

  function updateStem(entry) {
    const p = entry.root.position;
    const attr = entry.stemLine.geometry.attributes.position;
    attr.setXYZ(0, p.x, p.y, p.z);
    attr.setXYZ(1, p.x, 0, p.z);
    attr.needsUpdate = true;
    entry.stemDot.position.set(p.x, 0.25, p.z);
    entry.stemLine.visible = showGrid && Math.abs(p.y) > 1.5;
    entry.stemDot.visible = showGrid;
  }

  function clearSceneEntities() {
    transformControls.detach();
    for (const entry of entryMap.values()) {
      for (const m of entry.mats) m.dispose();
      entry.stemLine.geometry.dispose();
      entry.stemLine.material.dispose();
      entry.stemDot.material.dispose();
      entry.labelEl.remove();
    }
    entryMap.clear();
    entitiesGroup.clear();
    stemsGroup.clear();
    pickableMeshes = [];
    cloudHandleMeshes = [];
    shipMarkerGroup = null;
  }

  function rebuildCompass(map, site) {
    compassGroup.clear();
    if (!map || !site) return;

    const r = Math.min(site.radius ?? 1000, 1200);
    const sunDir = normalize3(map.sky?.sunDir || [-0.58, 0.24, -0.78]);
    sunLight.position.set(sunDir[0] * 800, sunDir[1] * 800, sunDir[2] * 800);

    // Sun direction arrow hovering above origin rim
    const sunArrow = new THREE.ArrowHelper(
      new THREE.Vector3(sunDir[0], sunDir[1], sunDir[2]),
      new THREE.Vector3(0, 6, 0),
      Math.min(180, r * 0.25),
      0xffe192,
      24,
      12
    );
    compassGroup.add(sunArrow);

    // Host planet direction arrow
    const resolved = resolveMapAnchors(map);
    const siteAnchor = resolveSiteWorldAnchor(site, resolved.celestialsById);
    const hostCel =
      site.anchor?.type === 'celestial'
        ? resolved.celestialsById.get(site.anchor.celestialId)
        : resolved.celestials[0]?.spec;
    if (hostCel) {
      const cPos = resolveCelestialWorldPos(hostCel);
      const toP = new THREE.Vector3(cPos[0] - siteAnchor[0], cPos[1] - siteAnchor[1], cPos[2] - siteAnchor[2]);
      if (toP.length() > 1) {
        toP.normalize();
        const planetArrow = new THREE.ArrowHelper(
          toP,
          new THREE.Vector3(0, 6, 0),
          Math.min(150, r * 0.21),
          0x7ac8e6,
          20,
          10
        );
        compassGroup.add(planetArrow);
      }
    }
  }

  function rebuildSiteRing(site) {
    if (siteRingLine) {
      scene.remove(siteRingLine);
      siteRingLine.geometry.dispose();
      siteRingLine = null;
    }
    const r = site?.radius ?? 1000;
    const pts = [];
    const segs = 96;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * TAU;
      pts.push(new THREE.Vector3(Math.cos(a) * r, 0.3, Math.sin(a) * r));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    siteRingLine = new THREE.Line(geo, siteRingMat);
    siteRingLine.computeLineDistances();
    siteRingLine.visible = showGrid;
    scene.add(siteRingLine);
  }

  function syncScene(map, site, selection, shipLocalPose = null) {
    currentMap = map;
    currentSite = site;
    currentSelection = selection;
    currentShipLocalPose = shipLocalPose;

    clearSceneEntities();
    if (!map || !site) return;

    rebuildSiteRing(site);
    rebuildCompass(map, site);

    const add = (kind, entity, index = null) => {
      const entry = buildEntityProxy(kind, entity, index);
      entryMap.set(entry.key, entry);
      entitiesGroup.add(entry.root);
      stemsGroup.add(entry.stemLine, entry.stemDot);
      if (entry.isCloud) {
        cloudHandleMeshes.push(...entry.pickTargets);
      } else {
        pickableMeshes.push(...entry.pickTargets);
      }
    };

    (site.volumetricClouds || []).forEach((c, i) => add('cloud', c, i));
    (site.heroAsteroids || []).forEach((a, i) => add('asteroid', a, i));
    (site.derelicts || []).forEach((d, i) => add('derelict', d, i));
    (site.gates || []).forEach((g, i) => add('gate', g, i));
    (site.heroDebris || []).forEach((h, i) => add('debris', h, i));
    (site.beacons || []).forEach((b, i) => add('beacon', b, i));
    if (site.arrival?.pos) add('arrival', site.arrival, null);

    // Live Player Ship marker (if near site)
    if (shipLocalPose && Math.hypot(shipLocalPose.pos[0], shipLocalPose.pos[2]) < 15000) {
      shipMarkerGroup = new THREE.Group();
      const sMat = makeClayMat('#7dffb3', { emissive: '#34c977', emissiveIntensity: 0.6 });
      const cone = new THREE.Mesh(shared.shipConeGeo, sMat);
      shipMarkerGroup.add(cone);
      shipMarkerGroup.position.set(...shipLocalPose.pos);
      const fwd = new THREE.Vector3(...shipLocalPose.forward).normalize();
      shipMarkerGroup.lookAt(shipMarkerGroup.position.clone().add(fwd));
      entitiesGroup.add(shipMarkerGroup);
    }

    applySelectionVisuals(selection);
  }

  function applySelectionVisuals(selection) {
    currentSelection = selection;
    const selKey = selection ? entityKey(selection.kind, selection.index) : null;

    for (const entry of entryMap.values()) {
      const isSel = entry.key === selKey;
      entry.labelEl.classList.toggle('is-selected', isSel);
      for (const m of entry.mats) {
        if (m.emissive) {
          if (entry.kind === 'beacon' || entry.kind === 'arrival' || entry.kind === 'cloud') {
            m.emissiveIntensity = isSel ? 0.95 : entry.kind === 'beacon' && entry.entity.enabled === false ? 0.1 : 0.5;
          } else {
            m.emissive.setHex(isSel ? 0x5c4a26 : 0x000000);
            m.emissiveIntensity = isSel ? 0.75 : 0;
          }
        }
      }
      entry.stemLine.material.opacity = isSel ? 0.88 : 0.34;
    }

    if (selKey && entryMap.has(selKey)) {
      const entry = entryMap.get(selKey);
      // Validate gizmo mode against entity capabilities
      let effectiveMode = gizmoMode;
      if (effectiveMode === 'rotate' && (entry.kind === 'beacon' || entry.kind === 'cloud')) {
        effectiveMode = 'translate';
      }
      if (effectiveMode === 'scale' && (entry.kind === 'beacon' || entry.kind === 'arrival')) {
        effectiveMode = 'translate';
      }
      transformControls.setMode(effectiveMode);
      transformControls.attach(entry.root);
    } else {
      transformControls.detach();
    }
  }

  /** Fast live transform sync when right-panel inspector inputs change (no full scene rebuild!). */
  function syncEntityFromData(selection) {
    if (!selection) return;
    const key = entityKey(selection.kind, selection.index);
    const entry = entryMap.get(key);
    if (!entry) return;
    const e = entry.entity;

    if (e.pos) entry.root.position.set(e.pos[0], e.pos[1], e.pos[2]);
    else if (e.center) entry.root.position.set(e.center[0], e.center[1], e.center[2]);

    if (entry.kind === 'arrival') {
      entry.root.rotation.order = 'YXZ';
      entry.root.rotation.set(e.pitch || 0, e.yaw || 0, 0);
    } else if (entry.kind === 'cloud') {
      entry.root.rotation.y = e.yaw || 0;
      const vol = entry.root.getObjectByName('cloudVolume');
      if (vol && e.halfSize) vol.scale.set(e.halfSize[0], e.halfSize[1], e.halfSize[2]);
    } else if (e.rot) {
      entry.root.rotation.set(e.rot[0], e.rot[1], e.rot[2]);
    }

    if (entry.kind === 'gate') {
      entry.root.scale.setScalar(e.r ?? 46);
    } else if (entry.kind === 'derelict') {
      entry.root.scale.setScalar(e.scale ?? 1.1);
    } else if (entry.kind === 'asteroid') {
      const sc = Array.isArray(e.scale) ? e.scale : [e.scale ?? 42, e.scale ?? 42, e.scale ?? 42];
      entry.root.scale.set(sc[0], sc[1], sc[2]);
    } else if (entry.kind === 'debris') {
      if (Array.isArray(e.scale)) entry.root.scale.set(...e.scale);
      else entry.root.scale.setScalar(e.scale ?? 18);
    }

    updateStem(entry);
  }

  // ======================== TRANSFORM GIZMO EVENTS ========================
  let scaleStartHalfSize = null;

  transformControls.addEventListener('dragging-changed', (e) => {
    gizmoDragging = Boolean(e.value);
    if (gizmoDragging) {
      camState.anim = null;
      const selEntry = currentSelection ? entryMap.get(entityKey(currentSelection.kind, currentSelection.index)) : null;
      if (selEntry?.kind === 'cloud') {
        scaleStartHalfSize = [...(selEntry.entity.halfSize || [2000, 1000, 2000])];
      }
    } else {
      scaleStartHalfSize = null;
      if (currentSelection) {
        const entry = entryMap.get(entityKey(currentSelection.kind, currentSelection.index));
        if (entry?.kind === 'cloud') {
          // Reset root scale back to 1 after baking into halfSize
          entry.root.scale.set(1, 1, 1);
          const vol = entry.root.getObjectByName('cloudVolume');
          if (vol && entry.entity.halfSize) vol.scale.set(...entry.entity.halfSize);
        }
        onTransformCommit?.(currentSelection);
      }
    }
  });

  transformControls.addEventListener('objectChange', () => {
    if (!currentSelection) return;
    const key = entityKey(currentSelection.kind, currentSelection.index);
    const entry = entryMap.get(key);
    if (!entry) return;
    const e = entry.entity;
    const mode = transformControls.mode;

    if (mode === 'translate') {
      const p = entry.root.position;
      const target = e.pos || e.center;
      if (target) {
        target[0] = Math.round(p.x * 10) / 10;
        target[1] = Math.round(p.y * 10) / 10;
        target[2] = Math.round(p.z * 10) / 10;
      }
      updateStem(entry);
      onHoverCoord?.(target);
    } else if (mode === 'rotate') {
      if (entry.kind === 'arrival') {
        const eu = new THREE.Euler().setFromQuaternion(entry.root.quaternion, 'YXZ');
        e.yaw = Math.round(eu.y * 1000) / 1000;
        e.pitch = clamp(Math.round(eu.x * 1000) / 1000, -1.2, 1.2);
      } else if (entry.kind !== 'beacon' && entry.kind !== 'cloud') {
        const r = entry.root.rotation;
        e.rot = [
          Math.round(r.x * 1000) / 1000,
          Math.round(r.y * 1000) / 1000,
          Math.round(r.z * 1000) / 1000
        ];
      }
    } else if (mode === 'scale') {
      const s = entry.root.scale;
      if (entry.kind === 'asteroid') {
        e.scale = [
          Math.max(4, Math.round(Math.abs(s.x))),
          Math.max(4, Math.round(Math.abs(s.y))),
          Math.max(4, Math.round(Math.abs(s.z)))
        ];
      } else if (entry.kind === 'gate') {
        const avg = clamp(Math.round((Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3), 20, 120);
        e.r = avg;
        entry.root.scale.setScalar(avg);
      } else if (entry.kind === 'derelict') {
        const avg = clamp((Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3, 0.4, 3.0);
        e.scale = Math.round(avg * 100) / 100;
        entry.root.scale.setScalar(e.scale);
      } else if (entry.kind === 'debris') {
        const avg = clamp(Math.round((Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3), 4, 80);
        e.scale = avg;
        entry.root.scale.setScalar(avg);
      } else if (entry.kind === 'cloud' && scaleStartHalfSize) {
        e.halfSize = [
          Math.max(300, Math.round(scaleStartHalfSize[0] * Math.abs(s.x))),
          Math.max(300, Math.round(scaleStartHalfSize[1] * Math.abs(s.y))),
          Math.max(300, Math.round(scaleStartHalfSize[2] * Math.abs(s.z)))
        ];
      }
    }

    onTransformInput?.(currentSelection);
  });

  // ======================== POINTER NAVIGATION & PICKING ========================
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  function pickAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    pointerNdc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointerNdc, camera);
    // Prioritize solid props over cloud center handles
    let hits = raycaster.intersectObjects(pickableMeshes, false);
    if (!hits.length) {
      hits = raycaster.intersectObjects(cloudHandleMeshes, false);
    }
    if (!hits.length) return null;
    const ud = hits[0].object.userData;
    if (!ud?.kind) return null;
    return ud.index !== null && ud.index !== undefined ? { kind: ud.kind, index: ud.index } : { kind: ud.kind };
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (!active) return;
    // If TransformControls is grabbing a gizmo handle, leave pointer to it!
    if (gizmoDragging || transformControls.axis !== null) return;

    camState.anim = null;
    pointerStart = { x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false };
    activePointerId = e.pointerId;

    if (e.button === 2) {
      // Unreal RMB Free-Look + WASD/QE Fly!
      rmbHeld = true;
      pointerMode = 'flyLook';
      canvas.classList.add('is-flying');
      canvas.setPointerCapture(e.pointerId);
    } else if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
      // Middle-click or Shift+LMB Pan
      pointerMode = 'pan';
      canvas.classList.add('is-panning');
      canvas.setPointerCapture(e.pointerId);
    } else if (e.button === 0 && e.altKey) {
      // Alt+LMB Orbit (Unreal / Maya standard)
      pointerMode = 'orbit';
      canvas.classList.add('is-orbiting');
      canvas.setPointerCapture(e.pointerId);
    } else if (e.button === 0) {
      // LMB: short click = select/deselect; drag = smooth orbit (great for Mac trackpads!)
      pointerMode = 'pendingSelect';
      canvas.setPointerCapture(e.pointerId);
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!active) return;
    if (gizmoDragging) return;

    if (!pointerMode) {
      // Update cursor ground-plane coordinates readout
      if (!currentSelection) {
        onHoverCoord?.(getPlacementPointOnGround(e.clientX, e.clientY));
      }
      return;
    }

    const dx = e.clientX - pointerStart.lastX;
    const dy = e.clientY - pointerStart.lastY;
    pointerStart.lastX = e.clientX;
    pointerStart.lastY = e.clientY;

    if (!pointerStart.moved && Math.hypot(e.clientX - pointerStart.x, e.clientY - pointerStart.y) > 4) {
      pointerStart.moved = true;
      if (pointerMode === 'pendingSelect') {
        pointerMode = 'orbit';
        canvas.classList.add('is-orbiting');
      }
    }

    if (pointerMode === 'flyLook') {
      const sens = 0.0038;
      camState.yaw -= dx * sens;
      camState.pitch = clamp(camState.pitch - dy * sens, -1.53, 1.53);
      applyCameraPose();
      syncPivotInFront();
    } else if (pointerMode === 'orbit') {
      const sens = 0.0052;
      const dist = Math.max(25, camState.pos.distanceTo(camState.pivot));
      camState.yaw -= dx * sens;
      camState.pitch = clamp(camState.pitch - dy * sens, -1.52, 1.52);
      getCameraBasis(_fwd, _right, _up);
      camState.pos.copy(camState.pivot).addScaledVector(_fwd, -dist);
      applyCameraPose();
    } else if (pointerMode === 'pan') {
      const dist = Math.max(40, camState.pos.distanceTo(camState.pivot));
      const panScale = dist * 0.00145;
      getCameraBasis(_fwd, _right, _up);
      // Unreal-style pan: move camera in the direction of mouse motion
      _vA.set(0, 0, 0).addScaledVector(_right, dx * panScale).addScaledVector(_up, -dy * panScale);
      camState.pos.add(_vA);
      camState.pivot.add(_vA);
      applyCameraPose();
    }
  });

  function endPointer(e, isCancel = false) {
    if (!pointerMode) return;
    const wasPendingSelect = pointerMode === 'pendingSelect' && !pointerStart.moved && !isCancel;
    pointerMode = null;
    rmbHeld = false;
    canvas.classList.remove('is-flying', 'is-orbiting', 'is-panning');
    if (activePointerId !== null && canvas.hasPointerCapture(activePointerId)) {
      try {
        canvas.releasePointerCapture(activePointerId);
      } catch {
        // ignore
      }
    }
    activePointerId = null;

    if (wasPendingSelect && e) {
      const hit = pickAt(e.clientX, e.clientY);
      onSelect?.(hit);
    }
  }

  canvas.addEventListener('pointerup', (e) => endPointer(e, false));
  canvas.addEventListener('pointercancel', (e) => endPointer(e, true));
  canvas.addEventListener('lostpointercapture', () => endPointer(null, true));

  canvas.addEventListener('dblclick', (e) => {
    if (!active || gizmoDragging) return;
    const hit = pickAt(e.clientX, e.clientY);
    if (hit) {
      onSelect?.(hit);
      focusSelected();
    } else {
      fitSiteView(false);
    }
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      if (!active) return;
      e.preventDefault();
      if (rmbHeld) {
        // Unreal standard: Scroll while holding RMB adjusts camera fly speed!
        const mult = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        camState.flySpeed = clamp(Math.round(camState.flySpeed * mult), 40, 2600);
        onSpeedChange?.(camState.flySpeed);
        return;
      }
      camState.anim = null;
      const dist = Math.max(20, camState.pos.distanceTo(camState.pivot));
      const step = clamp(dist * 0.14, 14, 420) * (e.deltaY < 0 ? 1 : -1);
      getCameraBasis(_fwd, _right, _up);
      // Don't pass through pivot when zooming in; push pivot forward if very close
      camState.pos.addScaledVector(_fwd, step);
      if (step > 0 && camState.pos.distanceTo(camState.pivot) < 40) {
        camState.pivot.copy(camState.pos).addScaledVector(_fwd, 60);
      }
      applyCameraPose();
    },
    { passive: false }
  );

  // ======================== DRAG-AND-DROP FROM PALETTE ========================
  wrap.addEventListener('dragover', (e) => {
    if (!active) return;
    if (!e.dataTransfer?.types?.includes('application/x-drift-asset')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const pos = getPlacementPointOnGround(e.clientX, e.clientY);
    dropGhostGroup.position.set(pos[0], pos[1], pos[2]);
    dropGhostGroup.visible = true;
    onHoverCoord?.(pos);
  });

  wrap.addEventListener('dragleave', (e) => {
    if (!wrap.contains(e.relatedTarget)) {
      dropGhostGroup.visible = false;
    }
  });

  wrap.addEventListener('drop', (e) => {
    dropGhostGroup.visible = false;
    if (!active) return;
    const raw = e.dataTransfer?.getData('application/x-drift-asset');
    if (!raw) return;
    e.preventDefault();
    try {
      const payload = JSON.parse(raw);
      const pos = getPlacementPointOnGround(e.clientX, e.clientY);
      onDropAsset?.(payload, pos);
    } catch {
      // ignore malformed drop payload
    }
  });

  // ======================== KEYBOARD SHORTCUTS (UNREAL STYLE) ========================
  function setGizmoMode(mode) {
    if (mode !== 'translate' && mode !== 'rotate' && mode !== 'scale') return;
    gizmoMode = mode;
    applySelectionVisuals(currentSelection);
    onModeChange?.({ mode: gizmoMode, space: gizmoSpace, snap: snapEnabled });
  }

  function toggleGizmoSpace() {
    gizmoSpace = gizmoSpace === 'world' ? 'local' : 'world';
    transformControls.setSpace(gizmoSpace);
    onModeChange?.({ mode: gizmoMode, space: gizmoSpace, snap: snapEnabled });
  }

  function setSnapEnabled(on) {
    snapEnabled = Boolean(on);
    transformControls.setTranslationSnap(snapEnabled ? 10 : null);
    transformControls.setRotationSnap(snapEnabled ? THREE.MathUtils.degToRad(15) : null);
    transformControls.setScaleSnap(snapEnabled ? 0.1 : null);
    onModeChange?.({ mode: gizmoMode, space: gizmoSpace, snap: snapEnabled });
  }

  function onKeyDown(e) {
    if (!active) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    keysDown.add(e.code);

    // Duplicate (Cmd/Ctrl + D)
    if ((e.metaKey || e.ctrlKey) && e.code === 'KeyD') {
      e.preventDefault();
      onDuplicateSelected?.();
      return;
    }

    if (e.metaKey || e.ctrlKey || e.altKey) return;

    // When RMB is held, WASD + Q/E belong to Unreal Fly Mode!
    if (rmbHeld) {
      if (
        e.code === 'KeyW' ||
        e.code === 'KeyA' ||
        e.code === 'KeyS' ||
        e.code === 'KeyD' ||
        e.code === 'KeyQ' ||
        e.code === 'KeyE'
      ) {
        e.preventDefault();
      }
      return;
    }

    if (e.repeat) return;

    if (e.code === 'KeyW') {
      setGizmoMode('translate');
    } else if (e.code === 'KeyE') {
      setGizmoMode('rotate');
    } else if (e.code === 'KeyR') {
      setGizmoMode('scale');
    } else if (e.code === 'Space') {
      e.preventDefault();
      const next = gizmoMode === 'translate' ? 'rotate' : gizmoMode === 'rotate' ? 'scale' : 'translate';
      setGizmoMode(next);
    } else if (e.code === 'KeyX') {
      toggleGizmoSpace();
    } else if (e.code === 'KeyG') {
      setSnapEnabled(!snapEnabled);
    } else if (e.code === 'KeyF') {
      focusSelected();
    } else if (e.code === 'Delete' || e.code === 'Backspace') {
      if (currentSelection && currentSelection.kind !== 'arrival') {
        e.preventDefault();
        onDeleteSelected?.();
      }
    } else if (e.code === 'Digit1') {
      setCameraPreset('persp');
    } else if (e.code === 'Digit2') {
      setCameraPreset('top');
    } else if (e.code === 'Digit3') {
      setCameraPreset('front');
    } else if (e.code === 'Digit4') {
      setCameraPreset('side');
    }
  }

  function onKeyUp(e) {
    keysDown.delete(e.code);
  }

  function onWindowBlur() {
    keysDown.clear();
    rmbHeld = false;
    endPointer(null, true);
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);

  // ======================== 3D AXIS TRIAD & FLOATING LABELS ========================
  function drawOrientationTriad() {
    const w = triadCanvas.width;
    const h = triadCanvas.height;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const len = 26;
    triadCtx.clearRect(0, 0, w, h);

    const invQ = camera.quaternion.clone().invert();
    const axes = [
      { v: new THREE.Vector3(1, 0, 0).applyQuaternion(invQ), color: '#eb6b5e', label: 'X' },
      { v: new THREE.Vector3(0, 1, 0).applyQuaternion(invQ), color: '#6dd17c', label: 'Y' },
      { v: new THREE.Vector3(0, 0, 1).applyQuaternion(invQ), color: '#5ca9eb', label: 'Z' }
    ];
    axes.sort((a, b) => a.v.z - b.v.z);

    triadCtx.save();
    triadCtx.beginPath();
    triadCtx.arc(cx, cy, 34, 0, TAU);
    triadCtx.fillStyle = 'rgba(8, 12, 18, 0.72)';
    triadCtx.fill();
    triadCtx.strokeStyle = 'rgba(217, 209, 193, 0.16)';
    triadCtx.lineWidth = 1;
    triadCtx.stroke();

    triadCtx.font = '700 10px "JetBrains Mono", monospace';
    triadCtx.textAlign = 'center';
    triadCtx.textBaseline = 'middle';
    for (const ax of axes) {
      const ex = cx + ax.v.x * len;
      const ey = cy - ax.v.y * len;
      triadCtx.strokeStyle = ax.color;
      triadCtx.lineWidth = 2;
      triadCtx.beginPath();
      triadCtx.moveTo(cx, cy);
      triadCtx.lineTo(ex, ey);
      triadCtx.stroke();

      triadCtx.fillStyle = ax.color;
      triadCtx.beginPath();
      triadCtx.arc(ex, ey, 7, 0, TAU);
      triadCtx.fill();
      triadCtx.fillStyle = '#070c12';
      triadCtx.fillText(ax.label, ex, ey + 0.5);
    }
    triadCtx.restore();
  }

  function updateProjectedLabels(w, h) {
    if (!showLabels) {
      labelsLayer.style.display = 'none';
      return;
    }
    labelsLayer.style.display = '';
    for (const entry of entryMap.values()) {
      _proj.copy(entry.root.position);
      // Lift label slightly above small objects so it doesn't cover the gizmo center
      _proj.y += entry.kind === 'beacon' || entry.kind === 'arrival' ? 18 : 6;
      _proj.project(camera);
      if (_proj.z < -1 || _proj.z > 1) {
        entry.labelEl.style.display = 'none';
        continue;
      }
      const sx = (_proj.x * 0.5 + 0.5) * w;
      const sy = (-_proj.y * 0.5 + 0.5) * h;
      if (sx < -80 || sx > w + 80 || sy < -40 || sy > h + 40) {
        entry.labelEl.style.display = 'none';
        continue;
      }
      entry.labelEl.style.display = '';
      entry.labelEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`;
    }
  }

  // ======================== ANIMATION LOOP (ACTIVE ONLY IN SITE 3D MODE) ========================
  let rafId = null;
  let lastTime = 0;

  function stepFrame(now) {
    if (!active) {
      rafId = null;
      return;
    }
    rafId = requestAnimationFrame(stepFrame);
    const dt = Math.min(0.05, lastTime ? (now - lastTime) / 1000 : 0.016);
    lastTime = now;

    // 1. Smooth camera preset / focus transition
    if (camState.anim) {
      const a = camState.anim;
      a.t = Math.min(1, a.t + dt / a.duration);
      const ease = 1 - Math.pow(1 - a.t, 3);
      camState.pos.lerpVectors(a.startPos, a.endPos, ease);
      camState.pivot.lerpVectors(a.startPivot, a.endPivot, ease);
      camState.yaw = a.startYaw + (a.endYaw - a.startYaw) * ease;
      camState.pitch = a.startPitch + (a.endPitch - a.startPitch) * ease;
      applyCameraPose();
      if (a.t >= 1) camState.anim = null;
    }

    // 2. Unreal Fly Movement (RMB + WASD/QE, OR Arrow keys anytime!)
    const shiftBoost = keysDown.has('ShiftLeft') || keysDown.has('ShiftRight') ? 2.6 : 1.0;
    const speed = camState.flySpeed * shiftBoost * dt;
    let moveFwd = 0;
    let moveRight = 0;
    let moveUp = 0;

    if (rmbHeld) {
      if (keysDown.has('KeyW')) moveFwd += 1;
      if (keysDown.has('KeyS')) moveFwd -= 1;
      if (keysDown.has('KeyD')) moveRight += 1;
      if (keysDown.has('KeyA')) moveRight -= 1;
      if (keysDown.has('KeyE')) moveUp += 1;
      if (keysDown.has('KeyQ')) moveUp -= 1;
    }
    // Arrow keys always pan/fly smoothly without needing RMB
    if (keysDown.has('ArrowUp')) {
      if (keysDown.has('ShiftLeft') || keysDown.has('ShiftRight')) moveUp += 1;
      else moveFwd += 1;
    }
    if (keysDown.has('ArrowDown')) {
      if (keysDown.has('ShiftLeft') || keysDown.has('ShiftRight')) moveUp -= 1;
      else moveFwd -= 1;
    }
    if (keysDown.has('ArrowRight')) moveRight += 1;
    if (keysDown.has('ArrowLeft')) moveRight -= 1;

    if (moveFwd !== 0 || moveRight !== 0 || moveUp !== 0) {
      camState.anim = null;
      getCameraBasis(_fwd, _right, _up);
      _vB
        .set(0, 0, 0)
        .addScaledVector(_fwd, moveFwd)
        .addScaledVector(_right, moveRight);
      _vB.y += moveUp;
      if (_vB.lengthSq() > 0) {
        _vB.normalize().multiplyScalar(speed);
        camState.pos.add(_vB);
        camState.pivot.add(_vB);
        applyCameraPose();
      }
    }

    // 3. Render lightweight clay scene
    renderer.render(scene, camera);

    const rect = wrap.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      updateProjectedLabels(rect.width, rect.height);
    }
    drawOrientationTriad();
  }

  function resize() {
    const rect = wrap.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }

  function setActive(on) {
    const next = Boolean(on);
    wrap.classList.toggle('is-active', next);
    if (next === active) return;
    active = next;
    if (active) {
      resize();
      lastTime = 0;
      if (!rafId) rafId = requestAnimationFrame(stepFrame);
    } else {
      keysDown.clear();
      rmbHeld = false;
      dropGhostGroup.visible = false;
      endPointer(null, true);
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }
  }

  function setPeeking(on) {
    peeking = Boolean(on);
    renderer.setClearColor(0x090f17, peeking ? 0 : 1);
  }

  function setShowLabels(on) {
    showLabels = Boolean(on);
    if (!showLabels) labelsLayer.style.display = 'none';
  }

  function setShowGrid(on) {
    showGrid = Boolean(on);
    groundGroup.visible = showGrid;
    if (siteRingLine) siteRingLine.visible = showGrid;
    for (const entry of entryMap.values()) {
      updateStem(entry);
    }
  }

  function adjustFlySpeed(mult) {
    camState.flySpeed = clamp(Math.round(camState.flySpeed * mult), 40, 2600);
    onSpeedChange?.(camState.flySpeed);
    return camState.flySpeed;
  }

  function dispose() {
    setActive(false);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onWindowBlur);
    clearSceneEntities();
    transformControls.dispose();
    renderer.dispose();
    wrap.remove();
  }

  // Initialize camera angle cleanly
  applyCameraPose();

  return {
    setActive,
    setPeeking,
    resize,
    syncScene,
    applySelection: applySelectionVisuals,
    syncEntityFromData,
    fitSiteView,
    focusSelected,
    setCameraPreset,
    setGizmoMode,
    toggleGizmoSpace,
    setSnapEnabled,
    setShowLabels,
    setShowGrid,
    adjustFlySpeed,
    getFlySpeed: () => camState.flySpeed,
    getPlacementPointOnGround,
    getState: () => ({
      active,
      gizmoMode,
      gizmoSpace,
      snapEnabled,
      showLabels,
      showGrid,
      flySpeed: camState.flySpeed,
      camPos: camState.pos.toArray().map((n) => Math.round(n)),
      pivot: camState.pivot.toArray().map((n) => Math.round(n))
    }),
    dispose
  };
}
