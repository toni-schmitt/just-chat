import { app, BaseWindow, WebContentsView, webContents, webFrameMain, ipcMain, session, shell, dialog, Menu, nativeTheme } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { writeFile, readFile, rm } from 'node:fs/promises';
import { createDownloadedPreview } from './downloaded-preview.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Archive, newConversation, mergeSnapshot, mergeSessionMessages, reconcileUserEchoes, restoreSubmittedText, turnOffset, resumePrefix, markdown, validateMessages, recordSummary } from './archive.js';
import { PROVIDERS, providerFor, isProviderURL, isAuthURL, claudeSignInURL } from './providers.js';
import { sourceURL } from './answer-format.js';
import { requestDecision } from './network-policy.js';
import { installedStoragePaths, projectStoragePaths } from './storage.js';
import { registerWidgetFrames } from './widget-frames.js';
import { readAppearance, saveAppearance } from './appearance.js';

import { createHistory } from './history.js';
import { hasAccountControl, readSetup, saveSetup } from './setup.js';

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appIcon = path.join(sourceRoot, 'assets', 'icon.png');
const privateCheck = process.argv.includes('--test-private-providers');
const developmentRoot = app.isPackaged ? (privateCheck ? mkdtempSync(path.join(app.getPath('temp'), 'just-chat-qa-')) : null)
  : path.resolve(process.env.JUST_CHAT_PROJECT_DIR || path.join(sourceRoot, '.local'));
const smoke = process.argv.includes('--smoke-test') && !app.isPackaged;
if (smoke || privateCheck || process.argv.includes('--check-package')) {
  process.on('uncaughtException', error => { console.error(error); process.exit(1); });
}
const liveCheck = process.argv.includes('--live-check') && !app.isPackaged;
const checks = ['--smoke-test', '--test-private-providers', '--live-check', '--check-package'];
const reviewCheck = privateCheck && process.argv.includes('--sailfish') && process.argv.includes('--review-after-check');
const hiddenCheck = !reviewCheck && (smoke || privateCheck || liveCheck || process.argv.includes('--check-package')) && !process.argv.includes('--show-window');
const visualCheck = privateCheck && process.argv.includes('--sailfish') && process.argv.includes('--show-window');
const manualCheck = visualCheck && process.argv.includes('--manual-scroll');
const checkWindowOptions = (hiddenCheck || visualCheck || reviewCheck) ? { show: false, focusable: manualCheck, skipTaskbar: !manualCheck, ...(reviewCheck ? {opacity:0} : {}) } : {};
if ((hiddenCheck || visualCheck || reviewCheck) && process.platform === 'darwin') app.setActivationPolicy('accessory');
const installed = installedStoragePaths({
  home: app.getPath('home'),
  windowsAppData: process.platform === 'win32' ? app.getPath('appData') : undefined,
});
const paths = developmentRoot ? projectStoragePaths(developmentRoot, smoke) : installed;
// Opt-in verification uses the installed app's account sessions and instance lock.
// All test conversations and diagnostics stay in the development workspace.
const { userData, sessionData } = privateCheck ? installed : paths;
const { logs, crashDumps } = paths;
const chats = privateCheck ? path.join(developmentRoot, 'tooling', 'private-test-chats') : paths.chats;

for (const directory of [userData, sessionData, logs, crashDumps]) mkdirSync(directory, { recursive: true, mode: 0o700 });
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
  if (privateCheck) console.error('Close the installed Just Chat window before checking its provider sessions.');
  app.exit(privateCheck ? 1 : 0);
}
app.on('second-instance', (_event, argv) => {
  if (!win || hiddenCheck || argv.some(arg => checks.includes(arg))) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
});

const archive = new Archive(chats);
let win;
let shellView;
let shellContents;
let history;
let historySelection;
let current;
let screen = 'setup';
let setup;
let auth;
let records = [];
let notice = '';
let lastError = '';
let quitting = false;
const configuredSessions = new Set();
const fixtureSessions = new Set();
const authPopups = new Set();
const localPage = new URL('../renderer/index.html', import.meta.url).href;

function publicState() {
  const lastMsg = current?.record.messages.at(-1);
  const needsResend = current?.accountChanged && current.submittedText &&
    (current.delivery || lastMsg?.role === 'user');
  const limitUnanswered = current?.verified && current.usageLimit && !current.generating && !current.delivery
    && current.submittedText && lastMsg?.role === 'user' && lastMsg.content === current.submittedText;
  return {
    providers: Object.values(PROVIDERS), records, screen, notice, error: lastError,
    archivePath: archive.directory,
    appearance: nativeTheme.themeSource, setup,
    auth: auth ? { id: auth.id, provider: auth.provider, loading: auth.loading, error: auth.error,
      host: URL.parse(auth.view.webContents.getURL())?.hostname || '' } : null,
    current: current ? {
      id: current.record.id, sessionId: current.sessionId, provider: current.record.provider, title: current.record.title,
      verified: current.verified, evidence: current.evidence, loading: current.loading,
      preparedPrefix: current.contextReady && !current.sessionMessages.length ? current.prefix : '',
      messages: current.record.messages, liveKeys: current.liveKeys, panel: current.panel, fileTitle: current.fileTitle,
      filePreviewId: current.panel === 'file' ? current.filePreview?.id : undefined,
      openingFile: current.fileOpening ? current.resultKey : undefined,
      panelVersion: current.panelVersion, resultKey: current.resultKey, resultHeight: current.resultHeight,
      composerReady: current.composerReady, generating: current.generating, sending: current.sending,
      activity: current.verified && current.generating ? current.activity : '',
      usageLimit: current.verified ? (current.usageLimit || '') : '',
      controls: current.verified ? (current.controls || []) : [],
      checkingAfterSend: Boolean(current.verificationTimer && !current.verified),
      missingMessage: (needsResend || limitUnanswered) ? current.submittedText : current.delivery?.missing ? current.delivery.text : '',
      deliveryIssue: current.deliveryIssue || (needsResend ? 'Your ChatGPT account changed. Send your message again.' : ''),
      savedAt: current.savedAt, count: current.record.messages.length,
      resumed: current.baseline.length > 0, baselineCount:current.baseline.length, contextReady: current.contextReady,
      needsContext: current.baseline.length > 0 && !current.contextReady,
    } : null,
  };
}
function publish() {
  if (win && !win.isDestroyed()) {
    shellContents.send('app:state', publicState());
    history?.update();
  }
}
async function refresh() { records = await archive.list(); publish(); }
function updateSavedRecord(record) {
  records = [recordSummary(record), ...records.filter(item=>item.id!==record.id)]
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  publish();
}
function notify(message) { notice = message; publish(); }
function fail(error) { lastError = error.message || String(error); publish(); }
function setVisible() {
  const target = auth || (screen === 'provider' && current?.panel === 'file' && current.filePreview);
  if (!target || !win || win.isDestroyed()) return;
  const bounds = target.bounds;
  if (!bounds) { target.view.setVisible(false); return; }
  const [width, height] = win.getContentSize();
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
  if (layers.indexOf(target.view) < layers.indexOf(shellView)) win.contentView.addChildView(target.view, layers.indexOf(shellView) + 1);
  target.view.setBounds({ x, y, width: right - x, height: bottom - y });
  target.view.setVisible(true);
}

