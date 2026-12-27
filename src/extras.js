// ================= DotBase extras =================
// Favoriler, uyku zamanlayıcı, sözler (.lrc), dinleme istatistikleri, ekolayzır, crossfade,
// kuyruk sürükle-bırak ve yedekleme. app.js'den ÖNCE yüklenir; S, P, FP, api, icon… çağrı anında kullanılır.

// ---------- Ses elemanları + ses seviyesi ----------
// İki <audio> var: crossfade sırasında biri sönerken diğeri açılır. audio() hep "aktif" olanı verir.
const AU = [document.getElementById('audio'), document.getElementById('audio2')];
let auCur = 0;
const FX = [1, 1];                                   // eleman başına fade çarpanı (crossfade)
const SL = { mode: null, endAt: 0, timer: null, factor: 1 };   // uyku zamanlayıcı (+ son 10 sn fade çarpanı)
const userVol = () => { const v = S.settings && S.settings.volume; return v == null ? 0.8 : v; };
function applyVol(i) { AU[i].volume = Math.max(0, Math.min(1, userVol() * FX[i] * SL.factor)); }
function applyVolAll() { applyVol(0); applyVol(1); }
function setUserVolume(v) { S.settings.volume = v; applyVolAll(); }
const exDebounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// ---------- Favoriler ----------
const isFav = (p) => (S.settings.favorites || []).includes(p);
const favTracks = () => (S.settings.favorites || []).map(p => findTrack(p)).filter(Boolean).reverse();   // en yeni üstte
function favBtn(path, cls = '') {
  const on = isFav(path);
  return `<button class="fav ${cls} ${on ? 'on' : ''}" data-fav="${esc(path)}" title="${on ? 'Remove from favorites' : 'Add to favorites'}">${icon('starAz')}</button>`;
}
function toggleFav(p) {
  const list = (S.settings.favorites || []).slice(), i = list.indexOf(p);
  if (i >= 0) list.splice(i, 1); else list.push(p);
  S.settings.favorites = list;
  api.saveSettings({ favorites: list });
  const on = i < 0;
  $$('[data-fav]').forEach(b => { if (b.dataset.fav === p) { b.classList.toggle('on', on); b.title = on ? 'Remove from favorites' : 'Add to favorites'; } });
  if (on) { const t = findTrack(p); if (t) toast('music', 'Added to Favorites', t.title || t.name); }
  if (S.view === 'music' && ['favorites', 'home'].includes(S.tab.music) && !S.detail) { const st = $('#main').scrollTop; render(); $('#main').scrollTop = st; }
  else if (S.view !== 'home') renderSidebar();
}
// yakalama aşamasında: satıra tıklayınca şarkı çalmasın, alt çubuk büyük pencereyi açmasın
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-fav]'); if (!b) return;
  e.stopPropagation(); e.preventDefault(); toggleFav(b.dataset.fav);
}, true);

