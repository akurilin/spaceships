import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Reverses triangle winding in place so a geometry transformed by a negative-determinant
 * (mirrored) matrix keeps outward-facing front faces.
 */
function flipTriangleWinding(geo) {
  if (geo.index) {
    const arr = geo.index.array;
    for (let i = 0; i < arr.length; i += 3) {
      const tmp = arr[i + 1];
      arr[i + 1] = arr[i + 2];
      arr[i + 2] = tmp;
    }
    geo.index.needsUpdate = true;
    return;
  }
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
 * Prepares a list of geometries so Three.js mergeGeometries() always succeeds:
 * - Converts all to non-indexed if any entry is non-indexed (otherwise keeps indexed).
 * - Guarantees identical attribute sets (position, normal, and uv when any geometry or
 *   material uses UVs) and strips mismatched extra attributes.
 */
function normalizeGeometriesForMerge(geos, material) {
  const anyNonIndexed = geos.some((g) => !g.index);
  const materialNeedsUv = Boolean(
    material &&
      (material.map ||
        material.normalMap ||
        material.roughnessMap ||
        material.metalnessMap ||
        material.emissiveMap ||
        material.aoMap ||
        material.alphaMap)
  );
  const anyHasUv = materialNeedsUv || geos.some((g) => Boolean(g.attributes.uv));

  return geos.map((raw) => {
    const g = anyNonIndexed && raw.index ? raw.toNonIndexed() : raw;
    if (g !== raw) raw.dispose();

    if (!g.attributes.normal) {
      g.computeVertexNormals();
    }
    if (anyHasUv && !g.attributes.uv) {
      const vCount = g.attributes.position.count;
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(vCount * 2), 2));
    }

    // Strip any extra attributes not shared across all geometries
    const keep = anyHasUv ? new Set(['position', 'normal', 'uv']) : new Set(['position', 'normal']);
    for (const key of Object.keys(g.attributes)) {
      if (!keep.has(key)) {
        g.deleteAttribute(key);
      }
    }

    // Ensure consistent typed array constructors (Float32Array) for attributes
    for (const key of keep) {
      const attr = g.attributes[key];
      if (attr && !(attr.array instanceof Float32Array)) {
        g.setAttribute(key, new THREE.Float32BufferAttribute(Float32Array.from(attr.array), attr.itemSize));
      }
    }

    g.clearGroups();
    return g;
  });
}

function isInsideExcludedSubtree(obj, root, excludeSet) {
  let cur = obj;
  while (cur && cur !== root) {
    if (excludeSet.has(cur)) return true;
    cur = cur.parent;
  }
  return excludeSet.has(cur);
}

/**
 * Merges static child meshes within `root` grouped by material + shadow/renderOrder state.
 * Preserves any subtrees listed in `exclude` (animated parts, plumes, spinning turbines, shields)
 * and preserves non-mesh nodes (lights, anchors, points, instanced meshes).
 *
 * Original authoring code remains untouched — this runs as a post-assembly optimization pass
 * and can be bypassed anytime for per-part inspection.
 */
export function mergeStaticMeshes(root, { exclude = [], namePrefix = 'merged' } = {}) {
  const excludeSet = new Set(exclude.filter(Boolean));
  root.updateMatrixWorld(true);

  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const relMatrix = new THREE.Matrix4();

  // Group eligible static meshes by material reference + shadow/render state
  const materialIds = new Map();
  let nextMatId = 0;
  const buckets = new Map();

  root.traverse((obj) => {
    if (!obj.isMesh || obj.isInstancedMesh || obj.isSkinnedMesh) return;
    if (!obj.geometry || !obj.material || Array.isArray(obj.material)) return;
    if (!obj.visible) return;
    if (isInsideExcludedSubtree(obj, root, excludeSet)) return;

    const mat = obj.material;
    let matId = materialIds.get(mat);
    if (matId === undefined) {
      matId = nextMatId++;
      materialIds.set(mat, matId);
    }

    const key = `${matId}|${obj.castShadow ? 1 : 0}|${obj.receiveShadow ? 1 : 0}|${obj.renderOrder}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        material: mat,
        castShadow: obj.castShadow,
        receiveShadow: obj.receiveShadow,
        renderOrder: obj.renderOrder,
        meshes: []
      };
      buckets.set(key, bucket);
    }
    bucket.meshes.push(obj);
  });

  const removedGeos = new Set();
  let mergedSourceCount = 0;
  let mergedOutputCount = 0;

  for (const bucket of buckets.values()) {
    if (bucket.meshes.length < 2) continue;

    const prepared = [];
    let failed = false;

    for (const mesh of bucket.meshes) {
      const geo = mesh.geometry.clone();
      relMatrix.multiplyMatrices(invRoot, mesh.matrixWorld);
      geo.applyMatrix4(relMatrix);
      if (relMatrix.determinant() < 0) {
        flipTriangleWinding(geo);
      }
      prepared.push(geo);
    }

    const normalized = normalizeGeometriesForMerge(prepared, bucket.material);
    const mergedGeo = mergeGeometries(normalized, false);
    for (const g of normalized) g.dispose();

    if (!mergedGeo) {
      failed = true;
    }

    if (failed) continue;

    mergedGeo.computeBoundingBox();
    mergedGeo.computeBoundingSphere();

    const mergedMesh = new THREE.Mesh(mergedGeo, bucket.material);
    mergedMesh.name = `${namePrefix}_${mergedOutputCount}`;
    mergedMesh.castShadow = bucket.castShadow;
    mergedMesh.receiveShadow = bucket.receiveShadow;
    mergedMesh.renderOrder = bucket.renderOrder;
    root.add(mergedMesh);

    for (const mesh of bucket.meshes) {
      removedGeos.add(mesh.geometry);
      mesh.parent?.remove(mesh);
    }

    mergedSourceCount += bucket.meshes.length;
    mergedOutputCount += 1;
  }

  // Prune empty Groups left behind after extracting static meshes (keep Object3D anchors & excluded nodes).
  // Collect before removing so we never mutate parent.children mid-traverse().
  let pruned = true;
  while (pruned) {
    pruned = false;
    const emptyGroups = [];
    root.traverse((obj) => {
      if (obj === root || !obj.isGroup) return;
      if (obj.children.length === 0 && !excludeSet.has(obj)) {
        emptyGroups.push(obj);
      }
    });
    for (const g of emptyGroups) {
      g.parent?.remove(g);
      pruned = true;
    }
  }

  // Only dispose source geometries that are no longer referenced by any remaining mesh in root
  const stillUsed = new Set();
  root.traverse((obj) => {
    if (obj.isMesh && obj.geometry) stillUsed.add(obj.geometry);
  });
  for (const geo of removedGeos) {
    if (!stillUsed.has(geo)) geo.dispose();
  }

  return { mergedSourceCount, mergedOutputCount };
}
