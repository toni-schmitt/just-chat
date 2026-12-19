// Opt-in compositor recording of the reported issue, in a fresh temporary chat.
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { WebContents } from 'electron';
import { z } from 'zod';
import { type PrivateCheckContext } from '../src/desktop/test-hooks.ts';
import { clickElement, clickLiveWidget } from './claude-sailfish.ts';
import {
  evalBool,
  evalNumber,
  evalSchema,
  evalString,
  evalUnknown,
  evalVoid,
} from './eval-helpers.ts';
import { captureGuideImages } from './guide-images.ts';
import { liveWidgetFrame } from './inline-result.ts';

const pointSchema = z.object({ x: z.number(), y: z.number() });
const responseInfoSchema = z.object({
  root: z.boolean(),
  embeds: z.array(z.unknown()),
  buttons: z.number(),
  text: z.number(),
  frames: z.number(),
  embedded: z.number(),
});
const paintLogEntrySchema = z.object({
  time: z.number(),
  state: z.tuple([z.boolean(), z.boolean(), z.number(), z.number()]),
});

interface RecordedEvent {
  readonly time?: number;
  readonly phase?: string;
  readonly [key: string]: unknown;
}

export async function verifySailfish(
  { shellContents: shell, current, state, developmentRoot, dispatch, reveal }: PrivateCheckContext,
  submit: (shell: WebContents, text: string) => Promise<void>,
): Promise<void> {
  const output = path.join(developmentRoot, 'tooling', 'sailfish');
  await mkdir(output, { recursive: true });
  console.log('Composited frames:', output);
  const events: RecordedEvent[] = [];
  const frames: { time: number; phase: string }[] = [];
  const darkBands: { index: number; phase: string; y: number }[] = [];
  const writes = new Set<Promise<void>>();
  let phase = 'ready';
  let writeError: unknown = null;

  function mark(name: string): void {
    phase = name;
    events.push({ time: Date.now(), phase });
    console.log('Visual check:', name);
  }

  shell.beginFrameSubscription(false, image => {
    const index = frames.length;
    frames.push({ time: Date.now(), phase });
    const resized = image.resize({ width: 880 });
    const { width, height } = resized.getSize();
    const pixels = resized.toBitmap({ scaleFactor: 1 });
    const stride = pixels.length / (width * height) === 4 ? width * 4 : 0;
    if (!stride) throw new Error('Unexpected capture scale');
    let rows = 0;
    for (let y = 45; y < height - 68; y += 2) {
      let dark = true;
      for (let x = width / 2 - 190; x < width / 2 + 190; x += 5) {
        const i = y * stride + x * 4;
        if (Math.max(pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0) > 22) {
          dark = false;
          break;
        }
      }
      rows = dark ? rows + 2 : 0;
      if (rows >= 80) {
        darkBands.push({ index, phase, y });
        break;
      }
    }
    const jpg = resized.toJPEG(82);
    const writing = writeFile(path.join(output, `${String(index).padStart(6, '0')}.jpg`), jpg)
      .catch((error: unknown) => {
        writeError = error;
      })
      .finally(() => {
        writes.delete(writing);
      });
    writes.add(writing);
  });

  const guide = (
    await readFile(new URL('./sailfish-gesture-guide.md', import.meta.url), 'utf8')
  ).trimEnd();
  const previewOnly = process.argv.includes('--embedded-only');
  const prompt = previewOnly
    ? guide +
      '\nUse a self-contained, runnable HTML preview in the chat. Add Left edge and Right edge buttons, a phone diagram that responds to them and a reference table. Keep the example compact.'
    : guide;
  const wheel = async (delta: number, count: number, inside = true): Promise<void> => {
    const point = await evalSchema(
      shell,
      `(() => {
        const box = document.querySelector('.chat-scroll').getBoundingClientRect();
        return { x: Math.round(box.x + box.width * ${inside ? '0.5' : '0.15'}), y: Math.round(box.top + box.height * 0.65) };
      })()`,
      pointSchema,
    );
    for (let i = 0; i < count; i++) {
      await shell.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        ...point,
        deltaX: 0,
        deltaY: delta,
      });
      await delay(22);
    }
  };

  shell.debugger.attach();
  try {
    await evalVoid(
      shell,
      `(() => {
        window.testPaintLog = []; let last;
        function read() {
          const host = document.querySelector('.widget-content');
          const scroll = document.querySelector('.chat-scroll');
          const state = [!scroll.closest('[hidden]'), Boolean(host?.shadowRoot?.firstChild), Math.round(scroll.scrollTop), host?.clientWidth || 0];
          const next = JSON.stringify(state);
          if (last !== next) window.testPaintLog.push({ time: Date.now(), state });
          last = next; requestAnimationFrame(read);
        }
        read();
      })()`,
    );
    mark('generation');
    await submit(shell, prompt);
    if (process.argv.includes('--manual-scroll')) {
      mark('manual generation and trackpad scrolling');
      console.log('The test prompt is sent. All scrolling in this window is manual.');
      // The owner can finish the recording early by creating this one marker.
      const deadline = Date.now() + 10 * 60 * 1000;
      let lastStatus = '';
      let retried = false;
      while (Date.now() < deadline) {
        if (
          await access(path.join(output, 'finish')).then(
            () => true,
            () => false,
          )
        )
          break;
        const chat = state().current;
        if (chat) {
          const status = JSON.stringify([chat.generating, chat.count, chat.panel]);
          if (status !== lastStatus) {
            events.push({ time: Date.now(), status });
            console.log('Manual:', status);
            lastStatus = status;
          }
          if (
            !retried &&
            !chat.generating &&
            chat.missingMessage === prompt &&
            current()?.accountChanged &&
            !chat.messages.some(m => m.role === 'assistant')
          ) {
            retried = true;
            await submit(shell, prompt);
          }
        }
        await delay(250);
      }
      events.push({ layout: await evalUnknown(shell, 'window.testPaintLog') });
      return;
    }

    const exerciseGuide = async (hasEmbedded: boolean, key: string): Promise<void> => {
      mark('control');
      const projection =
        "document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot";
      const projected = await evalBool(shell, `Boolean(${projection})`);
      if (!projected) throw new Error('The guide fell back to the provider browser surface.');
      if (
        hasEmbedded &&
        !(await evalBool(shell, `${projection}.querySelector('[data-embedded-widget]') !== null`))
      ) {
        throw new Error('Embedded preview missing from the unified card.');
      }
      const guest = current()?.contents;
      if (!guest) throw new Error('The active chat disappeared before interaction.');
      const frame = await liveWidgetFrame(guest, shell);
      const rootSelector = frame ? 'document.body' : projection;
      const buttons = await evalSchema(
        frame ?? shell,
        `[...${rootSelector}.querySelectorAll('button,[role=tab],[role=radio],summary')].filter(b => !b.disabled && b.checkVisibility()).map(b => (b.innerText || b.getAttribute('aria-label') || b.textContent || '').trim()).filter(Boolean)`,
        z.array(z.string()),
      );
      const labels = buttons.filter(label =>
        /home|lock|edge|app|notification|banner|gesture/i.test(label),
      );
      if (!labels.length) throw new Error('The test answer had no recognizable gesture control.');
      const sourceState = (): Promise<string> =>
        evalString(
          frame ?? shell,
          `(() => { const root = ${rootSelector}; return (root.innerText || root.textContent) + Array.from(root.querySelectorAll('button,[role=tab],details'), n => [n.className, n.getAttribute('aria-selected'), n.getAttribute('aria-pressed'), n.open]).join('|'); })()`,
        );
      let changed = false;
      for (const label of labels.slice(0, 8)) {
        const before = await sourceState();
        const control = `[...${rootSelector}.querySelectorAll('button,[role=tab],[role=radio],summary')].find(b => (b.innerText || b.getAttribute('aria-label') || b.textContent || '').trim() === ${JSON.stringify(label)})`;
        if (frame) await clickLiveWidget(guest, shell, frame, control);
        else await clickElement(shell, control);
        await delay(350);
        if (before !== (await sourceState())) {
          changed = true;
          break;
        }
      }
      if (!changed) throw new Error('The gesture controls did not update the actual test answer.');
      if (state().current?.resultKey !== key)
        throw new Error('A different reply received the click.');
      const position = (): Promise<number> =>
        evalNumber(shell, "document.querySelector('.chat-scroll').scrollTop");
      const scrollLimit = await evalNumber(
        shell,
        "document.querySelector('.chat-scroll').scrollHeight",
      );
      mark('scroll');
      const positions: [number, number][] = [];
      for (const [delta, inside] of [
        [-124, false],
        [90, true],
        [-60, true],
        [150, false],
      ] as const) {
        const a = await position();
        await wheel(delta, Math.min(80, Math.ceil(scrollLimit / Math.abs(delta)) + 4), inside);
        await delay(300);
        positions.push([a, await position()]);
      }
      mark('decelerating scroll');
      for (const sign of [-1, 1] as const) {
        for (let amount = 120; amount > 1; amount *= 0.79) await wheel(sign * amount, 1);
      }
      events.push({ positions });
      if (positions.slice(1).some(([a, b]) => Math.abs(b - a) < 200)) {
        throw new Error(
          `The transcript did not scroll through the answer: ${JSON.stringify(positions)}`,
        );
      }
      mark('session controls');
      for (let i = 0; i < 2; i++) {
        await evalVoid(shell, "document.querySelector('#session-status').click()");
        await delay(450);
      }
      const chatPosition = await position();
      for (const nextScreen of ['home', 'privacy', 'provider'] as const) {
        mark(nextScreen);
        await dispatch('screen', { screen: nextScreen });
        await delay(1300);
      }
      mark('idle');
      await delay(1500);
      if (Math.abs((await position()) - chatPosition) > 2) {
        throw new Error('Returning to chat changed the reading position.');
      }
      const kind = frame ? 'live sandbox' : hasEmbedded ? 'filtered frame' : 'ordinary controls';
      if (state().current?.resultKey !== key)
        throw new Error('Returning selected a different reply.');
      events.push({ interaction: kind, returned: true });
      console.log('Sailfish control, scroll and return passed:', kind);
    };

    const responseTimeout = 10 * 60 * 1000;
    let deadline = Date.now() + responseTimeout;
    let generationWheels = 0;
    let finishedAt: number | null = null;
    let askedForPreview = false;
    const embeddedCheck = process.argv.includes('--also-embedded');
    let readySince: number | null = null;
    let retried = false;
    let lastStatus = '';
    let nextWheel = Date.now() + 5000;

    for (;;) {
      const chat = state().current;
      const target = current();
      if (!chat || !target) throw new Error('Active chat disappeared during Sailfish check.');
      if (
        chat.missingMessage === prompt &&
        target.accountChanged &&
        !retried &&
        !chat.generating &&
        !chat.messages.some(m => m.role === 'assistant')
      ) {
        retried = true;
        await submit(shell, prompt);
      }
      const info = await evalSchema(
        target.contents,
        `(() => {
          const root = document.querySelector('[data-just-chat-result=inline]:popover-open');
          const docs = root ? [root] : [];
          const embeds = [...(root?.querySelectorAll('iframe') || [])].map(f => ({
            source: f.hasAttribute('srcdoc') ? 'srcdoc' : new URL(f.src || 'about:blank', location.href).protocol,
            sandbox: f.getAttribute('sandbox'), readable: Boolean(f.contentDocument?.body), title: f.title
          }));
          for (const region of docs) for (const f of region.querySelectorAll('iframe')) if (f.contentDocument?.body) docs.push(f.contentDocument.body);
          return {
            root: Boolean(root), embeds,
            buttons: docs.reduce((n, r) => n + r.querySelectorAll('button,[role=tab],select,input,details').length, 0),
            text: docs.reduce((n, r) => n + (r.innerText?.length || 0), 0),
            frames: docs.length - 1, embedded: root?.querySelectorAll('iframe').length || 0
          };
        })()`,
        responseInfoSchema,
      );
      // The first guide can still be on screen while the follow-up is
      // loading. Its working controls say nothing about the new reply.
      const guideIndex = chat.messages.findLastIndex(
        m => m.role === 'assistant' && m.hasLiveResult,
      );
      const lastQuestion = chat.messages.findLastIndex(m => m.role === 'user');
      const currentReply =
        guideIndex > lastQuestion &&
        chat.panel === 'inline' &&
        chat.resultKey === chat.liveKeys[guideIndex];
      const local =
        currentReply &&
        (await evalBool(
          shell,
          `Boolean(document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector(${JSON.stringify(info.embedded ? '[data-embedded-widget]' : '*')}))`,
        ));
      // The guide can be the entire answer. The provider page cannot read
      // inside an opaque sandbox, even when the user can already see it.
      if (local && info.embedded && !chat.generating) {
        const widget = await liveWidgetFrame(target.contents, shell);
        if (widget) {
          const contents = await evalSchema(
            widget,
            `({ text: document.body.innerText.length,
              buttons: document.querySelectorAll('button,[role=tab],select,input,details').length })`,
            responseInfoSchema.pick({ text: true, buttons: true }),
          );
          info.text += contents.text;
          info.buttons += contents.buttons;
        }
      }
      const status = JSON.stringify([
        chat.generating,
        chat.panel,
        info.root,
        info.buttons,
        Math.floor(info.text / 400),
        local,
      ]);
      if (status !== lastStatus) {
        console.log('Response:', status, info.embeds);
        events.push({ time: Date.now(), status, info });
        lastStatus = status;
      }
      if (
        (!askedForPreview || chat.messages.filter(m => m.role === 'user').length >= 2) &&
        local &&
        (info.buttons || info.embedded) &&
        info.text > 100 &&
        !chat.generating
      ) {
        readySince ??= Date.now();
      } else {
        readySince = null;
      }
      if (readySince && Date.now() - readySince > 4000) {
        if (chat.replyStatus !== 'complete') {
          throw new Error('The guide appeared without a completed reply.');
        }
        if (chat.messages.filter(m => m.role === 'user').length !== (askedForPreview ? 2 : 1)) {
          throw new Error('Duplicate or missing user turn.');
        }
        // Test the result the provider returned before asking for a second format.
        await exerciseGuide(info.embedded > 0, chat.resultKey);
        if (previewOnly && !info.embedded)
          throw new Error('ChatGPT did not return an embedded document.');
        if (!embeddedCheck || info.embedded) break;
        if (askedForPreview) {
          throw new Error(
            'ChatGPT returned a second direct rendering instead of a separate embedded document.',
          );
        }
        mark('HTML preview follow-up');
        await submit(
          shell,
          'Put that guide in a self-contained, runnable HTML preview in the chat. Keep its phone diagram, buttons, and reference table.',
        );
        askedForPreview = true;
        deadline = Date.now() + responseTimeout;
        readySince = null;
        finishedAt = null;
        generationWheels = 0;
        await delay(1000);
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error('Timed out waiting for a finished interactive Sailfish response.');
      }
      if (!chat.generating && chat.messages.at(-1)?.role === 'assistant') finishedAt ??= Date.now();
      else finishedAt = null;
      if (finishedAt && Date.now() - finishedAt > 30000) {
        throw new Error('Finished reply did not expose a testable widget.');
      }
      if (chat.generating && generationWheels < 4 && Date.now() > nextWheel) {
        generationWheels++;
        await wheel(240, 8, false);
        await wheel(-65, 3, true);
        nextWheel = Date.now() + 3500;
      }
      await delay(220);
    }

    const log = await evalSchema(shell, 'window.testPaintLog', z.array(paintLogEntrySchema));
    events.push({ layout: log });
    const start = events.find(e => e.phase === 'control')?.time ?? 0;
    const generation = log.filter(s => s.time < start);
    const projectedAt = generation.findIndex(s => s.state[1]);
    if (projectedAt < 0 || generation.slice(projectedAt).some(s => !s.state[1])) {
      throw new Error('The visible widget disappeared during generation.');
    }
    if (darkBands.length) {
      throw new Error(
        `Dark bands in ${String(darkBands.length)} composed frames; inspect frames.json`,
      );
    }
    if (frames.length < 60) throw new Error('Too few composed frames for visual review.');
    if (reveal) {
      await writeFile(
        path.join(output, 'automated.json'),
        JSON.stringify({ events, frames, darkBands }),
      );
      mark('waiting for trackpad reviewer');
      const exists = (name: string): Promise<boolean> =>
        access(path.join(output, name)).then(
          () => true,
          () => false,
        );
      const waitUntil = Date.now() + 360000;
      while (Date.now() < waitUntil && !(await exists('finish'))) {
        if (await exists('reveal')) {
          reveal();
          mark('physical trackpad');
          const manualEnd = Date.now() + 600000;
          while (Date.now() < manualEnd && !(await exists('finish'))) await delay(200);
          events.push({ manualLayout: await evalUnknown(shell, 'window.testPaintLog') });
          break;
        }
        await delay(250);
      }
    }
  } finally {
    const guest = current()?.contents;
    if (guest && !guest.isDestroyed()) {
      const sources = await evalSchema(
        guest,
        `[...document.querySelectorAll('[data-just-chat-result=inline] iframe')].map(f =>
          f.contentDocument?.URL === 'about:blank'
            ? f.contentDocument.querySelector('body > iframe:only-child')?.src ?? ''
            : f.src)`,
        z.array(z.string()),
      ).catch((): string[] => []);
      const subframes = guest.mainFrame.framesInSubtree.filter(f =>
        sources.some(
          src =>
            src.startsWith('https:') &&
            f.url.startsWith('https:') &&
            new URL(f.url).origin === new URL(src).origin &&
            new URL(src).hostname.endsWith('.web-sandbox.oaiusercontent.com'),
        ),
      );
      for (const frame of subframes) {
        const info = await evalUnknown(
          frame,
          `(() => ({ tags: [...new Set([...document.body.querySelectorAll('*')].map(n => n.localName))], buttons: document.querySelectorAll('button').length, nested: [...document.querySelectorAll('iframe')].map(f => f.hasAttribute('srcdoc') ? 'srcdoc' : new URL(f.src || 'about:blank', location.href).protocol), themed: document.documentElement.hasAttribute('data-jc-frame'), length: document.body.innerText.length }))()`,
        ).catch(() => null);
        events.push({ embeddedDocument: info, exactURL: sources.includes(frame.url) });
        console.log('Generated document:', info, 'exact URL:', sources.includes(frame.url));
        const inner = frame.frames.length === 1 ? frame.frames[0] : undefined;
        if (inner && /^(?:about:|blob:|data:text\/html)/.test(inner.url)) {
          const details = await evalUnknown(
            inner,
            `(() => ({ tags: [...new Set([...document.body.querySelectorAll('*')].map(n => n.localName))], inputs: [...document.querySelectorAll('input')].map(n => n.type), length: document.body.innerText.length, themed: document.documentElement.hasAttribute('data-jc-frame') }))()`,
          ).catch(() => null);
          events.push({ innerDocument: details });
          console.log('Generated inner document:', details);
        }
      }
    }
    shell.endFrameSubscription();
    shell.debugger.detach();
    await Promise.all([...writes]);
    await writeFile(
      path.join(output, 'frames.json'),
      JSON.stringify({ events, frames, darkBands }),
    );
    console.log('Recorded frames:', frames.length);
  }
  if (writeError) {
    throw writeError instanceof Error ? writeError : new Error(JSON.stringify(writeError));
  }
}

