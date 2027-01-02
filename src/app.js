// ================= DotBase renderer =================
const api = window.dotbase;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const fmtTime = (s) => {
  if (!isFinite(s) || s < 0) return '–:––';
  s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
};
const fmtSize = (b) => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(0) + ' MB' : (b / 1e3).toFixed(0) + ' KB';
const hash = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); };
const url = (p) => api.fileUrl(p);

// ---------- Kategori tanımları ----------
const CATS = {
  music: { label: 'Music', suffix: 'music', icon: 'music', color: '#ff5b37', tabs: [['home', 'Home', 'home'], ['songs', 'Songs', 'music'], ['albums', 'Albums', 'disc'], ['playlists', 'Playlists', 'listMusic'], ['artists', 'Artists', 'user'], ['favorites', 'Favorites', 'starAz'], ['stats', 'Top', 'barChart'], ['dupes', 'Duplicates', 'copy'], ['nicotine', 'Downloads', 'download']] },
  tv: { label: 'TV', suffix: 'TV', icon: 'tv', color: '#8b4af0', tabs: [['home', 'Home', 'home'], ['movies', 'Movies', 'film'], ['series', 'Series', 'layers'], ['shows', 'TV Shows', 'monitor'], ['iptv', 'IPTV', 'antenna']] },
  photos: { label: 'Media', suffix: 'Media', icon: 'photos', color: '#19c0e6', tabs: [['home', 'Home', 'home'], ['all', 'All media', 'layers'], ['videos', 'Videos', 'video'], ['photos', 'Photos', 'photos'], ['places', 'Places', 'map'], ['dupes', 'Duplicates', 'copy']] },
  star: { label: 'Star', suffix: 'star', icon: 'star', color: '#5d67ee', tabs: [['main', 'Home', 'home'], ['sky', 'Sky Info', 'orbit'], ['stars', 'Star Info', 'sparkles'], ['moon', 'Moons Info', 'moon'], ['iss', 'Space Station', 'satellite'], ['others', 'Others', 'telescope']] },
  edu: { label: 'Edu', suffix: 'EDU', icon: 'edu', color: '#2f93d6', tabs: [] },
  link: { label: 'Link', suffix: 'link', icon: 'link', color: '#5b1fb8', tabs: [] },
  store: { label: 'Store', suffix: 'store', icon: 'bag', color: '#e2449a', tabs: [] },
  pdev: { label: 'Pdev', suffix: 'pdev', icon: 'fileText', color: '#f2b01e', tabs: [] },
  // From DotOS Server, the phone at home (map.js, wiki.js).
  map: { label: 'Map', suffix: 'map', icon: 'map', color: '#2fb672', tabs: [] },
  wiki: { label: 'Wiki', suffix: 'wiki', icon: 'bookOpen', color: '#c0844a', tabs: [] }
};
// iPhone: the Music tile opens the separate DB Music app (openDbMusic in phone.js).
const ORDER = ['edu', 'music', 'tv', 'photos', 'star', 'link', 'map', 'wiki', 'pdev', 'store'].filter((k) => !(typeof IOS !== 'undefined' && IOS && (k === 'store' || k === 'pdev')));
// Her uygulamanın kendi Home sekmesi (DotBase ana menüsü sadece sol üstteki logodan açılır)
const HOME_TAB = { music: 'home', tv: 'home', photos: 'home', edu: 'home', star: 'main', link: 'all', store: 'all', pdev: 'home', map: 'map', wiki: 'library' };
const COURSE_ICONS = ['calc', 'globe', 'code', 'book', 'lightbulb', 'sparkles'];
function courseIcon(name, i) { const n = name.toLowerCase(); if (/math|calc|matem/.test(n)) return 'calc'; if (/ielts|toefl|english|ingiliz|lang|dil/.test(n)) return 'globe'; if (/program|code|kod|js|python|web/.test(n)) return 'code'; return COURSE_ICONS[i % COURSE_ICONS.length]; }
const COURSE_COLORS = ['#2f93d6', '#19c0e6', '#ff5b37', '#8b4af0', '#5d67ee', '#ff8a4c'];
// Kullanıcının seçebileceği hazır ikon havuzu + renkler (Edu başlıkları için)
const ICON_POOL = ['calc', 'sigma', 'book', 'bookOpen', 'globe', 'code', 'terminal', 'cpu', 'database', 'shield', 'lock', 'lightbulb',
  'flask', 'atom', 'megaphone', 'trendingUp', 'barChart', 'target', 'dollar', 'briefcase', 'landmark', 'pencil', 'palette', 'camera',
  'music', 'film', 'gamepad', 'heart', 'leaf', 'rocket', 'trophy', 'flag', 'map', 'clock', 'zap', 'users', 'messageSquare', 'telescope',
  'orbit', 'newspaper', 'video', 'file', 'sparkles', 'star', 'edu', 'moon', 'sun', 'folder'];
