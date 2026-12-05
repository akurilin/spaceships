import * as THREE from 'three';
import { TURN_RESPONSE, TURN_RATE_SCALE, ROLL_RATE, ROLL_RESPONSE } from './flightController.js';

/*
 * World-Space Mouse Aim ("Follow the Cursor" — Model 1)
 * -----------------------------------------------------
 * Instead of mapping mouse offset to a non-centering turn rate, the mouse rotates a
 * 3D aim orientation (aimQuat) in world space — 1:1 like an FPS view, with full 6-DOF
 * (no pitch clamp, no gimbal lock, rolls seamlessly with Q/E).
 *
 * A critically-damped PD flight computer then steers the ship's nose toward aimForward
 * within the ship's physical turn-rate and angular-momentum limits:
 *   - Stop moving the mouse → aimQuat freezes on that point in space → ship smoothly
 *     glides into exact alignment with zero overshoot and flies dead straight.
 *   - Closed-loop characteristic equation for first-order turn-rate lag `k = TURN_RESPONSE`:
 *       θ'' + k(1 + Kv) θ' + (k · Kp) θ = 0
 *     Setting Kp = ωn² / k and Kv = (2·ωn / k) − 1 gives critical damping (ζ = 1.0):
 *     fastest possible alignment with 0.00° overshoot across all frame rates.
 */

// Radians of aim rotation per sensitivity-scaled mouse pixel (~1200 px for a 90° sweep)
const MOUSE_AIM_RAD_PER_PX = 0.0013;
// Closed-loop natural frequency (rad/s) for critically-damped nose tracking
const AIM_NATURAL_FREQ = 4.6;
const PD_KP = (AIM_NATURAL_FREQ * AIM_NATURAL_FREQ) / TURN_RESPONSE;
const PD_KV = (2 * AIM_NATURAL_FREQ) / TURN_RESPONSE - 1;
// Gentle wing-leveling gain so 6-DOF spherical holonomy never leaves the ship tilted vs horizon
const ROLL_ALIGN_KP = 1.6;
// Far projection distance (world units) for HUD crosshair & ship boresight vanishing points
const HUD_PROJECTION_DIST = 10000;
// Keep the projected aim crosshair inside the viewport during extreme rapid whips
const HUD_EDGE_MARGIN_PX = 44;

const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);

export class MouseAimController {
  constructor() {
    this.aimQuat = new THREE.Quaternion();
    this.active = false;
    this.smoothManualRoll = 0;

    // Reusable scratch objects (zero per-frame GC)
    this._deltaQuat = new THREE.Quaternion();
    this._invShipQuat = new THREE.Quaternion();
    this._alignQuat = new THREE.Quaternion();
    this._aimForward = new THREE.Vector3();
    this._aimUp = new THREE.Vector3();
    this._shipForward = new THREE.Vector3();
    this._shipUp = new THREE.Vector3();
    this._transportedUp = new THREE.Vector3();
    this._localAim = new THREE.Vector3();
    this._cross = new THREE.Vector3();
    this._projVec = new THREE.Vector3();

    this._controlOut = {
      steerX: 0,
      steerY: 0,
      rollAssist: 0,
      errorAngle: 0
    };

    this._hudOut = {
      aimX: 0,
      aimY: 0,
      aimVisible: false,
      aimClamped: false,
      noseX: 0,
      noseY: 0,
      noseVisible: false
    };
  }

  /** Immediately aligns the aim frame with the ship's current attitude (spawn, pause, unlock). */
  syncTo(bodyQuaternion) {
    this.aimQuat.copy(bodyQuaternion).normalize();
    this.smoothManualRoll = 0;
  }

  /** Smoothly pulls the aim frame toward the ship's attitude (e.g. during autopilot override). */
  blendToward(bodyQuaternion, alpha) {
    if (alpha <= 0) return;
    if (alpha >= 1) {
      this.aimQuat.copy(bodyQuaternion).normalize();
      return;
    }
    this.aimQuat.slerp(bodyQuaternion, alpha).normalize();
  }

  /** Rotates the world-space aim frame from raw pointer-locked mouse movement. */
  applyMouseDelta(dx, dy, { invertY = false, sensitivity = 1.0, scale = 1.0 } = {}) {
    if (dx === 0 && dy === 0) return;
    const radPerPx = MOUSE_AIM_RAD_PER_PX * Math.max(0.3, sensitivity) * scale;
    const yawAngle = -dx * radPerPx;
    // Standard: mouse up (negative dy) pitches nose UP (+X rotation); invertY flips it
    const pitchAngle = (invertY ? dy : -dy) * radPerPx;

    if (yawAngle !== 0) {
      this._deltaQuat.setFromAxisAngle(AXIS_Y, yawAngle);
      this.aimQuat.multiply(this._deltaQuat);
    }
    if (pitchAngle !== 0) {
      this._deltaQuat.setFromAxisAngle(AXIS_X, pitchAngle);
      this.aimQuat.multiply(this._deltaQuat);
    }
    this.aimQuat.normalize();
  }

