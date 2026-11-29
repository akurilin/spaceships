import * as THREE from 'three';
import { createThrusterPlume } from './exhaustEffects.js';

/**
 * Builds a sculpted chamfered octagon cross-section ring (for sleek tapered aerospace fuselages).
 * Returns an array of 8 [x, y] points counter-clockwise in XY plane.
 */
export function makeChamferedRectRing(w, h, chamfer = 0.25, yOffset = 0, topNarrow = 1.0) {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const tw = hw * topNarrow;
  const cx = Math.min(hw, hh) * chamfer;
  const cy = Math.min(hw, hh) * chamfer;
  return [
    [tw - cx, hh + yOffset],
    [tw, hh - cy + yOffset],
    [hw, -hh + cy + yOffset],
    [hw - cx, -hh + yOffset],
    [-hw + cx, -hh + yOffset],
    [-hw, -hh + cy + yOffset],
    [-tw, hh - cy + yOffset],
    [-tw + cx, hh + yOffset]
  ];
}

/**
 * Builds a clean multi-station lofted 3D hard-surface mesh from an array of cross-section rings:
 * stations = [{ z, ring: [[x, y], ...] }, ...] ordered from aft (+Z) to nose (-Z) or vice versa.
 * Every ring must have the same vertex count. Produces clean non-inverted outward normals & UVs!
 */
