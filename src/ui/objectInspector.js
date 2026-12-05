import * as THREE from 'three';
import './objectInspector.css';
import { formatDistance as formatUnits, au } from '../config/units.js';
import { placeRectWithoutOverlap, isNearWarpAnchor } from './hudMarkerLayout.js';

/* =====================================================================
   OBJECT INSPECTOR — Toggleable [I] Minimalist Object Markers
   =====================================================================
   Self-contained module that places a compact split-diamond marker and
   2-line readout (Name / Subtitle · Distance) directly at the center of
   significant on-screen objects (planets, moons, suns, megastructures),
   skipping asteroids and debris. Visible by default; press `I` to toggle.

   To remove this feature completely:
     1. Delete src/ui/objectInspector.js and src/ui/objectInspector.css
     2. Remove its integration lines in src/main.js
   ===================================================================== */

const INSPECT_KEY = 'KeyI';
const MAX_VISIBLE_GATES = 2;
const MAX_GATE_RANGE = 1100;
const MAX_DERELICT_RANGE = 1400;
const RIGHT_FLIP_MARGIN = 210;
const MARKER_EDGE_MARGIN = 24; // px — markers whose anchor is closer to the screen edge are hidden

const CELESTIAL_META = {
  'aurelia-prime': { name: 'Aurelia Prime', subtitle: 'Ice Giant' },
  'aurelia-moon': { name: 'Vespera', subtitle: 'Silicate Moon' },
  'ochre-hero': { name: 'Saffron IV', subtitle: 'Ochre Gas Giant' },
  'ochre-moon': { name: 'Cinder', subtitle: 'Iron-Oxide Moon' },
  'forge-hero': { name: 'Pyreia', subtitle: 'Ringed Ember Giant' },
  'forge-moon': { name: 'Slag-IX', subtitle: 'Scorched Moon' },
  'viridian-hero': { name: 'Nereid', subtitle: 'Ringed Emerald Giant' },
  'viridian-moon': { name: 'Aureate', subtitle: 'Sulfur Moon' },
  'aurelia-giant': { name: 'Thalassa', subtitle: 'Ringed Gas Giant' }
};

const STAR_META = {
  'aurelia-orbit': { name: 'Solis Aurelia', subtitle: 'Ivory Star' },
  'ochre-drift': { name: 'Aureus Prime', subtitle: 'Amber Star' },
  'solar-forge': { name: 'Helios-V', subtitle: 'Eclipsed Star' },
  'viridian-graveyard': { name: 'Viridia', subtitle: 'Sulfur Star' }
};

function formatDistance(worldUnits, isAltitude = false) {
  return `${isAltitude ? 'ALT ' : ''}${formatUnits(worldUnits)}`;
}

function getCelestialInfo(spec) {
  if (CELESTIAL_META[spec.id]) return CELESTIAL_META[spec.id];
  const isMoon = spec.type === 'moon';
  return {
    name: spec.name || (isMoon ? 'Outer Moon' : 'Uncharted World'),
    subtitle: isMoon ? 'Orbital Moon' : spec.hasRings ? 'Ringed Planet' : 'Planet'
  };
}

function getStarInfo(sector) {
  if (STAR_META[sector.id]) return STAR_META[sector.id];
  return {
    name: `${sector.name} Primary`,
    subtitle: sector.sky?.eclipsed ? 'Eclipsed Star' : 'Primary Star'
  };
}

function rayHitsSphere(origin, dir, center, radius) {
  const ox = origin.x - center.x;
  const oy = origin.y - center.y;
  const oz = origin.z - center.z;
  const b = ox * dir.x + oy * dir.y + oz * dir.z;
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  if (c <= 0 || b > 0) return false;
  return b * b - c >= 0;
}

/**
 * True when any celestial body (other than `self`) sits between the camera and `target`,
 * e.g. Thalassa passing behind Aurelia, or a relay ring hidden behind a moon. Markers for
 * hidden objects only confuse the view, so they're dropped.
 */
