import * as THREE from 'three';

// Throttle lever position (0..1) that corresponds to cruise speed.
// 0 → full stop, THROTTLE_CRUISE → cruiseSpeed, 1 → boostSpeed (piecewise linear).
export const THROTTLE_CRUISE = 0.45;
// Lever travel per second while W/S is held (full sweep 0→1 in ~1.4s)
const THROTTLE_LEVER_RATE = 0.7;
// Speed easing toward the throttle target (1/s): speeding up vs slowing down
const ACCEL_RESPONSE = 3.2;
const DECEL_RESPONSE = 1.6;
// Below this speed (units/s) with the lever at zero, the ship is considered fully stopped
const STOP_SNAP_SPEED = 0.05;
// Lever position above which we treat the ship as boosting (camera FOV kick, reticle)
export const BOOST_THRESHOLD = 0.85;
// Lateral strafe speed (A/D) as a fraction of cruise speed, plus visual lean into the slide
const STRAFE_SPEED_FRACTION = 0.55;
const STRAFE_BANK = 0.32;
/*
 * Handling feel — tuned for long-distance cruising, not dogfighting. The ship carries
 * angular momentum: stick input sets a TARGET turn rate, and the actual rate eases toward
 * it, so turns build up and glide to a stop instead of snapping.
 *   full stick:  ~50°/s top turn rate, ~1 s to build up, ~1 s to coast out
 */
// Input filter on raw stick/mouse before it becomes a target rate (1/s)
const STEER_SMOOTHING = 5.0;
// Multiplier on each ship's yawRate/pitchRate (rad/s at full deflection)
const TURN_RATE_SCALE = 0.58;
// How quickly actual turn rate chases the target (1/s); lower = more momentum / glide
const TURN_RESPONSE = 1.9;
// Fraction of each ship's maxBank used for the cosmetic lean into turns
const BANK_SCALE = 0.55;
// Lean easing as a fraction of the ship's rollRate (slower = smoother lean in/out)
const BANK_SMOOTHING = 0.45;
// How quickly velocity swings to follow the nose (1/s); lower = the ship carries its
// momentum further through a turn before the path catches up
const VELOCITY_RESPONSE = 3.0;
// Q/E roll: max roll rate (rad/s) and how quickly it spins up / settles (1/s)
const ROLL_RATE = 1.3;
const ROLL_RESPONSE = 2.4;

/*
 * Orientation model
 * -----------------
 *   bodyQuaternion  — the craft's real attitude. Steering yaws/pitches about the ship's OWN
 *                     axes and Q/E rolls about its own forward axis, so after rolling, "mouse
 *                     up" still means "nose up" relative to the cockpit. The chase camera is
 *                     locked to this frame, so Q/E rotates the whole view with the ship.
 *   quaternion      — what the ship mesh shows: body attitude plus cosmetic banking into
 *                     turns/strafes and the touch barrel-roll spin. The camera ignores these,
 *                     so the horizon only rotates when the pilot actually rolls.
 */
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);

export class FlightController {
  constructor(handlingConfig) {
    this.position = new THREE.Vector3(0, 0, 20);
    this.velocity = new THREE.Vector3(0, 0, -40);
    this.bodyQuaternion = new THREE.Quaternion(); // true attitude (camera follows this)
    this.quaternion = new THREE.Quaternion(); // body + cosmetic bank (ship mesh shows this)
    this.smoothRoll = 0;
    // Actual angular velocity about local yaw/pitch axes (rad/s), with momentum
    this.yawVel = 0;
    this.pitchVel = 0;

    this.yaw = 0;
    this.pitch = 0;
    this.bank = 0;

    this.smoothSteerX = 0;
    this.smoothSteerY = 0;
    this.speed = handlingConfig.cruiseSpeed;
    this.throttleNorm = THROTTLE_CRUISE; // smoothed lever, drives plume size & HUD bar
    this.throttleSetting = THROTTLE_CRUISE; // raw lever position set by W/S
    this.smoothStrafe = 0;

    // Barrel roll animation state
    this.rollTimer = 0;
    this.rollDuration = 0.62;
    this.rollDirection = 0;
    this.extraRollAngle = 0;

    this.config = { ...handlingConfig };

    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._tmpQuat = new THREE.Quaternion();
    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._desiredVel = new THREE.Vector3();
    this._deflectVel = new THREE.Vector3();
  }

  setConfig(handlingConfig) {
    this.config = { ...handlingConfig };
  }

