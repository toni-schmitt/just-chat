import { app, BrowserWindow, WebContentsView, ipcMain, session, shell, dialog, Menu, nativeTheme } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Archive, newConversation, mergeSnapshot, mergeSessionMessages, resumePrefix, markdown, validateMessages } from './archive.js';
import { PROVIDERS, providerFor, isProviderURL, isAuthURL, claudeSignInURL } from './providers.js';
import { requestDecision } from './network-policy.js';
import { installedStoragePaths, projectStoragePaths } from './storage.js';
import { readAppearance, saveAppearance } from './appearance.js';

import { createHistory } from './history.js';
import { hasAccountControl, readSetup, saveSetup } from './setup.js';

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appIcon = path.join(sourceRoot, 'assets', 'icon.png');
const developmentRoot = app.isPackaged ? null
  : path.resolve(process.env.JUST_CHAT_PROJECT_DIR || path.join(sourceRoot, '.local'));
const smoke = process.argv.includes('--smoke-test') && !app.isPackaged;
const liveCheck = process.argv.includes('--live-check') && !app.isPackaged;
const { userData, chats, sessionData, logs, crashDumps } = developmentRoot
  ? projectStoragePaths(developmentRoot, smoke)
  : installedStoragePaths({
    home: app.getPath('home'),
    windowsAppData: process.platform === 'win32' ? app.getPath('appData') : undefined,
  });

for (const directory of [userData, sessionData, logs, crashDumps]) mkdirSync(directory, { recursive: true, mode: 0o700 });
app.setName('Just Chat');
app.setPath('userData', userData);
app.setPath('sessionData', sessionData);
app.setPath('crashDumps', crashDumps);
app.setAppLogsPath(logs);
app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('disable-background-networking');
if (!smoke && !liveCheck && !app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

const archive = new Archive(chats);
let win;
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
  return {
    providers: Object.values(PROVIDERS), records, screen, notice, error: lastError,
    archivePath: archive.directory,
    appearance: nativeTheme.themeSource, setup,
    auth: auth ? { id: auth.id, provider: auth.provider, loading: auth.loading, error: auth.error,
      host: URL.parse(auth.view.webContents.getURL())?.hostname || '' } : null,
    current: current ? {
      id: current.record.id, provider: current.record.provider, title: current.record.title,
      verified: current.verified, evidence: current.evidence, loading: current.loading,
      savedAt: current.savedAt, count: current.record.messages.length,
      resumed: current.baseline.length > 0, contextReady: current.contextReady,
      needsContext: current.baseline.length > 0 && !current.contextReady,
    } : null,
  };
}
function publish() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('app:state', publicState());
    history?.update();
  }
}
async function refresh() { records = await archive.list(); publish(); }
function notify(message) { notice = message; publish(); }
function fail(error) { lastError = error.message || String(error); publish(); }
function visibleTarget() {
  if (auth) return auth;
  if (screen === 'provider') return current;
}
function setVisible() {
  if (!win || win.isDestroyed()) return;
  const target = visibleTarget();
  for (const item of [current, auth]) if (item && item !== target) item.view.setVisible(false);
  if (!target) return;
  const bounds = target.bounds;
  if (!bounds) { target.view.setVisible(false); return; }
  const [width, height] = win.getContentSize();
  const zoom = win.webContents.getZoomFactor();
  const x = Math.max(0, Math.round(bounds.x * zoom));
  const y = Math.max(0, Math.round(bounds.y * zoom));
  const right = Math.min(width, Math.round((bounds.x + bounds.width) * zoom));
  const bottom = Math.min(height, Math.round((bounds.y + bounds.height) * zoom));
  if (right <= x || bottom <= y) {
    target.view.setVisible(false);
    return;
  }
  target.view.setBounds({ x, y, width: right - x, height: bottom - y });
  target.view.setVisible(true);
}

// Native child views sit above the shell DOM, including dialogs and popovers.
ipcMain.on('app:provider-bounds', (event, id, bounds) => {
  const target = visibleTarget();
  if (!isLocalSender(event) || !target || (target.id ?? target.record.id) !== id) return;
  if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) return;
  target.bounds = bounds;
  setVisible();
});
ipcMain.on('app:focus-provider', event => {
  const target = visibleTarget();
  if (isLocalSender(event) && target?.view.getVisible()) target.view.webContents.focus();
});
ipcMain.on('app:history-toggle', (event, open, anchor) => {
  if (!isLocalSender(event) || screen === 'setup' || auth || typeof open !== 'boolean' || !Number.isFinite(anchor)) return;
  void history.setOpen(open, { anchor, restoreFocus: !open });
});
ipcMain.on('app:history-action', (event, name, id) => history?.action(event, name, id));

