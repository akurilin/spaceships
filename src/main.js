import './styles.css';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

import { MAPS } from './config/maps.js';
import {
  DEFAULT_SETTINGS,
  parseSettingsFromUrl,
  buildUrlFromSettings,
  resolveMapIndex
} from './config/settings.js';
import { createNebulaSkybox } from './world/skybox.js';
import { SpaceEnvironment } from './world/environment.js';
import { ShipShowcaseEnvironment } from './world/shipShowcase.js';
import { DynamicLightingRig } from './world/dynamicLighting.js';
import { SHIP_ROSTER, buildSpaceship } from './ships/shipBuilder.js';
import { EngineRibbonTrail } from './ships/exhaustEffects.js';
import { FlightController } from './flight/flightController.js';
import { CameraRig } from './flight/cameraRig.js';
import { GhostCameraController } from './flight/ghostCamera.js';
import { InputManager } from './input/inputManager.js';
import { SoundEngine } from './audio/soundEngine.js';
import { PerfOverlay } from './debug/perfOverlay.js';
import { disposeGroupResources } from './rendering/disposeGroupResources.js';

// Dark gothic grade: desaturated, crushed blacks, cold shadows / bone-tinted highlights,
// heavy vignette and film grain. Applied after bloom so every sector shares the mood.
const GRADE_SATURATION = 0.72; // 1 = untouched, 0 = monochrome
const GRADE_CONTRAST_GAMMA = 1.18; // >1 sinks the shadows and mids
const GRADE_VIGNETTE = 1.05; // strength of the corner falloff
const GRADE_VIGNETTE_FLOOR = 0.22; // darkest the corners can get (multiplier)
const GRADE_GRAIN = 0.035;

const GothicGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTint: { value: new THREE.Vector3(1.03, 1.0, 0.96) },
    uTime: { value: 0 },
    uSaturation: { value: GRADE_SATURATION },
    uGamma: { value: GRADE_CONTRAST_GAMMA },
    uVignette: { value: GRADE_VIGNETTE },
    uVignetteFloor: { value: GRADE_VIGNETTE_FLOOR },
    uGrain: { value: GRADE_GRAIN },
    // Split-tone targets: shadows lean cold iron-blue, highlights lean old bone/parchment
    uShadowTone: { value: new THREE.Vector3(0.78, 0.86, 1.0) },
    uHighlightTone: { value: new THREE.Vector3(1.04, 0.99, 0.9) }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 uTint;
    uniform float uTime;
    uniform float uSaturation;
    uniform float uGamma;
    uniform float uVignette;
    uniform float uVignetteFloor;
    uniform float uGrain;
    uniform vec3 uShadowTone;
    uniform vec3 uHighlightTone;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      vec3 col = texel.rgb * uTint;

      // Drain colour, then sink shadows/mids with a gamma curve (highlights survive)
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, uSaturation);
      col = pow(max(col, 0.0), vec3(uGamma));

      // Split-tone by brightness
      float l = clamp(dot(col, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
      col *= mix(uShadowTone, uHighlightTone, smoothstep(0.05, 0.6, l));

      // Heavy oval vignette closing in from the corners
      vec2 centered = (vUv - 0.5) * vec2(1.0, 0.85);
      float vig = 1.0 - dot(centered, centered) * uVignette * 1.6;
      col *= clamp(vig, uVignetteFloor, 1.0);

      // Film grain (stronger in shadows, like old print stock)
      float grain = (hash(vUv * 720.0 + fract(uTime * 7.0)) - 0.5) * uGrain * (1.2 - l);
      col += grain;

      gl_FragColor = vec4(col, texel.a);
    }
  `
};

// ======================== PARSE STATELESS URL SETTINGS ========================
const { settings, meta: urlMeta } = parseSettingsFromUrl(window.location.search);

// ======================== INITIALIZE THREE.JS SCENE ========================
const canvas = document.getElementById('viewport');
const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) || window.innerWidth < 820;

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: !isMobile,
  powerPreference: 'high-performance'
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.75 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
let currentSectorIndex = resolveMapIndex(settings.map);
let currentSector = MAPS[currentSectorIndex];
scene.fog = new THREE.FogExp2(currentSector.fogColor, currentSector.fogDensity);

const camera = new THREE.PerspectiveCamera(settings.fov, window.innerWidth / window.innerHeight, 0.25, 22000);

// Post-processing pipeline (Bloom + Painterly Grade)
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));

const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  currentSector.bloomStrength,
  0.55,
  currentSector.bloomThreshold
);
composer.addPass(bloomPass);

const gradePass = new ShaderPass(GothicGradeShader);
composer.addPass(gradePass);

// ======================== DYNAMIC REAL-TIME LIGHTING & SHADOWS ========================
const lightingRig = new DynamicLightingRig(scene, renderer, currentSector, isMobile);

// ======================== WORLD, SKYBOX & SHIP SHOWCASE (LAZY) ========================
let skybox = null;
let environment = null;
let loadedEnvironmentSectorId = null;
let flightShadersCompiled = false;
let shipViewShadersCompiled = false;
const shipShowcase = new ShipShowcaseEnvironment(scene, renderer, isMobile, {
  mergeMeshes: settings.mergeMeshes
});

function ensureSkybox() {
  if (!skybox) {
    skybox = createNebulaSkybox(currentSector, {
      renderer,
      isMobile,
      bake: settings.bakeShaders
    });
    scene.add(skybox.mesh);
  }
  return skybox;
}

function ensureSpaceEnvironment() {
  ensureSkybox();
  if (!environment) {
    environment = new SpaceEnvironment(scene, currentSector, {
      renderer,
      isMobile,
      mergeMeshes: settings.mergeMeshes,
      bakeShaders: settings.bakeShaders
    });
    loadedEnvironmentSectorId = currentSector.id;
  }
  return environment;
}

// ======================== LOADING SCREEN CONTROLLER ========================
const loadingScreenEl = document.getElementById('loading-screen');
const loadingEyebrowEl = document.getElementById('loading-eyebrow');
const loadingTitleEl = document.getElementById('loading-title');
const loadingStatusTextEl = document.getElementById('loading-status-text');
const loadingBarEl = document.getElementById('loading-bar');
const loadingPercentEl = document.getElementById('loading-percent');

const nextPaint = () =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

let transitionId = 0;

const loadingScreen = {
  visible: true,
  show({ eyebrow = 'DRIFT // LOADING', title = 'LOADING ASSETS', status = 'Preparing assets...', percent = 8 } = {}) {
    this.visible = true;
    loadingEyebrowEl.textContent = eyebrow;
    loadingTitleEl.textContent = title;
    this.update(percent, status);
    loadingScreenEl.classList.remove('is-hidden');
  },
  update(percent, status) {
    const pct = Math.max(0, Math.min(100, Math.round(percent)));
    loadingBarEl.style.width = `${pct}%`;
    loadingPercentEl.textContent = `${pct}%`;
    if (status != null) loadingStatusTextEl.textContent = status;
  },
  async hide(delayMs = 110) {
    this.update(100, 'Ready');
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    this.visible = false;
    loadingScreenEl.classList.add('is-hidden');
  }
};

// ======================== PLAYER SHIP, TRAILS & CONTROLLERS ========================
let currentShipId = settings.ship;
let activeShip = null;
let activeShipId = null;
let activeTrails = [];

const flight = new FlightController(SHIP_ROSTER[0].handling);
const cameraRig = new CameraRig(camera);
const sound = new SoundEngine({ enabled: settings.audio });

const _tmpWorldPos = new THREE.Vector3();
const _tmpAftDir = new THREE.Vector3();

let appMode = 'menu'; // 'menu' | 'flight' | 'shipview'
let activeShowcaseShipId = settings.ship;

// ======================== UI DOM REFERENCES ========================
const hangarUI = document.getElementById('hangar-ui');
const flightHUD = document.getElementById('flight-hud');
const shipViewHUD = document.getElementById('shipview-hud');
const hangarSectorsEl = document.getElementById('hangar-sectors');
const shipCardsEl = document.getElementById('ship-cards');
const selectedCallsignEl = document.getElementById('selected-callsign');
const selectedNameEl = document.getElementById('selected-name');
const selectedLoreEl = document.getElementById('selected-lore');
const selectedStatsEl = document.getElementById('selected-stats');
const selectedSectorSubEl = document.getElementById('selected-sector-sub');
const selectedMapDescEl = document.getElementById('selected-map-desc');
const menuPlaySummaryEl = document.getElementById('menu-play-summary');
const launchBtn = document.getElementById('launch-btn');
const shipViewBtn = document.getElementById('shipview-btn');
const menuSettingsBtn = document.getElementById('menu-settings-btn');

const hudCallsignEl = document.getElementById('hud-callsign');
const hudSectorEl = document.getElementById('hud-sector');
const hudSectorDotEl = document.getElementById('hud-sector-dot');
const hudSpeedEl = document.getElementById('hud-speed');
const hudThrottleFillEl = document.getElementById('hud-throttle-fill');
const flightReticleEl = document.getElementById('flight-reticle');
const captureHintEl = document.getElementById('capture-hint');
const RETICLE_AIM_RADIUS_PX = 120;
const hudToastEl = document.getElementById('hud-toast');
const touchControlsEl = document.getElementById('touch-controls');

const btnSector = document.getElementById('btn-sector');
const btnInvert = document.getElementById('btn-invert');
const invertLabel = document.getElementById('invert-label');
const btnTouchToggle = document.getElementById('btn-touch-toggle');
const btnFlightShipView = document.getElementById('btn-flight-shipview');
const btnFlightSettings = document.getElementById('btn-flight-settings');
const btnMute = document.getElementById('btn-mute');
const iconSoundOn = document.getElementById('icon-sound-on');
const iconSoundOff = document.getElementById('icon-sound-off');
const btnHangar = document.getElementById('btn-hangar');

// Ship View HUD refs
const svNearestCallsignEl = document.getElementById('sv-nearest-callsign');
const svNearestNameEl = document.getElementById('sv-nearest-name');
const svSpeedReadoutEl = document.getElementById('sv-speed-readout');
const svFocusBarEl = document.getElementById('sv-focus-bar');
const svBtnRotate = document.getElementById('sv-btn-rotate');
const svRotateLabel = document.getElementById('sv-rotate-label');
const svBtnLighting = document.getElementById('sv-btn-lighting');
const svLightingLabel = document.getElementById('sv-lighting-label');
const svBtnEngines = document.getElementById('sv-btn-engines');
const svEnginesLabel = document.getElementById('sv-engines-label');
const svBtnSettings = document.getElementById('sv-btn-settings');
const svBtnFly = document.getElementById('sv-btn-fly');
const svBtnMenu = document.getElementById('sv-btn-menu');

// Settings Modal refs
const settingsModal = document.getElementById('settings-modal');
const settingsCloseBtn = document.getElementById('settings-close-btn');
const settingsDoneBtn = document.getElementById('settings-done-btn');
const settingsResetBtn = document.getElementById('settings-reset-btn');
const settingsUrlPreview = document.getElementById('settings-url-preview');
const settingsCopyUrlBtn = document.getElementById('settings-copy-url');

const setInvertY = document.getElementById('set-invert-y');
const setSensitivity = document.getElementById('set-sensitivity');
const valSensitivity = document.getElementById('val-sensitivity');
const setFov = document.getElementById('set-fov');
const valFov = document.getElementById('val-fov');
const setTouch = document.getElementById('set-touch');
const setAudio = document.getElementById('set-audio');
const setBloom = document.getElementById('set-bloom');
const setGrade = document.getElementById('set-grade');
const setShadows = document.getElementById('set-shadows');
const setPerf = document.getElementById('set-perf');
const setRotate = document.getElementById('set-rotate');
const setRotSpeed = document.getElementById('set-rot-speed');
const valRotSpeed = document.getElementById('val-rot-speed');
const setGhostSpeed = document.getElementById('set-ghost-speed');
const valGhostSpeed = document.getElementById('val-ghost-speed');
const setLighting = document.getElementById('set-lighting');
const setEngines = document.getElementById('set-engines');

let toastTimer = null;
function showToast(message) {
  if (!settings.hud) return;
  hudToastEl.textContent = message;
  hudToastEl.classList.add('visible');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    hudToastEl.classList.remove('visible');
  }, 2100);
}

function hexToRgbString(hex) {
  const c = new THREE.Color(hex);
  return `${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)}`;
}

// UI accents are the sector colour drained toward iron grey, so the interface stays sombre
const UI_ACCENT_DESATURATE = 0.4;
const UI_ACCENT_DARKEN = 0.82;
function applyAccentColor(hex) {
  const c = new THREE.Color(hex);
  const grey = (c.r + c.g + c.b) / 3;
  c.lerp(new THREE.Color(grey, grey, grey), UI_ACCENT_DESATURATE).multiplyScalar(UI_ACCENT_DARKEN);
  const muted = '#' + c.getHexString();
  document.documentElement.style.setProperty('--accent', muted);
  document.documentElement.style.setProperty('--accent-rgb', hexToRgbString(muted));
}

function buildCurrentUrl(options) {
  // A pilot can stop the turntable at a different angle from the original link.
  const fixedRotation = appMode === 'shipview' && !settings.rotate
    ? shipShowcase.getRotationAngle()
    : settings.rotY;
  return buildUrlFromSettings(settings, { ...options, fixedRotation });
}

function syncUrlFromState() {
  const nextUrl = buildCurrentUrl();
  if (window.location.href !== nextUrl) {
    try {
      window.history.replaceState(null, '', nextUrl);
    } catch {
      /* ignore in restricted sandboxes */
    }
  }
  updateSettingsUrlPreview();
}

function updateSettingsUrlPreview() {
  if (!settingsUrlPreview) return;
  let opts = {};
  if (appMode === 'shipview') {
    const target = ghostCamera.getLookTarget(12);
    opts = {
      includeCamera: [ghostCamera.position.x, ghostCamera.position.y, ghostCamera.position.z],
      includeLook: [target.x, target.y, target.z]
    };
  }
  settingsUrlPreview.value = buildCurrentUrl(opts);
}

// ======================== VISUAL PIPELINE & LIGHTING SYNC ========================
function syncSectorAtmosphere(sector) {
  lightingRig.applySector(sector);
  scene.fog.color.setHex(sector.fogColor);
  scene.fog.density = sector.fogDensity;
  bloomPass.strength = sector.bloomStrength;
  bloomPass.threshold = sector.bloomThreshold;
  gradePass.uniforms.uTint.value.set(...sector.gradeTint);
}

function syncVisualPipeline() {
  renderer.shadowMap.enabled = settings.shadows;
  lightingRig.setShadowsEnabled(settings.shadows);
  shipShowcase.setShadowsEnabled(settings.shadows);
  bloomPass.enabled = settings.bloom;

  if (appMode === 'shipview') {
    const isStudio = settings.lighting === 'studio';
    shipShowcase.setStudioLightingActive(isStudio);
    lightingRig.setActive(!isStudio);
    if (!isStudio) {
      const sb = ensureSkybox();
      sb.applySector(currentSector);
      sb.mesh.visible = true;
    } else if (skybox) {
      skybox.mesh.visible = false;
    }

    if (isStudio) {
      if (shipShowcase.studioEnvRT) {
        scene.environment = shipShowcase.studioEnvRT.texture;
        scene.environmentIntensity = 0.85;
      }
      scene.fog.color.copy(shipShowcase.fogColor);
      scene.fog.density = shipShowcase.fogDensity;
      renderer.toneMappingExposure = 1.06;
      bloomPass.strength = 0.16;
      bloomPass.threshold = 1.25;
      gradePass.enabled = false;
    } else {
      syncSectorAtmosphere(currentSector);
      renderer.toneMappingExposure = 0.9;
      gradePass.enabled = settings.grade;
    }
  } else if (appMode === 'flight') {
    lightingRig.setActive(true);
    if (skybox) skybox.mesh.visible = true;
    syncSectorAtmosphere(currentSector);
    renderer.toneMappingExposure = 0.9;
    gradePass.enabled = settings.grade;
  }
}

// ======================== SHIP MOUNTING & SECTOR SELECTION ========================
function setTrailsVisible(visible) {
  for (const item of activeTrails) {
    item.trail.mesh.visible = visible;
  }
}

function getShipConfig(shipId) {
  return SHIP_ROSTER.find((s) => s.id === shipId) || SHIP_ROSTER[0];
}

function selectShip(shipId, { syncUrl = false } = {}) {
  const cfg = getShipConfig(shipId);
  currentShipId = cfg.id;
  settings.ship = cfg.id;
  activeShowcaseShipId = cfg.id;

  // Only build/swap the 3D flight ship immediately if we're actively flying
  if (appMode === 'flight') {
    mountShip(cfg.id);
  } else {
    updateHangarSelectionUI();
  }

  if (syncUrl) syncUrlFromState();
}

function mountShip(shipId) {
  if (activeShip && activeShipId === shipId) {
    activeShip.group.visible = appMode === 'flight';
    setTrailsVisible(appMode === 'flight');
    updateHangarSelectionUI();
    return;
  }

  if (activeShip) {
    scene.remove(activeShip.group);
    disposeGroupResources(activeShip.group);
  }
  for (const item of activeTrails) {
    item.trail.dispose();
  }
  activeTrails = [];

  currentShipId = shipId;
  activeShipId = shipId;
  settings.ship = shipId;
  activeShowcaseShipId = shipId;
  activeShip = buildSpaceship(shipId, { mergeMeshes: settings.mergeMeshes });
  activeShip.group.visible = appMode === 'flight';
  scene.add(activeShip.group);

  flight.setConfig(activeShip.config.handling);
  activeShip.group.position.copy(flight.position);
  activeShip.group.quaternion.copy(flight.quaternion);
  activeShip.group.updateMatrixWorld(true);

  for (const anchorInfo of activeShip.trailAnchors) {
    const trail = new EngineRibbonTrail(scene, {
      color: activeShip.config.trailColor,
      coreColor: activeShip.config.trailCore,
      width: anchorInfo.width,
      segments: isMobile ? 34 : 48
    });
    anchorInfo.anchor.getWorldPosition(_tmpWorldPos);
    trail.reset(_tmpWorldPos);
    trail.mesh.visible = appMode === 'flight';
    activeTrails.push({ trail, anchor: anchorInfo.anchor });
  }

  updateHangarSelectionUI();
}

async function selectSector(index, announce = false, { syncUrl = false } = {}) {
  const nextIndex = (index + MAPS.length) % MAPS.length;
  const nextSector = MAPS[nextIndex];
  const needsHeavyRebuild = appMode === 'flight' && environment && loadedEnvironmentSectorId !== nextSector.id;

  currentSectorIndex = nextIndex;
  currentSector = nextSector;
  settings.map = currentSector.id;

  applyAccentColor(currentSector.accent);
  hudSectorEl.textContent = currentSector.name.toUpperCase();
  hudSectorDotEl.style.background = currentSector.accent;
  if (selectedSectorSubEl) {
    selectedSectorSubEl.textContent = currentSector.subtitle.toUpperCase();
  }
  if (selectedMapDescEl) {
    selectedMapDescEl.textContent = currentSector.description || '';
  }
  updateMenuPlaySummary();

  document.querySelectorAll('.sector-pill').forEach((el, idx) => {
    el.classList.toggle('active', idx === currentSectorIndex);
  });

  if (needsHeavyRebuild) {
    const token = ++transitionId;
    loadingScreen.show({
      eyebrow: 'MAP TRANSITION',
      title: currentSector.name.toUpperCase(),
      status: 'Building planetary bodies, atmosphere & orbital structures...',
      percent: 32
    });
    await nextPaint();
    if (token !== transitionId) return;

    if (skybox) skybox.applySector(currentSector);
    environment.applySector(currentSector);
    loadedEnvironmentSectorId = currentSector.id;

    // Respawn cleanly at the new map's curated orbital vantage point
    flight.resetPosition(currentSector.spawn);
    activeShip?.shield?.reset();
    if (activeShip) {
      activeShip.group.position.copy(flight.position);
      activeShip.group.quaternion.copy(flight.quaternion);
      activeShip.group.updateMatrixWorld(true);
      for (const t of activeTrails) {
        t.anchor.getWorldPosition(_tmpWorldPos);
        t.trail.reset(_tmpWorldPos);
      }
    }
    cameraRig.snapToFlight(flight, settings.fov);
    environment.update(0.016, flight.position);

    loadingScreen.update(82, 'Updating map atmosphere & lighting probes...');
    await nextPaint();
    if (token !== transitionId) return;

    syncVisualPipeline();
    lightingRig.update(0.016, flight.position, environment);
    if (skybox) skybox.update(0.016, camera.position);
    composer.render();
    await loadingScreen.hide(90);
  } else {
    if (skybox) skybox.applySector(currentSector);
    syncVisualPipeline();
  }

  if (announce) {
    showToast(`MAP // ${currentSector.name}`);
  }
  if (syncUrl) syncUrlFromState();
}

