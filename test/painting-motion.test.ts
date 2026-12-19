import assert from 'node:assert/strict';
import test from 'node:test';
import { boatMotion } from '../src/renderer/painting/boats.ts';
import { butterflyFlight } from '../src/renderer/painting/butterfly.ts';
import { hitsBank, type FoliageMesh } from '../src/renderer/painting/foliage.ts';
import type { Host } from '../src/renderer/painting/plants.ts';
import { waveMesh } from '../src/renderer/painting/waves.ts';

void test('taps follow a swaying reed and reach the water it uncovers', () => {
  const bank: FoliageMesh = {
    x: 90,
    y: 680,
    w: 12,
    h: 12,
    points: new Float32Array([0, -2, 0, 0, 1, 0, 0, 0]),
    poses: new Float32Array([1, 0, 0, 3, 0, 1, 0, 6, 3, 6, 0, 1]),
    ranges: [{ start: 0, end: 8, radius: 3 }],
  };
  const base = new Uint8ClampedArray(bank.w * bank.h * 4);
  base[(10 * bank.w + 3) * 4 + 3] = 255;
  assert.ok(hitsBank(bank, base, 93, 684));
  assert.ok(!hitsBank(bank, base, 97, 684));
  bank.poses[3] = 7.5;
  assert.ok(!hitsBank(bank, base, 93, 684), 'the old tip no longer intercepts taps');
  assert.ok(hitsBank(bank, base, 97.9, 684));
  assert.ok(hitsBank(bank, base, 98, 684), 'both pixels of a subpixel tip are covered');
  assert.ok(hitsBank(bank, base, 93, 690), 'the fixed shoreline stays interactive');
  assert.ok(!hitsBank(bank, base, 89.9, 684));
});

void test('the hull follows the swell without jumping between overlapping crests', () => {
  for (const lake of [false, true]) {
    const horizon = lake ? 610 : 556;
    const step = 1536 / 840;
    const waves = waveMesh(lake, horizon, 840, Math.ceil((1024 - horizon) / step), step);
    const boats = lake
      ? [boatMotion(true, 979, 811, 0.91, 0)]
      : [boatMotion(false, 511, 626, 0.305, 3.8), boatMotion(false, 671, 718, 0.562, 0.5)];
    let time = 1.4;
    const wind = () => 0.22 * Math.sin(time);
    waves.update(time);
    const last = boats.map(move => move(time, 0, waves.swell, wind));
    const heights = last.map(({ y }) => y);
    const travel = boats.map(() => 0);
    for (let frame = 0; frame < 360; frame++) {
      const dt = frame < 180 ? 1 / 30 : 1 / 20;
      time += dt;
      waves.update(time);
      for (const [i, move] of boats.entries()) {
        const previous = last[i];
        const start = heights[i];
        assert.ok(previous && start !== undefined);
        const pose = move(time, dt, waves.swell, wind);
        assert.ok(Math.hypot(pose.x - previous.x, pose.y - previous.y) < 16 * dt);
        assert.ok(Math.abs(pose.angle - previous.angle) < 0.17 * dt);
        travel[i] = Math.max(travel[i] ?? 0, Math.abs(pose.y - start));
        last[i] = pose;
      }
    }
    assert.ok(
      travel.every(distance => distance > 1),
      'each boat still rises and falls',
    );
  }
});

void test('butterflies take off, turn, avoid the pointer and land on swaying flowers', () => {
  for (const [x, size] of [
    [310, 1.06],
    [1158, 0.77],
  ] as const) {
    const stem: Host = { x, tipX: x, tipY: 800, homeY: 800, h: 100, r: 15, tilt: 0 };
    const flight = butterflyFlight(stem, 0, size);
    let last = flight(0, 0, null);
    let top = last.y;
    for (let frame = 1; frame <= 630; frame++) {
      const time = frame / 30;
      stem.tipX = x + 23 * Math.sin(2 * time);
      stem.tilt = 0.2 * Math.sin(2 * time);
      const pointer = frame >= 70 && frame < 88 ? { x: last.x, y: last.y, vx: 450 } : null;
      const next = flight(time, 1 / 30, pointer);
      assert.ok(Math.hypot(next.x - last.x, next.y - last.y) < 7, 'no abrupt change of position');
      assert.ok(Math.abs(next.theta - last.theta) < 0.1, 'no abrupt turn');
      assert.ok(next.flap > 0 && next.flap < Math.PI / 2);
      if (frame === 180) {
        const home = stem.tipX;
        stem.tipX += 50;
        assert.equal(flight(time, 0, null).x, next.x, 'mid-flight is independent of the stem');
        stem.tipX = home;
      }
      if (frame === 450) assert.equal(next.x, stem.tipX, 'perched on the moving tip');
      top = Math.min(top, next.y);
      last = next;
    }
    assert.ok(top < stem.homeY - 100, 'flies above the flower bank');
  }
});
