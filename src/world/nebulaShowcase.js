import * as THREE from 'three';
import { VolumetricNebula } from './volumetricNebula.js';

/**
 * Ship-free Developer Test Arena for Volumetric Cloud / Nebula Techniques.
 *
 * Places the raymarched nebula techniques (Cloudflight & Emissive) in a clean deep-space arena so
 * developers can ghost-spectate freely (WASD / QE / Shift / Alt / wheel / 0-2 hotkeys) through,
 * around, and underneath each technique without loading ships or going through the flight loop.
 */

// Sunset skybox config matching Ember Veil
export const NEBULA_SUNSET_SKY = {
  deepColor: '#140a28',
  midColor: '#3c1650',
  nebulaWarm: '#ff6a3a',
  nebulaHot: '#ffc878',
  nebulaAccent: '#7a2a8a',
  nebulaIntensity: 1.0,
  sunDir: [0.3, 0.32, -0.9],
  sunColor: '#fff0d0',
  sunHalo: '#ff7a2a',
  sunAngularRadius: 0.018,
  sunHaloScale: 1.0,
  sunGlowPower: 3.2,
  sunStarburst: 0.0,
  eclipsed: false,
  sunDistanceAu: 0.7
};

// Pure dark starfield backdrop for inspecting raw volumetric shader output & edge alpha in isolation
export const NEBULA_DEEP_SPACE_SKY = {
  deepColor: '#02040a',
  midColor: '#050814',
  nebulaWarm: '#0b1024',
  nebulaHot: '#161f38',
  nebulaAccent: '#070b1a',
  nebulaIntensity: 0.12,
  sunDir: [0.3, 0.32, -0.9],
  sunColor: '#c8d4f0',
  sunHalo: '#182442',
  sunAngularRadius: 0.002,
  sunHaloScale: 0.12,
  sunGlowPower: 28.0,
  sunStarburst: 0.0,
  eclipsed: false,
  sunDistanceAu: 4.0
};

export const NEBULA_SUNSET_GRADE = {
  saturation: 1.0,
  gamma: 1.06,
  shadowTone: [0.96, 0.84, 1.06],
  highlightTone: [1.05, 0.98, 0.9]
};

// Remaining volumetric cloud techniques arranged with wide clearance so neither blocks the other
const ARENA_VOLUMES = [
  {
    id: 'cloudflight',
    key: '1',
    label: 'Cloudflight',
    callsign: 'CLOUDFLIGHT CANYONS',
    name: 'Two-stage SDF pre-march + fringe-lit sinuous canyons & pentagonal lens flare',
    boxColor: 0x70a8ff,
    spec: {
      technique: 'cloudflight',
      seed: 42,
      center: [0, -450, 7200],
      halfSize: [4200, 1600, 3400],
      scale: 52,
      deckOffset: 360,
      yaw: 0.0,
      moodY: 0.06,
      colorShift: 0.0,
      light: { position: [500, 760, 4000], corona: 1.0, flare: 0.72 },
      shipTint: '#6c74c8'
    },
    pose: {
      position: [-250, 140, 3800],
      lookAt: [450, 180, 11200]
    }
  },
  {
    id: 'emissive',
    key: '2',
    label: 'Emissive',
    callsign: 'EMISSIVE GAS',
    name: 'Ridged-FBM glowing filaments & dark dust lanes around an embedded star',
    boxColor: 0xff5c9a,
    spec: {
      technique: 'emissive',
      center: [-9500, 900, -2400],
      radius: 4000,
      starOffset: [350, -220, 160],
      colors: { hot: '#fff1d6', warm: '#ff5c9a', cool: '#5634d0', star: '#fff4e0' },
      emission: 0.006,
      absorption: 0.0015,
      glow: 1.2,
      shipTint: '#ff7ab0'
    },
    pose: {
      position: [-2600, 900, -400],
      lookAt: [-9500, 900, -2400]
    }
  }
];

export const NEBULA_SUNSET_SECTOR = {
  id: 'dev-nebula-sunset',
  fogColor: 0x1a0a2a,
  fogDensity: 0.00012,
  sky: NEBULA_SUNSET_SKY,
  lights: {
    sunColor: 0xffa868,
    sunIntensity: 4.4,
    hemiSky: 0xa088e0,
    hemiGround: 0x3a2060,
    hemiIntensity: 0.55,
    rimColor: 0xff7a3a,
    rimIntensity: 0.5
  },
  bloomStrength: 0.45,
  bloomThreshold: 1.1,
  gradeTint: [1.03, 0.97, 1.02],
  grade: NEBULA_SUNSET_GRADE,
  volumetricClouds: ARENA_VOLUMES.map((v) => v.spec)
};