const _occDir = new THREE.Vector3();
const _occOc = new THREE.Vector3();
function isHiddenBehindBody(camPos, target, bodies, self = null) {
  _occDir.subVectors(target, camPos);
  const dist = _occDir.length();
  if (dist < 1e-6) return false;
  _occDir.multiplyScalar(1 / dist);
  for (const body of bodies) {
    if (body === self) continue;
    _occOc.subVectors(camPos, body.group.position);
    const b = _occOc.dot(_occDir);
    const c = _occOc.lengthSq() - body.radius * body.radius;
    const disc = b * b - c;
    if (disc < 0) continue;
    const tNear = -b - Math.sqrt(disc);
    if (tNear > 0 && tNear < dist) return true;
  }
  return false;
}

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

/**
 * Creates the self-contained Object Inspector overlay (visible by default; toggle with `I`).
 */
export function createObjectInspector({
  root,
  isBlocked = () => false,
  initialOpen = true,
  onToggle = null
} = {}) {
  if (!root) throw new Error('createObjectInspector requires a root element');

  const overlayEl = document.createElement('div');
  overlayEl.className = 'oi-root';
  overlayEl.setAttribute('aria-hidden', 'true');
  root.appendChild(overlayEl);

  let enabled = false;
  let toggledOn = Boolean(initialOpen);
  let visible = false;

  // Reusable scratch math (zero per-frame GC)
  const _camForward = new THREE.Vector3();
  const _sunDir = new THREE.Vector3();
  const _v1 = new THREE.Vector3();
  const _v2 = new THREE.Vector3();
  const _proj = new THREE.Vector3();

  // Pooled marker DOM elements keyed by contact id
  const markerPool = new Map();

  function syncVisibility() {
    const nextVisible = enabled && toggledOn && !isBlocked();
    if (nextVisible !== visible) {
      visible = nextVisible;
      overlayEl.classList.toggle('is-active', visible);
    }
  }

  function onKeyDown(e) {
    if (e.code !== INSPECT_KEY || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (!enabled || isBlocked()) return;
    toggledOn = !toggledOn;
    syncVisibility();
    onToggle?.(toggledOn);
  }

  window.addEventListener('keydown', onKeyDown);

  function setEnabled(active) {
    enabled = Boolean(active);
    syncVisibility();
  }

  function setToggledOn(open) {
    toggledOn = Boolean(open);
    syncVisibility();
    onToggle?.(toggledOn);
  }

  function getOrCreateMarker(contact) {
    let entry = markerPool.get(contact.id);
    if (!entry) {
      const el = document.createElement('div');
      el.className = 'oi-marker';
      el.innerHTML = `
        <svg class="oi-glyph" viewBox="-7 -7 14 14" aria-hidden="true">
          <path d="M-2.2,-4.4 L0,-6.6 L2.2,-4.4 M4.4,-2.2 L6.6,0 L4.4,2.2 M2.2,4.4 L0,6.6 L-2.2,4.4 M-4.4,2.2 L-6.6,0 L-4.4,-2.2" />
        </svg>
        <div class="oi-label">
          <span class="oi-name"></span>
          <span class="oi-meta">
            <span class="oi-sub"></span>
            <span class="oi-meta-sep">·</span>
            <span class="oi-dist"></span>
          </span>
        </div>
      `;
      overlayEl.appendChild(el);
      entry = {
        el,
        nameEl: el.querySelector('.oi-name'),
        subEl: el.querySelector('.oi-sub'),
        sepEl: el.querySelector('.oi-meta-sep'),
        distEl: el.querySelector('.oi-dist'),
        lastName: '',
        lastSub: '',
        lastDist: '',
        lastKind: '',
        lastLeft: false
      };
      markerPool.set(contact.id, entry);
    }

    if (entry.lastKind !== contact.kind) {
      entry.el.dataset.kind = contact.kind;
      entry.lastKind = contact.kind;
    }
    if (entry.lastName !== contact.name) {
      entry.nameEl.textContent = contact.name;
      entry.lastName = contact.name;
    }
    if (entry.lastSub !== contact.subtitle) {
      entry.subEl.textContent = contact.subtitle;
      entry.lastSub = contact.subtitle;
    }
    if (entry.lastDist !== contact.distLabel) {
      const hasDist = Boolean(contact.distLabel);
      entry.distEl.textContent = contact.distLabel || '';
      entry.sepEl.style.display = hasDist ? '' : 'none';
      entry.distEl.style.display = hasDist ? '' : 'none';
      entry.lastDist = contact.distLabel;
    }
    return entry;
  }

  function projectPoint(worldPos, camera, viewW, viewH) {
    // No far-plane rejection: real-scale planets sit far beyond the main camera's far plane
    // (they render in the far pass), and x/y still project correctly past it
    _proj.copy(worldPos).project(camera);
    _v1.subVectors(worldPos, camera.position);
    if (_v1.dot(_camForward) <= 0.1) return null;
    return {
      x: (_proj.x * 0.5 + 0.5) * viewW,
      y: (-_proj.y * 0.5 + 0.5) * viewH,
      ndcX: _proj.x,
      ndcY: _proj.y
    };
  }

  /**
   * Screen position of a celestial body's marker: its true centre only. A planet filling the
   * view shows its name once you turn toward its middle, rather than the marker sliding along
   * whatever part of the face you happen to be looking at. Off-screen or hidden centre → null.
   */
  function projectCelestial(celestial, camera, viewW, viewH, bodies) {
    const pt = projectPoint(celestial.group.position, camera, viewW, viewH);
    if (!pt) return null;
    if (pt.x < MARKER_EDGE_MARGIN || pt.x > viewW - MARKER_EDGE_MARGIN) return null;
    if (pt.y < MARKER_EDGE_MARGIN || pt.y > viewH - MARKER_EDGE_MARGIN) return null;
    if (isHiddenBehindBody(camera.position, celestial.group.position, bodies, celestial)) return null;
    return pt;
  }

  function update({ camera, environment, sector, shipPosition, occupiedRects = [], warpAnchors = [] }) {
    syncVisibility();
    if (!visible || !camera || !environment || !sector) return;

    const viewW = window.innerWidth;
    const viewH = window.innerHeight;
    if (viewW <= 0 || viewH <= 0) return;

    camera.updateMatrixWorld();
    camera.getWorldDirection(_camForward);

    const contacts = [];

    // 1. Primary Star / Sun
    if (sector.sky?.sunDir) {
      _sunDir.set(...sector.sky.sunDir).normalize();
      if (_sunDir.dot(_camForward) > 0.05) {
        let occluded = false;
        for (const c of environment.celestials) {
          if (rayHitsSphere(camera.position, _sunDir, c.group.position, c.radius * 0.99)) {
            occluded = true;
            break;
          }
        }
        if (!occluded) {
          const sunWorld = _v2.copy(camera.position).addScaledVector(_sunDir, 10000);
          const pt = projectPoint(sunWorld, camera, viewW, viewH);
          const fovRad = THREE.MathUtils.degToRad(camera.fov);
          const sunAngR = sector.sky.eclipsed ? 0.105 : Math.max(0.032, (sector.sky.sunAngularRadius || 0.036) * 1.8);
          const sunPadPx = (Math.tan(sunAngR) / Math.tan(fovRad * 0.5)) * (viewH * 0.5);
          if (
            pt &&
            pt.x >= -sunPadPx &&
            pt.x <= viewW + sunPadPx &&
            pt.y >= -sunPadPx &&
            pt.y <= viewH + sunPadPx
          ) {
            const info = getStarInfo(sector);
            contacts.push({
              id: `star_${sector.id}`,
              kind: 'star',
              x: clamp(pt.x, 26, viewW - 26),
              y: clamp(pt.y, 26, viewH - 26),
              name: info.name,
              subtitle: info.subtitle,
              // The star sits at infinity in the skybox; its range comes from the map's orbit
              distLabel: sector.sky.sunDistanceAu ? formatUnits(au(sector.sky.sunDistanceAu)) : ''
            });
          }
        }
      }
    }

    // 2. Planets & Moons (suppress when a Warp Beacon already occupies this exact sightline)
    for (const c of environment.celestials) {
      const pt = projectCelestial(c, camera, viewW, viewH, environment.celestials);
      if (!pt) continue;
      if (isNearWarpAnchor(pt.x, pt.y, warpAnchors)) continue;

      const info = getCelestialInfo(c.spec);
      const rawDist = shipPosition.distanceTo(c.group.position);
      const surfaceDist = Math.max(0, rawDist - c.radius);
      // Close orbit (within one radius of the surface) reads as altitude rather than range
      const isColossal = surfaceDist < c.radius;

      contacts.push({
        id: `cel_${c.spec.id || info.name}`,
        kind: c.spec.type === 'moon' ? 'moon' : 'planet',
        x: pt.x,
        y: pt.y,
        name: info.name,
        subtitle: info.subtitle,
        distLabel: formatDistance(surfaceDist, isColossal)
      });
    }

    // 3. Colossal Derelict Spinal Vessels
    for (let i = 0; i < environment.derelicts.length; i++) {
      const wreck = environment.derelicts[i];
      const dist = shipPosition.distanceTo(wreck.position);
      if (dist > MAX_DERELICT_RANGE) continue;
      const pt = projectPoint(wreck.position, camera, viewW, viewH);
      if (!pt || pt.x < MARKER_EDGE_MARGIN || pt.x > viewW - MARKER_EDGE_MARGIN) continue;
      if (pt.y < MARKER_EDGE_MARGIN || pt.y > viewH - MARKER_EDGE_MARGIN) continue;
      if (isHiddenBehindBody(camera.position, wreck.position, environment.celestials)) continue;

      contacts.push({
        id: `derelict_${sector.id}_${i}`,
        kind: 'structure',
        x: pt.x,
        y: pt.y,
        name:
          wreck.userData.displayName ||
          (environment.derelicts.length > 1 ? `Spinal Hulk 0${i + 1}` : 'Spinal Hulk'),
        subtitle: wreck.userData.subtitle || 'Derelict Vessel',
        distLabel: formatDistance(dist)
      });
    }

    // 4. Dead Transit Rings (nearest visible up to MAX_VISIBLE_GATES)
    const visibleGates = [];
    for (let i = 0; i < environment.gates.length; i++) {
      const gate = environment.gates[i];
      const dist = shipPosition.distanceTo(gate.group.position);
      if (dist > MAX_GATE_RANGE) continue;
      const pt = projectPoint(gate.group.position, camera, viewW, viewH);
      if (!pt || pt.x < MARKER_EDGE_MARGIN || pt.x > viewW - MARKER_EDGE_MARGIN) continue;
      if (pt.y < MARKER_EDGE_MARGIN || pt.y > viewH - MARKER_EDGE_MARGIN) continue;
      if (isHiddenBehindBody(camera.position, gate.group.position, environment.celestials)) continue;
      visibleGates.push({ idx: i, dist, pt, gate });
    }
    visibleGates.sort((a, b) => a.dist - b.dist);
    for (const g of visibleGates.slice(0, MAX_VISIBLE_GATES)) {
      contacts.push({
        id: `gate_${sector.id}_${g.idx}`,
        kind: 'structure',
        x: g.pt.x,
        y: g.pt.y,
        name: g.gate.name || (environment.gates.length > 1 ? `Relay 0${g.idx + 1}` : 'Relay Ring'),
        subtitle: g.gate.subtitle || 'Dead Transit Gate',
        distLabel: formatDistance(g.dist)
      });
    }

    // 5. Story / Mission Sites (only for sites that don't already have an enabled warp beacon,
    //    avoiding duplicate markers on top of the always-on Warp Beacon HUD)
    const warpBeaconSites = new Set(
      (environment.beacons || [])
        .filter((b) => b.enabled !== false && (b.kind === 'warp' || b.spec?.kind === 'warp') && b.siteId)
        .map((b) => b.siteId)
    );
    if (Array.isArray(environment.sites) && environment.sites.length > 1) {
      const siteCandidates = [];
      for (const s of environment.sites) {
        if (s.spec?._synthetic || warpBeaconSites.has(s.id)) continue;
        const dist = shipPosition.distanceTo(s.position);
        const minRange = Math.max(900, (s.radius || 1000) * 1.15);
        if (dist < minRange) continue;
        const pt = projectPoint(s.position, camera, viewW, viewH);
        if (!pt || pt.x < MARKER_EDGE_MARGIN || pt.x > viewW - MARKER_EDGE_MARGIN) continue;
        if (pt.y < MARKER_EDGE_MARGIN || pt.y > viewH - MARKER_EDGE_MARGIN) continue;
        if (isHiddenBehindBody(camera.position, s.position, environment.celestials)) continue;
        siteCandidates.push({ s, dist, pt });
      }
      siteCandidates.sort((a, b) => a.dist - b.dist);
      for (const { s, dist, pt } of siteCandidates) {
        const collides = contacts.some(
          (other) =>
            (other.kind === 'site' || other.kind === 'planet' || other.kind === 'moon') &&
            Math.abs(other.x - pt.x) < 120 &&
            Math.abs(other.y - pt.y) < 30
        );
        if (collides) continue;
        const beatTag = s.spec.beat ? `BEAT 0${s.spec.beat} · ` : '';
        contacts.push({
          id: `site_${sector.id}_${s.id}`,
          kind: 'site',
          x: pt.x,
          y: pt.y,
          name: s.spec.name || s.id,
          subtitle: `${beatTag}${s.spec.subtitle || 'Sector Site'}`,
          distLabel: formatDistance(dist)
        });
      }
    }

    // 6. Objective & Story Beacons (visible inside/near their Site; warp beacons live on WarpBeaconHud)
    if (Array.isArray(environment.beacons)) {
      for (const b of environment.beacons) {
        if (b.enabled === false || b.spec?.enabled === false) continue;
        if (b.kind === 'warp' || b.spec?.kind === 'warp') continue;
        const dist = shipPosition.distanceTo(b.group.position);
        const maxBeaconRange = b.spec.maxRange ?? 2600;
        if (dist > maxBeaconRange) continue;
        const pt = projectPoint(b.group.position, camera, viewW, viewH);
        if (!pt || pt.x < MARKER_EDGE_MARGIN || pt.x > viewW - MARKER_EDGE_MARGIN) continue;
        if (pt.y < MARKER_EDGE_MARGIN || pt.y > viewH - MARKER_EDGE_MARGIN) continue;
        if (isHiddenBehindBody(camera.position, b.group.position, environment.celestials)) continue;

        contacts.push({
          id: `beacon_${sector.id}_${b.id}`,
          kind: 'beacon',
          x: pt.x,
          y: pt.y,
          name: b.spec.name || 'Signal Beacon',
          subtitle: b.spec.subtitle || 'Objective Signal',
          distLabel: formatDistance(dist)
        });
      }
    }

    // Render pooled markers with unified vertical de-overlap against warp beacons & each other
    const KIND_PRIORITY = { beacon: 60, site: 50, star: 40, planet: 30, moon: 25, structure: 15 };
    contacts.sort((a, b) => (KIND_PRIORITY[b.kind] || 0) - (KIND_PRIORITY[a.kind] || 0));

    const placedRects = occupiedRects.length > 0 ? [...occupiedRects] : [];
    const activeIds = new Set();
    for (const c of contacts) {
      activeIds.add(c.id);
      const entry = getOrCreateMarker(c);
      entry.el.style.display = '';

      const flipLeft = c.x > viewW - RIGHT_FLIP_MARGIN;
      if (flipLeft !== entry.lastLeft) {
        entry.el.classList.toggle('is-left', flipLeft);
        entry.lastLeft = flipLeft;
      }

      const w = entry.el.offsetWidth || 168;
      const h = entry.el.offsetHeight || 28;
      const left = flipLeft ? c.x - w : c.x;
      const placed = placeRectWithoutOverlap(
        { left, top: c.y - h * 0.5, width: w, height: h },
        placedRects,
        { gap: 5, minY: 16, maxY: viewH - 16 }
      );
      placedRects.push(placed.rect);
      entry.el.style.transform = `translate3d(${left.toFixed(1)}px, ${placed.top.toFixed(1)}px, 0)`;
    }

    for (const [id, entry] of markerPool.entries()) {
      if (!activeIds.has(id)) {
        entry.el.style.display = 'none';
      }
    }
  }

  function dispose() {
    window.removeEventListener('keydown', onKeyDown);
    overlayEl.remove();
    markerPool.clear();
  }

  return {
    setEnabled,
    setToggledOn,
    isToggledOn: () => toggledOn,
    isVisible: () => visible,
    update,
    dispose
  };
}
