import * as THREE from 'three';

const LEAF_MAX_TRIS = 12;
const BVH_STACK_SIZE = 64;

// Scratch objects reused across narrowphase queries (zero per-frame allocations)
const _bvhStack = new Int32Array(BVH_STACK_SIZE);
const _closestPt = new THREE.Vector3();
const _cRot = new THREE.Vector3();
const _invQuat = new THREE.Quaternion();
const _bestQ = new THREE.Vector3();
const _bestN = new THREE.Vector3();
const _triN = new THREE.Vector3();
const _worldPt = new THREE.Vector3();
const _worldNorm = new THREE.Vector3();
const _localSphere = new THREE.Vector3();
const _obbDiff = new THREE.Vector3();
const _obbInvQuat = new THREE.Quaternion();
const _obbLocal = new THREE.Vector3();
const _obbClamped = new THREE.Vector3();

/**
 * Exact closest point on triangle (a, b, c) to query point p.
 * Christer Ericson, "Real-Time Collision Detection", Section 5.1.5.
 */
export function closestPointOnTriangle(
  px,
  py,
  pz,
  ax,
  ay,
  az,
  bx,
  by,
  bz,
  cx,
  cy,
  cz,
  out
) {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    return out.set(ax, ay, az);
  }

  const bpx = px - bx;
  const bpy = py - by;
  const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    return out.set(bx, by, bz);
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return out.set(ax + v * abx, ay + v * aby, az + v * abz);
  }

  const cpx = px - cx;
  const cpy = py - cy;
  const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    return out.set(cx, cy, cz);
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return out.set(ax + w * acx, ay + w * acy, az + w * acz);
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return out.set(bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz));
  }

  const denom = 1.0 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return out.set(ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
}

/**
 * Builds a compact, flat-array binary AABB BVH from any Three.js BufferGeometry.
 * Supports both indexed and non-indexed meshes (such as IcosahedronGeometry asteroids
 * and custom debris hulls).
 */
