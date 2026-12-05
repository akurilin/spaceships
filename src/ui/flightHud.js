import * as THREE from 'three';
import './flightHud.css';
import { THROTTLE_CRUISE } from '../flight/flightController.js';
import { BEACON_WARP_PHASE } from '../flight/beaconWarp.js';
import { METERS_PER_UNIT, formatSpeed, formatDistance } from '../config/units.js';

const SPEED_DISPLAY_SCALE = METERS_PER_UNIT;
const SEGMENT_COUNT = 10;
// Hyperspeed cruise tier (0..1) above which the HUD switches to the interplanetary state
const INTERPLANETARY_HUD_THRESHOLD = 0.5;
const RADAR_CENTER = 54;
const RADAR_RADIUS = 44;
const RADAR_MAX_BLIP_R = 40;

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Warp multiplier readout, e.g. ×4.2, ×870, ×31K */
function formatMultiplier(mult) {
  if (mult < 100) return `×${mult.toFixed(1)}`;
  if (mult < 10000) return `×${Math.round(mult)}`;
  return `×${Math.round(mult / 1000)}K`;
}

function computeTargetSpeed(throttleSetting, cruiseSpeed, boostSpeed) {
  const s = clamp01(throttleSetting);
  if (s < THROTTLE_CRUISE) {
    return (s / THROTTLE_CRUISE) * cruiseSpeed;
  }
  return cruiseSpeed + ((s - THROTTLE_CRUISE) / (1 - THROTTLE_CRUISE)) * (boostSpeed - cruiseSpeed);
}

/**
 * Self-contained minimalist vector Flight HUD + circular 3D radar.
 * Mounts directly into `#flight-hud` and exposes `setShip`, `update`, `dispose`.
 */
