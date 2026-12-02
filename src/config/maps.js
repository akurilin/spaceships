import { km, au } from './units.js';

/**
 * First-class Map definitions for DRIFT.
 *
 * Each map defines its own spawn vantage, celestial bodies (including real world-space
 * colossal planets and moons), star/sun optical parameters, atmospheric
 * lighting & planetshine bounce, skybox nebula palette, and spatial megastructure /
 * asteroid / debris layout.
 *
 * Celestials use real-world scale (see units.js): `radius` and `distance` are world units built
 * with km()/au(), and `direction` is the unit vector from the map origin (where the ship spawns)
 * to the body's centre. e.g. Aurelia Prime is Neptune-sized with the spawn ~3,900 km up.
 */
export const MAPS = [
  {
    id: 'aurelia-orbit',
    name: 'Aurelia Orbit',
    subtitle: 'Colossal Low-Orbit Rim',
    tag: 'LOW ORBIT',
    description:
      'Skim the banded cloud tops of the ice giant Aurelia under a distant ivory star, framed by drifting orbital relay wreckage.',
    accent: '#54bcd1',
    spawn: {
      position: [0, 2, 24],
      yaw: 0,
      pitch: 0,
      roll: 0
    },
    fogColor: 0x051829,
    fogDensity: 0.00024,
    sky: {
      deepColor: '#020b18',
      midColor: '#0a304d',
      nebulaWarm: '#2a778f',
      nebulaHot: '#d6e8eb',
      nebulaAccent: '#134d6e',
      nebulaIntensity: 0.72,
      sunDir: [-0.58, 0.24, -0.778],
      sunColor: '#fff6de',
      sunHalo: '#e5b76e',
      sunAngularRadius: 0.0072,
      sunHaloScale: 0.36,
      sunGlowPower: 22.0,
      sunStarburst: 0.65,
      eclipsed: false,
      sunDistanceAu: 1.02
    },
    lights: {
      sunColor: 0xfff1d0,
      sunIntensity: 4.85,
      hemiSky: 0x52b8d9,
      hemiGround: 0x1e2f3d,
      hemiIntensity: 0.48,
      rimColor: 0x64d0eb,
      rimIntensity: 0.68,
      planetBounceColor: 0x5f8ef0,
      planetBounceIntensity: 0.88,
      planetBounceDir: [0.87, -0.43, -0.24]
    },
    clouds: {
      colors: ['#155a75', '#3493ad', '#62b8cc', '#0c3047', '#9dd9e6'],
      opacity: 0.07,
      density: 0.32
    },
    celestials: [
      {
        id: 'aurelia-prime',
        name: 'Aurelia Prime',
        type: 'planet',
        shaderStyle: 'colossal-atmo',
        // Neptune-sized ice giant. Spawn ~3,900 km above the cloud tops, so it fills the same
        // share of sky as before (sin of angular radius ≈ 0.86)
        surfaceStyle: 'gas',
        direction: [3060, -1520, -820],
        distance: km(24622 + 3900),
        radius: km(24622),
        collidable: true,
        // Collision floor ≈ 370 km above the cloud tops
        atmosphereFloorScale: 1.015,
        rotationSpeed: 0.0002,
        cloudRotationSpeed: 0.0002,
        axialTilt: [0.18, 0.0, -0.26],
        seed: 73,
        // Neptune blues with a few warm peach bands echoing the ivory-gold star
        bands: {
          deep: '#3a63c4',
          light: '#8cc2f4',
          accent: '#efc2a8',
          accentAmount: 0.5
        },
        // Dark anticyclone, placed (in the planet's tilted frame) on the sunlit face seen
        // from spawn; size = oval half-extent (east, north) on the unit sphere
        storm: {
          color: '#2a4aa6',
          dir: [-0.99, -0.114, -0.08],
          size: [0.14, 0.075]
        },
        shadowTint: '#0b0c38',
        atmosphere: {
          rayleighInner: '#8cc6ff',
          rayleighOuter: '#2c48c8',
          terminatorColor: '#8a6cff',
          cloudColor: '#f4f8ff',
          cloudShadowColor: '#2a3c94',
          auroraColor: '#7ad8ff',
          auroraSecondary: '#b9a2ff',
          // Haze to ~690 km, cirrus deck ~75 km above the band layer
          shellScale: 1.028,
          cloudScale: 1.003,
          density: 1.0,
          auroraStrength: 0.2,
          stormIntensity: 1.0
        },
        hasRings: false
      },
      {
        id: 'aurelia-moon',
        seed: 574,
        name: 'Vespera',
        type: 'moon',
        shaderStyle: 'classic',
        // Large moon ~1.2× Luna, a bit over half the Earth–Moon distance away
        direction: [480, 960, -2550],
        distance: km(210000),
        radius: km(2100),
        collidable: true,
        rotationSpeed: -0.001,
        baseColor: '#a8c0cc',
        secondaryColor: '#3c5a6b',
        shadowTint: '#061524',
        atmoColor: '#8ae0f2',
        hasRings: false
      },
      {
        id: 'aurelia-giant',
        seed: 911,
        name: 'Thalassa',
        type: 'planet',
        shaderStyle: 'colossal-atmo',
        surfaceStyle: 'gas',
        // Saturn-sized ringed giant on an outer orbit — a point of light until you mini-warp out
        direction: [0.55, 0.15, 0.82],
        distance: au(0.62),
        radius: km(58000),
        collidable: true,
        atmosphereFloorScale: 1.01,
        rotationSpeed: 0.0006,
        cloudRotationSpeed: 0.0007,
        // Rings sit on the equator; this tilt keeps them where the old classic build had them
        axialTilt: [-0.283, 0.0, 0.24],
        // Saturn golds, with full turbulence: eddies, festoons & many thin belts up close
        bands: {
          deep: '#9e8458',
          light: '#f6e8c6',
          accent: '#d29a5c',
          accentAmount: 0.45,
          turbulence: 1.0,
          cirrus: 0.5
        },
        storm: {
          color: '#f2e6c8',
          dir: [0.35, 0.3, 0.89],
          size: [0.06, 0.034]
        },
        shadowTint: '#120c06',
        atmoColor: '#e8d6a8',
        atmosphere: {
          rayleighInner: '#f2deb0',
          rayleighOuter: '#9a7a46',
          terminatorColor: '#e09454',
          cloudColor: '#fbf4e2',
          cloudShadowColor: '#6a5536',
          auroraColor: '#f3d9a0',
          auroraSecondary: '#d8b0ff',
          shellScale: 1.02,
          cloudScale: 1.002,
          density: 0.8,
          auroraStrength: 0.05,
          stormIntensity: 1.0
        },
        hasRings: true,
        ringColor: '#d8c8a0'
      }
    ],
    layout: {
      fieldSeed: 101,
      gates: [
        // Solitary distant orbital relay ring silhouetted high on the port horizon
        { pos: [-225, 132, -540], rot: [0.35, 0.55, 0.42], r: 46 }
      ],
      derelicts: [],
      heroDebris: [
        // Shattered geostationary comms & relay constellation drifting off the port flank
        { id: 'parabolic-relay-dish', pos: [-74, 28, -168], rot: [0.45, 0.72, -0.35], scale: 16, spin: [0.02, 0.03, 0.01] },
        { id: 'cruciform-vox-spire', pos: [-128, -18, -245], rot: [0.22, -0.35, 0.68], scale: 22, spin: [0.01, -0.025, 0.015] },
        { id: 'airlock-docking-collar', pos: [-44, -24, -295], rot: [0.62, 0.48, -0.22], scale: 17, spin: [-0.02, 0.02, 0.025] },
        { id: 'radiator-wing-array', pos: [-162, 54, -335], rot: [-0.28, 0.85, 0.44], scale: 22, spin: [0.015, 0.02, -0.01] },
        { id: 'fractured-ring-arc', pos: [34, 72, -365], rot: [0.35, -0.52, 0.78], scale: 20, spin: [-0.015, -0.018, 0.012] },
        { id: 'command-citadel-spire', pos: [-215, -42, -420], rot: [-0.42, 0.35, -0.58], scale: 20, spin: [0.01, 0.015, -0.02] }
      ],
      heroAsteroids: [],
      asteroidDensity: 0.12,
      asteroidScaleMult: 0.52,
      debrisDensity: 0.34,
      debrisScaleMult: 0.9,
      debrisCategoryWeights: {
        station: 1.0,
        propulsion: 0.85,
        battlefield: 0.35,
        'armada-hull': 0.25
      },
      spawnClearRadius: 95
    },
    megaAccent: 0xf0a642,
    megaHullColor: 0x36596b,
    asteroidColor: 0x4d6775,
    dustColor: 0xd9f0fa,
    bloomStrength: 0.42,
    bloomThreshold: 1.12,
    gradeTint: [0.98, 1.01, 1.04]
  },
  {
    id: 'ochre-drift',
    name: 'Ochre Drift',
    subtitle: 'Shattered Orbital Foundry',
    tag: 'FOUNDRY',
    description:
      'A sprawling ring-gate graveyard adrift in sunlit ochre haze, dense with shattered industrial megastructures.',
    accent: '#f0b43c',
    spawn: {
      position: [0, 2, 24],
      yaw: 0,
      pitch: 0,
      roll: 0
    },
    fogColor: 0x0b2833,
    fogDensity: 0.00058,
    sky: {
      deepColor: '#051d28',
      midColor: '#125a6c',
      nebulaWarm: '#e69b28',
      nebulaHot: '#fae084',
      nebulaAccent: '#c44b19',
      nebulaIntensity: 1.0,
      sunDir: [0.58, 0.36, -0.73],
      sunColor: '#fff2be',
      sunHalo: '#f59c2f',
      sunAngularRadius: 0.036,
      sunHaloScale: 1.0,
      sunGlowPower: 6.0,
      sunStarburst: 0.0,
      eclipsed: false,
      sunDistanceAu: 5.2
    },
    lights: {
      sunColor: 0xffe4a8,
      sunIntensity: 4.35,
      hemiSky: 0x4ca8bd,
      hemiGround: 0x6b3a1c,
      hemiIntensity: 0.42,
      rimColor: 0xff8c3b,
      rimIntensity: 0.38
    },
    clouds: {
      colors: ['#f2b84b', '#d97625', '#1c8a9c', '#45b2b0', '#fae38c'],
      opacity: 0.36,
      density: 1.0
    },
    celestials: [
      {
        id: 'ochre-hero',
        seed: 1785,
        type: 'planet',
        shaderStyle: 'classic',
        // Jupiter-class giant ~263,000 km out
        direction: [460, 190, -820],
        distance: km(263000),
        radius: km(70000),
        collidable: true,
        rotationSpeed: 0.0006,
        baseColor: '#d9b92b',
        secondaryColor: '#916e19',
        shadowTint: '#0d363e',
        atmoColor: '#ffe46b',
        hasRings: false
      },
      {
        id: 'ochre-moon',
        seed: 448,
        type: 'moon',
        shaderStyle: 'classic',
        // Io-sized moon ~23,700 km out
        direction: [-420, 260, -680],
        distance: km(23700),
        radius: km(1800),
        collidable: true,
        rotationSpeed: -0.001,
        baseColor: '#d67e3a',
        secondaryColor: '#7a3118',
        shadowTint: '#0d363e',
        atmoColor: '#ffb573',
        hasRings: false
      }
    ],
    layout: {
      fieldSeed: 202,
      // Signature sweeping hyper-transit highway — first 54u ring aperture is centered cleanly on spawn line so you glide right through!
      gates: [
        { pos: [0, 2, -195], rot: [0.04, 0.06, 0.35], r: 54 },
        { pos: [-98, 32, -390], rot: [-0.22, 0.36, 1.55], r: 48 },
        { pos: [102, -20, -575], rot: [0.32, -0.34, -0.78], r: 50 },
        { pos: [205, 52, -270], rot: [0.18, -1.08, 2.55], r: 44 }
      ],
      derelicts: [
        { pos: [245, 128, -480], rot: [0.55, -0.25, -0.72], scale: 1.15 }
      ],
      heroDebris: [
        // 6 completely distinct orbital foundry structures flanking the wide ring corridor (zero duplicates!)
        { id: 'hangar-gantry-arch', pos: [-112, -22, -210], rot: [0.22, 0.65, -0.32], scale: 22, spin: [0.01, -0.015, 0.01] },
        { id: 'spaceframe-truss-beam', pos: [108, 42, -195], rot: [0.48, -0.42, 0.75], scale: 24, spin: [-0.018, 0.012, 0.015] },
        { id: 'fuel-silo-cluster', pos: [122, -32, -340], rot: [-0.35, 0.55, 0.42], scale: 18, spin: [0.015, 0.02, -0.012] },
        { id: 'armored-cargo-coffin', pos: [-126, 48, -375], rot: [0.62, -0.38, -0.45], scale: 18, spin: [-0.02, -0.015, 0.018] },
        { id: 'airlock-docking-collar', pos: [134, 18, -495], rot: [-0.18, -0.78, 0.28], scale: 22, spin: [0.008, 0.012, -0.008] },
        { id: 'radiator-wing-array', pos: [-108, -52, -480], rot: [0.42, 0.52, -0.65], scale: 24, spin: [-0.012, 0.016, 0.01] }
      ],
      heroAsteroids: [],
      asteroidDensity: 0.36,
      asteroidScaleMult: 0.72,
      debrisDensity: 0.88,
      debrisScaleMult: 1.0,
      debrisCategoryWeights: {
        station: 1.0,
        battlefield: 0.95,
        propulsion: 0.75,
        'armada-hull': 0.45
      },
      spawnClearRadius: 68
    },
    megaAccent: 0xff9a2e,
    megaHullColor: 0x3b6370,
    asteroidColor: 0x607478,
    dustColor: 0xffe7a8,
    bloomStrength: 0.42,
    bloomThreshold: 1.12,
    gradeTint: [1.03, 1.0, 0.96]
  },
  {
    id: 'solar-forge',
    name: 'Solar Forge',
    subtitle: 'Eclipsed Red Corona',
    tag: 'ECLIPSE',
    description:
      'Weave through a treacherous labyrinth of colossal scorched slag-stone monoliths and shattered deep-core mining rigs silhouetted against an eclipsed crimson star.',
    accent: '#ff5d2e',
    spawn: {
      position: [0, 2, 24],
      yaw: 0,
      pitch: 0,
      roll: 0
    },
    fogColor: 0x2d0e0a,
    fogDensity: 0.00062,
    sky: {
      deepColor: '#160607',
      midColor: '#59160d',
      nebulaWarm: '#d93d14',
      nebulaHot: '#ffb845',
      nebulaAccent: '#8a1814',
      nebulaIntensity: 1.0,
      sunDir: [0.46, 0.42, -0.78],
      sunColor: '#ffdc8a',
      sunHalo: '#ff4f17',
      sunAngularRadius: 0.036,
      sunHaloScale: 1.0,
      sunGlowPower: 6.0,
      sunStarburst: 0.0,
      eclipsed: true,
      sunDistanceAu: 0.4
    },
    lights: {
      sunColor: 0xffc878,
      sunIntensity: 4.45,
      hemiSky: 0xe36b38,
      hemiGround: 0x2e506b,
      hemiIntensity: 0.42,
      rimColor: 0x5cc0f0,
      rimIntensity: 0.44
    },
    clouds: {
      colors: ['#f05a1e', '#ffab38', '#a31c10', '#4f161a', '#ffd06b'],
      opacity: 0.36,
      density: 1.0
    },
    celestials: [
      {
        id: 'forge-hero',
        seed: 1505,
        type: 'planet',
        shaderStyle: 'classic',
        // Ringed Saturn-class giant ~238,000 km out
        direction: [-390, 220, -760],
        distance: km(238000),
        radius: km(58000),
        collidable: true,
        rotationSpeed: 0.0006,
        baseColor: '#d64c24',
        secondaryColor: '#7d1e12',
        shadowTint: '#1f0b12',
        atmoColor: '#ff7b3b',
        hasRings: true,
        ringColor: '#f5a356'
      },
      {
        id: 'forge-moon',
        seed: 336,
        type: 'moon',
        shaderStyle: 'classic',
        direction: [210, 120, -690],
        distance: km(22800),
        radius: km(1500),
        collidable: true,
        rotationSpeed: -0.001,
        baseColor: '#e89638',
        secondaryColor: '#8c3d16',
        shadowTint: '#1f0b12',
        atmoColor: '#ffd480',
        hasRings: false
      }
    ],
    layout: {
      fieldSeed: 303,
      // Wide-open scorched canyon flyway framed by colossal flank monoliths & diverse mining-rig wreckage (nothing dead-ahead!)
      gates: [],
      derelicts: [],
      heroAsteroids: [
        // 3 distinct asteroid variants placed strictly off-axis to sculpt a wide crimson canyon without blocking the flight path
        { variant: 0, pos: [-128, 22, -195], rot: [0.35, 0.82, 0.24], scale: [44, 58, 36], spin: [0.005, 0.009, 0.004] },
        { variant: 1, pos: [142, -26, -245], rot: [-0.42, 1.15, -0.32], scale: [54, 40, 48], spin: [-0.007, 0.006, 0.004] },
        { variant: 2, pos: [-38, 108, -320], rot: [0.68, -0.52, 0.45], scale: [64, 30, 42], spin: [0.004, -0.007, 0.005] },
        { variant: 1, pos: [-168, -62, -430], rot: [1.22, 0.48, -0.85], scale: [56, 68, 48], spin: [-0.005, -0.008, 0.004] },
        { variant: 0, pos: [175, 68, -465], rot: [0.18, -1.65, 0.92], scale: [62, 50, 56], spin: [0.004, 0.007, -0.005] }
      ],
      heroDebris: [
        // 8 completely distinct shattered deep-core mining & propulsion structures flanking the open canyon!
        { id: 'plasma-reactor-core', pos: [-68, -32, -165], rot: [0.42, 0.65, -0.28], scale: 16, spin: [0.02, 0.03, -0.015] },
        { id: 'ribbed-thruster-bell', pos: [76, 44, -215], rot: [0.85, -0.32, 0.48], scale: 19, spin: [-0.015, 0.022, 0.018] },
        { id: 'fuel-silo-cluster', pos: [-92, 52, -295], rot: [-0.35, 0.48, 0.62], scale: 18, spin: [0.018, -0.016, 0.02] },
        { id: 'spaceframe-truss-beam', pos: [88, -42, -325], rot: [0.28, 0.92, -0.55], scale: 26, spin: [-0.012, 0.015, -0.014] },
        { id: 'radiator-wing-array', pos: [-56, -58, -385], rot: [0.55, -0.68, 0.25], scale: 22, spin: [0.016, 0.018, 0.012] },
        { id: 'armored-cargo-coffin', pos: [108, 22, -435], rot: [-0.45, 0.35, 0.72], scale: 18, spin: [-0.022, -0.014, 0.016] },
        { id: 'twin-nacelle-pod', pos: [-112, 14, -470], rot: [0.32, 1.15, -0.44], scale: 20, spin: [0.014, -0.02, 0.01] },
        { id: 'hangar-gantry-arch', pos: [62, 76, -510], rot: [-0.24, -0.52, 0.36], scale: 26, spin: [0.008, 0.01, -0.008] }
      ],
      asteroidDensity: 0.82,
      asteroidScaleMult: 1.32,
      debrisDensity: 0.52,
      debrisScaleMult: 0.96,
      debrisCategoryWeights: {
        propulsion: 1.0,
        battlefield: 0.95,
        station: 0.55,
        'armada-hull': 0.3
      },
      spawnClearRadius: 88
    },
    megaAccent: 0xff4219,
    megaHullColor: 0x455261,
    asteroidColor: 0x735147,
    dustColor: 0xffc88a,
    bloomStrength: 0.44,
    bloomThreshold: 1.12,
    gradeTint: [1.06, 0.97, 0.92]
  },
  {
    id: 'viridian-graveyard',
    name: 'Viridian Grave',
    subtitle: 'Emerald Salvage Belt',
    tag: 'SALVAGE',
    description:
      'A ghostly gothic armada graveyard of severed cathedral-hull ribs, shattered battleship prows, and colossal broken spinal dreadnoughts adrift in luminous jade mist.',
    accent: '#48e0a4',
    spawn: {
      position: [0, 2, 24],
      yaw: 0,
      pitch: 0,
      roll: 0
    },
    fogColor: 0x072926,
    fogDensity: 0.00056,
    sky: {
      deepColor: '#031518',
      midColor: '#0e4c45',
      nebulaWarm: '#2c9678',
      nebulaHot: '#e3de74',
      nebulaAccent: '#136e78',
      nebulaIntensity: 1.0,
      sunDir: [-0.48, 0.44, -0.76],
      sunColor: '#f7f5b2',
      sunHalo: '#70d494',
      sunAngularRadius: 0.036,
      sunHaloScale: 1.0,
      sunGlowPower: 6.0,
      sunStarburst: 0.0,
      eclipsed: false,
      sunDistanceAu: 9.5
    },
    lights: {
      sunColor: 0xf7f2a8,
      sunIntensity: 4.3,
      hemiSky: 0x42c2a2,
      hemiGround: 0x164257,
      hemiIntensity: 0.42,
      rimColor: 0xe8e45a,
      rimIntensity: 0.4
    },
    clouds: {
      colors: ['#289977', '#67c496', '#d9d459', '#145966', '#98e0a8'],
      opacity: 0.34,
      density: 1.0
    },
    celestials: [
      {
        id: 'viridian-hero',
        seed: 1855,
        type: 'planet',
        shaderStyle: 'classic',
        // Ringed emerald giant ~220,000 km out
        direction: [-460, 175, -840],
        distance: km(220000),
        radius: km(60000),
        collidable: true,
        rotationSpeed: 0.0006,
        baseColor: '#3f9982',
        secondaryColor: '#174f4c',
        shadowTint: '#061c24',
        atmoColor: '#9cf0c8',
        hasRings: true,
        ringColor: '#c7d979'
      },
      {
        id: 'viridian-moon',
        seed: 518,
        type: 'moon',
        shaderStyle: 'classic',
        direction: [420, 250, -660],
        distance: km(22200),
        radius: km(2000),
        collidable: true,
        rotationSpeed: -0.001,
        baseColor: '#dfd46e',
        secondaryColor: '#7a752c',
        shadowTint: '#061c24',
        atmoColor: '#f7f5a6',
        hasRings: false
      }
    ],
    layout: {
      fieldSeed: 404,
      // Pure gothic fleet graveyard — zero ring gates! Wide unobstructed flyway through 9 distinct warship relics + 1 hero spinal hulk
      gates: [],
      derelicts: [
        { pos: [-198, -48, -320], rot: [0.68, 0.35, 1.12], scale: 1.22 },
        { pos: [165, 142, -590], rot: [-0.48, -0.45, -0.78], scale: 1.32 }
      ],
      heroDebris: [
        // 9 completely unique gothic capital-ship relics flanking a wide, unobstructed central flyway (zero duplicates!)
        { id: 'cathedral-rib-arch', pos: [-68, 18, -185], rot: [0.08, 0.32, -0.14], scale: 30, spin: [0.004, 0.006, -0.003] },
        { id: 'gothic-prow-ram', pos: [-112, 42, -285], rot: [0.28, 0.72, -0.35], scale: 28, spin: [-0.008, 0.012, 0.006] },
        { id: 'command-citadel-spire', pos: [94, -24, -205], rot: [-0.35, -0.48, 0.42], scale: 23, spin: [0.01, -0.012, 0.008] },
        { id: 'broadside-gun-casemate', pos: [88, 44, -315], rot: [0.18, -0.95, 0.24], scale: 24, spin: [-0.012, 0.009, -0.01] },
        { id: 'keel-spine-segment', pos: [-92, -46, -375], rot: [-0.25, 0.58, 0.62], scale: 26, spin: [0.007, 0.01, -0.008] },
        { id: 'ribbed-thruster-bell', pos: [86, -36, -445], rot: [0.75, 0.35, -0.52], scale: 24, spin: [-0.01, -0.008, 0.012] },
        { id: 'curved-armor-plate', pos: [-116, 66, -460], rot: [0.42, -0.65, 0.85], scale: 24, spin: [0.012, 0.01, 0.008] },
        { id: 'sheared-strike-wing', pos: [108, -48, -155], rot: [0.55, 0.42, -0.35], scale: 16, spin: [0.02, -0.018, 0.015] },
        { id: 'turret-barbette-ring', pos: [-74, -28, -128], rot: [0.48, 0.85, -0.42], scale: 13, spin: [-0.022, 0.02, 0.018] }
      ],
      heroAsteroids: [],
      asteroidDensity: 0.16,
      asteroidScaleMult: 0.62,
      debrisDensity: 0.92,
      debrisScaleMult: 1.24,
      debrisCategoryWeights: {
        'armada-hull': 1.0,
        propulsion: 0.92,
        battlefield: 0.95,
        station: 0.32
      },
      spawnClearRadius: 68
    },
    megaAccent: 0xeae844,
    megaHullColor: 0x34696b,
    asteroidColor: 0x4e736c,
    dustColor: 0xd9f7b5,
    bloomStrength: 0.42,
    bloomThreshold: 1.12,
    gradeTint: [0.96, 1.04, 0.99]
  },
  {
    id: 'ember-veil',
    name: 'Ember Veil',
    subtitle: 'Sunset Cumulus Nebula',
    tag: 'NEBULA',
    description:
      'Hang before a towering wall of raymarched nebula cloud lit gold and magenta by a low rose star, then dive straight into it.',
    accent: '#ff6fa8',
    spawn: {
      position: [0, 2, 24],
      yaw: 0,
      pitch: 0,
      roll: 0
    },
    fogColor: 0x1a0a2a,
    fogDensity: 0.00018,
    // Back-lit sunset cumulus: a big amber star sits BEHIND the cloud bank, so the sky around it
    // glows orange-gold and light pokes through thin edges & gaps, while the faces toward the
    // player are lit lavender by the violet sky with indigo crevices between the lobes
    sky: {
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
    },
    lights: {
      sunColor: 0xffa868,
      sunIntensity: 4.4,
      hemiSky: 0xa088e0,
      hemiGround: 0x3a2060,
      hemiIntensity: 0.55,
      rimColor: 0xff7a3a,
      rimIntensity: 0.5
    },
    // Wrap-around sprite haze stays faint so it doesn't fight the real volume
    clouds: {
      colors: ['#c2357f', '#7a2a9a', '#ff8a5a', '#3a1d6e', '#ffb07a'],
      opacity: 0.08,
      density: 0.35
    },
    // Raymarched sunset cumulus cloud bank (additional cloud techniques live in Dev > Volumetric Clouds)
    volumetricClouds: [
      {
        technique: 'cumulus',
        seed: 7,
        shipTint: '#a088e0',
        // Centre of the bank; its front billows sit ~600 u (6 km) ahead of spawn
        center: [0, 1000, -2800],
        // Half-extents of the bounding box: ~100 km wide, ~60 km tall, ~52 km deep
        halfSize: [5000, 3000, 2600],
        // Sunlight through the cloud: mid (went deep) → lit → rim (thin edges). Sky light on the
        // lobes: ambient (open tops) → shadow (crevices & buried regions)
        palette: {
          shadow: '#3a2c7a',
          mid: '#e0482a',
          lit: '#ff8a3a',
          rim: '#ffe2a0'
        },
        ambient: '#b8a0f0',
        sunStrength: 4.0,
        ambientStrength: 1.8,
        // Extinction per world unit inside the densest cloud: high, so surfaces read crisp
        extinction: 0.06
      }
    ],
    celestials: [],
    layout: {
      fieldSeed: 505,
      gates: [],
      derelicts: [],
      heroDebris: [],
      heroAsteroids: [],
      // A sparse rock sprinkle for motion parallax on the approach; no wreckage
      asteroidDensity: 0.08,
      asteroidScaleMult: 0.6,
      debrisDensity: 0.0,
      debrisScaleMult: 1.0,
      spawnClearRadius: 90
    },
    megaAccent: 0xff7a45,
    megaHullColor: 0x4a3a5c,
    asteroidColor: 0x5a4660,
    dustColor: 0xffc2d8,
    bloomStrength: 0.45,
    bloomThreshold: 1.1,
    gradeTint: [1.03, 0.97, 1.02],
    // The shared gothic grade drains colour & pushes shadows blue; keep the sunset saturated
    grade: {
      saturation: 1.0,
      gamma: 1.06,
      shadowTone: [0.96, 0.84, 1.06],
      highlightTone: [1.05, 0.98, 0.9]
    }
  }
];