export function buildMeshColliderData(geometry, { isInsideLocal = null } = {}) {
  const posAttr = geometry.attributes.position;
  const indexAttr = geometry.index;
  const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(posAttr.count / 3);

  const verts = new Float32Array(triCount * 9);
  const normals = new Float32Array(triCount * 3);
  const triAabbs = new Float32Array(triCount * 6);
  const centroids = new Float32Array(triCount * 3);

  let maxRadiusSq = 0;

  for (let t = 0; t < triCount; t++) {
    const i0 = indexAttr ? indexAttr.getX(t * 3 + 0) : t * 3 + 0;
    const i1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;

    const ax = posAttr.getX(i0);
    const ay = posAttr.getY(i0);
    const az = posAttr.getZ(i0);
    const bx = posAttr.getX(i1);
    const by = posAttr.getY(i1);
    const bz = posAttr.getZ(i1);
    const cx = posAttr.getX(i2);
    const cy = posAttr.getY(i2);
    const cz = posAttr.getZ(i2);

    const vOff = t * 9;
    verts[vOff + 0] = ax;
    verts[vOff + 1] = ay;
    verts[vOff + 2] = az;
    verts[vOff + 3] = bx;
    verts[vOff + 4] = by;
    verts[vOff + 5] = bz;
    verts[vOff + 6] = cx;
    verts[vOff + 7] = cy;
    verts[vOff + 8] = cz;

    const r0 = ax * ax + ay * ay + az * az;
    const r1 = bx * bx + by * by + bz * bz;
    const r2 = cx * cx + cy * cy + cz * cz;
    if (r0 > maxRadiusSq) maxRadiusSq = r0;
    if (r1 > maxRadiusSq) maxRadiusSq = r1;
    if (r2 > maxRadiusSq) maxRadiusSq = r2;

    // Outward face normal (CCW winding)
    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    normals[t * 3 + 0] = nx / nLen;
    normals[t * 3 + 1] = ny / nLen;
    normals[t * 3 + 2] = nz / nLen;

    const bOff = t * 6;
    triAabbs[bOff + 0] = Math.min(ax, bx, cx);
    triAabbs[bOff + 1] = Math.min(ay, by, cy);
    triAabbs[bOff + 2] = Math.min(az, bz, cz);
    triAabbs[bOff + 3] = Math.max(ax, bx, cx);
    triAabbs[bOff + 4] = Math.max(ay, by, cy);
    triAabbs[bOff + 5] = Math.max(az, bz, cz);

    centroids[t * 3 + 0] = (ax + bx + cx) * (1 / 3);
    centroids[t * 3 + 1] = (ay + by + cy) * (1 / 3);
    centroids[t * 3 + 2] = (az + bz + cz) * (1 / 3);
  }

  // Build flat binary BVH using midpoint split along longest centroid axis
  const triOrder = new Int32Array(triCount);
  for (let i = 0; i < triCount; i++) triOrder[i] = i;

  const nodes = [];

  function buildNode(start, count) {
    const nodeIdx = nodes.length;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    let cMinX = Infinity;
    let cMinY = Infinity;
    let cMinZ = Infinity;
    let cMaxX = -Infinity;
    let cMaxY = -Infinity;
    let cMaxZ = -Infinity;

    for (let i = start; i < start + count; i++) {
      const t = triOrder[i];
      const bOff = t * 6;
      if (triAabbs[bOff + 0] < minX) minX = triAabbs[bOff + 0];
      if (triAabbs[bOff + 1] < minY) minY = triAabbs[bOff + 1];
      if (triAabbs[bOff + 2] < minZ) minZ = triAabbs[bOff + 2];
      if (triAabbs[bOff + 3] > maxX) maxX = triAabbs[bOff + 3];
      if (triAabbs[bOff + 4] > maxY) maxY = triAabbs[bOff + 4];
      if (triAabbs[bOff + 5] > maxZ) maxZ = triAabbs[bOff + 5];

      const cx = centroids[t * 3 + 0];
      const cy = centroids[t * 3 + 1];
      const cz = centroids[t * 3 + 2];
      if (cx < cMinX) cMinX = cx;
      if (cy < cMinY) cMinY = cy;
      if (cz < cMinZ) cMinZ = cz;
      if (cx > cMaxX) cMaxX = cx;
      if (cy > cMaxY) cMaxY = cy;
      if (cz > cMaxZ) cMaxZ = cz;
    }

    const node = {
      minX,
      minY,
      minZ,
      maxX,
      maxY,
      maxZ,
      left: -1,
      right: -1,
      start,
      count
    };
    nodes.push(node);

    if (count <= LEAF_MAX_TRIS) {
      return nodeIdx;
    }

    const extX = cMaxX - cMinX;
    const extY = cMaxY - cMinY;
    const extZ = cMaxZ - cMinZ;
    let axis = 0;
    let split = (cMinX + cMaxX) * 0.5;
    if (extY > extX && extY >= extZ) {
      axis = 1;
      split = (cMinY + cMaxY) * 0.5;
    } else if (extZ > extX && extZ > extY) {
      axis = 2;
      split = (cMinZ + cMaxZ) * 0.5;
    }

    // In-place partition of triOrder[start..start+count)
    let i = start;
    let j = start + count - 1;
    while (i <= j) {
      const cVal = centroids[triOrder[i] * 3 + axis];
      if (cVal < split) {
        i++;
      } else {
        const tmp = triOrder[i];
        triOrder[i] = triOrder[j];
        triOrder[j] = tmp;
        j--;
      }
    }

    let leftCount = i - start;
    if (leftCount === 0 || leftCount === count) {
      leftCount = count >> 1;
    }

    node.count = 0; // Mark as internal node
    node.left = buildNode(start, leftCount);
    node.right = buildNode(start + leftCount, count - leftCount);
    return nodeIdx;
  }

  if (triCount > 0) {
    buildNode(0, triCount);
  }

  // Reorder triangles into leaf-contiguous layout for cache-friendly traversal
  const orderedVerts = new Float32Array(triCount * 9);
  const orderedNormals = new Float32Array(triCount * 3);
  for (let i = 0; i < triCount; i++) {
    const src = triOrder[i];
    orderedVerts.set(verts.subarray(src * 9, src * 9 + 9), i * 9);
    orderedNormals.set(normals.subarray(src * 3, src * 3 + 3), i * 3);
  }

  // Pack BVH nodes into typed arrays for fast inner loop
  const nodeCount = nodes.length;
  const nodeBounds = new Float32Array(nodeCount * 6);
  const nodeMeta = new Int32Array(nodeCount * 2); // [leftOrStart, rightOrNegCount]
  for (let i = 0; i < nodeCount; i++) {
    const n = nodes[i];
    nodeBounds[i * 6 + 0] = n.minX;
    nodeBounds[i * 6 + 1] = n.minY;
    nodeBounds[i * 6 + 2] = n.minZ;
    nodeBounds[i * 6 + 3] = n.maxX;
    nodeBounds[i * 6 + 4] = n.maxY;
    nodeBounds[i * 6 + 5] = n.maxZ;
    if (n.count > 0) {
      nodeMeta[i * 2 + 0] = n.start;
      nodeMeta[i * 2 + 1] = -n.count; // negative = leaf with count = -val
    } else {
      nodeMeta[i * 2 + 0] = n.left;
      nodeMeta[i * 2 + 1] = n.right;
    }
  }

  return {
    triCount,
    verts: orderedVerts,
    normals: orderedNormals,
    nodeBounds,
    nodeMeta,
    maxRadius: Math.sqrt(maxRadiusSq),
    isInsideLocal
  };
}

