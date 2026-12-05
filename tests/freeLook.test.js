import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { CameraRig } from '../src/flight/cameraRig.js';
import { FlightController } from '../src/flight/flightController.js';
import { InputManager } from '../src/input/inputManager.js';

function createFlightFixture({ boost = false } = {}) {
  const flight = new FlightController({
    cruiseSpeed: 46,
    boostSpeed: 92,
    yawRate: 1.5,
    pitchRate: 1.3,
    rollRate: 2.5,
    maxBank: 0.7
  });
  flight.resetPosition({ position: [0, 0, 0], yaw: 0, pitch: 0, roll: 0 });
  if (boost) flight.engageFullThrottle();
  const camera = new THREE.PerspectiveCamera(58, 16 / 9, 0.25, 22000);
  const rig = new CameraRig(camera);
  rig.setMode('flight');
  rig.snapToFlight(flight, 58);
  return { flight, camera, rig };
}

function stepSimulation(flight, rig, input, steps, { dt = 1 / 60, startTime = 0, aimQuat = null } = {}) {
  let time = startTime;
  const dists = [];
  for (let i = 0; i < steps; i++) {
    time += dt;
    flight.update(dt, input);
    rig.update(dt, time, flight, flight.isBoosting, 58, null, null, aimQuat);
    dists.push(rig.camera.position.distanceTo(flight.position));
  }
  return { time, dists };
}

function getCameraForward(camera) {
  return new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
}

for (const useAimCam of [true, false]) {
  for (const fps of [30, 60, 144]) {
    test(`pressing/releasing Alt without mouse movement causes zero shift (${useAimCam ? 'aim-led' : 'chase'} @ ${fps}fps)`, () => {
      const { flight, camera, rig } = createFlightFixture();
      const straightInput = { steerX: 0, steerY: 0, throttle: 0, strafe: 0, roll: 0 };
      const dt = 1 / fps;
      const aimQuat = useAimCam ? flight.bodyQuaternion : null;

      // Settle into steady cruise flight (~3 seconds)
      let { time } = stepSimulation(flight, rig, straightInput, fps * 3, { dt, aimQuat });
      const relBefore = camera.position.clone().sub(flight.position);
      const dirBefore = getCameraForward(camera);

      // Press and hold Alt without moving the mouse: verify BOTH frame 1 and after 0.5 s
      rig.setFreeLookActive(true);
      ({ time } = stepSimulation(flight, rig, straightInput, 1, { dt, startTime: time, aimQuat }));
      const relFrame1 = camera.position.clone().sub(flight.position);
      const dirFrame1 = getCameraForward(camera);
      assert.ok(
        relFrame1.distanceTo(relBefore) < 0.005,
        `Alt frame 1 shifted camera position by ${relFrame1.distanceTo(relBefore).toFixed(5)} u`
      );
      const frame1AngleDeg = THREE.MathUtils.radToDeg(dirBefore.angleTo(dirFrame1));
      assert.ok(frame1AngleDeg < 0.005, `Alt frame 1 shifted camera angle by ${frame1AngleDeg.toFixed(5)}°`);

      ({ time } = stepSimulation(flight, rig, straightInput, Math.round(fps * 0.5), { dt, startTime: time, aimQuat }));
      const relDuring = camera.position.clone().sub(flight.position);
      const dirDuring = getCameraForward(camera);
      assert.ok(
        relDuring.distanceTo(relBefore) < 0.005,
        `Sustained Alt hold shifted camera position by ${relDuring.distanceTo(relBefore).toFixed(5)} u`
      );
      const holdAngleDeg = THREE.MathUtils.radToDeg(dirBefore.angleTo(dirDuring));
      assert.ok(holdAngleDeg < 0.005, `Sustained Alt hold shifted camera angle by ${holdAngleDeg.toFixed(5)}°`);

      // Release Alt without having moved the mouse: verify BOTH frame 1 and after settling
      rig.setFreeLookActive(false);
      ({ time } = stepSimulation(flight, rig, straightInput, 1, { dt, startTime: time, aimQuat }));
      const relRelFrame1 = camera.position.clone().sub(flight.position);
      const dirRelFrame1 = getCameraForward(camera);
      assert.ok(
        relRelFrame1.distanceTo(relBefore) < 0.005,
        `Alt release frame 1 shifted camera position by ${relRelFrame1.distanceTo(relBefore).toFixed(5)} u`
      );
      const relFrame1AngleDeg = THREE.MathUtils.radToDeg(dirBefore.angleTo(dirRelFrame1));
      assert.ok(relFrame1AngleDeg < 0.005, `Alt release frame 1 shifted camera angle by ${relFrame1AngleDeg.toFixed(5)}°`);

      ({ time } = stepSimulation(flight, rig, straightInput, Math.round(fps * 0.5), { dt, startTime: time, aimQuat }));
      const relAfter = camera.position.clone().sub(flight.position);
      const dirAfter = getCameraForward(camera);
      assert.ok(
        relAfter.distanceTo(relBefore) < 0.005,
        `Post-release settled camera shifted by ${relAfter.distanceTo(relBefore).toFixed(5)} u`
      );
      const releaseAngleDeg = THREE.MathUtils.radToDeg(dirBefore.angleTo(dirAfter));
      assert.ok(releaseAngleDeg < 0.005, `Post-release settled camera angle shifted by ${releaseAngleDeg.toFixed(5)}°`);
    });
  }
}

