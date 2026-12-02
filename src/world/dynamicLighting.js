import * as THREE from 'three';

// Planet angular size (sin of angular radius) over which planetshine fades in, e.g. 0.05 ≈ a
// 6° wide disc → none, 0.6 ≈ planet filling a third of the sky → full
const PLANETSHINE_FADE_SIN_MIN = 0.05;
const PLANETSHINE_FADE_SIN_MAX = 0.6;
// Inside a volumetric cloud bank: the sun dims to this fraction when fully shadowed, and the
// ambient hemisphere brightens & takes on the cloud's glow by up to this factor when immersed
const CLOUD_SHADOW_SUN_FLOOR = 0.18;
const CLOUD_IMMERSION_HEMI_BOOST = 1.6;
// How fast the ship's lighting follows the cloud (1/s), so crossing an edge isn't a hard pop
const CLOUD_LIGHT_RESPONSE = 3.0;

/**
 * Generates a physically grounded, dark-space directional PMREM environment map
 * tailored to the current map's actual nebula, sun & planetshine palette (replacing a bright
 * white studio RoomEnvironment so metallic hulls reflect real space darkness + nebula color!).
 */
function buildSectorEnvironmentMap(renderer, sector) {
  const envScene = new THREE.Scene();

  const sunDir = new THREE.Vector3(...sector.sky.sunDir).normalize();
  const deepCol = new THREE.Color(sector.sky.deepColor);
  const midCol = new THREE.Color(sector.sky.midColor);
  const warmCol = new THREE.Color(sector.sky.nebulaWarm);
  const sunCol = new THREE.Color(sector.sky.sunColor);
  const bounceCol = new THREE.Color(sector.lights.planetBounceColor ?? sector.lights.hemiSky);
  const bounceDir = sector.lights.planetBounceDir
    ? new THREE.Vector3(...sector.lights.planetBounceDir).normalize()
    : sunDir.clone().negate();
  const bounceAmt = sector.lights.planetBounceIntensity ? Math.min(1.0, sector.lights.planetBounceIntensity) : 0.0;

  // Spherical gradient dome inside reflection probe
  const domeGeo = new THREE.SphereGeometry(20, 32, 24);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uDeep: { value: deepCol },
      uMid: { value: midCol },
      uWarm: { value: warmCol },
      uSunCol: { value: sunCol },
      uSunDir: { value: sunDir },
      uBounceCol: { value: bounceCol },
      uBounceDir: { value: bounceDir },
      uBounceAmt: { value: bounceAmt }
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision mediump float;
      varying vec3 vDir;
      uniform vec3 uDeep;
      uniform vec3 uMid;
      uniform vec3 uWarm;
      uniform vec3 uSunCol;
      uniform vec3 uSunDir;
      uniform vec3 uBounceCol;
      uniform vec3 uBounceDir;
      uniform float uBounceAmt;
      void main() {
        vec3 d = normalize(vDir);
        float sunAmt = max(dot(d, normalize(uSunDir)), 0.0001);
        float band = 1.0 - abs(d.y);
        vec3 col = mix(uDeep * 0.35, uMid * 0.75, band * 0.65);
        col = mix(col, uWarm * 1.15, pow(sunAmt, 2.2) * 0.75);
        col += uSunCol * pow(sunAmt, 18.0) * 3.8;
        if (uBounceAmt > 0.01) {
          float pAmt = max(dot(d, normalize(uBounceDir)), 0.0);
          col += uBounceCol * pow(pAmt, 1.8) * 1.15 * uBounceAmt;
        }
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  envScene.add(new THREE.Mesh(domeGeo, domeMat));

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const rt = pmrem.fromScene(envScene, 0.04);
  pmrem.dispose();
  domeGeo.dispose();
  domeMat.dispose();

  return rt;
}

/**
 * Manages realistic dynamic lighting for space flight:
 * 1. Primary blazing Directional Star Light with a tightly-fitted real-time shadow frustum
 *    tracking the player's ship for crisp self-shadowing across wings, fins, and cockpit struts.
 * 2. Restrained colored world ambient bounce (HemisphereLight + Sector PMREM IBL) so shadowed
 *    sides drop into moody, authentic deep-space contrast rather than flat studio illumination.
 * 3. Planetary albedo bounce light (planetshine) when flying in low orbit beside a sunlit planet.
 * 4. Dynamic local fly-by PointLights that track nearby glowing Derelict Station bays/cores.
 */
export class DynamicLightingRig {
  constructor(scene, renderer, initialSector, isMobile = false) {
    this.scene = scene;
    this.renderer = renderer;
    this.isMobile = isMobile;
    this.envRT = null;
    this.sunDir = new THREE.Vector3(0.6, 0.4, -0.7);
    this._planetBounceDir = new THREE.Vector3(0, -1, 0);

    // Enable soft real-time shadows
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // 1. Primary Direct Star / Sun Light (with tight ship-following shadow camera!)
    this.sunLight = new THREE.DirectionalLight(0xffe4a8, 4.2);
    this.sunLight.castShadow = true;
    const shadowRes = isMobile ? 1024 : 2048;
    this.sunLight.shadow.mapSize.set(shadowRes, shadowRes);
    this.sunLight.shadow.camera.near = 6;
    this.sunLight.shadow.camera.far = 96;
    const halfFrustum = 11.5;
    this.sunLight.shadow.camera.left = -halfFrustum;
    this.sunLight.shadow.camera.right = halfFrustum;
    this.sunLight.shadow.camera.top = halfFrustum;
    this.sunLight.shadow.camera.bottom = -halfFrustum;
    this.sunLight.shadow.bias = -0.00045;
    this.sunLight.shadow.normalBias = 0.032;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // 2. Subtle World Nebula Ambient Bounce (restrained so shadows stay deep and moody!)
    this.hemiLight = new THREE.HemisphereLight(0x28697a, 0x160b07, 0.34);
    this.scene.add(this.hemiLight);

    // 3. Secondary Distant Planet/Nebula Rim Bounce (opposite side, low intensity for silhouette)
    this.nebulaBounceLight = new THREE.DirectionalLight(0x2b7585, 0.42);
    this.scene.add(this.nebulaBounceLight);

    // 4. Low-Orbit Planetshine Albedo Bounce Light (illuminates ship undersides from nearby giant planets)
    this.planetBounceLight = new THREE.DirectionalLight(0x4db3cc, 0.0);
    this.scene.add(this.planetBounceLight);

    // 5. Dynamic Local World Fly-By Light (Station core glow)
    this.stationFlybyLight = new THREE.PointLight(0xffc966, 0, 145, 1.4);
    this.scene.add(this.stationFlybyLight);

    this._tmpPos = new THREE.Vector3();
    this._targetStationIntensity = 0;
    this._cloudSample = { immersion: 0, sunVisibility: 1, ambientColor: null };
    this._cloudSun = 1;
    this._cloudImmersion = 0;
    this._baseHemiSky = new THREE.Color();
    this._cloudAmbient = new THREE.Color();

    this.applySector(initialSector);
  }

  applySector(sector) {
    if (this.sector === sector) return;
    this.sector = sector;
    this.sunDir.set(...sector.sky.sunDir).normalize();

    // Strong direct solar key light (creates genuine sunlit vs deep-shadow contrast!)
    this.sunLight.color.setHex(sector.lights.sunColor);
    this.sunLight.intensity = sector.lights.sunIntensity ?? 4.35;

    // Restrained colored world ambient hemisphere bounce
    this.hemiLight.color.setHex(sector.lights.hemiSky);
    this.hemiLight.groundColor.setHex(sector.lights.hemiGround);
    this.hemiLight.intensity = sector.lights.hemiIntensity ?? 0.42;
    this._baseHemiSky.copy(this.hemiLight.color);
    this._cloudAmbient.copy(this._baseHemiSky);
    this._cloudSun = 1;
    this._cloudImmersion = 0;

    // Subtle colored opposite-horizon nebula rim bounce for crisp dark-side silhouettes
    this.nebulaBounceLight.position.copy(this.sunDir).multiplyScalar(-180).add(new THREE.Vector3(0, -50, 80));
    this.nebulaBounceLight.color.setHex(sector.lights.rimColor ?? sector.lights.hemiSky);
    this.nebulaBounceLight.intensity = sector.lights.rimIntensity ?? 0.38;

    // Planetary albedo bounce (planetshine) for close-orbit maps
    if (sector.lights.planetBounceIntensity && sector.lights.planetBounceIntensity > 0) {
      this._planetBounceDir.set(...(sector.lights.planetBounceDir || [0, -1, 0])).normalize();
      this.planetBounceLight.position.copy(this._planetBounceDir).multiplyScalar(220);
      this.planetBounceLight.color.setHex(sector.lights.planetBounceColor ?? sector.lights.hemiSky);
      this.planetBounceLight.intensity = sector.lights.planetBounceIntensity;
    } else {
      this.planetBounceLight.intensity = 0;
    }

    // Local fly-by light colors match map solar accent
    this.stationFlybyLight.color.setHex(sector.lights.sunColor);

    // Rebuild dark-space directional IBL reflection probe matching this map's real sky!
    if (this.envRT) {
      this.envRT.dispose();
    }
    this.envRT = buildSectorEnvironmentMap(this.renderer, sector);
    if (this.active !== false) {
      this.scene.environment = this.envRT.texture;
      this.scene.environmentIntensity = 0.38;
    }
  }

  applyMap(map) {
    this.applySector(map);
  }

  setActive(active) {
    this.active = active;
    this.sunLight.visible = active;
    this.hemiLight.visible = active;
    this.nebulaBounceLight.visible = active;
    this.planetBounceLight.visible = active;
    this.stationFlybyLight.visible = active;
    if (active && this.envRT) {
      this.scene.environment = this.envRT.texture;
      this.scene.environmentIntensity = 0.38;
    }
  }

  setShadowsEnabled(enabled) {
    this.sunLight.castShadow = enabled;
  }

  /**
   * Updates the real-time ship-following sun shadow frustum, dynamic planetshine direction
   * when orbiting a real world-space planet, and local fly-by lights near derelict stations.
   */
  update(dt, shipPos, environment) {
    // 1. Keep sun shadow frustum tightly centered on the player's ship
    this.sunLight.target.position.copy(shipPos);
    this.sunLight.position.copy(shipPos).addScaledVector(this.sunDir, 44);
    this.sunLight.target.updateMatrixWorld();

    // 2. If orbiting a world-space colossal planet, orient planetshine bounce dynamically from it
    if (environment && environment.primaryWorldPlanet && this.sector?.lights?.planetBounceIntensity) {
      const planet = environment.primaryWorldPlanet;
      const pCenter = planet.group.position;
      this._planetBounceDir.subVectors(pCenter, shipPos);
      const dist = this._planetBounceDir.length();
      this._planetBounceDir.multiplyScalar(1 / Math.max(dist, 1e-6));
      this.planetBounceLight.position.copy(this._planetBounceDir).multiplyScalar(220);
      // Planetshine scales with how much sky the planet fills: full in low orbit, fading to
      // nothing once mini-warp carries you out to a distant moon (sinR ≈ 0.86 at spawn)
      const sinR = planet.radius / Math.max(dist, planet.radius);
      const fill = THREE.MathUtils.smoothstep(sinR, PLANETSHINE_FADE_SIN_MIN, PLANETSHINE_FADE_SIN_MAX);
      this.planetBounceLight.intensity = this.sector.lights.planetBounceIntensity * fill;
    }

    // 2b. Volumetric nebulae: shadow the sun behind thick cloud, tint & lift the ambient inside
    const nebula = environment?.nebula;
    if (nebula?.active) {
      const sample = nebula.sampleLighting(shipPos, this._cloudSample);
      const k = 1 - Math.exp(-CLOUD_LIGHT_RESPONSE * dt);
      if (sample.ambientColor) this._cloudAmbient.lerp(sample.ambientColor, k);
      this._cloudSun += (sample.sunVisibility - this._cloudSun) * k;
      this._cloudImmersion += (sample.immersion - this._cloudImmersion) * k;
      const baseSun = this.sector.lights.sunIntensity ?? 4.35;
      this.sunLight.intensity = baseSun * THREE.MathUtils.lerp(CLOUD_SHADOW_SUN_FLOOR, 1, this._cloudSun);
      const baseHemi = this.sector.lights.hemiIntensity ?? 0.42;
      this.hemiLight.intensity = baseHemi * (1 + (CLOUD_IMMERSION_HEMI_BOOST - 1) * this._cloudImmersion);
      this.hemiLight.color.copy(this._baseHemiSky).lerp(this._cloudAmbient, this._cloudImmersion * 0.6);
    }

    // 3. Dynamic Derelict Station bay/core fly-by light
    let nearestStationPos = null;
    let nearestStationDist = Infinity;
    if (environment && environment.megaGroup) {
      for (const child of environment.megaGroup.children) {
        if (child.userData.isDerelictStation) {
          const d = child.position.distanceTo(shipPos);
          if (d < nearestStationDist) {
            nearestStationDist = d;
            nearestStationPos = child.position;
          }
        }
      }
    }

    if (nearestStationPos && nearestStationDist < 190) {
      this._tmpPos.subVectors(shipPos, nearestStationPos).normalize().multiplyScalar(32).add(nearestStationPos);
      this.stationFlybyLight.position.lerp(this._tmpPos, 1 - Math.exp(-6 * dt));
      const prox = 1.0 - THREE.MathUtils.smoothstep(nearestStationDist, 45, 185);
      this._targetStationIntensity = prox * 16.0;
    } else {
      this._targetStationIntensity = 0;
    }
    this.stationFlybyLight.intensity +=
      (this._targetStationIntensity - this.stationFlybyLight.intensity) * (1 - Math.exp(-5 * dt));
  }
}
