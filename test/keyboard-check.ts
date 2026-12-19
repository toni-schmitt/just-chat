import assert from 'node:assert/strict';
import type { WebContents } from 'electron';
import { IPC_CHANNELS } from '../src/shared/ipc.ts';
import { evalBool, evalString, evalVoid } from './eval-helpers.ts';
import { type UntilFn } from './inline-result.ts';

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

export async function checkHomeHistoryKeyboard(shell: WebContents, until: UntilFn): Promise<void> {
  const backOnToolbar = () =>
    evalBool(
      shell,
      `!document.body.classList.contains('history-open') &&
        document.activeElement.id === 'history-toggle'`,
    );
  const open = async () => {
    press(shell, 'k', true);
    await until(
      () => evalBool(shell, "document.body.classList.contains('history-open')"),
      'History covers the provider cards',
    );
  };
  await open();
  press(shell, 'n', true);
  await until(
    () =>
      evalBool(
        shell,
        `!document.body.classList.contains('history-open') &&
          document.activeElement === document.querySelector('.launcher-choice') &&
          document.activeElement.checkVisibility({ visibilityProperty: true })`,
      ),
    'New chat closes History and focuses the first visible provider',
  );
  // Send Escape in the same task, before the visibility acknowledgement arrives.
  assert.ok(
    await evalBool(
      shell,
      `(() => {
        const toggle = document.querySelector('#history-toggle');
        toggle.click();
        if (toggle.getAttribute('aria-busy') !== 'true') return false;
        const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        document.activeElement.dispatchEvent(escape);
        return escape.defaultPrevented && !toggle.hasAttribute('aria-busy');
      })()`,
    ),
    'Escape cancels a pending History request',
  );
  await until(backOnToolbar, 'cancelling History returns focus to the toolbar');
  await open();
  // A native shortcut can move focus back to the shell under the overlay.
  shell.focus();
  press(shell, 'Escape');
  await until(backOnToolbar, 'Escape in the shell dismisses an open History panel');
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
