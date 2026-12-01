'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mfl', {
  get: () => ipcRenderer.invoke('get'),
  connect: (data) => ipcRenderer.invoke('connect', data),
  demo: () => ipcRenderer.invoke('demo'),
  settings: (changes) => ipcRenderer.invoke('settings', changes),
  refresh: () => ipcRenderer.invoke('refresh'),
  disconnect: () => ipcRenderer.invoke('disconnect'),
  onView: (callback) => ipcRenderer.on('view', (_event, view) => callback(view)),
});
