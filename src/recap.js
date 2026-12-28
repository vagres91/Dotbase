// ================= DotBase · Recap =================
// Play counts from every device added together, the Top page, monthly summaries and the
// year story. The phone's numbers arrive through /api/stats and are kept per phone in
// settings.remoteStats (replaced each time, so nothing is counted twice).

const RC = { cache: null, toasted: false, story: null };

function statsChanged() { RC.cache = null; }

/** This computer's counts (with its TVs) plus every phone's last copy, by song path. */
function playStatsAll() {
  if (RC.cache && RC.own === S.settings.playStats && RC.rem === S.settings.remoteStats) return RC.cache;
  RC.own = S.settings.playStats; RC.rem = S.settings.remoteStats;
  const out = {};
  const add = (p, e) => {
    if (!e) return;
    const c = out[p] || (out[p] = { n: 0, s: 0, m: {} });
    c.n += e.n || 0; c.s += e.s || 0;
    if (e.l && (!c.l || e.l > c.l)) c.l = e.l;
    for (const [k, v] of Object.entries(e.m || {})) { const m = c.m[k] || (c.m[k] = [0, 0]); m[0] += v[0] || 0; m[1] += v[1] || 0; }
  };
  for (const [p, e] of Object.entries(S.settings.playStats || {})) add(p, e);
  for (const d of Object.values(S.settings.remoteStats || {})) for (const [p, e] of Object.entries((d && d.stats) || {})) add(p, e);
  return (RC.cache = out);
}

const rcMonthKey = (d = new Date()) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
const rcLastMonth = () => { const d = new Date(); return rcMonthKey(new Date(d.getFullYear(), d.getMonth() - 1, 1)); };
const rcMonthName = (k, year) => { const [y, m] = k.split('-').map(Number); const n = new Date(y, m - 1, 1).toLocaleString('en', { month: 'long' }); return year ? `${n} ${y}` : n; };
const rcShort = (i) => new Date(2000, i, 1).toLocaleString('en', { month: 'short' });
const rcNum = (n) => Math.round(n).toLocaleString('en');

/** Plays and seconds of one song in a period: 'all', 'YYYY' or 'YYYY-MM'. */
function rcVal(e, per) {
  if (per === 'all') return [e.n || 0, e.s || 0];
  if (per.length === 7) { const m = e.m && e.m[per]; return m ? [m[0] || 0, m[1] || 0] : [0, 0]; }
  let n = 0, s = 0;
  for (const [k, v] of Object.entries(e.m || {})) if (k.startsWith(per + '-')) { n += v[0] || 0; s += v[1] || 0; }
  return [n, s];
}

/** Everything a Top page, a summary or the story shows, for a period. */
function recapSum(per) {
  const ps = playStatsAll(), byPath = new Map(S.lib.music.map(t => [t.path, t]));
  const songs = [], artists = new Map(), albums = new Map(); let plays = 0, secs = 0;
  const months = per.length === 4 ? Array.from({ length: 12 }, () => [0, 0]) : null;
  for (const [p, e] of Object.entries(ps)) {
    const t = byPath.get(p); if (!t) continue;
    if (months) for (let i = 0; i < 12; i++) { const m = e.m && e.m[per + '-' + String(i + 1).padStart(2, '0')]; if (m) { months[i][0] += m[0] || 0; months[i][1] += m[1] || 0; } }
    const [n, s] = rcVal(e, per);
    if (!n && s < 1) continue;
    songs.push({ t, n, s }); plays += n; secs += s;
    const an = t.artist || 'Unknown Artist', a = artists.get(an) || { name: an, n: 0, s: 0, t };
    a.n += n; a.s += s; if (!a.t.cover && t.cover) a.t = t; artists.set(an, a);
    if (t.album) {
      const k = t.album + '\u0001' + an, b = albums.get(k) || { name: t.album, artist: an, n: 0, s: 0, t };
      b.n += n; b.s += s; if (!b.t.cover && t.cover) b.t = t; albums.set(k, b);
    }
  }
  const ord = (x, y) => y.n - x.n || y.s - x.s;
  songs.sort(ord);
  return { songs, artists: [...artists.values()].filter(a => a.name !== 'Unknown Artist').sort(ord), albums: [...albums.values()].sort(ord), plays, secs, months, empty: !plays && secs < 60 };
}

