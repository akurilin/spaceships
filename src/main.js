import './styles.css';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

import { SECTORS } from './config/sectors.js';
import { createNebulaSkybox } from './world/skybox.js';
import { SpaceEnvironment } from './world/environment.js';
import { DynamicLightingRig } from './world/dynamicLighting.js';
import { SHIP_ROSTER, buildSpaceship } from './ships/shipBuilder.js';
import { EngineRibbonTrail } from './ships/exhaustEffects.js';
import { FlightController } from './flight/flightController.js';
import { CameraRig } from './flight/cameraRig.js';
import { InputManager } from './input/inputManager.js';
import { SoundEngine } from './audio/soundEngine.js';
import { PerfOverlay } from './debug/perfOverlay.js';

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
// Lower exposure for a darker, heavier image
renderer.toneMappingExposure = 0.9;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
let currentSectorIndex = 0;
let currentSector = SECTORS[currentSectorIndex];
scene.fog = new THREE.FogExp2(currentSector.fogColor, currentSector.fogDensity);

const camera = new THREE.PerspectiveCamera(54, window.innerWidth / window.innerHeight, 0.25, 3600);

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

function syncSectorAtmosphere(sector) {
  lightingRig.applySector(sector);

  scene.fog.color.setHex(sector.fogColor);
  scene.fog.density = sector.fogDensity;

  bloomPass.strength = sector.bloomStrength;
  bloomPass.threshold = sector.bloomThreshold;
  gradePass.uniforms.uTint.value.set(...sector.gradeTint);
}
syncSectorAtmosphere(currentSector);

// ======================== WORLD & SKYBOX ========================
const skybox = createNebulaSkybox(currentSector);
scene.add(skybox.mesh);

const environment = new SpaceEnvironment(scene, currentSector);

// ======================== PLAYER SHIP, TRAILS & CONTROLLERS ========================
let currentShipId = SHIP_ROSTER[0].id;
let activeShip = null;
let activeTrails = [];

const flight = new FlightController(SHIP_ROSTER[0].handling);
const cameraRig = new CameraRig(camera);
// Audio is switched off for now (drone + whoosh/chime SFX were distracting); flip to re-enable
const AUDIO_ENABLED = false;
const sound = new SoundEngine({ enabled: AUDIO_ENABLED });

const _tmpWorldPos = new THREE.Vector3();
const _tmpAftDir = new THREE.Vector3();
const _hangarDrift = new THREE.Vector3(0, 0, 22);

function mountShip(shipId) {
  if (activeShip) {
    scene.remove(activeShip.group);
  }
  for (const item of activeTrails) {
    item.trail.dispose();
  }
  activeTrails = [];

  currentShipId = shipId;
  activeShip = buildSpaceship(shipId);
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
    activeTrails.push({ trail, anchor: anchorInfo.anchor });
  }

  updateHangarSelectionUI();
}

// ======================== UI DOM REFERENCES ========================
const hangarUI = document.getElementById('hangar-ui');
const flightHUD = document.getElementById('flight-hud');
const hangarSectorsEl = document.getElementById('hangar-sectors');
const shipCardsEl = document.getElementById('ship-cards');
const selectedCallsignEl = document.getElementById('selected-callsign');
const selectedNameEl = document.getElementById('selected-name');
const selectedLoreEl = document.getElementById('selected-lore');
const selectedStatsEl = document.getElementById('selected-stats');
const launchBtn = document.getElementById('launch-btn');

const hudCallsignEl = document.getElementById('hud-callsign');
const hudSectorEl = document.getElementById('hud-sector');
const hudSectorDotEl = document.getElementById('hud-sector-dot');
const hudSpeedEl = document.getElementById('hud-speed');
const hudThrottleFillEl = document.getElementById('hud-throttle-fill');
const flightReticleEl = document.getElementById('flight-reticle');
const captureHintEl = document.getElementById('capture-hint');
// Screen-space radius (px) of the reticle travel at full mouse deflection
const RETICLE_AIM_RADIUS_PX = 120;
const hudToastEl = document.getElementById('hud-toast');
const touchControlsEl = document.getElementById('touch-controls');

