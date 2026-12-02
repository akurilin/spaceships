/**
 * World scale — single source of truth for converting world units to real-world quantities.
 *
 *   1 world unit = 10 m   (a fighter is ~5 u ≈ 50 m nose-to-tail)
 *   1 km         = 100 u
 *   Earth radius = 6,371 km = 637,100 u
 *   Moon orbit   = 384,400 km ≈ 3.8e7 u
 *   1 AU         = 1.496e8 km ≈ 1.5e10 u
 *
 * JS numbers are float64, so positions out to tens of AU stay exact on the CPU; main.js keeps
 * the ship near the origin (floating origin) so the GPU's float32 never sees huge values.
 */
export const METERS_PER_UNIT = 10;
export const UNITS_PER_KM = 1000 / METERS_PER_UNIT;
export const KM_PER_AU = 149_597_870.7;
export const UNITS_PER_AU = KM_PER_AU * UNITS_PER_KM;
export const SPEED_OF_LIGHT_MPS = 299_792_458;
export const SPEED_OF_LIGHT_UPS = SPEED_OF_LIGHT_MPS / METERS_PER_UNIT;

/** Kilometres → world units, e.g. km(6371) = 637,100 */
export const km = (value) => value * UNITS_PER_KM;
/** Astronomical units → world units */
export const au = (value) => value * UNITS_PER_AU;

// Distances at or beyond this switch the readout from KM to AU (≈ 0.01 AU)
const AU_DISPLAY_THRESHOLD_KM = 1_500_000;
// Speeds at or beyond this switch from m/s → km/s, and from km/s → fraction of c
const KMS_DISPLAY_THRESHOLD_MPS = 10_000;
const LIGHT_DISPLAY_THRESHOLD_MPS = SPEED_OF_LIGHT_MPS * 0.01;

/** Human-readable distance, e.g. "850 M", "12.4 KM", "384,400 KM", "0.62 AU". */
export function formatDistance(worldUnits) {
  if (!Number.isFinite(worldUnits)) return '—';
  const meters = Math.max(0, worldUnits * METERS_PER_UNIT);
  if (meters < 1000) return `${Math.round(meters)} M`;
  const kmVal = meters / 1000;
  if (kmVal < 100) return `${kmVal.toFixed(1)} KM`;
  if (kmVal < AU_DISPLAY_THRESHOLD_KM) return `${Math.round(kmVal).toLocaleString('en-US')} KM`;
  const auVal = kmVal / KM_PER_AU;
  return `${auVal < 10 ? auVal.toFixed(2) : auVal.toFixed(1)} AU`;
}

/** Speed split into number + unit for the HUD, e.g. { value: '436', unit: 'km/s' }. */
export function formatSpeed(unitsPerSecond) {
  const mps = Math.max(0, unitsPerSecond * METERS_PER_UNIT);
  if (mps < KMS_DISPLAY_THRESHOLD_MPS) return { value: String(Math.round(mps)), unit: 'm/s' };
  if (mps < LIGHT_DISPLAY_THRESHOLD_MPS) {
    return { value: Math.round(mps / 1000).toLocaleString('en-US'), unit: 'km/s' };
  }
  const c = mps / SPEED_OF_LIGHT_MPS;
  return { value: c < 10 ? c.toFixed(2) : c.toFixed(1), unit: 'c' };
}
