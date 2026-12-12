import assert from 'node:assert/strict';
import { dialog, type MessageBoxOptions } from 'electron';
import { type LiveSession, type SmokeContext } from '../src/desktop/test-hooks.ts';
import { type ProviderId } from '../src/shared/ids.ts';
import { type ConversationRecord } from '../src/shared/models.ts';
import { COMPOSER_PROGRESS_SCRIPT, composerProgressSchema } from './claude-sailfish.ts';
import { evalBool, evalNumber, evalSchema, evalVoid } from './eval-helpers.ts';
import { type UntilFn } from './inline-result.ts';

export async function checkReplyTimer(
  provider: ProviderId,
  { shellContents: shell, dispatch, current, state, archive, refresh }: SmokeContext,
  until: UntilFn,
  openSavedChat: (record: ConversationRecord) => Promise<void>,
): Promise<void> {
  const click = (selector: string) =>
    evalVoid(shell, `document.querySelector('${selector}').click()`);
  const progress = () => evalSchema(shell, COMPOSER_PROGRESS_SCRIPT, composerProgressSchema);
  const intervals = () => evalNumber(shell, 'window.replyIntervals.size');
  const stopped = async (action: string) => {
    const row = await progress();
    assert.ok(!row.visible && !row.elapsed, `${provider} hides progress on ${action}`);
    assert.equal(await intervals(), 0, `${provider} cancels the interval on ${action}`);
  };
  const advancing = async (chat: LiveSession, previous = '') => {
    const start = await progress();
    assert.ok(start.placed && start.single && start.animated);
    assert.ok(start.elapsed && start.elapsed >= previous, `${provider} preserves elapsed time`);
    await until(async () => {
      const row = await progress();
      return chat.generating && row.visible && row.elapsed > start.elapsed;
    }, `${provider} advances the timer`);
    assert.equal(await intervals(), 1);
  };
  const holdReply = async () => {
    await dispatch('new', { provider });
    const chat = current();
    assert.ok(chat);
    await until(() => chat.verified && chat.composerReady, `${provider} ready`);
    await evalVoid(chat.contents, 'window.holdReply = true');
    await dispatch('send', { id: chat.record.id, text: 'Describe a gesture' });
    await until(async () => {
      const row = await progress();
      return chat.generating && Boolean(chat.savedAt) && row.visible && Boolean(row.elapsed);
    }, `${provider} starts a saved reply`);
    await advancing(chat);
    return chat;
  };

  const original = Object.getOwnPropertyDescriptor(dialog, 'showMessageBox');
  assert.ok(original);
  // Clearing the text alone would leave the next tick free to repopulate it.
  await evalVoid(
    shell,
    `(() => {
    const start = window.setInterval, stop = window.clearInterval;
    const active = window.replyIntervals = new Set();
    window.setInterval = (callback, delay, ...args) => {
      const id = start(callback, delay, ...args);
      if (delay === 1000) active.add(id);
      return id;
    };
    window.clearInterval = id => { active.delete(id); stop(id); };
    window.restoreIntervals = () => {
      window.setInterval = start;
      window.clearInterval = stop;
      delete window.replyIntervals;
      delete window.restoreIntervals;
    };
  })()`,
  );
  try {
    dialog.showMessageBox = (_parent: unknown, options?: MessageBoxOptions) => {
      assert.match(options?.buttons?.[1] ?? '', /^(Delete saved chat|Sign out)$/);
      return Promise.resolve({ response: 1, checkboxChecked: false });
    };
    const first = await holdReply();
    const left = await progress();
    await click('#new-chat');
    await until(
      () => evalBool(shell, '!document.querySelector("[data-action=return]").hidden'),
      `${provider} opens New chat`,
    );
    await stopped('New chat');
    await click('[data-action=return]');
    await until(
      async () => first.generating && (await progress()).visible,
      `${provider} returns to the ongoing reply`,
    );
    await advancing(first, left.elapsed);
    await evalVoid(first.contents, 'window.finishReply()');
    await until(
      () =>
        !first.generating &&
        evalBool(shell, 'document.querySelector("#reply-state").textContent === "Reply complete"'),
      `${provider} finishes the resumed reply`,
    );
    await stopped('completion');

    const deleting = await holdReply();
    await openSavedChat(deleting.record);
    assert.ok(deleting.generating);
    await stopped('opening the saved chat');
    await click('[data-action=delete]');
    await until(
      () =>
        !current() &&
        !state().records.some(record => record.id === deleting.record.id) &&
        evalBool(shell, 'Boolean(document.querySelector(".launcher"))'),
      `${provider} deletes the open chat`,
    );
    await stopped('deletion');

    const signingOut = await holdReply();
    await click('[data-action=privacy]');
    await until(
      () => evalBool(shell, 'Boolean(document.querySelector("#settings-providers"))'),
      `${provider} opens Settings`,
    );
    assert.ok(signingOut.generating);
    await stopped('Settings');
    await click(`[data-action=provider-sign-out][data-provider="${provider}"]`);
    await until(
      () =>
        !current() &&
        !state().setup.confirmed.includes(provider) &&
        evalBool(
          shell,
          `Boolean(document.querySelector('[data-action=setup-connect][data-provider="${provider}"]'))`,
        ),
      `${provider} signs out`,
    );
    await stopped('sign-out');
    await archive.remove(first.record.id);
    await archive.remove(signingOut.record.id);
    await refresh();
  } finally {
    Object.defineProperty(dialog, 'showMessageBox', original);
    await evalVoid(shell, 'window.restoreIntervals?.()');
  }
}
