import * as THREE from 'three';
import { StreakTunnel } from './streakTunnel.js';
import { CruiseTunnel } from './cruiseTunnel.js';
import { SPEED_OF_LIGHT_UPS } from '../config/units.js';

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
 * Gravity-well speed (real-scale planets): top hyperspeed is proportional to the distance to
 * the nearest body's surface, like a supercruise drive.
 *
 *   speed cap = max(BASE, WELL_RATE × distance to nearest surface), ≤ MAX
 *
 *   3,900 km above Aurelia  → ~3,500 km/s (one lap of the ice giant ≈ 1 minute)
 *   halfway to Vespera      → ~0.3 c      (≈ 17 s door to door)
 *   deep space between planets → capped at MAX (0.62 AU to Thalassa ≈ 25 s)
 *
 * Because speed ∝ distance, leaving a planet accelerates exponentially and arriving decays
 * exponentially, so the trip time grows only with log(distance).
 *
 * Moving reference frame: the hyperspeed push is applied straight to flight.position (like
 * warp-in), NOT to flight.velocity. The regular flight model, collisions and shield bounces
 * keep working at normal speeds, and main.js shifts the camera and engine trails by the same
 * per-frame `delta` so they ride along instead of lagging thousands of units behind.
 */

export const HYPERSPEED_MULTIPLIER = 20; // Minimum top speed = this × boostSpeed (e.g. ~2 km/s), even skimming a surface
// Top speed per unit of distance to the nearest surface (1/s). Higher = faster trips & laps.
export const HYPERSPEED_WELL_RATE = 1.0;
// Absolute ceiling so a ship pointed at empty space doesn't accelerate forever
export const HYPERSPEED_MAX_SPEED = 50 * SPEED_OF_LIGHT_UPS;
export const HYPERSPEED_CHARGE_TIME = 1.2; // Seconds Shift must be held before the drive engages
export const HYPERSPEED_SPOOL_TIME = 1.0; // Seconds from engage to full hyperspeed
export const HYPERSPEED_DROP_TIME = 1.2; // Seconds from release back to regular speed
// Approach governor: closing speed toward any planet/moon surface is capped at
// distance / APPROACH_TIME, so you glide in and arrive near it instead of overshooting or
// slamming into a solid atmosphere. e.g. 600u from the surface → at most 1000 u/s closing.
export const HYPERSPEED_APPROACH_TIME = 0.6;
const SOLID_SURFACE_MARGIN = 40; // Extra clearance kept above collidable atmosphere floors
// Non-solid bodies: hyperspeed parks you this fraction of the radius above the surface
const ARRIVAL_STANDOFF_FRACTION = 0.35;
// forward·(direction to nearest body) above this counts as "heading for it" (≈ within 60°)
const CLOSING_DOT_THRESHOLD = 0.5;
const CHARGE_DECAY_RATE = 3.0; // 1/s — how fast an aborted charge fizzles out (~0.33s)

// VFX & camera strength at full charge / full speed
const STREAK_COUNT = 150;
const STREAK_SEED = 4242;
const CHARGE_RUSH_SPEED = 40.0; // Streak slide speed while charging (local u/s)
const CRUISE_RUSH_SPEED = 320.0; // Streak slide speed at full hyperspeed
const CHARGE_FOV_PULL = 5.0; // Degrees the FOV narrows ("inhales") while charging
// Warp framing = the old full-throttle framing (flight itself no longer zooms out with speed):
// +13° FOV here; the matching chase distance is applied by cameraRig.js from `level`
const PEAK_FOV_KICK = 13.0; // Degrees of extra FOV at full hyperspeed
const CHARGE_SHAKE = 0.14; // Camera tremor at full charge
const CRUISE_SHAKE = 0.05; // Residual rumble while cruising
const FOV_SETTLE_RATE = 5.0; // 1/s camera FOV easing while hyperspeed is active

