// ================= DotBase Music · Downloads =================
// Songs that aren't in the library: finds lossless copies on Soulseek and downloads them into
// Music/Nicotine+. A hidden Nicotine+ does the work (src-tauri/src/nicotine/), it never opens.
const NicView = (() => {
  const T = { st: null, err: '', q: '', search: null, res: null, finding: false, findErr: '', all: false, user: '', timer: 0 };
  const ask = (op, more) => api.nicotine({ op, ...more });
  const box = () => $('#nicBox');
  const page = () => $('#nicPage');
  const query = () => S.query.trim().replace(/\s+/g, ' ');
  const dl = () => (T.st && T.st.downloads) || [];
  const isDone = (d) => d.status === 'Finished';
  const active = () => dl().filter((d) => !isDone(d)).length;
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
    return [f.ext.toUpperCase(), f.bits && khz ? `${f.bits}-bit / ${khz} kHz` : khz && `${khz} kHz`, fmtSize(f.size), f.duration ? fmtTime(f.duration) : ''].filter(Boolean).join(' · ');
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
  function foundRow(f, main) {
    return `<div class="nic-item ${main ? 'best' : ''}"><div class="nic-ic">${icon('music')}</div>
      <div class="nic-tx"><b>${esc(cleanName(f.name))}</b><span>${esc(quality(f))}</span><span>${esc([f.folder, waitText(f)].filter(Boolean).join(' · '))}</span></div>
      <button class="btn ${main ? 'primary' : ''}" data-nic-get="${esc(f.id)}">${icon('download')}Download</button></div>`;
  }
  function downloadRow(d) {
    const go = d.status === 'Transferring';
    return `<div class="nic-item"><div class="nic-ic ${isDone(d) ? 'ok' : bad(d) ? 'bad' : ''}">${icon(isDone(d) ? 'check' : bad(d) ? 'info' : 'download')}</div>
      <div class="nic-tx"><b>${esc(cleanName(d.name.replace(/\.[^.]+$/, '')))}</b><span class="${bad(d) ? 'nic-bad' : ''}">${esc(statusText(d))}</span>${go ? `<div class="nic-bar"><i style="width:${pct(d)}%"></i></div>` : ''}</div>
      ${isDone(d) && d.path ? `<button class="btn" data-nic-play="${esc(d.path)}">${icon('play')}Play</button>` : ''}
      ${bad(d) && !d.others ? `<button class="btn" data-nic-retry="${esc(d.id)}">${icon('refresh')}Try again</button>` : ''}
      <button class="icon-btn" data-nic-rm="${esc(d.id)}" title="${isDone(d) ? 'Remove from this list (the song stays)' : 'Cancel'}">${icon('x')}</button></div>`;
  }

  // ---------- "not in your library" ----------
  function boxHTML() {
    const q = query(), el = box(), have = +el.dataset.have;
    if (q.length < 2) return '';
    const mine = T.q === q;
    const title = have ? 'Not the one you want?' : `“${esc(q)}” isn’t in your library`;
    const head = (sub, btn = '') => `<div class="nic-head"><div><h3>${title}</h3><p>${sub}</p></div>${btn}</div>`;
    if (!mine) return head(have ? `Look for “${esc(q)}” to download.` : 'But you can download it.', `<button class="btn ${have ? '' : 'primary'}" data-nic="find">${icon('download')}${have ? 'Find more' : 'Download this song'}</button>`);
    const g = gate();
    if (g) return head('You can download it.') + g;
    if (T.findErr) return head(`<span class="nic-bad">${esc(T.findErr)}</span>`, `<button class="btn" data-nic="find">${icon('refresh')}Try again</button>`);
    const r = T.res, found = (r && r.found) || [];
    const got = dl().find((d) => found.some((f) => f.id === d.id));
    if (got) return head('It goes straight into your Music folder.', `<button class="btn" data-nic="open">See downloads</button>`) + downloadRow(got);
    if (!found.length) {
      if (!r || !r.done) return head(`${spin} Looking for a lossless copy…`);
      return head(r.lossy ? 'People only have it as MP3 or another low-quality file, so DotBase skipped it.' : 'Nobody online has it right now. Try the artist and the song name, or try later.', `<button class="btn" data-nic="find">${icon('refresh')}Look again</button>`);
    }
    return head(r.done ? 'But you can download it. This is the best copy:' : `${spin} Best copy so far, still looking…`) + foundRow(found[0], true) +
      (found.length > 1 ? `<button class="nic-more" data-nic="all">${T.all ? 'Hide other copies' : `Show ${found.length - 1} other cop${found.length === 2 ? 'y' : 'ies'}`}</button>` : '') +
      (T.all ? found.slice(1).map((f) => foundRow(f)).join('') : '');
  }

  // ---------- Downloads page ----------
  function pageHTML() {
    const list = dl().slice().reverse(), now = list.filter((d) => !isDone(d)), done = list.filter(isDone), g = gate();
    return (g && !query() ? g : '') +
      (now.length ? `<div class="section-title">Downloading<small>${now.length}</small></div>${now.map(downloadRow).join('')}` : '') +
      (done.length ? `<div class="section-title">Finished<button class="link" data-nic="clear">Clear list</button></div>${done.map(downloadRow).join('')}` : '') +
      (!list.length && !g && !query() ? `<div class="empty"><div class="big">${icon('download')}</div><h3>No downloads yet</h3><p>Search for a song at the top. If it isn’t in your library, you can download it.</p></div>` : '');
  }
  function render() {
    const on = T.st && T.st.state === 'online';
    return `<div class="page-head"><div><div class="eyebrow">Music</div><h1>Downloads</h1><div class="sub">Lossless songs only (FLAC, WAV, AIFF), saved in Music / Nicotine+</div></div>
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
      else if (!T.res || !T.res.done) { const r = await ask('results', { search: T.search }); if (T.q === q) T.res = r; }
    } catch (e) { T.findErr = String(e); }
  }
  function find() {
    Object.assign(T, { q: query(), search: null, res: null, findErr: '', err: '', all: false });
    if (T.q.length < 2) return;
    paint(); tick();
  }
  async function run(op, more) {
    try { await ask(op, more); } catch (e) { toast('music', 'Downloads', String(e)); }
    await refresh(); paint(); tick();
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-nic],[data-nic-get],[data-nic-rm],[data-nic-retry],[data-nic-play]');
    if (!b) return;
    const d = b.dataset;
    if (d.nicGet) { b.disabled = true; run('download', { search: T.search, id: d.nicGet }); }
    else if (d.nicRm) run('remove', { id: d.nicRm });
    else if (d.nicRetry) run('retry', { id: d.nicRetry });
    else if (d.nicPlay) { const t = findTrack(d.nicPlay); if (t) playQueue([t], 0); else toast('music', 'Not ready yet', 'The song shows up in your library in a moment.'); }
    else if (d.nic === 'find') find();
    else if (d.nic === 'open') go('music', 'nicotine');
    else if (d.nic === 'all') { T.all = !T.all; paint(); }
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
