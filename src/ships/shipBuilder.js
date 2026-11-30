import * as THREE from 'three';
import { createHullPBRSet, createWingDecalPBR } from '../textures/proceduralTextures.js';
import { mergeStaticMeshes } from '../rendering/mergeStaticMeshes.js';
import { ShipShieldEffect } from './shieldEffect.js';
import {
  makeChamferedRectRing,
  createLoftedHull,
  createSweptAirfoilWing,
  createDetailedThruster,
  createPipeRun,
  createRailCannon,
  createSensorDish,
  createRadiatorBank,
  createDetailedCockpit,
  createPressurizedTank,
  refineShipGeometry
} from './greebleKit.js';

export const SHIP_ROSTER = [
  {
    id: 'wing60',
    callsign: 'WING-60',
    name: 'Valkyrie Interceptor',
    lore: 'Swept-wing frontier striker with quad outboard boosters and solar-gold drive.',
    accent: '#f05023',
    trailColor: 0xffe440,
    trailCore: 0xffffff,
    stats: { speed: 84, agility: 86, stability: 90 },
    handling: {
      cruiseSpeed: 42,
      boostSpeed: 92,
      pitchRate: 1.58,
      yawRate: 1.52,
      maxBank: 1.02,
      rollRate: 4.2
    }
  },
  {
    id: 'wasp04',
    callsign: 'WASP-04',
    name: 'Hazard Lance',
    lore: 'High-velocity striped needle scout with forward sensor spear and cyan ion thrust.',
    accent: '#f5d218',
    trailColor: 0x38f2ff,
    trailCore: 0xeaffff,
    stats: { speed: 96, agility: 92, stability: 78 },
    handling: {
      cruiseSpeed: 48,
      boostSpeed: 108,
      pitchRate: 1.78,
      yawRate: 1.72,
      maxBank: 1.18,
      rollRate: 5.0
    }
  },
  {
    id: 'crescent77',
    callsign: 'CRESCENT-77',
    name: 'Scythe Recon',
    lore: 'Asymmetric crescent-wing explorer with twin exposed turbine rings and plasma beam.',
    accent: '#a9e6f5',
    trailColor: 0x99f0ff,
    trailCore: 0xffffff,
    stats: { speed: 88, agility: 95, stability: 85 },
    handling: {
      cruiseSpeed: 45,
      boostSpeed: 98,
      pitchRate: 1.72,
      yawRate: 1.66,
      maxBank: 1.12,
      rollRate: 4.8
    }
  }
];

const PAINT_CLEARCOAT = 0.35;
// Throttle at which engines count as fully lit (matches engineLit() in exhaustEffects.js)
const ENGINE_LIT_THROTTLE = 0.12;
const PAINT_CLEARCOAT_ROUGHNESS = 0.32;

function makeShipMaterials(palette) {
  const hullPBR = createHullPBRSet({ refined: true, ...palette.hullTexOpts });
  // Physical material with a light clear coat: painted hull panels get a sharp secondary
  // specular sheen over the rough base paint, which sells "real aircraft paint" vs plastic
  const hullMat = new THREE.MeshPhysicalMaterial({
    clearcoat: PAINT_CLEARCOAT,
    clearcoatRoughness: PAINT_CLEARCOAT_ROUGHNESS,
    map: hullPBR.map,
    normalMap: hullPBR.normalMap,
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap: hullPBR.roughnessMap,
    metalnessMap: hullPBR.metalnessMap,
    roughness: palette.roughness ?? 0.92,
    metalness: palette.metalness ?? 0.85
  });

  const accentMat = new THREE.MeshPhysicalMaterial({
    clearcoat: PAINT_CLEARCOAT,
    clearcoatRoughness: PAINT_CLEARCOAT_ROUGHNESS,
    color: palette.accentHex,
    normalMap: hullPBR.normalMap,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughness: 0.44,
    metalness: 0.28
  });

  const darkMetal = new THREE.MeshStandardMaterial({
    color: palette.darkHex || 0x2f3b45,
    normalMap: hullPBR.normalMap,
    normalScale: new THREE.Vector2(0.95, 0.95),
    roughness: 0.44,
    metalness: 0.78
  });

  const gunmetal = new THREE.MeshStandardMaterial({
    color: 0x4b5763,
    normalMap: hullPBR.normalMap,
    normalScale: new THREE.Vector2(0.65, 0.65),
    roughness: 0.34,
    metalness: 0.88
  });

  const chrome = new THREE.MeshStandardMaterial({
    color: 0x95a5b0,
    roughness: 0.22,
    metalness: 0.95
  });

  // Tinted clearcoat glass without `transmission` (which would force Three.js to run a
  // second full-scene opaque render pass every frame just for the cockpit canopy).
  const canopyMat = new THREE.MeshPhysicalMaterial({
    color: palette.canopyColor || 0x102836,
    emissive: palette.canopyEmissive || 0x0b1f29,
    emissiveIntensity: 0.45,
    roughness: 0.06,
    metalness: 0.15,
    transparent: true,
    opacity: 0.64,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    envMapIntensity: 1.35
  });

  const glowMat = new THREE.MeshBasicMaterial({
    color: palette.engineGlowHex
  });

  const beaconMat = new THREE.MeshBasicMaterial({
    color: palette.beaconHex || 0xff4c24
  });

  return {
    hullMat,
    accentMat,
    darkMetal,
    gunmetal,
    chrome,
    frameMat: palette.frameMatHex
      ? new THREE.MeshStandardMaterial({ color: palette.frameMatHex, roughness: 0.42, metalness: 0.35 })
      : darkMetal,
    canopyMat,
    glowMat,
    beaconMat
  };
}

/**
 * Helper to create a swept beveled vertical stabilizer fin.
 */
