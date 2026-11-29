import * as THREE from 'three';

// Fraction of the ship's cosmetic turn-bank the chase camera follows
const CAMERA_BANK_FOLLOW = 0.26;
const CAMERA_ROLL_AXIS = new THREE.Vector3(0, 0, 1);

export class CameraRig {
  constructor(camera) {
    this.camera = camera;
    this.mode = 'hangar'; // 'hangar' | 'flight'
    this.orbitAngle = 0.58;
    this.orbitElevation = 0.22;
    this.userOrbitOffset = 0;

    this.currentPos = new THREE.Vector3(12, 5, 38);
    this.currentLook = new THREE.Vector3(0, 0, 20);
    this.currentUp = new THREE.Vector3(0, 1, 0);
    this.currentFov = 54;

    this._desiredPos = new THREE.Vector3();
    this._desiredLook = new THREE.Vector3();
    this._desiredUp = new THREE.Vector3();
    this._shipRight = new THREE.Vector3();
    this._shipUp = new THREE.Vector3();
    this._shipForward = new THREE.Vector3();
    this._bankQuat = new THREE.Quaternion();
    this._chaseQuat = new THREE.Quaternion();
  }

  setMode(mode) {
    this.mode = mode;
  }

  addHangarOrbit(deltaX) {
    this.userOrbitOffset += deltaX * 0.008;
  }

  update(dt, time, flight, isBoosting = false) {
    const aspect = this.camera.aspect || 1.6;
    // Automatically pull back slightly on portrait phones so wide wings never clip!
    const portraitFactor = aspect < 1.0 ? THREE.MathUtils.clamp((1.0 - aspect) * 1.45, 0, 0.72) : 0;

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

      const targetFov = 50 + portraitFactor * 12;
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

      const boostPull = isBoosting ? 2.8 : 0;
      const followDist = 15.8 + portraitFactor * 13.0 + boostPull;
      const followHeight = 4.2 + portraitFactor * 2.2;

      // Subtle turn lead offset so the ship shifts slightly opposite the turn direction
      const turnSideOffset = -flight.smoothSteerX * 2.2;
      const pitchVertOffset = -flight.smoothSteerY * 1.1;

      this._desiredPos
        .copy(flight.position)
        .addScaledVector(this._shipForward, -followDist)
        .addScaledVector(this._shipUp, followHeight + pitchVertOffset)
        .addScaledVector(this._shipRight, turnSideOffset);

      // Subtle micro-vibration during full afterburner boost
      if (isBoosting) {
        const shake = 0.08;
        this._desiredPos.x += Math.sin(time * 47.0) * shake;
        this._desiredPos.y += Math.cos(time * 53.0) * shake;
      }

      // Look far ahead along flight path so the sweeping vista dominates the frame
      this._desiredLook
        .copy(flight.position)
        .addScaledVector(this._shipForward, 34)
        .addScaledVector(this._shipUp, 1.4)
        .addScaledVector(this._shipRight, flight.smoothSteerX * 3.8);

      this._desiredUp.copy(this._shipUp);

      const targetFov = (isBoosting ? 71 : 58) + portraitFactor * 9;
      this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-4.5 * dt));
    }

    const posSmooth = this.mode === 'hangar' ? 4.5 : 7.8;
    const lookSmooth = this.mode === 'hangar' ? 5.5 : 10.5;
    this.currentPos.lerp(this._desiredPos, 1 - Math.exp(-posSmooth * dt));
    this.currentLook.lerp(this._desiredLook, 1 - Math.exp(-lookSmooth * dt));
    this.currentUp.lerp(this._desiredUp, 1 - Math.exp(-5.0 * dt)).normalize();

    this.camera.position.copy(this.currentPos);
    this.camera.up.copy(this.currentUp);
    this.camera.lookAt(this.currentLook);

    if (Math.abs(this.camera.fov - this.currentFov) > 0.02) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }
  }
}
