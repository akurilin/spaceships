import * as THREE from 'three';
import { StreakTunnel } from './streakTunnel.js';

/*
 * Hyperspeed — hold Shift for in-system travel at HYPERSPEED_MULTIPLIER × the ship's top speed.
 *
 *   Shift down          charge full            Shift up             spool empty
 *       │                    │                     │                     │
 *   IDLE ──► CHARGING ───────┴──► ENGAGED ─────────┴──► RELEASING ───────┴──► IDLE
 *              │  (streaks gather,     (speed ramps up        (speed eases back down;
 *              │   FOV inhales,         over SPOOL_TIME)       W held → lands at full
 *              │   whine rises)                                regular speed)
 *              └── Shift released early → IDLE (charge fizzles out)
 *
 * Tuning lives in the exported constants below — change one number and the speed curve,
 * VFX, camera, and audio all follow.
 *
 * Moving reference frame: the hyperspeed push is applied straight to flight.position (like
 * warp-in), NOT to flight.velocity. The regular flight model, collisions and shield bounces
 * keep working at normal speeds, and main.js shifts the camera and engine trails by the same
 * per-frame `delta` so they ride along instead of lagging thousands of units behind.
 */

export const HYPERSPEED_MULTIPLIER = 20; // Top speed = this × the ship's regular top speed (boostSpeed)
export const HYPERSPEED_CHARGE_TIME = 1.2; // Seconds Shift must be held before the drive engages
export const HYPERSPEED_SPOOL_TIME = 1.0; // Seconds from engage to full hyperspeed
export const HYPERSPEED_DROP_TIME = 1.2; // Seconds from release back to regular speed
// Approach governor: closing speed toward any planet/moon surface is capped at
// distance / APPROACH_TIME, so you glide in and arrive near it instead of overshooting or
// slamming into a solid atmosphere. e.g. 600u from the surface → at most 1000 u/s closing.
export const HYPERSPEED_APPROACH_TIME = 0.6;
const SOLID_SURFACE_MARGIN = 40; // Extra clearance kept above collidable atmosphere floors
// Non-solid planets/moons: hyperspeed parks you this fraction of the radius above the surface,
// e.g. radius 255 → arrive ~90u out with the whole planet framed. Solid planets skip this so
// low-orbit maps (Aurelia) still allow hyperspeed along the horizon.
const ARRIVAL_STANDOFF_FRACTION = 0.35;
const CHARGE_DECAY_RATE = 3.0; // 1/s — how fast an aborted charge fizzles out (~0.33s)

// VFX & camera strength at full charge / full speed
const STREAK_COUNT = 150;
const STREAK_SEED = 4242;
const CHARGE_RUSH_SPEED = 40.0; // Streak slide speed while charging (local u/s)
const CRUISE_RUSH_SPEED = 320.0; // Streak slide speed at full hyperspeed
const CHARGE_FOV_PULL = 5.0; // Degrees the FOV narrows ("inhales") while charging
const PEAK_FOV_KICK = 24.0; // Degrees of extra FOV at full hyperspeed
const CAMERA_PULLBACK = 3.5; // Extra chase distance at full hyperspeed
const CHARGE_SHAKE = 0.14; // Camera tremor at full charge
const CRUISE_SHAKE = 0.05; // Residual rumble while cruising
const FOV_SETTLE_RATE = 5.0; // 1/s camera FOV easing while hyperspeed is active

export const HYPERSPEED_PHASE = Object.freeze({
  IDLE: 'idle',
  CHARGING: 'charging',
  ENGAGED: 'engaged',
  RELEASING: 'releasing'
});
const P = HYPERSPEED_PHASE;