const SWATCHES = ['#2f93d6', '#19c0e6', '#22c58b', '#ff5b37', '#ff8a4c', '#f2b01e', '#e5484d', '#e254a8', '#8b4af0', '#5d67ee'];
function courseStyle(name, i = 0) {
  const s = (S.settings.courseStyle || {})[name] || {};
  return { icon: s.icon && ICON_PATHS[s.icon] ? s.icon : courseIcon(name, i), color: /^#[0-9a-f]{6}$/i.test(s.color || '') ? s.color : COURSE_COLORS[i % COURSE_COLORS.length] };
}

const S = {
  mode: 'all',             // 'all' = tüm DotBase; 'music' | 'tv' | 'edu' | 'photos' | 'star' = ayrı uygulama (--app)
  os: '',
  systemShortcuts: false,
  view: 'home',
  tab: { music: 'home', tv: 'home', photos: 'home', edu: 'home', star: 'main', link: 'all', store: 'all', pdev: 'home', map: 'map', wiki: 'library' },
  detail: null,            // { kind: 'album'|'artist'|'playlist'|'series', key }
  lib: { music: [], tv: [], photos: [], edu: [] },
  settings: {}, playlists: [], progress: {}, recent: [], yt: [],
  query: '',
  zoom: 150,
  durations: {},
  profile: {}
};

// ---------- Başlangıç ----------
async function init() {
  const info = (api.appInfo ? await api.appInfo().catch(() => null) : null) || {};
  // IPTV is a tab of TV; an old "DotBase IPTV" launcher (--app iptv) opens TV there.
  if (info.mode === 'iptv') { info.mode = 'tv'; S.tab.tv = 'iptv'; }
  S.mode = ['music', 'tv', 'edu', 'photos', 'star', 'link', 'store', 'pdev', 'map', 'wiki'].includes(info.mode) ? info.mode : 'all';
  window.__dotbaseVersion = info.version || '';
  S.os = info.os || ''; S.systemShortcuts = !!info.systemShortcuts;
  if (S.mode !== 'all') { S.view = S.mode; document.body.dataset.mode = S.mode; }
  const st = await api.getState();
  Object.assign(S, { settings: st.settings, playlists: st.playlists || [], progress: st.progress || {}, recent: st.recent || [], yt: st.yt || [], profile: st.profile || {} });
  try { S.zoom = +localStorage.getItem('db.zoom') || 150; } catch {}
  if (IOS) { try { if (!localStorage.getItem('db.themeChosen')) S.settings.theme = 'system'; } catch {} }
  $('#searchIcon').innerHTML = icon('search');
  $('#searchClear').innerHTML = icon('x');
  $('#btnMic').innerHTML = icon('mic');
  applyTheme(S.settings.theme);
  VoiceManager.init({ api, toast, icon });
  $('#btnSettings').innerHTML = icon('settings');
  renderAvatar();
  bindTop();
  initPlayer();
  api.onTranscodeProgress((d) => { const f = convListeners.get(d.path); if (f) f(d); });
  api.onMediaKey(mediaKey);
  if (api.onHubCmd) api.onHubCmd(hubCmd);
  if (api.onRemotePlay) api.onRemotePlay(remotePlay);
  if (api.onPhoneState) api.onPhoneState(onPhoneState);
  if (api.onTvState) api.onTvState(onTvState);
  initNowPlaying();
  OsMenu.init();
  LinkView.setContext(linkCtx());
  IptvView.setContext(linkCtx());
  StoreView.setContext(storeCtx());
  PdevView.setContext(storeCtx());
  render();
  if (S.mode === 'all') S.lib = await api.scanAll();
  else if (!['star', 'link', 'store', 'pdev', 'map', 'wiki'].includes(S.mode)) S.lib[S.mode] = await api.scan(S.mode);      // ayrı uygulama yalnızca kendi klasörünü tarar
  if (IOS) S.lib.music = [];
  normalizeMusic();
  if (S.lib.music) MusicDupes.check();
  render();
  if (IOS) phoneRescanOnReturn();
  // DOTBASE_STORE_TEST: the Store presses its own buttons (release self-test).
  if (info.storeTest) setTimeout(() => { go('store'); StoreView.autotest(info.storeTest); }, 400);
  // iPhone: the camera opened dotbase://pair?code=… from a TV's QR code.
  if (api.onEvent) api.onEvent('tv-pair', (d) => toast('tv', d && d.ok ? 'TV code ' + d.code + ' accepted' : 'TV not connected', d && d.ok ? 'The TV connects to this phone in a few seconds.' : (d && d.error) || ''));
  // DotBase TV starred a song or counted a play (the file is already saved; keep this window in step).
  if (api.onEvent) api.onEvent('remote-settings', (d) => {
    if (!d) return;
    if (Array.isArray(d.favorites)) S.settings.favorites = d.favorites;
    if (d.playStats) Object.assign(S.settings.playStats || (S.settings.playStats = {}), d.playStats);
    if (d.remoteStats) S.settings.remoteStats = d.remoteStats;   // a phone traded play counts
    if (d.playStats || d.remoteStats) statsChanged();
    if (d.flash) S.settings.flash = d.flash;
    if (d.flashNewSeen) S.settings.flashNewSeen = d.flashNewSeen;
    if (S.view === 'music' && !S.detail) { const st = $('#main').scrollTop; render(); $('#main').scrollTop = st; }
    else renderSidebar();
  });
  // DotBase TV paused a video: resume it from there here too (shows on the next render).
  // The phone signed in to this profile synced its Edu YouTube lists here.
  if (api.onEvent) api.onEvent('profile-synced', (d) => {
    if (!d || !Array.isArray(d.yt)) return;
    S.yt = d.yt; S.settings.ytGone = d.ytGone || [];
    if (S.view === 'edu' || S.view === 'home') render(); else renderSidebarIf();
  });
  if (api.onEvent) api.onEvent('remote-progress', (d) => {
    if (!d || !d.path) return;
    S.progress[d.path] = { t: d.t, d: d.d, at: d.at };
  });
  // DotBase TV asked for a TV app from the Store (only the TV set in Store → Samsung TV can).
  if (api.onEvent) api.onEvent('tv-store-request', (d) => { if (d && d.id) StoreView.tvRequest(d.id, d.action); });
  api.onLibraryChanged(async ({ category, added }) => {
    if (S.mode !== 'all' && category !== S.mode) return;
    if (IOS && category === 'music') return;
    S.lib[category] = await api.scan(category);
    if (category === 'music') { normalizeMusic(); MusicDupes.check(); }
    if (added && added.length) toast(category, added.length === 1 ? 'New file added' : `${added.length} new files`, added.slice(0, 2).join(', ') + (added.length > 2 ? '…' : ''));
    if (S.view === category || S.view === 'home') render();
  });
}

// ---------- Tema (dark / light / system) ----------
const sysDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
function resolveTheme(t) { return t === 'light' ? 'light' : t === 'system' ? (sysDark && !sysDark.matches ? 'light' : 'dark') : 'dark'; }
function applyTheme(t) {
  const th = resolveTheme(t || 'dark');
  document.documentElement.dataset.theme = th;
  try { localStorage.setItem('db.theme', th); } catch {}
  const b = $('#btnTheme');
  if (b) { b.innerHTML = icon(th === 'light' ? 'moon' : 'sun'); b.title = th === 'light' ? 'Switch to dark mode' : 'Switch to light mode'; }
  OsMenu.update();
}
function toggleTheme() { return setTheme(resolveTheme(S.settings.theme) === 'light' ? 'dark' : 'light'); }
async function setTheme(next) {
  S.settings = { ...S.settings, theme: next };
  try { localStorage.setItem('db.themeChosen', '1'); } catch {}
  applyTheme(next);
  api.saveSettings({ theme: next });
}
if (sysDark && sysDark.addEventListener) sysDark.addEventListener('change', () => { if (S.settings.theme === 'system') applyTheme('system'); });

// The dot: entering a world, a dot of its colour grows from where it was clicked and fades (same move as the splash).
let goOrigin = null;
document.addEventListener('pointerdown', (e) => { goOrigin = { x: e.clientX, y: e.clientY }; }, true);
function worldDot(view) {
  const c = CATS[view]; if (!c || IOS) return;
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const o = goOrigin || { x: innerWidth / 2, y: innerHeight / 2 }; goOrigin = null;
  const d = document.createElement('i');
  d.className = 'world-dot';
  const r = Math.hypot(Math.max(o.x, innerWidth - o.x), Math.max(o.y, innerHeight - o.y));
  d.style.cssText = `left:${o.x}px;top:${o.y}px;--c:${c.color};--s:${(r / 6).toFixed(1)}`;
  document.querySelectorAll('.world-dot').forEach((x, i, all) => { if (all.length - i > 2) x.remove(); });   // at most 3 at once
  document.body.appendChild(d);
  const done = () => d.remove();
  d.addEventListener('animationend', done);
  setTimeout(done, 700);          // a hidden window never ends the animation: remove it anyway
}
function go(view, tab) {
  if (IOS && view === 'music') { openDbMusic(); return; }
  if (S.mode !== 'all') {                       // ayrı uygulamada başka bölüme geçilmez; "ana sayfa" = kendi ana sayfası
    if (view === 'home') { view = S.mode; tab = tab || HOME_TAB[S.mode]; }
    else if (view !== S.mode) return;
  }
  if (view !== S.view && view !== 'home') worldDot(view);
  S.view = view; S.detail = null;
  if (tab) S.tab[view] = tab;
  S.query = ''; $('#search').value = ''; $('#searchClear').hidden = true; $('#searchKbd').hidden = false;
  render();
  $('#main').scrollTop = 0;
}

// ---------- Ana render ----------
const iptvOpen = () => S.view === 'tv' && S.tab.tv === 'iptv' && !S.detail;   // TV → IPTV (iptv.js)
function render(light) {
  document.body.dataset.cat = S.view;
  if (MAP.map && !(S.view === 'photos' && S.tab.photos === 'places')) { try { MAP.map.remove(); } catch (_) { } MAP.map = null; }
  if (!light) renderLogo();
  if (S.view !== 'map') MapView.stop();
  const body = $('#body');
  const main = $('#main');
  main.className = 'main';
  if (!light) $('#search').placeholder = S.view === 'home' ? 'Search everything in DotBase…' : iptvOpen() ? 'Search channels…' : `Search ${CATS[S.view].label}…`;
  body.classList.toggle('no-rail', S.mode !== 'all' || IOS || S.view === 'home');
  if (!light) renderRail();
  if (S.view === 'home') {
    body.classList.add('no-side');
    if (!light) $('#sidebar').innerHTML = '';
    main.classList.add('flush');
    main.innerHTML = S.query ? `<div style="padding:28px 32px">${renderGlobalSearch()}</div>` : renderHome();
  } else {
    body.classList.remove('no-side');
    if (!light) renderSidebar();
    if (S.view === 'music') main.innerHTML = renderMusic();
    else if (iptvOpen()) { main.innerHTML = '<div id="iptvRoot"></div>'; IptvView.render($('#iptvRoot'), linkCtx()); }
    else if (S.view === 'tv') main.innerHTML = renderTV();
    else if (S.view === 'photos') main.innerHTML = renderPhotos();
    else if (S.view === 'edu') main.innerHTML = renderEdu();
    else if (S.view === 'star' && S.tab.star === 'iss') main.innerHTML = renderISS();
    else if (S.view === 'star') { main.innerHTML = '<div id="starRoot"></div>'; StarView.render(S.tab.star, $('#starRoot'), starCtx()); }
    else if (S.view === 'link') { main.innerHTML = '<div id="linkRoot"></div>'; LinkView.render(S.tab.link, $('#linkRoot'), linkCtx()); }
    else if (S.view === 'store') { main.innerHTML = '<div id="storeRoot"></div>'; StoreView.render(S.tab.store, $('#storeRoot'), storeCtx()); }
    else if (S.view === 'pdev') { main.innerHTML = '<div id="pdevRoot"></div>'; PdevView.render(S.tab.pdev, $('#pdevRoot'), storeCtx('pdev')); }
    else if (S.view === 'map') { main.innerHTML = '<div id="mapRoot"></div>'; MapView.render(S.tab.map, $('#mapRoot'), storeCtx('map')); }
    else if (S.view === 'wiki') { main.innerHTML = '<div id="wikiRoot"></div>'; WikiView.render(S.tab.wiki, $('#wikiRoot'), storeCtx('wiki')); }
  }
  main.classList.toggle('tinted', !!main.querySelector('.tint'));
  bindMain();
  hydrateThumbs();
  hydrateTint();
  updatePlayingRows();
  NicView.mount();
  OsMenu.update();
}
function renderSidebarIf() { if (S.view !== 'home') renderSidebar(); }
// Albüm / playlist / sanatçı sayfasının arka plan ışığı: kapak renklerinden (oynatıcıdaki gibi); tema CSS'te uyarlanır.
function hydrateTint() {
  const el = $('#tint'); if (!el || el.dataset.static) return;
  const t = S._tint; if (!t) return;
  const apply = (cols) => cols.slice(0, 4).forEach((c, i) => el.style.setProperty('--c' + (i + 1), c));
  if (palCache.has(t.path)) apply(palCache.get(t.path));
  else paletteFor(t).then(cols => { if ($('#tint') === el) apply(cols); });
}

function renderLogo() {
  const c = CATS[S.view];
  // Inside an app the word is "DB" and the app's name, the same size: DB Edu, DB Music…
  $('#logo').innerHTML = c ? `
    <div class="mark">${icon(c.icon)}</div>
    <div class="word db"><small>DB</small><span>${esc(c.label)}</span></div>` : `
    <div class="mark"><span class="logo-glyph"></span></div>
    <div class="word">DOT<b>BASE</b></div>`;
}

// Yan menü ve içerikteki sekme düğmeleri. Yan menü tek başına yeniden çizildiğinde de çağrılır.
function bindTabButtons() {
  $$('[data-tab]').forEach(b => b.onclick = (e) => { e.stopPropagation(); S.tab[S.view] = b.dataset.tab; S.detail = null; S.flashDeck = null; render(); $('#main').scrollTop = 0; });
  $$('[data-open-folder]').forEach(b => b.onclick = () => api.openFolder(b.dataset.openFolder));
}
// World rail: one dot per world, always one click away (desktop, full DotBase only).
function renderRail() {
  const el = $('#rail'); if (!el) return;
  if (S.mode !== 'all' || IOS || S.view === 'home') { el.innerHTML = ''; return; }
  el.innerHTML = `<button class="rail-home" data-go="home" title="DotBase home" aria-label="DotBase home"><span class="logo-glyph"></span></button>
    <div class="rail-worlds">${ORDER.map(k => `<button class="rail-w ${S.view === k ? 'on' : ''}" style="--c:${CATS[k].color}" data-go="${k}" title="${CATS[k].label}" aria-label="${CATS[k].label}" ${S.view === k ? 'aria-current="page"' : ''}>${icon(CATS[k].icon)}</button>`).join('')}</div>`;   // clicks are bound with the other [data-go] buttons in bindMain
}
function renderSidebar() {
  const cat = S.view, c = CATS[cat];
  let tabs = c.tabs;
  if (cat === 'edu') tabs = eduTabs();
  if (cat === 'link') tabs = LinkView.tabs();
  if (cat === 'store') tabs = StoreView.tabs();
  if (cat === 'pdev') tabs = PdevView.tabs();
  if (cat === 'map') tabs = MapView.tabs();
  if (cat === 'wiki') tabs = WikiView.tabs();
  const counts = sideCounts(cat);
  $('#sidebar').innerHTML = `
    <div class="side-label">${c.label}</div>
    ${tabs.map(([k, l, ic, col]) => `<button class="tab ${S.tab[cat] === k ? 'active' : ''}" data-tab="${esc(k)}">${col ? `<span class="ti" style="color:${col}">${icon(ic)}</span>` : icon(ic)}<span>${esc(l)}</span>${counts[k] != null ? `<span class="count">${counts[k]}</span>` : ''}</button>`).join('')}
    <div class="side-foot">
      ${cat === 'link' ? LinkView.sideFoot() : iptvOpen() ? IptvView.sideFoot() : cat === 'store' ? StoreView.sideFoot() : cat === 'pdev' ? PdevView.sideFoot() : cat === 'map' ? MapView.sideFoot() : cat === 'wiki' ? WikiView.sideFoot() : cat !== 'star' ? `
        <div class="live" title="${esc(S.settings.rootPath)}"><span class="dot"></span><span class="path">Live · ${esc(folderName(cat))}</span></div>
        <button class="ghost-btn" data-open-folder="${cat}">${icon('folder')}Open folder</button>` : `
        <div class="live"><span>${icon('pin')}</span><span class="path">${esc(S.settings.city || '')} · ${(+S.settings.lat).toFixed(2)}, ${(+S.settings.lon).toFixed(2)}</span></div>`}
    </div>`;
  bindTabButtons();
  if (cat === 'link') LinkView.bindSidebar($('#sidebar'));
  if (iptvOpen()) IptvView.bindSidebar($('#sidebar'));
  if (cat === 'store') StoreView.bindSidebar($('#sidebar'));
  if (cat === 'pdev') PdevView.bindSidebar($('#sidebar'));
}
function folderName(cat) {
  const sep = S.settings.rootPath && S.settings.rootPath.includes('\\') ? '\\' : '/';
  return (S.settings.rootPath || '') + sep + ({ music: 'Music', tv: 'TV', photos: 'Media', edu: 'Edu' }[cat]);
}
function sideCounts(cat) {
  const L = S.lib[cat] || [];
  if (cat === 'music') return { songs: L.length, albums: groupBy(L, t => t.album || 'Unknown Album').size, playlists: S.playlists.length, artists: groupBy(L, t => t.artist || 'Unknown Artist').size, favorites: favTracks().length, dupes: MusicDupes.count(), nicotine: NicView.active() || null };
  if (cat === 'tv') { const m = tvSplit(); return { movies: m.movies.length, series: groupBy(m.series, seriesKey).size, shows: m.shows.length, iptv: IptvView.count() || null }; }
  if (cat === 'photos') return { all: L.length, videos: L.filter(x => x.type === 'video').length, photos: L.filter(x => x.type === 'image').length, places: L.filter(x => x.lat != null).length || null, dupes: S._dupes ? S._dupes.length : null };
  if (cat === 'link') return LinkView.counts();
  if (cat === 'store') return StoreView.counts();
  if (cat === 'pdev') return PdevView.counts();
  if (cat === 'map') return MapView.counts();
  if (cat === 'wiki') return WikiView.counts();
  if (cat === 'edu') { const o = { videos: L.filter(x => x.type === 'video').length, docs: L.filter(x => x.type === 'doc').length, youtube: S.yt.length, flash: flashDue().length || null }; for (const [k, v] of groupBy(L.filter(x => x.sub), x => x.sub)) o['c:' + k] = v.length; return o; }
  return {};
}
const groupBy = (arr, fn) => { const m = new Map(); for (const x of arr) { const k = fn(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; };

function filterQ(items, fields = ['name']) {
  const q = S.query.trim().toLocaleLowerCase('tr');
  if (!q) return items;
  return items.filter(it => fields.some(f => String(it[f] || '').toLocaleLowerCase('tr').includes(q)));
}

// Kapaklar ana süreçten data: URL (base64) olarak geliyor; her satırda HTML'e gömmek aramada her tuşta
// megabaytlarca string üretiyordu. Bir kez blob URL'ye çevirip önbellekte tutuyoruz.
const coverCache = new Map();
function coverSrc(c) {
  if (!c || !c.startsWith('data:')) return c;
  let u = coverCache.get(c);
  if (!u) {
    try {
      const i = c.indexOf(','), bin = atob(c.slice(i + 1)), a = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) a[k] = bin.charCodeAt(k);
      u = URL.createObjectURL(new Blob([a], { type: c.slice(5, c.indexOf(';')) || 'image/jpeg' }));
    } catch { u = c; }
    coverCache.set(c, u);
  }
  return u;
}
function art(item, size = 'md') {
  if (item && item.cover) return `<img src="${coverSrc(item.cover)}" alt="" loading="lazy" decoding="async">`;
  // No cover: a random cover of shapes in its own colour mix (gencover.js), the same one every time for that song.
  return `<img class="gen-art" src="${GenCover.url(item)}" alt="" decoding="async">`;
}

function emptyState(cat, title, hint) {
  return `<div class="empty"><div class="big">${icon(CATS[cat].icon)}</div><h3>${esc(title)}</h3>
    <p>${hint}</p><code>${esc(folderName(cat))}</code>
    <button class="btn" data-open-folder="${cat}">${icon('folder')}Open folder</button></div>`;
}

// ================= HOME =================
function renderHome() {
  const counts = {
    music: IOS ? 'Open DB Music' : `${S.lib.music.length} songs`, tv: `${S.lib.tv.length} videos${IptvView.count() ? ` · ${IptvView.count()} channels` : ''}`, photos: `${S.lib.photos.length} items`,
    edu: `${S.lib.edu.length} lessons${S.yt.length ? ' · ' + S.yt.length + ' lists' : ''}`, star: 'Tonight\'s sky',
    link: LinkView.homeCount(), store: StoreView.homeCount(), pdev: PdevView.homeCount(), map: MapView.homeCount(), wiki: WikiView.homeCount()
  };
  const h = new Date().getHours();
  const greet = h < 6 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  const recent = S.recent.filter(r => CATS[r.cat] && !(IOS && r.cat === 'music')).slice(0, 6);
  return `<div class="home">
    <div class="home-greet"><h1>${greet}<span>.</span></h1><p>${IOS ? 'Your music, films, lessons, memories, the night sky, saved pages and live TV — all in one base.' : 'Your music, films, lessons, memories, the night sky, saved pages and live TV — all in one base.'}</p></div>
    <div class="tiles">
      ${ORDER.map(k => `<button class="tile" style="--c:${CATS[k].color}" data-go="${k}">
        <div class="ic">${icon(CATS[k].icon)}</div><div class="nm">${CATS[k].label}</div><div class="ct">${counts[k]}</div></button>`).join('')}
    </div>
    ${recent.length ? `<div class="recent-strip"><h4>Jump back in</h4><div class="recent-row">
      ${recent.map(r => `<button class="chip-item" data-recent="${esc(r.path)}"><span class="sq" style="background:${CATS[r.cat].color}22;color:${CATS[r.cat].color}">${icon(CATS[r.cat].icon)}</span>${esc(r.name)}</button>`).join('')}
    </div></div>` : ''}
    <div class="home-foot"><div class="live"><span class="dot"></span><span>Watching <b>${esc(S.settings.rootPath)}</b></span></div></div>
  </div>`;
}

function renderGlobalSearch() {
  const groups = [
    ...(IOS ? [] : [['music', findSongs(S.lib.music)]]),
    ['tv', filterQ(S.lib.tv)], ['edu', filterQ(S.lib.edu, ['name', 'sub'])], ['photos', filterQ(S.lib.photos)]
  ].filter(g => g[1].length);
  const more = IOS ? '' : NicView.slot((groups.find(g => g[0] === 'music') || [0, []])[1].length);
  if (!groups.length) return more || `<div class="empty"><h3>No results for “${esc(S.query)}”</h3></div>`;
  return `<div class="page-head"><div><div class="eyebrow">Search</div><h1>“${esc(S.query)}”</h1></div></div>` +
    groups.map(([cat, items]) => `<div class="results-group"><div class="section-title">${CATS[cat].label}<small>${items.length} results</small></div>
      ${items.slice(0, 8).map(it => `<div class="result-row" data-open="${cat}" data-path="${esc(it.path)}">
        <div class="sq" ${it.type === 'video' ? `data-thumb="${esc(it.path)}"` : ''} style="${it.type === 'image' ? `background-image:url('${url(it.path)}')` : `color:${CATS[cat].color};background-color:${CATS[cat].color}1f`}">${cat === 'music' ? art(it) : it.type === 'image' || it.type === 'video' ? '' : icon(CATS[cat].icon)}</div>
        <div><b>${esc(it.title || it.name)}</b><span>${esc(it.artist || it.sub || it.folder || CATS[cat].label)}</span></div></div>`).join('')}</div>`).join('') + more;
}

// ================= MUSIC =================
function renderMusic() {
  const L = S.lib.music;
  const tab = S.tab.music;
  if (S.detail) return renderMusicDetail();
  if (tab === 'nicotine') return NicView.render();
  if (!L.length && S.query.trim()) return `<div class="page-head"><div><h1>Music</h1></div></div>` + NicView.slot(0);
  if (!L.length && tab !== 'playlists') return `<div class="page-head"><div><h1>Music</h1></div></div>` + emptyState('music', 'Your music library is empty', 'Drop .mp3 / .m4a / .flac files into your Music folder — they appear here instantly.');
  if (tab === 'home') return musicHome();
  if (tab === 'favorites') return musicFavorites();
  if (tab === 'stats') return musicStats();
  if (tab === 'dupes') return MusicDupes.render();
  if (tab === 'songs') {
    const list = findSongs(L);
    const total = list.reduce((a, t) => a + (t.duration || 0), 0);
    return `<div class="page-head"><div><div class="eyebrow">Library</div><h1>Songs</h1><div class="sub">${list.length} tracks · ${Math.round(total / 60)} min</div></div>
      <div class="btn-row">${S.query.trim() ? '' : MusicSort.button('songs')}<button class="btn" data-act="shuffle-all">${icon('shuffle')}Shuffle</button><button class="btn primary" data-act="play-all">${icon('play')}Play all</button></div></div>
      ${S.query.trim() ? songResults(list) : trackTable(list)}`;
  }
  if (tab === 'albums') {
    const g = MusicSort.albums([...groupBy(filterQ(L, ['album', 'artist', 'name']), t => t.album || 'Unknown Album')]);
    return `<div class="page-head"><div><div class="eyebrow">Library</div><h1>Albums</h1><div class="sub">${g.length} albums</div></div><div class="btn-row">${MusicSort.button('albums')}</div></div>
      <div class="cards">${g.map(([name, tr]) => { const c = tr.find(t => t.cover) || tr[0];
        return `<div class="card" data-detail="album" data-key="${esc(name)}"><div class="art">${art(c)}<div class="play-fab" data-play-group="album" data-key="${esc(name)}">${icon('play')}</div></div>
        <h4>${esc(name)}</h4><p>${esc(tr[0].artist || 'Unknown Artist')} · ${tr.length} songs</p></div>`; }).join('')}</div>`;
  }
  if (tab === 'artists') {
    const g = [...groupBy(filterQ(L, ['artist', 'name']), t => t.artist || 'Unknown Artist')].sort((a, b) => natural(a[0], b[0]));
    return `<div class="page-head"><div><div class="eyebrow">Library</div><h1>Artists</h1><div class="sub">${g.length} artists</div></div></div>
      <div class="cards">${g.map(([name, tr]) => { const c = tr.find(t => t.cover) || tr[0];
        return `<div class="card round" data-detail="artist" data-key="${esc(name)}"><div class="art">${art(c)}<button class="art-more" data-art-menu="${esc(name)}" title="Merge / rename artist">${icon('more')}</button></div><h4>${esc(name)}</h4><p>${tr.length} songs</p></div>`; }).join('')}</div>`;
  }
  if (tab === 'playlists') {
    return `<div class="page-head"><div><div class="eyebrow">Library</div><h1>Playlists</h1><div class="sub">${S.playlists.length} playlists</div></div>${S.playlists.length > 1 ? `<div class="btn-row">${MusicSort.button('playlists')}</div>` : ''}</div>
      ${smartRowHTML()}<div class="pl-list">
        <div class="pl-item new" data-act="new-playlist"><div class="mosaic">${icon('plus')}</div><div><h4>New playlist</h4><p>Create a collection</p></div></div>
        ${MusicSort.playlists(S.playlists).map(p => { const tr = p.tracks.map(findTrack).filter(Boolean);
          const covers = tr.slice(0, 4);
          return `<div class="pl-item" data-detail="playlist" data-key="${esc(p.id)}"><div class="mosaic ${p.cover ? 'has-cover' : ''}">${p.cover ? `<img src="${url(p.cover)}" alt="">` : covers.length ? covers.map(t => art(t)).join('') + '<div></div>'.repeat(Math.max(0, 4 - covers.length)) : `<div style="grid-column:span 2;display:grid;place-items:center;color:var(--music)">${icon('listMusic')}</div>`}</div>
          <div><h4>${esc(p.name)}</h4><p>${tr.length} songs · ${Math.round(tr.reduce((a, t) => a + (t.duration || 0), 0) / 60)} min</p></div></div>`; }).join('')}
      </div>`;
  }
  return '';
}
const songResults = (list) => (list.length ? trackTable(list) : '') + NicView.slot(list.length);   // + "not in your library, but you can download it"
const findTrack = (p) => S.lib.music.find(t => t.path === p);

function renderMusicDetail() {
  const { kind, key } = S.detail;
  if (kind === 'smart') return renderSmart(key);
  let tracks = [], title = key, sub = '', cover = null, eyebrow = kind;
  if (kind === 'album') { tracks = S.lib.music.filter(t => (t.album || 'Unknown Album') === key).sort((a, b) => (a.track || 0) - (b.track || 0)); sub = `${tracks[0]?.artist || ''} · ${tracks[0]?.year || ''} · ${tracks.length} songs`; }
  if (kind === 'artist') { tracks = S.lib.music.filter(t => (t.artist || 'Unknown Artist') === key); sub = `${tracks.length} songs · ${groupBy(tracks, t => t.album).size} albums`; }
  if (kind === 'playlist') { const p = S.playlists.find(p => p.id === key); title = p ? p.name : 'Playlist'; tracks = p ? p.tracks.map(findTrack).filter(Boolean) : []; sub = `${tracks.length} songs`; }
  cover = tracks.find(t => t.cover) || tracks[0];
  const pl = kind === 'playlist' ? S.playlists.find(p => p.id === key) : null;
  if (pl && pl.cover) cover = { cover: url(pl.cover) };
  const merged = kind === 'artist' ? Object.entries(S.settings.artistAliases || {}).filter(([, to]) => to === key).map(([f]) => f) : [];
  S._tint = { path: 'tint:' + kind + ':' + key, cover: cover && cover.cover, album: title, name: title };
  return `<div class="tint" id="tint"><i></i><i></i><i></i><i></i></div><button class="btn" data-act="back" style="margin-bottom:20px">${icon('left')}Back</button>
    <div class="hero-music"><div class="art" ${kind === 'artist' ? 'style="border-radius:50%"' : ''}>${art(cover || { name: title })}</div>
      <div><div class="eyebrow">${esc(eyebrow)}</div><h1>${esc(title)}</h1><div class="muted">${esc(sub)}</div>
      <div class="btn-row" style="margin-top:18px"><button class="btn primary" data-act="play-detail">${icon('play')}Play</button><button class="btn" data-act="shuffle-detail">${icon('shuffle')}Shuffle</button>${tracks.length > 1 ? MusicSort.button(kind) : ''}
      ${kind === 'playlist' ? `<button class="btn" data-act="pl-cover">${icon('photos')}Cover</button>${pl && pl.cover ? `<button class="btn" data-act="pl-cover-rm">${icon('x')}Remove cover</button>` : ''}<button class="btn" data-act="pl-rename">${icon('pencil')}Rename</button><button class="btn" data-act="delete-playlist">${icon('trash')}Delete</button>` : ''}
      ${kind === 'artist' ? `<button class="btn" data-art-menu="${esc(key)}">${icon('merge')}Merge / rename</button>` : ''}</div>
      ${merged.length ? `<div class="merged-chips"><span>Includes</span>${merged.map(m => `<button class="chip" data-unmerge="${esc(m)}" title="Separate again">${esc(m)}${icon('x')}</button>`).join('')}</div>` : ''}</div></div>
    ${tracks.length ? trackTable(tracks, kind === 'playlist') : `<div class="empty"><h3>No songs yet</h3><p>Use the ··· menu on any song to add it here.</p></div>`}`;
}
function detailTracks() { return MusicSort.tracks(detailTracks0(), S.detail.kind); }
function detailTracks0() {
  const { kind, key } = S.detail;
  if (kind === 'smart') return smartTracks(key);
  if (kind === 'album') return S.lib.music.filter(t => (t.album || 'Unknown Album') === key).sort((a, b) => (a.track || 0) - (b.track || 0));
  if (kind === 'artist') return S.lib.music.filter(t => (t.artist || 'Unknown Artist') === key);
  const p = S.playlists.find(p => p.id === key); return p ? p.tracks.map(findTrack).filter(Boolean) : [];
}

function trackTable(list, inPlaylist = false) {
  const c = MusicSort.ctx(), sorts = c && !(c === 'songs' && S.query.trim());   // search results stay in best-match order
  if (sorts) list = MusicSort.tracks(list, c);
  S._lastList = list;
  const cur = sorts ? MusicSort.get(c) : null;
  const th = (key, label, cls = '') => { const on = cur && cur.key === key; return `<th class="${sorts ? 'sortable' : ''} ${cls} ${on ? 'sorted' : ''}" ${sorts ? `data-sort="${key}"` : ''}>${label}${on ? `<span class="arr">${cur.dir === 'asc' ? '▲' : '▼'}</span>` : ''}</th>`; };
  return `<table class="tracks"><thead><tr><th class="n ${sorts ? 'sortable' : ''}" ${sorts ? 'data-sort="none" title="Default order"' : ''}>#</th><th class="cv"></th>${th('title', 'Title')}${th('artist', 'Artist')}${th('album', 'Album')}<th class="fv"></th>${th('dur', 'Time', 'dur')}<th class="more"></th></tr></thead><tbody>
    ${list.map((t, i) => `<tr class="row" data-track="${i}" data-path="${esc(t.path)}">
      <td class="n">${i + 1}</td><td class="cv"><div class="c">${art(t)}</div></td>
      <td class="t">${esc(t.title || t.name)}</td><td class="muted">${esc(t.artist || 'Unknown Artist')}</td><td class="muted">${esc(t.album || '—')}</td><td class="fv">${favBtn(t.path)}</td>
      <td class="dur">${fmtTime(t.duration)}</td><td class="more"><button data-menu="${i}" ${inPlaylist ? 'data-inpl="1"' : ''}>${icon('more')}</button></td></tr>`).join('')}
  </tbody></table>`;
}

// ---------- Player ----------
// order: çalma sırası (queue indeksleri). Shuffle açıkken her şarkı bir turda tam bir kez çalınır.
const P = { queue: [], order: [], pos: -1, idx: -1, shuffle: false, repeat: false };
const audio = () => AU[auCur];
const shuffled = (arr) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
function buildOrder(startIdx) {
  const n = P.queue.length, all = [...Array(n).keys()];
  if (!P.shuffle) { P.order = all; P.pos = Math.max(0, startIdx); }
  else { const rest = shuffled(all.filter(i => i !== startIdx)); P.order = startIdx >= 0 ? [startIdx, ...rest] : rest; P.pos = 0; }
  P.idx = P.order[P.pos];
}
function newShuffleCycle(lastIdx) {   // tur bitti: yeniden karıştır, ilk şarkı az önce bitenle aynı olmasın
  let o = shuffled([...Array(P.queue.length).keys()]);
  if (o.length > 1 && o[0] === lastIdx) { const k = 1 + Math.floor(Math.random() * (o.length - 1)); [o[0], o[k]] = [o[k], o[0]]; }
  P.order = o; P.pos = 0;
}
function initPlayer() {
  initSound();
  for (const a of AU) {
    const live = () => a === audio();
    a.addEventListener('timeupdate', () => { if (!live()) return; updatePlayerBar(); extrasTick(a); npReport(); });
    a.addEventListener('play', () => { if (!live()) return; phoneOnDesktopPlay(); npReport(true); renderPlayer(); syncFull(); resumeCtx(); if (navigator.mediaSession) navigator.mediaSession.playbackState = 'playing'; });
    a.addEventListener('pause', () => { if (!live()) return; npReport(true); if (XF.on) cancelXfade(); renderPlayer(); syncFull(); if (navigator.mediaSession) navigator.mediaSession.playbackState = 'paused'; });
    a.addEventListener('ended', () => { if (!live()) return; if (sleepOnEnded()) return; if (P.repeat) { a.currentTime = 0; a.play(); } else nextTrack(); });
    a.addEventListener('loadedmetadata', () => { if (live()) updatePlayerBar(); });
  }
  initMediaSession();
  initFull();
}
function playQueue(list, idx = 0) {
  P.queue = list.slice();
  buildOrder(Math.max(0, Math.min(idx, P.queue.length - 1)));
  loadTrack();
}
function loadTrack() {
  const t = P.queue[P.idx]; if (!t) return;
  cancelXfade(); beforeLoadSound();
  const a = audio(); FX[auCur] = 1; applyVol(auCur); a.src = url(t.path); a.play().catch(() => {});
  trackChanged(t);
}
// Parça değişince (normal geçiş ya da crossfade) ortak işler
function trackChanged(t) {
  setMediaSession(t); statsOnTrack(t); npReport(true);
  api.addRecent({ path: t.path, name: t.title || t.name, cat: 'music' });
  renderPlayer(); updatePlayingRows(); renderFull();
}
function nextTrack() {
  if (!P.queue.length) return;
  if (P.pos + 1 < P.order.length) P.pos++;
  else if (P.shuffle) newShuffleCycle(P.order[P.pos]);
  else P.pos = 0;
  P.idx = P.order[P.pos]; loadTrack();
}
function prevTrack() {
  if (!P.queue.length) return;
  const a = audio(); if (a.currentTime > 3) { a.currentTime = 0; return; }
  if (P.pos > 0) P.pos--;
  else if (!P.shuffle) P.pos = P.order.length - 1;
  else { a.currentTime = 0; return; }
  P.idx = P.order[P.pos]; loadTrack();
}
function playNext(track) {
  if (!P.queue.length) { playQueue([track], 0); return; }
  P.queue.push(track); P.order.splice(P.pos + 1, 0, P.queue.length - 1);
  renderFull(); toast('music', 'Playing next', track.title || track.name);
}
// OS medya entegrasyonu: Linux'ta MPRIS (KDE/GNOME medya widget'ı + klavye medya tuşları), Windows'ta SMTC
function initMediaSession() {
  const ms = navigator.mediaSession; if (!ms) return;
  const set = (n, f) => { try { ms.setActionHandler(n, f); } catch (_) {} };
  set('play', () => { if (P.queue.length) audio().play(); });
  set('pause', () => audio().pause());
  set('stop', () => audio().pause());
  set('nexttrack', () => nextTrack());
  set('previoustrack', () => prevTrack());
  set('seekto', (d) => { if (d.seekTime != null) { audio().currentTime = d.seekTime; npReport(true); } });
  set('seekforward', () => { const a = audio(); a.currentTime = Math.min(a.duration || 1e9, a.currentTime + 10); });
  set('seekbackward', () => { const a = audio(); a.currentTime = Math.max(0, a.currentTime - 10); });
}
function setMediaSession(t) {
  const ms = navigator.mediaSession; if (!ms || !window.MediaMetadata) return;
  const art = t.cover ? [{ src: coverSrc(t.cover), sizes: '512x512' }] : [];
  ms.metadata = new MediaMetadata({ title: t.title || t.name, artist: t.artist || 'Unknown Artist', album: t.album || '', artwork: art });
}
// Klavye medya tuşları (Windows globalShortcut'tan gelir; diğer platformlarda MediaSession)
let lastMK = 0;
// The iPhone app hands a song over ("Play on computer"). A song it just uploaded may need
// a moment to show up in the library, so look again a few times.
async function remotePlay(d, tries = 0) {
  const paths = (d && d.paths) || [];
  const list = paths.map(findTrack).filter(Boolean);
  if (!list.length || !findTrack(paths[0])) {
    if (tries < 6) { setTimeout(() => remotePlay(d, tries + 1), 1000); return; }
    toast('music', 'From iPhone', 'That song is not in the library yet');
    return;
  }
  playQueue(list, 0);
  const pos = +d.position || 0;
  if (pos > 1) { const a = audio(); a.addEventListener('loadedmetadata', () => { try { a.currentTime = pos; } catch (e) {} }, { once: true }); }
  toast('music', 'Playing from iPhone', list[0].title || list[0].name);
}
// "Hey Dot" on the home hub (the A12): cmd.music.play {query?}, .pause, .next, .previous, .volume {delta}
const hubFold = (s) => String(s || '').toLocaleLowerCase('tr').replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
function hubFind(query) {
  const words = hubFold(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  const hits = (S.lib.music || []).filter(t => {
    const hay = ' ' + hubFold([t.title || t.name, t.artist, t.album].join(' ')) + ' ';
    return words.every(w => hay.includes(w));
  });
  const q = hubFold(query);
  // The artist or title said in full first.
  return hits.sort((a, b) => (hubFold(b.artist) === q || hubFold(b.title) === q) - (hubFold(a.artist) === q || hubFold(a.title) === q));
}
function hubCmd(c) {
  const kind = c && c.kind, d = (c && c.data) || {};
  if (kind === 'cmd.music.play') {
    if (d.query) {
      const list = hubFind(d.query);
      if (list.length) { playQueue(list, 0); toast('music', 'Hey Dot', `${list[0].title || list[0].name} · ${list.length} song${list.length > 1 ? 's' : ''}`); }
      else toast('music', 'Hey Dot', `Nothing found for “${d.query}”`);
      return;
    }
    if (P.queue.length) { npCommand('play'); return; }
    const all = (favTracks().length ? favTracks() : (S.lib.music || [])).slice();
    for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
    if (all.length) playQueue(all, 0);
    return;
  }
  if (kind === 'cmd.music.pause') npCommand('pause');
  else if (kind === 'cmd.music.next') npCommand('next');
  else if (kind === 'cmd.music.previous') npCommand('prev');
  else if (kind === 'cmd.music.volume') {
    const v = Math.max(0, Math.min(1, userVol() + (+d.delta || 0) / 100));
    setUserVolume(v); api.saveSettings({ volume: v }); renderPlayer();
    toast('music', 'Hey Dot', `Volume ${Math.round(v * 100)}%`);
  }
}
function mediaKey(k) {
  const n = Date.now(); if (!String(k).startsWith('seek:') && n - lastMK < 250) return; lastMK = n;
  npCommand(k);
}
function renderPlayer() {
  OsMenu.update();
  const t = P.queue[P.idx], el = $('#player');
  // The iPhone or the TV is the one playing (DB Music): the bar shows and controls it.
  if (activeRemote() && (!t || audio().paused)) { renderPhoneBar(); return; }
  el.classList.remove('phone');
  if (!t) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  const a = audio();
  el.innerHTML = `
    <div class="np" data-p="expand" title="Open full player"><div class="c">${art(t)}${a.paused ? '' : '<div class="eqbars"><i></i><i></i><i></i><i></i></div>'}</div><div class="meta"><b>${esc(t.title || t.name)}</b><span class="np-artist" data-np-artist="${esc(t.artist || 'Unknown Artist')}" title="Open artist page">${esc(t.artist || 'Unknown Artist')}</span></div>${favBtn(t.path, 'np-fav')}</div>
    <div class="ctl"><div class="btns">
      <button class="${P.shuffle ? 'on' : ''}" data-p="shuffle" title="Shuffle">${icon('shuffle')}</button>
      <button data-p="prev" title="Previous">${icon('prev')}</button>
      <button class="pp" data-p="toggle">${icon(a.paused ? 'play' : 'pause')}</button>
      <button data-p="next" title="Next">${icon('next')}</button>
      <button class="${P.repeat ? 'on' : ''}" data-p="repeat" title="Repeat">${icon('repeat')}</button></div>
      <div class="bar"><span id="pCur">0:00</span><input type="range" id="pSeek" min="0" max="1000" value="0"><span id="pDur">${fmtTime(t.duration)}</span></div></div>
    <div class="vol"><button class="exp ${SL.mode ? 'on' : ''}" data-p="sleep" title="Sleep timer">${icon('moon')}</button><button class="exp" data-p="sound" title="Crossfade &amp; equalizer">${icon('sliders')}</button><button class="exp ${phoneSeen() || TV.list.some(tvSeen) ? 'on' : ''}" data-p="devices" title="Devices — play on this computer, the iPhone or the TV">${icon('phone')}</button>${window.__TAURI__ ? `<button class="exp" data-p="mini" title="Mini player">${icon('minimize')}</button>` : ''}<button class="exp" data-p="expand" title="${FP.open ? 'Close full player' : 'Open full player'}">${icon(FP.open ? 'chevDown' : 'maximize')}</button>${icon('volume')}<input type="range" id="pVol" min="0" max="100" value="${Math.round(userVol() * 100)}" style="--p:${userVol() * 100}%"></div>`;
  $$('[data-p]', el).forEach(b => b.onclick = (e) => {
    e.stopPropagation();
    const k = b.dataset.p;
    if (k === 'toggle') a.paused ? a.play() : a.pause();
    if (k === 'next') nextTrack(); if (k === 'prev') prevTrack();
    if (k === 'shuffle') { P.shuffle = !P.shuffle; buildOrder(P.idx); renderPlayer(); renderFull(); }
    if (k === 'repeat') { P.repeat = !P.repeat; renderPlayer(); }
    if (k === 'expand') toggleFull();
    if (k === 'sleep') openSleepModal();
    if (k === 'sound') openSoundModal();
    if (k === 'devices') openDevicesModal();
    if (k === 'mini') openMini();
  });
  $$('[data-np-artist]', el).forEach(b => b.onclick = (e) => { e.stopPropagation(); openArtist(b.dataset.npArtist); });
  const seek = $('#pSeek', el);
  seek.oninput = () => { if (a.duration) a.currentTime = (seek.value / 1000) * a.duration; };
  seek.onchange = () => npReport(true);
  const vol = $('#pVol', el);
  vol.oninput = () => { setUserVolume(vol.value / 100); vol.style.setProperty('--p', vol.value + '%'); };
  vol.onchange = () => api.saveSettings({ volume: userVol() });
  updatePlayerBar();
}
function updatePlayerBar() {
  const a = audio(), seek = $('#pSeek');
  if (!seek) return;
  const p = a.duration ? (a.currentTime / a.duration) : 0;
  if (document.activeElement !== seek) seek.value = Math.round(p * 1000);
  seek.style.setProperty('--p', (p * 100) + '%');
  $('#pCur').textContent = fmtTime(a.currentTime);
  if (a.duration) $('#pDur').textContent = fmtTime(a.duration);
}
// ---------- iPhone and TV as other devices (DB Music, like Spotify Connect) ----------
// They report what they play every second or two (phone-state, tv-state). While one of them is
// the active device the player bar follows it; its buttons and seek go back to it as commands.
const PH = { s: null, at: 0, lastPlaying: 0, deskPlayed: 0, key: '' };
/** Every other device: { kind, o (its state: s, at, lastPlaying), name, ic, cmd(k) }. */
function remotes() {
  return [{ kind: 'phone', o: PH, name: (PH.s && PH.s.device) || 'iPhone', ic: 'phone', cmd: (k) => api.phoneCmd(k), ttl: 6000 }]
    .concat(TV.list.map(t => ({ kind: 'tv', o: t, name: t.name || 'TV', ic: 'tvset', cmd: (k) => api.tvCmd(t.id, k), ttl: 8000 })));
}
/** The device the bar follows: one that is on and has played since the computer last did; the latest wins. */
function activeRemote() {
  let best = null;
  for (const r of remotes()) {
    const o = r.o;
    if (!o.s || !o.s.active || Date.now() - o.at > r.ttl || (o.lastPlaying || 0) < PH.deskPlayed) continue;
    if (!best || (o.lastPlaying || 0) > (best.o.lastPlaying || 0)) best = r;
  }
  return best;
}
function phoneActive() { const r = activeRemote(); return !!r && r.kind === 'phone'; }
/** A device reported: repaint the bar when it is (or stops being) the one the bar follows. */
function remoteChanged(o, s, was) {
  if (s.active && s.playing) o.lastPlaying = Date.now();
  const key = [s.id || 'phone', s.title, s.artist, s.playing, s.pcId].join('|');
  const now = activeRemote();
  if (now) {
    if (now !== was && (!was || now.o !== was.o) || key !== PH.key || !document.querySelector('#player.phone')) renderPlayer(); else updatePhoneBar();
  } else if (was) renderPlayer();
  if (now && now.o === o) PH.key = key;
}
function onPhoneState(s) {
  const was = activeRemote();
  PH.s = s; PH.at = Date.now();
  remoteChanged(PH, s, was);
}
// Music started on the computer: it becomes the active device; the phone follows along, a TV pauses.
function phoneOnDesktopPlay() {
  PH.deskPlayed = Date.now();
  if (PH.s && PH.s.active && Date.now() - PH.at < 6000 && api.phoneCmd) api.phoneCmd('follow');
  for (const t of TV.list) if (tvSeen(t) && t.s.playing && api.tvCmd) { api.tvCmd(t.id, 'pause'); t.s = { ...t.s, playing: false }; }
}
function remotePos(r) {
  const s = r && r.o.s; if (!s) return 0;
  const p = (+s.position || 0) + (s.playing ? (Date.now() - r.o.at) / 1000 : 0);
  return s.duration ? Math.min(p, s.duration) : p;
}
function remoteTrack(r) {
  const id = r && r.o.s && r.o.s.pcId; if (!id) return null;
  try {
    const b = id.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b + '='.repeat((4 - b.length % 4) % 4));
    return findTrack(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))));
  } catch (e) { return null; }
}
function renderPhoneBar() {
  const r = activeRemote(), el = $('#player'); if (!r) return;
  const s = r.o.s, t = remoteTrack(r), name = r.name;
  el.classList.remove('hidden'); el.classList.add('phone');
  el.innerHTML = `
    <div class="np"><div class="c">${t ? art(t) : `<div style="display:grid;place-items:center;width:100%;height:100%;color:var(--music)">${icon(r.ic)}</div>`}</div><div class="meta"><b>${esc(s.title || name)}</b><span style="color:var(--music);display:flex;align-items:center;gap:5px">${icon(r.ic)}${esc(name)}${s.artist ? ' · ' + esc(s.artist) : ''}</span></div></div>
    <div class="ctl"><div class="btns">
      <button data-ph="prev" title="Previous">${icon('prev')}</button>
      <button class="pp" data-ph="toggle">${icon(s.playing ? 'pause' : 'play')}</button>
      <button data-ph="next" title="Next">${icon('next')}</button></div>
      <div class="bar"><span id="pCur">0:00</span><input type="range" id="pSeek" min="0" max="1000" value="0"><span id="pDur">${fmtTime(s.duration || 0)}</span></div></div>
    <div class="vol"><button class="exp on" data-ph="devices" title="Devices · playing on ${esc(name)}">${icon(r.ic)}</button><button class="btn" data-ph="here" title="Continue on this computer from the same second">${icon('monitor')}Play here</button></div>`;
  el.querySelectorAll('[data-ph]').forEach(b => b.onclick = (e) => {
    e.stopPropagation();
    const k = b.dataset.ph;
    if (k === 'devices') { openDevicesModal(); return; }
    if (k === 'here') { r.cmd('handoff'); toast('music', name, 'Moving the music to this computer…'); return; }
    if (k === 'toggle') { r.o.s = { ...s, position: remotePos(r), playing: !s.playing }; r.o.at = Date.now(); if (r.o.s.playing) r.o.lastPlaying = Date.now(); renderPhoneBar(); }
    r.cmd(k);
  });
  const seek = el.querySelector('#pSeek');
  seek.onchange = () => {
    const d = +r.o.s.duration || 0; if (!d) return;
    const t2 = seek.value / 1000 * d;
    r.o.s = { ...r.o.s, position: t2 }; r.o.at = Date.now();
    r.cmd('seek:' + t2.toFixed(1));
  };
  updatePhoneBar();
}
function updatePhoneBar() {
  const r = activeRemote(), seek = document.querySelector('#pSeek'); if (!r || !seek) return;
  const s = r.o.s, d = +s.duration || 0, p = remotePos(r), f = d ? p / d : 0;
  if (document.activeElement !== seek) seek.value = Math.round(f * 1000);
  seek.style.setProperty('--p', (f * 100) + '%');
  document.querySelector('#pCur').textContent = fmtTime(p);
  document.querySelector('#pDur').textContent = fmtTime(d);
}
setInterval(() => {
  if (!document.querySelector('#player.phone')) return;
  if (!activeRemote()) renderPlayer(); else updatePhoneBar();
}, 500);

