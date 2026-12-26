// ================= DotBase · TV+ =================
// Altyazı (.srt / .vtt / .ass + MKV içindekiler), "Sıradaki bölüm" sayacı ve TMDB afiş/özet bilgisi.

// ---------- Altyazı ----------
const LANGS = { tr: 'Türkçe', tur: 'Türkçe', en: 'English', eng: 'English', de: 'Deutsch', ger: 'Deutsch', deu: 'Deutsch', fr: 'Français', fre: 'Français', fra: 'Français',
  es: 'Español', spa: 'Español', it: 'Italiano', ita: 'Italiano', ru: 'Русский', rus: 'Русский', ar: 'العربية', ara: 'العربية', ja: '日本語', jpn: '日本語', ko: '한국어', kor: '한국어',
  pt: 'Português', por: 'Português', nl: 'Nederlands', dut: 'Nederlands', pl: 'Polski', pol: 'Polski', kk: 'Қазақша', kaz: 'Қазақша', mn: 'Монгол', mon: 'Монгол', az: 'Azərbaycan', aze: 'Azərbaycan' };
const langName = (c) => LANGS[String(c || '').toLowerCase()] || '';
const langBase = (c) => ({ tur: 'tr', eng: 'en', ger: 'de', deu: 'de', fre: 'fr', fra: 'fr', spa: 'es', ita: 'it', rus: 'ru', ara: 'ar', jpn: 'ja', kor: 'ko', por: 'pt', dut: 'nl', pol: 'pl', kaz: 'kk', mon: 'mn', aze: 'az' }[String(c || '').toLowerCase()] || String(c || '').toLowerCase());

// Türkçe altyazılar çoğu zaman Windows-1254 kodlamasında gelir; UTF-8 değilse ona düş.
function decodeSubs(buf) {
  const b = new Uint8Array(buf);
  if (b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf);
  if (b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder('utf-16be').decode(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1254').decode(buf); }
}
function srtToVtt(text) {
  const body = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
    .replace(/(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3})/g, (m, a, ams, b, bms) => `${a.padStart(8, '0')}.${ams.padEnd(3, '0')} --> ${b.padStart(8, '0')}.${bms.padEnd(3, '0')}`)
    .replace(/\{\\[^}]*\}/g, '');
  return /^WEBVTT/.test(body) ? body : 'WEBVTT\n\n' + body;
}
function assToVtt(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  let fmt = null, inEvents = false; const out = ['WEBVTT', ''];
  const t = (s) => { const m = s.trim().match(/(\d+):(\d{2}):(\d{2})[.:](\d{1,2})/); if (!m) return null; return `${m[1].padStart(2, '0')}:${m[2]}:${m[3]}.${m[4].padEnd(2, '0')}0`; };
  for (const l of lines) {
    if (/^\[events\]/i.test(l)) { inEvents = true; continue; }
    if (/^\[/.test(l)) { inEvents = false; continue; }
    if (!inEvents) continue;
    if (/^format:/i.test(l)) { fmt = l.slice(7).split(',').map(x => x.trim().toLowerCase()); continue; }
    if (!/^dialogue:/i.test(l) || !fmt) continue;
    const parts = l.slice(9).split(','); const n = fmt.length;
    const row = parts.slice(0, n - 1).concat(parts.slice(n - 1).join(','));
    const get = (k) => row[fmt.indexOf(k)] || '';
    const a = t(get('start')), b = t(get('end')); if (!a || !b) continue;
    const txt = get('text').replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\h/g, ' ').trim();
    if (txt) out.push(`${a} --> ${b}`, txt, '');
  }
  return out.join('\n');
}
function toVtt(text, format) { return format === 'vtt' ? (/^﻿?WEBVTT/.test(text) ? text : 'WEBVTT\n\n' + text) : (format === 'ass' || format === 'ssa') ? assToVtt(text) : srtToVtt(text); }

function cueStyle() {
  let el = document.getElementById('cueStyle');
  if (!el) { el = document.createElement('style'); el.id = 'cueStyle'; document.head.appendChild(el); }
  const k = +S.settings.subSize || 1;
  el.textContent = `video::cue { font-size: ${Math.round(k * 100)}%; background: rgba(0,0,0,${S.settings.subBg === false ? 0 : .55}); color: #fff; text-shadow: 0 1px 3px #000, 0 0 2px #000; font-family: 'DM Sans', system-ui, sans-serif; }`;
}

