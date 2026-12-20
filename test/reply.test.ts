import assert from 'node:assert/strict';
import test from 'node:test';
import { Reply } from '../src/desktop/reply.ts';
import { savedContext } from '../src/shared/continuation.ts';
import { CHATGPT_ID, CLAUDE_ID, GEMINI_ID, MISTRAL_ID, PROVIDER_IDS } from '../src/shared/ids.ts';
import { type ChatMessage } from '../src/shared/models.ts';

const idle = { verified: true, evidence: 'Private chat', generating: false };
const writing = { ...idle, generating: true, stopKey: 'stop' };
const question = { role: 'user', content: 'First question' } as const;
const answer = (content: string): ChatMessage => ({ role: 'assistant', content });

void test('an accepted retry matches the full echo but recovers only the typed question', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const notifications: boolean[] = [];
  const reply = new Reply(CLAUDE_ID, notify => {
    notifications.push(notify);
  });
  const saved = [question, answer('Earlier answer')];
  const initial = { ...question, content: savedContext(saved, 2) + question.content };
  const retried = { ...question, content: savedContext(saved, 1) + question.content };
  reply.begin(question.content);
  reply.observe(writing);
  reply.snapshot([initial], [retried, answer('New reply')], 0);
  reply.observe(idle);
  t.mock.timers.tick(5000);
  assert.equal(reply.status, 'complete');
  assert.equal(reply.recovery, '');
  assert.deepEqual(notifications, [true]);
  reply.observe({ ...idle, interruption: 'reply' });
  assert.equal(reply.recovery, question.content);
});

void test('reloading a stopped page keeps the prompt until its answer arrives', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reply = new Reply(CLAUDE_ID, () => undefined);
  const old = [question, answer('Earlier')];
  const prompt = { role: 'user', content: 'Next question' } as const;
  reply.reset(prompt.content);
  reply.pageStopped();
  const restored = [question, answer('Earlier answer')];
  reply.observe(idle);
  reply.snapshot(old, restored);
  t.mock.timers.tick(5000);
  assert.equal(reply.status, 'unconfirmed');
  assert.equal(reply.recovery, prompt.content);
  reply.snapshot(restored, [...restored, prompt, answer('New answer')]);
  t.mock.timers.tick(5000);
  assert.equal(reply.status, 'complete');
  assert.equal(reply.recovery, '');
});

void test('a late line and then a disconnect delay completion on every provider', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const provider of PROVIDER_IDS) {
    const reply = new Reply(provider, () => assert.fail(provider));
    const partial = [question, answer('First')];
    reply.reset(question.content);
    reply.observe(writing);
    reply.snapshot([], partial);
    reply.observe(idle);
    t.mock.timers.tick(1150);
    reply.snapshot(partial, [question, answer('First and second')]);
    t.mock.timers.tick(1150);
    assert.ok(reply.writing, provider);
    reply.observe({ ...idle, interruption: 'reply' });
    t.mock.timers.tick(5000);
    assert.equal(reply.status, 'interrupted', provider);
  }
});

void test('a late reply notice corrects completion but a page-wide problem leaves it alone', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const provider of PROVIDER_IDS) {
    const notifications: boolean[] = [];
    const reply = new Reply(provider, notify => {
      notifications.push(notify);
    });
    const partial = [question, answer('Partial')];
    reply.begin(question.content);
    reply.observe(writing);
    reply.snapshot([], partial);
    reply.observe(idle);
    t.mock.timers.tick(5000);
    assert.equal(reply.status, 'complete', provider);
    reply.observe({ ...idle, interruption: 'page' });
    assert.equal(reply.status, 'complete', provider);
    reply.observe({ ...idle, interruption: 'reply' });
    reply.observe(idle);
    t.mock.timers.tick(5000);
    assert.equal(reply.status, 'interrupted', provider);
    assert.equal(reply.recovery, question.content, provider);
    assert.equal(reply.writing, false, provider);
    assert.deepEqual(notifications, [true], provider);
    reply.snapshot(partial, [question, answer('Restored answer')]);
    t.mock.timers.tick(3000);
    assert.equal(reply.status, 'complete', provider);
    assert.equal(reply.recovery, '', provider);
    assert.deepEqual(notifications, [true, false], provider);
  }
});

