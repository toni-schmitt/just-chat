import { randomUUID } from 'node:crypto';
import type { IpcMain, IpcMainEvent, WebFrameMain } from 'electron';
import { type ProviderId } from '../shared/ids.ts';
import {
  IPC_CHANNELS,
  providerFrameConfirmArgsSchema,
  providerFrameRequestArgsSchema,
} from '../shared/ipc.ts';
import { isWidgetDocument } from '../shared/widget-frames.ts';

export interface ActiveWidgetChat {
  readonly verified: boolean;
  readonly resultKey: string;
  readonly record: { readonly provider: ProviderId };
}

interface ProbeRequest {
  readonly slot: string;
  readonly key: string;
  readonly frame: WebFrameMain;
  readonly chat: ActiveWidgetChat;
  readonly url: string;
  readonly document: string;
}

const FRAME_KIND_SCRIPT = `(() => {
  const body = document.body;
  if (!body) return '';
  const nodes = [...body.children].filter(n => !['script', 'style', 'link'].includes(n.localName));
  if (
    document.querySelectorAll('iframe').length === 1 &&
    ((nodes.length === 1 && nodes[0].localName === 'iframe') || !body.innerText.trim())
  ) {
    return 'wrapper';
  }
  return nodes.length || body.innerText.trim() ? 'direct' : '';
})()`;

async function installInPreview(
  request: ProbeRequest,
  token: string,
  runtimeScript: string,
  relayScript: string,
  valid: () => boolean,
): Promise<boolean> {
  const outer = request.frame;
  // The dedicated sandbox hosts either the artwork or a single inner document.
  // Wait for that distinction before installing any listeners or reading layout.
  for (let tick = 0; tick < 20 && valid(); tick++) {
    const rawKind: unknown = await outer.executeJavaScript(FRAME_KIND_SCRIPT).catch(() => '');
    const kind = typeof rawKind === 'string' ? rawKind : '';
    if (!valid()) return false;
    if (kind === 'wrapper') {
      const frames = outer.frames;
      const inner = frames.length === 1 ? frames[0] : undefined;
      if (
        inner &&
        !inner.detached &&
        inner.parent === outer &&
        (/^(?:about:(?:blank|srcdoc)$|data:text\/html[;,]|blob:null\/)/i.test(inner.url) ||
          (inner.url.startsWith('blob:') &&
            new URL(inner.url).origin === new URL(outer.url).origin))
      ) {
        const innerURL = inner.url;
        const documentToken = inner.frameToken;
        const relayed: unknown = await outer
          .executeJavaScript(`${relayScript}(${JSON.stringify(token)})`)
          .catch(() => false);
        if (relayed !== true) return false;
        const isDetached = (frame: WebFrameMain): boolean => frame.detached;
        if (
          !valid() ||
          isDetached(inner) ||
          inner.parent !== outer ||
          inner.url !== innerURL ||
          inner.frameToken !== documentToken
        ) {
          return false;
        }
        const installed: unknown = await inner
          .executeJavaScript(`${runtimeScript}(${JSON.stringify(token)})`)
          .catch(() => false);
        return installed === true;
      }
    } else if (kind === 'direct') {
      const installed: unknown = await outer
        .executeJavaScript(`${runtimeScript}(${JSON.stringify(token)})`)
        .catch(() => false);
      return installed === true;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return false;
}

// Each probe carries no page contents. Bind the generated runtime only after
// the top preload matches the sending WindowProxy to the iframe in its answer.
export function registerWidgetFrames(
  ipc: IpcMain,
  trusted: (event: IpcMainEvent) => boolean,
  active: () => ActiveWidgetChat | null,
  runtimeScript: string,
  relayScript: string,
): void {
  const probes = new Map<string, ProbeRequest>();

  ipc.on(
    IPC_CHANNELS.providerFrameRequest,
    (
      event,
      rawKey: unknown,
      rawSlot: unknown,
      rawUrl: unknown,
      rawFrameToken: unknown,
      rawTitle: unknown,
    ) => {
      const chat = active();
      if (!trusted(event) || !chat?.verified) return;
      const parsed = providerFrameRequestArgsSchema.safeParse([
        rawKey,
        rawSlot,
        rawUrl,
        rawFrameToken,
        rawTitle,
      ]);
      if (!parsed.success) return;
      const [key, slot, url, frameToken, title] = parsed.data;
      if (key !== chat.resultKey || !isWidgetDocument(url, chat.record.provider, title)) return;
      const top = event.senderFrame;
      if (!top) return;
      const matches = top.frames.filter(
        frame =>
          !frame.detached &&
          (!frameToken || frame.frameToken === frameToken) &&
          isWidgetDocument(frame.url, chat.record.provider, title) &&
          (url.startsWith('data:')
            ? frame.url.startsWith('data:text/html')
            : url.startsWith('https:')
              ? new URL(frame.url).origin === new URL(url).origin
              : frame.url === url),
      );
      if (matches.length !== 1) return;
      for (const frame of matches) {
        const nonce = randomUUID();
        probes.set(nonce, {
          slot,
          key,
          frame,
          chat,
          url: frame.url,
          document: frame.frameToken,
        });
        setTimeout(() => probes.delete(nonce), 5000).unref();
        void frame
          .executeJavaScript(`parent.postMessage(${JSON.stringify({ jcProbe: nonce, slot })}, "*")`)
          .catch(() => undefined);
      }
    },
  );

  ipc.on(
    IPC_CHANNELS.providerFrameConfirm,
    (event, rawKey: unknown, rawSlot: unknown, rawNonce: unknown) => {
      const parsed = providerFrameConfirmArgsSchema.safeParse([rawKey, rawSlot, rawNonce]);
      if (!parsed.success) return;
      const [key, slot, nonce] = parsed.data;
      const request = probes.get(nonce);
      if (
        !request ||
        !trusted(event) ||
        request.chat !== active() ||
        !request.chat.verified ||
        request.slot !== slot ||
        request.chat.resultKey !== key ||
        request.key !== key ||
        request.frame.detached ||
        request.url !== request.frame.url ||
        request.frame.frameToken !== request.document ||
        request.frame.parent !== event.senderFrame
      ) {
        return;
      }
      probes.delete(nonce);
      const token = randomUUID();
      event.sender.send(IPC_CHANNELS.providerFrameBound, { slot, key, token });
      const valid = (): boolean =>
        active() === request.chat &&
        request.chat.verified &&
        request.chat.resultKey === key &&
        !request.frame.detached &&
        request.frame.frameToken === request.document &&
        request.frame.url === request.url;
      void installInPreview(request, token, runtimeScript, relayScript, valid)
        .catch(() => false)
        .then(installed => {
          if (!installed && active() === request.chat && !event.sender.isDestroyed()) {
            event.sender.send(IPC_CHANNELS.providerFrameFailed, { slot, key, token });
          }
        });
    },
  );
}
