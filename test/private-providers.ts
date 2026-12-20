// Opt-in test using fresh private conversations and fixed, nonpersonal prompts.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { WebContents } from 'electron';
import { z } from 'zod';
import { type PrivateCheckContext } from '../src/desktop/test-hooks.ts';
import {
  CHATGPT_ID,
  CLAUDE_ID,
  GEMINI_ID,
  parseProviderId,
  PROVIDER_IDS,
  type ProviderId,
} from '../src/shared/ids.ts';
import { type ComposerControlOption } from '../src/shared/models.ts';
import {
  COMPOSER_PROGRESS_SCRIPT,
  composerProgressSchema,
  verifyClaudeSailfish,
} from './claude-sailfish.ts';
import {
  errorMessage,
  evalBool,
  evalSchema,
  evalString,
  evalUnknown,
  evalVoid,
} from './eval-helpers.ts';
import { checkEarlierGesture, checkGesture, gestureReplyIssue } from './gesture-check.ts';
import { verifyImageQuality, verifySailfish } from './sailfish-check.ts';
import { verifyMatrix } from './sailfish-matrix.ts';

async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeout: number,
  message: string | (() => string),
): Promise<void> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(250);
  }
  throw new Error(typeof message === 'string' ? message : message());
}

// Gemini can mount its picker well after the editor. Some accounts have no
// picker, so require it after reload only if the site offered it beforehand.
async function waitForModel(state: PrivateCheckContext['state']): Promise<boolean> {
  const end = Date.now() + 6000;
  while (Date.now() < end) {
    if (state().current?.controls.some(control => control.kind === 'model')) return true;
    await delay(200);
  }
  return false;
}

async function checkReload(shell: WebContents): Promise<void> {
  await evalVoid(shell, "document.querySelector('#session-status').click()");
  const failure = await evalString(
    shell,
    `new Promise(resolve => {
      const badge = document.querySelector('#session-status');
      const menu = document.querySelector('#chat-options');
      const button = menu.querySelector('[data-action=reload]');
      const position = () => [button.getBoundingClientRect().left, button.offsetTop, menu.offsetHeight].join(',');
      const before = position();
      const start = performance.now();
      const trace = [];
      let checking = false;
      let problem = '';
      const finish = () => {
        observer.disconnect();
        clearTimeout(timeout);
        unsubscribe();
        resolve(problem && problem + ' (initial ' + before + '). ' + trace.join(' / '));
      };
      const unsubscribe = window.justChat.subscribe(({ current }) => {
        if (!current || trace.length >= 24) return;
        const status = [current.loading ? 'loading' : 'loaded',
          current.providerIssue || (current.verified ? 'verified' : 'unverified'),
          current.composerReady ? 'ready' : 'waiting', position()].join(' ');
        if (!trace.at(-1)?.endsWith(status)) trace.push(Math.round(performance.now()-start) + 'ms ' + status);
      });
      const observer = new MutationObserver(() => {
        if (!button.checkVisibility()) problem ||= 'Reload button disappeared';
        if (!document.querySelector('[data-action=paste-link]').hidden) problem ||= 'Paste link appeared';
        if (!document.querySelector('#provider-instruction').hidden) problem ||= 'Sign-in instructions appeared';
        if (position() !== before) problem ||= 'Reload moved to ' + position();
        if (!badge.classList.contains('verified')) checking = true;
        else if (checking) finish();
      });
      const timeout = setTimeout(() => {
        problem ||= checking ? 'Private mode did not return' : 'Reload did not start';
        finish();
      }, 18000);
      observer.observe(document.querySelector('.shell-bar'), { attributes: true, childList: true, subtree: true });
      observer.observe(menu, { attributes: true, childList: true, subtree: true });
      button.click();
    })`,
  );
  if (failure) throw new Error(failure);
  await evalVoid(shell, "document.querySelector('#session-status').click()");
}

