// ================= DotBase Music · Downloads =================
// Songs and albums that aren't in the library: finds copies on Soulseek (lossless, unless the user
// asks for everything) and downloads them into Music/Nicotine+. A hidden Nicotine+ does the work (src-tauri/src/nicotine/), it never opens.
const NicView = (() => {
  const T = { st: null, err: '', q: '', search: null, res: null, finding: false, findErr: '', more: {}, open: {}, got: '', user: '', timer: 0 };
  // What to look for: { kind: all | songs | albums, everything: MP3 too }
  const W = { kind: 'all', everything: false };
  try { Object.assign(W, JSON.parse(localStorage.getItem('db.nicWhat'))); } catch {}
  const ask = (op, more) => api.nicotine({ op, ...more });
  const box = () => $('#nicBox');
  const page = () => $('#nicPage');
  const query = () => S.query.trim().replace(/\s+/g, ' ');
  const dl = () => (T.st && T.st.downloads) || [];
  const isDone = (d) => d.status === 'Finished';
  const active = () => groups().filter((g) => !groupDone(g)).length;
  /** Downloads as the page shows them: [song] or all songs of an album, oldest first. */
  function groups() {
    const out = new Map();
    dl().forEach((d) => { const k = d.album ? 'a:' + d.album : 's:' + d.id; out.has(k) ? out.get(k).push(d) : out.set(k, [d]); });
    return [...out.values()];
  }
  const listing = (g) => !!g[0].album && ((T.st && T.st.listing) || []).includes(g[0].album);
  const groupDone = (g) => g.every(isDone) && !listing(g);
  const spin = '<span class="nic-spin"></span>';

  // ---------- words ----------
  const PROBLEM = {
    'User logged off': 'The sender went offline',
    'Connection timeout': 'Can’t reach the sender',
    'Connection closed': 'The connection to the sender was lost',
    Banned: 'The sender refused',
    Cancelled: 'The sender stopped it',
    'File not shared.': 'The sender doesn’t have this file any more',
    'File read error.': 'The sender can’t read this file',
    'Pending shutdown.': 'The sender is closing their app',
    'Download folder error': 'Can’t save into your Music folder. Is the disk full?',
    'Local file error': 'Can’t save the file. Is the disk full?'
  };
  const pct = (d) => d.size ? Math.min(100, Math.floor(d.done / d.size * 100)) : 0;
  function statusText(d) {
    if (isDone(d)) return d.path ? 'In your library' : 'Downloaded, then moved or deleted';
    if (d.status === 'Transferring') return `${pct(d)}% of ${fmtSize(d.size)}${d.speed ? ` · ${fmtSize(d.speed)}/s` : ''}${d.left > 0 ? ` · ${fmtTime(d.left)} left` : ''}`;
    if (d.status === 'Getting status') return 'Starting…';
    if (d.status === 'Queued') return d.queue ? `Waiting, number ${d.queue} in the sender’s line` : 'Waiting for the sender';
    return (PROBLEM[d.status] || `The sender said: ${d.status}`) + (d.others ? '. Trying another person…' : '');
  }
  const bad = (d) => !isDone(d) && !['Queued', 'Getting status', 'Transferring'].includes(d.status);
  function quality(f) {
    const khz = f.rate ? (f.rate / 1000).toFixed(1).replace('.0', '') : '';
    const lossy = f.lossless === false;
    return [f.ext.toUpperCase(), lossy ? f.bitrate && `${f.bitrate} kbps` : f.bits && khz ? `${f.bits}-bit / ${khz} kHz` : khz && `${khz} kHz`, fmtSize(f.size), f.duration ? fmtTime(f.duration) : ''].filter(Boolean).join(' · ');
  }
  const waitText = (f) => f.free ? 'Ready to send' : f.queue ? `${f.queue} waiting` : 'Busy';
  const cleanName = (n) => n.replace(/^\d{1,3}\s*[-._ ]\s*/, '') || n;

  // ---------- pieces ----------
  function signIn() {
    const why = T.st && T.st.state === 'refused' ? 'Wrong password for that name, or the name belongs to someone else.' : '';
    return `<form class="nic-card nic-sign" data-nic-form><h3>Sign in to Soulseek once</h3>
      <p>Songs come from people on Soulseek. New there? Pick any free name and a password: your account is made when you sign in.</p>
      ${why ? `<p class="nic-bad">${esc(why)}</p>` : ''}<p class="nic-bad" data-nic-err hidden></p>
      <div class="nic-fields"><input name="user" placeholder="Username" aria-label="Username" maxlength="30" autocomplete="off" spellcheck="false" value="${esc(T.user)}">
      <input name="password" type="password" placeholder="Password" aria-label="Password" autocomplete="off"><button class="btn primary">Sign in</button></div>
      <p class="hint">Use a new password. It’s kept on this computer without encryption. If you use the Nicotine+ app too, take a different name here: one name can only be online once.</p></form>`;
  }
  /** What stands between the user and a search, or '' when connected. */
  function gate() {
    if (T.err) return `<div class="nic-card"><h3>Downloads aren’t working</h3><p class="nic-bad">${esc(T.err)}</p><button class="btn" data-nic="again">${icon('refresh')}Try again</button></div>`;
    if (!T.st) return `<div class="nic-card nic-row">${spin}<p>Getting downloads ready…</p></div>`;
    const s = T.st.state;
    if (s === 'signed_out' || s === 'refused') return signIn();
    if (s === 'connecting') return `<div class="nic-card nic-row">${spin}<p>Connecting…</p></div>`;
    if (s === 'offline') return `<div class="nic-card nic-row">${spin}<p>Can’t reach Soulseek. Trying again by itself.</p></div>`;
    if (s === 'elsewhere') return `<div class="nic-card"><h3>Signed in somewhere else</h3><p>“${esc(T.st.user)}” was opened in another app, so DotBase was signed out.</p><button class="btn" data-nic="connect">${icon('refresh')}Connect here</button></div>`;
    return '';
  }
  const row = (ic, title, lines, btns, cls = '') => `<div class="nic-item ${cls}"><div class="nic-ic">${icon(ic)}</div>
      <div class="nic-tx"><b>${esc(title)}</b>${lines.map((l) => `<span>${esc(l)}</span>`).join('')}</div>${btns}</div>`;
  const foundRow = (f, main) => row('music', cleanName(f.name), [quality(f), [f.folder, waitText(f)].filter(Boolean).join(' · ')],
    `<button class="btn" data-nic-whole="${esc(f.id)}" title="Download every song in this folder">${icon('disc')}Whole album</button>
      <button class="btn ${main ? 'primary' : ''}" data-nic-get="${esc(f.id)}">${icon('download')}Download</button>`, main ? 'best' : '');
  const albumRow = (a, main) => row('disc', a.name, [`${a.songs} songs · ${quality(a)}`, [a.folder, waitText(a)].filter(Boolean).join(' · ')],
    `<button class="btn ${main ? 'primary' : ''}" data-nic-album="${esc(a.id)}">${icon('download')}Download album</button>`, main ? 'best' : '');
  function downloadRow(d) {
    const go = d.status === 'Transferring';
    return `<div class="nic-item"><div class="nic-ic ${isDone(d) ? 'ok' : bad(d) ? 'bad' : ''}">${icon(isDone(d) ? 'check' : bad(d) ? 'info' : 'download')}</div>
      <div class="nic-tx"><b>${esc(cleanName(d.name.replace(/\.[^.]+$/, '')))}</b><span class="${bad(d) ? 'nic-bad' : ''}">${esc(statusText(d))}</span>${go ? `<div class="nic-bar"><i style="width:${pct(d)}%"></i></div>` : ''}</div>
      ${isDone(d) && d.path ? `<button class="btn" data-nic-play="${esc(d.path)}">${icon('play')}Play</button>` : ''}
      ${bad(d) && !d.others ? `<button class="btn" data-nic-retry="${esc(d.id)}">${icon('refresh')}Try again</button>` : ''}
      <button class="icon-btn" data-nic-rm="${esc(d.id)}" title="${isDone(d) ? 'Remove from this list (the song stays)' : 'Cancel'}">${icon('x')}</button></div>`;
  }

  function albumDownload(g) {
    const name = g[0].album, done = g.filter(isDone).length, all = groupDone(g), open = T.open[name];
    const size = g.reduce((n, d) => n + d.size, 0), got = g.reduce((n, d) => n + (isDone(d) ? d.size : d.done), 0);
    const speed = g.reduce((n, d) => n + (d.status === 'Transferring' ? d.speed : 0), 0), moving = g.some((d) => d.status === 'Transferring');
    const stuck = g.filter((d) => bad(d) && !d.others), part = ((T.st && T.st.partial) || []).includes(name);
    const wait = g.find((d) => !isDone(d));
    const text = all ? `${g.length} song${g.length === 1 ? '' : 's'}, in your library`
      : `${done} of ${g.length} song${g.length === 1 ? '' : 's'}` + (listing(g) ? ' · Getting the list of songs…' : '')
        + (moving ? ` · ${Math.floor(got / size * 100)}% of ${fmtSize(size)}${speed ? ` · ${fmtSize(speed)}/s` : ''}` : wait ? ` · ${statusText(wait)}` : '');
    const files = g.filter((d) => isDone(d) && d.path).map((d) => d.path);
    return `<div class="nic-item"><div class="nic-ic ${all ? 'ok' : stuck.length && !moving ? 'bad' : ''}">${icon(all ? 'check' : 'disc')}</div>
      <div class="nic-tx"><b>${esc(name)}</b><span>${esc(text)}</span>${part ? '<span>The sender didn’t list the whole folder, so some songs may be missing.</span>' : ''}${all ? '' : `<div class="nic-bar"><i style="width:${size ? got / size * 100 : 0}%"></i></div>`}</div>
      ${files.length ? `<button class="btn" data-nic-playall="${esc(name)}">${icon('play')}Play</button>` : ''}
      ${stuck.length && !moving ? `<button class="btn" data-nic-retry data-album="${esc(name)}">${icon('refresh')}Try again</button>` : ''}
      <button class="btn" data-nic-open="${esc(name)}" aria-expanded="${!!open}">${open ? 'Hide songs' : 'Songs'}</button>
      <button class="icon-btn" data-nic-rm data-album="${esc(name)}" title="${all ? 'Remove from this list (the songs stay)' : 'Cancel'}">${icon('x')}</button></div>
      ${open ? `<div class="nic-songs">${g.slice().sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true })).map(downloadRow).join('')}</div>` : ''}`;
  }
  const groupRow = (g) => g[0].album ? albumDownload(g) : downloadRow(g[0]);

  // ---------- "not in your library" ----------
  /** Under the name: what to look for. Changing it doesn't need a new search. */
  function choices() {
    const seg = (key, label, list) => `<div class="seg" role="group" aria-label="${label}">${list.map(([v, t]) => `<button class="${W[key] === v ? 'on' : ''}" aria-pressed="${W[key] === v}" data-nic-set="${key}" data-v="${v}">${t}</button>`).join('')}</div>`;
    return `<div class="nic-what">${seg('kind', 'Songs or albums', [['all', 'All'], ['songs', 'Songs'], ['albums', 'Albums']])}${seg('everything', 'Quality', [[false, 'Lossless only'], [true, 'Everything, MP3 too']])}</div>`;
  }
  const more = (key, n, what) => n > 0 ? `<button class="nic-more" data-nic-more="${key}">${T.more[key] ? 'Hide' : 'Show'} ${n} ${what}${n === 1 ? '' : 's'}</button>` : '';
  function boxHTML() {
    const q = query(), el = box(), have = +el.dataset.have;
    if (q.length < 2) return '';
    const mine = T.q === q;
    const title = have ? 'Not the one you want?' : `“${esc(q)}” isn’t in your library`;
    const head = (sub, btn = '') => `<div class="nic-head"><div><h3>${title}</h3><p>${sub}</p></div>${btn}</div>${choices()}`;
    const what = W.kind === 'albums' ? 'album' : 'song';
    if (!mine) return head(have ? `Look for “${esc(q)}” to download.` : 'But you can download it.', `<button class="btn ${have ? '' : 'primary'}" data-nic="find">${icon('download')}${have ? 'Find more' : W.kind === 'all' ? 'Find it' : `Find this ${what}`}</button>`);
    const g = gate();
    if (g) return head('You can download it.') + g;
    if (T.findErr) return head(`<span class="nic-bad">${esc(T.findErr)}</span>`, `<button class="btn" data-nic="find">${icon('refresh')}Try again</button>`);
    const r = T.res, songs = W.kind === 'albums' ? [] : (r && r.found) || [], albums = W.kind === 'songs' ? [] : (r && r.albums) || [];
    const got = groups().find((x) => T.got ? x[0].album === T.got : x.some((d) => !d.album && ((r && r.found) || []).some((f) => f.id === d.id || f.id === d.origin)));
    if (got) return head('It goes straight into your Music folder.', `<button class="btn" data-nic="open">See downloads</button>`) + groupRow(got);
    if (!songs.length && !albums.length) {
      if (!r || !r.done) return head(`${spin} Looking${W.everything ? '' : ' for lossless copies'}…`);
      const other = W.kind === 'albums' && r.found.length ? 'No whole album has this name, but there are songs. Choose “Songs” to see them.'
        : W.kind === 'albums' ? 'Nobody online has an album with this name right now. Try the artist and the album name.'
          : 'Nobody online has it right now. Try the artist and the song name, or try later.';
      return head(!W.everything && r.lossy ? 'Nobody has a lossless copy right now, but there are MP3s or similar files. Choose “Everything” to see them.' : other,
        `<button class="btn" data-nic="find">${icon('refresh')}Look again</button>`);
    }
    const first = albums.length && (r.first === 'album' || !songs.length) ? 'album' : 'song';
    const albumPart = albums.length ? albumRow(albums[0], first === 'album') + (T.more.albums ? albums.slice(1).map((a) => albumRow(a)).join('') : '') + more('albums', albums.length - 1, 'other album') : '';
    const songPart = !songs.length ? '' : first === 'song'
      ? foundRow(songs[0], true) + (T.more.songs ? songs.slice(1).map((f) => foundRow(f)).join('') : '') + more('songs', songs.length - 1, 'other file')
      : (T.more.songs ? songs.map((f) => foundRow(f)).join('') : '') + more('songs', songs.length, 'single song');
    return head(r.done ? 'But you can download it. This is the best copy:' : `${spin} Best copy so far, still looking…`) + (first === 'album' ? albumPart + songPart : songPart + albumPart);
  }

  // ---------- Downloads page ----------
  function pageHTML() {
    const list = groups().reverse(), now = list.filter((x) => !groupDone(x)), done = list.filter(groupDone), g = gate();
    return (g && !query() ? g : '') +
      (now.length ? `<div class="section-title">Downloading<small>${now.length}</small></div>${now.map(groupRow).join('')}` : '') +
      (done.length ? `<div class="section-title">Finished<button class="link" data-nic="clear">Clear list</button></div>${done.map(groupRow).join('')}` : '') +
      (!list.length && !g && !query() ? `<div class="empty"><div class="big">${icon('download')}</div><h3>No downloads yet</h3><p>Search for a song or an album at the top. If it isn’t in your library, you can download it.</p></div>` : '');
  }
  function render() {
    const on = T.st && T.st.state === 'online';
    return `<div class="page-head"><div><div class="eyebrow">Music</div><h1>Downloads</h1><div class="sub">Songs and albums from Soulseek, saved in Music / Nicotine+</div></div>
      <div class="btn-row" id="nicWho">${on ? whoHTML() : ''}</div></div>${slot(0)}<div id="nicPage"></div>`;
  }
  const whoHTML = () => `<span class="muted nic-who">${esc(T.st.user)}</span><button class="btn" data-nic="logout">Sign out</button>`;
  const slot = (have) => `<div class="nic" id="nicBox" data-have="${have}"></div>`;

  // ---------- drawing ----------
  function put(el, html) {
    if (!el || el._html === html) return;
    el._html = html; el.innerHTML = html;
    bindTabButtons();
  }
  let shown = -1;
  function paint() {
    if (box()) put(box(), boxHTML());
    if (page()) { put(page(), pageHTML()); put($('#nicWho'), T.st && T.st.state === 'online' ? whoHTML() : ''); }
    if (active() !== shown) { shown = active(); if (S.view === 'music') renderSidebar(); }
  }
  /** Called after every render of the page. */
  function mount() {
    if (!box() && !page()) return;
    paint();
    if (page() || (T.q && T.q === query())) tick();
  }
  async function refresh() {
    try { T.st = await ask('state'); T.err = ''; } catch (e) { T.err = String(e); }
  }
  let ticking = false;
  async function tick() {
    clearTimeout(T.timer);
    if (ticking) return;
    ticking = true;
    await refresh();
    const asked = box() && T.q && T.q === query();
    if (asked && T.st && T.st.state === 'online') await look();
    ticking = false;
    paint();
    const open = page() || asked;
    if (T.err) return;                                      // "Try again" starts it again
    if (open || active()) T.timer = setTimeout(tick, open ? 1000 : 4000);
  }
  async function look() {
    if (T.findErr) return;
    const q = T.q;
    try {
      if (T.search == null) { const id = await ask('search', { text: q }); if (T.q === q) T.search = id; }
      else if (!T.res || !T.res.done || T.fresh) { T.fresh = false; const r = await ask('results', { search: T.search, everything: W.everything }); if (T.q === q) T.res = r; }
    } catch (e) { T.findErr = String(e); }
  }
  function find() {
    Object.assign(T, { q: query(), search: null, res: null, findErr: '', err: '', more: {}, got: '' });
    if (T.q.length < 2) return;
    paint(); tick();
  }
  async function run(op, more) {
    try { const name = await ask(op, more); if (op === 'download') T.got = name || ''; } catch (e) { toast('music', 'Downloads', String(e)); }
    await refresh(); paint(); tick();
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-nic],[data-nic-get],[data-nic-whole],[data-nic-album],[data-nic-rm],[data-nic-retry],[data-nic-play],[data-nic-playall],[data-nic-open],[data-nic-more],[data-nic-set]');
    if (!b) return;
    const d = b.dataset;
    if (d.nicGet) { b.disabled = true; run('download', { search: T.search, id: d.nicGet }); }
    else if (d.nicWhole) { b.disabled = true; run('download', { search: T.search, id: d.nicWhole, whole: true }); }
    else if (d.nicAlbum) { b.disabled = true; run('download', { search: T.search, album: d.nicAlbum }); }
    else if (d.nicRm != null) run('remove', d.album ? { album: d.album } : { id: d.nicRm });
    else if (d.nicRetry != null) run('retry', d.album ? { album: d.album } : { id: d.nicRetry });
    else if (d.nicOpen) { T.open[d.nicOpen] = !T.open[d.nicOpen]; paint(); }
    else if (d.nicMore) { T.more[d.nicMore] = !T.more[d.nicMore]; paint(); }
    else if (d.nicSet) {
      W[d.nicSet] = d.nicSet === 'everything' ? d.v === 'true' : d.v;
      try { localStorage.setItem('db.nicWhat', JSON.stringify(W)); } catch {}
      if (d.nicSet === 'everything') T.fresh = true;       // the answers that are already here, seen again
      paint(); if (T.q && T.q === query()) tick();
    }
    else if (d.nicPlayall) {
      const list = dl().filter((x) => x.album === d.nicPlayall && x.path).map((x) => findTrack(x.path)).filter(Boolean)
        .sort((x, y) => String(x.path).localeCompare(String(y.path), undefined, { numeric: true }));
      if (list.length) playQueue(list, 0); else toast('music', 'Not ready yet', 'The album shows up in your library in a moment.');
    }
    else if (d.nicPlay) { const t = findTrack(d.nicPlay); if (t) playQueue([t], 0); else toast('music', 'Not ready yet', 'The song shows up in your library in a moment.'); }
    else if (d.nic === 'find') find();
    else if (d.nic === 'open') go('music', 'nicotine');
    else if (d.nic === 'again') { T.err = ''; T.st = null; paint(); tick(); }
    else if (['connect', 'logout', 'clear'].includes(d.nic)) run(d.nic);
  });
  document.addEventListener('submit', async (e) => {
    const f = e.target.closest('[data-nic-form]'); if (!f) return;
    e.preventDefault();
    const btn = $('button', f), msg = $('[data-nic-err]', f);
    T.user = f.user.value.trim(); btn.disabled = true; btn.textContent = 'Signing in…'; msg.hidden = true;
    try { await ask('login', { user: T.user, password: f.password.value }); await refresh(); paint(); tick(); }
    catch (err) { msg.textContent = String(err); msg.hidden = false; btn.disabled = false; btn.textContent = 'Sign in'; }
  });
  /** Enter in the search bar: look for the song when the library doesn't have it. */
  function enter() { if (box() && !+box().dataset.have) find(); }

  return { render, slot, mount, enter, active };
})();

/** Songs that match the search; "artist song" finds the song too, not only text that stands in one field. */
function findSongs(list) {
  const hit = filterQ(list, ['name', 'title', 'artist', 'album']);
  if (hit.length || !S.query.trim()) return hit;
  const ws = S.query.trim().toLocaleLowerCase('tr').split(/\s+/);
  return list.filter((t) => { const all = [t.title, t.name, t.artist, t.album].join(' ').toLocaleLowerCase('tr'); return ws.every((w) => all.includes(w)); });
}
