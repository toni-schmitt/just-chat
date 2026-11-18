import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readSetup, saveSetup, selectedProviders } from '../desktop/setup.js';

test('setup resumes after restart and an incomplete account selection cannot unlock chats', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'just-chat-setup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = await readSetup(directory);
  assert.equal(initial.step, 'welcome');
  assert.deepEqual(initial.confirmed, []);
  const pending = { step: 'connect', selected: ['claude', 'mistral'], confirmed: ['claude'] };
  await saveSetup(directory, pending);
  assert.deepEqual(await readSetup(directory), pending);
  await saveSetup(directory, { ...pending, step: 'complete' });
  assert.deepEqual(await readSetup(directory), pending);
  const complete = { ...pending, step: 'complete', confirmed: pending.selected };
  await saveSetup(directory, complete);
  assert.deepEqual(await readSetup(directory), complete);
  await writeFile(path.join(directory, 'provider-setup.json'), '{');
  assert.deepEqual(await readSetup(directory), initial);
});

test('selection allows a subset of known providers and rejects empty or unknown choices', () => {
  assert.deepEqual(selectedProviders(['mistral', 'claude', 'claude']), ['claude', 'mistral']);
  for (const selection of [[], ['unknown'], 'claude', null]) {
    assert.throws(() => selectedProviders(selection), /Select at least one/);
  }
});