function updateMenuPlaySummary() {
  if (!menuPlaySummaryEl) return;
  const cfg = getShipConfig(currentShipId);
  menuPlaySummaryEl.textContent = `${cfg.callsign} · ${currentSector.name.toUpperCase()}`;
}

// Populate Main Menu Map Cards
MAPS.forEach((map, idx) => {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'sector-pill' + (idx === currentSectorIndex ? ' active' : '');
  btn.dataset.mapId = map.id;
  btn.innerHTML = `
    <span class="map-card-top">
      <span class="map-card-title-group">
        <span class="sector-dot" style="background:${map.accent}"></span>
        <span>${map.name}</span>
      </span>
      ${map.tag ? `<span class="map-card-tag">${map.tag}</span>` : ''}
    </span>
    <span class="map-card-sub">${map.subtitle}</span>
  `;
  btn.addEventListener('click', () => {
    sound.init();
    selectSector(idx, false, { syncUrl: true });
  });
  hangarSectorsEl.appendChild(btn);
});

// Populate Main Menu Ship Cards
SHIP_ROSTER.forEach((ship) => {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'ship-card';
  card.dataset.shipId = ship.id;
  card.style.setProperty('--card-accent', ship.accent);
  card.innerHTML = `
    <span class="card-callsign">${ship.callsign}</span>
    <span class="card-sub">${ship.name}</span>
  `;
  card.addEventListener('click', () => {
    sound.init();
    selectShip(ship.id, { syncUrl: true });
  });
  shipCardsEl.appendChild(card);
});