// Native child views sit above the shell DOM, including dialogs and popovers.
ipcMain.on('app:provider-bounds', (event, id, bounds) => {
  const target = auth || current?.filePreview;
  if (!isLocalSender(event) || !target || target.id !== id) return;
  if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) return;
  target.bounds = bounds;
  setVisible();
});
ipcMain.on('app:focus-provider', event => {
  const target = auth || current?.filePreview;
  if (!isLocalSender(event)) return;
  if (target?.view.getVisible()) target.view.webContents.focus();
  else if (screen === 'provider' && current?.panel) current.contents.focus();
});
ipcMain.on('app:history-toggle', (event, open, anchor) => {
  if (!isLocalSender(event) || screen === 'setup' || auth || typeof open !== 'boolean' || !Number.isFinite(anchor)) return;
  void history.setOpen(open, { anchor, restoreFocus: !open });
});
ipcMain.on('app:history-action', (event, name, id) => history?.action(event, name, id));

function shellShortcut(command) {
  if (!win || win.isDestroyed()) return;
  shellContents.focus();
  shellContents.send('app:shortcut', command);
}
function handleShellShortcut(event, input, fromProvider = false) {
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
function isLocalSender(event) {
  return event.sender === shellContents && event.senderFrame === shellContents?.mainFrame && event.senderFrame?.url === localPage;
}
function isCurrentSender(event) {
  return current && event.sender === current.contents && event.senderFrame === event.sender.mainFrame
    && isProviderURL(providerFor(current.record.provider), event.senderFrame.url);
}

function previewDownload(event, item, contents) {
  const target = current;
  const title = item.getFilename();
  const maxBytes = 8 * 1024 * 1024;
  const mime = item.getMimeType().split(';')[0].toLowerCase();
  if (!target || target.contents !== contents || !target.fileOpening || target.fileDownload || screen !== 'provider' ||
      !/\.(?:html?|svg)$/i.test(title) || !['text/html','application/xhtml+xml','image/svg+xml','application/octet-stream',''].includes(mime) ||
      item.getTotalBytes() > maxBytes) {
    event.preventDefault();
    return;
  }
  let directory;
  try {
    directory = mkdtempSync(path.join(app.getPath('temp'), 'just-chat-html-'));
  } catch (error) {
    event.preventDefault();
    target.fileOpening = false;
    if (!target.contents.isDestroyed()) target.contents.send('provider:file-cancel');
    fail(error);
    return;
  }
  const filename = path.join(directory, 'preview.html');
  const key = target.resultKey;
  const download = { cancel: () => item.cancel() };
  target.fileDownload = download;
  item.setSavePath(filename);
  item.on('updated', () => { if (item.getReceivedBytes() > maxBytes) item.cancel(); });
  const deadline = setTimeout(download.cancel, 30000);
  const stillOpen = () => current === target && target.resultKey === key && target.fileDownload === download;
  item.once('done', async (_event, status) => {
    clearTimeout(deadline);
    download.cancel = () => {};
    try {
      if (!stillOpen()) return;
      if (status !== 'completed' || item.getReceivedBytes() > maxBytes) throw new Error('Couldn’t open that file. Click the file card to try again.');
      const body = await readFile(filename);
      if (!stillOpen()) return;
      const preview = createDownloadedPreview(win, body);
      target.filePreview = preview;
      await preview.ready;
      if (!stillOpen()) return;
      target.fileDownload = null;
      target.fileOpening = false;
      if (!target.contents.isDestroyed()) target.contents.send('provider:file-cancel');
      target.panel = 'file';
      target.fileTitle = title.slice(0, 120);
      publish();
    } catch (error) {
      if (stillOpen()) {
        target.filePreview?.close();
        target.filePreview = null;
        target.fileDownload = null;
        target.fileOpening = false;
        if (!target.contents.isDestroyed()) target.contents.send('provider:file-cancel');
        fail(error);
      }
    } finally {
      if (stillOpen()) {
        const wasOpening = target.fileOpening;
        target.fileDownload = null;
        target.fileOpening = false;
        if (!target.contents.isDestroyed()) target.contents.send('provider:file-cancel');
        if (wasOpening) publish();
      }
      await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  });
}

function getSession(provider) {
  const partition = `persist:just-chat-${provider.id}`;
  const ses = session.fromPartition(partition, { cache: false });
  if (!configuredSessions.has(partition)) {
    configuredSessions.add(partition);
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on('will-download', previewDownload);
    ses.webRequest.onBeforeRequest({ urls: provider.hosts.map(host => `https://${host}/*`) }, async (details, callback) => {
      const target = current;
      const mainFrameRequest = !details.frame || details.frame === target?.contents.mainFrame;
      const sameSession = target?.record.provider === provider.id && details.webContentsId === target.contents.id && mainFrameRequest;
      const canSend = sameSession && (!target.baseline.length || target.contextReady);
      const signingIn = (auth && details.webContentsId === auth.view.webContents.id) || authPopups.has(details.webContentsId);
      let result = requestDecision(provider, details, canSend && target.verified, { signingIn });
      // For Gemini, synchronously confirm live main-frame Temporary Chat state before
      // releasing any generation/write RPC so a recent mode-off transition cannot slip through.
      if (!result.cancel && provider.id === 'gemini' && canSend && target.verified && requestDecision(provider, details, false, { signingIn }).cancel) {
        const documentVersion = target.documentVersion;
        const recordId = target.record.id;
        try {
          await providerCommand(target, 'verify-now');
          if (current !== target || target.record.id !== recordId || target.documentVersion !== documentVersion || !target.verified) {
            result = { cancel: true, reason: 'Sending is blocked until native private mode is verified.' };
          }
        } catch {
          if (current === target && target.record.id === recordId && target.documentVersion === documentVersion) {
            target.verified = false;
            publish();
          }
          result = { cancel: true, reason: 'Sending is blocked until native private mode is verified.' };
        }
      }
      // The first turn can replace a provider's header during an in-page navigation.
      // Hold the original request only for the verified document that initiated send.
      if (result.cancel && canSend && target.documentVersion === target.sentDocumentVersion
        && (target.sending || Boolean(target.verificationTimer)) && Date.now() - target.sentAt < 10000
        && !target.verified && !requestDecision(provider, details, true).cancel) {
        const documentVersion = target.documentVersion;
        const recordId = target.record.id;
        try {
          await providerCommand(target, 'verify');
          if (current === target && target.record.id === recordId && target.documentVersion === documentVersion && target.verified) {
            result = requestDecision(provider, details, true);
          }
        } catch { /* A missing indicator leaves the request blocked. */ }
      }
      callback({ cancel: result.cancel });
      if (result.reason && !auth && screen === 'provider' && details.webContentsId === current?.contents.id) {
        if (current.delivery || Date.now() - current.sentAt < 10000) {
          current.deliveryIssue = result.reason; publish();
        } else notify(result.reason);
      }
    });
  }
  return ses;
}

async function flushCurrent() {
  const target = current;
  if (!target) return;
  if (!target.contents.isDestroyed() && !target.loading) {
    await new Promise(resolve => {
      const timer = setTimeout(done, 1200);
      function done() { clearTimeout(timer); ipcMain.removeListener('provider:flushed', listener); resolve(); }
      function listener(event) { if (event.sender === target.contents) done(); }
      ipcMain.on('provider:flushed', listener);
      target.contents.send('provider:flush');
    });
  }
  await target.pending;
  if (target.saveError) throw new Error(`Your latest text could not be saved: ${target.saveError}. Free disk space and try again before closing.`);
}

async function closeView() {
  await flushCurrent();
  if (current) {
    const old = current;
    closePanel(old);
    current = null;
    clearTimeout(old.delivery?.timer);
    shellContents.send('app:unmount-provider');
    if (!old.contents.isDestroyed()) old.contents.close();
  }
}

async function providerSession(provider) {
  const ses = getSession(provider);
  if (smoke) {
    const { fixture } = await import('../test/electron-smoke.js');
    if (!fixtureSessions.has(provider.id)) {
      fixtureSessions.add(provider.id);
      // A test-only protocol handler prevents every provider network request.
      ses.protocol.handle('https', request => {
        const url=new URL(request.url);
        if (provider.id==='claude' && url.origin==='https://www.claudeusercontent.com' && url.pathname==='/fixture-claude-file') {
          return new Response('<button onclick="if(event.isTrusted)this.textContent=123">Try the gesture</button>',
            {headers:{'content-type':'text/html'}});
        }
        if (url.pathname==='/fixture-reference.png') {
          return new Response(readFileSync(appIcon),{headers:{'content-type':'image/png'}});
        }
        if (provider.id==='claude' && url.pathname==='/fixture-claude-visualization') {
          const guide='<svg id="phone" viewBox="0 0 120 190" width="120"><rect width="120" height="190" rx="18" fill="teal"/></svg><button id="claude-context" onclick="this.textContent=&quot;Lock screen&quot;">In app</button>';
          const output=url.searchParams.has('wrapped') ? '<div><iframe sandbox="allow-scripts" src="data:text/html,'+encodeURIComponent(guide)+'"></iframe></div>' : guide;
          return new Response(output,{headers:{'content-type':'text/html'}});
        }
        if (provider.id==='gemini' && url.origin==='https://fixture.scf.usercontent.goog' && url.pathname==='/fixture-gemini-canvas') {
          return new Response('<button onclick="if(event.isTrusted)this.textContent=456">Try Gemini canvas</button>',
            {headers:{'content-type':'text/html'}});
        }
        if (provider.id==='gemini' && url.origin==='https://fixture.scf.usercontent.goog' && url.pathname==='/fixture-gemini-widget') {
          return new Response('<svg id="gem-phone" viewBox="0 0 120 190" width="120"><rect width="120" height="190" rx="18" fill="teal"/></svg><button id="gemini-context" onclick="this.textContent=&quot;Lock screen&quot;">In app</button>',
            {headers:{'content-type':'text/html'}});
        }
        return new Response(fixture(provider.id, auth?.provider === provider.id), { headers: { 'content-type': 'text/html' } });
      });
    }
  }
  return ses;
}
function configureNavigation(contents, provider, ses, popupPreferences = {}) {
  contents.setWindowOpenHandler(({ url }) => {
    const providerAuth = isProviderURL(provider, url) && /^\/(?:login|logout|signup|signin|auth|oauth|api\/auth)(?:\/|$)/i.test(new URL(url).pathname);
    if (isAuthURL(url) || providerAuth) {
      return { action: 'allow', overrideBrowserWindowOptions: {
        parent: win, width: 660, height: 760, autoHideMenuBar: true, ...checkWindowOptions,
        webPreferences: { session: ses, nodeIntegration: false, contextIsolation: true, sandbox: true,
          ...popupPreferences },
      } };
    }
    notify('External links are disabled inside the provider view. You can copy the link to your browser.');
    return { action: 'deny' };
  });
  contents.on('did-create-window', popup => {
    const popupId = popup.webContents.id;
    authPopups.add(popupId);
    popup.once('closed', () => authPopups.delete(popupId));
    contents.once('destroyed', () => { if (!popup.isDestroyed()) popup.destroy(); });
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    popup.webContents.on('will-navigate', restrictNavigation);
    popup.webContents.on('will-redirect', restrictNavigation);
  });
  function restrictNavigation(event, destination) {
    if (event.isMainFrame === false) return;
    const url = event.url || destination;
    if (!isProviderURL(provider, url) && !isAuthURL(url)) {
      event.preventDefault(); notify('Navigation outside this provider was blocked.');
    }
  }
  contents.on('will-navigate', restrictNavigation);
  contents.on('will-redirect', restrictNavigation);
}

// The private page lives in one Chromium guest for the whole conversation.
// Only the local shell may attach the blank guest requested by the main process.
let guestRequest;
function attachProviderGuest(provider, ses) {
  return new Promise((resolve, reject) => {
    const src = 'about:blank#' + randomUUID();
    const partition = 'persist:just-chat-' + provider.id;
    const timer = setTimeout(() => {
      guestRequest = null;
      shellContents.send('app:unmount-provider');
      reject(new Error('The private chat could not open.'));
    }, 10000);
    guestRequest = { provider, ses, partition, src, finish(contents) { clearTimeout(timer); resolve(contents); } };
    shellContents.send('app:mount-provider', { src, partition });
  });
}

async function openProvider(providerId, existingId) {
  const provider = providerFor(providerId);
  await flushCurrent();
  const record = existingId ? await archive.get(existingId) : newConversation(providerId);
  if (record.provider !== providerId) throw new Error('Conversation provider mismatch.');
  await closeView();
  const ses = await providerSession(provider);
  const contents = await attachProviderGuest(provider, ses);
  current = {
    contents, record, documentVersion: 0, sentDocumentVersion: -1, sessionId: randomUUID(), panel: '', panelVersion: 0, liveKeys: {}, sending: false, generating: false, usageLimit: '', controls: [], baseline: structuredClone(record.messages), verified: false,
    evidence: 'Waiting for the provider', loading: true, savedAt: null,
    pending: Promise.resolve(), contextReady: false, sessionMessages: [], prefix: existingId ? resumePrefix(record) : '',
  };
  const target = current;
  screen = 'provider'; notice = ''; lastError = '';
  setVisible(); publish();
  contents.on('before-input-event', (event, input) => handleShellShortcut(event, input, true));
  contents.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type === 'mouseDown') void history.setOpen(false);
  });
  configureNavigation(contents, provider, ses, {
    preload: path.join(sourceRoot, '.generated/provider-preload.cjs'), additionalArguments: [`--just-chat-provider=${provider.id}`],
  });
  contents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => {
    if (current !== target || !isMainFrame) return;
    if ((target.sending || Date.now()-target.sentAt<5000) && (target.verified || target.verificationTimer)) {
      clearTimeout(target.verificationTimer);
      target.verificationTimer=setTimeout(()=>{
        target.verificationTimer=null;
        if(current===target && !target.verified) publish();
      },2000);
    }
    if (!_inPlace) { target.documentVersion++; target.resultStyle = null; target.usageLimit = ''; target.controls = []; }
    if (target.resultKey) closePanel(target);
    target.liveKeys = {}; target.generating = false;
    target.verified = false; target.evidence = 'Checking native private mode'; publish();
  });
  function syncConversationRoute(url) {
    if (!isProviderURL(provider, url)) return;
    let pathname = '';
    try { pathname = new URL(url).pathname; } catch { return; }
    const nativeKey = pathname.match(/\/(?:chat|c|app)\/([a-z0-9-]{16,})/i)?.[1] || 'new';
    if (target.nativeKey && target.nativeKey !== 'new' && target.nativeKey !== nativeKey) {
      // A new conversation in the official UI must not overwrite its predecessor.
      target.submittedText = ''; target.accountChanged = false; target.usageLimit = ''; target.controls = [];
      target.record = newConversation(provider.id); target.sessionId = randomUUID();
      clearTimeout(target.delivery?.timer); target.delivery = null; target.sending = false; target.deliveryIssue = '';
      target.baseline = []; target.sessionMessages = []; target.turnKeys = []; target.prefix = ''; target.contextReady = false; target.savedAt = null;
    }
    target.nativeKey = nativeKey;
  }
  contents.on('did-navigate', (_event, url) => {
    if (current !== target) return;
    syncConversationRoute(url);
    publish();
  });
  contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (current !== target || !isMainFrame) return;
    syncConversationRoute(url || contents.getURL());
    contents.send('provider:check');
    publish();
  });
  contents.on('will-frame-navigate', details => {
    if (current !== target || details.isMainFrame || target.panel !== 'file' || target.filePreview || target.fileFrameTreeNodeId == null) return;
    if (details.frame?.frameTreeNodeId === target.fileFrameTreeNodeId && !isAllowedHostedFileURL(provider.id, details.url)) {
      details.preventDefault();
      closePanel(target);
      notify('The file preview left its allowed address and was closed.');
    }
  });
  contents.on('did-frame-navigate', (_event, url, _code, _status, isMainFrame, frameProcessId, frameRoutingId) => {
    if (current !== target || isMainFrame || target.panel !== 'file' || target.filePreview || target.fileFrameTreeNodeId == null) return;
    const navFrame = webFrameMain.fromId(frameProcessId, frameRoutingId);
    if (navFrame && navFrame.frameTreeNodeId !== target.fileFrameTreeNodeId) return;
    const frame = navFrame || contents.mainFrame.framesInSubtree.find(f => f.frameTreeNodeId === target.fileFrameTreeNodeId);
    if (!frame || frame.detached || !isAllowedHostedFileURL(provider.id, frame.url || url)) {
      closePanel(target);
      notify('The file preview left its allowed address and was closed.');
    }
  });
  contents.on('did-finish-load', () => {
    if (current !== target) return;
    target.loading = false;
    target.contents.send('provider:check');
    publish();
  });
  contents.once('destroyed', () => {
    if (current !== target) return;
    clearTimeout(target.delivery?.timer);
    closePanel(target);
    current = null;
    if (screen === 'provider') screen = 'home';
    publish();
  });
  contents.on('render-process-gone', () => {
    if (current !== target) return;
    closePanel(target); target.verified = false; target.loading = false;
    fail(new Error('The provider view stopped. Your saved transcript is safe. Start a new private session to continue.'));
  });
  contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (current !== target || code === -3 || !isMainFrame) return;
    target.loading = false; target.verified = false;
    fail(new Error(`Could not load ${provider.name}: ${description}. Check your connection or reload the provider.`));
  });
  // Match a standard browser UA without weakening web security or certificates.
  const ua = providerUserAgent(contents);
  void contents.loadURL(provider.url, { userAgent: ua }).catch(error => { if (current === target && error.code !== 'ERR_ABORTED') fail(error); });
  return publicState();
}

