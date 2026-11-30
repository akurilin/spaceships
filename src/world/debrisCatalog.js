import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Palette of baked vertex-color tints multiplied with the sector-harmonized debris PBR
 * material. Values stay bright enough (0.36..1.05) so surfaces remain legible under
 * gothic post-processing while creating crisp silhouette & depth contrast across sub-parts.
 */
const TONE = {
  HULL: new THREE.Color(0.95, 0.97, 0.99),
  RIB_LIGHT: new THREE.Color(1.04, 1.01, 0.95),
  GUNMETAL: new THREE.Color(0.76, 0.80, 0.84),
  DARK_IRON: new THREE.Color(0.48, 0.52, 0.57),
  BRASS: new THREE.Color(1.02, 0.84, 0.56),
  SCORCH: new THREE.Color(0.32, 0.30, 0.30)
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function flipNonIndexedWinding(geo) {
  const attrs = geo.attributes;
  const count = attrs.position.count;
  for (const name of Object.keys(attrs)) {
    const attr = attrs[name];
    const itemSize = attr.itemSize;
    const arr = attr.array;
    for (let i = 0; i < count; i += 3) {
      const b = (i + 1) * itemSize;
      const c = (i + 2) * itemSize;
      for (let k = 0; k < itemSize; k++) {
        const tmp = arr[b + k];
        arr[b + k] = arr[c + k];
        arr[c + k] = tmp;
      }
    }
    attr.needsUpdate = true;
  }
}

/**
 * Lightweight kitbashing builder that composes multiple transformed, vertex-tinted
 * sub-geometries into a single merged, centered, normalized BufferGeometry suitable
 * for InstancedMesh + BVH triangle collision.
 */
class DebrisBuilder {
  constructor() {
    this.parts = [];
    this._mat = new THREE.Matrix4();
    this._pos = new THREE.Vector3();
    this._quat = new THREE.Quaternion();
    this._euler = new THREE.Euler();
    this._scale = new THREE.Vector3();
  }

  /**
   * Adds a BufferGeometry part with transform, tone color, and optional UV scale.
   * Ownership of `rawGeo` is taken and it is disposed once normalized.
   */
  add(rawGeo, { pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1], tone = TONE.HULL, uvScale = 1 } = {}) {
    const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo.clone();
    rawGeo.dispose();

    this._pos.set(pos[0], pos[1], pos[2]);
    this._euler.set(rot[0], rot[1], rot[2]);
    this._quat.setFromEuler(this._euler);
    this._scale.set(scale[0], scale[1], scale[2]);
    this._mat.compose(this._pos, this._quat, this._scale);

    geo.applyMatrix4(this._mat);
    if (this._mat.determinant() < 0) {
      flipNonIndexedWinding(geo);
    }

    if (!geo.attributes.normal) {
      geo.computeVertexNormals();
    } else if (this._mat.determinant() < 0) {
      geo.computeVertexNormals();
    }

    const vCount = geo.attributes.position.count;
    if (!geo.attributes.uv) {
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(vCount * 2), 2));
    } else if (uvScale !== 1) {
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, uv.getX(i) * uvScale, uv.getY(i) * uvScale);
      }
    }

    // Strip extra attributes so mergeGeometries never mismatches
    for (const key of Object.keys(geo.attributes)) {
      if (key !== 'position' && key !== 'normal' && key !== 'uv') {
        geo.deleteAttribute(key);
      }
    }

    // Ensure Float32Array for all attributes
    for (const key of ['position', 'normal', 'uv']) {
      const attr = geo.attributes[key];
      if (!(attr.array instanceof Float32Array)) {
        geo.setAttribute(key, new THREE.Float32BufferAttribute(Float32Array.from(attr.array), attr.itemSize));
      }
    }

    // Bake vertex color with subtle per-vertex shade variation
    const colors = new Float32Array(vCount * 3);
    const r = tone.r;
    const g = tone.g;
    const b = tone.b;
    for (let i = 0; i < vCount; i++) {
      colors[i * 3 + 0] = r;
      colors[i * 3 + 1] = g;
      colors[i * 3 + 2] = b;
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.clearGroups();

    this.parts.push(geo);
    return this;
  }

  box(w, h, d, opts) {
    return this.add(new THREE.BoxGeometry(w, h, d), opts);
  }

  cyl(rt, rb, h, segs = 10, opts = {}, openEnded = false, thetaStart = 0, thetaLen = Math.PI * 2) {
    return this.add(new THREE.CylinderGeometry(rt, rb, h, segs, 1, openEnded, thetaStart, thetaLen), opts);
  }

  torus(r, tube, rSegs = 6, tSegs = 18, arc = Math.PI * 2, opts = {}) {
    return this.add(new THREE.TorusGeometry(r, tube, rSegs, tSegs, arc), opts);
  }

  extrude(shape, depth, opts = {}, extrudeOpts = {}) {
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: extrudeOpts.bevelEnabled ?? true,
      bevelThickness: extrudeOpts.bevelThickness ?? 0.04,
      bevelSize: extrudeOpts.bevelSize ?? 0.035,
      bevelSegments: extrudeOpts.bevelSegments ?? 1,
      curveSegments: extrudeOpts.curveSegments ?? 8
    });
    geo.translate(0, 0, -depth * 0.5);
    return this.add(geo, { uvScale: 0.45, ...opts });
  }

  lathe(pts, segs = 14, opts = {}, phiStart = 0, phiLength = Math.PI * 2) {
    const vecs = pts.map(([x, y]) => new THREE.Vector2(x, y));
    return this.add(new THREE.LatheGeometry(vecs, segs, phiStart, phiLength), opts);
  }

  pipe(points, radius, opts = {}, tubularSegs = 10, radialSegs = 6) {
    const curve = new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
    return this.add(new THREE.TubeGeometry(curve, tubularSegs, radius, radialSegs, false), opts);
  }

  /**
   * Adds a small cluster of jagged broken structural girders erupting from a sheared edge.
   */
  addBrokenGirders(origin, dir, count, seed, { length = 0.65, spread = 0.42, thick = 0.055, tone = TONE.SCORCH } = {}) {
    const rng = mulberry32(seed);
    const axis = new THREE.Vector3(...dir).normalize();
    const up = Math.abs(axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const right = new THREE.Vector3().crossVectors(axis, up).normalize();
    const orthoUp = new THREE.Vector3().crossVectors(right, axis).normalize();
    const baseQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
    const tmpQuat = new THREE.Quaternion();
    const tmpEuler = new THREE.Euler();

    for (let i = 0; i < count; i++) {
      const len = length * (0.45 + rng() * 0.85);
      const offR = (rng() - 0.5) * 2 * spread;
      const offU = (rng() - 0.5) * 2 * spread;
      const px = origin[0] + right.x * offR + orthoUp.x * offU + axis.x * (len * 0.42);
      const py = origin[1] + right.y * offR + orthoUp.y * offU + axis.y * (len * 0.42);
      const pz = origin[2] + right.z * offR + orthoUp.z * offU + axis.z * (len * 0.42);

      tmpEuler.set((rng() - 0.5) * 0.5, (rng() - 0.5) * 0.5, (rng() - 0.5) * 0.5);
      tmpQuat.copy(baseQuat).multiply(new THREE.Quaternion().setFromEuler(tmpEuler));
      const finalEuler = new THREE.Euler().setFromQuaternion(tmpQuat);

      this.box(thick * (0.8 + rng() * 0.5), len, thick * (0.8 + rng() * 0.5), {
        pos: [px, py, pz],
        rot: [finalEuler.x, finalEuler.y, finalEuler.z],
        tone: i % 2 === 0 ? tone : TONE.DARK_IRON
      });
    }
    return this;
  }

  /**
   * Merges all accumulated parts, centers bounding box at origin, applies optional
   * subtle battle-damage warp / scorch, and normalizes bounding radius to `targetRadius`.
   */
  build({ targetRadius = 1.45, warpAmount = 0, warpSeed = 1, scorchAxis = null } = {}) {
    const merged = mergeGeometries(this.parts, false);
    for (const p of this.parts) p.dispose();
    this.parts.length = 0;

    if (!merged) {
      throw new Error('DebrisBuilder: failed to merge debris sub-geometries');
    }

    // Center at geometric bounding-box center
    merged.computeBoundingBox();
    const center = new THREE.Vector3();
    merged.boundingBox.getCenter(center);
    merged.translate(-center.x, -center.y, -center.z);

    // Optional deterministic blast warp (great for bent beams & torn hull slabs)
    if (warpAmount > 0) {
      const pos = merged.attributes.position;
      const p1 = warpSeed * 1.7;
      const p2 = warpSeed * 3.1;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        const dx = Math.sin(y * 2.1 + p1) * warpAmount;
        const dy = Math.cos(z * 1.9 + p2) * warpAmount * 0.6;
        const dz = Math.sin(x * 2.3 - p1) * warpAmount;
        pos.setXYZ(i, x + dx, y + dy, z + dz);
      }
      merged.computeVertexNormals();
    }

    // Optional blast scorch gradient along one axis ('+z', '-z', '+y', '-y', '+x', '-x')
    if (scorchAxis) {
      merged.computeBoundingBox();
      const bb = merged.boundingBox;
      const pos = merged.attributes.position;
      const col = merged.attributes.color;
      const axisIdx = scorchAxis[1] === 'x' ? 0 : scorchAxis[1] === 'y' ? 1 : 2;
      const isPos = scorchAxis[0] === '+';
      const minV = axisIdx === 0 ? bb.min.x : axisIdx === 1 ? bb.min.y : bb.min.z;
      const maxV = axisIdx === 0 ? bb.max.x : axisIdx === 1 ? bb.max.y : bb.max.z;
      const span = Math.max(0.001, maxV - minV);
      for (let i = 0; i < pos.count; i++) {
        const v = axisIdx === 0 ? pos.getX(i) : axisIdx === 1 ? pos.getY(i) : pos.getZ(i);
        const t = isPos ? (v - minV) / span : (maxV - v) / span;
        if (t > 0.62) {
          const s = THREE.MathUtils.smoothstep(t, 0.62, 1.0) * 0.58;
          col.setXYZ(
            i,
            col.getX(i) * (1 - s) + 0.14 * s,
            col.getY(i) * (1 - s) + 0.12 * s,
            col.getZ(i) * (1 - s) + 0.12 * s
          );
        }
      }
    }

    // Normalize max radius so all 20 models share consistent world-space scaling semantics
    merged.computeBoundingSphere();
    const r = merged.boundingSphere.radius || 1;
    const scale = targetRadius / r;
    merged.scale(scale, scale, scale);
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    return merged;
  }
}

