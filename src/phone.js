// ================= DotBase · iPhone =================
// Only active when theme.js has set data-platform="ios" (the iPhone app, or "?ios=1" in a browser).
// Loaded before app.js: IOS is used by app.js, nowplaying.js and iptv.js.

const IOS = document.documentElement.dataset.platform === 'ios';

(() => {
  if (!IOS) return;
  const root = document.documentElement;

  // ---------- Long press = right click ----------
  // iOS never fires "contextmenu", so the menus of Link, IPTV, Media… open with a 0.5 s press.
  let timer = null, startX = 0, startY = 0, fired = false;
  const cancel = () => { clearTimeout(timer); timer = null; };
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return cancel();
    const t = e.touches[0], target = e.target;
    if (target.closest('input, textarea, select, video, .leaflet-container')) return;
    startX = t.clientX; startY = t.clientY; fired = false;
    cancel();
    timer = setTimeout(() => {
      timer = null;
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: startX, clientY: startY, button: 2 });
      fired = !target.dispatchEvent(ev);          // only counts when a menu handled it
      if (fired) root.classList.add('lp-fired');
    }, 500);
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (timer && t && Math.hypot(t.clientX - startX, t.clientY - startY) > 10) cancel();
  }, { passive: true });
  document.addEventListener('touchend', () => { cancel(); setTimeout(() => root.classList.remove('lp-fired'), 400); }, { passive: true });
  document.addEventListener('touchcancel', cancel, { passive: true });
  // The tap that ends a long press must not also open the card.
  document.addEventListener('click', (e) => {
    if (fired) { fired = false; e.preventDefault(); e.stopPropagation(); }
  }, true);

  // ---------- Search: a magnifier in the top bar opens a full-width row ----------
  document.addEventListener('DOMContentLoaded', () => {
    const bar = document.querySelector('.topbar'), actions = document.querySelector('.top-actions');
    if (!bar || !actions) return;
    const btn = document.createElement('button');
    btn.className = 'icon-btn ph-search-btn'; btn.title = 'Search';
    btn.onclick = () => {
      const open = !root.classList.contains('ph-search');
      root.classList.toggle('ph-search', open);
      const inp = document.getElementById('search');
      if (open) inp.focus(); else if (!inp.value) inp.blur();
    };
    actions.prepend(btn);
    const add = document.createElement('button');
    add.className = 'icon-btn ph-add-btn'; add.title = 'Add from Photos';
    add.onclick = phonePickMedia;
    actions.prepend(add);
    // Icons exist once icons.js has run (it is loaded before this file).
    if (typeof icon === 'function') { btn.innerHTML = icon('search'); add.innerHTML = icon('plus'); }
  });

  // ---------- Fake safe areas for the "?ios=1" browser preview (iPhone 14 Pro) ----------
  if (root.dataset.fakeIos) {
    const landscape = () => innerWidth > innerHeight;
    const paint = () => {
      root.style.setProperty('--sat', landscape() ? '0px' : '59px');
      root.style.setProperty('--sab', landscape() ? '21px' : '34px');
      root.style.setProperty('--sal', landscape() ? '59px' : '0px');
      root.style.setProperty('--sar', landscape() ? '59px' : '0px');
    };
    paint(); addEventListener('resize', paint);
  }
})();

// Files added in the Files app appear when DotBase comes back to the front (no folder watching on iOS).
function phoneRescanOnReturn() {
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (Date.now() - hiddenAt < 1500) return;
    try {
      const lib = await api.scanAll();
      lib.music = [];
      S.lib = lib;
      if (!document.querySelector('.modal-bg')) render();
    } catch { }
  });
}

// "+" in Media: the iOS picker offers Photo Library, Take Photo and Files.
function phonePickMedia() {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'image/*,video/*'; inp.multiple = true;
  inp.style.display = 'none';
  document.body.appendChild(inp);
  inp.onchange = async () => {
    const files = [...inp.files];
    inp.remove();
    if (!files.length || !api.mediaImport) return;
    let done = 0;
    toast('photos', 'Adding to Media', `${files.length} file${files.length > 1 ? 's' : ''}…`);
    for (const f of files) {
      try { await api.mediaImport(f.name, new Uint8Array(await f.arrayBuffer())); done++; }
      catch (e) { toast('photos', 'Could not add ' + f.name, String(e)); }
    }
    if (done) {
      S.lib.photos = await api.scan('photos');
      if (S.view === 'photos' || S.view === 'home') render();
      toast('photos', done === 1 ? 'Added to Media' : `${done} files added to Media`, '');
    }
  };
  inp.click();
}

// Music lives in the separate DB Music app; its tile hands over to it.
function openDbMusic() {
  if (!api.openExternal) return;
  api.openExternal('dbmusic://open')
    .catch(() => toast('music', 'DB Music is not on this iPhone', 'Install the DB Music app to play your music.'));
}

