import * as THREE from 'three';

// Local-space Z band the streaks wrap through (forward is -Z, camera sits behind at +Z)
const STREAK_Z_SPAN = 160.0;
const STREAK_Z_WRAP_OFFSET = 95.0; // streaks live in [-95, 65]
// Radial placement: inner clear radius around the ship, plus spread outward
const STREAK_INNER_RADIUS = 6.5;
const STREAK_RADIAL_SPREAD = 38.0;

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
 * Cylinder of elongated additive star streaks centered on the ship, rushing backward past
 * the camera. Shared by warp-in arrival and hyperspeed so both read as the same FTL family.
 *
 *            ── ── ──   ── ──
 *        ──  ──    ship ►    ──   ← streaks wrap from +Z back to -Z as `travel` grows
 *            ── ──   ── ── ──
 */
export class StreakTunnel {
  constructor(
    parent,
    {
      count = 128,
      seed = 7717,
      innerRadius = STREAK_INNER_RADIUS,
      radialSpread = STREAK_RADIAL_SPREAD,
      zSpan = STREAK_Z_SPAN,
      zWrapOffset = STREAK_Z_WRAP_OFFSET
    } = {}
  ) {
    this.count = count;
    this.zSpan = zSpan;
    this.zWrapOffset = zWrapOffset;
    this._dummy = new THREE.Object3D();

    const geo = new THREE.PlaneGeometry(0.16, 1.0);
    geo.rotateX(Math.PI / 2); // Align length along Z axis

    this.material = new THREE.ShaderMaterial({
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

    this.mesh = new THREE.InstancedMesh(geo, this.material, count);
    this.mesh.frustumCulled = false;
    this.group = new THREE.Group();
    this.group.add(this.mesh);
    parent.add(this.group);

    const rng = mulberry32(seed);
    this.streaks = [];
    for (let i = 0; i < count; i++) {
      const angle = rng() * Math.PI * 2;
      const radius = innerRadius + Math.pow(rng(), 0.75) * radialSpread;
      this.streaks.push({
        angle,
        radius,
        zBase: (rng() - 0.5) * zSpan - 24,
        speedMult: 0.75 + rng() * 0.75,
        lenMult: 0.65 + rng() * 0.95,
        widthMult: 0.7 + rng() * 1.1
      });
    }
  }

  setEdgeColor(color) {
    this.material.uniforms.uColorEdge.value.copy(color);
  }

  setCoreColor(color) {
    this.material.uniforms.uColorCore.value.copy(color);
  }

  /** Floating-origin rebase support: move with the world so the tunnel stays on the ship. */
  shift(delta) {
    this.group.position.add(delta);
  }

  /**
   * @param shipPos      tunnel center (world)
   * @param quat         orientation mapping local -Z onto the travel direction
   * @param travel       accumulated rush distance; streaks shift backward by travel * speedMult
   * @param lengthScale  streak length multiplier (long = fast)
   * @param widthScale   streak width multiplier
   * @param opacity      overall alpha
   */
  update(shipPos, quat, { travel, lengthScale, widthScale, opacity }) {
    this.group.position.copy(shipPos);
    this.group.quaternion.copy(quat);
    this.material.uniforms.uOpacity.value = opacity;

    const span = this.zSpan;
    const wrapOffset = this.zWrapOffset;
    for (let i = 0; i < this.count; i++) {
      const s = this.streaks[i];
      // Wrap continuously backward past the camera (+Z in local frame since forward is -Z)
      const rawZ = s.zBase + travel * s.speedMult;
      const z = ((((rawZ + wrapOffset) % span) + span) % span) - wrapOffset;

      this._dummy.position.set(Math.cos(s.angle) * s.radius, Math.sin(s.angle) * s.radius, z);
      // Orient plane outward from center axis so every radial streak faces the camera cleanly
      this._dummy.rotation.set(0, 0, s.angle + Math.PI * 0.5);
      this._dummy.scale.set(s.widthMult * widthScale, 1.0, lengthScale * s.lenMult);
      this._dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this._dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