export async function verifyImageQuality(
  { shellContents: shell, current, state, developmentRoot }: PrivateCheckContext,
  submit: (shell: WebContents, text: string) => Promise<void>,
): Promise<void> {
  const output = path.join(developmentRoot, 'tooling', 'sailfish-image-quality');
  await mkdir(output, { recursive: true });
  const prompt = (
    await readFile(new URL('./sailfish-gesture-guide.md', import.meta.url), 'utf8')
  ).trimEnd();
  const active = current();
  if (!active) throw new Error('Active provider session required.');
  const guest = active.contents;
  const screens = [guest, shell];
  try {
    for (const contents of screens) {
      contents.debugger.attach();
      await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: 0,
        height: 0,
        deviceScaleFactor: 2,
        mobile: false,
      });
    }
    await submit(shell, prompt);
    console.log('Comparing guide images in', output);
    let previous = '';
    let since = 0;
    let retried = false;
    const deadline = Date.now() + 320000;
    while (Date.now() < deadline) {
      await delay(500);
      const chat = state().current;
      const answer = chat?.messages.at(-1);
      if (
        !retried &&
        chat?.verified &&
        !chat.generating &&
        current()?.accountChanged &&
        chat.missingMessage === prompt &&
        !chat.messages.some(m => m.role === 'assistant')
      ) {
        retried = true;
        console.log('ChatGPT requested the rejected prompt again.');
        await submit(shell, prompt);
        continue;
      }
      if (!chat?.verified || chat.generating || answer?.role !== 'assistant') {
        since = 0;
        continue;
      }
      const key = JSON.stringify([answer.content, chat.resultHeight]);
      if (key !== previous || !since) {
        previous = key;
        since = Date.now();
        continue;
      }
      if (Date.now() - since < 12000) continue;
      const live = current();
      if (live) await captureGuideImages(live.contents, shell, output);
      return;
    }
    throw new Error('The guide did not finish in time for image comparison.');
  } finally {
    for (const contents of screens) {
      if (!contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach();
    }
  }
}