// ================= Computer: play over Wi-Fi, copy to the iPhone, IPTV lists =================
// Uses the computer's "Phone access" server and its account (pc.rs).
const PC = { lib: null, tab: 'tv', busy: new Map() };

document.addEventListener('DOMContentLoaded', () => {
  if (!IOS) return;
  const actions = document.querySelector('.top-actions');
  if (!actions) return;
  const b = document.createElement('button');
  b.className = 'icon-btn ph-pc-btn'; b.title = 'Computer';
  if (typeof icon === 'function') b.innerHTML = icon('monitor');
  b.onclick = openComputer;
  actions.prepend(b);
  if (api.onPcProgress) api.onPcProgress(({ id, done, total, finished }) => {
    const pct = total ? Math.min(100, Math.round(done / total * 100)) : 0;
    PC.busy.set(id, finished ? 100 : pct);
    const row = document.querySelector(`.pc-row[data-id="${CSS.escape(id)}"]`);
    if (row) { const bar = row.querySelector('.pc-prog i'); if (bar) bar.style.width = pct + '%'; }
  });
});

const fmtGB = (b) => !b ? '' : b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : (b / 1e6).toFixed(0) + ' MB';

async function openComputer() {
  document.querySelectorAll('.modal-bg.pc-sheet').forEach(m => m.remove());
  const bg = document.createElement('div'); bg.className = 'modal-bg pc-sheet';
  bg.innerHTML = `<div class="modal pc-modal"><div class="pc-body"><div class="hint">Loading…</div></div></div>`;
  bg.onclick = (e) => { if (e.target === bg) bg.remove(); };
  document.body.appendChild(bg);
  const st = await api.pcStatus().catch(() => ({ connected: false }));
  if (st.connected) paintPcLibrary(bg, st); else paintPcLogin(bg);
}

function paintPcLogin(bg, error) {
  const box = bg.querySelector('.pc-body');
  const last = (() => { try { return JSON.parse(localStorage.getItem('db.pcLast') || '{}'); } catch { return {}; } })();
  box.innerHTML = `<h2>Sign in</h2>
    <div class="sub">With your DotBase account on the computer. There: Settings → <b>Phone access</b> on.</div>
    <div class="field"><label>Computer address</label><input id="pcHost" value="${esc(last.host || '')}" placeholder="192.168.1.20:8765" inputmode="url" autocapitalize="off" autocorrect="off"></div>
    <div class="field"><label>Account</label><input id="pcAcc" value="${esc(last.account || '')}" placeholder="Profile name on the computer" autocapitalize="off" autocorrect="off"></div>
    <div class="field"><label>Password</label><input id="pcPw" type="password" placeholder="Profile password"></div>
    ${error ? `<div class="st-status warn">${esc(error)}</div>` : ''}
    <div class="hint pc-help"><b>No account yet?</b> On the computer tap your profile picture and choose a name and password. Forgot it? Change it there.</div>
    <div class="hint pc-help"><b>Away from home?</b> Install Tailscale on the computer and this iPhone with the same Tailscale account. Sign in once at home; after that DotBase finds the computer from anywhere.</div>
    <div class="actions"><button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>${icon('monitor')}Sign in</button></div>`;
  box.querySelector('[data-c]').onclick = () => bg.remove();
  const go = async () => {
    const host = box.querySelector('#pcHost').value.trim(), account = box.querySelector('#pcAcc').value.trim(), pw = box.querySelector('#pcPw').value;
    if (!host || !account || !pw) return;
    try { localStorage.setItem('db.pcLast', JSON.stringify({ host, account })); } catch {}
    box.querySelector('[data-ok]').disabled = true; box.querySelector('[data-ok]').textContent = 'Connecting…';
    try { paintPcLibrary(bg, await api.pcConnect(host, account, pw)); }
    catch (e) { paintPcLogin(bg, String(e)); }
  };
  box.querySelector('[data-ok]').onclick = go;
  box.querySelector('#pcPw').onkeydown = (e) => { if (e.key === 'Enter') go(); };
}