/**
 * Tests a set of world-space ship spheres against a non-uniformly scaled, rotated mesh instance
 * (asteroids or hull wreckage). Updates `bestContact` if a deeper penetration is found.
 */
export function collideSpheresWithMeshInstance(
  worldSpheres,
  instPos,
  instQuat,
  instScale,
  colliderData,
  bestContact
) {
  const sx = instScale.x;
  const sy = instScale.y;
  const sz = instScale.z;
  const invSx = 1 / sx;
  const invSy = 1 / sy;
  const invSz = 1 / sz;

  _invQuat.copy(instQuat).invert();

  const { verts, normals, nodeBounds, nodeMeta, isInsideLocal } = colliderData;

  for (let s = 0; s < worldSpheres.length; s++) {
    const sph = worldSpheres[s];
    const r = sph.r;

    // Transform sphere center into instance's rotated-but-unscaled frame (preserves true Euclidean distances!)
    _cRot.subVectors(sph.center, instPos).applyQuaternion(_invQuat);

    // Check if sphere center ended up strictly inside a closed star-shaped mesh (e.g. asteroid)
    const lx = _cRot.x * invSx;
    const ly = _cRot.y * invSy;
    const lz = _cRot.z * invSz;
    const inside = isInsideLocal ? isInsideLocal(lx, ly, lz) : false;

    // Query AABB in local unscaled space. If somehow inside, search a generous window so we
    // always find the nearest exit face.
    const searchR = inside ? r + Math.max(sx, sy, sz) * 0.85 : r;
    const qMinX = (_cRot.x - searchR) * invSx;
    const qMinY = (_cRot.y - searchR) * invSy;
    const qMinZ = (_cRot.z - searchR) * invSz;
    const qMaxX = (_cRot.x + searchR) * invSx;
    const qMaxY = (_cRot.y + searchR) * invSy;
    const qMaxZ = (_cRot.z + searchR) * invSz;

    let bestDistSq = inside ? Infinity : r * r;
    let found = false;

    let sp = 0;
    _bvhStack[sp++] = 0;

    while (sp > 0) {
      const idx = _bvhStack[--sp];
      const bOff = idx * 6;
      if (
        nodeBounds[bOff + 3] < qMinX ||
        nodeBounds[bOff + 0] > qMaxX ||
        nodeBounds[bOff + 4] < qMinY ||
        nodeBounds[bOff + 1] > qMaxY ||
        nodeBounds[bOff + 5] < qMinZ ||
        nodeBounds[bOff + 2] > qMaxZ
      ) {
        continue;
      }

      const m0 = nodeMeta[idx * 2 + 0];
      const m1 = nodeMeta[idx * 2 + 1];

      if (m1 < 0) {
        // Leaf node
        const start = m0;
        const end = start - m1;
        for (let t = start; t < end; t++) {
          const vOff = t * 9;
          const ax = verts[vOff + 0] * sx;
          const ay = verts[vOff + 1] * sy;
          const az = verts[vOff + 2] * sz;
          const bx = verts[vOff + 3] * sx;
          const by = verts[vOff + 4] * sy;
          const bz = verts[vOff + 5] * sz;
          const cx = verts[vOff + 6] * sx;
          const cy = verts[vOff + 7] * sy;
          const cz = verts[vOff + 8] * sz;

          closestPointOnTriangle(_cRot.x, _cRot.y, _cRot.z, ax, ay, az, bx, by, bz, cx, cy, cz, _closestPt);

          const dx = _cRot.x - _closestPt.x;
          const dy = _cRot.y - _closestPt.y;
          const dz = _cRot.z - _closestPt.z;
          const dSq = dx * dx + dy * dy + dz * dz;

          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            _bestQ.copy(_closestPt);
            _triN.set(normals[t * 3 + 0] * invSx, normals[t * 3 + 1] * invSy, normals[t * 3 + 2] * invSz).normalize();
            found = true;
          }
        }
      } else {
        if (sp + 2 <= BVH_STACK_SIZE) {
          _bvhStack[sp++] = m0;
          _bvhStack[sp++] = m1;
        }
      }
    }

    if (!found && !inside) continue;

    let penetration = 0;
    if (inside) {
      if (found) {
        const dist = Math.sqrt(bestDistSq);
        penetration = r + dist;
        if (dist > 1e-4) {
          _bestN.subVectors(_bestQ, _cRot).divideScalar(dist);
        } else {
          _bestN.copy(_triN);
        }
      } else {
        // Fallback radial escape if completely buried near asteroid core
        const cLen = _cRot.length();
        if (cLen > 1e-4) {
          _bestN.copy(_cRot).divideScalar(cLen);
        } else {
          _bestN.set(0, 1, 0);
        }
        penetration = r + Math.max(sx, sy, sz) * 0.5;
        _bestQ.copy(_cRot);
      }
    } else {
      const dist = Math.sqrt(bestDistSq);
      penetration = r - dist;
      if (penetration <= 0) continue;
      if (dist > 1e-4) {
        _bestN.subVectors(_cRot, _bestQ).divideScalar(dist);
      } else {
        _bestN.copy(_triN);
      }
    }

    if (penetration > bestContact.penetration) {
      _worldPt.copy(_bestQ).applyQuaternion(instQuat).add(instPos);
      _worldNorm.copy(_bestN).applyQuaternion(instQuat).normalize();
      bestContact.hit = true;
      bestContact.penetration = penetration;
      bestContact.point.copy(_worldPt);
      bestContact.normal.copy(_worldNorm);
      bestContact.objectCenter.copy(instPos);
    }
  }
}