function createSweptFin(rootLen, tipLen, height, sweepBack, thickness, mat) {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(rootLen, 0);
  shape.lineTo(rootLen + sweepBack, height);
  shape.lineTo(rootLen + sweepBack - tipLen, height);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: thickness * 0.35,
    bevelSize: thickness * 0.28,
    bevelSegments: 2
  });
  // Rotate so shape X runs along +Z (aft) and shape Y runs along +Y (up)
  geo.rotateY(-Math.PI / 2);
  geo.translate(thickness * 0.5, 0, -rootLen * 0.5);
  // Normalize UVs onto 0..1 so normal/panel textures scale cleanly without micro-tiling
  const uv = geo.attributes.uv;
  if (uv) {
    const scale = 1.0 / Math.max(rootLen + sweepBack, height, 1);
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, uv.getX(i) * scale, uv.getY(i) * scale);
    }
    uv.needsUpdate = true;
  }
  return new THREE.Mesh(geo, mat);
}

/**
 * Long cylindrical engine pod running forward over the wing from a thruster, like the
 * booster nacelles in HX_J6_iX0AE9BR2: smooth lathe body, intake lip, painted band.
 * @param enginePos   position of the thruster group (nacelle attaches to its front)
 * @param radius      thruster radius; pod is slightly slimmer
 * @param engineLen   thruster length (its cowl starts at -0.65 × length)
 * @param podLen      how far forward the pod extends
 */
function addEngineNacelle(parent, enginePos, radius, engineLen, podLen, mats, accentBand) {
  const r = radius * 0.94;
  // Profile along lathe Y (later rotated so +Y → -Z, i.e. forward)
  const profile = [
    [r * 0.62, 0.0],
    [r * 0.82, podLen * 0.02],
    [r * 0.9, podLen * 0.06], // rounded intake lip
    [r * 0.97, podLen * 0.2],
    [r * 1.0, podLen * 0.55],
    [r * 0.98, podLen * 0.9],
    [r * 0.96, podLen]
  ].map(([x, y]) => new THREE.Vector2(x, y));
  // Smooth the profile so the pod has no visible bands
  const smooth = new THREE.SplineCurve(profile).getPoints(32);
  const geo = new THREE.LatheGeometry(smooth, 48);
  geo.rotateX(-Math.PI / 2); // lathe +Y → -Z
  const pod = new THREE.Mesh(geo, mats.hullMat);
  // Rear of pod meets the thruster cowl front
  const rearZ = enginePos.z - engineLen * 0.62;
  // After the flip below the intake is at local z=0 and the rear at +podLen, so the origin
  // goes podLen ahead of the rear: intake at rearZ - podLen, rear flush with the cowl
  pod.rotation.y = Math.PI;
  pod.position.set(enginePos.x, enginePos.y, rearZ - podLen);
  parent.add(pod);

  // Dark intake throat
  const throat = new THREE.Mesh(new THREE.CircleGeometry(r * 0.62, 32), mats.darkMetal);
  throat.position.set(enginePos.x, enginePos.y, rearZ - podLen + 0.02);
  throat.rotation.y = Math.PI;
  parent.add(throat);

  // Painted livery band around the pod
  const band = new THREE.Mesh(
    new THREE.CylinderGeometry(r * 1.012, r * 1.012, podLen * 0.22, 48, 1, true),
    accentBand ? mats.accentMat : mats.darkMetal
  );
  band.rotation.x = Math.PI / 2;
  band.position.set(enginePos.x, enginePos.y, rearZ - podLen * 0.38);
  parent.add(band);
}

/**
 * =========================================================================
 * SHIP 1: WING-60 ("Valkyrie Interceptor") — Hyperrealistic HX_J6_iX0AE9BR2
 * =========================================================================
 */
