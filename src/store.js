// ================= DotBase Store =================
// Apps come from registry/apps.json (vagres91/dotbase-store); files come from the latest
// GitHub Release of each app's repo. Adding an app = adding it to apps.json, nothing here changes.
const StoreView = (() => {
  const T = {
    reg: null, rel: {}, deb: {}, exe: {}, setup: {}, tvRec: {}, tvLive: null, settings: null, qr: {},
    loaded: false, loading: null, error: '',
    busy: {}, prog: {}, err: {}, files: {},
    detail: null, lastTab: null, tvMsg: '', tvOk: null,
  };
  let C = null, root = null;
  const SA = () => window.dotbase && window.dotbase.store;
  const ic = (n) => C.icon(n);
  const esc = (s) => C.esc(s);
  const PLAT = {
    linux: { label: 'Computer', sub: 'Linux · .deb', icon: 'monitor' },
    windows: { label: 'Computer', sub: 'Windows · .exe', icon: 'monitor' },
    tv: { label: 'Samsung TV', sub: 'Tizen · .wgt', icon: 'tv' },
    android: { label: 'Android phone', sub: 'Android · .apk', icon: 'phone' },
  };
  const REASON = {
    none: 'No release yet.',
    hidden: 'No release found. If the repo is private, add a GitHub token in Settings.',
    auth: 'The GitHub token is not valid.',
    limit: 'GitHub rate limit reached, or no access. You can add a token in Settings.',
    network: 'Can\'t reach GitHub.',
    'bad-repo': 'The repo name is wrong.',
    'bad-data': 'GitHub sent an unexpected answer.',
  };

  // ---------- data ----------
  const apps = () => ((T.reg && T.reg.apps) || []).filter((a) => a && a.id && a.name);
  // Computer apps: on Windows the .exe, on Linux the .deb. The other system's file shows only when it is the only one,
  // and then only to download: it can't be installed here (a .deb on Windows asked for pkexec).
  const PC = ['linux', 'windows'];
  const isPC = (p) => PC.includes(p.key);
  const myOS = () => T.settings && T.settings.os === 'windows' ? 'windows' : 'linux';
  const foreign = (p) => isPC(p) && p.key !== myOS();
  const plats = (a) => {
    const all = Object.entries(a.platforms || {}).filter(([, p]) => p && p.type).map(([key, p]) => ({ key, ...p }));
    const mine = myOS();
    return all.some((p) => p.key === mine) ? all.filter((p) => !isPC(p) || p.key === mine) : all;
  };
  const cats = () => {
    const known = (T.reg && T.reg.categories) || [];
    const used = [...new Set(apps().map((a) => a.category).filter(Boolean))];
    return used.map((id) => known.find((c) => c.id === id) || { id, name: id });
  };
  function cmpVer(a, b) {
    const pa = String(a).replace(/^v/i, '').split(/[.\-+~]/), pb = String(b).replace(/^v/i, '').split(/[.\-+~]/);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const x = parseInt(pa[i], 10) || 0, y = parseInt(pb[i], 10) || 0;
      if (x !== y) return x > y ? 1 : -1;
    }
    return 0;
  }
  function glob(p, n) {
    const re = '^' + String(p || '*').split('').map((c) => c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('') + '$';
    return new RegExp(re, 'i').test(n);
  }
  function pinfo(app, p) {
    const rel = p.repo ? T.rel[p.repo] : null;
    const asset = rel && rel.ok ? (rel.assets || []).find((a) => glob(p.asset_pattern, a.name)) : null;
    // Android releases are tagged build-N: then the version comes from the release name ("DB Music 4.2.1").
    const named = rel && /^\d/.test(rel.version || '') ? rel.version : ((rel && String(rel.name || '').match(/\d+\.\d+(\.\d+)?/)) || [])[0];
    const latest = asset ? (named || app.version || '') : null;
    let installed = null;
    if (p.type === 'deb') installed = T.deb[p.package] || null;
    else if (p.type === 'exe') installed = T.exe[app.id] || null;
    else if (p.type === 'setup') installed = T.setup[p.program] || null;
    else if (p.type === 'wgt') {
      installed = T.tvRec[app.id] || null;
      if (T.tvLive && p.tizen_id) {
        if (p.tizen_id in T.tvLive) installed = installed || T.tvLive[p.tizen_id] || '?';
        else installed = null;
      }
    }
    const update = !!(installed && installed !== '?' && latest && cmpVer(latest, installed) > 0);
    return { rel, asset, latest, installed, update, soon: !asset, reason: !rel ? 'none' : rel.ok ? 'none' : rel.reason };
  }
  function ainfo(app) {
    const ps = plats(app).map((p) => ({ p, i: pinfo(app, p) }));
    return {
      ps, soon: !ps.length || ps.every((x) => x.i.soon),
      installed: ps.some((x) => x.i.installed), update: ps.some((x) => x.i.update),
      version: (ps.find((x) => x.i.latest) || { i: {} }).i.latest || app.version || '',
    };
  }

  async function refreshInstalled() {
    try {
      const pk = [...new Set(apps().flatMap((a) => plats(a).filter((p) => p.type === 'deb').map((p) => p.package)).filter(Boolean))];
      T.deb = await SA().debVersions(pk);
      T.exe = await SA().exeVersions();
      const progs = [...new Set(apps().flatMap((a) => plats(a).filter((p) => p.type === 'setup').map((p) => p.program)).filter(Boolean))];
      T.setup = progs.length && SA().setupVersions ? await SA().setupVersions(progs) : {};
      T.settings = await SA().settings();
      T.tvRec = T.settings.tvApps || {};
    } catch (e) { console.warn(e); }
  }
  function load(force) {
    if (T.loading && !force) return T.loading;
    T.loading = (async () => {
      try {
        T.settings = await SA().settings();
        T.reg = await SA().registry();
        T.error = '';
        const repos = [...new Set(apps().flatMap((a) => plats(a).map((p) => p.repo)).filter(Boolean))];
        T.rel = await SA().releases(repos);
        await refreshInstalled();
      } catch (e) { T.error = String(e); }
      T.loaded = true; T.loading = null;
    })();
    return T.loading;
  }

  // ---------- progress ----------
  let listening = false;
  function listen() {
    if (listening || !SA()) return; listening = true;
    SA().onProgress((d) => {
      if (!d || !d.key) return;
      T.prog[d.key] = d;
      if (d.phase === 'install' && !T.busy[d.key]) T.busy[d.key] = 'Installing…';
      paintProgress(d.key);
    });
  }
  function pct(key) {
    const d = T.prog[key];
    if (!d || d.phase !== 'download' || !d.total) return null;
    return Math.min(100, Math.round((d.done / d.total) * 100));
  }
  const fmtMB = (b) => b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
  function progText(key) {
    const d = T.prog[key], p = pct(key);
    if (d && d.phase === 'download') return `${T.busy[key] || 'Downloading…'} ${p != null ? p + '%' : ''} ${d.total ? '· ' + fmtMB(d.done) + ' / ' + fmtMB(d.total) : d.done ? '· ' + fmtMB(d.done) : ''}`;
    return T.busy[key] || '';
  }
  function paintProgress(key) {
    if (!root) return;
    root.querySelectorAll(`[data-pbar="${CSS.escape(key)}"]`).forEach((el) => {
      const p = pct(key);
      el.hidden = !T.busy[key];
      el.classList.toggle('indet', p == null);
      const bar = el.querySelector('i'); if (bar) bar.style.width = (p == null ? 100 : p) + '%';
      const t = el.querySelector('span'); if (t) t.textContent = progText(key);
    });
  }
  function progressBar(key) {
    const p = pct(key);
    return `<div class="st-pbar ${p == null ? 'indet' : ''}" data-pbar="${esc(key)}" ${T.busy[key] ? '' : 'hidden'}><div class="st-ptrack"><i style="width:${p == null ? 100 : p}%"></i></div><span>${esc(progText(key))}</span></div>`;
  }

  // ---------- actions ----------
  function sharers(app, p) {
    if (p.type === 'setup') return apps().filter((a) => a.id !== app.id && plats(a).some((q) => q.type === 'setup' && q.program === p.program));
    return apps().filter((a) => a.id !== app.id && plats(a).some((q) => q.type === 'deb' && q.package === p.package));
  }
  async function act(app, p, what, opt = {}) {
    const key = `${app.id}:${p.key}`;
    if (T.busy[key]) return false;
    const i = pinfo(app, p);
    delete T.err[key];
    let ok = true;
    try {
      if (what === 'phone' || (p.type === 'apk' && what !== 'download')) {
        // An APK goes on the phone, not on this computer: show a QR code of the file's link.
        if (!i.asset) throw new Error('No released file for this platform.');
        const url = i.asset.download || (i.rel && i.rel.url) || '';
        if (!url) throw new Error('This release has no download link.');
        T.qr[key] = { url, svg: SA().qr ? await SA().qr(url) : '' };
        if (T.detail !== app.id) { T.detail = app.id; const m = document.getElementById('main'); if (m) m.scrollTop = 0; }
      } else if (what === 'install' || what === 'update' || what === 'download' || what === 'reinstall') {
        if (!i.asset) throw new Error('No released file for this platform.');
        if (what !== 'download' && foreign(p)) throw new Error(`This file is for ${p.key === 'linux' ? 'Linux' : 'Windows'}, so it can't be installed on this computer. Use Download only.`);
        T.busy[key] = 'Downloading…'; T.prog[key] = { phase: 'download', done: 0, total: i.asset.size || 0 }; rerender();
        const path = await SA().download(app.id, key, i.asset.name, i.asset.api || '', i.asset.download || '');
        T.files[key] = path;
        if (what === 'download') { C.toast('store', 'Downloaded', i.asset.name); }
        else if (p.type === 'deb') {
          T.busy[key] = 'Installing… (the system asks for your password)'; T.prog[key] = { phase: 'install' }; paintProgress(key);
          await SA().installDeb(app.id, key, path);
          C.toast('store', what === 'update' ? 'Updated' : 'Installed', `${app.name} ${i.latest || ''}`);
          if ((p.launch || [])[0] === 'dotbase' && window.__dotbaseVersion && i.latest && i.latest !== window.__dotbaseVersion) C.toast('store', 'DotBase updated', 'Close and reopen DotBase to use the new version.');
        } else if (p.type === 'exe') {
          T.busy[key] = 'Installing…'; T.prog[key] = { phase: 'install' }; paintProgress(key);
          await SA().installExe(app.id, key, path, p.program || '', i.latest || '');
          C.toast('store', what === 'update' ? 'Updated' : 'Installed', `${app.name} ${i.latest || ''}`);
        } else if (p.type === 'setup') {
          T.busy[key] = 'Opening the setup…'; T.prog[key] = { phase: 'install' }; paintProgress(key);
          await SA().installSetup(app.id, key, path);
          // The setup runs in its own window; read the installed version again when DotBase is back in front.
          window.addEventListener('focus', () => { refreshInstalled().then(rerender); }, { once: true });
          C.toast('store', 'Setup opened', (p.launch || [])[0] === 'dotbase' || p.program === 'DotBase'
            ? 'Follow the setup window. It closes DotBase, then you can open the new version.'
            : `Follow the setup window to install ${app.name} ${i.latest || ''}.`);
        } else if (p.type === 'wgt') {
          T.busy[key] = 'Sending to the TV…'; T.prog[key] = { phase: 'install' }; paintProgress(key);
          await SA().tvInstall(app.id, key, path, p.tizen_id || '', i.latest || '');
          C.toast('store', 'Installed on the TV', `${app.name} ${i.latest || ''}`);
        } else throw new Error(`Unknown package type: ${p.type}`);
      } else if (what === 'remove') {
        if (p.type === 'deb') {
          const sh = sharers(app, p);
          const msg = sh.length ? `This removes the "${p.package}" package. Together with ${app.name}, these go too: ${sh.map((a) => a.name).join(', ')}. Continue?` : `Remove ${app.name} from this computer?`;
          if (!opt.noConfirm && !(await C.api.confirm(msg))) return false;
          T.busy[key] = 'Removing… (the system asks for your password)'; T.prog[key] = { phase: 'install' }; rerender();
          await SA().removeDeb(p.package);
        } else if (p.type === 'exe') {
          if (!opt.noConfirm && !(await C.api.confirm(`Remove ${app.name} from this computer?`))) return false;
          T.busy[key] = 'Removing…'; T.prog[key] = { phase: 'install' }; rerender();
          await SA().removeExe(app.id, p.program || '');
        } else if (p.type === 'setup') {
          const sh = sharers(app, p);
          const msg = sh.length ? `This removes ${p.program}. Together with ${app.name}, these go too: ${sh.map((a) => a.name).join(', ')}. Its uninstaller opens. Continue?` : `Remove ${app.name} from this computer? Its uninstaller opens.`;
          if (!opt.noConfirm && !(await C.api.confirm(msg))) return false;
          T.busy[key] = 'Opening the uninstaller…'; T.prog[key] = { phase: 'install' }; rerender();
          await SA().removeSetup(p.program || '');
        } else {
          if (!opt.noConfirm && !(await C.api.confirm(`Remove ${app.name} from the TV?`))) return false;
          T.busy[key] = 'Removing from the TV…'; T.prog[key] = { phase: 'install' }; rerender();
          await SA().tvRemove(app.id, p.tizen_id || '');
          if (T.tvLive && p.tizen_id) delete T.tvLive[p.tizen_id];
        }
        C.toast('store', 'Removed', app.name);
      } else if (what === 'open') {
        if (p.type === 'deb') await SA().launch(p.package, p.launch && p.launch.length ? p.launch : [p.package]);
        else if (p.type === 'exe') await SA().launchExe(p.program || '');
        else if (p.type === 'setup') await SA().launchSetup(p.program || '');
        else { T.busy[key] = 'Opening on the TV…'; rerender(); await SA().tvLaunch(p.tizen_id || ''); C.toast('store', 'Opened on the TV', app.name); }
      } else if (what === 'reveal') {
        await SA().reveal(T.files[key]);
      }
    } catch (e) {
      ok = false;
      T.err[key] = String(e && e.message ? e.message : e);
      C.toast('store', 'Didn\'t work', T.err[key].split('\n')[0]);
    } finally {
      delete T.busy[key]; delete T.prog[key];
      await refreshInstalled();
      rerender();
    }
    return ok;
  }

  async function tvScan() {
    T.tvMsg = 'Checking the TV…'; T.tvOk = null; rerender();
    try {
      const r = await SA().tvApps();
      T.tvLive = r.apps || {};
      T.tvOk = true; T.tvMsg = `${r.tv || 'TV'} connected · ${Object.keys(T.tvLive).length} apps installed`;
    } catch (e) { T.tvOk = false; T.tvMsg = String(e); }
    rerender();
  }

  // ---------- views ----------
  function rerender() { if (C) C.render(); }
  function appIcon(app, cls = '') {
    const g = app.gradient || ['#e2449a', '#7a1fa2'];
    return `<div class="st-ic ${cls}" style="--g1:${esc(g[0])};--g2:${esc(g[1] || g[0])}">${app.iconData ? `<img src="${esc(app.iconData)}" alt="">` : `<b>${esc(app.name[0])}</b>`}</div>`;
  }
  function chips(app) {
    return plats(app).map((p) => `<span class="st-chip">${ic((PLAT[p.key] || {}).icon || 'download')}${esc((PLAT[p.key] || { label: p.key }).label)}</span>`).join('');
  }
  function badge(x) {
    if (x.soon) return '<span class="st-badge soon">Coming soon</span>';
    if (x.update) return '<span class="st-badge upd">Update</span>';
    if (x.installed) return '<span class="st-badge ok">Installed</span>';
    return '';
  }
  function mainButton(app, x) {
    const live = x.ps.find((y) => !y.i.soon);
    if (!live) return '<button class="st-btn" disabled>Coming soon</button>';
    const key = `${app.id}:${live.p.key}`;
    if (T.busy[key]) return progressBar(key);
    const multi = x.ps.filter((y) => !y.i.soon).length > 1;
    const attrs = `data-id="${esc(app.id)}" data-pk="${esc(live.p.key)}"`;
    if (live.p.type === 'apk') return `<button class="st-btn primary" data-sa="phone" ${attrs}>${ic('phone')}Get on phone</button>`;
    if (live.i.update) return `<button class="st-btn primary" data-sa="update" ${attrs}>${ic('refresh')}Update</button>`;
    if (live.i.installed) return `<button class="st-btn" data-sa="open" ${attrs}>${ic('external')}Open</button>`;
    return `<button class="st-btn primary" data-sa="install" ${attrs}>${ic('download')}${multi ? 'Install (' + esc(PLAT[live.p.key] ? PLAT[live.p.key].label : live.p.key) + ')' : 'Install'}</button>`;
  }
  function card(app) {
    const x = ainfo(app);
    const g = app.gradient || ['#e2449a', '#7a1fa2'];
    const cat = cats().find((c) => c.id === app.category);
    return `<div class="st-card ${x.soon ? 'is-soon' : ''}" data-open-app="${esc(app.id)}" style="--g1:${esc(g[0])};--g2:${esc(g[1] || g[0])}">
      <div class="st-art">${appIcon(app)}${badge(x)}</div>
      <div class="st-body">
        <div class="st-name"><h4>${esc(app.name)}</h4><span>${esc(cat ? cat.name : app.category || '')}${x.version ? ' · v' + esc(x.version) : ''}</span></div>
        <p class="st-desc">${esc(app.description || '')}</p>
        <div class="st-foot"><div class="st-chips">${chips(app)}</div>${mainButton(app, x)}</div>
      </div></div>`;
  }
  function filtered(tab) {
    const q = String(C.query || '').trim().toLowerCase();
    return apps().filter((a) => {
      const x = ainfo(a);
      if (tab === 'installed' && !x.installed) return false;
      if (tab === 'updates' && !x.update) return false;
      if (tab.startsWith('c:') && a.category !== tab.slice(2)) return false;
      if (tab.startsWith('p:') && !plats(a).some((p) => tab === 'p:linux' ? isPC(p) : p.key === tab.slice(2))) return false;
      if (q && ![a.name, a.description, a.category, a.id].some((s) => String(s || '').toLowerCase().includes(q))) return false;
      return true;
    });
  }
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  function renderList(tab) {
    const list = filtered(tab);
    const all = apps(), ups = all.filter((a) => ainfo(a).update).length, inst = all.filter((a) => ainfo(a).installed).length;
    const ready = all.filter((a) => !ainfo(a).soon).length;
    const title = tab === 'installed' ? 'Installed' : tab === 'updates' ? 'Updates' : tab.startsWith('c:') ? (cats().find((c) => 'c:' + c.id === tab) || { name: tab.slice(2) }).name
      : tab.startsWith('p:') ? (PLAT[tab.slice(2)] || { label: tab.slice(2) }).label : 'All apps';
    const hero = tab === 'all' && !C.query ? `<div class="st-hero">
        <div class="st-hero-txt"><div class="eyebrow">DotBase Store</div><h1>Apps for your computer, your TV and your phone</h1>
        <p>Install, update, remove. Files come straight from GitHub Releases.</p></div>
        <div class="st-stats"><div><b>${all.length}</b><span>apps</span></div><div><b>${ready}</b><span>ready</span></div><div><b>${inst}</b><span>installed</span></div><div class="${ups ? 'hot' : ''}"><b>${ups}</b><span>${ups === 1 ? 'update' : 'updates'}</span></div></div>
      </div>` : '';
    const offline = T.reg && T.reg.offline ? `<div class="st-warn">${ic('cloud')}Offline: showing the last saved list (${esc(T.reg.offline)})</div>` : '';
    const empty = tab === 'updates' ? ['All up to date', 'New versions show up here.', 'check'] : tab === 'installed' ? ['Nothing installed', 'Install an app from the Store.', 'bag'] : ['No results', 'Try another search.', 'search'];
    return `${hero}${offline}
      <div class="page-head"><div><div class="eyebrow">Store</div><h1>${esc(title)}</h1><div class="sub">${plural(list.length, 'app')}</div></div>
        <div class="btn-row">${tab === 'updates' && ups ? `<button class="btn primary" data-sv="update-all">${ic('refresh')}Update all</button>` : ''}<button class="btn" data-sv="refresh">${ic('refresh')}Refresh</button></div></div>
      ${list.length ? `<div class="st-grid">${list.map(card).join('')}</div>` : `<div class="empty"><div class="big">${ic(empty[2])}</div><h3>${empty[0]}</h3><p>${empty[1]}</p></div>`}`;
  }
  function platBox(app, p, i) {
    const key = `${app.id}:${p.key}`;
    const P = PLAT[p.key] || { label: p.key, sub: p.type, icon: 'download' };
    const btn = (sa, label, icn, cls = '') => `<button class="st-btn ${cls}" data-sa="${sa}" data-id="${esc(app.id)}" data-pk="${esc(p.key)}">${ic(icn)}${label}</button>`;
    let btns = '';
    if (T.busy[key]) btns = '';
    else if (i.soon) btns = `<span class="st-badge soon">Coming soon</span><span class="st-why">${esc(REASON[i.reason] || REASON.none)}</span>`;
    else if (foreign(p)) btns = btn('download', 'Download only', 'download');
    else if (p.type === 'apk') btns = btn('phone', T.qr[key] ? 'Show the code again' : 'Get on phone', 'phone', 'primary') + btn('download', 'Download only', 'download');
    else if (i.installed) {
      btns = (i.update ? btn('update', 'Update', 'refresh', 'primary') : '') + btn('open', p.type === 'wgt' ? 'Open on TV' : 'Open', 'external', i.update ? '' : 'primary') +
        (i.update ? '' : btn('reinstall', 'Reinstall', 'download')) + btn('remove', 'Remove', 'trash', 'danger');
    } else btns = btn('install', p.type === 'wgt' ? 'Install on TV' : 'Install', 'download', 'primary') + btn('download', 'Download only', 'download');
    if (T.files[key] && !T.busy[key]) btns += btn('reveal', 'Show file', 'folder');
    const sh = p.type === 'deb' || p.type === 'setup' ? sharers(app, p) : [];
    return `<div class="st-plat">
      <div class="st-plat-h"><span class="st-plat-ic">${ic(P.icon)}</span><div><b>${esc(P.label)}</b><span>${esc(p.type === 'setup' ? 'Windows · setup' : P.sub)}</span></div>
        <div class="st-kv"><div><span>Latest</span><b>${esc(i.latest || '—')}</b></div>${p.type === 'apk' ? '' : `<div><span>${p.type === 'wgt' ? 'On the TV' : 'Installed'}</span><b>${esc(i.installed ? (i.installed === '?' ? 'yes' : i.installed) : '—')}</b></div>`}</div></div>
      <div class="st-file">${ic('file')}<span>${i.asset ? `${esc(i.asset.name)} · ${fmtMB(i.asset.size || 0)}` : esc(p.asset_pattern || '')}</span><span class="st-repo">${esc(p.repo || '')}</span></div>
      ${progressBar(key)}
      <div class="st-btns">${btns}</div>
      ${sh.length ? `<div class="st-note">${ic('layers')}<span>Part of the ${esc(p.package || p.program)} package, together with ${esc(sh.map((a) => a.name).join(', '))}.</span></div>` : ''}
      ${p.type === 'apk' && T.qr[key] ? `<div class="st-phone">${T.qr[key].svg ? `<div class="st-qr">${T.qr[key].svg}</div>` : ''}<div class="st-note">${ic('phone')}<span>Scan this with the phone's camera to download ${esc(app.name)} ${esc(i.latest || '')}, then open the file to install it. Android may ask you to allow installs from the browser once. After that the app updates itself from GitHub.<br><span class="st-url">${esc(T.qr[key].url)}</span></span></div></div>` : ''}
      ${p.type === 'apk' && !T.qr[key] && !i.soon ? `<div class="st-note">${ic('phone')}<span>This app is for an Android phone. "Get on phone" shows a code to scan with the phone.</span></div>` : ''}
      ${p.type === 'wgt' ? `<div class="st-note">${ic('tv')}<span>${T.settings && T.settings.tvIp ? `TV: ${esc(T.settings.tvIp)}${T.settings.tvName ? ' · ' + esc(T.settings.tvName) : ''}` : 'No TV address yet.'} <a data-sv="goto-settings">TV settings</a> · <a data-sv="tv-scan">Check the TV</a></span></div>` : ''}
      ${foreign(p) && !i.soon ? `<div class="st-note">${ic('monitor')}<span>This file is for ${p.key === 'linux' ? 'Linux' : 'Windows'}. There is no ${myOS() === 'windows' ? 'Windows' : 'Linux'} version of ${esc(app.name)} in the Store yet.</span></div>` : ''}
      ${T.err[key] ? `<pre class="st-err">${esc(T.err[key])}</pre>` : ''}
    </div>`;
  }
  function renderDetail(app) {
    const x = ainfo(app);
    const g = app.gradient || ['#e2449a', '#7a1fa2'];
    const cat = cats().find((c) => c.id === app.category);
    const rel = x.ps.map((y) => y.i.rel).find((r) => r && r.ok);
    return `<div class="st-detail">
      <button class="st-back" data-sv="back">${ic('left')}Store</button>
      <div class="st-dhead" style="--g1:${esc(g[0])};--g2:${esc(g[1] || g[0])}">
        ${appIcon(app, 'big')}
        <div class="st-dtxt"><div class="eyebrow">${esc(cat ? cat.name : app.category || '')}</div><h1>${esc(app.name)}</h1>
        <p>${esc(app.description || '')}</p><div class="st-chips">${chips(app)}${badge(x)}</div></div>
      </div>
      <div class="st-plats">${x.ps.map((y) => platBox(app, y.p, y.i)).join('') || '<div class="st-note">No platforms set for this app.</div>'}</div>
      ${rel ? `<div class="st-notes"><h3>Release notes · ${esc(rel.tag)}</h3>${rel.published ? `<span>${esc(new Date(rel.published).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }))}</span>` : ''}<pre>${esc(rel.notes || 'No notes.')}</pre></div>` : ''}
    </div>`;
  }
  function renderSettings() {
    const s = T.settings || {};
    const tokenState = s.hasToken ? 'A token is saved.' : s.useGh && s.ghAvailable ? 'No token: using the GitHub CLI (gh) sign-in.' : 'No token: only public repos are visible.';
    return `<div class="page-head"><div><div class="eyebrow">Store</div><h1>Settings</h1></div></div>
    <div class="st-set">
      <section class="st-box"><h3>${ic('lock')}GitHub access</h3>
        <p>Optional token for apps in private repos. It stays on this computer and is only sent to GitHub.</p>
        <div class="st-row"><input type="password" id="stToken" autocomplete="off" spellcheck="false" placeholder="${s.hasToken ? '•••••••• (saved)' : 'github_pat_… or ghp_…'}">
          <button class="st-btn primary" data-sv="token-save">Save</button>${s.hasToken ? '<button class="st-btn danger" data-sv="token-del">Delete</button>' : ''}</div>
        <label class="st-check"><input type="checkbox" id="stGh" ${s.useGh ? 'checked' : ''}><span>Without a token, use the GitHub CLI (gh) sign-in${s.ghAvailable ? '' : ' — gh not found'}</span></label>
        <div class="st-note">${ic('info')}<span>${esc(tokenState)}</span></div>
      </section>
      <section class="st-box"><h3>${ic('tv')}Samsung TV</h3>
        <p>TV apps (.wgt) are sent to the TV over Wi-Fi. Developer Mode must be on, with this computer's IP as "Host PC IP".</p>
        <div class="st-row"><input id="stTvIp" spellcheck="false" placeholder="192.168.1.x" value="${esc(s.tvIp || '')}">
          <button class="st-btn" data-sv="tv-save">Save</button><button class="st-btn primary" data-sv="tv-test">${ic('antenna')}Connect to TV</button></div>
        ${T.tvMsg ? `<div class="st-note ${T.tvOk === true ? 'good' : T.tvOk === false ? 'bad' : ''}">${ic(T.tvOk === true ? 'check' : T.tvOk === false ? 'x' : 'clock')}<span>${esc(T.tvMsg)}</span></div>` : ''}
        <div class="st-note">${ic('terminal')}<span>sdb: ${esc(s.sdb || 'not found')}<br>tizen: ${esc(s.tizen || 'not found (sdb is used)')}</span></div>
      </section>
      <section class="st-box"><h3>${ic('list')}App list</h3>
        <p>The Store reads this apps.json. Leave it empty for the default.</p>
        <div class="st-row"><input id="stReg" spellcheck="false" placeholder="${esc(s.defaultRegistry || '')}" value="${esc(s.registryUrl || '')}">
          <button class="st-btn" data-sv="reg-save">Save</button><button class="st-btn" data-sv="refresh">${ic('refresh')}Refresh</button></div>
        ${T.reg ? `<div class="st-note">${ic('info')}<span>${esc(T.reg.source || '')} · ${plural(apps().length, 'app')}</span></div>` : ''}
      </section>
    </div>`;
  }

  function render(tab, el, ctx) {
    C = ctx; root = el; listen();
    if (tab !== T.lastTab) { T.detail = null; T.lastTab = tab; }
    if (!SA()) { el.innerHTML = `<div class="empty"><div class="big">${ic('bag')}</div><h3>The Store works in the desktop app</h3></div>`; return; }
    if (!T.loaded) {
      el.innerHTML = `<div class="st-wrap"><div class="st-loading"><div class="st-spin"></div>Loading the Store…</div></div>`;
      load().then(rerender);
      return;
    }
    let html;
    if (T.error && !T.reg) html = `<div class="empty"><div class="big">${ic('cloud')}</div><h3>Couldn't load the app list</h3><p>${esc(T.error)}</p><button class="btn" data-sv="refresh">${ic('refresh')}Try again</button></div>`;
    else if (tab === 'settings') html = renderSettings();
    else if (T.detail && apps().find((a) => a.id === T.detail)) html = renderDetail(apps().find((a) => a.id === T.detail));
    else html = renderList(tab);
    el.innerHTML = `<div class="st-wrap">${html}</div>`;
    bind(el);
  }

  function bind(el) {
    el.querySelectorAll('[data-open-app]').forEach((c) => c.onclick = (e) => {
      if (e.target.closest('button, a')) return;
      T.detail = c.dataset.openApp; rerender(); const m = document.getElementById('main'); if (m) m.scrollTop = 0;
    });
    el.querySelectorAll('[data-sa]').forEach((b) => b.onclick = (e) => {
      e.stopPropagation();
      const app = apps().find((a) => a.id === b.dataset.id); if (!app) return;
      const p = plats(app).find((q) => q.key === b.dataset.pk); if (!p) return;
      act(app, p, b.dataset.sa);
    });
    el.querySelectorAll('[data-sv]').forEach((b) => b.onclick = async (e) => {
      e.preventDefault(); e.stopPropagation();
      const v = b.dataset.sv, val = (id) => (el.querySelector('#' + id) || {}).value || '';
      try {
        if (v === 'back') { T.detail = null; rerender(); }
        else if (v === 'refresh') { T.loaded = false; T.tvLive = null; await load(true); rerender(); }
        else if (v === 'update-all') { for (const a of apps()) for (const y of ainfo(a).ps) if (y.i.update) await act(a, y.p, 'update'); }
        else if (v === 'goto-settings') { T.detail = null; C.setTab('settings'); }
        else if (v === 'tv-scan') await tvScan();
        else if (v === 'token-save') { const t = val('stToken').trim(); if (!t) return C.toast('store', 'No token', 'Paste the token first.'); T.settings = await SA().setSettings({ token: t }); C.toast('store', 'Token saved', 'Refreshing the list…'); T.loaded = false; await load(true); rerender(); }
        else if (v === 'token-del') { T.settings = await SA().setSettings({ token: '' }); C.toast('store', 'Token deleted', ''); T.loaded = false; await load(true); rerender(); }
        else if (v === 'tv-save') { T.settings = await SA().setSettings({ tvIp: val('stTvIp').trim() }); T.tvLive = null; C.toast('store', 'TV address saved', T.settings.tvIp); rerender(); }
        else if (v === 'tv-test') {
          const ip = val('stTvIp').trim();
          if (ip && ip !== (T.settings || {}).tvIp) T.settings = await SA().setSettings({ tvIp: ip });
          T.tvMsg = 'Connecting…'; T.tvOk = null; rerender();
          try { const r = await SA().tvConnect(ip || null); T.tvOk = true; T.tvMsg = `Connected: ${r.name || 'TV'} (${r.serial})`; T.settings = await SA().settings(); }
          catch (err) { T.tvOk = false; T.tvMsg = String(err); }
          rerender();
        }
        else if (v === 'reg-save') { T.settings = await SA().setSettings({ registryUrl: val('stReg').trim() }); T.loaded = false; await load(true); rerender(); }
      } catch (err) { C.toast('store', 'Didn\'t work', String(err)); }
    });
    const gh = el.querySelector('#stGh');
    if (gh) gh.onchange = async () => { T.settings = await SA().setSettings({ useGh: gh.checked }); T.loaded = false; await load(true); rerender(); };
  }

  // ---------- sidebar / home ----------
  function tabs() {
    return [['all', 'All', 'bag'], ...cats().map((c) => ['c:' + c.id, c.name, c.icon || 'layers']),
      ['p:linux', 'Computer', 'monitor'], ['p:tv', 'TV', 'tv'], ...(apps().some((a) => plats(a).some((p) => p.key === 'android')) ? [['p:android', 'Phone', 'phone']] : []),
      ['installed', 'Installed', 'check'], ['updates', 'Updates', 'refresh'], ['settings', 'Settings', 'settings']];
  }
  function counts() {
    if (!T.loaded) return {};
    const all = apps(), o = { all: all.length };
    for (const c of cats()) o['c:' + c.id] = all.filter((a) => a.category === c.id).length;
    o['p:linux'] = all.filter((a) => plats(a).some(isPC)).length;
    o['p:tv'] = all.filter((a) => plats(a).some((p) => p.key === 'tv')).length;
    o['p:android'] = all.filter((a) => plats(a).some((p) => p.key === 'android')).length;
    o.installed = all.filter((a) => ainfo(a).installed).length || null;
    o.updates = all.filter((a) => ainfo(a).update).length || null;
    return o;
  }
  function homeCount() {
    if (!T.loaded) return 'Apps for PC & TV';
    const ups = apps().filter((a) => ainfo(a).update).length;
    return `${plural(apps().length, 'app')}${ups ? ` · ${plural(ups, 'update')}` : ''}`;
  }
  function sideFoot() {
    const src = T.reg && T.reg.source ? T.reg.source.replace(/^https:\/\/raw\.githubusercontent\.com\//, '').replace(/\/registry\/apps\.json$/, '') : 'GitHub';
    return `<div class="live"><span class="dot"></span><span class="path">${esc(src)}</span></div>
      <button class="ghost-btn" data-st-refresh>${ic('refresh')}Refresh list</button>`;
  }
  function bindSidebar(side) {
    const b = side.querySelector('[data-st-refresh]');
    if (b) b.onclick = async () => { T.loaded = false; T.tvLive = null; rerender(); await load(true); rerender(); };
  }
  function setContext(ctx) {
    C = ctx;
    if (!SA() || T.loaded || T.loading) return;
    load().then(() => { if (C.view === 'home' || C.view === 'store') C.render(); });
  }

  // ---------- self-test (DOTBASE_STORE_TEST="list,install:dbmusic-tv:tv,…") ----------
  async function autotest(spec) {
    const log = (s) => { console.log('[store-test]', s); try { SA().testLog(String(s)); } catch (_) { } };
    log(`start ${new Date().toISOString()} spec=${spec}`);
    await load(true);
    log(`registry error=${T.error || '-'} apps=${apps().length} source=${T.reg && T.reg.source} offline=${(T.reg && T.reg.offline) || '-'}`);
    for (const a of apps()) {
      const x = ainfo(a);
      log(`app ${a.id} [${plats(a).map((p) => p.key + ':' + (pinfo(a, p).soon ? 'soon(' + pinfo(a, p).reason + ')' : 'v' + pinfo(a, p).latest)).join(' ')}] installed=${x.ps.map((y) => y.i.installed || '-').join('/')} update=${x.update} icon=${a.iconData ? 'yes' : 'NO'}`);
    }
    rerender();
    for (const step of String(spec).split(',').map((s) => s.trim()).filter(Boolean)) {
      const [what, id, pk] = step.split(':');
      if (what === 'list') continue;
      if (what === 'tvconnect') { try { const r = await SA().tvConnect(null); log(`step ${step} OK ${r.name} ${r.serial}`); } catch (e) { log(`step ${step} FAIL ${e}`); } continue; }
      if (what === 'tvscan') { await tvScan(); log(`step ${step} ${T.tvOk ? 'OK' : 'FAIL'} ${T.tvMsg} ${JSON.stringify(T.tvLive || {})}`); continue; }
      const app = apps().find((a) => a.id === id);
      const p = app && plats(app).find((q) => q.key === (pk || (plats(app)[0] || {}).key));
      if (!p) { log(`step ${step} FAIL no such app/platform`); continue; }
      T.detail = app.id; rerender();
      const ok = await act(app, p, what, { noConfirm: true });
      const i = pinfo(app, p);
      log(`step ${step} ${ok ? 'OK' : 'FAIL ' + (T.err[`${app.id}:${p.key}`] || '')} installed=${i.installed || '-'} latest=${i.latest || '-'}`);
    }
    log('done');
  }

  /** DotBase TV asked to install, update or remove one of its apps: the same as the buttons here. */
  async function tvRequest(id, action) {
    if (!C) return;
    await load();
    const app = apps().find((a) => a.id === id), p = app && plats(app).find((x) => x.type === 'wgt');
    if (!p) return;
    C.toast('store', 'Request from the TV', `${action === 'remove' ? 'Removing' : 'Installing'} ${app.name}`);
    if (action === 'remove') await act(app, p, 'remove', { noConfirm: true });
    else await act(app, p, pinfo(app, p).installed ? 'update' : 'install');
  }

  return { tabs, counts, homeCount, sideFoot, bindSidebar, render, setContext, autotest, tvRequest, reload: () => load(true) };
})();
