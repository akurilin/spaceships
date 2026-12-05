import * as THREE from 'three';
import { StreakTunnel } from './streakTunnel.js';
import { CruiseTunnel } from './cruiseTunnel.js';
import { SPEED_OF_LIGHT_UPS, UNITS_PER_KM } from '../config/units.js';
import { THROTTLE_CRUISE, TURN_RATE_SCALE, TURN_RESPONSE } from './flightController.js';

/*
 * Beacon Autopilot Warp Drive
 * ---------------------------
 * Replaces manual free-fly hyperspeed with targeted beacon-to-beacon autopilot jumps:
 *
 *   trigger(beacon)         nose aligned         charge full           arrived at standoff
 *         │                      │                    │                         │
 *   IDLE ─┴─► ALIGNING ──────────┴──► CHARGING ───────┴──► WARPING ─────────────┴──► IDLE
 *               │  (autopilot slews     (drive spools,       (symmetric log-scale
 *               │   ship onto beacon;    fine alignment       S-curve straight to
 *               │   X cancels)           locks < 0.5°;        beacon standoff; VFX &
 *               │                        X cancels)           audio scale with speed)
 *               └── LOS blocked by planet → IDLE (aborted)
 *
 * Line-of-sight rule: a warp beacon occluded by any celestial body cannot be targeted or
 * jumped to (curving around planets is deferred).
 *
 * Floating-origin safety: during WARPING, distance progress is integrated in float64 scalar
 * distance along the unit direction vector `_dir`, and `_startPos`/`_endPos` are shifted in
 * `shiftFrame(delta)` whenever main.js rebases the world origin — zero float32 jitter even
 * across 0.6+ AU interplanetary jumps.
 */

export const BEACON_WARP_PHASE = Object.freeze({
  IDLE: 'idle',
  ALIGNING: 'aligning',
  CHARGING: 'charging',
  WARPING: 'warping'
});
const P = BEACON_WARP_PHASE;

// Minimum distance (world units, 100 u = 1 km) required to initiate a beacon warp
export const BEACON_MIN_WARP_DISTANCE = 1400; // 14 km
// Safe arrival standoff short of the target beacon along the approach vector (1.6 km)
export const BEACON_ARRIVAL_STANDOFF = 160;
// Drive charge-up time once aligned (seconds — full rising whine, FOV inhale & streak gathering ceremony)
export const BEACON_WARP_CHARGE_TIME = 1.2;
// Angular error threshold (rad) below which ALIGNING transitions into CHARGING (~8°)
const ALIGN_READY_ANGLE = THREE.MathUtils.degToRad(8.0);
// Autopilot slew authority relative to normal manual turn rate (crisp, futuristic alignment)
const AUTOPILOT_TURN_AUTHORITY = 1.35;
// Critically-damped PD gains for autopilot nose slew (matches mouseAim.js closed-loop law)
const AUTOPILOT_NAT_FREQ = 5.0;
const AUTOPILOT_PD_KP = (AUTOPILOT_NAT_FREQ * AUTOPILOT_NAT_FREQ) / TURN_RESPONSE;
const AUTOPILOT_PD_KV = (2 * AUTOPILOT_NAT_FREQ) / TURN_RESPONSE - 1;
const CHARGE_DECAY_RATE = 3.2;

// Log-scale transit duration bounds (seconds)
const TRANSIT_MIN_SECONDS = 2.2;
const TRANSIT_MAX_SECONDS = 9.5;
// Reference local distance scale (u) for the symmetric log-decade speed curve
const CURVE_LOCAL_SCALE = 4000;
// Minimum base mini-warp speed scale for VFX normalization
const VFX_BASE_SPEED_MULTIPLIER = 20;

