import assert from 'node:assert/strict';
import { dialog, type MessageBoxOptions, type WebContents } from 'electron';
import { newConversation, recordSummary } from '../src/desktop/archive.ts';
import { type SmokeContext } from '../src/desktop/test-hooks.ts';
import { CHATGPT_ID } from '../src/shared/ids.ts';
import { IPC_CHANNELS, type HistoryRecordsPayload } from '../src/shared/ipc.ts';
import { selectFits } from './chat-layout.ts';
import { evalBool, evalString, evalVoid } from './eval-helpers.ts';
import { type UntilFn } from './inline-result.ts';
import { checkForgedHistoryMessage } from './security-check.ts';

async function checkHistoryUpdates(panel: WebContents, until: UntilFn): Promise<void> {
  const records = Array.from({ length: 240 }, (_, index) => ({
    ...recordSummary(newConversation(CHATGPT_ID)),
    title: 'Train trip ' + String(index),
    preview: 'A weekend by the lake',
  }));
  const first = records[0];
  const last = records.at(-1);
  assert.ok(first && last);
  function show(payload: HistoryRecordsPayload) {
    panel.send(IPC_CHANNELS.appHistoryRecords, payload);
  }
  show({ query: '', total: records.length, records, selected: first.id });
  await until(
    () => evalBool(panel, "document.querySelectorAll('.history-row').length === 240"),
    'later batches of saved chats',
  );
  assert.ok(
    await evalBool(
      panel,
      `(() => {
        const list = document.querySelector('#conversation-list');
        const height = list.firstElementChild.offsetHeight;
        const estimate = list.lastElementChild.offsetHeight;
        window.olderChat = list.lastElementChild;
        window.olderChat.focus();
        return Math.abs(height - estimate) < 12;
      })()`,
    ),
    'the offscreen size estimate includes row padding only once',
  );
  const changed = { ...first, title: 'Updated trip' };
  show({
    query: '',
    total: records.length,
    records: [changed, ...records.slice(1)],
    selected: last.id,
  });
  await until(
    () => evalBool(panel, "document.querySelector('.history-row').title === 'Updated trip'"),
    'the latest chat updated',
  );
  assert.ok(
    await evalBool(
      panel,
      `document.activeElement === window.olderChat &&
       window.olderChat.matches('[aria-current=true]') &&
       document.querySelectorAll('.history-row[aria-current]').length === 1`,
    ),
    'a save preserves the focused button and updates the selection',
  );
  await evalVoid(panel, "delete window.olderChat; document.querySelector('#search').focus()");
}