function buildWing60() {
  const root = new THREE.Group();
  const plumes = [];
  const trailAnchors = [];

  const mats = makeShipMaterials({
    hullTexOpts: {
      baseColor: '#d9dde0',
      accentColor: '#e03e1a',
      darkColor: '#29343e',
      stripeStyle: 'wing60',
      seed: 60
    },
    accentHex: 0xe03e1a,
    darkHex: 0x303c47,
    canopyColor: 0x0e2a38,
    canopyEmissive: 0x164254,
    engineGlowHex: 0xfff066,
    beaconHex: 0xff3d1a
  });

  const wingDecalPBR = createWingDecalPBR({
    baseColor: '#dbe0e3',
    stripeColor: '#e03e1a',
    tipColor: '#252f38',
    number: '60',
    numberColor: '#13181d'
  });
  const portWingMat = new THREE.MeshStandardMaterial({
    map: wingDecalPBR.map,
    normalMap: wingDecalPBR.normalMap,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughness: 0.52,
    metalness: 0.35
  });

  // 1. Sculpted multi-station lofted fuselage (tapered aerospace chine body!)
  const fuselageGeo = createLoftedHull(
    [
      { z: 2.35, ring: makeChamferedRectRing(1.58, 1.05, 0.32, 0.0, 0.86) },
      { z: 1.0, ring: makeChamferedRectRing(1.88, 1.18, 0.3, 0.02, 0.82) },
      { z: -0.9, ring: makeChamferedRectRing(1.78, 1.12, 0.32, 0.0, 0.78) },
      { z: -2.6, ring: makeChamferedRectRing(1.36, 0.88, 0.35, -0.05, 0.76) },
      { z: -4.2, ring: makeChamferedRectRing(0.86, 0.58, 0.36, -0.1, 0.8) },
      { z: -5.35, ring: makeChamferedRectRing(0.36, 0.3, 0.4, -0.12, 0.9) }
    ],
    { uvScale: 0.22 }
  );
  root.add(new THREE.Mesh(fuselageGeo, mats.hullMat));

  // Armored red nose sensor cone & forward probe
  const noseCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.28, 0.55, 14), mats.accentMat);
  noseCollar.rotation.x = Math.PI / 2;
  noseCollar.position.set(0, -0.12, -5.58);
  root.add(noseCollar);

  const pitot = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.045, 0.95, 8), mats.chrome);
  pitot.rotation.x = Math.PI / 2;
  pitot.position.set(0, -0.12, -6.28);
  root.add(pitot);

  // Sculpted side fuselage intake nacelles & layered cheek armor
  for (const side of [-1, 1]) {
    const intakeGeo = createLoftedHull(
      [
        { z: 1.5, ring: makeChamferedRectRing(0.62, 0.68, 0.28, 0, 0.85) },
        { z: -0.6, ring: makeChamferedRectRing(0.72, 0.74, 0.26, 0, 0.85) },
        { z: -2.35, ring: makeChamferedRectRing(0.56, 0.58, 0.25, -0.04, 0.88) }
      ],
      { uvScale: 0.3 }
    );
    const intake = new THREE.Mesh(intakeGeo, mats.darkMetal);
    intake.position.set(side * 1.12, -0.06, 0);
    root.add(intake);

    // Painted intake fairing strake: a slim lofted blade that blends into the cheek,
    // replacing the old orange box slab
    const strakeGeo = createLoftedHull(
      [
        { z: 0.1, ring: makeChamferedRectRing(0.08, 0.03, 0.45, 0, 1) },
        { z: -0.6, ring: makeChamferedRectRing(0.6, 0.09, 0.45, 0, 0.9) },
        { z: -1.5, ring: makeChamferedRectRing(0.56, 0.08, 0.45, 0, 0.9) },
        { z: -2.0, ring: makeChamferedRectRing(0.1, 0.03, 0.45, 0, 1) }
      ],
      { uvScale: 0.4 }
    );
    const lip = new THREE.Mesh(strakeGeo, mats.accentMat);
    lip.position.set(side * 1.14, 0.36, 0);
    root.add(lip);

    // Recessed slotted intake louvers on fuselage sides
    const rad = createRadiatorBank(0.24, 0.42, 1.35, 7, mats);
    rad.position.set(side * 1.44, -0.08, 0.15);
    root.add(rad);

    // Braided external coolant pipes running from engine bay to forward avionics!
    const pipe = createPipeRun(
      [
        [side * 0.68, 0.46, 1.55],
        [side * 0.78, 0.56, 0.1],
        [side * 0.68, 0.44, -1.4],
        [side * 0.48, 0.28, -2.5]
      ],
      0.062,
      mats.gunmetal
    );
    root.add(pipe);

    // Ventral pressurized auxiliary fuel tank pods
    const tank = createPressurizedTank(0.22, 1.35, mats);
    tank.position.set(side * 0.62, -0.58, -0.55);
    root.add(tank);

    // Twin side-mounted rear turbo-exhaust tail cones (seen flanking main engine in HX_J6_iX0AE9BR2!)
    const sideCone = new THREE.Mesh(new THREE.ConeGeometry(0.32, 1.25, 14), mats.gunmetal);
    sideCone.rotation.x = Math.PI / 2;
    sideCone.position.set(side * 0.92, 0.1, 2.32);
    root.add(sideCone);
  }

  // Forward starboard articulated sensor radar dish (prominent on nose in HX_J6_iX0AE9BR2!)
  const dish = createSensorDish(0.32, mats);
  dish.position.set(0.68, 0.34, -3.2);
  dish.rotation.y = -0.35;
  dish.rotation.x = 0.18;
  root.add(dish);

  // Detailed cockpit assembly with armored glass canopy, pilot & glowing HUD
  const cockpit = createDetailedCockpit({
    width: 0.98,
    height: 0.64,
    length: 2.05,
    mats,
    visorColor: 0xff8224
  });
  cockpit.position.set(0, 0.56, -1.95);
  root.add(cockpit);

  // Dorsal spine radiator ridge behind cockpit
  const spineRad = createRadiatorBank(0.64, 0.24, 1.75, 8, mats);
  spineRad.position.set(0, 0.62, 0.35);
  root.add(spineRad);

  // 2. Sculpted Swept Airfoil Wings + Armored Overlays + Quad Outboard Multi-Petal Engines!
  for (const side of [-1, 1]) {
    const isPort = side === -1;
    const wingGroup = new THREE.Group();

    const wingGeo = createSweptAirfoilWing({
      side,
      span: 5.85,
      rootChord: 2.85,
      tipChord: 1.15,
      rootThick: 0.36,
      tipThick: 0.13,
      sweepZ: 1.65,
      dihedralY: -0.14,
      segments: 8
    });
    const wingMesh = new THREE.Mesh(wingGeo, isPort ? portWingMat : mats.hullMat);
    wingMesh.position.set(side * 1.1, 0.0, 0.15);
    wingGroup.add(wingMesh);

    // (Bolt-on armor slabs removed: the reference wing is a clean painted surface, and
    // the slabs read as Lego bricks. Livery stripes come from the wing texture instead.)

    // Perforated trailing aerodynamic brake flaps & hinge actuators (direct detail from HX_J6_iX0AE9BR2!)
    for (const fOff of [1.85, 2.55]) {
      const flap = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.055, 0.72), mats.gunmetal);
      flap.position.set(side * fOff, -0.05, 1.88);
      flap.rotation.x = 0.16;
      wingGroup.add(flap);

      const hinge = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.55, 6), mats.chrome);
      hinge.rotation.x = Math.PI / 2;
      hinge.position.set(side * fOff, -0.1, 1.6);
      wingGroup.add(hinge);
    }

    // Wing rail-cannons: breech sits on the wing, barrel reaches well past the leading edge
    // (as in HX_J6_iX0AE9BR2 — the guns point forward, not aft)
    const cannon = createRailCannon({ length: 3.4, radius: 0.075, mats });
    cannon.position.set(side * 5.55, -0.1, 1.15);
    wingGroup.add(cannon);

    // Wingtip strobe beacon + micro-antenna
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.085, 10, 10), mats.beaconMat);
    beacon.position.set(side * 6.92, -0.12, 1.8);
    wingGroup.add(beacon);

    // Quad Wing-Mounted Detailed Multi-Petal Booster Engines (2 per wing!)
    const inboardEng = createDetailedThruster({
      radius: 0.36,
      length: 2.1,
      mats,
      plumeOpts: { length: 3.3, coreColor: 0xffffff, outerColor: 0xffe42b },
      trailWidth: 0.34,
      plumes,
      trailAnchors,
      petalCount: 10
    });
    inboardEng.position.set(side * 2.85, -0.1, 1.35);
    wingGroup.add(inboardEng);
    addEngineNacelle(wingGroup, inboardEng.position, 0.36, 2.1, 2.6, mats, isPort);

    const outboardEng = createDetailedThruster({
      radius: 0.30,
      length: 1.85,
      mats,
      plumeOpts: { length: 2.8, coreColor: 0xffffff, outerColor: 0xffd21c },
      trailWidth: 0.24,
      plumes,
      trailAnchors,
      petalCount: 10
    });
    outboardEng.position.set(side * 3.92, -0.12, 1.62);
    wingGroup.add(outboardEng);
    addEngineNacelle(wingGroup, outboardEng.position, 0.3, 1.85, 2.2, mats, !isPort);

    // Engine fairing pylon cowls connecting engines seamlessly to wing upper/lower surface
    const pylon = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.32, 1.4), mats.hullMat);
    pylon.position.set(side * 3.38, 0.06, 1.05);
    pylon.rotation.y = side * -0.22;
    wingGroup.add(pylon);

    root.add(wingGroup);
  }

  // 3. Canted Beveled Twin Dorsal & Ventral Tail Stabilizer Fins
  for (const side of [-1, 1]) {
    const dFin = createSweptFin(1.75, 0.58, 1.95, 0.72, 0.05, mats.darkMetal);
    dFin.position.set(side * 0.78, 0.42, 1.15);
    dFin.rotation.z = side * -0.26;
    root.add(dFin);

    const vFin = createSweptFin(1.15, 0.36, 0.85, 0.45, 0.045, mats.accentMat);
    vFin.position.set(side * 0.86, -0.4, 1.18);
    vFin.rotation.z = Math.PI + side * 0.32;
    root.add(vFin);
  }

  // 4. Massive Central Multi-Petal Main Thruster Bell
  const mainEngine = createDetailedThruster({
    radius: 0.76,
    length: 2.25,
    mats,
    plumeOpts: { length: 5.8, coreColor: 0xffffe8, outerColor: 0xffdf24 },
    trailWidth: 0.78,
    plumes,
    trailAnchors,
    petalCount: 14
  });
  mainEngine.position.set(0, -0.02, 2.38);
  root.add(mainEngine);

  const engineLight = new THREE.PointLight(0xffe042, 4.8, 16);
  engineLight.position.set(0, 0.1, 3.8);
  root.add(engineLight);

  return { group: root, plumes, trailAnchors, engineLight, config: SHIP_ROSTER[0] };
}