/** Months and years that have something to show, newest first. A year shows once it is over, or from December 30. */
function recapAvailable() {
  const months = new Set(), cur = rcMonthKey();
  for (const e of Object.values(playStatsAll())) for (const [k, v] of Object.entries(e.m || {})) if ((v[0] || 0) > 0 || (v[1] || 0) >= 60) months.add(k);
  const now = new Date(), y = now.getFullYear(), open = now.getMonth() === 11 && now.getDate() >= 30;
  const years = [...new Set([...months].map(k => k.slice(0, 4)))].filter(k => +k < y || (open && +k === y));
  return { months: [...months].filter(k => k <= cur).sort().reverse(), years: years.sort().reverse() };
}

/** A summary that came out and wasn't opened yet: { kind: 'year'|'month', key }. */
function recapReady() {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth() + 1, d = now.getDate();
  const seen = S.settings.recapSeen || {};
  const yk = m === 12 && d >= 30 ? String(y) : m === 1 ? String(y - 1) : null;
  if (yk && seen.year !== yk && !recapSum(yk).empty) return { kind: 'year', key: yk };
  const lm = rcLastMonth();
  if (d <= 7 && seen.month !== lm && !recapSum(lm).empty) return { kind: 'month', key: lm };
  return null;
}

function openRecap(kind, key) {
  const seen = { ...(S.settings.recapSeen || {}) };
  if (key >= (seen[kind] || '')) { seen[kind] = key; S.settings.recapSeen = seen; api.saveSettings({ recapSeen: seen }); }
  if (kind === 'year') RecapStory.open(key); else RecapMonth.open(key);
  if (S.view === 'music' && !S.detail) { const st = $('#main').scrollTop; render(); $('#main').scrollTop = st; }
}

/** Home: "Your November summary is ready · Tap to view". */
function recapBanner() {
  const r = recapReady(); if (!r) return '';
  if (!RC.toasted) { RC.toasted = true; setTimeout(() => toast('music', r.kind === 'year' ? `Your ${r.key} in music is ready` : `Your ${rcMonthName(r.key)} summary is ready`, 'Open it from Music Home.'), 900); }
  const year = r.kind === 'year';
  return `<button class="rc-banner ${year ? 'year' : ''}" data-recap="${r.kind}:${r.key}"><span class="ic">${icon(year ? 'sparkles' : 'calendar')}</span>
    <span class="tx"><b>${year ? `Your ${r.key} in music is ready` : `Your ${rcMonthName(r.key)} summary is ready`}</b><small>Click to view</small></span><span class="go">${icon('right')}</span></button>`;
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-recap]'); if (!b) return;
  const [kind, key] = b.dataset.recap.split(':');
  openRecap(kind, key);
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-recap-list]'); if (!b) return;
  S.statsSub = b.dataset.recapList === 'back' ? null : 'summaries';
  render(); $('#main').scrollTop = 0;
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-rc-play]'); if (!b) return;
  const list = recapSum(b.dataset.rcPlay).songs.slice(0, 50).map(x => x.t);
  if (list.length) { playQueue(list, 0); RecapMonth.close(); RecapStory.close(); }
});

/** Numbers that count up from 0 once they're on screen. */
function rcCountUps(root, delayBase = 0) {
  $$('[data-count]', root).forEach(el => {
    const to = +el.dataset.count, dur = +(el.dataset.dur || 1600), delay = delayBase + +(el.dataset.delay || 0);
    el.textContent = '0';
    setTimeout(() => {
      const t0 = performance.now();
      const step = (t) => { const p = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - p, 3); el.textContent = rcNum(to * e); if (p < 1 && el.isConnected) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    }, delay);
  });
}

