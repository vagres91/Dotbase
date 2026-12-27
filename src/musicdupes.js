// ================= DotBase · Music duplicates =================
// The same song stored twice (another rip, an MP3 next to the FLAC, a single next to the
// album track, a badly typed artist). DotBase picks the best copy, warns, and asks before
// anything is removed. Removed files go to the Trash; favorites, playlists and play counts
// move over to the copy that stays.

const MusicDupes = (() => {
  const LOSSLESS = new Set(['.flac', '.wav', '.aiff', '.aif', '.ape', '.wv', '.alac', '.dsf', '.dff']);
  // Words in brackets or after a dash that do not make a different recording.
  const NOISE = /\b(official( music)? (video|audio)|official|lyrics?( video)?|visuali[sz]er|audio|hq|hd|4k|explicit|clean|dirty|remaster(ed)?( version)?( \d{4})?|\d{4} remaster(ed)?|album version|original mix|original version|single version|mono|stereo|bonus track|deluxe( edition)?)\b/g;
  let warnedFor = '';

  const fold = (s) => String(s || '').replace(/ı/g, 'i').replace(/İ/g, 'i').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const words = (s) => s.replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');

  function primaryArtist(a) {
    const f = words(fold(a).split(/\s*(?:,|;|\/|&|\+|\bfeat\.?|\bft\.?|\bfeaturing\b|\bx\b|\bvs\.?|\bwith\b)\s*/)[0] || '');
    return f === 'unknown artist' || f === 'various artists' ? '' : f;
  }

  function cleanTitle(t) {
    let s = fold(t.title || t.name);
    const a = fold(t.artist0 || t.artist);
    if (a && s.startsWith(a + ' - ')) s = s.slice(a.length + 3);             // "Artist - Song"
    s = s.replace(/^\s*(?:[a-d]?\d{1,3})\s*(?:[-._)]|\s-\s)\s*/, '');           // "01 - Song", "A2. Song"
    s = s.replace(/[([]\s*(?:feat|ft|featuring|with)\b[^)\]]*[)\]]/g, ' ')        // "(feat. X)"
         .replace(/\s(?:feat|ft|featuring)\.?\s.*$/, ' ')                         // " feat. X" to the end
         .replace(/\s*[([](\d{1,2}|copy)[)\]]\s*$/, ' ').replace(/\s+copy$/, ' ') // "(1)", " copy"
         .replace(NOISE, ' ');
    return words(s.replace(/[([]\s*[)\]]/g, ' ').replace(/\s-\s*$/, ' '));
  }

  function lev(a, b) {
    if (Math.abs(a.length - b.length) > 3) return 9;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[b.length];
  }
  function sameArtist(a, b) {
    if (!a || !b || a === b) return true;
    const x = a.replace(/^the /, ''), y = b.replace(/^the /, '');
    if (x === y || x.replace(/ /g, '') === y.replace(/ /g, '')) return true;
    return lev(x, y) <= Math.max(1, Math.floor(Math.min(x.length, y.length) / 6));
  }
  const sameLength = (a, b) => !(a.duration > 0 && b.duration > 0) || Math.abs(a.duration - b.duration) <= 3;

  // How the library mostly spells each artist: the copy with that spelling "has the artist right".
  function spellings(L) {
    const m = new Map();
    for (const t of L) {
      const k = primaryArtist(t.artist), raw = (t.artist || '').trim();
      if (!k || !raw) continue;
      const c = m.get(k) || new Map(); c.set(raw, (c.get(raw) || 0) + 1); m.set(k, c);
    }
    const best = new Map();
    for (const [k, c] of m) best.set(k, [...c].sort((a, b) => b[1] - a[1] || (/[A-Z]/.test(b[0]) - /[A-Z]/.test(a[0])))[0][0]);
    return best;
  }

  function info(t, spell) {
    const ext = (t.ext || '').toLowerCase();
    const kbps = t.duration > 0 && t.size ? Math.round(t.size * 8 / t.duration / 1000) : 0;
    const lossless = LOSSLESS.has(ext) || (ext === '.m4a' && kbps > 500);
    const tier = lossless ? 3 : kbps >= 256 ? 2 : kbps >= 160 ? 1 : 0;
    const album = (t.album || '').trim(), hasAlbum = !!album && fold(album) !== 'unknown album';
    const single = hasAlbum && (words(fold(album)) === cleanTitle(t) || /\b(single|ep)\b/i.test(album));
    const raw = (t.artist || '').trim(), artistOk = !!raw && spell.get(primaryArtist(raw)) === raw && raw !== raw.toLowerCase();
    const messy = /(\(\d{1,2}\)|\bcopy\b|official|lyrics?|video|www\.|\.com|youtube|_)/i.test((t.title || '') + ' ' + t.name);
    const score = tier * 100 + (hasAlbum ? 20 : 0) + (t.track ? 8 : 0) + (t.year ? 6 : 0) + (t.cover ? 6 : 0) + (artistOk ? 12 : 0) - (messy ? 20 : 0) + Math.min(kbps, 1500) / 100;
    const fmt = ext.replace('.', '').toUpperCase() || '?';
    const badges = [[lossless ? 'good' : tier >= 2 ? '' : 'bad', lossless ? `${fmt} · lossless` : `${fmt}${kbps ? ' · ' + kbps + ' kbps' : ''}`]];
    badges.push(hasAlbum ? ['good', single ? 'Single' : 'In album'] : ['bad', 'No album']);
    if (!raw) badges.push(['bad', 'No artist']); else if (!artistOk) badges.push(['bad', 'Artist spelled differently']);
    if (messy) badges.push(['bad', 'Messy name']);
    return { score, lossless, kbps, fmt, hasAlbum, single, artistOk, badges };
  }

  // Groups of the same song, best copy first.
  function find() {
    const L = S.lib.music || [], ignore = new Set(S.settings.musicDupeIgnore || []);
    const spell = spellings(L), buckets = new Map();
    for (const t of L) { const k = cleanTitle(t); if (k) (buckets.get(k) || buckets.set(k, []).get(k)).push(t); }
    const groups = [];
    for (const list of buckets.values()) {
      if (list.length < 2) continue;
      const parent = list.map((_, i) => i), root = (i) => parent[i] === i ? i : (parent[i] = root(parent[i]));
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++)
        if (sameLength(list[i], list[j]) && sameArtist(primaryArtist(list[i].artist), primaryArtist(list[j].artist))) parent[root(i)] = root(j);
      const by = new Map();
      list.forEach((t, i) => (by.get(root(i)) || by.set(root(i), []).get(root(i))).push(t));
      for (const g of by.values()) {
        if (g.length < 2) continue;
        const key = g.map(t => t.path).sort().join('\n');
        if (ignore.has(key)) continue;
        const rows = g.map(t => ({ t, i: info(t, spell) })).sort((a, b) => b.i.score - a.i.score || (b.t.mtime || 0) - (a.t.mtime || 0));
        groups.push({ key, rows });
      }
    }
    return groups.sort((a, b) => natural(a.rows[0].t.title || '', b.rows[0].t.title || ''));
  }

  function why(best, other) {
    if (best.i.lossless && !other.i.lossless) return `the ${best.i.fmt} is lossless`;
    if (best.i.kbps > other.i.kbps * 1.25 && !best.i.lossless) return 'it has better sound quality';
    if (best.i.hasAlbum && !other.i.hasAlbum) return best.i.single ? 'it is tagged as the single' : `it is in the album “${best.t.album}”`;
    if (best.i.artistOk && !other.i.artistOk) return 'the artist is spelled right';
    return 'its tags are more complete';
  }

  // Called after the library loads or changes: refresh the list and warn once about new ones.
  function check() {
    if (typeof IOS !== 'undefined' && IOS) return;
    S._mdupes = find();
    if (!S._mdupeSel || !S._mdupeKeep) reset();
    const sig = S._mdupes.map(g => g.key).join('|');
    if (S._mdupes.length && sig !== warnedFor) {
      const n = S._mdupes.reduce((a, g) => a + g.rows.length - 1, 0);
      toast('music', n === 1 ? 'A song is in your library twice' : `${n} songs are in your library twice`, 'Music → Duplicates shows them. Nothing is removed until you say so.');
    }
    warnedFor = sig;
  }
  function reset() {
    S._mdupeSel = new Set((S._mdupes || []).flatMap(g => g.rows.slice(1).map(r => r.t.path)));
  }
  const extra = () => (S._mdupes || []).reduce((a, g) => a + g.rows.length - 1, 0);

  function banner() {
    const n = extra(); if (!n) return '';
    return `<div class="mdupe-banner" data-tab="dupes"><div class="ic">${icon('copy')}</div><div><b>${n === 1 ? '1 song is' : n + ' songs are'} in your library twice</b><span>DotBase found the better copy of each. Have a look and remove the rest.</span></div><button class="btn primary">Review</button></div>`;
  }

  function render() {
    const trash = S.os === 'windows' ? 'Recycle Bin' : 'Trash';
    const head = (sub, btns = '') => `<div class="page-head"><div><div class="eyebrow">Library</div><h1>Duplicates</h1><div class="sub">${sub}</div></div><div class="btn-row">${btns}</div></div>`;
    if (!S._mdupes) check();
    const groups = S._mdupes || [];
    if (!groups.length) return head('Songs stored more than once', `<button class="btn" data-mdupe-scan>${icon('refresh')}Check again</button>`) +
      `<div class="empty"><div class="big">${icon('check')}</div><h3>No duplicates</h3><p>Every song is in your library once. When the same song shows up twice, DotBase tells you here.</p></div>`;
    const sel = S._mdupeSel, picked = groups.flatMap(g => g.rows).filter(r => sel.has(r.t.path));
    const size = picked.reduce((a, r) => a + (r.t.size || 0), 0);
    const html = groups.map(g => {
      const best = g.rows[0];
      return `<div class="mdupe-group"><div class="mdg-head"><div><b>${esc(best.t.title || best.t.name)}</b><span>${esc(best.t.artist || 'Unknown Artist')} · ${g.rows.length} copies · keeping the best one because ${esc(why(best, g.rows[1]))}</span></div>
        <button class="btn sm" data-mdupe-ignore="${esc(g.key)}" title="These are different songs">Not duplicates</button></div>
        ${g.rows.map((r, i) => { const t = r.t, rm = sel.has(t.path);
          return `<div class="mdg-row ${rm ? 'rm' : 'keep'}"><button class="mdg-play" data-mdupe-play="${esc(t.path)}" title="Play">${art(t, 'sm')}<span>${icon('play')}</span></button>
            <div class="mdg-meta"><b>${esc(t.title || t.name)}${i === 0 ? '<em>Best</em>' : ''}</b><span>${esc(t.artist || 'Unknown Artist')}${t.album ? ' · ' + esc(t.album) : ''}${t.year ? ' · ' + t.year : ''} · ${fmtSize(t.size || 0)}</span>
              <div class="mdg-badges">${r.i.badges.map(([c, l]) => `<i class="${c}">${esc(l)}</i>`).join('')}</div>
              <small title="${esc(t.path)}">${esc(t.path.split(/[\\/]/).slice(-3).join('/'))}</small></div>
            <button class="dg-tog" data-mdupe="${esc(t.path)}">${rm ? icon('trash') + 'Remove' : icon('check') + 'Keep'}</button></div>`; }).join('')}</div>`;
    }).join('');
    return head(`${groups.length} songs with more than one copy · ${sel.size} selected · ${fmtSize(size)} to free`,
      `<button class="btn" data-mdupe-scan>${icon('refresh')}Check again</button><button class="btn primary" data-mdupe-trash ${sel.size ? '' : 'disabled'}>${icon('trash')}Remove ${sel.size} (to ${trash})</button>`) +
      `<p class="mdupe-note">The best copy of each song stays: lossless before MP3, then the one in an album or tagged as a single, with the artist spelled right and the tidier tags. Tap Keep / Remove to change it. Removed songs go to the ${trash}, and their favorites, playlists and play counts move to the copy that stays.</p>` + html;
  }

  // Favorites, playlists and play counts of a removed copy go to the copy that stays.
  async function carryOver(map) {
    const st = S.settings, fav = (st.favorites || []).map(p => map.get(p) || p);
    const favorites = fav.filter((p, i) => fav.indexOf(p) === i);
    const ps = { ...(st.playStats || {}) };
    for (const [from, to] of map) {
      const a = ps[from]; if (!a) continue;
      const b = ps[to] || { n: 0, s: 0, m: {} }, m = { ...(b.m || {}) };
      for (const [k, v] of Object.entries(a.m || {})) m[k] = (m[k] || [0, 0]).map((x, i) => x + ((v || [])[i] || 0));
      ps[to] = { ...b, n: (b.n || 0) + (a.n || 0), s: (b.s || 0) + (a.s || 0), l: Math.max(b.l || 0, a.l || 0) || undefined, m };
      delete ps[from];
    }
    st.favorites = favorites; st.playStats = ps;
    await api.saveSettings({ favorites, playStats: ps });
    let touched = false;
    for (const p of S.playlists) {
      const next = []; for (const x of p.tracks) { const y = map.get(x) || x; if (!next.includes(y)) next.push(y); }
      if (next.length !== p.tracks.length || next.some((x, i) => x !== p.tracks[i])) { p.tracks = next; touched = true; }
    }
    if (touched) await api.savePlaylists(S.playlists);
  }

  async function removeSelected() {
    const trash = S.os === 'windows' ? 'Recycle Bin' : 'Trash';
    const paths = [...S._mdupeSel]; if (!paths.length) return;
    const map = new Map();
    for (const g of S._mdupes) { const keep = g.rows.find(r => !S._mdupeSel.has(r.t.path)); for (const r of g.rows) if (S._mdupeSel.has(r.t.path)) map.set(r.t.path, keep.t.path); }
    if (!(await api.confirm(`Remove ${paths.length} duplicate song${paths.length === 1 ? '' : 's'}? They go to the ${trash}, so you can still get them back.`))) return;
    try {
      const n = await api.trashFiles(paths);
      await carryOver(map);
      toast('music', 'Duplicates removed', `${n} song${n === 1 ? '' : 's'} moved to the ${trash}`);
      S.lib.music = await api.scan('music'); normalizeMusic();
      S._mdupes = null; S._mdupeSel = null; check(); window.render();
    } catch (err) { toast('music', 'Could not remove the songs', String(err)); }
  }

  const keepScroll = () => { const m = $('#main'), st = m.scrollTop; window.render(true); $('#main').scrollTop = st; };
  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-mdupe]');
    if (t) {
      const p = t.dataset.mdupe, g = S._mdupes.find(g => g.rows.some(r => r.t.path === p));
      if (S._mdupeSel.has(p)) S._mdupeSel.delete(p);
      else if (g.rows.filter(r => !S._mdupeSel.has(r.t.path)).length > 1) S._mdupeSel.add(p);
      else { toast('music', 'Keep at least one', 'One copy of every song always stays.'); return; }
      keepScroll(); return;
    }
    const pl = e.target.closest('[data-mdupe-play]');
    if (pl) { e.stopPropagation(); const tr = findTrack(pl.dataset.mdupePlay); if (tr) playQueue([tr], 0); return; }
    const ig = e.target.closest('[data-mdupe-ignore]');
    if (ig) {
      const list = [...(S.settings.musicDupeIgnore || []), ig.dataset.mdupeIgnore];
      S.settings.musicDupeIgnore = list; api.saveSettings({ musicDupeIgnore: list });
      S._mdupes = find(); warnedFor = S._mdupes.map(g => g.key).join('|');
      for (const p of ig.dataset.mdupeIgnore.split('\n')) S._mdupeSel.delete(p);
      keepScroll(); renderSidebar(); return;
    }
    if (e.target.closest('[data-mdupe-scan]')) { S._mdupes = find(); reset(); window.render(); return; }
    if (e.target.closest('[data-mdupe-trash]')) removeSelected();
  });

  return { check, render, banner, count: () => (S._mdupes ? S._mdupes.length || null : null), _test: { cleanTitle, primaryArtist, sameArtist } };
})();
