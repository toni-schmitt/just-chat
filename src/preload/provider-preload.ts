import { ipcRenderer, webFrame } from 'electron';
import { CHATGPT_ID, CLAUDE_ID, GEMINI_ID, isProviderId, MISTRAL_ID } from '../shared/ids.ts';
import {
  estimateSnapshotMessageSize,
  IPC_CHANNELS,
  MAX_SNAPSHOT_BATCH,
  MAX_SNAPSHOT_BATCH_CHARS,
  MAX_SNAPSHOT_MESSAGE_CHARS,
  MAX_SNAPSHOT_TOTAL_CHARS,
  providerCancelLinkSchema,
  providerCommandRequestSchema,
  providerFlushPayloadSchema,
  providerFrameBoundPayloadSchema,
  providerFrameFailedPayloadSchema,
  providerImageRequestSchema,
  providerImageSchema,
  providerSnapshotAcceptedPayloadSchema,
  widgetOffsetsSchema,
  type ProviderStatePayload,
} from '../shared/ipc.ts';
import { MAX_CONVERSATION_MESSAGES, type SnapshotMessage } from '../shared/models.ts';
import { nativeConversationKey, providerFor } from '../shared/providers.ts';
import {
  blockedSaveNotice,
  blockedSendNotice,
  downloadNotice,
  firstNonEmpty,
  pageRefusal,
} from '../shared/strings.ts';
import {
  MAX_LIVE_FRAME_HEIGHT,
  liveFrameHeightSchema,
  parseFrameLayout,
} from '../shared/widget-constants.ts';
import { isWidgetDocument } from '../shared/widget-frames.ts';
import { createAdapter, type FileCardInfo } from './dom-adapter.ts';
import {
  getElementInnerText,
  getElementTitle,
  hasCheckVisibility,
  isElement,
  isHTMLDialogElement,
  isHTMLElement,
  isHTMLIFrameElement,
  tryClickElement,
  tryHidePopover,
  tryShowPopover,
} from './dom-guards.ts';
import { themeAnswer } from './provider-theme.ts';
import { startTabAt } from './widget-focus.ts';
import {
  activateWidgetControl,
  collectWidget,
  containsWidgetControl,
  createWidgetIdRegistry,
  serializeWidgetLayout,
  watchWidgetImages,
  watchWidgetLayout,
  type EmbeddedFrameState,
  type WidgetControlHandle,
} from './widget-layout.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const rawProvider = process.argv
  .find(arg => arg.startsWith('--just-chat-provider='))
  ?.split('=')[1];

