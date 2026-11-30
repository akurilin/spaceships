import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { createThrusterPlume } from './exhaustEffects.js';

// Vertices per hull cross-section ring. 8 (the old octagon) read as blocky/faceted;
// 36 gives smooth highlights while staying cheap.
const RING_POINTS = 36;
// Lofted hulls insert this many interpolated rings between each authored station,
// following a Catmull-Rom curve, so the silhouette curves instead of kinking at stations.
const LOFT_SMOOTH_STEPS = 5;

/**
 * Builds a smooth hard-surface cross-section ring (superellipse) for lofted fuselages.
 * Same signature as the old chamfered octagon so every hull upgrades automatically:
 * - w, h: overall width/height
 * - chamfer: corner softness (0 = boxy, 0.5 = nearly elliptical)
 * - yOffset: vertical shift of the ring
 * - topNarrow: top edge width as a fraction of the bottom (tapered "chine" cross-section)
 * Points run clockwise starting at the belly centre, so the UV seam hides underneath.
 */
export function makeChamferedRectRing(w, h, chamfer = 0.25, yOffset = 0, topNarrow = 1.0) {
  const hw = w * 0.5;
  const hh = h * 0.5;
  // chamfer 0 → exponent 8 (crisp rounded box); chamfer 0.5 → exponent 2 (ellipse)
  const n = THREE.MathUtils.lerp(8, 2, THREE.MathUtils.clamp(chamfer / 0.5, 0, 1));
  const e = 2 / n;
  const pts = [];
  for (let i = 0; i < RING_POINTS; i++) {
    const theta = -Math.PI / 2 - (i / RING_POINTS) * Math.PI * 2;
    const c = Math.cos(theta);
    const sn = Math.sin(theta);
    const y = hh * Math.sign(sn) * Math.pow(Math.abs(sn), e);
    // Taper the upper half smoothly toward topNarrow
    const taper = THREE.MathUtils.lerp(1, topNarrow, THREE.MathUtils.smoothstep(y, -hh, hh));
    const x = hw * taper * Math.sign(c) * Math.pow(Math.abs(c), e);
    pts.push([x, y + yOffset]);
  }
  return pts;
}

/** Catmull-Rom interpolation of matching ring vertices between stations (z stays linear). */
function smoothStations(stations, steps) {
  if (steps <= 1 || stations.length < 2) return stations;
  const out = [];
  const ringLen = stations[0].ring.length;
  const get = (i) => stations[THREE.MathUtils.clamp(i, 0, stations.length - 1)];
  const cr = (p0, p1, p2, p3, t) => {
    const t2 = t * t;
    const t3 = t2 * t;
    return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  };
  for (let s = 0; s < stations.length - 1; s++) {
    const s0 = get(s - 1);
    const s1 = get(s);
    const s2 = get(s + 1);
    const s3 = get(s + 2);
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const ring = [];
      for (let i = 0; i < ringLen; i++) {
        ring.push([
          cr(s0.ring[i][0], s1.ring[i][0], s2.ring[i][0], s3.ring[i][0], t),
          cr(s0.ring[i][1], s1.ring[i][1], s2.ring[i][1], s3.ring[i][1], t)
        ]);
      }
      out.push({ z: THREE.MathUtils.lerp(s1.z, s2.z, t), ring });
    }
  }
  out.push(stations[stations.length - 1]);
  return out;
}

/** Average normals of the duplicated seam column so lofted surfaces have no visible crease. */
function weldSeamNormals(geo, numStations, stride) {
  const nrm = geo.attributes.normal;
  const v = new THREE.Vector3();
  for (let s = 0; s < numStations; s++) {
    const a = s * stride;
    const b = s * stride + stride - 1;
    v.set(nrm.getX(a) + nrm.getX(b), nrm.getY(a) + nrm.getY(b), nrm.getZ(a) + nrm.getZ(b)).normalize();
    nrm.setXYZ(a, v.x, v.y, v.z);
    nrm.setXYZ(b, v.x, v.y, v.z);
  }
  nrm.needsUpdate = true;
}

/**
 * Builds a clean multi-station lofted 3D hard-surface mesh from an array of cross-section rings:
 * stations = [{ z, ring: [[x, y], ...] }, ...] ordered from aft (+Z) to nose (-Z) or vice versa.
 * Every ring must have the same vertex count. Produces clean non-inverted outward normals & UVs!
 */
export function createLoftedHull(
  authoredStations,
  { capStart = true, capEnd = true, uvScale = 0.25, smoothSteps = LOFT_SMOOTH_STEPS } = {}
) {
  const stations = smoothStations(authoredStations, smoothSteps);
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
        indices.push(a, b, c, b, d, c);
      } else {
        indices.push(a, c, b, b, c, d);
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

  if (capStart) addCap(stations[0], flipWinding);
  if (capEnd) addCap(stations[numStations - 1], !flipWinding);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  weldSeamNormals(geo, numStations, stride);
  return geo;
}

/**
 * Builds a true swept airfoil-profile wing mesh extending along +X (or -X if mirrored=true).
 * Smoothly tapers chord, thickness, and sweep from root to wingtip with beveled leading/trailing edges.
 */
