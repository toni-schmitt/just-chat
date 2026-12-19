import assert from 'node:assert/strict';
import type { WebContents } from 'electron';
import type { SmokeContext } from '../src/desktop/test-hooks.ts';
import type { ProviderId } from '../src/shared/ids.ts';
import { IPC_CHANNELS } from '../src/shared/ipc.ts';
import { clickLiveWidget } from './claude-sailfish.ts';
import { evalBool, evalString, evalVoid } from './eval-helpers.ts';
import { liveWidgetFrame, type UntilFn } from './inline-result.ts';

function press(shell: WebContents, keyCode: string, shortcut = false): void {
  const modifier = process.platform === 'darwin' ? 'meta' : 'control';
  const modifiers: ('meta' | 'control')[] = shortcut ? [modifier] : [];
  shell.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  if (!shortcut && keyCode.length === 1) shell.sendInputEvent({ type: 'char', keyCode });
  shell.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}

const draft = "document.querySelector('#chat-draft')";
const focused =
  "document.activeElement.id === 'chat-draft' && document.activeElement.checkVisibility()";

export async function checkPreviewKeyboard(
  provider: ProviderId,
  { dispatch, current, shellContents: shell }: SmokeContext,
  until: UntilFn,
): Promise<void> {
  await dispatch('new', { provider });
  const session = current();
  assert.ok(session);
  const guest = session.contents;
  await until(() => session.verified && session.composerReady, 'ready for keyboard input');
  await evalVoid(
    guest,
    `window.fixtureDelay = 0;
    window.fixtureStream = answer => {
      answer.dataset.messageAuthorRole = 'assistant';
      answer.innerHTML = '<div class="markdown">Choose an edge.</div><iframe title="Guide" sandbox="allow-scripts"></iframe>';
      answer.querySelector('iframe').srcdoc = '<button onclick="this.textContent = Number(this.textContent) + 1">0</button>';
      document.querySelector('#messages').append(answer);
    }; void 0`,
  );
  const add = async (id: string) => {
    const previous = session.resultKey;
    await evalVoid(guest, `window.fixtureMessageId = ${JSON.stringify(id)}`);
    await dispatch('send', { id: session.record.id, text: `Show a ${id} guide` });
    await until(
      async () =>
        session.reply.status === 'complete' &&
        session.resultKey !== previous &&
        Boolean(await liveWidgetFrame(guest, shell)),
      `${provider} opens the ${id} guide`,
    );
    const frame = await liveWidgetFrame(guest, shell);
    assert.ok(frame);
    return frame;
  };
  const first = await add('phone');
  const second = await add('tablet');
  const version = session.panelVersion;
  const button = "document.querySelector('button')";
  await clickLiveWidget(guest, shell, second, button);
  const focusReply = async (index: number, key: string): Promise<void> => {
    await evalVoid(shell, `document.querySelectorAll('.inline-result')[${String(index)}].focus()`);
    press(shell, key);
  };
  await focusReply(0, 'Space');
  await until(() => guest.focusedFrame === first, 'Space focuses the earlier running guide');
  assert.equal(session.panelVersion, version, 'keyboard focus does not reopen a reply');
  const tab = async (): Promise<void> => {
    guest.debugger.attach('1.3');
    try {
      for (const type of ['rawKeyDown', 'keyUp']) {
        await guest.debugger.sendCommand('Input.dispatchKeyEvent', {
          type,
          key: 'Tab',
          code: 'Tab',
          windowsVirtualKeyCode: 9,
        });
      }
    } finally {
      guest.debugger.detach();
    }
  };
  await tab();
  await until(
    () => evalBool(first, `document.activeElement === ${button}`),
    'Tab enters the guide',
  );
  await focusReply(1, 'Enter');
  await until(() => guest.focusedFrame === second, 'Enter focuses the later guide');
  // The earlier click left Chromium's tab order at the last button.
  await tab();
  await until(
    () => evalBool(second, `document.hasFocus() && document.activeElement === ${button}`),
    'Tab enters a previously used guide from the start',
  );
  await tab();
  await until(() => guest.focusedFrame !== second, 'Tab leaves the last control');
  assert.ok(
    await evalBool(guest, "document.activeElement.matches('body,iframe[data-jc-live-frame]')"),
  );
  if (guest.focusedFrame === guest.mainFrame) await tab();
  await until(() => evalBool(shell, focused), 'Tab reaches the Unified composer');
  // The provider removes the first answer during activation. Reopening it
  // used to close the selected answer before the missing one could open.
  await evalVoid(
    guest,
    `(() => {
    const older = document.querySelector('[data-message-id=phone]');
    const remove = () => older.remove();
    older.querySelector('iframe').addEventListener('focus', remove, { once: true });
    document.querySelector('[data-just-chat-result=inline]').addEventListener('beforetoggle', remove, { once: true });
  })()`,
  );
  await focusReply(0, 'Enter');
  await until(
    async () =>
      first.detached &&
      (await evalBool(shell, "document.querySelectorAll('.inline-result').length === 1")) &&
      (await liveWidgetFrame(guest, shell)) === second,
    'the other guide stays visible when the focused answer disappears',
  );
  assert.equal(session.panelVersion, version, 'neither guide needed to reopen');
  await evalVoid(shell, "document.querySelector('[data-mode=original]').click()");
  await until(() => session.panel === 'original', 'switch to Original after removal');
  await evalVoid(shell, "document.querySelector('[data-mode=unified]').click()");
  await until(
    async () => (await liveWidgetFrame(guest, shell)) === second,
    'the surviving guide returns in Unified',
  );
  assert.equal(await evalString(second, `${button}.textContent`), '1');
  await clickLiveWidget(guest, shell, second, button);
  assert.equal(await evalString(second, `${button}.textContent`), '2');
}

