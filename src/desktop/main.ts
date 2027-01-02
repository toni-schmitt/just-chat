import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  app,
  BaseWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  Notification,
  session,
  shell,
  webContents,
  WebContentsView,
  webFrameMain,
  type DownloadItem,
  type Event as ElectronEvent,
  type Input,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type Session,
  type WebContents,
  type WebPreferences,
} from 'electron';
import * as z from 'zod';
import { sourceURL } from '../shared/answer-format.ts';
import {
  CHATGPT_ID,
  CLAUDE_ID,
  GEMINI_ID,
  MISTRAL_ID,
  type ConversationId,
  type ProviderId,
} from '../shared/ids.ts';
import {
  assembleSnapshotPayload,
  dockIconSchema,
  historyToggleArgsSchema,
  IPC_CHANNELS,
  maxProviderImageBytes,
  parseActionRequest,
  parseActionResult,
  providerBlockedPayloadSchema,
  providerBoundsArgsSchema,
  providerFileEndedPayloadSchema,
  providerFileOpeningPayloadSchema,
  providerFileReadyArgsSchema,
  providerFlushedPayloadSchema,
  providerFocusWidgetSchema,
  providerImageRequestSchema,
  providerReplyArgsSchema,
  providerResultClosedPayloadSchema,
  providerResultHeightArgsSchema,
  providerSnapshotPayloadSchema,
  providerStatePayloadSchema,
  providerWidgetLayoutArgsSchema,
  widgetFocusArgsSchema,
  widgetOffsetsArgsSchema,
  type ActionMap,
  type ActionName,
  type JustChatInvoke,
  type ProviderCommandRequest,
  type ProviderReplyData,
  type RawSnapshotMessage,
  type ShortcutCommand,
} from '../shared/ipc.ts';
import {
  composerControlKindSchema,
  DELIVERY_TIMEOUT_MS,
  isSeparatePanel,
  MAX_CONVERSATION_MESSAGES,
  MAX_CONVERSATION_TEXT,
  type AppScreen,
  type Bounds,
  type ChatMessage,
  type ComposerControl,
  type ComposerControlOption,
  type ConversationRecord,
  type CurrentSessionState,
  type PublicState,
  type SetupState,
  type ShellState,
  type SnapshotMessage,
} from '../shared/models.ts';
import {
  claudeSignInURL,
  isAuthURL,
  isProviderURL,
  nativeConversationKey,
  providerFor,
  PROVIDERS,
  type ProviderConfig,
} from '../shared/providers.ts';
import { draftLimit, savedContext } from '../shared/continuation.ts';
import {
  blockedSendNotice,
  downloadNotice,
  firstNonEmpty,
  matchesRenderedPrompt,
  previewError,
} from '../shared/strings.ts';
import { readAppearance, saveAppearance } from './appearance.ts';
import {
  alignSessionMessages,
  Archive,
  chatGPTReplyRows,
  type EchoRetryState,
  isExactSubmittedMatch,
  markdown,
  matchesSubmittedText,
  mergeSessionMessages,
  mergeSnapshot,
  newConversation,
  reconcileUserEchoes,
  recordSummary,
  restoreSubmittedText,
  turnOffset,
  validateMessages,
} from './archive.ts';
import { checkDockPackage, createDockIcon } from './dock-icon.ts';
import { createDownloadedPreview } from './downloaded-preview.ts';
import { createHistory, type HistoryController } from './history.ts';
import { HistoryIndex } from './history-index.ts';
import { requestDecision } from './network-policy.ts';
import { acceptsPreview, csvPreview, MAX_PREVIEW_BYTES, PreviewError } from './preview-file.ts';
import { Reply } from './reply.ts';
import { readSetup, saveSetup } from './setup.ts';
import { installedStoragePaths, projectStoragePaths } from './storage.ts';
import {
  loadPrivateProvidersHarness,
  loadSmokeHarness,
  type ActiveDelivery,
  type LiveSession,
  type RequestFailure,
  type SnapshotAckTarget,
  type StaleRouteEntry,
  type UnsavedCloseGuard,
} from './test-hooks.ts';
import {
  allowsWidgetNavigation,
  clearWidgetFrames,
  registerWidgetFrames,
  releaseWidgetFrame,
  widgetFrameBinding,
} from './widget-frames.ts';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    return error.code;
  }
  return undefined;
}

const SEND_WINDOW_MS = 30_000;
const distRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = path.resolve(distRoot, '..');
const appIcon = path.join(sourceRoot, 'assets', 'icon.png');
let dockIcon: ReturnType<typeof createDockIcon>;
const preloadPath = path.join(distRoot, 'preload', 'preload.cjs');
const providerPreloadPath = path.join(distRoot, 'preload', 'provider-preload.cjs');
const widgetScripts = {
  layout: readFileSync(path.join(distRoot, 'preload', 'widget-frame.js'), 'utf8'),
  size: readFileSync(path.join(distRoot, 'preload', 'widget-size.js'), 'utf8'),
  relay: readFileSync(path.join(distRoot, 'preload', 'widget-relay.js'), 'utf8'),
};
const accountControlScript = readFileSync(
  path.join(distRoot, 'preload', 'account-control.js'),
  'utf8',
);

const privateCheck = process.argv.includes('--test-private-providers');
const developmentRoot = app.isPackaged
  ? privateCheck
    ? mkdtempSync(path.join(app.getPath('temp'), 'just-chat-qa-'))
    : null
  : path.resolve(
      firstNonEmpty(process.env['JUST_CHAT_PROJECT_DIR'], path.join(sourceRoot, '.local')),
    );
const smoke = process.argv.includes('--smoke-test') && !app.isPackaged;
if (smoke || privateCheck || process.argv.includes('--check-package')) {
  process.on('uncaughtException', error => {
    console.error(error);
    process.exit(1);
  });
}
const liveCheck = process.argv.includes('--live-check') && !app.isPackaged;
const checks = ['--smoke-test', '--test-private-providers', '--live-check', '--check-package'];
const reviewCheck =
  privateCheck &&
  process.argv.includes('--sailfish') &&
  process.argv.includes('--review-after-check');
const hiddenCheck =
  !reviewCheck &&
  (smoke || privateCheck || liveCheck || process.argv.includes('--check-package')) &&
  !process.argv.includes('--show-window');
const offscreenCheck = hiddenCheck && (smoke || privateCheck || liveCheck);
const visualCheck =
  privateCheck && process.argv.includes('--sailfish') && process.argv.includes('--show-window');
const manualCheck = visualCheck && process.argv.includes('--manual-scroll');
const checkWindowOptions =
  hiddenCheck || visualCheck || reviewCheck
    ? {
        show: false,
        focusable: manualCheck,
        skipTaskbar: !manualCheck,
        ...(reviewCheck ? { opacity: 0 } : {}),
      }
    : {};
if ((hiddenCheck || visualCheck || reviewCheck) && process.platform === 'darwin') {
  app.setActivationPolicy('accessory');
}

const installed = installedStoragePaths({
  home: app.getPath('home'),
  windowsAppData: process.platform === 'win32' ? app.getPath('appData') : undefined,
});
const paths = developmentRoot ? projectStoragePaths(developmentRoot, smoke) : installed;
// Opt-in verification uses the installed app's account sessions and instance lock.
// All test conversations and diagnostics stay in the development workspace.
const { userData, sessionData } = privateCheck ? installed : paths;
const { logs, crashDumps } = paths;
const chats =
  privateCheck && developmentRoot
    ? path.join(developmentRoot, 'tooling', 'private-test-chats')
    : paths.chats;

for (const directory of [userData, sessionData, logs, crashDumps]) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
}
app.setName('Just Chat');
app.setPath('userData', userData);
app.setPath('sessionData', sessionData);
app.setPath('crashDumps', crashDumps);
app.setAppLogsPath(logs);
// On macOS momentum scrolls can move the scrolling layer independently of
// the embedded document's surface. Commit their offsets in the same frame.
if (process.platform === 'darwin') app.commandLine.appendSwitch('disable-threaded-scrolling');
app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('disable-background-networking');
if (!smoke && !liveCheck && !app.requestSingleInstanceLock()) {
  if (privateCheck) {
    console.error('Close the installed Just Chat window before checking its provider sessions.');
  }
  app.exit(privateCheck ? 1 : 0);
}
function revealWindow(): void {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
app.on('second-instance', (_event, argv) => {
  if (hiddenCheck || argv.some(arg => checks.includes(arg))) return;
  revealWindow();
});

interface AuthSession {
  readonly id: string;
  readonly provider: ProviderId;
  readonly view: WebContentsView;
  bounds: Bounds | null;
  loading: boolean;
  error: string;
}

interface GuestMountRequest {
  readonly provider: ProviderConfig;
  readonly ses: Session;
  readonly partition: string;
  readonly src: string;
  attaching?: boolean;
  readonly attached: (contents: WebContents) => void;
}

const archive = new Archive(chats);
let win: BaseWindow | null = null;
let shellView: WebContentsView | null = null;
let shellContents: WebContents | null = null;
let history: HistoryController | null = null;
let historySelection: ConversationId | null = null;
let current: LiveSession | null = null;
let screen: AppScreen = 'setup';
let setup: SetupState = { step: 'welcome', confirmed: [] };
let auth: AuthSession | null = null;
const historyIndex = new HistoryIndex();
let noticeId = 0;
let notice = '';
let lastError = '';
let allowQuit = false;
let shutdownInProgress = false;

function requestShutdown(event: ElectronEvent): void {
  if (allowQuit) return;
  event.preventDefault();
  if (shutdownInProgress) return;
  shutdownInProgress = true;
  flushCurrent()
    .then(() => {
      allowQuit = true;
      app.quit();
    })
    .catch((error: unknown) => {
      shutdownInProgress = false;
      notify(errorMessage(error), true);
    });
}
const configuredSessions = new Set<string>();
const fixtureSessions = new Set<ProviderId>();
const authPopups = new Set<number>();
const localPagePath = path.join(distRoot, 'renderer', 'index.html');
const localPage = pathToFileURL(localPagePath).href;

function requireWindow(): BaseWindow {
  if (!win || win.isDestroyed()) throw new Error('Application window is unavailable.');
  return win;
}

function requireShellContents(): WebContents {
  if (!shellContents || shellContents.isDestroyed()) {
    throw new Error('Application shell is unavailable.');
  }
  return shellContents;
}

function editableQuestion(target: LiveSession, text: string): string {
  const first = target.delivery?.retry?.continuation ?? target.continuation;
  if (first?.text !== text) return text;
  // Returning to a cached route restores the turns without a submission index.
  const index =
    target.lastSubmittedStart < 0
      ? target.sessionMessages.findLastIndex(message => message.role === 'user')
      : target.lastSubmittedStart;
  return index === 0 ? first.question : text;
}

function failedTurn(target: LiveSession): EchoRetryState | undefined {
  const index = target.sessionMessages.length - 1;
  const message = target.sessionMessages[index];
  const key = target.turnKeys[index];
  if (!key || message?.role !== 'user' || target.lastSubmittedStart !== index) return undefined;
  const retry = target.delivery?.missing ? target.delivery.retry : undefined;
  if (!target.accountChanged && !target.requestIssue && retry?.key !== key) return undefined;
  return { index, key, content: message.content };
}

function retryKind(
  target: LiveSession,
  failed: EchoRetryState | undefined,
): CurrentSessionState['retryKind'] {
  if (!failed) return null;
  return target.baseline.length && failed.index === 0 ? 'continuation' : 'message';
}

function providerReady(target: LiveSession | null): target is LiveSession {
  return Boolean(target?.verified && !target.crashed && !target.pageIssue);
}

function controlTarget(id: ConversationId): LiveSession {
  const target = current;
  if (
    screen !== 'provider' ||
    !providerReady(target) ||
    target.record.id !== id ||
    target.loading ||
    isSeparatePanel(target.panel) ||
    target.generating ||
    target.reply.writing ||
    target.sending
  ) {
    throw new Error('Controls aren’t available right now.');
  }
  return target;
}

function publicState(): PublicState {
  return { ...shellState(), records: historyIndex.records };
}

// History has a separate channel. Keep the archive out of streaming updates.
function shellState(): ShellState {
  const lastMsg = current?.record.messages.at(-1);
  const retry = current ? retryKind(current, failedTurn(current)) : null;
  const needsResend = Boolean(
    current?.accountChanged &&
    current.submittedText &&
    (current.delivery ?? lastMsg?.role === 'user'),
  );
  const limitUnanswered = Boolean(
    current?.verified &&
    current.usageLimit &&
    !current.generating &&
    !current.delivery &&
    current.submittedText &&
    lastMsg?.role === 'user' &&
    lastMsg.content === editableQuestion(current, current.submittedText),
  );
  const currentState: ShellState['current'] = current
    ? {
        id: current.record.id,
        sessionId: current.sessionId,
        provider: current.record.provider,
        title: current.record.title,
        verified: current.verified,
        overlay: current.overlay,
        evidence: current.evidence,
        loading: current.loading,
        messages: current.record.messages,
        liveKeys: current.liveKeys,
        panel: current.panel,
        fileTitle: current.fileTitle,
        ...(current.panel === 'file' && current.filePreview
          ? { filePreviewId: current.filePreview.id }
          : {}),
        ...(current.fileOpening ? { openingFile: current.resultKey } : {}),
        panelVersion: current.panelVersion,
        resultKey: current.resultKey,
        resultHeight: current.resultHeight,
        composerReady: current.composerReady,
        generating: current.generating || current.reply.writing,
        replyStatus: current.reply.status,
        stopKey: current.verified ? current.reply.stopKey : '',
        crashed: current.crashed,
        sending: current.sending,
        activity: current.verified && current.generating ? current.activity : '',
        usageLimit: current.verified ? current.usageLimit : '',
        controls: current.verified || current.overlay ? current.controls : [],
        providerIssue:
          current.pageIssue || (current.requestIssue === 'connection' ? 'connection' : ''),
        missingMessage:
          needsResend || limitUnanswered || current.requestIssue
            ? editableQuestion(current, current.submittedText)
            : current.delivery?.missing
              ? editableQuestion(current, current.delivery.text)
              : editableQuestion(current, current.reply.recovery),
        deliveryIssue:
          current.deliveryIssue ||
          (typeof current.requestIssue === 'object' && current.requestIssue.reason) ||
          (current.requestIssue === 'blocked'
            ? 'Just Chat couldn’t confirm private mode for this message.'
            : current.requestIssue === 'retry'
              ? 'Check whether your message arrived before sending it again.'
              : '') ||
          (current.accountChanged && retry === 'continuation'
            ? 'Your ChatGPT account changed. Choose which saved messages to include before sending again.'
            : needsResend
              ? 'Your ChatGPT account changed. Send your message again.'
              : ''),
        savedAt: current.savedAt,
        count: current.record.messages.length,
        baselineCount: current.baseline.length,
        retryKind: retry,
      }
    : null;

  return {
    providers: Object.values(PROVIDERS),
    screen,
    noticeId,
    notice,
    error: lastError,
    archivePath: archive.directory,
    appearance: nativeTheme.themeSource,
    setup,
    auth: auth
      ? {
          id: auth.id,
          provider: auth.provider,
          loading: auth.loading,
          error: auth.error,
          host: URL.parse(auth.view.webContents.getURL())?.hostname ?? '',
        }
      : null,
    current: currentState,
  };
}

function publish(): void {
  if (win && !win.isDestroyed() && shellContents && !shellContents.isDestroyed()) {
    const state = shellState();
    dockIcon?.setReplying(state.current?.generating ?? false);
    shellContents.send(IPC_CHANNELS.appState, state);
    history?.update();
  }
}

async function refresh(): Promise<void> {
  await historyIndex.load(archive, true);
  publish();
}

function updateSavedRecord(record: ConversationRecord): void {
  historyIndex.save(recordSummary(record));
  publish();
}

function notify(message: string, error = false): void {
  noticeId++;
  notice = error ? '' : message;
  lastError = error ? message : '';
  publish();
}

function fail(error: unknown): void {
  // A streaming reply can hit the same save error on every update.
  const message = errorMessage(error);
  if (message === lastError) publish();
  else notify(message, true);
}

function setVisible(): void {
  const target =
    auth ?? (screen === 'provider' && current?.panel === 'file' ? current.filePreview : null);
  if (!target || !win || win.isDestroyed() || !shellView || !shellContents) return;
  const bounds = target.bounds;
  if (!bounds) {
    target.view.setVisible(false);
    return;
  }
  const size = win.getContentSize();
  const width = size[0] ?? 0;
  const height = size[1] ?? 0;
  const zoom = shellContents.getZoomFactor();
  const x = Math.max(0, Math.round(bounds.x * zoom));
  const y = Math.max(0, Math.round(bounds.y * zoom));
  const right = Math.min(width, Math.round((bounds.x + bounds.width) * zoom));
  const bottom = Math.min(height, Math.round((bounds.y + bounds.height) * zoom));
  if (right <= x || bottom <= y) {
    target.view.setVisible(false);
    return;
  }
  const layers = win.contentView.children;
  if (layers.indexOf(target.view) < layers.indexOf(shellView)) {
    win.contentView.addChildView(target.view, layers.indexOf(shellView) + 1);
  }
  target.view.setBounds({ x, y, width: right - x, height: bottom - y });
  target.view.setVisible(true);
}

ipcMain.on(IPC_CHANNELS.appDockIcon, (event, raw: unknown) => {
  if (!dockIcon || !isLocalSender(event)) return;
  const parsed = dockIconSchema.safeParse(raw);
  if (parsed.success) dockIcon.select(parsed.data);
});

// Native child views sit above the shell DOM, including dialogs and popovers.
ipcMain.on(IPC_CHANNELS.appProviderBounds, (event, rawId: unknown, rawBounds: unknown) => {
  const target = auth ?? current?.filePreview ?? null;
  if (!isLocalSender(event) || !target) return;
  const parsed = providerBoundsArgsSchema.safeParse([rawId, rawBounds]);
  if (!parsed.success) return;
  const [id, bounds] = parsed.data;
  if (target.id !== id) return;
  target.bounds = bounds;
  setVisible();
});

// All live answers share the original provider guest. Scrolling moves the
// guest and the transcript together. Only changes between answers need IPC.
ipcMain.on(IPC_CHANNELS.appWidgetOffsets, (event, ...args: unknown[]) => {
  if (!isLocalSender(event) || !current?.verified || current.panel !== 'inline') return;
  const parsed = widgetOffsetsArgsSchema.safeParse(args);
  if (!parsed.success) return;
  const [sessionId, version, offsets] = parsed.data;
  if (current.sessionId !== sessionId || current.panelVersion !== version) return;
  const keys = new Set(Object.values(current.liveKeys));
  if (offsets.some(frame => !keys.has(frame.key))) return;
  current.contents.send(IPC_CHANNELS.providerWidgetOffsets, offsets);
});

function widgetFocusRequest(event: IpcMainInvokeEvent, args: unknown[]) {
  if (
    !isLocalSender(event) ||
    screen !== 'provider' ||
    !current?.verified ||
    current.panel !== 'inline'
  )
    return;
  const parsed = widgetFocusArgsSchema.safeParse(args);
  if (!parsed.success) return;
  const [sessionId, version, key] = parsed.data;
  // An earlier guide keeps its own binding when a later reply is selected.
  const frame = widgetFrameBinding(current, key);
  if (
    current.sessionId !== sessionId ||
    !Object.values(current.liveKeys).includes(key) ||
    frame?.version !== version
  )
    return;
  return { target: current, key, slot: frame.slot };
}

ipcMain.handle(IPC_CHANNELS.appFocusWidget, async (event, ...args: unknown[]) => {
  const request = widgetFocusRequest(event, args);
  if (!request) return false;
  const { target, key, slot } = request;
  const reply = await providerCommand(target, 'prepare-widget-focus', { key, slot });
  return reply?.canFocusWidget === true && widgetFocusRequest(event, args)?.slot === slot;
});

ipcMain.on(IPC_CHANNELS.appFocusProvider, event => {
  const target = auth ?? current?.filePreview ?? null;
  if (!isLocalSender(event)) return;
  if (target) {
    if (target.view.getVisible()) target.view.webContents.focus();
  } else if (screen === 'provider' && current && isSeparatePanel(current.panel)) {
    current.contents.focus();
  }
});

ipcMain.on(IPC_CHANNELS.appHistoryToggle, (event, rawOpen: unknown, rawAnchor: unknown) => {
  if (!isLocalSender(event)) return;
  const parsed = historyToggleArgsSchema.safeParse([rawOpen, rawAnchor]);
  if (!parsed.success) return;
  if (screen === 'setup' || auth || !history) {
    // The shell may still be waiting for an open request sent before sign-in.
    event.sender.send(IPC_CHANNELS.appHistoryVisibility, false);
    return;
  }
  const [open, anchor] = parsed.data;
  void history.setOpen(open, { anchor, restoreFocus: !open });
});

ipcMain.on(IPC_CHANNELS.appHistoryAction, (event, rawName: unknown, rawValue: unknown) => {
  history?.action(event, rawName, rawValue);
});

function shellShortcut(command: ShortcutCommand): void {
  if (!win || win.isDestroyed() || !shellContents || shellContents.isDestroyed()) return;
  // Reveal the shell before New chat tries to focus a provider card.
  if (command === 'new') void history?.setOpen(false);
  shellContents.focus();
  shellContents.send(IPC_CHANNELS.appShortcut, command);
}

function handleShellShortcut(event: ElectronEvent, input: Input, fromProvider = false): void {
  if (input.type !== 'keyDown' || input.alt || input.shift) return;
  const modifier = process.platform === 'darwin' ? input.meta : input.control;
  const key = input.key.toLowerCase();
  if (modifier && (key === 'k' || key === 'n')) {
    event.preventDefault();
    shellShortcut(key === 'k' ? 'search' : 'new');
  } else if (key === 'f6' && fromProvider) {
    event.preventDefault();
    shellShortcut('toolbar');
  }
}

function isLocalSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return (
    shellContents !== null &&
    event.sender === shellContents &&
    event.senderFrame === shellContents.mainFrame &&
    event.senderFrame.url === localPage
  );
}

function isCurrentSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return (
    current !== null &&
    event.sender === current.contents &&
    event.senderFrame === event.sender.mainFrame &&
    isProviderURL(providerFor(current.record.provider), event.senderFrame.url)
  );
}

