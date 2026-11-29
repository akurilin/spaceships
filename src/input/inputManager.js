export class InputManager {
  constructor({
    canvas,
    joystickZone,
    joystickBase,
    joystickKnob,
    boostBtn,
    brakeBtn,
    rollBtn,
    onBarrelRoll,
    onHangarDrag
  }) {
    this.canvas = canvas;
    this.joystickZone = joystickZone;
    this.joystickBase = joystickBase;
    this.joystickKnob = joystickKnob;
    this.boostBtn = boostBtn;
    this.brakeBtn = brakeBtn;
    this.rollBtn = rollBtn;
    this.onBarrelRoll = onBarrelRoll;
    this.onHangarDrag = onHangarDrag;

    this.invertY = false;
    this.flightActive = false;

    // Keyboard state
    this.keys = new Set();

    // Virtual analog stick state (mobile + touch)
    this.stickPointerId = null;
    this.stickOrigin = { x: 0, y: 0 };
    this.stickMaxRadius = 52;
    this.stickX = 0;
    this.stickY = 0;

    // Touch action buttons state
    this.touchBoost = false;
    this.touchBrake = false;

    // Direct canvas drag steering (works with mouse OR touch!)
    this.dragPointerId = null;
    this.dragStart = { x: 0, y: 0 };
    this.dragLastX = 0;
    this.dragX = 0;
    this.dragY = 0;

    this._bindKeyboard();
    this._bindJoystick();
    this._bindTouchButtons();
    this._bindCanvasDrag();
  }

  setFlightActive(active) {
    this.flightActive = active;
    if (!active) {
      this._resetStick();
      this.touchBoost = false;
      this.touchBrake = false;
      this.dragX = 0;
      this.dragY = 0;
    }
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
        if (this.flightActive) e.preventDefault();
      }
      this.keys.add(e.code);

      if (this.flightActive && !e.repeat) {
        if (e.code === 'KeyQ') this.onBarrelRoll?.(-1);
        if (e.code === 'KeyE') this.onBarrelRoll?.(1);
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this._resetStick();
      this.touchBoost = false;
      this.touchBrake = false;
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

    if (this.rollBtn) {
      let rollToggleDir = 1;
      this.rollBtn.addEventListener('pointerdown', (e) => {
        if (!this.flightActive) return;
        e.preventDefault();
        e.stopPropagation();
        this.rollBtn.classList.add('pressed');
        const dir = Math.abs(this.stickX) > 0.15 ? Math.sign(this.stickX) : rollToggleDir;
        rollToggleDir *= -1;
        this.onBarrelRoll?.(dir);
      });
      const release = () => this.rollBtn.classList.remove('pressed');
      this.rollBtn.addEventListener('pointerup', release);
      this.rollBtn.addEventListener('pointercancel', release);
    }
  }

  _bindCanvasDrag() {
    const el = this.canvas;
    el.addEventListener('pointerdown', (e) => {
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
    let kx = 0;
    let ky = 0;

    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kx -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kx += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) ky += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) ky -= 1;

    // Combine keyboard, virtual thumbstick, and canvas drag smoothly
    let steerX = Math.max(-1, Math.min(1, kx + this.stickX + this.dragX));
    let steerY = Math.max(-1, Math.min(1, ky + this.stickY + this.dragY));

    if (this.invertY) steerY = -steerY;

    const boost =
      this.touchBoost ||
      this.keys.has('ShiftLeft') ||
      this.keys.has('ShiftRight') ||
      this.keys.has('Space');

    const brake =
      this.touchBrake ||
      this.keys.has('KeyC') ||
      this.keys.has('ControlLeft') ||
      this.keys.has('ControlRight');

    return { steerX, steerY, boost, brake };
  }
}
