import * as THREE from 'three';
import { WARP_CAMERA_PULLBACK } from './warpArrival.js';

// Fraction of the ship's cosmetic turn-bank the chase camera follows
const CAMERA_BANK_FOLLOW = 0.26;
const CAMERA_ROLL_AXIS = new THREE.Vector3(0, 0, 1);
const CHASE_POS_SMOOTHING = 4.2;
const CHASE_LOOK_SMOOTHING = 5.5;
const CHASE_UP_SMOOTHING = 3.2;
const CHASE_FOV_SMOOTHING = 4.5;
const WARP_POS_SMOOTHING = 11.5;
const WARP_LOOK_SMOOTHING = 12.0;
/*
 * Chase framing — exactly two resting framings:
 *
 *   flight (any speed)  followDist + cruise trail          e.g. 15.8 + 42/4.2 = 25.8 behind
 *   mini-warp           + WARP_EXTRA_PULLBACK + boost trail e.g. + 2.8 + (92−42)/4.2 ≈ 40.5
 *
 * The exponential follow lags by speed / stiffness, which used to pull the camera ~12 u further
 * back at full throttle than at cruise. Velocity feed-forward cancels that lag, then a constant
 * trail equal to the ship's cruise lag keeps the familiar regular-speed framing. Mini-warp
 * eases out to what full throttle used to look like (old boost pullback + old boost lag).
 */
const WARP_EXTRA_PULLBACK = 2.8;
/*
 * Acceleration surge — a brief, subtle change in chase distance that sells a change in speed
 * (regular throttle only; mini-warp and warp arrival have their own framing):
 *
 *   speed   ──╱‾‾‾‾‾‾‾‾‾‾‾‾╲___      W pushes speed up, release coasts it back down
 *   gap     ──╱╲_________ ╲╱──      camera drops back, catches up; ship drifts closer, settles
 *
 * The ship's acceleration (u/s²) is mapped through a soft clamp to a target offset of at most
 * ±ACCEL_SURGE_DISTANCE, and the live offset eases toward it. Once speed stops changing the
 * target is zero again, so the camera returns to its one resting framing.
 */
const ACCEL_SURGE_DISTANCE = 2.2; // Max extra gap (u) while speeding up; same amount closer when slowing
const ACCEL_SURGE_IN_RATE = 2.6; // 1/s how quickly the gap opens/closes as acceleration builds
const ACCEL_SURGE_OUT_RATE = 1.9; // 1/s how quickly the camera settles back once speed holds (~1 s)
// Acceleration (u/s²) that gives ~76% of ACCEL_SURGE_DISTANCE; a full W push peaks near 55 u/s²
const ACCEL_SURGE_REFERENCE = 30;
const MIN_ZOOM_OFFSET = -8.5; // close-up inspection behind the ship
const MAX_ZOOM_OFFSET = 26.0; // wide panoramic pull-back

export class CameraRig {
  constructor(camera) {
    this.camera = camera;
    this.mode = 'hangar'; // 'hangar' | 'flight'
    this.orbitAngle = 0.58;
    this.orbitElevation = 0.22;
    this.userOrbitOffset = 0;
    this.zoomOffset = 0;
    this.smoothZoomOffset = 0;

    this.currentPos = new THREE.Vector3(12, 5, 38);
    this.currentLook = new THREE.Vector3(0, 0, 20);
    this.currentUp = new THREE.Vector3(0, 1, 0);
    this.currentFov = 54;
    this.smoothBoost = 0;
    // Acceleration surge state: signed extra chase gap (u) and last frame's speed (null = unset)
    this.accelSurge = 0;
    this._prevSpeed = null;

    this._desiredPos = new THREE.Vector3();
    this._desiredLook = new THREE.Vector3();
    this._desiredUp = new THREE.Vector3();
    this._shipRight = new THREE.Vector3();
    this._shipUp = new THREE.Vector3();
    this._shipForward = new THREE.Vector3();
    this._bankQuat = new THREE.Quaternion();
    this._chaseQuat = new THREE.Quaternion();

    // Shield collision impact shake state
    this.impactShake = 0;
    this._impactKick = new THREE.Vector3();
  }

