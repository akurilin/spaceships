// Keyboard bindings: W/S throttle up/down, X all stop, A/D strafe, arrows steer, Q/E roll
const KEYS_THROTTLE_UP = ['KeyW'];
const KEYS_THROTTLE_DOWN = ['KeyS'];
const KEYS_STRAFE_LEFT = ['KeyA'];
const KEYS_STRAFE_RIGHT = ['KeyD'];
const KEYS_STEER_LEFT = ['ArrowLeft'];
const KEYS_STEER_RIGHT = ['ArrowRight'];
const KEYS_STEER_UP = ['ArrowUp'];
const KEYS_STEER_DOWN = ['ArrowDown'];
const KEYS_ROLL_LEFT = ['KeyQ'];
const KEYS_ROLL_RIGHT = ['KeyE'];
const KEY_ALL_STOP = 'KeyX';
const KEYS_INTERACT = ['KeyF']; // press F while aiming at a warp beacon to engage autopilot warp
const KEY_CYCLE_TARGET = 'Tab'; // tap Tab to cycle beacons inside a hovered cluster
const KEYS_FREE_LOOK = ['AltLeft', 'AltRight']; // hold to orbit camera around ship without steering

export class InputManager {
  constructor({
    canvas,
    joystickZone,
    joystickBase,
    joystickKnob,
    boostBtn,
    brakeBtn,
    warpBtn,
    rollLeftBtn,
    rollRightBtn,
    onHangarDrag,
    onAllStop,
    onWarpTrigger,
    onCycleTarget,
    onWheelZoom,
    onCenterAim
  }) {
    this.canvas = canvas;
    this.joystickZone = joystickZone;
    this.joystickBase = joystickBase;
    this.joystickKnob = joystickKnob;
    this.boostBtn = boostBtn;
    this.brakeBtn = brakeBtn;
    this.warpBtn = warpBtn;
    this.rollLeftBtn = rollLeftBtn;
    this.rollRightBtn = rollRightBtn;
    this.onHangarDrag = onHangarDrag;
    this.onAllStop = onAllStop;
    this.onWarpTrigger = onWarpTrigger;
    this.onCycleTarget = onCycleTarget;
    this.onWheelZoom = onWheelZoom;
    this.onCenterAim = onCenterAim;

    this.invertY = false;
    this.sensitivity = 1.0;
    this.flightActive = false;
    this.hangarActive = true;

    // Keyboard state
    this.keys = new Set();

    // Virtual analog stick state (mobile + touch)
    this.stickPointerId = null;
    this.stickOrigin = { x: 0, y: 0 };
    this.stickMaxRadius = 52;
    this.stickX = 0;
    this.stickY = 0;

    // Touch action buttons state (roll buttons are held like Q/E, warp like Shift)
    this.touchBoost = false;
    this.touchBrake = false;
    this.touchWarp = false;
    this.touchRollLeft = false;
    this.touchRollRight = false;

    // Direct canvas drag steering (works with mouse OR touch!)
    this.dragPointerId = null;
    this.dragStart = { x: 0, y: 0 };
    this.dragLastX = 0;
    this.dragX = 0;
    this.dragY = 0;

    // Pointer-locked mouse steering delta (desktop world-space mouse aim)
    this.mouseDeltaX = 0;
    this.mouseDeltaY = 0;
    this.pointerLocked = false;
    // Unlocked desktop mouse cursor coordinates (for mousing over HUD warp beacons)
    this.pointerX = 0;
    this.pointerY = 0;
    this.hasPointerPos = false;

    // Free-look mouse travel accumulated while Alt/Option is held in flight
    this.freeLookDeltaX = 0;
    this.freeLookDeltaY = 0;

    this._bindKeyboard();
    this._bindJoystick();
    this._bindTouchButtons();
    this._bindCanvasDrag();
    this._bindPointerLock();
    this._bindWheelZoom();
  }

  _bindWheelZoom() {
    window.addEventListener(
      'wheel',
      (e) => {
        if (!this.flightActive) return;
        if (!this.pointerLocked && e.target !== this.canvas) return;
        e.preventDefault();
        this.onWheelZoom?.(e.deltaY);
      },
      { passive: false }
    );
  }

