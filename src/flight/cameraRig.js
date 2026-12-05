import * as THREE from 'three';
import { WARP_CAMERA_PULLBACK } from './warpArrival.js';

// Fraction of the ship's cosmetic turn-bank the chase camera follows
const CAMERA_BANK_FOLLOW = 0.26;
// Gentler roll accent while aim-led so the horizon stays rock-steady under the crosshair
const AIM_CAMERA_BANK_FOLLOW = 0.16;
// Spherical slerp rate (1/s) for the aim-led camera (~85 ms crisp response, filters mouse polling jitter)
const AIM_CAM_ROT_RATE = 11.5;
const AIM_CAM_ENTRY_DECAY = 12.0;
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

// Free-look orbit (hold Alt/Option in flight): mouse rotates the camera on a sphere around
// the natural chase-ray pivot directly above the ship so pressing Alt causes zero pitch shift,
// then snaps swiftly back behind the tail along the shortest arc on release.
const CHASE_LOOK_AHEAD = 34;
const CHASE_LOOK_HEIGHT = 1.4;
const FREE_LOOK_SENSITIVITY = 0.0045; // rad per sensitivity-scaled pixel
const FREE_LOOK_MAX_ELEV = Math.PI * 0.46; // ~83° cap to prevent pole flip
const FREE_LOOK_ORBIT_RATE = 24.0; // 1/s crisp angular tracking while held
const FREE_LOOK_SNAP_RATE = 15.0; // 1/s fast return behind the ship on release
const FREE_LOOK_ENTRY_DECAY = 12.0; // 1/s eases out initial chase-lag offset on entry
const FREE_LOOK_TURN_FADE_ANGLE = 0.5; // rad: fade chase turn-lead offsets out as camera orbits away
const FREE_LOOK_SETTLE_EPS = 1e-5; // rad (< 0.01 px at 1440p) so snap-back finishes invisibly

function wrapAngle(rad) {
  return Math.atan2(Math.sin(rad), Math.cos(rad));
}

