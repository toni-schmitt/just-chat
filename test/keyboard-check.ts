import assert from 'node:assert/strict';
import type { WebContents } from 'electron';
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
  // Wait for both shortcuts to reach the renderer before checking that neither took effect.
  await evalVoid(
    shell,
    `
    window.receivedShortcuts = [];
    window.stopListening = window.justChat.onShortcut(command => window.receivedShortcuts.push(command));
    void 0;
  `,
  );
  press(shell, 'F6');
  press(shell, 'k', true);
  press(shell, 'n', true);
  await until(
    () => evalBool(shell, "receivedShortcuts.join() === 'search,new'"),
    `${provider} receives both shortcuts`,
  );
  await evalVoid(
    shell,
    'stopListening(); delete window.stopListening; delete window.receivedShortcuts',
  );
  assert.equal(
    await evalString(shell, "window.justChat.invoke('state').then(state => state.screen)"),
    'provider',
  );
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
