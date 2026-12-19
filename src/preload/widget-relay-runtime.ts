import { listenForWidget } from './widget-messages.ts';
import { enterWidgetDocument } from './widget-focus.ts';

// ChatGPT's generated HTTPS document can itself be a wrapper around one
// opaque HTML document. Relay only the messages belonging to that single
// preview. The private provider page stays in its own origin.
export function installRelay(token: string, live: boolean): boolean {
  const frame = document.body.querySelector('iframe');
  if (!frame || document.querySelectorAll('iframe').length !== 1) return false;
  const sheet = new CSSStyleSheet();
  const notify = (): void => {
    parent.postMessage({ jcWidget: token, rebind: true }, '*');
  };
  const mutations = new MutationObserver(() => {
    if (!frame.isConnected) notify();
  });
  listenForWidget(token, {
    start() {
      if (!frame.isConnected) {
        notify();
        return;
      }
      // Both rendering paths measure the sole document at the wrapper's
      // width. Otherwise the browser defaults to a 300px inner viewport.
      sheet.replaceSync(`html,body{margin:0!important;overflow:clip!important}
        iframe{display:block!important;position:fixed!important;inset:0!important;
          width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;
          margin:0!important;padding:0!important;border:0!important}`);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      mutations.observe(document.body, { childList: true, subtree: true });
      frame.addEventListener('load', notify);
      if (live) window.addEventListener('focus', enterWidgetDocument);
      frame.contentWindow?.postMessage({ jcWidget: token, refresh: true }, '*');
    },
    stop() {
      frame.contentWindow?.postMessage({ jcWidget: token, stop: true }, '*');
      frame.removeEventListener('load', notify);
      window.removeEventListener('focus', enterWidgetDocument);
      mutations.disconnect();
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet);
    },
    focus() {
      if (!live || !frame.isConnected || !document.hasFocus() || document.activeElement === frame)
        return;
      frame.contentWindow?.focus();
      frame.contentWindow?.postMessage({ jcWidget: token, focus: true }, '*');
    },
    control(id, value) {
      if (!live) frame.contentWindow?.postMessage({ jcWidget: token, control: id, value }, '*');
    },
    child(source, message) {
      if (!frame.isConnected || source !== frame.contentWindow) return;
      if (message['rebind'] === true) {
        notify();
        return;
      }
      if (live) {
        const height = message['liveFrameHeight'];
        if (Number.isSafeInteger(height)) {
          parent.postMessage({ jcWidget: token, liveFrameHeight: height }, '*');
        }
        return;
      }
      const layout = message['layout'];
      const unavailable = message['unavailable'] === true;
      if (unavailable || (typeof layout === 'string' && layout.length <= 1600000)) {
        parent.postMessage({ jcWidget: token, layout, unavailable }, '*');
      }
    },
  });
  return true;
}