/**
 * Helper: sphere vs oriented bounding box (OBB) in a parent's local space.
 */
function collideSphereWithOBB(cLoc, r, obb, outPt, outNorm) {
  _obbDiff.subVectors(cLoc, obb.center);
  _obbInvQuat.copy(obb.quat).invert();
  _obbLocal.copy(_obbDiff).applyQuaternion(_obbInvQuat);

  const hx = obb.halfExtents.x;
  const hy = obb.halfExtents.y;
  const hz = obb.halfExtents.z;

  const cx = Math.max(-hx, Math.min(hx, _obbLocal.x));
  const cy = Math.max(-hy, Math.min(hy, _obbLocal.y));
  const cz = Math.max(-hz, Math.min(hz, _obbLocal.z));
  _obbClamped.set(cx, cy, cz);

  const dx = _obbLocal.x - cx;
  const dy = _obbLocal.y - cy;
  const dz = _obbLocal.z - cz;
  const dSq = dx * dx + dy * dy + dz * dz;

  if (dSq >= r * r) return 0;

  let pen = 0;
  if (dSq > 1e-8) {
    const d = Math.sqrt(dSq);
    pen = r - d;
    outNorm.set(dx / d, dy / d, dz / d).applyQuaternion(obb.quat);
    outPt.copy(_obbClamped).applyQuaternion(obb.quat).add(obb.center);
  } else {
    // Center is inside the box; push out along minimum penetration axis
    const px = hx - Math.abs(_obbLocal.x);
    const py = hy - Math.abs(_obbLocal.y);
    const pz = hz - Math.abs(_obbLocal.z);
    if (px <= py && px <= pz) {
      const sign = _obbLocal.x >= 0 ? 1 : -1;
      outNorm.set(sign, 0, 0).applyQuaternion(obb.quat);
      _obbClamped.set(sign * hx, _obbLocal.y, _obbLocal.z);
      pen = r + px;
    } else if (py <= pz) {
      const sign = _obbLocal.y >= 0 ? 1 : -1;
      outNorm.set(0, sign, 0).applyQuaternion(obb.quat);
      _obbClamped.set(_obbLocal.x, sign * hy, _obbLocal.z);
      pen = r + py;
    } else {
      const sign = _obbLocal.z >= 0 ? 1 : -1;
      outNorm.set(0, 0, sign).applyQuaternion(obb.quat);
      _obbClamped.set(_obbLocal.x, _obbLocal.y, sign * hz);
      pen = r + pz;
    }
    outPt.copy(_obbClamped).applyQuaternion(obb.quat).add(obb.center);
  }
  return pen;
}