export function createLoftedHull(stations, { capStart = true, capEnd = true, uvScale = 0.25 } = {}) {
  const numStations = stations.length;
  const ringLen = stations[0].ring.length;

  const positions = [];
  const uvs = [];
  const indices = [];

  // Ensure consistent outward winding based on Z direction
  const zDir = stations[numStations - 1].z - stations[0].z;
  const flipWinding = zDir < 0;

  let accumDist = 0;
  for (let s = 0; s < numStations; s++) {
    const st = stations[s];
    if (s > 0) {
      accumDist += Math.abs(st.z - stations[s - 1].z);
    }
    const vCoord = accumDist * uvScale;

    for (let i = 0; i <= ringLen; i++) {
      const pt = st.ring[i % ringLen];
      positions.push(pt[0], pt[1], st.z);
      uvs.push(i / ringLen, vCoord);
    }
  }

  const stride = ringLen + 1;
  for (let s = 0; s < numStations - 1; s++) {
    for (let i = 0; i < ringLen; i++) {
      const a = s * stride + i;
      const b = s * stride + i + 1;
      const c = (s + 1) * stride + i;
      const d = (s + 1) * stride + i + 1;

      if (flipWinding) {
        indices.push(a, c, b, b, c, d);
      } else {
        indices.push(a, b, c, b, d, c);
      }
    }
  }

  const addCap = (station, reverse) => {
    let cx = 0;
    let cy = 0;
    for (const pt of station.ring) {
      cx += pt[0];
      cy += pt[1];
    }
    cx /= ringLen;
    cy /= ringLen;

    const centerIdx = positions.length / 3;
    positions.push(cx, cy, station.z);
    uvs.push(0.5, 0.5);

    const baseIdx = positions.length / 3;
    for (let i = 0; i < ringLen; i++) {
      const pt = station.ring[i];
      positions.push(pt[0], pt[1], station.z);
      uvs.push(0.5 + pt[0] * 0.25, 0.5 + pt[1] * 0.25);
    }

    for (let i = 0; i < ringLen; i++) {
      const curr = baseIdx + i;
      const next = baseIdx + ((i + 1) % ringLen);
      if (reverse) {
        indices.push(centerIdx, next, curr);
      } else {
        indices.push(centerIdx, curr, next);
      }
    }
  };

  if (capStart) addCap(stations[0], !flipWinding);
  if (capEnd) addCap(stations[numStations - 1], flipWinding);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a true swept airfoil-profile wing mesh extending along +X (or -X if mirrored=true).
 * Smoothly tapers chord, thickness, and sweep from root to wingtip with beveled leading/trailing edges.
 */
export function createSweptAirfoilWing({
  side = 1,
  span = 5.6,
  rootChord = 2.8,
  tipChord = 1.05,
  rootThick = 0.42,
  tipThick = 0.14,
  sweepZ = 1.8,
  dihedralY = -0.18,
  segments = 6
}) {
  // Airfoil cross-section normalized in local (z, y) coordinates (counter-clockwise around +X)
  const airfoilProfile = [
    [-0.5, 0.0], // sharp leading edge
    [-0.36, 0.42],
    [-0.1, 0.5], // thickest cambered upper spar
    [0.24, 0.34],
    [0.5, 0.09], // crisp beveled trailing edge upper
    [0.5, -0.09], // crisp beveled trailing edge lower
    [0.24, -0.26],
    [-0.1, -0.38],
    [-0.36, -0.32]
  ];

  const ringLen = airfoilProfile.length;
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let s = 0; s <= segments; s++) {
    const t = s / segments;
    const x = side * t * span;
    const chord = THREE.MathUtils.lerp(rootChord, tipChord, Math.pow(t, 0.88));
    const thick = THREE.MathUtils.lerp(rootThick, tipThick, Math.pow(t, 0.85));
    const zOffset = t * sweepZ;
    const yOffset = t * dihedralY;

    for (let i = 0; i <= ringLen; i++) {
      const p = airfoilProfile[i % ringLen];
      const z = zOffset + p[0] * chord;
      const y = yOffset + p[1] * thick;
      positions.push(x, y, z);
      uvs.push(t, (p[0] + 0.5));
    }
  }

  const stride = ringLen + 1;
  const flip = side < 0;
  for (let s = 0; s < segments; s++) {
    for (let i = 0; i < ringLen; i++) {
      const a = s * stride + i;
      const b = s * stride + i + 1;
      const c = (s + 1) * stride + i;
      const d = (s + 1) * stride + i + 1;
      if (flip) {
        indices.push(a, c, b, b, c, d);
      } else {
        indices.push(a, b, c, b, d, c);
      }
    }
  }

  // Cap tip cleanly
  const tipX = side * span;
  const tipCenterIdx = positions.length / 3;
  positions.push(tipX, dihedralY, sweepZ);
  uvs.push(1, 0.5);
  const tipBase = positions.length / 3;
  for (let i = 0; i < ringLen; i++) {
    const p = airfoilProfile[i];
    positions.push(tipX, dihedralY + p[1] * tipThick, sweepZ + p[0] * tipChord);
    uvs.push(1, p[0] + 0.5);
  }
  for (let i = 0; i < ringLen; i++) {
    const curr = tipBase + i;
    const next = tipBase + ((i + 1) % ringLen);
    if (flip) {
      indices.push(tipCenterIdx, next, curr);
    } else {
      indices.push(tipCenterIdx, curr, next);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a multi-stage hyper-detailed aerospace turbine engine nacelle:
 * - Stepped lathe cowling + intake shroud
 * - External manifold rings & cooling fins
 * - 12 articulated metallic exhaust petal flaps + hydraulic actuator rods
 * - Recessed combustion chamber core + volumetric flickering exhaust plume
 */
export function createDetailedThruster({
  radius = 0.55,
  length = 2.2,
  mats,
  plumeOpts,
  trailWidth = 0.45,
  plumes,
  trailAnchors,
  petalCount = 12
}) {
  const g = new THREE.Group();

  // 1. Stepped aerospace nacelle cowling (LatheGeometry around Y, rotated to Z)
  const lathePts = [
    new THREE.Vector2(radius * 0.72, -length * 0.65),
    new THREE.Vector2(radius * 0.96, -length * 0.52),
    new THREE.Vector2(radius * 1.06, -length * 0.12),
    new THREE.Vector2(radius * 1.02, length * 0.14),
    new THREE.Vector2(radius * 0.88, length * 0.24),
    new THREE.Vector2(radius * 0.94, length * 0.34),
    new THREE.Vector2(radius * 0.78, length * 0.42)
  ];
  const cowlGeo = new THREE.LatheGeometry(lathePts, 24);
  cowlGeo.rotateX(Math.PI / 2);
  const cowl = new THREE.Mesh(cowlGeo, mats.darkMetal);
  g.add(cowl);

  // Armored outer intake fairing ring
  const collar = new THREE.Mesh(
    new THREE.TorusGeometry(radius * 1.02, radius * 0.085, 8, 24),
    mats.gunmetal
  );
  collar.position.z = -length * 0.22;
  g.add(collar);

  const rearCollar = new THREE.Mesh(
    new THREE.TorusGeometry(radius * 0.92, radius * 0.07, 8, 24),
    mats.chrome || mats.gunmetal
  );
  rearCollar.position.z = length * 0.22;
  g.add(rearCollar);

  // 2. Articulated overlapping vector-thrust exhaust petals + actuator pistons!
  const petalLen = length * 0.36;
  const petalW = (Math.PI * 2 * radius * 0.84) / petalCount;
  const petalGeo = new THREE.BoxGeometry(petalW * 0.92, radius * 0.09, petalLen);
  const pistonGeo = new THREE.CylinderGeometry(radius * 0.032, radius * 0.032, petalLen * 0.85, 6);
  pistonGeo.rotateX(Math.PI / 2);

  for (let i = 0; i < petalCount; i++) {
    const angle = (i / petalCount) * Math.PI * 2;
    const petalPivot = new THREE.Group();
    petalPivot.rotation.z = angle;

    const petal = new THREE.Mesh(petalGeo, i % 2 === 0 ? mats.gunmetal : mats.darkMetal);
    petal.position.set(0, radius * 0.82, length * 0.36);
    petal.rotation.x = 0.16; // Slight inward nozzle convergence
    petalPivot.add(petal);

    // Hydraulic actuator rod on every second petal
    if (i % 2 === 0) {
      const piston = new THREE.Mesh(pistonGeo, mats.chrome || mats.gunmetal);
      piston.position.set(0, radius * 0.98, length * 0.24);
      piston.rotation.x = 0.14;
      petalPivot.add(piston);
    }
    g.add(petalPivot);
  }

  // 3. Recessed turbine stator ring + blazing incandescent plasma chamber disc
  const chamber = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.72, radius * 0.65, length * 0.22, 20, 1, true),
    mats.darkMetal
  );
  chamber.rotation.x = Math.PI / 2;
  chamber.position.z = length * 0.32;
  g.add(chamber);

  const coreGlow = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.68, 20), mats.glowMat);
  coreGlow.position.z = length * 0.24;
  g.add(coreGlow);

  // Inner concentric hot plasma halo ring
  const innerRing = new THREE.Mesh(
    new THREE.TorusGeometry(radius * 0.52, radius * 0.045, 8, 20),
    mats.glowMat
  );
  innerRing.position.z = length * 0.36;
  g.add(innerRing);

  // 4. Volumetric flickering exhaust plume
  const plume = createThrusterPlume({
    radius: radius * 0.82,
    length: plumeOpts.length,
    coreColor: plumeOpts.coreColor,
    outerColor: plumeOpts.outerColor
  });
  plume.position.z = length * 0.35;
  g.add(plume);
  plumes.push(plume);

  if (trailWidth > 0) {
    const anchor = new THREE.Object3D();
    anchor.position.set(0, 0, length * 0.45);
    g.add(anchor);
    trailAnchors.push({ anchor, width: trailWidth });
  }

  return g;
}

