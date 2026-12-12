import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { dialog } from 'electron';
import { type SmokeContext } from '../src/desktop/test-hooks.ts';
import { CLAUDE_ID, type ProviderId } from '../src/shared/ids.ts';
import { evalBool, evalNumber, evalVoid } from './eval-helpers.ts';
import { type UntilFn } from './inline-result.ts';

export async function observeNotices(
  shell: SmokeContext['shellContents'],
): Promise<() => Promise<void>> {
  // Count each announcement, including replacements while the bar is still visible.
  await evalVoid(
    shell,
    `
    window.noticeCount = 0;
    window.noticeObserver = new MutationObserver(changes => window.noticeCount += changes.length);
    window.noticeObserver.observe(document.querySelector('#notice-text'), { childList: true });
  `,
  );
  return () =>
    evalVoid(
      shell,
      'window.noticeObserver.disconnect(); delete window.noticeObserver; delete window.noticeCount',
    );
}

export async function checkTranscriptNotices(
  provider: ProviderId,
  { shellContents: shell, developmentRoot, refresh }: SmokeContext,
  until: UntilFn,
): Promise<void> {
  const click = (selector: string) =>
    evalVoid(shell, `document.querySelector('${selector}').click()`);
  const hidden = () => evalBool(shell, "document.querySelector('#shell-notice').hidden");
  const count = () => evalNumber(shell, 'window.noticeCount');
  const save = Object.getOwnPropertyDescriptor(dialog, 'showSaveDialog');
  assert.ok(save);
  let exportCount = 0;
  const file = (index: number) => path.join(developmentRoot, `${provider}-${String(index)}.md`);
  for (const action of ['export', 'rename']) {
    assert.ok(
      await evalBool(shell, `document.querySelector('[data-action=${action}]').checkVisibility()`),
      `${provider} shows ${action} on the saved chat`,
    );
  }
  const stopObserving = await observeNotices(shell);
  try {
    dialog.showSaveDialog = () =>
      Promise.resolve({ canceled: false, filePath: file(++exportCount) });
    for (const attempt of [1, 2, 3]) {
      await click('[data-action=export]');
      await until(
        () =>
          evalBool(
            shell,
            `!document.querySelector('#shell-notice').hidden &&
          document.querySelector('#notice-text').textContent === 'Chat exported as Markdown.' &&
          window.noticeCount >= ${String(attempt)}`,
          ),
        `${provider} confirms export ${String(attempt)}`,
      );
      assert.ok((await readFile(file(attempt), 'utf8')).length > 0);
      assert.equal(await count(), attempt, 'one announcement per export');
      if (attempt === 2) continue;
      if (attempt === 1 && provider === CLAUDE_ID) {
        await until(hidden, 'export confirmation fades', 15000);
      } else {
        await click('#dismiss-notice');
      }
      await refresh();
      assert.ok(await hidden(), 'refresh leaves the dismissed notice hidden');
      assert.equal(await count(), attempt);
    }
    for (const title of ['   ', '']) {
      await click('[data-action=rename]');
      await evalVoid(
        shell,
        `
        document.querySelector('#rename-input').value = ${JSON.stringify(title)};
        document.querySelector('#rename-form').requestSubmit();
      `,
      );
      await until(
        () =>
          evalBool(
            shell,
            `document.querySelector('#rename-dialog').open &&
          document.querySelector('#rename-error').textContent === 'Please enter a chat title.'`,
          ),
        'blank titles show an inline error',
      );
      assert.ok(await hidden(), 'no second error behind the dialog');
      assert.equal(await count(), 3);
      await click('#rename-cancel');
    }
  } finally {
    Object.defineProperty(dialog, 'showSaveDialog', save);
    await stopObserving();
  }
}