// VFX & camera tuning (same visual language as warp-in arrival & hyperspeed tunnel)
const STREAK_COUNT = 150;
const STREAK_SEED = 4242;
const CHARGE_RUSH_SPEED = 42.0;
const CRUISE_RUSH_SPEED = 320.0;
const CHARGE_FOV_PULL = 5.0;
const PEAK_FOV_KICK = 13.0;
const CHARGE_SHAKE = 0.14;
const CRUISE_SHAKE = 0.05;
const FOV_SETTLE_RATE = 5.0;

// Interplanetary cruise tier VFX thresholds (u/s):
//   local mini-warp (< 5,000 km/s) stays crisp cyan-ivory streaks;
//   interplanetary jumps (0.15c+) build the violet hyperspace tunnel shell.
const CRUISE_VFX_START_SPEED = 500_000;
const CRUISE_VFX_FULL_SPEED = 0.15 * SPEED_OF_LIGHT_UPS;
const INTERPLANETARY_SHAKE = 0.05;
const CRUISE_STREAK_COUNT = 220;
const CRUISE_STREAK_SEED = 9191;
const CRUISE_RUSH = 900.0;
const CRUISE_RUSH_BOOST = 380.0;
const CRUISE_SECONDARY_COLOR = new THREE.Color(0xb48cff);
// Remaining transit time (s) at which the deceleration release sweep sound fires
const RELEASE_AUDIO_LEAD_TIME = 1.15;

// Scratch vectors for LOS queries (zero per-frame GC)
const _losDir = new THREE.Vector3();
const _losOc = new THREE.Vector3();

/**
 * Estimates autopilot warp transit time (in seconds, excluding initial slew/charge)
 * between two points separated by `distanceUnits`.
 */
export function estimateBeaconWarpTransitSeconds(distanceUnits) {
  if (!Number.isFinite(distanceUnits) || distanceUnits <= BEACON_ARRIVAL_STANDOFF) return 0;
  const travelDist = Math.max(100, distanceUnits - BEACON_ARRIVAL_STANDOFF);
  const kmVal = Math.max(10, travelDist / UNITS_PER_KM);
  return THREE.MathUtils.clamp(1.35 + Math.log10(kmVal) * 0.9, TRANSIT_MIN_SECONDS, TRANSIT_MAX_SECONDS);
}

/**
 * Estimates total door-to-door jump ETA (charge + transit) rounded to whole seconds for UI/editor.
 */
export function estimateBeaconWarpSeconds(distanceUnits) {
  if (!Number.isFinite(distanceUnits) || distanceUnits <= BEACON_ARRIVAL_STANDOFF) return 0;
  return Math.max(1, Math.round(estimateBeaconWarpTransitSeconds(distanceUnits) + BEACON_WARP_CHARGE_TIME));
}

/**
 * Symmetric C¹ log-decade S-curve mapping normalized time `u ∈ [0, 1]` to traveled distance
 * fraction `f(u) ∈ [0, 1]` with `f(0)=0, f'(0)=0, f(1)=1, f'(1)=0`.
 *
 * Across 6 orders of magnitude (15 km → 1 AU), departure and arrival smoothly traverse
 * exponential decades so planets shrink/loom naturally instead of snapping in a single frame.
 */
export function evaluateWarpCurve(u, alpha) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const denom = Math.expm1(alpha);
  if (denom <= 1e-6) {
    // Smooth cubic fallback for tiny alpha
    return u * u * (3 - 2 * u);
  }
  if (u <= 0.5) {
    const t = u * 2;
    const s = t * t * (2 - t);
    return (0.5 * Math.expm1(alpha * s)) / denom;
  }
  const t = (1 - u) * 2;
  const s = t * t * (2 - t);
  return 1 - (0.5 * Math.expm1(alpha * s)) / denom;
}

/**
 * Analytical derivative df/du of `evaluateWarpCurve` for exact instantaneous warp speed.
 */
