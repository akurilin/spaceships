import * as THREE from 'three';
import './objectInspector.css';
import { formatDistance as formatUnits, au } from '../config/units.js';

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
const FRUSTUM_FAR_PLANE = 4; // THREE.Frustum plane order: right, left, bottom, top, far, near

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
  const _frustum = new THREE.Frustum();
  const _projScreenMat = new THREE.Matrix4();
  const _sphere = new THREE.Sphere();
  const _camForward = new THREE.Vector3();
  const _sunDir = new THREE.Vector3();
  const _v1 = new THREE.Vector3();
  const _v2 = new THREE.Vector3();
  const _v3 = new THREE.Vector3();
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
   * Projects a celestial body's center onto screen pixels.
   * For colossal close-orbit planets whose center lies far off-screen (e.g. Aurelia Prime),
   * falls back to spherical-cone projection onto the planet's visible illuminated face.
   */
  function projectCelestial(celestial, camera, viewW, viewH) {
    const center = celestial.group.position;
    const radius = celestial.radius;
    const boundRadius = radius * (celestial.spec.hasRings ? 1.35 : 1.04);

    _sphere.center.copy(center);
    _sphere.radius = boundRadius;
    if (!_frustum.intersectsSphere(_sphere)) return null;

    const camPos = camera.position;
    const toCenter = _v1.subVectors(center, camPos);
    const dist = toCenter.length();
    const angR = Math.asin(Math.min(0.998, radius / Math.max(dist, radius + 1)));

    const centerProj = projectPoint(center, camera, viewW, viewH);
    if (
      centerProj &&
      Math.abs(centerProj.ndcX) < 0.9 &&
      Math.abs(centerProj.ndcY) < 0.9 &&
      angR < 0.36
    ) {
      return { x: centerProj.x, y: centerProj.y };
    }

    // Colossal low-orbit world whose center is outside the screen: anchor on its visible face
    const dirC = toCenter.multiplyScalar(1 / Math.max(dist, 1e-4));
    const cosTheta = clamp(dirC.dot(_camForward), -1, 1);
    const theta = Math.acos(cosTheta);

    let rayDir;
    if (theta <= angR * 0.92) {
      rayDir = _v2.copy(_camForward);
    } else {
      const perp = _v2.copy(_camForward).addScaledVector(dirC, -cosTheta);
      const perpLen = perp.length();
      if (perpLen < 1e-5) return null;
      perp.multiplyScalar(1 / perpLen);

      const insetAngle = angR * 0.82;
      rayDir = perp
        .multiplyScalar(Math.sin(insetAngle))
        .addScaledVector(dirC, Math.cos(insetAngle))
        .normalize();
    }

    const sampleWorld = _v3.copy(camPos).addScaledVector(rayDir, 1000);
    const pt = projectPoint(sampleWorld, camera, viewW, viewH);
    if (!pt) return null;
    if (pt.x < -36 || pt.x > viewW + 36 || pt.y < -36 || pt.y > viewH + 36) return null;

    return {
      x: clamp(pt.x, 40, viewW - 40),
      y: clamp(pt.y, 40, viewH - 120)
    };
  }

  function update({ camera, environment, sector, shipPosition }) {
    syncVisibility();
    if (!visible || !camera || !environment || !sector) return;

    const viewW = window.innerWidth;
    const viewH = window.innerHeight;
    if (viewW <= 0 || viewH <= 0) return;

    camera.updateMatrixWorld();
    _projScreenMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreenMat);
    // Disable the far plane (index 4) for the same reason — side planes still cull off-screen bodies
    _frustum.planes[FRUSTUM_FAR_PLANE].constant = Number.MAX_VALUE;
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

    // 2. Planets & Moons
    for (const c of environment.celestials) {
      const pt = projectCelestial(c, camera, viewW, viewH);
      if (!pt) continue;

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
      if (!pt || pt.x < 24 || pt.x > viewW - 24 || pt.y < 24 || pt.y > viewH - 24) continue;

      contacts.push({
        id: `derelict_${sector.id}_${i}`,
        kind: 'structure',
        x: pt.x,
        y: pt.y,
        name: environment.derelicts.length > 1 ? `Spinal Hulk 0${i + 1}` : 'Spinal Hulk',
        subtitle: 'Derelict Vessel',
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
      if (!pt || pt.x < 24 || pt.x > viewW - 24 || pt.y < 24 || pt.y > viewH - 24) continue;
      visibleGates.push({ idx: i, dist, pt });
    }
    visibleGates.sort((a, b) => a.dist - b.dist);
    for (const g of visibleGates.slice(0, MAX_VISIBLE_GATES)) {
      contacts.push({
        id: `gate_${sector.id}_${g.idx}`,
        kind: 'structure',
        x: g.pt.x,
        y: g.pt.y,
        name: environment.gates.length > 1 ? `Relay 0${g.idx + 1}` : 'Relay Ring',
        subtitle: 'Dead Transit Gate',
        distLabel: formatDistance(g.dist)
      });
    }

    // Render pooled markers directly at each object's center (flip label left near right edge)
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

      // Position so the 14px diamond center sits directly at (c.x, c.y)
      if (flipLeft) {
        const w = entry.el.offsetWidth || 160;
        const h = entry.el.offsetHeight || 28;
        entry.el.style.transform = `translate3d(${(c.x - w).toFixed(1)}px, ${(c.y - h * 0.5).toFixed(1)}px, 0)`;
      } else {
        const h = entry.el.offsetHeight || 28;
        entry.el.style.transform = `translate3d(${c.x.toFixed(1)}px, ${(c.y - h * 0.5).toFixed(1)}px, 0)`;
      }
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