// Chromium's user stylesheet also works on providers with a strict style CSP.
// Moving the original response to the top layer preserves iframe browsing contexts.
const inlineTheme = readFileSync(new URL('../renderer/theme.css', import.meta.url), 'utf8')
  .replace(':root', '[data-just-chat-result=inline]:popover-open');
const resultCSS = `
  ${inlineTheme}
  ${readFileSync(new URL('../renderer/result-theme.css', import.meta.url), 'utf8')}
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
    background:var(--still-surface) !important; color:var(--text) !important;
    font-family:system-ui,sans-serif !important; font-size:15px !important; line-height:1.65 !important;
    --color-background-primary:var(--still-surface); --color-background-secondary:var(--subtle);
    --color-text-primary:var(--text); --color-text-secondary:var(--muted);
    --color-border-secondary:var(--border); --color-border-tertiary:var(--border);
  }
  [data-just-chat-file]:is(:popover-open,:modal) { overflow:hidden !important; padding:0 !important; }
  [data-just-chat-file] * { visibility:hidden !important; }
  [data-just-chat-file] [data-just-chat-file-frame] {
    position:fixed !important; inset:0 !important; width:100% !important; height:100% !important;
    margin:0 !important; border:0 !important; visibility:visible !important; pointer-events:auto !important;
  }
  html:has([data-just-chat-result=inline]:popover-open),
  html:has([data-just-chat-result=inline]:popover-open) body { overflow:clip !important; }
  [data-just-chat-result]::backdrop { background: Canvas !important; }
  [data-just-chat-result=inline]::backdrop { background:var(--still-surface) !important; }
  html:not(:has([data-just-chat-result]:popover-open,[data-just-chat-file]:is(:popover-open,:modal)))::after {
    content: ''; position: fixed; inset: 0; z-index: 2147483647; background: Canvas;
  }`;