async function subsInit(v, item, ov) {
  const btn = $('[data-cc]', ov); if (!btn) return () => { };
  cueStyle();
  const st = { opts: [], cur: -1, offset: 0, blob: null, track: null };
  let found = { files: [], embedded: [] };
  try { if (api.subtitlesList) found = await api.subtitlesList(item.path); } catch (_) { }
  if (!v.isConnected) return () => { };
  st.opts = [
    ...found.files.map(f => ({ kind: 'file', label: langName(f.lang) || f.label, lang: langBase(f.lang), f })),
    ...found.embedded.map(e => ({ kind: 'emb', label: `${langName(e.lang) || e.title || 'Track ' + (e.stream + 1)}${e.title && langName(e.lang) ? ' · ' + e.title : ''}`, lang: langBase(e.lang), e, built: true }))
  ];
  const paintBtn = () => { btn.classList.toggle('on', st.cur >= 0); btn.title = st.cur >= 0 ? `Subtitles: ${st.opts[st.cur].label}` : st.opts.length ? 'Subtitles' : 'Subtitles — add a file'; };

  const apply = () => {
    const tt = st.track && st.track.track; if (!tt || !tt.cues) return;
    for (const c of tt.cues) { if (c._s === undefined) { c._s = c.startTime; c._e = c.endTime; } c.startTime = Math.max(0, c._s + st.offset); c.endTime = Math.max(0, c._e + st.offset); }
  };
  const clear = () => { $$('track', v).forEach(t => t.remove()); if (st.blob) URL.revokeObjectURL(st.blob); st.blob = null; st.track = null; };
  const showText = (vtt, label, lang) => {
    clear();
    st.blob = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
    const tr = document.createElement('track'); tr.kind = 'subtitles'; tr.label = label; tr.srclang = lang || 'und'; tr.src = st.blob; tr.default = true;
    tr.addEventListener('load', () => { tr.track.mode = 'showing'; apply(); });
    v.appendChild(tr); st.track = tr;
    setTimeout(() => { if (tr.track) tr.track.mode = 'showing'; }, 50);
  };
  const load = async (i, quiet) => {
    st.cur = i; paintBtn();
    if (i < 0) { clear(); return; }
    const o = st.opts[i];
    try {
      if (o.text) return showText(o.text, o.label, o.lang);
      if (o.kind === 'file') {
        const r = await fetch(url(o.f.path)); const vtt = toVtt(decodeSubs(await r.arrayBuffer()), o.f.format);
        o.text = vtt; showText(vtt, o.label, o.lang);
      } else {
        toast('tv', 'Subtitles', 'Reading the built-in subtitles…');
        const f = await api.subtitleExtract(item.path, item.mtime, o.e.stream);
        if (!f) { toast('tv', 'Subtitles', 'Could not read this track (needs ffmpeg).'); st.cur = -1; paintBtn(); return; }
        const r = await fetch(url(f)); o.text = decodeSubs(await r.arrayBuffer()); showText(o.text, o.label, o.lang);
      }
    } catch (e) { if (!quiet) toast('tv', 'Subtitles', 'Could not load this subtitle file.'); st.cur = -1; paintBtn(); }
  };
  const addFile = () => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.srt,.vtt,.ass,.ssa';
    inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      const ext = (f.name.split('.').pop() || 'srt').toLowerCase();
      st.opts.push({ kind: 'local', label: f.name.replace(/\.[^.]+$/, ''), lang: '', text: toVtt(decodeSubs(await f.arrayBuffer()), ext) });
      load(st.opts.length - 1);
    };
    inp.click();
  };
  const menu = () => {
    closeMenu();
    const m = document.createElement('div'); m.className = 'menu cc-menu';
    const size = +S.settings.subSize || 1;
    m.innerHTML = `<div class="lbl">Subtitles</div><button data-s="-1" class="${st.cur < 0 ? 'sel' : ''}">${icon(st.cur < 0 ? 'check' : 'x')}Off</button>
      ${st.opts.map((o, i) => `<button data-s="${i}" class="${st.cur === i ? 'sel' : ''}">${icon(st.cur === i ? 'check' : 'captions')}${esc(o.label)}${o.built ? '<em>built-in</em>' : ''}</button>`).join('')}
      <button data-add>${icon('plus')}Add subtitle file…</button><hr>
      <div class="cc-row"><span>Delay</span><button data-off="-0.5">−</button><b>${st.offset > 0 ? '+' : ''}${st.offset.toFixed(1)} s</b><button data-off="0.5">+</button></div>
      <div class="cc-row"><span>Size</span><button data-size="-0.1">A−</button><b>${Math.round(size * 100)}%</b><button data-size="0.1">A+</button></div>`;
    document.body.appendChild(m);
    const r = btn.getBoundingClientRect();
    m.style.top = (r.bottom + 6) + 'px'; m.style.left = Math.max(10, r.right - m.offsetWidth) + 'px';
    m.onclick = (e) => {
      e.stopPropagation();
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.s !== undefined) { const i = +b.dataset.s; load(i); if (i >= 0 && st.opts[i].lang) api.saveSettings({ subLang: st.opts[i].lang }); if (i < 0) api.saveSettings({ subLang: '' }); S.settings.subLang = i >= 0 ? st.opts[i].lang : ''; closeMenu(); return; }
      if (b.dataset.add !== undefined) { closeMenu(); addFile(); return; }
      if (b.dataset.off) { st.offset = Math.round((st.offset + +b.dataset.off) * 10) / 10; apply(); }
      if (b.dataset.size) { S.settings.subSize = Math.min(2, Math.max(0.6, Math.round((size + +b.dataset.size) * 10) / 10)); api.saveSettings({ subSize: S.settings.subSize }); cueStyle(); }
      menu();
    };
    setTimeout(() => document.addEventListener('click', closeMenu, { once: true }), 0);
  };
  btn.onclick = (e) => { e.stopPropagation(); menu(); };
  // Tercih edilen dil (son seçilen) varsa kendiliğinden aç; ilk kez: Türkçe varsa o.
  const pref = S.settings.subLang === undefined ? 'tr' : S.settings.subLang;
  const auto = pref ? st.opts.findIndex(o => o.lang === pref && !o.built) : -1;
  const autoBuilt = pref && auto < 0 ? st.opts.findIndex(o => o.lang === pref) : -1;
  if (auto >= 0) load(auto, true); else if (autoBuilt >= 0) load(autoBuilt, true); else paintBtn();
  return clear;
}

