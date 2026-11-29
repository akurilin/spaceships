import * as THREE from 'three';

const vertexShader = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vWorldDir = normalize(position);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const fragmentShader = /* glsl */ `
  precision highp float;

  varying vec3 vWorldDir;

  uniform float uTime;
  uniform vec3 uDeepColor;
  uniform vec3 uMidColor;
  uniform vec3 uNebulaWarm;
  uniform vec3 uNebulaHot;
  uniform vec3 uNebulaAccent;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSunHalo;
  uniform float uEclipsed;

  // Compact 3D hash & value noise
  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float noise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);

    return mix(
      mix(
        mix(hash31(i + vec3(0,0,0)), hash31(i + vec3(1,0,0)), f.x),
        mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x),
        f.y
      ),
      mix(
        mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x),
        mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x),
        f.y
      ),
      f.z
    );
  }

  float fbm(vec3 p) {
    float v = 0.0;
    float amp = 0.52;
    for (int i = 0; i < 5; i++) {
      v += amp * noise(p);
      p = p * 2.06 + vec3(17.1, 31.7, 11.3);
      amp *= 0.49;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    vec3 sunDir = normalize(uSunDir);

    // Subtle galactic diagonal gradient
    float band = 1.0 - abs(dot(dir, normalize(vec3(0.32, 0.86, 0.39))));
    band = pow(max(clamp(band, 0.0, 1.0), 0.0001), 1.6);

    // Domain-warped painterly nebula clouds
    vec3 q = dir * 2.25;
    float warp = fbm(q + vec3(0.0, uTime * 0.004, 0.0));
    float n1 = fbm(q * 1.4 + vec3(warp * 2.1, -warp * 1.5, warp * 0.9));
    float n2 = fbm(q * 3.1 - vec3(warp * 1.8, warp * 1.4, 0.0));

    // Sunward glow illumination of the nebula
    float sunDot = max(dot(dir, sunDir), 0.0001);
    float sunProximity = pow(sunDot, 1.8);

    // Base rich gradient from deep color to mid teal/crimson
    vec3 col = mix(uDeepColor, uMidColor, smoothstep(0.18, 0.85, n1 * 0.75 + band * 0.45));

    // Painterly dark dust filaments (like Homeworld / Blanché smoke ribbons)
    float darkLane = smoothstep(0.56, 0.82, n2) * smoothstep(0.25, 0.75, n1);
    col = mix(col, uDeepColor * 0.48, darkLane * 0.65);

    // Warm sunlit nebula billow
    float warmMask = smoothstep(0.32, 0.82, n1 * 0.7 + sunProximity * 0.55) * (0.45 + 0.55 * band);
    col = mix(col, uNebulaAccent, smoothstep(0.22, 0.75, n2 * band) * 0.52);
    col = mix(col, uNebulaWarm, warmMask * 0.78);

    // Luminous hot nebula core near the sun
    float hotMask = pow(max(smoothstep(0.42, 0.92, n1 * 0.55 + sunProximity * 0.75), 0.0001), 1.6);
    col = mix(col, uNebulaHot, hotMask * 0.72);

    // Broad atmospheric scattering haze around the star (balanced so bloom never blows out)
    col += uSunHalo * pow(sunDot, 6.0) * 0.42;
    col += uSunColor * pow(sunDot, 32.0) * 0.34;

    // Crisp star disc or eclipsed sun corona (inspired by HX_MzeWWMAEtItf)
    float angDist = acos(clamp(dot(dir, sunDir), -1.0, 1.0));
    if (uEclipsed > 0.5) {
      float bodyRadius = 0.088;
      float corona = exp(-max(angDist - bodyRadius, 0.0) * 32.0) * 1.15;
      float rim = smoothstep(bodyRadius + 0.015, bodyRadius, angDist) * smoothstep(bodyRadius - 0.008, bodyRadius, angDist);
      col += uSunHalo * corona + uSunColor * rim * 2.1;
      // Dark eclipsing planet silhouette
      float disc = 1.0 - smoothstep(bodyRadius - 0.003, bodyRadius + 0.002, angDist);
      col = mix(col, uDeepColor * 0.42 + uSunHalo * 0.06, disc);
      // Diamond-ring flare on top-right rim
      vec3 flareDir = normalize(sunDir + vec3(0.062, 0.062, 0.0));
      float flareDot = max(dot(dir, flareDir), 0.0001);
      col += uSunColor * pow(flareDot, 420.0) * 1.8;
    } else {
      float sunDisc = 1.0 - smoothstep(0.036, 0.048, angDist);
      col += uSunColor * sunDisc * 1.25;
    }

    // Crisp multi-layer procedural starfield
    vec3 starGrid1 = floor(dir * 260.0);
    float s1 = hash31(starGrid1);
    if (s1 > 0.9935) {
      vec3 cellCenter = normalize(starGrid1 + 0.5);
      float d = length(dir - cellCenter) * 260.0;
      float twinkle = 0.75 + 0.25 * sin(uTime * (2.0 + fract(s1 * 73.1) * 3.0) + s1 * 120.0);
      float starBright = smoothstep(0.32, 0.0, d) * twinkle;
      vec3 starTint = mix(vec3(0.75, 0.92, 1.0), vec3(1.0, 0.92, 0.72), fract(s1 * 19.7));
      col += starTint * starBright * (1.2 + fract(s1 * 43.3) * 1.4);
    }

    // Hero bright stars with subtle bloom halo
    vec3 starGrid2 = floor(dir * 95.0);
    float s2 = hash31(starGrid2 + 19.3);
    if (s2 > 0.9965) {
      vec3 cellCenter = normalize(starGrid2 + 0.5);
      float d = length(dir - cellCenter) * 95.0;
      float twinkle = 0.8 + 0.2 * sin(uTime * 1.8 + s2 * 88.0);
      float core = smoothstep(0.18, 0.0, d);
      float halo = smoothstep(0.45, 0.0, d) * 0.35;
      col += mix(uSunColor, vec3(0.85, 0.97, 1.0), fract(s2 * 31.1)) * (core * 2.2 + halo) * twinkle;
    }

    // Subtle painterly paper/film dither to prevent gradient banding
    float dither = (hash31(dir * 900.0 + fract(uTime)) - 0.5) * 0.012;
    col += dither;

    gl_FragColor = vec4(col, 1.0);
  }
`;