// ---------- Top page ----------
function musicStats() {
  if (S.statsSub === 'summaries') return recapListPage();
  const period = S.statsPeriod || 'month';
  const per = { month: rcMonthKey(), last: rcLastMonth(), year: String(new Date().getFullYear()), all: 'all' }[period] || rcMonthKey();
  const d = recapSum(per);
  const label = { month: 'Your ' + rcMonthName(rcMonthKey()), last: 'Your ' + rcMonthName(rcLastMonth()), year: 'Your ' + new Date().getFullYear(), all: 'All time' }[period];
  const seg = `<div class="seg">${[['month', 'This month'], ['last', 'Last month'], ['year', 'This year'], ['all', 'All time']].map(([k, l]) => `<button data-stat-period="${k}" class="${period === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const head = `<div class="page-head"><div><div class="eyebrow">Library</div><h1>Top</h1><div class="sub">Computer, TV and phone together · ${label}</div></div>${seg}</div>`;
  const list = `<button class="rc-listbtn" data-recap-list="open"><span class="ic">${icon('calendar')}</span><span class="tx"><b>Monthly & yearly summaries</b><small>Every month you listened, and each year's story</small></span><span class="go">${icon('right')}</span></button>`;
  if (d.empty) return head + list + emptyState('music', 'Nothing here yet', 'Play some music — songs count after about 30 seconds of listening.');
  S._lastList = d.songs.slice(0, 25).map(x => x.t);
  setTimeout(() => rcCountUps($('#main')), 30);
  const hero = `<div class="rc-hero"><div class="eyebrow">${esc(label)}</div><div class="big"><span data-count="${Math.round(d.secs / 60)}">0</span><small>minutes</small></div>
    <p>${rcNum(d.plays)} plays · ${rcNum(d.songs.length)} songs · ${rcNum(d.artists.length)} artists · about ${fmtMins(d.secs / Math.max(1, per === 'all' ? 365 : per.length === 4 ? 365 : 30))} a day</p></div>`;
  const one = (kind, x, round, sub, detail) => x ? `<div class="rc-one" ${detail || ''}><div class="art ${round ? 'round' : ''}">${art(x.t)}</div><div><div class="k">${kind}</div><b>${esc(x.name || x.t.title || x.t.name)}</b><span>${sub}</span></div></div>` : '';
  const a = d.artists[0], s = d.songs[0], al = d.albums[0];
  const ones = `<div class="rc-ones">${one('Top artist', a, true, a ? `${rcNum(a.n)} plays · ${fmtMins(a.s)}` : '', a ? `data-detail="artist" data-key="${esc(a.name)}"` : '')}
    ${s ? one('Top song', { ...s, name: s.t.title || s.t.name }, false, `${esc(s.t.artist || 'Unknown Artist')} · ${rcNum(s.n)} plays`) : ''}
    ${one('Top album', al, false, al ? `${esc(al.artist)} · ${rcNum(al.n)} plays` : '', al ? `data-detail="album" data-key="${esc(al.name)}"` : '')}</div>`;
  const rows = d.songs.slice(0, 25).map((x, i) => `<tr class="row" data-track="${i}" data-path="${esc(x.t.path)}">
      <td class="n">${i + 1}</td><td class="cv"><div class="c">${art(x.t)}</div></td>
      <td class="t">${esc(x.t.title || x.t.name)}</td><td class="muted">${esc(x.t.artist || 'Unknown Artist')}</td>
      <td class="fv">${favBtn(x.t.path)}</td><td class="dur plays">${x.n} ${x.n === 1 ? 'play' : 'plays'}</td><td class="more"><button data-menu="${i}">${icon('more')}</button></td></tr>`).join('');
  const cards = (arr, kind, round) => arr.slice(0, 8).map((x, i) => `<div class="card ${round ? 'round' : ''}" data-detail="${kind}" data-key="${esc(x.name)}"><div class="art">${art(x.t)}<span class="rc-rank">${i + 1}</span></div><h4>${esc(x.name)}</h4><p>${rcNum(x.n)} plays</p></div>`).join('');
  return head + list + hero + ones +
    `<div class="section-title">Top songs</div><table class="tracks"><thead><tr><th class="n">#</th><th class="cv"></th><th>Title</th><th>Artist</th><th class="fv"></th><th class="dur">Plays</th><th class="more"></th></tr></thead><tbody>${rows}</tbody></table>` +
    (d.artists.length ? `<div class="section-title" style="margin-top:28px">Top artists</div><div class="cards">${cards(d.artists, 'artist', true)}</div>` : '') +
    (d.albums.length ? `<div class="section-title" style="margin-top:28px">Top albums</div><div class="cards">${cards(d.albums, 'album', false)}</div>` : '');
}

