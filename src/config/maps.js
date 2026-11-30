/**
 * First-class Map definitions for DRIFT.
 *
 * Each map defines its own spawn vantage, celestial bodies (including real world-space
 * colossal planets and distant parallax moons), star/sun optical parameters, atmospheric
 * lighting & planetshine bounce, skybox nebula palette, and spatial megastructure /
 * asteroid / debris layout.
 */
export const MAPS = [
  {
    id: 'aurelia-orbit',
    name: 'Aurelia Orbit',
    subtitle: 'Colossal Low-Orbit Rim',
    tag: 'LOW ORBIT',
    description:
      'Skim the sunlit exosphere of super-world Aurelia under a distant ivory star, framed by drifting orbital relay wreckage.',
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
      eclipsed: false
    },
    lights: {
      sunColor: 0xfff1d0,
      sunIntensity: 4.85,
      hemiSky: 0x52b8d9,
      hemiGround: 0x1e2f3d,
      hemiIntensity: 0.48,
      rimColor: 0x64d0eb,
      rimIntensity: 0.68,
      planetBounceColor: 0x54c2de,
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
        position: [3060, -1520, -820],
        radius: 3200,
        parallax: 0.0,
        collidable: true,
        atmosphereFloorScale: 1.024,
        rotationSpeed: 0.0014,
        cloudRotationSpeed: 0.0024,
        axialTilt: [0.18, 0.0, -0.26],
        seed: 73,
        // Cohesive cerulean-sapphire ocean, turquoise reefs, weathered bronze-ochre continents & pale ice
        oceanColor: '#0f476e',
        shallowColor: '#2590ad',
        landColor: '#7f705c',
        highlandColor: '#c9b18a',
        polarColor: '#d8e8f0',
        shadowTint: '#031020',
        // Multi-layer atmosphere visually consistent with Aurelia Orbit's cerulean-teal & ivory-gold scheme
        atmosphere: {
          rayleighInner: '#68e2f5',
          rayleighOuter: '#1a5ea8',
          terminatorColor: '#e89b54',
          cloudColor: '#eef5f7',
          cloudShadowColor: '#1b4a66',
          auroraColor: '#6ef5dc',
          auroraSecondary: '#f0cf82',
          shellScale: 1.064,
          cloudScale: 1.005,
          density: 0.92,
          auroraStrength: 0.85,
          stormIntensity: 1.08
        },
        hasRings: false
      },
      {
        id: 'aurelia-moon',
        name: 'Vespera',
        type: 'moon',
        shaderStyle: 'classic',
        position: [480, 960, -2550],
        radius: 82,
        parallax: 0.92,
        collidable: false,
        rotationSpeed: -0.011,
        baseColor: '#a8c0cc',
        secondaryColor: '#3c5a6b',
        shadowTint: '#061524',
        atmoColor: '#8ae0f2',
        hasRings: false
      }
    ],
    layout: {
      gates: [
        { pos: [-165, -28, -320], rot: [0.22, 0.34, 0.48], r: 42 },
        { pos: [-55, 148, -620], rot: [-0.26, -0.38, 1.32], r: 44 }
      ],
      derelicts: [
        { pos: [-365, -95, -540], rot: [0.32, 0.48, -0.58], scale: 1.1 }
      ],
      asteroidDensity: 0.28,
      debrisDensity: 0.32,
      spawnClearRadius: 110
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
      eclipsed: false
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
        type: 'planet',
        shaderStyle: 'classic',
        position: [460, 190, -820],
        radius: 255,
        parallax: 0.93,
        rotationSpeed: 0.008,
        baseColor: '#d9b92b',
        secondaryColor: '#916e19',
        shadowTint: '#0d363e',
        atmoColor: '#ffe46b',
        hasRings: false
      },
      {
        id: 'ochre-moon',
        type: 'moon',
        shaderStyle: 'classic',
        position: [-420, 260, -680],
        radius: 64,
        parallax: 0.91,
        rotationSpeed: -0.014,
        baseColor: '#d67e3a',
        secondaryColor: '#7a3118',
        shadowTint: '#0d363e',
        atmoColor: '#ffb573',
        hasRings: false
      }
    ],
    layout: {
      gates: [
        { pos: [0, 4, -148], rot: [0.22, 0.12, 0.4], r: 42 },
        { pos: [-78, 28, -325], rot: [-0.38, 0.46, 1.9], r: 44 },
        { pos: [65, -12, -495], rot: [0.5, -0.38, -0.9], r: 46 },
        { pos: [175, 42, -265], rot: [0.14, -1.12, 2.6], r: 42 },
        { pos: [-160, -26, -115], rot: [-0.45, 1.05, -2.2], r: 44 }
      ],
      derelicts: [
        { pos: [148, 72, -300], rot: [0.42, 0.25, -0.68], scale: 1.15 },
        { pos: [-188, -35, -365], rot: [-0.35, 0.5, 0.85], scale: 1.05 },
        { pos: [35, 145, -545], rot: [0.78, -0.3, 0.52], scale: 1.35 }
      ],
      asteroidDensity: 1.0,
      debrisDensity: 1.0,
      spawnClearRadius: 48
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
      'Weave through scorched slag-stone asteroids and tilted foundry rings silhouetted against an eclipsed crimson star.',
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
      eclipsed: true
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
        type: 'planet',
        shaderStyle: 'classic',
        position: [-390, 220, -760],
        radius: 215,
        parallax: 0.93,
        rotationSpeed: 0.008,
        baseColor: '#d64c24',
        secondaryColor: '#7d1e12',
        shadowTint: '#1f0b12',
        atmoColor: '#ff7b3b',
        hasRings: true,
        ringColor: '#f5a356'
      },
      {
        id: 'forge-moon',
        type: 'moon',
        shaderStyle: 'classic',
        position: [210, 120, -690],
        radius: 48,
        parallax: 0.91,
        rotationSpeed: -0.014,
        baseColor: '#e89638',
        secondaryColor: '#8c3d16',
        shadowTint: '#1f0b12',
        atmoColor: '#ffd480',
        hasRings: false
      }
    ],
    layout: {
      gates: [
        { pos: [18, -8, -165], rot: [-0.32, 0.25, 1.15], r: 44 },
        { pos: [110, 44, -345], rot: [0.46, -0.52, -0.65], r: 46 },
        { pos: [-55, -24, -475], rot: [-0.18, 0.72, 2.3], r: 42 },
        { pos: [-165, 58, -240], rot: [0.55, 0.85, -1.8], r: 44 }
      ],
      derelicts: [
        { pos: [-145, 92, -325], rot: [0.58, -0.35, 0.92], scale: 1.2 },
        { pos: [185, -52, -410], rot: [-0.48, 0.62, -0.45], scale: 1.3 }
      ],
      asteroidDensity: 1.0,
      debrisDensity: 0.85,
      spawnClearRadius: 48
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
      'A ghostly hulk cemetery of colossal spinal vessels and fractured hulls drifting through luminous jade mist.',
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
      eclipsed: false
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
        type: 'planet',
        shaderStyle: 'classic',
        position: [-460, 175, -840],
        radius: 265,
        parallax: 0.93,
        rotationSpeed: 0.008,
        baseColor: '#3f9982',
        secondaryColor: '#174f4c',
        shadowTint: '#061c24',
        atmoColor: '#9cf0c8',
        hasRings: true,
        ringColor: '#c7d979'
      },
      {
        id: 'viridian-moon',
        type: 'moon',
        shaderStyle: 'classic',
        position: [420, 250, -660],
        radius: 74,
        parallax: 0.91,
        rotationSpeed: -0.014,
        baseColor: '#dfd46e',
        secondaryColor: '#7a752c',
        shadowTint: '#061c24',
        atmoColor: '#f7f5a6',
        hasRings: false
      }
    ],
    layout: {
      gates: [
        { pos: [-42, 16, -185], rot: [0.34, -0.28, -0.75], r: 44 },
        { pos: [95, -22, -370], rot: [-0.42, 0.55, 1.65], r: 46 },
        { pos: [-110, 48, -510], rot: [0.25, -0.9, 0.45], r: 42 }
      ],
      derelicts: [
        { pos: [125, 38, -245], rot: [0.28, 0.6, -0.82], scale: 1.2 },
        { pos: [-155, -48, -320], rot: [-0.52, 0.3, 1.05], scale: 1.15 },
        { pos: [20, 128, -460], rot: [0.85, -0.22, 0.4], scale: 1.35 },
        { pos: [215, -75, -560], rot: [-0.25, -0.75, 0.65], scale: 1.1 }
      ],
      asteroidDensity: 0.72,
      debrisDensity: 1.0,
      spawnClearRadius: 52
    },
    megaAccent: 0xeae844,
    megaHullColor: 0x34696b,
    asteroidColor: 0x4e736c,
    dustColor: 0xd9f7b5,
    bloomStrength: 0.42,
    bloomThreshold: 1.12,
    gradeTint: [0.96, 1.04, 0.99]
  }
];