const btnSector = document.getElementById('btn-sector');
const btnInvert = document.getElementById('btn-invert');
const invertLabel = document.getElementById('invert-label');
const btnTouchToggle = document.getElementById('btn-touch-toggle');
const btnMute = document.getElementById('btn-mute');
const iconSoundOn = document.getElementById('icon-sound-on');
const iconSoundOff = document.getElementById('icon-sound-off');
const btnHangar = document.getElementById('btn-hangar');

let toastTimer = null;
function showToast(message) {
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

function selectSector(index, announce = false) {
  currentSectorIndex = (index + SECTORS.length) % SECTORS.length;
  currentSector = SECTORS[currentSectorIndex];

  syncSectorAtmosphere(currentSector);
  skybox.applySector(currentSector);
  environment.applySector(currentSector);
  applyAccentColor(currentSector.accent);

  hudSectorEl.textContent = currentSector.name.toUpperCase();
  hudSectorDotEl.style.background = currentSector.accent;

  document.querySelectorAll('.sector-pill').forEach((el, idx) => {
    el.classList.toggle('active', idx === currentSectorIndex);
  });

  if (announce) {
    showToast(`SECTOR // ${currentSector.name}`);
  }
}

// Populate Hangar Sector Pills
SECTORS.forEach((sec, idx) => {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'sector-pill' + (idx === currentSectorIndex ? ' active' : '');
  btn.innerHTML = `<span class="sector-dot" style="background:${sec.accent}"></span><span>${sec.name}</span>`;
  btn.addEventListener('click', () => {
    sound.init();
    selectSector(idx, false);
  });
  hangarSectorsEl.appendChild(btn);
});

// Populate Hangar Ship Cards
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
    mountShip(ship.id);
  });
  shipCardsEl.appendChild(card);
});

function updateHangarSelectionUI() {
  const cfg = activeShip.config;
  selectedCallsignEl.textContent = cfg.callsign;
  selectedNameEl.textContent = cfg.name;
  selectedLoreEl.textContent = cfg.lore;
  hudCallsignEl.textContent = cfg.callsign;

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

// ======================== INPUT MANAGER ========================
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
  }
});

// ======================== MODE TRANSITIONS ========================
let appMode = 'hangar'; // 'hangar' | 'flight'

function enterFlight() {
  sound.init();
  appMode = 'flight';
  flight.resetPosition();
  cameraRig.setMode('flight');
  inputManager.setFlightActive(true);
  // Launch click is a user gesture, so we can grab the mouse right away (desktop only)
  if (!isMobile) inputManager.requestMouseCapture();

  hangarUI.classList.add('exiting');
  setTimeout(() => {
    if (appMode === 'flight') hangarUI.classList.add('hidden');
  }, 380);

  flightHUD.classList.remove('hidden');

  // Reset engine trails at launch position
  activeShip.group.position.copy(flight.position);
  activeShip.group.quaternion.copy(flight.quaternion);
  activeShip.group.updateMatrixWorld(true);
  for (const t of activeTrails) {
    t.anchor.getWorldPosition(_tmpWorldPos);
    t.trail.reset(_tmpWorldPos);
  }

  showToast(`${activeShip.config.callsign} // ${currentSector.name}`);
}

function enterHangar() {
  appMode = 'hangar';
  cameraRig.setMode('hangar');
  inputManager.setFlightActive(false);

  flightHUD.classList.add('hidden');
  hangarUI.classList.remove('hidden');
  requestAnimationFrame(() => {
    hangarUI.classList.remove('exiting');
  });
}

