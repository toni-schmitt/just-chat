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
import { type Archive } from './archive.ts';
import { createHistorySearch } from './history-search.ts';

interface HistoryOpenOptions {
  readonly anchor?: number;
  readonly restoreFocus?: boolean;
}

export interface HistoryController {
  warm(): void;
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
  loadRecords: () => Promise<void>,
  onError: (error: unknown) => void,
): HistoryController {
  const pagePath = path.join(distRoot, 'renderer/history.html');
  const pageURL = pathToFileURL(pagePath).href;
  let view: WebContentsView | null = null;
  let loading: Promise<WebContentsView> | undefined;
  let open = false;
  let request = 0;
  let indexed = false;
  let top = 0;

  let query = '';
  let filter = createHistorySearch(archive);
  let pending: AbortController | undefined;
  let searched: RecordSummary[] | undefined;
  let results: RecordSummary[] = [];
  let sent: { records: RecordSummary[]; selected: ConversationId | null } | undefined;

  function update(): void {
    // Publishing during first load would cache rows before the page can receive them.
    if (!open || !view?.getVisible()) return;
    const size = win.getContentSize();
    const width = size[0] ?? 0;
    const height = size[1] ?? 0;
    const y = Math.round(top * shellContents.getZoomFactor());
    view.setBounds({ x: 0, y, width, height: Math.max(1, height - y) });
    if (!indexed) return;
    const { records, selected } = readRecords();
    // Archive changes replace the records array. A chat status update or
    // window resize should leave the visible rows and keyboard focus alone.
    if (sent?.records === records && sent.selected === selected) return;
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
        ({ id, provider, title, updatedAt, opening, preview, count }) => ({
          id,
          title,
          updatedAt,
          preview,
          count,
          opening,
          provider,
        }),
      ),
    };
    view.webContents.send(IPC_CHANNELS.appHistoryRecords, payload);
    sent = { records, selected };
  }

  function resetSearch(value: string): void {
    pending?.abort();
    pending = undefined;
    sent = undefined;
    searched = undefined;
    results = [];
    query = value;
  }

  // Only the empty, sandboxed document is prepared in the background. Opening
  // while it loads joins the same request without hiding the current screen.
  async function createView(): Promise<WebContentsView> {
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
    try {
      await created.webContents.loadFile(pagePath);
      return created;
    } catch (error) {
      if (!created.webContents.isDestroyed()) created.webContents.close();
      view = null;
      throw error;
    }
  }

  function prepare(): Promise<WebContentsView> {
    if (loading) return loading;
    if (view && !view.webContents.isDestroyed()) return Promise.resolve(view);
    loading = createView().finally(() => {
      loading = undefined;
    });
    return loading;
  }

  function warm(): void {
    if (!win.isDestroyed() && !view) void prepare().catch(() => undefined);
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
    const current = ++request;
    top = anchor;
    if (!visible) {
      resetSearch('');
      filter = createHistorySearch(archive);
      if (view?.getVisible() && !view.webContents.isDestroyed()) {
        view.webContents.send(IPC_CHANNELS.appHistoryPanel, false);
        view.setVisible(false);
      }
      shellContents.send(IPC_CHANNELS.appHistoryVisibility, false);
      if (restoreFocus) {
        shellContents.focus();
        shellContents.send(IPC_CHANNELS.appShortcut, 'toolbar');
      }
      return;
    }
    try {
      await Promise.all([
        prepare().then(activeView => {
          if (current !== request || win.isDestroyed()) return;
          win.contentView.addChildView(activeView);
          activeView.webContents.send(IPC_CHANNELS.appHistoryPanel, true);
          activeView.setVisible(true);
          update();
          activeView.webContents.focus();
          shellContents.send(IPC_CHANNELS.appHistoryVisibility, true);
        }),
        loadRecords().then(() => {
          if (current !== request || win.isDestroyed()) return;
          indexed = true;
          update();
        }),
      ]);
    } catch (error) {
      if (current !== request || win.isDestroyed()) return;
      await setOpen(false, { restoreFocus: true });
      onError(error);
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
    if (view && !view.webContents.isDestroyed()) view.webContents.close();
  });

  return { warm, setOpen, action, update, view: () => view };
}
