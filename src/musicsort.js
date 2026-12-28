// Music: the user picks how Songs, Albums, Playlists, Favorites and the songs inside an album,
// artist or playlist are ordered. The choice is kept per page in settings.musicSort.
const MusicSort = (() => {
  // [key, label, first direction]
  const TRACK = [['added', 'Recently added', 'desc'], ['title', 'Title', 'asc'], ['artist', 'Artist', 'asc'], ['album', 'Album', 'asc'], ['dur', 'Duration', 'desc'], ['plays', 'Most played', 'desc']];
  const OPTS = {
    songs: TRACK,
    favorites: [['default', 'Recently starred', 'asc'], ...TRACK],
    album: [['default', 'Track number', 'asc'], ...TRACK],
    artist: [['default', 'Library order', 'asc'], ...TRACK],
    playlist: [['default', 'Playlist order', 'asc'], ...TRACK],
    smart: [['default', 'Default', 'asc'], ...TRACK],
    albums: [['title', 'Name', 'asc'], ['added', 'Recently added', 'desc'], ['artist', 'Artist', 'asc'], ['year', 'Year', 'desc'], ['count', 'Most songs', 'desc'], ['plays', 'Most played', 'desc']],
    playlists: [['default', 'Your order', 'asc'], ['added', 'Recently created', 'desc'], ['title', 'Name', 'asc'], ['count', 'Most songs', 'desc'], ['plays', 'Most played', 'desc']]
  };
  const FIRST = { songs: 'added', albums: 'title' };
  const saveSoon = exDebounce(() => api.saveSettings({ musicSort: S.settings.musicSort }), 300);

  // Which page is showing: songs | favorites | albums | playlists | album | artist | playlist | smart
  function ctx() {
    if (S.view !== 'music') return null;
    if (S.detail) return ['album', 'artist', 'playlist', 'smart'].includes(S.detail.kind) ? S.detail.kind : null;
    const t = S.tab.music;
    return ['songs', 'favorites', 'albums', 'playlists'].includes(t) ? t : null;
  }
  function get(c = ctx()) {
    const o = OPTS[c]; if (!o) return null;
    const s = (S.settings.musicSort || {})[c];
    const opt = s && o.find(x => x[0] === s.key);
    if (opt) return { key: opt[0], dir: s.dir === 'desc' ? 'desc' : 'asc' };
    const d = o.find(x => x[0] === (FIRST[c] || 'default')) || o[0];
    return { key: d[0], dir: d[2] };
  }
  function set(c, key, dir) {
    const o = OPTS[c]; if (!o) return;
    const opt = o.find(x => x[0] === key); if (!opt) return;
    S.settings.musicSort = { ...(S.settings.musicSort || {}), [c]: { key, dir: dir || opt[2] } };
    saveSoon();
    const st = $('#main').scrollTop;
    render(true);
    $('#main').scrollTop = st;
  }

  const plays = (p) => (playStatsAll()[p] || {}).n || 0;   // every device together (recap.js)
  const cmpText = (x, y) => (!x || !y) ? (!x && !y ? 0 : !x ? 1 : -1) : natural(String(x), String(y));   // empty values always last

  function tracks(list, c = ctx()) {
    const s = get(c); if (!s || s.key === 'default') return s && s.dir === 'desc' ? list.slice().reverse() : list;
    const m = s.dir === 'asc' ? 1 : -1, k = s.key;
    const num = { added: t => t.mtime || t.added || 0, dur: t => t.duration || 0, plays: t => plays(t.path) }[k];
    const txt = { title: t => t.title || t.name, artist: t => t.artist || '', album: t => t.album || '' }[k];
    return list.slice().sort((a, b) => {
      if (num) return (num(a) - num(b)) * m || natural(a.title || a.name || '', b.title || b.name || '');
      const r = cmpText(txt(a), txt(b));
      return (!txt(a) || !txt(b)) ? r : r * m || (k === 'album' ? (a.track || 0) - (b.track || 0) : 0);
    });
  }
  // groups: [[name, tracks], ...] from groupBy
  function albums(groups) {
    const s = get('albums'), m = s.dir === 'asc' ? 1 : -1;
    const v = {
      added: tr => Math.max(...tr.map(t => t.mtime || 0)),
      year: tr => +(tr.find(t => t.year) || {}).year || 0,
      count: tr => tr.length,
      plays: tr => tr.reduce((a, t) => a + plays(t.path), 0)
    }[s.key];
    return groups.slice().sort((a, b) => {
      if (v) return (v(a[1]) - v(b[1])) * m || natural(a[0], b[0]);
      if (s.key === 'artist') { const r = cmpText(a[1][0].artist, b[1][0].artist); return (!a[1][0].artist || !b[1][0].artist) ? r : r * m || natural(a[0], b[0]); }
      return natural(a[0], b[0]) * m;
    });
  }
  function playlists(list) {
    const s = get('playlists'), m = s.dir === 'asc' ? 1 : -1;
    if (s.key === 'default') return m === 1 ? list : list.slice().reverse();
    const created = p => +String(p.id).replace(/\D/g, '') || 0;
    const v = { added: created, count: p => p.tracks.filter(findTrack).length, plays: p => p.tracks.reduce((a, x) => a + plays(x), 0) }[s.key];
    return list.slice().sort((a, b) => v ? (v(a) - v(b)) * m || natural(a.name, b.name) : natural(a.name, b.name) * m);
  }

  // The "Sort" button on a page head.
  function button(c = ctx()) {
    const s = get(c); if (!s) return '';
    const label = OPTS[c].find(x => x[0] === s.key)[1];
    return `<button class="btn sort-btn" data-sort-menu="${c}" title="Choose the order">${icon('sortDesc')}<span>${esc(label)}</span><i class="sort-dir">${s.dir === 'asc' ? '↑' : '↓'}</i></button>`;
  }
  function menu(anchor, c) {
    closeMenu();
    const s = get(c);
    const m = document.createElement('div'); m.className = 'menu sort-menu';
    m.innerHTML = `<div class="lbl">Sort by</div>` + OPTS[c].map(([k, l]) => `<button data-sk="${k}" class="${k === s.key ? 'on' : ''}">${k === s.key ? icon('check') : '<i class="sp"></i>'}${esc(l)}</button>`).join('') +
      `<hr><button data-sd="asc" class="${s.dir === 'asc' ? 'on' : ''}">${s.dir === 'asc' ? icon('check') : '<i class="sp"></i>'}${dirLabel(s.key, 'asc')}</button><button data-sd="desc" class="${s.dir === 'desc' ? 'on' : ''}">${s.dir === 'desc' ? icon('check') : '<i class="sp"></i>'}${dirLabel(s.key, 'desc')}</button>`;
    document.body.appendChild(m);
    const r = anchor.getBoundingClientRect();
    m.style.top = Math.min(r.bottom + 6, innerHeight - m.offsetHeight - 10) + 'px';
    m.style.left = Math.max(10, r.right - m.offsetWidth) + 'px';
    m.onclick = (e) => {
      const b = e.target.closest('button'); if (!b) return;
      closeMenu();
      if (b.dataset.sk) set(c, b.dataset.sk);
      else if (b.dataset.sd) set(c, s.key, b.dataset.sd);
    };
  }
  function dirLabel(key, dir) {
    const asc = dir === 'asc';
    if (['title', 'artist', 'album'].includes(key)) return asc ? 'A to Z' : 'Z to A';
    if (key === 'added') return asc ? 'Oldest first' : 'Newest first';
    if (key === 'dur') return asc ? 'Shortest first' : 'Longest first';
    if (key === 'year') return asc ? 'Oldest first' : 'Newest first';
    if (key === 'count' || key === 'plays') return asc ? 'Fewest first' : 'Most first';
    return asc ? 'Normal' : 'Reversed';
  }
  // Clicking a column header in a song table: same key flips the direction, # goes back to the default.
  function header(key) {
    const c = ctx(); if (!OPTS[c]) return;
    if (key === 'none') return set(c, OPTS[c].some(x => x[0] === 'default') ? 'default' : (FIRST[c] || OPTS[c][0][0]), null);
    const s = get(c);
    if (s.key === key) set(c, key, s.dir === 'asc' ? 'desc' : 'asc'); else set(c, key);
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sort-menu]'); if (!b) return;
    e.stopPropagation(); menu(b, b.dataset.sortMenu);
  });
  return { ctx, get, tracks, albums, playlists, button, header };
})();