  triggerImpact(intensity = 1.0, worldNormal = null) {
    const clamped = THREE.MathUtils.clamp(intensity, 0.25, 1.4);
    this.impactShake = Math.max(this.impactShake, clamped);
    if (worldNormal) {
      this._impactKick.addScaledVector(worldNormal, clamped * 0.85);
      if (this._impactKick.length() > 1.8) {
        this._impactKick.setLength(1.8);
      }
    }
  }

  setMode(mode) {
    this.mode = mode;
    this._resetAccelSurge();
  }

  _resetAccelSurge() {
    this.accelSurge = 0;
    this._prevSpeed = null;
  }

  /**
   * Eases the acceleration surge toward the gap the ship's current acceleration calls for.
   * Suppressed (target 0) during mini-warp / warp arrival, which own the framing there.
   */
  _updateAccelSurge(dt, speed, suppressed) {
    if (dt <= 0) return;
    const accel = this._prevSpeed === null ? 0 : (speed - this._prevSpeed) / dt;
    this._prevSpeed = speed;
    const target = suppressed ? 0 : ACCEL_SURGE_DISTANCE * Math.tanh(accel / ACCEL_SURGE_REFERENCE);
    // Building (bigger target, or flipped sign) uses the in-rate; settling back uses the out-rate
    const building = Math.abs(target) > Math.abs(this.accelSurge) || target * this.accelSurge < 0;
    const rate = building ? ACCEL_SURGE_IN_RATE : ACCEL_SURGE_OUT_RATE;
    this.accelSurge += (target - this.accelSurge) * (1 - Math.exp(-rate * dt));
  }

  /** Immediately snaps the chase camera cleanly behind the ship's current spawn pose. */
  snapToFlight(flight, baseFov = 58, { warpFovKick = 0, warpPullBack = 0 } = {}) {
    const aspect = this.camera.aspect || 1.6;
    const portraitFactor = aspect < 1.0 ? THREE.MathUtils.clamp((1.0 - aspect) * 1.45, 0, 0.72) : 0;

    this._shipForward.set(0, 0, -1).applyQuaternion(flight.bodyQuaternion);
    this._shipUp.set(0, 1, 0).applyQuaternion(flight.bodyQuaternion);

    const cruiseTrail = (flight.config?.cruiseSpeed ?? 0) / CHASE_POS_SMOOTHING;
    const followDist = Math.max(6.5, 15.8 + this.zoomOffset + portraitFactor * 13.0 + warpPullBack) + cruiseTrail;
    const followHeight = Math.max(1.8, 4.2 + this.zoomOffset * 0.14 + portraitFactor * 2.2);

    this.smoothZoomOffset = this.zoomOffset;
    this.smoothBoost = flight.boostFactor ?? 0;
    this._resetAccelSurge();
    this.currentPos
      .copy(flight.position)
      .addScaledVector(this._shipForward, -followDist)
      .addScaledVector(this._shipUp, followHeight);
    this.currentLook
      .copy(flight.position)
      .addScaledVector(this._shipForward, 34)
      .addScaledVector(this._shipUp, 1.4);
    this.currentUp.copy(this._shipUp);
    this.currentFov = baseFov + portraitFactor * 9 + warpFovKick;

    this.camera.position.copy(this.currentPos);
    this.camera.up.copy(this.currentUp);
    this.camera.lookAt(this.currentLook);
    this.camera.fov = this.currentFov;
    this.camera.updateProjectionMatrix();
  }

  addHangarOrbit(deltaX) {
    this.userOrbitOffset += deltaX * 0.008;
  }

  /** Mouse wheel zoom: negative deltaY (scroll up) moves closer to the ship, positive pulls further away. */
  addZoom(deltaY) {
    const step = THREE.MathUtils.clamp(deltaY * 0.018, -3.5, 3.5);
    this.zoomOffset = THREE.MathUtils.clamp(this.zoomOffset + step, MIN_ZOOM_OFFSET, MAX_ZOOM_OFFSET);
  }

  /**
   * Translate the camera's smoothed state by a world offset, so a frame-level jump of the ship
   * (hyperspeed push) carries the camera along instead of being chased with follow lag.
   */
  shiftFrame(delta) {
    this.currentPos.add(delta);
    this.currentLook.add(delta);
  }

