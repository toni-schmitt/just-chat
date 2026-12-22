import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import test from 'node:test';
import { dockPlayback, type DockUpdate } from '../src/desktop/dock-playback.ts';

const lake = { scene: 'lake', style: 'painting', theme: 'sunrise', motion: true } as const;

function playback(draw: DockUpdate, isPackaged = false) {
  const app = Object.assign(new EventEmitter(), { isPackaged });
  const power = new EventEmitter();
  const dock = dockPlayback(path.resolve(import.meta.dirname, '..'), app, power, draw);
  return { app, power, dock };
}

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
