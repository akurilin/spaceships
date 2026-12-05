import './levelEditor.css';
import {
  resolveMapAnchors,
  resolveCelestialWorldPos,
  resolveSiteWorldAnchor,
  serializeMapData,
  estimateHyperspeedSeconds
} from '../config/mapSchema.js';
import { km, au, UNITS_PER_KM, formatDistance } from '../config/units.js';
import { DEBRIS_CATALOG } from '../world/debrisCatalog.js';
import { createSiteViewport3D, ENTITY_COLORS } from './siteViewport3d.js';
import { createAssetPalette } from './assetPalette.js';

const TAU = Math.PI * 2;
const DEG = 180 / Math.PI;
const RAD = Math.PI / 180;

// Log-scale radial mapping for the System Map: maps real astronomical distances
// (from ~5,000 km up to ~3 AU) smoothly onto a readable 2D polar chart.
const SYS_LOG_MIN = Math.log10(km(4000)); // inner ring floor (~4,000 km)
const SYS_LOG_MAX = Math.log10(au(2.2)); // outer ring (~2.2 AU)

const SYS_RING_DISTANCES = [
  { label: '25k km', units: km(25000) },
  { label: '200k km', units: km(200000) },
  { label: '2M km', units: km(2000000) },
  { label: '0.1 AU', units: au(0.1) },
  { label: '1.0 AU', units: au(1.0) }
];

const SITE_ENTITY_COLLECTIONS = {
  gate: 'gates',
  derelict: 'derelicts',
  debris: 'heroDebris',
  asteroid: 'heroAsteroids',
  beacon: 'beacons',
  cloud: 'volumetricClouds'
};

