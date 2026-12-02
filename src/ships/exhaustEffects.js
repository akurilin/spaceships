import * as THREE from 'three';
import { THROTTLE_CRUISE } from '../flight/flightController.js';

/*
 * Plume level from the throttle lever: engines run restrained at cruise and flare toward full
 * throttle / warp, since the camera no longer zooms out to sell speed.
 *
 *   lever   0 ─────── cruise (0.50) ─────────────── 1
 *   plume   0 ─────── 0.28 ───── eases in ─────────── 1   (u^1.6 above cruise)
 */
const CRUISE_PLUME_LEVEL = 0.28;
const BOOST_FLARE_EXPONENT = 1.6;

export function enginePlumeLevel(throttle) {
  const t = THREE.MathUtils.clamp(throttle, 0, 1);
  if (t <= THROTTLE_CRUISE) return (t / THROTTLE_CRUISE) * CRUISE_PLUME_LEVEL;
  const u = (t - THROTTLE_CRUISE) / (1 - THROTTLE_CRUISE);
  return CRUISE_PLUME_LEVEL + (1 - CRUISE_PLUME_LEVEL) * Math.pow(u, BOOST_FLARE_EXPONENT);
}

/*
 * Thruster exhaust, modelled on the concept art (e.g. HX_MmulW4AAHWIG, HX_J6_iX0AE9BR2):
 * a white-hot nozzle face, a short bright jet core, then a soft gaseous plume that WIDENS
 * and breaks up into haze as it leaves the ship, with a few stray embers.
 *
 *   nozzle face   hot core     puff stream (billboards, grow + fade)      embers
 *      ║█▓▒░  ═══════▶  ○ ◯  ◯   ◯    ◯      ◯         ◯                  ·   ·
 *
 * Everything is additive and lives in the engine's local space (+Z = out the back).
 * The world-space ribbon contrail (EngineRibbonTrail below) takes over further back.
 */

// How much wider the plume gets by the time it dissipates (× nozzle radius)
const PLUME_EXPANSION = 2.6;
// Billboard gas puffs per engine; more = smoother stream, more overdraw
const PUFF_COUNT = 30;
// Stray spark particles per engine
const EMBER_COUNT = 26;
// Hot jet core length as a multiple of nozzle radius
const CORE_LENGTH_RADII = 2.4;

// Shared GLSL: cheap value noise + fbm, used to make every layer turbulent instead of flat
const NOISE_GLSL = /* glsl */ `
  float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }
  float vnoise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y),
      f.z);
  }
  // 0 with the throttle cut (engines idle), 1 once there's meaningful thrust.
  // Gas layers multiply by this so a stopped ship shows only residual nozzle heat.
  float engineLit(float throttle) {
    return smoothstep(0.0, 0.12, throttle);
  }
  float fbm(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * vnoise(p);
      p = p * 2.03 + 11.7;
      a *= 0.5;
    }
    return v;
  }
`;