export function evaluateWarpCurveDerivative(u, alpha) {
  if (u <= 0 || u >= 1) return 0;
  const denom = Math.expm1(alpha);
  if (denom <= 1e-6) {
    return 6 * u * (1 - u);
  }
  const t = u <= 0.5 ? u * 2 : (1 - u) * 2;
  const s = t * t * (2 - t);
  const dsDt = t * (4 - 3 * t);
  // dt/du = ±2, factor of 0.5 cancels with 2 → alpha * dsDt * exp(alpha * s) / denom
  return (alpha * dsDt * Math.exp(alpha * s)) / denom;
}

/**
 * Returns true iff the straight line segment from `origin` to `targetPos` does NOT intersect
 * any celestial body's solid/visual sphere in `bodies`.
 *
 * Accepts either runtime `environment.celestials` entries (`{ group, radius, floorRadius, collidable }`)
 * or plain test objects (`{ position, radius, floorRadius, collidable }`).
 */
export function isBeaconLineOfSightClear(origin, targetPos, bodies = [], { radiusMargin = 0 } = {}) {
  if (!bodies || bodies.length === 0) return true;
  _losDir.subVectors(targetPos, origin);
  const dist = _losDir.length();
  if (dist < 1e-4) return true;
  _losDir.multiplyScalar(1 / dist);

  for (let i = 0; i < bodies.length; i++) {
    const c = bodies[i];
    const center = c.group ? c.group.position : c.position;
    if (!center) continue;
    const baseR = c.collidable && Number.isFinite(c.floorRadius) ? c.floorRadius : c.radius;
    const r = Math.max(0, (baseR || 0) + radiusMargin);
    if (r <= 0) continue;

    _losOc.subVectors(origin, center);
    const b = _losOc.dot(_losDir);
    const cVal = _losOc.lengthSq() - r * r;
    // Origin already inside sphere and heading inward
    if (cVal <= 0) {
      if (b < 0) return false;
      continue;
    }
    const disc = b * b - cVal;
    if (disc < 0) continue;
    const sqrtDisc = Math.sqrt(disc);
    const tNear = -b - sqrtDisc;
    const tFar = -b + sqrtDisc;
    if (tFar > 0 && tNear < dist && tNear > 0) {
      return false;
    }
  }
  return true;
}

export class BeaconWarpDrive {
  constructor(scene = null) {
    this.phase = P.IDLE;
    this.charge = 0; // 0..1 charge progress
    this.travel = 0;
    this.cruiseTravel = 0;

    // Active jump target & trajectory state
    this.targetBeacon = null; // live environment.beacons entry
    this.targetId = null;
    this.targetName = '';
    this._startPos = new THREE.Vector3();
    this._endPos = new THREE.Vector3();
    this._dir = new THREE.Vector3(0, 0, -1);
    this._targetQuat = new THREE.Quaternion();
    this._totalDist = 0;
    this._prevTraveled = 0;
    this._transitDuration = 0;
    this._transitElapsed = 0;
    this._curveAlpha = 1;
    this._releaseSoundFired = false;

    // Optional 3D VFX (skipped when instantiated headless in unit tests)
    this.root = null;
    this.streakTunnel = null;
    this.cruiseStreaks = null;
    this.cruiseTunnel = null;
    if (scene) {
      this.root = new THREE.Group();
      this.root.name = 'BeaconWarpVFX';
      this.root.visible = false;
      scene.add(this.root);
      this.streakTunnel = new StreakTunnel(this.root, { count: STREAK_COUNT, seed: STREAK_SEED });
      this.cruiseStreaks = new StreakTunnel(this.root, {
        count: CRUISE_STREAK_COUNT,
        seed: CRUISE_STREAK_SEED,
        innerRadius: 9,
        radialSpread: 60,
        zSpan: 300,
        zWrapOffset: 200
      });
      this.cruiseStreaks.setCoreColor(new THREE.Color(0xffffff));
      this.cruiseTunnel = new CruiseTunnel(this.root);
    }

    this.accentColor = new THREE.Color(0x9be6ff);
    this._forward = new THREE.Vector3();
    this._toTarget = new THREE.Vector3();
    this._localTarget = new THREE.Vector3();
    this._invQuat = new THREE.Quaternion();
    this._alignDelta = new THREE.Quaternion();
    this._quat = new THREE.Quaternion();
    this._negZ = new THREE.Vector3(0, 0, -1);
    this._axisX = new THREE.Vector3(1, 0, 0);

    // Reusable autopilot steering command during ALIGNING & CHARGING
    this._autopilotInput = {
      steerX: 0,
      steerY: 0,
      throttle: 0,
      strafe: 0,
      roll: 0,
      directRate: true,
      crispBrake: false
    };

    // Reused every frame (read by main.js / cameraRig.js / flightHud.js / warpBeaconHud.js)
    this.state = {
      active: false,
      phase: P.IDLE,
      aligning: false,
      charging: false,
      warping: false,
      charge: 0,
      progress: 0, // 0..1 transit progress during WARPING
      level: 0, // 0..1 visual warp intensity (camera pull, FOV, streaks, audio drone)
      extraSpeed: 0,
      cruise: 0, // 0..1 interplanetary hyperspace tunnel VFX tier
      fovKick: 0,
      shake: 0,
      fovSettleRate: FOV_SETTLE_RATE,
      throttleBoost: 0,
      alignAngleRad: 0,
      remainingDistance: 0,
      etaSeconds: 0,
      targetId: null,
      targetName: '',
      autopilotInput: null, // non-null while autopilot owns steering (ALIGNING / CHARGING)
      delta: new THREE.Vector3(),
      events: {
        started: false,
        chargeStarted: false,
        chargeCancelled: false,
        engaged: false,
        decelerating: false,
        arrived: false,
        obstructed: false
      }
    };
  }

