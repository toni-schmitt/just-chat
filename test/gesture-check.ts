import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { NativeImage, WebContents, WebFrameMain } from 'electron';
import { z } from 'zod';
import type { PrivateCheckContext } from '../src/desktop/test-hooks.ts';
import type { CurrentSessionState } from '../src/shared/models.ts';
import { clickAt, clickLiveWidget, controlPoint } from './claude-sailfish.ts';
import { liveWidgetFrame } from './inline-result.ts';
import { errorMessage, evalBool, evalNumber, evalSchema, evalVoid } from './eval-helpers.ts';

export function gestureReplyIssue(
  chat: Pick<CurrentSessionState, 'messages' | 'generating' | 'sending' | 'replyStatus'> | null,
): string {
  if (!chat) return 'The chat closed before the gesture check.';
  if (chat.sending || chat.generating)
    return 'The provider was still working on the gesture guide.';
  if (chat.replyStatus && chat.replyStatus !== 'complete')
    return `The provider did not finish the guide (${chat.replyStatus}).`;
  if (!chat.messages.some(m => m.role === 'assistant'))
    return 'The provider did not return a reply.';
  if (!chat.messages.some(m => m.role === 'assistant' && m.hasLiveResult))
    return 'The provider replied without an interactive result.';
  return '';
}

// Gemini may repeat the first guide in the follow-up alongside the second.
// Pair the target controls and their status within the same embedded document.
function gestureControls(key?: string): string {
  const selector = key
    ? `[...document.querySelectorAll('.inline-result[data-projected]')].find(el => el.dataset.key === ${JSON.stringify(key)})`
    : "document.querySelector('.inline-result[data-live][data-projected]')";
  return `
  const native = document.documentElement.hasAttribute('data-jc-frame');
  const slot = ${selector};
  const host = slot?.querySelector('.widget-content');
  const root = native ? document : host?.shadowRoot;
  const visible = el => el?.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const buttons = [...root?.querySelectorAll('button,[role=button],[role=tab],[role=radio],label') ?? []].filter(visible);
  const named = (el, side) => el.innerText?.toLowerCase().replace(/\\s+/g, ' ').includes(side + ' edge');
  const right = buttons.findLast(el => named(el, 'right'));
  const guide = right?.closest('[data-embedded-widget]') ?? root;
  const left = buttons.find(el => guide.contains(el) && named(el, 'left'));
  const content = guide instanceof HTMLElement ? [guide] : [...guide?.children ?? []];
  const lines = content.flatMap(el => (el.innerText || '').split('\\n')).map(line => line.trim());
  const rightStatus = /^right edge (?:is )?selected[.!]?$/i;
  const selected = lines.some(line => rightStatus.test(line));
  const initial = lines.some(line => /^left edge (?:is )?selected[.!]?$/i.test(line));
`;
}

const controls = gestureControls();

const rect = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
const rgb = z.tuple([z.number(), z.number(), z.number()]);
const buttonSchema = z.object({
  x: z.number(),
  y: z.number(),
  hit: z.boolean(),
  selected: z.boolean(),
  initial: z.boolean(),
  contrast: z.number(),
  bg: rgb,
  fg: rgb,
  label: rect,
});

