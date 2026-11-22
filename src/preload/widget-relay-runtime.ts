// ChatGPT's generated HTTPS document can itself be a wrapper around one
// opaque HTML document. Relay only the layout and control messages belonging
// to that single preview. The private provider page stays in its own origin.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function installRelay(token: string): boolean {
  const frame = document.body.querySelector('iframe');
  if (!frame || document.querySelectorAll('iframe').length !== 1) return false;
  const notify = (): void => {
    parent.postMessage({ jcWidget: token, rebind: true }, '*');
  };
  function receive(event: MessageEvent): void {
    const m: unknown = event.data;
    if (!isRecord(m) || m['jcWidget'] !== token) return;
    if (event.source === parent) {
      if (m['stop']) {
        frame?.contentWindow?.postMessage({ jcWidget: token, stop: true }, '*');
        removeEventListener('message', receive);
        frame?.removeEventListener('load', notify);
        mutations.disconnect();
      } else if (m['refresh'] || Number.isSafeInteger(m['control'])) {
        frame?.contentWindow?.postMessage(
          {
            jcWidget: token,
            control: m['control'],
            value: m['value'],
            refresh: m['refresh'] === true,
          },
          '*',
        );
      }
    } else if (
      frame?.isConnected &&
      event.source === frame.contentWindow &&
      (m['unavailable'] === true ||
        (typeof m['layout'] === 'string' && m['layout'].length <= 1600000))
    ) {
      parent.postMessage(
        { jcWidget: token, layout: m['layout'], unavailable: m['unavailable'] === true },
        '*',
      );
    }
  }
  const mutations = new MutationObserver(() => {
    if (!frame.isConnected) notify();
  });
  mutations.observe(document.body, { childList: true, subtree: true });
  addEventListener('message', receive);
  frame.addEventListener('load', notify);
  return true;
}