  /** Chase position stiffness (1/s): stiffer right after warp-in, normal chase otherwise. */
  _chasePosSmooth(warpBlend) {
    return THREE.MathUtils.lerp(CHASE_POS_SMOOTHING, WARP_POS_SMOOTHING, warpBlend);
  }

  update(dt, time, flight, isBoosting = false, baseFov = 58, warpState = null, hyperState = null) {
    const aspect = this.camera.aspect || 1.6;
    // Automatically pull back slightly on portrait phones so wide wings never clip!
    const portraitFactor = aspect < 1.0 ? THREE.MathUtils.clamp((1.0 - aspect) * 1.45, 0, 0.72) : 0;
    const warpActive = Boolean(warpState && warpState.active);
    const warpInv = warpActive ? Math.max(0, 1 - (warpState.progress ?? 1)) : 0;
    const warpBlend = warpInv * warpInv;

    if (this.mode === 'hangar') {
      // Heroic 3/4 concept-art framing slowly orbiting the craft
      const angle = this.orbitAngle + Math.sin(time * 0.22) * 0.35 + this.userOrbitOffset;
      const dist = 15.0 + portraitFactor * 14.5;
      const height = 2.8 + Math.sin(time * 0.35) * 0.8;

      this._desiredPos.set(
        flight.position.x + Math.sin(angle) * dist,
        flight.position.y + height,
        flight.position.z + Math.cos(angle) * dist
      );
      // Slight offset so ship sits cleanly above bottom hangar dock on mobile & desktop
      this._desiredLook.set(
        flight.position.x,
        flight.position.y - (portraitFactor > 0.15 ? 1.8 : 0.7),
        flight.position.z - 0.8
      );
      this._desiredUp.set(0, 1, 0);

      const targetFov = Math.max(44, baseFov - 8) + portraitFactor * 12;
      this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-4 * dt));
    } else {
      // Third-person chase camera locked to the ship's true attitude, so Q/E rolls the
      // whole view with the craft. It picks up only a hint of the cosmetic turn bank,
      // letting you see the ship lean without the horizon swinging on every turn.
      this._chaseQuat
        .copy(flight.bodyQuaternion)
        .multiply(this._bankQuat.setFromAxisAngle(CAMERA_ROLL_AXIS, flight.bank * CAMERA_BANK_FOLLOW));

      this._shipForward.set(0, 0, -1).applyQuaternion(this._chaseQuat);
      this._shipRight.set(1, 0, 0).applyQuaternion(this._chaseQuat);
      this._shipUp.set(0, 1, 0).applyQuaternion(this._chaseQuat);

      this.smoothZoomOffset += (this.zoomOffset - this.smoothZoomOffset) * (1 - Math.exp(-9.0 * dt));

      // Continuous speed-driven boost factor (eases out gently so releasing W never jerks the camera)
      const rawBoost = flight.boostFactor ?? (isBoosting ? 1 : 0);
      const boostEaseRate = rawBoost > this.smoothBoost ? 3.2 : 1.65;
      this.smoothBoost += (rawBoost - this.smoothBoost) * (1 - Math.exp(-boostEaseRate * dt));
      const boostCurve = this.smoothBoost * this.smoothBoost * (3 - 2 * this.smoothBoost);

      const warpFovKick = warpActive ? warpState.fovKick || 0 : 0;
      const hyperActive = Boolean(hyperState && hyperState.active);
      const hyperFovKick = hyperActive ? hyperState.fovKick : 0;
      const warpShake = (warpActive ? warpState.shake || 0 : 0) + (hyperActive ? hyperState.shake : 0);
      // Two framings only (see top of file): flight keeps one distance & FOV at every speed
      // (engine plumes sell speed instead); mini-warp eases out with hyperState.level.
      // Warp-in arrival adds its own brief emergence pull on top.
      const cruiseSpeed = flight.config?.cruiseSpeed ?? 0;
      const boostSpeed = flight.config?.boostSpeed ?? cruiseSpeed;
      const cruiseTrail = cruiseSpeed / CHASE_POS_SMOOTHING;
      const warpLevel = hyperActive ? hyperState.level : 0;
      const warpPull = warpLevel * (WARP_EXTRA_PULLBACK + (boostSpeed - cruiseSpeed) / CHASE_POS_SMOOTHING);
      const boostPull = (warpActive ? (warpState.throttleBoost || 0) * WARP_CAMERA_PULLBACK : 0) + warpPull;
      this._updateAccelSurge(dt, flight.speed ?? 0, warpActive || hyperActive);
      const followDist =
        Math.max(6.5, 15.8 + this.smoothZoomOffset + portraitFactor * 13.0 + boostPull + this.accelSurge) +
        cruiseTrail;
      const followHeight = Math.max(1.8, 4.2 + this.zoomOffset * 0.14 + portraitFactor * 2.2);

      // Subtle turn lead offset so the ship shifts slightly opposite the turn direction
      // Driven by the ship's actual turn (with momentum), not raw stick, so the framing
      // drifts with the ship instead of jumping ahead of it
      const turnSideOffset = -flight.turnX * 2.0;
      const pitchVertOffset = -flight.turnY * 1.0;

      this._desiredPos
        .copy(flight.position)
        .addScaledVector(this._shipForward, -followDist)
        .addScaledVector(this._shipUp, followHeight + pitchVertOffset)
        .addScaledVector(this._shipRight, turnSideOffset);
      // Velocity feed-forward: lead the target by v / stiffness so the follow lag no longer
      // grows with speed (the constant cruise trail above stands in for it)
      if (flight.velocity) {
        this._desiredPos.addScaledVector(flight.velocity, 1 / this._chasePosSmooth(warpBlend));
      }

      // Subtle micro-vibration during full afterburner boost or warp-exit deceleration
      const boostShake = boostCurve * boostCurve * 0.08;
      if (boostShake > 0.002 || warpShake > 0.01) {
        const shake = boostShake + warpShake * 0.55;
        this._desiredPos.x += Math.sin(time * 47.0) * shake;
        this._desiredPos.y += Math.cos(time * 53.0) * shake;
      }

      // Shield collision jolt & high-frequency impact tremor
      if (this.impactShake > 0.005 || this._impactKick.lengthSq() > 0.0001) {
        const amp = this.impactShake * 0.55;
        this._desiredPos.addScaledVector(this._shipRight, Math.sin(time * 68.0) * amp);
        this._desiredPos.addScaledVector(this._shipUp, Math.cos(time * 83.0) * amp);
        this._desiredPos.add(this._impactKick);
        this.impactShake *= Math.exp(-8.5 * dt);
        this._impactKick.multiplyScalar(Math.exp(-10.0 * dt));
      }

      // Look far ahead along flight path so the sweeping vista dominates the frame
      this._desiredLook
        .copy(flight.position)
        .addScaledVector(this._shipForward, 34)
        .addScaledVector(this._shipUp, 1.4)
        .addScaledVector(this._shipRight, flight.turnX * 3.4);

      this._desiredUp.copy(this._shipUp);

      const targetFov = baseFov + portraitFactor * 9 + warpFovKick + hyperFovKick;
      const fovRate = warpActive
        ? THREE.MathUtils.lerp(CHASE_FOV_SMOOTHING, warpState.fovSettleRate ?? 6.0, warpBlend)
        : hyperActive
          ? hyperState.fovSettleRate
          : CHASE_FOV_SMOOTHING;
      this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-fovRate * dt));
    }

    // Follow lag (1/s): faster catch-up at warp emergence, eased smoothly back to normal chase
    // stiffness before t = 1 so steady-state lag never overshoots or snaps when warp finishes
    const posSmooth = this.mode === 'hangar' ? 4.5 : this._chasePosSmooth(warpBlend);
    const lookSmooth =
      this.mode === 'hangar' ? 5.5 : THREE.MathUtils.lerp(CHASE_LOOK_SMOOTHING, WARP_LOOK_SMOOTHING, warpBlend);
    this.currentPos.lerp(this._desiredPos, 1 - Math.exp(-posSmooth * dt));
    this.currentLook.lerp(this._desiredLook, 1 - Math.exp(-lookSmooth * dt));
    this.currentUp.lerp(this._desiredUp, 1 - Math.exp(-CHASE_UP_SMOOTHING * dt)).normalize();

    this.camera.position.copy(this.currentPos);
    this.camera.up.copy(this.currentUp);
    this.camera.lookAt(this.currentLook);

    if (Math.abs(this.camera.fov - this.currentFov) > 0.02) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }
  }
}
