export const SECTORS = [
  {
    id: 'ochre-drift',
    name: 'Ochre Drift',
    subtitle: 'Shattered Orbital Foundry',
    accent: '#f0b43c',
    fogColor: 0x0b2833,
    fogDensity: 0.00058,
    sky: {
      deepColor: '#051d28',
      midColor: '#125a6c',
      nebulaWarm: '#e69b28',
      nebulaHot: '#fae084',
      nebulaAccent: '#c44b19',
      sunDir: [0.58, 0.36, -0.73],
      sunColor: '#fff2be',
      sunHalo: '#f59c2f',
      eclipsed: false
    },
    lights: {
      sunColor: 0xffe4a8,
      sunIntensity: 2.25,
      hemiSky: 0x4ca8bd,
      hemiGround: 0x6b3a1c,
      hemiIntensity: 1.15,
      rimColor: 0xff8c3b,
      rimIntensity: 1.15
    },
    clouds: {
      colors: ['#f2b84b', '#d97625', '#1c8a9c', '#45b2b0', '#fae38c'],
      opacity: 0.36
    },
    heroPlanet: {
      position: [460, 190, -820],
      radius: 255,
      baseColor: '#d9b92b',
      secondaryColor: '#916e19',
      shadowTint: '#0d363e',
      atmoColor: '#ffe46b',
      hasRings: false
    },
    secondMoon: {
      position: [-420, 260, -680],
      radius: 64,
      baseColor: '#d67e3a',
      secondaryColor: '#7a3118',
      atmoColor: '#ffb573'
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
    accent: '#ff5d2e',
    fogColor: 0x2d0e0a,
    fogDensity: 0.00062,
    sky: {
      deepColor: '#160607',
      midColor: '#59160d',
      nebulaWarm: '#d93d14',
      nebulaHot: '#ffb845',
      nebulaAccent: '#8a1814',
      sunDir: [0.46, 0.42, -0.78],
      sunColor: '#ffdc8a',
      sunHalo: '#ff4f17',
      eclipsed: true
    },
    lights: {
      sunColor: 0xffc878,
      sunIntensity: 2.3,
      hemiSky: 0xe36b38,
      hemiGround: 0x2e506b,
      hemiIntensity: 1.15,
      rimColor: 0x5cc0f0,
      rimIntensity: 1.2
    },
    clouds: {
      colors: ['#f05a1e', '#ffab38', '#a31c10', '#4f161a', '#ffd06b'],
      opacity: 0.36
    },
    heroPlanet: {
      position: [-390, 220, -760],
      radius: 215,
      baseColor: '#d64c24',
      secondaryColor: '#7d1e12',
      shadowTint: '#1f0b12',
      atmoColor: '#ff7b3b',
      hasRings: true,
      ringColor: '#f5a356'
    },
    secondMoon: {
      position: [210, 120, -690],
      radius: 48,
      baseColor: '#e89638',
      secondaryColor: '#8c3d16',
      atmoColor: '#ffd480'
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
    accent: '#48e0a4',
    fogColor: 0x072926,
    fogDensity: 0.00056,
    sky: {
      deepColor: '#031518',
      midColor: '#0e4c45',
      nebulaWarm: '#2c9678',
      nebulaHot: '#e3de74',
      nebulaAccent: '#136e78',
      sunDir: [-0.48, 0.44, -0.76],
      sunColor: '#f7f5b2',
      sunHalo: '#70d494',
      eclipsed: false
    },
    lights: {
      sunColor: 0xf7f2a8,
      sunIntensity: 2.2,
      hemiSky: 0x42c2a2,
      hemiGround: 0x164257,
      hemiIntensity: 1.15,
      rimColor: 0xe8e45a,
      rimIntensity: 1.15
    },
    clouds: {
      colors: ['#289977', '#67c496', '#d9d459', '#145966', '#98e0a8'],
      opacity: 0.34
    },
    heroPlanet: {
      position: [-460, 175, -840],
      radius: 265,
      baseColor: '#3f9982',
      secondaryColor: '#174f4c',
      shadowTint: '#061c24',
      atmoColor: '#9cf0c8',
      hasRings: true,
      ringColor: '#c7d979'
    },
    secondMoon: {
      position: [420, 250, -660],
      radius: 74,
      baseColor: '#dfd46e',
      secondaryColor: '#7a752c',
      atmoColor: '#f7f5a6'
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