/**
 * Helper: builds a 2D pointed gothic ogive arch shape (outer arch with hollow inner lancet cutout).
 */
function makeGothicArchShape(outerW, outerH, thickness) {
  const hw = outerW * 0.5;
  const shape = new THREE.Shape();
  shape.moveTo(-hw, 0);
  shape.lineTo(-hw, outerH * 0.42);
  shape.quadraticCurveTo(-hw * 0.92, outerH * 0.82, 0, outerH);
  shape.quadraticCurveTo(hw * 0.92, outerH * 0.82, hw, outerH * 0.42);
  shape.lineTo(hw, 0);

  const iw = Math.max(0.08, hw - thickness);
  const ih = Math.max(0.15, outerH - thickness * 1.15);
  shape.lineTo(iw, 0);
  shape.lineTo(iw, ih * 0.42);
  shape.quadraticCurveTo(iw * 0.88, ih * 0.78, 0, ih);
  shape.quadraticCurveTo(-iw * 0.88, ih * 0.78, -iw, ih * 0.42);
  shape.lineTo(-iw, 0);
  shape.closePath();
  return shape;
}

// ============================================================================
// 20 HUMAN GOTHIC-INDUSTRIAL SPACE DEBRIS MODELS
// ============================================================================

/** 1. Shattered Armored Prow Ram — iconic gothic battleship bow wedge */
function buildGothicProwRam() {
  const b = new DebrisBuilder();

  // Sharp gothic armored bow silhouette extruded laterally
  const prow = new THREE.Shape();
  prow.moveTo(-1.1, -0.78);
  prow.lineTo(0.85, -0.58);
  prow.lineTo(1.55, 0.04); // Razor ram prow tip
  prow.lineTo(0.95, 0.68);
  prow.lineTo(-0.35, 0.86);
  prow.lineTo(-1.1, 0.66);
  prow.lineTo(-0.88, 0.15); // Jagged torn aft breach
  prow.lineTo(-1.18, -0.26);
  prow.closePath();
  b.extrude(prow, 0.68, { tone: TONE.HULL });

  // Stepped armored side cheek plates with sloped bevels
  for (const side of [-1, 1]) {
    b.box(1.55, 0.72, 0.18, { pos: [0.02, 0.02, side * 0.42], rot: [0, 0, -0.08], tone: TONE.GUNMETAL });
    b.box(0.95, 0.36, 0.14, { pos: [0.35, -0.18, side * 0.50], rot: [0, 0, 0.14], tone: TONE.RIB_LIGHT });
    // Gothic vertical buttress ribs along prow cheeks
    for (let i = 0; i < 4; i++) {
      b.box(0.11, 0.96 - i * 0.12, 0.15, {
        pos: [-0.55 + i * 0.44, 0.05, side * 0.48],
        rot: [0, 0, -0.12],
        tone: i === 1 ? TONE.BRASS : TONE.DARK_IRON
      });
    }
  }

  // Crenellated dorsal armor spine ridge + ramming spur
  b.box(1.72, 0.24, 0.30, { pos: [-0.08, 0.78, 0], rot: [0, 0, -0.14], tone: TONE.RIB_LIGHT });
  for (let i = 0; i < 4; i++) {
    b.box(0.20, 0.18, 0.36, { pos: [-0.72 + i * 0.44, 0.92 - i * 0.06, 0], tone: TONE.DARK_IRON });
  }

  // Recessed prow torpedo/lance tube sticking out of upper bow
  b.cyl(0.10, 0.12, 0.82, 8, { pos: [1.05, 0.36, 0], rot: [0, 0, Math.PI / 2], tone: TONE.DARK_IRON });
  b.cyl(0.14, 0.14, 0.10, 8, { pos: [1.38, 0.36, 0], rot: [0, 0, Math.PI / 2], tone: TONE.BRASS });

  // Jagged torn aft keel girders
  b.addBrokenGirders([-1.05, 0.0, 0], [-1, 0, 0], 6, 101, { length: 0.85, spread: 0.48, thick: 0.075 });

  return b.build({ targetRadius: 1.55, scorchAxis: '-x' });
}

/** 2. Vaulted Hull Rib & Flying Buttress — pointed gothic nave arch */
function buildCathedralRibArch() {
  const b = new DebrisBuilder();
  const archShape = makeGothicArchShape(2.15, 2.25, 0.28);

  // Twin parallel gothic pointed bulkhead ribs
  b.extrude(archShape, 0.18, { pos: [0, -1.0, -0.52], tone: TONE.HULL });
  b.extrude(archShape, 0.18, { pos: [0, -1.0, 0.52], tone: TONE.GUNMETAL });

  // Vaulted longitudinal ridge beam + flanking purlins connecting both arches
  b.box(0.24, 0.28, 1.32, { pos: [0, 1.18, 0], tone: TONE.RIB_LIGHT });
  for (const side of [-1, 1]) {
    b.box(0.22, 0.20, 1.24, { pos: [side * 0.72, 0.56, 0], rot: [0, 0, side * 0.62], tone: TONE.DARK_IRON });
    b.box(0.32, 0.24, 1.36, { pos: [side * 0.96, -0.88, 0], tone: TONE.DARK_IRON });

    // Exterior flying buttress diagonal fins on both sides
    b.box(0.14, 1.15, 0.20, { pos: [side * 1.18, -0.22, -0.52], rot: [0, 0, side * 0.32], tone: TONE.RIB_LIGHT });
    b.box(0.14, 0.95, 0.20, { pos: [side * 1.14, -0.30, 0.52], rot: [0, 0, side * 0.28], tone: TONE.GUNMETAL });
  }

  // Torn outer armor hull slab still clinging to the starboard flank
  b.box(0.12, 1.28, 1.28, { pos: [1.04, -0.18, 0.04], rot: [0, 0, 0.12], tone: TONE.HULL });
  b.box(0.16, 0.16, 1.34, { pos: [1.08, 0.22, 0.04], tone: TONE.BRASS });

  // Jagged sheared deck struts at the arch footings
  b.addBrokenGirders([-0.96, -1.0, 0], [0, -1, 0], 4, 202, { length: 0.65, spread: 0.35, thick: 0.07 });
  b.addBrokenGirders([0.96, -1.0, 0], [0, -1, 0], 3, 203, { length: 0.55, spread: 0.32, thick: 0.07 });

  return b.build({ targetRadius: 1.55, warpAmount: 0.03, warpSeed: 2, scorchAxis: '-y' });
}