  /** Applies a local roll delta (radians) about forward so the aim horizon rolls with the ship. */
  applyRoll(rollAngleRad) {
    if (rollAngleRad === 0) return;
    // Positive rollAngleRad (E / clockwise) = negative rotation about local +Z (aft axis)
    this._deltaQuat.setFromAxisAngle(AXIS_Z, -rollAngleRad);
    this.aimQuat.multiply(this._deltaQuat).normalize();
  }

  /**
   * Advances manual Q/E roll with the same smoothing as FlightController so the horizon
   * spins up and coasts to a stop 1:1 with the ship without snapping back on key release.
   */
  stepManualRoll(dt, manualRollInput) {
    this.smoothManualRoll += (manualRollInput - this.smoothManualRoll) * (1 - Math.exp(-ROLL_RESPONSE * dt));
    if (Math.abs(this.smoothManualRoll) < 1e-4 && manualRollInput === 0) {
      this.smoothManualRoll = 0;
      return;
    }
    this.applyRoll(this.smoothManualRoll * ROLL_RATE * dt);
  }

  /**
   * Limits how far ahead of the ship's nose `aimQuat` may lead (used during mini-warp and
   * interplanetary cruise so heading nudges stay forward-facing inside the warp tunnel).
   */
  clampAngleFrom(shipQuaternion, maxAngleRad) {
    this._shipForward.set(0, 0, -1).applyQuaternion(shipQuaternion);
    this._aimForward.set(0, 0, -1).applyQuaternion(this.aimQuat);
    const dot = THREE.MathUtils.clamp(this._shipForward.dot(this._aimForward), -1, 1);
    const angle = Math.acos(dot);
    if (angle <= maxAngleRad || angle < 1e-5) return;

    // Rotate aimQuat back along the shortest arc so aimForward sits at maxAngleRad from shipForward
    this._cross.crossVectors(this._aimForward, this._shipForward);
    const len = this._cross.length();
    if (len < 1e-5) return;
    this._cross.multiplyScalar(1 / len);
    this._deltaQuat.setFromAxisAngle(this._cross, angle - maxAngleRad);
    this.aimQuat.premultiply(this._deltaQuat).normalize();
  }