/** Post-lerp discrete lag factor for exponential lerp(1 - exp(-rate*dt)): limit 1/rate as dt -> 0. */
function discreteLagPost(rate, dt) {
  const u = rate * dt;
  return u > 1e-5 ? dt / Math.expm1(u) : 1 / rate;
}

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
    this._aimCamQuat = new THREE.Quaternion();
    this._usingAimCam = false;
    this._aimCamEntryPosOffset = new THREE.Vector3();
    this._aimCamEntryLookOffset = new THREE.Vector3();

    // Shield collision impact shake state
    this.impactShake = 0;
    this._impactKick = new THREE.Vector3();
    this._shakeOffset = new THREE.Vector3();
    this._smoothShake = new THREE.Vector3();

    // Free-look orbit state (Alt/Option hold in flight)
    this.freeLookActive = false;
    this._inFreeLook = false;
    this.freeLookYaw = 0;
    this.freeLookPitch = 0;
    this.smoothFreeLookYaw = 0;
    this.smoothFreeLookPitch = 0;
    this._freeLookBaseElev = 0.05;
    this._freeLookEntryPosOffset = new THREE.Vector3();
    this._freeLookEntryLookOffset = new THREE.Vector3();
    this._orbitCenter = new THREE.Vector3();
    this._orbitPivot = new THREE.Vector3();
    this._orbitPos = new THREE.Vector3();
    this._entryBasePivot = new THREE.Vector3();
    this._entryBasePos = new THREE.Vector3();
    this._exitPostPos = new THREE.Vector3();
    this._exitLookTarget = new THREE.Vector3();
    this._gazeDir = new THREE.Vector3();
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
    this.resetFreeLook();
    this._usingAimCam = false;
    this._aimCamEntryPosOffset.set(0, 0, 0);
    this._aimCamEntryLookOffset.set(0, 0, 0);
    this._smoothShake.set(0, 0, 0);
  }

  resetFreeLook() {
    this.freeLookActive = false;
    this._inFreeLook = false;
    this.freeLookYaw = 0;
    this.freeLookPitch = 0;
    this.smoothFreeLookYaw = 0;
    this.smoothFreeLookPitch = 0;
    this._freeLookEntryPosOffset.set(0, 0, 0);
    this._freeLookEntryLookOffset.set(0, 0, 0);
  }

  setFreeLookActive(active) {
    const next = Boolean(active);
    if (next === this.freeLookActive) return;
    this.freeLookActive = next;
    if (next) {
      // Pick up seamlessly from current orbit angle if re-engaged mid-snap-back
      this.freeLookYaw = this.smoothFreeLookYaw;
      this.freeLookPitch = this.smoothFreeLookPitch;
    } else {
      // Wrap azimuth to (-π, π] so snap-back always takes the shortest arc around the ship
      this.smoothFreeLookYaw = wrapAngle(this.smoothFreeLookYaw);
      this.freeLookYaw = 0;
      this.freeLookPitch = 0;
    }
  }

  /** Orbit the flight camera around the ship while Alt/Option free-look is held. */
  addFreeLook(dx, dy) {
    if (this.mode !== 'flight' || !this.freeLookActive) return;
    this.freeLookYaw -= dx * FREE_LOOK_SENSITIVITY;
    const minPitch = this._freeLookBaseElev - FREE_LOOK_MAX_ELEV;
    const maxPitch = this._freeLookBaseElev + FREE_LOOK_MAX_ELEV;
    this.freeLookPitch = THREE.MathUtils.clamp(
      this.freeLookPitch + dy * FREE_LOOK_SENSITIVITY,
      minPitch,
      maxPitch
    );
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
    this.resetFreeLook();
    this._aimCamQuat.copy(flight.bodyQuaternion);
    this._usingAimCam = false;
    this._aimCamEntryPosOffset.set(0, 0, 0);
    this._aimCamEntryLookOffset.set(0, 0, 0);
    this._smoothShake.set(0, 0, 0);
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

  update(dt, time, flight, isBoosting = false, baseFov = 58, warpState = null, hyperState = null, aimQuat = null) {
    const aspect = this.camera.aspect || 1.6;
    // Automatically pull back slightly on portrait phones so wide wings never clip!
    const portraitFactor = aspect < 1.0 ? THREE.MathUtils.clamp((1.0 - aspect) * 1.45, 0, 0.72) : 0;
    const warpActive = Boolean(warpState && warpState.active);
    const warpInv = warpActive ? Math.max(0, 1 - (warpState.progress ?? 1)) : 0;
    const warpBlend = warpInv * warpInv;
    const aimModeActive = this.mode === 'flight' && Boolean(aimQuat) && !warpActive;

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
      if (aimModeActive) {
        // World-space mouse-aim camera: orbits cleanly on a sphere behind `aimQuat` so you
        // immediately look where you point while the ship banks and glides into alignment.
        this._chaseQuat
          .copy(aimQuat)
          .multiply(this._bankQuat.setFromAxisAngle(CAMERA_ROLL_AXIS, flight.bank * AIM_CAMERA_BANK_FOLLOW));
        if (!this._usingAimCam) {
          this._aimCamQuat.copy(this._chaseQuat);
        } else {
          this._aimCamQuat.slerp(this._chaseQuat, 1 - Math.exp(-AIM_CAM_ROT_RATE * dt));
        }
        this._shipForward.set(0, 0, -1).applyQuaternion(this._aimCamQuat);
        this._shipRight.set(1, 0, 0).applyQuaternion(this._aimCamQuat);
        this._shipUp.set(0, 1, 0).applyQuaternion(this._aimCamQuat);
      } else {
        // Third-person chase camera locked to the ship's true attitude, so Q/E rolls the
        // whole view with the craft. It picks up only a hint of the cosmetic turn bank,
        // letting you see the ship lean without the horizon swinging on every turn.
        this._chaseQuat
          .copy(flight.bodyQuaternion)
          .multiply(this._bankQuat.setFromAxisAngle(CAMERA_ROLL_AXIS, flight.bank * CAMERA_BANK_FOLLOW));
        this._aimCamQuat.copy(this._chaseQuat);
        this._usingAimCam = false;
        this._aimCamEntryPosOffset.set(0, 0, 0);
        this._aimCamEntryLookOffset.set(0, 0, 0);

        this._shipForward.set(0, 0, -1).applyQuaternion(this._chaseQuat);
        this._shipRight.set(1, 0, 0).applyQuaternion(this._chaseQuat);
        this._shipUp.set(0, 1, 0).applyQuaternion(this._chaseQuat);
      }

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
      const followHeight = Math.max(1.8, 4.2 + this.smoothZoomOffset * 0.14 + portraitFactor * 2.2);

      // Subtle turn lead offset so the ship shifts slightly opposite the turn direction
      // Driven by the ship's actual turn (with momentum), not raw stick, so the framing
      // drifts with the ship instead of jumping ahead of it
      const turnSideOffset = -flight.turnX * (aimModeActive ? 1.8 : 2.0);
      const pitchVertOffset = -flight.turnY * (aimModeActive ? 0.9 : 1.0);

      this._desiredPos
        .copy(flight.position)
        .addScaledVector(this._shipForward, -followDist)
        .addScaledVector(this._shipUp, followHeight + pitchVertOffset)
        .addScaledVector(this._shipRight, turnSideOffset);
      // Exact discrete velocity feed-forward cancels per-frame chase-lerp lag at any dt/speed
      // (only needed in non-aim chase mode; aim mode sits directly on the slerped sphere).
      const chasePosSmooth = this._chasePosSmooth(warpBlend);
      if (!aimModeActive && flight.velocity) {
        this._desiredPos.addScaledVector(flight.velocity, discreteLagPost(chasePosSmooth, dt));
      }

      // Subtle micro-vibration during full afterburner boost or warp-exit deceleration
      this._shakeOffset.set(0, 0, 0);
      const boostShake = boostCurve * boostCurve * 0.08;
      if (boostShake > 0.002 || warpShake > 0.01) {
        const shake = boostShake + warpShake * 0.55;
        this._shakeOffset.x += Math.sin(time * 47.0) * shake;
        this._shakeOffset.y += Math.cos(time * 53.0) * shake;
      }

      // Shield collision jolt & high-frequency impact tremor
      if (this.impactShake > 0.005 || this._impactKick.lengthSq() > 0.0001) {
        const amp = this.impactShake * 0.55;
        this._shakeOffset.addScaledVector(this._shipRight, Math.sin(time * 68.0) * amp);
        this._shakeOffset.addScaledVector(this._shipUp, Math.cos(time * 83.0) * amp);
        this._shakeOffset.add(this._impactKick);
        this.impactShake *= Math.exp(-8.5 * dt);
        this._impactKick.multiplyScalar(Math.exp(-10.0 * dt));
      }
      // Filter shake at the chase stiffness so boost, warp, and impact tremors have the exact
      // same subtle intensity in aim-led mode and free-look as in linear chase mode (otherwise
      // raw 47-83 rad/s sine waves would hit camera.position 11x-20x stronger and shake the ship)
      const shakeAlpha = 1 - Math.exp(-this._chasePosSmooth(warpBlend) * dt);
      this._smoothShake.lerp(this._shakeOffset, shakeAlpha);
      if (aimModeActive) {
        this._desiredPos.add(this._smoothShake);
      } else {
        this._desiredPos.add(this._shakeOffset);
      }

      // Look far ahead along flight path so the sweeping vista dominates the frame.
      // In aim mode, keep gaze strictly centered on `_aimCamQuat` so the aim crosshair stays
      // rock-solid on distant targets while the ship banks across the lower frame.
      this._desiredLook
        .copy(flight.position)
        .addScaledVector(this._shipForward, CHASE_LOOK_AHEAD)
        .addScaledVector(this._shipUp, CHASE_LOOK_HEIGHT);
      if (!aimModeActive) {
        this._desiredLook.addScaledVector(this._shipRight, flight.turnX * 3.4);
      }

      this._desiredUp.copy(this._shipUp);

      const targetFov = baseFov + portraitFactor * 9 + warpFovKick + hyperFovKick;
      const fovRate = warpActive
        ? THREE.MathUtils.lerp(CHASE_FOV_SMOOTHING, warpState.fovSettleRate ?? 6.0, warpBlend)
        : hyperActive
          ? hyperState.fovSettleRate
          : CHASE_FOV_SMOOTHING;
      this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-fovRate * dt));

      // Free-look orbit & snap-back around the natural chase-ray pivot directly above the ship.
      // Intersecting the live gaze ray with the ship's vertical axis keeps the pivot strictly on
      // the current line of sight, so pressing Alt causes zero position or pitch shift.
      const lookSmooth = THREE.MathUtils.lerp(CHASE_LOOK_SMOOTHING, WARP_LOOK_SMOOTHING, warpBlend);
      const effectiveLookAhead = aimModeActive
        ? CHASE_LOOK_AHEAD
        : Math.max(8, CHASE_LOOK_AHEAD - (flight.speed ?? 0) * discreteLagPost(lookSmooth, dt));
      const rayT = followDist / (followDist + effectiveLookAhead);
      const pivotHeight = THREE.MathUtils.lerp(followHeight, CHASE_LOOK_HEIGHT, rayT);
      const camAbovePivot = followHeight - pivotHeight;
      const orbitRadius = Math.hypot(followDist, camAbovePivot);
      const baseElev = Math.atan2(camAbovePivot, followDist);
      this._freeLookBaseElev = baseElev;

      const angleRate = this.freeLookActive ? FREE_LOOK_ORBIT_RATE : FREE_LOOK_SNAP_RATE;
      const angleAlpha = 1 - Math.exp(-angleRate * dt);
      this.smoothFreeLookYaw += (this.freeLookYaw - this.smoothFreeLookYaw) * angleAlpha;
      this.smoothFreeLookPitch += (this.freeLookPitch - this.smoothFreeLookPitch) * angleAlpha;

      const freeLookActiveOrSettling =
        this.freeLookActive ||
        Math.abs(this.smoothFreeLookYaw) > FREE_LOOK_SETTLE_EPS ||
        Math.abs(this.smoothFreeLookPitch) > FREE_LOOK_SETTLE_EPS;

      if (freeLookActiveOrSettling) {
        const angleMag = Math.hypot(wrapAngle(this.smoothFreeLookYaw), this.smoothFreeLookPitch);
        const chaseWeight = 1 - THREE.MathUtils.clamp(angleMag / FREE_LOOK_TURN_FADE_ANGLE, 0, 1);
        const elev = THREE.MathUtils.clamp(
          baseElev - this.smoothFreeLookPitch,
          -FREE_LOOK_MAX_ELEV,
          FREE_LOOK_MAX_ELEV
        );
        const cosE = Math.cos(elev);
        const sinE = Math.sin(elev);
        const sinY = Math.sin(this.smoothFreeLookYaw);
        const cosY = Math.cos(this.smoothFreeLookYaw);

        this._orbitCenter.copy(flight.position).addScaledVector(this._shipUp, pivotHeight);
        this._orbitPivot.copy(this._orbitCenter);
        if (!aimModeActive) {
          this._orbitPivot.addScaledVector(this._shipRight, flight.turnX * 3.4 * rayT * chaseWeight);
        }
        // Build camera position from the vertical ship axis (not the laterally-shifted look pivot)
        // so turning doesn't double-apply lateral offset
        this._orbitPos
          .copy(this._orbitCenter)
          .addScaledVector(this._shipRight, orbitRadius * cosE * sinY + turnSideOffset * chaseWeight)
          .addScaledVector(this._shipUp, orbitRadius * sinE + pitchVertOffset * chaseWeight)
          .addScaledVector(this._shipForward, -orbitRadius * cosE * cosY)
          .add(this._smoothShake);

        if (!this._inFreeLook) {
          this._inFreeLook = true;
          // Carry the previous frame's camera pose forward with the ship's single-step motion
          // so entering free-look doesn't capture a 1-frame velocity lag as an entry offset
          if (flight.velocity) {
            this.currentPos.addScaledVector(flight.velocity, dt);
            this.currentLook.addScaledVector(flight.velocity, dt);
          }
          // Capture fresh entry residuals against the zero-angle orbit pose so a simultaneous
          // first-frame mouse flick rotates cleanly on the sphere instead of cutting inward
          this._entryBasePivot.copy(this._orbitCenter);
          if (!aimModeActive) {
            this._entryBasePivot.addScaledVector(this._shipRight, flight.turnX * 3.4 * rayT);
          }
          this._entryBasePos
            .copy(flight.position)
            .addScaledVector(this._shipRight, turnSideOffset)
            .addScaledVector(this._shipUp, followHeight + pitchVertOffset)
            .addScaledVector(this._shipForward, -followDist)
            .add(this._smoothShake);

          this._freeLookEntryPosOffset.copy(this.currentPos).sub(this._entryBasePos);
          // Project current look target onto the pivot's distance along the live gaze ray
          // so entry has zero angular shift without carrying a 34-unit forward offset into orbit
          this._gazeDir.subVectors(this.currentLook, this.currentPos);
          if (this._gazeDir.lengthSq() > 1e-6) {
            this._gazeDir.normalize().multiplyScalar(this.currentPos.distanceTo(this._entryBasePivot));
            this._freeLookEntryLookOffset.copy(this.currentPos).add(this._gazeDir).sub(this._entryBasePivot);
          } else {
            this._freeLookEntryLookOffset.set(0, 0, 0);
          }
        } else {
          const entryDecay = Math.exp(-FREE_LOOK_ENTRY_DECAY * dt);
          this._freeLookEntryPosOffset.multiplyScalar(entryDecay);
          this._freeLookEntryLookOffset.multiplyScalar(entryDecay);
        }

        this.currentPos.copy(this._orbitPos).add(this._freeLookEntryPosOffset);
        this.currentLook.copy(this._orbitPivot).add(this._freeLookEntryLookOffset);
        if (aimModeActive) {
          this.currentUp.copy(this._desiredUp);
        } else {
          this.currentUp.lerp(this._desiredUp, 1 - Math.exp(-CHASE_UP_SMOOTHING * dt)).normalize();
        }
      } else if (this._inFreeLook) {
        this.resetFreeLook();
        this._gazeDir.subVectors(this.currentLook, this.currentPos);
        const hasGaze = this._gazeDir.lengthSq() > 1e-6;
        if (hasGaze) this._gazeDir.normalize();

        if (aimModeActive) {
          // Carry the outgoing orbit pose into the current ship frame, project look along the
          // live gaze ray onto the incoming target distance, and let aim-cam entry offsets
          // absorb any sub-pixel residual smoothly without snapping or losing slerp
          if (flight.velocity) {
            this.currentPos.addScaledVector(flight.velocity, dt);
            this.currentLook.addScaledVector(flight.velocity, dt);
          }
          if (hasGaze) {
            this._exitLookTarget
              .copy(this.currentPos)
              .addScaledVector(this._gazeDir, this.currentPos.distanceTo(this._desiredLook));
          } else {
            this._exitLookTarget.copy(this._desiredLook);
          }
          this._usingAimCam = true;
          this._aimCamEntryPosOffset.copy(this.currentPos).sub(this._desiredPos);
          this._aimCamEntryLookOffset.copy(this._exitLookTarget).sub(this._desiredLook);
        } else {
          // In chase mode, leave currentPos at t-dt so the upcoming chase lerp advances it cleanly
          // to p_n + off, and seed currentLook by inverting the upcoming look lerp so the rendered
          // camera gaze stays strictly continuous along the outgoing ray across the exit frame
          const posAlpha = 1 - Math.exp(-chasePosSmooth * dt);
          const lookQ = Math.exp(-lookSmooth * dt);
          this._exitPostPos.copy(this.currentPos).lerp(this._desiredPos, posAlpha);
          this._exitLookTarget.copy(this._desiredLook);
          if (flight.velocity) {
            this._exitLookTarget.addScaledVector(flight.velocity, -discreteLagPost(lookSmooth, dt));
          }
          if (hasGaze) {
            const lookDist = this._exitPostPos.distanceTo(this._exitLookTarget);
            this._exitLookTarget.copy(this._exitPostPos).addScaledVector(this._gazeDir, lookDist);
          }
          if (lookQ > 1e-4) {
            this.currentLook
              .copy(this._exitLookTarget)
              .sub(this._desiredLook)
              .divideScalar(lookQ)
              .add(this._desiredLook);
          } else {
            this.currentLook.copy(this._exitLookTarget);
          }
        }
      }
    }

    if (this.mode === 'hangar' || (!this._inFreeLook && !aimModeActive)) {
      // Follow lag (1/s): faster catch-up at warp emergence, eased smoothly back to normal chase
      // stiffness before t = 1 so steady-state lag never overshoots or snaps when warp finishes
      const posSmooth = this.mode === 'hangar' ? 4.5 : this._chasePosSmooth(warpBlend);
      const lookSmooth =
        this.mode === 'hangar' ? 5.5 : THREE.MathUtils.lerp(CHASE_LOOK_SMOOTHING, WARP_LOOK_SMOOTHING, warpBlend);
      this.currentPos.lerp(this._desiredPos, 1 - Math.exp(-posSmooth * dt));
      this.currentLook.lerp(this._desiredLook, 1 - Math.exp(-lookSmooth * dt));
      this.currentUp.lerp(this._desiredUp, 1 - Math.exp(-CHASE_UP_SMOOTHING * dt)).normalize();
    } else if (aimModeActive && !this._inFreeLook) {
      // Place camera directly on the slerped spherical arc around the ship, easing out any
      // residual offset from chase/warp/free-look entry with zero pop or chord clipping.
      if (!this._usingAimCam) {
        this._usingAimCam = true;
        this._aimCamEntryPosOffset.copy(this.currentPos).sub(this._desiredPos);
        this._aimCamEntryLookOffset.copy(this.currentLook).sub(this._desiredLook);
      } else {
        const entryDecay = Math.exp(-AIM_CAM_ENTRY_DECAY * dt);
        this._aimCamEntryPosOffset.multiplyScalar(entryDecay);
        this._aimCamEntryLookOffset.multiplyScalar(entryDecay);
      }
      this.currentPos.copy(this._desiredPos).add(this._aimCamEntryPosOffset);
      this.currentLook.copy(this._desiredLook).add(this._aimCamEntryLookOffset);
      this.currentUp.copy(this._desiredUp);
    }

    this.camera.position.copy(this.currentPos);
    this.camera.up.copy(this.currentUp);
    this.camera.lookAt(this.currentLook);

    if (Math.abs(this.camera.fov - this.currentFov) > 0.02) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }
  }
}