// ---------- TVs as devices (DB Music on the TV) ----------
// A signed-in TV reports what it plays every second or two (tv-state). TVs seen once stay in the
// list, so a TV that is off shows as off instead of disappearing.
const TV = { list: (() => { try { return JSON.parse(localStorage.getItem('db.tvs')) || []; } catch { return []; } })().map(t => ({ id: t.id, name: t.name, s: null, at: 0 })) };
function tvSeen(t) { return !!t.s && Date.now() - t.at < 8000; }
function onTvState(s) {
  let t = TV.list.find(x => x.id === s.id);
  if (!t) {
    // the app installed again on the same TV gets a new id: it takes the old, silent row over
    TV.list = TV.list.filter(x => x.name !== s.name || tvSeen(x)).slice(-5);
    TV.list.push(t = { id: s.id });
  }
  const changed = t.name !== s.name, was = activeRemote();
  t.name = s.name || 'TV'; t.s = s; t.at = Date.now();
  remoteChanged(t, s, was);
  if (changed) try { localStorage.setItem('db.tvs', JSON.stringify(TV.list.map(x => ({ id: x.id, name: x.name })))); } catch {}
}

// ---------- Devices: this computer, the iPhone and the TV (DB Music), controlled from here ----------
function phoneSeen() { return !!(PH.s && Date.now() - PH.at < 6000); }
function pathId(p) {
  const bytes = new TextEncoder().encode(p);
  let bin = ''; bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function openDevicesModal() {
  const bg = exModal('<div data-dev-body></div>', 'devices');
  const body = $('[data-dev-body]', bg);
  const paint = () => {
    const t = P.queue[P.idx], a = audio();
    const deskPlaying = !!(t && !a.paused);
    const seen = phoneSeen(), s = PH.s || {};
    const phonePlaying = seen && s.active && s.playing;
    const row = (ic, name, sub, on, btns) => `<div class="dev-row${on ? ' on' : ''}"><div class="dev-ic">${icon(ic)}</div><div class="dev-meta"><b>${esc(name)}</b><span>${sub}</span></div><div class="dev-btns">${btns}</div></div>`;
    const ctl = (who, playing) => `<button class="btn" data-d="${who}:prev" title="Previous">${icon('prev')}</button><button class="btn" data-d="${who}:toggle" title="Play / pause">${icon(playing ? 'pause' : 'play')}</button><button class="btn" data-d="${who}:next" title="Next">${icon('next')}</button>`;
    const deskSub = t ? `${deskPlaying ? 'Playing' : 'Paused'} · ${esc(t.title || '')}${t.artist ? ' — ' + esc(t.artist) : ''}` : 'Nothing playing';
    const phoneSub = !seen ? 'Not connected' : (s.active ? `${s.playing ? 'Playing' : 'Paused'} · ${esc(s.title || '')}${s.artist ? ' — ' + esc(s.artist) : ''}` : 'Connected · idle');
    const tvs = TV.list.length ? TV.list : [{ id: '', name: 'Samsung TV', s: null, at: 0 }];
    const tvRows = tvs.map(v => {
      const on = tvSeen(v), x = v.s || {};
      const sub = !on ? (v.id ? 'Off · open DB Music on the TV' : 'Not connected')
        : x.active ? `${x.playing ? 'Playing' : 'Paused'} · ${esc(x.title || '')}${x.artist ? ' — ' + esc(x.artist) : ''}` : 'Connected · idle';
      return row('tvset', v.name, sub, on && x.active && x.playing, on && x.active ? ctl('tv/' + v.id, x.playing) : '');
    }).join('');
    const tvOn = tvs.filter(tvSeen), many = tvOn.length > 1;
    const tvActs = tvOn.map(v => (t ? `<button class="btn" data-d="toTv:${esc(v.id)}">${icon('tvset')}Play on ${esc(many ? v.name : 'TV')}</button>` : '')
      + (v.s.active ? `<button class="btn" data-d="fromTv:${esc(v.id)}">${icon('monitor')}Bring from ${esc(many ? v.name : 'TV')}</button>` : '')).join('');
    body.innerHTML = `<h2>Devices</h2><div class="sub">Pick where the music plays. It moves over from the same second.</div>
      <div class="dev-list">
        ${row('monitor', 'This computer', deskSub, deskPlaying, t ? ctl('desk', deskPlaying) : '')}
        ${tvRows}
        ${row('phone', (s.device || 'iPhone'), phoneSub, phonePlaying, seen && s.active ? ctl('phone', s.playing) : '')}
      </div>
      <div class="actions">
        ${seen && t ? `<button class="btn" data-d="toPhone">${icon('phone')}Play on iPhone</button>` : ''}
        ${seen && s.active && s.title ? `<button class="btn" data-d="toDesk">${icon('monitor')}Play here</button>` : ''}
        ${tvActs}
        <button class="btn primary" data-d="close">Close</button></div>
      ${TV.list.length ? '' : `<div class="hint" style="margin-top:10px">TV: open DB Music on the TV and sign in once with this computer's profile name and password. Phone access must be on, same network.</div>`}
      ${seen ? '' : `<div class="hint" style="margin-top:10px">Open DB Music on the iPhone and sign in with this computer's account. Phone access must be on (Settings → Phone access), same Wi-Fi.</div>`}`;
    $$('[data-d]', body).forEach(b => b.onclick = () => {
      const k = b.dataset.d;
      if (k === 'close') { bg.remove(); return; }
      if (k === 'toPhone') {
        const t2 = P.queue[P.idx]; if (!t2) return;
        const a2 = audio();
        api.phoneCmd('takeover:' + pathId(t2.path) + ':' + (a2.currentTime || 0).toFixed(1));
        a2.pause();
        toast('music', 'iPhone', 'Moving the music to the iPhone…');
        bg.remove(); return;
      }
      if (k === 'toDesk') { api.phoneCmd('handoff'); toast('music', 'iPhone', 'Moving the music to this computer…'); bg.remove(); return; }
      if (k.startsWith('toTv:')) {
        const t2 = P.queue[P.idx]; if (!t2) return;
        const a2 = audio();
        api.tvCmd(k.slice(5), 'takeover:' + pathId(t2.path) + ':' + (a2.currentTime || 0).toFixed(1));
        a2.pause();
        toast('music', 'TV', 'Moving the music to the TV…');
        bg.remove(); return;
      }
      if (k.startsWith('fromTv:')) { api.tvCmd(k.slice(7), 'handoff'); toast('music', 'TV', 'Moving the music to this computer…'); bg.remove(); return; }
      const [who, cmd] = k.split(':');
      if (who === 'desk') {
        const a2 = audio();
        if (cmd === 'toggle') a2.paused ? a2.play() : a2.pause();
        if (cmd === 'next') nextTrack(); if (cmd === 'prev') prevTrack();
      } else if (who.startsWith('tv/')) {
        const v = TV.list.find(x => x.id === who.slice(3));
        if (cmd === 'toggle' && v && v.s) { const r = remotes().find(x => x.o === v); v.s = { ...v.s, position: remotePos(r), playing: !v.s.playing }; v.at = Date.now(); if (v.s.playing) v.lastPlaying = Date.now(); }
        api.tvCmd(who.slice(3), cmd);
      } else {
        if (cmd === 'toggle' && PH.s) { PH.s = { ...PH.s, position: remotePos(remotes()[0]), playing: !PH.s.playing }; PH.at = Date.now(); }
        api.phoneCmd(cmd);
      }
      setTimeout(paint, 150);
    });
  };
  paint();
  const timer = setInterval(() => { if (!document.body.contains(bg)) { clearInterval(timer); return; } paint(); }, 1000);
}

function updatePlayingRows() {
  const cur = P.queue[P.idx];
  $$('.tracks tr.row').forEach(r => {
    const on = cur && r.dataset.path === cur.path;
    r.classList.toggle('playing', !!on);
    const n = $('.n', r);
    if (n) n.innerHTML = on && !audio().paused ? '<span class="eq"><i></i><i></i><i></i></span>' : (+r.dataset.track + 1);
  });
}

// ---------- Tam ekran oynatıcı (Now Playing) ----------
// Kapaktaki baskın renkler çıkarılır; arka planda bu renklerle yavaşça hareket eden bulanık ışıklar oynar.
const FP = { open: false, tab: 'queue', el: null, lastPath: null };
function initFull() {
  const el = document.createElement('div');
  el.id = 'fullPlayer'; el.className = 'fp paused';
  el.innerHTML = `<div class="fp-bg"><i class="b1"></i><i class="b2"></i><i class="b3"></i><i class="b4"></i></div><div class="fp-shade"></div>
    <header class="fp-top"><button class="fp-close" data-fp="close" title="Close (Esc)">${icon('chevDown')}</button><span>Now playing</span><div class="fp-tools"><button class="fp-panel-btn ${SL.mode ? 'on' : ''}" data-fp="sleep" title="Sleep timer">${icon('moon')}<em data-sleep-lbl></em></button><button class="fp-panel-btn" data-fp="sound" title="Crossfade &amp; equalizer">${icon('sliders')}</button><button class="fp-panel-btn" data-fp="panel" title="Hide / show list">${icon('listMusic')}</button></div></header>
    <div class="fp-main">
      <section class="fp-left"><div class="fp-cover" id="fpCover"></div><div class="fp-meta" id="fpMeta"></div></section>
      <aside class="fp-right"><nav class="fp-tabs"><button data-fp-tab="queue">Up next</button><button data-fp-tab="lyrics" id="fpTabLy" class="off">Lyrics</button><button data-fp-tab="about">About</button></nav><div class="fp-list" id="fpList"></div></aside>
    </div>`;
  document.body.appendChild(el);
  FP.el = el;
  try { FP.hidePanel = localStorage.getItem('fpHidePanel') === '1'; } catch {}
  el.classList.toggle('nopanel', FP.hidePanel);
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-fp],[data-fp-tab],[data-fp-jump],[data-fp-folder],[data-fp-artist]'); if (!b) return;
    if (b.dataset.fp === 'close') toggleFull(false);
    if (b.dataset.fp === 'panel') togglePanel();
    if (b.dataset.fp === 'sleep') openSleepModal();
    if (b.dataset.fp === 'sound') openSoundModal();
    if (b.dataset.fpArtist !== undefined) openArtist(b.dataset.fpArtist);
    if (b.dataset.fpTab) { FP.tab = b.dataset.fpTab; renderFull(); }
    if (b.dataset.fpJump && !e.target.closest('.fp-grip')) { P.pos = +b.dataset.fpJump; P.idx = P.order[P.pos]; loadTrack(); }
    if (b.dataset.fpFolder) api.showInFolder(b.dataset.fpFolder);
  });
}
function togglePanel(force) {
  FP.hidePanel = force === undefined ? !FP.hidePanel : force;
  FP.el.classList.toggle('nopanel', FP.hidePanel);
  try { localStorage.setItem('fpHidePanel', FP.hidePanel ? '1' : '0'); } catch {}
}
// Sanatçı sayfasını aç (tam ekran oynatıcıyı kapatır, Music > Artists > sanatçı detayı)
function openArtist(name) {
  name = name || 'Unknown Artist';
  if (FP.open) toggleFull(false);
  go('music', 'artists');
  S.detail = { kind: 'artist', key: name };
  render();
  $('#main').scrollTop = 0;
}
function toggleFull(force) {
  const want = force === undefined ? !FP.open : force;
  if (want && !P.queue[P.idx]) return;
  FP.open = want;
  FP.el.classList.toggle('open', want);
  $('#player').classList.toggle('fp-on', want);
  if (want) renderFull();
  renderPlayer();
}
function syncFull() { if (FP.el) FP.el.classList.toggle('paused', audio().paused); }

const palCache = new Map();
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  let h = 0, s = 0;
  if (d) { s = d / (1 - Math.abs(2 * l - 1)); h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60; if (h < 0) h += 360; }
  return [h, s, l];
}
const hslCss = (h, s, l) => `hsl(${Math.round((h + 360) % 360)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`;
function extractPalette(src) {
  return new Promise(res => {
    const im = new Image();
    im.crossOrigin = 'anonymous';
    im.onload = () => {
      try {
        const N = 48, c = document.createElement('canvas'); c.width = c.height = N;
        const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0, N, N);
        const d = x.getImageData(0, 0, N, N).data, bins = new Map();
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2]; if (d[i + 3] < 128) continue;
          const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 510, sat = (mx - mn) / (mx + 1);
          const w = (0.25 + sat * 1.6) * (l < 0.1 || l > 0.94 ? 0.2 : 1);
          const k = (r >> 5) << 6 | (g >> 5) << 3 | (b >> 5);
          const e = bins.get(k) || { r: 0, g: 0, b: 0, w: 0, n: 0 };
          e.r += r; e.g += g; e.b += b; e.w += w; e.n++; bins.set(k, e);
        }
        const list = [...bins.values()].sort((a, b) => b.w - a.w).map(e => [e.r / e.n, e.g / e.n, e.b / e.n]);
        const pick = [];
        for (const c1 of list) { if (pick.every(p => Math.hypot(p[0] - c1[0], p[1] - c1[1], p[2] - c1[2]) > 70)) pick.push(c1); if (pick.length === 4) break; }
        if (!pick.length) return res(null);
        const cols = pick.map(([r, g, b]) => { const [h, s, l] = rgbToHsl(r, g, b); return [h, s < 0.12 ? s : Math.min(0.85, Math.max(0.5, s)), Math.min(0.58, Math.max(0.3, l))]; });
        while (cols.length < 4) { const [h, s, l] = cols[cols.length % pick.length]; cols.push([h + 28 * cols.length, s, l]); }
        res(cols.map(c => hslCss(...c)));
      } catch { res(null); }
    };
    im.onerror = () => res(null);
    im.src = src;
  });
}
async function paletteFor(t) {
  const key = t.path;
  if (palCache.has(key)) return palCache.get(key);
  let cols = t.cover ? await extractPalette(coverSrc(t.cover)) : null;
  if (!cols) cols = GenCover.colors(t);
  palCache.set(key, cols);
  return cols;
}
function applyPalette(cols) {
  if (!FP.el) return;
  $$('.fp-bg i', FP.el).forEach((el, i) => { el.style.backgroundColor = cols[i % cols.length]; });
  FP.el.style.setProperty('--glow', cols[0]);
  document.documentElement.style.setProperty('--np', cols[0]);
  document.documentElement.style.setProperty('--np2', cols[1] || cols[0]);
}
function renderFull() {
  if (!FP.el) return;
  const t = P.queue[P.idx];
  if (!t) { if (FP.open) toggleFull(false); return; }
  syncFull();
  if (FP.lastPath !== t.path) {
    FP.lastPath = t.path;
    $('#fpCover').innerHTML = art(t);
    if (FP.tab === 'lyrics') $('#fpList').scrollTop = 0;
    LY.cur = -1; lyricsLoad(t);
    $('#fpMeta').innerHTML = `<div class="fp-title-row"><h2>${esc(t.title || t.name)}</h2>${favBtn(t.path, 'fp-fav')}</div><p><span class="fp-artist" data-fp-artist="${esc(t.artist || 'Unknown Artist')}" title="Open artist page">${esc(t.artist || 'Unknown Artist')}</span>${t.album ? ' · ' + esc(t.album) : ''}${t.year ? ' · ' + esc(t.year) : ''}</p>`;
    paletteFor(t).then(cols => { if (P.queue[P.idx] === t) applyPalette(cols); });
  }
  // The chosen tab stays on song change: Lyrics waits for (or says there are none for) the new song.
  $('#fpTabLy').classList.toggle('off', LY.state !== 'ok' && FP.tab !== 'lyrics');
  $$('.fp-tabs button', FP.el).forEach(b => b.classList.toggle('on', b.dataset.fpTab === FP.tab));
  updateSleepUI();
  const list = $('#fpList');
  if (FP.tab === 'lyrics') { list.innerHTML = lyricsHTML(); LY.cur = -1; lyricsTick(audio().currentTime); return; }
  if (FP.tab === 'about') {
    const row = (k, v) => v ? `<div class="fp-about-row"><span>${k}</span><b>${esc(v)}</b></div>` : '';
    list.innerHTML = row('Title', t.title || t.name) + row('Artist', t.artist || 'Unknown Artist').replace('<b>', `<b class="fp-artist" data-fp-artist="${esc(t.artist || 'Unknown Artist')}">`) + row('Album', t.album) + row('Year', t.year) + row('Track', t.track) +
      row('Length', fmtTime(t.duration)) + row('Format', (t.ext || '').slice(1).toUpperCase()) + row('Size', fmtSize(t.size)) + row('File', t.path) +
      `<button class="btn" data-fp-folder="${esc(t.path)}" style="margin-top:14px">${icon('folder')}Show in folder</button>`;
    return;
  }
  const end = Math.min(P.order.length, P.pos + 150);
  let html = `<div class="fp-list-h">Up next · ${Math.max(0, P.order.length - P.pos - 1)} songs${P.shuffle ? ' · shuffled' : ''}</div>`;
  for (let k = P.pos; k < end; k++) {
    const q = P.queue[P.order[k]];
    html += `<div class="fp-row ${k === P.pos ? 'cur' : ''}" data-fp-jump="${k}"><div class="c">${art(q)}</div><div class="m"><b>${esc(q.title || q.name)}</b><span>${esc(q.artist || 'Unknown Artist')}</span></div><em>${fmtTime(q.duration)}</em>${k === P.pos ? '<span class="fp-grip-sp"></span>' : `<button class="fp-grip" title="Drag to reorder">${icon('grip')}</button>`}</div>`;
  }
  list.innerHTML = html;
}

// ================= TV =================
function tvSplit() {
  const L = S.lib.tv;
  return {
    movies: L.filter(x => x.sub === 'Movies' || !x.sub),
    series: L.filter(x => x.sub === 'Series'),
    shows: L.filter(x => x.sub === 'TV Shows')
  };
}
const seriesKey = (x) => x.parts[1] || x.name;
const prog = (p) => { const r = S.progress[p]; return r && r.d ? Math.min(1, r.t / r.d) : 0; };
const prettyName = (n) => n.replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim();

function posterHTML(it, sub) {
  const p = prog(it.path);
  const tmP = it.poster ? '' : tvPosterImg(it);
  const bg = it.poster ? `<img src="${url(it.poster)}" loading="lazy">` : tmP ? `<img src="${tmP}" loading="lazy" referrerpolicy="no-referrer">` : (it.thumb ? `<div class="bg" style="background-image:url('${it.thumb}')"></div>` : `<div class="bg" data-thumb="${esc(it.path)}"></div>`);
  return `<div class="poster" data-open="tv" data-path="${esc(it.path)}"><div class="pic">${bg}
    ${p > 0.97 ? `<span class="badge">✓ Watched</span>` : ''}
    <div class="hover-play"><div class="play-fab" style="background:var(--tv)">${icon('play')}</div></div>
    ${p > 0.01 && p < 0.97 ? `<div class="prog"><i style="width:${p * 100}%"></i></div>` : ''}</div>
    <h4>${esc(prettyName(it.name))}</h4><p>${esc(sub || (S.durations[it.path] ? fmtTime(S.durations[it.path]) : fmtSize(it.size)))}</p></div>`;
}

function renderTV() {
  const tab = S.tab.tv, sp = tvSplit();
  tmdbQueueAll();
  if (S.detail && S.detail.kind === 'series') return renderSeries(S.detail.key);
  const head = (t, s) => `<div class="page-head"><div><div class="eyebrow">TV</div><h1>${t}</h1><div class="sub">${s}</div></div></div>`;
  if (tab === 'home') return tvHome();
  if (tab === 'movies') {
    const list = filterQ(sp.movies);
    if (!sp.movies.length) return head('Movies', '') + emptyState('tv', 'No movies yet', 'Put your .mp4 films in <b>TV/Movies</b>. Add <b>poster.jpg</b> or <b>Film Name.jpg</b> next to a file for a custom poster.');
    const cont = S.lib.tv.filter(x => { const p = prog(x.path); return p > 0.02 && p < 0.95; }).sort((a, b) => S.progress[b.path].at - S.progress[a.path].at);
    const hero = cont[0];
    return `${hero && !S.query ? `<div class="tv-hero" ${tvBackdrop(hero) ? `style="background-image:url('${tvBackdrop(hero)}')"` : hero.poster ? `style="background-image:url('${url(hero.poster)}')"` : hero.thumb ? `style="background-image:url('${hero.thumb}')"` : `data-thumb-bg="${esc(hero.path)}"`}><div class="in">
        <div class="eyebrow" style="color:var(--tv)">Continue watching</div><h2>${esc(prettyName(hero.name))}</h2>
        <p>${fmtTime(S.progress[hero.path].d - S.progress[hero.path].t)} left</p>${tvAboutHTML(hero)}
        <div class="prog"><i style="width:${prog(hero.path) * 100}%"></i></div>
        <button class="btn primary" data-open="tv" data-path="${esc(hero.path)}">${icon('play')}Resume</button></div></div>` : head('Movies', '')}
      <div class="section-title">All movies<small>${list.length} titles</small></div>
      <div class="posters">${list.map(m => posterHTML(m)).join('')}</div>`;
  }
  if (tab === 'series') {
    const q = S.query.trim().toLocaleLowerCase('tr');
    const g = [...groupBy(sp.series, seriesKey)].filter(([k, eps]) => !q || k.toLocaleLowerCase('tr').includes(q) || eps.some(e => e.name.toLocaleLowerCase('tr').includes(q))).sort((a, b) => natural(a[0], b[0]));
    if (!sp.series.length) return head('Series', '') + emptyState('tv', 'No series yet', 'Create <b>TV/Series/Show Name/</b> folders (seasons optional) and drop episodes inside.');
    return head('Series', `${g.length} shows`) + `<div class="posters">${g.map(([name, eps]) => {
      const first = eps.sort((a, b) => natural(a.path, b.path))[0];
      const watched = eps.filter(e => prog(e.path) > 0.95).length;
      return posterHTML({ ...first, name }, `${eps.length} episodes · ${watched} watched`).replace(`data-open="tv" data-path="${esc(first.path)}"`, `data-detail="series" data-key="${esc(name)}"`);
    }).join('')}</div>`;
  }
  const list = filterQ(sp.shows);
  if (!sp.shows.length) return head('TV Shows', '') + emptyState('tv', 'No TV shows yet', 'Drop recorded shows into <b>TV/TV Shows</b>.');
  return head('TV Shows', `${list.length} videos`) + `<div class="posters">${list.map(m => posterHTML(m)).join('')}</div>`;
}

function renderSeries(name) {
  const eps = S.lib.tv.filter(x => x.sub === 'Series' && seriesKey(x) === name).sort((a, b) => natural(a.path, b.path));
  const seasons = groupBy(eps, e => e.parts[2] || 'Episodes');
  return `<button class="btn" data-act="back" style="margin-bottom:20px">${icon('left')}Back</button>
    ${eps[0] && tvBackdrop(eps[0]) ? `<div class="series-bd" style="background-image:url('${tvBackdrop(eps[0])}')"></div>` : ''}
    <div class="page-head"><div><div class="eyebrow">Series</div><h1>${esc(name)}</h1><div class="sub">${eps.length} episodes · ${seasons.size} season${seasons.size > 1 ? 's' : ''}</div>${eps[0] ? tvAboutHTML(eps[0]) : ''}</div>
    <button class="btn primary" data-open="tv" data-path="${esc((eps.find(e => prog(e.path) < 0.95) || eps[0]).path)}">${icon('play')}Play next</button></div>
    ${[...seasons].map(([s, list]) => `<div class="section-title">${esc(s)}</div><div class="ep-list">${list.map((e, i) => {
      const p = prog(e.path);
      return `<div class="ep" data-open="tv" data-path="${esc(e.path)}"><div class="no">${i + 1}</div>
        <div class="pic" ${e.thumb ? `style="background-image:url('${e.thumb}')"` : `data-thumb-bg="${esc(e.path)}"`}>${p > 0.01 ? `<div class="prog"><i style="width:${p * 100}%"></i></div>` : ''}</div>
        <div><h4>${esc(prettyName(e.name))}</h4><p>${S.durations[e.path] ? fmtTime(S.durations[e.path]) : fmtSize(e.size)}${p > 0.95 ? ' · Watched' : p > 0.01 ? ` · ${Math.round(p * 100)}%` : ''}</p></div>
        <div>${icon('play')}</div></div>`; }).join('')}</div>`).join('')}`;
}

// ---------- Video oynatıcı (TV + Edu + Media video) ----------
function openVideo(item, cat, playlist) {
  closeOverlays();
  const ov = document.createElement('div');
  ov.className = 'overlay video-ov';
  const nextItem = playlist ? playlist[playlist.findIndex(x => x.path === item.path) + 1] : null;
  const notes = cat === 'edu';
  ov.innerHTML = `<header><button class="icon-btn" data-x>${icon('left')}</button><h3>${esc(prettyName(item.name))}<small>${esc(item.parts?.slice(1).join(' · ') || item.sub || '')}</small></h3>
    <button class="icon-btn" data-cc title="Subtitles">${icon('captions')}</button>
    ${notes ? `<button class="icon-btn" data-notes title="Notes (N)">${icon('notebook')}<em class="nb-count" data-nb-count></em></button>` : ''}
    ${nextItem ? `<button class="btn" data-next>${icon('next')}Next</button>` : ''}<button class="icon-btn" data-x>${icon('x')}</button></header>
    <div class="stage vstage"><div class="vbox"><video controls autoplay playsinline></video><div class="conv-status" hidden></div><div class="up-next" hidden></div></div>${notes ? '<aside class="vnotes" hidden></aside>' : ''}</div>`;
  document.body.appendChild(ov);
  const v = $('video', ov);
  attachVideo(v, item, $('.conv-status', ov));
  npVideo(item, cat, v);
  const saved = S.progress[item.path];
  v.addEventListener('loadedmetadata', () => {
    S.durations[item.path] = v.duration;
    if (saved && saved.t > 5 && saved.t / v.duration < 0.95) v.currentTime = saved.t;
  });
  let last = 0;
  const save = () => { if (!v.duration) return; const info = { t: v.currentTime, d: v.duration }; S.progress[item.path] = { ...info, at: Date.now() }; api.setProgress(item.path, info); };
  v.addEventListener('timeupdate', () => { if (Date.now() - last > 4000) { last = Date.now(); save(); } });
  v.addEventListener('pause', save);
  const goNext = () => { save(); openVideo(nextItem, cat, playlist); };
  v.addEventListener('ended', () => { save(); if (nextItem) upNextCountdown(ov, nextItem, goNext); });
  let subsOff = () => { };
  subsInit(v, item, ov).then(f => { subsOff = f; });
  const notesOff = notes ? notesInit(v, item, ov) : () => { };
  const studyOff = cat === 'edu' ? studyTrack(v, item) : () => { };
  const close = () => { save(); v.pause(); subsOff(); notesOff(); studyOff(); ov.remove(); npVideoClosed(); render(); };
  $$('[data-x]', ov).forEach(b => b.onclick = close);
  const nb = $('[data-next]', ov); if (nb) nb.onclick = goNext;
  ov._close = close;
  if (!audio().paused) audio().pause();
  api.addRecent({ path: item.path, name: prettyName(item.name), cat });
}
function closeOverlays() { $$('.overlay').forEach(o => o._close ? o._close() : o.remove()); }

// ================= MEDIA (eski adı Photos) =================
function phTile(it, i) {
  if (it.type === 'image') {
    return NON_NATIVE_IMG.has(it.ext)
      ? `<div class="ph" data-ph="${i}"><div class="bg" data-conv="${esc(it.path)}"></div></div>`
      : `<div class="ph" data-ph="${i}"><img src="${it.thumb || url(it.path)}" loading="lazy" decoding="async"></div>`;
  }
  return `<div class="ph" data-ph="${i}"><div class="bg" ${it.thumb ? `style="background-image:url('${it.thumb}')"` : `data-thumb-bg="${esc(it.path)}"`}></div><span class="vid">${icon('play')}${S.durations[it.path] ? fmtTime(S.durations[it.path]) : 'Video'}</span></div>`;
}
function photosHome() {
  const L = S.lib.photos;
  const head = (sub) => `<div class="page-head"><div><div class="eyebrow">Media</div><h1>Home</h1><div class="sub">${sub}</div></div></div>`;
  if (!L.length) return head('') + emptyState('photos', 'No media yet', 'Copy photos and videos into your Media folder — subfolders work too.');
  const imgs = L.filter(x => x.type === 'image').length, vids = L.length - imgs, size = L.reduce((a, x) => a + x.size, 0);
  const sorted = filterQ(L.slice().sort((a, b) => b.mtime - a.mtime));
  S._photoList = sorted;
  const shown = S.query.trim() ? sorted.slice(0, 80) : sorted.slice(0, 24);
  return head(`${L.length} items · ${fmtSize(size)}`) +
    `<div class="stat-row">
      <button class="stat" data-tab="all"><b>${L.length}</b><span>All media</span></button>
      <button class="stat" data-tab="photos"><b>${imgs}</b><span>Photos</span></button>
      <button class="stat" data-tab="videos"><b>${vids}</b><span>Videos</span></button>
      ${L.some(x => x.lat != null) ? `<button class="stat" data-tab="places"><b>${L.filter(x => x.lat != null).length}</b><span>On the map</span></button>` : ''}</div>
    ${S.query.trim() ? '' : memoriesHTML()}
    <div class="section-title">${S.query.trim() ? 'Results' : 'Recently added'}<small>${shown.length} of ${sorted.length}</small></div>
    <div style="--z:${S.zoom}px"><div class="ph-grid">${shown.map((it, i) => phTile(it, i)).join('')}</div></div>`;
}
function renderPhotos() {
  const tab = S.tab.photos;
  if (tab === 'home') return photosHome();
  if (tab === 'places') return renderPlaces();
  if (tab === 'dupes') return renderDupes();
  let L = S.lib.photos.slice().sort(byTaken);
  if (tab === 'videos') L = L.filter(x => x.type === 'video');
  if (tab === 'photos') L = L.filter(x => x.type === 'image');
  L = filterQ(L);
  S._photoList = L;
  const title = { all: 'All media', videos: 'Videos', photos: 'Photos' }[tab];
  if (!S.lib.photos.length) return `<div class="page-head"><div><h1>${title}</h1></div></div>` + emptyState('photos', 'No media yet', 'Copy photos and videos into your Media folder — subfolders work too.');
  const months = groupBy(L, x => photoDate(x).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }));
  let idx = 0;
  return `<div class="ph-toolbar"><div><div class="eyebrow">Media</div><h1 style="font-size:28px;font-weight:800;letter-spacing:-.5px">${title}</h1></div>
      <div class="zoom"><button data-act="zoom-out">${icon('zoomOut')}</button><input type="range" id="zoom" min="90" max="340" value="${S.zoom}" style="--p:${(S.zoom - 90) / 250 * 100}%"><button data-act="zoom-in">${icon('zoomIn')}</button></div></div>
    ${S.query.trim() ? '' : yearJumpHTML(L)}
    <div style="--z:${S.zoom}px" id="phWrap">${[...months].map(([m, items]) => `<div class="month" data-y="${photoDate(items[0]).getFullYear()}">${esc(m)}<small>${items.length} items</small></div>
      <div class="ph-grid">${items.map(it => phTile(it, idx++)).join('')}</div>`).join('')}</div>`;
}

function openLightbox(i) {
  const list = S._photoList; if (!list[i]) return;
  closeOverlays();
  const it = list[i];
  const ov = document.createElement('div'); ov.className = 'overlay';
  ov.innerHTML = `<header><h3>${esc(it.name)}<small>${photoDate(it).toLocaleString('tr-TR')}${it.lat != null ? ' · 📍' : ''} · ${fmtSize(it.size)} · ${i + 1}/${list.length}</small></h3>
    <button class="icon-btn" data-show>${icon('folder')}</button><button class="icon-btn" data-x>${icon('x')}</button></header>
    <div class="stage">${it.type === 'image' ? `<img ${NON_NATIVE_IMG.has(it.ext) ? '' : `src="${url(it.path)}"`}>` : `<video controls autoplay playsinline></video>`}<div class="conv-status" hidden></div>
    ${i > 0 ? `<button class="nav l" data-nav="${i - 1}">${icon('left')}</button>` : ''}${i < list.length - 1 ? `<button class="nav r" data-nav="${i + 1}">${icon('right')}</button>` : ''}</div>`;
  document.body.appendChild(ov);
  if (it.type === 'video') attachVideo($('video', ov), it, $('.conv-status', ov));
  else if (NON_NATIVE_IMG.has(it.ext)) {
    const st = $('.conv-status', ov); st.hidden = false; st.textContent = 'Converting photo…';
    api.imagePrepare(it.path, it.mtime).then(f => { if (f) { $('img', ov).src = url(f); st.hidden = true; } else st.textContent = 'This photo format needs ffmpeg (HEIC may also need libheif).'; });
  }
  ov._close = () => ov.remove();
  ov._nav = (d) => { const j = i + d; if (list[j]) openLightbox(j); };
  $('[data-x]', ov).onclick = () => ov.remove();
  $('[data-show]', ov).onclick = () => api.showInFolder(it.path);
  $$('[data-nav]', ov).forEach(b => b.onclick = () => openLightbox(+b.dataset.nav));
}

// ================= EDU =================
function eduCourses() {
  const m = groupBy(S.lib.edu.filter(x => x.sub), x => x.sub);
  return [...m.keys()].sort(natural);
}
function eduTabs() {
  return [['home', 'Home', 'home'], ...eduCourses().map((c, i) => { const st = courseStyle(c, i); return ['c:' + c, c, st.icon, st.color]; }), ['videos', 'Videos', 'video'], ['docs', 'Documents', 'file'], ['youtube', 'YouTube', 'youtube'], ['flash', 'Flashcards', 'cards']];
}
const lessonsOf = (course) => S.lib.edu.filter(x => x.sub === course).sort((a, b) => natural(a.path, b.path));
const lessonPct = (it) => it.type === 'doc' ? (S.progress[it.path] ? 1 : 0) : prog(it.path);
function courseProgress(course) { const l = lessonsOf(course); return l.length ? l.reduce((a, x) => a + lessonPct(x), 0) / l.length : 0; }

function renderEdu() {
  const tab = S.tab.edu;
  const head = (e, t, s) => `<div class="page-head"><div><div class="eyebrow">${e}</div><h1>${esc(t)}</h1><div class="sub">${s}</div></div></div>`;
  if (tab === 'youtube') return renderYT();
  if (tab === 'flash') return renderFlash();
  if (!S.lib.edu.length && !S.yt.length) return head('Edu', 'Lessons', '') + emptyState('edu', 'No lessons yet', 'Make a folder per course inside <b>Edu</b> (e.g. <b>SAT Math</b>) and drop videos & PDFs into it.');
  if (tab === 'home') {
    const vids = S.lib.edu.filter(x => x.type === 'video');
    const started = vids.filter(x => S.progress[x.path] && prog(x.path) < 0.95).sort((a, b) => S.progress[b.path].at - S.progress[a.path].at);
    const cur = started[0] || vids.find(x => !S.progress[x.path]) || vids[0];
    const ytCur = ytLast();
    const localAt = cur && S.progress[cur.path] ? S.progress[cur.path].at : 0;
    const ytFirst = ytCur && (!cur || ytCur.last.at > localAt);       // en son neye bakıldıysa o "Continue on last lesson" olur
    let html = '';
    if (ytFirst && !S.query) {
      html += ytHero(ytCur);
      if (cur && localAt) html += `<div class="section-title">Also in progress</div><div class="lesson-cards">${lessonCard(cur, cur.sub || 'Lesson')}</div>`;
    } else if (cur && !S.query) {
      const p = prog(cur.path), list = lessonsOf(cur.sub), at = list.findIndex(x => x.path === cur.path), vl = list.filter(x => x.type === 'video');
      const nexts = list.slice(at + 1, at + 3);
      html += `<div class="eyebrow">Continue on last lesson</div>
      <div class="continue"><div class="pic" data-open="edu" data-path="${esc(cur.path)}" ${cur.thumb ? `style="background-image:url('${cur.thumb}')"` : `data-thumb-bg="${esc(cur.path)}"`}><div class="play-fab" style="background:var(--edu)">${icon('play')}</div></div>
        <div class="info"><h2>${esc(prettyName(cur.name))}</h2><div class="crs">${icon('edu')}${esc(cur.sub || 'Edu')} · Lesson ${vl.findIndex(x => x.path === cur.path) + 1} of ${vl.length}</div>
          <div class="progress-wrap"><div class="lbl"><span>Your progress</span><b>%${Math.round(p * 100)}</b></div><div class="pbar"><i style="width:${p * 100}%"></i></div></div>
          <div class="btn-row"><button class="btn primary" data-open="edu" data-path="${esc(cur.path)}">${icon('play')}${p > 0.01 ? 'Continue' : 'Start lesson'}</button><button class="btn" data-tab="c:${esc(cur.sub)}">${icon('list')}All lessons</button></div></div></div>
      ${nexts.length ? `<div class="section-title">Up next</div><div class="lesson-cards">${nexts.map(n => lessonCard(n, n.type === 'doc' ? 'Notes' : `Lesson ${vl.findIndex(x => x.path === n.path) + 1}`)).join('')}</div>` : ''}
      ${ytCur ? `<div class="section-title">Also in progress</div><div class="lesson-cards">${ytCard(ytCur)}</div>` : ''}`;
    }
    if (!S.query) html += eduStudyCard();
    const courses = eduCourses();
    if (courses.length) html += `<div class="section-title">Your courses<small>${courses.length} courses</small></div><div class="courses">${courses.map((c, i) => {
      const l = lessonsOf(c), cp = courseProgress(c), st = courseStyle(c, i), col = st.color;
      return `<div class="course" data-tab="c:${esc(c)}"><button class="edit" data-course-edit="${esc(c)}" title="Change icon & color">${icon('pencil')}</button><div class="ci" style="background:${col}22;color:${col}">${icon(st.icon)}</div>
        <h4>${esc(c)}</h4><p>${l.filter(x => x.type === 'video').length} videos · ${l.filter(x => x.type === 'doc').length} documents · %${Math.round(cp * 100)}</p>
        <div class="mini"><i style="width:${cp * 100}%;background:${col}"></i></div></div>`; }).join('')}</div>`;
    return html;
  }
  let list, title, eyebrow = 'Course';
  if (tab.startsWith('c:')) { const c = tab.slice(2); list = lessonsOf(c); title = c; }
  else if (tab === 'videos') { list = S.lib.edu.filter(x => x.type === 'video'); title = 'Videos'; eyebrow = 'Edu'; }
  else { list = S.lib.edu.filter(x => x.type === 'doc'); title = 'Documents'; eyebrow = 'Edu'; }
  list = filterQ(list, ['name', 'sub']);
  S._eduList = list;
  const cp = list.length ? list.reduce((a, x) => a + lessonPct(x), 0) / list.length : 0;
  const isCourse = tab.startsWith('c:'), cst = isCourse ? courseStyle(tab.slice(2), eduCourses().indexOf(tab.slice(2))) : null;
  return `<div class="page-head"><div style="display:flex;align-items:center">${isCourse ? `<span class="ph-ic" style="background:${cst.color}22;color:${cst.color}">${icon(cst.icon)}</span>` : ''}<div><div class="eyebrow">${eyebrow}</div><h1>${esc(title)}</h1><div class="sub">${list.length} items · %${Math.round(cp * 100)} complete</div></div></div>
    <div style="display:flex;align-items:center;gap:14px">${isCourse ? `<button class="btn" data-course-edit="${esc(tab.slice(2))}">${icon('palette')}Customize</button>` : ''}<div style="width:260px"><div class="pbar"><i style="width:${cp * 100}%"></i></div></div></div></div>
    <div class="lessons">${list.map((it, i) => { const p = lessonPct(it);
      return `<div class="lesson" data-open="edu" data-path="${esc(it.path)}"><div class="ico ${p > 0.95 ? 'done' : ''}">${icon(p > 0.95 ? 'check' : it.type === 'doc' ? 'file' : 'play')}</div>
        <div><h4>${esc(prettyName(it.name))}</h4><p>${it.type === 'doc' ? it.ext.slice(1).toUpperCase() + ' document' : 'Video'}${tab.startsWith('c:') ? '' : ' · ' + esc(it.sub)} · ${S.durations[it.path] ? fmtTime(S.durations[it.path]) : fmtSize(it.size)}${notesCount(it.path)}</p></div>
        <div class="mini"><i style="width:${p * 100}%"></i></div><div class="pct">${p > 0.95 ? 'Done' : p > 0.01 ? '%' + Math.round(p * 100) : '—'}</div></div>`; }).join('')}</div>`;
}
// ================= EDU · YOUTUBE =================
// Playlist / video linkleri uygulamaya kaydedilir ve YouTube'un gömme oynatıcısı ile uygulama içinde oynatılır.
function parseYT(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  let list = null, video = null;
  if (/[./]/.test(s)) {
    try {
      const u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s);
      const host = u.hostname.replace(/^(www|m|music)\./, '');
      if (host === 'youtu.be') { video = u.pathname.slice(1).split('/')[0] || null; list = u.searchParams.get('list'); }
      else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
        list = u.searchParams.get('list'); video = u.searchParams.get('v');
        const m = u.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]{11})/);
        if (!video && m) video = m[1];
      } else return null;
    } catch { return null; }
  } else if (/^(PL|UU|OL|FL|LL|RD)[\w-]{10,}$/.test(s)) list = s;
  else if (/^[\w-]{11}$/.test(s)) video = s;
  if (list && !/^[\w-]{10,}$/.test(list)) list = null;
  if (video && !/^[\w-]{11}$/.test(video)) video = null;
  if (list) return { kind: 'playlist', list, video };
  if (video) return { kind: 'video', video };
  return null;
}
const ytWatchUrl = (it) => it.kind === 'playlist'
  ? (it.video ? `https://www.youtube.com/watch?v=${it.video}&list=${it.list}` : `https://www.youtube.com/playlist?list=${it.list}`)
  : `https://www.youtube.com/watch?v=${it.video}`;
function ytEmbedUrl(it) {
  // enablejsapi=1: iframe'den oynatma durumunu (video, süre, playlist sırası) postMessage ile alabilmek için
  const q = 'autoplay=1&rel=0&modestbranding=1&playsinline=1&enablejsapi=1';
  const base = 'https://www.youtube-nocookie.com/embed/';
  const L = it.last;
  const vid = (L && L.video) || it.video;                                   // en son izlenen video
  const start = L && L.video && L.t > 5 && !L.done && (!L.d || L.t / L.d < 0.95) ? `&start=${Math.floor(L.t)}` : '';
  if (it.kind === 'playlist') return vid ? `${base}${vid}?list=${it.list}&${q}${start}` : `${base}videoseries?list=${it.list}&${q}`;
  return `${base}${it.video}?${q}${start}`;
}
// Son izlenen (tamamlanmamış) YouTube oynatma listesi / videosu
const ytLast = () => S.yt.filter(x => x.last && x.last.at && !x.last.done).sort((a, b) => b.last.at - a.last.at)[0] || null;
const ytThumb = (it) => (it.last && it.last.video ? `https://i.ytimg.com/vi/${it.last.video}/hqdefault.jpg` : it.thumb) || '';
const ytWhere = (it) => { const L = it.last || {}; return it.kind === 'playlist' ? (L.index != null ? `Video ${L.index + 1}${L.count ? ' of ' + L.count : ''}` : 'Playlist') : 'Video'; };
function ytHero(it) {
  const L = it.last, p = L.d ? Math.min(1, L.t / L.d) : 0, th = ytThumb(it);
  return `<div class="eyebrow">Continue on last lesson</div>
    <div class="continue"><div class="pic" data-yt-open="${esc(it.id)}" ${th ? `style="background-image:url('${esc(th)}')"` : ''}><div class="play-fab" style="background:var(--edu)">${icon('play')}</div></div>
      <div class="info"><h2>${esc(L.title || it.name)}</h2><div class="crs">${icon('youtube')}${esc(it.name)} · ${esc(ytWhere(it))}</div>
        <div class="progress-wrap"><div class="lbl"><span>Your progress</span><b>%${Math.round(p * 100)}</b></div><div class="pbar"><i style="width:${p * 100}%"></i></div></div>
        <div class="btn-row"><button class="btn primary" data-yt-open="${esc(it.id)}">${icon('play')}Continue</button><button class="btn" data-tab="youtube">${icon('list')}All playlists</button></div></div></div>`;
}
function ytCard(it) {
  const L = it.last, p = L.d ? Math.min(1, L.t / L.d) : 0, th = ytThumb(it);
  return `<div class="lesson-card" data-yt-open="${esc(it.id)}"><div class="pic" ${th ? `style="background-image:url('${esc(th)}')"` : ''}>${icon('play')}</div>
    <div><h4>${esc(it.name)}</h4><p>YouTube · ${esc(ytWhere(it))}${L.title ? ' · ' + esc(L.title) : ''}</p><div class="mini"><i style="width:${p * 100}%"></i></div></div></div>`;
}
// iframe'den gelen oynatma bilgisini dinleyip kaydet (IFrame API'nin postMessage protokolü; harici script gerekmez)
function trackYT(it, frame) {
  const st = { video: (it.last && it.last.video) || it.video || null, t: 0, d: 0, index: it.last ? it.last.index : null, count: it.last ? it.last.count : null, title: (it.last && it.last.title) || '', ended: false };
  let lastSave = 0, got = false;
  const save = (force) => {
    if (!st.video) return;
    if (!force && Date.now() - lastSave < 5000) return;
    lastSave = Date.now();
    it.last = { video: st.video, t: st.t, d: st.d, index: st.index, count: st.count, title: st.title, done: !!st.ended, at: Date.now() };
    api.saveYT(S.yt);
  };
  const hello = () => { try { frame.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), '*'); } catch {} };
  const iv = setInterval(() => { if (!got) hello(); }, 1000);
  frame.addEventListener('load', hello);
  const onMsg = (e) => {
    if (e.source !== frame.contentWindow) return;
    let m = e.data; if (typeof m === 'string') { try { m = JSON.parse(m); } catch { return; } }
    if (!m || typeof m !== 'object') return;
    got = true;
    const i = m.info; if (!i || typeof i !== 'object') return;
    const vd = i.videoData;
    if (vd && vd.video_id && vd.video_id !== st.video) { st.video = vd.video_id; st.t = 0; st.d = 0; st.ended = false; save(true); }
    if (vd && vd.title) st.title = vd.title;
    if (typeof i.currentTime === 'number') st.t = i.currentTime;
    if (typeof i.duration === 'number' && i.duration > 0) st.d = i.duration;
    if (typeof i.playlistIndex === 'number' && i.playlistIndex >= 0) st.index = i.playlistIndex;
    if (Array.isArray(i.playlist) && i.playlist.length) st.count = i.playlist.length;
    if (i.playerState === 0) {                                              // video bitti
      const lastOne = it.kind !== 'playlist' || (st.count && st.index != null && st.index >= st.count - 1);
      st.ended = !!lastOne; save(true);
    } else { st.ended = false; if (i.playerState === 2) save(true); else save(false); }
  };
  window.addEventListener('message', onMsg);
  // En azından "son bakılan" olarak işaretle (API mesajı gelmese bile Continue doğru listeye gider)
  if (!it.last) it.last = { video: st.video, t: 0, d: 0, index: null, count: null, title: '', done: false, at: Date.now() }; else it.last.at = Date.now();
  api.saveYT(S.yt);
  return () => { clearInterval(iv); window.removeEventListener('message', onMsg); save(true); };
}
async function ytMeta(p) {
  const target = p.kind === 'playlist' && !p.video ? `https://www.youtube.com/playlist?list=${p.list}` : `https://www.youtube.com/watch?v=${p.video}`;
  try {
    const j = await api.fetchJSON('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(target));
    if (j && j.title) return { title: j.title, thumb: j.thumbnail_url || null };
  } catch (_) { /* internet yok / oEmbed reddetti: kullanıcı adıyla devam */ }
  return null;
}

function renderYT() {
  const list = filterQ(S.yt, ['name']);
  const head = `<div class="page-head"><div><div class="eyebrow">Edu</div><h1>YouTube</h1><div class="sub">${S.yt.length} ${S.yt.length === 1 ? 'item' : 'items'} · watch playlists without leaving DotBase</div></div>
    <div class="btn-row"><button class="btn primary" data-act="yt-add">${icon('plus')}Add playlist</button></div></div>`;
  if (!S.yt.length) return head + `<div class="empty"><div class="big">${icon('youtube')}</div><h3>No YouTube playlists yet</h3>
    <p>Paste a playlist link (…list=PL…) or a single video link and it plays right here.</p>
    <button class="btn primary" data-act="yt-add">${icon('plus')}Add playlist</button></div>`;
  if (!list.length) return head + `<div class="empty"><h3>No results for “${esc(S.query)}”</h3></div>`;
  return head + `<div class="yt-grid">${list.map(it => {
    const thumb = it.thumb || (it.video ? `https://i.ytimg.com/vi/${it.video}/hqdefault.jpg` : '');
    return `<div class="yt-card" data-yt-open="${esc(it.id)}">
      <div class="yt-pic" ${thumb ? `style="background-image:url('${esc(thumb)}')"` : ''}>${thumb ? '' : icon('youtube')}
        <span class="yt-badge">${it.kind === 'playlist' ? 'Playlist' : 'Video'}</span>
        <div class="yt-tools">
          <button data-yt-tool="ren" data-id="${esc(it.id)}" title="Rename">${icon('pencil')}</button>
          <button data-yt-tool="ext" data-id="${esc(it.id)}" title="Open in browser">${icon('external')}</button>
          <button data-yt-tool="del" data-id="${esc(it.id)}" title="Remove">${icon('trash')}</button>
        </div>
        <div class="yt-play">${icon('play')}</div></div>
      <h4>${esc(it.name)}</h4><p>YouTube · ${it.kind === 'playlist' ? 'Playlist' : 'Video'}${it.last && it.last.at ? ' · ' + (it.last.done ? 'Completed' : ytWhere(it)) : ''}</p></div>`;
  }).join('')}</div>`;
}

function ytAddModal() {
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal"><h2>Add to YouTube</h2><div class="sub">Paste a playlist or video link — it will play inside DotBase.</div>
    <div class="field"><label>Link</label><input id="ytLink" placeholder="https://www.youtube.com/playlist?list=PL…" spellcheck="false">
      <div class="hint" id="ytHint">Playlist link, video link, or a playlist ID (PL…).</div></div>
    <div class="field"><label>Name (optional)</label><input id="ytName" placeholder="e.g. SAT Math — full course"></div>
    <div class="actions"><button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>Add</button></div></div>`;
  document.body.appendChild(bg);
  const link = $('#ytLink', bg), name = $('#ytName', bg), hint = $('#ytHint', bg), ok = $('[data-ok]', bg);
  link.focus();
  const close = () => bg.remove();
  const submit = async () => {
    const p = parseYT(link.value);
    if (!p) { hint.textContent = 'That doesn\'t look like a YouTube playlist or video link.'; hint.style.color = '#ff6b6b'; return; }
    if (S.yt.some(x => x.kind === p.kind && x.list === p.list && x.video === p.video)) { hint.textContent = 'Already in your list.'; hint.style.color = '#ff6b6b'; return; }
    ok.disabled = true; ok.textContent = 'Adding…';
    const meta = await ytMeta(p);
    const it = { id: 'yt' + Date.now().toString(36), ...p, name: name.value.trim() || (meta && meta.title) || (p.kind === 'playlist' ? 'YouTube playlist' : 'YouTube video'),
      thumb: (meta && meta.thumb) || (p.video ? `https://i.ytimg.com/vi/${p.video}/hqdefault.jpg` : null), addedAt: Date.now() };
    S.yt.unshift(it);
    await api.saveYT(S.yt);
    close(); render();
    toast('edu', 'Added to YouTube', it.name);
  };
  $('[data-c]', bg).onclick = close;
  ok.onclick = submit;
  bg.onkeydown = (e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') close(); };
}

async function ytTool(kind, id) {
  const it = S.yt.find(x => x.id === id); if (!it) return;
  if (kind === 'ext') return api.openExternal(ytWatchUrl(it));
  if (kind === 'ren') {
    const n = await promptModal('Rename', 'Name', 'Save', it.name);
    if (n) { it.name = n; await api.saveYT(S.yt); render(); }
    return;
  }
  const ask = (m) => api.confirm ? api.confirm(m) : Promise.resolve(window.confirm(m));
  if (kind === 'del' && await ask(`Remove “${it.name}” from DotBase?`)) {
    S.yt = S.yt.filter(x => x.id !== id); await api.saveYT(S.yt);
    // Remembered so profile sync removes it on your other devices too (profile.rs).
    const gone = (S.settings.ytGone || []).filter(g => g.key !== ytKey(it)).concat({ key: ytKey(it), at: Date.now() }).slice(-500);
    S.settings = await api.saveSettings({ ytGone: gone });
    render();
  }
}

// The same YouTube item on every device: kind, list and video (profile.rs yt_key).
const ytKey = (it) => `${it.kind || ''}|${it.list || ''}|${it.video || ''}`;

function openYT(id) {
  const it = S.yt.find(x => x.id === id); if (!it) return;
  closeOverlays();
  const ov = document.createElement('div'); ov.className = 'overlay';
  ov.innerHTML = `<header><button class="icon-btn" data-x>${icon('left')}</button><h3>${esc(it.name)}<small>YouTube · ${it.kind === 'playlist' ? 'Playlist' : 'Video'}</small></h3>
    <span class="yt-note">Not playing?</span><button class="btn" data-ext>${icon('external')}Open in browser</button><button class="icon-btn" data-x>${icon('x')}</button></header>
    <div class="stage"><iframe class="yt-frame" src="${esc(api.ytFrameUrl ? api.ytFrameUrl(ytEmbedUrl(it)) : ytEmbedUrl(it))}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>`;
  document.body.appendChild(ov);
  const stopTrack = trackYT(it, $('.yt-frame', ov));
  ov._close = () => { stopTrack(); ov.remove(); render(); };
  $$('[data-x]', ov).forEach(b => b.onclick = ov._close);
  $('[data-ext]', ov).onclick = () => api.openExternal(ytWatchUrl(it));
  if (!audio().paused) audio().pause();
  api.addRecent({ path: 'yt:' + it.id, name: it.name, cat: 'edu' });
  S.recent = [{ path: 'yt:' + it.id, name: it.name, cat: 'edu' }, ...S.recent.filter(r => r.path !== 'yt:' + it.id)].slice(0, 30);
}

function courseModal(name) {
  const idx = eduCourses().indexOf(name);
  let cur = { ...courseStyle(name, idx) };
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal wide"><h2>Customize “${esc(name)}”</h2><div class="sub">Pick an icon from the pool and a color.</div>
    <div class="cs-preview"><div class="big" id="csBig"></div><div><b>${esc(name)}</b><div class="muted" style="font-size:12.5px;margin-top:2px">Shown in the sidebar and course cards</div></div></div>
    <div class="field"><label>Icon</label><div class="icon-grid" id="csIcons">${ICON_POOL.map(k => `<button data-ic="${k}" title="${k}">${icon(k)}</button>`).join('')}</div></div>
    <div class="field"><label>Color</label><div class="swatches" id="csSw">${SWATCHES.map(c => `<button data-c="${c}" style="background:${c}"></button>`).join('')}<input type="color" id="csCol" value="${cur.color}" title="Custom color"></div></div>
    <div class="actions"><button class="btn spacer" data-reset>Reset</button><button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>Save</button></div></div>`;
  document.body.appendChild(bg);
  const paint = () => {
    const big = $('#csBig', bg); big.style.background = cur.color + '22'; big.style.color = cur.color; big.innerHTML = icon(cur.icon);
    $$('#csIcons button', bg).forEach(b => { b.classList.toggle('sel', b.dataset.ic === cur.icon); b.style.setProperty('--cc', cur.color); });
    $$('#csSw button', bg).forEach(b => b.classList.toggle('sel', b.dataset.c.toLowerCase() === cur.color.toLowerCase()));
    $('#csCol', bg).value = cur.color;
  };
  $$('#csIcons button', bg).forEach(b => b.onclick = () => { cur.icon = b.dataset.ic; paint(); });
  $$('#csSw button', bg).forEach(b => b.onclick = () => { cur.color = b.dataset.c; paint(); });
  $('#csCol', bg).oninput = (e) => { cur.color = e.target.value; paint(); };
  const close = () => bg.remove();
  $('[data-c]', bg).onclick = close;
  bg.onclick = (e) => { if (e.target === bg) close(); };
  const persist = async (style) => {
    const all = { ...(S.settings.courseStyle || {}) };
    if (style) all[name] = style; else delete all[name];
    S.settings = { ...S.settings, courseStyle: all };
    await api.saveSettings({ courseStyle: all });
    close(); render();
  };
  $('[data-reset]', bg).onclick = () => persist(null);
  $('[data-ok]', bg).onclick = () => persist({ icon: cur.icon, color: cur.color });
  paint();
}

function lessonCard(it, label) {
  const p = lessonPct(it);
  return `<div class="lesson-card" data-open="edu" data-path="${esc(it.path)}">
    <div class="pic ${it.type === 'doc' ? 'doc' : ''}" ${it.type === 'video' ? (it.thumb ? `style="background-image:url('${it.thumb}')"` : `data-thumb-bg="${esc(it.path)}"`) : ''}>${icon(it.type === 'doc' ? 'file' : 'play')}</div>
    <div><h4>${esc(label)}</h4><p>${esc(prettyName(it.name))}</p><div class="mini"><i style="width:${p * 100}%"></i></div></div></div>`;
}
function openDoc(it) {
  closeOverlays();
  const ov = document.createElement('div'); ov.className = 'overlay';
  ov.innerHTML = `<header><button class="icon-btn" data-x>${icon('left')}</button><h3>${esc(prettyName(it.name))}<small>${esc(it.sub)}</small></h3>
    <button class="icon-btn" data-show title="Show in folder">${icon('folder')}</button><button class="icon-btn" data-x>${icon('x')}</button></header>
    <div class="stage">${it.ext === '.pdf' && api.openDocument && navigator.userAgent.includes('Linux')
      ? `<button class="btn primary" data-pdf>${icon('external')}Open PDF</button>`
      : `<iframe src="${url(it.path)}"></iframe>`}</div>`;
  document.body.appendChild(ov);
  ov._close = () => { ov.remove(); render(); };
  $$('[data-x]', ov).forEach(b => b.onclick = ov._close);
  $('[data-show]', ov).onclick = () => api.showInFolder(it.path);
  const pdf = $('[data-pdf]', ov);
  if (pdf) { pdf.onclick = () => api.openDocument(it.path); api.openDocument(it.path); }
  S.progress[it.path] = { t: 1, d: 1, at: Date.now() }; api.setProgress(it.path, { t: 1, d: 1 });
  api.addRecent({ path: it.path, name: prettyName(it.name), cat: 'edu' });
}

// ================= LINK context =================
function linkCtx() {
  return { api, icon, esc, toast, render: () => render(), get query() { return S.query; } };
}

// ================= STORE context =================
function storeCtx(cat) {
  return {
    cat: cat || 'store',
    api, icon, esc, toast, render: () => render(),
    get query() { return S.query; }, get view() { return S.view; },
    setTab: (t) => { S.tab[cat || 'store'] = t; render(); }
  };
}

// ================= STAR context =================
function starCtx() {
  return { api, settings: S.settings, icon, esc, toast, openSettings, query: S.query };
}

// ================= Thumbnail kuyruğu =================
const thumbMem = new Map(); const thumbQ = []; let thumbBusy = false;
async function getThumb(p) {
  if (thumbMem.has(p)) return thumbMem.get(p);
  const it = [...S.lib.tv, ...S.lib.photos, ...S.lib.edu].find(x => x.path === p);
  if (!it) return null;
  if (it.thumb) return it.thumb;
  const cached = await api.thumbGet(p, it.mtime);
  if (cached) { const u = url(cached); thumbMem.set(p, u); return u; }
  return new Promise(res => { thumbQ.push({ it, res }); pump(); });
}
function pump() {
  if (thumbBusy || !thumbQ.length) return;
  thumbBusy = true;
  const { it, res } = thumbQ.shift();
  if (NON_NATIVE_VIDEO.has(it.ext)) { ffThumb(it, res); return; }
  api.thumbFF(it.path, it.mtime).then(r => {
    if (!r || !r.file) return canvasThumb(it, res);
    const u = url(r.file); thumbMem.set(it.path, u);
    if (r.duration) S.durations[it.path] = r.duration;
    thumbBusy = false; res(u); pump();
  }).catch(() => canvasThumb(it, res));
}
function canvasThumb(it, res) {
  const v = document.createElement('video'); v.muted = true; v.preload = 'metadata'; v.crossOrigin = 'anonymous'; v.src = url(it.path);
  let done = false;
  const finish = (u) => { if (done) return; done = true; v.removeAttribute('src'); v.load(); thumbBusy = false; if (u) thumbMem.set(it.path, u); res(u); pump(); };
  v.onloadedmetadata = () => { S.durations[it.path] = v.duration; v.currentTime = Math.min(v.duration * 0.12, 90) || 1; };
  v.onseeked = async () => {
    const c = document.createElement('canvas'); c.width = 480; c.height = Math.round(480 * (v.videoHeight / v.videoWidth)) || 270;
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    const d = c.toDataURL('image/jpeg', 0.82);
    try { finish(url(await api.thumbSave(it.path, it.mtime, d))); } catch { finish(d); }
  };
  v.onerror = () => { if (done) return; done = true; v.removeAttribute('src'); v.load(); ffThumb(it, res); };   // tarayıcı çözemedi -> ffmpeg
  setTimeout(() => finish(null), 10000);
}
function ffThumb(it, res) {
  api.thumbFF(it.path, it.mtime).then(r => {
    let u = null;
    if (r && r.file) { u = url(r.file); thumbMem.set(it.path, u); }
    if (r && r.duration) S.durations[it.path] = r.duration;
    thumbBusy = false; res(u); pump();
  }).catch(() => { thumbBusy = false; res(null); pump(); });
}
const thumbObserver = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) {
    thumbObserver.unobserve(e.target);
    const el = e.target;
    if (el.dataset.conv) { const it = S.lib.photos.find(x => x.path === el.dataset.conv); if (it) api.imagePrepare(it.path, it.mtime).then(f => { if (f) el.style.backgroundImage = `url('${url(f)}')`; }); continue; }
    const p = el.dataset.thumb || el.dataset.thumbBg;
    getThumb(p).then(u => { if (u) el.style.backgroundImage = `url('${u}')`; });
  }
}, { rootMargin: '300px' });
function hydrateThumbs() { $$('[data-thumb],[data-thumb-bg],[data-conv]').forEach(el => thumbObserver.observe(el)); }

// ================= Olaylar =================
function openItem(cat, p) {
  if (typeof p === 'string' && p.startsWith('yt:')) { openYT(p.slice(3)); return; }
  const it = (S.lib[cat] || []).find(x => x.path === p);
  if (!it) return;
  if (cat === 'music') { const list = S.view === 'music' ? (S._lastList || S.lib.music) : S.lib.music; playQueue(list, Math.max(0, list.findIndex(x => x.path === p))); return; }
  if (cat === 'tv') { const pl = it.sub === 'Series' ? S.lib.tv.filter(x => x.sub === 'Series' && seriesKey(x) === seriesKey(it)).sort((a, b) => natural(a.path, b.path)) : null; openVideo(it, 'tv', pl); return; }
  if (cat === 'photos') { if (S.view !== 'photos') { go('photos', 'all'); } const i = S._photoList.findIndex(x => x.path === p); openLightbox(i); return; }
  if (cat === 'edu') { if (it.type === 'doc') openDoc(it); else openVideo(it, 'edu', lessonsOf(it.sub).filter(x => x.type === 'video')); }
}

function bindMain() {
  const root = document;
  $$('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go, HOME_TAB[b.dataset.go]));
  $$('th[data-sort]').forEach(h => h.onclick = () => MusicSort.header(h.dataset.sort));
  $$('[data-art-menu]').forEach(b => b.onclick = (e) => { e.stopPropagation(); mergeArtistModal(b.dataset.artMenu); });
  $$('[data-unmerge]').forEach(b => b.onclick = (e) => { e.stopPropagation(); unmergeArtist(b.dataset.unmerge); });
  bindTabButtons();
  $$('[data-detail]').forEach(b => b.onclick = (e) => { if (e.target.closest('[data-play-group]')) return; S.detail = { kind: b.dataset.detail, key: b.dataset.key }; render(); $('#main').scrollTop = 0; });
  $$('[data-open]').forEach(b => b.onclick = (e) => { e.stopPropagation(); openItem(b.dataset.open, b.dataset.path); });
  $$('[data-recent]').forEach(b => b.onclick = () => { const r = S.recent.find(x => x.path === b.dataset.recent); if (r) openItem(r.cat, r.path); });
  $$('[data-play-group]').forEach(b => b.onclick = (e) => { e.stopPropagation(); const list = S.lib.music.filter(t => (t.album || 'Unknown Album') === b.dataset.key).sort((a, b) => (a.track || 0) - (b.track || 0)); playQueue(list, 0); });
  $$('tr.row').forEach(r => r.onclick = (e) => { if (e.target.closest('[data-menu]')) return; playQueue(S._lastList, +r.dataset.track); });
  $$('[data-menu]').forEach(b => b.onclick = (e) => { e.stopPropagation(); trackMenu(b, S._lastList[+b.dataset.menu], !!b.dataset.inpl); });
  $$('[data-ph]').forEach(b => b.onclick = () => openLightbox(+b.dataset.ph));
  $$('[data-act]').forEach(b => b.onclick = () => act(b.dataset.act));
  $$('[data-yt-open]').forEach(b => b.onclick = (e) => { e.stopPropagation(); openYT(b.dataset.ytOpen); });
  $$('[data-course-edit]').forEach(b => b.onclick = (e) => { e.stopPropagation(); courseModal(b.dataset.courseEdit); });
  $$('[data-yt-tool]').forEach(b => b.onclick = (e) => { e.stopPropagation(); ytTool(b.dataset.ytTool, b.dataset.id); });
  $$('[data-live]').forEach(b => b.onclick = () => { const i = +b.dataset.live; go('tv', 'iptv'); IptvView.playHome(i); });
  const z = $('#zoom'); if (z) z.oninput = () => setZoom(+z.value);
}
function setZoom(v) {
  S.zoom = Math.max(90, Math.min(340, v));
  try { localStorage.setItem('db.zoom', S.zoom); } catch {}
  const w = $('#phWrap'); if (w) w.style.setProperty('--z', S.zoom + 'px');
  const z = $('#zoom'); if (z) { z.value = S.zoom; z.style.setProperty('--p', ((S.zoom - 90) / 250 * 100) + '%'); }
}
async function act(a) {
  if (a === 'play-all') playQueue(S._lastList, 0);
  if (a === 'shuffle-all' || a === 'shuffle-detail') { P.shuffle = true; const l = a === 'shuffle-all' ? S._lastList : detailTracks(); playQueue(l, Math.floor(Math.random() * l.length)); }
  if (a === 'play-detail') playQueue(detailTracks(), 0);
  if (a === 'back') { S.detail = null; render(); }
  if (a === 'yt-add') ytAddModal();
  if (a === 'pomo') pomoStartModal();
  if (a === 'dupes-scan') dupesScan();
  if (a === 'zoom-in') setZoom(S.zoom + 40);
  if (a === 'zoom-out') setZoom(S.zoom - 40);
  if (a === 'new-playlist') { const name = await promptModal('New playlist', 'Playlist name'); if (name) { S.playlists.push({ id: 'pl' + Date.now(), name, tracks: [] }); await api.savePlaylists(S.playlists); render(); } }
  if (a === 'pl-cover') plCover();
  if (a === 'pl-cover-rm') { const p = S.playlists.find(p => p.id === S.detail.key); if (p) { delete p.cover; await api.savePlaylists(S.playlists); render(); } }
  if (a === 'pl-rename') { const p = S.playlists.find(p => p.id === S.detail.key); const n = p && await promptModal('Rename playlist', 'Playlist name', 'Save', p.name); if (n) { p.name = n; await api.savePlaylists(S.playlists); render(); } }
  if (a === 'delete-playlist') { S.playlists = S.playlists.filter(p => p.id !== S.detail.key); await api.savePlaylists(S.playlists); S.detail = null; render(); }
}

function trackMenu(anchor, track, inPl) {
  closeMenu();
  const m = document.createElement('div'); m.className = 'menu';
  m.innerHTML = `<button data-m="play">${icon('play')}Play</button><button data-m="next">${icon('next')}Play next</button><button data-m="folder">${icon('folder')}Show in folder</button><button data-m="edit">${icon('pencil')}Edit info…</button>
    ${inPl ? `<button data-m="rm">${icon('trash')}Remove from playlist</button>` : ''}
    <hr><div class="lbl">Add to playlist</div>${S.playlists.map(p => `<button data-pl="${esc(p.id)}">${icon('listMusic')}${esc(p.name)}</button>`).join('')}<button data-m="newpl">${icon('plus')}New playlist…</button>`;
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect();
  m.style.top = Math.min(r.bottom + 6, innerHeight - m.offsetHeight - 10) + 'px';
  m.style.left = (r.right - m.offsetWidth) + 'px';
  m.onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const k = b.dataset.m;
    if (k === 'play') playQueue([track], 0);
    if (k === 'next') playNext(track);
    if (k === 'edit') { closeMenu(); trackEditModal(track); return; }
    if (k === 'folder') api.showInFolder(track.path);
    if (k === 'rm') { const p = S.playlists.find(p => p.id === S.detail.key); p.tracks = p.tracks.filter(x => x !== track.path); await api.savePlaylists(S.playlists); render(); }
    if (k === 'newpl') { closeMenu(); const name = await promptModal('New playlist', 'Playlist name'); if (name) { S.playlists.push({ id: 'pl' + Date.now(), name, tracks: [track.path] }); await api.savePlaylists(S.playlists); toast('music', 'Added to ' + name, track.title || track.name); render(); } return; }
    if (b.dataset.pl) { const p = S.playlists.find(p => p.id === b.dataset.pl); if (!p.tracks.includes(track.path)) p.tracks.push(track.path); await api.savePlaylists(S.playlists); toast('music', 'Added to ' + p.name, track.title || track.name); }
    closeMenu();
  };
  setTimeout(() => document.addEventListener('click', closeMenu, { once: true }), 0);
}
function closeMenu() { $$('.menu').forEach(m => m.remove()); }

// ---------- Modal / toast ----------
function promptModal(title, placeholder, okLabel = 'Create', value = '') {
  return new Promise(res => {
    const bg = document.createElement('div'); bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal"><h2>${esc(title)}</h2><div class="sub"></div><div class="field"><input id="pm" placeholder="${esc(placeholder)}"></div>
      <div class="actions"><button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>${esc(okLabel)}</button></div></div>`;
    document.body.appendChild(bg);
    const inp = $('#pm', bg); inp.value = value; inp.focus(); inp.select();
    const done = (v) => { bg.remove(); res(v); };
    $('[data-c]', bg).onclick = () => done(null);
    $('[data-ok]', bg).onclick = () => done(inp.value.trim() || null);
    inp.onkeydown = (e) => { if (e.key === 'Enter') done(inp.value.trim() || null); if (e.key === 'Escape') done(null); };
  });
}
function toast(cat, title, text) {
  const c = CATS[cat] || CATS.star;
  const t = document.createElement('div'); t.className = 'toast';
  t.innerHTML = `<div class="ti" style="background:${c.color}22;color:${c.color}">${icon(c.icon)}</div><div><b>${esc(title)}</b><span>${esc(text || '')}</span></div>`;
  $('#toasts').appendChild(t);
  setTimeout(() => { t.style.transition = '.3s'; t.style.opacity = '0'; t.style.transform = 'translateX(20px)'; setTimeout(() => t.remove(), 300); }, 4200);
}

