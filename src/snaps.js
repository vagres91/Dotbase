// ================= Snap apps in the DotBase Store =================
// The Snap Store's apps next to DotBase's own, through snapd (snaps.rs). store.js owns the page,
// the busy / progress / error state (T) and calls in here. No snapd = the "Snap apps" tab offers to
// add it; no Linux = nothing of this shows.
const SnapApps = ({ T, ctx, api, progressBar }) => {
  const N = { status: null, inst: {}, ups: {}, cats: [], cat: 'featured', lists: {}, known: {}, open: null, timer: null };
  const ic = (n) => ctx().icon(n);
  const esc = (s) => ctx().esc(s == null ? '' : s);
  const LABEL = {
    featured: 'Featured', productivity: 'Productivity', social: 'Social', games: 'Games', 'music-and-audio': 'Music', 'photo-and-video': 'Photo & video',
    development: 'Development', education: 'Education', utilities: 'Utilities', entertainment: 'Entertainment', 'art-and-design': 'Art & design',
    'books-and-reference': 'Books', 'news-and-weather': 'News & weather', science: 'Science', finance: 'Finance', 'health-and-fitness': 'Health',
    personalisation: 'Look & feel', security: 'Security', 'devices-and-iot': 'Devices', 'server-and-cloud': 'Server & cloud',
  };
  const key = (name) => `snap:${name}`;
  const SETUP = key('+setup');
  const ready = () => !!(N.status && N.status.ready);
  const query = () => String((ctx() && ctx().query) || '').trim();
  const searching = () => ready() && query().length > 1;
  const installed = () => Object.values(N.inst);
  const updates = () => Object.values(N.ups).filter((s) => N.inst[s.name]);
  const redraw = () => { const v = ctx() && ctx().view; if (v === 'store' || v === 'home') ctx().render(); };
  const remember = (list) => { for (const s of list) N.known[s.name] = s; return list; };
  const byName = (list) => Object.fromEntries(remember(list).map((s) => [s.name, s]));

  // ---------- data ----------
  async function refresh() {
    N.lists = {};
    try {
      N.status = api() ? await api().status() : null;
      if (!ready()) { N.inst = {}; N.ups = {}; return; }
      N.inst = byName(await api().installed());
    } catch (e) { console.warn(e); return; }
    // These two ask the Snap Store, so the page doesn't wait for them.
    checkUpdates();
    if (!N.cats.length) api().categories().then((c) => { N.cats = c; redraw(); }).catch(() => {});
  }
  function checkUpdates() {
    return api().updates().then((u) => { N.ups = Object.fromEntries(u.map((s) => [s.name, s])); redraw(); }).catch((e) => console.warn(e));
  }
  /** The list for a search text or a category: what is known now; the rest loads and redraws. */
  function list(text, cat) {
    const id = text ? 'q:' + text.toLowerCase() : 'c:' + cat;
    if (N.lists[id]) return N.lists[id];
    const load = () => {
      const l = N.lists[id] = { items: [], loading: true };
      api().find(text, text ? '' : cat).then((r) => { l.items = remember(r); }, (e) => { l.error = String(e); }).then(() => { l.loading = false; redraw(); });
    };
    clearTimeout(N.timer);
    if (!text) { load(); return N.lists[id]; }
    N.timer = setTimeout(() => { if (query() === text && !N.lists[id]) load(); }, 350);     // once typing stops
    return { items: [], loading: true };
  }

  // ---------- actions ----------
  async function act(s, what) {
    const k = key(s.name);
    if (T.busy[k]) return;
    delete T.err[k];
    const C = ctx();
    try {
      if (what === 'open') return await api().open(s.name);
      if (what === 'remove' && !(await C.api.confirm(`Remove ${s.title} from this computer?`))) return;
      const trust = () => C.api.confirm(`${s.title} needs full access to this computer, like a normal program. Install it only if you trust its maker${s.publisher ? ` (${s.publisher})` : ''}. Continue?`);
      let classic = what === 'install' && s.classic;
      if (classic && !(await trust())) return;
      const run = async () => {
        T.busy[k] = { install: 'Installing…', refresh: 'Updating…', remove: 'Removing…' }[what]; T.prog[k] = { phase: 'install' }; redraw();
        return api().change(k, s.name, what, classic);
      };
      let r = await run();
      if (!r.ok && r.kind === 'snap-needs-classic' && !classic) {
        if (!(await trust())) return;
        classic = true; r = await run();
      }
      if (!r.ok) throw new Error(r.message);
      if (what !== 'install') delete N.ups[s.name];
      C.toast('store', { install: 'Installed', refresh: 'Updated', remove: 'Removed' }[what], s.title);
    } catch (e) {
      T.err[k] = String(e && e.message ? e.message : e);
      C.toast('store', 'Didn\'t work', T.err[k].split('\n')[0]);
    } finally {
      delete T.busy[k]; delete T.prog[k];
      if (what !== 'open') {
        try { N.inst = byName(await api().installed()); } catch (e) { console.warn(e); }
      }
      redraw();
    }
  }
  async function updateAll() { for (const s of updates()) await act(s, 'refresh'); }
  async function setup() {
    if (T.busy[SETUP]) return;
    delete T.err[SETUP];
    T.busy[SETUP] = 'Adding snap support… (the system asks for your password)'; T.prog[SETUP] = { phase: 'install' }; redraw();
    try { await api().setup(); ctx().toast('store', 'Snap apps are ready', 'Thousands of apps to choose from.'); }
    catch (e) { T.err[SETUP] = String(e); }
    delete T.busy[SETUP]; delete T.prog[SETUP];
    await refresh();
    redraw();
  }

  // ---------- views ----------
  const btn = (sn, s, label, icn, cls = '') => `<button class="st-btn ${cls}" data-sn="${sn}" data-name="${esc(s.name)}">${ic(icn)}${label}</button>`;
  function img(s, cls = '') {
    const src = s.icon || (N.inst[s.name] || {}).icon, letter = esc(s.title[0]);
    return `<div class="st-ic sn-ic ${cls}">${src ? `<img src="${esc(src)}" alt="" data-letter="${letter}">` : `<b>${letter}</b>`}</div>`;
  }
  const verified = (s) => ['verified', 'starred'].includes(s.validation) ? `<i class="sn-ok" title="Verified maker">${ic('check')}</i>` : '';
  const badge = (s) => N.ups[s.name] && N.inst[s.name] ? '<span class="st-badge upd">Update</span>' : N.inst[s.name] ? '<span class="st-badge ok">Installed</span>' : '';
  function mainButton(s) {
    const k = key(s.name), have = N.inst[s.name];
    if (T.busy[k]) return progressBar(k);
    if (have && N.ups[s.name]) return btn('refresh', s, 'Update', 'refresh', 'primary');
    if (have) return have.open ? btn('open', s, 'Open', 'external') : '';
    return btn('install', s, 'Install', 'download', 'primary');
  }
  function card(s) {
    return `<div class="st-card sn-card" data-open-snap="${esc(s.name)}">
      <div class="st-art">${img(s)}${badge(s)}</div>
      <div class="st-body">
        <div class="st-name"><h4>${esc(s.title)}</h4><span>${esc(s.publisher)}${verified(s)}</span></div>
        <p class="st-desc">${esc(s.summary)}</p>
        <div class="st-foot"><div class="st-chips"><span class="st-chip">${ic('globe')}Snap</span></div>${mainButton(s)}</div>
      </div></div>`;
  }
  /** Snap cards for the Store's own Installed and Updates tabs. */
  function cards(tab) {
    const q = query().toLowerCase();
    const from = tab === 'installed' ? installed() : tab === 'updates' ? updates() : [];
    return from.filter((s) => !q || [s.title, s.name, s.summary].some((x) => String(x || '').toLowerCase().includes(q))).map(card);
  }
  function grid(l, none) {
    if (l.error) return `<div class="empty"><div class="big">${ic('cloud')}</div><h3>Couldn't load snap apps</h3><p>${esc(l.error)}</p><button class="btn" data-sn="retry">${ic('refresh')}Try again</button></div>`;
    if (l.loading) return '<div class="st-loading"><div class="st-spin"></div>Asking the Snap Store…</div>';
    if (!l.items.length) return `<div class="empty"><div class="big">${ic('search')}</div><h3>${none}</h3></div>`;
    return `<div class="st-grid">${l.items.map(card).join('')}</div>`;
  }
  /** Under the DotBase apps when something is searched in "All". */
  function results() {
    if (!searching()) return '';
    return `<div class="section-title sn-more">From the Snap Store</div>${grid(list(query()), 'No snap apps found')}`;
  }
  function page() {
    const head = (sub) => `<div class="page-head"><div><div class="eyebrow">Store</div><h1>Snap apps</h1><div class="sub">${sub}</div></div>
      ${ready() ? `<div class="btn-row"><button class="btn" data-sv="refresh">${ic('refresh')}Refresh</button></div>` : ''}</div>`;
    if (!ready()) {
      const can = N.status && N.status.canSetup;
      return `${head('Not turned on yet')}<div class="st-set"><section class="st-box"><h3>${ic('globe')}Turn on snap apps</h3>
        <p>Get thousands more apps from the Snap Store, such as browsers, chat apps and games. This needs snapd, a small system service that installs them and keeps them up to date.</p>
        ${T.busy[SETUP] ? progressBar(SETUP) : can ? `<div class="st-btns"><button class="st-btn primary" data-sn="setup">${ic('download')}Turn on</button></div>` : `<div class="st-note">${ic('terminal')}<span>Install the "snapd" package with your system's package manager, then press Refresh list.</span></div>`}
        ${T.err[SETUP] ? `<pre class="st-err">${esc(T.err[SETUP])}</pre>` : ''}</section></div>`;
    }
    const q = searching() ? query() : '';
    const cats = ['featured', ...Object.keys(LABEL).filter((c) => c !== 'featured' && N.cats.includes(c))];
    return `${head(q ? `Results for “${esc(q)}”` : 'Search above, or pick a kind')}
      ${q ? '' : `<div class="sn-cats">${cats.map((c) => `<button class="${N.cat === c ? 'on' : ''}" data-sn-cat="${c}">${LABEL[c]}</button>`).join('')}</div>`}
      ${grid(list(q, N.cat), 'No snap apps found')}`;
  }
  function detail() {
    const s = { ...N.known[N.open], ...pick(N.inst[N.open]) }, have = N.inst[s.name], up = have && N.ups[s.name], k = key(s.name);
    const latest = up ? up.version : (N.found(s.name) || s).version;
    const btns = T.busy[k] ? '' : have
      ? (up ? btn('refresh', s, 'Update', 'refresh', 'primary') : '') + (have.open ? btn('open', s, 'Open', 'external', up ? '' : 'primary') : '') + btn('remove', s, 'Remove', 'trash', 'danger')
      : btn('install', s, 'Install', 'download', 'primary');
    return `<div class="st-detail">
      <button class="st-back" data-sn="back">${ic('left')}Store</button>
      <div class="st-dhead sn-card">${img(s, 'big')}
        <div class="st-dtxt"><div class="eyebrow">Snap app</div><h1>${esc(s.title)}</h1><p>${esc(s.summary)}</p>
          <div class="st-chips"><span class="st-chip">${esc(s.publisher)}${verified(s)}</span>${badge(s)}</div></div></div>
      <div class="st-plats"><div class="st-plat">
        <div class="st-plat-h"><span class="st-plat-ic">${ic('monitor')}</span><div><b>Computer</b><span>Snap Store · ${esc(s.name)}</span></div>
          <div class="st-kv"><div><span>Latest</span><b>${esc(latest || '—')}</b></div><div><span>Installed</span><b>${esc(have ? have.version || 'yes' : '—')}</b></div></div></div>
        ${progressBar(k)}
        <div class="st-btns">${btns}</div>
        ${s.classic ? `<div class="st-note">${ic('shield')}<span>Has full access to this computer, like a normal program.</span></div>` : `<div class="st-note">${ic('shield')}<span>Runs in its own closed space, apart from the system.</span></div>`}
        ${have ? `<div class="st-note">${ic('refresh')}<span>Snap apps also update by themselves in the background.${have.open ? '' : ' This one has no window: it is used from the terminal or by the system.'}</span></div>` : ''}
        ${T.err[k] ? `<pre class="st-err">${esc(T.err[k])}</pre>` : ''}
      </div></div>
      ${(s.shots || []).length ? `<div class="sn-shots">${s.shots.map((u) => `<img src="${esc(u)}" alt="" loading="lazy">`).join('')}</div>` : ''}
      ${s.description ? `<div class="st-notes"><h3>About</h3><pre>${esc(s.description)}</pre></div>` : ''}
    </div>`;
  }
  // The installed copy knows less about looks than the Snap Store does: only fill in what it has.
  const pick = (s) => Object.fromEntries(Object.entries(s || {}).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length)));
  N.found = (name) => Object.values(N.lists).flatMap((l) => l.items).find((s) => s.name === name);

  function bind(el) {
    el.querySelectorAll('[data-open-snap]').forEach((c) => c.onclick = (e) => {
      if (e.target.closest('button, a')) return;
      N.open = c.dataset.openSnap; redraw(); const m = document.getElementById('main'); if (m) m.scrollTop = 0;
    });
    el.querySelectorAll('[data-sn-cat]').forEach((b) => b.onclick = () => { N.cat = b.dataset.snCat; redraw(); });
    el.querySelectorAll('[data-sn]').forEach((b) => b.onclick = (e) => {
      e.stopPropagation();
      const w = b.dataset.sn;
      if (w === 'back') { N.open = null; redraw(); }
      else if (w === 'setup') setup();
      else if (w === 'retry') { N.lists = {}; redraw(); }
      else act(N.inst[b.dataset.name] || N.known[b.dataset.name], w);
    });
    el.querySelectorAll('img[data-letter]').forEach((i) => i.onerror = () => { const b = document.createElement('b'); b.textContent = i.dataset.letter; i.replaceWith(b); });
    el.querySelectorAll('.sn-shots img').forEach((i) => i.onerror = () => i.remove());
  }

  return {
    supported: () => !!(N.status && N.status.supported), searching, installed, updates, refresh, updateAll, cards, results, page, detail, bind,
    isOpen: () => !!(N.open && N.known[N.open]), close: () => { N.open = null; },
  };
};
