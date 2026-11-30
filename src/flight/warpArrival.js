import * as THREE from 'three';
import { StreakTunnel } from './streakTunnel.js';

// Single source of truth for warp-in tuning. Durations drive *timing*; the peak values below drive
// *strength* at t = 0. main.js / cameraRig.js / soundEngine.js / settings.js import these instead of
// copying numbers, so retuning here can't desync the first frame from the rest of the sequence.
export const DEFAULT_WARP_DURATION = 1.5; // Seconds — all VFX, motion, camera & audio scale from this
export const WARP_MIN_DURATION = 0.02; // Seconds — at or below this, warp-in is treated as disabled
export const WARP_MAX_DURATION = 5.0; // Seconds — upper clamp for URL / setter / audio

const WARP_PEAK_SQUASH_XY = 0.14; // Ship narrows by 14% at peak stretch
const WARP_PEAK_STRETCH_Z = 1.45; // Ship lengthens by 145% at peak stretch
// Ship scale on the very first frame of the warp (stretch = 1), e.g. (0.86, 0.86, 2.45)
export const WARP_START_SCALE_XY = 1.0 - WARP_PEAK_SQUASH_XY;
export const WARP_START_SCALE_Z = 1.0 + WARP_PEAK_STRETCH_Z;

export const WARP_PEAK_FOV_KICK = 34.0; // Degrees of extra FOV at t = 0, easing to 0
export const WARP_CAMERA_PULLBACK = 6.5; // Extra chase distance at t = 0, scaled by throttleBoost

const WARP_DIST_PER_SEC = 215; // Keeps peak emergence velocity (~860 u/s) consistent across any duration
const STREAK_COUNT = 128;
const STREAK_SEED = 7717;
const WARP_STREAK_RUSH_SPEED = 225.0; // Local units/s the streak field slides backward

// Frame multipliers returned whenever no warp is running
const IDLE_WARP_STATE = Object.freeze({
  active: false,
  progress: 1,
  extraSpeed: 0,
  fovKick: 0,
  fovSettleRate: 4.5,
  shake: 0,
  throttleBoost: 0,
  inputScale: 1.0,
  skipCollision: false
});

/**
 * Self-contained 3D Warp-In Arrival VFX & C²-smooth relativistic deceleration controller.
 * Every visual, trajectory, camera, and timing curve is normalized to `this.duration`, so
 * changing `duration` automatically stretches or compresses the entire arrival sequence.
 */
export class WarpArrivalEffect {
  constructor(scene, { duration = DEFAULT_WARP_DURATION } = {}) {
    this.scene = scene;
    this.active = false;
    this.elapsed = 0;
    this.duration = Math.max(0, duration);
    this.extraDist = this.duration * WARP_DIST_PER_SEC;

    this.forward = new THREE.Vector3(0, 0, -1);
    this.originPos = new THREE.Vector3();
    this.accentColor = new THREE.Color(0x9be6ff);

    this.root = new THREE.Group();
    this.root.name = 'WarpArrivalVFX';
    this.root.visible = false;
    this.scene.add(this.root);

    this._quat = new THREE.Quaternion();
    this._zAxis = new THREE.Vector3(0, 0, -1);

    this._buildStreaks();
    this._buildApertureRing();
  }

  setDuration(seconds) {
    this.duration = THREE.MathUtils.clamp(Number(seconds) || 0, 0, WARP_MAX_DURATION);
    this.extraDist = this.duration * WARP_DIST_PER_SEC;
  }

  _buildStreaks() {
    // Elongated additive star-streak tunnel rushing past the ship during warp exit
    this.streakTunnel = new StreakTunnel(this.root, { count: STREAK_COUNT, seed: STREAK_SEED });
  }