/** 3. Torn Ribbed Hull Plating — upgraded thick double-wall curved hull arc */
function buildCurvedArmorPlate() {
  const b = new DebrisBuilder();
  const arcLen = Math.PI * 0.62;

  // Outer curved armor shell (double-skinned thickness via inner + outer arcs)
  b.cyl(1.45, 1.45, 1.85, 10, { tone: TONE.HULL }, true, 0, arcLen);
  b.cyl(1.33, 1.33, 1.80, 10, { tone: TONE.DARK_IRON }, true, 0.03, arcLen - 0.06);

  // Bold longitudinal external stiffening ribs following the cylinder curve
  const ribCount = 5;
  for (let i = 0; i < ribCount; i++) {
    const a = 0.06 + (i / (ribCount - 1)) * (arcLen - 0.12);
    const rx = Math.sin(a) * 1.48;
    const rz = Math.cos(a) * 1.48;
    b.box(0.12, 1.92 - (i === 4 ? 0.38 : 0), 0.16, {
      pos: [rx, i === 4 ? -0.15 : 0, rz],
      rot: [0, a, 0],
      tone: i % 2 === 0 ? TONE.RIB_LIGHT : TONE.GUNMETAL
    });
  }

  // Heavy transverse curved structural ring frames on the inside & outside
  for (const yPos of [-0.68, 0.05, 0.68]) {
    b.torus(1.39, 0.09, 6, 12, arcLen, {
      pos: [0, yPos, 0],
      rot: [-Math.PI / 2, 0, -Math.PI / 2],
      tone: yPos === 0.05 ? TONE.BRASS : TONE.DARK_IRON
    });
  }

  // Torn girders protruding off one sheared vertical edge
  const endX = Math.sin(arcLen) * 1.39;
  const endZ = Math.cos(arcLen) * 1.39;
  b.addBrokenGirders([endX, 0, endZ], [Math.cos(arcLen), 0, -Math.sin(arcLen)], 5, 303, {
    length: 0.72,
    spread: 0.55,
    thick: 0.06
  });

  return b.build({ targetRadius: 1.5, warpAmount: 0.065, warpSeed: 3, scorchAxis: '+y' });
}

/** 4. Ripped Broadside Macro-Cannon Deck — warship gun casemate */
function buildBroadsideGunCasemate() {
  const b = new DebrisBuilder();

  // Sloped gothic armored gun-deck casemate glacis profile
  const glacis = new THREE.Shape();
  glacis.moveTo(-1.05, -0.58);
  glacis.lineTo(0.62, -0.56);
  glacis.lineTo(0.95, -0.32);
  glacis.lineTo(0.92, 0.34);
  glacis.lineTo(0.55, 0.64);
  glacis.lineTo(-0.98, 0.58);
  glacis.lineTo(-1.12, 0.14);
  glacis.closePath();
  b.extrude(glacis, 1.24, { tone: TONE.HULL });

  // Crenellated dorsal armor crest & flanking gothic cheek buttresses
  b.box(1.42, 0.18, 0.88, { pos: [-0.22, 0.68, 0], tone: TONE.RIB_LIGHT });
  for (const zSide of [-1, 1]) {
    b.box(0.52, 0.94, 0.22, { pos: [0.88, 0.02, zSide * 0.58], tone: TONE.GUNMETAL });
    b.box(1.52, 0.16, 0.16, { pos: [-0.14, 0.24, zSide * 0.70], tone: TONE.BRASS });
    b.box(1.52, 0.18, 0.16, { pos: [-0.14, -0.26, zSide * 0.70], tone: TONE.DARK_IRON });
    for (let i = 0; i < 3; i++) {
      b.box(0.14, 0.98, 0.18, { pos: [-0.72 + i * 0.54, 0.0, zSide * 0.68], tone: TONE.DARK_IRON });
    }
  }
  // Recessed dark gun-port embrasure core + central armored divider pillar
  b.box(0.32, 0.68, 0.96, { pos: [0.84, 0.02, 0], tone: TONE.SCORCH });
  b.box(0.48, 0.88, 0.22, { pos: [0.86, 0.02, 0], tone: TONE.RIB_LIGHT });

  // Twin heavy macro-cannon barrels (one intact with muzzle collar, one sheared & bent!)
  // Intact starboard barrel
  b.cyl(0.13, 0.16, 1.52, 10, { pos: [1.46, 0.05, 0.30], rot: [0, 0, Math.PI / 2], tone: TONE.GUNMETAL });
  b.cyl(0.20, 0.20, 0.22, 10, { pos: [1.14, 0.05, 0.30], rot: [0, 0, Math.PI / 2], tone: TONE.DARK_IRON });
  b.cyl(0.18, 0.14, 0.24, 10, { pos: [2.18, 0.05, 0.30], rot: [0, 0, Math.PI / 2], tone: TONE.BRASS });
  // Sheared port barrel (shorter, tilted slightly down from blast)
  b.cyl(0.14, 0.16, 0.94, 10, { pos: [1.16, -0.02, -0.30], rot: [0, 0.08, Math.PI / 2 + 0.14], tone: TONE.SCORCH });
  b.cyl(0.20, 0.20, 0.20, 10, { pos: [1.02, 0.0, -0.30], rot: [0, 0, Math.PI / 2], tone: TONE.DARK_IRON });

  // Exposed rear recoil cradle & torn deck girders at back and bottom
  b.addBrokenGirders([-1.08, 0, 0], [-1, 0, 0], 5, 404, { length: 0.68, spread: 0.44, thick: 0.07 });
  b.addBrokenGirders([-0.15, -0.60, 0], [0, -1, 0], 4, 405, { length: 0.52, spread: 0.48, thick: 0.065 });

  return b.build({ targetRadius: 1.55, scorchAxis: '-x' });
}

/** 5. Severed Bridge Citadel Cupola — stepped gothic command tower */
function buildCommandCitadelSpire() {
  const b = new DebrisBuilder();

  // Heavy stepped octagonal armored lower bastion
  b.cyl(0.88, 1.06, 0.78, 8, { pos: [0, -0.58, 0], tone: TONE.HULL });
  b.cyl(0.96, 0.96, 0.14, 8, { pos: [0, -0.18, 0], tone: TONE.DARK_IRON });

  // Recessed armored bridge observation tier (dark visor core + 8 buttress pillars!)
  b.cyl(0.68, 0.72, 0.46, 8, { pos: [0, 0.12, 0], tone: TONE.SCORCH });
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    b.box(0.14, 1.15, 0.22, {
      pos: [Math.cos(a) * 0.84, -0.15, Math.sin(a) * 0.84],
      rot: [0, -a, 0],
      tone: i % 2 === 0 ? TONE.RIB_LIGHT : TONE.GUNMETAL
    });
  }

  // Overhanging cathedral brow crown & stepped pyramid cupola roof
  b.cyl(0.74, 0.98, 0.34, 8, { pos: [0, 0.52, 0], tone: TONE.HULL });
  b.cyl(0.42, 0.68, 0.36, 8, { pos: [0, 0.84, 0], tone: TONE.GUNMETAL });
  b.cyl(0.48, 0.48, 0.08, 8, { pos: [0, 0.68, 0], tone: TONE.BRASS });

  // Snapped dorsal reliquary/vox spire + cross-bar
  b.cyl(0.05, 0.13, 0.95, 6, { pos: [0, 1.44, 0], rot: [0.14, 0, -0.18], tone: TONE.DARK_IRON });
  b.box(0.62, 0.06, 0.06, { pos: [0.06, 1.56, 0.04], rot: [0, 0.3, -0.18], tone: TONE.RIB_LIGHT });

  // Sheared neck girders tearing out the underside
  b.addBrokenGirders([0, -0.96, 0], [0, -1, 0], 6, 505, { length: 0.68, spread: 0.55, thick: 0.07 });

  return b.build({ targetRadius: 1.5, scorchAxis: '-y' });
}

