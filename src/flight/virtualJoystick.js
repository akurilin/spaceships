import * as THREE from 'three';

/*
 * Tethered Virtual Joystick ("VJoy" — Model 2)
 * --------------------------------------------
 * Classic Freelancer / Star Citizen / Everspace 2 mouse steering, done right:
 *   - Pointer-locked mouse travel moves a virtual stick `(x, y)` inside a unit disc.
 *   - A permanent fixed center deadzone ring anchors the player's eye so neutral is
 *     always unmistakable, and a hairline tether connects the ring to the cursor whenever
 *     actively turning.
 *   - A generous circular deadzone (VJOY_DEADZONE) paired with a progressive response
 *     curve makes fine course tweaks gentle while outer-rim deflection hits full turn rate.
 *   - Right-click (or Alt free-look / Escape) snaps the virtual stick straight back to (0, 0).
 */

// Mouse travel (px) from center to full stick deflection at 1.0x sensitivity
const VJOY_FULL_DEFLECTION_PX = 280;
// Circular deadzone fraction of the unit disc (0.14 * 160px ≈ 22px radius / 44px diameter ring)
export const VJOY_DEADZONE = 0.14;
// Progressive curve exponent: gentle precision just outside the ring, full authority at rim
const VJOY_RESPONSE_EXPONENT = 1.65;
// Visual screen radius (px) corresponding to full deflection (mag = 1.0)
export const VJOY_SCREEN_RADIUS_PX = 160;
// Fixed viewport vertical anchor matching the chase camera's forward vanishing point
const VJOY_CENTER_Y_FRACTION = 0.46;

export class VirtualJoystickController {
  constructor() {
    this.x = 0; // [-1, 1], +X = right
    this.y = 0; // [-1, 1], +Y = up on screen
    this.active = false;

    this._controlOut = {
      steerX: 0,
      steerY: 0,
      inDeadzone: true,
      magnitude: 0
    };

    this._hudOut = {
      centerX: 0,
      centerY: 0,
      cursorX: 0,
      cursorY: 0,
      deadzoneRadiusPx: VJOY_DEADZONE * VJOY_SCREEN_RADIUS_PX,
      inDeadzone: true,
      magnitude: 0
    };
  }

  /** Snaps the virtual stick cleanly back to neutral (0, 0). */
  reset() {
    this.x = 0;
    this.y = 0;
  }

  /** Accumulates pointer-locked mouse movement onto the unit disc. */
  applyMouseDelta(dx, dy, { sensitivity = 1.0 } = {}) {
    if (dx === 0 && dy === 0) return;
    const denom = VJOY_FULL_DEFLECTION_PX / Math.max(0.3, sensitivity);
    this.x += dx / denom;
    // Mouse up (negative dy) moves cursor UP (+y)
    this.y -= dy / denom;

    // Clamp to unit disc so diagonals match cardinal turn authority
    const mag = Math.hypot(this.x, this.y);
    if (mag > 1) {
      this.x /= mag;
      this.y /= mag;
    }
  }

  /** Maps the unit-disc cursor into deadzone-rescaled, curved steering commands [-1, 1]. */
  computeControl({ invertY = false } = {}) {
    const out = this._controlOut;
    const mag = Math.hypot(this.x, this.y);
    out.magnitude = mag;

    if (mag <= VJOY_DEADZONE) {
      out.steerX = 0;
      out.steerY = 0;
      out.inDeadzone = true;
      return out;
    }

    const norm = THREE.MathUtils.clamp((mag - VJOY_DEADZONE) / (1 - VJOY_DEADZONE), 0, 1);
    const curved = Math.pow(norm, VJOY_RESPONSE_EXPONENT);
    out.steerX = (this.x / mag) * curved;
    const rawY = (this.y / mag) * curved;
    out.steerY = invertY ? -rawY : rawY;
    out.inDeadzone = false;
    return out;
  }

  /** Computes viewport pixel positions for the fixed center deadzone ring and live cursor. */
  projectHud(width, height) {
    const out = this._hudOut;
    const centerX = width * 0.5;
    const centerY = height * VJOY_CENTER_Y_FRACTION;
    const mag = Math.hypot(this.x, this.y);

    out.centerX = centerX;
    out.centerY = centerY;
    out.cursorX = centerX + this.x * VJOY_SCREEN_RADIUS_PX;
    out.cursorY = centerY - this.y * VJOY_SCREEN_RADIUS_PX;
    out.deadzoneRadiusPx = VJOY_DEADZONE * VJOY_SCREEN_RADIUS_PX;
    out.inDeadzone = mag <= VJOY_DEADZONE;
    out.magnitude = mag;
    return out;
  }
}
