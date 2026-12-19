// Capture the composed chat window, including inline provider content, in an
// opt-in visual test. Candidates are retained for review alongside wheel and
// layout timestamps so normal scrolling and intentional control changes can
// be distinguished from a transient missing or displaced reply.
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { NativeImage, WebContents } from 'electron';
import { z } from 'zod';
import { evalSchema, evalVoid } from './eval-helpers.ts';

interface DarkBand {
  readonly top: number;
  readonly height: number;
}

interface FrameRecord {
  readonly time: number;
  readonly phase: string;
}

interface ReversalRecord {
  readonly at: number;
  readonly restoredAt: number;
  readonly phase: string;
  readonly difference: number;
  readonly residual: number;
}

const layoutSampleSchema = z.object({
  time: z.number(),
  state: z.tuple([z.number(), z.number(), z.boolean(), z.number(), z.number(), z.boolean()]),
});

const scrollGeometrySchema = z.object({
  position: z.number(),
  limit: z.number(),
  height: z.number(),
  x: z.number(),
  marginX: z.number(),
  y: z.number(),
});
type ScrollGeometry = z.infer<typeof scrollGeometrySchema>;

export interface ScrollResults {
  initial?: number;
  initialLimit?: number;
  final?: ScrollGeometry;
  readonly movements: {
    readonly phase: string;
    readonly from: number;
    readonly to: number;
    readonly limit: number;
  }[];
}

export interface CaptureMetrics {
  readonly frameCount: number;
  readonly phaseFrames: Record<string, number>;
  readonly darkBandFrames: number;
  readonly nativeVisible: boolean;
  readonly flatFrames: number;
  readonly reversibleChanges: number;
  readonly scroll: ScrollResults | undefined;
}

export interface MatrixCaptureController {
  mark(name: string): void;
  scroll(): Promise<ScrollResults>;
  finish(): Promise<CaptureMetrics>;
}

// The provider surface may span several previews, including one in an
// earlier reply while the latest is still loading. Check the outer bounds
// and make sure the gaps between sandboxes belong to the chat.
export const UNEXPECTED_PROVIDER_SCRIPT = `(() => {
  const views = [...document.querySelectorAll('webview')].filter(el =>
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  if (!views.length) return false;
  const view = views[0];
  const scroll = view.closest('.chat-scroll');
  if (views.length !== 1 || !scroll || !view.matches('.provider-surface[data-live-frame] webview[data-mounted=inline]:not([inert])')) return true;
  const box = view.getBoundingClientRect(), clip = scroll.getBoundingClientRect();
  const areas = [];
  for (const slot of scroll.querySelectorAll('.inline-result[data-projected]')) {
    const marker = slot.querySelector('.widget-content')?.shadowRoot?.querySelector('[data-live-frame]');
    if (!marker) continue;
    const column = slot.getBoundingClientRect(), area = marker.getBoundingClientRect();
    // The transcript keeps the old height while a replacement is checked.
    // A reservation outside the guest cannot expose the provider.
    if (area.top >= box.bottom || area.bottom <= box.top) continue;
    if (!area.height || area.top < column.top - 1 || area.bottom > column.bottom + 1 ||
        Math.abs(box.left - column.left) > 1 || Math.abs(box.width - column.width) > 1) return true;
    areas.push(area);
  }
  if (!box.width || !box.height || !areas.length || Math.abs(box.top - areas[0].top) > 1 ||
      Math.abs(box.bottom - areas.at(-1).bottom) > 1) return true;
  if (areas.length > 1 && getComputedStyle(view.parentElement).clipPath === 'none') return true;
  for (let i = 1; i < areas.length; i++) {
    const top = Math.max(clip.top, areas[i-1].bottom), bottom = Math.min(clip.bottom, areas[i].top);
    if (bottom - top > 2 && document.elementFromPoint(box.left + box.width / 2, (top + bottom) / 2) === view) return true;
  }
  return false;
})()`;

