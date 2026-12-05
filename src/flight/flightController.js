import * as THREE from 'three';

// Throttle lever position (0..1) that corresponds to cruise speed.
// 0 → full stop, THROTTLE_CRUISE → cruiseSpeed, 1 → boostSpeed (piecewise linear).
export const THROTTLE_CRUISE = 0.5;
// Lever travel per second while W/S is held (full sweep 0→1 in ~1.4s)
const THROTTLE_LEVER_RATE = 0.7;
// Exponential return rate (1/s) for throttleSetting easing back to THROTTLE_CRUISE after releasing W
const THROTTLE_RETURN_RATE = 1.05;
// Speed easing toward the throttle target (1/s): speeding up, active braking (S/X), vs coasting down from W
const ACCEL_RESPONSE = 3.2;
const DECEL_RESPONSE = 1.6;
const COAST_DECEL_RESPONSE = 0.92;
// Below this speed (units/s) with the lever at zero, the ship is considered fully stopped
const STOP_SNAP_SPEED = 0.05;
// Snap thresholds so exponential coast-down settles cleanly to exact cruise speed
const CRUISE_SNAP_THROTTLE = 0.002;
const CRUISE_SNAP_SPEED = 0.12;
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
// Input filter on raw stick/keyboard before it becomes a target rate (1/s)
const STEER_SMOOTHING = 5.0;
// Multiplier on each ship's yawRate/pitchRate (rad/s at full deflection)
export const TURN_RATE_SCALE = 0.58;
// How quickly actual turn rate chases the target (1/s); lower = more momentum / glide
export const TURN_RESPONSE = 1.9;
// Faster angular braking (1/s) used by Virtual Joystick when returning to neutral or reversing,
// preventing the ~1s coast-out tail from causing pilot-induced oscillation
const TURN_BRAKE_RESPONSE = 5.2;
// Fraction of each ship's maxBank used for the cosmetic lean into turns
const BANK_SCALE = 0.55;
// Lean easing as a fraction of the ship's rollRate (slower = smoother lean in/out)
const BANK_SMOOTHING = 0.45;
// How quickly velocity swings to follow the nose (1/s); lower = the ship carries its
// momentum further through a turn before the path catches up
const VELOCITY_RESPONSE = 3.0;
// Q/E roll: max roll rate (rad/s) and how quickly it spins up / settles (1/s)
export const ROLL_RATE = 1.3;
export const ROLL_RESPONSE = 2.4;