/** 6. Fractured Battleship Keel Spine — armored dorsal vertebrae chunk */
function buildKeelSpineSegment() {
  const b = new DebrisBuilder();

  // Trapezoidal armored spinal hull cross-section extruded along Z
  const keel = new THREE.Shape();
  keel.moveTo(-0.78, -0.45);
  keel.lineTo(0.78, -0.45);
  keel.lineTo(0.92, 0.05);
  keel.lineTo(0.48, 0.62);
  keel.lineTo(-0.48, 0.62);
  keel.lineTo(-0.92, 0.05);
  keel.closePath();
  b.extrude(keel, 2.2, { tone: TONE.HULL });

  // Heavy raised dorsal ridge armor cap
  b.box(0.56, 0.24, 2.34, { pos: [0, 0.70, 0], tone: TONE.RIB_LIGHT });

  // 4 bold transverse gothic bulkhead ribs wrapping the spine like vertebrae
  for (let i = 0; i < 4; i++) {
    const z = -0.82 + i * 0.55;
    b.box(2.04, 0.22, 0.16, { pos: [0, 0.02, z], tone: TONE.DARK_IRON });
    b.box(1.16, 0.95, 0.14, { pos: [0, 0.18, z], tone: i === 1 ? TONE.BRASS : TONE.GUNMETAL });
  }

  // Torn longitudinal spine I-beams jutting out both snapped ends
  b.addBrokenGirders([0, 0, 1.1], [0, 0, 1], 5, 606, { length: 0.85, spread: 0.52, thick: 0.075 });
  b.addBrokenGirders([0, 0, -1.1], [0, 0, -1], 5, 607, { length: 0.75, spread: 0.48, thick: 0.075 });

  return b.build({ targetRadius: 1.6, warpAmount: 0.035, warpSeed: 6, scorchAxis: '+z' });
}

/** 7. Severed Ribbed Engine Bell — colossal retro-thruster nozzle */
function buildRibbedThrusterBell() {
  const b = new DebrisBuilder();

  // Double-walled flared lathe nozzle bell (hollow inside!)
  const bellPts = [
    [0.36, -0.75],
    [0.48, -0.52],
    [0.72, -0.10],
    [0.98, 0.42],
    [1.14, 0.78],
    [1.06, 0.78],
    [0.86, 0.38],
    [0.58, -0.12],
    [0.32, -0.62],
    [0.24, -0.75]
  ];
  b.lathe(bellPts, 18, { tone: TONE.DARK_IRON });

  // 12 bold external longitudinal cooling ribs matching the bell slope
  const ribCount = 12;
  for (let i = 0; i < ribCount; i++) {
    if (i === 5) continue; // One rib blasted off for authentic battle damage!
    const a = (i / ribCount) * Math.PI * 2;
    const midR = 0.77;
    b.box(0.08, 1.48, 0.14, {
      pos: [Math.cos(a) * midR, 0.04, Math.sin(a) * midR],
      rot: [0, -a, -0.44],
      tone: i % 3 === 0 ? TONE.RIB_LIGHT : TONE.GUNMETAL
    });
  }

  // Two heavy circumferential reinforcing flange rings
  b.torus(0.62, 0.075, 6, 18, Math.PI * 2, { pos: [0, -0.26, 0], rot: [Math.PI / 2, 0, 0], tone: TONE.BRASS });
  b.torus(1.02, 0.085, 6, 18, Math.PI * 2, { pos: [0, 0.48, 0], rot: [Math.PI / 2, 0, 0], tone: TONE.HULL });

  // Sheared turbine manifold neck + snapped coolant pipes on throat end
  b.cyl(0.46, 0.38, 0.42, 10, { pos: [0, -0.92, 0], tone: TONE.HULL });
  b.addBrokenGirders([0, -1.10, 0], [0, -1, 0], 5, 707, { length: 0.65, spread: 0.34, thick: 0.065 });

  return b.build({ targetRadius: 1.5, scorchAxis: '+y' });
}

/** 8. Wrecked Twin-Engine Nacelle — sheared corvette/bomber propulsion pod */
function buildTwinNacellePod() {
  const b = new DebrisBuilder();

  // Chamfered armored cowling shroud
  b.box(1.24, 0.68, 1.75, { pos: [0, 0.02, 0], tone: TONE.HULL });
  b.box(0.86, 0.26, 1.88, { pos: [0, 0.44, -0.05], tone: TONE.RIB_LIGHT });
  b.box(1.36, 0.20, 0.24, { pos: [0, 0.0, 0.42], tone: TONE.BRASS });
  b.box(1.36, 0.20, 0.24, { pos: [0, 0.0, -0.35], tone: TONE.DARK_IRON });

  // Twin staggered thruster nozzles at aft (+Z)
  // Intact starboard nozzle + converging petals
  b.cyl(0.32, 0.26, 0.62, 10, { pos: [0.34, -0.04, 1.05], rot: [Math.PI / 2, 0, 0], tone: TONE.DARK_IRON }, true);
  b.torus(0.31, 0.055, 6, 14, Math.PI * 2, { pos: [0.34, -0.04, 0.92], tone: TONE.GUNMETAL });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    b.box(0.12, 0.05, 0.34, {
      pos: [0.34 + Math.cos(a) * 0.27, -0.04 + Math.sin(a) * 0.27, 1.38],
      rot: [0, 0, a],
      tone: TONE.GUNMETAL
    });
  }
  // Crushed / truncated port nozzle
  b.cyl(0.29, 0.24, 0.34, 10, { pos: [-0.34, -0.04, 0.96], rot: [Math.PI / 2 + 0.14, 0.1, 0], tone: TONE.SCORCH }, true);

  // Dorsal radiator fin bank
  for (let i = 0; i < 5; i++) {
    b.box(0.76, 0.22, 0.06, { pos: [0, 0.64, -0.62 + i * 0.28], tone: TONE.DARK_IRON });
  }

  // Torn-off side wing-pylon bracket
  b.box(0.72, 0.16, 0.96, { pos: [-0.88, 0.12, -0.08], rot: [0, 0, -0.18], tone: TONE.GUNMETAL });
  b.addBrokenGirders([0, 0, -0.88], [0, 0, -1], 5, 808, { length: 0.72, spread: 0.42, thick: 0.06 });

  return b.build({ targetRadius: 1.5, scorchAxis: '-z' });
}

/** 9. Ruptured Reactor Containment Cage — armored plasma core in gothic iron ribs */
function buildPlasmaReactorCore() {
  const b = new DebrisBuilder();

  // Inner faceted magnetic containment sphere/drum
  b.add(new THREE.IcosahedronGeometry(0.68, 1), { tone: TONE.SCORCH });

  // 3 heavy magnetic field containment torus coils around the core
  b.torus(0.78, 0.085, 6, 16, Math.PI * 2, { rot: [Math.PI / 2, 0, 0], tone: TONE.BRASS });
  b.torus(0.78, 0.075, 6, 16, Math.PI * 2, { pos: [0, 0.36, 0], rot: [Math.PI / 2, 0, 0], tone: TONE.GUNMETAL });
  b.torus(0.78, 0.075, 6, 16, Math.PI * 2, { pos: [0, -0.36, 0], rot: [Math.PI / 2, 0, 0], tone: TONE.GUNMETAL });

  // 4-ribbed gothic iron cage cradle (1 rib snapped open!)
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const arc = i === 2 ? Math.PI * 0.55 : Math.PI;
    b.torus(1.02, 0.10, 6, 14, arc, {
      rot: [0, a, -Math.PI / 2],
      tone: i % 2 === 0 ? TONE.HULL : TONE.DARK_IRON
    });
  }

  // Heavy bolted octagonal polar end-caps
  b.cyl(0.64, 0.78, 0.34, 8, { pos: [0, 1.04, 0], tone: TONE.RIB_LIGHT });
  b.cyl(0.78, 0.64, 0.34, 8, { pos: [0, -1.04, 0], tone: TONE.HULL });

  // Remaining quadrant of outer armored blast-shielding
  b.cyl(1.16, 1.16, 1.18, 6, { tone: TONE.HULL }, true, 0, Math.PI * 0.65);

  // Snapped coolant transfer elbow pipes
  b.pipe(
    [
      [0.62, 0.92, 0.1],
      [1.18, 0.85, 0.2],
      [1.35, 0.32, 0.25]
    ],
    0.075,
    { tone: TONE.GUNMETAL }
  );
  b.addBrokenGirders([0, -1.20, 0], [0, -1, 0], 4, 909, { length: 0.62, spread: 0.42, thick: 0.065 });

  return b.build({ targetRadius: 1.48, scorchAxis: '+x' });
}