function closePanel(target) {
  const result = Boolean(target.resultKey);
  target.panelVersion++;
  target.resultKey = ''; target.resultHeight = 0;
  target.panel = ''; target.fileOpening=false; target.fileTitle=''; target.fileFrameTreeNodeId=null;
  const download = target.fileDownload;
  target.fileDownload = null;
  download?.cancel();
  target.filePreview?.close();
  target.filePreview = null;
  shellContents.send('app:park-provider', { sessionId:target.sessionId, version:target.panelVersion });
  if (result && !target.contents.isDestroyed()) target.contents.send('provider:close-result');
}

function sanitizeControls(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const kind = item.kind === 'model' || item.kind === 'effort' ? item.kind : '';
    const controlType = item.controlType === 'menu' || item.controlType === 'toggle' ? item.controlType : '';
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, 64) : '';
    if (!kind || !controlType || !label || seen.has(kind)) continue;
    seen.add(kind);
    const clean = { kind, label, controlType, disabled: Boolean(item.disabled) };
    if (controlType === 'toggle') clean.active = Boolean(item.active);
    out.push(clean);
  }
  return out;
}
function sanitizeControlOptions(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, 64) : '';
    if (!label) continue;
    out.push({
      label,
      description: typeof item.description === 'string' ? item.description.trim().slice(0, 90) : '',
      selected: Boolean(item.selected),
      disabled: Boolean(item.disabled),
    });
    if (out.length >= 24) break;
  }
  return out;
}

function providerCommand(target, action, value) {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const delivery = action === 'send' ? target.delivery : null;
    function finish(error, data) {
      if (delivery) delete delivery.onEcho;
      clearTimeout(timer);
      ipcMain.removeListener('provider:reply', onReply);
      if (error) reject(new Error(String(error).slice(0, 300))); else resolve(data);
    }
    function onReply(event, request, error, data) {
      if (request === id && current === target && isCurrentSender(event)) finish(error, data);
    }
    const timer = setTimeout(() => finish(action === 'send' ? 'The private chat didn’t respond.' : 'The provider did not confirm the action.'), (action === 'verify' || action === 'verify-now') ? 1500 : 10000);
    if (delivery) delivery.onEcho = () => finish();
    ipcMain.on('provider:reply', onReply);
    target.contents.send('provider:command', { id, action, value, expiresAt: Date.now() + 3000 });
  });
}