function recapListPage() {
  const av = recapAvailable();
  const head = `<button class="btn" data-recap-list="back" style="margin-bottom:20px">${icon('left')}Back</button>
    <div class="page-head"><div><div class="eyebrow">Library</div><h1>Summaries</h1><div class="sub">A new one every month. Your year story comes on December 30.</div></div></div>`;
  if (!av.months.length) return head + `<div class="empty"><h3>No summaries yet</h3><p>Listen to some music. Your first summary comes at the start of next month.</p></div>`;
  const years = av.years.map(y => { const d = recapSum(y);
    return `<button class="rc-year" data-recap="year:${y}"><span class="y">${y}</span><span class="tx"><b>Your year in music</b><small>${rcNum(d.secs / 60)} minutes · ${esc((d.artists[0] || {}).name || '')}</small></span><span class="go">${icon('play')}</span></button>`; }).join('');
  const byYear = {};
  for (const k of av.months) (byYear[k.slice(0, 4)] = byYear[k.slice(0, 4)] || []).push(k);
  const hues = ['#ff5b37', '#8b4af0', '#2f93d6', '#22c58b', '#e254a8', '#f2b01e', '#19c0e6', '#5d67ee'];
  const months = Object.keys(byYear).sort().reverse().map(y => `<div class="section-title">${y}</div><div class="rc-months">${byYear[y].map(k => {
    const d = recapSum(k), a = d.artists[0], c = hues[(+k.slice(5)) % hues.length];
    return `<button class="rc-month" style="--c:${c}" data-recap="month:${k}"><b>${rcMonthName(k)}</b><span>${rcNum(d.secs / 60)} min</span>
      <div class="who">${a ? `<div class="art round">${art(a.t)}</div><small>${esc(a.name)}</small>` : ''}</div></button>`; }).join('')}</div>`).join('');
  return head + years + months;
}

