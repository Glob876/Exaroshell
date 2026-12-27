const { contextBridge, ipcRenderer } = require('electron');

function invoke(channel) {
  return (...args) => ipcRenderer.invoke(channel, ...args);
}

contextBridge.exposeInMainWorld('desktop', {
  auth: invoke('auth:state'),
  connect: invoke('auth:connect'),
  disconnect: invoke('auth:disconnect'),
  api: invoke('api'),
  modrinth: invoke('modrinth'),
  install: invoke('install'),
  stream: invoke('stream'),
  external: invoke('external'),
  copy: invoke('clipboard'),
  upload: invoke('file:upload'),
  download: invoke('file:download'),
  onStream: callback => {
    ipcRenderer.on('stream:event', (_event, message) => {
      try { callback(message); } catch { /* renderer handles stream errors in the UI */ }
    });
  },
});
