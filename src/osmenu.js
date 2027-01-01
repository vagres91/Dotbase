// ================= Menus in the desktop's top bar (Linux: KDE global menu, Dotos) =================
// DotBase · Go · <open world, or Recent on the home page> · View · Help. Built from the same tabs and actions as the window
// itself and sent to osmenu.rs, which shows them in the bar. Everywhere else this file does nothing.
const OsMenu = (() => {
  const RUN = new Map();          // entry id → what it does
  let last = '', timer = 0;

  const item = (id, label, run, extra = {}) => { RUN.set(id, run); return { id, label, ...extra }; };
  const line = (id) => ({ id, separator: true });
  const radio = (on) => ({ checked: !!on, radio: true });
  const menu = (id, label, items) => ({ id, label, items });

  // The menu works on the page under any dialog, video or full player.
  function clearTop() {
    $$('.modal-bg').forEach((m) => m.remove());
    if ($('.overlay')) closeOverlays();
    if (FP.open) toggleFull(false);
  }
  const top = (fn) => () => { clearTop(); return fn(); };

  // Opens a tab the way a click on it in the section menu does.
  function openTab(world, tab) {
    clearTop();
    if (S.view !== world) go(world);
    const b = $(`#sidebar [data-tab="${CSS.escape(tab)}"]`);
    if (b) b.click();
  }
  function tabsOf(world) {
    if (world === 'edu') return eduTabs();
    if (world === 'link') return LinkView.tabs();
    if (world === 'store') return StoreView.tabs();
    if (world === 'pdev') return PdevView.tabs();
    if (world === 'map') return MapView.tabs();
    if (world === 'wiki') return WikiView.tabs();
    return CATS[world].tabs;
  }

  async function newPlaylist() { openTab('music', 'playlists'); await act('new-playlist'); }
  function shuffleAll() {
    const l = S.lib.music;
    if (!l.length) return;
    P.shuffle = true;
    playQueue(l, Math.floor(Math.random() * l.length));
  }
  function checkUpdates() {
    if (S.mode === 'all' || S.mode === 'store') {
      openTab('store', 'updates');
      const b = $('#sidebar [data-st-refresh]');
      if (b) b.click();
    } else api.store.launch('dot-base', ['dotbase', '--app', 'store']).catch((e) => toast(S.mode, 'Could not open the Store', String(e)));
  }

  // What each world can do besides its tabs.
  const folder = (w) => item('folder', 'Open folder', () => api.openFolder(w));
  const EXTRA = {
    music: () => [item('new-playlist', 'New playlist…', newPlaylist), item('shuffle-all', 'Shuffle all songs', shuffleAll, { disabled: !S.lib.music.length }), folder('music')],
    tv: () => [folder('tv')],
    photos: () => [folder('photos')],
    edu: () => [item('add-youtube', 'Add YouTube list…', () => { openTab('edu', 'youtube'); ytAddModal(); }), item('focus-timer', 'Focus timer…', top(pomoStartModal)), folder('edu')],
    link: () => [item('new-category', 'New category…', top(() => LinkView.action('newcat'))), item('import-pages', 'Import pages…', top(() => LinkView.action('import'))),
      item('private-browser', 'Open private browser', () => LinkView.action('browser')), item('folder', 'Open folder', () => LinkView.action('folder'))]
  };

  function build() {
    RUN.clear();
    const world = S.view === 'home' ? null : S.view, theme = S.settings.theme || 'dark';
    const menus = [menu('dotbase', 'DotBase', [
      item('profile', 'Profile…', top(openProfile)),
      item('settings', 'Settings…', top(openSettings)),
      item('devices', 'Devices…', top(openDevicesModal)),
      line('dotbase-1'),
      menu('backup', 'Backup', [item('backup-export', 'Export…', backupExport), item('backup-restore', 'Restore…', () => backupRestore(clearTop))]),
      line('dotbase-2'),
      { id: 'quit', label: 'Quit DotBase' }          // osmenu.rs quits by itself
    ])];
    if (S.mode === 'all') menus.push(menu('go', 'Go', [
      item('go:home', 'Home', top(() => go('home')), radio(!world)), line('go-1'),
      ...ORDER.map((k) => item('go:' + k, CATS[k].label, top(() => go(k)), radio(world === k)))
    ]));
    // Always one menu in this place: KDE can miss a menu that was not there before,
    // but follows a new name and new entries at once.
    if (world) {
      const extra = EXTRA[world] ? EXTRA[world]() : [];
      menus.push(menu('world', CATS[world].label, [
        ...tabsOf(world).map(([k, label]) => item(`tab:${world}:${k}`, label, () => openTab(world, k), radio(S.tab[world] === k))),
        ...(extra.length ? [line('world-1'), ...extra] : [])
      ]));
    } else {
      const recent = S.recent.filter((r) => CATS[r.cat]).slice(0, 8);
      menus.push(menu('world', 'Recent', recent.length
        ? recent.map((r) => item('recent:' + r.path, r.name, top(() => openItem(r.cat, r.path))))
        : [{ id: 'no-recent', label: 'Nothing opened yet', disabled: true }]));
    }
    menus.push(menu('view', 'View', [
      item('find', 'Search in DotBase', top(() => { const s = $('#search'); s.focus(); s.select(); }), { shortcut: ['Control', 'K'] }),
      line('view-1'),
      ...[['dark', 'Dark'], ['light', 'Light'], ['system', 'Same as system']].map(([k, label]) => item('theme:' + k, label, () => setTheme(k), radio(theme === k))),
      line('view-2'),
      item('now-playing', 'Now Playing', () => toggleFull(), { checked: !!FP.open, disabled: !P.queue[P.idx] }),
      item('full-screen', 'Full screen', () => window.WinBar && window.WinBar.toggleFull(), { shortcut: ['F11'] })
    ]));
    menus.push(menu('help', 'Help', [
      item('updates', 'Check for updates…', checkUpdates), line('help-1'),
      { id: 'version', label: 'DotBase ' + (window.__dotbaseVersion || ''), disabled: true }
    ]));
    return menus;
  }

  // Called after everything that can change a menu; only a real change is sent.
  function update() {
    if (S.os !== 'linux' || !api.osMenu) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const menus = build(), text = JSON.stringify(menus);
      if (text === last) return;
      last = text;
      api.osMenu(menus).catch((e) => console.warn('Top bar menus are off:', e));
    }, 40);
  }
  function init() {
    if (S.os === 'linux' && api.onMenuAction) api.onMenuAction((id) => { const run = RUN.get(id); if (run) run(); });
    update();
  }
  return { init, update };
})();