  /** Tint streaks to match the sector (and lightly the ship). */
  setAccent(sectorHex = '#54bcd1', shipHex = null) {
    this.accentColor.set(sectorHex || '#54bcd1');
    if (shipHex) this.accentColor.lerp(new THREE.Color(shipHex), 0.35);
    this.accentColor.lerp(new THREE.Color(0xfff2d6), 0.25);
    if (this.streakTunnel) {
      this.streakTunnel.setEdgeColor(this.accentColor);
      const secondary = this.accentColor.clone().lerp(CRUISE_SECONDARY_COLOR, 0.65);
      this.cruiseStreaks.setEdgeColor(secondary);
      this.cruiseTunnel.setColors(this.accentColor, secondary);
    }
  }

  /** Floating-origin rebase: keep trajectory anchors and VFX riding on the ship. */
  shiftFrame(delta) {
    this._startPos.add(delta);
    this._endPos.add(delta);
    if (this.streakTunnel) {
      this.streakTunnel.shift(delta);
      this.cruiseStreaks.shift(delta);
      this.cruiseTunnel.shift(delta);
    }
  }

  isBusy() {
    return this.phase !== P.IDLE;
  }

  isWarping() {
    return this.phase === P.WARPING;
  }

  /**
   * Attempts to engage autopilot warp toward `beacon` (an enabled `kind === 'warp'` beacon).
   * Returns `{ ok, reason }` so callers can display concise feedback if blocked.
   */
  engage(beacon, { flight, bodies = [], cameraPos = null } = {}) {
    if (!beacon || !flight) return { ok: false, reason: 'invalid' };
    if (beacon.enabled === false || beacon.spec?.enabled === false) {
      return { ok: false, reason: 'disabled' };
    }
    if (this.phase === P.WARPING) {
      return { ok: false, reason: 'already-warping' };
    }

    const targetPos = beacon.group ? beacon.group.position : beacon.position;
    if (!targetPos) return { ok: false, reason: 'invalid' };

    const dist = flight.position.distanceTo(targetPos);
    if (dist < BEACON_MIN_WARP_DISTANCE) {
      return { ok: false, reason: 'too-close' };
    }
    if (!isBeaconLineOfSightClear(flight.position, targetPos, bodies)) {
      return { ok: false, reason: 'obstructed' };
    }
    if (cameraPos && !isBeaconLineOfSightClear(cameraPos, targetPos, bodies)) {
      return { ok: false, reason: 'obstructed' };
    }

    this.targetBeacon = beacon;
    this.targetId = beacon.id || beacon.spec?.id || null;
    this.targetName = beacon.spec?.name || beacon.name || 'Warp Beacon';
    this._releaseSoundFired = false;
    this._transitElapsed = 0;
    this._prevTraveled = 0;

    // Check current angle to decide whether we start in ALIGNING or jump straight to CHARGING
    flight.getForward(this._forward);
    this._toTarget.subVectors(targetPos, flight.position).normalize();
    const dot = THREE.MathUtils.clamp(this._forward.dot(this._toTarget), -1, 1);
    const angle = Math.acos(dot);

    if (angle <= ALIGN_READY_ANGLE) {
      this.phase = P.CHARGING;
      this.charge = 0;
      this.state.events.started = true;
      this.state.events.chargeStarted = true;
    } else {
      this.phase = P.ALIGNING;
      this.charge = 0;
      this.state.events.started = true;
    }

    return { ok: true, phase: this.phase };
  }