// Only retry photos already displayed by this ChatGPT document. The public
// image service does not allow the page to read its pixels through a canvas.
ipcMain.handle(IPC_CHANNELS.providerImage, async (event, raw: unknown) => {
  const target = current;
  const parsed = providerImageRequestSchema.safeParse(raw);
  if (!parsed.success || !isCurrentSender(event) || target?.record.provider !== CHATGPT_ID) return;
  const { key, url } = parsed.data;
  const version = target.panelVersion;
  const active = () =>
    current === target &&
    target.verified &&
    target.resultKey === key &&
    target.panelVersion === version &&
    target.replyPhotos.has(url);
  if (!active()) return;
  try {
    const response = await target.contents.session.fetch(url, {
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (
      !response.ok ||
      !response.body ||
      !/^image\/(?:png|jpeg|webp|avif|gif)(?:;|$)/i.test(response.headers.get('content-type') ?? '')
    ) {
      await response.body?.cancel();
      return;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const stream: AsyncIterable<unknown> = response.body;
    for await (const chunk of stream) {
      if (!(chunk instanceof Uint8Array)) return;
      size += chunk.byteLength;
      if (!active() || size > maxProviderImageBytes) return;
      chunks.push(chunk);
    }
    return active() ? Buffer.concat(chunks, size) : undefined;
  } catch {
    // Keep the description and Original fallback for unavailable photos.
    return;
  }
});

function finishFileAttempt(target: LiveSession): void {
  target.fileOpening = null;
  target.fileDownload = null;
  if (!target.contents.isDestroyed()) target.contents.send(IPC_CHANNELS.providerFileCancel);
}

const previewSizeError = 'This file is too large to preview. Ask for a copy under 8 MB.';

function previewDownload(event: ElectronEvent, item: DownloadItem, contents: WebContents): void {
  const target = current;
  if (target?.contents !== contents || screen !== 'provider') {
    event.preventDefault();
    return;
  }
  const kind = target.fileOpening;
  if (!kind || target.fileDownload) {
    event.preventDefault();
    notify(downloadNotice);
    return;
  }
  const title = item.getFilename();
  const oversized = item.getTotalBytes() > MAX_PREVIEW_BYTES;
  if (oversized || !acceptsPreview(kind, title, item.getMimeType())) {
    event.preventDefault();
    finishFileAttempt(target);
    notify(
      oversized
        ? previewSizeError
        : 'Just Chat can’t preview this file or save it. Ask for a new copy.',
    );
    return;
  }
  let directory: string;
  try {
    directory = mkdtempSync(path.join(app.getPath('temp'), 'just-chat-preview-'));
  } catch {
    event.preventDefault();
    finishFileAttempt(target);
    notify(previewError);
    return;
  }
  const filename = path.join(directory, 'preview');
  const key = target.resultKey;
  const download = {
    cancel: () => {
      item.cancel();
    },
  };
  target.fileDownload = download;
  item.setSavePath(filename);
  item.on('updated', () => {
    if (item.getReceivedBytes() > MAX_PREVIEW_BYTES) item.cancel();
  });
  const deadline = setTimeout(() => {
    download.cancel();
  }, 30000);
  const stillOpen = (): boolean =>
    current === target && target.resultKey === key && target.fileDownload === download;
  item.once('done', (_event, status) => {
    clearTimeout(deadline);
    download.cancel = () => undefined;
    void (async () => {
      try {
        if (!stillOpen()) return;
        if (item.getReceivedBytes() > MAX_PREVIEW_BYTES) throw new PreviewError(previewSizeError);
        if (status !== 'completed') throw new PreviewError(previewError);
        const body = await readFile(filename);
        if (!stillOpen()) return;
        const preview = createDownloadedPreview(
          requireWindow(),
          kind === 'csv' ? csvPreview(body) : body,
          offscreenCheck,
        );
        target.filePreview = preview;
        preview.view.webContents.on('before-input-event', (event, input) => {
          handleShellShortcut(event, input, true);
        });
        await preview.ready;
        if (!stillOpen()) return;
        finishFileAttempt(target);
        target.panel = 'file';
        target.fileTitle = title.slice(0, 120);
        publish();
      } catch (error: unknown) {
        if (stillOpen()) {
          target.filePreview?.close();
          target.filePreview = null;
          finishFileAttempt(target);
          notify(error instanceof PreviewError ? error.message : previewError);
        }
      } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => undefined);
      }
    })();
  });
}

function awaitingSubmission(target: LiveSession): boolean {
  return (
    target.sentDocumentVersion === target.documentVersion &&
    (hasActiveDelivery(target) ||
      (target.lastSubmittedStart === target.sessionMessages.length - 1 &&
        target.sessionMessages.at(-1)?.role === 'user' &&
        Date.now() - target.sentAt < 10000))
  );
}

function reportRequestIssue(target: LiveSession, issue: RequestFailure): void {
  target.requestIssue = issue;
  if (target.delivery) {
    clearTimeout(target.delivery.timer);
    target.delivery.missing = true;
    target.sending = false;
  }
  publish();
}

function getSession(provider: ProviderConfig): Session {
  const partition = `persist:just-chat-${provider.id}`;
  const ses = session.fromPartition(partition, { cache: false });
  if (!configuredSessions.has(partition)) {
    configuredSessions.add(partition);
    // The adapter recognizes English controls. Set Accept-Language before creating any views.
    ses.setUserAgent(ses.getUserAgent(), 'en-US,en');
    ses.setPermissionRequestHandler((_contents, _permission, callback) => {
      callback(false);
    });
    ses.setPermissionCheckHandler(() => false);
    ses.on('will-download', previewDownload);
    ses.webRequest.onCompleted(details => {
      if (current?.record.provider === provider.id) current.sendRequests.delete(details.id);
      if (
        provider.id === CHATGPT_ID &&
        current &&
        current.contents.id === details.webContentsId &&
        details.resourceType === 'image' &&
        details.statusCode === 200 &&
        providerImageRequestSchema.shape.url.safeParse(details.url).success
      ) {
        const photos = current.replyPhotos;
        photos.add(details.url);
        const oldest = photos.values().next().value;
        if (photos.size > 256 && oldest) photos.delete(oldest);
      }
    });
    ses.webRequest.onErrorOccurred(details => {
      const target = current;
      if (target?.record.provider !== provider.id || !target.sendRequests.delete(details.id))
        return;
      if (
        /^net::ERR_(?:FAILED|INTERNET_DISCONNECTED|NETWORK_CHANGED|NETWORK_UNREACHABLE|CONNECTION_\w+|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED|NAME_NOT_RESOLVED|TIMED_OUT|ADDRESS_UNREACHABLE)$/.test(
          details.error,
        )
      ) {
        reportRequestIssue(target, 'connection');
      }
    });
    ses.webRequest.onBeforeRequest(
      { urls: provider.hosts.map(host => `https://${host}/*`) },
      (details, callback) => {
        void (async () => {
          const target = current;
          const sameSession =
            target?.record.provider === provider.id && details.webContentsId === target.contents.id;
          const currentUrl = sameSession ? target.contents.getURL() : '';
          const isMainFrame = details.frame
            ? details.frame.parent === null &&
              (!sameSession || details.frame === target.contents.mainFrame)
            : details.resourceType === 'mainFrame';
          if (
            sameSession &&
            isMainFrame &&
            details.resourceType === 'mainFrame' &&
            !target.verified &&
            (isSignInURL(provider, details.url) || isProviderAuthStepURL(provider, details.url))
          ) {
            target.signInNavigation = true;
          }
          const signingIn =
            details.webContentsId !== undefined &&
            (details.webContentsId === auth?.view.webContents.id ||
              authPopups.has(details.webContentsId) ||
              (sameSession &&
                !target.verified &&
                (isSignInURL(provider, currentUrl) ||
                  isProviderAuthStepURL(provider, currentUrl) ||
                  target.nativeKey.startsWith('auth:') ||
                  target.signInNavigation)));
          const submission = sameSession && awaitingSubmission(target) ? target.sentAt : null;
          let result = requestDecision(provider, details, sameSession && target.verified, {
            signingIn,
          });
          // For Gemini, synchronously confirm live main-frame Temporary Chat state before
          // releasing any generation/write RPC so a recent mode-off transition cannot slip through.
          if (
            !result.cancel &&
            provider.id === GEMINI_ID &&
            sameSession &&
            target.verified &&
            requestDecision(provider, details, false, { signingIn }).cancel
          ) {
            const documentVersion = target.documentVersion;
            const recordId = target.record.id;
            const isVerified = (session: LiveSession): boolean => session.verified;
            try {
              await providerCommand(target, 'verify-now');
              if (
                current !== target ||
                target.record.id !== recordId ||
                target.documentVersion !== documentVersion ||
                !isVerified(target)
              ) {
                result = {
                  cancel: true,
                  reason: blockedSendNotice,
                };
              }
            } catch {
              if (
                current === target &&
                target.record.id === recordId &&
                target.documentVersion === documentVersion
              ) {
                target.verified = false;
                publish();
              }
              result = {
                cancel: true,
                reason: blockedSendNotice,
              };
            }
          }
          // The first turn can replace a provider's header during an in-page navigation.
          // Hold the original request only for the verified document that initiated send.
          if (
            result.cancel &&
            sameSession &&
            target.documentVersion === target.sentDocumentVersion &&
            (target.sending || Boolean(target.verificationTimer)) &&
            Date.now() - target.sentAt < SEND_WINDOW_MS + 10_000 &&
            !target.verified &&
            !requestDecision(provider, details, true).cancel
          ) {
            const documentVersion = target.documentVersion;
            const recordId = target.record.id;
            const isVerified = (session: LiveSession): boolean => session.verified;
            try {
              await providerCommand(target, 'verify');
              if (
                current === target &&
                target.record.id === recordId &&
                target.documentVersion === documentVersion &&
                isVerified(target)
              ) {
                result = requestDecision(provider, details, true);
              }
            } catch {
              /* A missing indicator leaves the request blocked. */
            }
          }
          callback({ cancel: result.cancel });
          // A provider can make the same request while opening a chat or adding saved
          // messages. Only associate it with the send that was active when it started.
          const forSend =
            target &&
            current === target &&
            submission === target.sentAt &&
            awaitingSubmission(target);
          if (forSend && !result.cancel && requestDecision(provider, details, false).cancel) {
            target.sendRequests.add(details.id);
          }
          if (
            result.reason &&
            !auth &&
            screen === 'provider' &&
            current &&
            details.webContentsId === current.contents.id
          ) {
            if (!requestDecision(provider, details, true).cancel) {
              if (forSend) reportRequestIssue(target, 'blocked');
            } else if (forSend) {
              // Keep the reason through a local echo. The original request
              // can still get a reply after a retry was blocked.
              reportRequestIssue(target, { reason: result.reason });
            } else {
              notify(result.reason);
            }
          }
        })();
      },
    );
  }
  return ses;
}

interface PendingDeleteState {
  session: LiveSession | null;
  suppressed: {
    readonly revision: number;
    readonly record: ConversationRecord;
    readonly ack?: SnapshotAckTarget;
    readonly clearsOverflowId?: string;
  } | null;
  deferredAck: {
    readonly session: LiveSession;
    readonly revision: number;
    readonly ack: SnapshotAckTarget;
  } | null;
}

const pendingDeletes = new Map<ConversationId, PendingDeleteState>();
const deletedRecordIds = new Set<ConversationId>();
const committedTitles = new Map<ConversationId, string>();

function recordSuppressedSave(
  pendingDelete: PendingDeleteState,
  target: LiveSession,
  revision: number,
  record: ConversationRecord,
  ack?: SnapshotAckTarget,
  clearsOverflowId?: string,
): void {
  if (!pendingDelete.suppressed || revision > pendingDelete.suppressed.revision) {
    pendingDelete.session = target;
    pendingDelete.suppressed = {
      revision,
      record,
      ...(ack ? { ack } : {}),
      ...(clearsOverflowId !== undefined ? { clearsOverflowId } : {}),
    };
  }
}

function isDeletionBlocked(id: ConversationId): boolean {
  return pendingDeletes.has(id) || deletedRecordIds.has(id);
}

function hasActiveDelivery(target: LiveSession): boolean {
  return target.sending || (target.delivery !== null && !target.delivery.missing);
}

// Keep an unconfirmed prompt editable elsewhere. Only its original chat
// can confirm it, after the turns that were present at submission.
function deliveryForRecord({ delivery, record }: LiveSession): ActiveDelivery | null {
  if (
    delivery?.authRecovery ||
    (delivery?.routeRecovery && delivery.routeRecovery.id !== record.id)
  ) {
    return null;
  }
  return delivery;
}

const MAX_STALE_ROUTE_TRANSCRIPTS = 8;
const MAX_STALE_TURN_KEYS = 512;

function setStaleTurnKey(
  target: LiveSession,
  key: string,
  entry: {
    readonly originRouteKey: string | null;
    readonly contentOnly: boolean;
    readonly content?: string;
  },
): void {
  target.staleTurnKeys.delete(key);
  target.staleTurnKeys.set(key, entry);
  while (target.staleTurnKeys.size > MAX_STALE_TURN_KEYS) {
    const oldest = target.staleTurnKeys.keys().next().value;
    if (oldest === undefined) break;
    target.staleTurnKeys.delete(oldest);
  }
}

function isPersistentRouteKey(key: string): boolean {
  return (
    key !== 'new' && key !== 'temporary' && !key.startsWith('other:') && !key.startsWith('auth:')
  );
}

function isProviderSignInPath(pathname: string): boolean {
  return /^\/(?:login|logout|signup|signin|auth|oauth|api\/auth)(?:\/|$)/i.test(pathname);
}

function isProviderAuthStepPath(pathname: string): boolean {
  return /^\/(?:magic[-_]link|verify|callback|sso)(?:\/|$)/i.test(pathname);
}

function isProviderAuthStepURL(provider: ProviderConfig, url: string): boolean {
  if (!isProviderURL(provider, url)) return false;
  try {
    return isProviderAuthStepPath(new URL(url).pathname);
  } catch {
    return false;
  }
}

function isSignInURL(provider: ProviderConfig, url: string): boolean {
  if (isAuthURL(url)) return true;
  if (!isProviderURL(provider, url)) return false;
  try {
    return isProviderSignInPath(new URL(url).pathname);
  } catch {
    return false;
  }
}

function isCommittedProviderDocument(target: LiveSession): boolean {
  // Chromium keeps the requested URL on its error page, which has no provider preload.
  if (target.contents.isDestroyed() || target.pageIssue === 'load') return false;
  const provider = providerFor(target.record.provider);
  const url = target.contents.getURL();
  return (
    isProviderURL(provider, url) &&
    !isSignInURL(provider, url) &&
    !isProviderAuthStepURL(provider, url) &&
    !target.nativeKey.startsWith('auth:')
  );
}

function isProviderDocument(target: LiveSession, allowPendingNavigation = false): boolean {
  if (target.signInNavigation || (!allowPendingNavigation && target.pendingNavigation)) {
    return false;
  }
  return isCommittedProviderDocument(target);
}

function persistedConversationSignature(messages: readonly ChatMessage[]): string {
  return JSON.stringify(
    messages.map(m =>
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

function buildUnsavedCloseGuard(record: ConversationRecord): UnsavedCloseGuard {
  return {
    recordId: record.id,
    baselineSignature: persistedConversationSignature(record.messages),
    baselineCount: record.messages.length,
  };
}

function recordSatisfiesUnsavedCloseGuard(
  saved: ConversationRecord,
  guard: UnsavedCloseGuard,
): boolean {
  if (saved.id !== guard.recordId) return false;
  if (saved.messages.length < guard.baselineCount) return false;
  return persistedConversationSignature(saved.messages) !== guard.baselineSignature;
}

const nativeShowMessageBoxDescriptor = Object.getOwnPropertyDescriptor(dialog, 'showMessageBox');

function canPromptMessageBox(): boolean {
  if (!win || win.isDestroyed()) return false;
  if (hiddenCheck || visualCheck || reviewCheck) {
    return (
      win.isVisible() ||
      Object.getOwnPropertyDescriptor(dialog, 'showMessageBox')?.value !==
        nativeShowMessageBoxDescriptor?.value
    );
  }
  if (process.platform === 'darwin' && app.isHidden()) app.show();
  revealWindow();
  return true;
}

const CHAT_UPDATING_NOTICE = 'The chat was still updating and could not be saved.';
const CHAT_STOPPED_NOTICE =
  'The website stopped responding. Your saved messages are in History, but the latest ones may be missing.';
const ARCHIVE_LIMIT_NOTICE = 'A saved chat can hold up to 2,000 messages or 2,000,000 characters.';

async function confirmOrRejectUnsavedClose(
  reason: string | null,
  archiveFull: boolean,
): Promise<void> {
  if (win && canPromptMessageBox()) {
    const answer = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Stay here', 'Discard unsaved text'],
      defaultId: 0,
      cancelId: 0,
      message: 'Discard all unsaved text?',
      detail: archiveFull
        ? `${ARCHIVE_LIMIT_NOTICE} Messages already saved will stay in History.`
        : 'If you leave now, you’ll lose the latest changes. Saved messages will stay in History.',
    });
    if (answer.response === 1) return;
  }
  throw new Error(reason ?? (archiveFull ? ARCHIVE_LIMIT_NOTICE : CHAT_UPDATING_NOTICE));
}

function pushStaleRouteTranscript(
  target: LiveSession,
  originRouteKey: string | null,
  transcript: readonly (readonly [string, string])[],
): void {
  if (!transcript.length) return;
  const last = transcript.at(-1);
  const endsInFailedPrompt =
    target.requestIssue !== '' &&
    last?.[0] === 'user' &&
    isExactSubmittedMatch(last[1], target.submittedText);
  target.staleRouteTranscripts.push({ originRouteKey, transcript, endsInFailedPrompt });
  if (target.staleRouteTranscripts.length > MAX_STALE_ROUTE_TRANSCRIPTS) {
    target.staleRouteTranscripts.splice(
      0,
      target.staleRouteTranscripts.length - MAX_STALE_ROUTE_TRANSCRIPTS,
    );
  }
}

interface StaleRouteTurnMatch {
  readonly matched: boolean;
  readonly originRouteKey: string | null;
  readonly staleIndices: readonly number[];
  readonly hasStaleAssistant: boolean;
  readonly establishedNativeAssistantIndices: ReadonlySet<number>;
}

const EMPTY_INDEX_SET: ReadonlySet<number> = new Set<number>();

function matchesAnyStaleRouteContent(
  content: string,
  staleTranscripts: readonly StaleRouteEntry[],
  routeKey: string,
): boolean {
  if (!content) return false;
  for (const entry of staleTranscripts) {
    if (entry.originRouteKey !== null && entry.originRouteKey === routeKey) continue;
    for (const [sRole, sContent] of entry.transcript) {
      if (!sContent) continue;
      if (content === sContent) return true;
      if (sRole === 'assistant') {
        const overlapLen = Math.min(content.length, sContent.length);
        if (
          (content.startsWith(sContent) || sContent.startsWith(content)) &&
          (content.startsWith(sContent) || overlapLen >= 16)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function isRouteAssistantOverlappingStale(
  content: string,
  staleTranscripts: readonly StaleRouteEntry[],
  routeKey: string,
): boolean {
  return staleTranscripts.some(
    e =>
      (e.originRouteKey === null || e.originRouteKey !== routeKey) &&
      e.transcript.some(
        ([sRole, sContent]) =>
          sRole === 'assistant' &&
          sContent.length > 0 &&
          (content === sContent || content.startsWith(sContent) || sContent.startsWith(content)),
      ),
  );
}

function repeatsOutgoingExchange(target: LiveSession, question: string, answer: string): boolean {
  for (const { originRouteKey, transcript } of target.staleRouteTranscripts) {
    if (originRouteKey === target.nativeKey) continue;
    for (const [i, [role, content]] of transcript.entries()) {
      if (role !== 'user' || content !== question) continue;
      const reply = transcript[i + 1];
      if (
        reply?.[0] === 'assistant' &&
        reply[1] &&
        (answer.startsWith(reply[1]) || reply[1].startsWith(answer))
      ) {
        return true;
      }
    }
  }
  return false;
}

// ChatGPT can rebuild earlier exchanges as it shows the next question. Use that
// send to locate the visible rows, but never claim the new answer by position.
function remountedChatGPTPrefix(
  target: LiveSession,
  incoming: readonly RawSnapshotMessage[],
  delivery: ActiveDelivery | null,
  ownedKeys: ReadonlySet<string>,
): number {
  const start = target.lastSubmittedStart;
  if (
    target.record.provider !== CHATGPT_ID ||
    !target.staleRouteTranscripts.length ||
    target.sentDocumentVersion !== target.documentVersion ||
    start < 2
  )
    return 0;
  const count = incoming.findLastIndex(message => message.role === 'user');
  const prompt = incoming[count];
  if (
    count < 2 ||
    count > start ||
    !incoming[count - 1]?.completeTurn ||
    !prompt?.turnKey ||
    !isExactSubmittedMatch(prompt.content, target.submittedText)
  )
    return 0;
  if (delivery) {
    if (
      delivery.start !== start ||
      start !== target.sessionMessages.length ||
      ownedKeys.has(prompt.turnKey) ||
      matchesAnyStaleRouteContent(prompt.content, target.staleRouteTranscripts, target.nativeKey)
    )
      return 0;
  } else if (target.turnKeys[start] !== prompt.turnKey) return 0;

  for (let i = 0; i < count; i++) {
    const row = incoming[i];
    const index = start - count + i;
    const saved = target.sessionMessages[index];
    if (!row?.turnKey || saved?.role !== row.role || saved.content !== row.content) return 0;
    const key = target.turnKeys[index];
    if (key === row.turnKey) continue;
    if (
      ownedKeys.has(row.turnKey) ||
      key?.includes(`/${row.role}/`) ||
      row.turnKey.includes(`/${row.role}/`)
    )
      return 0;
  }
  return count;
}

function matchingStaleRouteTurns(
  incoming: readonly { role: string; content: string }[],
  incomingTurnKeys: readonly (string | undefined)[],
  staleTranscripts: readonly StaleRouteEntry[],
  routeKey: string,
  firstUserOwnedByRoute: boolean,
  firstUserMatchesPending: boolean,
  ownedIndices: ReadonlySet<number>,
  establishedOwnedAssistantIndices: ReadonlySet<number>,
  hasEstablishedExchange: boolean,
  firstRouteUserContent: string | undefined,
): StaleRouteTurnMatch {
  if (!incoming.length || !staleTranscripts.length) {
    return {
      matched: false,
      originRouteKey: null,
      staleIndices: [],
      hasStaleAssistant: false,
      establishedNativeAssistantIndices: EMPTY_INDEX_SET,
    };
  }
  const allOwnedByRoute = incoming.every((msg, idx) =>
    msg.role === 'user' ? ownedIndices.has(idx) : establishedOwnedAssistantIndices.has(idx),
  );
  if (allOwnedByRoute) {
    return {
      matched: false,
      originRouteKey: null,
      staleIndices: [],
      hasStaleAssistant: false,
      establishedNativeAssistantIndices: EMPTY_INDEX_SET,
    };
  }
  const firstTurnOwnedByRoute = firstUserOwnedByRoute || establishedOwnedAssistantIndices.has(0);
  const allIndices = incoming.map((_, i) => i);
  const anyAssistant = incoming.some(m => m.role === 'assistant');
  const establishedNativeAssistantIndices = new Set<number>();
  for (const entry of staleTranscripts) {
    if (entry.originRouteKey !== null && entry.originRouteKey === routeKey) continue;
    const stale = entry.transcript;
    if (!firstTurnOwnedByRoute && incoming.length <= stale.length) {
      let cursor = 0;
      for (const [role, content] of stale) {
        const next = incoming[cursor];
        if (next?.role === role && next.content === content) {
          cursor++;
          if (cursor === incoming.length) {
            return {
              matched: true,
              originRouteKey: entry.originRouteKey,
              staleIndices: allIndices,
              hasStaleAssistant: anyAssistant,
              establishedNativeAssistantIndices: EMPTY_INDEX_SET,
            };
          }
        }
      }
    }
    // A retry can return the prompt and its first reply together. Without a
    // new send, that same pair is still a delayed update from the old chat.
    const retry = entry.endsInFailedPrompt && firstUserMatchesPending && incoming.length === 2;
    if (
      !retry &&
      !firstTurnOwnedByRoute &&
      !establishedOwnedAssistantIndices.has(incoming.length - 1) &&
      incoming.length >= 2 &&
      incoming.length - 1 <= stale.length &&
      stale.at(-1)?.[0] === 'user' &&
      incoming.at(-1)?.role === 'assistant'
    ) {
      const prefixLen = incoming.length - 1;
      const startOffset = stale.length - prefixLen;
      let suffixMatches = true;
      for (let i = 0; i < prefixLen; i++) {
        const msg = incoming[i];
        const prev = stale[startOffset + i];
        if (!msg || prev?.[0] !== msg.role || prev[1] !== msg.content) {
          suffixMatches = false;
          break;
        }
      }
      if (suffixMatches) {
        return {
          matched: true,
          originRouteKey: entry.originRouteKey,
          staleIndices: allIndices,
          hasStaleAssistant: true,
          establishedNativeAssistantIndices: EMPTY_INDEX_SET,
        };
      }
    }
    if (
      !firstTurnOwnedByRoute &&
      !establishedOwnedAssistantIndices.has(incoming.length - 1) &&
      incoming.length <= stale.length
    ) {
      const tailIndex = incoming.length - 1;
      const tail = incoming[tailIndex];
      if (tail?.role === 'assistant') {
        for (let start = 0; start <= stale.length - incoming.length; start++) {
          const staleTail = stale[start + tailIndex];
          if (staleTail?.[0] !== 'assistant' || staleTail[1].length === 0) continue;
          const exact = tail.content === staleTail[1];
          const extendsStale = tail.content.startsWith(staleTail[1]);
          const prefixOfStale =
            staleTail[1].startsWith(tail.content) &&
            ((tailIndex > 0 && !firstUserMatchesPending) || tail.content.length >= 16);
          if (!exact && !extendsStale && !prefixOfStale) continue;
          let prefixMatches = true;
          for (let i = 0; i < tailIndex; i++) {
            const msg = incoming[i];
            const prev = stale[start + i];
            if (!msg || prev?.[0] !== msg.role || prev[1] !== msg.content) {
              prefixMatches = false;
              break;
            }
          }
          if (prefixMatches) {
            return {
              matched: true,
              originRouteKey: entry.originRouteKey,
              staleIndices: allIndices,
              hasStaleAssistant: true,
              establishedNativeAssistantIndices: EMPTY_INDEX_SET,
            };
          }
        }
      }
    }
    if (incoming.length >= 2) {
      let lastUserIndex = -1;
      for (let i = incoming.length - 1; i >= 0; i--) {
        if (incoming[i]?.role === 'user') {
          lastUserIndex = i;
          break;
        }
      }
      const lastUserMsg = lastUserIndex >= 0 ? incoming[lastUserIndex] : undefined;
      const lastUserMatchesStalePrompt = Boolean(
        lastUserMsg &&
        staleTranscripts.some(
          e =>
            (e.originRouteKey === null || e.originRouteKey !== routeKey) &&
            e.transcript.some(([r, c]) => r === 'user' && c === lastUserMsg.content),
        ),
      );
      const lastUserIsFollowUp =
        hasEstablishedExchange &&
        lastUserIndex >= 0 &&
        (lastUserIndex >= 2 ||
          (lastUserIndex === 0 &&
            firstRouteUserContent !== undefined &&
            lastUserMsg?.content !== firstRouteUserContent &&
            !matchesSubmittedText(lastUserMsg?.content ?? '', firstRouteUserContent) &&
            !lastUserMatchesStalePrompt));
      const hasProviderNativeId = (
        key: string | undefined,
        role: 'user' | 'assistant',
      ): boolean => {
        if (typeof key !== 'string' || key.length === 0 || key.startsWith('pos:')) return false;
        const marker = `/${role}/`;
        const idx = key.indexOf(marker);
        if (idx <= 0) return false;
        const docPrefix = key.slice(0, idx);
        const nativePart = key.slice(idx + marker.length);
        return nativePart.length > 0 && !nativePart.startsWith(`${docPrefix}-`);
      };
      const lastUserMatchesPendingSend = Boolean(
        lastUserMsg &&
        lastUserIndex === 0 &&
        firstUserMatchesPending &&
        !lastUserMatchesStalePrompt,
      );
      const staleIndices: number[] = [];
      let hasStaleAssistant = false;
      for (const [i, msg] of incoming.entries()) {
        if (msg.role === 'assistant') {
          if (establishedOwnedAssistantIndices.has(i)) continue;
          if (i < lastUserIndex && ownedIndices.has(i)) continue;
          if (
            lastUserIndex >= 0 &&
            i === lastUserIndex + 1 &&
            (ownedIndices.has(lastUserIndex) || lastUserMatchesPendingSend) &&
            !lastUserMatchesStalePrompt &&
            hasProviderNativeId(incomingTurnKeys[i], 'assistant')
          ) {
            establishedNativeAssistantIndices.add(i);
            continue;
          }
          const isFollowUpReply = lastUserIsFollowUp && i === lastUserIndex + 1;
          const matchesStaleAssistant = stale.some(([sRole, sContent]) => {
            if (sRole !== 'assistant' || sContent.length === 0) return false;
            const exact = msg.content === sContent;
            const extendsStale = msg.content.startsWith(sContent);
            const prefixOfStale = sContent.startsWith(msg.content);
            if (isFollowUpReply) {
              if (exact) return true;
              if (sContent.length < 16) return false;
              return extendsStale || (prefixOfStale && msg.content.length >= 16);
            }
            if (exact || extendsStale) return true;
            if (!prefixOfStale) return false;
            return i === 0 || i < lastUserIndex || msg.content.length >= 16;
          });
          if (matchesStaleAssistant) {
            staleIndices.push(i);
            hasStaleAssistant = true;
          }
        } else if (
          (!firstUserOwnedByRoute && i === 0) ||
          (i > 0 && i < lastUserIndex && !ownedIndices.has(i))
        ) {
          const matchesStaleUser = stale.some(
            ([sRole, sContent]) => sRole === 'user' && msg.content === sContent,
          );
          if (matchesStaleUser) staleIndices.push(i);
        }
      }
      if (staleIndices.length > 0) {
        return {
          matched: true,
          originRouteKey: entry.originRouteKey,
          staleIndices,
          hasStaleAssistant,
          establishedNativeAssistantIndices: EMPTY_INDEX_SET,
        };
      }
    }
  }
  return {
    matched: false,
    originRouteKey: null,
    staleIndices: [],
    hasStaleAssistant: false,
    establishedNativeAssistantIndices,
  };
}

// Claude can show an empty, ready composer before restoring the saved chat.
// Only the first populated snapshot in this document can reclaim its record.
function takeClaudeReload(
  target: LiveSession,
  incoming: readonly RawSnapshotMessage[],
  truncated: boolean,
): ConversationRecord | null {
  const candidate = target.claudeReload;
  if (!candidate) return null;
  target.claudeReload = null;
  const documentKey = incoming[0]?.turnKey?.split('/')[0];
  if (!documentKey) return null;
  const { record, turnKeys } = candidate;
  const keys = record.messages.map((message, index) => {
    const key = turnKeys[index];
    if (!key || key.startsWith(`${documentKey}/`)) return null;
    const suffix = key.slice(key.indexOf('/'));
    return suffix.startsWith(`/${message.role}/turn/`) ? documentKey + suffix : null;
  });
  if (
    !truncated &&
    !target.generating &&
    !target.accountChanged &&
    target.sentDocumentVersion !== target.documentVersion &&
    !isDeletionBlocked(record.id) &&
    incoming.length === record.messages.length &&
    new Set(keys).size === keys.length &&
    record.messages.every((message, index) => {
      const row = incoming[index];
      return (
        row?.role === message.role && row.content === message.content && row.turnKey === keys[index]
      );
    })
  )
    return record;

  // An old turn cannot acknowledge a new send, even if the question is repeated.
  for (const key of keys) {
    if (key) setStaleTurnKey(target, key, { originRouteKey: null, contentOnly: false });
  }
  return null;
}

function syncConversationRoute(target: LiveSession, url: string, emptyReload = false): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return;
  const onProviderHost = isProviderURL(providerFor(target.record.provider), url);
  const onSignInRoute =
    !onProviderHost ||
    isProviderSignInPath(parsed.pathname) ||
    (isProviderAuthStepPath(parsed.pathname) &&
      (target.nativeKey.startsWith('auth:') ||
        isPersistentRouteKey(target.nativeKey) ||
        target.delivery !== null));
  const nativeKey = onSignInRoute
    ? `auth:${parsed.origin}`
    : nativeConversationKey(parsed.pathname, target.record.provider);
  const restoredCandidate =
    !onSignInRoute && isPersistentRouteKey(nativeKey)
      ? target.routeRecords.get(nativeKey)
      : undefined;
  const returningFromNewToCached =
    target.nativeKey === 'new' &&
    restoredCandidate !== undefined &&
    !isDeletionBlocked(restoredCandidate.record.id);
  const leavingToSignIn =
    onSignInRoute && target.nativeKey.length > 0 && !target.nativeKey.startsWith('auth:');
  const leavingActiveRoute =
    target.nativeKey &&
    target.nativeKey !== 'new' &&
    target.nativeKey !== nativeKey &&
    (!target.nativeKey.startsWith('other:') ||
      target.everVerified ||
      target.sessionMessages.length > 0 ||
      target.staleRouteTranscripts.length > 0);
  const restarted =
    emptyReload &&
    target.nativeKey === nativeKey &&
    (nativeKey === 'new' || nativeKey === 'temporary');
  if (restarted || leavingActiveRoute || leavingToSignIn || returningFromNewToCached) {
    if (
      restarted &&
      target.record.provider === CLAUDE_ID &&
      nativeKey === 'new' &&
      !target.delivery &&
      !target.baseline.length &&
      target.savedAt === target.record.updatedAt &&
      target.sessionMessages.length > 0 &&
      target.sessionMessages.length % 2 === 0 &&
      target.sessionMessages.every(
        (message, index) => message.role === (index % 2 === 0 ? 'user' : 'assistant'),
      )
    ) {
      target.claudeReload = { url, record: target.record, turnKeys: target.turnKeys };
    }
    // Retain persistent route associations in this guest so returning to A through an empty B
    // or /new reattaches to A's existing local archive instead of creating a duplicate copy.
    if (
      (leavingActiveRoute || leavingToSignIn) &&
      target.routeVerified &&
      isPersistentRouteKey(target.nativeKey) &&
      (target.sessionMessages.length > 0 ||
        target.baseline.length > 0 ||
        deliveryForRecord(target)) &&
      !isDeletionBlocked(target.record.id)
    ) {
      target.routeRecords.set(target.nativeKey, {
        record: target.record,
        baseline: target.baseline,
        sessionMessages: target.sessionMessages,
        turnKeys: target.turnKeys,
        establishedAssistantKeys: new Set(target.establishedAssistantKeys),
        retiredEchoKeys: new Set(target.retiredEchoKeys),
        submittedEchoes: new Map(target.submittedEchoes),
        blockedRequest:
          target.requestIssue === 'blocked' || typeof target.requestIssue === 'object'
            ? {
                issue: target.requestIssue,
                text: target.submittedText,
                start: target.lastSubmittedStart,
              }
            : null,
        continuation: target.continuation,
        savedAt: target.savedAt,
      });
      if (target.routeRecords.size > 16) {
        const oldestKey = target.routeRecords.keys().next().value;
        if (oldestKey !== undefined) target.routeRecords.delete(oldestKey);
      }
    }
    // A new conversation in the official UI must not overwrite its predecessor.
    // Carry stale markers through consecutive empty routes (e.g. A -> empty B -> C).
    if (target.sessionMessages.length > 0 || target.lastRawSnapshotTranscript !== null) {
      const originRouteKey = isPersistentRouteKey(target.nativeKey) ? target.nativeKey : null;
      for (const key of target.turnKeys) {
        if (typeof key === 'string' && key.length > 0) {
          setStaleTurnKey(target, key, { originRouteKey, contentOnly: false });
        }
      }
      if (target.sessionMessages.length) {
        pushStaleRouteTranscript(
          target,
          originRouteKey,
          target.sessionMessages.map(m => [m.role, m.content] as const),
        );
      }
      if (target.lastRawSnapshotTranscript) {
        pushStaleRouteTranscript(target, originRouteKey, target.lastRawSnapshotTranscript);
      }
    }
    const inUnverifiedPostAuthHop =
      (target.nativeKey === 'new' || target.nativeKey.startsWith('other:')) &&
      !target.everVerified &&
      target.sessionMessages.length === 0 &&
      (Boolean(target.delivery?.authRecovery) || target.baseline.length > 0);
    const inAuthRecoveryChain = target.nativeKey.startsWith('auth:') || inUnverifiedPostAuthHop;
    const canCarryResumedAcrossSignIn =
      target.baseline.length > 0 &&
      !isDeletionBlocked(target.record.id) &&
      (leavingToSignIn ||
        (inAuthRecoveryChain && (onSignInRoute || !isPersistentRouteKey(nativeKey))));
    const preserveResumedArchive =
      canCarryResumedAcrossSignIn &&
      (target.sessionMessages.length === 0 ||
        (leavingToSignIn && !isPersistentRouteKey(target.nativeKey)));
    const foldSessionIntoResumedBaseline =
      preserveResumedArchive && target.sessionMessages.length > 0;
    if (leavingToSignIn && target.lastUnsavedCloseGuard?.recordId === target.record.id) {
      target.unsavedCloseGuard = target.lastUnsavedCloseGuard;
    }
    const authPromptRecovery = leavingToSignIn || inAuthRecoveryChain;
    // Keep saved context out of the editable prompt in other chats, but
    // retain the actual submission for a late echo on the original route.
    const routeRecovery = target.delivery?.routeRecovery ?? {
      id: target.record.id,
      text: target.delivery?.text ?? '',
    };
    let preservedPrompt =
      target.delivery &&
      (leavingToSignIn ||
        !target.delivery.missing ||
        isPersistentRouteKey(target.nativeKey) ||
        Boolean(target.delivery.routeRecovery) ||
        Boolean(target.delivery.authRecovery) ||
        inAuthRecoveryChain)
        ? editableQuestion(target, target.delivery.text)
        : '';
    // Keep the submitted copy only for recognizing a late echo on this archive.
    // The composer recovers just the question, with sharing off.
    const authContinuation =
      preserveResumedArchive && !target.sessionMessages.length && target.delivery
        ? (target.delivery.authContinuation ?? target.continuation)
        : null;
    if (restarted && target.requestIssue && !preservedPrompt) {
      // Reload may open an empty temporary chat even after the failed prompt
      // appeared locally. Offer the prompt for editing without resending it.
      preservedPrompt = editableQuestion(target, target.submittedText);
    }
    const recovery =
      restarted && !preservedPrompt ? editableQuestion(target, target.reply.recovery) : '';
    target.reply.reset(recovery, recovery ? target.reply.status : '');
    target.lastRawSnapshotTranscript = null;
    target.reloadPending = false;
    target.lastSubmittedStart = -1;
    target.requestIssue = '';
    target.sendRequests.clear();
    target.pendingSnapshotBatch = null;
    if (!restarted) {
      target.accountChanged = false;
      target.usageLimit = '';
      target.controls = [];
    }
    clearTimeout(target.delivery?.timer);
    target.sending = false;
    target.sessionId = randomUUID();
    if (restoredCandidate && !isDeletionBlocked(restoredCandidate.record.id)) {
      const renamedTitle = committedTitles.get(restoredCandidate.record.id);
      if (renamedTitle) restoredCandidate.record.title = renamedTitle;
      target.record = restoredCandidate.record;
      target.baseline = restoredCandidate.baseline;
      target.sessionMessages = restoredCandidate.sessionMessages;
      target.turnKeys = restoredCandidate.turnKeys;
      target.establishedAssistantKeys = new Set(restoredCandidate.establishedAssistantKeys);
      target.retiredEchoKeys = new Set(restoredCandidate.retiredEchoKeys);
      target.submittedEchoes = new Map(restoredCandidate.submittedEchoes);
      target.continuation = restoredCandidate.continuation;
      target.savedAt = restoredCandidate.savedAt;
      const hadSavedPrivateState =
        restoredCandidate.sessionMessages.length > 0 || restoredCandidate.baseline.length > 0;
      target.everVerified = hadSavedPrivateState;
      target.routeVerified = hadSavedPrivateState;
    } else if (preserveResumedArchive) {
      if (foldSessionIntoResumedBaseline) {
        target.baseline = structuredClone(target.record.messages);
        target.sessionMessages = [];
      }
      target.continuation = null;
      target.turnKeys = [];
      target.establishedAssistantKeys = new Set();
      target.retiredEchoKeys = new Set();
      target.submittedEchoes = new Map();
      target.everVerified = false;
      target.routeVerified = false;
    } else {
      target.record = newConversation(target.record.provider);
      target.baseline = [];
      target.sessionMessages = [];
      target.turnKeys = [];
      target.establishedAssistantKeys = new Set();
      target.retiredEchoKeys = new Set();
      target.submittedEchoes = new Map();
      target.continuation = null;
      target.savedAt = null;
      target.everVerified = restarted;
      target.routeVerified = restarted;
    }
    target.submittedText = preservedPrompt;
    target.deliveryIssue = preservedPrompt
      ? restarted
        ? 'Reload opened a new chat with no previous messages. Edit your message to try again.'
        : onSignInRoute
          ? 'Sign in first, then send your message again.'
          : authContinuation
            ? 'Choose Edit message to try again. To include saved messages, select them again.'
            : authPromptRecovery
              ? 'Your message wasn’t sent before sign-in. Choose Edit message to send it again.'
              : 'Your message wasn’t confirmed before the chat changed. Choose Edit message to send it again.'
      : '';
    target.delivery = preservedPrompt
      ? {
          text: preservedPrompt,
          start: authPromptRecovery ? target.sessionMessages.length : (target.delivery?.start ?? 0),
          missing: true,
          ...(authContinuation ? { authContinuation } : {}),
          ...(!authPromptRecovery && target.delivery?.retry
            ? { retry: target.delivery.retry }
            : {}),
          ...(authPromptRecovery ? { authRecovery: true } : { routeRecovery }),
        }
      : null;
    // The local echo can arrive on either side of the chat change. Restore
    // the block reason only if no other chat's draft needs recovery.
    if (
      (!target.delivery || target.delivery.routeRecovery?.id === target.record.id) &&
      restoredCandidate?.record === target.record &&
      restoredCandidate.blockedRequest
    ) {
      const { issue, text, start } = restoredCandidate.blockedRequest;
      target.deliveryIssue = '';
      target.requestIssue = issue;
      target.submittedText = text;
      target.lastSubmittedStart = start;
      target.sentAt = 0;
    }
  } else if (target.nativeKey !== nativeKey) {
    target.routeVerified = false;
  }
  target.nativeKey = nativeKey;
}

function enqueueSessionRecordWrite<T>(
  target: LiveSession,
  id: ConversationId,
  task: () => Promise<T>,
): Promise<T> {
  const previous = target.pendingByRecord.get(id) ?? Promise.resolve();
  const operation = previous.catch(() => undefined).then(task);
  const settled = operation.catch(() => undefined);
  const tracked = settled.finally(() => {
    if (target.pendingByRecord.get(id) === tracked) {
      target.pendingByRecord.delete(id);
    }
  });
  target.pendingByRecord.set(id, tracked);
  target.pending = Promise.allSettled([target.pending, tracked]).then(() => undefined);
  return operation;
}

// Completion and late interruption notices can arrive without another snapshot.
function saveReplyStatus(target: LiveSession): void {
  if (!target.reply.updateIncomplete(target.sessionMessages)) return;
  target.reply.updateIncomplete(target.record.messages);
  persistSessionRecord(target);
}

function persistSessionRecord(
  target: LiveSession,
  record: ConversationRecord = target.record,
  ack?: SnapshotAckTarget,
  clearsOverflowId?: string,
): void {
  if (deletedRecordIds.has(record.id)) return;
  const snapshot = structuredClone(record);
  const revision = ++target.saveRevision;
  const existingLatest = target.latestRecords.get(snapshot.id);
  const effectiveClearsOverflowId =
    clearsOverflowId ??
    (existingLatest?.clearsOverflowId !== undefined &&
    target.overflows.get(snapshot.id)?.id === existingLatest.clearsOverflowId
      ? existingLatest.clearsOverflowId
      : undefined);
  const pendingDelete = pendingDeletes.get(snapshot.id);
  if (pendingDelete) {
    recordSuppressedSave(pendingDelete, target, revision, snapshot, ack, effectiveClearsOverflowId);
    return;
  }
  target.latestRecords.set(snapshot.id, {
    revision,
    record: snapshot,
    ...(ack ? { ack } : {}),
    ...(effectiveClearsOverflowId !== undefined
      ? { clearsOverflowId: effectiveClearsOverflowId }
      : {}),
  });
  void enqueueSessionRecordWrite(target, snapshot.id, async () => {
    try {
      if (deletedRecordIds.has(snapshot.id)) {
        target.failedRecords.delete(snapshot.id);
        target.latestRecords.delete(snapshot.id);
        if (!target.failedRecords.size) target.saveError = null;
        return;
      }
      const activeDelete = pendingDeletes.get(snapshot.id);
      if (activeDelete) {
        recordSuppressedSave(
          activeDelete,
          target,
          revision,
          snapshot,
          ack,
          effectiveClearsOverflowId,
        );
        return;
      }
      const renamedTitle = committedTitles.get(snapshot.id);
      if (renamedTitle) snapshot.title = renamedTitle;
      const saved = await archive.save(snapshot);
      if (deletedRecordIds.has(snapshot.id)) {
        target.failedRecords.delete(snapshot.id);
        target.latestRecords.delete(snapshot.id);
        if (!target.failedRecords.size) target.saveError = null;
        return;
      }
      const failed = target.failedRecords.get(saved.id);
      if (failed && failed.revision <= revision) {
        target.failedRecords.delete(saved.id);
      }
      if (!target.failedRecords.size) target.saveError = null;
      if (
        effectiveClearsOverflowId !== undefined &&
        target.overflows.get(saved.id)?.id === effectiveClearsOverflowId
      ) {
        target.overflows.delete(saved.id);
      }
      if (
        target.unsavedCloseGuard &&
        recordSatisfiesUnsavedCloseGuard(saved, target.unsavedCloseGuard)
      ) {
        target.unsavedCloseGuard = null;
      }
      if (
        target.lastUnsavedCloseGuard &&
        recordSatisfiesUnsavedCloseGuard(saved, target.lastUnsavedCloseGuard)
      ) {
        target.lastUnsavedCloseGuard = null;
      }
      if (target.record.id === saved.id) target.savedAt = saved.updatedAt;
      if (ack) {
        const prevAckSeq = target.savedAckSeqByRecord.get(saved.id) ?? -1;
        if (ack.seq > prevAckSeq) {
          target.savedAckSeqByRecord.set(saved.id, ack.seq);
        }
      }
      updateSavedRecord(saved);
      if (ack) {
        const postSaveDelete = pendingDeletes.get(saved.id);
        if (postSaveDelete) {
          if (!postSaveDelete.deferredAck || revision > postSaveDelete.deferredAck.revision) {
            postSaveDelete.deferredAck = { session: target, revision, ack };
          }
        } else if (
          !deletedRecordIds.has(saved.id) &&
          current === target &&
          target.documentVersion === ack.documentVersion &&
          !target.contents.isDestroyed()
        ) {
          target.contents.send(IPC_CHANNELS.providerSnapshotAccepted, {
            routeKey: ack.routeKey,
            seq: ack.seq,
            recordId: saved.id,
            ...(ack.rows ? { rows: ack.rows } : {}),
          });
        }
      }
    } catch (error: unknown) {
      if (deletedRecordIds.has(snapshot.id)) {
        target.failedRecords.delete(snapshot.id);
        target.latestRecords.delete(snapshot.id);
        if (!target.failedRecords.size) target.saveError = null;
        return;
      }
      const latest = target.latestRecords.get(snapshot.id);
      if (!latest || latest.revision === revision) {
        target.failedRecords.set(snapshot.id, {
          revision,
          record: snapshot,
          ...(ack ? { ack } : {}),
          ...(effectiveClearsOverflowId !== undefined
            ? { clearsOverflowId: effectiveClearsOverflowId }
            : {}),
        });
        target.saveError = errorMessage(error);
      }
      fail(error);
    }
  });
}

async function drainPendingSaves(target: LiveSession, onlyId?: ConversationId): Promise<void> {
  if (onlyId !== undefined) {
    let awaited: Promise<unknown> | null = null;
    for (;;) {
      const next = target.pendingByRecord.get(onlyId) ?? null;
      if (!next || awaited === next) break;
      awaited = next;
      await awaited;
    }
    return;
  }
  let awaited: Promise<unknown> | null = null;
  for (;;) {
    const pendingAll = target.pending;
    const recordPromises = [...target.pendingByRecord.values()];
    if (awaited === pendingAll && recordPromises.length === 0) break;
    awaited = pendingAll;
    await Promise.allSettled([pendingAll, ...recordPromises]);
    if (target.pending === awaited && target.pendingByRecord.size === 0) break;
  }
}

async function retryFailedSaves(target: LiveSession, onlyId?: ConversationId): Promise<boolean> {
  if (target.failedRecords.size === 0) return false;
  let attempted = false;
  const entries =
    onlyId !== undefined
      ? target.failedRecords.has(onlyId)
        ? ([[onlyId, target.failedRecords.get(onlyId)]] as const)
        : ([] as const)
      : ([...target.failedRecords.entries()] as const);
  for (const [id, failedEntry] of entries) {
    if (!failedEntry) continue;
    if (deletedRecordIds.has(id)) {
      target.failedRecords.delete(id);
      target.latestRecords.delete(id);
      continue;
    }
    if (pendingDeletes.has(id)) continue;
    const latest = target.latestRecords.get(id);
    const useLatest = Boolean(latest && latest.revision > failedEntry.revision);
    const recordToRetry = useLatest && latest ? latest.record : failedEntry.record;
    const ackToRetry = (useLatest ? latest?.ack : undefined) ?? failedEntry.ack;
    const clearsOverflowIdToRetry =
      (useLatest ? latest?.clearsOverflowId : undefined) ?? failedEntry.clearsOverflowId;
    attempted = true;
    persistSessionRecord(target, recordToRetry, ackToRetry, clearsOverflowIdToRetry);
  }
  if (!target.failedRecords.size) target.saveError = null;
  await drainPendingSaves(target, onlyId);
  return (
    attempted &&
    (onlyId !== undefined ? !target.failedRecords.has(onlyId) : target.failedRecords.size === 0)
  );
}

function parseUnverifiedPendingSeq(skippedReason: string | undefined): number | null {
  if (!skippedReason?.startsWith('unverified-pending:')) return null;
  const raw = skippedReason.slice('unverified-pending:'.length);
  if (!/^[0-9]+$/.test(raw)) return null;
  const seq = Number(raw);
  return Number.isSafeInteger(seq) ? seq : null;
}

function isUnverifiedPendingSaved(
  target: LiveSession,
  recordId: ConversationId,
  seq: number,
): boolean {
  return (
    (target.savedAckSeqByRecord.get(recordId) ?? -1) >= seq &&
    !target.failedRecords.has(recordId) &&
    !target.overflows.has(recordId)
  );
}

async function runSingleFlushAttempt(
  target: LiveSession,
  checkOnly = false,
  allowPendingCheck = checkOnly,
): Promise<{
  readonly sentSnapshot: boolean;
  readonly snapshotAccepted: boolean;
  readonly emptySnapshot: boolean;
  readonly pendingDelivery: boolean;
  readonly routeTransition: boolean;
  readonly archiveLimit: boolean;
  readonly authInterrupted: boolean;
  readonly crashed: boolean;
  readonly skippedReason: string | undefined;
  readonly error: string | null;
}> {
  const flushId = randomUUID();
  const flushState: {
    readonly id: string;
    snapshotAccepted: boolean;
    emptySnapshot: boolean;
    pendingDelivery: boolean;
    routeTransition: boolean;
    archiveLimit: boolean;
    snapshotError: string | null;
  } = {
    id: flushId,
    snapshotAccepted: false,
    emptySnapshot: false,
    pendingDelivery: false,
    routeTransition: false,
    archiveLimit: false,
    snapshotError: null,
  };
  target.activeFlush = flushState;
  const hadVerifiedSession = target.verified || target.everVerified || target.routeVerified;
  const startRecordId = target.record.id;
  let sentSnapshot = false;
  let skippedReason: string | undefined;
  let authInterrupted = false;
  try {
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => {
        if (
          !target.crashed &&
          !target.contents.isDestroyed() &&
          !target.contents.isCrashed() &&
          (allowPendingCheck
            ? isCommittedProviderDocument(target)
            : isProviderDocument(target, false)) &&
          (hadVerifiedSession || target.verified || target.everVerified || target.routeVerified)
        ) {
          if (allowPendingCheck && target.signInNavigation) {
            authInterrupted = true;
          } else {
            flushState.snapshotError ??= 'Timed out waiting for the final snapshot.';
          }
        }
        done();
      }, 1200);
      function done(): void {
        clearTimeout(timer);
        ipcMain.removeListener(IPC_CHANNELS.providerFlushed, listener);
        if (!target.contents.isDestroyed()) {
          target.contents.removeListener('render-process-gone', onGone);
          target.contents.removeListener('did-start-navigation', onStartNavigate);
          target.contents.removeListener('did-navigate', onNavigate);
          target.contents.removeListener('did-navigate-in-page', onNavigateInPage);
        }
        resolve();
      }
      function onGone(): void {
        target.crashed = true;
        done();
      }
      const isLeavingChatForAuth = (url: string): boolean => {
        const provider = providerFor(target.record.provider);
        return (
          !isProviderURL(provider, url) ||
          isSignInURL(provider, url) ||
          isProviderAuthStepURL(provider, url)
        );
      };
      function onStartNavigate(
        _event: ElectronEvent,
        url: string,
        inPlace: boolean,
        isMainFrame: boolean,
      ): void {
        if (!isMainFrame) return;
        if (isLeavingChatForAuth(url)) {
          if (!allowPendingCheck) {
            done();
          }
          return;
        }
        if (!inPlace && !allowPendingCheck) {
          done();
        }
      }
      function onNavigate(_event: ElectronEvent, url: string): void {
        if (isLeavingChatForAuth(url)) {
          if (
            allowPendingCheck &&
            (hadVerifiedSession || target.verified || target.everVerified || target.routeVerified)
          ) {
            authInterrupted = true;
          }
          done();
          return;
        }
        if (
          allowPendingCheck &&
          (hadVerifiedSession || target.verified || target.everVerified || target.routeVerified)
        ) {
          flushState.routeTransition = true;
          flushState.snapshotError ??= CHAT_UPDATING_NOTICE;
        }
        done();
      }
      function onNavigateInPage(_event: ElectronEvent, url: string, isMainFrame: boolean): void {
        if (!isMainFrame) return;
        if (isLeavingChatForAuth(url)) {
          if (
            allowPendingCheck &&
            (hadVerifiedSession || target.verified || target.everVerified || target.routeVerified)
          ) {
            authInterrupted = true;
          }
          done();
          return;
        }
        if (target.record.id !== startRecordId) {
          if (
            allowPendingCheck &&
            (hadVerifiedSession || target.verified || target.everVerified || target.routeVerified)
          ) {
            flushState.routeTransition = true;
            flushState.snapshotError ??= CHAT_UPDATING_NOTICE;
          }
          done();
        }
      }
      function listener(event: IpcMainEvent, rawPayload: unknown): void {
        if (event.sender !== target.contents) return;
        const parsed = providerFlushedPayloadSchema.safeParse(rawPayload);
        if (!parsed.success || parsed.data.flushId !== flushId) return;
        sentSnapshot = parsed.data.sentSnapshot;
        skippedReason = parsed.data.skippedReason;
        if (
          sentSnapshot &&
          !flushState.snapshotAccepted &&
          !flushState.emptySnapshot &&
          !flushState.pendingDelivery &&
          !flushState.routeTransition &&
          !flushState.archiveLimit
        ) {
          flushState.snapshotError ??= 'The latest messages could not be saved.';
        }
        done();
      }
      ipcMain.on(IPC_CHANNELS.providerFlushed, listener);
      target.contents.once('render-process-gone', onGone);
      target.contents.on('did-start-navigation', onStartNavigate);
      target.contents.on('did-navigate', onNavigate);
      target.contents.on('did-navigate-in-page', onNavigateInPage);
      target.contents.send(IPC_CHANNELS.providerFlush, {
        flushId,
        recordId: target.record.id,
        ...(checkOnly ? { checkOnly: true } : {}),
      });
    });
    return {
      sentSnapshot,
      snapshotAccepted: flushState.snapshotAccepted,
      emptySnapshot: flushState.emptySnapshot,
      pendingDelivery: flushState.pendingDelivery,
      routeTransition: flushState.routeTransition,
      archiveLimit: flushState.archiveLimit,
      authInterrupted,
      crashed: target.crashed || target.contents.isCrashed(),
      skippedReason,
      error: flushState.snapshotError,
    };
  } finally {
    const currentFlush = (session: LiveSession): LiveSession['activeFlush'] => session.activeFlush;
    if (currentFlush(target)?.id === flushId) target.activeFlush = null;
  }
}

class StaleTranscriptError extends Error {}

async function runFlush(
  target: LiveSession,
  mode: 'read' | 'close',
  recordId?: ConversationId,
): Promise<void> {
  if (!target.contents.isDestroyed()) {
    syncConversationRoute(target, target.contents.getURL());
  }
  const initialRecord = target.record;
  const initialRecordId = initialRecord.id;
  // The final capture may be the first to see Claude's restored rows. If the
  // empty record is replaced, run the full save checks again for the saved chat.
  const pendingRestore = target.claudeReload?.record;
  const restoredWhileSaving = (): boolean =>
    target.record === pendingRestore && isProviderDocument(target);
  const initialHadVerified = target.verified || target.everVerified || target.routeVerified;
  const initialWasCommittedProviderDoc = isCommittedProviderDocument(target);
  const initialActiveDelivery = hasActiveDelivery(target);
  const initialGenerating = target.generating;
  const initialLatestRevision = target.latestRecords.get(initialRecordId)?.revision ?? 0;
  const scopedRecordId = mode === 'read' ? (recordId ?? target.record.id) : undefined;
  const allowPendingCheck = mode === 'close';
  const canFlushDocument = (): boolean =>
    allowPendingCheck ? isCommittedProviderDocument(target) : isProviderDocument(target, false);
  // Drain and recover any previously failed archive writes BEFORE capturing the final flush so
  // preload receives the resulting snapshot-accepted acknowledgement before checking unverified state.
  // On a close flush, probe the mounted outgoing document concurrently so a clean chat can still
  // close normally if a sign-in redirect commits while pending writes are draining.
  const drainPromise = drainPendingSaves(target, scopedRecordId);
  const preDrainCheckPromise =
    allowPendingCheck &&
    initialHadVerified &&
    initialWasCommittedProviderDoc &&
    !target.contents.isDestroyed() &&
    !target.crashed &&
    !target.contents.isCrashed() &&
    !target.loading
      ? runSingleFlushAttempt(target, true, true)
      : null;
  await drainPromise;
  const preDrainOutcome = preDrainCheckPromise ? await preDrainCheckPromise : null;
  await retryFailedSaves(target, scopedRecordId);
  if (!target.contents.isDestroyed()) {
    syncConversationRoute(target, target.contents.getURL());
  }
  const preDrainPendingSeq = parseUnverifiedPendingSeq(preDrainOutcome?.skippedReason);
  const preDrainReasonClean =
    (preDrainOutcome?.skippedReason === 'unverified' &&
      (target.latestRecords.get(initialRecordId)?.revision ?? 0) === initialLatestRevision) ||
    (preDrainPendingSeq !== null &&
      isUnverifiedPendingSaved(target, initialRecordId, preDrainPendingSeq));
  const preDrainConfirmedClean = Boolean(
    preDrainOutcome &&
    !preDrainOutcome.crashed &&
    !preDrainOutcome.authInterrupted &&
    !preDrainOutcome.error &&
    !preDrainOutcome.routeTransition &&
    !preDrainOutcome.archiveLimit &&
    preDrainReasonClean &&
    !initialActiveDelivery &&
    !initialGenerating &&
    !hasActiveDelivery(target) &&
    !target.generating &&
    !target.archiveLimitReached &&
    target.failedRecords.size === 0 &&
    target.saveError === null,
  );
  let flushError: string | null = null;
  let staleRead = false;
  let unverifiedDirtyFailure = false;
  let unsavedOriginGuard: UnsavedCloseGuard | null = null;
  if (
    target.unsavedCloseGuard !== null &&
    deletedRecordIds.has(target.unsavedCloseGuard.recordId)
  ) {
    target.unsavedCloseGuard = null;
  }
  const rendererGone = target.crashed || target.contents.isCrashed();
  if (rendererGone) {
    notify(CHAT_STOPPED_NOTICE);
  } else if (
    allowPendingCheck &&
    initialHadVerified &&
    initialWasCommittedProviderDoc &&
    !target.contents.isDestroyed() &&
    !isCommittedProviderDocument(target) &&
    !preDrainConfirmedClean
  ) {
    const drainedRecord = target.latestRecords.get(initialRecordId)?.record ?? initialRecord;
    const guard = buildUnsavedCloseGuard(drainedRecord);
    target.unsavedCloseGuard = guard;
    target.lastUnsavedCloseGuard = guard;
    flushError = CHAT_UPDATING_NOTICE;
  } else if (
    allowPendingCheck &&
    initialHadVerified &&
    target.record.id !== initialRecordId &&
    !target.contents.isDestroyed() &&
    isCommittedProviderDocument(target)
  ) {
    if (restoredWhileSaving()) return runFlush(target, mode);
    flushError = CHAT_UPDATING_NOTICE;
  } else if (
    (scopedRecordId === undefined || target.record.id === scopedRecordId) &&
    !isDeletionBlocked(target.record.id) &&
    !target.contents.isDestroyed() &&
    !target.loading &&
    canFlushDocument()
  ) {
    const maxAttempts = 4;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (target.contents.isDestroyed() || target.crashed || target.contents.isCrashed()) {
        break;
      }
      if (!canFlushDocument()) {
        if (allowPendingCheck && unsavedOriginGuard !== null) {
          target.unsavedCloseGuard = unsavedOriginGuard;
          flushError = CHAT_UPDATING_NOTICE;
        }
        break;
      }
      syncConversationRoute(target, target.contents.getURL());
      if (scopedRecordId !== undefined && target.record.id !== scopedRecordId) {
        break;
      }
      if (!canFlushDocument()) {
        if (allowPendingCheck && unsavedOriginGuard !== null) {
          target.unsavedCloseGuard = unsavedOriginGuard;
          flushError = CHAT_UPDATING_NOTICE;
        }
        break;
      }
      if (
        (unsavedOriginGuard !== null && target.record.id !== unsavedOriginGuard.recordId) ||
        (allowPendingCheck && initialHadVerified && target.record.id !== initialRecordId)
      ) {
        flushError = CHAT_UPDATING_NOTICE;
        break;
      }
      const attemptRecord = target.record;
      const checkOnly = allowPendingCheck && (target.pendingNavigation || target.signInNavigation);
      const outcome = await runSingleFlushAttempt(target, checkOnly, allowPendingCheck);
      if (outcome.crashed) {
        notify(CHAT_STOPPED_NOTICE);
        flushError = null;
        unverifiedDirtyFailure = false;
        break;
      }
      if (scopedRecordId !== undefined && target.record.id !== scopedRecordId) {
        break;
      }
      if (outcome.archiveLimit) break;
      flushError = outcome.error;
      if (flushError) break;
      if (!canFlushDocument()) {
        if (allowPendingCheck && (unsavedOriginGuard !== null || outcome.authInterrupted)) {
          const guard = unsavedOriginGuard ?? buildUnsavedCloseGuard(attemptRecord);
          target.unsavedCloseGuard = guard;
          target.lastUnsavedCloseGuard = guard;
          flushError = CHAT_UPDATING_NOTICE;
        }
        break;
      }
      if (
        (unsavedOriginGuard !== null && target.record.id !== unsavedOriginGuard.recordId) ||
        (allowPendingCheck && initialHadVerified && target.record.id !== initialRecordId)
      ) {
        if (!unsavedOriginGuard && restoredWhileSaving()) return runFlush(target, mode);
        flushError = CHAT_UPDATING_NOTICE;
        break;
      }
      if (outcome.sentSnapshot && outcome.snapshotAccepted) break;
      if (
        outcome.sentSnapshot &&
        !outcome.emptySnapshot &&
        !outcome.pendingDelivery &&
        !outcome.routeTransition
      ) {
        break;
      }
      const activeDelivery = hasActiveDelivery(target);
      const retryEmpty =
        outcome.emptySnapshot &&
        !outcome.snapshotAccepted &&
        (activeDelivery || target.generating || target.sessionMessages.length > 0);
      const retryPendingDelivery = outcome.pendingDelivery && activeDelivery;
      const pendingSeq = parseUnverifiedPendingSeq(outcome.skippedReason);
      const unresolvedPendingSave =
        pendingSeq !== null && !isUnverifiedPendingSaved(target, attemptRecord.id, pendingSeq);
      const unverifiedDirty =
        (outcome.skippedReason === 'unverified-dirty' || unresolvedPendingSave) &&
        (target.routeVerified || target.everVerified || activeDelivery || target.generating);
      if (target.archiveLimitReached && unverifiedDirty && !activeDelivery) break;
      const mayHaveUnsaved =
        retryEmpty ||
        retryPendingDelivery ||
        outcome.routeTransition ||
        outcome.authInterrupted ||
        unverifiedDirty ||
        ((outcome.skippedReason === 'unverified' || outcome.skippedReason === 'stale-route') &&
          (activeDelivery || target.generating)) ||
        (outcome.skippedReason === 'stale-route' && target.sessionMessages.length > 0);
      if (!mayHaveUnsaved) break;
      if (allowPendingCheck) {
        unsavedOriginGuard ??= buildUnsavedCloseGuard(attemptRecord);
      }
      if (attempt < maxAttempts - 1) {
        if (
          !checkOnly &&
          allowPendingCheck &&
          target.pendingNavigation &&
          outcome.routeTransition
        ) {
          continue;
        }
        await new Promise(resolve => setTimeout(resolve, 150));
      } else if (
        mode === 'read' &&
        (outcome.routeTransition || outcome.skippedReason === 'stale-route')
      ) {
        staleRead = true;
        break;
      } else if (retryEmpty && !activeDelivery && !target.generating) {
        break;
      } else {
        unverifiedDirtyFailure =
          !retryPendingDelivery &&
          !retryEmpty &&
          !outcome.routeTransition &&
          !outcome.authInterrupted &&
          unverifiedDirty;
        flushError = retryPendingDelivery
          ? 'Your latest message is still being delivered and could not be saved yet.'
          : retryEmpty
            ? 'The reply was still updating and could not be saved.'
            : outcome.routeTransition ||
                outcome.authInterrupted ||
                outcome.skippedReason === 'stale-route'
              ? CHAT_UPDATING_NOTICE
              : target.pendingNavigation || target.signInNavigation
                ? CHAT_UPDATING_NOTICE
                : 'Just Chat couldn’t confirm private mode to save the latest messages.';
      }
    }
  }
  if (target.delivery?.missing && !target.requestIssue) {
    notify(
      'Your unsent message was not received by the provider; earlier saved messages are safe.',
    );
  }
  await drainPendingSaves(target, scopedRecordId);
  const recoveredAfterFlush = await retryFailedSaves(target, scopedRecordId);
  if (
    recoveredAfterFlush &&
    unverifiedDirtyFailure &&
    (scopedRecordId === undefined || target.record.id === scopedRecordId) &&
    (unsavedOriginGuard === null || target.record.id === unsavedOriginGuard.recordId) &&
    (!allowPendingCheck || !initialHadVerified || target.record.id === initialRecordId) &&
    !target.contents.isDestroyed() &&
    !target.crashed &&
    !target.contents.isCrashed() &&
    canFlushDocument()
  ) {
    const reassessmentRecord = target.record;
    const reassessment = await runSingleFlushAttempt(
      target,
      allowPendingCheck && (target.pendingNavigation || target.signInNavigation),
      allowPendingCheck,
    );
    if (reassessment.crashed) {
      notify(CHAT_STOPPED_NOTICE);
      flushError = null;
    } else if (scopedRecordId !== undefined && target.record.id !== scopedRecordId) {
      flushError = null;
    } else if (reassessment.archiveLimit) {
      flushError = null;
    } else if (reassessment.error) {
      flushError = reassessment.error;
    } else if (!canFlushDocument()) {
      if (allowPendingCheck && (unsavedOriginGuard !== null || reassessment.authInterrupted)) {
        const guard = unsavedOriginGuard ?? buildUnsavedCloseGuard(reassessmentRecord);
        target.unsavedCloseGuard = guard;
        target.lastUnsavedCloseGuard = guard;
        flushError = CHAT_UPDATING_NOTICE;
      } else {
        flushError = null;
      }
    } else {
      const activeDelivery = hasActiveDelivery(target);
      const retryEmpty =
        reassessment.emptySnapshot &&
        !reassessment.snapshotAccepted &&
        (activeDelivery || target.generating || target.sessionMessages.length > 0);
      const retryPendingDelivery = reassessment.pendingDelivery && activeDelivery;
      const pendingSeq = parseUnverifiedPendingSeq(reassessment.skippedReason);
      const unresolvedPendingSave =
        pendingSeq !== null && !isUnverifiedPendingSaved(target, reassessmentRecord.id, pendingSeq);
      const unverifiedDirty =
        (reassessment.skippedReason === 'unverified-dirty' || unresolvedPendingSave) &&
        (target.routeVerified || target.everVerified || activeDelivery || target.generating);
      if (target.archiveLimitReached && unverifiedDirty && !activeDelivery) {
        flushError = null;
      } else {
        const stillUnsaved =
          retryEmpty ||
          retryPendingDelivery ||
          reassessment.routeTransition ||
          reassessment.authInterrupted ||
          unverifiedDirty ||
          ((reassessment.skippedReason === 'unverified' ||
            reassessment.skippedReason === 'stale-route') &&
            (activeDelivery || target.generating)) ||
          (reassessment.skippedReason === 'stale-route' && target.sessionMessages.length > 0);
        if (!stillUnsaved) {
          flushError = null;
        } else {
          flushError = retryPendingDelivery
            ? 'Your latest message is still being delivered and could not be saved yet.'
            : retryEmpty
              ? 'The reply was still updating and could not be saved.'
              : reassessment.routeTransition ||
                  reassessment.authInterrupted ||
                  reassessment.skippedReason === 'stale-route'
                ? CHAT_UPDATING_NOTICE
                : target.pendingNavigation || target.signInNavigation
                  ? CHAT_UPDATING_NOTICE
                  : 'Just Chat couldn’t confirm private mode to save the latest messages.';
        }
      }
    }
    await drainPendingSaves(target, scopedRecordId);
    await retryFailedSaves(target, scopedRecordId);
  }
  const hasFailedSave =
    scopedRecordId !== undefined
      ? target.failedRecords.has(scopedRecordId)
      : target.saveError !== null || target.failedRecords.size > 0;
  if (hasFailedSave) {
    throw new Error(
      `Your latest text could not be saved: ${target.saveError ?? flushError ?? 'Write failed.'}. Free disk space and try again before closing.`,
    );
  }
  if (mode === 'read') {
    if (staleRead)
      throw new StaleTranscriptError('This chat is still updating. Try again in a moment.');
    if (flushError) throw new Error(`Your latest text could not be saved: ${flushError}`);
    return;
  }
  if (flushError && unsavedOriginGuard !== null) {
    target.lastUnsavedCloseGuard = unsavedOriginGuard;
    if (!isProviderDocument(target, true)) target.unsavedCloseGuard = unsavedOriginGuard;
  }
  if (flushError || target.unsavedCloseGuard !== null || target.overflows.size) {
    await confirmOrRejectUnsavedClose(flushError, target.overflows.size > 0);
  }
  target.unsavedCloseGuard = null;
  target.lastUnsavedCloseGuard = null;
}

async function flushCurrent(
  mode: 'read' | 'close' = 'close',
  recordId?: ConversationId,
): Promise<void> {
  const target = current;
  if (!target) return;
  const targetRecordId = mode === 'read' ? (recordId ?? target.record.id) : null;
  const activeFlush = (
    session: LiveSession,
  ): {
    readonly promise: Promise<void>;
    readonly mode: 'read' | 'close' | null;
    readonly recordId: ConversationId | null;
  } | null =>
    session.flushPromise
      ? {
          promise: session.flushPromise,
          mode: session.flushMode,
          recordId: session.flushRecordId,
        }
      : null;
  for (;;) {
    const existing = activeFlush(target);
    if (!existing) break;
    if (existing.mode === 'close') return existing.promise;
    if (mode === 'read') {
      if (existing.recordId === targetRecordId) return existing.promise;
      return runFlush(target, 'read', targetRecordId ?? undefined);
    }
    await existing.promise.catch(() => undefined);
    if (current !== target) return;
  }
  target.flushMode = mode;
  target.flushRecordId = targetRecordId;
  const run = runFlush(target, mode, targetRecordId ?? undefined).finally(() => {
    if (target.flushPromise === run) {
      target.flushPromise = null;
      target.flushMode = null;
      target.flushRecordId = null;
    }
  });
  target.flushPromise = run;
  return run;
}

async function flushRecordForRead(id: ConversationId): Promise<void> {
  const target = current;
  if (!target) return;
  if (!target.contents.isDestroyed()) {
    syncConversationRoute(target, target.contents.getURL());
  }
  if (target.record.id === id) {
    await flushCurrent('read', id);
    return;
  }
  await drainPendingSaves(target, id);
  if (target.failedRecords.has(id)) {
    await retryFailedSaves(target, id);
    if (target.failedRecords.has(id)) {
      throw new Error(
        `Your latest text could not be saved: ${target.saveError ?? 'Write failed.'}. Free disk space and try again before closing.`,
      );
    }
  }
}

async function closeView(): Promise<void> {
  await flushCurrent();
  detachView();
}

function detachView(): void {
  if (current) {
    const old = current;
    closePanel(old);
    current = null;
    dockIcon?.setReplying(false);
    clearTimeout(old.delivery?.timer);
    old.reply.reset();
    if (shellContents && !shellContents.isDestroyed())
      shellContents.send(IPC_CHANNELS.appUnmountProvider);
    if (!old.contents.isDestroyed()) old.contents.close();
  }
}

async function providerSession(provider: ProviderConfig): Promise<Session> {
  const ses = getSession(provider);
  if (smoke) {
    const { fixture, heldNavigation } = await loadSmokeHarness();
    if (!fixtureSessions.has(provider.id)) {
      fixtureSessions.add(provider.id);
      let failFirstLoad = true;
      // A test-only protocol handler prevents every provider network request.
      ses.protocol.handle('https', request => {
        const url = new URL(request.url);
        if (failFirstLoad && url.searchParams.has('fail-first-load')) {
          failFirstLoad = false;
          return Response.error();
        }
        if (url.pathname === '/messages/offline') return Response.error();
        if (
          auth?.provider !== provider.id &&
          (url.pathname === '/new' || url.pathname.startsWith('/chat/')) &&
          url.searchParams.get('reload-sso') === '1'
        ) {
          const delayMs = Number(url.searchParams.get('delay') ?? '0');
          if (Number.isFinite(delayMs) && delayMs > 0) {
            return new Promise<Response>(resolve => {
              setTimeout(
                () => {
                  resolve(Response.redirect('https://claude.ai/sso?redirect=google', 302));
                },
                Math.min(delayMs, 2000),
              );
            });
          }
          return Response.redirect('https://claude.ai/sso?redirect=google', 302);
        }
        if (url.searchParams.get('slow-nav') === '1') {
          const page = (): Response =>
            new Response(fixture(provider.id, auth?.provider === provider.id), {
              headers: { 'content-type': 'text/html' },
            });
          if (url.searchParams.has('hold')) return heldNavigation().then(page);
          const delayMs = Number(url.searchParams.get('delay') ?? '1500');
          return new Promise<Response>(resolve => {
            setTimeout(
              () => {
                resolve(page());
              },
              Math.min(Math.max(delayMs, 100), 3000),
            );
          });
        }
        if (
          auth?.provider !== provider.id &&
          (url.pathname === '/login' || url.pathname === '/sso') &&
          url.searchParams.get('redirect') === 'google'
        ) {
          const delayMs = Number(url.searchParams.get('delay') ?? '0');
          if (Number.isFinite(delayMs) && delayMs > 0) {
            return new Promise<Response>(resolve => {
              setTimeout(
                () => {
                  resolve(
                    Response.redirect(
                      'https://accounts.google.com/o/oauth2/v2/auth?client_id=test&prompt=select_account&response_type=code',
                      302,
                    ),
                  );
                },
                Math.min(delayMs, 2000),
              );
            });
          }
          return Response.redirect(
            'https://accounts.google.com/o/oauth2/v2/auth?client_id=test&prompt=select_account&response_type=code',
            302,
          );
        }
        if (
          url.hostname === 'accounts.google.com' &&
          url.pathname === '/o/oauth2/v2/auth' &&
          url.searchParams.get('step') === 'identifier'
        ) {
          return Response.redirect(
            'https://accounts.google.com/v3/signin/identifier?client_id=test&prompt=select_account&response_type=code',
            302,
          );
        }
        if (url.pathname === '/api/auth/session') {
          return new Response('{"user":{"id":"fixture"}}', {
            headers: { 'content-type': 'application/json' },
          });
        }
        if (
          isAuthURL(request.url) ||
          (auth?.provider !== provider.id &&
            (isProviderSignInPath(url.pathname) || url.pathname === '/sso'))
        ) {
          const delayMs = Number(url.searchParams.get('delay') ?? '0');
          if (Number.isFinite(delayMs) && delayMs > 0) {
            return new Promise<Response>(resolve => {
              setTimeout(
                () => {
                  resolve(
                    new Response('<!doctype html><title>Sign in</title><main>Sign in</main>', {
                      headers: { 'content-type': 'text/html' },
                    }),
                  );
                },
                Math.min(delayMs, 2000),
              );
            });
          }
          return new Response('<!doctype html><title>Sign in</title><main>Sign in</main>', {
            headers: { 'content-type': 'text/html' },
          });
        }
        if (
          provider.id === CLAUDE_ID &&
          url.origin === 'https://www.claudeusercontent.com' &&
          url.pathname === '/fixture-claude-file'
        ) {
          return new Response(
            '<button onclick="if(event.isTrusted)this.textContent=123">Try the gesture</button>',
            { headers: { 'content-type': 'text/html' } },
          );
        }
        if (
          url.pathname === '/fixture-reference.png' ||
          url.pathname === '/static-rsc-4/fixture-reference.png'
        ) {
          const photo = new Response(new Uint8Array(readFileSync(appIcon)), {
            headers: { 'content-type': 'image/png' },
          });
          if (url.searchParams.has('hold') && current?.replyPhotos.has(request.url))
            return heldNavigation().then(() => photo);
          return photo;
        }
        if (provider.id === CHATGPT_ID && url.pathname === '/fixture-gesture-preview') {
          if (url.searchParams.has('pending')) {
            return new Response('<!doctype html><body>Preparing guide</body>', {
              headers: { 'content-type': 'text/html' },
            });
          }
          // A hosted sandbox writes its guide into an initially blank child.
          const guide =
            '<style>body{margin:0;height:720px}</style><button id="context" onclick="if(event.isTrusted)this.textContent=&quot;Home&quot;">App</button>';
          return new Response(
            `<iframe sandbox="allow-scripts allow-same-origin"></iframe><script>
              const doc = document.querySelector('iframe').contentDocument;
              doc.open(); doc.write(${JSON.stringify(guide)}); doc.close();
            </script>`,
            { headers: { 'content-type': 'text/html' } },
          );
        }
        if (provider.id === CLAUDE_ID && url.pathname === '/fixture-claude-visualization') {
          const guide =
            '<svg id="phone" viewBox="0 0 120 190" width="120"><rect width="120" height="190" rx="18" fill="teal"/></svg><button id="claude-context" onclick="this.textContent=&quot;Lock screen&quot;">In app</button>';
          const output = url.searchParams.has('wrapped')
            ? `<div><iframe sandbox="allow-scripts" src="data:text/html,${encodeURIComponent(guide)}"></iframe></div>`
            : guide;
          return new Response(output, { headers: { 'content-type': 'text/html' } });
        }
        if (
          provider.id === GEMINI_ID &&
          url.origin === 'https://fixture.scf.usercontent.goog' &&
          url.pathname === '/fixture-gemini-canvas'
        ) {
          return new Response(
            '<button onclick="if(event.isTrusted)this.textContent=456">Try Gemini canvas</button>',
            { headers: { 'content-type': 'text/html' } },
          );
        }
        if (
          provider.id === GEMINI_ID &&
          url.origin === 'https://fixture.scf.usercontent.goog' &&
          url.pathname === '/fixture-gemini-mini-app'
        ) {
          const guide =
            '<!doctype html><style>body{margin:0;height:907px}</style><button id="edge" onclick="if(event.isTrusted)this.textContent=&quot;Right edge selected&quot;">Right edge</button>';
          return new Response(
            `<script>location.replace(URL.createObjectURL(new Blob([${JSON.stringify(guide)}], {type:'text/html'})))</script>`,
            { headers: { 'content-type': 'text/html' } },
          );
        }
        if (
          provider.id === GEMINI_ID &&
          url.origin === 'https://fixture.scf.usercontent.goog' &&
          url.pathname === '/fixture-gemini-widget'
        ) {
          return new Response(
            '<svg id="gem-phone" viewBox="0 0 120 190" width="120"><rect width="120" height="190" rx="18" fill="teal"/></svg><button id="gemini-context" onclick="this.textContent=&quot;Lock screen&quot;">In app</button>',
            { headers: { 'content-type': 'text/html' } },
          );
        }
        return new Response(fixture(provider.id, auth?.provider === provider.id), {
          headers: { 'content-type': 'text/html' },
        });
      });
    }
  }
  return ses;
}

function configureNavigation(
  contents: WebContents,
  provider: ProviderConfig,
  ses: Session,
  popupPreferences: Partial<WebPreferences> = {},
): void {
  contents.setWindowOpenHandler(({ url }) => {
    const providerAuth =
      isProviderURL(provider, url) && isProviderSignInPath(new URL(url).pathname);
    if (isAuthURL(url) || providerAuth) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          ...(win ? { parent: win } : {}),
          width: 660,
          height: 760,
          autoHideMenuBar: true,
          ...checkWindowOptions,
          webPreferences: {
            session: ses,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            ...popupPreferences,
          },
        },
      };
    }
    notify('This link was blocked.');
    return { action: 'deny' };
  });
  contents.on('did-create-window', popup => {
    const popupId = popup.webContents.id;
    authPopups.add(popupId);
    popup.once('closed', () => authPopups.delete(popupId));
    contents.once('destroyed', () => {
      if (!popup.isDestroyed()) popup.destroy();
    });
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    popup.webContents.on('will-navigate', restrictNavigation);
    popup.webContents.on('will-redirect', restrictNavigation);
  });
  function restrictNavigation(event: ElectronEvent, destination: string): void {
    const rawEvent: unknown = event;
    if (
      typeof rawEvent === 'object' &&
      rawEvent !== null &&
      'isMainFrame' in rawEvent &&
      rawEvent.isMainFrame === false
    ) {
      return;
    }
    const url =
      typeof rawEvent === 'object' &&
      rawEvent !== null &&
      'url' in rawEvent &&
      typeof rawEvent.url === 'string' &&
      rawEvent.url
        ? rawEvent.url
        : destination;
    if (!isProviderURL(provider, url) && !isAuthURL(url)) {
      event.preventDefault();
      notify('Navigation outside this provider was blocked.');
    }
  }
  contents.on('will-navigate', restrictNavigation);
  contents.on('will-redirect', restrictNavigation);
}