// Populate Ship View Quick-Focus Bar
function buildShipViewFocusBar() {
  svFocusBarEl.innerHTML = '';

  const overviewBtn = document.createElement('button');
  overviewBtn.type = 'button';
  overviewBtn.className = 'sv-bay-btn';
  overviewBtn.dataset.focusId = 'all';
  overviewBtn.innerHTML = `<span class="sv-key-chip">0</span><span>Overview</span>`;
  overviewBtn.addEventListener('click', () => {
    const pose = shipShowcase.getOverviewPose();
    ghostCamera.flyTo(pose.position, pose.lookAt);
    updateShipViewBayHighlight('all');
  });
  svFocusBarEl.appendChild(overviewBtn);

  SHIP_ROSTER.forEach((ship, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sv-bay-btn';
    btn.dataset.focusId = ship.id;
    btn.innerHTML = `<span class="sv-key-chip">${idx + 1}</span><span>${ship.callsign}</span>`;
    btn.addEventListener('click', () => {
      focusShipBay(ship.id, true);
    });
    svFocusBarEl.appendChild(btn);
  });
}
buildShipViewFocusBar();

function updateShipViewBayHighlight(focusId) {
  svFocusBarEl.querySelectorAll('.sv-bay-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.focusId === focusId);
  });
}

function focusShipBay(shipId, glide = true) {
  const pose = shipShowcase.getShipFocusPose(shipId);
  activeShowcaseShipId = shipId;
  settings.ship = shipId;
  if (glide) {
    ghostCamera.flyTo(pose.position, pose.lookAt);
  } else {
    ghostCamera.setPose(pose.position, pose.lookAt);
  }
  updateShipViewBayHighlight(shipId);
}

function updateHangarSelectionUI() {
  const cfg = getShipConfig(currentShipId);
  selectedCallsignEl.textContent = cfg.callsign;
  selectedNameEl.textContent = cfg.name.toUpperCase();
  selectedLoreEl.textContent = cfg.lore;
  hudCallsignEl.textContent = cfg.callsign;
  updateMenuPlaySummary();

  selectedStatsEl.innerHTML = [
    ['SPD', cfg.stats.speed],
    ['AGL', cfg.stats.agility],
    ['STB', cfg.stats.stability]
  ]
    .map(
      ([label, val]) => `
      <div class="stat-item">
        <div class="stat-label"><span>${label}</span><span>${val}</span></div>
        <div class="stat-bar"><div class="stat-fill" style="width:${val}%"></div></div>
      </div>`
    )
    .join('');

  document.querySelectorAll('.ship-card').forEach((card) => {
    card.classList.toggle('active', card.dataset.shipId === cfg.id);
  });
}

// ======================== INPUT MANAGER & GHOST CAMERA ========================
const inputManager = new InputManager({
  canvas,
  joystickZone: document.getElementById('joystick-zone'),
  joystickBase: document.getElementById('joystick-base'),
  joystickKnob: document.getElementById('joystick-knob'),
  boostBtn: document.getElementById('touch-boost'),
  brakeBtn: document.getElementById('touch-brake'),
  rollBtn: document.getElementById('touch-roll'),
  onBarrelRoll: (dir) => {
    if (flight.triggerBarrelRoll(dir)) {
      sound.playRollWhoosh();
    }
  },
  onHangarDrag: (dx) => {
    cameraRig.addHangarOrbit(dx);
  },
  onAllStop: () => flight.cutThrottle(),
  onWheelZoom: (deltaY) => {
    cameraRig.addZoom(deltaY);
  }
});

