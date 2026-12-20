import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  alignSessionMessages,
  Archive,
  chatGPTReplyRows,
  markdown,
  matchesSubmittedText,
  mergeSessionMessages,
  mergeSnapshot,
  newConversation,
  reconcileUserEchoes,
  recordSummary,
  restoreSubmittedText,
  turnOffset,
  validateMessages,
} from '../src/desktop/archive.ts';
import { createHistorySearch } from '../src/desktop/history-search.ts';
import { HistoryIndex } from '../src/desktop/history-index.ts';
import { draftLimit, savedContext } from '../src/shared/continuation.ts';
import { type AnswerFormatNode } from '../src/shared/answer-format.ts';
import { CHATGPT_ID, CLAUDE_ID, MISTRAL_ID } from '../src/shared/ids.ts';
import { type ChatMessage, type SnapshotMessage } from '../src/shared/models.ts';
import { matchesRenderedPrompt } from '../src/shared/strings.ts';
import { linkedURLPrompt, linkPrompt, mixedEcho, mixedPrompt } from './prompt-fixture.ts';

const root = fileURLToPath(new URL('../.local/tooling/test-runs/', import.meta.url));
async function setup(t: TestContext): Promise<Archive> {
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, 'archive-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const archive = new Archive(directory);
  await archive.init();
  return archive;
}

void test('History merges saves and deletions that race its first scan', async () => {
  const index = new HistoryIndex();
  const old = recordSummary(newConversation(CHATGPT_ID));
  const removed = recordSummary(newConversation(CLAUDE_ID));
  const latest = { ...old, title: 'Updated while loading' };
  const added = { ...recordSummary(newConversation(MISTRAL_ID)), updatedAt: '2100-01-01' };
  const scan = Promise.withResolvers<typeof index.records>();
  let calls = 0;
  const archive = {
    list: () => {
      calls++;
      return scan.promise;
    },
  };
  const first = index.load(archive);
  assert.equal(first, index.load(archive));
  index.save(removed);
  index.remove(removed.id);
  index.save(latest);
  index.save(added);
  scan.resolve([old, removed]);
  await first;
  assert.deepEqual(index.records, [added, latest]);
  const same = index.records;
  await index.load(archive);
  assert.equal(calls, 1);
  assert.equal(same, index.records);
});

void test('History retries a failed first scan', async () => {
  const index = new HistoryIndex();
  const chat = recordSummary(newConversation(CHATGPT_ID));
  await assert.rejects(index.load({ list: () => Promise.reject(new Error('Unavailable')) }));
  await index.load({ list: () => Promise.resolve([chat]) });
  assert.deepEqual(index.records, [chat]);
});

void test('History keeps the latest save first without changing previously published rows', () => {
  const index = new HistoryIndex();
  const earliest = { ...recordSummary(newConversation(CLAUDE_ID)), updatedAt: '2026-01-01' };
  const latest = { ...recordSummary(newConversation(CHATGPT_ID)), updatedAt: '2026-01-03' };
  const middle = { ...recordSummary(newConversation(MISTRAL_ID)), updatedAt: '2026-01-02' };
  index.save(latest);
  index.save(earliest);
  index.save(middle);
  const before = index.records;
  const edited = { ...earliest, updatedAt: latest.updatedAt };
  index.save(edited);
  assert.deepEqual(before, [latest, middle, earliest]);
  assert.deepEqual(index.records, [edited, latest, middle]);
});

void test('History drops a deleted chat and keeps the others', async () => {
  const index = new HistoryIndex();
  const kept = recordSummary(newConversation(CHATGPT_ID));
  const deleted = recordSummary(newConversation(CLAUDE_ID));
  await index.load({ list: () => Promise.resolve([kept, deleted]) });
  index.remove(deleted.id);
  assert.deepEqual(index.records, [kept]);
});

void test('a conversation survives restart in a private, readable JSON file', async t => {
  const archive = await setup(t);
  const record = newConversation(CLAUDE_ID);
  record.title = 'A private thought';
  record.messages = [
    { role: 'user', content: 'Grüße 🌱\nA second line.' },
    { role: 'assistant', content: 'Hello.' },
  ];
  await archive.save(record);
  const reopened = new Archive(archive.directory);
  assert.deepEqual(await reopened.get(record.id), record);
  const list = await reopened.list();
  assert.equal(list[0]?.count, 2);
  assert.match(await readFile(archive.file(record.id), 'utf8'), /Grüße 🌱/);
  assert.equal((await stat(archive.file(record.id))).mode & 0o777, 0o600);
  assert.equal((await stat(archive.directory)).mode & 0o777, 0o700);
});

void test('History matches every saved message and keeps summaries short', async t => {
  const archive = await setup(t);
  const chat = newConversation(MISTRAL_ID);
  chat.title = 'City breaks';
  chat.messages = [
    { role: 'user', content: 'A'.repeat(150) + ' railway' },
    { role: 'assistant', content: 'How about Oslo?' },
    { role: 'user', content: ' '.repeat(130) + 'What\n  about Stockholm?' },
    { role: 'assistant', content: 'B'.repeat(500) + ' archipelago' },
    { role: 'user', content: 'Thanks!' },
  ];
  await archive.save(chat);
  const other = newConversation(CLAUDE_ID);
  other.messages = [{ role: 'user', content: 'Unrelated' }];
  await archive.save(other);
  const records = await archive.list();
  const summary = records.find(item => item.id === chat.id);
  assert.ok(summary);
  assert.equal(summary.opening, 'A'.repeat(120));
  assert.equal(summary.preview, 'What about Stockholm?');
  assert.ok(!JSON.stringify(records).includes('archipelago'));
  const signal = new AbortController().signal;
  const search = createHistorySearch(archive);
  const reads = t.mock.method(archive, 'get');
  for (const term of [
    'city breaks',
    'Mistral Vibe',
    'railway',
    'oslo',
    'stockholm',
    'what about stockholm',
    'What   about\tStockholm',
    ' ARCHIPELAGO ',
  ]) {
    const matches = await search(term, records, signal);
    assert.deepEqual(matches, [summary], term);
  }
  assert.deepEqual(await search('unlisted', records, signal), []);
  assert.deepEqual(await search('railway how about', records, signal), []);
  assert.equal(reads.mock.callCount(), 2, 'one read per chat across queries');
  await archive.remove(other.id);
  const reopened = createHistorySearch(archive);
  assert.deepEqual(await reopened('archipelago', records, signal), [summary]);
  assert.equal(reads.mock.callCount(), 4, 'reopening History starts a fresh search');
  chat.messages = [{ role: 'user', content: 'revised'.repeat(100) }];
  await archive.save(chat);
  const updated = await archive.list();
  assert.equal(updated[0]?.preview.length, 120);
  assert.deepEqual(await search('archipelago', updated, signal), []);
});

void test('DOM virtualization retains captured history and streaming replaces the visible suffix', () => {
  const previous: ChatMessage[] = [
    { role: 'user', content: 'First' },
    { role: 'assistant', content: 'One' },
    { role: 'user', content: 'Second' },
    { role: 'assistant', content: 'Part' },
  ];
  const visible: ChatMessage[] = [
    { role: 'user', content: 'Second' },
    { role: 'assistant', content: 'Partial response finished.' },
  ];
  const result = mergeSessionMessages(previous, visible);
  assert.equal(result.length, 4);
  assert.equal(result[0]?.content, 'First');
  assert.equal(result[3]?.content, 'Partial response finished.');
  assert.equal(mergeSessionMessages(result, result).length, 4);
  assert.deepEqual(mergeSessionMessages(result, result.slice(0, 2)), result);
  assert.deepEqual(mergeSessionMessages(previous, visible.slice(1)), result);
});

void test('a finished ChatGPT body replaces its own fragments when the next question arrives', () => {
  const prompt = { role: 'user', content: 'First', turnKey: 'doc/user/1' } as const;
  const previous: SnapshotMessage[] = [
    prompt,
    { role: 'assistant', content: 'Progress', turnKey: 'doc/assistant/step' },
    { role: 'assistant', content: 'OK', turnKey: 'doc/assistant/text' },
  ];
  const keys = previous.map(m => m.turnKey ?? null);
  for (const id of ['step', 'text', 'final']) {
    const incoming: SnapshotMessage[] = [
      prompt,
      { role: 'assistant', content: 'OK', turnKey: 'doc/assistant/' + id, completeTurn: true },
      { role: 'user', content: 'Second', turnKey: 'doc/user/2' },
      { role: 'assistant', content: 'OK', turnKey: 'doc/assistant/repeat', completeTurn: true },
    ];
    const aligned = alignSessionMessages(previous, incoming);
    const { rows, removed } = chatGPTReplyRows(aligned, previous, keys, incoming);
    assert.deepEqual(removed, [id === 'step' ? 2 : 1]);
    assert.deepEqual(
      rows,
      incoming.map((_, source) => ({ source })),
      id,
    );
    assert.deepEqual(mergeSessionMessages(previous, incoming, rows), validateMessages(incoming));
  }
  const finished = [prompt, { role: 'assistant', content: 'OK', completeTurn: true }] as const;
  const anchored = alignSessionMessages(previous, finished, keys, [prompt.turnKey, null], 0);
  assert.deepEqual(chatGPTReplyRows(anchored, previous, keys, finished, 0), {
    rows: [{ source: 0 }, { source: 1 }],
    removed: [2],
  });
});

