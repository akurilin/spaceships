import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clusterScreenMarkers,
  placeRectWithoutOverlap,
  rectsOverlap,
  isNearWarpAnchor
} from '../src/ui/hudMarkerLayout.js';
import { InputManager } from '../src/input/inputManager.js';

test('clusterScreenMarkers merges tight sightline beacons and preserves separate ones', () => {
  // Simulates looking back from Thalassa (0.62 AU): Helios-4 and Vespera sit 3px apart
  const items = [
    { id: 'warp-vespera-wake', sx: 642, sy: 361, dist: 9.27e9, priority: 10 },
    { id: 'warp-helios-4', sx: 640, sy: 360, dist: 9.26e9, priority: 10 },
    { id: 'warp-far-left', sx: 180, sy: 300, dist: 1.5e7, priority: 10 }
  ];

  const clusters = clusterScreenMarkers(items, 40);
  assert.equal(clusters.length, 2);

  const merged = clusters.find((c) => c.members.length === 2);
  assert.ok(merged, 'expected overlapping beacons to merge into a 2-member cluster');
  assert.equal(merged.members[0].id, 'warp-helios-4');
  assert.equal(merged.members[1].id, 'warp-vespera-wake');
  assert.equal(merged.id, 'cluster:warp-helios-4|warp-vespera-wake');
  assert.ok(Math.abs(merged.x - 641) < 0.01);
  assert.ok(Math.abs(merged.y - 360.5) < 0.01);

  const single = clusters.find((c) => c.members.length === 1);
  assert.equal(single.id, 'warp-far-left');
});

test('placeRectWithoutOverlap stacks multiple colliding labels into one clean non-overlapping column', () => {
  const occupied = [];
  const desired = [
    { left: 600, top: 350, width: 180, height: 32 },
    { left: 604, top: 354, width: 175, height: 32 },
    { left: 598, top: 356, width: 185, height: 32 },
    { left: 602, top: 352, width: 170, height: 32 }
  ];

  for (const box of desired) {
    const placed = placeRectWithoutOverlap(box, occupied, { gap: 6, minY: 16, maxY: 700 });
    for (const prev of occupied) {
      assert.equal(
        rectsOverlap(placed.rect, prev, 0),
        false,
        `placed rect ${JSON.stringify(placed.rect)} overlapped ${JSON.stringify(prev)}`
      );
    }
    assert.ok(placed.rect.top >= 16 && placed.rect.bottom <= 700);
    occupied.push(placed.rect);
  }
});

test('isNearWarpAnchor suppresses celestial markers sitting directly behind a warp beacon', () => {
  const anchors = [{ id: 'cluster:a|b', x: 640, y: 360 }];
  assert.equal(isNearWarpAnchor(642, 363, anchors), true);
  assert.equal(isNearWarpAnchor(675, 360, anchors), true);
  assert.equal(isNearWarpAnchor(760, 360, anchors), false);
});

test('InputManager handles Tab to cycle hovered cluster targets without leaking browser focus', () => {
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
    let cycles = 0;
    let prevented = 0;
    const input = new InputManager({
      canvas: mockCanvas,
      onCycleTarget: () => {
        cycles++;
      }
    });
    input.setMode('flight');

    mockWindow.dispatch('keydown', { code: 'Tab', repeat: false, preventDefault: () => prevented++ });
    mockWindow.dispatch('keydown', { code: 'Tab', repeat: true, preventDefault: () => prevented++ });
    assert.equal(cycles, 1);
    assert.equal(prevented, 2);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  }
});
