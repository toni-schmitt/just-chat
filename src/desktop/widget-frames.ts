import { randomUUID } from 'node:crypto';
import type { IpcMain, IpcMainEvent, WebFrameMain } from 'electron';
import { CHATGPT_ID, type ProviderId } from '../shared/ids.ts';
import {
  IPC_CHANNELS,
  providerFrameConfirmArgsSchema,
  providerFrameRequestArgsSchema,
} from '../shared/ipc.ts';
import {
  isInnerWidgetDocument,
  isWidgetDocument,
  matchesWidgetSource,
} from '../shared/widget-frames.ts';
import { MAX_LIVE_FRAME_HEIGHT } from '../shared/widget-constants.ts';

interface WidgetScripts {
  readonly layout: string;
  readonly size: string;
  readonly relay: string;
}

export interface ActiveWidgetChat {
  readonly verified: boolean;
  readonly resultKey: string;
  readonly panelVersion: number;
  readonly record: { readonly provider: ProviderId };
}

interface ProbeRequest {
  readonly slot: string;
  readonly key: string;
  readonly frame: WebFrameMain;
  readonly wrapper?: { readonly frame: WebFrameMain; readonly document: string };
  readonly chat: ActiveWidgetChat;
  readonly source: string;
  readonly url: string;
  readonly document: string;
  readonly live: boolean;
  readonly title: string;
  readonly version: number;
}

// Frame tree IDs, unlike document tokens, survive navigation. Keep the same
// address checks in force while the inline document can receive real input.
interface VisiblePreview {
  // Guard navigation during installation. Only a completed installation
  // may keep a preview alive or resize it after another reply is selected.
  version?: number;
  slot: string;
  frameId: number;
  wrapperId?: number;
  source: string;
  title: string;
}

const visiblePreviews = new WeakMap<ActiveWidgetChat, Map<string, VisiblePreview>>();

export function clearWidgetFrames(chat: ActiveWidgetChat): void {
  visiblePreviews.delete(chat);
}

export function widgetFrameBinding(
  chat: ActiveWidgetChat,
  key: string,
): Readonly<VisiblePreview> | undefined {
  return visiblePreviews.get(chat)?.get(key);
}

export function releaseWidgetFrame(chat: ActiveWidgetChat, key: string): number | undefined {
  const version = widgetFrameBinding(chat, key)?.version;
  visiblePreviews.get(chat)?.delete(key);
  return version;
}