export class HyperspeedDrive {
  constructor(scene) {
    this.phase = P.IDLE;
    this.charge = 0; // 0..1 charge-up progress
    this.spool = 0; // 0..1 linear drive spool; speed fraction = spool³
    this.travel = 0; // accumulated streak slide distance

    this.root = new THREE.Group();
    this.root.name = 'HyperspeedVFX';
    this.root.visible = false;
    scene.add(this.root);
    this.streakTunnel = new StreakTunnel(this.root, { count: STREAK_COUNT, seed: STREAK_SEED });

    this.accentColor = new THREE.Color(0x9be6ff);
    this._forward = new THREE.Vector3();
    this._toBody = new THREE.Vector3();
    this._quat = new THREE.Quaternion();
    this._negZ = new THREE.Vector3(0, 0, -1);

    // Reused every frame (read by main.js / cameraRig.js)
    this.state = {
      active: false,
      phase: P.IDLE,
      charge: 0,
      level: 0, // 0..1 actual hyperspeed (governor included), cube-root scale like spool
      extraSpeed: 0,
      fovKick: 0,
      shake: 0,
      pullBack: 0,
      fovSettleRate: FOV_SETTLE_RATE,
      throttleBoost: 0,
      delta: new THREE.Vector3(), // world displacement applied to the ship this frame
      // One-frame transition flags (for audio / HUD)
      events: { chargeStarted: false, chargeCancelled: false, engaged: false, released: false }
    };
  }

  /** Tint streaks to match the sector (and lightly the ship), same blend as warp-in. */
  setAccent(sectorHex = '#54bcd1', shipHex = null) {
    this.accentColor.set(sectorHex || '#54bcd1');
    if (shipHex) this.accentColor.lerp(new THREE.Color(shipHex), 0.35);
    this.accentColor.lerp(new THREE.Color(0xfff2d6), 0.25);
    this.streakTunnel.setEdgeColor(this.accentColor);
  }

  reset() {
    this.phase = P.IDLE;
    this.charge = 0;
    this.spool = 0;
    this.root.visible = false;
    const s = this.state;
    s.active = false;
    s.phase = P.IDLE;
    s.charge = 0;
    s.level = 0;
    s.extraSpeed = 0;
    s.fovKick = 0;
    s.shake = 0;
    s.pullBack = 0;
    s.throttleBoost = 0;
    s.delta.set(0, 0, 0);
  }

