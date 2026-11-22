import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readSetup, saveSetup } from '../src/desktop/setup.ts';
import { CLAUDE_ID } from '../src/shared/ids.ts';
import { type SetupState } from '../src/shared/models.ts';

void test('setup preserves confirmed accounts and migrates the old provider selection step', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'just-chat-setup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = await readSetup(directory);
  assert.deepEqual(initial, { step: 'welcome', confirmed: [] });

  await writeFile(
    path.join(directory, 'provider-setup.json'),
    JSON.stringify({ step: 'choose', selected: ['claude', 'mistral'], confirmed: ['claude'] }),
  );
  assert.deepEqual(await readSetup(directory), { step: 'connect', confirmed: [CLAUDE_ID] });

  const complete: SetupState = { step: 'complete', confirmed: [] };
  await saveSetup(directory, complete);
  assert.deepEqual(await readSetup(directory), complete);
  await writeFile(path.join(directory, 'provider-setup.json'), '{');
  assert.deepEqual(await readSetup(directory), initial);
});
