import { themeWidgetDocument } from './provider-theme.ts';
import {
  activateWidgetControl,
  collectWidget,
  containsWidgetControl,
  createWidgetIdRegistry,
  serializeWidgetLayout,
  watchWidgetImages,
  watchWidgetLayout,
  type WidgetControlHandle,
} from './widget-layout.ts';
import { listenForWidget } from './widget-messages.ts';

// Runs without Electron APIs inside the generated preview. The only
// messages accepted are from its parent and refer to this one rendering.
export function installFrameLayout(token: string): boolean {
  if (!document.body.isConnected) return false;
  const ids = createWidgetIdRegistry();
  let controls: Map<number, WidgetControlHandle> | null = null;
  let last = '';
  const observer = watchWidgetLayout(schedule);
  let size: ResizeObserver | null = null;
  let untheme: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let nextReportAt = 0;
  let stopped = false;

  const send = (data: Record<string, unknown>): void => {
    parent.postMessage({ jcWidget: token, ...data }, '*');
  };
  const active = (): boolean => document.body.isConnected;

  function report(): void {
    if (timer) clearTimeout(timer);
    timer = null;
    if (stopped || !active()) return;
    const started = performance.now();
    const result = collectWidget(document.body, ids);
    nextReportAt =
      performance.now() + Math.min(350, Math.max(100, (performance.now() - started) * 5));
    if (result?.pending) return;
    const serial = serializeWidgetLayout(result?.layout);
    controls = serial && result ? result.controls : null;
    if (!serial) {
      if (last !== 'unavailable') send({ unavailable: true });
      last = 'unavailable';
      return;
    }
    if (serial === last) return;
    last = serial;
    send({ layout: serial, height: Math.ceil(document.body.getBoundingClientRect().height) });
  }

  function schedule(): void {
    if (!stopped && !timer) {
      timer = setTimeout(report, Math.max(32, nextReportAt - performance.now()));
    }
  }

  ids.watchImage = watchWidgetImages(schedule);
  const scheme = window.matchMedia('(prefers-color-scheme: dark)');
  const onScheme = (): void => {
    last = '';
    schedule();
  };
  listenForWidget(token, {
    start() {
      untheme = themeWidgetDocument(false);
      scheme.addEventListener('change', onScheme);
      ids.watchShadow = observer.observe;
      observer.observe(document.body);
      size = new ResizeObserver(schedule);
      size.observe(document.body);
      report();
    },
    stop() {
      stopped = true;
      scheme.removeEventListener('change', onScheme);
      if (timer) clearTimeout(timer);
      observer.disconnect();
      size?.disconnect();
      untheme?.();
    },
    control(id, value) {
      const handle = controls?.get(id);
      if (
        handle &&
        'nodeType' in handle &&
        containsWidgetControl(document.body, handle) &&
        !handle.matches(':disabled,[aria-disabled=true]')
      ) {
        activateWidgetControl(handle, value);
        if (timer) clearTimeout(timer);
        timer = setTimeout(report, 0);
      }
    },
  });
  return true;
}
