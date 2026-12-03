import * as THREE from 'three';

/*
 * Planetary Collision Avoidance Autopilot
 * ---------------------------------------
 * Watches every collidable planet/moon ahead of the ship. If the craft descends into a
 * body's atmospheric danger envelope (scaled to current closing speed so both sublight
 * dives and mini-warp approaches get a smooth pull-up curve), the ship's self-preservation
 * autopilot takes steering authority and smoothly pitches/turns the nose away from the
 * surface until the flight path is climbing cleanly clear.
 */

const MIN_TRIGGER_ALT = 320; // world units (3.2 km) minimum envelope above atmospheric floor
const BASE_TRIGGER_ALT = 260; // base margin before speed lookahead
const LOOKAHEAD_SECONDS = 3.2; // seconds of closing-speed lookahead for smooth pull-up
const MAX_TRIGGER_ALT = 4500; // cap envelope at 45 km so orbital skimming stays free
const FLOOR_CUSHION_ALT = 160; // ultra-close band where even a shallow graze triggers climb-out

// Dot-product thresholds against outward radial normal (closingDot = -forward · radialOut)
const ENGAGE_CLOSING_DOT = 0.08; // ~5° nose-down into the planet engages soft envelope
const FLOOR_ENGAGE_DOT = -0.18; // ultra-close cushion holds until climbing >10° away
const RELEASE_CLOSING_DOT = -0.22; // ~13° nose-up away from the planet to release cleanly

// Minimum seconds the alert/override holds once triggered so boundary skims never flicker
const MIN_HOLD_SECONDS = 1.15;
// Climb angle bias added to the tangent escape direction (0.45 ≈ ~24° climb-out)
const ESCAPE_RADIAL_BIAS = 0.45;
// Steering proportional gain from ship-local target direction to stick input (-1..1)
const STEER_GAIN = 2.4;

export class PlanetAvoidanceAutopilot {
  constructor() {
    this._active = false;
    this._activeBodyId = null;
    this._holdTimer = 0;

    // Reusable scratch vectors (zero per-frame GC)
    this._forward = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._radialOut = new THREE.Vector3();
    this._tangent = new THREE.Vector3();
    this._escapeDir = new THREE.Vector3();
    this._localEscape = new THREE.Vector3();
    this._invQuat = new THREE.Quaternion();

    this.state = {
      active: false,
      strength: 0, // 0..1 steering override weight
      bodyId: null,
      bodyName: '',
      steerX: 0,
      steerY: 0,
      altitude: Infinity
    };
  }

  reset() {
    this._active = false;
    this._activeBodyId = null;
    this._holdTimer = 0;
    const s = this.state;
    s.active = false;
    s.strength = 0;
    s.bodyId = null;
    s.bodyName = '';
    s.steerX = 0;
    s.steerY = 0;
    s.altitude = Infinity;
  }

