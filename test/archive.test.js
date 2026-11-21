import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, readFile, writeFile, stat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Archive, newConversation, resumePrefix, mergeSnapshot, mergeSessionMessages, reconcileUserEchoes, restoreSubmittedText, turnOffset, validateMessages, markdown } from '../desktop/archive.js';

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

test('format-only updates survive archive reload and live handles stay in the session', async t => {
  const archive = await setup(t), record = newConversation('claude');
  const plain = { role: 'assistant', content: 'Source' };
  const rich = { ...plain, liveKey: 'session-only', hasLiveResult: true, format: [
    { tag: 'a', href: 'https://example.com/', children: ['Source'] },
    { tag: 'a', href: 'javascript:alert(1)', children: ['unsafe'] }
  ] };
  record.messages = mergeSessionMessages([plain], [rich]);
  await archive.save(record);
  const [message] = (await archive.get(record.id)).messages;
  assert.equal(message.format[0].href, 'https://example.com/');
  assert.equal(message.format[1].href, undefined);
  assert.equal(message.hasLiveResult, true);
  assert.equal(message.liveKey, undefined);
});

test('a virtualized visual replaces its loading message when the provider rewrites the text', () => {
  const previous = [{ role:'user', content:'Show me the guide' }, { role:'assistant', content:'Wiring the controls' }];
  const visible = [{ role:'assistant', content:'Choose a gesture', hasLiveResult:true }];
  const offset = turnOffset(['u','a'], ['a'], previous, visible);
  assert.equal(offset, 1);
  assert.deepEqual(mergeSessionMessages(previous, visible, offset), [previous[0], visible[0]]);
  assert.equal(turnOffset(['u','a'], ['new'], previous, visible), undefined);
});

test('a rejected submission and its acknowledged resend occupy one turn across subsequent snapshots', () => {
  const failed = { role:'user', content:'Gesture map', turnKey:'failed' };
  const resent = { ...failed, turnKey:'resent' };
  const answer = { role:'assistant', content:'Guide', turnKey:'answer', liveKey:'widget' };
  const retry = { index:0, key:'failed', content:failed.content };
  const retired = new Set();
  const pending = reconcileUserEchoes([failed], ['failed'], retired, retry);
  assert.deepEqual(pending, { messages:[failed], replacementOffset:undefined });
  const accepted = reconcileUserEchoes([failed,resent,answer], ['failed'], retired, retry);
  assert.deepEqual(accepted, { messages:[resent,answer], replacementOffset:0 });
  assert.deepEqual(mergeSessionMessages([failed], accepted.messages, accepted.replacementOffset), validateMessages([resent,answer]));
  assert.deepEqual(reconcileUserEchoes([failed,resent,answer], ['resent','answer'], retired).messages, [resent,answer]);
  assert.deepEqual(reconcileUserEchoes([resent,answer], ['failed'], new Set(), retry), accepted);
});

test('consecutive intentional repeats retain their separate identities', () => {
  const first = { role:'user', content:'Again', turnKey:'first' };
  const second = { ...first, turnKey:'second' };
  const third = { ...first, turnKey:'third' };
  assert.deepEqual(reconcileUserEchoes([first,first,second], [], new Set()).messages, [first,second]);
  const retry = { index:1, key:second.turnKey, content:second.content };
  assert.deepEqual(reconcileUserEchoes([first,second,third], ['first','second'], new Set(), retry).messages, [first,third]);
  assert.deepEqual(reconcileUserEchoes([first], ['first','second'], new Set(), retry).messages, [first]);
  const sent = { text:first.content, start:1 };
  const offset = turnOffset(['first'], ['second'], [first], [second], sent);
  assert.deepEqual(mergeSessionMessages([first], [second], offset), validateMessages([first,second]));
});

test('a collapsed provider echo keeps the submitted prompt across updates', () => {
  const draft = 'Technical reference\n\nMake this interactive';
  const saved = new Map(), pending = {text:draft};
  const echo = () => ({role:'user', turnKey:'current',content:'Make this interactive'});
  const before = {...echo(),turnKey:'earlier'};
  const first = [before,echo()];
  restoreSubmittedText(first,saved,pending,['earlier']);
  assert.deepEqual(first.map(m=>m.content),[before.content,draft]);
  const next = [echo(),{...echo(),content:'An edited message'},{...echo(),turnKey:'another'}];
  restoreSubmittedText(next,saved,null,['current']);
  assert.deepEqual(next.map(m=>m.content),[draft,'An edited message','Make this interactive']);
});

test('a new provider node can replace a raw echo with a rendered table', () => {
  const draft = 'A reference\n\n| Gesture | Action |\n|---|---|\n| Swipe | Home |';
  const saved = new Map();
  const raw = {role:'user',turnKey:'optimistic',content:draft};
  restoreSubmittedText([raw],saved,{text:draft},[]);
  const replacement = {role:'user',turnKey:'server',content:'A reference\nGesture Action\nSwipe Home'};
  restoreSubmittedText([replacement],saved,null,[raw.turnKey]);
  assert.equal(replacement.content,draft);
  assert.equal(mergeSessionMessages([raw],[replacement,{role:'assistant',content:'Guide'}]).length,2);
});