// The private page lives in one Chromium guest for the whole conversation.
// Only the local shell may attach the blank guest requested by the main process.
let guestRequest: GuestMountRequest | null = null;
function attachProviderGuest(
  provider: ProviderConfig,
  ses: Session,
  record: ConversationRecord,
): Promise<LiveSession> {
  const shellTarget = requireShellContents();
  return new Promise<LiveSession>((resolve, reject) => {
    const src = `about:blank#${randomUUID()}`;
    const partition = `persist:just-chat-${provider.id}`;
    const previous = screen;
    function failed(): void {
      if (guestRequest?.src !== src) return;
      guestRequest = null;
      clearTimeout(timer);
      if (current?.record === record) {
        detachView();
        screen = previous;
        publish();
      } else if (!shellTarget.isDestroyed()) shellTarget.send(IPC_CHANNELS.appUnmountProvider);
      reject(new Error('The private chat could not open.'));
    }
    const timer = setTimeout(failed, 10000);
    guestRequest = {
      provider,
      ses,
      partition,
      src,
      attached(contents) {
        const target = createSession(contents, record);
        contents.once('destroyed', failed);
        contents.once('did-finish-load', () => {
          if (guestRequest?.src !== src) return;
          guestRequest = null;
          clearTimeout(timer);
          contents.removeListener('destroyed', failed);
          resolve(target);
        });
        // The local editor can take a draft while Chromium starts the blank
        // page. Navigation and subsequent actions still wait for it to load.
        current = target;
        screen = 'provider';
        notice = '';
        lastError = '';
        setVisible();
        publish();
      },
    };
    shellTarget.send(IPC_CHANNELS.appMountProvider, { src, partition });
  });
}