ipcMain.on('provider:result-closed', (event, key) => {
  if (isCurrentSender(event) && typeof key === 'string' && current.resultKey === key) { closePanel(current); publish(); }
});
ipcMain.on('provider:file-opening',(event,key)=>{
  if (isCurrentSender(event) && current.verified && current.panel==='inline' &&
      current.resultKey===key && current.activatingKey===key) {
    current.fileOpening=true;
    publish();
  }
});
function isAllowedHostedFileURL(providerId, raw, { allowInitialBlank = false } = {}) {
  try {
    if (allowInitialBlank && (!raw || raw === 'about:blank')) return true;
    if (raw === 'about:srcdoc' || /^data:text\/html[;,]/i.test(raw)) return true;
    const parsed = new URL(raw);
    if (parsed.protocol === 'blob:') {
      return parsed.origin === 'null' || providerFor(providerId).hosts.includes(new URL(parsed.origin).hostname);
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return false;
    if (providerId === 'claude') return parsed.hostname === 'www.claudeusercontent.com';
    if (providerId === 'gemini') return /(?:^|\.)scf\.usercontent\.goog$/i.test(parsed.hostname);
    return false;
  } catch { return false; }
}
ipcMain.on('provider:file-ready', async (event, key, title, frameToken, frameUrl) => {
  if (!isCurrentSender(event) || !current.fileOpening || current.fileDownload || current.resultKey !== key || typeof title !== 'string') return;
  const target = current;
  const providerId = target.record.provider;
  const declaredOk = typeof frameUrl === 'string' && isAllowedHostedFileURL(providerId, frameUrl);
  if (!declaredOk) {
    closePanel(target);
    notify('Couldn’t open that file. Click the file card to try again.');
    return;
  }
  const findFrame = () => {
    const subframes = target.contents.mainFrame.framesInSubtree.filter(f => f !== target.contents.mainFrame && !f.detached);
    if (typeof frameToken === 'string' && frameToken) {
      const exact = subframes.find(f => f.frameToken === frameToken);
      if (exact) return exact;
    }
    return subframes.find(f => f.url === frameUrl && isAllowedHostedFileURL(providerId, f.url)) || null;
  };
  let frame = findFrame();
  const deadline = Date.now() + 4000;
  while (current === target && target.fileOpening && !target.fileDownload && target.resultKey === key
    && (!frame || !frame.url || frame.url === 'about:blank') && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 60));
    frame = findFrame();
  }
  if (current !== target || !target.fileOpening || target.fileDownload || target.resultKey !== key) return;
  if (!frame || !isAllowedHostedFileURL(providerId, frame.url)) {
    closePanel(target);
    notify('Couldn’t open that file. Click the file card to try again.');
    return;
  }
  target.fileOpening = false; target.fileFrameTreeNodeId = frame.frameTreeNodeId; target.panel = 'file'; target.fileTitle = title.slice(0, 120); publish();
});
ipcMain.on('provider:file-ended',(event,key)=>{
  if (!isCurrentSender(event) || !current.fileOpening || current.fileDownload || current.resultKey!==key) return;
  current.fileOpening=false;
  if (!current.verified) {
    closePanel(current);
    publish();
  } else notify('Couldn’t open that file. Click the file card to try again.');
});
// Embedded documents and media keep their native event handlers. Reveal the
// guest once its final response has painted. Chromium can acknowledge a new
// viewport several frames before it supplies that viewport's first pixels.
registerWidgetFrames(ipcMain,isCurrentSender,()=>current,
  readFileSync(path.join(sourceRoot,'.generated','widget-frame.js'),'utf8'));
ipcMain.on('provider:widget-layout', (event, key, layout) => {
  if (!isCurrentSender(event) || !current.verified || key !== current.resultKey || typeof layout !== 'string' || layout.length > 1600000) return;
  shellContents.send('app:widget-layout', { sessionId:current.sessionId, version:current.panelVersion, key, layout });
});
ipcMain.on('provider:result-height', (event, key, height) => {
  if (!isCurrentSender(event) || !current.verified || current.resultKey !== key || !Number.isFinite(height)) return;
  height = Math.min(2000000, Math.max(40, Math.ceil(height)));
  current.resultHeight = height; publish();
});
ipcMain.on('provider:state', (event, value) => {
  if (!isCurrentSender(event) || !value || typeof value.verified !== 'boolean') return;
  current.verified = value.verified;
  if (current.verified) {clearTimeout(current.verificationTimer); current.verificationTimer=null;}
  if (typeof value.accountChanged === 'boolean') current.accountChanged = value.accountChanged;
  if (typeof value.composerReady === 'boolean') current.composerReady = value.composerReady;
  if (typeof value.generating === 'boolean') current.generating = value.generating;
  current.activity = typeof value.activity==='string' ? value.activity.slice(0,180) : '';
  const prevLimit = current.usageLimit;
  current.usageLimit = current.verified && typeof value.usageLimit === 'string' ? value.usageLimit.trim().slice(0, 200) : '';
  if (prevLimit && !current.usageLimit && current.deliveryIssue === prevLimit) current.deliveryIssue = '';
  current.controls = current.verified ? sanitizeControls(value.controls) : [];
  if (current.usageLimit && !current.generating && current.delivery?.commandDone) {
    clearTimeout(current.delivery.timer);
    current.delivery.missing = true;
    current.sending = false;
    current.deliveryIssue ||= current.usageLimit;
  }
  if ((!current.verified && current.resultKey && !current.fileOpening && current.panel!=='file') || (current.verified && current.composerReady && current.panel === 'recovery')) {
    closePanel(current); setVisible();
  }
  current.evidence = String(value.evidence).slice(0, 240);
  publish();
});
ipcMain.on('provider:blocked', (event, value) => { if (isCurrentSender(event)) notify(String(value).slice(0, 400)); });
ipcMain.on('provider:snapshot', (event, value) => {
  if (!isCurrentSender(event) || !current.verified) return;
  const target = current;
  try {
    const messages = validateMessages(value);
    if (!messages.length) { target.liveKeys = {}; publish(); return; }
    if (target.baseline.length && !target.contextReady) {
      notify('Choose Add saved messages to draft before sending your next message.');
      return;
    }
    // Preview status text can change wholesale ("Generating…" to "Ready").
    // Use the provider's turn identity when a virtualized snapshot has no
    // unchanged text to align on. Keep these document-local handles off disk.
    const oldKeys = target.turnKeys || [];
    const retired = target.retiredEchoKeys ||= new Set();
    const submitted = target.submittedEchoes ||= new Map();
    if (!target.sessionMessages.length) { retired.clear(); submitted.clear(); }
    restoreSubmittedText(value, submitted, target.delivery, oldKeys);
    const { messages:source, replacementOffset } = reconcileUserEchoes(value, oldKeys, retired, target.delivery?.retry);
    if (!source.length) return;
    const visible = mergeSnapshot([], source, target.prefix);
    const keys = source.map(m => typeof m.turnKey === 'string' ? m.turnKey : null);
    const anchor = turnOffset(oldKeys, keys, target.sessionMessages, visible, target.delivery)
      ?? (replacementOffset >= 0 ? replacementOffset : undefined);
    if (anchor !== undefined && source.at(-1)?.completeTurn === true && target.record.provider === 'chatgpt') {
      // A complete provider turn supersedes the separate streaming fragments
      // captured after the same prompt. Keep subsequent user turns intact.
      const end = anchor + visible.length;
      let next = end;
      while (target.sessionMessages[next]?.role === 'assistant') next++;
      if (next > end) {
        target.sessionMessages.splice(end, next - end);
        oldKeys.splice(end, next - end);
      }
    }
    target.sessionMessages = mergeSessionMessages(target.sessionMessages, visible, anchor);
    target.record.messages = mergeSnapshot(target.baseline, target.sessionMessages);
    const delivery = target.delivery;
    const retryAnswered = delivery?.retry && target.sessionMessages[delivery.retry.index + 1]?.role === 'assistant';
    if (delivery && (replacementOffset !== undefined || retryAnswered || target.sessionMessages.slice(delivery.start).some(message => message.role === 'user'))) {
      clearTimeout(target.delivery.timer);
      target.delivery.onEcho?.();
      target.delivery = null;
      target.sending = false;
    }
    const offset = anchor ?? target.sessionMessages.findIndex((_, i) => visible.every((m, j) =>
      target.sessionMessages[i + j]?.role === m.role && target.sessionMessages[i + j]?.content === m.content));
    if (offset >= 0) {
      keys.forEach((key, i) => { oldKeys[offset+i] = key; });
      target.turnKeys = oldKeys;
    }
    target.liveKeys = {};
    if (offset >= 0) source.forEach((m, i) => {
      if (m.role === 'assistant' && typeof m.liveKey === 'string') target.liveKeys[target.baseline.length + offset + i] = m.liveKey;
    });
    publish();
    if (target.record.title === 'New conversation') {
      target.record.title = (target.record.messages.find(m => m.role === 'user')?.content || 'Conversation').replace(/\s+/g, ' ').slice(0, 64);
    }
    target.record.updatedAt = new Date().toISOString();
    target.pending = archive.save(target.record).then(record => {
      target.saveError = null;
      if (target.record.id===record.id) target.savedAt = record.updatedAt;
      updateSavedRecord(record);
    }).catch(error => { target.saveError = error.message; fail(error); });
  } catch (error) { fail(error); }
});