function shellShortcut(command) {
  if (!win || win.isDestroyed()) return;
  win.webContents.focus();
  win.webContents.send('app:shortcut', command);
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
  return event.sender === win?.webContents && event.senderFrame === win?.webContents.mainFrame && event.senderFrame?.url === localPage;
}
function isCurrentSender(event) {
  return current && event.sender === current.view.webContents && event.senderFrame === event.sender.mainFrame
    && isProviderURL(providerFor(current.record.provider), event.senderFrame.url);
}

function getSession(provider) {
  const partition = `persist:just-chat-${provider.id}`;
  const ses = session.fromPartition(partition, { cache: false });
  if (!configuredSessions.has(partition)) {
    configuredSessions.add(partition);
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on('will-download', (event) => { event.preventDefault(); notify('Downloads are disabled in the provider view. Use Export for your local transcript.'); });
    ses.webRequest.onBeforeRequest({ urls: provider.hosts.map(host => `https://${host}/*`) }, (details, callback) => {
      const verified = Boolean(current?.record.provider === provider.id && current.verified
        && (!current.baseline.length || current.contextReady) && details.webContentsId === current.view.webContents.id);
      const signingIn = (auth && details.webContentsId === auth.view.webContents.id)
        || authPopups.has(details.webContentsId);
      const result = requestDecision(provider, details, verified, { signingIn });
      callback({ cancel: result.cancel });
      if (result.reason && !auth && screen === 'provider' && details.webContentsId === current?.view.webContents.id) notify(result.reason);
    });
  }
  return ses;
}

async function flushCurrent() {
  const target = current;
  if (!target) return;
  if (!target.view.webContents.isDestroyed() && !target.loading) {
    await new Promise(resolve => {
      const timer = setTimeout(done, 1200);
      function done() { clearTimeout(timer); ipcMain.removeListener('provider:flushed', listener); resolve(); }
      function listener(event) { if (event.sender === target.view.webContents) done(); }
      ipcMain.on('provider:flushed', listener);
      target.view.webContents.send('provider:flush');
    });
  }
  await target.pending;
  if (target.saveError) throw new Error(`Your latest text could not be saved: ${target.saveError}. Free disk space and try again before closing.`);
}

async function closeView() {
  await flushCurrent();
  if (current) {
    const old = current;
    current = null;
    win.contentView.removeChildView(old.view);
    if (!old.view.webContents.isDestroyed()) old.view.webContents.close();
  }
}

