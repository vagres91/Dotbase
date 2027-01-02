// ================= DotBase · Now playing =================
// Ne çalıyorsa Rust tarafına bildirir: Discord "Listening to …", sistem medya
// kontrolleri (MPRIS / SMTC), telefon kumandası ve mini oynatıcı aynı bilgiyi kullanır.
// app.js'den ÖNCE yüklenir; S, P, audio, api… çağrı anında kullanılır.

const NP = { last: '', timer: null, video: null, miniOpen: false, miniTimer: null };

// Bridge kapakları http://127.0.0.1:<port>/<token>/f/<yol> olarak verir; sistem widget'ı yerel dosya yolu ister.
function npLocalPath(u) {
  if (!u || u.startsWith('data:') || u.startsWith('blob:')) return '';
  const i = u.indexOf('/f/');
  if (i < 0) return '';
  try { return decodeURIComponent(u.slice(i + 3).split(/[?#]/)[0]); } catch { return ''; }
}

// Şu an çalan şey: açık video > müzik
function npCurrent() {
  const v = NP.video;
  if (v && v.el && v.el.isConnected) {
    const it = v.item;
    const group = v.cat === 'edu' ? (it.sub || 'Edu') : it.sub === 'Series' ? seriesKey(it) : (it.sub === 'TV Shows' ? 'TV show' : 'Movie');
    return { kind: v.cat === 'edu' ? 'edu' : 'tv', title: prettyName(it.name), artist: '', album: group, cover: it.poster || '',
      duration: v.el.duration || 0, position: v.el.currentTime || 0, playing: !v.el.paused && !v.el.ended };
  }
  const t = P.queue[P.idx];
  if (!t) return null;
  const a = audio();
  return { kind: 'music', title: t.title || t.name, artist: t.artist || '', album: t.album || '', cover: npLocalPath(t.cover),
    duration: a.duration || t.duration || 0, position: a.currentTime || 0, playing: !a.paused };
}

// Discord'un hız sınırı yüzünden yalnızca durum değişince (ve sararken) gönderilir; konum değişimi tek başına göndermez.
function npReport(force) {
  clearTimeout(NP.timer);
  NP.timer = setTimeout(() => {
    const cur = npCurrent();
    const key = cur ? JSON.stringify({ ...cur, position: Math.round(cur.position / 5) }) : 'null';
    if (!force && key === NP.last) return;
    NP.last = key;
    if (api.nowPlaying) api.nowPlaying(cur).catch(() => { });
    miniPush();
  }, 120);
}

// Video oynatıcı (app.js openVideo) buraya bağlanır
function npVideo(item, cat, el) {
  NP.video = { item, cat, el };
  ['play', 'pause', 'ended', 'seeked', 'loadedmetadata'].forEach(ev => el.addEventListener(ev, () => npReport(true)));
}
function npVideoClosed() { NP.video = null; npReport(true); }

function npConfig() {
  const s = S.settings;
  const cfg = {
    discord: !!s.discordEnabled, discordAppId: String(s.discordAppId || '').trim(), discordTv: s.discordTv !== false,
    discordCovers: s.discordCovers !== false, system: s.systemMedia !== false
  };
  return api.nowPlayingConfig ? api.nowPlayingConfig(cfg).catch(() => null) : Promise.resolve(null);
}

// Medya tuşları, tepsi menüsü, telefon kumandası ve mini oynatıcıdan gelen komutlar
function npCommand(k) {
  const v = NP.video && NP.video.el && NP.video.el.isConnected ? NP.video.el : null;
  if (typeof k === 'string' && k.startsWith('seek:')) {
    const t = parseFloat(k.slice(5)); if (!isFinite(t)) return;
    if (v) v.currentTime = t; else if (P.queue.length) audio().currentTime = t;
    npReport(true); return;
  }
  if (v) {                                   // video açıkken tuşlar videoyu yönetir
    if (k === 'toggle') v.paused ? v.play() : v.pause();
    else if (k === 'play') v.play(); else if (k === 'pause' || k === 'stop') v.pause();
    else if (k === 'next') { const b = document.querySelector('.overlay [data-next]'); if (b) b.click(); }
    return;
  }
  if (!P.queue.length) return;
  const a = audio();
  if (k === 'next') nextTrack(); else if (k === 'prev') prevTrack();
  else if (k === 'toggle') a.paused ? a.play() : a.pause();
  else if (k === 'play') a.play(); else if (k === 'pause' || k === 'stop') a.pause();
}

// ---------- Mini oynatıcı ----------
function miniState() {
  const t = P.queue[P.idx], a = audio();
  if (!t) return { empty: true };
  return { title: t.title || t.name, artist: t.artist || '', cover: t.cover ? coverSrc(t.cover) : GenCover.url(t), playing: !a.paused,
    position: a.currentTime || 0, duration: a.duration || t.duration || 0, fav: isFav(t.path), shuffle: P.shuffle, color: (palCache.get(t.path) || [])[0] || '' };
}
function miniPush() { if (NP.miniOpen && api.emit) api.emit('mini-state', miniState()).catch(() => { }); }
function openMini() {
  if (!api.miniOpen) return;
  api.miniOpen().catch(e => toast('music', 'Mini player', String(e)));
}
function initNowPlaying() {
  if (!api.onEvent) return;
  api.onEvent('mini-opened', () => { NP.miniOpen = true; miniPush(); clearInterval(NP.miniTimer); NP.miniTimer = setInterval(miniPush, 1000); });
  api.onEvent('mini-hello', () => { NP.miniOpen = true; miniPush(); clearInterval(NP.miniTimer); NP.miniTimer = setInterval(miniPush, 1000); });
  api.onEvent('mini-closed', () => { NP.miniOpen = false; clearInterval(NP.miniTimer); });
  api.onEvent('mini-cmd', (c) => {
    if (c === 'fav') { const t = P.queue[P.idx]; if (t) toggleFav(t.path); }
    else if (c === 'show') api.showMain();
    else if (typeof c === 'string' && c.startsWith('seekpct:')) { const a = audio(); if (a.duration) a.currentTime = a.duration * parseFloat(c.slice(8)); }
    else npCommand(c);
    setTimeout(miniPush, 80);
  });
  npConfig();
}

// ---------- Ayarlar: Entegrasyonlar + Telefon ----------
const DISCORD_STATUS = {
  off: ['', 'Off'], waiting: ['', 'Waiting for music'], connected: ['ok', 'Connected to Discord'],
  'no-discord': ['warn', 'Discord is not running (or not reachable)'], 'bad-id': ['warn', 'The Application ID should be a long number']
};
function integrationsHTML() {
  const s = S.settings;
  const sw = (id, on) => `<button class="switch ${on ? 'on' : ''}" id="${id}" type="button"><i></i></button>`;
  if (IOS) return tmdbHTML(s);                 // iPhone: no Discord, tray, mini player or phone access
  return `<div class="st-section">${icon('discord')}Discord & system</div>
    <div class="field"><div class="st-row"><div><b>Show what I'm playing on Discord</b><span>“Listening to <i>song</i>” with the artist, album art and a progress bar</span></div>${sw('stDc', !!s.discordEnabled)}</div>
      <div id="stDcMore" ${s.discordEnabled ? '' : 'hidden'}>
        <div class="row" style="margin-top:10px"><input id="stDcId" value="${esc(s.discordAppId || '')}" placeholder="Discord Application ID (e.g. 1312345678901234567)" inputmode="numeric"></div>
        <div class="hint">One-time setup: open <a href="#" data-ext-link="https://discord.com/developers/applications">discord.com/developers/applications</a> → <b>New Application</b> → name it <b>DotBase</b> (this name is shown on your profile) → copy the <b>Application ID</b> here. Optional: under <b>Rich Presence → Art Assets</b> upload the DotBase logo with the name <code>dotbase</code>.</div>
        <div class="st-row sm"><div><b>Also show films & lessons</b><span>“Watching …” for TV, “Playing · Studying …” for Edu</span></div>${sw('stDcTv', s.discordTv !== false)}</div>
        <div class="st-row sm"><div><b>Album covers</b><span>Looks up the cover online (iTunes) so friends see it</span></div>${sw('stDcCv', s.discordCovers !== false)}</div>
        <div class="st-status" id="stDcStatus"></div>
      </div></div>
    <div class="field"><div class="st-row"><div><b>System media controls</b><span>Media keys, the ${S.os === 'windows' ? 'Windows volume flyout' : 'GNOME / KDE media widget'} and lock screen control DotBase</span></div>${sw('stSys', s.systemMedia !== false)}</div></div>
    <div class="field"><div class="st-row"><div><b>Keep playing when the window is closed</b><span>Closing hides DotBase to the tray. Quit from the tray icon.</span></div>${sw('stTray', !!s.closeToTray)}</div>
      <div class="row" style="margin-top:10px"><button class="btn" id="stMini" type="button">${icon('minimize')}Open mini player</button></div></div>
    ${tmdbHTML(s)}
    <div class="st-section">${icon('phone')}Phone access</div>
    <div class="field" id="stLan"><div class="hint">Loading…</div></div>
    <div class="st-section">${icon('database')}Home hub</div>
    <div class="field" id="stHub"><div class="hint">Loading…</div></div>`;
}
// DotHub: an always-on phone at home (dothub.py in Termux) that logs what the DotBase apps do.
function hubStatus(info) {
  const st = info.status || '';
  return st === 'connected' ? ['ok', 'Connected'] : st === 'unpaired' ? ['warn', 'The hub no longer knows this computer. Pair again.']
    : st.startsWith('unreachable') ? ['warn', `The hub doesn't answer right now${info.queued ? ` (${info.queued} events waiting)` : ''}`] : ['', 'Waiting for the hub'];
}
function hubHTML(info) {
  const [cls, txt] = hubStatus(info);
  if (info.paired) return `<div class="st-row"><div><b>${esc(info.hubName || 'DotHub')}</b><span>${esc(info.addr)} · this computer is “${esc(info.device)}”. It logs when DotBase opens or closes and what plays.</span></div></div>
    <div class="st-status ${cls}" id="stHubStatus">${esc(txt)}</div>
    <div class="row" style="margin-top:10px"><button class="btn" id="stHubForget" type="button">${icon('x')}Disconnect</button></div>`;
  return `<div class="st-row"><div><b>Log what DotBase does on your home hub</b><span>On the hub (the phone running DotHub) run <code>dothub pair</code> and type the code here. Nothing leaves your home network.</span></div></div>
    <div class="row" style="margin-top:10px;align-items:center;flex-wrap:wrap">
      <input id="stHubAddr" placeholder="Hub address (e.g. 192.168.1.40)" value="${esc(info.addr || '')}" style="max-width:220px" autocomplete="off" spellcheck="false">
      <button class="btn" id="stHubFind" type="button">${icon('search')}Find</button>
      <input id="stHubCode" placeholder="123 456" maxlength="7" inputmode="numeric" autocomplete="off" style="max-width:110px;letter-spacing:2px;font-weight:700">
      <button class="btn primary" id="stHubPair" type="button">${icon('link')}Connect</button></div>
    <span class="hint" id="stHubMsg"></span>`;
}
function bindHub(box) {
  const paint = (info) => {
    if (!box.isConnected) return;
    box.innerHTML = hubHTML(info || { paired: false });
    const msg = $('#stHubMsg', box), say = (t, bad) => { if (msg) { msg.textContent = t; msg.style.color = bad ? '#e5484d' : ''; } };
    const forget = $('#stHubForget', box);
    if (forget) forget.onclick = async () => paint(await api.hubForget());
    const find = $('#stHubFind', box), addr = $('#stHubAddr', box), code = $('#stHubCode', box), pair = $('#stHubPair', box);
    if (find) find.onclick = async () => {
      say('Looking on your home network…');
      const hubs = await api.hubFind().catch(() => []);
      if (!hubs.length) return say('No hub answered. Type its address, as shown by dothub status on the hub.', true);
      addr.value = hubs[0].addr; say(hubs.length > 1 ? `Found ${hubs.map(h => `${h.name} (${h.addr})`).join(', ')}` : `Found ${hubs[0].name}.`);
    };
    if (pair) {
      const go = async () => {
        if (!addr.value.trim()) return say('Type the hub address or press Find.', true);
        box.style.opacity = .6;
        try { paint(await api.hubPair(addr.value.trim(), code.value)); } catch (e) { say(String(e), true); }
        box.style.opacity = 1;
      };
      pair.onclick = go; code.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    }
  };
  api.hubInfo().then(paint).catch(() => { box.innerHTML = '<div class="hint">Not available.</div>'; });
  // Keep the connection line current while Settings is open.
  const t = setInterval(async () => {
    if (!box.isConnected) return clearInterval(t);
    const st = $('#stHubStatus', box); if (!st) return;
    const info = await api.hubInfo().catch(() => null);
    if (info && info.paired) { const [cls, txt] = hubStatus(info); st.className = 'st-status ' + cls; st.textContent = txt; }
  }, 3000);
}
function tmdbHTML(s) {
  return `<div class="st-section">${icon('tv')}TV posters</div>
    <div class="field"><label>TMDB API key (optional)</label><input id="stTmdb" value="${esc(s.tmdbKey || '')}" placeholder="API key (v3) from themoviedb.org">
      <div class="hint">Fills in posters, backdrops, ratings and plot summaries for films and series that have no poster image. Free key: <a href="#" data-ext-link="https://www.themoviedb.org/settings/api">themoviedb.org/settings/api</a> (use the “API Key”, not the long token).</div></div>`;
}
function lanHTML(info) {
  const sw = `<button class="switch ${info.enabled && info.running ? 'on' : ''}" id="stLanOn" type="button"><i></i></button>`;
  return `<div class="st-row"><div><b>Open DotBase on your phone</b><span>Same Wi-Fi, or from anywhere with Tailscale. Play your music and videos on the phone, or use it as a remote.</span></div>${sw}</div>
    ${info.error ? `<div class="st-status warn">${esc(info.error)}</div>` : ''}
    ${info.running ? `<div class="lan-box">${info.qr ? `<div class="lan-qr">${info.qr}</div>` : ''}<div class="lan-info">
        <span>Open on your phone</span><b class="lan-url">${esc(info.url)}</b>
        <span>PIN</span><b class="lan-pin">${esc(info.pin)}</b>
        <div class="row" style="margin-top:8px"><button class="btn" id="stLanPin" type="button">${icon('refresh')}New PIN</button></div></div></div>
      <div class="lan-box"><div class="lan-info">
        <span>Account for the phone</span>
        ${info.accountReady ? `<b style="font-size:14px">${esc(info.account)}</b>` : `<b style="font-size:14px">No account yet</b>`}
        <div class="row" style="margin-top:8px"><button class="btn" id="stAcc" type="button">${icon('user')}${info.accountReady ? 'Change name or password' : 'Create account'}</button></div>
        <span style="margin-top:8px">From anywhere (Tailscale)</span>
        ${info.tailscale ? `<b class="lan-url">${esc(info.tailscale)}</b>` : `<span>Install <a href="#" data-ext-link="https://tailscale.com/download">Tailscale</a> on this computer and the iPhone, signed in to the same Tailscale account. The phone then finds DotBase away from home too.</span>`}
      </div></div>
      ${info.appQr ? `<div class="lan-box"><div class="lan-qr">${info.appQr}</div><div class="lan-info">
        <span>DB Music iPhone app</span><b style="font-size:14px">Scan with the iPhone camera</b>
        ${info.accountReady
          ? `<span>Sign in on the phone with this computer's account: <b>${esc(info.account)}</b> and its password. Only that account can connect, sync and move the music between the two.</span>`
          : `<span style="color:var(--danger,#e5484d)">Set a profile name and password first (click your profile picture). The phone signs in with that account; other accounts cannot connect.</span>`}</div></div>` : ''}
      <div class="lan-box"><div class="lan-info" style="width:100%">
        <span>Connect a TV (DB Music on a Samsung TV)</span>
        <div class="row" style="margin-top:6px;align-items:center"><input id="stTvCode" placeholder="ABCD-EFGH" maxlength="9" autocomplete="off" spellcheck="false" style="max-width:160px;text-transform:uppercase;letter-spacing:2px;font-weight:700">
          <button class="btn primary" id="stTvPair" type="button">${icon('tv')}Connect</button></div>
        <span id="stTvMsg">Type the code the TV shows. It connects with this profile, no password on the TV. The phone can scan the TV's QR code instead.</span>
      </div></div>
      <div class="hint">Changing the PIN signs out every phone. ${S.os === 'windows' ? 'If the phone cannot connect, allow DotBase in the Windows firewall prompt.' : 'If the phone cannot connect, allow the port in your firewall (e.g. sudo ufw allow ' + info.port + '/tcp).'}</div>`
      : `<div class="row" style="margin-top:10px;align-items:center"><span class="muted" style="font-size:12.5px;white-space:nowrap">Port</span><input id="stLanPort" value="${info.port}" inputmode="numeric" style="max-width:110px"></div>`}`;
}
function bindIntegrations(bg) {
  const st = { discordEnabled: !!S.settings.discordEnabled, discordTv: S.settings.discordTv !== false, discordCovers: S.settings.discordCovers !== false, systemMedia: S.settings.systemMedia !== false, closeToTray: !!S.settings.closeToTray };
  const flip = (id, key, after) => { const b = $('#' + id, bg); if (!b) return; b.onclick = () => { st[key] = !st[key]; b.classList.toggle('on', st[key]); if (after) after(st[key]); }; };
  flip('stDc', 'discordEnabled', (on) => { $('#stDcMore', bg).hidden = !on; });
  flip('stDcTv', 'discordTv'); flip('stDcCv', 'discordCovers'); flip('stSys', 'systemMedia'); flip('stTray', 'closeToTray');
  $$('[data-ext-link]', bg).forEach(a => a.onclick = (e) => { e.preventDefault(); api.openExternal(a.dataset.extLink); });
  const mini = $('#stMini', bg); if (mini) mini.onclick = openMini;
  const paintStatus = (r) => { const el = $('#stDcStatus', bg); if (!el || !r) return; const [cls, txt] = DISCORD_STATUS[r.discord] || ['', r.discord]; el.className = 'st-status ' + cls; el.textContent = txt; };
  if (api.nowPlayingStatus) api.nowPlayingStatus().then(paintStatus).catch(() => { });
  const statusTimer = setInterval(() => { if (!bg.isConnected) return clearInterval(statusTimer); if (api.nowPlayingStatus) api.nowPlayingStatus().then(paintStatus).catch(() => { }); }, 2000);

  const hubBox = $('#stHub', bg);
  if (hubBox && api.hubInfo) bindHub(hubBox);
  const lanBox = $('#stLan', bg);
  const collect = () => ({ ...st, discordAppId: ($('#stDcId', bg) || {}).value?.trim() ?? S.settings.discordAppId ?? '', tmdbKey: ($('#stTmdb', bg) || {}).value?.trim() ?? '' });
  if (!lanBox) return collect;
  const paintLan = (info) => {
    if (!info) { lanBox.innerHTML = '<div class="hint">Not available.</div>'; return; }
    lanBox.innerHTML = lanHTML(info);
    $('#stLanOn', lanBox).onclick = async () => {
      const port = parseInt(($('#stLanPort', lanBox) || {}).value, 10);
      lanBox.style.opacity = .6;
      try { paintLan(await api.lanSet(!(info.enabled && info.running), isFinite(port) ? port : null, false)); } catch (e) { paintLan({ ...info, error: String(e) }); }
      lanBox.style.opacity = 1;
    };
    const np = $('#stLanPin', lanBox); if (np) np.onclick = async () => paintLan(await api.lanSet(true, null, true));
    const acc = $('#stAcc', lanBox); if (acc) acc.onclick = () => { bg.remove(); openProfile(); };
    const tvBtn = $('#stTvPair', lanBox), tvIn = $('#stTvCode', lanBox), tvMsg = $('#stTvMsg', lanBox);
    if (tvBtn) {
      const go = async () => {
        try { const r = await api.lanPair(tvIn.value); tvMsg.textContent = `Code ${r.code} accepted for 3 minutes. The TV connects by itself…`; tvMsg.style.color = 'var(--accent)'; }
        catch (e) { tvMsg.textContent = String(e); tvMsg.style.color = '#e5484d'; }
      };
      tvBtn.onclick = go; tvIn.onkeydown = (e) => { if (e.key === 'Enter') go(); };
      if (api.onTvPaired) api.onTvPaired(() => { if (tvMsg.isConnected) { tvMsg.textContent = 'TV connected.'; tvMsg.style.color = '#3ddc84'; } });
    }
    $$('[data-ext-link]', lanBox).forEach(a => a.onclick = (e) => { e.preventDefault(); api.openExternal(a.dataset.extLink); });
  };
  if (api.lanInfo) api.lanInfo().then(paintLan).catch(() => paintLan(null)); else paintLan(null);
  // openSettings'teki Save bu değerleri toplar
  return () => ({ ...st, discordAppId: ($('#stDcId', bg) || {}).value?.trim() ?? S.settings.discordAppId ?? '', tmdbKey: ($('#stTmdb', bg) || {}).value?.trim() ?? '' });
}
