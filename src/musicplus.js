// ================= DotBase · Music+ =================
// Akıllı listeler: dinleme istatistiklerinden ve kütüphaneden kendiliğinden dolan listeler.

const SMART = {
  mix: { name: 'Daily Mix', icon: 'sparkles', desc: 'Your favorite artists, a fresh mix every day', c: ['#ff5b37', '#e254a8'] },
  repeat: { name: 'On Repeat', icon: 'repeat', desc: 'What you play most this month', c: ['#ff8a4c', '#f2b01e'] },
  most: { name: 'All-time Top', icon: 'trophy', desc: 'Your most played songs ever', c: ['#8b4af0', '#5d67ee'] },
  recent: { name: 'Recently Added', icon: 'plus', desc: 'New in your library (last 30 days)', c: ['#19c0e6', '#2f93d6'] },
  forgotten: { name: 'Forgotten Favorites', icon: 'starAz', desc: 'Starred songs you haven’t played in a month', c: ['#22c58b', '#19c0e6'] },
  never: { name: 'Never Played', icon: 'disc', desc: 'Songs waiting for their first listen', c: ['#5d67ee', '#2f93d6'] },
  // 4.10: mood lists, new every day (same rules as DB Music 4.3.0 on the phones)
  chill: { name: 'Chill', icon: 'leaf', desc: 'Slow down · new every day', c: ['#19c0e6', '#2f93d6'], mood: true },
  energy: { name: 'Energy', icon: 'zap', desc: 'Turn it up · new every day', c: ['#ffb020', '#ff5b37'], mood: true },
  sad: { name: 'Melancholy', icon: 'cloud', desc: 'For the heavy days · new every day', c: ['#5d67ee', '#1d2140'], mood: true },
  love: { name: 'Love', icon: 'heart', desc: 'Soft and close · new every day', c: ['#e254a8', '#ff5b37'], mood: true },
  night: { name: 'Late Night', icon: 'moon', desc: 'After midnight · new every day', c: ['#8b4af0', '#0e1030'], mood: true }
};