  _buildApertureRing() {
    // Luminous shockwave & radial warp-exit burst anchored behind the ship's emergence point
    const geo = new THREE.PlaneGeometry(130, 130);
    this.apertureMat = new THREE.ShaderMaterial({
      uniforms: {
        uProgress: { value: 0 },
        uColorInner: { value: new THREE.Color(0xfff4d8) },
        uColorOuter: { value: new THREE.Color(0x6ad6ff) }
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision mediump float;
        varying vec2 vUv;
        uniform float uProgress;
        uniform vec3 uColorInner;
        uniform vec3 uColorOuter;

        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          float r = length(p);
          if (r > 1.0) discard;

          float ang = atan(p.y, p.x);
          float rays = 0.68 + 0.32 * sin(ang * 14.0 + uProgress * 6.0) * cos(ang * 9.0 - uProgress * 4.0);

          // Expanding shockwave halo normalized to progress 0..1
          float ringR = mix(0.14, 0.90, pow(uProgress, 0.55));
          float ringWidth = mix(0.16, 0.045, uProgress);
          float ring = exp(-pow((r - ringR) / max(ringWidth, 0.01), 2.0));

          // Collapsing central warp-aperture flash during initial emergence
          float flashFade = pow(max(1.0 - uProgress * 2.1, 0.0), 2.0);
          float core = exp(-r * r * 18.0) * flashFade;

          float fadeOut = pow(max(1.0 - uProgress, 0.0), 1.45);
          float intensity = (ring * rays * 0.95 + core * 1.65) * fadeOut * (1.0 - smoothstep(0.85, 1.0, r));
          vec3 col = mix(uColorOuter, uColorInner, clamp(core * 1.4 + ring * 0.5, 0.0, 1.0));
          gl_FragColor = vec4(col * 1.4, clamp(intensity, 0.0, 1.0));
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false
    });

    this.apertureMesh = new THREE.Mesh(geo, this.apertureMat);
    this.apertureMesh.frustumCulled = false;
    this.root.add(this.apertureMesh);
  }

  /**
   * Starts a fresh warp-in arrival ending smoothly at `flight.position`.
   * Pass `duration` (seconds) to override the configured duration; all VFX, deceleration,
   * camera FOV, and stretch curves adapt proportionally.
   */
  trigger(flight, accentHex = '#54bcd1', shipAccentHex = null, { duration = null } = {}) {
    if (duration != null) {
      this.setDuration(duration);
    }
    if (this.duration <= WARP_MIN_DURATION) {
      this.reset();
      return false;
    }

    this.active = true;
    this.elapsed = 0;
    this.extraDist = this.duration * WARP_DIST_PER_SEC;

    flight.getForward(this.forward).normalize();
    this._quat.setFromUnitVectors(this._zAxis, this.forward);

    // Blend sector accent toward bright bone/ivory so warp energy harmonizes with every gothic map
    this.accentColor.set(accentHex || '#54bcd1');
    if (shipAccentHex) {
      this.accentColor.lerp(new THREE.Color(shipAccentHex), 0.35);
    }
    this.accentColor.lerp(new THREE.Color(0xfff2d6), 0.25);

    this.streakTunnel.setEdgeColor(this.accentColor);
    this.apertureMat.uniforms.uColorOuter.value.copy(this.accentColor);

    // Place emergence shockwave behind the final spawn point
    this.originPos.copy(flight.position).addScaledVector(this.forward, -this.extraDist * 0.85);
    this.apertureMesh.position.copy(this.originPos);
    this.apertureMesh.quaternion.copy(this._quat);

    // Pull ship back behind spawn so deceleration lands it right on the map's spawn vantage
    flight.position.addScaledVector(this.forward, -this.extraDist);

    this.root.visible = true;
    this._updateVisuals(0, flight.position);
    return true;
  }

  reset(shipGroup = null) {
    this.active = false;
    this.elapsed = this.duration;
    this.root.visible = false;
    if (shipGroup) {
      shipGroup.scale.set(1, 1, 1);
    }
  }

  /**
   * Advances the warp-in sequence by `dt`, returning normalized frame multipliers for
   * flight motion, ship stretch, camera FOV kick & settle rate, HUD speed readout, and thruster overdrive.
   */
  update(dt, flight, shipGroup = null) {
    if (!this.active || this.duration <= WARP_MIN_DURATION) {
      return IDLE_WARP_STATE;
    }

    this.elapsed += dt;
    const t = Math.min(1, this.elapsed / this.duration);
    const inv = 1 - t;

    // C²-continuous cubic deceleration velocity: integral over [0, duration] equals this.extraDist exactly!
    const vPeak = (4.0 * this.extraDist) / this.duration;
    const extraSpeed = vPeak * inv * inv * inv;

    if (flight && extraSpeed > 0.01) {
      flight.position.addScaledVector(this.forward, extraSpeed * dt);
    }

    // Subtle relativistic longitudinal stretch of the spacecraft snapping back to (1,1,1)
    if (shipGroup) {
      const stretch = Math.pow(inv, 2.2);
      const xy = 1.0 - stretch * WARP_PEAK_SQUASH_XY;
      const z = 1.0 + stretch * WARP_PEAK_STRETCH_Z;
      shipGroup.scale.set(xy, xy, z);
    }

    this._updateVisuals(t, flight ? flight.position : this.originPos);

    if (t >= 1) {
      this.reset(shipGroup);
      return IDLE_WARP_STATE;
    }

    return {
      active: true,
      progress: t,
      extraSpeed,
      fovKick: WARP_PEAK_FOV_KICK * Math.pow(inv, 1.85),
      fovSettleRate: THREE.MathUtils.clamp(6.4 / this.duration, 3.2, 14.0),
      shake: 0.42 * Math.pow(inv, 1.6),
      throttleBoost: Math.pow(inv, 1.15),
      // Gently blend player steering in over the middle of the warp so emergence stays dramatic & centered
      inputScale: THREE.MathUtils.smoothstep(t, 0.28, 0.76),
      skipCollision: t < 0.55
    };
  }

  _updateVisuals(t, shipPos) {
    const inv = 1 - t;

    // Streaks stay fast and wrap seamlessly over any duration, contracting into pinpoint light as t -> 1
    this.streakTunnel.update(shipPos, this._quat, {
      travel: this.elapsed * WARP_STREAK_RUSH_SPEED,
      lengthScale: 4.0 + Math.pow(inv, 1.55) * 62.0,
      widthScale: 0.7 + inv * 0.6,
      opacity: Math.pow(inv, 1.1) * 0.92
    });

    this.apertureMat.uniforms.uProgress.value = t;
  }
}