async function checkChatViews(shell: WebContents): Promise<void> {
  const click = (selector: string) =>
    evalVoid(shell, `document.querySelector('${selector}').click()`);
  for (const mode of ['unified', 'original']) {
    await waitFor(
      () =>
        evalBool(
          shell,
          `document.querySelector('[data-mode=${mode}][aria-pressed=true]') &&
           document.querySelector('#session-status').classList.contains('verified')`,
        ),
      10000,
      `Private mode was not confirmed in ${mode} view.`,
    );
    await click('#session-status');
    await waitFor(
      () =>
        evalBool(
          shell,
          `(() => {
            const menu = document.querySelector('#chat-options');
            if (!menu.checkVisibility() || !menu.contains(document.activeElement)) return false;
            const bounds = menu.getBoundingClientRect();
            if ('${mode}' === 'original') {
              const site = document.querySelector('webview[data-mounted=original]');
              return site?.checkVisibility() && site.getBoundingClientRect().top >= bounds.bottom;
            }
            return bounds.top >= document.querySelector('#session-status').getBoundingClientRect().bottom;
          })()`,
        ),
      5000,
      `Chat details did not fit in ${mode} view.`,
    );
    await click(mode === 'unified' ? '[data-mode=original]' : '[data-mode=unified]');
  }
  await waitFor(
    () =>
      evalBool(
        shell,
        "document.querySelector('#chat-options').hidden && document.querySelector('#chat-draft').checkVisibility()",
      ),
    5000,
    'Returning to Unified view did not restore the composer.',
  );
}

async function requestGuide(
  context: PrivateCheckContext,
  provider: ProviderId,
  followUp: boolean,
): ReturnType<typeof checkGesture> {
  const { state, current, shellContents } = context;
  const task = followUp
    ? 'Keep the earlier guide intact and make a second, separate interactive tablet gesture guide in this reply.'
    : 'Make an interactive phone gesture guide I can try right here.';
  const prompt =
    task +
    ' Show two clickable buttons called Left edge and Right edge. Start with Left edge selected. Clicking a button should highlight that side of a device diagram and display the exact status text Left edge selected or Right edge selected. Make the diagram about 600 pixels tall and put a practice tip below it. Please render the working visual directly in your answer.';
  const before = state().current?.messages.length ?? 0;
  const earlier = current()?.resultKey;
  await submit(shellContents, prompt);
  const issue = (): string => {
    const chat = state().current;
    return gestureReplyIssue(chat && { ...chat, messages: chat.messages.slice(before) });
  };
  const retryRequested = (): boolean =>
    state().current?.missingMessage === prompt && Boolean(current()?.accountChanged);
  await waitFor(() => !issue() || retryRequested(), 360000, issue);
  // Resend the fixed prompt only if the provider explicitly rejected the first attempt.
  if (retryRequested() && issue()) {
    console.log(`${provider} requested a resend after switching accounts.`);
    await submit(shellContents, prompt);
    await waitFor(() => !issue(), 360000, issue);
  }
  await waitFor(
    () => current()?.panel === 'inline' && current()?.resultKey !== earlier,
    15000,
    'The inline result did not appear in a new reply.',
  );
  const output = path.join(context.developmentRoot, 'tooling', 'verification');
  await mkdir(output, { recursive: true });
  const name = `live-${provider}-gesture${followUp ? '-second' : ''}`;
  return checkGesture(context, undefined, {
    label: path.join(output, `${name}.png`),
    context: path.join(output, `${name}-context.png`),
  });
}

async function submit(shell: WebContents, text: string): Promise<void> {
  await waitFor(
    () =>
      evalBool(
        shell,
        "Boolean(document.querySelector('#chat-draft') && !document.querySelector('.chat-thread.writing') && !document.querySelector('.live-panel:not([hidden])'))",
      ),
    15000,
    'The chat composer stayed busy.',
  );
  const submitted = await evalBool(
    shell,
    `(() => {
      const input = document.querySelector('#chat-draft');
      input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event('input'));
      const send = input.form.querySelector('.send-chat');
      if (send.disabled) return false;
      send.click();
      return input.value === '';
    })()`,
  );
  if (!submitted) throw new Error('The chat composer did not submit the draft.');
}

