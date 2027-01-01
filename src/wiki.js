// ================= DB Wiki =================
// The offline library on DotOS Server (kiwix-serve on port 8081: Wikipedia, iFixit, Stack
// Exchange, survival and medicine guides…). The Tailscale address is tried first, then the home
// one (dotos.rs `reachable`). Pages are read through DotBase's local server (maps.rs
// `/wiki/…`), which adds dark mode and font size to them. Favorites (8-point star) and history are kept in
// DotOS Server's `wiki_bookmarks` / `wiki_history` collections, so they follow you.
const WikiView = (() => {
  const W = { state: 'idle', base: '', books: [], bookmarks: [], history: [], path: '', title: '', results: new Map(), started: false, searchTimer: null, searching: '' };
  let C = null, root = null;
  const A = () => window.dotbase || {};
  const tr = () => document.documentElement.lang === 'tr';
  const T = (en, t) => (tr() ? t : en);
  const fmtDate = (ms) => (ms ? new Date(ms).toLocaleDateString(tr() ? 'tr-TR' : undefined, { day: 'numeric', month: 'short' }) : '');
  const fmtBytes = (n) => (!n ? '' : n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n > 1e6 ? Math.round(n / 1e6) + ' MB' : Math.round(n / 1e3) + ' KB');
  // A short id for a page path (bookmarks and history: one entry per page).
  const pid = (s) => { let a = 0x811c9dc5, b = 0x01000193; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619) >>> 0; b = Math.imul(b ^ c, 2246822507) >>> 0; } return 'w' + a.toString(36) + b.toString(36); };
  const prefs = () => { try { return JSON.parse(localStorage.getItem('dbw.prefs') || '{}'); } catch { return {}; } };
  const setPrefs = (o) => { const p = { ...prefs(), ...o }; try { localStorage.setItem('dbw.prefs', JSON.stringify(p)); } catch { } return p; };
  const bookOf = (path) => { const m = /^content\/([^/]+)/.exec(path || ''); return m ? decodeURIComponent(m[1]) : ''; };
  const bookTitle = (name) => (W.books.find((b) => b.name === name) || {}).title || name;

  function start() {
    if (W.started || !A().onEvent) return;
    W.started = true;
    A().onEvent('dotos-items', async (d) => { if (d && (d.coll === 'wiki_bookmarks' || d.coll === 'wiki_history')) { await loadLists(); if (S.view === 'wiki' && S.tab.wiki !== 'read') rerender(); else renderSidebarIf(); } });
    window.addEventListener('message', onFrameMessage);
    loadLists().then(() => { if (S.view === 'wiki') renderSidebarIf(); });
  }
  async function loadLists() {
    try { W.bookmarks = await A().dotosItems('wiki_bookmarks'); } catch { W.bookmarks = []; }
    try { W.history = await A().dotosItems('wiki_history'); } catch { W.history = []; }
  }
  const rerender = () => { if (root && root.isConnected) renderView(S.tab.wiki, root, C); };

  // The library: find it (Tailscale, then home), then read the OPDS catalog once.
  async function connect(force) {
    if (W.state === 'loading') return;
    if (W.state === 'ok' && !force) return;
    W.state = 'loading';
    try {
      W.base = await A().wikiProbe();
      const xml = await A().wikiGet('/catalog/v2/entries?count=-1');
      W.books = parseCatalog(xml);
      W.state = 'ok';
    } catch (e) {
      W.state = String(e).includes('unreachable') ? 'unreachable' : 'error';
      W.error = String(e);
    }
    renderSidebarIf();
  }
  function parseCatalog(xml) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const txt = (el, sel) => { const x = el.getElementsByTagName(sel)[0]; return x ? x.textContent.trim() : ''; };
    return [...doc.getElementsByTagName('entry')].map((e) => {
      const links = [...e.getElementsByTagName('link')];
      const html = links.find((l) => (l.getAttribute('type') || '').startsWith('text/html'));
      const img = links.find((l) => (l.getAttribute('rel') || '').includes('image'));
      const acq = links.find((l) => (l.getAttribute('rel') || '').includes('acquisition'));
      const href = html ? html.getAttribute('href') || '' : '';
      const name = txt(e, 'name') || decodeURIComponent((/\/content\/([^/?#]+)/.exec(href) || [])[1] || '');
      return {
        name, title: txt(e, 'title') || name, desc: txt(e, 'summary') || txt(e, 'description'),
        lang: txt(e, 'language'), articles: +txt(e, 'articleCount') || 0, size: acq ? +acq.getAttribute('length') || 0 : 0,
        icon: img ? (img.getAttribute('href') || '').replace(/^\//, '') : '', home: href ? href.replace(/^\//, '') : `content/${encodeURIComponent(name)}`
      };
    }).filter((b) => b.name).sort((a, b) => a.title.localeCompare(b.title));
  }

  function tabs() {
    const t = [['library', T('Library', 'Kitaplık'), 'bookOpen'], ['bookmarks', T('Favorites', 'Favoriler'), 'starAz'], ['history', T('History', 'Geçmiş'), 'clock']];
    if (W.path) t.push(['read', T('Reading', 'Okunan'), 'fileText']);
    return t;
  }
  function counts() { return { library: W.books.length || null, bookmarks: W.bookmarks.length || null, history: W.history.length || null }; }
  function homeCount() { return W.books.length ? `${W.books.length} ${T('books', 'kitap')}` : T('Offline library', 'Çevrimdışı kitaplık'); }
  function sideFoot() {
    const ok = W.state === 'ok', ts = W.base.includes('//100.');
    return `<div class="live"><span class="dot" style="${ok ? '' : 'background:#e5484d;animation:none'}"></span><span class="path">${ok ? (ts ? 'Tailscale' : T('Home Wi-Fi', 'Ev Wi-Fi')) : W.state === 'loading' ? T('Connecting…', 'Bağlanıyor…') : T('Library unreachable', 'Kitaplığa ulaşılamıyor')}</span></div>`;
  }
  function bindSidebar() {}
  function setContext(ctx) { C = ctx; }

  async function renderView(tab, el, ctx) {
    C = ctx || C; root = el; start();
    if (tab === 'read' && W.path) return renderReader();
    if (tab === 'bookmarks' || tab === 'history') return renderList(tab);
    if (W.state !== 'ok') {
      el.innerHTML = `<div class="dbw-page"><div class="hint">${T('Connecting to the library…', 'Kitaplığa bağlanılıyor…')}</div></div>`;
      await connect();
      if (!root.isConnected || S.view !== 'wiki') return;
      if (W.state !== 'ok') return renderUnreachable();
    }
    const q = (S.query || '').trim();
    if (q) return renderSearch(q);
    el.innerHTML = `<div class="dbw-page"><div class="dbw-head"><h2>${T('Library', 'Kitaplık')}</h2><span class="muted">${W.books.length} ${T('books', 'kitap')} · ${T('search them all from the top bar', 'hepsinde üstteki çubuktan ara')}</span></div>
      <div class="dbw-grid">${W.books.map((b) => `<button class="dbw-book" data-book="${esc(b.name)}">
        <span class="dbw-icon">${b.icon ? `<img src="${esc(A().wikiUrl(b.icon))}" alt="" loading="lazy" onerror="this.remove()">` : ''}${icon('bookOpen')}</span>
        <span class="dbw-bt"><b>${esc(b.title)}</b><span>${esc(b.desc || '')}</span><small>${[b.articles ? b.articles.toLocaleString(tr() ? 'tr-TR' : undefined) + ' ' + T('articles', 'madde') : '', fmtBytes(b.size), b.lang].filter(Boolean).map(esc).join(' · ')}</small></span></button>`).join('')}</div></div>`;
    $$('[data-book]', el).forEach((b) => b.onclick = () => { const book = W.books.find((x) => x.name === b.dataset.book); if (book) open(book.home, book.title); });
  }

  function renderUnreachable() {
    root.innerHTML = `<div class="empty"><div class="big">${icon('bookOpen')}</div><h3>${T('Library unreachable', 'Kitaplığa ulaşılamıyor')}</h3>
      <p>${W.state === 'error' ? esc(W.error) : T('DotOS Server\'s library does not answer over Tailscale or on the home Wi-Fi. Is the phone on?', 'DotOS Server\'ın kitaplığı Tailscale\'den de ev Wi-Fi\'ından da cevap vermiyor. Telefon açık mı?')}</p>
      <button class="btn" data-retry>${icon('refresh')}${T('Try again', 'Tekrar dene')}</button></div>`;
    $('[data-retry]', root).onclick = async () => { W.state = 'idle'; rerender(); };
  }

  // One search across every book: full-text results, grouped by book (top 5 each).
  function renderSearch(q) {
    const res = W.results.get(q);
    root.innerHTML = `<div class="dbw-page"><div class="dbw-head"><h2>“${esc(q)}”</h2><span class="muted" id="dbwSt">${res && res.done ? '' : T('Searching every book…', 'Bütün kitaplarda aranıyor…')}</span></div><div id="dbwRes"></div></div>`;
    paintResults(q);
    if (!res) { clearTimeout(W.searchTimer); W.searchTimer = setTimeout(() => runSearch(q), 350); }
  }
  async function runSearch(q) {
    if (W.results.has(q)) return;
    const res = { groups: [], done: false, checked: 0, errors: [] }; W.results.set(q, res);
    if (W.results.size > 30) W.results.delete(W.results.keys().next().value);
    const queue = W.books.slice();
    const enc = encodeURIComponent;
    // Full text first with today's parameter, then the older kiwix-serve one.
    const fullText = async (b) => {
      let last;
      for (const url of [`/search?books.name=${enc(b.name)}&pattern=${enc(q)}&pageLength=6`, `/search?content=${enc(b.name)}&pattern=${enc(q)}&pageLength=6`]) {
        try { return parseResults(await A().wikiGet(url)); } catch (e) { last = e; if (!/40\d/.test(String(e))) break; }
      }
      throw last;
    };
    // Title matches: fast, and they also work in books without a full-text index.
    const titles = async (b) => {
      const txt = await A().wikiGet(`/suggest?content=${enc(b.name)}&term=${enc(q)}&count=5`);
      const list = JSON.parse(txt);
      return (Array.isArray(list) ? list : []).filter((x) => x && x.path && x.kind !== 'pattern')
        .map((x) => ({ path: `content/${enc(b.name)}/${String(x.path).replace(/^\//, '')}`, title: String(x.label || x.value || x.path).replace(/<[^>]*>/g, ''), snippet: '' }));
    };
    const worker = async () => {
      while (queue.length) {
        const b = queue.shift();
        const [t, f] = await Promise.allSettled([titles(b), fullText(b)]);
        const hits = [];
        for (const h of [...(t.status === 'fulfilled' ? t.value : []), ...(f.status === 'fulfilled' ? f.value : [])]) {
          if (!hits.some((x) => x.path === h.path || x.title === h.title)) hits.push(h);
        }
        if (t.status === 'rejected' && f.status === 'rejected') res.errors.push(String(f.reason || t.reason));
        res.checked++;
        if (hits.length) { res.groups.push({ book: b, hits: hits.slice(0, 6) }); res.groups.sort((x, y) => W.books.indexOf(x.book) - W.books.indexOf(y.book)); }
        if ((S.query || '').trim() === q) paintResults(q);
      }
    };
    // The phone is small: three books at a time.
    await Promise.all([worker(), worker(), worker()]);
    res.done = true;
    if ((S.query || '').trim() === q) paintResults(q);
  }
  function parseResults(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const out = [];
    for (const a of doc.querySelectorAll('.results a[href], a[href*="/content/"]')) {
      const raw = a.getAttribute('href') || '', i = raw.indexOf('content/');
      if (i < 0) continue;
      const href = raw.slice(i);
      if (out.some((h) => h.path === href)) continue;
      const li = a.closest('li') || a.parentElement;
      const cite = li && li.querySelector('cite');
      out.push({ path: href, title: a.textContent.trim() || href, snippet: cite ? cite.textContent.trim().replace(/\.\.\.$/, '…') : '' });
      if (out.length >= 6) break;
    }
    return out;
  }
  function paintResults(q) {
    const box = root && $('#dbwRes', root); if (!box) return;
    const res = W.results.get(q) || { groups: [], done: false };
    const st = $('#dbwSt', root);
    if (st) st.textContent = !res.done ? `${T('Searching every book…', 'Bütün kitaplarda aranıyor…')} ${res.checked || 0}/${W.books.length}`
      : res.groups.length ? '' : res.errors.length >= W.books.length ? `${T('The library did not answer the search', 'Kitaplık aramaya cevap vermedi')}: ${res.errors[0]}`
      : T('Nothing found', 'Hiçbir şey bulunamadı');
    box.innerHTML = res.groups.map((g) => `<section class="dbw-group"><h4 lang="en">${esc(g.book.title)}</h4>${g.hits.map((h) => `<button class="dbw-hit" data-path="${esc(h.path)}" data-title="${esc(h.title)}"><b>${isPdf(h.path) ? '<em class="dbw-tag">PDF</em> ' : ''}${esc(h.title)}</b>${h.snippet ? `<span>${esc(h.snippet)}</span>` : ''}</button>`).join('')}</section>`).join('');
    $$('[data-path]', box).forEach((b) => b.onclick = () => open(b.dataset.path, b.dataset.title));
  }

  function open(path, title) {
    W.path = path.replace(/^\//, ''); W.title = title || ''; if (!isPdf(W.path)) W.pdfBack = null;
    S.tab.wiki = 'read'; S.query = ''; const inp = $('#search'); if (inp) inp.value = '';
    render();
  }

  // Reader: the page in a frame, with back / forward, font size, dark mode, bookmark and share.
  const isPdf = (path) => /\.pdf($|[?#])/i.test(path || '');
  function renderReader() {
    if (isPdf(W.path)) return renderPdf();
    const p = prefs(), font = p.font || 100, dark = p.dark !== false;
    const marked = W.bookmarks.some((b) => b.id === pid(W.path));
    root.innerHTML = `<div class="dbw-reader"><div class="dbw-bar">
        <button class="icon-btn" data-cmd="back" title="${T('Back', 'Geri')}">${icon('left')}</button>
        <button class="icon-btn" data-cmd="forward" title="${T('Forward', 'İleri')}">${icon('right')}</button>
        <div class="dbw-title"><b id="dbwTitle">${esc(W.title || '')}</b><span>${esc(bookTitle(bookOf(W.path)))}</span></div>
        <button class="icon-btn" data-font="-10" title="${T('Smaller text', 'Küçük yazı')}">A−</button>
        <span class="dbw-font" id="dbwFont">${font}%</span>
        <button class="icon-btn" data-font="10" title="${T('Bigger text', 'Büyük yazı')}">A+</button>
        <button class="icon-btn ${dark ? 'on' : ''}" data-dark title="${T('Dark page', 'Koyu sayfa')}">${icon('moon')}</button>
        <button class="icon-btn ${marked ? 'on' : ''}" data-mark title="${T('Favorite (8-point star)', 'Favori')}">${icon('starAz')}</button>
        <button class="icon-btn" data-share title="${T('Share link', 'Bağlantıyı paylaş')}">${icon('external')}</button>
      </div><iframe id="dbwFrame" class="dbw-frame" src="${esc(A().wikiUrl(W.path))}" referrerpolicy="no-referrer"></iframe></div>`;
    fit();
    const frame = $('#dbwFrame', root);
    const send = (msg) => { try { frame.contentWindow.postMessage({ dbwiki: msg }, '*'); } catch { } };
    frame.onload = () => { const q = prefs(); send({ font: q.font || 100, dark: q.dark !== false }); };
    $$('[data-cmd]', root).forEach((b) => b.onclick = () => send({ cmd: b.dataset.cmd }));
    $$('[data-font]', root).forEach((b) => b.onclick = () => { const f = Math.min(200, Math.max(60, (prefs().font || 100) + +b.dataset.font)); setPrefs({ font: f }); $('#dbwFont', root).textContent = f + '%'; send({ font: f }); });
    $('[data-dark]', root).onclick = (e) => { const d = !(prefs().dark !== false); setPrefs({ dark: d }); e.currentTarget.classList.toggle('on', d); send({ dark: d }); };
    $('[data-mark]', root).onclick = (e) => toggleBookmark(e.currentTarget);
    $('[data-share]', root).onclick = share;
  }
  // PDFs (zimgit books, manuals): the webview can't show them in a frame, so pdf.js draws them here.
  function pdfLib() {
    if (!window.pdfjsLib) throw new Error('pdf.js is missing');
    if (!pdfjsLib.GlobalWorkerOptions.workerSrc) pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.js';
    return pdfjsLib;
  }
  let pdfTask = null;
  async function renderPdf() {
    const p = prefs(), dark = p.dark !== false;
    const marked = W.bookmarks.some((b) => b.id === pid(W.path));
    const zoom = () => (prefs().pdfZoom || 100) / 100;
    if (!W.title) W.title = decodeURIComponent(W.path.split('/').pop().replace(/\.pdf.*$/i, '')).replace(/[-_]+/g, ' ');
    root.innerHTML = `<div class="dbw-reader"><div class="dbw-bar">
        <button class="icon-btn" data-pdfback title="${T('Back', 'Geri')}" ${W.pdfBack ? '' : 'disabled'}>${icon('left')}</button>
        <div class="dbw-title"><b id="dbwTitle">${esc(W.title)}</b><span>${esc(bookTitle(bookOf(W.path)))} · PDF <span id="dbwPages"></span></span></div>
        <button class="icon-btn" data-zoom="-10" title="${T('Smaller', 'Küçült')}">A−</button>
        <span class="dbw-font" id="dbwFont">${Math.round(zoom() * 100)}%</span>
        <button class="icon-btn" data-zoom="10" title="${T('Bigger', 'Büyüt')}">A+</button>
        <button class="icon-btn ${dark ? 'on' : ''}" data-dark title="${T('Dark page', 'Koyu sayfa')}">${icon('moon')}</button>
        <button class="icon-btn ${marked ? 'on' : ''}" data-mark title="${T('Favorite (8-point star)', 'Favori')}">${icon('starAz')}</button>
        <button class="icon-btn" data-share title="${T('Share link', 'Bağlantıyı paylaş')}">${icon('external')}</button>
      </div><div class="dbw-pdf ${dark ? 'dark' : ''}" id="dbwPdf"><div class="dbw-pdfmsg muted">${T('Opening the PDF…', 'PDF açılıyor…')}</div></div></div>`;
    fit();
    const box = $('#dbwPdf', root), path = W.path;
    $('[data-pdfback]', root).onclick = () => { const b = W.pdfBack; if (b) { W.pdfBack = null; open(b.path, b.title); } };
    $('[data-dark]', root).onclick = (e) => { const d = !(prefs().dark !== false); setPrefs({ dark: d }); e.currentTarget.classList.toggle('on', d); box.classList.toggle('dark', d); };
    $('[data-mark]', root).onclick = (e) => toggleBookmark(e.currentTarget);
    $('[data-share]', root).onclick = share;
    A().dotosPut('wiki_history', pid(path), { path, title: W.title, book: bookOf(path) }).then(loadLists).then(renderSidebarIf).catch(() => { });
    let doc;
    try {
      if (pdfTask) { try { pdfTask.destroy(); } catch { } }
      pdfTask = pdfLib().getDocument({ url: A().wikiUrl(path), disableRange: true, disableStream: true, isEvalSupported: false });
      doc = await pdfTask.promise;
    } catch (e) {
      if (W.path !== path) return;
      box.innerHTML = `<div class="dbw-pdfmsg"><b>${T('The PDF did not open', 'PDF açılamadı')}</b><span class="muted">${esc(String((e && e.message) || e))}</span></div>`;
      return;
    }
    if (W.path !== path || !root.contains(box)) return;
    const pc = $('#dbwPages', root); if (pc) pc.textContent = `· ${doc.numPages} ${T('pages', 'sayfa')}`;
    const v1 = (await doc.getPage(1)).getViewport({ scale: 1 });
    const draw = async (d) => {
      if (d.dataset.drawn) return; d.dataset.drawn = '1';
      try {
        const pg = await doc.getPage(+d.dataset.n);
        const w = parseFloat(d.style.width), vp0 = pg.getViewport({ scale: 1 });
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        const vp = pg.getViewport({ scale: (w / vp0.width) * ratio });
        const c = document.createElement('canvas');
        c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
        d.style.height = (vp.height / ratio) + 'px';
        await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        d.appendChild(c);
      } catch { d.dataset.drawn = ''; }
    };
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) draw(e.target); }), { root: box, rootMargin: '800px 0px' });
    const layout = () => {
      const w = Math.max(200, Math.min(box.clientWidth - 32, 1100) * zoom());
      io.disconnect(); box.innerHTML = '';
      for (let i = 1; i <= doc.numPages; i++) {
        const d = document.createElement('div');
        d.className = 'dbw-pdfpage'; d.dataset.n = i;
        d.style.width = w + 'px'; d.style.height = (w * v1.height / v1.width) + 'px';
        box.appendChild(d); io.observe(d);
      }
    };
    layout();
    $$('[data-zoom]', root).forEach((b) => b.onclick = () => {
      const z = Math.min(300, Math.max(40, (prefs().pdfZoom || 100) + +b.dataset.zoom));
      setPrefs({ pdfZoom: z }); $('#dbwFont', root).textContent = z + '%';
      const top = box.scrollTop / Math.max(1, box.scrollHeight); layout(); box.scrollTop = top * box.scrollHeight;
    });
  }
  function fit() {
    const r = $('.dbw-reader', root); if (!r) return;
    // Bars fixed at the bottom (the player, the iPhone's tab bar) take their part of the screen.
    let bottom = 0;
    for (const b of document.querySelectorAll('#player, .player, #sidebar, .bottom-nav')) {
      const r = b.getBoundingClientRect(), pos = getComputedStyle(b).position;
      if (r.height && (pos === 'fixed' || pos === 'sticky') && r.top > window.innerHeight / 2) bottom = Math.max(bottom, window.innerHeight - r.top);
    }
    r.style.height = Math.max(320, window.innerHeight - r.getBoundingClientRect().top - bottom - 20) + 'px';
  }
  window.addEventListener('resize', () => { if (S.view === 'wiki' && S.tab.wiki === 'read') fit(); });

  // The page in the frame says where it is now (links, back, forward): keep title and history.
  function onFrameMessage(e) {
    if (S.view !== 'wiki' || !root) return;
    const frame = $('#dbwFrame', root); if (!frame || e.source !== frame.contentWindow) return;
    const pdf = e.data && e.data.dbwikiPdf;
    if (pdf) {
      W.pdfBack = { path: W.path, title: W.title };
      W.path = String(pdf.path || '').replace(/^\//, ''); W.title = String(pdf.title || '').slice(0, 200);
      return render();
    }
    const d = e.data && e.data.dbwikiPage; if (!d) return;
    W.path = String(d.path || '').replace(/^\//, ''); W.title = String(d.title || '').slice(0, 200);
    const t = $('#dbwTitle', root); if (t) t.textContent = W.title;
    const m = $('[data-mark]', root); if (m) m.classList.toggle('on', W.bookmarks.some((b) => b.id === pid(W.path)));
    if (W.path.startsWith('content/')) {
      const item = { path: W.path, title: W.title, book: bookOf(W.path) };
      A().dotosPut('wiki_history', pid(W.path), item).then(loadLists).then(renderSidebarIf).catch(() => { });
    }
  }
  async function toggleBookmark(btn) {
    const id = pid(W.path), on = W.bookmarks.some((b) => b.id === id);
    try {
      if (on) await A().dotosRemove('wiki_bookmarks', id);
      else await A().dotosPut('wiki_bookmarks', id, { path: W.path, title: W.title, book: bookOf(W.path) });
      await loadLists(); btn.classList.toggle('on', !on); renderSidebarIf();
    } catch (e) { toast('wiki', T('Could not save the favorite', 'Favori kaydedilemedi'), String(e)); }
  }
  async function share() {
    const url = `${W.base}/${W.path}`;
    try { if (navigator.share) return await navigator.share({ title: W.title, url }); } catch { return; }
    try { await navigator.clipboard.writeText(url); toast('wiki', T('Link copied', 'Bağlantı kopyalandı'), url); } catch { toast('wiki', T('Link', 'Bağlantı'), url); }
  }

  function renderList(tab) {
    const list = tab === 'bookmarks' ? W.bookmarks : W.history;
    const coll = tab === 'bookmarks' ? 'wiki_bookmarks' : 'wiki_history';
    root.innerHTML = `<div class="dbw-page"><div class="dbw-head"><h2>${tab === 'bookmarks' ? T('Favorites', 'Favoriler') : T('History', 'Geçmiş')}</h2>
      ${tab === 'history' && list.length ? `<button class="btn" data-clear>${icon('trash')}${T('Clear history', 'Geçmişi temizle')}</button>` : ''}</div>
      ${list.length ? `<div class="dbm-list">${list.map((it) => `<div class="dbm-row"><span class="dbm-ic">${icon(tab === 'bookmarks' ? 'starAz' : 'clock')}</span>
        <button class="dbm-txt dbw-open" data-path="${esc(it.path)}" data-title="${esc(it.title || '')}"><b>${esc(it.title || it.path)}</b><span>${esc(bookTitle(it.book || bookOf(it.path)))} · ${fmtDate(it.at)}</span></button>
        <button class="icon-btn" data-del="${esc(it.id)}" title="${T('Remove', 'Kaldır')}">${icon('x')}</button></div>`).join('')}</div>`
        : `<div class="empty"><div class="big">${icon(tab === 'bookmarks' ? 'starAz' : 'clock')}</div><h3>${tab === 'bookmarks' ? T('No favorites yet', 'Henüz favori yok') : T('Nothing read yet', 'Henüz bir şey okunmadı')}</h3>
          <p>${T('Tap the star on a page. Favorites and history move to every DotBase through DotOS Server, and straight between the phone and the computer.', 'Bir sayfada yıldıza dokun. Favoriler ve geçmiş DotOS Server üzerinden, ayrıca telefonla bilgisayar arasında doğrudan her DotBase\'e geçer.')}</p></div>`}</div>`;
    $$('[data-path]', root).forEach((b) => b.onclick = () => open(b.dataset.path, b.dataset.title));
    $$('[data-del]', root).forEach((b) => b.onclick = async () => { await A().dotosRemove(coll, b.dataset.del).catch(() => { }); await loadLists(); renderList(tab); renderSidebarIf(); });
    const clr = $('[data-clear]', root);
    if (clr) clr.onclick = async () => {
      if (!(await A().confirm(T('Clear the whole reading history on every device?', 'Bütün okuma geçmişi her cihazda temizlensin mi?')))) return;
      for (const it of W.history) await A().dotosRemove('wiki_history', it.id).catch(() => { });
      await loadLists(); renderList(tab); renderSidebarIf();
    };
  }

  return { tabs, counts, homeCount, sideFoot, bindSidebar, render: renderView, setContext, start, connect };
})();