async function paintPcLibrary(bg, st) {
  const box = bg.querySelector('.pc-body');
  const via = st.reachable === false ? '<span class="pc-route off">Not reachable</span>'
    : st.route === 'tailscale' ? '<span class="pc-route">Tailscale</span>' : '<span class="pc-route">Wi-Fi</span>';
  box.innerHTML = `<div class="pc-head"><div><h2>${esc(st.name || 'Computer')} ${via}</h2><div class="sub">${esc(st.account)} · ${esc(st.host)}</div></div>
      <button class="btn" data-out>Sign out</button></div>
    ${st.reachable === false ? `<div class="st-status warn">The computer does not answer. Open DotBase there${st.tailscale ? '' : ', or use the same Wi-Fi (install Tailscale on both to connect from anywhere)'}.</div>` : ''}
    <button class="btn pc-iptv" data-iptv>${icon('antenna')}Copy IPTV channel lists</button>
    <div class="seg pc-tabs">${[['tv', 'TV'], ['edu', 'Edu'], ['photos', 'Media']].map(([k, l]) => `<button data-t="${k}" class="${PC.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="pc-list"><div class="hint">Loading the computer's library…</div></div>`;
  box.querySelector('[data-out]').onclick = async () => { await api.pcDisconnect().catch(() => {}); PC.lib = null; paintPcLogin(bg); };
  box.querySelector('[data-iptv]').onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try {
      const n = await api.pcIptvImport();
      toast('iptv', n ? `${n} channel list${n > 1 ? 's' : ''} copied` : 'IPTV lists are up to date', '');
      if (n && window.IptvView && IptvView.reload) { await IptvView.reload(); if (S.view === 'iptv' || S.view === 'home') render(); }
    } catch (err) { toast('iptv', 'Could not copy the lists', String(err)); }
    b.disabled = false;
  };
  box.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { PC.tab = b.dataset.t; box.querySelectorAll('[data-t]').forEach(x => x.classList.toggle('on', x === b)); paintPcList(box); });
  try { PC.lib = await api.pcLibrary(); paintPcList(box); }
  catch (e) { box.querySelector('.pc-list').innerHTML = `<div class="st-status warn">${esc(String(e))}</div>`; }
}

function pcItems() {
  const L = PC.lib || {};
  if (PC.tab === 'photos') return (L.photos || []).map(p => ({ ...p, cat: 'photos', group: 'Media' }));
  return (L.videos || []).filter(v => v.cat === PC.tab);
}
function pcHave(it) {
  const local = S.lib[it.cat] || [];
  return local.some(x => (x.path || '').endsWith('/' + it.file));
}

function paintPcList(box) {
  const list = box.querySelector('.pc-list');
  const items = pcItems();
  if (!items.length) { list.innerHTML = `<div class="hint">Nothing here on the computer.</div>`; return; }
  const groups = new Map();
  for (const it of items) { const g = it.group || 'Other'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(it); }
  list.innerHTML = [...groups].map(([g, arr]) => `<div class="pc-group">${esc(g)}<small>${arr.length}</small></div>` + arr.map(it => {
    const have = pcHave(it), pct = PC.busy.get(it.id);
    const playable = PC.tab === 'photos' ? true : it.ok !== false;
    return `<div class="pc-row" data-id="${esc(it.id)}">
      <div class="pc-ic">${icon(it.type === 'image' ? 'photos' : PC.tab === 'edu' ? 'edu' : 'film')}</div>
      <div class="pc-m"><b>${esc(prettyName(it.name))}</b><span>${fmtGB(it.size)}${playable ? '' : ' · iPhone cannot play this format'}</span>
        ${pct != null && pct < 100 ? `<div class="pc-prog"><i style="width:${pct}%"></i></div>` : ''}</div>
      ${playable ? `<button class="icon-btn" data-play title="Play over Wi-Fi">${icon('play')}</button>` : ''}
      <button class="icon-btn ${have || pct === 100 ? 'on' : ''}" data-dl title="${have ? 'On this iPhone' : 'Copy to iPhone'}">${icon(have || pct === 100 ? 'check' : 'download')}</button>
    </div>`;
  }).join('')).join('');
  list.querySelectorAll('.pc-row').forEach(row => {
    const it = items.find(x => x.id === row.dataset.id);
    const play = row.querySelector('[data-play]');
    if (play) play.onclick = () => pcPlay(it);
    row.querySelector('[data-dl]').onclick = () => pcCopy(it, box);
  });
}

function pcPlay(it) {
  const src = api.pcUrl(it.id);
  const item = { name: it.name, path: src, ext: it.ext, sub: it.group, size: it.size, type: it.type };
  document.querySelectorAll('.modal-bg.pc-sheet').forEach(m => m.remove());   // the monitor button opens it again
  if (it.type === 'image') {
    const ov = document.createElement('div'); ov.className = 'overlay';
    ov.innerHTML = `<header><h3>${esc(it.name)}<small>On the computer</small></h3><button class="icon-btn" data-x>${icon('x')}</button></header><div class="stage"><img src="${src}"></div>`;
    document.body.appendChild(ov);
    ov._close = () => ov.remove();
    ov.querySelector('[data-x]').onclick = ov._close;
    return;
  }
  openVideo(item, it.cat === 'edu' ? 'edu' : 'tv');
}

async function pcCopy(it, box) {
  if (pcHave(it) || PC.busy.get(it.id) === 100) return;
  if (PC.busy.has(it.id)) return;
  PC.busy.set(it.id, 0); paintPcList(box);
  try {
    await api.pcDownload(it.id, it.cat, it.group || '', it.file || it.name);
    PC.busy.set(it.id, 100);
    S.lib[it.cat] = await api.scan(it.cat);
    toast(it.cat, 'Copied to iPhone', it.name);
    if (S.view === it.cat || S.view === 'home') render();
  } catch (e) { PC.busy.delete(it.id); toast(it.cat, 'Could not copy', String(e)); }
  if (box.isConnected) paintPcList(box);
}