// Points around the resampled airfoil profile
const AIRFOIL_POINTS = 32;
const WING_SPAN_REFINE = 3;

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
  // Airfoil cross-section control points in local (z, y) coordinates
  const airfoilControl = [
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
  // Resample the 9 control points into a smooth closed curve so the wing surface catches
  // continuous highlights instead of showing 9 flat facets
  const airfoilProfile = new THREE.CatmullRomCurve3(
    airfoilControl.map(([z, y]) => new THREE.Vector3(z, y, 0)),
    true,
    'centripetal'
  )
    .getSpacedPoints(AIRFOIL_POINTS)
    .slice(0, AIRFOIL_POINTS)
    .map((p) => [p.x, p.y]);

  // Spanwise refinement so taper/sweep reads as a smooth surface
  segments *= WING_SPAN_REFINE;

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

  // (The glowing nozzle face now comes from the plume assembly below, replacing the old
  // flat MeshBasic disc + glowing torus that read as cartoonish.)

  // 4. Volumetric flickering exhaust plume
  const plume = createThrusterPlume({
    radius: radius * 0.82,
    length: plumeOpts.length,
    coreColor: plumeOpts.coreColor,
    outerColor: plumeOpts.outerColor
  });
  // Nozzle face sits inside the combustion chamber; gas flows aft from there
  plume.position.z = length * 0.3;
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

/*
 * ---------------------------------------------------------------------------
 * Geometry refinement pass
 * ---------------------------------------------------------------------------
 * Ship builders author parts with quick primitives (BoxGeometry, 8–12 sided cylinders...).
 * Those read as blocky "Lego" up close. This pass walks a finished ship and swaps each
 * primitive for a smoother equivalent with the same dimensions:
 *   Box      → RoundedBox (bevelled edges catch rim light like machined panels)
 *   Cylinder / Cone / Torus / Sphere / Capsule / Lathe / Tube → higher segment counts
 * Geometries that had transforms baked in (e.g. geo.rotateX) are detected by comparing
 * bounding boxes and left untouched, so nothing moves.
 */
const REFINE_MIN_RADIAL = 40;
const REFINE_MIN_TORUS_TUBULAR = 64;
const REFINE_MIN_TUBE_RADIAL = 12;
// Bevel radius as a fraction of a box's smallest dimension
const BOX_BEVEL_FRACTION = 0.18;

function sameBounds(a, b) {
  a.computeBoundingBox();
  b.computeBoundingBox();
  const EPS = 1e-3;
  return a.boundingBox.min.distanceTo(b.boundingBox.min) < EPS && a.boundingBox.max.distanceTo(b.boundingBox.max) < EPS;
}

function refinedVersion(geo) {
  const p = geo.parameters;
  if (!p) return null;
  switch (geo.type) {
    case 'BoxGeometry': {
      const minDim = Math.min(p.width, p.height, p.depth);
      return new RoundedBoxGeometry(p.width, p.height, p.depth, 3, minDim * BOX_BEVEL_FRACTION);
    }
    case 'CylinderGeometry':
      if (p.radialSegments >= REFINE_MIN_RADIAL) return null;
      return new THREE.CylinderGeometry(
        p.radiusTop, p.radiusBottom, p.height, REFINE_MIN_RADIAL,
        p.heightSegments, p.openEnded, p.thetaStart, p.thetaLength
      );
    case 'ConeGeometry':
      if (p.radialSegments >= REFINE_MIN_RADIAL) return null;
      return new THREE.ConeGeometry(
        p.radius, p.height, REFINE_MIN_RADIAL, p.heightSegments, p.openEnded, p.thetaStart, p.thetaLength
      );
    case 'TorusGeometry':
      if (p.tubularSegments >= REFINE_MIN_TORUS_TUBULAR && p.radialSegments >= 16) return null;
      return new THREE.TorusGeometry(
        p.radius, p.tube, Math.max(16, p.radialSegments), Math.max(REFINE_MIN_TORUS_TUBULAR, p.tubularSegments), p.arc
      );
    case 'SphereGeometry':
      if (p.widthSegments >= 32) return null;
      return new THREE.SphereGeometry(
        p.radius, 32, 24, p.phiStart, p.phiLength, p.thetaStart, p.thetaLength
      );
    case 'CapsuleGeometry':
      if (p.radialSegments >= 32) return null;
      return new THREE.CapsuleGeometry(p.radius, p.height ?? p.length, 8, 32);
    case 'LatheGeometry':
      if (p.segments >= 48) return null;
      return new THREE.LatheGeometry(p.points, 48, p.phiStart, p.phiLength);
    case 'TubeGeometry':
      if (p.radialSegments >= REFINE_MIN_TUBE_RADIAL) return null;
      return new THREE.TubeGeometry(p.path, Math.max(p.tubularSegments, 32), p.radius, REFINE_MIN_TUBE_RADIAL, p.closed);
    default:
      return null;
  }
}

export function refineShipGeometry(root) {
  const cache = new Map(); // shared source geometry → refined replacement (or null)
  root.traverse((obj) => {
    if (!obj.isMesh || obj.isInstancedMesh || !obj.geometry) return;
    const src = obj.geometry;
    if (!cache.has(src)) {
      let next = refinedVersion(src);
      if (next && !sameBounds(src, next)) {
        next.dispose();
        next = null;
      }
      cache.set(src, next);
    }
    const next = cache.get(src);
    if (next) obj.geometry = next;
  });
  for (const [src, next] of cache) if (next) src.dispose();
}