if (
  isProviderId(rawProvider) &&
  process.isMainFrame &&
  location.protocol === 'https:' &&
  providerFor(rawProvider).hosts.includes(location.hostname)
) {
  const provider = rawProvider;
  const adapter = createAdapter(provider, document, window);
  let lastSnapshot = '';
  let snapshotSeq = 0;
  interface TrackedSnapshotEntry {
    readonly routeKey: string;
    readonly messages: readonly string[];
    readonly turnKeys: readonly (string | null)[];
    readonly assistantTexts: readonly string[];
  }
  const pendingSnapshots = new Map<number, TrackedSnapshotEntry>();
  const capturedArchives = new Map<string, TrackedSnapshotEntry>();
  const verifiedRoutes = new Set<string>();
  function markRouteVerified(routeKey: string): void {
    verifiedRoutes.delete(routeKey);
    verifiedRoutes.add(routeKey);
    if (verifiedRoutes.size > 64) {
      const oldest = verifiedRoutes.values().next().value;
      if (oldest !== undefined) verifiedRoutes.delete(oldest);
    }
  }
  function matchesPromotedNewEntry(
    previewMessages: readonly SnapshotMessage[],
    previewFingerprints: readonly string[],
    entry: TrackedSnapshotEntry,
  ): boolean {
    if (entry.routeKey !== 'new') return false;
    const entryTurnKeys = new Set(
      entry.turnKeys.filter((key): key is string => typeof key === 'string' && key.length > 0),
    );
    if (
      entryTurnKeys.size > 0 &&
      previewMessages.some(
        msg =>
          typeof msg.turnKey === 'string' &&
          msg.turnKey.length > 0 &&
          entryTurnKeys.has(msg.turnKey),
      )
    ) {
      return true;
    }
    const entryFingerprints = new Set(entry.messages);
    if (previewFingerprints.some(fp => entryFingerprints.has(fp))) return true;
    return previewMessages.some(
      msg =>
        msg.role === 'assistant' &&
        entry.assistantTexts.some(
          prev =>
            prev.length >= 16 && (msg.content.startsWith(prev) || prev.startsWith(msg.content)),
        ),
    );
  }
  let lastState = '';
  let lastVerified = false;
  let triedEnable = false;
  let scheduled: ReturnType<typeof setTimeout> | null = null;
  let controlBusy = false;

  const choiceStyles = new WeakMap<Element, string>();
  let resultKey = '';
  let resultNode: Element | null = null;
  let observer: ResizeObserver | null = null;
  let lastHeight: number | undefined;
  let restoreColors: (() => void) | null = null;
  let layoutWatch: ReturnType<typeof watchWidgetLayout> | null = null;
  let layoutTimer: ReturnType<typeof setTimeout> | null = null;
  let layoutSignature: string | undefined;
  let widgetControls: Map<number, WidgetControlHandle> | null = null;
  let projected = false;
  let missingSince: number | undefined;
  let nextLayoutAt = 0;

  const widgetIds = createWidgetIdRegistry();
  if (provider === CHATGPT_ID) {
    widgetIds.watchMap = node =>
      resultNode?.contains(node) ? layoutWatch?.watchMap(node) : undefined;
    widgetIds.recoverImage = (node, accept) => {
      if (!resultNode?.contains(node) || node.ownerDocument !== document) return;
      const request = providerImageRequestSchema.safeParse({
        key: resultKey,
        url: node.currentSrc,
      });
      if (!request.success) return;
      const active = () =>
        resultNode?.contains(node) &&
        request.data.key === resultKey &&
        node.currentSrc === request.data.url;
      void ipcRenderer
        .invoke(IPC_CHANNELS.providerImage, request.data)
        .then(async (raw: unknown) => {
          const bytes = providerImageSchema.safeParse(raw);
          if (!bytes.success || !active()) return;
          const image = await createImageBitmap(new Blob([new Uint8Array(bytes.data)]));
          try {
            if (active()) {
              accept(image);
              scheduleLayout();
            }
          } finally {
            image.close();
          }
        })
        .catch(() => undefined);
    };
  }
  if (provider === GEMINI_ID) {
    widgetIds.sourceChip = node =>
      node.ownerDocument === document &&
      node.matches(
        'sources-carousel-inline source-inline-chip .source-inline-chip-container button[aria-haspopup="dialog"]',
      ) &&
      !node.closest('a[href]') &&
      !node.querySelector('a[href]');
  }
  widgetIds.fileCardInfo = node =>
    node.ownerDocument === document ? adapter.fileCardInfo(node) : null;
  widgetIds.standardProse = node =>
    node.ownerDocument === document &&
    node.matches(
      '.markdown,.markdown-main-panel,.prose,.standard-markdown,.progressive-markdown,[data-markdown-text-style],[data-testid="message-content"],message-content',
    );

  interface FilePaneState {
    readonly pane: Element;
    readonly frame: HTMLIFrameElement;
    readonly modal: boolean;
    readonly popover: string | null;
  }

  let fileAttempt: object | null = null;
  let filePane: FilePaneState | null = null;
  const paneSelector =
    'dialog[open],[role="dialog"],aside,[role="complementary"],[data-testid*="preview"],[data-testid*="artifact"],[data-testid*="file-view"],extended-response-panel,immersive-panel,code-immersive-panel';

  function htmlFileFrame(pane: Element): HTMLIFrameElement | undefined {
    return [...pane.querySelectorAll('iframe')].filter(isHTMLIFrameElement).find(frame => {
      const url = URL.parse(frame.src);
      return (
        frame.hasAttribute('srcdoc') ||
        /^data:text\/html[;,]/i.test(frame.src) ||
        (provider === CLAUDE_ID && url?.origin === 'https://www.claudeusercontent.com') ||
        (provider === GEMINI_ID &&
          url?.protocol === 'https:' &&
          !url.username &&
          !url.password &&
          !url.port &&
          /(?:^|\.)scf\.usercontent\.goog$/i.test(url.hostname))
      );
    });
  }

  function previewPanes(title: string | undefined): Element[] {
    const panes = new Set<Element>(document.querySelectorAll(paneSelector));
    // Some file drawers are plain divs. Match the file heading and Close
    // control around the preview without inspecting its embedded document.
    if (title) {
      for (const frame of document.querySelectorAll('iframe')) {
        if (resultNode?.contains(frame)) continue;
        for (
          let owner = frame.parentElement;
          owner && owner !== document.body && !owner.contains(resultNode);
          owner = owner.parentElement
        ) {
          if (
            owner.querySelector('button[aria-label^="Close" i],button[title^="Close" i]') &&
            getElementInnerText(owner).includes(title)
          ) {
            panes.add(owner);
            break;
          }
        }
      }
    }
    return [...panes].filter(
      pane =>
        !resultNode?.contains(pane) &&
        !pane.contains(resultNode) &&
        (!hasCheckVisibility(pane) || pane.checkVisibility({ visibilityProperty: true })) &&
        !pane.closest('[hidden],[aria-hidden="true"]') &&
        Boolean(htmlFileFrame(pane)),
    );
  }

  async function openFile(node: Element, key: string, file: FileCardInfo): Promise<void> {
    if (fileAttempt || !resultNode) return;
    const attempt = {};
    fileAttempt = attempt;
    ipcRenderer.send(IPC_CHANNELS.providerFileOpening, {
      key,
      kind: file.csv ? 'csv' : 'document',
    });
    const { title } = file;
    try {
      const before = new Set(file.csv ? [] : previewPanes(title));
      if (![...before].some(p => getElementInnerText(p).includes(title))) {
        tryClickElement(adapter.fileControl(node, resultNode));
      }
      const deadline = performance.now() + 8000;
      do {
        if (fileAttempt !== attempt || resultKey !== key) return;
        const candidates = file.csv ? [] : previewPanes(title);
        const pane =
          candidates.find(p => getElementInnerText(p).includes(title)) ??
          candidates.find(p => !before.has(p));
        if (pane) {
          const modal = pane.matches(':modal');
          const frame = htmlFileFrame(pane);
          if (!frame) continue;
          filePane = { pane, frame, modal, popover: pane.getAttribute('popover') };
          pane.setAttribute('data-just-chat-file', '');
          frame.setAttribute('data-just-chat-file-frame', '');
          const frameUrl = frame.hasAttribute('srcdoc') ? 'about:srcdoc' : frame.src || '';
          const frameToken =
            webFrame.getFrameForSelector('iframe[data-just-chat-file-frame]')?.frameToken ?? null;
          if (!modal) {
            pane.setAttribute('popover', 'manual');
            tryShowPopover(pane);
          }
          ipcRenderer.send(IPC_CHANNELS.providerFileReady, key, title, frameToken, frameUrl);
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 70));
      } while (performance.now() < deadline);
    } finally {
      if (fileAttempt === attempt) {
        fileAttempt = null;
        if (!filePane) ipcRenderer.send(IPC_CHANNELS.providerFileEnded, key);
      }
    }
  }

  function closeFile(): void {
    fileAttempt = null;
    if (!filePane) return;
    const { pane, frame, modal, popover } = filePane;
    filePane = null;
    if (!modal) {
      if (pane.matches(':popover-open')) {
        tryHidePopover(pane);
      }
      if (popover === null) pane.removeAttribute('popover');
      else pane.setAttribute('popover', popover);
    }
    pane.removeAttribute('data-just-chat-file');
    frame.removeAttribute('data-just-chat-file-frame');
    const closeBtn = [...pane.querySelectorAll('button')].find(b =>
      /^close(?: preview| file| artifact| panel| dialog| viewer)?$/i.test(
        firstNonEmpty(b.getAttribute('aria-label'), getElementTitle(b), getElementInnerText(b)),
      ),
    );
    if (closeBtn) closeBtn.click();
    else if (modal && isHTMLDialogElement(pane) && pane.open) pane.close();
  }

  widgetIds.watchImage = watchWidgetImages(scheduleLayout);
  const embeddedFrames = new Map<HTMLIFrameElement, EmbeddedFrameState>();
  const earlierFrames = new Map<string, { root: Element; entry: EmbeddedFrameState }>();
  let preparedFocus: { key: string; slot: string } | undefined;
  let offsets = new Map<string, number>();

  function positionFrame(key: string, entry: EmbeddedFrameState): void {
    const top = offsets.get(key);
    // Keep an unplaced preview outside every interactive strip while the
    // shell measures its reply. A lone preview always starts at zero.
    const position = top ?? (earlierFrames.size ? -MAX_LIVE_FRAME_HEIGHT : 0);
    if (entry.node.dataset['jcFrameTop'] !== String(position)) {
      entry.node.dataset['jcFrameTop'] = String(position);
    }
  }

  ipcRenderer.on(IPC_CHANNELS.providerWidgetOffsets, (_event, raw: unknown) => {
    const parsed = widgetOffsetsSchema.safeParse(raw);
    if (!parsed.success || (!resultNode && !earlierFrames.size)) return;
    offsets = new Map(parsed.data.map(({ key, top }) => [key, top]));
    for (const [key, { entry }] of earlierFrames) positionFrame(key, entry);
    for (const entry of embeddedFrames.values()) {
      if (entry.liveHeight) positionFrame(resultKey, entry);
    }
  });

  function focusTarget(key: string, slot: string): EmbeddedFrameState | undefined {
    if (!offsets.has(key) || !adapter.privateState().verified) return;
    const held = earlierFrames.get(key);
    const root = key === resultKey ? resultNode : held?.root;
    const entry =
      key === resultKey
        ? [...embeddedFrames.values()].find(frame => frame.slot === slot)
        : held?.entry;
    if (root && entry?.liveHeight && entry.slot === slot && validPreview(root, entry)) return entry;
    return undefined;
  }

  // Select the frame in the inactive guest. Otherwise Chromium may send
  // a fast Tab to the previous guide while the guest regains focus.
  function prepareWidgetFocus(key: string, slot: string): boolean {
    const entry = focusTarget(key, slot);
    if (!entry || document.hasFocus()) return false;
    entry.node.focus({ preventScroll: true });
    if (document.activeElement !== entry.node || focusTarget(key, slot) !== entry) return false;
    document.documentElement.toggleAttribute('data-jc-widget-focus', true);
    preparedFocus = { key, slot };
    return true;
  }

  window.addEventListener('focus', () => {
    const request = preparedFocus;
    if (!request) return;
    // Chromium can overwrite a focus change during native activation.
    // Enter the selected document in the next task if it still owns focus.
    setTimeout(() => {
      if (preparedFocus !== request) return;
      preparedFocus = undefined;
      const entry = focusTarget(request.key, request.slot);
      if (document.activeElement !== entry?.node || !document.hasFocus()) return;
      entry.node.contentWindow?.focus();
    }, 0);
  });
  window.addEventListener('blur', () => {
    // Tab may have entered the guide before the focus task ran.
    preparedFocus = undefined;
  });
  widgetIds.watchShadow = root => layoutWatch?.observe(root);

  function sandboxedPreview(node: HTMLIFrameElement): boolean {
    return (
      node.sandbox.contains('allow-scripts') &&
      !node.sandbox.contains('allow-top-navigation') &&
      !node.sandbox.contains('allow-top-navigation-by-user-activation')
    );
  }

  // ChatGPT sometimes creates an empty, same-origin container and mounts
  // the actual sandbox inside it later. The container is never a source
  // of widget content. Only accept its single, independently checked child.
  function previewSource(
    node: HTMLIFrameElement,
  ): Pick<EmbeddedFrameState, 'url' | 'wrapper' | 'nested'> {
    const url = node.hasAttribute('srcdoc') ? 'about:srcdoc' : node.src;
    if (provider !== CHATGPT_ID || (url && url !== 'about:blank') || !sandboxedPreview(node))
      return { url };
    const wrapper = node.contentDocument;
    if (wrapper?.URL !== 'about:blank') return { url };
    const body = wrapper.querySelector('body');
    const frame = body?.firstElementChild;
    if (
      !frame ||
      !isHTMLIFrameElement(frame) ||
      body.childElementCount !== 1 ||
      body.textContent.trim() ||
      frame.hasAttribute('srcdoc') ||
      !frame.src.startsWith('https:') ||
      !isWidgetDocument(frame.src, provider) ||
      !sandboxedPreview(frame)
    )
      return { url: '', wrapper };
    return { url: frame.src, wrapper, nested: frame };
  }

  // Lift at most one isolated preview per reply. Same-origin controls and
  // multi-frame answers keep their filtered, interactive copies.
  function canShowFrame(node: HTMLIFrameElement, source: HTMLIFrameElement): boolean {
    return (
      !source.contentDocument &&
      sandboxedPreview(node) &&
      (!node.hasAttribute('popover') ||
        (Boolean(embeddedFrames.get(node)?.liveHeight) && node.matches(':popover-open'))) &&
      resultNode?.querySelectorAll('iframe').length === 1
    );
  }

  function releaseFrame(entry: EmbeddedFrameState, replaced = false): void {
    entry.observer?.disconnect();
    entry.resize?.disconnect();
    if (entry.retry) clearTimeout(entry.retry);
    if (entry.reload) entry.node.removeEventListener('load', entry.reload);
    if (entry.reload) entry.nested?.removeEventListener('load', entry.reload);
    if (entry.token) {
      entry.node.contentWindow?.postMessage({ jcWidget: entry.token, stop: true }, '*');
    }
    if (entry.liveHeight) {
      if (entry.node.matches(':popover-open')) tryHidePopover(entry.node);
      entry.node.removeAttribute('popover');
      entry.node.removeAttribute('data-jc-live-frame');
      entry.node.removeAttribute('data-jc-frame-top');
    }
    if (entry.node.dataset['jcFrameSlot'] === entry.slot) delete entry.node.dataset['jcFrameSlot'];
    embeddedFrames.delete(entry.node);
    for (const [key, held] of earlierFrames) {
      if (held.entry !== entry) continue;
      earlierFrames.delete(key);
      if (replaced) {
        const detached = !held.root.isConnected;
        // A new root must re-establish its key, even if its text is unchanged.
        if (detached) lastSnapshot = '';
        ipcRenderer.send(IPC_CHANNELS.providerResultClosed, { key, detached });
      }
    }
  }

  function validPreview(root: Element, entry: EmbeddedFrameState): boolean {
    const { node } = entry;
    const source = previewSource(node);
    return (
      root.isConnected &&
      root.contains(node) &&
      root.querySelectorAll('iframe').length === 1 &&
      node.matches(':popover-open') &&
      sandboxedPreview(node) &&
      source.url === entry.url &&
      source.wrapper === entry.wrapper &&
      source.nested === entry.nested &&
      !(source.nested ?? node).contentDocument &&
      isWidgetDocument(source.url, provider, node.title)
    );
  }

  function checkEarlierFrames(): void {
    for (const { root, entry } of earlierFrames.values()) {
      if (!validPreview(root, entry)) releaseFrame(entry, true);
    }
  }

  function embeddedFrame(node: HTMLIFrameElement): EmbeddedFrameState | null {
    const source = previewSource(node);
    const { url, wrapper, nested } = source;
    const title = node.title;
    let entry = embeddedFrames.get(node);
    if (!wrapper && !isWidgetDocument(url, provider, title)) {
      if (entry) releaseFrame(entry);
      return null;
    }
    const live = canShowFrame(node, nested ?? node);
    if (
      entry &&
      (entry.url !== url ||
        entry.live !== live ||
        entry.wrapper !== wrapper ||
        entry.nested !== nested)
    ) {
      releaseFrame(entry);
      entry = undefined;
    }
    if (!entry) {
      const created: EmbeddedFrameState = {
        node,
        ...source,
        slot: crypto.randomUUID(),
        live,
        handles: new Map(),
        attempts: 0,
      };
      created.reload = () => {
        releaseFrame(created, true);
        scheduleLayout();
      };
      node.addEventListener('load', created.reload);
      nested?.addEventListener('load', created.reload);
      if (wrapper) {
        const observer = new MutationObserver(scheduleLayout);
        observer.observe(wrapper, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['src', 'srcdoc', 'sandbox'],
        });
        created.observer = observer;
      }
      embeddedFrames.set(node, created);
      entry = created;
    }
    if (entry.unavailable || (wrapper && !nested)) return null;
    const body = nested ? null : node.contentDocument?.body;
    if (body) {
      if (!entry.observer) {
        entry.observer = watchWidgetLayout(scheduleLayout);
        entry.observer.observe(body);
        entry.resize = new ResizeObserver(scheduleLayout);
        entry.resize.observe(body);
      }
      if (body.ownerDocument.URL === 'about:blank') return entry;
      if (
        !isWidgetDocument(body.ownerDocument.URL, provider, title) ||
        body.ownerDocument.URL !== url
      ) {
        return null;
      }
      const nested = collectWidget(body, widgetIds);
      if (nested?.pending) {
        entry.layout = null;
        return entry;
      }
      if (!nested?.layout) return null;
      entry.layout = nested.layout;
      entry.controls = nested.controls;
    } else if (!entry.token && !entry.retry) {
      if (entry.attempts >= 5) return null;
      entry.attempts++;
      node.dataset['jcFrameSlot'] = entry.slot;
      const selector = `iframe[data-jc-frame-slot="${entry.slot}"]`;
      const frameToken =
        document.querySelector(selector) === node
          ? (webFrame.getFrameForSelector(selector)?.frameToken ?? null)
          : null;
      // Out-of-process frames can lack a local WebFrame. WindowProxy
      // identity still distinguishes two previews at the same address.
      let index: number | null = null;
      if (!frameToken) {
        for (let i = 0; i < window.frames.length; i++) {
          if (window.frames[i] === node.contentWindow) {
            index = i;
            break;
          }
        }
      }
      ipcRenderer.send(
        IPC_CHANNELS.providerFrameRequest,
        resultKey,
        entry.slot,
        url.startsWith('data:') ? 'data:text/html,' : url,
        frameToken,
        title,
        { live, index, wrapped: Boolean(wrapper) },
      );
      const currentEntry = entry;
      currentEntry.retry = setTimeout(() => {
        currentEntry.retry = null;
        scheduleLayout();
      }, 600);
    }
    return entry;
  }

  window.addEventListener('message', event => {
    const data: unknown = event.data;
    if (!isRecord(data) || (!data['jcProbe'] && !data['jcWidget'])) return;
    const currentResult = resultNode;
    const entry = [...embeddedFrames.values()].find(
      e => e.node.contentWindow === event.source && currentResult?.contains(e.node),
    );
    if (!entry || !currentResult) {
      // Older previews receive input in their own documents. Only a
      // measurement from their original window and binding is actionable.
      for (const [key, { root, entry: earlier }] of earlierFrames) {
        if (
          earlier.node.contentWindow !== event.source ||
          !earlier.token ||
          data['jcWidget'] !== earlier.token
        )
          continue;
        if (data['rebind'] === true) {
          earlier.reload?.();
          return;
        }
        const height = liveFrameHeightSchema.safeParse(data['liveFrameHeight']);
        if (
          !height.success ||
          height.data === earlier.liveHeight ||
          !root.isConnected ||
          !root.contains(earlier.node) ||
          !earlier.node.matches(':popover-open')
        )
          return;
        earlier.liveHeight = height.data;
        earlier.node.setAttribute('data-jc-live-frame', String(height.data));
        ipcRenderer.send(IPC_CHANNELS.providerWidgetLayout, key, { liveFrameHeight: height.data });
        return;
      }
      return;
    }
    if (typeof data['jcProbe'] === 'string' && !entry.token && data['slot'] === entry.slot) {
      // The main process can wait for an inner document to load. Do not
      // start another installation while this one is still being verified.
      if (entry.retry) clearTimeout(entry.retry);
      entry.retry = setTimeout(() => {
        entry.retry = null;
        scheduleLayout();
      }, 3500);
      ipcRenderer.send(IPC_CHANNELS.providerFrameConfirm, resultKey, entry.slot, data['jcProbe']);
    } else if (!entry.token || data['jcWidget'] !== entry.token) {
      return;
    } else if (data['rebind'] === true) {
      entry.reload?.();
    } else if (entry.live) {
      const height = liveFrameHeightSchema.safeParse(data['liveFrameHeight']);
      if (
        !height.success ||
        height.data === entry.liveHeight ||
        !canShowFrame(entry.node, entry.nested ?? entry.node)
      )
        return;
      const node = entry.node;
      if (!entry.liveHeight) {
        const { url, nested } = previewSource(node);
        if (
          !node.isConnected ||
          nested !== entry.nested ||
          url !== entry.url ||
          !isWidgetDocument(url, provider, node.title) ||
          !adapter.privateState().verified ||
          !adapter.resultOpen()
        )
          return;
      }
      // Use the measured height immediately. The guest still has the size
      // of the surrounding answer until the shell receives this layout.
      node.setAttribute('data-jc-live-frame', String(height.data));
      if (entry.liveHeight) {
        // An expanding control can resize on every animation frame. Keep
        // the surrounding answer and its control handles intact.
        entry.liveHeight = height.data;
        ipcRenderer.send(IPC_CHANNELS.providerWidgetLayout, resultKey, {
          liveFrameHeight: height.data,
        });
        return;
      }
      // A popover preserves the browsing context. Reparenting an iframe
      // would reload the document and reset the user's interaction.
      currentResult.setAttribute('data-jc-has-live-frame', '');
      node.setAttribute('popover', 'manual');
      positionFrame(resultKey, entry);
      try {
        tryShowPopover(node);
        if (!node.matches(':popover-open')) throw new Error();
      } catch {
        node.removeAttribute('popover');
        node.removeAttribute('data-jc-live-frame');
        node.removeAttribute('data-jc-frame-top');
        entry.unavailable = true;
        scheduleLayout();
        return;
      }
      entry.liveHeight = height.data;
      entry.unavailable = false;
      // Height-only updates changed the shell's copy. A replacement can
      // start at the same height as the last full layout we serialized.
      layoutSignature = undefined;
      if (entry.retry) clearTimeout(entry.retry);
      // The first size lets the shell place this document and restore the
      // next one. Don't wait for the streaming throttle on every preview.
      scheduleImmediateLayout();
    } else if (data['unavailable'] === true) {
      entry.unavailable = true;
      entry.layout = null;
      entry.handles.clear();
      scheduleLayout();
    } else if (typeof data['layout'] === 'string' && data['layout'].length <= 1600000) {
      let rawParsed: unknown;
      try {
        rawParsed = JSON.parse(data['layout']);
      } catch {
        rawParsed = null;
      }
      const parsed = parseFrameLayout(rawParsed);
      if (parsed) {
        entry.layout = parsed;
        entry.unavailable = false;
        if (entry.retry) clearTimeout(entry.retry);
        if (entry.awaitingControl) scheduleImmediateLayout();
        else scheduleLayout();
        entry.awaitingControl = false;
      } else {
        entry.unavailable = true;
        entry.layout = null;
        entry.handles.clear();
        if (entry.retry) clearTimeout(entry.retry);
        scheduleLayout();
      }
    }
  });

  ipcRenderer.on(IPC_CHANNELS.providerFrameBound, (_event, rawPayload: unknown) => {
    const parsed = providerFrameBoundPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) return;
    const { slot, key, token } = parsed.data;
    const entry = [...embeddedFrames.values()].find(e => e.slot === slot);
    if (entry && key === resultKey) {
      entry.token = token;
      if (entry.retry) clearTimeout(entry.retry);
      entry.node.contentWindow?.postMessage({ jcWidget: token, refresh: true }, '*');
      entry.retry = setTimeout(() => {
        if (!entry.layout && !entry.liveHeight) {
          entry.unavailable = true;
          scheduleLayout();
        }
      }, 3500);
    }
  });

  ipcRenderer.on(IPC_CHANNELS.providerFrameFailed, (_event, rawPayload: unknown) => {
    const parsed = providerFrameFailedPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) return;
    const { slot, key } = parsed.data;
    const entry = [...embeddedFrames.values()].find(e => e.slot === slot);
    if (entry && key === resultKey && !entry.token) {
      if (entry.retry) clearTimeout(entry.retry);
      entry.unavailable = true;
      scheduleLayout();
    }
  });

  function reportLayout(): void {
    if (layoutTimer) clearTimeout(layoutTimer);
    layoutTimer = null;
    if (!resultNode?.isConnected || !resultKey) return;
    const started = performance.now();
    checkEarlierFrames();
    for (const entry of embeddedFrames.values()) {
      if (!resultNode.contains(entry.node)) releaseFrame(entry);
    }
    widgetIds.omit = adapter.activityRoots(resultNode);
    let widget: ReturnType<typeof collectWidget>;
    try {
      widget = collectWidget(resultNode, widgetIds, embeddedFrame);
    } catch {
      widget = null;
    }
    nextLayoutAt =
      performance.now() + Math.min(350, Math.max(100, (performance.now() - started) * 5));
    if (widget?.pending) {
      reportHeight();
      return;
    }
    let signature = serializeWidgetLayout(widget?.layout);
    widgetControls = signature && widget ? widget.controls : null;
    // A final render sometimes clears the old controls before attaching the
    // replacement. Give it a moment to mount, with the old handles retired.
    if (!signature && projected) {
      missingSince ??= performance.now();
      const remaining = 400 - (performance.now() - missingSince);
      if (remaining > 0) {
        layoutTimer = setTimeout(reportLayout, remaining);
        return;
      }
    }
    missingSince = undefined;
    projected = Boolean(signature);
    // A foreign preview that cannot be represented stays behind the transcript.
    // Revealing the entire provider surface here flashes an unrelated website.
    signature ??= JSON.stringify({ originalOnly: true });
    if (signature !== layoutSignature) {
      layoutSignature = signature;
      ipcRenderer.send(IPC_CHANNELS.providerWidgetLayout, resultKey, signature);
    }
    reportHeight();
  }

  function scheduleLayout(): void {
    layoutTimer ??= setTimeout(reportLayout, Math.max(32, nextLayoutAt - performance.now()));
  }

  // Input and new previews must not wait behind a throttled streaming
  // update. Batch event handlers and mutation observers in one read.
  function scheduleImmediateLayout(): void {
    if (layoutTimer) clearTimeout(layoutTimer);
    layoutTimer = setTimeout(reportLayout, 0);
  }

  function onlyClaudeStatus(records: MutationRecord[]): boolean {
    const selector = adapter.claudeStatusSelector;
    return (
      Boolean(selector) &&
      records.every(({ target, attributeName }) => {
        if (attributeName === 'data-cds') return false;
        const el = isElement(target) ? target : target.parentElement;
        return Boolean(el?.closest(selector));
      })
    );
  }

  function reportHeight(): void {
    if (!resultKey || !resultNode?.isConnected) return;
    const height = Math.ceil(resultNode.getBoundingClientRect().height);
    if (height > 0 && height !== lastHeight) {
      lastHeight = height;
      ipcRenderer.send(IPC_CHANNELS.providerResultHeight, resultKey, height);
    }
  }

  function stopResult(keepWidgets = false): void {
    closeFile();
    if (!keepWidgets) {
      preparedFocus = undefined;
      document.documentElement.removeAttribute('data-jc-widget-focus');
      for (const { entry } of earlierFrames.values()) releaseFrame(entry);
      offsets.clear();
    }
    for (const entry of embeddedFrames.values()) {
      if (
        keepWidgets &&
        resultNode?.isConnected &&
        resultNode.contains(entry.node) &&
        entry.liveHeight &&
        entry.token
      ) {
        earlierFrames.set(resultKey, { root: resultNode, entry });
        embeddedFrames.delete(entry.node);
      } else {
        releaseFrame(entry);
      }
    }
    observer?.disconnect();
    layoutWatch?.disconnect();
    if (layoutTimer) clearTimeout(layoutTimer);
    layoutTimer = null;
    nextLayoutAt = 0;
    layoutSignature = undefined;
    widgetControls = null;
    missingSince = undefined;
    projected = false;
    widgetIds.omit = null;
    // Closing a panel invalidates outstanding image requests in main.
    // Keep completed rasters, but let the next binding retry missing ones.
    if (widgetIds.recoverImage && resultNode) {
      for (const image of resultNode.querySelectorAll('img')) {
        if (!widgetIds.images.get(image)?.data) widgetIds.images.delete(image);
      }
    }
    restoreColors?.();
    restoreColors = null;
    resultNode?.removeAttribute('data-jc-has-live-frame');
    resultNode = null;
    lastHeight = undefined;
    resultKey = '';
    adapter.closeResult();
  }

  function showResult(key: string, inline: boolean): void {
    stopResult(inline);
    // The requested reply is now the selection. If opening it fails, report
    // it once with the surviving guide, never as a detached earlier reply.
    const selected = earlierFrames.get(key);
    if (selected) releaseFrame(selected.entry);
    const node = adapter.showResult(key, inline);
    resultKey = key;
    if (!inline) return;
    resultNode = node;
    checkEarlierFrames();
    for (const [otherKey, { root, entry }] of earlierFrames) {
      if (root === node || node.contains(entry.node)) {
        releaseFrame(entry);
        continue;
      }
      // Bring each preview above the newly opened answer. Moving
      // the iframe in the DOM would reload its document.
      try {
        tryHidePopover(entry.node);
        tryShowPopover(entry.node);
        positionFrame(otherKey, entry);
      } catch {
        releaseFrame(entry, true);
      }
    }
    if (earlierFrames.size) node.setAttribute('data-jc-has-live-frame', '');
    restoreColors = themeAnswer(node, choiceStyles, adapter.claudeStatusSelector);
    layoutWatch = watchWidgetLayout(
      scheduleLayout,
      records =>
        records.every(
          r => r.attributeName === 'data-jc-live-frame' || r.attributeName === 'data-jc-frame-top',
        ) || onlyClaudeStatus(records),
    );
    layoutWatch.observe(node);
    observer = new ResizeObserver(() => {
      reportHeight();
      scheduleLayout();
    });
    observer.observe(node);
    reportLayout();
  }

  interface ReportResult {
    readonly sentSnapshot: boolean;
    readonly skippedReason?: string;
  }

  let snapshotBatchSeq = 0;

  function sanitizeSnapshotKeys(item: SnapshotMessage): SnapshotMessage {
    const nextTurnKey = item.turnKey ? item.turnKey.slice(0, 256) : undefined;
    if (item.role === 'user') {
      return nextTurnKey === item.turnKey
        ? item
        : { role: 'user', content: item.content, ...(nextTurnKey ? { turnKey: nextTurnKey } : {}) };
    }
    const nextLiveKey = item.liveKey ? item.liveKey.slice(0, 256) : undefined;
    if (nextTurnKey === item.turnKey && nextLiveKey === item.liveKey) return item;
    return {
      ...item,
      ...(nextTurnKey ? { turnKey: nextTurnKey } : {}),
      ...(nextLiveKey ? { liveKey: nextLiveKey } : {}),
    };
  }

  function stripMessageFormat(item: SnapshotMessage): SnapshotMessage {
    if (item.role !== 'assistant' || item.format === undefined) return item;
    const copy = { ...item };
    delete copy.format;
    return copy;
  }

  function boundSnapshotMessages(source: readonly SnapshotMessage[]): {
    readonly messages: SnapshotMessage[];
    readonly truncated: boolean;
  } {
    const maxCount = MAX_CONVERSATION_MESSAGES + 1;
    let truncated = source.length > MAX_CONVERSATION_MESSAGES;
    const kept: SnapshotMessage[] = [];
    let usedSize = 0;
    for (let i = source.length - 1; i >= 0 && kept.length < maxCount; i--) {
      const raw = source[i];
      if (!raw) continue;
      const keyed = sanitizeSnapshotKeys(raw);
      const liveKeyLength = keyed.role === 'assistant' ? (keyed.liveKey?.length ?? 0) : 0;
      const overhead = (keyed.turnKey?.length ?? 0) + liveKeyLength + 64;
      const maxSingleContent = Math.max(
        0,
        Math.min(MAX_SNAPSHOT_MESSAGE_CHARS, MAX_SNAPSHOT_BATCH_CHARS - overhead),
      );
      const content =
        keyed.content.length > maxSingleContent
          ? keyed.content.slice(0, maxSingleContent)
          : keyed.content;
      if (content.length !== keyed.content.length) truncated = true;
      let candidate: SnapshotMessage = content === keyed.content ? keyed : { ...keyed, content };
      const allowedForItem = Math.min(
        MAX_SNAPSHOT_BATCH_CHARS,
        MAX_SNAPSHOT_TOTAL_CHARS - usedSize,
      );
      let size = estimateSnapshotMessageSize(candidate, allowedForItem);
      if (size > allowedForItem && candidate.role === 'assistant') {
        candidate = stripMessageFormat(candidate);
        size = estimateSnapshotMessageSize(candidate, allowedForItem);
      }
      if (size <= MAX_SNAPSHOT_BATCH_CHARS && usedSize + size <= MAX_SNAPSHOT_TOTAL_CHARS) {
        kept.push(candidate);
        usedSize += size;
        continue;
      }
      truncated = true;
      if (kept.length === 0) {
        const plain = stripMessageFormat(candidate);
        const maxContent = Math.max(
          0,
          Math.min(MAX_SNAPSHOT_BATCH_CHARS, MAX_SNAPSHOT_TOTAL_CHARS) - overhead,
        );
        kept.push({ ...plain, content: plain.content.slice(0, maxContent) });
      }
      break;
    }
    kept.reverse();
    return { messages: kept, truncated };
  }

  function chunkSnapshotMessages(messages: readonly SnapshotMessage[]): SnapshotMessage[][] {
    const chunks: SnapshotMessage[][] = [];
    let currentChunk: SnapshotMessage[] = [];
    let currentSize = 0;
    for (const item of messages) {
      let candidate = item;
      let itemSize = estimateSnapshotMessageSize(candidate, MAX_SNAPSHOT_BATCH_CHARS);
      if (itemSize > MAX_SNAPSHOT_BATCH_CHARS && candidate.role === 'assistant') {
        candidate = stripMessageFormat(candidate);
        itemSize = estimateSnapshotMessageSize(candidate, MAX_SNAPSHOT_BATCH_CHARS);
      }
      if (
        currentChunk.length > 0 &&
        (currentChunk.length >= MAX_SNAPSHOT_BATCH ||
          currentSize + itemSize > MAX_SNAPSHOT_BATCH_CHARS)
      ) {
        chunks.push(currentChunk);
        currentChunk = [];
        currentSize = 0;
      }
      currentChunk.push(candidate);
      currentSize += itemSize;
    }
    if (currentChunk.length > 0 || chunks.length === 0) chunks.push(currentChunk);
    return chunks;
  }

  function archiveMessageFingerprints(messages: readonly SnapshotMessage[]): string[] {
    const retained =
      messages.length > MAX_CONVERSATION_MESSAGES
        ? messages.slice(-MAX_CONVERSATION_MESSAGES)
        : messages;
    return retained.map(m =>
      JSON.stringify(
        m.role === 'user'
          ? { role: 'user', content: m.content }
          : {
              role: 'assistant',
              content: m.content,
              ...(m.format ? { format: m.format } : {}),
              ...(m.hasLiveResult ? { hasLiveResult: true } : {}),
            },
      ),
    );
  }

  function mergeAcceptedFingerprints(
    previous: readonly string[],
    incoming: readonly string[],
  ): string[] {
    if (!previous.length) return [...incoming];
    if (!incoming.length) return [...previous];
    const first = incoming[0];
    let best: { index: number; count: number } | null = null;
    for (let i = 0; i < previous.length; i++) {
      if (previous[i] !== first) continue;
      let count = 0;
      while (
        i + count < previous.length &&
        count < incoming.length &&
        previous[i + count] === incoming[count]
      ) {
        count++;
      }
      if (!best || count > best.count) best = { index: i, count };
    }
    const merged = best
      ? [
          ...previous.slice(0, best.index),
          ...incoming,
          ...previous.slice(best.index + incoming.length),
        ]
      : [...previous, ...incoming];
    return merged.length > MAX_CONVERSATION_MESSAGES
      ? merged.slice(-MAX_CONVERSATION_MESSAGES)
      : merged;
  }

  function isOrderedSubsequence(needle: readonly string[], haystack: readonly string[]): boolean {
    if (!needle.length) return true;
    let cursor = 0;
    for (const item of haystack) {
      if (item === needle[cursor]) {
        cursor++;
        if (cursor === needle.length) return true;
      }
    }
    return false;
  }

  function checkUnsavedPreview(recordId?: string): ReportResult {
    const preview = adapter.snapshot(true);
    if (preview.stale) {
      return { sentSnapshot: false, skippedReason: 'stale-route' };
    }
    if (preview.messages.length > 0) {
      const bounded = boundSnapshotMessages(preview.messages);
      const previewFingerprints = archiveMessageFingerprints(bounded.messages);
      const savedEntry = recordId ? capturedArchives.get(recordId) : undefined;
      const promotedFromNew =
        preview.routeKey !== 'new' &&
        ((savedEntry !== undefined &&
          matchesPromotedNewEntry(bounded.messages, previewFingerprints, savedEntry)) ||
          [...pendingSnapshots.values()].some(entry =>
            matchesPromotedNewEntry(bounded.messages, previewFingerprints, entry),
          ));
      const hasVerifiedCaptureForRoute =
        verifiedRoutes.has(preview.routeKey) ||
        savedEntry?.routeKey === preview.routeKey ||
        [...pendingSnapshots.values()].some(entry => entry.routeKey === preview.routeKey) ||
        promotedFromNew;
      if (hasVerifiedCaptureForRoute) {
        const routeMatches =
          savedEntry !== undefined &&
          (savedEntry.routeKey === preview.routeKey || savedEntry.routeKey === 'new');
        const alreadySaved =
          routeMatches && isOrderedSubsequence(previewFingerprints, savedEntry.messages);
        if (!alreadySaved) {
          let pendingSeq: number | null = null;
          for (const [seq, entry] of pendingSnapshots.entries()) {
            const pendingRouteMatches =
              entry.routeKey === preview.routeKey || entry.routeKey === 'new';
            if (
              pendingRouteMatches &&
              isOrderedSubsequence(previewFingerprints, entry.messages) &&
              (pendingSeq === null || seq < pendingSeq)
            ) {
              pendingSeq = seq;
            }
          }
          if (pendingSeq !== null) {
            return {
              sentSnapshot: false,
              skippedReason: `unverified-pending:${String(pendingSeq)}`,
            };
          }
          return { sentSnapshot: false, skippedReason: 'unverified-dirty' };
        }
      }
    }
    return { sentSnapshot: false, skippedReason: 'unverified' };
  }

  function report(
    readMessages = true,
    forceSnapshot = false,
    flushId?: string,
    recordId?: string,
    checkOnly = false,
  ): ReportResult {
    adapter.syncRouteNodes();
    if (checkOnly) return checkUnsavedPreview(recordId);
    checkEarlierFrames();
    if (controlBusy && !forceSnapshot) {
      return { sentSnapshot: false, skippedReason: 'control-busy' };
    }
    let verified: boolean;
    let replacement: ReturnType<typeof adapter.snapshot> | undefined;
    if (controlBusy) {
      verified = adapter.privateState().verified;
    } else {
      if (provider === MISTRAL_ID) adapter.deferAnnouncement();
      if (provider === GEMINI_ID) adapter.dismissSidebar();
      const baseState = adapter.privateState();
      const activity = adapter.claudeStatus() ?? null;
      const { generating: isGenerating, stopKey } = adapter.generation(activity);
      const activityLabel =
        baseState.verified && (activity ?? isGenerating) ? adapter.currentActivity(activity) : '';
      const pageIssue = navigator.onLine ? adapter.pageIssue() : 'offline';
      const state: ProviderStatePayload = {
        ...baseState,
        pageIssue,
        generating: isGenerating,
        stopKey,
        interruption:
          (baseState.verified ? adapter.interruption() : undefined) ??
          (pageIssue === 'offline' ? 'page' : undefined),
        emptyReply: baseState.verified && !isGenerating && adapter.emptyReply(),
        ...(activityLabel ? { activity: activityLabel } : {}),
        accountChanged: baseState.verified && adapter.accountChanged(),
        usageLimit: baseState.verified ? adapter.usageLimit() : '',
        controls: baseState.verified ? adapter.composerControls() : [],
        composerReady: Boolean(adapter.composer()),
      };
      if (
        filePane &&
        (!filePane.pane.isConnected || !filePane.pane.matches(':popover-open,:modal'))
      ) {
        ipcRenderer.send(IPC_CHANNELS.providerResultClosed, { key: resultKey });
        stopResult();
      }
      if (!fileAttempt && !filePane && resultKey && (!state.verified || !adapter.resultOpen())) {
        const key = resultKey;
        let reopened = false;
        let retained: string | undefined;
        // A provider can replace the entire loading reply, leaving earlier
        // previews intact. Reconnect only the same verified turn, with fresh
        // handles and frame checks. Closing the panel would hide them all.
        if (state.verified && resultNode && !resultNode.isConnected) {
          replacement = adapter.snapshot(true);
          const live = replacement.stale
            ? []
            : replacement.messages.flatMap(row =>
                row.role === 'assistant' && row.hasLiveResult && row.liveKey ? [row.liveKey] : [],
              );
          if (live.includes(key)) {
            try {
              showResult(key, true);
              reopened = adapter.resultOpen();
            } catch {
              // The replacement can disappear as its popover opens.
            }
            // Read the current document below instead of publishing the
            // snapshot that still contains the vanished replacement.
            if (!reopened) replacement = undefined;
          }
          if (!reopened && adapter.privateState().verified) {
            retained = live.find(other => other !== key && earlierFrames.has(other));
          }
        }
        if (!reopened) {
          // A new turn ID must be chosen by the shell after the snapshot is
          // accepted. Never assign the old controls to a different answer.
          stopResult(Boolean(retained));
          ipcRenderer.send(IPC_CHANNELS.providerResultClosed, { key, retained });
        }
      }
      const stateKey = JSON.stringify(state);
      if (forceSnapshot || lastState !== stateKey) {
        lastState = stateKey;
        ipcRenderer.send(IPC_CHANNELS.providerState, state);
      }
      verified = state.verified;
      lastVerified = verified;
    }
    if (!verified) {
      if (forceSnapshot) return checkUnsavedPreview(recordId);
      return { sentSnapshot: false, skippedReason: 'unverified' };
    }
    if (!readMessages) return { sentSnapshot: false, skippedReason: 'no-read' };
    if (!forceSnapshot && (fileAttempt || filePane)) {
      return { sentSnapshot: false, skippedReason: 'file-open' };
    }
    // Occluded and hidden windows can defer ResizeObserver until their next paint.
    if (!controlBusy) reportHeight();
    const captured = replacement ?? adapter.snapshot(true);
    if (captured.stale) return { sentSnapshot: false, skippedReason: 'stale-route' };
    const { messages, truncated } = boundSnapshotMessages(captured.messages);
    if (messages.length > 0) markRouteVerified(captured.routeKey);
    const snapshot = JSON.stringify([captured.routeKey, truncated, messages]);
    if (!forceSnapshot && snapshot === lastSnapshot) {
      return { sentSnapshot: false, skippedReason: 'unchanged' };
    }
    const nextFingerprints = archiveMessageFingerprints(messages);
    const nextTurnKeys = messages.map(m => (typeof m.turnKey === 'string' ? m.turnKey : null));
    const nextAssistantTexts = messages
      .filter(m => m.role === 'assistant' && m.content.length > 0)
      .map(m => m.content);
    const seq = ++snapshotSeq;
    pendingSnapshots.set(seq, {
      routeKey: captured.routeKey,
      messages: nextFingerprints,
      turnKeys: nextTurnKeys,
      assistantTexts: nextAssistantTexts,
    });
    if (pendingSnapshots.size > 64) {
      const oldest = pendingSnapshots.keys().next().value;
      if (oldest !== undefined) pendingSnapshots.delete(oldest);
    }
    if (!forceSnapshot) lastSnapshot = snapshot;
    const chunks = chunkSnapshotMessages(messages);
    if (chunks.length === 1) {
      ipcRenderer.send(IPC_CHANNELS.providerSnapshot, {
        messages: chunks[0] ?? [],
        routeKey: captured.routeKey,
        seq,
        ...(flushId ? { flushId } : {}),
        ...(truncated ? { truncated: true } : {}),
      });
    } else {
      const batchId = `${Date.now().toString(36)}-${(++snapshotBatchSeq).toString(36)}`;
      for (let batchIndex = 0; batchIndex < chunks.length; batchIndex++) {
        const chunk = chunks[batchIndex] ?? [];
        const isLast = batchIndex === chunks.length - 1;
        ipcRenderer.send(IPC_CHANNELS.providerSnapshot, {
          messages: chunk,
          routeKey: captured.routeKey,
          batchId,
          batchIndex,
          batchTotal: chunks.length,
          ...(isLast ? { seq } : {}),
          ...(isLast && flushId ? { flushId } : {}),
          ...(isLast && truncated ? { truncated: true } : {}),
        });
      }
    }
    return { sentSnapshot: true };
  }

  const placeLink = 'span[data-d-component=pressable][data-d-inline][role=button]';
  let preparedLink: { id: string; link: HTMLElement; root: Element } | undefined;
  ipcRenderer.on(IPC_CHANNELS.providerCancelLink, (_event, raw: unknown) => {
    const id = providerCancelLinkSchema.safeParse(raw);
    if (id.success && id.data === preparedLink?.id) preparedLink = undefined;
  });

  function guard(event: Event): void {
    if (
      preparedLink &&
      event instanceof KeyboardEvent &&
      event.isTrusted &&
      event.key === 'Enter'
    ) {
      // Focus can move between replying to main and delivery of the native
      // key. Never send that Enter to the composer or a different control.
      const { id, link, root } = preparedLink;
      preparedLink = undefined;
      if (
        event.target !== link ||
        root !== resultNode ||
        !root.contains(link) ||
        !link.matches(placeLink) ||
        link.matches('[aria-disabled=true]') ||
        link.isContentEditable ||
        !adapter.privateState().verified
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        ipcRenderer.send(IPC_CHANNELS.providerReply, id, '');
        return;
      }
      ipcRenderer.send(IPC_CHANNELS.providerReply, id, '', { showOriginal: true });
    }
    if (event.type === 'click' && !fileAttempt && isElement(event.target)) {
      const button = event.target.closest('button,[role="button"],[role="menuitem"],a[download]');
      if (
        button &&
        !button.matches('[aria-haspopup]:not([aria-haspopup="false"]),[aria-expanded]')
      ) {
        const label = firstNonEmpty(
          button.getAttribute('aria-label'),
          getElementTitle(button),
          getElementInnerText(button),
        ).trim();
        if (
          button.matches('a[download]') ||
          /^download(?: file| as html| .+\.(?:html?|csv|svg))?$/i.test(label)
        ) {
          // Some provider buttons never start a download, so will-download alone misses them.
          ipcRenderer.send(IPC_CHANNELS.providerBlocked, downloadNotice);
        }
      }
    }
    const state = adapter.privateState();
    // Tab can reach the provider after the iframe is selected but before
    // its document takes over. Let the browser tab into that frame.
    if (
      state.verified &&
      event instanceof KeyboardEvent &&
      event.isTrusted &&
      event.key === 'Tab' &&
      !event.shiftKey &&
      document.documentElement.hasAttribute('data-jc-widget-focus')
    ) {
      const frame = document.activeElement;
      if (
        frame?.parentElement &&
        isHTMLIFrameElement(frame) &&
        frame.matches(':popover-open') &&
        (embeddedFrames.get(frame)?.liveHeight ||
          [...earlierFrames.values()].some(({ entry }) => entry.node === frame))
      )
        startTabAt(frame.parentElement);
    }
    const eventLike =
      event instanceof KeyboardEvent
        ? {
            type: event.type,
            key: event.key,
            shiftKey: event.shiftKey,
            isComposing: event.isComposing,
            target: event.target,
          }
        : { type: event.type, target: event.target };
    const saving = adapter.isSaveEvent(eventLike);
    if (saving || (adapter.isSendEvent(eventLike) && !state.verified)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      ipcRenderer.send(
        IPC_CHANNELS.providerBlocked,
        saving ? blockedSaveNotice(providerFor(provider).name) : blockedSendNotice,
      );
    } else if (event.type === 'click' && state.verified && adapter.isStopEvent(event.target)) {
      // Capture the gesture before the provider removes its button in either view.
      lastState = '';
      ipcRenderer.send(IPC_CHANNELS.providerState, { ...state, stopped: true });
    } else if (adapter.isSendEvent(eventLike)) {
      // Recheck synchronously at the gesture, before the site handles sending.
      adapter.observeSend();
      lastState = '';
      markRouteVerified(nativeConversationKey(location.pathname, provider));
      ipcRenderer.send(IPC_CHANNELS.providerState, state);
    }
  }

  for (const type of ['click', 'keydown', 'submit']) {
    window.addEventListener(type, guard, true);
  }

  ipcRenderer.on(IPC_CHANNELS.providerCommand, (_event, rawRequest: unknown) => {
    void (async () => {
      const parsed = providerCommandRequestSchema.safeParse(rawRequest);
      if (!parsed.success) return;
      const request = parsed.data;
      // The adapter may need to focus the provider's editor or its menus.
      if (request.action !== 'result' && request.action !== 'prepare-widget-focus')
        document.documentElement.removeAttribute('data-jc-widget-focus');
      try {
        switch (request.action) {
          case 'prepare-widget-focus': {
            const { key, slot } = request.value;
            const canFocusWidget = prepareWidgetFocus(key, slot);
            ipcRenderer.send(IPC_CHANNELS.providerReply, request.id, '', { canFocusWidget });
            return;
          }
          case 'stop':
            adapter.stop(request.value.key, request.expiresAt, request.value.expectedRouteKey);
            break;
          case 'send':
            await adapter.send(
              request.value.text,
              request.expiresAt,
              request.value.expectedRouteKey,
            );
            markRouteVerified(nativeConversationKey(location.pathname, provider));
            break;
          case 'verify':
            for (let attempt = 0; attempt < 8 && !adapter.privateState().verified; attempt++) {
              await new Promise(resolve => setTimeout(resolve, 100));
            }
            if (!adapter.privateState().verified) throw new Error(pageRefusal.unverified);
            lastState = '';
            break;
          case 'verify-now':
            if (!adapter.privateState().verified) throw new Error(pageRefusal.unverified);
            lastState = '';
            break;
          case 'widget-control': {
            const { key, control, value } = request.value;
            const handle = widgetControls?.get(control);
            if (!handle) throw new Error('Control unavailable.');
            const isFrameHandle = !('nodeType' in handle);
            const container: Element = isFrameHandle ? handle.frame.node : handle;
            if (
              key !== resultKey ||
              !adapter.privateState().verified ||
              !resultNode?.isConnected ||
              !containsWidgetControl(resultNode, container)
            ) {
              throw new Error('Control unavailable.');
            }
            if (isFrameHandle) {
              const frameRef = handle.frame;
              const source = previewSource(frameRef.node);
              if (
                embeddedFrames.get(frameRef.node) !== frameRef ||
                frameRef.unavailable ||
                source.url !== frameRef.url ||
                source.nested !== frameRef.nested
              ) {
                throw new Error('Control unavailable.');
              }
              if (frameRef.token) {
                frameRef.awaitingControl = true;
                frameRef.node.contentWindow?.postMessage(
                  { jcWidget: frameRef.token, control: handle.control, value },
                  '*',
                );
                // Wait for the child to commit its change before collecting
                // the surrounding reply again.
                break;
              } else {
                const nestedHandle = frameRef.controls?.get(handle.control);
                if (
                  !nestedHandle ||
                  !('nodeType' in nestedHandle) ||
                  !nestedHandle.isConnected ||
                  !frameRef.node.contentDocument?.body.contains(nestedHandle) ||
                  nestedHandle.matches(':disabled,[aria-disabled=true]')
                ) {
                  throw new Error('Control unavailable.');
                }
                activateWidgetControl(nestedHandle, value);
              }
            } else {
              if (!handle.isConnected || handle.matches(':disabled,[aria-disabled=true]')) {
                throw new Error('Control unavailable.');
              }
              const file = adapter.fileCardInfo(handle);
              if (file) {
                void openFile(handle, key, file).catch(() => undefined);
                ipcRenderer.send(IPC_CHANNELS.providerReply, request.id, '');
                return;
              }
              // Inline place names ignore synthetic events. Keep Unified in
              // place until the requested link receives the native key.
              if (provider === CHATGPT_ID && isHTMLElement(handle) && handle.matches(placeLink)) {
                if (!preparedLink && !handle.isContentEditable) {
                  handle.focus({ preventScroll: true });
                  if (document.activeElement === handle && resultNode.contains(handle)) {
                    preparedLink = { id: request.id, link: handle, root: resultNode };
                    ipcRenderer.send(IPC_CHANNELS.providerReply, request.id, '', {
                      activateLink: true,
                    });
                    return;
                  }
                }
                ipcRenderer.send(IPC_CHANNELS.providerReply, request.id, '');
                return;
              }
              // Release the top layer before the site positions the panel.
              if (
                provider === CHATGPT_ID &&
                handle.matches(
                  '[data-d-component=popover-trigger][aria-haspopup=dialog], [data-testid=chatgpt-map-canvas] button[aria-haspopup=dialog], button[aria-label="Expand map"], button[aria-label="Map attribution"]',
                )
              ) {
                stopResult();
                handle.scrollIntoView({ block: 'center', behavior: 'instant' });
                adapter.pointerOpenTrigger(handle);
                ipcRenderer.send(IPC_CHANNELS.providerReply, request.id, '', {
                  showOriginal: true,
                });
                return;
              }
              // Mistral opens its source list outside the projected reply.
              const showSources =
                provider === MISTRAL_ID &&
                handle.matches('button[type="button"]:not([aria-controls],[aria-expanded])') &&
                !handle.closest('pre,code,table,.markdown-container-style') &&
                /^sources$/i.test(getElementInnerText(handle).trim());
              activateWidgetControl(handle, value);
              if (showSources) {
                ipcRenderer.send(IPC_CHANNELS.providerReply, request.id, '', {
                  showOriginal: true,
                });
                return;
              }
            }
            scheduleImmediateLayout();
            break;
          }
          case 'result':
            showResult(request.value.key, request.value.inline);
            break;
          case 'control-options': {
            controlBusy = true;
            let options;
            try {
              options = await adapter.readControlOptions(request.value.kind);
            } finally {
              controlBusy = false;
            }
            report(false);
            ipcRenderer.send(IPC_CHANNELS.providerReply, request.id, '', { options });
            return;
          }
          case 'control-select': {
            controlBusy = true;
            try {
              await adapter.selectControl(request.value.kind, request.value.label);
            } finally {
              controlBusy = false;
            }
            lastState = '';
            break;
          }
        }
        report();
        ipcRenderer.send(IPC_CHANNELS.providerReply, request.id, '');
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        // A loading reply may disappear between the snapshot and the
        // switch. Report the surviving frame before completing the command
        // so the main process can retire just the missing selection.
        if (
          request.action === 'result' &&
          request.value.inline &&
          !resultNode &&
          earlierFrames.size &&
          adapter.privateState().verified
        ) {
          checkEarlierFrames();
          const { key } = request.value;
          const retained = [...earlierFrames.keys()].find(other => other !== key);
          if (retained) ipcRenderer.send(IPC_CHANNELS.providerResultClosed, { key, retained });
        }
        ipcRenderer.send(IPC_CHANNELS.providerReply, request.id, msg);
      }
    })();
  });

  ipcRenderer.on(IPC_CHANNELS.providerSnapshotAccepted, (_event, rawAck: unknown) => {
    const parsed = providerSnapshotAcceptedPayloadSchema.safeParse(rawAck);
    if (!parsed.success) return;
    const { routeKey, seq, recordId, rows } = parsed.data;
    const pending = pendingSnapshots.get(seq);
    for (const [key, entry] of pendingSnapshots.entries()) {
      if (key <= seq && entry.routeKey === routeKey) pendingSnapshots.delete(key);
    }
    if (pending?.routeKey !== routeKey) return;
    const existing = capturedArchives.get(recordId);
    capturedArchives.delete(recordId);
    const mergedTurnKeys = [...new Set([...(existing?.turnKeys ?? []), ...pending.turnKeys])].slice(
      -MAX_CONVERSATION_MESSAGES,
    );
    const mergedAssistantTexts = [
      ...new Set([...(existing?.assistantTexts ?? []), ...pending.assistantTexts]),
    ].slice(-MAX_CONVERSATION_MESSAGES);
    capturedArchives.set(recordId, {
      routeKey,
      messages: rows
        ? rows.map(row =>
            'source' in row
              ? (pending.messages[row.source] ?? '')
              : (existing?.messages[row.previous] ?? ''),
          )
        : existing
          ? mergeAcceptedFingerprints(existing.messages, pending.messages)
          : pending.messages,
      turnKeys: mergedTurnKeys,
      assistantTexts: mergedAssistantTexts,
    });
    if (capturedArchives.size > 16) {
      const oldest = capturedArchives.keys().next().value;
      if (oldest !== undefined) capturedArchives.delete(oldest);
    }
  });
  ipcRenderer.on(IPC_CHANNELS.providerCloseResult, () => {
    stopResult();
  });
  ipcRenderer.on(IPC_CHANNELS.providerFileCancel, () => {
    fileAttempt = null;
  });
  ipcRenderer.on(IPC_CHANNELS.providerCheck, () => {
    lastState = '';
    lastSnapshot = '';
    adapter.enablePrivate();
    report();
  });
  ipcRenderer.on(IPC_CHANNELS.providerFlush, (_event, rawFlush: unknown) => {
    const parsed = providerFlushPayloadSchema.safeParse(rawFlush);
    if (!parsed.success) return;
    const { flushId, recordId, checkOnly } = parsed.data;
    const outcome = report(true, true, flushId || undefined, recordId, Boolean(checkOnly));
    ipcRenderer.send(IPC_CHANNELS.providerFlushed, {
      flushId,
      sentSnapshot: outcome.sentSnapshot,
      ...(outcome.skippedReason ? { skippedReason: outcome.skippedReason } : {}),
    });
  });

  window.addEventListener('DOMContentLoaded', () => {
    window.addEventListener('offline', () => report(false));
    window.addEventListener('online', () => report(false));
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (resultNode?.isConnected) {
        layoutSignature = undefined;
        scheduleLayout();
      }
    });
    let refreshMessages = false;
    const mutationObserver = new MutationObserver(records => {
      // A removed reply no longer paints. Check for its replacement now,
      // before waiting for the next batch of streaming text.
      const removedEarlier =
        earlierFrames.size > 0 &&
        records.some(record => record.removedNodes.length > 0) &&
        [...earlierFrames.values()].some(({ root }) => !root.isConnected);
      if (!controlBusy && (removedEarlier || (resultNode && !resultNode.isConnected))) {
        if (scheduled) clearTimeout(scheduled);
        scheduled = null;
        refreshMessages = false;
        report();
        return;
      }
      adapter.syncRouteNodes();
      if (provider === GEMINI_ID) adapter.dismissSidebar();
      if (lastVerified && !adapter.privateState().verified) report(false);
      refreshMessages ||= !onlyClaudeStatus(records);
      scheduled ??= setTimeout(() => {
        scheduled = null;
        const readMessages = refreshMessages;
        refreshMessages = false;
        report(readMessages);
      }, 160);
    });
    mutationObserver.observe(document.documentElement, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'lang',
        'srcdoc',
        'sandbox',
        'aria-pressed',
        'aria-checked',
        'aria-selected',
        'aria-current',
        'aria-label',
        'aria-busy',
        'aria-disabled',
        'aria-hidden',
        'disabled',
        'data-state',
        'data-is-streaming',
        'hidden',
        'data-cds',
        'data-cds-row-title',
      ],
    });
    let ticks = 0;
    setInterval(() => {
      if (!triedEnable && (provider === MISTRAL_ID || adapter.composer())) {
        triedEnable = adapter.enablePrivate();
      }
      // Keep checking the privacy controls. Mutations already drive transcript
      // updates. A slower full check also catches CSS-only visibility changes.
      report(!lastSnapshot || ++ticks % 8 === 0);
    }, 1000);
    report();
  });
}
