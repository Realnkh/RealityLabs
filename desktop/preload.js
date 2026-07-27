const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld(
  'realityLens',
  Object.freeze({
    listCaptureSources: () => ipcRenderer.invoke('capture:list-sources'),
    selectCaptureSource: (sourceId) =>
      ipcRenderer.invoke('capture:select-source', sourceId),
    evaluateFrame: (payload) =>
      ipcRenderer.invoke('analysis:evaluate-frame', payload),
    setOverlayMode: (mode) => ipcRenderer.invoke('overlay:set-mode', mode),
    minimize: () => ipcRenderer.invoke('overlay:minimize'),
    close: () => ipcRenderer.invoke('overlay:close'),
  })
);