  /**
   * Critically-damped PD flight computer: converts angular error between the ship's current
   * nose and `aimQuat` into normalized steering commands [-1, 1] respecting `steerScale`.
   */
  computeControl(flight, { steerScale = 1.0, manualRoll = 0 } = {}) {
    const out = this._controlOut;
    const cfg = flight.config;
    const effScale = Math.max(0.05, steerScale);
    const maxYaw = cfg.yawRate * TURN_RATE_SCALE * effScale;
    const maxPitch = cfg.pitchRate * TURN_RATE_SCALE * effScale;

    // Express aimForward in ship-local space (+X right, +Y up, -Z forward)
    this._aimForward.set(0, 0, -1).applyQuaternion(this.aimQuat);
    this._invShipQuat.copy(flight.bodyQuaternion).invert();
    this._localAim.copy(this._aimForward).applyQuaternion(this._invShipQuat);

    // Exact shortest-arc angular error decomposed cleanly into local yaw & pitch
    // (atan2 preserves full float64 precision near zero angle where acos loses precision)
    const planar = Math.hypot(this._localAim.x, this._localAim.y);
    const totalAngle = Math.atan2(planar, -this._localAim.z);

    let errX = 0;
    let errY = 0;
    if (planar > 1e-5) {
      errX = totalAngle * (this._localAim.x / planar);
      errY = totalAngle * (this._localAim.y / planar);
    } else if (this._localAim.z > 0) {
      // Aim is dead behind the ship: pull cleanly up into a loop
      errY = Math.PI;
    }

    // Critically-damped desired angular velocities (rad/s)
    const cmdYawVel = THREE.MathUtils.clamp(PD_KP * errX - PD_KV * flight.yawVel, -maxYaw, maxYaw);
    const cmdPitchVel = THREE.MathUtils.clamp(PD_KP * errY - PD_KV * flight.pitchVel, -maxPitch, maxPitch);

    // Normalize against the ship's unscaled max turn rate so FlightController applies TURN_RATE_SCALE once
    const baseMaxYaw = cfg.yawRate * TURN_RATE_SCALE;
    const baseMaxPitch = cfg.pitchRate * TURN_RATE_SCALE;
    out.steerX = baseMaxYaw > 1e-4 ? THREE.MathUtils.clamp(cmdYawVel / baseMaxYaw, -1, 1) : 0;
    out.steerY = baseMaxPitch > 1e-4 ? THREE.MathUtils.clamp(cmdPitchVel / baseMaxPitch, -1, 1) : 0;
    out.errorAngle = totalAngle;

    // Gentle wing-leveling toward aimQuat's up vector (prevents 6-DOF spherical holonomy drift)
    if (Math.abs(manualRoll) > 0.01 || Math.abs(this.smoothManualRoll) > 0.02) {
      out.rollAssist = 0;
    } else {
      this._shipForward.set(0, 0, -1).applyQuaternion(flight.bodyQuaternion);
      this._shipUp.set(0, 1, 0).applyQuaternion(flight.bodyQuaternion);
      this._aimUp.set(0, 1, 0).applyQuaternion(this.aimQuat);

      // Parallel-transport shipUp onto the plane perpendicular to aimForward (skip near antipodal)
      if (totalAngle < Math.PI * 0.85) {
        this._alignQuat.setFromUnitVectors(this._shipForward, this._aimForward);
        this._transportedUp.copy(this._shipUp).applyQuaternion(this._alignQuat);
        this._cross.crossVectors(this._aimUp, this._transportedUp);
        const sinRoll = this._cross.dot(this._aimForward);
        const cosRoll = this._aimUp.dot(this._transportedUp);
        const rollErr = Math.atan2(sinRoll, cosRoll);
        // Positive rollErr means ship is rolled clockwise relative to aimUp → counter-roll negative
        out.rollAssist = THREE.MathUtils.clamp(-rollErr * ROLL_ALIGN_KP, -0.6, 0.6);
      } else {
        out.rollAssist = 0;
      }
    }

    return out;
  }

  /**
   * Projects both the world-space aim direction and the ship's true forward boresight
   * through the active camera into viewport pixel coordinates.
   */
  projectHud(camera, flight, width, height) {
    const out = this._hudOut;
    const halfW = width * 0.5;
    const halfH = height * 0.5;

    // 1. Aim direction vanishing point
    this._aimForward.set(0, 0, -1).applyQuaternion(this.aimQuat);
    this._projVec.copy(flight.position).addScaledVector(this._aimForward, HUD_PROJECTION_DIST);
    this._projVec.project(camera);

    let ax = (this._projVec.x * 0.5 + 0.5) * width;
    let ay = (-this._projVec.y * 0.5 + 0.5) * height;
    let aimClamped = false;

    // If behind camera (extreme whip), mirror across center and push to viewport edge
    if (this._projVec.z > 1) {
      ax = width - ax;
      ay = height - ay;
      const dx = ax - halfW;
      const dy = ay - halfH;
      const len = Math.hypot(dx, dy) || 1;
      ax = halfW + (dx / len) * Math.max(width, height);
      ay = halfH + (dy / len) * Math.max(width, height);
      aimClamped = true;
    }

    const clampedAx = THREE.MathUtils.clamp(ax, HUD_EDGE_MARGIN_PX, width - HUD_EDGE_MARGIN_PX);
    const clampedAy = THREE.MathUtils.clamp(ay, HUD_EDGE_MARGIN_PX, height - HUD_EDGE_MARGIN_PX);
    if (clampedAx !== ax || clampedAy !== ay) aimClamped = true;

    out.aimX = clampedAx;
    out.aimY = clampedAy;
    out.aimVisible = true;
    out.aimClamped = aimClamped;

    // 2. Ship nose boresight vanishing point
    this._shipForward.set(0, 0, -1).applyQuaternion(flight.bodyQuaternion);
    this._projVec.copy(flight.position).addScaledVector(this._shipForward, HUD_PROJECTION_DIST);
    this._projVec.project(camera);

    if (this._projVec.z <= 1) {
      const nx = (this._projVec.x * 0.5 + 0.5) * width;
      const ny = (-this._projVec.y * 0.5 + 0.5) * height;
      const inView = nx >= -32 && nx <= width + 32 && ny >= -32 && ny <= height + 32;
      out.noseX = nx;
      out.noseY = ny;
      out.noseVisible = inView;
    } else {
      out.noseVisible = false;
    }

    return out;
  }
}