void test('fresh DOM nodes can redisplay an exchange without adding a second copy', () => {
  const saved: ChatMessage[] = [
    { role: 'user', content: 'Repeat' },
    { role: 'assistant', content: 'One' },
  ];
  for (const [before, after] of [
    [
      ['doc/node/1', 'doc/node/2'],
      ['doc/node/3', 'doc/node/4'],
    ],
    [
      ['doc/user/1', 'doc/assistant/1'],
      ['new/user/1', 'new/assistant/1'],
    ],
    [
      ['doc/user/1', 'doc/assistant/1'],
      ['doc/user/2', 'doc/assistant/1'],
    ],
  ] as const) {
    const offset = turnOffset(before, after, saved, saved);
    const rows = alignSessionMessages(saved, saved, [...before], [...after], offset);
    assert.deepEqual(mergeSessionMessages(saved, saved, rows), saved);
  }
});

void test('restoring earlier nodes before a repeated send retains the matching exchange', () => {
  const saved: ChatMessage[] = [
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'Reply 1' },
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'Reply 2' },
  ];
  const visible: ChatMessage[] = [
    ...saved,
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'Rep' },
  ];
  const before = ['doc/sent/1', 'doc/node/2', 'doc/sent/3', 'doc/node/4'];
  const keys = ['doc/node/5', 'doc/node/6', 'doc/sent/3', 'doc/node/4', 'doc/sent/7', 'doc/node/8'];
  for (const delivery of [null, { text: 'Same', start: 4 }]) {
    const offset = turnOffset(before, keys, saved, visible, delivery);
    assert.equal(offset, 0);
    const rows = alignSessionMessages(saved, visible, before, keys, offset);
    assert.deepEqual(mergeSessionMessages(saved, visible, rows), visible);
  }
});

void test('a remounted reply stays beside its prompt when later exchanges are offscreen', () => {
  const saved: ChatMessage[] = [
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: 'Code' },
    { role: 'user', content: 'Second question' },
    { role: 'assistant', content: 'Later reply' },
  ];
  const before = ['doc/sent/1', 'doc/node/2', 'doc/sent/3', 'doc/node/4'];
  const visible: ChatMessage[] = [
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: 'Code with a label' },
  ];
  for (const prompt of ['doc/sent/1', 'doc/node/5']) {
    const keys = [prompt, 'doc/node/6'];
    const offset = turnOffset(before, keys, saved, visible);
    const rows = alignSessionMessages(saved, visible, before, keys, offset);
    assert.deepEqual(mergeSessionMessages(saved, visible, rows), [...visible, ...saved.slice(2)]);
  }
});

void test('a rewritten reply uses the matching prompt and an ambiguous fragment keeps its saved copies', () => {
  const saved: ChatMessage[] = [
    { role: 'user', content: 'One' },
    { role: 'assistant', content: 'Reply A' },
    { role: 'user', content: 'Two' },
    { role: 'assistant', content: 'Reply B' },
  ];
  const before = ['doc/sent/1', 'doc/node/2', 'doc/sent/3', 'doc/node/4'];
  const rewritten: ChatMessage[] = [
    { role: 'user', content: 'One' },
    { role: 'assistant', content: 'Reformatted answer' },
  ];
  const rows = alignSessionMessages(saved, rewritten, before, ['doc/sent/1', 'doc/node/5']);
  assert.deepEqual(mergeSessionMessages(saved, rewritten, rows), [...rewritten, ...saved.slice(2)]);
  const fragment: ChatMessage[] = [{ role: 'assistant', content: 'Reply' }];
  const ambiguous = alignSessionMessages(saved, fragment, before, ['doc/node/6']);
  assert.deepEqual(mergeSessionMessages(saved, fragment, ambiguous), saved);
  assert.ok(ambiguous.every(row => 'previous' in row));
});

void test('identical replies keep known live controls and leave ambiguous controls unattached', () => {
  const saved: ChatMessage[] = [
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: 'OK' },
    { role: 'user', content: 'Second question' },
    { role: 'assistant', content: 'OK' },
  ];
  const before = ['doc/sent/1', 'doc/node/2', 'doc/sent/3', 'doc/node/4'];
  const visible: ChatMessage[] = [
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: 'OK' },
  ];
  for (const [key, index] of [
    ['doc/node/4', 3],
    ['doc/node/2', 1],
    ['doc/node/5', -1],
  ] as const) {
    const keys = ['doc/sent/1', key];
    const offset = turnOffset(before, keys, saved, visible);
    const rows = alignSessionMessages(saved, visible, before, keys, offset);
    assert.deepEqual(mergeSessionMessages(saved, visible, rows), saved);
    // Only rows taken from the page receive live controls in the desktop app.
    assert.equal(
      rows.findIndex(row => 'source' in row && row.source === 1),
      index,
    );
    assert.deepEqual(
      rows.map(row => ('source' in row ? keys[row.source] : before[row.previous])),
      before,
    );
  }
});

void test('restoring earlier rows keeps the identities of the following exchange', () => {
  const full: ChatMessage[] = [
    { role: 'user', content: 'One' },
    { role: 'assistant', content: 'First reply' },
    { role: 'user', content: 'Two' },
    { role: 'assistant', content: 'Second reply' },
  ];
  const saved = full.slice(2);
  const keys = ['doc/node/5', 'doc/node/6', 'doc/node/1', 'doc/node/2'];
  const rows = alignSessionMessages(saved, full, keys.slice(2), keys);
  assert.deepEqual(mergeSessionMessages(saved, full, rows), full);
  assert.deepEqual(rows, [{ source: 0 }, { source: 1 }, { source: 2 }, { source: 3 }]);
});

void test('an updated reply can be located even when a prompt repeats or a prompt is missing', () => {
  const saved: ChatMessage[] = [
    { role: 'user', content: 'Repeat' },
    { role: 'assistant', content: 'One' },
    { role: 'user', content: 'Repeat' },
    { role: 'assistant', content: 'Two' },
  ];
  const before = ['doc/sent/1', 'doc/node/2', 'doc/sent/3', 'doc/node/4'];
  for (const [slot, text] of [
    [1, 'One more'],
    [3, 'Two more'],
  ] as const) {
    const visible: ChatMessage[] = [
      { role: 'user', content: 'Repeat' },
      { role: 'assistant', content: text },
    ];
    const keys = ['doc/node/5', 'doc/node/6'];
    const rows = alignSessionMessages(saved, visible, before, keys);
    assert.deepEqual(
      mergeSessionMessages(saved, visible, rows),
      saved.map((m, i) => (i === slot ? { ...m, content: text } : m)),
    );
  }
});

void test('a shorter reload cannot use a saved exchange to answer a missing repeat', () => {
  const saved: ChatMessage[] = [
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'OK' },
    { role: 'user', content: 'Same' },
  ];
  const before = ['old/sent/1', 'old/node/2', 'old/sent/3'];
  const keys = ['new/node/1', 'new/node/2'];
  const visible = saved.slice(0, 2);
  const rows = alignSessionMessages(saved, visible, before, keys);
  assert.deepEqual(mergeSessionMessages(saved, visible, rows), saved);
  assert.deepEqual(rows[1], { source: 1 });
  assert.deepEqual(rows.at(-1), { previous: 2 });

  const tail: ChatMessage[] = [
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'Reply' },
  ];
  const answered = alignSessionMessages(saved, tail, before, keys);
  assert.deepEqual(mergeSessionMessages(saved, tail, answered), [...saved, tail[1]]);
  const full = [...visible, ...visible];
  const restored = alignSessionMessages(
    saved,
    full,
    before,
    [...keys, 'new/node/3', 'new/node/4'],
    0,
  );
  assert.deepEqual(mergeSessionMessages(saved, full, restored), full);
});

void test('a remounted repeat can finish its unanswered turn without rewriting an earlier reply', () => {
  const question = { role: 'user', content: 'Same' } as const;
  const first = { role: 'assistant', content: 'OK' } as const;
  const saved = [question, first, question];
  const before = ['doc/sent/1', 'doc/node/2', 'doc/sent/3'];
  for (const content of ['Reply', 'OK', 'OK with more text']) {
    const answer = { role: 'assistant', content } as const;
    const visible = [question, answer];
    const keys = ['doc/node/7', 'doc/node/8'];
    const offset = turnOffset(before, keys, saved, visible);
    const rows = alignSessionMessages(saved, visible, before, keys, offset);
    const updated = mergeSessionMessages(saved, visible, rows);
    assert.deepEqual(updated, [...saved, answer]);
    assert.deepEqual(rows.at(-1), { source: 1 });
    const updatedKeys = rows.map(r =>
      'source' in r ? (keys[r.source] ?? null) : (before[r.previous] ?? null),
    );
    const again = alignSessionMessages(updated, visible, updatedKeys, keys);
    assert.deepEqual(mergeSessionMessages(updated, visible, again), updated);
  }

  // One earlier reply can suggest a contiguous match even with an exchange missing.
  const longer = [question, first, ...saved];
  const partial = [first, question, first];
  const priorKeys = [...before, 'doc/node/4', 'doc/sent/5'];
  const keys = ['doc/node/2', 'doc/node/7', 'doc/node/8'];
  const offset = turnOffset(priorKeys, keys, longer, partial);
  const aligned = alignSessionMessages(longer, partial, priorKeys, keys, offset);
  assert.deepEqual(mergeSessionMessages(longer, partial, aligned), [...longer, first]);

  // A known older row is still part of the first exchange.
  for (const keys of [
    ['doc/sent/1', 'doc/node/7'],
    ['doc/node/7', 'doc/node/2'],
  ]) {
    const visible = [question, first];
    const rows = alignSessionMessages(saved, visible, before, keys);
    assert.deepEqual(mergeSessionMessages(saved, visible, rows), saved);
  }
});

