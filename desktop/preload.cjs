const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('justChat', {
  invoke: (action, payload) => ipcRenderer.invoke('app:action', action, payload),
  subscribe: callback => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('app:state', listener);
    return () => ipcRenderer.removeListener('app:state', listener);
  },
});