/**
 * =========================================================================
 * SHIP 2: WASP-04 ("Hazard Lance") — Hyperrealistic HX_Mmv6WUAA1s-F.jpeg
 * =========================================================================
 */
function buildWasp04() {
  const root = new THREE.Group();
  const plumes = [];
  const trailAnchors = [];

  const mats = makeShipMaterials({
    hullTexOpts: {
      baseColor: '#f2cd18',
      accentColor: '#ff6612',
      darkColor: '#1b3e47',
      stripeStyle: 'wasp04',
      seed: 404
    },
    accentHex: 0xf2cd18,
    darkHex: 0x20424c,
    frameMatHex: 0xf2cd18,
    canopyColor: 0x0b242c,
    canopyEmissive: 0x164a52,
    engineGlowHex: 0x52f7ff,
    beaconHex: 0xff621a
  });

  // 1. Sleek Tapered Trapezoidal Lofted Fuselage & Striped Needle Nose (NOT a rectangle!)
  const noseLoft = createLoftedHull(
    [
      { z: -0.75, ring: makeChamferedRectRing(1.52, 1.14, 0.24, 0.02, 0.82) },
      { z: -2.4, ring: makeChamferedRectRing(1.26, 0.96, 0.24, -0.02, 0.78) },
      { z: -4.2, ring: makeChamferedRectRing(0.98, 0.76, 0.24, -0.08, 0.76) },
      { z: -5.65, ring: makeChamferedRectRing(0.76, 0.58, 0.22, -0.14, 0.8) }
    ],
    { uvScale: 0.22 }
  );
  root.add(new THREE.Mesh(noseLoft, mats.hullMat));

  // Muscular rear yellow engine chassis loft
  const rearLoft = createLoftedHull(
    [
      { z: 2.25, ring: makeChamferedRectRing(1.42, 1.06, 0.3, 0.06, 0.84) },
      { z: 0.9, ring: makeChamferedRectRing(1.76, 1.24, 0.28, 0.08, 0.8) },
      { z: -0.78, ring: makeChamferedRectRing(1.56, 1.16, 0.24, 0.02, 0.82) }
    ],
    { uvScale: 0.25 }
  );
  root.add(new THREE.Mesh(rearLoft, mats.accentMat));

  // Recessed armored intake grille mouth at nose tip
  const intakeRim = createRadiatorBank(0.62, 0.44, 0.28, 5, mats);
  intakeRim.position.set(0, -0.14, -5.74);
  root.add(intakeRim);

  // Ultra-detailed Multi-Stage Forward Sensor/Cannon Spear (iconic signature of HX_Mmv6WUAA1s-F!)
  const mainLance = createRailCannon({ length: 4.55, radius: 0.135, mats });
  mainLance.position.set(0, -0.18, -5.68);
  root.add(mainLance);

  // Yellow-banded precision sensor sleeve midway along lance
  const lanceBand = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.145, 0.95, 14), mats.accentMat);
  lanceBand.rotation.x = Math.PI / 2;
  lanceBand.position.set(0, -0.18, -8.05);
  root.add(lanceBand);

  // 2. Deeply Detailed Roll-Cage Cockpit with Pilot, Orange Visor, HUD & Yellow Mullions!
  const cockpit = createDetailedCockpit({
    width: 1.12,
    height: 0.76,
    length: 2.25,
    mats,
    visorColor: 0xff6212
  });
  cockpit.position.set(0, 0.62, -0.35);
  root.add(cockpit);

  // 3. Exposed Mechanical Side Bays, Coolant Pipes, Ventral Turbines & Stabilizer Winglets
  for (const side of [-1, 1]) {
    // Underslung sculpted intake nacelle pod
    const podGeo = createLoftedHull(
      [
        { z: 1.9, ring: makeChamferedRectRing(0.56, 0.56, 0.38, 0, 1.0) },
        { z: 0.2, ring: makeChamferedRectRing(0.68, 0.64, 0.38, 0, 1.0) },
        { z: -1.4, ring: makeChamferedRectRing(0.48, 0.48, 0.38, 0, 1.0) }
      ],
      { uvScale: 0.32 }
    );
    const pod = new THREE.Mesh(podGeo, mats.darkMetal);
    pod.position.set(side * 1.06, -0.32, 0.1);
    root.add(pod);

    // Sculpted beveled yellow side fairing cowl over auxiliary nacelle
    const guardGeo = createLoftedHull(
      [
        { z: 1.85, ring: makeChamferedRectRing(0.28, 0.44, 0.35, 0, 0.78) },
        { z: 0.45, ring: makeChamferedRectRing(0.32, 0.56, 0.32, 0, 0.75) },
        { z: -0.95, ring: makeChamferedRectRing(0.22, 0.32, 0.36, -0.04, 0.8) }
      ],
      { uvScale: 0.3 }
    );
    const guard = new THREE.Mesh(guardGeo, mats.accentMat);
    guard.position.set(side * 1.24, -0.04, 0);
    guard.rotation.z = side * -0.14;
    root.add(guard);

    const sideRad = createRadiatorBank(0.2, 0.36, 1.35, 7, mats);
    sideRad.position.set(side * 0.88, 0.25, -1.85);
    root.add(sideRad);

    // Braided external fuel lines snaking along rear hull
    const hose = createPipeRun(
      [
        [side * 0.72, 0.52, 1.8],
        [side * 1.04, 0.32, 0.65],
        [side * 0.86, 0.14, -0.7],
        [side * 0.74, -0.16, -2.1]
      ],
      0.055,
      mats.gunmetal
    );
    root.add(hose);

    // Sleek swept airfoil rear winglets (teal body + vivid yellow wingtips!)
    const wingletGeo = createSweptAirfoilWing({
      side,
      span: 2.35,
      rootChord: 1.08,
      tipChord: 0.64,
      rootThick: 0.16,
      tipThick: 0.08,
      sweepZ: 0.62,
      dihedralY: -0.45,
      segments: 5
    });
    const winglet = new THREE.Mesh(wingletGeo, mats.darkMetal);
    winglet.position.set(side * 1.05, -0.18, 1.48);
    root.add(winglet);

    const tipCap = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.095, 0.68), mats.accentMat);
    tipCap.position.set(side * 3.12, -0.58, 2.02);
    tipCap.rotation.z = side * -0.2;
    tipCap.rotation.y = side * -0.22;
    root.add(tipCap);

    // Flanking auxiliary multi-petal cyan ion thrusters
    const auxEng = createDetailedThruster({
      radius: 0.27,
      length: 1.35,
      mats,
      plumeOpts: { length: 3.1, coreColor: 0xffffff, outerColor: 0x26efff },
      trailWidth: 0.24,
      plumes,
      trailAnchors,
      petalCount: 8
    });
    auxEng.position.set(side * 1.02, -0.32, 2.08);
    root.add(auxEng);
  }

  // 4. Sculpted Beveled Dorsal Tail Fin + Ventral Stabilizer Fin
  const dorsalFin = createSweptFin(1.65, 0.62, 1.98, 0.78, 0.1, mats.accentMat);
  dorsalFin.position.set(0, 0.56, 1.25);
  root.add(dorsalFin);

  const finStripe = createSweptFin(0.88, 0.62, 0.54, 0.22, 0.115, mats.darkMetal);
  finStripe.position.set(0, 2.02, 1.78);
  root.add(finStripe);

  // Dorsal spine whip antenna
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.03, 1.2, 6), mats.chrome);
  mast.position.set(-0.22, 1.25, 0.95);
  mast.rotation.x = -0.38;
  root.add(mast);

  // 5. Primary Multi-Petal Electric Cyan Ion Thruster
  const mainEng = createDetailedThruster({
    radius: 0.62,
    length: 1.85,
    mats,
    plumeOpts: { length: 6.4, coreColor: 0xf2ffff, outerColor: 0x1eeeff },
    trailWidth: 0.7,
    plumes,
    trailAnchors,
    petalCount: 12
  });
  mainEng.position.set(0, 0.08, 2.38);
  root.add(mainEng);

  const engineLight = new THREE.PointLight(0x30f0ff, 5.2, 18);
  engineLight.position.set(0, 0.1, 3.8);
  root.add(engineLight);

  return { group: root, plumes, trailAnchors, engineLight, config: SHIP_ROSTER[1] };
}

