import { randomUUID } from 'node:crypto';
import { session, WebContentsView, type BaseWindow, type Session } from 'electron';
import { type Bounds } from '../shared/models.ts';

const policy =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'";

interface PreviewDocument {
  readonly owner: number;
  readonly body: Buffer;
}

const documents = new Map<string, PreviewDocument>();
let previewSession: Session | undefined;

function isolatedSession(): Session {
  if (previewSession) return previewSession;
  const isolated = session.fromPartition('just-chat-generated-html', { cache: false });
  isolated.protocol.handle('https', request => {
    const doc = documents.get(request.url);
    return doc
      ? new Response(new Uint8Array(doc.body), {
          headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': policy },
        })
      : new Response(null, { status: 404 });
  });
  isolated.webRequest.onBeforeRequest((details, reply) => {
    const owner = documents.get(details.url)?.owner;
    const embedded = /^(?:data:|blob:)/i.test(details.url) && details.resourceType !== 'mainFrame';
    reply({
      cancel:
        !embedded &&
        (!owner || owner !== details.webContentsId || details.resourceType !== 'mainFrame'),
    });
  });
  isolated.setPermissionRequestHandler((_contents, _permission, reply) => {
    reply(false);
  });
  isolated.setPermissionCheckHandler(() => false);
  isolated.on('will-download', event => {
    event.preventDefault();
  });
  previewSession = isolated;
  return isolated;
}

export interface DownloadedPreview {
  readonly id: string;
  readonly view: WebContentsView;
  readonly ready: Promise<void>;
  bounds: Bounds | null;
  close(): void;
}

export function createDownloadedPreview(
  win: BaseWindow,
  body: Buffer,
  offscreen: boolean,
): DownloadedPreview {
  const id = randomUUID();
  const url = `https://just-chat-preview.invalid/${id}`;
  const view = new WebContentsView({
    webPreferences: {
      session: isolatedSession(),
      // The hidden test window needs a compositor for trusted pointer input.
      offscreen,
      backgroundThrottling: !offscreen,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      navigateOnDragDrop: false,
    },
  });
  const contents = view.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-frame-navigate', event => {
    event.preventDefault();
  });
  view.setVisible(false);
  win.contentView.addChildView(view);
  documents.set(url, { owner: contents.id, body });
  const ready = contents.loadURL(url).finally(() => {
    documents.delete(url);
  });
  return {
    id,
    view,
    ready,
    bounds: null,
    close() {
      documents.delete(url);
      if (!win.isDestroyed()) win.contentView.removeChildView(view);
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
    },
  };
}