async function providerSession(provider) {
  const ses = getSession(provider);
  if (smoke) {
    const { fixture } = await import('../test/electron-smoke.js');
    if (!fixtureSessions.has(provider.id)) {
      fixtureSessions.add(provider.id);
      // A test-only protocol handler prevents every provider network request.
      ses.protocol.handle('https', () => new Response(fixture(provider.id, auth?.provider === provider.id), { headers: { 'content-type': 'text/html' } }));
    }
  }
  return ses;
}
function configureNavigation(contents, provider, ses, popupPreferences = {}) {
  contents.setWindowOpenHandler(({ url }) => {
    const providerAuth = isProviderURL(provider, url) && /^\/(?:login|logout|signup|signin|auth|oauth|api\/auth)(?:\/|$)/i.test(new URL(url).pathname);
    if (isAuthURL(url) || providerAuth) {
      return { action: 'allow', overrideBrowserWindowOptions: {
        parent: win, width: 660, height: 760, autoHideMenuBar: true,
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

async function openProvider(providerId, existingId) {
  const provider = providerFor(providerId);
  await flushCurrent();
  const record = existingId ? await archive.get(existingId) : newConversation(providerId);
  if (record.provider !== providerId) throw new Error('Conversation provider mismatch.');
  await closeView();
  const ses = await providerSession(provider);
  const view = new WebContentsView({ webPreferences: {
    preload: path.join(sourceRoot, '.generated/provider-preload.cjs'),
    session: ses, nodeIntegration: false, contextIsolation: true, sandbox: true,
    webSecurity: true, spellcheck: true, navigateOnDragDrop: false,
    additionalArguments: [`--just-chat-provider=${provider.id}`],
  } });
  current = {
    view, record, baseline: structuredClone(record.messages), verified: false,
    evidence: 'Waiting for the provider', loading: true, savedAt: null,
    pending: Promise.resolve(), contextReady: false, sessionMessages: [], prefix: existingId ? resumePrefix(record) : '',
  };
  const target = current;
  screen = 'provider'; notice = ''; lastError = '';
  win.contentView.addChildView(view);
  setVisible(); publish();
  view.webContents.on('before-input-event', (event, input) => handleShellShortcut(event, input, true));
  view.webContents.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type === 'mouseDown') void history.setOpen(false);
  });
  configureNavigation(view.webContents, provider, ses, {
    preload: path.join(sourceRoot, '.generated/provider-preload.cjs'), additionalArguments: [`--just-chat-provider=${provider.id}`],
  });
  view.webContents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => {
    if (current !== target || !isMainFrame) return;
    target.verified = false; target.evidence = 'Checking native private mode'; publish();
  });
  view.webContents.on('did-navigate-in-page', () => {
    if (current !== target) return;
    const pathname = new URL(view.webContents.getURL()).pathname;
    const nativeKey = pathname.match(/\/(?:chat|c)\/([a-z0-9-]{16,})/i)?.[1] || 'new';
    if (target.nativeKey && target.nativeKey !== 'new' && target.nativeKey !== nativeKey) {
      // A new conversation in the official UI must not overwrite its predecessor.
      target.record = newConversation(provider.id);
      target.baseline = []; target.sessionMessages = []; target.prefix = ''; target.contextReady = false; target.savedAt = null;
    }
    target.nativeKey = nativeKey;
    view.webContents.send('provider:check');
    publish();
  });
  view.webContents.on('did-finish-load', () => {
    if (current !== target) return;
    target.loading = false;
    target.view.webContents.send('provider:check');
    publish();
  });
  view.webContents.on('render-process-gone', () => {
    if (current !== target) return;
    target.verified = false; target.loading = false;
    fail(new Error('The provider view stopped. Your saved transcript is safe. Start a new private session to continue.'));
  });
  view.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (current !== target || code === -3 || !isMainFrame) return;
    target.loading = false; target.verified = false;
    fail(new Error(`Could not load ${provider.name}: ${description}. Check your connection or reload the provider.`));
  });
  view.setBackgroundColor(windowBackground());
  // Match a standard browser UA without weakening web security or certificates.
  const ua = providerUserAgent(view.webContents);
  void view.webContents.loadURL(provider.url, { userAgent: ua }).catch(error => { if (current === target && error.code !== 'ERR_ABORTED') fail(error); });
  return publicState();
}

