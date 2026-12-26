// ================= Linux apps in the DotBase Store =================
// Everything that is not DotBase's own: Flatpak (flatpaks.rs), Snap (snaps.rs), the system's packages,
// fonts and KDE add-ons (debs.rs). store.js owns the page and the busy / progress / error state (T).
// An app that is in both Flathub and the Snap Store shows once; its page lets you choose the source.
// Not on Linux: nothing of this shows.
const LinuxApps = ({ T, ctx, api, progressBar, own }) => {
  const N = { flatpak: {}, snap: {}, inst: {}, ups: {}, system: [], addons: [], fonts: null, lists: {}, known: {}, alts: {}, open: null, typed: '', timer: null };
  const ic = (n) => ctx().icon(n);
  const esc = (s) => ctx().esc(s == null ? '' : s);
  const SRC = { flatpak: { name: 'Flatpak', from: 'Flathub', icon: 'layers' }, snap: { name: 'Snap', from: 'the Snap Store', icon: 'bag' }, deb: { name: 'System', from: 'Debian', icon: 'cpu' } };
  // key, name, icon, Flathub list, Snap Store category, DotBase categories, groups (Flathub names)
  const CATS = [
    ['accessibility', 'Accessibility', 'person', ['topic', 'Accessibility'], '', []],
    ['development', 'Development', 'code', ['category', 'development'], 'development', [], { IDE: 'Editors', WebDevelopment: 'Web', Database: 'Databases', Debugger: 'Debuggers', RevisionControl: 'Version control' }],
    ['education', 'Education', 'edu', ['category', 'education'], 'education', ['education']],
    ['games', 'Games', 'gamepad', ['category', 'game'], 'games', [], { ActionGame: 'Action', AdventureGame: 'Adventure', ArcadeGame: 'Arcade', BoardGame: 'Board', CardGame: 'Cards', KidsGame: 'Kids', LogicGame: 'Puzzles', RolePlaying: 'Role-playing', Simulation: 'Simulation', SportsGame: 'Sports', StrategyGame: 'Strategy' }],
    ['graphics', 'Graphics', 'palette', ['category', 'graphics'], 'art-and-design', [], { '2DGraphics': 'Drawing', '3DGraphics': '3D', Photography: 'Photography', VectorGraphics: 'Vector', Viewer: 'Viewers' }],
    ['internet', 'Internet', 'globe', ['category', 'network'], 'social', [], { WebBrowser: 'Web browsers', Chat: 'Chat', InstantMessaging: 'Messages', Email: 'Mail', FileTransfer: 'Downloads', RemoteAccess: 'Remote access' }],
    ['multimedia', 'Multimedia', 'film', ['category', 'audiovideo'], 'music-and-audio', ['entertainment', 'tv'], { Music: 'Music', Player: 'Players', AudioVideoEditing: 'Editing', Recorder: 'Recording', TV: 'TV' }],
    ['office', 'Office', 'fileText', ['category', 'office'], 'productivity', ['productivity']],
    ['science', 'Science & Math', 'flask', ['category', 'science'], 'science', ['science'], { Astronomy: 'Astronomy', Math: 'Math', Chemistry: 'Chemistry', Physics: 'Physics', Biology: 'Biology', Electronics: 'Electronics' }],
    ['system', 'System', 'cpu', ['category', 'system'], 'security', []],
    ['utilities', 'Utilities', 'calc', ['category', 'utility'], 'utilities', []],
    ['addons', 'Application Addons', 'puzzle', ['addons', ''], '', []],
    ['fonts', 'Fonts', 'letter'],
    ['plasma', 'Plasma Addons', 'sparkles'],
  ].map(([id, name, icon, flat, snap, mine, groups]) => ({ id, name, icon, flat, snap, mine, groups }));

  // ---------- sources ----------
  const PREFS = 'db.storeSources';
  const prefs = (() => { try { return { first: 'flatpak', off: [], ...JSON.parse(localStorage.getItem(PREFS) || '{}') }; } catch (_) { return { first: 'flatpak', off: [] }; } })();
  const setPrefs = (p) => { Object.assign(prefs, p); try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch (_) { } };
  const supported = () => !!(N.flatpak.supported || N.snap.supported);
  const ready = (src) => !!N[src].ready;
  /** Can this source be browsed now? Flathub's list needs no flatpak: that comes with the first install. */
  const browse = (src) => !prefs.off.includes(src) && (src === 'flatpak' ? !!N.flatpak.supported : ready('snap'));

  const key = (s) => `${s.src}:${s.id}`;
  const SYSTEM = { src: 'deb', id: '+system', title: 'System packages' };
  const query = () => String((ctx() && ctx().query) || '').trim();
  const searching = () => supported() && query().length > 1;
  const installed = () => Object.values(N.inst).filter((s) => !s.part);
  const updates = () => [...Object.values(N.ups).filter((u) => N.inst[key(u)]).map((u) => ({ ...N.inst[key(u)], next: u.version })), ...(N.system.length ? [systemItem()] : [])];
  const systemItem = () => ({ ...SYSTEM, summary: `${N.system.length} ${N.system.length === 1 ? 'package' : 'packages'}: ${N.system.map((p) => p.name).join(', ')}` });
  const redraw = () => { const v = ctx() && ctx().view; if (v === 'store' || v === 'home') ctx().render(); };
  // The installed copy knows less about looks than the shops do: only fill in what it has.
  const filled = (s) => Object.fromEntries(Object.entries(s || {}).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length)));
  const remember = (list) => { for (const s of list) N.known[key(s)] = { ...N.known[key(s)], ...filled(s) }; return list; };

  // ---------- data ----------
  async function loadInstalled() {
    const lists = await Promise.all(['flatpak', 'snap'].map((src) => ready(src) ? api()[src].installed().catch((e) => { console.warn(e); return []; }) : []));
    N.inst = Object.fromEntries(remember(lists.flat()).map((s) => [key(s), s]));
  }
  async function refresh() {
    N.lists = {}; N.fonts = null;
    if (!api()) return;
    try {
      [N.flatpak, N.snap] = await Promise.all([api().flatpak.status(), api().snap.status()]);
      if (!supported()) return;
      await loadInstalled();
      N.addons = await api().system.addons().catch(() => []);
    } catch (e) { console.warn(e); return; }
    checkUpdates();       // asks the shops, so the page doesn't wait for it
  }
  async function checkUpdates() {
    const ask = (src) => ready(src) ? api()[src].updates().catch((e) => { console.warn(e); return []; }) : [];
    const [f, s, system] = await Promise.all([ask('flatpak'), ask('snap'), api().system.updates().catch(() => [])]);
    N.ups = Object.fromEntries([...f, ...s].map((u) => [key(u), u])); N.system = system;
    redraw();
  }
  /** One list of one source: what is known now; the rest loads and redraws. */
  function list(src, kind, value) {
    const id = `${src}|${kind}|${value.toLowerCase()}`;
    if (N.lists[id]) return N.lists[id];
    const l = N.lists[id] = { items: [], loading: true, page: 0, src };
    l.next = () => {
      l.loading = true; delete l.error;
      const got = src === 'flatpak' ? api().flatpak.find(kind, value, l.page + 1) : api().snap.find(kind === 'search' ? value : '', kind === 'search' ? '' : value).then((items) => ({ items, more: false }));
      return got.then((r) => { l.page++; l.more = r.more; l.items = [...l.items, ...remember(r.items)]; }, (e) => { l.error = String(e); l.more = false; }).then(() => { l.loading = false; redraw(); });
    };
    l.next();
    return l;
  }
  /** False while someone is still typing, so not every letter goes out to the shops. */
  function settled(text) {
    if (N.typed === text) return true;
    clearTimeout(N.timer);
    N.timer = setTimeout(() => { if (query() === text) { N.typed = text; redraw(); } }, 350);
    return false;
  }

  // ---------- the same app from two sources ----------
  const plain = (t) => String(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  function better(a, b) {
    const score = (s) => (N.inst[key(s)] ? 4 : 0) + (s.verified ? 2 : 0) + (s.src === prefs.first ? 1 : 0);
    return score(b) > score(a) ? b : a;
  }
  /** Takes turns between the lists; one card for each name. */
  function merge(lists) {
    const seen = new Map();
    for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) {
      const s = l[i]; if (!s) continue;
      const id = plain(s.title) || key(s), was = seen.get(id);
      if (!was) { seen.set(id, s); continue; }
      if (was.src === s.src) { seen.set(key(s), s); continue; }
      N.alts[key(was)] = key(s); N.alts[key(s)] = key(was);
      seen.set(id, better(was, s));
    }
    return [...seen.values()];
  }

  // ---------- actions ----------
  const DONE = { install: 'Installed', refresh: 'Updated', remove: 'Removed' };
  async function change(s, what, classic) {
    const k = key(s);
    if (s.src === 'snap') { const r = await api().snap.change(k, s.id, what, classic); if (!r.ok) throw Object.assign(new Error(r.message), { kind: r.kind }); }
    else if (s.src === 'flatpak') await api().flatpak.change(k, s.id, what, !!(N.inst[k] && N.inst[k].user));
    else if (s.id === SYSTEM.id) await api().system.upgrade();
    else await api().system.fontChange(s.id, what);
  }
  async function act(s, what) {
    const k = key(s), C = ctx();
    if (T.busy[k]) return;
    delete T.err[k];
    try {
      if (what === 'open') return await api()[s.src].open(s.id);
      if (what === 'remove' && !(await C.api.confirm(`Remove ${s.title} from this computer?`))) return;
      const trust = () => C.api.confirm(`${s.title} needs full access to this computer, like a normal program. Install it only if you trust its maker${s.publisher ? ` (${s.publisher})` : ''}. Continue?`);
      let classic = what === 'install' && !!s.classic;
      if (classic && !(await trust())) return;
      const run = () => {
        T.busy[k] = { install: 'Installing…', refresh: 'Updating…', remove: 'Removing…' }[what]; T.prog[k] = { phase: 'install' }; redraw();
        return change(s, what, classic);
      };
      try { await run(); } catch (e) {
        if (e.kind !== 'snap-needs-classic' || classic) throw e;
        if (!(await trust())) return;
        classic = true; await run();
      }
      if (what !== 'install') delete N.ups[k];
      C.toast('store', DONE[what], s.title);
    } catch (e) {
      T.err[k] = String(e && e.message ? e.message : e);
      C.toast('store', 'Didn\'t work', T.err[k].split('\n')[0]);
    } finally {
      if (what !== 'open') {
        if (s.src === 'deb') {
          if (s.id === SYSTEM.id) N.system = await api().system.updates().catch(() => N.system);
          else N.fonts = null;
        } else {
          if (!ready(s.src)) N[s.src] = await api()[s.src].status().catch(() => N[s.src]);      // the first install may have set it up
          await loadInstalled();
        }
      }
      delete T.busy[k]; delete T.prog[k];
      redraw();
    }
  }
  async function updateAll() { for (const s of updates()) await act(s, 'refresh'); }
  async function setup(src) {
    const k = `${src}:+setup`;
    if (T.busy[k]) return;
    delete T.err[k];
    T.busy[k] = 'Turning on… (the system asks for your password)'; T.prog[k] = { phase: 'install' }; redraw();
    try { await api()[src].setup(); ctx().toast('store', `${SRC[src].name} apps are ready`, ''); }
    catch (e) { T.err[k] = String(e); }
    delete T.busy[k]; delete T.prog[k];
    await refresh();
    redraw();
  }
  function show(k) {
    N.open = k;
    const s = N.known[k];
    if (s && s.src === 'flatpak' && s.description == null) {
      api().flatpak.detail(s.id).then((d) => remember([d]), () => { s.description = ''; }).then(() => { if (N.open === k) redraw(); });
    }
    redraw(); const m = document.getElementById('main'); if (m) m.scrollTop = 0;
  }

  // ---------- views ----------
  const btn = (sn, s, label, icn, cls = '') => `<button class="st-btn ${cls}" data-sn="${sn}" data-key="${esc(key(s))}">${ic(icn)}${label}</button>`;
  const letter = (s) => esc([...String(s.title || '?')][0]);
  function img(s, cls = '') {
    const src = s.icon || (N.inst[key(s)] || {}).icon;
    return `<div class="st-ic sn-ic ${cls}">${src ? `<img src="${esc(src)}" alt="" loading="lazy" data-letter="${letter(s)}">` : `<b>${letter(s)}</b>`}</div>`;
  }
  const maker = (s) => `${esc(s.publisher || '')}${s.verified ? `<i class="sn-ok" title="Verified maker">${ic('check')}</i>` : ''}`;
  const badge = (s) => !N.inst[key(s)] ? '' : N.ups[key(s)] ? '<span class="st-badge upd">Update</span>' : '<span class="st-badge ok">Installed</span>';
  function mainButton(s) {
    const k = key(s), have = N.inst[k];
    if (T.busy[k]) return progressBar(k);
    if (s.id === SYSTEM.id || (have && N.ups[k])) return btn('refresh', s, 'Update', 'refresh', 'primary');
    if (have) return have.open ? btn('open', s, 'Open', 'external') : '';
    return btn('install', s, 'Install', 'download', 'primary');
  }
  function sources(s) {
    const both = N.alts[key(s)] && !N.inst[key(s)] && SRC[N.known[N.alts[key(s)]].src];
    return [SRC[s.src], both].filter(Boolean).map((x) => `<span class="st-chip">${ic(x.icon)}${x.name}</span>`).join('');
  }
  function card(item) {
    const s = { ...N.known[key(item)], ...filled(item) };
    return `<div class="st-card sn-card" ${s.id === SYSTEM.id ? '' : `data-open-app-key="${esc(key(s))}"`}>
      <div class="st-art">${s.id === SYSTEM.id ? `<div class="st-ic">${ic('cpu')}</div>` : img(s)}${badge(s)}</div>
      <div class="st-body">
        <div class="st-name"><h4>${esc(s.title)}</h4><span>${s.next ? `${esc(s.version || '')} → ${esc(s.next)}` : maker(s)}</span></div>
        <p class="st-desc">${esc(s.summary)}</p>
        ${s.id === SYSTEM.id && T.err[key(s)] ? `<pre class="st-err">${esc(T.err[key(s)])}</pre>` : ''}
        <div class="st-foot"><div class="st-chips">${sources(s)}</div>${mainButton(s)}</div>
      </div></div>`;
  }
  const head = (title, sub, eyebrow = 'Store', extra = '') => `<div class="page-head"><div><div class="eyebrow">${esc(eyebrow)}</div><h1>${esc(title)}</h1><div class="sub">${esc(sub)}</div></div>${extra ? `<div class="btn-row">${extra}</div>` : ''}</div>`;
  const empty = (icon, title, text = '', button = '') => `<div class="empty"><div class="big">${ic(icon)}</div><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}${button}</div>`;
  const loading = (what) => `<div class="st-loading"><div class="st-spin"></div>${what}</div>`;
  const retry = () => `<button class="btn" data-sn="retry">${ic('refresh')}Try again</button>`;

  /** Cards of several lists as one grid. `mine`: ready-made cards of DotBase's own apps, shown first. */
  function grid(lists, { mine = [], limit = 0, none = 'No apps found' } = {}) {
    let items = merge(lists.map((l) => l.items));
    if (limit) items = items.slice(0, limit);
    const waiting = lists.some((l) => l.loading), failed = lists.filter((l) => l.error);
    const cards = [...mine, ...items.map(card)];
    const wrong = failed.length && (cards.length || waiting) ? `<div class="st-warn">${ic('cloud')}${failed.map((l) => `${SRC[l.src].name}: ${esc(l.error)}`).join(' · ')}</div>` : '';
    if (!cards.length) return waiting ? loading('Loading apps…') : failed.length ? empty('cloud', 'Couldn\'t load apps', failed.map((l) => l.error).join(' '), retry()) : empty('search', none);
    const more = lists.filter((l) => l.more && !l.loading);
    return `${wrong}<div class="st-grid">${cards.join('')}</div>${waiting ? loading('Loading more…') : !limit && more.length ? `<div class="sn-morebtn"><button class="btn" data-sn="more">${ic('plus')}Show more</button></div>` : ''}`;
  }
  let shown = [];       // the lists "Show more" goes on with
  const both = (flat, snap) => shown = [flat && browse('flatpak') && list('flatpak', ...flat), snap && browse('snap') && list('snap', 'category', snap)].filter(Boolean);
  const snapHint = () => N.snap.supported && !ready('snap') && !prefs.off.includes('snap') ? `<div class="st-note sn-hint">${ic('info')}<span>Snap apps are not turned on yet. <a data-sv="goto-settings">Turn them on in Settings</a></span></div>` : '';

  function results() {
    const q = query(), mine = own((a) => [a.name, a.description, a.category].some((x) => String(x || '').toLowerCase().includes(q.toLowerCase())));
    const wait = !settled(q);
    const lists = wait ? [{ items: [], loading: true }] : shown = ['flatpak', 'snap'].filter(browse).map((src) => list(src, 'search', q));
    return head(`“${q}”`, 'From every source', 'Search') + grid(lists, { mine }) + snapHint();
  }
  function home(hero) {
    const day = new Date(), iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    const part = (title, lists) => lists.length ? `<div class="section-title sn-part">${title}</div>${grid(lists, { limit: 8 })}` : '';
    const flat = browse('flatpak'), snap = browse('snap');
    return `${hero}${part('Most popular', flat ? [list('flatpak', 'popular', '')] : [])}
      ${part('Editor\'s choice', flat ? [list('flatpak', 'picks', iso)] : [])}
      ${part('Featured snaps', snap ? [list('snap', 'category', 'featured')] : [])}
      ${flat || snap ? '' : empty('layers', 'No app source is on', 'Turn on Flatpak or Snap in Settings.')}${snapHint()}`;
  }
  function fonts() {
    const q = query().toLowerCase();
    if (!N.fonts) {
      N.fonts = { loading: true, items: [] };
      api().system.fonts().then((f) => { N.fonts = { items: remember(f) }; }, (e) => { N.fonts = { items: [], error: String(e) }; }).then(redraw);
    }
    const list = N.fonts.items.filter((f) => !q || `${f.title} ${f.summary}`.toLowerCase().includes(q));
    const row = (f) => {
      const k = key(f);
      return `<div class="sn-row"><span class="sn-aa">Aa</span><div><b>${esc(f.title)}</b><span>${esc(f.summary)}</span>${T.err[k] ? `<pre class="st-err">${esc(T.err[k])}</pre>` : ''}</div>
        ${T.busy[k] ? progressBar(k) : f.installed ? btn('remove', f, 'Remove', 'trash', 'danger') : btn('install', f, 'Install', 'download', 'primary')}</div>`;
    };
    return head('Fonts', N.fonts.loading ? '' : `${list.length} ${list.length === 1 ? 'font' : 'fonts'} from the system's own packages`) +
      (N.fonts.loading ? loading('Loading fonts…') : N.fonts.error ? empty('cloud', 'Couldn\'t load fonts', N.fonts.error) : list.length ? `<div class="sn-rows">${list.map(row).join('')}</div>` : empty('search', 'No fonts found'));
  }
  function plasma() {
    return head('Plasma Addons', 'Widgets, themes and more from the KDE Store') + (N.addons.length
      ? `<div class="sn-rows">${N.addons.map((a) => `<div class="sn-row"><span class="sn-aa">${ic('sparkles')}</span><div><b>${esc(a.title)}</b></div><button class="st-btn" data-addon="${esc(a.id)}">${ic('external')}Browse</button></div>`).join('')}</div>`
      : empty('sparkles', 'Only on a KDE Plasma desktop', 'These come from KDE\'s own add-on window, which is not on this computer.'));
  }
  function page(tab, hero) {
    if (tab === 'x:fonts') return fonts();
    if (tab === 'x:plasma') return plasma();
    if (searching()) return results();
    if (tab === 'home') return home(hero);
    if (tab === 'all') return head('All Applications', 'The most popular ones first; search to find any other') + grid(both(['popular', ''], 'featured'), { mine: own(() => true) }) + snapHint();
    const [id, group] = tab.slice(2).split('/'), c = CATS.find((x) => x.id === id);
    if (group) return head(c.groups[group], c.name) + grid(both(['group', `${c.flat[1]}/${group}`], ''));
    return head(c.name, c.id === 'addons' ? 'Extras for apps you have' : 'From every source') + grid(both(c.flat, c.snap), { mine: c.mine.length ? own((a) => c.mine.includes(a.category)) : [] });
  }
  /** Cards for the Store's own Installed and Updates tabs. */
  function cards(tab) {
    const q = query().toLowerCase(), from = tab === 'installed' ? installed() : tab === 'updates' ? updates() : [];
    return from.filter((s) => !q || [s.title, s.id, s.summary].some((x) => String(x || '').toLowerCase().includes(q))).map(card);
  }
  function detail() {
    const s = { ...N.known[N.open], ...filled(N.inst[N.open]) }, k = key(s), have = N.inst[k], up = have && N.ups[k];
    s.icon = (N.known[N.open] || {}).icon || s.icon;
    const alt = N.known[N.alts[k]], latest = up ? up.version : (N.known[N.open] || {}).version;
    const btns = T.busy[k] ? '' : have
      ? (up ? btn('refresh', s, 'Update', 'refresh', 'primary') : '') + (have.open ? btn('open', s, 'Open', 'external', up ? '' : 'primary') : '') + btn('remove', s, 'Remove', 'trash', 'danger')
      : btn('install', s, 'Install', 'download', 'primary');
    const pick = alt ? `<div class="sn-pick"><span>Source</span><div class="seg">${[s, alt].sort((a, b) => a.src < b.src ? -1 : 1).map((x) => `<button class="${x === alt ? '' : 'on'}" data-open-app-key="${esc(key(x))}">${SRC[x.src].name}</button>`).join('')}</div></div>` : '';
    return `<div class="st-detail">
      <button class="st-back" data-sn="back">${ic('left')}Store</button>
      <div class="st-dhead sn-card">${img(s, 'big')}
        <div class="st-dtxt"><div class="eyebrow">${SRC[s.src].name}</div><h1>${esc(s.title)}</h1><p>${esc(s.summary)}</p>
          <div class="st-chips">${s.publisher ? `<span class="st-chip">${maker(s)}</span>` : ''}${badge(s)}</div></div></div>
      <div class="st-plats"><div class="st-plat">
        <div class="st-plat-h"><span class="st-plat-ic">${ic('monitor')}</span><div><b>Computer</b><span>From ${SRC[s.src].from} · ${esc(s.id)}</span></div>
          <div class="st-kv"><div><span>Latest</span><b>${esc(latest || '—')}</b></div><div><span>Installed</span><b>${esc(have ? have.version || 'yes' : '—')}</b></div></div></div>
        ${pick}${progressBar(k)}
        <div class="st-btns">${btns}</div>
        <div class="st-note">${ic('shield')}<span>${s.classic ? 'Has full access to this computer, like a normal program.' : 'Runs in a sandbox, apart from the rest of the system.'}</span></div>
        ${have ? `<div class="st-note">${ic('refresh')}<span>Updates come from ${SRC[s.src].from}${s.src === 'snap' ? ' and also install by themselves' : ''}.${have.open || have.part ? '' : ' This one has no window: it is used from the terminal or by the system.'}</span></div>` : ''}
        ${T.err[k] ? `<pre class="st-err">${esc(T.err[k])}</pre>` : ''}
      </div></div>
      ${(s.shots || []).length ? `<div class="sn-shots">${s.shots.map((u) => `<img src="${esc(u)}" alt="" loading="lazy">`).join('')}</div>` : ''}
      ${s.description ? `<div class="st-notes"><h3>About</h3><pre>${esc(s.description)}</pre></div>` : ''}
    </div>`;
  }
  /** The "App sources" box in the Store's settings. */
  function settings() {
    if (!supported()) return '';
    const row = (src, about) => {
      const k = `${src}:+setup`, on = !prefs.off.includes(src), can = N[src].canSetup || (src === 'flatpak' && N.flatpak.supported);
      return `<div class="sn-row"><span class="sn-aa">${ic(SRC[src].icon)}</span><div><b>${SRC[src].name}</b><span>${about}</span>${T.err[k] ? `<pre class="st-err">${esc(T.err[k])}</pre>` : ''}</div>
        ${T.busy[k] ? progressBar(k) : !ready(src) && can ? `<button class="st-btn primary" data-setup="${src}">${ic('download')}Turn on</button>` : !ready(src) ? '<span class="st-why">Not on this system</span>'
          : `<label class="st-check"><input type="checkbox" data-src-on="${src}" ${on ? 'checked' : ''}><span>Show</span></label>`}</div>`;
    };
    return `<section class="st-box"><h3>${ic('layers')}App sources</h3>
      <div class="sn-rows">${row('flatpak', ready('flatpak') ? 'Apps from Flathub' : 'Apps from Flathub. Turns on by itself with the first app you install.')}${row('snap', ready('snap') ? 'Apps from the Snap Store' : 'Apps from the Snap Store. Needs snapd, a small system service.')}</div>
      <div class="sn-pick"><span>When an app is in both, use</span><div class="seg">${['flatpak', 'snap'].map((x) => `<button class="${prefs.first === x ? 'on' : ''}" data-first="${x}">${SRC[x].name}</button>`).join('')}</div></div></section>`;
  }
  /** Side menu entries: the categories, with the groups of the open one under it. */
  function tabs(current) {
    if (!supported()) return [];
    const at = String(current || '').split('/')[0];
    return [['all', 'All Applications', 'apps'], ...CATS.flatMap((c) => {
      const id = 'x:' + c.id, open = at === id && c.groups;
      return [[id, c.name, c.icon, '', c.groups ? (open ? 'has-sub open' : 'has-sub') : ''], ...(open ? Object.entries(c.groups).map(([g, name]) => [`${id}/${g}`, name, 'dot', '', 'sub']) : [])];
    })];
  }

  function bind(el) {
    const on = (sel, f) => el.querySelectorAll(sel).forEach((b) => { b.onclick = (e) => { e.stopPropagation(); f(b.dataset); }; });
    el.querySelectorAll('[data-open-app-key]').forEach((c) => { c.onclick = (e) => { if (c.tagName === 'BUTTON' || !e.target.closest('button, a')) show(c.dataset.openAppKey); }; });
    on('[data-sn]', ({ sn, key: k }) => {
      if (sn === 'back') { N.open = null; redraw(); }
      else if (sn === 'retry') { N.lists = {}; redraw(); }
      else if (sn === 'more') { shown.filter((l) => l.more && !l.loading).forEach((l) => l.next()); redraw(); }
      else act(k === key(SYSTEM) ? SYSTEM : { ...N.known[k], ...filled(N.inst[k]) }, sn);
    });
    on('[data-setup]', (d) => setup(d.setup));
    on('[data-first]', (d) => { setPrefs({ first: d.first }); redraw(); });
    on('[data-addon]', (d) => api().system.addonsOpen(d.addon).catch((e) => ctx().toast('store', 'Didn\'t work', String(e))));
    el.querySelectorAll('[data-src-on]').forEach((c) => { c.onchange = () => { const s = c.dataset.srcOn; setPrefs({ off: c.checked ? prefs.off.filter((x) => x !== s) : [...prefs.off, s] }); redraw(); }; });
    el.querySelectorAll('img[data-letter]').forEach((i) => { i.onerror = () => { const b = document.createElement('b'); b.textContent = i.dataset.letter; i.replaceWith(b); }; });
    el.querySelectorAll('.sn-shots img').forEach((i) => { i.onerror = () => i.remove(); });
  }

  return {
    supported, searching, installed, updates, refresh, updateAll, cards, page, detail, settings, tabs, bind,
    isPage: (tab) => supported() && (tab === 'home' || tab === 'all' || tab.startsWith('x:')),
    isOpen: () => !!(N.open && N.known[N.open]), close: () => { N.open = null; },
    sources: () => ['flatpak', 'snap'].filter((s) => ready(s)).map((s) => SRC[s].name),
  };
};