/**
 * =========================================================================
 * SHIP 3: CRESCENT-77 ("Scythe Recon") — Hyperrealistic Eu64pQlXcAML03J.jpg
 * =========================================================================
 */
function buildCrescent77() {
  const root = new THREE.Group();
  const plumes = [];
  const trailAnchors = [];

  const mats = makeShipMaterials({
    hullTexOpts: {
      baseColor: '#a2aea8',
      accentColor: '#3a505a',
      darkColor: '#29353c',
      stripeStyle: 'crescent77',
      decalText: '77',
      seed: 77
    },
    accentHex: 0x9aa8a2,
    darkHex: 0x33444d,
    roughness: 0.96,
    metalness: 0.48,
    canopyColor: 0x12262e,
    canopyEmissive: 0x389fb5,
    engineGlowHex: 0xf2fdff,
    beaconHex: 0xffa629
  });

  // 1. True Sculpted Lofted Airfoil Crescent Wing (tapers smoothly in thickness & chord to razor tips!)
  const wingSegs = 28;
  const airfoilPts = [
    [-0.5, 0.0], // razor leading edge
    [-0.32, 0.44],
    [0.02, 0.5], // cambered upper armor ridge
    [0.36, 0.34],
    [0.5, 0.1], // crisp beveled trailing edge upper
    [0.5, -0.1],
    [0.32, -0.28],
    [0.0, -0.38],
    [-0.32, -0.32]
  ];
  const rLen = airfoilPts.length;
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let s = 0; s <= wingSegs; s++) {
    const u = s / wingSegs; // 0..1 from port tip to starboard tip
    const t = u * 2 - 1; // -1..+1
    const absT = Math.abs(t);

    // Sweeping parabolic crescent spine (exact silhouette of Eu64pQlXcAML03J!)
    const spineX = t * 6.55;
    const spineZ = -2.25 + Math.pow(absT, 1.85) * 4.75;
    const chord = 2.05 * (1.0 - Math.pow(absT, 1.35) * 0.74) + 0.24;
    const thick = 0.78 * (1.0 - Math.pow(absT, 1.2) * 0.76) + 0.1;

    // Curve normal in XZ plane so airfoil chord sweeps cleanly perpendicular to the leading edge
    const dzdx = (1.85 * Math.pow(Math.max(absT, 0.001), 0.85) * Math.sign(t) * 4.75) / 6.55;
    const len = Math.hypot(1, dzdx);
    const nx = -dzdx / len;
    const nz = 1 / len;

    for (let i = 0; i <= rLen; i++) {
      const p = airfoilPts[i % rLen];
      const wx = spineX + nx * p[0] * chord;
      const wz = spineZ + nz * p[0] * chord;
      const wy = p[1] * thick;
      positions.push(wx, wy, wz);
      uvs.push(u * 2.0, p[0] + 0.5);
    }
  }

  const stride = rLen + 1;
  for (let s = 0; s < wingSegs; s++) {
    for (let i = 0; i < rLen; i++) {
      const a = s * stride + i;
      const b = s * stride + i + 1;
      const c = (s + 1) * stride + i;
      const d = (s + 1) * stride + i + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const crescentGeo = new THREE.BufferGeometry();
  crescentGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  crescentGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  crescentGeo.setIndex(indices);
  crescentGeo.computeVertexNormals();
  root.add(new THREE.Mesh(crescentGeo, mats.hullMat));

  // Exposed dark mechanical inner-edge bays & cooling fins tucked along the trailing crescent arc
  for (const side of [-1, 1]) {
    for (let k = 1; k <= 4; k++) {
      const tk = side * (0.28 + k * 0.14);
      const bx = tk * 6.55;
      const bz = -2.25 + Math.pow(Math.abs(tk), 1.85) * 4.75 + 0.72;
      const bay = createRadiatorBank(0.75, 0.24, 0.52, 5, mats);
      bay.position.set(bx, 0.0, bz);
      bay.rotation.y = -tk * 0.65;
      root.add(bay);
    }
    // Curved hydraulic conduits running inside the crescent arch
    const cable = createPipeRun(
      [
        [side * 0.85, 0.08, -1.1],
        [side * 2.1, 0.06, -0.55],
        [side * 3.4, 0.02, 0.45],
        [side * 4.6, -0.02, 1.55]
      ],
      0.052,
      mats.gunmetal
    );
    root.add(cable);
  }

  // 2. Forward Armored Sensor Bridge + Glowing Amber Visor + Whisker Probes (Eu64pQlXcAML03J!)
  const bridgeGeo = createLoftedHull(
    [
      { z: -2.15, ring: makeChamferedRectRing(1.38, 0.72, 0.28, 0.04, 0.85) },
      { z: -3.2, ring: makeChamferedRectRing(1.06, 0.56, 0.3, 0.02, 0.82) },
      { z: -3.62, ring: makeChamferedRectRing(0.72, 0.4, 0.3, 0.0, 0.85) }
    ],
    { uvScale: 0.4 }
  );
  root.add(new THREE.Mesh(bridgeGeo, mats.darkMetal));

  const noseVisor = new THREE.Mesh(
    new THREE.BoxGeometry(0.46, 0.18, 0.14),
    new THREE.MeshBasicMaterial({ color: 0xffb32b })
  );
  noseVisor.position.set(0, 0.02, -3.62);
  root.add(noseVisor);

  for (const side of [-1, 1]) {
    const whisker = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.032, 1.75, 8), mats.chrome);
    whisker.rotation.x = Math.PI / 2;
    whisker.position.set(side * 0.36, 0.14, -4.42);
    root.add(whisker);

    const tipGlow = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), mats.beaconMat);
    tipGlow.position.set(side * 0.36, 0.14, -5.3);
    root.add(tipGlow);
  }

  // 3. Intricate Twin Counter-Rotating Exposed Gyro-Turbine Cores Nestled Inside Crescent!
  const reactors = [];
  for (const side of [-1, 1]) {
    const reactor = new THREE.Group();
    reactor.position.set(side * 1.18, 0.02, -0.55);

    // Outer armored gimbal ring with 8 bolted radial clamp blocks
    const outerRing = new THREE.Mesh(new THREE.TorusGeometry(0.74, 0.16, 12, 24), mats.darkMetal);
    outerRing.rotation.x = Math.PI / 2;
    reactor.add(outerRing);

    const innerSpinGroup = new THREE.Group();
    const innerRing = new THREE.Mesh(new THREE.TorusGeometry(0.48, 0.08, 10, 20), mats.gunmetal);
    innerRing.rotation.x = Math.PI / 2;
    innerSpinGroup.add(innerRing);

    // 6 turbine stator spokes
    for (let k = 0; k < 6; k++) {
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.08, 0.1), mats.chrome);
      spoke.rotation.y = (k / 6) * Math.PI;
      innerSpinGroup.add(spoke);
    }

    const coreHub = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.56, 14), mats.canopyMat);
    innerSpinGroup.add(coreHub);

    // Glowing cyan plasma ring inside turbine core
    const coreRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.32, 0.035, 8, 18),
      new THREE.MeshBasicMaterial({ color: 0x45ebff })
    );
    coreRing.rotation.x = Math.PI / 2;
    innerSpinGroup.add(coreRing);

    reactor.add(innerSpinGroup);
    root.add(reactor);
    reactors.push(innerSpinGroup);

    // Connecting structural truss struts from reactor to crescent spine
    const strut = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.32, 1.3), mats.gunmetal);
    strut.position.set(side * 1.18, -0.02, -1.4);
    root.add(strut);
  }

  // Central mechanical actuator core between twin turbines
  const centerCore = createPressurizedTank(0.34, 1.1, mats);
  centerCore.position.set(0, -0.04, -0.65);
  root.add(centerCore);

  // 4. Asymmetric Twin Rear Mechanical Booms (exact silhouette from Eu64pQlXcAML03J!)
  // Port side: Heavy articulated sensor/cannon boom + compact stabilizer thruster
  const portChassis = createLoftedHull(
    [
      { z: 2.35, ring: makeChamferedRectRing(0.68, 0.64, 0.32, 0, 0.9) },
      { z: 0.4, ring: makeChamferedRectRing(0.88, 0.78, 0.32, 0, 0.9) }
    ],
    { uvScale: 0.35 }
  );
  portChassis.translate(-1.18, 0.04, 0);
  root.add(new THREE.Mesh(portChassis, mats.darkMetal));

  const portCannon = createRailCannon({ length: 3.35, radius: 0.14, mats });
  portCannon.position.set(-1.18, 0.06, 1.95);
  portCannon.rotation.y = Math.PI;
  root.add(portCannon);

  const portThruster = createDetailedThruster({
    radius: 0.28,
    length: 1.25,
    mats,
    plumeOpts: { length: 3.2, coreColor: 0xffffff, outerColor: 0x99f2ff },
    trailWidth: 0.24,
    plumes,
    trailAnchors,
    petalCount: 8
  });
  portThruster.position.set(-1.18, -0.32, 2.3);
  root.add(portThruster);

  // Starboard side: Iconic Blazing White-Hot Multi-Petal Plasma Accelerator Drive!
  const mainDrive = createDetailedThruster({
    radius: 0.58,
    length: 2.1,
    mats,
    plumeOpts: { length: 7.4, coreColor: 0xffffff, outerColor: 0xb8f6ff },
    trailWidth: 0.74,
    plumes,
    trailAnchors,
    petalCount: 14
  });
  mainDrive.position.set(1.18, 0.0, 1.48);
  root.add(mainDrive);

  const engineLight = new THREE.PointLight(0xd9f9ff, 2.4, 14);
  engineLight.position.set(1.18, -0.05, 3.6);
  root.add(engineLight);

  return { group: root, plumes, trailAnchors, engineLight, reactors, config: SHIP_ROSTER[2] };
}

