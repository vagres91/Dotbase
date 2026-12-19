// ================= Tauri bridge =================
// Gives the UI the same `window.dotbase` API the Electron preload used to provide.
// In a normal browser there is no Tauri, and dev-mock.js is loaded instead.
(() => {
  if (!window.__TAURI__) return;
  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;
  const on = (name, cb) => { listen(name, (e) => cb(e.payload)).catch(console.error); };

  // fileUrl() must be synchronous, so the server address is fetched before first use.
  let media = null;
  const ready = invoke('media_info').then((m) => { media = m; });
  const base = () => `http://127.0.0.1:${media.port}/${media.token}`;
  const fileUrl = (p) => {
    if (!p) return '';
    if (/^(data|blob|https?):/.test(p)) return p;
    return `${base()}/f/${encodeURIComponent(p)}`;
  };

  // Rust returns cover art as a file path; the UI uses `cover` directly as an image URL.
  const withUrls = (list) => list.map((t) => (t.cover ? { ...t, cover: fileUrl(t.cover) } : t));
  const scan = async (cat) => { await ready; const list = await invoke('scan', { cat }); return cat === 'music' ? withUrls(list) : list; };
  const scanAll = async () => { await ready; const lib = await invoke('scan_all'); lib.music = withUrls(lib.music); return lib; };

  window.dotbase = {
    getState: async () => { await ready; return invoke('get_state'); },
    scan, scanAll, fileUrl,
    ytFrameUrl: (u) => `${base()}/yt?u=${encodeURIComponent(u)}`,
    saveSettings: (settings) => invoke('save_settings', { settings }),
    chooseRoot: () => invoke('choose_root'),
    confirm: (message) => invoke('confirm_dialog', { message }),
    openFolder: (cat) => invoke('open_folder', { cat }),
    showInFolder: (path) => invoke('show_in_folder', { path }),
    openDocument: (path) => invoke('open_document', { path }),
    openExternal: (url) => invoke('open_external', { url }),
    openPlanetarium: () => invoke('open_planetarium'),
    setProgress: (path, info) => invoke('set_progress', { path, info }),
    addRecent: (item) => invoke('add_recent', { item }),
    savePlaylists: (playlists) => invoke('save_playlists', { playlists }),
    saveYT: (list) => invoke('save_yt', { list }),
    thumbGet: (path, mtime) => invoke('thumb_get', { path, mtime }),
    thumbSave: (path, mtime, data) => invoke('thumb_save', { path, mtime, data }),
    thumbFF: (path, mtime) => invoke('thumb_ff', { path, mtime }),
    imagePrepare: (path, mtime) => invoke('image_prepare', { path, mtime }),
    videoPrepare: (path, mtime) => invoke('video_prepare', { path, mtime }),
    saveImage: (name, data) => invoke('save_image', { name, data }),
    saveProfile: (profile) => invoke('save_profile', { profile }),
    fetchJSON: (url) => invoke('fetch_json', { url }),
    voiceWarmup: () => invoke('voice_warmup'),
    voiceTranscribe: (audio, lang) => invoke('voice_transcribe', { audio: Array.from(audio), lang }),
    onTranscodeProgress: (cb) => on('transcode-progress', cb),
    onVoiceProgress: (cb) => on('voice-progress', cb),
    onLibraryChanged: (cb) => on('library-changed', cb),
    // Media keys arrive through the WebView's MediaSession (see app.js).
    onMediaKey: () => {}
  };
})();
