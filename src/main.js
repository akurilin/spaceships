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
  resolveMapIndex,
  resolveDevView
} from './config/settings.js';
import { createNebulaSkybox } from './world/skybox.js';
import { VolumetricCloudPass, FilteredRenderPass } from './world/volumetricNebula.js';
import { SpaceEnvironment } from './world/environment.js';
import { ShipShowcaseEnvironment } from './world/shipShowcase.js';
import {
  DEV_VISUALIZERS,
  ObjectsShowcaseEnvironment,
  PlanetsShowcaseEnvironment,
  AsteroidsShowcaseEnvironment
} from './world/devShowcases.js';
import {
  NebulaeShowcaseEnvironment,
  NEBULA_SUNSET_SECTOR,
  NEBULA_DEEP_SPACE_SECTOR
} from './world/nebulaShowcase.js';
import { DynamicLightingRig } from './world/dynamicLighting.js';
import { SHIP_ROSTER, buildSpaceship } from './ships/shipBuilder.js';
import { EngineRibbonTrail, enginePlumeLevel } from './ships/exhaustEffects.js';
import { FlightController } from './flight/flightController.js';
import { MouseAimController } from './flight/mouseAim.js';
import { VirtualJoystickController } from './flight/virtualJoystick.js';
import { CameraRig } from './flight/cameraRig.js';
import {
  WarpArrivalEffect,
  WARP_MIN_DURATION,
  WARP_START_SCALE_XY,
  WARP_START_SCALE_Z,
  WARP_PEAK_FOV_KICK,
  WARP_CAMERA_PULLBACK
} from './flight/warpArrival.js';
import {
  BeaconWarpDrive,
  BEACON_WARP_CHARGE_TIME
} from './flight/beaconWarp.js';
import { PlanetAvoidanceAutopilot } from './flight/planetAvoidance.js';
import { GhostCameraController } from './flight/ghostCamera.js';
import { InputManager } from './input/inputManager.js';
import { SoundEngine } from './audio/soundEngine.js';
import { PerfOverlay } from './debug/perfOverlay.js';
import { disposeGroupResources } from './rendering/disposeGroupResources.js';
import { createMainMenu } from './ui/mainMenu.js';
import { createFlightHud } from './ui/flightHud.js';
import { createObjectInspector } from './ui/objectInspector.js';
import { createWarpBeaconHud } from './ui/warpBeaconHud.js';
import { createPauseMenu } from './ui/pauseMenu.js';
import { createLevelEditor } from './editor/levelEditor.js';
import { resolveMapAnchors, resolveSiteWorldAnchor } from './config/mapSchema.js';

// Dark gothic grade: desaturated, crushed blacks, cold shadows / bone-tinted highlights,
// heavy vignette and film grain. Applied after bloom so every sector shares the mood.
const GRADE_SATURATION = 0.72; // 1 = untouched, 0 = monochrome
const GRADE_CONTRAST_GAMMA = 1.18; // >1 sinks the shadows and mids
const GRADE_VIGNETTE = 1.05; // strength of the corner falloff
const GRADE_VIGNETTE_FLOOR = 0.22; // darkest the corners can get (multiplier)
const GRADE_GRAIN = 0.035;
// Split-tone targets: shadows lean cold iron-blue, highlights lean old bone/parchment
const GRADE_SHADOW_TONE = [0.78, 0.86, 1.0];
const GRADE_HIGHLIGHT_TONE = [1.04, 0.99, 0.9];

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
    uShadowTone: { value: new THREE.Vector3(...GRADE_SHADOW_TONE) },
    uHighlightTone: { value: new THREE.Vector3(...GRADE_HIGHLIGHT_TONE) }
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

/*
 * Two-pass rendering for real-scale space:
 *
 *   farScene  (skybox + planets/moons)  farCamera: same pose & FOV, near/far refit every frame
 *        │                               around the bodies (e.g. 20,000 → 4e7 u)
 *        ▼   clear depth
 *   scene     (ship, debris, fields)     camera: 0.25 → 22,000 u
 *        ▼
 *   bloom → grade
 *
 * One depth buffer can't span 0.25 u cockpit detail and a planet 1,000 km away, so the far
 * pass is drawn first and the near pass composites over it.
 */
const farScene = new THREE.Scene();
const farCamera = new THREE.PerspectiveCamera(settings.fov, camera.aspect, 1, 1e6);

// Floating origin: once the ship is this far from (0,0,0) the whole world is shifted back so
// it sits at the origin again, keeping float32 GPU positions precise (see rebaseWorldOrigin)
const REBASE_DISTANCE = 4000;
// Local asteroid/debris/dust fields fade out between these mini-warp speeds (u/s), since at
// hundreds of km/s they'd only flicker past for a single frame
const FIELD_FADE_START_SPEED = 2500;
const FIELD_FADE_END_SPEED = 8000;
// Extra hyperspeed drone level added at full interplanetary cruise (level is 0..1 otherwise)
const INTERPLANETARY_DRONE_BOOST = 0.45;

// Post-processing pipeline (Far pass → Near pass → [Volumetric cloud → Near transparents] →
// Bloom + Painterly Grade). The bracketed passes only run on maps with a volumetric cloud bank.
const composer = new EffectComposer(renderer);
// The cloud pass reads the near scene's depth, so both ping-pong targets carry a depth texture
for (const rt of [composer.renderTarget1, composer.renderTarget2]) {
  rt.depthTexture = new THREE.DepthTexture(rt.width, rt.height);
}
composer.addPass(new RenderPass(farScene, farCamera));
const nearRenderPass = new FilteredRenderPass(scene, camera);
nearRenderPass.clear = false;
nearRenderPass.clearDepth = true;
composer.addPass(nearRenderPass);

function getActiveNebula() {
  if (appMode === 'flight' && environment?.root.visible) return environment.nebula ?? null;
  if (appMode === 'shipview' && activeDevView === 'nebulae' && nebulaeShowcase.root.visible) {
    return nebulaeShowcase.nebula ?? null;
  }
  return null;
}

const cloudPass = new VolumetricCloudPass(getActiveNebula, camera, { isMobile });
cloudPass.enabled = false;
composer.addPass(cloudPass);
// Plumes, trails, shield & dust write no depth, so they're drawn after the cloud (see volumetricNebula.js)
const nearTransparentPass = new FilteredRenderPass(scene, camera);
nearTransparentPass.clear = false;
nearTransparentPass.clearDepth = false;
nearTransparentPass.filter = 'transparent';
nearTransparentPass.enabled = false;
composer.addPass(nearTransparentPass);

const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  currentSector.bloomStrength,
  0.55,
  currentSector.bloomThreshold
);
composer.addPass(bloomPass);

const gradePass = new ShaderPass(GothicGradeShader);
composer.addPass(gradePass);

/** Matches the far camera to the main one, refits its clip planes, then renders all passes. */
function renderFrame() {
  camera.updateMatrixWorld();
  farCamera.position.copy(camera.position);
  farCamera.quaternion.copy(camera.quaternion);
  if (farCamera.fov !== camera.fov || farCamera.aspect !== camera.aspect) {
    farCamera.fov = camera.fov;
    farCamera.aspect = camera.aspect;
    farCamera.updateProjectionMatrix();
  }
  if (environment) environment.syncFarCamera(farCamera, window.innerHeight);
  farCamera.updateMatrixWorld();
  // Split the near scene around the cloud only when there's an active volumetric cloud bank
  const cloudOn = cloudPass.isActive();
  nearRenderPass.filter = cloudOn ? 'opaque' : null;
  cloudPass.enabled = cloudOn;
  nearTransparentPass.enabled = cloudOn;
  composer.render();
}

/**
 * Shifts the world so the ship is back at the origin. Everything holding an absolute position
 * (ship, camera rig, contrails, environment) moves by the same vector, so nothing visibly
 * changes — only the numbers get small again.
 */
const _rebaseShift = new THREE.Vector3();
function rebaseWorldOrigin(force = false) {
  if (!force && flight.position.lengthSq() < REBASE_DISTANCE * REBASE_DISTANCE) return;
  if (flight.position.lengthSq() < 1e-4) return;
  _rebaseShift.copy(flight.position).negate();
  flight.position.set(0, 0, 0);
  cameraRig.shiftFrame(_rebaseShift);
  for (const item of activeTrails) item.trail.shift(_rebaseShift);
  beaconWarp.shiftFrame(_rebaseShift);
  warpArrival.originPos.add(_rebaseShift);
  environment.rebase(_rebaseShift);
}

// ======================== DYNAMIC REAL-TIME LIGHTING & SHADOWS ========================
const lightingRig = new DynamicLightingRig(scene, renderer, currentSector, isMobile);

// ======================== WORLD, SKYBOX & DEVELOPER VISUALIZERS (LAZY) ========================
let skybox = null;
let environment = null;
let loadedEnvironmentSectorId = null;
let flightShadersCompiled = false;
const shipShowcase = new ShipShowcaseEnvironment(scene, renderer, isMobile, {
  mergeMeshes: settings.mergeMeshes
});
const objectsShowcase = new ObjectsShowcaseEnvironment(scene, renderer, isMobile, {
  mergeMeshes: settings.mergeMeshes
});
const planetsShowcase = new PlanetsShowcaseEnvironment(scene, renderer, isMobile, {
  bakeShaders: settings.bakeShaders
});
const asteroidsShowcase = new AsteroidsShowcaseEnvironment(scene, renderer, isMobile);
const nebulaeShowcase = new NebulaeShowcaseEnvironment(scene, renderer, isMobile);

const devShowcases = {
  ships: shipShowcase,
  objects: objectsShowcase,
  planets: planetsShowcase,
  asteroids: asteroidsShowcase,
  nebulae: nebulaeShowcase
};
const devShadersCompiled = {
  ships: false,
  objects: false,
  planets: false,
  asteroids: false,
  nebulae: false
};
let activeDevView = resolveDevView(settings.view);
let activeDevStepIndex = 0;

function getActiveShowcase() {
  return devShowcases[activeDevView] || shipShowcase;
}

function ensureSkybox() {
  if (!skybox) {
    skybox = createNebulaSkybox(currentSector, {
      renderer,
      isMobile,
      bake: settings.bakeShaders
    });
    farScene.add(skybox.mesh);
  }
  return skybox;
}