void test('going offline still interrupts an active reply', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reply = new Reply(CHATGPT_ID, () => assert.fail('Unexpected completion'));
  reply.begin(question.content);
  reply.observe(writing);
  reply.observe({ ...idle, interruption: 'page', pageIssue: 'offline' });
  t.mock.timers.tick(5000);
  assert.equal(reply.status, 'interrupted');
  assert.equal(reply.recovery, question.content);
});

void test('reconnecting with Stop still visible resumes progress but needs new text to finish', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const provider of PROVIDER_IDS) {
    const notifications: boolean[] = [];
    const reply = new Reply(provider, notify => {
      notifications.push(notify);
    });
    const partial = [question, answer('First')];
    reply.begin(question.content);
    reply.observe(writing);
    reply.snapshot([], partial);
    reply.observe({ ...writing, interruption: 'page', pageIssue: 'offline' });
    assert.equal(reply.status, 'interrupted', provider);
    assert.equal(reply.writing, false, provider);
    reply.observe(writing);
    assert.equal(reply.writing, true, provider);
    assert.equal(reply.recovery, '', provider);
    reply.observe(idle);
    assert.ok(reply.writing, provider);
    assert.equal(reply.recovery, '', provider);
    t.mock.timers.tick(1000);
    reply.observe(writing);
    reply.observe(idle);
    t.mock.timers.tick(1200);
    assert.ok(reply.writing, provider);
    t.mock.timers.tick(5000);
    assert.equal(reply.status, 'interrupted', provider);
    assert.equal(reply.recovery, question.content, provider);
    assert.deepEqual(notifications, [false], provider);
    reply.snapshot(partial, [question, answer('First and last')]);
    t.mock.timers.tick(5000);
    assert.equal(reply.status, 'complete', provider);
    assert.deepEqual(notifications, [false, true], provider);
  }
});

void test('late text after reconnect keeps controls locked until the last line settles', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const provider of PROVIDER_IDS) {
    const notifications: boolean[] = [];
    const reply = new Reply(provider, notify => {
      notifications.push(notify);
    });
    const partial = [question, answer('Partial')];
    reply.begin(question.content);
    reply.observe(writing);
    reply.snapshot([], partial);
    reply.observe({ ...writing, interruption: 'page', pageIssue: 'offline' });
    reply.observe(writing);
    reply.observe(idle);
    t.mock.timers.tick(1200);
    assert.ok(reply.writing, provider);
    assert.equal(reply.recovery, '', provider);
    reply.snapshot(partial, [question, answer('Partial and final')]);
    t.mock.timers.tick(1000);
    assert.ok(reply.writing, provider);
    assert.deepEqual(notifications, [], provider);
    t.mock.timers.tick(1500);
    assert.equal(reply.status, 'complete', provider);
    assert.deepEqual(notifications, [true], provider);
  }
});

void test('a reply-specific interruption survives a page reconnect while Stop stays visible', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reply = new Reply(CHATGPT_ID, () => assert.fail('Unexpected completion'));
  reply.begin(question.content);
  reply.observe(writing);
  reply.observe({ ...writing, interruption: 'reply' });
  reply.observe({ ...writing, interruption: 'page', pageIssue: 'offline' });
  reply.observe(writing);
  t.mock.timers.tick(5000);
  assert.equal(reply.status, 'interrupted');
  assert.equal(reply.recovery, question.content);
});

void test('an interruption cancels completion even if the banner fades or text arrives late', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const notifications: boolean[] = [];
  const reply = new Reply(GEMINI_ID, notify => {
    notifications.push(notify);
  });
  const partial = [question, answer('First')];
  reply.reset(question.content);
  reply.observe(writing);
  reply.snapshot([], partial);
  reply.observe(idle);
  t.mock.timers.tick(900);
  reply.observe({ ...idle, interruption: 'reply' });
  reply.observe(idle);
  t.mock.timers.tick(90000);
  assert.equal(reply.recovery, question.content);
  assert.equal(reply.writing, false);
  assert.deepEqual(notifications, []);
  const more = [question, answer('First and second')];
  reply.snapshot(partial, more);
  t.mock.timers.tick(1500);
  reply.snapshot(more, [question, answer('First and second and third')]);
  t.mock.timers.tick(1000);
  assert.equal(reply.writing, true);
  t.mock.timers.tick(1500);
  assert.equal(reply.status, 'complete');
  assert.deepEqual(notifications, [true]);
});

