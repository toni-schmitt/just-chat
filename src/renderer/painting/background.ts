import type { Scene } from './art.ts';
import { paintingURL } from '../landscape-art.ts';
import type { Frame, Start } from './worker.ts';

const openSpace = [
  'body',
  '#workspace',
  '.launcher',
  '.launcher-list',
  '.settings-layout',
  '#chat-workspace',
  '.unified-chat',
  '.chat-scroll',
  '.chat-bottom',
  '.chat-thread',
  '.chat-empty',
].join(',');

async function image(scene: Scene, theme: 'sunrise' | 'dusk', signal: AbortSignal) {
  const img = new Image();
  const cancel = () => {
    img.removeAttribute('src');
  };
  signal.addEventListener('abort', cancel, { once: true });
  img.src = paintingURL(scene, theme);
  try {
    await img.decode();
    signal.throwIfAborted();
    return await createImageBitmap(img);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

// One lifetime per landscape. Theme, motion and screen changes reuse it.
function mount(scene: Scene, fps: number) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const canvas = document.createElement('canvas');
  canvas.className = 'painting';
  canvas.width = 1536;
  canvas.height = 1024;
  canvas.setAttribute('aria-hidden', 'true');
  let worker: Worker | undefined;
  let ready = false;
  let frame = 0;
  let last = 0;
  let due = 0;
  let paused = false;
  let brush: Frame['brush'] = null;
  let tap: Frame['tap'] = null;
  let stamp = 0;
  let bounds: DOMRect | undefined;
  let press: { x: number; y: number } | undefined;

  function stop() {
    if (signal.aborted) return;
    lifetime.abort();
    cancelAnimationFrame(frame);
    worker?.terminate();
    canvas.remove();
  }
  function clear() {
    brush = null;
    press = undefined;
    tap = null;
  }
  function wake() {
    if (!fps || !ready || document.hidden || signal.aborted || frame) return;
    const needsPaint = canvas.dataset['theme'] !== (dark.matches ? 'dusk' : 'sunrise');
    if (!paused || needsPaint) frame = requestAnimationFrame(tick);
  }
  function tick(now: number) {
    frame = 0;
    if (document.hidden || !worker) return;
    const elapsed = last ? now - last : 0;
    if (now + 1 < due) {
      wake();
      return;
    }
    ready = false;
    // Keep the cadence on displays whose refresh rate is not a multiple of
    // the scene rate. Never enqueue catch-up frames after a long stall.
    const interval = fps ? 1000 / fps : 0;
    due = (due && now - due < interval ? due : now) + interval;
    worker.postMessage({
      seconds: fps && !paused ? Math.min(elapsed / 1000, 0.09) : 0,
      dark: dark.matches,
      brush,
      tap,
    } satisfies Frame);
    if (brush) brush.vx = 0;
    tap = null;
    last = now;
  }
  function refresh() {
    last = 0;
    due = 0;
    cancelAnimationFrame(frame);
    frame = 0;
    clear();
    wake();
  }
  function pointer(event: PointerEvent) {
    if (
      !fps ||
      paused ||
      !canvas.isConnected ||
      !event.isPrimary ||
      !(event.target instanceof Element) ||
      !event.target.matches(openSpace)
    )
      return;
    const box = (bounds ??= canvas.getBoundingClientRect());
    if (!box.width || !box.height) return;
    return {
      x: ((event.clientX - box.left) * canvas.width) / box.width,
      y: ((event.clientY - box.top) * canvas.height) / box.height,
    };
  }
  document.addEventListener(
    'pointermove',
    event => {
      const point = pointer(event);
      if (!point) {
        brush = null;
        press = undefined;
        return;
      }
      if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8)
        press = undefined;
      const speed = brush ? ((point.x - brush.x) * 1000) / Math.max(8, event.timeStamp - stamp) : 0;
      stamp = event.timeStamp;
      brush = { ...point, vx: Math.min(1100, Math.max(-1100, speed)) };
    },
    { signal },
  );
  document.addEventListener(
    'pointerdown',
    event => {
      press =
        event.button === 0 && pointer(event) ? { x: event.clientX, y: event.clientY } : undefined;
    },
    { signal },
  );
  document.addEventListener(
    'pointerup',
    event => {
      if (
        press &&
        event.button === 0 &&
        Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 8
      )
        tap = pointer(event) ?? null;
      press = undefined;
    },
    { signal },
  );
  document.addEventListener('pointerleave', clear, { signal });
  document.addEventListener('pointercancel', clear, { signal });
  document.addEventListener('visibilitychange', refresh, { signal });
  window.addEventListener(
    'resize',
    () => {
      bounds = undefined;
      clear();
    },
    { signal },
  );
  window.addEventListener(
    'blur',
    () => {
      paused = true;
      refresh();
    },
    { signal },
  );
  window.addEventListener(
    'focus',
    () => {
      paused = false;
      refresh();
    },
    { signal },
  );
  dark.addEventListener('change', refresh, { signal });

  async function load() {
    const [day, night] = await Promise.allSettled([
      image(scene, 'sunrise', signal),
      image(scene, 'dusk', signal),
    ]);
    if (signal.aborted || day.status === 'rejected' || night.status === 'rejected') {
      if (day.status === 'fulfilled') day.value.close();
      if (night.status === 'fulfilled') night.value.close();
      stop();
      return;
    }
    const dayImg = day.value;
    const nightImg = night.value;
    const output = canvas.transferControlToOffscreen();
    worker = new Worker(new URL('./painting/worker.js', import.meta.url), { type: 'module' });
    worker.addEventListener(
      'message',
      (event: MessageEvent<unknown>) => {
        if (event.data === 'sunrise' || event.data === 'dusk') {
          if (canvas.dataset['theme'] !== event.data) canvas.dataset['theme'] = event.data;
          if (!canvas.isConnected) document.body.prepend(canvas);
        }
        ready = true;
        wake();
      },
      { signal },
    );
    worker.addEventListener('error', stop, { signal });
    worker.postMessage({ scene, dayImg, nightImg, output } satisfies Start, [
      dayImg,
      nightImg,
      output,
    ]);
  }
  // The static CSS painting is also the fallback if a bitmap or worker fails.
  // Coalesce a burst of keyboard or pointer selections before decoding both
  // full-size bitmaps. The CSS image is available immediately.
  const start = requestAnimationFrame(() => {
    void load().catch(stop);
  });
  signal.addEventListener(
    'abort',
    () => {
      cancelAnimationFrame(start);
    },
    { once: true },
  );
  return {
    scene,
    stop,
    get painted() {
      return canvas.isConnected;
    },
    setRate(rate: number) {
      if (fps === rate) return;
      fps = rate;
      refresh();
    },
  };
}

export function paintingBackground() {
  let current: ReturnType<typeof mount> | undefined;
  return (scene: Scene | undefined, fps: number) => {
    // Keep an existing pose when covered. If the scene has not drawn yet,
    // cancel its pending decodes and worker setup until it is visible again.
    if (current && scene === current.scene && (fps || current.painted)) {
      current.setRate(fps);
      return;
    }
    current?.stop();
    current = scene && fps ? mount(scene, fps) : undefined;
  };
}