/** 10. Torn Thermal Radiator Fin Boom — cruiser heat-rejection wing */
function buildRadiatorWingArray() {
  const b = new DebrisBuilder();

  // Heavy central structural coolant spine boom
  b.box(0.24, 0.22, 3.1, { pos: [0, 0, 0], tone: TONE.DARK_IRON });
  // Parallel coolant header pipes along the boom
  for (const side of [-1, 1]) {
    b.cyl(0.055, 0.055, 2.95, 6, { pos: [side * 0.20, 0.06, 0], rot: [Math.PI / 2, 0, 0], tone: TONE.BRASS });
  }

  // Heavy armored hinge yoke at the snapped root (-Z)
  b.box(0.76, 0.56, 0.52, { pos: [0, 0, -1.55], tone: TONE.HULL });
  b.cyl(0.22, 0.22, 0.82, 8, { pos: [0, 0, -1.55], rot: [0, 0, Math.PI / 2], tone: TONE.RIB_LIGHT });

  // Array of segmented radiator fin panels flanking both sides (with blast-damaged gaps & bends!)
  const finCount = 8;
  for (let i = 0; i < finCount; i++) {
    const z = -1.05 + i * 0.34;
    for (const side of [-1, 1]) {
      // Skip 2 missing panels for realistic wreckage look
      if ((i === 3 && side === 1) || (i === 6 && side === -1)) continue;
      const bent = i === 4 && side === 1 ? 0.32 : i === 7 && side === -1 ? -0.26 : 0;
      const finW = 0.88 - Math.abs(i - 3.5) * 0.04;
      // Outer gothic frame rail + thin heat-sink panel
      b.box(finW, 0.045, 0.24, {
        pos: [side * (0.22 + finW * 0.5), bent * 0.22, z],
        rot: [bent * 0.5, 0, bent],
        tone: i % 2 === 0 ? TONE.GUNMETAL : TONE.HULL
      });
      b.box(finW + 0.04, 0.09, 0.05, {
        pos: [side * (0.22 + finW * 0.5), bent * 0.22, z + 0.11],
        rot: [bent * 0.5, 0, bent],
        tone: TONE.DARK_IRON
      });
    }
  }

  // Snapped tip & root girders
  b.addBrokenGirders([0, 0, -1.80], [0, 0, -1], 4, 1010, { length: 0.55, spread: 0.32, thick: 0.055 });
  b.addBrokenGirders([0, 0, 1.55], [0, 0, 1], 3, 1011, { length: 0.45, spread: 0.22, thick: 0.05 });

  return b.build({ targetRadius: 1.65, warpAmount: 0.04, warpSeed: 10, scorchAxis: '+z' });
}

/** 11. Shattered Ring-Gate Segment — fractured crescent megastructure arc */
function buildFracturedRingArc() {
  const b = new DebrisBuilder();
  const R = 1.65;
  const arc = Math.PI * 0.62;

  // Concentric triple-ring structural skeleton arc
  b.torus(R + 0.18, 0.17, 6, 16, arc, { tone: TONE.HULL });
  b.torus(R - 0.16, 0.09, 6, 16, arc, { pos: [0, 0, 0.18], tone: TONE.DARK_IRON });
  b.torus(R - 0.16, 0.09, 6, 16, arc, { pos: [0, 0, -0.18], tone: TONE.DARK_IRON });
  b.torus(R - 0.32, 0.075, 6, 16, arc, { tone: TONE.GUNMETAL });

  // Radial truss cross-ribs inside the ring trench
  const ribCount = 7;
  for (let i = 0; i < ribCount; i++) {
    if (i === 2) continue;
    const a = (i / (ribCount - 1)) * arc;
    b.box(0.54, 0.09, 0.46, {
      pos: [Math.cos(a) * R, Math.sin(a) * R, 0],
      rot: [0, 0, a],
      tone: i % 2 === 0 ? TONE.GUNMETAL : TONE.DARK_IRON
    });
  }

  // One intact stepped gothic armor clamp superstructure block + twin antenna spires!
  const midA = arc * 0.46;
  const mx = Math.cos(midA) * (R + 0.05);
  const my = Math.sin(midA) * (R + 0.05);
  b.box(0.68, 0.54, 0.72, { pos: [mx, my, 0], rot: [0, 0, midA], tone: TONE.RIB_LIGHT });
  b.box(0.42, 0.36, 0.86, {
    pos: [mx + Math.cos(midA) * 0.18, my + Math.sin(midA) * 0.18, 0],
    rot: [0, 0, midA],
    tone: TONE.DARK_IRON
  });
  // Twin outward sensor spires on clamp
  for (const zOff of [-0.20, 0.22]) {
    const sLen = zOff < 0 ? 0.78 : 0.54;
    b.cyl(0.022, 0.06, sLen, 6, {
      pos: [mx + Math.cos(midA) * (0.34 + sLen * 0.48), my + Math.sin(midA) * (0.34 + sLen * 0.48), zOff],
      rot: [0, 0, midA - Math.PI / 2],
      tone: zOff < 0 ? TONE.BRASS : TONE.GUNMETAL
    });
  }

  // Jagged torn girders at both fractured ring ends
  b.addBrokenGirders([R, 0, 0], [0, -1, 0], 4, 1111, { length: 0.65, spread: 0.28, thick: 0.055 });
  b.addBrokenGirders([Math.cos(arc) * R, Math.sin(arc) * R, 0], [-Math.sin(arc), Math.cos(arc), 0], 4, 1112, {
    length: 0.72,
    spread: 0.28,
    thick: 0.055
  });

  return b.build({ targetRadius: 1.65 });
}

/** 12. Detached Airlock & Docking Ring — industrial collar with radial clamp dogs */
function buildAirlockDockingCollar() {
  const b = new DebrisBuilder();

  // Heavy outer armored collar ring + inner flange sleeve
  b.torus(1.05, 0.24, 8, 18, Math.PI * 2, { tone: TONE.HULL });
  b.cyl(0.92, 0.92, 0.56, 16, { rot: [Math.PI / 2, 0, 0], tone: TONE.DARK_IRON }, true);
  b.torus(1.24, 0.065, 6, 16, Math.PI * 1.45, { pos: [0, 0, 0.16], tone: TONE.BRASS });

  // 6 heavy radial docking clamp dogs around perimeter (1 sheared off)
  for (let i = 0; i < 6; i++) {
    if (i === 4) continue;
    const a = (i / 6) * Math.PI * 2;
    b.box(0.42, 0.26, 0.54, {
      pos: [Math.cos(a) * 1.20, Math.sin(a) * 1.20, 0.04],
      rot: [0, 0, a],
      tone: i % 2 === 0 ? TONE.RIB_LIGHT : TONE.GUNMETAL
    });
    // Jaw hook extending forward
    b.box(0.18, 0.14, 0.34, {
      pos: [Math.cos(a) * 1.08, Math.sin(a) * 1.08, 0.36],
      rot: [0, 0, a],
      tone: TONE.DARK_IRON
    });
  }

  // Partially-blasted circular iris bulkhead petals inside the aperture (4 of 6 remaining)
  for (let i = 0; i < 6; i++) {
    if (i === 1 || i === 2) continue; // Gaping hull breach through the airlock!
    const a = (i / 6) * Math.PI * 2 + 0.2;
    b.box(0.62, 0.38, 0.08, {
      pos: [Math.cos(a) * 0.52, Math.sin(a) * 0.52, -0.05],
      rot: [0.08 * (i % 2 ? 1 : -1), 0, a],
      tone: TONE.GUNMETAL
    });
  }

  // Torn corridor hull ribs trailing behind (-Z)
  b.addBrokenGirders([0, 0, -0.32], [0, 0, -1], 6, 1212, { length: 0.78, spread: 0.85, thick: 0.07 });

  return b.build({ targetRadius: 1.48, scorchAxis: '-z' });
}

/** 13. Severed Cruciform Vox & Sensor Mast — gothic cathedral spire */
function buildCruciformVoxSpire() {
  const b = new DebrisBuilder();

  // Tall tapered octagonal iron central spire
  b.cyl(0.05, 0.24, 3.2, 8, { pos: [0, 0.15, 0], tone: TONE.HULL });

  // Stepped gothic collar flanges along the mast
  for (const [y, r, tone] of [
    [-1.15, 0.36, TONE.DARK_IRON],
    [-0.45, 0.32, TONE.RIB_LIGHT],
    [0.35, 0.24, TONE.BRASS],
    [1.05, 0.16, TONE.GUNMETAL]
  ]) {
    b.cyl(r * 0.88, r, 0.16, 8, { pos: [0, y, 0], tone });
  }

  // Lower gothic octagonal armored sensor cage (4 vertical ribs + top/bottom rings)
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    b.box(0.08, 0.78, 0.12, {
      pos: [Math.cos(a) * 0.34, -0.80, Math.sin(a) * 0.34],
      rot: [0, -a, 0],
      tone: TONE.GUNMETAL
    });
  }

  // Primary bold gothic cruciform antenna crossbar + vertical sub-needles
  b.box(1.95, 0.09, 0.09, { pos: [0, 0.35, 0], tone: TONE.RIB_LIGHT });
  for (const xOff of [-0.88, -0.48, 0.48, 0.88]) {
    b.cyl(0.018, 0.032, 0.68, 6, { pos: [xOff, 0.35, 0], tone: TONE.DARK_IRON });
  }

  // Secondary upper perpendicular cruciform crossbar (slightly bent!)
  b.box(0.07, 0.07, 1.32, { pos: [0, 1.05, 0], rot: [0.12, 0, 0], tone: TONE.GUNMETAL });
  for (const zOff of [-0.58, 0.58]) {
    b.cyl(0.016, 0.025, 0.44, 6, { pos: [0, 1.05, zOff], tone: TONE.BRASS });
  }

  // Snapped armored base pedestal + broken mounting struts
  b.cyl(0.32, 0.52, 0.42, 8, { pos: [0, -1.42, 0], tone: TONE.DARK_IRON });
  b.addBrokenGirders([0, -1.62, 0], [0, -1, 0], 5, 1313, { length: 0.62, spread: 0.36, thick: 0.06 });

  return b.build({ targetRadius: 1.72, warpAmount: 0.03, warpSeed: 13, scorchAxis: '-y' });
}

