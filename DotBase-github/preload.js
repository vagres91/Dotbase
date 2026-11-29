const { contextBridge, ipcRenderer } = require('electron');

// sandbox'lı preload'da 'url' modülü olmayabilir, elle çeviriyoruz
function toFileUrl(p) {
  let s = String(p).replace(/\\/g, '/');
  if (!s.startsWith('/')) s = '/' + s; // C:/... -> /C:/...
  return 'file://' + s.split('/').map((seg, i) => (i === 1 && /^[A-Za-z]:$/.test(seg)) ? seg : encodeURIComponent(seg)).join('/');
}

contextBridge.exposeInMainWorld('dotbase', {
  getState: () => ipcRenderer.invoke('get-state'),
  scan: (cat) => ipcRenderer.invoke('scan', cat),
  scanAll: () => ipcRenderer.invoke('scan-all'),
  saveSettings: (s) => ipcRenderer.invoke('save-settings', s),
  chooseRoot: () => ipcRenderer.invoke('choose-root'),
  openFolder: (cat) => ipcRenderer.invoke('open-folder', cat),
  showInFolder: (p) => ipcRenderer.invoke('show-in-folder', p),
  openExternal: (u) => ipcRenderer.invoke('open-external', u),
  setProgress: (p, info) => ipcRenderer.invoke('set-progress', p, info),
  addRecent: (item) => ipcRenderer.invoke('add-recent', item),
  savePlaylists: (pls) => ipcRenderer.invoke('save-playlists', pls),
  saveYT: (list) => ipcRenderer.invoke('save-yt', list),
  thumbGet: (p, m) => ipcRenderer.invoke('thumb-get', p, m),
  thumbSave: (p, m, d) => ipcRenderer.invoke('thumb-save', p, m, d),
  fetchJSON: (u) => ipcRenderer.invoke('fetch-json', u),
  openPlanetarium: () => ipcRenderer.invoke('open-planetarium'),
  fileUrl: (p) => toFileUrl(p),
  voiceTranscribe: (audio, lang) => ipcRenderer.invoke('voice-transcribe', audio, lang),
  voiceWarmup: () => ipcRenderer.invoke('voice-warmup'),
  videoPrepare: (p, m) => ipcRenderer.invoke('video-prepare', p, m),
  thumbFF: (p, m) => ipcRenderer.invoke('thumb-ff', p, m),
  imagePrepare: (p, m) => ipcRenderer.invoke('image-prepare', p, m),
  saveImage: (name, d) => ipcRenderer.invoke('save-image', name, d),
  saveProfile: (p) => ipcRenderer.invoke('save-profile', p),
  onTranscodeProgress: (cb) => ipcRenderer.on('transcode-progress', (_e, d) => cb(d)),
  onMediaKey: (cb) => ipcRenderer.on('media-key', (_e, k) => cb(k)),
  onVoiceProgress: (cb) => ipcRenderer.on('voice-progress', (_e, d) => cb(d)),
  onLibraryChanged: (cb) => ipcRenderer.on('library-changed', (_e, d) => cb(d))
});
