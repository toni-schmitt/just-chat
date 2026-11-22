// Opt-in test using fresh private conversations and fixed, nonpersonal prompts.
import { mkdir, writeFile } from 'node:fs/promises';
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
import { verifyClaudeSailfish } from './claude-sailfish.ts';
import {
  errorMessage,
  evalBool,
  evalNumber,
  evalSchema,
  evalSchemaOrNull,
  evalString,
  evalUnknown,
  evalVoid,
} from './eval-helpers.ts';
import { verifyImageQuality, verifySailfish } from './sailfish-check.ts';
import { verifyMatrix } from './sailfish-matrix.ts';

async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeout: number,
  message: string,
): Promise<void> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(250);
  }
  throw new Error(message);
}

const GESTURE_DOM_SCRIPT = `(() => {
  const root = document.querySelector('[data-just-chat-result]:popover-open');
  if (!root) return {};
  const regions = [root];
  for (const region of regions) {
    for (const frame of region.querySelectorAll('iframe')) if (frame.contentDocument?.body) regions.push(frame.contentDocument.body);
    const right = [...region.querySelectorAll('button,[role=button],[role=tab],input[type=radio]')]
      .find(n => /right edge/i.test([n.textContent, n.title, n.getAttribute('aria-label')].join(' ')));
    if (right) return { right, region };
  }
  return {};
})()`;

const colorAuditSchema = z.object({
  contrast: z.number(),
  bg: z.array(z.number()),
  fg: z.array(z.number()),
  paper: z.string().optional(),
  tag: z.string(),
  layers: z.string().optional(),
  label: z.string(),
  style: z.unknown(),
  rect: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
});