// ---------- Uyku zamanlayıcı ----------
function sleepRemaining() {
  if (SL.mode === 'time') return Math.max(0, (SL.endAt - Date.now()) / 1000);
  if (SL.mode === 'track') { const a = audio(); return a.duration ? Math.max(0, a.duration - a.currentTime) : 0; }
  return 0;
}
function sleepLabel() {
  if (!SL.mode) return '';
  if (SL.mode === 'track') return 'Song';
  const s = Math.ceil(sleepRemaining());
  return s > 60 ? Math.ceil(s / 60) + 'm' : s + 's';
}
function updateSleepUI() {
  const lbl = sleepLabel();
  $$('[data-sleep-lbl]').forEach(e => { e.textContent = lbl; });
  $$('[data-p="sleep"],[data-fp="sleep"]').forEach(b => { b.classList.toggle('on', !!SL.mode); b.classList.toggle('has-label', !!lbl && b.dataset.fp === 'sleep'); });
}
function sleepClear() {
  clearInterval(SL.timer); SL.timer = null; SL.mode = null; SL.factor = 1; applyVolAll(); updateSleepUI();
}
function setSleep(mode, minutes) {
  sleepClear();
  if (!mode) { toast('music', 'Sleep timer off', ''); return; }
  SL.mode = mode;
  if (mode === 'time') SL.endAt = Date.now() + minutes * 60000;
  SL.timer = setInterval(sleepTick, 250);
  updateSleepUI();
  toast('music', 'Sleep timer on', mode === 'track' ? 'Music stops when this song ends' : `Music stops in ${minutes} min`);
}
function sleepTick() {
  if (!SL.mode) return;
  const rem = sleepRemaining();
  if (SL.mode === 'time' && rem <= 0) { sleepFinish(); return; }
  SL.factor = rem > 0 && rem <= 10 ? Math.max(0.02, rem / 10) : 1;     // son 10 saniyede yavaşça kıs
  applyVolAll(); updateSleepUI();
}
function sleepFinish() {
  const a = audio(), wasPlaying = !a.paused;
  cancelXfade(); a.pause(); sleepClear();
  if (wasPlaying) toast('music', 'Sleep timer', 'Music paused. Good night!');
}
function sleepOnEnded() {          // "Şarkı bitince": sıradakine geçme
  if (SL.mode !== 'track') return false;
  sleepClear(); toast('music', 'Sleep timer', 'Music stopped. Good night!');
  return true;
}
function exModal(html, cls = '') {
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal ${cls}">${html}</div>`;
  document.body.appendChild(bg);
  bg.onclick = (e) => { if (e.target === bg) bg.remove(); };
  return bg;
}
function openSleepModal() {
  const opts = [['time', 15, '15 minutes'], ['time', 30, '30 minutes'], ['time', 45, '45 minutes'], ['time', 60, '1 hour'], ['time', 90, '1.5 hours'], ['track', 0, 'End of this song']];
  const bg = exModal(`<h2>Sleep timer</h2><div class="sub">${SL.mode ? `Active · ${SL.mode === 'track' ? 'stops at the end of this song' : sleepLabel() + ' left'}` : 'The music fades out and pauses.'}</div>
    <div class="opt-list">${opts.map(([m, v, l], i) => `<button class="btn" data-i="${i}">${icon(m === 'track' ? 'music' : 'moon')}${l}</button>`).join('')}</div>
    <div class="actions">${SL.mode ? '<button class="btn spacer" data-off>Turn off</button>' : ''}<button class="btn primary" data-ok>Close</button></div>`);
  $$('[data-i]', bg).forEach(b => b.onclick = () => { const [m, v] = opts[+b.dataset.i]; setSleep(m, v); bg.remove(); });
  const off = $('[data-off]', bg); if (off) off.onclick = () => { setSleep(null); bg.remove(); };
  $('[data-ok]', bg).onclick = () => bg.remove();
}