// Interplanetary cruise tier: extra VFX that build up (log scale) between these speeds (u/s),
// so lapping a planet (~3,500 km/s around Aurelia) stays plain mini-warp while the dash
// between worlds (0.1c+) gets the full hyperspace tunnel. e.g. 5,000 km/s → 0, 0.15c → 1
const CRUISE_VFX_START_SPEED = 500_000;
const CRUISE_VFX_FULL_SPEED = 0.15 * SPEED_OF_LIGHT_UPS;
// Cruise tier changes VFX & shake only — camera framing stays at the warp framing
const INTERPLANETARY_SHAKE = 0.05;
const CRUISE_STREAK_COUNT = 220;
const CRUISE_STREAK_SEED = 9191;
const CRUISE_RUSH = 900.0; // Outer streak layer slide speed at full cruise
const CRUISE_RUSH_BOOST = 380.0; // Extra slide speed added to the inner streaks at full cruise
const CRUISE_SECONDARY_COLOR = new THREE.Color(0xb48cff); // violet shift vs. regular hyperspeed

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
    // Cruise tier: a wider, denser outer streak layer + the hyperspace tunnel shell
    this.cruiseStreaks = new StreakTunnel(this.root, {
      count: CRUISE_STREAK_COUNT,
      seed: CRUISE_STREAK_SEED,
      innerRadius: 9,
      radialSpread: 60,
      zSpan: 300,
      zWrapOffset: 200
    });
    this.cruiseStreaks.setCoreColor(new THREE.Color(0xffffff));
    this.cruiseTunnel = new CruiseTunnel(this.root);
    this.cruiseTravel = 0;

    this.accentColor = new THREE.Color(0x9be6ff);
    this._forward = new THREE.Vector3();
    this._toBody = new THREE.Vector3();
    this._quat = new THREE.Quaternion();
    this._negZ = new THREE.Vector3(0, 0, -1);
    this._closingOnNearest = false;
    this._wellBodyName = '';
    this._approachBodyName = '';

    // Reused every frame (read by main.js / cameraRig.js)
    this.state = {
      active: false,
      phase: P.IDLE,
      charge: 0,
      level: 0, // 0..1 actual hyperspeed (governor included), cube-root scale like spool
      extraSpeed: 0,
      governed: false, // speed is being held back by a body ahead (approach / arrival)
      governedBodyName: '', // name of the planet/moon whose gravity well is slowing us
      cruise: 0, // 0..1 interplanetary cruise VFX tier (see CRUISE_VFX_*)
      fovKick: 0,
      shake: 0,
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
    const secondary = this.accentColor.clone().lerp(CRUISE_SECONDARY_COLOR, 0.65);
    this.cruiseStreaks.setEdgeColor(secondary);
    this.cruiseTunnel.setColors(this.accentColor, secondary);
  }

  /** Floating-origin rebase: keep every VFX layer riding on the ship (see main.js). */
  shiftFrame(delta) {
    this.streakTunnel.shift(delta);
    this.cruiseStreaks.shift(delta);
    this.cruiseTunnel.shift(delta);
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
    s.governed = false;
    s.governedBodyName = '';
    s.cruise = 0;
    s.fovKick = 0;
    s.shake = 0;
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
    const baseExtra = (HYPERSPEED_MULTIPLIER - 1) * flight.config.boostSpeed;
    const wellExtra = this._wellCap(flight.position, bodies, baseExtra);
    let extra = wellExtra * this.spool * this.spool * this.spool;
    let governed = false;
    let governedBodyName = '';
    if (extra > 0) {
      const cap = this._approachCap(flight.position, bodies);
      if (cap < extra) {
        extra = cap;
        governed = true;
        governedBodyName = this._approachBodyName;
      }
      // Also call it "approach" while the gravity well itself is braking us toward the body ahead
      if (!governed && this._closingOnNearest) {
        governed = true;
        governedBodyName = this._wellBodyName;
      }
    }
    s.extraSpeed = extra;
    s.governed = governed && this.spool > 0.25;
    s.governedBodyName = s.governed ? governedBodyName : '';
    s.delta.copy(this._forward).multiplyScalar(extra * dt);
    flight.position.add(s.delta);

    // 4. Camera & plume multipliers. `vfx` tracks the ACTUAL speed (governor included), on
    // the same 0..1 scale as spool, so the visuals calm down as you glide in to a planet.
    const vfx = baseExtra > 0 ? Math.min(1, Math.cbrt(extra / baseExtra)) : 0;
    const chargeOnly = this.charge * (1 - vfx);
    // Cruise tier on a log scale of actual speed, so it eases in over the long acceleration
    const cruiseT =
      extra > CRUISE_VFX_START_SPEED
        ? Math.log(extra / CRUISE_VFX_START_SPEED) / Math.log(CRUISE_VFX_FULL_SPEED / CRUISE_VFX_START_SPEED)
        : 0;
    const cruise = THREE.MathUtils.smoothstep(cruiseT, 0, 1);
    s.active = this.phase !== P.IDLE || this.charge > 0;
    s.phase = this.phase;
    s.charge = this.charge;
    s.level = vfx;
    s.cruise = cruise;
    s.fovKick = -CHARGE_FOV_PULL * chargeOnly + PEAK_FOV_KICK * vfx;
    s.shake = CHARGE_SHAKE * chargeOnly * this.charge + CRUISE_SHAKE * vfx + INTERPLANETARY_SHAKE * cruise;
    s.throttleBoost = Math.max(this.charge, vfx);

    // 5. Streak tunnel: faint short motes gathering while charging → long bright rush at speed
    this.root.visible = s.active;
    if (s.active) {
      this.travel += dt * (CHARGE_RUSH_SPEED * this.charge + CRUISE_RUSH_SPEED * vfx);
      this._quat.setFromUnitVectors(this._negZ, this._forward);
      this.travel += dt * CRUISE_RUSH_BOOST * cruise;
      this.streakTunnel.update(flight.position, this._quat, {
        travel: this.travel,
        lengthScale: 1.5 + 6.0 * this.charge + 70.0 * vfx + 60.0 * cruise,
        widthScale: 0.6 + 0.5 * vfx + 0.4 * cruise,
        opacity: 0.35 * chargeOnly * this.charge + 0.85 * Math.sqrt(vfx) * (1 - 0.35 * cruise)
      });

      // Cruise layers: hidden (and skipped) until we're truly between worlds
      this.cruiseStreaks.group.visible = cruise > 0.002;
      if (this.cruiseStreaks.group.visible) {
        this.cruiseTravel += dt * CRUISE_RUSH * cruise;
        this.cruiseStreaks.update(flight.position, this._quat, {
          travel: this.cruiseTravel,
          lengthScale: 40.0 + 120.0 * cruise,
          widthScale: 0.8 + 0.8 * cruise,
          opacity: 0.85 * cruise
        });
      }
      this.cruiseTunnel.update(dt, flight.position, this._quat, cruise);
    }

    return s;
  }

  /**
   * Gravity-well top speed: WELL_RATE × distance to the nearest surface, never below the base
   * hyperspeed nor above MAX. Also records whether we're flying toward that nearest body.
   */
  _wellCap(pos, bodies, baseExtra) {
    let nearest = Infinity;
    let nearestBody = null;
    for (let i = 0; i < bodies.length; i++) {
      const c = bodies[i];
      const floor = c.collidable ? c.floorRadius : c.radius;
      const surfaceDist = pos.distanceTo(c.group.position) - floor;
      if (surfaceDist < nearest) {
        nearest = surfaceDist;
        nearestBody = c;
      }
    }
    this._closingOnNearest = false;
    this._wellBodyName = '';
    if (!nearestBody) return baseExtra;
    const rawWellSpeed = HYPERSPEED_WELL_RATE * Math.max(0, nearest);
    this._toBody.subVectors(nearestBody.group.position, pos).normalize();
    // Only report gravity-well braking once the well actually caps speed below max interplanetary cruise
    if (rawWellSpeed < HYPERSPEED_MAX_SPEED && this._forward.dot(this._toBody) > CLOSING_DOT_THRESHOLD) {
      this._closingOnNearest = true;
      this._wellBodyName = nearestBody.spec?.name || (nearestBody.spec?.type === 'moon' ? 'Moon' : 'Planet');
    }
    return THREE.MathUtils.clamp(rawWellSpeed, baseExtra, HYPERSPEED_MAX_SPEED);
  }

  /**
   * Max hyperspeed (u/s) allowed so the closing speed toward each body's surface stays under
   * distance / APPROACH_TIME. Flying tangentially or away is never limited.
   */
  _approachCap(pos, bodies) {
    let cap = Infinity;
    this._approachBodyName = '';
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
      const closing = this._forward.dot(this._toBody) / dist;
      if (closing <= 0) continue;
      const bodyCap = surfaceDist / (HYPERSPEED_APPROACH_TIME * closing);
      if (bodyCap < cap) {
        cap = bodyCap;
        this._approachBodyName = c.spec?.name || (c.spec?.type === 'moon' ? 'Moon' : 'Planet');
      }
    }
    return cap;
  }
}