export async function checkOptionsKeyboard(
  shell: WebContents,
  until: UntilFn,
  provider: string,
): Promise<void> {
  const options = "document.querySelector('#chat-options')";
  await until(
    () =>
      evalBool(
        shell,
        `${options}.checkVisibility() && ${options}.contains(document.activeElement)`,
      ),
    `${provider} focuses session options`,
  );
  press(shell, 'F6');
  await until(
    () => evalBool(shell, `${options}.hidden && ${focused}`),
    `${provider} F6 closes session options and returns to the composer`,
  );
}

export async function checkComposerCycle(
  shell: WebContents,
  until: UntilFn,
  label: string,
): Promise<void> {
  const before = await evalString(shell, `${draft}.value`);
  await evalVoid(
    shell,
    `${draft}.focus(); ${draft}.setSelectionRange(${draft}.value.length, ${draft}.value.length)`,
  );
  press(shell, 'F6');
  await until(
    () =>
      evalBool(
        shell,
        "document.activeElement.id === 'history-toggle' && document.activeElement.checkVisibility()",
      ),
    `${label} F6 reaches History`,
  );
  press(shell, 'F6');
  const word = 'test';
  for (const letter of word) press(shell, letter);
  await until(
    () => evalBool(shell, `${focused} && ${draft}.value === ${JSON.stringify(before + word)}`),
    `${label} second F6 returns typing to the composer`,
  );
  for (let remaining = word.length; remaining > 0; remaining--) press(shell, 'Backspace');
  await until(
    () => evalBool(shell, `${draft}.value === ${JSON.stringify(before)}`),
    `${label} restores draft`,
  );
}

export async function checkDiagramKeyboard(
  shell: WebContents,
  until: UntilFn,
  root: string,
  provider: string,
): Promise<void> {
  const expand = `${root}.querySelector('#u-diag-expand')`;
  await evalVoid(shell, `${expand}.focus(); ${expand}.click()`);
  const inside = `Boolean(${root}.activeElement?.closest('dialog:modal'))`;
  await until(() => evalBool(shell, inside), `${provider} focuses the enlarged diagram`);
  // Observe the attempts themselves. A modal can silently reject focus, and
  // navigation and the History flyout can finish after the shortcuts arrive.
  await evalVoid(
    shell,
    `(() => {
      const log = window.diagramKeys = [];
      const listeners = new AbortController();
      const { signal } = listeners;
      window.addEventListener('keydown', event => {
        if (event.key === 'F6') log.push(event.defaultPrevented ? 'intercepted' : 'F6');
      }, { signal });
      document.querySelector('#new-chat').addEventListener('click', () => log.push('clicked'), { capture: true, signal });
      const unsubscribe = window.justChat.onShortcut(command => log.push(command));
      window.stopListening = () => { unsubscribe(); listeners.abort(); };
    })()`,
  );
  let historyRequested = false;
  const recordHistory = (): void => {
    historyRequested = true;
  };
  shell.ipc.on(IPC_CHANNELS.appHistoryToggle, recordHistory);
  try {
    press(shell, 'F6');
    await until(() => evalBool(shell, 'diagramKeys.length > 0'), `${provider} receives F6`);
    press(shell, 'k', true);
    press(shell, 'n', true);
    await until(
      () => evalBool(shell, "diagramKeys.includes('new')"),
      `${provider} receives the New conversation shortcut`,
    );
    assert.equal(await evalString(shell, 'diagramKeys.join()'), 'F6,search,new');
    // Round-trip to the main process after the renderer handled both commands.
    assert.equal(
      await evalString(shell, "window.justChat.invoke('state').then(state => state.screen)"),
      'provider',
    );
    assert.equal(historyRequested, false, `${provider} never requests History over the diagram`);
  } finally {
    shell.ipc.off(IPC_CHANNELS.appHistoryToggle, recordHistory);
    await evalVoid(
      shell,
      'stopListening(); delete window.stopListening; delete window.diagramKeys',
    );
  }
  assert.ok(
    await evalBool(
      shell,
      `${inside} && document.querySelector('#history-toggle').getAttribute('aria-expanded') === 'false'`,
    ),
    `${provider} keeps the diagram active without opening History`,
  );
  press(shell, 'Escape');
  await until(
    () =>
      evalBool(shell, `!${root}.querySelector('dialog') && ${root}.activeElement === ${expand}`),
    `${provider} Escape restores the expand button`,
  );
  press(shell, 'F6');
  await until(() => evalBool(shell, focused), `${provider} F6 leaves the inline controls`);
  await checkComposerCycle(shell, until, `${provider} after closing the diagram`);
}