export function allowsWidgetNavigation(
  chat: ActiveWidgetChat,
  frame: WebFrameMain | null,
  url: string,
): boolean {
  const previews = visiblePreviews.get(chat);
  if (!previews?.size || !frame) return true;
  // A nested drawing may itself contain frames. Only the checked sandbox
  // can host them, even when it sits inside a blank provider container.
  for (let ancestor: WebFrameMain | null = frame; ancestor; ancestor = ancestor.parent) {
    for (const preview of previews.values()) {
      if (ancestor.frameTreeNodeId === preview.frameId) {
        return ancestor === frame
          ? matchesWidgetSource(preview.source, url, chat.record.provider, preview.title)
          : isInnerWidgetDocument(url, ancestor.url);
      }
      if (ancestor.frameTreeNodeId !== preview.wrapperId) continue;
      // ChatGPT can replace its only sandbox before the preload rebinds it.
      // Never let the wrapper itself navigate or admit a second child.
      const children = ancestor.frames;
      const replacement = children[0];
      if (ancestor === frame || children.length !== 1 || !replacement) return false;
      const source = replacement === frame ? url : replacement.url;
      return (
        matchesWidgetSource(preview.source, source, chat.record.provider, preview.title) &&
        (replacement === frame || isInnerWidgetDocument(url, source))
      );
    }
  }
  return true;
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
  return nodes.length || body.innerText.trim() ? 'direct' : 'empty';
})()`;

async function installInPreview(
  request: ProbeRequest,
  token: string,
  scripts: WidgetScripts,
  valid: () => boolean,
): Promise<boolean> {
  const outer = request.frame;
  const key = JSON.stringify(token);
  const relay = `${scripts.relay}(${key},${String(request.live)})`;
  if (request.wrapper) {
    const installed: unknown = await request.wrapper.frame.executeJavaScript(relay);
    if (installed !== true || !valid()) return false;
  }
  const runtime = (canRelay: boolean): string =>
    request.live
      ? `${scripts.size}(${key},${String(MAX_LIVE_FRAME_HEIGHT)},${String(canRelay)})`
      : `${scripts.layout}(${key})`;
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
        isInnerWidgetDocument(inner.url, outer.url)
      ) {
        const innerURL = inner.url;
        const documentToken = inner.frameToken;
        const relayed: unknown = await outer.executeJavaScript(relay).catch(() => false);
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
        const installed: unknown = await inner.executeJavaScript(runtime(false)).catch(() => false);
        return installed === true;
      }
    } else if (kind === 'direct' || (request.live && kind === 'empty')) {
      // A sandbox can load with only a script and create the whole preview
      // seconds later. The size observer can wait for its first paint.
      const installed: unknown = await outer.executeJavaScript(runtime(true)).catch(() => false);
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
  scripts: WidgetScripts,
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
      rawBinding: unknown,
    ) => {
      const chat = active();
      if (!trusted(event) || !chat?.verified) return;
      const parsed = providerFrameRequestArgsSchema.safeParse([
        rawKey,
        rawSlot,
        rawUrl,
        rawFrameToken,
        rawTitle,
        rawBinding,
      ]);
      if (!parsed.success) return;
      const [key, slot, url, frameToken, title, { live, index, wrapped }] = parsed.data;
      if (key !== chat.resultKey || !isWidgetDocument(url, chat.record.provider, title)) return;
      if (wrapped && (chat.record.provider !== CHATGPT_ID || !url.startsWith('https:'))) return;
      const top = event.senderFrame;
      if (!top) return;
      const matches = top.frames.flatMap((host, i) => {
        if (
          host.detached ||
          (frameToken ? host.frameToken !== frameToken : index !== null && i !== index)
        )
          return [];
        // A blank ChatGPT container only relays messages. Its single
        // child must be on the actual sandbox origin from the request.
        if (wrapped && (host.url !== 'about:blank' || host.frames.length !== 1)) return [];
        const frame = wrapped ? host.frames[0] : host;
        if (!frame || frame.detached) return [];
        return matchesWidgetSource(url, frame.url, chat.record.provider, title)
          ? [{ host, frame }]
          : [];
      });
      if (matches.length !== 1 || !matches[0]) return;
      const { host, frame } = matches[0];
      const nonce = randomUUID();
      probes.set(nonce, {
        slot,
        key,
        frame,
        chat,
        ...(wrapped ? { wrapper: { frame: host, document: host.frameToken } } : {}),
        source: url,
        url: frame.url,
        document: frame.frameToken,
        live,
        title,
        version: chat.panelVersion,
      });
      setTimeout(() => probes.delete(nonce), 5000).unref();
      void host
        .executeJavaScript(`parent.postMessage(${JSON.stringify({ jcProbe: nonce, slot })}, "*")`)
        .catch(() => undefined);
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
        request.chat.panelVersion !== request.version ||
        request.key !== key
      ) {
        return;
      }
      probes.delete(nonce);
      const top = event.senderFrame;
      if (!top) return;
      const wrapper = request.wrapper;
      const valid = (): boolean =>
        active() === request.chat &&
        request.chat.verified &&
        request.chat.panelVersion === request.version &&
        request.chat.resultKey === key &&
        !request.frame.detached &&
        request.frame.frameToken === request.document &&
        request.frame.url === request.url &&
        request.frame.parent === (wrapper?.frame ?? top) &&
        (!request.live ||
          request.frame.framesInSubtree.every(
            child => child === request.frame || isInnerWidgetDocument(child.url, request.url),
          )) &&
        (!wrapper ||
          (!wrapper.frame.detached &&
            wrapper.frame.parent === top &&
            wrapper.frame.url === 'about:blank' &&
            wrapper.frame.frameToken === wrapper.document &&
            wrapper.frame.frames.length === 1));
      if (!valid()) return;
      let preview: VisiblePreview | undefined;
      if (request.live) {
        const previews = visiblePreviews.get(request.chat) ?? new Map<string, VisiblePreview>();
        visiblePreviews.set(request.chat, previews);
        preview = {
          slot,
          frameId: request.frame.frameTreeNodeId,
          ...(wrapper ? { wrapperId: wrapper.frame.frameTreeNodeId } : {}),
          source: request.source,
          title: request.title,
        };
        previews.set(key, preview);
      } else {
        visiblePreviews.get(request.chat)?.delete(key);
      }
      const token = randomUUID();
      void installInPreview(request, token, scripts, valid)
        .catch(() => false)
        .then(installed => {
          // A refresh discloses the per-document token to the recipient.
          // Wait until the wrapper and its child have both passed inspection.
          const current = !event.sender.isDestroyed() && valid();
          if (preview) {
            const previews = visiblePreviews.get(request.chat);
            // A replacement in the same reply can share the panel version.
            if (previews?.get(key) !== preview) return;
            if (installed && current) preview.version = request.version;
            else previews.delete(key);
          }
          if (!current) return;
          event.sender.send(
            installed ? IPC_CHANNELS.providerFrameBound : IPC_CHANNELS.providerFrameFailed,
            { slot, key, token },
          );
        });
    },
  );
}