export const NEBULA_DEEP_SPACE_SECTOR = {
  id: 'dev-nebula-space',
  fogColor: 0x03050c,
  fogDensity: 0.0,
  sky: NEBULA_DEEP_SPACE_SKY,
  lights: {
    sunColor: 0xd0dcff,
    sunIntensity: 2.0,
    hemiSky: 0x3a4868,
    hemiGround: 0x101624,
    hemiIntensity: 0.4,
    rimColor: 0x4a6090,
    rimIntensity: 0.3
  },
  bloomStrength: 0.32,
  bloomThreshold: 1.15,
  gradeTint: [1.0, 1.0, 1.0]
};

export class NebulaeShowcaseEnvironment {
  constructor(scene, renderer, isMobile = false) {
    this.viewId = 'nebulae';
    this.badge = 'VOLUMETRIC CLOUDS';
    this.supportsEngines = false;
    this.supportsWireframe = true; // Toggles translucent 3D bounding-box guides around each volume
    this.defaultLighting = 'studio'; // 'studio' = Sunset sky, 'gothic' = Deep Space sky

    this.scene = scene;
    this.renderer = renderer;
    this.isMobile = isMobile;

    this.root = new THREE.Group();
    this.root.name = 'NebulaeShowcaseRoot';
    this.root.visible = false;
    this.scene.add(this.root);

    this.built = false;
    this.wireframe = false;
    this.nebula = null;
    this.boundsGroup = null;
    this.studioEnvRT = null;
    this.fogColor = new THREE.Color(NEBULA_SUNSET_SECTOR.fogColor);
    this.fogDensity = 0;

    this.bays = ARENA_VOLUMES.map((entry) => ({
      id: entry.id,
      callsign: entry.callsign,
      name: entry.name,
      position: new THREE.Vector3(...entry.spec.center),
      focusPosition: new THREE.Vector3(...entry.pose.position),
      focusLookAt: new THREE.Vector3(...entry.pose.lookAt)
    }));

    this.focusPresets = [
      { id: 'all', key: '0', label: 'Hub' },
      ...ARENA_VOLUMES.map((entry) => ({
        id: entry.id,
        key: entry.key,
        label: entry.label
      }))
    ];
  }

  ensureBuilt() {
    if (this.built) return;
    this.nebula = new VolumetricNebula(this.renderer, { isMobile: this.isMobile });
    this.nebula.setMap(NEBULA_SUNSET_SECTOR);
    this._buildBoundingBoxGuides();
    this.built = true;
  }

  async ensureBuiltAsync(onProgress, yieldFn) {
    if (this.built) return;
    onProgress?.(30, 'Generating volumetric cloud noise textures...');
    await yieldFn?.();
    this.nebula = new VolumetricNebula(this.renderer, { isMobile: this.isMobile });
    onProgress?.(62, 'Initializing Cloudflight & Emissive volumes...');
    await yieldFn?.();
    this.nebula.setMap(NEBULA_SUNSET_SECTOR);
    onProgress?.(86, 'Building volume bounding-box guides...');
    await yieldFn?.();
    this._buildBoundingBoxGuides();
    this.built = true;
  }

  _buildBoundingBoxGuides() {
    this.boundsGroup = new THREE.Group();
    this.boundsGroup.visible = this.wireframe;
    this.nebula.volumes.forEach((vol, i) => {
      const entry = ARENA_VOLUMES[i];
      const boxGeo = new THREE.BoxGeometry(vol.halfSize.x * 2, vol.halfSize.y * 2, vol.halfSize.z * 2);
      const edges = new THREE.EdgesGeometry(boxGeo);
      boxGeo.dispose();
      const mat = new THREE.LineBasicMaterial({
        color: entry?.boxColor ?? 0x88ccff,
        transparent: true,
        opacity: 0.48,
        depthWrite: false
      });
      const lines = new THREE.LineSegments(edges, mat);
      lines.position.copy(vol.center);
      lines.frustumCulled = false;
      this.boundsGroup.add(lines);
    });
    this.root.add(this.boundsGroup);
  }

  setVisible(visible) {
    this.root.visible = visible;
  }

  setStudioLightingActive() {
    // Skybox backdrop & grading are handled in syncVisualPipeline() using farScene skybox
  }

  setShadowsEnabled() {}

  setRotationAngle() {}

  setWireframe(enabled) {
    this.wireframe = Boolean(enabled);
    if (this.boundsGroup) this.boundsGroup.visible = this.wireframe;
  }

  getOverviewPose() {
    // Classic distant backlit cloud-bank silhouette view of Cloudflight
    return {
      position: new THREE.Vector3(0, 80, -1600),
      lookAt: new THREE.Vector3(0, -160, 7200)
    };
  }

  getFocusPose(id) {
    const bay = this.bays.find((b) => b.id === id);
    if (!bay) return this.getOverviewPose();
    return {
      position: bay.focusPosition.clone(),
      lookAt: bay.focusLookAt.clone()
    };
  }

  getNearestBay(worldPos) {
    let best = this.bays[0];
    let bestD = Infinity;
    for (const bay of this.bays) {
      const d = bay.position.distanceToSquared(worldPos);
      if (d < bestD) {
        bestD = d;
        best = bay;
      }
    }
    return best;
  }

  update() {}
}
