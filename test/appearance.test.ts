import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readAppearance, saveAppearance } from '../src/desktop/appearance.ts';
import { type AppearanceMode } from '../src/shared/models.ts';

void test('appearance survives restart and invalid changes preserve the current choice', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'just-chat-appearance-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  assert.equal(await readAppearance(directory), 'system');
  const validModes: readonly AppearanceMode[] = ['light', 'dark', 'system'];
  for (const mode of validModes) {
    await saveAppearance(directory, mode);
    assert.equal(await readAppearance(directory), mode);
    await assert.rejects(saveAppearance(directory, 'unknown'));
    assert.equal(await readAppearance(directory), mode);
  }
  for (const invalid of ['{', '"obsolete"', 'null']) {
    await writeFile(path.join(directory, 'appearance.json'), invalid);
    assert.equal(await readAppearance(directory), 'system');
  }
});