  /** Cancels an active alignment or charge before transit commits. Returns true if cancelled. */
  cancel() {
    if (this.phase === P.ALIGNING || this.phase === P.CHARGING) {
      const wasCharging = this.phase === P.CHARGING;
      this.phase = P.IDLE;
      this.targetBeacon = null;
      this.targetId = null;
      this.targetName = '';
      this.state.events.chargeCancelled = wasCharging;
      return true;
    }
    return false;
  }

  reset() {
    this.phase = P.IDLE;
    this.charge = 0;
    this.targetBeacon = null;
    this.targetId = null;
    this.targetName = '';
    this._totalDist = 0;
    this._prevTraveled = 0;
    this._transitDuration = 0;
    this._transitElapsed = 0;
    this._releaseSoundFired = false;
    if (this.root) this.root.visible = false;

    const s = this.state;
    s.active = false;
    s.phase = P.IDLE;
    s.aligning = false;
    s.charging = false;
    s.warping = false;
    s.charge = 0;
    s.progress = 0;
    s.level = 0;
    s.extraSpeed = 0;
    s.cruise = 0;
    s.fovKick = 0;
    s.shake = 0;
    s.throttleBoost = 0;
    s.alignAngleRad = 0;
    s.remainingDistance = 0;
    s.etaSeconds = 0;
    s.targetId = null;
    s.targetName = '';
    s.autopilotInput = null;
    s.delta.set(0, 0, 0);
    this._clearEvents();
  }

  _clearEvents() {
    const ev = this.state.events;
    ev.started = false;
    ev.chargeStarted = false;
    ev.chargeCancelled = false;
    ev.engaged = false;
    ev.decelerating = false;
    ev.arrived = false;
    ev.obstructed = false;
  }

  _getTargetPos() {
    if (!this.targetBeacon) return null;
    return this.targetBeacon.group ? this.targetBeacon.group.position : this.targetBeacon.position;
  }