function closeAuth() {
  if (!auth) return;
  const old = auth;
  auth = null;
  win.contentView.removeChildView(old.view);
  old.view.webContents.close();
}
async function openAuth(id) {
  const provider = providerFor(id);
  const ses = await providerSession(provider);
  closeAuth();
  const view = new WebContentsView({ webPreferences: {
    session: ses, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, navigateOnDragDrop: false,
  } });
  const target = { id: randomUUID(), provider: id, view, bounds: null, loading: true, error: '' };
  auth = target;
  const contents = view.webContents;
  configureNavigation(contents, provider, ses);
  contents.on('before-input-event', (event, input) => handleShellShortcut(event, input, true));
  function update(loading, error = '') {
    if (auth !== target) return;
    target.loading = loading; target.error = error; publish();
  }
  contents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) update(true); });
  contents.on('did-stop-loading', () => update(false, target.error));
  contents.on('did-navigate', () => update(false));
  contents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
    if (mainFrame && code !== -3) update(false, 'Could not load the sign-in page. Check your connection and try again.');
  });
  contents.on('render-process-gone', () => update(false, 'The sign-in page closed unexpectedly. Try again.'));
  view.setBackgroundColor(windowBackground());
  view.setVisible(false);
  win.contentView.addChildView(view);
  setVisible();
  const url = provider.signInURL;
  void contents.loadURL(url, { userAgent: providerUserAgent(contents) }).catch(error => {
    if (error.code !== 'ERR_ABORTED') update(false, 'Could not open the sign-in page. Check your connection and try again.');
  });
}
function providerUserAgent(contents) {
  return contents.getUserAgent().replace(/ Electron\/\S+/, '').replace(/ just-chat\/\S+/i, '');
}
async function updateSetup(next) {
  await saveSetup(userData, next);
  setup = next;
}
async function handleSetup(action, payload) {
  if (screen !== 'setup' && screen !== 'privacy') throw new Error('Open Accounts in Settings first.');
  switch (action) {
    case 'setup-start':
    case 'setup-welcome':
      if (screen !== 'setup' || auth) throw new Error('Return to setup first.');
      await updateSetup({ ...setup, step: action === 'setup-start' ? 'connect' : 'welcome' });
      break;
    case 'setup-connect':
      if (screen === 'setup' && setup.step !== 'connect') throw new Error('Open provider sign-in first.');
      await openAuth(payload.provider);
      break;
    case 'setup-close': closeAuth(); break;
    case 'setup-retry':
      if (!auth) throw new Error('Open a provider first.');
      await openAuth(auth.provider); break;
    case 'setup-link': {
      if (!auth || auth.id !== payload.id || auth.provider !== 'claude') throw new Error('Open Claude sign-in first.');
      const url = claudeSignInURL(payload.url);
      const contents = auth.view.webContents;
      // Never propagate navigation errors containing the one-time URL.
      void contents.loadURL(url, { userAgent: providerUserAgent(contents) }).catch(() => {});
      break;
    }
    case 'setup-confirm': {
      if (!auth || auth.loading || auth.error || auth.view.webContents.isLoadingMainFrame()) throw new Error('Wait for the provider page to finish loading.');
      const provider = providerFor(auth.provider);
      const contents = auth.view.webContents;
      const url = contents.getURL();
      if (!isProviderURL(provider, url)) throw new Error(`Finish signing in and return to ${provider.name} first.`);
      const confirmed = await contents.executeJavaScript(`(${hasAccountControl.toString()})()`).catch(() => false);
      if (!confirmed || url !== contents.getURL()) throw new Error(`Finish signing in to ${provider.name}. Open your profile menu, then click “I’ve signed in” again.`);
      await contents.session.flushStorageData();
      await contents.session.cookies.flushStore();
      await updateSetup({ ...setup, confirmed: [...new Set([...setup.confirmed, provider.id])] });
      closeAuth();
      break;
    }
    case 'setup-finish':
      if (screen !== 'setup' || auth || setup.step !== 'connect' || !setup.confirmed.length) throw new Error('Sign in to at least one provider first.');
      await updateSetup({ ...setup, step: 'complete' });
      screen = 'home';
      break;
    default: throw new Error('Unknown setup action.');
  }
  setVisible(); publish(); return publicState();
}