  /** Capture the mouse for steering. Must be called from a user gesture (click/keypress). */
  requestMouseCapture() {
    if (!this.canvas.requestPointerLock || this.pointerLocked) return;
    try {
      const res = this.canvas.requestPointerLock();
      // Newer browsers return a promise that rejects if the gesture didn't qualify
      res?.catch?.(() => {});
    } catch {
      /* pointer lock unsupported (e.g. some mobile browsers) */
    }
  }

  releaseMouseCapture() {
    if (document.pointerLockElement === this.canvas) document.exitPointerLock?.();
  }

  /** True when desktop pointer lock is active on the flight viewport. */
  isPointerLocked() {
    return this.pointerLocked;
  }

  /** Latest unlocked mouse cursor position in viewport pixels (null until moved). */
  getPointerPos() {
    return this.hasPointerPos ? { x: this.pointerX, y: this.pointerY } : null;
  }

  /** Returns and clears accumulated pointer-locked steering mouse travel since the previous frame. */
  consumeMouseDelta() {
    const dx = this.mouseDeltaX;
    const dy = this.mouseDeltaY;
    this.mouseDeltaX = 0;
    this.mouseDeltaY = 0;
    return { dx, dy };
  }

  /** True while holding Alt/Option in pointer-locked flight to orbit the camera around the ship. */
  isFreeLooking() {
    return this.flightActive && this.pointerLocked && KEYS_FREE_LOOK.some((k) => this.keys.has(k));
  }

  /** Returns and clears accumulated free-look mouse travel since the previous frame. */
  consumeFreeLookDelta() {
    const dx = this.freeLookDeltaX;
    const dy = this.freeLookDeltaY;
    this.freeLookDeltaX = 0;
    this.freeLookDeltaY = 0;
    return { dx, dy };
  }

  setFlightActive(active) {
    this.flightActive = active;
    if (!active) {
      this._resetStick();
      this._resetTouchButtons();
      this.dragX = 0;
      this.dragY = 0;
      this.mouseDeltaX = 0;
      this.mouseDeltaY = 0;
      this.freeLookDeltaX = 0;
      this.freeLookDeltaY = 0;
      this.releaseMouseCapture();
    }
  }

  setMode(mode) {
    this.hangarActive = mode === 'menu';
    this.setFlightActive(mode === 'flight');
  }

