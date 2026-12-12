import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import {
  alignSessionMessages,
  Archive,
  mergeSessionMessages,
  newConversation,
  turnOffset,
} from '../src/desktop/archive.ts';
import { createAdapter } from '../src/preload/dom-adapter.ts';
import { GEMINI_ID } from '../src/shared/ids.ts';

const question = '<user-query>Same question</user-query>';
const exchange =
  question + '<model-response><message-content>First answer</message-content></model-response>';
const first = ['Same question', 'First answer'];
const unanswered = [...first, 'Same question'];

function conversation() {
  const { document, window } = parseHTML(`<html><body>
    <div contenteditable="true" role="textbox">Same question</div>
    <main>${exchange}</main></body></html>`);
  const page = createAdapter(GEMINI_ID, document, {
    location: { pathname: '/app' },
    Event: window.Event,
    MouseEvent: window.MouseEvent,
    KeyboardEvent: window.KeyboardEvent,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
  });
  const thread = document.querySelector('main');
  assert.ok(thread);
  const record = newConversation(GEMINI_ID);
  let before: (string | null)[] = [];
  const capture = () => {
    const visible = page.messages(true);
    const keys = visible.map(m => m.turnKey ?? null);
    const offset = turnOffset(before, keys, record.messages, visible);
    const rows = alignSessionMessages(record.messages, visible, before, keys, offset);
    record.messages = mergeSessionMessages(record.messages, visible, rows);
    before = rows.map(row =>
      'source' in row ? (keys[row.source] ?? null) : (before[row.previous] ?? null),
    );
    return record.messages.map(m => m.content);
  };
  assert.deepEqual(capture(), first);
  return { page, thread, capture, record };
}

void test('restoring the first exchange leaves a repeated question unanswered in History', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'just-chat-repeat-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const archive = new Archive(directory);
  await archive.init();
  for (const answer of ['First answer', 'Different answer']) {
    const { page, thread, capture, record } = conversation();
    page.observeSend();
    thread.innerHTML = question;
    assert.deepEqual(capture(), first);
    thread.insertAdjacentHTML('afterbegin', exchange);
    capture();
    await archive.save(record);
    const saved = await archive.get(record.id);
    assert.deepEqual(
      saved.messages.map(m => m.content),
      unanswered,
    );
    assert.deepEqual(capture(), unanswered);

    const repeat = thread.lastElementChild;
    assert.ok(repeat);
    repeat.remove();
    assert.deepEqual(capture(), unanswered);
    thread.append(repeat);
    assert.deepEqual(capture(), unanswered);
    thread.replaceChildren(repeat);
    assert.deepEqual(capture(), unanswered);
    thread.insertAdjacentHTML('afterbegin', exchange);
    assert.deepEqual(capture(), unanswered);

    thread.insertAdjacentHTML(
      'beforeend',
      `<model-response aria-busy="true"><message-content>${answer}</message-content></model-response>`,
    );
    const complete = [...unanswered, answer];
    assert.deepEqual(capture(), complete);
    thread.lastElementChild.removeAttribute('aria-busy');
    assert.deepEqual(capture(), complete);
    await archive.save(record);
    const reopened = await archive.get(record.id);
    assert.deepEqual(
      reopened.messages.map(m => m.content),
      complete,
    );
  }
});

void test('a redraw followed by late generation does not duplicate the original exchange', () => {
  for (const send of [false, true]) {
    const { page, thread, capture } = conversation();
    if (send) page.observeSend();
    thread.innerHTML = question;
    assert.deepEqual(capture(), first);
    thread.insertAdjacentHTML('beforeend', '<model-response>First answer</model-response>');
    assert.deepEqual(capture(), first);
    thread.innerHTML = exchange;
    thread.lastElementChild?.setAttribute('aria-busy', 'true');
    assert.deepEqual(capture(), first);
  }
});

void test('an earlier exchange with a different answer does not displace a saved reply', () => {
  const { thread, capture } = conversation();
  thread.innerHTML = question;
  assert.deepEqual(capture(), first);
  thread.insertAdjacentHTML(
    'afterbegin',
    question + '<model-response>Earlier answer</model-response>',
  );
  assert.deepEqual(capture(), ['Same question', 'Earlier answer', ...first]);
});

void test('newly visible rows before the returning pair are saved in order', () => {
  const { page, thread, capture } = conversation();
  page.observeSend();
  thread.innerHTML = question;
  assert.deepEqual(capture(), first);
  thread.insertAdjacentHTML(
    'afterbegin',
    '<user-query>Earlier question</user-query><model-response>Earlier answer</model-response>' +
      exchange,
  );
  assert.deepEqual(capture(), ['Earlier question', 'Earlier answer', ...unanswered]);
});

void test('an earlier exchange with its own provider IDs keeps both identical replies', () => {
  const { thread, capture } = conversation();
  thread.innerHTML = question;
  assert.deepEqual(capture(), first);
  thread.insertAdjacentHTML(
    'afterbegin',
    '<user-query data-message-id="earlier">Same question</user-query><model-response data-response-id="earlier-reply">First answer</model-response>',
  );
  assert.deepEqual(capture(), [...first, ...first]);
});