let actions = Promise.resolve();
async function dispatch(action, payload = {}) {
  lastError = ''; notice = '';
  if (action.startsWith('setup-')) return handleSetup(action, payload);
  if (screen === 'setup' && !['state', 'appearance'].includes(action)) throw new Error('Finish provider setup before opening chats.');
  switch (action) {
    case 'state': return publicState();
    case 'appearance':
      await saveAppearance(userData, payload.mode);
      nativeTheme.themeSource = payload.mode;
      publish();
      return publicState();
    case 'new':
      if (!liveCheck && !setup.confirmed.includes(payload.provider)) throw new Error('Add this provider in Settings first.');
      return openProvider(payload.provider);
    case 'resume': {
      const record = await archive.get(payload.id);
      if (!setup.confirmed.includes(record.provider)) throw new Error('Sign in to this provider in Settings first.');
      return openProvider(record.provider, record.id);
    }
    case 'screen':
      if (!['home', 'provider', 'archive', 'privacy'].includes(payload.screen)) throw new Error('Invalid screen.');
      if (screen !== payload.screen) {
        closeAuth();
        if (current && current.panel !== 'inline') closePanel(current);
      }
      screen = payload.screen; setVisible(); publish(); return publicState();
    case 'provider-sign-out': {
      if (screen !== 'privacy' || auth) throw new Error('Open provider settings first.');
      const provider = providerFor(payload.provider);
      if (current?.record.provider === provider.id) await closeView();
      const ses = getSession(provider);
      await ses.clearStorageData();
      await ses.clearAuthCache();
      await ses.cookies.flushStore();
      await updateSetup({ ...setup, confirmed: setup.confirmed.filter(id => id !== provider.id) });
      publish();
      return publicState();
    }
    case 'read': {
      await flushCurrent();
      const record = await archive.get(payload.id);
      historySelection = record.id;
      return record;
    }
    case 'claude-sign-in': {
      if (screen !== 'provider' || current?.record.provider !== 'claude' || current.record.id !== payload.id || current.verified) {
        throw new Error('Open the Claude sign-in screen to use this link.');
      }
      const url = claudeSignInURL(payload.url);
      const contents = current.contents;
      try {
        await contents.loadURL(url, { userAgent: contents.getUserAgent() });
      } catch {
        // Electron navigation errors can contain the entire one-time URL.
        throw new Error('Could not open the link. Check your connection and try a fresh Claude email link.');
      }
      return publicState();
    }
    case 'source': {
      const url = sourceURL(payload.url);
      if (!url) throw new Error('Unsupported source link.');
      await shell.openExternal(url);
      return;
    }
    case 'send': {
      const target = current;
      if (screen !== 'provider' || !target?.verified || target.record.id !== payload.id || target.sending || target.generating
        || (target.baseline.length && !target.contextReady)) throw new Error('Wait for the private chat to be ready.');
      if (typeof payload.text !== 'string' || !payload.text.trim() || payload.text.length > 2_000_000) throw new Error('Enter a message under 2 MB.');
      clearTimeout(target.delivery?.timer);
      const delivery = { text: payload.text, start: target.sessionMessages.length };
      const last = delivery.start - 1, failed = target.sessionMessages[last];
      if (target.accountChanged && target.submittedText === payload.text && target.lastSubmittedStart === last
          && failed?.role === 'user' && target.turnKeys?.[last]) {
        delivery.retry = { key:target.turnKeys[last], content:failed.content, index:last };
      }
      target.lastSubmittedStart = delivery.retry?.index ?? delivery.start;
      target.delivery = delivery;
      target.sentAt = Date.now();
      target.sentDocumentVersion = target.documentVersion;
      target.submittedText = payload.text; target.accountChanged = false;
      target.sending = true; target.deliveryIssue = ''; publish();
      try {
        await providerCommand(target, 'send', payload.text);
        delivery.commandDone = true;
      } catch (error) {
        if (target.delivery !== delivery && !target.deliveryIssue) return publicState();
        if (error.message !== 'The private chat didn’t respond.') {
          target.delivery = null;
          target.sending = false;
          target.deliveryIssue ||= error.message;
          publish();
          throw error;
        }
        delivery.commandDone = true;
      }
      if (target.delivery === delivery) {
        if (target.usageLimit && !target.generating) {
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
          }, 12000);
        }
      }
      return publicState();
    }
    case 'widget-control': {
      if (!current?.verified || current.sessionId !== payload.sessionId || screen !== 'provider' ||
          current.panel !== 'inline' || current.resultKey !== payload.key || current.panelVersion !== payload.version ||
          !Number.isSafeInteger(payload.control)) return;
      const target=current;
      target.activatingKey=payload.key;
      try { await providerCommand(target,'widget-control',{key:payload.key,control:payload.control,value:String(payload.value ?? '').slice(0,10000)}); }
      finally { target.activatingKey=null; }
      return;
    }
    case 'control-options': {
      const target = current;
      if (screen !== 'provider' || !target?.verified || target.record.id !== payload.id || target.generating || target.sending
        || !['model', 'effort'].includes(payload.kind)) throw new Error('Controls aren’t available right now.');
      const reply = await providerCommand(target, 'control-options', { kind: payload.kind });
      return { options: sanitizeControlOptions(reply?.options) };
    }
    case 'control-select': {
      const target = current;
      if (screen !== 'provider' || !target?.verified || target.record.id !== payload.id || target.generating || target.sending
        || !['model', 'effort'].includes(payload.kind)) throw new Error('Controls aren’t available right now.');
      const label = typeof payload.label === 'string' ? payload.label.trim().slice(0, 120) : '';
      await providerCommand(target, 'control-select', { kind: payload.kind, label });
      return publicState();
    }
    case 'panel': {
      const target = current;
      if (!target || screen !== 'provider' || target.record.id !== payload.id) throw new Error('This chat is no longer open.');
      const showResult = payload.mode === 'result' || payload.mode === 'inline';
      if (showResult && (!target.verified || !Object.values(target.liveKeys).includes(payload.key))) {
        if (payload.mode === 'inline') return publicState();
        throw new Error('This answer is no longer available live.');
      }
      if (showResult && target.panel === payload.mode && target.resultKey === payload.key) return publicState();
      closePanel(target);
      if (showResult) {
        target.resultStyle ||= await target.contents.insertCSS(resultCSS, { cssOrigin: 'user' });
        try {
          target.resultKey = payload.key;
          await providerCommand(target, 'result', { key: payload.key, inline: payload.mode === 'inline' });
          if (!target.verified) throw new Error('Private mode could not be verified.');
          target.panel = payload.mode;
        } catch (error) {
          closePanel(target);
          // Generated previews can replace their placeholder between snapshot
          // and mount. Re-read the current document and let its new key mount.
          if (payload.mode === 'inline' && error.message === 'This live answer is no longer available.' && current === target) {
            target.liveKeys = Object.fromEntries(Object.entries(target.liveKeys).filter(([,key]) => key !== payload.key));
            target.contents.send('provider:check');
          } else throw error;
        }
      } else if (payload.mode === 'recovery' && (!target.verified || !target.composerReady)) {
        if (target.resultStyle) await target.contents.removeInsertedCSS(target.resultStyle);
        target.resultStyle = null;
        target.panel = 'recovery';
      }
      setVisible(); publish(); return publicState();
    }
    case 'check': current?.contents.send('provider:check'); return publicState();
    case 'reload':
      if (current) { await flushCurrent(); current.verified = false; current.loading = true; current.contents.reload(); publish(); }
      return publicState();
    case 'prepare':
      if (!current?.verified || !current.prefix) throw new Error('Turn on private mode before adding your saved messages to the draft.');
      if (current.contextReady) throw new Error('Your saved messages are already in the draft.');
      current.contextReady = true; publish();
      return publicState();
    case 'rename': {
      await flushCurrent();
      const record = current?.record.id === payload.id ? structuredClone(current.record) : await archive.get(payload.id);
      const title = String(payload.title || '').trim().slice(0, 160);
      if (!title) throw new Error('Please enter a conversation title.');
      record.title = title;
      if (current?.record.id === record.id) current.record.title = title;
      updateSavedRecord(await archive.save(record)); return publicState();
    }
    case 'delete': {
      const record = await archive.get(payload.id);
      const answer = await dialog.showMessageBox(win, { type: 'question', buttons: ['Keep conversation', 'Delete local copy'], defaultId: 0, cancelId: 0,
        message: 'Delete this saved chat?', detail: `This deletes “${record.title}” from this computer. ${providerFor(record.provider).name} may still have a copy.` });
      if (answer.response !== 1) return publicState();
      if (current?.record.id === record.id) { await closeView(); screen = 'home'; }
      await archive.remove(record.id);
      records=records.filter(item=>item.id!==record.id); publish(); setVisible(); return publicState();
    }
    case 'export': {
      await flushCurrent();
      const record = await archive.get(payload.id);
      const filename = `${record.title.replace(/[^\p{L}\p{N} -]/gu, '').slice(0, 60) || 'conversation'}.md`;
      let defaultPath = filename;
      if (developmentRoot) {
        const exportRoot = path.join(developmentRoot, 'exports');
        mkdirSync(exportRoot, { recursive: true, mode: 0o700 });
        defaultPath = path.join(exportRoot, filename);
      }
      const answer = await dialog.showSaveDialog(win, { title: 'Export local transcript', defaultPath, filters: [{ name: 'Markdown transcript', extensions: ['md'] }] });
      if (!answer.canceled && answer.filePath) { await writeFile(answer.filePath, markdown(record), { mode: 0o600 }); notify('Transcript exported.'); }
      return publicState();
    }
    case 'folder': await shell.openPath(archive.directory); return publicState();
    case 'policy': await shell.openExternal(providerFor(payload.provider).policy); return publicState();
    default: throw new Error('Unknown action.');
  }
}
ipcMain.handle('app:action', (event, action, payload) => {
  if (!isLocalSender(event)) throw new Error('Untrusted request.');
  const operation = actions.then(() => dispatch(action, payload));
  actions = operation.catch(() => {});
  return operation;
});