const buttonScript = `(() => {
  ${controls}
  if (!left || !right) return null;
  const box = right.getBoundingClientRect();
  const x = Math.round(box.left + box.width / 2), y = Math.round(box.top + box.height / 2);
  const text = [...right.querySelectorAll('*')].find(el => !el.childElementCount && /right edge/i.test(el.textContent)) || right;
  const labelNode = [...text.childNodes].find(node => node.nodeType === Node.TEXT_NODE && /right edge/i.test(node.textContent)) ?? text;
  const range = document.createRange();
  range.selectNodeContents(labelNode);
  const label = range.getBoundingClientRect();
  const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const color = () => [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  function luminance(channels) {
    const [r, g, b] = channels.map(c => c / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
  }
  const layers = [];
  for (let el = text; el; el = el.parentElement || el.getRootNode().host) layers.unshift(el);
  function paint(el) {
    const style = getComputedStyle(el);
    context.globalAlpha = Number(style.opacity);
    context.fillStyle = style.backgroundColor;
    context.fillRect(0, 0, 1, 1);
    context.globalAlpha = 1;
  }
  for (const el of layers) {
    paint(el);
    if (el !== right) continue;
    // The projected ::before precedes either a label element or a bare text node.
    for (const fill of right.childNodes) {
      if (fill.contains(labelNode)) break;
      if (!(fill instanceof HTMLElement) || fill.childElementCount || fill.textContent.trim() || !visible(fill)) continue;
      const r = fill.getBoundingClientRect();
      if (r.left <= label.left && r.right >= label.right && r.top <= label.top && r.bottom >= label.bottom) paint(fill);
    }
  }
  const bg = color();
  context.fillStyle = getComputedStyle(text).color; context.fillRect(0, 0, 1, 1);
  const fg = color();
  const dark = Math.min(luminance(bg), luminance(fg)), light = Math.max(luminance(bg), luminance(fg));
  const clip = native ? new DOMRect(0,0,innerWidth,innerHeight) : slot.closest('.chat-scroll').getBoundingClientRect();
  return { x, y, selected, initial,
    hit: (native || document.elementFromPoint(x, y) === host) && right.contains(root.elementFromPoint(x, y)) &&
      label.left >= clip.left && label.right <= clip.right && label.top >= clip.top && label.bottom <= clip.bottom && label.width > 0 && label.height > 0,
    bg, fg, contrast: (light + 0.05) / (dark + 0.05),
    label: { x: Math.floor(label.left), y: Math.floor(label.top), width: Math.ceil(label.width), height: Math.ceil(label.height) }
  };
})()`;

async function stable<T>(
  read: () => Promise<T | null>,
  failure: string | (() => string),
  timeout = 5000,
): Promise<T> {
  const end = Date.now() + timeout;
  let previous: T | null = null;
  let matches = 0;
  do {
    const next = await read();
    if (next !== null && isDeepStrictEqual(next, previous)) {
      if (++matches === 2) return next;
    } else matches = 0;
    previous = next;
    await delay(80);
  } while (Date.now() < end);
  if (typeof failure === 'function') throw new Error(failure());
  throw new Error(`${failure} Last sample: ${JSON.stringify(previous)}`);
}

async function locateButton(
  shell: WebContents,
  timeout: number,
  returning = false,
  guest?: WebContents,
) {
  let last: z.infer<typeof buttonSchema> | undefined;
  let present = false;
  return stable(
    async () => {
      const frame = guest ? await liveWidgetFrame(guest, shell) : null;
      const sample = await evalSchema(frame ?? shell, buttonScript, buttonSchema.nullable());
      present = sample !== null;
      if (sample) last = sample;
      if (sample && !sample.hit) {
        await evalVoid(
          frame ?? shell,
          `(() => { ${controls} right?.scrollIntoView({ block: 'center', behavior: 'instant' }); })()`,
        );
        return null;
      }
      // An embedded guide can render its controls before its status line.
      // Wait for the text in this guide before asserting the starting side.
      if (sample && !sample.initial && !sample.selected) return null;
      if (returning && (!sample?.selected || sample.initial)) return null;
      return sample && { button: sample, frame };
    },
    () => {
      if (!last)
        return returning
          ? 'The gesture controls did not return to the chat.'
          : 'The guide did not finish loading both gesture controls in the transcript.';
      if (!present) return `The gesture controls disappeared. Last seen: ${JSON.stringify(last)}`;
      const reason = !last.hit
        ? 'Right edge was present but could not be clicked or read.'
        : !last.initial && !last.selected
          ? 'The guide did not show the requested gesture status.'
          : returning && (!last.selected || last.initial)
            ? 'The widget lost its selection on return to the chat.'
            : 'The gesture controls did not settle.';
      return `${reason} Current control sample: ${JSON.stringify(last)}`;
    },
    timeout,
  );
}

interface GestureOutput {
  label: string;
  context: string;
}

