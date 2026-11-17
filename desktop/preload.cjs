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
  onShortcut: callback => subscribe('app:shortcut', callback),
  setProviderBounds: (id, bounds) => ipcRenderer.send('app:provider-bounds', id, bounds),
  focusProvider: () => ipcRenderer.send('app:focus-provider'),
});
