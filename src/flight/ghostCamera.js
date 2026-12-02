import * as THREE from 'three';

const MIN_PITCH = -Math.PI * 0.485;
const MAX_PITCH = Math.PI * 0.485;
const FLOOR_MIN_Y = 0.45;
const VELOCITY_RESPONSE = 16.0; // crisp, snappy float with silky stop
const LOOK_SENSITIVITY = 0.0032;
const PAN_SPEED_FACTOR = 0.00145; // world units per px per unit of moveSpeed

/**
 * Fast spectator / Unreal-viewport style ghost camera for inspecting models up close.
 * - WASD / Arrow keys: free-fly forward/back/strafe along view direction
 * - E / Space: float up, Q / C / Ctrl: float down
 * - Shift: fast sprint (2.4x), Alt: precision macro mode (0.28x)
 * - Click viewport (desktop): captures mouse for free-look until Esc (just like flight mode)
 * - Touch drag (mobile): smooth free-look
 * - Middle mouse drag (unlocked): Unreal Editor-style pan along the current view plane
 * - Mouse wheel: dolly forward/back along look ray (- / = adjusts base fly speed)
 */
export class GhostCameraController {
  constructor(camera, canvas, { moveSpeed = 36, sensitivity = 1.0, invertY = false, onSpeedChange = null } = {}) {
    this.camera = camera;
    this.canvas = canvas;
    this.moveSpeed = moveSpeed;
    this.minSpeed = 6;
    this.maxSpeed = 150;
    this.floorMinY = FLOOR_MIN_Y;
    this.sensitivity = sensitivity;
    this.invertY = invertY;
    this.onSpeedChange = onSpeedChange;

    this.active = false;
    this.position = new THREE.Vector3(0, 14.5, 42);
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = -0.22;

    this.keys = new Set();
    this.dragging = false;
    this.dragMode = null; // 'look' | 'pan'
    this.dragPointerId = null;
    this.lastX = 0;
    this.lastY = 0;
    this.pointerLocked = false;

    // Optional short glide animation (e.g. clicking a ship bay button)
    this._glide = null;
    // Smooth wheel dolly accumulator along the current look direction
    this._dollyRemaining = 0;

    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._quat = new THREE.Quaternion();
    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._wishDir = new THREE.Vector3();
    this._lookDir = new THREE.Vector3();

    this._bindEvents();
  }

  setActive(active) {
    this.active = active;
    if (!active) {
      this.keys.clear();
      this.dragging = false;
      this.dragMode = null;
      this.dragPointerId = null;
      this.canvas.style.cursor = '';
      this.velocity.set(0, 0, 0);
      this._glide = null;
      this._dollyRemaining = 0;
      if (document.pointerLockElement === this.canvas) {
        document.exitPointerLock?.();
      }
    }
  }

  setBounds({ floorMinY = FLOOR_MIN_Y, minSpeed = 6, maxSpeed = 150 } = {}) {
    this.floorMinY = floorMinY;
    this.minSpeed = minSpeed;
    this.maxSpeed = maxSpeed;
    this.moveSpeed = THREE.MathUtils.clamp(this.moveSpeed, this.minSpeed, this.maxSpeed);
  }

  setMoveSpeed(speed) {
    this.moveSpeed = THREE.MathUtils.clamp(speed, this.minSpeed, this.maxSpeed);
    this.onSpeedChange?.(this.moveSpeed);
  }

  setSensitivity(sens) {
    this.sensitivity = THREE.MathUtils.clamp(sens, 0.3, 3.0);
  }

  setInvertY(invert) {
    this.invertY = !!invert;
  }

