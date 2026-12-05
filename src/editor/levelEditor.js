import './levelEditor.css';
import {
  resolveMapAnchors,
  resolveCelestialWorldPos,
  resolveSiteWorldAnchor,
  serializeMapData,
  estimateHyperspeedSeconds
} from '../config/mapSchema.js';
import { km, au, UNITS_PER_KM, UNITS_PER_AU, formatDistance } from '../config/units.js';
import { DEBRIS_CATALOG } from '../world/debrisCatalog.js';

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

const ENTITY_COLORS = {
  arrival: '#8cf4ff',
  beacon: '#ffd266',
  gate: '#54bcd1',
  derelict: '#e89b5a',
  debris: '#a7b8c6',
  asteroid: '#9b8170',
  cloud: '#e57ab0'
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

function shortDebrisLabel(id) {
  if (!id) return 'debris';
  return id
    .split('-')
    .slice(0, 2)
    .join(' ');
}

/**
 * Creates the self-contained 2D Top-Down Level Editor overlay (System Map + Site Blueprint).
 */
export function createLevelEditor({
  getMap,
  getEnvironment,
  getShipPose,
  onMapChange,
  onTeleportToSite,
  onClose
} = {}) {
  const rootEl = document.createElement('div');
  rootEl.className = 'le-root';
  rootEl.setAttribute('role', 'dialog');
  rootEl.setAttribute('aria-modal', 'true');
  rootEl.setAttribute('aria-label', '2D Level Editor');

  rootEl.innerHTML = `
    <header class="le-topbar">
      <div class="le-topbar-left">
        <div class="le-brand">
          <span class="le-brand-tag">CARTOGRAPHY</span>
          <span class="le-map-title" data-le-map-title>AURELIA ORBIT</span>
          <span class="le-dirty-dot" data-le-dirty title="Unsaved changes"></span>
        </div>
        <div class="le-tabs" data-le-tabs></div>
      </div>
      <div class="le-topbar-right">
        <button class="le-btn" type="button" data-le-action="peek" title="Fade overlay to inspect live 3D scene behind editor">Peek 3D</button>
        <button class="le-btn is-primary" type="button" data-le-action="warp" title="Instantly teleport your ship to the active site">Warp Here</button>
        <button class="le-btn" type="button" data-le-action="copy" title="Copy clean map JSON to clipboard">Copy JSON</button>
        ${import.meta.env.DEV ? '<button class="le-btn is-primary" type="button" data-le-action="save" title="Write map JSON directly to src/config/maps/">Save</button>' : ''}
        <button class="le-btn" type="button" data-le-action="close" title="Close Level Editor (M)">Close · M</button>
      </div>
    </header>

    <div class="le-body">
      <div class="le-stage">
        <div class="le-canvas-wrap" data-le-canvas-wrap>
          <canvas class="le-canvas" data-le-canvas></canvas>
          <div class="le-stage-overlay-tl" data-le-stage-controls>
            <div class="le-add-wrap" data-le-add-wrap>
              <button class="le-btn is-primary le-btn-sm" type="button" data-le-action="toggle-add">+ Add Object ▾</button>
              <div class="le-add-menu" data-le-add-menu>
                <button class="le-add-item" type="button" data-le-add="debris"><span>Hero Debris</span><span class="le-add-swatch" style="background:${ENTITY_COLORS.debris}"></span></button>
                <button class="le-add-item" type="button" data-le-add="asteroid"><span>Hero Asteroid</span><span class="le-add-swatch" style="background:${ENTITY_COLORS.asteroid}"></span></button>
                <button class="le-add-item" type="button" data-le-add="gate"><span>Dead Ring Gate</span><span class="le-add-swatch" style="background:${ENTITY_COLORS.gate}"></span></button>
                <button class="le-add-item" type="button" data-le-add="derelict"><span>Derelict Station</span><span class="le-add-swatch" style="background:${ENTITY_COLORS.derelict}"></span></button>
                <button class="le-add-item" type="button" data-le-add="warpBeacon"><span>Warp Beacon</span><span class="le-add-swatch" style="background:#6ce4ff"></span></button>
                <button class="le-add-item" type="button" data-le-add="beacon"><span>Story Beacon</span><span class="le-add-swatch" style="background:${ENTITY_COLORS.beacon}"></span></button>
                <button class="le-add-item" type="button" data-le-add="cloud"><span>Volumetric Cloud</span><span class="le-add-swatch" style="background:${ENTITY_COLORS.cloud}"></span></button>
              </div>
            </div>
            <button class="le-btn le-btn-sm" type="button" data-le-action="fit" title="Center & fit view">Fit View</button>
            <span class="le-pill" data-le-coord-pill>XZ 0, 0</span>
          </div>
          <div class="le-stage-overlay-bl">
            <span class="le-hint" data-le-hint>Drag items to move · Drag empty space to pan · Scroll to zoom · Double-click site pin to edit</span>
          </div>
        </div>
        <div class="le-elev-strip" data-le-elev-strip>
          <canvas class="le-elev-canvas" data-le-elev-canvas></canvas>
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

  const mapTitleEl = rootEl.querySelector('[data-le-map-title]');
  const dirtyDotEl = rootEl.querySelector('[data-le-dirty]');
  const tabsEl = rootEl.querySelector('[data-le-tabs]');
  const canvasWrapEl = rootEl.querySelector('[data-le-canvas-wrap]');
  const canvas = rootEl.querySelector('[data-le-canvas]');
  const ctx = canvas.getContext('2d');
  const elevStripEl = rootEl.querySelector('[data-le-elev-strip]');
  const elevCanvas = rootEl.querySelector('[data-le-elev-canvas]');
  const elevCtx = elevCanvas.getContext('2d');
  const inspectorEl = rootEl.querySelector('[data-le-inspector]');
  const coordPillEl = rootEl.querySelector('[data-le-coord-pill]');
  const hintEl = rootEl.querySelector('[data-le-hint]');
  const addWrapEl = rootEl.querySelector('[data-le-add-wrap]');
  const addMenuEl = rootEl.querySelector('[data-le-add-menu]');
  const modeLabelEl = rootEl.querySelector('[data-le-mode-label]');
  const statusEl = rootEl.querySelector('[data-le-status]');
  const peekBtn = rootEl.querySelector('[data-le-action="peek"]');

  let open = false;
  let peek = false;
  const unsaved = new WeakMap();
  let viewMode = 'system'; // 'system' | 'site'
  let activeSiteId = null;
  let selection = null; // { kind: 'sun' | 'celestial' | 'site' | 'arrival' | 'gate' | 'derelict' | 'debris' | 'asteroid' | 'beacon' | 'cloud', id?, index? }
  let statusTimer = null;

  // 2D camera state for each mode
  const sysView = { panX: 0, panY: 0, zoom: 1.0 };
  const siteView = { cx: 0, cz: -260, pxPerUnit: 0.72 };

  // Hitboxes computed on each draw frame for crisp selection/dragging
  let hitItems = [];
  let elevHitItems = [];
  let dragState = null;
  let elevDragState = null;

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
    unsaved.set(getMap(), Symbol());
    dirtyDotEl.classList.add('is-dirty');
  }

  function getActiveSite(map) {
    const sites = map.sites;
    if (!sites.length) return null;
    const found = sites.find((s) => s.id === activeSiteId);
    if (found) return found;
    activeSiteId = sites[0].id;
    return sites[0];
  }

  /** Ship pose converted into true float64 Map Coordinates (accounting for floating origin!). */
  function getShipMapPose() {
    const pose = getShipPose?.();
    const env = getEnvironment?.();
    if (!pose) return null;
    const off = env?.worldOriginOffset;
    const ox = off ? off.x : 0;
    const oy = off ? off.y : 0;
    const oz = off ? off.z : 0;
    return {
      pos: [pose.position.x - ox, pose.position.y - oy, pose.position.z - oz],
      forward: pose.forward ? [pose.forward.x, pose.forward.y, pose.forward.z] : [0, 0, -1]
    };
  }

  // ======================== COORDINATE TRANSFORMS ========================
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
    const angle = Math.atan2(worldPos[2], worldPos[0]); // +X right, +Z down, -Z up (North)
    const dirX = distXZ > 1e-4 ? Math.cos(angle) : 0;
    const dirY = distXZ > 1e-4 ? Math.sin(angle) : -1;
    return { x: cx + dirX * r, y: cy + dirY * r };
  }

  function siteWorldToScreen(x, z, w, h) {
    return {
      x: w * 0.5 + (x - siteView.cx) * siteView.pxPerUnit,
      y: h * 0.5 + (z - siteView.cz) * siteView.pxPerUnit
    };
  }

  function siteScreenToWorld(sx, sy, w, h) {
    return {
      x: siteView.cx + (sx - w * 0.5) / siteView.pxPerUnit,
      z: siteView.cz + (sy - h * 0.5) / siteView.pxPerUnit
    };
  }

  // ======================== FIT & VIEW SWITCHING ========================
  function fitCurrentView() {
    const map = getMap?.();
    if (!map) return;
    if (viewMode === 'system') {
      sysView.panX = 0;
      sysView.panY = 0;
      sysView.zoom = 1.0;
      draw();
      return;
    }

    const site = getActiveSite(map);
    if (!site) return;
    const pts = [];
    if (site.arrival?.pos) pts.push([site.arrival.pos[0], site.arrival.pos[2]]);
    for (const key of Object.values(SITE_ENTITY_COLLECTIONS)) {
      const list = site[key];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const p = item.pos || item.center;
        if (!p) continue;
        if (key === 'volumetricClouds' && item.halfSize) {
          pts.push([p[0] - item.halfSize[0] * 0.65, p[2] - item.halfSize[2] * 0.65]);
          pts.push([p[0] + item.halfSize[0] * 0.65, p[2] + item.halfSize[2] * 0.65]);
        } else {
          pts.push([p[0], p[2]]);
        }
      }
    }
    if (pts.length === 0) {
      siteView.cx = 0;
      siteView.cz = -220;
      siteView.pxPerUnit = 0.7;
      draw();
      return;
    }
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const spanX = Math.max(260, maxX - minX);
    const spanZ = Math.max(260, maxZ - minZ);
    const rect = canvasWrapEl.getBoundingClientRect();
    const w = Math.max(300, rect.width);
    const h = Math.max(200, rect.height);
    siteView.cx = (minX + maxX) * 0.5;
    siteView.cz = (minZ + maxZ) * 0.5;
    siteView.pxPerUnit = clamp(Math.min((w * 0.72) / spanX, (h * 0.72) / spanZ), 0.04, 3.5);
    draw();
  }

  function switchToSystem() {
    viewMode = 'system';
    selection = null;
    addWrapEl.style.display = 'none';
    elevStripEl.classList.remove('is-visible');
    modeLabelEl.textContent = 'SYSTEM MAP';
    hintEl.textContent = 'Drag Sun, Planets or Site pins · Double-click Site pin to open Blueprint · Scroll zoom';
    renderTabs();
    renderInspector();
    resizeCanvases();
    draw();
  }

  function switchToSite(siteId) {
    const map = getMap?.();
    if (!map) return;
    activeSiteId = siteId;
    viewMode = 'site';
    selection = null;
    addWrapEl.style.display = '';
    elevStripEl.classList.add('is-visible');
    const site = getActiveSite(map);
    modeLabelEl.textContent = `SITE // ${(site?.name || siteId).toUpperCase()}`;
    hintEl.textContent = 'Drag objects on XZ grid · Drag bottom strip for Y height · Scroll zoom · Click empty to edit Site Story';
    renderTabs();
    renderInspector();
    resizeCanvases();
    fitCurrentView();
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
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvasWrapEl.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    if (elevStripEl.classList.contains('is-visible')) {
      const er = elevStripEl.getBoundingClientRect();
      if (er.width > 0 && er.height > 0) {
        elevCanvas.width = Math.round(er.width * dpr);
        elevCanvas.height = Math.round(er.height * dpr);
        elevCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }
  }

  // ======================== DRAWING: SYSTEM VIEW ========================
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

    // Parallel light-direction guide lines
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

    // Outer compass ring for Sun direction
    ctx.beginPath();
    ctx.arc(cx, cy, sunDist, 0, TAU);
    ctx.strokeStyle = 'rgba(255, 224, 150, 0.18)';
    ctx.stroke();
    ctx.fillStyle = 'rgba(217, 209, 193, 0.38)';
    ctx.fillText('N (-Z)', cx - 16, cy - sunDist - 8);
    ctx.fillText('E (+X)', cx + sunDist + 8, cy + 3);
    ctx.restore();

    // 3. Origin crosshair (0, 0, 0)
    ctx.save();
    ctx.strokeStyle = 'rgba(140, 244, 255, 0.45)';
    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, TAU);
    ctx.stroke();
    ctx.restore();

    // 4. Compute screen positions of all celestials & sites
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

    // 5. Story Beat connection arcs (1 → 2 → 3) with estimated Hyperspeed travel times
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

      // Arrowhead near target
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

      // Travel time + distance pill at curve midpoint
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

    // 6. Planets & Moons (with live sunlit/shadow terminator!)
    for (const c of celScreen.values()) {
      const isSel = selection?.kind === 'celestial' && selection.id === c.spec.id;
      const baseCol = c.spec.bands?.light || c.spec.baseColor || c.spec.atmoColor || '#7ab4d8';
      const shadowCol = c.spec.shadowTint || '#0a1220';

      ctx.save();
      // Orbit ring for any sites anchored to this planet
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

      // Planetary rings
      if (c.spec.hasRings) {
        ctx.beginPath();
        ctx.ellipse(c.x, c.y, c.drawR * 1.9, c.drawR * 0.55, -0.35, 0, TAU);
        ctx.strokeStyle = c.spec.ringColor || 'rgba(220, 200, 150, 0.65)';
        ctx.lineWidth = 2.4;
        ctx.stroke();
      }

      // Sphere base (night side)
      ctx.beginPath();
      ctx.arc(c.x, c.y, c.drawR, 0, TAU);
      ctx.fillStyle = shadowCol;
      ctx.fill();

      // Sunlit hemisphere facing sunAngle
      ctx.beginPath();
      ctx.arc(c.x, c.y, c.drawR, sunAngle - Math.PI * 0.5, sunAngle + Math.PI * 0.5);
      ctx.closePath();
      ctx.fillStyle = baseCol;
      ctx.fill();

      // Atmosphere rim
      ctx.beginPath();
      ctx.arc(c.x, c.y, c.drawR, 0, TAU);
      ctx.strokeStyle = isSel ? '#ffffff' : c.spec.atmoColor || 'rgba(217, 209, 193, 0.5)';
      ctx.lineWidth = isSel ? 2.2 : 1.2;
      ctx.stroke();

      // Label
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

    // 7. Site Pins (numbered story beats)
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

    // 8. Draggable Sun Handle on outer compass ring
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

  // ======================== DRAWING: SITE BLUEPRINT VIEW ========================
  function pickGridStep(pxPerUnit) {
    const candidates = [25, 50, 100, 250, 500, 1000, 2500];
    for (const c of candidates) {
      if (c * pxPerUnit >= 52) return c;
    }
    return 2500;
  }

  function drawSiteView(map, w, h) {
    hitItems = [];
    const site = getActiveSite(map);
    if (!site) return;

    const resolved = resolveMapAnchors(map);
    const siteAnchor = resolveSiteWorldAnchor(site, resolved.celestialsById);
    const sunDir = normalize3(map.sky?.sunDir || [-0.58, 0.24, -0.78]);

    // 1. Linear XZ grid
    const step = pickGridStep(siteView.pxPerUnit);
    const topLeft = siteScreenToWorld(0, 0, w, h);
    const botRight = siteScreenToWorld(w, h, w, h);
    const xStart = Math.floor(topLeft.x / step) * step;
    const zStart = Math.floor(topLeft.z / step) * step;

    ctx.save();
    ctx.lineWidth = 1;
    for (let x = xStart; x <= botRight.x; x += step) {
      const sx = siteWorldToScreen(x, 0, w, h).x;
      ctx.strokeStyle = x === 0 ? 'rgba(201, 163, 95, 0.26)' : 'rgba(217, 209, 193, 0.08)';
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h);
      ctx.stroke();
    }
    for (let z = zStart; z <= botRight.z; z += step) {
      const sy = siteWorldToScreen(0, z, w, h).y;
      ctx.strokeStyle = z === 0 ? 'rgba(201, 163, 95, 0.26)' : 'rgba(217, 209, 193, 0.08)';
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(w, sy);
      ctx.stroke();
    }

    // Site boundary radius circle
    const originPt = siteWorldToScreen(0, 0, w, h);
    const radPx = (site.radius ?? 1000) * siteView.pxPerUnit;
    ctx.beginPath();
    ctx.arc(originPt.x, originPt.y, radPx, 0, TAU);
    ctx.strokeStyle = 'rgba(201, 163, 95, 0.24)';
    ctx.setLineDash([6, 6]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Dynamic scale bar (top-right inside canvas)
    const barPx = step * siteView.pxPerUnit;
    const bx = w - 20 - barPx;
    const by = 22;
    ctx.strokeStyle = 'rgba(232, 224, 208, 0.65)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + barPx, by);
    ctx.moveTo(bx, by - 4);
    ctx.lineTo(bx, by + 4);
    ctx.moveTo(bx + barPx, by - 4);
    ctx.lineTo(bx + barPx, by + 4);
    ctx.stroke();
    ctx.font = '9.5px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(232, 224, 208, 0.78)';
    ctx.textAlign = 'center';
    ctx.fillText(`${formatDistance(step)} (${step}u)`, bx + barPx * 0.5, by + 14);
    ctx.textAlign = 'left';
    ctx.restore();

    // 2. Edge directional indicators (Sun + Host Planet)
    function drawEdgeCompass(dirXZ, label, color, slotY) {
      const ang = Math.atan2(dirXZ[1], dirXZ[0]);
      const cx = w - 58;
      const cy = slotY;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.beginPath();
      ctx.arc(0, 0, 15, 0, TAU);
      ctx.fillStyle = 'rgba(8, 12, 18, 0.85)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(217, 209, 193, 0.18)';
      ctx.stroke();
      ctx.rotate(ang);
      ctx.beginPath();
      ctx.moveTo(11, 0);
      ctx.lineTo(-6, -5);
      ctx.lineTo(-3, 0);
      ctx.lineTo(-6, 5);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.font = '8.5px "JetBrains Mono", monospace';
      ctx.fillStyle = color;
      ctx.textAlign = 'center';
      ctx.fillText(label, cx, cy + 25);
      ctx.restore();
    }

    drawEdgeCompass([sunDir[0], sunDir[2]], 'SUN', '#ffe192', 74);
    const hostCel =
      site.anchor?.type === 'celestial'
        ? resolved.celestialsById.get(site.anchor.celestialId)
        : resolved.celestials[0]?.spec;
    if (hostCel) {
      const cPos = resolveCelestialWorldPos(hostCel);
      const toPlanet = [cPos[0] - siteAnchor[0], cPos[2] - siteAnchor[2]];
      if (Math.hypot(toPlanet[0], toPlanet[1]) > 1) {
        drawEdgeCompass(toPlanet, (hostCel.name || 'PLANET').toUpperCase().slice(0, 10), '#7ac8e6', 124);
      }
    }

    // 3. Volumetric Cloud footprints (drawn first underneath solid objects)
    const clouds = site.volumetricClouds || [];
    clouds.forEach((v, idx) => {
      const c = v.center || [0, 0, 0];
      const hs = v.halfSize || [2000, 1000, 2000];
      const pt = siteWorldToScreen(c[0], c[2], w, h);
      const rw = hs[0] * 2 * siteView.pxPerUnit;
      const rh = hs[2] * 2 * siteView.pxPerUnit;
      const isSel = selection?.kind === 'cloud' && selection.index === idx;

      ctx.save();
      ctx.fillStyle = isSel ? 'rgba(229, 122, 176, 0.22)' : 'rgba(229, 122, 176, 0.11)';
      ctx.strokeStyle = isSel ? '#ffffff' : 'rgba(229, 122, 176, 0.65)';
      ctx.lineWidth = isSel ? 2 : 1.2;
      ctx.setLineDash([7, 5]);
      ctx.fillRect(pt.x - rw * 0.5, pt.y - rh * 0.5, rw, rh);
      ctx.strokeRect(pt.x - rw * 0.5, pt.y - rh * 0.5, rw, rh);
      ctx.setLineDash([]);

      // Center handle
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 7, 0, TAU);
      ctx.fillStyle = ENTITY_COLORS.cloud;
      ctx.fill();
      ctx.font = '9px "JetBrains Mono", monospace';
      ctx.fillStyle = '#f8c3df';
      ctx.fillText(`CLOUD (${v.technique || 'cloudflight'})`, pt.x + 11, pt.y + 3);
      ctx.restore();

      hitItems.push({ kind: 'cloud', index: idx, x: pt.x, y: pt.y, r: 16 });
    });

    // 4. Hero Asteroids (faceted rock polygons scaled to real XZ footprint)
    (site.heroAsteroids || []).forEach((a, idx) => {
      const pt = siteWorldToScreen(a.pos[0], a.pos[2], w, h);
      const sx = Array.isArray(a.scale) ? a.scale[0] : a.scale ?? 42;
      const sz = Array.isArray(a.scale) ? a.scale[2] : a.scale ?? 42;
      const rx = Math.max(7, sx * siteView.pxPerUnit);
      const rz = Math.max(7, sz * siteView.pxPerUnit);
      const isSel = selection?.kind === 'asteroid' && selection.index === idx;

      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(-(a.rot?.[1] ?? 0));
      ctx.beginPath();
      const sides = 7;
      for (let s = 0; s < sides; s++) {
        const ang = (s / sides) * TAU;
        const wob = 0.84 + ((idx * 3 + s * 5) % 4) * 0.08;
        const px = Math.cos(ang) * rx * wob;
        const py = Math.sin(ang) * rz * wob;
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = isSel ? 'rgba(175, 146, 128, 0.45)' : 'rgba(130, 108, 94, 0.28)';
      ctx.fill();
      ctx.strokeStyle = isSel ? '#ffffff' : ENTITY_COLORS.asteroid;
      ctx.lineWidth = isSel ? 2 : 1.3;
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.font = '8.5px "JetBrains Mono", monospace';
      ctx.fillStyle = isSel ? '#fff' : 'rgba(210, 190, 174, 0.72)';
      ctx.fillText(`AST-${idx + 1}`, pt.x + rx + 4, pt.y + 3);
      ctx.restore();

      hitItems.push({ kind: 'asteroid', index: idx, x: pt.x, y: pt.y, r: Math.max(13, Math.max(rx, rz)) });
    });

    // 5. Derelict Spinal Stations
    (site.derelicts || []).forEach((d, idx) => {
      const pt = siteWorldToScreen(d.pos[0], d.pos[2], w, h);
      const lenPx = Math.max(18, 95 * (d.scale ?? 1.1) * siteView.pxPerUnit);
      const widPx = Math.max(8, 28 * (d.scale ?? 1.1) * siteView.pxPerUnit);
      const isSel = selection?.kind === 'derelict' && selection.index === idx;

      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(-(d.rot?.[1] ?? 0));
      ctx.fillStyle = isSel ? 'rgba(232, 155, 90, 0.4)' : 'rgba(232, 155, 90, 0.22)';
      ctx.strokeStyle = isSel ? '#ffffff' : ENTITY_COLORS.derelict;
      ctx.lineWidth = isSel ? 2 : 1.5;
      ctx.fillRect(-widPx * 0.5, -lenPx * 0.5, widPx, lenPx);
      ctx.strokeRect(-widPx * 0.5, -lenPx * 0.5, widPx, lenPx);
      // Spine ribs
      ctx.beginPath();
      ctx.moveTo(0, -lenPx * 0.5);
      ctx.lineTo(0, lenPx * 0.5);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.font = '600 9px "JetBrains Mono", monospace';
      ctx.fillStyle = isSel ? '#fff' : '#f4ba86';
      ctx.fillText(d.name || `DERELICT ${idx + 1}`, pt.x + Math.max(14, widPx * 0.6), pt.y - 2);
      ctx.restore();

      hitItems.push({ kind: 'derelict', index: idx, x: pt.x, y: pt.y, r: Math.max(16, lenPx * 0.45) });
    });

    // 6. Dead Ring Gates
    (site.gates || []).forEach((g, idx) => {
      const pt = siteWorldToScreen(g.pos[0], g.pos[2], w, h);
      const rPx = Math.max(12, (g.r ?? 46) * siteView.pxPerUnit);
      const isSel = selection?.kind === 'gate' && selection.index === idx;

      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(-(g.rot?.[1] ?? 0));
      ctx.strokeStyle = isSel ? '#ffffff' : ENTITY_COLORS.gate;
      ctx.lineWidth = isSel ? 2.5 : 2;
      // Ring aperture bar seen from top-down + normal sightline arrow
      ctx.beginPath();
      ctx.moveTo(-rPx, 0);
      ctx.lineTo(rPx, 0);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, Math.min(rPx, 24), 0, TAU);
      ctx.strokeStyle = isSel ? 'rgba(255,255,255,0.65)' : 'rgba(84, 188, 209, 0.4)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      // Sightline direction tick (through the ring along local -Z)
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -Math.max(18, rPx * 0.85));
      ctx.strokeStyle = isSel ? '#ffffff' : '#8cf4ff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.font = '600 9px "JetBrains Mono", monospace';
      ctx.fillStyle = isSel ? '#fff' : '#8ee3f4';
      ctx.fillText(g.name || `RING GATE ${idx + 1}`, pt.x + rPx + 6, pt.y + 3);
      ctx.restore();

      hitItems.push({ kind: 'gate', index: idx, x: pt.x, y: pt.y, r: Math.max(15, rPx * 0.65) });
    });

    // 7. Hero Debris
    (site.heroDebris || []).forEach((hObj, idx) => {
      const pt = siteWorldToScreen(hObj.pos[0], hObj.pos[2], w, h);
      const s = Array.isArray(hObj.scale) ? Math.max(...hObj.scale) : hObj.scale ?? 18;
      const rad = clamp(s * siteView.pxPerUnit * 0.45, 5, 16);
      const isSel = selection?.kind === 'debris' && selection.index === idx;

      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(-(hObj.rot?.[1] ?? 0));
      ctx.beginPath();
      ctx.moveTo(0, -rad);
      ctx.lineTo(rad, 0);
      ctx.lineTo(0, rad);
      ctx.lineTo(-rad, 0);
      ctx.closePath();
      ctx.fillStyle = isSel ? 'rgba(180, 202, 220, 0.45)' : 'rgba(140, 162, 180, 0.22)';
      ctx.fill();
      ctx.strokeStyle = isSel ? '#ffffff' : ENTITY_COLORS.debris;
      ctx.lineWidth = isSel ? 2 : 1.2;
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.font = '8.5px "JetBrains Mono", monospace';
      ctx.fillStyle = isSel ? '#fff' : 'rgba(195, 210, 222, 0.72)';
      ctx.fillText(shortDebrisLabel(hObj.id), pt.x + rad + 5, pt.y + 3);
      ctx.restore();

      hitItems.push({ kind: 'debris', index: idx, x: pt.x, y: pt.y, r: Math.max(12, rad + 4) });
    });

    // 8. Objective / Story Beacons
    (site.beacons || []).forEach((b, idx) => {
      const pt = siteWorldToScreen(b.pos[0], b.pos[2], w, h);
      const isSel = selection?.kind === 'beacon' && selection.index === idx;
      const col = b.color || ENTITY_COLORS.beacon;

      ctx.save();
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 13, 0, TAU);
      ctx.fillStyle = 'rgba(255, 210, 102, 0.14)';
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(pt.x, pt.y - 8);
      ctx.lineTo(pt.x + 8, pt.y);
      ctx.lineTo(pt.x, pt.y + 8);
      ctx.lineTo(pt.x - 8, pt.y);
      ctx.closePath();
      ctx.fillStyle = col;
      ctx.fill();
      ctx.strokeStyle = isSel ? '#ffffff' : '#12161e';
      ctx.lineWidth = isSel ? 2.2 : 1.2;
      ctx.stroke();

      ctx.font = '600 9.5px "JetBrains Mono", monospace';
      ctx.fillStyle = isSel ? '#fff' : '#ffe59f';
      ctx.fillText(`★ ${b.name || 'BEACON'}`, pt.x + 13, pt.y + 3);
      ctx.restore();

      hitItems.push({ kind: 'beacon', index: idx, x: pt.x, y: pt.y, r: 15 });
    });

    // 9. Arrival / Spawn Vantage point
    if (site.arrival?.pos) {
      const pt = siteWorldToScreen(site.arrival.pos[0], site.arrival.pos[2], w, h);
      const isSel = selection?.kind === 'arrival';
      const yaw = site.arrival.yaw ?? 0;

      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(-yaw);
      ctx.beginPath();
      ctx.moveTo(0, -12);
      ctx.lineTo(8, 8);
      ctx.lineTo(0, 3);
      ctx.lineTo(-8, 8);
      ctx.closePath();
      ctx.fillStyle = isSel ? '#ffffff' : ENTITY_COLORS.arrival;
      ctx.fill();
      ctx.strokeStyle = '#07111a';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.font = '600 9px "JetBrains Mono", monospace';
      ctx.fillStyle = '#aaf6ff';
      ctx.fillText('ARRIVAL', pt.x + 12, pt.y + 3);
      ctx.restore();

      hitItems.push({ kind: 'arrival', x: pt.x, y: pt.y, r: 15 });
    }

    // 10. Live Player Ship (if within 15 km of this site)
    const shipPose = getShipMapPose();
    if (shipPose) {
      const lx = shipPose.pos[0] - siteAnchor[0];
      const lz = shipPose.pos[2] - siteAnchor[2];
      if (Math.hypot(lx, lz) < 15000) {
        const sp = siteWorldToScreen(lx, lz, w, h);
        ctx.save();
        ctx.translate(sp.x, sp.y);
        const ang = Math.atan2(shipPose.forward[2], shipPose.forward[0]);
        ctx.rotate(ang);
        ctx.beginPath();
        ctx.moveTo(9, 0);
        ctx.lineTo(-6, -6);
        ctx.lineTo(-2, 0);
        ctx.lineTo(-6, 6);
        ctx.closePath();
        ctx.fillStyle = '#7dffb3';
        ctx.fill();
        ctx.strokeStyle = '#07140d';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.restore();
      }
    }

    drawElevationStrip(site);
  }

  // ======================== ELEVATION (Y) STRIP ========================
  function collectSiteYItems(site) {
    const items = [];
    if (site.arrival?.pos) {
      items.push({ kind: 'arrival', label: 'ARRIVAL', pos: site.arrival.pos, color: ENTITY_COLORS.arrival });
    }
    (site.beacons || []).forEach((b, i) =>
      items.push({ kind: 'beacon', index: i, label: b.name || `B${i + 1}`, pos: b.pos, color: b.color || ENTITY_COLORS.beacon })
    );
    (site.gates || []).forEach((g, i) =>
      items.push({ kind: 'gate', index: i, label: `G${i + 1}`, pos: g.pos, color: ENTITY_COLORS.gate })
    );
    (site.derelicts || []).forEach((d, i) =>
      items.push({ kind: 'derelict', index: i, label: `D${i + 1}`, pos: d.pos, color: ENTITY_COLORS.derelict })
    );
    (site.heroDebris || []).forEach((h, i) =>
      items.push({ kind: 'debris', index: i, label: `H${i + 1}`, pos: h.pos, color: ENTITY_COLORS.debris })
    );
    (site.heroAsteroids || []).forEach((a, i) =>
      items.push({ kind: 'asteroid', index: i, label: `A${i + 1}`, pos: a.pos, color: ENTITY_COLORS.asteroid })
    );
    (site.volumetricClouds || []).forEach((v, i) =>
      items.push({ kind: 'cloud', index: i, label: `C${i + 1}`, pos: v.center, color: ENTITY_COLORS.cloud })
    );
    return items;
  }

  function drawElevationStrip(site) {
    elevHitItems = [];
    if (!elevStripEl.classList.contains('is-visible')) return;
    const rect = elevStripEl.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    if (w <= 0 || h <= 0) return;

    elevCtx.clearRect(0, 0, w, h);
    const items = collectSiteYItems(site);
    let maxY = 180;
    for (const it of items) maxY = Math.max(maxY, Math.abs(it.pos?.[1] || 0) * 1.25);

    const midY = h * 0.52;
    const padX = 56;
    const usableH = h * 0.38;

    // Baseline Y = 0
    elevCtx.strokeStyle = 'rgba(201, 163, 95, 0.3)';
    elevCtx.lineWidth = 1;
    elevCtx.beginPath();
    elevCtx.moveTo(padX, midY);
    elevCtx.lineTo(w - 16, midY);
    elevCtx.stroke();

    elevCtx.font = '8.5px "JetBrains Mono", monospace';
    elevCtx.fillStyle = 'rgba(217, 209, 193, 0.55)';
    elevCtx.fillText('ELEV (Y)', 8, 13);
    elevCtx.fillText(`+${Math.round(maxY)}`, 8, 25);
    elevCtx.fillText('  0', 8, midY + 3);
    elevCtx.fillText(`-${Math.round(maxY)}`, 8, h - 6);

    const spanW = Math.max(40, w - padX - 24);
    items.forEach((it, i) => {
      const frac = items.length > 1 ? i / (items.length - 1) : 0.5;
      const x = padX + frac * spanW;
      const yVal = it.pos?.[1] || 0;
      const y = midY - (yVal / maxY) * usableH;
      const isSel =
        selection &&
        selection.kind === it.kind &&
        (selection.index === undefined || selection.index === it.index);

      elevCtx.strokeStyle = isSel ? '#ffffff' : 'rgba(217, 209, 193, 0.28)';
      elevCtx.lineWidth = isSel ? 1.5 : 1;
      elevCtx.beginPath();
      elevCtx.moveTo(x, midY);
      elevCtx.lineTo(x, y);
      elevCtx.stroke();

      elevCtx.beginPath();
      elevCtx.arc(x, y, isSel ? 5.5 : 3.8, 0, TAU);
      elevCtx.fillStyle = isSel ? '#ffffff' : it.color;
      elevCtx.fill();

      if (isSel || items.length <= 16) {
        elevCtx.fillStyle = isSel ? '#ffffff' : 'rgba(217, 209, 193, 0.55)';
        elevCtx.textAlign = 'center';
        elevCtx.fillText(it.label.slice(0, 7), x, y < midY ? y - 7 : y + 13);
        elevCtx.textAlign = 'left';
      }

      elevHitItems.push({ ...it, x, y, midY, usableH, maxY });
    });
  }

  function draw() {
    if (!open) return;
    const map = getMap?.();
    if (!map) return;
    const rect = canvasWrapEl.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    if (w <= 0 || h <= 0) return;

    ctx.clearRect(0, 0, w, h);
    if (viewMode === 'system') {
      drawSystemView(map, w, h);
    } else {
      drawSiteView(map, w, h);
    }
  }

  // ======================== LIVE 3D NOTIFICATION ========================
  function notifyChange(kind = 'site', drag = null) {
    markDirty();
    const map = getMap?.();
    if (map) {
      // Keep top-level map.spawn synced with Beat 1 arrival when Beat 1 is at origin
      const firstSite = map.sites?.[0];
      if (firstSite?.anchor?.type === 'origin' && firstSite.arrival?.pos) {
        map.spawn = {
          ...(map.spawn || {}),
          position: [...firstSite.arrival.pos],
          yaw: firstSite.arrival.yaw ?? 0,
          pitch: firstSite.arrival.pitch ?? 0
        };
      }
    }
    // Preview in 2D while dragging. Rebuild the paused 3D scene once on release.
    if (drag) drag.change = { kind, map };
    else onMapChange?.({ kind, map });
    draw();
  }

  // ======================== INSPECTOR RENDERING ========================
  function getSelectedSiteEntity(site) {
    if (!site || !selection) return null;
    if (selection.kind === 'arrival') return site.arrival;
    const coll = SITE_ENTITY_COLLECTIONS[selection.kind];
    if (!coll || !Array.isArray(site[coll])) return null;
    return site[coll][selection.index] || null;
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

      // Default System Overview: Story Arc Beats List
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
                <button class="le-btn le-btn-sm" type="button" data-le-open-site="${escapeHtml(s.id)}">Blueprint</button>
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
            Click or drag the <strong>Sun</strong> to sculpt planetary lighting, drag <strong>Planets</strong> to tune jump distances, or double-click any numbered <strong>Site Pin</strong> to arrange bases, asteroids, clouds, and beacons on its 2D grid.
          </p>
        </div>
      `;
      return;
    }

    // ======================== SITE VIEW INSPECTOR ========================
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
          <button class="le-btn le-btn-sm" type="button" data-le-action="snap-ship" title="Move object to your ship's current 3D position">Move to Ship</button>
          ${canDelete ? '<button class="le-btn le-btn-sm" type="button" data-le-action="duplicate">Duplicate</button>' : ''}
          ${canDelete ? '<button class="le-btn le-btn-sm is-danger" type="button" data-le-action="delete">Delete</button>' : ''}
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

    return `
      <div class="le-section">
        <div class="le-sec-head">
          <h3 class="le-sec-title">Story Beat ${site.beat ?? 1}</h3>
          ${inSystemView ? `<button class="le-btn is-primary le-btn-sm" type="button" data-le-open-site="${escapeHtml(site.id)}">Open Blueprint</button>` : '<span class="le-sec-badge">D&D NOTES</span>'}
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

  // ======================== INSPECTOR INPUT HANDLERS ========================
  inspectorEl.addEventListener('input', (e) => {
    const bind = e.target.dataset.bind;
    if (!bind) return;
    const map = getMap?.();
    if (!map) return;

    const valEl = inspectorEl.querySelector(`[data-val="${bind}"]`);

    // Sun bindings
    if (bind === 'sun-az' || bind === 'sun-el') {
      const az = Number(inspectorEl.querySelector('[data-bind="sun-az"]')?.value || 0) * RAD;
      const el = Number(inspectorEl.querySelector('[data-bind="sun-el"]')?.value || 0) * RAD;
      const cosEl = Math.cos(el);
      map.sky.sunDir = [Math.cos(az) * cosEl, Math.sin(el), Math.sin(az) * cosEl];
      if (valEl) valEl.textContent = `${e.target.value}°`;
      notifyChange('sun');
      return;
    }

    // Celestial bindings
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

    // Site story & anchor bindings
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
          notifyChange('site');
        }
      } else if (bind === 'site-orb-az' || bind === 'site-orb-el') {
        const az = Number(inspectorEl.querySelector('[data-bind="site-orb-az"]')?.value || 0) * RAD;
        const el = Number(inspectorEl.querySelector('[data-bind="site-orb-el"]')?.value || 0) * RAD;
        const cosEl = Math.cos(el);
        site.anchor.offsetDir = [Math.cos(az) * cosEl, Math.sin(el), Math.sin(az) * cosEl];
        if (valEl) valEl.textContent = `${e.target.value}°`;
        notifyChange('site');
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

    // Selected site entity bindings
    const entity = getSelectedSiteEntity(site);
    if (!entity) return;
    const pos = entity.pos || entity.center;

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
    } else if (bind === 'ent-name') entity.name = e.target.value;
    else if (bind === 'ent-subtitle') entity.subtitle = e.target.value;
    else if (bind === 'ent-color') entity.color = e.target.value;
    else if (bind === 'ent-maxrange') entity.maxRange = Math.max(200, Number(e.target.value) || 2800);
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

    notifyChange('site');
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
      notifyChange('site');
      return;
    }
    if (bind === 'site-anchor-cel') {
      site.anchor.celestialId = e.target.value;
      notifyChange('site');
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
    notifyChange('site');
  });

  // ======================== ADD / DUPLICATE / DELETE / SNAP ========================
  function addSiteObject(kind) {
    const map = getMap?.();
    if (!map) return;
    const site = getActiveSite(map);
    if (!site) return;
    const resolvedKind = kind === 'warpBeacon' ? 'beacon' : kind;
    const coll = SITE_ENTITY_COLLECTIONS[resolvedKind];
    if (!coll) return;
    site[coll] = site[coll] || [];

    const x = Math.round(siteView.cx);
    const z = Math.round(siteView.cz);
    let item;
    if (kind === 'debris') {
      item = { id: 'parabolic-relay-dish', pos: [x, 0, z], rot: [0.2, 0.4, -0.15], scale: 20, spin: [0.01, 0.015, 0] };
    } else if (kind === 'asteroid') {
      item = { variant: 0, pos: [x, 0, z], rot: [0.3, 0.7, 0.2], scale: [48, 44, 42], spin: [0.003, 0.005, 0] };
    } else if (kind === 'gate') {
      item = { name: `Relay Ring ${site[coll].length + 1}`, subtitle: 'Dead Transit Gate', pos: [x, 0, z], rot: [0, 0, 0], r: 48, static: true };
    } else if (kind === 'derelict') {
      item = { name: `Derelict Hulk ${site[coll].length + 1}`, subtitle: 'Shattered Outpost', pos: [x, 0, z], rot: [0.2, 0.4, 0], scale: 1.05 };
    } else if (kind === 'warpBeacon') {
      item = { id: `warp-${Date.now().toString(36)}`, name: site.name || 'Warp Beacon', subtitle: 'Warp Beacon', kind: 'warp', enabled: true, pos: [x, 12, z], color: '#6ce4ff' };
    } else if (kind === 'beacon') {
      item = { id: `beacon-${Date.now().toString(36)}`, name: 'Signal Beacon', subtitle: 'Story Objective', kind: 'objective', pos: [x, 12, z], color: '#f6c15c', maxRange: 3000 };
    } else if (kind === 'cloud') {
      item = {
        technique: 'cloudflight',
        seed: 55 + site[coll].length * 13,
        center: [x, -180, z],
        halfSize: [3200, 1300, 2800],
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
    addMenuEl.classList.remove('is-open');
    renderInspector();
    notifyChange('site');
    setStatus(`Added ${kind}`);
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
        { id: `warp-${id}`, name: `Site 0${beat}`, subtitle: 'Warp Beacon', kind: 'warp', enabled: true, pos: [0, 12, 180], color: '#6ce4ff' }
      ],
      volumetricClouds: []
    };
    // Auto-link previous last beat if it had no nextSiteId
    const prev = sites[sites.length - 1];
    if (prev && !prev.nextSiteId) prev.nextSiteId = id;
    sites.push(newSite);
    renderTabs();
    switchToSite(id);
    notifyChange('site');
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
    notifyChange('site');
    setStatus(`Snapped to ship (${lx}, ${ly}, ${lz})`);
  }

  function duplicateSelected() {
    const map = getMap?.();
    if (!map || !selection) return;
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
    notifyChange('site');
    setStatus('Duplicated object');
  }

  function deleteSelected() {
    const map = getMap?.();
    if (!map || !selection) return;
    const site = getActiveSite(map);
    const coll = SITE_ENTITY_COLLECTIONS[selection.kind];
    if (!site || !coll || !Array.isArray(site[coll])) return;
    site[coll].splice(selection.index, 1);
    selection = null;
    renderInspector();
    notifyChange('site');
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
      // A save only covers edits that existed when the request started.
      if (unsaved.get(map) === revision) unsaved.delete(map);
      if (map !== getMap()) return;
      dirtyDotEl.classList.toggle('is-dirty', unsaved.has(map));
      setStatus(`Saved ${json.path}`);
    } catch (err) {
      setStatus(`Save error: ${err.message}`, true);
    }
  }

  // ======================== POINTER EVENTS: MAIN CANVAS ========================
  function findHit(mx, my) {
    for (let i = hitItems.length - 1; i >= 0; i--) {
      const it = hitItems[i];
      if (Math.hypot(mx - it.x, my - it.y) <= it.r) return it;
    }
    return null;
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    addMenuEl.classList.remove('is-open');
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const hit = findHit(mx, my);

    if (hit) {
      selection = hit.index !== undefined ? { kind: hit.kind, index: hit.index } : { kind: hit.kind, id: hit.id };
      renderInspector();
      dragState = {
        type: 'item',
        hit,
        startX: mx,
        startY: my,
        moved: false
      };
      canvas.classList.add('is-dragging');
      canvas.setPointerCapture(e.pointerId);
      draw();
    } else {
      selection = null;
      renderInspector();
      dragState = {
        type: 'pan',
        startX: mx,
        startY: my,
        origPanX: sysView.panX,
        origPanY: sysView.panY,
        origCx: siteView.cx,
        origCz: siteView.cz
      };
      canvas.classList.add('is-dragging');
      canvas.setPointerCapture(e.pointerId);
      draw();
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const w = rect.width;
    const h = rect.height;
    const map = getMap?.();

    if (viewMode === 'site') {
      const wp = siteScreenToWorld(mx, my, w, h);
      coordPillEl.textContent = `XZ ${Math.round(wp.x)}u, ${Math.round(wp.z)}u`;
    } else {
      const cx = w * 0.5 + sysView.panX;
      const cy = h * 0.5 + sysView.panY;
      const r = Math.hypot(mx - cx, my - cy);
      const d = sysPxToDist(r, getSysRadiusPx(w, h));
      coordPillEl.textContent = `RANGE ${formatDistance(d)}`;
    }

    if (!dragState) {
      canvas.classList.toggle('is-hovering', Boolean(findHit(mx, my)));
      return;
    }

    if (dragState.type === 'pan') {
      const dx = mx - dragState.startX;
      const dy = my - dragState.startY;
      if (viewMode === 'system') {
        sysView.panX = dragState.origPanX + dx;
        sysView.panY = dragState.origPanY + dy;
      } else {
        siteView.cx = dragState.origCx - dx / siteView.pxPerUnit;
        siteView.cz = dragState.origCz - dy / siteView.pxPerUnit;
      }
      draw();
      return;
    }

    if (!map) return;
    if (Math.hypot(mx - dragState.startX, my - dragState.startY) > 3) {
      dragState.moved = true;
    }
    if (!dragState.moved) return;

    const hit = dragState.hit;
    if (viewMode === 'system') {
      const cx = w * 0.5 + sysView.panX;
      const cy = h * 0.5 + sysView.panY;
      const maxR = getSysRadiusPx(w, h);

      if (hit.kind === 'sun') {
        const ang = Math.atan2(my - cy, mx - cx);
        const prev = normalize3(map.sky?.sunDir || [-0.58, 0.24, -0.78]);
        const horiz = Math.sqrt(Math.max(0.05, 1 - prev[1] * prev[1]));
        map.sky.sunDir = [Math.cos(ang) * horiz, prev[1], Math.sin(ang) * horiz];
        renderInspector();
        notifyChange('sun', dragState);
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
          notifyChange('celestials', dragState);
        }
      } else if (hit.kind === 'site') {
        const sites = map.sites;
        const site = sites.find((s) => s.id === hit.id);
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
            notifyChange('site', dragState);
          }
        }
      }
      return;
    }

    // Site View object drag in XZ
    const site = getActiveSite(map);
    const entity = getSelectedSiteEntity(site);
    if (!entity) return;
    const wp = siteScreenToWorld(mx, my, w, h);
    const snap = e.shiftKey ? 10 : 1;
    const nx = Math.round(wp.x / snap) * snap;
    const nz = Math.round(wp.z / snap) * snap;
    const pos = entity.pos ?? entity.center;
    if (!pos || (pos[0] === nx && pos[2] === nz)) return;
    pos[0] = nx;
    pos[2] = nz;
    const xInp = inspectorEl.querySelector('[data-bind="ent-x"]');
    const zInp = inspectorEl.querySelector('[data-bind="ent-z"]');
    if (xInp) xInp.value = String(nx);
    if (zInp) zInp.value = String(nz);
    notifyChange(entity.center ? 'site' : 'object', dragState);
  });

  function finishDrag() {
    const change = dragState?.change ?? elevDragState?.change;
    dragState = null;
    elevDragState = null;
    canvas.classList.remove('is-dragging');
    if (change && change.map === getMap()) onMapChange?.(change);
  }

  // Pointer capture also ends on cancellation or when the browser takes over.
  canvas.addEventListener('lostpointercapture', finishDrag);
  elevCanvas.addEventListener('lostpointercapture', finishDrag);

  canvas.addEventListener('dblclick', (e) => {
    const rect = canvas.getBoundingClientRect();
    const hit = findHit(e.clientX - rect.left, e.clientY - rect.top);
    if (viewMode === 'system' && hit?.kind === 'site') {
      switchToSite(hit.id);
    } else if (!hit) {
      fitCurrentView();
    }
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
      if (viewMode === 'system') {
        sysView.zoom = clamp(sysView.zoom * factor, 0.45, 3.2);
      } else {
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const before = siteScreenToWorld(mx, my, rect.width, rect.height);
        siteView.pxPerUnit = clamp(siteView.pxPerUnit * factor, 0.03, 5.0);
        const after = siteScreenToWorld(mx, my, rect.width, rect.height);
        siteView.cx += before.x - after.x;
        siteView.cz += before.z - after.z;
      }
      draw();
    },
    { passive: false }
  );

  // ======================== POINTER EVENTS: ELEVATION STRIP ========================
  elevCanvas.addEventListener('pointerdown', (e) => {
    const rect = elevCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let best = null;
    let bestD = 16;
    for (const it of elevHitItems) {
      const d = Math.hypot(mx - it.x, my - it.y);
      if (d < bestD) {
        bestD = d;
        best = it;
      }
    }
    if (!best) return;
    selection = best.index !== undefined ? { kind: best.kind, index: best.index } : { kind: best.kind };
    elevDragState = best;
    elevCanvas.setPointerCapture(e.pointerId);
    renderInspector();
    draw();
  });

  elevCanvas.addEventListener('pointermove', (e) => {
    if (!elevDragState) return;
    const rect = elevCanvas.getBoundingClientRect();
    const my = e.clientY - rect.top;
    const yVal = Math.round(((elevDragState.midY - my) / Math.max(elevDragState.usableH, 1)) * elevDragState.maxY);
    if (!elevDragState.pos || elevDragState.pos[1] === yVal) return;
    elevDragState.pos[1] = yVal;
    const yInp = inspectorEl.querySelector('[data-bind="ent-y"]');
    if (yInp) yInp.value = String(yVal);
    notifyChange(elevDragState.kind === 'cloud' ? 'site' : 'object', elevDragState);
  });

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
      draw();
      return;
    }

    const addBtn = e.target.closest('[data-le-add]');
    if (addBtn) {
      addSiteObject(addBtn.dataset.leAdd);
      return;
    }

    const actBtn = e.target.closest('[data-le-action]');
    if (!actBtn) {
      if (!e.target.closest('[data-le-add-wrap]')) addMenuEl.classList.remove('is-open');
      return;
    }
    const act = actBtn.dataset.leAction;
    if (act === 'close') close();
    else if (act === 'peek') {
      peek = !peek;
      rootEl.classList.toggle('is-peek', peek);
      peekBtn.classList.toggle('is-active', peek);
    } else if (act === 'fit') fitCurrentView();
    else if (act === 'toggle-add') addMenuEl.classList.toggle('is-open');
    else if (act === 'copy') copyMapJson();
    else if (act === 'save') saveMapToDisk();
    else if (act === 'new-site') addNewSite();
    else if (act === 'deselect') {
      selection = null;
      renderInspector();
      draw();
    } else if (act === 'snap-ship') snapSelectedToShip();
    else if (act === 'duplicate') duplicateSelected();
    else if (act === 'delete') deleteSelected();
    else if (act === 'warp') {
      const map = getMap?.();
      if (!map) return;
      const sites = map.sites;
      let targetSite = null;
      if (viewMode === 'site') targetSite = getActiveSite(map);
      else if (selection?.kind === 'site') targetSite = sites.find((s) => s.id === selection.id);
      else targetSite = sites[0];
      if (targetSite) {
        onTeleportToSite?.(targetSite);
        setStatus(`Warped to ${targetSite.name || targetSite.id}`);
        draw();
      }
    }
  });

  window.addEventListener('resize', () => {
    if (!open) return;
    resizeCanvases();
    draw();
  });

  function show(initialSiteId = null) {
    open = true;
    rootEl.classList.add('is-open');
    const map = getMap?.();
    if (initialSiteId) {
      switchToSite(initialSiteId);
    } else if (viewMode === 'site' && map && map.sites.some((s) => s.id === activeSiteId)) {
      switchToSite(activeSiteId);
    } else {
      switchToSystem();
    }
    requestAnimationFrame(() => {
      resizeCanvases();
      if (viewMode === 'site') fitCurrentView();
      else draw();
    });
  }

  function close() {
    if (!open) return;
    finishDrag();
    open = false;
    addMenuEl.classList.remove('is-open');
    rootEl.classList.remove('is-open');
    onClose?.();
  }

  function syncForMapChange() {
    finishDrag();
    dirtyDotEl.classList.toggle('is-dirty', unsaved.has(getMap()));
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
    syncForMapChange,
    redraw: draw,
    dispose: () => rootEl.remove()
  };
}