void test('an old empty reply cannot end a new send before its prompt appears', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reply = new Reply(MISTRAL_ID, () => undefined);
  const empty = { ...idle, emptyReply: true };
  reply.begin(question.content);
  reply.snapshot([], [question]);
  reply.observe(empty);
  t.mock.timers.tick(5000);
  assert.equal(reply.status, 'empty');
  reply.begin('Next question');
  reply.observe(empty);
  t.mock.timers.tick(5000);
  assert.equal(reply.status, '');
  assert.equal(reply.recovery, '');
});

void test('losing a clickable Stop does not end a reply that is still generating', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reply = new Reply(CLAUDE_ID, () => assert.fail('Unexpected completion'));
  reply.begin(question.content);
  reply.observe(writing);
  reply.observe({ ...writing, stopped: true, stopKey: '' });
  t.mock.timers.tick(5000);
  assert.equal(reply.writing, true);
  assert.equal(reply.status, '');
  reply.observe(idle);
  t.mock.timers.tick(5000);
  assert.equal(reply.status, 'stopped');
});

void test('stopping before the first line cannot complete the previous answer or notify', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reply = new Reply(CLAUDE_ID, () => assert.fail('Unexpected completion'));
  reply.reset(question.content);
  reply.observe(writing);
  reply.observe({ ...idle, stopped: true });
  reply.snapshot([], [question, answer('Buffered text')]);
  t.mock.timers.tick(5000);
  assert.equal(reply.status, 'stopped');
  assert.equal(reply.recovery, question.content);
  assert.equal(reply.writing, false);
});

void test('Stop pressed after the last line keeps the reply stopped and sends no notification', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const provider of PROVIDER_IDS) {
    const reply = new Reply(provider, notify => {
      assert.equal(notify, false, provider);
    });
    reply.begin(question.content);
    reply.observe(writing);
    reply.snapshot([], [question, answer('Partial')]);
    reply.observe(idle);
    assert.ok(reply.writing, provider);
    reply.observe({ ...idle, stopped: true });
    assert.equal(reply.status, 'stopped', provider);
    t.mock.timers.tick(5000);
    assert.equal(reply.status, 'stopped', provider);
    assert.equal(reply.recovery, question.content, provider);
  }
});

void test('using a finished interactive result does not reopen the reply', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const finish = (result: ChatMessage, changed: ChatMessage): Reply => {
    const reply = new Reply(CLAUDE_ID, () => undefined);
    reply.begin(question.content);
    reply.observe(writing);
    reply.snapshot([], [question, result]);
    reply.observe(idle);
    t.mock.timers.tick(5000);
    assert.equal(reply.status, 'complete');
    reply.snapshot([question, result], [question, changed]);
    return reply;
  };
  const live = { role: 'assistant', content: 'Left edge', hasLiveResult: true } as const;
  assert.equal(finish(live, { ...live, content: 'Right edge' }).status, 'complete');
  // Without an interactive result, new text means the provider is still writing.
  assert.equal(finish(answer('First'), answer('First and second')).writing, true);
});

void test('only the last row of an unfinished reply is marked incomplete', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reply = new Reply(CHATGPT_ID, () => undefined);
  const rows: ChatMessage[] = [question, answer('First part'), answer('Second part')];
  reply.begin(question.content);
  reply.observe(writing);
  reply.snapshot([], rows);
  assert.equal(reply.updateIncomplete(rows), true);
  assert.deepEqual(
    rows.map(row => row.role === 'assistant' && row.incomplete === true),
    [false, false, true],
  );
  const grown: ChatMessage[] = [...rows, answer('Third part')];
  reply.snapshot(rows, grown);
  assert.equal(reply.updateIncomplete(grown), true);
  assert.deepEqual(
    grown.map(row => row.role === 'assistant' && row.incomplete === true),
    [false, false, false, true],
  );
  assert.equal(reply.updateIncomplete(grown), false);
  reply.observe(idle);
  t.mock.timers.tick(5000);
  assert.equal(reply.updateIncomplete(grown), true);
  assert.ok(grown.every(row => row.role === 'user' || row.incomplete === undefined));
});
