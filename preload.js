const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  sendMessage: (text) => ipcRenderer.invoke('send-message', text),
  getTrace: () => ipcRenderer.invoke('get-trace'),
  clearConversation: () => ipcRenderer.invoke('clear-conversation'),

  onRequestApproval: (callback) => {
    ipcRenderer.on('request-approval', (event, data) => callback(data));
  },
  respondApproval: (id, approved) => {
    ipcRenderer.send('approval-response', { id, approved });
  },

  onTraceEntry: (callback) => {
    ipcRenderer.on('trace-entry', (event, entry) => callback(entry));
  }
});