/** 14. Shattered Deep-Space Relay Dish — blasted parabolic comms array */
function buildParabolicRelayDish() {
  const b = new DebrisBuilder();

  // Concave parabolic dish with a ~70° wedge blown completely out!
  const dishArc = Math.PI * 1.62;
  const dishPts = [
    [0.14, 0.0],
    [0.52, 0.08],
    [0.95, 0.28],
    [1.26, 0.56],
    [1.22, 0.60],
    [0.90, 0.33],
    [0.48, 0.13],
    [0.14, 0.05]
  ];
  b.lathe(dishPts, 18, { tone: TONE.HULL }, 0, dishArc);

  // Heavy rear radial structural spider-ribs supporting the dish
  const ribCount = 6;
  for (let i = 0; i < ribCount; i++) {
    const a = (i / (ribCount - 1)) * (dishArc - 0.16) + 0.08;
    b.box(1.12, 0.11, 0.09, {
      pos: [Math.cos(a) * 0.68, 0.20, -Math.sin(a) * 0.68],
      rot: [0, a, 0.38],
      tone: i % 2 === 0 ? TONE.DARK_IRON : TONE.GUNMETAL
    });
  }

  // Central armored receiver hub + tripod feed-horn struts converging on transceiver tip
  b.cyl(0.24, 0.30, 0.38, 10, { pos: [0, 0.04, 0], tone: TONE.DARK_IRON });
  b.cyl(0.06, 0.10, 0.42, 8, { pos: [0, 1.06, 0], tone: TONE.BRASS });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * dishArc + 0.3;
    b.pipe(
      [
        [Math.cos(a) * 0.88, 0.28, -Math.sin(a) * 0.88],
        [Math.cos(a) * 0.10, 0.98, -Math.sin(a) * 0.10]
      ],
      0.032,
      { tone: TONE.RIB_LIGHT },
      6,
      5
    );
  }

  // Broken rear gimbal yoke mount
  b.box(0.56, 0.36, 0.56, { pos: [0, -0.32, 0], tone: TONE.GUNMETAL });
  b.addBrokenGirders([0, -0.50, 0], [0, -1, 0], 4, 1414, { length: 0.65, spread: 0.32, thick: 0.065 });

  return b.build({ targetRadius: 1.52, scorchAxis: '-y' });
}

/** 15. Collapsed Launch-Bay Gantry Arch — orbital station hangar portal */
function buildHangarGantryArch() {
  const b = new DebrisBuilder();

  // Twin heavy stepped gothic support pylons (starboard intact, port snapped shorter!)
  // Starboard pylon
  b.box(0.46, 2.25, 0.68, { pos: [1.05, -0.15, 0], tone: TONE.HULL });
  b.box(0.62, 0.42, 0.82, { pos: [1.05, -1.05, 0], tone: TONE.DARK_IRON });
  b.box(0.18, 1.85, 0.82, { pos: [1.28, -0.22, 0], tone: TONE.RIB_LIGHT });
  // Port pylon (sheared shorter)
  b.box(0.46, 1.58, 0.68, { pos: [-1.05, 0.18, 0], rot: [0, 0, -0.06], tone: TONE.HULL });
  b.box(0.18, 1.35, 0.82, { pos: [-1.28, 0.22, 0], rot: [0, 0, -0.06], tone: TONE.GUNMETAL });

  // Heavy overhead arched gantry truss lintel connecting both pylons
  b.box(2.58, 0.34, 0.72, { pos: [0, 1.02, 0], tone: TONE.GUNMETAL });
  b.box(2.32, 0.16, 0.86, { pos: [0, 1.24, 0], tone: TONE.BRASS });
  // Angled gothic haunch knee-braces under the overhead lintel
  for (const side of [-1, 1]) {
    b.box(0.18, 0.86, 0.54, {
      pos: [side * 0.68, 0.64, 0],
      rot: [0, 0, side * 0.72],
      tone: TONE.DARK_IRON
    });
  }

  // Overhead cantilevered cargo hoist crane boom sticking forward (+Z)
  b.box(0.28, 0.24, 1.25, { pos: [0.18, 0.88, 0.56], tone: TONE.RIB_LIGHT });
  b.box(0.36, 0.28, 0.36, { pos: [0.18, 0.72, 1.02], tone: TONE.DARK_IRON });

  // Broken catwalk & snapped pylon footings
  b.addBrokenGirders([-1.05, -0.62, 0], [0, -1, 0], 5, 1515, { length: 0.72, spread: 0.35, thick: 0.065 });
  b.addBrokenGirders([1.05, -1.28, 0], [0, -1, 0], 4, 1516, { length: 0.52, spread: 0.35, thick: 0.065 });

  return b.build({ targetRadius: 1.62, scorchAxis: '-y' });
}

/** 16. Ruptured Pressurized Fuel Rack — strapped silo tank cluster */
function buildFuelSiloCluster() {
  const b = new DebrisBuilder();

  // Heavy central iron truss spine frame holding 3 pressurized tanks
  b.box(0.28, 2.25, 0.28, { pos: [0, 0, 0], tone: TONE.DARK_IRON });
  for (const yPos of [-0.78, 0.0, 0.78]) {
    b.cyl(0.86, 0.86, 0.14, 6, { pos: [0, yPos, 0], tone: TONE.GUNMETAL });
  }

  // Tank 1: Intact pressurized capsule silo with clamping straps
  const a0 = 0;
  const r = 0.62;
  b.add(new THREE.CapsuleGeometry(0.32, 1.48, 5, 10), {
    pos: [Math.cos(a0) * r, 0, Math.sin(a0) * r],
    tone: TONE.HULL
  });
  for (const yPos of [-0.48, 0.48]) {
    b.torus(0.35, 0.045, 5, 12, Math.PI * 2, {
      pos: [Math.cos(a0) * r, yPos, Math.sin(a0) * r],
      rot: [Math.PI / 2, 0, 0],
      tone: TONE.BRASS
    });
  }

  // Tank 2: Sheared open halfway up — hollow scorched cylinder!
  const a1 = (Math.PI * 2) / 3;
  b.cyl(0.32, 0.32, 1.15, 10, { pos: [Math.cos(a1) * r, -0.35, Math.sin(a1) * r], tone: TONE.SCORCH }, true);
  b.cyl(0.32, 0.32, 0.18, 10, { pos: [Math.cos(a1) * r, -0.92, Math.sin(a1) * r], tone: TONE.DARK_IRON });

  // Tank 3: Knocked askew / hanging loose from its straps
  const a2 = (Math.PI * 4) / 3;
  b.add(new THREE.CapsuleGeometry(0.31, 1.38, 5, 10), {
    pos: [Math.cos(a2) * (r + 0.12), 0.10, Math.sin(a2) * (r + 0.12)],
    rot: [0.22, 0, -0.28],
    tone: TONE.RIB_LIGHT
  });

  // External transfer manifold pipe & torn frame mounts
  b.pipe(
    [
      [0.62, 0.95, 0],
      [0.25, 1.24, 0.15],
      [-0.35, 1.18, 0.42]
    ],
    0.055,
    { tone: TONE.BRASS }
  );
  b.addBrokenGirders([0, -1.16, 0], [0, -1, 0], 4, 1616, { length: 0.62, spread: 0.42, thick: 0.06 });

  return b.build({ targetRadius: 1.48, scorchAxis: '+y' });
}