// ---------- Monthly summary ----------
const RecapMonth = (() => {
  let el = null;
  function close() { if (!el) return; const e = el; el = null; e.classList.add('out'); setTimeout(() => e.remove(), 300); document.removeEventListener('keydown', onKey, true); }
  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }
  function open(key) {
    close();
    const d = recapSum(key), a = d.artists[0], s = d.songs[0], al = d.albums[0];
    el = document.createElement('div'); el.className = 'rc-overlay';
    const spot = (k, x, round, sub, i) => x ? `<div class="rc-card rc-in" style="--d:${i}"><div class="rc-spot"><div class="art ${round ? 'round' : ''}">${art(x.t)}</div><div><div class="k">${k}</div><h3>${esc(x.name)}</h3><p>${sub}</p></div></div></div>` : '';
    el.innerHTML = `<div class="rc-aurora"><i></i><i></i><i></i><i></i></div><button class="rc-close" title="Close">${icon('close')}</button>
      <div class="rc-scroll"><div class="rc-month-page">
        <div class="rc-in" style="--d:0"><div class="k">Monthly summary</div><h1>Your ${rcMonthName(key, true)}</h1></div>
        ${d.empty ? '<p class="rc-in" style="--d:1">No listening this month.</p>' : `
        <div class="rc-card rc-in" style="--d:1"><div class="k">You listened for</div><div class="rc-big"><span data-count="${Math.round(d.secs / 60)}" data-dur="2000" data-delay="300">0</span><small>min</small></div>
          <p>${rcNum(d.plays)} plays · ${rcNum(d.songs.length)} different songs · about ${Math.max(1, Math.round(d.secs / 60 / 30))} min a day</p></div>
        ${spot('Artist of the month', a, true, a ? `${Math.round(a.s / Math.max(d.secs, 1) * 100)}% of your listening · ${rcNum(a.n)} plays` : '', 2)}
        ${spot('Song of the month', s && { ...s, name: s.t.title || s.t.name }, false, s ? `${esc(s.t.artist || '')} · ${rcNum(s.n)} times · ${fmtMins(s.s)}` : '', 3)}
        ${spot('Album of the month', al, false, al ? `${esc(al.artist)} · ${rcNum(al.n)} plays` : '', 4)}
        <div class="rc-card rc-in" style="--d:5"><div class="k">Top 5</div>${d.songs.slice(0, 5).map((x, i) => `<div class="rc-row"><span class="n">${i + 1}</span><div class="art">${art(x.t)}</div><div><b>${esc(x.t.title || x.t.name)}</b><small>${esc(x.t.artist || '')}</small></div><em>${x.n} plays</em></div>`).join('')}</div>
        <button class="rc-playbtn rc-in" style="--d:6" data-rc-play="${key}">${icon('play')}Play your top songs</button>`}
      </div></div>`;
    document.body.appendChild(el);
    el.querySelector('.rc-close').onclick = close;
    document.addEventListener('keydown', onKey, true);
    rcCountUps(el);
  }
  return { open, close };
})();

