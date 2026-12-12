import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebContentsView, type BaseWindow, type IpcMainEvent, type WebContents } from 'electron';
import { type ConversationId } from '../shared/ids.ts';
import {
  historyActionArgsSchema,
  IPC_CHANNELS,
  type HistoryRecordsPayload,
} from '../shared/ipc.ts';
import { type RecordSummary } from '../shared/models.ts';
import { providerFor } from '../shared/providers.ts';
import { type Archive } from './archive.ts';
import { createHistorySearch } from './history-search.ts';

interface HistoryOpenOptions {
  readonly anchor?: number;
  readonly restoreFocus?: boolean;
}

export interface HistoryController {
  setOpen(visible: boolean, options?: HistoryOpenOptions): Promise<void>;
  action(event: IpcMainEvent, rawName: unknown, rawValue: unknown): void;
  update(): void;
  view(): WebContentsView | null;
}

export function createHistory(
  win: BaseWindow,
  shellContents: WebContents,
  distRoot: string,
  archive: Archive,
  readRecords: () => { records: RecordSummary[]; selected: ConversationId | null },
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

  let query = '';
  let filter = createHistorySearch(archive);
  let pending: AbortController | undefined;
  let searched: RecordSummary[] | undefined;
  let results: RecordSummary[] = [];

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
    const { records, selected } = readRecords();
    if (query && searched !== records) {
      if (pending) return;
      pending = new AbortController();
      const { signal } = pending;
      void filter(query, records, signal).then(matches => {
        if (signal.aborted) return;
        pending = undefined;
        searched = records;
        results = matches;
        update();
      });
      return;
    }
    const payload: HistoryRecordsPayload = {
      query,
      selected,
      total: records.length,
      records: (query ? results : records).map(
        ({ id, provider, title, updatedAt, preview, count }) => ({
          id,
          title,
          updatedAt,
          preview,
          count,
          providerName: providerFor(provider).name,
        }),
      ),
    };
    view.webContents.send(IPC_CHANNELS.appHistoryRecords, payload);
  }

  function resetSearch(value: string): void {
    pending?.abort();
    pending = undefined;
    searched = undefined;
    results = [];
    query = value;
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
      resetSearch('');
      filter = createHistorySearch(archive);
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

  function action(event: IpcMainEvent, rawName: unknown, rawValue: unknown): void {
    if (
      !open ||
      event.sender !== view?.webContents ||
      event.senderFrame !== view.webContents.mainFrame ||
      event.senderFrame.url !== pageURL
    ) {
      return;
    }
    const parsed = historyActionArgsSchema.safeParse([rawName, rawValue]);
    if (!parsed.success) return;
    const [name, value] = parsed.data;
    switch (name) {
      case 'select':
        void setOpen(false, { restoreFocus: true });
        onSelect(value);
        break;
      case 'search':
        resetSearch(value);
        update();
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
    pending?.abort();
    clearTimeout(hideTimer);
    if (view && !view.webContents.isDestroyed()) view.webContents.close();
  });

  return { setOpen, action, update, view: () => view };
}