const TRACK_LAYOUT_SCRIPT = `(() => {
  const samples = [];
  let raf, previous;
  function measure() {
    const scroll = document.querySelector('.chat-scroll');
    const widget = scroll?.querySelector('.inline-result[data-live]');
    const rect = widget?.getBoundingClientRect();
    const state = [
      Math.round(scroll?.scrollTop || 0),
      scroll ? Math.max(0, scroll.scrollHeight - scroll.clientHeight) : 0,
      Boolean(widget?.hasAttribute('data-projected')),
      Math.round(rect?.y || 0),
      Math.round(rect?.height || 0),
      ${UNEXPECTED_PROVIDER_SCRIPT},
    ];
    if (!previous || state.some((n, i) => n !== previous[i])) samples.push({ time: Date.now(), state });
    previous = state;
    raf = requestAnimationFrame(measure);
  }
  measure();
  window.stopMatrixTracking = () => { cancelAnimationFrame(raf); delete window.stopMatrixTracking; return samples; };
})()`;

const SCROLL_GEOMETRY_SCRIPT = `(() => {
  const scroll = document.querySelector('.chat-scroll'), box = scroll?.getBoundingClientRect();
  if (!box?.height) throw new Error('The chat is not visible.');
  return {
    position: scroll.scrollTop,
    limit: Math.max(0, scroll.scrollHeight - scroll.clientHeight),
    height: scroll.clientHeight,
    x: Math.round(box.left + box.width * 0.5),
    marginX: Math.round(box.left + box.width * 0.12),
    y: Math.round(box.top + box.height * 0.64),
  };
})()`;

function inspectPixels(image: NativeImage): {
  bands: DarkBand[];
  signature: Uint8Array;
  flat: boolean;
} {
  const { width, height } = image.getSize();
  const pixels = image.toBitmap({ scaleFactor: 1 });
  if (pixels.length !== width * height * 4) throw new Error('Unexpected captured image scale.');
  const left = Math.round(width * 0.31);
  const right = Math.round(width * 0.69);
  const top = Math.round(height * 0.08);
  const bottom = Math.round(height * 0.88);
  const bands: DarkBand[] = [];
  let start: number | null = null;
  for (let y = top; y <= bottom; y += 2) {
    let dark = y < bottom - 1;
    for (let x = left; dark && x < right; x += 5) {
      const i = (y * width + x) * 4;
      const b = pixels[i] ?? 0;
      const g = pixels[i + 1] ?? 0;
      const r = pixels[i + 2] ?? 0;
      if (Math.max(b, g, r) > 23) dark = false;
    }
    if (dark && start === null) start = y;
    if (!dark && start !== null) {
      if (y - start >= 10) bands.push({ top: start, height: y - start });
      start = null;
    }
  }
  const signature = new Uint8Array(48 * 32 * 3);
  let n = 0;
  let min = 255;
  let max = 0;
  for (let row = 0; row < 32; row++) {
    const y = Math.floor(top + ((bottom - top) * (row + 0.5)) / 32);
    for (let column = 0; column < 48; column++) {
      const x = Math.floor(left + ((right - left) * (column + 0.5)) / 48);
      const i = (y * width + x) * 4;
      const c0 = pixels[i] ?? 0;
      const c1 = pixels[i + 1] ?? 0;
      const c2 = pixels[i + 2] ?? 0;
      signature[n++] = c0;
      signature[n++] = c1;
      signature[n++] = c2;
      const luma = (54 * c2 + 183 * c1 + 19 * c0) / 256;
      min = Math.min(min, luma);
      max = Math.max(max, luma);
    }
  }
  return { bands, signature, flat: max - min < 3 };
}

function distance(a: Uint8Array, b: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  return sum / a.length;
}

