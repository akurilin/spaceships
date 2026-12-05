import { MAPS } from './maps.js';
import { SHIP_ROSTER } from '../ships/shipBuilder.js';
import { DEFAULT_WARP_DURATION, WARP_MAX_DURATION } from '../flight/warpArrival.js';

/**
 * Canonical app modes:
 *  - 'menu'     : Starting main menu (select map/ship, launch flight, open Developer sub-menu, settings)
 *  - 'flight'   : Regular third-person space flight game mode
 *  - 'shipview' : Developer visualizer arena (ships, objects/debris, planets, or asteroids)
 */
export const MODES = ['menu', 'flight', 'shipview'];
export const DEV_VIEWS = ['ships', 'objects', 'planets', 'asteroids', 'nebulae'];

const MODE_ALIASES = {
  menu: 'menu',
  hangar: 'menu',
  home: 'menu',
  start: 'menu',
  flight: 'flight',
  game: 'flight',
  play: 'flight',
  fly: 'flight',
  shipview: 'shipview',
  'ship-view': 'shipview',
  showcase: 'shipview',
  gallery: 'shipview',
  ships: 'shipview',
  viewer: 'shipview',
  test: 'shipview',
  dev: 'shipview',
  developer: 'shipview',
  objects: 'shipview',
  debris: 'shipview',
  planets: 'shipview',
  asteroids: 'shipview',
  nebulae: 'shipview',
  nebula: 'shipview',
  clouds: 'shipview',
  volumetric: 'shipview',
  volumetrics: 'shipview'
};

const VIEW_ALIASES = {
  ships: 'ships',
  ship: 'ships',
  shipview: 'ships',
  craft: 'ships',
  objects: 'objects',
  object: 'objects',
  debris: 'objects',
  props: 'objects',
  wreckage: 'objects',
  planets: 'planets',
  planet: 'planets',
  celestials: 'planets',
  moons: 'planets',
  worlds: 'planets',
  asteroids: 'asteroids',
  asteroid: 'asteroids',
  rocks: 'asteroids',
  nebulae: 'nebulae',
  nebula: 'nebulae',
  clouds: 'nebulae',
  cloud: 'nebulae',
  volumetric: 'nebulae',
  volumetrics: 'nebulae'
};

export function resolveDevView(raw) {
  if (!raw) return 'ships';
  return VIEW_ALIASES[String(raw).trim().toLowerCase()] || 'ships';
}

export const DEFAULT_SETTINGS = {
  mode: 'menu',
  view: 'ships', // 'ships' | 'objects' | 'planets' | 'asteroids'
  map: MAPS[0].id,
  ship: SHIP_ROSTER[0].id,
  // Gameplay / Controls
  steeringMode: 'vjoy', // 'vjoy' (Virtual Joystick) | 'mouseAim' (World-Space Aim)
  invertY: false,
  sensitivity: 1.0,
  fov: 58,
  warpDuration: DEFAULT_WARP_DURATION, // seconds (0 disables warp-in arrival)
  touchControls: 'auto', // 'auto' | 'on' | 'off'
  audio: false,
  // Graphics / HUD
  bloom: true,
  grade: true,
  shadows: true,
  perf: false,
  hud: true,
  // Performance optimizations (set merge=0 / bake=0 in URL to inspect live unmerged/unbaked assets)
  mergeMeshes: true,
  bakeShaders: true,
  // Ship View options
  rotate: true,
  rotSpeed: 0.38,
  rotY: null, // optional explicit initial Y angle in radians for deterministic inspection
  ghostSpeed: 36,
  lighting: 'studio', // 'studio' | 'gothic'
  engines: 'idle', // 'off' | 'idle' | 'boost'
  // Optional deterministic camera overrides (for agentic testing / deep links)
  cam: null, // [x, y, z]
  look: null, // [x, y, z]
  editor: false,
  site: null
};

function parseBool(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  const v = String(raw).trim().toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes' || v === 'on') return true;
  if (v === '0' || v === 'false' || v === 'no' || v === 'off') return false;
  return fallback;
}

function parseNumber(raw, fallback, min = -Infinity, max = Infinity) {
  if (raw == null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function parseVec3(raw) {
  if (!raw) return null;
  const parts = String(raw)
    .split(',')
    .map((s) => Number(s.trim()));
  if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n))) {
    return null;
  }
  return [parts[0], parts[1], parts[2]];
}