function ensureSpaceEnvironment() {
  ensureSkybox();
  if (!environment) {
    environment = new SpaceEnvironment(scene, currentSector, {
      renderer,
      isMobile,
      farScene,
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
const mouseAim = new MouseAimController();
const virtualJoystick = new VirtualJoystickController();
const cameraRig = new CameraRig(camera);
const warpArrival = new WarpArrivalEffect(scene, { duration: settings.warpDuration });
const sound = new SoundEngine({ enabled: settings.audio });
const beaconWarp = new BeaconWarpDrive(scene);
const planetAvoidance = new PlanetAvoidanceAutopilot();
let lastPlanetImpact = false;

/** Drop out of beacon warp & clear avoidance autopilot instantly (map/ship change, leaving flight). */
function resetHyperspeed() {
  beaconWarp.reset();
  planetAvoidance.reset();
  lastPlanetImpact = false;
  sound.stopHyperspeed();
}

const _tmpWorldPos = new THREE.Vector3();
const _tmpAftDir = new THREE.Vector3();
const _warpInput = { steerX: 0, steerY: 0, throttle: 0, strafe: 0, roll: 0, directRate: false, crispBrake: false };
const _aimInput = { steerX: 0, steerY: 0, throttle: 0, strafe: 0, roll: 0, directRate: true, crispBrake: false };
const _vjoyInput = { steerX: 0, steerY: 0, throttle: 0, strafe: 0, roll: 0, directRate: true, crispBrake: true };
const _avoidInput = { steerX: 0, steerY: 0, throttle: 0, strafe: 0, roll: 0, directRate: false, crispBrake: false };
const _idleAvoidState = Object.freeze({ active: false, strength: 0, steerX: 0, steerY: 0, bodyName: '' });

function resetMouseSteering() {
  mouseAim.syncTo(flight.bodyQuaternion);
  mouseAim.active = false;
  virtualJoystick.reset();
  virtualJoystick.active = false;
}

function armWarpArrival() {
  resetHyperspeed();
  resetMouseSteering();
  beaconWarp.setAccent(currentSector.accent, activeShip?.config?.trailColor);
  const active = warpArrival.trigger(flight, currentSector.accent, activeShip?.config?.trailColor, {
    duration: settings.warpDuration
  });
  if (activeShip) {
    activeShip.group.position.copy(flight.position);
    activeShip.group.quaternion.copy(flight.quaternion);
    if (active) {
      // Match the effect's t = 0 stretch so the first rendered frame doesn't pop
      activeShip.group.scale.set(WARP_START_SCALE_XY, WARP_START_SCALE_XY, WARP_START_SCALE_Z);
    } else {
      activeShip.group.scale.set(1, 1, 1);
    }
    activeShip.group.updateMatrixWorld(true);
    for (const t of activeTrails) {
      t.anchor.getWorldPosition(_tmpWorldPos);
      t.trail.reset(_tmpWorldPos);
    }
  }
  const warpSnap = active ? { warpFovKick: WARP_PEAK_FOV_KICK, warpPullBack: WARP_CAMERA_PULLBACK } : {};
  cameraRig.snapToFlight(flight, settings.fov, warpSnap);
  if (environment) environment.update(0.016, flight.position);
  if (skybox) skybox.update(0.016, camera.position);
}

let appMode = 'menu'; // 'menu' | 'flight' | 'shipview'
let mainMenu = null; // created once the modals + selection handlers exist (see BUTTON & HOTKEY BINDINGS)
let activeShowcaseShipId = settings.ship;

// ======================== UI DOM REFERENCES ========================
const hangarUI = document.getElementById('hangar-ui');
const flightHUD = document.getElementById('flight-hud');
const shipViewHUD = document.getElementById('shipview-hud');

const flightReticleEl = document.getElementById('flight-reticle');
const flightBoresightEl = document.getElementById('flight-boresight');
const flightVjoyCenterEl = document.getElementById('flight-vjoy-center');
const flightAimTetherEl = document.getElementById('flight-aim-tether');
const captureHintEl = document.getElementById('capture-hint');
const hudToastEl = document.getElementById('hud-toast');
const touchControlsEl = document.getElementById('touch-controls');
const touchWarpBtn = document.getElementById('touch-warp');

const flightHud = createFlightHud({ root: flightHUD });

const warpBeaconHud = createWarpBeaconHud({
  root: flightHUD,
  isMobile,
  onSelectBeacon: (beacon) => triggerBeaconWarp(beacon, { fromKey: false })
});

function triggerBeaconWarp(explicitBeacon = null, { fromKey = false } = {}) {
  if (appMode !== 'flight' || !environment || warpArrival.active || isMenuPaused()) return false;
  if (beaconWarp.isBusy()) return false;

  const target = explicitBeacon || warpBeaconHud.getHoveredBeacon();
  if (!target) {
    if (fromKey) showToast('AIM AT A WARP BEACON · PRESS F');
    return false;
  }

  const res = beaconWarp.engage(target, {
    flight,
    bodies: environment.celestials,
    cameraPos: camera.position
  });
  if (!res.ok) {
    if (res.reason === 'obstructed') showToast('WARP BLOCKED // LINE OF SIGHT OBSTRUCTED');
    else if (res.reason === 'too-close') showToast('ALREADY AT BEACON');
    return false;
  }

  if (settings.audio) sound.init();
  cameraRig.setFreeLookActive(false);
  resetMouseSteering();
  showToast(`WARP LOCK // ${(target.spec?.name || target.id).toUpperCase()}`);
  return true;
}

function warpToBeaconById(beaconId) {
  if (!environment || appMode !== 'flight') return false;
  const target = environment.getWarpBeacons().find((b) => b.id === beaconId || b.siteId === beaconId);
  if (!target) return false;
  return triggerBeaconWarp(target, { fromKey: false });
}

const objectInspector = createObjectInspector({
  root: flightHUD,
  initialOpen: true,
  isBlocked: () =>
    pauseMenu.isOpen() ||
    levelEditor.isOpen() ||
    !settingsModal.classList.contains('hidden') ||
    !developerModal.classList.contains('hidden'),
  onToggle: () => syncPauseMenuState()
});

const _shipFwdTmp = new THREE.Vector3();
function teleportToSite(siteOrId, { announce = true } = {}) {
  if (!environment || appMode !== 'flight') return;
  const sites = currentSector.sites;
  const site =
    typeof siteOrId === 'string'
      ? sites.find((s) => s.id === siteOrId || String(s.beat) === siteOrId) || sites[0]
      : siteOrId || sites[0];
  if (!site) return;

  const resolved = resolveMapAnchors(currentSector);
  const anchor = resolveSiteWorldAnchor(site, resolved.celestialsById);
  const arr = site.arrival || { pos: [0, 2, 24], yaw: 0, pitch: 0 };
  const off = environment.worldOriginOffset;

  resetHyperspeed();
  warpArrival.reset(activeShip?.group);
  flight.resetPosition({
    position: [
      anchor[0] + (arr.pos?.[0] ?? 0) + off.x,
      anchor[1] + (arr.pos?.[1] ?? 0) + off.y,
      anchor[2] + (arr.pos?.[2] ?? 0) + off.z
    ],
    yaw: arr.yaw ?? 0,
    pitch: arr.pitch ?? 0,
    roll: arr.roll ?? 0
  });
  resetMouseSteering();
  activeShip?.shield?.reset();
  // Immediately rebase floating origin so the ship sits cleanly at (0,0,0) with crisp float32 precision
  rebaseWorldOrigin(true);
  if (activeShip) {
    activeShip.group.position.copy(flight.position);
    activeShip.group.quaternion.copy(flight.quaternion);
    activeShip.group.scale.set(1, 1, 1);
    activeShip.group.updateMatrixWorld(true);
    for (const t of activeTrails) {
      t.anchor.getWorldPosition(_tmpWorldPos);
      t.trail.reset(_tmpWorldPos);
    }
  }
  cameraRig.snapToFlight(flight, settings.fov);
  environment.update(0.016, flight.position);
  lightingRig.update(0.016, flight.position, environment);
  if (skybox) skybox.update(0.016, camera.position);
  renderFrame();
  if (announce) showToast(`SITE // ${site.name || site.id}`);
}

const levelEditor = createLevelEditor({
  getMap: () => currentSector,
  getShipMapPose: () => {
    if (appMode !== 'flight' || !environment) return null;
    _shipFwdTmp.set(0, 0, -1).applyQuaternion(flight.quaternion);
    const off = environment.worldOriginOffset;
    return {
      pos: [
        flight.position.x - (off ? off.x : 0),
        flight.position.y - (off ? off.y : 0),
        flight.position.z - (off ? off.z : 0)
      ],
      forward: [_shipFwdTmp.x, _shipFwdTmp.y, _shipFwdTmp.z]
    };
  },
  onMapChange: ({ kind, map }) => {
    if (!environment || loadedEnvironmentSectorId !== map.id) return;
    if (kind === 'sun') {
      if (skybox) skybox.applySector(map);
      lightingRig.applySector(map);
      environment.syncCelestialPositions(map);
    } else if (kind === 'celestials') {
      environment.syncCelestialPositions(map);
    } else if (kind === 'full') {
      environment.applySector(map);
    } else {
      environment.rebuildSiteGeometry(map, { rebuildNebula: kind !== 'object' });
    }
    if (appMode === 'flight') {
      environment.update(0.001, flight.position);
      lightingRig.update(0.001, flight.position, environment);
      if (skybox) skybox.update(0.001, camera.position);
    }
  },
  onPlaySite: async (site) => {
    if (appMode !== 'flight') {
      await enterFlight({ syncUrl: true, captureMouse: false, announce: false });
    }
    teleportToSite(site, { announce: true });
    if (!isMobile) inputManager.requestMouseCapture();
  },
  onClose: () => {
    syncHudVisibility();
    clock.getDelta();
  }
});

function openLevelEditor(initialSiteId = null) {
  pauseMenu.close();
  closeSettingsModal();
  closeDeveloperModal();
  releaseFlightPointerLock();
  levelEditor.open(initialSiteId);
  syncHudVisibility();
}

let suppressPauseOnUnlock = false;
function releaseFlightPointerLock() {
  if (document.pointerLockElement === canvas) {
    suppressPauseOnUnlock = true;
    inputManager.releaseMouseCapture();
  }
}

const pauseMenu = createPauseMenu({
  onResume: () => {
    syncHudVisibility();
    if (!isMobile && appMode === 'flight') inputManager.requestMouseCapture();
  },
  onNextSector: () => {
    sound.init();
    pauseMenu.close();
    selectSector(currentSectorIndex + 1, true, { syncUrl: true });
  },
  onToggleInvert: () => {
    settings.invertY = !settings.invertY;
    applyAllSettings({ syncUrl: true });
  },
  onToggleAudio: () => {
    settings.audio = !settings.audio;
    if (settings.audio) sound.init();
    applyAllSettings({ syncUrl: true });
  },
  onToggleLabels: () => {
    objectInspector.setToggledOn(!objectInspector.isToggledOn());
  },
  onToggleHud: () => {
    settings.hud = !settings.hud;
    syncHudVisibility();
    syncUrlFromState();
  },
  onOpenEditor: () => openLevelEditor(),
  onOpenSettings: () => openSettingsModal(),
  onOpenDeveloper: () => openDeveloperModal(),
  onReturnMenu: () => enterMenu({ syncUrl: true })
});

function syncPauseMenuState() {
  pauseMenu.sync({
    callsign: getShipConfig(currentShipId).callsign,
    sector: currentSector,
    invertY: settings.invertY,
    audioOn: settings.audio && !sound.muted,
    labelsOn: objectInspector.isToggledOn(),
    hudOn: settings.hud
  });
}

function openPauseMenu() {
  if (appMode !== 'flight') return;
  closeSettingsModal();
  closeDeveloperModal();
  releaseFlightPointerLock();
  syncPauseMenuState();
  pauseMenu.open();
  syncHudVisibility();
}

// Exiting pointer lock via Escape during desktop flight opens the minimalist Pause Menu
document.addEventListener('pointerlockchange', () => {
  resetMouseSteering();
  if (document.pointerLockElement === canvas) {
    suppressPauseOnUnlock = false;
    return;
  }
  if (suppressPauseOnUnlock) {
    suppressPauseOnUnlock = false;
    return;
  }
  // Freeze frame must never pop a menu over the view it's holding still
  if (freezeFrame) return;
  const modalOpen =
    levelEditor.isOpen() ||
    !settingsModal.classList.contains('hidden') ||
    !developerModal.classList.contains('hidden');
  if (appMode === 'flight' && !isMobile && !modalOpen && document.hasFocus() && !pauseMenu.isOpen()) {
    syncPauseMenuState();
    pauseMenu.open();
    syncHudVisibility();
  }
});

// Touch-only pause button (replaces the old top button bar); desktop pauses with Escape
const btnFlightPause = document.getElementById('btn-flight-pause');

// Developer Visualizer HUD refs
const svBadgeEl = document.getElementById('sv-badge');
const svNearestCallsignEl = document.getElementById('sv-nearest-callsign');
const svNearestNameEl = document.getElementById('sv-nearest-name');
const svSpeedReadoutEl = document.getElementById('sv-speed-readout');
const svFocusBarEl = document.getElementById('sv-focus-bar');
const svControlsHintEl = document.getElementById('sv-controls-hint');
const svCaptureHintEl = document.getElementById('sv-capture-hint');
const svBtnDev = document.getElementById('sv-btn-dev');
const svBtnRotate = document.getElementById('sv-btn-rotate');
const svRotateLabel = document.getElementById('sv-rotate-label');
const svBtnLighting = document.getElementById('sv-btn-lighting');
const svLightingLabel = document.getElementById('sv-lighting-label');
const svBtnEngines = document.getElementById('sv-btn-engines');
const svEnginesLabel = document.getElementById('sv-engines-label');
const svBtnWireframe = document.getElementById('sv-btn-wireframe');
const svWireframeLabel = document.getElementById('sv-wireframe-label');
const svBtnSettings = document.getElementById('sv-btn-settings');
const svBtnFly = document.getElementById('sv-btn-fly');
const svBtnMenu = document.getElementById('sv-btn-menu');

// Developer Sub-Menu Modal refs
const developerModal = document.getElementById('developer-modal');
const devCloseBtn = document.getElementById('dev-close-btn');
const devDoneBtn = document.getElementById('dev-done-btn');
const devEditorBtn = document.getElementById('dev-editor-btn');
const devPerfToggle = document.getElementById('dev-perf-toggle');
const devVisualizerGrid = document.getElementById('dev-visualizer-grid');
const devMapGrid = document.getElementById('dev-map-grid');

// Settings Modal refs
const settingsModal = document.getElementById('settings-modal');
const settingsCloseBtn = document.getElementById('settings-close-btn');
const settingsDoneBtn = document.getElementById('settings-done-btn');
const settingsResetBtn = document.getElementById('settings-reset-btn');
const settingsUrlPreview = document.getElementById('settings-url-preview');
const settingsCopyUrlBtn = document.getElementById('settings-copy-url');

const setSteering = document.getElementById('set-steering');
const setInvertY = document.getElementById('set-invert-y');
const setSensitivity = document.getElementById('set-sensitivity');
const valSensitivity = document.getElementById('val-sensitivity');
const setFov = document.getElementById('set-fov');
const valFov = document.getElementById('val-fov');
const setWarpDuration = document.getElementById('set-warp-duration');
const valWarpDuration = document.getElementById('val-warp-duration');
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
  const activeSc = getActiveShowcase();
  const fixedRotation =
    appMode === 'shipview' && !settings.rotate && activeSc.built
      ? activeSc.getRotationAngle()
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
  // Optional per-map grade overrides (e.g. Ember Veil keeps its saturated pinks & golds)
  const grade = sector.grade || {};
  const gu = gradePass.uniforms;
  gu.uSaturation.value = grade.saturation ?? GRADE_SATURATION;
  gu.uGamma.value = grade.gamma ?? GRADE_CONTRAST_GAMMA;
  gu.uShadowTone.value.set(...(grade.shadowTone ?? GRADE_SHADOW_TONE));
  gu.uHighlightTone.value.set(...(grade.highlightTone ?? GRADE_HIGHLIGHT_TONE));
}

function syncVisualPipeline() {
  renderer.shadowMap.enabled = settings.shadows;
  lightingRig.setShadowsEnabled(settings.shadows);
  for (const sc of Object.values(devShowcases)) {
    sc.setShadowsEnabled(settings.shadows);
  }
  bloomPass.enabled = settings.bloom;

  if (appMode === 'shipview') {
    const activeSc = getActiveShowcase();
    const isStudio = settings.lighting === 'studio';
    activeSc.setStudioLightingActive(isStudio);

    if (activeDevView === 'nebulae') {
      const nebulaSector = isStudio ? NEBULA_SUNSET_SECTOR : NEBULA_DEEP_SPACE_SECTOR;
      const sb = ensureSkybox();
      sb.applySector(nebulaSector);
      sb.mesh.visible = true;
      lightingRig.setActive(false);
      syncSectorAtmosphere(nebulaSector);
      scene.fog.density = 0;
      renderer.toneMappingExposure = 0.9;
      gradePass.enabled = isStudio && settings.grade;
    } else {
      lightingRig.setActive(!isStudio);
      if (!isStudio) {
        const sb = ensureSkybox();
        sb.applySector(currentSector);
        sb.mesh.visible = true;
      } else if (skybox) {
        skybox.mesh.visible = false;
      }

      if (isStudio) {
        if (activeSc.studioEnvRT) {
          scene.environment = activeSc.studioEnvRT.texture;
          scene.environmentIntensity = 0.85;
        }
        scene.fog.color.copy(activeSc.fogColor);
        scene.fog.density = activeSc.fogDensity;
        if (activeDevView === 'planets') {
          renderer.toneMappingExposure = 0.98;
          bloomPass.strength = 0.36;
          bloomPass.threshold = 1.08;
        } else {
          renderer.toneMappingExposure = 1.06;
          bloomPass.strength = 0.16;
          bloomPass.threshold = 1.25;
        }
        gradePass.enabled = false;
      } else {
        syncSectorAtmosphere(currentSector);
        renderer.toneMappingExposure = 0.9;
        gradePass.enabled = settings.grade;
      }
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
  syncPauseMenuState();
  mainMenu?.render();
  levelEditor.syncForMapChange();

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

    // Respawn cleanly at the new map's curated orbital vantage point with warp-in arrival
    flight.resetPosition(currentSector.spawn);
    activeShip?.shield?.reset();
    armWarpArrival();

    loadingScreen.update(82, 'Updating map atmosphere & lighting probes...');
    await nextPaint();
    if (token !== transitionId) return;

    syncVisualPipeline();
    lightingRig.update(0.016, flight.position, environment);
    if (skybox) skybox.update(0.016, camera.position);
    renderFrame();
    await loadingScreen.hide(90);
    if (token !== transitionId) return;
    sound.playWarpArrival(settings.warpDuration);
  } else {
    if (skybox) skybox.applySector(currentSector);
    syncVisualPipeline();
  }

  if (announce) {
    showToast(`MAP // ${currentSector.name}`);
  }
  if (syncUrl) syncUrlFromState();
}

// Populate Developer Visualizer Quick-Focus Bar dynamically per active visualizer
function getVisualizerPresets(viewId) {
  if (viewId === 'ships') {
    return [
      { id: 'all', key: '0', label: 'Overview' },
      ...SHIP_ROSTER.map((ship, idx) => ({
        id: ship.id,
        key: String(idx + 1),
        label: ship.callsign
      }))
    ];
  }
  const sc = devShowcases[viewId];
  return sc?.focusPresets || [{ id: 'all', key: '0', label: 'Overview' }];
}

function buildShipViewFocusBar(viewId = activeDevView) {
  svFocusBarEl.innerHTML = '';
  const presets = getVisualizerPresets(viewId);

  presets.forEach((preset) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sv-bay-btn';
    btn.dataset.focusId = preset.id;
    btn.innerHTML = `<span class="sv-key-chip">${preset.key}</span><span>${preset.label}</span>`;
    btn.addEventListener('click', () => {
      focusVisualizerPreset(preset.id, true);
    });
    svFocusBarEl.appendChild(btn);
  });

  // Add Prev / Next individual-asset stepping buttons when the arena has more bays than direct preset keys
  const sc = devShowcases[viewId];
  if (viewId !== 'ships' && sc && (sc.bays?.length || 0) > presets.length - 1) {
    const div = document.createElement('span');
    div.className = 'sv-step-divider';
    div.setAttribute('aria-hidden', 'true');
    svFocusBarEl.appendChild(div);

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'sv-bay-btn';
    prevBtn.innerHTML = `<span class="sv-key-chip">[</span><span>Prev</span>`;
    prevBtn.addEventListener('click', () => stepVisualizerBay(-1));
    svFocusBarEl.appendChild(prevBtn);

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'sv-bay-btn';
    nextBtn.innerHTML = `<span>Next</span><span class="sv-key-chip">]</span>`;
    nextBtn.addEventListener('click', () => stepVisualizerBay(1));
    svFocusBarEl.appendChild(nextBtn);
  }
}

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

function focusVisualizerPreset(focusId, glide = true) {
  if (activeDevView === 'ships') {
    if (focusId === 'all') {
      const pose = shipShowcase.getOverviewPose();
      if (glide) ghostCamera.flyTo(pose.position, pose.lookAt);
      else ghostCamera.setPose(pose.position, pose.lookAt);
      updateShipViewBayHighlight('all');
    } else {
      focusShipBay(focusId, glide);
    }
    return;
  }

  const sc = getActiveShowcase();
  const pose = focusId === 'all' ? sc.getOverviewPose() : sc.getFocusPose(focusId);
  if (glide) {
    ghostCamera.flyTo(pose.position, pose.lookAt);
  } else {
    ghostCamera.setPose(pose.position, pose.lookAt);
  }
  const bayIdx = sc.bays?.findIndex((b) => b.id === focusId) ?? -1;
  if (bayIdx >= 0) activeDevStepIndex = bayIdx;
  updateShipViewBayHighlight(focusId);
}

function stepVisualizerBay(delta) {
  const sc = getActiveShowcase();
  const bays = sc.bays || [];
  if (bays.length === 0) return;
  activeDevStepIndex = (activeDevStepIndex + delta + bays.length) % bays.length;
  const bay = bays[activeDevStepIndex];
  const pose = activeDevView === 'ships' ? shipShowcase.getShipFocusPose(bay.id) : sc.getFocusPose(bay.id);
  ghostCamera.flyTo(pose.position, pose.lookAt);
  updateShipViewBayHighlight(bay.id);
}

buildShipViewFocusBar('ships');

// ======================== DEVELOPER SUB-MENU MODAL ========================
function renderDeveloperModalCards() {
  if (!devVisualizerGrid || !devMapGrid) return;

  devVisualizerGrid.innerHTML = '';
  DEV_VISUALIZERS.forEach((viz) => {
    const isActive = appMode === 'shipview' && activeDevView === viz.id;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dev-card' + (isActive ? ' active' : '');
    btn.dataset.vizId = viz.id;
    btn.innerHTML = `
      <span class="dev-card-head">
        <span class="dev-card-title">${viz.name}</span>
        <span class="dev-card-badge">${viz.tag}</span>
      </span>
      <span class="dev-card-desc">${viz.description}</span>
    `;
    btn.addEventListener('click', () => {
      closeDeveloperModal();
      enterDevView(viz.id, { syncUrl: true, announce: true });
    });
    devVisualizerGrid.appendChild(btn);
  });

  devMapGrid.innerHTML = '';
  MAPS.forEach((map, idx) => {
    const isActive = appMode === 'flight' && currentSector.id === map.id;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dev-card' + (isActive ? ' active' : '');
    btn.dataset.mapId = map.id;
    btn.innerHTML = `
      <span class="dev-card-head">
        <span class="dev-card-title">
          <span class="sector-dot" style="background:${map.accent}"></span>
          <span>${map.name}</span>
        </span>
        <span class="dev-card-badge">${map.tag || 'MAP'}</span>
      </span>
      <span class="dev-card-desc">${map.subtitle}</span>
    `;
    btn.addEventListener('click', async () => {
      closeDeveloperModal();
      sound.init();
      await selectSector(idx, false, { syncUrl: false });
      await enterFlight({ syncUrl: true, captureMouse: false, announce: true });
    });
    devMapGrid.appendChild(btn);
  });

  if (devPerfToggle) {
    devPerfToggle.textContent = settings.perf ? 'Perf Overlay: On' : 'Perf Overlay: Off';
    devPerfToggle.classList.toggle('active', settings.perf);
  }
}

function openDeveloperModal() {
  pauseMenu.close();
  closeSettingsModal();
  releaseFlightPointerLock();
  if (document.pointerLockElement === canvas) document.exitPointerLock?.();
  renderDeveloperModalCards();
  developerModal.classList.remove('hidden');
  syncHudVisibility();
}

function closeDeveloperModal() {
  developerModal?.classList.add('hidden');
  syncHudVisibility();
}

function updateHangarSelectionUI() {
  flightHud.setShip(getShipConfig(currentShipId));
  syncPauseMenuState();
  mainMenu?.render();
}

// ======================== INPUT MANAGER & GHOST CAMERA ========================
const inputManager = new InputManager({
  canvas,
  joystickZone: document.getElementById('joystick-zone'),
  joystickBase: document.getElementById('joystick-base'),
  joystickKnob: document.getElementById('joystick-knob'),
  boostBtn: document.getElementById('touch-boost'),
  brakeBtn: document.getElementById('touch-brake'),
  warpBtn: document.getElementById('touch-warp'),
  rollLeftBtn: document.getElementById('touch-roll-left'),
  rollRightBtn: document.getElementById('touch-roll-right'),
  onHangarDrag: (dx) => {
    cameraRig.addHangarOrbit(dx);
  },
  onAllStop: () => {
    if (beaconWarp.cancel()) {
      showToast('WARP CANCELLED');
      return;
    }
    flight.cutThrottle();
  },
  onWarpTrigger: () => {
    triggerBeaconWarp(null, { fromKey: true });
  },
  onCycleTarget: () => {
    if (!isMenuPaused() && !warpArrival.active) {
      warpBeaconHud.cycleHoveredCluster(1);
    }
  },
  onWheelZoom: (deltaY) => {
    cameraRig.addZoom(deltaY);
  },
  onCenterAim: () => {
    if (settings.steeringMode === 'vjoy') {
      virtualJoystick.reset();
    } else {
      mouseAim.syncTo(flight.bodyQuaternion);
    }
  }
});

const ghostCamera = new GhostCameraController(camera, canvas, {
  moveSpeed: settings.ghostSpeed,
  sensitivity: settings.sensitivity,
  invertY: settings.invertY,
  onSpeedChange: (spd) => {
    const rounded = Math.round(spd);
    if (activeDevView === 'nebulae') {
      svSpeedReadoutEl.textContent = `${rounded} u/s`;
      return;
    }
    settings.ghostSpeed = rounded;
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
  hangarUI.classList.toggle('hidden', appMode !== 'menu');
  flightHUD.classList.toggle('hidden', !showHud || appMode !== 'flight');
  shipViewHUD.classList.toggle('hidden', !showHud || appMode !== 'shipview');
  const modalOpen =
    pauseMenu.isOpen() ||
    levelEditor.isOpen() ||
    !settingsModal.classList.contains('hidden') ||
    !developerModal.classList.contains('hidden');
  objectInspector.setEnabled(showHud && appMode === 'flight' && !levelEditor.isOpen());
  warpBeaconHud.setEnabled(showHud && appMode === 'flight' && !modalOpen);
  perf.setVisible(settings.perf && showHud, false);
  if (!showHud) {
    hudToastEl.classList.remove('visible');
  }
  syncPauseMenuState();
}

function syncShipViewHudControls() {
  const activeSc = getActiveShowcase();
  const vizMeta = DEV_VISUALIZERS.find((v) => v.id === activeDevView) || DEV_VISUALIZERS[0];
  if (svBadgeEl) svBadgeEl.textContent = vizMeta.badge;

  const isNebulae = activeDevView === 'nebulae';
  svBtnRotate.classList.toggle('hidden', isNebulae);
  svRotateLabel.textContent = settings.rotate ? 'Spin: On' : 'Spin: Off';
  svBtnRotate.classList.toggle('active', settings.rotate);

  if (isNebulae) {
    svLightingLabel.textContent = settings.lighting === 'studio' ? 'Sky: Sunset' : 'Sky: Space';
  } else {
    const lightOnLabel = activeDevView === 'planets' ? 'Light: Space' : 'Light: Studio';
    svLightingLabel.textContent = settings.lighting === 'studio' ? lightOnLabel : 'Light: Gothic';
  }
  svBtnLighting.classList.toggle('active', settings.lighting === 'gothic');

  const showEngines = activeDevView === 'ships';
  svBtnEngines.classList.toggle('hidden', !showEngines);
  svBtnFly.classList.toggle('hidden', !showEngines);
  const engText = settings.engines === 'boost' ? 'Boost' : settings.engines === 'off' ? 'Off' : 'Idle';
  svEnginesLabel.textContent = `Engines: ${engText}`;
  svBtnEngines.classList.toggle('active', settings.engines === 'boost');

  const showWire = Boolean(activeSc.supportsWireframe);
  svBtnWireframe.classList.toggle('hidden', !showWire);
  const wireOn = Boolean(activeSc.wireframe);
  const wirePrefix = isNebulae ? 'Bounds' : 'Wire';
  svWireframeLabel.textContent = `${wirePrefix}: ${wireOn ? 'On' : 'Off'}`;
  svBtnWireframe.classList.toggle('active', wireOn);

  svSpeedReadoutEl.textContent = isNebulae
    ? `${Math.round(ghostCamera.moveSpeed)} u/s`
    : `${Math.round(settings.ghostSpeed)} m/s`;
  if (devPerfToggle) {
    devPerfToggle.textContent = settings.perf ? 'Perf Overlay: On' : 'Perf Overlay: Off';
    devPerfToggle.classList.toggle('active', settings.perf);
  }
}

function applyAllSettings({ syncUrl = false } = {}) {
  // Controls
  inputManager.invertY = settings.invertY;
  inputManager.sensitivity = settings.sensitivity;

  if (activeDevView !== 'nebulae') {
    ghostCamera.setMoveSpeed(settings.ghostSpeed);
  }
  ghostCamera.setSensitivity(settings.sensitivity);
  ghostCamera.setInvertY(settings.invertY);

  // Touch Controls
  touchControlsEl.classList.toggle('visible', settings.touchControls === 'on');
  touchControlsEl.classList.toggle('force-off', settings.touchControls === 'off');
  flightHUD.classList.toggle('touch-active', settings.touchControls === 'on');

  // Audio
  // Only an audio setting change touches the engine's mute state.
  if (sound.enabled !== settings.audio) {
    sound.enabled = settings.audio;
    sound.setMuted(!settings.audio);
    if (sound.enabled) sound.init();
  }

  // Perf & HUD
  syncHudVisibility();

  // Visuals & Ship View HUD
  syncVisualPipeline();
  syncShipViewHudControls();

  // Sync Settings Modal inputs
  if (setSteering) setSteering.value = settings.steeringMode;
  setInvertY.checked = settings.invertY;
  setSensitivity.value = String(settings.sensitivity);
  valSensitivity.textContent = `${Number(settings.sensitivity).toFixed(2)}x`;
  setFov.value = String(Math.round(settings.fov));
  valFov.textContent = `${Math.round(settings.fov)}°`;
  warpArrival.setDuration(settings.warpDuration);
  if (setWarpDuration) {
    setWarpDuration.value = String(Number(settings.warpDuration).toFixed(1));
    valWarpDuration.textContent = settings.warpDuration <= WARP_MIN_DURATION ? 'Off' : `${Number(settings.warpDuration).toFixed(1)}s`;
  }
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
  pauseMenu.close();
  releaseFlightPointerLock();
  if (document.pointerLockElement === canvas) document.exitPointerLock?.();
  updateSettingsUrlPreview();
  settingsModal.classList.remove('hidden');
  syncHudVisibility();
}

function closeSettingsModal() {
  settingsModal.classList.add('hidden');
  syncHudVisibility();
}

// Bind Settings Modal inputs
setSteering?.addEventListener('change', () => {
  settings.steeringMode = setSteering.value;
  resetMouseSteering();
  applyAllSettings({ syncUrl: true });
});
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
setWarpDuration?.addEventListener('input', () => {
  settings.warpDuration = Number(setWarpDuration.value);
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
  pauseMenu.close();
  levelEditor.close();
  releaseFlightPointerLock();
  closeSettingsModal();
  closeDeveloperModal();
  appMode = 'menu';
  settings.mode = 'menu';

  if (!fromBoot && loadingScreen.visible) {
    loadingScreen.hide(0);
  }

  for (const sc of Object.values(devShowcases)) {
    sc.setVisible(false);
  }
  warpArrival.reset(activeShip?.group);
  resetHyperspeed();
  if (environment) environment.root.visible = false;
  if (skybox) skybox.mesh.visible = false;
  if (activeShip) activeShip.group.visible = false;
  setTrailsVisible(false);

  ghostCamera.setActive(false);
  inputManager.setMode('none');
  sound.update(0, false);

  syncHudVisibility();
  hangarUI.classList.remove('exiting');
  mainMenu.show();

  if (syncUrl) syncUrlFromState();
}

async function enterFlight({ syncUrl = true, captureMouse = false, announce = true, fromBoot = false } = {}) {
  const token = ++transitionId;
  pauseMenu.close();
  closeSettingsModal();
  closeDeveloperModal();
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

  for (const sc of Object.values(devShowcases)) {
    sc.setVisible(false);
  }
  env.root.visible = true;
  skybox.mesh.visible = true;
  activeShip.group.visible = true;
  setTrailsVisible(true);

  let flightSpawn = currentSector.spawn;
  if (fromBoot && settings.cam) {
    let yaw = currentSector.spawn?.yaw || 0;
    let pitch = currentSector.spawn?.pitch || 0;
    if (settings.look) {
      const dx = settings.look[0] - settings.cam[0];
      const dy = settings.look[1] - settings.cam[1];
      const dz = settings.look[2] - settings.cam[2];
      const len = Math.hypot(dx, dy, dz) || 1;
      pitch = Math.asin(THREE.MathUtils.clamp(dy / len, -1, 1));
      yaw = Math.atan2(-dx / len, -dz / len);
    }
    flightSpawn = { position: settings.cam, yaw, pitch, roll: 0 };
  }
  flight.resetPosition(flightSpawn);
  activeShip.shield?.reset();
  setCameraNearClip(0.25);
  ghostCamera.setActive(false);
  cameraRig.setMode('flight');
  inputManager.setMode('flight');
  syncVisualPipeline();

  // Arm relativistic warp-in arrival ending cleanly on the sector's spawn vantage
  armWarpArrival();

  if (showLoader) {
    loadingScreen.update(92, 'Compiling WebGL shaders & shadow maps...');
    await nextPaint();
    if (token !== transitionId) return;
    renderer.compile(scene, camera);
    flightShadersCompiled = true;
    lightingRig.update(0.016, flight.position, environment);
    if (skybox) skybox.update(0.016, camera.position);
    renderFrame();
  }

  syncHudVisibility();

  // Only attempt pointer lock synchronously when we didn't yield through an async loader
  if (!showLoader && captureMouse && !isMobile) {
    inputManager.requestMouseCapture();
  }

  if (showLoader) {
    await loadingScreen.hide(110);
    if (token !== transitionId) return;
  }
  sound.playWarpArrival(settings.warpDuration);

  if (announce) {
    showToast(`${activeShip.config.callsign} // ${currentSector.name}`);
  }
  if (syncUrl) syncUrlFromState();
}

async function enterDevView(
  viewId = 'ships',
  {
    syncUrl = true,
    focusId = null,
    useInitialUrlOverrides = false,
    announce = true,
    fromBoot = false
  } = {}
) {
  const resolvedView = resolveDevView(viewId);
  const showcase = devShowcases[resolvedView] || shipShowcase;
  const vizMeta = DEV_VISUALIZERS.find((v) => v.id === resolvedView) || DEV_VISUALIZERS[0];

  const token = ++transitionId;
  pauseMenu.close();
  releaseFlightPointerLock();
  closeSettingsModal();
  closeDeveloperModal();

  const needsBuild = !showcase.built;
  const needsCompile = !devShadersCompiled[resolvedView];
  const showLoader = fromBoot || needsBuild || needsCompile;

  if (showLoader) {
    loadingScreen.show({
      eyebrow: `DEVELOPER // ${vizMeta.badge}`,
      title: `LOADING ${vizMeta.name.toUpperCase()}`,
      status: 'Preparing test arena & display bays...',
      percent: 14
    });
    await nextPaint();
    if (token !== transitionId) return;
  }

  if (needsBuild) {
    await showcase.ensureBuiltAsync((pct, msg) => {
      if (token === transitionId) loadingScreen.update(pct, msg);
    }, nextPaint);
    if (token !== transitionId) return;
  }

  activeDevView = resolvedView;
  activeDevStepIndex = 0;
  appMode = 'shipview';
  settings.mode = 'shipview';
  settings.view = resolvedView;

  // Hide space world, player flight ship & all other developer visualizers
  warpArrival.reset(activeShip?.group);
  resetHyperspeed();
  if (environment) environment.root.visible = false;
  if (activeShip) activeShip.group.visible = false;
  setTrailsVisible(false);
  for (const [k, sc] of Object.entries(devShowcases)) {
    sc.setVisible(k === resolvedView);
  }

  if (useInitialUrlOverrides && settings.rotY != null) {
    showcase.setRotationAngle(settings.rotY);
  }

  setCameraNearClip(resolvedView === 'planets' || resolvedView === 'nebulae' ? 0.25 : 0.1);
  if (resolvedView === 'nebulae') {
    ghostCamera.setBounds({ floorMinY: -Infinity, minSpeed: 60, maxSpeed: 4000 });
    ghostCamera.setMoveSpeed(700);
  } else {
    ghostCamera.setBounds({ floorMinY: 0.45, minSpeed: 6, maxSpeed: 150 });
    ghostCamera.setMoveSpeed(settings.ghostSpeed);
  }
  inputManager.setMode('shipview');
  ghostCamera.setActive(true);
  buildShipViewFocusBar(resolvedView);
  syncVisualPipeline();

  // Place ghost camera deterministically
  if (useInitialUrlOverrides && settings.cam) {
    const camPos = new THREE.Vector3(...settings.cam);
    const defaultTarget =
      resolvedView === 'ships' && urlMeta.shipExplicit && !urlMeta.shipOverviewRequested
        ? shipShowcase.getBayByShipId(settings.ship).position.clone()
        : showcase.getOverviewPose().lookAt.clone();
    const lookTarget = settings.look ? new THREE.Vector3(...settings.look) : defaultTarget;
    ghostCamera.setPose(camPos, lookTarget);
    updateShipViewBayHighlight(
      resolvedView === 'ships' && urlMeta.shipExplicit && !urlMeta.shipOverviewRequested ? settings.ship : 'all'
    );
  } else if (focusId && focusId !== 'all') {
    focusVisualizerPreset(focusId, false);
  } else {
    const overview = showcase.getOverviewPose();
    ghostCamera.setPose(overview.position, overview.lookAt);
    updateShipViewBayHighlight('all');
  }

  syncHudVisibility();
  syncShipViewHudControls();

  if (showLoader) {
    loadingScreen.update(94, 'Compiling visualizer PBR shaders & lighting...');
    await nextPaint();
    if (token !== transitionId) return;
    renderer.compile(scene, camera);
    devShadersCompiled[resolvedView] = true;
    showcase.update(0.016, {
      rotate: false,
      rotSpeed: settings.rotSpeed,
      engines: settings.engines,
      cameraPos: camera.position
    });
    if (skybox && skybox.mesh.visible) skybox.update(0.016, camera.position);
    renderFrame();
    await loadingScreen.hide(110);
    if (token !== transitionId) return;
  }

  if (announce) {
    showToast(`DEV // ${vizMeta.badge}`);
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
  return enterDevView('ships', {
    syncUrl,
    focusId: focusShipId,
    useInitialUrlOverrides,
    announce,
    fromBoot
  });
}

// ======================== BUTTON & HOTKEY BINDINGS ========================
// Created before the global hotkey listener so the menu sees Escape while a modal is still open
// (and leaves it to the modal) instead of after the modal has already closed.
mainMenu = createMainMenu({
  root: hangarUI,
  maps: MAPS,
  ships: SHIP_ROSTER,
  getState: () => ({ mapIndex: currentSectorIndex, shipId: currentShipId }),
  onSelectMap: (idx) => {
    sound.init();
    selectSector(idx, false, { syncUrl: true });
  },
  onSelectShip: (shipId) => {
    sound.init();
    selectShip(shipId, { syncUrl: true });
  },
  onLaunch: () => enterFlight({ syncUrl: true, captureMouse: true, announce: true }),
  onSettings: openSettingsModal,
  onDeveloper: openDeveloperModal,
  isBlocked: () =>
    levelEditor.isOpen() ||
    !settingsModal.classList.contains('hidden') ||
    !developerModal.classList.contains('hidden')
});

devCloseBtn.addEventListener('click', closeDeveloperModal);
devDoneBtn.addEventListener('click', closeDeveloperModal);
developerModal.addEventListener('click', (e) => {
  if (e.target === developerModal) closeDeveloperModal();
});
devPerfToggle.addEventListener('click', () => {
  settings.perf = !settings.perf;
  applyAllSettings({ syncUrl: true });
});
devEditorBtn?.addEventListener('click', () => {
  openLevelEditor();
});

btnFlightPause.addEventListener('click', openPauseMenu);

// Developer Visualizer HUD buttons
svBtnDev.addEventListener('click', openDeveloperModal);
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
svBtnWireframe.addEventListener('click', () => {
  const activeSc = getActiveShowcase();
  if (!activeSc.supportsWireframe) return;
  activeSc.setWireframe(!activeSc.wireframe);
  syncShipViewHudControls();
});
svBtnSettings.addEventListener('click', openSettingsModal);
svBtnFly.addEventListener('click', () => {
  selectShip(activeShowcaseShipId, { syncUrl: false });
  enterFlight({ syncUrl: true, captureMouse: true, announce: true });
});
svBtnMenu.addEventListener('click', () => {
  if (activeDevView === 'ships') {
    selectShip(activeShowcaseShipId, { syncUrl: false });
  }
  enterMenu({ syncUrl: true });
});

// ======================== FREEZE FRAME (P) ========================
/*
 * P toggles a total standstill for screenshotting bugs, without any menu over the view:
 *
 *   simulation & rendering  → skipped (the canvas keeps showing the exact last frame)
 *   mouse / touch / keys    → swallowed in the capture phase before any game listener
 *                             (key-ups still pass so a key released mid-freeze isn't stuck)
 *   audio                   → AudioContext suspended
 *   HUD CSS animations      → paused via body.freeze-frame
 *   lost pointer lock       → no pause menu (e.g. the OS screenshot tool grabbing focus)
 *
 * P again (or Esc) resumes; the frozen interval is discarded so nothing jumps forward.
 */
const FREEZE_KEY = 'KeyP';
const FREEZE_BLOCKED_EVENTS = [
  'mousemove',
  'mousedown',
  'mouseup',
  'click',
  'dblclick',
  'wheel',
  'contextmenu',
  'pointerdown',
  'pointermove',
  'pointerup',
  'touchstart',
  'touchmove',
  'touchend'
];
let freezeFrame = false;
let audioPaused = false;

function setFreezeFrame(on) {
  if (freezeFrame === on) return;
  freezeFrame = on;
  document.body.classList.toggle('freeze-frame', on);
  syncAudioPause();
  if (!on) clock.getDelta(); // drop the frozen interval so dt doesn't spike on resume
}

/**
 * Menu pause: in flight, the Esc pause menu (and Settings / Developer opened from it) stops
 * the simulation completely. Unlike freeze frame it keeps re-rendering the same moment, so
 * settings changes (bloom, FOV, HUD…) still preview live behind the menu.
 */
function isMenuPaused() {
  return (
    appMode === 'flight' &&
    (pauseMenu.isOpen() ||
      levelEditor.isOpen() ||
      !settingsModal.classList.contains('hidden') ||
      !developerModal.classList.contains('hidden'))
  );
}

/*
 * Portrait lock: on phones the game is landscape-only. While the device is held upright a
 * black "rotate your phone" screen covers everything (CSS, same media query) and the game
 * stands completely still. Turning sideways during flight lands on the pause menu, so the
 * player resumes deliberately instead of being dropped straight back into motion.
 */
const portraitLockQuery = window.matchMedia('(orientation: portrait) and (pointer: coarse) and (max-width: 900px)');
let portraitLocked = portraitLockQuery.matches;
function onPortraitLockChange() {
  portraitLocked = portraitLockQuery.matches;
  if (portraitLocked) {
    inputManager.setFlightActive(false);
  } else {
    inputManager.setFlightActive(appMode === 'flight');
    clock.getDelta(); // drop the locked interval so dt doesn't spike
  }
  syncAudioPause();
}
portraitLockQuery.addEventListener('change', onPortraitLockChange);

/** Suspends audio whenever the game is frozen, menu-paused or portrait-locked. */
function syncAudioPause() {
  const want = freezeFrame || portraitLocked || isMenuPaused();
  if (want === audioPaused) return;
  audioPaused = want;
  sound.setFrozen(want);
}

// stopImmediatePropagation (not just stopPropagation) also blocks other listeners registered
// on window itself, e.g. the global hotkey handler below
function swallowWhileFrozen(e) {
  if (!freezeFrame) return;
  e.stopImmediatePropagation();
  if (e.cancelable) e.preventDefault();
}
for (const type of FREEZE_BLOCKED_EVENTS) {
  window.addEventListener(type, swallowWhileFrozen, { capture: true, passive: false });
}

window.addEventListener(
  'keydown',
  (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    const plainKey = !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (e.code === FREEZE_KEY && plainKey && (appMode === 'flight' || appMode === 'shipview')) {
      setFreezeFrame(!freezeFrame);
      e.stopImmediatePropagation();
      e.preventDefault();
      return;
    }
    if (freezeFrame) {
      if (e.code === 'Escape') setFreezeFrame(false);
      e.stopImmediatePropagation();
      e.preventDefault();
    }
  },
  { capture: true }
);

// Global hotkeys (Developer Visualizer quick-jumps + Modal Escape)
window.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

  if (e.code === 'Escape') {
    if (levelEditor.isOpen()) {
      levelEditor.close();
      return;
    }
    if (!developerModal.classList.contains('hidden')) {
      closeDeveloperModal();
      return;
    }
    if (!settingsModal.classList.contains('hidden')) {
      closeSettingsModal();
      return;
    }
    if (pauseMenu.isOpen()) {
      pauseMenu.close();
      syncHudVisibility();
      return;
    }
    if (appMode === 'flight' && !e.repeat) {
      openPauseMenu();
      return;
    }
  }

  const modalOpen =
    pauseMenu.isOpen() ||
    levelEditor.isOpen() ||
    !settingsModal.classList.contains('hidden') ||
    !developerModal.classList.contains('hidden');

  if (
    e.code === 'KeyM' &&
    !e.repeat &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !pauseMenu.isOpen() &&
    settingsModal.classList.contains('hidden') &&
    developerModal.classList.contains('hidden')
  ) {
    if (levelEditor.isOpen()) {
      levelEditor.close();
    } else if (appMode === 'flight' || appMode === 'menu') {
      openLevelEditor();
    }
    return;
  }

  if (
    e.code === 'KeyU' &&
    !e.repeat &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !modalOpen &&
    appMode !== 'menu'
  ) {
    settings.hud = !settings.hud;
    syncHudVisibility();
    syncUrlFromState();
    return;
  }

  if (appMode === 'shipview' && !modalOpen && !e.repeat) {
    const presets = getVisualizerPresets(activeDevView);
    if (e.code.startsWith('Digit')) {
      const digit = e.code.slice(5);
      const match = presets.find((p) => p.key === digit);
      if (match) focusVisualizerPreset(match.id, true);
    } else if (e.code === 'BracketLeft') {
      stepVisualizerBay(-1);
    } else if (e.code === 'BracketRight') {
      stepVisualizerBay(1);
    } else if (e.code === 'KeyF') {
      const activeSc = getActiveShowcase();
      if (activeSc.supportsWireframe) {
        activeSc.setWireframe(!activeSc.wireframe);
        syncShipViewHudControls();
      }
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
selectShip(currentShipId, { syncUrl: false });
applyAllSettings({ syncUrl: false });

async function bootApp() {
  if (settings.mode === 'flight') {
    await enterFlight({ syncUrl: false, captureMouse: false, announce: false, fromBoot: true });
    if (settings.site) {
      teleportToSite(settings.site, { announce: false });
    }
    if (settings.editor) {
      levelEditor.open(settings.site || null);
      syncHudVisibility();
    }
  } else if (settings.mode === 'shipview') {
    const viewId = resolveDevView(settings.view);
    const initialFocus =
      viewId === 'ships' && urlMeta.shipExplicit && !urlMeta.shipOverviewRequested ? settings.ship : 'all';
    await enterDevView(viewId, {
      syncUrl: false,
      focusId: initialFocus,
      useInitialUrlOverrides: true,
      announce: false,
      fromBoot: true
    });
  } else {
    loadingScreen.update(78, 'Preparing command menu...');
    enterMenu({ syncUrl: false, fromBoot: true });
    await nextPaint();
    await loadingScreen.hide(120);
    if (settings.editor) {
      levelEditor.open(settings.site || null);
      syncHudVisibility();
    }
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
  // Resizing clears the canvas; redraw the identical frozen state so it doesn't go blank
  if (freezeFrame) renderFrame();
}
window.addEventListener('resize', onResize);

// ======================== RUNTIME INSPECTION / AGENTIC TEST HANDLE ========================
const runtimeApi = {
  getState: () => ({
    mode: appMode,
    view: activeDevView,
    settings: { ...settings },
    sector: currentSector.id,
    ship: appMode === 'shipview' && activeDevView === 'ships' ? activeShowcaseShipId : currentShipId,
    cameraPos: camera.position.toArray().map((n) => Number(n.toFixed(3))),
    url: buildCurrentUrl()
  }),
  enterMenu: () => enterMenu({ syncUrl: true }),
  enterFlight: () => enterFlight({ syncUrl: true, captureMouse: false, announce: false }),
  enterShipView: (focusShipId = 'all') => enterShipView({ syncUrl: true, focusShipId, announce: false }),
  enterDevView: (viewId = 'ships', focusId = 'all') =>
    enterDevView(viewId, { syncUrl: true, focusId, announce: false }),
  openDeveloperModal,
  openLevelEditor: (siteId = null) => openLevelEditor(siteId),
  closeLevelEditor: () => levelEditor.close(),
  teleportToSite: (siteId) => teleportToSite(siteId, { announce: false }),
  warpToBeacon: (beaconId) => warpToBeaconById(beaconId),
  setBeaconEnabled: (beaconId, enabled) => environment?.setBeaconEnabled?.(beaconId, enabled) ?? false,
  selectMap: (mapIdOrIdx) => selectSector(resolveMapIndex(mapIdOrIdx), false, { syncUrl: true }),
  selectShip: (shipId) => {
    selectShip(shipId, { syncUrl: true });
    if (appMode === 'shipview' && activeDevView === 'ships') focusShipBay(shipId, false);
  },
  setFreezeFrame: (on) => setFreezeFrame(Boolean(on)),
  isFrozen: () => freezeFrame
};

if (import.meta.env.DEV) {
  window.__drift = {
    ...runtimeApi,
    renderer,
    scene,
    camera,
    farScene,
    farCamera,
    composer,
    get environment() {
      return environment;
    },
    shipShowcase,
    devShowcases,
    ghostCamera,
    get skybox() {
      return skybox;
    },
    lightingRig,
    flight,
    mouseAim,
    virtualJoystick,
    cameraRig,
    inputManager,
    warpArrival,
    beaconWarp,
    planetAvoidance,
    flightHud,
    warpBeaconHud,
    objectInspector,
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
  syncAudioPause();
  // Freeze frame (P) / portrait lock: no updates and no new render
  if (freezeFrame) return;
  if (portraitLocked) {
    // Also catches a flight that launched while upright; the menu waits behind the overlay
    if (appMode === 'flight' && !loadingScreen.visible && !isMenuPaused()) openPauseMenu();
    return;
  }
  // Menu pause (Esc) or Level Editor: simulation stands still.
  // When the opaque Level Editor covers the viewport, skip the heavy gameplay render pipeline entirely.
  if (isMenuPaused() && !loadingScreen.visible) {
    clock.getDelta();
    if (!levelEditor.isOpen() || levelEditor.isPeeking()) {
      renderFrame();
    }
    return;
  }
  const dt = Math.min(clock.getDelta(), 0.05);

  // Traditional static starting menu or mid-transition load: pause 3D loop until scene is ready
  if (appMode === 'menu' || loadingScreen.visible) {
    return;
  }

  perf.beginFrame();
  elapsed += dt;

  if (appMode === 'shipview') {
    const activeSc = getActiveShowcase();
    ghostCamera.update(dt, settings.fov);
    if (svCaptureHintEl) {
      const modalOpen =
        !settingsModal.classList.contains('hidden') || !developerModal.classList.contains('hidden');
      svCaptureHintEl.classList.toggle('visible', !isMobile && !ghostCamera.pointerLocked && !modalOpen);
    }
    activeSc.update(dt, {
      rotate: settings.rotate,
      rotSpeed: settings.rotSpeed,
      engines: settings.engines,
      cameraPos: camera.position
    });

    const nearest = activeSc.getNearestBay(camera.position);
    if (nearest) {
      if (activeDevView === 'ships') {
        activeShowcaseShipId = nearest.id;
        svNearestCallsignEl.textContent = nearest.config.callsign;
        svNearestNameEl.textContent = nearest.config.name;
      } else {
        svNearestCallsignEl.textContent = nearest.callsign;
        svNearestNameEl.textContent = nearest.name;
      }
    }

    if (settings.lighting === 'gothic' && activeDevView !== 'nebulae') {
      lightingRig.update(dt, nearest ? nearest.position : camera.position, null);
    }
    if (skybox && skybox.mesh.visible) skybox.update(dt, camera.position);
    sound.update(0, false);
  } else {
    const rawInput = inputManager.getState();
    const mouseDelta = inputManager.consumeMouseDelta();
    const freeLookDelta = inputManager.consumeFreeLookDelta();
    const warpState = warpArrival.update(dt, flight, activeShip?.group);

    // Beacon autopilot warp: moves ship directly during WARPING; camera & contrails ride along
    const hyperState = beaconWarp.update(dt, {
      flight,
      bodies: environment.celestials,
      blocked: warpState.active
    });
    if (hyperState.extraSpeed > 0) {
      cameraRig.shiftFrame(hyperState.delta);
      for (const item of activeTrails) item.trail.shift(hyperState.delta);
    }
    rebaseWorldOrigin();
    environment.setFieldPresence(
      1 - THREE.MathUtils.smoothstep(hyperState.extraSpeed, FIELD_FADE_START_SPEED, FIELD_FADE_END_SPEED)
    );
    const hyperEvents = hyperState.events;
    if (hyperEvents.chargeStarted) sound.startHyperspeedCharge(BEACON_WARP_CHARGE_TIME);
    if (hyperEvents.chargeCancelled) sound.cancelHyperspeedCharge();
    if (hyperEvents.engaged) sound.playHyperspeedEngage();
    if (hyperEvents.decelerating) sound.playHyperspeedRelease(Math.max(0.5, hyperState.etaSeconds));
    if (hyperEvents.obstructed) showToast('WARP ABORTED // LINE OF SIGHT BLOCKED');
    if (hyperEvents.arrived) {
      resetMouseSteering();
      showToast(`ARRIVED // ${(hyperState.targetName || 'BEACON').toUpperCase()}`);
    }
    // Drone pitches up & swells further during interplanetary warp
    sound.updateHyperspeed(hyperState.level + hyperState.cruise * INTERPLANETARY_DRONE_BOOST);

    const autopilotBusy = Boolean(hyperState.autopilotInput) || hyperState.warping;

    // Modular desktop mouse steering (switchable in Settings):
    //   - 'vjoy'     (Model 2, default): Tethered Virtual Joystick with fixed deadzone ring & crisp braking
    //   - 'mouseAim' (Model 1):          World-Space Aim with aim-led spherical camera & PD flight computer
    // Arrow keys / touch controls take over seamlessly in either mode; beacon autopilot overrides while active.
    const mouseControlled = !autopilotBusy && rawInput.pointerLocked && !rawInput.hasDirectSteer;
    const useMouseAim = mouseControlled && settings.steeringMode === 'mouseAim';
    const useVJoy = mouseControlled && settings.steeringMode !== 'mouseAim';
    let flightInput = rawInput;

    if (hyperState.autopilotInput) {
      mouseAim.active = false;
      mouseAim.syncTo(flight.bodyQuaternion);
      virtualJoystick.active = false;
      virtualJoystick.reset();
      flightInput = hyperState.autopilotInput;
    } else if (useMouseAim) {
      virtualJoystick.active = false;
      virtualJoystick.reset();
      if (!mouseAim.active) {
        mouseAim.syncTo(flight.bodyQuaternion);
        mouseAim.active = true;
      }

      if (warpState.active) {
        mouseAim.syncTo(flight.bodyQuaternion);
      } else if (!rawInput.freeLook && (mouseDelta.dx !== 0 || mouseDelta.dy !== 0)) {
        mouseAim.applyMouseDelta(mouseDelta.dx, mouseDelta.dy, {
          invertY: settings.invertY,
          sensitivity: settings.sensitivity,
          scale: 1.0
        });
      }

      const aimCtrl = mouseAim.computeControl(flight, {
        steerScale: warpState.active ? warpState.inputScale : 1.0,
        manualRoll: rawInput.roll
      });

      _aimInput.steerX = aimCtrl.steerX;
      _aimInput.steerY = aimCtrl.steerY;
      _aimInput.throttle = warpState.active ? rawInput.throttle * warpState.inputScale : rawInput.throttle;
      _aimInput.strafe = warpState.active ? rawInput.strafe * warpState.inputScale : rawInput.strafe;
      _aimInput.roll = warpState.active
        ? rawInput.roll * warpState.inputScale
        : Math.abs(rawInput.roll) > 0.01
          ? rawInput.roll
          : aimCtrl.rollAssist;
      _aimInput.directRate = true;
      _aimInput.crispBrake = false;
      flightInput = _aimInput;
    } else if (useVJoy) {
      mouseAim.active = false;
      mouseAim.syncTo(flight.bodyQuaternion);
      if (!virtualJoystick.active) {
        virtualJoystick.reset();
        virtualJoystick.active = true;
      }

      if (warpState.active || rawInput.freeLook) {
        virtualJoystick.reset();
      } else if (mouseDelta.dx !== 0 || mouseDelta.dy !== 0) {
        virtualJoystick.applyMouseDelta(mouseDelta.dx, mouseDelta.dy, {
          sensitivity: settings.sensitivity
        });
      }

      const vjoyCtrl = virtualJoystick.computeControl({ invertY: settings.invertY });
      const activeScale = warpState.active ? warpState.inputScale : 1.0;
      _vjoyInput.steerX = vjoyCtrl.steerX * activeScale;
      _vjoyInput.steerY = vjoyCtrl.steerY * activeScale;
      _vjoyInput.throttle = warpState.active ? rawInput.throttle * warpState.inputScale : rawInput.throttle;
      _vjoyInput.strafe = warpState.active ? rawInput.strafe * warpState.inputScale : rawInput.strafe;
      _vjoyInput.roll = warpState.active ? rawInput.roll * warpState.inputScale : rawInput.roll;
      _vjoyInput.directRate = true;
      _vjoyInput.crispBrake = true;
      flightInput = _vjoyInput;
    } else {
      mouseAim.active = false;
      mouseAim.syncTo(flight.bodyQuaternion);
      virtualJoystick.active = false;
      virtualJoystick.reset();
      if (warpState.active) {
        _warpInput.steerX = rawInput.steerX * warpState.inputScale;
        _warpInput.steerY = rawInput.steerY * warpState.inputScale;
        _warpInput.throttle = rawInput.throttle * warpState.inputScale;
        _warpInput.strafe = rawInput.strafe * warpState.inputScale;
        _warpInput.roll = rawInput.roll * warpState.inputScale;
        flightInput = _warpInput;
      }
    }

    environment.update(dt, flight.position);

    let avoidState = _idleAvoidState;
    if (hyperState.warping) {
      // Autopilot owns exact trajectory during warp transit — skip local drift & collision avoidance
      planetAvoidance.reset();
      lastPlanetImpact = false;
    } else {
      // Planetary collision avoidance autopilot: smoothly pulls the ship away from a planet's
      // atmospheric floor before impact and drives the pulsating red HUD warning
      avoidState = planetAvoidance.update(dt, {
        flight,
        bodies: environment.celestials,
        extraSpeed: hyperState.extraSpeed,
        blocked: warpState.active,
        planetImpact: lastPlanetImpact
      });
      if (avoidState.active && avoidState.strength > 0) {
        const k = avoidState.strength;
        _avoidInput.steerX = THREE.MathUtils.lerp(flightInput.steerX, avoidState.steerX, k);
        _avoidInput.steerY = THREE.MathUtils.lerp(flightInput.steerY, avoidState.steerY, k);
        _avoidInput.throttle = flightInput.throttle;
        _avoidInput.strafe = flightInput.strafe * (1 - k);
        _avoidInput.roll = flightInput.roll * (1 - k * 0.65);
        _avoidInput.directRate = false;
        _avoidInput.crispBrake = false;
        flightInput = _avoidInput;
      }

      const activeCollider = activeShip.getActiveCollider();
      const collisionResolver =
        activeCollider && !warpState.skipCollision
          ? (pos, quat, outContact) => environment.resolveShipCollision(activeCollider, pos, quat, outContact)
          : null;
      const impact = flight.update(dt, flightInput, collisionResolver);
      lastPlanetImpact = Boolean(impact && impact.kind === 'planet');
      if (impact) {
        activeShip.triggerShieldImpact(impact.point, flight.position, flight.quaternion, impact.intensity);
        cameraRig.triggerImpact(impact.intensity, impact.normal);
        sound.playShieldImpact(impact.intensity);
      }
    }

    if (useMouseAim && !warpState.active) {
      // Roll the aim horizon 1:1 with manual Q/E roll (including coast-out momentum)
      mouseAim.stepManualRoll(dt, rawInput.roll);
      // Let aim yield smoothly to planetary collision avoidance so release never snaps back down
      if (avoidState.active && avoidState.strength > 0) {
        mouseAim.blendToward(flight.bodyQuaternion, 1 - Math.exp(-6.0 * avoidState.strength * dt));
      }
    } else {
      mouseAim.syncTo(flight.bodyQuaternion);
    }

    cameraRig.setFreeLookActive(rawInput.freeLook);
    if (rawInput.freeLook && (freeLookDelta.dx !== 0 || freeLookDelta.dy !== 0)) {
      cameraRig.addFreeLook(freeLookDelta.dx, freeLookDelta.dy);
    }
    cameraRig.update(
      dt,
      elapsed,
      flight,
      flight.isBoosting,
      settings.fov,
      warpState,
      hyperState,
      useMouseAim ? mouseAim.aimQuat : null
    );
    // Sync camera world matrix before projecting 3D HUD markers so overlays have zero frame lag
    camera.updateMatrixWorld();

    // Update Flight HUD telemetry, 3D radar, Warp Beacon HUD, Object Inspector & active steering HUD
    const visualThrottle = Math.max(flight.throttleNorm, warpState.throttleBoost, hyperState.throttleBoost);
    // Plumes stay restrained at cruise and flare toward full throttle / warp (audio uses the raw lever)
    const plumeLevel = enginePlumeLevel(visualThrottle);

    const rScale = 1.0 + Math.max(flight.boostFactor, warpState.active || hyperState.active ? 1 : 0) * 0.16;
    const hideReticles = rawInput.freeLook || autopilotBusy;

    captureHintEl.classList.toggle(
      'visible',
      !isMobile && !rawInput.pointerLocked && !pauseMenu.isOpen() && !levelEditor.isOpen()
    );

    // Determine screen-space hover point for warp beacon targeting across all control modes
    let beaconPointerPos = null;
    if (useVJoy) {
      const vhud = virtualJoystick.projectHud(window.innerWidth, window.innerHeight);
      beaconPointerPos = rawInput.freeLook
        ? { x: window.innerWidth * 0.5, y: window.innerHeight * 0.5 }
        : { x: vhud.cursorX, y: vhud.cursorY };

      // Fixed center deadzone ring (lights up cleanly when cursor rests inside neutral zone)
      flightVjoyCenterEl.classList.toggle('free-look', hideReticles);
      flightVjoyCenterEl.classList.toggle('is-neutral', vhud.inDeadzone);
      flightVjoyCenterEl.style.transform = `translate3d(${vhud.centerX.toFixed(1)}px, ${vhud.centerY.toFixed(1)}px, 0)`;

      // Zero-lag moving 4-tick cursor
      flightReticleEl.classList.toggle('free-look', hideReticles);
      flightReticleEl.classList.toggle('is-neutral', vhud.inDeadzone);
      flightReticleEl.style.transform = `translate3d(${vhud.cursorX.toFixed(1)}px, ${vhud.cursorY.toFixed(1)}px, 0) scale(${rScale.toFixed(3)})`;

      // Hide Model 1 boresight diamond in VJoy mode
      flightBoresightEl.classList.add('free-look');

      // Hairline vector tether from deadzone ring edge → cursor while actively turning
      flightAimTetherEl.classList.toggle('free-look', hideReticles);
      const dx = vhud.cursorX - vhud.centerX;
      const dy = vhud.cursorY - vhud.centerY;
      const dist = Math.hypot(dx, dy);
      if (!hideReticles && !vhud.inDeadzone && dist > vhud.deadzoneRadiusPx + 6) {
        const angle = Math.atan2(dy, dx);
        const startPad = vhud.deadzoneRadiusPx;
        const endPad = 14;
        const lineLen = Math.max(0, dist - startPad - endPad);
        const sx = vhud.centerX + Math.cos(angle) * startPad;
        const sy = vhud.centerY + Math.sin(angle) * startPad;
        const tetherAlpha = 0.2 + THREE.MathUtils.clamp((vhud.magnitude - 0.14) / 0.86, 0, 1) * 0.36;
        flightAimTetherEl.style.width = `${lineLen.toFixed(1)}px`;
        flightAimTetherEl.style.opacity = tetherAlpha.toFixed(3);
        flightAimTetherEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) rotate(${angle.toFixed(4)}rad)`;
      } else {
        flightAimTetherEl.style.opacity = '0';
      }
    } else if (useMouseAim) {
      const hudProj = mouseAim.projectHud(camera, flight, window.innerWidth, window.innerHeight);
      beaconPointerPos = rawInput.freeLook
        ? { x: window.innerWidth * 0.5, y: window.innerHeight * 0.5 }
        : { x: hudProj.aimX, y: hudProj.aimY };

      // Hide Model 2 deadzone ring in World-Space Aim mode
      flightVjoyCenterEl.classList.add('free-look');
      flightReticleEl.classList.remove('is-neutral');

      // 1. Aim Crosshair (where you're pointing in world space)
      flightReticleEl.classList.toggle('free-look', hideReticles);
      flightReticleEl.style.transform = `translate3d(${hudProj.aimX.toFixed(1)}px, ${hudProj.aimY.toFixed(1)}px, 0) scale(${rScale.toFixed(3)})`;

      // 2. Ship Boresight Pip (where the ship's nose is actually pointing)
      const showBoresight = !hideReticles && hudProj.noseVisible;
      const sepDx = hudProj.aimX - hudProj.noseX;
      const sepDy = hudProj.aimY - hudProj.noseY;
      const sepDist = Math.hypot(sepDx, sepDy);
      flightBoresightEl.classList.toggle('free-look', !showBoresight);
      flightBoresightEl.classList.toggle('is-aligned', sepDist < 6);
      if (showBoresight) {
        flightBoresightEl.style.transform = `translate3d(${hudProj.noseX.toFixed(1)}px, ${hudProj.noseY.toFixed(1)}px, 0)`;
      }

      // 3. Subtle Vector Tether connecting boresight → aim cursor while turning
      flightAimTetherEl.classList.toggle('free-look', !showBoresight);
      if (showBoresight && sepDist > 18) {
        const angle = Math.atan2(sepDy, sepDx);
        const startPad = 9;
        const endPad = 15;
        const lineLen = Math.max(0, sepDist - startPad - endPad);
        const sx = hudProj.noseX + Math.cos(angle) * startPad;
        const sy = hudProj.noseY + Math.sin(angle) * startPad;
        const tetherAlpha = THREE.MathUtils.clamp((sepDist - 18) / 36, 0, 1) * 0.42;
        flightAimTetherEl.style.width = `${lineLen.toFixed(1)}px`;
        flightAimTetherEl.style.opacity = tetherAlpha.toFixed(3);
        flightAimTetherEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) rotate(${angle.toFixed(4)}rad)`;
      } else {
        flightAimTetherEl.style.opacity = '0';
      }
    } else {
      // Unlocked desktop, keyboard-arrow override, or mobile touch steering
      const cx = window.innerWidth * 0.5 + flight.smoothSteerX * 26;
      const cy = window.innerHeight * 0.46 - flight.smoothSteerY * 22;
      const unlockedMouse = !isMobile && !rawInput.pointerLocked ? inputManager.getPointerPos() : null;
      beaconPointerPos = rawInput.freeLook
        ? { x: window.innerWidth * 0.5, y: window.innerHeight * 0.5 }
        : unlockedMouse || { x: cx, y: cy };
      flightVjoyCenterEl.classList.add('free-look');
      flightBoresightEl.classList.add('free-look');
      flightAimTetherEl.style.opacity = '0';
      flightReticleEl.classList.toggle('free-look', hideReticles);
      flightReticleEl.classList.remove('is-neutral');
      flightReticleEl.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) scale(${rScale.toFixed(3)})`;
    }

    const beaconHudState = warpBeaconHud.update({
      camera,
      environment,
      shipPosition: flight.position,
      warpState: hyperState,
      pointerPos: beaconPointerPos,
      pointerLocked: rawInput.pointerLocked,
      warpBlocked: warpState.active
    });
    touchWarpBtn?.classList.toggle('is-locked', Boolean(beaconHudState.hoveredBeacon));

    flightHud.update({
      flight,
      warpState,
      hyperState,
      avoidState,
      hoveredBeaconId: beaconHudState.hoveredBeacon?.id || null,
      environment,
      sector: currentSector
    });
    objectInspector.update({
      camera,
      environment,
      sector: currentSector,
      shipPosition: flight.position,
      occupiedRects: beaconHudState.occupiedRects,
      warpAnchors: beaconHudState.warpAnchors
    });

    // Sync ship transform, engine plumes, and ribbon contrails
    activeShip.group.position.copy(flight.position);
    activeShip.group.quaternion.copy(flight.quaternion);
    activeShip.update(dt, plumeLevel);
    activeShip.group.updateMatrixWorld(true);

    for (const item of activeTrails) {
      item.anchor.getWorldPosition(_tmpWorldPos);
      item.anchor.getWorldDirection(_tmpAftDir);
      item.trail.update(
        _tmpWorldPos,
        _tmpAftDir,
        camera.position,
        plumeLevel,
        dt,
        null
      );
    }

    lightingRig.update(dt, flight.position, environment);
    if (skybox) skybox.update(dt, camera.position);
    sound.update(visualThrottle, true);
  }

  gradePass.uniforms.uTime.value = elapsed;

  perf.markUpdate();
  renderFrame();
  perf.endFrame();
}

animate();