// ---------- Sözler (.lrc / .txt) ----------
const LY = { path: null, state: 'none', lines: [], synced: false, cur: -1 };
const lyCache = new Map();
function parseLyrics(text) {
  const out = []; let offset = 0, synced = false;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const off = raw.match(/^\s*\[offset:\s*(-?\d+)\s*\]/i); if (off) { offset = +off[1]; continue; }
    const m = raw.match(/^\s*((?:\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+)(.*)$/);
    if (m) {
      synced = true;
      const txt = m[2].replace(/<\d+:\d+(?:[.:]\d+)?>/g, '').trim();
      for (const ts of m[1].matchAll(/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)) out.push({ t: +ts[1] * 60 + +ts[2] + (ts[3] ? +('0.' + ts[3]) : 0), text: txt });
    } else if (/^\s*\[[A-Za-z#]{1,12}:[^\]]*\]\s*$/.test(raw)) continue;      // [ar:..] [ti:..] gibi etiketler
    else out.push({ t: null, text: raw.trim() });
  }
  let lines;
  if (synced) lines = out.filter(l => l.t != null).map(l => ({ t: Math.max(0, l.t - offset / 1000), text: l.text })).sort((a, b) => a.t - b.t);
  else { lines = out; while (lines.length && !lines[0].text) lines.shift(); while (lines.length && !lines[lines.length - 1].text) lines.pop(); }
  if (!lines.some(l => l.text)) return null;
  return { lines, synced };
}
async function lyricsLoad(t) {
  LY.path = t.path; LY.state = 'loading'; LY.lines = []; LY.cur = -1; LY.synced = false;
  const token = t.path;
  let hit = lyCache.get(t.path);
  if (!hit || (!hit.res && Date.now() - hit.at > 20000)) {
    let res = null;
    const base = t.path.replace(/\.[^./\\]+$/, '');
    const fromFiles = async (exts) => {
      for (const ext of exts) {
        try { const r = await fetch(url(base + ext)); if (!r.ok) continue; const p = parseLyrics(await r.text()); if (p) return p; } catch (_) { }
      }
      return null;
    };
    // Öncelik: yan .lrc → dosyanın içindeki sözler (zaman damgalı olan önce) → yan .txt
    res = await fromFiles(['.lrc', '.LRC']);
    if (!res && api.embeddedLyrics) {
      try {
        const found = (await api.embeddedLyrics(t.path)).map(parseLyrics).filter(Boolean);
        res = found.find(p => p.synced) || found[0] || null;
      } catch (e) { console.warn('embedded lyrics:', e); }
    }
    if (!res) res = await fromFiles(['.txt', '.TXT']);
    // Nothing local → LRCLIB (synced lyrics from the internet, cached)
    if (!res && api.onlineLyrics && navigator.onLine !== false) {
      try {
        const name = (t.path.split(/[\\/]/).pop() || '').replace(/\.[^.]+$/, '');
        const txt = await api.onlineLyrics(t.title || name, t.artist || '', t.album || '', +t.duration || 0);
        if (txt) res = parseLyrics(txt);
      } catch (e) { console.warn('online lyrics:', e); }
    }
    hit = { res, at: Date.now() }; lyCache.set(t.path, hit);
  }
  if (LY.path !== token) return;
  if (hit.res) { LY.state = 'ok'; LY.lines = hit.res.lines; LY.synced = hit.res.synced; } else LY.state = 'none';
  renderFull();
}
function lyricsHTML() {
  if (LY.state !== 'ok') return `<div class="fp-ly-empty">${LY.state === 'loading' ? 'Looking for the lyrics…' : 'No lyrics for this song'}</div>`;
  return `<div class="fp-ly ${LY.synced ? 'synced' : 'plain'}">${LY.lines.map((l, i) => `<p data-ly="${i}" class="${l.text ? '' : 'gap'}">${l.text ? esc(l.text) : '&nbsp;'}</p>`).join('')}</div>`;
}
function lyricsTick(time) {
  if (!LY.synced || LY.state !== 'ok' || !FP.open || FP.tab !== 'lyrics') return;
  let idx = -1;
  for (let i = 0; i < LY.lines.length; i++) { if (LY.lines[i].t <= time + 0.2) idx = i; else break; }
  if (idx === LY.cur) return;
  LY.cur = idx;
  const list = $('#fpList'), ps = $$('.fp-ly p', list);
  ps.forEach((p, i) => { p.classList.toggle('cur', i === idx); p.classList.toggle('past', i < idx); });
  const el = ps[idx];
  if (el) { const r = el.getBoundingClientRect(), lr = list.getBoundingClientRect(); list.scrollTo({ top: list.scrollTop + (r.top - lr.top) - list.clientHeight / 2 + r.height / 2, behavior: 'smooth' }); }
}
document.addEventListener('click', (e) => {
  const p = e.target.closest('[data-ly]');
  if (p && LY.synced && LY.lines[+p.dataset.ly]) audio().currentTime = LY.lines[+p.dataset.ly].t;
});

// ---------- İstatistikler ----------
const ymKey = (d = new Date()) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
const ST = { path: null, sec: 0, counted: false, last: 0, timer: null };
function statsEntry(p) { const ps = S.settings.playStats || (S.settings.playStats = {}); return ps[p] || (ps[p] = { n: 0, s: 0, m: {} }); }
function statsAdd(p, plays, secs) {
  const e = statsEntry(p), k = ymKey(), m = e.m[k] || (e.m[k] = [0, 0]);
  e.n += plays; e.s += secs; m[0] += plays; m[1] += secs;
  if (plays) e.l = Date.now();                            // son dinlenme (akıllı listeler için)
  if (!ST.timer) ST.timer = setTimeout(statsFlush, 8000);
}
function statsFlush() {
  clearTimeout(ST.timer); ST.timer = null;
  const ps = S.settings.playStats; if (!ps) return;
  for (const e of Object.values(ps)) { e.s = Math.round(e.s); for (const m of Object.values(e.m)) m[1] = Math.round(m[1]); }
  api.saveSettings({ playStats: ps });
}
document.addEventListener('visibilitychange', () => { if (document.hidden && ST.timer) statsFlush(); });
window.addEventListener('beforeunload', () => { if (ST.timer) statsFlush(); });
function statsOnTrack(t) { ST.path = t.path; ST.sec = 0; ST.counted = false; ST.last = 0; }
function statsTick(a) {
  if (!ST.path) return;
  const d = a.currentTime - ST.last; ST.last = a.currentTime;
  if (a.paused || d <= 0 || d > 2) return;                // atlama (seek) sayılmaz
  ST.sec += d; statsAdd(ST.path, 0, d);
  if (!ST.counted && ST.sec >= Math.min(30, (a.duration || 60) * 0.5)) { ST.counted = true; statsAdd(ST.path, 1, 0); }
}
function statsTop(period) {          // 'month' | 'last' | 'all'
  const now = new Date(), cur = ymKey(now), prev = ymKey(new Date(now.getFullYear(), now.getMonth() - 1, 1));
  const tracks = [], artists = new Map(); let plays = 0, secs = 0;
  for (const [p, e] of Object.entries(S.settings.playStats || {})) {
    const t = findTrack(p); if (!t) continue;
    let n, s;
    if (period === 'all') { n = e.n; s = e.s; } else { const m = e.m[period === 'month' ? cur : prev]; if (!m) continue; n = m[0]; s = m[1]; }
    if (!n && !s) continue;
    tracks.push({ t, n, s }); plays += n; secs += s;
    const an = t.artist || 'Unknown Artist', a = artists.get(an) || { name: an, n: 0, s: 0, t };
    a.n += n; a.s += s; if (!a.t.cover && t.cover) a.t = t; artists.set(an, a);
  }
  tracks.sort((x, y) => y.n - x.n || y.s - x.s);
  return { tracks, artists: [...artists.values()].sort((x, y) => y.n - x.n || y.s - x.s), plays, secs };
}
const fmtMins = (s) => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
const monthName = () => new Date().toLocaleString('en', { month: 'long' });
function musicHomeExtras() {
  const top = statsTop('month'), favs = favTracks();
  const card = (t, kind, i) => `<div class="card" data-xplay="${kind}:${i}"><div class="art">${art(t)}<div class="play-fab">${icon('play')}</div></div><h4>${esc(t.title || t.name)}</h4><p>${esc(t.artist || 'Unknown Artist')}</p></div>`;
  let h = '';
  if (top.tracks.length && top.artists.length) {
    const a = top.artists[0], s = top.tracks[0];
    h += `<div class="spot"><div><div class="eyebrow">Your ${monthName()}</div><h3>You listened to <b>${esc(a.name)}</b> the most</h3>
      <p>${a.n} plays · top song “${esc(s.t.title || s.t.name)}” · ${fmtMins(top.secs)} total</p></div><button class="btn" data-tab="stats">${icon('barChart')}See your top</button></div>`;
    h += `<div class="section-title">Most played in ${monthName()}<button class="link" data-tab="stats">See all</button></div><div class="cards">${top.tracks.slice(0, 6).map((x, i) => card(x.t, 'top', i)).join('')}</div>`;
  }
  if (favs.length) h += `<div class="section-title">Favorites<button class="link" data-tab="favorites">See all</button></div><div class="cards">${favs.slice(0, 6).map((t, i) => card(t, 'fav', i)).join('')}</div>`;
  return h;
}
document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-xplay]'); if (!c) return;
  const [kind, i] = c.dataset.xplay.split(':');
  const list = kind === 'top' ? statsTop('month').tracks.map(x => x.t) : favTracks();
  playQueue(list, +i);
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-stat-period]'); if (!b) return;
  S.statsPeriod = b.dataset.statPeriod; const st = $('#main').scrollTop; render(); $('#main').scrollTop = st;
});
function musicFavorites() {
  const list = favTracks();
  const total = list.reduce((a, t) => a + (t.duration || 0), 0);
  const hero = `<div class="tint" id="tint" data-static="1" style="--c1:#ff5b37;--c2:#ff8a3d;--c3:#ff3d5a;--c4:#ffb347"><i></i><i></i><i></i><i></i></div>
    <div class="hero-music"><div class="art fav-art">${icon('starAz')}</div>
      <div><div class="eyebrow">Library</div><h1>Favorites</h1><div class="muted">${list.length ? `${list.length} songs · ${Math.round(total / 60)} min` : 'Your starred songs'}</div>
      ${list.length ? `<div class="btn-row" style="margin-top:18px"><button class="btn primary" data-act="play-all">${icon('play')}Play all</button><button class="btn" data-act="shuffle-all">${icon('shuffle')}Shuffle</button>${list.length > 1 ? MusicSort.button('favorites') : ''}</div>` : ''}</div></div>`;
  if (!list.length) return hero + emptyState('music', 'No favorites yet', 'Tap the star next to a song to keep it here.');
  return hero + trackTable(list);
}
function musicStats() {
  const period = S.statsPeriod || 'month';
  const d = statsTop(period);
  const label = { month: monthName(), last: 'last month', all: 'all time' }[period];
  const seg = `<div class="seg">${[['month', 'This month'], ['last', 'Last month'], ['all', 'All time']].map(([k, l]) => `<button data-stat-period="${k}" class="${period === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const head = `<div class="page-head"><div><div class="eyebrow">Library</div><h1>Top</h1><div class="sub">What you played most · ${label}</div></div>${seg}</div>`;
  if (!d.tracks.length) return head + emptyState('music', 'Nothing here yet', 'Play some music — songs count after about 30 seconds of listening.');
  S._lastList = d.tracks.slice(0, 25).map(x => x.t);
  const a = d.artists[0];
  const tiles = `<div class="stat-tiles"><div><span>Listening time</span><b>${fmtMins(d.secs)}</b></div><div><span>Plays</span><b>${d.plays}</b></div><div><span>Different songs</span><b>${d.tracks.length}</b></div><div><span>Top artist</span><b>${esc(a.name)}</b></div></div>`;
  const spot = `<div class="spot"><div><div class="eyebrow">${period === 'all' ? 'All time' : 'Your ' + label}</div><h3>You listened to <b>${esc(a.name)}</b> the most</h3><p>${a.n} plays · ${fmtMins(a.s)} · top song “${esc(d.tracks[0].t.title || d.tracks[0].t.name)}”</p></div></div>`;
  const rows = d.tracks.slice(0, 25).map((x, i) => `<tr class="row" data-track="${i}" data-path="${esc(x.t.path)}">
      <td class="n">${i + 1}</td><td class="cv"><div class="c">${art(x.t)}</div></td>
      <td class="t">${esc(x.t.title || x.t.name)}</td><td class="muted">${esc(x.t.artist || 'Unknown Artist')}</td>
      <td class="fv">${favBtn(x.t.path)}</td><td class="dur plays">${x.n} ${x.n === 1 ? 'play' : 'plays'}</td><td class="more"><button data-menu="${i}">${icon('more')}</button></td></tr>`).join('');
  const artists = d.artists.slice(0, 8).map(x => `<div class="card round" data-detail="artist" data-key="${esc(x.name)}"><div class="art">${art(x.t)}</div><h4>${esc(x.name)}</h4><p>${x.n} plays</p></div>`).join('');
  return head + tiles + spot + `<div class="section-title">Top songs</div><table class="tracks"><thead><tr><th class="n">#</th><th class="cv"></th><th>Title</th><th>Artist</th><th class="fv"></th><th class="dur">Plays</th><th class="more"></th></tr></thead><tbody>${rows}</tbody></table><div class="section-title" style="margin-top:28px">Top artists</div><div class="cards">${artists}</div>`;
}