const ghostCamera = new GhostCameraController(camera, canvas, {
  moveSpeed: settings.ghostSpeed,
  sensitivity: settings.sensitivity,
  invertY: settings.invertY,
  onSpeedChange: (spd) => {
    settings.ghostSpeed = Math.round(spd);
    svSpeedReadoutEl.textContent = `${settings.ghostSpeed} m/s`;
    if (setGhostSpeed) {
      setGhostSpeed.value = String(THREE.MathUtils.clamp(settings.ghostSpeed, 10, 120));
      valGhostSpeed.textContent = `${settings.ghostSpeed} m/s`;
    }
  }
});

// ======================== PERF OVERLAY ========================
const perf = new PerfOverlay({
  renderer,
  scene,
  initialVisible: settings.perf
});

// ======================== SETTINGS APPLICATION & MODAL ========================
function syncHudVisibility() {
  const showHud = settings.hud;
  hangarUI.classList.toggle('hidden', !showHud || appMode !== 'menu');
  flightHUD.classList.toggle('hidden', !showHud || appMode !== 'flight');
  shipViewHUD.classList.toggle('hidden', !showHud || appMode !== 'shipview');
}

function syncShipViewHudControls() {
  svRotateLabel.textContent = settings.rotate ? 'Spin: On' : 'Spin: Off';
  svBtnRotate.classList.toggle('active', settings.rotate);

  svLightingLabel.textContent = settings.lighting === 'studio' ? 'Light: Studio' : 'Light: Gothic';
  svBtnLighting.classList.toggle('active', settings.lighting === 'gothic');

  const engText = settings.engines === 'boost' ? 'Boost' : settings.engines === 'off' ? 'Off' : 'Idle';
  svEnginesLabel.textContent = `Engines: ${engText}`;
  svBtnEngines.classList.toggle('active', settings.engines === 'boost');

  svSpeedReadoutEl.textContent = `${Math.round(settings.ghostSpeed)} m/s`;
}

function applyAllSettings({ syncUrl = false } = {}) {
  // Controls
  inputManager.invertY = settings.invertY;
  inputManager.sensitivity = settings.sensitivity;
  invertLabel.textContent = settings.invertY ? 'Pitch: Invert' : 'Pitch: Normal';
  btnInvert.classList.toggle('active', settings.invertY);

  ghostCamera.setMoveSpeed(settings.ghostSpeed);
  ghostCamera.setSensitivity(settings.sensitivity);
  ghostCamera.setInvertY(settings.invertY);

  // Touch Controls
  touchControlsEl.classList.toggle('visible', settings.touchControls === 'on');
  touchControlsEl.classList.toggle('force-off', settings.touchControls === 'off');
  btnTouchToggle.classList.toggle('active', settings.touchControls === 'on');

  // Audio
  // Only an audio setting change should override the pilot's HUD mute.
  if (sound.enabled !== settings.audio) {
    sound.enabled = settings.audio;
    sound.setMuted(!settings.audio);
    if (sound.enabled) sound.init();
  }
  btnMute.classList.toggle('hidden', !settings.audio);
  iconSoundOn.classList.toggle('hidden', sound.muted);
  iconSoundOff.classList.toggle('hidden', !sound.muted);

  // Perf & HUD
  perf.setVisible(settings.perf, false);
  syncHudVisibility();

  // Visuals & Ship View HUD
  syncVisualPipeline();
  syncShipViewHudControls();

  // Sync Settings Modal inputs
  setInvertY.checked = settings.invertY;
  setSensitivity.value = String(settings.sensitivity);
  valSensitivity.textContent = `${Number(settings.sensitivity).toFixed(2)}x`;
  setFov.value = String(Math.round(settings.fov));
  valFov.textContent = `${Math.round(settings.fov)}°`;
  setTouch.value = settings.touchControls;
  setAudio.checked = settings.audio;
  setBloom.checked = settings.bloom;
  setGrade.checked = settings.grade;
  setShadows.checked = settings.shadows;
  setPerf.checked = settings.perf;
  setRotate.checked = settings.rotate;
  setRotSpeed.value = String(settings.rotSpeed);
  valRotSpeed.textContent = `${Number(settings.rotSpeed).toFixed(2)} rad/s`;
  setGhostSpeed.value = String(Math.round(settings.ghostSpeed));
  valGhostSpeed.textContent = `${Math.round(settings.ghostSpeed)} m/s`;
  setLighting.value = settings.lighting;
  setEngines.value = settings.engines;

  if (syncUrl) syncUrlFromState();
  else updateSettingsUrlPreview();
}

function openSettingsModal() {
  inputManager.releaseMouseCapture();
  if (document.pointerLockElement === canvas) document.exitPointerLock?.();
  updateSettingsUrlPreview();
  settingsModal.classList.remove('hidden');
}

function closeSettingsModal() {
  settingsModal.classList.add('hidden');
}

// Bind Settings Modal inputs
setInvertY.addEventListener('change', () => {
  settings.invertY = setInvertY.checked;
  applyAllSettings({ syncUrl: true });
});
setSensitivity.addEventListener('input', () => {
  settings.sensitivity = Number(setSensitivity.value);
  applyAllSettings({ syncUrl: true });
});
setFov.addEventListener('input', () => {
  settings.fov = Number(setFov.value);
  applyAllSettings({ syncUrl: true });
});
setTouch.addEventListener('change', () => {
  settings.touchControls = setTouch.value;
  applyAllSettings({ syncUrl: true });
});
setAudio.addEventListener('change', () => {
  settings.audio = setAudio.checked;
  applyAllSettings({ syncUrl: true });
});
setBloom.addEventListener('change', () => {
  settings.bloom = setBloom.checked;
  applyAllSettings({ syncUrl: true });
});
setGrade.addEventListener('change', () => {
  settings.grade = setGrade.checked;
  applyAllSettings({ syncUrl: true });
});
setShadows.addEventListener('change', () => {
  settings.shadows = setShadows.checked;
  applyAllSettings({ syncUrl: true });
});
setPerf.addEventListener('change', () => {
  settings.perf = setPerf.checked;
  applyAllSettings({ syncUrl: true });
});
setRotate.addEventListener('change', () => {
  settings.rotate = setRotate.checked;
  applyAllSettings({ syncUrl: true });
});
setRotSpeed.addEventListener('input', () => {
  settings.rotSpeed = Number(setRotSpeed.value);
  applyAllSettings({ syncUrl: true });
});
setGhostSpeed.addEventListener('input', () => {
  settings.ghostSpeed = Number(setGhostSpeed.value);
  applyAllSettings({ syncUrl: true });
});
setLighting.addEventListener('change', () => {
  settings.lighting = setLighting.value;
  applyAllSettings({ syncUrl: true });
});
setEngines.addEventListener('change', () => {
  settings.engines = setEngines.value;
  applyAllSettings({ syncUrl: true });
});

