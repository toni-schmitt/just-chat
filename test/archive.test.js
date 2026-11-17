import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, readFile, writeFile, stat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Archive, newConversation, resumePrefix, mergeSnapshot, mergeSessionMessages, validateMessages, markdown } from '../desktop/archive.js';

const root = fileURLToPath(new URL('../.local/tooling/test-runs/', import.meta.url));
async function setup(t) {
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, 'archive-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const archive = new Archive(directory); await archive.init();
  return archive;
}

test('a conversation survives restart in a private, readable JSON file', async t => {
  const archive = await setup(t);
  const record = newConversation('claude');
  record.title = 'A private thought';
  record.messages = [{ role: 'user', content: 'Grüße 🌱\nA second line.' }, { role: 'assistant', content: 'Hello.' }];
  await archive.save(record);
  const reopened = new Archive(archive.directory);
  assert.deepEqual(await reopened.get(record.id), record);
  assert.equal((await reopened.list())[0].count, 2);
  assert.match(await readFile(archive.file(record.id), 'utf8'), /Grüße 🌱/);
  assert.equal((await stat(archive.file(record.id))).mode & 0o777, 0o600);
  assert.equal((await stat(archive.directory)).mode & 0o777, 0o700);
});

test('DOM virtualization retains captured history and streaming replaces the visible suffix', () => {
  const previous = [{ role: 'user', content: 'First' }, { role: 'assistant', content: 'One' }, { role: 'user', content: 'Second' }, { role: 'assistant', content: 'Part' }];
  const visible = [{ role: 'user', content: 'Second' }, { role: 'assistant', content: 'Partial response finished.' }];
  const result = mergeSessionMessages(previous, visible);
  assert.equal(result.length, 4);
  assert.equal(result[0].content, 'First');
  assert.equal(result[3].content, 'Partial response finished.');
  assert.equal(mergeSessionMessages(result, result).length, 4);
  assert.deepEqual(mergeSessionMessages(result, result.slice(0, 2)), result);
});

test('queued saves are atomic and retain the latest streamed snapshot', async t => {
  const archive = await setup(t);
  const record = newConversation('chatgpt');
  const saves = [];
  for (let index = 0; index < 12; index++) {
    record.messages = [{ role: 'assistant', content: `Chunk ${index}` }];
    saves.push(archive.save(record));
  }
  await Promise.all(saves);
  assert.equal((await archive.get(record.id)).messages[0].content, 'Chunk 11');
  assert.deepEqual(await readdir(archive.directory), [`${record.id}.json`]);
});

test('path traversal, unknown providers, and invalid message roles are rejected', async t => {
  const archive = await setup(t);
  assert.throws(() => archive.file('../config'), /Invalid/);
  assert.throws(() => newConversation('__proto__'), /Unknown provider/);
  assert.throws(() => validateMessages([{ role: 'system', content: 'Injected' }]), /Invalid message/);
  assert.throws(() => validateMessages([{ role: 'user', content: 'a'.repeat(2_000_001) }]), /2 MB/);
});

test('a corrupt archive file does not hide healthy records', async t => {
  const archive = await setup(t);
  const healthy = newConversation('mistral'); const corrupt = newConversation('claude');
  await archive.save(healthy);
  await writeFile(archive.file(corrupt.id), '{damaged');
  assert.deepEqual((await archive.list()).map(record => record.id), [healthy.id]);
  await archive.remove(healthy.id);
  assert.equal((await archive.list()).length, 0);
});

test('resuming preserves prior messages without duplicating the replayed context', () => {
  const record = newConversation('claude');
  record.messages = [{ role: 'user', content: 'My name is River.' }, { role: 'assistant', content: 'Hi, River.' }];
  const prefix = resumePrefix(record);
  const next = [{ role: 'user', content: prefix + 'What is my name?' }, { role: 'assistant', content: 'River.' }];
  const merged = mergeSnapshot(record.messages, next, prefix);
  assert.equal(merged.length, 4);
  assert.deepEqual(merged[2], { role: 'user', content: 'What is my name?' });
  assert.match(prefix, /historical conversation context/);
  assert.match(markdown({ ...record, messages: merged }), /## You\n\nWhat is my name\?/);
  const collapsed = mergeSnapshot(record.messages, [{ role: 'user', content: prefix.replace(/\s+/g, ' ') + 'What is my name?' }], prefix);
  assert.equal(collapsed[2].content, 'What is my name?');
});