// ---- Mood lists (4.10) ----
// A song's mood is guessed from what the library knows: its genre tag, words in its name and
// album (English and Turkish), and its artist (when many of an artist's songs fit a mood, the
// rest lean that way too). A random nudge seeded by the date changes the picks every day and
// keeps them all day. At most 3 songs per artist, 25 per list, shown from 8.
const MOOD_RULES = {
  chill: { g: ['lo-fi', 'lofi', 'chill', 'ambient', 'jazz', 'soul', 'r&b', 'rnb', 'acoustic', 'folk', 'bossa', 'downtempo', 'neo soul', 'indie', 'dream pop', 'bedroom'],
    w: ['chill', 'slow', 'calm', 'easy', 'sunday', 'coffee', 'lazy', 'breeze', 'ocean', 'sea', 'summer', 'dream', 'float', 'sakin', 'huzur', 'deniz', 'rüya', 'yavaş'] },
  energy: { g: ['rock', 'metal', 'punk', 'edm', 'dance', 'house', 'techno', 'trap', 'drill', 'phonk', 'hip hop', 'hip-hop', 'rap', 'electronic', 'drum and bass', 'dnb', 'hardstyle', 'grime'],
    w: ['fire', 'run', 'power', 'wild', 'money', 'boss', 'fight', 'rage', 'hype', 'loud', 'jump', 'crazy', 'ateş', 'güç', 'koş', 'deli', 'savaş'] },
  sad: { g: ['sad', 'emo', 'blues', 'slowcore', 'arabesk', 'ballad', 'piano'],
    w: ['sad', 'cry', 'tears', 'alone', 'lonely', 'rain', 'goodbye', 'hurt', 'broken', 'lost', 'miss', 'sorry', 'pain', 'empty', 'cold', 'hüzün', 'ağla', 'gözyaşı', 'yalnız', 'ayrılık', 'acı', 'veda', 'kırık', 'hasret', 'özledim', 'yağmur', 'keder'] },
  love: { g: ['romance', 'love', 'r&b', 'rnb', 'soul'],
    w: ['love', 'heart', 'baby', 'kiss', 'darling', 'honey', 'girl', 'boy', 'forever', 'aşk', 'sevgi', 'kalp', 'sevgilim', 'bebeğim', 'canım', 'gül'] },
  night: { g: ['synthwave', 'darkwave', 'trip hop', 'trip-hop', 'night', 'phonk', 'city pop', 'vaporwave'],
    w: ['night', 'midnight', 'moon', 'dark', 'star', 'city', 'neon', 'late', '3am', '2am', 'dusk', 'shadow', 'gece', 'karanlık', 'yıldız', 'şehir', 'gölge'] }
};
// 0…1 from a string (FNV-1a over UTF-8), the same number as on the phones.
function moodRand(s) { let h = 2166136261; for (const b of new TextEncoder().encode(s)) { h ^= b; h = Math.imul(h, 16777619) >>> 0; } return h / 4294967295; }
function moodDay() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
const moodTokens = (s) => (s || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
let _moodCache = { key: '', lists: {} };
function moodTracks(key) {
  const L = S.lib.music, day = moodDay(), cacheKey = day + '|' + L.length;
  if (_moodCache.key !== cacheKey) _moodCache = { key: cacheKey, lists: {} };
  if (_moodCache.lists[key]) return _moodCache.lists[key];
  const r = MOOD_RULES[key], artistOf = (t) => (t.artist || '').toLowerCase().trim();
  const direct = new Map(L.map(t => {
    let sc = 0; const g = (t.genre || '').toLowerCase();
    if (g && r.g.some(x => g.includes(x))) sc += 3;
    const words = new Set(moodTokens((t.title || t.name || '') + ' ' + (t.album || '')));
    sc += Math.min(r.w.filter(w => words.has(w)).length, 2) * 2;
    return [t.path, sc];
  }));
  const byArtist = new Map();
  for (const t of L) { const a = artistOf(t), v = byArtist.get(a) || [0, 0]; v[0] += direct.get(t.path) > 0 ? 1 : 0; v[1]++; byArtist.set(a, v); }
  const lean = (t) => { const v = byArtist.get(artistOf(t)); return v && v[0] >= 2 ? v[0] / v[1] : 0; };
  const scored = L.map(t => { const d = direct.get(t.path), a = lean(t); return [t, d > 0 || a >= 0.34 ? d + a * 1.5 : 0]; })
    .filter(x => x[1] > 0).map(([t, s]) => [t, s + moodRand(day + key + t.path) * 1.2]).sort((a, b) => b[1] - a[1]);
  const count = new Map(), out = [];
  for (const [t] of scored) {
    if (out.length >= 25) break;
    const a = artistOf(t), n = count.get(a) || 0;
    if (n >= 3) continue;
    count.set(a, n + 1); out.push(t);
  }
  out.sort((a, b) => moodRand(day + key + 'o' + a.path) - moodRand(day + key + 'o' + b.path));
  return (_moodCache.lists[key] = out.length >= 8 ? out : []);
}
function seeded(seed) { let s = seed % 2147483647 || 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
function smartTracks(key) {
  if (MOOD_RULES[key]) return moodTracks(key);
  const L = S.lib.music, ps = playStatsAll();   // computer, TVs and phones together
  const st = (t) => ps[t.path] || { n: 0, s: 0, m: {} };
  const month = new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0');
  const monthAgo = Date.now() - 30 * 864e5;
  if (key === 'repeat') return L.filter(t => (st(t).m[month] || [0])[0] > 0).sort((a, b) => st(b).m[month][0] - st(a).m[month][0]).slice(0, 40);
  if (key === 'most') return L.filter(t => st(t).n > 0).sort((a, b) => st(b).n - st(a).n || st(b).s - st(a).s).slice(0, 50);
  if (key === 'recent') { const r = L.filter(t => t.mtime > monthAgo).sort((a, b) => b.mtime - a.mtime); return r.length >= 10 ? r : L.slice().sort((a, b) => b.mtime - a.mtime).slice(0, 30); }
  if (key === 'never') return L.filter(t => !st(t).n);
  if (key === 'forgotten') return favTracks().filter(t => !st(t).l || st(t).l < monthAgo);
  if (key === 'mix') {
    // Bugünün tarihiyle karıştırılır: gün içinde aynı kalır, ertesi gün değişir.
    const d = new Date(), rnd = seeded(d.getFullYear() * 1000 + d.getMonth() * 40 + d.getDate());
    const weight = new Map();
    for (const t of L) { const a = t.artist || '?'; weight.set(a, (weight.get(a) || 0) + st(t).n + (isFav(t.path) ? 5 : 0)); }
    const pool = L.map(t => ({ t, w: 1 + (weight.get(t.artist || '?') || 0) * 0.6 + (isFav(t.path) ? 4 : 0) + st(t).n * 0.4 + rnd() * 6 }));
    pool.sort((a, b) => b.w - a.w);
    const top = pool.slice(0, 60).map(x => x.t);
    for (let i = top.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [top[i], top[j]] = [top[j], top[i]]; }
    // Aynı sanatçı art arda gelmesin
    for (let i = 1; i < top.length; i++) if (top[i].artist && top[i].artist === top[i - 1].artist) { const j = top.findIndex((x, k) => k > i && x.artist !== top[i].artist); if (j > 0) [top[i], top[j]] = [top[j], top[i]]; }
    return top.slice(0, 40);
  }
  return [];
}
function smartArt(key, cls = '') {
  const m = SMART[key];
  return `<div class="smart-art ${cls}" style="--c:${m.c[0]};--c2:${m.c[1]}">${icon(m.icon)}</div>`;
}
function smartRowHTML(tail = true) {
  if (!S.lib.music.length) return '';
  const keys = Object.keys(SMART).filter(k => smartTracks(k).length);
  if (!keys.length) return '';
  return `<div class="section-title">Made for you<small>Updates by itself</small></div><div class="cards smart-cards">${keys.map(k => {
    const n = smartTracks(k).length;
    return `<div class="card" data-detail="smart" data-key="${k}"><div class="art">${smartArt(k)}<div class="play-fab" data-smart-play="${k}">${icon('play')}</div></div><h4>${SMART[k].name}</h4><p>${n} songs</p></div>`;
  }).join('')}</div>${tail ? '<div class="section-title">Your playlists</div>' : ''}`;
}
function renderSmart(key) {
  const m = SMART[key] || SMART.mix, tracks = smartTracks(key);
  S._tint = null;
  const total = tracks.reduce((a, t) => a + (t.duration || 0), 0);
  return `<div class="tint" id="tint" data-static="1" style="--c1:${m.c[0]};--c2:${m.c[1]};--c3:${m.c[0]};--c4:${m.c[1]}"><i></i><i></i><i></i><i></i></div><button class="btn" data-act="back" style="margin-bottom:20px">${icon('left')}Back</button>
    <div class="hero-music"><div class="art">${smartArt(key, 'big')}</div>
      <div><div class="eyebrow">Smart playlist</div><h1>${m.name}</h1><div class="muted">${esc(m.desc)} · ${tracks.length} songs · ${Math.round(total / 60)} min</div>
      ${tracks.length ? `<div class="btn-row" style="margin-top:18px"><button class="btn primary" data-act="play-detail">${icon('play')}Play</button><button class="btn" data-act="shuffle-detail">${icon('shuffle')}Shuffle</button><button class="btn" data-smart-save="${key}">${icon('plus')}Save as playlist</button>${tracks.length > 1 ? MusicSort.button('smart') : ''}</div>` : ''}</div></div>
    ${tracks.length ? trackTable(tracks) : `<div class="empty"><h3>Nothing here yet</h3><p>This list fills up as you listen.</p></div>`}`;
}
document.addEventListener('click', async (e) => {
  const p = e.target.closest('[data-smart-play]');
  if (p) { e.stopPropagation(); const l = smartTracks(p.dataset.smartPlay); if (l.length) playQueue(l, 0); return; }
  const sv = e.target.closest('[data-smart-save]');
  if (sv) {
    const k = sv.dataset.smartSave, name = await promptModal('Save as playlist', 'Playlist name', 'Save', `${SMART[k].name} · ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`);
    if (!name) return;
    S.playlists.push({ id: 'pl' + Date.now(), name, tracks: smartTracks(k).map(t => t.path) });
    await api.savePlaylists(S.playlists); toast('music', 'Playlist saved', name);
  }
}, true);
