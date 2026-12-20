import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { type SmokeContext } from '../src/desktop/test-hooks.ts';
import { newConversation } from '../src/desktop/archive.ts';
import { PROVIDER_IDS } from '../src/shared/ids.ts';
import { IPC_CHANNELS } from '../src/shared/ipc.ts';
import { type ChatMessage, type CurrentSessionState } from '../src/shared/models.ts';
import { COMPOSER_PROGRESS_SCRIPT, composerProgressSchema } from './claude-sailfish.ts';
import { evalBool, evalNumber, evalSchema, evalVoid } from './eval-helpers.ts';

type Wait = (
  check: () => boolean | Promise<boolean>,
  label: string,
  timeout?: number,
) => Promise<void>;

export const selectFits = (id: 'history-filter' | 'context-count') => `(() => {
  const field = document.getElementById('${id}');
  const arrow = field?.nextElementSibling?.getBoundingClientRect();
  if (!arrow?.width) return false;
  const box = field.getBoundingClientRect();
  return getComputedStyle(field).appearance === 'none' &&
    arrow.right <= box.right - 10 &&
    arrow.left >= box.right - parseFloat(getComputedStyle(field).paddingRight) &&
    arrow.top > box.top && arrow.bottom < box.bottom &&
    document.elementFromPoint(arrow.x + arrow.width / 2, arrow.y + arrow.height / 2) === field;
})()`;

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
  const landscapeVisible = () =>
    check(`['.unified-chat', '.reply-progress', '.typing-row', '.chat-bottom'].every(selector => {
      const style = getComputedStyle(document.querySelector(selector));
      return style.backgroundImage === 'none' && style.backgroundColor === 'rgba(0, 0, 0, 0)';
    })`);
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
      await evalVoid(shell, "document.querySelector('#session-status').click()");
      assert.ok(
        await check("document.querySelector('#provider-instruction').checkVisibility()"),
        provider + ' shows instructions while waiting for private mode',
      );
      await evalVoid(shell, "document.querySelector('.chat-thread').click()");
      assert.ok(await check("document.querySelector('#chat-options').hidden"));
      const controls: CurrentSessionState['controls'] = [
        { kind: 'model', label: 'Selected model', disabled: false, controlType: 'menu' },
      ];
      show([], { controls });
      await until(
        () =>
          check(`(() => {
  const flower=document.querySelector('.composing .chat-empty .botany');
  return flower?.src.endsWith('/${provider}.svg') && flower.complete && flower.naturalWidth>0;
})()`),
        'selected flower appears',
      );
      await until(
        () =>
          check(String.raw`(async () => {
        const title = document.querySelector('.chat-empty h2');
        const heading = getComputedStyle(title);
        const artwork = document.querySelector('.chat-empty .botany');
        const composer = document.querySelector('.chat-composer');
        // The opening animation briefly puts the flower farther inside the form.
        if (artwork.getAnimations().length || composer.getAnimations().length) return false;
        const flower = artwork.getBoundingClientRect();
        const form = composer.getBoundingClientRect();
        const luminance = rgb => rgb.map(channel => Number(channel) / 255)
          .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
          .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
        const contrast = rgb => (luminance(heading.color.match(/[0-9]+/g)) + 0.05) / (luminance(rgb) + 0.05);
        async function readable() {
          // Both styles use a transparent chat. Sample the actual landscape
          // beneath the heading, including the crop at the minimum window size.
          const painting = document.querySelector('canvas.painting');
          const source = painting ?? new Image();
          let box = painting?.getBoundingClientRect();
          if (!box) {
            const style = getComputedStyle(document.body);
            const url = style.backgroundImage.match(/url\("(.*?)"\)/)?.[1];
            if (!url || !style.backgroundSize.endsWith('cover')) return false;
            source.src = url;
            await source.decode();
            const scale = Math.max(innerWidth / source.width, innerHeight / source.height);
            const width = source.width * scale, height = source.height * scale;
            const position = parseFloat(style.backgroundPositionY.split(',').at(-1)) / 100;
            box = { width, height, x: (innerWidth-width) / 2, y: (innerHeight-height) * position };
          }
          const text = title.getBoundingClientRect();
          const sx = source.width / box.width, sy = source.height / box.height;
          const ctx = document.createElement('canvas').getContext('2d');
          ctx.drawImage(source, (text.x-box.x)*sx, (text.y-box.y)*sy, text.width*sx, text.height*sy, 0, 0, 9, 1);
          const samples = ctx.getImageData(0,0,9,1).data;
          for(let i=0; i<samples.length; i+=4) {
            if (!samples[i+3] || contrast(Array.from(samples.slice(i,i+3))) < 4.5) return false;
          }
          return true;
        }
        return flower.top < form.top && flower.bottom > form.top && flower.right < form.right &&
          document.querySelector('.change-provider').checkVisibility() && await readable();
      })()`),
        `${provider} flower sits behind the composer and dark heading has at least 4.5:1 contrast`,
      );
      assert.ok(
        await check(`(() => {
          const button = document.querySelector('#session-status');
          const menu = document.querySelector('#chat-options');
          const composer = document.querySelector('.chat-composer');
          const top = composer.offsetTop;
          button.click();
          const panel = menu.getBoundingClientRect();
          const badge = button.getBoundingClientRect();
          return button.getAttribute('aria-expanded') === 'true' && menu.contains(document.activeElement) &&
            panel.top >= badge.bottom && panel.left < badge.left && panel.right > badge.right &&
            panel.left >= 0 && panel.right <= innerWidth && panel.bottom <= innerHeight &&
            menu.scrollWidth <= menu.clientWidth && composer.offsetTop === top &&
            document.querySelector('#session-flower').src.endsWith('/${provider}.svg') &&
            document.querySelector('#provider-instruction').hidden &&
            document.querySelector('#provider-retention').checkVisibility();
        })()`),
        provider + ' verified details open below the badge without moving the composer',
      );
      // Reload publishes loading, then an unverified document, then private mode.
      const setDraft = (value: string) =>
        evalVoid(
          shell,
          `{const input = document.querySelector('#chat-draft');
            input.value = ${JSON.stringify(value)};
            input.dispatchEvent(new Event('input', { bubbles: true }));}`,
        );
      await setDraft('Unsent draft');
      assert.ok(await check("!document.querySelector('.send-chat').disabled"));
      const reloadButton = "document.querySelector('#chat-options [data-action=reload]')";
      const left = await evalNumber(shell, `${reloadButton}.getBoundingClientRect().left`);
      const top = await evalNumber(shell, `${reloadButton}.offsetTop`);
      const unverified = { verified: false, composerReady: false };
      for (const loading of [true, false]) {
        const slowEditor = provider === 'mistral';
        show([], { verified: false, loading, composerReady: slowEditor ? loading : !loading });
        await until(
          () => check("document.querySelector('#status-label').textContent === 'Opening chat'"),
          'private mode is being checked',
        );
        // Vibe took 3.77s to mount the editor. ChatGPT reported the previous
        // editor as ready for 2.51s before the new private badge arrived.
        if (slowEditor && !loading) await delay(3800);
        if (provider === 'chatgpt' && !loading) await delay(2600);
        assert.ok(
          await check(`(() => {
            const button = ${reloadButton};
            const model = document.querySelector('.composer-controls [data-control-kind=model]');
            return button.checkVisibility() && Math.abs(button.getBoundingClientRect().left - ${String(left)}) < 1 &&
              button.offsetTop === ${String(top)} && document.querySelector('#provider-instruction').hidden &&
              document.querySelector('[data-action=paste-link]').hidden && document.querySelector('#recover-chat').hidden &&
              !document.querySelector('#session-status').classList.contains('verified') &&
              document.querySelector('#chat-draft').value === 'Unsent draft' &&
              model?.disabled && model.textContent === 'Selected model' && document.querySelector('.send-chat').disabled;
          })()`),
          provider + ' keeps reload in place and the composer locked until verified',
        );
      }
      show([], { controls });
      await until(
        () =>
          check(
            "!!document.querySelector('#session-status.verified') && !document.querySelector('.composer-pill').disabled",
          ),
        'private mode and controls return after reload',
      );
      assert.ok(
        await check(
          "document.querySelector('#chat-draft').value === 'Unsent draft' && !document.querySelector('.send-chat').disabled",
        ),
        provider + ' preserves the draft and enables Send again after verification',
      );
      await setDraft('');
      if (provider === 'claude') {
        show([], { ...unverified, loading: true });
        show([], unverified);
        await until(
          () =>
            check(
              "document.querySelector('[data-action=paste-link]').checkVisibility() && document.querySelector('#provider-instruction').checkVisibility()",
            ),
          'an unconfirmed reload eventually offers sign-in help',
          // The app itself waits six seconds before it offers help.
          20000,
        );
        show([], { controls });
        await until(
          () => check("!!document.querySelector('#session-status.verified')"),
          'private mode returns',
        );
        show([], { ...unverified, loading: true });
        show([], { ...unverified, providerIssue: 'sign-in' });
        await until(
          () =>
            check(
              "document.querySelector('#status-label').textContent === 'Sign in' && document.querySelector('[data-action=paste-link]').checkVisibility()",
            ),
          'an explicit sign-in issue interrupts the reload check',
        );
        show([], { controls });
      }
      await evalVoid(
        shell,
        "document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))",
      );
      assert.ok(
        await check(
          "document.querySelector('#chat-options').hidden && document.activeElement.id === 'session-status'",
        ),
        provider + ' Escape returns focus to the badge',
      );
      const prompt: ChatMessage = { role: 'user', content: rtl };
      show([prompt], { generating: true, activity: 'Reading', stopKey: 'stop' });
      await until(async () => (await progress()).visible, 'reply starts');
      const start = await progress();
      assert.ok(start.placed && start.single && start.animated && start.elapsed);
      assert.ok(await landscapeVisible(), provider + ' keeps the landscape behind reply progress');
      assert.ok(
        await check(
          "!document.querySelector('.change-provider').checkVisibility() && !document.querySelector('.chat-empty').checkVisibility()",
        ),
        provider + ' hides Start while replying',
      );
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
      assert.ok(await landscapeVisible(), provider + ' keeps the landscape around the composer');
      assert.ok(
        await check(`['#new-chat', '#session-status', '.view-toggle-option', '#history-toggle',
                      '.answer-actions .chat-copy', '.send-chat'].every(selector => {
          const button = document.querySelector(selector);
          const box = button.getBoundingClientRect();
          return box.height >= 28 && parseFloat(getComputedStyle(button).borderRadius) >= box.height / 2;
        })`),
        provider + ' keeps the toolbar, answer and composer actions rounded',
      );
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
      await evalVoid(
        shell,
        "document.querySelector('.answer-actions .chat-copy').focus({preventScroll:true})",
      );
      show(messages, { replyStatus: 'complete' });
      show([
        { role: 'user', content: wrapped },
        { role: 'assistant', content: long },
      ]);
      await until(() => check(`${body}.textContent.startsWith('One long')`), 'updated question');
      assert.ok(
        await check(
          "document.activeElement === document.querySelector('.answer-actions .chat-copy')",
        ),
        provider + ' preserves answer actions and focus across repeat and updated snapshots',
      );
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
    assert.ok(
      await evalBool(shellContents, selectFits('context-count')),
      'the saved-message selector keeps the arrow inside its click target',
    );
  } finally {
    win.setSize(width, height);
  }
}