function createSession(contents: WebContents, record: ConversationRecord): LiveSession {
  const target: LiveSession = {
    contents,
    record,
    documentVersion: 0,
    sentDocumentVersion: -1,
    sessionId: randomUUID(),
    panel: '',
    panelVersion: 0,
    liveKeys: {},
    sending: false,
    generating: false,
    reply: new Reply(record.provider, notify => {
      if (current !== target) return;
      saveReplyStatus(target);
      publish();
      if (
        notify &&
        providerReady(target) &&
        !target.requestIssue &&
        !target.deliveryIssue &&
        !target.usageLimit
      ) {
        showReplyNotification(target);
      }
    }),
    activity: '',
    usageLimit: '',
    controls: [],
    baseline: structuredClone(record.messages),
    verified: false,
    overlay: null,
    everVerified: false,
    routeVerified: false,
    reloadPending: false,
    claudeReload: null,
    pendingNavigation: false,
    signInNavigation: false,
    crashed: false,
    pageIssue: '',
    requestIssue: '',
    sendRequests: new Set(),
    replyPhotos: new Set(),
    evidence: 'Waiting for the provider',
    loading: true,
    savedAt: null,
    pending: Promise.resolve(),
    pendingByRecord: new Map(),
    unsavedCloseGuard: null,
    lastUnsavedCloseGuard: null,
    sessionMessages: [],
    continuation: null,
    resultKey: '',
    resultHeight: 0,
    resultStyle: null,
    composerReady: false,
    accountChanged: false,
    submittedText: '',
    lastSubmittedStart: -1,
    sentAt: 0,
    delivery: null,
    deliveryIssue: '',
    verificationTimer: null,
    turnKeys: [],
    establishedAssistantKeys: new Set(),
    retiredEchoKeys: new Set(),
    submittedEchoes: new Map(),
    nativeKey: '',
    fileOpening: null,
    fileTitle: '',
    fileFrameTreeNodeId: null,
    fileDownload: null,
    filePreview: null,
    activatingKey: null,
    saveError: null,
    saveRevision: 0,
    latestRecords: new Map(),
    failedRecords: new Map(),
    savedAckSeqByRecord: new Map(),
    staleTurnKeys: new Map(),
    staleRouteTranscripts: [],
    routeRecords: new Map(),
    lastRawSnapshotTranscript: null,
    pendingSnapshotBatch: null,
    activeFlush: null,
    flushPromise: null,
    flushMode: null,
    flushRecordId: null,
    overflows: new Map(),
    get archiveLimitReached() {
      return this.overflows.has(this.record.id);
    },
    get archiveLimitOverflow() {
      return this.overflows.get(this.record.id) ?? null;
    },
  };
  return target;
}