/** Glowing nozzle face: white-hot centre, turbulent yellow body, dark stator rings. */
function createNozzleFace(radius, uniforms) {
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform float uTime;
      uniform float uThrottle;
      uniform vec3 uCoreColor;
      uniform vec3 uOuterColor;
      ${NOISE_GLSL}
      void main() {
        vec2 c = vUv * 2.0 - 1.0;
        float r = length(c);
        float ang = atan(c.y, c.x);
        // Churning plasma seen through the nozzle
        float n = fbm(vec3(c * 3.2, uTime * 1.7));
        // Dark concentric stator rings + radial vanes break up the flat disc
        float rings = 0.78 + 0.22 * smoothstep(0.35, 0.6, abs(sin(r * 15.0)));
        float vanes = 0.86 + 0.14 * smoothstep(0.2, 0.8, abs(sin(ang * 9.0)));
        float hot = 1.0 - smoothstep(0.0, 0.75, r);
        vec3 col = mix(uOuterColor * 0.55, uOuterColor, smoothstep(1.0, 0.45, r));
        col = mix(col, uCoreColor, hot * hot * (0.65 + uThrottle * 0.35));
        float energy = (0.55 + 0.75 * n) * rings * vanes * (0.75 + uThrottle * 0.6);
        // Darken the rim so the face sits recessed inside the cowling
        energy *= smoothstep(1.0, 0.82, r);
        // Idle: dull residual heat in the nozzle instead of a roaring core
        energy *= mix(0.22, 1.0, engineLit(uThrottle));
        gl_FragColor = vec4(col * energy * 2.2, 1.0);
      }
    `,
    toneMapped: true
  });
  return new THREE.Mesh(new THREE.CircleGeometry(radius, 40), mat);
}

/** Short, bright, slightly expanding jet core right behind the nozzle (reads from side views). */
function createJetCore(radius, uniforms) {
  const len = radius * CORE_LENGTH_RADII;
  const geo = new THREE.CylinderGeometry(radius * 1.35, radius * 0.92, len, 32, 8, true);
  geo.rotateX(Math.PI / 2); // cylinder top (+Y) → -Z, so the narrow nozzle end sits at -len/2
  geo.translate(0, 0, len * 0.5); // nozzle end at z = 0, flaring out to +len

  const mat = new THREE.ShaderMaterial({
    uniforms: { ...uniforms, uLen: { value: len } },
    vertexShader: /* glsl */ `
      varying vec3 vLocal;
      varying float vViewDot;
      void main() {
        vLocal = position;
        vec3 worldNormal = normalize(mat3(modelMatrix) * normal);
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vViewDot = abs(dot(worldNormal, normalize(cameraPosition - worldPos.xyz)));
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vLocal;
      varying float vViewDot;
      uniform float uTime;
      uniform float uThrottle;
      uniform float uLen;
      uniform vec3 uCoreColor;
      uniform vec3 uOuterColor;
      ${NOISE_GLSL}
      void main() {
        float along = clamp(vLocal.z / uLen, 0.0, 1.0); // 0 at nozzle, 1 at end
        float n = fbm(vec3(vLocal.xy * 4.0, vLocal.z * 2.2 - uTime * 9.0));
        // Thickness term: brighter where we look through more of the shell
        float thick = pow(vViewDot, 1.6);
        float fade = pow(1.0 - along, 1.8);
        vec3 col = mix(uOuterColor, uCoreColor, (1.0 - along) * 0.85);
        float a = thick * fade * (0.45 + 0.8 * n) * (0.5 + uThrottle * 0.8) * engineLit(uThrottle);
        gl_FragColor = vec4(col * 1.6, clamp(a, 0.0, 1.0));
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide
  });
  return new THREE.Mesh(geo, mat);
}

/**
 * Stream of camera-facing gas puffs flowing out of the nozzle. Each puff's age loops 0→1;
 * it travels back, grows by PLUME_EXPANSION, cools from white-hot to dim haze, and fades.
 * Billboards (rather than a cone shell) keep the plume volumetric even when the chase camera
 * looks straight down the exhaust axis.
 */