ipcMain.on('provider:state', (event, value) => {
  if (!isCurrentSender(event) || !value || typeof value.verified !== 'boolean') return;
  current.verified = value.verified;
  current.evidence = String(value.evidence).slice(0, 240);
  publish();
});
ipcMain.on('provider:blocked', (event, value) => { if (isCurrentSender(event)) notify(String(value).slice(0, 400)); });
ipcMain.on('provider:filled', (event, value) => {
  if (!isCurrentSender(event)) return;
  if (value?.ok) {
    current.contextReady = true;
    notify('Saved context is in the provider’s composer. Add your next message and send it when ready.');
  } else fail(new Error(value?.error || 'Could not prepare saved context.'));
  publish();
});
ipcMain.on('provider:snapshot', (event, value) => {
  if (!isCurrentSender(event) || !current.verified) return;
  const target = current;
  try {
    const messages = validateMessages(value);
    if (!messages.length) return;
    if (target.baseline.length && !target.contextReady) {
      notify('This session has not received the archived context yet. Use Prepare saved context before continuing.');
      return;
    }
    target.sessionMessages = mergeSessionMessages(target.sessionMessages, mergeSnapshot([], messages, target.prefix));
    target.record.messages = mergeSnapshot(target.baseline, target.sessionMessages);
    if (target.record.title === 'New conversation') {
      target.record.title = (target.record.messages.find(m => m.role === 'user')?.content || 'Conversation').replace(/\s+/g, ' ').slice(0, 64);
    }
    target.record.updatedAt = new Date().toISOString();
    target.pending = archive.save(target.record).then(async record => {
      target.saveError = null;
      target.savedAt = record.updatedAt;
      await refresh();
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
  if (screen !== 'setup' && screen !== 'providers') throw new Error('Open Providers first.');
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
      if (!confirmed || url !== contents.getURL()) throw new Error(`Finish signing in to ${provider.name}, then open your profile menu so Just Chat can see your account or sign-out control. Try confirming again.`);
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
      if (!['home', 'provider', 'archive', 'privacy', 'providers'].includes(payload.screen)) throw new Error('Invalid screen.');
      if (screen !== payload.screen) {
        closeAuth();
        if (current) current.bounds = null;
      }
      screen = payload.screen; setVisible(); publish(); return publicState();
    case 'provider-sign-out': {
      if (screen !== 'providers' || auth) throw new Error('Open provider settings first.');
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
      const contents = current.view.webContents;
      try {
        await contents.loadURL(url, { userAgent: contents.getUserAgent() });
      } catch {
        // Electron navigation errors can contain the entire one-time URL.
        throw new Error('Could not open the link. Check your connection and try a fresh Claude email link.');
      }
      return publicState();
    }
    case 'check': current?.view.webContents.send('provider:check'); return publicState();
    case 'reload':
      if (current) { await flushCurrent(); current.verified = false; current.loading = true; current.view.webContents.reload(); publish(); }
      return publicState();
    case 'prepare':
      if (!current?.verified || !current.prefix) throw new Error('Enable native private mode before preparing saved context.');
      if (current.contextReady) throw new Error('Saved context is already prepared.');
      current.view.webContents.send('provider:fill', current.prefix);
      return publicState();
    case 'rename': {
      await flushCurrent();
      const record = current?.record.id === payload.id ? structuredClone(current.record) : await archive.get(payload.id);
      const title = String(payload.title || '').trim().slice(0, 160);
      if (!title) throw new Error('Please enter a conversation title.');
      record.title = title;
      if (current?.record.id === record.id) current.record.title = title;
      await archive.save(record); await refresh(); return publicState();
    }
    case 'delete': {
      const record = await archive.get(payload.id);
      const answer = await dialog.showMessageBox(win, { type: 'question', buttons: ['Keep conversation', 'Delete local copy'], defaultId: 0, cancelId: 0,
        message: 'Delete this local conversation?', detail: `“${record.title}” will be removed from this computer. This does not change any provider retention.` });
      if (answer.response !== 1) return publicState();
      if (current?.record.id === record.id) { await closeView(); screen = 'home'; }
      await archive.remove(record.id); await refresh(); setVisible(); return publicState();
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
  win = new BrowserWindow({ width: 1320, height: 900, minWidth: 980, minHeight: 660, title: 'Just Chat',
    icon: appIcon,
    backgroundColor: windowBackground(),
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 15, y: 18 } } : {}),
    webPreferences: { preload: path.join(sourceRoot, 'desktop/preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true },
  });
  history = createHistory(win, sourceRoot, () => ({
    records: records.map(({ id, provider, title, updatedAt, preview }) => ({ id, title, updatedAt, preview, providerName: providerFor(provider).name })),
    selected: screen === 'archive' ? historySelection : screen === 'provider' ? current?.record.id : null,
  }), id => win.webContents.send('app:history-select', id), () => shell.openPath(archive.directory));
  win.webContents.on('before-input-event', handleShellShortcut);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.on('resize', setVisible);
  win.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    flushCurrent().then(() => app.quit()).catch(error => { quitting = false; fail(error); });
  });
  await win.loadFile(path.join(sourceRoot, 'renderer/index.html'));
  publish();
}

app.whenReady().then(async () => {
  if (!app.isPackaged && process.platform === 'darwin') app.dock.setIcon(appIcon);
  setup = await readSetup(userData);
  screen = liveCheck || setup.step === 'complete' ? 'home' : 'setup';
  nativeTheme.themeSource = await readAppearance(userData);
  nativeTheme.on('updated', () => {
    if (win && !win.isDestroyed()) win.setBackgroundColor(windowBackground());
    current?.view.setBackgroundColor(windowBackground());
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
    await win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const count = await win.webContents.executeJavaScript('document.querySelectorAll("[data-action=new][data-provider]").length');
    const ready = screen === 'setup'
      ? await win.webContents.executeJavaScript(`Boolean(document.querySelector('[data-action^="setup-"]'))`)
      : count === setup.confirmed.length;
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
      await runSmoke({ win, archive, dispatch, state: publicState, current: () => current, authView: () => auth?.view, historyView: () => history.view(), developmentRoot, refresh });
      console.log('JUST_CHAT_SMOKE_OK'); quitting = true; app.quit();
    } catch (error) { console.error(error); quitting = true; app.exit(1); }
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