launchBtn.addEventListener('click', enterFlight);
btnHangar.addEventListener('click', enterHangar);
btnSector.addEventListener('click', () => {
  sound.init();
  selectSector(currentSectorIndex + 1, true);
});
btnInvert.addEventListener('click', () => {
  inputManager.invertY = !inputManager.invertY;
  invertLabel.textContent = inputManager.invertY ? 'Pitch: Invert' : 'Pitch: Normal';
  btnInvert.classList.toggle('active', inputManager.invertY);
});
btnTouchToggle.addEventListener('click', () => {
  const on = touchControlsEl.classList.toggle('visible');
  btnTouchToggle.classList.toggle('active', on);
});
// No point showing a mute toggle while audio is disabled entirely
btnMute.classList.toggle('hidden', !AUDIO_ENABLED);
btnMute.addEventListener('click', () => {
  sound.init();
  sound.setMuted(!sound.muted);
  iconSoundOn.classList.toggle('hidden', sound.muted);
  iconSoundOff.classList.toggle('hidden', !sound.muted);
});

// Mount initial ship & accent
applyAccentColor(currentSector.accent);
hudSectorEl.textContent = currentSector.name.toUpperCase();
hudSectorDotEl.style.background = currentSector.accent;
mountShip(currentShipId);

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

// ======================== MAIN ANIMATION LOOP ========================
const clock = new THREE.Clock();
let elapsed = 0;

// Bottom-right performance HUD (toggle with the ` key)
const perf = new PerfOverlay({ renderer, scene });

function animate() {
  requestAnimationFrame(animate);
  perf.beginFrame();
  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;

  const input = inputManager.getState();

  if (appMode === 'hangar') {
    flight.updateHangarIdle(dt, elapsed);
    environment.update(dt, flight.position);
    cameraRig.update(dt, elapsed, flight, false);
  } else {
    const pushVec = environment.update(dt, flight.position);
    flight.update(dt, input, pushVec);
    cameraRig.update(dt, elapsed, flight, flight.isBoosting);

    // Update HUD telemetry & subtle dynamic reticle
    const displayKnots = Math.round(flight.speed * 10);
    hudSpeedEl.textContent = String(displayKnots);
    hudThrottleFillEl.style.width = `${Math.round(flight.throttleNorm * 100)}%`;

    // Reticle follows the captured mouse aim point (so you can see how hard you're turning);
    // otherwise it drifts gently with the smoothed steering input
    const aim = inputManager.getMouseAim();
    const rx = aim ? aim.x * RETICLE_AIM_RADIUS_PX : flight.smoothSteerX * 26;
    const ry = aim ? -aim.y * RETICLE_AIM_RADIUS_PX : -flight.smoothSteerY * 22;
    const rScale = flight.isBoosting ? 1.18 : 1.0;
    captureHintEl.classList.toggle('visible', !isMobile && !aim);
    flightReticleEl.style.transform = `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0) scale(${rScale})`;
  }

  // Sync ship transform, engine plumes, and ribbon contrails
  activeShip.group.position.copy(flight.position);
  activeShip.group.quaternion.copy(flight.quaternion);
  activeShip.update(dt, flight.throttleNorm);
  activeShip.group.updateMatrixWorld(true);

  for (const item of activeTrails) {
    item.anchor.getWorldPosition(_tmpWorldPos);
    // Anchor's local +Z is the nozzle thrust axis (same axis the plume cone points along)
    item.anchor.getWorldDirection(_tmpAftDir);
    item.trail.update(
      _tmpWorldPos,
      _tmpAftDir,
      camera.position,
      flight.throttleNorm,
      dt,
      appMode === 'hangar' ? _hangarDrift : null
    );
  }

  // Update dynamic sun shadow frustum & local ring-gate / station fly-by lights
  lightingRig.update(dt, flight.position, environment);

  skybox.update(dt, camera.position);
  sound.update(flight.throttleNorm, appMode === 'flight');
  gradePass.uniforms.uTime.value = elapsed;

  perf.markUpdate();
  composer.render();
  perf.endFrame();
}

animate();
