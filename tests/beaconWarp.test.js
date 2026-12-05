import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { FlightController } from '../src/flight/flightController.js';
import { InputManager } from '../src/input/inputManager.js';
import {
  BeaconWarpDrive,
  BEACON_WARP_PHASE,
  BEACON_WARP_CHARGE_TIME,
  BEACON_MIN_WARP_DISTANCE,
  BEACON_ARRIVAL_STANDOFF,
  isBeaconLineOfSightClear,
  evaluateWarpCurve
} from '../src/flight/beaconWarp.js';
import { MAPS } from '../src/config/maps.js';
import { resolveMapAnchors } from '../src/config/mapSchema.js';

function createFlight() {
  const flight = new FlightController({
    cruiseSpeed: 46,
    boostSpeed: 92,
    yawRate: 1.5,
    pitchRate: 1.3,
    rollRate: 2.5,
    maxBank: 0.7
  });
  flight.resetPosition({ position: [0, 0, 0], yaw: 0, pitch: 0, roll: 0 });
  return flight;
}

test('isBeaconLineOfSightClear blocks beacons occluded by a planet and clears unobstructed lines', () => {
  const planet = {
    position: new THREE.Vector3(0, 0, -50000),
    radius: 5000,
    floorRadius: 5200,
    collidable: true
  };
  const origin = new THREE.Vector3(0, 0, 0);

  // Directly behind planet
  assert.equal(isBeaconLineOfSightClear(origin, new THREE.Vector3(0, 0, -100000), [planet]), false);
  // Grazing inside atmosphere floor
  assert.equal(isBeaconLineOfSightClear(origin, new THREE.Vector3(5000, 0, -100000), [planet]), false);
  // Clearly off to the side
  assert.equal(isBeaconLineOfSightClear(origin, new THREE.Vector3(20000, 0, -100000), [planet]), true);
  // In front of planet (between ship and planet)
  assert.equal(isBeaconLineOfSightClear(origin, new THREE.Vector3(0, 0, -20000), [planet]), true);
  // Behind ship (opposite direction from planet)
  assert.equal(isBeaconLineOfSightClear(origin, new THREE.Vector3(0, 0, 100000), [planet]), true);
});

test('BeaconWarpDrive rejects disabled, too-close, and planet-obstructed beacons', () => {
  const flight = createFlight();
  const drive = new BeaconWarpDrive(null);

  const disabled = { id: 'b-off', enabled: false, position: new THREE.Vector3(0, 0, -50000) };
  assert.deepEqual(drive.engage(disabled, { flight }), { ok: false, reason: 'disabled' });

  const tooClose = { id: 'b-near', enabled: true, position: new THREE.Vector3(0, 0, -(BEACON_MIN_WARP_DISTANCE - 100)) };
  assert.deepEqual(drive.engage(tooClose, { flight }), { ok: false, reason: 'too-close' });

  const blocker = { position: new THREE.Vector3(0, 0, -25000), radius: 4000, floorRadius: 4200, collidable: true };
  const hidden = { id: 'b-hidden', enabled: true, position: new THREE.Vector3(0, 0, -80000) };
  assert.deepEqual(drive.engage(hidden, { flight, bodies: [blocker] }), { ok: false, reason: 'obstructed' });
  assert.equal(drive.phase, BEACON_WARP_PHASE.IDLE);
});

