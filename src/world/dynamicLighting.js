import * as THREE from 'three';

/**
 * Generates a physically grounded, dark-space directional PMREM environment map
 * tailored to the current sector's actual nebula & sun palette (replacing a bright
 * white studio RoomEnvironment so metallic hulls reflect real space darkness + nebula color!).
 */
function buildSectorEnvironmentMap(renderer, sector) {
  const envScene = new THREE.Scene();

  const sunDir = new THREE.Vector3(...sector.sky.sunDir).normalize();
  const deepCol = new THREE.Color(sector.sky.deepColor);
  const midCol = new THREE.Color(sector.sky.midColor);
  const warmCol = new THREE.Color(sector.sky.nebulaWarm);
  const sunCol = new THREE.Color(sector.sky.sunColor);

  // Spherical gradient dome inside reflection probe
  const domeGeo = new THREE.SphereGeometry(20, 32, 24);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uDeep: { value: deepCol },
      uMid: { value: midCol },
      uWarm: { value: warmCol },
      uSunCol: { value: sunCol },
      uSunDir: { value: sunDir }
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
      void main() {
        vec3 d = normalize(vDir);
        float sunAmt = max(dot(d, normalize(uSunDir)), 0.0001);
        float band = 1.0 - abs(d.y);
        vec3 col = mix(uDeep * 0.35, uMid * 0.75, band * 0.65);
        col = mix(col, uWarm * 1.15, pow(sunAmt, 2.2) * 0.75);
        col += uSunCol * pow(sunAmt, 18.0) * 3.8;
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
 * 3. Dynamic local fly-by PointLights that track nearby glowing Ring Gates and Derelict Station
 *    bays/cores, washing the ship in warm industrial bounce light as you skim past them!
 */
export class DynamicLightingRig {
  constructor(scene, renderer, initialSector, isMobile = false) {
    this.scene = scene;
    this.renderer = renderer;
    this.isMobile = isMobile;
    this.envRT = null;
    this.sunDir = new THREE.Vector3(0.6, 0.4, -0.7);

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

    // 3. Subtle Secondary Distant Planet/Nebula Rim Bounce (opposite side, low intensity for silhouette)
    this.nebulaBounceLight = new THREE.DirectionalLight(0x2b7585, 0.42);
    this.scene.add(this.nebulaBounceLight);

    // 4. Dynamic Local World Fly-By Lights (Ring Gate conduit & Station core glow!)
    this.gateFlybyLight = new THREE.PointLight(0xff9a2e, 0, 120, 1.45);
    this.scene.add(this.gateFlybyLight);

    this.stationFlybyLight = new THREE.PointLight(0xffc966, 0, 145, 1.4);
    this.scene.add(this.stationFlybyLight);

    this._tmpPos = new THREE.Vector3();
    this._targetGateIntensity = 0;
    this._targetStationIntensity = 0;

    this.applySector(initialSector);
  }

  applySector(sector) {
    this.sector = sector;
    this.sunDir.set(...sector.sky.sunDir).normalize();

    // Strong direct solar key light (creates genuine sunlit vs deep-shadow contrast!)
    this.sunLight.color.setHex(sector.lights.sunColor);
    this.sunLight.intensity = 4.35;

    // Restrained colored world ambient hemisphere bounce (deep orbital shadows with readable silhouettes)
    this.hemiLight.color.setHex(sector.lights.hemiSky);
    this.hemiLight.groundColor.setHex(sector.lights.hemiGround);
    this.hemiLight.intensity = 0.42;

    // Subtle colored opposite-horizon nebula rim bounce for crisp dark-side silhouettes
    this.nebulaBounceLight.position.copy(this.sunDir).multiplyScalar(-180).add(new THREE.Vector3(0, -50, 80));
    this.nebulaBounceLight.color.setHex(sector.lights.hemiSky);
    this.nebulaBounceLight.intensity = 0.38;

    // Local fly-by light colors match sector megastructure accent
    this.gateFlybyLight.color.setHex(sector.megaAccent);
    this.stationFlybyLight.color.setHex(sector.lights.sunColor);

    // Rebuild dark-space directional IBL reflection probe matching this sector's real sky!
    if (this.envRT) {
      this.envRT.dispose();
    }
    this.envRT = buildSectorEnvironmentMap(this.renderer, sector);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.36;
  }

  /**
   * Updates the real-time ship-following sun shadow frustum and dynamic local
   * fly-by lights as the ship moves past ring gates and derelict megastructures.
   */
  update(dt, shipPos, environment) {
    // 1. Keep sun shadow frustum tightly centered on the player's ship
    this.sunLight.target.position.copy(shipPos);
    this.sunLight.position.copy(shipPos).addScaledVector(this.sunDir, 44);
    this.sunLight.target.updateMatrixWorld();

    // 2. Dynamic Ring Gate fly-by bounce light (washes ship hull in warm glow when threading a ring!)
    let nearestGate = null;
    let nearestGateDist = Infinity;
    if (environment && environment.gates) {
      for (const gate of environment.gates) {
        const d = gate.group.position.distanceTo(shipPos);
        if (d < nearestGateDist) {
          nearestGateDist = d;
          nearestGate = gate;
        }
      }
    }

    if (nearestGate && nearestGateDist < 125) {
      // Position local bounce light on the nearest point of the glowing inner ring rim!
      this._tmpPos.subVectors(shipPos, nearestGate.group.position);
      if (this._tmpPos.lengthSq() > 0.01) {
        this._tmpPos.normalize().multiplyScalar(nearestGate.radius * 0.92).add(nearestGate.group.position);
      } else {
        this._tmpPos.copy(nearestGate.group.position);
      }
      this.gateFlybyLight.position.lerp(this._tmpPos, 1 - Math.exp(-8 * dt));
      const proximity = 1.0 - THREE.MathUtils.smoothstep(nearestGateDist, 18, 120);
      this._targetGateIntensity = proximity * (14.0 + nearestGate.pulse * 18.0);
    } else {
      this._targetGateIntensity = 0;
    }
    this.gateFlybyLight.intensity +=
      (this._targetGateIntensity - this.gateFlybyLight.intensity) * (1 - Math.exp(-6 * dt));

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
