import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import test from 'node:test';
import { dockPlayback, type DockUpdate } from '../src/desktop/dock-playback.ts';
import { dockPhotoSize } from '../src/shared/ipc.ts';

const lake = { scene: 'lake', style: 'painting', theme: 'sunrise', motion: true } as const;

function playback(draw: DockUpdate, isPackaged = false) {
  const app = Object.assign(new EventEmitter(), { isPackaged });
  const power = new EventEmitter();
  const dock = dockPlayback(path.resolve(import.meta.dirname, '..'), app, power, draw);
  return { app, power, dock };
}

function watchRates() {
  const rates: number[] = [];
  const controller = playback((...args) => {
    rates.push(args[0]);
  });
  return { ...controller, rates };
}

void test('the Dock runs at 6 fps and speeds up to 12 fps only while replying', () => {
  const { dock, rates } = watchRates();
  dock.select(lake);
  dock.setReplying(true);
  dock.setReplying(false);
  assert.deepEqual(rates, [6, 12, 6]);
});

void test('a still Dock icon stays still when a reply starts', () => {
  const { dock, rates } = watchRates();
  dock.select({ ...lake, motion: false });
  dock.setReplying(true);
  assert.deepEqual(rates, [0]);
});

void test('Dock playback resumes only after the Mac is awake and unlocked', () => {
  const { power, dock, rates } = watchRates();
  dock.select(lake);
  power.emit('suspend');
  assert.equal(rates.at(-1), 0);
  power.emit('lock-screen');
  dock.setReplying(true);
  power.emit('resume');
  assert.equal(rates.at(-1), 0);
  power.emit('unlock-screen');
  assert.equal(rates.at(-1), 12);
});

void test('quitting stops the Dock even during a reply', () => {
  const { app, dock, rates } = watchRates();
  dock.select(lake);
  dock.setReplying(true);
  app.emit('will-quit');
  assert.equal(rates.at(-1), 0);
});

void test('only a packaged app asks the Dock to save the selected photo', () => {
  const pixels = new Uint8Array(dockPhotoSize ** 2 * 4);
  pixels.fill(255);
  for (const packaged of [true, false]) {
    const updates: unknown[] = [];
    const { dock } = playback((_, ...art) => {
      updates.push(art);
    }, packaged);
    dock.select({ scene: 'photo', pixels, motion: false });
    assert.deepEqual(updates, [[Buffer.from(pixels), true, packaged]]);
  }
});

void test('a rejected replacement leaves the current Dock animation responsive to screen lock', t => {
  t.mock.method(console, 'warn', () => undefined);
  const rates: number[] = [];
  const { dock, power } = playback((rate, ...art) => {
    if (art.length && rates.length) throw new Error('Artwork unavailable');
    rates.push(rate);
  });
  dock.select(lake);
  dock.select({ ...lake, theme: 'dusk', motion: false });
  power.emit('lock-screen');
  power.emit('unlock-screen');
  assert.deepEqual(rates, [6, 0, 6]);
});
