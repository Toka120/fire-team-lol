// Overlay en jeu : le strict minimum entre la page de l'overlay et Team Manager eSport.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ov', {
  onData: (cb) => ipcRenderer.on('ov:data', (e, d) => cb(d)),
  size: (h) => ipcRenderer.send('ov:size', h),
  dragStart: () => ipcRenderer.send('ov:drag-start'),
  dragEnd: () => ipcRenderer.send('ov:drag-end'),
  opp: (champ) => ipcRenderer.send('ov:opp', champ),
  importPage: (i, replaceId) => ipcRenderer.invoke('ov:import', i, replaceId),
  closeClick: () => ipcRenderer.send('ov:close-click'),
});
