import assert from 'node:assert/strict';
import { dialog, type MessageBoxOptions } from 'electron';
import { newConversation } from '../src/desktop/archive.ts';
import { type SmokeContext } from '../src/desktop/test-hooks.ts';
import { CHATGPT_ID } from '../src/shared/ids.ts';
import { evalBool, evalString, evalVoid } from './eval-helpers.ts';
import { type UntilFn } from './inline-result.ts';

export async function checkSavedChats(
  { archive, refresh, shellContents: shell, historyView, state, dispatch }: SmokeContext,
  until: UntilFn,
): Promise<void> {
  const opening = 'Plan a weekend trip by train and suggest a few things to do near the station.';
  const chats = ['Oslo', 'Paris'].map(city => {
    const chat = newConversation(CHATGPT_ID);
    chat.title = opening.slice(0, 64);
    chat.updatedAt = '2026-01-02T10:00:00.000Z';
    chat.messages = [
      { role: 'user', content: opening },
      { role: 'assistant', content: 'Which city?' },
      { role: 'user', content: city },
      {
        role: 'assistant',
        content: city === 'Oslo' ? 'Visit the fjord.' : 'Walk along the Seine.',
      },
      { role: 'user', content: 'Thanks!' },
      { role: 'assistant', content: 'Enjoy the trip.' },
    ];
    return chat;
  });
  const [oslo, paris] = chats;
  assert.ok(oslo && paris);
  for (const chat of chats) await archive.save(chat);
  await refresh();
  const click = (selector: string) =>
    evalVoid(shell, `document.querySelector('${selector}').click()`);
  await click('#history-toggle');
  await until(() => Boolean(historyView()?.getVisible()), 'History opens');
  const view = historyView();
  assert.ok(view);
  const panel = view.webContents;
  const row = (id: string) => `.history-row[data-id="${id}"]`;
  const input = (text: string) =>
    `{ const field = document.querySelector('#search'); field.value = ${JSON.stringify(text)}; field.dispatchEvent(new Event('input')); }`;
  const search = (text: string) => evalVoid(panel, input(text));
  const key = (name: string, composing = false) =>
    evalVoid(
      panel,
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key: '${name}', bubbles: true, cancelable: true, isComposing: ${String(composing)}
    }))`,
    );
  await until(
    () =>
      evalBool(
        panel,
        `document.activeElement.id === 'search' && Boolean(document.querySelector('${row(oslo.id)}'))`,
      ),
    'search focused',
  );
  const text = (id: string) => evalString(panel, `document.querySelector('${row(id)}').innerText`);
  assert.match(await text(oslo.id), /Oslo/);
  assert.match(await text(paris.id), /Paris/);
  await search(opening.slice(0, 30));
  await until(
    () => evalBool(panel, 'document.querySelectorAll(".history-row").length === 2'),
    'both similar chats',
  );
  await key('Enter', true);
  await key('ArrowDown', true);
  assert.ok(await evalBool(panel, "document.activeElement.id === 'search'"));
  await key('ArrowDown');
  assert.ok(
    await evalBool(panel, "document.activeElement === document.querySelector('.history-row')"),
  );
  await key('ArrowDown');
  assert.ok(
    await evalBool(
      panel,
      "document.activeElement === document.querySelectorAll('.history-row')[1]",
    ),
  );
  await key('ArrowUp');
  await key('ArrowUp');
  assert.ok(await evalBool(panel, "document.activeElement.id === 'search'"));
  const only = (id: string) =>
    until(
      () =>
        evalBool(
          panel,
          `document.querySelectorAll('.history-row').length === 1 && Boolean(document.querySelector('${row(id)}'))`,
        ),
      'only the matching chat',
    );
  await search('paris');
  await only(paris.id);
  await search('no such city');
  await until(
    () => evalBool(panel, 'Boolean(document.querySelector(".history-empty"))'),
    'no matches',
  );
  await key('Enter');
  await evalVoid(
    panel,
    `${input('SEINE')}
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    ${input('fjord')}`,
  );
  await only(oslo.id);
  assert.equal(state().screen, 'privacy');
  await search('visit the fjord');
  await key('Enter');
  await until(
    () =>
      evalBool(
        shell,
        "document.querySelector('.transcript')?.innerText.includes('Visit the fjord.') === true",
      ),
    'opens the matching saved chat',
  );
  assert.equal(
    await evalString(shell, "document.querySelector('#toolbar-title').textContent"),
    'Saved chat',
  );
  for (const [action, label] of [
    ['rename', 'Rename'],
    ['export', 'Export Markdown'],
    ['delete', 'Delete saved chat'],
  ] as const) {
    const button = `document.querySelector('.transcript-heading [aria-label="Saved chat actions"] [data-action="${action}"]')`;
    assert.ok(await evalBool(shell, `${button}.checkVisibility()`), action);
    assert.equal(await evalString(shell, `${button}.textContent.trim()`), label);
  }
  assert.ok(
    await evalBool(
      shell,
      `document.querySelector('[data-action="providers"]').checkVisibility() &&
       document.querySelector('[data-action="resume"]').hidden && !document.querySelector('.transcript-note')`,
    ),
  );
  await click('[data-action="rename"]');
  await until(
    () => evalBool(shell, "document.querySelector('#rename-dialog').open"),
    'rename available',
  );
  await click('#rename-cancel');
  const save = Object.getOwnPropertyDescriptor(dialog, 'showSaveDialog');
  const confirm = Object.getOwnPropertyDescriptor(dialog, 'showMessageBox');
  assert.ok(save && confirm);
  let exported = false;
  let asked = false;
  try {
    dialog.showSaveDialog = () => {
      exported = true;
      return Promise.resolve({ canceled: true, filePath: '' });
    };
    dialog.showMessageBox = (_parent: unknown, options?: MessageBoxOptions) => {
      assert.ok(options);
      assert.deepEqual(options.buttons, ['Cancel', 'Delete saved chat']);
      assert.equal(options.defaultId, 0);
      assert.equal(options.cancelId, 0);
      asked = true;
      return Promise.resolve({ response: 0, checkboxChecked: false });
    };
    await click('[data-action="export"]');
    await until(() => exported, 'export offered');
    await click('[data-action="delete"]');
    await until(() => asked, 'delete confirmation offered');
    assert.deepEqual(await archive.get(oslo.id), oslo);
  } finally {
    Object.defineProperty(dialog, 'showSaveDialog', save);
    Object.defineProperty(dialog, 'showMessageBox', confirm);
  }
  await click('[data-action="providers"]');
  await until(() => state().auth?.provider === CHATGPT_ID, 'sign in to the saved provider');
  await dispatch('setup-close');
  for (const chat of chats) await archive.remove(chat.id);
  await refresh();
}
