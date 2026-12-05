/**
 * Pure screen-space clustering & vertical column de-overlap utilities shared by
 * WarpBeaconHud and ObjectInspector so HUD labels never collide or stack illegibly.
 */

export const DEFAULT_CLUSTER_RADIUS_PX = 40;
export const DEFAULT_STACK_GAP_PX = 6;
export const CELESTIAL_SUPPRESS_RADIUS_PX = 46;

/**
 * Groups nearby screen-space items into deterministic clusters.
 *
 * Items are processed in priority/distance order so cluster anchors and member ordering stay
 * rock-steady frame-to-frame (zero flickering). Each cluster's `(x, y)` is the unweighted
 * centroid of its members, and `members` are ordered nearest-first (then by id).
 *
 * @param {Array<{ id: string, sx: number, sy: number, dist: number, priority?: number }>} items
 * @param {number} radiusPx
 */
export function clusterScreenMarkers(items, radiusPx = DEFAULT_CLUSTER_RADIUS_PX) {
  if (!Array.isArray(items) || items.length === 0) return [];

  const sorted = [...items].sort((a, b) => {
    const pDiff = (b.priority || 0) - (a.priority || 0);
    if (pDiff !== 0) return pDiff;
    const dDiff = (a.dist || 0) - (b.dist || 0);
    if (Math.abs(dDiff) > 1e-3) return dDiff;
    return String(a.id).localeCompare(String(b.id));
  });

  const radiusSq = radiusPx * radiusPx;
  const clusters = [];

  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i];
    let bestCluster = null;
    let bestDistSq = radiusSq;

    for (let c = 0; c < clusters.length; c++) {
      const cl = clusters[c];
      const dx = item.sx - cl.x;
      const dy = item.sy - cl.y;
      const dSq = dx * dx + dy * dy;
      if (dSq <= bestDistSq) {
        bestDistSq = dSq;
        bestCluster = cl;
      }
    }

    if (bestCluster) {
      bestCluster.members.push(item);
      const n = bestCluster.members.length;
      bestCluster.x += (item.sx - bestCluster.x) / n;
      bestCluster.y += (item.sy - bestCluster.y) / n;
    } else {
      clusters.push({
        id: item.id,
        x: item.sx,
        y: item.sy,
        members: [item]
      });
    }
  }

  // Canonicalize each cluster id from its sorted member ids so pooled DOM nodes stay stable
  for (let i = 0; i < clusters.length; i++) {
    const cl = clusters[i];
    cl.members.sort((a, b) => {
      const pDiff = (b.priority || 0) - (a.priority || 0);
      if (pDiff !== 0) return pDiff;
      const dDiff = (a.dist || 0) - (b.dist || 0);
      if (Math.abs(dDiff) > 1e-3) return dDiff;
      return String(a.id).localeCompare(String(b.id));
    });
    cl.id = cl.members.length === 1 ? cl.members[0].id : `cluster:${cl.members.map((m) => m.id).join('|')}`;
  }

  return clusters;
}

/**
 * Axis-aligned rectangle intersection test with optional padding.
 */
export function rectsOverlap(a, b, pad = 0) {
  return !(
    a.right + pad <= b.left ||
    a.left >= b.right + pad ||
    a.bottom + pad <= b.top ||
    a.top >= b.bottom + pad
  );
}

/**
 * Given a desired label rectangle `{ left, top, width, height }` and a list of already-occupied
 * rectangles `{ left, top, right, bottom }`, shifts `top` by the smallest clean vertical step
 * (trying downward and upward slots around colliding rects) so it never overlaps any existing
 * HUD label while staying inside `[minY, maxY]`.
 *
 * Returns `{ top, shifted, rect }` where `rect` is the placed `{ left, top, right, bottom }`.
 */