export function createNebulaSkybox(sector) {
  const geo = new THREE.SphereGeometry(2600, 48, 32);
  const uniforms = {
    uTime: { value: 0 },
    uDeepColor: { value: new THREE.Color(sector.sky.deepColor) },
    uMidColor: { value: new THREE.Color(sector.sky.midColor) },
    uNebulaWarm: { value: new THREE.Color(sector.sky.nebulaWarm) },
    uNebulaHot: { value: new THREE.Color(sector.sky.nebulaHot) },
    uNebulaAccent: { value: new THREE.Color(sector.sky.nebulaAccent) },
    uSunDir: { value: new THREE.Vector3(...sector.sky.sunDir).normalize() },
    uSunColor: { value: new THREE.Color(sector.sky.sunColor) },
    uSunHalo: { value: new THREE.Color(sector.sky.sunHalo) },
    uEclipsed: { value: sector.sky.eclipsed ? 1.0 : 0.0 }
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;

  return {
    mesh,
    uniforms,
    applySector(newSector) {
      uniforms.uDeepColor.value.set(newSector.sky.deepColor);
      uniforms.uMidColor.value.set(newSector.sky.midColor);
      uniforms.uNebulaWarm.value.set(newSector.sky.nebulaWarm);
      uniforms.uNebulaHot.value.set(newSector.sky.nebulaHot);
      uniforms.uNebulaAccent.value.set(newSector.sky.nebulaAccent);
      uniforms.uSunDir.value.set(...newSector.sky.sunDir).normalize();
      uniforms.uSunColor.value.set(newSector.sky.sunColor);
      uniforms.uSunHalo.value.set(newSector.sky.sunHalo);
      uniforms.uEclipsed.value = newSector.sky.eclipsed ? 1.0 : 0.0;
    },
    update(dt, cameraPos) {
      uniforms.uTime.value += dt;
      mesh.position.copy(cameraPos);
    }
  };
}