void test('a rewritten reply after a remounted repeated prompt cannot duplicate a later exchange', () => {
  const saved: ChatMessage[] = [
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'Generating…' },
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'Two' },
  ];
  const before = ['doc/sent/1', 'doc/node/2', 'doc/sent/3', 'doc/node/4'];
  const changed: ChatMessage[] = [
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'Ready' },
  ];
  for (const visible of [changed, [...changed, ...saved.slice(2)]]) {
    const keys = visible.map((_, i) => 'doc/node/' + String(i + 5));
    const offset = turnOffset(before, keys, saved, visible);
    const rows = alignSessionMessages(saved, visible, before, keys, offset);
    assert.deepEqual(mergeSessionMessages(saved, visible, rows), saved);
    assert.ok(!rows.some(row => 'source' in row && row.source === 1));
  }
  const known = alignSessionMessages(saved, changed, before, ['doc/sent/1', 'doc/node/5']);
  assert.deepEqual(mergeSessionMessages(saved, changed, known), [...changed, ...saved.slice(2)]);
});

void test('a complete restored conversation refreshes keys even for repeated exchanges', () => {
  const saved: ChatMessage[] = [
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'OK' },
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'OK' },
  ];
  const before = saved.map((_, i) => 'first/node/' + String(i));
  const keys = saved.map((_, i) => 'second/node/' + String(i));
  const offset = turnOffset(before, keys, saved, saved, null, undefined, 0);
  const rows = alignSessionMessages(saved, saved, before, keys, offset);
  assert.deepEqual(
    rows,
    saved.map((_, source) => ({ source })),
  );
});

void test('an earlier reply can gain a code label without duplicating later exchanges', () => {
  const saved: ChatMessage[] = [
    { role: 'user', content: 'Q1' },
    { role: 'assistant', content: 'Reply 1' },
    { role: 'user', content: 'Q2' },
    { role: 'assistant', content: 'Reply 2' },
  ];
  const visible: ChatMessage[] = [
    { role: 'user', content: 'Q1' },
    { role: 'assistant', content: 'Reply 1 ts' },
    { role: 'user', content: 'Q2' },
    { role: 'assistant', content: 'Reply 2' },
    { role: 'user', content: 'Q3' },
    { role: 'assistant', content: 'Rep' },
  ];
  const before = ['doc/sent/1', 'doc/node/2', 'doc/sent/3', 'doc/node/4'];
  const keys = [
    'doc/node/5',
    'doc/node/6',
    'doc/node/7',
    'doc/node/8',
    'doc/sent/9',
    'doc/node/10',
  ];
  const offset = turnOffset(before, keys, saved, visible, { text: 'Q3', start: 4 });
  const rows = alignSessionMessages(saved, visible, before, keys, offset);
  assert.deepEqual(mergeSessionMessages(saved, visible, rows), visible);
});

void test('a repeated send follows earlier prompts even if the earlier replies are offscreen', () => {
  const saved: ChatMessage[] = [
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'One' },
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'Two' },
  ];
  const visible: ChatMessage[] = [
    { role: 'user', content: 'Same' },
    { role: 'user', content: 'Same' },
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'Three' },
  ];
  const before = ['doc/sent/1', 'doc/node/2', 'doc/sent/3', 'doc/node/4'];
  const keys = ['doc/node/5', 'doc/node/6', 'doc/sent/7', 'doc/node/8'];
  const offset = turnOffset(before, keys, saved, visible, { text: 'Same', start: 4 });
  const rows = alignSessionMessages(saved, visible, before, keys, offset);
  assert.deepEqual(mergeSessionMessages(saved, visible, rows), [...saved, ...visible.slice(2)]);
});

void test('an ambiguous remounted key cannot move a repeat ahead of an earlier exchange', () => {
  const saved: ChatMessage[] = [
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'One' },
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'Two' },
    { role: 'user', content: 'Same' },
    { role: 'assistant', content: 'Three' },
  ];
  // The second prompt was the only one visible and matched the first by text.
  const before = [
    'doc/node/7',
    'doc/node/2',
    'doc/sent/3',
    'doc/node/4',
    'doc/sent/5',
    'doc/node/6',
  ];
  const visible: ChatMessage[] = [...saved.slice(0, 3), ...saved.slice(4)];
  const keys = ['doc/node/8', 'doc/node/9', 'doc/node/7', 'doc/sent/5', 'doc/node/6'];
  const rows = alignSessionMessages(saved, visible, before, keys);
  assert.deepEqual(mergeSessionMessages(saved, visible, rows), saved);
});

void test('older rows can return between two identical replies without shifting the next turn', () => {
  const turns = Array.from({ length: 4 }, (_, i): SnapshotMessage[] => [
    { role: 'user', content: 'Repeat', turnKey: `u${String(i)}` },
    { role: 'assistant', content: 'Same', turnKey: `a${String(i)}` },
  ]).flat();
  const sparse = turns.filter((_, i) => i !== 2 && i !== 3);
  const previous = turns.slice(0, 4);
  const offset = turnOffset(
    previous.map(m => m.turnKey ?? null),
    sparse.map(m => m.turnKey ?? null),
    previous,
    sparse,
  );
  assert.deepEqual(mergeSessionMessages(previous, sparse, offset), validateMessages(turns));
  assert.deepEqual(mergeSessionMessages(sparse, turns), validateMessages(turns));
});

void test('a missing reply in a long chat stays between its prompt and the next exchange', () => {
  const turns = Array.from({ length: 12 }, (_, i): ChatMessage[] => [
    { role: 'user', content: `Question ${String(i + 1)}` },
    { role: 'assistant', content: `Answer ${String(i + 1)}` },
  ]).flat();
  let saved = turns.slice(0, 18);
  for (const end of [20, 22, 24]) {
    const visible = turns.slice(0, end).filter((_, i) => i < 17 || i % 2 === 0 || i === end - 1);
    saved = mergeSessionMessages(saved, visible);
    assert.deepEqual(saved, turns.slice(0, end));
    assert.deepEqual(mergeSessionMessages(saved, visible), saved);
  }
});

void test('a sparse viewport can skip both prompts and replies while the last reply streams', () => {
  const turns = Array.from({ length: 4 }, (_, i): ChatMessage[] => [
    { role: 'user', content: `Question ${String(i + 1)}` },
    { role: 'assistant', content: `Answer ${String(i + 1)}` },
  ]).flat();
  let saved = turns.slice(0, 4);
  for (const [end, rows] of [
    [6, [1, 3, 4, 5]],
    [8, [1, 5, 6, 7]],
  ] as const) {
    const visible = turns.filter((_, i) => rows.some(row => row === i));
    const streaming: ChatMessage[] = [
      ...visible.slice(0, -1),
      { role: 'assistant', content: 'Ans' },
    ];
    saved = mergeSessionMessages(saved, streaming);
    assert.deepEqual(saved, [...turns.slice(0, end - 1), streaming.at(-1)]);
    saved = mergeSessionMessages(saved, visible);
    assert.deepEqual(saved, turns.slice(0, end));
    assert.deepEqual(mergeSessionMessages(saved, saved), saved);
  }
});

void test('queued saves are atomic and retain the latest streamed snapshot', async t => {
  const archive = await setup(t);
  const record = newConversation(CHATGPT_ID);
  const saves = [];
  for (let index = 0; index < 12; index++) {
    record.messages = [{ role: 'assistant', content: `Chunk ${String(index)}` }];
    saves.push(archive.save(record));
  }
  await Promise.all(saves);
  assert.equal((await archive.get(record.id)).messages[0]?.content, 'Chunk 11');
  assert.deepEqual(await readdir(archive.directory), [`${record.id}.json`]);
});

void test('path traversal, unknown providers, and invalid message roles are rejected', async t => {
  const archive = await setup(t);
  assert.throws(() => archive.file('../config'), /Invalid/);
  assert.throws(() => newConversation('__proto__'), /Unknown provider/);
  assert.throws(
    () => validateMessages([{ role: 'system', content: 'Injected' }]),
    /Invalid message/,
  );
  assert.throws(
    () => validateMessages([{ role: 'user', content: 'a'.repeat(2_000_001) }]),
    /2,000,000 characters/,
  );
});

void test('a corrupt archive file does not hide healthy records', async t => {
  const archive = await setup(t);
  const healthy = newConversation(MISTRAL_ID);
  const corrupt = newConversation(CLAUDE_ID);
  await archive.save(healthy);
  await writeFile(archive.file(corrupt.id), '{damaged');
  assert.deepEqual(
    (await archive.list()).map(record => record.id),
    [healthy.id],
  );
  await archive.remove(healthy.id);
  assert.equal((await archive.list()).length, 0);
});