export function placeRectWithoutOverlap(
  { left, top, width, height },
  occupiedRects,
  { gap = DEFAULT_STACK_GAP_PX, minY = 14, maxY = Infinity } = {}
) {
  const clampedMaxTop = Math.max(minY, maxY - height);
  const clampTop = (t) => (t < minY ? minY : t > clampedMaxTop ? clampedMaxTop : t);

  const makeRect = (t) => ({
    left,
    top: t,
    right: left + width,
    bottom: t + height
  });

  const desiredTop = clampTop(top);
  let candidate = makeRect(desiredTop);

  const collidesAny = (rect) => {
    for (let i = 0; i < occupiedRects.length; i++) {
      if (rectsOverlap(rect, occupiedRects[i], 0)) return true;
    }
    return false;
  };

  if (!collidesAny(candidate)) {
    return { top: desiredTop, shifted: false, rect: candidate };
  }

  // Generate candidate vertical slots directly below/above any horizontally overlapping rects,
  // plus iterative push-down / push-up chains, picking the closest collision-free slot.
  const horizontalBlockers = [];
  for (let i = 0; i < occupiedRects.length; i++) {
    const r = occupiedRects[i];
    if (!(left + width <= r.left || left >= r.right)) {
      horizontalBlockers.push(r);
    }
  }

  const slotCandidates = new Set();
  for (let i = 0; i < horizontalBlockers.length; i++) {
    const r = horizontalBlockers[i];
    slotCandidates.add(clampTop(r.bottom + gap));
    slotCandidates.add(clampTop(r.top - height - gap));
  }

  // Also test chained push-down and push-up sweeps in case 3+ labels stack in one column
  let downTop = desiredTop;
  for (let iter = 0; iter < 8; iter++) {
    let hit = null;
    const rTest = makeRect(downTop);
    for (let i = 0; i < horizontalBlockers.length; i++) {
      if (rectsOverlap(rTest, horizontalBlockers[i], 0)) {
        if (!hit || horizontalBlockers[i].bottom > hit.bottom) hit = horizontalBlockers[i];
      }
    }
    if (!hit) break;
    downTop = clampTop(hit.bottom + gap);
  }
  slotCandidates.add(downTop);

  let upTop = desiredTop;
  for (let iter = 0; iter < 8; iter++) {
    let hit = null;
    const rTest = makeRect(upTop);
    for (let i = 0; i < horizontalBlockers.length; i++) {
      if (rectsOverlap(rTest, horizontalBlockers[i], 0)) {
        if (!hit || horizontalBlockers[i].top < hit.top) hit = horizontalBlockers[i];
      }
    }
    if (!hit) break;
    upTop = clampTop(hit.top - height - gap);
  }
  slotCandidates.add(upTop);

  let bestTop = null;
  let bestDelta = Infinity;
  for (const t of slotCandidates) {
    const rTest = makeRect(t);
    if (!collidesAny(rTest)) {
      const delta = Math.abs(t - desiredTop);
      if (delta < bestDelta) {
        bestDelta = delta;
        bestTop = t;
      }
    }
  }

  const finalTop = bestTop !== null ? bestTop : downTop;
  candidate = makeRect(finalTop);
  return { top: finalTop, shifted: Math.abs(finalTop - desiredTop) > 1, rect: candidate };
}

/**
 * Returns true if screen point `(x, y)` sits within `radiusPx` of any warp beacon anchor.
 * Used to suppress redundant celestial/site labels that collapse directly behind a warp beacon.
 */
export function isNearWarpAnchor(x, y, warpAnchors, radiusPx = CELESTIAL_SUPPRESS_RADIUS_PX) {
  if (!Array.isArray(warpAnchors) || warpAnchors.length === 0) return false;
  const rSq = radiusPx * radiusPx;
  for (let i = 0; i < warpAnchors.length; i++) {
    const a = warpAnchors[i];
    const dx = x - a.x;
    const dy = y - a.y;
    if (dx * dx + dy * dy <= rSq) return true;
  }
  return false;
}