/**
 * Compound multi-sphere hull collider profiles for each ship (local space).
 * Kept disabled while the ship's outer spherical shield collider is active; ready to take
 * over immediately if shields are disabled or depleted in future gameplay.
 */
const HULL_COLLIDER_PROFILES = {
  wing60: [
    { offset: [0, 0.1, -0.5], r: 2.1 },
    { offset: [0, -0.05, -3.6], r: 1.5 },
    { offset: [0, -0.1, -5.6], r: 0.9 },
    { offset: [0, 0.25, 1.8], r: 1.85 },
    { offset: [-3.5, -0.05, 0.9], r: 1.45 },
    { offset: [3.5, -0.05, 0.9], r: 1.45 },
    { offset: [-5.9, -0.1, 1.5], r: 1.15 },
    { offset: [5.9, -0.1, 1.5], r: 1.15 }
  ],
  wasp04: [
    { offset: [0, 0.2, 0.2], r: 1.95 },
    { offset: [0, 0.0, -3.0], r: 1.45 },
    { offset: [0, -0.15, -5.4], r: 1.0 },
    { offset: [0, -0.18, -8.2], r: 0.85 },
    { offset: [-2.6, -0.35, 1.7], r: 1.1 },
    { offset: [2.6, -0.35, 1.7], r: 1.1 }
  ],
  crescent77: [
    { offset: [0, 0.0, -0.8], r: 1.65 },
    { offset: [0, 0.05, -3.4], r: 1.15 },
    { offset: [-3.2, 0.0, -0.3], r: 1.35 },
    { offset: [3.2, 0.0, -0.3], r: 1.35 },
    { offset: [-5.8, 0.0, 1.8], r: 1.1 },
    { offset: [5.8, 0.0, 1.8], r: 1.1 },
    { offset: [-1.18, -0.05, 1.6], r: 1.15 },
    { offset: [1.18, -0.05, 1.6], r: 1.15 }
  ]
};

