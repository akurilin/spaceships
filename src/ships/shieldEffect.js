import * as THREE from 'three';

const MAX_HITS = 4;
const HIT_DURATION = 1.25;
const HEX_SCALE = 11.5;

const SHIELD_VERTEX_SHADER = /* glsl */ `
  varying vec3 vLocalNormal;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vLocalNormal = normalize(position);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SHIELD_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  #define MAX_HITS ${MAX_HITS}

  varying vec3 vLocalNormal;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  uniform float uTime;
  uniform float uHexScale;
  uniform float uHitDuration;
  uniform vec3 uHitDirs[MAX_HITS];
  uniform float uHitAges[MAX_HITS];
  uniform float uHitStrengths[MAX_HITS];

  // Fast 2D hash for per-hex-cell energy shimmer
  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  // Returns vec2(edgeDistanceFromCellBorder, cellHash) for a crisp hexagonal lattice
  vec2 hexGrid(vec2 p) {
    const vec2 r = vec2(1.0, 1.7320508);
    const vec2 h = r * 0.5;
    vec2 a = mod(p, r) - h;
    vec2 b = mod(p - h, r) - h;
    vec2 gv = dot(a, a) < dot(b, b) ? a : b;
    vec2 id = p - gv;
    float edgeDist = 0.5 - max(abs(gv.x), dot(abs(gv), normalize(r)));
    return vec2(edgeDist, hash21(floor(id * 2.0 + 0.5)));
  }

  // Triplanar-projected hexagonal grid on the unit sphere (tight blend minimizes seams)
  vec2 sphereHex(vec3 dir, float scale) {
    vec3 w = pow(abs(dir), vec3(12.0));
    w /= (w.x + w.y + w.z + 1e-5);
    vec2 hx = hexGrid(dir.yz * scale);
    vec2 hy = hexGrid(dir.xz * scale);
    vec2 hz = hexGrid(dir.xy * scale);
    return hx * w.x + hy * w.y + hz * w.z;
  }

  // Soft 3D harmonic plasma shimmer
  float energyShimmer(vec3 p, float t) {
    float s1 = sin(p.x * 9.0 + t * 5.2) * cos(p.y * 8.5 - t * 4.1) * sin(p.z * 9.5 + t * 3.7);
    float s2 = sin((p.x - p.z) * 14.0 - t * 7.0) * cos((p.y + p.x) * 13.0 + t * 6.2);
    return 0.5 + 0.32 * s1 + 0.18 * s2;
  }

  void main() {
    vec3 dir = normalize(vLocalNormal);
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);

    // View-angle Fresnel gives a clean volumetric bubble silhouette around the ship
    float ndv = abs(dot(n, v));
    float fresnel = pow(clamp(1.0 - ndv, 0.0, 1.0), 2.25);
    float rimSharp = pow(clamp(1.0 - ndv, 0.0, 1.0), 4.6);

    vec2 hex = sphereHex(dir, uHexScale);
    float hexLine = 1.0 - smoothstep(0.018, 0.068, hex.x);
    float hexCellPulse = 0.55 + 0.45 * sin(uTime * 11.0 + hex.y * 6.28318);
    float shimmer = energyShimmer(dir, uTime);

    float coreEnergy = 0.0;
    float directionalEnergy = 0.0;
    float waveEnergy = 0.0;
    float bubbleEnergy = 0.0;

    for (int i = 0; i < MAX_HITS; i++) {
      float age = uHitAges[i];
      float strength = uHitStrengths[i];
      if (age < 0.0 || age >= uHitDuration || strength <= 0.001) continue;

      float p = clamp(age / uHitDuration, 0.0, 1.0);
      float cosA = clamp(dot(dir, uHitDirs[i]), -0.9999, 0.9999);
      float theta = acos(cosA); // 0 at exact impact point, PI on opposite side

      // 1. Immediate hot flare & directional cap facing the hit object
      float fadeOut = 1.0 - smoothstep(0.55, 1.0, p);
      float core = exp(-theta * theta * 10.5) * exp(-p * 5.0) * fadeOut;
      float dirCap = exp(-theta * theta * 1.55) * exp(-p * 2.4) * fadeOut;

      // 2. Expanding shockwave energy ring sweeping from impact across the full bubble
      float waveFront = age * 5.6;
      float primaryWave = exp(-pow((theta - waveFront) * 5.4, 2.0)) * exp(-p * 2.0) * fadeOut;
      float harmonicWave =
        exp(-pow((theta - (waveFront - 0.52)) * 7.2, 2.0)) *
        smoothstep(0.05, 0.14, age) *
        exp(-p * 2.8) *
        0.55;

      // 3. Full protective bubble contour energized behind the expanding wave front
      float waveReached = smoothstep(waveFront + 0.25, waveFront - 0.35, theta);
      float directionalBias = mix(0.24, 1.0, smoothstep(-0.55, 0.85, cosA));
      float bubbleLife = smoothstep(0.0, 0.04, p) * (1.0 - smoothstep(0.18, 1.0, p));
      float bubble = waveReached * directionalBias * bubbleLife;

      coreEnergy += core * strength;
      directionalEnergy += dirCap * strength;
      waveEnergy += (primaryWave + harmonicWave) * strength;
      bubbleEnergy += bubble * strength;
    }

    float totalSignal = coreEnergy + directionalEnergy + waveEnergy + bubbleEnergy;
    if (totalSignal < 0.002) discard;

    // Rich electric blue HDR palette (stays vividly sapphire/cyan-blue even over bright warm
    // ochre/red nebulae and after the desaturated gothic grade pass)
    vec3 deepBlue = vec3(0.02, 0.22, 1.35);
    vec3 electricBlue = vec3(0.07, 0.56, 1.75);
    vec3 hotCore = vec3(0.38, 0.88, 2.25);

    // Bubble shell (crisp Fresnel contour + subtle translucent force-field veil)
    float shellMask = bubbleEnergy * (0.10 + 0.88 * fresnel + 0.65 * rimSharp);
    // Directional shield plate glow concentrated toward the collided object
    float plateMask = directionalEnergy * (0.38 + 0.62 * fresnel) * (0.80 + 0.30 * shimmer);
    // Hex lattice lights up vividly on the impact hemisphere, shockwave rings, and bubble rim
    float hexGlow =
      hexLine *
      (directionalEnergy * 1.1 + waveEnergy * 1.55 + bubbleEnergy * (0.12 + 0.82 * fresnel)) *
      (0.72 + 0.52 * hexCellPulse);

    // Keep directional impact flare & expanding shockwave at full brilliance even when viewed
    // through the bubble on head-on hits, while gently softening the far ambient shell.
    float shellSide = gl_FrontFacing ? 1.0 : 0.62;
    float impactSide = gl_FrontFacing ? 1.0 : 0.94;

    float wDeep = shellMask * 1.1 * shellSide + plateMask * 0.7 * impactSide;
    float wElec =
      (plateMask * 0.85 + waveEnergy * 1.3 + hexGlow * 1.15) * impactSide +
      bubbleEnergy * rimSharp * 0.85 * shellSide;
    float wHot = (coreEnergy * 1.65 + waveEnergy * hexLine * 0.55) * impactSide;

    // Normalize weighted color so NormalBlending renders pure saturated blue rather than washing white
    float weightSum = wDeep + wElec + wHot + 1e-4;
    vec3 baseCol = (deepBlue * wDeep + electricBlue * wElec + hotCore * wHot) / weightSum;
    float boost = clamp(0.85 + (coreEnergy * 1.05 + waveEnergy * 0.55 + directionalEnergy * 0.35), 0.85, 2.2);
    vec3 col = baseCol * boost;

    float alpha = clamp(
      (shellMask * 0.56 * shellSide) +
        (plateMask * 0.72 + waveEnergy * 0.82 + hexGlow * 0.65 + coreEnergy * 0.95) * impactSide,
      0.0,
      0.92
    );

    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Spherical directional blue energy shield bubble attached to a ship.
 * Activates toward the exact direction of the collided object, sends an expanding
 * hexagonal shockwave ripple across the full bubble around the ship, and casts dynamic
 * electric-blue impact light onto the ship's hull and nearby obstacles.
 */
export class ShipShieldEffect {
  constructor({ center, radius }) {
    this.center = center.clone();
    this.radius = radius;

    this.hits = [];
    const hitDirs = [];
    const hitAges = [];
    const hitStrengths = [];
    for (let i = 0; i < MAX_HITS; i++) {
      this.hits.push({
        dir: new THREE.Vector3(0, 0, -1),
        age: -1,
        strength: 0
      });
      hitDirs.push(this.hits[i].dir);
      hitAges.push(-1);
      hitStrengths.push(0);
    }

    this.uniforms = {
      uTime: { value: 0 },
      uHexScale: { value: HEX_SCALE },
      uHitDuration: { value: HIT_DURATION },
      uHitDirs: { value: hitDirs },
      uHitAges: { value: hitAges },
      uHitStrengths: { value: hitStrengths }
    };

    const geo = new THREE.SphereGeometry(radius, 64, 44);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: SHIELD_VERTEX_SHADER,
      fragmentShader: SHIELD_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      toneMapped: true
    });

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'ShipShieldBubble';
    this.mesh.position.copy(this.center);
    this.mesh.visible = false;
    this.mesh.renderOrder = 20;
    this.mesh.frustumCulled = false;

    // Dynamic blue point light positioned at the most recent impact point on the bubble
    this.light = new THREE.PointLight(0x2eb2ff, 0, radius * 4.5, 1.6);
    this.light.position.copy(this.center);

    this.group = new THREE.Group();
    this.group.name = 'ShipShieldGroup';
    this.group.add(this.mesh);
    this.group.add(this.light);

    this._lastImpactDir = new THREE.Vector3(0, 0, -1);
    this._localDir = new THREE.Vector3();
    this._invShipQuat = new THREE.Quaternion();
  }

  /**
   * Triggers a directional shield activation in ship-local space.
   * @param {THREE.Vector3} localDir Unit direction from shield center toward the collided object
   * @param {number} intensity 0.35..1.4 scaled by impact speed
   */
  triggerLocalImpact(localDir, intensity = 1.0) {
    const dir = this._localDir.copy(localDir);
    if (dir.lengthSq() < 1e-6) {
      dir.set(0, 0, -1);
    } else {
      dir.normalize();
    }

    const strength = THREE.MathUtils.clamp(intensity, 0.35, 1.4);

    // If a very recent hit is already flaring in nearly the same direction (continuous scrape),
    // refresh that slot rather than consuming all 4 ripple channels with duplicates.
    let targetSlot = -1;
    for (let i = 0; i < MAX_HITS; i++) {
      const h = this.hits[i];
      if (h.age >= 0 && h.age < 0.2 && h.dir.dot(dir) > 0.9) {
        targetSlot = i;
        break;
      }
    }

    if (targetSlot === -1) {
      // Find first inactive slot or evict the oldest hit
      let oldestAge = -1;
      for (let i = 0; i < MAX_HITS; i++) {
        const h = this.hits[i];
        if (h.age < 0 || h.age >= HIT_DURATION) {
          targetSlot = i;
          break;
        }
        if (h.age > oldestAge) {
          oldestAge = h.age;
          targetSlot = i;
        }
      }
    }

    const slot = this.hits[targetSlot];
    slot.dir.copy(dir);
    slot.age = 0;
    slot.strength = Math.max(strength, slot.strength * 0.5);

    this._lastImpactDir.copy(dir);
    this.mesh.visible = true;
    this._syncUniforms();
  }

  /**
   * Triggers a shield activation from a world-space contact point and ship transform.
   */
  triggerWorldImpact(worldPoint, shipPos, shipQuat, intensity = 1.0) {
    this._invShipQuat.copy(shipQuat).invert();
    // Compute world-space shield center, then direction toward the collided point in ship-local space
    this._localDir.subVectors(worldPoint, shipPos).applyQuaternion(this._invShipQuat).sub(this.center);
    this.triggerLocalImpact(this._localDir, intensity);
  }

  reset() {
    for (let i = 0; i < MAX_HITS; i++) {
      this.hits[i].age = -1;
      this.hits[i].strength = 0;
    }
    this.mesh.visible = false;
    this.light.intensity = 0;
    this._syncUniforms();
  }

  update(dt) {
    this.uniforms.uTime.value += dt;

    let anyActive = false;
    let peakLight = 0;

    for (let i = 0; i < MAX_HITS; i++) {
      const h = this.hits[i];
      if (h.age >= 0) {
        h.age += dt;
        if (h.age >= HIT_DURATION) {
          h.age = -1;
          h.strength = 0;
        } else {
          anyActive = true;
          const p = h.age / HIT_DURATION;
          const e = h.strength * Math.exp(-p * 3.4) * (1 - p);
          if (e > peakLight) peakLight = e;
        }
      }
    }

    this.mesh.visible = anyActive;
    if (anyActive) {
      this.light.position.copy(this.center).addScaledVector(this._lastImpactDir, this.radius * 0.88);
      this.light.intensity = peakLight * 18.0;
    } else {
      this.light.intensity = 0;
    }

    this._syncUniforms();
  }

  _syncUniforms() {
    const ages = this.uniforms.uHitAges.value;
    const strengths = this.uniforms.uHitStrengths.value;
    for (let i = 0; i < MAX_HITS; i++) {
      ages[i] = this.hits[i].age;
      strengths[i] = this.hits[i].strength;
    }
  }
}
