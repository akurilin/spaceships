import * as THREE from 'three';

const plumeVertexShader = /* glsl */ `
  varying vec2 vUv;
  varying float vViewDot;
  void main() {
    vUv = uv;
    vec3 worldNormal = normalize(mat3(modelMatrix) * normal);
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vec3 viewDir = normalize(cameraPosition - worldPos.xyz);
    vViewDot = abs(dot(worldNormal, viewDir));
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const plumeFragmentShader = /* glsl */ `
  precision mediump float;
  varying vec2 vUv;
  varying float vViewDot;

  uniform float uTime;
  uniform float uThrottle;
  uniform vec3 uCoreColor;
  uniform vec3 uOuterColor;

  void main() {
    // vUv.y = 1 at nozzle base, 0 at tail tip
    float along = clamp(vUv.y, 0.0001, 1.0);
    float flicker = 0.88 + 0.12 * sin(uTime * 38.0 + along * 14.0) * sin(uTime * 23.0 - along * 9.0);
    float fresnel = pow(max(clamp(vViewDot, 0.0, 1.0), 0.0001), 0.75);
    float lengthFade = pow(along, 1.55);
    float baseHot = smoothstep(0.58, 0.98, along);

    vec3 col = mix(uOuterColor, uCoreColor, baseHot * 0.85 + fresnel * 0.25);
    float intensity = lengthFade * fresnel * flicker * (0.65 + uThrottle * 0.95);

    gl_FragColor = vec4(col * 1.65, clamp(intensity, 0.0, 0.95));
  }
`;

/**
 * Creates a volumetric flickering thruster exhaust cone mesh oriented along +Z (out the back of the ship).
 */
export function createThrusterPlume({ radius = 0.42, length = 3.2, coreColor = 0xffffff, outerColor = 0xffe033 }) {
  // Cone tip points along +Z, open wide base at Z = 0
  const geo = new THREE.CylinderGeometry(radius * 0.08, radius, length, 16, 1, true);
  // Rotate so cylinder top (small tip) is at +Z = length, bottom (wide nozzle) at Z = 0
  geo.rotateX(Math.PI / 2);
  geo.translate(0, 0, length * 0.5);

  const uniforms = {
    uTime: { value: Math.random() * 20 },
    uThrottle: { value: 0.6 },
    uCoreColor: { value: new THREE.Color(coreColor) },
    uOuterColor: { value: new THREE.Color(outerColor) }
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: plumeVertexShader,
    fragmentShader: plumeFragmentShader,
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.userData.baseLength = length;
  mesh.userData.uniforms = uniforms;
  return mesh;
}

/**
 * Smooth 3D glowing ribbon contrail following an anchor point in world space.
 * Inspired by the long luminous yellow/cyan/white flight trails in the concept art!
 */
export class EngineRibbonTrail {
  constructor(scene, {
    color = 0xffe44d,
    coreColor = 0xffffff,
    width = 0.42,
    segments = 48
  } = {}) {
    this.scene = scene;
    this.segments = segments;
    this.width = width;
    this.points = [];
    this.headPos = new THREE.Vector3();
    this.initialized = false;

    const vertCount = segments * 2;
    this.positions = new Float32Array(vertCount * 3);
    this.uvs = new Float32Array(vertCount * 2);

    const indices = [];
    for (let i = 0; i < segments; i++) {
      const t = i / (segments - 1);
      this.uvs[i * 4 + 0] = t;
      this.uvs[i * 4 + 1] = 0;
      this.uvs[i * 4 + 2] = t;
      this.uvs[i * 4 + 3] = 1;

      if (i < segments - 1) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(this.uvs, 2));
    this.geometry.setIndex(indices);

    this.uniforms = {
      uColor: { value: new THREE.Color(color) },
      uCoreColor: { value: new THREE.Color(coreColor) },
      uIntensity: { value: 1.0 }
    };

    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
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
        uniform vec3 uColor;
        uniform vec3 uCoreColor;
        uniform float uIntensity;

        void main() {
          // vUv.x = 0 at engine nozzle, 1 at far tail
          float tTail = max(1.0 - vUv.x, 0.0001);
          float along = pow(tTail, 1.75);
          // Smooth across ribbon width
          float across = max(1.0 - abs(vUv.y * 2.0 - 1.0), 0.0001);
          across = pow(clamp(across, 0.0001, 1.0), 1.35);

          float core = smoothstep(0.45, 1.0, across) * pow(tTail, 2.6);
          vec3 col = mix(uColor, uCoreColor, core * 0.78);
          float alpha = along * across * 0.72 * uIntensity;
          gl_FragColor = vec4(col * 1.35, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);

    this._tmpDir = new THREE.Vector3();
    this._tmpToCam = new THREE.Vector3();
    this._tmpSide = new THREE.Vector3();
  }

  reset(worldPos) {
    this.points.length = 0;
    for (let i = 0; i < this.segments; i++) {
      this.points.push(worldPos.clone());
    }
    this.initialized = true;
    this._rebuildGeometry(worldPos);
  }

  update(worldPos, cameraPos, throttle = 0.65, dt = 0.016, driftVelocity = null) {
    if (!this.initialized) {
      this.reset(worldPos);
      return;
    }

    // In hangar showcase mode, softly drift trail points backward so plumes still shimmer gracefully
    if (driftVelocity) {
      for (let i = 1; i < this.points.length; i++) {
        this.points[i].addScaledVector(driftVelocity, dt);
      }
    }

    // Shift points when head moves enough or gently every frame for smooth taper
    const dist = this.points[0].distanceTo(worldPos);
    if (dist > 0.06 || driftVelocity) {
      for (let i = this.segments - 1; i > 0; i--) {
        this.points[i].copy(this.points[i - 1]);
      }
      this.points[0].copy(worldPos);
    }

    this.uniforms.uIntensity.value = 0.55 + throttle * 0.85;
    this._rebuildGeometry(cameraPos, 0.85 + throttle * 0.45);
  }

  _rebuildGeometry(cameraPos, widthScale = 1.0) {
    const posArr = this.positions;
    for (let i = 0; i < this.segments; i++) {
      const p = this.points[i];
      const next = this.points[Math.min(i + 1, this.segments - 1)];
      const prev = this.points[Math.max(i - 1, 0)];

      this._tmpDir.subVectors(prev, next);
      if (this._tmpDir.lengthSq() < 1e-6) {
        this._tmpDir.set(0, 0, -1);
      } else {
        this._tmpDir.normalize();
      }

      this._tmpToCam.subVectors(cameraPos, p).normalize();
      this._tmpSide.crossVectors(this._tmpDir, this._tmpToCam);
      if (this._tmpSide.lengthSq() < 1e-5) {
        this._tmpSide.set(1, 0, 0);
      } else {
        this._tmpSide.normalize();
      }

      const t = i / (this.segments - 1);
      const halfW = this.width * widthScale * (1.0 - t * 0.78) * 0.5;

      const idx = i * 6;
      posArr[idx + 0] = p.x - this._tmpSide.x * halfW;
      posArr[idx + 1] = p.y - this._tmpSide.y * halfW;
      posArr[idx + 2] = p.z - this._tmpSide.z * halfW;
      posArr[idx + 3] = p.x + this._tmpSide.x * halfW;
      posArr[idx + 4] = p.y + this._tmpSide.y * halfW;
      posArr[idx + 5] = p.z + this._tmpSide.z * halfW;
    }
    this.geometry.attributes.position.needsUpdate = true;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }
}