function createPuffStream(radius, length, uniforms) {
  const base = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('uv', base.getAttribute('uv'));
  geo.instanceCount = PUFF_COUNT;

  const seeds = new Float32Array(PUFF_COUNT * 4);
  for (let i = 0; i < PUFF_COUNT; i++) {
    seeds[i * 4 + 0] = i / PUFF_COUNT; // evenly staggered phase → continuous stream
    seeds[i * 4 + 1] = Math.random() * Math.PI * 2; // lateral drift direction
    seeds[i * 4 + 2] = Math.random(); // noise offset / rotation
    seeds[i * 4 + 3] = 0.75 + Math.random() * 0.5; // size jitter
  }
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...uniforms,
      uRadius: { value: radius },
      uLength: { value: length },
      uExpansion: { value: PLUME_EXPANSION }
    },
    vertexShader: /* glsl */ `
      attribute vec4 aSeed;
      uniform float uTime;
      uniform float uThrottle;
      uniform float uRadius;
      uniform float uLength;
      uniform float uExpansion;
      varying vec2 vUv;
      varying float vAge;
      varying float vSeed;
      void main() {
        // Faster flow and longer reach at higher throttle
        float rate = 1.6 + uThrottle * 1.6;
        float age = fract(aSeed.x + uTime * rate * 0.5);
        vAge = age;
        vSeed = aSeed.z;
        float reach = uLength * (0.55 + uThrottle * 0.65);
        // Ease-out travel: gas leaves fast, then lingers as it dissipates
        float dist = reach * (1.0 - pow(1.0 - age, 1.6));
        float spread = uRadius * 0.55 * age * age;
        vec3 center = vec3(cos(aSeed.y) * spread, sin(aSeed.y) * spread, dist);
        float size = uRadius * mix(0.9, uExpansion * 2.0, pow(age, 0.8)) * aSeed.w;

        // Billboard: expand the quad in view space so it always faces the camera,
        // with a per-puff rotation so overlapping blobs don't line up
        float rot = aSeed.z * 6.2831 + age * (aSeed.z - 0.5) * 3.0;
        vec2 corner = position.xy * size;
        corner = mat2(cos(rot), -sin(rot), sin(rot), cos(rot)) * corner;
        vec4 mv = modelViewMatrix * vec4(center, 1.0);
        mv.xy += corner;
        vUv = uv;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying float vAge;
      varying float vSeed;
      uniform float uTime;
      uniform float uThrottle;
      uniform vec3 uCoreColor;
      uniform vec3 uOuterColor;
      ${NOISE_GLSL}
      void main() {
        vec2 c = vUv * 2.0 - 1.0;
        float r = length(c);
        if (r > 1.0) discard;
        // Billowing gas: fbm warps the soft disc; erosion grows with age so old puffs
        // tear into wisps instead of staying round
        float n = fbm(vec3(c * 2.4 + vSeed * 17.0, vAge * 2.5 + vSeed * 5.0));
        float blob = smoothstep(1.0, 0.15, r + (n - 0.5) * (0.5 + vAge * 0.9));
        float erode = smoothstep(vAge * 0.55, vAge * 0.55 + 0.35, n);
        float density = blob * erode;

        // Cool from white-hot → saturated exhaust colour → dim desaturated haze
        float luma = dot(uOuterColor, vec3(0.299, 0.587, 0.114));
        vec3 haze = mix(uOuterColor, vec3(luma), 0.45) * 0.55;
        vec3 col = mix(uCoreColor, uOuterColor, smoothstep(0.0, 0.22, vAge));
        col = mix(col, haze, smoothstep(0.3, 0.95, vAge));

        float fadeIn = smoothstep(0.0, 0.06, vAge);
        float fadeOut = pow(1.0 - vAge, 1.7);
        float a = density * fadeIn * fadeOut * (0.26 + uThrottle * 0.34) * engineLit(uThrottle);
        gl_FragColor = vec4(col * 1.15, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });

  const mesh = new THREE.Mesh(geo, mat);
  // Instanced positions are computed in the shader, so the bounding sphere is meaningless
  mesh.frustumCulled = false;
  return mesh;
}

/** Sparse bright sparks thrown off the exhaust (the "droplets" in the reference art). */
function createEmbers(radius, length, uniforms) {
  const geo = new THREE.BufferGeometry();
  const seeds = new Float32Array(EMBER_COUNT * 4);
  for (let i = 0; i < EMBER_COUNT; i++) {
    seeds[i * 4 + 0] = Math.random();
    seeds[i * 4 + 1] = Math.random() * Math.PI * 2;
    seeds[i * 4 + 2] = 0.4 + Math.random() * 0.9; // radial spread
    seeds[i * 4 + 3] = 0.6 + Math.random() * 0.8; // speed
  }
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(EMBER_COUNT * 3), 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));

  const mat = new THREE.ShaderMaterial({
    uniforms: { ...uniforms, uRadius: { value: radius }, uLength: { value: length } },
    vertexShader: /* glsl */ `
      attribute vec4 aSeed;
      uniform float uTime;
      uniform float uThrottle;
      uniform float uRadius;
      uniform float uLength;
      varying float vAge;
      varying float vLit;
      void main() {
        float age = fract(aSeed.x + uTime * 0.45 * aSeed.w);
        vAge = age;
        vLit = smoothstep(0.0, 0.12, uThrottle);
        float spread = uRadius * aSeed.z * (0.4 + age * 1.8);
        vec3 p = vec3(cos(aSeed.y) * spread, sin(aSeed.y) * spread, age * uLength * (0.8 + uThrottle * 0.7));
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        // Perspective-correct point size, capped so close-up sparks stay small
        gl_PointSize = clamp(55.0 * uRadius / -mv.z, 1.0, 6.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vAge;
      varying float vLit;
      uniform vec3 uCoreColor;
      uniform vec3 uOuterColor;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        float a = smoothstep(1.0, 0.0, r) * pow(1.0 - vAge, 1.4) * smoothstep(0.0, 0.08, vAge) * vLit;
        gl_FragColor = vec4(mix(uCoreColor, uOuterColor, vAge) * 2.0, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  return pts;
}

/**
 * Full exhaust assembly for one engine, pointing along local +Z (out the back of the ship).
 * Returns a Group; drive it via userData.uniforms (uTime, uThrottle) every frame.
 */
export function createThrusterPlume({ radius = 0.42, length = 3.2, coreColor = 0xffffff, outerColor = 0xffe033 }) {
  // Uniform objects are shared by every layer so one update animates the whole exhaust
  const uniforms = {
    uTime: { value: Math.random() * 20 },
    uThrottle: { value: 0.6 },
    uCoreColor: { value: new THREE.Color(coreColor) },
    uOuterColor: { value: new THREE.Color(outerColor) }
  };

  const group = new THREE.Group();
  const face = createNozzleFace(radius * 0.95, uniforms);
  // Face sits just inside the nozzle lip, facing aft (+Z)
  face.position.z = -radius * 0.12;
  group.add(face);
  group.add(createJetCore(radius, uniforms));
  group.add(createPuffStream(radius, length, uniforms));
  group.add(createEmbers(radius, length, uniforms));

  group.userData.baseLength = length;
  group.userData.uniforms = uniforms;
  return group;
}

// Fraction of the trail (measured from the nozzle) that is pinned to the nozzle's
// thrust axis before relaxing into the recorded flight path. Without this, any
// sideslip (velocity lagging the ship's facing while turning, barrel-roll kicks,
// asteroid bounces) makes the trail leave the nozzle at an angle to the plume.
const NOZZLE_ALIGN_FRACTION = 0.4;
// How much wider the contrail is at its tail than at the nozzle (gas diffusing)
const TRAIL_SPREAD = 3.0;
// A camera-facing ribbon degenerates when you look straight down it (e.g. pitching up at
// speed points the centre engine's trail at the chase camera): the strip goes edge-on and
// its quads fold into a starburst. Keeping the side vector continuous (below) fixes the
// folding; additionally fade segments that are almost perfectly edge-on, where the strip
// would collapse to a flickering sliver. Normal chase-cam views sit around 0.97, so the
// fade only touches near-perfect alignment.
// |dot(trail direction, view direction)|: start fading at 0.985, fully gone at 0.999
const EDGE_ON_FADE_START = 0.985;
const EDGE_ON_FADE_END = 0.999;
// …and fade trail that passes right by the camera, where quads blow up to screen size
const NEAR_CAMERA_FADE_END = 0.8; // fully transparent this close (world units)
const NEAR_CAMERA_FADE_START = 3.0; // fully visible from here out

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
    // Points actually rendered: history blended toward the nozzle axis near the head
    this.renderPoints = Array.from({ length: segments }, () => new THREE.Vector3());
    this.aftDir = new THREE.Vector3(0, 0, 1);
    this.headPos = new THREE.Vector3();
    this.initialized = false;

    const vertCount = segments * 2;
    this.positions = new Float32Array(vertCount * 3);
    this.uvs = new Float32Array(vertCount * 2);
    // Per-vertex visibility (edge-on + near-camera fade), recomputed every frame
    this.fades = new Float32Array(vertCount);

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
    this.geometry.setAttribute('aFade', new THREE.BufferAttribute(this.fades, 1));
    this.geometry.setIndex(indices);

    this.uniforms = {
      uColor: { value: new THREE.Color(color) },
      uCoreColor: { value: new THREE.Color(coreColor) },
      uIntensity: { value: 1.0 },
      uTime: { value: Math.random() * 10 }
    };

    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute float aFade;
        varying vec2 vUv;
        varying float vFade;
        void main() {
          vUv = uv;
          vFade = aFade;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying float vFade;
        uniform vec3 uColor;
        uniform vec3 uCoreColor;
        uniform float uIntensity;
        uniform float uTime;
        ${NOISE_GLSL}

        void main() {
          // vUv.x = 0 at engine nozzle, 1 at far tail; vUv.y across the ribbon
          float tTail = max(1.0 - vUv.x, 0.0001);
          float across = 1.0 - abs(vUv.y * 2.0 - 1.0);

          // Gas diffuses as it ages: the soft profile widens and wisps tear it apart
          float n = fbm(vec3(vUv.x * 9.0 - uTime * 0.6, vUv.y * 2.5, uTime * 0.25));
          float profile = smoothstep(0.0, 0.9, across + (n - 0.5) * 0.6 * vUv.x);
          float breakup = mix(1.0, smoothstep(0.25, 0.75, n), smoothstep(0.1, 0.8, vUv.x));

          // Only a short hot core right behind the nozzle; the rest is coloured haze
          float core = smoothstep(0.55, 1.0, across) * pow(tTail, 6.0);
          float luma = dot(uColor, vec3(0.299, 0.587, 0.114));
          vec3 haze = mix(uColor, vec3(luma), 0.4 * vUv.x);
          vec3 col = mix(haze, uCoreColor, core * 0.7);
          float alpha = pow(tTail, 1.6) * profile * breakup * 0.24 * uIntensity * vFade;
          gl_FragColor = vec4(col * 1.2, alpha);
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
    this._prevSide = new THREE.Vector3(1, 0, 0);
    this._tmpIdeal = new THREE.Vector3();
  }

  reset(worldPos) {
    this.points.length = 0;
    for (let i = 0; i < this.segments; i++) {
      this.points.push(worldPos.clone());
    }
    this.initialized = true;
    this._rebuildGeometry(worldPos);
  }

  /**
   * Move the whole history by a world offset (hyperspeed push), so the contrail reflects only
   * regular flight motion instead of stretching thousands of units back along the jump.
   */
  shift(delta) {
    for (let i = 0; i < this.points.length; i++) this.points[i].add(delta);
  }

  /**
   * @param worldPos  nozzle anchor position in world space
   * @param aftDir    nozzle thrust axis in world space (unit vector pointing out the back)
   */
  update(worldPos, aftDir, cameraPos, throttle = 0.65, dt = 0.016, driftVelocity = null) {
    this.aftDir.copy(aftDir);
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

    // Advance the history every frame, so trail length tracks speed: at a full stop all
    // points converge on the nozzle within `segments` frames and the contrail dissipates
    // instead of hanging frozen in space behind the ship.
    for (let i = this.segments - 1; i > 0; i--) {
      this.points[i].copy(this.points[i - 1]);
    }
    this.points[0].copy(worldPos);

    this.uniforms.uIntensity.value = 0.55 + throttle * 0.85;
    this.uniforms.uTime.value += dt;
    this._rebuildGeometry(cameraPos, 0.85 + throttle * 0.45);
  }

  /**
   * Blend the world-space history toward a straight line out of the nozzle.
   * Each point's "ideal" spot sits on the thrust axis at the same arc length it has
   * along the history, so spacing is preserved. Weight goes 0 at the nozzle → 1 at
   * NOZZLE_ALIGN_FRACTION, e.g. while banking hard:
   *
   *   nozzle ═══►━━━━━━━╮          (pinned to axis, then curves)
   *                      ╰──── path history
   */
  _computeRenderPoints() {
    const head = this.points[0];
    const out = this.renderPoints;
    out[0].copy(head);
    let arcLen = 0;
    for (let i = 1; i < this.segments; i++) {
      arcLen += this.points[i].distanceTo(this.points[i - 1]);
      const t = i / (this.segments - 1);
      const w = THREE.MathUtils.smoothstep(t, 0, NOZZLE_ALIGN_FRACTION);
      this._tmpIdeal.copy(head).addScaledVector(this.aftDir, arcLen);
      out[i].lerpVectors(this._tmpIdeal, this.points[i], w);
    }
  }

  _rebuildGeometry(cameraPos, widthScale = 1.0) {
    this._computeRenderPoints();
    const pts = this.renderPoints;
    const posArr = this.positions;
    for (let i = 0; i < this.segments; i++) {
      const p = pts[i];
      const next = pts[Math.min(i + 1, this.segments - 1)];
      const prev = pts[Math.max(i - 1, 0)];

      this._tmpDir.subVectors(prev, next);
      if (this._tmpDir.lengthSq() < 1e-6) {
        this._tmpDir.set(0, 0, -1);
      } else {
        this._tmpDir.normalize();
      }

      this._tmpToCam.subVectors(cameraPos, p);
      const camDist = this._tmpToCam.length();
      this._tmpToCam.divideScalar(camDist || 1);
      this._tmpSide.crossVectors(this._tmpDir, this._tmpToCam);
      if (this._tmpSide.lengthSq() < 1e-5) {
        // Looking exactly down the trail: no meaningful side vector, keep the last one
        this._tmpSide.copy(this._prevSide);
      } else {
        this._tmpSide.normalize();
        // Keep facing continuous along the strip: a sign flip between neighbours is what
        // twists the ribbon into crossed "bow-tie" quads
        if (i > 0 && this._tmpSide.dot(this._prevSide) < 0) this._tmpSide.negate();
      }
      this._prevSide.copy(this._tmpSide);

      const edgeOn = Math.abs(this._tmpDir.dot(this._tmpToCam));
      const fade =
        (1 - THREE.MathUtils.smoothstep(edgeOn, EDGE_ON_FADE_START, EDGE_ON_FADE_END)) *
        THREE.MathUtils.smoothstep(camDist, NEAR_CAMERA_FADE_END, NEAR_CAMERA_FADE_START);
      this.fades[i * 2] = fade;
      this.fades[i * 2 + 1] = fade;

      const t = i / (this.segments - 1);
      // Widen with age (exhaust gas spreading out) instead of tapering to a hard point
      const halfW = this.width * widthScale * (1.0 + t * TRAIL_SPREAD) * 0.5;

      const idx = i * 6;
      posArr[idx + 0] = p.x - this._tmpSide.x * halfW;
      posArr[idx + 1] = p.y - this._tmpSide.y * halfW;
      posArr[idx + 2] = p.z - this._tmpSide.z * halfW;
      posArr[idx + 3] = p.x + this._tmpSide.x * halfW;
      posArr[idx + 4] = p.y + this._tmpSide.y * halfW;
      posArr[idx + 5] = p.z + this._tmpSide.z * halfW;
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.aFade.needsUpdate = true;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }
}