void test('continuation quotes the chosen text, leaving the editable question and local data separate', async t => {
  const archive = await setup(t);
  const record = newConversation(CLAUDE_ID);
  record.messages = [
    { role: 'user', content: 'My name is River.' },
    { role: 'assistant', content: 'Hi, River.\nMy new message', hasLiveResult: true },
  ];
  const context = savedContext(record.messages, 2);
  assert.equal(
    context,
    'Earlier conversation (quoted for context)\n> You: My name is River.\n> Assistant: Hi, River.\n> My new message\nMy new message\n',
  );
  assert.equal(savedContext(record.messages, 0), '');
  assert.ok(!savedContext(record.messages, 1).includes('My name is River.'));
  for (const invalid of [-1, 0.5, 3]) assert.throws(() => savedContext(record.messages, invalid));
  const question = 'What is my name?\n\nKeep these  spaces.';
  const text = context + question;
  const next: ChatMessage[] = [
    { role: 'user', content: text.replace(/\s+/g, ' ') },
    { role: 'assistant', content: 'River.' },
    { role: 'user', content: text },
  ];
  const merged = mergeSnapshot(record.messages, next, { count: 2, text, question });
  assert.equal(merged.length, 5);
  assert.deepEqual(merged[2], { role: 'user', content: question, includedMessages: 2 });
  assert.equal(merged[4]?.content, text);
  const formatted = mergeSnapshot(
    record.messages,
    [{ role: 'user', content: text.replace(/^> /gm, '') }],
    { count: 2, text, question },
  );
  assert.deepEqual(formatted[2], merged[2]);
  const unrelated = mergeSnapshot(
    record.messages,
    [{ role: 'user', content: 'Different question' }],
    { count: 2, text, question },
  );
  assert.deepEqual(unrelated[2], {
    role: 'user',
    content: 'Different question',
    includedMessages: 0,
  });
  assert.deepEqual(mergeSnapshot(record.messages, [{ role: 'user', content: question }])[2], {
    role: 'user',
    content: question,
    includedMessages: 0,
  });
  await archive.save({ ...record, messages: merged });
  const reopened = await archive.get(record.id);
  assert.deepEqual(reopened.messages, merged);
  assert.match(markdown(reopened), /## Reply\n\nHi, River/);
  assert.match(
    markdown(reopened),
    /New chat · Last 2 saved messages included\n\n## You\n\nWhat is my name/,
  );
});

void test('format-only updates survive archive reload and live handles stay in the session', async t => {
  const archive = await setup(t);
  const record = newConversation(CLAUDE_ID);
  const plain: ChatMessage = { role: 'assistant', content: 'Source' };
  const rich: SnapshotMessage = {
    role: 'assistant',
    content: 'Source',
    liveKey: 'session-only',
    hasLiveResult: true,
    format: [
      { tag: 'a', href: 'https://example.com/', children: ['Source'] },
      { tag: 'a', href: 'javascript:alert(1)', children: ['unsafe'] },
    ],
  };
  record.messages = mergeSessionMessages([plain], [rich]);
  await archive.save(record);
  const [message] = (await archive.get(record.id)).messages;
  assert.ok(message?.role === 'assistant');
  const firstNode = message.format?.[0];
  const secondNode = message.format?.[1];
  assert.ok(firstNode && typeof firstNode !== 'string');
  assert.ok(secondNode && typeof secondNode !== 'string');
  assert.equal(firstNode.href, 'https://example.com/');
  assert.equal(secondNode.href, undefined);
  assert.equal(message.hasLiveResult, true);
  assert.equal('liveKey' in message, false);
});

void test('a virtualized visual replaces its loading message when the provider rewrites the text', () => {
  const previous: ChatMessage[] = [
    { role: 'user', content: 'Show me the guide' },
    { role: 'assistant', content: 'Wiring the controls' },
  ];
  const visible: ChatMessage[] = [
    { role: 'assistant', content: 'Choose a gesture', hasLiveResult: true },
  ];
  const offset = turnOffset(['u', 'a'], ['a'], previous, visible);
  assert.equal(offset, 1);
  assert.deepEqual(mergeSessionMessages(previous, visible, offset), [previous[0], visible[0]]);
  assert.equal(turnOffset(['u', 'a'], ['new'], previous, visible), undefined);
});

void test('a rejected submission and its acknowledged resend occupy one turn across subsequent snapshots', () => {
  const failed: SnapshotMessage = { role: 'user', content: 'Gesture map', turnKey: 'failed' };
  const resent: SnapshotMessage = { ...failed, turnKey: 'resent' };
  const answer: SnapshotMessage = {
    role: 'assistant',
    content: 'Guide',
    turnKey: 'answer',
    liveKey: 'widget',
  };
  const retry = { index: 0, key: 'failed', content: failed.content };
  const retired = new Set<string>();
  const pending = reconcileUserEchoes([failed], ['failed'], retired, retry);
  assert.deepEqual(pending, { messages: [failed], replacementOffset: undefined });
  const accepted = reconcileUserEchoes([failed, resent, answer], ['failed'], retired, retry);
  assert.deepEqual(accepted, { messages: [resent, answer], replacementOffset: 0 });
  assert.deepEqual(
    mergeSessionMessages([failed], accepted.messages, accepted.replacementOffset),
    validateMessages([resent, answer]),
  );
  assert.deepEqual(
    reconcileUserEchoes([failed, resent, answer], ['resent', 'answer'], retired).messages,
    [resent, answer],
  );
  assert.deepEqual(reconcileUserEchoes([resent, answer], ['failed'], new Set(), retry), accepted);
});

void test('consecutive intentional repeats retain their separate identities', () => {
  const first: SnapshotMessage = { role: 'user', content: 'Again', turnKey: 'first' };
  const second: SnapshotMessage = { ...first, turnKey: 'second' };
  const third: SnapshotMessage = { ...first, turnKey: 'third' };
  assert.deepEqual(reconcileUserEchoes([first, first, second], [], new Set()).messages, [
    first,
    second,
  ]);
  const retry = { index: 1, key: 'second', content: second.content };
  assert.deepEqual(
    reconcileUserEchoes([first, second, third], ['first', 'second'], new Set(), retry).messages,
    [first, third],
  );
  assert.deepEqual(reconcileUserEchoes([first], ['first', 'second'], new Set(), retry).messages, [
    first,
  ]);
  const sent = { text: first.content, start: 1 };
  const offset = turnOffset(['first'], ['second'], [first], [second], sent);
  assert.deepEqual(
    mergeSessionMessages([first], [second], offset),
    validateMessages([first, second]),
  );
});

void test('a repeated prompt sent in Original view keeps both exchanges after the first scrolls out', () => {
  const first: ChatMessage[] = [
    { role: 'user', content: 'Pick a colour' },
    { role: 'assistant', content: 'Blue' },
  ];
  const second: ChatMessage[] = [
    { role: 'user', content: 'Pick a colour' },
    { role: 'assistant', content: 'Green' },
  ];
  const offset = turnOffset(['u1', 'a1'], ['u2', 'a2'], first, second);
  assert.deepEqual(mergeSessionMessages(first, second, offset), [...first, ...second]);
});

void test('a collapsed provider echo keeps the submitted prompt across updates', () => {
  const draft = 'Technical reference\n\nMake this interactive';
  const saved = new Map<string, string>();
  const pending = { text: draft };
  const echo = (): SnapshotMessage => ({
    role: 'user',
    turnKey: 'current',
    content: 'Make this interactive',
  });
  const before: SnapshotMessage = { ...echo(), turnKey: 'earlier' };
  const first: SnapshotMessage[] = [before, echo()];
  restoreSubmittedText(first, saved, pending, ['earlier']);
  assert.deepEqual(
    first.map(m => m.content),
    [before.content, draft],
  );
  const next: SnapshotMessage[] = [
    echo(),
    { ...echo(), content: 'An edited message' },
    { ...echo(), turnKey: 'another' },
  ];
  restoreSubmittedText(next, saved, null, ['current']);
  assert.deepEqual(
    next.map(m => m.content),
    [draft, 'An edited message', 'Make this interactive'],
  );
});

void test('rendered prompts keep their submitted text through a reply and a redraw', () => {
  const long = 'List these entries.\n' + 'item 123\n'.repeat(2892);
  for (const [draft, echo] of [
    [mixedPrompt, mixedEcho],
    [linkPrompt, linkedURLPrompt],
    ['Steps:\n- first\n- second', 'Steps:\nfirst\nsecond'],
    ['Steps:\n* first\n  + `two_words`', 'Steps:\nfirst\ntwo_words'],
    ['Run `npm test`.', 'Run npm test.'],
    ['Rename `my_var_name`', 'Rename my_var_name'],
    ["What does `__name__ == '__main__'` do?", "What does __name__ == '__main__' do?"],
    ['Use `x` for my_var_name', 'Use x for my_var_name'],
    ['Run **`npm test`** now.', 'Run npm test now.'],
    ['Run **`npm test`** now.', 'Run **npm test** now.'],
    ['*run `x` now*', 'run x now'],
    ['Keep ***this***.', 'Keep this.'],
    ['Read **a *short* note**.', 'Read a short note.'],
    ['Read **this *word*** now.', 'Read this word now.'],
    ['Read **this *word*** now.', 'Read **this word** now.'],
    ['Read **this *word*** now.', 'Read this *word* now.'],
    ['Read ***this* word** now.', 'Read this word now.'],
    ['Read ***this* word** now.', 'Read **this word** now.'],
    ['Read ***this* word** now.', 'Read *this* word now.'],
    ['Print this.\n```js\nlet code = `x`\n```', 'Print this.\nlet code = `x`'],
    [
      '```text\nLeft edge\nRight edge\n```\n\nShow a live guide',
      'Left edge\nRight edge\n\n\nShow a live guide',
    ],
    ['Keep ***`my_var_name`***.', 'Keep my_var_name.'],
    ['**bold**text and in*line*word', 'boldtext and inlineword'],
    ['**`my_var_name`**next to `__name__`', 'my_var_namenext to __name__'],
    ['*`**literal**` and `a*b*c`*', '**literal** and a*b*c'],
    ['Keep `1` and **`0`**.', 'Keep 1 and 0.'],
    [
      'Read `[sample](https://example.org)` and [guide](https://example.org)',
      'Read [sample](https://example.org) and guide',
    ],
    ['Open [the guide](https://example.org/start).', 'Open the guide.'],
    ['Use _one_ *word* **only** ~~today~~.', 'Use one word only today.'],
    ['Read this.\n\n```js\nlet count = 2;\n```', 'Read this.'],
    ['Read this.\n```js\nlet count = 2;\n```', 'Read this.'],
    ['Read this.\n\n```js\nlet count = 2;\n```', 'Read this.\n\nlet count = 2;'],
    ['[a](https://a.example) and [b](https://b.example)', 'a and [b](https://b.example)'],
    [
      'Run `npm test` and use [this](https://example.org)',
      'Run npm test and use [this](https://example.org)',
    ],
    ['# Title\n> quote\nExplain.', 'Title quote Explain.'],
    [long, long.slice(0, 10240)],
  ] as const) {
    const saved = new Map<string, string>();
    const pair: SnapshotMessage[] = [
      { role: 'user', turnKey: 'prompt', content: echo },
      { role: 'assistant', turnKey: 'answer', content: 'Done' },
    ];
    restoreSubmittedText(pair, saved, { text: draft, start: 0 }, []);
    assert.equal(pair[0]?.content, draft);
    const redraw: SnapshotMessage[] = [
      { role: 'user', turnKey: 'replacement', content: echo },
      { role: 'assistant', turnKey: 'answer', content: 'Done' },
    ];
    restoreSubmittedText(redraw, saved, null, ['prompt', 'answer'], pair);
    assert.equal(redraw[0]?.content, draft);
  }
});

void test('ChatGPT can leave a line break in place of the closing fence on the gesture guide', async () => {
  const prompt = (
    await readFile(new URL('./sailfish-gesture-guide.md', import.meta.url), 'utf8')
  ).trimEnd();
  const echo = prompt.replace(/^```vbnet\n/, '').replace('\n```\n', '\n\n');
  assert.notEqual(echo, prompt);
  assert.ok(matchesRenderedPrompt(echo, prompt));
  for (const edited of [
    echo.replace('30 mm', '31 mm'),
    echo.replace('`compositor.qml`', 'compositor.qml'),
    echo.replace('\n\n\nMake this', '\n\n\n\nMake this'),
    echo.slice(0, -1),
    prompt.replace('\n```\n', '\n```\n\n'),
  ]) {
    assert.equal(matchesRenderedPrompt(edited, prompt), false);
  }
});

void test('a linked URL inside Markdown must keep the original label, both URLs and code', () => {
  for (const changed of [
    linkedURLPrompt.replace('[link]', '[other]'),
    linkedURLPrompt.replace('[https://example.com]', '[https://example.net]'),
    linkedURLPrompt.replace('(https://example.com)', '(https://example.net)'),
    linkedURLPrompt.replace('my_var_name', 'myvarname'),
    linkedURLPrompt.replace('\\(', '('),
    linkedURLPrompt.replace('))', ')'),
  ]) {
    assert.equal(matchesRenderedPrompt(changed, linkPrompt), false, changed);
  }
});

void test('each pair of Markdown markers can stay visible or render independently', () => {
  for (let mask = 0; mask < 128; mask++) {
    const span = (bit: number, marker: string, value: string): string =>
      mask & (1 << bit) ? marker + value + marker : value;
    const run = span(0, '**', span(1, '`', 'npm test'));
    const bold = span(2, '**', 'bold');
    const note = span(3, '**', 'a ' + span(4, '*', 'short') + ' note');
    const name = span(5, '***', span(6, '`', 'my_var_name'));
    const echo = `Here is a formatting sample: Run ${run} now. Keep ${bold}text. Read ${note}. Keep ${name}. Reply with only the word DONE.`;
    assert.ok(matchesRenderedPrompt(echo, mixedPrompt), echo);
    for (const changed of [
      echo.replace('my_var_name', 'myvarname'),
      echo.replace('npm test', 'npm start'),
      echo.replace('npm test', 'npm  test'),
      echo.replace('short', 'long'),
      echo.replace('now.', 'now!'),
      echo.replace('only ', ''),
    ]) {
      assert.equal(matchesRenderedPrompt(changed, mixedPrompt), false, changed);
    }
  }
});

void test('long mixed prompts need no search through combinations of visible markers', () => {
  const draft = (mixedPrompt + '\n').repeat(8000) + 'End.';
  const echo = (mixedEcho + '\n').repeat(8000) + 'End.';
  assert.ok(matchesRenderedPrompt(echo, draft));
  assert.equal(matchesRenderedPrompt(echo.slice(0, -1) + '!', draft), false);
});

void test('a different literal or identifier cannot confirm a formatted prompt', () => {
  for (const [draft, echo] of [
    ['Read `[sample](https://example.org)`', 'Read sample'],
    ['Print `**name**`', 'Print name'],
    ['Print ***`**name**`***', 'Print name'],
    ['Run **`my_var_name`**.\nNext.', 'Run myvarname.\nNext.'],
    ['Run **`npm test`**.', 'Run **npm test.'],
    ['Run **`npm test`**.', 'Run npm test**.'],
    ['Keep **`x + y`**.', 'Keep x - y.'],
    ['Keep `a  b`.', 'Keep `a b`.'],
    ['Print this.\n```js\nlet code = `x`\n```', 'Print this.\n```js\nlet code = x\n```'],
    ['Print this.\n```js\nlet code = `x`\n```', 'Print this.\nlet code = x'],
    ['Read **this *word*** now.', 'Read **this word* now.'],
    ['Read ***this* word** now.', 'Read *this word** now.'],
    ['First.\nLast!', 'First.\nLast?'],
    ['- 3', '3'],
    ['Steps:\n- first\n- second', 'Steps:\nfirst\nchanged'],
    ['Steps:\n- x - y', 'Steps:\nx y'],
    ['Steps:\n- `- keep this`', 'Steps:\nkeep this'],
    ['Read this.\n\n```js\nlet count = 2;\n```', 'Read this.\n\nlet count = 2'],
    ['Use `x` for my_var_name', 'Use x for myvarname'],
    ['Try 2 * 3 * 4', 'Try 2 3 4'],
  ] as const) {
    const saved = new Map<string, string>();
    const prompt: SnapshotMessage = { role: 'user', turnKey: 'prompt', content: echo };
    restoreSubmittedText([prompt], saved, { text: draft, start: 0 }, []);
    assert.equal(prompt.content, echo);
    assert.equal(saved.size, 0);
  }
});

void test('a continued chat keeps the question when a quoted heading and bullets render', () => {
  const saved: ChatMessage[] = [{ role: 'user', content: 'Plan\n# Steps\n- first\n- second' }];
  const question = 'Which comes first?';
  const text = savedContext(saved, 1) + question;
  const echo = text.replace('> # Steps\n> - first\n> - second', '> Steps\nfirst\nsecond');
  const continuation = { text, count: 1, question };
  assert.deepEqual(mergeSnapshot(saved, [{ role: 'user', content: echo }], continuation).at(-1), {
    role: 'user',
    content: question,
    includedMessages: 1,
  });
});

void test('a continued chat matches the question independently of rendered saved messages', () => {
  const record = newConversation(CLAUDE_ID);
  for (const content of [mixedPrompt, linkPrompt, mixedPrompt]) {
    record.messages.push({ role: 'user', content }, { role: 'assistant', content: 'DONE' });
  }
  const prefix = savedContext(record.messages, record.messages.length);
  const rendered = prefix
    .replaceAll(mixedPrompt, mixedEcho)
    .replaceAll('`', '')
    .replace('[link](https://example.com)', 'link');
  const question = 'Keep **`my_var_name`**next. Reply only DONE.';
  const echo =
    rendered
      .replace('\n> ', '\n\n')
      .replaceAll('\n> ', '\n')
      .replace('\nMy new message', '\n\nMy new message') + question.replaceAll('`', '');
  assert.equal(echo.length, 540);
  const prompt = { role: 'user', turnKey: 'prompt', content: echo } as const;
  const reply = { role: 'assistant', turnKey: 'reply', content: 'Done' } as const;
  const submitted = new Map<string, string>();
  const continuation = { text: prefix + question, count: record.messages.length, question };
  const pair = [{ ...prompt }, reply];
  restoreSubmittedText(pair, submitted, continuation, [], [], continuation);
  const saved = mergeSnapshot(record.messages, pair, continuation);
  assert.deepEqual(saved.at(-2), {
    role: 'user',
    content: question,
    includedMessages: record.messages.length,
  });
  const redraw = [{ ...prompt, turnKey: 'replacement' }, reply];
  restoreSubmittedText(redraw, submitted, null, ['prompt', 'reply'], pair, continuation);
  assert.equal(mergeSnapshot(record.messages, redraw, continuation).at(-2)?.content, question);
  for (const content of [
    echo.replace('Earlier conversation', 'Another conversation'),
    rendered + 'Keep **myvarname**next.',
  ]) {
    const different = { ...prompt, content };
    restoreSubmittedText([different], new Map(), continuation, [], [], continuation);
    assert.equal(different.content, content);
    assert.equal(
      mergeSnapshot(record.messages, [different], continuation).at(-1)?.content,
      content,
    );
  }
});

void test('a continued chat keeps the question when the provider shows only the opening paragraph', () => {
  const record = newConversation(CLAUDE_ID);
  record.messages = [{ role: 'user', content: 'Use npm.' }];
  const prefix = savedContext(record.messages, record.messages.length);
  const question = 'What does `npm test` run?';
  const pair: SnapshotMessage[] = [
    { role: 'user', turnKey: 'prompt', content: prefix.split('\n')[0] ?? '' },
    { role: 'assistant', turnKey: 'answer', content: 'The test suite.' },
  ];
  const submitted = new Map<string, string>();
  const redraw = structuredClone(pair);
  const continuation = { text: prefix + question, count: record.messages.length, question };
  restoreSubmittedText(pair, submitted, continuation, [], [], continuation);
  const saved = mergeSnapshot(record.messages, pair, continuation);
  assert.deepEqual(saved.at(-2), {
    role: 'user',
    content: question,
    includedMessages: record.messages.length,
  });
  const prompt = redraw[0];
  assert.ok(prompt);
  prompt.turnKey = 'replacement';
  restoreSubmittedText(redraw, submitted, null, ['prompt', 'answer'], pair, continuation);
  assert.equal(mergeSnapshot(record.messages, redraw, continuation).at(-2)?.content, question);
});

void test('two links with the same label need distinct turns to confirm the second send', () => {
  const first = 'Open [a link](https://example.org/one)';
  const second = 'Open [a link](https://example.org/two)';
  const previous: ChatMessage[] = [
    { role: 'user', content: first },
    { role: 'assistant', content: 'Done' },
  ];
  const submitted = new Map([['first', first]]);
  const pending = { text: second, start: 2 };
  const keys = ['first', 'answer'];
  const echo: SnapshotMessage = { role: 'user', content: 'Open a link', turnKey: 'second' };
  const isolated = restoreSubmittedText([echo], submitted, pending, keys, previous);
  assert.ok(isolated.ambiguous.has(0));
  assert.equal(submitted.has('second'), false);
  const full: SnapshotMessage[] = [
    { ...echo, turnKey: 'first' },
    { role: 'assistant', content: 'Done', turnKey: 'answer' },
    echo,
  ];
  restoreSubmittedText(full, submitted, pending, keys, previous);
  assert.deepEqual(
    full.map(m => m.content),
    [first, 'Done', second],
  );
});

void test('a new provider node can replace a raw echo with a rendered table', () => {
  const draft = 'A reference\n\n| Gesture | Action |\n|---|---|\n| Swipe | Home |';
  const saved = new Map<string, string>();
  const raw: SnapshotMessage = { role: 'user', turnKey: 'optimistic', content: draft };
  restoreSubmittedText([raw], saved, { text: draft }, []);
  const replacement: SnapshotMessage = {
    role: 'user',
    turnKey: 'server',
    content: 'A reference\nGesture Action\nSwipe Home',
  };
  restoreSubmittedText([replacement], saved, null, ['optimistic']);
  assert.equal(replacement.content, draft);
  assert.equal(
    mergeSessionMessages([raw], [replacement, { role: 'assistant', content: 'Guide' }]).length,
    2,
  );
});

void test('oversized formatting drops cleanly while keeping reply text and live-result metadata', () => {
  const hugeFormat = Array.from({ length: 12500 }, () => 'x');
  const [validated] = validateMessages([
    { role: 'assistant', content: 'Keep this answer', format: hugeFormat, hasLiveResult: true },
  ]);
  assert.ok(validated?.role === 'assistant');
  assert.equal(validated.content, 'Keep this answer');
  assert.equal(validated.hasLiveResult, true);
  assert.equal(validated.format, undefined);
});

void test('oversized updates exceeding 2,000,000 characters reject without overwriting the committed archive', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'just-chat-limit-'));
  try {
    const archive = new Archive(dir);
    await archive.init();
    const record = newConversation(CLAUDE_ID);
    const initialChunk = 'a'.repeat(1_200_000);
    record.messages = [
      { role: 'user', content: initialChunk },
      { role: 'assistant', content: 'Committed reply' },
    ];
    await archive.save(record);

    const overflowReply = 'b'.repeat(900_000);
    assert.throws(
      () =>
        mergeSnapshot(record.messages, [
          { role: 'user', content: 'Follow-up that fits' },
          { role: 'assistant', content: overflowReply },
        ]),
      /2,000,000 characters/,
    );
    const oversizedCopy = structuredClone(record);
    oversizedCopy.messages.push(
      { role: 'user', content: 'Follow-up that fits' },
      { role: 'assistant', content: overflowReply },
    );
    await assert.rejects(() => archive.save(oversizedCopy), /2,000,000 characters/);

    const committed = await archive.get(record.id);
    assert.equal(committed.messages.length, 2);
    assert.equal(committed.messages[0]?.content, initialChunk);
    assert.equal(committed.messages[1]?.content, 'Committed reply');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

void test('invalid format tags are rejected even after earlier messages exhaust the formatting allowance', () => {
  const bigValidFormat = [{ tag: 'p', children: ['x'.repeat(1_999_960)] }];
  assert.ok(JSON.stringify(bigValidFormat).length > 1_999_980);
  assert.throws(
    () =>
      validateMessages([
        { role: 'assistant', content: 'First', format: bigValidFormat },
        {
          role: 'assistant',
          content: 'Second',
          format: [{ tag: 'script', children: ['alert(1)'] }],
        },
      ]),
    /Invalid answer formatting/,
  );

  // Deeply nested valid format trees must not throw RangeError during JSON.stringify.
  let deep: { tag: string; children: unknown[] } = { tag: 'p', children: ['leaf'] };
  for (let i = 0; i < 5000; i++) {
    deep = { tag: 'p', children: [deep] };
  }
  const validated = validateMessages([
    { role: 'assistant', content: 'Plain answer survives', format: [deep] },
  ]);
  assert.equal(validated.length, 1);
  const first = validated[0];
  assert.ok(first);
  assert.equal(first.content, 'Plain answer survives');
  assert.equal(first.role === 'assistant' ? first.format : undefined, undefined);
});

void test('long continuations keep every selected line and report limits without clipping the draft', () => {
  const messages: ChatMessage[] = Array.from({ length: 2000 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: `Line ${String(i + 1)}`,
  }));
  for (const count of [100, 200, 400, 800]) {
    const saved = messages.slice(0, count);
    const context = savedContext(saved, count);
    assert.equal(context.split('\n').length, count + 3);
    assert.ok(context.length < count * 25);
    for (const [i, message] of saved.entries()) {
      assert.equal(
        context.split('\n')[i + 1],
        `> ${i % 2 ? 'Assistant' : 'You'}: ${message.content}`,
      );
    }
    assert.equal(draftLimit(saved, 'Next question', context.length), '');
  }
  assert.match(draftLimit(messages, 'Question', 0), /new chat/);
  const failed = messages.slice(0, 1999);
  assert.match(draftLimit(failed, 'Another question', 0), /new chat/);
  assert.equal(draftLimit(failed, 'Line 1999', 0, true), '');
  const paste = 'x'.repeat(2_000_000);
  assert.equal(draftLimit([], paste, 0), '');
  const previous = [{ role: 'user', content: paste }] as const;
  assert.equal(draftLimit(previous, paste, 0, true), '');
  assert.match(draftLimit(previous, 'Another question', 0), /copy it to a new chat/);
  assert.match(draftLimit([], paste + '!', 0), /smaller parts/);
  assert.match(draftLimit([], paste, 1), /fewer saved messages/);
  assert.match(draftLimit(messages.slice(0, 2), paste, 0), /copy it to a new chat/);
});

void test('archive compacts large formatted records, recovers legacy pretty files, and rejects oversized files', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'just-chat-archive-size-'));
  try {
    const archive = new Archive(dir);
    await archive.init();
    const healthy = newConversation(CLAUDE_ID);
    healthy.messages = [{ role: 'user', content: 'Healthy' }];
    await archive.save(healthy);

    const makeDeepFormat = (leafCount: number): AnswerFormatNode[] => {
      const leaves: AnswerFormatNode[] = Array.from({ length: leafCount }, () => ({
        tag: 'em',
        children: [],
      }));
      let node: AnswerFormatNode = { tag: 'p', children: leaves };
      for (let depth = 0; depth < 35; depth++) {
        node = { tag: 'blockquote', children: [node] };
      }
      return [node];
    };

    // A transcript near the 2M-character limit with deeply nested formatting exceeds 16 MiB
    // when pretty-printed; compact saving must persist a file that Archive.get() and list() reopen.
    const nested = newConversation(CHATGPT_ID);
    nested.messages = [
      { role: 'user', content: 'Large formatted prompt' },
      ...Array.from({ length: 24 }, (_, index) => ({
        role: 'assistant' as const,
        content: index === 0 ? 'x'.repeat(1_979_997) : 'x',
        format: makeDeepFormat(1400),
      })),
    ];
    assert.ok(Buffer.byteLength(`${JSON.stringify(nested, null, 2)}\n`, 'utf8') > 16 * 1024 * 1024);
    await archive.save(nested);
    const savedNested = await archive.get(nested.id);
    assert.equal(savedNested.id, nested.id);
    assert.equal(savedNested.messages[1]?.content.length, 1_979_997);
    // A file written with indentation would pass the size limit and lose its formatting.
    assert.deepEqual(savedNested.messages, nested.messages);

    // Valid legacy pretty-printed file above 32 MiB (~42+ MiB, well within old writer limits)
    // opens cleanly without mutating the source file or stripping formatting.
    const legacy = newConversation(MISTRAL_ID);
    legacy.messages = [
      { role: 'user', content: 'Legacy' },
      ...Array.from({ length: 50 }, () => ({
        role: 'assistant' as const,
        content: 'y',
        format: makeDeepFormat(1400),
      })),
    ];
    const legacyPretty = `${JSON.stringify(legacy, null, 2)}\n`;
    const legacyPrettyBytes = Buffer.byteLength(legacyPretty, 'utf8');
    assert.ok(legacyPrettyBytes > 38 * 1024 * 1024);
    const legacyPath = path.join(dir, `${legacy.id}.json`);
    await writeFile(legacyPath, legacyPretty);
    const recoveredLegacy = await archive.get(legacy.id);
    assert.equal(recoveredLegacy.id, legacy.id);
    assert.ok(
      recoveredLegacy.messages[1]?.role === 'assistant' && recoveredLegacy.messages[1].format,
    );
    const untouchedStat = await stat(legacyPath);
    assert.equal(untouchedStat.size, legacyPrettyBytes);

    // Escape-heavy prompt + multibyte formatting (~17.5 MB compact) saves and reopens with formatting intact.
    const heavyCompact = newConversation(CLAUDE_ID);
    heavyCompact.messages = [
      { role: 'user', content: '\u0001'.repeat(1_950_000) },
      {
        role: 'assistant',
        content: 'Formatted answer',
        format: [{ tag: 'p', children: ['漢'.repeat(1_500_000)] }],
      },
    ];
    await archive.save(heavyCompact);
    const reopenedHeavy = await archive.get(heavyCompact.id);
    assert.ok(
      reopenedHeavy.messages[1]?.role === 'assistant' &&
        Array.isArray(reopenedHeavy.messages[1].format) &&
        reopenedHeavy.messages[1].format.length === 1,
    );

    // Non-pretty >20 MiB and any >128 MiB file are rejected before JSON parsing without hiding healthy records.
    const oversizedNonPrettyId = '99999999-9999-4999-8999-999999999999';
    await writeFile(
      path.join(dir, `${oversizedNonPrettyId}.json`),
      Buffer.alloc(20 * 1024 * 1024 + 64, 0x20),
    );
    const oversizedPrettyId = '88888888-8888-4888-8888-888888888888';
    const oversizedPrettyPath = path.join(dir, `${oversizedPrettyId}.json`);
    await writeFile(oversizedPrettyPath, '{\n');
    await truncate(oversizedPrettyPath, 128 * 1024 * 1024 + 64);

    await assert.rejects(() => archive.get(oversizedNonPrettyId), /Invalid archive file/);
    await assert.rejects(() => archive.get(oversizedPrettyId), /Invalid archive file/);
    if (process.platform !== 'win32') {
      const fifoId = '77777777-7777-4777-8777-777777777777';
      const fifoPath = path.join(dir, `${fifoId}.json`);
      execFileSync('mkfifo', [fifoPath]);
      await assert.rejects(() => archive.get(fifoId), /Invalid archive file/);
    }
    const listed = await archive.list();
    assert.deepEqual(
      listed.map(item => item.id).sort(),
      [healthy.id, heavyCompact.id, legacy.id, nested.id].sort(),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

void test('restoreSubmittedText keeps displaced multiline prompt separate from a pending follow-up', () => {
  const firstPrompt = 'First paragraph of prompt 1.\n\nDistinct ending of prompt 1.';
  const secondPrompt = 'Completely different second prompt.';
  const submitted = new Map<string, string>([['turn-1', firstPrompt]]);
  const pending = { text: secondPrompt, start: 2 };

  assert.equal(matchesSubmittedText('Distinct ending of prompt 1.', firstPrompt), true);
  assert.equal(matchesSubmittedText('Distinct ending of prompt 1.', secondPrompt), false);

  const messages: SnapshotMessage[] = [
    {
      role: 'user',
      content: 'Distinct ending of prompt 1.',
      turnKey: 'turn-remounted-1',
    },
  ];
  restoreSubmittedText(messages, submitted, pending, ['turn-1']);
  assert.equal(messages[0]?.content, firstPrompt);

  // Two different multiline prompts sharing the same final paragraph must not falsely assign
  // the pending follow-up when the older collapsed bubble remounts with a fresh key.
  const sharedFirst = 'First context paragraph.\n\nPlease summarize.';
  const sharedSecond = 'Second context paragraph.\n\nPlease summarize.';
  const previous: ChatMessage[] = [
    { role: 'user', content: sharedFirst },
    { role: 'assistant', content: 'Summary of first context.' },
  ];
  const sharedSubmitted = new Map<string, string>([['k1', sharedFirst]]);
  const sharedPending = { text: sharedSecond, start: 2 };

  // When anchored alongside the existing assistant reply (even with fresh keys), restore first prompt.
  const anchoredRemount: SnapshotMessage[] = [
    { role: 'user', content: 'Please summarize.', turnKey: 'k1-fresh' },
    { role: 'assistant', content: 'Summary of first context.', turnKey: 'k2-fresh' },
  ];
  restoreSubmittedText(anchoredRemount, sharedSubmitted, sharedPending, ['k1', 'k2'], previous);
  assert.equal(anchoredRemount[0]?.content, sharedFirst);

  // When isolated in a 1-turn virtualized viewport, ambiguity must leave content unrestored
  // so turnOffset does not append it as the pending send.
  const isolatedSubmitted = new Map<string, string>([['k1', sharedFirst]]);
  const isolatedRemount: SnapshotMessage[] = [
    { role: 'user', content: 'Please summarize.', turnKey: 'k1-isolated' },
  ];
  const { ambiguous: isolatedAmbiguous, restoredPriorOffset: isolatedPriorOffset } =
    restoreSubmittedText(isolatedRemount, isolatedSubmitted, sharedPending, ['k1', 'k2'], previous);
  assert.equal(isolatedAmbiguous.has(0), true);
  const isolatedFirst = isolatedRemount[0];
  assert.ok(isolatedFirst);
  assert.equal(isolatedFirst.content, 'Please summarize.');
  assert.equal(
    turnOffset(
      ['k1', 'k2'],
      ['k1-isolated'],
      previous,
      [{ role: 'user', content: isolatedFirst.content }],
      sharedPending,
      isolatedAmbiguous,
      isolatedPriorOffset,
    ),
    undefined,
  );

  // Even when the new pending draft is literally "Please summarize." (matching the earlier prompt's
  // collapsed ending) or when an updated reply accompanies the remounted collapsed bubble,
  // ambiguity must block turnOffset from appending it as a duplicate turn.
  const exactEndingPending = { text: 'Please summarize.', start: 2 };
  const exactEndingRemount: SnapshotMessage[] = [
    { role: 'user', content: 'Please summarize.', turnKey: 'k1-exact-ending' },
  ];
  const { ambiguous: exactEndingAmbiguous, restoredPriorOffset: exactEndingPriorOffset } =
    restoreSubmittedText(
      exactEndingRemount,
      new Map<string, string>([['k1', sharedFirst]]),
      exactEndingPending,
      ['k1', 'k2'],
      previous,
    );
  assert.equal(exactEndingAmbiguous.has(0), true);
  assert.equal(
    turnOffset(
      ['k1', 'k2'],
      ['k1-exact-ending'],
      previous,
      [{ role: 'user', content: 'Please summarize.' }],
      exactEndingPending,
      exactEndingAmbiguous,
      exactEndingPriorOffset,
    ),
    undefined,
  );

  const remountWithEditedReply: SnapshotMessage[] = [
    { role: 'user', content: 'Please summarize.', turnKey: 'k1-edited-pair' },
    { role: 'assistant', content: 'Summary of first context (edited).', turnKey: 'k2-edited-pair' },
  ];
  const { ambiguous: editedPairAmbiguous } = restoreSubmittedText(
    remountWithEditedReply,
    new Map<string, string>([['k1', sharedFirst]]),
    sharedPending,
    ['k1', 'k2'],
    previous,
  );
  assert.equal(editedPairAmbiguous.has(0), true);

  // Repeating the exact same multiline prompt while the earlier collapsed bubble remounts with
  // a fresh key must still stay ambiguous and not falsely append/acknowledge delivery.
  const identicalRepeatPending = { text: sharedFirst, start: 2 };
  const identicalRepeatRemount: SnapshotMessage[] = [
    { role: 'user', content: 'Please summarize.', turnKey: 'k1-repeat-remount' },
  ];
  const { ambiguous: identicalRepeatAmbiguous, restoredPriorOffset: identicalRepeatPriorOffset } =
    restoreSubmittedText(
      identicalRepeatRemount,
      new Map<string, string>([['k1', sharedFirst]]),
      identicalRepeatPending,
      ['k1', 'k2'],
      previous,
    );
  assert.equal(identicalRepeatAmbiguous.has(0), true);
  assert.equal(identicalRepeatRemount[0]?.content, 'Please summarize.');
  assert.equal(
    turnOffset(
      ['k1', 'k2'],
      ['k1-repeat-remount'],
      previous,
      [{ role: 'user', content: 'Please summarize.' }],
      identicalRepeatPending,
      identicalRepeatAmbiguous,
      identicalRepeatPriorOffset,
    ),
    undefined,
  );

  // Repeating the same multiline draft while BOTH the earlier collapsed prompt and its unchanged
  // answer remount with fresh keys must anchor at offset 0 (updating in place) instead of
  // appending a duplicate turn at offset 2 and falsely acknowledging delivery.
  const repeatedPairRemount: SnapshotMessage[] = [
    { role: 'user', content: 'Please summarize.', turnKey: 'k1-repeat-pair' },
    { role: 'assistant', content: 'Summary of first context.', turnKey: 'k2-repeat-pair' },
  ];
  const { ambiguous: repeatedPairAmbiguous, restoredPriorOffset: repeatedPairPriorOffset } =
    restoreSubmittedText(
      repeatedPairRemount,
      new Map<string, string>([['k1', sharedFirst]]),
      identicalRepeatPending,
      ['k1', 'k2'],
      previous,
    );
  assert.equal(repeatedPairRemount[0]?.content, sharedFirst);
  const repeatedPairOffset = turnOffset(
    ['k1', 'k2'],
    ['k1-repeat-pair', 'k2-repeat-pair'],
    previous,
    [
      { role: 'user', content: sharedFirst },
      { role: 'assistant', content: 'Summary of first context.' },
    ],
    identicalRepeatPending,
    repeatedPairAmbiguous,
    repeatedPairPriorOffset,
  );
  assert.equal(repeatedPairOffset, 0);
  const mergedRepeatedPair = mergeSessionMessages(
    previous,
    [
      { role: 'user', content: sharedFirst },
      { role: 'assistant', content: 'Summary of first context.' },
    ],
    repeatedPairOffset,
  );
  assert.equal(mergedRepeatedPair.length, 2);

  // A genuine repeated exchange (e.g. "Say OK" -> "OK" repeated in a virtualized viewport with
  // fresh keys and non-collapsed text) must append at offset 2 so all 4 messages are preserved.
  const okPrev: ChatMessage[] = [
    { role: 'user', content: 'Say OK' },
    { role: 'assistant', content: 'OK' },
  ];
  const okRepeatSnap: SnapshotMessage[] = [
    { role: 'user', content: 'Say OK', turnKey: 'ok-u2' },
    { role: 'assistant', content: 'OK', turnKey: 'ok-a2' },
  ];
  const okPending = { text: 'Say OK', start: 2 };
  const { ambiguous: okAmbiguous, restoredPriorOffset: okPriorOffset } = restoreSubmittedText(
    okRepeatSnap,
    new Map<string, string>([['ok-u1', 'Say OK']]),
    okPending,
    ['ok-u1', 'ok-a1'],
    okPrev,
  );
  assert.equal(okPriorOffset, undefined);
  const okOffset = turnOffset(
    ['ok-u1', 'ok-a1'],
    ['ok-u2', 'ok-a2'],
    okPrev,
    [
      { role: 'user', content: 'Say OK' },
      { role: 'assistant', content: 'OK' },
    ],
    okPending,
    okAmbiguous,
    okPriorOffset,
  );
  assert.equal(okOffset, 2);
  assert.equal(
    mergeSessionMessages(
      okPrev,
      [
        { role: 'user', content: 'Say OK' },
        { role: 'assistant', content: 'OK' },
      ],
      okOffset,
    ).length,
    4,
  );

  // Multiline first prompt ending in "Say OK" followed by "OK", then submitting exact "Say OK":
  // a fresh-key ["Say OK", "OK"] viewport cannot distinguish remount vs. new pair and must NOT
  // overwrite the prior exchange or poison the new turn key; once a distinct reply or full 4-turn
  // viewport arrives, all 4 turns are preserved.
  const multiOkFirst = 'Context line 1.\n\nSay OK';
  const multiOkPrev: ChatMessage[] = [
    { role: 'user', content: multiOkFirst },
    { role: 'assistant', content: 'OK' },
  ];
  const multiOkSubmitted = new Map<string, string>([['m-u1', multiOkFirst]]);
  const multiOkPending = { text: 'Say OK', start: 2 };
  const multiOkAmbigSnap: SnapshotMessage[] = [
    { role: 'user', content: 'Say OK', turnKey: 'm-u2' },
    { role: 'assistant', content: 'OK', turnKey: 'm-a2' },
  ];
  const { ambiguous: multiOkAmbig, restoredPriorOffset: multiOkPrior } = restoreSubmittedText(
    multiOkAmbigSnap,
    multiOkSubmitted,
    multiOkPending,
    ['m-u1', 'm-a1'],
    multiOkPrev,
  );
  assert.equal(multiOkAmbig.has(0), true);
  assert.equal(multiOkPrior, undefined);
  assert.equal(multiOkAmbigSnap[0]?.content, 'Say OK');
  assert.equal(multiOkSubmitted.has('m-u2'), false);
  assert.equal(
    turnOffset(
      ['m-u1', 'm-a1'],
      ['m-u2', 'm-a2'],
      multiOkPrev,
      [
        { role: 'user', content: 'Say OK' },
        { role: 'assistant', content: 'OK' },
      ],
      multiOkPending,
      multiOkAmbig,
      multiOkPrior,
    ),
    undefined,
  );

  // Distinct reply for the new "Say OK" resolves ambiguity cleanly and appends at offset 2.
  const multiOkDistinctSnap: SnapshotMessage[] = [
    { role: 'user', content: 'Say OK', turnKey: 'm-u2' },
    { role: 'assistant', content: 'Acknowledged, proceeding.', turnKey: 'm-a2' },
  ];
  const { ambiguous: distinctAmbig, restoredPriorOffset: distinctPrior } = restoreSubmittedText(
    multiOkDistinctSnap,
    multiOkSubmitted,
    multiOkPending,
    ['m-u1', 'm-a1'],
    multiOkPrev,
  );
  assert.equal(distinctAmbig.size, 0);
  assert.equal(distinctPrior, undefined);
  const distinctOffset = turnOffset(
    ['m-u1', 'm-a1'],
    ['m-u2', 'm-a2'],
    multiOkPrev,
    [
      { role: 'user', content: 'Say OK' },
      { role: 'assistant', content: 'Acknowledged, proceeding.' },
    ],
    multiOkPending,
    distinctAmbig,
    distinctPrior,
  );
  assert.equal(distinctOffset, 2);
  assert.equal(
    mergeSessionMessages(
      multiOkPrev,
      [
        { role: 'user', content: 'Say OK' },
        { role: 'assistant', content: 'Acknowledged, proceeding.' },
      ],
      distinctOffset,
    ).length,
    4,
  );

  // Returning to a saved route with the same turnKey and a collapsed multiline echo must preserve
  // the full saved prompt even if the submitted-echo map was reset.
  const returnedSnap: SnapshotMessage[] = [
    { role: 'user', content: 'Say OK', turnKey: 'm-u1' },
    { role: 'assistant', content: 'OK', turnKey: 'm-a1' },
  ];
  restoreSubmittedText(returnedSnap, new Map(), null, ['m-u1', 'm-a1'], multiOkPrev);
  assert.equal(returnedSnap[0]?.content, multiOkFirst);
});

void test('Archive.rename applies the title to the latest queued snapshot without losing messages', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'just-chat-archive-rename-'));
  try {
    const archive = new Archive(dir);
    await archive.init();
    const record = newConversation(CLAUDE_ID);
    record.title = 'Initial title';
    record.messages = [
      { role: 'user', content: 'Turn 1' },
      { role: 'assistant', content: 'Reply 1' },
    ];
    await archive.save(record);

    const updated = structuredClone(record);
    updated.messages.push(
      { role: 'user', content: 'Turn 2' },
      { role: 'assistant', content: 'Reply 2' },
    );
    const savePromise = archive.save(updated);
    const renamePromise = archive.rename(record.id, 'Renamed cleanly');
    await Promise.all([savePromise, renamePromise]);

    const finalRecord = await archive.get(record.id);
    assert.equal(finalRecord.title, 'Renamed cleanly');
    assert.equal(finalRecord.messages.length, 4);
    assert.equal(finalRecord.messages[3]?.content, 'Reply 2');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