test('BeaconWarpDrive aligns off-axis ship, charges with ceremony, warps, and arrives at standoff', () => {
  const flight = createFlight();
  const drive = new BeaconWarpDrive(null);
  // Beacon sits 120° off to the right/rear (ship initially faces -Z)
  const targetPos = new THREE.Vector3(86600, 12000, 50000);
  const beacon = { id: 'b-offaxis', name: 'Off-Axis Relay', enabled: true, position: targetPos.clone() };

  const res = drive.engage(beacon, { flight });
  assert.equal(res.ok, true);
  assert.equal(drive.phase, BEACON_WARP_PHASE.ALIGNING);

  const dt = 1 / 60;
  let sawCharging = false;
  let chargeDuration = 0;
  let sawWarping = false;
  let arrived = false;
  let peakSpeed = 0;

  for (let i = 0; i < 60 * 20; i++) {
    const st = drive.update(dt, { flight });
    if (st.charging) {
      sawCharging = true;
      chargeDuration += dt;
    }
    if (st.warping) {
      sawWarping = true;
      peakSpeed = Math.max(peakSpeed, st.extraSpeed);
    }
    if (st.autopilotInput) {
      flight.update(dt, st.autopilotInput);
    }
    if (st.events.arrived) {
      arrived = true;
      break;
    }
  }

  assert.equal(sawCharging, true, 'should pass through CHARGING ceremony');
  assert.ok(
    chargeDuration >= BEACON_WARP_CHARGE_TIME - 0.1,
    `expected ~${BEACON_WARP_CHARGE_TIME}s charge ceremony, got ${chargeDuration.toFixed(2)}s`
  );
  assert.equal(sawWarping, true, 'should enter WARPING phase');
  assert.equal(arrived, true, 'should arrive cleanly at beacon');
  assert.equal(drive.phase, BEACON_WARP_PHASE.IDLE);
  assert.ok(peakSpeed > 10000, `expected high warp speed, got ${peakSpeed}`);

  const distToBeacon = flight.position.distanceTo(targetPos);
  assert.ok(
    Math.abs(distToBeacon - BEACON_ARRIVAL_STANDOFF) < 15,
    `expected arrival near ${BEACON_ARRIVAL_STANDOFF}u standoff, got ${distToBeacon.toFixed(2)}u`
  );

  // Ship nose should be aimed cleanly at the beacon on arrival
  const fwd = flight.getForward();
  const toBeacon = targetPos.clone().sub(flight.position).normalize();
  const errDeg = THREE.MathUtils.radToDeg(fwd.angleTo(toBeacon));
  assert.ok(errDeg < 2.0, `expected ship nose aligned to beacon on arrival, got ${errDeg.toFixed(2)}°`);
});

test('BeaconWarpDrive preserves exact arrival across 0.62 AU jump with floating-origin rebasing', () => {
  const flight = createFlight();
  const drive = new BeaconWarpDrive(null);
  const worldOffset = new THREE.Vector3();
  const beaconPos = new THREE.Vector3(0, 0, -9.3e9); // ~0.62 AU straight ahead
  const beacon = { id: 'b-far', name: 'Thalassa Outpost', enabled: true, position: beaconPos };

  const res = drive.engage(beacon, { flight });
  assert.equal(res.ok, true);
  assert.equal(drive.phase, BEACON_WARP_PHASE.CHARGING);

  const dt = 1 / 60;
  let rebases = 0;
  let arrived = false;
  for (let i = 0; i < 60 * 15; i++) {
    const st = drive.update(dt, { flight });
    if (flight.position.length() > 4000) {
      const shift = flight.position.clone().negate();
      flight.position.set(0, 0, 0);
      drive.shiftFrame(shift);
      beaconPos.add(shift);
      worldOffset.add(shift);
      rebases++;
    }
    if (st.autopilotInput) {
      flight.update(dt, st.autopilotInput);
    }
    if (st.events.arrived) {
      arrived = true;
      break;
    }
  }

  assert.equal(arrived, true, 'expected 0.62 AU jump to finish cleanly');
  assert.ok(rebases > 10, `expected floating-origin rebases during AU jump, got ${rebases}`);
  const finalDist = flight.position.distanceTo(beaconPos);
  assert.ok(
    Math.abs(finalDist - BEACON_ARRIVAL_STANDOFF) < 5,
    `expected exact standoff after AU jump with rebasing, got ${finalDist.toFixed(3)}u`
  );
});

