const { contextBridge, ipcRenderer } = require('electron');

// The listener receives only the trace payload; the IPC event object never
// reaches page code.
function onTrace(listener) {
  if (typeof listener !== 'function') return () => {};

  const handler = (_event, trace) => listener(trace);
  ipcRenderer.on('lab:trace', handler);
  return () => ipcRenderer.removeListener('lab:trace', handler);
}

contextBridge.exposeInMainWorld(
  'transparencyLab',
  Object.freeze({
    ready: () => ipcRenderer.invoke('lab:ready'),
    onTrace,
    setTracing: (enabled) => ipcRenderer.invoke('lab:set-tracing', enabled),
    clearHistory: () => ipcRenderer.invoke('lab:clear-history'),
    runProbe: (options) => ipcRenderer.invoke('lab:run-probe', options),
    openCorpus: () => ipcRenderer.invoke('trainer:open-corpus'),
    readMedia: (sampleId) => ipcRenderer.invoke('trainer:read-media', sampleId),
    exportManifest: (payload) =>
      ipcRenderer.invoke('trainer:export-manifest', payload),
    exportRegions: (payload) =>
      ipcRenderer.invoke('trainer:export-regions', payload),
    saveSession: (payload) => ipcRenderer.invoke('trainer:save-session', payload),
    loadSession: () => ipcRenderer.invoke('trainer:load-session'),
  })
);
