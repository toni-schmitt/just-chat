interface WidgetHandlers {
  start(): void;
  stop(): void;
  focus?(): void;
  control?(id: number, value: unknown): void;
  child?(source: MessageEventSource | null, message: Record<string, unknown>): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// Installation can finish after the answer was closed or the iframe replaced.
// Only start measuring or changing styles when the verified parent confirms
// the binding. Unclaimed installations remove their sole listener.
export function listenForWidget(token: string, handlers: WidgetHandlers): void {
  let active = false;
  const pending = setTimeout(disconnect, 5000);
  function disconnect(): void {
    clearTimeout(pending);
    window.removeEventListener('message', receive);
    if (active) handlers.stop();
  }
  function receive(event: MessageEvent): void {
    const data: unknown = event.data;
    if (!isRecord(data) || data['jcWidget'] !== token) return;
    if (event.source !== parent) {
      if (active) handlers.child?.(event.source, data);
    } else if (data['stop'] === true) {
      disconnect();
    } else if (!active && data['refresh'] === true) {
      clearTimeout(pending);
      active = true;
      handlers.start();
    } else if (active && data['focus'] === true) {
      handlers.focus?.();
    } else if (
      active &&
      typeof data['control'] === 'number' &&
      Number.isSafeInteger(data['control'])
    ) {
      handlers.control?.(data['control'], data['value']);
    }
  }
  window.addEventListener('message', receive);
}