for (const useAimCam of [true, false]) {
  test(`first-frame mouse flick on Alt press stays strictly on orbit sphere (${useAimCam ? 'aim-led' : 'chase'})`, () => {
    const { flight, camera, rig } = createFlightFixture();
    const straightInput = { steerX: 0, steerY: 0, throttle: 0, strafe: 0, roll: 0 };
    const dt = 1 / 60;
    const aimQuat = useAimCam ? flight.bodyQuaternion : null;

    let { time } = stepSimulation(flight, rig, straightInput, 180, { dt, aimQuat });
    const baseDist = camera.position.distanceTo(flight.position);

    // Press Alt and flick ~45° horizontally on the very same frame
    rig.setFreeLookActive(true);
    rig.addFreeLook(175, 0);
    const flickRun = stepSimulation(flight, rig, straightInput, 25, { dt, startTime: time, aimQuat });

    // Distance to ship must stay constant on the sphere (zero inward chord cut)
    for (let i = 0; i < flickRun.dists.length; i++) {
      const err = Math.abs(flickRun.dists[i] - baseDist);
      assert.ok(
        err < 0.05,
        `frame ${i + 1} after simultaneous Alt+flick deviated from orbit radius by ${err.toFixed(4)} u`
      );
    }
  });

  test(`snap-back exit handoff has zero visible pixel pop at 1440p (${useAimCam ? 'aim-led' : 'chase'})`, () => {
    const { flight, camera, rig } = createFlightFixture();
    const straightInput = { steerX: 0, steerY: 0, throttle: 0, strafe: 0, roll: 0 };
    const dt = 1 / 60;
    const aimQuat = useAimCam ? flight.bodyQuaternion : null;
    // 58° vertical FOV at 1440p -> focal length ~1299 px
    const focalPx1440 = 720 / Math.tan(THREE.MathUtils.degToRad(58 * 0.5));

    let { time } = stepSimulation(flight, rig, straightInput, 180, { dt, aimQuat });
    rig.setFreeLookActive(true);
    rig.addFreeLook(350, 0); // ~90° orbit
    ({ time } = stepSimulation(flight, rig, straightInput, 30, { dt, startTime: time, aimQuat }));
    rig.setFreeLookActive(false);

    // Step until free-look finishes settling and record the exact exit frame's gaze jump
    let prevDir = getCameraForward(camera);
    let wasInFreeLook = rig._inFreeLook;
    let exitStepPx = null;
    for (let i = 0; i < 120; i++) {
      time += dt;
      flight.update(dt, straightInput);
      rig.update(dt, time, flight, flight.isBoosting, 58, null, null, aimQuat);
      const dir = getCameraForward(camera);
      const stepPx = prevDir.angleTo(dir) * focalPx1440;
      if (wasInFreeLook && !rig._inFreeLook) {
        exitStepPx = stepPx;
        break;
      }
      wasInFreeLook = rig._inFreeLook;
      prevDir = dir;
    }

    assert.ok(exitStepPx !== null, 'expected free-look to finish settling within 2 seconds');
    assert.ok(
      exitStepPx < 0.1,
      `exit frame produced a ${exitStepPx.toFixed(3)} px gaze pop at 1440p (expected < 0.1 px)`
    );
  });
}