// Priority order when merging deferred map change kinds
const CHANGE_PRIORITY = {
  object: 1,
  site: 2,
  sun: 3,
  celestials: 4,
  full: 5
};

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalize3(v, fallback = [0, 0, -1]) {
  const arr = Array.isArray(v) && v.length >= 3 ? v : fallback;
  const l = Math.hypot(arr[0], arr[1], arr[2]) || 1;
  return [arr[0] / l, arr[1] / l, arr[2] / l];
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function dist3(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Self-contained Level Editor module (2D System Star Chart + Unreal-style 3D Site Editor).
 * Decoupled from gameplay runtime: communicates with the host strictly via data callbacks.
 */
export function createLevelEditor({
  getMap,
  getShipMapPose: getShipMapPoseProp,
  onMapChange,
  onPlaySite,
  onTeleportToSite,
  onClose
} = {}) {
  const rootEl = document.createElement('div');
  rootEl.className = 'le-root';
  rootEl.setAttribute('role', 'dialog');
  rootEl.setAttribute('aria-modal', 'true');
  rootEl.setAttribute('aria-label', 'Level Editor');

  rootEl.innerHTML = `
    <header class="le-topbar">
      <div class="le-topbar-left">
        <div class="le-brand">
          <span class="le-brand-tag">EDITOR</span>
          <span class="le-map-title" data-le-map-title>AURELIA ORBIT</span>
          <span class="le-dirty-dot" data-le-dirty title="Unsaved changes"></span>
        </div>
        <div class="le-tabs" data-le-tabs></div>
      </div>
      <div class="le-topbar-right">
        <button class="le-btn" type="button" data-le-action="peek" title="Fade editor backdrop to peek at the full rendered game scene">Peek 3D</button>
        <button class="le-btn is-primary" type="button" data-le-action="play" title="Jump into full-rendered flight at this site">▶ Play Here</button>
        <button class="le-btn" type="button" data-le-action="copy" title="Copy clean map JSON to clipboard">Copy JSON</button>
        ${import.meta.env.DEV ? '<button class="le-btn" type="button" data-le-action="save" title="Write map JSON directly to src/config/maps/">Save</button>' : ''}
        <button class="le-btn" type="button" data-le-action="close" title="Close Level Editor (M)">Close · M</button>
      </div>
    </header>

    <div class="le-body" data-le-body>
      <div class="le-stage">
        <div class="le-canvas-wrap" data-le-canvas-wrap>
          <canvas class="le-canvas" data-le-canvas></canvas>

          <!-- Floating viewport top toolbar (flex-wraps cleanly on any width without overlap) -->
          <div class="le-stage-toolbar">
            <div class="le-stage-toolbar-left" data-le-stage-controls>
              <!-- System Map controls -->
              <div class="le-ctrl-group" data-le-sys-ctrls>
                <button class="le-btn le-btn-sm" type="button" data-le-action="fit" title="Center & fit System Map">Fit View</button>
              </div>

              <!-- 3D Site Editor Unreal-style controls -->
              <div class="le-ctrl-group le-3d-ctrls" data-le-3d-ctrls style="display:none">
                <div class="le-seg-group" role="group" aria-label="Transform Gizmo Mode">
                  <button class="le-btn le-btn-sm is-active" type="button" data-le-gizmo="translate" title="Move Gizmo (W)">Move · W</button>
                  <button class="le-btn le-btn-sm" type="button" data-le-gizmo="rotate" title="Rotate Gizmo (E)">Rotate · E</button>
                  <button class="le-btn le-btn-sm" type="button" data-le-gizmo="scale" title="Scale Gizmo (R)">Scale · R</button>
                </div>
                <button class="le-btn le-btn-sm" type="button" data-le-action="toggle-space" data-le-space-btn title="Toggle World / Local gizmo axes (X)">World</button>
                <button class="le-btn le-btn-sm" type="button" data-le-action="toggle-snap" data-le-snap-btn title="Toggle free placement vs 10u grid snap (G)">Free</button>
                <div class="le-seg-group" role="group" aria-label="Camera Presets">
                  <button class="le-btn le-btn-sm" type="button" data-le-cam="persp" title="3D Perspective view (1)">Persp</button>
                  <button class="le-btn le-btn-sm" type="button" data-le-cam="top" title="Top-down view (2)">Top</button>
                  <button class="le-btn le-btn-sm" type="button" data-le-cam="front" title="Front view (3)">Front</button>
                  <button class="le-btn le-btn-sm" type="button" data-le-cam="side" title="Side view (4)">Side</button>
                </div>
                <button class="le-btn le-btn-sm" type="button" data-le-action="fit" title="Frame selected object or fit whole site (F)">Fit · F</button>
              </div>

              <span class="le-pill" data-le-coord-pill>RANGE 0 km</span>
            </div>

            <!-- Right 3D viewport options -->
            <div class="le-stage-toolbar-right" data-le-3d-ctrls-tr style="display:none">
              <div class="le-seg-group" title="Camera Fly Speed (or scroll while holding Right-Click)">
                <button class="le-btn le-btn-sm" type="button" data-le-action="speed-down">−</button>
                <span class="le-pill le-speed-pill" data-le-speed-pill>320 u/s</span>
                <button class="le-btn le-btn-sm" type="button" data-le-action="speed-up">+</button>
              </div>
              <button class="le-btn le-btn-sm is-active" type="button" data-le-action="toggle-grid" data-le-grid-btn title="Toggle Y=0 reference plane & drop stems">Y=0 Plane</button>
              <button class="le-btn le-btn-sm is-active" type="button" data-le-action="toggle-labels" data-le-labels-btn title="Toggle floating 3D object labels">Labels</button>
            </div>
          </div>

          <div class="le-stage-overlay-bl">
            <span class="le-hint" data-le-hint>Drag Sun, Planets or Site pins · Double-click Site pin to edit in 3D · Scroll zoom</span>
          </div>
        </div>
      </div>

      <aside class="le-inspector">
        <div class="le-inspector-scroll" data-le-inspector></div>
        <div class="le-status-bar">
          <span data-le-mode-label>SYSTEM MAP</span>
          <span class="le-status-msg" data-le-status></span>
        </div>
      </aside>
    </div>
  `;

  document.body.appendChild(rootEl);

  const bodyEl = rootEl.querySelector('[data-le-body]');
  const mapTitleEl = rootEl.querySelector('[data-le-map-title]');
  const dirtyDotEl = rootEl.querySelector('[data-le-dirty]');
  const tabsEl = rootEl.querySelector('[data-le-tabs]');
  const canvasWrapEl = rootEl.querySelector('[data-le-canvas-wrap]');
  const canvas = rootEl.querySelector('[data-le-canvas]');
  const ctx = canvas.getContext('2d');
  const inspectorEl = rootEl.querySelector('[data-le-inspector]');
  const coordPillEl = rootEl.querySelector('[data-le-coord-pill]');
  const hintEl = rootEl.querySelector('[data-le-hint]');
  const sysCtrlsEl = rootEl.querySelector('[data-le-sys-ctrls]');
  const ctrls3dEl = rootEl.querySelector('[data-le-3d-ctrls]');
  const ctrls3dTrEl = rootEl.querySelector('[data-le-3d-ctrls-tr]');
  const spaceBtnEl = rootEl.querySelector('[data-le-space-btn]');
  const snapBtnEl = rootEl.querySelector('[data-le-snap-btn]');
  const speedPillEl = rootEl.querySelector('[data-le-speed-pill]');
  const gridBtnEl = rootEl.querySelector('[data-le-grid-btn]');
  const labelsBtnEl = rootEl.querySelector('[data-le-labels-btn]');
  const modeLabelEl = rootEl.querySelector('[data-le-mode-label]');
  const statusEl = rootEl.querySelector('[data-le-status]');
  const peekBtn = rootEl.querySelector('[data-le-action="peek"]');

  let open = false;
  let peek = false;
  let show3DGrid = true;
  let show3DLabels = true;
  const unsaved = new WeakMap();
  let viewMode = 'system'; // 'system' | 'site'
  let activeSiteId = null;
  let selection = null;
  let statusTimer = null;

  // Deferred sync: while opaque in editor, avoid rebuilding the heavy full-rendered game scene
  // on every tweak; flush cleanly once when closing, playing, or enabling Peek 3D!
  let pendingSync = null; // { kind, map } | null

  // 2D camera state for System Map
  const sysView = { panX: 0, panY: 0, zoom: 1.0 };
  let hitItems = [];
  let dragState = null;

  // Lazy-created lightweight 3D Site Viewport
  let viewport3d = null;

  // Left Drag-and-Drop Asset Collection Palette
  const palette = createAssetPalette({
    container: bodyEl,
    onQuickPlace: (payload) => {
      if (viewMode !== 'site') return;
      const pos = viewport3d ? viewport3d.getPlacementPointOnGround() : [0, 0, -180];
      spawnAssetAt(payload, pos);
    }
  });

  function ensureViewport3D() {
    if (viewport3d) return viewport3d;
    viewport3d = createSiteViewport3D({
      container: canvasWrapEl,
      onSelect: (hit) => {
        selection = hit;
        viewport3d.applySelection(selection);
        renderInspector();
        if (hit) {
          const site = getActiveSite(getMap?.());
          const ent = getSelectedSiteEntity(site);
          const p = ent?.pos || ent?.center;
          if (p) coordPillEl.textContent = `XYZ ${Math.round(p[0])}, ${Math.round(p[1])}, ${Math.round(p[2])}`;
        }
      },
      onTransformInput: (sel) => {
        markDirty();
        queueMapSync(sel?.kind === 'cloud' ? 'site' : 'object');
        syncInspectorNumbersLive();
      },
      onTransformCommit: (sel) => {
        markDirty();
        queueMapSync(sel?.kind === 'cloud' ? 'site' : 'object');
        syncInspectorNumbersLive();
      },
      onDropAsset: (payload, pos) => {
        spawnAssetAt(payload, pos);
      },
      onDeleteSelected: () => deleteSelected(),
      onDuplicateSelected: () => duplicateSelected(),
      onHoverCoord: (pos) => {
        if (!pos) return;
        coordPillEl.textContent = `XYZ ${Math.round(pos[0])}, ${Math.round(pos[1])}, ${Math.round(pos[2])}`;
      },
      onModeChange: ({ mode, space, snap }) => {
        ctrls3dEl.querySelectorAll('[data-le-gizmo]').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.leGizmo === mode);
        });
        spaceBtnEl.textContent = space === 'local' ? 'Local' : 'World';
        spaceBtnEl.classList.toggle('is-active', space === 'local');
        snapBtnEl.textContent = snap ? 'Snap 10u' : 'Free';
        snapBtnEl.classList.toggle('is-active', snap);
      },
      onSpeedChange: (spd) => {
        speedPillEl.textContent = `${spd} u/s`;
      }
    });
    viewport3d.setPeeking(peek);
    viewport3d.setShowGrid(show3DGrid);
    viewport3d.setShowLabels(show3DLabels);
    return viewport3d;
  }

  function setStatus(msg, isError = false) {
    statusEl.textContent = msg;
    statusEl.style.color = isError ? '#f29584' : '#9de2b8';
    if (statusTimer) clearTimeout(statusTimer);
    if (msg) {
      statusTimer = setTimeout(() => {
        statusEl.textContent = '';
      }, 3200);
    }
  }

  function markDirty() {
    const map = getMap?.();
    if (!map) return;
    unsaved.set(map, Symbol());
    dirtyDotEl.classList.add('is-dirty');
  }

  function getActiveSite(map) {
    const sites = map?.sites || [];
    if (!sites.length) return null;
    const found = sites.find((s) => s.id === activeSiteId);
    if (found) return found;
    activeSiteId = sites[0].id;
    return sites[0];
  }

  function getShipMapPose() {
    return getShipMapPoseProp?.() || null;
  }

  function getShipLocalPoseForSite(map, site) {
    const shipPose = getShipMapPose();
    if (!shipPose || !map || !site) return null;
    const resolved = resolveMapAnchors(map);
    const anchor = resolveSiteWorldAnchor(site, resolved.celestialsById);
    return {
      pos: [shipPose.pos[0] - anchor[0], shipPose.pos[1] - anchor[1], shipPose.pos[2] - anchor[2]],
      forward: shipPose.forward
    };
  }

  function syncFirstSiteSpawn(map) {
    const firstSite = map?.sites?.[0];
    if (firstSite?.anchor?.type === 'origin' && firstSite.arrival?.pos) {
      map.spawn = {
        ...(map.spawn || {}),
        position: [...firstSite.arrival.pos],
        yaw: firstSite.arrival.yaw ?? 0,
        pitch: firstSite.arrival.pitch ?? 0
      };
    }
  }

  function queueMapSync(kind = 'site') {
    const map = getMap?.();
    if (!map) return;
    syncFirstSiteSpawn(map);

    if (!pendingSync || pendingSync.map !== map) {
      pendingSync = { kind, map };
    } else if ((CHANGE_PRIORITY[kind] || 2) > (CHANGE_PRIORITY[pendingSync.kind] || 0)) {
      pendingSync.kind = kind;
    }

    // Only push live into the full game renderer while peeking!
    if (peek) {
      flushMapSync();
    }
  }

  function flushMapSync() {
    if (!pendingSync) return;
    const change = pendingSync;
    pendingSync = null;
    if (change.map === getMap?.()) {
      onMapChange?.(change);
    }
  }

  function notifyChange(kind = 'site', { rebuild3D = false, drag = null } = {}) {
    markDirty();
    const map = getMap?.();
    if (map) syncFirstSiteSpawn(map);

    if (drag) {
      drag.change = { kind, map };
    } else {
      queueMapSync(kind);
    }

    if (viewMode === 'system') {
      drawSystem();
    } else if (viewport3d && map) {
      const site = getActiveSite(map);
      if (rebuild3D) {
        viewport3d.syncScene(map, site, selection, getShipLocalPoseForSite(map, site));
      } else {
        viewport3d.syncEntityFromData(selection);
      }
    }
  }

  // ======================== COORDINATE TRANSFORMS (SYSTEM MAP 2D) ========================
  function getSysRadiusPx(w, h) {
    return Math.min(w, h) * 0.42 * sysView.zoom;
  }

  function sysDistToPx(distUnits, maxR) {
    if (distUnits <= 10) return 0;
    const t = clamp((Math.log10(Math.max(distUnits, 1)) - SYS_LOG_MIN) / (SYS_LOG_MAX - SYS_LOG_MIN), 0.04, 1.08);
    return t * maxR;
  }

  function sysPxToDist(rPx, maxR) {
    const t = clamp(rPx / Math.max(maxR, 1), 0.04, 1.1);
    return Math.pow(10, SYS_LOG_MIN + t * (SYS_LOG_MAX - SYS_LOG_MIN));
  }

  function sysWorldToScreen(worldPos, w, h) {
    const cx = w * 0.5 + sysView.panX;
    const cy = h * 0.5 + sysView.panY;
    const maxR = getSysRadiusPx(w, h);
    const distXZ = Math.hypot(worldPos[0], worldPos[2]);
    const dist3d = Math.hypot(worldPos[0], worldPos[1], worldPos[2]);
    if (dist3d < 10) return { x: cx, y: cy };
    const r = sysDistToPx(dist3d, maxR);
    const angle = Math.atan2(worldPos[2], worldPos[0]);
    const dirX = distXZ > 1e-4 ? Math.cos(angle) : 0;
    const dirY = distXZ > 1e-4 ? Math.sin(angle) : -1;
    return { x: cx + dirX * r, y: cy + dirY * r };
  }

  // ======================== FIT & VIEW SWITCHING ========================
  function fitCurrentView() {
    if (viewMode === 'system') {
      sysView.panX = 0;
      sysView.panY = 0;
      sysView.zoom = 1.0;
      drawSystem();
      return;
    }
    viewport3d?.fitSiteView(false);
  }

  function switchToSystem() {
    viewMode = 'system';
    selection = null;
    canvas.style.display = '';
    sysCtrlsEl.style.display = '';
    ctrls3dEl.style.display = 'none';
    ctrls3dTrEl.style.display = 'none';
    palette.setVisible(false);
    viewport3d?.setActive(false);

    modeLabelEl.textContent = 'SYSTEM MAP';
    hintEl.textContent = 'Drag Sun, Planets or Site pins · Double-click Site pin to open 3D Editor · Scroll zoom';
    coordPillEl.textContent = 'SYSTEM CHART';
    renderTabs();
    renderInspector();
    resizeCanvases();
    drawSystem();
  }

  function switchToSite(siteId) {
    const map = getMap?.();
    if (!map) return;
    activeSiteId = siteId;
    viewMode = 'site';
    selection = null;

    canvas.style.display = 'none';
    sysCtrlsEl.style.display = 'none';
    ctrls3dEl.style.display = '';
    ctrls3dTrEl.style.display = '';
    palette.setVisible(true);

    const site = getActiveSite(map);
    modeLabelEl.textContent = `3D SITE // ${(site?.name || siteId).toUpperCase()}`;
    hintEl.textContent =
      'RMB+WASD/QE Fly · LMB-drag Orbit · MMB/Shift-drag Pan · Scroll Zoom · W/E/R Move/Rot/Scale · F Focus · Drag assets from left';
    coordPillEl.textContent = 'XYZ 0, 0, 0';

    const vp = ensureViewport3D();
    renderTabs();
    renderInspector();

    vp.setActive(true);
    vp.syncScene(map, site, selection, getShipLocalPoseForSite(map, site));
    vp.resize();
    vp.fitSiteView(true);
  }

  // ======================== TABS BAR ========================
  function renderTabs() {
    const map = getMap?.();
    if (!map) return;
    mapTitleEl.textContent = (map.name || map.id || 'MAP').toUpperCase();
    const sites = map.sites;
    let html = `<button class="le-tab ${viewMode === 'system' ? 'is-active' : ''}" type="button" data-le-tab="system">System Map</button>`;
    sites.forEach((s, idx) => {
      const isAct = viewMode === 'site' && activeSiteId === s.id;
      const num = s.beat ?? idx + 1;
      html += `<button class="le-tab ${isAct ? 'is-active' : ''}" type="button" data-le-tab="site" data-site-id="${escapeHtml(s.id)}">
        <span class="le-tab-num">${num}</span><span>${escapeHtml(s.name || s.id)}</span>
      </button>`;
    });
    html += `<button class="le-tab" type="button" data-le-tab="new-site" title="Add a new Story Site to this map">+ Site</button>`;
    tabsEl.innerHTML = html;
  }

  // ======================== CANVAS SIZING ========================
  function resizeCanvases() {
    if (viewMode === 'site') {
      viewport3d?.resize();
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvasWrapEl.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  // ======================== DRAWING: 2D SYSTEM MAP (PRESERVED AS-IS) ========================
  function drawSystemView(map, w, h) {
    hitItems = [];
    const cx = w * 0.5 + sysView.panX;
    const cy = h * 0.5 + sysView.panY;
    const maxR = getSysRadiusPx(w, h);
    const resolved = resolveMapAnchors(map);
    const sunDir = normalize3(map.sky?.sunDir || [-0.58, 0.24, -0.78]);
    const sunAngle = Math.atan2(sunDir[2], sunDir[0]);

    // 1. Subtle directional sunlight wash across the chart
    const sunDist = maxR * 1.12;
    const sunX = cx + Math.cos(sunAngle) * sunDist;
    const sunY = cy + Math.sin(sunAngle) * sunDist;

    ctx.save();
    const grad = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, maxR * 1.9);
    grad.addColorStop(0, 'rgba(255, 226, 150, 0.14)');
    grad.addColorStop(0.45, 'rgba(255, 200, 120, 0.03)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(255, 224, 150, 0.06)';
    ctx.lineWidth = 1;
    const perpX = -Math.sin(sunAngle);
    const perpY = Math.cos(sunAngle);
    for (let i = -3; i <= 3; i++) {
      const ox = cx + perpX * i * (maxR * 0.32);
      const oy = cy + perpY * i * (maxR * 0.32);
      ctx.beginPath();
      ctx.moveTo(ox + Math.cos(sunAngle) * maxR * 1.15, oy + Math.sin(sunAngle) * maxR * 1.15);
      ctx.lineTo(ox - Math.cos(sunAngle) * maxR * 1.15, oy - Math.sin(sunAngle) * maxR * 1.15);
      ctx.stroke();
    }
    ctx.restore();

    // 2. Polar log-scale distance rings + cardinal crosshairs
    ctx.save();
    ctx.strokeStyle = 'rgba(217, 209, 193, 0.09)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - maxR * 1.1, cy);
    ctx.lineTo(cx + maxR * 1.1, cy);
    ctx.moveTo(cx, cy - maxR * 1.1);
    ctx.lineTo(cx, cy + maxR * 1.1);
    ctx.stroke();

    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(217, 209, 193, 0.42)';
    for (const ring of SYS_RING_DISTANCES) {
      const r = sysDistToPx(ring.units, maxR);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TAU);
      ctx.strokeStyle = 'rgba(217, 209, 193, 0.11)';
      ctx.setLineDash([3, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillText(ring.label, cx + 6, cy - r + 11);
    }

    ctx.beginPath();
    ctx.arc(cx, cy, sunDist, 0, TAU);
    ctx.strokeStyle = 'rgba(255, 224, 150, 0.18)';
    ctx.stroke();
    ctx.fillStyle = 'rgba(217, 209, 193, 0.38)';
    ctx.fillText('N (-Z)', cx - 16, cy - sunDist - 8);
    ctx.fillText('E (+X)', cx + sunDist + 8, cy + 3);
    ctx.restore();

    // 3. Origin crosshair
    ctx.save();
    ctx.strokeStyle = 'rgba(140, 244, 255, 0.45)';
    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, TAU);
    ctx.stroke();
    ctx.restore();

    // 4. Screen positions of celestials & sites
    const celScreen = new Map();
    for (const c of resolved.celestials) {
      const pt = sysWorldToScreen(c.pos, w, h);
      const kmR = (c.spec.radius || km(2000)) / UNITS_PER_KM;
      const drawR = clamp(7 + Math.log10(Math.max(kmR, 200)) * 4.2, 10, 28);
      celScreen.set(c.spec.id, { ...c, x: pt.x, y: pt.y, drawR });
    }

    const siteScreen = new Map();
    for (const entry of resolved.sites) {
      const { site, pos } = entry;
      let sx, sy;
      if (site.anchor?.type === 'celestial' && celScreen.has(site.anchor.celestialId)) {
        const host = celScreen.get(site.anchor.celestialId);
        const od = normalize3(site.anchor.offsetDir || [0, 0, 1]);
        const ang = Math.atan2(od[2], od[0]);
        const orbitR = host.drawR + 24;
        sx = host.x + Math.cos(ang) * orbitR;
        sy = host.y + Math.sin(ang) * orbitR;
      } else {
        const pt = sysWorldToScreen(pos, w, h);
        sx = pt.x;
        sy = pt.y;
      }
      siteScreen.set(site.id, { ...entry, x: sx, y: sy });
    }

    // 5. Story Beat connection arcs
    ctx.save();
    for (const entry of siteScreen.values()) {
      const nextId = entry.site.nextSiteId;
      if (!nextId || !siteScreen.has(nextId)) continue;
      const target = siteScreen.get(nextId);
      const dUnits = dist3(entry.pos, target.pos);
      const eta = estimateHyperspeedSeconds(dUnits);

      const mx = (entry.x + target.x) * 0.5;
      const my = (entry.y + target.y) * 0.5;
      const dx = target.x - entry.x;
      const dy = target.y - entry.y;
      const len = Math.hypot(dx, dy) || 1;
      const bend = Math.min(48, len * 0.16);
      const cpx = mx - (dy / len) * bend;
      const cpy = my + (dx / len) * bend;

      ctx.beginPath();
      ctx.moveTo(entry.x, entry.y);
      ctx.quadraticCurveTo(cpx, cpy, target.x, target.y);
      ctx.strokeStyle = 'rgba(232, 194, 114, 0.55)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 5]);
      ctx.stroke();
      ctx.setLineDash([]);

      const tEnd = 0.86;
      const ax = (1 - tEnd) * (1 - tEnd) * entry.x + 2 * (1 - tEnd) * tEnd * cpx + tEnd * tEnd * target.x;
      const ay = (1 - tEnd) * (1 - tEnd) * entry.y + 2 * (1 - tEnd) * tEnd * cpy + tEnd * tEnd * target.y;
      const tx = 2 * (1 - tEnd) * (cpx - entry.x) + 2 * tEnd * (target.x - cpx);
      const ty = 2 * (1 - tEnd) * (cpy - entry.y) + 2 * tEnd * (target.y - cpy);
      const ang = Math.atan2(ty, tx);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax - Math.cos(ang - 0.45) * 9, ay - Math.sin(ang - 0.45) * 9);
      ctx.lineTo(ax - Math.cos(ang + 0.45) * 9, ay - Math.sin(ang + 0.45) * 9);
      ctx.closePath();
      ctx.fillStyle = '#e8c272';
      ctx.fill();

      const lx = 0.25 * entry.x + 0.5 * cpx + 0.25 * target.x;
      const ly = 0.25 * entry.y + 0.5 * cpy + 0.25 * target.y;
      const label = `${formatDistance(dUnits)} · ~${eta}s WARP`;
      ctx.font = '9px "JetBrains Mono", monospace';
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(8, 12, 18, 0.88)';
      ctx.fillRect(lx - tw * 0.5 - 6, ly - 8, tw + 12, 16);
      ctx.strokeStyle = 'rgba(232, 194, 114, 0.35)';
      ctx.lineWidth = 1;
      ctx.strokeRect(lx - tw * 0.5 - 6, ly - 8, tw + 12, 16);
      ctx.fillStyle = '#f2d99d';
      ctx.textAlign = 'center';
      ctx.fillText(label, lx, ly + 3);
      ctx.textAlign = 'left';
    }
    ctx.restore();

    // 6. Planets & Moons
    for (const c of celScreen.values()) {
      const isSel = selection?.kind === 'celestial' && selection.id === c.spec.id;
      const baseCol = c.spec.bands?.light || c.spec.baseColor || c.spec.atmoColor || '#7ab4d8';
      const shadowCol = c.spec.shadowTint || '#0a1220';

      ctx.save();
      const hasChildSites = resolved.sites.some(
        (s) => s.site.anchor?.type === 'celestial' && s.site.anchor.celestialId === c.spec.id
      );
      if (hasChildSites) {
        ctx.beginPath();
        ctx.arc(c.x, c.y, c.drawR + 24, 0, TAU);
        ctx.strokeStyle = 'rgba(232, 194, 114, 0.24)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (c.spec.hasRings) {
        ctx.beginPath();
        ctx.ellipse(c.x, c.y, c.drawR * 1.9, c.drawR * 0.55, -0.35, 0, TAU);
        ctx.strokeStyle = c.spec.ringColor || 'rgba(220, 200, 150, 0.65)';
        ctx.lineWidth = 2.4;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(c.x, c.y, c.drawR, 0, TAU);
      ctx.fillStyle = shadowCol;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(c.x, c.y, c.drawR, sunAngle - Math.PI * 0.5, sunAngle + Math.PI * 0.5);
      ctx.closePath();
      ctx.fillStyle = baseCol;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(c.x, c.y, c.drawR, 0, TAU);
      ctx.strokeStyle = isSel ? '#ffffff' : c.spec.atmoColor || 'rgba(217, 209, 193, 0.5)';
      ctx.lineWidth = isSel ? 2.2 : 1.2;
      ctx.stroke();

      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.fillStyle = isSel ? '#ffffff' : '#ede6d8';
      ctx.fillText(c.spec.name || c.spec.id, c.x + c.drawR + 8, c.y - 2);
      ctx.font = '9px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(217, 209, 193, 0.58)';
      ctx.fillText(
        `${c.spec.type === 'moon' ? 'MOON' : 'PLANET'} · ${formatDistance(c.spec.distance || 0)}`,
        c.x + c.drawR + 8,
        c.y + 10
      );
      ctx.restore();

      hitItems.push({ kind: 'celestial', id: c.spec.id, x: c.x, y: c.y, r: Math.max(18, c.drawR + 4) });
    }

    // 7. Site Pins
    for (const entry of siteScreen.values()) {
      const { site, x, y } = entry;
      const isSel = selection?.kind === 'site' && selection.id === site.id;
      const beatNum = site.beat ?? '';

      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, 12, 0, TAU);
      ctx.fillStyle = isSel ? 'rgba(246, 193, 92, 0.34)' : 'rgba(12, 17, 25, 0.92)';
      ctx.fill();
      ctx.strokeStyle = isSel ? '#ffffff' : '#e8c272';
      ctx.lineWidth = isSel ? 2 : 1.5;
      ctx.stroke();

      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.fillStyle = '#fbe6b6';
      ctx.textAlign = 'center';
      ctx.fillText(String(beatNum || '•'), x, y + 3.5);
      ctx.textAlign = 'left';

      ctx.font = '600 9.5px "JetBrains Mono", monospace';
      ctx.fillStyle = '#fae7bd';
      const labelLeft = site.anchor?.type === 'origin';
      if (labelLeft) {
        ctx.textAlign = 'right';
        ctx.fillText(site.name || site.id, x - 16, y - 1);
        ctx.font = '8.5px "JetBrains Mono", monospace';
        ctx.fillStyle = 'rgba(232, 194, 114, 0.72)';
        ctx.fillText(site.subtitle || 'SITE', x - 16, y + 10);
        ctx.textAlign = 'left';
      } else {
        ctx.fillText(site.name || site.id, x + 16, y - 1);
        ctx.font = '8.5px "JetBrains Mono", monospace';
        ctx.fillStyle = 'rgba(232, 194, 114, 0.72)';
        ctx.fillText(site.subtitle || 'SITE', x + 16, y + 10);
      }
      ctx.restore();

      hitItems.push({ kind: 'site', id: site.id, x, y, r: 16 });
    }

    // 8. Draggable Sun Handle
    const isSunSel = selection?.kind === 'sun';
    ctx.save();
    ctx.beginPath();
    ctx.arc(sunX, sunY, 15, 0, TAU);
    ctx.fillStyle = 'rgba(255, 220, 128, 0.22)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(sunX, sunY, 9, 0, TAU);
    ctx.fillStyle = map.sky?.eclipsed ? '#1b0b0b' : map.sky?.sunColor || '#fff2c4';
    ctx.fill();
    ctx.strokeStyle = isSunSel ? '#ffffff' : map.sky?.sunHalo || '#f0b854';
    ctx.lineWidth = isSunSel ? 2.5 : 2;
    ctx.stroke();

    ctx.font = '600 9.5px "JetBrains Mono", monospace';
    ctx.fillStyle = '#ffe5a3';
    ctx.fillText(map.sky?.eclipsed ? 'SUN (ECLIPSED)' : 'SUN DIR', sunX + 14, sunY + 3);
    ctx.restore();
    hitItems.push({ kind: 'sun', id: 'sun', x: sunX, y: sunY, r: 18 });

    // 9. Live Player Ship indicator
    const shipPose = getShipMapPose();
    if (shipPose) {
      const sp = sysWorldToScreen(shipPose.pos, w, h);
      ctx.save();
      ctx.translate(sp.x, sp.y);
      const heading = Math.atan2(shipPose.forward[2], shipPose.forward[0]);
      ctx.rotate(heading);
      ctx.beginPath();
      ctx.moveTo(8, 0);
      ctx.lineTo(-5, -5);
      ctx.lineTo(-2, 0);
      ctx.lineTo(-5, 5);
      ctx.closePath();
      ctx.fillStyle = '#8cf4ff';
      ctx.fill();
      ctx.restore();
    }
  }

  function drawSystem() {
    if (!open || viewMode !== 'system') return;
    const map = getMap?.();
    if (!map) return;
    const rect = canvasWrapEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    ctx.clearRect(0, 0, rect.width, rect.height);
    drawSystemView(map, rect.width, rect.height);
  }

  // ======================== INSPECTOR RENDERING & LIVE SYNC ========================
  function getSelectedSiteEntity(site) {
    if (!site || !selection) return null;
    if (selection.kind === 'arrival') return site.arrival;
    const coll = SITE_ENTITY_COLLECTIONS[selection.kind];
    if (!coll || !Array.isArray(site[coll])) return null;
    return site[coll][selection.index] || null;
  }

  /** Updates numeric inspector fields smoothly while dragging the 3D gizmo without rebuilding DOM. */
  function syncInspectorNumbersLive() {
    if (viewMode !== 'site' || !selection) return;
    const site = getActiveSite(getMap?.());
    const entity = getSelectedSiteEntity(site);
    if (!entity) return;

    const pos = entity.pos || entity.center;
    if (pos) {
      const setVal = (bind, v) => {
        const el = inspectorEl.querySelector(`[data-bind="${bind}"]`);
        if (el && document.activeElement !== el) el.value = String(v);
      };
      setVal('ent-x', Math.round(pos[0]));
      setVal('ent-y', Math.round(pos[1]));
      setVal('ent-z', Math.round(pos[2]));
      setVal('ent-y-slider', clamp(Math.round(pos[1]), -600, 600));
      const yLbl = inspectorEl.querySelector('[data-val="ent-y-slider"]');
      if (yLbl) yLbl.textContent = `${Math.round(pos[1])}u`;
    }

    const rot = entity.rot || [0, 0, 0];
    const yawDeg = Math.round(((selection.kind === 'arrival' ? entity.yaw : rot[1]) || 0) * DEG);
    const pitchDeg = Math.round(((selection.kind === 'arrival' ? entity.pitch : rot[0]) || 0) * DEG);
    const rollDeg = Math.round((rot[2] || 0) * DEG);

    const setRange = (bind, val, text) => {
      const el = inspectorEl.querySelector(`[data-bind="${bind}"]`);
      if (el && document.activeElement !== el) el.value = String(val);
      const lbl = inspectorEl.querySelector(`[data-val="${bind}"]`);
      if (lbl) lbl.textContent = text;
    };
    setRange('ent-yaw', yawDeg, `${yawDeg}°`);
    setRange('ent-pitch', pitchDeg, `${pitchDeg}°`);
    setRange('ent-roll', rollDeg, `${rollDeg}°`);

    if (selection.kind === 'asteroid') {
      const sc = Array.isArray(entity.scale) ? entity.scale : [entity.scale ?? 42, entity.scale ?? 42, entity.scale ?? 42];
      const setN = (b, v) => {
        const el = inspectorEl.querySelector(`[data-bind="${b}"]`);
        if (el && document.activeElement !== el) el.value = String(Math.round(v));
      };
      setN('ent-sx', sc[0]);
      setN('ent-sy', sc[1]);
      setN('ent-sz', sc[2]);
    } else if (selection.kind === 'gate') {
      setRange('ent-gate-r', entity.r ?? 46, `${entity.r ?? 46}u`);
    } else if (selection.kind === 'derelict') {
      setRange('ent-scale', entity.scale ?? 1.1, (entity.scale ?? 1.1).toFixed(2));
    } else if (selection.kind === 'debris') {
      const sc = Array.isArray(entity.scale) ? entity.scale[0] : entity.scale ?? 18;
      setRange('ent-scale', sc, String(sc));
    } else if (selection.kind === 'cloud' && entity.halfSize) {
      const setN = (b, v) => {
        const el = inspectorEl.querySelector(`[data-bind="${b}"]`);
        if (el && document.activeElement !== el) el.value = String(Math.round(v));
      };
      setN('cloud-hx', entity.halfSize[0]);
      setN('cloud-hy', entity.halfSize[1]);
      setN('cloud-hz', entity.halfSize[2]);
    }
  }

  function renderInspector() {
    const map = getMap?.();
    if (!map) return;
    const sites = map.sites;

    if (viewMode === 'system') {
      if (selection?.kind === 'sun') {
        const sunDir = normalize3(map.sky?.sunDir || [-0.58, 0.24, -0.78]);
        const azDeg = Math.round(Math.atan2(sunDir[2], sunDir[0]) * DEG);
        const elDeg = Math.round(Math.asin(clamp(sunDir[1], -1, 1)) * DEG);
        inspectorEl.innerHTML = `
          <div class="le-section">
            <div class="le-sec-head"><h3 class="le-sec-title">Primary Star / Sun</h3><span class="le-sec-badge">LIGHTING</span></div>
            <div class="le-field">
              <label class="le-label"><span>Azimuth</span><em data-val="sun-az">${azDeg}°</em></label>
              <input class="le-range" type="range" min="-180" max="180" step="1" value="${azDeg}" data-bind="sun-az" />
            </div>
            <div class="le-field">
              <label class="le-label"><span>Elevation</span><em data-val="sun-el">${elDeg}°</em></label>
              <input class="le-range" type="range" min="-75" max="75" step="1" value="${elDeg}" data-bind="sun-el" />
            </div>
            <label class="le-check-row">
              <span>Eclipsed Star Corona</span>
              <input type="checkbox" ${map.sky?.eclipsed ? 'checked' : ''} data-bind="sun-eclipsed" />
            </label>
          </div>
        `;
        return;
      }

      if (selection?.kind === 'celestial') {
        const cel = (map.celestials || []).find((c) => c.id === selection.id);
        if (cel) {
          const dir = normalize3(cel.direction || [0, 0, -1]);
          const azDeg = Math.round(Math.atan2(dir[2], dir[0]) * DEG);
          const elDeg = Math.round(Math.asin(clamp(dir[1], -1, 1)) * DEG);
          const distKm = Math.round((cel.distance || 0) / UNITS_PER_KM);
          const radKm = Math.round((cel.radius || 0) / UNITS_PER_KM);
          inspectorEl.innerHTML = `
            <div class="le-section">
              <div class="le-sec-head"><h3 class="le-sec-title">${escapeHtml(cel.name || cel.id)}</h3><span class="le-sec-badge">${escapeHtml(cel.type || 'planet')}</span></div>
              <div class="le-field">
                <label class="le-label"><span>Name</span></label>
                <input class="le-input" type="text" value="${escapeHtml(cel.name || '')}" data-bind="cel-name" />
              </div>
              <div class="le-field-grid2">
                <div class="le-field">
                  <label class="le-label"><span>Distance (km)</span></label>
                  <input class="le-input" type="number" step="1000" value="${distKm}" data-bind="cel-dist-km" />
                </div>
                <div class="le-field">
                  <label class="le-label"><span>Radius (km)</span></label>
                  <input class="le-input" type="number" step="500" value="${radKm}" data-bind="cel-rad-km" />
                </div>
              </div>
              <div class="le-field">
                <label class="le-label"><span>Orbit Azimuth</span><em data-val="cel-az">${azDeg}°</em></label>
                <input class="le-range" type="range" min="-180" max="180" step="1" value="${azDeg}" data-bind="cel-az" />
              </div>
              <div class="le-field">
                <label class="le-label"><span>Inclination (Y)</span><em data-val="cel-el">${elDeg}°</em></label>
                <input class="le-range" type="range" min="-60" max="60" step="1" value="${elDeg}" data-bind="cel-el" />
              </div>
              <p class="le-hint" style="margin:2px 0 0">Tip: Drag planets directly on the star chart to arrange system sightlines.</p>
            </div>
          `;
          return;
        }
      }

      if (selection?.kind === 'site') {
        const site = sites.find((s) => s.id === selection.id);
        if (site) {
          inspectorEl.innerHTML = renderSiteStoryInspectorHtml(map, site, true);
          return;
        }
      }

      const beatCards = sites
        .map((s, idx) => {
          const hostName =
            s.anchor?.type === 'celestial'
              ? (map.celestials || []).find((c) => c.id === s.anchor.celestialId)?.name || s.anchor.celestialId
              : 'Origin / Spawn';
          return `
            <div class="le-beat-card" data-le-pick-site="${escapeHtml(s.id)}">
              <div class="le-beat-head">
                <span class="le-beat-name">Beat ${s.beat ?? idx + 1} · ${escapeHtml(s.name || s.id)}</span>
                <button class="le-btn le-btn-sm" type="button" data-le-open-site="${escapeHtml(s.id)}">Edit 3D</button>
              </div>
              <span class="le-beat-sub">${escapeHtml(s.subtitle || '')} · ${escapeHtml(hostName)}</span>
              <span class="le-beat-note">${escapeHtml(s.storyNote || 'No story notes yet.')}</span>
            </div>
          `;
        })
        .join('');

      inspectorEl.innerHTML = `
        <div class="le-section">
          <div class="le-sec-head"><h3 class="le-sec-title">Campaign Story Arc</h3><span class="le-sec-badge">${sites.length} BEATS</span></div>
          <div class="le-beat-list">${beatCards}</div>
          <button class="le-btn is-primary" type="button" data-le-action="new-site">+ Add Story Site</button>
        </div>
        <div class="le-section">
          <div class="le-sec-head"><h3 class="le-sec-title">System Overview</h3></div>
          <p class="le-hint" style="margin:0;line-height:1.5">
            Drag the <strong>Sun</strong> or <strong>Planets</strong> to tune lighting and jump distances, or double-click any <strong>Site Pin</strong> to open its lightweight 3D scenario editor.
          </p>
        </div>
      `;
      return;
    }

    // ======================== 3D SITE VIEW INSPECTOR ========================
    const site = getActiveSite(map);
    if (!site) return;

    const entity = getSelectedSiteEntity(site);
    if (!entity) {
      inspectorEl.innerHTML = renderSiteStoryInspectorHtml(map, site, false);
      return;
    }

    const pos = entity.pos || entity.center || [0, 0, 0];
    const rot = entity.rot || [0, 0, 0];
    const yawDeg = Math.round(((selection.kind === 'arrival' ? entity.yaw : rot[1]) || 0) * DEG);
    const pitchDeg = Math.round(((selection.kind === 'arrival' ? entity.pitch : rot[0]) || 0) * DEG);
    const rollDeg = Math.round((rot[2] || 0) * DEG);

    let extraHtml = '';
    if (selection.kind === 'debris') {
      const opts = DEBRIS_CATALOG.map(
        (d) => `<option value="${escapeHtml(d.id)}" ${d.id === entity.id ? 'selected' : ''}>${escapeHtml(d.name)}</option>`
      ).join('');
      const sc = Array.isArray(entity.scale) ? entity.scale[0] : entity.scale ?? 18;
      extraHtml = `
        <div class="le-field">
          <label class="le-label"><span>Debris Model</span></label>
          <select class="le-select" data-bind="ent-debris-id">${opts}</select>
        </div>
        <div class="le-field">
          <label class="le-label"><span>Scale</span><em data-val="ent-scale">${sc}</em></label>
          <input class="le-range" type="range" min="4" max="60" step="1" value="${sc}" data-bind="ent-scale" />
        </div>
      `;
    } else if (selection.kind === 'asteroid') {
      const sc = Array.isArray(entity.scale) ? entity.scale : [entity.scale ?? 42, entity.scale ?? 42, entity.scale ?? 42];
      extraHtml = `
        <div class="le-field">
          <label class="le-label"><span>Rock Variant</span></label>
          <select class="le-select" data-bind="ent-ast-variant">
            <option value="0" ${(entity.variant ?? 0) === 0 ? 'selected' : ''}>Variant 0 (Cratered Monolith)</option>
            <option value="1" ${(entity.variant ?? 0) === 1 ? 'selected' : ''}>Variant 1 (Jagged Ridge)</option>
            <option value="2" ${(entity.variant ?? 0) === 2 ? 'selected' : ''}>Variant 2 (Flat Slab)</option>
          </select>
        </div>
        <div class="le-field-grid3">
          <div class="le-field"><label class="le-label"><span>SX</span></label><input class="le-input" type="number" step="2" value="${Math.round(sc[0])}" data-bind="ent-sx" /></div>
          <div class="le-field"><label class="le-label"><span>SY</span></label><input class="le-input" type="number" step="2" value="${Math.round(sc[1])}" data-bind="ent-sy" /></div>
          <div class="le-field"><label class="le-label"><span>SZ</span></label><input class="le-input" type="number" step="2" value="${Math.round(sc[2])}" data-bind="ent-sz" /></div>
        </div>
      `;
    } else if (selection.kind === 'gate') {
      extraHtml = `
        <div class="le-field">
          <label class="le-label"><span>Label</span></label>
          <input class="le-input" type="text" value="${escapeHtml(entity.name || '')}" data-bind="ent-name" />
        </div>
        <div class="le-field">
          <label class="le-label"><span>Aperture Radius</span><em data-val="ent-gate-r">${entity.r ?? 46}u</em></label>
          <input class="le-range" type="range" min="24" max="90" step="1" value="${entity.r ?? 46}" data-bind="ent-gate-r" />
        </div>
        <label class="le-check-row">
          <span>Lock Orientation (No Tumble)</span>
          <input type="checkbox" ${entity.static ? 'checked' : ''} data-bind="ent-static" />
        </label>
      `;
    } else if (selection.kind === 'derelict') {
      extraHtml = `
        <div class="le-field">
          <label class="le-label"><span>Station Name</span></label>
          <input class="le-input" type="text" value="${escapeHtml(entity.name || '')}" data-bind="ent-name" />
        </div>
        <div class="le-field">
          <label class="le-label"><span>Subtitle</span></label>
          <input class="le-input" type="text" value="${escapeHtml(entity.subtitle || '')}" data-bind="ent-subtitle" />
        </div>
        <div class="le-field">
          <label class="le-label"><span>Scale</span><em data-val="ent-scale">${(entity.scale ?? 1.1).toFixed(2)}</em></label>
          <input class="le-range" type="range" min="0.5" max="2.2" step="0.05" value="${entity.scale ?? 1.1}" data-bind="ent-scale" />
        </div>
      `;
    } else if (selection.kind === 'beacon') {
      const bKind = entity.kind === 'warp' ? 'warp' : 'objective';
      const bEnabled = entity.enabled !== false;
      extraHtml = `
        <div class="le-field">
          <label class="le-label"><span>Beacon Name</span></label>
          <input class="le-input" type="text" value="${escapeHtml(entity.name || '')}" data-bind="ent-name" />
        </div>
        <div class="le-field">
          <label class="le-label"><span>Subtitle</span></label>
          <input class="le-input" type="text" value="${escapeHtml(entity.subtitle || '')}" data-bind="ent-subtitle" />
        </div>
        <div class="le-field-grid2">
          <div class="le-field">
            <label class="le-label"><span>Beacon Kind</span></label>
            <select class="le-select" data-bind="ent-beacon-kind">
              <option value="warp"${bKind === 'warp' ? ' selected' : ''}>Warp Beacon</option>
              <option value="objective"${bKind === 'objective' ? ' selected' : ''}>Story Objective</option>
            </select>
          </div>
          <div class="le-field">
            <label class="le-label"><span>Enabled</span></label>
            <label style="display:flex;align-items:center;gap:6px;height:28px;font-size:11px;color:#d6e4ee">
              <input type="checkbox"${bEnabled ? ' checked' : ''} data-bind="ent-beacon-enabled" />
              <span>${bEnabled ? 'Active' : 'Hidden'}</span>
            </label>
          </div>
        </div>
        <div class="le-field-grid2">
          <div class="le-field">
            <label class="le-label"><span>Signal Color</span></label>
            <input class="le-input" type="color" value="${escapeHtml(entity.color || (bKind === 'warp' ? '#6ce4ff' : '#f6c15c'))}" data-bind="ent-color" style="height:28px;padding:2px" />
          </div>
          <div class="le-field">
            <label class="le-label"><span>Scan Range (u)</span></label>
            <input class="le-input" type="number" step="200" value="${entity.maxRange ?? 2800}" data-bind="ent-maxrange" />
          </div>
        </div>
      `;
    } else if (selection.kind === 'cloud') {
      const hs = entity.halfSize || [3000, 1200, 2600];
      extraHtml = `
        <div class="le-field-grid3">
          <div class="le-field"><label class="le-label"><span>Half X</span></label><input class="le-input" type="number" step="100" value="${Math.round(hs[0])}" data-bind="cloud-hx" /></div>
          <div class="le-field"><label class="le-label"><span>Half Y</span></label><input class="le-input" type="number" step="100" value="${Math.round(hs[1])}" data-bind="cloud-hy" /></div>
          <div class="le-field"><label class="le-label"><span>Half Z</span></label><input class="le-input" type="number" step="100" value="${Math.round(hs[2])}" data-bind="cloud-hz" /></div>
        </div>
        <div class="le-field">
          <label class="le-label"><span>Cloud Scale</span><em data-val="cloud-scale">${entity.scale ?? 48}</em></label>
          <input class="le-range" type="range" min="24" max="90" step="2" value="${entity.scale ?? 48}" data-bind="cloud-scale" />
        </div>
        <div class="le-field">
          <label class="le-label"><span>Deck Offset</span><em data-val="cloud-deck">${entity.deckOffset ?? 240}</em></label>
          <input class="le-range" type="range" min="-400" max="600" step="20" value="${entity.deckOffset ?? 240}" data-bind="cloud-deck" />
        </div>
      `;
    }

    const canRotate = selection.kind !== 'beacon' && selection.kind !== 'cloud';
    const canDelete = selection.kind !== 'arrival';
    const hasShipPose = Boolean(getShipMapPose());

    inspectorEl.innerHTML = `
      <div class="le-section">
        <div class="le-sec-head">
          <h3 class="le-sec-title">${escapeHtml(selection.kind.toUpperCase())}</h3>
          <button class="le-btn le-btn-sm" type="button" data-le-action="deselect">Site Story</button>
        </div>
        <div class="le-field-grid3">
          <div class="le-field"><label class="le-label"><span>X</span></label><input class="le-input" type="number" step="5" value="${Math.round(pos[0])}" data-bind="ent-x" /></div>
          <div class="le-field"><label class="le-label"><span>Y (Elev)</span></label><input class="le-input" type="number" step="5" value="${Math.round(pos[1])}" data-bind="ent-y" /></div>
          <div class="le-field"><label class="le-label"><span>Z</span></label><input class="le-input" type="number" step="5" value="${Math.round(pos[2])}" data-bind="ent-z" /></div>
        </div>
        <div class="le-field">
          <label class="le-label"><span>Elevation (Y)</span><em data-val="ent-y-slider">${Math.round(pos[1])}u</em></label>
          <input class="le-range" type="range" min="-600" max="600" step="2" value="${clamp(Math.round(pos[1]), -600, 600)}" data-bind="ent-y-slider" />
        </div>
        ${
          canRotate
            ? `
          <div class="le-field">
            <label class="le-label"><span>Yaw</span><em data-val="ent-yaw">${yawDeg}°</em></label>
            <input class="le-range" type="range" min="-180" max="180" step="1" value="${yawDeg}" data-bind="ent-yaw" />
          </div>
          ${
            selection.kind !== 'arrival'
              ? `
            <div class="le-field-grid2">
              <div class="le-field">
                <label class="le-label"><span>Pitch</span><em data-val="ent-pitch">${pitchDeg}°</em></label>
                <input class="le-range" type="range" min="-180" max="180" step="1" value="${pitchDeg}" data-bind="ent-pitch" />
              </div>
              <div class="le-field">
                <label class="le-label"><span>Roll</span><em data-val="ent-roll">${rollDeg}°</em></label>
                <input class="le-range" type="range" min="-180" max="180" step="1" value="${rollDeg}" data-bind="ent-roll" />
              </div>
            </div>
          `
              : ''
          }
        `
            : ''
        }
        ${extraHtml}
        <div class="le-actions-row">
          <button class="le-btn le-btn-sm" type="button" data-le-action="focus-sel" title="Focus 3D camera on this object (F)">Focus · F</button>
          ${hasShipPose ? '<button class="le-btn le-btn-sm" type="button" data-le-action="snap-ship" title="Move object to ship position">To Ship</button>' : ''}
          ${canDelete ? '<button class="le-btn le-btn-sm" type="button" data-le-action="duplicate" title="Duplicate (Cmd/Ctrl+D)">Duplicate</button>' : ''}
          ${canDelete ? '<button class="le-btn le-btn-sm is-danger" type="button" data-le-action="delete" title="Delete (Del)">Delete</button>' : ''}
        </div>
      </div>
    `;
  }

  function renderSiteStoryInspectorHtml(map, site, inSystemView) {
    const sites = map.sites;
    const celOpts = (map.celestials || [])
      .map(
        (c) =>
          `<option value="${escapeHtml(c.id)}" ${site.anchor?.celestialId === c.id ? 'selected' : ''}>${escapeHtml(c.name || c.id)}</option>`
      )
      .join('');
    const nextOpts =
      `<option value="">(End of Arc)</option>` +
      sites
        .filter((s) => s.id !== site.id)
        .map(
          (s) =>
            `<option value="${escapeHtml(s.id)}" ${site.nextSiteId === s.id ? 'selected' : ''}>Beat ${s.beat ?? '?'} · ${escapeHtml(s.name || s.id)}</option>`
        )
        .join('');

    const isCel = site.anchor?.type === 'celestial';
    const od = normalize3(site.anchor?.offsetDir || [0, 0, 1]);
    const orbAz = Math.round(Math.atan2(od[2], od[0]) * DEG);
    const orbEl = Math.round(Math.asin(clamp(od[1], -1, 1)) * DEG);

    // Quick entity count summary in 3D Site view
    const counts = !inSystemView
      ? `
        <div class="le-section">
          <div class="le-sec-head"><h3 class="le-sec-title">Scene Outliner</h3><span class="le-sec-badge">CLICK TO SELECT</span></div>
          <div class="le-outliner">
            ${buildOutlinerHtml(site)}
          </div>
        </div>
      `
      : '';

    return `
      <div class="le-section">
        <div class="le-sec-head">
          <h3 class="le-sec-title">Story Beat ${site.beat ?? 1}</h3>
          ${inSystemView ? `<button class="le-btn is-primary le-btn-sm" type="button" data-le-open-site="${escapeHtml(site.id)}">Open 3D Editor</button>` : '<span class="le-sec-badge">SCENARIO</span>'}
        </div>
        <div class="le-field-grid2">
          <div class="le-field">
            <label class="le-label"><span>Site Name</span></label>
            <input class="le-input" type="text" value="${escapeHtml(site.name || '')}" data-bind="site-name" />
          </div>
          <div class="le-field">
            <label class="le-label"><span>Beat #</span></label>
            <input class="le-input" type="number" min="1" max="20" value="${site.beat ?? 1}" data-bind="site-beat" />
          </div>
        </div>
        <div class="le-field">
          <label class="le-label"><span>Subtitle</span></label>
          <input class="le-input" type="text" value="${escapeHtml(site.subtitle || '')}" data-bind="site-subtitle" />
        </div>
        <div class="le-field">
          <label class="le-label"><span>Story / Encounter Note</span></label>
          <textarea class="le-textarea" data-bind="site-note">${escapeHtml(site.storyNote || '')}</textarea>
        </div>
        <div class="le-field">
          <label class="le-label"><span>Leads To (Next Beat)</span></label>
          <select class="le-select" data-bind="site-next">${nextOpts}</select>
        </div>
      </div>

      ${counts}

      <div class="le-section">
        <div class="le-sec-head"><h3 class="le-sec-title">Orbital Anchor & Ambient</h3></div>
        <div class="le-field">
          <label class="le-label"><span>Anchor Mode</span></label>
          <select class="le-select" data-bind="site-anchor-type">
            <option value="origin" ${!isCel ? 'selected' : ''}>Map Origin (Spawn)</option>
            <option value="celestial" ${isCel ? 'selected' : ''}>Orbiting Celestial Body</option>
          </select>
        </div>
        ${
          isCel
            ? `
          <div class="le-field-grid2">
            <div class="le-field">
              <label class="le-label"><span>Host Body</span></label>
              <select class="le-select" data-bind="site-anchor-cel">${celOpts}</select>
            </div>
            <div class="le-field">
              <label class="le-label"><span>Altitude (km)</span></label>
              <input class="le-input" type="number" step="100" value="${Math.round(site.anchor.altitudeKm ?? 2000)}" data-bind="site-anchor-alt" />
            </div>
          </div>
          <div class="le-field">
            <label class="le-label"><span>Orbit Angle (Sunlit ↔ Dark)</span><em data-val="site-orb-az">${orbAz}°</em></label>
            <input class="le-range" type="range" min="-180" max="180" step="1" value="${orbAz}" data-bind="site-orb-az" />
          </div>
          <div class="le-field">
            <label class="le-label"><span>Orbit Latitude</span><em data-val="site-orb-el">${orbEl}°</em></label>
            <input class="le-range" type="range" min="-65" max="65" step="1" value="${orbEl}" data-bind="site-orb-el" />
          </div>
        `
            : ''
        }
        <div class="le-field-grid2">
          <div class="le-field">
            <label class="le-label"><span>Ambient Rocks</span><em data-val="site-amb-ast">${Math.round((site.ambient?.asteroidDensity ?? map.layout?.asteroidDensity ?? 0.2) * 100)}%</em></label>
            <input class="le-range" type="range" min="0" max="1" step="0.02" value="${site.ambient?.asteroidDensity ?? map.layout?.asteroidDensity ?? 0.2}" data-bind="site-amb-ast" />
          </div>
          <div class="le-field">
            <label class="le-label"><span>Ambient Debris</span><em data-val="site-amb-deb">${Math.round((site.ambient?.debrisDensity ?? map.layout?.debrisDensity ?? 0.3) * 100)}%</em></label>
            <input class="le-range" type="range" min="0" max="1" step="0.02" value="${site.ambient?.debrisDensity ?? map.layout?.debrisDensity ?? 0.3}" data-bind="site-amb-deb" />
          </div>
        </div>
      </div>
    `;
  }

  function buildOutlinerHtml(site) {
    const rows = [];
    const pushRow = (kind, index, name, color) => {
      rows.push(`
        <button class="le-outliner-row" type="button" data-le-outliner-kind="${kind}" ${index !== null ? `data-le-outliner-idx="${index}"` : ''}>
          <span class="le-add-swatch" style="background:${color}"></span>
          <span class="le-outliner-name">${escapeHtml(name)}</span>
          <span class="le-outliner-tag">${kind.toUpperCase()}</span>
        </button>
      `);
    };
    if (site.arrival?.pos) pushRow('arrival', null, 'Arrival Spawn', ENTITY_COLORS.arrival);
    (site.gates || []).forEach((g, i) => pushRow('gate', i, g.name || `Ring Gate ${i + 1}`, ENTITY_COLORS.gate));
    (site.derelicts || []).forEach((d, i) => pushRow('derelict', i, d.name || `Derelict ${i + 1}`, ENTITY_COLORS.derelict));
    (site.beacons || []).forEach((b, i) =>
      pushRow('beacon', i, b.name || `Beacon ${i + 1}`, b.color || (b.kind === 'warp' ? ENTITY_COLORS.warpBeacon : ENTITY_COLORS.beacon))
    );
    (site.heroAsteroids || []).forEach((a, i) => pushRow('asteroid', i, `AST-${i + 1} (V${a.variant ?? 0})`, ENTITY_COLORS.asteroid));
    (site.heroDebris || []).forEach((h, i) => pushRow('debris', i, h.id || `Debris ${i + 1}`, ENTITY_COLORS.debris));
    (site.volumetricClouds || []).forEach((c, i) => pushRow('cloud', i, `Cloud ${i + 1}`, ENTITY_COLORS.cloud));
    return rows.join('') || '<div class="le-palette-empty">Drag assets from the left palette into the 3D scene</div>';
  }

  // ======================== INSPECTOR INPUT HANDLERS ========================
  inspectorEl.addEventListener('input', (e) => {
    const bind = e.target.dataset.bind;
    if (!bind) return;
    const map = getMap?.();
    if (!map) return;

    const valEl = inspectorEl.querySelector(`[data-val="${bind}"]`);

    if (bind === 'sun-az' || bind === 'sun-el') {
      const az = Number(inspectorEl.querySelector('[data-bind="sun-az"]')?.value || 0) * RAD;
      const el = Number(inspectorEl.querySelector('[data-bind="sun-el"]')?.value || 0) * RAD;
      const cosEl = Math.cos(el);
      map.sky.sunDir = [Math.cos(az) * cosEl, Math.sin(el), Math.sin(az) * cosEl];
      if (valEl) valEl.textContent = `${e.target.value}°`;
      notifyChange('sun');
      return;
    }

    if (bind.startsWith('cel-') && selection?.kind === 'celestial') {
      const cel = (map.celestials || []).find((c) => c.id === selection.id);
      if (!cel) return;
      if (bind === 'cel-name') {
        cel.name = e.target.value;
        notifyChange('celestials');
      } else if (bind === 'cel-dist-km') {
        const v = Number(e.target.value);
        if (Number.isFinite(v) && v > 1000) {
          cel.distance = km(v);
          notifyChange('celestials');
        }
      } else if (bind === 'cel-rad-km') {
        const v = Number(e.target.value);
        if (Number.isFinite(v) && v >= 200) {
          cel.radius = km(v);
          notifyChange('full');
        }
      } else if (bind === 'cel-az' || bind === 'cel-el') {
        const az = Number(inspectorEl.querySelector('[data-bind="cel-az"]')?.value || 0) * RAD;
        const el = Number(inspectorEl.querySelector('[data-bind="cel-el"]')?.value || 0) * RAD;
        const cosEl = Math.cos(el);
        cel.direction = [Math.cos(az) * cosEl, Math.sin(el), Math.sin(az) * cosEl];
        if (valEl) valEl.textContent = `${e.target.value}°`;
        notifyChange('celestials');
      }
      return;
    }

    const sites = map.sites;
    const site =
      viewMode === 'system' && selection?.kind === 'site'
        ? sites.find((s) => s.id === selection.id)
        : getActiveSite(map);

    if (bind.startsWith('site-') && site) {
      if (bind === 'site-name') {
        site.name = e.target.value;
        renderTabs();
        notifyChange('site');
      } else if (bind === 'site-beat') {
        site.beat = Math.max(1, Math.round(Number(e.target.value) || 1));
        renderTabs();
        notifyChange('site');
      } else if (bind === 'site-subtitle') {
        site.subtitle = e.target.value;
        notifyChange('site');
      } else if (bind === 'site-note') {
        site.storyNote = e.target.value;
        markDirty();
      } else if (bind === 'site-anchor-alt') {
        const v = Number(e.target.value);
        if (Number.isFinite(v) && v >= 50) {
          site.anchor.altitudeKm = v;
          notifyChange('site', { rebuild3D: true });
        }
      } else if (bind === 'site-orb-az' || bind === 'site-orb-el') {
        const az = Number(inspectorEl.querySelector('[data-bind="site-orb-az"]')?.value || 0) * RAD;
        const el = Number(inspectorEl.querySelector('[data-bind="site-orb-el"]')?.value || 0) * RAD;
        const cosEl = Math.cos(el);
        site.anchor.offsetDir = [Math.cos(az) * cosEl, Math.sin(el), Math.sin(az) * cosEl];
        if (valEl) valEl.textContent = `${e.target.value}°`;
        notifyChange('site', { rebuild3D: true });
      } else if (bind === 'site-amb-ast' || bind === 'site-amb-deb') {
        site.ambient = site.ambient || {};
        const v = Number(e.target.value);
        if (bind === 'site-amb-ast') site.ambient.asteroidDensity = v;
        else site.ambient.debrisDensity = v;
        if (valEl) valEl.textContent = `${Math.round(v * 100)}%`;
        notifyChange('site');
      }
      return;
    }

    const entity = getSelectedSiteEntity(site);
    if (!entity) return;
    const pos = entity.pos || entity.center;
    let needsRebuild3D = false;

    if (bind === 'ent-x') pos[0] = Number(e.target.value) || 0;
    else if (bind === 'ent-y') {
      pos[1] = Number(e.target.value) || 0;
      const sl = inspectorEl.querySelector('[data-bind="ent-y-slider"]');
      if (sl) sl.value = String(clamp(Math.round(pos[1]), -600, 600));
      const vl = inspectorEl.querySelector('[data-val="ent-y-slider"]');
      if (vl) vl.textContent = `${Math.round(pos[1])}u`;
    } else if (bind === 'ent-y-slider') {
      pos[1] = Number(e.target.value) || 0;
      const inp = inspectorEl.querySelector('[data-bind="ent-y"]');
      if (inp) inp.value = String(Math.round(pos[1]));
      if (valEl) valEl.textContent = `${Math.round(pos[1])}u`;
    } else if (bind === 'ent-z') pos[2] = Number(e.target.value) || 0;
    else if (bind === 'ent-yaw') {
      const r = Number(e.target.value) * RAD;
      if (selection.kind === 'arrival') entity.yaw = r;
      else {
        entity.rot = entity.rot || [0, 0, 0];
        entity.rot[1] = r;
      }
      if (valEl) valEl.textContent = `${e.target.value}°`;
    } else if (bind === 'ent-pitch') {
      entity.rot = entity.rot || [0, 0, 0];
      entity.rot[0] = Number(e.target.value) * RAD;
      if (valEl) valEl.textContent = `${e.target.value}°`;
    } else if (bind === 'ent-roll') {
      entity.rot = entity.rot || [0, 0, 0];
      entity.rot[2] = Number(e.target.value) * RAD;
      if (valEl) valEl.textContent = `${e.target.value}°`;
    } else if (bind === 'ent-scale') {
      const s = Number(e.target.value);
      entity.scale = s;
      if (valEl) valEl.textContent = selection.kind === 'derelict' ? s.toFixed(2) : String(s);
    } else if (bind === 'ent-sx' || bind === 'ent-sy' || bind === 'ent-sz') {
      if (!Array.isArray(entity.scale)) entity.scale = [entity.scale ?? 42, entity.scale ?? 42, entity.scale ?? 42];
      const v = Math.max(4, Number(e.target.value) || 40);
      if (bind === 'ent-sx') entity.scale[0] = v;
      if (bind === 'ent-sy') entity.scale[1] = v;
      if (bind === 'ent-sz') entity.scale[2] = v;
    } else if (bind === 'ent-gate-r') {
      entity.r = Number(e.target.value);
      if (valEl) valEl.textContent = `${entity.r}u`;
    } else if (bind === 'ent-name') {
      entity.name = e.target.value;
      needsRebuild3D = true;
    } else if (bind === 'ent-subtitle') entity.subtitle = e.target.value;
    else if (bind === 'ent-color') {
      entity.color = e.target.value;
      needsRebuild3D = true;
    } else if (bind === 'ent-maxrange') entity.maxRange = Math.max(200, Number(e.target.value) || 2800);
    else if (bind === 'cloud-hx' || bind === 'cloud-hy' || bind === 'cloud-hz') {
      entity.halfSize = entity.halfSize || [3000, 1200, 2600];
      const v = Math.max(300, Number(e.target.value) || 1200);
      if (bind === 'cloud-hx') entity.halfSize[0] = v;
      if (bind === 'cloud-hy') entity.halfSize[1] = v;
      if (bind === 'cloud-hz') entity.halfSize[2] = v;
    } else if (bind === 'cloud-scale') {
      entity.scale = Number(e.target.value);
      if (valEl) valEl.textContent = String(entity.scale);
    } else if (bind === 'cloud-deck') {
      entity.deckOffset = Number(e.target.value);
      if (valEl) valEl.textContent = String(entity.deckOffset);
    }

    notifyChange(selection.kind === 'cloud' ? 'site' : 'object', { rebuild3D: needsRebuild3D });
  });

  inspectorEl.addEventListener('change', (e) => {
    const bind = e.target.dataset.bind;
    if (!bind) return;
    const map = getMap?.();
    if (!map) return;

    if (bind === 'sun-eclipsed') {
      map.sky.eclipsed = e.target.checked;
      notifyChange('sun');
      return;
    }

    const sites = map.sites;
    const site =
      viewMode === 'system' && selection?.kind === 'site'
        ? sites.find((s) => s.id === selection.id)
        : getActiveSite(map);
    if (!site) return;

    if (bind === 'site-next') {
      site.nextSiteId = e.target.value || null;
      notifyChange('site');
      return;
    }
    if (bind === 'site-anchor-type') {
      if (e.target.value === 'celestial') {
        const firstCel = map.celestials?.[0]?.id || '';
        site.anchor = { type: 'celestial', celestialId: firstCel, offsetDir: [0, 0.15, 0.98], altitudeKm: 2000 };
      } else {
        site.anchor = { type: 'origin' };
      }
      renderInspector();
      notifyChange('site', { rebuild3D: true });
      return;
    }
    if (bind === 'site-anchor-cel') {
      site.anchor.celestialId = e.target.value;
      notifyChange('site', { rebuild3D: true });
      return;
    }

    const entity = getSelectedSiteEntity(site);
    if (!entity) return;
    if (bind === 'ent-debris-id') entity.id = e.target.value;
    else if (bind === 'ent-ast-variant') entity.variant = Number(e.target.value) || 0;
    else if (bind === 'ent-static') entity.static = e.target.checked;
    else if (bind === 'ent-beacon-kind') {
      entity.kind = e.target.value === 'warp' ? 'warp' : 'objective';
      if (entity.kind === 'warp' && !entity.color) entity.color = '#6ce4ff';
      renderInspector();
    } else if (bind === 'ent-beacon-enabled') {
      entity.enabled = e.target.checked;
      renderInspector();
    }
    notifyChange('site', { rebuild3D: true });
  });

  // ======================== SPAWN / DUPLICATE / DELETE / SNAP ========================
  function spawnAssetAt(payload, pos = [0, 0, -180]) {
    const map = getMap?.();
    if (!map) return;
    const site = getActiveSite(map);
    if (!site) return;

    const kind = payload.kind;
    const resolvedKind = kind === 'warpBeacon' ? 'beacon' : kind;
    const coll = SITE_ENTITY_COLLECTIONS[resolvedKind];
    if (!coll) return;
    site[coll] = site[coll] || [];

    const x = Math.round(pos[0] || 0);
    const y = Math.round(pos[1] || 0);
    const z = Math.round(pos[2] || 0);

    let item;
    if (kind === 'debris') {
      item = {
        id: payload.debrisId || 'parabolic-relay-dish',
        pos: [x, y, z],
        rot: [0.15, 0.35, -0.1],
        scale: 20,
        spin: [0.01, 0.015, 0]
      };
    } else if (kind === 'asteroid') {
      const variant = payload.variant ?? 0;
      const defaultScale = variant === 2 ? [64, 34, 52] : variant === 1 ? [54, 48, 50] : [48, 52, 44];
      item = { variant, pos: [x, y, z], rot: [0.25, 0.65, 0.15], scale: defaultScale, spin: [0.003, 0.005, 0] };
    } else if (kind === 'gate') {
      item = {
        name: `Relay Ring ${site[coll].length + 1}`,
        subtitle: 'Dead Transit Gate',
        pos: [x, y, z],
        rot: [0, 0, 0],
        r: 48,
        static: true
      };
    } else if (kind === 'derelict') {
      item = {
        name: `Derelict Hulk ${site[coll].length + 1}`,
        subtitle: 'Shattered Outpost',
        pos: [x, y, z],
        rot: [0.15, 0.35, 0],
        scale: 1.05
      };
    } else if (kind === 'warpBeacon') {
      item = {
        id: `warp-${Date.now().toString(36)}`,
        name: site.name || 'Warp Beacon',
        subtitle: 'Warp Beacon',
        kind: 'warp',
        enabled: true,
        pos: [x, y + 12, z],
        color: '#6ce4ff'
      };
    } else if (kind === 'beacon') {
      item = {
        id: `beacon-${Date.now().toString(36)}`,
        name: 'Signal Beacon',
        subtitle: 'Story Objective',
        kind: 'objective',
        pos: [x, y + 12, z],
        color: '#f6c15c',
        maxRange: 3000
      };
    } else if (kind === 'cloud') {
      item = {
        technique: 'cloudflight',
        seed: 55 + site[coll].length * 13,
        center: [x, y - 120, z],
        halfSize: [2400, 1100, 2200],
        scale: 48,
        deckOffset: 240,
        yaw: 0,
        moodY: 0.08,
        colorShift: 0.04,
        light: { position: [500, 620, -2400], corona: 0.85, flare: 0.55 },
        shipTint: '#9c6d88'
      };
    }

    site[coll].push(item);
    selection = { kind: resolvedKind, index: site[coll].length - 1 };
    renderInspector();
    notifyChange('site', { rebuild3D: true });
    setStatus(`Placed ${payload.debrisId || kind} at (${x}, ${y}, ${z})`);
  }

  function addNewSite() {
    const map = getMap?.();
    if (!map) return;
    const sites = map.sites;
    const beat = sites.length + 1;
    const host = map.celestials?.[Math.min(beat - 1, (map.celestials?.length || 1) - 1)];
    const id = `site-beat-${beat}-${Date.now().toString(36).slice(-3)}`;
    const newSite = {
      id,
      beat,
      name: `Site 0${beat}`,
      subtitle: 'Uncharted Encounter',
      role: 'exploration',
      storyNote: 'Describe what the player discovers when they arrive here...',
      nextSiteId: null,
      anchor: host
        ? { type: 'celestial', celestialId: host.id, offsetDir: [0.5, 0.15, -0.85], altitudeKm: 2500 }
        : { type: 'origin' },
      arrival: { pos: [0, 8, 180], yaw: 0, pitch: 0 },
      radius: 1200,
      ambient: { asteroidDensity: 0.25, debrisDensity: 0.25 },
      gates: [],
      derelicts: [],
      heroDebris: [],
      heroAsteroids: [],
      beacons: [
        {
          id: `warp-${id}`,
          name: `Site 0${beat}`,
          subtitle: 'Warp Beacon',
          kind: 'warp',
          enabled: true,
          pos: [0, 12, 180],
          color: '#6ce4ff'
        }
      ],
      volumetricClouds: []
    };
    const prev = sites[sites.length - 1];
    if (prev && !prev.nextSiteId) prev.nextSiteId = id;
    sites.push(newSite);
    renderTabs();
    switchToSite(id);
    notifyChange('site', { rebuild3D: true });
    setStatus(`Created Beat ${beat}`);
  }

  function snapSelectedToShip() {
    const map = getMap?.();
    const shipPose = getShipMapPose();
    if (!map || !shipPose || !selection) return;
    const site = getActiveSite(map);
    const entity = getSelectedSiteEntity(site);
    if (!entity) return;

    const resolved = resolveMapAnchors(map);
    const anchor = resolveSiteWorldAnchor(site, resolved.celestialsById);
    const lx = Math.round(shipPose.pos[0] - anchor[0]);
    const ly = Math.round(shipPose.pos[1] - anchor[1]);
    const lz = Math.round(shipPose.pos[2] - anchor[2]);
    if (entity.pos) {
      entity.pos[0] = lx;
      entity.pos[1] = ly;
      entity.pos[2] = lz;
    } else if (entity.center) {
      entity.center[0] = lx;
      entity.center[1] = ly;
      entity.center[2] = lz;
    }
    renderInspector();
    notifyChange(selection.kind === 'cloud' ? 'site' : 'object');
    setStatus(`Moved to ship (${lx}, ${ly}, ${lz})`);
  }

  function duplicateSelected() {
    const map = getMap?.();
    if (!map || !selection || selection.kind === 'arrival') return;
    const site = getActiveSite(map);
    const coll = SITE_ENTITY_COLLECTIONS[selection.kind];
    if (!site || !coll || !Array.isArray(site[coll])) return;
    const src = site[coll][selection.index];
    if (!src) return;
    const copy = structuredClone(src);
    if (copy.pos) {
      copy.pos[0] += 45;
      copy.pos[2] -= 45;
    } else if (copy.center) {
      copy.center[0] += 300;
    }
    if (copy.id && selection.kind === 'beacon') copy.id = `${copy.id}-2`;
    site[coll].push(copy);
    selection = { kind: selection.kind, index: site[coll].length - 1 };
    renderInspector();
    notifyChange('site', { rebuild3D: true });
    setStatus('Duplicated object');
  }

  function deleteSelected() {
    const map = getMap?.();
    if (!map || !selection || selection.kind === 'arrival') return;
    const site = getActiveSite(map);
    const coll = SITE_ENTITY_COLLECTIONS[selection.kind];
    if (!site || !coll || !Array.isArray(site[coll])) return;
    site[coll].splice(selection.index, 1);
    selection = null;
    renderInspector();
    notifyChange('site', { rebuild3D: true });
    setStatus('Deleted object');
  }

  // ======================== SAVE & COPY JSON ========================
  async function copyMapJson() {
    const map = getMap?.();
    if (!map) return;
    const text = JSON.stringify(serializeMapData(map), null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Copied map JSON to clipboard');
    } catch {
      setStatus('Clipboard blocked — check console', true);
      console.log(text);
    }
  }

  async function saveMapToDisk() {
    const map = getMap?.();
    if (!map) return;
    const revision = unsaved.get(map);
    const serialized = serializeMapData(map);
    try {
      const res = await fetch('/__drift/save-map', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: map.id, data: serialized })
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setStatus(json.error || 'Save failed', true);
        return;
      }
      if (unsaved.get(map) === revision) unsaved.delete(map);
      if (map !== getMap()) return;
      dirtyDotEl.classList.toggle('is-dirty', unsaved.has(map));
      setStatus(`Saved ${json.path}`);
    } catch (err) {
      setStatus(`Save error: ${err.message}`, true);
    }
  }

  // ======================== POINTER EVENTS: 2D SYSTEM MAP CANVAS ========================
  function findHit(mx, my) {
    for (let i = hitItems.length - 1; i >= 0; i--) {
      const it = hitItems[i];
      if (Math.hypot(mx - it.x, my - it.y) <= it.r) return it;
    }
    return null;
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (viewMode !== 'system' || e.button !== 0) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const hit = findHit(mx, my);

    if (hit) {
      selection = { kind: hit.kind, id: hit.id };
      renderInspector();
      dragState = { type: 'item', hit, startX: mx, startY: my, moved: false };
      canvas.classList.add('is-dragging');
      canvas.setPointerCapture(e.pointerId);
      drawSystem();
    } else {
      selection = null;
      renderInspector();
      dragState = { type: 'pan', startX: mx, startY: my, origPanX: sysView.panX, origPanY: sysView.panY };
      canvas.classList.add('is-dragging');
      canvas.setPointerCapture(e.pointerId);
      drawSystem();
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (viewMode !== 'system') return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const w = rect.width;
    const h = rect.height;
    const map = getMap?.();

    const cx = w * 0.5 + sysView.panX;
    const cy = h * 0.5 + sysView.panY;
    const r = Math.hypot(mx - cx, my - cy);
    const d = sysPxToDist(r, getSysRadiusPx(w, h));
    coordPillEl.textContent = `RANGE ${formatDistance(d)}`;

    if (!dragState) {
      canvas.classList.toggle('is-hovering', Boolean(findHit(mx, my)));
      return;
    }

    if (dragState.type === 'pan') {
      sysView.panX = dragState.origPanX + (mx - dragState.startX);
      sysView.panY = dragState.origPanY + (my - dragState.startY);
      drawSystem();
      return;
    }

    if (!map) return;
    if (Math.hypot(mx - dragState.startX, my - dragState.startY) > 3) dragState.moved = true;
    if (!dragState.moved) return;

    const hit = dragState.hit;
    const maxR = getSysRadiusPx(w, h);
    if (hit.kind === 'sun') {
      const ang = Math.atan2(my - cy, mx - cx);
      const prev = normalize3(map.sky?.sunDir || [-0.58, 0.24, -0.78]);
      const horiz = Math.sqrt(Math.max(0.05, 1 - prev[1] * prev[1]));
      map.sky.sunDir = [Math.cos(ang) * horiz, prev[1], Math.sin(ang) * horiz];
      renderInspector();
      notifyChange('sun', { drag: dragState });
    } else if (hit.kind === 'celestial') {
      const cel = (map.celestials || []).find((c) => c.id === hit.id);
      if (cel) {
        const ang = Math.atan2(my - cy, mx - cx);
        const dist = sysPxToDist(Math.hypot(mx - cx, my - cy), maxR);
        const prev = normalize3(cel.direction || [0, 0, -1]);
        const horiz = Math.sqrt(Math.max(0.05, 1 - prev[1] * prev[1]));
        cel.direction = [Math.cos(ang) * horiz, prev[1], Math.sin(ang) * horiz];
        cel.distance = Math.max((cel.radius || km(1000)) * 1.15, dist);
        renderInspector();
        notifyChange('celestials', { drag: dragState });
      }
    } else if (hit.kind === 'site') {
      const site = map.sites.find((s) => s.id === hit.id);
      if (site?.anchor?.type === 'celestial') {
        const resolved = resolveMapAnchors(map);
        const cel = resolved.celestialsById.get(site.anchor.celestialId);
        if (cel) {
          const celPt = sysWorldToScreen(resolveCelestialWorldPos(cel), w, h);
          const ang = Math.atan2(my - celPt.y, mx - celPt.x);
          const prev = normalize3(site.anchor.offsetDir || [0, 0.15, 0.98]);
          const horiz = Math.sqrt(Math.max(0.05, 1 - prev[1] * prev[1]));
          site.anchor.offsetDir = [Math.cos(ang) * horiz, prev[1], Math.sin(ang) * horiz];
          renderInspector();
          notifyChange('site', { drag: dragState });
        }
      }
    }
  });

  function finishDrag() {
    const change = dragState?.change;
    dragState = null;
    canvas.classList.remove('is-dragging');
    if (change && change.map === getMap?.()) {
      queueMapSync(change.kind);
    }
  }

  canvas.addEventListener('lostpointercapture', finishDrag);

  canvas.addEventListener('dblclick', (e) => {
    if (viewMode !== 'system') return;
    const rect = canvas.getBoundingClientRect();
    const hit = findHit(e.clientX - rect.left, e.clientY - rect.top);
    if (hit?.kind === 'site') {
      switchToSite(hit.id);
    } else if (!hit) {
      fitCurrentView();
    }
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      if (viewMode !== 'system') return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
      sysView.zoom = clamp(sysView.zoom * factor, 0.45, 3.2);
      drawSystem();
    },
    { passive: false }
  );

  // ======================== CLICK DELEGATION ========================
  rootEl.addEventListener('click', (e) => {
    const tabBtn = e.target.closest('[data-le-tab]');
    if (tabBtn) {
      const t = tabBtn.dataset.leTab;
      if (t === 'system') switchToSystem();
      else if (t === 'site') switchToSite(tabBtn.dataset.siteId);
      else if (t === 'new-site') addNewSite();
      return;
    }

    const openSiteBtn = e.target.closest('[data-le-open-site]');
    if (openSiteBtn) {
      e.stopPropagation();
      switchToSite(openSiteBtn.dataset.leOpenSite);
      return;
    }

    const pickSiteCard = e.target.closest('[data-le-pick-site]');
    if (pickSiteCard) {
      selection = { kind: 'site', id: pickSiteCard.dataset.lePickSite };
      renderInspector();
      drawSystem();
      return;
    }

    const outlinerBtn = e.target.closest('[data-le-outliner-kind]');
    if (outlinerBtn && viewMode === 'site') {
      const kind = outlinerBtn.dataset.leOutlinerKind;
      const idxRaw = outlinerBtn.dataset.leOutlinerIdx;
      selection = idxRaw !== undefined ? { kind, index: Number(idxRaw) } : { kind };
      viewport3d?.applySelection(selection);
      viewport3d?.focusSelected();
      renderInspector();
      return;
    }

    const gizmoBtn = e.target.closest('[data-le-gizmo]');
    if (gizmoBtn && viewport3d) {
      viewport3d.setGizmoMode(gizmoBtn.dataset.leGizmo);
      return;
    }

    const camBtn = e.target.closest('[data-le-cam]');
    if (camBtn && viewport3d) {
      viewport3d.setCameraPreset(camBtn.dataset.leCam);
      return;
    }

    const actBtn = e.target.closest('[data-le-action]');
    if (!actBtn) return;

    const act = actBtn.dataset.leAction;
    if (act === 'close') close();
    else if (act === 'peek') {
      peek = !peek;
      rootEl.classList.toggle('is-peek', peek);
      peekBtn.classList.toggle('is-active', peek);
      viewport3d?.setPeeking(peek);
      if (peek) flushMapSync();
    } else if (act === 'fit') fitCurrentView();
    else if (act === 'toggle-space') viewport3d?.toggleGizmoSpace();
    else if (act === 'toggle-snap') {
      if (viewport3d) viewport3d.setSnapEnabled(!viewport3d.getState().snapEnabled);
    } else if (act === 'speed-up') viewport3d?.adjustFlySpeed(1.3);
    else if (act === 'speed-down') viewport3d?.adjustFlySpeed(1 / 1.3);
    else if (act === 'toggle-grid') {
      show3DGrid = !show3DGrid;
      gridBtnEl.classList.toggle('is-active', show3DGrid);
      viewport3d?.setShowGrid(show3DGrid);
    } else if (act === 'toggle-labels') {
      show3DLabels = !show3DLabels;
      labelsBtnEl.classList.toggle('is-active', show3DLabels);
      viewport3d?.setShowLabels(show3DLabels);
    } else if (act === 'copy') copyMapJson();
    else if (act === 'save') saveMapToDisk();
    else if (act === 'new-site') addNewSite();
    else if (act === 'deselect') {
      selection = null;
      viewport3d?.applySelection(null);
      renderInspector();
      drawSystem();
    } else if (act === 'focus-sel') {
      viewport3d?.focusSelected();
    } else if (act === 'snap-ship') snapSelectedToShip();
    else if (act === 'duplicate') duplicateSelected();
    else if (act === 'delete') deleteSelected();
    else if (act === 'play') {
      const map = getMap?.();
      if (!map) return;
      const sites = map.sites;
      let targetSite = null;
      if (viewMode === 'site') targetSite = getActiveSite(map);
      else if (selection?.kind === 'site') targetSite = sites.find((s) => s.id === selection.id);
      else targetSite = sites[0];

      // Close editor cleanly (flushes edits to map) then launch/warp full-rendered gameplay at this site
      close();
      if (targetSite) {
        if (onPlaySite) onPlaySite(targetSite);
        else onTeleportToSite?.(targetSite);
      }
    }
  });

  window.addEventListener('resize', () => {
    if (!open) return;
    resizeCanvases();
    drawSystem();
  });

  function show(initialSiteId = null) {
    open = true;
    rootEl.classList.add('is-open');
    const map = getMap?.();
    dirtyDotEl.classList.toggle('is-dirty', Boolean(map && unsaved.has(map)));

    if (initialSiteId) {
      switchToSite(initialSiteId);
    } else if (viewMode === 'site' && map && map.sites.some((s) => s.id === activeSiteId)) {
      switchToSite(activeSiteId);
    } else {
      switchToSystem();
    }

    requestAnimationFrame(() => {
      resizeCanvases();
      if (viewMode === 'system') drawSystem();
    });
  }

  function close() {
    if (!open) return;
    finishDrag();
    flushMapSync();
    open = false;
    viewport3d?.setActive(false);
    rootEl.classList.remove('is-open');
    onClose?.();
  }

  function syncForMapChange() {
    finishDrag();
    pendingSync = null;
    dirtyDotEl.classList.toggle('is-dirty', Boolean(getMap?.() && unsaved.has(getMap())));
    selection = null;
    activeSiteId = null;
    if (open) {
      switchToSystem();
    }
  }

  return {
    open: show,
    close,
    toggle: () => (open ? close() : show()),
    isOpen: () => open,
    isPeeking: () => peek,
    getViewMode: () => viewMode,
    getViewport3DState: () => viewport3d?.getState() || null,
    syncForMapChange,
    redraw: () => {
      if (viewMode === 'system') drawSystem();
      else if (viewport3d && getMap?.()) {
        const map = getMap();
        const site = getActiveSite(map);
        viewport3d.syncScene(map, site, selection, getShipLocalPoseForSite(map, site));
      }
    },
    dispose: () => {
      viewport3d?.dispose();
      palette.dispose();
      rootEl.remove();
    }
  };
}