// Capture the pixels the shell actually displays. A guest capture may
// include the offscreen part of a tall frame or fail when that part is clipped.
function visibleBounds(
  shell: WebContents,
  bounds: z.infer<typeof rect>,
  live: boolean,
  split: boolean,
) {
  return evalSchema(
    shell,
    `(() => {
    const live = ${String(live)};
    const host = document.querySelector(live
      ? '.provider-surface[data-live-frame] webview:not([inert])'
      : '.inline-result[data-live] .widget-content');
    if (!host) return null;
    const region = live ? document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot?.querySelector('[data-live-frame]') : host;
    if (!region) return null;
    const s = host.closest('.chat-scroll'), clip = s.getBoundingClientRect(), widget = region.getBoundingClientRect();
    const box = ${JSON.stringify(bounds)};
    // The guest spans the chat column. Provider padding can inset the
    // marker horizontally, but it only determines the vertical position.
    const column = host.getBoundingClientRect();
    const x = Math.round(box.x + (live ? column.left : 0)), y = Math.round(box.y + (live ? widget.top : 0));
    const end = x + box.width, bottom = y + box.height;
    if (${String(split)} && bottom - y > clip.height) return 'separate';
    if (y < clip.top || bottom > clip.bottom) {
      s.scrollTop += (y + bottom - clip.top - clip.bottom) / 2;
      return null;
    }
    if (x < Math.floor(column.left) || end > Math.ceil(column.right) || y < Math.floor(widget.top) || bottom > Math.ceil(widget.bottom)
      || x < clip.left || end > clip.right || end <= x || bottom <= y) return null;
    for (const px of [x + 0.5, (x + end) / 2, end - 0.5]) {
      for (const py of [y + 0.5, (y + bottom) / 2, bottom - 0.5]) {
        if (document.elementFromPoint(px, py) !== host) return null;
      }
    }
    return { x, y, width: box.width, height: box.height };
  })()`,
    z.union([rect, z.literal('separate')]).nullable(),
  );
}

// The controls and status can be far apart. Capture tight rows of the projected
// guide so the evidence never needs a screenshot of the conversation or window.
async function captureGestureRow(
  shell: WebContents,
  row: 'buttons' | 'left' | 'right' | 'status',
  frame: WebFrameMain | null,
): Promise<NativeImage[]> {
  const script = `(() => {
    ${controls}
    if (!left || !right || !selected || initial) return null;
    const row = ${JSON.stringify(row)};
    const targets = row === 'left' ? [left] : row === 'right' ? [right] : [left, right];
    let boxes = targets.map(el => el.getBoundingClientRect());
    if (row === 'status') {
      const walker = document.createTreeWalker(guide, NodeFilter.SHOW_TEXT);
      let status;
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (rightStatus.test(node.textContent.trim()) && visible(node.parentElement)) {
          status = node;
          break;
        }
      }
      // A status split across spans needs its enclosing element.
      status ??= [...guide.querySelectorAll('*')].reverse().find(el =>
        visible(el) && rightStatus.test(el.innerText?.trim()));
      if (!status) return null;
      const range = document.createRange();
      range.selectNodeContents(status);
      boxes = [range.getBoundingClientRect()];
    }
    const x = Math.floor(Math.min(...boxes.map(b => b.left))), y = Math.floor(Math.min(...boxes.map(b => b.top)));
    const end = Math.ceil(Math.max(...boxes.map(b => b.right))), bottom = Math.ceil(Math.max(...boxes.map(b => b.bottom)));
    return { x, y, width: end - x, height: bottom - y };
  })()`;
  const measure = async () => {
    const box = await evalSchema(frame ?? shell, script, rect.nullable());
    return box && visibleBounds(shell, box, Boolean(frame), row === 'buttons');
  };
  const bounds = await stable(measure, `Could not isolate the gesture ${row} in the transcript.`);
  if (bounds === 'separate') {
    return [
      ...(await captureGestureRow(shell, 'left', frame)),
      ...(await captureGestureRow(shell, 'right', frame)),
    ];
  }
  const image = await shell.capturePage(bounds);
  if (image.isEmpty() || !isDeepStrictEqual(bounds, await measure()))
    throw new Error(`The gesture ${row} moved during capture.`);
  return [image];
}