  /** Immediately snap camera to exact position & lookAt target (zero interpolation). */
  setPose(position, lookAt) {
    this._glide = null;
    this._dollyRemaining = 0;
    this.velocity.set(0, 0, 0);
    this.position.copy(position);
    this.position.y = Math.max(this.floorMinY, this.position.y);

    this._lookDir.subVectors(lookAt, this.position).normalize();
    this.yaw = Math.atan2(-this._lookDir.x, -this._lookDir.z);
    this.pitch = THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(this._lookDir.y, -1, 1)), MIN_PITCH, MAX_PITCH);
    this._applyToCamera();
  }

  /** Fast silky glide to a target inspection pose (cancelled immediately by user input). */
  flyTo(position, lookAt, duration = 0.34) {
    const targetPos = position.clone();
    targetPos.y = Math.max(this.floorMinY, targetPos.y);

    this._lookDir.subVectors(lookAt, targetPos).normalize();
    const targetYaw = Math.atan2(-this._lookDir.x, -this._lookDir.z);
    const targetPitch = THREE.MathUtils.clamp(
      Math.asin(THREE.MathUtils.clamp(this._lookDir.y, -1, 1)),
      MIN_PITCH,
      MAX_PITCH
    );

    // Shortest angular delta for yaw
    let deltaYaw = targetYaw - this.yaw;
    while (deltaYaw > Math.PI) deltaYaw -= Math.PI * 2;
    while (deltaYaw < -Math.PI) deltaYaw += Math.PI * 2;

    this._glide = {
      elapsed: 0,
      duration: Math.max(0.05, duration),
      startPos: this.position.clone(),
      endPos: targetPos,
      startYaw: this.yaw,
      endYaw: this.yaw + deltaYaw,
      startPitch: this.pitch,
      endPitch: targetPitch
    };
    this.velocity.set(0, 0, 0);
    this._dollyRemaining = 0;
  }

  getLookTarget(distance = 12, out = new THREE.Vector3()) {
    this._euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this._quat.setFromEuler(this._euler);
    this._forward.set(0, 0, -1).applyQuaternion(this._quat);
    return out.copy(this.position).addScaledVector(this._forward, distance);
  }

  requestMouseCapture() {
    if (!this.active || !this.canvas.requestPointerLock || this.pointerLocked) return;
    try {
      const res = this.canvas.requestPointerLock();
      res?.catch?.(() => {});
    } catch {
      /* ignore */
    }
  }

  releaseMouseCapture() {
    if (document.pointerLockElement === this.canvas) {
      document.exitPointerLock?.();
    }
  }

  togglePointerLock() {
    if (!this.active) return;
    if (document.pointerLockElement === this.canvas) {
      this.releaseMouseCapture();
    } else {
      this.requestMouseCapture();
    }
  }

  _bindEvents() {
    window.addEventListener('keydown', (e) => {
      if (!this.active) return;
      // Don't hijack typing if an input element is focused
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
        e.preventDefault();
      }
      if (e.code === 'Equal') {
        this.setMoveSpeed(this.moveSpeed * 1.25);
        return;
      }
      if (e.code === 'Minus') {
        this.setMoveSpeed(this.moveSpeed / 1.25);
        return;
      }
      if (e.code === 'KeyL' && !e.repeat) {
        this.togglePointerLock();
        return;
      }
      this.keys.add(e.code);
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.dragging = false;
      this.dragMode = null;
      this.dragPointerId = null;
      this.canvas.style.cursor = '';
    });

    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === this.canvas;
    });

    document.addEventListener('mousemove', (e) => {
      if (!this.active || !this.pointerLocked) return;
      this._glide = null;
      this._rotateBy(e.movementX, e.movementY);
    });

    this.canvas.addEventListener('contextmenu', (e) => {
      if (this.active) e.preventDefault();
    });

    // Prevent browser middle-click autoscroll icon while active in Ship View
    this.canvas.addEventListener('mousedown', (e) => {
      if (this.active && e.button === 1) e.preventDefault();
    });
    this.canvas.addEventListener('auxclick', (e) => {
      if (this.active && e.button === 1) e.preventDefault();
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      if (this.pointerLocked) return;

      if (e.pointerType === 'mouse') {
        if (e.button === 1) {
          e.preventDefault();
          this._glide = null;
          this.dragging = true;
          this.dragMode = 'pan';
          this.dragPointerId = e.pointerId;
          this.lastX = e.clientX;
          this.lastY = e.clientY;
          this.canvas.style.cursor = 'grabbing';
          this.canvas.setPointerCapture?.(e.pointerId);
          return;
        }
        if (e.button === 0 || e.button === 2) {
          // Desktop: capture mouse on click for free-look until Esc (just like flight mode)
          this._glide = null;
          this.requestMouseCapture();
          return;
        }
        return;
      }

      // Touch / pen fallback: drag to look
      this._glide = null;
      this.dragging = true;
      this.dragMode = 'look';
      this.dragPointerId = e.pointerId;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.canvas.setPointerCapture?.(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.active || !this.dragging || e.pointerId !== this.dragPointerId) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      if (this.dragMode === 'pan') {
        this._panBy(dx, dy);
      } else {
        this._rotateBy(dx, dy);
      }
    });

    const endDrag = (e) => {
      if (e.pointerId !== this.dragPointerId) return;
      this.dragging = false;
      this.dragMode = null;
      this.dragPointerId = null;
      this.canvas.style.cursor = '';
    };
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);

    window.addEventListener(
      'wheel',
      (e) => {
        if (!this.active) return;
        if (!this.pointerLocked && e.target !== this.canvas) return;
        e.preventDefault();
        this._glide = null;

        // Scroll up (deltaY < 0) glides closer along look direction; scroll down pulls further away
        const sprint = e.shiftKey ? 2.2 : 1.0;
        const precision = e.altKey ? 0.3 : 1.0;
        const speedScale = Math.max(1.0, this.moveSpeed / 36.0);
        const step = -THREE.MathUtils.clamp(e.deltaY * 0.025, -3.2, 3.2) * sprint * precision * speedScale;
        const maxDolly = 28 * speedScale;
        this._dollyRemaining = THREE.MathUtils.clamp(this._dollyRemaining + step, -maxDolly, maxDolly);
      },
      { passive: false }
    );
  }

  _rotateBy(dx, dy) {
    const sens = LOOK_SENSITIVITY * this.sensitivity;
    const ySign = this.invertY ? 1 : -1;
    this.yaw -= dx * sens;
    this.pitch = THREE.MathUtils.clamp(this.pitch + dy * sens * ySign, MIN_PITCH, MAX_PITCH);
  }

  /** Slide along the camera's current view plane (local right + local up), like Unreal Editor MMB pan. */
  _panBy(dx, dy) {
    this._euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this._quat.setFromEuler(this._euler);
    this._right.set(1, 0, 0).applyQuaternion(this._quat);
    this._up.set(0, 1, 0).applyQuaternion(this._quat);

    const sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 2.4 : 1.0;
    const precision = this.keys.has('AltLeft') || this.keys.has('AltRight') ? 0.28 : 1.0;
    const scale = this.moveSpeed * PAN_SPEED_FACTOR * this.sensitivity * sprint * precision;

    this.position.addScaledVector(this._right, dx * scale);
    this.position.addScaledVector(this._up, -dy * scale);
    this.position.y = Math.max(this.floorMinY, this.position.y);
    this.velocity.set(0, 0, 0);
    this._dollyRemaining = 0;
  }

  update(dt, baseFov = 58) {
    if (!this.active) return;

    const has = (code) => this.keys.has(code);
    const forwardInput = (has('KeyW') || has('ArrowUp') ? 1 : 0) - (has('KeyS') || has('ArrowDown') ? 1 : 0);
    const rightInput = (has('KeyD') || has('ArrowRight') ? 1 : 0) - (has('KeyA') || has('ArrowLeft') ? 1 : 0);
    const upInput = (has('KeyE') || has('Space') ? 1 : 0) - (has('KeyQ') || has('KeyC') || has('ControlLeft') ? 1 : 0);

    if (forwardInput !== 0 || rightInput !== 0 || upInput !== 0) {
      this._glide = null;
    }

    if (this._glide) {
      this._glide.elapsed += dt;
      const t = Math.min(1, this._glide.elapsed / this._glide.duration);
      // Fast cubic ease-out for snappy inspection switching
      const ease = 1 - Math.pow(1 - t, 3);
      this.position.lerpVectors(this._glide.startPos, this._glide.endPos, ease);
      this.yaw = THREE.MathUtils.lerp(this._glide.startYaw, this._glide.endYaw, ease);
      this.pitch = THREE.MathUtils.lerp(this._glide.startPitch, this._glide.endPitch, ease);
      if (t >= 1) this._glide = null;
    } else {
      this._euler.set(this.pitch, this.yaw, 0, 'YXZ');
      this._quat.setFromEuler(this._euler);
      this._forward.set(0, 0, -1).applyQuaternion(this._quat);
      this._right.set(1, 0, 0).applyQuaternion(this._quat);

      this._wishDir.set(0, 0, 0);
      if (forwardInput !== 0) this._wishDir.addScaledVector(this._forward, forwardInput);
      if (rightInput !== 0) this._wishDir.addScaledVector(this._right, rightInput);
      if (upInput !== 0) this._wishDir.y += upInput;

      if (this._wishDir.lengthSq() > 0.0001) {
        this._wishDir.normalize();
      }

      const sprint = has('ShiftLeft') || has('ShiftRight') ? 2.4 : 1.0;
      const precision = has('AltLeft') || has('AltRight') ? 0.28 : 1.0;
      const speed = this.moveSpeed * sprint * precision;

      const alpha = 1 - Math.exp(-VELOCITY_RESPONSE * dt);
      this.velocity.x += (this._wishDir.x * speed - this.velocity.x) * alpha;
      this.velocity.y += (this._wishDir.y * speed - this.velocity.y) * alpha;
      this.velocity.z += (this._wishDir.z * speed - this.velocity.z) * alpha;

      this.position.addScaledVector(this.velocity, dt);
      if (Math.abs(this._dollyRemaining) > 0.0005) {
        const dollyStep = this._dollyRemaining * (1 - Math.exp(-16.0 * dt));
        this._dollyRemaining -= dollyStep;
        this.position.addScaledVector(this._forward, dollyStep);
      } else {
        this._dollyRemaining = 0;
      }
      this.position.y = Math.max(this.floorMinY, this.position.y);
    }

    this._applyToCamera(baseFov);
  }

  _applyToCamera(baseFov = null) {
    this._euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.up.set(0, 1, 0);
    this.camera.position.copy(this.position);
    this.camera.quaternion.setFromEuler(this._euler);

    if (baseFov != null && Math.abs(this.camera.fov - baseFov) > 0.05) {
      this.camera.fov = baseFov;
      this.camera.updateProjectionMatrix();
    }
  }
}