  /**
   * Evaluates planetary proximity and computes autopilot escape steering when needed.
   *
   * @param {number} dt
   * @param {object} ctx
   * @param {import('./flightController.js').FlightController} ctx.flight
   * @param {Array} ctx.bodies        environment.celestials
   * @param {number} ctx.extraSpeed   active hyperspeed extraSpeed (u/s)
   * @param {boolean} ctx.blocked     suppress during scripted warp-in arrival
   * @param {boolean} ctx.planetImpact true if a planet floor collision just occurred last frame
   */
  update(dt, { flight, bodies = [], extraSpeed = 0, blocked = false, planetImpact = false } = {}) {
    const s = this.state;
    if (blocked || !flight || !bodies || bodies.length === 0) {
      this.reset();
      return s;
    }

    flight.getForward(this._forward);
    this._up.set(0, 1, 0).applyQuaternion(flight.bodyQuaternion);
    const totalSpeed = flight.speed + (extraSpeed || 0);

    // Find the most threatening collidable body
    let threat = null;
    let bestUrgency = -Infinity;
    let bestAlt = Infinity;
    let bestTriggerAlt = MIN_TRIGGER_ALT;
    let bestClosingDot = 0;

    for (let i = 0; i < bodies.length; i++) {
      const c = bodies[i];
      if (!c.collidable) continue;

      this._radialOut.subVectors(flight.position, c.group.position);
      const dist = this._radialOut.length();
      if (dist < 1e-3) continue;

      const alt = dist - c.floorRadius;
      // Fast reject bodies nowhere near the maximum avoidance envelope
      if (alt > MAX_TRIGGER_ALT * 1.5) continue;

      this._radialOut.multiplyScalar(1 / dist);
      const closingDot = -this._forward.dot(this._radialOut);
      const closingSpeed = Math.max(0, totalSpeed * closingDot);
      const triggerAlt = THREE.MathUtils.clamp(
        BASE_TRIGGER_ALT + closingSpeed * LOOKAHEAD_SECONDS,
        MIN_TRIGGER_ALT,
        MAX_TRIGGER_ALT
      );

      const isTracked = this._active && this._activeBodyId === (c.spec?.id || c.spec?.name);
      const inSoftZone = alt < triggerAlt && closingDot > ENGAGE_CLOSING_DOT;
      const inFloorZone = alt < FLOOR_CUSHION_ALT && closingDot > FLOOR_ENGAGE_DOT;
      const holdRelease = isTracked && alt < triggerAlt * 1.35 && closingDot > RELEASE_CLOSING_DOT;

      if (inSoftZone || inFloorZone || holdRelease || (planetImpact && alt < triggerAlt * 1.5)) {
        const urgency = (triggerAlt - alt) / Math.max(triggerAlt, 1) + closingDot * 0.5;
        if (urgency > bestUrgency) {
          bestUrgency = urgency;
          threat = c;
          bestAlt = alt;
          bestTriggerAlt = triggerAlt;
          bestClosingDot = closingDot;
        }
      }
    }

    if (threat) {
      const bodyId = threat.spec?.id || threat.spec?.name || 'planet';
      if (!this._active || this._activeBodyId !== bodyId) {
        this._active = true;
        this._activeBodyId = bodyId;
        this._holdTimer = MIN_HOLD_SECONDS;
      } else if (bestAlt < bestTriggerAlt * 0.85 && bestClosingDot > ENGAGE_CLOSING_DOT) {
        this._holdTimer = Math.max(this._holdTimer, 0.55);
      } else {
        this._holdTimer = Math.max(0, this._holdTimer - dt);
      }

      // Compute radialOut for the winning threat
      this._radialOut.subVectors(flight.position, threat.group.position).normalize();

      // Project ship forward onto the planet's tangent plane to preserve pilot's general heading;
      // if diving straight down (near-zero tangent), pull back along cockpit +Up (fighter pull-up).
      this._tangent
        .copy(this._forward)
        .addScaledVector(this._radialOut, -this._forward.dot(this._radialOut));
      if (this._tangent.lengthSq() < 0.04) {
        this._tangent
          .copy(this._up)
          .addScaledVector(this._radialOut, -this._up.dot(this._radialOut));
      }
      if (this._tangent.lengthSq() < 1e-4) {
        this._tangent.set(1, 0, 0).cross(this._radialOut);
        if (this._tangent.lengthSq() < 1e-4) this._tangent.set(0, 0, 1).cross(this._radialOut);
      }
      this._tangent.normalize();

      // Target climb direction: tangent horizon + steady outward climb angle
      this._escapeDir
        .copy(this._tangent)
        .addScaledVector(this._radialOut, ESCAPE_RADIAL_BIAS)
        .normalize();

      // Convert desired world escape direction into ship-local coordinates (+X right, +Y up, -Z fwd)
      this._invQuat.copy(flight.bodyQuaternion).invert();
      this._localEscape.copy(this._escapeDir).applyQuaternion(this._invQuat);

      // If the escape vector is nearly behind us, force a crisp pitch-up pull rather than stalling
      const pitchHint =
        this._localEscape.z > 0.25 && Math.abs(this._localEscape.y) < 0.25 ? 1.0 : this._localEscape.y;

      const steerX = THREE.MathUtils.clamp(this._localEscape.x * STEER_GAIN, -1, 1);
      const steerY = THREE.MathUtils.clamp(pitchHint * STEER_GAIN, -1, 1);

      // Override ramps smoothly from 0.65 at outer edge to full 1.0 near the atmospheric floor
      const depthFrac = THREE.MathUtils.clamp(1 - bestAlt / Math.max(bestTriggerAlt, 1), 0, 1);
      const strength = THREE.MathUtils.clamp(0.65 + depthFrac * 0.35, 0.65, 1.0);

      s.active = true;
      s.strength = strength;
      s.bodyId = bodyId;
      s.bodyName = threat.spec?.name || (threat.spec?.type === 'moon' ? 'Moon' : 'Planet');
      s.steerX = steerX;
      s.steerY = steerY;
      s.altitude = Math.max(0, bestAlt);
      return s;
    }

    // No active threat: let brief hold timer finish smoothly if we just pulled out
    if (this._active && this._holdTimer > 0) {
      this._holdTimer = Math.max(0, this._holdTimer - dt);
      s.active = true;
      s.strength = 0; // Pilot already has full control while alert fades smoothly
      s.steerX = 0;
      s.steerY = 0;
      return s;
    }

    this.reset();
    return s;
  }
}
