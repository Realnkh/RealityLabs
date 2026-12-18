const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld(
  'transpaency',
  Object.freeze({
    listCaptureSources: () => ipcRenderer.invoke('capture:list-sources'),
    selectCaptureSource: (sourceId) =>
      ipcRenderer.invoke('capture:select-source', sourceId),
    evaluateFrame: (payload) =>
      ipcRenderer.invoke('analysis:evaluate-frame', payload),
    inspectFile: () => ipcRenderer.invoke('inspect:open-file'),
    reviewClaim: (input) => ipcRenderer.invoke('analysis:review-claim', input),
    setOverlayMode: (mode) => ipcRenderer.invoke('overlay:set-mode', mode),
    openLab: () => ipcRenderer.invoke('overlay:open-lab'),
    minimize: () => ipcRenderer.invoke('overlay:minimize'),
    close: () => ipcRenderer.invoke('overlay:close'),
  })
);