// ---------- Ekolayzır (Web Audio) ----------
// Grafik yalnızca ekolayzır açıldığında kurulur; kapalıyken ses eskisi gibi doğrudan <audio>'dan çıkar.
const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_PRESETS = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 'Bass boost': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0], 'Treble boost': [0, 0, 0, 0, 0, 0, 2, 4, 5, 6],
  Vocal: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1], Rock: [5, 4, 2, -1, -2, -1, 2, 4, 5, 5], Pop: [-1, 1, 3, 4, 3, 0, -1, -1, 1, 2],
  Electronic: [5, 4, 1, 0, -2, 2, 1, 2, 4, 5], 'Hip-Hop': [5, 4, 2, 3, -1, -1, 1, -1, 2, 3], Acoustic: [4, 4, 3, 1, 1, 1, 3, 3, 3, 2], Loudness: [6, 4, 0, 0, -1, 0, -1, 0, 4, 2]
};
const AC = { ctx: null, filters: [], input: null };
function eqState() {
  const e = S.settings.eq || {};
  return { on: !!e.on, preset: e.preset || 'Flat', gains: Array.isArray(e.gains) && e.gains.length === 10 ? e.gains.map(Number) : EQ_PRESETS.Flat.slice() };
}
const eqSave = exDebounce(() => api.saveSettings({ eq: S.settings.eq }), 400);
function eqCORS() {              // Web Audio, CORS'suz medyayı susturur; yerel sunucu CORS başlığı gönderiyor
  for (const el of AU) {
    if (el.crossOrigin === 'anonymous') continue;
    el.crossOrigin = 'anonymous';
    if (el.src) { const pos = el.currentTime, play = !el.paused; el.src = el.src; el.addEventListener('loadedmetadata', () => { el.currentTime = pos; if (play) el.play().catch(() => { }); }, { once: true }); }
  }
}
function ensureGraph() {
  if (AC.ctx) return true;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext; if (!Ctx) return false;
    eqCORS();
    const ctx = new Ctx(), input = ctx.createGain();
    const filters = EQ_BANDS.map((f, i) => { const b = ctx.createBiquadFilter(); b.type = i === 0 ? 'lowshelf' : i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking'; b.frequency.value = f; b.Q.value = 1.1; b.gain.value = 0; return b; });
    input.connect(filters[0]); filters.reduce((p, n) => (p.connect(n), n)); filters[filters.length - 1].connect(ctx.destination);
    AU.forEach(el => ctx.createMediaElementSource(el).connect(input));
    Object.assign(AC, { ctx, filters, input });
    applyEQ();
    return true;
  } catch (err) { console.warn('Equalizer unavailable', err); AC.ctx = null; return false; }
}
function applyEQ() {
  if (!AC.ctx) return;
  const e = eqState(), g = e.on ? e.gains : EQ_PRESETS.Flat;
  AC.filters.forEach((f, i) => { f.gain.value = g[i] || 0; });
  AC.input.gain.value = Math.pow(10, -(Math.max(0, ...g) * 0.5) / 20);     // yükseltmede bozulmayı önlemek için pay bırak
}
function resumeCtx() { if (AC.ctx && AC.ctx.state === 'suspended') AC.ctx.resume().catch(() => { }); }
function initSound() {
  if (S.settings.eq && S.settings.eq.on) eqCORS();
  applyVolAll();
}
function beforeLoadSound() { if (S.settings.eq && S.settings.eq.on) { ensureGraph(); resumeCtx(); } }

// ---------- Crossfade ----------
const XF = { on: false, timer: null, from: 0, to: 1, start: 0, dur: 0 };
const crossfadeSecs = () => +S.settings.crossfade || 0;
function cancelXfade() {
  if (!XF.on) return;
  clearInterval(XF.timer); XF.on = false;
  AU[XF.from].pause(); FX[0] = FX[1] = 1; applyVolAll();
}
function endXfade() {
  clearInterval(XF.timer); XF.on = false;
  AU[XF.from].pause(); FX[0] = FX[1] = 1; applyVolAll();
}
function maybeCrossfade(a) {
  const cf = crossfadeSecs();
  if (!cf || XF.on || P.repeat || SL.mode === 'track' || a.paused || !a.duration || P.order.length < 2) return;
  const rem = a.duration - a.currentTime;
  if (rem > cf + 0.3 || rem < 0.4 || a.duration < cf * 2.5) return;
  let pos = P.pos + 1;
  if (pos >= P.order.length) { if (P.shuffle) return; pos = 0; }       // karıştırma turunun sonunda sert geçiş
  const from = auCur, to = 1 - auCur, t = P.queue[P.order[pos]]; if (!t) return;
  P.pos = pos; P.idx = P.order[pos];
  const b = AU[to]; b.src = url(t.path); FX[to] = 0; applyVol(to); b.play().catch(() => { });
  auCur = to;
  Object.assign(XF, { on: true, from, to, start: performance.now(), dur: Math.max(500, Math.min(cf, rem) * 1000) });
  XF.timer = setInterval(() => {
    const k = Math.min(1, (performance.now() - XF.start) / XF.dur);
    FX[XF.to] = Math.sin(k * Math.PI / 2); FX[XF.from] = Math.cos(k * Math.PI / 2);     // eşit güç eğrisi
    applyVol(XF.to); applyVol(XF.from);
    if (k >= 1) endXfade();
  }, 50);
  trackChanged(t);
}

// ---------- app.js'in timeupdate'inden çağrılır ----------
function extrasTick(a) { statsTick(a); maybeCrossfade(a); lyricsTick(a.currentTime); }

// ---------- Ses penceresi (crossfade + ekolayzır) ----------
function openSoundModal() {
  const eq = eqState();
  const bg = exModal(`<h2>Sound</h2><div class="sub">Crossfade and equalizer apply to all your music.</div>
    <div class="sfield"><div class="srow"><label>Crossfade</label><b id="xfVal"></b></div><input type="range" id="xfRange" min="0" max="12" step="1">
      <div class="hint">Overlaps the end of a song with the start of the next. Skipped for repeat and for the last song of a shuffle round.</div></div>
    <div class="sfield"><div class="srow"><label>Equalizer</label><select class="sel" id="eqPreset"></select><button class="switch" id="eqOn" title="On / off"><i></i></button></div>
      <div class="eq-bands">${EQ_BANDS.map((f, i) => `<div class="eq-band"><div class="eq-slider"><input type="range" min="-12" max="12" step="0.5" data-band="${i}"></div><span class="eq-db" data-db="${i}"></span><span class="eq-f">${f >= 1000 ? f / 1000 + 'k' : f}</span></div>`).join('')}</div></div>
    <div class="actions"><button class="btn spacer" id="eqReset">Reset</button><button class="btn primary" data-ok>Done</button></div>`, 'wide');
  const sel = $('#eqPreset', bg), sw = $('#eqOn', bg), xf = $('#xfRange', bg);
  const fill = (inp) => inp.style.setProperty('--p', ((+inp.value + 12) / 24 * 100) + '%');
  const paint = () => {
    const e = eqState();
    sel.innerHTML = [...Object.keys(EQ_PRESETS), 'Custom'].map(n => `<option ${e.preset === n ? 'selected' : ''}>${n}</option>`).join('');
    sw.classList.toggle('on', e.on);
    $$('[data-band]', bg).forEach((inp, i) => { inp.value = e.gains[i]; fill(inp); $(`[data-db="${i}"]`, bg).textContent = (e.gains[i] > 0 ? '+' : '') + e.gains[i]; });
    $('.eq-bands', bg).classList.toggle('off', !e.on);
  };
  const setEQ = (patch) => { S.settings.eq = { ...eqState(), ...patch }; if (S.settings.eq.on && !ensureGraph()) { S.settings.eq.on = false; toast('music', 'Equalizer unavailable', 'This system does not support it'); } applyEQ(); eqSave(); paint(); };
  const paintXf = () => { const v = crossfadeSecs(); xf.value = v; xf.style.setProperty('--p', v / 12 * 100 + '%'); $('#xfVal', bg).textContent = v ? v + ' s' : 'Off'; };
  xf.oninput = () => { S.settings.crossfade = +xf.value; api.saveSettings({ crossfade: +xf.value }); paintXf(); };
  sw.onclick = () => setEQ({ on: !eqState().on });
  sel.onchange = () => { if (sel.value !== 'Custom') setEQ({ preset: sel.value, gains: EQ_PRESETS[sel.value].slice() }); };
  $$('[data-band]', bg).forEach(inp => inp.oninput = () => {
    const g = eqState().gains.slice(); g[+inp.dataset.band] = +inp.value;
    S.settings.eq = { ...eqState(), gains: g, preset: 'Custom' }; applyEQ(); eqSave(); fill(inp);
    $(`[data-db="${inp.dataset.band}"]`, bg).textContent = (g[+inp.dataset.band] > 0 ? '+' : '') + g[+inp.dataset.band]; sel.value = 'Custom';
  });
  $('#eqReset', bg).onclick = () => { S.settings.crossfade = 0; api.saveSettings({ crossfade: 0 }); paintXf(); setEQ({ preset: 'Flat', gains: EQ_PRESETS.Flat.slice() }); };
  $('[data-ok]', bg).onclick = () => bg.remove();
  paint(); paintXf();
}

// ---------- Kuyruğu sürükleyerek sıralama ----------
document.addEventListener('pointerdown', (e) => {
  const g = e.target.closest('.fp-grip'); if (!g) return;
  const row = g.closest('.fp-row'), list = row.parentElement;
  const rows = [...list.querySelectorAll('.fp-row')].filter(r => +r.dataset.fpJump > P.pos);
  if (!rows.length) return;
  e.preventDefault();
  const from = +row.dataset.fpJump, startY = e.clientY, startScroll = list.scrollTop;
  let lastY = e.clientY, target = from;
  try { g.setPointerCapture(e.pointerId); } catch (_) { }
  row.classList.add('dragging');
  const calc = (y) => {
    let ins = +rows[rows.length - 1].dataset.fpJump + 1;
    for (const r of rows) { const b = r.getBoundingClientRect(); if (y < b.top + b.height / 2) { ins = +r.dataset.fpJump; break; } }
    return ins;
  };
  const update = () => {
    row.style.transform = `translateY(${lastY - startY + (list.scrollTop - startScroll)}px)`;
    target = calc(lastY);
    rows.forEach(r => r.classList.remove('drop-before', 'drop-after'));
    const m = rows.find(r => +r.dataset.fpJump === target);
    if (m && m !== row) m.classList.add('drop-before'); else if (!m) rows[rows.length - 1].classList.add('drop-after');
  };
  const auto = setInterval(() => {                       // listenin kenarına yaklaşınca kaydır
    const r = list.getBoundingClientRect();
    if (lastY < r.top + 50) list.scrollTop -= 10; else if (lastY > r.bottom - 50) list.scrollTop += 10; else return;
    update();
  }, 16);
  const move = (ev) => { lastY = ev.clientY; update(); };
  const done = () => {
    clearInterval(auto);
    g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', done); g.removeEventListener('pointercancel', cancel);
    if (target !== from && target !== from + 1) {
      const item = P.order.splice(from, 1)[0];
      P.order.splice(target > from ? target - 1 : target, 0, item);
    }
    renderFull();
  };
  const cancel = () => { target = from; done(); };
  g.addEventListener('pointermove', move); g.addEventListener('pointerup', done); g.addEventListener('pointercancel', cancel);
  update();
});

// ---------- Yedekleme (ayarlar penceresinden) ----------
function backupFieldHTML() {
  return `<div class="field"><label>Backup</label><div class="row"><button class="btn" id="stExport">${icon('download')}Export…</button><button class="btn" id="stImport">${icon('upload')}Restore…</button></div>
    <div class="hint">One file with favorites, play counts, playlists, YouTube lists, watch progress and settings. Restoring replaces them on this device (your DotBase folder path is kept).</div></div>`;
}
async function backupExport() {
  try { const p = await api.backupExport(); if (p) toast('music', 'Backup saved', p); } catch (e) { toast('music', 'Backup failed', String(e)); }
}
async function backupRestore(done) {           // done: closes the dialog it was started from
  try {
    if (!(await api.confirm('Restore from a backup file? Your current favorites, play counts, playlists and settings will be replaced.'))) return;
    const st = await api.backupImport(); if (!st) return;
    Object.assign(S, { settings: st.settings, playlists: st.playlists || [], progress: st.progress || {}, recent: st.recent || [], yt: st.yt || [] });
    applyTheme(S.settings.theme); applyVolAll(); lyCache.clear(); done(); render(); renderPlayer(); renderFull();
    toast('music', 'Backup restored', 'Favorites, playlists and settings are back');
  } catch (e) { toast('music', 'Restore failed', String(e)); }
}
function bindBackup(bg) {
  $('#stExport', bg).onclick = backupExport;
  $('#stImport', bg).onclick = () => backupRestore(() => bg.remove());
}
