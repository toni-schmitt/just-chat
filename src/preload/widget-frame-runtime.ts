import { themeAnswer } from './provider-theme.ts';
import {
  activateWidgetControl,
  collectWidget,
  containsWidgetControl,
  createWidgetIdRegistry,
  serializeWidgetLayout,
  watchWidgetImages,
  type WidgetControlHandle,
} from './widget-layout.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// Runs without Electron APIs inside the generated preview. The only
// messages accepted are from its parent and refer to this one rendering.
export function installFrameLayout(token: string): boolean {
  const sheetText = __JC_FRAME_STYLES__;
  const scope = window;
  const ids = createWidgetIdRegistry();
  let controls: Map<number, WidgetControlHandle> | null = null;
  let last = '';
  let observer: MutationObserver | null = null;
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
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(sheetText);
  const scheme = window.matchMedia('(prefers-color-scheme: dark)');
  const onScheme = (): void => {
    last = '';
    schedule();
  };
  scheme.addEventListener('change', onScheme);

  function receive(event: MessageEvent): void {
    const data: unknown = event.data;
    if (event.source !== parent || !isRecord(data) || data['jcWidget'] !== token) return;
    if (data['refresh']) {
      last = '';
      report();
      return;
    }
    if (data['stop']) {
      stopped = true;
      scheme.removeEventListener('change', onScheme);
      scope.removeEventListener('message', receive);
      if (timer) clearTimeout(timer);
      observer?.disconnect();
      size?.disconnect();
      untheme?.();
      document.documentElement.removeAttribute('data-jc-frame');
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet);
      return;
    }
    const controlId = data['control'];
    const handle = typeof controlId === 'number' ? controls?.get(controlId) : undefined;
    if (
      handle &&
      'nodeType' in handle &&
      containsWidgetControl(document.body, handle) &&
      !handle.matches(':disabled,[aria-disabled=true]')
    ) {
      activateWidgetControl(handle, data['value']);
      schedule();
    }
  }

  if (!document.body.isConnected) return false;
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  document.documentElement.dataset['jcFrame'] = '';
  untheme = themeAnswer(document.body, sheetText, new WeakMap());
  scope.addEventListener('message', receive);
  observer = new MutationObserver(schedule);
  ids.watchShadow = root => {
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
  };
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  size = new ResizeObserver(schedule);
  size.observe(document.body);
  report();
  return true;
}