export function resolveMapIndex(raw) {
  if (raw == null || raw === '') return 0;
  const str = String(raw).trim().toLowerCase();
  if (/^\d+$/.test(str)) {
    const idx = Number(str);
    if (idx >= 0 && idx < MAPS.length) return idx;
  }
  const exact = MAPS.findIndex((m) => m.id.toLowerCase() === str || m.name.toLowerCase() === str);
  if (exact !== -1) return exact;
  const partial = MAPS.findIndex(
    (m) => m.id.toLowerCase().includes(str) || m.name.toLowerCase().includes(str)
  );
  return partial !== -1 ? partial : 0;
}

export const resolveSectorIndex = resolveMapIndex;

export function resolveShipId(raw) {
  if (raw == null || raw === '') return SHIP_ROSTER[0].id;
  const str = String(raw).trim().toLowerCase();
  if (str === 'all' || str === 'overview') return 'all';
  if (/^\d+$/.test(str)) {
    const idx = Number(str);
    if (idx >= 0 && idx < SHIP_ROSTER.length) return SHIP_ROSTER[idx].id;
  }
  const exact = SHIP_ROSTER.find(
    (s) => s.id.toLowerCase() === str || s.callsign.toLowerCase() === str || s.name.toLowerCase() === str
  );
  if (exact) return exact.id;
  const partial = SHIP_ROSTER.find(
    (s) =>
      s.id.toLowerCase().includes(str) ||
      s.callsign.toLowerCase().includes(str) ||
      s.name.toLowerCase().includes(str)
  );
  return partial ? partial.id : SHIP_ROSTER[0].id;
}

/**
 * Pure, stateless parse of URL query parameters into a full settings object.
 * No localStorage or implicit state is consulted, so any URL reproduces the exact same launch state.
 */
