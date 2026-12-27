// ================= DotBase Link =================
// Saved web pages (offline, single-file), favorites, categories, a private
// browser, and "Secret": a password-protected, encrypted section.
const LinkView = (() => {
  const COLORS = ['#7e3ff2', '#c084fc', '#e254a8', '#e5484d', '#ff8a4c', '#f2b01e', '#22c58b', '#19c0e6', '#2f93d6', '#5d67ee'];
  const AUTO_LOCK_MS = 10 * 60 * 1000;
  const L = {
    lib: { categories: [], pages: [] },
    vault: { exists: false, unlocked: false, pages: [] },
    pending: [],
    layout: localStorage.getItem('db.link.layout') || 'grid',
    sort: localStorage.getItem('db.link.sort') || 'new',
    open: null,
    loaded: false,
  };
  let C = null;            // context from app.js: { api, icon, esc, toast, render, query }
  let lockTimer = null;
  let pendingKey = 0;

  const api = () => window.dotbase.link;
  const esc = (s) => C.esc(s);
  const ic = (n) => C.icon(n);
  const isWeb = (u) => /^https?:\/\//.test(u);
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
  const size = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
  const catById = (id) => L.lib.categories.find((c) => c.id === id);
  const isSecret = (p) => p && p.category === 'secret';
  const pageById = (id) => L.lib.pages.find((p) => p.id === id) || L.vault.pages.find((p) => p.id === id);
  const fail = (e) => C.toast('link', 'Link', String(e && e.message || e));
  function ago(sec) {
    const d = Date.now() / 1000 - sec;
    if (d < 60) return 'just now';
    if (d < 3600) return Math.floor(d / 60) + ' min ago';
    if (d < 86400) return Math.floor(d / 3600) + ' h ago';
    if (d < 86400 * 7) return Math.floor(d / 86400) + ' d ago';
    return new Date(sec * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function letterColor(s) { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return `hsl(${265 + (h % 70)}, 60%, 50%)`; }
  function fav(p, cls = 'lk-fav') {
    if (p.favicon) return `<img class="${cls}" src="${esc(p.favicon)}" alt="">`;
    const h = host(p.url) || p.title;
    return `<div class="${cls} letter" style="background:${letterColor(h)}">${esc(h[0] || '?')}</div>`;
  }

  /* ---------- data ---------- */
  async function load() {
    try {
      const [lib, vs] = await Promise.all([api().library(), api().vaultStatus()]);
      L.lib = lib;
      L.vault.exists = vs.exists;
      L.vault.unlocked = vs.unlocked;
      L.vault.pages = vs.unlocked ? await api().vaultPages() : [];
      L.loaded = true;
    } catch (e) { console.error(e); }
  }
  function replace(p) {
    const list = isSecret(p) ? L.vault.pages : L.lib.pages;
    const i = list.findIndex((x) => x.id === p.id);
    if (i >= 0) list[i] = p; else list.unshift(p);
  }
  const rerender = () => C && C.render();
  async function patch(id, patch) {
    try { const p = await api().update(id, patch); replace(p); rerender(); if (L.open === id) readerUpdate(); return p; } catch (e) { fail(e); }
  }

  /* ---------- auto lock ---------- */
  function touch() {
    if (!L.vault.unlocked) return;
    clearTimeout(lockTimer);
    lockTimer = setTimeout(() => lock(true), AUTO_LOCK_MS);
  }
  ['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, touch, { passive: true }));
  async function lock(auto) {
    clearTimeout(lockTimer);
    await api().vaultLock().catch(() => {});
    L.vault.unlocked = false; L.vault.pages = [];
    if (L.open && !L.lib.pages.some((p) => p.id === L.open)) closeReader();
    if (auto) C.toast('link', 'Secret locked', 'Locked after 10 minutes of inactivity');
    rerender();
  }

  /* ---------- sidebar ---------- */
  function tabs() {
    return [
      ['all', 'All pages', 'layers'],
      ['fav', 'Favorites', 'starAz'],
      ['recent', 'Recently opened', 'clock'],
      ['none', 'Unsorted', 'inbox'],
      ['secret', 'Secret', 'lock'],
      ...L.lib.categories.map((c) => ['c:' + c.id, c.name, 'bookmark', c.color]),
    ];
  }
  function counts() {
    const P = L.lib.pages;
    const o = {
      all: P.length, fav: P.filter((p) => p.favorite).length, recent: P.filter((p) => p.opened_at > 0).length || null,
      none: P.filter((p) => !p.category || !catById(p.category)).length, secret: L.vault.unlocked ? L.vault.pages.length : null,
    };
    for (const c of L.lib.categories) o['c:' + c.id] = P.filter((p) => p.category === c.id).length;
    return o;
  }
  function homeCount() { return `${L.lib.pages.length} pages`; }
  function sideFoot() {
    return `<button class="ghost-btn" data-lk="newcat">${ic('plus')}New category</button>
      <button class="ghost-btn" data-lk="browser">${ic('incognito')}Private browser</button>
      <button class="ghost-btn" data-lk="import">${ic('upload')}Import HTML file</button>
      <button class="ghost-btn" data-lk="folder">${ic('folder')}Open folder</button>`;
  }
  function bindSidebar(side) {
    side.querySelectorAll('[data-lk]').forEach((b) => b.onclick = () => action(b.dataset.lk));
    side.querySelector('.side-label')?.insertAdjacentHTML('afterend', '');
    side.querySelectorAll('.tab[data-tab^="c:"]').forEach((b) => b.oncontextmenu = (e) => {
      e.preventDefault();
      const id = b.dataset.tab.slice(2);
      menu(e.clientX, e.clientY, [
        { icon: 'pencil', text: 'Edit category', run: () => categoryModal(id) },
        { icon: 'trash', text: 'Delete category', run: () => deleteCategory(id) },
      ]);
    });
    // Drop a card on a category, Unsorted, Favorites or Secret.
    side.ondragover = (e) => {
      const t = e.target.closest('.tab[data-tab^="c:"], .tab[data-tab="none"], .tab[data-tab="fav"], .tab[data-tab="secret"]');
      side.querySelectorAll('.lk-drop').forEach((x) => x !== t && x.classList.remove('lk-drop'));
      if (t && e.dataTransfer.types.includes('text/dotlink')) { e.preventDefault(); t.classList.add('lk-drop'); }
    };
    side.ondragleave = (e) => e.target.closest('.lk-drop')?.classList.remove('lk-drop');
    side.ondrop = (e) => {
      side.querySelectorAll('.lk-drop').forEach((x) => x.classList.remove('lk-drop'));
      const t = e.target.closest('.tab'); const id = e.dataTransfer.getData('text/dotlink');
      if (!t || !id) return;
      e.preventDefault();
      const tab = t.dataset.tab, p = pageById(id);
      if (tab === 'secret') return toSecret(id);
      if (isSecret(p)) return;                           // secret pages only move out through the menu
      if (tab.startsWith('c:')) patch(id, { category: tab.slice(2) });
      else if (tab === 'none') patch(id, { category: '' });
      else if (tab === 'fav') patch(id, { favorite: true });
    };
  }
  function action(a, arg) {
    if (a === 'newcat') categoryModal(null);
    if (a === 'browser') openBrowser(arg || '');
    if (a === 'import') pickFiles();
    if (a === 'folder') api().openFolder().catch(fail);
  }

  /* ---------- list ---------- */
  function visible(tab, q) {
    let list;
    if (tab === 'secret') list = L.vault.pages.slice();
    else {
      list = L.lib.pages.slice();
      if (tab === 'fav') list = list.filter((p) => p.favorite);
      else if (tab === 'recent') list = list.filter((p) => p.opened_at > 0);
      else if (tab === 'none') list = list.filter((p) => !p.category || !catById(p.category));
      else if (tab.startsWith('c:')) list = list.filter((p) => p.category === tab.slice(2));
    }
    q = (q || '').trim().toLocaleLowerCase('tr');
    if (q) list = list.filter((p) => (p.title + ' ' + p.url + ' ' + (p.note || '')).toLocaleLowerCase('tr').includes(q));
    const sort = tab === 'recent' ? 'opened' : L.sort;
    const by = { new: (a, b) => b.saved_at - a.saved_at, old: (a, b) => a.saved_at - b.saved_at, title: (a, b) => a.title.localeCompare(b.title, 'tr'), opened: (a, b) => b.opened_at - a.opened_at, size: (a, b) => b.size - a.size }[sort];
    return list.sort(by);
  }
  function titleOf(tab) {
    if (tab === 'fav') return 'Favorites';
    if (tab === 'recent') return 'Recently opened';
    if (tab === 'none') return 'Unsorted';
    if (tab === 'secret') return 'Secret';
    if (tab.startsWith('c:')) return catById(tab.slice(2))?.name || 'Category';
    return 'All pages';
  }
  function catOptions(sel, withSecret) {
    return `<option value="">Unsorted</option>` + L.lib.categories.map((c) => `<option value="${esc(c.id)}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('')
      + (withSecret && L.vault.exists ? `<option value="secret" ${sel === 'secret' ? 'selected' : ''}>🔒 Secret</option>` : '');
  }
  function card(p) {
    const c = catById(p.category);
    return `<article class="lk-card" data-id="${esc(p.id)}" draggable="true">
      <div class="lk-top">${fav(p)}<div class="lk-meta"><div class="lk-title" title="${esc(p.title)}">${esc(p.title)}</div>
        <div class="lk-host">${esc(isWeb(p.url) ? host(p.url) : p.url)}</div></div></div>
      ${p.note ? `<div class="lk-note">${esc(p.note)}</div>` : ''}
      <div class="lk-foot">
        ${isSecret(p) ? `<span class="lk-chip secret">${ic('lock')}<span>Secret</span></span>` : c ? `<span class="lk-chip"><i style="background:${esc(c.color)}"></i><span>${esc(c.name)}</span></span>` : ''}
        <span>${ago(p.saved_at)}</span><span>· ${size(p.size)}</span><span class="grow"></span>
        <button class="lk-ib ${p.favorite ? 'on' : ''}" data-a="star" title="Favorite">${ic('starAz')}</button>
        <button class="lk-ib" data-a="more" title="More">${ic('more')}</button>
      </div></article>`;
  }
  function pendingCard(x) {
    return `<article class="lk-card pending ${x.error ? 'failed' : ''}" data-key="${x.key}">
      <div class="lk-top"><div class="lk-spin"></div><div class="lk-meta"><div class="lk-title">${x.error ? 'Could not save' : 'Saving…'}</div>
      <div class="lk-host">${esc(x.error || host(x.url))}</div></div></div>
      ${x.error ? `<div class="lk-foot"><span class="grow"></span><button class="btn" data-a="retry">Retry</button><button class="btn" data-a="dismiss">Dismiss</button></div>` : ''}</article>`;
  }

  /* ---------- render ---------- */
  function render(tab, root, ctx) {
    C = ctx;
    if (!L.loaded) { root.innerHTML = '<div class="lk-wrap"></div>'; load().then(rerender); return; }
    if (tab === 'secret' && !L.vault.unlocked) return renderLock(root);
    const list = visible(tab, C.query);
    const showPending = tab !== 'secret' && tab !== 'fav' && tab !== 'recent' && !C.query;
    const pend = showPending ? L.pending.filter((x) => tab === 'all' || (tab === 'none' ? !x.category : 'c:' + x.category === tab)) : [];
    const saveCat = tab === 'secret' ? 'secret' : tab.startsWith('c:') ? tab.slice(2) : (localStorage.getItem('db.link.cat') || '');
    root.innerHTML = `<div class="lk-wrap">
      <div class="page-head"><div><div class="eyebrow">${tab === 'secret' ? ic('lock') + ' Encrypted' : 'Link'}</div><h1>${esc(titleOf(tab))}</h1>
        <div class="sub">${list.length ? `${list.length} page${list.length > 1 ? 's' : ''}` : ''}${tab === 'secret' ? ' · locks itself after 10 minutes idle' : ''}</div></div>
        <div class="lk-tools">
          ${tab === 'secret' ? `<button class="btn" data-a="password">${ic('pencil')}Change password</button><button class="btn" data-a="lock">${ic('lock')}Lock</button>` : ''}
          <select class="sel lk-sort" data-a="sort">${[['new', 'Newest'], ['old', 'Oldest'], ['title', 'Title A–Z'], ['opened', 'Last opened'], ['size', 'Size']].map(([k, l]) => `<option value="${k}" ${L.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <div class="seg lk-seg"><button data-layout="grid" class="${L.layout === 'grid' ? 'on' : ''}" title="Cards">${ic('layers')}</button><button data-layout="list" class="${L.layout === 'list' ? 'on' : ''}" title="List">${ic('list')}</button></div>
        </div></div>
      <form class="lk-saver" autocomplete="off">
        ${ic('link')}<input class="lk-url" placeholder="Paste an address to save…" spellcheck="false">
        <select class="sel lk-cat">${catOptions(saveCat, true)}</select>
        <button type="button" class="btn lk-peek" title="Open in a private window">${ic('incognito')}</button>
        <button type="submit" class="btn primary">${ic('download')}Save</button>
      </form>
      <div class="lk-grid ${L.layout}">${pend.map(pendingCard).join('')}${list.map(card).join('')}</div>
      ${!list.length && !pend.length ? empty(tab) : ''}
    </div>`;
    bind(root, tab);
  }
  function empty(tab) {
    const q = (C.query || '').trim();
    const [t, h] = q ? ['No results', `Nothing matches “${esc(q)}”.`]
      : !L.lib.pages.length && tab === 'all' ? ['No saved pages yet', 'Paste an address above and press <b>Save</b>. The page is kept with its images and styles as a single file and opens without internet.']
      : tab === 'secret' ? ['Secret is empty', 'Save with the <b>🔒 Secret</b> category, or drag a card onto <b>Secret</b> in the sidebar. Pages here are encrypted on disk.']
      : ['Nothing here', 'Drag cards onto a category in the sidebar to sort them.'];
    return `<div class="empty"><div class="big">${ic(tab === 'secret' ? 'lock' : 'link')}</div><h3>${t}</h3><p>${h}</p></div>`;
  }
  function renderLock(root) {
    const setup = !L.vault.exists;
    root.innerHTML = `<div class="lk-wrap"><div class="lk-lock">
      <div class="lk-lock-ic">${ic('lock')}</div>
      <h2>${setup ? 'Set up Secret' : 'Secret is locked'}</h2>
      <p>${setup ? 'Pages in Secret are encrypted on disk with your password: their content, titles and addresses. <b>If you forget the password, they cannot be recovered.</b>' : 'Enter your password to open your secret pages.'}</p>
      <form class="lk-lock-form" autocomplete="off">
        <input type="password" class="lk-pw" placeholder="Password" autofocus>
        ${setup ? '<input type="password" class="lk-pw2" placeholder="Repeat password">' : ''}
        <button class="btn primary" type="submit">${setup ? 'Create' : 'Unlock'}</button>
      </form>
      <div class="lk-lock-err"></div></div></div>`;
    const f = root.querySelector('.lk-lock-form'), err = root.querySelector('.lk-lock-err');
    setTimeout(() => root.querySelector('.lk-pw')?.focus(), 30);
    f.onsubmit = async (e) => {
      e.preventDefault();
      const pw = root.querySelector('.lk-pw').value;
      if (setup && pw !== root.querySelector('.lk-pw2').value) { err.textContent = 'The passwords do not match'; return; }
      const btn = f.querySelector('button'); btn.disabled = true; btn.textContent = setup ? 'Creating…' : 'Unlocking…'; err.textContent = '';
      try {
        L.vault.pages = setup ? await api().vaultSetup(pw) : await api().vaultUnlock(pw);
        L.vault.exists = true; L.vault.unlocked = true; touch();
        rerender();
      } catch (e2) {
        err.textContent = String(e2); btn.disabled = false; btn.textContent = setup ? 'Create' : 'Unlock';
        const i = root.querySelector('.lk-pw'); i.select(); i.focus();
      }
    };
  }

  function bind(root, tab) {
    const form = root.querySelector('.lk-saver');
    const input = form.querySelector('.lk-url');
    const cat = form.querySelector('.lk-cat');
    cat.onchange = () => { if (cat.value !== 'secret') localStorage.setItem('db.link.cat', cat.value); };
    form.onsubmit = (e) => { e.preventDefault(); input.value.split(/\s+/).filter(Boolean).forEach((u) => save(u, cat.value)); input.value = ''; };
    form.querySelector('.lk-peek').onclick = () => input.value.trim() ? openPrivate(input.value.trim()) : input.focus();
    root.querySelector('[data-a="sort"]').onchange = (e) => { L.sort = e.target.value; localStorage.setItem('db.link.sort', L.sort); rerender(); };
    root.querySelectorAll('[data-layout]').forEach((b) => b.onclick = () => { L.layout = b.dataset.layout; localStorage.setItem('db.link.layout', L.layout); rerender(); });
    root.querySelector('[data-a="lock"]')?.addEventListener('click', () => lock(false));
    root.querySelector('[data-a="password"]')?.addEventListener('click', passwordModal);
    const grid = root.querySelector('.lk-grid');
    grid.onclick = (e) => {
      const pend = e.target.closest('.lk-card.pending');
      if (pend) {
        const x = L.pending.find((y) => y.key === +pend.dataset.key), a = e.target.closest('[data-a]')?.dataset.a;
        if (x && a) { L.pending = L.pending.filter((y) => y !== x); a === 'retry' ? save(x.url, x.category) : rerender(); }
        return;
      }
      const el = e.target.closest('.lk-card'); if (!el) return;
      const p = pageById(el.dataset.id), a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'star') patch(p.id, { favorite: !p.favorite });
      else if (a === 'more') { const r = e.target.closest('button').getBoundingClientRect(); pageMenu(p, r.right - 230, r.bottom + 6); }
      else openReader(p.id);
    };
    grid.oncontextmenu = (e) => { const el = e.target.closest('.lk-card:not(.pending)'); if (!el) return; e.preventDefault(); pageMenu(pageById(el.dataset.id), e.clientX, e.clientY); };
    grid.ondragstart = (e) => { const el = e.target.closest('.lk-card[data-id]'); if (!el) return; e.dataTransfer.setData('text/dotlink', el.dataset.id); el.classList.add('dragging'); };
    grid.ondragend = (e) => e.target.closest('.lk-card')?.classList.remove('dragging');
  }

  /* ---------- actions ---------- */
  async function save(url, category) {
    url = url.trim(); if (!url) return;
    if (category === 'secret' && !L.vault.unlocked) { C.toast('link', 'Secret is locked', 'Unlock Secret first, then save there'); return; }
    const x = { key: ++pendingKey, url, category: category || '' };
    L.pending.unshift(x); rerender();
    try {
      const p = await api().save(url, category || null);
      L.pending = L.pending.filter((y) => y !== x); replace(p);
      C.toast('link', isSecret(p) ? 'Saved to Secret' : 'Page saved', p.title);
    } catch (e) { x.error = String(e); }
    rerender();
  }
  async function refresh(id) {
    C.toast('link', 'Refreshing', 'Downloading the page again…');
    try {
      const p = await api().refresh(id); replace(p); rerender();
      if (L.open === id) { readerUpdate(); document.querySelector('.lk-reader iframe').src = frameSrc(p); }
      C.toast('link', 'Page updated', p.title);
    } catch (e) { fail(e); }
  }
  async function openPrivate(url) {
    try { const where = await api().openPrivate(url); C.toast('link', 'Private window', where === 'system' ? 'Opened in your browser\'s private window' : 'Opened in the private Link browser'); } catch (e) { fail(e); }
  }
  async function openBrowser(url) { try { await api().openBrowser(url || 'https://duckduckgo.com'); } catch (e) { fail(e); } }
  // Surf runs on the computer only. Pages from Secret go to a private Surf window.
  const hasSurf = () => document.documentElement.dataset.platform !== 'ios';
  async function openSurf(p) {
    try { await api().openSurf(p.url, isSecret(p)); C.toast('link', 'Surf', isSecret(p) ? 'Opened in a private Surf window' : 'Opened with Surf'); } catch (e) { fail(e); }
  }
  async function toSecret(id) {
    if (!L.vault.exists) { C.toast('link', 'Secret', 'Set up Secret first: open it in the sidebar'); return; }
    if (!L.vault.unlocked) { C.toast('link', 'Secret is locked', 'Unlock Secret first'); return; }
    try {
      const p = await api().vaultMoveIn(id);
      L.lib.pages = L.lib.pages.filter((x) => x.id !== id); L.vault.pages = [p, ...L.vault.pages.filter((x) => x.id !== id)];
      C.toast('link', 'Moved to Secret', p.title); rerender();
    } catch (e) { fail(e); }
  }
  async function fromSecret(id) {
    try {
      const p = await api().vaultMoveOut(id);
      L.vault.pages = L.vault.pages.filter((x) => x.id !== id); L.lib.pages = [p, ...L.lib.pages.filter((x) => x.id !== id)];
      C.toast('link', 'Moved out of Secret', p.title); rerender();
      if (L.open === id) readerUpdate();
    } catch (e) { fail(e); }
  }
  function pickFiles() {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.html,.htm,.mhtml,.mht'; inp.multiple = true;
    inp.onchange = async () => {
      for (const f of inp.files) {
        try { const p = await api().importFile(f.name, await f.text(), localStorage.getItem('db.link.cat') || null); replace(p); C.toast('link', 'Imported', p.title); } catch (e) { fail(e); }
      }
      rerender();
    };
    inp.click();
  }

  /* ---------- reader ---------- */
  const frameSrc = (p) => `dotlink://localhost/${encodeURIComponent(p.id)}?v=${p.saved_at}`;
  function openReader(id) {
    const p = pageById(id); if (!p) return;
    closeReader();
    L.open = id;
    const ov = document.createElement('div');
    ov.className = 'overlay lk-reader';
    ov.innerHTML = `<header>
      <button class="icon-btn" data-r="close" title="Back (Esc)">${ic('left')}</button>
      <span class="lk-rfav"></span>
      <div class="lk-rmeta"><h3></h3><div class="lk-rurl"></div></div>
      <select class="sel lk-rcat"></select>
      ${hasSurf() ? `<button class="btn lk-surf" data-r="surf" title="Open the original with Surf">${ic('surf')}<span>Open with Surf</span></button>` : ''}
      <button class="icon-btn" data-r="star" title="Favorite (F)">${ic('starAz')}</button>
      <button class="icon-btn" data-r="private" title="Open the original in a private window">${ic('incognito')}</button>
      <button class="icon-btn" data-r="browser" title="Open in the private Link browser">${ic('globe')}</button>
      <button class="icon-btn" data-r="refresh" title="Download again">${ic('refresh')}</button>
      <button class="icon-btn lk-danger" data-r="delete" title="Delete">${ic('trash')}</button>
    </header><iframe sandbox="allow-popups" referrerpolicy="no-referrer"></iframe>`;
    ov._close = closeReader;
    document.body.appendChild(ov);
    ov.querySelector('iframe').src = frameSrc(p);
    ov.querySelector('.lk-rcat').onchange = (e) => patch(L.open, { category: e.target.value });
    ov.onclick = (e) => {
      const b = e.target.closest('[data-r]'); if (!b) return;
      const q = pageById(L.open); if (!q) return;
      const r = b.dataset.r;
      if (r === 'close') closeReader();
      if (r === 'star') patch(q.id, { favorite: !q.favorite });
      if (r === 'surf') openSurf(q);
      if (r === 'private') openPrivate(q.url);
      if (r === 'browser') openBrowser(q.url);
      if (r === 'refresh') refresh(q.id);
      if (r === 'delete') deletePage(q.id);
    };
    readerUpdate();
    patch(id, { opened: true });
  }
  function readerUpdate() {
    const ov = document.querySelector('.lk-reader'), p = pageById(L.open);
    if (!ov) return;
    if (!p) return closeReader();
    ov.querySelector('h3').textContent = p.title;
    ov.querySelector('.lk-rurl').textContent = p.url;
    ov.querySelector('.lk-rfav').innerHTML = fav(p);
    const sel = ov.querySelector('.lk-rcat');
    sel.innerHTML = isSecret(p) ? '<option>🔒 Secret</option>' : catOptions(p.category || '', false);
    sel.disabled = isSecret(p);
    ov.querySelector('[data-r="star"]').classList.toggle('lk-on', p.favorite);
    ['surf', 'private', 'browser', 'refresh'].forEach((k) => { const b = ov.querySelector(`[data-r="${k}"]`); if (b) b.disabled = !isWeb(p.url); });
  }
  function closeReader() {
    L.open = null;
    document.querySelectorAll('.lk-reader').forEach((o) => { o.querySelector('iframe').src = 'about:blank'; o.remove(); });
  }
  document.addEventListener('keydown', (e) => {
    if (!L.open || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
    if (e.key.toLowerCase() === 'f' && !e.ctrlKey) { const p = pageById(L.open); patch(p.id, { favorite: !p.favorite }); }
  });
  // Pasting a link anywhere in Link (outside a field) puts it into the save box.
  document.addEventListener('paste', (e) => {
    if (document.body.dataset.cat !== 'link' || L.open || ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
    const t = e.clipboardData.getData('text').trim(), inp = document.querySelector('.lk-url');
    if (!t || !inp) return;
    e.preventDefault(); inp.value = t; inp.focus();
  });

  /* ---------- menus & modals ---------- */
  function menu(x, y, items) {
    document.querySelectorAll('.menu').forEach((m) => m.remove());
    const m = document.createElement('div'); m.className = 'menu lk-menu';
    m.innerHTML = items.map((it, i) => it === '-' ? '<hr>' : it.label ? `<div class="lbl">${esc(it.label)}</div>`
      : `<button data-i="${i}" class="${it.danger ? 'lk-danger' : ''}">${it.icon ? ic(it.icon) : `<i class="lk-dot" style="background:${esc(it.dot)}"></i>`}${esc(it.text)}</button>`).join('');
    document.body.appendChild(m);
    m.style.left = Math.max(8, Math.min(x, innerWidth - m.offsetWidth - 8)) + 'px';
    m.style.top = Math.max(8, Math.min(y, innerHeight - m.offsetHeight - 8)) + 'px';
    m.onclick = (e) => { const b = e.target.closest('button[data-i]'); if (!b) return; m.remove(); items[+b.dataset.i].run(); };
    setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }), 0);
  }
  function pageMenu(p, x, y) {
    const web = isWeb(p.url), sec = isSecret(p);
    menu(x, y, [
      { icon: 'bookOpen', text: 'Open saved page', run: () => openReader(p.id) },
      ...(web && hasSurf() ? [{ icon: 'surf', text: 'Open with Surf', run: () => openSurf(p) }] : []),
      ...(web ? [{ icon: 'incognito', text: 'Open original privately', run: () => openPrivate(p.url) },
        { icon: 'globe', text: 'Open in private Link browser', run: () => openBrowser(p.url) }] : []),
      '-',
      { icon: 'starAz', text: p.favorite ? 'Remove from favorites' : 'Add to favorites', run: () => patch(p.id, { favorite: !p.favorite }) },
      { icon: 'pencil', text: 'Title and note…', run: () => editModal(p.id) },
      ...(web ? [{ icon: 'refresh', text: 'Download again', run: () => refresh(p.id) },
        { icon: 'copy', text: 'Copy address', run: () => navigator.clipboard.writeText(p.url).then(() => C.toast('link', 'Copied', p.url)) }] : []),
      '-',
      ...(sec ? [{ icon: 'lock', text: 'Move out of Secret', run: () => fromSecret(p.id) }] : [
        { icon: 'lock', text: 'Move to Secret', run: () => toSecret(p.id) },
        { label: 'Move to category' },
        ...L.lib.categories.filter((c) => c.id !== p.category).map((c) => ({ dot: c.color, text: c.name, run: () => patch(p.id, { category: c.id }) })),
        ...(p.category ? [{ icon: 'inbox', text: 'Unsorted', run: () => patch(p.id, { category: '' }) }] : []),
      ]),
      '-',
      { icon: 'trash', text: 'Delete', danger: true, run: () => deletePage(p.id) },
    ]);
  }
  function modal({ title, sub = '', body = '', ok = 'OK', danger = false, onOpen, onOk }) {
    const bg = document.createElement('div'); bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal"><h2>${esc(title)}</h2>${sub ? `<div class="sub">${sub}</div>` : ''}${body}
      <div class="lk-merr"></div><div class="actions"><button class="btn" data-c>Cancel</button><button class="btn primary ${danger ? 'lk-danger-btn' : ''}" data-ok>${esc(ok)}</button></div></div>`;
    document.body.appendChild(bg);
    const close = () => bg.remove();
    bg.querySelector('[data-c]').onclick = close;
    bg.onclick = (e) => { if (e.target === bg) close(); };
    const okBtn = bg.querySelector('[data-ok]');
    okBtn.onclick = async () => {
      okBtn.disabled = true;
      try { if ((await onOk?.(bg)) !== false) close(); } catch (e) { bg.querySelector('.lk-merr').textContent = String(e); }
      okBtn.disabled = false;
    };
    bg.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') okBtn.click(); });
    onOpen?.(bg);
  }
  function deletePage(id) {
    const p = pageById(id);
    modal({ title: 'Delete this page?', sub: `<b>${esc(p.title)}</b> and its saved file will be deleted for good. This cannot be undone.`, ok: 'Delete', danger: true,
      onOk: async () => {
        await api().delete(id);
        L.lib.pages = L.lib.pages.filter((x) => x.id !== id); L.vault.pages = L.vault.pages.filter((x) => x.id !== id);
        if (L.open === id) closeReader();
        rerender();
      } });
  }
  function editModal(id) {
    const p = pageById(id);
    modal({ title: 'Title and note', body: `<div class="field"><label>Title</label><input class="m-title" value="${esc(p.title)}"></div>
      <div class="field"><label>Note</label><textarea class="m-note lk-textarea" rows="3" placeholder="Optional">${esc(p.note || '')}</textarea></div>`, ok: 'Save',
      onOpen: (bg) => { const i = bg.querySelector('.m-title'); i.focus(); i.select(); },
      onOk: (bg) => patch(id, { title: bg.querySelector('.m-title').value, note: bg.querySelector('.m-note').value }) });
  }
  function categoryModal(id) {
    const c = id ? catById(id) : null;
    let color = c?.color || COLORS[L.lib.categories.length % COLORS.length];
    modal({ title: c ? 'Edit category' : 'New category',
      body: `<div class="field"><label>Name</label><input class="m-name" maxlength="40" value="${esc(c?.name || '')}" placeholder="e.g. Recipes"></div>
        <div class="field"><label>Color</label><div class="lk-swatches">${COLORS.map((x) => `<button class="lk-sw ${x === color ? 'on' : ''}" data-c="${x}" style="background:${x}"></button>`).join('')}</div></div>`,
      ok: c ? 'Save' : 'Create',
      onOpen: (bg) => {
        bg.querySelector('.m-name').focus();
        bg.querySelectorAll('.lk-sw').forEach((s) => s.onclick = () => { color = s.dataset.c; bg.querySelectorAll('.lk-sw').forEach((x) => x.classList.toggle('on', x === s)); });
      },
      onOk: async (bg) => {
        const cat = await api().saveCategory(id, bg.querySelector('.m-name').value, color);
        const i = L.lib.categories.findIndex((x) => x.id === cat.id);
        if (i >= 0) L.lib.categories[i] = cat; else L.lib.categories.push(cat);
        rerender();
      } });
  }
  function deleteCategory(id) {
    const c = catById(id), n = L.lib.pages.filter((p) => p.category === id).length;
    modal({ title: 'Delete category?', sub: `<b>${esc(c.name)}</b> will be deleted.${n ? ` Its ${n} page${n > 1 ? 's stay' : ' stays'} in Unsorted.` : ''}`, ok: 'Delete', danger: true,
      onOk: async () => {
        await api().deleteCategory(id);
        L.lib.categories = L.lib.categories.filter((x) => x.id !== id);
        L.lib.pages.forEach((p) => { if (p.category === id) p.category = null; });
        if (window.S && S.tab.link === 'c:' + id) S.tab.link = 'all';
        rerender();
      } });
  }
  function passwordModal() {
    modal({ title: 'Change Secret password', sub: 'Your pages stay as they are; only the password that opens them changes.',
      body: `<div class="field"><label>Current password</label><input type="password" class="m-old"></div>
        <div class="field"><label>New password</label><input type="password" class="m-new"></div>
        <div class="field"><label>Repeat new password</label><input type="password" class="m-new2"></div>`, ok: 'Change',
      onOpen: (bg) => bg.querySelector('.m-old').focus(),
      onOk: async (bg) => {
        const n = bg.querySelector('.m-new').value;
        if (n !== bg.querySelector('.m-new2').value) throw 'The new passwords do not match';
        await api().vaultChangePassword(bg.querySelector('.m-old').value, n);
        C.toast('link', 'Password changed', 'Use the new password next time');
      } });
  }

  // Pages saved from a mini browser window.
  window.dotbase?.onEvent?.('link-changed', async () => { await load(); if (document.body.dataset.cat === 'link' || document.body.dataset.cat === 'home') rerender(); });
  load().then(() => { if (document.body.dataset.cat === 'home') rerender(); });

  return { tabs, counts, homeCount, sideFoot, bindSidebar, render, action, setContext: (ctx) => { C = ctx; } };
})();