// ---------- Sıradaki bölüm ----------
function upNextCountdown(ov, next, go) {
  const box = $('.up-next', ov); if (!box) { go(); return; }
  const auto = S.settings.autoNext !== false;
  let n = 10;
  const th = next.thumb || thumbMem.get(next.path) || '';
  const paint = () => {
    box.innerHTML = `<div class="un-pic" ${th ? `style="background-image:url('${th}')"` : `data-thumb-bg="${esc(next.path)}"`}></div>
      <div class="un-txt"><span>Up next${auto ? ` in <b>${n}</b>` : ''}</span><h4>${esc(prettyName(next.name))}</h4>
      <div class="btn-row"><button class="btn primary" data-un-go>${icon('play')}Play now</button><button class="btn" data-un-x>Cancel</button></div></div>
      ${auto ? `<svg class="un-ring" viewBox="0 0 36 36"><circle cx="18" cy="18" r="16"/><circle cx="18" cy="18" r="16" style="stroke-dashoffset:${100 - n * 10}"/></svg>` : ''}`;
    $('[data-un-go]', box).onclick = () => { stop(); go(); };
    $('[data-un-x]', box).onclick = () => { stop(); box.hidden = true; };
  };
  const stop = () => clearInterval(timer);
  box.hidden = false; paint(); hydrateThumbs();
  const timer = auto ? setInterval(() => {
    if (!box.isConnected || box.hidden) return stop();
    n--; if (n <= 0) { stop(); go(); } else paint();
  }, 1000) : null;
}