async function checkTurn(context: PrivateCheckContext, prompt: string): Promise<void> {
  const { state, shellContents } = context;
  const before = state().current;
  if (!before?.verified) throw new Error('Private mode was not verified before sending.');
  const elapsed = new Set<string>();
  let firstReading = 0;
  let lastReading = 0;
  const count = before.messages.length;
  await submit(shellContents, prompt);
  await waitFor(
    async () => {
      const chat = state().current;
      if (chat?.sessionId !== before.sessionId) throw new Error('The session changed.');
      if (chat.missingMessage === prompt && context.current()?.accountChanged) {
        throw new Error('The provider switched accounts and requested a resend.');
      }
      const progress = await evalSchema(
        shellContents,
        COMPOSER_PROGRESS_SCRIPT,
        composerProgressSchema,
      );
      if (progress.visible) {
        if (!progress.single || !progress.placed || !progress.animated)
          throw new Error('The reply indicator was duplicated, misplaced or stopped.');
        if (!/^\d+:[0-5]\d$/u.test(progress.elapsed)) throw new Error('Reply timer missing.');
        lastReading = Date.now();
        firstReading ||= lastReading;
        elapsed.add(progress.elapsed);
        return false;
      }
      const last = chat.messages.at(-1);
      return (
        chat.verified &&
        !chat.sending &&
        !chat.generating &&
        chat.replyStatus === 'complete' &&
        chat.messages.length >= count + 2 &&
        last?.role === 'assistant' &&
        !last.incomplete
      );
    },
    120000,
    'The reply did not finish and clear the progress indicator.',
  );
  if (!elapsed.size) throw new Error('The reply finished without a visible indicator.');
  if (lastReading - firstReading >= 1500 && elapsed.size < 2)
    throw new Error('The reply timer did not advance.');
  console.log(
    `${before.provider} completed a private reply with ${String(elapsed.size)} timer readings.`,
  );
}

async function checkLiveTable(context: PrivateCheckContext, index: number): Promise<void> {
  const shell = context.shellContents;
  const guest = context.current()?.contents;
  if (!guest) throw new Error('Provider view missing.');
  const panel = await evalString(
    shell,
    `(() => {
      const turn = document.querySelectorAll('.chat-turn')[${String(index)}];
      const open = [...turn.querySelectorAll('.answer-actions button')]
        .find(button => button.textContent === 'View original answer' && button.checkVisibility());
      if (open) { open.click(); return 'result'; }
      document.querySelector('[data-mode=original]').click();
      return 'original';
    })()`,
  );
  if (panel !== 'result' && panel !== 'original') throw new Error('No live view opened.');
  await waitFor(
    () =>
      evalBool(
        shell,
        `document.querySelector('webview[data-mounted="${panel}"]')?.checkVisibility()`,
      ),
    10000,
    'The provider view did not become visible.',
  );
  // Select text in the rendered table without touching the system clipboard.
  await waitFor(
    () =>
      evalBool(
        guest,
        `(() => {
      const root = ${panel === 'result' ? "document.querySelector('[data-just-chat-result=original]')" : 'document'};
      if (!root) return false;
      const table = [...root.querySelectorAll('table,pre,[role=table]')].find(el =>
        el.checkVisibility() && /left/i.test(el.innerText) && /right/i.test(el.innerText));
      if (!table) return false;
      table.scrollIntoView({ block: 'center', behavior: 'instant' });
      const rect = table.getBoundingClientRect();
      if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight) return false;
      const selection = getSelection();
      selection.selectAllChildren(table);
      const text = selection.toString();
      selection.removeAllRanges();
      return /left/i.test(text) && /right/i.test(text);
    })()`,
      ),
    10000,
    'Could not select the rendered phone gestures in the live result.',
  );
  await evalVoid(
    shell,
    `document.querySelector('${panel === 'result' ? '#close-panel' : '[data-mode=unified]'}').click()`,
  );
  await waitFor(
    () =>
      evalBool(
        shell,
        "document.querySelector('#chat-draft').checkVisibility() && document.querySelector('.live-panel').hidden",
      ),
    10000,
    'The chat composer did not return after viewing the result.',
  );
  console.log(`Selected both gestures in the ${panel} view and returned to chat.`);
}