  _bindPointerLock() {
    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === this.canvas;
      // Clear any queued mouse travel whenever capture starts or ends so the ship doesn't jerk
      this.mouseDeltaX = 0;
      this.mouseDeltaY = 0;
      this.freeLookDeltaX = 0;
      this.freeLookDeltaY = 0;
    });

    document.addEventListener('mousemove', (e) => {
      if (!this.flightActive) return;
      if (!this.pointerLocked) {
        if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
          this.pointerX = e.clientX;
          this.pointerY = e.clientY;
          this.hasPointerPos = true;
        }
        return;
      }
      // Safety net: clear any missed Alt keyup if a real hardware event reports Alt is up
      if (e.isTrusted && !e.altKey && !e.getModifierState?.('AltGraph')) {
        for (const k of KEYS_FREE_LOOK) this.keys.delete(k);
      }
      if (this.isFreeLooking()) {
        const sens = Math.max(0.3, this.sensitivity);
        const ySign = this.invertY ? 1 : -1;
        this.freeLookDeltaX += e.movementX * sens;
        this.freeLookDeltaY += e.movementY * sens * ySign;
        return;
      }
      this.mouseDeltaX += e.movementX;
      this.mouseDeltaY += e.movementY;
    });
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        if (this.flightActive) e.preventDefault();
      }
      if (this.flightActive && this.pointerLocked && KEYS_FREE_LOOK.includes(e.code)) {
        e.preventDefault();
        if (!e.repeat) {
          // Clear queued mouse deltas on entering free-look so aim stays frozen on current heading
          this.mouseDeltaX = 0;
          this.mouseDeltaY = 0;
          this.freeLookDeltaX = 0;
          this.freeLookDeltaY = 0;
        }
      }
      if (this.flightActive && e.code === KEY_CYCLE_TARGET) {
        e.preventDefault();
        if (!e.repeat) this.onCycleTarget?.();
      }
      this.keys.add(e.code);
      if (this.flightActive && e.code === KEY_ALL_STOP && !e.repeat) this.onAllStop?.();
      if (this.flightActive && KEYS_INTERACT.includes(e.code) && !e.repeat) this.onWarpTrigger?.();
    });

    window.addEventListener('keyup', (e) => {
      if (this.flightActive && this.pointerLocked && KEYS_FREE_LOOK.includes(e.code)) {
        e.preventDefault();
        this.freeLookDeltaX = 0;
        this.freeLookDeltaY = 0;
      }
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseDeltaX = 0;
      this.mouseDeltaY = 0;
      this.freeLookDeltaX = 0;
      this.freeLookDeltaY = 0;
      this._resetStick();
      this._resetTouchButtons();
    });
  }

  _bindJoystick() {
    if (!this.joystickZone) return;

    const handleDown = (e) => {
      if (!this.flightActive) return;
      if (this.stickPointerId !== null) return;
      e.preventDefault();
      e.stopPropagation();

      this.stickPointerId = e.pointerId;
      this.joystickZone.setPointerCapture?.(e.pointerId);

      const rect = this.joystickBase.getBoundingClientRect();
      this.stickOrigin.x = rect.left + rect.width * 0.5;
      this.stickOrigin.y = rect.top + rect.height * 0.5;
      this.stickMaxRadius = Math.max(42, rect.width * 0.44);
      this.joystickBase.classList.add('active');
      this._updateStickFromPoint(e.clientX, e.clientY);
    };

    const handleMove = (e) => {
      if (e.pointerId !== this.stickPointerId) return;
      e.preventDefault();
      this._updateStickFromPoint(e.clientX, e.clientY);
    };

    const handleUp = (e) => {
      if (e.pointerId !== this.stickPointerId) return;
      e.preventDefault();
      this._resetStick();
    };

    this.joystickZone.addEventListener('pointerdown', handleDown);
    this.joystickZone.addEventListener('pointermove', handleMove);
    this.joystickZone.addEventListener('pointerup', handleUp);
    this.joystickZone.addEventListener('pointercancel', handleUp);
  }

  _updateStickFromPoint(clientX, clientY) {
    const dx = clientX - this.stickOrigin.x;
    const dy = clientY - this.stickOrigin.y;
    const dist = Math.hypot(dx, dy);
    const maxR = this.stickMaxRadius;
    const clampedDist = Math.min(dist, maxR);
    const angle = Math.atan2(dy, dx);

    const nx = dist > 0.001 ? Math.cos(angle) * (clampedDist / maxR) : 0;
    const ny = dist > 0.001 ? Math.sin(angle) * (clampedDist / maxR) : 0;

    // Small silky deadzone
    const mag = Math.hypot(nx, ny);
    const deadzone = 0.08;
    if (mag < deadzone) {
      this.stickX = 0;
      this.stickY = 0;
    } else {
      const scaled = (mag - deadzone) / (1 - deadzone);
      this.stickX = (nx / mag) * scaled;
      // Up on thumbstick (negative screen dy) = climb (+1)
      this.stickY = -(ny / mag) * scaled;
    }

    if (this.joystickKnob) {
      const px = Math.cos(angle) * clampedDist;
      const py = Math.sin(angle) * clampedDist;
      this.joystickKnob.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0)`;
    }
  }

  _resetStick() {
    this.stickPointerId = null;
    this.stickX = 0;
    this.stickY = 0;
    this.joystickBase?.classList.remove('active');
    if (this.joystickKnob) {
      this.joystickKnob.style.transform = 'translate3d(0px, 0px, 0px)';
    }
  }

  _resetTouchButtons() {
    this.touchBoost = false;
    this.touchBrake = false;
    this.touchWarp = false;
    this.touchRollLeft = false;
    this.touchRollRight = false;
  }

  _bindTouchButtons() {
    const bindHold = (el, onChange) => {
      if (!el) return;
      let activeId = null;
      const down = (e) => {
        if (!this.flightActive) return;
        e.preventDefault();
        e.stopPropagation();
        activeId = e.pointerId;
        el.setPointerCapture?.(e.pointerId);
        el.classList.add('pressed');
        onChange(true);
      };
      const up = (e) => {
        if (activeId !== null && e.pointerId !== activeId) return;
        activeId = null;
        el.classList.remove('pressed');
        onChange(false);
      };
      el.addEventListener('pointerdown', down);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      el.addEventListener('lostpointercapture', up);
    };

    bindHold(this.boostBtn, (v) => {
      this.touchBoost = v;
    });
    bindHold(this.brakeBtn, (v) => {
      this.touchBrake = v;
    });
    bindHold(this.warpBtn, (v) => {
      const was = this.touchWarp;
      this.touchWarp = v;
      if (v && !was) this.onWarpTrigger?.();
    });
    bindHold(this.rollLeftBtn, (v) => {
      this.touchRollLeft = v;
    });
    bindHold(this.rollRightBtn, (v) => {
      this.touchRollRight = v;
    });
  }

  _bindCanvasDrag() {
    const el = this.canvas;
    el.addEventListener('contextmenu', (e) => {
      if (this.flightActive && this.pointerLocked) e.preventDefault();
    });

    el.addEventListener('pointerdown', (e) => {
      if (!this.flightActive && !this.hangarActive) return;
      // Desktop: right-click while captured snaps virtual joystick back to center; left-click captures
      if (this.flightActive && e.pointerType === 'mouse') {
        if (this.pointerLocked && e.button === 2) {
          e.preventDefault();
          this.onCenterAim?.();
          return;
        }
        this.requestMouseCapture();
        return;
      }
      if (this.dragPointerId !== null) return;
      this.dragPointerId = e.pointerId;
      this.dragStart.x = e.clientX;
      this.dragStart.y = e.clientY;
      this.dragLastX = e.clientX;
      el.setPointerCapture?.(e.pointerId);
    });

    el.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.dragPointerId) return;
      if (!this.flightActive) {
        const dx = e.clientX - this.dragLastX;
        this.dragLastX = e.clientX;
        this.onHangarDrag?.(dx);
        return;
      }

      // Smooth virtual drag-to-steer anywhere on canvas!
      const dx = (e.clientX - this.dragStart.x) / 110;
      const dy = (e.clientY - this.dragStart.y) / 110;
      this.dragX = Math.max(-1, Math.min(1, dx));
      this.dragY = Math.max(-1, Math.min(1, -dy));
    });

    const endDrag = (e) => {
      if (e.pointerId !== this.dragPointerId) return;
      this.dragPointerId = null;
      this.dragX = 0;
      this.dragY = 0;
    };

    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
  }

  getState() {
    const has = (codes) => codes.some((c) => this.keys.has(c));
    const axis = (neg, pos) => (has(pos) ? 1 : 0) - (has(neg) ? 1 : 0);

    const freeLook = this.isFreeLooking();

    // Direct steering from arrow keys, virtual thumbstick, and touch drag
    const clamp1 = (v) => Math.max(-1, Math.min(1, v));
    const keyX = axis(KEYS_STEER_LEFT, KEYS_STEER_RIGHT);
    const keyY = axis(KEYS_STEER_DOWN, KEYS_STEER_UP);
    const steerX = clamp1(keyX + this.stickX + this.dragX);
    let steerY = clamp1(keyY + this.stickY + this.dragY);
    if (this.invertY) steerY = -steerY;
    const hasDirectSteer =
      keyX !== 0 || keyY !== 0 || this.stickX !== 0 || this.stickY !== 0 || this.dragX !== 0 || this.dragY !== 0;

    // +1 = W / touch Boost (throttle up), -1 = S / touch Brake (throttle down)
    const throttle = clamp1(
      axis(KEYS_THROTTLE_DOWN, KEYS_THROTTLE_UP) + (this.touchBoost ? 1 : 0) - (this.touchBrake ? 1 : 0)
    );
    const strafe = axis(KEYS_STRAFE_LEFT, KEYS_STRAFE_RIGHT);
    // +1 = E / touch Roll R (roll right / clockwise), -1 = Q / touch Roll L (roll left)
    const roll = clamp1(
      axis(KEYS_ROLL_LEFT, KEYS_ROLL_RIGHT) + (this.touchRollRight ? 1 : 0) - (this.touchRollLeft ? 1 : 0)
    );
    return {
      steerX,
      steerY,
      throttle,
      strafe,
      roll,
      freeLook,
      hasDirectSteer,
      pointerLocked: this.pointerLocked
    };
  }
}