settingsCopyUrlBtn.addEventListener('click', async () => {
  updateSettingsUrlPreview();
  const url = settingsUrlPreview.value;
  try {
    await navigator.clipboard.writeText(url);
    showToast('DIRECT URL COPIED');
  } catch {
    settingsUrlPreview.select();
    showToast('URL SELECTED');
  }
});

settingsResetBtn.addEventListener('click', () => {
  const preserveMode = settings.mode;
  const preserveMap = settings.map;
  const preserveShip = settings.ship;
  Object.assign(settings, DEFAULT_SETTINGS, {
    mode: preserveMode,
    map: preserveMap,
    ship: preserveShip
  });
  applyAllSettings({ syncUrl: true });
  showToast('SETTINGS RESET');
});

settingsCloseBtn.addEventListener('click', closeSettingsModal);
settingsDoneBtn.addEventListener('click', closeSettingsModal);
settingsModal.addEventListener('click', (e) => {
  if (e.target === settingsModal) closeSettingsModal();
});

// ======================== MODE TRANSITIONS ========================
function setCameraNearClip(near) {
  if (Math.abs(camera.near - near) > 0.001) {
    camera.near = near;
    camera.updateProjectionMatrix();
  }
}

function enterMenu({ syncUrl = true, fromBoot = false } = {}) {
  transitionId++;
  closeSettingsModal();
  appMode = 'menu';
  settings.mode = 'menu';

  if (!fromBoot && loadingScreen.visible) {
    loadingScreen.hide(0);
  }

  shipShowcase.setVisible(false);
  if (environment) environment.root.visible = false;
  if (skybox) skybox.mesh.visible = false;
  if (activeShip) activeShip.group.visible = false;
  setTrailsVisible(false);

  ghostCamera.setActive(false);
  inputManager.setMode('none');
  sound.update(0, false);

  updateHangarSelectionUI();
  syncHudVisibility();
  hangarUI.classList.remove('exiting');

  if (syncUrl) syncUrlFromState();
}

async function enterFlight({ syncUrl = true, captureMouse = false, announce = true, fromBoot = false } = {}) {
  const token = ++transitionId;
  closeSettingsModal();
  if (settings.audio) sound.init();

  const shipCfg = getShipConfig(currentShipId);
  const needsEnvBuild = !environment;
  const needsSectorApply = !environment || loadedEnvironmentSectorId !== currentSector.id;
  const needsShipBuild = !activeShip || activeShipId !== currentShipId;
  const needsCompile = !flightShadersCompiled;
  const showLoader = fromBoot || needsEnvBuild || needsSectorApply || needsShipBuild || needsCompile;

  if (showLoader) {
    loadingScreen.show({
      eyebrow: `DEPLOYING // ${currentSector.name.toUpperCase()}`,
      title: 'LOADING FLIGHT',
      status: 'Initializing nebula skybox & sector atmosphere...',
      percent: 16
    });
    await nextPaint();
    if (token !== transitionId) return;
  }

  ensureSkybox();
  skybox.applySector(currentSector);

  if (showLoader && (needsEnvBuild || needsSectorApply)) {
    loadingScreen.update(
      40,
      needsEnvBuild
        ? 'Generating planets, asteroid field & derelict megastructures...'
        : `Building ${currentSector.name} planetary bodies & orbital structures...`
    );
    await nextPaint();
    if (token !== transitionId) return;
  }

  const env = ensureSpaceEnvironment();
  if (loadedEnvironmentSectorId !== currentSector.id) {
    env.applySector(currentSector);
    loadedEnvironmentSectorId = currentSector.id;
  }

  if (showLoader && needsShipBuild) {
    loadingScreen.update(72, `Assembling ${shipCfg.callsign} hull, PBR maps & thrusters...`);
    await nextPaint();
    if (token !== transitionId) return;
  }

  appMode = 'flight';
  settings.mode = 'flight';
  mountShip(currentShipId);

  shipShowcase.setVisible(false);
  env.root.visible = true;
  skybox.mesh.visible = true;
  activeShip.group.visible = true;
  setTrailsVisible(true);

  flight.resetPosition(currentSector.spawn);
  activeShip.shield?.reset();
  setCameraNearClip(0.25);
  ghostCamera.setActive(false);
  cameraRig.setMode('flight');
  cameraRig.snapToFlight(flight, settings.fov);
  inputManager.setMode('flight');
  syncVisualPipeline();

  // Reset engine trails & sync environment at launch position
  activeShip.group.position.copy(flight.position);
  activeShip.group.quaternion.copy(flight.quaternion);
  activeShip.group.updateMatrixWorld(true);
  for (const t of activeTrails) {
    t.anchor.getWorldPosition(_tmpWorldPos);
    t.trail.reset(_tmpWorldPos);
  }
  env.update(0.016, flight.position);

  if (showLoader) {
    loadingScreen.update(92, 'Compiling WebGL shaders & shadow maps...');
    await nextPaint();
    if (token !== transitionId) return;
    renderer.compile(scene, camera);
    flightShadersCompiled = true;
    cameraRig.snapToFlight(flight, settings.fov);
    lightingRig.update(0.016, flight.position, environment);
    if (skybox) skybox.update(0.016, camera.position);
    composer.render();
  }

  hangarUI.classList.add('hidden');
  shipViewHUD.classList.add('hidden');
  flightHUD.classList.toggle('hidden', !settings.hud);

  // Only attempt pointer lock synchronously when we didn't yield through an async loader
  if (!showLoader && captureMouse && !isMobile) {
    inputManager.requestMouseCapture();
  }

  if (showLoader) {
    await loadingScreen.hide(110);
    if (token !== transitionId) return;
  }

  if (announce) {
    showToast(`${activeShip.config.callsign} // ${currentSector.name}`);
  }
  if (syncUrl) syncUrlFromState();
}

