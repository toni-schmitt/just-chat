import { ipcRenderer, webFrame } from 'electron';
import { CLAUDE_ID, GEMINI_ID, isProviderId, MISTRAL_ID } from '../shared/ids.ts';
import {
  estimateSnapshotMessageSize,
  IPC_CHANNELS,
  MAX_SNAPSHOT_BATCH,
  MAX_SNAPSHOT_BATCH_CHARS,
  MAX_SNAPSHOT_MESSAGE_CHARS,
  MAX_SNAPSHOT_TOTAL_CHARS,
  providerCommandRequestSchema,
  providerFlushPayloadSchema,
  providerFrameBoundPayloadSchema,
  providerFrameFailedPayloadSchema,
  providerSnapshotAcceptedPayloadSchema,
  type ProviderStatePayload,
} from '../shared/ipc.ts';
import { MAX_CONVERSATION_MESSAGES, type SnapshotMessage } from '../shared/models.ts';
import { nativeConversationKey, providerFor } from '../shared/providers.ts';
import {
  blockedSaveNotice,
  blockedSendNotice,
  downloadNotice,
  firstNonEmpty,
} from '../shared/strings.ts';
import { parseFrameLayout } from '../shared/widget-constants.ts';
import { isWidgetDocument } from '../shared/widget-frames.ts';
import { createAdapter, type FileCardInfo } from './dom-adapter.ts';
import {
  getElementInnerText,
  getElementTitle,
  hasCheckVisibility,
  isElement,
  isHTMLDialogElement,
  isHTMLIFrameElement,
  tryClickElement,
  tryHidePopover,
  tryShowPopover,
} from './dom-guards.ts';
import { themeAnswer } from './provider-theme.ts';
import {
  activateWidgetControl,
  collectWidget,
  containsWidgetControl,
  createWidgetIdRegistry,
  serializeWidgetLayout,
  watchWidgetImages,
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
  const frameStyles = __JC_FRAME_STYLES__;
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
  let layoutWatch: MutationObserver | null = null;
  let layoutTimer: ReturnType<typeof setTimeout> | null = null;
  let layoutSignature: string | undefined;
  let widgetControls: Map<number, WidgetControlHandle> | null = null;
  let projected = false;
  let missingSince: number | undefined;
  let nextLayoutAt = 0;

  const widgetIds = createWidgetIdRegistry();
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
  widgetIds.watchShadow = root => {
    layoutWatch?.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
  };

  function releaseFrame(entry: EmbeddedFrameState): void {
    entry.observer?.disconnect();
    entry.resize?.disconnect();
    if (entry.retry) clearTimeout(entry.retry);
    if (entry.reload) entry.node.removeEventListener('load', entry.reload);
    if (entry.token) {
      entry.node.contentWindow?.postMessage({ jcWidget: entry.token, stop: true }, '*');
    }
    if (entry.node.dataset['jcFrameSlot'] === entry.slot) delete entry.node.dataset['jcFrameSlot'];
    embeddedFrames.delete(entry.node);
  }

  function embeddedFrame(node: HTMLIFrameElement): EmbeddedFrameState | null {
    const url = node.hasAttribute('srcdoc') ? 'about:srcdoc' : node.src;
    const title = node.title;
    if (!isWidgetDocument(url, provider, title)) return null;
    let entry = embeddedFrames.get(node);
    if (entry && entry.url !== url) {
      releaseFrame(entry);
      entry = undefined;
    }
    if (!entry) {
      const created: EmbeddedFrameState = {
        node,
        url,
        slot: crypto.randomUUID(),
        handles: new Map(),
        attempts: 0,
      };
      created.reload = () => {
        releaseFrame(created);
        scheduleLayout();
      };
      node.addEventListener('load', created.reload);
      embeddedFrames.set(node, created);
      entry = created;
    }
    if (entry.unavailable) return null;
    const body = node.contentDocument?.body;
    if (body) {
      if (!entry.observer) {
        entry.observer = new MutationObserver(scheduleLayout);
        entry.observer.observe(body, {
          subtree: true,
          attributes: true,
          childList: true,
          characterData: true,
        });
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
      ipcRenderer.send(
        IPC_CHANNELS.providerFrameRequest,
        resultKey,
        entry.slot,
        url.startsWith('data:') ? 'data:text/html,' : url,
        frameToken,
        title,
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
    if (!resultNode || !isRecord(data) || (!data['jcProbe'] && !data['jcWidget'])) return;
    const currentResult = resultNode;
    const entry = [...embeddedFrames.values()].find(
      e => e.node.contentWindow === event.source && currentResult.contains(e.node),
    );
    if (!entry) return;
    if (typeof data['jcProbe'] === 'string' && !entry.token && data['slot'] === entry.slot) {
      ipcRenderer.send(IPC_CHANNELS.providerFrameConfirm, resultKey, entry.slot, data['jcProbe']);
    } else if (entry.token && data['jcWidget'] === entry.token && data['rebind'] === true) {
      entry.reload?.();
    } else if (entry.token && data['jcWidget'] === entry.token && data['unavailable'] === true) {
      entry.unavailable = true;
      entry.layout = null;
      entry.handles.clear();
      scheduleLayout();
    } else if (
      entry.token &&
      data['jcWidget'] === entry.token &&
      typeof data['layout'] === 'string' &&
      data['layout'].length <= 1600000
    ) {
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
        scheduleLayout();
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
        if (!entry.layout) {
          entry.unavailable = true;
          scheduleLayout();
        }
      }, 3500);
    }
  });

  ipcRenderer.on(IPC_CHANNELS.providerFrameFailed, (_event, rawPayload: unknown) => {
    const parsed = providerFrameFailedPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) return;
    const { slot, key, token } = parsed.data;
    const entry = [...embeddedFrames.values()].find(e => e.slot === slot);
    if (entry && key === resultKey && token === entry.token) {
      entry.unavailable = true;
      scheduleLayout();
    }
  });

  function reportLayout(): void {
    if (layoutTimer) clearTimeout(layoutTimer);
    layoutTimer = null;
    if (!resultNode?.isConnected || !resultKey) return;
    const started = performance.now();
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

  function stopResult(): void {
    closeFile();
    for (const entry of embeddedFrames.values()) releaseFrame(entry);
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
    restoreColors?.();
    restoreColors = null;
    resultNode = null;
    lastHeight = undefined;
    resultKey = '';
    adapter.closeResult();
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
    if (controlBusy && !forceSnapshot) {
      return { sentSnapshot: false, skippedReason: 'control-busy' };
    }
    let verified: boolean;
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
        ipcRenderer.send(IPC_CHANNELS.providerResultClosed, resultKey);
        stopResult();
      }
      if (!fileAttempt && !filePane && resultKey && (!state.verified || !adapter.resultOpen())) {
        const key = resultKey;
        stopResult();
        ipcRenderer.send(IPC_CHANNELS.providerResultClosed, key);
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
    const captured = adapter.snapshot(true);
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

  function guard(event: Event): void {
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
      try {
        switch (request.action) {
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
            if (!adapter.privateState().verified) throw new Error('Private mode is not verified.');
            lastState = '';
            break;
          case 'verify-now':
            if (!adapter.privateState().verified) throw new Error('Private mode is not verified.');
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
              const currentUrl = frameRef.node.hasAttribute('srcdoc')
                ? 'about:srcdoc'
                : frameRef.node.src;
              if (
                embeddedFrames.get(frameRef.node) !== frameRef ||
                frameRef.unavailable ||
                currentUrl !== frameRef.url
              ) {
                throw new Error('Control unavailable.');
              }
              if (frameRef.token) {
                frameRef.node.contentWindow?.postMessage(
                  { jcWidget: frameRef.token, control: handle.control, value },
                  '*',
                );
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
              // Mistral opens its source list outside the projected reply.
              const showSources =
                provider === MISTRAL_ID &&
                handle.matches('button[type="button"]:not([aria-controls],[aria-expanded])') &&
                !handle.closest('pre,code,table,.markdown-container-style') &&
                /^sources$/i.test(getElementInnerText(handle).trim());
              activateWidgetControl(handle, value);
              if (showSources) {
                ipcRenderer.send(IPC_CHANNELS.providerReply, request.id, '', { showSources });
                return;
              }
            }
            nextLayoutAt = 0;
            scheduleLayout();
            break;
          }
          case 'result': {
            stopResult();
            const { key, inline } = request.value;
            const node = adapter.showResult(key, inline);
            resultKey = key;
            if (inline) {
              resultNode = node;
              restoreColors = themeAnswer(
                node,
                frameStyles,
                choiceStyles,
                adapter.claudeStatusSelector,
              );
              layoutWatch = new MutationObserver(records => {
                if (!onlyClaudeStatus(records)) scheduleLayout();
              });
              layoutWatch.observe(node, {
                subtree: true,
                childList: true,
                attributes: true,
                characterData: true,
              });
              observer = new ResizeObserver(() => {
                reportHeight();
                scheduleLayout();
              });
              observer.observe(node);
              reportLayout();
            }
            break;
          }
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
  ipcRenderer.on(IPC_CHANNELS.providerCloseResult, stopResult);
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