function findReversals(
  frames: readonly FrameRecord[],
  signatures: readonly Uint8Array[],
): ReversalRecord[] {
  const result: ReversalRecord[] = [];
  for (let at = 1; at + 1 < frames.length; at++) {
    const previous = at - 1;
    const prevFrame = frames[previous];
    const curFrame = frames[at];
    const prevSig = signatures[previous];
    const curSig = signatures[at];
    if (!prevFrame || !curFrame || !prevSig || !curSig || prevFrame.phase !== curFrame.phase) {
      continue;
    }
    const phase = curFrame.phase;
    const jump = distance(prevSig, curSig);
    if (jump < 2.5) continue;
    for (let i = at + 1; i < Math.min(at + 16, frames.length); i++) {
      const nextFrame = frames[i];
      const nextSig = signatures[i];
      if (
        !nextFrame ||
        !nextSig ||
        nextFrame.phase !== phase ||
        nextFrame.time - curFrame.time > 1500
      ) {
        break;
      }
      const restored = distance(prevSig, nextSig);
      if (restored < jump * 0.25) {
        result.push({
          at,
          restoredAt: i,
          phase,
          difference: Number(jump.toFixed(2)),
          residual: Number(restored.toFixed(2)),
        });
        break;
      }
    }
  }
  return result;
}