/**
 * Curved braided hydraulic/coolant pipe running along a 3D spline path.
 */
export function createPipeRun(points, radius, material, tubularSegments = 18) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  const geo = new THREE.TubeGeometry(curve, tubularSegments, radius, 7, false);
  return new THREE.Mesh(geo, material);
}

/**
 * Multi-stage aerospace rail-cannon / sensor boom with cooling jacket, clamping rings & muzzle brake.
 */
export function createRailCannon({ length = 3.2, radius = 0.08, mats }) {
  const g = new THREE.Group();

  // Armored breech housing
  const breech = new THREE.Mesh(
    new THREE.BoxGeometry(radius * 3.6, radius * 3.0, length * 0.28),
    mats.darkMetal
  );
  breech.position.z = -length * 0.1;
  g.add(breech);

  // Main barrel shaft (extends forward along -Z or aft depending on parent rotation)
  const barrel = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.72, radius * 0.95, length, 12),
    mats.gunmetal
  );
  barrel.rotation.x = Math.PI / 2;
  barrel.position.z = -length * 0.5;
  g.add(barrel);

  // Parallel under-barrel recoil rod
  const recoil = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.38, radius * 0.42, length * 0.68, 8),
    mats.chrome || mats.darkMetal
  );
  recoil.rotation.x = Math.PI / 2;
  recoil.position.set(0, -radius * 1.15, -length * 0.38);
  g.add(recoil);

  // Clamping collars along barrel
  for (const frac of [0.25, 0.52, 0.78]) {
    const ring = new THREE.Mesh(
      new THREE.CylinderGeometry(radius * 1.22, radius * 1.22, length * 0.045, 12),
      frac === 0.52 ? mats.accentMat : mats.darkMetal
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.z = -length * frac;
    g.add(ring);
  }

  // Flared slotted muzzle brake
  const muzzle = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 1.35, radius * 0.95, length * 0.09, 10),
    mats.darkMetal
  );
  muzzle.rotation.x = Math.PI / 2;
  muzzle.position.z = -length * 0.98;
  g.add(muzzle);

  return g;
}

