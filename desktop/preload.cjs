const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('justChat', {
  invoke: (action, payload) => ipcRenderer.invoke('app:action', action, payload),
  subscribe: callback => subscribe('app:state', callback),
  platform: process.platform,
  onMountProvider: callback => subscribe('app:mount-provider', callback),
  onUnmountProvider: callback => subscribe('app:unmount-provider', callback),
  onWidgetLayout: callback => subscribe('app:widget-layout', callback),
  onParkProvider: callback => subscribe('app:park-provider', callback),
  onShortcut: callback => subscribe('app:shortcut', callback),
  toggleHistory: (open, anchor) => ipcRenderer.send('app:history-toggle', open, anchor),
  onHistoryVisibility: callback => subscribe('app:history-visibility', callback),
  onHistorySelect: callback => subscribe('app:history-select', callback),
  onHistoryRecords: callback => subscribe('app:history-records', callback),
  onHistoryPanel: callback => subscribe('app:history-panel', callback),
  historyAction: (name, id) => ipcRenderer.send('app:history-action', name, id),
  setProviderBounds: (id, bounds) => ipcRenderer.send('app:provider-bounds', id, bounds),
  focusProvider: () => ipcRenderer.send('app:focus-provider'),
});
