import assert from 'node:assert/strict';
import { type SmokeContext } from '../src/desktop/test-hooks.ts';
import { newConversation } from '../src/desktop/archive.ts';
import { PROVIDER_IDS } from '../src/shared/ids.ts';
import { IPC_CHANNELS } from '../src/shared/ipc.ts';
import { type ChatMessage, type CurrentSessionState } from '../src/shared/models.ts';
import { COMPOSER_PROGRESS_SCRIPT, composerProgressSchema } from './claude-sailfish.ts';
import { evalBool, evalNumber, evalSchema, evalVoid } from './eval-helpers.ts';

type Wait = (check: () => boolean | Promise<boolean>, label: string) => Promise<void>;

const toolbarFits = `(() => {
  const title = document.querySelector('#toolbar-title');
  const history = document.querySelector('#history-toggle');
  const shortcut = history.querySelector('kbd');
  return innerWidth === 980 && document.body.scrollWidth <= innerWidth &&
    [title, history, shortcut, document.querySelector('.shell-bar'), document.querySelector('.chat-scroll')].every(el => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth && el.scrollWidth <= el.clientWidth;
    }) && shortcut.getBoundingClientRect().right <= history.getBoundingClientRect().right;
})()`;

// Deliver incremental snapshots before opening a provider so the fixture controls each update.
export async function checkChatLayout(
  { win, shellContents: shell, state, dispatch }: SmokeContext,
  until: Wait,
  shellErrors: readonly string[],
): Promise<void> {
  const [width, height] = win.getSize();
  assert.ok(width && height);
  const initial = state();
  assert.equal(initial.current, null);
  const check = (script: string) => evalBool(shell, script);
  const progress = () => evalSchema(shell, COMPOSER_PROGRESS_SCRIPT, composerProgressSchema);
  const rtl = 'اكتب الكلمة DONE فقط.';
  const long = [rtl, ...Array.from({ length: 400 }, (_, i) => `Line ${String(i + 1)}`)].join('\n');
  try {
    win.setSize(980, 660);
    await dispatch('appearance', { mode: 'dark' });
    await until(
      () => check("innerWidth === 980 && matchMedia('(prefers-color-scheme: dark)').matches"),
      'small dark window',
    );
    for (const provider of PROVIDER_IDS) {
      const { id, title } = newConversation(provider);
      const session: CurrentSessionState = {
        provider,
        id,
        title,
        sessionId: id,
        verified: true,
        loading: false,
        composerReady: true,
        messages: [],
        count: 0,
        baselineCount: 0,
        liveKeys: {},
        panel: '',
        panelVersion: 0,
        overlay: null,
        fileTitle: '',
        resultKey: '',
        resultHeight: 0,
        evidence: '',
        generating: false,
        stopKey: '',
        replyStatus: '',
        crashed: false,
        sending: false,
        activity: '',
        controls: [],
        usageLimit: '',
        providerIssue: '',
        missingMessage: '',
        deliveryIssue: '',
        savedAt: null,
        retryKind: null,
      };
      const show = (messages: ChatMessage[], changes: Partial<CurrentSessionState> = {}) => {
        shell.send(IPC_CHANNELS.appState, {
          ...initial,
          screen: 'provider',
          current: {
            ...session,
            messages,
            count: messages.length,
            ...changes,
          },
        });
      };
      show([{ role: 'user', content: 'Saved question' }], {
        sessionId: id + '-waiting',
        baselineCount: 1,
        verified: false,
        composerReady: false,
      });
      await until(
        () => check("Boolean(document.querySelector('.saved-copy'))"),
        'waiting for a continued chat',
      );
      assert.ok(await check(toolbarFits), provider + ' waiting toolbar fits');
      show([]);
      await until(() => check("Boolean(document.querySelector('.chat-empty'))"), 'empty chat');
      assert.ok(
        await check(`(() => {
        const mark = getComputedStyle(document.querySelector('.chat-empty > :first-child'));
        const surface = getComputedStyle(document.querySelector('.unified-chat')).backgroundColor;
        const luminance = color => color.match(/[0-9]+/g).map(channel => Number(channel) / 255)
          .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
          .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
        return mark.maskImage.includes('stillpoint.svg') &&
          (luminance(mark.backgroundColor) + 0.05) / (luminance(surface) + 0.05) >= 4.5;
      })()`),
        `${provider} dark emblem has at least 4.5:1 contrast`,
      );
      const prompt: ChatMessage = { role: 'user', content: rtl };
      show([prompt], { generating: true, activity: 'Reading' });
      await until(async () => (await progress()).visible, 'reply starts');
      const start = await progress();
      assert.ok(start.placed && start.single && start.animated && start.elapsed);
      await until(async () => {
        const tick = await progress();
        return tick.visible && tick.elapsed > start.elapsed;
      }, 'reply timer advances');
      const body = "document.querySelector('.chat-turn.user .transcript-text')";
      const toggle = "document.querySelector('.chat-turn.user button')";
      assert.ok(await check(`getComputedStyle(${body}).direction === 'rtl' && !${toggle}`));
      show([{ role: 'user', content: long }], { generating: true, activity: 'Writing' });
      await until(
        () => check(`${toggle}?.getAttribute('aria-expanded') === 'false'`),
        'growing prompt folds',
      );
      assert.ok(
        await check(
          `document.querySelector('.chat-turn.user').offsetHeight < 300 && ${body}.textContent === ${JSON.stringify(long)}`,
        ),
      );
      await evalVoid(
        shell,
        `${toggle}.click(); getSelection().setBaseAndExtent(${body}.firstChild,0,${body}.firstChild,4)`,
      );
      const messages: ChatMessage[] = [
        { role: 'user', content: long + '\nLast line' },
        {
          role: 'assistant',
          content: 'Example\n' + rtl,
          format: [
            { tag: 'p', children: ['Example'] },
            { tag: 'p', children: [rtl] },
            { tag: 'pre', children: ['let x = 1;'] },
          ],
        },
      ];
      show(messages, { replyStatus: 'complete' });
      await until(
        () => check("Boolean(document.querySelector('.answer-body p'))"),
        'reply finishes',
      );
      const end = await progress();
      assert.ok(!end.visible && !end.elapsed);
      assert.ok(
        await check(`${body}.textContent.endsWith('Last line') && ${toggle}.getAttribute('aria-expanded') === 'true' &&
        document.querySelector('.chat-turn.user').offsetHeight > 9000 && getSelection().toString() === 'اكتب' &&
        getComputedStyle(document.querySelector('.answer-body p')).direction === 'ltr' &&
        getComputedStyle(document.querySelector('.answer-body p + p')).direction === 'rtl' &&
        getComputedStyle(document.querySelector('.answer-body pre')).direction === 'ltr'`),
        'selection, expansion and mixed direction survive new text',
      );
      await evalVoid(shell, `${toggle}.click()`);
      assert.ok(
        await check(`(() => {
        const steps = document.querySelector('.reply-activity summary');
        if (!steps.innerText.includes('Steps') || !steps.innerText.includes('Reply complete')) return false;
        steps.click();
        return steps.parentElement.open && steps.nextElementSibling.innerText.includes('Reading') &&
          steps.nextElementSibling.innerText.includes('Writing') && document.querySelector('.chat-turn.user').offsetHeight < 300;
      })()`),
        'completed reply exposes the steps',
      );
      const wrapped = 'One long paragraph. '.repeat(200) + '\n' + rtl;
      show([
        { role: 'user', content: wrapped },
        { role: 'assistant', content: long },
      ]);
      await until(() => check(`${body}.textContent.startsWith('One long')`), 'updated question');
      assert.ok(
        await check(`getComputedStyle(${body}).direction === 'ltr' &&
        getComputedStyle(${body}).unicodeBidi === 'plaintext' &&
        ${toggle}.getAttribute('aria-expanded') === 'false' &&
        document.querySelector('.chat-turn.user').offsetHeight < 300 &&
        document.querySelector('.chat-turn.assistant').offsetHeight > 9000`),
        'wrapped prompts fold and full replies remain visible',
      );
      show([prompt]);
      await until(() => check(`!${toggle}`), 'short prompt loses its disclosure');
      const eight = { role: 'user', content: 'Line\n'.repeat(7) + 'Eight' } as const;
      const noSteps = { sessionId: id + '-no-steps' };
      show([eight], { ...noSteps, generating: true });
      await until(() => check(`${body}.textContent.endsWith('Eight')`), 'eight lines arrive');
      show([eight, { role: 'assistant', content: 'Done' }], {
        ...noSteps,
        replyStatus: 'complete',
      });
      await until(
        () => check("document.querySelector('#reply-state').textContent === 'Reply complete'"),
        'reply without steps',
      );
      assert.ok(
        await check(
          `!${toggle} && !document.querySelector('.activity-indicator')?.checkVisibility()`,
        ),
        'eight lines need no disclosure and a reply without steps has no steps control',
      );
      show([{ role: 'user', content: eight.content + '\nNine' }], noSteps);
      await until(
        () => check(`${toggle}?.getAttribute('aria-expanded') === 'false'`),
        'ninth line folds',
      );
      // Short lines make the disclosure wider than the text. Let both size changes settle.
      show([eight], noSteps);
      await until(() => check(`!${toggle}`), 'eight lines fit again');
      await evalVoid(
        shell,
        'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
      );
      assert.deepEqual(
        shellErrors,
        [],
        `${provider} renderer errors after folding and shortening a prompt`,
      );
      show([eight, { role: 'assistant', content: long }, { role: 'user', content: long }], {
        ...noSteps,
        generating: true,
        activity: 'Checking',
      });
      await until(
        () =>
          check(
            "Boolean(document.querySelector('.reply-activity.active')) && Boolean(document.querySelector('.user:last-of-type button'))",
          ),
        'new long prompt',
      );
      assert.ok(
        await check(`document.querySelector('.reply-activity.active').getBoundingClientRect().bottom <=
          document.querySelector('.chat-scroll').getBoundingClientRect().bottom`),
        'the new prompt and its steps fit together',
      );
    }
  } finally {
    shell.send(IPC_CHANNELS.appState, initial);
    await dispatch('appearance', { mode: initial.appearance });
    win.setSize(width, height);
  }
}