async function enterShipView({
  syncUrl = true,
  focusShipId = null,
  useInitialUrlOverrides = false,
  announce = true,
  fromBoot = false
} = {}) {
  const token = ++transitionId;
  closeSettingsModal();

  const needsBuild = !shipShowcase.built;
  const needsCompile = !shipViewShadersCompiled;
  const showLoader = fromBoot || needsBuild || needsCompile;

  if (showLoader) {
    loadingScreen.show({
      eyebrow: 'TEST ARENA // UNREAL GRID',
      title: 'LOADING SHIP VIEW',
      status: 'Preparing prototyping grid & display bays...',
      percent: 14
    });
    await nextPaint();
    if (token !== transitionId) return;
  }

  if (needsBuild) {
    await shipShowcase.ensureBuiltAsync((pct, msg) => {
      if (token === transitionId) loadingScreen.update(pct, msg);
    }, nextPaint);
    if (token !== transitionId) return;
  }

  appMode = 'shipview';
  settings.mode = 'shipview';

  // Hide space world & player flight ship so only the UE-style test arena renders
  if (environment) environment.root.visible = false;
  if (activeShip) activeShip.group.visible = false;
  setTrailsVisible(false);

  shipShowcase.setVisible(true);
  if (useInitialUrlOverrides && settings.rotY != null) {
    shipShowcase.setRotationAngle(settings.rotY);
  }

  setCameraNearClip(0.1);
  inputManager.setMode('shipview');
  ghostCamera.setActive(true);
  syncVisualPipeline();

  // Place ghost camera deterministically
  if (useInitialUrlOverrides && settings.cam) {
    const camPos = new THREE.Vector3(...settings.cam);
    const defaultTarget =
      urlMeta.shipExplicit && !urlMeta.shipOverviewRequested
        ? shipShowcase.getBayByShipId(settings.ship).position.clone()
        : new THREE.Vector3(0, 4.6, 0);
    const lookTarget = settings.look ? new THREE.Vector3(...settings.look) : defaultTarget;
    ghostCamera.setPose(camPos, lookTarget);
    updateShipViewBayHighlight(urlMeta.shipExplicit && !urlMeta.shipOverviewRequested ? settings.ship : 'all');
  } else if (focusShipId && focusShipId !== 'all') {
    focusShipBay(focusShipId, false);
  } else {
    const overview = shipShowcase.getOverviewPose();
    ghostCamera.setPose(overview.position, overview.lookAt);
    updateShipViewBayHighlight('all');
  }

  syncHudVisibility();
  syncShipViewHudControls();

  if (showLoader) {
    loadingScreen.update(94, 'Compiling studio PBR shaders & shadow maps...');
    await nextPaint();
    if (token !== transitionId) return;
    renderer.compile(scene, camera);
    shipViewShadersCompiled = true;
    shipShowcase.update(0.016, {
      rotate: false,
      rotSpeed: settings.rotSpeed,
      engines: settings.engines,
      cameraPos: camera.position
    });
    composer.render();
    await loadingScreen.hide(110);
    if (token !== transitionId) return;
  }

  if (announce) {
    showToast('SHIP VIEW // TEST ARENA');
  }
  if (syncUrl) syncUrlFromState();
}

// ======================== BUTTON & HOTKEY BINDINGS ========================
launchBtn.addEventListener('click', () => enterFlight({ syncUrl: true, captureMouse: true, announce: true }));
shipViewBtn.addEventListener('click', () => enterShipView({ syncUrl: true, focusShipId: 'all', announce: true }));
menuSettingsBtn.addEventListener('click', openSettingsModal);

btnHangar.addEventListener('click', () => enterMenu({ syncUrl: true }));
btnFlightShipView.addEventListener('click', () =>
  enterShipView({ syncUrl: true, focusShipId: currentShipId, announce: true })
);
btnFlightSettings.addEventListener('click', openSettingsModal);

btnSector.addEventListener('click', () => {
  sound.init();
  selectSector(currentSectorIndex + 1, true, { syncUrl: true });
});
btnInvert.addEventListener('click', () => {
  settings.invertY = !settings.invertY;
  applyAllSettings({ syncUrl: true });
});
btnTouchToggle.addEventListener('click', () => {
  settings.touchControls = settings.touchControls === 'on' ? 'off' : 'on';
  applyAllSettings({ syncUrl: true });
});
btnMute.addEventListener('click', () => {
  sound.init();
  sound.setMuted(!sound.muted);
  iconSoundOn.classList.toggle('hidden', sound.muted);
  iconSoundOff.classList.toggle('hidden', !sound.muted);
});

// Ship View HUD buttons
svBtnRotate.addEventListener('click', () => {
  settings.rotate = !settings.rotate;
  applyAllSettings({ syncUrl: true });
});
svBtnLighting.addEventListener('click', () => {
  settings.lighting = settings.lighting === 'studio' ? 'gothic' : 'studio';
  applyAllSettings({ syncUrl: true });
});
svBtnEngines.addEventListener('click', () => {
  const order = ['off', 'idle', 'boost'];
  const next = order[(order.indexOf(settings.engines) + 1) % order.length];
  settings.engines = next;
  applyAllSettings({ syncUrl: true });
});
svBtnSettings.addEventListener('click', openSettingsModal);
svBtnFly.addEventListener('click', () => {
  selectShip(activeShowcaseShipId, { syncUrl: false });
  enterFlight({ syncUrl: true, captureMouse: true, announce: true });
});
svBtnMenu.addEventListener('click', () => {
  selectShip(activeShowcaseShipId, { syncUrl: false });
  enterMenu({ syncUrl: true });
});

// Global hotkeys (Ship View quick-jumps + Settings Escape)
window.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

  if (e.code === 'Escape' && !settingsModal.classList.contains('hidden')) {
    closeSettingsModal();
    return;
  }

  if (appMode === 'shipview' && settingsModal.classList.contains('hidden') && !e.repeat) {
    if (e.code === 'Digit0') {
      const pose = shipShowcase.getOverviewPose();
      ghostCamera.flyTo(pose.position, pose.lookAt);
      updateShipViewBayHighlight('all');
    } else if (e.code === 'Digit1' && SHIP_ROSTER[0]) {
      focusShipBay(SHIP_ROSTER[0].id, true);
    } else if (e.code === 'Digit2' && SHIP_ROSTER[1]) {
      focusShipBay(SHIP_ROSTER[1].id, true);
    } else if (e.code === 'Digit3' && SHIP_ROSTER[2]) {
      focusShipBay(SHIP_ROSTER[2].id, true);
    } else if (e.code === 'KeyR') {
      settings.rotate = !settings.rotate;
      applyAllSettings({ syncUrl: true });
    } else if (e.code === 'KeyT') {
      settings.lighting = settings.lighting === 'studio' ? 'gothic' : 'studio';
      applyAllSettings({ syncUrl: true });
    }
  }
});

