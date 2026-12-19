import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC_CHANNELS,
  historyRecordsSchema,
  parseActionResult,
  canFocusWidgetSchema,
  type JustChatBridge,
  type JustChatInvoke,
  type RendererEventPayloads,
  type VoidRendererEventChannel,
} from '../shared/ipc.ts';
import { type Bounds } from '../shared/models.ts';

function subscribe<K extends keyof RendererEventPayloads>(
  channel: K,
  callback: (value: RendererEventPayloads[K]) => void,
): () => void {
  const listener = (_event: IpcRendererEvent, value: RendererEventPayloads[K]): void => {
    callback(value);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

function subscribeVoid(channel: VoidRendererEventChannel, callback: () => void): () => void {
  const listener = (): void => {
    callback();
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const invoke: JustChatInvoke = async (action, ...args) => {
  const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.appAction, action, args[0]);
  return parseActionResult(action, raw);
};

const bridge: JustChatBridge = {
  invoke,
  subscribe: callback => subscribe(IPC_CHANNELS.appState, callback),
  platform: process.platform,
  onMountProvider: callback => subscribe(IPC_CHANNELS.appMountProvider, callback),
  onUnmountProvider: callback => subscribeVoid(IPC_CHANNELS.appUnmountProvider, callback),
  onWidgetLayout: callback => subscribe(IPC_CHANNELS.appWidgetLayout, callback),
  onParkProvider: callback => subscribe(IPC_CHANNELS.appParkProvider, callback),
  onShortcut: callback => subscribe(IPC_CHANNELS.appShortcut, callback),
  toggleHistory: (open: boolean, anchor: number) => {
    ipcRenderer.send(IPC_CHANNELS.appHistoryToggle, open, anchor);
  },
  onHistoryVisibility: callback => subscribe(IPC_CHANNELS.appHistoryVisibility, callback),
  onHistorySelect: callback => subscribe(IPC_CHANNELS.appHistorySelect, callback),
  onHistoryRecords: callback =>
    subscribe(IPC_CHANNELS.appHistoryRecords, value => {
      callback(historyRecordsSchema.parse(value));
    }),
  onHistoryPanel: callback => subscribe(IPC_CHANNELS.appHistoryPanel, callback),
  historyAction: (...args) => {
    ipcRenderer.send(IPC_CHANNELS.appHistoryAction, ...args);
  },
  setProviderBounds: (id: string, bounds: Bounds) => {
    ipcRenderer.send(IPC_CHANNELS.appProviderBounds, id, bounds);
  },
  setWidgetOffsets: (...args) => {
    ipcRenderer.send(IPC_CHANNELS.appWidgetOffsets, ...args);
  },
  focusWidget: (...args) => {
    ipcRenderer.send(IPC_CHANNELS.appFocusWidget, ...args);
  },
  prepareWidgetFocus: async (...args) =>
    canFocusWidgetSchema.parse(
      await ipcRenderer.invoke(IPC_CHANNELS.appPrepareWidgetFocus, ...args),
    ),
  focusProvider: () => {
    ipcRenderer.send(IPC_CHANNELS.appFocusProvider);
  },
};

contextBridge.exposeInMainWorld('justChat', bridge);