export async function startCapture(
  shellContents: WebContents,
  dir: string,
): Promise<MatrixCaptureController> {
  await mkdir(dir, { recursive: true });
  if ((await readdir(dir)).some(name => /^\d{6}\.jpg$|^frames\.json$/.test(name))) {
    throw new Error('This capture directory already contains a recording.');
  }
  const frames: FrameRecord[] = [];
  const signatures: Uint8Array[] = [];
  const darkBands: { index: number; phase: string; bands: DarkBand[] }[] = [];
  const flatFrames: number[] = [];
  const events: unknown[] = [];
  const writes = new Set<Promise<void>>();
  let phase = 'ready';
  let failure: unknown = null;
  let finishing: Promise<CaptureMetrics> | null = null;
  let scrollResults: ScrollResults | undefined;

  await evalVoid(shellContents, TRACK_LAYOUT_SCRIPT);
  try {
    shellContents.beginFrameSubscription(false, image => {
      if (failure) return;
      try {
        const index = frames.length;
        const resized = image.resize({ width: 880 });
        const { bands, signature, flat } = inspectPixels(resized);
        frames.push({ time: Date.now(), phase });
        signatures.push(signature);
        if (bands.length) darkBands.push({ index, phase, bands });
        if (flat) flatFrames.push(index);
        const filename = `${String(index).padStart(6, '0')}.jpg`;
        const writing = writeFile(path.join(dir, filename), resized.toJPEG(82))
          .catch((err: unknown) => {
            failure = err;
          })
          .finally(() => {
            writes.delete(writing);
          });
        writes.add(writing);
      } catch (err: unknown) {
        failure = err;
      }
    });
  } catch (err: unknown) {
    await evalVoid(shellContents, 'window.stopMatrixTracking?.()').catch(() => undefined);
    throw err;
  }

  function mark(name: string): void {
    phase = name;
    events.push({ time: Date.now(), phase });
  }

  const geometry = (): Promise<ScrollGeometry> =>
    evalSchema(shellContents, SCROLL_GEOMETRY_SCRIPT, scrollGeometrySchema);

  async function scroll(): Promise<ScrollResults> {
    if (finishing) throw new Error('The recording has ended.');
    const debuggerClient = shellContents.debugger;
    const alreadyAttached = debuggerClient.isAttached();
    if (!alreadyAttached) debuggerClient.attach();
    const movements: ScrollResults['movements'] = [];
    const results: ScrollResults = { movements };
    scrollResults = results;

    async function wheel(delta: number, g: ScrollGeometry, margin = false): Promise<void> {
      await debuggerClient.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: margin ? g.marginX : g.x,
        y: g.y,
        deltaX: 0,
        deltaY: delta,
      });
      await delay(20);
    }

    async function reach(direction: -1 | 1, name: string, margin: boolean): Promise<void> {
      mark(name);
      const before = await geometry();
      let g = before;
      let stalled = 0;
      const deadline = Date.now() + 90000;
      while ((direction < 0 ? g.position : g.limit - g.position) > 1) {
        const prior = g.position;
        const step = Math.max(72, Math.min(420, g.height * 0.53));
        await wheel(direction * step, g, margin);
        g = await geometry();
        stalled = Math.abs(g.position - prior) < 0.5 ? stalled + 1 : 0;
        if (stalled > 15 || Date.now() > deadline) {
          throw new Error(
            `${name} did not reach the transcript edge (${String(g.position)} of ${String(g.limit)}).`,
          );
        }
      }
      await delay(140);
      const end = await geometry();
      movements.push({ phase: name, from: before.position, to: end.position, limit: end.limit });
      if ((direction < 0 ? end.position : end.limit - end.position) > 2) {
        throw new Error(`${name} moved off the transcript edge.`);
      }
    }

    try {
      const initial = await geometry();
      results.initial = initial.position;
      results.initialLimit = initial.limit;
      await reach(-1, 'scroll to top', true);
      await reach(1, 'scroll to bottom', false);
      mark('scroll reversals');
      // Vary wheel distances and let them decay, then reverse mid-gesture.
      for (const sign of [-1, 1, -1] as const) {
        const g = await geometry();
        for (const amount of [15, 52, 115, 180, 121, 74, 42, 25, 14, 7, 3.5, 1.5]) {
          await wheel(sign * amount, g);
        }
        movements.push({
          phase,
          from: g.position,
          to: (await geometry()).position,
          limit: g.limit,
        });
      }
      await reach(-1, 'scroll back to top', false);
      await reach(1, 'scroll to final section', true);
      mark('settled at end');
      await delay(350);
      results.final = await geometry();
      if (results.final.limit - results.final.position > 2) {
        throw new Error('Reading position changed after reaching the end.');
      }
      return results;
    } finally {
      if (!alreadyAttached && debuggerClient.isAttached()) debuggerClient.detach();
    }
  }

  async function stop(): Promise<CaptureMetrics> {
    let layout: z.infer<typeof layoutSampleSchema>[] = [];
    if (!shellContents.isDestroyed()) {
      shellContents.endFrameSubscription();
      layout = await evalSchema(
        shellContents,
        'window.stopMatrixTracking?.() || []',
        z.array(layoutSampleSchema),
      ).catch(() => []);
    }
    await Promise.all([...writes]);
    const phaseFrames: Record<string, number> = {};
    for (const frame of frames) phaseFrames[frame.phase] = (phaseFrames[frame.phase] ?? 0) + 1;
    const reversibleChanges = findReversals(frames, signatures);
    const metrics: CaptureMetrics = {
      frameCount: frames.length,
      phaseFrames,
      darkBandFrames: darkBands.length,
      nativeVisible: layout.some(sample => sample.state[5]),
      flatFrames: flatFrames.length,
      reversibleChanges: reversibleChanges.length,
      scroll: scrollResults,
    };
    events.push({
      layout,
      layoutFields: [
        'scrollTop',
        'scrollLimit',
        'projected',
        'widgetTop',
        'widgetHeight',
        'unexpectedProviderVisible',
      ],
    });
    await writeFile(
      path.join(dir, 'frames.json'),
      JSON.stringify({ frames, events, darkBands, flatFrames, reversibleChanges, metrics }),
    );
    if (failure) {
      throw failure instanceof Error ? failure : new Error(JSON.stringify(failure));
    }
    if (!frames.length) throw new Error('The window did not produce any composed frames.');
    return metrics;
  }

  return {
    mark,
    scroll,
    finish() {
      finishing ??= stop();
      return finishing;
    },
  };
}