/** 17. Breached Armored Cargo Coffin — octagonal gothic supply pod */
function buildArmoredCargoCoffin() {
  const b = new DebrisBuilder();

  // Chamfered octagonal cross-section armored cargo body
  const oct = new THREE.Shape();
  const w = 0.68;
  const h = 0.56;
  const c = 0.22;
  oct.moveTo(-w + c, -h);
  oct.lineTo(w - c, -h);
  oct.lineTo(w, -h + c);
  oct.lineTo(w, h - c);
  oct.lineTo(w - c, h);
  oct.lineTo(-w + c, h);
  oct.lineTo(-w, h - c);
  oct.lineTo(-w, -h + c);
  oct.closePath();

  // Main rear + front intact sections, leaving a blasted breach notch in the middle flank
  b.extrude(oct, 1.05, { pos: [0, 0, -0.68], tone: TONE.HULL });
  b.extrude(oct, 0.88, { pos: [0, 0, 0.65], tone: TONE.HULL });

  // Exposed internal cargo-cage spine bridging the breach!
  b.box(0.86, 0.72, 0.82, { pos: [-0.12, 0, 0.02], tone: TONE.SCORCH });

  // 4 chunky circumferential gothic armor reinforcing ribs
  for (const zPos of [-1.05, -0.35, 0.38, 0.96]) {
    b.box(1.52, 0.98, 0.16, { pos: [0, 0, zPos], tone: zPos === -0.35 ? TONE.BRASS : TONE.DARK_IRON });
    b.box(1.16, 1.28, 0.16, { pos: [0, 0, zPos], tone: TONE.GUNMETAL });
  }

  // Heavy bolted bulkhead end-caps + top lifting lugs
  b.cyl(0.46, 0.54, 0.20, 8, { pos: [0, 0, 1.18], rot: [Math.PI / 2, 0, 0], tone: TONE.RIB_LIGHT });
  b.cyl(0.46, 0.54, 0.20, 8, { pos: [0, 0, -1.28], rot: [Math.PI / 2, 0, 0], tone: TONE.RIB_LIGHT });
  for (const zPos of [-0.72, 0.68]) {
    b.torus(0.14, 0.04, 5, 10, Math.PI, { pos: [0, 0.62, zPos], tone: TONE.DARK_IRON });
  }

  // Bent hull flap peeled open around the breach on +X flank
  b.box(0.10, 0.78, 0.62, { pos: [0.78, 0.12, 0.04], rot: [0.15, 0.48, -0.32], tone: TONE.RIB_LIGHT });

  return b.build({ targetRadius: 1.5, scorchAxis: '+x' });
}

/** 18. Blown-Off Point-Defense Turret — armored barbette & twin autocannons */
function buildTurretBarbetteRing() {
  const b = new DebrisBuilder();

  // Circular armored hull barbette mounting ring with notched teeth
  b.cyl(0.96, 1.06, 0.34, 12, { pos: [0, -0.22, 0], tone: TONE.DARK_IRON });
  b.torus(1.02, 0.09, 6, 16, Math.PI * 2, { pos: [0, -0.05, 0], rot: [Math.PI / 2, 0, 0], tone: TONE.BRASS });

  // Sloped angular gothic turret cupola housing
  const turret = new THREE.Shape();
  turret.moveTo(-0.78, -0.06);
  turret.lineTo(0.72, -0.06);
  turret.lineTo(0.84, 0.26);
  turret.lineTo(0.42, 0.66);
  turret.lineTo(-0.56, 0.68);
  turret.lineTo(-0.84, 0.32);
  turret.closePath();
  b.extrude(turret, 1.12, { pos: [0, 0, 0], tone: TONE.HULL });

  // Armored top hatch & gothic dorsal ridge
  b.cyl(0.32, 0.36, 0.14, 8, { pos: [-0.20, 0.74, 0], tone: TONE.RIB_LIGHT });

  // Flanking cylindrical drum-magazine ammo pods
  for (const zSide of [-1, 1]) {
    b.cyl(0.28, 0.28, 0.34, 10, {
      pos: [-0.14, 0.28, zSide * 0.74],
      rot: [Math.PI / 2, 0, 0],
      tone: TONE.GUNMETAL
    });
  }

  // Twin elevated autocannon barrels with perforated cooling sleeves
  for (const zSide of [-1, 1]) {
    const pitch = 0.26;
    b.cyl(0.065, 0.085, 1.48, 8, {
      pos: [1.18, 0.56, zSide * 0.22],
      rot: [0, 0, -Math.PI / 2 + pitch],
      tone: TONE.GUNMETAL
    });
    b.cyl(0.11, 0.11, 0.42, 8, {
      pos: [0.80, 0.46, zSide * 0.22],
      rot: [0, 0, -Math.PI / 2 + pitch],
      tone: TONE.DARK_IRON
    });
    b.cyl(0.095, 0.075, 0.14, 8, {
      pos: [1.86, 0.75, zSide * 0.22],
      rot: [0, 0, -Math.PI / 2 + pitch],
      tone: TONE.BRASS
    });
  }

  // Torn-out beneath-deck loading shaft & broken ring bolts
  b.cyl(0.56, 0.48, 0.66, 8, { pos: [0, -0.68, 0], tone: TONE.SCORCH }, true);
  b.addBrokenGirders([0, -0.95, 0], [0, -1, 0], 5, 1818, { length: 0.58, spread: 0.48, thick: 0.06 });

  return b.build({ targetRadius: 1.52, scorchAxis: '-y' });
}

/** 19. Twisted Space-Frame Girder Truss — architectural industrial space-frame beam */
function buildSpaceframeTrussBeam() {
  const b = new DebrisBuilder();
  const len = 3.2;
  const hw = 0.34;
  const hh = 0.34;

  // 4 parallel longitudinal steel corner rails
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const railLen = sx === 1 && sy === -1 ? len * 0.84 : len;
      b.box(0.085, 0.085, railLen, {
        pos: [sx * hw, sy * hh, (railLen - len) * 0.5],
        tone: TONE.HULL
      });
    }
  }

  // 5 structural truss bays with square cross-frames + alternating X-braces
  const bays = 5;
  const step = len / bays;
  for (let i = 0; i <= bays; i++) {
    const z = -len * 0.5 + i * step;
    // Square transverse collar frame
    b.box(hw * 2.1, 0.065, 0.065, { pos: [0, hh, z], tone: TONE.GUNMETAL });
    b.box(hw * 2.1, 0.065, 0.065, { pos: [0, -hh, z], tone: TONE.GUNMETAL });
    b.box(0.065, hh * 2.1, 0.065, { pos: [hw, 0, z], tone: TONE.GUNMETAL });
    b.box(0.065, hh * 2.1, 0.065, { pos: [-hw, 0, z], tone: TONE.GUNMETAL });

    // Diagonal cross-braces on top/bottom & sides within each bay
    if (i < bays) {
      const zMid = z + step * 0.5;
      const diagLen = Math.hypot(hw * 2, step);
      const ang = Math.atan2(hw * 2, step);
      const sign = i % 2 === 0 ? 1 : -1;
      b.box(0.05, 0.05, diagLen, { pos: [0, hh, zMid], rot: [0, sign * ang, 0], tone: TONE.DARK_IRON });
      b.box(0.05, 0.05, diagLen, { pos: [0, -hh, zMid], rot: [0, -sign * ang, 0], tone: TONE.DARK_IRON });
      b.box(0.05, 0.05, diagLen, { pos: [hw, 0, zMid], rot: [sign * ang, 0, 0], tone: TONE.DARK_IRON });
      b.box(0.05, 0.05, diagLen, { pos: [-hw, 0, zMid], rot: [-sign * ang, 0, 0], tone: TONE.DARK_IRON });
    }
  }

  // Central armored utility conduit pipe running through the truss core
  b.cyl(0.11, 0.11, len * 0.96, 8, { pos: [0, 0, -0.05], rot: [Math.PI / 2, 0, 0], tone: TONE.BRASS });

  // Heavy bolted end-flange plate on the intact end (-Z)
  b.box(0.96, 0.96, 0.16, { pos: [0, 0, -len * 0.5], tone: TONE.RIB_LIGHT });

  // Snapped splayed rail tips on the broken end (+Z)
  b.addBrokenGirders([0, 0, len * 0.5], [0, 0, 1], 4, 1919, { length: 0.65, spread: 0.34, thick: 0.065 });

  return b.build({ targetRadius: 1.72, warpAmount: 0.09, warpSeed: 19, scorchAxis: '+z' });
}

