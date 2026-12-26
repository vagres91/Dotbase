// ================= IPTV (a tab of TV) =================
// Live TV from M3U / M3U8 lists (a link, a file, or an Xtream login), with groups,
// favorites, recently watched, a built-in player and an external-player fallback.
const IptvView = (() => {
  const PAGE = 300;
  const I = {
    lists: [], favorites: [], recent: [], names: {},
    channels: new Map(),       // list id -> parsed channels
    loaded: false, loading: null,
    group: localStorage.getItem('db.iptv.group') || '',
    shown: PAGE,
    part: 'all',               // open list: all | fav | recent | lists | l:<list id>
    playing: null,             // channel
    failed: false,
  };
  let C = null;                // context from app.js
  const video = document.createElement('video');
  video.className = 'tv-video';
  video.controls = true; video.autoplay = true; video.playsInline = true;
  video.addEventListener('error', () => { if (I.playing && !hls) { I.failed = true; updatePlayer(); } });
  let hls = null;

  // Streams go through DotBase's local server (so servers see a media player and
  // CORS does not matter); HLS plays with hls.js, anything else with the native player.
  function loadStream(url) {
    if (hls) { hls.destroy(); hls = null; }
    const src = window.dotbase.streamUrl ? window.dotbase.streamUrl(url) : url;
    const plainFile = /\.(ts|mp4|mkv|webm|aac|mp3|flv)(\?|$)/i.test(url);
    // iPhone plays HLS itself (more reliable than hls.js there); the local server rewrites the playlists.
    const nativeHls = typeof IOS !== 'undefined' && IOS && video.canPlayType('application/vnd.apple.mpegurl');
    if (!plainFile && !nativeHls && window.Hls && Hls.isSupported()) {
      let netRetries = 0, mediaRetries = 0;
      hls = new Hls({ enableWorker: false, backBufferLength: 30, manifestLoadingMaxRetry: 2, levelLoadingMaxRetry: 3, fragLoadingMaxRetry: 4 });
      hls.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => {}));
      hls.on(Hls.Events.ERROR, (_, d) => {
        if (!d.fatal) return;
        if (d.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR || d.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR) {
          hls.destroy(); hls = null; video.src = src; video.play().catch(() => {});      // not HLS: try the native player
        } else if (d.type === Hls.ErrorTypes.NETWORK_ERROR && netRetries++ < 3) {
          setTimeout(() => hls && hls.startLoad(), 1500);
        } else if (d.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries++ < 2) {
          hls.recoverMediaError();
        } else if (I.playing) {
          I.failed = true; updatePlayer();
        }
      });
      hls.loadSource(src);
      hls.attachMedia(video);
    } else {
      video.src = src;
      video.play().catch(() => {});
    }
  }
  video.addEventListener('playing', () => { I.failed = false; updatePlayer(); });
  video.addEventListener('waiting', () => setState('Loading…'));
  video.addEventListener('stalled', () => setState('Waiting for the stream…'));

  const api = () => window.dotbase.iptv;
  const esc = (s) => C.esc(s);
  const ic = (n) => C.icon(n);
  const keyOf = (ch) => ch.list + '|' + ch.url;
  const fail = (e) => C.toast('tv', 'IPTV', String(e && e.message || e));
  const rerender = () => C && C.render();
  function hostOf(u) { try { return new URL(u).host; } catch { return ''; } }
  function letter(name) { let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0; return `hsl(${(h % 40) + 345}, 62%, ${38 + (h % 14)}%)`; }
  function ago(sec) { const d = Date.now() / 1000 - sec; return d < 3600 ? 'just now' : d < 86400 ? Math.floor(d / 3600) + ' h ago' : Math.floor(d / 86400) + ' d ago'; }

  /* ---------- M3U ---------- */
  function attr(line, name) { const m = line.match(new RegExp(name + '="([^"]*)"', 'i')); return m ? m[1].trim() : ''; }
  function parse(text, list) {
    const out = [];
    let info = null;
    for (let line of text.split(/\r?\n/)) {
      line = line.trim();
      if (!line) continue;
      if (line.startsWith('#EXTINF')) {
        const comma = line.indexOf(',', line.lastIndexOf('"') + 1 > 0 ? line.lastIndexOf('"') : 0);
        const name = (comma >= 0 ? line.slice(comma + 1) : '').trim() || attr(line, 'tvg-name');
        info = { name: name || 'Channel', logo: attr(line, 'tvg-logo'), group: attr(line, 'group-title') || 'Other', id: attr(line, 'tvg-id') };
      } else if (line.startsWith('#EXTGRP:') && info) {
        info.group = line.slice(8).trim() || info.group;
      } else if (!line.startsWith('#')) {
        if (/^(https?|rtmp|rtsp|udp|rtp|mms):\/\//i.test(line)) out.push({ ...(info || { name: line.split('/').pop(), logo: '', group: 'Other', id: '' }), url: line, list });
        info = null;
      }
    }
    return out;
  }

  /* ---------- data ---------- */
  async function load() {
    if (I.loading) return I.loading;
    I.loading = (async () => {
      try {
        const st = await api().state();
        I.lists = st.playlists || []; I.favorites = st.favorites || []; I.recent = st.recent || []; I.names = st.names || {};
        await Promise.all(I.lists.map(loadList));
      } catch (e) { console.error(e); }
      I.loaded = true; I.loading = null;
    })();
    return I.loading;
  }
  async function loadList(p) {
    try { I.channels.set(p.id, parse(await api().listText(p.id), p.id).map(named)); } catch (e) { I.channels.set(p.id, []); }
  }
  const persist = () => api().save(I.favorites, I.recent, I.names).catch(fail);
  // A name the user gave a channel wins over the one in the list.
  function named(ch) { const n = I.names[ch.list + '|' + ch.url]; return n ? { ...ch, name: n } : ch; }
  const allChannels = () => I.lists.flatMap((p) => I.channels.get(p.id) || []);
  const isFav = (ch) => I.favorites.some((f) => f.key === keyOf(ch));
  const slim = (ch) => ({ key: keyOf(ch), name: ch.name, logo: ch.logo, group: ch.group, url: ch.url, list: ch.list });
  function toggleFav(ch) {
    if (isFav(ch)) I.favorites = I.favorites.filter((f) => f.key !== keyOf(ch));
    else I.favorites.unshift(slim(ch));
    persist(); rerender();
  }

  /* ---------- parts: a row of buttons under the player ---------- */
  function parts() {
    return [['all', 'All channels', allChannels().length], ['fav', 'Favorites', I.favorites.length], ['recent', 'Recently watched', I.recent.length],
      ...(I.lists.length > 1 ? I.lists.map((p) => ['l:' + p.id, p.name, (I.channels.get(p.id) || []).length]) : []), ['lists', 'Channel lists', I.lists.length]];
  }
  const partsHTML = () => `<div class="tv-parts" role="tablist">${parts().map(([k, l, n]) =>
    `<button role="tab" aria-selected="${I.part === k}" class="${I.part === k ? 'on' : ''}" data-part="${esc(k)}">${esc(l)}${n ? `<small>${n}</small>` : ''}</button>`).join('')}</div>`;
  function bindParts(root) {
    root.querySelectorAll('[data-part]').forEach((b) => b.onclick = () => { I.part = b.dataset.part; I.shown = PAGE; rerender(); });
    const on = root.querySelector('.tv-parts .on');       // many lists: keep the open one in sight
    if (on) on.parentElement.scrollLeft = on.offsetLeft - on.parentElement.offsetLeft - 40;
  }
  const count = () => allChannels().length;
  function sideFoot() {
    return `<button class="ghost-btn" data-iv="add">${ic('plus')}Add channel list</button>
      ${I.playing ? `<div class="live"><span class="dot tv-live-dot"></span><span class="path">Now: ${esc(I.playing.name)}</span></div>` : ''}`;
  }
  function bindSidebar(side) { side.querySelectorAll('[data-iv="add"]').forEach((b) => b.onclick = addModal); }

  /* ---------- TV → Home: favorites, then the ones watched lately, then the start of the list ---------- */
  function homeList() {
    const q = (C && C.query || '').trim().toLocaleLowerCase('tr'), seen = new Set(), out = [];
    const from = q ? allChannels().filter((c) => c.name.toLocaleLowerCase('tr').includes(q)) : [...I.favorites, ...I.recent, ...allChannels().slice(0, 40)];
    for (const c of from) { const k = c.key || keyOf(c); if (!seen.has(k) && out.length < 8) { seen.add(k); out.push(c); } }
    return out;
  }
  let homeShown = [];
  function homeRow() {
    homeShown = homeList();
    if (!homeShown.length) return '';
    return `<div class="section-title">Live channels<button class="link" data-tab="iptv">All channels</button></div>
      <div class="tv-grid tv-home-row">${homeShown.map((ch, i) => `<button class="tv-ch" data-live="${i}" title="${esc(ch.name)}">${letterLogo(ch)}<span class="tv-chm"><b>${esc(ch.name)}</b><span>${esc(ch.group)}</span></span></button>`).join('')}</div>`;
  }
  // The logo sits on top of the letter, so a logo that doesn't load simply leaves the letter.
  function letterLogo(ch) {
    const l = esc(ch.name.replace(/[^\p{L}\p{N}]/gu, '')[0] || '?');
    return `<span class="tv-logo tv-letter tv-logo-over" style="background:${letter(ch.name)}">${l}${ch.logo ? `<img src="${esc(ch.logo)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</span>`;
  }
  const playHome = (i) => { I.part = 'all'; play(homeShown[i]); };

  /* ---------- lists of channels ---------- */
  function baseList(tab) {
    if (tab === 'fav') return I.favorites;
    if (tab === 'recent') return I.recent;
    if (tab.startsWith('l:')) return I.channels.get(tab.slice(2)) || [];
    return allChannels();
  }
  function filtered(tab) {
    let list = baseList(tab);
    if (I.group && tab !== 'fav' && tab !== 'recent') list = list.filter((c) => c.group === I.group);
    const q = (C.query || '').trim().toLocaleLowerCase('tr');
    if (q) list = list.filter((c) => (c.name + ' ' + c.group).toLocaleLowerCase('tr').includes(q));
    return list;
  }
  function groupsOf(tab) {
    const m = new Map();
    for (const c of baseList(tab)) m.set(c.group, (m.get(c.group) || 0) + 1);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], 'tr'));
  }
  function logo(ch, cls) {
    const l = `<span class="${cls} tv-letter" style="background:${letter(ch.name)}">${esc((ch.name.replace(/[^\p{L}\p{N}]/gu, '')[0] || '?'))}</span>`;
    return ch.logo ? `<span class="${cls} tv-logo-wrap"><img src="${esc(ch.logo)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-fallback>${''}</span>` : l;
  }

  /* ---------- render ---------- */
  function render(root, ctx) {
    C = ctx;
    let tab = I.part;
    if (!I.loaded) { root.innerHTML = '<div class="tv-wrap"><div class="tv-loading">Loading channel lists…</div></div>'; load().then(rerender); return; }
    if (tab === 'lists') return renderLists(root);
    if (tab.startsWith('l:') && !I.lists.some((p) => 'l:' + p.id === tab)) tab = I.part = 'all';
    if (!I.lists.length && tab !== 'fav' && tab !== 'recent') return renderWelcome(root);
    const groups = tab === 'fav' || tab === 'recent' ? [] : groupsOf(tab);
    if (I.group && !groups.some(([g]) => g === I.group)) I.group = '';
    const list = filtered(tab);
    const title = tab === 'fav' ? 'Favorites' : tab === 'recent' ? 'Recently watched' : tab.startsWith('l:') ? I.lists.find((p) => 'l:' + p.id === tab).name : 'All channels';
    root.innerHTML = `<div class="tv-wrap">
      <div class="tv-player ${I.playing ? '' : 'idle'}" id="tvPlayer">
        <div class="tv-screen" id="tvScreen"><div class="tv-idle">${ic('antenna')}<b>Pick a channel</b><span>↑ ↓ change channel · F full screen</span></div><div class="tv-state" id="tvState"></div></div>
        <div class="tv-now" id="tvNow"></div>
      </div>
      <div class="page-head"><div><div class="eyebrow">IPTV</div><h1>${esc(title)}</h1><div class="sub">${list.length} channel${list.length === 1 ? '' : 's'}</div></div>
        <div class="tv-tools">${groups.length > 1 ? `<select class="sel tv-group">${['', ...groups.map((g) => g[0])].map((g) => `<option value="${esc(g)}" ${g === I.group ? 'selected' : ''}>${g ? esc(g) + ' (' + groups.find((x) => x[0] === g)[1] + ')' : 'All groups'}</option>`).join('')}</select>` : ''}
        <button class="btn" data-iv="add">${ic('plus')}Add list</button></div></div>
      ${partsHTML()}
      ${list.length ? `<div class="tv-grid">${list.slice(0, I.shown).map((ch, i) => tile(ch, i)).join('')}</div>
        ${list.length > I.shown ? `<div class="tv-more"><button class="btn" data-iv="more">Show more (${list.length - I.shown} left)</button></div>` : ''}`
        : `<div class="empty"><div class="big">${ic(tab === 'fav' ? 'starAz' : 'antenna')}</div><h3>${tab === 'fav' ? 'No favorite channels yet' : tab === 'recent' ? 'Nothing watched yet' : 'No channels found'}</h3><p>${tab === 'fav' ? 'Tap the star on a channel to keep it here.' : ''}</p></div>`}
    </div>`;
    root._list = list;
    bind(root, tab);
    attachVideo();
  }
  function tile(ch, i) {
    const on = I.playing && keyOf(I.playing) === (ch.key || keyOf(ch));
    return `<div class="tv-ch ${on ? 'on' : ''}" data-i="${i}" title="${esc(ch.name)}">
      ${logo(ch, 'tv-logo')}
      <div class="tv-chm"><b>${esc(ch.name)}</b><span>${esc(ch.group)}</span></div>
      <button class="tv-star ${isFav(ch) ? 'on' : ''}" data-star="${i}" title="Favorite">${ic('starAz')}</button>
      ${ch.list === 'streams' && !ch.key ? `<button class="tv-star" data-rm="${i}" title="Remove from My streams">${ic('trash')}</button>` : ''}
    </div>`;
  }
  function renderWelcome(root) {
    root.innerHTML = `<div class="tv-wrap"><div class="tv-welcome">
      <div class="tv-welcome-ic">${ic('antenna')}</div><h2>Watch live TV</h2>
      <p>Add an M3U channel list from your IPTV provider: a link, an Xtream login, or a file. DotBase keeps it and opens it instantly next time.</p>
      <button class="btn primary" data-iv="add">${ic('plus')}Add channel list</button>
      <p class="tv-hint">No provider? Free public lists are at <b>iptv-org.github.io</b>, e.g. <code>https://iptv-org.github.io/iptv/countries/tr.m3u</code></p>
    </div></div>`;
    root.querySelector('[data-iv="add"]').onclick = addModal;
  }
  function renderLists(root) {
    root.innerHTML = `<div class="tv-wrap"><div class="page-head"><div><div class="eyebrow">IPTV</div><h1>Channel lists</h1><div class="sub">${I.lists.length} list${I.lists.length === 1 ? '' : 's'}</div></div>
      <button class="btn primary" data-iv="add">${ic('plus')}Add list</button></div>
      ${partsHTML()}
      <div class="tv-lists">${I.lists.map((p) => `<div class="tv-list" data-id="${esc(p.id)}">
        <div class="tv-list-ic">${ic('listMusic')}</div>
        <div class="tv-list-m"><b>${esc(p.name)}</b><span>${(I.channels.get(p.id) || []).length} channels · ${p.url ? esc(hostOf(p.url)) : 'from a file'} · updated ${ago(p.updated_at)}</span></div>
        ${p.url ? `<button class="btn" data-l="refresh">${ic('refresh')}Refresh</button>` : ''}
        <button class="btn" data-l="rename">${ic('pencil')}Rename</button>
        <button class="btn tv-danger" data-l="remove">${ic('trash')}Remove</button></div>`).join('') || '<div class="empty"><h3>No lists yet</h3></div>'}</div></div>`;
    root.querySelector('[data-iv="add"]').onclick = addModal;
    bindParts(root);
    root.querySelectorAll('.tv-list [data-l]').forEach((b) => b.onclick = () => listAction(b.dataset.l, b.closest('.tv-list').dataset.id, b));
  }

  function bind(root, tab) {
    bindParts(root);
    root.querySelectorAll('[data-iv="add"]').forEach((b) => b.onclick = addModal);
    root.querySelector('[data-iv="more"]')?.addEventListener('click', () => { I.shown += PAGE; rerender(); });
    const g = root.querySelector('.tv-group');
    if (g) g.onchange = () => { I.group = g.value; I.shown = PAGE; localStorage.setItem('db.iptv.group', I.group); rerender(); };
    const grid = root.querySelector('.tv-grid');
    if (grid) {
      grid.onclick = (e) => {
        const s = e.target.closest('[data-star]');
        if (s) { e.stopPropagation(); toggleFav(root._list[+s.dataset.star]); return; }
        const rm = e.target.closest('[data-rm]');
        if (rm) { e.stopPropagation(); removeStream(root._list[+rm.dataset.rm]); return; }
        const t = e.target.closest('.tv-ch'); if (t) play(root._list[+t.dataset.i]);
      };
      grid.oncontextmenu = (e) => {
        const t = e.target.closest('.tv-ch'); if (!t) return;
        e.preventDefault(); chMenu(root._list[+t.dataset.i], e.clientX, e.clientY);
      };
      grid.querySelectorAll('img[data-fallback]').forEach((img) => img.onerror = () => {
        const wrap = img.parentElement, name = wrap.closest('.tv-ch').querySelector('b').textContent;
        wrap.classList.add('tv-letter'); wrap.style.background = letter(name); wrap.textContent = (name.replace(/[^\p{L}\p{N}]/gu, '')[0] || '?');
      });
    }
  }

  /* ---------- player ---------- */
  function attachVideo() {
    const screen = document.getElementById('tvScreen');
    if (!screen) return;
    if (I.playing) screen.prepend(video);
    updatePlayer();
  }
  function setState(t) { const s = document.getElementById('tvState'); if (s) { s.textContent = t; s.hidden = !t; } }
  function updatePlayer() {
    const box = document.getElementById('tvPlayer'), now = document.getElementById('tvNow');
    if (!box) return;
    box.classList.toggle('idle', !I.playing);
    setState('');
    if (!I.playing) { now.innerHTML = ''; return; }
    const ch = I.playing;
    now.innerHTML = `${logo(ch, 'tv-now-logo')}<div class="tv-now-m"><span class="tv-badge">${ic('antenna')}LIVE</span><b>${esc(ch.name)}</b><span>${esc(ch.group)}</span></div>
      <button class="icon-btn" data-p="prev" title="Previous channel (↑)">${ic('chevUp')}</button>
      <button class="icon-btn" data-p="next" title="Next channel (↓)">${ic('chevDown')}</button>
      <button class="icon-btn ${isFav(ch) ? 'on' : ''}" data-p="fav" title="Favorite">${ic('starAz')}</button>
      <button class="icon-btn" data-p="rename" title="Rename channel">${ic('pencil')}</button>
      <button class="icon-btn" data-p="full" title="Full screen (F)">${ic('maximize')}</button>
      <button class="btn" data-p="ext" title="Play in mpv / VLC">${ic('external')}Open in player</button>
      <button class="icon-btn" data-p="stop" title="Stop">${ic('x')}</button>`;
    if (I.failed) {
      setState('');
      const s = document.getElementById('tvState');
      s.hidden = false;
      s.innerHTML = `<b>This channel does not play here.</b><span>It may be offline, or use a format the built-in player cannot open.</span><button class="btn primary" data-p="ext">${ic('external')}Open in mpv / VLC</button>`;
    }
    box.querySelectorAll('[data-p]').forEach((b) => b.onclick = () => playerAction(b.dataset.p));
  }
  function play(ch) {
    if (!ch) return;
    I.playing = { ...ch }; I.failed = false;
    try { const a = typeof audio === 'function' && audio(); if (a && !a.paused) a.pause(); } catch {}
    loadStream(ch.url);
    I.recent = [slim(ch), ...I.recent.filter((r) => r.key !== keyOf(ch))].slice(0, 40);
    persist();
    rerender();
    setState('Loading…');
    document.getElementById('main')?.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function stop() { I.playing = null; if (hls) { hls.destroy(); hls = null; } video.pause(); video.removeAttribute('src'); video.load(); rerender(); }
  function step(d) {
    const list = document.getElementById('main')?.querySelector('#iptvRoot')?._list || [];
    if (!list.length) return;
    const i = I.playing ? list.findIndex((c) => (c.key || keyOf(c)) === keyOf(I.playing)) : -1;
    play(list[(i + d + list.length) % list.length]);
  }
  async function playerAction(a) {
    const ch = I.playing; if (!ch) return;
    if (a === 'prev') step(-1);
    if (a === 'next') step(1);
    if (a === 'fav') toggleFav(ch);
    if (a === 'rename') renameChannel(ch);
    if (a === 'stop') stop();
    if (a === 'full') (video.requestFullscreen ? video.requestFullscreen() : video.webkitEnterFullscreen?.());
    if (a === 'ext') {
      video.pause();
      if (hls) hls.stopLoad();
      try { const p = await api().external(ch.url, ch.name); C.toast('tv', 'Opened in ' + p, ch.name); } catch (e) { fail(e); }
    }
  }
  // ↑ ↓ change channel, F full screen, Space play/pause the TV (not the music) while IPTV is open.
  document.addEventListener('keydown', (e) => {
    if (!document.getElementById('iptvRoot') || !I.playing || document.querySelector('.modal-bg, .overlay')) return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); step(e.key === 'ArrowUp' ? -1 : 1); }
    else if (e.key.toLowerCase() === 'f' && !e.ctrlKey) playerAction('full');
    else if (e.code === 'Space') { e.preventDefault(); e.stopImmediatePropagation(); video.paused ? video.play() : video.pause(); }
  });

  /* ---------- lists ---------- */
  function modal({ title, sub = '', body, ok = 'OK', danger = false, onOpen, onOk }) {
    const bg = document.createElement('div'); bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal"><h2>${esc(title)}</h2>${sub ? `<div class="sub">${sub}</div>` : ''}${body}<div class="tv-merr"></div>
      <div class="actions"><button class="btn" data-c>Cancel</button><button class="btn primary ${danger ? 'tv-danger-btn' : ''}" data-ok>${esc(ok)}</button></div></div>`;
    document.body.appendChild(bg);
    const okBtn = bg.querySelector('[data-ok]'), err = bg.querySelector('.tv-merr');
    bg.querySelector('[data-c]').onclick = () => bg.remove();
    bg.onclick = (e) => { if (e.target === bg) bg.remove(); };
    okBtn.onclick = async () => {
      const label = okBtn.textContent; okBtn.disabled = true; okBtn.textContent = 'Working…'; err.textContent = '';
      try { if ((await onOk(bg)) !== false) bg.remove(); } catch (e) { err.textContent = String(e && e.message || e); }
      okBtn.disabled = false; okBtn.textContent = label;
    };
    bg.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') okBtn.click(); });
    onOpen?.(bg);
  }
  function addModal() {
    let mode = 'link';
    modal({ title: 'Add channel list', sub: 'From your IPTV provider. The list is saved on this computer.', ok: 'Add',
      body: `<div class="seg tv-mode"><button data-m="link" class="on">Link</button><button data-m="xtream">Xtream login</button><button data-m="file">File</button></div>
        <div class="field"><label>Name</label><input class="f-name" placeholder="Optional, e.g. ARB 24"></div>
        <div class="tv-f" data-f="link"><div class="field"><label>Channel list or stream link</label><input class="f-url" placeholder="https://… .m3u or .m3u8" spellcheck="false"></div>
          <div class="hint tv-note">A list (many channels) is added as a channel list. A single stream link is added to <b>My streams</b>.</div></div>
        <div class="tv-f" data-f="xtream" hidden><div class="field"><label>Server</label><input class="f-srv" placeholder="http://example.com:8080" spellcheck="false"></div>
          <div class="field"><div class="row"><input class="f-user" placeholder="Username" spellcheck="false"><input class="f-pass" type="password" placeholder="Password"></div></div></div>
        <div class="tv-f" data-f="file" hidden><div class="field"><label>M3U channel list file</label><input class="f-file" type="file"></div></div>
        <div class="hint tv-note">The link (and an Xtream password) is stored in DotBase's data folder so the list can be refreshed.</div>`,
      onOpen: (bg) => {
        bg.querySelector('.f-name').focus();
        bg.querySelectorAll('.tv-mode button').forEach((b) => b.onclick = () => {
          mode = b.dataset.m;
          bg.querySelectorAll('.tv-mode button').forEach((x) => x.classList.toggle('on', x === b));
          bg.querySelectorAll('.tv-f').forEach((f) => f.hidden = f.dataset.f !== mode);
        });
      },
      onOk: async (bg) => {
        const name = bg.querySelector('.f-name').value.trim();
        let p;
        if (mode === 'file') {
          const f = bg.querySelector('.f-file').files[0];
          if (!f) throw 'Choose a file';
          p = await api().importFile(name || f.name, await f.text());
        } else {
          let url = bg.querySelector('.f-url').value.trim();
          if (mode === 'xtream') {
            let srv = bg.querySelector('.f-srv').value.trim().replace(/\/+$/, '');
            const u = bg.querySelector('.f-user').value.trim(), pw = bg.querySelector('.f-pass').value;
            if (!srv || !u || !pw) throw 'Fill in server, username and password';
            if (!/^https?:\/\//.test(srv)) srv = 'http://' + srv;
            url = `${srv}/get.php?username=${encodeURIComponent(u)}&password=${encodeURIComponent(pw)}&type=m3u_plus&output=m3u8`;
          }
          if (!url) throw 'Paste the list link';
          if (!/^https?:\/\//.test(url)) url = 'http://' + url;
          p = await api().add(name || hostOf(url) || 'My channels', url);
        }
        const existed = I.lists.some((x) => x.id === p.id);
        I.lists = existed ? I.lists.map((x) => (x.id === p.id ? p : x)) : [...I.lists, p];
        await loadList(p);
        C.toast('tv', p.id === 'streams' ? 'Stream added' : 'List added', p.id === 'streams' ? 'Saved in My streams' : `${p.name} · ${(I.channels.get(p.id) || []).length} channels`);
        I.part = I.lists.length > 1 ? 'l:' + p.id : 'all';
        rerender();
      } });
  }
  function chMenu(ch, x, y) {
    document.querySelectorAll('.menu').forEach((m) => m.remove());
    const items = [
      ['play', 'Play', 'play'],
      ['rename', 'Rename…', 'pencil'],
      ['fav', isFav(ch) ? 'Remove from favorites' : 'Add to favorites', 'starAz'],
      ['copy', 'Copy stream link', 'copy'],
      ['ext', 'Open in mpv / VLC', 'external'],
      ...(ch.list === 'streams' ? [['rm', 'Remove from My streams', 'trash']] : []),
    ];
    const m = document.createElement('div'); m.className = 'menu';
    m.innerHTML = items.map(([k, t, i]) => `<button data-m="${k}">${ic(i)}${esc(t)}</button>`).join('');
    document.body.appendChild(m);
    m.style.left = Math.min(x, innerWidth - m.offsetWidth - 8) + 'px';
    m.style.top = Math.min(y, innerHeight - m.offsetHeight - 8) + 'px';
    m.onclick = async (e) => {
      const b = e.target.closest('[data-m]'); if (!b) return;
      m.remove();
      const k = b.dataset.m;
      if (k === 'play') play(ch);
      if (k === 'rename') renameChannel(ch);
      if (k === 'fav') toggleFav(ch);
      if (k === 'copy') navigator.clipboard.writeText(ch.url).then(() => C.toast('tv', 'Link copied', ch.name));
      if (k === 'ext') { try { const p = await api().external(ch.url, ch.name); C.toast('tv', 'Opened in ' + p, ch.name); } catch (err) { fail(err); } }
      if (k === 'rm') removeStream(ch);
    };
    setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }), 0);
  }
  function renameChannel(ch) {
    const key = ch.key || keyOf(ch);
    modal({ title: 'Rename channel', body: `<div class="field"><input class="f-n" value="${esc(ch.name)}"></div>`, ok: 'Save',
      onOpen: (bg) => { const i = bg.querySelector('.f-n'); i.focus(); i.select(); },
      onOk: (bg) => {
        const n = bg.querySelector('.f-n').value.trim();
        if (!n) throw 'The name is empty';
        I.names[key] = n;
        const fix = (c) => ((c.key || keyOf(c)) === key ? { ...c, name: n } : c);
        for (const [id, list] of I.channels) I.channels.set(id, list.map(fix));
        I.favorites = I.favorites.map(fix); I.recent = I.recent.map(fix);
        if (I.playing && keyOf(I.playing) === key) I.playing = { ...I.playing, name: n };
        persist(); rerender();
      } });
  }
  async function removeStream(ch) {
    try {
      await api().removeStream(ch.url);
      I.channels.set('streams', (I.channels.get('streams') || []).filter((c) => c.url !== ch.url));
      if (I.playing && I.playing.url === ch.url) stop(); else rerender();
      C.toast('tv', 'Removed', ch.name);
    } catch (e) { fail(e); }
  }
  async function listAction(a, id, btn) {
    const p = I.lists.find((x) => x.id === id);
    if (a === 'refresh') {
      btn.disabled = true; btn.lastChild.textContent = 'Refreshing…';
      try { Object.assign(p, await api().refresh(id)); await loadList(p); C.toast('tv', 'List updated', `${(I.channels.get(id) || []).length} channels`); } catch (e) { fail(e); }
      rerender();
    }
    if (a === 'rename') modal({ title: 'Rename list', body: `<div class="field"><input class="f-n" value="${esc(p.name)}"></div>`, ok: 'Save',
      onOpen: (bg) => { const i = bg.querySelector('.f-n'); i.focus(); i.select(); },
      onOk: async (bg) => { const n = bg.querySelector('.f-n').value.trim(); await api().rename(id, n); if (n) p.name = n; rerender(); } });
    if (a === 'remove') modal({ title: 'Remove list?', sub: `<b>${esc(p.name)}</b> and its channels will be removed from DotBase. Favorites from it stay until you unstar them.`, ok: 'Remove', danger: true,
      onOk: async () => {
        await api().remove(id);
        I.lists = I.lists.filter((x) => x.id !== id); I.channels.delete(id);
        if (I.playing && I.playing.list === id) stop();
        if (I.part === 'l:' + id) I.part = 'all';
        rerender();
      } });
  }

  load().then(() => { if (['home', 'tv'].includes(document.body.dataset.cat) && !document.querySelector('.overlay')) rerender(); });
  // reload: after lists arrive from the computer (iPhone).
  const reload = () => { I.loaded = false; I.loading = null; I.channels.clear(); return load(); };
  return { count, sideFoot, bindSidebar, homeRow, playHome, render, setContext: (ctx) => { C = ctx; }, stop, reload };
})();