async function openProvider(
  providerId: ProviderId,
  existingId?: ConversationId,
): Promise<ShellState> {
  const provider = providerFor(providerId);
  if (existingId) {
    const preflight = await archive.get(existingId);
    if (preflight.provider !== providerId) throw new Error('Conversation provider mismatch.');
  }
  await closeView();
  const record = existingId ? await archive.get(existingId) : newConversation(providerId);
  if (record.provider !== providerId) throw new Error('Conversation provider mismatch.');
  const ses = await providerSession(provider);
  const target = await attachProviderGuest(provider, ses, record);
  const { contents } = target;
  contents.on('before-input-event', (event, input) => {
    handleShellShortcut(event, input, true);
  });
  contents.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type === 'mouseDown') void history?.setOpen(false);
  });
  configureNavigation(contents, provider, ses, {
    preload: providerPreloadPath,
    additionalArguments: [`--just-chat-provider=${provider.id}`],
  });
  contents.on('did-start-navigation', (_event, url, inPlace, isMainFrame) => {
    if (current !== target || !isMainFrame) return;
    // Claude may replace history state at the same address before its rows return.
    if (!inPlace || url !== target.claudeReload?.url) target.claudeReload = null;
    if (isSignInURL(provider, url) || isProviderAuthStepURL(provider, url)) {
      target.signInNavigation = true;
    } else if (!inPlace) {
      target.signInNavigation = false;
    }
    if (
      (target.sending || Date.now() - target.sentAt < 5000) &&
      (target.verified || target.verificationTimer)
    ) {
      if (target.verificationTimer) clearTimeout(target.verificationTimer);
      target.verificationTimer = setTimeout(() => {
        target.verificationTimer = null;
        if (current === target && !target.verified) publish();
      }, 2000);
    }
    if (!inPlace) {
      target.pendingNavigation = true;
      target.documentVersion++;
      target.replyPhotos.clear();
      target.sendRequests.clear();
      target.resultStyle = null;
      target.usageLimit = '';
      target.controls = [];
    }
    if (target.resultKey || target.panel === 'inline') closePanel(target);
    target.liveKeys = {};
    target.generating = false;
    target.verified = false;
    target.overlay = null;
    target.evidence = 'Checking private mode';
    publish();
  });
  const updateAccess = (url: string): void => {
    target.pageIssue =
      URL.parse(url)?.hostname === 'consent.google.com'
        ? 'consent'
        : isSignInURL(provider, url) || isProviderAuthStepURL(provider, url)
          ? 'sign-in'
          : '';
  };
  contents.on('did-navigate', (_event, url) => {
    if (current !== target) return;
    target.pendingNavigation = false;
    target.signInNavigation = false;
    updateAccess(url);
    syncConversationRoute(target, url);
    publish();
  });
  contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (current !== target || !isMainFrame) return;
    const navUrl = url || contents.getURL();
    if (!target.pendingNavigation) {
      target.signInNavigation = false;
      updateAccess(navUrl);
    }
    syncConversationRoute(target, navUrl);
    if (!target.pendingNavigation && !target.signInNavigation) {
      contents.send(IPC_CHANNELS.providerCheck);
    }
    publish();
  });
  contents.on('will-redirect', details => {
    if (!details.isMainFrame && !allowsWidgetNavigation(target, details.frame, details.url)) {
      details.preventDefault();
    }
  });
  contents.on('will-frame-navigate', details => {
    if (!details.isMainFrame && !allowsWidgetNavigation(target, details.frame, details.url)) {
      details.preventDefault();
      return;
    }
    if (
      current !== target ||
      details.isMainFrame ||
      target.panel !== 'file' ||
      target.filePreview ||
      target.fileFrameTreeNodeId === null
    ) {
      return;
    }
    if (
      details.frame?.frameTreeNodeId === target.fileFrameTreeNodeId &&
      !isAllowedHostedFileURL(provider.id, details.url)
    ) {
      details.preventDefault();
      closePanel(target);
      notify('The file preview left its allowed address and was closed.');
    }
  });
  contents.on(
    'did-frame-navigate',
    (_event, url, _code, _status, isMainFrame, frameProcessId, frameRoutingId) => {
      if (current !== target || isMainFrame) return;
      const navFrame = webFrameMain.fromId(frameProcessId, frameRoutingId);
      // Navigation can start before a preview is bound. Recheck the
      // committed document immediately, before its resources finish loading.
      if (
        navFrame &&
        !navFrame.detached &&
        !allowsWidgetNavigation(target, navFrame, navFrame.url || url)
      ) {
        closePanel(target);
        publish();
        return;
      }
      if (target.panel !== 'file' || target.filePreview || target.fileFrameTreeNodeId === null)
        return;
      if (navFrame && navFrame.frameTreeNodeId !== target.fileFrameTreeNodeId) return;
      const frame =
        navFrame ??
        contents.mainFrame.framesInSubtree.find(
          f => f.frameTreeNodeId === target.fileFrameTreeNodeId,
        );
      if (!frame || frame.detached || !isAllowedHostedFileURL(provider.id, frame.url || url)) {
        closePanel(target);
        notify('The file preview left its allowed address and was closed.');
      }
    },
  );
  const recoverAfterCancelledNavigation = (): void => {
    if (current !== target || target.contents.isDestroyed()) return;
    target.loading = false;
    target.pendingNavigation = false;
    target.signInNavigation = false;
    const currentUrl = target.contents.getURL();
    if ((!target.verified || target.reloadPending) && isProviderURL(provider, currentUrl)) {
      target.contents.send(IPC_CHANNELS.providerCheck);
    }
    publish();
  };
  const loadFailed = (): void => {
    target.loading = false;
    target.pendingNavigation = false;
    target.signInNavigation = false;
    target.verified = false;
    target.overlay = null;
    target.pageIssue = 'load';
    publish();
  };
  contents.on('did-fail-load', (_event, code, _desc, _url, isMainFrame) => {
    if (current !== target || !isMainFrame) return;
    if (code === -3) recoverAfterCancelledNavigation();
    else loadFailed();
  });
  contents.on('did-stop-loading', () => {
    if (current !== target || target.contents.isLoading()) return;
    if (!target.verified || target.loading || target.pendingNavigation || target.signInNavigation) {
      recoverAfterCancelledNavigation();
    }
  });
  contents.on('did-finish-load', () => {
    if (current !== target) return;
    target.loading = false;
    target.contents.send(IPC_CHANNELS.providerCheck);
    publish();
  });
  contents.once('destroyed', () => {
    if (current !== target) return;
    clearTimeout(target.delivery?.timer);
    target.reply.reset();
    closePanel(target);
    current = null;
    if (screen === 'provider') screen = 'home';
    publish();
  });
  contents.on('render-process-gone', () => {
    if (current !== target) return;
    closePanel(target);
    clearTimeout(target.delivery?.timer);
    target.delivery = null;
    target.reply.pageStopped();
    target.crashed = true;
    target.composerReady = false;
    target.liveKeys = {};
    target.verified = false;
    target.overlay = null;
    target.loading = false;
    target.sending = false;
    target.generating = false;
    fail(
      new Error(
        'The website stopped responding. Your saved chats are safe. Choose Reload website or New chat.',
      ),
    );
  });
  // Match a standard browser UA without weakening web security or certificates.
  const ua = providerUserAgent(contents);
  void contents.loadURL(provider.url, { userAgent: ua }).catch((error: unknown) => {
    if (current === target && errorCode(error) !== 'ERR_ABORTED') loadFailed();
  });
  return shellState();
}

// Chromium's user stylesheet also works on providers with a strict style CSP.
// Moving the original response to the top layer preserves iframe browsing contexts.
const resultBackdrop =
  'html:not(:has([data-just-chat-result]:popover-open,[data-just-chat-file]:is(:popover-open,:modal)))::after';
const liveFrame = 'iframe[data-jc-frame-slot][data-jc-live-frame]:popover-open';
const inlineTargets = `[data-just-chat-result=inline]:popover-open, ${liveFrame}`;
const inlineTheme = readFileSync(path.join(distRoot, 'renderer', 'theme.css'), 'utf8').replace(
  ':root',
  `${inlineTargets}, ${resultBackdrop}`,
);
const resultCSS = `
  ${inlineTheme}
  ${readFileSync(path.join(distRoot, 'renderer', 'result-theme.css'), 'utf8')}
  [data-just-chat-result]:popover-open, [data-just-chat-file]:is(:popover-open,:modal) {
    position: fixed !important; inset: 0 !important; display: block !important;
    box-sizing: border-box !important; width: 100% !important; height: 100% !important;
    max-width: none !important; max-height: none !important; margin: 0 !important;
    padding: 12px !important; overflow: auto !important; border: 0 !important;
    background-color: Canvas !important; color: CanvasText !important;
  }
  [data-just-chat-result=inline]:popover-open {
    position:absolute !important;
    inset: 0 0 auto 0 !important;
    height: auto !important; max-height: none !important; min-height:0 !important;
    overflow:clip !important; padding:3px !important; color-scheme:light dark !important;
    background:var(--jc-field) !important; color:var(--jc-ink) !important;
    font-family:var(--jc-font) !important; font-size:15px !important; line-height:1.65 !important;
    --color-background-primary:var(--jc-field); --color-background-secondary:var(--jc-control-fill);
    --color-text-primary:var(--jc-ink); --color-text-secondary:var(--jc-quiet);
    --color-border-secondary:var(--jc-line); --color-border-tertiary:var(--jc-line);
  }
  /* Cover the provider page behind the promoted preview documents. */
  [data-just-chat-result=inline][data-jc-has-live-frame]:popover-open::after {
    content:'' !important; position:fixed !important; inset:0 !important;
    background:var(--jc-field) !important; z-index:2147483647 !important;
    pointer-events:auto !important;
  }
  /* The browser drops :focus from the outer iframe when Tab passes from
     one preview to the next. Keep covered controls out of the tab order. */
  html[data-jc-widget-focus]:has(${liveFrame}) body :not(${liveFrame}, :has(${liveFrame})) {
    interactivity: inert !important;
  }
  ${liveFrame} {
    display:block !important; position:fixed !important; inset:attr(data-jc-frame-top px, 0px) 0 auto !important;
    width:100% !important; height:attr(data-jc-live-frame px) !important; box-sizing:border-box !important;
    min-width:0 !important; min-height:0 !important; max-width:none !important; max-height:none !important;
    padding:0 !important; margin:0 !important; border:0 !important; transform:none !important;
    visibility:visible !important; pointer-events:auto !important;
    color-scheme:light dark !important; background:var(--jc-field) !important;
  }
  iframe[data-jc-live-frame]::backdrop { background:transparent !important; pointer-events:none !important; }
  [data-just-chat-file]:is(:popover-open,:modal) { overflow:hidden !important; padding:0 !important; }
  [data-just-chat-file] * { visibility:hidden !important; }
  [data-just-chat-file] [data-just-chat-file-frame] {
    position:fixed !important; inset:0 !important; width:100% !important; height:100% !important;
    margin:0 !important; border:0 !important; visibility:visible !important; pointer-events:auto !important;
  }
  html:has(${inlineTargets}), html:has(${inlineTargets}) body { overflow:clip !important; }
  [data-just-chat-result]::backdrop { background: Canvas !important; }
  [data-just-chat-result=inline]::backdrop { background:var(--jc-field) !important; }
  ${resultBackdrop} {
    content: ''; position: fixed; inset: 0; z-index: 2147483647;
    color-scheme:light dark !important; background:var(--jc-field) !important;
  }`;

function closePanel(target: LiveSession): void {
  const result = Boolean(target.resultKey) || target.panel === 'inline';
  clearWidgetFrames(target);
  target.panelVersion++;
  target.resultKey = '';
  target.resultHeight = 0;
  target.panel = '';
  target.fileOpening = null;
  target.fileTitle = '';
  target.fileFrameTreeNodeId = null;
  const download = target.fileDownload;
  target.fileDownload = null;
  download?.cancel();
  target.filePreview?.close();
  target.filePreview = null;
  shellContents?.send(IPC_CHANNELS.appParkProvider, {
    sessionId: target.sessionId,
    version: target.panelVersion,
  });
  if (result && !target.contents.isDestroyed()) {
    target.contents.send(IPC_CHANNELS.providerCloseResult);
  }
}

const rawRecordListSchema = z.array(z.unknown());
const rawRecordSchema = z.record(z.string(), z.unknown());

function sanitizeControls(list: unknown): ComposerControl[] {
  const parsedList = rawRecordListSchema.safeParse(list);
  if (!parsedList.success) return [];
  const seen = new Set<string>();
  const out: ComposerControl[] = [];
  for (const item of parsedList.data) {
    const parsedRec = rawRecordSchema.safeParse(item);
    if (!parsedRec.success) continue;
    const rec = parsedRec.data;
    const parsedKind = composerControlKindSchema.safeParse(rec['kind']);
    const controlType =
      rec['controlType'] === 'menu' || rec['controlType'] === 'toggle' ? rec['controlType'] : null;
    const label = typeof rec['label'] === 'string' ? rec['label'].trim().slice(0, 64) : '';
    if (!parsedKind.success || !controlType || !label || seen.has(parsedKind.data)) continue;
    seen.add(parsedKind.data);
    if (controlType === 'toggle') {
      out.push({
        kind: parsedKind.data,
        label,
        controlType: 'toggle',
        disabled: Boolean(rec['disabled']),
        active: Boolean(rec['active']),
      });
    } else {
      out.push({
        kind: parsedKind.data,
        label,
        controlType: 'menu',
        disabled: Boolean(rec['disabled']),
      });
    }
  }
  return out;
}

function sanitizeControlOptions(list: unknown): ComposerControlOption[] {
  const parsedList = rawRecordListSchema.safeParse(list);
  if (!parsedList.success) return [];
  const choices: ComposerControlOption[] = [];
  const effort: ComposerControlOption[] = [];
  const limit = 24;
  // The provider can return rows from the main menu, More models and thinking effort.
  for (const item of parsedList.data.slice(0, 3 * limit)) {
    const parsedRec = rawRecordSchema.safeParse(item);
    if (!parsedRec.success) continue;
    const rec = parsedRec.data;
    const group = rec['kind'] === 'effort' ? effort : choices;
    if (group.length >= limit) continue;
    const label = typeof rec['label'] === 'string' ? rec['label'].trim().slice(0, 64) : '';
    if (!label) continue;
    group.push({
      ...(rec['kind'] === 'effort' ? { kind: 'effort' as const } : {}),
      label,
      description:
        typeof rec['description'] === 'string' ? rec['description'].trim().slice(0, 90) : '',
      selected: Boolean(rec['selected']),
      disabled: Boolean(rec['disabled']),
    });
  }
  return [...choices, ...effort];
}

type ProviderCommandPayload<A extends ProviderCommandRequest['action']> =
  Extract<ProviderCommandRequest, { action: A }> extends { value: infer V } ? V : undefined;