/**
 * Parabolic aerospace radar / telemetry sensor dish with tripod feed horn & gimbal arm.
 */
export function createSensorDish(radius, mats) {
  const g = new THREE.Group();
  const pts = [
    new THREE.Vector2(0.01, 0),
    new THREE.Vector2(radius * 0.45, radius * 0.07),
    new THREE.Vector2(radius * 0.82, radius * 0.22),
    new THREE.Vector2(radius, radius * 0.38)
  ];
  const dishGeo = new THREE.LatheGeometry(pts, 20);
  const dish = new THREE.Mesh(dishGeo, mats.gunmetal);
  dish.rotation.x = -Math.PI / 2;
  g.add(dish);

  const hub = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.14, radius * 0.2, radius * 0.42, 10), mats.darkMetal);
  hub.rotation.x = Math.PI / 2;
  hub.position.z = -radius * 0.22;
  g.add(hub);

  const emitter = new THREE.Mesh(new THREE.SphereGeometry(radius * 0.12, 8, 8), mats.accentMat);
  emitter.position.z = -radius * 0.44;
  g.add(emitter);

  return g;
}

/**
 * Finned aerospace radiator / heat-exchanger vent bank.
 */
export function createRadiatorBank(width, height, length, finCount, mats) {
  const g = new THREE.Group();
  const frame = new THREE.Mesh(new THREE.BoxGeometry(width, height * 0.45, length), mats.darkMetal);
  g.add(frame);

  for (let i = 0; i < finCount; i++) {
    const t = (i / (finCount - 1)) - 0.5;
    const fin = new THREE.Mesh(
      new THREE.BoxGeometry(width * 0.92, height, (length / finCount) * 0.42),
      mats.gunmetal
    );
    fin.position.set(0, height * 0.25, t * length * 0.88);
    g.add(fin);
  }
  return g;
}

/**
 * Detailed sculpted cockpit assembly with multi-strut armored canopy frame,
 * recessed interior tub, pilot silhouette, glowing helmet visor, and HUD console!
 */
