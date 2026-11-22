import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebContentsView, type BaseWindow, type IpcMainEvent, type WebContents } from 'electron';
import { type ConversationId } from '../shared/ids.ts';
import {
  historyActionArgsSchema,
  IPC_CHANNELS,
  type HistoryRecordsPayload,
} from '../shared/ipc.ts';

interface HistoryOpenOptions {
  readonly anchor?: number;
  readonly restoreFocus?: boolean;
}

export interface HistoryController {
  setOpen(visible: boolean, options?: HistoryOpenOptions): Promise<void>;
  action(event: IpcMainEvent, rawName: unknown, rawId: unknown): void;
  update(): void;
  view(): WebContentsView | null;
}

export function createHistory(
  win: BaseWindow,
  shellContents: WebContents,
  distRoot: string,
  readRecords: () => HistoryRecordsPayload,
  onSelect: (id: ConversationId) => void,
  openFolder: () => Promise<string>,
): HistoryController {
  const pagePath = path.join(distRoot, 'renderer/history.html');
  const pageURL = pathToFileURL(pagePath).href;
  let view: WebContentsView | null = null;
  let ready: Promise<WebContentsView> | null = null;
  let open = false;
  let top = 0;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  function update(): void {
    if (!view || !open) return;
    const size = win.getContentSize();
    const width = size[0] ?? 0;
    const height = size[1] ?? 0;
    const y = Math.round(top * shellContents.getZoomFactor());
    const panelWidth = Math.min(350, width);
    view.setBounds({
      x: width - panelWidth,
      y,
      width: panelWidth,
      height: Math.min(548, Math.max(1, height - y)),
    });
    view.webContents.send(IPC_CHANNELS.appHistoryRecords, readRecords());
  }

  async function setOpen(
    visible: boolean,
    { anchor = top, restoreFocus = false }: HistoryOpenOptions = {},
  ): Promise<void> {
    if (open === visible) {
      if (open && view?.getVisible()) view.webContents.focus();
      return;
    }
    open = visible;
    top = anchor;
    clearTimeout(hideTimer);
    shellContents.send(IPC_CHANNELS.appHistoryVisibility, open);
    if (!visible) {
      if (view) {
        const currentView = view;
        currentView.webContents.send(IPC_CHANNELS.appHistoryPanel, false);
        hideTimer = setTimeout(() => {
          if (!win.isDestroyed()) currentView.setVisible(false);
        }, 180);
      }
      if (restoreFocus) {
        shellContents.focus();
        shellContents.send(IPC_CHANNELS.appShortcut, 'toolbar');
      }
      return;
    }
    if (!view) {
      const created = new WebContentsView({
        webPreferences: {
          preload: path.join(distRoot, 'preload/preload.cjs'),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
        },
      });
      created.setBackgroundColor('#00000000');
      created.setVisible(false);
      created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      created.webContents.on('will-navigate', event => {
        event.preventDefault();
      });
      view = created;
      ready = created.webContents.loadFile(pagePath).then(() => created);
    }
    const activeView = view;
    try {
      await ready;
      if (!open || win.isDestroyed()) return;
      win.contentView.addChildView(activeView);
      update();
      activeView.setVisible(true);
      activeView.webContents.focus();
      activeView.webContents.send(IPC_CHANNELS.appHistoryPanel, true);
    } catch {
      activeView.webContents.close();
      view = null;
      ready = null;
      if (!win.isDestroyed()) await setOpen(false, { restoreFocus: true });
    }
  }

  function action(event: IpcMainEvent, rawName: unknown, rawId: unknown): void {
    if (
      !open ||
      event.sender !== view?.webContents ||
      event.senderFrame !== view.webContents.mainFrame ||
      event.senderFrame.url !== pageURL
    ) {
      return;
    }
    const parsed = historyActionArgsSchema.safeParse([rawName, rawId]);
    if (!parsed.success) return;
    const [name, id] = parsed.data;
    switch (name) {
      case 'select':
        if (id) {
          void setOpen(false, { restoreFocus: true });
          onSelect(id);
        }
        break;
      case 'close':
        void setOpen(false, { restoreFocus: true });
        break;
      case 'folder':
        void openFolder();
        break;
    }
  }

  win.on('resize', update);
  win.on('closed', () => {
    clearTimeout(hideTimer);
    if (view && !view.webContents.isDestroyed()) view.webContents.close();
  });

  return { setOpen, action, update, view: () => view };
}