// ---------- Year story ----------
const RecapStory = (() => {
  const SECS = 7000;
  const PAL = [['#ff5b37', '#e254a8', '#8b4af0', '#ffb347'], ['#5d67ee', '#19c0e6', '#8b4af0', '#2f93d6'], ['#22c58b', '#19c0e6', '#5d67ee', '#22c58b'],
    ['#e254a8', '#ff5b37', '#8b4af0', '#ff3d5a'], ['#ff8a3d', '#f2b01e', '#ff5b37', '#e254a8'], ['#8b4af0', '#5d67ee', '#e254a8', '#19c0e6'],
    ['#19c0e6', '#2f93d6', '#22c58b', '#5d67ee'], ['#ff3d5a', '#8b4af0', '#ffb347', '#e254a8'], ['#ff5b37', '#8b4af0', '#19c0e6', '#ffb347']];
  let st = null;

  function data(year) {
    const d = recapSum(year), now = new Date();
    const days = +year === now.getFullYear() ? Math.max(1, Math.ceil((now - new Date(now.getFullYear(), 0, 1)) / 864e5)) : 365;
    const hours = d.secs / 3600, share = Math.round(((d.artists[0] || {}).s || 0) / Math.max(d.secs, 1) * 100);
    let busiest = -1, bm = 0; (d.months || []).forEach((m, i) => { if (m[1] > bm) { bm = m[1]; busiest = i; } });
    const top = d.songs[0];
    let persona;
    if (share >= 25 && d.artists[0]) persona = ['The Loyal Fan', 'heart', `A quarter of your year went to ${d.artists[0].name}. That's real love.`];
    else if (top && top.n >= 40) persona = ['On Repeat', 'repeat', 'When you love a song, you really love it. Again. And again.'];
    else if (d.artists.length >= 40) persona = ['The Explorer', 'compass', `${d.artists.length} artists. You never stay in one place for long.`];
    else persona = ['The Mood Mixer', 'sliders', 'A bit of everything, picked for the moment. Never boring.'];
    return { year, d, days, hours, share, busiest, persona, perDay: Math.round(d.secs / 60 / days), every: top ? Math.max(1, Math.round(days / top.n)) : 0 };
  }

  const L = (html, delay, cls = '') => `<div class="sl ${cls}" style="--d:${delay}s">${html}</div>`;

  function pages(x) {
    const d = x.d, a = d.artists[0], al = d.albums[0], top = d.songs[0];
    const P = [];
    P.push(`<canvas class="rs-confetti"></canvas><div class="rs-center">
      <div class="rs-year">${x.year.split('').map((c, i) => `<span style="--i:${i}">${c}</span>`).join('')}</div>
      ${L('<h2>Your year in music</h2>', 0.9)}${L('<p>Computer, TV and phone together.<br>Let\'s see what you\'ve been up to.</p>', 1.3)}${L('<small class="hint">Click or press → to continue</small>', 2.2)}</div>`);
    P.push(`<div class="rs-left">${L('<h3>This year you listened for</h3>', 0.1)}
      <div class="rs-huge"><span data-count="${Math.round(d.secs / 60)}" data-dur="2400" data-delay="500">0</span></div>${L('<h2>minutes</h2>', 0.6)}
      ${L(`<p class="lg">${x.hours >= 48 ? `That's ${rcNum(x.hours)} hours. ${(x.hours / 24).toFixed(1)} full days of nothing but music.` : `That's ${x.hours.toFixed(1)} hours of music.`}</p>`, 2.9)}
      ${x.hours >= 11 ? L(`<p>${icon('plane')} Enough to fly Istanbul to New York ${Math.floor(x.hours / 11)} ${Math.floor(x.hours / 11) === 1 ? 'time' : 'times'}, with music the whole way.</p>`, 3.6) : ''}
      ${L(`<p>About ${x.perDay} minutes every single day.</p>`, 4.2)}</div>`);
    P.push(`<div class="rs-left">${L('<h3>You pressed play</h3>', 0.1)}
      ${[[d.plays, 'times', 0.4], [d.songs.length, 'different songs', 1.4], [d.artists.length, 'artists', 2.4]].map(([v, l, t]) => L(`<div class="rs-stat"><span data-count="${v}" data-dur="1400" data-delay="${t * 1000}">0</span><em>${l}</em></div>`, t)).join('')}
      ${d.songs.length ? L(`<p>Each song you played, you came back to about ${Math.max(1, Math.round(d.plays / d.songs.length))} times.</p>`, 3.6) : ''}</div>`);
    P.push(`<div class="rs-center">${L('<h3>Your #1 artist</h3>', 0.1)}
      <div class="rs-artist"><i></i><i></i><i></i><div class="art round">${a ? art(a.t) : ''}</div></div>
      ${L(`<h1>${esc(a ? a.name : '')}</h1>`, 0.9)}${L(`<p class="lg">${a ? `${rcNum(a.n)} plays · ${fmtMins(a.s)}` : ''}</p>`, 1.5)}
      ${L(`<p>${x.share}% of everything you heard this year.</p>`, 2.3)}
      ${d.artists.length > 1 ? L(`<p class="dim">Then came ${d.artists.slice(1, 4).map(z => esc(z.name)).join(', ')}.</p>`, 3.1) : ''}</div>`);
    P.push(`<div class="rs-left">${L('<h1>Your top songs</h1>', 0.1)}
      ${d.songs.slice(0, 5).map((s, i) => `<div class="rs-song ${i ? '' : 'first'}" style="--d:${0.5 + i * 0.35}s"><span class="n">${i + 1}</span><div class="art">${art(s.t)}</div><div><b>${esc(s.t.title || s.t.name)}</b><small>${esc(s.t.artist || '')} · ${s.n} plays</small></div></div>`).join('')}
      ${top ? L(`<p class="lg">${x.every <= 1 ? `You played “${esc(top.t.title || top.t.name)}” ${top.n} times. More than once a day!` : `You played “${esc(top.t.title || top.t.name)}” ${top.n} times. About once every ${x.every} days.`}</p>`, 2.6) : ''}</div>`);
    P.push(`<div class="rs-center">${L('<h3>The album you couldn\'t put down</h3>', 0.1)}
      <div class="rs-album"><div class="vinyl"></div><div class="art">${al ? art(al.t) : ''}</div></div>
      ${L(`<h1>${esc(al ? al.name : '')}</h1>`, 1.2)}${L(`<p class="lg">${esc(al ? al.artist : '')}</p>`, 1.6)}${L(`<p>${al ? `${rcNum(al.n)} plays · ${fmtMins(al.s)}` : ''}</p>`, 2.2)}</div>`);
    const mx = Math.max(1, ...(d.months || []).map(m => m[1]));
    P.push(`<div class="rs-left">${L('<h1>Your year, month by month</h1>', 0.1)}
      <div class="rs-bars">${(d.months || []).map((m, i) => `<div><i class="${i === x.busiest ? 'top' : ''}" style="--h:${Math.max(2, m[1] / mx * 100)}%;--d:${0.4 + i * 0.08}s"></i><small>${rcShort(i)[0]}</small></div>`).join('')}</div>
      ${x.busiest >= 0 ? L(`<p class="lg">${new Date(2000, x.busiest, 1).toLocaleString('en', { month: 'long' })} was your biggest month: ${fmtMins(d.months[x.busiest][1])} of music.</p>`, 1.8) : ''}</div>`);
    P.push(`<div class="rs-center">${L('<h3>Your listening type is</h3>', 0.1)}
      <div class="rs-persona"><i></i><div class="ic">${icon(x.persona[1])}</div></div>
      ${L(`<h1>${x.persona[0]}</h1>`, 0.9)}${L(`<p class="lg">${esc(x.persona[2])}</p>`, 1.5)}</div>`);
    P.push(`<div class="rs-center">${L(`<div class="rs-final"><div class="k">${x.year} Wrapped</div>
        <div class="top"><div class="art">${a ? art(a.t) : ''}</div><div><div class="k">Minutes</div><b>${rcNum(d.secs / 60)}</b><div class="k">Plays</div><b>${rcNum(d.plays)}</b><div class="k">Type</div><b>${x.persona[0]}</b></div></div>
        <div class="cols"><div><div class="k">Top artists</div>${d.artists.slice(0, 5).map((z, i) => `<p>${i + 1}. ${esc(z.name)}</p>`).join('')}</div>
        <div><div class="k">Top songs</div>${d.songs.slice(0, 5).map((z, i) => `<p>${i + 1}. ${esc(z.t.title || z.t.name)}</p>`).join('')}</div></div></div>`, 0.1)}
      ${L(`<button class="rc-playbtn" data-rc-play="${x.year}">${icon('play')}Play your top songs of ${x.year}</button>`, 0.7)}
      ${L(`<h2>See you in ${+x.year + 1}.</h2>`, 1.1)}</div>`);
    return P;
  }

  function confetti(cv) {
    const ctx = cv.getContext('2d'), cols = ['#ff5b37', '#ffb347', '#e254a8', '#5d67ee', '#19c0e6', '#fff'];
    const W = cv.width = cv.offsetWidth * devicePixelRatio, H = cv.height = cv.offsetHeight * devicePixelRatio;
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const ps = Array.from({ length: 90 }, (_, i) => ({ a: rnd() * Math.PI * 2, v: (200 + rnd() * 500) * devicePixelRatio, x0: rnd() * W, sp: (40 + rnd() * 80) * devicePixelRatio, w: (4 + rnd() * 6) * devicePixelRatio, h: (6 + rnd() * 8) * devicePixelRatio, r: rnd() * 300, c: cols[i % cols.length], ph: rnd() * 6 }));
    const t0 = performance.now();
    const frame = (now) => {
      if (!cv.isConnected) return;
      const t = (now - t0) / 1000; ctx.clearRect(0, 0, W, H);
      for (const p of ps) {
        let x, y, al;
        if (t < 2.2) { x = W / 2 + Math.cos(p.a) * p.v * t; y = H * 0.42 + Math.sin(p.a) * p.v * t + 300 * devicePixelRatio * t * t; al = 1 - t / 2.2; }
        else { const tt = t - 2.2; x = p.x0 + Math.sin(tt + p.ph) * 18; y = ((p.ph * H / 6) + tt * p.sp) % (H + 40) - 20; al = Math.min(1, tt / 1.2) * 0.7; }
        ctx.save(); ctx.globalAlpha = al; ctx.translate(x, y); ctx.rotate((t * p.r + p.ph * 50) * Math.PI / 180); ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore();
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  function show(i) {
    if (!st) return;
    st.page = Math.max(0, Math.min(st.pages.length - 1, i));
    st.t0 = performance.now(); st.paused = false;
    const pal = PAL[st.page % PAL.length];
    st.el.style.setProperty('--a1', pal[0]); st.el.style.setProperty('--a2', pal[1]); st.el.style.setProperty('--a3', pal[2]); st.el.style.setProperty('--a4', pal[3]);
    const box = st.el.querySelector('.rs-page');
    box.classList.remove('in'); void box.offsetWidth;
    box.innerHTML = st.pages[st.page]; box.classList.add('in');
    rcCountUps(box);
    const cv = box.querySelector('.rs-confetti'); if (cv) confetti(cv);
    st.el.classList.toggle('last', st.page === st.pages.length - 1);   // the last page has its own buttons
  }

  function tick() {
    if (!st) return;
    const bars = st.el.querySelectorAll('.rs-bar i');
    if (!st.paused) {
      const p = Math.min(1, (performance.now() - st.t0) / SECS);
      if (bars[st.page]) bars[st.page].style.width = p * 100 + '%';
      bars.forEach((b, k) => { if (k < st.page) b.style.width = '100%'; else if (k > st.page) b.style.width = '0%'; });
      if (p >= 1 && st.page < st.pages.length - 1) show(st.page + 1);
    } else st.t0 += 16;
    st.raf = requestAnimationFrame(tick);
  }

  function onKey(e) {
    if (!st) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight' || e.key === ' ') show(st.page + 1);
    else if (e.key === 'ArrowLeft') show(st.page - 1);
    else return;
    e.preventDefault(); e.stopPropagation();
  }

  function open(year) {
    close();
    const x = data(year);
    const P = x.d.empty ? [`<div class="rs-center"><div class="rs-year">${x.year}</div><h2>Not much music this year yet.</h2><p>Listen a bit and come back.</p></div>`] : pages(x);
    const el = document.createElement('div'); el.className = 'rc-overlay rs';
    el.innerHTML = `<div class="rc-aurora"><i></i><i></i><i></i><i></i></div>
      <div class="rs-top"><div class="rs-bars-top">${P.map(() => '<div class="rs-bar"><i></i></div>').join('')}</div>
        <div class="rs-head"><span>DotBase Music · ${x.year} Wrapped</span><button class="rc-close" title="Close">${icon('close')}</button></div></div>
      <div class="rs-stage"><div class="rs-page"></div><div class="rs-tap l"></div><div class="rs-tap r"></div></div>`;
    document.body.appendChild(el);
    st = { el, pages: P, page: 0, t0: 0, paused: false, raf: 0 };
    el.querySelector('.rc-close').onclick = close;
    el.querySelector('.rs-tap.l').onclick = () => show(st.page - 1);
    el.querySelector('.rs-tap.r').onclick = () => show(st.page + 1);
    const stage = el.querySelector('.rs-stage');
    stage.onmousedown = () => { if (st) st.holdT = setTimeout(() => { if (st) st.paused = true; }, 250); };
    stage.onmouseup = stage.onmouseleave = () => { if (st) { clearTimeout(st.holdT); st.paused = false; } };
    document.addEventListener('keydown', onKey, true);
    show(0);
    st.raf = requestAnimationFrame(tick);
  }

  function close() {
    if (!st) return;
    const e = st.el; cancelAnimationFrame(st.raf); st = null;
    document.removeEventListener('keydown', onKey, true);
    e.classList.add('out'); setTimeout(() => e.remove(), 300);
  }
  return { open, close };
})();