export function createDetailedCockpit({ width = 1.0, height = 0.68, length = 2.1, mats, visorColor = 0xff6b1a }) {
  const g = new THREE.Group();

  // Dark recessed cockpit tub
  const tub = new THREE.Mesh(new THREE.BoxGeometry(width * 0.84, height * 0.4, length * 0.86), mats.darkMetal);
  tub.position.y = -height * 0.18;
  g.add(tub);

  // Pilot seat headrest + pilot shoulders + detailed helmet & glowing visor
  const seat = new THREE.Mesh(new THREE.BoxGeometry(width * 0.48, height * 0.62, length * 0.14), mats.gunmetal);
  seat.position.set(0, height * 0.16, length * 0.18);
  seat.rotation.x = -0.18;
  g.add(seat);

  const torso = new THREE.Mesh(new THREE.CylinderGeometry(width * 0.22, width * 0.28, height * 0.42, 10), mats.darkMetal);
  torso.position.set(0, height * 0.05, length * 0.02);
  g.add(torso);

  const helmet = new THREE.Mesh(new THREE.SphereGeometry(width * 0.21, 14, 12), mats.gunmetal);
  helmet.position.set(0, height * 0.34, length * 0.02);
  g.add(helmet);

  const visor = new THREE.Mesh(
    new THREE.SphereGeometry(width * 0.17, 12, 10),
    new THREE.MeshBasicMaterial({ color: visorColor })
  );
  visor.scale.set(1.05, 0.72, 0.95);
  visor.position.set(0, height * 0.34, -length * 0.04);
  g.add(visor);

  // Luminous holographic cockpit instrument console
  const hud = new THREE.Mesh(
    new THREE.BoxGeometry(width * 0.56, height * 0.16, 0.06),
    new THREE.MeshBasicMaterial({ color: 0x38f2ff })
  );
  hud.position.set(0, height * 0.12, -length * 0.32);
  hud.rotation.x = -0.35;
  g.add(hud);

  // Sculpted faceted glass bubble canopy (lofted aerodynamic dome!)
  const canopyGeo = createLoftedHull(
    [
      { z: length * 0.5, ring: makeChamferedRectRing(width * 0.72, height * 0.38, 0.35, height * 0.15, 0.75) },
      { z: length * 0.15, ring: makeChamferedRectRing(width * 0.98, height * 0.82, 0.38, height * 0.28, 0.68) },
      { z: -length * 0.22, ring: makeChamferedRectRing(width * 0.88, height * 0.68, 0.38, height * 0.2, 0.65) },
      { z: -length * 0.52, ring: makeChamferedRectRing(width * 0.48, height * 0.22, 0.35, height * 0.02, 0.72) }
    ],
    { capStart: true, capEnd: true, uvScale: 0.4 }
  );
  const canopyMesh = new THREE.Mesh(canopyGeo, mats.canopyMat);
  g.add(canopyMesh);

  // Armored roll-cage canopy frame ribs (gives authentic military/industrial look!)
  for (const side of [-1, 1]) {
    const rail = createPipeRun(
      [
        [side * width * 0.32, height * 0.12, length * 0.48],
        [side * width * 0.42, height * 0.64, length * 0.14],
        [side * width * 0.34, height * 0.52, -length * 0.24],
        [side * width * 0.2, height * 0.08, -length * 0.5]
      ],
      width * 0.042,
      mats.frameMat || mats.darkMetal,
      12
    );
    g.add(rail);
  }
  // Transverse canopy arch bows
  for (const zPos of [length * 0.14, -length * 0.22]) {
    const bow = createPipeRun(
      [
        [-width * 0.43, height * 0.36, zPos],
        [-width * 0.26, height * 0.66, zPos],
        [width * 0.26, height * 0.66, zPos],
        [width * 0.43, height * 0.36, zPos]
      ],
      width * 0.036,
      mats.frameMat || mats.darkMetal,
      10
    );
    g.add(bow);
  }

  return g;
}

/**
 * Adds a pressurized micro-tank + bracket strap assembly (great for exposed mechanical bays!).
 */
export function createPressurizedTank(radius, length, mats) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length, 6, 12), mats.gunmetal);
  body.rotation.x = Math.PI / 2;
  g.add(body);

  for (const zOff of [-length * 0.3, length * 0.3]) {
    const strap = new THREE.Mesh(new THREE.TorusGeometry(radius * 1.06, radius * 0.14, 6, 14), mats.darkMetal);
    strap.position.z = zOff;
    g.add(strap);
  }
  return g;
}
