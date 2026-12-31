const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('memo', { opacity: () => ipcRenderer.invoke('opacity') });