  /**
   * @param held           Shift is down
   * @param throttleInput  current W/S axis (+1 = W) — decides how we drop out
   * @param blocked        hyperspeed unavailable (e.g. during warp-in arrival)
   * @param flight         FlightController (position is advanced directly)
   * @param bodies         environment.celestials, for the approach governor
   */
  update(dt, { held, throttleInput = 0, blocked = false, flight, bodies = [] }) {
    const s = this.state;
    const ev = s.events;
    ev.chargeStarted = ev.chargeCancelled = ev.engaged = ev.released = false;
    const wants = held && !blocked;

    // 1. Phase transitions
    switch (this.phase) {
      case P.IDLE:
        if (wants) {
          this.phase = P.CHARGING;
          ev.chargeStarted = true;
        }
        break;
      case P.CHARGING:
        if (!wants) {
          this.phase = P.IDLE;
          ev.chargeCancelled = true;
        } else if (this.charge >= 1) {
          this.phase = P.ENGAGED;
          ev.engaged = true;
        }
        break;
      case P.ENGAGED:
        if (!wants) {
          this.phase = P.RELEASING;
          ev.released = true;
          // Holding W on release → come out at full regular speed; otherwise ease back to
          // whatever the throttle lever was already set to
          if (throttleInput > 0) flight.engageFullThrottle();
        }
        break;
      case P.RELEASING:
        if (wants) {
          // Drive is still hot — re-engage without another charge-up
          this.phase = P.ENGAGED;
          ev.engaged = true;
        } else if (this.spool <= 0) {
          this.phase = P.IDLE;
        }
        break;
    }

    // 2. Integrate charge & spool
    if (this.phase === P.CHARGING) this.charge = Math.min(1, this.charge + dt / HYPERSPEED_CHARGE_TIME);
    else if (this.phase === P.ENGAGED) this.charge = 1;
    else this.charge = Math.max(0, this.charge - dt * CHARGE_DECAY_RATE);

    if (this.phase === P.ENGAGED) this.spool = Math.min(1, this.spool + dt / HYPERSPEED_SPOOL_TIME);
    else if (this.phase === P.RELEASING) this.spool = Math.max(0, this.spool - dt / HYPERSPEED_DROP_TIME);

    // 3. Speed: cubic spool curve feels like a building surge going in and a firm brake coming out
    flight.getForward(this._forward);
    const maxExtra = (HYPERSPEED_MULTIPLIER - 1) * flight.config.boostSpeed;
    let extra = maxExtra * this.spool * this.spool * this.spool;
    if (extra > 0) extra = Math.min(extra, this._approachCap(flight.position, bodies));
    s.extraSpeed = extra;
    s.delta.copy(this._forward).multiplyScalar(extra * dt);
    flight.position.add(s.delta);

    // 4. Camera & plume multipliers. `vfx` tracks the ACTUAL speed (governor included), on
    // the same 0..1 scale as spool, so the visuals calm down as you glide in to a planet.
    const vfx = maxExtra > 0 ? Math.cbrt(extra / maxExtra) : 0;
    const chargeOnly = this.charge * (1 - vfx);
    s.active = this.phase !== P.IDLE || this.charge > 0;
    s.phase = this.phase;
    s.charge = this.charge;
    s.level = vfx;
    s.fovKick = -CHARGE_FOV_PULL * chargeOnly + PEAK_FOV_KICK * vfx;
    s.shake = CHARGE_SHAKE * chargeOnly * this.charge + CRUISE_SHAKE * vfx;
    s.pullBack = CAMERA_PULLBACK * vfx;
    s.throttleBoost = Math.max(this.charge, vfx);

    // 5. Streak tunnel: faint short motes gathering while charging → long bright rush at speed
    this.root.visible = s.active;
    if (s.active) {
      this.travel += dt * (CHARGE_RUSH_SPEED * this.charge + CRUISE_RUSH_SPEED * vfx);
      this._quat.setFromUnitVectors(this._negZ, this._forward);
      this.streakTunnel.update(flight.position, this._quat, {
        travel: this.travel,
        lengthScale: 1.5 + 6.0 * this.charge + 70.0 * vfx,
        widthScale: 0.6 + 0.5 * vfx,
        opacity: 0.35 * chargeOnly * this.charge + 0.85 * Math.sqrt(vfx)
      });
    }

    return s;
  }

  /**
   * Max hyperspeed (u/s) allowed so the closing speed toward each body's surface stays under
   * distance / APPROACH_TIME. Parallax bodies only close at (1 − parallax) of ship speed,
   * so their cap is proportionally looser. Flying tangentially or away is never limited.
   */
  _approachCap(pos, bodies) {
    let cap = Infinity;
    for (let i = 0; i < bodies.length; i++) {
      const c = bodies[i];
      this._toBody.subVectors(c.group.position, pos);
      const dist = this._toBody.length();
      if (dist < 1e-3) continue;
      let surfaceDist;
      if (c.collidable) {
        surfaceDist = Math.max(0, dist - c.floorRadius - SOLID_SURFACE_MARGIN);
      } else {
        if (dist <= c.radius) continue; // inside a non-solid visual body — let the pilot punch out
        surfaceDist = Math.max(0, dist - c.radius * (1 + ARRIVAL_STANDOFF_FRACTION));
      }
      const closing = (this._forward.dot(this._toBody) / dist) * (1 - c.parallax);
      if (closing <= 0) continue;
      cap = Math.min(cap, surfaceDist / (HYPERSPEED_APPROACH_TIME * closing));
    }
    return cap;
  }
}
