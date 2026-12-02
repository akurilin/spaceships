import * as THREE from 'three';

/*
 * Interplanetary cruise VFX — layered on top of the regular hyperspeed streaks once the
 * gravity-well drive pushes far past planet-lap speeds (see CRUISE_* in hyperspeed.js).
 *
 *        ╭────────────────────────────────────────────╮  ← tunnel shell: open cylinder around
 *   cam  │   ═══  ════   ship ►   ═══ ════    ✸ flare │    the ship, streak bands scrolling
 *        ╰────────────────────────────────────────────╯    backward, faded at both ends
 *
 * Everything is additive and driven by one `intensity` (0..1), so at intensity 0 it's
 * invisible and skipped entirely.
 */

const SHELL_RADIUS = 34;
const SHELL_LENGTH = 640;
const SHELL_RADIAL_SEGMENTS = 64;
// Shell centre sits this far ahead of the ship so most of the tube stretches out in front
const SHELL_FORWARD_OFFSET = 150;
const SHELL_SCROLL_SPEED = 2.6; // band scroll rate (tube lengths/s) at full intensity
const FLARE_DISTANCE = 430;
const FLARE_SIZE = 150;
const FLARE_TEXTURE_SIZE = 128;

function createFlareTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = FLARE_TEXTURE_SIZE;
  const ctx = canvas.getContext('2d');
  const half = FLARE_TEXTURE_SIZE / 2;
  const g = ctx.createRadialGradient(half, half, 0, half, half, half);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.12, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.22)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, FLARE_TEXTURE_SIZE, FLARE_TEXTURE_SIZE);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class CruiseTunnel {
  constructor(parent) {
    this.group = new THREE.Group();
    this.group.name = 'CruiseTunnel';
    this.group.visible = false;
    parent.add(this.group);
    this.scroll = 0;

    // Open-ended cylinder with its axis on local Z (forward = -Z), seen from inside
    const geo = new THREE.CylinderGeometry(
      SHELL_RADIUS,
      SHELL_RADIUS,
      SHELL_LENGTH,
      SHELL_RADIAL_SEGMENTS,
      1,
      true
    );
    geo.rotateX(Math.PI / 2);

    this.shellMat = new THREE.ShaderMaterial({
      uniforms: {
        uScroll: { value: 0 },
        uIntensity: { value: 0 },
        uColorA: { value: new THREE.Color(0x9be6ff) },
        uColorB: { value: new THREE.Color(0xb48cff) }
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        uniform float uScroll;
        uniform float uIntensity;
        uniform vec3 uColorA;
        uniform vec3 uColorB;

        float hash12(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        // One layer of streak columns around the circumference, each column with its own
        // phase & speed so the bands never line up into a visible grid
        float streakLayer(vec2 uv, float cols, float density, float seed) {
          float col = floor(uv.x * cols);
          float rnd = hash12(vec2(col, seed));
          float along = fract(uv.y * density + uScroll * (0.55 + rnd * 0.9) + rnd * 17.0);
          float head = smoothstep(0.62, 0.98, along) * (1.0 - smoothstep(0.98, 1.0, along));
          float across = 1.0 - abs(fract(uv.x * cols) * 2.0 - 1.0);
          return head * pow(across, 4.0) * step(0.35, rnd);
        }

        void main() {
          float fine = streakLayer(vUv, 140.0, 5.0, 3.0);
          float broad = streakLayer(vUv, 48.0, 2.2, 11.0);
          // Slow spiralling nebular sheen underneath the streaks
          float swirl = 0.5 + 0.5 * sin(vUv.x * 6.2831853 * 3.0 + vUv.y * 9.0 + uScroll * 1.7);
          float hue = hash12(vec2(floor(vUv.x * 48.0), 5.0));

          vec3 col = mix(uColorA, uColorB, hue) * (fine * 1.6 + broad * 1.1);
          col += mix(uColorB, uColorA, swirl) * swirl * 0.14;

          // Fade to nothing at both open ends so the tube never shows a hard rim
          float ends = smoothstep(0.0, 0.3, vUv.y) * (1.0 - smoothstep(0.62, 1.0, vUv.y));
          gl_FragColor = vec4(col * 1.6, ends * uIntensity);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
      fog: false
    });
    this.shell = new THREE.Mesh(geo, this.shellMat);
    this.shell.frustumCulled = false;
    this.shell.position.z = -SHELL_FORWARD_OFFSET;
    this.group.add(this.shell);

    // Bright "light at the end of the tunnel" at the vanishing point
    this.flareMat = new THREE.SpriteMaterial({
      map: createFlareTexture(),
      color: 0xffffff,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false
    });
    this.flare = new THREE.Sprite(this.flareMat);
    this.flare.position.z = -FLARE_DISTANCE;
    this.group.add(this.flare);
  }

  setColors(accent, secondary) {
    this.shellMat.uniforms.uColorA.value.copy(accent);
    this.shellMat.uniforms.uColorB.value.copy(secondary);
    this.flareMat.color.copy(accent).lerp(new THREE.Color(0xffffff), 0.55);
  }

  /** Floating-origin rebase support (see rebaseWorldOrigin in main.js). */
  shift(delta) {
    this.group.position.add(delta);
  }

  update(dt, shipPos, quat, intensity) {
    this.group.visible = intensity > 0.002;
    if (!this.group.visible) return;
    this.group.position.copy(shipPos);
    this.group.quaternion.copy(quat);
    this.scroll += dt * SHELL_SCROLL_SPEED * (0.4 + 0.6 * intensity);
    this.shellMat.uniforms.uScroll.value = this.scroll;
    this.shellMat.uniforms.uIntensity.value = intensity;
    this.flareMat.opacity = intensity * 0.9;
    const s = FLARE_SIZE * (0.6 + 0.4 * intensity);
    this.flare.scale.set(s, s, 1);
  }
}
