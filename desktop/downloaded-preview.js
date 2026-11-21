import { WebContentsView, session } from 'electron';
import { randomUUID } from 'node:crypto';

const policy = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'";
const documents = new Map();
let previewSession;

function isolatedSession() {
  if (previewSession) return previewSession;
  const isolated = session.fromPartition('just-chat-generated-html', { cache: false });
  isolated.protocol.handle('https', request => {
    const document = documents.get(request.url);
    return document ? new Response(document.body, {
      headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': policy },
    }) : new Response(null, { status: 404 });
  });
  isolated.webRequest.onBeforeRequest((details, reply) => {
    const owner = documents.get(details.url)?.owner;
    const embedded = /^(?:data:|blob:)/i.test(details.url) && details.resourceType !== 'mainFrame';
    reply({ cancel: !embedded && (!owner || owner !== details.webContentsId || details.resourceType !== 'mainFrame') });
  });
  isolated.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.on('will-download', event => event.preventDefault());
  previewSession = isolated;
  return isolated;
}

export function createDownloadedPreview(win, body) {
  const id = randomUUID();
  const url = 'https://just-chat-preview.invalid/' + id;
  const view = new WebContentsView({ webPreferences: {
    session: isolatedSession(), nodeIntegration: false, contextIsolation: true, sandbox: true,
    webSecurity: true, webviewTag: false, navigateOnDragDrop: false,
  } });
  const contents = view.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-frame-navigate', event => event.preventDefault());
  view.setVisible(false);
  win.contentView.addChildView(view);
  documents.set(url, { owner: contents.id, body });
  const ready = contents.loadURL(url).finally(() => documents.delete(url));
  return { id, view, ready, close() {
    documents.delete(url);
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
    if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
  } };
}
