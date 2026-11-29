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

// Subtle painterly vignette + warm concept-art color grade post-pass
const PainterlyGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTint: { value: new THREE.Vector3(1.03, 1.0, 0.96) },
    uTime: { value: 0 }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    precision mediump float;
    uniform sampler2D tDiffuse;
    uniform vec3 uTint;
    uniform float uTime;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      vec3 col = texel.rgb * uTint;

      // Soft cinematic vignette
      vec2 centered = vUv - 0.5;
      float vig = 1.0 - dot(centered, centered) * 0.42;
      col *= clamp(vig, 0.65, 1.0);

      // Subtle print/film grain evoking classic painted sci-fi covers
      float grain = (hash(vUv * 640.0 + fract(uTime)) - 0.5) * 0.022;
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
renderer.toneMappingExposure = 1.12;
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

const gradePass = new ShaderPass(PainterlyGradeShader);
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
const sound = new SoundEngine();

const _tmpWorldPos = new THREE.Vector3();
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

function applyAccentColor(hex) {
  document.documentElement.style.setProperty('--accent', hex);
  document.documentElement.style.setProperty('--accent-rgb', hexToRgbString(hex));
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

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;

  const input = inputManager.getState();

  if (appMode === 'hangar') {
    flight.updateHangarIdle(dt, elapsed);
    environment.update(dt, flight.position, null);
    cameraRig.update(dt, elapsed, flight, false);
  } else {
    const pushVec = environment.update(dt, flight.position, () => {
      sound.playGateChime();
      showToast('RING GATE CLEARED');
    });
    flight.update(dt, input, pushVec);
    cameraRig.update(dt, elapsed, flight, input.boost);

    // Update HUD telemetry & subtle dynamic reticle
    const displayKnots = Math.round(flight.speed * 10);
    hudSpeedEl.textContent = String(displayKnots);
    hudThrottleFillEl.style.width = `${Math.round(flight.throttleNorm * 100)}%`;

    const rx = flight.smoothSteerX * 26;
    const ry = -flight.smoothSteerY * 22;
    const rScale = input.boost ? 1.18 : 1.0;
    flightReticleEl.style.transform = `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0) scale(${rScale})`;
  }

  // Sync ship transform, engine plumes, and ribbon contrails
  activeShip.group.position.copy(flight.position);
  activeShip.group.quaternion.copy(flight.quaternion);
  activeShip.update(dt, flight.throttleNorm);
  activeShip.group.updateMatrixWorld(true);

  for (const item of activeTrails) {
    item.anchor.getWorldPosition(_tmpWorldPos);
    item.trail.update(
      _tmpWorldPos,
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

  composer.render();
}

animate();