test('CameraRig orbits around the natural pivot above the ship and snaps quickly back along shortest arc without hull clipping', () => {
  const { flight, camera, rig } = createFlightFixture();
  const straightInput = { steerX: 0, steerY: 0, throttle: 0, strafe: 0, roll: 0 };
  const aimQuat = flight.bodyQuaternion;

  // Settle in normal aim-led flight
  let { time } = stepSimulation(flight, rig, straightInput, 30, { aimQuat });
  const chaseRelBefore = camera.position.clone().sub(flight.position);
  const baseRadius = chaseRelBefore.length();
  assert.ok(chaseRelBefore.z > 20, 'chase camera starts behind the ship (+Z)');

  // Enter free-look and orbit 90° horizontally (no vertical input -> height stays constant)
  rig.setFreeLookActive(true);
  const pxFor90 = Math.round((Math.PI * 0.5) / 0.0045);
  rig.addFreeLook(pxFor90, 0);
  ({ time } = stepSimulation(flight, rig, straightInput, 20, { startTime: time, aimQuat }));

  const rel90 = camera.position.clone().sub(flight.position);
  assert.ok(rel90.x < -baseRadius * 0.85, `expected camera on ship left flank (-X), got x=${rel90.x.toFixed(2)}`);
  assert.ok(Math.abs(rel90.z) < 4, `expected camera near ship flank (z≈0), got z=${rel90.z.toFixed(2)}`);
  assert.ok(
    Math.abs(rel90.y - chaseRelBefore.y) < 0.15,
    `horizontal orbit should preserve camera height (${chaseRelBefore.y.toFixed(2)}), got ${rel90.y.toFixed(2)}`
  );

  // Continue orbiting another 90° to 180° (in front of the ship's nose)
  rig.addFreeLook(pxFor90, 0);
  ({ time } = stepSimulation(flight, rig, straightInput, 25, { startTime: time, aimQuat }));
  const rel180 = camera.position.clone().sub(flight.position);
  assert.ok(rel180.z < -baseRadius * 0.85, `expected camera in front of ship (-Z), got z=${rel180.z.toFixed(2)}`);

  // Pitch up (positive dy = look upward -> camera drops below ship) and clamp near pole
  rig.addFreeLook(0, 5000);
  ({ time } = stepSimulation(flight, rig, straightInput, 25, { startTime: time, aimQuat }));
  const relLow = camera.position.clone().sub(flight.position);
  assert.ok(relLow.y < -baseRadius * 0.75, `expected camera below ship looking up, got y=${relLow.y.toFixed(2)}`);

  // Spin an extra full 360° + 90° so total yaw is well past 2π, then release Alt
  rig.addFreeLook(pxFor90 * 5, 0);
  ({ time } = stepSimulation(flight, rig, straightInput, 15, { startTime: time, aimQuat }));
  rig.setFreeLookActive(false);

  // Shortest-arc wrap should bring smoothFreeLookYaw into [-π, π]
  assert.ok(
    Math.abs(rig.smoothFreeLookYaw) <= Math.PI + 1e-6,
    `expected wrapped snap-back yaw in [-π, π], got ${rig.smoothFreeLookYaw}`
  );

  // Snap-back should complete swiftly (~0.4s) and NEVER cut through the ship hull
  const snapRun = stepSimulation(flight, rig, straightInput, 30, { startTime: time, aimQuat });
  const minDistDuringSnap = Math.min(...snapRun.dists);
  assert.ok(
    minDistDuringSnap > baseRadius * 0.8,
    `camera clipped near ship during snap-back (minDist=${minDistDuringSnap.toFixed(2)}, base=${baseRadius.toFixed(2)})`
  );

  // After 0.5s (30 frames), camera should be cleanly back behind the ship at chase framing
  const chaseRelAfter = camera.position.clone().sub(flight.position);
  assert.ok(
    chaseRelAfter.distanceTo(chaseRelBefore) < 0.8,
    `expected camera snapped back to chase offset (${chaseRelBefore.toArray()}), got (${chaseRelAfter.toArray()})`
  );
  // Ship heading must be completely unchanged throughout
  const forward = flight.getForward();
  assert.ok(forward.distanceTo(new THREE.Vector3(0, 0, -1)) < 1e-6, 'ship heading should remain unchanged');
});

