import * as THREE from 'three';
import './warpBeaconHud.css';
import { formatDistance } from '../config/units.js';
import {
  BEACON_MIN_WARP_DISTANCE,
  BEACON_WARP_PHASE,
  estimateBeaconWarpSeconds,
  isBeaconLineOfSightClear
} from '../flight/beaconWarp.js';

const HOVER_ENTER_PX = 68;
const HOVER_EXIT_PX = 86;
const MARKER_EDGE_MARGIN = 26;
const EDGE_INSET_PX = 34;
const RIGHT_FLIP_MARGIN = 225;
const LOCAL_HIDE_DISTANCE = 280; // Hide beacon label right on top of the player (< 2.8 km)
const PROGRESS_RADIUS = 13.5;
const PROGRESS_CIRC = 2 * Math.PI * PROGRESS_RADIUS;

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

/**
 * Always-on Flight HUD layer for Warp Navigation Beacons.
 *
 * - Projects enabled, unobstructed warp beacons onto the screen.
 * - Enforces line-of-sight: beacons occluded by any celestial body are hidden and untargetable.
 * - Supports mouse-over / reticle hover targeting (VJoy cursor, MouseAim crosshair, unlocked OS mouse,
 *   free-look gaze center, or touch tap) with clean hysteresis so locking feels effortless.
 * - Renders subtle perimeter directional chevrons for unobstructed off-screen warp beacons so
 *   players can always spot pockets of action in 360° space.
 */