async function saveGestureContext(
  shell: WebContents,
  output: string,
  frame: WebFrameMain | null,
): Promise<void> {
  const rows = [
    ...(await captureGestureRow(shell, 'buttons', frame)),
    ...(await captureGestureRow(shell, 'status', frame)),
  ];
  const width = Math.max(...rows.map(image => image.getSize().width));
  const height = rows.reduce((total, image) => total + image.getSize().height, 0);
  const pixels = Buffer.alloc(width * height * 4);
  let top = 0;
  for (const image of rows) {
    const size = image.getSize();
    const data = image.toBitmap({ scaleFactor: 1 });
    const stride = size.width * 4;
    if (data.length !== stride * size.height) throw new Error('Unexpected gesture capture scale.');
    for (let y = 0; y < size.height; y++) {
      data.copy(pixels, (top + y) * width * 4, y * stride, (y + 1) * stride);
    }
    top += size.height;
  }
  const { nativeImage } = await import('electron');
  await writeFile(output, nativeImage.createFromBitmap(pixels, { width, height }).toPNG());
}

export async function checkGestureContrast(
  shell: WebContents,
  output?: GestureOutput,
  guest?: WebContents,
): Promise<void> {
  const { frame } = await locateButton(shell, 10000, true, guest);
  let evidence: Buffer | undefined;
  const sample = await stable(async () => {
    const button = await evalSchema(frame ?? shell, buttonScript, buttonSchema.nullable());
    if (!button?.hit || !button.selected || button.initial) return null;
    const label = await visibleBounds(shell, button.label, Boolean(frame), false);
    if (!label || label === 'separate') return null;
    const shot = await shell.capturePage(label);
    if (shot.isEmpty()) return null;
    const after = await evalSchema(frame ?? shell, buttonScript, buttonSchema.nullable());
    if (!isDeepStrictEqual(button, after)) return null;
    const bitmap = shot.toBitmap();
    let darkest = 255,
      brightest = 0;
    for (let i = 0; i < bitmap.length; i += 4) {
      const brightness =
        0.0722 * (bitmap[i] ?? 0) + 0.7152 * (bitmap[i + 1] ?? 0) + 0.2126 * (bitmap[i + 2] ?? 0);
      darkest = Math.min(darkest, brightness);
      brightest = Math.max(brightest, brightness);
    }
    if (output) evidence = shot.toPNG();
    return { button, darkest, brightest };
  }, 'The painted gesture label did not settle.');
  const failures: string[] = [];
  if (sample.button.contrast < 4.5)
    failures.push(`Selected gesture label has low contrast: ${JSON.stringify(sample)}`);
  if (sample.brightest - sample.darkest < 65)
    failures.push(`Selected label blends into its painted button: ${JSON.stringify(sample)}`);
  if (output && evidence) {
    try {
      await writeFile(output.label, evidence);
      await saveGestureContext(shell, output.context, frame);
    } catch (error: unknown) {
      failures.push(`Could not save gesture evidence: ${errorMessage(error)}`);
    }
  }
  if (failures.length) throw new Error(failures.join('\n'));
}

const positionSchema = z.object({
  top: z.number(),
  height: z.number(),
  viewport: z.number(),
  scroll: z.number(),
  offset: z.number(),
  hit: z.boolean(),
  selected: z.boolean(),
});