export function createFlightHud({ root } = {}) {
  if (!root) throw new Error('createFlightHud requires a root element');

  // Minimal floating vector instrumentation layer
  const layerEl = document.createElement('div');
  layerEl.className = 'fhud-layer';
  layerEl.dataset.state = 'cruise';
  layerEl.setAttribute('aria-label', 'Ship Flight Telemetry');

  const segMarkup = Array.from(
    { length: SEGMENT_COUNT },
    () => `<span class="fhud-seg"><span class="fhud-seg-fill"></span></span>`
  ).join('');

  layerEl.innerHTML = `
    <!-- Left: Vertical speed range ladder + digital speed readout -->
    <div class="fhud-speed-cluster">
      <div class="fhud-ladder" aria-hidden="true">
        <span class="fhud-ladder-bound max">920</span>
        <span class="fhud-ladder-bound min">0</span>
        <div class="fhud-ladder-spine"></div>
        <div class="fhud-ladder-fill"></div>
        <div class="fhud-ladder-ticks">
          <i class="major"></i>
          <i></i>
          <i></i>
          <i></i>
          <i class="major"></i>
          <i></i>
          <i></i>
          <i></i>
          <i class="major"></i>
        </div>
        <div class="fhud-ladder-cruise"></div>
        <div class="fhud-ladder-target"></div>
        <div class="fhud-ladder-needle"></div>
      </div>
      <div class="fhud-speed-text">
        <span class="fhud-speed-num">460</span>
        <span class="fhud-speed-unit">m/s</span>
      </div>
    </div>

    <!-- Right: Slanted segmented meter (speed % of ship max / mini-warp charge & spool) -->
    <div class="fhud-power-cluster">
      <div class="fhud-power-row">
        <span class="fhud-power-pct">50%</span>
        <div class="fhud-segments" aria-hidden="true">${segMarkup}</div>
      </div>
      <div class="fhud-status-line"></div>
    </div>

    <!-- Upper-center: Flight Computer Alert (Red: Collision Avoidance / White: Orbital Gravity Well) -->
    <div class="fhud-avoidance-alert" data-tone="danger" role="alert" aria-live="assertive" aria-hidden="true">
      <div class="fhud-avoidance-rule" aria-hidden="true"></div>
      <div class="fhud-avoidance-head">
        <svg class="fhud-avoidance-icon fhud-icon-danger" viewBox="0 0 16 14" aria-hidden="true">
          <path d="M8 1.2 L14.8 12.8 L1.2 12.8 Z" />
          <line x1="8" y1="5.2" x2="8" y2="9.1" />
          <circle cx="8" cy="11" r="0.65" />
        </svg>
        <svg class="fhud-avoidance-icon fhud-icon-orbital" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="5.6" />
          <circle cx="8" cy="8" r="1.8" />
          <line x1="8" y1="0.8" x2="8" y2="3.2" />
          <line x1="8" y1="12.8" x2="8" y2="15.2" />
        </svg>
        <span class="fhud-avoidance-title">PLANETARY COLLISION AVOIDANCE</span>
      </div>
      <div class="fhud-avoidance-sub">AUTOPILOT OVERRIDE · REDIRECTING COURSE</div>
      <div class="fhud-avoidance-rule" aria-hidden="true"></div>
    </div>

    <!-- Bottom-center: Minimal circular 3D landmark radar -->
    <div class="fhud-radar-wrap" aria-hidden="true">
      <svg class="fhud-radar-svg" viewBox="0 0 108 108">
        <circle class="fhud-radar-bg" cx="54" cy="54" r="44" />
        <path class="fhud-radar-cone" d="M54,54 L23,23 M54,54 L85,23" />
        <circle class="fhud-radar-ring" cx="54" cy="54" r="44" />
        <line class="fhud-radar-tick" x1="54" y1="6" x2="54" y2="14" />
        <line class="fhud-radar-tick" x1="54" y1="94" x2="54" y2="102" />
        <line class="fhud-radar-tick" x1="6" y1="54" x2="14" y2="54" />
        <line class="fhud-radar-tick" x1="94" y1="54" x2="102" y2="54" />
        <g class="fhud-radar-blips"></g>
        <circle class="fhud-radar-self" cx="54" cy="54" r="2.5" />
      </svg>
    </div>
  `;
  root.appendChild(layerEl);

  const maxBoundEl = layerEl.querySelector('.fhud-ladder-bound.max');
  const ladderFillEl = layerEl.querySelector('.fhud-ladder-fill');
  const ladderCruiseEl = layerEl.querySelector('.fhud-ladder-cruise');
  const ladderTargetEl = layerEl.querySelector('.fhud-ladder-target');
  const ladderNeedleEl = layerEl.querySelector('.fhud-ladder-needle');
  const speedNumEl = layerEl.querySelector('.fhud-speed-num');
  const speedUnitEl = layerEl.querySelector('.fhud-speed-unit');
  const powerPctEl = layerEl.querySelector('.fhud-power-pct');
  const segFills = [...layerEl.querySelectorAll('.fhud-seg-fill')];
  const statusLineEl = layerEl.querySelector('.fhud-status-line');
  const radarBlipsEl = layerEl.querySelector('.fhud-radar-blips');
  const avoidanceEl = layerEl.querySelector('.fhud-avoidance-alert');
  const avoidanceTitleEl = layerEl.querySelector('.fhud-avoidance-title');
  const avoidanceSubEl = layerEl.querySelector('.fhud-avoidance-sub');

  // Reusable scratch math for 3D radar projection (zero per-frame GC)
  const _invQuat = new THREE.Quaternion();
  const _localVec = new THREE.Vector3();
  const _sunDir = new THREE.Vector3();

  let cruiseSpeed = 46;
  let boostSpeed = 92;

  let lastStateKey = '';
  let lastSpeedStr = '';
  let lastUnitStr = '';
  let lastPctStr = '';
  let lastStatusStr = '';
  let lastAlertActive = false;
  let lastAlertTone = '';
  let lastAlertTitle = '';
  let lastAlertSub = '';

  function setShip(shipConfig) {
    if (!shipConfig) return;
    cruiseSpeed = shipConfig.handling?.cruiseSpeed || 46;
    boostSpeed = shipConfig.handling?.boostSpeed || 92;

    const cruisePct = clamp01(cruiseSpeed / boostSpeed) * 100;
    ladderCruiseEl.style.bottom = `${cruisePct.toFixed(1)}%`;
    maxBoundEl.textContent = String(Math.round(boostSpeed * SPEED_DISPLAY_SCALE));
  }

  function updateSegments(fraction) {
    const f = clamp01(fraction) * SEGMENT_COUNT;
    for (let i = 0; i < SEGMENT_COUNT; i++) {
      const segFill = clamp01(f - i) * 100;
      segFills[i].style.width = `${segFill.toFixed(1)}%`;
    }
  }

  /**
   * Projects world-space landmarks (planets, moons, primary star, megastructures, warp beacons)
   * into the ship's local frame for the bottom-center circular radar.
   */
  function updateRadar(flight, environment, sector, activeBeaconId = null) {
    if (!environment || !sector) return;

    _invQuat.copy(flight.bodyQuaternion).invert();
    const shipPos = flight.position;
    const parts = [];

    // Helper: project a relative vector into radar (x, y) where UP = ship forward (-Z)
    const toRadarXY = (worldVec, isInfiniteDir = false) => {
      _localVec.copy(worldVec);
      if (!isInfiniteDir) _localVec.sub(shipPos);
      const dist = _localVec.length();
      if (dist < 1e-4) return null;
      _localVec.applyQuaternion(_invQuat);

      // Ship local axes: +X = right, +Y = up, -Z = forward
      const nx = _localVec.x / dist;
      const nz = _localVec.z / dist; // -1 = forward (top of radar), +1 = aft (bottom)

      let radScale;
      if (isInfiniteDir) {
        radScale = RADAR_MAX_BLIP_R;
      } else {
        // Logarithmic distance compression so close structures & distant moons all read clearly
        const normDist = Math.min(1, Math.log1p(dist / 180) / Math.log1p(3200 / 180));
        radScale = 8 + normDist * (RADAR_MAX_BLIP_R - 10);
      }

      const rx = nx * radScale;
      const ry = nz * radScale;
      return {
        x: RADAR_CENTER + rx,
        y: RADAR_CENTER + ry
      };
    };

    // 1. Primary Star / Sun (pinned cleanly on outer compass ring)
    if (sector.sky?.sunDir) {
      _sunDir.set(...sector.sky.sunDir).normalize();
      const pt = toRadarXY(_sunDir, true);
      if (pt) {
        parts.push(
          `<circle class="fhud-blip-star-halo" cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="4.8" />`,
          `<circle class="fhud-blip-star" cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="2.2" />`
        );
      }
    }

    // 2. Planets & Moons
    for (let i = 0; i < environment.celestials.length; i++) {
      const c = environment.celestials[i];
      const pt = toRadarXY(c.group.position, false);
      if (!pt) continue;
      if (c.spec.type === 'moon') {
        parts.push(`<circle class="fhud-blip-moon" cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="2.1" />`);
      } else {
        parts.push(`<circle class="fhud-blip-planet" cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.4" />`);
      }
    }

    // 3. Major Megastructures (Dead Ring Gates & Derelict Spinal Vessels)
    for (let i = 0; i < environment.gates.length; i++) {
      const pt = toRadarXY(environment.gates[i].group.position, false);
      if (pt) {
        parts.push(`<circle class="fhud-blip-structure" cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="2.0" />`);
      }
    }
    for (let i = 0; i < environment.derelicts.length; i++) {
      const pt = toRadarXY(environment.derelicts[i].position, false);
      if (pt) {
        parts.push(`<circle class="fhud-blip-structure" cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="2.3" />`);
      }
    }

    // 4. Enabled Warp Navigation Beacons (cyan diamond blips)
    const warpBeacons = environment.getWarpBeacons ? environment.getWarpBeacons() : [];
    for (let i = 0; i < warpBeacons.length; i++) {
      const b = warpBeacons[i];
      const pt = toRadarXY(b.group.position, false);
      if (!pt) continue;
      const isActive = activeBeaconId && b.id === activeBeaconId;
      const s = isActive ? 3.8 : 2.9;
      const cls = isActive ? 'fhud-blip-warp is-active' : 'fhud-blip-warp';
      const x = pt.x.toFixed(1);
      const y = pt.y.toFixed(1);
      parts.push(
        `<polygon class="${cls}" points="${x},${(pt.y - s).toFixed(1)} ${(pt.x + s).toFixed(1)},${y} ${x},${(pt.y + s).toFixed(1)} ${(pt.x - s).toFixed(1)},${y}" />`
      );
    }

    radarBlipsEl.innerHTML = parts.join('');
  }

  function update({ flight, warpState, hyperState, avoidState, hoveredBeaconId = null, environment, sector }) {
    if (!flight) return;

    const avoidActive = Boolean(avoidState?.active);
    const hPhase = hyperState?.phase || BEACON_WARP_PHASE.IDLE;
    const beaconWarpBanner = !avoidActive && hPhase !== BEACON_WARP_PHASE.IDLE;

    const alertActive = avoidActive || beaconWarpBanner;
    const alertTone = avoidActive ? 'danger' : 'orbital';

    if (alertActive !== lastAlertActive) {
      avoidanceEl.classList.toggle('is-active', alertActive);
      avoidanceEl.setAttribute('aria-hidden', alertActive ? 'false' : 'true');
      lastAlertActive = alertActive;
    }
    if (alertActive) {
      if (alertTone !== lastAlertTone) {
        avoidanceEl.dataset.tone = alertTone;
        lastAlertTone = alertTone;
      }
      let titleText;
      let subText;
      if (avoidActive) {
        const bodyLabel = avoidState.bodyName ? avoidState.bodyName.toUpperCase() : '';
        titleText = 'PLANETARY COLLISION AVOIDANCE';
        subText = bodyLabel
          ? `AUTOPILOT OVERRIDE · REDIRECTING AWAY FROM ${bodyLabel}`
          : 'AUTOPILOT OVERRIDE · REDIRECTING COURSE';
      } else {
        const targetLabel = (hyperState?.targetName || 'WARP BEACON').toUpperCase();
        if (hPhase === BEACON_WARP_PHASE.ALIGNING) {
          titleText = `AUTOPILOT ALIGNING · ${targetLabel}`;
          subText = 'ORIENTING ON BEACON VECTOR · PRESS X TO CANCEL';
        } else if (hPhase === BEACON_WARP_PHASE.CHARGING) {
          const pct = Math.round((hyperState?.charge || 0) * 100);
          titleText = `WARP DRIVE SPOOLING · ${targetLabel}`;
          subText = `JUMP LOCK ${pct}% · PRESS X TO CANCEL`;
        } else {
          const remDist = formatDistance(hyperState?.remainingDistance || 0);
          const eta = Math.max(0.1, hyperState?.etaSeconds || 0).toFixed(1);
          titleText = `AUTOPILOT WARP · ${targetLabel}`;
          subText = `REMAINING ${remDist} · ETA ${eta}S`;
        }
      }
      if (titleText !== lastAlertTitle) {
        avoidanceTitleEl.textContent = titleText;
        lastAlertTitle = titleText;
      }
      if (subText !== lastAlertSub) {
        avoidanceSubEl.textContent = subText;
        lastAlertSub = subText;
      }
    }

    const cfgCruise = flight.config?.cruiseSpeed || cruiseSpeed;
    const cfgBoost = flight.config?.boostSpeed || boostSpeed;
    const extraWarp = (warpState?.extraSpeed || 0) + (hyperState?.extraSpeed || 0);
    const totalSpeed = flight.speed + extraWarp;

    const targetSpeed = computeTargetSpeed(flight.throttleSetting, cfgCruise, cfgBoost);
    const actualNorm = clamp01(flight.speed / cfgBoost);
    const targetNorm = clamp01(targetSpeed / cfgBoost);

    const hCharge = hyperState?.charge || 0;
    const hLevel = hyperState?.level || 0;

    let stateKey = 'cruise';
    let statusText = '';
    let pctText = `${Math.round(actualNorm * 100)}%`;
    let segmentFraction = actualNorm;
    let ladderNorm = actualNorm;

    if (warpState?.active) {
      const rem = clamp01(1 - (warpState.progress ?? 1));
      stateKey = 'arrival';
      statusText = 'WARP ARRIVAL';
      pctText = formatMultiplier(totalSpeed / cfgBoost);
      segmentFraction = rem;
      ladderNorm = 1;
    } else if (hPhase === BEACON_WARP_PHASE.ALIGNING) {
      stateKey = 'charging';
      statusText = 'ALIGNING TO BEACON';
      pctText = 'LOCK';
      segmentFraction = 0.25;
    } else if (hPhase === BEACON_WARP_PHASE.CHARGING) {
      const chargePct = Math.round(hCharge * 100);
      stateKey = 'charging';
      statusText = chargePct >= 82 ? 'JUMP IMMINENT' : 'SPOOLING WARP';
      pctText = `${chargePct}%`;
      segmentFraction = hCharge;
    } else if (hPhase === BEACON_WARP_PHASE.WARPING) {
      const mult = Math.max(1, totalSpeed / cfgBoost);
      const interplanetary = (hyperState?.cruise || 0) > INTERPLANETARY_HUD_THRESHOLD;
      stateKey = interplanetary ? 'hyperwarp' : 'warp';
      statusText = interplanetary ? 'INTERPLANETARY WARP' : 'BEACON WARP ACTIVE';
      pctText = formatMultiplier(mult);
      segmentFraction = Math.max(hLevel, 1 - (hyperState?.progress || 0));
      ladderNorm = 1;
    } else {
      const speedDelta = targetSpeed - flight.speed;
      if (hCharge > 0.02) {
        stateKey = 'cruise';
        statusText = 'WARP ABORTED';
        segmentFraction = hCharge;
      } else if (flight.speed < 0.8 && flight.throttleSetting <= 0.01) {
        stateKey = 'stopped';
        statusText = 'ALL STOP';
      } else if (flight.isBoosting) {
        stateKey = 'boost';
        statusText = 'AFTERBURN';
      } else if (speedDelta < -3.5) {
        stateKey = targetSpeed <= 0.5 ? 'stopped' : 'cruise';
        statusText = targetSpeed <= 0.5 ? 'BRAKING' : 'DECELERATING';
      } else if (speedDelta > 3.5) {
        stateKey = 'cruise';
        statusText = 'ACCELERATING';
      } else if (flight.speed < cfgCruise * 0.45) {
        stateKey = 'cruise';
        statusText = 'LOW THRUST';
      } else {
        stateKey = 'cruise';
        statusText = '';
      }
    }

    if (avoidActive && (avoidState?.strength ?? 0) > 0) {
      stateKey = 'avoidance';
      statusText = 'AUTOPILOT OVERRIDE';
    }

    if (stateKey !== lastStateKey) {
      layerEl.dataset.state = stateKey;
      lastStateKey = stateKey;
    }
    // Unit adapts to magnitude: m/s in combat, km/s on mini-warp, fractions of c between worlds
    const { value: speedStr, unit: unitStr } = formatSpeed(totalSpeed);
    if (speedStr !== lastSpeedStr) {
      speedNumEl.textContent = speedStr;
      lastSpeedStr = speedStr;
    }
    if (unitStr !== lastUnitStr) {
      speedUnitEl.textContent = unitStr;
      lastUnitStr = unitStr;
    }
    if (pctText !== lastPctStr) {
      powerPctEl.textContent = pctText;
      lastPctStr = pctText;
    }
    if (statusText !== lastStatusStr) {
      statusLineEl.textContent = statusText;
      lastStatusStr = statusText;
    }

    const ladderPct = (ladderNorm * 100).toFixed(2);
    ladderFillEl.style.height = `${ladderPct}%`;
    ladderNeedleEl.style.bottom = `${ladderPct}%`;
    ladderTargetEl.style.bottom = `${(targetNorm * 100).toFixed(2)}%`;

    updateSegments(segmentFraction);
    updateRadar(flight, environment, sector, hyperState?.targetId || hoveredBeaconId);
  }

  function dispose() {
    layerEl.remove();
  }

  return {
    setShip,
    update,
    dispose
  };
}
