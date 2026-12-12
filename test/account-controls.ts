import assert from 'node:assert/strict';
import { dialog, Menu, type MessageBoxOptions } from 'electron';
import { newConversation } from '../src/desktop/archive.ts';
import { type SmokeContext } from '../src/desktop/test-hooks.ts';
import { CHATGPT_ID } from '../src/shared/ids.ts';
import { evalBool, evalString, evalVoid } from './eval-helpers.ts';
import { type UntilFn } from './inline-result.ts';

export async function checkAccountControls(
  { archive, dispatch, current, shellContents: shell, state }: SmokeContext,
  until: UntilFn,
): Promise<void> {
  const view = Menu.getApplicationMenu()?.items.find(item => item.label === 'View')?.submenu;
  assert.ok(view);
  for (const [selector, key, label] of [
    ['#new-chat', 'N', 'New chat'],
    ['#history-toggle', 'K', 'Search History'],
  ] as const) {
    assert.equal(view.items.find(item => item.accelerator === `CmdOrCtrl+${key}`)?.label, label);
    assert.ok(
      await evalBool(
        shell,
        `(() => {
          const button = document.querySelector('${selector}');
          const copy = button.cloneNode(true);
          copy.querySelectorAll('[aria-hidden=true]').forEach(node => node.remove());
          const text = copy.textContent.trim();
          return text === '${label}' && (button.getAttribute('aria-label') ?? text) === text &&
            button.title.startsWith(text + ' (');
        })()`,
      ),
      label,
    );
  }

  assert.ok(
    await evalBool(
      shell,
      `document.querySelector('[data-action=privacy]').getAttribute('aria-label') === 'Settings' &&
       document.querySelector('.shell-actions [data-action=providers]').textContent.trim() === 'Sign in' &&
       document.querySelectorAll('[data-action=policy] .chat-sr').length === 4 &&
       [...document.querySelectorAll('[data-action=policy] .chat-sr')].every(cue => cue.textContent === '(opens in browser)') &&
       document.querySelector('#archive-options').getAttribute('aria-label') === 'Saved chat actions' &&
       document.querySelector('[data-action=delete]').textContent.trim() === 'Delete saved chat' &&
       document.querySelector('#rename-heading').textContent === 'Rename chat' &&
       document.querySelector('[data-action=paste-link]').textContent.trim() === 'Paste sign-in link' &&
       document.querySelector('#claude-link-title').textContent === 'Paste sign-in link'`,
    ),
  );

  await dispatch('new', { provider: CHATGPT_ID });
  const chat = current();
  assert.ok(chat);
  await until(() => chat.verified && chat.composerReady, 'private ChatGPT chat');
  await evalVoid(shell, "document.querySelector('[data-mode=original]').click()");
  await until(() => chat.panel === 'original', 'Original view');
  const guest = chat.contents;
  await evalVoid(
    guest,
    `document.querySelector('header').insertAdjacentHTML('beforeend',
    '<button id="save-chat">Save chat</button>')`,
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.ok(
      await evalBool(
        guest,
        `!document.querySelector('#save-chat').dispatchEvent(
          new MouseEvent('click', { bubbles: true, cancelable: true }))`,
      ),
    );
    await until(
      () => evalBool(shell, "!document.querySelector('#shell-notice').hidden"),
      'save notice',
    );
    assert.equal(
      await evalString(shell, "document.querySelector('#notice-text').textContent"),
      'Just Chat can’t save this chat to your ChatGPT history.',
    );
    await evalVoid(shell, "document.querySelector('#dismiss-notice').click()");
    assert.ok(chat.verified);
  }
  await evalVoid(
    guest,
    `hideIndicators(); document.querySelector('[aria-label="Send message"]').click()`,
  );
  await until(() => state().notice.includes('before sending'), 'separate send notice');
  assert.doesNotMatch(state().notice, /save|history/i);
  await evalVoid(guest, 'window.restoreIndicators()');
  await until(() => chat.verified, 'private mode restored');
  await evalVoid(shell, "document.querySelector('[data-action=privacy]').click()");
  await until(
    () => evalBool(shell, "document.querySelector('#settings-providers') !== null"),
    'Settings',
  );
  const saved = newConversation(CHATGPT_ID);
  saved.messages.push({ role: 'user', content: 'Keep this chat' });
  await archive.save(saved);
  const original = Object.getOwnPropertyDescriptor(dialog, 'showMessageBox');
  assert.ok(original);
  const accounts = state().setup.confirmed;
  const questions: MessageBoxOptions[] = [];
  dialog.showMessageBox = (_parent: unknown, options?: MessageBoxOptions) => {
    assert.ok(options);
    questions.push(options);
    return Promise.resolve({ response: questions.length === 1 ? 0 : 1, checkboxChecked: false });
  };
  try {
    await dispatch('provider-sign-out', { provider: CHATGPT_ID });
    const question = questions[0];
    assert.ok(question);
    assert.equal(question.message, 'Sign out of ChatGPT in Just Chat?');
    assert.match(question.detail ?? '', /close.*open chat/i);
    assert.match(question.detail ?? '', /saved chats.*History/);
    assert.deepEqual(question.buttons, ['Cancel', 'Sign out']);
    assert.equal(question.defaultId, 0);
    assert.equal(question.cancelId, 0);
    assert.equal(current(), chat);
    assert.deepEqual(state().setup.confirmed, accounts);
    assert.equal(await evalString(guest, "localStorage.getItem('fixture.session')"), 'signed-in');
    await evalVoid(
      shell,
      "document.querySelector('[data-action=provider-sign-out][data-provider=chatgpt]').click()",
    );
    await until(() => !state().setup.confirmed.includes(CHATGPT_ID), 'sign-out confirmed');
    assert.equal(questions.length, 2);
    assert.equal(current(), null);
    assert.deepEqual(
      state().setup.confirmed,
      accounts.filter(id => id !== CHATGPT_ID),
    );
    const signIn = /Sign in to ChatGPT in Settings first/;
    await assert.rejects(dispatch('new', { provider: CHATGPT_ID }), signIn);
    await assert.rejects(dispatch('resume', { id: saved.id }), signIn);
    assert.deepEqual((await archive.get(saved.id)).messages, saved.messages);
  } finally {
    Object.defineProperty(dialog, 'showMessageBox', original);
    await archive.remove(saved.id);
  }
}