// ---------- TMDB ----------
const TM = { queue: [], busy: false, saveTimer: null, renderTimer: null, failed: false };
const tmdbImg = (p, size = 'w342') => p ? `https://image.tmdb.org/t/p/${size}${p}` : '';
function parseTitle(name) {
  let s = String(name).replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  let year = null;
  const y = s.match(/(?:^|[\s(\[])((?:19|20)\d{2})(?:[\s)\]]|$)/);
  if (y && y.index > 1) { year = +y[1]; s = s.slice(0, y.index); }
  s = s.replace(/\b(2160p|1080p|720p|480p|4k|uhd|hdr|x26[45]|h26[45]|hevc|bluray|blu-ray|brrip|bdrip|web-?dl|webrip|hdtv|dvdrip|remux|aac|dts|proper|repack|extended|unrated|türkçe|dublaj|altyazılı)\b.*$/i, '');
  s = s.replace(/[\[(].*?[\])]/g, '').replace(/[-–\s]+$/, '').trim();
  return { title: s || String(name), year };
}
function tmdbKey(it) {
  if (it.sub === 'Series') return 't:' + seriesKey(it).toLowerCase();
  if (it.sub === 'TV Shows') return null;
  const p = parseTitle(it.name); return 'm:' + p.title.toLowerCase() + (p.year ? ':' + p.year : '');
}
function tmdbInfo(it) {
  const k = tmdbKey(it); if (!k) return null;
  const e = (S.settings.tmdb || {})[k];
  return e && !e.miss ? e : null;
}
function tmdbQueueAll() {
  if (!S.settings.tmdbKey || TM.failed) return;
  const cache = S.settings.tmdb || {}, seen = new Set(TM.queue.map(q => q.key));
  const week = 7 * 864e5;
  for (const it of S.lib.tv) {
    if (it.poster && it.sub !== 'Series') continue;
    const k = tmdbKey(it); if (!k || seen.has(k)) continue;
    const c = cache[k]; if (c && (!c.miss || Date.now() - c.at < week)) continue;
    seen.add(k); TM.queue.push({ key: k, it });
  }
  tmdbPump();
}
async function tmdbPump() {
  if (TM.busy || !TM.queue.length) return;
  TM.busy = true;
  const { key, it } = TM.queue.shift();
  const isTv = key.startsWith('t:');
  const q = isTv ? { title: seriesKey(it).replace(/[._]+/g, ' '), year: null } : parseTitle(it.name);
  const keyParam = encodeURIComponent(S.settings.tmdbKey);
  const u = `https://api.themoviedb.org/3/search/${isTv ? 'tv' : 'movie'}?api_key=${keyParam}&include_adult=false&language=${S.settings.tmdbLang || 'en-US'}&query=${encodeURIComponent(q.title)}${q.year ? (isTv ? '&first_air_date_year=' : '&year=') + q.year : ''}`;
  try {
    const j = await api.fetchJSON(u);
    const r = (j.results || [])[0];
    const all = S.settings.tmdb || (S.settings.tmdb = {});
    all[key] = r ? { id: r.id, t: r.title || r.name, y: (r.release_date || r.first_air_date || '').slice(0, 4), p: r.poster_path || '', b: r.backdrop_path || '', o: (r.overview || '').slice(0, 600), r: r.vote_average ? Math.round(r.vote_average * 10) / 10 : null, at: Date.now() } : { miss: true, at: Date.now() };
    clearTimeout(TM.saveTimer); TM.saveTimer = setTimeout(() => api.saveSettings({ tmdb: S.settings.tmdb }), 1500);
    if (r && S.view === 'tv' && S.tab.tv !== 'iptv' && !$('.overlay')) { clearTimeout(TM.renderTimer); TM.renderTimer = setTimeout(() => { const st = $('#main').scrollTop; render(true); $('#main').scrollTop = st; }, 400); }
  } catch (e) {
    if (/HTTP 401/.test(String(e))) { TM.failed = true; TM.queue = []; toast('tv', 'TMDB key not accepted', 'Check the API key in Settings'); }
  }
  setTimeout(() => { TM.busy = false; tmdbPump(); }, 260);
}
// posterHTML / hero için: yerel afiş > TMDB afişi > video karesi
function tvPosterImg(it) { const tm = tmdbInfo(it); return tm && tm.p ? tmdbImg(tm.p) : ''; }
function tvBackdrop(it) { const tm = tmdbInfo(it); return tm && (tm.b || tm.p) ? tmdbImg(tm.b || tm.p, tm.b ? 'w1280' : 'w780') : ''; }
function tvAboutHTML(it) {
  const tm = tmdbInfo(it); if (!tm) return '';
  return `<div class="tm-about">${tm.r ? `<span class="tm-rate">★ ${tm.r}</span>` : ''}${tm.y ? `<span>${esc(tm.y)}</span>` : ''}${tm.o ? `<p>${esc(tm.o)}</p>` : ''}</div>`;
}
