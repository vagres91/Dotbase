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
    // iPhone: a photo or video picked from Photos / Files, saved into the Media folder.
    mediaImport: (name, bytes) => invoke('media_import', bytes, { headers: { 'x-name': encodeURIComponent(name) } }),
    // iPhone ↔ computer (pc.rs): sign in, list, play over Wi-Fi, copy, IPTV lists.
    pcStatus: () => invoke('pc_status'),
    pcConnect: (host, account, password) => invoke('pc_connect', { host, account, password }),
    pcDisconnect: () => invoke('pc_disconnect'),
    pcLibrary: () => invoke('pc_library'),
    pcIptvImport: () => invoke('pc_iptv_import'),
    pcDownload: (id, cat, group, file) => invoke('pc_download', { id, cat, group, file }),
    pcUrl: (id) => `${base()}/pc/${id}`,
    onPcProgress: (cb) => on('pc-progress', cb),
    ytFrameUrl: (u) => `${base()}/yt?u=${encodeURIComponent(u)}`,
    // IPTV streams through the local server (media-player user agent, no CORS limits).
    streamUrl: (u) => `${base()}/tv?u=${encodeURIComponent(u)}`,
    saveSettings: (settings) => invoke('save_settings', { settings }),
    // DotOS Server, the shared library at home (dotos.rs)
    dotosStatus: () => invoke('dotos_status'),
    dotosSyncNow: () => invoke('dotos_sync_now'),
    dotosCheck: (url) => invoke('dotos_check', { url }),
    // Map pins, Wiki bookmarks and history, synced through DotOS Server
    dotosItems: (coll) => invoke('dotos_items', { coll }),
    dotosPut: (coll, id, data) => invoke('dotos_put', { coll, id, data }),
    dotosRemove: (coll, id) => invoke('dotos_remove', { coll, id }),
    // DB Map and DB Wiki (maps.rs): files and pages through the local server
    mapUrl: (name) => `${base()}/maps/${name}`,
    mapInfo: (name) => invoke('map_info', { name }),
    mapDownload: (name) => invoke('map_download', { name }),
    mapCancel: () => invoke('map_cancel'),
    mapDelete: (name) => invoke('map_delete', { name }),
    wikiUrl: (path) => `${base()}/wiki/${path}`,
    wikiProbe: () => invoke('wiki_probe'),
    wikiGet: (path) => invoke('wiki_get', { path }),
    chooseRoot: () => invoke('choose_root'),
    confirm: (message) => invoke('confirm_dialog', { message }),
    openFolder: (cat) => invoke('open_folder', { cat }),
    showInFolder: (path) => invoke('show_in_folder', { path }),
    openDocument: (path) => invoke('open_document', { path }),
    embeddedLyrics: (path) => invoke('embedded_lyrics', { path }),
    onlineLyrics: (title, artist, album, duration) => invoke('online_lyrics', { title, artist, album, duration }),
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
    fetchText: (url) => invoke('fetch_text', { url }),
    backupExport: () => invoke('backup_export'),
    backupImport: () => invoke('backup_import'),
    appInfo: () => invoke('app_info'),
    createShortcuts: () => invoke('create_shortcuts'),
    voiceWarmup: () => invoke('voice_warmup'),
    voiceInstall: () => invoke('voice_install'),
    micStart: () => invoke('voice_mic_start'),
    micStop: () => invoke('voice_mic_stop'),
    onMicData: (cb) => on('voice-pcm', cb),
    onMicEnded: (cb) => on('voice-mic-ended', cb),
    voiceTranscribe: (audio, lang) => invoke('voice_transcribe', { audio: Array.from(audio), lang }),
    onTranscodeProgress: (cb) => on('transcode-progress', cb),
    onVoiceProgress: (cb) => on('voice-progress', cb),
    onLibraryChanged: (cb) => on('library-changed', cb),
    // Media keys: the system media widget (MPRIS / SMTC), the tray menu and the phone remote.
    onMediaKey: (cb) => on('media-key', cb),
    // "Hey Dot" on the home hub: {kind: 'cmd.music.play' | …, data}
    onHubCmd: (cb) => on('hub-cmd', cb),
    // "Play on computer" from the DB Music iPhone app.
    onRemotePlay: (cb) => on('remote-play', cb),
    onPhoneState: (cb) => on('phone-state', cb),
    phoneCmd: (cmd) => invoke('phone_cmd', { cmd }),
    onTvState: (cb) => on('tv-state', cb),
    tvCmd: (id, cmd) => invoke('tv_cmd', { id, cmd }),
    nowPlaying: (track) => invoke('now_playing', { track }),
    nowPlayingConfig: (config) => invoke('now_playing_config', { config }),
    nowPlayingStatus: () => invoke('now_playing_status'),
    subtitlesList: (path) => invoke('subtitles_list', { path }),
    subtitleExtract: (path, mtime, stream) => invoke('subtitle_extract', { path, mtime, stream }),
    mediaDuplicates: () => invoke('media_duplicates'),
    trashFiles: (paths) => invoke('trash_files', { paths }),
    lanInfo: () => invoke('lan_info'),
    lanSet: (enabled, port, newPin) => invoke('lan_set', { enabled, port: port || null, newPin: !!newPin }),
    lanPair: (code) => invoke('lan_pair', { code }),
    onTvPaired: (cb) => on('tv-paired', cb),
    hubInfo: () => invoke('hub_info'),
    hubFind: () => invoke('hub_find'),
    hubPair: (addr, code) => invoke('hub_pair', { addr, code }),
    hubForget: () => invoke('hub_forget'),
    miniOpen: () => invoke('mini_open'),
    miniClose: () => invoke('mini_close'),
    showMain: () => invoke('show_main'),
    // Linux: DotBase's menus in the desktop's top bar (osmenu.js).
    osMenu: (items) => invoke('os_menu', { items }),
    onMenuAction: (cb) => on('menu-action', cb),
    // DotBase Link: saved pages, categories, the private browser and the encrypted Secret section.
    link: {
      library: () => invoke('link_library'),
      save: (url, category) => invoke('link_save', { url, category }),
      refresh: (id) => invoke('link_refresh', { id }),
      importFile: (name, content, category) => invoke('link_import', { name, content, category }),
      update: (id, patch) => invoke('link_update', { id, patch }),
      delete: (id) => invoke('link_delete', { id }),
      saveCategory: (id, name, color) => invoke('link_save_category', { id, name, color }),
      deleteCategory: (id) => invoke('link_delete_category', { id }),
      openFolder: () => invoke('link_open_folder'),
      openPrivate: (url) => invoke('link_open_private', { url }),
      openBrowser: (url) => invoke('link_open_browser', { url }),
      openSurf: (url, isPrivate) => invoke('link_open_surf', { url, private: isPrivate }),
      vaultStatus: () => invoke('link_vault_status'),
      vaultSetup: (password) => invoke('link_vault_setup', { password }),
      vaultUnlock: (password) => invoke('link_vault_unlock', { password }),
      vaultLock: () => invoke('link_vault_lock'),
      vaultPages: () => invoke('link_vault_pages'),
      vaultChangePassword: (old, next) => invoke('link_vault_change_password', { old, new: next }),
      vaultMoveIn: (id) => invoke('link_vault_move_in', { id }),
      vaultMoveOut: (id) => invoke('link_vault_move_out', { id })
    },
    // DotBase IPTV: M3U channel lists, favorites, recently watched, external player.
    iptv: {
      state: () => invoke('iptv_state'),
      save: (favorites, recent, names) => invoke('iptv_save', { favorites, recent, names }),
      add: (name, url) => invoke('iptv_add', { name, url }),
      importFile: (name, content) => invoke('iptv_import', { name, content }),
      refresh: (id) => invoke('iptv_refresh', { id }),
      rename: (id, name) => invoke('iptv_rename', { id, name }),
      remove: (id) => invoke('iptv_remove', { id }),
      removeStream: (url) => invoke('iptv_remove_stream', { url }),
      listText: (id) => invoke('iptv_list_text', { id }),
      external: (url, title) => invoke('iptv_external', { url, title })
    },
    // Downloads in Music: a hidden Nicotine+ (nicotine.js).
    nicotine: (request) => invoke('nicotine', { request }),
    // DotBase Store: registry + GitHub Releases, .deb via pkexec, .exe on Windows, .wgt to the TV via sdb / tizen.
    store: {
      settings: () => invoke('store_settings'),
      setSettings: (patch) => invoke('store_set_settings', { patch }),
      registry: () => invoke('store_registry'),
      releases: (repos) => invoke('store_releases', { repos }),
      debVersions: (packages) => invoke('store_deb_versions', { packages }),
      download: (id, key, name, api, direct) => invoke('store_download', { id, key, name, api, direct }),
      installDeb: (id, key, path) => invoke('store_install_deb', { id, key, path }),
      removeDeb: (pkg) => invoke('store_remove_deb', { pkg }),
      exeVersions: () => invoke('store_exe_versions'),
      installExe: (id, key, path, program, version) => invoke('store_install_exe', { id, key, path, program, version }),
      removeExe: (id, program) => invoke('store_remove_exe', { id, program }),
      launchExe: (program) => invoke('store_launch_exe', { program }),
      setupVersions: (programs) => invoke('store_setup_versions', { programs }),
      installSetup: (id, key, path) => invoke('store_install_setup', { id, key, path }),
      removeSetup: (program) => invoke('store_remove_setup', { program }),
      launchSetup: (program) => invoke('store_launch_setup', { program }),
      launch: (pkg, cmd) => invoke('store_launch', { pkg, cmd }),
      reveal: (path) => invoke('store_reveal', { path }),
      tvConnect: (ip) => invoke('store_tv_connect', { ip }),
      tvApps: () => invoke('store_tv_apps'),
      tvInstall: (id, key, path, tizenId, version) => invoke('store_tv_install', { id, key, path, tizenId, version }),
      tvRemove: (id, tizenId) => invoke('store_tv_remove', { id, tizenId }),
      tvLaunch: (tizenId) => invoke('store_tv_launch', { tizenId }),
      testLog: (line) => invoke('store_test_log', { line }),
      onProgress: (cb) => on('store-progress', cb)
    },
    // DotBase Pdev: only files the user picks can be read; LibreOffice converts Office ↔ PDF.
    pdev: {
      pick: (kind, multiple) => invoke('pdev_pick', { kind, multiple: !!multiple }),
      read: (path) => invoke('pdev_read', { path }),
      save: (name, bytes) => invoke('pdev_save', bytes, { headers: { 'x-name': encodeURIComponent(name) } }),
      saveCopy: (path) => invoke('pdev_save_copy', { path }),
      pickDir: () => invoke('pdev_pick_dir'),
      writeIn: (dir, name, bytes) => invoke('pdev_write_in', bytes, { headers: { 'x-dir': encodeURIComponent(dir), 'x-name': encodeURIComponent(name) } }),
      convert: (path, to) => invoke('pdev_convert', { path, to }),
      tools: () => invoke('pdev_tools'),
      open: (path) => invoke('pdev_open', { path }),
      reveal: (path) => invoke('pdev_reveal', { path }),
      startup: () => invoke('pdev_startup'),
      defaultStatus: () => invoke('pdev_default_status'),
      makeDefault: (kinds) => invoke('pdev_make_default', { kinds })
    },
    emit: (name, payload) => window.__TAURI__.event.emit(name, payload),
    onEvent: on
  };
})();