function providerCommand<A extends ProviderCommandRequest['action']>(
  target: LiveSession,
  action: A,
  ...rest: ProviderCommandPayload<A> extends undefined ? [] : [ProviderCommandPayload<A>]
): Promise<ProviderReplyData | undefined> {
  const id = randomUUID();
  // Rich text editors can spend several seconds inserting a multiline paste.
  // Expire the click before the main process stops waiting for its result.
  const commandWindow = action === 'send' ? SEND_WINDOW_MS : 3000;
  const expiresAt = Date.now() + commandWindow;
  let request: ProviderCommandRequest;
  switch (action) {
    case 'prepare-widget-focus':
      request = { id, action, value: providerFocusWidgetSchema.parse(rest[0]), expiresAt };
      break;
    case 'stop': {
      const value = rest[0];
      if (
        typeof value !== 'object' ||
        value === null ||
        !('key' in value) ||
        !('expectedRouteKey' in value)
      ) {
        throw new Error('Invalid stop request.');
      }
      request = {
        id,
        action: 'stop',
        value: { key: String(value.key), expectedRouteKey: String(value.expectedRouteKey) },
        expiresAt,
      };
      break;
    }
    case 'verify':
      request = { id, action: 'verify', expiresAt };
      break;
    case 'verify-now':
      request = { id, action: 'verify-now', expiresAt };
      break;
    case 'send': {
      const value = rest[0];
      if (
        typeof value !== 'object' ||
        value === null ||
        !('text' in value) ||
        !('expectedRouteKey' in value)
      ) {
        throw new Error('Invalid send payload.');
      }
      request = {
        id,
        action: 'send',
        value: { text: String(value.text), expectedRouteKey: String(value.expectedRouteKey) },
        expiresAt,
      };
      break;
    }
    case 'widget-control': {
      const value = rest[0];
      if (
        typeof value !== 'object' ||
        value === null ||
        !('key' in value) ||
        !('control' in value) ||
        !('value' in value)
      ) {
        throw new Error('Invalid widget control payload.');
      }
      request = {
        id,
        action: 'widget-control',
        value: {
          key: String(value.key),
          control: Number(value.control),
          value: String(value.value),
        },
        expiresAt,
      };
      break;
    }
    case 'result': {
      const value = rest[0];
      if (
        typeof value !== 'object' ||
        value === null ||
        !('key' in value) ||
        !('inline' in value)
      ) {
        throw new Error('Invalid result payload.');
      }
      request = {
        id,
        action: 'result',
        value: { key: String(value.key), inline: Boolean(value.inline) },
        expiresAt,
      };
      break;
    }
    case 'control-options': {
      const value = rest[0];
      if (typeof value !== 'object' || value === null || !('kind' in value)) {
        throw new Error('Invalid control options payload.');
      }
      const parsedKind = composerControlKindSchema.parse(value.kind);
      request = { id, action: 'control-options', value: { kind: parsedKind }, expiresAt };
      break;
    }
    case 'control-select': {
      const value = rest[0];
      if (
        typeof value !== 'object' ||
        value === null ||
        !('kind' in value) ||
        !('label' in value)
      ) {
        throw new Error('Invalid control select payload.');
      }
      const parsedKind = composerControlKindSchema.parse(value.kind);
      request = {
        id,
        action: 'control-select',
        value: { kind: parsedKind, label: String(value.label) },
        expiresAt,
      };
      break;
    }
  }

  return new Promise<ProviderReplyData | undefined>((resolve, reject) => {
    const delivery = action === 'send' ? target.delivery : null;
    const panelVersion = target.panelVersion;
    let activatingLink = false;
    function finish(error?: string, data?: ProviderReplyData): void {
      if (delivery) delete delivery.onEcho;
      clearTimeout(timer);
      if (!target.contents.isDestroyed()) {
        target.contents.removeListener('render-process-gone', onGone);
        target.contents.removeListener('destroyed', onPreviewClosed);
      }
      ipcMain.removeListener(IPC_CHANNELS.providerReply, onReply);
      if (error) reject(new Error(error.slice(0, 300)));
      else resolve(data);
    }
    function onGone(): void {
      finish('The website stopped responding.');
    }
    // A normal chat switch destroys the guest without a renderer crash.
    // The old preview cannot reply, and the next chat needs to bind its own.
    function onPreviewClosed(): void {
      finish();
    }
    function onReply(
      event: IpcMainEvent,
      rawRequest: unknown,
      rawError: unknown,
      rawData: unknown,
    ): void {
      if (current !== target || !isCurrentSender(event)) return;
      const parsed = providerReplyArgsSchema.safeParse([rawRequest, rawError, rawData]);
      if (!parsed.success) return;
      const [replyId, replyError, replyData] = parsed.data;
      if (replyId !== id) return;
      // Only a pending user click can request one native Enter. Wait for
      // the preload to confirm which element actually received it.
      if (replyData?.activateLink && !replyError) {
        if (
          !activatingLink &&
          request.action === 'widget-control' &&
          target.record.provider === CHATGPT_ID &&
          target.verified &&
          screen === 'provider' &&
          target.panel === 'inline' &&
          target.panelVersion === panelVersion &&
          target.resultKey === request.value.key
        ) {
          activatingLink = true;
          target.contents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
          target.contents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
        } else if (!activatingLink) {
          target.contents.send(IPC_CHANNELS.providerCancelLink, id);
          finish();
        }
        return;
      }
      finish(replyError || undefined, replyData);
    }
    const timer = setTimeout(
      () => {
        // A dropped key or a late activation request must not leave the
        // preload waiting for Enter after this command has expired.
        if (
          action === 'widget-control' &&
          target.record.provider === CHATGPT_ID &&
          !target.contents.isDestroyed()
        ) {
          target.contents.send(IPC_CHANNELS.providerCancelLink, id);
        }
        finish(
          action === 'send'
            ? 'The private chat didn’t respond.'
            : 'The provider did not confirm the action.',
        );
      },
      action === 'verify' || action === 'verify-now'
        ? 1500
        : action === 'send'
          ? commandWindow + 2000
          : 10000,
    );
    if (delivery)
      delivery.onEcho = () => {
        finish();
      };
    ipcMain.on(IPC_CHANNELS.providerReply, onReply);
    target.contents.once('render-process-gone', onGone);
    if (action === 'result' || action === 'prepare-widget-focus')
      target.contents.once('destroyed', onPreviewClosed);
    target.contents.send(IPC_CHANNELS.providerCommand, request);
  });
}

function forgetLiveKey(target: LiveSession, key: string): void {
  target.liveKeys = Object.fromEntries(
    Object.entries(target.liveKeys).filter(([, liveKey]) => liveKey !== key),
  );
}

ipcMain.on(IPC_CHANNELS.providerResultClosed, (event, raw: unknown) => {
  const parsed = providerResultClosedPayloadSchema.safeParse(raw);
  if (!parsed.success || !isCurrentSender(event) || !current) return;
  const { key, retained, detached } = parsed.data;
  if (current.resultKey === key) {
    if (
      retained &&
      retained !== key &&
      current.verified &&
      current.panel === 'inline' &&
      Object.values(current.liveKeys).includes(retained) &&
      widgetFrameBinding(current, retained)?.version !== undefined
    ) {
      // The selected answer is gone, but a verified sandbox from another
      // answer is still in use. Invalidate only the outgoing selection.
      current.panelVersion++;
      current.resultKey = '';
      current.resultHeight = 0;
      forgetLiveKey(current, key);
    } else {
      closePanel(current);
      publish();
      return;
    }
    publish();
  } else if (detached && widgetFrameBinding(current, key)?.version !== undefined) {
    // Drop the detached turn before the renderer tries to restore its
    // frame. The incoming snapshot may use a different key for this row.
    forgetLiveKey(current, key);
    publish();
  }
  // Retire only this binding. A replacement must pass the same checks
  // as a newly opened result, even if its old key reappears.
  const version = releaseWidgetFrame(current, key);
  if (version === undefined) return;
  shellContents?.send(IPC_CHANNELS.appWidgetLayout, {
    sessionId: current.sessionId,
    version,
    key,
    layout: { released: true },
  });
});

ipcMain.on(IPC_CHANNELS.providerFileOpening, (event, rawValue: unknown) => {
  const parsed = providerFileOpeningPayloadSchema.safeParse(rawValue);
  if (
    parsed.success &&
    isCurrentSender(event) &&
    current?.verified &&
    current.panel === 'inline' &&
    !current.fileOpening &&
    current.resultKey === parsed.data.key &&
    current.activatingKey === parsed.data.key
  ) {
    current.fileOpening = parsed.data.kind;
    publish();
  }
});

function isAllowedHostedFileURL(
  providerId: ProviderId,
  raw: string,
  { allowInitialBlank = false }: { readonly allowInitialBlank?: boolean } = {},
): boolean {
  try {
    if (allowInitialBlank && (!raw || raw === 'about:blank')) return true;
    if (raw === 'about:srcdoc' || /^data:text\/html[;,]/i.test(raw)) return true;
    const parsed = new URL(raw);
    if (parsed.protocol === 'blob:') {
      return (
        parsed.origin === 'null' ||
        providerFor(providerId).hosts.includes(new URL(parsed.origin).hostname)
      );
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
      return false;
    }
    if (providerId === CLAUDE_ID) return parsed.hostname === 'www.claudeusercontent.com';
    if (providerId === GEMINI_ID) return /(?:^|\.)scf\.usercontent\.goog$/i.test(parsed.hostname);
    return false;
  } catch {
    return false;
  }
}

ipcMain.on(
  IPC_CHANNELS.providerFileReady,
  (event, rawKey: unknown, rawTitle: unknown, rawFrameToken: unknown, rawFrameUrl: unknown) => {
    void (async () => {
      if (!isCurrentSender(event) || current?.fileOpening !== 'document' || current.fileDownload)
        return;
      const parsed = providerFileReadyArgsSchema.safeParse([
        rawKey,
        rawTitle,
        rawFrameToken,
        rawFrameUrl,
      ]);
      if (!parsed.success) return;
      const [key, title, frameToken, frameUrl] = parsed.data;
      const target = current;
      if (target.resultKey !== key) return;
      const providerId = target.record.provider;
      const declaredOk = isAllowedHostedFileURL(providerId, frameUrl);
      if (!declaredOk) {
        closePanel(target);
        notify(previewError);
        return;
      }
      const version = target.panelVersion;
      const stillOpening = (): boolean =>
        current === target &&
        target.panelVersion === version &&
        target.fileOpening === 'document' &&
        !target.fileDownload &&
        target.resultKey === key &&
        !target.contents.isDestroyed();
      const findFrame = () => {
        const subframes = target.contents.mainFrame.framesInSubtree.filter(
          f => f !== target.contents.mainFrame && !f.detached,
        );
        if (frameToken) {
          const exact = subframes.find(f => f.frameToken === frameToken);
          if (exact) return exact;
        }
        return (
          subframes.find(f => f.url === frameUrl && isAllowedHostedFileURL(providerId, f.url)) ??
          null
        );
      };
      let frame = findFrame();
      const deadline = Date.now() + 4000;
      while ((!frame?.url || frame.url === 'about:blank') && Date.now() < deadline) {
        await new Promise<void>(resolve => setTimeout(resolve, 60));
        if (!stillOpening()) return;
        frame = findFrame();
      }
      if (!frame || !isAllowedHostedFileURL(providerId, frame.url)) {
        closePanel(target);
        notify(previewError);
        return;
      }
      target.fileOpening = null;
      target.fileFrameTreeNodeId = frame.frameTreeNodeId;
      target.panel = 'file';
      target.fileTitle = title.slice(0, 120);
      publish();
    })();
  },
);

ipcMain.on(IPC_CHANNELS.providerFileEnded, (event, rawKey: unknown) => {
  const parsed = providerFileEndedPayloadSchema.safeParse(rawKey);
  if (
    !parsed.success ||
    !isCurrentSender(event) ||
    !current?.fileOpening ||
    current.fileDownload ||
    current.resultKey !== parsed.data
  ) {
    return;
  }
  current.fileOpening = null;
  if (!current.verified) closePanel(current);
  notify(previewError);
});

// Embedded documents and media keep their native event handlers. Reveal the
// guest once its final response has painted. Chromium can acknowledge a new
// viewport several frames before it supplies that viewport's first pixels.
registerWidgetFrames(ipcMain, isCurrentSender, () => current, widgetScripts);

ipcMain.on(IPC_CHANNELS.providerWidgetLayout, (event, rawKey: unknown, rawLayout: unknown) => {
  if (!isCurrentSender(event) || !current?.verified) return;
  const parsed = providerWidgetLayoutArgsSchema.safeParse([rawKey, rawLayout]);
  if (!parsed.success) return;
  const [key, layout] = parsed.data;
  // An earlier running document can still resize. It cannot replace a
  // reply's contents or publish measurements for a new binding.
  const version =
    key === current.resultKey
      ? current.panelVersion
      : typeof layout !== 'string' &&
          current.panel === 'inline' &&
          Object.values(current.liveKeys).includes(key)
        ? widgetFrameBinding(current, key)?.version
        : undefined;
  if (version === undefined) return;
  shellContents?.send(IPC_CHANNELS.appWidgetLayout, {
    sessionId: current.sessionId,
    version,
    key,
    layout,
  });
});

ipcMain.on(IPC_CHANNELS.providerResultHeight, (event, rawKey: unknown, rawHeight: unknown) => {
  if (!isCurrentSender(event) || !current?.verified) return;
  const parsed = providerResultHeightArgsSchema.safeParse([rawKey, rawHeight]);
  if (!parsed.success) return;
  const [key, rawNumber] = parsed.data;
  if (current.resultKey !== key) return;
  current.resultHeight = Math.min(2000000, Math.max(40, Math.ceil(rawNumber)));
  publish();
});

// Held at module scope so the click handler survives garbage collection.
let replyNotification: { popup: Notification; sessionId: string; count: number } | null = null;

function showReplyNotification(target: LiveSession): void {
  // Automated checks run with a hidden window and must not post to the user's desktop.
  if (hiddenCheck || visualCheck || reviewCheck) return;
  if (current !== target || target.generating) return;
  if (!win || win.isDestroyed()) return;
  if (win.isFocused()) return;
  if (!Notification.isSupported()) return;
  const provider = providerFor(target.record.provider).name;
  const named = target.record.title !== 'New conversation';
  const reply = target.record.messages.at(-1);
  if (reply?.role !== 'assistant') return;
  const replyText = reply.content.replace(/\s+/g, ' ').trim();
  replyNotification?.popup.close();
  const popup = new Notification({
    title: named ? target.record.title : provider,
    ...(named ? { subtitle: provider } : {}),
    body: replyText.slice(0, 200) || `${provider} finished replying.`,
  });
  replyNotification = { popup, sessionId: target.sessionId, count: target.record.messages.length };
  popup.on('click', revealWindow);
  popup.show();
}

ipcMain.on(IPC_CHANNELS.providerState, (event, rawValue: unknown) => {
  if (!isCurrentSender(event) || !current) return;
  const parsed = providerStatePayloadSchema.safeParse(rawValue);
  if (!parsed.success) {
    current.verified = false;
    current.overlay = null;
    current.controls = [];
    current.evidence = 'Private mode could not be verified.';
    if (current.resultKey || current.fileOpening || current.panel) {
      closePanel(current);
      setVisible();
    }
    publish();
    return;
  }
  const value = parsed.data;
  if (
    current.signInNavigation ||
    current.pendingNavigation ||
    current.pageIssue === 'load' ||
    current.crashed
  )
    return;
  // The Stop gesture arrives before the provider updates its controls and activity.
  if (value.verified && value.stopped && value.generating === undefined) {
    current.reply.observe(value);
    return;
  }
  if (value.pageIssue !== undefined) {
    const signingIn = !value.verified && current.nativeKey.startsWith('auth:');
    current.pageIssue =
      signingIn && (!value.pageIssue || value.pageIssue === 'language')
        ? 'sign-in'
        : value.pageIssue;
  }
  if (
    current.reloadPending &&
    value.verified &&
    value.composerReady &&
    !value.generating &&
    (!current.composerReady || current.generating)
  ) {
    // The preload deduplicates empty snapshots even when the composer becomes idle.
    current.contents.send(IPC_CHANNELS.providerCheck);
  }
  current.overlay = value.overlay ?? null;
  current.verified = value.verified && !current.overlay;
  if (current.verified) {
    current.everVerified = true;
    current.routeVerified = true;
  }
  if (current.verified && current.verificationTimer) {
    clearTimeout(current.verificationTimer);
    current.verificationTimer = null;
  }
  if (typeof value.accountChanged === 'boolean') current.accountChanged = value.accountChanged;
  if (typeof value.composerReady === 'boolean') current.composerReady = value.composerReady;
  current.reply.observe(value);
  if (current.reply.status === 'interrupted' || current.reply.status === 'stopped') {
    saveReplyStatus(current);
  }
  if (
    current.reply.status === 'interrupted' &&
    replyNotification?.sessionId === current.sessionId &&
    replyNotification.count === current.record.messages.length
  ) {
    replyNotification.popup.close();
    replyNotification = null;
  }
  if (typeof value.generating === 'boolean') current.generating = value.generating;
  current.activity = typeof value.activity === 'string' ? value.activity.slice(0, 180) : '';
  const prevLimit = current.usageLimit;
  current.usageLimit =
    current.verified && typeof value.usageLimit === 'string'
      ? value.usageLimit.trim().slice(0, 200)
      : '';
  if (prevLimit && !current.usageLimit && current.deliveryIssue === prevLimit) {
    current.deliveryIssue = '';
  }
  // The send gesture reports private mode alone. An unchanged full report can
  // be skipped, so only replace verified controls when the provider lists them.
  if (!current.overlay) {
    if (!current.verified) current.controls = [];
    else if (value.controls !== undefined) current.controls = sanitizeControls(value.controls);
  }
  if (current.usageLimit && !current.generating && current.delivery?.commandDone) {
    clearTimeout(current.delivery.timer);
    current.delivery.missing = true;
    current.sending = false;
    current.deliveryIssue ||= current.usageLimit;
  }
  if (
    (!current.verified &&
      (current.resultKey || current.panel === 'inline') &&
      !current.fileOpening &&
      current.panel !== 'file') ||
    (current.verified &&
      current.composerReady &&
      !current.pageIssue &&
      current.panel === 'recovery')
  ) {
    closePanel(current);
    setVisible();
  }
  current.evidence = value.evidence.slice(0, 240);
  publish();
});

ipcMain.on(IPC_CHANNELS.providerBlocked, (event, rawValue: unknown) => {
  if (!isCurrentSender(event)) return;
  const parsed = providerBlockedPayloadSchema.safeParse(rawValue);
  if (parsed.success) notify(parsed.data.slice(0, 400));
});