/**
 * Computes a tight enclosing bounding sphere for the ship's solid hull geometry
 * (ignoring exhaust plumes and additive glow sprites), plus a clean shield clearance margin.
 */
function computeShipShieldSphere(group, plumes, margin = 0.55) {
  const plumeSet = new Set(plumes || []);
  const isInsidePlume = (obj) => {
    let cur = obj;
    while (cur && cur !== group) {
      if (plumeSet.has(cur)) return true;
      cur = cur.parent;
    }
    return false;
  };

  group.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(group.matrixWorld).invert();
  const toRoot = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const box = new THREE.Box3();
  const solidMeshes = [];

  group.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry || isInsidePlume(obj)) return;
    const mat = obj.material;
    if (mat && (mat.isShaderMaterial || mat.blending === THREE.AdditiveBlending)) return;
    const pos = obj.geometry.attributes.position;
    if (!pos) return;
    toRoot.multiplyMatrices(invRoot, obj.matrixWorld);
    solidMeshes.push({ pos, mat: toRoot.clone() });
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(toRoot);
      box.expandByPoint(v);
    }
  });

  const center = new THREE.Vector3();
  if (box.isEmpty()) {
    return { center, radius: 6.5 };
  }
  box.getCenter(center);

  let maxDistSq = 0;
  for (const entry of solidMeshes) {
    const { pos, mat } = entry;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mat);
      const dSq = v.distanceToSquared(center);
      if (dSq > maxDistSq) maxDistSq = dSq;
    }
  }

  return {
    center,
    radius: Math.sqrt(maxDistSq) + margin
  };
}

