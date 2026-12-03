import { km, au, UNITS_PER_KM, UNITS_PER_AU, SPEED_OF_LIGHT_UPS } from './units.js';
import { HYPERSPEED_WELL_RATE, HYPERSPEED_MAX_SPEED } from '../flight/hyperspeed.js';

/**
 * Schema helpers for DRIFT maps — converts between clean, human-readable JSON map files
 * (with km/AU units and hex strings) and runtime sector objects used by Three.js,
 * and resolves real-scale world anchors for celestials and planet-anchored Sites.
 */

export function parseColorInt(val, fallback = 0xffffff) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const clean = val.trim().replace(/^#/, '').replace(/^0x/i, '');
    const parsed = parseInt(clean, 16);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function formatColorHex(val) {
  if (typeof val === 'string') {
    return val.startsWith('#') ? val : `#${val.replace(/^0x/i, '')}`;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return '#' + (val >>> 0).toString(16).padStart(6, '0');
  }
  return '#ffffff';
}

function normalizeVec3(v, fallback = [0, 0, -1]) {
  const arr = Array.isArray(v) && v.length >= 3 ? v : fallback;
  const len = Math.hypot(arr[0], arr[1], arr[2]) || 1;
  return [arr[0] / len, arr[1] / len, arr[2] / len];
}

function roundNum(n, decimals = 4) {
  if (!Number.isFinite(n)) return 0;
  const f = Math.pow(10, decimals);
  return Math.round(n * f) / f;
}

function roundVec(v, decimals = 2) {
  if (!Array.isArray(v)) return v;
  return v.map((n) => roundNum(n, decimals));
}

/**
 * Hydrates a declarative JSON map object into the runtime format expected by
 * SpaceEnvironment, skybox, dynamicLighting, and the 2D level editor.
 */
export function hydrateMapData(raw, { sourceFile = null } = {}) {
  const cloned = structuredClone(raw);

  // Convert color fields that Three.js consumers expect as 0xRRGGBB ints
  cloned.fogColor = parseColorInt(cloned.fogColor, 0x051829);
  cloned.megaAccent = parseColorInt(cloned.megaAccent, 0xf0a642);
  cloned.megaHullColor = parseColorInt(cloned.megaHullColor, 0x36596b);
  cloned.asteroidColor = parseColorInt(cloned.asteroidColor, 0x4d6775);
  cloned.dustColor = parseColorInt(cloned.dustColor, 0xd9f0fa);

  if (cloned.lights) {
    for (const key of ['sunColor', 'hemiSky', 'hemiGround', 'rimColor', 'planetBounceColor']) {
      if (cloned.lights[key] !== undefined) {
        cloned.lights[key] = parseColorInt(cloned.lights[key], 0xffffff);
      }
    }
  }

  // Hydrate celestials from readable distanceKm / distanceAu / radiusKm
  if (Array.isArray(cloned.celestials)) {
    for (const c of cloned.celestials) {
      if (c.distance == null) {
        if (c.distanceAu != null) c.distance = au(c.distanceAu);
        else if (c.distanceKm != null) c.distance = km(c.distanceKm);
      }
      if (c.radius == null && c.radiusKm != null) {
        c.radius = km(c.radiusKm);
      }
    }
  }

  if (sourceFile) {
    cloned._sourceFile = sourceFile;
  }

  return cloned;
}

/**
 * Serializes a live runtime map back to clean, git-friendly JSON with km/AU units
 * and #rrggbb hex strings.
 */
export function serializeMapData(map) {
  const out = structuredClone(map);
  delete out._sourceFile;

  out.fogColor = formatColorHex(out.fogColor);
  out.megaAccent = formatColorHex(out.megaAccent);
  out.megaHullColor = formatColorHex(out.megaHullColor);
  out.asteroidColor = formatColorHex(out.asteroidColor);
  out.dustColor = formatColorHex(out.dustColor);

  if (out.lights) {
    for (const key of ['sunColor', 'hemiSky', 'hemiGround', 'rimColor', 'planetBounceColor']) {
      if (out.lights[key] !== undefined) {
        out.lights[key] = formatColorHex(out.lights[key]);
      }
    }
    if (out.lights.planetBounceDir) {
      out.lights.planetBounceDir = roundVec(out.lights.planetBounceDir, 4);
    }
  }

  if (out.sky?.sunDir) {
    out.sky.sunDir = roundVec(normalizeVec3(out.sky.sunDir), 4);
  }

  if (Array.isArray(out.celestials)) {
    out.celestials = out.celestials.map((c) => {
      const next = { ...c };
      if (next.direction) {
        next.direction = roundVec(normalizeVec3(next.direction), 5);
      }
      if (Number.isFinite(next.distance)) {
        const distKm = next.distance / UNITS_PER_KM;
        if (distKm >= 1_500_000) {
          next.distanceAu = roundNum(next.distance / UNITS_PER_AU, 4);
          delete next.distanceKm;
        } else {
          next.distanceKm = roundNum(distKm, 1);
          delete next.distanceAu;
        }
        delete next.distance;
      }
      if (Number.isFinite(next.radius)) {
        next.radiusKm = roundNum(next.radius / UNITS_PER_KM, 1);
        delete next.radius;
      }
      return next;
    });
  }

  if (Array.isArray(out.sites)) {
    out.sites = out.sites.map((site) => {
      const s = { ...site };
      if (s.anchor?.offsetDir) {
        s.anchor = { ...s.anchor, offsetDir: roundVec(normalizeVec3(s.anchor.offsetDir), 4) };
      }
      if (s.anchor?.altitudeKm != null) {
        s.anchor = { ...s.anchor, altitudeKm: roundNum(s.anchor.altitudeKm, 1) };
      }
      if (s.arrival?.pos) {
        s.arrival = {
          ...s.arrival,
          pos: roundVec(s.arrival.pos, 1),
          yaw: roundNum(s.arrival.yaw ?? 0, 3),
          pitch: roundNum(s.arrival.pitch ?? 0, 3)
        };
      }
      if (Array.isArray(s.gates)) {
        s.gates = s.gates.map((g) => ({
          ...g,
          pos: roundVec(g.pos, 1),
          rot: roundVec(g.rot || [0, 0, 0], 3),
          r: roundNum(g.r ?? 46, 1)
        }));
      }
      if (Array.isArray(s.derelicts)) {
        s.derelicts = s.derelicts.map((d) => ({
          ...d,
          pos: roundVec(d.pos, 1),
          rot: roundVec(d.rot || [0, 0, 0], 3),
          scale: roundNum(d.scale ?? 1.1, 3)
        }));
      }
      if (Array.isArray(s.heroDebris)) {
        s.heroDebris = s.heroDebris.map((h) => ({
          ...h,
          pos: roundVec(h.pos, 1),
          rot: roundVec(h.rot || [0, 0, 0], 3),
          scale: Array.isArray(h.scale) ? roundVec(h.scale, 1) : roundNum(h.scale ?? 18, 1)
        }));
      }
      if (Array.isArray(s.heroAsteroids)) {
        s.heroAsteroids = s.heroAsteroids.map((a) => ({
          ...a,
          pos: roundVec(a.pos, 1),
          rot: roundVec(a.rot || [0, 0, 0], 3),
          scale: Array.isArray(a.scale) ? roundVec(a.scale, 1) : roundNum(a.scale ?? 42, 1)
        }));
      }
      if (Array.isArray(s.beacons)) {
        s.beacons = s.beacons.map((b) => ({
          ...b,
          pos: roundVec(b.pos, 1)
        }));
      }
      if (Array.isArray(s.volumetricClouds)) {
        s.volumetricClouds = s.volumetricClouds.map((v) => ({
          ...v,
          center: roundVec(v.center, 1),
          halfSize: v.halfSize ? roundVec(v.halfSize, 1) : undefined
        }));
      }
      return s;
    });
  }

  return out;
}

/** Computes a celestial spec's float64 world position [x, y, z] relative to map origin. */
export function resolveCelestialWorldPos(spec) {
  if (spec.direction && Number.isFinite(spec.distance)) {
    const d = normalizeVec3(spec.direction);
    return [d[0] * spec.distance, d[1] * spec.distance, d[2] * spec.distance];
  }
  if (Array.isArray(spec.position) && spec.position.length >= 3) {
    return [spec.position[0], spec.position[1], spec.position[2]];
  }
  return [0, 0, 0];
}

/**
 * Resolves a Site's float64 world anchor [x, y, z] relative to map origin.
 * Supports:
 *  - { type: 'origin' }
 *  - { type: 'celestial', celestialId, offsetDir: [x,y,z], altitudeKm }
 *  - { type: 'world', pos: [x,y,z] }
 */
export function resolveSiteWorldAnchor(site, celestialsById) {
  const anchor = site?.anchor;
  if (!anchor || anchor.type === 'origin') {
    return [0, 0, 0];
  }
  if (anchor.type === 'world' && Array.isArray(anchor.pos)) {
    return [anchor.pos[0], anchor.pos[1], anchor.pos[2]];
  }
  if (anchor.type === 'celestial') {
    const cel = celestialsById.get(anchor.celestialId);
    if (cel) {
      const cPos = resolveCelestialWorldPos(cel);
      const dir = normalizeVec3(anchor.offsetDir || [0, 0, 1]);
      const altUnits = Number.isFinite(anchor.altitudeKm) ? km(anchor.altitudeKm) : (cel.radius || km(2000)) * 0.5;
      const distFromCenter = (cel.radius || 0) + altUnits;
      return [
        cPos[0] + dir[0] * distFromCenter,
        cPos[1] + dir[1] * distFromCenter,
        cPos[2] + dir[2] * distFromCenter
      ];
    }
  }
  return [0, 0, 0];
}

/**
 * Returns a list of normalized Site definitions for any map.
 * Maps that define `map.sites` return those directly; legacy single-layout maps
 * synthesize a single virtual Site at the origin so the 2D editor works on every map.
 */
export function getMapSites(map) {
  if (Array.isArray(map?.sites) && map.sites.length > 0) {
    return map.sites;
  }
  const layout = map?.layout || {};
  return [
    {
      id: `${map?.id || 'sector'}-origin`,
      beat: 1,
      name: map?.name || 'Origin Sector',
      subtitle: map?.subtitle || 'Primary Orbital Zone',
      role: 'arrival',
      storyNote: map?.description || '',
      anchor: { type: 'origin' },
      arrival: {
        pos: map?.spawn?.position ? [...map.spawn.position] : [0, 2, 24],
        yaw: map?.spawn?.yaw ?? 0,
        pitch: map?.spawn?.pitch ?? 0
      },
      radius: 1200,
      gates: layout.gates || [],
      derelicts: layout.derelicts || [],
      heroDebris: layout.heroDebris || [],
      heroAsteroids: layout.heroAsteroids || [],
      beacons: [],
      volumetricClouds: map?.volumetricClouds || [],
      _synthetic: true
    }
  ];
}

/**
 * Resolves all celestials and sites for a map into float64 world positions.
 */
export function resolveMapAnchors(map) {
  const celestialsById = new Map();
  const celestials = (map?.celestials || []).map((spec) => {
    const pos = resolveCelestialWorldPos(spec);
    celestialsById.set(spec.id, spec);
    return { spec, pos };
  });

  const sites = getMapSites(map).map((site) => ({
    site,
    pos: resolveSiteWorldAnchor(site, celestialsById)
  }));

  return { celestials, celestialsById, sites };
}

/**
 * Estimates real hyperspeed supercruise travel time (in seconds) between two world points
 * using the same gravity-well law as src/flight/hyperspeed.js.
 */
export function estimateHyperspeedSeconds(distanceUnits, startWellUnits = km(2000), endWellUnits = km(2000)) {
  if (!Number.isFinite(distanceUnits) || distanceUnits <= 100) return 0;
  const maxV = HYPERSPEED_MAX_SPEED || 50 * SPEED_OF_LIGHT_UPS;
  const rate = HYPERSPEED_WELL_RATE || 1.0;
  const halfDist = distanceUnits * 0.5;
  const wellA = Math.max(km(200), startWellUnits);
  const wellB = Math.max(km(200), endWellUnits);
  const peakSpeed = Math.min(maxV, Math.max(wellA, wellB, halfDist * rate));

  // Integral of dx / (rate * x) = ln(peak / well) / rate for departure & arrival legs,
  // plus linear cruise leg if distance exceeds the max-speed saturation point.
  const accelDist = Math.max(0, peakSpeed / rate - wellA);
  const decelDist = Math.max(0, peakSpeed / rate - wellB);
  const tAccel = peakSpeed > wellA * rate ? Math.log(peakSpeed / (wellA * rate)) / rate : 0;
  const tDecel = peakSpeed > wellB * rate ? Math.log(peakSpeed / (wellB * rate)) / rate : 0;
  const cruiseDist = Math.max(0, distanceUnits - accelDist - decelDist);
  const tCruise = cruiseDist / Math.max(peakSpeed, 1);
  // Add ~2.5s for charge/spool/drop
  return Math.max(1, Math.round(tAccel + tCruise + tDecel + 2.5));
}