ipcMain.on(IPC_CHANNELS.providerSnapshot, (event, rawValue: unknown) => {
  if (!isCurrentSender(event) || !current) return;
  const target = current;
  if (!target.verified) {
    const parsed = providerSnapshotPayloadSchema.safeParse(rawValue);
    if (parsed.success && parsed.data.flushId && target.activeFlush?.id === parsed.data.flushId) {
      target.activeFlush.routeTransition = true;
    }
    return;
  }
  let activeFlushId: string | undefined;
  try {
    const assembled = assembleSnapshotPayload(rawValue, target.pendingSnapshotBatch);
    activeFlushId = assembled.flushId;
    if (assembled.status === 'pending') {
      target.pendingSnapshotBatch = assembled.batch;
      return;
    }
    target.pendingSnapshotBatch = null;
    const rawMessages = assembled.messages;
    if (assembled.routeKey && assembled.routeKey !== target.nativeKey) {
      syncConversationRoute(target, target.contents.getURL());
      if (assembled.routeKey !== target.nativeKey) {
        if (activeFlushId && target.activeFlush?.id === activeFlushId) {
          target.activeFlush.routeTransition = true;
        }
        return;
      }
    }
    const validatedMessages = validateMessages(rawMessages, false);
    if (!validatedMessages.length) {
      // A temporary URL can host several chats. Only a verified, ready, empty
      // page after Reload starts a new one. An identified chat may still be loading.
      if (target.reloadPending && !target.loading && target.composerReady && !target.generating) {
        syncConversationRoute(target, target.contents.getURL(), true);
      }
      target.liveKeys = {};
      if (activeFlushId && target.activeFlush?.id === activeFlushId) {
        target.activeFlush.emptySnapshot = true;
        if (
          !hasActiveDelivery(target) &&
          !target.generating &&
          target.sessionMessages.length === 0
        ) {
          target.activeFlush.snapshotAccepted = true;
        }
      }
      publish();
      return;
    }
    const delivery = deliveryForRecord(target);
    const expectedDeliveryText = delivery?.routeRecovery?.text ?? delivery?.text;
    const firstValidated = validatedMessages[0];
    const firstRawKey = rawMessages[0]?.turnKey;
    // A provider can render the saved turns and a repeated question together.
    // Their keys change on reload, so anchor the restored prefix before matching the send.
    const last = target.lastRawSnapshotTranscript;
    // A partial viewport can omit identical exchanges. Compare the full session
    // in that case, keeping the provider's original text when it was complete.
    const previous =
      target.reloadPending && last?.length !== target.sessionMessages.length
        ? target.sessionMessages.map(m => [m.role, m.content] as const)
        : last;
    const lateRestore = takeClaudeReload(target, rawMessages, assembled.truncated);
    const restoredCount =
      target.reloadPending &&
      previous?.every(([role, content], i) => {
        const turn = validatedMessages[i];
        if (turn?.role !== role) return false;
        // The last reply may have continued streaming during reload.
        if (role === 'assistant' && i === previous.length - 1 && content.length > 0) {
          return turn.content.startsWith(content);
        }
        return turn.content === content;
      })
        ? previous.length
        : 0;
    const ownedUserKeySet = new Set<string>();
    const ownedTurnKeySet = new Set<string>();
    target.turnKeys.forEach((key, pos) => {
      if (typeof key !== 'string' || !key.length) return;
      ownedTurnKeySet.add(key);
      const savedMsg = target.sessionMessages[pos];
      if (savedMsg?.role === 'user') {
        ownedUserKeySet.add(key);
      }
    });
    const remountedCount = remountedChatGPTPrefix(target, rawMessages, delivery, ownedTurnKeySet);
    // Recognize the first visible user turn's ownership at any saved position in this route's
    // transcript (including virtualized tail views on restored routes).
    const firstUserOwnedByRoute =
      firstValidated?.role === 'user' &&
      typeof firstRawKey === 'string' &&
      firstRawKey.length > 0 &&
      (ownedUserKeySet.has(firstRawKey) || remountedCount > 0);
    const ownedIndices = new Set<number>();
    const establishedOwnedAssistantIndices = new Set<number>();
    const establishedNativeAssistantKeys = new Set<string>();
    for (const [idx, raw] of rawMessages.entries()) {
      const key = raw.turnKey;
      if (typeof key !== 'string' || !key.length) continue;
      if (lateRestore || idx < restoredCount || idx < remountedCount) {
        ownedIndices.add(idx);
        if (raw.role === 'assistant') {
          establishedOwnedAssistantIndices.add(idx);
          establishedNativeAssistantKeys.add(key);
        }
      } else if (ownedTurnKeySet.has(key) || target.establishedAssistantKeys.has(key)) {
        ownedIndices.add(idx);
        if (
          validatedMessages[idx]?.role === 'assistant' &&
          target.establishedAssistantKeys.has(key)
        ) {
          establishedOwnedAssistantIndices.add(idx);
        }
      }
    }
    const hasEstablishedExchange =
      target.sessionMessages.some(m => m.role === 'user') &&
      (target.establishedAssistantKeys.size > 0 ||
        target.sessionMessages.some(
          m =>
            m.role === 'assistant' &&
            !isRouteAssistantOverlappingStale(
              m.content,
              target.staleRouteTranscripts,
              target.nativeKey,
            ),
        ));
    const firstRouteUserContent =
      target.sessionMessages[0]?.role === 'user' ? target.sessionMessages[0].content : undefined;
    if (target.staleTurnKeys.size > 0 || target.staleRouteTranscripts.length > 0) {
      let overlapsStaleKey = false;
      const confirmedRemounts: string[] = [];
      for (const [idx, raw] of rawMessages.entries()) {
        const key = raw.turnKey;
        if (typeof key !== 'string' || !key.length) continue;
        const staleKeyEntry = target.staleTurnKeys.get(key);
        if (!staleKeyEntry) continue;
        if (
          staleKeyEntry.originRouteKey !== null &&
          staleKeyEntry.originRouteKey === target.nativeKey
        ) {
          continue;
        }
        if (staleKeyEntry.contentOnly) {
          const msgContent = validatedMessages[idx]?.content ?? '';
          // A redraw can arrive before the send that locates it in this chat.
          // Reconsider only text matches, and only if the whole snapshot passes.
          if (idx < remountedCount && msgContent === staleKeyEntry.content) {
            confirmedRemounts.push(key);
            continue;
          }
          if (
            staleKeyEntry.content !== undefined &&
            msgContent !== staleKeyEntry.content &&
            msgContent.startsWith(staleKeyEntry.content) &&
            !matchesAnyStaleRouteContent(msgContent, target.staleRouteTranscripts, target.nativeKey)
          ) {
            target.staleTurnKeys.delete(key);
            continue;
          }
        }
        overlapsStaleKey = true;
        break;
      }
      // The reply can arrive in the same snapshot as the echo or after the echo
      // has cleared delivery. Only the matching pair can repeat. A late reply
      // from another question must still pass the ordinary stale-turn checks.
      const prompt = rawMessages.at(-2);
      const reply = rawMessages.at(-1);
      const start = target.lastSubmittedStart;
      const acceptedKey = target.turnKeys[start];
      // Mistral replaces its temporary bubble when the formatted question arrives.
      // A provider message ID, when present, must still match.
      const replacingEcho =
        target.record.provider === MISTRAL_ID &&
        target.sentDocumentVersion === target.documentVersion &&
        start === target.sessionMessages.length - 1 &&
        acceptedKey &&
        !acceptedKey.includes('/user/') &&
        target.submittedEchoes.get(acceptedKey) === target.submittedText;
      const firstUserMatchesPending = Boolean(
        !target.requestIssue &&
        firstValidated?.role === 'user' &&
        (matchesSubmittedText(firstValidated.content, expectedDeliveryText) ||
          (replacingEcho &&
            start === 0 &&
            isExactSubmittedMatch(firstValidated.content, target.submittedText))),
      );
      if (
        target.sentDocumentVersion === target.documentVersion &&
        start >= 0 &&
        prompt?.role === 'user' &&
        prompt.turnKey &&
        reply?.role === 'assistant' &&
        reply.turnKey &&
        isExactSubmittedMatch(prompt.content, target.submittedText) &&
        !ownedTurnKeySet.has(reply.turnKey) &&
        (delivery
          ? delivery.start === start &&
            start === target.sessionMessages.length &&
            !ownedTurnKeySet.has(prompt.turnKey)
          : start === target.sessionMessages.length - 1 &&
            (acceptedKey === prompt.turnKey ||
              (replacingEcho && !ownedTurnKeySet.has(prompt.turnKey)))) &&
        repeatsOutgoingExchange(target, prompt.content, reply.content)
      ) {
        ownedIndices.add(rawMessages.length - 2);
        establishedOwnedAssistantIndices.add(rawMessages.length - 1);
        establishedNativeAssistantKeys.add(reply.turnKey);
      }
      const staleContent = matchingStaleRouteTurns(
        validatedMessages,
        rawMessages.map(m => m.turnKey),
        target.staleRouteTranscripts,
        target.nativeKey,
        firstUserOwnedByRoute,
        firstUserMatchesPending,
        ownedIndices,
        establishedOwnedAssistantIndices,
        hasEstablishedExchange,
        firstRouteUserContent,
      );
      const canLiftForPending =
        firstUserMatchesPending &&
        !staleContent.hasStaleAssistant &&
        staleContent.staleIndices.every(i => i === 0);
      if (overlapsStaleKey || (staleContent.matched && !canLiftForPending)) {
        // Quarantine only the turn keys actually matched as outgoing so mixed viewports do not
        // poison genuinely new incoming keys.
        if (staleContent.matched) {
          for (const idx of staleContent.staleIndices) {
            const key = rawMessages[idx]?.turnKey;
            if (typeof key === 'string' && key.length > 0) {
              const existingKey = target.staleTurnKeys.get(key);
              if (!existingKey || existingKey.contentOnly) {
                setStaleTurnKey(target, key, {
                  originRouteKey: staleContent.originRouteKey,
                  contentOnly: true,
                  ...(validatedMessages[idx]?.content !== undefined
                    ? { content: validatedMessages[idx].content }
                    : {}),
                });
              }
            }
          }
        }
        if (activeFlushId && target.activeFlush?.id === activeFlushId) {
          target.activeFlush.routeTransition = true;
        }
        return;
      }
      for (const key of confirmedRemounts) target.staleTurnKeys.delete(key);
      for (const idx of staleContent.establishedNativeAssistantIndices) {
        const key = rawMessages[idx]?.turnKey;
        if (typeof key === 'string' && key.length > 0) {
          establishedNativeAssistantKeys.add(key);
        }
      }
    }
    target.reloadPending = false;
    target.lastRawSnapshotTranscript = validatedMessages.map(m => [m.role, m.content] as const);
    // Build typed snapshot messages preserving document-local turnKey/liveKey/completeTurn
    const snapshotItems: SnapshotMessage[] = rawMessages.map((raw, index): SnapshotMessage => {
      const clean = validatedMessages[index];
      if (!clean) throw new Error('Invalid conversation.');
      if (clean.role === 'user') {
        return {
          role: 'user',
          content: clean.content,
          ...(raw.turnKey ? { turnKey: raw.turnKey } : {}),
        };
      }
      const restored = lateRestore?.messages[index];
      return {
        role: 'assistant',
        content: clean.content,
        ...(restored?.role === 'assistant' && restored.incomplete ? { incomplete: true } : {}),
        ...(clean.format ? { format: clean.format } : {}),
        ...(clean.hasLiveResult ? { hasLiveResult: true } : {}),
        ...(raw.turnKey ? { turnKey: raw.turnKey } : {}),
        ...(raw.liveKey ? { liveKey: raw.liveKey } : {}),
        ...(raw.completeTurn === true ? { completeTurn: true } : {}),
      };
    });

    // Preview status text can change wholesale ("Generating…" to "Ready").
    // Use the provider's turn identity when a virtualized snapshot has no
    // unchanged text to align on. Keep these document-local handles off disk.
    const oldKeys = target.turnKeys;
    const retired = target.retiredEchoKeys;
    const submitted = target.submittedEchoes;
    if (!target.sessionMessages.length) {
      retired.clear();
      submitted.clear();
    }
    const { ambiguous: ambiguousIndices, restoredPriorOffset } = restoreSubmittedText(
      snapshotItems,
      submitted,
      delivery?.routeRecovery
        ? { text: delivery.routeRecovery.text, start: delivery.start }
        : delivery,
      oldKeys,
      target.sessionMessages,
      delivery?.retry?.continuation ?? target.delivery?.authContinuation ?? target.continuation,
    );
    // On return the original prompt may have a new node key. It is still
    // the failed turn, not evidence that the retry arrived.
    const retry = delivery?.retry;
    let visibleRetry = retry;
    if (retry && delivery.routeRecovery && !snapshotItems.some(m => m.turnKey === retry.key)) {
      const restored = snapshotItems[retry.index];
      visibleRetry =
        restored?.role === 'user' && restored.turnKey && restored.content === retry.content
          ? { ...retry, key: restored.turnKey }
          : undefined;
    }
    const { messages: source, replacementOffset } = reconcileUserEchoes(
      snapshotItems,
      oldKeys,
      retired,
      visibleRetry,
    );
    if (!source.length) return;
    const ambiguousSourceKeys = new Set<string>();
    for (const index of ambiguousIndices) {
      const key = snapshotItems[index]?.turnKey;
      if (key) ambiguousSourceKeys.add(key);
    }
    const visible = validateMessages(source, false);
    const keys = source.map(m => (typeof m.turnKey === 'string' ? m.turnKey : null));
    const reconciledAmbiguous = new Set<number>();
    source.forEach((msg, index) => {
      if (msg.turnKey && ambiguousSourceKeys.has(msg.turnKey)) reconciledAmbiguous.add(index);
    });
    const remountedOffset =
      remountedCount > 0 && source.length === rawMessages.length
        ? target.lastSubmittedStart - remountedCount
        : undefined;
    const anchor =
      turnOffset(
        oldKeys,
        keys,
        target.sessionMessages,
        visible,
        delivery?.routeRecovery ? null : delivery,
        reconciledAmbiguous,
        restoredCount > 0 ? 0 : (remountedOffset ?? restoredPriorOffset),
      ) ??
      (replacementOffset !== undefined && replacementOffset >= 0 ? replacementOffset : undefined);
    const earlierUserMatches = (content: string, beforeIndex: number): boolean =>
      target.sessionMessages
        .slice(0, beforeIndex)
        .some(
          prev =>
            prev.role === 'user' &&
            prev.content !== expectedDeliveryText &&
            matchesSubmittedText(content, prev.content),
        );
    // Do not merge or acknowledge an unanchored snapshot containing an ambiguous collapsed prompt
    // whose identity cannot yet be separated from an earlier displaced turn and the pending send.
    if (anchor === undefined && delivery && reconciledAmbiguous.size > 0) {
      return;
    }
    const soleVisible = visible.length === 1 ? visible[0] : undefined;
    if (
      anchor === undefined &&
      delivery &&
      soleVisible?.role === 'user' &&
      !isExactSubmittedMatch(soleVisible.content, expectedDeliveryText) &&
      matchesSubmittedText(soleVisible.content, expectedDeliveryText) &&
      earlierUserMatches(soleVisible.content, delivery.start)
    ) {
      return;
    }
    const aligned = alignSessionMessages(target.sessionMessages, visible, oldKeys, keys, anchor);
    const { rows, removed } =
      target.record.provider === CHATGPT_ID
        ? chatGPTReplyRows(aligned, target.sessionMessages, oldKeys, source, anchor)
        : { rows: aligned, removed: [] };
    const nextSessionMessages = mergeSessionMessages(target.sessionMessages, visible, rows, false);
    const recovered = target.delivery?.authContinuation;
    const first = nextSessionMessages[0];
    const continuation =
      replacementOffset === 0 && delivery?.retry?.continuation
        ? delivery.retry.continuation
        : recovered && first?.role === 'user' && matchesSubmittedText(first.content, recovered.text)
          ? recovered
          : target.continuation;
    const merged = mergeSnapshot(target.baseline, nextSessionMessages, continuation, false);
    const mergedTextLength = merged.reduce((sum, message) => sum + message.content.length, 0);
    if (
      assembled.truncated ||
      merged.length > MAX_CONVERSATION_MESSAGES ||
      mergedTextLength > MAX_CONVERSATION_TEXT
    ) {
      let runningChars = 0;
      let overflowMergedIndex = merged.length - 1;
      for (let i = 0; i < merged.length; i++) {
        const msg = merged[i];
        if (!msg) continue;
        runningChars += msg.content.length;
        if (i >= MAX_CONVERSATION_MESSAGES || runningChars > MAX_CONVERSATION_TEXT) {
          overflowMergedIndex = i;
          break;
        }
      }
      const minSessionIndex = Math.max(0, overflowMergedIndex - target.baseline.length);
      const overflowTurnKeys = new Set<string>(target.archiveLimitOverflow?.turnKeys ?? []);
      const overflowRow = rows[minSessionIndex];
      const overflowSource =
        overflowRow && 'source' in overflowRow ? source[overflowRow.source] : source.at(-1);
      if (typeof overflowSource?.turnKey === 'string' && overflowSource.turnKey.length > 0) {
        overflowTurnKeys.add(overflowSource.turnKey);
      }
      target.overflows.set(target.record.id, {
        id: randomUUID(),
        minSessionIndex:
          target.archiveLimitOverflow !== null
            ? Math.min(target.archiveLimitOverflow.minSessionIndex, minSessionIndex)
            : minSessionIndex,
        turnKeys: overflowTurnKeys,
      });
      if (activeFlushId && target.activeFlush?.id === activeFlushId) {
        target.activeFlush.archiveLimit = true;
      }
      fail(
        new Error(
          `${ARCHIVE_LIMIT_NOTICE} Your saved messages are still in History. Start a new chat to continue.`,
        ),
      );
      return;
    }
    let previousMessages = target.sessionMessages;
    // The provider can finish the previous reply while accepting this send.
    // Compare replies and move the send boundary in the same shortened transcript.
    if (removed.length) {
      const fragments = new Set(removed);
      previousMessages = previousMessages.filter((_, index) => !fragments.has(index));
      const shift = (index: number): number => index - removed.filter(i => i < index).length;
      target.lastSubmittedStart = shift(target.lastSubmittedStart);
      if (delivery) {
        delivery.start = shift(delivery.start);
        if (delivery.retry)
          delivery.retry = { ...delivery.retry, index: shift(delivery.retry.index) };
      }
    }
    if (lateRestore) {
      target.record = lateRestore;
      target.record.title = committedTitles.get(lateRestore.id) ?? lateRestore.title;
      target.savedAt = lateRestore.updatedAt;
    }
    target.continuation = continuation;
    target.sessionMessages = nextSessionMessages;
    target.record.messages = merged;
    if (target.sessionMessages[target.lastSubmittedStart + 1]?.role === 'assistant') {
      target.requestIssue = '';
      target.sendRequests.clear();
    }
    const retryAnswered =
      delivery?.retry && target.sessionMessages[delivery.retry.index + 1]?.role === 'assistant';
    const deliveryEchoed = Boolean(
      delivery &&
      target.sessionMessages.slice(delivery.start).some((message, relIndex) => {
        const sessionIdx = delivery.start + relIndex;
        const row = rows[sessionIdx];
        if (!row || !('source' in row) || reconciledAmbiguous.has(row.source)) return false;
        return (
          message.role === 'user' &&
          (message.content === expectedDeliveryText ||
            (matchesRenderedPrompt(message.content, expectedDeliveryText) &&
              !earlierUserMatches(message.content, delivery.start)))
        );
      }),
    );
    if (delivery && (replacementOffset !== undefined || retryAnswered || deliveryEchoed)) {
      clearTimeout(delivery.timer);
      delivery.onEcho?.();
      target.delivery = null;
      // Clear only the delivery warning. A local echo can appear while
      // the request is blocked, so the block reason stays until a reply.
      if (delivery.routeRecovery || target.deliveryIssue === target.usageLimit) {
        target.deliveryIssue = '';
      }
      target.sending = false;
    } else if (target.delivery?.authRecovery) {
      const authRecovery = target.delivery;
      const authExpected = authRecovery.text;
      const deliveredInTranscript = merged
        .slice(target.baseline.length + authRecovery.start)
        .some(
          message =>
            message.role === 'user' &&
            (isExactSubmittedMatch(message.content, authExpected) ||
              matchesSubmittedText(message.content, authExpected)),
        );
      if (deliveredInTranscript) {
        target.delivery = null;
        target.deliveryIssue = '';
        target.sending = false;
      }
    }
    // Reattaching an unchanged saved chat is not a new answer. Keep its recovery state.
    if (!lateRestore && !target.delivery) {
      target.reply.snapshot(
        previousMessages,
        target.sessionMessages,
        delivery ? target.lastSubmittedStart : undefined,
      );
      target.reply.updateIncomplete(target.sessionMessages);
      target.reply.updateIncomplete(target.record.messages);
    }
    target.liveKeys = {};
    target.turnKeys = rows.map((row, i) => {
      if ('previous' in row) return oldKeys[row.previous] ?? null;
      const message = source[row.source];
      if (message?.role === 'assistant' && message.liveKey) {
        target.liveKeys[target.baseline.length + i] = message.liveKey;
      }
      return keys[row.source] ?? null;
    });
    const overflow = target.archiveLimitOverflow;
    const overflowRow = overflow && rows[overflow.minSessionIndex];
    const supersedesOverflow = Boolean(
      overflow &&
      (Boolean(overflowRow && 'source' in overflowRow) ||
        source.some(m => typeof m.turnKey === 'string' && overflow.turnKeys.has(m.turnKey))),
    );
    source.forEach(m => {
      if (
        m.role === 'assistant' &&
        typeof m.turnKey === 'string' &&
        m.turnKey.length > 0 &&
        (!isRouteAssistantOverlappingStale(
          m.content,
          target.staleRouteTranscripts,
          target.nativeKey,
        ) ||
          establishedNativeAssistantKeys.has(m.turnKey))
      ) {
        target.establishedAssistantKeys.add(m.turnKey);
      }
    });
    publish();
    if (target.record.title === 'New conversation') {
      target.record.title = (
        target.record.messages.find(m => m.role === 'user')?.content ?? 'Conversation'
      )
        .replace(/\s+/g, ' ')
        .slice(0, 64);
    }
    target.record.updatedAt = new Date().toISOString();
    persistSessionRecord(
      target,
      target.record,
      assembled.seq !== undefined
        ? {
            routeKey: assembled.routeKey,
            seq: assembled.seq,
            recordId: target.record.id,
            documentVersion: target.documentVersion,
            ...(source.length === rawMessages.length ? { rows } : {}),
          }
        : undefined,
      supersedesOverflow && overflow ? overflow.id : undefined,
    );
    if (activeFlushId && target.activeFlush?.id === activeFlushId) {
      if (hasActiveDelivery(target)) {
        target.activeFlush.pendingDelivery = true;
      } else {
        target.activeFlush.snapshotAccepted = true;
      }
    }
  } catch (error: unknown) {
    target.pendingSnapshotBatch = null;
    if (target.activeFlush && (!activeFlushId || target.activeFlush.id === activeFlushId)) {
      target.activeFlush.snapshotError = errorMessage(error);
    }
    fail(error);
  }
});

function closeAuth(): void {
  if (!auth) return;
  const old = auth;
  auth = null;
  if (win && !win.isDestroyed()) win.contentView.removeChildView(old.view);
  if (!old.view.webContents.isDestroyed()) old.view.webContents.close();
}

async function openAuth(id: ProviderId): Promise<void> {
  const provider = providerFor(id);
  const ses = await providerSession(provider);
  closeAuth();
  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      navigateOnDragDrop: false,
    },
  });
  const target: AuthSession = {
    id: randomUUID(),
    provider: id,
    view,
    bounds: null,
    loading: true,
    error: '',
  };
  void history?.setOpen(false);
  auth = target;
  const contents = view.webContents;
  configureNavigation(contents, provider, ses);
  contents.on('before-input-event', (event, input) => {
    handleShellShortcut(event, input, true);
  });
  function update(loading: boolean, error = ''): void {
    if (auth !== target) return;
    target.loading = loading;
    target.error = error;
    publish();
  }
  contents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) update(true);
  });
  contents.on('did-stop-loading', () => {
    update(false, target.error);
  });
  contents.on('did-navigate', () => {
    update(false);
  });
  contents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
    if (mainFrame && code !== -3) {
      update(false, 'Could not load the sign-in page. Check your connection and try again.');
    }
  });
  contents.on('render-process-gone', () => {
    update(false, 'The sign-in page closed unexpectedly. Try again.');
  });
  view.setBackgroundColor(windowBackground());
  view.setVisible(false);
  requireWindow().contentView.addChildView(view);
  setVisible();
  const url = provider.signInURL;
  void contents.loadURL(url, { userAgent: providerUserAgent(contents) }).catch((error: unknown) => {
    if (errorCode(error) !== 'ERR_ABORTED') {
      update(false, 'Could not open the sign-in page. Check your connection and try again.');
    }
  });
}

function providerUserAgent(contents: WebContents): string {
  return contents
    .getUserAgent()
    .replace(/ Electron\/\S+/, '')
    .replace(/ just-chat\/\S+/i, '');
}

async function updateSetup(next: SetupState): Promise<void> {
  await saveSetup(userData, next);
  setup = next;
}

let actions: Promise<unknown> = Promise.resolve();

type ActionHandlers = {
  readonly [K in ActionName]: (
    payload: ActionMap[K]['payload'],
  ) => Promise<ActionMap[K]['result']> | ActionMap[K]['result'];
};