// Match --bg in the shell while Chromium paints its first frame.
function windowBackground() {
  return nativeTheme.shouldUseDarkColors ? '#1c1e22' : '#faf9f6';
}

async function createWindow() {
  win = new BaseWindow({ width: 1320, height: 900, minWidth: 980, minHeight: 660, title: 'Just Chat',
    ...checkWindowOptions,
    icon: appIcon,
    backgroundColor: windowBackground(),
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 15, y: 18 } } : {}),
  });
  if (hiddenCheck) {
    for (const event of ['show', 'focus']) win.on(event, () => { throw new Error('Background check raised its window.'); });
  }
  shellView = new WebContentsView({ webPreferences: {
    backgroundThrottling: !(hiddenCheck || reviewCheck), webviewTag: true, offscreen: hiddenCheck && (smoke || privateCheck || liveCheck),
    preload: path.join(sourceRoot, 'desktop/preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
  } });
  shellContents = shellView.webContents;
  shellContents.on('will-attach-webview', (event, prefs, params) => {
    const request = guestRequest;
    if (!request || request.attaching || shellContents.getURL() !== localPage ||
        params.src !== request.src || params.partition !== request.partition) {
      event.preventDefault(); return;
    }
    request.attaching = true;
    Object.assign(prefs, {
      preload: path.join(sourceRoot, '.generated/provider-preload.cjs'),
      additionalArguments: ['--just-chat-provider=' + request.provider.id],
      nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
      contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false,
      allowRunningInsecureContent: false, backgroundThrottling: false, navigateOnDragDrop: false,
    });
  });
  shellContents.on('did-attach-webview', (_event, contents) => {
    const request = guestRequest;
    if (!request?.attaching || contents.session !== request.ses) { contents.close(); return; }
    // Let the guest finish its initial blank navigation before loading the provider.
    contents.once('did-finish-load', () => {
      if (guestRequest !== request) return;
      guestRequest = null;
      request.finish(contents);
    });
  });
  shellView.setBackgroundColor(windowBackground());
  win.contentView.addChildView(shellView);
  function layoutShell() {
    const [width, height] = win.getContentSize();
    shellView.setBounds({ x: 0, y: 0, width, height });
    setVisible();
  }
  layoutShell();
  win.on('resize', layoutShell);
  win.on('closed', () => {
    current = null; auth = null;
    // BaseWindow does not own the lifetimes of its child WebContents.
    for (const contents of webContents.getAllWebContents()) {
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
    }
  });
  history = createHistory(win, shellContents, sourceRoot, () => ({
    records: records.map(({ id, provider, title, updatedAt, preview }) => ({ id, title, updatedAt, preview, providerName: providerFor(provider).name })),
    selected: screen === 'archive' ? historySelection : screen === 'provider' ? current?.record.id : null,
  }), id => shellContents.send('app:history-select', id), () => shell.openPath(archive.directory));
  shellContents.on('before-input-event', handleShellShortcut);
  shellContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  shellContents.on('will-navigate', event => event.preventDefault());
  win.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    flushCurrent().then(() => app.quit()).catch(error => { quitting = false; fail(error); });
  });
  await shellContents.loadFile(path.join(sourceRoot, 'renderer/index.html'));
  publish();
}

app.whenReady().then(async () => {
  if (!app.isPackaged && !hiddenCheck && process.platform === 'darwin') app.dock.setIcon(appIcon);
  setup = await readSetup(userData);
  screen = liveCheck || setup.step === 'complete' ? 'home' : 'setup';
  nativeTheme.themeSource = await readAppearance(userData);
  nativeTheme.on('updated', () => {
    if (win && !win.isDestroyed()) { win.setBackgroundColor(windowBackground()); shellView?.setBackgroundColor(windowBackground()); }
    auth?.view.setBackgroundColor(windowBackground());
  });
  await archive.init(); await refresh();
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Just Chat', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [
      { label: 'New conversation', accelerator: 'CmdOrCtrl+N', click: () => shellShortcut('new') },
      { label: 'Search history', accelerator: 'CmdOrCtrl+K', click: () => shellShortcut('search') },
      { role: 'togglefullscreen' },
    ] },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'front' }] },
  ]));
  await createWindow();
  if (process.argv.includes('--check-package')) {
    const selector = screen === 'setup' ? '[data-action^="setup-"]' : '.launcher';
    const loaded = await shellContents.executeJavaScript(`new Promise(resolve => {
      const deadline = Date.now() + 5000;
      function check() {
        if (document.querySelector(${JSON.stringify(selector)})) resolve(true);
        else if (Date.now() >= deadline) resolve(false);
        else setTimeout(check, 50);
      }
      check();
    })`);
    const count = await shellContents.executeJavaScript('document.querySelectorAll("[data-action=new][data-provider]").length');
    const ready = loaded && (screen === 'setup' || count === setup.confirmed.length);
    if (!ready || !existsSync(path.join(sourceRoot, '.generated/provider-preload.cjs'))) throw new Error('Packaged app assets did not load.');
    console.log(JSON.stringify({
      packaged: app.isPackaged,
      providerChoices: count,
      archivePath: archive.directory,
      userData: app.getPath('userData'),
      sessionData: app.getPath('sessionData'),
      logs: app.getPath('logs'),
      crashDumps: app.getPath('crashDumps'),
    }));
    console.log('JUST_CHAT_PACKAGE_OK'); quitting = true; app.quit();
  } else if (smoke) {
    try {
      const { runSmoke } = await import('../test/electron-smoke.js');
      await runSmoke({ win, hiddenCheck, shellContents, shellView, archive, dispatch, state: publicState, current: () => current, authView: () => auth?.view, historyView: () => history.view(), developmentRoot, refresh });
      console.log('JUST_CHAT_SMOKE_OK'); quitting = true; app.quit();
    } catch (error) { console.error(error); quitting = true; app.exit(1); }
  } else if (privateCheck) {
    try {
      const { verifyPrivateSessions } = await import('../test/private-providers.js');
      if (reviewCheck) {win.setIgnoreMouseEvents(true); win.showInactive();}
      if (visualCheck) win.showInactive();
      const reveal=reviewCheck ? ()=>{
        win.setIgnoreMouseEvents(false); win.setFocusable(true); win.setOpacity(1); win.showInactive();
      } : null;
      const passed = await verifyPrivateSessions({ dispatch, state: publicState, current: () => current, developmentRoot, shellContents, reveal });
      await flushCurrent();
      quitting = true; app.exit(passed ? 0 : 1);
    } catch (error) { console.error(error.message); quitting = true; app.exit(1); }
  } else if (liveCheck) {
    try {
      const { runLiveCheck } = await import('../test/electron-smoke.js');
      await runLiveCheck({ win, dispatch, current: () => current, state: publicState, developmentRoot });
      console.log('JUST_CHAT_LIVE_CHECK_COMPLETE'); quitting = true; app.quit();
    } catch (error) { console.error(error); quitting = true; app.exit(1); }
  }
}).catch(error => { console.error(error.message); app.exit(1); });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (quitting) return;
  event.preventDefault(); quitting = true;
  flushCurrent().then(() => app.quit()).catch(error => { quitting = false; fail(error); });
});