test('BeaconWarpDrive cancel() aborts alignment/charge cleanly and evaluateWarpCurve is symmetric', () => {
  assert.equal(evaluateWarpCurve(0, 10), 0);
  assert.equal(evaluateWarpCurve(1, 10), 1);
  assert.ok(Math.abs(evaluateWarpCurve(0.5, 10) - 0.5) < 1e-9);
  assert.ok(Math.abs(evaluateWarpCurve(0.2, 10) + evaluateWarpCurve(0.8, 10) - 1) < 1e-9);

  const flight = createFlight();
  const drive = new BeaconWarpDrive(null);
  const beacon = { id: 'b-cancel', enabled: true, position: new THREE.Vector3(0, 0, -50000) };
  drive.engage(beacon, { flight });
  assert.equal(drive.phase, BEACON_WARP_PHASE.CHARGING);
  assert.equal(drive.cancel(), true);
  assert.equal(drive.phase, BEACON_WARP_PHASE.IDLE);
  const st = drive.update(1 / 60, { flight });
  assert.equal(st.events.chargeCancelled, true);
});

test('InputManager triggers warp interaction on KeyF and ignores Shift for manual free-fly warp', () => {
  const createTarget = () => {
    const listeners = new Map();
    return {
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event) {
        for (const fn of listeners.get(type) || []) fn(event);
      }
    };
  };

  const mockWindow = createTarget();
  const mockDocument = createTarget();
  const mockCanvas = createTarget();
  mockDocument.pointerLockElement = null;

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  globalThis.window = mockWindow;
  globalThis.document = mockDocument;

  try {
    let warpTriggers = 0;
    const input = new InputManager({
      canvas: mockCanvas,
      onWarpTrigger: () => {
        warpTriggers++;
      }
    });
    input.setMode('flight');

    // Shift must NOT trigger manual warp
    mockWindow.dispatch('keydown', { code: 'ShiftLeft', repeat: false, preventDefault: () => {} });
    mockWindow.dispatch('keydown', { code: 'ShiftRight', repeat: false, preventDefault: () => {} });
    assert.equal(warpTriggers, 0);
    assert.equal(input.getState().hyperspeed, undefined);

    // Pressing F triggers beacon warp interaction (once per press, ignores key repeat)
    mockWindow.dispatch('keydown', { code: 'KeyF', repeat: false, preventDefault: () => {} });
    mockWindow.dispatch('keydown', { code: 'KeyF', repeat: true, preventDefault: () => {} });
    assert.equal(warpTriggers, 1);

    // Unlocked mouse position is tracked for hovering HUD beacons
    mockDocument.dispatch('mousemove', { clientX: 640, clientY: 360 });
    assert.deepEqual(input.getPointerPos(), { x: 640, y: 360 });
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  }
});

test('every playable map has enabled warp beacons per site with clear inter-beacon line of sight', () => {
  for (const map of MAPS) {
    const resolved = resolveMapAnchors(map);
    const bodies = resolved.celestials.map((c) => ({
      position: new THREE.Vector3(...c.pos),
      radius: c.spec.radius,
      floorRadius: c.spec.radius * (c.spec.atmosphereFloorScale ?? 1.028),
      collidable: c.spec.collidable ?? true
    }));

    const warpBeacons = [];
    for (const s of resolved.sites) {
      const siteWarpBeacons = (s.site.beacons || []).filter((b) => b.kind === 'warp' && b.enabled !== false);
      assert.ok(
        siteWarpBeacons.length >= 1,
        `map "${map.id}" site "${s.site.id}" is missing an enabled warp beacon`
      );
      for (const b of siteWarpBeacons) {
        warpBeacons.push({
          id: b.id,
          pos: new THREE.Vector3(s.pos[0] + b.pos[0], s.pos[1] + b.pos[1], s.pos[2] + b.pos[2])
        });
      }
    }

    assert.ok(warpBeacons.length >= 2, `map "${map.id}" should have at least 2 warp beacons`);

    for (let i = 0; i < warpBeacons.length; i++) {
      for (let j = i + 1; j < warpBeacons.length; j++) {
        const a = warpBeacons[i];
        const b = warpBeacons[j];
        const dist = a.pos.distanceTo(b.pos);
        assert.ok(
          dist >= BEACON_MIN_WARP_DISTANCE,
          `beacons "${a.id}" and "${b.id}" in "${map.id}" are too close (${dist.toFixed(0)}u)`
        );
        assert.equal(
          isBeaconLineOfSightClear(a.pos, b.pos, bodies),
          true,
          `beacons "${a.id}" and "${b.id}" in "${map.id}" are blocked by a celestial body`
        );
      }
    }
  }
});