export function parseSettingsFromUrl(search = window.location.search) {
  const params = new URLSearchParams(search);
  const get = (...keys) => {
    for (const k of keys) {
      if (params.has(k)) return params.get(k);
    }
    return null;
  };

  const settings = { ...DEFAULT_SETTINGS };

  const rawMode = get('mode', 'm');
  if (rawMode) {
    const cleanMode = rawMode.trim().toLowerCase();
    const mapped = MODE_ALIASES[cleanMode];
    if (mapped) settings.mode = mapped;
    // Direct shorthand like ?mode=objects, ?mode=debris, ?mode=planets, ?mode=asteroids
    if (VIEW_ALIASES[cleanMode]) {
      settings.view = VIEW_ALIASES[cleanMode];
    }
  }

  const rawView = get('view', 'visualizer', 'viz');
  if (rawView) {
    settings.view = resolveDevView(rawView);
  }

  const rawMap = get('map', 'sector');
  const mapIdx = resolveMapIndex(rawMap);
  settings.map = MAPS[mapIdx].id;

  const rawShip = get('ship', 'craft');
  let shipExplicit = false;
  if (rawShip != null && rawShip !== '') {
    shipExplicit = true;
    const resolved = resolveShipId(rawShip);
    settings.ship = resolved === 'all' ? SHIP_ROSTER[0].id : resolved;
  }

  const rawSteering = get('steering', 'steeringMode', 'steer', 'mouseMode');
  if (rawSteering != null) {
    const s = rawSteering.trim().toLowerCase();
    if (['vjoy', 'joystick', 'virtual', 'tether', 'tethered', '2'].includes(s)) {
      settings.steeringMode = 'vjoy';
    } else if (['mouseaim', 'aim', 'world', 'cursor', 'follow', '1'].includes(s)) {
      settings.steeringMode = 'mouseAim';
    }
  }

  settings.invertY = parseBool(get('invertY', 'invertPitch', 'invert'), DEFAULT_SETTINGS.invertY);
  settings.sensitivity = parseNumber(get('sensitivity', 'sens', 'mouseSens'), DEFAULT_SETTINGS.sensitivity, 0.3, 3.0);
  settings.fov = parseNumber(get('fov'), DEFAULT_SETTINGS.fov, 40, 95);
  settings.warpDuration = parseNumber(get('warpDuration', 'warp'), DEFAULT_SETTINGS.warpDuration, 0, WARP_MAX_DURATION);

  const rawTouch = get('touchControls', 'touch', 'pad');
  if (rawTouch != null) {
    const t = rawTouch.trim().toLowerCase();
    if (t === 'on' || t === '1' || t === 'true') settings.touchControls = 'on';
    else if (t === 'off' || t === '0' || t === 'false') settings.touchControls = 'off';
    else if (t === 'auto') settings.touchControls = 'auto';
  }

  settings.audio = parseBool(get('audio', 'sound'), DEFAULT_SETTINGS.audio);
  settings.bloom = parseBool(get('bloom'), DEFAULT_SETTINGS.bloom);
  settings.grade = parseBool(get('grade', 'gothic'), DEFAULT_SETTINGS.grade);
  settings.shadows = parseBool(get('shadows', 'shadow'), DEFAULT_SETTINGS.shadows);
  settings.perf = parseBool(get('perf', 'fps', 'stats'), DEFAULT_SETTINGS.perf);
  settings.hud = parseBool(get('hud', 'ui'), DEFAULT_SETTINGS.hud);
  settings.mergeMeshes = parseBool(get('merge', 'mergeMeshes'), DEFAULT_SETTINGS.mergeMeshes);
  settings.bakeShaders = parseBool(get('bake', 'bakeShaders'), DEFAULT_SETTINGS.bakeShaders);

  // Ship View specific
  settings.rotate = parseBool(get('rotate', 'spin'), DEFAULT_SETTINGS.rotate);
  settings.rotSpeed = parseNumber(get('rotSpeed', 'spinSpeed'), DEFAULT_SETTINGS.rotSpeed, -4.0, 4.0);
  const rawRotY = get('rotY', 'angle');
  settings.rotY = rawRotY != null && rawRotY !== '' ? parseNumber(rawRotY, 0, -Math.PI * 4, Math.PI * 4) : null;
  settings.ghostSpeed = parseNumber(get('ghostSpeed', 'flySpeed', 'speed'), DEFAULT_SETTINGS.ghostSpeed, 5, 160);

  const rawLighting = get('lighting', 'light');
  if (rawLighting) {
    const l = rawLighting.trim().toLowerCase();
    if (l === 'studio' || l === 'neutral' || l === 'ue' || l === 'grid') settings.lighting = 'studio';
    else if (l === 'gothic' || l === 'space' || l === 'game' || l === 'sector') settings.lighting = 'gothic';
  }

  const rawEngines = get('engines', 'plumes', 'thrusters');
  if (rawEngines) {
    const e = rawEngines.trim().toLowerCase();
    if (e === 'off' || e === '0' || e === 'false') settings.engines = 'off';
    else if (e === 'boost' || e === 'full' || e === 'max' || e === 'high') settings.engines = 'boost';
    else if (e === 'idle' || e === 'on' || e === '1' || e === 'cruise') settings.engines = 'idle';
  }

  // Optional deterministic camera overrides (supports cam=x,y,z + look=x,y,z OR cam=x,y,z,lx,ly,lz)
  const rawCam = get('cam', 'camera');
  if (rawCam) {
    const parts = String(rawCam)
      .split(',')
      .map((s) => Number(s.trim()));
    if (parts.length >= 6 && parts.slice(0, 6).every(Number.isFinite)) {
      settings.cam = [parts[0], parts[1], parts[2]];
      settings.look = [parts[3], parts[4], parts[5]];
    } else if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
      settings.cam = [parts[0], parts[1], parts[2]];
    }
  }
  const rawLook = get('look', 'target');
  if (rawLook) {
    const parsedLook = parseVec3(rawLook);
    if (parsedLook) settings.look = parsedLook;
  }

  settings.editor = parseBool(get('editor', 'mapEditor'), DEFAULT_SETTINGS.editor);
  const rawSite = get('site', 'beat');
  if (rawSite) settings.site = String(rawSite).trim();

  return {
    settings,
    meta: {
      hasUrlParams: params.toString().length > 0,
      shipExplicit,
      shipOverviewRequested: rawShip != null && ['all', 'overview'].includes(rawShip.trim().toLowerCase()),
      perfExplicit: params.has('perf') || params.has('fps') || params.has('stats')
    }
  };
}

// 4 decimals of a radian is ~0.006°, far below a visible pose difference,
// and keeps shared links short (e.g. rotY=0.6512 instead of 0.6512320000022651).
const ROTATION_URL_DECIMALS = 4;

/**
 * Serializes active settings into a clean URL query string (omitting defaults where clean,
 * while always including mode/map/ship when outside the default menu view for easy sharing/testing).
 */