  /** Computes critically-damped PD steering input to point the ship's nose at `targetPos`. */
  _computeAlignmentSteer(flight, targetPos) {
    const cfg = flight.config;
    const baseMaxYaw = cfg.yawRate * TURN_RATE_SCALE;
    const baseMaxPitch = cfg.pitchRate * TURN_RATE_SCALE;
    const maxYaw = baseMaxYaw * AUTOPILOT_TURN_AUTHORITY;
    const maxPitch = baseMaxPitch * AUTOPILOT_TURN_AUTHORITY;

    this._toTarget.subVectors(targetPos, flight.position).normalize();
    this._invQuat.copy(flight.bodyQuaternion).invert();
    this._localTarget.copy(this._toTarget).applyQuaternion(this._invQuat);

    const planar = Math.hypot(this._localTarget.x, this._localTarget.y);
    const totalAngle = Math.atan2(planar, -this._localTarget.z);

    let errX = 0;
    let errY = 0;
    if (planar > 1e-5) {
      errX = totalAngle * (this._localTarget.x / planar);
      errY = totalAngle * (this._localTarget.y / planar);
    } else if (this._localTarget.z > 0) {
      errY = Math.PI;
    }

    const cmdYawVel = THREE.MathUtils.clamp(AUTOPILOT_PD_KP * errX - AUTOPILOT_PD_KV * flight.yawVel, -maxYaw, maxYaw);
    const cmdPitchVel = THREE.MathUtils.clamp(
      AUTOPILOT_PD_KP * errY - AUTOPILOT_PD_KV * flight.pitchVel,
      -maxPitch,
      maxPitch
    );

    const inp = this._autopilotInput;
    inp.steerX = baseMaxYaw > 1e-4 ? THREE.MathUtils.clamp(cmdYawVel / baseMaxYaw, -AUTOPILOT_TURN_AUTHORITY, AUTOPILOT_TURN_AUTHORITY) : 0;
    inp.steerY = baseMaxPitch > 1e-4 ? THREE.MathUtils.clamp(cmdPitchVel / baseMaxPitch, -AUTOPILOT_TURN_AUTHORITY, AUTOPILOT_TURN_AUTHORITY) : 0;
    inp.throttle = 0;
    inp.strafe = 0;
    inp.roll = 0;
    inp.directRate = true;
    inp.crispBrake = false;
    return totalAngle;
  }

  /** Locks trajectory anchors and enters the WARPING transit phase. */
  _commitWarp(flight, targetPos) {
    this._startPos.copy(flight.position);
    this._dir.subVectors(targetPos, this._startPos);
    const rawDist = this._dir.length();
    if (rawDist < 1e-3) {
      this.reset();
      return;
    }
    this._dir.multiplyScalar(1 / rawDist);
    this._totalDist = Math.max(100, rawDist - BEACON_ARRIVAL_STANDOFF);
    this._endPos.copy(this._startPos).addScaledVector(this._dir, this._totalDist);
    this._prevTraveled = 0;
    this._transitElapsed = 0;
    this._transitDuration = estimateBeaconWarpTransitSeconds(rawDist);
    this._curveAlpha = Math.max(0.5, Math.log(1 + this._totalDist / CURVE_LOCAL_SCALE));
    this._releaseSoundFired = false;

    // Shortest-arc target attitude facing exact jump vector
    flight.getForward(this._forward);
    if (this._forward.dot(this._dir) < -0.999) {
      this._alignDelta.setFromAxisAngle(this._axisX, Math.PI);
    } else {
      this._alignDelta.setFromUnitVectors(this._forward, this._dir);
    }
    this._targetQuat.copy(this._alignDelta).multiply(flight.bodyQuaternion).normalize();

    this.phase = P.WARPING;
    this.charge = 1;
    this.state.events.engaged = true;
  }