/*
 * Orientation model
 * -----------------
 *   bodyQuaternion  — the craft's real attitude. Steering yaws/pitches about the ship's OWN
 *                     axes and Q/E rolls about its own forward axis, so after rolling, "mouse
 *                     up" still means "nose up" relative to the cockpit. The chase camera is
 *                     locked to this frame, so Q/E rotates the whole view with the ship.
 *   quaternion      — what the ship mesh shows: body attitude plus cosmetic banking into
 *                     turns/strafes. The camera ignores this, so the horizon only rotates
 *                     when the pilot actually rolls (Q/E, or the touch roll buttons).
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

    this.config = { ...handlingConfig };

    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._tmpQuat = new THREE.Quaternion();
    this._invQuat = new THREE.Quaternion();
    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._desiredVel = new THREE.Vector3();
    this._deflectVel = new THREE.Vector3();
    this._stepVel = new THREE.Vector3();
    this._localNormal = new THREE.Vector3();

    this._contact = {
      hit: false,
      penetration: 0,
      kind: null,
      point: new THREE.Vector3(),
      normal: new THREE.Vector3(),
      objectCenter: new THREE.Vector3()
    };
    this._frameImpact = {
      hit: false,
      kind: null,
      impactSpeed: 0,
      intensity: 0,
      point: new THREE.Vector3(),
      normal: new THREE.Vector3(),
      objectCenter: new THREE.Vector3()
    };
  }

  setConfig(handlingConfig) {
    this.config = { ...handlingConfig };
  }

  resetPosition(spawn = null) {
    const pos = spawn?.position || [0, 2, 24];
    this.position.set(pos[0], pos[1], pos[2]);
    this.yaw = spawn?.yaw || 0;
    this.pitch = spawn?.pitch || 0;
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
    this._deflectVel.set(0, 0, 0);
    this._euler.set(this.pitch, this.yaw, spawn?.roll || 0, 'YXZ');
    this.bodyQuaternion.setFromEuler(this._euler);
    this._syncQuaternion();
    this._forward.set(0, 0, -1).applyQuaternion(this.bodyQuaternion);
    this.velocity.copy(this._forward).multiplyScalar(this.speed);
  }

  updateHangarIdle(dt, time) {
    // Gentle zero-G hover bobbing in hangar view
    this.position.set(0, Math.sin(time * 1.15) * 0.45, 24);
    this.yaw = Math.sin(time * 0.4) * 0.08;
    this.pitch = Math.sin(time * 0.75) * 0.035;
    this.bank = Math.cos(time * 0.65) * 0.055;
    this.throttleNorm = 0.35;
    this.speed = this.config.cruiseSpeed;
    // Hangar showcase still uses simple euler hover angles
    this._euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.bodyQuaternion.setFromEuler(this._euler);
    this._syncQuaternion();
  }

  update(dt, input, resolveCollision = null) {
    const cfg = this.config;

    // 1. Gentle filter on raw stick/keyboard steering; closed-loop mouse-aim PD bypasses
    // this extra lag pole so angular momentum stays critically damped with zero overshoot
    if (input.directRate) {
      this.smoothSteerX = input.steerX;
      this.smoothSteerY = input.steerY;
    } else {
      const steerSmooth = 1 - Math.exp(-STEER_SMOOTHING * dt);
      this.smoothSteerX += (input.steerX - this.smoothSteerX) * steerSmooth;
      this.smoothSteerY += (input.steerY - this.smoothSteerY) * steerSmooth;
    }

    // 2. Rotate the body about its OWN axes (6-DOF): steering X → yaw about local up,
    // steering Y → pitch about local right, Q/E → roll about local forward. No pitch clamp
    // or auto-levelling: in space there is no "up", and the camera rolls with you.
    this.smoothRoll += ((input.roll || 0) - this.smoothRoll) * (1 - Math.exp(-ROLL_RESPONSE * dt));
    // Angular momentum: actual turn rates ease toward the stick's target rates.
    // When `crispBrake` is set (Virtual Joystick), building into a turn keeps weighty momentum
    // while returning to neutral / reversing brakes crisply so the ship settles straight on cue.
    const targetYawVel = this.smoothSteerX * cfg.yawRate * TURN_RATE_SCALE;
    const targetPitchVel = this.smoothSteerY * cfg.pitchRate * TURN_RATE_SCALE;
    const yawRate =
      input.crispBrake && (Math.abs(targetYawVel) < Math.abs(this.yawVel) || targetYawVel * this.yawVel < 0)
        ? TURN_BRAKE_RESPONSE
        : TURN_RESPONSE;
    const pitchRate =
      input.crispBrake && (Math.abs(targetPitchVel) < Math.abs(this.pitchVel) || targetPitchVel * this.pitchVel < 0)
        ? TURN_BRAKE_RESPONSE
        : TURN_RESPONSE;
    this.yawVel += (targetYawVel - this.yawVel) * (1 - Math.exp(-yawRate * dt));
    this.pitchVel += (targetPitchVel - this.pitchVel) * (1 - Math.exp(-pitchRate * dt));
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

    // 4. Throttle lever: W accelerates up toward max speed; releasing W smoothly relaxes
    // throttleSetting back to THROTTLE_CRUISE so speed coasts down along a gentle S-curve
    // with zero initial jerk. S (or X all-stop) still brakes responsively below cruise.
    const throttleInput = input.throttle || 0;
    let coastingToCruise = false;
    if (throttleInput > 0) {
      this.throttleSetting = Math.min(1, this.throttleSetting + throttleInput * THROTTLE_LEVER_RATE * dt);
    } else if (throttleInput < 0) {
      this.throttleSetting = Math.max(0, this.throttleSetting + throttleInput * THROTTLE_LEVER_RATE * dt);
    } else if (this.throttleSetting > THROTTLE_CRUISE) {
      coastingToCruise = true;
      this.throttleSetting +=
        (THROTTLE_CRUISE - this.throttleSetting) * (1 - Math.exp(-THROTTLE_RETURN_RATE * dt));
      if (this.throttleSetting - THROTTLE_CRUISE < CRUISE_SNAP_THROTTLE) {
        this.throttleSetting = THROTTLE_CRUISE;
      }
    } else if (this.throttleSetting === THROTTLE_CRUISE && this.speed > cfg.cruiseSpeed) {
      coastingToCruise = true;
    }
    const s = this.throttleSetting;
    const targetSpeed =
      s < THROTTLE_CRUISE
        ? THREE.MathUtils.lerp(0, cfg.cruiseSpeed, s / THROTTLE_CRUISE)
        : THREE.MathUtils.lerp(cfg.cruiseSpeed, cfg.boostSpeed, (s - THROTTLE_CRUISE) / (1 - THROTTLE_CRUISE));

    // Coasting back down to cruise uses a relaxed deceleration curve; active braking (S/X) stays snappy
    const accelRate =
      targetSpeed > this.speed
        ? ACCEL_RESPONSE
        : coastingToCruise
          ? COAST_DECEL_RESPONSE
          : DECEL_RESPONSE;
    this.speed += (targetSpeed - this.speed) * (1 - Math.exp(-accelRate * dt));
    // Exponential easing never quite reaches exact targets; snap cleanly at stop or cruise
    if (targetSpeed === 0 && this.speed < STOP_SNAP_SPEED) this.speed = 0;
    if (
      coastingToCruise &&
      this.throttleSetting === THROTTLE_CRUISE &&
      Math.abs(this.speed - cfg.cruiseSpeed) < CRUISE_SNAP_SPEED
    ) {
      this.speed = cfg.cruiseSpeed;
    }
    this.throttleNorm += (s - this.throttleNorm) * (1 - Math.exp(-5.0 * dt));

    // 5. Compose orientation & integrate fluid velocity with light momentum drift
    this._syncQuaternion();

    // Thrust follows the true attitude (cosmetic bank must not tilt the strafe direction)
    this._forward.set(0, 0, -1).applyQuaternion(this.bodyQuaternion);
    this._right.set(1, 0, 0).applyQuaternion(this.bodyQuaternion);

    this._desiredVel.copy(this._forward).multiplyScalar(this.speed);
    const lateral = this.smoothStrafe * cfg.cruiseSpeed * STRAFE_SPEED_FRACTION;
    if (lateral !== 0) {
      this._desiredVel.addScaledVector(this._right, lateral);
    }

    const velLerp = 1 - Math.exp(-VELOCITY_RESPONSE * dt);
    this.velocity.lerp(this._desiredVel, velLerp);
    // Same snap for the velocity vector, so a stopped ship doesn't creep forever
    if (this._desiredVel.lengthSq() === 0 && this.velocity.lengthSq() < STOP_SNAP_SPEED * STOP_SNAP_SPEED) {
      this.velocity.set(0, 0, 0);
    }

    // 6. Substepped position integration + hard depenetration & elastic shield deflection
    this._deflectVel.multiplyScalar(Math.exp(-3.8 * dt));
    this._frameImpact.hit = false;
    this._frameImpact.impactSpeed = 0;
    this._frameImpact.intensity = 0;

    this._stepVel.copy(this.velocity).add(this._deflectVel);
    const moveDist = this._stepVel.length() * dt;
    const substeps = resolveCollision ? Math.min(4, Math.max(1, Math.ceil(moveDist / 2.2))) : 1;
    const subDt = dt / substeps;

    for (let step = 0; step < substeps; step++) {
      this.position.addScaledVector(this.velocity, subDt);
      this.position.addScaledVector(this._deflectVel, subDt);

      if (!resolveCollision) continue;

      // Iterative depenetration resolves multi-surface corners without ever sinking into rock
      for (let iter = 0; iter < 3; iter++) {
        const c = resolveCollision(this.position, this.quaternion, this._contact);
        if (!c || !c.hit) break;

        // Immediately push the ship cleanly out to the surface (+ small skin clearance)
        this.position.addScaledVector(c.normal, c.penetration + 0.03);

        // Compute inward impact speed along the collision normal
        this._stepVel.copy(this.velocity).add(this._deflectVel);
        const totalDotN = this._stepVel.dot(c.normal);
        const impactSpeed = totalDotN < 0 ? -totalDotN : 0;

        if (totalDotN < 0) {
          const restitution = 0.54;
          const minBounce = 11.0;

          // Deflect forward velocity so the ship glides/rebounds cleanly instead of grinding in
          const velDotN = this.velocity.dot(c.normal);
          if (velDotN < 0) {
            this.velocity.addScaledVector(c.normal, -velDotN * (1.0 + restitution * 0.45));
          }

          // Elastic shield rebound impulse
          const desiredOut = Math.max(impactSpeed * restitution, minBounce);
          const currentDeflectN = this._deflectVel.dot(c.normal);
          if (currentDeflectN < desiredOut) {
            this._deflectVel.addScaledVector(c.normal, desiredOut - currentDeflectN);
          }

          // Scrub forward throttle speed on head-on impacts before thrusters ramp back up
          const headOn = Math.max(0, -this._forward.dot(c.normal));
          if (headOn > 0.25 && impactSpeed > 8) {
            const scrub = 1.0 - headOn * 0.5 * Math.min(1, impactSpeed / 48);
            this.speed *= Math.max(0.28, scrub);
          }

          // Tactile directional jolt: glancing impacts nudge yaw/pitch/bank slightly away from rock
          if (impactSpeed > 4) {
            this._invQuat.copy(this.bodyQuaternion).invert();
            this._localNormal.copy(c.normal).applyQuaternion(this._invQuat);
            const jolt = Math.min(1.0, impactSpeed / 55);
            this.yawVel += this._localNormal.x * jolt * 0.42;
            this.pitchVel += this._localNormal.y * jolt * 0.32;
            this.bank = THREE.MathUtils.clamp(this.bank - this._localNormal.x * jolt * 0.28, -1.35, 1.35);
          }
        } else {
          // Grazing/embedded contact while moving nearly tangent: keep a gentle outward cushion
          const currentDeflectN = this._deflectVel.dot(c.normal);
          if (currentDeflectN < 6.0) {
            this._deflectVel.addScaledVector(c.normal, 6.0 - currentDeflectN);
          }
        }

        const intensity = THREE.MathUtils.clamp(0.42 + impactSpeed / 56, 0.42, 1.35);
        if (!this._frameImpact.hit || intensity > this._frameImpact.intensity) {
          this._frameImpact.hit = true;
          this._frameImpact.kind = c.kind;
          this._frameImpact.impactSpeed = impactSpeed;
          this._frameImpact.intensity = intensity;
          this._frameImpact.point.copy(c.point);
          this._frameImpact.normal.copy(c.normal);
          this._frameImpact.objectCenter.copy(c.objectCenter);
        }
      }
    }

    return this._frameImpact.hit ? this._frameImpact : null;
  }

  _applyLocalRotation(axis, angle) {
    if (angle === 0) return;
    // Post-multiply = rotate about the body's local axis
    this.bodyQuaternion.multiply(this._tmpQuat.setFromAxisAngle(axis, angle));
  }

  /** Ship mesh attitude = body attitude + cosmetic bank about local forward. */
  _syncQuaternion() {
    this.quaternion
      .copy(this.bodyQuaternion)
      .multiply(this._tmpQuat.setFromAxisAngle(AXIS_Z, this.bank));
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

  /** Snap the lever to max and the ship to its top regular speed (e.g. dropping out of hyperspeed with W held). */
  engageFullThrottle() {
    this.throttleSetting = 1;
    this.throttleNorm = 1;
    this.speed = Math.max(this.speed, this.config.boostSpeed);
  }

  get isBoosting() {
    return this.throttleSetting > BOOST_THRESHOLD;
  }

  /** Continuous 0..1 fraction of current speed above standard cruise toward max sublight speed. */
  get boostFactor() {
    const span = Math.max(1e-3, this.config.boostSpeed - this.config.cruiseSpeed);
    return THREE.MathUtils.clamp((this.speed - this.config.cruiseSpeed) / span, 0, 1);
  }

  getForward(target = new THREE.Vector3()) {
    return target.set(0, 0, -1).applyQuaternion(this.bodyQuaternion);
  }
}