  resetPosition() {
    this.position.set(0, 2, 24);
    this.yaw = 0;
    this.pitch = 0;
    this.bank = 0;
    this.smoothSteerX = 0;
    this.smoothSteerY = 0;
    this.speed = this.config.cruiseSpeed;
    this.throttleNorm = THROTTLE_CRUISE;
    this.throttleSetting = THROTTLE_CRUISE;
    this.smoothStrafe = 0;
    this.smoothRoll = 0;
    this.yawVel = 0;
    this.pitchVel = 0;
    this.rollTimer = 0;
    this.extraRollAngle = 0;
    this._deflectVel.set(0, 0, 0);
    this.bodyQuaternion.identity();
    this._syncQuaternion();
    this.velocity.set(0, 0, -this.speed);
  }

  triggerBarrelRoll(dir = 1) {
    if (this.rollTimer > 0) return false;
    this.rollDirection = dir >= 0 ? 1 : -1;
    this.rollTimer = this.rollDuration;
    return true;
  }

  updateHangarIdle(dt, time) {
    // Gentle zero-G hover bobbing in hangar view
    this.position.set(0, Math.sin(time * 1.15) * 0.45, 24);
    this.yaw = Math.sin(time * 0.4) * 0.08;
    this.pitch = Math.sin(time * 0.75) * 0.035;
    this.bank = Math.cos(time * 0.65) * 0.055;
    this.extraRollAngle = 0;
    this.throttleNorm = 0.35;
    this.speed = this.config.cruiseSpeed;
    // Hangar showcase still uses simple euler hover angles
    this._euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.bodyQuaternion.setFromEuler(this._euler);
    this._syncQuaternion();
  }