// ======================== INITIAL BOOT FROM URL ========================
applyAccentColor(currentSector.accent);
hudSectorEl.textContent = currentSector.name.toUpperCase();
hudSectorDotEl.style.background = currentSector.accent;
if (selectedSectorSubEl) {
  selectedSectorSubEl.textContent = currentSector.subtitle.toUpperCase();
}
if (selectedMapDescEl) {
  selectedMapDescEl.textContent = currentSector.description || '';
}
selectShip(currentShipId, { syncUrl: false });
applyAllSettings({ syncUrl: false });

async function bootApp() {
  if (settings.mode === 'flight') {
    await enterFlight({ syncUrl: false, captureMouse: false, announce: false, fromBoot: true });
  } else if (settings.mode === 'shipview') {
    const initialFocus = urlMeta.shipExplicit && !urlMeta.shipOverviewRequested ? settings.ship : 'all';
    await enterShipView({
      syncUrl: false,
      focusShipId: initialFocus,
      useInitialUrlOverrides: true,
      announce: false,
      fromBoot: true
    });
  } else {
    loadingScreen.update(78, 'Preparing command menu...');
    enterMenu({ syncUrl: false, fromBoot: true });
    await nextPaint();
    await loadingScreen.hide(120);
  }
}

bootApp();

// ======================== RESIZE HANDLER ========================
function onResize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  composer.setSize(w, h);
  bloomPass.setSize(w, h);
}
window.addEventListener('resize', onResize);

// ======================== RUNTIME INSPECTION / AGENTIC TEST HANDLE ========================
const runtimeApi = {
  getState: () => ({
    mode: appMode,
    settings: { ...settings },
    sector: currentSector.id,
    ship: appMode === 'shipview' ? activeShowcaseShipId : currentShipId,
    cameraPos: camera.position.toArray().map((n) => Number(n.toFixed(3))),
    url: buildCurrentUrl()
  }),
  enterMenu: () => enterMenu({ syncUrl: true }),
  enterFlight: () => enterFlight({ syncUrl: true, captureMouse: false, announce: false }),
  enterShipView: (focusShipId = 'all') => enterShipView({ syncUrl: true, focusShipId, announce: false }),
  selectMap: (mapIdOrIdx) => selectSector(resolveMapIndex(mapIdOrIdx), false, { syncUrl: true }),
  selectShip: (shipId) => {
    selectShip(shipId, { syncUrl: true });
    if (appMode === 'shipview') focusShipBay(shipId, false);
  }
};

if (import.meta.env.DEV) {
  window.__drift = {
    ...runtimeApi,
    renderer,
    scene,
    camera,
    composer,
    get environment() {
      return environment;
    },
    shipShowcase,
    ghostCamera,
    get skybox() {
      return skybox;
    },
    lightingRig,
    flight,
    cameraRig,
    perf,
    getShip: () => activeShip,
    getTrails: () => activeTrails,
    rebake: () => {
      skybox?.rebake?.();
      environment?.rebake?.();
    },
    profile: async (opts) => {
      const { runFrameProfile } = await import('./debug/frameProfiler.js');
      return runFrameProfile(window.__drift, opts);
    }
  };
} else {
  window.__drift = runtimeApi;
}

// ======================== MAIN ANIMATION LOOP ========================
const clock = new THREE.Clock();
let elapsed = 0;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);

  // Traditional static starting menu or mid-transition load: pause 3D loop until scene is ready
  if (appMode === 'menu' || loadingScreen.visible) {
    return;
  }

  perf.beginFrame();
  elapsed += dt;

  if (appMode === 'shipview') {
    ghostCamera.update(dt, settings.fov);
    shipShowcase.update(dt, {
      rotate: settings.rotate,
      rotSpeed: settings.rotSpeed,
      engines: settings.engines,
      cameraPos: camera.position
    });

    const nearest = shipShowcase.getNearestBay(camera.position);
    if (nearest) {
      activeShowcaseShipId = nearest.id;
      svNearestCallsignEl.textContent = nearest.config.callsign;
      svNearestNameEl.textContent = nearest.config.name;
    }

    if (settings.lighting === 'gothic') {
      lightingRig.update(dt, nearest ? nearest.position : camera.position, null);
      if (skybox) skybox.update(dt, camera.position);
    }
    sound.update(0, false);
  } else {
    const input = inputManager.getState();
    environment.update(dt, flight.position);
    const activeCollider = activeShip.getActiveCollider();
    const collisionResolver = activeCollider
      ? (pos, quat, outContact) => environment.resolveShipCollision(activeCollider, pos, quat, outContact)
      : null;
    const impact = flight.update(dt, input, collisionResolver);
    if (impact) {
      activeShip.triggerShieldImpact(impact.point, flight.position, flight.quaternion, impact.intensity);
      cameraRig.triggerImpact(impact.intensity, impact.normal);
      sound.playShieldImpact(impact.intensity);
    }
    cameraRig.update(dt, elapsed, flight, flight.isBoosting, settings.fov);

    // Update HUD telemetry & subtle dynamic reticle
    const displayKnots = Math.round(flight.speed * 10);
    hudSpeedEl.textContent = String(displayKnots);
    hudThrottleFillEl.style.width = `${Math.round(flight.throttleNorm * 100)}%`;

    const aim = inputManager.getMouseAim();
    const rx = aim ? aim.x * RETICLE_AIM_RADIUS_PX : flight.smoothSteerX * 26;
    const ry = aim ? -aim.y * RETICLE_AIM_RADIUS_PX : -flight.smoothSteerY * 22;
    const rScale = flight.isBoosting ? 1.18 : 1.0;
    captureHintEl.classList.toggle('visible', !isMobile && !aim);
    flightReticleEl.style.transform = `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0) scale(${rScale})`;

    // Sync ship transform, engine plumes, and ribbon contrails
    activeShip.group.position.copy(flight.position);
    activeShip.group.quaternion.copy(flight.quaternion);
    activeShip.update(dt, flight.throttleNorm);
    activeShip.group.updateMatrixWorld(true);

    for (const item of activeTrails) {
      item.anchor.getWorldPosition(_tmpWorldPos);
      item.anchor.getWorldDirection(_tmpAftDir);
      item.trail.update(
        _tmpWorldPos,
        _tmpAftDir,
        camera.position,
        flight.throttleNorm,
        dt,
        null
      );
    }

    lightingRig.update(dt, flight.position, environment);
    if (skybox) skybox.update(dt, camera.position);
    sound.update(flight.throttleNorm, true);
  }

  gradePass.uniforms.uTime.value = elapsed;

  perf.markUpdate();
  composer.render();
  perf.endFrame();
}

animate();
