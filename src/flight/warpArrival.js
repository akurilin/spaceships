import * as THREE from 'three';

const WARP_DURATION = 0.68; // Crisp ~0.68s hyperspace emergence
const WARP_EXTRA_DIST = 148; // Total relativistic deceleration distance covered behind spawn
const STREAK_COUNT = 120;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Self-contained 3D Warp-In Arrival VFX & C²-smooth relativistic deceleration controller.
 * Triggers whenever the player enters a map or jumps sectors so arrival feels like
 * punching out of FTL / warp drive straight into the planetary system.
 */
export class WarpArrivalEffect {
  constructor(scene) {
    this.scene = scene;
    this.active = false;
    this.elapsed = 0;
    this.duration = WARP_DURATION;

    this.forward = new THREE.Vector3(0, 0, -1);
    this.originPos = new THREE.Vector3();
    this.accentColor = new THREE.Color(0x9be6ff);

    this.root = new THREE.Group();
    this.root.name = 'WarpArrivalVFX';
    this.root.visible = false;
    this.scene.add(this.root);

    this._dummy = new THREE.Object3D();
    this._quat = new THREE.Quaternion();
    this._zAxis = new THREE.Vector3(0, 0, -1);

    this._buildStreaks();
    this._buildApertureRing();
  }

  _buildStreaks() {
    // Elongated additive star-streak tunnel rushing past the ship during warp exit
    const geo = new THREE.PlaneGeometry(0.16, 1.0);
    geo.rotateX(Math.PI / 2); // Align length along Z axis

    this.streakMat = new THREE.ShaderMaterial({
      uniforms: {
        uColorCore: { value: new THREE.Color(0xfff5de) },
        uColorEdge: { value: new THREE.Color(0x6cd8ff) },
        uOpacity: { value: 0.0 }
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          vec4 mvPos = vec4(position, 1.0);
          #ifdef USE_INSTANCING
            mvPos = instanceMatrix * mvPos;
          #endif
          gl_Position = projectionMatrix * modelViewMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        precision mediump float;
        varying vec2 vUv;
        uniform vec3 uColorCore;
        uniform vec3 uColorEdge;
        uniform float uOpacity;
        void main() {
          // Soft tapered laser-line profile along both length (vUv.y) and width (vUv.x)
          float across = 1.0 - abs(vUv.x * 2.0 - 1.0);
          float along = sin(vUv.y * 3.14159265);
          float core = pow(max(across, 0.0), 1.8) * pow(max(along, 0.0), 0.75);
          vec3 col = mix(uColorEdge, uColorCore, pow(max(across, 0.0), 2.5));
          gl_FragColor = vec4(col * 1.45, core * uOpacity);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false
    });

    this.streakMesh = new THREE.InstancedMesh(geo, this.streakMat, STREAK_COUNT);
    this.streakMesh.frustumCulled = false;
    this.streakGroup = new THREE.Group();
    this.streakGroup.add(this.streakMesh);
    this.root.add(this.streakGroup);

    const rng = mulberry32(7717);
    this.streaks = [];
    for (let i = 0; i < STREAK_COUNT; i++) {
      const angle = rng() * Math.PI * 2;
      const radius = 6.5 + Math.pow(rng(), 0.75) * 38.0;
      this.streaks.push({
        angle,
        radius,
        zBase: (rng() - 0.5) * 145 - 24,
        speedMult: 0.75 + rng() * 0.75,
        lenMult: 0.65 + rng() * 0.95,
        widthMult: 0.7 + rng() * 1.1
      });
    }
  }

  _buildApertureRing() {
    // Luminous shockwave & radial warp-exit burst anchored behind the ship's emergence point
    const geo = new THREE.PlaneGeometry(110, 110);
    this.apertureMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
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

          // Expanding shockwave halo
          float ringR = mix(0.14, 0.88, pow(uProgress, 0.55));
          float ringWidth = mix(0.16, 0.05, uProgress);
          float ring = exp(-pow((r - ringR) / max(ringWidth, 0.01), 2.0));

          // Collapsing central warp-aperture flash right at t = 0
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
   * Pulls the ship back along `-forward` by WARP_EXTRA_DIST so its rapid deceleration
   * delivers it cleanly to the exact curated map spawn vantage!
   */
  trigger(flight, accentHex = '#54bcd1', shipAccentHex = null) {
    this.active = true;
    this.elapsed = 0;
    this.duration = WARP_DURATION;

    flight.getForward(this.forward).normalize();
    this._quat.setFromUnitVectors(this._zAxis, this.forward);

    // Blend sector accent toward bright bone/ivory so warp energy harmonizes with every gothic map
    this.accentColor.set(accentHex || '#54bcd1');
    if (shipAccentHex) {
      this.accentColor.lerp(new THREE.Color(shipAccentHex), 0.35);
    }
    this.accentColor.lerp(new THREE.Color(0xfff2d6), 0.25);

    this.streakMat.uniforms.uColorEdge.value.copy(this.accentColor);
    this.apertureMat.uniforms.uColorOuter.value.copy(this.accentColor);

    // Place emergence shockwave behind the final spawn point
    this.originPos.copy(flight.position).addScaledVector(this.forward, -WARP_EXTRA_DIST * 0.85);
    this.apertureMesh.position.copy(this.originPos);
    this.apertureMesh.quaternion.copy(this._quat);

    // Pull ship back behind spawn so deceleration lands it right on the map's spawn vantage
    flight.position.addScaledVector(this.forward, -WARP_EXTRA_DIST);

    this.root.visible = true;
    this._updateVisuals(0, flight.position);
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
   * Advances the warp-in sequence by `dt`, returning current frame multipliers for
   * flight motion, ship stretch, camera FOV kick, HUD speed readout, and thruster overdrive.
   */
  update(dt, flight, shipGroup = null) {
    if (!this.active) {
      return {
        active: false,
        extraSpeed: 0,
        fovKick: 0,
        shake: 0,
        throttleBoost: 0,
        inputScale: 1.0
      };
    }

    this.elapsed += dt;
    const t = Math.min(1, this.elapsed / this.duration);
    const inv = 1 - t;

    // C²-continuous cubic deceleration velocity: integral over [0, D] equals WARP_EXTRA_DIST exactly!
    const vPeak = (4.0 * WARP_EXTRA_DIST) / this.duration;
    const extraSpeed = vPeak * inv * inv * inv;

    if (flight && extraSpeed > 0.01) {
      flight.position.addScaledVector(this.forward, extraSpeed * dt);
    }

    // Subtle relativistic longitudinal stretch of the spacecraft snapping back to (1,1,1)
    if (shipGroup) {
      const stretch = Math.pow(inv, 2.4);
      const xy = 1.0 - stretch * 0.14;
      const z = 1.0 + stretch * 1.45;
      shipGroup.scale.set(xy, xy, z);
    }

    this._updateVisuals(t, flight ? flight.position : this.originPos);

    if (t >= 1) {
      this.reset(shipGroup);
      return {
        active: false,
        extraSpeed: 0,
        fovKick: 0,
        shake: 0,
        throttleBoost: 0,
        inputScale: 1.0
      };
    }

    return {
      active: true,
      extraSpeed,
      fovKick: 34.0 * Math.pow(inv, 1.9),
      shake: 0.42 * Math.pow(inv, 1.6),
      throttleBoost: Math.pow(inv, 1.15),
      // Gently blend player steering in after the initial snap so emergence stays dramatic & centered
      inputScale: THREE.MathUtils.smoothstep(t, 0.25, 0.72)
    };
  }

  _updateVisuals(t, shipPos) {
    const inv = 1 - t;

    // Orient & center star-streak tunnel around the ship
    this.streakGroup.position.copy(shipPos);
    this.streakGroup.quaternion.copy(this._quat);

    // Streaks start long & brilliant, then contract rapidly back to pinpoint light as we drop to sublight
    const streakLenScale = 4.0 + Math.pow(inv, 1.6) * 56.0;
    const rushShift = t * 145.0;
    this.streakMat.uniforms.uOpacity.value = Math.pow(inv, 1.15) * 0.92;

    for (let i = 0; i < STREAK_COUNT; i++) {
      const s = this.streaks[i];
      // Push streaks backward past the camera (+Z in local frame since forward is -Z)
      let z = s.zBase + rushShift * s.speedMult;
      if (z > 65) z -= 145;

      const x = Math.cos(s.angle) * s.radius;
      const y = Math.sin(s.angle) * s.radius;
      this._dummy.position.set(x, y, z);
      // Orient plane outward from center axis so every radial streak faces the camera cleanly!
      this._dummy.rotation.set(0, 0, s.angle + Math.PI * 0.5);
      this._dummy.scale.set(s.widthMult * (0.7 + inv * 0.6), 1.0, streakLenScale * s.lenMult);
      this._dummy.updateMatrix();
      this.streakMesh.setMatrixAt(i, this._dummy.matrix);
    }
    this.streakMesh.instanceMatrix.needsUpdate = true;

    this.apertureMat.uniforms.uProgress.value = t;
  }
}