  update(dt, input, pushVec = null) {
    const cfg = this.config;

    // 1. Gentle filter on steering input
    const steerSmooth = 1 - Math.exp(-STEER_SMOOTHING * dt);
    this.smoothSteerX += (input.steerX - this.smoothSteerX) * steerSmooth;
    this.smoothSteerY += (input.steerY - this.smoothSteerY) * steerSmooth;

    // 2. Rotate the body about its OWN axes (6-DOF): steering X → yaw about local up,
    // steering Y → pitch about local right, Q/E → roll about local forward. No pitch clamp
    // or auto-levelling: in space there is no "up", and the camera rolls with you.
    this.smoothRoll += ((input.roll || 0) - this.smoothRoll) * (1 - Math.exp(-ROLL_RESPONSE * dt));
    // Angular momentum: actual turn rates ease toward the stick's target rates
    const turnAlpha = 1 - Math.exp(-TURN_RESPONSE * dt);
    this.yawVel += (this.smoothSteerX * cfg.yawRate * TURN_RATE_SCALE - this.yawVel) * turnAlpha;
    this.pitchVel += (this.smoothSteerY * cfg.pitchRate * TURN_RATE_SCALE - this.pitchVel) * turnAlpha;
    // steerX > 0 turns right (negative rotation about +Y)
    this._applyLocalRotation(AXIS_Y, -this.yawVel * dt);
    // steerY > 0 pitches nose UP (positive rotation about +X)
    this._applyLocalRotation(AXIS_X, this.pitchVel * dt);
    // roll > 0 (E) rolls clockwise as seen from the cockpit (negative rotation about +Z, the aft axis)
    this._applyLocalRotation(AXIS_Z, -this.smoothRoll * ROLL_RATE * dt);
    this.bodyQuaternion.normalize();

    // Strafe input eases in/out so A/D slides feel weighty rather than twitchy
    this.smoothStrafe += ((input.strafe || 0) - this.smoothStrafe) * (1 - Math.exp(-4.0 * dt));

    // 3. Natural expressive visual banking into turns (and a lighter lean into strafes)
    // Lean follows how hard the ship is ACTUALLY turning (not the raw stick), so it rolls
    // in and out with the turn's momentum
    const targetBank = -this.turnX * cfg.maxBank * BANK_SCALE - this.smoothStrafe * STRAFE_BANK;
    const bankAlpha = 1 - Math.exp(-cfg.rollRate * BANK_SMOOTHING * dt);
    this.bank += (targetBank - this.bank) * bankAlpha;

    // 4. Crisp 360° Barrel Roll
    let lateralKick = 0;
    if (this.rollTimer > 0) {
      this.rollTimer = Math.max(0, this.rollTimer - dt);
      const t = 1 - this.rollTimer / this.rollDuration;
      // Smooth quintic ease-in-out full 2π spin
      const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      this.extraRollAngle = -this.rollDirection * eased * Math.PI * 2;
      lateralKick = this.rollDirection * Math.sin(t * Math.PI) * 24;
    } else {
      this.extraRollAngle = 0;
    }

    // 5. Persistent throttle lever: W/S nudge it and it stays where you leave it
    this.throttleSetting = THREE.MathUtils.clamp(
      this.throttleSetting + (input.throttle || 0) * THROTTLE_LEVER_RATE * dt,
      0,
      1
    );
    const s = this.throttleSetting;
    const targetSpeed =
      s < THROTTLE_CRUISE
        ? THREE.MathUtils.lerp(0, cfg.cruiseSpeed, s / THROTTLE_CRUISE)
        : THREE.MathUtils.lerp(cfg.cruiseSpeed, cfg.boostSpeed, (s - THROTTLE_CRUISE) / (1 - THROTTLE_CRUISE));

    // Slowing down is gentler than speeding up so the ship glides to a halt
    const accelRate = targetSpeed > this.speed ? ACCEL_RESPONSE : DECEL_RESPONSE;
    this.speed += (targetSpeed - this.speed) * (1 - Math.exp(-accelRate * dt));
    // Exponential easing never quite reaches zero; snap so "stopped" really means stopped
    if (targetSpeed === 0 && this.speed < STOP_SNAP_SPEED) this.speed = 0;
    this.throttleNorm += (s - this.throttleNorm) * (1 - Math.exp(-5.0 * dt));

    // 6. Compose orientation & integrate fluid velocity with light momentum drift
    this._syncQuaternion();

    // Thrust follows the true attitude (cosmetic bank must not tilt the strafe direction)
    this._forward.set(0, 0, -1).applyQuaternion(this.bodyQuaternion);
    this._right.set(1, 0, 0).applyQuaternion(this.bodyQuaternion);

    this._desiredVel.copy(this._forward).multiplyScalar(this.speed);
    const lateral = lateralKick + this.smoothStrafe * cfg.cruiseSpeed * STRAFE_SPEED_FRACTION;
    if (lateral !== 0) {
      this._desiredVel.addScaledVector(this._right, lateral);
    }

    const velLerp = 1 - Math.exp(-VELOCITY_RESPONSE * dt);
    this.velocity.lerp(this._desiredVel, velLerp);
    // Same snap for the velocity vector, so a stopped ship doesn't creep forever
    if (this._desiredVel.lengthSq() === 0 && this.velocity.lengthSq() < STOP_SNAP_SPEED * STOP_SNAP_SPEED) {
      this.velocity.set(0, 0, 0);
    }

    // Gentle asteroid deflection bounce without ever feeling harsh
    if (pushVec && pushVec.lengthSq() > 0.0001) {
      this._deflectVel.addScaledVector(pushVec, dt * 16);
    }
    this._deflectVel.multiplyScalar(Math.exp(-4.5 * dt));

    this.position.addScaledVector(this.velocity, dt);
    this.position.addScaledVector(this._deflectVel, dt);
  }

  _applyLocalRotation(axis, angle) {
    if (angle === 0) return;
    // Post-multiply = rotate about the body's local axis
    this.bodyQuaternion.multiply(this._tmpQuat.setFromAxisAngle(axis, angle));
  }

  /** Ship mesh attitude = body attitude + cosmetic bank/barrel-roll about local forward. */
  _syncQuaternion() {
    this.quaternion
      .copy(this.bodyQuaternion)
      .multiply(this._tmpQuat.setFromAxisAngle(AXIS_Z, this.bank + this.extraRollAngle));
  }

  /** Current yaw turn as a fraction of the max turn rate (−1..1, + = turning right). */
  get turnX() {
    return this.yawVel / (this.config.yawRate * TURN_RATE_SCALE);
  }

  /** Current pitch turn as a fraction of the max pitch rate (−1..1, + = nose rising). */
  get turnY() {
    return this.pitchVel / (this.config.pitchRate * TURN_RATE_SCALE);
  }

  /** Snap the throttle lever to zero (all stop). The ship then glides to a halt. */
  cutThrottle() {
    this.throttleSetting = 0;
  }

  get isBoosting() {
    return this.throttleSetting > BOOST_THRESHOLD;
  }

  getForward(target = new THREE.Vector3()) {
    return target.set(0, 0, -1).applyQuaternion(this.bodyQuaternion);
  }
}