export function buildUrlFromSettings(settings, { includeCamera = null, includeLook = null, fixedRotation = settings.rotY } = {}) {
  const params = new URLSearchParams();

  const includeCore = settings.mode !== 'menu';
  if (includeCore || settings.mode !== DEFAULT_SETTINGS.mode) {
    if (settings.mode === 'shipview' && settings.view && settings.view !== 'ships') {
      params.set('mode', 'dev');
      params.set('view', settings.view);
    } else {
      params.set('mode', settings.mode);
    }
  }
  if (settings.mode === 'flight' || settings.map !== DEFAULT_SETTINGS.map) {
    params.set('map', settings.map);
  }
  if ((settings.mode === 'flight' || (settings.mode === 'shipview' && settings.view === 'ships')) || settings.ship !== DEFAULT_SETTINGS.ship) {
    params.set('ship', settings.ship);
  }

  if (settings.steeringMode !== DEFAULT_SETTINGS.steeringMode) params.set('steering', settings.steeringMode);
  if (settings.invertY !== DEFAULT_SETTINGS.invertY) params.set('invertY', settings.invertY ? '1' : '0');
  if (Math.abs(settings.sensitivity - DEFAULT_SETTINGS.sensitivity) > 0.01) {
    params.set('sensitivity', Number(settings.sensitivity).toFixed(2).replace(/\.?0+$/, ''));
  }
  if (Math.round(settings.fov) !== DEFAULT_SETTINGS.fov) params.set('fov', String(Math.round(settings.fov)));
  if (Math.abs(settings.warpDuration - DEFAULT_SETTINGS.warpDuration) > 0.01) {
    params.set('warp', Number(settings.warpDuration).toFixed(2).replace(/\.?0+$/, ''));
  }
  if (settings.touchControls !== DEFAULT_SETTINGS.touchControls) params.set('pad', settings.touchControls);
  if (settings.audio !== DEFAULT_SETTINGS.audio) params.set('audio', settings.audio ? '1' : '0');
  if (settings.bloom !== DEFAULT_SETTINGS.bloom) params.set('bloom', settings.bloom ? '1' : '0');
  if (settings.grade !== DEFAULT_SETTINGS.grade) params.set('grade', settings.grade ? '1' : '0');
  if (settings.shadows !== DEFAULT_SETTINGS.shadows) params.set('shadows', settings.shadows ? '1' : '0');
  if (settings.perf !== DEFAULT_SETTINGS.perf) params.set('perf', settings.perf ? '1' : '0');
  if (settings.hud !== DEFAULT_SETTINGS.hud) params.set('hud', settings.hud ? '1' : '0');
  if (settings.mergeMeshes !== DEFAULT_SETTINGS.mergeMeshes) params.set('merge', settings.mergeMeshes ? '1' : '0');
  if (settings.bakeShaders !== DEFAULT_SETTINGS.bakeShaders) params.set('bake', settings.bakeShaders ? '1' : '0');

  if (settings.mode === 'shipview') {
    if (settings.rotate !== DEFAULT_SETTINGS.rotate) params.set('rotate', settings.rotate ? '1' : '0');
    if (!settings.rotate && fixedRotation != null) params.set('rotY', String(Number(fixedRotation.toFixed(ROTATION_URL_DECIMALS))));
    if (Math.abs(settings.rotSpeed - DEFAULT_SETTINGS.rotSpeed) > 0.01) {
      params.set('rotSpeed', Number(settings.rotSpeed).toFixed(2).replace(/\.?0+$/, ''));
    }
    if (Math.round(settings.ghostSpeed) !== DEFAULT_SETTINGS.ghostSpeed) {
      params.set('ghostSpeed', String(Math.round(settings.ghostSpeed)));
    }
    if (settings.lighting !== DEFAULT_SETTINGS.lighting) params.set('lighting', settings.lighting);
    if (settings.engines !== DEFAULT_SETTINGS.engines) params.set('engines', settings.engines);
  }

  if (includeCamera && includeCamera.length === 3) {
    params.set('cam', includeCamera.map((n) => Number(n).toFixed(2)).join(','));
  }
  if (includeLook && includeLook.length === 3) {
    params.set('look', includeLook.map((n) => Number(n).toFixed(2)).join(','));
  }

  const qs = params.toString();
  const base = `${window.location.origin}${window.location.pathname}`;
  return qs ? `${base}?${qs}` : base;
}