const actionHandlers: ActionHandlers = {
  'setup-start': async () => {
    if (screen !== 'setup' || auth) throw new Error('Return to setup first.');
    await updateSetup({ step: 'connect', confirmed: setup.confirmed });
    setVisible();
    publish();
    return shellState();
  },
  'setup-welcome': async () => {
    if (screen !== 'setup' || auth) throw new Error('Return to setup first.');
    await updateSetup({ step: 'welcome', confirmed: setup.confirmed });
    setVisible();
    publish();
    return shellState();
  },
  'setup-connect': async payload => {
    if (screen === 'setup' && setup.step !== 'connect') {
      throw new Error('Choose Set up accounts first.');
    }
    await openAuth(payload.provider);
    setVisible();
    publish();
    return shellState();
  },
  'setup-close': () => {
    closeAuth();
    setVisible();
    publish();
    return shellState();
  },
  'setup-retry': async () => {
    if (!auth) throw new Error('Open a provider first.');
    await openAuth(auth.provider);
    setVisible();
    publish();
    return shellState();
  },
  'setup-link': payload => {
    if (auth?.id !== payload.id || auth.provider !== CLAUDE_ID) {
      throw new Error('Choose Sign in next to Claude first.');
    }
    const url = claudeSignInURL(payload.url);
    const contents = auth.view.webContents;
    // Never propagate navigation errors containing the one-time URL.
    void contents.loadURL(url, { userAgent: providerUserAgent(contents) }).catch(() => undefined);
    setVisible();
    publish();
    return shellState();
  },
  'setup-confirm': async () => {
    if (!auth || auth.loading || auth.error || auth.view.webContents.isLoadingMainFrame()) {
      throw new Error('Wait for the provider page to finish loading.');
    }
    const provider = providerFor(auth.provider);
    const contents = auth.view.webContents;
    const url = contents.getURL();
    if (!isProviderURL(provider, url)) {
      throw new Error(`Finish signing in and return to ${provider.name} first.`);
    }
    const confirmed: unknown = await contents
      .executeJavaScript(accountControlScript)
      .catch(() => false);
    if (confirmed !== true || url !== contents.getURL()) {
      throw new Error(
        `Finish signing in to ${provider.name}. Open your account menu, then click “I’ve signed in” again.`,
      );
    }
    contents.session.flushStorageData();
    await contents.session.cookies.flushStore();
    await updateSetup({
      ...setup,
      confirmed: [...new Set([...setup.confirmed, provider.id])],
    });
    closeAuth();
    setVisible();
    publish();
    return shellState();
  },
  'setup-finish': async () => {
    if (screen !== 'setup' || auth || setup.step !== 'connect' || !setup.confirmed.length) {
      throw new Error('Sign in to at least one account first.');
    }
    await updateSetup({ step: 'complete', confirmed: setup.confirmed });
    screen = 'home';
    setVisible();
    publish();
    history?.warm();
    return shellState();
  },
  state: () => shellState(),
  appearance: async payload => {
    await saveAppearance(userData, payload.mode);
    nativeTheme.themeSource = payload.mode;
    publish();
    return shellState();
  },
  new: payload => {
    if (!liveCheck && !setup.confirmed.includes(payload.provider)) {
      throw new Error(`Sign in to ${providerFor(payload.provider).name} in Settings first.`);
    }
    return openProvider(payload.provider);
  },
  resume: async payload => {
    const record = await archive.get(payload.id);
    if (!setup.confirmed.includes(record.provider)) {
      throw new Error(`Sign in to ${providerFor(record.provider).name} in Settings first.`);
    }
    return openProvider(record.provider, record.id);
  },
  screen: payload => {
    if (screen !== payload.screen) {
      closeAuth();
      if (current && current.panel !== 'inline' && current.panel !== 'original') {
        closePanel(current);
      }
    }
    screen = payload.screen;
    setVisible();
    publish();
    return shellState();
  },
  'provider-sign-out': async payload => {
    if (screen !== 'privacy' || auth) throw new Error('Open Settings first.');
    const provider = providerFor(payload.provider);
    const closesChat = current?.record.provider === provider.id;
    const answer = await dialog.showMessageBox(requireWindow(), {
      type: 'question',
      buttons: ['Cancel', 'Sign out'],
      defaultId: 0,
      cancelId: 0,
      message: `Sign out of ${provider.name} in Just Chat?`,
      detail: `This clears your ${provider.name} sign-in from Just Chat on this computer.${closesChat ? ' It also closes your open chat and discards any draft.' : ''} Your saved chats stay in History.`,
    });
    if (answer.response !== 1) return shellState();
    if (current?.record.provider === provider.id) await closeView();
    const ses = getSession(provider);
    await ses.clearStorageData();
    await ses.clearAuthCache();
    await ses.cookies.flushStore();
    await updateSetup({
      ...setup,
      confirmed: setup.confirmed.filter(id => id !== provider.id),
    });
    publish();
    return shellState();
  },
  read: async payload => {
    try {
      await flushRecordForRead(payload.id);
    } catch (error: unknown) {
      if (!(error instanceof StaleTranscriptError)) throw error;
      notify('This chat is still updating. History shows the last saved copy.');
    }
    const record = await archive.get(payload.id);
    historySelection = record.id;
    return record;
  },
  'claude-sign-in': async payload => {
    if (
      screen !== 'provider' ||
      current?.record.provider !== CLAUDE_ID ||
      current.record.id !== payload.id ||
      current.verified
    ) {
      throw new Error('Open the Claude sign-in screen to use this link.');
    }
    const url = claudeSignInURL(payload.url);
    const contents = current.contents;
    try {
      await contents.loadURL(url, { userAgent: contents.getUserAgent() });
    } catch {
      // Electron navigation errors can contain the entire one-time URL.
      throw new Error(
        'Could not open the link. Check your connection and try a new Claude sign-in link.',
      );
    }
    return shellState();
  },
  source: async payload => {
    const url = sourceURL(payload.url);
    if (!url) throw new Error('Unsupported source link.');
    await shell.openExternal(url);
    return undefined;
  },
  stop: async payload => {
    const target = current;
    if (
      screen !== 'provider' ||
      !target?.verified ||
      target.record.id !== payload.id ||
      !target.generating ||
      target.reply.stopKey !== payload.key
    ) {
      throw new Error('This reply can’t be stopped.');
    }
    await providerCommand(target, 'stop', { key: payload.key, expectedRouteKey: target.nativeKey });
    return undefined;
  },
  send: async payload => {
    const target = current;
    if (target && !target.contents.isDestroyed()) {
      syncConversationRoute(target, target.contents.getURL());
    }
    if (
      screen !== 'provider' ||
      !providerReady(target) ||
      target.record.id !== payload.id ||
      target.sending ||
      target.generating
    ) {
      throw new Error('Wait for the private chat to be ready.');
    }
    const expectedRouteKey = target.nativeKey || 'new';
    if (!payload.text.trim()) throw new Error('Enter a message.');
    const failed = failedTurn(target);
    const retryFirst = retryKind(target, failed) === 'continuation';
    if (
      payload.context &&
      (payload.context.sessionId !== target.sessionId ||
        !target.baseline.length ||
        (target.sessionMessages.length && !retryFirst))
    ) {
      throw new Error('The chat changed. Check your message before sending again.');
    }
    const count = payload.context?.count ?? 0;
    const context = savedContext(target.baseline, count);
    const text = context + payload.text;
    const retry =
      failed && (retryFirst || target.submittedText === text)
        ? {
            ...failed,
            ...(retryFirst ? { continuation: { text, count, question: payload.text } } : {}),
          }
        : undefined;
    const sessionIndex = retry?.index ?? target.sessionMessages.length;
    const issue = draftLimit(target.record.messages, payload.text, context.length, Boolean(retry));
    if (issue) throw new Error(issue);
    if (target.archiveLimitReached) {
      throw new Error(`${ARCHIVE_LIMIT_NOTICE} Start a new chat to continue.`);
    }
    if (!target.sessionMessages.length) {
      target.continuation = count ? { text, question: payload.text, count } : null;
    }
    clearTimeout(target.delivery?.timer);
    const delivery: ActiveDelivery = {
      text,
      start: target.sessionMessages.length,
      ...(retry ? { retry } : {}),
    };
    target.lastSubmittedStart = sessionIndex;
    target.delivery = delivery;
    target.requestIssue = '';
    target.sendRequests.clear();
    target.sentAt = Date.now();
    target.sentDocumentVersion = target.documentVersion;
    target.submittedText = text;
    // Match the provider's full text, but recover only the question the user typed.
    const restoreReply = target.reply.begin(payload.text);
    target.accountChanged = false;
    target.sending = true;
    target.deliveryIssue = '';
    publish();
    try {
      await providerCommand(target, 'send', { text, expectedRouteKey });
      delivery.commandDone = true;
    } catch (error: unknown) {
      const currentDelivery = (session: LiveSession): ActiveDelivery | null => session.delivery;
      const active = currentDelivery(target);
      if (active !== delivery && (!target.deliveryIssue || active?.missing)) {
        return shellState();
      }
      const msg = errorMessage(error);
      if (msg !== 'The private chat didn’t respond.') {
        restoreReply();
        if (!target.sessionMessages.length) target.continuation = null;
        // The account alert can disappear while the editor is still inserting.
        // Keep the failed turn available until its replacement is confirmed.
        if (retry) delivery.missing = true;
        else target.delivery = null;
        target.sending = false;
        target.deliveryIssue ||= msg;
        publish();
        throw error;
      }
      delivery.commandDone = true;
    }
    const isCurrentDelivery = (session: LiveSession): boolean => session.delivery === delivery;
    const isSessionGenerating = (session: LiveSession): boolean => session.generating;
    if (isCurrentDelivery(target) && !delivery.missing) {
      if (target.usageLimit && !isSessionGenerating(target)) {
        delivery.missing = true;
        target.sending = false;
        target.deliveryIssue ||= target.usageLimit;
        publish();
      } else {
        delivery.timer = setTimeout(() => {
          if (current !== target || target.delivery !== delivery) return;
          delivery.missing = true;
          target.sending = false;
          publish();
        }, DELIVERY_TIMEOUT_MS);
      }
    }
    return shellState();
  },
  'widget-control': async payload => {
    const target = current;
    if (!target) return undefined;
    const active = (): boolean =>
      current === target &&
      target.verified &&
      target.sessionId === payload.sessionId &&
      screen === 'provider' &&
      target.panel === 'inline' &&
      target.resultKey === payload.key &&
      target.panelVersion === payload.version;
    if (!active()) return undefined;
    target.activatingKey = payload.key;
    try {
      const reply = await providerCommand(target, 'widget-control', {
        key: payload.key,
        control: payload.control,
        value: (payload.value ?? '').slice(0, 10000),
      });
      if (
        reply?.showOriginal &&
        (target.record.provider === MISTRAL_ID || target.record.provider === CHATGPT_ID) &&
        active()
      ) {
        await actionHandlers.panel({ id: target.record.id, mode: 'original' });
      }
    } finally {
      target.activatingKey = null;
    }
    return undefined;
  },
  'control-options': async payload => {
    const target = controlTarget(payload.id);
    const reply = await providerCommand(target, 'control-options', { kind: payload.kind });
    return { options: sanitizeControlOptions(reply?.options) };
  },
  'control-select': async payload => {
    const target = controlTarget(payload.id);
    const label = payload.label.trim().slice(0, 120);
    await providerCommand(target, 'control-select', { kind: payload.kind, label });
    return shellState();
  },
  panel: async payload => {
    const target = current;
    if (!target || screen !== 'provider' || target.record.id !== payload.id) {
      throw new Error('This chat is no longer open.');
    }
    const mode = payload.mode;
    const key = payload.key ?? '';
    const showResult = mode === 'result' || mode === 'inline';
    if (showResult && (!target.verified || !Object.values(target.liveKeys).includes(key))) {
      if (mode === 'inline') return shellState();
      throw new Error('This answer is no longer available live.');
    }
    if (showResult && target.panel === mode && target.resultKey === key) return shellState();
    if (mode === 'original' && target.panel === 'original') return shellState();
    if (mode === 'inline' && target.panel === 'inline' && !target.fileOpening) {
      // Switch bindings in one provider command. Parking the guest here
      // blanks every earlier preview until the provider answers.
      target.panelVersion++;
      target.resultHeight = 0;
    } else {
      closePanel(target);
    }
    const expectedPanelVersion = target.panelVersion;
    const expectedSessionId = target.sessionId;
    const expectedDocumentVersion = target.documentVersion;
    const isProviderScreen = (): boolean => screen === 'provider';
    const isVerified = (session: LiveSession): boolean => session.verified;
    const isComposerReady = (session: LiveSession): boolean =>
      session.composerReady && !session.pageIssue;
    const isSameSessionDocument = (session: LiveSession): boolean =>
      current === session &&
      isProviderScreen() &&
      session.sessionId === expectedSessionId &&
      session.documentVersion === expectedDocumentVersion &&
      session.panelVersion === expectedPanelVersion;
    const isStillPendingPanel = (session: LiveSession): boolean =>
      isSameSessionDocument(session) && session.resultKey === key;
    if (showResult) {
      if (!target.resultStyle) {
        const cssKey = await target.contents.insertCSS(resultCSS, { cssOrigin: 'user' });
        if (!isSameSessionDocument(target)) {
          if (!target.contents.isDestroyed()) {
            await target.contents.removeInsertedCSS(cssKey).catch(() => undefined);
          }
          return shellState();
        }
        target.resultStyle = cssKey;
      }
      if (!isSameSessionDocument(target)) return shellState();
      if (!isVerified(target) || !Object.values(target.liveKeys).includes(key)) {
        closePanel(target);
        setVisible();
        publish();
        return shellState();
      }
      try {
        target.resultKey = key;
        await providerCommand(target, 'result', { key, inline: mode === 'inline' });
        if (!isStillPendingPanel(target)) return shellState();
        if (!isVerified(target)) throw new Error('Private mode could not be verified.');
        target.panel = mode;
      } catch (error: unknown) {
        if (isSameSessionDocument(target)) {
          closePanel(target);
        }
        // Generated previews can replace their placeholder between snapshot
        // and mount. Re-read the current document and let its new key mount.
        if (
          mode === 'inline' &&
          errorMessage(error) === 'This live answer is no longer available.' &&
          current === target
        ) {
          forgetLiveKey(target, key);
          target.contents.send(IPC_CHANNELS.providerCheck);
        } else {
          throw error;
        }
      }
    } else if (mode === 'original') {
      if (target.resultStyle) {
        const styleKey = target.resultStyle;
        if (!target.contents.isDestroyed()) {
          // A ChatGPT map can hide the private-mode indicator during the
          // handoff. Only that handoff needs Original in interim updates.
          if (target.record.provider === CHATGPT_ID && target.activatingKey) {
            target.panel = 'original';
          }
          await target.contents.removeInsertedCSS(styleKey);
        }
        if (target.resultStyle === styleKey) target.resultStyle = null;
        if (!isSameSessionDocument(target)) return shellState();
      }
      if (!isSameSessionDocument(target) || target.contents.isDestroyed()) {
        return shellState();
      }
      target.panel = 'original';
    } else if (mode === 'recovery' && (!isVerified(target) || !isComposerReady(target))) {
      if (target.resultStyle) {
        const styleKey = target.resultStyle;
        await target.contents.removeInsertedCSS(styleKey);
        if (target.resultStyle === styleKey) target.resultStyle = null;
        if (!isSameSessionDocument(target)) return shellState();
      }
      if (!isSameSessionDocument(target) || (isVerified(target) && isComposerReady(target))) {
        return shellState();
      }
      target.panel = 'recovery';
    }
    setVisible();
    publish();
    return shellState();
  },
  check: () => {
    if (current && !current.pendingNavigation && !current.signInNavigation) {
      current.contents.send(IPC_CHANNELS.providerCheck);
    }
    return shellState();
  },
  reload: async () => {
    if (current) {
      await flushCurrent();
      current.overflows.clear();
      current.crashed = false;
      current.pageIssue = '';
      if (current.requestIssue === 'connection') current.requestIssue = 'retry';
      current.sendRequests.clear();
      current.reloadPending = current.sessionMessages.length > 0;
      current.everVerified = false;
      current.verified = false;
      current.overlay = null;
      current.pendingNavigation = true;
      current.loading = true;
      current.contents.reload();
      publish();
    }
    return shellState();
  },
  rename: async payload => {
    const title = payload.title.trim().slice(0, 160);
    if (!title) throw new Error('Please enter a chat title.');
    await flushRecordForRead(payload.id);
    const applyRename = async (): Promise<ConversationRecord> => {
      let saved: ConversationRecord;
      try {
        // Apply the title change to the latest on-disk record atomically inside archive.queue so
        // concurrent route-return snapshots can never be overwritten with an older copy.
        saved = await archive.rename(payload.id, title);
      } catch (error: unknown) {
        if (errorCode(error) === 'ENOENT' && current?.record.id === payload.id) {
          const unsaved = structuredClone(current.record);
          unsaved.title = title;
          saved = await archive.save(unsaved);
        } else {
          throw error;
        }
      }
      committedTitles.set(saved.id, saved.title);
      if (current) {
        if (current.record.id === saved.id) {
          current.record.title = saved.title;
          current.savedAt = saved.updatedAt;
        }
        for (const cached of current.routeRecords.values()) {
          if (cached.record.id === saved.id) cached.record.title = saved.title;
        }
      }
      return saved;
    };
    const activeSession = current;
    let saved: ConversationRecord;
    if (activeSession) {
      saved = await enqueueSessionRecordWrite(activeSession, payload.id, applyRename);
    } else {
      saved = await applyRename();
    }
    updateSavedRecord(saved);
    return shellState();
  },
  delete: async payload => {
    const record = await archive.get(payload.id);
    const deletingOpenChat = current?.record.id === record.id;
    const answer = await dialog.showMessageBox(requireWindow(), {
      type: 'question',
      buttons: ['Cancel', 'Delete saved chat'],
      defaultId: 0,
      cancelId: 0,
      message: 'Delete this saved chat?',
      detail: `This deletes “${record.title}” from this computer.${deletingOpenChat ? ' You’ll also lose any unsaved text in this chat.' : ''} ${providerFor(record.provider).name} may still have a copy.`,
    });
    if (answer.response !== 1) return { ...shellState(), deleted: false };
    const targetSession = current;
    if (targetSession?.record.id === record.id) {
      // Deleting this copy does not authorize discarding changes to other chats.
      await drainPendingSaves(targetSession);
      const unsavedIds = [
        ...targetSession.failedRecords.keys(),
        ...targetSession.overflows.keys(),
        targetSession.unsavedCloseGuard?.recordId,
      ];
      if (!deletingOpenChat || unsavedIds.some(id => id !== undefined && id !== record.id)) {
        await flushCurrent();
      }
    }
    const savedFailed = targetSession?.failedRecords.get(record.id);
    const savedLatest = targetSession?.latestRecords.get(record.id);
    const savedError = targetSession?.saveError ?? null;
    pendingDeletes.set(record.id, { session: targetSession, suppressed: null, deferredAck: null });
    try {
      if (targetSession) {
        await drainPendingSaves(targetSession, record.id);
      }
      await archive.remove(record.id);
    } catch (error: unknown) {
      const pendingState = pendingDeletes.get(record.id);
      pendingDeletes.delete(record.id);
      if (targetSession && current === targetSession) {
        if (savedFailed) targetSession.failedRecords.set(record.id, savedFailed);
        if (savedLatest) targetSession.latestRecords.set(record.id, savedLatest);
        if (savedError && !targetSession.saveError) targetSession.saveError = savedError;
      }
      const retrySession = pendingState?.session ?? targetSession;
      if (retrySession && pendingState?.suppressed) {
        persistSessionRecord(
          retrySession,
          pendingState.suppressed.record,
          pendingState.suppressed.ack,
          pendingState.suppressed.clearsOverflowId,
        );
      } else if (pendingState?.deferredAck) {
        const { session: ackSession, ack } = pendingState.deferredAck;
        if (
          current === ackSession &&
          ackSession.documentVersion === ack.documentVersion &&
          !ackSession.contents.isDestroyed()
        ) {
          ackSession.contents.send(IPC_CHANNELS.providerSnapshotAccepted, {
            routeKey: ack.routeKey,
            seq: ack.seq,
            recordId: ack.recordId,
            ...(ack.rows ? { rows: ack.rows } : {}),
          });
        }
      }
      throw error;
    }
    pendingDeletes.delete(record.id);
    deletedRecordIds.add(record.id);
    committedTitles.delete(record.id);
    if (current) {
      current.failedRecords.delete(record.id);
      current.latestRecords.delete(record.id);
      current.savedAckSeqByRecord.delete(record.id);
      current.overflows.delete(record.id);
      if (!current.failedRecords.size) current.saveError = null;
    }
    if (current?.record.id === record.id) {
      detachView();
      screen = 'home';
    }
    historyIndex.remove(record.id);
    publish();
    setVisible();
    return { ...shellState(), deleted: true };
  },
  export: async payload => {
    await flushRecordForRead(payload.id);
    const record = await archive.get(payload.id);
    const filename = `${record.title.replace(/[^\p{L}\p{N} -]/gu, '').slice(0, 60) || 'chat'}.md`;
    let defaultPath = filename;
    if (developmentRoot) {
      const exportRoot = path.join(developmentRoot, 'exports');
      mkdirSync(exportRoot, { recursive: true, mode: 0o700 });
      defaultPath = path.join(exportRoot, filename);
    }
    const answer = await dialog.showSaveDialog(requireWindow(), {
      title: 'Export Markdown',
      defaultPath,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (!answer.canceled && answer.filePath) {
      await flushRecordForRead(payload.id);
      const latest = await archive.get(payload.id);
      if (
        current?.record.id === payload.id &&
        (current.reply.writing ||
          current.reply.status === 'stopped' ||
          current.reply.status === 'interrupted') &&
        latest.messages.at(-1)?.role === 'user'
      ) {
        latest.messages.push({ role: 'assistant', content: '', incomplete: true });
      }
      const incomplete = latest.messages.some(
        message => message.role === 'assistant' && message.incomplete,
      );
      await writeFile(answer.filePath, markdown(latest), { mode: 0o600 });
      notify(
        incomplete
          ? 'Chat exported as Markdown with an incomplete reply.'
          : 'Chat exported as Markdown.',
      );
    }
    return shellState();
  },
  folder: async () => {
    await shell.openPath(archive.directory);
    return shellState();
  },
  policy: async payload => {
    await shell.openExternal(providerFor(payload.provider).policy);
    return shellState();
  },
};

function assertActionAllowed(action: ActionName): void {
  if (action.startsWith('setup-')) {
    if (screen !== 'setup' && screen !== 'privacy') {
      throw new Error('Open Accounts in Settings first.');
    }
  } else if (screen === 'setup' && action !== 'state' && action !== 'appearance') {
    throw new Error('Finish account setup before opening chats.');
  }
}

async function dispatch(
  rawAction: unknown,
  rawPayload?: unknown,
): Promise<ActionMap[ActionName]['result']> {
  lastError = '';
  notice = '';
  const parsed = parseActionRequest(rawAction, rawPayload);
  assertActionAllowed(parsed.action);
  switch (parsed.action) {
    case 'state':
      return actionHandlers.state(parsed.payload);
    case 'appearance':
      return actionHandlers.appearance(parsed.payload);
    case 'new':
      return actionHandlers.new(parsed.payload);
    case 'resume':
      return actionHandlers.resume(parsed.payload);
    case 'screen':
      return actionHandlers.screen(parsed.payload);
    case 'provider-sign-out':
      return actionHandlers['provider-sign-out'](parsed.payload);
    case 'read':
      return actionHandlers.read(parsed.payload);
    case 'claude-sign-in':
      return actionHandlers['claude-sign-in'](parsed.payload);
    case 'source':
      return actionHandlers.source(parsed.payload);
    case 'send':
      return actionHandlers.send(parsed.payload);
    case 'stop':
      return actionHandlers.stop(parsed.payload);
    case 'widget-control':
      return actionHandlers['widget-control'](parsed.payload);
    case 'control-options':
      return actionHandlers['control-options'](parsed.payload);
    case 'control-select':
      return actionHandlers['control-select'](parsed.payload);
    case 'panel':
      return actionHandlers.panel(parsed.payload);
    case 'check':
      return actionHandlers.check(parsed.payload);
    case 'reload':
      return actionHandlers.reload(parsed.payload);
    case 'rename':
      return actionHandlers.rename(parsed.payload);
    case 'delete':
      return actionHandlers.delete(parsed.payload);
    case 'export':
      return actionHandlers.export(parsed.payload);
    case 'folder':
      return actionHandlers.folder(parsed.payload);
    case 'policy':
      return actionHandlers.policy(parsed.payload);
    case 'setup-start':
      return actionHandlers['setup-start'](parsed.payload);
    case 'setup-welcome':
      return actionHandlers['setup-welcome'](parsed.payload);
    case 'setup-connect':
      return actionHandlers['setup-connect'](parsed.payload);
    case 'setup-close':
      return actionHandlers['setup-close'](parsed.payload);
    case 'setup-retry':
      return actionHandlers['setup-retry'](parsed.payload);
    case 'setup-link':
      return actionHandlers['setup-link'](parsed.payload);
    case 'setup-confirm':
      return actionHandlers['setup-confirm'](parsed.payload);
    case 'setup-finish':
      return actionHandlers['setup-finish'](parsed.payload);
  }
}

const typedDispatch: JustChatInvoke = async (action, ...args) => {
  const result = await dispatch(action, args[0]);
  return parseActionResult(action, result);
};

ipcMain.handle(IPC_CHANNELS.appAction, (event, action: unknown, payload: unknown) => {
  if (!isLocalSender(event)) throw new Error('Untrusted request.');
  const operation = actions.then(() => dispatch(action, payload));
  actions = operation.catch(() => undefined);
  return operation;
});

// Match the shell paper while Chromium paints its first frame.
function windowBackground(): string {
  return nativeTheme.shouldUseDarkColors ? '#18243b' : '#fffaef';
}

async function createWindow(): Promise<void> {
  const createdWin = new BaseWindow({
    width: 1320,
    height: 900,
    minWidth: 980,
    minHeight: 660,
    title: 'Just Chat',
    show: false,
    ...checkWindowOptions,
    icon: appIcon,
    backgroundColor: windowBackground(),
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 15, y: 18 } }
      : {}),
  });
  win = createdWin;
  if (hiddenCheck) {
    createdWin.on('show', () => {
      throw new Error('Background check raised its window.');
    });
    createdWin.on('focus', () => {
      throw new Error('Background check raised its window.');
    });
  }
  const createdShellView = new WebContentsView({
    webPreferences: {
      backgroundThrottling: !(hiddenCheck || reviewCheck),
      webviewTag: true,
      offscreen: offscreenCheck,
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  shellView = createdShellView;
  const createdShellContents = createdShellView.webContents;
  shellContents = createdShellContents;

  createdShellContents.on('will-attach-webview', (event, prefs, params) => {
    const request = guestRequest;
    if (
      !request ||
      request.attaching ||
      createdShellContents.getURL() !== localPage ||
      params['src'] !== request.src ||
      params['partition'] !== request.partition
    ) {
      event.preventDefault();
      return;
    }
    request.attaching = true;
    Object.assign(prefs, {
      preload: providerPreloadPath,
      additionalArguments: [`--just-chat-provider=${request.provider.id}`],
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      backgroundThrottling: false,
      navigateOnDragDrop: false,
    });
  });

  createdShellContents.on('did-attach-webview', (_event, contents) => {
    const request = guestRequest;
    if (!request?.attaching || contents.session !== request.ses) {
      contents.close();
      return;
    }
    request.attached(contents);
  });

  createdShellView.setBackgroundColor(windowBackground());
  createdWin.contentView.addChildView(createdShellView);
  function layoutShell(): void {
    const size = createdWin.getContentSize();
    const width = size[0] ?? 0;
    const height = size[1] ?? 0;
    createdShellView.setBounds({ x: 0, y: 0, width, height });
    setVisible();
  }
  layoutShell();
  createdWin.on('resize', layoutShell);
  createdWin.on('closed', () => {
    current = null;
    auth = null;
    // BaseWindow does not own the lifetimes of its child WebContents.
    for (const contents of webContents.getAllWebContents()) {
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
    }
  });
  history = createHistory(
    createdWin,
    createdShellContents,
    distRoot,
    archive,
    () => ({
      records: historyIndex.records,
      selected:
        screen === 'archive'
          ? historySelection
          : screen === 'provider'
            ? (current?.record.id ?? null)
            : null,
    }),
    id => {
      createdShellContents.send(IPC_CHANNELS.appHistorySelect, id);
    },
    () => shell.openPath(archive.directory),
    () => historyIndex.load(archive),
    fail,
  );
  createdShellContents.on('before-input-event', (event, input) => {
    handleShellShortcut(event, input);
  });
  createdShellContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  createdShellContents.on('will-navigate', event => {
    event.preventDefault();
  });
  createdWin.on('close', requestShutdown);
  // BaseWindow has no ready-to-show event. The local document has its own
  // launch surface, so there is no need to show an empty native window first.
  if (!hiddenCheck && !visualCheck && !reviewCheck) {
    createdShellContents.once('dom-ready', () => {
      if (!createdWin.isDestroyed() && !shutdownInProgress) createdWin.show();
    });
  }
  const shellReady = createdShellContents.loadFile(localPagePath);
  // Start the empty search page alongside Home. Neither page waits for
  // the other, and the archive stays on disk until History is opened.
  if (screen === 'home') history.warm();
  await shellReady;
  publish();
}

app
  .whenReady()
  .then(async () => {
    if (process.platform === 'darwin' && !process.argv.some(arg => checks.includes(arg))) {
      if (!app.isPackaged) app.dock?.setIcon(appIcon);
      dockIcon = createDockIcon(sourceRoot);
    }
    const [savedSetup, appearance] = await Promise.all([
      readSetup(userData),
      readAppearance(userData),
      archive.init(),
    ]);
    setup = savedSetup;
    screen = liveCheck || setup.step === 'complete' ? 'home' : 'setup';
    nativeTheme.themeSource = appearance;
    nativeTheme.on('updated', () => {
      if (win && !win.isDestroyed()) {
        win.setBackgroundColor(windowBackground());
        shellView?.setBackgroundColor(windowBackground());
      }
      auth?.view.setBackgroundColor(windowBackground());
    });
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: 'Just Chat',
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        },
        {
          label: 'Edit',
          submenu: [
            { role: 'undo' },
            { role: 'redo' },
            { type: 'separator' },
            { role: 'cut' },
            { role: 'copy' },
            { role: 'paste' },
            { role: 'selectAll' },
          ],
        },
        {
          label: 'View',
          submenu: [
            {
              label: 'New chat',
              accelerator: 'CmdOrCtrl+N',
              click: () => {
                shellShortcut('new');
              },
            },
            {
              label: 'Search History',
              accelerator: 'CmdOrCtrl+K',
              click: () => {
                shellShortcut('search');
              },
            },
            { role: 'togglefullscreen' },
          ],
        },
        { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'front' }] },
      ]),
    );
    await createWindow();
    const activeWin = requireWindow();
    const activeShellContents = requireShellContents();
    if (!shellView) throw new Error('Application shell view is unavailable.');
    const activeShellView = shellView;

    if (process.argv.includes('--check-package')) {
      if (process.platform === 'darwin') checkDockPackage(sourceRoot);
      const selector = screen === 'setup' ? '[data-action^="setup-"]' : '.launcher';
      const loaded: unknown = await activeShellContents.executeJavaScript(`new Promise(resolve => {
        const deadline = Date.now() + 5000;
        function check() {
          if (document.querySelector(${JSON.stringify(selector)})) resolve(true);
          else if (Date.now() >= deadline) resolve(false);
          else setTimeout(check, 50);
        }
        check();
      })`);
      const countRaw: unknown = await activeShellContents.executeJavaScript(
        'document.querySelectorAll("[data-action=new][data-provider]").length',
      );
      const count = typeof countRaw === 'number' ? countRaw : -1;
      const ready = loaded === true && (screen === 'setup' || count === setup.confirmed.length);
      if (!ready || !existsSync(providerPreloadPath)) {
        throw new Error('Packaged app assets did not load.');
      }
      console.log(
        JSON.stringify({
          packaged: app.isPackaged,
          providerChoices: count,
          archivePath: archive.directory,
          userData: app.getPath('userData'),
          sessionData: app.getPath('sessionData'),
          logs: app.getPath('logs'),
          crashDumps: app.getPath('crashDumps'),
        }),
      );
      console.log('JUST_CHAT_PACKAGE_OK');
      allowQuit = true;
      app.quit();
    } else if (smoke) {
      try {
        if (!developmentRoot) throw new Error('Smoke test requires a development root.');
        const { runSmoke } = await loadSmokeHarness();
        await runSmoke({
          win: activeWin,
          hiddenCheck,
          shellContents: activeShellContents,
          shellView: activeShellView,
          archive,
          dispatch: typedDispatch,
          state: publicState,
          current: () => current,
          authView: () => auth?.view ?? null,
          historyView: () => history?.view() ?? null,
          developmentRoot,
          refresh,
        });
        console.log('JUST_CHAT_SMOKE_OK');
        allowQuit = true;
        app.quit();
      } catch (error: unknown) {
        console.error(error);
        allowQuit = true;
        app.exit(1);
      }
    } else if (privateCheck) {
      try {
        if (!developmentRoot) throw new Error('Private check requires a development root.');
        const { verifyPrivateSessions } = await loadPrivateProvidersHarness();
        if (reviewCheck) {
          activeWin.setIgnoreMouseEvents(true);
          activeWin.showInactive();
        }
        if (visualCheck) activeWin.showInactive();
        const reveal = reviewCheck
          ? () => {
              activeWin.setIgnoreMouseEvents(false);
              activeWin.setFocusable(true);
              activeWin.setOpacity(1);
              activeWin.showInactive();
            }
          : null;
        const passed = await verifyPrivateSessions({
          dispatch: typedDispatch,
          state: publicState,
          current: () => current,
          developmentRoot,
          shellContents: activeShellContents,
          reveal,
        });
        await flushCurrent();
        allowQuit = true;
        app.exit(passed ? 0 : 1);
      } catch (error: unknown) {
        console.error(errorMessage(error));
        allowQuit = true;
        app.exit(1);
      }
    } else if (liveCheck) {
      try {
        if (!developmentRoot) throw new Error('Live check requires a development root.');
        const { runLiveCheck } = await loadSmokeHarness();
        await runLiveCheck({
          win: activeWin,
          dispatch: typedDispatch,
          current: () => current,
          state: publicState,
          developmentRoot,
        });
        console.log('JUST_CHAT_LIVE_CHECK_COMPLETE');
        allowQuit = true;
        app.quit();
      } catch (error: unknown) {
        console.error(error);
        allowQuit = true;
        app.exit(1);
      }
    }
  })
  .catch((error: unknown) => {
    console.error(errorMessage(error));
    app.exit(1);
  });

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', requestShutdown);
