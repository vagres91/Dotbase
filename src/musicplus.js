// ================= DotBase · Music+ =================
// Akıllı listeler: dinleme istatistiklerinden ve kütüphaneden kendiliğinden dolan listeler.

const SMART = {
  mix: { name: 'Daily Mix', icon: 'sparkles', desc: 'Your favorite artists, a fresh mix every day', c: ['#ff5b37', '#e254a8'] },
  repeat: { name: 'On Repeat', icon: 'repeat', desc: 'What you play most this month', c: ['#ff8a4c', '#f2b01e'] },
  most: { name: 'All-time Top', icon: 'trophy', desc: 'Your most played songs ever', c: ['#8b4af0', '#5d67ee'] },
  recent: { name: 'Recently Added', icon: 'plus', desc: 'New in your library (last 30 days)', c: ['#19c0e6', '#2f93d6'] },
  forgotten: { name: 'Forgotten Favorites', icon: 'starAz', desc: 'Starred songs you haven’t played in a month', c: ['#22c58b', '#19c0e6'] },
  never: { name: 'Never Played', icon: 'disc', desc: 'Songs waiting for their first listen', c: ['#5d67ee', '#2f93d6'] }
};
function seeded(seed) { let s = seed % 2147483647 || 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
function smartTracks(key) {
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
