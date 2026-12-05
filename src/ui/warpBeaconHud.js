import * as THREE from 'three';
import './warpBeaconHud.css';
import { formatDistance } from '../config/units.js';
import {
  BEACON_MIN_WARP_DISTANCE,
  BEACON_WARP_PHASE,
  estimateBeaconWarpSeconds,
  isBeaconLineOfSightClear
} from '../flight/beaconWarp.js';
import {
  clusterScreenMarkers,
  placeRectWithoutOverlap,
  DEFAULT_CLUSTER_RADIUS_PX
} from './hudMarkerLayout.js';

const HOVER_ENTER_PX = 68;
const HOVER_EXIT_PX = 86;
const STACK_HOVER_PAD_PX = 24;
const MARKER_EDGE_MARGIN = 26;
const EDGE_INSET_PX = 34;
const RIGHT_FLIP_MARGIN = 245;
const LOCAL_HIDE_DISTANCE = 280; // Hide beacon label right on top of the player (< 2.8 km)
const PROGRESS_RADIUS = 13.5;
const PROGRESS_CIRC = 2 * Math.PI * PROGRESS_RADIUS;

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

/**
 * Always-on Flight HUD layer for Warp Navigation Beacons.
 *
 * - Clusters overlapping on-screen warp beacons into ONE shared reticle + compact `+N` badge
 *   when idle, expanding into a single non-overlapping vertical column on hover.
 * - Supports selecting any beacon in an expanded cluster either by moving the reticle/cursor
 *   onto its row OR by pressing Tab (`cycleHoveredCluster`), then pressing F to warp.
 * - Enforces planet line-of-sight occlusion and exports `occupiedRects` + `warpAnchors` so
 *   ObjectInspector cleanly yields and stacks without ever overlapping warp labels.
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
  let hoveredClusterId = null;
  let hoveredClusterMembers = [];
  let selectedMemberId = null;
  // Last rendered screen box for the expanded cluster so moving pointer onto a row keeps it open
  let lastExpandedBox = null;
  let lastRowBoxes = [];

  // Pooled DOM elements keyed by cluster id / edge id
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
      hoveredClusterId = null;
      hoveredClusterMembers = [];
      selectedMemberId = null;
      lastExpandedBox = null;
      lastRowBoxes = [];
    }
  }

  /**
   * Cycles the highlighted destination within the currently hovered multi-beacon cluster (Tab key).
   * Returns the newly selected beacon, or null if no multi-beacon cluster is hovered.
   */
  function cycleHoveredCluster(step = 1) {
    if (!hoveredClusterId || hoveredClusterMembers.length < 2) return null;
    const curIdx = hoveredClusterMembers.findIndex((m) => m.beacon.id === selectedMemberId);
    const nextIdx = ((curIdx < 0 ? 0 : curIdx) + step + hoveredClusterMembers.length) % hoveredClusterMembers.length;
    const next = hoveredClusterMembers[nextIdx].beacon;
    selectedMemberId = next.id;
    hoveredBeacon = next;
    return next;
  }

  function getOrCreateMarker(clusterId) {
    let entry = markerPool.get(clusterId);
    if (!entry) {
      const el = document.createElement('div');
      el.className = 'wb-marker';
      el.innerHTML = `
        <svg class="wb-reticle" viewBox="-16 -16 32 32" aria-hidden="true">
          <circle class="wb-progress-track" cx="0" cy="0" r="${PROGRESS_RADIUS}" />
          <circle class="wb-progress-arc" cx="0" cy="0" r="${PROGRESS_RADIUS}" stroke-dasharray="${PROGRESS_CIRC.toFixed(2)}" stroke-dashoffset="${PROGRESS_CIRC.toFixed(2)}" />
          <path class="wb-brackets" d="M-12,-6 L-12,-12 L-6,-12 M6,-12 L12,-12 L12,-6 M12,6 L12,12 L6,12 M-6,12 L-12,12 L-12,6" />
          <path class="wb-diamond-cluster-ring" d="M0,-11.5 L11.5,0 L0,11.5 L-11.5,0 Z" />
          <path class="wb-diamond-outer" d="M0,-8 L8,0 L0,8 L-8,0 Z" />
          <rect class="wb-diamond-inner" x="-2" y="-2" width="4" height="4" transform="rotate(45)" />
        </svg>
        <div class="wb-label">
          <div class="wb-name-row">
            <span class="wb-name"></span>
            <span class="wb-count-badge"></span>
          </div>
          <span class="wb-meta">
            <span class="wb-sub">WARP BEACON</span>
            <span>·</span>
            <span class="wb-dist"></span>
          </span>
          <span class="wb-action"></span>
        </div>
        <div class="wb-stack"></div>
      `;
      el.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.wb-stack-row')) return;
        if (!entry.clickable || !entry.primaryBeacon) return;
        e.preventDefault();
        e.stopPropagation();
        onSelectBeacon?.(entry.primaryBeacon);
      });
      overlayEl.appendChild(el);
      entry = {
        el,
        primaryBeacon: null,
        clickable: false,
        nameEl: el.querySelector('.wb-name'),
        countEl: el.querySelector('.wb-count-badge'),
        subEl: el.querySelector('.wb-sub'),
        distEl: el.querySelector('.wb-dist'),
        actionEl: el.querySelector('.wb-action'),
        arcEl: el.querySelector('.wb-progress-arc'),
        stackEl: el.querySelector('.wb-stack'),
        stackRows: [],
        stackHintEl: null,
        lastName: '',
        lastCount: '',
        lastSub: '',
        lastDist: '',
        lastAction: '',
        lastLeft: false,
        lastStackSig: ''
      };
      markerPool.set(clusterId, entry);
    }
    return entry;
  }

  function syncClusterStackDOM(entry, members, activeId) {
    // Ensure enough row elements exist inside `.wb-stack`
    while (entry.stackRows.length < members.length) {
      const row = document.createElement('div');
      row.className = 'wb-stack-row';
      row.innerHTML = `
        <div class="wb-stack-row-head">
          <span class="wb-stack-pip" aria-hidden="true"></span>
          <span class="wb-stack-name"></span>
        </div>
        <span class="wb-stack-meta"></span>
        <span class="wb-stack-cta"></span>
      `;
      const rowMeta = {
        el: row,
        beacon: null,
        nameEl: row.querySelector('.wb-stack-name'),
        metaEl: row.querySelector('.wb-stack-meta'),
        ctaEl: row.querySelector('.wb-stack-cta'),
        lastName: '',
        lastMeta: '',
        lastCta: ''
      };
      row.addEventListener('pointerdown', (e) => {
        if (!rowMeta.beacon) return;
        e.preventDefault();
        e.stopPropagation();
        selectedMemberId = rowMeta.beacon.id;
        hoveredBeacon = rowMeta.beacon;
        onSelectBeacon?.(rowMeta.beacon);
      });
      entry.stackEl.appendChild(row);
      entry.stackRows.push(rowMeta);
    }

    if (!entry.stackHintEl) {
      const hint = document.createElement('div');
      hint.className = 'wb-stack-hint';
      hint.textContent = isMobile ? 'TAP BEACON TO WARP' : 'TAB CYCLE · F WARP';
      entry.stackEl.appendChild(hint);
      entry.stackHintEl = hint;
    }

    for (let i = 0; i < entry.stackRows.length; i++) {
      const rm = entry.stackRows[i];
      if (i >= members.length) {
        rm.el.style.display = 'none';
        rm.beacon = null;
        continue;
      }
      const m = members[i];
      rm.el.style.display = '';
      rm.beacon = m.beacon;
      const isSelected = m.beacon.id === activeId;
      rm.el.classList.toggle('is-selected', isSelected);

      const name = m.beacon.spec?.name || m.beacon.id;
      const eta = estimateBeaconWarpSeconds(m.dist);
      const meta = `${formatDistance(m.dist)} · ~${eta}S`;
      const cta = isMobile ? `TAP / WARP · ~${eta}S` : `[F] WARP · ~${eta}S`;

      if (rm.lastName !== name) {
        rm.nameEl.textContent = name;
        rm.lastName = name;
      }
      if (rm.lastMeta !== meta) {
        rm.metaEl.textContent = meta;
        rm.lastMeta = meta;
      }
      if (rm.lastCta !== cta) {
        rm.ctaEl.textContent = cta;
        rm.lastCta = cta;
      }
    }
    // Keep hint at the bottom
    entry.stackEl.appendChild(entry.stackHintEl);
  }

  function getOrCreateEdge(id) {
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
   * Updates all warp beacon markers, clustering, vertical stacking & hover state.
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
    const occupiedRects = [];
    const warpAnchors = [];

    if (!visible || !camera || !environment || !shipPosition) {
      hoveredBeacon = null;
      hoveredClusterId = null;
      hoveredClusterMembers = [];
      lastExpandedBox = null;
      lastRowBoxes = [];
      return { hoveredBeacon: null, visibleCount: 0, occupiedRects, warpAnchors };
    }

    const viewW = window.innerWidth;
    const viewH = window.innerHeight;
    if (viewW <= 0 || viewH <= 0) {
      hoveredBeacon = null;
      hoveredClusterId = null;
      hoveredClusterMembers = [];
      return { hoveredBeacon: null, visibleCount: 0, occupiedRects, warpAnchors };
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
    const offScreenCandidates = [];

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
          id: b.id,
          beacon: b,
          dist,
          sx,
          sy,
          isLocal,
          isLockedTarget,
          priority: isLockedTarget ? 100 : isLocal ? 1 : 10
        });
      } else if (!isLocal) {
        // Compute perimeter position for off-screen edge clustering
        _localDir.copy(_toPos).normalize().applyQuaternion(_camInvQuat);
        let dx = _localDir.x;
        let dy = -_localDir.y;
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
        const radarClearTop = viewH - (isMobile ? 116 : 144);
        if (Math.abs(ex - viewW * 0.5) < 88 && ey > radarClearTop) {
          ey = radarClearTop;
        }
        offScreenCandidates.push({
          id: b.id,
          beacon: b,
          dist,
          sx: ex,
          sy: ey,
          angleRad: Math.atan2(dy, dx),
          priority: 10
        });
      }
    }

    // Cluster nearby off-screen edge chevrons too so distant systems don't stack edge labels!
    const edgeClusters = clusterScreenMarkers(offScreenCandidates, 44);
    for (let i = 0; i < edgeClusters.length; i++) {
      const cl = edgeClusters[i];
      const lead = cl.members[0];
      activeEdgeIds.add(cl.id);
      const edge = getOrCreateEdge(cl.id);
      edge.el.style.display = '';

      const baseName = lead.beacon.spec?.name || lead.beacon.id;
      const name = cl.members.length > 1 ? `${baseName} +${cl.members.length - 1}` : baseName;
      const distStr = formatDistance(lead.dist);
      if (edge.lastName !== name) {
        edge.nameEl.textContent = name;
        edge.lastName = name;
      }
      if (edge.lastDist !== distStr) {
        edge.distEl.textContent = distStr;
        edge.lastDist = distStr;
      }

      const flipLeft = cl.x > viewW * 0.62;
      if (flipLeft !== edge.lastLeft) {
        edge.el.classList.toggle('is-left', flipLeft);
        edge.lastLeft = flipLeft;
      }
      edge.arrowEl.style.transform = `rotate(${lead.angleRad.toFixed(3)}rad)`;

      const ew = edge.el.offsetWidth || 120;
      const eh = edge.el.offsetHeight || 22;
      const tx = flipLeft ? clamp(cl.x - ew + 8, 12, viewW - ew - 12) : clamp(cl.x - 8, 12, viewW - ew - 12);
      const ty = clamp(cl.y - eh * 0.5, 12, viewH - eh - 12);
      edge.el.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
    }

    // Cluster on-screen warp beacons into single unified sightline groups
    const clusters = clusterScreenMarkers(onScreenCandidates, DEFAULT_CLUSTER_RADIUS_PX);

    // Determine which cluster is currently hovered (reticle proximity OR inside expanded stack)
    let nextHoveredCluster = null;
    if (!isBusy && !warpBlocked && pointerPos && Number.isFinite(pointerPos.x) && Number.isFinite(pointerPos.y)) {
      let bestScore = Infinity;
      for (let i = 0; i < clusters.length; i++) {
        const cl = clusters[i];
        const warpableMembers = cl.members.filter((m) => !m.isLocal);
        if (warpableMembers.length === 0) continue;

        const pxDist = Math.hypot(cl.x - pointerPos.x, cl.y - pointerPos.y);
        const isCurrent = cl.id === hoveredClusterId;
        const radius = isCurrent ? HOVER_EXIT_PX : HOVER_ENTER_PX;
        let hit = pxDist <= radius;

        // Keep an expanded multi-beacon stack open while pointer moves vertically across its rows
        if (!hit && isCurrent && warpableMembers.length > 1 && lastExpandedBox) {
          hit =
            pointerPos.x >= lastExpandedBox.left - STACK_HOVER_PAD_PX &&
            pointerPos.x <= lastExpandedBox.right + STACK_HOVER_PAD_PX &&
            pointerPos.y >= lastExpandedBox.top - STACK_HOVER_PAD_PX &&
            pointerPos.y <= lastExpandedBox.bottom + STACK_HOVER_PAD_PX;
        }

        if (hit && pxDist < bestScore) {
          bestScore = pxDist;
          nextHoveredCluster = cl;
        }
      }
    }

    if (nextHoveredCluster) {
      const warpable = nextHoveredCluster.members.filter((m) => !m.isLocal);
      const clusterChanged = nextHoveredCluster.id !== hoveredClusterId;
      hoveredClusterId = nextHoveredCluster.id;
      hoveredClusterMembers = warpable;

      // Default selection to first warpable beacon if cluster changed or previous member left
      if (clusterChanged || !warpable.some((m) => m.beacon.id === selectedMemberId)) {
        selectedMemberId = warpable[0].beacon.id;
      }

      // Direct row hover: if the pointer is directly over a row in the expanded column, select it!
      if (!clusterChanged && warpable.length > 1 && pointerPos && lastRowBoxes.length > 0) {
        for (let r = 0; r < lastRowBoxes.length; r++) {
          const rb = lastRowBoxes[r];
          if (
            pointerPos.x >= rb.left - 8 &&
            pointerPos.x <= rb.right + 8 &&
            pointerPos.y >= rb.top &&
            pointerPos.y <= rb.bottom
          ) {
            selectedMemberId = rb.id;
            break;
          }
        }
      }

      const sel = warpable.find((m) => m.beacon.id === selectedMemberId) || warpable[0];
      hoveredBeacon = sel ? sel.beacon : null;
    } else {
      hoveredClusterId = null;
      hoveredClusterMembers = [];
      hoveredBeacon = null;
      selectedMemberId = null;
      lastExpandedBox = null;
      lastRowBoxes = [];
    }

    let nextExpandedBox = null;
    const nextRowBoxes = [];

    // Render all on-screen warp beacon clusters with vertical de-overlap
    for (let i = 0; i < clusters.length; i++) {
      const cl = clusters[i];
      activeMarkerIds.add(cl.id);
      warpAnchors.push({ id: cl.id, x: cl.x, y: cl.y });

      const entry = getOrCreateMarker(cl.id);
      entry.el.style.display = '';

      const lockedMember = cl.members.find((m) => m.isLockedTarget) || null;
      const warpableMembers = cl.members.filter((m) => !m.isLocal);
      const isCluster = !lockedMember && warpableMembers.length > 1;
      const isHovered = !isBusy && hoveredClusterId === cl.id;
      const isExpanded = isCluster && isHovered;
      const isLocalOnly = !lockedMember && warpableMembers.length === 0;
      const isLocked = Boolean(lockedMember);
      const isWarping = isLocked && activeWarpPhase === BEACON_WARP_PHASE.WARPING;

      const leadMember =
        lockedMember ||
        (isHovered ? warpableMembers.find((m) => m.beacon.id === selectedMemberId) : null) ||
        warpableMembers[0] ||
        cl.members[0];

      entry.primaryBeacon = leadMember.beacon;
      const clickable = !isLocalOnly && !isBusy && !warpBlocked && (!pointerLocked || isMobile);
      entry.clickable = clickable;

      entry.el.classList.toggle('is-local', isLocalOnly);
      entry.el.classList.toggle('is-cluster', isCluster);
      entry.el.classList.toggle('is-hovered', isHovered);
      entry.el.classList.toggle('is-expanded', isExpanded);
      entry.el.classList.toggle('is-locked', isLocked);
      entry.el.classList.toggle('is-warping', isWarping);
      entry.el.classList.toggle('is-clickable', clickable);

      if (isExpanded) {
        syncClusterStackDOM(entry, warpableMembers, selectedMemberId || warpableMembers[0].beacon.id);
      } else {
        const name = leadMember.beacon.spec?.name || leadMember.beacon.id;
        const countBadge = isCluster ? `+${warpableMembers.length - 1}` : '';
        const subText = isLocalOnly
          ? 'LOCAL BEACON'
          : isLocked
            ? 'AUTOPILOT LOCK'
            : isCluster
              ? `${warpableMembers.length} WARP BEACONS`
              : 'WARP BEACON';
        const distStr = formatDistance(leadMember.dist);

        let actionText = '';
        let progressFrac = 0;
        if (isLocked) {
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
          const eta = estimateBeaconWarpSeconds(leadMember.dist);
          actionText = isMobile ? `TAP / WARP · ~${eta}S` : `[F] WARP · ~${eta}S`;
        }

        if (entry.lastName !== name) {
          entry.nameEl.textContent = name;
          entry.lastName = name;
        }
        if (entry.lastCount !== countBadge) {
          entry.countEl.textContent = countBadge;
          entry.lastCount = countBadge;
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
        if (isLocked) {
          const offset = PROGRESS_CIRC * (1 - clamp(progressFrac, 0, 1));
          entry.arcEl.style.strokeDashoffset = offset.toFixed(2);
        }
      }

      const flipLeft = cl.x > viewW - RIGHT_FLIP_MARGIN;
      if (flipLeft !== entry.lastLeft) {
        entry.el.classList.toggle('is-left', flipLeft);
        entry.lastLeft = flipLeft;
      }

      const w = entry.el.offsetWidth || (isExpanded ? 236 : 190);
      const h = entry.el.offsetHeight || (isExpanded ? 110 : 34);
      const left = flipLeft ? cl.x - w : cl.x;
      // Expanded stacks anchor the diamond reticle cleanly at the top row (16px down)
      const rawTop = isExpanded ? cl.y - 16 : cl.y - h * 0.5;
      const placed = placeRectWithoutOverlap(
        { left, top: rawTop, width: w, height: h },
        occupiedRects,
        { gap: 6, minY: 16, maxY: viewH - 16 }
      );
      occupiedRects.push(placed.rect);

      entry.el.style.transform = `translate3d(${left.toFixed(1)}px, ${placed.top.toFixed(1)}px, 0)`;

      if (isExpanded) {
        nextExpandedBox = placed.rect;
        // Record exact viewport rects of each row for seamless direct-cursor selection next frame
        for (let r = 0; r < warpableMembers.length; r++) {
          const rm = entry.stackRows[r];
          if (!rm?.el || !rm.beacon) continue;
          const rr = rm.el.getBoundingClientRect();
          nextRowBoxes.push({
            id: rm.beacon.id,
            left: rr.left,
            top: rr.top,
            right: rr.right,
            bottom: rr.bottom
          });
        }
      }
    }

    lastExpandedBox = nextExpandedBox;
    lastRowBoxes = nextRowBoxes;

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
      visibleCount: clusters.length,
      occupiedRects,
      warpAnchors
    };
  }

  function dispose() {
    overlayEl.remove();
    markerPool.clear();
    edgePool.clear();
  }

  return {
    setEnabled,
    cycleHoveredCluster,
    getHoveredBeacon: () => hoveredBeacon,
    update,
    dispose
  };
}