/**
 * Helper: sphere vs capsule segment (a -> b, radius capR) in local space.
 */
function collideSphereWithCapsule(cLoc, r, a, b, capR, outPt, outNorm) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  let t = 0;
  if (abLenSq > 1e-8) {
    t = ((cLoc.x - a.x) * abx + (cLoc.y - a.y) * aby + (cLoc.z - a.z) * abz) / abLenSq;
    t = Math.max(0, Math.min(1, t));
  }
  const qx = a.x + abx * t;
  const qy = a.y + aby * t;
  const qz = a.z + abz * t;

  const dx = cLoc.x - qx;
  const dy = cLoc.y - qy;
  const dz = cLoc.z - qz;
  const dSq = dx * dx + dy * dy + dz * dz;
  const minDist = r + capR;
  if (dSq >= minDist * minDist) return 0;

  const d = Math.sqrt(dSq);
  if (d > 1e-5) {
    outNorm.set(dx / d, dy / d, dz / d);
  } else {
    outNorm.set(0, 1, 0);
  }
  outPt.set(qx + outNorm.x * capR, qy + outNorm.y * capR, qz + outNorm.z * capR);
  return minDist - d;
}

/**
 * Collides world-space ship spheres against a dead Ring Gate (partial torus arc + clamps + spires).
 * Allows flying cleanly through the central aperture and the fractured arc gap.
 */
