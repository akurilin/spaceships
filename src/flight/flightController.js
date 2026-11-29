import * as THREE from 'three';

export class FlightController {
  constructor(handlingConfig) {
    this.position = new THREE.Vector3(0, 0, 20);
    this.velocity = new THREE.Vector3(0, 0, -40);
    this.quaternion = new THREE.Quaternion();

    this.yaw = 0;
    this.pitch = 0;
    this.bank = 0;

    this.smoothSteerX = 0;
    this.smoothSteerY = 0;
    this.speed = handlingConfig.cruiseSpeed;
    this.throttleNorm = 0.45; // 0 = brake, 0.45 = cruise, 1.0 = full boost

    // Barrel roll animation state
    this.rollTimer = 0;
    this.rollDuration = 0.62;
    this.rollDirection = 0;
    this.extraRollAngle = 0;

    this.config = { ...handlingConfig };

    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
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
    this.throttleNorm = 0.45;
    this.rollTimer = 0;
    this.extraRollAngle = 0;
    this._deflectVel.set(0, 0, 0);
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
    this._syncQuaternion();
  }

  update(dt, input, pushVec = null) {
    const cfg = this.config;

    // 1. Silky exponential smoothing on steering input
    const steerSmooth = 1 - Math.exp(-9.5 * dt);
    this.smoothSteerX += (input.steerX - this.smoothSteerX) * steerSmooth;
    this.smoothSteerY += (input.steerY - this.smoothSteerY) * steerSmooth;

    // 2. Yaw and clamped Pitch (prevents disorienting gimbal inversions)
    // steerX > 0 turns right (decreases yaw around +Y)
    this.yaw -= this.smoothSteerX * cfg.yawRate * dt;
    // steerY > 0 pitches nose UP (increases pitch around +X)
    this.pitch += this.smoothSteerY * cfg.pitchRate * dt;
    this.pitch = THREE.MathUtils.clamp(this.pitch, -1.24, 1.24);

    // Gentle subtle pitch leveling only when stick is completely centered and pitch is shallow
    if (Math.abs(input.steerY) < 0.03 && Math.abs(this.pitch) < 0.14) {
      this.pitch *= Math.exp(-0.55 * dt);
    }

    // 3. Natural expressive visual banking into turns
    const targetBank = -this.smoothSteerX * cfg.maxBank;
    const bankAlpha = 1 - Math.exp(-cfg.rollRate * dt);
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

    // 5. Smooth throttle & speed curve
    let targetSpeed = cfg.cruiseSpeed;
    let targetThrottle = 0.48;
    if (input.boost) {
      targetSpeed = cfg.boostSpeed;
      targetThrottle = 1.0;
    } else if (input.brake) {
      targetSpeed = cfg.brakeSpeed;
      targetThrottle = 0.14;
    }

    const accelRate = input.boost ? 3.8 : 2.9;
    this.speed += (targetSpeed - this.speed) * (1 - Math.exp(-accelRate * dt));
    this.throttleNorm += (targetThrottle - this.throttleNorm) * (1 - Math.exp(-5.0 * dt));

    // 6. Compose orientation & integrate fluid velocity with light momentum drift
    this._syncQuaternion();

    this._forward.set(0, 0, -1).applyQuaternion(this.quaternion);
    this._right.set(1, 0, 0).applyQuaternion(this.quaternion);

    this._desiredVel.copy(this._forward).multiplyScalar(this.speed);
    if (lateralKick !== 0) {
      this._desiredVel.addScaledVector(this._right, lateralKick);
    }

    const velLerp = 1 - Math.exp(-5.4 * dt);
    this.velocity.lerp(this._desiredVel, velLerp);

    // Gentle asteroid deflection bounce without ever feeling harsh
    if (pushVec && pushVec.lengthSq() > 0.0001) {
      this._deflectVel.addScaledVector(pushVec, dt * 16);
    }
    this._deflectVel.multiplyScalar(Math.exp(-4.5 * dt));

    this.position.addScaledVector(this.velocity, dt);
    this.position.addScaledVector(this._deflectVel, dt);
  }

  _syncQuaternion() {
    this._euler.set(this.pitch, this.yaw, this.bank + this.extraRollAngle, 'YXZ');
    this.quaternion.setFromEuler(this._euler);
  }

  getForward(target = new THREE.Vector3()) {
    return target.set(0, 0, -1).applyQuaternion(this.quaternion);
  }
}