/** 20. Torn-Off Strike-Craft Wing & Pylon — battlefield fighter/bomber wreckage */
function buildShearedStrikeWing() {
  const b = new DebrisBuilder();

  // Swept thick armored fighter/bomber wing planform extruded in Y
  const wing = new THREE.Shape();
  wing.moveTo(-1.35, -0.82); // Snapped jagged root
  wing.lineTo(0.85, -0.42);  // Leading edge sweep
  wing.lineTo(1.52, -0.10);  // Wingtip leading edge
  wing.lineTo(1.42, 0.48);   // Wingtip trailing edge
  wing.lineTo(0.25, 0.68);   // Trailing edge
  wing.lineTo(-1.25, 0.78);  // Root trailing edge
  wing.lineTo(-1.08, 0.22);  // Jagged root tear
  wing.lineTo(-1.42, -0.24);
  wing.closePath();

  const wingGeo = new THREE.ExtrudeGeometry(wing, {
    depth: 0.22,
    bevelEnabled: true,
    bevelThickness: 0.06,
    bevelSize: 0.05,
    bevelSegments: 1
  });
  wingGeo.translate(0, 0, -0.11);
  wingGeo.rotateX(Math.PI / 2); // Lay wing flat in XZ plane
  b.add(wingGeo, { tone: TONE.HULL, uvScale: 0.45 });

  // 3 bold gothic dorsal armor stiffener ribs running chordwise
  for (let i = 0; i < 3; i++) {
    const x = -0.75 + i * 0.78;
    const cLen = 1.48 - i * 0.32;
    b.box(0.14, 0.34, cLen, { pos: [x, 0.02, 0.05 + i * 0.06], tone: i === 1 ? TONE.BRASS : TONE.RIB_LIGHT });
  }

  // Heavy under-wing ordnance pylon + vertical stabilizer fin
  b.box(0.22, 0.78, 1.15, { pos: [0.18, -0.44, 0.12], rot: [0, 0, -0.12], tone: TONE.DARK_IRON });
  b.cyl(0.16, 0.19, 1.24, 8, { pos: [0.22, -0.78, 0.06], rot: [Math.PI / 2, 0, 0], tone: TONE.GUNMETAL });

  // Wingtip sensor cannon boom
  b.cyl(0.035, 0.065, 1.35, 6, { pos: [1.46, 0.0, -0.22], rot: [Math.PI / 2, 0, 0], tone: TONE.DARK_IRON });

  // Exposed internal wing spars & ripped hydraulic lines at the snapped root (-X)
  b.addBrokenGirders([-1.32, 0, 0], [-1, 0, 0], 6, 2020, { length: 0.78, spread: 0.56, thick: 0.06 });

  return b.build({ targetRadius: 1.62, warpAmount: 0.03, warpSeed: 20, scorchAxis: '-x' });
}

// ============================================================================
// EXPORTED CATALOG (20 DISTINCT MODELS)
// ============================================================================

export const DEBRIS_CATALOG = [
  // Group A: Capital-Ship Armada Hull & Gothic Architecture
  {
    id: 'gothic-prow-ram',
    name: 'Shattered Armored Prow Ram',
    category: 'armada-hull',
    count: 13,
    scaleRange: [2.8, 11.2],
    stretchVariance: 0.14,
    buildGeometry: buildGothicProwRam
  },
  {
    id: 'cathedral-rib-arch',
    name: 'Vaulted Hull Rib & Flying Buttress',
    category: 'armada-hull',
    count: 14,
    scaleRange: [2.6, 10.8],
    stretchVariance: 0.12,
    buildGeometry: buildCathedralRibArch
  },
  {
    id: 'curved-armor-plate',
    name: 'Torn Ribbed Hull Plating',
    category: 'armada-hull',
    count: 18,
    scaleRange: [2.2, 10.5],
    stretchVariance: 0.30,
    buildGeometry: buildCurvedArmorPlate
  },
  {
    id: 'broadside-gun-casemate',
    name: 'Ripped Broadside Macro-Cannon Deck',
    category: 'armada-hull',
    count: 12,
    scaleRange: [2.5, 9.4],
    stretchVariance: 0.10,
    buildGeometry: buildBroadsideGunCasemate
  },
  {
    id: 'command-citadel-spire',
    name: 'Severed Bridge Citadel Cupola',
    category: 'armada-hull',
    count: 11,
    scaleRange: [2.6, 10.2],
    stretchVariance: 0.10,
    buildGeometry: buildCommandCitadelSpire
  },
  {
    id: 'keel-spine-segment',
    name: 'Fractured Battleship Keel Spine',
    category: 'armada-hull',
    count: 15,
    scaleRange: [2.5, 11.0],
    stretchVariance: 0.22,
    buildGeometry: buildKeelSpineSegment
  },

  // Group B: Propulsion, Reactors & Power Systems
  {
    id: 'ribbed-thruster-bell',
    name: 'Severed Ribbed Engine Bell',
    category: 'propulsion',
    count: 13,
    scaleRange: [2.4, 9.8],
    stretchVariance: 0.08,
    buildGeometry: buildRibbedThrusterBell
  },
  {
    id: 'twin-nacelle-pod',
    name: 'Wrecked Twin-Engine Nacelle',
    category: 'propulsion',
    count: 13,
    scaleRange: [2.2, 8.6],
    stretchVariance: 0.10,
    buildGeometry: buildTwinNacellePod
  },
  {
    id: 'plasma-reactor-core',
    name: 'Ruptured Reactor Containment Cage',
    category: 'propulsion',
    count: 11,
    scaleRange: [2.3, 8.8],
    stretchVariance: 0.08,
    buildGeometry: buildPlasmaReactorCore
  },
  {
    id: 'radiator-wing-array',
    name: 'Torn Thermal Radiator Fin Boom',
    category: 'propulsion',
    count: 14,
    scaleRange: [2.6, 10.4],
    stretchVariance: 0.18,
    buildGeometry: buildRadiatorWingArray
  },

  // Group C: Orbital Base & Station Megastructure Wreckage
  {
    id: 'fractured-ring-arc',
    name: 'Shattered Ring-Gate Segment',
    category: 'station',
    count: 15,
    scaleRange: [3.0, 12.2],
    stretchVariance: 0.08,
    buildGeometry: buildFracturedRingArc
  },
  {
    id: 'airlock-docking-collar',
    name: 'Detached Airlock & Docking Ring',
    category: 'station',
    count: 12,
    scaleRange: [2.4, 9.2],
    stretchVariance: 0.06,
    buildGeometry: buildAirlockDockingCollar
  },
  {
    id: 'cruciform-vox-spire',
    name: 'Severed Cruciform Vox & Sensor Mast',
    category: 'station',
    count: 15,
    scaleRange: [2.8, 11.4],
    stretchVariance: 0.16,
    buildGeometry: buildCruciformVoxSpire
  },
  {
    id: 'parabolic-relay-dish',
    name: 'Shattered Deep-Space Relay Dish',
    category: 'station',
    count: 11,
    scaleRange: [2.5, 9.8],
    stretchVariance: 0.08,
    buildGeometry: buildParabolicRelayDish
  },
  {
    id: 'hangar-gantry-arch',
    name: 'Collapsed Launch-Bay Gantry Arch',
    category: 'station',
    count: 12,
    scaleRange: [2.8, 11.0],
    stretchVariance: 0.12,
    buildGeometry: buildHangarGantryArch
  },

  // Group D: Tactical, Logistics & Structural Battlefield Debris
  {
    id: 'fuel-silo-cluster',
    name: 'Ruptured Pressurized Fuel Rack',
    category: 'battlefield',
    count: 13,
    scaleRange: [2.2, 8.8],
    stretchVariance: 0.10,
    buildGeometry: buildFuelSiloCluster
  },
  {
    id: 'armored-cargo-coffin',
    name: 'Breached Armored Cargo Coffin',
    category: 'battlefield',
    count: 13,
    scaleRange: [2.0, 8.0],
    stretchVariance: 0.14,
    buildGeometry: buildArmoredCargoCoffin
  },
  {
    id: 'turret-barbette-ring',
    name: 'Blown-Off Point-Defense Turret',
    category: 'battlefield',
    count: 11,
    scaleRange: [2.1, 8.2],
    stretchVariance: 0.08,
    buildGeometry: buildTurretBarbetteRing
  },
  {
    id: 'spaceframe-truss-beam',
    name: 'Twisted Space-Frame Girder Truss',
    category: 'battlefield',
    count: 18,
    scaleRange: [2.6, 11.5],
    stretchVariance: 0.28,
    buildGeometry: buildSpaceframeTrussBeam
  },
  {
    id: 'sheared-strike-wing',
    name: 'Torn-Off Strike-Craft Wing & Pylon',
    category: 'battlefield',
    count: 14,
    scaleRange: [2.2, 8.6],
    stretchVariance: 0.14,
    buildGeometry: buildShearedStrikeWing
  }
];

/**
 * Builds all 20 gothic-industrial debris geometries once for instancing & BVH collision.
 */
export function buildDebrisCatalog() {
  return DEBRIS_CATALOG.map((entry) => ({
    ...entry,
    geometry: entry.buildGeometry()
  }));
}