export function collideSpheresWithRingGate(worldSpheres, gate, bestContact) {
  const gatePos = gate.group.position;
  const gateQuat = gate.group.quaternion;
  const col = gate.collider;
  if (!col) return;

  _invQuat.copy(gateQuat).invert();

  const R = col.radius;
  const arc = col.arc;
  const tubeR = col.tubeRadius;
  const twoPi = Math.PI * 2;

  for (let s = 0; s < worldSpheres.length; s++) {
    const sph = worldSpheres[s];
    const r = sph.r;
    _localSphere.subVectors(sph.center, gatePos).applyQuaternion(_invQuat);

    // 1. Partial torus arc in local XY plane
    let angle = Math.atan2(_localSphere.y, _localSphere.x);
    if (angle < 0) angle += twoPi;
    let clampedAngle = angle;
    if (angle > arc) {
      const distToEnd = angle - arc;
      const distToStart = twoPi - angle;
      clampedAngle = distToEnd <= distToStart ? arc : 0;
    }

    const ax = Math.cos(clampedAngle) * R;
    const ay = Math.sin(clampedAngle) * R;
    const dx = _localSphere.x - ax;
    const dy = _localSphere.y - ay;
    const dz = _localSphere.z;
    const dSq = dx * dx + dy * dy + dz * dz;
    const minDist = tubeR + r;

    if (dSq < minDist * minDist) {
      const d = Math.sqrt(dSq);
      const pen = minDist - d;
      if (pen > bestContact.penetration) {
        if (d > 1e-4) {
          _bestN.set(dx / d, dy / d, dz / d);
        } else {
          _bestN.set(0, 0, 1);
        }
        _bestQ.set(ax + _bestN.x * tubeR, ay + _bestN.y * tubeR, _bestN.z * tubeR);
        bestContact.hit = true;
        bestContact.penetration = pen;
        bestContact.point.copy(_bestQ).applyQuaternion(gateQuat).add(gatePos);
        bestContact.normal.copy(_bestN).applyQuaternion(gateQuat).normalize();
        bestContact.objectCenter.copy(bestContact.point);
      }
    }

    // 2. Clamp superstructures (OBBs)
    for (let i = 0; i < col.clamps.length; i++) {
      const pen = collideSphereWithOBB(_localSphere, r, col.clamps[i], _bestQ, _bestN);
      if (pen > bestContact.penetration) {
        bestContact.hit = true;
        bestContact.penetration = pen;
        bestContact.point.copy(_bestQ).applyQuaternion(gateQuat).add(gatePos);
        bestContact.normal.copy(_bestN).applyQuaternion(gateQuat).normalize();
        bestContact.objectCenter.copy(bestContact.point);
      }
    }

    // 3. Radial sensor spires (capsules)
    for (let i = 0; i < col.spires.length; i++) {
      const sp = col.spires[i];
      const pen = collideSphereWithCapsule(_localSphere, r, sp.a, sp.b, sp.r, _bestQ, _bestN);
      if (pen > bestContact.penetration) {
        bestContact.hit = true;
        bestContact.penetration = pen;
        bestContact.point.copy(_bestQ).applyQuaternion(gateQuat).add(gatePos);
        bestContact.normal.copy(_bestN).applyQuaternion(gateQuat).normalize();
        bestContact.objectCenter.copy(bestContact.point);
      }
    }
  }
}

/**
 * Collides world-space ship spheres against a colossal Derelict Spinal Vessel
 * (piecewise lathe spinal hull + bell nozzle + docking collars + dish).
 */