export async function checkGestureScroll(
  shell: WebContents,
  frame?: WebFrameMain | null,
): Promise<void> {
  const frameTop = frame?.top
    ? await evalNumber(
        frame.top,
        "document.querySelector('[data-just-chat-result=inline] iframe[data-jc-live-frame]')?.getBoundingClientRect().top",
      )
    : 0;
  if (!Number.isFinite(frameTop)) throw new Error('The active preview lost its frame.');
  const position = () =>
    stable(
      () =>
        evalSchema(
          shell,
          `(() => {
    ${controls}
    if (!host) return null;
    const surface = ${String(Boolean(frame))} && document.querySelector('.provider-surface[data-live-frame] webview');
    const target = surface || host, anchor = surface ? root.querySelector('[data-live-frame]') : slot;
    if (!anchor || (${String(Boolean(frame))} && !surface)) return null;
    const s = slot.closest('.chat-scroll'), clip = s.getBoundingClientRect(), box = (surface ? anchor : host).getBoundingClientRect();
    const x = box.left + box.width / 2, y = (Math.max(box.top, clip.top) + Math.min(box.bottom, clip.bottom)) / 2;
    return { top: box.top - clip.top, height: box.height, viewport: s.clientHeight, scroll: s.scrollTop,
      offset: target.getBoundingClientRect().top + ${String(frameTop)} - anchor.getBoundingClientRect().top, hit: document.elementFromPoint(x, y) === target,
      selected: selected && !initial };
  })()`,
          positionSchema.nullable(),
        ),
      'The gesture position did not settle.',
    );
  const start = await position();
  const travel = start.height - start.viewport;
  const origin = start.top + start.scroll;
  for (const fraction of travel > 0 ? [0.92, 0.35, 0.85, 0.15] : [0]) {
    const target = travel > 0 ? origin + travel * fraction : start.scroll;
    await evalVoid(shell, `document.querySelector('.chat-scroll').scrollTop = ${String(target)}`);
    const view = await position();
    if (
      !view.hit ||
      Math.abs(view.offset) > 1 ||
      Math.abs(view.scroll - target) > 1 ||
      Math.abs(view.top + view.scroll - origin) > 1
    ) {
      throw new Error(
        `The live control lost its place in the transcript: ${JSON.stringify({ target, origin, view })}`,
      );
    }
    const selected = frame
      ? await evalBool(frame, `(() => { ${controls} return selected && !initial; })()`)
      : view.selected;
    if (!selected) throw new Error('Scrolling changed the selected gesture.');
  }
  console.log(
    travel > 0
      ? 'Tall live answer scrolled in both directions with the gesture still selected.'
      : 'The gesture guide fit in the viewport. Tall scrolling was not exercised.',
  );
}

interface CheckedGuide {
  key: string;
  frame: WebFrameMain | null;
}

export async function checkEarlierGesture(
  guest: WebContents,
  shell: WebContents,
  first: CheckedGuide,
  second: CheckedGuide,
): Promise<void> {
  if (first.key === second.key) throw new Error('The provider reused the first answer.');
  const matches = (guide: CheckedGuide, left: boolean): Promise<boolean> =>
    evalBool(
      guide.frame ?? shell,
      `(() => { ${gestureControls(guide.key)} return Boolean(right && left && ${left ? 'initial && !selected' : 'selected && !initial'}); })()`,
    );
  if (!(await matches(first, false)))
    throw new Error('The first guide lost its selection after the follow-up.');
  const left = `(() => { ${gestureControls(first.key)} return left; })()`;
  if (first.frame) await clickLiveWidget(guest, shell, first.frame, left);
  else await clickAt(shell, await controlPoint(shell, left));
  await stable(
    async () => ((await matches(first, true)) && (await matches(second, false))) || null,
    'Using the first guide did not leave the second guide selected.',
  );
}

export async function checkGesture(
  {
    shellContents: shell,
    dispatch,
    current,
  }: Pick<PrivateCheckContext, 'shellContents' | 'dispatch' | 'current'>,
  // ChatGPT can finish the text minutes before controls replace the placeholder.
  timeout = 210000,
  output?: GestureOutput,
): Promise<CheckedGuide> {
  const guest = current()?.contents;
  const { button, frame } = await locateButton(shell, timeout, false, guest);
  if (!button.initial || button.selected)
    throw new Error(
      `The generated widget did not start on Left edge. Initial control sample: ${JSON.stringify(button)}`,
    );
  if (frame && guest) {
    await clickLiveWidget(guest, shell, frame, `(() => { ${controls} return right; })()`);
  } else {
    await clickAt(shell, { x: button.x, y: button.y });
  }
  await stable(
    async () =>
      (await evalBool(
        frame ?? shell,
        `(() => { ${controls} return Boolean(right && selected && !initial); })()`,
      )) || null,
    'Clicking Right edge did not change the gesture status.',
    Math.min(timeout, 5000),
  );
  await dispatch('screen', { screen: 'home' });
  await stable(
    async () => (await evalBool(shell, `(() => { ${controls} return !visible(host); })()`)) || null,
    'The widget stayed visible on Home.',
  );
  await dispatch('screen', { screen: 'provider' });
  await checkGestureContrast(shell, output, guest);
  await checkGestureScroll(shell, frame);
  const key = current()?.resultKey;
  if (!key) throw new Error('The guide is no longer in the conversation.');
  return { key, frame };
}