function buildShipColliders(shipId, group, plumes) {
  const shieldBounds = computeShipShieldSphere(group, plumes, 0.55);

  const profile = HULL_COLLIDER_PROFILES[shipId] || HULL_COLLIDER_PROFILES.wing60;
  const hullSpheres = profile.map((s) => ({
    offset: new THREE.Vector3(...s.offset),
    r: s.r
  }));

  // Compute broadphase bounding sphere for hull compound collider
  const hullBroadOffset = shieldBounds.center.clone();
  let hullBroadR = 0;
  for (const s of hullSpheres) {
    const reach = s.offset.distanceTo(hullBroadOffset) + s.r;
    if (reach > hullBroadR) hullBroadR = reach;
  }

  return {
    shield: {
      type: 'shield',
      enabled: true,
      invincible: true,
      center: shieldBounds.center,
      radius: shieldBounds.radius,
      broadphaseOffset: shieldBounds.center,
      broadphaseRadius: shieldBounds.radius,
      spheres: [{ offset: shieldBounds.center, r: shieldBounds.radius }]
    },
    hull: {
      type: 'hull',
      enabled: false,
      broadphaseOffset: hullBroadOffset,
      broadphaseRadius: hullBroadR,
      spheres: hullSpheres
    }
  };
}

/**
 * Factory creating a hyperrealistic playable spaceship by ID.
 * Pass `{ mergeMeshes: false }` when inspecting/iterating on individual procedural parts.
 */
export function buildSpaceship(shipId, { mergeMeshes = true } = {}) {
  let built;
  if (shipId === 'wasp04') {
    built = buildWasp04();
  } else if (shipId === 'crescent77') {
    built = buildCrescent77();
  } else {
    built = buildWing60();
  }

  // Swap quick authoring primitives for smoother bevelled / high-segment versions
  refineShipGeometry(built.group);

  // Enable crisp real-time self-shadowing on all opaque armor, wings, fins, cannons & roll-cage struts
  built.group.traverse((obj) => {
    if (!obj.isMesh) return;
    const mat = obj.material;
    const isAdditiveOrGlow =
      !mat ||
      mat.isShaderMaterial ||
      mat.isMeshBasicMaterial ||
      mat.transparent === true;
    if (!isAdditiveOrGlow) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    } else if (mat && mat.isMeshPhysicalMaterial) {
      // Glass canopy receives strut/fin shadows without blocking interior pilot lighting
      obj.receiveShadow = true;
    }
  });

  // Dual-layer collision architecture:
  //   1. colliders.shield — invincible spherical shield collider (active by default)
  //   2. colliders.hull   — tight compound hull collider (disabled until shield drops)
  built.colliders = buildShipColliders(built.config.id, built.group, built.plumes);
  built.shield = new ShipShieldEffect({
    center: built.colliders.shield.center,
    radius: built.colliders.shield.radius
  });
  built.group.add(built.shield.group);

  // Collapse static procedural sub-meshes by material/shadow state (~150-215 -> ~6-8 draw calls),
  // leaving animated subtrees (plumes, spinning turbine cores, shield) and trail anchors intact.
  if (mergeMeshes) {
    const exclude = [...built.plumes, ...(built.reactors || []), built.shield.group];
    mergeStaticMeshes(built.group, { exclude, namePrefix: `${built.config.id}_merged` });
    if (built.reactors) {
      built.reactors.forEach((reactorGroup, idx) => {
        mergeStaticMeshes(reactorGroup, { namePrefix: `${built.config.id}_reactor_${idx}` });
      });
    }
  }

  built.getActiveCollider = () => {
    if (built.colliders.shield.enabled) return built.colliders.shield;
    if (built.colliders.hull.enabled) return built.colliders.hull;
    return null;
  };

  built.setShieldActive = (active) => {
    built.colliders.shield.enabled = Boolean(active);
    built.colliders.hull.enabled = !active;
    if (!active) built.shield.reset();
  };

  built.triggerShieldImpact = (worldPoint, shipPos, shipQuat, intensity = 1.0) => {
    if (!built.colliders.shield.enabled) return;
    built.shield.triggerWorldImpact(worldPoint, shipPos, shipQuat, intensity);
  };

  if (built.engineLight) {
    built.engineLight.decay = 1.65;
    built.engineLight.distance = 18;
  }

  built.update = (dt, throttle) => {
    for (const plume of built.plumes) {
      const u = plume.userData.uniforms;
      u.uTime.value += dt;
      // Plume length, flow rate & brightness all respond to uThrottle inside the shaders
      u.uThrottle.value = throttle;
    }
    if (built.engineLight) {
      // Dynamic afterburner bounce light illuminating rear petals, tail fins & trailing edges
      const flicker = 0.94 + 0.06 * Math.sin(performance.now() * 0.032);
      // Idle (throttle cut) leaves only a faint residual glow on the tail
      const lit = THREE.MathUtils.smoothstep(throttle, 0, ENGINE_LIT_THROTTLE);
      built.engineLight.intensity = (2.6 + throttle * 6.8) * flicker * THREE.MathUtils.lerp(0.2, 1, lit);
    }
    if (built.reactors) {
      built.reactors.forEach((r, idx) => {
        const dir = idx % 2 === 0 ? 1 : -1;
        r.rotation.y += dir * dt * (1.4 + throttle * 3.0);
      });
    }
    built.shield.update(dt);
  };

  return built;
}