  /**
   * Advances the beacon warp autopilot by `dt`.
   * Note: `engage()` may have set `events.started` / `events.chargeStarted` earlier in the same
   * frame; pass `preservePendingEvents = true` or call `engage()` before `update()`.
   */
  update(dt, { flight, bodies = [], blocked = false } = {}) {
    const s = this.state;
    const ev = s.events;
    // Preserve one-shot events triggered by engage()/cancel() earlier this frame, then clear for next
    const hadStarted = ev.started;
    const hadChargeStarted = ev.chargeStarted;
    const hadChargeCancelled = ev.chargeCancelled;
    this._clearEvents();
    ev.started = hadStarted;
    ev.chargeStarted = hadChargeStarted;
    ev.chargeCancelled = hadChargeCancelled;

    s.delta.set(0, 0, 0);
    s.extraSpeed = 0;
    s.autopilotInput = null;

    if (blocked && this.phase !== P.IDLE) {
      this.cancel();
    }

    const targetPos = this._getTargetPos();
    if (this.phase !== P.IDLE && (!targetPos || this.targetBeacon?.enabled === false || this.targetBeacon?.spec?.enabled === false)) {
      this.reset();
    }

    let extraSpeed = 0;
    let progress = 0;
    let remainingDist = 0;
    let etaSeconds = 0;
    let alignAngle = 0;

    if (this.phase === P.ALIGNING || this.phase === P.CHARGING) {
      // Abort if a planet moved into line-of-sight before jump engaged
      if (!isBeaconLineOfSightClear(flight.position, targetPos, bodies)) {
        const wasCharging = this.phase === P.CHARGING;
        this.phase = P.IDLE;
        this.targetBeacon = null;
        this.targetId = null;
        this.targetName = '';
        ev.obstructed = true;
        if (wasCharging) ev.chargeCancelled = true;
      } else {
        alignAngle = this._computeAlignmentSteer(flight, targetPos);
        s.autopilotInput = this._autopilotInput;
        remainingDist = Math.max(0, flight.position.distanceTo(targetPos) - BEACON_ARRIVAL_STANDOFF);
        const transitEst = estimateBeaconWarpTransitSeconds(remainingDist + BEACON_ARRIVAL_STANDOFF);

        if (this.phase === P.ALIGNING) {
          this.charge = Math.max(0, this.charge - dt * CHARGE_DECAY_RATE);
          etaSeconds = transitEst + BEACON_WARP_CHARGE_TIME;
          if (alignAngle <= ALIGN_READY_ANGLE) {
            this.phase = P.CHARGING;
            ev.chargeStarted = true;
          }
        } else {
          // CHARGING
          this.charge = Math.min(1, this.charge + dt / BEACON_WARP_CHARGE_TIME);
          etaSeconds = transitEst + Math.max(0, (1 - this.charge) * BEACON_WARP_CHARGE_TIME);
          if (this.charge >= 1) {
            this._commitWarp(flight, targetPos);
          }
        }
      }
    }

    if (this.phase === P.WARPING) {
      this._transitElapsed += dt;
      const u = Math.min(1, this._transitElapsed / Math.max(0.001, this._transitDuration));
      progress = u;

      const traveled = evaluateWarpCurve(u, this._curveAlpha) * this._totalDist;
      const stepDist = Math.max(0, traveled - this._prevTraveled);
      this._prevTraveled = traveled;

      const deriv = evaluateWarpCurveDerivative(u, this._curveAlpha);
      extraSpeed = (deriv * this._totalDist) / Math.max(0.001, this._transitDuration);
      remainingDist = Math.max(0, this._totalDist - traveled);
      etaSeconds = Math.max(0, this._transitDuration - this._transitElapsed);

      // Fire deceleration release audio smoothly on approach
      if (!this._releaseSoundFired && etaSeconds <= RELEASE_AUDIO_LEAD_TIME) {
        this._releaseSoundFired = true;
        ev.decelerating = true;
      }

      // Lock ship attitude cleanly onto the warp heading with zero bank & steady cruise baseline
      flight.bodyQuaternion.slerp(this._targetQuat, 1 - Math.exp(-12.0 * dt)).normalize();
      flight.bank *= Math.exp(-8.0 * dt);
      flight.yawVel = 0;
      flight.pitchVel = 0;
      flight.smoothSteerX = 0;
      flight.smoothSteerY = 0;
      flight.smoothRoll = 0;
      flight.smoothStrafe = 0;
      flight._syncQuaternion();
      flight.throttleSetting = THROTTLE_CRUISE;
      flight.throttleNorm = THROTTLE_CRUISE;
      flight.speed = flight.config.cruiseSpeed;
      flight.getForward(this._forward);
      flight.velocity.copy(this._forward).multiplyScalar(flight.speed);

      s.delta.copy(this._dir).multiplyScalar(stepDist);
      flight.position.add(s.delta);

      if (u >= 1) {
        // Snap exact final attitude & cleanly hand flight control back to the pilot
        flight.bodyQuaternion.copy(this._targetQuat);
        flight.bank = 0;
        flight._syncQuaternion();
        flight.getForward(this._forward);
        flight.velocity.copy(this._forward).multiplyScalar(flight.config.cruiseSpeed);

        const arrivedName = this.targetName;
        this.phase = P.IDLE;
        this.charge = 0;
        this.targetBeacon = null;
        this.targetId = null;
        this.targetName = arrivedName;
        ev.arrived = true;
      }
    } else if (this.phase === P.IDLE) {
      this.charge = Math.max(0, this.charge - dt * CHARGE_DECAY_RATE);
    }

    // Visual & camera multipliers (same normalized 0..1 curve as old HyperspeedDrive)
    const baseExtra = (VFX_BASE_SPEED_MULTIPLIER - 1) * (flight.config?.boostSpeed || 92);
    const vfx = baseExtra > 0 ? Math.min(1, Math.cbrt(extraSpeed / baseExtra)) : 0;
    const chargeOnly = this.charge * (1 - vfx);
    const cruiseT =
      extraSpeed > CRUISE_VFX_START_SPEED
        ? Math.log(extraSpeed / CRUISE_VFX_START_SPEED) / Math.log(CRUISE_VFX_FULL_SPEED / CRUISE_VFX_START_SPEED)
        : 0;
    const cruise = THREE.MathUtils.smoothstep(cruiseT, 0, 1);

    s.active = this.phase !== P.IDLE || this.charge > 0;
    s.phase = this.phase;
    s.aligning = this.phase === P.ALIGNING;
    s.charging = this.phase === P.CHARGING;
    s.warping = this.phase === P.WARPING;
    s.charge = this.charge;
    s.progress = progress;
    s.level = vfx;
    s.extraSpeed = extraSpeed;
    s.cruise = cruise;
    s.fovKick = -CHARGE_FOV_PULL * chargeOnly + PEAK_FOV_KICK * vfx;
    s.shake = CHARGE_SHAKE * chargeOnly * this.charge + CRUISE_SHAKE * vfx + INTERPLANETARY_SHAKE * cruise;
    s.throttleBoost = Math.max(this.charge, vfx);
    s.alignAngleRad = alignAngle;
    s.remainingDistance = remainingDist;
    s.etaSeconds = etaSeconds;
    s.targetId = this.targetId;
    s.targetName = this.targetName;

    // Update 3D streak & interplanetary cruise tunnels
    if (this.root) {
      const showVfx = this.phase === P.CHARGING || this.phase === P.WARPING || this.charge > 0.005;
      this.root.visible = showVfx;
      if (showVfx) {
        flight.getForward(this._forward);
        this.travel += dt * (CHARGE_RUSH_SPEED * this.charge + CRUISE_RUSH_SPEED * vfx + CRUISE_RUSH_BOOST * cruise);
        this._quat.setFromUnitVectors(this._negZ, this._forward);
        this.streakTunnel.update(flight.position, this._quat, {
          travel: this.travel,
          lengthScale: 1.5 + 6.0 * this.charge + 70.0 * vfx + 60.0 * cruise,
          widthScale: 0.6 + 0.5 * vfx + 0.4 * cruise,
          opacity: 0.35 * chargeOnly * this.charge + 0.85 * Math.sqrt(vfx) * (1 - 0.35 * cruise)
        });

        this.cruiseStreaks.group.visible = cruise > 0.002;
        if (this.cruiseStreaks.group.visible) {
          this.cruiseTravel += dt * CRUISE_RUSH * cruise;
          this.cruiseStreaks.update(flight.position, this._quat, {
            travel: this.cruiseTravel,
            lengthScale: 40.0 + 120.0 * cruise,
            widthScale: 0.8 + 0.8 * cruise,
            opacity: 0.85 * cruise
          });
        }
        this.cruiseTunnel.update(dt, flight.position, this._quat, cruise);
      }
    }

    return s;
  }
}