test('InputManager routes mouse travel to free-look while Alt/Option is held without steering the ship', () => {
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
    const input = new InputManager({ canvas: mockCanvas });
    input.setMode('flight');

    // Simulate pointer lock engaged
    mockDocument.pointerLockElement = mockCanvas;
    mockDocument.dispatch('pointerlockchange', {});
    assert.equal(input.pointerLocked, true);

    // Normal mouse move feeds steering delta
    mockDocument.dispatch('mousemove', { movementX: 150, movementY: -20, altKey: false, isTrusted: false });
    assert.deepEqual(input.consumeMouseDelta(), { dx: 150, dy: -20 });
    assert.equal(input.getState().freeLook, false);

    // Hold Left Alt / Option: mouse movement routes to free-look, NOT steering
    let prevented = false;
    mockWindow.dispatch('keydown', {
      code: 'AltLeft',
      repeat: false,
      preventDefault: () => {
        prevented = true;
      }
    });
    assert.equal(prevented, true);

    mockDocument.dispatch('mousemove', { movementX: 80, movementY: -40, altKey: true, isTrusted: false });
    const stateWhileAlt = input.getState();
    assert.equal(stateWhileAlt.freeLook, true);
    assert.deepEqual(input.consumeMouseDelta(), { dx: 0, dy: 0 });

    const delta = input.consumeFreeLookDelta();
    assert.equal(delta.dx, 80);
    assert.equal(delta.dy, 40); // movementY -40 with invertY=false -> +40 look up
    assert.deepEqual(input.consumeFreeLookDelta(), { dx: 0, dy: 0 });

    // Keyboard throttle (W) still works while holding Alt
    mockWindow.dispatch('keydown', { code: 'KeyW', repeat: false, preventDefault: () => {} });
    assert.equal(input.getState().throttle, 1);

    // Release Alt: freeLook turns off
    mockWindow.dispatch('keyup', { code: 'AltLeft', preventDefault: () => {} });
    assert.equal(input.getState().freeLook, false);

    // Right Option/Alt also activates free-look and respects invertY
    input.invertY = true;
    mockWindow.dispatch('keydown', { code: 'AltRight', repeat: false, preventDefault: () => {} });
    mockDocument.dispatch('mousemove', { movementX: 25, movementY: -40, altKey: true, isTrusted: false });
    assert.equal(input.getState().freeLook, true);
    assert.deepEqual(input.consumeFreeLookDelta(), { dx: 25, dy: -40 });

    // Window blur cleanly clears free-look
    mockWindow.dispatch('blur', {});
    assert.equal(input.getState().freeLook, false);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  }
});