async function verifyGesture({
  dispatch,
  state,
  current,
  developmentRoot,
  shellContents,
}: PrivateCheckContext): Promise<void> {
  const prompt =
    'Make an interactive phone gesture guide I can try right here. Show two clickable buttons called Left edge and Right edge. Start with Left edge selected. Clicking a button should highlight that side of a phone diagram and display the exact status text Left edge selected or Right edge selected. Make the phone diagram about 600 pixels tall and put a practice tip below it. Please render the working visual directly in your answer.';
  await submit(shellContents, prompt);
  const index = (): number =>
    state().current?.messages.findIndex(m => m.role === 'assistant' && m.hasLiveResult) ?? -1;
  const complete = (): boolean => index() >= 0 && !state().current?.generating;
  const retryRequested = (): boolean =>
    state().current?.missingMessage === prompt && Boolean(current()?.accountChanged);
  await waitFor(
    () => complete() || retryRequested(),
    120000,
    'The provider did not show an interactive result.',
  );
  // The fixed test prompt can be resent once if the provider explicitly rejects the attempt.
  if (retryRequested() && !complete()) {
    console.log('ChatGPT requested a resend after switching accounts.');
    await submit(shellContents, prompt);
    await waitFor(complete, 120000, 'ChatGPT did not show a widget after the requested resend.');
  }
  await waitFor(() => current()?.panel === 'inline', 15000, 'The inline result did not appear.');
  const activeSession = current();
  if (!activeSession) throw new Error('Active provider session missing.');
  const contents = activeSession.contents;
  const selected = (): Promise<boolean> =>
    evalBool(
      contents,
      `(() => {
        const { right, region } = ${GESTURE_DOM_SCRIPT};
        return Boolean(right) && (right.matches('[aria-pressed=true],[aria-selected=true],[data-state=active],:checked') ||
          (region.innerText || '').split('\\n').some(line => /^right edge (?:is )?selected[.!]?$/i.test(line.trim())));
      })()`,
    );
  // The provider can finish its text minutes before it replaces a preview
  // placeholder with the actual controls.
  await waitFor(
    () => evalBool(contents, `Boolean((${GESTURE_DOM_SCRIPT}).right)`),
    210000,
    'The generated visual did not finish loading its gesture controls.',
  );
  if (await selected()) throw new Error('The generated widget did not start on Left edge.');
  await evalVoid(contents, `(${GESTURE_DOM_SCRIPT}).right.click()`);
  await waitFor(selected, 5000, 'The selected gesture did not change.');
  await dispatch('screen', { screen: 'home' });
  await dispatch('screen', { screen: 'provider' });
  await waitFor(() => current()?.panel === 'inline', 10000, 'The inline result did not return.');
  await waitFor(selected, 5000, 'The widget lost its selection on return to the chat.');
  const output = path.join(developmentRoot, 'tooling', 'verification');
  await mkdir(output, { recursive: true });
  const colors = await evalSchemaOrNull(
    contents,
    `(() => {
      const { right: button } = ${GESTURE_DOM_SCRIPT};
      if (!button) return null;
      const text = [...button.querySelectorAll('*')].find(el => el.childElementCount === 0 && /right edge/i.test(el.textContent)) || button;
      const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      function sample(color) {
        context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
      }
      let bg;
      for (let el = text; el; el = el.parentElement) {
        bg = sample(getComputedStyle(el).backgroundColor);
        if (bg[3] > 240) break;
      }
      const fg = sample(getComputedStyle(text).color);
      function luminance(channels) {
        const [r, g, b] = channels.map(c => c / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        return r * 0.2126 + g * 0.7152 + b * 0.0722;
      }
      const levels = [luminance(bg), luminance(fg)].sort((a, b) => a - b);
      let { x, y, width, height } = button.getBoundingClientRect();
      for (let frame = button.ownerDocument.defaultView.frameElement; frame; frame = frame.ownerDocument.defaultView.frameElement) {
        const r = frame.getBoundingClientRect(); x += r.left + frame.clientLeft; y += r.top + frame.clientTop;
      }
      return {
        contrast: (levels[1] + 0.05) / (levels[0] + 0.05), bg, fg, paper: button.dataset.jcPaper,
        tag: button.tagName, layers: button.dataset.jcLayers, label: text.tagName,
        style: [button, text].map(el => [el.className, el.getAttribute('aria-pressed'), el.getAttribute('style'), getComputedStyle(el).boxShadow, getComputedStyle(el).backgroundImage]),
        rect: { x: Math.round(x + width * 0.30), y: Math.round(y + height * 0.24), width: Math.max(1, Math.round(width * 0.40)), height: Math.max(1, Math.round(height * 0.52)) },
      };
    })()`,
    colorAuditSchema,
  );
  if (!colors || colors.contrast < 4.5) {
    throw new Error(`Selected gesture label has low contrast: ${JSON.stringify(colors)}`);
  }
  const shot = await contents.capturePage();
  await writeFile(path.join(output, 'live-chatgpt-gesture.png'), shot.toPNG());
  const bitmap = shot.crop(colors.rect).toBitmap();
  let darkest = 255;
  let brightest = 0;
  for (let i = 0; i < bitmap.length; i += 4) {
    const brightness =
      0.0722 * (bitmap[i] ?? 0) + 0.7152 * (bitmap[i + 1] ?? 0) + 0.2126 * (bitmap[i + 2] ?? 0);
    darkest = Math.min(darkest, brightness);
    brightest = Math.max(brightest, brightness);
  }
  if (brightest - darkest < 65) {
    throw new Error(
      `Selected label blends into its painted button: ${JSON.stringify({ colors, darkest, brightest })}`,
    );
  }
  const tall = await evalBool(
    shellContents,
    "document.querySelector('webview').clientHeight > document.querySelector('.chat-scroll').clientHeight",
  );
  if (tall) {
    for (const fraction of [0.92, 0.35, 0.85, 0.15]) {
      const visible = await evalBool(
        shellContents,
        `(async () => {
          const s = document.querySelector('.chat-scroll'), g = document.querySelector('webview');
          s.scrollTop += g.getBoundingClientRect().top - s.getBoundingClientRect().top + (g.clientHeight - s.clientHeight) * ${String(fraction)};
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const slot = document.querySelector('.inline-result[data-live]');
          const r = g.getBoundingClientRect(), sRect = s.getBoundingClientRect();
          const x = r.left + r.width / 2, y = (Math.max(r.top, sRect.top) + Math.min(r.bottom, sRect.bottom)) / 2;
          return Boolean(slot) && Math.abs(slot.getBoundingClientRect().top - r.top) < 1 && document.elementFromPoint(x, y) === g;
        })()`,
      );
      if (!visible || (await evalNumber(contents, 'scrollY')) !== 0) {
        throw new Error('The live control lost its place in the transcript.');
      }
    }
    if (!(await selected())) throw new Error('Scrolling changed the selected gesture.');
    console.log('Tall live answer scrolled in both directions with the gesture still selected.');
  }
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
      if (input.form.querySelector('button').disabled) return false;
      input.form.requestSubmit();
      return input.value === '';
    })()`,
  );
  if (!submitted) throw new Error('The chat composer did not submit the draft.');
}

export async function verifyPrivateSessions(context: PrivateCheckContext): Promise<boolean> {
  const { dispatch, state } = context;
  const requested = process.argv
    .filter(arg => arg.startsWith('--provider='))
    .map(arg => parseProviderId(arg.slice(11)));
  const providers: readonly ProviderId[] = requested.length ? requested : PROVIDER_IDS;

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
        await delay(1200);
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
      const active = state().current;
      if (!active) throw new Error('Active session missing.');
      const id = active.id;
      if (provider === CLAUDE_ID && process.argv.includes('--sailfish')) {
        await verifyClaudeSailfish(context, submit, waitFor);
      } else if (provider === CHATGPT_ID && process.argv.includes('--sailfish-image')) {
        await verifyImageQuality(context, submit);
      } else if (provider === CHATGPT_ID && process.argv.includes('--sailfish')) {
        await verifySailfish(context, submit);
      } else if (provider === CHATGPT_ID && process.argv.includes('--widget')) {
        await verifyGesture(context);
        console.log('ChatGPT’s inline gesture control kept its selection on return to the chat.');
      } else {
        const tablePrompt =
          'Can you show me a two-column table for phone gestures? Include a Left edge swipe and a Right edge swipe, with an example action for each. Display the table directly in the chat.';
        await submit(context.shellContents, tablePrompt);
        const table = (): number =>
          state().current?.messages.findIndex(m => {
            const formatted = JSON.stringify(m.role === 'assistant' ? (m.format ?? []) : []);
            return (
              (formatted.includes('"tag":"table"') ||
                (formatted.includes('"tag":"pre"') && /\|[\s:-]+\|/.test(m.content))) &&
              /left/i.test(formatted) &&
              /right/i.test(formatted)
            );
          }) ?? -1;
        const retryRequested = (): boolean =>
          state().current?.missingMessage === tablePrompt &&
          Boolean(context.current()?.accountChanged);
        await waitFor(
          () => (table() >= 0 && !state().current?.generating) || retryRequested(),
          120000,
          'A finished table was not captured.',
        );
        if (retryRequested() && table() < 0) {
          console.log(`${provider} requested a resend after switching accounts.`);
          await submit(context.shellContents, tablePrompt);
          await waitFor(
            () => table() >= 0 && !state().current?.generating,
            120000,
            'A finished table was not captured after resend.',
          );
        }
        const tableKey = state().current?.liveKeys[table()];
        await dispatch(
          'panel',
          tableKey !== undefined ? { id, mode: 'result', key: tableKey } : { id, mode: 'result' },
        );
        await dispatch('panel', { id, mode: '' });
        await submit(
          context.shellContents,
          'Which gestures did we just cover? Mention both edges in one sentence.',
        );
        await waitFor(
          () => {
            const messages = state().current?.messages ?? [];
            const last = messages.at(-1);
            return (
              messages.length >= 4 &&
              last?.role === 'assistant' &&
              /left/i.test(last.content) &&
              /right/i.test(last.content)
            );
          },
          45000,
          'The second response was not captured.',
        );
        console.log(
          `${provider} passed two private turns, rich table capture, and the live answer panel.`,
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