export async function verifyPrivateSessions(context: PrivateCheckContext): Promise<boolean> {
  const { dispatch, state } = context;
  const requested = process.argv
    .filter(arg => arg.startsWith('--provider='))
    .map(arg => parseProviderId(arg.slice(11)));
  const providers: readonly ProviderId[] = requested.length ? requested : PROVIDER_IDS;
  const pair = process.argv.includes('--widget-pair');
  const widget = pair || process.argv.includes('--widget');

  if (process.argv.includes('--controls')) {
    let ok = 0;
    for (const provider of providers) {
      try {
        await dispatch('new', { provider });
        await waitFor(
          () => Boolean(state().current?.verified && state().current?.composerReady),
          18000,
          'Native private mode was not verified.',
        );
        const offeredModel = await waitForModel(state);
        await checkReload(context.shellContents);
        await waitFor(
          () => Boolean(state().current?.verified && state().current?.composerReady),
          18000,
          'The private composer did not return after reload.',
        );
        const hasModel = await waitForModel(state);
        if (offeredModel && !hasModel) throw new Error('The model picker disappeared on reload.');
        const cur = state().current;
        if (!cur) throw new Error('Active session missing.');
        const menus: Record<string, ComposerControlOption[]> = {};
        for (const control of cur.controls) {
          if (control.controlType !== 'menu') continue;
          const res = await dispatch('control-options', { id: cur.id, kind: control.kind });
          menus[control.kind] = res.options;
        }
        console.log(
          'Controls check:',
          JSON.stringify({ provider, controls: cur.controls, usageLimit: cur.usageLimit, menus }),
        );
        ok++;
      } catch (error: unknown) {
        console.error(`${provider} controls check failed:`, errorMessage(error));
      }
    }
    return ok === providers.length;
  }

  if (process.argv.includes('--gemini-image')) {
    const prompt =
      'Generate an infographic image showing a smartphone with left edge swipe and right edge swipe gestures.';
    await dispatch('new', { provider: GEMINI_ID });
    await waitFor(
      () => Boolean(state().current?.verified && state().current?.composerReady),
      18000,
      'Native private mode was not verified.',
    );
    await submit(context.shellContents, prompt);
    let sawGenerating = false;
    let sawImageActivity = false;
    let droppedAfterAssistant = false;
    let settledSince = 0;
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      await delay(350);
      const c = state().current;
      if (c?.generating) sawGenerating = true;
      if (c?.activity && /image/i.test(c.activity)) sawImageActivity = true;
      const hasAssistant = Boolean(c?.messages.some(m => m.role === 'assistant'));
      if (hasAssistant && !c?.verified) droppedAfterAssistant = true;
      if (hasAssistant && !c?.generating && c?.verified) {
        const projected = await evalBool(
          context.shellContents,
          `(() => {
            const slot = document.querySelector('.inline-result[data-live][data-projected]');
            const sr = slot?.querySelector('.widget-content')?.shadowRoot;
            const img = sr?.querySelector('img');
            const box = img?.getBoundingClientRect();
            return Boolean(img && img.complete && img.naturalWidth > 0 && box && box.width >= 120 && box.height >= 120);
          })()`,
        ).catch(() => false);
        if (projected) {
          settledSince ||= Date.now();
          if (Date.now() - settledSince > 2500) break;
        } else {
          settledSince = 0;
        }
      } else {
        settledSince = 0;
      }
    }
    if (!settledSince) throw new Error('Gemini did not project a generated image inline.');
    if (droppedAfterAssistant) {
      throw new Error(
        'Gemini Temporary Chat verification dropped after the assistant image appeared.',
      );
    }
    const inlineAuditSchema = z.object({
      verified: z.boolean(),
      statusLabel: z.string().nullable(),
      imgSize: z.tuple([z.number(), z.number()]).nullable(),
      naturalSize: z.tuple([z.number(), z.number()]).nullable(),
      mime: z.string().nullable(),
      bytes: z.number(),
      hasAnimateChrome: z.boolean(),
      hasCopyChrome: z.boolean(),
      hasDownloadChrome: z.boolean(),
    });
    const inlineAudit = await evalSchema(
      context.shellContents,
      `(() => {
        const slot = document.querySelector('.inline-result[data-live][data-projected]');
        const sr = slot?.querySelector('.widget-content')?.shadowRoot;
        const img = sr?.querySelector('img');
        const box = img?.getBoundingClientRect();
        return {
          verified: document.querySelector('#session-status').classList.contains('verified'),
          statusLabel: document.querySelector('#status-label').textContent,
          imgSize: box ? [Math.round(box.width), Math.round(box.height)] : null,
          naturalSize: img ? [img.naturalWidth, img.naturalHeight] : null,
          mime: img?.src?.match(/^data:([^;,]+)/)?.[1] || null,
          bytes: img?.src?.length || 0,
          hasAnimateChrome: Boolean(sr?.querySelector('[aria-label="Animate image"]')),
          hasCopyChrome: Boolean(sr?.querySelector('[aria-label="Copy image"]')),
          hasDownloadChrome: Boolean(sr?.querySelector('[aria-label="Download full size image"]')),
        };
      })()`,
      inlineAuditSchema,
    );
    if (
      !inlineAudit.verified ||
      inlineAudit.hasAnimateChrome ||
      inlineAudit.hasCopyChrome ||
      inlineAudit.hasDownloadChrome
    ) {
      throw new Error(`Inline Gemini image audit failed: ${JSON.stringify(inlineAudit)}`);
    }
    await evalVoid(
      context.shellContents,
      `(() => {
        const sr = document.querySelector('.inline-result[data-live][data-projected] .widget-content').shadowRoot;
        (sr.querySelector('button[data-jc-image-button]') || sr.querySelector('img')).click();
      })()`,
    );
    await waitFor(
      () =>
        evalBool(
          context.shellContents,
          `(() => {
            const sr = document.querySelector('.inline-result[data-live][data-projected] .widget-content')?.shadowRoot;
            const modalImg = sr?.querySelector('dialog.diagram-view:modal img');
            return Boolean(modalImg && modalImg.getBoundingClientRect().width >= 200);
          })()`,
        ),
      5000,
      'Clicking the Gemini generated image did not open the zoomable viewer modal.',
    );
    const zoomLabel = await evalString(
      context.shellContents,
      `(() => {
        const sr = document.querySelector('.inline-result[data-live][data-projected] .widget-content').shadowRoot;
        sr.querySelector('dialog.diagram-view [aria-label="Zoom in"]').click();
        return sr.querySelector('dialog.diagram-view [aria-label="Reset zoom"]').textContent ?? '';
      })()`,
    );
    if (zoomLabel !== '125%') {
      throw new Error(`Image modal zoom did not advance to 125%: ${zoomLabel}`);
    }
    await evalVoid(
      context.shellContents,
      `(() => {
        const sr = document.querySelector('.inline-result[data-live][data-projected] .widget-content').shadowRoot;
        sr.querySelector('dialog.diagram-view button').click();
      })()`,
    );
    await waitFor(
      () =>
        evalBool(
          context.shellContents,
          `(() => {
            const sr = document.querySelector('.inline-result[data-live][data-projected] .widget-content')?.shadowRoot;
            return !sr?.querySelector('dialog.diagram-view') && Boolean(sr?.querySelector('img')) && document.querySelector('#session-status').classList.contains('verified');
          })()`,
        ),
      5000,
      'Closing the image modal did not return cleanly to the verified chat.',
    );
    const activeAfterModal = state().current;
    if (!activeAfterModal) throw new Error('Active session missing.');
    const liveKey = Object.values(activeAfterModal.liveKeys).at(-1);
    await dispatch('panel', {
      id: activeAfterModal.id,
      mode: 'result',
      ...(liveKey ? { key: liveKey } : {}),
    });
    await delay(1000);
    if (state().current?.panel !== 'result' || !state().current?.verified) {
      throw new Error('Original answer panel did not stay open and verified.');
    }
    await dispatch('panel', { id: activeAfterModal.id, mode: '' });
    await waitFor(
      () => Boolean(state().current?.verified && state().current?.composerReady),
      5000,
      'Returning from original answer did not restore verified composer.',
    );
    console.log(
      'Gemini generated image check passed:',
      JSON.stringify({ sawGenerating, sawImageActivity, inlineAudit, zoomLabel }),
    );
    return true;
  }

  if (process.argv.includes('--sailfish-matrix')) {
    return verifyMatrix(context, submit, providers);
  }

  let passed = 0;
  for (const provider of providers) {
    try {
      await dispatch('new', { provider });
      await waitFor(
        () => Boolean(state().current?.verified && state().current?.composerReady),
        18000,
        'Native private mode was not verified.',
      );
      if (provider === CLAUDE_ID && process.argv.includes('--sailfish')) {
        await verifyClaudeSailfish(context, submit, waitFor);
      } else if (provider === CHATGPT_ID && process.argv.includes('--sailfish-image')) {
        await verifyImageQuality(context, submit);
      } else if (provider === CHATGPT_ID && process.argv.includes('--sailfish')) {
        await verifySailfish(context, submit);
      } else if (widget) {
        const first = await requestGuide(context, provider, false);
        console.log(`${provider} kept the selected gesture on return to the chat.`);
        if (pair) {
          const second = await requestGuide(context, provider, true);
          const guest = context.current()?.contents;
          if (!guest) throw new Error('The chat closed before checking the earlier guide.');
          await checkEarlierGesture(guest, context.shellContents, first, second);
          console.log(`${provider} kept both guides independently interactive.`);
        }
      } else {
        const fresh = state().current;
        if (fresh?.provider !== provider || fresh.messages.length !== 0) {
          throw new Error('Expected a new empty private conversation.');
        }
        const tablePrompt =
          'Can you show me a two-column table for phone gestures? Include a Left edge swipe and a Right edge swipe, with an example action for each. Display the table directly in the chat.';

        await checkTurn(context, tablePrompt);
        const table = state().current?.messages.findIndex(message => {
          if (message.role !== 'assistant') return false;
          const formatted = JSON.stringify(message.format ?? []);
          return (
            (formatted.includes('"tag":"table"') ||
              (formatted.includes('"tag":"pre"') && /\|[\s:-]+\|/.test(message.content))) &&
            /left/i.test(formatted) &&
            /right/i.test(formatted)
          );
        });
        if (table === undefined || table < 0)
          throw new Error('A formatted table was not captured.');
        await checkLiveTable(context, table);
        await checkChatViews(context.shellContents);
        await checkTurn(
          context,
          'Which gestures did we just cover? Mention both edges in one sentence.',
        );
        const last = state().current?.messages.at(-1);
        if (!last || !/left/i.test(last.content) || !/right/i.test(last.content))
          throw new Error('The second response did not mention both edges.');
        console.log(
          `${provider} passed two private turns, live table selection and chat details in both views.`,
        );
      }
      passed++;
    } catch (error: unknown) {
      const chat = state().current;
      console.error(`${provider}: ${errorMessage(error)}`, {
        verified: chat?.verified,
        generating: chat?.generating,
        capturedTurns: chat?.count,
        status: chat?.deliveryIssue ?? state().notice,
      });
      // Widget errors include projection diagnostics. Keep provider text out of these logs.
      if (widget) {
        const guest = context.current()?.contents;
        if (guest && chat?.verified) {
          const counts = await evalUnknown(
            guest,
            `(() => {
            const result = document.querySelector('[data-just-chat-result=inline]');
            if (!result) return null;
            return {frames: result.querySelectorAll('iframe').length,
              controls: result.querySelectorAll('button,[role=button],[role=tab],[role=radio],label').length,
              code: result.querySelectorAll('pre,code').length};
          })()`,
          ).catch(() => null);
          console.log('Gesture source counts', counts);
        }
        continue;
      }
      const liveSession = context.current();
      if (chat?.verified && liveSession) {
        const diagnostics = await evalUnknown(
          liveSession.contents,
          `(() => {
            const table = document.querySelector('main table');
            return {
              tablePresent: Boolean(table),
              responseBodies: document.querySelectorAll('[data-message-author-role=assistant],[data-response-body],[data-dil-response],.font-claude-message').length,
              alerts: [...document.querySelectorAll('[role=alert]')].filter(n => n.checkVisibility() && n.innerText)
                .map(n => n.innerText.replace(/https?[^ ]+/g, '[link]').slice(0, 180)),
              preview: document.querySelector('[data-just-chat-result]')?.innerText.slice(-180),
              url: location.pathname,
              bodyTail: document.body.innerText.replace(/\\s+/g, ' ').trim().slice(-240),
              framesInResult: document.querySelectorAll('[data-just-chat-result] iframe').length,
              buttonCount: document.querySelectorAll('[data-just-chat-result] button').length,
              temporary: Boolean(document.querySelector('[aria-label*="temporary" i]')),
            };
          })()`,
        ).catch(() => null);
        console.error('Provider page state:', diagnostics);
      }
    }
  }
  return passed === providers.length;
}