export async function checkReadingPosition(
  { shellContents: shell }: SmokeContext,
  until: Wait,
): Promise<void> {
  const click = (selector: string) =>
    evalVoid(shell, `document.querySelector('${selector}').click()`);
  const visible = (selector: string) =>
    evalBool(
      shell,
      `document.querySelector('${selector}')?.checkVisibility({ visibilityProperty: true })`,
    );
  const scroll = "document.querySelector('.chat-scroll')";
  await until(() => visible('.chat-turn.user button'), 'long paste can expand');
  await click('.chat-turn.user button');
  for (const [route, top] of [
    ['answer', 680],
    ['answer-settings', 1430],
    ['settings', 2120],
  ] as const) {
    await evalVoid(shell, `${scroll}.scrollTop = ${String(top)}`);
    assert.equal(await evalNumber(shell, `${scroll}.scrollTop`), top);
    if (route !== 'settings') {
      await click('.answer-actions button:not(.chat-copy)');
      await until(() => visible('#close-panel'), 'original answer opens');
    }
    if (route === 'answer') {
      await click('#close-panel');
    } else {
      await click('[data-action=privacy]');
      await until(() => visible('[data-action=return]'), 'settings opens');
      await click('[data-action=return]');
    }
    await until(() => visible('#chat-draft'), 'back to conversation');
    assert.equal(await visible('#close-panel'), false);
    assert.equal(await evalNumber(shell, `${scroll}.scrollTop`), top);
  }
}

export async function checkContinuedChat(
  { win, shellContents }: SmokeContext,
  until: Wait,
): Promise<void> {
  const [width, height] = win.getSize();
  assert.ok(width && height);
  try {
    win.setSize(980, 660);
    await until(
      () => evalBool(shellContents, toolbarFits),
      'continued chat fits the minimum window',
    );
  } finally {
    win.setSize(width, height);
  }
}