export function createWarpBeaconHud({ root, isMobile = false, onSelectBeacon = null } = {}) {
  if (!root) throw new Error('createWarpBeaconHud requires a root element');

  const overlayEl = document.createElement('div');
  overlayEl.className = 'wb-root';
  overlayEl.setAttribute('aria-hidden', 'true');
  root.appendChild(overlayEl);

  let enabled = false;
  let visible = false;
  let hoveredBeacon = null;
  let hoveredBeaconId = null;

  // Pooled DOM elements keyed by beacon id
  const markerPool = new Map();
  const edgePool = new Map();

  // Reusable scratch math (zero per-frame GC)
  const _camForward = new THREE.Vector3();
  const _toPos = new THREE.Vector3();
  const _proj = new THREE.Vector3();
  const _camInvQuat = new THREE.Quaternion();
  const _localDir = new THREE.Vector3();

  function setEnabled(active) {
    enabled = Boolean(active);
    if (enabled !== visible) {
      visible = enabled;
      overlayEl.classList.toggle('is-active', visible);
    }
    if (!visible) {
      hoveredBeacon = null;
      hoveredBeaconId = null;
    }
  }

  function getOrCreateMarker(beacon) {
    const id = beacon.id;
    let entry = markerPool.get(id);
    if (!entry) {
      const el = document.createElement('div');
      el.className = 'wb-marker';
      el.innerHTML = `
        <svg class="wb-reticle" viewBox="-16 -16 32 32" aria-hidden="true">
          <circle class="wb-progress-track" cx="0" cy="0" r="${PROGRESS_RADIUS}" />
          <circle class="wb-progress-arc" cx="0" cy="0" r="${PROGRESS_RADIUS}" stroke-dasharray="${PROGRESS_CIRC.toFixed(2)}" stroke-dashoffset="${PROGRESS_CIRC.toFixed(2)}" />
          <path class="wb-brackets" d="M-12,-6 L-12,-12 L-6,-12 M6,-12 L12,-12 L12,-6 M12,6 L12,12 L6,12 M-6,12 L-12,12 L-12,6" />
          <path class="wb-diamond-outer" d="M0,-8 L8,0 L0,8 L-8,0 Z" />
          <rect class="wb-diamond-inner" x="-2" y="-2" width="4" height="4" transform="rotate(45)" />
        </svg>
        <div class="wb-label">
          <span class="wb-name"></span>
          <span class="wb-meta">
            <span class="wb-sub">WARP BEACON</span>
            <span>·</span>
            <span class="wb-dist"></span>
          </span>
          <span class="wb-action"></span>
        </div>
      `;
      el.addEventListener('pointerdown', (e) => {
        if (!entry.clickable || !entry.beacon) return;
        e.preventDefault();
        e.stopPropagation();
        onSelectBeacon?.(entry.beacon);
      });
      overlayEl.appendChild(el);
      entry = {
        el,
        beacon,
        clickable: false,
        nameEl: el.querySelector('.wb-name'),
        subEl: el.querySelector('.wb-sub'),
        distEl: el.querySelector('.wb-dist'),
        actionEl: el.querySelector('.wb-action'),
        arcEl: el.querySelector('.wb-progress-arc'),
        lastName: '',
        lastSub: '',
        lastDist: '',
        lastAction: '',
        lastLeft: false
      };
      markerPool.set(id, entry);
    }
    entry.beacon = beacon;
    return entry;
  }

  function getOrCreateEdge(beacon) {
    const id = beacon.id;
    let entry = edgePool.get(id);
    if (!entry) {
      const el = document.createElement('div');
      el.className = 'wb-edge';
      el.innerHTML = `
        <svg class="wb-edge-arrow" viewBox="-8 -8 16 16" aria-hidden="true">
          <path d="M6,0 L-4,-5 L-1.5,0 L-4,5 Z" />
        </svg>
        <div class="wb-edge-text">
          <span class="wb-edge-name"></span>
          <span class="wb-edge-dist"></span>
        </div>
      `;
      overlayEl.appendChild(el);
      entry = {
        el,
        arrowEl: el.querySelector('.wb-edge-arrow'),
        nameEl: el.querySelector('.wb-edge-name'),
        distEl: el.querySelector('.wb-edge-dist'),
        lastName: '',
        lastDist: '',
        lastLeft: false
      };
      edgePool.set(id, entry);
    }
    return entry;
  }

  /**
   * Updates all warp beacon markers & hover state for the current frame.
   *
   * @param pointerPos     Active screen-space hover point `{ x, y }` (reticle / aim crosshair / OS mouse)
   * @param pointerLocked  True when desktop pointer lock is active
   * @param warpBlocked    True during initial sector warp-in arrival
   */
  function update({
    camera,
    environment,
    shipPosition,
    warpState = null,
    pointerPos = null,
    pointerLocked = false,
    warpBlocked = false
  }) {
    if (!visible || !camera || !environment || !shipPosition) {
      hoveredBeacon = null;
      hoveredBeaconId = null;
      return { hoveredBeacon: null, visibleCount: 0 };
    }

    const viewW = window.innerWidth;
    const viewH = window.innerHeight;
    if (viewW <= 0 || viewH <= 0) {
      hoveredBeacon = null;
      hoveredBeaconId = null;
      return { hoveredBeacon: null, visibleCount: 0 };
    }

    camera.updateMatrixWorld();
    camera.getWorldDirection(_camForward);
    _camInvQuat.copy(camera.quaternion).invert();

    const activeWarpId = warpState?.targetId || null;
    const activeWarpPhase = warpState?.phase || BEACON_WARP_PHASE.IDLE;
    const isBusy = activeWarpPhase !== BEACON_WARP_PHASE.IDLE;

    const activeMarkerIds = new Set();
    const activeEdgeIds = new Set();
    const onScreenCandidates = [];

    const warpBeacons = environment.getWarpBeacons ? environment.getWarpBeacons() : [];

    for (let i = 0; i < warpBeacons.length; i++) {
      const b = warpBeacons[i];
      const worldPos = b.group.position;
      const dist = shipPosition.distanceTo(worldPos);
      const isLockedTarget = activeWarpId === b.id && isBusy;

      // Skip beacons occluded by any celestial body (unless already mid-warp toward it)
      if (!isLockedTarget) {
        const shipClear = isBeaconLineOfSightClear(shipPosition, worldPos, environment.celestials);
        const camClear = shipClear && isBeaconLineOfSightClear(camera.position, worldPos, environment.celestials);
        if (!camClear) continue;
      }

      const isLocal = dist < BEACON_MIN_WARP_DISTANCE && !isLockedTarget;
      if (isLocal && dist < LOCAL_HIDE_DISTANCE) continue;

      _toPos.subVectors(worldPos, camera.position);
      const inFront = _toPos.dot(_camForward) > 0.1;

      let sx = 0;
      let sy = 0;
      let onScreen = false;

      if (inFront) {
        _proj.copy(worldPos).project(camera);
        sx = (_proj.x * 0.5 + 0.5) * viewW;
        sy = (-_proj.y * 0.5 + 0.5) * viewH;
        onScreen =
          sx >= MARKER_EDGE_MARGIN &&
          sx <= viewW - MARKER_EDGE_MARGIN &&
          sy >= MARKER_EDGE_MARGIN &&
          sy <= viewH - MARKER_EDGE_MARGIN;
      }

      if (onScreen) {
        onScreenCandidates.push({
          beacon: b,
          dist,
          sx,
          sy,
          isLocal,
          isLockedTarget
        });
      } else if (!isLocal) {
        // Off-screen unobstructed warpable beacon → compact directional edge chevron
        activeEdgeIds.add(b.id);
        const edge = getOrCreateEdge(b);
        edge.el.style.display = '';

        // Project direction into camera local space (+X right, +Y up, -Z forward)
        _localDir.copy(_toPos).normalize().applyQuaternion(_camInvQuat);
        let dx = _localDir.x;
        let dy = -_localDir.y; // screen +Y is down
        const dLen = Math.hypot(dx, dy);
        if (dLen < 1e-4) {
          dx = 0;
          dy = 1;
        } else {
          dx /= dLen;
          dy /= dLen;
        }

        const halfW = viewW * 0.5 - EDGE_INSET_PX;
        const halfH = viewH * 0.5 - EDGE_INSET_PX;
        const scaleX = Math.abs(dx) > 1e-4 ? halfW / Math.abs(dx) : Infinity;
        const scaleY = Math.abs(dy) > 1e-4 ? halfH / Math.abs(dy) : Infinity;
        const scale = Math.min(scaleX, scaleY);
        const ex = viewW * 0.5 + dx * scale;
        let ey = viewH * 0.5 + dy * scale;
        // Keep bottom-center off-screen chevrons clear of the circular 3D radar
        const radarClearTop = viewH - (isMobile ? 116 : 144);
        if (Math.abs(ex - viewW * 0.5) < 88 && ey > radarClearTop) {
          ey = radarClearTop;
        }
        const angleRad = Math.atan2(dy, dx);

        const name = b.spec?.name || b.id;
        const distStr = formatDistance(dist);
        if (edge.lastName !== name) {
          edge.nameEl.textContent = name;
          edge.lastName = name;
        }
        if (edge.lastDist !== distStr) {
          edge.distEl.textContent = distStr;
          edge.lastDist = distStr;
        }

        const flipLeft = ex > viewW * 0.62;
        if (flipLeft !== edge.lastLeft) {
          edge.el.classList.toggle('is-left', flipLeft);
          edge.lastLeft = flipLeft;
        }
        edge.arrowEl.style.transform = `rotate(${angleRad.toFixed(3)}rad)`;

        const ew = edge.el.offsetWidth || 120;
        const eh = edge.el.offsetHeight || 22;
        const tx = flipLeft ? clamp(ex - ew + 8, 12, viewW - ew - 12) : clamp(ex - 8, 12, viewW - ew - 12);
        const ty = clamp(ey - eh * 0.5, 12, viewH - eh - 12);
        edge.el.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
      }
    }

    // Determine hovered warp beacon under the active reticle / mouse pointer
    let nextHovered = null;
    if (!isBusy && !warpBlocked && pointerPos && Number.isFinite(pointerPos.x) && Number.isFinite(pointerPos.y)) {
      let bestScore = Infinity;
      for (let i = 0; i < onScreenCandidates.length; i++) {
        const cand = onScreenCandidates[i];
        if (cand.isLocal) continue;
        const pxDist = Math.hypot(cand.sx - pointerPos.x, cand.sy - pointerPos.y);
        const radius = cand.beacon.id === hoveredBeaconId ? HOVER_EXIT_PX : HOVER_ENTER_PX;
        if (pxDist <= radius && pxDist < bestScore) {
          bestScore = pxDist;
          nextHovered = cand.beacon;
        }
      }
    }
    hoveredBeacon = nextHovered;
    hoveredBeaconId = nextHovered ? nextHovered.id : null;

    // Render all on-screen warp beacon markers
    for (let i = 0; i < onScreenCandidates.length; i++) {
      const { beacon: b, dist, sx, sy, isLocal, isLockedTarget } = onScreenCandidates[i];
      activeMarkerIds.add(b.id);
      const entry = getOrCreateMarker(b);
      entry.el.style.display = '';

      const isHovered = !isBusy && hoveredBeaconId === b.id;
      const isWarping = isLockedTarget && activeWarpPhase === BEACON_WARP_PHASE.WARPING;
      const clickable = !isLocal && !isBusy && !warpBlocked && (!pointerLocked || isMobile);
      entry.clickable = clickable;

      entry.el.classList.toggle('is-local', isLocal);
      entry.el.classList.toggle('is-hovered', isHovered);
      entry.el.classList.toggle('is-locked', isLockedTarget);
      entry.el.classList.toggle('is-warping', isWarping);
      entry.el.classList.toggle('is-clickable', clickable);

      const name = b.spec?.name || b.id;
      const subText = isLocal ? 'LOCAL BEACON' : isLockedTarget ? 'AUTOPILOT LOCK' : 'WARP BEACON';
      const distStr = formatDistance(dist);

      let actionText = '';
      let progressFrac = 0;
      if (isLockedTarget) {
        if (activeWarpPhase === BEACON_WARP_PHASE.ALIGNING) {
          const deg = Math.round(THREE.MathUtils.radToDeg(warpState.alignAngleRad || 0));
          actionText = `ALIGNING ${deg}° · X CANCEL`;
          progressFrac = 0.08;
        } else if (activeWarpPhase === BEACON_WARP_PHASE.CHARGING) {
          const pct = Math.round((warpState.charge || 0) * 100);
          actionText = `SPOOLING ${pct}% · X CANCEL`;
          progressFrac = warpState.charge || 0;
        } else if (activeWarpPhase === BEACON_WARP_PHASE.WARPING) {
          const eta = Math.max(0.1, warpState.etaSeconds || 0).toFixed(1);
          actionText = `WARPING · ETA ${eta}S`;
          progressFrac = warpState.progress || 0;
        }
      } else if (isHovered) {
        const eta = estimateBeaconWarpSeconds(dist);
        actionText = isMobile ? `TAP / WARP · ~${eta}S` : `[F] WARP · ~${eta}S`;
      }

      if (entry.lastName !== name) {
        entry.nameEl.textContent = name;
        entry.lastName = name;
      }
      if (entry.lastSub !== subText) {
        entry.subEl.textContent = subText;
        entry.lastSub = subText;
      }
      if (entry.lastDist !== distStr) {
        entry.distEl.textContent = distStr;
        entry.lastDist = distStr;
      }
      if (entry.lastAction !== actionText) {
        entry.actionEl.textContent = actionText;
        entry.lastAction = actionText;
      }
      if (isLockedTarget) {
        const offset = PROGRESS_CIRC * (1 - clamp(progressFrac, 0, 1));
        entry.arcEl.style.strokeDashoffset = offset.toFixed(2);
      }

      const flipLeft = sx > viewW - RIGHT_FLIP_MARGIN;
      if (flipLeft !== entry.lastLeft) {
        entry.el.classList.toggle('is-left', flipLeft);
        entry.lastLeft = flipLeft;
      }

      const h = entry.el.offsetHeight || 34;
      if (flipLeft) {
        const w = entry.el.offsetWidth || 180;
        entry.el.style.transform = `translate3d(${(sx - w).toFixed(1)}px, ${(sy - h * 0.5).toFixed(1)}px, 0)`;
      } else {
        entry.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${(sy - h * 0.5).toFixed(1)}px, 0)`;
      }
    }

    // Hide pooled markers no longer active
    for (const [id, entry] of markerPool.entries()) {
      if (!activeMarkerIds.has(id)) {
        entry.el.style.display = 'none';
        entry.clickable = false;
      }
    }
    for (const [id, entry] of edgePool.entries()) {
      if (!activeEdgeIds.has(id)) {
        entry.el.style.display = 'none';
      }
    }

    return {
      hoveredBeacon,
      visibleCount: onScreenCandidates.length
    };
  }

  function dispose() {
    overlayEl.remove();
    markerPool.clear();
    edgePool.clear();
  }

  return {
    setEnabled,
    getHoveredBeacon: () => hoveredBeacon,
    update,
    dispose
  };
}