export async function checkSavedChats(
  { win, archive, refresh, shellContents: shell, historyView, state, dispatch }: SmokeContext,
  until: UntilFn,
): Promise<void> {
  const opening = 'Plan a weekend trip by train and suggest a few things to do near the station.';
  const chats = ['Oslo', 'Paris'].map(city => {
    const chat = newConversation(CHATGPT_ID);
    chat.title = opening.slice(0, 64);
    chat.updatedAt = '2026-01-02T10:00:00.000Z';
    chat.messages = [
      { role: 'user', content: opening + '\nSecond line' },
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
  const click = (selector: string) =>
    evalVoid(shell, `document.querySelector('${selector}').click()`);
  const readList = archive.list.bind(archive);
  const barrier = Promise.withResolvers<undefined>();
  let scans = 0;
  archive.list = async () => {
    scans++;
    await barrier.promise;
    return readList();
  };
  try {
    await click('#history-toggle');
    win.emit('resize');
    await until(
      () => Boolean(historyView()?.getVisible()),
      'History opens before the scan finishes',
    );
    const loading = historyView();
    assert.ok(loading);
    await until(
      () =>
        evalBool(
          loading.webContents,
          `
      document.activeElement.id === 'search' &&
      document.querySelector('#conversation-list').inert &&
      !document.querySelector('.history-empty')
    `,
        ),
      'the search field is ready without a misleading empty state',
    );
    await evalVoid(loading.webContents, "document.querySelector('#close-history').click()");
    await until(() => !loading.getVisible(), 'can close while the scan is pending');
    await click('#history-toggle');
    await until(() => loading.getVisible(), 'can reopen while the scan is pending');
    assert.equal(scans, 1, 'reuses the in-flight scan');
  } finally {
    archive.list = readList;
    barrier.resolve(undefined);
  }
  const view = historyView();
  assert.ok(view);
  const panel = view.webContents;
  await until(
    () => evalBool(panel, "Boolean(document.querySelector('.history-row'))"),
    'loaded the saved chats on demand',
  );
  assert.ok(
    await evalBool(
      shell,
      "window.justChat.invoke('state').then(snapshot => !('records' in snapshot))",
    ),
    'action replies leave the archive on the History channel too',
  );
  await evalVoid(
    shell,
    `{
      const unsubscribe = window.justChat.subscribe(snapshot => {
        window.archiveSentToShell = 'records' in snapshot;
        unsubscribe();
      });
    }`,
  );
  await refresh();
  assert.ok(
    await evalBool(shell, 'window.archiveSentToShell === false'),
    'routine state updates leave the archive on the History channel',
  );
  await evalVoid(shell, 'delete window.archiveSentToShell');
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
  await evalVoid(panel, "window.firstRow = document.querySelector('.history-row')");
  win.emit('resize');
  assert.ok(
    await evalBool(panel, "window.firstRow === document.querySelector('.history-row')"),
    'resizing leaves unchanged History rows in place',
  );
  await evalVoid(panel, 'delete window.firstRow');
  await checkHistoryUpdates(panel, until);
  await refresh();
  await until(
    () => evalBool(panel, `Boolean(document.querySelector('${row(oslo.id)}'))`),
    'back to the saved chats on disk',
  );
  checkForgedHistoryMessage({ shellContents: shell, historyView });
  const text = (id: string) => evalString(panel, `document.querySelector('${row(id)}').innerText`);
  assert.match(await text(oslo.id), /Oslo/);
  assert.match(await text(paris.id), /Paris/);
  assert.ok((await text(oslo.id)).includes(opening));
  assert.doesNotMatch(await text(oslo.id), /Second line/);
  assert.equal(view.getBounds().width, win.getContentSize()[0], 'history fills the window');
  assert.equal(view.getBounds().height, win.getContentSize()[1]);
  assert.equal(
    await evalString(panel, `document.querySelector('${row(oslo.id)} time').dateTime`),
    oslo.updatedAt,
  );
  const filter = (id: string) =>
    evalVoid(
      panel,
      `{const field=document.querySelector('#history-filter');field.value='${id}';field.dispatchEvent(new Event('change'));}`,
    );
  assert.ok(
    await evalBool(panel, selectFits('history-filter')),
    'All providers keeps the chevron inside the pill and the whole filter clickable',
  );
  await filter('claude');
  assert.ok(await evalBool(panel, `!document.querySelector('${row(oslo.id)}')`));
  await filter('chatgpt');
  assert.ok(await evalBool(panel, `Boolean(document.querySelector('${row(oslo.id)}'))`));
  await filter('');
  await search(opening.slice(0, 30));
  await until(
    () =>
      evalBool(
        panel,
        '!document.querySelector("#conversation-list").inert && document.querySelectorAll(".history-row").length === 2',
      ),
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
  assert.ok(
    await evalBool(
      panel,
      `(() => {
    const list = document.querySelector('#conversation-list');
    const row = list.firstElementChild;
    ${input('paris')}
    row.click();
    return list.firstElementChild === row && list.inert && list.getAttribute('aria-busy') === 'true';
  })()`,
    ),
    'the prior rows remain visible but inactive while searching',
  );
  await only(paris.id);
  await evalVoid(
    panel,
    `{
      const row = document.querySelector('.history-row');
      row.dataset.id = '${oslo.id}';
      row.click();
      row.dataset.id = '${paris.id}';
    }`,
  );
  assert.ok(view.getVisible(), 'a stale row cannot open a chat outside the current search');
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
  assert.ok(
    await evalBool(
      shell,
      `(() => {
        const dialog = document.querySelector('#rename-dialog');
        const signIn = document.querySelector('#claude-link-dialog');
        return getComputedStyle(dialog).backgroundColor === getComputedStyle(signIn).backgroundColor &&
          [...dialog.querySelectorAll('button')].every(button =>
            parseFloat(getComputedStyle(button).borderRadius) >= button.clientHeight / 2);
      })()`,
    ),
    'rename uses the same dialog palette and rounded actions as sign-in',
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
  // The user can request History while the saved chat's sign-in page is opening.
  await evalVoid(
    shell,
    `document.querySelector('[data-action="providers"]').click();
     document.querySelector('#history-toggle').click();`,
  );
  await until(() => state().auth?.provider === CHATGPT_ID, 'sign in to the saved provider');
  const historyClosed = () =>
    !view.getVisible() &&
    evalBool(
      shell,
      `!document.body.classList.contains('history-open') &&
        document.querySelector('#history-toggle[aria-expanded=false]:not([aria-busy])') !== null`,
    );
  await until(historyClosed, 'sign-in closes an overlapping History request');
  // A request sent before the shell sees the new state can reach main after sign-in starts.
  assert.ok(
    await evalBool(
      shell,
      `(() => {
        const toggle = document.querySelector('#history-toggle');
        toggle.click();
        return toggle.getAttribute('aria-busy') === 'true';
      })()`,
    ),
  );
  await until(historyClosed, 'a declined History request clears its busy state');
  await dispatch('setup-close');
  for (const chat of chats) await archive.remove(chat.id);
  await refresh();
}