function openSettings() {
  const s = S.settings;
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal settings-modal"><h2>Settings</h2><div class="sub">DotBase creates its folders here and watches them live.</div>
    ${IOS ? `<div class="field"><label>DotBase folder</label><div class="inp" id="stRoot">Files › On My iPhone › DotBase</div>
      <div class="hint">Put films in TV (Movies / Series / TV Shows), lessons in Edu, photos and videos in Media. iPhone plays mp4, mov and m4v; mkv and avi need converting first.</div></div>` : `<div class="field"><label>DotBase folder</label><div class="row"><div class="inp" id="stRoot">${esc(s.rootPath)}</div><button class="btn" id="stPick">${icon('folder')}Change</button></div>
      <div class="hint">Music, TV (Movies / Series / TV Shows), Media and Edu are created inside.</div></div>`}
    <div class="field"><label>Language</label><select class="sel" id="stLang" data-no-i18n>${[['system', 'System / Sistem'], ['en', 'English'], ['tr', 'Türkçe']].map(([k, l]) => `<option value="${k}" ${(typeof I18N !== 'undefined' ? I18N.choice() : 'system') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="field"><label>Appearance</label><div class="seg" id="stTheme">${[['dark', 'Dark'], ['light', 'Light'], ['system', 'System']].map(([k, l]) => `<button data-th="${k}" class="${(s.theme || 'dark') === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    ${IOS ? '' : `<div class="field"><label>Voice Manager model</label><select class="sel" id="stVoice">${[['tiny', 'Tiny — fastest (~40 MB), weaker Turkish'], ['base', 'Base — balanced (~80 MB)'], ['small', 'Small — best Turkish (~250 MB), slower']].map(([k, l]) => `<option value="${k}" ${(s.voiceModel || 'base') === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <div class="hint">Downloaded once on first use, then works offline. Click the mic in the top bar to dictate (Esc stops). The TR+EN chip switches language.${S.os === 'linux' ? ' On Linux the first use also builds the speech engine (needs git, cmake and g++); the microphone is recorded with parec or arecord.' : ''}</div></div>`}
    <div class="field"><label>Location (for Star)</label><div class="row"><input id="stCity" value="${esc(s.city || '')}" placeholder="City"><input id="stLat" value="${s.lat}" placeholder="Lat"><input id="stLon" value="${s.lon}" placeholder="Lon"></div></div>
    <div class="field"><label>lightpollutionmap.info API key (optional)</label><input id="stKey" value="${esc(s.lpKey || '')}" placeholder="Paste key for live light-pollution data">
      <div class="hint">Without a key, Star shows clouds, seeing, moon & planets — light pollution needs the key.</div></div>
    ${S.os === 'linux' && !S.systemShortcuts && S.mode === 'all' ? `<div class="field"><label>Separate apps</label><div class="row"><button class="btn" id="stShortcuts">${icon('plus')}Add app shortcuts</button></div>
      <div class="hint">Adds DotBase Music, TV, Edu, Media and Star to your app menu. Each one opens only its own part. From a terminal: dotbase --app music</div></div>` : ''}
    ${integrationsHTML()}
    ${DotOS.html()}
    <div class="st-section">${icon('download')}Data</div>
    ${backupFieldHTML()}
    <div class="actions"><button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>Save</button></div></div>`;
  document.body.appendChild(bg);
  bindBackup(bg);
  const integrations = bindIntegrations(bg);
  const dotos = DotOS.bind(bg);
  const sc = $('#stShortcuts', bg);
  if (sc) sc.onclick = () => api.createShortcuts().then(p => toast('music', 'Shortcuts added', p), e => toast('music', 'Could not add shortcuts', String(e))); 
  let root = s.rootPath, theme = s.theme || 'dark';
  $$('#stTheme button', bg).forEach(b => b.onclick = () => { theme = b.dataset.th; try { localStorage.setItem('db.themeChosen', '1'); } catch {} $$('#stTheme button', bg).forEach(x => x.classList.toggle('on', x === b)); applyTheme(theme); });
  if ($('#stPick', bg)) $('#stPick', bg).onclick = async () => { const p = await api.chooseRoot(); if (p) { root = p; $('#stRoot', bg).textContent = p; } };
  $('[data-c]', bg).onclick = () => { applyTheme(s.theme); bg.remove(); };
  $('[data-ok]', bg).onclick = async () => {
    const ns = { rootPath: root, city: $('#stCity', bg).value.trim(), lat: parseFloat($('#stLat', bg).value) || s.lat, lon: parseFloat($('#stLon', bg).value) || s.lon, lpKey: $('#stKey', bg).value.trim(), theme, voiceModel: ($('#stVoice', bg) || {}).value || s.voiceModel || 'base', ...integrations(), ...dotos() };
    const tmdbChanged = ns.tmdbKey !== (s.tmdbKey || '');
    const rootChanged = root !== s.rootPath;
    S.settings = await api.saveSettings(ns);
    bg.remove();
    // Language: English or Turkish (i18n.js); a change reloads the window.
    const lang = ($('#stLang', bg) || {}).value;
    if (lang && typeof I18N !== 'undefined' && lang !== I18N.choice()) return I18N.set(lang);
    if (rootChanged) S.lib = await api.scanAll();
    if (window.StarView) StarView.invalidate();
    if (tmdbChanged) { TM.failed = false; TM.queue = []; }
    npConfig();
    render();
  };
  bg.onclick = (e) => { if (e.target === bg) { applyTheme(S.settings.theme); bg.remove(); } };
}

// ---------- Üst bar ----------
function bindTop() {
  $('#logo').onclick = () => go('home');
  const inp = $('#search');
  let searchTimer = null;
  inp.oninput = () => {
    S.query = inp.value;
    $('#searchClear').hidden = !S.query; $('#searchKbd').hidden = !!S.query;
    if (S.view === 'star' || S.view === 'map') return;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => render(true), 120);   // her tuşta değil, yazmayı bırakınca; logo/sidebar yeniden çizilmez
  };
  inp.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { clearTimeout(searchTimer); S.query = inp.value; if (S.view !== 'star') render(true); NicView.enter(); } };
  $('#searchClear').onclick = (e) => { e.preventDefault(); inp.value = ''; inp.oninput(); inp.focus(); };
  $('#btnSettings').onclick = openSettings;
  $('#btnProfile').onclick = IOS ? openComputer : openProfile;   // iPhone: the account is the computer's
  $('#logo').title = 'DotBase home';
  $('#btnTheme').onclick = toggleTheme;
  $('#btnMic').onclick = () => VoiceManager.toggle();
  document.addEventListener('keydown', (e) => {
    const typing = ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName);
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); inp.focus(); inp.select(); }
    if (e.key === 'Escape') { if ($('.modal-bg')) $('.modal-bg').remove(); else if ($('.overlay')) closeOverlays(); else if (FP.open && !typing) toggleFull(false); else if (typing) inp.blur(); }
    const ov = $('.overlay');
    if (ov && ov._nav && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) ov._nav(e.key === 'ArrowRight' ? 1 : -1);
    if (!typing && !ov && P.queue.length) {
      const a = audio();
      if (e.code === 'Space') { e.preventDefault(); a.paused ? a.play() : a.pause(); }
      else if (e.key === 'MediaTrackNext' || (e.ctrlKey && e.key === 'ArrowRight')) { e.preventDefault(); nextTrack(); }
      else if (e.key === 'MediaTrackPrevious' || (e.ctrlKey && e.key === 'ArrowLeft')) { e.preventDefault(); prevTrack(); }
      else if (e.key === 'MediaPlayPause') { e.preventDefault(); a.paused ? a.play() : a.pause(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); a.currentTime = Math.min(a.duration || 1e9, a.currentTime + 5); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); a.currentTime = Math.max(0, a.currentTime - 5); }
    }
  });
  audio().addEventListener('play', updatePlayingRows);
  audio().addEventListener('pause', updatePlayingRows);
}

// ================= Video / foto dönüştürme (mpg, avi, wmv, flv, tiff, heic… için) =================
// Chromium bu formatların çoğunu oynatamaz; ana süreç ffmpeg ile bir kez mp4/jpg'e çevirip önbelleğe alır.
const NON_NATIVE_VIDEO = new Set(['.mpg', '.mpeg', '.mpe', '.mpg2', '.m2v', '.mp2v', '.mts', '.m2ts', '.ts', '.tp', '.trp', '.vob', '.3gp', '.3g2', '.3gpp', '.avi', '.flv', '.f4v',
  '.wmv', '.asf', '.ogm', '.divx', '.xvid', '.rm', '.rmvb', '.mxf', '.mod', '.tod', '.dv', '.hevc', '.h264', '.265']);
const NON_NATIVE_IMG = new Set(['.tif', '.tiff', '.heic', '.heif', '.jxl', '.dng', '.cr2', '.cr3', '.nef', '.arw', '.orf', '.rw2', '.raf', '.pef', '.srw']);
if (IOS) ['.heic', '.heif', '.tif', '.tiff'].forEach(e => NON_NATIVE_IMG.delete(e));   // iPhone shows these itself
const convListeners = new Map();
async function prepareVideo(item, statusEl) {
  if (statusEl) { statusEl.hidden = false; statusEl.textContent = 'Converting for playback… 0%'; }
  convListeners.set(item.path, (d) => { if (statusEl) statusEl.textContent = `Converting for playback… ${d.pct}%`; });
  let r = null;
  try { r = await api.videoPrepare(item.path, item.mtime); } catch (_) {}
  convListeners.delete(item.path);
  if (r && r.ok) { if (statusEl) statusEl.hidden = true; return r.file; }
  if (statusEl) statusEl.textContent = r && r.error === 'no-ffmpeg' ? 'This format needs ffmpeg — install it with your package manager.' : 'Could not convert this video.';
  return null;
}
function attachVideo(v, item, statusEl) {
  let tried = false;
  const convert = async () => {
    if (tried) return; tried = true;
    const f = await prepareVideo(item, statusEl);
    if (f && v.isConnected) { v.src = url(f); v.play().catch(() => {}); }
  };
  if (IOS) {                                            // iPhone: no ffmpeg, so explain instead of converting
    const cannot = () => { if (!statusEl) return; statusEl.hidden = false; const ext = (item.ext || '').toLowerCase(); statusEl.textContent = ['.mp4', '.m4v', '.mov'].includes(ext) ? 'iPhone could not play this file: its video or audio format is not supported. Convert it to mp4 (H.264 + AAC) on the computer.' : `iPhone cannot play ${ext.replace('.', '').toUpperCase() || 'these'} files. Convert it to mp4 on the computer.`; };
    v.addEventListener('error', cannot);
    if (NON_NATIVE_VIDEO.has(item.ext)) cannot(); else v.src = url(item.path);
    return;
  }
  v.addEventListener('error', convert);                 // tarayıcı codec'i çözemezse (HEVC, DTS…) otomatik dönüştür
  if (NON_NATIVE_VIDEO.has(item.ext)) convert(); else v.src = url(item.path);
}

// ================= Müzik: sanatçı birleştirme + şarkı bilgisi düzenleme =================
// Orijinal etiketler artist0/title0/album0'da saklanır; kullanıcı düzenlemeleri ve takma adlar (alias) üstüne uygulanır.
function normalizeMusic() {
  const al = S.settings.artistAliases || {}, ed = S.settings.trackEdits || {};
  for (const t of S.lib.music) {
    if (t.artist0 === undefined) { t.artist0 = t.artist || ''; t.title0 = t.title || ''; t.album0 = t.album || ''; }
    const e = ed[t.path] || {};
    let a = e.artist || t.artist0 || 'Unknown Artist', hops = 0;
    while (al[a] && hops++ < 10) a = al[a];
    t.artist = a === 'Unknown Artist' ? '' : a;
    t.title = e.title || t.title0;
    t.album = e.album || t.album0;
  }
}
async function saveMusicMeta(patch) {
  S.settings = { ...S.settings, ...patch };
  await api.saveSettings(patch);
  normalizeMusic();
}
function mergeArtistModal(name) {
  const names = [...new Set(S.lib.music.map(t => t.artist || 'Unknown Artist'))].filter(n => n !== name).sort(natural);
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal"><h2>Merge / rename “${esc(name)}”</h2><div class="sub">All songs by this artist move under the name you choose. Pick an existing artist to merge, or type a new name to rename. You can separate them again later.</div>
    <div class="field"><label>New artist name</label><input id="maName" list="maList" placeholder="e.g. Joji" autocomplete="off"><datalist id="maList">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist><div class="hint" id="maHint"></div></div>
    <div class="actions"><button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>Merge</button></div></div>`;
  document.body.appendChild(bg);
  const inp = $('#maName', bg); inp.focus();
  const done = async () => {
    let to = inp.value.trim();
    if (!to || to === name) { $('#maHint', bg).textContent = 'Type or pick a different name.'; return; }
    const al = { ...(S.settings.artistAliases || {}) };
    let hops = 0; while (al[to] && hops++ < 10) to = al[to];
    if (to === name) { $('#maHint', bg).textContent = 'Already the same artist.'; return; }
    for (const k of Object.keys(al)) if (al[k] === name) al[k] = to;   // daha önce "name"e bağlananlar yeni isme taşınır
    al[name] = to;
    await saveMusicMeta({ artistAliases: al });
    if (S.detail && S.detail.kind === 'artist') S.detail = { kind: 'artist', key: to };
    bg.remove(); render(); toast('music', 'Artists merged', `${name} → ${to}`);
  };
  $('[data-c]', bg).onclick = () => bg.remove();
  $('[data-ok]', bg).onclick = done;
  inp.onkeydown = (e) => { if (e.key === 'Enter') done(); };
  bg.onclick = (e) => { if (e.target === bg) bg.remove(); };
}
async function unmergeArtist(from) {
  const al = { ...(S.settings.artistAliases || {}) };
  delete al[from];
  await saveMusicMeta({ artistAliases: al });
  render(); toast('music', 'Artist separated', from);
}
function trackEditModal(t) {
  const ed = (S.settings.trackEdits || {})[t.path] || {};
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal"><h2>Edit song info</h2><div class="sub">Changes are stored in DotBase only — your files are not touched.</div>
    <div class="field"><label>Title</label><input id="teT" value="${esc(ed.title || t.title0 || t.name)}"></div>
    <div class="field"><label>Artist</label><input id="teA" value="${esc(ed.artist || t.artist0 || '')}" placeholder="Unknown Artist"></div>
    <div class="field"><label>Album</label><input id="teB" value="${esc(ed.album || t.album0 || '')}" placeholder="—"></div>
    <div class="actions"><button class="btn" data-reset>Reset</button><button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>Save</button></div></div>`;
  document.body.appendChild(bg);
  $('#teT', bg).focus();
  const all = { ...(S.settings.trackEdits || {}) };
  const commit = async (obj) => { if (obj && Object.keys(obj).length) all[t.path] = obj; else delete all[t.path]; await saveMusicMeta({ trackEdits: all }); bg.remove(); render(); };
  $('[data-c]', bg).onclick = () => bg.remove();
  $('[data-reset]', bg).onclick = () => commit(null);
  $('[data-ok]', bg).onclick = () => {
    const o = {}, T = $('#teT', bg).value.trim(), A = $('#teA', bg).value.trim(), B = $('#teB', bg).value.trim();
    if (T && T !== (t.title0 || t.name)) o.title = T;
    if (A && A !== t.artist0) o.artist = A;
    if (B && B !== t.album0) o.album = B;
    commit(o);
  };
  bg.onclick = (e) => { if (e.target === bg) bg.remove(); };
}

// ================= Resim seçme / playlist kapağı =================
function pickImage() {
  return new Promise(res => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*';
    inp.onchange = () => res(inp.files[0] || null);
    inp.addEventListener('cancel', () => res(null));
    inp.click();
  });
}
function squareDataUrl(file, size) {
  return new Promise((res, rej) => {
    const u = URL.createObjectURL(file), im = new Image();
    im.onload = () => {
      const c = document.createElement('canvas'); c.width = c.height = size;
      const m = Math.min(im.width, im.height);
      c.getContext('2d').drawImage(im, (im.width - m) / 2, (im.height - m) / 2, m, m, 0, 0, size, size);
      URL.revokeObjectURL(u); res(c.toDataURL('image/jpeg', 0.9));
    };
    im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('bad image')); };
    im.src = u;
  });
}
async function plCover() {
  const p = S.playlists.find(p => p.id === S.detail.key); if (!p) return;
  const f = await pickImage(); if (!f) return;
  try {
    p.cover = await api.saveImage('playlist-' + p.id, await squareDataUrl(f, 640));
    await api.savePlaylists(S.playlists); render(); toast('music', 'Cover updated', p.name);
  } catch { toast('music', 'Could not read that image', ''); }
}

// ================= Profil =================
function renderAvatar() {
  const b = $('#btnProfile'), p = S.profile || {};
  const ini = (p.name || p.email || '').trim().split(/\s+/).map(x => x[0]).slice(0, 2).join('').toUpperCase();
  b.innerHTML = p.avatar ? `<img src="${url(p.avatar)}" alt="">` : (ini ? `<span>${esc(ini)}</span>` : icon('user'));
  b.title = p.name ? `${p.name} — profile` : 'Profile';
}
function openProfile() {
  const pr = S.profile || {};
  let avatar;                           // undefined: değişmedi · '': kaldırıldı · dataURL: yeni
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal"><h2>${pr.hasPassword ? 'Account' : 'Create account'}</h2><div class="sub">DotBase on your iPhone and DB Music sign in with this name and password.</div>
    <div class="pf-photo"><div class="pf-av" id="pfAv"></div><div class="btn-row"><button class="btn" data-pick>${icon('photos')}Change photo</button><button class="btn" data-rmv>Remove</button></div></div>
    <div class="field"><label>Name</label><input id="pfName" value="${esc(pr.name || '')}" placeholder="Your name" autocomplete="off"></div>
    <div class="field"><label>Email</label><input id="pfMail" value="${esc(pr.email || '')}" placeholder="you@example.com" autocomplete="off"></div>
    <div class="field"><label>Password</label><input id="pfPw" type="password" placeholder="${pr.hasPassword ? '•••••••• (leave blank to keep)' : 'Choose a password'}" autocomplete="new-password">
      <div class="hint" id="pfHint">Kept only on this computer, as a salted hash. Changing it signs every phone out.</div></div>
    <div class="actions"><button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>Save</button></div></div>`;
  document.body.appendChild(bg);
  const paint = () => {
    const src = avatar === undefined ? (pr.avatar ? url(pr.avatar) : null) : (avatar || null);
    const ini = ($('#pfName', bg).value || $('#pfMail', bg).value || '').trim().split(/\s+/).map(x => x[0]).slice(0, 2).join('').toUpperCase();
    $('#pfAv', bg).innerHTML = src ? `<img src="${src}" alt="">` : (ini ? `<span>${esc(ini)}</span>` : icon('user'));
  };
  paint();
  $('#pfName', bg).oninput = paint;
  $('[data-pick]', bg).onclick = async () => { const f = await pickImage(); if (!f) return; try { avatar = await squareDataUrl(f, 256); paint(); } catch { $('#pfHint', bg).textContent = 'Could not read that image.'; } };
  $('[data-rmv]', bg).onclick = () => { avatar = ''; paint(); };
  $('[data-c]', bg).onclick = () => bg.remove();
  bg.onclick = (e) => { if (e.target === bg) bg.remove(); };
  $('[data-ok]', bg).onclick = async () => {
    const name = $('#pfName', bg).value.trim(), email = $('#pfMail', bg).value.trim(), pw = $('#pfPw', bg).value;
    const hint = $('#pfHint', bg), bad = (m) => { hint.textContent = m; hint.style.color = '#ff6b6b'; };
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad('That email address doesn’t look right.');
    if (pw && pw.length < 6) return bad('Password must be at least 6 characters.');
    let av;
    if (avatar === '') av = ''; else if (avatar) av = await api.saveImage('avatar', avatar);
    S.profile = await api.saveProfile({ name, email, password: pw || undefined, avatar: av });
    renderAvatar(); bg.remove(); toast('star', 'Profile saved', name || email);
  };
}

// ================= Uygulama Home sekmeleri =================
function musicHome() {
  const L = S.lib.music;
  const head = (sub) => { const h = new Date().getHours(); return `<div class="page-head"><div><div class="eyebrow">Music</div><h1>${h < 6 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'}</h1><div class="sub">${sub}</div></div>
    <div class="btn-row"><button class="btn" data-act="shuffle-all">${icon('shuffle')}Shuffle all</button><button class="btn primary" data-act="play-all">${icon('play')}Play all</button></div></div>`; };
  if (S.query.trim()) {
    const list = findSongs(L);
    return head(`${list.length} results`) + songResults(list);
  }
  S._lastList = L.slice();
  const albums = groupBy(L, t => t.album || 'Unknown Album'), artists = groupBy(L, t => t.artist || 'Unknown Artist');
  const played = S.recent.filter(r => r.cat === 'music').map(r => findTrack(r.path)).filter(Boolean).slice(0, 12);
  const tcard = (t) => `<div class="card" data-open="music" data-path="${esc(t.path)}"><div class="art">${art(t)}<div class="play-fab">${icon('play')}</div></div><h4>${esc(t.title || t.name)}</h4><p>${esc(t.artist || 'Unknown Artist')}</p></div>`;
  const topAlbums = [...albums].filter(([n]) => n !== 'Unknown Album').sort((a, b) => b[1].length - a[1].length).slice(0, 8);
  const topArtists = [...artists].filter(([n]) => n !== 'Unknown Artist').sort((a, b) => b[1].length - a[1].length).slice(0, 8);
  return head(`${L.length} songs · ${albums.size} albums · ${artists.size} artists`) + recapBanner() + MusicDupes.banner() +
    (played.length ? `<div class="section-title">Jump back in</div><div class="cards">${played.slice(0, 6).map(tcard).join('')}</div>` : '') +
    musicHomeExtras() + smartRowHTML(false) +
    `<div class="section-title">Recently added<small>${Math.min(12, L.length)} of ${L.length}</small></div><div class="cards">${L.slice(0, 12).map(tcard).join('')}</div>` +
    (topAlbums.length ? `<div class="section-title">Albums<button class="link" data-tab="albums">See all</button></div><div class="cards">${topAlbums.map(([name, tr]) => { const c = tr.find(t => t.cover) || tr[0];
      return `<div class="card" data-detail="album" data-key="${esc(name)}"><div class="art">${art(c)}<div class="play-fab" data-play-group="album" data-key="${esc(name)}">${icon('play')}</div></div><h4>${esc(name)}</h4><p>${esc(tr[0].artist || 'Unknown Artist')} · ${tr.length} songs</p></div>`; }).join('')}</div>` : '') +
    (topArtists.length ? `<div class="section-title">Artists<button class="link" data-tab="artists">See all</button></div><div class="cards">${topArtists.map(([name, tr]) => { const c = tr.find(t => t.cover) || tr[0];
      return `<div class="card round" data-detail="artist" data-key="${esc(name)}"><div class="art">${art(c)}</div><h4>${esc(name)}</h4><p>${tr.length} songs</p></div>`; }).join('')}</div>` : '');
}
function seriesCard(name, eps) {
  const first = eps.slice().sort((a, b) => natural(a.path, b.path))[0];
  const watched = eps.filter(e => prog(e.path) > 0.95).length;
  return posterHTML({ ...first, name }, `${eps.length} episodes · ${watched} watched`).replace(`data-open="tv" data-path="${esc(first.path)}"`, `data-detail="series" data-key="${esc(name)}"`);
}
function tvHome() {
  const L = S.lib.tv, sp = tvSplit();
  const head = `<div class="page-head"><div><div class="eyebrow">TV</div><h1>Home</h1><div class="sub">${sp.movies.length} movies · ${groupBy(sp.series, seriesKey).size} series · ${sp.shows.length} shows</div></div></div>`;
  if (!L.length) return head + emptyState('tv', 'No videos yet', 'Put films in <b>TV/Movies</b>, series in <b>TV/Series/Show Name/</b> and recordings in <b>TV/TV Shows</b>.') + IptvView.homeRow();
  const cont = L.filter(x => { const p = prog(x.path); return p > 0.02 && p < 0.95; }).sort((a, b) => S.progress[b.path].at - S.progress[a.path].at);
  const hero = cont[0];
  const recent = filterQ(L.filter(x => x.sub !== 'Series')).slice(0, 12);
  const series = [...groupBy(sp.series, seriesKey)].filter(([k, eps]) => { const q = S.query.trim().toLocaleLowerCase('tr'); return !q || k.toLocaleLowerCase('tr').includes(q); }).sort((a, b) => natural(a[0], b[0])).slice(0, 8);
  return (hero && !S.query ? `<div class="tv-hero" ${tvBackdrop(hero) ? `style="background-image:url('${tvBackdrop(hero)}')"` : hero.poster ? `style="background-image:url('${url(hero.poster)}')"` : hero.thumb ? `style="background-image:url('${hero.thumb}')"` : `data-thumb-bg="${esc(hero.path)}"`}><div class="in">
        <div class="eyebrow" style="color:var(--tv)">Continue watching</div><h2>${esc(prettyName(hero.name))}</h2>
        <p>${fmtTime(S.progress[hero.path].d - S.progress[hero.path].t)} left</p>${tvAboutHTML(hero)}
        <div class="prog"><i style="width:${prog(hero.path) * 100}%"></i></div>
        <button class="btn primary" data-open="tv" data-path="${esc(hero.path)}">${icon('play')}Resume</button></div></div>` : head) +
    IptvView.homeRow() +
    (cont.length > 1 && !S.query ? `<div class="section-title">Continue watching<small>${cont.length - 1} more</small></div><div class="posters">${cont.slice(1, 7).map(m => posterHTML(m)).join('')}</div>` : '') +
    (recent.length ? `<div class="section-title">Recently added<button class="link" data-tab="movies">All movies</button></div><div class="posters">${recent.map(m => posterHTML(m)).join('')}</div>` : '') +
    (series.length ? `<div class="section-title">Series<button class="link" data-tab="series">See all</button></div><div class="posters">${series.map(([name, eps]) => seriesCard(name, eps)).join('')}</div>` : '');
}

init();