export function collideSpheresWithDerelictStation(worldSpheres, station, bestContact) {
  const pos = station.position;
  const quat = station.quaternion;
  const scale = station.scale.x; // uniform scale
  const invScale = 1 / scale;
  const col = station.userData.collider;
  if (!col) return;

  _invQuat.copy(quat).invert();

  const { profile, collars, dishCenter, dishRadius } = col;

  for (let s = 0; s < worldSpheres.length; s++) {
    const sph = worldSpheres[s];
    const rLoc = sph.r * invScale;
    _localSphere.subVectors(sph.center, pos).applyQuaternion(_invQuat).multiplyScalar(invScale);

    const radial = Math.hypot(_localSphere.x, _localSphere.z);
    const y = _localSphere.y;

    // 1. Piecewise-linear lathe profile around local Y axis
    const yMin = profile[0].y;
    const yMax = profile[profile.length - 1].y;
    if (y >= yMin - rLoc && y <= yMax + rLoc) {
      // Sample radius along clamped y
      const yc = Math.max(yMin, Math.min(yMax, y));
      let surfR = profile[0].r;
      for (let i = 0; i < profile.length - 1; i++) {
        const p0 = profile[i];
        const p1 = profile[i + 1];
        if (yc >= p0.y && yc <= p1.y) {
          const span = p1.y - p0.y || 1;
          const t = (yc - p0.y) / span;
          surfR = p0.r + (p1.r - p0.r) * t;
          break;
        }
      }

      // Check axial end caps vs radial cylinder/cone body
      const dy = y - yc;
      const dr = radial - surfR;
      if (dr < rLoc && Math.abs(dy) < rLoc) {
        let penLoc = 0;
        if (radial <= surfR && y >= yMin && y <= yMax) {
          // Inside lathe body — push out radially (or axially if closer to cap)
          const radPen = surfR - radial;
          const capPen = Math.min(y - yMin, yMax - y);
          if (capPen < radPen) {
            const sign = y - yMin < yMax - y ? -1 : 1;
            _bestN.set(0, sign, 0);
            _bestQ.set(_localSphere.x, sign < 0 ? yMin : yMax, _localSphere.z);
            penLoc = rLoc + capPen;
          } else {
            const rx = radial > 1e-4 ? _localSphere.x / radial : 1;
            const rz = radial > 1e-4 ? _localSphere.z / radial : 0;
            _bestN.set(rx, 0, rz);
            _bestQ.set(rx * surfR, yc, rz * surfR);
            penLoc = rLoc + radPen;
          }
        } else {
          const ex = Math.max(0, dr);
          const ey = dy;
          const dist = Math.hypot(ex, ey);
          if (dist < rLoc) {
            penLoc = rLoc - dist;
            const rx = radial > 1e-4 ? _localSphere.x / radial : 1;
            const rz = radial > 1e-4 ? _localSphere.z / radial : 0;
            if (dist > 1e-4) {
              _bestN.set((ex / dist) * rx, ey / dist, (ex / dist) * rz).normalize();
            } else {
              _bestN.set(rx, 0, rz);
            }
            const clampedR = Math.min(radial, surfR);
            _bestQ.set(rx * clampedR, yc, rz * clampedR);
          }
        }

        const penWorld = penLoc * scale;
        if (penWorld > bestContact.penetration) {
          bestContact.hit = true;
          bestContact.penetration = penWorld;
          bestContact.point.copy(_bestQ).multiplyScalar(scale).applyQuaternion(quat).add(pos);
          bestContact.normal.copy(_bestN).applyQuaternion(quat).normalize();
          bestContact.objectCenter.copy(bestContact.point);
        }
      }
    }

    // 2. Docking collar toruses around local Y
    for (let i = 0; i < collars.length; i++) {
      const c = collars[i];
      const rx = radial > 1e-4 ? _localSphere.x / radial : 1;
      const rz = radial > 1e-4 ? _localSphere.z / radial : 0;
      const cx = rx * c.majorR;
      const cz = rz * c.majorR;
      const dx = _localSphere.x - cx;
      const dy = _localSphere.y - c.y;
      const dz = _localSphere.z - cz;
      const dSq = dx * dx + dy * dy + dz * dz;
      const minD = c.tubeR + rLoc;
      if (dSq < minD * minD) {
        const d = Math.sqrt(dSq);
        const penWorld = (minD - d) * scale;
        if (penWorld > bestContact.penetration) {
          if (d > 1e-4) _bestN.set(dx / d, dy / d, dz / d);
          else _bestN.set(rx, 0, rz);
          _bestQ.set(cx + _bestN.x * c.tubeR, c.y + _bestN.y * c.tubeR, cz + _bestN.z * c.tubeR);
          bestContact.hit = true;
          bestContact.penetration = penWorld;
          bestContact.point.copy(_bestQ).multiplyScalar(scale).applyQuaternion(quat).add(pos);
          bestContact.normal.copy(_bestN).applyQuaternion(quat).normalize();
          bestContact.objectCenter.copy(bestContact.point);
        }
      }
    }

    // 3. Giant parabolic dish
    const ddx = _localSphere.x - dishCenter.x;
    const ddy = _localSphere.y - dishCenter.y;
    const ddz = _localSphere.z - dishCenter.z;
    const dishDistSq = ddx * ddx + ddy * ddy + ddz * ddz;
    const dishMin = dishRadius + rLoc;
    if (dishDistSq < dishMin * dishMin) {
      const d = Math.sqrt(dishDistSq);
      const penWorld = (dishMin - d) * scale;
      if (penWorld > bestContact.penetration) {
        if (d > 1e-4) _bestN.set(ddx / d, ddy / d, ddz / d);
        else _bestN.set(-1, 0, 0);
        _bestQ.copy(dishCenter).addScaledVector(_bestN, dishRadius);
        bestContact.hit = true;
        bestContact.penetration = penWorld;
        bestContact.point.copy(_bestQ).multiplyScalar(scale).applyQuaternion(quat).add(pos);
        bestContact.normal.copy(_bestN).applyQuaternion(quat).normalize();
        bestContact.objectCenter.copy(bestContact.point);
      }
    }
  }
}
